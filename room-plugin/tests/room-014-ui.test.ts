import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';
import {roomCards} from '../shared/core/room-cards.ts';
import {miniReact,loadSource,PORTAL} from './helpers/mini-react.ts';
import {panelHarness} from './helpers/panel-harness.ts';
import {dispatchStepRows,dispatchOutcomeWord,fmtWait,fmtStepMs,receiptDeviations,receiptAskedLabel,receiptEffectiveLabel} from '../shared/core/dispatch-ui.ts';
import type {DispatchProgressView} from '../shared/core/dispatch-progress.ts';

// v4.1 UI (U1–U7): pure presentation mapping plus real renders of the card and panel surfaces.

const t=(ms:number)=>new Date(ms).toISOString();
const dispatch=(outcome:DispatchProgressView['outcome'],steps:DispatchProgressView['steps'],acceptedAt:string|null=t(0)):DispatchProgressView=>({acceptedAt,outcome,steps});
const four=(states:('todo'|'current'|'done'|'failed'|'skipped')[],times:([number,number]|0|null)[]=[]):DispatchProgressView['steps']=>['config','workspace','session','send'].map((key,i)=>{const w=times[i];const pair=Array.isArray(w)?w:null;return{key:key as any,state:states[i],startedAt:pair?t(pair[0]):null,endedAt:pair?t(pair[1]):null,detail:null};});

test('U1 dispatchStepRows: done shows its duration, current shows 已等, todo/skip/fail each carry their aside',()=>{
 const steps=four(['done','current','todo','todo'],[[0,4100],[5000,0],0,0]);
 const rows=dispatchStepRows(dispatch('in_progress',steps),12000);
 assert.equal(rows[0].aside,'4.1 秒');assert.equal(rows[0].state,'done');
 assert.match(rows[1].aside!,/已等 7 秒/);assert.equal(rows[1].state,'current');
 assert.equal(rows[2].aside,null);assert.equal(rows[2].state,'todo');
});
test('U1 legacy ledgers: steps without timestamps show no duration and never crash',()=>{
 const steps=four(['done','current','todo','todo'],[null,null,0,0]);
 const rows=dispatchStepRows(dispatch('in_progress',steps),99999);
 assert.equal(rows[0].aside,null);assert.equal(rows[1].aside,null);
});
test('U1 failed shows the error detail; skipped explains the reuse',()=>{
 const steps=four(['done','failed','todo','todo'],[[0,900],[1000,0],0,0]);steps[1].detail='host 建工作区超时';
 const skipped=four(['done','skipped','skipped','current'],[[0,900],[0,0],[0,0],[3000,0]]);
 const rows=dispatchStepRows(dispatch('failed',steps),12000),skip=dispatchStepRows(dispatch('in_progress',skipped),12000);
 assert.equal(rows[1].state,'failed');assert.equal(rows[1].aside,'host 建工作区超时');
 assert.equal(skip[1].aside,'复用会话，跳过');
});
test('U1 fmtWait is m:ss and never goes negative; fmtStepMs keeps sub-second honest',()=>{
 assert.equal(fmtWait(0,83000),'1:23');assert.equal(fmtWait(999,0),'0:00');assert.equal(fmtWait(null,100),'0:00');
 assert.equal(fmtStepMs(400),'不到 1 秒');assert.equal(fmtStepMs(6700),'6.7 秒');assert.equal(fmtStepMs(null),null);
});
test('U1 outcome words: unknown never reads as sent',()=>{
 assert.equal(dispatchOutcomeWord('unknown'),'送达未知');assert.equal(dispatchOutcomeWord('sent'),'已送出');
 assert.equal(dispatchOutcomeWord('failed'),'派出失败');assert.equal(dispatchOutcomeWord('aborted'),'已中止');
});

const receiptBase:any={requested:{tier:'标准 · 高速',model:null,config:{provider:'claude',model:'claude-haiku-5-5',alias:'高速'}},effective:{name:'Claude · 高速',provider:'claude',model:'claude-haiku-5-5',thinking:null,mode:null,fast:null},session:'复用会话 s-1',actual:{provider:'claude',model:'claude-haiku-5-5',displayName:'Haiku 5.5',thinking:null,mode:null,fast:null},callerChecked:true,remapChain:[],workdirCopy:'w'};
const name=(p:string,m:string)=>p==='claude'&&m==='claude-haiku-5-5'?'Haiku 5.5':null;

