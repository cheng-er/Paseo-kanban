import {TaskSettingsLink} from './controller-settings.tsx';
import { ScrollView } from '@getpaseo/plugin/client/react-native';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type { ControllerView } from '../shared/core/controller-view.ts';
import { POLICY_LABELS, type ControllerRules, type TierRule } from '../shared/core/controller.ts';
import { type CatalogView, useModels } from './api.ts';
import { useControllerOptions } from './controller-api.ts';
import {SessionPreferencesForm} from './session-preferences.tsx';
import { cfgLine } from './cfg-sheet.tsx';
import type { CapabilityTable } from '../shared/core/templates.ts';
import { Button, Check, Field, Select, usePalette } from './ui.tsx';

export function ControllerRulesPage({ view, catalog, busy, error, onDismissError, onSave, onBack, inSheet }: { view: ControllerView; catalog: CatalogView | undefined; busy: boolean; error: string | null; onDismissError?: () => void; onSave(rules: ControllerRules, baseSeq: number, rulesSeq: number): Promise<boolean>; onBack(): void; inSheet?: boolean }) {
  const p = usePalette(), nativeOptions=useControllerOptions();
  // 0.16.1: room activity must not invalidate an unchanged rules table.
  const [draft, setDraft] = useState(() => structuredClone(view.rules)), [base, setBase] = useState(view.baseSeq), [rulesSeq, setRulesSeq] = useState(view.rulesSeq);
  const [saving, setSaving] = useState(false), [saveError, setSaveError] = useState<string | null>(null);
  // 0.16.1: keep a save failure visible when unrelated room events clear the action hint.
  useEffect(() => { if (error) setSaveError(error); }, [error]);
  const shownError = saveError ?? error;
  async function save() {
    if (saving || busy || view.closed) return;
    setSaving(true); setSaveError(null); onDismissError?.();
    try {
      if (await onSave(draft, base, rulesSeq)) onBack();
    }
    catch (error) { setSaveError(error instanceof Error ? error.message : String(error)); }
    finally { setSaving(false); }
  }
  const sharedTiers=nativeOptions.data?.rulesDefaults?.tiers??view.rules.tiers;
  const card = {borderWidth:1,borderColor:p.t.border,borderRadius:12,overflow:'hidden' as const};
  const policyLabels = POLICY_LABELS;
  return <View style={{flex:1,minHeight:0}} testID="controller-rules">
    <View style={[p.row,{padding:16,borderBottomWidth:1,borderColor:p.t.border,flexShrink:0,flexWrap:'wrap'}]}><Button icon="ArrowLeft" a11yLabel="返回总控房间" kind="ghost" onPress={onBack} />{inSheet?null:<Text style={p.title}>规则表</Text>}<View style={{flex:1}}/>{shownError ? <View style={[p.row,{flexShrink:1}]}><Text style={{color:p.t.danger,flexShrink:1}} testID="controller-rules-save-error">{shownError}</Text>{onDismissError || saveError ? <Text onPress={()=>{setSaveError(null);onDismissError?.();}} accessibilityRole="button" accessibilityLabel="关闭提示" testID="rules-error-close" style={[p.small,{paddingHorizontal:6}]}>×</Text> : null}</View> : null}<Button label="保存" kind="primary" business={false} busy={saving} disabled={saving||busy||view.closed} onPress={()=>void save()} testID="controller-rules-save"/></View>
    <ScrollView style={{flexShrink:1}} contentContainerStyle={{padding:20,gap:18,maxWidth:1100,width:'100%',alignSelf:'center'}}>
      <Text style={p.small}>总控派活时按这张表补参数。改动只影响之后派的线。</Text>
      {rulesSeq !== view.rulesSeq ? <View style={{padding:12,backgroundColor:p.t.warnSoft,borderRadius:9,gap:8}}><Text style={p.body} testID="controller-rules-conflict">规则表已被改过。直接保存会被拒；点「载入当前规则」会丢掉你这次的编辑，换成最新规则。</Text><Button label="载入当前规则" onPress={()=>{setDraft(structuredClone(view.rules));setBase(view.baseSeq);setRulesSeq(view.rulesSeq);}} testID="controller-rules-reload" /></View> : null}
      <SessionPreferencesForm/><Text style={p.strong}>默认终验档</Text><Text style={p.small}>交付卡上的「开终验」默认派给这一档。</Text><Select label="档位" value={reviewTierName(draft)} testID="default-review-tier" items={sharedTiers.map(t=>({id:t.name,label:t.name,onPress:()=>setDraft(old=>({...old,defaultReviewTier:t.name}))}))}/><Text style={p.strong}>模型档位</Text>
      <Text style={p.body}>档位在任务台设置里统一维护</Text><TaskSettingsLink/>
      <Text style={p.strong}>临时指令</Text><View style={card}>{draft.temporary.map((r,i)=><View key={r.id} style={{padding:14,gap:8,borderTopWidth:i?1:0,borderColor:p.t.border}}>
        <View style={[p.row,{flexWrap:'wrap'}]}><Check on={r.enabled} label={r.name} onPress={()=>setDraft(old=>({...old,temporary:old.temporary.map((t,j)=>j===i?{...t,enabled:!t.enabled}:t)}))}/><Text style={p.small}>开始日期</Text><Field value={r.since} style={{width:140}} onChangeText={since=>setDraft(old=>({...old,temporary:old.temporary.map((v,j)=>j===i?{...v,since}:v)}))}/></View>
        <Field value={r.text} multiline onChangeText={text=>setDraft(old=>({...old,temporary:old.temporary.map((t,j)=>j===i?{...t,text}:t)}))}/>
        {r.kind==='remap'?<View style={{gap:8}}><Text style={p.small}>实施改派</Text>{(['from','to'] as const).map(key=><Select key={key} label={key==='from'?'从':'到'} value={r[key]!} items={sharedTiers.map(t=>({id:`remap-${i}-${key}-${t.name}`,label:t.name,onPress:()=>setDraft(old=>({...old,temporary:old.temporary.map((v,j)=>j===i?{...v,[key]:t.name}:v)}))}))}/>)}</View>:null}
      </View>)}</View>
      <Text style={p.strong}>派活规矩</Text><View style={card}>
        {(Object.keys(policyLabels) as (keyof ControllerRules['policies'])[]).map((key,i)=>{const minutes=key.endsWith('Ms');return <View key={key} style={[p.row,{padding:14,borderTopWidth:i?1:0,borderColor:p.t.border,flexWrap:'wrap'}]}><Text style={[p.body,{flex:1,minWidth:180}]}>{policyLabels[key]}</Text><Field style={{width:115}} keyboardType="numeric" value={String(draft.policies[key]/(minutes?60000:1))} onChangeText={text=>setDraft(old=>({...old,policies:{...old.policies,[key]:Number(text)*(minutes?60000:1)}}))} testID={`policy-${key}`}/><Text style={p.small}>{key==='reportChars'?'新轮次自动核对':'自动套用'}</Text></View>;})}
        {draft.guidance.map((g,i)=><View key={g.name} style={{padding:14,borderTopWidth:1,borderColor:p.t.border,gap:7}}><View style={p.row}><Text style={[p.strong,{flex:1}]}>{g.name}</Text><Text style={p.small}>{g.name==='回报长度'?'新轮次自动核对':g.application==='auto'?'自动套用':'写进说明'}</Text></View>{!['同时在跑','一条线一个会话','回报长度'].includes(g.name)?<Field multiline value={g.text} onChangeText={text=>setDraft(old=>({...old,guidance:old.guidance.map((v,j)=>j===i?{...v,text}:v)}))}/>:<Text style={p.small}>{g.name==='同时在跑'?`最多 ${draft.policies.maxRunning} 条；不同线的工作目录不能相同、互相包含。`:g.name==='一条线一个会话'?`返工接着原会话；空闲超过 ${draft.policies.reworkIdleMs/60000} 分钟或上下文超过 ${draft.policies.reworkTokens} tokens 时提示新开。`:`新轮次的回报章节与最终回复各不超过 ${draft.policies.reportChars} 字，交付时机械核对。`}</Text>}</View>)}
      </View>
    </ScrollView>

  </View>;
}

/** F4: the tier card names the model, thinking and permission mode the way the config sheet does, never by raw id. */
export function TierConfigLine({tier,caps}:{tier:TierRule;caps:CapabilityTable|null|undefined}){
 const p=usePalette(),models=useModels(tier.provider);
 return <Text style={[p.body,{flexShrink:1}]} testID={'tier-config-'+tier.name}>{cfgLine(models.data,{model:tier.model,thinking:tier.thinking,mode:tier.mode},caps,tier.provider)}</Text>;
}
/** F4: the default review tier is stored as an alias or a name; the select box shows the tier's name, as the options do. */
export function reviewTierName(rules:Pick<ControllerRules,'tiers'|'defaultReviewTier'>):string{const v=rules.defaultReviewTier??'终验';return rules.tiers.find(t=>t.name===v||t.alias===v)?.name??v;}
