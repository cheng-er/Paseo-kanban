import test from 'node:test';import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';import {until} from './helpers/fake.ts';
import {controllerRoomHarness} from './helpers/controller-room-harness.ts';import {buildControllerView} from '../shared/core/controller-view.ts';
import {clientModule} from './helpers/hook-runtime.ts';import * as controller from '../shared/core/controller.ts';import * as policy from '../shared/core/provider-policy.ts';
import * as reworkSessionModule from '../shared/core/rework-session.ts';
import {reworkNewSession,reworkErrorText} from '../shared/core/rework-session.ts';

// F4-session: 接着做 on an idle delivered line can go straight to a new session from the sheet.
const jsx=(type:unknown,props:unknown)=>({type,props});
function flatten(tree:any){const out:any[]=[];function walk(n:any){if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;out.push(n);walk(n.props?.children);}walk(tree);return out;}
const now=Date.parse('2026-10-09T08:00:00Z');
function view(round:any){const rules=controller.newControllerRules();return {rules,lines:[{id:'L1',current:round,rounds:[round]}]} as any;}

test('F4-session automatic choice: a fresh session when the original is gone or idle past the limit, else reuse',()=>{
 const idleMs=controller.newControllerRules().policies.reworkIdleMs;
 assert.equal(reworkNewSession(view({role:'implementation',agentId:null,idleSince:null,n:1}),'L1',null,now),true,'no session to reuse');
 assert.equal(reworkNewSession(view({role:'implementation',agentId:'a',idleSince:new Date(now-idleMs-1000).toISOString(),n:1}),'L1',null,now),true,'idle past the limit');
 assert.equal(reworkNewSession(view({role:'implementation',agentId:'a',idleSince:new Date(now-1000).toISOString(),n:1}),'L1',null,now),false,'recently idle reuses');
 assert.equal(reworkNewSession(view({role:'implementation',agentId:'a',idleSince:new Date(now-idleMs-1000).toISOString(),n:1}),'L1',false,now),false,'an explicit choice wins');
 assert.equal(reworkNewSession(view({role:'implementation',agentId:'a',idleSince:null,n:1}),'L1',true,now),true);
 assert.equal(reworkNewSession(view({role:'implementation',agentId:null,idleSince:null,n:1}),'L1',false,now),true,'nothing to reuse, whatever was picked');
});

test('F4-session the server refusal points at the 会话 option; other errors pass through',()=>{
 assert.equal(reworkErrorText('原会话空闲或上下文超过阈值，请加 --new-session'),'原会话闲置太久或上下文太满，不能沿用。请在「会话」里选「新会话」再派。');
 assert.equal(reworkErrorText('房间已暂停'),'房间已暂停');
 assert.equal(reworkErrorText(null),null);
});

