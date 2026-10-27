import test from 'node:test';import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';import {until} from './helpers/fake.ts';
test('T736 opening and stage completion explicitly wait for host consent, without advancing the plan',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),c=room.state.controller!;assert.match((await f.service.introduction(room)),/没有主持人明确同意，不进入下一阶段/);
  const command=(options:Record<string,string>)=>f.service.command({requestId:'T736-'+options['plan-action'],roomId:room.id,callerId:null,command:'plan',line:null,options});
  await command({'plan-action':'set',definition:JSON.stringify({version:1,stages:[{id:'one',title:'实施',items:[]},{id:'two',title:'收尾',items:[]}]})});await command({'plan-action':'enter',phase:'1'});
  await f.service.dispatch(room,{title:'small',tier:'标准',workdir:f.copy,brief:f.brief,phaseNumber:1});const sent=await f.sent(room);await until(()=>sent.round.sent&&f.fake.agents.get(sent.agentId)!.status==='idle',2000);await f.service.done(room,'L1',{archive:false});f.service.reconcileStage(room);
  const notice=c.notices.find(n=>n.id.startsWith('stage-ready-'))!;assert.match(notice.text,/阶段 1 的线都完成了，向主持人汇报并等他明确说继续，再 plan enter/);assert.match(notice.text,/没有主持人明确同意，不进入下一阶段/);assert.equal(c.executionPlan!.active,1);
  const prepared=await f.service.prepareNotice(room,notice);assert.match(prepared.text,/等他明确说继续/);assert.equal(c.executionPlan!.active,1);
 }finally{f.cleanup();}
});
