// Session-config sheet (R210 / 原型 cfgSheet). One component in three contexts:
//   'new'  — a participant/recorder row on the new-room form
//   'room' — a participant/recorder mid-room; applies via participant_config
//   'exec' — the one-off executor pick in the composer; adds 谁来做 + 会话 sections
// Model radio ('跟随默认 · 现在是 X' first) → thinking segment (follows the model; a model
// without thinking options says so) → permission radio (one human sentence each) → footer
// summary + 完成. When the model list cannot be fetched only '跟随默认' remains, with the
// reason and the '这个配置没有核对过' warning — the server then stores it as unchecked.
import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '@getpaseo/plugin/client/react-native';
import { Pressable, Text, View } from 'react-native';
import { useModels } from './api.ts';
import type { ModelListView, ModelView } from '../shared/core/models.ts';
import type { CapabilityTable } from '../shared/core/templates.ts';
import {useControllerOptions} from './controller-api.ts';
import {providerChoice,taskModelChoice,blockedGrokModel,DEFAULT_PROVIDER_POLICY,providerDisplayName} from '../shared/core/provider-policy.ts';
import { WRITE_LABEL } from '../shared/core/templates.ts';
import { Button, Field, Seg, Sheet, Tile, usePalette, type PressState } from './ui.tsx';
import type { ReusableRow } from '../shared/core/view.ts';
import { modeDisplayName } from '../shared/core/mode-names.ts';

export interface CfgPick { model: string | null; thinking: string | null; mode: string | null }
export type CfgCtx = 'new' | 'room' | 'exec' | 'tier';

/** The mode part of a capability label ('Claude · Plan' → 'Plan'), for pickers and summaries. */
export function modeNameOf(caps: CapabilityTable | null | undefined, provider: string, mode: string | null): string {
  const entry = caps?.entries.find(e => e.provider === provider && e.mode === (mode ?? null));
  let hostLabel: string | null = null;
  if (entry) {
    const i = entry.label.indexOf('·');
    hostLabel = i >= 0 ? entry.label.slice(i + 1).trim() : entry.label;
  }
  // F4-mode: one plugin-side name per mode across providers; the host's label is only the fallback.
  if (mode !== null || hostLabel) return modeDisplayName(provider, mode ?? null, hostLabel);
  return caps?.providers[provider]?.label ?? providerDisplayName(provider);
}

/** The model the pick resolves to: the pick, else the list's default entry. */
export function resolvedModel(list: ModelListView | null | undefined, model: string | null): ModelView | null {
  if (!list || !list.models.length) return null;
  return model ? list.models.find(m => m.id === model) ?? null : list.models.find(m => m.id === list.defaultModel) ?? list.models[0];
}

/** 原型 cfgText: 'Opus 5（默认）· 思考 高 · Plan' — used in the sheet footer and the one-line summaries. */
export function cfgLine(list: ModelListView | null | undefined, pick: CfgPick, caps: CapabilityTable | null | undefined, provider: string): string {
  const m = resolvedModel(list, pick.model);
  const name = m?.name ?? pick.model ?? '跟随默认';
  const t = m?.thinking.length ? (pick.thinking ?? m.defaultThinking) : null;
  const tLabel = t ? (m?.thinking.find(x => x.id === t)?.label ?? t) : null;
  return `${name}${pick.model ? '' : '（默认）'}${tLabel ? ` · 思考 ${tLabel}` : ''} · ${modeNameOf(caps, provider, pick.mode)}`;
}

/** 原型 seg 的沿用判定: provider/model/mode/thinking all equal a still-usable executor session. */
export function reuseFor(reusable: ReusableRow[] | undefined, provider: string, pick: CfgPick): ReusableRow | null {
  return reusable?.find(r => r.provider === provider && r.model === pick.model && r.mode === (pick.mode ?? null) && r.thinking === pick.thinking) ?? null;
}

