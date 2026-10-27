import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {RoomSkillInstaller} from '../server/skill-install.ts';

const owned='---\nname: room-line\ndescription: 任务台细则\nmetadata:\n  owner: discussion-room\n---\n\n技能全文。\n';
function fixture(env:NodeJS.ProcessEnv={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'room-skill-')),userHome=path.join(root,'user'),logs:string[]=[];
 const plugin=(name:string,content=owned)=>{const dir=path.join(root,name,'room-plugin');fs.mkdirSync(path.join(dir,'skills','room-line'),{recursive:true});fs.writeFileSync(path.join(dir,'skills','room-line','SKILL.md'),content);fs.writeFileSync(path.join(dir,'package.json'),'{"name":"discussion-room"}');return dir;};
 const pluginDir=plugin('current'),manager=new RoomSkillInstaller(pluginDir,{userHome,env,log:line=>logs.push(line)});
 const target=(id='claude')=>manager.run('read').entries.find(e=>e.id===id)!.path;
 const link=(source:string,id='claude')=>{const dest=target(id);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.symlinkSync(source,dest,process.platform==='win32'?'junction':'dir');return dest;};
 return {root,userHome,pluginDir,plugin,manager,target,link,logs,cleanup(){assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('room-skill-'));fs.rmSync(root,{recursive:true,force:true});}};
}

test('0.16.0 skill installs verified roots only, idempotently; reads retain the last results',()=>{
 const f=fixture();try{
  const r=f.manager.run('install');assert.equal(r.ok,true);assert.deepEqual(r.entries.map(e=>e.id),['claude','codex','agents']);
  for(const row of r.entries){assert.equal(row.status,'installed');assert.ok(fs.lstatSync(row.path).isSymbolicLink());assert.equal(fs.realpathSync(row.path),fs.realpathSync(path.join(f.pluginDir,'skills','room-line')));}
  assert.deepEqual(f.manager.run('read').entries,r.entries);
  assert.ok(f.manager.run('install').entries.every(e=>e.status==='current'));
 }finally{f.cleanup();}
});

test('0.16.0 skill retargets an owned old plugin link, leaving both plugin trees intact',()=>{
 const f=fixture();try{
  const old=f.plugin('old'),dest=f.link(path.join(old,'skills','room-line'));
  assert.equal(f.manager.run('install').entries[0].status,'installed');
  assert.equal(fs.realpathSync(dest),fs.realpathSync(path.join(f.pluginDir,'skills','room-line')));
  assert.equal(fs.readFileSync(path.join(old,'skills','room-line','SKILL.md'),'utf8'),owned);
 }finally{f.cleanup();}
});

test('0.16.0 skill never replaces or removes a plain same-name directory, even with our marker',()=>{
 const f=fixture();try{
  fs.mkdirSync(f.target(),{recursive:true});fs.writeFileSync(path.join(f.target(),'SKILL.md'),owned);
  assert.equal(f.manager.run('install').entries[0].status,'conflict');
  assert.equal(f.manager.run('remove').entries[0].status,'conflict');
  assert.equal(fs.readFileSync(path.join(f.target(),'SKILL.md'),'utf8'),owned);
 }finally{f.cleanup();}
});

for(const kind of ['foreign','wrong-location','wrong-package','unmarked','dangling'])test(`0.16.0 skill leaves ${kind} links untouched on install and removal`,()=>{
 const f=fixture();try{
  let source:string;
  if(kind==='foreign'||kind==='dangling'){source=path.join(f.root,kind);if(kind==='foreign')fs.mkdirSync(source);}
  else if(kind==='wrong-location'){source=path.join(f.root,'elsewhere');fs.mkdirSync(source);fs.writeFileSync(path.join(source,'SKILL.md'),owned);}
  else {const dir=f.plugin(kind,kind==='unmarked'?owned.replace('discussion-room','someone-else'):owned);if(kind==='wrong-package')fs.writeFileSync(path.join(dir,'package.json'),'{"name":"other-plugin"}');source=path.join(dir,'skills','room-line');}
  const dest=f.link(source),before=fs.readlinkSync(dest);
  assert.equal(f.manager.run('install').entries[0].status,'conflict');
  assert.equal(f.manager.run('remove').entries[0].status,'conflict');assert.equal(fs.readlinkSync(dest),before);
 }finally{f.cleanup();}
});

