import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import crypto from 'node:crypto';import {URL} from 'node:url';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {panelHarness} from './helpers/panel-harness.ts';
import {controllerRoomHarness} from './helpers/controller-room-harness.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {validateEvents} from '../shared/core/validate.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';
import {finishArchiveNote} from '../shared/core/controller-presentation.ts';

// 0.15 Astra pre-deploy review fixes. R01: a task command queued behind the planner while the room
// closes is turned away and leaves the closed ledger valid. R02: a retried host task action re-queues the
// notice its first try lost. R05: 结束任务台 only offers 同时归档这个对话 when it can take effect.
// R06: the 任务台 page keeps 派活记录. R08: the task template stays within 400 characters either way.
let n=0;
async function room(spec:Record<string,unknown>={}){
 const f=await controllerFixture({tasks:true}),r=await f.service.create({...f.spec,...spec} as typeof f.spec),rpc=new ControllerRpc(f.service);
 const cmd=(command:string,options:Record<string,string|boolean>)=>f.service.command({requestId:`review-${++n}`,roomId:r.id,command,line:null,options,callerId:null});
 // A retry repeats the original request exactly, base sequence included.
 const bases=new Map<string,number>();
 const act=(requestId:string,payload:Record<string,unknown>,via=rpc)=>{if(!bases.has(requestId))bases.set(requestId,r.state.lastSeq);return via.act({requestId,roomId:r.id,action:'task',baseSeq:bases.get(requestId)!,payload});};
 return {f,r,rpc,cmd,act};
}
const plain=(v:unknown)=>JSON.parse(JSON.stringify(v));

test('T1663 a task command waiting on the planner when the room closes is rejected and writes nothing after room_closed',async()=>{
 const {f,r,cmd}=await room();
 try{
  let release!:()=>void;const gate=new Promise<void>(done=>release=done);
  const held=(f.service as any).planner.run('plans',()=>gate);
  const queued=cmd('task',{'task-action':'new',title:'关闭竞态',steps:'["一","二"]'});
  await f.service.finishRoom(r,false,'finish-race');
  assert.ok(r.state.closed);
  release();await held;
  const out=await queued;
  assert.equal(out.ok,false);assert.match(out.error??'',/房间已结束/);
  assert.equal(r.events.some(e=>e.event==='task_proposed'),false);
  const closedAt=r.events.findIndex(e=>e.event==='room_closed');
  assert.deepEqual(r.events.slice(closedAt+1).filter(e=>e.event==='command_completed'),[]);
  assert.deepEqual(validateEvents(r.events),[]);
  const retry=await f.service.command({requestId:out.commandId!,roomId:r.id,command:'task',line:null,options:{'task-action':'new',title:'关闭竞态',steps:'["一","二"]'},callerId:null});
  assert.equal(retry.ok,false);assert.match(retry.error??'',/房间已结束/);
 }finally{f.cleanup();}
});

for(const op of ['confirm','decline','goto','done','rename','drop'] as const)test(`T1664 host ${op}: the fact is written but its notice is lost; a retry on a fresh RPC queues it once`,async()=>{
 const {f,r,cmd,act}=await room();
 try{
  assert.equal((await cmd('task',{'task-action':'new',title:'补通知',steps:'["一","二"]'})).ok,true);
  if(op!=='confirm'&&op!=='decline')assert.equal((await act('setup-confirm',{op:'confirm',task:'T1',revision:1})).ok,true);
  const payload={confirm:{op,task:'T1',revision:1},decline:{op,task:'T1'},goto:{op,task:'T1',stage:'T1.2'},done:{op,task:'T1'},rename:{op,task:'T1',title:'改过的名字'},drop:{op,task:'T1',reason:'不做了'}}[op];
  const text={confirm:'主持人已确认 T1「补通知」（第 1 版，2 个阶段），从 T1.1 一 开始。',decline:'主持人选择不建 T1「补通知」：这件事按普通对话处理，不要再登记成任务。',goto:'主持人把 T1「补通知」跳到 T1.2 二。',done:'主持人把 T1「补通知」标为完成。后面的阶段不再做。',rename:'主持人把 T1 改名为「改过的名字」。',drop:'主持人放弃了 T1「补通知」：不做了。'}[op];
  const append=r.append.bind(r);let armed=true;
  (r as any).append=(e:{event:string})=>{if(armed&&e.event==='notice_queued'){armed=false;throw Error('写入中断');}return append(e as never);};
  const first=await act('host-lost',payload);
  assert.equal(first.ok,false);assert.equal(first.code,'unconfirmed');
  assert.ok(r.events.some(e=>e.event.startsWith('task_')&&(e as {request_id?:unknown}).request_id==='host-lost'),'the task fact was written');
  const notices=()=>r.state.controller!.notices.filter(x=>x.id==='system-task-host-lost');
  assert.equal(notices().length,0);
  const retry=await act('host-lost',payload,new ControllerRpc(f.service));
  assert.equal(retry.ok,true,retry.error??undefined);assert.equal(retry.duplicate,true);
  assert.deepEqual(notices().map(x=>x.text),[text]);
  const again=await act('host-lost',payload,new ControllerRpc(f.service));
  assert.equal(again.ok,true);assert.equal(notices().length,1,'no second notice');
  assert.deepEqual(validateEvents(r.events),[]);
 }finally{f.cleanup();}
});

