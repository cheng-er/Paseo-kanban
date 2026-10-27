import test from 'node:test';import assert from 'node:assert/strict';
import {linePresentation,displayModel,displayProvider} from '../shared/core/controller-presentation.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
test('T721 aborted lines stay distinct from completed lines and display names come from the catalog',()=>{
 const complete={done:true,current:{aborted:null},phase:'done',label:'完成'} as any;
 assert.equal(linePresentation(complete).completed,true);
 for(const phase of ['stopped','canceled','done']){const p=linePresentation({...complete,phase,current:{aborted:'放弃'}});assert.equal(p.completed,false);assert.equal(p.label,'已中止');assert.equal(p.tone,'aborted');}
 assert.equal(displayModel([{provider:'custom',model:'opaque-42',title:'Custom model'}],'custom','opaque-42'),'Custom model');assert.equal(displayProvider('devin','devin'),'Devin');assert.equal(displayProvider('custom','Custom vendor'),'Custom vendor');
});
test('T721 readable workspace names retain durable creation intent and idempotent retry',async()=>{
 const f=await controllerFixture();try{const spec={...f.spec,workspaceId:undefined,requestId:'readable-workspace-001'},room=await f.service.create(spec),before=await f.fake.listWorkspaces();assert.equal(room.state.controller!.plan!.workspaceIntent!.title,'总控测试 · 总控');assert.equal(before.some(w=>w.title.includes(room.id)),false);
 assert.equal((await f.service.create(spec)).id,room.id);assert.equal((await f.fake.listWorkspaces()).length,before.length);
 const second=await f.service.create({...spec,requestId:'readable-workspace-002',recordDir:f.project+'/records-second'});assert.equal(second.state.controller!.plan!.workspaceIntent!.title,'总控测试 · 总控 2');
 }finally{f.cleanup();}
});
