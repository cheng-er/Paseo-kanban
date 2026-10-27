import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {URL} from 'node:url';
import {loadSource} from './helpers/mini-react.ts';
import {strictButtons,strictScreens} from './helpers/strict-host.ts';

// Run contribute() with real button validation and connection diagnosis, controlling only the
// host boundary and time. Conversation reads and plugin RPCs can fail or hang independently.
function host(width=390){
 const req=createRequire(import.meta.url),ts=req('typescript'),buttons=strictButtons(),screens=strictScreens();
 let clock=0,nextId=0,listener:(()=>void)|null=null,resizeListener:((e:any)=>void)|null=null;
 let conversationGate:Promise<void>|null=null,rpcGate:Promise<void>|null=null;
 const timers=new Map<number,{fn:()=>void;due:number;interval?:number}>();
 const state={listFail:false,rpcFail:false,poll:3000,agents:[{id:'normal',workspaceId:'w1',provider:'claude'}]};
 const stats={rpcCalls:0,listTimes:[] as number[],listActive:0,maxListActive:0,hostProbes:0,warnings:[] as string[]};
 const workspace={id:'w1',directory:'D:/workspace-one',title:'工作区一'};
 const entries=['controller','participant'].map(role=>({agentId:role,workspaceId:'w1',roomId:'r1',role,label:'任务台',controllerAgentId:'controller',controllerWorkspaceId:'w1'}));
 const noop=()=>()=>{};
 const client:any={
  paseo:{workspaces:{list:async()=>{stats.hostProbes++;return {entries:[workspace]};}},agents:{subscribe:(fn:()=>void)=>{listener=fn;return ()=>{listener=null;};}}},
  rpc:async()=>{stats.rpcCalls++;if(rpcGate)await rpcGate;if(state.rpcFail)throw Error('plugin RPC failed');return {entries,workspaces:[workspace],sidebarPollMs:state.poll};},
  addScreen:screens.addScreen,addSurface:screens.addSurface,addHeaderButton:buttons.addHeaderButton,addComposerPill:buttons.addComposerPill,
  addSlashCommand:noop,addSettingsScreen:noop,addCommandCenterItem:noop,addWorkspacePanel:noop,addTimelineRenderer:noop,addTimelineTransformer:noop,
 };
 const connection=loadSource('shared/core/backend-connection.ts',{});
 const imports:Record<string,any>={
  './client/attention-popover.tsx':{AttentionPopover:()=>null},
  './client/cache-scope.tsx':{withCacheScope:(c:any)=>c},'./shared/core/backend-connection.ts':connection,
  './client/verified-room.ts':{controllerStateFor:()=>null,connectionStateFor:()=>null,roomAttentionFor:()=>null},
  './shared/version.ts':{CONTRACT_VERSION:11},'./shared/contracts.ts':{listRpc:{}},
  './shared/core/opening-display.ts':{},'./shared/core/notification-display.ts':{},'./client/panel-target.ts':{},
  'react-native':{Text:'Text',View:'View',Dimensions:{get:()=>({width}),addEventListener:(_name:string,fn:any)=>{resizeListener=fn;return {remove:()=>{resizeListener=null;}};}}},
  '@getpaseo/plugin/client/react-native':{Icon:'Icon'},'react/jsx-runtime':{jsx:(type:any,props:any)=>({type,props}),jsxs:(type:any,props:any)=>({type,props})},zod:req('zod'),
  './client/controller-select.tsx':{listActiveAgents:async()=>{
   stats.listTimes.push(clock);stats.listActive++;stats.maxListActive=Math.max(stats.maxListActive,stats.listActive);
   try{if(conversationGate)await conversationGate;if(state.listFail)throw Error('fetch_agents timed out');return [...state.agents];}finally{stats.listActive--;}
  }},
 };
 for(const [file,name] of [['app','RoomsSurface'],['controller-panel','ControllerPanel'],['room-card','RoomCard'],['controller-create','ControllerCreate'],['controller-settings','ControllerSettings'],['opening-card','OpeningCard'],['notification-card','NotificationCard'],['controller-takeover','ControllerTakeover']])imports['./client/'+file+'.tsx']={[name]:()=>null};
 const exports:any={};
 const addTimer=(fn:()=>void,ms:number,interval?:number)=>{const id=++nextId;timers.set(id,{fn,due:clock+ms,interval});return id;};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL('../index.client.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,{
  exports,Date:class extends Date{static now(){return 1_800_000_000_000+clock;}},console:{warn:(s:string)=>stats.warnings.push(s)},
  require:(name:string)=>{assert.ok(name in imports,'Unexpected import '+name);return imports[name];},
  setTimeout:(fn:()=>void,ms:number)=>addTimer(fn,ms),clearTimeout:(id:number)=>timers.delete(id),
  setInterval:(fn:()=>void,ms:number)=>addTimer(fn,ms,ms),clearInterval:(id:number)=>timers.delete(id),
 });
 const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
 const advance=async(ms:number)=>{
  const end=clock+ms;
  for(;;){const next=[...timers].filter(([,t])=>t.due<=end).sort((a,b)=>a[1].due-b[1].due)[0];if(!next)break;
   const [id,t]=next;clock=t.due;if(t.interval)t.due+=t.interval;else timers.delete(id);t.fn();await flush();
  }clock=end;await flush();
 };
 const hold=(kind:'conversation'|'rpc')=>{let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});if(kind==='conversation')conversationGate=gate;else rpcGate=gate;return ()=>{if(kind==='conversation')conversationGate=null;else rpcGate=null;release();};};
 const roomPills=()=>buttons.live().filter(b=>b.id.startsWith('room-pill-'));
 const mobile=()=>buttons.live().find(b=>b.id==='room-new-mobile-normal');
 return {state,stats,timers,buttons,flush,advance,hold,roomPills,mobile,
  start:()=>exports.default(client) as ()=>void,
  emit:()=>listener?.(),resize:(next:number)=>{width=next;resizeListener?.({window:{width}});},
  takenOver:()=>{const element=(screens.screens.get('room-takeover')!.Component as any)({});assert.equal(typeof element.props.onTakenOver,'function');element.props.onTakenOver();},
 };
}

