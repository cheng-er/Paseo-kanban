import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {roomCards} from '../shared/core/room-cards.ts';
import {notificationEnvelope,readNotificationDisplay} from '../shared/core/notification-display.ts';

test('T741 a batch remains grouped while counting every undecided request',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),copy2=path.join(f.home,'copy-2');fs.mkdirSync(copy2);
  const a=await f.service.dispatch(room,{title:'one',tier:'高风险',brief:f.brief,workdir:f.copy});
  await f.service.dispatch(room,{title:'two',tier:'高风险',brief:f.brief,workdir:copy2});
  const before=f.service.attentionView(room);assert.equal(before.items.length,1);assert.equal(before.count,2);
  await f.service.decide(room,a.pendingId!,false,'重复');assert.equal(f.service.attentionView(room).count,1);
  const b=room.state.controller!.pending.find(p=>p.decision===null)!;
  await f.service.decide(room,b.id,false,'缩小范围');
  const card=roomCards(room.state,room.events).find(c=>c.data.batchId)!;
  assert.equal(card.data.title,'派活已处理');assert.equal(f.service.attentionView(room).count,0);
 }finally{f.cleanup();}
});
test('T741 checked rounds update their original dispatch card to reported',async()=>{
 const f=await controllerFixture();try{
  f.fake.responder=()=>({gate:new Promise(()=>{})});const room=await f.service.create(f.spec);
  await f.service.dispatch(room,{title:'report',tier:'标准',brief:f.brief,workdir:f.copy});
  room.append({event:'round_checked',line_id:'L1',round:1,checks:[],verdict:null,result_path:f.copy+'/DELIVERY.md',report:'verified',elapsed_ms:1});
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='dispatch')!;
  assert.equal(card.data.title,'L1 · 已回报');assert.equal(card.data.rows![0].status,'已回报');
 }finally{f.cleanup();}
});
test('T741 rejection notification title does not repeat its reason summary',()=>{
 const text='派活「清理」已拒绝：目录属于别人';
 const display=readNotificationDisplay(notificationEnvelope('00000000-0000-4000-8000-000000000001',[{kind:'system',text}],text))!;
 assert.notEqual(display.title,display.summary);assert.match(display.summary,/目录属于别人/);assert.equal(display.fullText,text);
});
