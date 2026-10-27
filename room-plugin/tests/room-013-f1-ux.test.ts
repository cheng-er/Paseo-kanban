import * as taskPolicy from '../shared/core/provider-policy.ts';
import * as reworkSessionModule from '../shared/core/rework-session.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {URL} from 'node:url';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';
import {cardRecordedTime} from '../shared/core/card-time.ts';
import {CONTROLLER_ACTIVITY_TYPES} from '../server/adapter/paseo.ts';
import {providerDisplayName} from '../shared/core/provider-policy.ts';
import {clientModule,hookRuntime} from './helpers/hook-runtime.ts';
import {controllerRoomHarness} from './helpers/controller-room-harness.ts';
import {newControllerRules} from '../shared/core/controller.ts';
const jsx=(type:unknown,props:unknown)=>({type,props});
function flatten(tree:any){const out:any[]=[];function walk(n:any){if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;out.push(n);walk(n.props?.children);}walk(tree);return out;}

test('F1-A1 dispatch returns dispatching immediately while the round is planned but unsent',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  const out=await f.service.dispatch(room,{title:'fast return',tier:'标准',brief:f.brief,workdir:f.copy});
  assert.equal(out.ok,true);assert.equal(out.status,'dispatching');assert.equal(!!room.state.controller!.lines[0].rounds[0].sent,false);
  await f.sent(room);assert.ok(room.state.controller!.lines[0].rounds[0].sent);
 }finally{f.cleanup();}
});

test('F1-A4 only provider-generated timeline entries count as controller activity',()=>{
 for(const type of ['tool_call','assistant_message','reasoning','compaction'])assert.ok(CONTROLLER_ACTIVITY_TYPES.has(type));
 for(const type of ['user_message','host_message','plugin','notice','controller_silence_observed','turn_started'])assert.ok(!CONTROLLER_ACTIVITY_TYPES.has(type));
});

test('F1-A6 paused rooms show the chip and the one-line explanation on the room page',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  const view=buildControllerView(room.state,room.events,undefined,f.service.health()) as any;view.paused=true;
  const ui=controllerRoomHarness(view);
  assert.ok(ui.find('Button',(p:any)=>p.testID==='controller-paused-chip'));
  assert.ok(flatten(ui.render()).some((n:any)=>n.type==='Text'&&String(n.props.children).includes('房间已暂停：正在跑的线继续')));
 }finally{f.cleanup();}
});

test('F1-B1 takeover surface keeps the ASCII id the host accepts (F4-I5: Chinese text only in the title)',()=>{
 const source=fs.readFileSync(new URL('../index.client.tsx',import.meta.url),'utf8');
 assert.ok(source.includes("addScreen(client,'room-takeover','新建任务台'"));
 assert.equal(/(addSurface|openSurface)\('[^']*[^\x20-\x7e][^']*'/.test(source),false,'非 ASCII 的 screen id 会被宿主拒绝');
 assert.match(source,/openSurface\('room-takeover'\)/);
});

test('F1-B4 controller template documents the plan JSON shape and stays within the length budget',()=>{
 const current=fs.readFileSync(new URL('../templates/roles/controller.md',import.meta.url),'utf8');
 const legacy=fs.readFileSync(new URL('../templates/roles/controller-1.md',import.meta.url),'utf8');
 assert.ok(current.includes('{version:1,stages:[{id,title,items:[{id,title}]}]}'));
 const grew=current.replaceAll("\r","").length-legacy.replaceAll("\r","").length;assert.ok(grew<=400,`template grew ${grew} chars over legacy`);
});

test('F1-B5 host actions queue notices for the controller',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service);
  await f.service.dispatch(room,{title:'notice rework',tier:'标准',brief:f.brief,workdir:f.copy});
  const sent=await f.sent(room);await until(()=>f.fake.agents.get(sent.agentId)!.status==='idle'&&sent.round.sent);
  const out=await rpc.act({requestId:'notice-rework-1',roomId:room.id,action:'rework',baseSeq:room.state.lastSeq,payload:{line:sent.line.id,note:'重做一遍',brief:f.brief}});
  assert.equal(out.ok,true);
  const systems=room.state.controller!.notices.filter(n=>n.kind==='system');
  assert.ok(systems.some(n=>n.text.includes('用户要求返工：重做一遍')),systems.map(n=>n.text).join('|'));
  // F4-I3: saving unchanged rules tells nobody; a real change does.
  const same=await rpc.act({requestId:'notice-rules-0',roomId:room.id,action:'rules',baseSeq:room.state.lastSeq,payload:{rules:structuredClone(room.state.controller!.rules),rulesSeq:room.state.controller!.rulesSeq}});
  assert.equal(same.ok,true);
  assert.ok(!room.state.controller!.notices.some(n=>n.text.includes('主持人改了规则表')),'no notice when nothing changed');
  const edited=structuredClone(room.state.controller!.rules);edited.policies.maxRunning=2;
  const rules=await rpc.act({requestId:'notice-rules-1',roomId:room.id,action:'rules',baseSeq:room.state.lastSeq,payload:{rules:edited,rulesSeq:room.state.controller!.rulesSeq}});
  assert.equal(rules.ok,true);
  assert.ok(room.state.controller!.notices.some(n=>n.text.includes('主持人改了规则表')));
  assert.ok(!room.state.controller!.notices.some(n=>n.text.includes('内容未变')));
 }finally{f.cleanup();}
});

