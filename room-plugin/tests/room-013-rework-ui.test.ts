import * as reworkSessionModule from '../shared/core/rework-session.ts';
import test from 'node:test';import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';import {until} from './helpers/fake.ts';import {controllerRoomHarness} from './helpers/controller-room-harness.ts';import {buildControllerView} from '../shared/core/controller-view.ts';
import {clientModule} from './helpers/hook-runtime.ts';import * as controller from '../shared/core/controller.ts';import * as policy from '../shared/core/provider-policy.ts';import * as receipts from '../shared/core/dispatch-receipt.ts';
const jsx=(type:unknown,props:unknown)=>({type,props});
function flatten(tree:any){const out:any[]=[];function walk(n:any){if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;out.push(n);walk(n.props?.children);}walk(tree);return out;}

test('T751 actual standalone restart opens the selector and submits the selected tier and model',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec),out=await f.service.dispatch(room,{title:'restart choice',tier:'复杂',brief:f.brief,workdir:f.copy});const impl=await f.sent(room);await until(()=>f.fake.agents.get(impl.agentId)!.status==='idle');const line=room.state.controller!.lines[0];room.append({event:'round_interrupted',line_id:line.id,round:1,action:'restart gap',elapsed_ms:0});const ui=controllerRoomHarness(buildControllerView(room.state,room.events,undefined,f.service.health()));ui.find('Seg')!.props.onChange('lines');ui.render();ui.find('Button',p=>p.testID==='restart-L1')!.props.onPress();ui.render();assert.ok(ui.find('Sheet',p=>p.testID==='controller-round-choice'&&p.nativeModal));let choice=ui.find('RoundChoice')!;choice.props.onTier('复杂');choice.props.onModel('different-model');ui.render();await ui.find('Button',p=>p.testID==='controller-round-submit')!.props.onPress();await new Promise(resolve=>setImmediate(resolve));const call=JSON.parse(JSON.stringify(ui.calls.at(-1)!));assert.equal(call[0],'restart');assert.equal(call[1].tier,'复杂');assert.equal(call[1].model,'different-model');assert.equal(call[1].line,'L1');
 }finally{f.cleanup();}
});

