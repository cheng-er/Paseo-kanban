import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {miniReact,loadSource} from './helpers/mini-react.ts';
import {flushHooks} from './helpers/hook-runtime.ts';
import {strictButtons,strictScreens} from './helpers/strict-host.ts';

const theme={colors:new Proxy({},{get:(_t,k)=>k==='foreground'?'#111111':'#ffffff'})};
const workspace={id:'w1',directory:'D:/workspace-one',title:'工作区一'};
const agent=(id:string,extra:any={})=>({id,workspaceId:'w1',title:'对话 '+id,provider:'claude',currentModeId:'default',updatedAt:'2026-10-21T10:00:00Z',lastActivityAt:'2026-10-21T10:00:00Z',archivedAt:null,...extra});
const entry=(id:string,role:string)=>({agentId:id,workspaceId:'w1',roomId:'r1',role,controllerAgentId:'controller',controllerWorkspaceId:'w1'});

test('WP8 pill uses a popover only for controller attention and preserves it during polling',async()=>{
 const h=host({entries:[{...entry('controller','controller'),attentionCount:2,popoverCount:2},{...entry('worker','participant'),attentionCount:2,popoverCount:2}]});
 try{await flushHooks();const pill=h.buttons.live().find(b=>b.agentId==='controller')!;
  assert.equal(pill.button.behavior.kind,'popover');assert.equal(h.buttons.live().find(b=>b.agentId==='worker')!.button.behavior.kind,'action');
  const behavior= pill.button.behavior; pill.open=true;await new Promise(r=>setTimeout(r,1100));
  assert.equal(pill.open,true);assert.equal(pill.button.behavior.Content,behavior.Content);
  h.state.entries[0].attentionCount=0;h.state.entries[0].popoverCount=0;await new Promise(r=>setTimeout(r,1100));assert.equal(pill.button.behavior.kind,'action');
 }finally{h.dispose();}
});

