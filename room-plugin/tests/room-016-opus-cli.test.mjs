import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {execute} from '../commands/room-line.mjs';
const id='11111111-2222-4333-8444-555555555555';
for(const flag of ['workdir','brief'])test(`Opus P1/P2: relative --${flag} is rejected before RPC`,async()=>{
 const args=['dispatch','--room',id,'--brief',path.resolve('brief.md'),'--workdir',path.resolve('copy'),'--tier','照做','--title','test'];
 args[args.indexOf('--'+flag)+1]='../relative';let calls=0;
 await assert.rejects(execute(args,{invoke:async()=>{calls++;return {ok:true};}}),/绝对路径/);assert.equal(calls,0);
});
test('Opus P1: absolute paths and exact note text reach RPC',async()=>{
 const brief=path.resolve('a b/brief.md'),dir=path.resolve('copy'),note='%TEMP% !literal! 中文';let request;
 await execute(['dispatch','--room',id,'--brief',brief,'--workdir',dir,'--tier','照做','--title','test','--note',note],{invoke:async input=>{request=input;return {ok:true};}});
 assert.equal(request.options.workdir,dir);assert.equal(request.options.brief,brief);assert.equal(request.options.note,note);
});

test('Windows absolute UNC paths accept either separator; drive-relative paths are rejected',{skip:process.platform!=='win32'},async()=>{
 for(const dir of ['//server/share/copy','\\\\server\\share\\copy']){
  let request;
  await execute(['dispatch','--room',id,'--brief',dir+'/brief.md','--workdir',dir,'--tier','照做','--title','test'],{invoke:async input=>{request=input;return {ok:true};}});
  assert.equal(request.options.workdir,path.resolve(dir));
 }
 for(const dir of ['C:copy','\\copy','/copy'])await assert.rejects(execute(['dispatch','--room',id,'--brief',path.resolve('brief.md'),'--workdir',dir,'--tier','照做','--title','test'],{invoke:async()=>{throw Error('RPC must not run');}}),/绝对路径/);
});
