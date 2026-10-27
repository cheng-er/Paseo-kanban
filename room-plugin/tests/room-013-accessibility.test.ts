import test from 'node:test';
import assert from 'node:assert/strict';
import {panelProgress} from '../shared/core/panel-progress.ts';
import type {ControllerView} from '../shared/core/controller-view.ts';

test('T742 progress labels describe tasks without exposing pending IDs',()=>{
 const view={lines:[],pending:[{id:'pending-private-uuid',input:{title:'核对构建',phaseNumber:1}}]} as unknown as ControllerView;
 const segment=panelProgress(view).segments[0];
 assert.equal(segment.label,'核对构建 · 等你同意');
 assert.doesNotMatch(segment.label,/pending-private-uuid|attention/);
});
test('T742 progress labels use line names and Chinese status',()=>{
 const view={lines:[{id:'L3',title:'实现缓存',phase:'running',label:'进行中',done:false,current:{}}],pending:[]} as unknown as ControllerView;
 assert.equal(panelProgress(view).segments[0].label,'L3 · 实现缓存 · 进行中');
});
