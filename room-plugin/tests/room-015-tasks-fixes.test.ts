import test from 'node:test';import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {skippedStageNote,findTask} from '../shared/core/tasks.ts';
import {todoToolCall} from '../server/adapter/paseo.ts';
import {ControllerService,TODO_REMINDER} from '../server/controller.ts';
import {RoomStore} from '../server/store.ts';
import {until} from './helpers/fake.ts';

// 0.15 live-test fixes: moving forward past stages never entered is pointed out in the reply (the controller
// did its own stage without task goto); moving to the next stage, or back, says nothing.
let n=0;
async function room(){
 const f=await controllerFixture({tasks:true}),r=await f.service.create(f.spec),rpc=new ControllerRpc(f.service);
 const cmd=(command:string,options:Record<string,string|boolean>)=>f.service.command({requestId:`fix-${++n}`,roomId:r.id,command,line:null,options,callerId:null});
 const confirm=(task:string)=>rpc.act({requestId:`fix-host-${++n}`,roomId:r.id,action:'task',baseSeq:r.state.lastSeq,payload:{op:'confirm',task,revision:1}});
 return {f,r,cmd,confirm};
}

test('T1650 dispatch past a never-entered stage notes it; dispatching to the next stage does not',async()=>{
 const {f,cmd,confirm,r}=await room();
 assert.equal((await cmd('task',{'task-action':'new',title:'跳过提醒',steps:'["查","派","复核","收尾"]'})).ok,true);
 assert.equal((await confirm('T1')).ok,true);
 const skipped=await cmd('dispatch',{title:'派',tier:'照做',brief:f.brief,workdir:f.copy,task:'T1.3'});
 assert.equal(skipped.ok,true,skipped.error);
 assert.match(skipped.note??'',/T1\.2 没登记进入过就跳过了/);
 assert.equal(findTask(r.state.controller!.tasks,'T1')!.current,'T1.3');
 const next=await cmd('task',{'task-action':'goto',task:'T1.4'});
 assert.equal(next.ok,true);assert.equal(next.note,undefined,'the very next stage needs no note');
});

test('T1651 goto forward past never-entered stages notes them; going back with a reason does not',async()=>{
 const {cmd,confirm}=await room();
 await cmd('task',{'task-action':'new',title:'跳阶段',steps:'["一","二","三","四"]'});await confirm('T1');
 const jump=await cmd('task',{'task-action':'goto',task:'T1.4'});
 assert.equal(jump.ok,true);assert.match(jump.note??'',/T1\.2、T1\.3 没登记进入过/);
 const back=await cmd('task',{'task-action':'goto',task:'T1.2',reason:'回头补做'});
 assert.equal(back.ok,true);assert.equal(back.note,undefined);
});

test('T1653 todoToolCall picks the built-in to-do tools only',()=>{
 assert.deepEqual(todoToolCall({type:'tool_call',callId:'c1',name:'TaskCreate',detail:{type:'unknown'}}),{callId:'c1',name:'TaskCreate'});
 assert.deepEqual(todoToolCall({type:'tool_call',callId:'c2',name:'TodoWrite'}),{callId:'c2',name:'TodoWrite'});
 assert.deepEqual(todoToolCall({type:'tool_call',callId:'c3',name:'update_plan'}),{callId:'c3',name:'update_plan'});
 for(const item of [null,'x',{type:'tool_call',callId:'c4',name:'Bash'},{type:'tool_call',callId:'',name:'TaskCreate'},{type:'assistant_message',callId:'c5',name:'TaskCreate'},{type:'tool_call',name:'TaskCreate'}])assert.equal(todoToolCall(item),null);
});

test('T1654 a to-do tool used while nothing is registered earns one reminder; with a task waiting or running none',async()=>{
 const {f,r,cmd}=await room(),c=r.state.controller!,agent=c.agentId!;
 const reminders=()=>c.notices.filter(n=>n.text.startsWith(TODO_REMINDER));
 f.service.todoObserved(agent,{callId:'t1',name:'TaskCreate'},new Date().toISOString());
 assert.equal(reminders().length,1);assert.match(reminders()[0]!.text,/TaskCreate.*task new/);
 f.service.todoObserved(agent,{callId:'t1',name:'TaskCreate'},new Date().toISOString());
 f.service.todoObserved(agent,{callId:'t2',name:'TaskCreate'},new Date().toISOString());
 assert.equal(reminders().length,1,'same call or a reminder still queued: no second one');
 f.service.todoObserved('someone-else',{callId:'t3',name:'TaskCreate'},new Date().toISOString());
 assert.equal(reminders().length,1);
 assert.equal((await cmd('task',{'task-action':'new',title:'有任务了',steps:'["一","二"]'})).ok,true);
 for(const n of reminders())n.status='delivered';
 f.service.todoObserved(agent,{callId:'t4',name:'TodoWrite'},new Date().toISOString());
 assert.equal(reminders().filter(n=>n.status==='queued').length,0,'a proposed task means the controller did register');
});

