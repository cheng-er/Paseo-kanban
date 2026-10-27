import test from 'node:test';
import assert from 'node:assert/strict';
import {decisionFeedback} from '../shared/core/decision-feedback.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
test('T776 same response succeeds and the opposite response names the winning decision',()=>{
 assert.equal(decisionFeedback('approve',{status:'already_processed',approved:true}),null);
 assert.equal(decisionFeedback('reject',{status:'already_processed',approved:true}),'已在另一台设备处理：已同意');
 assert.equal(decisionFeedback('approve',{status:'already_processed',approved:false}),'已在另一台设备处理：不派');
});
test('T776 concurrent devices retain one decision and report its exact outcome',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  const pending=await f.service.dispatch(room,{title:'two devices',tier:'高风险',brief:f.brief,workdir:f.copy});
  const seq=room.state.lastSeq;
  const [winner,loser]=await Promise.all([f.service.decide(room,pending.pendingId!,false,'范围不符',seq,'device-a'),f.service.decide(room,pending.pendingId!,true,'',seq,'device-b')]);
  assert.equal(winner.status,'rejected');assert.equal(loser.ok,false);assert.equal(loser.status,'already_decided');assert.equal(loser.approved,false);
  assert.equal(room.events.filter(e=>e.event==='dispatch_decided').length,1);
  assert.match(String(loser.error),/已在另一端不派.*同意没有生效/);
  // F2-m10: the server carries the decided instant; the device renders it in local time.
  const decidedAt=room.events.find(e=>e.event==='dispatch_decided')!.ts;
  const when=`${String(new Date(decidedAt).getHours()).padStart(2,'0')}:${String(new Date(decidedAt).getMinutes()).padStart(2,'0')}`;
  assert.equal(decisionFeedback('approve',loser),`这条已在另一端不派（${when}），同意没有生效`);
  assert.match(String(decisionFeedback('reject',{status:'already_processed',approved:true,decidedAt,note:'另一端已同意'})),/已在另一台设备处理：已同意（\d{2}:\d{2}）/);
  assert.match(String(decisionFeedback('approve',{status:'already_processed',approved:true,decidedAt,note:'另一端已同意'})),/另一端已同意（\d{2}:\d{2}）/);
 }finally{f.cleanup();}
});
