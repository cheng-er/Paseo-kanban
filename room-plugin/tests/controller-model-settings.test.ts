import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {miniReact,loadSource} from './helpers/mini-react.ts';
import {flushHooks} from './helpers/hook-runtime.ts';
import * as contracts from '../shared/contracts.ts';
import {controllerSettings} from '../shared/controller-settings.ts';
import {DEFAULT_PROVIDER_POLICY} from '../shared/core/provider-policy.ts';
import {newControllerRules} from '../shared/core/controller.ts';

function harness(initial?:string[],fail=false,hostProviders=['claude']){
 const mr=miniReact(),saved:any[]=[],reads:string[]=[],invalidated:any[]=[];
 const state={fail,saveOk:true,invalidationFails:false,validationError:null as string|null,validated:[] as any[],order:[] as string[]};
 const settings:any={status:'ready',revision:'revision-1',saving:false,saveError:null,values:{providers:{claude:{...DEFAULT_PROVIDER_POLICY.claude,...(initial?{controllerModels:initial}:{})}},recent:[{provider:'claude',model:'haiku',thinking:null,mode:'bypassPermissions'}]}};
 settings.save=async(values:any,revision:string)=>{state.order.push('save');saved.push({values,revision});if(!state.saveOk){settings.saveError='设置已被其他窗口修改';return false;}settings.values=structuredClone(values);settings.revision='revision-2';return true;};
 const models=async(input:any)=>{reads.push(input.provider);if(state.fail)throw Error('模型清单读取失败');return {models:[{id:'haiku',name:'Haiku'},{id:'opus',name:'Opus'}],error:null};};
 const skill=async()=>({ok:true,entries:[],content:null,error:null});
 const validate=async(input:any)=>{state.order.push(input.invalidateOnly?'invalidate':'validate');state.validated.push(input.values);if(input.invalidateOnly&&state.invalidationFails)throw Error('通知失效失败');return {ok:!state.validationError,error:state.validationError};};
 const native=async()=>({error:null,rulesDefaults:{tiers:[{name:'建议组合',purpose:'常规实施',provider:'claude',model:'haiku',thinking:null,mode:null,fast:false,terminal:true,approval:false,independent:false}]},capabilities:{providers:Object.fromEntries(hostProviders.map(id=>[id,{label:id}])),entries:[]},availability:Object.fromEntries(hostProviders.map(id=>[id,id==='offline'?{controller:false,task:false,controllerReason:'测试：未启用',taskReason:'测试：未启用',unavailableReason:'测试：未启用'}:settings.values.providers[id]??{controller:false,task:true,controllerReason:'当总控待实测',taskReason:''}]))});
 const mod=loadSource('client/controller-settings.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{Text:'Text',View:'View'},'@getpaseo/plugin/client/react-native':{ScrollView:'ScrollView'},'@getpaseo/plugin/client':{useSettings:()=>settings},'@tanstack/react-query':{useQueryClient:()=>({invalidateQueries:async(input:any)=>{invalidated.push(input);}})},zod:createRequire(import.meta.url)('zod')},{
  'client/api.ts':{useModels:()=>({data:{models:[{id:'haiku',name:'Haiku',thinking:[],defaultThinking:null}],error:null}})},'shared/contracts.ts':contracts,'shared/controller-settings.ts':{controllerSettings},'client/rpc.ts':{useRpc:(contract:any)=>contract===contracts.modelsRpc?models:contract===contracts.controllerOptionsRpc?native:contract===contracts.controllerSettingsValidateRpc?validate:skill},'client/session-preferences.tsx':{SessionPreferencesForm:'SessionPreferencesForm'},'client/ui.tsx':{Button:'Button',Check:'Check',Field:'Field',Select:'Select',Sheet:'Sheet',PaletteProvider:'PaletteProvider',PopoverHost:'PopoverHost',usePalette:()=>({title:{},body:{},strong:{},small:{},t:{danger:'red'}})},
 });
 mr.render(mr.jsxRuntime.jsx(mod.ControllerSettings,{theme:{},layout:{compact:true}}));
 const settle=async()=>{await flushHooks();mr.render();await flushHooks();mr.render();};
 return {mr,settings,saved,reads,state,invalidated,settle,node:(id:string)=>mr.nodes().find(n=>n.props?.testID===id),button:(label:string)=>mr.nodes().find(n=>n.type==='Button'&&n.props.label===label)};
}
test('0.18 presets: settings suggest, add, rename, reorder and delete shared model combinations',async()=>{
 const h=harness();await h.settle();assert.match(h.mr.text(),/首次自动建议/);assert.match(h.mr.text(),/建议组合/);
 h.node('preset-add')!.props.onPress();h.mr.render();
 h.node('preset-name')!.props.onChangeText('验收');h.mr.render();h.node('preset-purpose')!.props.onChangeText('验收与文案');h.mr.render();
 const model=h.mr.nodes().find(n=>n.type==='Select'&&n.props.label==='模型')!;model.props.items[0].onPress();h.mr.render();
 h.mr.nodes().filter(n=>n.type==='Button'&&n.props.label==='上移')[1].props.onPress();h.mr.render();
 await h.button('保存')!.props.onPress();await h.settle();assert.deepEqual(Array.from(h.saved[0].values.tiers,(t:any)=>t.name),['验收','建议组合']);
 h.node('preset-delete-0')!.props.onPress();h.mr.render();await h.button('保存')!.props.onPress();await h.settle();assert.equal(h.saved[1].values.tiers.length,1);
});
test('0.18 presets: settings render host providers and explain unavailable rows without inventing saved providers',async()=>{
 const h=harness(undefined,false,['new-provider','offline']);await h.settle();
 assert.ok(h.node('task-models-all-new-provider'));
 assert.equal(h.node('task-models-all-claude'),undefined);
 assert.equal(h.node('task-models-all-offline')!.props.disabled,true);
 assert.match(h.mr.text(),/测试：未启用/);
 await h.button('保存')!.props.onPress();await h.settle();
 assert.equal(h.saved[0].values.providers.claude.controller,true,'unlisted saved preferences are preserved');
 assert.equal(h.saved[0].values.providers['new-provider'].task,true);
});
test('settings select and save exact host models while preserving task permissions and recents',async()=>{
 const h=harness();await h.settle();assert.match(h.mr.text(),/主持人模型/);
 h.node('host-models-all-claude')!.props.onPress();h.mr.render();
 h.node('host-model-claude-haiku')!.props.onPress();h.mr.render();
 await h.button('保存')!.props.onPress();await h.settle();
 assert.deepEqual(Array.from(h.saved[0].values.providers.claude.controllerModels),['haiku']);
 assert.equal(h.saved[0].values.providers.claude.task,true);assert.equal(h.saved[0].values.recent[0].model,'haiku');assert.equal(h.saved[0].revision,'revision-1');
 assert.equal(h.node('host-model-claude-haiku')!.props.on,true);assert.equal(h.node('host-model-claude-opus')!.props.on,false);
 assert.deepEqual(Array.from(h.invalidated[0].queryKey),['discussion-room'],'saving refreshes cached choices before reopening creation');
});
test('settings retain missing selected models and report list failures without clearing them',async()=>{
 const h=harness(['retired-model'],true);await h.settle();assert.match(h.mr.text(),/模型清单读取失败/);
 assert.ok(h.node('host-model-claude-retired-model'));await h.button('保存')!.props.onPress();await h.settle();
 assert.deepEqual(Array.from(h.saved[0].values.providers.claude.controllerModels),['retired-model']);
 h.state.fail=false;h.node('host-models-retry')!.props.onPress();await h.settle();assert.ok(h.node('host-model-claude-haiku'));assert.equal(h.node('host-model-claude-retired-model')!.props.label,'retired-model');
});
test('a rejected settings save retains the selection and displays the conflict',async()=>{
 const h=harness(['haiku']);await h.settle();h.state.saveOk=false;
 h.node('host-model-claude-opus')!.props.onPress();h.mr.render();await h.button('保存')!.props.onPress();await h.settle();
 assert.match(h.mr.text(),/其他窗口修改/);assert.equal(h.node('host-model-claude-opus')!.props.on,true);
});

