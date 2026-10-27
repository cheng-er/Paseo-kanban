import test from 'node:test';
import assert from 'node:assert/strict';
import {ControllerService} from '../server/controller.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';

// 0.18.1: the panel polls the view every ~2 s. Without saved tiers the first-use suggestions used to be
// rebuilt on every poll (provider list, modes and models for each provider), flooding the daemon.
test('0.18.1 view polls share one first-use suggestion build per minute; saved tiers stay fresh',async()=>{
 let now=1_000_000;const f=await controllerFixture({clock:()=>now});
 try{
  const room=await f.service.create(f.spec);
  let saved:any=undefined;
  const service=new ControllerService({adapter:f.fake,store:f.store,catalog:f.catalog,commandPath:f.service.commandPath,clock:()=>now,tierSettings:async()=>saved} as any);
  service.recordsLoaded();await service.restore();
  const rpc=new ControllerRpc(service as any);
  let builds=0;const original=f.fake.providerOptions.bind(f.fake);(f.fake as any).providerOptions=async()=>{builds++;return original();};
  const polls=await Promise.all(Array.from({length:5},()=>rpc.get(room.id)));
  for(let i=0;i<5;i++)polls.push(await rpc.get(room.id));
  assert.equal(builds,1);
  await rpc.options();assert.equal(builds,2,'options lists providers once itself; its defaults reuse the cached suggestions');
  assert.ok(polls.every(p=>p.view&&p.view.rules.tiers.length>0));
  now+=60_000;await rpc.get(room.id);assert.equal(builds,3);
  saved=[{...polls[0].view!.rules.tiers[0],name:'已保存'}];
  const fresh=await rpc.get(room.id);assert.deepEqual(fresh.view!.rules.tiers.map(t=>t.name),['已保存']);
  await service.initialRules();assert.equal(builds,3);
  saved=undefined;await service.initialRules();assert.equal(builds,4,'dispatch-side resolution stays uncached');
 }finally{f.cleanup();}
});
