import test from 'node:test';import assert from 'node:assert/strict';
import {notificationEnvelope,readNotificationDisplay} from '../shared/core/notification-display.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';

test('T735 notification presentation is bounded, keeps complete model context and ordinary messages',()=>{
 const roomId='e90523ef-a258-4b21-9ae7-eac8b599110e',full='完整说明\n'+('完整通知\n'.repeat(100));
 const text=notificationEnvelope(roomId,[{kind:'interrupted',lineId:'L5',text:'任务线被打断\n核对后再继续\n细节'.repeat(8)}],full),data=readNotificationDisplay(text)!;
 assert.equal(data.title,'L5 被打断 · 等你核对');assert.equal(data.fullText,full);assert.ok(data.summary.length<=100);assert.match(text,/完整说明/);
 assert.equal(notificationEnvelope(roomId,[{kind:'host',text:'ordinary'}],'ordinary'),'ordinary');assert.equal(readNotificationDisplay('普通用户消息'),null);assert.equal(readNotificationDisplay('【讨论室通知 · bad】\n{}\n【通知全文】\nbody'),null);
});
test('T735 real prepared batches preserve instructions and every member, and unknown retries freeze the envelope',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);room.append({event:'controller_intro_reset',reason:'T735 exercises pending introduction'});f.service.queueSystem(room,'待同意\n完整细节 A');f.service.queueSystem(room,'阶段收尾\n完整细节 B');f.service.queueHost(room,'主持人的原话');
  const attempts:{text:string;id:string}[]=[];f.fake.send=async(_id,text,id)=>{attempts.push({text,id});throw Error('outcome_unknown');};
  await f.service.deliver(room,{force:true,acknowledged:true,pendingCount:0});assert.equal(attempts.length,1);
  const data=readNotificationDisplay(attempts[0].text)!;assert.equal(data.title,'2 条通知已交给总控');assert.match(data.fullText,/完整细节 A/);assert.match(data.fullText,/完整细节 B/);assert.match(data.fullText,/主持人的原话/);assert.match(data.fullText,/不要读.*AIMemory/);
  const notice=room.state.controller!.notices[0];f.service.decideNotice(room,notice.id,'retry');await f.service.deliver(room,{force:true,acknowledged:true,pendingCount:0});assert.equal(attempts.length,2);assert.deepEqual(attempts[1],attempts[0]);assert.equal(f.fake.readCalls.length,0);
 }finally{f.cleanup();}
});
