import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {CONTRACT_VERSION} from '../shared/version.ts';

for(const reason of ['测试拒绝','结果未确认','Plugin stopped'])test(`0.16.0 fix B01 rejected CLI command writes todo to stderr: ${reason}`,()=>{
 const base='D:\\work\\_room-test\\fake-e2e';fs.mkdirSync(base,{recursive:true});
 const home=fs.mkdtempSync(path.join(base,'cli-output-')),todo='还没收尾：L1 已交付';
 try{
  fs.writeFileSync(path.join(home,'config.json'),JSON.stringify({daemon:{listen:'127.0.0.1:7019'}}));
  const client=`export class DaemonClient {async connect(){} async close(){} async invokePluginRpc(_id,method){return method==='room.health'?{contractVersion:${CONTRACT_VERSION}}:{ok:false,error:${JSON.stringify(reason)},todo:${JSON.stringify(todo)}}}}`;
  const preload=path.join(home,'client-hook.mjs');
  fs.writeFileSync(preload,`import {registerHooks} from 'node:module';registerHooks({resolve(name,context,next){return name.endsWith('/node_modules/@getpaseo/client/dist/daemon-client.js')?{url:${JSON.stringify('data:text/javascript,'+encodeURIComponent(client))},shortCircuit:true}:next(name,context);}});`);
  const run=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,fileURLToPath(new URL('../commands/room-line.mjs',import.meta.url)),'--home',home,'status','--room','11111111-2222-4333-8444-555555555555'],{encoding:'utf8',windowsHide:true,timeout:10000,env:{...process.env,ROOM_SKILL_INSTALL:'0'}});
  assert.equal(run.status,1,run.stderr);assert.match(run.stderr,reason==='Plugin stopped'?/插件正在重载/:new RegExp(reason));assert.ok(run.stderr.includes(todo),run.stderr);
 }finally{
  assert.equal(path.dirname(path.resolve(home)),path.resolve(base));assert.ok(path.basename(home).startsWith('cli-output-'));fs.rmSync(home,{recursive:true,force:true});
 }
});