function host({agents=[agent('a1')],entries=[] as any[],workspaces=[workspace],native=true,pages=1,listError=false,width=1440}={}){
 const mr=miniReact(),buttons=strictButtons(),screens=strictScreens(),commands=new Map<string,any>(),specs:any[]=[],panels:any[]=[],opens:any[]=[],calls:any[]=[];
 const stub=()=>null,noop=()=>()=>{};let route:any=null,slash:any;
 const options:any={data:{workspaces:workspaces.map(w=>({id:w.id,cwd:w.directory,title:w.title})),capabilities:{providers:{claude:{label:'Claude'}}},rulesDefaults:{tiers:[],policies:{}}},isFetchedAfterMount:true};
 const state:any={entries,createResult:{ok:false,error:'test captured'},view:null,onCreate:()=>{},rpcCalls:0};
 const client:any={
  paseo:{workspaces:{list:async()=>({entries:workspaces}),ref:(id:string)=>({directory:workspaces.find(w=>w.id===id)?.directory,refresh:async()=>workspaces.find(w=>w.id===id)??null})},agents:{subscribe:noop,ref:(id:string)=>({refresh:async()=>{const a=agents.find(a=>a.id===id);return a?{agent:a}:null;}}),list:async(input:any)=>{calls.push(input);if(listError)throw Error('读取对话失败');const offset=input.page?.cursor?Number(input.page.cursor):0,size=pages>1?1:agents.length;return {entries:agents.slice(offset,offset+size).map(a=>({agent:a})),pageInfo:{hasMore:offset+size<agents.length,nextCursor:offset+size<agents.length?String(offset+size):null}};}}},
  rpc:async()=>{state.rpcCalls++;return {entries:state.entries,workspaces};},openSurface:(id:string)=>{route={id,instance:opens.length};opens.push(route);},openPanel:(id:string,p:any)=>panels.push({id,...p}),
  addScreen:screens.addScreen,addSurface:screens.addSurface,addHeaderButton:buttons.addHeaderButton,addComposerPill:buttons.addComposerPill,
  addSlashCommand:(c:any)=>{slash=c;return noop();},addCommandCenterItem:(c:any)=>{commands.set(c.id,c);return noop();},
  addSettingsScreen:noop,addWorkspacePanel:noop,addTimelineRenderer:noop,addTimelineTransformer:noop,
 };
 if(native)client.openScreen=(input:any)=>{route={id:input.screenId,params:input.params??{},instance:opens.length};opens.push(route);};
 const dimensionListeners=new Set<(value:any)=>void>();
 const bare:any={react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{Text:'Text',View:'View',Pressable:'Pressable',Dimensions:{get:()=>({width}),addEventListener:(_name:string,fn:any)=>{dimensionListeners.add(fn);return {remove:()=>dimensionListeners.delete(fn)};}},useWindowDimensions:()=>({height:1000,width})},'@getpaseo/plugin/client/react-native':{Icon:'Icon',ScrollView:'ScrollView'},'@getpaseo/plugin/client':{useSettings:()=>({status:'loading'})},'@tanstack/react-query':{useQuery:()=>({data:[{id:'claude/haiku',provider:'claude',model:'haiku',title:'Haiku',thinking:null}]})},zod:createRequire(import.meta.url)('zod')};
 const overrides:any={
  'shared/contracts.ts':{listRpc:{},getRpc:{},modelsRpc:{}},'shared/controller-settings.ts':{controllerSettings:{}},
  'client/cache-scope.tsx':{withCacheScope:(c:any)=>c},'client/verified-room.ts':{controllerStateFor:()=>null,connectionStateFor:()=>null,roomAttentionFor:()=>null},
  'client/ui.tsx':{PaletteProvider:'PaletteProvider',PopoverHost:'PopoverHost',Sheet:'Sheet',Button:'Button',Check:'Check',Field:'Field',MenuButton:'MenuButton',BusinessGate:'BusinessGate',usePalette:()=>({t:{},body:{},strong:{},small:{},title:{},row:{}})},
  'client/controller-api.ts':{useControllerOptions:()=>options,useControllerCreate:()=>async(spec:any)=>{specs.push(spec);state.onCreate();return state.createResult;}},
  'client/rpc.ts':{useRpc:()=>async()=>({view:state.view})},'client/api.ts':{useCatalog:()=>({data:{capabilities:{providers:{claude:{label:'Claude'}}}},isFetchedAfterMount:true})},
  'client/cfg-sheet.tsx':{SessionConfigSheet:stub,modeNameOf:()=>''},
 };
 for(const [file,name] of [['app','RoomsSurface'],['controller-panel','ControllerPanel'],['room-card','RoomCard'],['opening-card','OpeningCard'],['notification-card','NotificationCard'],['controller-settings','ControllerSettings']])overrides['client/'+file+'.tsx']={[name]:stub};
 const mod=loadSource('index.client.tsx',bare,overrides),dispose=mod.default(client);
 const props={theme,host:{id:'h1',label:'test'},layout:{compact:width<720,platform:'web'},navigation:{openAgent:(input:any)=>opens.push({agent:input.agentId}),openWorkspace:noop}};
 const render=()=>{assert.ok(route,'a screen was opened');const screen=screens.screens.get(route.id);assert.ok(screen,route.id);mr.render({type:'View',props:{children:[{type:screen.Component,props:{...props,...('params'in route?{params:route.params}:{})},key:JSON.stringify(route)}]}});};
 const settle=async()=>{render();await flushHooks();render();await flushHooks();};
 const items=()=>{const b=buttons.live().find(b=>b.placement==='header')!.button;assert.equal(b.behavior.kind,'menu','header uses the host menu');return b.behavior.items;};
 const first=async()=>{await flushHooks();items()[0].behavior.onPress();await settle();};
 const second=async()=>{await flushHooks();items()[1].behavior.onPress();await settle();};
 const node=(tid:string)=>mr.nodes().find(n=>n.props?.testID===tid);
 const formSubmit=async()=>{node('controller-model-claude-haiku')!.props.onPress();mr.render();await flushHooks();mr.render();await node('controller-create')!.props.onPress();await flushHooks();};
 const renderIcon=(entry:any,current:any)=>{if(typeof entry.button.icon==='function')entry.button.icon({...props,context:'agent',agentId:current.id,workspaceId:current.workspaceId,size:16,color:'#111111'});};
 const mobile=(id?:string)=>{const entry=buttons.live().find(b=>b.placement==='composer'&&b.id.startsWith('room-new-mobile-')&&(!id||b.agentId===id));assert.ok(entry,'compact ordinary conversation gets the task desk menu');assert.equal(entry.button.behavior.kind,'menu');renderIcon(entry,agents.find(a=>a.id===entry.agentId));return entry;};
 const resize=async(next:number)=>{width=next;props.layout.compact=width<720;for(const fn of dimensionListeners)fn({window:{width}});await new Promise(r=>setTimeout(r,650));};
 return {client,mr,buttons,screens,commands,specs,panels,opens,calls,dispose,items,first,second,render,settle,node,formSubmit,route:()=>route,restoreRoute:(saved:any)=>{route=saved;},slash:()=>slash,options,mobile,renderIcon,resize,dimensionListeners,state};
}