test('U3/U4 receiptDeviations: matching actual means no bar; a different model reads as a deviation',()=>{
 assert.equal(receiptDeviations(receiptBase,name).length,0);
 const odd=receiptDeviations({...receiptBase,actual:{...receiptBase.actual,model:'other-1',displayName:'Other'}},name);
 assert.equal(odd.length,1);assert.match(odd[0].text,/模型要求「Haiku 5.5」，实际「other-1」/);
});
test('U4 receiptDeviations: a planned remap chain is context, not a deviation',()=>{
 const remapped={...receiptBase,remapChain:[{from:'claude',to:'codex'}],effective:{...receiptBase.effective},actual:{...receiptBase.actual}};
 assert.equal(receiptDeviations(remapped,name).length,0);
 assert.match(receiptEffectiveLabel(receiptBase,name),/Claude · 高速/);
 assert.match(receiptAskedLabel(receiptBase,name),/高速 · Haiku 5.5/);
});

// ---- real card render (mini-react; real ui.tsx + new components, host APIs stubbed) ----

const models={models:[{id:'claude-haiku-5-5',name:'Haiku 5.5',note:null,thinking:[{id:'low',label:'低'}],defaultThinking:'low'}],defaultModel:'claude-haiku-5-5',fetchedAt:'',error:null};
const theme={colors:new Proxy({},{get:(_t,k)=>k==='foreground'?'#111111':'#ffffff'})};
function host(os:'web'|'android',mr:ReturnType<typeof miniReact>){
 function Modal(props:any){return {type:'NativeModal',props:{title:props.title,onOpenChange:props.onOpenChange,children:{type:PORTAL,props:{children:props.children}}}};}
 (Modal as any).Content=function(props:any){return {type:'ModalContent',props:{children:props.children}};};
 return {'react':mr.react,'react/jsx-runtime':mr.jsxRuntime,
 'react-native':{Text:'Text',View:'View',Pressable:'Pressable',Image:'Image',Platform:{OS:os,select:(o:any)=>o[os]??o.default},Keyboard:{metrics:()=>null,addListener:()=>({remove(){}}),dismiss(){}},BackHandler:{addEventListener:()=>({remove(){}})},useWindowDimensions:()=>({width:400,height:800}),AppState:{currentState:'active',addEventListener:()=>({remove(){}})}},
 '@getpaseo/plugin/client/react-native':{Icon:'Icon',Modal,ScrollView:'ScrollView',TextInput:'TextInput'}};
}
async function roomSetup(){
 const f=await controllerFixture();
 const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'delivery',tier:'照做',brief:f.brief,workdir:f.copy});
 const line=room.state.controller!.lines[0];await until(()=>!!line.rounds[0].agentId&&f.fake.agents.get(line.rounds[0].agentId!)!.status==='idle');
 return {f,room,line};
}
function mountCard(view:any,card:any,calls:any[]=[],os:'web'|'android'='web'){
 const mr=miniReact();
 const actions={isWritable:()=>true,pending:false,error:null,message:null,requests:[],lastSeq:()=>view.baseSeq,dismissError(){},run:async(...a:any[])=>{calls.push(a);return true;}};
 const verified={view,stale:false,connectionMessage:null,connectionSeen:false,isFresh:()=>true,refresh:async()=>{}};
 const mod=loadSource('client/room-card.tsx',host(os,mr),{
  'client/rpc.ts':{useRpc:()=>async()=>{throw Error('Unexpected derived retry');}},'shared/contracts.ts':{retryDerivedRpc:{}},
  'client/api.ts':{useModels:()=>({data:models})},
  'client/controller-api.ts':{useControllerActions:()=>actions,useControllerOptions:()=>({data:null})},
  'client/verified-room.ts':{useVerifiedRoom:()=>verified},
  'client/panel-target.ts':{requestPanelLine(){}},
  'client/provider-png.ts':{PROVIDER_PNG:{}},
  // The real hook's interval would outlive the miniReact tree; a live clock is enough here.
  'client/tick.ts':{useSecondTick:()=>Date.now(),useLiveElapsed:(ms:number)=>ms},
 });
 const props={item:{data:card.data},host:{id:'h'},agentId:view.controller.agentId,workspaceId:'w',layout:{compact:os==='android'},theme,client:{openPanel(){}}};
 mr.render({type:mod.RoomCard,props});
 return {mr,text:()=>mr.text(),find:(pred:(n:any)=>boolean)=>mr.nodes().find(pred),press:(n:any)=>{assert.ok(n,'node exists');n.props.onPress();mr.render();}};
}
const withDispatch=(view:any,lineId:string,round:number,d:DispatchProgressView)=>({...view,lines:view.lines.map((l:any)=>l.id===lineId?{...l,rounds:l.rounds.map((r:any)=>r.n===round?{...r,dispatch:d}:r)}:l)});

