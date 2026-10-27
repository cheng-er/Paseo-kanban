import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';
import {controllerFixture} from './helpers/controller-fixture.ts';
test('T754 who is a complete readonly overlap snapshot including idle lines and pending requests',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'active',tier:'照做',brief:f.brief,workdir:f.copy});
  const parent=path.dirname(f.copy),other=path.join(parent,'copy-other');fs.mkdirSync(other);await f.service.dispatch(room,{title:'approval',tier:'高风险',brief:f.brief,workdir:other});
  const before=room.state.lastSeq,result=f.service.who(parent);assert.equal(result.ok,true);assert.equal(result.overlaps.length,2);assert.deepEqual(result.overlaps.map(x=>x.kind),['line','pending']);assert.equal(room.state.lastSeq,before);assert.equal(result.overlaps[0].controllerId,room.state.controller!.agentId);
  assert.equal(f.service.who(f.copy).overlaps.length,1);assert.equal(f.service.who(other).overlaps.length,1);
  room.state.controller!.lines[0].done=true;assert.equal(f.service.who(f.copy).overlaps.length,0);room.state.closed={outcome:'测试结束',seq:before,ts:new Date().toISOString(),sessions:'kept'};assert.equal(f.service.who(parent).overlaps.length,0);
 }finally{f.cleanup();}
});
test('T754 who cannot disguise invalid paths or incomplete records as an empty complete query',async()=>{
 const f=await controllerFixture();try{assert.throws(()=>f.service.who(path.join(f.home,'missing')),/目录/);f.store.loadErrors.push({roomId:'broken',error:'corrupt'});assert.throws(()=>f.service.who(f.copy),/记录/);}finally{f.cleanup();}
});

test('T753 who answers from the complete ledger while an observation error leaves ready true, and refuses once recovery is lost',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'observed',tier:'照做',brief:f.brief,workdir:f.copy});
  f.service.reportError(Error('observation tick failed'));f.service.reportError(Error('room tick failed'),room.id);const health=f.service.health(room.id);assert.equal(health.ready,true);assert.match(String(health.error),/room tick failed/);assert.match(String(f.service.health().error),/observation tick failed/);
  const before=room.state.lastSeq,result=f.service.who(f.copy);assert.equal(result.ok,true);assert.equal(result.overlaps.length,1);assert.equal(result.overlaps[0].roomId,room.id);assert.equal(room.state.lastSeq,before);
  f.service.observationLost('connection dropped');assert.equal(f.service.health().ready,false);assert.throws(()=>f.service.who(f.copy),/恢复中/);
 }finally{f.cleanup();}
});