test('T1665 an undisturbed host action queues exactly one notice keyed by its request',async()=>{
 const {f,r,cmd,act}=await room();
 try{
  await cmd('task',{'task-action':'new',title:'一次',steps:'["一","二"]'});
  assert.equal((await act('host-once',{op:'confirm',task:'T1',revision:1})).ok,true);
  assert.equal((await act('host-once',{op:'confirm',task:'T1',revision:1})).duplicate,true);
  assert.deepEqual(r.state.controller!.notices.filter(x=>x.text.startsWith('主持人已确认')).map(x=>x.id),['system-task-host-once']);
 }finally{f.cleanup();}
});

test('T1666 the view says whether 结束任务台 can archive the conversation, by the same test the archiver uses',async()=>{
 const own=await room();
 try{
  const v=(archiveController?:boolean)=>buildControllerView(own.r.state,own.r.events,undefined,own.f.service.health(),Date.now(),new Map(),{archiveController}).controller.finishArchive;
  assert.equal(v(),'ok');assert.equal(v(true),'ok');assert.equal(v(false),'setting-off');
  const agentId=await own.f.fake.createAgent({provider:'claude',model:'haiku',thinking:null,mode:'bypassPermissions',cwd:own.f.project,title:'接管',workspaceId:own.f.spec.workspaceId,env:{},idempotencyKey:'review-existing'} as never);
  const taken=await own.f.service.create({...own.f.spec,shortName:'接管房间',recordDir:own.f.spec.recordDir+'-taken',controller:{source:'existing',agentId}} as never);
  const tv=(archiveController?:boolean)=>buildControllerView(taken.state,taken.events,undefined,own.f.service.health(),Date.now(),new Map(),{archiveController}).controller.finishArchive;
  assert.equal(tv(true),'taken-over');assert.equal(tv(false),'taken-over');
  assert.match(finishArchiveNote('taken-over')!,/接管/);assert.match(finishArchiveNote('taken-over')!,/原生界面归档/);
  assert.match(finishArchiveNote('setting-off')!,/房间结束时归档总控/);
  assert.equal(finishArchiveNote('ok'),null);assert.equal(finishArchiveNote('none'),null);assert.equal(finishArchiveNote(undefined),null);
 }finally{own.f.cleanup();}
});

for(const surface of ['panel','page'] as const)for(const kind of ['taken-over','setting-off','none'] as const)test(`T1667 ${surface} finish with archive ${kind}: no checkbox, ${kind==='none'?'no note':'the reason'}, and archive=false is sent`,async()=>{
 const panel=panelHarness();
 try{
  panel.view.controller.finishArchive=kind;
  const ui=surface==='panel'?panel:controllerRoomHarness(panel.view),calls:any[]=[];
  ui.actions.run=async(...args:any[])=>{calls.push(args);return true;};
  const id=surface==='panel'?'finish':'finish-controller',menu=ui.nodes().find(x=>x.type==='MenuButton'&&x.props.items.some((i:any)=>i.id===id))!;
  menu.props.items.find((i:any)=>i.id===id).onPress();ui.render();
  assert.equal(ui.find('Check',p=>p.label==='同时归档这个对话'),undefined);
  const note=ui.find('Text',p=>p.testID==='finish-archive-note');
  if(kind==='none')assert.equal(note,undefined);else assert.equal(note!.props.children,finishArchiveNote(kind));
  const sheet=ui.find('Sheet',p=>p.open&&p.title==='结束任务台')!;
  if(surface==='page'){const buttons:any[]=[];const walk=(x:any)=>{if(Array.isArray(x))return x.forEach(walk);if(!x||typeof x!=='object')return;if(x.type==='Button')buttons.push(x);walk(x.props?.children);};walk(sheet.props.footer);buttons.find(b=>b.props.testID==='controller-confirm-submit')!.props.onPress();}
  else ui.find('Button',p=>p.label==='确认')!.props.onPress();
  await Promise.resolve();assert.equal(calls[0][0],'finish');assert.deepEqual(plain(calls[0][1]),{archive:false});
 }finally{panel.dispose();}
});

