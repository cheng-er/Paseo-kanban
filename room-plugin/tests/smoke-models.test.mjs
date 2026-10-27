import test from 'node:test';
import assert from 'node:assert/strict';
import {parseModels,resolveModel} from '../tools/smoke-models.mjs';
test('R512/r4: model overrides require both providers and resolve Haiku from the live list',()=>{
  assert.equal(parseModels(undefined),null);
  const p=parseModels('claude=haiku,codex=gpt-6.1-sol:low');
  assert.deepEqual(resolveModel({models:[{id:'haiku-current',name:'Haiku Current',thinking:[]}]},p.claude),{model:'haiku-current',thinking:null});
  assert.throws(()=>parseModels('claude=haiku'),/同时/);
  assert.throws(()=>parseModels('claude=haiku,claude=other,codex=sol'),/格式/);
  assert.throws(()=>resolveModel({models:[{id:'sol',name:'Sol',thinking:[{id:'low'}]}]},{model:'sol',thinking:'max'}),/不可用/);
});
