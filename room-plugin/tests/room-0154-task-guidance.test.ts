import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {findTask,TASK_ACTION_ERROR,TASK_USAGE} from '../shared/core/tasks.ts';
import {resolveTier,type LinePhase} from '../shared/core/controller.ts';

async function fixture(tasks=true){
 const f=await controllerFixture({tasks});
 try{
  const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service);let n=0;
  const task=(action:string,options:Record<string,string|boolean>={},requestId=`guidance-${++n}`)=>f.service.command({requestId,roomId:room.id,command:'task',line:null,options:{'task-action':action,...options},callerId:null});
  const active=async(title='收尾提示',names=['实施','验证'])=>{
   const proposed=await task('new',{title,steps:JSON.stringify(names)});assert.equal(proposed.ok,true,proposed.error);
   const t=room.state.controller!.tasks!.at(-1)!;
   const confirmed=await rpc.act({requestId:`guidance-host-${++n}`,roomId:room.id,action:'task',baseSeq:room.state.lastSeq,payload:{op:'confirm',task:t.id,revision:t.revision}});
   assert.equal(confirmed.ok,true,confirmed.error??undefined);return t;
  };
  const addLine=(stages:string[],phase:LinePhase='delivered',done=false)=>{
   const c=room.state.controller!,n=c.lines.length+1,id=`L${n}`;
   room.append({event:'line_created',line_id:id,n,title:`任务线 ${n}`,workdir:f.copy,tier:'照做'});
   for(const [i,stage] of stages.entries())room.append({event:'round_planned',line_id:id,round:i+1,role:'implementation',config:resolveTier(c.rules,'照做','implementation'),brief:f.brief,text:'实施',create_key:`${id}-${i}`,message_id:`${id}-${i}` ,main_digest:null,new_session:true,task_stage:stage});
   room.append({event:'round_progress',line_id:id,round:stages.length,phase,action:'测试状态'});
   if(done)room.append({event:'line_done',line_id:id});
   return c.lines.at(-1)!;
  };
  return {f,room,task,active,addLine};
 }catch(error){f.cleanup();throw error;}
}

test('0.15.4 done before the last stage names the current and next stages exactly',async()=>{
 const {f,room,task,active}=await fixture();
 try{
  await active();const result=await task('done',{task:'T1'});
  assert.equal(result.ok,false);
  assert.equal(result.error?.split('。正确写法：')[0],'T1 还没到最后一个阶段（当前 T1.1 实施，后面还有 T1.2 验证）。后面的阶段你已经做了的，先 task goto T1.2 登记再 task done；确实不再做了，才加 --skip-rest');
  assert.equal(findTask(room.state.controller!.tasks,'T1')!.status,'active');
 }finally{f.cleanup();}
});

test('0.15.4 done lists every later stage with the required separator',async()=>{
 const {f,task,active}=await fixture();
 try{
  await active('多个后续阶段',['实施','验证','交付']);
  const result=await task('done',{task:'T1'});
  assert.equal(result.ok,false);
  assert.equal(result.error?.split('。正确写法：')[0],'T1 还没到最后一个阶段（当前 T1.1 实施，后面还有 T1.2 验证、T1.3 交付）。后面的阶段你已经做了的，先 task goto T1.2 登记再 task done；确实不再做了，才加 --skip-rest');
 }finally{f.cleanup();}
});

test('0.15.4 skip-rest says exactly which stages are recorded as not done',async()=>{
 const {f,task,active}=await fixture();
 try{
  await active();const result=await task('done',{task:'T1','skip-rest':true});
  assert.equal(result.ok,true,result.error);assert.equal(result.note,'已完成；T1.2 验证 记为没做。');
 }finally{f.cleanup();}
});

test('0.15.4 done at the last stage has no stage-registration or skip note',async()=>{
 const {f,task,active}=await fixture();
 try{
  for(const skipRest of [false,true]){
   const t=await active(`最后阶段 ${skipRest}`);assert.equal((await task('goto',{task:`${t.id}.2`})).ok,true);
   const result=await task('done',{task:t.id,'skip-rest':skipRest});
   assert.equal(result.ok,true,result.error);assert.equal(result.note,undefined);
  }
 }finally{f.cleanup();}
});

test('0.15.4 skip-rest does not mark previously entered later stages as not done',async()=>{
 const {f,task,active}=await fixture();
 try{
  await active('回头收尾',['实施','验证','交付']);
  assert.equal((await task('goto',{task:'T1.2'})).ok,true);
  assert.equal((await task('goto',{task:'T1.1',reason:'补做实施'})).ok,true);
  const result=await task('done',{task:'T1','skip-rest':true});
  assert.equal(result.ok,true,result.error);assert.equal(result.note,'已完成；T1.3 交付 记为没做。');
 }finally{f.cleanup();}
});

