import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {until} from './helpers/fake.ts';
import {workspaceHasChanges} from '../server/git-facts.ts';

async function fixture(){
  const f=await controllerFixture({tasks:true});
  f.fake.workspaceActivity=async()=>({terminals:[],scripts:[],paseoOwnedWorktree:true});
  try{
    const room=await f.service.create(f.spec);
    assert.equal((await f.service.command({roomId:room.id,requestId:'vanished-task',callerId:null,line:null,command:'task',options:{'task-action':'new',title:'归档',steps:'["实施"]'}})).ok,true);
    assert.equal((await new ControllerRpc(f.service).act({roomId:room.id,requestId:'vanished-confirm',action:'task',baseSeq:room.state.lastSeq,payload:{op:'confirm',task:'T1',revision:1}})).ok,true);
    assert.equal((await f.service.dispatch(room,{title:'归档线',tier:'照做',brief:f.brief,workdir:f.copy,taskStage:'T1.1'})).ok,true);
    const {line,round,agentId}=await f.sent(room);await until(()=>round.sent&&f.fake.agents.get(agentId)!.status==='idle');
    await f.fake.archive(agentId);
    f.service.sessionArchiver.intend(room,'implementation',line,round,round.workspaceId!,null,'workspace');
    return {...f,room,round,intent:()=>room.state.controller!.archives!.find(a=>a.id==='workspace:'+round.workspaceId)!};
  }catch(error){f.cleanup();throw error;}
}

for(const code of ['ENOENT','ENOTDIR'] as const)test(`0.15.6 R1 vanished workspace ${code} archives successfully`,async()=>{
  const f=await fixture(),native=fs.realpathSync.native;try{
    let cwd=f.copy;
    if(code==='ENOENT'){
      assert.equal(path.dirname(f.copy),f.home);
      fs.rmSync(f.copy,{recursive:true,force:true});
    }else{
      const file=path.join(f.copy,'file');fs.writeFileSync(file,'x');cwd=path.join(file,'sub');
      f.fake.workspaces.get(f.round.workspaceId!)!.cwd=cwd;
      fs.realpathSync.native=((p:fs.PathLike,...rest:unknown[])=>{
        if(path.resolve(String(p))===path.resolve(cwd)){const error:NodeJS.ErrnoException=Error('injected ENOTDIR');error.code='ENOTDIR';throw error;}
        return (native as Function).call(fs.realpathSync,p,...rest);
      }) as typeof native;
    }
    assert.throws(()=>fs.realpathSync.native(cwd),(error:NodeJS.ErrnoException)=>error.code===code);
    await f.service.sessionArchiver.run(f.room);
    assert.deepEqual({status:f.intent().status,reason:f.intent().reason},{status:'success',reason:'宿主接受归档'});
    assert.equal(f.fake.workspaces.get(f.round.workspaceId!)!.archived,true);
  }finally{fs.realpathSync.native=native;f.cleanup();}
});

for(const code of ['ENOENT','ETIMEDOUT','EACCES'] as const)test(`0.15.6 R1 existing workspace Git ${code} stays deferred with exact reason`,async()=>{
  const f=await fixture(),original=childProcess.execFile;
  try{
    assert.equal(fs.statSync(f.copy).isDirectory(),true);
    childProcess.execFile=((_file:unknown,_args:unknown,_options:unknown,callback:Function)=>{
      queueMicrotask(()=>{const error:NodeJS.ErrnoException=Error('injected Git '+code);error.code=code;callback(error,'','');});
      return {stdin:{end(){}}};
    }) as unknown as typeof childProcess.execFile;
    syncBuiltinESMExports();
    await f.service.sessionArchiver.run(f.room);
    assert.deepEqual({status:f.intent().status,reason:f.intent().reason},{status:'deferred',reason:'工作区 Git 读取失败：injected Git '+code});
    assert.equal(f.fake.workspaces.get(f.round.workspaceId!)!.archived,false);
  }finally{childProcess.execFile=original;syncBuiltinESMExports();f.cleanup();}
});

test('0.15.6 R1 workspace path permission errors are not treated as vanished',async()=>{
  const f=await controllerFixture({tasks:true}),native=fs.realpathSync.native;
  try{
    const error:NodeJS.ErrnoException=Error('injected realpath EACCES');error.code='EACCES';
    fs.realpathSync.native=()=>{throw error;};
    await assert.rejects(workspaceHasChanges(f.copy),error);
  }finally{fs.realpathSync.native=native;f.cleanup();}
});

test('0.15.6 R1 workspace deleted during Git read still archives successfully',async()=>{
  const f=await fixture(),original=childProcess.execFile;
  try{
    childProcess.execFile=((_file:unknown,_args:unknown,_options:unknown,callback:Function)=>{
      queueMicrotask(()=>{
        assert.equal(path.dirname(f.copy),f.home);fs.rmSync(f.copy,{recursive:true,force:true});
        const error:NodeJS.ErrnoException=Error('Git cwd disappeared');error.code='ENOENT';callback(error,'','');
      });
      return {stdin:{end(){}}};
    }) as unknown as typeof childProcess.execFile;
    syncBuiltinESMExports();
    await f.service.sessionArchiver.run(f.room);
    assert.deepEqual({status:f.intent().status,reason:f.intent().reason},{status:'success',reason:'宿主接受归档'});
    assert.equal(f.fake.workspaces.get(f.round.workspaceId!)!.archived,true);
  }finally{childProcess.execFile=original;syncBuiltinESMExports();f.cleanup();}
});