test('T1671 one to-do reminder per controller session: delivered, after a writable reload, or a new controller',async()=>{
 const {f,r}=await room(),agent=r.state.controller!.agentId!;
 const reminders=(room=r)=>room.state.controller!.notices.filter(n=>n.text.startsWith(TODO_REMINDER));
 f.service.todoObserved(agent,{callId:'once-1',name:'TodoWrite'},new Date().toISOString());
 assert.equal(reminders().length,1);
 // Record the delivery in the ledger too: the reload below reads the ledger, so an in-memory status
 // alone would still look queued and let the old dedupe pass this step without exercising B01.
 r.append({event:'notice_delivered',notice_id:reminders()[0]!.id,agent_id:agent});
 // WP2: release the original writer before reloading, otherwise the second store's room is read-only and
 // todoObserved's read-only guard makes this whole step pass without exercising B01.
 r.close();
 const store=new RoomStore(()=>{});store.loadAll(()=>{});
 const reloaded=store.get(r.id)!;
 assert.equal(reloaded.readOnlyReason,null,'the reloaded room is writable, not a read-only decoy');
 const service=new ControllerService({adapter:f.fake,store,catalog:f.catalog,commandPath:f.service.commandPath,tierSettings:f.service.tierSettings});service.recordsLoaded();
 service.todoObserved(agent,{callId:'once-2',name:'TodoWrite'},new Date().toISOString());
 assert.equal(reminders(reloaded).length,1,'a writable reload does not repeat a delivered reminder');
 reloaded.append({event:'controller_bound',agent_id:'agent-next',provider:'claude',source:'existing',workspace_id:'main',system_prompt:false});
 service.todoObserved('agent-next',{callId:'once-4',name:'TodoWrite'},new Date().toISOString());
 assert.equal(reminders(reloaded).length,2,'a new controller session gets its own single reminder');
});

test('T1672 a result notice leaves out the stale 「状态：待送达」 and no longer keeps the last action',async()=>{
 const {f,r,cmd,confirm}=await room();
 await cmd('task',{'task-action':'new',title:'结果通知',steps:'["一","二"]'});await confirm('T1');
 const out=await cmd('dispatch',{title:'结果通知',tier:'照做',brief:f.brief,workdir:f.copy,task:'T1.1'});
 assert.equal(out.ok,true,out.error);
 await until(()=>!!r.state.controller!.lines[0]?.rounds[0]?.agentId);
 const line=r.state.controller!.lines[0];
 await f.service.checkRound(r,line,line.rounds[0],'unverified');
 const notice=r.state.controller!.notices.find(n=>n.kind==='result');
 assert.ok(notice,'the result notice is queued');
 assert.doesNotMatch(notice.text,/状态：待送达/);
 assert.doesNotMatch(notice.text,/最后动作：/,'a normal result omits the last action');
 assert.match(notice.text,/^任务线结果 · L1 结果通知 · 第 1 轮 · 实施 · 用时 \d+ 秒$/m);
 assert.match(notice.text,/^核对：/m);
});

test('T1655 rooms without the 任务台 never get the reminder',async()=>{
 const f=await controllerFixture(),r=await f.service.create(f.spec);
 f.service.todoObserved(r.state.controller!.agentId!,{callId:'old-1',name:'TaskCreate'},new Date().toISOString());
 assert.equal(r.state.controller!.notices.filter(n=>n.text.startsWith(TODO_REMINDER)).length,0);
});

test('T1652 skippedStageNote ignores stages already entered once',()=>{
 const t={id:'T1',current:'T1.4',stages:[{id:'T1.1',enteredAt:'x'},{id:'T1.2',enteredAt:'x'},{id:'T1.3',enteredAt:null},{id:'T1.4',enteredAt:'x'},{id:'T1.5',enteredAt:null},{id:'T1.6',enteredAt:'x'}]} as any;
 assert.equal(skippedStageNote(t,'T1.5'),'');
 assert.match(skippedStageNote(t,'T1.6'),/^注意：T1\.5 没登记进入过/);
 t.current='T1.2';assert.match(skippedStageNote(t,'T1.4'),/T1\.3 没登记/);
});
