import test from 'node:test';
import assert from 'node:assert/strict';
import {taskModelLabel} from '../shared/core/controller-presentation.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
import {roomCards,readRoomCard} from '../shared/core/room-cards.ts';

test('T730 task labels show the tier and dynamic model name once, without raw ids',()=>{
 const config={provider:'claude',model:'claude-opus-test',alias:'高风险',name:'Opus · 高风险'};
 assert.equal(taskModelLabel(config),'高风险 · Opus');
 assert.equal(taskModelLabel(config,'Opus 5.5'),'高风险 · Opus 5.5');
 assert.equal(taskModelLabel({...config,name:'高风险 · Opus'}),'高风险 · Opus');
 assert.equal(taskModelLabel({...config,name:config.model},null),'高风险 · 模型名称尚未取得');
 assert.equal(taskModelLabel({...config,name:'Custom',alias:undefined},'Future Model','Custom'),'Custom · Future Model');
});

test('T730 approval and dispatched cards carry frozen human model labels and provider context',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  await f.service.dispatch(room,{title:'approval',tier:'高风险',brief:f.brief,workdir:f.copy});
  await f.service.dispatch(room,{title:'direct',tier:'标准',brief:f.brief,workdir:f.copy});
  await until(()=>room.state.controller!.lines[0].rounds[0].sent,5000,'direct round sent');
  const cards=roomCards(room.state,room.events).filter(c=>c.data.type==='dispatch');
  assert.equal(cards.length,2);
  const pending=cards.find(c=>c.data.batchId)!.data.rows![0];
  assert.equal(pending.modelLabel,'高风险 · Opus 5.5');assert.equal(pending.provider,'claude');
  const direct=cards.find(c=>c.data.lineId)!.data.rows![0];
  assert.equal(direct.modelLabel,'标准 · SWE-2 Max');assert.equal(direct.provider,'devin');
  for(const card of cards){assert.ok(readRoomCard(card.data));assert.ok(!card.data.rows![0].modelLabel!.includes(card.data.rows![0].model));}
 }finally{f.cleanup();}
});
