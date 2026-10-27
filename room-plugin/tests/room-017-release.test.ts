import test from 'node:test';
import assert from 'node:assert/strict';
import {miniReact,loadSource} from './helpers/mini-react.ts';
import {workspaceHarness} from './helpers/workspace-harness.ts';
import {cachePartition} from '../shared/core/client-cache.ts';
import {PLUGIN_VERSION} from '../shared/version.ts';

class Value{value:number;constructor(n:number){this.value=n;}setValue(n:number){this.value=n;}stopAnimation(){}interpolate(c:any){return {value:this.value,...c};}}
test('0.17 N1 a first reveal occupies no height until measurement in either motion mode',()=>{
 for(const reduce of [false,true]){
  const mr=miniReact(),timings:any[]=[];let open=false;
  const mod=loadSource('client/motion-ui.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{Text:'Text',View:'View',Animated:{Value,View:'AnimatedView',timing:(_v:any,o:any)=>({start(){timings.push(o);},stop(){}}),delay:()=>({start(){},stop(){}}),sequence:(list:any[])=>({start(){list.forEach(a=>a.start());},stop(){}})}}},{'client/ui.tsx':{Button:'Button',MenuButton:'MenuButton',MenuList:'MenuList',Sheet:'Sheet',usePalette:()=>({small:{},t:{}})},'client/motion.ts':{useReducedMotion:()=>reduce,ND:false,OUT:'out'}});
  const root={type:()=>({type:mod.Collapse,props:{open,children:{type:'Text',props:{children:'核对'}}}}),props:{}};mr.render(root);open=true;mr.render(root);
  const frame=mr.nodes().find(n=>n.type==='AnimatedView')!,measure=mr.nodes().find(n=>n.type==='View'&&n.props.onLayout)!;
  assert.equal(frame.props.style.height,0);assert.equal(measure.props.style.position,'absolute');assert.equal(timings.length,0);
  measure.props.onLayout({nativeEvent:{layout:{height:80,width:300}}});mr.render();assert.ok(timings.some(t=>t.toValue===1&&t.duration===(reduce?150:220)));
 }
});

function fixture(name:string){
 const r:any={n:1,role:'implement',phase:'delivered',label:'待验收',config:{provider:'codex'},checks:[],processes:[],elapsedMs:0};
 return {roomId:name,shortName:name,baseSeq:1,closed:false,health:{ready:true},controller:{agentId:'controller'},attention:[],attentionCount:0,pending:[],notices:[],tasks:[{id:'T1',n:1,status:'active',title:name+'-task',stages:[{id:'T1.1',name:'实施',state:'current',lineIds:['L1'],spentMs:0,quietMs:0}],currentIndex:0,unregistered:[]}],lines:[{id:'L1',title:name+'-line',phase:'delivered',done:false,current:r,rounds:[r]}],rules:{policies:{quietMs:1000}}} as any;
}
const hit=(h:any,id:string)=>{const n=h.nodes().find((n:any)=>n.props?.testID===id&&n.props.onPress);assert.ok(n,'missing '+id);n.props.onPress();h.render();};
test('0.17 N2 cached paths survive remounts, reset on room changes and retreat when targets vanish',()=>{
 for(const mode of ['panel','standalone']){
  const cache=cachePartition({partitions:{}},'release-'+mode,PLUGIN_VERSION),a=fixture('A-'+mode),b=fixture('B-'+mode);
  const oldB=workspaceHarness(b,{mode,cache});hit(oldB,'task-row-T1');hit(oldB,'task-line-L1');oldB.mr.render(null);
  const first=workspaceHarness(a,{mode,cache});hit(first,'task-row-T1');hit(first,'task-line-L1');first.mr.render(null);
  const h=workspaceHarness(a,{mode,cache});assert.ok(h.find('View',p=>p.testID==='controller-detail'),'same room remount restores its line');
  h.props.view=b;h.verified.view=b;h.render();assert.ok(h.find('View',p=>p.testID==='task-overview'),'switching to a cached room starts at overview');assert.ok(!h.mr.text().includes(a.shortName+'-line'));
  h.props.view=a;h.verified.view=a;h.render();assert.ok(h.find('View',p=>p.testID==='task-overview'),'switching back also clears the old path');
  hit(h,'task-row-T1');hit(h,'task-line-L1');a.lines=[];h.render();assert.ok(h.find('View',p=>p.testID==='task-detail-T1'));assert.ok(!h.find('View',p=>p.testID==='controller-detail'));
  a.tasks=[];h.render();assert.ok(h.find('View',p=>p.testID==='task-overview'));h.mr.render(null);
  const repaired=workspaceHarness(a,{mode,cache});assert.ok(repaired.find('View',p=>p.testID==='task-overview'));repaired.mr.render(null);
 }
});
