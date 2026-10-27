import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {canonicalDirectory} from '../server/controller.ts';

// 0.14.2: a folder the host still lists (or an old line still names) after it was deleted must not
// break room creation or dispatch with a bare「ENOENT … realpath」.
test('V1 canonicalDirectory: a vanished folder compares by its resolved path',()=>{
 const gone=path.resolve('Z:/no/such/room-0142-folder');
 assert.equal(canonicalDirectory(gone),gone.replace(/[\\/]+$/,'').toLowerCase());
 assert.equal(canonicalDirectory(gone+path.sep),canonicalDirectory(gone));
});
test('V2 creating a room while the host lists a workspace whose folder was deleted',async()=>{
 const f=await controllerFixture();try{
  const gone=path.join(f.home,'deleted-line');fs.mkdirSync(gone);await f.fake.createWorkspace(gone,'old line');fs.rmSync(gone,{recursive:true});
  const room=await f.service.create(f.spec);assert.ok(room.id,'room created with an existing main workspace');
  const fresh=await f.service.create({...f.spec,shortName:'新建工作区',workspaceId:undefined,recordDir:path.join(f.project,'records-2')});
  assert.ok(fresh.state.controller?.plan?.workspaceId||fresh.events.some(e=>e.event==='controller_workspace_ready'),'and with a workspace the room creates itself');
 }finally{f.cleanup();}
});
test('V3 dispatching while an old active line still names a deleted folder',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  const old=path.join(f.home,'old-copy');fs.mkdirSync(old);
  f.fake.responder=()=>({gate:new Promise(()=>{})});
  await f.service.dispatch(room,{title:'old',tier:'照做',brief:f.brief,workdir:old});await f.sent(room);
  fs.rmSync(old,{recursive:true});
  const r=await f.service.dispatch(room,{title:'new',tier:'照做',brief:f.brief,workdir:f.copy});
  assert.ok(r.ok,String(r.error??r.reason));
 }finally{f.cleanup();}
});

// 0.14.2: on the phone「在讨论室里看」opens the standalone room page instead of a panel tab. A panel tab
// there is bound to the controller session and the host keeps it as「This plugin panel is
// unavailable.」once that session is archived; the plugin cannot close host tabs.
import {openRoomView,observePanelLine,observePageLine,observeSurfaceRoom} from '../client/panel-target.ts';
import {controllerRoomHarness} from './helpers/controller-room-harness.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';
const opener=()=>{const calls:any[]=[];return {calls,client:{openPanel:(id:string,options:any)=>calls.push(['panel',id,options]),openSurface:(id:string)=>calls.push(['surface',id])}};};
test('W1 phone: the standalone page opens on the room and line asked for; no panel tab',()=>{
 const {calls,client}=opener(),rooms:string[]=[],pageLines:(string|null)[]=[],panelLines:(string|null)[]=[];
 openRoomView(client,{host:'w1',room:'r1',agentId:'a',workspaceId:'w',compact:true,line:'L2'});
 assert.deepEqual(calls,[['surface','rooms']]);
 const stopRooms=observeSurfaceRoom('w1',room=>rooms.push(room)),stopPage=observePageLine('w1','r1',line=>pageLines.push(line)),stopPanel=observePanelLine('w1','r1',line=>panelLines.push(line));
 assert.deepEqual(rooms,['r1'],'a page mounted later still gets the room');assert.deepEqual(pageLines,['L2']);assert.deepEqual(panelLines,[],'the desktop panel is not told');
 openRoomView(client,{host:'w1',room:'r2',agentId:'a',workspaceId:'w',compact:true});
 assert.deepEqual(rooms,['r1','r2'],'a page already open switches rooms');
 openRoomView(client,{host:'w1',room:'r1',agentId:'a',workspaceId:'w',compact:true,line:null});
 assert.deepEqual(pageLines,['L2',null],'the controller pill clears an earlier line');
 stopRooms();stopPage();stopPanel();
});
test('W2 desktop: still the panel beside the conversation',()=>{
 const {calls,client}=opener(),panelLines:(string|null)[]=[],rooms:string[]=[];
 openRoomView(client,{host:'w2',room:'r1',agentId:'a',workspaceId:'w',compact:false,line:'L1'});
 assert.deepEqual(calls,[['panel','room-agent',{workspaceId:'w',agentId:'a',location:'explorer'}]]);
 const stopPanel=observePanelLine('w2','r1',line=>panelLines.push(line)),stopRooms=observeSurfaceRoom('w2',room=>rooms.push(room));
 assert.deepEqual(panelLines,['L1']);assert.deepEqual(rooms,[],'the standalone page is not switched');
 stopPanel();stopRooms();
});
test('W3 the phone room page opens the requested line, and 换总控 from the alert card',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);f.fake.responder=()=>({gate:new Promise(()=>{})});
  await f.service.dispatch(room,{title:'看这条',tier:'照做',brief:f.brief,workdir:f.copy});await f.sent(room);
  const view=buildControllerView(room.state,room.events,undefined,f.service.health(room.id)),line=view.lines[0]!;
  const {client}=opener();openRoomView(client,{host:'standalone-test',room:view.roomId,agentId:'a',workspaceId:'w',compact:true,line:line.id});
  const h=controllerRoomHarness(view),stop=h.runEffects();h.render();
  assert.ok(h.find('View',p=>p.testID==='controller-detail'),'the line detail is open');
  for(const cleanup of stop)if(typeof cleanup==='function')cleanup();
  openRoomView(client,{host:'standalone-test',room:view.roomId,agentId:'a',workspaceId:'w',compact:true,line:'@controller-bind'});const h2=controllerRoomHarness(view);h2.runEffects();h2.render();
  assert.ok(h2.find('Sheet',p=>p.open&&p.title==='换总控'),'换总控 is open');
 }finally{f.cleanup();}
});