test('E2E completion refuses delivered lines and retains legacy completed-ledger guidance',async()=>{
 const {f,room,task,active,addLine}=await fixture();
 try{
  await active('任务线收尾',['验收']);addLine(['T1.1']);
  const result=await task('done',{task:'T1'});
  assert.equal(result.ok,false);assert.equal(findTask(room.state.controller!.tasks,'T1')!.status,'active');
  assert.match(result.error!,/没收尾：L1.*rework L1/);
  // An old writer could persist this order. Re-reading it must still permit line cleanup.
  room.append({event:'task_done',task_id:'T1',actor:'controller',skip_rest:false,command_id:'old-writer',request_id:null});
  const again=await task('done',{task:'T1'});
  assert.equal(again.ok,true);
  assert.equal(again.note,'T1 已经完成。这个任务还有任务线没收尾：L1（等总控验收）。核对通过就 done L1；不通过就向主持人说明（任务已结束，不能再在它下面返工）。');
 }finally{f.cleanup();}
});

test('0.15.4 skip-rest cannot bypass unfinished lines',async()=>{
 const {f,task,active,addLine}=await fixture();
 try{
  await active();addLine(['T1.1']);const result=await task('done',{task:'T1','skip-rest':true});
  assert.equal(result.ok,false);
  assert.equal(result.error?.split('。正确写法：')[0],'这个任务还有任务线没收尾：L1（等总控验收）。核对通过就 done L1；不通过就 rework L1');
 }finally{f.cleanup();}
});

test('0.15.4 task done lists only unfinished lines and waits when none are delivered',async()=>{
 const {f,task,active,addLine}=await fixture();
 try{
  await active('等待交付',['验收']);addLine(['T1.1'],'delivered',true);addLine(['T1.1'],'running');
  const result=await task('done',{task:'T1'});
  assert.equal(result.ok,false);assert.equal(result.error?.split('。正确写法：')[0],'这个任务还有任务线没收尾：L2（运行中）。还没交付的线，等交付后再 done');
 }finally{f.cleanup();}
});

test('0.15.4 task done adds no reminder when all of its lines are done',async()=>{
 const {f,task,active,addLine}=await fixture();
 try{
  await active('全部收尾',['验收']);addLine(['T1.1'],'delivered',true);addLine(['T1.1'],'delivered',true);
  const result=await task('done',{task:'T1'});assert.equal(result.ok,true,result.error);assert.equal(result.note,undefined);
 }finally{f.cleanup();}
});

test('0.15.4 task done lists all unfinished lines and uses the first delivered line for commands',async()=>{
 const {f,task,active,addLine}=await fixture();
 try{
  await active('多线收尾',['验收']);addLine(['T1.1'],'running');addLine(['T1.1']);addLine(['T1.1']);
  const result=await task('done',{task:'T1'});
  assert.equal(result.ok,false);assert.equal(result.error?.split('。正确写法：')[0],'这个任务还有任务线没收尾：L1（运行中）、L2（等总控验收）、L3（等总控验收）。核对通过就 done L2；不通过就 rework L2。还没交付的线，等交付后再 done');
 }finally{f.cleanup();}
});

test('0.15.4 task-line membership checks every round and does not confuse T1 with T10',async()=>{
 const {f,task,active,addLine}=await fixture();
 try{
  for(let n=1;n<=10;n++)await active(`任务 ${n}`,['验收']);
  addLine(['T1.1','T2.1']);addLine(['T10.1']);
  const result=await task('done',{task:'T1'});
  assert.equal(result.ok,false);assert.equal(result.error?.split('。正确写法：')[0],'这个任务还有任务线没收尾：L1（等总控验收）。核对通过就 done L1；不通过就 rework L1');
 }finally{f.cleanup();}
});

test('0.15.4 legacy rooms still reject task done without task-board reminders',async()=>{
 const {f,task}=await fixture(false);
 try{
  const result=await task('done',{task:'T1'});assert.equal(result.ok,false);
  assert.equal(result.error,'这个房间没有启用任务台。正确写法：阶段继续用 plan set --file 计划.json / plan enter 阶段号。当前：0.15 之前建的房间，不登记任务');assert.equal(result.note,undefined);
 }finally{f.cleanup();}
});

