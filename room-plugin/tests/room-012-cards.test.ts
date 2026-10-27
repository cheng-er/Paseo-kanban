import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {TimelineOutbox} from '../server/timeline-outbox.ts';
import {roomCards,readRoomCard} from '../shared/core/room-cards.ts';

test('T706/R06/U01 same card identity updates, boot replay rebuilds without duplicates or closed timeline reads',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec),received=new Map<string,any>();let calls=0;
  const append=async(agentId:string,card:any)=>{calls++;received.set(agentId+'|'+card.id,card);};const box=new TimelineOutbox(f.store,append,()=>{},async()=>new Set((await f.fake.listAgents()).keys()));
  await f.service.command({requestId:'plan-card-1',roomId:room.id,command:'plan',line:null,options:{'plan-action':'set',definition:JSON.stringify({version:1,stages:[{id:'one',title:'one',items:[]},{id:'two',title:'two',items:[]}]})},callerId:null});
  await box.flush();const before=calls;await box.flush();assert.equal(calls,before);assert.equal(received.size,2);
  await f.service.command({requestId:'plan-card-2',roomId:room.id,command:'plan',line:null,options:{'plan-action':'set',definition:JSON.stringify({version:1,stages:[{id:'one',title:'new',items:[]}]})},callerId:null});await box.flush();assert.equal(received.size,3);
  const restarted=new TimelineOutbox(f.store,append,()=>{},async()=>new Set((await f.fake.listAgents()).keys()));await restarted.flush();assert.equal(received.size,3);assert.equal(f.fake.readCalls.length,0);
 }finally{f.cleanup();}
});
test('T706 delivery uses the actual check count, two summary lines, and rejects future/malformed card payloads',async()=>{
 const f=await controllerFixture();try{f.fake.responder=()=>({gate:new Promise(()=>{})});const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'result',tier:'标准',brief:f.brief,workdir:f.copy});
  room.append({event:'round_checked',line_id:'L1',round:1,checks:[{name:'a',status:'passed',detail:''},{name:'b',status:'passed',detail:''},{name:'c',status:'failed',detail:''}],verdict:null,result_path:f.copy+'/DELIVERY.md',report:'first\nsecond\nthird',elapsed_ms:10});
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='delivery')!;assert.equal(card.data.passed,2);assert.equal(card.data.total,3);assert.equal(card.data.text,'first\nsecond');assert.ok(readRoomCard(card.data));assert.equal(readRoomCard({...card.data,schemaVersion:2}),null);assert.equal(readRoomCard({...card.data,rows:[{}]}),null);
 }finally{f.cleanup();}
});
test('T706 Unknown agent remains pending, retries when loaded, and never wakes or reads the conversation',async()=>{
 const f2=await controllerFixture();try{const room=await f2.service.create(f2.spec);await f2.service.command({requestId:'plan-cold',roomId:room.id,command:'plan',line:null,options:{'plan-action':'set',definition:JSON.stringify({version:1,stages:[{id:'one',title:'one',items:[]}]})},callerId:null});let loaded=false,calls=0;
  const outbox=new TimelineOutbox(f2.store,async()=>{calls++;if(!loaded)throw Error('Unknown agent');},()=>{},async()=>loaded?new Set((await f2.fake.listAgents()).keys()):new Set());await outbox.flush();assert.equal(outbox.pending,2);assert.equal(f2.fake.readCalls.length,0);assert.equal(f2.fake.agents.get(room.state.controller!.agentId!)!.sends.length,0);loaded=true;await outbox.flush();assert.equal(outbox.pending,0);await outbox.flush();assert.equal(calls,2);
 }finally{f2.cleanup();}
});
test('T706 projection follows the current controller binding and serializes updates',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'needs approval',tier:'高风险',brief:f.brief,workdir:f.copy});let active=0,max=0;const cards:any[]=[];
  const outbox=new TimelineOutbox(f.store,async(agentId,card)=>{active++;max=Math.max(max,active);await Promise.resolve();cards.push({agentId,card});active--;},()=>{},async()=>new Set((await f.fake.listAgents()).keys()));
  await Promise.all([outbox.flush(),outbox.flush()]);assert.equal(max,1);assert.equal(cards.length,2);const id=cards.find(c=>c.card.data.type==='dispatch').card.id;
  await f.service.decide(room,room.state.controller!.pending[0].id,false,'later');await outbox.flush();assert.equal(cards.at(-1).card.id,id);assert.equal(cards.at(-1).card.data.rows[0].approved,false);
  const newAgent=await f.fake.createAgent({provider:'claude',model:'haiku',thinking:null,mode:'bypassPermissions',cwd:f.project,title:'new',env:{},idempotencyKey:'new-controller',workspaceId:f.spec.workspaceId});await f.service.bind(room,newAgent,f.spec.workspaceId,false,'existing');await outbox.flush();assert.equal(cards.at(-1).agentId,newAgent);
 }finally{f.cleanup();}
});
test('T721/T724 an aborted round card remains aborted after its line is finalized',async()=>{
 const f=await controllerFixture();try{f.fake.responder=()=>({gate:new Promise(()=>{})});const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'abort',tier:'标准',brief:f.brief,workdir:f.copy});await f.service.abandonRound(room,'L1','test input error');await f.service.done(room,'L1',{archive:false});const card=roomCards(room.state,room.events).find(c=>c.data.lineId==='L1'&&c.data.type==='dispatch')!;assert.equal(card.data.title,'L1 · 已中止');assert.equal(card.data.rows![0].status,'已中止');}finally{f.cleanup();}
});
