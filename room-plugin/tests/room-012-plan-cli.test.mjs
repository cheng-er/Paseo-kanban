import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execute,parseArgs} from '../commands/room-line.mjs';
const room='11111111-2222-4333-8444-555555555555';
test('T702 CLI reads local UTF-8 plan and sends content, and accepts only explicit numeric phases',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'room-plan-'));try{
    const file=path.join(dir,'计划.json'),definition={version:1,stages:[{id:'P1',title:'实施',items:[]}]};fs.writeFileSync(file,JSON.stringify(definition));
    let actual;await execute(['plan','set','--room',room,'--file',file],{invoke:async input=>{actual=input;return {ok:true};}});
    assert.equal(actual.command,'plan');assert.equal(actual.options['plan-action'],'set');assert.deepEqual(JSON.parse(actual.options.definition),definition);assert.equal(actual.options.file,undefined);
    assert.equal(parseArgs(['plan','enter','2','--room',room]).options.phase,'2');
    assert.equal(parseArgs(['dispatch','--room',room,'--brief',path.resolve('b'),'--tier','t','--workdir',path.resolve('w'),'--title','x','--phase','1']).options.phase,'1');
    assert.throws(()=>parseArgs(['plan','enter','0','--room',room]),/阶段/);
    assert.throws(()=>parseArgs(['plan','assign','--room',room]),/最小版/);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
