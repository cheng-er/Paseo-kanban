import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {URL} from 'node:url';
import {PaseoAdapter} from '../server/adapter/paseo.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {TimelineOutbox} from '../server/timeline-outbox.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {viewRevision} from '../server/view-revision.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';
import * as metrics from '../server/heartbeat-metrics.ts';
import * as controllers from '../server/controller.ts';
import * as viewClocks from '../shared/core/controller-view.ts';

function host(){
 let lists=0,available=0,config=0,modes=0,enabled=true,event:(e:any)=>void=()=>{},status:(s:string)=>void=()=>{};
 const agent={id:'a',provider:'claude',status:'idle',pendingPermissions:[],workspaceId:'w'};
 const connection:any={status:'connected',close:async()=>{},onStatus:(f:any)=>{status=f;return()=>{};},raw:{on:(f:any)=>{event=f;return()=>{};},getDaemonConfig:async()=>{config++;return{config:{providers:{claude:{enabled}}}};}},api:{agents:{list:async()=>{lists++;await Promise.resolve();return{entries:[{agent:{...agent}}],pageInfo:{hasMore:false}};}},providers:{listAvailable:async()=>{available++;return{providers:[{provider:'claude',available:enabled}],error:null};},listModes:async()=>{modes++;return{modes:[],error:null};}}}};
 const adapter=new PaseoAdapter(connection,{epoch:()=> 'boot'});
 return {adapter,agent,connection,event:(e:any)=>event(e),status:(s:string)=>status(s),disable:()=>{enabled=false;},counts:()=>({lists,available,config,modes})};
}

test('0.19 concurrent reads share a complete list, reuse it for one second, and fresh bypasses it',async()=>{
 const h=host();await Promise.all(Array.from({length:12},()=>h.adapter.listAgents()));assert.equal(h.counts().lists,1);
 await h.adapter.listAgents();assert.equal(h.counts().lists,1);
 await h.adapter.listAgents({fresh:true});assert.equal(h.counts().lists,2);
 await new Promise(r=>setTimeout(r,1010));await h.adapter.listAgents();assert.equal(h.counts().lists,3);
});

test('0.19 settings singleflight, validation/save invalidation, and 30 second expiry do not admit stale replies',async()=>{
 const Cache=(controllers as any).SettingsSnapshot;assert.equal(typeof Cache,'function');
 let now=0,reads=0,value='old';const cache=new Cache(async()=>{reads++;return {value};},()=>now);
 await Promise.all(Array.from({length:5},()=>cache.get()));assert.equal(reads,1);
 value='saved';cache.invalidate();assert.equal((await cache.get()).value,'saved');assert.equal(reads,2);
 value='external';now=29999;assert.equal((await cache.get()).value,'saved');now=30000;assert.equal((await cache.get()).value,'external');assert.equal(reads,3);
 value='fresh';assert.equal((await cache.get(true)).value,'fresh');assert.equal(reads,4);
 let release!:(v:any)=>void;const delayed=new Cache(()=>new Promise(r=>{release=r;}),()=>now),first=delayed.get();delayed.invalidate();release({value:'before-save'});await first;
 const second=delayed.get();release({value:'after-save'});assert.equal((await second).value,'after-save');
});

test('0.19 local view clocks reproduce server durations and wait text without new payloads',async()=>{
 const f=await controllerFixture({tasks:true});try{
  const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service);
  await f.service.command({roomId:room.id,requestId:'clock-new',callerId:null,line:null,command:'task',options:{'task-action':'new',title:'时钟',steps:'["实施"]'}});
  await rpc.act({roomId:room.id,requestId:'clock-confirm',action:'task',baseSeq:room.state.lastSeq,payload:{op:'confirm',task:'T1',revision:1}});
  const now=Date.now(),view=(time:number)=>buildControllerView(room.state,room.events,{status:'idle',pendingPermissions:[]},f.service.health(),time);
  const a=view(now),b=view(now+12345),local=(()=>{assert.equal(typeof (viewClocks as any).advanceControllerView,'function');return (viewClocks as any).advanceControllerView(a,now+12345);})();
  assert.deepEqual(local.tasks,b.tasks);
  assert.ok(local.tasks![0].totalMs>a.tasks![0].totalMs);
 }finally{f.cleanup();}
});

