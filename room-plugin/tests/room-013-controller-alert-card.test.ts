import * as taskColors from '../client/task-colors.ts';
import {fmtSpan} from '../shared/core/tasks.ts';
import * as reworkSessionModule from '../shared/core/rework-session.ts';
import {rejectBatch} from '../shared/core/reject-batch.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {roomCards,readRoomCard} from '../shared/core/room-cards.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import fs from 'node:fs';import vm from 'node:vm';import {createRequire} from 'node:module';
import {URL} from 'node:url';

test('T760 actual active card visibly says restarting and recovered card hides action banner',()=>{
 const ts=createRequire(import.meta.url)('typescript'),source=fs.readFileSync(new URL('../client/room-card.tsx',import.meta.url),'utf8')+'\nexport {CardBody};';
 const jsx=(type:unknown,props:unknown)=>({type,props}),exports:any={},ui:any={usePalette:()=>({t:{},strong:{}})};
 const imports:any={'../shared/core/tasks.ts':{fmtSpan},'../shared/core/reject-batch.ts':{rejectBatch},'./round-choice.tsx':{RoundChoice:'RoundChoice'},'./boundary.tsx':{Boundary:'Boundary'},'../shared/core/rework-session.ts':reworkSessionModule,'./round-receipt.tsx':{RoundReceipt:'RoundReceipt'},'./request-status.tsx':{RequestStatus:'RequestStatus'},'react':{useState:(v:unknown)=>[v,()=>{}]},'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Text:'Text',View:'View'},'@getpaseo/plugin/client/react-native':{},'../shared/core/room-cards.ts':{},'../shared/core/delivery-next.ts':{},'../shared/core/card-time.ts':{cardRecordedTime:()=>'00:00'},'./controller-api.ts':{useControllerActions:()=>({run:async()=>true})},'./panel-target.ts':{},'./ui.tsx':ui,'../shared/core/controller-presentation.ts':{},'./verified-room.ts':{},'./task-model.tsx':{},'./controller-banner.tsx':{ControllerBanner:'ControllerBanner'},'./connection-banner.tsx':{ConnectionBanner:'ConnectionBanner'},'./tick.ts':{useSecondTick:()=>0},'./card.tsx':{Card:'Card',CardBody:'CardBody',CardHead:'CardHead',CardFoot:'CardFoot',MetaRow:'MetaRow',DetailGrid:'DetailGrid',DeviationNote:'DeviationNote'},'./dispatch-steps.tsx':{CardIcon:'CardIcon',DispatchSteps:'DispatchSteps',gitFactsShortText:()=>''},'./question-content.tsx':{questionContent:()=>null},'./dispatch-detail.tsx':{DispatchDetail:'DispatchDetail'},'./check-badge.tsx':{ChecksBadge:'ChecksBadge'},'../shared/core/dispatch-ui.ts':{fmtWait:()=>'0:00',actionText:(a:string)=>a}};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:(name:string)=>{if(name==='./task-colors.ts')return taskColors;if(!(name in imports))throw Error('Unmocked '+name);return imports[name];}});
 const view={pending:[],closed:false,health:{ready:true},controller:{agentId:'a'},controllerBanner:{text:'busy'}};
 const render=(active:boolean)=>exports.CardBody({data:{type:'controller-alert',roomId:'r',title:active?'重启中':'已恢复',active},host:{id:'h'},agentId:'a',layout:{compact:false},verified:{stale:false,view}});
 const nodes=(tree:any)=>{const all:any[]=[];function walk(n:any){if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;all.push(n);walk(n.props?.children);}walk(tree);return all;};
 assert.ok(nodes(render(true)).some(n=>n.type==='Text'&&n.props.children==='重启中'));
 assert.ok(nodes(render(true)).some(n=>n.type==='ControllerBanner'));
 assert.ok(nodes(render(false)).some(n=>n.type==='Text'&&n.props.children==='已恢复'));
 // F2-I1: the banner component stays mounted so an open confirm sheet survives the clear.
 assert.equal(nodes(render(false)).filter(n=>n.type==='ControllerBanner').length,1);
});

test('F2-I1 卡片路径横幅清除时确认框仍挂载（与面板同语义）',()=>{
 const ts=createRequire(import.meta.url)('typescript'),source=fs.readFileSync(new URL('../client/room-card.tsx',import.meta.url),'utf8')+'\nexport {CardBody};';
 const jsx=(type:unknown,props:unknown)=>({type,props}),exports:any={},ui:any={usePalette:()=>({t:{},strong:{}})};
 const imports:any={'../shared/core/tasks.ts':{fmtSpan},'../shared/core/reject-batch.ts':{rejectBatch},'./round-choice.tsx':{RoundChoice:'RoundChoice'},'./boundary.tsx':{Boundary:'Boundary'},'../shared/core/rework-session.ts':reworkSessionModule,'./round-receipt.tsx':{RoundReceipt:'RoundReceipt'},'./request-status.tsx':{RequestStatus:'RequestStatus'},'react':{useState:(v:unknown)=>[v,()=>{}]},'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Text:'Text',View:'View'},'@getpaseo/plugin/client/react-native':{},'../shared/core/room-cards.ts':{},'../shared/core/delivery-next.ts':{},'../shared/core/card-time.ts':{cardRecordedTime:()=>'00:00'},'./controller-api.ts':{useControllerActions:()=>({run:async()=>true})},'./panel-target.ts':{},'./ui.tsx':ui,'../shared/core/controller-presentation.ts':{},'./verified-room.ts':{},'./task-model.tsx':{},'./controller-banner.tsx':{ControllerBanner:'ControllerBanner'},'./connection-banner.tsx':{ConnectionBanner:'ConnectionBanner'},'./tick.ts':{useSecondTick:()=>0},'./card.tsx':{Card:'Card',CardBody:'CardBody',CardHead:'CardHead',CardFoot:'CardFoot',MetaRow:'MetaRow',DetailGrid:'DetailGrid',DeviationNote:'DeviationNote'},'./dispatch-steps.tsx':{CardIcon:'CardIcon',DispatchSteps:'DispatchSteps',gitFactsShortText:()=>''},'./question-content.tsx':{questionContent:()=>null},'./dispatch-detail.tsx':{DispatchDetail:'DispatchDetail'},'./check-badge.tsx':{ChecksBadge:'ChecksBadge'},'../shared/core/dispatch-ui.ts':{fmtWait:()=>'0:00',actionText:(a:string)=>a}};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:(name:string)=>{if(name==='./task-colors.ts')return taskColors;if(!(name in imports))throw Error('Unmocked '+name);return imports[name];}});
 const nodes=(tree:any)=>{const all:any[]=[];function walk(n:any){if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;all.push(n);walk(n.props?.children);}walk(tree);return all;};
 const render=(data:any,view:any)=>exports.CardBody({data,host:{id:'h'},agentId:'a',layout:{compact:false},verified:{stale:false,view}});
 // 横幅活着：按钮横幅在；横幅清了：卡片翻成「已恢复」，ControllerBanner 仍在树上（确认框的 state 保住）
 const bannered=render({type:'controller-alert',roomId:'r',title:'重启中',active:true},{pending:[],closed:false,health:{ready:true},controller:{agentId:'a'},controllerBanner:{text:'busy'}});
 assert.ok(nodes(bannered).some(n=>n.type==='ControllerBanner'));
 const cleared=render({type:'controller-alert',roomId:'r',title:'已恢复',active:false},{pending:[],closed:false,health:{ready:true},controller:{agentId:'a'},controllerBanner:null});
 assert.ok(nodes(cleared).some(n=>n.type==='ControllerBanner'),'横幅清除后组件仍挂载，确认框不会消失');
 assert.ok(nodes(cleared).some(n=>n.type==='Text'&&n.props.children==='已恢复'));
 // 视图还没回来：只有标题，不装横幅
 const noView=render({type:'controller-alert',roomId:'r',title:'已恢复',active:false},null);
 assert.equal(nodes(noView).filter(n=>n.type==='ControllerBanner').length,0);
});

test('T760 one timeline identity changes from unanswered to restarting, recovered and rebound',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),agent=room.state.controller!.agentId!;
  room.append({event:'controller_silence_observed',agent_id:agent,since:new Date(0).toISOString(),turn_id:'turn',status:'running'});
  const banner={agentId:agent,since:new Date(0).toISOString(),lastActivity:null,turnId:'turn',episode:'test-episode',reason:'busy' as const};
  room.append({event:'controller_banner_shown',banner});
  let card=roomCards(room.state,room.events).find(c=>c.data.type==='controller-alert')!;
  assert.ok(card);const id=card.id;assert.equal(card.data.active,true);assert.match(card.data.text!,/写到一半/);assert.ok(readRoomCard(card.data));
  room.append({event:'controller_restart_requested',agent_id:agent,turn_id:'turn',request_id:'restart-card'});
  card=roomCards(room.state,room.events).find(c=>c.id===id)!;assert.equal(card.data.title,'重启中');
  room.append({event:'controller_restart_canceled',request_id:'restart-card'});
  room.append({event:'controller_banner_cleared',episode:banner.episode,reason:'总控有了新动静'});
  room.append({event:'controller_restart_completed',request_id:'restart-card',sent:true});
  card=roomCards(room.state,room.events).find(c=>c.id===id)!;assert.equal(card.data.title,'总控已恢复 · 总控有了新动静');assert.equal(card.data.active,false);
  const next=await f.fake.createAgent({provider:'claude',model:'haiku',thinking:null,mode:'bypassPermissions',cwd:f.project,title:'replacement',env:{},workspaceId:f.spec.workspaceId,idempotencyKey:'replacement'});
  await f.service.bind(room,next,f.spec.workspaceId,false,'existing');
  card=roomCards(room.state,room.events).find(c=>c.id===id)!;assert.equal(card.data.title,'已换总控');assert.equal(card.data.active,false);
 }finally{f.cleanup();}
});

