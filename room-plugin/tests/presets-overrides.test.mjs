import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {parseArgs} from '../commands/room-line.mjs';
test('0.18 presets: all four dispatch commands accept exact overrides and reject conflicting fast flags',()=>{
 const common=['--room','11111111-2222-4333-8444-555555555555','--brief',path.resolve('brief.md')];
 for(const command of ['dispatch','rework','restart','review']){
  const args=[command,...(command==='dispatch'?['--tier','组合','--title','测试','--workdir',path.resolve('copy')]:['L1']),...common];
  const result=parseArgs([...args,'--model','chosen','--thinking','low','--no-fast']);
  assert.equal(result.options.model,'chosen');assert.equal(result.options.thinking,'low');assert.equal(result.options.fast,false);
  assert.equal(parseArgs([...args,'--fast']).options.fast,true);
  assert.equal(parseArgs(args).options.fast,undefined);
  assert.throws(()=>parseArgs([...args,'--fast','--no-fast']),/不能同时/);
 }
});