test('U1 dispatch card in_progress: the four steps, the wait counter and 取消派出 all render',async()=>{
 const {f,room,line}=await roomSetup();try{
  const view=buildControllerView(room.state,room.events,undefined,f.service.health());
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='dispatch'&&c.data.lineId===line.id)!;
  const v2=withDispatch(view,line.id,1,dispatch('in_progress',four(['done','current','todo','todo'],[[0,4100],[5000,0],0,0])));
  const h=mountCard(v2,card);
  assert.match(h.text(),/核对模型与档位/);assert.match(h.text(),/建立独立工作区/);assert.match(h.text(),/启动会话/);assert.match(h.text(),/发送任务单/);
  assert.match(h.text(),/已等/);assert.ok(h.find(n=>n.name==='Button'&&n.props.label==='取消派出'),'cancel action');
  assert.ok(!/送出|送达成功/.test(h.text()),'in-flight is never shown as sent');
 }finally{f.cleanup();}
});
test('U1 failed dispatch card: recovery wording and the three existing actions',async()=>{
 const {f,room,line}=await roomSetup();try{
  const view=buildControllerView(room.state,room.events,undefined,f.service.health());
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='dispatch'&&c.data.lineId===line.id)!;
  const steps=four(['done','failed','todo','todo'],[[0,900],[1000,0],0,0]);steps[1].detail='建工作区失败';
  const v2=withDispatch(view,line.id,1,dispatch('failed',steps));
  const h=mountCard(v2,card);
  assert.match(h.text(),/派出失败，待处理/);assert.match(h.text(),/建工作区失败/);
  for(const label of ['返工','改派','放弃'])assert.ok(h.find(n=>n.name==='Button'&&n.props.label===label),label);
 }finally{f.cleanup();}
});
test('U1 unknown dispatch card never shows 已送出; it offers 核对并重试',async()=>{
 const {f,room,line}=await roomSetup();try{
  const view=buildControllerView(room.state,room.events,undefined,f.service.health());
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='dispatch'&&c.data.lineId===line.id)!;
  const v2=withDispatch(view,line.id,1,dispatch('unknown',four(['done','done','done','current'],[[0,900],[900,2000],[2000,3000],[3000,0]])));
  const h=mountCard(v2,card);
  assert.match(h.text(),/不能按已送达看/);assert.ok(!h.text().includes('已送出'));
  assert.ok(h.find(n=>n.name==='Button'&&n.props.label==='核对并重试'));
 }finally{f.cleanup();}
});
test('U1 sent dispatch folds into the one-line 在做 card',async()=>{
 const {f,room,line}=await roomSetup();try{
  const view=buildControllerView(room.state,room.events,undefined,f.service.health());
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='dispatch'&&c.data.lineId===line.id)!;
  const v2=withDispatch(view,line.id,1,dispatch('sent',four(['done','done','done','done'],[[0,900],[900,6400],[6400,7000],[7000,7200]])));
  const h=mountCard(v2,card);
  assert.match(h.text(),/在做：/);assert.ok(!h.text().includes('发送任务单'),'stepper folded away once sent');
 }finally{f.cleanup();}
});

