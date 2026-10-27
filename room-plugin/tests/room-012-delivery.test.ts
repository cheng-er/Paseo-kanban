import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerService} from '../server/controller.ts';
import {RoomStore} from '../server/store.ts';
import {until} from './helpers/fake.ts';

async function fixture(){
  const f=await controllerFixture();let now=Date.now();
  f.service=new ControllerService({adapter:f.fake,store:f.store,catalog:f.catalog,commandPath:f.service.commandPath,tierSettings:f.service.tierSettings,clock:()=>now});
  f.service.recordsLoaded();await f.service.restore();
  const room=await f.service.create(f.spec),id=room.state.controller!.agentId!;f.fake.observed.add(id);
  return {...f,room,id,advance:(ms:number)=>{now+=ms;},time:()=>now};
}
test('T703/U05/U06 idle 2s, one merged batch, persistent 30s cooldown, and permissions reset idle evidence',async()=>{
  const f=await fixture();try{
    f.service.queueSystem(f.room,'甲');f.service.queueSystem(f.room,'乙');
    assert.equal((await f.service.deliver(f.room)).sent,false);f.advance(1999);
    assert.equal((await f.service.deliver(f.room)).sent,false);f.advance(1);
    assert.equal((await f.service.deliver(f.room)).sent,true);
    const sends=f.fake.agents.get(f.id)!.sends;assert.equal(sends.length,1);assert.match(f.fake.agents.get(f.id)!.timeline.filter(i=>i.type==='user_message')[0].text??'',/甲[\s\S]*乙/);
    assert.equal(f.room.state.controller!.notices.filter(n=>n.status==='delivered').length,2);
    await until(()=>f.fake.agents.get(f.id)!.status==='idle');f.service.queueSystem(f.room,'丙');
    assert.equal((await f.service.deliver(f.room)).sent,false);
    f.advance(29999);assert.equal((await f.service.deliver(f.room)).sent,false);f.advance(1);
    assert.equal((await f.service.deliver(f.room)).sent,true);
    await until(()=>f.fake.agents.get(f.id)!.status==='idle');f.service.queueSystem(f.room,'丁');
    const next=new ControllerService({adapter:f.fake,store:f.store,catalog:f.catalog,commandPath:f.service.commandPath,tierSettings:f.service.tierSettings,clock:f.time});next.recordsLoaded();await next.restore();
    f.advance(1000);assert.equal((await next.deliver(f.room)).sent,false);
    f.fake.agents.get(f.id)!.pending=[{id:'permission',name:'tool',kind:'tool',title:null}];f.advance(30000);
    assert.equal((await next.deliver(f.room)).sent,false);f.fake.agents.get(f.id)!.pending=[];
    assert.equal((await next.deliver(f.room)).sent,false);f.advance(2000);assert.equal((await next.deliver(f.room)).sent,true);
    assert.equal(f.fake.readCalls.length,0);
  }finally{f.cleanup();}
});
test('T703/N06 a missing receipt freezes the whole batch; retry keeps messageId and manual delivery sends nothing',async()=>{
  for(const decision of ['retry','delivered'] as const){
    const f=await fixture();try{
      f.service.queueSystem(f.room,'甲');f.service.queueSystem(f.room,'乙');
      const original=f.fake.send.bind(f.fake),attempts:{id:string,text:string}[]=[];
      f.fake.send=async(id,text,messageId)=>{attempts.push({id:messageId,text});throw Error('request timed out');};
      await f.service.deliver(f.room);f.advance(2000);await f.service.deliver(f.room);
      assert.ok(f.room.state.controller!.notices.every(n=>n.status==='unknown'));
      f.advance(60000);await f.service.deliver(f.room);assert.equal(attempts.length,1);
      f.service.decideNotice(f.room,f.room.state.controller!.notices[1].id,decision);
      f.fake.send=async(id,text,messageId)=>{attempts.push({id:messageId,text});await original(id,text,messageId);};
      await f.service.deliver(f.room);f.advance(2000);await f.service.deliver(f.room);
      if(decision==='retry'){assert.equal(attempts.length,2);assert.deepEqual(attempts[1],attempts[0]);}
      else {assert.equal(attempts.length,1);assert.ok(f.room.state.controller!.notices.every(n=>n.status==='delivered'));}
    }finally{f.cleanup();}
  }
});
test('T703/R05 restart during send requires a decision and original batch retry without closed timeline reads',async()=>{
  const f=await fixture();try{
    f.service.queueSystem(f.room,'restart');const append=f.room.append.bind(f.room);
    f.room.append=event=>{if(event.event==='notice_delivered')throw Error('crash after send');return append(event);};
    await f.service.deliver(f.room);f.advance(2000);await assert.rejects(f.service.deliver(f.room),/crash after send/);
    await until(()=>f.fake.agents.get(f.id)!.status==='idle');
    const store=new RoomStore(()=>{});store.loadAll(()=>{});const room=store.get(f.room.id)!;
    const service=new ControllerService({adapter:f.fake,store,catalog:f.catalog,commandPath:f.service.commandPath,tierSettings:f.service.tierSettings,clock:f.time});service.recordsLoaded();await service.restore();
    assert.equal(room.state.controller!.notices[0].status,'unknown');
    service.decideNotice(room,room.state.controller!.notices[0].id,'retry');await service.deliver(room);f.advance(2000);await service.deliver(room);
    assert.equal(f.fake.agents.get(f.id)!.sends.length,1);assert.equal(room.state.controller!.notices[0].status,'delivered');assert.equal(f.fake.readCalls.length,0);store.close();
  }finally{f.cleanup();}
});
test('T703 same-line queued report replacement and errors enqueue without waking the controller',async()=>{
  const f=await fixture();try{
    f.fake.responder=()=>({gate:new Promise(()=>{})});await f.service.dispatch(f.room,{title:'line',tier:'标准',brief:f.brief,workdir:f.copy});
    const line=f.room.state.controller!.lines[0],round=line.rounds[0];
    f.service.notifyRound(f.room,line,round,'interrupted');f.service.notifyRound(f.room,line,round,'result');
    assert.equal(f.room.state.controller!.notices.filter(n=>n.lineId===line.id&&n.status==='queued').length,1);
    f.service.attention(f.room,line,round,'error','test-error');assert.equal(f.fake.agents.get(f.id)!.sends.length,0);
    f.service.repairNotices(f.room);assert.equal(f.room.state.controller!.notices.filter(n=>n.lineId===line.id&&n.status==='queued').length,1);
  }finally{f.cleanup();}
});
test('T703 an intermediate idle snapshot with remaining active work is not checked or reported',async()=>{
  const f=await fixture();try{
    f.fake.responder=()=>({gate:new Promise(()=>{})});await f.service.dispatch(f.room,{title:'steering',tier:'标准',brief:f.brief,workdir:f.copy});
    const impl=await f.sent(f.room);await until(()=>impl.round.sent);
    const line=impl.line,round=impl.round,list=f.fake.listAgents.bind(f.fake);
    f.fake.listAgents=async()=>{const agents=await list(),snapshot={...agents.get(impl.agentId)!,status:'idle' as const,activeTurnId:'remaining-turn'};agents.set(impl.agentId,snapshot);return agents;};
    await f.service.checkRound(f.room,line,round,'idle');assert.equal(round.checks,null);assert.equal(f.room.state.controller!.notices.length,0);assert.equal(f.fake.readCalls.length,0);
  }finally{f.cleanup();}
});
test('T703 a resumed round produces a new durable report and withdraws its older queued report',async()=>{
  const f=await fixture();try{
    f.fake.responder=()=>({gate:new Promise(()=>{})});await f.service.dispatch(f.room,{title:'resumed',tier:'标准',brief:f.brief,workdir:f.copy});
    const line=f.room.state.controller!.lines[0],round=line.rounds[0];
    // Seed the old report after dispatch has settled; a result check concurrent with lifecycle
    // changes is now deliberately discarded and is covered by the E2E stop/resume race test.
    await until(()=>round.sent);
    await f.service.checkRound(f.room,line,round,'unverified');const first=f.room.state.controller!.notices[0];
    f.room.append({event:'round_resumed',line_id:line.id,round:round.n,message_id:'resume-report',text:'continue',epoch:f.fake.daemonEpoch()});
    await f.service.checkRound(f.room,line,round,'unverified');f.service.repairNotices(f.room);
    assert.equal(first.status,'withdrawn');const queued=f.room.state.controller!.notices.filter(n=>n.status==='queued');assert.equal(queued.length,1);assert.notEqual(queued[0].id,first.id);
  }finally{f.cleanup();}
});