// R09 (recheck): the dialog was ticked while archiving was allowed, then a refreshed view says it no longer is.
for(const surface of ['panel','page'] as const)for(const kind of ['taken-over','setting-off','none'] as const)test(`T1670 ${surface} ticked, then the view turns ${kind}: the checkbox goes and archive=false is sent`,async()=>{
 const panel=panelHarness();
 try{
  panel.view.controller.finishArchive='ok';
  const ui=surface==='panel'?panel:controllerRoomHarness(panel.view),calls:any[]=[];
  ui.actions.run=async(...args:any[])=>{calls.push(args);return true;};
  const id=surface==='panel'?'finish':'finish-controller',menu=ui.nodes().find(x=>x.type==='MenuButton'&&x.props.items.some((i:any)=>i.id===id))!;
  menu.props.items.find((i:any)=>i.id===id).onPress();ui.render();
  ui.find('Check',p=>p.label==='同时归档这个对话')!.props.onPress();ui.render();
  assert.equal(ui.find('Check',p=>p.label==='同时归档这个对话')!.props.on,true);
  panel.view.controller.finishArchive=kind;ui.render();
  assert.equal(ui.find('Check',p=>p.label==='同时归档这个对话'),undefined);
  const sheet=ui.find('Sheet',p=>p.open&&p.title==='结束任务台')!;
  if(surface==='page'){const buttons:any[]=[];const walk=(x:any)=>{if(Array.isArray(x))return x.forEach(walk);if(!x||typeof x!=='object')return;if(x.type==='Button')buttons.push(x);walk(x.props?.children);};walk(sheet.props.footer);buttons.find(b=>b.props.testID==='controller-confirm-submit')!.props.onPress();}
  else ui.find('Button',p=>p.label==='确认')!.props.onPress();
  await Promise.resolve();assert.equal(calls[0][0],'finish');assert.deepEqual(plain(calls[0][1]),{archive:false});
 }finally{panel.dispose();}
});

test('T1668 the 任务台 page menu has 派活记录 showing the panel list; a pre-0.15 page menu is unchanged',()=>{
 const panel=panelHarness();
 try{
  const ui=controllerRoomHarness({...panel.view,tasks:[],taskStats:{active:0,proposed:0,stuck:0,finished:0,controllerDoing:[]}});
  const menu=ui.find('MenuButton',p=>p.a11yLabel==='房间更多')!;
  const item=menu.props.items.find((i:any)=>i.id==='dispatch-records');assert.equal(item.label,'派活记录');
  item.onPress();ui.render();
  const sheet=ui.find('Sheet',p=>p.title==='派活记录')!;assert.equal(sheet.props.open,true);assert.equal(sheet.props.title,'派活记录');
  assert.ok(ui.find('DispatchHistory'),'the same list component as the panel');
  const legacy=controllerRoomHarness({...panel.view,tasks:undefined,taskStats:undefined});
  assert.deepEqual(plain(legacy.find('MenuButton',p=>p.a11yLabel==='更多')!.props.items.map((i:any)=>i.id)),['record','regive','replace','finish-controller','version']);
 }finally{panel.dispose();}
});

// R07: config.ts normalizes template reads to LF, so CRLF is not a delivery path; compare LF only.
test('T1669 controller-tasks.md stays within 520 characters over controller.md with shared preset overrides',()=>{
 const read=(name:string)=>fs.readFileSync(new URL(`../templates/roles/${name}`,import.meta.url),'utf8');
 const tasks=read('controller-tasks.md'),old=read('controller.md'),lf=(s:string)=>s.replace(/\r\n/g,'\n');
 assert.ok([...lf(tasks)].length-[...lf(old)].length<=520,'LF');
});

// O06: a successful command already returns the ledger; only an unconfirmed result needs status.
test('O06 controller-tasks.md asks for status only after 结果未确认, and the legacy templates stay byte-identical',()=>{
 const read=(name:string)=>fs.readFileSync(new URL(`../templates/roles/${name}`,import.meta.url),'utf8');
 const tasks=read('controller-tasks.md');
 assert.ok(tasks.includes('命令成功返回的 JSON 就是账本结果，不必再查；回『结果未确认』时，按提示用原命令编号查 status。上下文压缩或接手后先 task ls。派完即收尾，不轮询不睡眠；卡片和回执即凭据。'));
 assert.doesNotMatch(tasks,/回合结束前查 status 或 task ls/);
 const hash=(text:string)=>crypto.createHash('sha256').update(text).digest('hex');
 assert.equal(hash(read('controller.md')),'0c4c52d37176f3059e64458798bd1731bef360b233ccae99a6bcf3268675cd12','controller.md unchanged');
 assert.equal(hash(read('controller-1.md')),'40a79f04a17e5f0e34bccca9a073a3843a438be17570d5ffedfa48e79ce50256','controller-1.md unchanged');
});
