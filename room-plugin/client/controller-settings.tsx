import {PresetEditor} from './preset-editor.tsx';
import type {TierRule,ControllerRules} from '../shared/core/controller.ts';
import type {CapabilityTable} from '../shared/core/templates.ts';
import type {PluginSurfaceProps} from '@getpaseo/plugin/client';
import {useSettings} from '@getpaseo/plugin/client';
import {useQueryClient} from '@tanstack/react-query';
import {useEffect,useRef,useState} from 'react';
import {ScrollView} from '@getpaseo/plugin/client/react-native';
import {Text,View} from 'react-native';
import {SessionPreferencesForm} from './session-preferences.tsx';
import {controllerSettings} from '../shared/controller-settings.ts';
import {providerChoice,providerDisplayName,blockedGrokModel,hostProviderPolicy,type ProviderPolicyTable} from '../shared/core/provider-policy.ts';
import {Button,Check,Field,Sheet,PaletteProvider,PopoverHost,usePalette} from './ui.tsx';
import {roomSkillRpc,modelsRpc,controllerOptionsRpc,controllerSettingsValidateRpc} from '../shared/contracts.ts';
import type {RoomSkillAction,RoomSkillState} from '../shared/contracts.ts';
import {useRpc} from './rpc.ts';

export function RoomLineSkillSettings(){
 const p=usePalette(),call=useRpc(roomSkillRpc),[state,setState]=useState<RoomSkillState|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[content,setContent]=useState<string|null>(null),pending=useRef(false);
 const run=async(action:RoomSkillAction)=>{
  if(pending.current)return;pending.current=true;setBusy(true);setError(null);
  try{const result=await call({action});setState(result);if(action==='view'&&result.content!==null)setContent(result.content);if(!result.ok)setError(result.error??'部分目录操作失败，请查看各行原因');}
  catch(error){setError(error instanceof Error?error.message:String(error));}
  finally{pending.current=false;setBusy(false);}
 };
 useEffect(()=>{void run('read');},[call]);
 return <View style={{gap:8}}><Text style={p.strong}>room-line 技能</Text>{state?state.entries.map(row=><View key={row.id} style={{gap:3}}><Text style={p.body}>{row.label}：{row.message}</Text><Text selectable style={p.small}>{row.path}</Text></View>):<Text style={p.small}>读取技能状态…</Text>}{error?<Text style={{color:p.t.danger}}>{error}</Text>:null}<View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}><Button label="重新安装" disabled={busy} onPress={()=>void run('install')}/><Button label="移除技能" disabled={busy} onPress={()=>void run('remove')}/><Button label="查看技能" disabled={busy} onPress={()=>void run('view')}/></View>{content!==null?<Text selectable style={p.body}>{content}</Text>:null}</View>;
}
export function ControllerSettings(props:PluginSurfaceProps){return <PaletteProvider theme={props.theme} narrow={props.layout.compact}><PopoverHost><SettingsBody/></PopoverHost></PaletteProvider>;}
function HostModelSettings({value,onChange,disabled}:{value:ProviderPolicyTable;onChange(value:ProviderPolicyTable):void;disabled:boolean}){
 const p=usePalette(),call=useRpc(modelsRpc),[lists,setLists]=useState<Record<string,{models:{id:string;name:string}[];error:string|null}>>({}),[loading,setLoading]=useState(false),[attempt,retry]=useState(0);
 const providers=Object.keys(value).filter(id=>providerChoice(id,'controller',value).enabled),key=JSON.stringify(providers);
 useEffect(()=>{
  let active=true;setLoading(true);setLists({});
  void Promise.all((JSON.parse(key) as string[]).map(async provider=>{
   try{const result=await call({provider});return [provider,{models:result.models.filter(m=>!blockedGrokModel(m.id)&&!blockedGrokModel(m.name)),error:result.error}] as const;}
   catch(error){return [provider,{models:[],error:error instanceof Error?error.message:String(error)}] as const;}
  })).then(rows=>{if(active){setLists(Object.fromEntries(rows));setLoading(false);}});
  return ()=>{active=false;};
 },[call,key,attempt]);
 const setModels=(id:string,models:string[]|null)=>onChange({...value,[id]:{...value[id],controllerModels:models}});
 return <View style={{gap:12}}><Text style={p.title}>主持人模型</Text><Text style={p.small}>用于新建任务台或使用已有对话。任务线模型单独设置，已建立的任务台不受影响。</Text>
  {!providers.length?<Text style={p.small}>请先在下方允许至少一家用于主持人。</Text>:null}
  {providers.map(id=>{
   const selected=value[id].controllerModels,all=selected==null,list=lists[id];
   const missing=(selected??[]).filter(model=>!list?.models.some(m=>m.id===model));
   return <View key={id} style={{gap:8}}><Text style={p.strong}>{providerDisplayName(id)}</Text>
    <Check on={all} disabled={disabled} label="使用全部可用模型（包含以后新增的模型）" testID={'host-models-all-'+id} onPress={()=>setModels(id,all?[]:null)}/>
    {loading?<Text style={p.small}>读取模型清单…</Text>:null}
    {list?.error?<Text style={{color:p.t.danger}}>{list.error}</Text>:null}
    {!loading&&list&&!list.error&&!list.models.length?<Text style={p.small}>暂时没有可用模型。</Text>:null}
    {list?.models.map(model=><Check key={model.id} on={all||selected!.includes(model.id)} disabled={disabled} label={model.name} testID={'host-model-'+id+'-'+model.id} onPress={()=>{const current=all?list.models.map(m=>m.id):selected!;setModels(id,current.includes(model.id)?current.filter(m=>m!==model.id):[...current,model.id]);}}/>)}
    {missing.map(model=><View key={model} style={{gap:3}}><Check on disabled={disabled} label={model} testID={'host-model-'+id+'-'+model} onPress={()=>setModels(id,selected!.filter(m=>m!==model))}/><Text style={p.small}>{loading?'已保存，正在核对清单':'已保存，当前清单中不可用；保留选择'}</Text></View>)}
    {!all&&!selected!.length?<Text style={p.small}>未选择模型，这家暂不能用于新建任务台。</Text>:null}
   </View>;
  })}
  <Button label="刷新模型清单" testID="host-models-retry" disabled={loading||disabled} onPress={()=>retry(n=>n+1)}/>
 </View>;
}
function TaskModelSettings({id,value,onChange,disabled}:{id:string;value:ProviderPolicyTable;onChange(value:ProviderPolicyTable):void;disabled:boolean}){
 const p=usePalette(),call=useRpc(modelsRpc),[list,setList]=useState<{models:{id:string;name:string}[];error:string|null}|null>(null),[search,setSearch]=useState(''),[attempt,retry]=useState(0);
 useEffect(()=>{let active=true;setList(null);void call({provider:id}).then(result=>{if(active)setList(result);},error=>{if(active)setList({models:[],error:String(error)});});return()=>{active=false;};},[call,id,attempt]);
 const selected=value[id].taskModels,all=selected==null,choice=providerChoice(id,'task',value),locked=disabled||!choice.enabled;
 const models=(list?.models??[]).filter(m=>!blockedGrokModel(m.id)&&!blockedGrokModel(m.name)),q=search.trim().toLowerCase();
 const setModels=(taskModels:string[]|null)=>onChange({...value,[id]:{...value[id],taskModels}});
 return <View style={{gap:8,opacity:choice.enabled?1:0.45}}><Text style={p.strong}>执行可用模型</Text><Text style={p.small}>规则表和派活单只能从这里选择，已经在跑的线不受影响。</Text>
  {!choice.enabled?<Text style={p.small}>{choice.reason||'这家不可当执行'}</Text>:null}
  <Check on={all} disabled={locked} label="使用全部可用模型（包含以后新增的模型）" testID={'task-models-all-'+id} onPress={()=>setModels(all?[]:null)}/>
  <Field value={search} editable={!locked} onChangeText={setSearch} placeholder="搜索执行模型" testID={'task-model-search-'+id}/>
  {!list?<Text style={p.small}>读取模型清单…</Text>:null}{list?.error?<Text style={{color:p.t.danger}}>{list.error}</Text>:null}
  {models.filter(m=>!q||(m.id+' '+m.name).toLowerCase().includes(q)).map(m=><Check key={m.id} on={all||selected!.includes(m.id)} disabled={locked} label={m.name} testID={'task-model-'+id+'-'+m.id} onPress={()=>{const current=all?models.map(m=>m.id):selected!;setModels(current.includes(m.id)?current.filter(id=>id!==m.id):[...current,m.id]);}}/>)}
  {(selected??[]).filter(id=>!models.some(m=>m.id===id)&&(!q||id.toLowerCase().includes(q))).map(model=><View key={model}><Check on disabled={locked} label={model} onPress={()=>setModels(selected!.filter(id=>id!==model))}/><Text style={p.small}>{list?'已保存，当前清单中不可用；保留选择':'已保存，正在核对清单'}</Text></View>)}
  {!all&&!selected!.length?<Text style={p.small}>未选择模型，这家暂不能用于执行任务。</Text>:null}
  <Button label="刷新执行模型清单" disabled={disabled} onPress={()=>retry(n=>n+1)}/>
 </View>;
}
function SettingsBody(){
 const p=usePalette(),settings=useSettings(controllerSettings),queries=useQueryClient(),call=useRpc(controllerOptionsRpc),validate=useRpc(controllerSettingsValidateRpc);
 const [draft,setDraft]=useState<ProviderPolicyTable|null>(null),[revision,setRevision]=useState(''),[attempt,retry]=useState(0);
 const [validating,setValidating]=useState(false),savingRef=useRef(false),busy=settings.saving||validating;
 const [tiers,setTiers]=useState<TierRule[]|null>(null),[saveError,setSaveError]=useState<string|null>(null);
 const [native,setNative]=useState<{ids:string[];availability:ProviderPolicyTable;error:string|null;caps:CapabilityTable|null;suggestions:TierRule[]}|null>(null);
 useEffect(()=>{let active=true;setNative(null);void call({}).then(result=>{if(active)setNative({ids:Object.keys((result.capabilities as {providers?:Record<string,unknown>}|null)?.providers??{}),availability:result.availability as ProviderPolicyTable,error:result.error,caps:result.capabilities as CapabilityTable|null,suggestions:(result.rulesDefaults as unknown as ControllerRules|null)?.tiers??[]});},error=>{if(active)setNative({ids:[],availability:{},error:String(error),caps:null,suggestions:[]});});return()=>{active=false;};},[call,attempt]);
 useEffect(()=>{if(settings.status==='ready'&&!draft){setDraft(structuredClone(settings.values.providers));setRevision(settings.revision);}},[settings,draft]);
 useEffect(()=>{if(settings.status==='ready'&&native&&!native.error&&tiers===null)setTiers(structuredClone(settings.values.tiers??native.suggestions));},[settings,native,tiers]);
 if(settings.status!=='ready'||!draft)return <Text style={p.body}>{settings.status==='loading'?'读取设置…':settings.status==='ready'?'读取设置…':settings.error}</Text>;
 // 0.18 presets: retain absent providers' saved preferences without presenting them as host choices.
 const visible=hostProviderPolicy(native?.ids??[],draft),change=(value:ProviderPolicyTable)=>setDraft({...draft,...value});
 const hostChoices=Object.fromEntries(Object.entries(visible).map(([id,value])=>[id,native?.availability[id]?.unavailableReason?{...value,controller:false}:value]));
 return <ScrollView contentContainerStyle={{padding:20,gap:14}}>
  {!native?<Text style={p.small}>读取 Paseo 厂家清单…</Text>:null}
  {native?.error?<Text style={{color:p.t.danger}}>{native.error}</Text>:null}
  <Button label="刷新厂家清单" disabled={!native||busy} onPress={()=>retry(n=>n+1)}/>
  {tiers?<PresetEditor tiers={tiers} onChange={setTiers} policy={visible} caps={native?.caps??null} disabled={busy}/>:null}
  {settings.values.tiers===undefined?<Text style={p.small}>首次自动建议：按执行可用模型生成，可增删、排序或改名；保存后所有房间共用。</Text>:null}
  {saveError?<Text style={{color:p.t.danger}}>{saveError}</Text>:null}
  <HostModelSettings value={hostChoices} onChange={next=>change(Object.fromEntries(Object.entries(visible).map(([id,value])=>[id,{...value,controllerModels:next[id]?.controllerModels}])))} disabled={busy}/>
  <Text style={p.title}>模型厂家</Text>
  {Object.entries(visible).map(([id,value])=>{
   const unavailable=native?.availability[id]?.unavailableReason,locked=!!unavailable||id==='grok';
   return <View key={id} style={{gap:8}}><Text style={p.strong}>{providerDisplayName(id)}</Text>
    {unavailable?<Text style={p.small}>{unavailable}</Text>:null}
    {(['controller','task'] as const).map(role=><View key={role} style={{gap:6}}>
     <Check on={providerChoice(id,role,visible).enabled} disabled={locked||busy||role==='controller'&&!['claude','codex','devin'].includes(id)} label={role==='controller'?'允许用于主持人':'可以做任务线'} onPress={()=>change({...visible,[id]:{...value,[role]:!value[role]}})}/>
     {role==='controller'&&!['claude','codex','devin'].includes(id)?<Text style={p.small}>{providerChoice(id,role,visible).reason}</Text>:null}
     <Field editable={!busy} value={value[role==='controller'?'controllerReason':'taskReason']} onChangeText={reason=>change({...visible,[id]:{...value,[role==='controller'?'controllerReason':'taskReason']:reason}})} placeholder="不可选的原因"/>
    </View>)}
    <TaskModelSettings id={id} value={visible} onChange={change} disabled={busy||locked}/>
   </View>;
  })}
  {settings.saveError?<Text style={{color:p.t.danger}}>{settings.saveError}</Text>:null}
  <Button label="保存" kind="primary" disabled={busy||!native||!!native.error||tiers===null} onPress={async()=>{
   if(savingRef.current)return;setSaveError(null);
   const parsed=controllerSettings.schema.safeParse({...settings.values,providers:{...draft,...visible},tiers:tiers??undefined});
   if(!parsed.success){setSaveError(parsed.error.issues.map(i=>i.message).join('；'));return;}
   savingRef.current=true;setValidating(true);
   try{
    const checked=await validate({values:parsed.data});if(!checked.ok){setSaveError(checked.error??'档位校验失败');return;}
    if(await settings.save(parsed.data,revision)){
     // 0.19 perf: a failed post-save notification cannot undo a successful save; the 30 s TTL heals it.
     try{await validate({values:parsed.data,invalidateOnly:true});}catch{}
     setDraft(null);setRevision('');void queries.invalidateQueries({queryKey:['discussion-room']});
    }
   }catch(error){setSaveError(error instanceof Error?error.message:String(error));}
   finally{savingRef.current=false;setValidating(false);}
  }}/>

  <SessionPreferencesForm/><RoomLineSkillSettings/>
 </ScrollView>;
}

export function TaskSettingsLink(){const [open,setOpen]=useState(false);return <><Button label="打开任务台设置" testID="shared-presets-settings" onPress={()=>setOpen(true)}/><Sheet open={open} title="任务台设置" onClose={()=>setOpen(false)}>{open?<SettingsBody/>:null}</Sheet></>;}
