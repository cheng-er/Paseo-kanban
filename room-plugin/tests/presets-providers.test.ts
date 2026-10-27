import test from 'node:test';
import assert from 'node:assert/strict';
import {PaseoAdapter} from '../server/adapter/paseo.ts';
import type {WorkerConnection} from '../server/adapter/connection.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {providerChoice,DEFAULT_PROVIDER_POLICY} from '../shared/core/provider-policy.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';

test('0.18 presets: host discovery retains disabled and unavailable providers without querying their modes',async()=>{
 const reads:string[]=[];
 const connection={raw:{getDaemonConfig:async()=>({config:{providers:{disabled:{enabled:false}}}})},api:{providers:{
  listAvailable:async()=>({providers:[{provider:'new-provider',available:true},{provider:'offline',available:false}],error:null}),
  listModes:async(id:string)=>{reads.push(id);return {modes:[{id:'normal',label:'Normal'}],error:null};},
 }}} as unknown as WorkerConnection;
 const rows=await new PaseoAdapter(connection).providerOptions();
 assert.deepEqual(rows.map(p=>p.id).sort(),['disabled','new-provider','offline']);
 assert.deepEqual(reads,['new-provider']);
});

test('0.18 presets: configured controller permission cannot enable an unverified provider',()=>{
 for(const id of ['new-provider','kimi','grok']){
  const table={[id]:{controller:true,task:true,controllerReason:'',taskReason:''}};
  assert.equal(providerChoice(id,'controller',table).enabled,false,id);
  assert.equal(providerChoice(id,'task',table).enabled,id!=='grok',id);
 }
 for(const id of ['claude','codex','devin'])assert.equal(providerChoice(id,'controller',DEFAULT_PROVIDER_POLICY).enabled,true,id);
});

test('0.18 presets: options use host membership and preserve unavailable reasons and model selections',async()=>{
 const f=await controllerFixture();
 try{
  f.fake.modelLists['new-provider']={models:[{id:'new-model',label:'New model'}]};
  const original=f.fake.assertProvider.bind(f.fake);
  f.fake.assertProvider=async id=>{if(id==='devin')throw Error('测试：已停用');await original(id);};
  const result=await new ControllerRpc(f.service).options();
  assert.equal(result.error,null);
  assert.deepEqual(Object.keys(result.availability).sort(),['claude','codex','devin','new-provider']);
  assert.equal(result.availability['new-provider'].task,true);
  assert.equal(result.availability['new-provider'].controller,false);
  assert.equal(result.availability.devin.task,false);
  assert.equal(result.availability.devin.taskReason,'测试：已停用');
 }finally{f.cleanup();}
});