test('T760 native conversation entry publishes controller warning without fetching a room view',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec),agent=room.state.controller!.agentId!;
  room.append({event:'controller_silence_observed',agent_id:agent,since:new Date(0).toISOString(),turn_id:null,status:'error'});
  room.append({event:'controller_banner_shown',banner:{agentId:agent,since:new Date(0).toISOString(),lastActivity:null,turnId:null,episode:'error',reason:'error'}});
  const rpc=new ControllerRpc(f.service),result=await rpc.entries();assert.equal(result.entries.find(e=>e.agentId===agent)?.controllerWarning,true);
 }finally{f.cleanup();}
});

test('F2-m3 同一次卡住只留一张卡、原地更新；已恢复写清原因和时间',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),agent=room.state.controller!.agentId!;
  const banner=(episode:string)=>({agentId:agent,since:new Date(0).toISOString(),lastActivity:null,turnId:'turn-1',episode,reason:'busy' as const});
  room.append({event:'controller_banner_shown',banner:banner('ep-1')});
  room.append({event:'controller_banner_cleared',episode:'ep-1',reason:'总控有了新动静'});
  // 同一卡住期间（同一个总控回合）又来了第二条 episode（lastActivity 漂移），不得长出第二张卡
  room.append({event:'controller_banner_shown',banner:banner('ep-2')});
  room.append({event:'controller_banner_cleared',episode:'ep-2',reason:'回报队列已清空'});
  const alerts=roomCards(room.state,room.events).filter(c=>c.data.type==='controller-alert');
  assert.equal(alerts.length,1,`应只有一张卡：${alerts.map(c=>c.id).join(',')}`);
  assert.equal(alerts[0].id,`room-${room.id}-controller-alert-${agent}`,'同一编号原地更新');
  assert.equal(alerts[0].data.title,'总控已恢复 · 回报队列已清空','写清恢复了什么');
  assert.equal(alerts[0].data.occurredAt,room.events.filter(e=>e.event==='controller_banner_cleared').at(-1)!.ts,'时间是横幅清除那一刻');
 }finally{f.cleanup();}
});

