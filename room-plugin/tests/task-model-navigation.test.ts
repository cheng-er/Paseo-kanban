import test from 'node:test';
import assert from 'node:assert/strict';
import {workspaceHarness} from './helpers/workspace-harness.ts';
import {cachePartition} from '../shared/core/client-cache.ts';
import {validLayerPath} from '../client/layer-path.ts';
import {PLUGIN_VERSION} from '../shared/version.ts';
import {miniReact,loadSource} from './helpers/mini-react.ts';
import {motionBoundary} from './helpers/workspace-harness.ts';
import {taskPalette} from './helpers/task-board-harness.ts';
import * as panelTarget from '../client/panel-target.ts';

function fixture(name:string):any {
 const r={n:1,role:'implement',phase:'delivered',label:'待验收',config:{provider:'codex'},checks:[],processes:[],elapsedMs:0};
 return {roomId:name,shortName:name,baseSeq:1,closed:false,health:{ready:true},controller:{agentId:'controller'},attention:[],attentionCount:0,pending:[],notices:[],tasks:[{id:'T1',n:1,status:'active',title:name+'-task',stages:[{id:'T1.1',name:'实施',state:'current',lineIds:['L1'],spentMs:0,quietMs:0}],currentIndex:0,unregistered:[]}],lines:[{id:'L1',title:name+'-line',phase:'delivered',done:false,current:r,rounds:[r]}],rules:{policies:{quietMs:1000}}};
}
const cache=()=>cachePartition({partitions:{}},'review',PLUGIN_VERSION);
const has=(h:any,id:string)=>!!h.nodes().find((n:any)=>n.props?.testID===id);
const hit=(h:any,id:string)=>{const n=h.nodes().find((n:any)=>n.props?.testID===id&&n.props.onPress);assert.ok(n,'missing '+id);n.props.onPress();h.render();};
const deep=(h:any)=>{hit(h,'task-row-T1');hit(h,'task-line-L1');assert.ok(has(h,'controller-detail'));};
const unmount=(h:any)=>h.mr.render(null);

