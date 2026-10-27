import {TaskSettingsLink} from './controller-settings.tsx';
import {useRpc} from './rpc.ts';
import {ScrollView} from '@getpaseo/plugin/client/react-native';
import {useSettings} from '@getpaseo/plugin/client';
import {useQuery} from '@tanstack/react-query';
import {useEffect,useRef,useState} from 'react';
import {Text,View} from 'react-native';
import {type CatalogView} from './api.ts';
import {useControllerCreate,useControllerOptions} from './controller-api.ts';
import {SessionConfigSheet,modeNameOf,type CfgPick} from './cfg-sheet.tsx';
import {Button,Check,Field,MenuButton,usePalette} from './ui.tsx';
import {modelsRpc} from '../shared/contracts.ts';
import {controllerSettings} from '../shared/controller-settings.ts';
import {providerChoice,controllerBypass,controllerModelChoice,searchChoices,DEFAULT_PROVIDER_POLICY} from '../shared/core/provider-policy.ts';
import {displayModel,displayProvider} from '../shared/core/controller-presentation.ts';
import {type ControllerRules} from '../shared/core/controller.ts';
const bypass=controllerBypass;
export function ControllerCreateForm({catalog,initialWorkspaceId,onCancel,onCreated}:{catalog:CatalogView;initialWorkspaceId?:string;onCancel():void;onCreated(id:string):void}){
 const p=usePalette(),options=useControllerOptions(),create=useControllerCreate(),settings=useSettings(controllerSettings),modelsCall=useRpc(modelsRpc);
 const [dir,setDir]=useState(''),[workspaceId,setWorkspace]=useState(''),[query,setQuery]=useState(''),[provider,setProvider]=useState('claude'),[pick,setPick]=useState<CfgPick>({model:null,thinking:null,mode:bypass('claude')});
 const [configOpen,setConfigOpen]=useState(false),[rules,setRules]=useState<ControllerRules|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
 const prefilled=useRef(false);
 // 0.15.5: consume prefill only after a successful options read; later refreshes must not overwrite edits.
 useEffect(()=>{if(prefilled.current||!initialWorkspaceId||!options.data||options.data.error||options.error)return;prefilled.current=true;const w=options.data.workspaces.find(w=>w.id===initialWorkspaceId);if(w){setDir(w.cwd);setWorkspace(w.id);}},[initialWorkspaceId,options.data,options.error]);
 const policy=options.data?.availability??DEFAULT_PROVIDER_POLICY;
 const providers=Object.keys(options.data?.capabilities?.providers??{});
 const live=useQuery({queryKey:['discussion-room','creation-models',providers.join('|')],enabled:!!options.data&&!options.data.error,queryFn:async()=>{
  const lists=await Promise.all(providers.map(async provider=>({provider,list:await modelsCall({provider})})));
  return lists.flatMap(({provider,list})=>list.models.map(model=>({id:provider+'/'+model.id,title:model.name,provider,model:model.id,thinking:model.defaultThinking})));
 }});
 useEffect(()=>{if(options.data?.rulesDefaults&&!rules)setRules(structuredClone(options.data.rulesDefaults));},[options.data?.rulesDefaults,rules]);
 const allowed=(row:{provider:string;model:string|null})=>controllerModelChoice(row.provider,row.model,policy).enabled;
 const choices=searchChoices((live.data??[]).filter(allowed),query,'controller',policy);
 const modelName=(provider:string,model:string|null)=>displayModel(live.data??[],provider,model);
 const providerName=(id:string)=>displayProvider(id,catalog.capabilities?.providers[id]?.label);
 const displayed=choices.filter((row,i)=>query?i<40:choices.filter(r=>r.provider===row.provider).indexOf(row)<4||row.provider===provider&&row.model===pick.model);
 const name=dir.replace(/[\\/]+$/,'').split(/[\\/]/).at(-1)?.replace(/[^\p{L}\p{N}-]/gu,'-').slice(0,24)||'任务台';
 function choose(row:{provider:string;model:string;thinking:string|null}){if(!allowed(row))return;setProvider(row.provider);setPick({model:row.model,thinking:row.thinking,mode:bypass(row.provider)});setQuery('');}

 async function submit(){
  if(!rules||!pick.model||!allowed({provider,model:pick.model}))return;
  setBusy(true);setError(null);
  const r=await create({shortName:name,projectDir:dir,workspaceId:workspaceId||undefined,controller:{source:'new',provider,...pick,mode:bypass(provider)},rules});
  setBusy(false);
  if(r.ok&&r.roomId){if(settings.status==='ready'){const recent=[{provider,...pick,mode:bypass(provider)},...settings.values.recent.filter(c=>c.provider!==provider||c.model!==pick.model)].slice(0,6);await settings.save({...settings.values,recent},settings.revision);}onCreated(r.roomId);}else setError(r.error??'建房失败');
 }
 const shownError=error??options.data?.error??(options.error||live.error?String(options.error??live.error):null);
 return <View style={{flex:1,minHeight:0}} testID="new-controller"><ScrollView style={{flex:1,minHeight:0}} keyboardShouldPersistTaps="handled" contentContainerStyle={{padding:18,gap:14}}>
  <Text style={p.strong}>项目文件夹</Text><Field value={dir} onChangeText={value=>{prefilled.current=true;setDir(value);setWorkspace('');}} placeholder="项目目录的完整路径" testID="controller-folder"/>
  <MenuButton label="选已有工作区" align="left" items={(options.data?.workspaces??[]).map(w=>({id:'workspace-'+w.id,label:w.title,sub:w.cwd,onPress:()=>{setDir(w.cwd);setWorkspace(w.id);}}))}/>
  {workspaceId?<Text style={p.small} testID="controller-workspace">工作区：{options.data?.workspaces.find(w=>w.id===workspaceId)?.title??workspaceId}</Text>:null}
  <Text style={p.strong}>主持人模型</Text><Field value={query} onChangeText={setQuery} placeholder="搜索厂家或模型" testID="controller-search" onSubmitEditing={()=>{const row=choices.find(r=>r.enabled);if(row)choose(row);}}/>
  {!live.isFetching&&!(live.data??[]).some(allowed)?<Text style={p.small}>没有可用的主持人模型，请到任务台设置中选择。</Text>:null}
  {pick.model&&!allowed({provider,model:pick.model})?<Text style={{color:p.t.danger}}>所选主持人模型已被停用，请重新选择。</Text>:null}
  {settings.status==='ready'&&settings.values.recent.some(allowed)?<View style={{gap:6}}><Text style={p.small}>最近用过</Text><View style={[p.row,{flexWrap:'wrap'}]}>{settings.values.recent.filter(allowed).map((r,i)=><Button key={i} label={`${providerName(r.provider)} · ${modelName(r.provider,r.model)}`} disabled={!(live.data??[]).some(m=>m.provider===r.provider&&m.model===r.model)} onPress={()=>choose({...r,model:r.model!})}/>)}</View></View>:null}
  <View style={{gap:8}}>{providers.map(id=>{const rows=displayed.filter(r=>r.provider===id),choice=providerChoice(id,'controller',policy),total=choices.filter(r=>r.provider===id).length;if(query&&!rows.length&&!id.toLowerCase().includes(query.toLowerCase()))return null;return <View key={id} style={{gap:5}}><Text style={p.small}>{providerName(id)}{!choice.enabled?' · '+choice.reason:''}</Text><View style={[p.row,{flexWrap:'wrap'}]}>{rows.map(row=><Button key={row.id} label={row.title+(row.enabled?'':' · '+row.reason)} kind={provider===id&&pick.model===row.model?'primary':'ghost'} disabled={!row.enabled||busy} onPress={()=>choose(row)} testID={'controller-model-'+row.id.replace('/','-')}/>)}{!rows.length&&!query?<Text style={p.small}>{live.isFetching?'读取模型…':choice.enabled?'没有可选模型':'不可选择'}</Text>:null}</View>{total>rows.length?<Button label="更多" kind="ghost" size="sm" style={{alignSelf:'flex-start'}} onPress={()=>setQuery(id)}/>:null}</View>;})}</View>
  <View style={p.row}><Text style={[p.small,{flex:1}]}>{providerName(provider)} · {modelName(provider,pick.model)} · {modeNameOf(options.data?.capabilities,provider,bypass(provider))}</Text><Button label="思考配置" disabled={!pick.model} onPress={()=>setConfigOpen(true)}/></View>
  <Text style={p.strong}>派活给谁</Text><Text style={p.small}>档位在任务台设置里统一维护</Text><TaskSettingsLink/>
  <Text style={p.small}>{rules?.tiers.map(t=>`${t.name}：${t.purpose}`).join(' · ')}</Text>
  <Text style={p.small}>创建后不会自动发送消息。</Text>
 </ScrollView><View style={{flexShrink:0,padding:16,gap:10,borderTopWidth:1,borderColor:p.t.border}}>
  {shownError?<Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{color:p.t.danger}} testID="controller-create-error">{shownError}</Text>:null}
  <View style={[p.row,{justifyContent:'flex-end'}]}><Button label="取消" kind="ghost" onPress={onCancel}/><Button label={busy?'正在创建…':'创建'} kind="primary" disabled={busy||!dir.trim()||!pick.model||!rules||!!options.data?.error||!allowed({provider,model:pick.model})} onPress={()=>void submit()} testID="controller-create"/></View>
 </View>
 <SessionConfigSheet open={configOpen} ctx="new" provider={provider} pick={pick} caps={options.data?.capabilities} modelAllowed={model=>!!model&&allowed({provider,model})} onPick={v=>setPick({...v,mode:bypass(provider)})} onDone={()=>setConfigOpen(false)} onClose={()=>setConfigOpen(false)}/>

 </View>;
}