test('0.17.1 task settings search and multiselect preserve all/null and disable with provider',async()=>{
 const h=harness();await h.settle();
 assert.ok(h.node('task-models-all-claude'));
 h.node('task-models-all-claude')!.props.onPress();h.mr.render();
 h.node('task-model-search-claude')!.props.onChangeText('haiku');h.mr.render();
 assert.ok(h.node('task-model-claude-haiku'));assert.equal(h.node('task-model-claude-opus'),undefined);
 h.node('task-model-claude-haiku')!.props.onPress();h.mr.render();
 await h.button('保存')!.props.onPress();await h.settle();
 assert.deepEqual(Array.from(h.saved[0].values.providers.claude.taskModels),['haiku']);
 h.mr.nodes().find(n=>n.type==='Check'&&n.props.label==='可以做任务线')!.props.onPress();h.mr.render();
 assert.equal(h.node('task-model-claude-haiku')!.props.disabled,true);
});

test('0.17.1 task sheets show every allowed model, searchable segments and excluded selection warning',()=>{
 const mr=miniReact(),table:any=structuredClone(DEFAULT_PROVIDER_POLICY),models=Array.from({length:12},(_,i)=>({id:'m'+i,name:'Model '+i,note:null,thinking:[],defaultThinking:null}));
 table.claude.taskModels=models.slice(1).map(m=>m.id);table.codex.taskModels=[];
 const mod=loadSource('client/cfg-sheet.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{Text:'Text',View:'View',Pressable:'Pressable'},'@getpaseo/plugin/client/react-native':{Icon:'Icon'}},{
  'client/api.ts':{useModels:()=>({data:{models,defaultModel:'m0',error:null}})},'client/controller-api.ts':{useControllerOptions:()=>({data:{availability:table}})},'client/ui.tsx':{Button:'Button',Field:'Field',Seg:'Seg',Sheet:'Sheet',Tile:'Tile',usePalette:()=>({body:{},strong:{},small:{},t:{}})},
 });
 const props={open:true,ctx:'tier',provider:'claude',pick:{model:'m0',thinking:null,mode:null},caps:{providers:{claude:{label:'Claude'},codex:{label:'Codex'}},entries:['claude','codex'].map(provider=>({provider,mode:null,write:'unknown',label:provider}))},onPick(){},onProvider(){},onDone(){},onClose(){}};
 const find=(id:string)=>mr.nodes().find(n=>n.props?.testID===id);
 mr.render(mr.jsxRuntime.jsx(mod.SessionConfigSheet,props));
 assert.equal(find('cfg-sheet-model-m0'),undefined);assert.equal(find('cfg-sheet-model-default'),undefined);
 assert.ok(find('cfg-sheet-model-m11'));assert.equal(find('cfg-sheet-models-more'),undefined);
 assert.match(mr.text(),/不在可用清单/);
 const seg=find('cfg-sheet-providers')!;assert.ok(seg);assert.equal(seg.props.options.find((x:any)=>x.value==='codex').disabled,true);assert.match(seg.props.options.find((x:any)=>x.value==='codex').hint,/没有可用执行模型/);
 find('cfg-sheet-model-search')!.props.onChangeText('Model 11');mr.render();assert.ok(find('cfg-sheet-model-m11'));assert.equal(find('cfg-sheet-model-m1'),undefined);
});

