import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { ControllerService } from '../server/controller.ts';
import { Room, RoomStore } from '../server/store.ts';

test('T701 ordinary status is pure and command-id queries still return the original receipt', async () => {
  const f=await controllerFixture();try{
    const room=await f.service.create(f.spec),seq=room.state.lastSeq;
    const result=await f.service.command({requestId:'status-read',roomId:room.id,command:'status',line:null,callerId:room.state.controller!.agentId,options:{}});
    assert.equal(result.ok,true);assert.equal(room.state.lastSeq,seq);assert.equal(f.fake.log.filter(s=>s.startsWith('send ')).length,0);
    assert.equal((await f.service.command({requestId:'query-read',roomId:room.id,command:'status',line:null,callerId:null,options:{},queryId:'missing-command'})).status,'not_found');
    assert.equal(room.state.lastSeq,seq);
  }finally{f.cleanup();}
});

test('T701/R05 crash after checked fsync repairs one notice on startup and repeated periodic scans', async()=>{
  let now=Date.now();const f=await controllerFixture({clock:()=>now});try{
    f.fake.responder=()=>({gate:new Promise(()=>{})});
    const room=await f.service.create(f.spec),out=await f.service.dispatch(room,{title:'result',tier:'标准',brief:f.brief,workdir:f.copy});
    const impl=await f.sent(room);const line=impl.line,round=impl.round;
    f.service.notifyRound=()=>{throw Error('crash between checked and queued');};
    await assert.rejects(f.service.checkRound(room,line,round,'unverified'),/crash between/);
    assert.ok(round.checks);assert.equal(room.state.controller!.notices.filter(n=>n.kind==='result').length,0);
    const store=new RoomStore(()=>{});store.loadAll(()=>{});
    const reloaded=store.get(room.id)!;
    const service=new ControllerService({adapter:f.fake,store,catalog:f.catalog,commandPath:f.service.commandPath,tierSettings:f.service.tierSettings,clock:()=>now});
    await service.restore();service.repairNotices(reloaded);service.repairNotices(reloaded);
    assert.equal(reloaded.state.controller!.notices.filter(n=>n.kind==='result').length,1);
    const controller=reloaded.state.controller!.agentId!;f.fake.observed.add(controller);
    await service.deliver(reloaded);now+=2000;await service.deliver(reloaded);await service.deliver(reloaded);
    assert.equal(f.fake.agents.get(controller)!.sends.length,1);assert.equal(f.fake.readCalls.length,0);
    assert.ok(impl.agentId);
    store.close();
  }finally{f.cleanup();}
});

test('T701 two processes cannot append the same room',async()=>{
  const f=await controllerFixture();try{
    const room=await f.service.create(f.spec),seq=room.state.lastSeq;
    const source=`import {Room,readJsonl} from ${JSON.stringify(new URL('../server/store.ts',import.meta.url).href)};const dir=process.argv[1];const r=new Room(dir,readJsonl(dir+'/room.jsonl').events,()=>{});console.log(JSON.stringify({reason:r.readOnlyReason}));try{r.append({event:'controller_intro_reset',reason:'foreign writer'});process.exitCode=3;}catch{r.close();}`;
    const child=spawnSync(process.execPath,['--input-type=module','-e',source,room.recordDir],{encoding:'utf8',windowsHide:true,timeout:10000});
    assert.equal(child.status,0,child.stderr);assert.match(JSON.parse(child.stdout).reason,/写锁/);assert.equal(room.state.lastSeq,seq);
  }finally{f.cleanup();}
});

test('T701/R05 interrupted facts also repair once, without reading any session timeline',async()=>{
  const f=await controllerFixture();try{
    f.fake.responder=()=>({gate:new Promise(()=>{})});
    const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'interrupted',tier:'标准',brief:f.brief,workdir:f.copy});
    room.append({event:'round_interrupted',line_id:'L1',round:1,action:'daemon interrupted',elapsed_ms:100});
    f.service.repairNotices(room);f.service.repairNotices(room);
    assert.equal(room.state.controller!.notices.filter(n=>n.kind==='interrupted').length,1);
    assert.equal(f.fake.readCalls.length,0);
  }finally{f.cleanup();}
});

