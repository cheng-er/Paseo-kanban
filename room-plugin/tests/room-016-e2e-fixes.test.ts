import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
import {roomCards} from '../shared/core/room-cards.ts';
import {checkControllerResult} from '../server/controller-result.ts';
import {validateEvents} from '../shared/core/validate.ts';
import {controllerRoomHarness} from './helpers/controller-room-harness.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';
import {reportSummary} from '../shared/core/report-summary.ts';

test('E2E D1: vanished historical folders do not break who; overlapping missing children remain visible',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),gone=path.join(f.home,'gone');
  room.append({event:'line_created',line_id:'L1',n:1,title:'historical',workdir:gone,tier:'照做'});
  assert.deepEqual(f.service.who(f.copy).overlaps,[]);
  assert.equal(f.service.who(f.home).overlaps[0].id,'L1');
  const native=fs.realpathSync.native;
  fs.realpathSync.native=((p:fs.PathLike,...args:unknown[])=>{if(path.resolve(String(p))===gone)throw Object.assign(Error('access denied'),{code:'EACCES'});return (native as Function)(p,...args);}) as typeof native;
  try{assert.throws(()=>f.service.who(f.copy),/access denied/);}finally{fs.realpathSync.native=native;}
 }finally{f.cleanup();}
});

async function stoppedFixture(){
 const f=await controllerFixture();
 try{
  f.fake.responder=()=>({gate:new Promise<void>(()=>{})});
  const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'stop recovery',tier:'照做',brief:f.brief,workdir:f.copy});
  const sent=await f.sent(room);await until(()=>sent.round.sent);
  await f.service.stop(room,'L1');assert.equal(sent.round.phase,'stopped');
  return {...f,room,...sent};
 }catch(error){f.cleanup();throw error;}
}
test('E2E D2: stop then resume sends once to the same round and session',async()=>{
 const f=await stoppedFixture();try{
  const input={requestId:'resume-stopped',roomId:f.room.id,command:'resume',line:'L1',options:{},callerId:null};
  assert.equal((await f.service.command(input)).ok,true);
  await until(()=>!!f.round.resume?.sent);
  assert.equal((await f.service.command(input)).ok,true);
  assert.equal(f.line.rounds.length,1);assert.equal(f.round.agentId,f.agentId);
  const messages=f.fake.agents.get(f.agentId)!.sends;
  assert.equal(messages.length,2);assert.match(f.round.resume!.text,/停止/);assert.doesNotMatch(f.round.resume!.text,/守护进程重启/);
  assert.deepEqual(validateEvents(f.room.events),[]);
 }finally{f.cleanup();}
});
test('E2E D2: stop then restart opens a new round and session',async()=>{
 const f=await stoppedFixture();try{
  await f.service.restart(f.room,'L1');await until(()=>f.line.rounds.length===2&&f.line.rounds[1].sent);
  assert.notEqual(f.line.rounds[1].agentId,f.agentId);assert.equal(f.line.rounds[1].brief,f.brief);
 }finally{f.cleanup();}
});
test('E2E D2: recovery rejects residuals, paused rooms and running sessions',async()=>{
 const f=await stoppedFixture();try{
  f.room.append({event:'processes_found',line_id:'L1',round:1,processes:[],error:'unverified processes'});
  await assert.rejects(f.service.resume(f.room,'L1'),/残留/);
  await assert.rejects(f.service.restart(f.room,'L1'),/残留/);
  f.room.append({event:'processes_found',line_id:'L1',round:1,processes:[]});
  f.room.append({event:'room_pause_changed',paused:true,actor:'host',request_id:'pause'});
  await assert.rejects(f.service.resume(f.room,'L1'),/暂停/);
  f.room.append({event:'room_pause_changed',paused:false,actor:'host',request_id:'unpause'});
  f.fake.agents.get(f.agentId)!.status='running';
  await assert.rejects(f.service.resume(f.room,'L1'),/运行/);
  assert.equal(f.round.resume,null);
 }finally{f.cleanup();}
});

