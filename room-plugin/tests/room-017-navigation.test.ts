import test from 'node:test';
import assert from 'node:assert/strict';
import {linePath,parentPath} from '../client/layer-path.ts';
import {taskActivity,sortActiveTasks} from '../client/task-summary.ts';
import {workspaceHarness} from './helpers/workspace-harness.ts';
import {requestPanelLine} from '../client/panel-target.ts';

const task=(id:string,extra:any={})=>({id,n:Number(id.slice(1)),status:'active',title:id,stages:[{id:id+'.1',name:'实施',state:'current',lineIds:[id==='T1'?'L1':'L2'],spentMs:0,quietMs:0,stuck:false}],currentIndex:0,unregistered:[],...extra}) as any;
test('0.17 deep links build all parents and return one layer at a time',()=>{
 const view:any={tasks:[task('T1')],lines:[]};
 const path=linePath(view,'L1');assert.deepEqual(path,{taskId:'T1',lineId:'L1'});
 assert.deepEqual(parentPath(path),{taskId:'T1'});assert.deepEqual(parentPath(parentPath(path)),{});
});
test('0.17 an unassigned historic line keeps a usable task-list parent',()=>{
 assert.deepEqual(linePath({tasks:[]} as any,'L7'),{taskId:'@lines',lineId:'L7'});
});
test('0.17 active tasks sort error then stalled then latest activity and omit proposals',()=>{
 const tasks=[task('T1'),task('T2',{stuck:true}),task('T3',{status:'proposed'})];
 const view:any={tasks,lines:[{id:'L1',done:false,phase:'error',lastChangedSeq:1,current:{aborted:'会话没起来'}}]};
 assert.deepEqual(sortActiveTasks(view).map(t=>t.id),['T1','T2']);
 assert.match(taskActivity(view,tasks[0]).text,/L1 出错：会话没起来/);
 assert.equal(taskActivity(view,tasks[0]).tone,'danger');
});
function fixture(){
 const r:any={n:1,role:'implement',phase:'delivered',label:'待验收',config:{provider:'codex',name:'Codex'},checks:[{name:'result',status:'passed'}],report:'交付摘要',brief:'任务单',processes:[],elapsedMs:1000};
 return {roomId:'nav-'+Math.random(),shortName:'R7',baseSeq:1,closed:false,health:{ready:true},controller:{agentId:'controller'},attention:[],attentionCount:0,pending:[],notices:[],tasks:[task('T1')],lines:[{id:'L1',title:'实施',phase:'delivered',done:false,current:r,rounds:[r]}],rules:{policies:{quietMs:1000}}} as any;
}
const hit=(h:ReturnType<typeof workspaceHarness>,id:string)=>{const n=h.nodes().find(n=>n.props?.testID===id&&n.props.onPress);assert.ok(n,'missing '+id);n.props.onPress();h.render();};
test('0.17 card and line rows enter separate screens and hardware back pops each parent',()=>{
 const h=workspaceHarness(fixture());hit(h,'task-row-T1');assert.ok(h.find('View',p=>p.testID==='task-detail-T1'));assert.ok(!h.find('Text',p=>p.testID==='task-stats'));
 hit(h,'task-line-L1');assert.ok(h.find('View',p=>p.testID==='controller-detail'));h.back();assert.ok(h.find('View',p=>p.testID==='task-detail-T1'));h.back();assert.ok(h.find('View',p=>p.testID==='task-overview'));
});
test('0.17 conversation intent goes straight to a line and returns through its task',()=>{
 const v=fixture(),h=workspaceHarness(v,{hostId:v.roomId,mode:'panel'});requestPanelLine(v.roomId,v.roomId,'L1');h.render();assert.ok(h.find('View',p=>p.testID==='controller-detail'));h.back();assert.ok(h.find('View',p=>p.testID==='task-detail-T1'));
});
test('0.17 task operations stay in the task layer and preserve rename payloads',async()=>{
 const h=workspaceHarness(fixture());assert.ok(!h.find('MenuButton',p=>p.a11yLabel==='T1 更多'));hit(h,'task-row-T1');hit(h,'task-operation-rename');const input=h.find('Field',p=>p.testID==='task-rename-input');assert.ok(input);input.props.onChangeText('新标题');h.render();await h.find('Button',p=>p.testID==='task-rename-submit').props.onPress();h.render();assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0].slice(0,2))),['task',{op:'rename',task:'T1',title:'新标题'}]);assert.ok(h.find('View',p=>p.testID==='task-detail-T1'));
});
test('0.17 root button returns to the conversation while hardware back belongs to the surface',()=>{
 let returned=0;const v=fixture(),h=workspaceHarness(v,{hostId:v.roomId,mode:'panel',onReturn:()=>returned++});h.back();assert.equal(returned,0);h.find('Button',p=>p.testID==='controller-return').props.onPress();assert.equal(returned,1);requestPanelLine(v.roomId,v.roomId,'L1');h.render();requestPanelLine(v.roomId,v.roomId,'');h.render();assert.ok(h.find('View',p=>p.testID==='task-overview'));
});
test('0.17 line delivery keeps checks report result preview brief and destructive confirmation',()=>{
 const v=fixture();v.lines[0].current.resultPath='DELIVERY.md';v.lines[0].phase='running';v.lines[0].current.phase='running';const h=workspaceHarness(v);hit(h,'task-row-T1');hit(h,'task-line-L1');for(const id of ['line-checks','line-report','line-rounds'])assert.ok(h.find('View',p=>p.testID===id));h.find('Button',p=>p.label==='看结果文件').props.onPress();h.render();assert.ok(h.find('ResultPreview'));h.find('ResultPreview').props.onClose();h.render();h.find('Button',p=>p.label==='任务单').props.onPress();h.render();assert.ok(h.find('Sheet',p=>p.title==='任务单 · L1'));h.find('Sheet',p=>p.title==='任务单 · L1').props.onClose();h.render();h.find('Button',p=>p.label==='停止').props.onPress();h.render();assert.equal(h.calls.length,0);assert.ok(h.find('Sheet',p=>p.testID==='controller-confirm'));
});
test('0.17 rules save retains rulesSeq and refreshes both before and after the write',async()=>{
 const h=workspaceHarness(fixture()),events:string[]=[];h.verified.refresh=async()=>{events.push('refresh');return {error:null};};h.actions.run=async(...args:any[])=>{events.push('save');h.calls.push(args);return true;};h.find('MenuButton',p=>p.a11yLabel==='房间更多').props.items.find((i:any)=>i.id==='rules').onPress();h.verified.stale=true;h.render();assert.equal(h.find('ControllerRulesPage').props.busy,false);await h.find('ControllerRulesPage').props.onSave({tiers:[]},7,4);assert.deepEqual(events,['refresh','save','refresh']);assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0])),['rules',{rules:{tiers:[]},rulesSeq:4},7]);
});
test('0.17 historical failed rounds retain their reason and cannot act on the current round',()=>{
 const v=fixture(),old={...v.lines[0].current,phase:'error',aborted:'旧轮次会话没起来'},current={...v.lines[0].current,n:2};v.lines[0].current=current;v.lines[0].rounds=[old,current];
 const h=workspaceHarness(v);hit(h,'task-row-T1');hit(h,'task-line-L1');h.find('Button',p=>p.label==='实施 r1').props.onPress();h.render();assert.match(h.text(),/旧轮次会话没起来/);assert.ok(!h.find('Button',p=>['重新开始','放弃这一轮','返工','收尾'].includes(p.label)));
});
test('0.17 original-request recovery stays available inside a deep layer and a confirmation sheet',()=>{
 const v=fixture();v.lines[0].phase='running';v.lines[0].current.phase='running';const h=workspaceHarness(v);hit(h,'task-row-T1');hit(h,'task-line-L1');h.find('Button',p=>p.label==='停止').props.onPress();h.actions.unconfirmed={id:'same-request',phase:'unconfirmed',error:'超时'};h.render();const status=h.find('RequestStatus');assert.ok(status);assert.equal(status.props.actions.unconfirmed.id,'same-request');assert.equal(status.props.canRetry(),true);assert.ok(h.find('Sheet',p=>p.testID==='controller-confirm'));
});