test('host configuration sheet filters models without restricting task-line configuration',()=>{
 const mr=miniReact(),picks:any[]=[];
 const modelList={models:['haiku','opus'].map(id=>({id,name:id,note:null,thinking:[],defaultThinking:null})),defaultModel:'opus',error:null};
 const mod=loadSource('client/cfg-sheet.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{Text:'Text',View:'View',Pressable:'Pressable'},'@getpaseo/plugin/client/react-native':{Icon:'Icon'}},{
  'client/api.ts':{useModels:()=>({data:modelList})},'client/controller-api.ts':{useControllerOptions:()=>({data:{availability:DEFAULT_PROVIDER_POLICY}})},'client/ui.tsx':{Button:'Button',Seg:'Seg',Sheet:'Sheet',Tile:'Tile',usePalette:()=>({body:{},strong:{},small:{},row:{},t:{}})},
 });
 const props={open:true,ctx:'new',provider:'claude',pick:{model:'haiku',thinking:null,mode:'bypassPermissions'},caps:null,onPick:(value:any)=>picks.push(value),onDone(){},onClose(){}};
 const find=(id:string)=>mr.nodes().find(n=>n.props?.testID===id);
 mr.render(mr.jsxRuntime.jsx(mod.SessionConfigSheet,{...props,modelAllowed:(model:string|null)=>model==='haiku'}));
 assert.ok(find('cfg-sheet-model-haiku'));assert.equal(find('cfg-sheet-model-opus'),undefined);assert.equal(find('cfg-sheet-model-default'),undefined);
 find('cfg-sheet-model-haiku')!.props.onPress();assert.equal(picks[0].model,'haiku');
 mr.render(mr.jsxRuntime.jsx(mod.SessionConfigSheet,{...props,ctx:'tier'}));
 assert.ok(find('cfg-sheet-model-opus'));assert.ok(find('cfg-sheet-model-default'));
});

