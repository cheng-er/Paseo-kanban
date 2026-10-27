import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {until} from './helpers/fake.ts';
import {LINE_VIEW_LABEL} from '../shared/core/controller-view.ts';

async function fixture(tasks=true){
  const f=await controllerFixture({tasks}),room=await f.service.create(f.spec);let n=0;
  const cmd=(command='status',options:Record<string,string|boolean>={},requestId=`todo-${++n}`)=>f.service.command({roomId:room.id,command,options,requestId,line:null,callerId:null});
  if(tasks){
    assert.equal((await cmd('task',{'task-action':'new',title:'验收',steps:'["实施","收尾"]'})).ok,true);
    assert.equal((await new ControllerRpc(f.service).act({requestId:'todo-confirm',roomId:room.id,action:'task',baseSeq:room.state.lastSeq,payload:{op:'confirm',task:'T1',revision:1}})).ok,true);
  }
  assert.equal((await f.service.dispatch(room,{title:'线',tier:'照做',brief:f.brief,workdir:f.copy,...(tasks?{taskStage:'T1.1'}:{})})).ok,true);
  const {line,round}=await f.sent(room);await until(()=>round.sent);round.phase='delivered';
  return {...f,room,line,round,cmd};
}

test('0.15.6 todo delivered text, current receipts, replay and commandResult never persist todo',async()=>{
  const f=await fixture();try{
    const expected='还没收尾：L1 已交付（T1.1）：核对通过就 done L1，不通过就 rework L1';
    assert.equal((await f.cmd()).todo,expected);
    assert.equal((await f.cmd('task',{'task-action':'ls'})).todo,expected);
    assert.equal((await f.cmd('task',{'task-action':'show',task:'T1'})).todo,expected);
    const options={'task-action':'goto',task:'T1.1'};
    assert.equal((await f.cmd('task',options,'todo-replay')).todo,expected);
    const stored=f.room.events.find(e=>e.event==='command_completed'&&e.command_id==='todo-replay');
    assert.ok(stored?.event==='command_completed');assert.equal('todo' in stored.result,false);
    f.room.append({event:'line_done',line_id:'L1'});
    assert.equal((await f.cmd('task',options,'todo-replay')).todo,undefined);
    assert.equal(f.service.commandResult(f.room.id,'todo-replay').todo,undefined);
    assert.equal((await f.cmd('task',{'task-action':'goto',task:'T1.2'})).todo,'还没收尾：T1 已在最后阶段 T1.2，线都收尾了：做完了就 task done T1');
  }finally{f.cleanup();}
});

test('0.15.6 todo abnormal labels and failed command replies are exact',async()=>{
  const f=await fixture();try{
    for(const phase of ['error','interrupted','stopped','canceled'] as const){
      f.round.phase=phase;
      const expected=`还没收尾：L1 ${LINE_VIEW_LABEL[phase]}：不再需要就 abandon L1，无残留再 done L1`;
      assert.equal((await f.cmd()).todo,expected);
      const rejected=await f.cmd('dispatch');assert.equal(rejected.ok,false);assert.equal(rejected.todo,expected);
    }
    f.round.phase='delivered';delete f.round.taskStage;delete f.line.taskStage;
    assert.equal((await f.cmd()).todo,'还没收尾：L1 已交付：核对通过就 done L1，不通过就 rework L1');
  }finally{f.cleanup();}
});

test('0.15.6 todo orders and caps items, excludes task done note lines and adapts ended tasks',async()=>{
  const f=await fixture();try{
    f.room.state.controller!.lines=Array.from({length:5},(_,i)=>({...structuredClone(f.line),id:`L${i+1}`,n:i+1}));
    const item=(n:number)=>`L${n} 已交付（T1.1）：核对通过就 done L${n}，不通过就 rework L${n}`;
    assert.equal((await f.cmd()).todo,`还没收尾：${[1,2,3].map(item).join('；')}；另有 2 项，用 status 看。`);
    const done=await f.cmd('task',{'task-action':'done',task:'T1','skip-rest':true});
    assert.equal(done.ok,false);assert.match(done.error!,/这个任务还有任务线没收尾/);assert.ok(done.todo);
    // Compatibility: a historical writer was allowed to complete before its lines.
    f.room.append({event:'task_done',task_id:'T1',actor:'controller',skip_rest:true,command_id:'historical',request_id:null});
    assert.equal((await f.cmd()).todo,`还没收尾：${[1,2,3].map(n=>`L${n} 已交付（T1.1）：核对通过就 done L${n}，不通过就向主持人说明`).join('；')}；另有 2 项，用 status 看。`);
  }finally{f.cleanup();}
});

test('0.15.6 todo omitted in legacy, closed and plugin-fault rooms',async()=>{
  for(const tasks of [false,true]){
    const f=await fixture(tasks);try{
      if(!tasks)assert.equal((await f.cmd()).todo,undefined);
      f.room.readOnlyReason='test';assert.equal((await f.cmd('dispatch')).todo,undefined);f.room.readOnlyReason=null;
      if(tasks){
        f.room.readOnlyReason='test';assert.match((await f.cmd()).todo!,/^还没收尾：L1 已交付/);f.room.readOnlyReason=null;
        f.fake.connected=()=>false;
        assert.equal((await f.cmd('dispatch')).todo,undefined);assert.match((await f.cmd()).todo!,/^还没收尾：L1 已交付/);
        f.fake.connected=()=>true;
      }
      f.room.state.closed={outcome:'test'} as any;
      assert.equal((await f.cmd()).todo,undefined);assert.equal((await f.cmd('dispatch')).todo,undefined);
    }finally{f.cleanup();}
  }
});



test('0.16.0 fix B01 host contract preserves todo and CLI failure prints it',async()=>{
 const {lineRpc}=await import('../shared/contracts.ts');const {execute}=await import(new URL('../commands/room-line.mjs',import.meta.url).href);
 const f=await fixture();try{
  const reply=await f.cmd('dispatch');assert.equal(reply.ok,false);assert.ok(reply.todo);
  const filtered=await lineRpc.output.parseAsync(reply);assert.equal(filtered.todo,reply.todo);
  await assert.rejects(execute(['dispatch','--room',f.room.id,'--title','x','--tier','照做','--brief',f.brief,'--workdir',f.copy],{env:{},invoke:async()=>filtered}),error=>error instanceof Error&&error.message.includes(reply.todo!));
 }finally{f.cleanup();}
});
test('0.16.0 fix B07 unauthorized caller receives no todo',async()=>{
 const f=await fixture();try{
  const reply=await f.service.command({roomId:f.room.id,requestId:'foreign-caller',command:'status',options:{},line:null,callerId:'someone-else'});
  assert.equal(reply.error,'调用方不是这个房间的总控');assert.equal(reply.todo,undefined);
 }finally{f.cleanup();}
});

test('0.16.0 fix B01 CLI failure retains todo even without contract filtering',async()=>{
 const {execute}=await import(new URL('../commands/room-line.mjs',import.meta.url).href);
 const todo='还没收尾：L1 已交付';
 await assert.rejects(execute(['status','--room','11111111-2222-4333-8444-555555555555'],{env:{},invoke:async()=>({ok:false,error:'拒绝',todo})}),error=>error instanceof Error&&error.message==='拒绝\n'+todo);
});
