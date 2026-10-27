import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';
import {controllerFixture} from './helpers/controller-fixture.ts';

// B05: a ledger write failure is the only one that makes a room read-only; the host must see
// 「房间只读」 once and a next step. (A room.md / snapshot failure no longer takes this path.)
test('B05 a ledger write failure says 房间只读 once and names the reload step',async()=>{
 const f=await controllerFixture(),sync=fs.fsyncSync;
 try{
  const room=await f.service.create(f.spec);
  fs.fsyncSync=()=>{throw Error('EPERM 记录文件被占用');};
  assert.throws(()=>room.append({event:'controller_activity_observed',agent_id:room.state.controller!.agentId!,at:new Date().toISOString()}),/账本或派生文件写失败/);
  fs.fsyncSync=sync;
  let message='';try{room.assertWritable();}catch(error){message=error instanceof Error?error.message:String(error);}
  assert.equal((message.match(/房间只读/g)??[]).length,1,'one prefix only');
  assert.match(message,/账本或派生文件写失败（.+/);
  assert.match(message,/重载插件：paseo plugin reload discussion-room/);
  const out=await f.service.command({requestId:'readonly-1',roomId:room.id,command:'dispatch',line:null,callerId:null,options:{}});
  assert.equal(out.ok,false);
  assert.equal((out.error!.match(/房间只读/g)??[]).length,1,'the command path adds no second prefix');
  assert.match(out.error!,/paseo plugin reload discussion-room/);
 }finally{fs.fsyncSync=sync;f.cleanup();}
});