test('takeover menu uses the conversation currently rendered by a reused mobile button, including its workspace',async()=>{
 const current=agent('current',{workspaceId:'w2',title:'当前入口对话',currentModeId:'bypassPermissions'}),h=host({width:390,agents:[agent('old'),current],workspaces:[workspace,{id:'w2',directory:'D:/workspace-two',title:'工作区二'}]});
 try{
  await flushHooks();const reused=h.mobile('old');h.renderIcon(reused,current);
  await reused.button.behavior.items[0].behavior.onPress();await h.settle();
  assert.equal(h.mr.nodes().find(n=>n.type==='Field')!.props.value,'当前入口对话');
  await h.node('controller-takeover-confirm')!.props.onPress();await flushHooks();
  assert.equal(h.specs[0].controller.agentId,current.id);assert.equal(h.specs[0].workspaceId,'w2');
  h.render();h.mr.nodes().find(n=>n.type==='Button'&&n.props.label==='先不')!.props.onPress();
  assert.deepEqual(h.opens.at(-1),{agent:current.id});
  await reused.button.behavior.items[1].behavior.onPress();await h.settle();
  assert.equal(h.node('controller-folder')!.props.value,'D:/workspace-two');
 }finally{h.dispose();}
});

test('restoring a takeover route keeps its own conversation after another takeover was opened',async()=>{
 const h=host({width:390,agents:[agent('first',{currentModeId:'bypassPermissions'}),agent('second',{currentModeId:'bypassPermissions'})]});
 try{
  await flushHooks();await h.mobile('first').button.behavior.items[0].behavior.onPress();await h.settle();const saved=h.route();
  await h.mobile('second').button.behavior.items[0].behavior.onPress();await h.settle();
  h.restoreRoute(saved);await h.settle();
  assert.equal(h.mr.nodes().find(n=>n.type==='Field')!.props.value,'对话first');
  await h.node('controller-takeover-confirm')!.props.onPress();await flushHooks();assert.equal(h.specs[0].controller.agentId,'first');
  h.render();h.node('controller-takeover-modal')!.props.onClose();assert.deepEqual(h.opens.at(-1),{agent:'first'});
 }finally{h.dispose();}
});

test('takeover never navigates to a different conversation returned by creation recovery',async()=>{
 const h=host({width:390,agents:[agent('chosen',{currentModeId:'bypassPermissions'})]});
 try{
  await flushHooks();await h.mobile().button.behavior.items[0].behavior.onPress();await h.settle();
  h.state.createResult={ok:true,roomId:'unrelated'};h.state.view={controller:{agentId:'other',workspaceId:'w2'}};
  await h.node('controller-takeover-confirm')!.props.onPress();await flushHooks();h.render();
  assert.equal(h.opens.some(o=>o.agent),false);assert.equal(h.panels.length,0);assert.match(h.mr.text(),/绑定.*不一致/);
 }finally{h.dispose();}
});

test('changing conversation during mobile target refresh does not open a stale takeover',async()=>{
 const first=agent('first'),second=agent('second'),h=host({width:390,agents:[first,second]});
 try{
  await flushHooks();const button=h.mobile('first');let release!:(value:any)=>void;
  h.client.paseo.agents.ref=()=>({refresh:()=>new Promise(resolve=>{release=resolve;})});
  const opening=button.button.behavior.items[0].behavior.onPress();h.renderIcon(button,second);release({agent:first});
  await assert.rejects(opening,/对话状态已变化/);assert.equal(h.route(),null);
 }finally{h.dispose();}
});

