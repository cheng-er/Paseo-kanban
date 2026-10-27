import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {until} from './helpers/fake.ts';
import {PaseoAdapter} from '../server/adapter/paseo.ts';
import type {WorkerConnection} from '../server/adapter/connection.ts';

for(const kind of ['terminal','script','failure','empty','dirty','git-failure','ordinary-dirty','description-failure'] as const)test(`0.15.6 workspace archive checks ${kind} and retains O07 retry rules`,async()=>{
  let now=Date.now();const f=await controllerFixture({tasks:true,clock:()=>now});try{
    const room=await f.service.create(f.spec);
    await f.service.command({roomId:room.id,requestId:'archive-task',callerId:null,line:null,command:'task',options:{'task-action':'new',title:'归档',steps:'["实施"]'}});
    await new ControllerRpc(f.service).act({roomId:room.id,requestId:'archive-confirm',action:'task',baseSeq:room.state.lastSeq,payload:{op:'confirm',task:'T1',revision:1}});
    await f.service.dispatch(room,{title:'归档线',tier:'照做',brief:f.brief,workdir:f.copy,taskStage:'T1.1'});
    const {line,round,agentId}=await f.sent(room);await until(()=>f.fake.agents.get(agentId)!.status==='idle');
    const dirty=path.join(f.copy,'uncommitted.txt');
    if(kind==='dirty'||kind==='ordinary-dirty'){execFileSync('git',['init',f.copy],{windowsHide:true,stdio:'pipe'});fs.writeFileSync(dirty,'keep this work');}
    if(kind==='git-failure')fs.writeFileSync(path.join(f.copy,'.git'),'invalid gitfile');
    let checks=0,cleared=false;
    f.fake.workspaceActivity=async()=>{checks++;if((kind==='failure'||kind==='description-failure')&&!cleared)throw Error('list unavailable');return {paseoOwnedWorktree:kind!=='ordinary-dirty',terminals:kind==='terminal'&&!cleared?[{id:'terminal'}]:[],scripts:kind==='script'&&!cleared?[{name:'dev',running:true}]:[{name:'stopped',running:false}]};};
    await f.service.done(room,line.id);await f.service.sessionArchiver.run(room);
    const intent=room.state.controller!.archives!.find(a=>a.id==='workspace:'+round.workspaceId)!;
    assert.ok(intent);assert.equal(intent.status,['empty','ordinary-dirty'].includes(kind)?'success':'deferred');
    if(!['empty','ordinary-dirty'].includes(kind)){
      if(kind==='git-failure')assert.match(intent.reason!,/^工作区 Git 读取失败：/);
      else assert.equal(intent.reason,kind==='terminal'?'工作区还有终端开着，先不归档':kind==='script'?'工作区还有脚本在跑，先不归档':kind==='dirty'?'工作区里还有未提交的改动，先不归档':'工作区终端或脚本读取失败：list unavailable');
      assert.equal(f.fake.workspaces.get(round.workspaceId!)!.archived,false);
      const previous=checks;await f.service.sessionArchiver.run(room);assert.equal(checks,previous,'backoff skips repeated reads');
      cleared=true;if(kind==='dirty')fs.unlinkSync(dirty);if(kind==='git-failure')fs.unlinkSync(path.join(f.copy,'.git'));
      room.append({event:'controller_activity_observed',agent_id:room.state.controller!.agentId!,at:new Date().toISOString()});
      if(kind==='dirty'||kind==='git-failure'){
        await f.service.sessionArchiver.run(room);assert.equal(intent.status,'deferred','Git result stays cached across new events');now+=60*60000+1;
      }
      await f.service.sessionArchiver.run(room);assert.equal(intent.status,'success');
    }
    assert.equal(f.fake.workspaces.get(round.workspaceId!)!.archived,true);
  }finally{f.cleanup();}
});

test('0.15.6 adapter reads workspace-owned terminals and script lifecycle via public SDK',async()=>{
  const calls:any[]=[],adapter=new PaseoAdapter({api:{terminals:{list:async(options:any)=>{calls.push(options);return {entries:[{id:'open',workspaceId:'ws'},{id:'other',workspaceId:'other'}]};}},workspaces:{ref:(id:string)=>({refresh:async()=>{calls.push(id);return {workspaceKind:'directory',scripts:[{scriptName:'dev',lifecycle:'running'},{scriptName:'build',lifecycle:'stopped'}]};}})}}} as unknown as WorkerConnection);
  assert.deepEqual(await adapter.workspaceActivity('ws'),{paseoOwnedWorktree:false,terminals:[{id:'open'}],scripts:[{name:'dev',running:true},{name:'build',running:false}]});
  assert.deepEqual(calls,[{workspaceId:'ws'},'ws']);
});

for(const source of ['terminals','scripts','missing'] as const)test(`0.15.6 adapter surfaces ${source} read failures`,async()=>{
  const adapter=new PaseoAdapter({api:{terminals:{list:async()=>{if(source==='terminals')throw Error('terminal failure');return {entries:[]};}},workspaces:{ref:()=>({refresh:async()=>{if(source==='scripts')throw Error('script failure');return null;}})}}} as unknown as WorkerConnection);
  await assert.rejects(adapter.workspaceActivity('ws'),source==='missing'?/工作区不存在/:/failure/);
});

for(const [description,expected] of [[{gitRuntime:{isPaseoOwnedWorktree:true},workspaceKind:'directory'},true],[{gitRuntime:{isPaseoOwnedWorktree:false},workspaceKind:'worktree'},false],[{workspaceKind:'worktree'},true],[{workspaceKind:'local_checkout'},false]] as const)test('0.16.0 fix B02 host backing ownership '+JSON.stringify(description),async()=>{
 const adapter=new PaseoAdapter({api:{terminals:{list:async()=>({entries:[]})},workspaces:{ref:()=>({refresh:async()=>({...description,scripts:[]})})}}} as unknown as WorkerConnection);
 assert.equal((await adapter.workspaceActivity('ws')).paseoOwnedWorktree,expected);
});
test('0.16.0 fix B02 unreadable workspace description is not a nonowned directory',async()=>{
 const adapter=new PaseoAdapter({api:{terminals:{list:async()=>({entries:[]})},workspaces:{ref:()=>({refresh:async()=>({scripts:[]})})}}} as unknown as WorkerConnection);
 await assert.rejects(adapter.workspaceActivity('ws'),/工作区归属描述不可用/);
});
