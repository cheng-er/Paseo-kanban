import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {validateEvents} from '../shared/core/validate.ts';
import {until} from './helpers/fake.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';

// 0.18 presets: r2 adapts independent review R1-E2 and covers later preflight reads too.
test('r2 B04: closing during config, approval or transport reads rejects without post-close facts',async()=>{
 for(const boundary of ['config','approval','transport']){
  const f=await controllerFixture();try{
   const room=await f.service.create(f.spec);f.tiers[0].approval=boundary==='approval';
   let raced=false,closedCount=0,closing:Promise<void>|undefined;
   const close=async()=>{if(!raced){raced=true;closing=f.service.finishRoom(room,false);await until(()=>!!room.state.closed);closedCount=room.events.length;}};
   if(boundary==='config'){const original=f.fake.listModels.bind(f.fake);f.fake.listModels=async(...args)=>{await close();return original(...args);};}
   if(boundary==='approval'){const original=f.fake.listAgents.bind(f.fake);f.fake.listAgents=async()=>{await close();return original();};}
   if(boundary==='transport')(f.fake as any).transport=async()=>{await close();return {transport:'non-acp',source:'test'};};
   await assert.rejects(f.service.dispatch(room,{title:'must not plan',tier:f.tiers[0].name,brief:f.brief,workdir:f.copy}),/房间.*结束|关闭/);
   assert.equal(raced,true);assert.ok(room.state.closed);
   assert.equal(room.state.controller!.lines.length,0);assert.equal(room.state.controller!.pending.length,0);
   assert.equal(room.events.length,closedCount);assert.deepEqual(validateEvents(room.events),[]);
   await closing;
  }finally{f.cleanup();}
 }
});

test('r2 B04: final preflight gate rejects pause, close intent and changed task stages',async()=>{
 for(const race of ['pause','closing','task','stage']){
  const f=await controllerFixture({tasks:true});try{
   const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service);
   const created=await f.service.command({requestId:'new-task',roomId:room.id,command:'task',line:null,callerId:null,options:{'task-action':'new',title:'test',steps:JSON.stringify(['one','two'])}});
   assert.equal(created.ok,true);
   const task=room.state.controller!.tasks![0];
   assert.equal((await rpc.act({requestId:'confirm',roomId:room.id,action:'task',baseSeq:room.state.lastSeq,payload:{op:'confirm',task:task.id,revision:task.revision}})).ok,true);
   let raced=false;(f.fake as any).transport=async()=>{
    raced=true;
    if(race==='pause')room.append({event:'room_pause_changed',paused:true,actor:'host',request_id:'pause'});
    else if(race==='closing')room.append({event:'controller_close_requested',archive:false,request_id:'close'});
    else if(race==='task')room.append({event:'task_dropped',task_id:task.id,actor:'host',reason:'obsolete',command_id:null,request_id:'drop'});
    else room.append({event:'task_stage_entered',task_id:task.id,stage_id:'T1.2',previous:task.current,actor:'host',reason:'advance',command_id:null,request_id:'advance'});
    return {transport:'non-acp',source:'test'};
   };
   await assert.rejects(f.service.dispatch(room,{title:'obsolete',tier:f.tiers[0].name,brief:f.brief,workdir:f.copy,taskStage:'T1.1'}),/暂停|关闭|结束|当前阶段/);
   assert.equal(raced,true);assert.equal(room.state.controller!.lines.length,0);assert.deepEqual(validateEvents(room.events),[]);
  }finally{f.cleanup();}
 }
});

test('r2 B04: rework, restart and review reject closing during final reused-session metadata read',async()=>{
 for(const command of ['rework','restart','review']){
  const f=await controllerFixture();try{
   const room=await f.service.create(f.spec);
   await f.service.dispatch(room,{title:'original',tier:f.tiers[0].name,brief:f.brief,workdir:f.copy});
   const {line,round,agentId}=await f.sent(room);await until(()=>round.sent&&f.fake.agents.get(agentId)!.status==='idle');
   if(command==='restart')await f.service.stop(room,line.id);
   let raced=false;const original=f.fake.agentMetadata.bind(f.fake);
   f.fake.agentMetadata=async id=>{const metadata=await original(id);if(!raced){raced=true;room.append({event:'controller_close_requested',archive:false,request_id:'close'});}return metadata;};
   const options={tier:f.tiers[0].name,brief:f.brief};
   const result=await f.service.command({requestId:'race-'+command,roomId:room.id,command,line:line.id,callerId:null,options});
   assert.equal(raced,true);assert.equal(result.ok,false);assert.match(result.error??'',/关闭|结束/);
   assert.equal(line.rounds.length,1);assert.deepEqual(validateEvents(room.events),[]);
  }finally{f.cleanup();}
 }
});