test('0.16.0 skill removes only owned links, preserving every target and sibling skill',()=>{
 const f=fixture();try{
  const old=f.plugin('old'),dest=f.link(path.join(old,'skills','room-line'));
  const sibling=path.join(path.dirname(dest),'dispatch-subagents');fs.mkdirSync(sibling);fs.writeFileSync(path.join(sibling,'SKILL.md'),'keep');
  const result=f.manager.run('remove');assert.equal(result.entries[0].status,'removed');assert.ok(result.entries.slice(1).every(e=>e.status==='missing'));
  assert.equal(fs.existsSync(dest),false);assert.equal(fs.readFileSync(path.join(old,'skills','room-line','SKILL.md'),'utf8'),owned);assert.equal(fs.readFileSync(path.join(sibling,'SKILL.md'),'utf8'),'keep');
 }finally{f.cleanup();}
});

for(const home of ['D:\\CCSwitch\\RemoteAgent\\room-0.13-test\\paseo-home','d:/ccswitch/remoteagent/room-0.13-test/paseo-home/','D:\\CCSwitch\\RemoteAgent\\room-0.13-test\\other\\..\\paseo-home\\'])test(`0.16.0 skill test host skips all mutations after path normalization: ${home}`,()=>{
 const f=fixture({PASEO_HOME:home});try{
  f.link(path.join(f.pluginDir,'skills','room-line'));const before=fs.readlinkSync(f.target());
  for(const action of ['install','remove'] as const){const r=f.manager.run(action);assert.ok(r.entries.every(e=>e.status==='skipped'));assert.match(r.entries[0].message,/测试宿主/);}
  assert.equal(fs.readlinkSync(f.target()),before);assert.equal(fs.existsSync(path.dirname(f.target('codex'))),false);
  assert.equal(f.manager.run('view').content,owned);
 }finally{f.cleanup();}
});

test('0.16.0 skill environment switch disables install but still permits owned-link cleanup',()=>{
 const f=fixture({ROOM_SKILL_INSTALL:'0'});try{
  assert.ok(f.manager.run('install').entries.every(e=>e.status==='skipped'));assert.equal(fs.existsSync(f.userHome),false);
  f.link(path.join(f.pluginDir,'skills','room-line'));assert.equal(f.manager.run('remove').entries[0].status,'removed');
 }finally{f.cleanup();}
});

test('0.16.0 skill honors CODEX_HOME and isolates a filesystem failure without stopping other installs',()=>{
 const f=fixture();try{
  const codexHome=path.join(f.root,'custom-codex'),m=new RoomSkillInstaller(f.pluginDir,{userHome:f.userHome,env:{CODEX_HOME:codexHome},log:line=>f.logs.push(line)});
  fs.mkdirSync(path.join(f.userHome,'.claude'),{recursive:true});fs.writeFileSync(path.join(f.userHome,'.claude','skills'),'not a directory');
  const r=m.run('install');assert.equal(r.ok,false);assert.equal(r.entries[0].status,'failed');assert.equal(r.entries[1].status,'installed');assert.equal(r.entries[1].path,path.join(codexHome,'skills','room-line'));assert.equal(r.entries[2].status,'installed');assert.ok(f.logs.some(line=>line.includes('warning')&&line.includes('claude')));
 }finally{f.cleanup();}
});

test('0.16.0 skill rejects an unowned source and exposes a failed view without throwing',()=>{
 const f=fixture();try{
  fs.writeFileSync(path.join(f.pluginDir,'skills','room-line','SKILL.md'),'not ours');
  assert.doesNotThrow(()=>f.manager.run('install'));assert.ok(f.manager.run('read').entries.every(e=>e.status==='failed'));assert.equal(fs.existsSync(f.userHome),false);
  fs.unlinkSync(path.join(f.pluginDir,'skills','room-line','SKILL.md'));const view=f.manager.run('view');assert.equal(view.ok,false);assert.equal(view.content,null);assert.ok(view.error);
 }finally{f.cleanup();}
});

test('0.16.0 skill restores the old owned link when retarget creation fails and reports the failure',t=>{
 const f=fixture();try{
  const old=f.plugin('old'),dest=f.link(path.join(old,'skills','room-line')),before=fs.readlinkSync(dest),symlink=fs.symlinkSync;
  t.mock.method(fs,'symlinkSync',((source:fs.PathLike,target:fs.PathLike,type:fs.symlink.Type)=>{if(String(source)===path.join(f.pluginDir,'skills','room-line')&&String(target)===dest)throw Error('injected junction failure');return symlink(source,target,type);}) as typeof fs.symlinkSync);
  const r=f.manager.run('install');assert.equal(r.entries[0].status,'failed');assert.match(r.entries[0].message,/已恢复旧联接/);assert.equal(fs.readlinkSync(dest),before);
 }finally{t.mock.restoreAll();f.cleanup();}
});



