import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {URL} from 'node:url';
import {PLUGIN_VERSION,CONTRACT_VERSION,assertContractVersion} from '../shared/version.ts';
import {getRpc,lineRpc} from '../shared/contracts.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {Room} from '../server/store.ts';
import {roomCards,readRoomCard} from '../shared/core/room-cards.ts';

test('T710 product/lock/wire versions agree and legacy clients receive an explicit compatibility error',()=>{
 const pkg=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url),'utf8'));
 const lock=JSON.parse(fs.readFileSync(new URL('../package-lock.json',import.meta.url),'utf8'));
 assert.equal(PLUGIN_VERSION,'0.19.0');assert.equal(pkg.version,PLUGIN_VERSION);assert.equal(lock.version,PLUGIN_VERSION);assert.equal(lock.packages[''].version,PLUGIN_VERSION);assert.equal(CONTRACT_VERSION,12);
 assert.throws(()=>assertContractVersion(undefined),/升级 room-line CLI 或刷新 Paseo 前端/);
 assert.throws(()=>assertContractVersion(9),/契约不兼容/);assert.throws(()=>assertContractVersion(11),/契约不兼容/);assert.doesNotThrow(()=>assertContractVersion(12));
 assert.equal(getRpc.input.parse({roomId:'12345678-1234-4234-8234-123456789abc',contractVersion:12}).contractVersion,12);
 const wire=lineRpc.output.parse({ok:true,line:null,agentId:null,status:'ready',executionPlan:{revision:2,definition:{version:1,stages:[{id:'s',title:'stage',items:[{id:'i',title:'planned'}]}]},active:1,completed:[],readyHint:'ready'}});
 assert.equal(wire.executionPlan?.definition.stages[0].items[0].title,'planned');assert.equal(wire.executionPlan?.readyHint,'ready');
});
test('T710 controller-1 replays without migration writes; first new plan appends one upgrade and preserves legacy bytes',async()=>{
 const f=await controllerFixture();try{
  const modern=await f.service.create(f.spec);modern.close();
  const events=structuredClone(modern.events);assert.equal(events[0].event,'room_created');if(events[0].event==='room_created')events[0].protocol='controller-1';
  const original=events.map(e=>JSON.stringify(e)+'\n').join('');fs.writeFileSync(modern.jsonlPath,original);
  const room=new Room(modern.recordDir,events,()=>{});f.store.rooms.set(room.id,room);
  assert.equal(room.state.controller?.executionPlan,null);assert.equal(roomCards(room.state,room.events).length,1);
  const seq=room.state.lastSeq;await f.service.command({requestId:'pure-legacy-status',roomId:room.id,command:'status',line:null,options:{},callerId:null});assert.equal(room.state.lastSeq,seq);assert.equal(fs.readFileSync(room.jsonlPath,'utf8'),original);
  const result=await f.service.command({requestId:'legacy-new-plan',roomId:room.id,command:'plan',line:null,options:{'plan-action':'set',definition:JSON.stringify({version:1,stages:[{id:'s',title:'new',items:[]}]})},callerId:null});
  assert.equal(result.ok,true);assert.equal(room.state.protocol,'controller-2');assert.equal(room.events.filter(e=>e.event==='controller_protocol_upgraded').length,1);assert.ok(fs.readFileSync(room.jsonlPath,'utf8').startsWith(original));
  assert.deepEqual(roomCards(room.state,room.events).map(c=>c.data.type),['summary','connection','plan']);
  await f.service.command({requestId:'legacy-enter-plan',roomId:room.id,command:'plan',line:null,options:{'plan-action':'enter',phase:'1'},callerId:null});
  assert.equal(room.events.filter(e=>e.event==='controller_protocol_upgraded').length,1);
  room.close();const upgraded=new Room(room.recordDir,structuredClone(room.events),()=>{});f.store.rooms.set(room.id,upgraded);assert.equal(upgraded.state.protocol,'controller-2');assert.equal(upgraded.state.controller?.executionPlan?.active,1);
  const marker=upgraded.events.find(e=>e.event==='controller_protocol_upgraded');
  // The marker names the first writer that understands controller-2 (0.12.0), not the current version: a 0.12 plugin must still write rooms upgraded by later versions.
  assert.equal(marker?.min_writer_version,'0.12.0');assert.equal(upgraded.readOnlyReason,null);
  const foreign=new Room(room.recordDir,upgraded.events.map(e=>e.event==='controller_protocol_upgraded'?{...e,min_writer_version:'9.9.9'}:e),()=>{});assert.equal(foreign.readOnlyReason,'不支持协议升级或最低写者版本，房间只读');foreign.close();
 }finally{f.cleanup();}
});
test('T710 malformed optional card fields fail readably instead of reaching React',()=>{
 const base={schemaVersion:1,roomId:'room',sourceSeq:1,occurredAt:'now',title:'card',type:'delivery'};
 for(const value of [{...base,text:{}},{...base,round:'1'},{...base,total:-1},{...base,active:'yes'},{...base,rows:[{id:'r',title:'r',model:'m',reason:'',approved:null,status:{}}]}])assert.equal(readRoomCard(value),null);
 assert.ok(readRoomCard({...base,text:'two lines',total:3,passed:2}));
});