for(const via of ['cli','host'] as const)test(`E2E D6: ${via} completion rejects unfinished lines and pending dispatch, then succeeds`,async()=>{
 const f=await controllerFixture({tasks:true});try{
  const room=await f.service.create(f.spec);let id=0;
  const cmd=(command:string,options:Record<string,string|boolean>)=>f.service.command({requestId:`gate-${++id}`,roomId:room.id,command,line:null,options,callerId:null});
  await cmd('task',{'task-action':'new',title:'gate',steps:'["实施","验证"]'});
  const args={task:'T1',stage:'',revision:1,title:'',reason:''};
  await f.service.hostTask(room,'confirm',args,'confirm');
  const complete=async()=>via==='cli'?cmd('task',{'task-action':'done',task:'T1','skip-rest':true}):f.service.hostTask(room,'done',args,`host-${++id}`).then(()=>({ok:true,error:''}),error=>({ok:false,error:String(error)}));
  await f.service.dispatch(room,{title:'pending',tier:'高风险',brief:f.brief,workdir:f.copy,taskStage:'T1.1'});
  let result=await complete();assert.equal(result.ok,false);assert.match(result.error??'',/待批准/);
  await f.service.decide(room,room.state.controller!.pending[0].id,false,'cancel probe');
  await f.service.dispatch(room,{title:'line',tier:'照做',brief:f.brief,workdir:f.copy,taskStage:'T1.1'});
  const sent=await f.sent(room);await until(()=>sent.round.sent&&f.fake.agents.get(sent.agentId)!.status==='idle');
  result=await complete();assert.equal(result.ok,false);assert.match(result.error??'',/没收尾.*L1/);
  assert.equal(room.state.controller!.tasks![0].status,'active');
  await f.service.done(room,'L1',{archive:false});
  assert.equal((await complete()).ok,true);assert.equal(room.state.controller!.tasks![0].status,'done');
  assert.deepEqual(validateEvents(room.events),[]);
 }finally{f.cleanup();}
});

test('E2E D5/D7: answered question and report card reflect actual content with stable identities',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  room.append({event:'question_asked',question_id:'Q1',n:1,question:'继续吗？',options:[{key:'A',text:'继续'},{key:'B',text:'停止'}],recommend:'A',task_id:null,command_id:'question'});
  const before=roomCards(room.state,room.events).find(c=>c.data.type==='question')!;assert.match(before.data.title,/等你拍板/);
  room.append({event:'question_answered',question_id:'Q1',key:'B',actor:'host',request_id:'answer'});
  const after=roomCards(room.state,room.events).find(c=>c.data.type==='question')!;assert.equal(after.id,before.id);assert.match(after.data.title,/已回答/);assert.doesNotMatch(after.data.title,/等你拍板/);
  await f.service.dispatch(room,{title:'card',tier:'照做',brief:f.brief,workdir:f.copy});
  const report='---\n\nDONE\n回报：已恢复，result 为 recovered，原进程已退出。\n自检退出码: 0';
  room.append({event:'round_checked',line_id:'L1',round:1,checks:[],verdict:null,result_path:f.copy+'/DELIVERY.md',report,elapsed_ms:1});
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='delivery')!;
  assert.match(card.data.text!,/已恢复/);assert.doesNotMatch(card.data.text!,/---|DONE/);assert.equal(room.state.controller!.lines[0].rounds[0].report,report);
 }finally{f.cleanup();}
});

test('E2E D2: stopped lines expose resume and restart on narrow and wide layouts',async()=>{
 const f=await stoppedFixture();try{
  for(const narrow of [true,false]){
   const ui=controllerRoomHarness(buildControllerView(f.room.state,f.room.events,undefined,f.service.health()));
   ui.render(narrow);ui.find('Seg')?.props.onChange('lines');ui.render(narrow);
   const resume=ui.find('Button',p=>p.testID==='resume-L1');assert.ok(resume);await resume.props.onPress();
   assert.deepEqual(JSON.parse(JSON.stringify(ui.calls.at(-1).slice(0,2))),['resume',{line:'L1'}]);
   assert.ok(ui.find('Button',p=>p.testID==='restart-L1'));
  }
 }finally{f.cleanup();}
});

