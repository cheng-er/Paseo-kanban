import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import {createRequire} from 'node:module';import {URL} from 'node:url';
import {strictButtons,validateButton,composerText} from './helpers/strict-host.ts';

function flatten(tree:any){const out:any[]=[];function walk(n:any){if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;out.push(n);walk(n.props?.children);}walk(tree);return out;}

// Runs the real contribute() against a host whose button store applies the real host's rules.
function pillHarness(){
 const ts=createRequire(import.meta.url)('typescript'),source=fs.readFileSync(new URL('../index.client.tsx',import.meta.url),'utf8'),jsx=(type:unknown,props:unknown)=>({type,props}),exports:any={};
 const state={attention:0 as number|null,stuck:false,connection:null as string|null};const warns:string[]=[];
 let interval:(()=>void)|null=null;const strict=strictButtons();
 const client:any={rpc:async()=>({entries:[{agentId:'a1',workspaceId:'w1',roomId:'r',role:'controller',controllerAgentId:'a1',controllerWorkspaceId:'w1',label:'任务台'}],workspaces:[]}),paseo:{workspaces:{list:async()=>[]}},openPanel(){},addComposerPill:strict.addComposerPill,addHeaderButton:strict.addHeaderButton};
 for(const name of ['SlashCommand','Surface','Screen','SettingsScreen','CommandCenterItem','SidebarItem','WorkspacePanel','TimelineRenderer','TimelineTransformer'])client['add'+name]=()=>()=>{};
 const imports:any={'./client/cache-scope.tsx':{withCacheScope:(component:unknown)=>component},'./shared/core/backend-connection.ts':{createHostProbe:()=>({refresh:async()=>{},tick(){},status:'ok'}),connectionExplanation:()=>null},
  './client/verified-room.ts':{controllerStateFor:()=>({observed:true,warning:state.stuck}),connectionStateFor:()=>({message:state.connection,seen:!!state.connection}),roomAttentionFor:()=>state.attention},
  './shared/version.ts':{CONTRACT_VERSION:11},'./shared/contracts.ts':{},'./shared/core/opening-display.ts':{},'./shared/core/notification-display.ts':{},'./client/panel-target.ts':{clearPanelLine(){},requestPanelLine(){}},'react-native':{Text:'Text',View:'View',Dimensions:{get:()=>({width:1440}),addEventListener:()=>({remove(){}})}},'@getpaseo/plugin/client/react-native':{Icon:'Icon'},zod:createRequire(import.meta.url)('zod'),'react/jsx-runtime':{jsx,jsxs:jsx}};
 for(const name of ['attention-popover','app','controller-panel','room-card','controller-create','controller-settings','opening-card','notification-card','controller-takeover','controller-select'])imports['./client/'+name+'.tsx']={};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,{exports,console:{warn:(m:string)=>warns.push(m),log(){},error:(m:string)=>warns.push(m)},require:(name:string)=>{if(!(name in imports))throw Error('Unmocked '+name);return imports[name];},Date,setTimeout:()=>1,setInterval:(f:()=>void)=>{interval=f;return 2;},clearTimeout(){},clearInterval(){}});
 const iconProps={context:'agent',host:{id:'h'},agentId:'a1',workspaceId:'w1',layout:{compact:false},size:14,color:'gray',theme:{colors:{statusWarning:'yellow',surface0:'white'}}};
 const pill=()=>strict.live().find(e=>e.placement==='composer')!;
 return {client,exports,state,warns,pill,iconProps,tick:()=>(interval as unknown as ()=>void)(),flush:async()=>{for(let i=0;i<30;i++)await Promise.resolve();}};
}

test('F4-P1 the strict host rejects the F2 warning pill shape (empty title) the way the real host does',()=>{
 assert.throws(()=>validateButton({title:'',label:undefined,icon:()=>null,behavior:{kind:'action',onPress(){}}}),/Plugin button needs title/);
 assert.throws(()=>validateButton({title:'x',label:'  ',icon:()=>null,behavior:{kind:'action',onPress(){}}}),/Plugin button needs label/);
 const store=strictButtons();assert.throws(()=>store.addComposerPill({id:'Room-Pill',workspaceId:'w',agentId:'a',button:{title:'x',icon:'X',behavior:{kind:'action',onPress(){}}}}),/Invalid plugin button id/);
 const handle=store.addComposerPill({id:'room-pill-a',workspaceId:'w',agentId:'a',button:{title:'任务台',icon:()=>null,behavior:{kind:'action',onPress(){}}}});
 assert.throws(()=>handle.update({title:''}),/Plugin button needs title/,'update merges and re-validates like the host');
 assert.equal(composerText(store.live()[0].button),'任务台','a composer pill without label draws its title');
});

test('F4-P1 composer pill stays valid and readable in all four states: normal, waiting, controller stuck, disconnected',async()=>{
 const h=pillHarness();const dispose=h.exports.default(h.client);await h.flush();
 assert.ok(h.pill(),'pill registered');h.pill().button.icon(h.iconProps);
 h.tick();
 assert.equal(composerText(h.pill().button),'任务台');assert.equal(h.pill().button.title,'任务台');
 assert.equal(h.pill().button.icon(h.iconProps).props.name,'ListChecks');
 // 等你
 h.state.attention=2;h.tick();
 assert.equal(composerText(h.pill().button),'任务台 · 2 件等你');
 // 总控卡住
 h.state.stuck=true;h.tick();
 assert.equal(h.pill().button.title,'任务台 · 总控没应答');assert.equal(composerText(h.pill().button),'总控没应答');
 let icon=flatten(h.pill().button.icon(h.iconProps));
 assert.ok(icon.some(n=>n.type==='View'&&n.props.style?.backgroundColor==='yellow'),'stuck pill shows the yellow badge');
 assert.ok(icon.every(n=>!(n.props?.style?.width>h.iconProps.size)),'nothing in the 16 px icon slot is wider than the slot');
 // 断线
 h.state.stuck=false;h.state.connection='和 Paseo 断开了，正在重连';h.tick();
 assert.equal(h.pill().button.title,'任务台 · 连接断开');assert.equal(composerText(h.pill().button),'连接断开');
 icon=flatten(h.pill().button.icon(h.iconProps));assert.ok(icon.some(n=>n.type==='View'&&n.props.style?.backgroundColor==='yellow'));
 // 后台没响应
 h.state.connection='后台没响应，正在重试';h.tick();assert.equal(composerText(h.pill().button),'后台没响应');
 // recovered
 h.state.connection=null;h.state.attention=0;h.tick();
 assert.equal(composerText(h.pill().button),'任务台');assert.equal(h.pill().button.icon(h.iconProps).props.name,'ListChecks');
 assert.deepEqual(h.warns,[],'no button update was rejected by the host');
 dispose();
});

test('F4-P1 a host rejection inside the refresh timer is caught and logged once, never thrown',async()=>{
 const h=pillHarness();let calls=0;
 h.client.addComposerPill=()=>({update(){calls++;throw new Error('Plugin button needs title');},remove(){}});
 const dispose=h.exports.default(h.client);await h.flush();
 assert.doesNotThrow(()=>{h.tick();h.tick();h.tick();});
 assert.ok(calls>=3);assert.equal(h.warns.length,1,'logged once, not once per second');
 dispose();
});
