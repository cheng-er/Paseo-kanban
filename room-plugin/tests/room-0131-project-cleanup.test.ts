import fs from 'node:fs';import path from 'node:path';import test from 'node:test';import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';import {until} from './helpers/fake.ts';import {validateEvents} from '../shared/core/validate.ts';

type F=Awaited<ReturnType<typeof controllerFixture>>;
const rootOf=(f:F,dir:string)=>[...f.fake.projects].find(([,root])=>root===dir)?.[0];
async function finishedLine(f:F,workdir:string,title='cleanup'){
 const room=await f.service.create(f.spec);await f.service.dispatch(room,{title,tier:'照做',brief:f.brief,workdir});
 const {line,agentId}=await f.sent(room);await until(()=>f.fake.agents.get(agentId)!.status==='idle');
 return {room,line,agentId,workspaceId:line.rounds[0].workspaceId!};
}

test('R0131 a project the room created is removed once its own workspace is archived',async()=>{const f=await controllerFixture();try{
 const before=new Set(f.fake.projects.values());assert.ok(!before.has(f.copy),'fixture: line workdir is not a project yet');
 const {room,line,workspaceId}=await finishedLine(f,f.copy);
 assert.equal(line.rounds[0].createdProjectRoot,f.copy,'the new project is attributed to the round that created it');
 assert.ok(rootOf(f,f.copy),'project exists while the line is open');
 await f.service.done(room,line.id);await f.service.sessionArchiver.run(room);
 assert.equal(f.fake.workspaces.get(workspaceId)!.archived,true);
 assert.equal(rootOf(f,f.copy),undefined,'sidebar entry removed');
 assert.ok(fs.existsSync(f.copy),'files stay on disk');
 assert.ok(room.events.some(e=>e.event==='project_removed'&&e.project_root===f.copy));
 const calls=f.fake.log.filter(l=>l.startsWith('remove project')).length;await f.service.sessionArchiver.run(room);
 assert.equal(f.fake.log.filter(l=>l.startsWith('remove project')).length,calls,'idempotent');
 assert.deepEqual(validateEvents(room.events),[]);
}finally{f.cleanup();}});

test('R0131 a project that already existed is never claimed or removed',async()=>{const f=await controllerFixture();try{
 f.fake.projects.set('project-preexisting',f.copy);
 const {room,line,workspaceId}=await finishedLine(f,f.copy,'existing');
 assert.equal(line.rounds[0].createdProjectRoot,undefined);
 await f.service.done(room,line.id);await f.service.sessionArchiver.run(room);
 assert.equal(f.fake.workspaces.get(workspaceId)!.archived,true);
 assert.equal(f.fake.projects.get('project-preexisting'),f.copy,'user project kept');
 assert.equal(f.fake.log.some(l=>l.startsWith('remove project')),false);
}finally{f.cleanup();}});

test('R0131 any other active workspace under the root keeps the project, and a later sweep removes it',async()=>{const f=await controllerFixture();try{
 const {room,line}=await finishedLine(f,f.copy,'shared');
 const other=await f.fake.createWorkspace(f.copy,'host opened this folder too');
 await f.service.done(room,line.id);await f.service.sessionArchiver.run(room);
 assert.ok(rootOf(f,f.copy),'kept while the host still has a workspace there');
 assert.equal(f.fake.workspaces.get(other)!.archived,false,'host workspace untouched');
 await f.fake.archiveWorkspace(other);await f.service.projectCleanup.sweep(room);
 assert.equal(rootOf(f,f.copy),undefined);assert.deepEqual(validateEvents(room.events),[]);
}finally{f.cleanup();}});

test('R0131 a workspace nested under the root also keeps the project',async()=>{const f=await controllerFixture();try{
 const {room,line}=await finishedLine(f,f.copy,'nested');
 const sub=path.join(f.copy,'sub');fs.mkdirSync(sub,{recursive:true});const nested=await f.fake.createWorkspace(sub,'nested');
 await f.service.done(room,line.id);await f.service.sessionArchiver.run(room);
 assert.ok(rootOf(f,f.copy));assert.equal(f.fake.workspaces.get(nested)!.archived,false);
}finally{f.cleanup();}});

test('R0131 the room project directory is never a candidate, and list failures leave everything in place',async()=>{const f=await controllerFixture();try{
 const {room,line}=await finishedLine(f,f.copy,'failing');
 const list=f.fake.listProjects.bind(f.fake);f.fake.listProjects=async()=>{throw Error('connection lost');};
 await f.service.done(room,line.id);await f.service.sessionArchiver.run(room);
 f.fake.listProjects=list;assert.ok(rootOf(f,f.copy),'failure only defers');
 await f.service.projectCleanup.sweep(room);assert.equal(rootOf(f,f.copy),undefined,'next sweep finishes the job');
 assert.ok(!f.service.projectCleanup.candidates(room).length);
 const fake={...room,state:{...room.state,projectDir:f.copy}} as typeof room;
 for(const r of room.state.controller!.lines[0].rounds)r.projectRemoved=false;
 assert.deepEqual(f.service.projectCleanup.candidates(fake),[],'room project dir excluded');
}finally{f.cleanup();}});

test('R0131 unknown project origin (snapshot failed) claims nothing',async()=>{const f=await controllerFixture();try{
 const list=f.fake.listProjects.bind(f.fake);let first=true;f.fake.listProjects=async()=>{if(first){first=false;throw Error('timeout');}return list();};
 const {line}=await finishedLine(f,f.copy,'unknown');
 assert.equal(line.rounds[0].createdProjectRoot,undefined);
}finally{f.cleanup();}});

test('R0131 finishing the room removes projects of lines still open, and the closed ledger stays valid',async()=>{const f=await controllerFixture();try{
 const {room,workspaceId}=await finishedLine(f,f.copy,'finish');
 await f.service.finishRoom(room,true);
 assert.ok(room.state.closed,'room closed');
 assert.equal(f.fake.workspaces.get(workspaceId)!.archived,true);
 assert.equal(rootOf(f,f.copy),undefined,'sidebar entry removed on close');
 assert.deepEqual(validateEvents(room.events),[]);
}finally{f.cleanup();}});
