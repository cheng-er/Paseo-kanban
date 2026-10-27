import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerSettings} from '../shared/controller-settings.ts';
import {ControllerService} from '../server/controller.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {DEFAULT_PROVIDER_POLICY} from '../shared/core/provider-policy.ts';
import type {TierRule} from '../shared/core/controller.ts';

const tier=(name='小改'):TierRule=>({name,purpose:'小范围修改',provider:'claude',model:'haiku',thinking:null,mode:'bypassPermissions',fast:false,terminal:true,approval:false,independent:false});
test('0.18 presets: shared settings preserve ordered editable tiers and reject duplicates and excluded models',()=>{
 const providers={...DEFAULT_PROVIDER_POLICY,claude:{...DEFAULT_PROVIDER_POLICY.claude,taskModels:['haiku']}};
 const parse=(tiers:TierRule[])=>controllerSettings.schema.parse({providers,tiers}) as any;
 assert.deepEqual(parse([tier('验收'),tier()]).tiers,[tier('验收'),tier()]);
 assert.deepEqual(parse([]).tiers,[]);
 assert.throws(()=>parse([tier(),tier()]),/档位名称/);
 assert.throws(()=>parse([{...tier(),model:'opus'}]),/小改 的模型 opus 不在执行可用清单，请改选或到「任务台设置」设置里加入/);
});
test('0.18 presets: first-use suggestions come only from host execution models',async()=>{
 const f=await controllerFixture();
 try{
  const providers={...DEFAULT_PROVIDER_POLICY,claude:{...DEFAULT_PROVIDER_POLICY.claude,taskModels:['haiku']},codex:{...DEFAULT_PROVIDER_POLICY.codex,taskModels:[]},devin:{...DEFAULT_PROVIDER_POLICY.devin,task:false}};
  const service=new ControllerService({adapter:f.fake,store:f.store,catalog:f.catalog,commandPath:f.service.commandPath,providerPolicy:async()=>providers});
  const rules=await service.initialRules();
  assert.equal(rules.tiers.length,1);assert.equal(rules.tiers[0].model,'haiku');assert.ok(rules.tiers[0].purpose);
 }finally{f.cleanup();}
});
test('0.18 presets: existing rooms dispatch and introduce shared tiers without rewriting legacy rules',async()=>{
 const f=await controllerFixture();let tiers=[tier()];
 try{
  const room=await f.service.create(f.spec),legacy=structuredClone(room.state.controller!.rules);
  const service=new ControllerService({adapter:f.fake,store:f.store,catalog:f.catalog,commandPath:f.service.commandPath,tierSettings:async()=>tiers} as any);
  service.recordsLoaded();await service.restore();
  const intro=await service.introduction(room);assert.match(intro,/小改：小范围修改/);assert.doesNotMatch(intro,/Opus · 高风险/);
  await assert.rejects(service.dispatch(room,{title:'old',tier:'复杂',brief:f.brief,workdir:f.copy}),/复杂.*小改/);
  const result=await service.dispatch(room,{title:'new',tier:'小改',brief:f.brief,workdir:f.copy});assert.equal(result.ok,true);
  assert.deepEqual(room.state.controller!.rules,legacy);
  const round=room.state.controller!.lines[0].rounds[0];assert.equal(round.config.model,'haiku');
  tiers=[];assert.equal(round.config.model,'haiku');
 }finally{f.cleanup();}
});
