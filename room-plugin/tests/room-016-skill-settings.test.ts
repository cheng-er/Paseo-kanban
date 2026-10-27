import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import * as contracts from '../shared/contracts.ts';
import * as version from '../shared/version.ts';
import {RoomSkillInstaller} from '../server/skill-install.ts';
import {miniReact,loadSource} from './helpers/mini-react.ts';

const pluginDir=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
function temp(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'room-skill-ui-'));return {root,cleanup(){assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('room-skill-ui-'));fs.rmSync(root,{recursive:true,force:true});}};}
function loadServer(imports:Record<string,unknown>){
 const ts=createRequire(import.meta.url)('typescript'),exports:any={};
 const source=fs.readFileSync(path.join(pluginDir,'index.server.ts'),'utf8');
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,console,process:{pid:process.pid},setInterval,clearInterval,require:(id:string)=>{const key=id.startsWith('./')?id.slice(2):id;if(!(key in imports))throw Error('Unprovided server boundary '+id);return imports[key];}});
 return exports;
}
function harness(call:(input:{action:string})=>Promise<unknown>){
 const mr=miniReact(),mod=loadSource('client/controller-settings.tsx',{
  react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{Text:'Text',View:'View'},'@getpaseo/plugin/client/react-native':{ScrollView:'ScrollView'},'@getpaseo/plugin/client':{},'@tanstack/react-query':{},
 },{'shared/contracts.ts':contracts,'shared/controller-settings.ts':{},'client/rpc.ts':{useRpc:()=>call},'client/session-preferences.tsx':{},'client/ui.tsx':{Button:'Button',usePalette:()=>({body:{},strong:{},small:{},t:{danger:'red'}})}});
 mr.render(mr.jsxRuntime.jsx(mod.RoomLineSkillSettings,{}));
 return {...mr,flush:async()=>{await new Promise(resolve=>setImmediate(resolve));mr.render();},button:(label:string)=>mr.nodes().find(n=>n.type==='Button'&&n.props.label===label)!};
}

test('0.16.0 skill settings buttons install, show the full skill, and remove only owned links',async()=>{
 const f=temp(),manager=new RoomSkillInstaller(pluginDir,{userHome:f.root,env:{},log:()=>{}}),calls:string[]=[];
 try{
  const h=harness(async input=>{calls.push(input.action);return manager.run(input.action as contracts.RoomSkillAction);});await h.flush();
  assert.deepEqual(calls,['read']);assert.match(h.text(),/Claude Code.*尚未安装/);
  h.button('重新安装').props.onPress();h.button('重新安装').props.onPress();h.render();assert.equal(h.button('查看技能').props.disabled,true);await h.flush();
  assert.deepEqual(calls,['read','install']);assert.equal(h.nodes().filter(n=>n.type==='Text'&&h.text(n).includes('已安装')).length,3);
  h.button('查看技能').props.onPress();await h.flush();const content=fs.readFileSync(path.join(pluginDir,'skills','room-line','SKILL.md'),'utf8');assert.ok(h.text().includes(content));assert.ok(h.nodes().some(n=>n.type==='Text'&&n.props.selectable&&n.props.children===content));
  h.button('移除技能').props.onPress();await h.flush();assert.ok(manager.run('read').entries.every(e=>e.status==='removed'));assert.equal(fs.readFileSync(path.join(pluginDir,'skills','room-line','SKILL.md'),'utf8'),content);
  assert.deepEqual(calls,['read','install','view','remove']);
 }finally{f.cleanup();}
});

test('0.16.0 skill settings reports RPC failures, unlocks buttons, and renders skipped/conflicting paths',async()=>{
 let fail=true;
 const state:contracts.RoomSkillState={ok:true,content:null,error:null,entries:[{id:'claude',label:'Claude',path:'isolated/claude',status:'conflict',message:'同名技能已存在，未安装'},{id:'agents',label:'Devin',path:'isolated/agents',status:'skipped',message:'测试宿主：跳过技能安装与移除'}]};
 const h=harness(async()=>{if(fail)throw Error('RPC disconnected');return state;});await h.flush();assert.match(h.text(),/RPC disconnected/);assert.equal(h.button('重新安装').props.disabled,false);
 fail=false;h.button('重新安装').props.onPress();await h.flush();assert.match(h.text(),/同名技能已存在/);assert.match(h.text(),/测试宿主/);assert.match(h.text(),/isolated\/agents/);assert.ok(!h.text().includes('RPC disconnected'));
 state.ok=false;state.entries[0]={...state.entries[0],status:'failed',message:'EACCES simulated'};h.button('移除技能').props.onPress();await h.flush();assert.match(h.text(),/EACCES simulated/);assert.match(h.text(),/部分目录操作失败/);
});

