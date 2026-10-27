import test from 'node:test';import assert from 'node:assert/strict';
import {receiptFacts} from '../shared/core/dispatch-receipt.ts';
import {miniReact,loadSource} from './helpers/mini-react.ts';

const models={models:[{id:'claude-haiku-5-5',name:'Haiku 5.5',note:null,thinking:[{id:'low',label:'低'}],defaultThinking:'low'},{id:'claude-opus-5-5',name:'Opus 5.5',note:null,thinking:[{id:'xhigh',label:'更高'}],defaultThinking:'xhigh'}],defaultModel:'claude-haiku-5-5',fetchedAt:'',error:null};
const theme={colors:new Proxy({},{get:(_t,k)=>k==='foreground'?'#111111':'#ffffff'})};
const rn=(mr:ReturnType<typeof miniReact>)=>({'react':mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{Text:'Text',View:'View',Pressable:'Pressable',Image:'Image',Platform:{OS:'web',select:(o:any)=>o.web??o.default},Keyboard:{metrics:()=>null,addListener:()=>({remove(){}}),dismiss(){}},BackHandler:{addEventListener:()=>({remove(){}})}},'@getpaseo/plugin/client/react-native':{Icon:'Icon',Modal:'Modal',ScrollView:'ScrollView',TextInput:'TextInput'}});

const tier:any={name:'Haiku 5.5 · 照做',alias:'照做',provider:'claude',model:'claude-haiku-5-5',thinking:'low',mode:'bypassPermissions'};
const receipt:any={requested:{tier:'照做',model:null,config:tier},effective:tier,actual:{displayName:'Haiku 5.5'},session:'新会话',commandId:null,callerChecked:true};

test('F5-receipt receipts use model display names, the provider name and Chinese thinking strengths',()=>{
 const name=(provider:string,model:string)=>provider==='claude'?models.models.find(m=>m.id===model)?.name??null:null;
 const facts=receiptFacts(receipt,name);
 assert.equal(facts[0],'请求：照做 · Haiku 5.5');
 assert.equal(facts[1],'生效：Haiku 5.5 · 照做 · Claude · Haiku 5.5 · 思考 低');
 assert.doesNotMatch(facts.join('\n'),/claude-haiku-5-5|思考 low|· claude ·/);
 const opus={...tier,name:'Opus 5.5 · 高风险',model:'claude-opus-5-5',thinking:'xhigh'};
 assert.equal(receiptFacts({...receipt,requested:{tier:'高风险',model:null,config:opus},effective:opus},name)[1],'生效：Opus 5.5 · 高风险 · Claude · Opus 5.5 · 思考 更高');
 assert.equal(receiptFacts(receipt)[0],'请求：照做 · claude-haiku-5-5','without the model directory the frozen id stays');
});

test('F5-receipt the rendered receipt looks names up in the model directory',()=>{
 const mr=miniReact();
 const ui=loadSource('client/ui.tsx',rn(mr),{'client/provider-png.ts':{PROVIDER_PNG:{}}});
 const mod=loadSource('client/round-receipt.tsx',rn(mr),{'client/api.ts':{useModels:(provider:string|null)=>({data:provider==='claude'?models:undefined})},'client/ui.tsx':ui});
 mr.render({type:ui.PaletteProvider,props:{theme,narrow:false,children:{type:mod.RoundReceipt,props:{receipt}}}});
 const text=mr.nodes().filter(n=>n.type==='Text').map(n=>[].concat(n.props.children).join('')).join('\n');
 assert.match(text,/请求：照做 · Haiku 5\.5/);assert.match(text,/生效：Haiku 5\.5 · 照做 · Claude · Haiku 5\.5 · 思考 低/);
});

