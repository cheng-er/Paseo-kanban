import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';

// 0.18 presets: r1 regressions adapted from independent review S02/S03/S04/S09.
test('r1 B02: unsupported preset thinking is rejected with or without overrides and approval',async()=>{
 for(const approval of [false,true])for(const override of [false,true]){
  const f=await controllerFixture();try{
   const tier=f.tiers[0];Object.assign(tier,{provider:'claude',model:'haiku',thinking:'xhigh',approval});
   const room=await f.service.create(f.spec),input={title:'strict',tier:tier.name,brief:f.brief,workdir:f.copy,...(override?{fast:false}:{})};
   await assert.rejects(f.service.dispatch(room,input),/思考强度/);
   assert.equal(room.state.controller!.pending.length,0);assert.equal(room.state.controller!.lines.length,0);assert.equal(tier.thinking,'xhigh');
  }finally{f.cleanup();}
 }
});
for(const race of ['close','withdraw','busy'] as const)test(`r1 B03: ${race} during introduction prevents notice preparation and send`,async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),id=room.state.controller!.agentId!;f.fake.observed.add(id);
  f.service.resetIntro(room,'async preparation');const notice=f.service.queueHost(room,'must remain unsent');
  let now=Date.now();(f.service as any).clock=()=>now;
  if(race==='busy'){await f.service.deliver(room);now+=2000;}
  let raced=false;(f.service as any).tierSettings=async()=>{if(!raced){raced=true;if(race==='close')await f.service.finishRoom(room,false);else if(race==='withdraw')room.append({event:'notice_withdrawn',notice_id:notice.id,reason:'withdraw during read'});else f.fake.agents.get(id)!.status='running';}return f.tiers;};
  const result=await f.service.deliver(room,race==='busy'?{}:{force:true,acknowledged:true,pendingCount:0});
  assert.equal(raced,true);assert.equal(result.sent,false);assert.ok(result.reason);assert.equal(f.fake.userMessages(id),0);
  assert.equal(room.events.filter(e=>e.event==='notice_prepared'||e.event==='notice_sending').length,0);
  if(race==='busy'){f.fake.agents.get(id)!.status='idle';now+=2000;await f.service.deliver(room);now+=2000;assert.equal((await f.service.deliver(room)).sent,true);}
 }finally{f.cleanup();}
});

test('r1 B03: final metadata await rechecks pause, binding, withdrawal and busy activity',async()=>{
 for(const race of ['pause','binding','withdraw','busy']){
  const f=await controllerFixture();try{
   const room=await f.service.create(f.spec),id=room.state.controller!.agentId!;f.fake.observed.add(id);const notice=f.service.queueHost(room,'old');
   let now=Date.now();(f.service as any).clock=()=>now;if(race==='busy'){await f.service.deliver(room);now+=2000;}
   const list=f.fake.listAgents.bind(f.fake);let raced=false;
   f.fake.listAgents=async()=>{const result=await list();if(!raced&&notice.prepared){raced=true;if(race==='pause')room.append({event:'room_pause_changed',paused:true,actor:'host',request_id:'test-pause'});else if(race==='binding')(f.service as any).binding.add(room.id);else if(race==='busy')f.fake.agents.get(id)!.status='running';else room.append({event:'notice_withdrawn',notice_id:notice.id,reason:'withdraw before send'});}return result;};
   const result=await f.service.deliver(room,race==='busy'?{}:{force:true,acknowledged:true,pendingCount:0});
   assert.equal(raced,true);assert.equal(result.sent,false);assert.equal(f.fake.userMessages(id),0);assert.equal(room.events.some(e=>e.event==='notice_sending'),false);
  }finally{f.cleanup();}
 }
});
