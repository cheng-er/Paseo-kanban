import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
import {validateEvents} from '../shared/core/validate.ts';

function gate(){let release!:()=>void;const promise=new Promise<void>(r=>release=r);return {promise,release};}

test('review rejects an unsettled current session missing from the fresh snapshot',async()=>{
 const f=await controllerFixture(),turn=gate();
 try {
  const room=await f.service.create(f.spec);
  f.fake.responder=()=>({reply:'held',gate:turn.promise});
  await f.service.dispatch(room,{title:'audit',tier:'标准',workdir:f.copy,brief:f.brief});
  const {line,round,agentId}=await f.sent(room);await until(()=>round.sent);
  const original=f.fake.listAgents.bind(f.fake);
  f.fake.listAgents=async()=>{const snapshot=await original();snapshot.delete(agentId);return snapshot;};
  await assert.rejects(f.service.review(room,line.id,f.brief),/先停止/);
  assert.equal(line.rounds.length,1);
  assert.equal(f.fake.agents.get(agentId)!.status,'running');
  assert.deepEqual(validateEvents(room.events),[]);
 } finally {turn.release();f.cleanup();}
});

test('stop cancels a session that was created and sent while waiting for the planner',async()=>{
 const f=await controllerFixture(),creation=gate(),planner=gate(),turn=gate();let held:Promise<unknown>|undefined;
 try {
  const room=await f.service.create(f.spec);
  f.fake.responder=()=>({reply:'held',gate:turn.promise});f.fake.createGate=creation.promise;
  const before=f.fake.createEntered;
  await f.service.dispatch(room,{title:'audit',tier:'标准',workdir:f.copy,brief:f.brief});
  const line=room.state.controller!.lines[0],round=line.rounds[0];
  await until(()=>f.fake.createEntered>before);
  held=(f.service as any).planner.run('plans',()=>planner.promise);
  const stopping=f.service.stop(room,line.id,'audit-stop');
  await Promise.resolve();await Promise.resolve();
  assert.equal(round.agentId,null);
  creation.release();await until(()=>round.sent);
  planner.release();await held;
  const reply=await stopping;
  assert.equal(reply.ok,true);
  assert.notEqual(f.fake.agents.get(round.agentId!)!.status,'running');
  assert.ok(room.events.some(e=>e.event==='stop_requested'&&e.command_id==='audit-stop'));
  assert.ok(f.fake.log.some(x=>x.startsWith('cancel ')));
  assert.deepEqual(validateEvents(room.events),[]);
 } finally {creation.release();planner.release();turn.release();if(held)await held;f.cleanup();}
});