test('E2E D7: summaries retain findings, verdict and Unicode without inventing a result',()=>{
 assert.equal(reportSummary('## 回报\n***\n**BLOCKED**\n问题：缺少输入\n需要用户选择 A 或 B'),'问题：缺少输入\n需要用户选择 A 或 B');
 assert.equal(reportSummary('---\nDONE'),'');
 assert.equal(reportSummary('结论: 不通过\n问题：测试失败'),'结论: 不通过\n问题：测试失败');
 assert.equal(reportSummary('😀'.repeat(181)),'😀'.repeat(179)+'…');
});

for(const role of ['implementation','review'] as const)test(`E2E D3: ${role} checks configured length on raw report and reply, not shortened summary`,async()=>{
 const f=await controllerFixture();try{
  const file=path.join(f.copy,role==='review'?'REVIEW.md':'DELIVERY.md'),last=role==='review'?'结论: 通过':'自检退出码: 0';
  const input={workdir:f.copy,mainDir:f.project,role,startedAt:new Date(0).toISOString(),turnStatus:'idle' as const,mainDigest:null,lastReply:'好'.repeat(201),reportChars:200};
  fs.writeFileSync(file,`## 回报\n${'长'.repeat(201)}\n${last}`);
  let result=await checkControllerResult(input);
  assert.equal(result.checks.find(c=>c.name==='回报长度')?.status,'failed');
  assert.equal(result.checks.find(c=>c.name==='最终回复长度')?.status,'failed');
  assert.match(result.checks.find(c=>c.name==='回报长度')!.detail,/201.*200/);
  fs.writeFileSync(file,`## 回报\n${'😀'.repeat(200)}\n${last}`);
  result=await checkControllerResult({...input,lastReply:'通过'});
  assert.equal(result.checks.find(c=>c.name==='回报长度')?.status,'passed');
  assert.equal(result.checks.find(c=>c.name==='最终回复长度')?.status,'passed');
  fs.writeFileSync(file,`没有回报章节\n${last}`);
  result=await checkControllerResult(input);assert.equal(result.checks.find(c=>c.name==='回报长度')?.status,'failed');
  const legacy=await checkControllerResult({...input,reportChars:undefined});assert.equal(legacy.checks.some(c=>c.name==='回报长度'),false);
 }finally{f.cleanup();}
});

test('E2E D3: report limit is frozen when dispatched, including record replay',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'frozen',tier:'照做',brief:f.brief,workdir:f.copy});
  const {round}=await f.sent(room);
  assert.equal(round.reportChars,200);
  assert.equal(room.events.find(e=>e.event==='round_planned')?.report_chars,200);
  assert.match(round.text,/最终回复.*200/);
  assert.deepEqual(validateEvents(room.events),[]);
 }finally{f.cleanup();}
});

test('E2E D3: actual result notification exposes format failure despite valid exit status',async()=>{
 const f=await controllerFixture();try{
  f.fake.responder=()=>({reply:'回复'.repeat(110)});
  const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'over limit',tier:'照做',brief:f.brief,workdir:f.copy});
  const {line,round,agentId}=await f.sent(room);await until(()=>round.sent&&f.fake.agents.get(agentId)!.status==='idle');
  const file=path.join(f.copy,'DELIVERY.md');fs.writeFileSync(file,'## 回报\n'+'字'.repeat(201)+'\n自检退出码: 0');
  const stamp=new Date(Date.parse(round.startedAt!)+1000);fs.utimesSync(file,stamp,stamp);
  room.state.controller!.rules.policies.reportChars=500;
  await f.service.checkRound(room,line,round,'idle');
  assert.equal(round.checks!.find(c=>c.name==='回报长度')!.status,'failed');
  assert.equal(round.checks!.find(c=>c.name==='最终回复长度')!.status,'failed');
  assert.equal(round.checks!.find(c=>c.name==='末行格式')!.status,'passed');
  const notice=room.state.controller!.notices.find(n=>n.kind==='result')!;
  assert.match(notice.text,/回报长度：不通过/);assert.match(notice.text,/最终回复长度：不通过/);
  assert.ok(notice.text.includes('字'.repeat(201)),'raw report stays visible');
 }finally{f.cleanup();}
});

