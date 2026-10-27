import test from 'node:test';
import assert from 'node:assert/strict';
import {cardRecordedTime} from '../shared/core/card-time.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {roomCards} from '../shared/core/room-cards.ts';
test('T744/F1-B11 recorded times use the device zone; an explicit zone still overrides',()=>{
 const ts='2026-10-07T00:15:00Z';
 assert.equal(cardRecordedTime(ts),new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(ts)));
 assert.equal(cardRecordedTime(ts,'America/Los_Angeles'),'17:15');
 assert.throws(()=>cardRecordedTime(ts,'not-a-zone'));
});
test('T744 new room freezes the configured zone in its ledger and cards',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  assert.equal(room.state.controller!.timezone,'Asia/Shanghai');
  room.append({event:'room_timezone_set',timezone:'America/Los_Angeles'});
  await f.service.dispatch(room,{title:'timezone',tier:'标准',brief:f.brief,workdir:f.copy});
  assert.ok(roomCards(room.state,room.events).every(card=>card.data.timezone==='America/Los_Angeles'));
 }finally{f.cleanup();}
});
