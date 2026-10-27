import test from 'node:test';
import assert from 'node:assert/strict';
import {providerChoice,DEFAULT_PROVIDER_POLICY,searchChoices,agentRoomEntry} from '../shared/core/provider-policy.ts';
import {controllerSettings} from '../shared/controller-settings.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {newControllerRules} from '../shared/core/controller.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
test('T707 disabled providers cannot be chosen by click or search Enter, and Grok cannot be enabled through settings',()=>{
 assert.equal(providerChoice('kimi','controller',DEFAULT_PROVIDER_POLICY).enabled,false);assert.equal(providerChoice('kimi','task',DEFAULT_PROVIDER_POLICY).enabled,true);assert.equal(providerChoice('grok','task',DEFAULT_PROVIDER_POLICY).enabled,false);
 const rows=[{id:'grok-model',provider:'grok',title:'Grok'},{id:'haiku',provider:'claude',title:'Haiku'}];assert.equal(searchChoices(rows,'Grok','controller',DEFAULT_PROVIDER_POLICY)[0]?.enabled,false);assert.equal(searchChoices(rows,'Grok','controller',DEFAULT_PROVIDER_POLICY).find(r=>r.enabled),undefined);
 assert.equal(controllerSettings.schema.safeParse({providers:{grok:{controller:true,task:true,controllerReason:'',taskReason:''}}}).success,false);
 assert.equal(searchChoices([{id:'devin/grok-4-7',title:'Grok 4.7',provider:'devin'}],'Grok','controller',DEFAULT_PROVIDER_POLICY)[0].enabled,false);
 const rules=newControllerRules();assert.deepEqual(rules.tiers.map(t=>t.provider),['devin','devin','codex','claude','claude']);assert.equal(rules.tiers[3].approval,true);assert.equal(rules.tiers[4].independent,true);
});
test('T707 backend blocks unsupported controllers and Grok in every role, including existing sessions and rules',async()=>{
 const f=await controllerFixture();try{
  await assert.rejects(f.service.create({...f.spec,controller:{source:'new',provider:'kimi',model:'any',thinking:null,mode:'bypass'}}),/待实测/);
  const room=await f.service.create(f.spec);const g=await f.fake.createAgent({provider:'grok',model:'any',thinking:null,mode:'bypass',cwd:f.project,title:'grok',env:{},idempotencyKey:'grok-test',workspaceId:f.spec.workspaceId});await assert.rejects(f.service.bind(room,g,f.spec.workspaceId,false),/余额已停用/);
  const rules=structuredClone(room.state.controller!.rules);rules.tiers[0].provider='grok';assert.throws(()=>controllerSettings.schema.parse({tiers:rules.tiers}),/不在执行可用清单/);await f.service.changeRules(room,rules,[]);assert.notEqual(room.state.controller!.rules.tiers[0].provider,'grok');
  await assert.rejects(f.service.checkConfig('devin',{model:'grok-4-7',thinking:null,mode:'bypass'}),/余额已停用/);
 }finally{f.cleanup();}
});
test('T707 folder creation, frozen custom tiers and first message survive an idempotent retry',async()=>{
 const f=await controllerFixture();try{const rules=newControllerRules();rules.tiers[2].thinking='low';f.tiers[2].thinking='low';const spec={...f.spec,workspaceId:undefined,rules,firstMessage:'tiny task',requestId:'entry-first-request'};
  const room=await f.service.create(spec);assert.ok(room.state.controller!.workspaceId);assert.equal(room.state.controller!.rules.tiers[2].thinking,'low');assert.equal(room.state.controller!.notices.filter(n=>n.text.includes('tiny task')).length,1);const again=await f.service.create(spec);assert.equal(again.id,room.id);assert.equal(room.state.controller!.notices.filter(n=>n.text.includes('tiny task')).length,1);
  assert.equal(agentRoomEntry(room.state,room.state.controller!.agentId!)?.label,'任务台');
  f.fake.responder=()=>({gate:new Promise(()=>{})});const line=await f.service.dispatch(room,{title:'one',tier:'标准',brief:f.brief,workdir:f.copy});assert.equal(agentRoomEntry(room.state,line.agentId!)?.label,'任务台 · L1');
 }finally{f.cleanup();}
});
test('T707 a crash after the first record or after workspace creation resumes the frozen intent',async()=>{
 const f=await controllerFixture();try{
  const original=f.store.create.bind(f.store);let injected=true;
  f.store.create=(...args)=>{const room=original(...args),append=room.append.bind(room);room.append=(...events)=>{if(injected){injected=false;throw Error('injected after root');}return append(...events);};return room;};
  const spec={...f.spec,workspaceId:undefined,firstMessage:'recover me',requestId:'creation-intent-test'};
  await assert.rejects(f.service.create(spec),/injected/);assert.equal(f.fake.agents.size,0);
  const createWorkspace=f.fake.createWorkspace.bind(f.fake);let lost=true;f.fake.createWorkspace=async(...args)=>{const id=await createWorkspace(...args);if(lost){lost=false;throw Error('outcome_unknown');}return id;};
  await assert.rejects(f.service.create(spec),/outcome_unknown/);
  const count=(await f.fake.listWorkspaces()).length,room=await f.service.create(spec);assert.equal((await f.fake.listWorkspaces()).length,count);assert.equal(room.state.controller!.notices.filter(n=>n.text.includes('recover me')).length,1);
 }finally{f.cleanup();}
});
test('T704/T707 panel and both entry badges use the same attention projection',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'approval',tier:'高风险',brief:f.brief,workdir:f.copy});
  const rpc=new ControllerRpc(f.service),view=(await rpc.get(room.id)).view!,entries=(await rpc.entries()).entries;
  const entry=entries.find(e=>e.agentId===room.state.controller!.agentId)!;
  assert.equal(entry.attentionCount,view.attentionCount);assert.equal(entry.label,`任务台 · ${view.attentionCount} 件等你`);assert.equal(entry.attentionCount,1);
 }finally{f.cleanup();}
});
