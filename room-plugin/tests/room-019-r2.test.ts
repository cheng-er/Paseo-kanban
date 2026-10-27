import test from 'node:test';
import assert from 'node:assert/strict';
import {PaseoAdapter,type ControllerAdapter} from '../server/adapter/paseo.ts';
import {ControllerEngine} from '../server/controller-engine.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';

const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));

// 0.19 perf: assertion regressions adapt Opus review-opus/review-019-r1.test.ts probes.
async function runningObservation(){
 const f=await controllerFixture();
 try{
  const room=await f.service.create(f.spec);f.fake.responder=()=>({gate:new Promise(()=>{})});
  await f.service.dispatch(room,{title:'running',tier:f.tiers[0].name,brief:f.brief,workdir:f.copy});
  const {round}=await f.sent(room);await until(()=>round.sent&&round.phase==='running');
  const originalList=f.fake.listAgents.bind(f.fake),agents=await originalList(),logs:string[]=[];
  let calls=0,fail=false,hold:Promise<void>|null=null,status:(value:string)=>void=()=>{},restores=0,scans=0,losses=0;
  const connection:any={status:'connected',close:async()=>{},onStatus:(fn:typeof status)=>{status=fn;return()=>{};},raw:{on:()=>()=>{}},api:{agents:{list:async()=>{
   calls++;if(hold)await hold;if(fail)throw Error('Request timeout');
   return{entries:[...agents.values()].map(a=>({agent:{...a,status:a.rawStatus??a.status}})),pageInfo:{hasMore:false}};
  }}}};
  const adapter=new PaseoAdapter(connection,{epoch:()=>f.fake.daemonEpoch(),log:(line:string)=>logs.push(line)});
  for(const id of f.fake.observed)adapter.observeTurn(id);
  f.fake.observeAgents=adapter.observeAgents.bind(adapter);(f.fake as ControllerAdapter).listAgents=adapter.listAgents.bind(adapter);
  const restore=f.service.restore.bind(f.service),activity=f.service.flushActivity.bind(f.service),lost=f.service.observationLost.bind(f.service);
  f.service.restore=async agents=>{restores++;await restore(agents);};
  f.service.flushActivity=(now?:number)=>{scans++;activity(now);};
  f.service.observationLost=reason=>{losses++;lost(reason);};
  const engine=new ControllerEngine(f.service);await engine.start();await engine.tick();await flush();
  const settle=async()=>{await flush();await (engine as any).scanning;await flush();};
  return{f,room,round,adapter,engine,logs,agents,settle,calls:()=>calls,restores:()=>restores,scans:()=>scans,losses:()=>losses,
   fail:(value:boolean)=>{fail=value;},hold:(value:Promise<void>|null)=>{hold=value;},status:(value:string)=>{connection.status=value;status(value);},
   close:async()=>{await engine.stop();f.cleanup();}};
 }catch(error){f.cleanup();throw error;}
}

test('0.19 r2 repeated periodic reconciliation scans a running line without restore or ledger writes',async t=>{
 t.mock.timers.enable({apis:['setInterval']});const h=await runningObservation();
 try{
  const seq=h.room.state.lastSeq,events=h.room.events.length,restores=h.restores(),scans=h.scans();
  assert.equal(restores,1);assert.equal(h.round.observationActive,true);
  for(let i=0;i<3;i++){t.mock.timers.tick(60000);await h.settle();}
  assert.equal(h.restores(),restores);assert.equal(h.room.state.lastSeq,seq);assert.equal(h.room.events.length,events);
  assert.ok(h.scans()>=scans+3,'each periodic snapshot triggers the ordinary scan');
  assert.equal(h.calls(),4);assert.equal(h.f.service.health().ready,true);assert.equal(h.round.phase,'running');
 }finally{await h.close();}
});

test('0.19 r2 periodic reconciliation atomically fixes missed changes, keeps concurrent updates and signals an ordinary scan',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 let event:(e:any)=>void=()=>{},snapshots=0,reconciled=0,calls=0;
 const old={id:'old',provider:'claude',status:'idle',pendingPermissions:[]},fresh={...old,id:'new',title:'before concurrent update'};
 const connection:any={status:'connected',close:async()=>{},onStatus:()=>()=>{},raw:{on:(fn:typeof event)=>{event=fn;return()=>{};}},api:{agents:{list:async(input:any)=>{
  calls++;if(calls===1)return{entries:[{agent:old}],pageInfo:{hasMore:false}};
  if(!input.page.cursor)return{entries:[{agent:fresh}],pageInfo:{hasMore:true,nextCursor:'p2'}};
  event({type:'agent_update',payload:{kind:'upsert',agent:{...fresh,title:'concurrent update'}}});
  return{entries:[],pageInfo:{hasMore:false}};
 }}}};
 const adapter=new PaseoAdapter(connection,{epoch:()=>'boot'});
 const off=await adapter.observeAgents({snapshot:()=>{snapshots++;},update(){},reconciled:async()=>{
  reconciled++;const agents=await adapter.listAgents();assert.deepEqual([...agents.keys()],['new']);assert.equal(agents.get('new')!.title,'concurrent update');
 },error:reason=>assert.fail(reason)});
 try{t.mock.timers.tick(60000);await flush();assert.equal(calls,3);assert.equal(snapshots,1);assert.equal(reconciled,1);}
 finally{await off();}
});

test('0.19 r2 periodic timeouts preserve readiness, snapshot and ledger; only real connection loss enters recovery',async t=>{
 t.mock.timers.enable({apis:['setInterval']});const h=await runningObservation();
 try{
  const seq=h.room.state.lastSeq,events=h.room.events.length,held=await h.adapter.listAgents(),restores=h.restores();
  let release!:()=>void;h.hold(new Promise<void>(resolve=>{release=resolve;}));h.fail(true);
  t.mock.timers.tick(60000);await flush();t.mock.timers.tick(60000);await flush();h.hold(null);release();await h.settle();
  assert.equal(h.calls(),3);assert.equal(h.restores(),restores);assert.equal(h.room.state.lastSeq,seq);assert.equal(h.room.events.length,events);
  assert.deepEqual(await h.adapter.listAgents(),held);assert.equal(h.f.service.health().ready,true);assert.equal(h.f.service.health().phase,'recovered');
  assert.equal(h.losses(),0);
  assert.equal(h.logs.length,1,'two failures completing together log at most once per minute');assert.match(h.logs[0],/reconciliation.*Request timeout/);
  h.fail(false);t.mock.timers.tick(60000);await h.settle();assert.equal(h.calls(),4);assert.equal(h.restores(),restores);assert.equal(h.room.state.lastSeq,seq);
  h.fail(true);h.hold(new Promise<void>(resolve=>{release=resolve;}));t.mock.timers.tick(60000);await flush();
  h.status('disconnected');assert.equal(h.f.service.health().ready,false);assert.ok(h.room.events.slice(events).some(e=>e.event==='controller_turn_missed'));
  h.status('connected');h.hold(null);release();await h.settle();assert.equal(h.f.service.health().ready,false);
  assert.equal(h.losses(),2,'the queued reconnect failure still reports observation loss');assert.equal(h.calls(),6);
  assert.equal(h.logs.length,1,'an obsolete periodic failure must not report against a new connection');
  h.fail(false);h.status('disconnected');h.status('connected');await h.settle();assert.equal(h.restores(),restores+1);assert.equal(h.f.service.health().ready,true);
 }finally{await h.close();}
});