test('0.15.4 task done errors use the actual task ID in the usage example',async()=>{
 const {f,task,active}=await fixture();
 try{
  await active();const result=await task('done',{task:'T1'});
  assert.equal(result.ok,false);assert.equal(result.error?.split('。正确写法：')[1]?.split('。当前：')[0],'task done T1 [--skip-rest]');assert.doesNotMatch(result.error! ,/T3/);
 }finally{f.cleanup();}
});

test('0.15.4 task goto errors use the actual next stage and fall back to the current last stage',async()=>{
 const {f,task,active}=await fixture();
 try{
  await active('第一个任务');await active('第二个任务',['设计','实施','验证']);
  const check=async(expected:string)=>{
   const result=await task('goto',{task:'T2.99'});assert.equal(result.ok,false);
   assert.equal(result.error?.split('。正确写法：')[1]?.split('。当前：')[0],`task goto ${expected} [--reason 原因]（往回走必须写原因）`);
  };
  await check('T2.2');assert.equal((await task('goto',{task:'T2.2'})).ok,true);await check('T2.3');
  assert.equal((await task('goto',{task:'T2.3'})).ok,true);await check('T2.3');
 }finally{f.cleanup();}
});

test('0.15.4 task usage follows inserted stage order rather than incrementing stage numbers',async()=>{
 const {f,task,active}=await fixture();
 try{
  await active();assert.equal((await task('add',{task:'T1',title:'补测',after:'T1.1'})).ok,true);
  const goto=await task('goto',{task:'T1.99'});
  assert.equal(goto.error?.split('。正确写法：')[1]?.split('。当前：')[0],'task goto T1.3 [--reason 原因]（往回走必须写原因）');
  const add=await task('add',{task:'T1',title:'补测'});
  assert.equal(add.error?.split('。正确写法：')[1]?.split('。当前：')[0],'task add T1 "阶段名" [--after T1.3]');
  const steps=await task('steps',{task:'T1',steps:'["重排"]'});
  assert.equal(steps.error?.split('。正确写法：')[1]?.split('。当前：')[0],'task steps T1 --step 阶段1 --step 阶段2 … [--note 说明]（只在主持人确认前）');
 }finally{f.cleanup();}
});

test('0.15.4 task errors without a concrete task and invalid actions retain the original usage',async()=>{
 const {f,task}=await fixture();
 try{
  for(const action of ['done','goto','steps']){
   const result=await task(action,{task:action==='goto'?'T1.1':'T1'});
   assert.equal(result.ok,false);assert.equal(result.error,`没有${action==='goto'?'阶段 T1.1':'任务 T1'}。正确写法：${TASK_USAGE[action as 'done'|'goto'|'steps']}。当前：还没有进行中的任务`);
  }
  const invalid=await task('finish');assert.equal(invalid.error,`${TASK_ACTION_ERROR}。当前：还没有进行中的任务`);
 }finally{f.cleanup();}
});

for(const [phase,label] of [['dispatching','派出中'],['running','运行中'],['checking','待核对'],['queued','待送达'],['permission','等你批准'],['pending','待同意']] as const)test(`0.15.4 r1 ${phase} lines use panel labels and only wait-for-delivery guidance`,async()=>{
 const {f,task,active,addLine}=await fixture();
 try{
  await active('尚未交付',['验收']);addLine(['T1.1'],phase);
  const result=await task('done',{task:'T1'});
  assert.equal(result.ok,false);assert.equal(result.error?.split('。正确写法：')[0],`这个任务还有任务线没收尾：L1（${label}）。还没交付的线，等交付后再 done`);
 }finally{f.cleanup();}
});

for(const [phase,label] of [['error','出错'],['interrupted','被打断'],['stopped','已停止'],['canceled','回合已取消，命令还在跑']] as const)test(`0.15.4 r1 ${phase} lines use abandon then done guidance`,async()=>{
 const {f,task,active,addLine}=await fixture();
 try{
  await active('停止后收尾',['验收']);addLine(['T1.1'],phase);
  const result=await task('done',{task:'T1'});
  assert.equal(result.ok,false);assert.equal(result.error?.split('。正确写法：')[0],`这个任务还有任务线没收尾：L1（${label}）。出错、被打断或已停止的线，不再需要就 abandon L1，无残留再 done L1`);
 }finally{f.cleanup();}
});

