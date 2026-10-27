import test from 'node:test';
import assert from 'node:assert/strict';
import * as policy from '../shared/core/provider-policy.ts';
import {controllerSettings} from '../shared/controller-settings.ts';
import {ControllerService} from '../server/controller.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';

test('0.17.1 task model settings preserve null, empty and partial selections and reject Grok',()=>{
 const choice=(policy as any).taskModelChoice;
 assert.equal(typeof choice,'function');
 for(const models of [undefined,null,[],['haiku']]){
  const table={...policy.DEFAULT_PROVIDER_POLICY,claude:{...policy.DEFAULT_PROVIDER_POLICY.claude,taskModels:models}};
  const parsed=controllerSettings.schema.parse({providers:table});
  assert.deepEqual((parsed.providers.claude as any).taskModels,models);
  assert.equal(choice('claude','haiku',table).enabled,models==null||models.includes('haiku'));
  assert.equal(choice('claude','opus',table).enabled,models==null);
  assert.equal(choice('claude','grok-4',table).enabled,false);
  assert.equal(choice('grok','grok-4',table).enabled,false);
  assert.equal(choice('claude','haiku',{claude:{...table.claude,task:false}}).enabled,false);
 }
});

test('0.17.1 rule saves and all dispatch entry points reject excluded models without replacing them',async()=>{
 const f=await controllerFixture();let table:any=structuredClone(policy.DEFAULT_PROVIDER_POLICY);
 const service=new ControllerService({adapter:f.fake,store:f.store,catalog:f.catalog,commandPath:f.service.commandPath,tierSettings:f.service.tierSettings,providerPolicy:async()=>table});
 service.recordsLoaded();await service.restore();
 try{
  const room=await service.create(f.spec),input={title:'实现',brief:f.brief,tier:'复杂',workdir:f.copy};
  table.codex.taskModels=[];
  const reason='gpt-6.1-sol 不在执行可用清单：请换档位，或请主持人在「任务台设置」设置里加入';
  await assert.rejects(service.dispatch(room,input),{message:reason});assert.equal(room.state.controller!.lines.length,0);
  const tier=room.state.controller!.rules.tiers.find(t=>t.provider==='codex')!;
  assert.throws(()=>controllerSettings.schema.parse({providers:table,tiers:[tier]}),new RegExp(`${tier.name} 的模型 ${tier.model} 不在执行可用清单，请改选或到「任务台设置」设置里加入`));
  await service.changeRules(room,room.state.controller!.rules,null);
  table.codex.taskModels=null;await service.dispatch(room,input);const running=await f.sent(room);
  await until(()=>running.round.sent&&f.fake.agents.get(running.agentId)!.status==='idle');
  table.codex.taskModels=[];
  await assert.rejects(service.rework(room,running.line.id,f.brief,false),{message:reason});

  await assert.rejects(service.review(room,running.line.id,f.brief,'复杂'),{message:reason});
  table.codex.taskModels=['gpt-6.1-sol'];
  await assert.rejects(service.rework(room,running.line.id,f.brief,true,undefined,'复杂','excluded'),{message:reason.replace('gpt-6.1-sol','excluded')});
  await service.stop(room,running.line.id);table.codex.taskModels=[];
  await assert.rejects(service.restart(room,running.line.id,undefined,'复杂'),{message:reason});
  assert.equal(running.line.rounds.length,1);assert.equal(f.fake.agents.get(running.agentId)!.model,'gpt-6.1-sol');
 }finally{f.cleanup();}
});

test('0.17.1 task defaults fail closed and host creation remains independent of task selection',async()=>{
 const f=await controllerFixture();let fail=false;const table:any=structuredClone(policy.DEFAULT_PROVIDER_POLICY);table.claude.taskModels=[];
 const service=new ControllerService({adapter:f.fake,store:f.store,catalog:f.catalog,commandPath:f.service.commandPath,tierSettings:f.service.tierSettings,providerPolicy:async()=>{if(fail)throw Error('设置读不出');return table;}});
 service.recordsLoaded();await service.restore();
 try{
  assert.ok((await service.create(f.spec)).state.controller!.agentId);
  await assert.rejects(service.checkConfig('claude',{model:null,thinking:null,mode:null}),/不在执行可用清单/);
  table.claude.taskModels=['haiku'];f.fake.modelLists.claude!.models![0].isDefault=true;
  await service.checkConfig('claude',{model:null,thinking:null,mode:null});
  fail=true;await assert.rejects(service.checkConfig('claude',{model:'haiku',thinking:null,mode:null}),/设置读不出/);
 }finally{f.cleanup();}
});
