import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {TimelineOutbox} from '../server/timeline-outbox.ts';

test('deleted controller: repeated projection never appends, keeps pending cards, and logs once',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),before=room.events.length,logs:string[]=[];let calls=0;
  const box=new TimelineOutbox(f.store,async()=>{calls++;throw Error('Unknown agent');},s=>logs.push(s),async()=>new Set());
  for(let i=0;i<5;i++)await box.flush();
  assert.equal(calls,0);assert.equal(box.pending,1);assert.equal(logs.length,1);
  assert.equal(room.events.length,before,'missing target must not close or archive the room');
  assert.equal(f.fake.readCalls.length,0);assert.equal(room.state.controller!.archived,false);
 }finally{f.cleanup();}
});

test('unavailable registry blocks writes; later availability and replacement binding resume projection',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),id=room.state.controller!.agentId!;let targets:Set<string>|null=null,fail=false;const calls:string[]=[];
  const box=new TimelineOutbox(f.store,async id=>{calls.push(id);},()=>{},async()=>{if(fail)throw Error('registry unavailable');return targets;});
  await box.flush();assert.equal(calls.length,0);assert.equal(box.pending,1);
  fail=true;await assert.rejects(box.flush(),/registry unavailable/);assert.equal(calls.length,0);fail=false;
  targets=new Set([id]);await box.flush();assert.deepEqual(calls,[id]);assert.equal(box.pending,0);
  const replacement=await f.fake.createAgent({provider:'claude',model:'haiku',thinking:null,mode:'bypassPermissions',cwd:f.project,title:'replacement',env:{},idempotencyKey:'replacement',workspaceId:f.spec.workspaceId});
  await f.service.bind(room,replacement,f.spec.workspaceId,false,'existing');
  await box.flush();assert.deepEqual(calls,[id]);
  targets=new Set([replacement]);await box.flush();assert.equal(calls.at(-1),replacement);assert.equal(box.pending,0);
 }finally{f.cleanup();}
});

test('delete between registry check and append: next registry snapshot stops subsequent writes',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),id=room.state.controller!.agentId!;let targets=new Set([id]),calls=0;
  const box=new TimelineOutbox(f.store,async()=>{calls++;targets=new Set();throw Error(`Unknown agent '${id}'`);},()=>{},async()=>targets);
  await box.flush();for(let i=0;i<4;i++)await box.flush();assert.equal(calls,1);assert.equal(box.pending,1);
 }finally{f.cleanup();}
});

test('persisted but unloaded controller: Unknown agent suspends retries until real activity',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),id=room.state.controller!.agentId!,logs:string[]=[];let calls=0,loaded=false;
  const box=new TimelineOutbox(f.store,async()=>{calls++;if(!loaded)throw Error(`Request failed: Unknown agent '${id}' requestType=agent.timeline.append.request code=handler_error`);},s=>logs.push(s),async()=>new Set([id]));
  for(let i=0;i<8;i++)await box.flush();
  assert.equal(calls,1);assert.equal(box.pending,1);assert.equal(logs.length,1);assert.match(logs[0],/suspended.*retained/);
  loaded=true;await box.flush();assert.equal(calls,1,'registry membership alone must not unblock an unloaded session');
  box.observeActivity('unrelated');await box.flush();assert.equal(calls,1);
  box.observeActivity(id);await box.flush();assert.equal(calls,2);assert.equal(box.pending,0);
  assert.equal(f.fake.readCalls.length,0);assert.equal(f.fake.agents.get(id)!.sends.length,0);
 }finally{f.cleanup();}
});

test('an unloaded target does not block other rooms or a replacement controller',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),id=room.state.controller!.agentId!,other=await f.service.create({...f.spec,shortName:'other',recordDir:f.spec.recordDir+'-other'}),otherId=other.state.controller!.agentId!,calls:string[]=[];
  const box=new TimelineOutbox(f.store,async target=>{calls.push(target);if(target===id)throw Error(`Unknown agent '${id}'`);},()=>{},async()=>new Set((await f.fake.listAgents()).keys()));
  await box.flush();await box.flush();assert.deepEqual(calls,[id,otherId]);assert.equal(box.pending,1);
  const replacement=await f.fake.createAgent({provider:'claude',model:'haiku',thinking:null,mode:'bypassPermissions',cwd:f.project,title:'replacement',env:{},idempotencyKey:'new-live-target',workspaceId:f.spec.workspaceId});
  await f.service.bind(room,replacement,f.spec.workspaceId,false,'existing');await box.flush();assert.equal(calls.at(-1),replacement);assert.equal(box.pending,0);
 }finally{f.cleanup();}
});

test('activity received during a failed append allows a fresh attempt; other errors remain retryable',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),id=room.state.controller!.agentId!;let calls=0;
  const box=new TimelineOutbox(f.store,async()=>{calls++;if(calls===1){box.observeActivity(id);throw Error(`Unknown agent '${id}'`);}if(calls===2)throw Error('transport interrupted');},()=>{},async()=>new Set([id]));
  assert.equal(typeof box.observeActivity,'function');
  await box.flush();await box.flush();await box.flush();assert.equal(calls,3);assert.equal(box.pending,0);
 }finally{f.cleanup();}
});
