import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
test('T777 takeover preserves the session and requires explicit bypass consent',async()=>{
 const f=await controllerFixture();try{
  const agentId=await f.fake.createAgent({provider:'claude',model:'haiku',thinking:null,mode:'default',cwd:f.project,title:'existing',env:{},idempotencyKey:'existing-takeover',workspaceId:f.spec.workspaceId});
  await assert.rejects(f.service.create({...f.spec,controller:{source:'existing',agentId}}),/bypass/);
  const history=f.fake.agents.get(agentId)!.timeline;
  const room=await f.service.create({...f.spec,controller:{source:'existing',agentId,switchBypass:true}});
  assert.equal(room.state.controller!.agentId,agentId);assert.equal(f.fake.agents.get(agentId)!.mode,'bypassPermissions');
  assert.equal(f.fake.agents.get(agentId)!.timeline,history);assert.equal(f.fake.agents.size,1);
  assert.equal(f.fake.readCalls.length+f.fake.turnReads.length,0);
  assert.equal(room.state.controller!.notices.length,0,'takeover must not manufacture a host message');
 }finally{f.cleanup();}
});
