import test from 'node:test';import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';

// O04: a 任务台 room's view carries no transcript copy — only the dispatch records and system entries
// that the dispatch-history panel reads; a legacy room keeps the same entries it always had.
test('O04 a legacy controller room keeps its full conversation transcript',async()=>{
 const f=await controllerFixture();
 try{
  const room=await f.service.create(f.spec),agent=room.state.controller!.agentId!,config=room.state.controller!.rules.tiers[1];
  room.append({event:'line_created',line_id:'L1',n:1,title:'旧任务',workdir:f.copy,tier:'复杂'});
  room.append({event:'round_planned',line_id:'L1',round:1,role:'implementation',config,brief:f.brief,text:'任务',create_key:'legacy-1',message_id:'legacy-1',main_digest:null,new_session:true});
  room.append({event:'notice_queued',notice_id:'host-1',message_id:'host-1',line_id:null,round:null,kind:'host',text:'主持人原话'});
  room.append({event:'controller_turn',agent_id:agent,turn_id:'turn-1',host_text:'原生里的提问',reply_text:'总控的回复'});
  room.append({event:'notice_queued',notice_id:'res-1',message_id:'res-1',line_id:null,round:null,kind:'result',text:'结果回报'});
  room.append({event:'notice_delivered',notice_id:'res-1',agent_id:agent});
  room.append({event:'controller_turn_missed',agent_id:agent,turn_id:'turn-2',reason:'测试'});
  room.append({event:'dispatch_rejected',input:{title:'没发出',tier:'照做',brief:f.brief,workdir:f.copy},reason:'测试拒绝'});
  const conversation=buildControllerView(room.state,room.events,undefined,f.service.health()).conversation;
  assert.deepEqual(conversation.map(e=>[e.kind,e.title,e.text]),[
   ['dispatch','派出任务线','L1 旧任务 · 第 1 轮 · 实施 · 计划：实际模型未知 · 新会话 · 旧记录未核对'],
   ['host','你','主持人原话'],
   ['host','你 · 原生会话','原生里的提问'],
   ['reply','总控','总控的回复'],
   ['notice','结果通知','结果回报'],
   ['system','原生对话','插件不在期间的这段对话请到原生页看。'],
   ['system','派活未发出','测试拒绝'],
  ]);
 }finally{f.cleanup();}
});

test('O04 a task-board room ships dispatch and system entries only',async()=>{
 const f=await controllerFixture({tasks:true});
 try{
  const room=await f.service.create(f.spec),agent=room.state.controller!.agentId!,rpc=new ControllerRpc(f.service);
  await f.service.command({requestId:'o04-task',roomId:room.id,command:'task',line:null,options:{'task-action':'new',title:'视图裁剪',steps:'["一","二"]'},callerId:null});
  await rpc.act({requestId:'o04-confirm',roomId:room.id,action:'task',baseSeq:room.state.lastSeq,payload:{op:'confirm',task:'T1',revision:1}});
  const out=await f.service.command({requestId:'o04-dispatch',roomId:room.id,command:'dispatch',line:null,options:{title:'视图裁剪',tier:'照做',brief:f.brief,workdir:f.copy,task:'T1.1'},callerId:null});
  assert.equal(out.ok,true,out.error);
  await until(()=>!!room.state.controller!.lines[0]?.rounds[0]?.agentId);
  f.service.queueHost(room,'主持人原话');
  room.append({event:'controller_turn',agent_id:agent,turn_id:'task-turn',host_text:'原生里的提问',reply_text:'总控的回复'});
  room.append({event:'controller_turn_missed',agent_id:agent,turn_id:'gone',reason:'测试'});
  const line=room.state.controller!.lines[0];await f.service.checkRound(room,line,line.rounds[0],'unverified');
  const result=room.state.controller!.notices.find(n=>n.kind==='result')!;
  room.append({event:'notice_delivered',notice_id:result.id,agent_id:agent});
  const conversation=buildControllerView(room.state,room.events,undefined,f.service.health()).conversation, kinds=conversation.map(e=>e.kind);
  assert.ok(kinds.includes('dispatch'),'dispatch history still has entries');
  assert.equal(kinds.every(k=>k==='dispatch'||k==='system'),true,`only dispatch/system, got ${kinds.join(',')}`);
  assert.equal(conversation.some(e=>e.kind==='host'||e.kind==='reply'||e.kind==='notice'),false);
  assert.match(conversation.find(e=>e.kind==='dispatch')!.text,/L1 视图裁剪/);
 }finally{f.cleanup();}
});
