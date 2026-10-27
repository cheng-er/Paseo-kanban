import {miniReact,loadSource} from './mini-react.ts';
import {taskPalette} from './task-board-harness.ts';
import * as panelTarget from '../../client/panel-target.ts';

export const motionBoundary={ActionButton:'Button',MotionMenuButton:'MenuButton',MotionSheet:'Sheet',Collapse:(p:any)=>p.open?p.children:null,FadeSwap:(p:any)=>p.children,DisclosureArrow:(p:any)=>p.children,ProgressSegment:'ProgressSegment',PresenceList:(p:any)=>p.items.map((i:any)=>i.node)};
export function workspaceHarness(view:any,extra:any={}){
 const mr=miniReact(),calls:any[]=[],opened:string[]=[],backs:(()=>void)[]=[],actions:any=extra.actions??{pending:false,pendingActions:new Set(),lastSeq:()=>view.baseSeq,error:null,isWritable:()=>true,run:async(...args:any[])=>{calls.push(args);return true;},dismissError(){}},verified:any=extra.verified??{view,stale:false,label:'刚刚核对过',isFresh:()=>true,refresh:async()=>({error:null})};
 const ui:any={usePalette:()=>({...taskPalette,narrow:extra.narrow??true}),useEscape:(_active:boolean,_fn:()=>void)=>{},fmtDuration:(n:number)=>String(n),ago:()=>''};
 for(const n of ['BusinessGate','Button','Check','Field','Markdownish','MenuButton','Sheet','Pill','Seg','Tile'])ui[n]=n;
 ui.TaskBoardStyleScope=(p:any)=>p.children;
 class Value{value:number;constructor(n:number){this.value=n;}setValue(n:number){this.value=n;}stopAnimation(){}interpolate(p:any){return {value:this.value,...p};}}
 const animate=(_v:any,_cfg:any)=>({start:(cb?:any)=>cb?.({finished:true}),stop(){}});
 const mod=loadSource(extra.entry==='controller-room'?'client/controller-room.tsx':'client/task-workspace.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{View:'View',Text:'Text',Pressable:'Pressable',useWindowDimensions:()=>({width:390,height:900}),Animated:{Value,View:'AnimatedView',timing:animate}} ,'@getpaseo/plugin/client/react-native':{Icon:'Icon',ScrollView:'ScrollView'}},{
  'client/ui.tsx':ui,'client/panel-target.ts':panelTarget,'client/motion-ui.tsx':motionBoundary,'client/motion.ts':{useReducedMotion:()=>true,motionSpec:()=>({duration:150}),ND:false,OUT:'out'},
  'client/back.ts':{useBackClose:(active:boolean,fn:()=>void)=>{if(active)backs.push(fn);}},'client/tick.ts':{useSecondTick:()=>0},
  'client/api.ts':{useCatalog:()=>({data:null})},'client/controller-api.ts':{useControllerActions:()=>actions,useControllerOptions:()=>({data:{agents:[]}})},'client/verified-room.ts':{useVerifiedRoom:()=>verified},
  ...(extra.cache?{'client/cache-scope.tsx':{useCachePartition:()=>extra.cache}}:{'client/cached-ui.ts':{useCachedUi:(_r:string,_m:string,_k:string,v:any)=>mr.react.useState(v)}}),
  'shared/contracts.ts':{controllerDetailRpc:{}},'client/rpc.ts':{useRpc:()=>async()=>({ok:false})},'client/conv-cards.tsx':{ConvDeliveryCard:'ConvDeliveryCard',ConvDispatchCard:'ConvDispatchCard'},'client/card.tsx':{Card:'Card',CardBody:'CardBody',CardFoot:'CardFoot',CardHead:'CardHead'},
  ...Object.fromEntries(['request-status:RequestStatus','connection-banner:ConnectionBanner','controller-banner:ControllerBanner','controller-rules:ControllerRulesPage','dispatch-history:DispatchHistory','round-choice:RoundChoice','round-receipt:RoundReceipt','result-preview:ResultPreview','dispatch-steps:DispatchSteps'].map(pair=>{const [file,name]=pair.split(':');return ['client/'+file+'.tsx',{[name]:name,CardIcon:'CardIcon'}];})),
 });
 let tree:any;const props:any={view,hostId:extra.hostId??'workspace-test',mode:extra.mode??'standalone',narrow:extra.narrow??true,navigation:{openAgent:({agentId}:any)=>opened.push(agentId)},onBack:()=>{},onReturn:extra.entry==='controller-room'?undefined:()=>{},...extra};
 const render=()=>{backs.length=0;tree=mr.render({type:extra.entry==='controller-room'?mod.ControllerRoom:mod.TaskWorkspace,props});return tree;};
 function nodes(){const list:any[]=[];function walk(n:any){if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;const styles=[].concat(n.props?.style??[]);if(styles.some((s:any)=>s?.display==='none')||n.type==='Sheet'&&!n.props.open)return;list.push(n);if('out'in n)walk(n.out);else {walk(n.props?.children);if(n.type==='Sheet')walk(n.props?.footer);}}walk(tree);return list;}
 render();return {mr,view,verified,actions,calls,opened,render,nodes,props,tree:()=>tree,back:()=>{backs.at(-1)?.();render();},find:(type:string,match:(p:any)=>boolean=()=>true)=>nodes().find(n=>n.type===type&&match(n.props)),text:()=>nodes().filter(n=>n.type==='Text').flatMap(n=>n.props.children).join(' ')};
}
