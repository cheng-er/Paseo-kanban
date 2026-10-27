import test from 'node:test';
import assert from 'node:assert/strict';
import {Freshness,VerifiedPoll} from '../shared/core/freshness.ts';
import {stageGroups} from '../shared/core/stage-groups.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';

test('T705/H01 freshness ages independently: 29s enabled, 31s disabled, verified recovery enabled',()=>{
 const f=new Freshness();assert.equal(f.get(0).stale,true);f.verify(100);assert.equal(f.get(29100).stale,false);assert.equal(f.get(31100).stale,true);f.verify(31200);assert.equal(f.get(31200).stale,false);f.suspend();assert.equal(f.get(31201).stale,true);
});
test('T705/H02 responsive worker with a hung daemon cannot refresh evidence or accumulate requests',async()=>{
 let now=0,calls=0,release!:(value:string)=>void;const pending=new Promise<string>(r=>{release=r;});let fetch=async()=>{calls++;return 'verified';};
 const p=new VerifiedPoll(()=>fetch(),()=>now,()=>{});await p.refresh();assert.equal(p.freshness.get(now).stale,false);
 fetch=()=>{calls++;return pending;};const request=p.refresh();await Promise.resolve();now=31000;p.tick();assert.equal(p.freshness.get(now).stale,true);assert.match(p.error!,/超时/);void p.refresh();assert.equal(calls,2);
 release('late');await request;assert.equal(p.data,'verified');assert.equal(p.freshness.get(now).stale,true);fetch=async()=> 'restored';await p.refresh();assert.equal(p.data,'restored');assert.equal(p.freshness.get(now).stale,false);
});
test('T705 phase projection folds completed/future, keeps current open, and unclassified last',()=>{
 const lines=[{id:'a',phaseNumber:1},{id:'b',phaseNumber:2},{id:'c'}] as any;
 const executionPlan={revision:1,active:2,completed:[1],readyHint:null,definition:{version:1,stages:[{id:'one',title:'done',items:[]},{id:'two',title:'current',items:[]},{id:'three',title:'future',items:[{id:'p',title:'planned name'}]}]}} as any;
 const groups=stageGroups({executionPlan,lines});assert.deepEqual(groups.map(g=>g.collapsed),[true,false,true,false]);assert.deepEqual(groups.at(-1)!.lines.map(l=>l.id),['c']);assert.deepEqual(groups[2].planned,['planned name']);assert.equal(stageGroups({executionPlan:null,lines})[0].title,'尚未登记阶段');
});
test('T705 panel validates context through an actual daemon roundtrip; a worker-only reply is insufficient',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service),agentId=room.state.controller!.agentId!,workspaceId=room.state.controller!.workspaceId!;
  const r=await rpc.panel({agentId,workspaceId});assert.equal(r.binding?.roomId,room.id);assert.equal(r.binding?.role,'controller');assert.equal(r.context.agentId,agentId);assert.equal(r.view,null);
  const wrong=await rpc.panel({agentId,workspaceId:'other'});assert.match(wrong.error!,/工作区/);
  f.fake.listAgents=async()=>{throw Error('daemon unavailable');};await assert.rejects(rpc.panel({agentId,workspaceId}),/daemon unavailable/);
 }finally{f.cleanup();}
});
