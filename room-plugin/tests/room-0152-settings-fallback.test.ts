import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
import {ControllerEngine} from '../server/controller-engine.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {readSessionPreferences,writeSessionPreferences} from '../server/session-preferences.ts';
import {dataHome} from '../server/config.ts';
import {SESSION_DEFAULTS} from '../shared/core/session-preferences.ts';

/** A real implementation intent that is already deferred when the settings file goes bad. */
async function deferredIntent(f:Awaited<ReturnType<typeof controllerFixture>>){
 const room=await f.service.create(f.spec);
 const out=await f.service.dispatch(room,{title:'归档暂停',tier:'照做',brief:f.brief,workdir:f.copy});
 assert.equal(out.status,'dispatching',out.error);
 const {line,round,agentId}=await f.sent(room);
 await until(()=>f.fake.agents.get(agentId)!.status==='idle');
 const metadata=f.fake.agentMetadata.bind(f.fake);
 f.fake.agentMetadata=async target=>{const m=await metadata(target);return m&&target===agentId?{...m,pendingWork:true}:m;};
 try{await f.service.done(room,line.id,{archive:true});}finally{f.fake.agentMetadata=metadata;}
 const intent=room.state.controller!.archives!.find(a=>a.id==='agent:'+agentId)!;
 assert.equal(intent.status,'deferred');
 return {room,line,round,agentId,intent,file:path.join(dataHome(),'session-prefs.json')};
}

// B03: an unreadable session-prefs.json used to throw inside the per-room engine pass before deliver,
// so host messages and reports stayed queued. Runtime reads fall back to defaults, archives stay off.
test('B03 a corrupt session-prefs file does not stop delivery, never archives, and is reported once',async()=>{
 let now=Date.now();
 const f=await controllerFixture({clock:()=>now});let engine:ControllerEngine|undefined;
 try{
  const room=await f.service.create(f.spec),c=room.state.controller!;
  f.service.queueHost(room,'设置文件坏掉时这条也要送到');
  const file=path.join(dataHome(),'session-prefs.json');
  fs.mkdirSync(dataHome(),{recursive:true});fs.writeFileSync(file,'{"prefsVersion":1,"values":');
  const reported:string[]=[];f.service.reportError=(error:unknown)=>{reported.push(error instanceof Error?error.message:String(error));};
  engine=new ControllerEngine(f.service);
  now+=2000;await engine.tick();now+=2000;await engine.tick();
  assert.equal(c.notices.find(n=>n.kind==='host')!.status,'delivered','the host message still goes out');
  const errors=reported.filter(text=>text.includes('会话管理设置文件读不出'));
  assert.equal(errors.length,1,'one readable error for one cause');
  assert.ok(errors[0]!.includes(file),'the error names the settings file');
  assert.match(errors[0]!,/归档暂停[\s\S]*重新保存/);
  const sent=await f.service.dispatch(room,{title:'设置损坏时派活',tier:'照做',brief:f.brief,workdir:f.copy});
  assert.equal(sent.status,'dispatching',sent.error);
  await until(()=>!!room.state.controller!.lines[0]?.rounds[0]?.agentId);
  const line=room.state.controller!.lines[0],before=room.events.length;
  f.service.sessionArchiver.collect(room);
  f.service.sessionArchiver.implementation(room,line,true);
  f.service.sessionArchiver.controller(room,true);
  assert.equal(room.events.slice(before).filter(e=>e.event==='session_archive_intended').length,0,'the default-on archive switches stay off');
  assert.throws(()=>readSessionPreferences(),/JSON|Unexpected|设置/,'the settings page still sees the error');
  assert.throws(()=>writeSessionPreferences(SESSION_DEFAULTS,0),/JSON|Unexpected|设置/,'saving still surfaces the error');
  fs.writeFileSync(file,JSON.stringify({prefsVersion:1,values:SESSION_DEFAULTS}));
  f.service.sessionArchiver.implementation(room,line,true);
  assert.equal(room.events.filter(e=>e.event==='session_archive_intended').length,1,'readable settings: the archive switch applies again');
 }finally{await engine?.stop();f.cleanup();}
});

test('B03/R01 a corrupt settings file pauses an existing deferred intent, its workspace intent, and retry',async()=>{
 const f=await controllerFixture();
 try{
  const {room,agentId,intent,file}=await deferredIntent(f);
  fs.mkdirSync(dataHome(),{recursive:true});fs.writeFileSync(file,'{"prefsVersion":1,"values":');
  f.service.queueHost(room,'设置坏了也要送达');
  const before=room.events.length,reason=intent.reason;
  await f.service.sessionArchiver.run(room);
  const added=room.events.slice(before);
  assert.equal(f.fake.agents.get(agentId)!.archivedAt,null,'暂停期间不得归档已有意图');
  assert.equal(added.filter(e=>e.event==='session_archive_intended').length,0,'不得生成新的工作区归档意图');
  assert.equal(added.filter(e=>e.event==='session_archive_finished').length,0,'不得改记意图结果');
  assert.equal(intent.status,'deferred');assert.equal(intent.reason,reason);
  const retryBefore=room.events.length;
  await assert.rejects(f.service.sessionArchiver.retry(room,intent.id,'r2-retry'),/会话管理设置文件读不出[\s\S]*归档暂停/);
  assert.equal(room.events.length,retryBefore,'retry 在暂停时不得追加 session_archive_retried');
  assert.equal(intent.status,'deferred');
  fs.writeFileSync(file,JSON.stringify({prefsVersion:1,values:SESSION_DEFAULTS}));
  await f.service.sessionArchiver.run(room);
  assert.ok(f.fake.agents.get(agentId)!.archivedAt,'设置恢复后照常归档');
  assert.equal(intent.status,'success');
 }finally{f.cleanup();}
});