for(const params of [{},{agentId:'first'},{agentId:'first',workspaceId:'wrong'}])test(`takeover route with invalid target ${JSON.stringify(params)} cannot reuse a previous selection`,async()=>{
 const h=host({width:390,native:false,agents:[agent('first')]});
 try{
  await flushHooks();await h.mobile().button.behavior.items[0].behavior.onPress();await h.settle();
  assert.ok(h.node('controller-takeover-modal'),'legacy host still opens the selected conversation');
  h.restoreRoute({id:'room-takeover',params,instance:100});await h.settle();
  assert.equal(h.node('controller-takeover-confirm'),undefined);assert.equal(h.opens.some(o=>o.agent),false);
  if(params.workspaceId)assert.match(h.mr.text(),/入口对话已变化/);else assert.ok(h.node('controller-takeover-hint'));
 }finally{h.dispose();}
});

test('a takeover route reports read failures and retries the same target',async()=>{
 const h=host({width:390,agents:[agent('first')]});
 try{
  await flushHooks();await h.mobile().button.behavior.items[0].behavior.onPress();
  const ref=h.client.paseo.agents.ref;h.client.paseo.agents.ref=()=>({refresh:async()=>{throw Error('对话读取失败');}});
  await h.settle();assert.match(h.mr.text(),/对话读取失败/);assert.equal(h.node('controller-takeover-confirm'),undefined);
  h.client.paseo.agents.ref=ref;h.mr.nodes().find(n=>n.type==='Button'&&n.props.label==='重试')!.props.onPress();await h.settle();
  assert.equal(h.node('controller-takeover-target')!.props.children,'对话 first');
 }finally{h.dispose();}
});

for(const failure of ['response','query'])test(`WP6-R1 prefill survives initial ${failure} error and binds after a successful retry`,async()=>{
 const h=host();try{
  const success=h.options.data;
  h.options.data=failure==='response'?{...success,workspaces:[],error:'选项读取失败'}:success;
  h.options.error=failure==='query'?Error('选项请求失败'):null;
  await h.second();assert.equal(h.node('controller-folder')!.props.value,'');assert.ok(h.node('controller-create-error'));
  h.options.data=success;h.options.error=null;await h.settle();
  assert.equal(h.node('controller-folder')!.props.value,workspace.directory);
  assert.match(h.mr.text(),/工作区：工作区一/);
  await h.formSubmit();assert.equal(h.specs[0].workspaceId,'w1');
 }finally{h.dispose();}
});

test('WP6-R1 verified takeover immediately replaces the compact menu and forces a conversation read',async()=>{
 const h=host({width:390,agents:[agent('normal',{currentModeId:'bypassPermissions'})]});try{
  await flushHooks();await h.mobile().button.behavior.items[0].behavior.onPress();await h.settle();
  h.state.createResult={ok:true,roomId:'r1'};h.state.view={controller:{agentId:'normal',workspaceId:'w1'}};
  h.state.onCreate=()=>{h.state.entries=[entry('normal','controller')];};
  await h.node('controller-takeover-confirm')!.props.onPress();await flushHooks();await new Promise(r=>setTimeout(r,500));
  assert.equal(h.buttons.live().some(b=>b.id==='room-new-mobile-normal'),false,'takeover replaces the stale added menu');
  assert.ok(h.buttons.live().find(b=>b.id==='room-pill-normal'),'normal controller pill is refreshed');
  assert.equal(h.calls.length,2,'successful takeover bypasses the 60 second conversation throttle');
 }finally{h.dispose();}
});

test('WP6-R2 menu has the exact two workspace actions and keeps header presentation',async()=>{
 const h=host();try{await flushHooks();const b=h.buttons.live().find(b=>b.placement==='header')!.button;assert.equal(b.title,'新建任务台');assert.equal(b.label,'任务台 +');assert.deepEqual(Array.from(h.items(),(i:any)=>i.title),['使用已有对话','新建对话']);}finally{h.dispose();}
});

