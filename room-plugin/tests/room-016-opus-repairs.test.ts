import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {extractReply} from '../server/adapter/paseo.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {newTask,enterStage,closeTask,taskLine} from '../shared/core/tasks.ts';

test('Opus P0: final reply excludes process messages and submitted plans; discussion text stays intact',()=>{
 const reply=extractReply([
  {item:{type:'assistant_message',text:'过程说明'.repeat(100)}},
  {item:{type:'tool_call',callId:'c1',detail:{type:'plan',text:'计划正文'}}},
  {item:{type:'assistant_message',text:'已完成，见 DELIVERY.md。'}},
 ]);
 assert.equal(reply.finalText,'已完成，见 DELIVERY.md。');
 assert.match(reply.text,/过程说明/);assert.match(reply.text,/计划正文/);
 assert.equal(extractReply([{item:{type:'tool_call',callId:'c2'}}]).finalText,null);
 assert.equal(extractReply([{item:{type:'assistant_message',text:'正在执行'}},{item:{type:'tool_call',callId:'c3'}}]).finalText,null);
});

test('Opus P0: result check uses only the final message, with unavailable final kept unverified',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  f.fake.responder=()=>({reply:'短回复'});
  await f.service.dispatch(room,{title:'final only',tier:'照做',brief:f.brief,workdir:f.copy});
  const {line,round,agentId}=await f.sent(room);await until(()=>round.sent&&f.fake.agents.get(agentId)!.status==='idle');
  const read=f.fake.readReply.bind(f.fake);
  f.fake.readReply=async(...args)=>({...await read(...args),text:'过程说明'.repeat(200),finalText:'短回复'});
  const file=path.join(f.copy,'DELIVERY.md');fs.writeFileSync(file,'## 回报\n完成\n自检退出码: 0');
  const stamp=new Date(Date.parse(round.startedAt!)+1000);fs.utimesSync(file,stamp,stamp);
  await f.service.checkRound(room,line,round,'idle');
  assert.equal(round.checks!.find(c=>c.name==='最终回复长度')!.status,'passed');
  assert.match(round.checks!.find(c=>c.name==='最终回复长度')!.detail,/3 字/);
 }finally{f.cleanup();}
});

function task(){const t=newTask('T1',1,'任务','',[{id:'T1.1',name:'准备'},{id:'T1.2',name:'实施'},{id:'T1.3',name:'验证'}],'2026-01-01T00:00:00Z');t.status='active';return t;}
const at=(n:number)=>`2026-01-01T00:0${n}:00Z`;
test('Opus P5/P6: rollback invalidates downstream completion without losing elapsed work; dropped and skipped stages are explicit',()=>{
 const t=task();enterStage(t,'T1.1',at(0));enterStage(t,'T1.2',at(1));enterStage(t,'T1.3',at(2));enterStage(t,'T1.1',at(3));
 assert.doesNotMatch(taskLine(t),/实施 ✓|验证 ✓/);
 assert.equal(t.stages[1].spentMs,60000);
 closeTask(t,'dropped',at(4));assert.doesNotMatch(taskLine(t),/✓/);assert.match(taskLine(t),/准备（已跳过）/);
 const s=task();enterStage(s,'T1.1',at(0));closeTask(s,'done',at(1));assert.match(taskLine(s),/准备 ✓/);assert.match(taskLine(s),/实施（已跳过）/);
});

test('Opus P4: an abandoned line guides cleanup and done instead of another abandon',async()=>{
 const f=await controllerFixture({tasks:true});try{
  const room=await f.service.create(f.spec);
  await f.service.command({requestId:'task1',roomId:room.id,command:'task',line:null,options:{'task-action':'new',title:'test',steps:'["实施"]'},callerId:null});
  await new ControllerRpc(f.service).act({requestId:'confirm1',roomId:room.id,action:'task',baseSeq:room.state.lastSeq,payload:{op:'confirm',task:'T1',revision:1}});
  await f.service.dispatch(room,{title:'abandon',tier:'照做',brief:f.brief,workdir:f.copy,taskStage:'T1.1'});
  const {round}=await f.sent(room);await until(()=>round.sent);
  const result=await f.service.command({requestId:'abandon-once',roomId:room.id,command:'abandon',line:'L1',options:{note:'test'},callerId:null});
  assert.equal(result.ok,true,result.error);assert.match(result.todo??'',/done L1/);assert.doesNotMatch(result.todo??'',/abandon L1/);
 }finally{f.cleanup();}
});

test('Opus P8: user stop and resume deliver notifications once; controller commands retain receipts',async()=>{
 const f=await controllerFixture();try{
  f.fake.responder=()=>({gate:new Promise<void>(()=>{})});
  const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service);
  await f.service.dispatch(room,{title:'control',tier:'照做',brief:f.brief,workdir:f.copy});
  const {round}=await f.sent(room);await until(()=>round.sent);
  for(const action of ['stop','resume']){
   const input={requestId:'user-'+action,roomId:room.id,action,baseSeq:room.state.lastSeq,payload:{line:'L1'}};
   const result=await rpc.act(input);assert.equal(result.ok,true,result.error??'');
   const notice=room.state.controller!.notices.filter(n=>n.text.includes(action==='stop'?'用户已停止任务线':'用户已续接任务线'));
   assert.equal(notice.length,1);
   await rpc.act(input);assert.equal(room.state.controller!.notices.filter(n=>n.text===notice[0].text).length,1);
  }
 }finally{f.cleanup();}
});
