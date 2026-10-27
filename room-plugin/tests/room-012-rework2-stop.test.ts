import test from 'node:test';import assert from 'node:assert/strict';
import {panelHarness} from './helpers/panel-harness.ts';

test('T732 stop opens only confirmation and immediately shows progress until verification settles',async()=>{
 const h=panelHarness();try{
  // v4.1: the row's 「…」 menu lives in the expanded body.
  h.find('Pressable',p=>p.accessibilityLabel?.includes('查看详情')).props.onPress();h.render();
  const menu=h.find('MenuButton',p=>p.a11yLabel==='L1 更多');menu.props.items.find((item:any)=>item.id==='stop').onPress();h.render();
  const open=h.nodes().filter(n=>n.type==='Sheet'&&n.props.open);assert.equal(open.length,1);assert.equal(open[0].props.title,'停止任务线');
  let release!:()=>void;const gate=new Promise<void>(r=>release=r),calls:any[]=[];
  h.actions.run=async(action:string,payload:any)=>{calls.push({action,payload});h.actions.pending=true;await gate;h.actions.pending=false;return true;};
  h.find('Button',p=>p.label==='确认').props.onPress();h.render();
  assert.match(h.text(),/正在停止/);assert.equal(calls[0].action,'stop');assert.equal(calls[0].payload.line,'L1');
  release();for(let i=0;i<10;i++)await Promise.resolve();h.render();
  assert.equal(h.nodes().filter(n=>n.type==='Sheet'&&n.props.open).length,0);
 }finally{h.dispose();}
});

test('T732 a running line cannot rework; a settled unfinished line can',()=>{
 const h=panelHarness();try{
  h.find('Pressable',p=>p.accessibilityLabel?.includes('查看详情')).props.onPress();h.render();
  const menu=()=>h.find('MenuButton',p=>p.a11yLabel==='L1 更多').props.items;
  assert.equal(menu().find((item:any)=>item.id==='rework').disabled,true);
  h.view.lines[0].phase='delivered';h.render();assert.equal(menu().find((item:any)=>item.id==='rework').disabled,false);
  h.view.lines[0].done=true;h.render();assert.equal(menu().find((item:any)=>item.id==='rework').disabled,true);
 }finally{h.dispose();}
});

test('T732 open line duration advances between polls and uses the next server observation',()=>{
 const h=panelHarness();try{
  // v4.1: the live duration (the current round's, as on the card) rides on the status word in m:ss; it freezes once the line is no longer running.
  h.find('Pressable',p=>p.accessibilityLabel?.includes('查看详情')).props.onPress();h.render();assert.match(h.text(),/0:01/);
  h.tick(1500);assert.match(h.text(),/0:02/);
  h.view.lines[0].elapsedMs=5000;h.view.lines[0].current.elapsedMs=5000;h.render();h.tick(1000);assert.match(h.text(),/0:06/);
  h.view.lines[0].phase='stopped';h.view.lines[0].current.phase='stopped';h.render();h.tick(1000);
  assert.equal(h.find('Text',p=>p.testID==='status-word-L1')?.props.children,'已中止','停止后不再计时');
 }finally{h.dispose();}
});