test('E2E D2: resumed round rejects old file and resets its prior result',async()=>{
 const f=await stoppedFixture();try{
  const file=path.join(f.copy,'DELIVERY.md');fs.writeFileSync(file,'## 回报\n旧结果\n自检退出码: 0');
  const stamp=new Date(Date.parse(f.round.startedAt!)+1);fs.utimesSync(file,stamp,stamp);
  // An earlier completed delivery can have been stopped before a user chooses to continue it.
  f.round.verdict='通过';f.round.report='旧结果';f.round.resultPath=file;
  await new Promise(resolve=>setTimeout(resolve,5));
  f.fake.responder=()=>({reply:'没有更新文件'});
  await f.service.resume(f.room,'L1');assert.equal(f.round.verdict,null);assert.equal(f.round.report,'');
  await until(()=>!!f.round.resume?.sent&&f.fake.agents.get(f.agentId)!.status==='idle');
  await f.service.checkRound(f.room,f.line,f.round,'idle');
  assert.equal(f.round.checks!.find(c=>c.name==='结果文件新鲜')!.status,'failed');
 }finally{f.cleanup();}
});

test('E2E D3: nested report headings cannot conceal extra characters and unread reply stays unverified',async()=>{
 const f=await controllerFixture();try{
  fs.writeFileSync(path.join(f.copy,'DELIVERY.md'),'## 回报\n好\n### 细节\n'+'长'.repeat(201)+'\n自检退出码: 0');
  const result=await checkControllerResult({workdir:f.copy,mainDir:f.project,role:'implementation',startedAt:new Date(0).toISOString(),turnStatus:'idle',mainDigest:null,lastReply:null,reportChars:200});
  assert.equal(result.checks.find(c=>c.name==='回报长度')!.status,'failed');
  assert.equal(result.checks.find(c=>c.name==='最终回复长度')!.status,'unverified');
 }finally{f.cleanup();}
});

test('E2E D3: truncated files cannot pass a length check from a short prefix section',async()=>{
 const f=await controllerFixture();try{
  fs.writeFileSync(path.join(f.copy,'DELIVERY.md'),'## 回报\n短回报\n## 证据\n'+'x'.repeat(70000)+'\n## 回报\n'+'超'.repeat(201)+'\n自检退出码: 0');
  const result=await checkControllerResult({workdir:f.copy,mainDir:f.project,role:'implementation',startedAt:new Date(0).toISOString(),turnStatus:'idle',mainDigest:null,lastReply:'完成',reportChars:200});
  assert.equal(result.checks.find(c=>c.name==='回报长度')!.status,'unverified');
 }finally{f.cleanup();}
});

test('E2E D2/D3: an old result read cannot complete a resumed turn',async()=>{
 const f=await controllerFixture();let release!:()=>void;
 try{
  const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'race',tier:'照做',brief:f.brief,workdir:f.copy});
  const {line,round,agentId}=await f.sent(room);await until(()=>round.sent&&f.fake.agents.get(agentId)!.status==='idle');
  const read=f.fake.readReply.bind(f.fake),gate=new Promise<void>(r=>{release=r;});let entered=false;
  f.fake.readReply=async(...args)=>{const reply=await read(...args);if(!entered){entered=true;await gate;}return reply;};
  const oldCheck=f.service.checkRound(room,line,round,'idle');await until(()=>entered);
  await f.service.stop(room,'L1');f.fake.responder=()=>({reply:'长'.repeat(201)});
  await f.service.resume(room,'L1');await until(()=>!!round.resume?.sent&&f.fake.agents.get(agentId)!.status==='idle');
  const file=path.join(f.copy,'DELIVERY.md');fs.writeFileSync(file,'## 回报\n新的结果\n自检退出码: 0');
  release();await oldCheck;assert.equal(round.checks,null,'old reader must leave the new turn unchecked');
  await f.service.checkRound(room,line,round,'idle');assert.equal(round.checks!.find(c=>c.name==='最终回复长度')!.status,'failed');
 }finally{release?.();f.cleanup();}
});