for(const action of ['install','remove'] as const)test(`0.16.0 fix C02 ${action} handles a dangling owned-shaped link`,()=>{
 const f=fixture();try{
  const old=f.plugin('removed'),source=path.join(old,'skills','room-line'),dest=f.link(source);fs.rmSync(old,{recursive:true,force:true});
  const result=f.manager.run(action);assert.equal(result.entries[0].status,action==='install'?'installed':'removed');
  if(action==='install')assert.equal(fs.realpathSync(dest),fs.realpathSync(path.join(f.pluginDir,'skills','room-line')));else assert.equal(fs.existsSync(dest),false);
 }finally{f.cleanup();}
});
for(const home of ['D:/other-paseo','D:/room-0.12-test/paseo-home'])test(`0.16.0 fix C03 nondefault home skipped unless opted in: ${home}`,()=>{
 const f=fixture({PASEO_HOME:home});try{
  assert.ok(f.manager.run('install').entries.every(e=>e.status==='skipped'));assert.equal(fs.existsSync(f.userHome),false);
  const explicit=new RoomSkillInstaller(f.pluginDir,{userHome:f.userHome,env:{PASEO_HOME:home,ROOM_SKILL_INSTALL:'1'}});
  assert.ok(explicit.run('install').entries.every(e=>e.status==='installed'));
 }finally{f.cleanup();}
});
test('0.16.0 fix C03 normalized default home allows automatic installation',()=>{
 const f=fixture();try{
  const m=new RoomSkillInstaller(f.pluginDir,{userHome:f.userHome,env:{PASEO_HOME:path.join(f.userHome,'.paseo','..','.paseo')+path.sep}});
  assert.ok(m.run('install').entries.every(e=>e.status==='installed'));
 }finally{f.cleanup();}
});
test('0.16.0 fix C06 test runner disables default installer before touching user directories',t=>{
 assert.equal(process.env.ROOM_SKILL_INSTALL,'0');const touched:string[]=[];
 for(const method of ['lstatSync','mkdirSync','symlinkSync','unlinkSync'] as const)t.mock.method(fs,method,((p:any)=>{touched.push(String(p));throw Error('must not touch user roots');}) as any);
 const manager=new RoomSkillInstaller(path.resolve(import.meta.dirname,'..'));
 assert.ok(manager.run('install').entries.every(e=>e.status==='skipped'));assert.deepEqual(touched,[]);
});

for(const kind of ['library','wrong-package'] as const)test(`0.16.0 R1-01 dangling ${kind} skill stays untouched`,()=>{
 const f=fixture();try{
  const parent=path.join(f.root,'library','90_System');fs.mkdirSync(parent,{recursive:true});
  if(kind==='wrong-package')fs.writeFileSync(path.join(parent,'package.json'),'{"name":"someone-else"}');
  const dest=f.link(path.join(parent,'skills','room-line')),before=fs.readlinkSync(dest);
  for(const action of ['install','remove'] as const)assert.equal(f.manager.run(action).entries[0].status,'conflict');
  assert.equal(fs.readlinkSync(dest),before);
 }finally{f.cleanup();}
});
test('0.16.0 R1-01 rollback leaves a recognized plugin parent eligible for retargeting',()=>{
 const f=fixture();try{
  const old=f.plugin('rollback'),dest=f.link(path.join(old,'skills','room-line'));
  fs.rmSync(path.join(old,'skills'),{recursive:true,force:true});
  assert.equal(f.manager.run('install').entries[0].status,'installed');
  assert.equal(fs.realpathSync(dest),fs.realpathSync(path.join(f.pluginDir,'skills','room-line')));
 }finally{f.cleanup();}
});
for(const outcome of ['installed','current','skipped','conflict','failed','removed'] as const)test(`0.16.0 R1-03 one install summary covers every root: ${outcome}`,()=>{
 const f=fixture(outcome==='skipped'?{ROOM_SKILL_INSTALL:'0'}:{});try{
  if(outcome==='current'||outcome==='removed'){f.manager.run('install');f.logs.length=0;}
  if(outcome==='conflict')fs.mkdirSync(f.target(),{recursive:true});
  if(outcome==='failed')fs.writeFileSync(path.join(f.pluginDir,'skills','room-line','SKILL.md'),'not ours');
  const reply=f.manager.run(outcome==='removed'?'remove':'install');assert.equal(reply.entries[0].status,outcome);
  assert.equal(f.logs.length,1);
  for(const row of reply.entries){assert.ok(f.logs[0].includes(`[${row.id}]`));assert.ok(f.logs[0].includes(row.message));}
 }finally{f.cleanup();}
});