test('F4-N2 two stalls, two cards: a recovered card stays history when a later episode starts',()=>{
 const ts=createRequire(import.meta.url)('typescript'),source=fs.readFileSync(new URL('../client/room-card.tsx',import.meta.url),'utf8')+'\nexport {CardBody};';
 const jsx=(type:unknown,props:unknown)=>({type,props}),exports:any={},ui:any={usePalette:()=>({t:{},strong:{}})};
 const imports:any={'../shared/core/tasks.ts':{fmtSpan},'../shared/core/reject-batch.ts':{rejectBatch},'./round-choice.tsx':{RoundChoice:'RoundChoice'},'./boundary.tsx':{Boundary:'Boundary'},'../shared/core/rework-session.ts':reworkSessionModule,'./round-receipt.tsx':{RoundReceipt:'RoundReceipt'},'./request-status.tsx':{RequestStatus:'RequestStatus'},'react':{useState:(v:unknown)=>[v,()=>{}]},'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Text:'Text',View:'View'},'@getpaseo/plugin/client/react-native':{},'../shared/core/room-cards.ts':{},'../shared/core/delivery-next.ts':{},'../shared/core/card-time.ts':{cardRecordedTime:()=>'00:00'},'./controller-api.ts':{useControllerActions:()=>({run:async()=>true})},'./panel-target.ts':{},'./ui.tsx':ui,'../shared/core/controller-presentation.ts':{},'./verified-room.ts':{},'./task-model.tsx':{},'./controller-banner.tsx':{ControllerBanner:'ControllerBanner'},'./connection-banner.tsx':{ConnectionBanner:'ConnectionBanner'},'./tick.ts':{useSecondTick:()=>0},'./card.tsx':{Card:'Card',CardBody:'CardBody',CardHead:'CardHead',CardFoot:'CardFoot',MetaRow:'MetaRow',DetailGrid:'DetailGrid',DeviationNote:'DeviationNote'},'./dispatch-steps.tsx':{CardIcon:'CardIcon',DispatchSteps:'DispatchSteps',gitFactsShortText:()=>''},'./question-content.tsx':{questionContent:()=>null},'./dispatch-detail.tsx':{DispatchDetail:'DispatchDetail'},'./check-badge.tsx':{ChecksBadge:'ChecksBadge'},'../shared/core/dispatch-ui.ts':{fmtWait:()=>'0:00',actionText:(a:string)=>a}};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:(name:string)=>{if(name==='./task-colors.ts')return taskColors;if(!(name in imports))throw Error('Unmocked '+name);return imports[name];}});
 const nodes=(tree:any)=>{const all:any[]=[];function walk(n:any){if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;all.push(n);walk(n.props?.children);}walk(tree);return all;};
 const view={pending:[],closed:false,health:{ready:true},controller:{agentId:'a'},controllerBanner:{text:'总控 1 分钟没应答',fact:{episode:'ep2'}}};
 const render=(data:any)=>nodes(exports.CardBody({data:{roomId:'r',type:'controller-alert',...data},host:{id:'h'},agentId:'a',layout:{compact:false},verified:{stale:false,view}}));
 const liveBanner=(tree:any[])=>tree.find(n=>n.type==='ControllerBanner')?.props.view.controllerBanner;
 const oldCard=render({title:'总控已恢复 · 总控有了新动静',active:false,episode:'ep1'});
 assert.equal(liveBanner(oldCard),null,'the recovered episode-1 card must not show the live episode-2 banner or its buttons');
 assert.ok(oldCard.some(n=>n.type==='Text'&&n.props.children==='总控已恢复 · 总控有了新动静'));
 const legacyCard=render({title:'总控已恢复',active:false});
 assert.equal(liveBanner(legacyCard),null,'cards written before episodes were recorded stay history too');
 const current=render({title:'总控 1 分钟没应答',active:true,episode:'ep2'});
 assert.equal(liveBanner(current)?.fact.episode,'ep2','the card for the current episode shows the live banner');
});

test('F4-N2 alert cards carry their silence episode',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),agent=room.state.controller!.agentId!;
  room.append({event:'controller_silence_observed',agent_id:agent,since:new Date(0).toISOString(),turn_id:'turn',status:'running'});
  room.append({event:'controller_banner_shown',banner:{agentId:agent,since:new Date(0).toISOString(),lastActivity:null,turnId:'turn',episode:'ep-x',reason:'busy'}});
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='controller-alert')!;
  assert.equal(card.data.episode,'ep-x');assert.ok(readRoomCard(card.data));
  assert.equal(readRoomCard({...card.data,episode:5}),null,'a non-string episode is rejected');
 }finally{f.cleanup();}
});

