import test from 'node:test';
import assert from 'node:assert/strict';
import {PaseoAdapter} from '../server/adapter/paseo.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';
import {viewRevision,verifiedView} from '../server/view-revision.ts';

const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));

// 0.19 perf: Q01/Q02 regressions adapt Opus review-opus/review-019.test.ts probes.
test('0.19 r1 raw consumers receive changing banner minutes and retry labels, but not duration-only payloads',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),now=Date.now();
  const since=new Date(now).toISOString(),agentId=room.state.controller!.agentId!;
  room.state.controller!.silence={agentId,since,status:'running',lastActivity:null,turnId:null,banner:{since,episode:'r1',reason:'busy',agentId,lastActivity:null,turnId:null}};
  const view=(t:number)=>buildControllerView(room.state,room.events,{status:'running',pendingPermissions:[]},f.service.health(),t);
  const a=view(now+60000),b=view(now+4*60000);
  const reply=verifiedView({view:b as unknown as Record<string,unknown>,error:null,worker:'ready'},'w',{roomId:room.id,knownWorker:'w',knownRevision:viewRevision(a,'w')});
  assert.equal(reply.unchanged,false);assert.ok(reply.view);
  assert.match((reply.view!.controllerBanner as any).text,/4 分钟/);
  assert.notEqual(viewRevision(a,'w'),viewRevision(b,'w'));
  assert.equal(viewRevision(a,'w'),viewRevision(view(now+60001),'w'));
  delete room.state.controller!.silence;
  f.fake.responder=()=>({gate:new Promise(()=>{})});
  await f.service.dispatch(room,{title:'retry',tier:f.tiers[0].name,brief:f.brief,workdir:f.copy});
  const {round}=await f.sent(room);round.waiting={kind:'retry',retryAt:now+10*60000,source:'host',detail:''};
  const c=view(now+60000),d=view(now+6*60000);
  assert.match(c.lines[0].current!.label,/9 分钟后重试/);assert.match(d.lines[0].current!.label,/4 分钟后重试/);
  assert.notEqual(viewRevision(c,'w'),viewRevision(d,'w'));
  assert.equal(viewRevision(view(now+60001),'w'),viewRevision(view(now+61000),'w'));
 }finally{f.cleanup();}
});

test('0.19 r1 each fresh listing issues a request after the caller asks even while reads are in flight',async()=>{
 let calls=0;const ids=['old'],releases:(()=>void)[]=[];
 const connection:any={status:'connected',api:{agents:{list:async()=>{
  calls++;const entries=ids.map(id=>({agent:{id,provider:'claude',status:'idle',pendingPermissions:[]}}));
  await new Promise<void>(resolve=>releases.push(resolve));return{entries,pageInfo:{hasMore:false}};
 }}}};
 const adapter=new PaseoAdapter(connection,{epoch:()=>'boot'}),early=adapter.listAgents(),shared=adapter.listAgents();
 ids.push('created-after');const fresh=adapter.listAgents({fresh:true});
 ids.push('created-later');const fresher=adapter.listAgents({fresh:true});
 const issued=calls;releases.splice(0).forEach(release=>release());
 const [a,b,c,d]=await Promise.all([early,shared,fresh,fresher]);
 assert.equal(issued,3);assert.deepEqual(a,b);assert.equal(a.has('created-after'),false);
 assert.ok(c.has('created-after'));assert.equal(c.has('created-later'),false);assert.ok(d.has('created-later'));
});

test('0.19 r1 observation fully reconciles missed additions/removals every 60 seconds and releases its timer',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 let calls=0,reconciled=0;const ids=['old'],snapshots:string[][]=[];
 const connection:any={status:'connected',close:async()=>{},onStatus:()=>()=>{},raw:{on:()=>()=>{}},api:{agents:{list:async()=>{
  calls++;return{entries:ids.map(id=>({agent:{id,provider:'claude',status:'idle',pendingPermissions:[]}})),pageInfo:{hasMore:false}};
 }}}};
 const adapter=new PaseoAdapter(connection,{epoch:()=>'boot'}),off=await adapter.observeAgents({snapshot:agents=>{snapshots.push([...agents.keys()]);},reconciled(){reconciled++;},update(){},error:reason=>assert.fail(reason)});
 try{
  ids.splice(0,1,'missed-update');t.mock.timers.tick(59999);await flush();assert.equal(calls,1);
  assert.deepEqual([...await adapter.listAgents()].map(([id])=>id),['old']);
  t.mock.timers.tick(1);await flush();assert.equal(calls,2);
  assert.deepEqual([...await adapter.listAgents()].map(([id])=>id),['missed-update']);
  assert.deepEqual(snapshots,[['old']]);assert.equal(reconciled,1);
  connection.status='disconnected';t.mock.timers.tick(60000);await flush();assert.equal(calls,2);
 }finally{await off();}
 connection.status='connected';t.mock.timers.tick(60000);await flush();assert.equal(calls,2);
});

test('0.19 r1 uncached task tiers see newly available providers and changed modes after warming options',async()=>{
 const f=await controllerFixture();try{
  let ids=['claude'],mode='old',available=0,config=0,modes=0;
  const connection:any={raw:{getDaemonConfig:async()=>{config++;return{config:{providers:{}}};}},api:{providers:{
   listAvailable:async()=>{available++;return{providers:ids.map(provider=>({provider,available:true})),error:null};},
   listModes:async()=>{modes++;return{modes:[{id:mode,label:mode}],error:null};},
  }}};
  const adapter=new PaseoAdapter(connection,{epoch:()=>'boot'});await adapter.providerOptions();
  f.fake.providerOptions=adapter.providerOptions.bind(adapter);f.fake.assertProvider=adapter.assertProvider.bind(adapter);
  (f.service as any).tierSettings=async()=>undefined;
  ids=['claude','codex'];mode='new';const tiers=await f.service.taskTiers();
  assert.ok(tiers.some(t=>t.provider==='codex'));assert.ok(tiers.length>0);assert.ok(tiers.every(t=>t.mode==='new'));
  assert.ok(available>=2);assert.ok(config>=2);assert.equal(modes,3);
 }finally{f.cleanup();}
});