test('U3/U4 delivery card: config columns stay folded until 派发详情; a deviation shows the pale-yellow note',async()=>{
 const {f,room,line}=await roomSetup();try{
  room.append({event:'round_checked',line_id:line.id,round:1,checks:[{name:'workspace-isolation',status:'passed',detail:'副本'},{name:'no-overlap',status:'passed',detail:'不重叠'},{name:'quota',status:'passed',detail:'名额内'},{name:'session-config',status:'passed',detail:'一致'}],verdict:null,result_path:f.copy+'/DELIVERY.md',report:'写好了文件',elapsed_ms:1000});
  const view=buildControllerView(room.state,room.events,undefined,f.service.health());
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='delivery')!;
  const odd={...view,lines:view.lines.map((l:any)=>l.id===line.id?{...l,rounds:l.rounds.map((r:any)=>({...r,receipt:{...receiptBase,requested:{...receiptBase.requested},actual:{provider:'claude',model:'other-1',displayName:'Other',thinking:null,mode:null,fast:null}}}))}:l)};
  const h=mountCard(odd,card);
  assert.ok(!h.find(n=>n.props?.children==='档位'),'档位 row hidden by default');
  assert.ok(!h.find(n=>n.props?.children==='实际派给'),'实际派给 row hidden by default');
  const toggle=h.find(n=>n.name==='Button'&&n.props.label==='派发详情');assert.ok(toggle,'派发详情 toggle');
  h.press(toggle);
  // v4.1 s4: 档位 / 实际派给, the deviation bar, then Git — no 请求/生效/工作目录 rows.
  for(const k of ['档位','实际派给'])assert.ok(h.find(n=>n.props?.children===k),k);
  for(const k of ['请求','生效','工作目录'])assert.ok(!h.find(n=>n.props?.children===k),k+' row is gone');
  assert.equal(h.find(n=>n.name==='Button'&&n.props.label==='收起详情')?.props.iconRight,'ChevronDown','arrow sits after the label');
  assert.match(h.text(),/模型要求「Haiku 5.5」，实际「other-1」/,'deviation bar');
 }finally{f.cleanup();}
});
test('U5 the 核对 badge opens the host popover with all four checks and the boundary note',async()=>{
 const {f,room,line}=await roomSetup();try{
  room.append({event:'round_checked',line_id:line.id,round:1,checks:[{name:'workspace-isolation',status:'passed',detail:'ok'},{name:'no-overlap',status:'passed',detail:'ok'},{name:'quota',status:'passed',detail:'ok'},{name:'session-config',status:'failed',detail:'不一致'}],verdict:null,result_path:f.copy+'/DELIVERY.md',report:'写好了文件',elapsed_ms:1000});
  const view=buildControllerView(room.state,room.events,undefined,f.service.health());
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='delivery')!;
  const h=mountCard(view,card);
  const badge=h.find(n=>n.type==='Pressable'&&n.props?.testID==='room-card-checks');assert.ok(badge,'核对 badge');
  h.press(badge);
  const pop=h.find(n=>n.props?.testID==='popover');assert.ok(pop,'popover open');
  const text=h.mr.text(pop);
  assert.match(text,/插件机械核对/);assert.match(text,/3\/4/);
  assert.match(text,/机械核对通过 ≠ 任务合格/,'boundary note');
 }finally{f.cleanup();}
});
test('U7 the same cards render on android compact: no window listeners, popover stays card-local',async()=>{
 const {f,room,line}=await roomSetup();try{
  room.append({event:'round_checked',line_id:line.id,round:1,checks:[{name:'fact',status:'passed',detail:'verified'}],verdict:null,result_path:f.copy+'/DELIVERY.md',report:'写好了文件',elapsed_ms:1000});
  const view=buildControllerView(room.state,room.events,undefined,f.service.health());
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='delivery')!;
  const h=mountCard(view,card,[],'android');
  assert.ok(h.find(n=>n.props?.testID==='room-card-checks'));
  assert.match(h.text(),/核对 1\/1/);
 }finally{f.cleanup();}
});

// ---- real panel render (panelHarness) ----

