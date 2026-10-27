import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import {URL} from 'node:url';

const source=(name:string)=>fs.readFileSync(new URL('../'+name,import.meta.url),'utf8');
test('0.16.0 fix C06 runner forces skill install off in every mode',()=>{
 for(const mode of ['fast','legacy','all']){
  let options:any;const code=source('tools/run-tests.mjs').replace(/^import .*;$/gm,'').replace(/import\.meta\.url/g,JSON.stringify(new URL('../tools/run-tests.mjs',import.meta.url).href));
  vm.runInNewContext(code,{readFileSync:fs.readFileSync,readdirSync:fs.readdirSync,path,fileURLToPath:()=>path.resolve('tools/run-tests.mjs'),process:{argv:['node','runner',mode],execPath:process.execPath,env:{ROOM_SKILL_INSTALL:'1'},exit:(code:number)=>{throw Error('exit '+code);}},console:{log(){}},spawn:(_bin:any,_args:any,asked:any)=>{options=asked;return {on(){}};}});
  assert.equal(options.env.ROOM_SKILL_INSTALL,'0');
 }
});
test('0.16.0 fix C01 e2e and fake runtime resolve this worktree',()=>{
 for(const name of ['tools/e2e-fake.mjs','tests/fake-provider/index.server.ts','tests/fake-provider/provider.test.ts'])assert.ok(!source(name).includes('shell-test-fake'),name);
});
