import * as viewClocks from '../../shared/core/controller-view.ts';
import {workspaceHarness} from './workspace-harness.ts';
import {taskBoardBoundary} from './task-board-harness.ts';
import * as checkNames from '../../shared/core/check-names.ts';
import * as reworkSessionModule from '../../shared/core/rework-session.ts';
import {rejectBatch} from '../../shared/core/reject-batch.ts';
import {clientModule} from './hook-runtime.ts';
import {cachePartition} from '../../shared/core/client-cache.ts';
import * as readCore from '../../shared/core/read-watermark.ts';
import {newControllerRules} from '../../shared/core/controller.ts';
import fs from 'node:fs';import vm from 'node:vm';import {createRequire} from 'node:module';
import {URL} from 'node:url';
import * as presentation from '../../shared/core/controller-presentation.ts';
import * as providerPolicy from '../../shared/core/provider-policy.ts';
import * as progress from '../../shared/core/panel-progress.ts';
import * as panelTarget from '../../client/panel-target.ts';
import * as dispatchUi from '../../shared/core/dispatch-ui.ts';
import {PLUGIN_VERSION} from '../../shared/version.ts';

/** Executes the actual panel body with stateful hooks and a controllable RPC boundary. */
export function panelHarness(){
 const ts=createRequire(import.meta.url)('typescript');
 const source=fs.readFileSync(new URL('../../client/controller-panel.tsx',import.meta.url),'utf8')+'\nexport {PanelBody,LegacyPanelBody};';
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
 const state:any[]=[],effects:any[]=[],timers=new Map<number,()=>void>();let cursor=0,dirty=false,nextTimer=0,now=10000;
 const queued:(()=>void)[]=[];
 const react={
  useState(value:any){const index=cursor++;if(!(index in state))state[index]=typeof value==='function'?value():value;return [state[index],(next:any)=>{const value=typeof next==='function'?next(state[index]):next;if(!Object.is(state[index],value)){state[index]=value;dirty=true;}}];},
  useRef(value:any){const index=cursor++;if(!(index in state))state[index]={current:value};return state[index];},
  useEffect(effect:()=>any,deps:any[]){const index=cursor++,prior=effects[index];if(!prior||deps.some((d,i)=>!Object.is(d,prior.deps[i]))){queued.push(()=>{prior?.cleanup?.();effects[index]={deps,cleanup:effect()};});}},
 };
 const jsx=(type:any,props:any)=>({type,props});const exports:any={};
 const actions:any={isWritable:()=>true,pendingActions:new Set<string>(),error:null,message:null,lastSeq:()=>view.baseSeq+1,run:async()=>true};
 // Assigning `actions.pending` seeds pendingActions so tests drive the real per-action lock.
 Object.defineProperty(actions,'pending',{get(){return actions.pendingActions.size>0;},set(v:any){actions.pendingActions=new Set(typeof v==='string'&&v?[v]:v?['*']:[]);}});
 const tokens=Object.fromEntries(['bg','surface','surface2','border','borderStrong','hairline','hover','fg','fg2','muted','faint','ok','okSoft','danger','warn','warnSoft','warnLine','info','infoSoft','infoLine','lav','accent','accentFg','accentSoft','accentLine','accentHover','scrim','me','meLine'].map(k=>[k,k]));
 const ui:any={usePalette:()=>({t:tokens,row:{},small:{},strong:{},faint:{},body:{},mono:{}}),fmtDuration:(ms:number)=>String(ms)};
 for(const type of ['BusinessGate','Button','Check','Field','Markdownish','MenuButton','PaletteProvider','PopoverHost','Sheet','Tile'])ui[type]=type;
 const readPartition=cachePartition({partitions:{}},'test-host','0.13.0'),readModule=clientModule('client/read-watermark.ts',{react,'react-native':{AppState:{currentState:'active'}},'./cache-scope.tsx':{useCachePartition:()=>readPartition},'../shared/core/read-watermark.ts':readCore});
 // The real stepper/icon components run inside the harness so rows render their actual structure.
 const stepsModule=clientModule('client/dispatch-steps.tsx',{react,'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Text:'Text',View:'View'},'@getpaseo/plugin/client/react-native':{Icon:'Icon'},'./ui.tsx':ui,'../shared/core/dispatch-progress.ts':{},'../shared/core/live-clock.ts':(()=>{const seen=new Map<string,number>();return {roundClockKey:(...parts:unknown[])=>parts.join('|'),firstSeen:(key:string,at?:number)=>{if(!seen.has(key))seen.set(key,at??now);return seen.get(key)!;}};})(),'../shared/core/dispatch-ui.ts':dispatchUi});
 const questionModule=clientModule('client/question-content.tsx',{'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Text:'Text',View:'View'},'./ui.tsx':ui});
 const attentionModule=clientModule('client/attention-rows.tsx',{'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Pressable:'Pressable',Text:'Text',View:'View',useWindowDimensions:()=>({width:800,height:900})},'./dispatch-steps.tsx':stepsModule,'./ui.tsx':ui,'./question-content.tsx':questionModule});
 const taskBoundary=taskBoardBoundary();
 const imports:any={'../shared/core/controller-view.ts':viewClocks,'./task-workspace.tsx':{TaskWorkspace:'TaskWorkspace'},'./result-preview.tsx':{ResultPreview:'ResultPreview'},'./attention-rows.tsx':attentionModule,'./task-board.tsx':taskBoundary.imports,'../shared/core/check-names.ts':checkNames,'./round-choice.tsx':{RoundChoice:'RoundChoice'},'../shared/core/rework-session.ts':reworkSessionModule,'./round-receipt.tsx':{RoundReceipt:'RoundReceipt'},'./dispatch-history.tsx':{DispatchHistory:'DispatchHistory'},'../shared/core/reject-batch.ts':{rejectBatch},'./read-watermark.ts':readModule,'./cache-scope.tsx':{},'./request-status.tsx':{RequestStatus:'RequestStatus'},'./cached-ui.ts':{useCachedUi:(_room:string,_view:string,_field:string,value:any)=>react.useState(value),useScrollAnchor:()=>({ref:{current:null},props:{onLayout(){},onScroll(){}},onItemLayout(){},onGroupedItemLayout(){},onGroupLayout(){},retainItems(){}})},'react':react,'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Pressable:'Pressable',Text:'Text',View:'View',useWindowDimensions:()=>({width:800,height:900})},'@getpaseo/plugin/client/react-native':{Icon:'Icon',ScrollView:'ScrollView'},'@tanstack/react-query':{},'./rpc.ts':{},'../shared/contracts.ts':{},'../shared/core/controller-presentation.ts':presentation,'../shared/core/provider-policy.ts':providerPolicy,'../shared/core/panel-progress.ts':progress,'./controller-banner.tsx':{ControllerBanner:'ControllerBanner'},'./connection-banner.tsx':{ConnectionBanner:'ConnectionBanner'},'./api.ts':{useCatalog:()=>({data:null})},'./task-model.tsx':{TaskModel:'TaskModel'},'./controller-api.ts':{useControllerActions:()=>actions,useControllerOptions:()=>({data:{agents:[]}})},'./controller-rules.tsx':{ControllerRulesPage:'ControllerRulesPage'},'./ui.tsx':ui,'./verified-room.ts':{},'./panel-target.ts':panelTarget,'./back.ts':{useBackClose(){}},'./tick.ts':{useSecondTick:()=>now},'./dispatch-steps.tsx':stepsModule,'../shared/core/live-clock.ts':(()=>{const seen=new Map<string,number>();return {roundClockKey:(...parts:unknown[])=>parts.join('|'),firstSeen:(key:string,at?:number)=>{if(!seen.has(key))seen.set(key,at??now);return seen.get(key)!;}};})(),'../shared/core/dispatch-ui.ts':dispatchUi,'../shared/version.ts':{PLUGIN_VERSION}};
 vm.runInNewContext(compiled,{exports,require:(name:string)=>{if(!(name in imports))throw Error('Unmocked '+name);return imports[name];},Date:class extends Date{static now(){return now;}},setInterval:(f:()=>void)=>{timers.set(++nextTimer,f);return nextTimer;},clearInterval:(id:number)=>timers.delete(id)});
 const roomId='panel-harness-'+Math.random();
 const view:any={rules:newControllerRules(),roomId,shortName:'smoke',baseSeq:1,closed:false,health:{ready:true,error:null,text:'ready'},controller:{agentId:'controller',workspaceId:'workspace',pendingCount:0},executionPlan:{active:1,completed:[],definition:{stages:[{id:'one',title:'实施',items:[]}]}},stageReady:false,attention:[],attentionCount:0,pending:[],notices:[],conversation:[],lines:[{id:'L1',title:'task',n:1,tier:'标准',phaseNumber:1,phase:'running',label:'运行中',done:false,elapsedMs:1000,current:{n:1,requestedTier:'标准',phase:'running',agentId:'worker',config:{name:'Sol · 标准',alias:'标准',model:'sol-id',provider:'codex'},brief:'brief',elapsedMs:1000,report:'',action:'working',processes:[],processError:null,unobserved:false},rounds:[]}]};
 let workspace:ReturnType<typeof workspaceHarness>|undefined;let tree:any;const navigation:any={opened:[],openAgent(input:any){this.opened.push(input.agentId);}};
 const verified:any={stale:false,error:null,label:'刚刚核对过',view,isFresh:()=>true,refresh:async()=>({error:null})};
 function render(){if(view.tasks){workspace??=workspaceHarness(view,{hostId:roomId,mode:'panel',actions,verified,navigation,narrow:false});tree=workspace.render();return tree;}for(let i=0;i<12;i++){dirty=false;cursor=0;tree=exports.LegacyPanelBody({host:{id:roomId},workspaceId:'workspace',agentId:'controller',layout:{compact:false},navigation,view,verified});tree=taskBoundary.expand(tree);while(queued.length)queued.shift()!();if(!dirty)return tree;}throw Error('Unstable panel state');}
 function nodes(){if(view.tasks&&workspace)return workspace.nodes();const all:any[]=[];const walk=(node:any)=>{if(Array.isArray(node)){node.forEach(walk);return;}if(!node||typeof node!=='object')return;all.push(node);if(node.type==='Sheet'&&!node.props.open)return;walk(node.props?.children);};walk(tree);return all;}
 render();
 return {view,verified,actions,navigation,roomId,render,nodes,find:(type:string,match:(props:any)=>boolean=()=>true)=>nodes().find(n=>n.type===type&&match(n.props)),text:()=>nodes().filter(n=>n.type==='Text').map(n=>n.props.children).flat().join(' '),tick(ms:number){now+=ms;for(const f of timers.values())f();render();},dispose(){for(const entry of effects)entry?.cleanup?.();panelTarget.clearPanelLine(roomId,roomId);timers.clear();}};
}