test('U2/U6 panel: status words follow the color rules, dispatching gets a hollow ring, the 6px stage bar and 等你 list render',()=>{
 const h=panelHarness();try{
  const l=h.view.lines[0];
  l.phase='running';l.label='运行中';h.render();
  assert.equal(h.find('Text',p=>p.testID==='status-word-L1')?.props.style.color,'accent','运行中 is accent');
  assert.ok(h.find('View',p=>p.testID==='stage-seg-1'),'stage bar segment');
  assert.match(h.text(),/1 运行中/,'stats row counts running');
  l.phase='dispatching';l.label='派出中';l.current={...l.current,dispatch:dispatch('in_progress',four(['done','current','todo','todo'],[[0,900],[900,0],0,0]))};h.render();
  const dot=h.find('View',p=>p.testID==='status-dot-L1')!;
  assert.equal(dot.props.style.backgroundColor,undefined,'hollow ring, no fill');assert.equal(dot.props.style.borderColor,'faint');
  h.view.attention=[{id:'q1',kind:'quiet',title:'L1 没动静',counted:true,lineId:'L1',action:'line-detail'}];h.view.attentionCount=1;h.render();
  const wait=h.find('View',p=>p.testID==='wait-q1');assert.ok(wait,'等你 row');
  assert.equal(wait.props.style.backgroundColor,'bg','等你 row is a plain list row, not a tinted block');
  assert.ok(h.find('View',p=>p.testID==='waiting-head'),'等你 section head');assert.match(h.text(),/等你 1/,'section head: title + count');
 }finally{h.dispose();}
});
test('U2 panel: expanding a running line answers 在做 left-aligned under the selected row',()=>{
 const h=panelHarness();try{
  h.find('Pressable',p=>p.accessibilityLabel?.includes('L1'))!.props.onPress();h.render();
  const detail=h.find('View',p=>p.testID==='panel-line-detail-L1');assert.ok(detail,'expanded detail');
  assert.equal(detail.props.style.backgroundColor,undefined,'expanded content has no own background');
  assert.equal(h.find('View',p=>p.testID==='panel-line-L1')?.props.style,undefined,'the line block itself is untinted');
  assert.ok(h.find('View',p=>Array.isArray(p.style)&&p.style[1]?.backgroundColor==='surface2'),'only the selected row is tinted');
  assert.match(h.text(),/在做：\s*working/);
  for(const label of ['打开会话','停止','收起'])assert.ok(h.find('Button',p=>p.label===label),label);
 }finally{h.dispose();}
});
test('U6 panel: expanded dispatching line carries the live stepper and 取消派出',()=>{
 const h=panelHarness();try{
  const l=h.view.lines[0];l.phase='dispatching';l.label='派出中';l.current={...l.current,dispatch:dispatch('in_progress',four(['done','current','todo','todo'],[[0,900],[900,0],0,0]))};
  h.find('Pressable',p=>p.accessibilityLabel?.includes('L1'))!.props.onPress();h.render();
  // The harness tree keeps nested components unexpanded: assert the stepper element is mounted.
  const stepper=h.nodes().find(n=>typeof n.type==='function'&&n.props?.dispatch?.outcome==='in_progress');
  assert.ok(stepper,'DispatchSteps mounted inside the expanded row');
  assert.deepEqual(stepper.props.dispatch.steps.map((s:any)=>s.key),['config','workspace','session','send']);
  assert.ok(h.find('Button',p=>p.label==='取消派出'),'cancel inside the expanded dispatch row');
  assert.match(h.text(),/1 派出中/,'stats count dispatching separately');
 }finally{h.dispose();}
});
test('U6 panel: pending approvals fold into white 等你 rows and open the confirmation sheet',()=>{
 const h=panelHarness();try{
  h.view.pending=[{id:'p1',decision:null,batchId:'b1',lineId:'L1',input:{title:'写文件',tier:'标准'},config:{alias:'标准',name:'n'},reason:null,receipt:null,dispatchError:null,commandId:'c1'}];
  h.view.attention=[{id:'dispatch-b1',kind:'dispatch',title:'1 条派活等你同意',counted:true,batchId:'b1',pendingIds:['p1'],action:'approve-batch'}];h.view.attentionCount=1;h.render();
  const row=h.find('Pressable',p=>p.testID==='wait-dispatch-b1-p1-text');assert.ok(row,'per-request 等你 row');
  const look=h.find('Button',p=>p.label==='看看');assert.ok(look,'single-row 看看 button');assert.equal(h.find('Button',p=>p.label==='批准'),undefined,'no approve straight from the row');
  look.props.onPress();h.render();
  const sheet=h.find('Sheet',p=>p.open&&p.title==='派前确认');assert.ok(sheet,'confirmation sheet');
  assert.ok(h.find('Button',p=>p.label==='不派'),'不派 survives inside the sheet');
  assert.ok(h.find('Button',p=>p.label==='批准'),'批准 inside the sheet');
  h.find('Sheet',p=>p.open)!.props.onClose();h.render();row.props.onPress();h.render();assert.ok(h.find('Sheet',p=>p.open&&p.title==='派前确认'),'the row itself also opens the sheet');
 }finally{h.dispose();}
});