test('0.18 presets: room rules link to shared settings and keep room policy edits independent',async()=>{
 const mr=miniReact(),rules=newControllerRules(),table:any=structuredClone(DEFAULT_PROVIDER_POLICY);table.codex.taskModels=[];let saves=0;
 const mod=loadSource('client/controller-rules.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{Text:'Text',View:'View'},'@getpaseo/plugin/client/react-native':{ScrollView:'ScrollView'}},{
  'client/controller-settings.tsx':{TaskSettingsLink:'TaskSettingsLink'},'client/api.ts':{useModels:()=>({data:null})},'client/controller-api.ts':{useControllerOptions:()=>({data:{availability:table}})},'client/session-preferences.tsx':{SessionPreferencesForm:'SessionPreferencesForm'},'client/cfg-sheet.tsx':{SessionConfigSheet:'SessionConfigSheet',cfgLine:()=>''},'client/ui.tsx':{Button:'Button',Check:'Check',Field:'Field',Select:'Select',Tile:'Tile',usePalette:()=>({body:{},strong:{},small:{},t:{warn:'amber'}})},
 });
 mr.render(mr.jsxRuntime.jsx(mod.ControllerRulesPage,{view:{rules,baseSeq:1,rulesSeq:1,closed:false},busy:false,error:null,onSave:async()=>{saves++;return true;},onBack(){}}));
 const node=(id:string)=>mr.nodes().find(n=>n.props?.testID===id),index=rules.tiers.findIndex(t=>t.provider==='codex'),tier=rules.tiers[index];
 assert.equal(node('tier-edit-'+index),undefined);assert.match(mr.text(),/档位在任务台设置里统一维护/);assert.ok(mr.nodes().some(n=>n.type==='TaskSettingsLink'));
 node('policy-maxRunning')!.props.onChangeText('2');mr.render();
 node('controller-rules-save')!.props.onPress();await flushHooks();mr.render();assert.equal(saves,1);

});

test('r1 B01: settings validate the exact draft before write and retain it on live validation failure',async()=>{
 const h=harness();await h.settle();
 for(const reason of ['模型 missing-model 不在 claude 的清单里','模型 Haiku 不能调思考强度']){
  h.state.validationError=reason;await h.button('保存')!.props.onPress();await h.settle();
  assert.equal(h.saved.length,0);assert.ok(h.mr.text().includes(reason));
 }
 h.state.validationError=null;await h.button('保存')!.props.onPress();await h.settle();
 assert.equal(h.saved.length,1);assert.deepEqual(h.saved[0].values,h.state.validated.at(-1));
 assert.deepEqual(h.state.order.slice(-3),['validate','save','invalidate']);
});

test('0.19 r1 a successful settings save clears the draft even if cache invalidation fails',async()=>{
 const h=harness(['haiku']);await h.settle();h.state.invalidationFails=true;
 h.node('host-model-claude-opus')!.props.onPress();h.mr.render();await h.button('保存')!.props.onPress();await h.settle();
 assert.equal(h.saved.length,1);assert.deepEqual(h.state.order,['validate','save','invalidate']);
 assert.doesNotMatch(h.mr.text(),/通知失效失败/);assert.equal(h.invalidated.length,1);
 await h.button('保存')!.props.onPress();await h.settle();
 assert.equal(h.saved[1].revision,'revision-2','the next draft must use the SDK revision after saving');
});
