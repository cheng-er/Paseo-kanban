import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import {URL} from 'node:url';
import {panelHarness} from './helpers/panel-harness.ts';
import {controllerRoomHarness} from './helpers/controller-room-harness.ts';

const read=(name:string)=>fs.readFileSync(new URL(`../client/${name}`,import.meta.url),'utf8');
const page=read('controller-room.tsx'),panel=read('controller-panel.tsx'),card=read('room-card.tsx');

// O09: one action has one name on the card, the panel and the standalone page. Only labels change —
// testIDs and actions stay as they were.
test('O09 the card, panel and page agree on 批准/不派, 回到对话 and 换总控',()=>{
 for(const word of ['批准','不派']){
  for(const [name,source] of [['panel',panel],['card',card],['page',page]] as const)assert.ok(source.includes(`label="${word}"`),`${name} is missing ${word}`);
 }
 assert.ok(page.includes('label="回到对话"')&&page.includes('a11yLabel="回到对话"'),'page uses 回到对话');
 assert.ok(panel.includes('label="回到对话"')&&panel.includes('a11yLabel="回到对话"'),'panel uses 回到对话');
 assert.equal(panel.includes('a11yLabel="返回对话"'),false,'panel does not use 返回对话');
 assert.ok(page.includes("label:'换总控'")&&page.includes('title="换总控"'),'page menu and sheet use 换总控');
 assert.ok(panel.includes("label:'换总控'")&&panel.includes('title="换总控"'),'panel menu and sheet use 换总控');
 for(const old of ['label="同意"','label="拒绝"','换一个总控','返回对话'])assert.equal(page.includes(old),false,`page still has ${old}`);
});

test('O09 the room page renders 批准 / 不派 for a pending dispatch',()=>{
 const panel=panelHarness();
 try{
  panel.view.tasks=[];panel.view.taskStats={active:0,proposed:0,stuck:0,finished:0,controllerDoing:[]};
  panel.view.attentionCount=1;
  panel.view.pending=[{id:'pending-1',input:{title:'待批准',workdir:'D:/work/demo'},config:{provider:'claude'},receipt:null,reason:null}];
  panel.view.attention=[{id:'pending',action:'approve-batch',pendingIds:['pending-1']}];
  const room=controllerRoomHarness(panel.view);room.render();
  assert.equal(room.find('Button',p=>p.label==='批准')!.props.label,'批准');
  assert.equal(room.find('Button',p=>p.label==='不派')!.props.label,'不派');
 }finally{panel.dispose();}
});