// ---- s7: the standalone room page uses the v4.1 cards ----
import {controllerRoomHarness} from './helpers/controller-room-harness.ts';
test('U8 room page 对话: dispatch entries become dispatch cards, result notices become delivery cards',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec);f.fake.responder=()=>({gate:new Promise(()=>{})});await f.service.dispatch(room,{title:'cards',tier:'标准',brief:f.brief,workdir:f.copy});
  const view=buildControllerView(room.state,room.events,undefined,f.service.health(room.id));
  assert.ok(view.conversation.some((e:any)=>e.kind==='dispatch'),'dispatch entry');
  view.conversation.push({kind:'notice',seq:999,ts:new Date().toISOString(),title:'结果通知',text:'L1 回报已核对',lineIds:['L1'],roundRefs:[{lineId:'L1',n:1}]});
  view.conversation.push({kind:'notice',seq:1000,ts:new Date().toISOString(),title:'任务线被打断',text:'L1 被打断',lineIds:['L1']});
  const h=controllerRoomHarness(view);h.render();
  const sent=h.find('ConvDispatchCard');assert.ok(sent,'dispatch card');assert.equal(sent.props.line.id,'L1');
  const delivery=h.find('ConvDeliveryCard');assert.ok(delivery,'delivery card');assert.equal(delivery.props.round.n,1);
  assert.ok(h.find('CardHead',p=>p.title==='任务线被打断'),'other notices keep the card frame');
  assert.ok(h.find('Text',p=>typeof p.children==='object'&&[].concat(p.children).join('').includes('任务台')),'header names the task desk');
 }finally{f.cleanup();}
});

// ---- r2: notices become one-line dividers ----
import {notificationLine} from '../shared/core/notification-display.ts';
test('U9 notificationLine (0.14.1): a short phrase, the time then the title; a checked result reads Lx 交付',()=>{
 assert.equal(notificationLine({title:'L1 回报已核对'},'17:04'),'17:04 · L1 交付');
 assert.equal(notificationLine({title:'L3 主持人返工：请在前台等…'},'09:30'),'09:30 · L3 主持人返工：请在前台等…');
 assert.equal(notificationLine({title:'2 条通知已交给总控'}),'2 条通知已交给总控','no time: title only');
 assert.equal(notificationLine({title:'L1 被打断 · 等你核对'},'08:00'),'08:00 · L1 被打断 · 等你核对');
});

// ---- r3: clocks survive remounts; tool actions read once ----
import {firstSeen,roundClockKey} from '../shared/core/live-clock.ts';
import {actionText} from '../shared/core/dispatch-ui.ts';
test('U10 firstSeen keeps the first sighting of a server value, so a remount does not rewind the clock',()=>{
 const key=roundClockKey('r-u10','L1',2,60_000);
 assert.equal(firstSeen(key,1_000),1_000);
 assert.equal(firstSeen(key,20_000),1_000,'remounted later: still counts from the first sighting');
 assert.equal(firstSeen(roundClockKey('r-u10','L1',2,65_000),20_000),20_000,'a new server value starts its own base');
 assert.equal(actionText('工具：PowerShell'),'PowerShell');assert.equal(actionText('在思考'),'在思考');
});

// ---- r4: an older round's delivery card stops offering 返工 once the line moved on ----
test('U11 a failed-check delivery card offers 返工 only while its round is current and the line is idle',async()=>{
 const {f,room,line}=await roomSetup();try{
  room.append({event:'round_checked',line_id:line.id,round:1,checks:[{name:'fact',status:'failed',detail:'不对'}],verdict:null,result_path:f.copy+'/DELIVERY.md',report:'写好了文件',elapsed_ms:1000});
  const view=buildControllerView(room.state,room.events,undefined,f.service.health());
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='delivery')!;
  const button=(h:any)=>h.find((n:any)=>n.type==='Pressable'&&n.props.accessibilityLabel==='返工');
  const idle=mountCard({...view,lines:view.lines.map((l:any)=>l.id===line.id?{...l,phase:'delivered',done:false}:l)},card);
  assert.ok(button(idle),'current round, line idle: 返工 offered');
  const running=mountCard({...view,lines:view.lines.map((l:any)=>l.id===line.id?{...l,phase:'running',done:false}:l)},card);
  assert.equal(button(running),undefined,'line running again: no 返工 on this card');
  const newer=mountCard({...view,lines:view.lines.map((l:any)=>l.id===line.id?{...l,phase:'delivered',done:false,current:{...l.current,n:2}}:l)},card);
  assert.equal(button(newer),undefined,'a newer round exists: no 返工 on the old card');
 }finally{f.cleanup();}
});

