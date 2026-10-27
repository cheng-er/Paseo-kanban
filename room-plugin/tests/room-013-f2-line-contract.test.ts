import test from 'node:test';
import assert from 'node:assert/strict';
import {lineRpc} from '../shared/contracts.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';

// The acceptance miss: the service already returned `paused` but the wire schema
// dropped it, so `room-line status` could never see it. Parse the real command
// result through the production contract both ways.
test('F2-I6 status 结果经 lineRpc 契约解析后仍带 paused',async()=>{
 const f=await controllerFixture();
 try{
  const room=await f.service.create(f.spec);
  const input={requestId:'s-1',roomId:room.id,command:'status',line:null,options:{},callerId:null};
  const before=lineRpc.output.parse(await f.service.command(input as any));
  assert.equal(before.paused,false);
  await f.service.setPaused(room,true,room.state.lastSeq,'pause-wire');
  const after=lineRpc.output.parse(await f.service.command({...input,requestId:'s-2'} as any));
  assert.equal(after.paused,true,'暂停后契约输出必须带 paused');
  await f.service.setPaused(room,false,room.state.lastSeq,'unpause-wire');
  assert.equal(lineRpc.output.parse(await f.service.command({...input,requestId:'s-3'} as any)).paused,false);
 }finally{f.cleanup();}
});
