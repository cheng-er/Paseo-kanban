import {useEffect,useState} from 'react';
import {Text,View} from 'react-native';
import type {TierRule} from '../shared/core/controller.ts';
import type {CapabilityTable} from '../shared/core/templates.ts';
import {taskModelChoice,taskModelError,type ProviderPolicyTable} from '../shared/core/provider-policy.ts';
import {providerTransport} from '../shared/core/transport.ts';
import {useModels} from './api.ts';
import {Button,Check,Field,Select,usePalette} from './ui.tsx';

export function PresetEditor({tiers,onChange,policy,caps,disabled=false}:{tiers:TierRule[];onChange(v:TierRule[]):void;policy:ProviderPolicyTable;caps:CapabilityTable|null;disabled?:boolean}){
 const p=usePalette(),[edit,setEdit]=useState<number|null>(null);
 const update=(i:number,next:Partial<TierRule>)=>onChange(tiers.map((t,j)=>j===i?{...t,...next}:t));
 const move=(i:number,to:number)=>{const next=[...tiers];[next[i],next[to]]=[next[to],next[i]];onChange(next);setEdit(null);};
 return <View style={{gap:12}} testID="shared-presets"><Text style={p.title}>模型组合</Text><Text style={p.small}>所有房间共用；按一句用途选档位，只影响之后派出的轮次。</Text>
  {tiers.map((t,i)=><View key={i} style={{gap:8,borderWidth:1,borderColor:p.t.border,borderRadius:12,padding:12}}>
   <Text style={p.strong}>{t.name||'未命名组合'}</Text><Text style={p.small}>{t.provider} / {t.model} · 思考 {t.thinking??'默认'} · 快速档{t.fast?'开':'关'} · 权限 {t.mode??'默认'}</Text><Text style={p.body}>{t.purpose}</Text>
   {!taskModelChoice(t.provider,t.model,policy).enabled?<Text style={{color:p.t.danger}}>{taskModelError(t.model,t.name)}</Text>:null}
   <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}><Button label={edit===i?'收起':'编辑'} disabled={disabled} testID={`preset-edit-${i}`} onPress={()=>setEdit(edit===i?null:i)}/><Button label="上移" disabled={disabled||i===0} onPress={()=>move(i,i-1)}/><Button label="下移" disabled={disabled||i===tiers.length-1} onPress={()=>move(i,i+1)}/><Button label="删除" disabled={disabled} testID={`preset-delete-${i}`} onPress={()=>{onChange(tiers.filter((_,j)=>j!==i));setEdit(null);}}/></View>
   {edit===i?<PresetFields tier={t} policy={policy} caps={caps} disabled={disabled} onChange={v=>update(i,v)}/>:null}
  </View>)}
  {!tiers.length?<Text style={p.small}>还没有模型组合；添加后即可派活。</Text>:null}
  <Button label="添加模型组合" testID="preset-add" disabled={disabled} onPress={()=>{onChange([...tiers,{name:'',purpose:'',provider:Object.keys(caps?.providers??{})[0]??'',model:'',thinking:null,mode:null,fast:false,terminal:false,approval:false,independent:false}]);setEdit(tiers.length);}}/>
 </View>;
}
function PresetFields({tier:t,onChange,policy,caps,disabled}:{tier:TierRule;onChange(v:Partial<TierRule>):void;policy:ProviderPolicyTable;caps:CapabilityTable|null;disabled:boolean}){
 const p=usePalette(),models=useModels(t.provider||null),selected=models.data?.models.find(m=>m.id===t.model);
 const [error,setError]=useState<string|null>(null);useEffect(()=>{setError(models.data?.error??null);},[models.data]);
 return <View style={{gap:8}}>
  <Field value={t.name} editable={!disabled} placeholder="档位名称" testID="preset-name" onChangeText={name=>onChange({name})}/>
  <Field value={t.purpose} editable={!disabled} placeholder="一句用途" testID="preset-purpose" onChangeText={purpose=>onChange({purpose})}/>
  <Select label="厂家" value={t.provider} items={Object.keys(caps?.providers??{}).map(id=>({id,label:caps?.providers[id]?.label??id,disabled:disabled||!policy[id]?.task,onPress:()=>onChange({provider:id,model:'',thinking:null,mode:null,terminal:providerTransport(id).transport==='non-acp'})}))}/>
  <Select label="模型" value={t.model||'请选择执行可用模型'} items={(models.data?.models??[]).filter(m=>taskModelChoice(t.provider,m.id,policy).enabled).map(m=>({id:m.id,label:m.name,disabled,onPress:()=>onChange({model:m.id,thinking:m.defaultThinking})}))}/>
  <Select label="思考强度" value={t.thinking??'默认'} items={[{id:'default',label:'默认',disabled,onPress:()=>onChange({thinking:null})},...(selected?.thinking??[]).map(v=>({id:v.id,label:v.label,disabled,onPress:()=>onChange({thinking:v.id})}))]}/>
  <Select label="权限" value={t.mode??'默认'} items={[{id:'default',label:'默认',disabled,onPress:()=>onChange({mode:null})},...(caps?.entries??[]).filter(e=>e.provider===t.provider).map(e=>({id:e.mode??'default',label:e.label,disabled,onPress:()=>onChange({mode:e.mode})}))]}/>
  <Check on={t.fast} disabled={disabled} label="快速档" onPress={()=>onChange({fast:!t.fast})}/><Check on={t.approval} disabled={disabled} label="派前问你" onPress={()=>onChange({approval:!t.approval})}/><Check on={t.independent} disabled={disabled} label="独立终验" onPress={()=>onChange({independent:!t.independent})}/>
  {error?<Text style={{color:p.t.danger}}>{error}</Text>:null}
 </View>;
}
