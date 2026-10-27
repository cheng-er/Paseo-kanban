import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';
import {until} from './helpers/fake.ts';

const minute=60000,now=Date.parse('2026-10-21T12:00:00Z'),at=(ago:number)=>new Date(now-ago*minute).toISOString();
test('0.15.6 stuck follows stage activity and live work, with matching stats',async()=>{
  const f=await controllerFixture({tasks:true});try{
    const room=await f.service.create(f.spec),c=room.state.controller!;
    await f.service.command({roomId:room.id,requestId:'stuck-new',callerId:null,line:null,command:'task',options:{'task-action':'new',title:'长阶段',steps:'["实施","收尾"]'}});
    await new ControllerRpc(f.service).act({roomId:room.id,requestId:'stuck-confirm',action:'task',baseSeq:room.state.lastSeq,payload:{op:'confirm',task:'T1',revision:1}});
    await f.service.dispatch(room,{title:'长线',tier:'照做',brief:f.brief,workdir:f.copy,taskStage:'T1.1'});
    const {line,round}=await f.sent(room);await until(()=>round.sent);
    const stage=c.tasks![0].stages[0];stage.enteredAt=at(120);round.plannedAt=at(110);round.actionAt=at(100);round.endedAt=null;
    const view=(status='idle')=>buildControllerView(room.state,[],{status,pendingPermissions:[]},f.service.health(),now);
    const check=(stuck:boolean,quiet:number)=>{const v=view();assert.equal(v.tasks![0].stuck,stuck);assert.equal(v.tasks![0].stages[0].quietMs,quiet*minute);assert.equal(v.tasks![0].stages[0].visitMs,120*minute);assert.equal(v.taskStats!.stuck,stuck?1:0);};
    for(const phase of ['dispatching','running','checking','queued'] as const){round.phase=phase;check(false,100);}
    round.phase='delivered';round.endedAt=at(50);check(true,50);
    round.plannedAt=at(10);check(false,10);
    round.plannedAt=at(110);round.waiting={kind:'retry',since:at(60)} as any;check(false,50);round.waiting=null;
    for(const phase of ['permission','pending'] as const){round.phase=phase;check(false,50);}
    round.phase='delivered';c.pending.push({id:'approval',input:{taskStage:'T1.2'},decision:null} as any);check(false,50);c.pending=[];
    line.done=true;check(true,50);
    c.lines=[];
    room.append({event:'controller_turn',agent_id:c.agentId!,turn_id:'recent',host_text:'',reply_text:''});
    c.turns.at(-1)!.ts=at(50);check(true,50);
    assert.equal(view('running').tasks![0].stuck,false);assert.equal(view('running').taskStats!.stuck,0);
    c.turns.at(-1)!.ts=at(10);check(false,10);
    c.turns.at(-1)!.ts=at(130);check(true,120);
  }finally{f.cleanup();}
});



test('0.16.0 fix B08 unanswered task question suspends stuck until answered',async()=>{
 const f=await controllerFixture({tasks:true});try{
  const room=await f.service.create(f.spec),c=room.state.controller!;
  await f.service.command({roomId:room.id,requestId:'q-task',callerId:null,line:null,command:'task',options:{'task-action':'new',title:'问答',steps:'["实施"]'}});
  await new ControllerRpc(f.service).act({roomId:room.id,requestId:'q-confirm',action:'task',baseSeq:room.state.lastSeq,payload:{op:'confirm',task:'T1',revision:1}});
  c.tasks![0].stages[0].enteredAt=at(120);
  const question={id:'Q1',taskId:'T1',question:'怎么做',options:[{key:'A',text:'做'}],recommend:'A',answer:null} as any;c.questions=[question];
  const view=()=>buildControllerView(room.state,[],{status:'idle',pendingPermissions:[]},f.service.health(),now);
  assert.equal(view().tasks![0].stuck,false);assert.equal(view().taskStats!.stuck,0);
  question.answer='A';assert.equal(view().tasks![0].stuck,true);
 }finally{f.cleanup();}
});
test('0.16.0 fix B04 only current stage reads controller turns without array expansion',async()=>{
 const f=await controllerFixture({tasks:true});try{
  const room=await f.service.create(f.spec),c=room.state.controller!;
  await f.service.command({roomId:room.id,requestId:'cost-task',callerId:null,line:null,command:'task',options:{'task-action':'new',title:'性能',steps:JSON.stringify(Array.from({length:12},(_,i)=>'阶段'+i))}});
  await new ControllerRpc(f.service).act({roomId:room.id,requestId:'cost-confirm',action:'task',baseSeq:room.state.lastSeq,payload:{op:'confirm',task:'T1',revision:1}});
  c.tasks![0].stages[0].enteredAt=at(120);let reads=0;
  c.turns=Array.from({length:3000},()=>({get ts(){reads++;return at(10);}})) as any;
  const view=buildControllerView(room.state,[],{status:'idle',pendingPermissions:[]},f.service.health(),now);
  assert.equal(view.tasks![0].stages[0].quietMs,10*minute);assert.ok(reads<=1,'only latest controller turn read: '+reads);
 }finally{f.cleanup();}
});
