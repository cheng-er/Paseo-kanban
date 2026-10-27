import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import childProcess,{execFileSync,spawnSync} from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import type {PluginServerContext} from '@getpaseo/plugin/server';
import {PROVIDER_CAPABILITIES,ProviderEventSchema,type ProviderEvent,type ProviderSessionConfig} from '@getpaseo/plugin/server/provider';
import contribute,{createConnection,TEST_HOME} from './index.server.ts';

const base='D:\\work\\_room-test\\fake-e2e';
const config=(cwd:string):ProviderSessionConfig=>({cwd,env:{},mcpServers:{},settings:{},persist:true});
function harness(){
  const connection=createConnection(PROVIDER_CAPABILITIES),events:ProviderEvent[]=[];
  connection.onEvent(event=>{ProviderEventSchema.parse(event);events.push(event);});
  const send=connection.send.bind(connection);
  const prompt=(text:string,id=randomUUID())=>send({type:'session.prompt',sessionId:'s',prompt:{clientMessageId:id,delivery:'auto',input:{type:'message',content:[{type:'text',text}]}}});
  const until=async(predicate:()=>boolean)=>{const end=Date.now()+4000;while(!predicate()){assert.ok(Date.now()<end,JSON.stringify(events));await new Promise(r=>setTimeout(r,10));}};
  const ended=()=>until(()=>events.some(e=>e.type==='session.turn'&&e.state!=='started'));
  return {connection,events,send,prompt,until,ended};
}
test('安全闸：错 home、无标记和错标记均不注册；规范化正确 home 才注册',t=>{
  const original=process.env.PASEO_HOME,registered:unknown[]=[],logs:string[]=[];
  const server={registerProvider:(provider:unknown)=>{registered.push(provider);}} as unknown as PluginServerContext;
  t.mock.method(console,'log',(text:string)=>logs.push(text));
  try{
    for(const home of [undefined,'D:\\work\\_room-test\\fake-e2e']){
      if(home===undefined)delete process.env.PASEO_HOME;else process.env.PASEO_HOME=home;
      contribute(server);assert.equal(registered.length,0);
    }
    process.env.PASEO_HOME=TEST_HOME;
    const read=t.mock.method(fs,'readFileSync',()=>{throw Object.assign(Error('absent'),{code:'ENOENT'});});
    contribute(server);assert.equal(registered.length,0);
    read.mock.mockImplementation((()=> 'wrong') as unknown as typeof fs.readFileSync);contribute(server);assert.equal(registered.length,0);
    read.mock.mockImplementation((()=> 'room-fake-provider-v1\n') as unknown as typeof fs.readFileSync);
    process.env.PASEO_HOME=TEST_HOME.toUpperCase()+'\\';contribute(server);assert.equal(registered.length,1);
    assert.equal(logs.length,4);
  }finally{if(original===undefined)delete process.env.PASEO_HOME;else process.env.PASEO_HOME=original;}
});
test('端到端入口：错误 home 或端口在连接前退出',()=>{
  const script=path.resolve(import.meta.dirname,'../../tools/e2e-fake.mjs');
  const run=(args:string[],home:string)=>spawnSync(process.execPath,[...args,script],{env:{...process.env,PASEO_HOME:home},encoding:'utf8',windowsHide:true,timeout:10000});
  const wrongHome=run([],base);assert.equal(wrongHome.status,1);assert.match(wrongHome.stderr,/PASEO_HOME 必须是/);
  const dir=path.join(base,'guard-'+randomUUID());fs.mkdirSync(dir,{recursive:true});
  try{
    const preload=path.join(dir,'preload.mjs');
    fs.writeFileSync(preload,`import fs from 'node:fs';import path from 'node:path';const read=fs.readFileSync;fs.readFileSync=function(file,...args){if(typeof file==='string'&&path.resolve(file).toLowerCase()===path.resolve(${JSON.stringify(path.join(TEST_HOME,'config.json'))}).toLowerCase())return JSON.stringify({daemon:{listen:'127.0.0.1:7020'}});return read.call(this,file,...args);};\n`);
    const wrongPort=run(['--import',pathToFileURL(preload).href],TEST_HOME);assert.equal(wrongPort.status,1);assert.match(wrongPort.stderr,/拒绝连接：目标必须是 ws:\/\/127\.0\.0\.1:7019\/ws/);
  }finally{assert.ok(path.resolve(dir).startsWith(path.resolve(base)+path.sep));fs.rmSync(dir,{recursive:true,force:true});}
});
test('协议：catalog/configure/持久化/无指令/归档关闭都产生合法事件',async()=>{
  const h=harness();
  try{
    await h.send({type:'catalog',requestId:'catalog'});
    await h.send({type:'sessions',requestId:'sessions'});
    await h.send({type:'session.open',requestId:'open',sessionId:'s',config:config(base),history:'replay'});
    await h.send({type:'session.configure',requestId:'configure',sessionId:'s',changes:{model:'roomfake-model',mode:'bypass',thinkingOption:null,settings:{}}});
    await h.prompt('普通总控消息');await h.ended();
    assert.ok(h.events.some(e=>e.type==='timeline.item'&&e.item.type==='assistant_message'&&e.item.text==='收到'));
    const opened=h.events.find(e=>e.type==='session.opened');assert.ok(opened?.persistence);
    for(const type of ['session.archive','session.unarchive'] as const)await h.send({type,requestId:type,persistence:opened.persistence});
    await h.send({type:'session.close',requestId:'close',sessionId:'s'});
    await h.until(()=>h.events.some(e=>e.type==='session.closed'));
    assert.ok(h.events.some(e=>e.type==='session.closed'));
  }finally{await h.connection.close();}
});
test('权限：批准才继续；拒绝不执行后续；sleep 可中断；crash 失败',async()=>{
  const h=harness();
  try{
    await h.send({type:'session.open',requestId:'open',sessionId:'s',config:config(base),history:'skip'});
    await h.prompt('FAKE: say 前\nFAKE: permission\nFAKE: say 后');
    await h.until(()=>h.events.some(e=>e.type==='session.permission'));
    assert.ok(!h.events.some(e=>e.type==='session.turn'&&e.state==='completed'));
    let permission=h.events.find(e=>e.type==='session.permission')!;
    await h.send({type:'session.permission',sessionId:'s',permissionId:permission.request.id,response:{behavior:'allow'}});await h.ended();
    assert.ok(h.events.some(e=>e.type==='timeline.item'&&e.item.type==='assistant_message'&&e.item.text==='后'));
    h.events.length=0;await h.prompt('FAKE: permission\nFAKE: say 不应出现');
    await h.until(()=>h.events.some(e=>e.type==='session.permission'));permission=h.events.find(e=>e.type==='session.permission')!;
    await h.send({type:'session.permission',sessionId:'s',permissionId:permission.request.id,response:{behavior:'deny'}});await h.ended();
    assert.ok(!h.events.some(e=>e.type==='timeline.item'&&e.item.type==='assistant_message'&&e.item.text==='不应出现'));
    h.events.length=0;await h.prompt('FAKE: sleep 30');await new Promise(r=>setTimeout(r,200));
    await h.send({type:'session.interrupt',requestId:'interrupt',sessionId:'s'});await h.ended();
    assert.ok(h.events.some(e=>e.type==='session.turn'&&e.state==='canceled'));
    h.events.length=0;await h.prompt('FAKE: crash');await h.ended();
    assert.ok(h.events.some(e=>e.type==='session.turn'&&e.state==='failed'&&e.error?.code==='ROOMFAKE_ERROR'));
  }finally{await h.connection.close();}
});
test('结果：交付末行退出码；终验首行完整 Git 事实；写报告不改变 Git 状态',async()=>{
  const dir=path.join(base,'unit-'+randomUUID());fs.mkdirSync(dir,{recursive:true});
  const git=(args:string[])=>execFileSync('git',['-c','core.autocrlf=false','-C',dir,...args],{encoding:'utf8',windowsHide:true}).trim();
  const h=harness();
  try{
    git(['init','--quiet']);fs.writeFileSync(path.join(dir,'fixture.txt'),'fixture\n');git(['add','fixture.txt']);git(['-c','user.name=Room Fake','-c','user.email=roomfake@invalid.local','commit','--quiet','-m','fixture']);
    await h.send({type:'session.open',requestId:'open',sessionId:'s',config:config(dir),history:'skip'});
    await h.prompt('FAKE: deliver 1');await h.ended();assert.match(fs.readFileSync(path.join(dir,'DELIVERY.md'),'utf8'),/\n自检退出码: 1\n$/);
    h.events.length=0;const head=git(['rev-parse','HEAD']);
    await h.prompt('FAKE: review 不通过\n首行「验收对象：L7 @ <完整对象号>，git status 干净/不干净」');await h.ended();
    assert.match(fs.readFileSync(path.join(dir,'REVIEW.md'),'utf8'),new RegExp('^验收对象：L7 @ '+head+'，git status 干净\\n'));
    assert.match(fs.readFileSync(path.join(dir,'REVIEW.md'),'utf8'),/\n结论: 不通过\n$/);assert.equal(git(['status','--porcelain']),'');
  }finally{
    await h.connection.close();
    assert.ok(path.resolve(dir).startsWith(path.resolve(base)+path.sep));fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('0.16.0 fix C01 fake sessions execute this worktree runtime',async t=>{
 const fork=childProcess.fork,files:string[]=[];
 t.mock.method(childProcess,'fork',((file:any,...args:any[])=>{files.push(String(file));return (fork as any)(file,...args);}) as typeof fork);syncBuiltinESMExports();
 const h=harness();try{
  await h.send({type:'session.open',requestId:'local-runtime',sessionId:'s',config:config(base),history:'skip'});
  await h.until(()=>h.events.some(e=>e.type==='session.ready'));
  assert.deepEqual(files,[path.join(import.meta.dirname,'runtime.mjs')]);
 }finally{await h.connection.close();t.mock.restoreAll();syncBuiltinESMExports();}
});