test('F4-session the rework sheet offers 新会话 / 沿用第 n 轮的会话 and explains the automatic choice',()=>{
 const picks:any[]=[];
 const module:any=clientModule('client/round-choice.tsx',{'../shared/core/rework-session.ts':reworkSessionModule,'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'Fragment'},'react-native':{Text:'Text',View:'View'},'../shared/core/controller.ts':controller,'../shared/core/provider-policy.ts':policy,'./api.ts':{useModels:()=>({data:{models:[]}})},'./controller-api.ts':{useControllerOptions:()=>({data:{availability:policy.DEFAULT_PROVIDER_POLICY}})},'./ui.tsx':{Select:'Select',usePalette:()=>({small:{},t:{}})},'./cfg-sheet.tsx':{cfgLine:()=>'cfg'}});
 const idleMs=controller.newControllerRules().policies.reworkIdleMs;
 const v=view({role:'implementation',requestedTier:'照做',agentId:'a',idleSince:new Date(Date.now()-idleMs-60000).toISOString(),n:2});
 const props:any={view:v,lineId:'L1',tier:'',model:'',onTier(){},onModel(){},session:null,onSession:(x:any)=>picks.push(x)};
 let nodes=flatten(module.RoundChoice(props));const select=nodes.find(n=>n.props?.testID==='round-choice-session');
 assert.ok(select,'a 会话 select is in the sheet');assert.equal(select.props.label,'会话');assert.equal(select.props.value,'新会话');
 assert.equal(select.props.items.map((i:any)=>i.label).join('|'),'新会话|沿用第 2 轮的会话');
 assert.match(String(nodes.find(n=>n.props?.testID==='round-choice-session-hint').props.children),new RegExp(`已闲置超过 ${Math.round(idleMs/60000)} 分钟，默认开新会话`));
 select.props.items[1].onPress();select.props.items[0].onPress();assert.deepEqual(picks,[false,true]);
 nodes=flatten(module.RoundChoice({...props,session:false}));
 assert.equal(nodes.find(n=>n.props?.testID==='round-choice-session').props.value,'沿用第 2 轮的会话');
 assert.equal(nodes.find(n=>n.props?.testID==='round-choice-session-hint'),undefined,'no hint once the user picked');
 assert.equal(flatten(module.RoundChoice({...props,restart:true})).find(n=>n.props?.testID==='round-choice-session'),undefined,'重新开始 is always a new session; no choice there');
});

test('F4-session the server refuses reuse on an idle line and accepts the same rework as a new session',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'idle line',tier:'复杂',brief:f.brief,workdir:f.copy});
  const impl=await f.sent(room);await until(()=>f.fake.agents.get(impl.agentId)!.status==='idle');const line=room.state.controller!.lines[0];
  if(!line.rounds.at(-1)!.idleSince)room.append({event:'round_turn_ended',line_id:line.id,round:1,turn_id:null,elapsed_ms:0});
  assert.ok(room.state.controller!.lines[0].rounds.at(-1)!.idleSince);room.state.controller!.rules.policies.reworkIdleMs=1;await new Promise(r=>setTimeout(r,20));
  await assert.rejects(f.service.rework(room,line.id,'',false,undefined,undefined,undefined,'go on'),/--new-session/);
  const v=buildControllerView(room.state,room.events,undefined,f.service.health());
  assert.equal(reworkNewSession(v,line.id,null),true,'the sheet would already default to a new session here');
  await f.service.rework(room,line.id,'',true,undefined,undefined,undefined,'go on');
  const latest=room.state.controller!.lines[0].rounds.at(-1)!;assert.equal(latest.n,2);assert.equal(latest.newSession,true);
 }finally{f.cleanup();}
});

test('F4-session the room page sends new-session with 接着做 and shows the refusal inside the sheet',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'sheet line',tier:'复杂',brief:f.brief,workdir:f.copy});
  const impl=await f.sent(room);await until(()=>f.fake.agents.get(impl.agentId)!.status==='idle');await f.service.stop(room,impl.line.id);
  const ui=controllerRoomHarness(buildControllerView(room.state,room.events,undefined,f.service.health()));
  ui.find('Seg')!.props.onChange('lines');ui.render();
  const menu=ui.find('MenuButton',p=>p.a11yLabel==='L1 更多');
  if(menu)menu.props.items.find((i:any)=>i.id==='rework').onPress();else ui.find('Button',p=>p.testID==='rework-L1')!.props.onPress();
  ui.render();
  const choice=ui.find('RoundChoice')!;assert.equal(choice.props.session,null);assert.equal(typeof choice.props.onSession,'function');
  choice.props.onSession(true);ui.find('Field',p=>p.testID==='controller-round-note')!.props.onChangeText('接着做');ui.render();
  await ui.find('Button',p=>p.testID==='controller-round-submit')!.props.onPress();
  const call=ui.calls.at(-1)!;assert.equal(call[0],'rework');assert.equal(call[1]['new-session'],true);
  (ui.actions as any).error='原会话空闲或上下文超过阈值，请加 --new-session';ui.render();
  const shown=ui.find('Text',p=>p.testID==='round-choice-error');
  assert.equal(shown?.props.children,'原会话闲置太久或上下文太满，不能沿用。请在「会话」里选「新会话」再派。');
 }finally{f.cleanup();}
});
