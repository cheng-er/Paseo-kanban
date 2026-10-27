import test from 'node:test';import assert from 'node:assert/strict';import {controllerFixture} from './helpers/controller-fixture.ts';import {silenceCandidate,silenceMessage} from '../shared/core/controller-silence.ts';
test('T760 controller silence uses actual start/activity and only busy reports cross the configured threshold',()=>{
 const base={agentId:'a',live:true,status:'running',startedAt:new Date(0).toISOString(),queued:2,minutes:10,now:599999};assert.equal(silenceCandidate(base),null);const s=silenceCandidate({...base,now:600001})!;assert.match(silenceMessage(s,2,600001),/10 分钟.*2 条/);assert.equal(silenceCandidate({...base,now:600001,queued:0}),null);assert.equal(silenceCandidate({...base,now:600001,lastActivity:new Date(500000).toISOString()}),null);assert.equal(silenceCandidate({...base,now:0,status:'error'})?.reason,'error');
});
test('T760 completion-marker crash retries only the marker and concurrent requests do not cancel the new reply',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec),id=room.state.controller!.agentId!;
  f.fake.nativeSend(id,'original',{gate:new Promise<void>(()=>{})});
  f.fake.responder=()=>({gate:new Promise<void>(()=>{})});
  room.append({event:'notice_queued',notice_id:'crash-result',message_id:'crash-result-id',line_id:null,round:null,kind:'result',text:'crash-result'});
  const append=room.append.bind(room);let crash=true;
  room.append=((event:any)=>{if(crash&&event.event==='controller_restart_completed'){crash=false;throw Error('test marker crash');}return append(event);}) as typeof room.append;
  await assert.rejects(f.service.restartController(room,'crash-restart',0,true,room.state.lastSeq),/test marker crash/);
  assert.ok(room.events.some(e=>e.event==='notice_delivered'&&e.request_id==='crash-restart'));
  const cancels=f.fake.log.filter(x=>x===`cancel ${id}`).length;
  await Promise.all([f.service.restartController(room,'crash-restart',0,true,room.state.lastSeq),f.service.restartController(room,'crash-restart',0,true,room.state.lastSeq)]);
  assert.equal(f.fake.log.filter(x=>x===`cancel ${id}`).length,cancels);
  assert.equal(room.events.filter(e=>e.event==='controller_restart_completed'&&e.request_id==='crash-restart').length,1);
  assert.equal(f.fake.agents.get(id)!.timeline.filter(x=>x.type==='user_message'&&x.text?.includes('crash-result')).length,1);
 }finally{f.cleanup();}
});
test('T760 restarting cancels the original controller only, merges reports once and preserves implementation sessions',async()=>{
 let now=0;const f=await controllerFixture({clock:()=>now});try{const room=await f.service.create(f.spec),id=room.state.controller!.agentId!,task=await f.service.dispatch(room,{title:'unchanged',tier:'照做',brief:f.brief,workdir:f.copy});const impl=await f.sent(room);let release!:()=>void;f.fake.responder=a=>a.id===id?{gate:new Promise<void>(r=>{release=r;})}:{reply:'done'};f.fake.nativeSend(id,'long',{gate:new Promise<void>(()=>{})});room.append({event:'notice_queued',notice_id:'report-one',message_id:'dr-report-one',line_id:null,round:null,kind:'result',text:'result one'});room.append({event:'notice_queued',notice_id:'report-two',message_id:'dr-report-two',line_id:null,round:null,kind:'result',text:'result two'});f.service.reconcileControllerSilence(room,await f.fake.listAgents());now=660000;f.service.reconcileControllerSilence(room,await f.fake.listAgents());assert.ok(room.state.controller!.silence?.banner);const creations=f.fake.agents.size,sends=f.fake.agents.get(impl.agentId)!.sends.length;await f.service.restartController(room,'restart-test',0,true,room.state.lastSeq);assert.equal(f.fake.agents.size,creations);assert.equal(f.fake.agents.get(impl.agentId)!.sends.length,sends);assert.equal(f.fake.log.filter(x=>x===`cancel ${id}`).length,1);assert.equal(room.state.controller!.notices.filter(n=>n.kind==='result'&&n.status==='delivered').length,2);await f.service.restartController(room,'restart-test',0,true,room.state.lastSeq);assert.equal(f.fake.log.filter(x=>x===`cancel ${id}`).length,1);assert.equal(f.fake.agents.get(id)!.timeline.filter(x=>x.type==='user_message'&&x.text?.includes('result one')).length,1);release?.();}finally{f.cleanup();}
});
test('T760 an open controller that has not run a turn this daemon boot is online, a closed one is offline',async()=>{
 // Real-machine finding 2026-10-08: the adapter reports status 'closed' for any session without an observed turn this boot, so a brand-new or idle-after-restart controller showed the offline banner.
 let now=0;const f=await controllerFixture({clock:()=>now});try{const room=await f.service.create(f.spec),id=room.state.controller!.agentId!;
  const brief=(rawStatus:string)=>new Map([[id,{id,status:'closed',rawStatus,live:false,provider:'claude',title:null,archivedAt:null,pendingPermissions:[]} as any]]);
  f.service.reconcileControllerSilence(room,brief('idle'));now=3600000;f.service.reconcileControllerSilence(room,brief('idle'));
  assert.equal(room.state.controller!.silence?.status,'idle');assert.equal(room.state.controller!.silence?.banner,null);assert.ok(!room.events.some(e=>e.event==='controller_banner_shown'));
  f.service.reconcileControllerSilence(room,brief('closed'));assert.equal((room.state.controller!.silence as any)?.banner?.reason,'offline');
 }finally{f.cleanup();}
});
