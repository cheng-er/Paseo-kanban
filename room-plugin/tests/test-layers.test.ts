import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),TESTS=path.join(ROOT,'tests');
const all=fs.readdirSync(TESTS).filter(name=>/\.test\.(ts|mjs)$/.test(name)).sort();
const legacy=fs.readFileSync(path.join(TESTS,'LEGACY.txt'),'utf8').split('\n').map(line=>line.trim()).filter(line=>line&&!line.startsWith('#'));
const fast=all.filter(name=>!legacy.includes(name));

// O02: the two layers must be a partition of the test suite: no file in both, none in neither, no stale
// names in LEGACY.txt. A legacy file that imports controller / task-board code would slow the fast layer
// only by hiding where it belongs, so that is checked too.
test('O02 fast and legacy partition every .test.ts and .test.mjs file exactly once',()=>{
 assert.deepEqual([...fast,...legacy].sort(),all,'fast + legacy must equal all test files');
 assert.equal(new Set(fast).size,fast.length);
 assert.equal(new Set(legacy).size,legacy.length);
 for(const name of legacy)assert.ok(all.includes(name),`LEGACY.txt lists a missing file: ${name}`);
 assert.equal(fast.length+legacy.length,all.length);
});

test('O02 legacy files contain no controller / task-board imports',()=>{
 const forbidden=/\bfrom\s+['"][^'"]*(?:server\/controller|controller-engine|controller-rpc|shared\/core\/controller|shared\/core\/tasks|client\/(?:controller|dispatch-history))/;
 for(const name of legacy){
  const source=fs.readFileSync(path.join(TESTS,name),'utf8');
  assert.doesNotMatch(source,forbidden,`${name} imports controller/task-board code and belongs to the fast layer`);
 }
});

test('the real test runner includes CLI regressions in fast and all modes',()=>{
 const source=fs.readFileSync(path.join(ROOT,'tools/run-tests.mjs'),'utf8').replace(/^import .*;$/gm,'').replace(/import\.meta\.url/g,JSON.stringify(new URL('../tools/run-tests.mjs',import.meta.url).href));
 for(const [mode,expected] of [['fast',fast],['legacy',legacy],['all',all]] as const){
  let selected:string[]=[];
  vm.runInNewContext(source,{readFileSync:fs.readFileSync,readdirSync:fs.readdirSync,path,fileURLToPath,console:{log(){}},process:{argv:['node','runner',mode],execPath:process.execPath,env:{},exit:(code:number)=>{throw Error('runner exited '+code);}},spawn:(_bin:string,args:string[])=>{selected=Array.from(args.slice(1),file=>path.basename(file));return {on(){}};}});
  assert.deepEqual(selected.sort(),[...expected].sort(),mode+' must run every assigned regression');
 }
});
