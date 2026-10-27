import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerSettings} from '../shared/controller-settings.ts';
import {DEFAULT_PROVIDER_POLICY,type ProviderPolicyTable} from '../shared/core/provider-policy.ts';
import {ControllerService} from '../server/controller.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';

function policy(models:string[]|null):ProviderPolicyTable{return {...DEFAULT_PROVIDER_POLICY,claude:{...DEFAULT_PROVIDER_POLICY.claude,controllerModels:models}} as ProviderPolicyTable;}
async function fixture(models:string[]|null){
 const f=await controllerFixture();let table=policy(models);
 const service=new ControllerService({adapter:f.fake,store:f.store,catalog:f.catalog,commandPath:f.service.commandPath,tierSettings:f.service.tierSettings,providerPolicy:async()=>table});
 service.recordsLoaded();await service.restore();
 return {...f,service,setModels:(models:string[]|null)=>{table=policy(models);}};
}
test('host settings preserve a per-provider model selection and accept older settings',()=>{
 const selected=controllerSettings.schema.parse({providers:policy(['haiku']),recent:[]});
 assert.deepEqual((selected.providers.claude as any).controllerModels,['haiku']);
 assert.ok(controllerSettings.schema.safeParse({providers:DEFAULT_PROVIDER_POLICY,recent:[]}).success);
 assert.equal(controllerSettings.schema.safeParse({providers:policy(['']),recent:[]}).success,false);
});
test('new task desks reject unselected models before any room or session is created',async()=>{
 const f=await fixture(['opus']);try{
  await assert.rejects(f.service.create(f.spec),/主持人模型/);
  assert.equal(f.fake.agents.size,0);assert.equal(f.store.rooms.size,0);
  f.setModels(['haiku']);const room=await f.service.create(f.spec);assert.ok(room.state.controller!.agentId);
  assert.equal(room.state.controller!.notices.length,0);
 }finally{f.cleanup();}
});
test('an explicit empty model selection allows no new host, but does not restrict task-line configurations',async()=>{
 const f=await fixture([]);try{
  await assert.rejects(f.service.create(f.spec),/主持人模型/);
  await f.service.checkConfig('claude',{model:'haiku',thinking:null,mode:'bypassPermissions'});
  f.setModels(null);assert.ok((await f.service.create(f.spec)).state.controller!.agentId);
 }finally{f.cleanup();}
});
test('taking over an unselected model is rejected before changing its permission mode',async()=>{
 const f=await fixture(['opus']);try{
  const id=await f.fake.createAgent({provider:'claude',model:'haiku',mode:'default',thinking:null,cwd:f.project,title:'existing',env:{},idempotencyKey:'model-takeover',workspaceId:f.spec.workspaceId});
  await assert.rejects(f.service.create({...f.spec,controller:{source:'existing',agentId:id,switchBypass:true}}),/主持人模型/);
  assert.equal(f.fake.agents.get(id)!.mode,'default');assert.equal(f.store.rooms.size,0);
  f.setModels(['haiku']);assert.equal((await f.service.create({...f.spec,controller:{source:'existing',agentId:id,switchBypass:true}})).state.controller!.agentId,id);
 }finally{f.cleanup();}
});
test('default model is resolved and frozen before creating under a restricted selection',async()=>{
 const f=await fixture(['haiku']);try{
  f.fake.modelLists.claude!.models![0].isDefault=true;
  const room=await f.service.create({...f.spec,controller:{...f.spec.controller,model:null}});
  assert.equal(f.fake.agents.get(room.state.controller!.agentId!)!.model,'haiku');
 }finally{f.cleanup();}
});
test('recovery of an already-created task desk is not blocked by later model restrictions',async()=>{
 const f=await fixture(['haiku']);try{
  const spec={...f.spec,requestId:'keep-existing'},room=await f.service.create(spec);f.setModels([]);
  await f.service.restore();assert.equal((await f.service.create(spec)).id,room.id);assert.equal(f.fake.agents.size,1);
 }finally{f.cleanup();}
});

test('restricted defaults fail closed when their identity cannot be verified',async()=>{
 const f=await fixture(['haiku']);try{
  await assert.rejects(f.service.create({...f.spec,controller:{...f.spec.controller,model:null}}),/默认值无法核实/);
  assert.equal(f.fake.agents.size,0);assert.equal(f.store.rooms.size,0);
 }finally{f.cleanup();}
});

test('replacing a host cannot bypass its allowed-model selection',async()=>{
 const f=await fixture(['haiku']);try{
  const room=await f.service.create(f.spec),original=room.state.controller!.agentId;
  const other=await f.fake.createAgent({provider:'claude',model:'opus',mode:'bypassPermissions',thinking:null,cwd:f.project,title:'other',env:{},idempotencyKey:'model-rebind',workspaceId:f.spec.workspaceId});
  await assert.rejects(f.service.bind(room,other,f.spec.workspaceId,false),/主持人模型/);
  assert.equal(room.state.controller!.agentId,original);assert.equal(room.state.controller!.notices.length,0);
 }finally{f.cleanup();}
});