test('T751 actual selector uses the resolved provider live directory, rejects Grok options, and shows a missing old tier without crashing',()=>{
 let queried:string|null=null,picked='';const models:any={models:[{id:'fresh-model',name:'Fresh display'},{id:'grok-model',name:'Grok'}]},module=clientModule('client/round-choice.tsx',{'../shared/core/rework-session.ts':reworkSessionModule,'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Text:'Text',View:'View'},'../shared/core/controller.ts':controller,'../shared/core/provider-policy.ts':policy,'./api.ts':{useModels:(provider:string|null)=>{queried=provider;return {data:models};}},'./controller-api.ts':{useControllerOptions:()=>({data:{availability:policy.DEFAULT_PROVIDER_POLICY}})},'./ui.tsx':{Select:'Select',usePalette:()=>({small:{},t:{}})},'./cfg-sheet.tsx':{cfgLine:()=>'cfg'}});
 const rules=controller.newControllerRules(),view:any={rules,lines:[{id:'L1',current:{requestedTier:'复杂',role:'implementation'},rounds:[{requestedTier:'复杂',role:'implementation'}]}]},props:any={view,lineId:'L1',tier:'',model:'',onTier(){},onModel:(id:string)=>picked=id};const nodes=flatten(module.RoundChoice(props)),menus=nodes.filter(n=>n.type==='Select');assert.equal(queried,controller.resolveTier(rules,'复杂','implementation').provider);const items=menus[1].props.items;assert.equal(items.find((item:any)=>item.id==='fresh-model').label,'Fresh display');assert.equal(items.find((item:any)=>item.id==='grok-model').disabled,true);items.find((item:any)=>item.id==='fresh-model').onPress();assert.equal(picked,'fresh-model');
 view.lines[0].rounds[0].requestedTier='removed';assert.doesNotThrow(()=>module.RoundChoice(props));assert.equal(queried,null);assert.ok(flatten(module.RoundChoice(props)).some(n=>n.type==='Text'&&String(n.props.children).includes('档位无法核对')));
});

test('T751 actual receipt renderer retains requested/effective/remap facts and the frozen actual display name',()=>{
 const config=controller.newControllerRules().tiers[2],receipt:any={requested:{tier:'高风险',model:'requested-id',config},effective:config,actual:{displayName:'Frozen Sol',provider:'codex'},remapChain:[{ruleId:'first',from:'高风险',to:'复杂'},{ruleId:'second',from:'复杂',to:'标准'}],session:'新会话',callerChecked:true},module=clientModule('client/round-receipt.tsx',{'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Text:'Text',View:'View'},'../shared/core/dispatch-receipt.ts':receipts,'./api.ts':{useModels:()=>({data:undefined})},'./ui.tsx':{usePalette:()=>({small:{}})}}),text=flatten(module.RoundReceipt({receipt})).filter(n=>n.type==='Text').map(n=>n.props.children).join('\n');assert.match(text,/请求：高风险.*requested-id/);assert.match(text,/生效：/);assert.match(text,/高风险 → 复杂/);assert.match(text,/复杂 → 标准/);assert.match(text,/实际：Frozen Sol · 新会话/);assert.match(text,/调用方已核对/);assert.match(receipts.receiptFacts({...receipt,actual:null}).join('\n'),/实际：模型未知/);
});

test('T751 phone online detail mounts the rework selector and sends the chosen provider tier and model',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),out=await f.service.dispatch(room,{title:'detail rework',tier:'复杂',brief:f.brief,workdir:f.copy});
  const impl=await f.sent(room);await until(()=>f.fake.agents.get(impl.agentId)!.status==='idle');await f.service.stop(room,impl.line.id);
  const ui=controllerRoomHarness(buildControllerView(room.state,room.events,undefined,f.service.health()));
  ui.find('Seg')!.props.onChange('lines');ui.render();ui.find('Pressable',p=>p.accessibilityLabel==='L1 detail rework 详情')!.props.onPress();await new Promise(resolve=>setImmediate(resolve));ui.render();
  assert.ok(ui.find('View',p=>p.testID==='controller-detail'));
  ui.find('Button',p=>p.testID==='rework-L1')!.props.onPress();ui.render();
  assert.ok(ui.find('Sheet',p=>p.testID==='controller-round-choice'&&p.open&&p.nativeModal));
  ui.back();assert.ok(ui.find('View',p=>p.testID==='controller-detail'));assert.equal(ui.find('Sheet',p=>p.testID==='controller-round-choice'&&p.open),undefined);ui.find('Button',p=>p.testID==='rework-L1')!.props.onPress();ui.render();
  ui.find('RoundChoice')!.props.onTier('照做');ui.find('RoundChoice')!.props.onModel('fresh-id');ui.find('Field',p=>p.testID==='controller-round-note')!.props.onChangeText('修正并由另一个模型核对');ui.render();
  await ui.find('Button',p=>p.testID==='controller-round-submit')!.props.onPress();await new Promise(resolve=>setImmediate(resolve));
  const call=ui.calls.at(-1)!;assert.equal(call[0],'rework');assert.equal(call[1].tier,'照做');assert.equal(call[1].model,'fresh-id');assert.equal(call[1].note,'修正并由另一个模型核对');
  await until(()=>!!impl.line.rounds.at(-1)!.receipt?.actual);ui.render();
  assert.ok(ui.find('RoundReceipt',p=>p.receipt?.actual?.displayName==='Sol'));
 }finally{f.cleanup();}
});

test('T751 dispatch cards project the durable three-layer receipt for the exact round',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),out=await f.service.dispatch(room,{title:'frozen card',tier:'复杂',brief:f.brief,workdir:f.copy});
  const {roomCards}=await import('../shared/core/room-cards.ts');
  const line=room.state.controller!.lines[0];await until(()=>!!line.rounds[0].receipt?.actual);
  const card=roomCards(room.state,room.events).find(card=>card.data.type==='dispatch'&&card.data.lineId===out.line)!;
  assert.equal(card.data.rows?.[0].receipt?.actual?.displayName,'Sol');assert.equal(card.data.rows?.[0].receipt?.requested.tier,out.receipt?.requested.tier);
  room.state.controller!.rules.tiers.find(t=>t.alias==='复杂')!.model='later-directory-id';
  const after=roomCards(room.state,room.events).find(next=>next.id===card.id)!;
  assert.equal(after.data.rows?.[0].receipt?.actual?.displayName,'Sol');assert.notEqual(after.data.rows?.[0].receipt?.effective.model,'later-directory-id');
 }finally{f.cleanup();}
});

test('T751 legacy cards remain readable but malformed projected receipts are rejected before rendering',async()=>{
 const {readRoomCard}=await import('../shared/core/room-cards.ts');
 const card:any={schemaVersion:1,roomId:'r',sourceSeq:1,occurredAt:'2026-10-01T00:00:00Z',type:'dispatch',title:'legacy',rows:[{id:'p',title:'x',model:'old',approved:null,reason:''}]};
 assert.ok(readRoomCard(card));card.rows[0].receipt={requested:{tier:'x',model:null,config:null},effective:{name:'x',model:'m'},actual:{displayName:'Frozen'},session:'新会话',remapChain:'bad'};
 assert.equal(readRoomCard(card),null);card.rows[0].receipt.remapChain=[];assert.ok(readRoomCard(card));card.rows[0].receipt.actual.displayName={};assert.equal(readRoomCard(card),null);
});