test('F1-B6 status output carries the paused flag',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  const before=await f.service.command({requestId:'st-1',roomId:room.id,command:'status',line:null,options:{},callerId:null});
  assert.equal(before.paused,false);
  await f.service.setPaused(room,true,room.state.lastSeq,'pause-1');
  const after=await f.service.command({requestId:'st-2',roomId:room.id,command:'status',line:null,options:{},callerId:null});
  assert.equal(after.paused,true);
 }finally{f.cleanup();}
});

test('F1-B7 session names do not repeat the role when the tier shares its name',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  room.state.controller!.rules.defaultReviewTier='终验';
  await f.service.dispatch(room,{title:'dedup name',tier:'标准',brief:f.brief,workdir:f.copy});
  const sent=await f.sent(room);await until(()=>f.fake.agents.get(sent.agentId)!.status==='idle'&&sent.round.sent);
  const review=await f.service.dispatch(room,{title:'dedup name',tier:'终验',brief:f.brief,workdir:f.copy,line:sent.line.id,role:'review',newSession:true});
  assert.equal(review.ok,true);
  const round=sent.line.rounds.at(-1)!;await until(()=>!!round.agentId);
  const title=round.sessionName?.title??'';
  assert.equal((title.match(/终验/g)??[]).length,1,title);
 }finally{f.cleanup();}
});

test('F1-B8 markdown tables render aligned instead of raw pipes',()=>{
 const palette:any={body:{},small:{},mono:{},strong:{},faint:{},title:{},row:{},t:{border:'#000'}};
 const react={...hookRuntime().react,createContext:(v:any)=>({_default:v}),useContext:(ctx:any)=>ctx._default===null?palette:ctx._default??palette,useMemo:(fn:any)=>fn(),useCallback:(fn:any)=>fn};
 const module=clientModule('client/ui.tsx',{'react':react,'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Image:'Image',Keyboard:{addListener:()=>({remove(){}}),metrics:()=>null},Platform:{OS:'web'},Pressable:'Pressable',Text:'Text',View:'View'},'@getpaseo/plugin/client':{},'@getpaseo/plugin/client/react-native':{Icon:'Icon',Modal:'Modal',ScrollView:'ScrollView',TextInput:'TextInput'},'./back.ts':{useBackClose(){}},'./popover-place.ts':{EDGE:8,placePopover:()=>({top:0,left:0})},'./provider-png.ts':{PROVIDER_PNG:{}},'./seg-key.ts':{segKey:()=>'',segTabStop:()=>false},'./cache-scope.tsx':{CacheScopeProvider:'CacheScopeProvider',useOptionalCachePartition:()=>null},'../shared/core/provider-policy.ts':{providerDisplayName}});
 const text='| 项 | 状态 |\n| --- | --- |\n| A1 | 通过 |\n| 长一点的项 | 未核对 |\n普通行';
 const tree=flatten((module as any).Markdownish({text}));
 const table=tree.find(n=>typeof n.type==='function'&&n.type.name==='MarkdownTable');
 assert.ok(table,'table block not rendered');
 const inner=flatten(table.type(table.props));
 const rows=inner.filter(n=>n.type==='Text').map(n=>String(n.props.children));
 assert.ok(rows.some((r:string)=>r.includes('项')&&r.includes('状态')));
 assert.ok(!rows.some((r:string)=>r.includes('---')));
 const aligned=rows.find((r:string)=>r.includes('长一点的项'));
 assert.ok(aligned&&/长一点的项\s+未核对/.test(aligned),aligned);
});

test('F1-B9 significantSeq ignores observation-only records',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  const base=buildControllerView(room.state,room.events,undefined,f.service.health());
  assert.equal(base.significantSeq,room.state.lastSeq);
  const before=room.state.lastSeq;
  room.append({event:'controller_activity_observed',agent_id:'controller-agent',at:new Date().toISOString()});
  const after=buildControllerView(room.state,room.events,undefined,f.service.health());
  assert.equal(after.baseSeq,before+1);assert.equal(after.significantSeq,before);
 }finally{f.cleanup();}
});

