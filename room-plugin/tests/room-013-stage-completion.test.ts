import test from 'node:test';
import assert from 'node:assert/strict';
import {stageCompletion} from '../shared/core/stage-groups.ts';
import type {StageGroup} from '../shared/core/stage-groups.ts';
test('T743 stage completion counts finished lines and planned future work',()=>{
 assert.equal(stageCompletion({lines:[{done:true},{done:false}],planned:['a','b','c']} as StageGroup),'1/2 完成');
 assert.equal(stageCompletion({lines:[{done:true},{done:true},{done:false}],planned:['a']} as StageGroup),'2/3 完成');
 assert.equal(stageCompletion({lines:[],planned:[]} as unknown as StageGroup),'0/0 完成');
});