test('0.19 reads reuse existing observation snapshots and reconnect invalidates them',async()=>{
 const h=host(),off=await h.adapter.observeAgents({snapshot(){},update(){},error(){}});
 await h.adapter.listAgents();assert.equal(h.counts().lists,1);
 h.event({type:'agent_update',payload:{kind:'upsert',agent:{...h.agent,title:'changed'}}});
 assert.equal((await h.adapter.listAgents()).get('a')!.title,'changed');assert.equal(h.counts().lists,1);
 h.connection.status='disconnected';h.status('disconnected');await h.adapter.listAgents();assert.equal(h.counts().lists,2);await off();
});

test('0.19 options reuse availability/config once and preserve disabled reasons',async()=>{
 const f=await controllerFixture();try{
  const h=host(),service:any={...f.service,adapter:h.adapter,catalog:f.catalog,providerPolicy:f.service.providerPolicy,initialRules:async()=>({tiers:[]})};
  h.adapter.listWorkspaces=async()=>[];
  const rpc=new ControllerRpc(service);let r=await rpc.options();assert.equal(r.error,null);assert.equal(h.counts().available,1);assert.equal(h.counts().config,1);
  await rpc.options();assert.equal(h.counts().available,1);assert.equal(h.counts().config,1);
  h.disable();await assert.rejects(h.adapter.assertProvider('claude'),/未启用/);assert.equal(h.counts().config,2);
 }finally{f.cleanup();}
});

test('0.19 outbox does not fetch targets after all cards have receipts',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);let targets=0;
  const box=new TimelineOutbox(f.store,async()=>{},()=>{},async()=>{targets++;return new Set([room.state.controller!.agentId!]);});
  await box.flush();assert.equal(targets,1);await box.flush();assert.equal(targets,1);
 }finally{f.cleanup();}
});

test('0.19 get/panel/entries never reconcile permission events on reads',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),c=room.state.controller!,rpc=new ControllerRpc(f.service);let reconciles=0;
  f.service.reconcilePermissions=()=>{reconciles++;};const seq=room.state.lastSeq;
  await rpc.get(room.id);await rpc.panel({agentId:c.agentId!,workspaceId:c.workspaceId!});await rpc.entries();
  assert.equal(reconciles,0);assert.equal(room.state.lastSeq,seq);
 }finally{f.cleanup();}
});

test('0.19 revision ignores advancing duration fields and retains stuck/wait changes',async()=>{
 const f=await controllerFixture({tasks:true});try{
  const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service);
  await f.service.command({roomId:room.id,requestId:'perf-new',callerId:null,line:null,command:'task',options:{'task-action':'new',title:'时钟',steps:'["实施"]'}});
  await rpc.act({roomId:room.id,requestId:'perf-confirm',action:'task',baseSeq:room.state.lastSeq,payload:{op:'confirm',task:'T1',revision:1}});
  const now=Date.now(),stage=room.state.controller!.tasks![0].stages[0];stage.enteredAt=new Date(now).toISOString();
  const view=(time:number)=>buildControllerView(room.state,room.events,{status:'idle',pendingPermissions:[]},f.service.health(),time,new Map(),{stuckMs:60000});
  const a=view(now+1000),b=view(now+59000);assert.equal(viewRevision(a,'w'),viewRevision(b,'w'));
  assert.notEqual(viewRevision(b,'w'),viewRevision(view(now+60001),'w'));
  const changed=structuredClone(b);changed.lines=[{waiting:{kind:'retry',since:new Date(now).toISOString()}} as any];assert.notEqual(viewRevision(b,'w'),viewRevision(changed,'w'));
  f.fake.responder=()=>({gate:new Promise(()=>{})});
  await f.service.dispatch(room,{title:'waiting',tier:f.tiers[0].name,brief:f.brief,workdir:f.copy,taskStage:'T1.1'});
  const {round}=await f.sent(room);round.waiting={kind:'retry',retryAt:now+120000,source:'host',detail:''};
  const waiting=view(now+1000),later=view(now+61000);assert.notEqual(viewRevision(waiting,'w'),viewRevision(later,'w'));
  assert.notEqual(viewRevision(later,'w'),viewRevision(view(now+120001),'w'));
  const local=(viewClocks as any).advanceControllerView(waiting,now+61000);assert.equal(local.lines[0].label,later.lines[0].label);assert.deepEqual(local.tasks,later.tasks);
 }finally{f.cleanup();}
});