test('F1-B10 Android back handlers register once per opening so menus on top win',()=>{
 const handlers:(()=>boolean)[]=[];
 const rt=hookRuntime();
 const module=clientModule('client/back.ts',{'react':rt.react,'react-native':{BackHandler:{addEventListener:(_event:string,fn:()=>boolean)=>{handlers.push(fn);return {remove:()=>{const i=handlers.indexOf(fn);if(i>=0)handlers.splice(i,1);}};}},Platform:{OS:'android'}}}) as any;
 const calls:string[]=[];
 rt.render(()=>module.useBackClose(true,()=>calls.push('first')));
 assert.equal(handlers.length,1);
 rt.render(()=>module.useBackClose(true,()=>calls.push('latest')));
 assert.equal(handlers.length,1,'re-render must not re-register ahead of menus opened later');
 handlers[0]();assert.deepEqual(calls,['latest']);
 rt.render(()=>module.useBackClose(false,()=>calls.push('closed')));
 assert.equal(handlers.length,0);
});

test('F1-B11 cards render in the device timezone',()=>{
 const ts='2026-10-07T00:15:00Z';
 const expected=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(ts));
 assert.equal(cardRecordedTime(ts),expected);
 assert.equal(cardRecordedTime(ts,'America/Los_Angeles'),'17:15');
 assert.throws(()=>cardRecordedTime('bad','Asia/Shanghai'));
});

test('F1-B2 rules page: single title in sheet, review-tier label plus explanation, calm on observation drift',async()=>{
 const palette:any={body:{},small:{},mono:{},strong:{},faint:{},title:{},row:{},t:{border:'#000',accent:'#0a0'}};
 const react={...hookRuntime().react,useMemo:(fn:any)=>fn(),useCallback:(fn:any)=>fn,useContext:()=>false};
 const module=clientModule('client/controller-rules.tsx',{'./controller-settings.tsx':{TaskSettingsLink:'TaskSettingsLink'},'../shared/core/provider-policy.ts':taskPolicy,
'../shared/core/controller.ts':await import('../shared/core/controller.ts'),  'react':react,'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Text:'Text',View:'View'},
  '@getpaseo/plugin/client/react-native':{ScrollView:'ScrollView'},
  '../shared/core/transport.ts':await import('../shared/core/transport.ts'),
  './api.ts':{useModels:()=>({data:null})},'./controller-api.ts':{useControllerOptions:()=>({data:null})},
  './session-preferences.tsx':{SessionPreferencesForm:()=>({type:'SessionPreferencesForm',props:{}})},
  './cfg-sheet.tsx':{SessionConfigSheet:'SessionConfigSheet',cfgLine:()=>''},
  './ui.tsx':{Button:'Button',Check:'Check',Field:'Field',MenuButton:'MenuButton',Tile:'Tile',usePalette:()=>palette},
 });
 const base:any={kind:'controller',closed:false,baseSeq:9,significantSeq:9,rules:newControllerRules(),pending:[],lines:[],conversation:[],health:{ready:true,text:'就绪'},controller:{agentId:'a'},attentionCount:0,attention:[]};
 const texts=(v:any,extra:any={})=>flatten(module.ControllerRulesPage({view:v,catalog:undefined,busy:false,error:null,onSave:async()=>true,onBack(){},...extra})).filter(n=>n.type==='Text').map(n=>String(n.props.children));
 assert.ok(!texts(base,{inSheet:true}).includes('规则表'),'in-sheet page repeats the sheet title');
 assert.ok(texts(base).includes('规则表'),'standalone page keeps its title');
 assert.ok(texts(base).some(t=>t.includes('交付卡上的「开终验」默认派给这一档')));
 const changed={...base,baseSeq:11,significantSeq:10};
 assert.ok(!texts(changed).some(t=>t.includes('房间已变化')),'fresh mount follows the newer ledger');
});

