import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {foldEvents} from '../shared/core/state.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';

const definition={version:1,stages:[{id:'P1',title:'打底',items:[{id:'P1-a',title:'实施'}]},{id:'P2',title:'核对',items:[{id:'P2-a',title:'复验'}]}]};
test('T702 plan revisions and explicit forward entry survive replay without guessing old lines',async()=>{
  const f=await controllerFixture();try{
    const room=await f.service.create(f.spec);
    assert.equal((buildControllerView(room.state,room.events,undefined,f.service.health()) as any).executionPlan,null);
    const run=(requestId:string,action:string,value:string)=>f.service.command({requestId,roomId:room.id,callerId:room.state.controller!.agentId,command:'plan',line:null,options:{'plan-action':action,...(action==='set'?{definition:value}:{phase:value})}});
    const registered=await run('plan-a','set',JSON.stringify(definition));assert.equal(registered.ok,true,registered.error);
    assert.equal((await run('plan-b','set',JSON.stringify(definition))).ok,true);
    assert.equal((room.state.controller as any).executionPlan.revision,2);
    assert.equal((await run('enter-a','enter','1')).ok,true);
    assert.equal((await run('enter-b','enter','2')).ok,true);
    assert.equal((await run('enter-back','enter','1')).ok,false);
    const plan=(room.state.controller as any).executionPlan;
    assert.equal(plan.active,2);assert.deepEqual(plan.completed,[1]);
    assert.deepEqual((foldEvents(room.events).controller as any).executionPlan,plan);
    const legacy=structuredClone(room.events.slice(0,room.events.findIndex(e=>e.event==='execution_plan_registered')));
    Object.assign(legacy[0],{protocol:'controller-1'});
    assert.equal(foldEvents(legacy).controller!.executionPlan,null);
  }finally{f.cleanup();}
});

test('T702 phase is optional, pending approval freezes it, and completed lines hint without advancing',async()=>{
  const f=await controllerFixture();try{
    f.fake.responder=()=>({gate:new Promise(()=>{})});
    const room=await f.service.create(f.spec);
    await f.service.command({requestId:'set',roomId:room.id,callerId:null,command:'plan',line:null,options:{'plan-action':'set',definition:JSON.stringify(definition)}});
    await f.service.command({requestId:'enter',roomId:room.id,callerId:null,command:'plan',line:null,options:{'plan-action':'enter',phase:'1'}});
    await f.service.dispatch(room,{title:'unclassified',tier:'标准',brief:f.brief,workdir:f.copy});
    const line=room.state.controller!.lines[0];assert.equal((line as any).phaseNumber,undefined);
    room.append({event:'round_interrupted',line_id:line.id,round:1,action:'fixture complete',elapsed_ms:0});
    room.append({event:'line_done',line_id:line.id});
    await f.service.dispatch(room,{title:'stage-one',tier:'标准',brief:f.brief,workdir:f.copy,phaseNumber:1} as any);
    const next=room.state.controller!.lines[1];assert.equal((next as any).phaseNumber,1);
    room.append({event:'round_interrupted',line_id:next.id,round:1,action:'fixture complete',elapsed_ms:0});
    room.append({event:'line_done',line_id:next.id});
    (f.service as any).reconcileStage(room);(f.service as any).reconcileStage(room);
    assert.equal((room.state.controller as any).executionPlan.active,1);
    assert.equal(room.state.controller!.notices.filter(n=>n.text.includes('阶段 1 的线都完成了')).length,1);
    const pending=await f.service.dispatch(room,{title:'approval',tier:'高风险',brief:f.brief,workdir:f.copy,phaseNumber:1} as any);
    assert.ok(pending.pendingId);assert.equal((room.state.controller!.pending.at(-1)!.input as any).phaseNumber,1);
    assert.equal((buildControllerView(room.state,room.events,undefined,f.service.health()) as any).stageReady,false);
    const decision=await f.service.decide(room,pending.pendingId!,true,'test');
    assert.ok(decision.line);const approved=room.state.controller!.lines.at(-1)!;
    assert.equal(room.state.controller!.pending.at(-1)!.lineId,approved.id);
    assert.equal(approved.phaseNumber,1);
  }finally{f.cleanup();}
});