function Fld({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const p = usePalette();
  return (
    <View style={{ gap: 7 }}>
      <Text style={p.strong}>{label}</Text>
      {hint ? <Text style={[p.small, { marginTop: -2 }]}>{hint}</Text> : null}
      <View style={{ gap: 6 }}>{children}</View>
    </View>
  );
}

/** A labelled radio row: dot + title + one quiet line + optional right tag (原型 .opt). */
function Opt({ on, title, sub, right, disabled, onPress, testID, tile }: {
  on: boolean; title: string; sub?: string | null; right?: string | null; disabled?: boolean; onPress?: () => void; testID?: string; tile?: ReactNode;
}) {
  const p = usePalette();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: on, disabled: Boolean(disabled) }} disabled={disabled} onPress={onPress} testID={testID}
      style={state => ({
        flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, paddingHorizontal: 11, borderRadius: 9, borderWidth: 1,
        borderColor: on ? p.t.accentLine : p.t.border, backgroundColor: on ? p.t.accentSoft : (state as PressState).hovered ? p.t.hover : 'transparent',
        opacity: disabled ? 0.45 : 1,
      })}>
      <View style={{ width: 14, height: 14, borderRadius: 8, borderWidth: 1.5, borderColor: on ? p.t.accent : p.t.borderStrong, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        {on ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p.t.accent }} /> : null}
      </View>
      {tile}
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text style={p.body} numberOfLines={1}>{title}</Text>
        {sub ? <Text style={p.small} numberOfLines={2}>{sub}</Text> : null}
      </View>
      {right ? <Text style={[p.small, { flexShrink: 0 }]}>{right}</Text> : null}
    </Pressable>
  );
}