// ---- acceptance M1–M3 ----
import {checkDisplayName,checkUiName} from '../shared/core/check-names.ts';
import {LINE_LABEL,LINE_VIEW_LABEL} from '../shared/core/controller-view.ts';
import {notificationEnvelope,readNotificationDisplay} from '../shared/core/notification-display.ts';
test('M1 server text keeps the 0.13.2 names; only the UI uses the plain-language ones',()=>{
 assert.equal(checkDisplayName('结果文件新鲜'),'结果文件新鲜','controller notices and records keep the ledger name');
 assert.equal(checkDisplayName('末行格式'),'末行格式');
 assert.equal(checkUiName('结果文件新鲜'),'回报文件是本轮新写的');assert.equal(checkUiName('主工作区未改'),'主工作区 Git 状态未变');
 assert.equal(LINE_LABEL.delivered,'已送达');assert.equal(LINE_LABEL.permission,'待批准');
 assert.equal(LINE_VIEW_LABEL.delivered,'等总控验收');assert.equal(LINE_VIEW_LABEL.permission,'等你批准');
 const hash='0123456789abcdef0123456789abcdef01234567',room='12345678-1234-1234-1234-123456789abc';
 const env=notificationEnvelope(room,[{kind:'result',text:`派活 Git ${hash}`,lineId:'L1'}],'全文 '+hash);
 const shown=readNotificationDisplay(env)!;
 assert.ok(shown.summary.includes(hash),'the envelope summary the controller reads keeps the whole hash');
 assert.equal(shown.fullText,'全文 '+hash);
 assert.equal(notificationLine({title:'派活 Git d8fe4095b71c390d1234'}),'派活 Git d8fe409','a hash in a title is shortened for display');
 assert.equal(notificationLine({title:'共 1234567890123 字'}),'共 1234567890123 字','digit runs are not hashes');
});
test('M2 a delivery card whose checks failed reworks through the ordinary rework action',async()=>{
 const {f,room,line}=await roomSetup();try{
  room.append({event:'round_checked',line_id:line.id,round:1,checks:[{name:'fact',status:'failed',detail:'不对'}],verdict:null,result_path:f.copy+'/DELIVERY.md',report:'写好了文件',elapsed_ms:1000});
  const view=buildControllerView(room.state,room.events,undefined,f.service.health());
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='delivery')!;
  const calls:any[]=[];
  const h=mountCard({...view,lines:view.lines.map((l:any)=>l.id===line.id?{...l,phase:'delivered',done:false}:l)},card,calls);
  h.press(h.find((n:any)=>n.type==='Pressable'&&n.props.accessibilityLabel==='返工'));
  const reason=h.find((n:any)=>n.type==='TextInput'&&n.props.placeholder==='一次写清返工理由');assert.ok(reason,'rework sheet open');
  reason.props.onChangeText('补一行');h.mr.render();
  h.find((n:any)=>n.type==='Pressable'&&n.props.accessibilityLabel==='派出返工')!.props.onPress();
  await until(()=>calls.length>0);
  assert.equal(calls[0][0],'rework','not delivery-rework, which the server refuses while a check failed');
  assert.equal(calls[0][1].note,'补一行');
 }finally{f.cleanup();}
});
test('M3 only a host that opts in grows for a grow popover',()=>{
 const src=fs.readFileSync(import.meta.dirname+'/../client/ui.tsx','utf8');
 assert.match(src,/grow: !!asked\.grow && !!allowGrow/);
 assert.match(fs.readFileSync(import.meta.dirname+'/../client/room-card.tsx','utf8'),/<PopoverHost allowGrow /,'timeline cards opt in');
 assert.doesNotMatch(fs.readFileSync(import.meta.dirname+'/../client/app.tsx','utf8'),/allowGrow/,'the room page host does not');
});