test('F4-N2b a stall in a later controller turn opens a new card at the end; the recovered one stays as it was',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),agent=room.state.controller!.agentId!;
  const banner=(episode:string,turnId:string|null)=>({agentId:agent,since:new Date(0).toISOString(),lastActivity:null,turnId,episode,reason:'busy' as const});
  room.append({event:'controller_silence_observed',agent_id:agent,since:new Date(0).toISOString(),turn_id:'turn-1',status:'running'});
  room.append({event:'controller_banner_shown',banner:banner('t1-a','turn-1')});
  room.append({event:'controller_banner_cleared',episode:'t1-a',reason:'总控有了新动静（工具：terminal）'});
  room.append({event:'controller_silence_observed',agent_id:agent,since:new Date(0).toISOString(),turn_id:'turn-1',status:'running'});
  room.append({event:'controller_banner_shown',banner:banner('t1-b','turn-1')});
  room.append({event:'controller_banner_cleared',episode:'t1-b',reason:'回报队列已清空'});
  room.append({event:'controller_silence_observed',agent_id:agent,since:new Date(0).toISOString(),turn_id:'turn-2',status:'running'});
  const secondSeq=room.append({event:'controller_banner_shown',banner:banner('t2-a','turn-2')}).seq;
  const cards=roomCards(room.state,room.events),alerts=cards.filter(c=>c.data.type==='controller-alert');
  assert.equal(alerts.length,2,alerts.map(c=>c.id).join(','));
  assert.equal(alerts[0].id,`room-${room.id}-controller-alert-${agent}`,'the first stall keeps the pre-F4 id');
  assert.equal(alerts[0].data.title,'总控已恢复 · 回报队列已清空');assert.equal(alerts[0].data.active,false);assert.equal(alerts[0].data.episode,'t1-b');
  assert.equal(alerts[1].id,`room-${room.id}-controller-alert-${agent}-s${secondSeq}`);
  assert.equal(alerts[1].data.active,true);assert.equal(alerts[1].data.episode,'t2-a');
  assert.equal(cards.at(-1)!.id,alerts[1].id,'the new stall card is the latest card, so it lands at the end of the conversation');
  // the second stall drifting inside turn-2 keeps updating the second card only
  room.append({event:'controller_banner_cleared',episode:'t2-a',reason:'总控有了新动静（工具：shell）'});
  room.append({event:'controller_silence_observed',agent_id:agent,since:new Date(0).toISOString(),turn_id:'turn-2',status:'running'});
  room.append({event:'controller_banner_shown',banner:banner('t2-b','turn-2')});
  const again=roomCards(room.state,room.events).filter(c=>c.data.type==='controller-alert');
  assert.deepEqual(again.map(c=>c.id),alerts.map(c=>c.id));assert.equal(again[1].data.episode,'t2-b');assert.equal(again[0].data.episode,'t1-b');
 }finally{f.cleanup();}
});

test('F4-N2b stalls without a turn (offline, error) are told apart by episode',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),agent=room.state.controller!.agentId!;
  const banner=(episode:string)=>({agentId:agent,since:new Date(0).toISOString(),lastActivity:null,turnId:null,episode,reason:'offline' as const});
  room.append({event:'controller_silence_observed',agent_id:agent,since:new Date(0).toISOString(),turn_id:null,status:'offline'});
  room.append({event:'controller_banner_shown',banner:banner('off-1')});
  room.append({event:'controller_banner_cleared',episode:'off-1',reason:'总控状态已恢复'});
  room.append({event:'controller_silence_observed',agent_id:agent,since:new Date(0).toISOString(),turn_id:null,status:'offline'});
  room.append({event:'controller_banner_shown',banner:banner('off-2')});
  const alerts=roomCards(room.state,room.events).filter(c=>c.data.type==='controller-alert');
  assert.equal(alerts.length,2);assert.equal(alerts[0].data.active,false);assert.equal(alerts[1].data.active,true);
 }finally{f.cleanup();}
});