test('WP6-R1 X1 conversation failures retain both existing room pills and the last successful compact menu',async()=>{
 for(const width of [390,1440]){
  const h=host(width),dispose=h.start();try{
   await h.flush();const previous=h.mobile();assert.equal(h.roomPills().length,2);
   h.state.listFail=true;await h.advance(120_000);
   assert.deepEqual(h.roomPills().map(b=>b.button.label),['任务台','任务台']);
   assert.equal(h.mobile(),previous,'failed conversation reads keep the last successful list');
   assert.equal(h.stats.hostProbes,0,'conversation errors never trigger backend connection diagnosis');
   if(width<720){assert.equal(h.stats.listTimes.length,3);assert.equal(h.stats.warnings.length,1);}
  }finally{dispose();}
 }
});

test('WP6-R1 X2 conversation reads failing from startup do not hide controller or participant pills',async()=>{
 for(const width of [390,1440]){
  const h=host(width);h.state.listFail=true;const dispose=h.start();try{
   await h.flush();assert.equal(h.roomPills().length,2,'both old entries appear despite fetch_agents failure');
   await h.advance(120_000);assert.deepEqual(h.roomPills().map(b=>b.button.label),['任务台','任务台']);
   assert.equal(h.stats.hostProbes,0);
  }finally{dispose();}
 }
});

test('WP6-R1 independent reads do not wait for a slow conversation list or a slow plugin RPC',async()=>{
 for(const kind of ['conversation','rpc'] as const){
  const h=host(),release=h.hold(kind),dispose=h.start();try{
   await h.flush();assert.equal(h.stats.listTimes.length,1,'conversation reading starts independently');
   if(kind==='conversation'){assert.equal(h.roomPills().length,2);await h.advance(9000);assert.equal(h.stats.rpcCalls,4);}
   else{assert.equal(h.stats.listActive,0,'conversation read completes while plugin list is still pending');}
   release();await h.flush();assert.ok(h.mobile());
  }finally{release();dispose();}
 }
});

test('WP6-R1 conversation polling is once per minute despite 3 second plugin polling and event wakes',async()=>{
 const h=host(),dispose=h.start();try{
  await h.flush();await h.advance(59_000);
  assert.equal(h.stats.rpcCalls,20);assert.deepEqual(h.stats.listTimes,[0]);
  h.emit();await h.advance(400);h.emit();await h.advance(400);
  assert.equal(h.stats.rpcCalls,22);assert.deepEqual(h.stats.listTimes,[0]);
  await h.advance(200);assert.deepEqual(h.stats.listTimes,[0,60_000]);
  await h.advance(60_000);assert.deepEqual(h.stats.listTimes,[0,60_000,120_000]);
 }finally{dispose();}assert.equal(h.timers.size,0);
});

test('WP6-R1 entering compact forces one read; wide layout stops conversation polling',async()=>{
 const h=host(1440),dispose=h.start();try{
  await h.flush();await h.advance(10_000);assert.deepEqual(h.stats.listTimes,[]);
  h.resize(390);await h.flush();assert.deepEqual(h.stats.listTimes,[10_000]);assert.ok(h.mobile());
  h.resize(719);await h.flush();assert.equal(h.stats.listTimes.length,1,'compact-to-compact is not an extra read');
  await h.advance(1000);h.resize(720);assert.equal(h.mobile(),undefined);
  h.resize(390);await h.flush();assert.deepEqual(h.stats.listTimes,[10_000,11_000],'wide-to-compact bypasses throttle');
  h.resize(1440);await h.advance(120_000);assert.equal(h.stats.listTimes.length,2);
 }finally{dispose();}assert.equal(h.timers.size,0);
});

test('WP6-R1 forced takeover refresh coalesces during an in-flight conversation read and disposal cancels it',async()=>{
 const h=host(),release=h.hold('conversation'),dispose=h.start();try{
  await h.flush();h.takenOver();h.takenOver();await h.advance(400);
  assert.equal(h.stats.listTimes.length,1);assert.equal(h.stats.rpcCalls,2,'takeover wakes plugin list independently');
  release();await h.flush();assert.equal(h.stats.listTimes.length,2,'one fresh read follows the old in-flight snapshot');
  assert.equal(h.stats.maxListActive,1);await h.advance(59_999);assert.equal(h.stats.listTimes.length,2);
 }finally{release();dispose();}assert.equal(h.timers.size,0);
 const pending=host(),finish=pending.hold('conversation'),stop=pending.start();await pending.flush();pending.takenOver();stop();finish();await pending.flush();
 assert.equal(pending.stats.listTimes.length,1);assert.equal(pending.timers.size,0);assert.equal(pending.buttons.live().length,0);
});

test('WP6-R1 plugin RPC failures still diagnose the existing backend independently',async()=>{
 const h=host(),dispose=h.start();try{
  await h.flush();h.state.rpcFail=true;await h.advance(6000);
  assert.deepEqual(h.roomPills().map(b=>b.button.label),['后台没响应','后台没响应']);assert.equal(h.stats.hostProbes,1);
  assert.ok(h.mobile(),'successful conversation snapshot survives plugin failure');
 }finally{dispose();}
});