// ---- 0.14.1: settled dispatch cards fold to one line; the room page offers 开终验 ----
import {dispatchSettled} from '../shared/core/dispatch-ui.ts';
test('N1 dispatchSettled: only a checked round that is not running folds',()=>{
 assert.equal(dispatchSettled({phase:'queued',checks:[{}]}),true);
 assert.equal(dispatchSettled({phase:'done',checks:[{}]}),true);
 assert.equal(dispatchSettled({phase:'running',checks:[{}]}),false,'running again (rework in the same round) stays a full card');
 assert.equal(dispatchSettled({phase:'permission',checks:[{}]}),false);
 assert.equal(dispatchSettled({phase:'delivered',checks:[]}),false,'not checked yet');
 assert.equal(dispatchSettled({phase:'delivered'}),false);
});
test('N2 timeline dispatch card folds to one line once its round is checked, keeping 在任务台里看',async()=>{
 const {f,room,line}=await roomSetup();try{
  room.append({event:'round_checked',line_id:line.id,round:1,checks:[{name:'fact',status:'passed',detail:'ok'}],verdict:null,result_path:f.copy+'/DELIVERY.md',report:'写好了文件',elapsed_ms:194000});
  const view=buildControllerView(room.state,room.events,undefined,f.service.health());
  const card=roomCards(room.state,room.events).find(c=>c.data.type==='dispatch'&&c.data.lineId===line.id)!;
  const v2=withDispatch(view,line.id,1,dispatch('sent',four(['done','done','done','done'],[[0,900],[900,6400],[6400,7000],[7000,7200]])));
  const h=mountCard(v2,card);
  assert.ok(h.find(n=>n.props?.testID==='room-card-dispatch-settled'),'folded line');
  assert.equal(h.find(n=>n.props?.testID==='room-card-dispatch'),undefined,'no full card');
  assert.match(h.text(),new RegExp(line.id+' 已送出 · delivery'));assert.match(h.text(),/用时 3:14/);
  assert.ok(!h.text().includes('在做'),'no 在做 line once folded');
  assert.ok(h.find(n=>n.name==='Button'&&n.props.label==='在任务台里看'),'the one action stays');
  const phone=mountCard(v2,card,[],'android');
  assert.match(phone.text(),new RegExp(line.id+' · delivery'),'phones drop 已送出 so the title stays readable');assert.ok(!phone.text().includes('用时'),'用时 is on the delivery card');
  const done=mountCard({...v2,lines:v2.lines.map((l:any)=>l.id===line.id?{...l,done:true}:l)},card);
  assert.match(done.text(),/完成 · 用时/,'a line the controller closed reads 完成, not the round phase');
 }finally{f.cleanup();}
});
test('N3 room page delivery card gets 开终验 only while the timeline card would offer it',async()=>{
 const {f,room,line}=await roomSetup();try{
  room.append({event:'round_checked',line_id:line.id,round:1,checks:[{name:'fact',status:'passed',detail:'ok'}],verdict:null,result_path:f.copy+'/DELIVERY.md',report:'写好了文件',elapsed_ms:1000});
  const view=buildControllerView(room.state,room.events,undefined,f.service.health(room.id));
  view.conversation.push({kind:'notice',seq:999,ts:new Date().toISOString(),title:'结果通知',text:'L1 回报已核对',lineIds:[line.id],roundRefs:[{lineId:line.id,n:1}]});
  const h=controllerRoomHarness(view);h.render();
  const card=h.find('ConvDeliveryCard');assert.ok(card,'delivery card');
  assert.equal(typeof card.props.onReview,'function','all checks passed, current round: 开终验 offered');
  card.props.onReview();await until(()=>h.calls.length>0);
  assert.equal(h.calls[0][0],'delivery-review');assert.equal(h.calls[0][1].line,line.id);assert.equal(h.calls[0][1].round,1);
  view.paused=true;h.render();assert.equal(h.find('ConvDeliveryCard').props.onReview,null,'paused room: no 开终验');
 }finally{f.cleanup();}
});
test('N3 a failed check leaves the room page delivery card without 开终验',async()=>{
 const {f,room,line}=await roomSetup();try{
  room.append({event:'round_checked',line_id:line.id,round:1,checks:[{name:'fact',status:'failed',detail:'不对'}],verdict:null,result_path:f.copy+'/DELIVERY.md',report:'写好了文件',elapsed_ms:1000});
  const view=buildControllerView(room.state,room.events,undefined,f.service.health(room.id));
  view.conversation.push({kind:'notice',seq:999,ts:new Date().toISOString(),title:'结果通知',text:'L1 回报已核对',lineIds:[line.id],roundRefs:[{lineId:line.id,n:1}]});
  const h=controllerRoomHarness(view);h.render();
  assert.equal(h.find('ConvDeliveryCard').props.onReview,null);
 }finally{f.cleanup();}
});
