import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerService} from '../server/controller.ts';
import {RoomStore} from '../server/store.ts';

const configs=[
 {provider:'claude',model:'haiku',thinking:null,mode:'bypassPermissions'},
 {provider:'codex',model:'gpt-6.1-sol',thinking:null,mode:'full-access'},
 {provider:'devin',model:'swe-2-max',thinking:null,mode:'bypass'},
];

for(const config of configs)for(const source of ['new','existing'] as const)for(const firstMessage of [undefined,'',' \n ']){
 test(`${source} ${config.provider} controller without an explicit message stays silent through retry and reload (${JSON.stringify(firstMessage)})`,async()=>{
  let now=Date.now();const f=await controllerFixture({clock:()=>now});
  try{
   const existing=source==='existing'?await f.fake.createAgent({...config,cwd:f.project,title:'existing',env:{},idempotencyKey:'takeover',workspaceId:f.spec.workspaceId}):null;
   const spec={...f.spec,requestId:'silent-create',...(firstMessage===undefined?{}:{firstMessage}),controller:existing?{source:'existing' as const,agentId:existing}:{source:'new' as const,...config}};
   const room=await f.service.create(spec),id=room.state.controller!.agentId!;
   assert.equal(room.state.controller!.notices.length,0,'creation must not queue a synthetic topic or greeting');
   assert.equal(f.fake.userMessages(id),0);assert.equal(f.fake.agents.get(id)!.status,'idle');
   assert.equal((await f.service.create(spec)).id,room.id);
   assert.equal(room.state.controller!.notices.length,0);
   f.fake.observed.add(id);
   const store=new RoomStore(()=>{});store.loadAll(()=>{});
   const service=new ControllerService({adapter:f.fake,store,catalog:f.catalog,commandPath:f.service.commandPath,tierSettings:f.service.tierSettings,clock:()=>now});
   service.recordsLoaded();await service.restore();const loaded=store.get(room.id)!;
   await service.deliver(loaded);now+=5000;
   assert.equal((await service.deliver(loaded)).sent,false,'idle polling after reload must remain silent');
   assert.equal(f.fake.userMessages(id),0);assert.equal(loaded.state.controller!.notices.length,0);
   const c=loaded.state.controller!;
   if(source==='new'&&config.provider!=='devin'){
    assert.match(f.fake.agents.get(id)!.systemPrompt!,/总控的职责/);
    assert.equal(c.introGiven,c.introVersion);
   }else{
    assert.ok(c.introGiven<c.introVersion,'unsent instructions must remain pending');
    const message=service.queueHost(loaded,'用户明确发送的任务');
    assert.match((await service.prepareNotice(loaded,message)).text,/总控的职责/);
    assert.match(message.prepared!.text,/用户明确发送的任务/);
   }
   store.close();
  }finally{f.cleanup();}
 });
}

test('rebinding an existing controller also stays silent while retaining pending instructions',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  const id=await f.fake.createAgent({...configs[0],cwd:f.project,title:'replacement',env:{},idempotencyKey:'replacement',workspaceId:f.spec.workspaceId});
  await f.service.bind(room,id,f.spec.workspaceId,false);
  assert.equal(room.state.controller!.notices.length,0);assert.equal(f.fake.userMessages(id),0);
  assert.match((await f.service.prepareNotice(room,f.service.queueHost(room,'实际任务'))).text,/总控的职责/);
 }finally{f.cleanup();}
});

for(const source of ['new','existing'] as const)test(`recovering an interrupted ${source} binding does not generate an opening message`,async()=>{
 const f=await controllerFixture();try{
  const id=source==='existing'?await f.fake.createAgent({...configs[0],cwd:f.project,title:'existing',env:{},idempotencyKey:'interrupted',workspaceId:f.spec.workspaceId}):null;
  const create=f.store.create.bind(f.store);
  f.store.create=(...args)=>{const room=create(...args),append=room.append.bind(room);room.append=event=>{if(event.event==='controller_bound')throw Error('interrupted binding');return append(event);};return room;};
  await assert.rejects(f.service.create({...f.spec,requestId:'interrupted-create',controller:id?{source:'existing',agentId:id}:f.spec.controller}),/interrupted binding/);
  const room=[...f.store.rooms.values()][0];assert.equal(room.state.controller!.agentId,null);
  const store=new RoomStore(()=>{});store.loadAll(()=>{});
  const service=new ControllerService({adapter:f.fake,store,catalog:f.catalog,commandPath:f.service.commandPath,tierSettings:f.service.tierSettings});
  service.recordsLoaded();await service.restore();const loaded=store.get(room.id)!;
  assert.ok(loaded.state.controller!.agentId);assert.equal(loaded.state.controller!.notices.length,0);
  assert.equal(f.fake.userMessages(loaded.state.controller!.agentId!),0);assert.equal(f.fake.agents.size,1);
  store.close();
 }finally{f.cleanup();}
});