test('WP6-R2 header refresh preserves an open workspace menu',async()=>{
 const h=host();try{await flushHooks();h.items();const header=h.buttons.live().find(b=>b.placement==='header')!;header.open=true;await new Promise(r=>setTimeout(r,1100));assert.equal(header.open,true,'the host closes menus when behavior is replaced');}finally{h.dispose();}
});

test('WP6-R2 unique ordinary conversation enters the same takeover page with its exact input',async()=>{
 const a=agent('unique',{title:'唯一普通对话',currentModeId:'plan'}),h=host({agents:[a]});try{await h.first();assert.equal(h.route().id,'room-takeover');h.render();assert.equal(h.node('controller-takeover-modal')!.props.title,'用这个对话新建任务台？');h.mr.nodes().find(n=>n.type==='Check')!.props.onPress();h.mr.render();await h.node('controller-takeover-confirm')!.props.onPress();await flushHooks();assert.equal(h.specs[0].controller.agentId,a.id);assert.equal(h.specs[0].controller.switchBypass,true);assert.equal(h.specs[0].workspaceId,'w1');assert.equal(h.specs[0].projectDir,workspace.directory);}finally{h.dispose();}
});

test('WP6-R2 multiple conversations sort by recent activity and selecting one confirms that conversation',async()=>{
 const h=host({agents:[agent('old'),agent('new',{updatedAt:'2026-10-21T12:00:00Z'}),agent('archived',{archivedAt:'2026-10-21T13:00:00Z'}),agent('other',{workspaceId:'w2'})]});try{await h.first();assert.equal(h.route().id,'room-select');assert.match(h.mr.text(),/选择用于任务台的对话/);const rows=h.mr.nodes().filter(n=>n.props?.testID?.startsWith('controller-select-row-'));assert.deepEqual(rows.map(n=>n.props.testID),['controller-select-row-new','controller-select-row-old']);assert.match(h.mr.text(),/Claude/);assert.match(h.mr.text(),/最近活动/);rows[1].props.onPress();await h.settle();assert.equal(h.mr.nodes().find(n=>n.type==='Field')!.props.value,'对话old');assert.doesNotMatch(h.mr.text(),/当前对话/);}finally{h.dispose();}
});

test('WP6-R2 a controller row says 已建任务台 and opens the same room panel as the pill',async()=>{
 const h=host({agents:[agent('controller')],entries:[entry('controller','controller')]});try{await h.first();assert.equal(h.route().id,'room-select');assert.match(h.mr.text(),/已建任务台/);assert.match(h.mr.text(),/打开任务台/);h.node('controller-select-row-controller')!.props.onPress();assert.deepEqual(h.panels,[{id:'room-agent',agentId:'controller',workspaceId:'w1',location:'explorer'}]);}finally{h.dispose();}
});

for(const [name,extra,entries,reason] of [
 ['participant',{},[entry('blocked','participant')],'任务线不能作为主持人'],
 ['unsupported',{provider:'gemini'},[],'只支持 Claude、Codex、Devin'],
] as const)test(`WP6-R2 unique ${name} stays in the picker with a disabled reason`,async()=>{
 const h=host({agents:[agent('blocked',extra)],entries:[...entries]});try{await h.first();assert.equal(h.route().id,'room-select');const row=h.node('controller-select-row-blocked')!;assert.equal(row.props.disabled,true);assert.match(h.mr.text(),new RegExp(reason));assert.equal(row.props.onPress,undefined);}finally{h.dispose();}
});

test('WP6-R2 empty workspace shows the exact hint and a prefilled new-controller action',async()=>{
 const h=host({agents:[]});try{await h.first();assert.match(h.mr.text(),/本工作区还没有对话/);const b=h.mr.nodes().find(n=>n.type==='Button'&&n.props.label==='新建对话')!;assert.ok(b);b.props.onPress();await h.settle();assert.equal(h.node('controller-folder')!.props.value,workspace.directory);await h.formSubmit();assert.equal(h.specs[0].workspaceId,'w1');}finally{h.dispose();}
});