test('T701/S03 short writes finish the UTF-8 line before advancing state',async()=>{
  const f=await controllerFixture();const original=fs.writeSync;try{
    const room=await f.service.create(f.spec);let calls=0;
    fs.writeSync=((fd:number,buffer:Buffer,offset:number,length:number)=>{calls++;return original(fd,buffer,offset,Math.min(length,7));}) as typeof fs.writeSync;
    room.append({event:'controller_intro_reset',reason:'短写测试：中文完整落盘'});
    assert.ok(calls>1);assert.equal(JSON.parse(fs.readFileSync(room.jsonlPath,'utf8').trim().split('\n').at(-1)!).reason,'短写测试：中文完整落盘');
  }finally{fs.writeSync=original;f.cleanup();}
});

test('T701 ledger write failure makes room read-only before any new provider side effect',async()=>{
  const f=await controllerFixture();const original=fs.fsyncSync;try{
    const room=await f.service.create(f.spec),count=f.fake.createInputs.length;
    fs.fsyncSync=()=>{throw Error('injected disk failure');};
    assert.throws(()=>room.append({event:'controller_intro_reset',reason:'disk fault'}),/disk failure/);
    fs.fsyncSync=original;
    assert.match(room.readOnlyReason!,/账本或派生文件写失败（injected disk failure）/);
    assert.match(room.readOnlyReason!,/paseo plugin reload discussion-room/);
    await assert.rejects(f.service.dispatch(room,{title:'blocked',tier:'标准',brief:f.brief,workdir:f.copy}),/只读/);
    assert.equal(f.fake.createInputs.length,count);
  }finally{fs.fsyncSync=original;f.cleanup();}
});

test('T701 unknown events and future schema/protocol keep a readable room but prohibit appends',async()=>{
  for(const future of [{event:'future_room_event'}, {schema_version:99}, {event_version:2}, {protocol:'controller-99'}]){
    const f=await controllerFixture();try{
      const room=await f.service.create(f.spec),events=structuredClone(room.events);
      if('protocol' in future)Object.assign(events[0],future);
      else events.push({...events.at(-1)!,event:'controller_intro_reset',reason:'future',seq:events.length+1,...future} as any);
      const reloaded=new Room(room.recordDir,events,()=>{});
      assert.ok(reloaded.readOnlyReason);assert.throws(()=>reloaded.append({event:'controller_intro_reset',reason:'unsafe'}),/只读/);
      reloaded.close();
    }finally{f.cleanup();}
  }
});

test('T701 controller binding is refused while a notification send is in flight',async()=>{
  let now=Date.now();const f=await controllerFixture({clock:()=>now});try{
    const room=await f.service.create(f.spec),controller=room.state.controller!.agentId!;
    const other=await f.fake.createAgent({provider:'claude',model:'haiku',thinking:null,mode:'bypassPermissions',cwd:f.project,title:'replacement',env:{},idempotencyKey:'replacement',workspaceId:f.spec.workspaceId});
    f.fake.observed.add(controller);f.service.queueHost(room,'send test');
    await f.service.deliver(room);now+=2000;
    let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(r=>release=r),started=new Promise<void>(r=>entered=r);
    const original=f.fake.send.bind(f.fake);f.fake.send=async(...args)=>{entered();await gate;return original(...args);};
    const sending=f.service.deliver(room);await started;
    await assert.rejects(f.service.bind(room,other,f.spec.workspaceId,false),/送达.*不能换总控/);
    assert.equal(room.state.controller!.agentId,controller);release();await sending;
  }finally{f.cleanup();}
});
