import test from 'node:test';import assert from 'node:assert/strict';
import {initialControllerState,reduceController,checkControllerEvent,type ControllerState} from '../shared/core/controller.ts';
import {findTask,taskLine,latestActiveStage} from '../shared/core/tasks.ts';

// 0.15 任务台: ledger facts for tasks and their stages, checked and projected without a daemon.
let seq=0;
function apply(s:ControllerState,e:Record<string,unknown>,at='2026-10-16T08:00:00.000Z'){
 const event={seq:++seq,ts:at,...e} as any,errors:string[]=[];
 checkControllerEvent(s,event,m=>errors.push(m));
 if(errors.length)throw Error(errors.join('；'));
 reduceController(s,event);
}
const room=()=>{const s=initialControllerState();apply(s,{event:'tasks_enabled'});return s;};
const stages=(id:string,...names:string[])=>names.map((name,i)=>({id:`${id}.${i+1}`,name}));
function propose(s:ControllerState,n:number,...names:string[]){apply(s,{event:'task_proposed',task_id:`T${n}`,n,title:`任务 ${n}`,note:'',stages:stages(`T${n}`,...names),command_id:`c-new-${n}`});}
const confirm=(s:ControllerState,id:string,revision=1)=>apply(s,{event:'task_confirmed',task_id:id,revision,actor:'host',request_id:`r-${id}-${revision}`});
const enter=(s:ControllerState,id:string,stage:string,previous:string|null,extra:Record<string,unknown>={})=>apply(s,{event:'task_stage_entered',task_id:id,stage_id:stage,previous,actor:'controller',reason:null,command_id:`c-${stage}`,request_id:null,...extra});

test('T1501 a proposed task waits; confirming its latest version starts the first stage',()=>{
 const s=room();propose(s,1,'写任务单','实施','部署');
 const t=findTask(s.tasks,'T1')!;assert.equal(t.status,'proposed');assert.equal(t.current,null);
 assert.throws(()=>apply(s,{event:'task_proposed',task_id:'T3',n:3,title:'跳号',note:'',stages:stages('T3','a'),command_id:'x'}),/逐个递增/);
 apply(s,{event:'task_revised',task_id:'T1',revision:2,title:'任务 1',note:'拆开实施',stages:stages('T1','写任务单','实施 · 前端','实施 · 后端','部署'),command_id:'c-rev'});
 assert.throws(()=>confirm(s,'T1',1),/最新版本/,'confirming a superseded version is refused');
 confirm(s,'T1',2);
 assert.equal(t.status,'active');assert.equal(t.current,'T1.1');assert.ok(t.stages[0]!.enteredAt);assert.equal(t.stages.length,4);
 assert.throws(()=>apply(s,{event:'task_revised',task_id:'T1',revision:3,title:'x',note:'',stages:stages('T1','a'),command_id:'c2'}),/待确认/,'stages are replaced only before the start');
});

test('T1502 stages move forward freely, back only with a reason, and never back by a dispatch',()=>{
 const s=room();propose(s,1,'查原因','实测','改代码','部署');confirm(s,'T1');
 enter(s,'T1','T1.3','T1.1');
 const t=findTask(s.tasks,'T1')!;assert.equal(t.current,'T1.3');assert.ok(t.stages[0]!.endedAt,'the stage left behind ends');
 assert.throws(()=>enter(s,'T1','T1.2','T1.3'),/原因/);
 assert.throws(()=>enter(s,'T1','T1.2','T1.3',{actor:'dispatch',reason:'x'}),/后面的阶段/);
 assert.throws(()=>enter(s,'T1','T1.4','T1.1'),/当前阶段出发/,'previous must be the current stage');
 enter(s,'T1','T1.2','T1.3',{reason:'实测数据不对，重测'});assert.equal(t.current,'T1.2');assert.equal(t.stages[1]!.endedAt,null,'re-entered stage restarts');
});

test('T1503 added stages keep counting ids and go after the named stage',()=>{
 const s=room();propose(s,1,'写任务单','实施','复验','部署');confirm(s,'T1');
 apply(s,{event:'task_stage_added',task_id:'T1',stage_id:'T1.5',name:'返工',after:'T1.3',command_id:'c-add'});
 const t=findTask(s.tasks,'T1')!;
 assert.deepEqual(t.stages.map(st=>st.id),['T1.1','T1.2','T1.3','T1.5','T1.4']);assert.equal(t.stages[3]!.added,true);
 assert.throws(()=>apply(s,{event:'task_stage_added',task_id:'T1',stage_id:'T1.5',name:'再返工',after:null,command_id:'c'}),/接着往后编/);
 assert.throws(()=>apply(s,{event:'task_stage_added',task_id:'T1',stage_id:'T1.6',name:'返工',after:null,command_id:'c'}),/不能重复/);
});