test('B03/R01 a closed room with an unfinished intent also pauses until the settings recover',async()=>{
 const f=await controllerFixture();
 try{
  const {room,agentId,intent,file}=await deferredIntent(f);
  fs.writeFileSync(file,'{');
  const before=room.events.length;
  await f.service.finishRoom(room,false);
  assert.ok(room.state.closed);
  assert.equal(f.fake.agents.get(agentId)!.archivedAt,null,'已结束房间的已有意图也暂停');
  assert.equal(intent.status,'deferred');
  assert.equal(room.events.slice(before).filter(e=>e.event==='session_archive_intended').length,0,'结束房间不得换个方式生成归档意图');
  fs.writeFileSync(file,JSON.stringify({prefsVersion:1,values:SESSION_DEFAULTS}));
  await f.service.sessionArchiver.run(room);
  assert.ok(f.fake.agents.get(agentId)!.archivedAt,'设置恢复后已结束房间照常归档');
  assert.equal(intent.status,'success');
 }finally{f.cleanup();}
});

test('B03/R02 a manual archive-line fails while settings are unreadable, then the same request runs after repair',async()=>{
 const f=await controllerFixture();
 try{
  const room=await f.service.create(f.spec);
  const out=await f.service.dispatch(room,{title:'手动归档',tier:'照做',brief:f.brief,workdir:f.copy});
  assert.equal(out.status,'dispatching',out.error);
  const {line,round}=await f.sent(room);await until(()=>f.fake.agents.get(round.agentId!)!.status==='idle');
  await f.service.done(room,line.id,{archive:false});
  const file=path.join(dataHome(),'session-prefs.json');fs.mkdirSync(dataHome(),{recursive:true});fs.writeFileSync(file,'{');
  const rpc=new ControllerRpc(f.service),request={requestId:'r3-manual-archive',roomId:room.id,action:'archive-line' as const,baseSeq:room.state.lastSeq,payload:{line:line.id}};
  const broken=await rpc.act(request);
  assert.equal(broken.ok,false,'读不出设置时手动归档必须失败');
  assert.ok(broken.error!.includes(file),'错误要含设置文件路径');
  assert.match(broken.error!,/归档暂停/);
  assert.equal(room.events.some(e=>e.event==='controller_rpc_completed'&&e.request_id===request.requestId),false,'失败不得留下成功回执');
  assert.equal(f.fake.agents.get(round.agentId!)!.archivedAt,null);
  fs.writeFileSync(file,JSON.stringify({prefsVersion:1,values:SESSION_DEFAULTS}));
  const repeat=await rpc.act(request);
  assert.equal(repeat.ok,true,repeat.error??undefined);
  assert.ok(f.fake.agents.get(round.agentId!)!.archivedAt,'设置恢复后同一个 requestId 真正执行');
  assert.ok(room.events.some(e=>e.event==='controller_rpc_completed'&&e.request_id===request.requestId));
 }finally{f.cleanup();}
});

test('B03/R02 archive-line still succeeds normally, and done/finish still complete while settings are unreadable',async()=>{
 const healthy=await controllerFixture();
 try{
  const room=await healthy.service.create(healthy.spec);
  const out=await healthy.service.dispatch(room,{title:'正常归档',tier:'照做',brief:healthy.brief,workdir:healthy.copy});
  assert.equal(out.status,'dispatching',out.error);
  const {line,round}=await healthy.sent(room);await until(()=>healthy.fake.agents.get(round.agentId!)!.status==='idle');
  await healthy.service.done(room,line.id,{archive:false});
  const ok=await new ControllerRpc(healthy.service).act({requestId:'r3-manual-healthy',roomId:room.id,action:'archive-line',baseSeq:room.state.lastSeq,payload:{line:line.id}});
  assert.equal(ok.ok,true,ok.error??undefined);
  assert.ok(healthy.fake.agents.get(round.agentId!)!.archivedAt,'正常设置下手动归档照常执行');
 }finally{healthy.cleanup();}
 const f=await controllerFixture();
 try{
  const room=await f.service.create(f.spec);
  const out=await f.service.dispatch(room,{title:'坏设置收尾',tier:'照做',brief:f.brief,workdir:f.copy});
  assert.equal(out.status,'dispatching',out.error);
  const {line,round}=await f.sent(room);await until(()=>f.fake.agents.get(round.agentId!)!.status==='idle');
  fs.mkdirSync(dataHome(),{recursive:true});fs.writeFileSync(path.join(dataHome(),'session-prefs.json'),'{');
  await f.service.done(room,line.id,{archive:true});
  assert.equal(line.done,true,'设置坏时 done 仍完成');
  assert.equal(f.fake.agents.get(round.agentId!)!.archivedAt,null,'done 不被归档暂停卡住，只是不归档');
  await f.service.finishRoom(room,false);
  assert.ok(room.state.closed,'设置坏时 finish 仍完成');
  assert.equal(f.fake.agents.get(round.agentId!)!.archivedAt,null);
 }finally{f.cleanup();}
});