for(const native of [true,false])test(`WP6-R2 create prefill and blank command are isolated on ${native?'openScreen':'legacy openSurface'} hosts`,async()=>{
 const h=host({native});try{await h.second();assert.equal(h.node('controller-folder')!.props.value,workspace.directory);await h.formSubmit();assert.equal(h.specs[0].workspaceId,'w1');assert.equal(h.specs[0].projectDir,workspace.directory);h.commands.get('new-room').onSelect(h.client);await h.settle();assert.equal(h.node('controller-folder')!.props.value,'');assert.equal(h.node('controller-workspace'),undefined);if(native)assert.deepEqual({...h.route().params},{});}finally{h.dispose();}
});

test('WP6-R2 editing the prefilled directory clears workspace binding before submission',async()=>{
 const h=host();try{await h.second();h.node('controller-folder')!.props.onChangeText('D:/another-project');h.mr.render();await h.formSubmit();assert.equal(h.specs[0].projectDir,'D:/another-project');assert.equal(h.specs[0].workspaceId,undefined);}finally{h.dispose();}
});

test('WP6-R2 missing prefill workspace leaves the form blank without an error',async()=>{
 const h=host();try{await flushHooks();h.items()[1].behavior.onPress();h.options.data.workspaces=[];await h.settle();assert.equal(h.node('controller-folder')!.props.value,'');assert.equal(h.node('controller-create-error'),undefined);}finally{h.dispose();}
});

test('WP6-R2 pagination counts every active conversation before deciding whether to auto-select',async()=>{
 const h=host({agents:[agent('first'),agent('second')],pages:2});try{await h.first();assert.equal(h.route().id,'room-select');assert.equal(h.calls.length,2);assert.equal(h.calls[0].filter.includeArchived,false);assert.ok(h.node('controller-select-row-first'));assert.ok(h.node('controller-select-row-second'));}finally{h.dispose();}
});

test('WP6-R2 failed conversation loading is visible and never mistaken for an empty workspace',async()=>{
 const h=host({listError:true});try{await h.first();assert.match(h.mr.text(),/读取对话失败/);assert.doesNotMatch(h.mr.text(),/本工作区还没有对话/);assert.ok(h.mr.nodes().find(n=>n.type==='Button'&&n.props.label==='重试'));}finally{h.dispose();}
});

test('WP6-mobile ordinary compact conversation gets an exact two-item menu targeting that conversation',async()=>{
 const a=agent('mobile',{title:'手机普通对话',currentModeId:'bypassPermissions'}),h=host({agents:[a],width:390});try{await flushHooks();const mobile=h.mobile();assert.equal(mobile.agentId,a.id);assert.deepEqual(Array.from(mobile.button.behavior.items,(i:any)=>i.title),['使用当前对话','新建对话']);await mobile.button.behavior.items[0].behavior.onPress();await h.settle();await h.node('controller-takeover-confirm')!.props.onPress();await flushHooks();assert.equal(h.specs[0].controller.agentId,a.id);assert.equal(h.specs[0].workspaceId,'w1');}finally{h.dispose();}
});

test('WP6-mobile resize only shows the added pill below the host compact breakpoint and removes its subscription',async()=>{
 const h=host({width:390});try{await flushHooks();h.mobile();await h.resize(720);assert.equal(h.buttons.live().some(b=>b.id.startsWith('room-new-mobile-')),false);await h.resize(1440);assert.equal(h.buttons.live().some(b=>b.id.startsWith('room-new-mobile-')),false);await h.resize(719);h.mobile();}finally{h.dispose();}assert.equal(h.dimensionListeners.size,0);
});

test('WP6-mobile compact controllers and participants keep their existing pills without an added menu',async()=>{
 const h=host({width:390,agents:[agent('normal'),agent('controller'),agent('participant')],entries:[entry('controller','controller'),entry('participant','participant')]});try{await flushHooks();h.mobile();assert.deepEqual(h.buttons.live().filter(b=>b.id.startsWith('room-new-mobile-')).map(b=>b.agentId),['normal']);assert.equal(h.buttons.live().filter(b=>b.placement==='composer'&&!b.id.startsWith('room-new-mobile-')).length,2);}finally{h.dispose();}
});

