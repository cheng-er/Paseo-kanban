import test from 'node:test';import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
import {ControllerEngine} from '../server/controller-engine.ts';

// O07: a deferred archive intent backs off (5 min, doubling, 1 h max) instead of asking the daemon
// every second; a newer ledger event retries it early, and an explicit host retry runs at once.
test('O07 a deferred archive intent backs off, retries on a new ledger event, and retries at once on demand',async()=>{
 let now=Date.parse('2026-10-17T12:00:00Z');
 const f=await controllerFixture({clock:()=>now});
 try{
  const room=await f.service.create(f.spec);
  const out=await f.service.dispatch(room,{title:'延后归档',tier:'照做',brief:f.brief,workdir:f.copy});
  assert.equal(out.status,'dispatching',out.error);
  const sent=await f.sent(room);
  await until(()=>f.fake.agents.get(sent.agentId)!.status==='idle');
  f.service.sessionArchiver.intend(room,'implementation',sent.line,sent.round,sent.agentId);
  let metadataCalls=0;const metadata=f.fake.agentMetadata.bind(f.fake);
  f.fake.agentMetadata=async id=>{metadataCalls++;return metadata(id);};
  const run=()=>f.service.sessionArchiver.run(room),intent=()=>room.state.controller!.archives!.find(a=>a.id==='agent:'+sent.agentId)!;
  await run();
  assert.equal(metadataCalls,1,'a new intent is checked at once');
  assert.equal(intent().status,'deferred');
  await run();
  assert.equal(metadataCalls,1,'still deferred: no daemon call before the backoff expires');
  now+=5*60_000-1;await run();
  assert.equal(metadataCalls,1,'one millisecond before the backoff: still no call');
  now+=1;await run();
  assert.equal(metadataCalls,2,'at five minutes the deferred intent is checked again');
  assert.equal(intent().status,'deferred');
  now+=1000;room.append({event:'controller_activity_observed',agent_id:room.state.controller!.agentId!,at:new Date(now).toISOString()});
  await run();
  assert.equal(metadataCalls,3,'a new ledger event retries before the backoff expires');
  const beforeRetry=metadataCalls;
  await f.service.sessionArchiver.retry(room,intent().id,'o07-retry');
  assert.equal(metadataCalls,beforeRetry+1,'the host retry ignores the backoff');
 }finally{f.cleanup();}
});

test('O07 a closed room with no unfinished archive intent is skipped by the background engine',async()=>{
 const f=await controllerFixture();
 try{
  const room=await f.service.create(f.spec);
  await f.service.finishRoom(room,false);
  assert.ok(room.state.closed);
  let runs=0;const run=f.service.sessionArchiver.run.bind(f.service.sessionArchiver);
  f.service.sessionArchiver.run=async r=>{runs++;return run(r);};
  const engine=new ControllerEngine(f.service);await engine.tick();
  assert.equal(runs,0,'nothing to archive in a closed room: skip the archiver pass');
  f.service.sessionArchiver.intend(room,'controller',null,null,room.state.controller!.agentId!);
  await engine.tick();
  assert.equal(runs>0,true,'an unfinished intent still gets its pass');
  await engine.stop();
 }finally{f.cleanup();}
});