test('0.16.0 skill RPC only accepts known operations and typed states; no client path is used',()=>{
 assert.throws(()=>contracts.roomSkillRpc.input.parse({action:'delete-all'}));
 assert.deepEqual(contracts.roomSkillRpc.input.parse({action:'remove',path:'C:/someone-else'}),{action:'remove'});
 assert.throws(()=>contracts.roomSkillRpc.output.parse({ok:true,entries:[{id:'x',label:'x',path:'x',status:'pretend',message:'x'}],content:null,error:null}));
});

test('0.16.0 skill startup continues after a failed install; registered RPCs use the same in-memory manager',async()=>{
 const f=temp(),handlers=new Map<string,(input:any)=>any>();let started=false,cleanup:(()=>Promise<void>)|undefined;
 try{
  fs.mkdirSync(path.join(f.root,'.claude'));fs.writeFileSync(path.join(f.root,'.claude','skills'),'blocked by ordinary file');
  class Skills extends RoomSkillInstaller{constructor(dir:string){super(dir,{userHome:f.root,env:{},log:()=>{}});}}
  class Connection{url='isolated';status='connected';onStatus(){}async start(){}async close(){}}
  class Service{store={rooms:new Map(),close(){}};start(){started=true;}async stop(){}}
  class Controller{recordsLoaded(){}reportError(error:unknown){throw error;}}
  class Engine{async start(){}async stop(){}}
  const noop=class{};
  const mod=loadServer({'node:crypto':{randomUUID:()=> 'isolated-worker'},
   'shared/version.ts':version,'shared/contracts.ts':contracts,'shared/controller-settings.ts':{controllerSettings:{}},'shared/core/state.ts':{},'server/view-revision.ts':{},'server/session-preferences.ts':{},'server/heartbeat-metrics.ts':{startEventLoopProbe:()=>({stop(){}})},
   'server/adapter/connection.ts':{WorkerConnection:Connection,paseoHome:()=>f.root},'server/adapter/paseo.ts':{PaseoAdapter:noop,InjectingAdapter:noop},'server/config.ts':{loadCatalog:()=>({pluginDir,templateErrors:{}})},'server/engine.ts':{RoomService:Service},'server/rpc.ts':{RoomRpc:noop},'server/controller.ts':{ControllerService:Controller,SettingsSnapshot:class{}},'server/controller-engine.ts':{ControllerEngine:Engine},'server/controller-rpc.ts':{ControllerRpc:noop},'server/line-command.ts':{ensureLineCommand:()=> 'isolated-command'},'server/skill-install.ts':{RoomSkillInstaller:Skills},'server/timeline-outbox.ts':{TimelineOutbox:class{async flush(){}}},
  });
  cleanup=mod.default({registerSettings(){},handle(contract:{name:string},handler:(input:any)=>any){handlers.set(contract.name,handler);},on(){return ()=>{};}});
  assert.equal(started,true);const call=handlers.get('room.skill')!;assert.ok(call);
  const read=contracts.roomSkillRpc.output.parse(call({action:'read',contractVersion:version.CONTRACT_VERSION}));assert.equal(read.ok,false);assert.equal(read.entries[0].status,'failed');assert.ok(read.entries.slice(1).every(row=>row.status==='installed'));
  const removed=call({action:'remove',contractVersion:version.CONTRACT_VERSION});assert.equal(removed.entries[1].status,'removed');assert.equal(call({action:'read',contractVersion:version.CONTRACT_VERSION}).entries[1].status,'removed');
  assert.throws(()=>call({action:'install',contractVersion:-1}),/契约不兼容/);
 }finally{await cleanup?.();f.cleanup();}
});