test('T1504 done needs the last stage or --skip-rest; drop needs a reason; closed tasks stay closed',()=>{
 const s=room();propose(s,1,'a','b');confirm(s,'T1');
 assert.throws(()=>apply(s,{event:'task_done',task_id:'T1',actor:'controller',skip_rest:false,command_id:'d',request_id:null}),/skip-rest/);
 enter(s,'T1','T1.2','T1.1');
 apply(s,{event:'task_done',task_id:'T1',actor:'controller',skip_rest:false,command_id:'d',request_id:null});
 const t=findTask(s.tasks,'T1')!;assert.equal(t.status,'done');assert.equal(t.current,null);assert.ok(t.stages.every(st=>st.endedAt));
 assert.throws(()=>enter(s,'T1','T1.1',null,{reason:'x'}),/进行中/);
 propose(s,2,'x');
 assert.throws(()=>apply(s,{event:'task_dropped',task_id:'T2',actor:'host',reason:' ',command_id:null,request_id:'r'}),/原因/);
 apply(s,{event:'task_declined',task_id:'T2',actor:'host',request_id:'r-d'});assert.equal(findTask(s.tasks,'T2')!.status,'declined');
});

test('T1505 in a 任务台 room a dispatch must serve the current stage of a task in progress',()=>{
 const s=room();propose(s,1,'写任务单','实施');
 apply(s,{event:'line_created',line_id:'L1',n:1,title:'实施',workdir:'D:/w',tier:'标准'});
 const round={event:'round_planned',line_id:'L1',round:1,role:'implementation',config:{},brief:'b',text:'t',create_key:'k',message_id:'m',main_digest:null,new_session:true};
 assert.throws(()=>apply(s,round),/必须注明任务阶段/);
 assert.throws(()=>apply(s,{...round,task_stage:'T1.1'}),/当前阶段/,'a task still waiting for confirmation cannot be served');
 confirm(s,'T1');enter(s,'T1','T1.2','T1.1');
 assert.throws(()=>apply(s,{...round,task_stage:'T1.1'}),/当前阶段/);
 apply(s,{...round,task_stage:'T1.2'});
 assert.equal(s.lines[0]!.rounds[0]!.taskStage,'T1.2');
 const legacy=initialControllerState();apply(legacy,{event:'line_created',line_id:'L1',n:1,title:'x',workdir:'D:/w',tier:'标准'});apply(legacy,round);
 assert.equal(legacy.lines[0]!.rounds.length,1,'rooms without 任务台 dispatch as before');
});

test('T1506 an unregistered native sub-agent is noted once on the task whose stage it happened in',()=>{
 const s=room();propose(s,1,'a','b');apply(s,{event:'task_confirmed',task_id:'T1',revision:1,actor:'host',request_id:'r1'},'2026-10-16T08:00:00.000Z');
 propose(s,2,'x');apply(s,{event:'task_confirmed',task_id:'T2',revision:1,actor:'host',request_id:'r2'},'2026-10-16T08:05:00.000Z');
 assert.equal(latestActiveStage(s.tasks)?.task.id,'T2');
 for(let i=0;i<2;i++)apply(s,{event:'task_subagent_unregistered',call_id:'call-1',title:'Explore',stage_id:'T1.1'});
 assert.equal(findTask(s.tasks,'T1')!.unregistered.length,1);assert.equal(findTask(s.tasks,'T2')!.unregistered.length,0);
});

test('T1507 the one-line state names the version, current stage and marks',()=>{
 const s=room();propose(s,1,'写任务单','实施','部署');
 assert.match(taskLine(findTask(s.tasks,'T1')!),/^T1 任务 1 · 待主持人确认（第 1 版） · 阶段：T1\.1 写任务单 \/ T1\.2 实施 \/ T1\.3 部署$/);
 confirm(s,'T1');enter(s,'T1','T1.2','T1.1');
 assert.match(taskLine(findTask(s.tasks,'T1')!),/进行中 · 当前 T1\.2 实施（2\/3） · 阶段：T1\.1 写任务单 ✓ \/ T1\.2 实施 ● \/ T1\.3 部署/);
});
