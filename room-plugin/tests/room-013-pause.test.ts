import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
test('T770 pause keeps running lines and queues reports for one resumed batch',async()=>{
 let now=10000;const f=await controllerFixture({clock:()=>now});try{
  const room=await f.service.create(f.spec),controller=room.state.controller!.agentId!;
  await f.fake.send(controller,'ready','pause-ready');await until(()=>f.fake.agents.get(controller)!.status==='idle');
  f.fake.responder=()=>({gate:new Promise(()=>{})});
  const line=await f.service.dispatch(room,{title:'running',tier:'标准',brief:f.brief,workdir:f.copy});
  await until(()=>room.state.controller!.lines[0].rounds[0].sent);
  const copy2=path.join(f.home,'copy2');fs.mkdirSync(copy2);
  const pending=await f.service.dispatch(room,{title:'approval',tier:'高风险',brief:f.brief,workdir:copy2});
  await f.service.setPaused(room,true,room.state.lastSeq,'pause-device');
  assert.equal(room.state.controller!.paused,true);
  await assert.rejects(f.service.decide(room,pending.pendingId!,true,'',room.state.lastSeq,'approve-paused'),/房间已暂停/);
  assert.equal(room.state.controller!.pending[0].decision,null);
  await assert.rejects(f.service.dispatch(room,{title:'new',tier:'标准',brief:f.brief,workdir:copy2}),/房间已暂停/);
  for(const n of ['a','b'])room.append({event:'notice_queued',notice_id:'pause-result-'+n,message_id:'pause-result-message-'+n,line_id:line.line,round:1,kind:'result',text:'回报 '+n});
  assert.equal((await f.service.deliver(room)).sent,false);now+=60000;assert.equal((await f.service.deliver(room)).sent,false);
  assert.equal(room.state.controller!.lines[0].rounds[0].phase,'running');
  await f.service.setPaused(room,false,room.state.lastSeq,'resume-device');
  await f.service.deliver(room);now+=2100;const result=await f.service.deliver(room);assert.equal(result.sent,true,result.reason);
  const delivered=room.events.filter(e=>e.event==='notice_delivered');assert.equal(delivered.length,1);
  assert.ok(delivered[0].event==='notice_delivered'&&delivered[0].member_ids!.includes('pause-result-a')&&delivered[0].member_ids!.includes('pause-result-b'));
  assert.equal((await f.service.deliver(room)).sent,false);
 }finally{f.cleanup();}
});
