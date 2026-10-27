import test from 'node:test';
import assert from 'node:assert/strict';
import {miniReact,loadSource} from './helpers/mini-react.ts';
import {workspaceHarness} from './helpers/workspace-harness.ts';

function fixture(name='A'){
 const round:any={n:1,role:'implement',phase:'delivered',label:'待验收',config:{provider:'codex'},checks:[],processes:[],elapsedMs:0};
 const line=(id:string)=>({id,title:name+'-'+id,phase:round.phase,done:false,current:{...round},rounds:[{...round}]});
 return {roomId:name+'-'+Math.random(),shortName:name,baseSeq:1,closed:false,health:{ready:true},controller:{agentId:'controller'},attention:[],attentionCount:0,pending:[],notices:[],tasks:[{id:'T1',n:1,status:'active',title:name+'-task',stages:[{id:'T1.1',name:'实施',state:'current',lineIds:['L1'],spentMs:0,quietMs:0}],currentIndex:0,unregistered:[]}],lines:[line('L1'),line('L9')],rules:{policies:{quietMs:1000}}} as any;
}
const hit=(h:any,id:string)=>{const n=h.nodes().find((n:any)=>n.props?.testID===id&&n.props.onPress);assert.ok(n,'missing '+id);n.props.onPress();h.render();};
class Value{value:number;constructor(n:number){this.value=n;}setValue(n:number){this.value=n;}stopAnimation(){}interpolate(c:any){return {value:this.value,...c};}}
function motionRuntime(){
 const mr=miniReact(),timings:any[]=[];let reduce=false;
 const timing=(v:any,o:any)=>({start(cb?:any){timings.push({v,o,cb});},stop(){}});
 const mod=loadSource('client/motion-ui.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{Text:'Text',View:'View',Animated:{Value,View:'AnimatedView',timing,delay:(ms:number)=>({start(){},stop(){}}),sequence:(list:any[])=>({start(cb:any){list.forEach((a,i)=>a.start(i===list.length-1?cb:undefined));},stop(){list.forEach(a=>a.stop());}})}}},{'client/ui.tsx':{Button:'Button',MenuButton:'MenuButton',MenuList:'MenuList',Sheet:'Sheet',usePalette:()=>({small:{},t:{danger:'red'}})},'client/motion.ts':{useReducedMotion:()=>reduce,ND:false,OUT:'out'}});
 return {mr,mod,timings,setReduce:(v:boolean)=>{reduce=v;}};
}

test('0.17 R01 real ControllerRoom keeps list and conversation returns distinct at both widths',()=>{
 for(const narrow of [false,true])for(const origin of [false,true]){
  let lists=0,returns=0;const h=workspaceHarness(fixture(),{entry:'controller-room',narrow,onBack:()=>lists++,...(origin?{onReturn:()=>returns++}:{})});
  const id=origin?'controller-return':'controller-back';hit(h,id);
  assert.equal(lists,origin?0:1);assert.equal(returns,origin?1:0);assert.deepEqual(h.opened,[]);
  assert.equal(!!h.find('Button',p=>p.testID===(origin?'controller-back':'controller-return')),false);
  if(origin){const item=h.find('MenuButton',p=>p.a11yLabel==='房间更多').props.items.find((i:any)=>i.id==='rooms-list');assert.ok(item,'conversation origin still has a separate room-list action');item.onPress();assert.equal(lists,1);assert.equal(returns,1);}
 }
});

test('0.17 R02 Android root back reaches the surface and away pages keep the host key',()=>{
 const mr=miniReact(),listeners:(()=>boolean)[]=[];let depth=0,kind='room',lists=0,pops=0,scope:any;
 const rn={Platform:{OS:'android'},BackHandler:{addEventListener:(_n:string,fn:any)=>{listeners.push(fn);return {remove(){listeners.splice(listeners.indexOf(fn),1);}};}},View:'View',Animated:{Value,View:'AnimatedView',timing:()=>({start(cb:any){cb?.({finished:true});},stop(){}})}};
 const bare={react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':rn};
 const back=loadSource('client/back.ts',bare);
 const layers=loadSource('client/layer-stack.tsx',bare,{'client/back.ts':back,'client/ui.tsx':{usePalette:()=>({t:{bg:'bg'}}),useEscape(){}},'client/motion.ts':{useReducedMotion:()=>false,motionSpec:()=>({duration:1}),ND:true,OUT:'out'}});
 const root={type:()=>{scope=back.useSurfaceBack(kind,()=>{lists++;kind='list';});const stack={type:layers.LayerStack,props:{depth,onBack:()=>{depth--;pops++;},layers:[0,1,2].map(n=>({type:'Text',props:{children:String(n)}}))}};return back.SurfaceBackContext?{type:back.SurfaceBackContext.Provider,props:{value:scope,children:stack}}:stack;},props:{}};
 const press=()=>[...listeners].reverse().some(fn=>fn());mr.render(root);assert.equal(listeners.length,1,'overview must not register a layer Back listener');assert.equal(press(),true);mr.render();assert.equal(lists,1);assert.equal(press(),false);
 kind='room';depth=2;mr.render();assert.equal(press(),true);mr.render();assert.equal(depth,1);assert.equal(press(),true);mr.render();assert.equal(depth,0);assert.equal(pops,2);assert.equal(press(),true);mr.render();assert.equal(lists,2);
 kind='room';depth=2;mr.render();scope.away();assert.equal(press(),false,'hidden deep layers must respect away');assert.equal(depth,2);scope.touched();assert.equal(press(),true);mr.render();assert.equal(depth,1);
});

test('0.17 R04 R05 first reveal animates and handled attention keeps its original slot',()=>{
 const {mr,mod,timings}=motionRuntime();let open=false;const root={type:()=>({type:mod.Collapse,props:{open,delay:60,children:{type:'Text',props:{children:'回报'}}}}),props:{}};
 mr.render(root);open=true;mr.render(root);mr.nodes().find(n=>n.type==='View'&&n.props.onLayout)!.props.onLayout({nativeEvent:{layout:{height:80,width:300}}});mr.render();assert.ok(timings.some(t=>t.o.toValue===1&&t.o.duration===220),'first measured reveal must animate');
 const p=motionRuntime();let items=['A','B','C'].map(id=>({id,node:{type:'Text',props:{children:id}}}));const rows={type:()=>({type:p.mod.PresenceList,props:{items}}),props:{}};p.mr.render(rows);items=[items[1],items[2]];p.mr.render(rows);assert.deepEqual(p.mr.nodes().filter(n=>n.type==='Text').map(n=>n.props.children),['A','B','C']);
});

test('0.17 R06 R09 room changes discard old layers and unassigned lists omit assigned lines',()=>{
 const a=fixture(),h=workspaceHarness(a,{entry:'controller-room'});h.find('Button',p=>p.label==='未归入任务的线').props.onPress();h.render();assert.ok(h.find('Pressable',p=>p.testID==='task-line-L9'));assert.ok(!h.find('Pressable',p=>p.testID==='task-line-L1'),'assigned line must not appear');
 hit(h,'task-line-L9');const b=fixture('B');h.props.view=b;h.verified.view=b;h.render();assert.ok(h.find('View',p=>p.testID==='task-overview'));assert.ok(!h.find('View',p=>p.testID==='controller-detail'));assert.ok(!h.mr.text().includes('A-L9'),'old hidden layers must be unmounted');
});

test('0.17 R08 restart is offered only for interrupted or stopped current rounds',()=>{
 for(const phase of ['error','running','dispatching','interrupted','stopped']){
  const v=fixture(),l=v.lines[0];l.phase=phase;l.current.phase=phase;l.current.quiet=phase==='running';l.current.dispatchUnknown=phase==='dispatching';l.rounds=[l.current];const h=workspaceHarness(v);hit(h,'task-row-T1');hit(h,'task-line-L1');assert.equal(!!h.find('Button',p=>p.label==='重新开始'),['interrupted','stopped'].includes(phase),phase);
  if(phase==='running')assert.ok(h.find('Button',p=>p.label==='停止'));if(phase==='dispatching')assert.ok(h.find('Button',p=>p.label==='用原编号核对并重试'));
 }
});

test('0.17 R11 interrupted fades show the latest content and unmeasured progress stays hidden',()=>{
 const {mr,mod,setReduce}=motionRuntime();let changeKey='A',animate=true;const root={type:()=>({type:mod.FadeSwap,props:{changeKey,animate,children:{type:'Text',props:{children:changeKey}}}}),props:{}};mr.render(root);changeKey='B';mr.render();assert.equal(mr.text(),'A');animate=false;mr.render();assert.equal(mr.text(),'B');animate=true;changeKey='C';mr.render();assert.equal(mr.text(),'B');setReduce(true);mr.render();assert.equal(mr.text(),'C');
 const p=motionRuntime();p.mr.render({type:p.mod.ProgressSegment,props:{filled:false,color:'ink',background:'bg'}});const fill=p.mr.nodes().find(n=>n.type==='AnimatedView');assert.ok(!fill||fill.props.style.opacity===0,'unknown width must not flash filled');
});