export function SessionConfigSheet({ open, ctx, provider, pick, onPick, onDone, onClose, caps, busy = false, onProvider, session, onSession, reusable, extra, modelAllowed, testID = 'cfg-sheet' }: {
  open: boolean;
  ctx: CfgCtx;
  provider: string;
  pick: CfgPick;
  onPick: (next: CfgPick) => void;
  onDone: () => void;
  onClose: () => void;
  caps: CapabilityTable | null | undefined;
  busy?: boolean;
  /** exec ctx: switch 谁来做 — the caller resets model/thinking and picks the provider's default writable mode. */
  onProvider?: (provider: string) => void;
  /** exec ctx: 'new' | 'reuse'; reuse stays selectable only while a matching usable session exists. */
  session?: 'new' | 'reuse';
  onSession?: (s: 'new' | 'reuse') => void;
  /** view.taskStart.reusable — the sheet derives which reuse row the current pick can still use. */
  reusable?: ReusableRow[];
  testID?: string;
  extra?: ReactNode;
  modelAllowed?: (model:string|null)=>boolean;
}) {
  const p = usePalette(),availability=useControllerOptions();
  const models = useModels(open ? provider : null);
  const list = models.data ?? null;
  const loading = open && models.isLoading;
  const listError = list?.error ?? (models.isError ? String(models.error ?? '取不到模型清单') : null);
  const entry = resolvedModel(list, pick.model);
  const defName = list?.models.find(m => m.id === list.defaultModel)?.name ?? list?.models[0]?.name;
  const acp = caps?.providers[provider]?.acp === true;
  const providerLabel = caps?.providers[provider]?.label ?? providerDisplayName(provider);
  const exec = ctx === 'exec' || ctx === 'tier';
  const policy=availability.data?.availability,policyReady=!!policy&&!availability.data?.error&&!availability.isError;
  const allowed=(model:string|null)=>!exec||policyReady&&taskModelChoice(provider,model,policy!).enabled;
  const [search,setSearch]=useState('');
  useEffect(()=>{setSearch('');},[provider,open]);
  const providers = useMemo(
    () => (caps ? Object.keys(caps.providers).filter(pid => ctx==='tier'||caps.entries.some(e => e.provider === pid && e.write !== 'readonly')) : []),
    [caps,ctx],
  );
  const permEntries = useMemo(
    () => (caps?.entries ?? []).filter(e => e.provider === provider && (!exec || e.write !== 'readonly')),
    [caps, provider, exec],
  );
  const reuse = exec ? reuseFor(reusable, provider, pick) : null;
  const effSession: 'new' | 'reuse' = session === 'reuse' && reuse ? 'reuse' : 'new';

  // R220: the model section caps at 5 rows (跟随默认 + the selected model + the list's head);
  // a text button below expands to the full list and collapses back. The selected model is
  // always visible, no matter how far down the list it sits. List order is untouched.
  const MAX_MODEL_ROWS = 5;
  const [allModels, setAllModels] = useState(false);
  useEffect(() => { if (!open) setAllModels(false); }, [open]);
  const modelRows = useMemo(() => {
    const all = (list?.models ?? []).filter(model=>(!modelAllowed||modelAllowed(model.id))&&allowed(model.id)&&(!exec||!blockedGrokModel(model.name)));
    if(exec)return all.filter(m=>!search.trim()||(m.id+' '+m.name).toLowerCase().includes(search.trim().toLowerCase()));
    if (allModels) return all;
    const head = all.slice(0, MAX_MODEL_ROWS - 1);
    const sel = pick.model ? all.find(m => m.id === pick.model) ?? null : null;
    if (sel && !head.some(m => m.id === sel.id)) return [...all.slice(0, MAX_MODEL_ROWS - 2), sel];
    return head;
  }, [list, allModels, pick.model,modelAllowed,exec,policy,policyReady,search]);
  const availableModelCount=(list?.models??[]).filter(model=>(!modelAllowed||modelAllowed(model.id))&&allowed(model.id)).length;
  const hiddenModels = availableModelCount - modelRows.length;
  const selectedAllowed=allowed(pick.model??list?.defaultModel??null);
  const providerOptions=providers.map(pid=>{
    const choice=policyReady?providerChoice(pid,'task',policy!):{enabled:false,reason:'任务台设置读不出，请重试'};
    const empty=policy?.[pid]?.taskModels?.length===0;
    return {value:pid,label:caps?.providers[pid]?.label??providerDisplayName(pid),disabled:!choice.enabled||empty,hint:!choice.enabled?choice.reason||'这家不可当执行':empty?'设置里没有可用执行模型':undefined};
  });

  const change = (next: CfgPick) => {
    if(!allowed(next.model??list?.defaultModel??null))return;
    if(modelAllowed&&!modelAllowed(next.model))return;
    if(blockedGrokModel(next.model??list?.defaultModel??null)||!providerChoice(provider,'task',availability.data?.availability??DEFAULT_PROVIDER_POLICY).enabled)return;
    // A thinking the new model does not offer silently falls back to its default.
    const m = resolvedModel(list, next.model);
    if (next.thinking && m && !m.thinking.some(t => t.id === next.thinking)) next = { ...next, thinking: null };
    onPick(next);
    if (exec && session === 'reuse' && !reuseFor(reusable, provider, next)) onSession?.('new');
  };

  return (
    <Sheet open={open} onClose={onClose} title={`${providerLabel} 的会话配置`} icon={<Tile provider={provider} size="lg" />} testID={testID} nativeModal
      subtitle={ctx === 'tier' ? '保存规则表后，之后派出的轮次按这个配置。' : exec ? '只对这一次派活生效；下次派活会记住你上次的选择。' : undefined}
      footerNote={cfgLine(list, pick, caps, provider)}
      footer={<Button label="完成" kind="primary" disabled={busy||exec&&!selectedAllowed} onPress={onDone} testID={`${testID}-done`} />}>
      {exec ? (
        <Fld label="谁来做">
          <Seg options={providerOptions} value={provider} onChange={pid=>{if(!providerOptions.find(p=>p.value===pid)?.disabled)onProvider?.(pid);}} testID={`${testID}-providers`}/>
          {providerOptions.filter(p=>p.disabled).map(option=><Text key={option.value} style={p.small}>{option.label}：{option.hint}</Text>)}
          {acp?<Text style={p.small}>ACP 通道：在它自己的窗口里跑；插件看得到它的回答，但看不见文件改动。</Text>:null}
        </Fld>
      ) : null}
      {ctx === 'exec' ? (
        <Fld label="会话">
          <Seg
            options={[
              { value: 'new' as const, label: '新会话' },
              { value: 'reuse' as const, label: reuse ? `沿用派活 ${reuse.n} 的会话` : '沿用派活的会话', disabled: !reuse, hint: reusable?.length ? '没有相同配置的会话能沿用' : '还没有派过活' },
            ]}
            value={effSession} onChange={v => onSession?.(v)} testID={`${testID}-session`} />
          {!reuse && reusable?.length ? <Text style={p.small}>没有相同配置的会话能沿用。</Text> : null}
          {!reuse && !reusable?.length ? <Text style={p.small}>还没有派过活。</Text> : null}
        </Fld>
      ) : null}
      <Fld label="模型" hint={listError ? `模型清单没取到${listError ? `：${listError}` : ''}。这个配置没有核对过` : undefined}>
        {exec&&!policyReady?<Text style={{color:p.t.warn}}>任务台设置读不出，请重试。</Text>:null}
        {exec&&policyReady&&!selectedAllowed?<Text style={{color:p.t.warn}}>不在可用清单，请改选或到「任务台设置」设置里加入。</Text>:null}
        {exec&&availableModelCount>8?<Field value={search} onChangeText={setSearch} placeholder="搜索执行模型" testID={`${testID}-model-search`}/>:null}
        {loading ? <Text style={p.small}>正在取模型清单…</Text> : null}
        {(!modelAllowed||modelAllowed(null))&&(!exec||!!list?.defaultModel&&allowed(list.defaultModel))?<Opt on={pick.model === null} title="跟随默认" sub={defName ? `现在是 ${defName}` : undefined} onPress={() => change({ ...pick, model: null })} testID={`${testID}-model-default`} />:null}
        {modelRows.map(m => (
          <Opt key={m.id} on={pick.model === m.id} title={m.name} disabled={blockedGrokModel(m.id)||blockedGrokModel(m.name)} sub={blockedGrokModel(m.id)||blockedGrokModel(m.name)?'余额已停用':m.note ?? undefined}
            right={m.thinking.length ? '可调思考强度' : '不能调思考强度'}
            onPress={() => change({ ...pick, model: m.id })} testID={`${testID}-model-${m.id}`} />
        ))}
        {!exec && !allModels && hiddenModels > 0 ? (
          <Pressable accessibilityRole="button" onPress={() => setAllModels(true)} testID={`${testID}-models-more`}
            style={state => ({ alignSelf: 'flex-start', paddingVertical: 4, paddingHorizontal: 2, borderRadius: 6, backgroundColor: (state as PressState).hovered ? p.t.hover : 'transparent' })}>
            <Text style={[p.small, { color: p.t.accent }]}>显示全部模型</Text>
          </Pressable>
        ) : null}
        {!exec && allModels && availableModelCount > MAX_MODEL_ROWS - 1 ? (
          <Pressable accessibilityRole="button" onPress={() => setAllModels(false)} testID={`${testID}-models-less`}
            style={state => ({ alignSelf: 'flex-start', paddingVertical: 4, paddingHorizontal: 2, borderRadius: 6, backgroundColor: (state as PressState).hovered ? p.t.hover : 'transparent' })}>
            <Text style={[p.small, { color: p.t.accent }]}>收起</Text>
          </Pressable>
        ) : null}
      </Fld>
      {!listError && entry ? (
        <Fld label="思考强度">
          {entry.thinking.length ? (
            <Seg options={entry.thinking.map(t => ({ value: t.id, label: t.label }))}
              value={pick.thinking ?? entry.defaultThinking ?? entry.thinking[0].id}
              onChange={v => change({ ...pick, thinking: v })} testID={`${testID}-thinking`} />
          ) : (
            <Text style={p.small}>{entry.name} 不能调思考强度。</Text>
          )}
        </Fld>
      ) : null}
      <Fld label="权限" hint={ctx === 'new' ? '新建时按这个开权限' : ctx === 'room' ? '改完下一次提问起生效' : undefined}>
        {permEntries.map(e => (
          <Opt key={e.mode ?? ''} on={pick.mode === e.mode} title={modeNameOf(caps, provider, e.mode)} sub={WRITE_LABEL[e.write]}
            onPress={() => change({ ...pick, mode: e.mode })} testID={`${testID}-perm-${e.mode ?? 'none'}`} />
        ))}
      </Fld>
      {extra}
      {acp && !exec ? (
        <View style={{ flexDirection: 'row', gap: 8, padding: 10, borderRadius: 9, borderWidth: 1, borderColor: p.t.warnLine, backgroundColor: p.t.warnSoft }}>
          <Icon name="CircleAlert" size={15} color={p.t.warn} />
          <Text style={[p.small, { flex: 1 }]}>ACP 通道：在它自己的窗口里跑；插件看得到它的回答，但看不见文件改动。</Text>
        </View>
      ) : null}
    </Sheet>
  );
}