test('F1-B2 saving room rules cannot overwrite the shared tier name',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  const rules=structuredClone(room.state.controller!.rules) as any;
  rules.tiers[0].name='我自己的名字';
  rules.tiers[0].nameIsGenerated=false;// 客户端在改名时落此标志（controller-rules.tsx）
  await f.service.changeRules(room,rules,['改名'],room.state.lastSeq,'rename-1');
  assert.equal(room.state.controller!.rules.tiers[0].name,f.tiers[0].name);assert.notEqual(f.tiers[0].name,'我自己的名字');
 }finally{f.cleanup();}
});

test('F1-B2 provider display falls back to a capitalized name',()=>{
 assert.equal(providerDisplayName('devin'),'Devin');assert.equal(providerDisplayName('codex'),'Codex');assert.equal(providerDisplayName('newco'),'Newco');
});

test('F1-B3 client folds live attention into the pill and the server shortens polling while hot',()=>{
 const clientSource=fs.readFileSync(new URL('../index.client.tsx',import.meta.url),'utf8');
 assert.ok(clientSource.includes('roomAttentionFor'),'pill must read the live room view attention');
 const serverSource=fs.readFileSync(new URL('../index.server.ts',import.meta.url),'utf8');
 assert.match(serverSource,/sidebarPollMs:hot\?\d+/);
});

test('F1-B8 interrupted lines offer both 接着做 and 重新开始 through the round-choice selector',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  await f.service.dispatch(room,{title:'interrupted choice',tier:'标准',brief:f.brief,workdir:f.copy});
  const sent=await f.sent(room);await until(()=>f.fake.agents.get(sent.agentId)!.status==='idle');
  room.append({event:'round_interrupted',line_id:sent.line.id,round:1,action:'gap',elapsed_ms:0});
  const ui=controllerRoomHarness(buildControllerView(room.state,room.events,undefined,f.service.health()));
  ui.find('Seg')!.props.onChange('lines');ui.render();
  assert.ok(ui.find('Button',(p:any)=>p.testID==='resume-L1'));assert.ok(ui.find('Button',(p:any)=>p.testID==='restart-L1'));
  ui.find('Button',(p:any)=>p.testID==='resume-L1')!.props.onPress();ui.render();
  assert.ok(ui.find('Sheet',(p:any)=>p.testID==='controller-round-choice'&&p.open),'resume must open the selector like desktop');
 }finally{f.cleanup();}
});

test('F1-B10 round choice shows labeled dropdown selectors',async()=>{
 const palette:any={body:{},small:{},row:{},t:{border:'#000',muted:'#777'}};
 const react={...hookRuntime().react,useMemo:(fn:any)=>fn(),useCallback:(fn:any)=>fn};
 const models:any={models:[{id:'m1',name:'Model One'}]};
 const module=clientModule('client/round-choice.tsx',{'../shared/core/rework-session.ts':reworkSessionModule,
  'react':react,'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Text:'Text',View:'View'},
  '../shared/core/controller.ts':await import('../shared/core/controller.ts'),
  '../shared/core/provider-policy.ts':await import('../shared/core/provider-policy.ts'),
  './api.ts':{useModels:()=>({data:models})},'./controller-api.ts':{useControllerOptions:()=>({data:{}})},
  './ui.tsx':{Select:'Select',usePalette:()=>palette},'./cfg-sheet.tsx':{cfgLine:()=>'cfg'},
 });
 const view:any={rules:newControllerRules(),lines:[{id:'L1',current:{requestedTier:'标准',role:'implementation'},rounds:[{requestedTier:'标准',role:'implementation'}]}]};
 const nodes=flatten((module as any).RoundChoice({view,lineId:'L1',tier:'',model:'',onTier(){},onModel(){}}));
 assert.ok(nodes.some(n=>n.type==='Select'&&n.props?.testID==='round-choice-tier'&&n.props?.label==='档位'));
 assert.ok(nodes.some(n=>n.type==='Select'&&n.props?.testID==='round-choice-model'&&n.props?.label==='模型'));
});
