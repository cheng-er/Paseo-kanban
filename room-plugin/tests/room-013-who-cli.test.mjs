import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';
import {execute,parseArgs} from '../commands/room-line.mjs';
import fs from 'node:fs';import {spawnSync} from 'node:child_process';import {tempHome} from './helpers/fake.ts';import {CONTRACT_VERSION} from '../shared/version.ts';
test('T754 who uses a caller-free room-free readonly request and refuses incomplete responses',async()=>{
 assert.equal(parseArgs(['who','--workdir','.']).roomId,null);let request;
 const result=await execute(['who','--workdir','.','--json'],{env:{PASEO_AGENT_ID:'ignored'},invoke:async input=>{request=input;return {ok:true,overlaps:[],realPath:path.resolve('.'),queriedAt:new Date().toISOString()};}});
 assert.equal(result.overlaps.length,0);assert.equal(request.command,'who');assert.equal(request.callerId,undefined);assert.equal(request.roomId,undefined);
 await assert.rejects(execute(['who','--workdir','.'],{invoke:async()=>({ok:true,overlaps:[]})}),/未核对/);
 await assert.rejects(execute(['who','--workdir','.','--timeout','0.01'],{invoke:()=>new Promise(()=>{})}),/超时/);
 assert.throws(()=>parseArgs(['who','--room','other','--workdir','.']));
});
test('T751 CLI accepts an explicit model for rework and restart only',()=>{
 const id='00000000-0000-4000-8000-000000000000';assert.equal(parseArgs(['rework','L1','--room',id,'--brief',path.resolve('brief.md'),'--model','new-model']).options.model,'new-model');assert.equal(parseArgs(['restart','L1','--room',id,'--model','new-model']).options.model,'new-model');assert.throws(()=>parseArgs(['status','--room',id,'--model','wrong']));
});
test('T754 actual CLI exits 0 for complete empty queries, 3 for overlaps and 1 for query errors',()=>{
 const f=tempHome();try{const root=f.home,command=path.join(root,'commands/room-line.mjs'),sdk=path.join(root,'node_modules/@getpaseo/client/dist');fs.mkdirSync(path.dirname(command),{recursive:true});fs.mkdirSync(sdk,{recursive:true});fs.mkdirSync(path.join(root,'shared/core'),{recursive:true});fs.copyFileSync(new URL('../shared/core/questions.ts',import.meta.url),path.join(root,'shared/core/questions.ts'));fs.copyFileSync(new URL('../shared/core/tasks.ts',import.meta.url),path.join(root,'shared/core/tasks.ts'));fs.copyFileSync(new URL('../commands/room-line.mjs',import.meta.url),command);fs.copyFileSync(new URL('../shared/version.ts',import.meta.url),path.join(root,'shared/version.ts'));fs.writeFileSync(path.join(sdk,'daemon-client.js'),`exports.DaemonClient=class{async connect(){}async close(){}async invokePluginRpc(_p,m,i){if(m==='room.health')return {contractVersion:${CONTRACT_VERSION}};if(m!=='room.who'||i.callerId!==undefined||i.roomId!==undefined)throw Error('wrong channel');if(process.env.WHO_CASE==='error')throw Error('记录未核对');return {ok:true,queriedAt:'2026-10-07T00:00:00Z',realPath:i.workdir,overlaps:process.env.WHO_CASE==='overlap'?[{id:'L1'}]:[]};}};`);for(const [kind,code] of [['empty',0],['overlap',3],['error',1]]){const r=spawnSync(process.execPath,[command,'who','--workdir',f.project,'--home',root],{encoding:'utf8',windowsHide:true,env:{...process.env,PASEO_HOME:root,WHO_CASE:kind}});assert.equal(r.status,code,r.stderr);if(code===1)assert.match(r.stderr,/记录未核对/);else assert.equal(JSON.parse(r.stdout).ok,true);}}finally{f.cleanup();}
});
