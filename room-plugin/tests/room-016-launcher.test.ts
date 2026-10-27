import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {ensureLineCommand} from '../server/line-command.ts';
import {tempHome} from './helpers/fake.ts';
import {controllerFixture} from './helpers/controller-fixture.ts';

test('Opus P3: generated Node launcher preserves literal arguments and binds home independently of cwd',()=>{
 const f=tempHome();try{
  const plugin=path.join(f.home,'插件 路径'),commands=path.join(plugin,'commands');fs.mkdirSync(commands,{recursive:true});
  fs.writeFileSync(path.join(commands,'room-line.mjs'),'export async function main(args){process.stdout.write(JSON.stringify(args));}');
  const command=ensureLineCommand(f.home,plugin),args=['abandon','L1','--note','%TEMP% !PATH! & echo "quoted" $() `literal` 中文','--title',' spaces '];
  assert.equal(path.extname(command),'.mjs');
  const result=spawnSync(process.execPath,[command,...args],{cwd:f.project,encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),['--home',path.resolve(f.home),...args]);
  assert.ok(fs.existsSync(command.replace(/\.mjs$/,'.cmd')),'legacy launcher remains available');
 }finally{f.cleanup();}
});

test('Opus P3: current host instructions invoke the Node launcher explicitly',async()=>{
 const f=await controllerFixture({tasks:true});try{
  const room=await f.service.create(f.spec);
  Object.defineProperty(f.service,'commandPath',{value:path.join(f.home,'discussion-room/bin/room-line.mjs')});
  const intro=(await f.service.introduction(room));
  assert.match(intro,/node "[^"\r\n]+room-line\.mjs" task/);
 }finally{f.cleanup();}
});
