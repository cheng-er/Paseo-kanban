import test from 'node:test';import assert from 'node:assert/strict';
import {openingEnvelope,readOpeningDisplay} from '../shared/core/opening-display.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
test('T722 folding is lossless and does not capture ordinary user messages',()=>{
 const id='12345678-1234-1234-1234-123456789abc',instructions='Full room instructions\nDo not read memory.',message='用户的第一句话\n以及完整任务';const sent=openingEnvelope(id,instructions)+'\n\n'+message;
 assert.deepEqual(readOpeningDisplay(sent),{roomId:id,instructions,message});assert.equal(readOpeningDisplay('房间说明仅是一个普通标题'),null);assert.equal(readOpeningDisplay('引用：'+sent),null);assert.equal(readOpeningDisplay(openingEnvelope('invalid',instructions)),null);
});
test('T722 native model receives the full opening and first message while presentation can fold it',async()=>{
 let now=Date.now();const f=await controllerFixture({clock:()=>now});try{const room=await f.service.create({...f.spec,firstMessage:'original user request'});f.fake.observed.add(room.state.controller!.agentId!);const sent:string[]=[],send=f.fake.send.bind(f.fake);f.fake.send=async(...args)=>{sent.push(args[1]);return send(...args);};await f.service.deliver(room);now+=2000;assert.equal((await f.service.deliver(room)).sent,true);assert.equal(sent.length,1);const data=readOpeningDisplay(sent[0]);assert.ok(data);assert.match(data.instructions,/plan set/);assert.match(data.instructions,/不要读记忆库/);assert.equal(data.message,'original user request');assert.equal(sent[0].split('【讨论室开场说明 ·').length-1,1);
 }finally{f.cleanup();}
});