function surfaceHarness(c:any,views:any,initialRoom:string){
 const mr=miniReact(),listeners:(()=>boolean)[]=[];let screen:any={kind:'room',roomId:initialRoom},scope:any;
 class Value{value:number;constructor(n:number){this.value=n;}setValue(n:number){this.value=n;}stopAnimation(){}interpolate(p:any){return {value:this.value,...p};}}
 const rn={View:'View',Text:'Text',Pressable:'Pressable',useWindowDimensions:()=>({width:390,height:900}),Platform:{OS:'android'},BackHandler:{addEventListener:(_n:string,fn:any)=>{listeners.push(fn);return {remove(){listeners.splice(listeners.indexOf(fn),1);}};}},Animated:{Value,View:'AnimatedView',timing:()=>({start(cb:any){cb?.({finished:true});},stop(){}})}};
 const bare={react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':rn,'@getpaseo/plugin/client/react-native':{Icon:'Icon',ScrollView:'ScrollView'}};
 const back=loadSource('client/back.ts',bare);
 const ui:any={usePalette:()=>({...taskPalette,narrow:true}),useEscape(){},fmtDuration:(n:number)=>String(n),ago:()=>''};
 for(const n of ['BusinessGate','Button','Check','Field','Markdownish','MenuButton','Sheet','Pill','Seg','Tile'])ui[n]=n;
 for(const n of ['TaskBoardStyleScope','PaletteProvider','PopoverHost'])ui[n]=(p:any)=>p.children;
 const overrides:any={
  'client/ui.tsx':ui,'client/panel-target.ts':panelTarget,'client/motion-ui.tsx':motionBoundary,'client/motion.ts':{useReducedMotion:()=>true,motionSpec:()=>({duration:150}),ND:false,OUT:'out'},'client/back.ts':back,'client/tick.ts':{useSecondTick:()=>0},
  'client/api.ts':{useCatalog:()=>({data:null})},'client/controller-api.ts':{useControllerActions:()=>({pending:false,pendingActions:new Set(),lastSeq:()=>1,error:null,isWritable:()=>true,run:async()=>true,dismissError(){}}),useControllerOptions:()=>({data:{agents:[]}})},'client/verified-room.ts':{useVerifiedRoom:(_host:string,room:string)=>({view:views[room],stale:false,label:'verified',isFresh:()=>true,refresh:async()=>({error:null})})},'client/cache-scope.tsx':{useCachePartition:()=>c},
  'shared/contracts.ts':{controllerDetailRpc:{}},'client/rpc.ts':{useRpc:()=>async()=>({ok:false})},'client/conv-cards.tsx':{ConvDeliveryCard:'ConvDeliveryCard',ConvDispatchCard:'ConvDispatchCard'},'client/card.tsx':{Card:'Card',CardBody:'CardBody',CardFoot:'CardFoot',CardHead:'CardHead'},
  ...Object.fromEntries(['request-status:RequestStatus','connection-banner:ConnectionBanner','controller-banner:ControllerBanner','controller-rules:ControllerRulesPage','dispatch-history:DispatchHistory','round-choice:RoundChoice','round-receipt:RoundReceipt','result-preview:ResultPreview','dispatch-steps:DispatchSteps'].map(pair=>{const [file,name]=pair.split(':');return ['client/'+file+'.tsx',{[name]:name,CardIcon:'CardIcon'}];})),
 };
 const controller=loadSource('client/controller-room.tsx',bare,overrides);
 const app=loadSource('client/app.tsx',bare,{...overrides,
  'client/drafts.ts':{useScreenDraft:()=>({screen,setScreen:(v:any)=>{screen=v;},ready:true})},
  'client/list.tsx':{RoomList:'RoomList'},'client/new-room.tsx':{NewRoom:'NewRoom'},'client/new-controller.tsx':{NewController:'NewController'},
  'client/room.tsx':{RoomScreen:(p:any)=>mr.jsxRuntime.jsx(controller.ControllerRoom,{...p,view:views[p.roomId],narrow:p.compact})},
 });
 const root={type:app.RoomsSurface,props:{theme:{colors:{}},layout:{compact:true},navigation:{openAgent(){},openWorkspace(){}},host:{id:'review-surface'}}};
 const render=()=>mr.render(root);
 const nodes=()=>{const all:any[]=[];const walk=(n:any)=>{if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;if([].concat(n.props?.style??[]).some((s:any)=>s?.display==='none')||n.type==='Sheet'&&!n.props.open)return;all.push(n);if('out'in n)walk(n.out);else walk(n.props?.children);};walk(mr.tree());return all;};
 render();return {mr,render,nodes,screen:()=>screen,press:()=>{const handled=[...listeners].reverse().some(f=>f());render();return handled;},switchRoom:(room:string)=>{panelTarget.openRoomView({openPanel(){},openSurface(){}},{host:'review-surface',room,agentId:'controller',workspaceId:'workspace',compact:true});render();}};
}

test('R02 real surface with restored cached line: Android back pops line/task, reaches list, then yields',()=>{
 const c=cache(),v=fixture('surface-back'),old=workspaceHarness(v,{cache:c});deep(old);unmount(old);
 const h=surfaceHarness(c,{[v.roomId]:v},v.roomId);
 try{assert.ok(has(h,'controller-detail'));assert.equal(h.press(),true);assert.ok(has(h,'task-detail-T1'));assert.equal(h.press(),true);assert.ok(has(h,'task-overview'));assert.equal(h.press(),true);assert.equal(h.screen().kind,'list');assert.equal(h.press(),false);}finally{unmount(h);}
});

test('A01 real RoomsSurface B-deep -> external A -> room list -> B must reset B to overview',()=>{
 const c=cache(),a=fixture('surface-A'),b=fixture('surface-B'),h=surfaceHarness(c,{[a.roomId]:a,[b.roomId]:b},b.roomId);
 try{deep(h);h.switchRoom(a.roomId);assert.ok(has(h,'task-overview'));hit(h,'controller-back');assert.equal(h.screen().kind,'list');h.nodes().find((n:any)=>n.type==='RoomList').props.onOpen(b.roomId);h.render();assert.equal(h.screen().roomId,b.roomId);assert.ok(has(h,'task-overview'),'actual RoomsSurface restores B line after switching through list');}finally{unmount(h);}
});