test('0.19 bound panels wait 60 seconds; errors and membership changes recheck binding',()=>{
 const ts=createRequire(import.meta.url)('typescript'),source=fs.readFileSync(new URL('../client/controller-panel.tsx',import.meta.url),'utf8');
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 let refetches=0;let query:any,verified:any={view:{controller:{agentId:'a'},lines:[]},error:null};const effects:(()=>void)[]=[],exports:any={};
 const imports:any={react:{useEffect:(f:any)=>effects.push(f),useRef:(v:any)=>({current:v}),useState:(v:any)=>[v,()=>{}]},'react/jsx-runtime':{jsx:()=>null,jsxs:()=>null},'@tanstack/react-query':{useQuery:(q:any)=>{query=q;return{data:{binding:{roomId:'r'}},refetch:()=>{refetches++;}};}},'./rpc.ts':{useRpc:()=>()=>{}},'./cache-scope.tsx':{useCachePartition:()=>({panelUi:{}}),resourceKey:()=>[]},'./verified-room.ts':{useVerifiedRoom:()=>verified},'./ui.tsx':{}};
 vm.runInNewContext(compiled,{exports,require:(name:string)=>imports[name]??{},Date});
 const props:any={host:{id:'h'},agentId:'a',workspaceId:'w',theme:{colors:{}},layout:{}};
 exports.ControllerPanel(props);assert.equal(typeof query.refetchInterval==='function'?query.refetchInterval({state:{data:{binding:{roomId:'r'}}}}):query.refetchInterval,60000);
 effects.splice(0).forEach(f=>f());assert.equal(refetches,0);
 assert.equal(query.refetchInterval({state:{data:{binding:null}}}),2000);
 verified.error='get failed';exports.ControllerPanel(props);effects.splice(0).forEach(f=>f());assert.equal(refetches,1);
 verified={view:{controller:{agentId:'other'},lines:[]},error:null};exports.ControllerPanel(props);effects.splice(0).forEach(f=>f());assert.equal(refetches,2);
 verified={view:{closed:true,controller:{agentId:'a'},lines:[]},error:null};exports.ControllerPanel(props);effects.splice(0).forEach(f=>f());assert.equal(refetches,3);
 assert.equal(query.refetchOnWindowFocus,false);assert.equal(query.refetchOnReconnect,false);
});

test('0.19 host counter drains by wire type; lag probe reports >200ms with rate limit',()=>{
 const m:any=metrics;assert.equal(typeof m.instrumentHostRequests,'function');assert.equal(typeof m.startEventLoopProbe,'function');
 metrics.heartbeatMetricsText();let sent=0;const raw={sendJsonMessage(..._args:unknown[]){sent++;}};m.instrumentHostRequests(raw);
 raw.sendJsonMessage('session','agent.list.request',{});raw.sendJsonMessage('ping','ping',{});assert.equal(sent,2);
 assert.match(metrics.heartbeatMetricsText(),/host=\{"agents.list":1\}/);assert.match(metrics.heartbeatMetricsText(),/host=\{\}/);
 let now=0;const lines:string[]=[],probe=m.startEventLoopProbe((s:string)=>lines.push(s),()=>now);
 try{now=1300;probe.sample();assert.equal(lines.length,1);assert.match(lines[0],/lagMs=300/);now=2600;probe.sample();assert.equal(lines.length,1);now=65000;probe.sample();assert.equal(lines.length,2);}finally{probe.stop();}
});


test('0.19 dispatch config checks still read live policy and provider state after warm views',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);await new ControllerRpc(f.service).get(room.id);
  const freshFlags:boolean[]=[];(f.service as any).providerPolicy=async(fresh:boolean)=>{freshFlags.push(fresh);return (await import('../shared/core/provider-policy.ts')).DEFAULT_PROVIDER_POLICY;};
  f.fake.assertProvider=async()=>{throw Error('provider disabled');};
  await assert.rejects(f.service.checkConfig('claude',{model:'haiku',thinking:null,mode:null}),/provider disabled/);
  assert.ok(freshFlags.length>0);assert.ok(freshFlags.every(f=>f===true));
 }finally{f.cleanup();}
});
