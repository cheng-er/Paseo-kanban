import test from 'node:test';import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
import {TimelineOutbox} from '../server/timeline-outbox.ts';
import {roomCards} from '../shared/core/room-cards.ts';

for(const tier of ['标准','高风险'])test('T731 '+tier+' restart updates the original dispatch card to interrupted without timeline reads',async()=>{
 const f=await controllerFixture();try{
  f.fake.responder=()=>({gate:new Promise(()=>{})});const room=await f.service.create(f.spec);
  const pending=await f.service.dispatch(room,{title:'restart case',tier,brief:f.brief,workdir:f.copy});
  if(pending.pendingId)await f.service.decide(room,pending.pendingId,true,'');
  const round=room.state.controller!.lines[0].rounds[0];await until(()=>round.sent,5000,'first round sent');
  const before=roomCards(room.state,room.events).find(c=>c.data.type==='dispatch')!;
  const received=new Map<string,any>(),outbox=new TimelineOutbox(f.store,async(_agent,card)=>{received.set(card.id,card);},()=>{},async()=>new Set((await f.fake.listAgents()).keys()));await outbox.flush();
  f.fake.restart();await f.service.restore();await outbox.flush();
  const after=received.get(before.id);assert.equal(received.size,2);assert.equal(after.id,before.id);
  assert.equal(after.data.rows[0].status,'被打断 · 中断待核');
  assert.equal(f.fake.readCalls.length,0);assert.equal(f.fake.turnReads.length,0);
  await f.service.resume(room,'L1');await until(()=>round.phase==='running',5000,'resumed round running');await outbox.flush();assert.notEqual(received.get(before.id).data.rows[0].status,'被打断 · 中断待核');
 }finally{f.cleanup();}
});