test('WP6-mobile unsupported provider disables only takeover while new-controller stays prefilled',async()=>{
 const h=host({width:390,agents:[agent('unsupported',{provider:'gemini'})]});try{await flushHooks();const items=h.mobile().button.behavior.items;assert.equal(items[0].title,'使用当前对话（只支持 Claude、Codex、Devin）');assert.equal(items[0].disabled,true);assert.notEqual(items[1].disabled,true);await items[1].behavior.onPress();await h.settle();assert.equal(h.node('controller-folder')!.props.value,workspace.directory);await h.formSubmit();assert.equal(h.specs[0].workspaceId,'w1');}finally{h.dispose();}
});

test('mobile creation uses the form as its only scrolling body',async()=>{
 const h=host({width:390});try{
  await h.second();
  const sheet=h.mr.nodes().find(n=>n.type==='Sheet'&&n.props.testID==='controller-create-modal')!;
  assert.equal(sheet.props.scrollable,false,'the dialog must not nest a second scroll view around the form');
  const scroll=h.mr.nodes().find(n=>n.type==='ScrollView')!;
  assert.equal(scroll.props.style.flex,1,'the body is bounded by the dialog, leaving the actions visible');
  assert.equal(scroll.props.keyboardShouldPersistTaps,'handled');
 }finally{h.dispose();}
});

test('new-controller creation has no first-message field and submits no message',async()=>{
 const h=host({width:390});try{
  await h.second();assert.equal(h.node('controller-first-message'),undefined);assert.doesNotMatch(h.mr.text(),/第一句话/);
  await h.formSubmit();assert.equal(Object.hasOwn(h.specs[0],'firstMessage'),false);
 }finally{h.dispose();}
});

test('new task desk only offers selected host models and blocks a stale selection on submit',async()=>{
 const h=host({width:390});try{
  await h.second();h.node('controller-model-claude-haiku')!.props.onPress();h.mr.render();
  h.options.data.availability={claude:{controller:true,task:true,controllerReason:'',taskReason:'',controllerModels:[]}};
  await h.settle();assert.equal(h.node('controller-model-claude-haiku'),undefined);
  assert.equal(h.node('controller-create')!.props.disabled,true);await h.node('controller-create')!.props.onPress();await flushHooks();assert.equal(h.specs.length,0);
  assert.match(h.mr.text(),/主持人模型/);
  h.options.data.availability.claude.controllerModels=['haiku'];await h.settle();await h.formSubmit();assert.equal(h.specs.length,1);
 }finally{h.dispose();}
});

test('taking over an existing conversation submits no automatic message',async()=>{
 const h=host({width:390,agents:[agent('silent',{currentModeId:'bypassPermissions'})]});try{
  await flushHooks();await h.mobile().button.behavior.items[0].behavior.onPress();await h.settle();
  await h.node('controller-takeover-confirm')!.props.onPress();await flushHooks();
  assert.equal(h.specs[0].controller.agentId,'silent');assert.equal(Object.hasOwn(h.specs[0],'firstMessage'),false);
 }finally{h.dispose();}
});

test('a rejected creation displays the returned reason outside the scrolling body',async()=>{
 const h=host({width:390});try{
  await h.second();h.state.createResult={ok:false,error:'提供方 devin 未启用'};
  await h.formSubmit();h.render();
  assert.match(h.mr.text(),/提供方 devin 未启用/);
  const scroll=h.mr.nodes().find(n=>n.type==='ScrollView')!;
  assert.equal(h.mr.nodes(scroll).some(n=>n.props?.testID==='controller-create-error'),false,'errors must stay visible beside Start, even when the form is scrolled to the top');
  assert.equal(h.node('controller-create')!.props.label,'创建');
  assert.notEqual(h.node('controller-create')!.props.disabled,true);
 }finally{h.dispose();}
});

test('successful creation opens the verified controller conversation and panel',async()=>{
 const h=host({width:390});try{
  await h.second();h.state.createResult={ok:true,roomId:'created'};h.state.view={controller:{agentId:'new-agent',workspaceId:'w1'}};
  await h.formSubmit();await flushHooks();
  assert.ok(h.opens.some(o=>o.agent==='new-agent'));
  assert.deepEqual(h.panels,[{id:'room-agent',agentId:'new-agent',workspaceId:'w1',location:'workspace'}]);
 }finally{h.dispose();}
});
