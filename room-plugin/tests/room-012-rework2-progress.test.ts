import test from 'node:test';import assert from 'node:assert/strict';
import {panelProgress,visibleStageGroups} from '../shared/core/panel-progress.ts';
import {panelHarness} from './helpers/panel-harness.ts';
import {requestPanelLine} from '../client/panel-target.ts';

test('T734 progress counts actual line states, pending existing lines once, and excludes aborted from completion',()=>{
 const h=panelHarness();try{
  const base=h.view.lines[0];h.view.lines=[{...base,id:'L1',done:true},{...base,id:'L2'},{...base,id:'L3',phase:'stopped',done:true},{...base,id:'L4',phase:'delivered'}];
  h.view.pending=[{id:'P1',input:{line:'L2',phaseNumber:1}},{id:'P2',input:{phaseNumber:1}}];
  const progress=panelProgress(h.view);assert.equal(progress.segments.length,5);assert.deepEqual(progress.counts,{completed:1,running:0,attention:2,aborted:1,checking:1});assert.equal(progress.summary,'1 完成 · 2 等你 · 1 中止 · 1 等总控');
  assert.equal(visibleStageGroups(h.view).some(g=>g.id==='outside'),false);h.view.lines.push({...base,id:'L5',phaseNumber:undefined});assert.equal(visibleStageGroups(h.view).find(g=>g.id==='outside')?.lines.length,1);
 }finally{h.dispose();}
});
test('T734 each pending approval is its own 等你 row with one 看看; 批准 and 不派 live in the confirm sheet (v4.1)',()=>{
 const h=panelHarness();try{
  const request={id:'P1',input:{title:'risk',tier:'高风险',phaseNumber:1},config:h.view.lines[0].current.config};
  h.view.pending=[request];h.view.attention=[{id:'batch',action:'approve-batch',kind:'dispatch',pendingIds:['P1'],batchId:'batch'}];h.render();
  // v4.1 s6: a pending dispatch is a white 等你 row with one 看看 button; 批准/不派 live in the confirm sheet.
  assert.equal(h.nodes().filter(n=>n.type==='Button'&&n.props.label==='看看').length,1);assert.equal(h.find('Button',p=>p.label==='批准'),undefined);assert.equal(h.find('Button',p=>p.label==='全部派出'),undefined);
  h.find('Pressable',p=>p.testID==='wait-batch-P1-text')!.props.onPress();h.render();
  assert.equal(h.nodes().filter(n=>n.type==='Button'&&n.props.label==='不派').length,1);assert.equal(h.nodes().filter(n=>n.type==='Button'&&n.props.label==='批准').length,1);
  h.find('Sheet',p=>p.open)!.props.onClose();h.render();
  h.view.pending.push({...request,id:'P2'});h.view.attention[0].pendingIds.push('P2');h.render();assert.equal(h.nodes().filter(n=>n.type==='Button'&&n.props.label==='看看').length,2);assert.equal(h.find('Button',p=>p.label==='全部派出'),undefined);
 }finally{h.dispose();}
});
test('T734 details expand inline, toggle closed, and externally requested completed lines expand their group',()=>{
 const h=panelHarness();try{
  h.find('Pressable',p=>p.accessibilityLabel?.includes('查看详情')).props.onPress();h.render();assert.ok(h.find('View',p=>p.testID==='panel-line-detail-L1'));assert.equal(h.nodes().filter(n=>n.type==='Sheet'&&n.props.open).length,0);
  h.find('Pressable',p=>p.accessibilityLabel?.includes('查看详情')).props.onPress();h.render();assert.equal(h.find('View',p=>p.testID==='panel-line-detail-L1'),undefined);
  h.view.executionPlan.completed=[1];h.render();requestPanelLine(h.roomId,h.roomId,'L1');h.render();assert.ok(h.find('View',p=>p.testID==='panel-line-detail-L1'));
 }finally{h.dispose();}
});