test('0.15.4 r1 mixed unfinished lines give delivered, waiting and stopped guidance in that order',async()=>{
 const {f,task,active,addLine}=await fixture();
 try{
  await active('分组收尾',['验收']);
  for(const phase of ['running','error','delivered','delivered','stopped','permission'] as const)addLine(['T1.1'],phase);
  const result=await task('done',{task:'T1'});
  assert.equal(result.ok,false);
  assert.equal(result.error?.split('。正确写法：')[0],'这个任务还有任务线没收尾：L1（运行中）、L2（出错）、L3（等总控验收）、L4（等总控验收）、L5（已停止）、L6（等你批准）。核对通过就 done L3；不通过就 rework L3。还没交付的线，等交付后再 done。出错、被打断或已停止的线，不再需要就 abandon L2，无残留再 done L2');
  assert.match(result.error!,/rework/);
 }finally{f.cleanup();}
});

for(const scenario of ['skip','skip-with-line','last','all-entered'] as const)test(`0.15.4 r1 crash-window done replay preserves skipped-stage notes: ${scenario}`,async t=>{
 const {f,room,task,active,addLine}=await fixture();
 try{
  await active('崩溃窗口',scenario==='last'?['验收']:['实施','验证']);
  if(scenario==='all-entered'){
   assert.equal((await task('goto',{task:'T1.2'})).ok,true);
   assert.equal((await task('goto',{task:'T1.1',reason:'回头补做'})).ok,true);
  }
  if(scenario==='skip-with-line')addLine(['T1.1'],'delivered',true);
  const commandId='r1-crash-window',options={task:'T1','skip-rest':scenario!=='last'},append=room.append.bind(room);
  const crash=t.mock.method(room,'append',(event:Parameters<typeof room.append>[0])=>{
   if(event.event==='command_completed'&&event.command_id===commandId)throw Error('模拟 task_done 落盘后、命令完成记录落盘前崩溃');
   return append(event);
  });
  const first=await task('done',options,commandId);crash.mock.restore();
  assert.equal(first.ok,false);assert.equal(first.status,'unconfirmed');
  assert.equal(room.events.filter(e=>e.event==='command_accepted'&&e.command_id===commandId).length,1);
  assert.equal(room.events.filter(e=>e.event==='task_done'&&e.command_id===commandId).length,1);
  assert.equal(room.events.some(e=>e.event==='command_completed'&&e.command_id===commandId),false);
  const replay=await task('done',options,commandId);
  assert.equal(replay.ok,true,replay.error);
  const expected=scenario==='skip-with-line'||scenario==='skip'?'已完成；T1.2 验证 记为没做。':undefined;
  assert.equal(replay.note,expected);
  assert.equal(room.events.filter(e=>e.event==='task_done'&&e.command_id===commandId).length,1);
  assert.equal(room.events.filter(e=>e.event==='command_completed'&&e.command_id===commandId).length,1);
  const count=room.events.length,completedReplay=await task('done',options,commandId);
  assert.equal(completedReplay.ok,true);assert.equal(completedReplay.duplicate,true);assert.equal(completedReplay.note,expected);assert.equal(room.events.length,count);
 }finally{f.cleanup();}
});

test('0.15.4 r2 abandon then done removes only the finished line from task-done reminders',async()=>{
 const {f,room,task,active,addLine}=await fixture();
 try{
  await active('放弃后收尾',['验收']);const line=addLine(['T1.1'],'error');addLine(['T1.1'],'stopped');
  const first=await task('done',{task:'T1'});
  assert.equal(first.ok,false);
  assert.equal(first.error?.split('。正确写法：')[0],'这个任务还有任务线没收尾：L1（出错）、L2（已停止）。出错、被打断或已停止的线，不再需要就 abandon L1，无残留再 done L1');
  const lineCommand=(command:string)=>f.service.command({requestId:`r2-${command}`,roomId:room.id,command,line:line.id,options:{},callerId:null});
  const abandoned=await lineCommand('abandon');assert.equal(abandoned.ok,true,abandoned.error);
  assert.equal(line.done,false,'abandon only ends the round');assert.ok(line.rounds.at(-1)!.aborted);
  assert.equal(line.rounds.at(-1)!.processes.length,0);assert.equal(line.rounds.at(-1)!.processError,null);
  const finished=await lineCommand('done');assert.equal(finished.ok,true,finished.error);assert.equal(line.done,true);
  assert.ok(room.events.some(e=>e.event==='line_done'&&e.line_id===line.id));
  const again=await task('done',{task:'T1'});assert.equal(again.ok,false);
  assert.equal(again.error?.split('。正确写法：')[0],'这个任务还有任务线没收尾：L2（已停止）。出错、被打断或已停止的线，不再需要就 abandon L2，无残留再 done L2');
  assert.doesNotMatch(again.error!,/L1/);
 }finally{f.cleanup();}
});