test('F5-create the new-room summary names the controller mode through the mode-name table',()=>{
 const mr=miniReact();
 const caps:any={version:1,userConfig:{},providers:{claude:{label:'Claude',aliases:[]},codex:{label:'Codex',aliases:[]}},entries:[{provider:'claude',mode:'bypassPermissions',label:'Claude · Bypass'},{provider:'codex',mode:'full-access',label:'Codex · Full access'}]};
 const ui=loadSource('client/ui.tsx',rn(mr),{'client/provider-png.ts':{PROVIDER_PNG:{}}});
 const form=loadSource('client/controller-create-form.tsx',{...rn(mr),
  '@getpaseo/plugin/client':{useSettings:()=>({status:'loading',values:{recent:[]}})},
  '@tanstack/react-query':{useQuery:()=>({data:[{id:'claude/claude-haiku-5-5',title:'Haiku 5.5',provider:'claude',model:'claude-haiku-5-5',thinking:'low',enabled:true}]})},
 },{'client/controller-settings.tsx':{TaskSettingsLink:'TaskSettingsLink'},'client/ui.tsx':ui,'client/rpc.ts':{useRpc:()=>async()=>({models:[]})},'shared/contracts.ts':{modelsRpc:{}},'shared/controller-settings.ts':{controllerSettings:{}},
  'client/api.ts':{useModels:()=>({data:models})},
  'client/controller-api.ts':{useControllerCreate:()=>async()=>({ok:false}),useControllerOptions:()=>({data:{capabilities:caps,rulesDefaults:null}})}});
 mr.render({type:ui.PaletteProvider,props:{theme,narrow:false,children:{type:ui.PopoverHost,props:{children:{type:form.ControllerCreateForm,props:{catalog:{capabilities:caps},onCancel(){},onCreated(){}}}}}}});
 const pick=mr.nodes().find(n=>n.type==='Pressable'&&n.props.testID==='controller-model-claude-claude-haiku-5-5');assert.ok(pick);pick!.props.onPress();mr.render();
 const text=mr.nodes().filter(n=>n.type==='Text').map(n=>[].concat(n.props.children).join('')).join('\n');
 assert.match(text,/Claude · Haiku 5\.5 · 跳过授权/);
 assert.doesNotMatch(text,/· bypass/);
});

test('F5-rules a rejected policy value names the field as the rules table does, not by its key',async()=>{
 const {controllerFixture}=await import('./helpers/controller-fixture.ts');
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);const rules=structuredClone(room.state.controller!.rules);rules.policies.maxRunning=0;
  await assert.rejects(f.service.changeRules(room,rules,null,room.state.lastSeq),(e:any)=>{assert.equal(e.message,'「同时在跑 · 上限条数」必须是正整数');assert.doesNotMatch(e.message,/maxRunning/);return true;});
 }finally{f.cleanup();}
});

test('F5-notice a policy change in the rules-changed notice names the field as the rules table does and says durations in minutes',async()=>{
 const {ruleChanges,newControllerRules}=await import('../shared/core/controller.ts');
 const before=newControllerRules(),after=structuredClone(before);
 after.policies.reworkIdleMs=60000;after.policies.maxRunning=before.policies.maxRunning+1;after.policies.quietMs=90000;after.policies.reportChars=before.policies.reportChars+50;after.policies.reworkTokens=before.policies.reworkTokens+1000;
 const changes=ruleChanges(before,after);
 assert.ok(changes.includes(`派活规矩「返工原会话空闲阈值」：${before.policies.reworkIdleMs/60000} 分钟 → 1 分钟`),changes.join('\n'));
 assert.ok(changes.includes(`派活规矩「同时在跑」：${before.policies.maxRunning} 条 → ${after.policies.maxRunning} 条`));
 assert.ok(changes.includes(`派活规矩「没有动静阈值」：${before.policies.quietMs/60000} 分钟 → 1.5 分钟`));
 assert.ok(changes.includes(`派活规矩「回报长度」：${before.policies.reportChars} 字 → ${after.policies.reportChars} 字`));
 assert.ok(changes.includes(`派活规矩「返工上下文阈值」：${before.policies.reworkTokens} tokens → ${after.policies.reworkTokens} tokens`));
 assert.doesNotMatch(changes.join('\n'),/maxRunning|reworkIdleMs|quietMs|reportChars|reworkTokens|60000/);
});

test('F5-notice the server sends the readable policy change to the controller',async()=>{
 const {controllerFixture}=await import('./helpers/controller-fixture.ts');
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);const rules=structuredClone(room.state.controller!.rules);rules.policies.reworkIdleMs=60000;
  await f.service.changeRules(room,rules,null,room.state.lastSeq);
  const text=JSON.stringify(room.events.slice(-12));
  assert.match(text,/派活规矩「返工原会话空闲阈值」：\d+(\.\d+)? 分钟 → 1 分钟/);
  assert.doesNotMatch(text,/派活规矩 reworkIdleMs/);
 }finally{f.cleanup();}
});
