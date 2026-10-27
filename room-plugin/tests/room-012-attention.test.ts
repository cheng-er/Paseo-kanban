import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';

test('T704 a dispatch batch groups requests while counting each item; approve-all creates each line once and stale repeated decisions report first winner',async()=>{
  const f=await controllerFixture();try{
    f.fake.responder=()=>({gate:new Promise(()=>{})});const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service);
    const copy2=path.join(f.home,'copy-2');fs.mkdirSync(copy2);
    const a=await f.service.dispatch(room,{title:'a',tier:'高风险',brief:f.brief,workdir:f.copy});
    const b=await f.service.dispatch(room,{title:'b',tier:'高风险',brief:f.brief,workdir:copy2});
    const before=await rpc.get(room.id),view=before.view as any;
    assert.equal(view.attentionCount,2);assert.equal(view.attention[0].kind,'dispatch');assert.deepEqual(view.attention[0].pendingIds,[a.pendingId,b.pendingId]);
    const batch=await rpc.act({requestId:'approve-all',roomId:room.id,action:'approve-batch',baseSeq:room.state.lastSeq,payload:{batchId:view.attention[0].batchId}});
    assert.equal(batch.ok,true,batch.error??undefined);assert.equal(room.state.controller!.lines.length,2);
    const again=await rpc.act({requestId:'other-device',roomId:room.id,action:'reject',baseSeq:1,payload:{pendingId:a.pendingId,reason:'too late'}});
    assert.equal(again.ok,false,again.error??undefined);assert.equal(again.result!.status,'already_decided');assert.equal(again.result!.approved,true);
    assert.match(String(again.result!.error),/已在另一端同意/);assert.match(String(again.result!.error),/不派没有生效/);
    assert.equal(room.events.filter(e=>e.event==='dispatch_decided').length,2);assert.equal(room.state.controller!.lines.length,2);
    assert.equal((await rpc.get(room.id)).view!.attentionCount,0);
  }finally{f.cleanup();}
});
test('T704/P03/P04 first concurrent decision wins; unrelated ledger activity does not stale the pending resource',async()=>{
  const f=await controllerFixture();try{
    f.fake.responder=()=>({gate:new Promise(()=>{})});const room=await f.service.create(f.spec);
    const pending=await f.service.dispatch(room,{title:'race',tier:'高风险',brief:f.brief,workdir:f.copy}),seq=room.state.lastSeq;
    f.service.resetIntro(room,'unrelated activity');
    const results=await Promise.all([f.service.decide(room,pending.pendingId!,false,'first',seq,'first-decision'),f.service.decide(room,pending.pendingId!,true,'second',seq,'second-decision')]);
    assert.equal(results[0].status,'rejected');assert.equal(results[1].status,'already_decided');assert.equal(results[1].ok,false);assert.equal(results[1].approved,false);
    assert.match(results[1].error!,/已在另一端不派/);assert.match(results[1].error!,/同意没有生效/);
    assert.equal(room.events.filter(e=>e.event==='dispatch_decided').length,1);assert.equal(room.state.controller!.lines.length,0);
  }finally{f.cleanup();}
});
test('T704 attention order and an unknown dispatch retry use the same logical message',async()=>{
  const f=await controllerFixture();try{
    f.fake.responder=()=>({gate:new Promise(()=>{})});const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service);
    await f.service.dispatch(room,{title:'permission',tier:'标准',brief:f.brief,workdir:f.copy});
    const first=await f.sent(room);await until(()=>first.round.sent);
    const line=first.line,round=first.round;f.fake.agents.get(first.agentId)!.pending=[{id:'p',name:'shell',kind:'tool',title:null}];f.service.attention(room,line,round,'permission','p');
    const dirs=['quiet','unknown','approval'].map(name=>{const dir=path.join(f.home,name);fs.mkdirSync(dir);return dir;});
    await f.service.dispatch(room,{title:'quiet',tier:'标准',brief:f.brief,workdir:dirs[0]});
    await until(()=>room.state.controller!.lines[1].rounds[0].sent,5000,'quiet line sent');
    room.append({event:'quiet_changed',line_id:'L2',round:1,episode:'quiet-episode',active:true});
    const send=f.fake.send.bind(f.fake);f.fake.send=async()=>{throw Error('agent_request_outcome_unknown');};
    const out=await f.service.dispatch(room,{title:'unknown',tier:'标准',brief:f.brief,workdir:dirs[1]});
    assert.equal(out.status,'dispatching');
    const unknown=room.state.controller!.lines[2].rounds[0];await until(()=>!!unknown.dispatchUnknown,5000,'unknown dispatch recorded');
    f.fake.send=send;
    await f.service.dispatch(room,{title:'approval',tier:'高风险',brief:f.brief,workdir:dirs[2]});
    const notice=f.service.queueHost(room,'unknown receipt');room.append({event:'notice_unknown',notice_id:notice.id,error:'timeout'});
    f.service.reconcilePermissions(room,await f.fake.listAgents());
    const view=(await rpc.get(room.id)).view!;assert.deepEqual(view.attention.map(i=>i.kind),['dispatch','permission','unknown','unknown','quiet']);
    assert.equal(rpc.summary(room.id).attentionCount,view.attentionCount);
    const original=unknown.messageId;
    await f.service.retryDispatch(room,'L3');await until(()=>room.state.controller!.lines[2].rounds[0].sent,5000,'retry send lands');
    assert.equal(f.fake.agents.get(unknown.agentId!)!.sends[0],original);
    assert.equal(room.state.controller!.lines[2].rounds[0].dispatchUnknown,null);
  }finally{f.cleanup();}
});
test('T704 rejection reason remains the first decision and is forwarded in the controller queue',async()=>{
  const f=await controllerFixture();try{
    const room=await f.service.create(f.spec),pending=await f.service.dispatch(room,{title:'reject',tier:'高风险',brief:f.brief,workdir:f.copy});
    await f.service.decide(room,pending.pendingId!,false,'先缩小范围');
    const second=await f.service.decide(room,pending.pendingId!,true,'ignored',1);
    assert.equal(second.status,'already_decided');assert.equal(second.ok,false);assert.equal(second.approved,false);
    assert.match(second.error!,/已在另一端不派/);
    assert.ok(room.state.controller!.notices.some(n=>n.text.includes('先缩小范围')));assert.equal(room.state.controller!.lines.length,0);
  }finally{f.cleanup();}
});
test('T704 dead permission is interrupted but excluded from all shared attention counts',async()=>{
  const f=await controllerFixture();try{
    f.fake.responder=()=>({permission:{name:'shell'},gate:new Promise(()=>{})});const room=await f.service.create(f.spec);
    const result=await f.service.dispatch(room,{title:'permission',tier:'标准',brief:f.brief,workdir:f.copy});
    const impl=await f.sent(room);await until(()=>impl.round.sent&&f.fake.agents.get(impl.agentId)!.pending.length>0,5000,'permission pending');
    const line=impl.line,round=impl.round;f.service.attention(room,line,round,'permission','shell');
    const rpc=new ControllerRpc(f.service);assert.equal((await rpc.get(room.id)).view!.attentionCount,1);
    f.fake.agents.get(impl.agentId)!.status='closed';f.fake.agents.get(impl.agentId)!.pending=[];
    f.service.reconcilePermissions(room,await f.fake.listAgents());
    const view=(await rpc.get(room.id)).view!;assert.equal(round.phase,'interrupted');assert.equal(view.attentionCount,0);
    assert.ok(view.attention.some(item=>item.title.includes('中断待核')&&!item.counted));
    assert.equal(rpc.summary(room.id).attentionCount,view.attentionCount);assert.equal(f.fake.readCalls.length,0);
  }finally{f.cleanup();}
});
