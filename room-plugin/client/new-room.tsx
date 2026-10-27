import {useRpc} from './rpc.ts';
// New room (0.8 原型 2/4/5, R211): one row per participant — tile, name, its session
// config in one line, 更改 opens the shared SessionConfigSheet, ✕ removes. Rarely-changed
// settings fold into 高级设置 as sub-rows in the same row style; the recorder is the same
// row again. The footer counts the sessions this will open. Sessions are created when the
// first sentence is sent, all at once.
import {usePaseo} from '@getpaseo/plugin/client';
import { Icon, ScrollView } from '@getpaseo/plugin/client/react-native';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { actRpc } from '../shared/contracts.ts';
import { capabilityFor, defaultParticipantEntries, defaultRecorderEntry, WRITE_LABEL, type CapabilityTable } from '../shared/core/templates.ts';
import { dateStamp, pathInside, previewRecordDir } from '../shared/core/paths.ts';
import type { ProwDraft } from '../shared/core/drafts.ts';
import { newRequestId, useRetainedLegacyWrite,useCreateRoom, useModels, type CatalogView } from './api.ts';
import { useNewRoomDraft } from './drafts.ts';
import { cfgLine, SessionConfigSheet, type CfgPick } from './cfg-sheet.tsx';
import { Button, DraftConflictBanner, Field, MenuList, Seg, Tile, usePalette, usePopover, type PressState } from './ui.tsx';

const SHORT_NAME = /^[\p{Script=Han}A-Za-z0-9-]{1,24}$/u;
const keyToProw = (key: string): ProwDraft | null => {
  const i = key.indexOf(':');
  if (i < 0) return null;
  return { provider: key.slice(0, i), mode: key.slice(i + 1) || null };
};

/** R256: `tight` — the page's own content area is narrow (not only on a phone): the two columns stack. */
export function FormRow({ n, title, hint, children, testID, sub, tight: narrowPage }: { n?: number | null; title: string; hint?: string; children: ReactNode; testID?: string; sub?: boolean; tight?: boolean }) {
  const p = usePalette();
  const tight = Boolean(narrowPage) || p.narrow;
  return (
    // sub rows (高级设置, 原型 .frow.sub): identical two columns, only a lighter background.
    <View testID={testID} style={{ flexDirection: tight ? 'column' : 'row', gap: tight ? 10 : 16, paddingHorizontal: 16, paddingVertical: 14, backgroundColor: sub ? p.t.surface : 'transparent' }}>
      <View style={{ width: tight ? undefined : 200, flexDirection: 'row', gap: 9 }}>
        {n ? <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: p.t.surface2, alignItems: 'center', justifyContent: 'center', marginTop: 1 }}><Text style={[p.small, { fontWeight: '700' }]}>{n}</Text></View> : null}
        <View style={{ flex: 1, gap: 1 }}>
          <Text style={p.strong}>{title}</Text>
          {hint ? <Text style={p.small}>{hint}</Text> : null}
        </View>
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 10 }}>{children}</View>
    </View>
  );
}

export function Rows({ children, testID }: { children: ReactNode[]; testID?: string }) {
  const p = usePalette();
  return (
    <View testID={testID} style={{ borderWidth: 1, borderColor: p.t.border, borderRadius: 12 }}>
      {children.filter(Boolean).map((child, i) => <View key={i} style={{ borderTopWidth: i === 0 ? 0 : 1, borderColor: p.t.border }}>{child}</View>)}
    </View>
  );
}

export function SelectBox({ label, placeholder, onPress, testID, anchorRef }: { label: string | null; placeholder: string; onPress: () => void; testID?: string; anchorRef?: React.RefObject<View | null> }) {
  const p = usePalette();
  return (
    <View ref={anchorRef} collapsable={false}>
      <Pressable accessibilityRole="button" onPress={onPress} testID={testID}
        style={state => ({ minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 11, borderWidth: 1, borderColor: (state as PressState).focused ? p.t.accent : p.t.border, borderRadius: 9, backgroundColor: (state as PressState).hovered ? p.t.hover : p.t.bg })}>
        <Text style={[label ? p.body : p.faint, { flex: 1, fontSize: label ? 15 : 13 }]} numberOfLines={1}>{label ?? placeholder}</Text>
        <Icon name="ChevronDown" size={15} color={p.t.faint} />
      </Pressable>
    </View>
  );
}

/** 原型 prow: tile + name (+role) + one-line config + 更改 + ✕. The model list is fetched per provider (shared cache). */
function Prow({ caps, row, role, fixed, onEdit, onRemove, testID, tight: narrowPage }: {
  caps: CapabilityTable; row: ProwDraft; role?: string; fixed?: boolean; onEdit: () => void; onRemove?: () => void; testID?: string; tight?: boolean;
}) {
  const p = usePalette();
  const models = useModels(row.provider);
  const entry = capabilityFor(caps, row.provider, row.mode ?? null);
  const label = caps.providers[row.provider]?.label ?? row.provider;
  const acp = caps.providers[row.provider]?.acp === true;
  const tight = Boolean(narrowPage) || p.narrow;
  const cfg = (
    <>
      {cfgLine(models.data ?? null, { model: row.model ?? null, thinking: row.thinking ?? null, mode: row.mode }, caps, row.provider)}
      <Text style={p.faint}> · {WRITE_LABEL[entry.write]}</Text>
      {acp ? <Text style={[p.faint, { color: p.t.warn }]}> · 经 ACP 接入</Text> : null}
    </>
  );
  const buttons = (
    <>
      <Button label="更改" icon="SlidersHorizontal" kind="ghost" size="sm" onPress={onEdit} testID={testID ? `${testID}-edit` : undefined} />
      {fixed || !onRemove ? null : <Button icon="X" kind="ghost" size="sm" onPress={onRemove} a11yLabel="移除" testID={testID ? `${testID}-rm` : undefined} />}
    </>
  );
  // R256: in a narrow content area the config line goes under the name, so 更改 and ✕ stay in view.
  if (tight) {
    return (
      <View testID={testID} style={{ paddingVertical: 7, paddingHorizontal: 4, gap: 3 }}>
        <View style={[p.row, { gap: 10 }]}>
          <Tile provider={row.provider} />
          <Text style={[p.body, { fontWeight: '600', flex: 1, minWidth: 0 }]} numberOfLines={1}>{label}{role ? <Text style={p.small}>　{role}</Text> : null}</Text>
          {buttons}
        </View>
        <Text style={[p.small, { paddingLeft: 38 }]} numberOfLines={3} testID={testID ? `${testID}-cfg` : undefined}>{cfg}</Text>
      </View>
    );
  }
  return (
    <View testID={testID} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, paddingHorizontal: 4 }}>
      <Tile provider={row.provider} />
      <Text style={[p.body, { fontWeight: '600', flexShrink: 0 }]}>{label}{role ? <Text style={p.small}>　{role}</Text> : null}</Text>
      <Text style={[p.small, { flex: 1, minWidth: 0 }]} numberOfLines={2} testID={testID ? `${testID}-cfg` : undefined}>
        {cfgLine(models.data ?? null, { model: row.model ?? null, thinking: row.thinking ?? null, mode: row.mode }, caps, row.provider)}
        <Text style={p.faint}> · {WRITE_LABEL[entry.write]}</Text>
        {acp ? <Text style={[p.faint, { color: p.t.warn }]}> · 经 ACP 接入</Text> : null}
      </Text>
      <Button label="更改" icon="SlidersHorizontal" kind="ghost" size="sm" onPress={onEdit} testID={testID ? `${testID}-edit` : undefined} />
      {fixed || !onRemove ? null : <Button icon="X" kind="ghost" size="sm" onPress={onRemove} a11yLabel="移除" testID={testID ? `${testID}-rm` : undefined} />}
    </View>
  );
}

export function NewRoom({ catalog, onCancel, onCreated }: { catalog: CatalogView; onCancel: () => void; onCreated: (roomId: string) => void }) {
  const p = usePalette();
  const paseo = usePaseo();
  const popover = usePopover();
  const caps = catalog.capabilities!;
  const create = useCreateRoom();
  const act=useRetainedLegacyWrite().write;
  const room = catalog.templates.room;
  const min = room?.minParticipants ?? 2;
  const max = room?.maxParticipants ?? 6;

  const available = useQuery({ queryKey: ['discussion-room', 'available'], queryFn: () => paseo.providers.listAvailable(), staleTime: 60_000 });
  const projects = useQuery({ queryKey: ['discussion-room', 'projects'], queryFn: () => paseo.projects.list(), staleTime: 60_000 });
  const availableIds = (available.data?.providers ?? []).filter(x => x.available).map(x => x.provider as string);
  const providerOk = (pid: string) => !availableIds.length || availableIds.includes(pid);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageW, setPageW] = useState(0);
  const tight = p.narrow || (pageW > 0 && pageW < 640);
  const projectAnchor = useRef<View | null>(null);
  const addAnchor = useRef<View | null>(null);
  const draft = useNewRoomDraft();
  const projectDir = draft.value.projectDir ?? '';
  const typingProject = draft.value.typingProject ?? false;
  const shortName = draft.value.shortName ?? '';
  const text = draft.value.text ?? '';
  const advanced = draft.value.advanced ?? false;
  const defaultMode = draft.value.defaultMode ?? 'auto';
  const askLimit = draft.value.askLimit ?? '';
  const tokenBudget = draft.value.tokenBudget ?? '';
  const recordDir = draft.value.recordDir ?? '';
  // R211: prows carry model/thinking per participant; `picked`/`recorderKey` migrate once.
  const prows: ProwDraft[] = useMemo(() => {
    if (draft.value.prows?.length) return draft.value.prows;
    if (draft.value.picked?.length) return draft.value.picked.map(keyToProw).filter((r): r is ProwDraft => Boolean(r));
    return defaultParticipantEntries(caps).filter(e => providerOk(e.provider)).map(e => ({ provider: e.provider, mode: e.mode }));
  }, [draft.value.prows, draft.value.picked, caps, availableIds.join(',')]);
  const recorderCfg: ProwDraft = useMemo(() => {
    if (draft.value.recorderCfg) return draft.value.recorderCfg;
    if (draft.value.recorderKey) return keyToProw(draft.value.recorderKey) ?? { provider: 'claude', mode: 'plan' };
    return defaultRecorderEntry(caps, prows);
  }, [draft.value.recorderCfg, draft.value.recorderKey, caps, prows]);

  const setProjectDir = (v: string) => draft.set('projectDir', v);
  const setTypingProject = (v: boolean) => draft.set('typingProject', v);
  const setShortName = (v: string) => draft.set('shortName', v);
  const setProws = (v: ProwDraft[]) => draft.set('prows', v);
  const setText = (v: string) => draft.set('text', v);
  const setAdvanced = (v: boolean) => draft.set('advanced', v);
  const setRecorderCfg = (v: ProwDraft) => draft.set('recorderCfg', v);
  const setDefaultMode = (v: 'auto' | 'none') => draft.set('defaultMode', v);
  const setAskLimit = (v: string) => draft.set('askLimit', v);
  const setTokenBudget = (v: string) => draft.set('tokenBudget', v);
  const setRecordDir = (v: string) => draft.set('recordDir', v);

  /** The row being configured in the sheet — a prows index or the recorder. */
  const [editing, setEditing] = useState<{ row: number | 'rec'; provider: string; pick: CfgPick } | null>(null);
  const openEdit = (row: number | 'rec') => {
    const r = row === 'rec' ? recorderCfg : prows[row];
    if (!r) return;
    setEditing({ row, provider: r.provider, pick: { model: r.model ?? null, thinking: r.thinking ?? null, mode: r.mode } });
  };
  const doneEdit = () => {
    if (!editing) return;
    const next: ProwDraft = { provider: editing.provider, mode: editing.pick.mode, model: editing.pick.model, thinking: editing.pick.thinking };
    if (editing.row === 'rec') setRecorderCfg(next);
    else setProws(prows.map((r, i) => (i === editing.row ? next : r)));
    setEditing(null);
  };

  const positiveInt = (raw: string) => { const n = Number(raw.trim()); return Number.isInteger(n) && n > 0 ? n : null; };
  const ask = askLimit.trim() ? positiveInt(askLimit) : null;
  const tokens = tokenBudget.trim() ? positiveInt(tokenBudget) : null;
  const problems: string[] = [];
  if (!projectDir.trim()) problems.push('选择项目');
  if (!SHORT_NAME.test(shortName.trim())) problems.push(shortName.trim() ? '房间名只能用中英文、数字、短横线，最长 24 字' : '写房间名');
  if (prows.length < min || prows.length > max) problems.push(`参与者 ${min} 到 ${max} 家`);
  if (!text.trim()) problems.push('写第一句话');
  if (askLimit.trim() && ask === null) problems.push('提问上限要填正整数');
  if (tokenBudget.trim() && tokens === null) problems.push('token 预算要填正整数');

  const addParticipant = (provider: string) => {
    const entry = caps.entries.find(e => e.provider === provider && e.defaultFor.includes('discussion')) ?? caps.entries.find(e => e.provider === provider);
    if (!entry || prows.length >= max) return;
    setProws([...prows, { provider, mode: entry.mode }]);
  };

  const projectLabel = projectDir ? (projects.data?.projects.find(x => x.projectRootPath === projectDir)?.projectRootPath ?? projectDir) : null;
  const openProjects = () => popover.open(projectAnchor.current, 'left', 420, close => (
    <MenuList close={close} items={[
      ...(projects.data?.projects ?? []).map(x => ({ id: `project-${x.projectId}`, label: x.projectRootPath, icon: 'Folder', onPress: () => { setProjectDir(x.projectRootPath); setTypingProject(false); } })),
      { id: 'project-other', label: '其他目录…', icon: 'FolderInput', onPress: () => setTypingProject(true) },
    ]} />
  ));
  const openAdd = () => popover.open(addAnchor.current, 'left', 260, close => (
    <MenuList close={close} items={Object.keys(caps.providers).filter(pid => caps.entries.some(e => e.provider === pid)).map(pid => ({
      id: `add-${pid}`, label: caps.providers[pid]?.label ?? pid,
      sub: caps.providers[pid]?.acp ? '经 ACP 接入' : undefined,
      disabled: prows.length >= max || !providerOk(pid),
      hint: prows.length >= max ? `最多 ${max} 家` : !providerOk(pid) ? '这个提供商现在不可用' : null,
      onPress: () => addParticipant(pid),
    }))} />
  ));

  const summary = `记录员 ${caps.providers[recorderCfg.provider]?.label ?? recorderCfg.provider} · 附带方式${defaultMode === 'auto' ? '自动' : '不附带'} · 提问上限 ${ask ?? catalog.defaults.guards.ask_limit ?? 30} 次`;
  const resolvedRecord = previewRecordDir(recordDir, catalog.defaults.recordDirTemplate, {
    data: catalog.defaults.dataHome, project: projectDir.trim(), date: dateStamp(new Date(), catalog.defaults.timezone), short: shortName.trim() || '房间',
  });
  const recordInProject = Boolean(projectDir.trim() && pathInside(projectDir.trim(), resolvedRecord));

  const submit = async () => {
    // R94: an unresolved draft conflict must be answered first, not submitted through.
    if (problems.length || busy || draft.conflict) return;
    setBusy(true);
    setError(null);
    // If creation fails, the most recent keystrokes must already be on disk. On success the
    // server clears this file and `draft.clear()` cancels any older pending write.
    try { await draft.flush(); }
    catch (e) { setBusy(false); setError(`草稿没能保存：${e instanceof Error ? e.message : String(e)}`); return; }
    const r = await create({
      template: 'room', shortName: shortName.trim(), projectDir: projectDir.trim(), recordDir: recordDir.trim() || null,
      participants: prows.map(x => ({ provider: x.provider, mode: x.mode, model: x.model ?? null, thinking: x.thinking ?? null })),
      recorder: { provider: recorderCfg.provider, mode: recorderCfg.mode, model: recorderCfg.model ?? null, thinking: recorderCfg.thinking ?? null },
      guards: { ...(ask !== null ? { ask_limit: ask } : {}), ...(tokens !== null ? { token_budget: tokens } : {}) },
      defaultMode,
    }, draft.draftVersion());
    if (!r.ok || !r.roomId) { setBusy(false); setError(r.error ?? '创建失败'); return; }
    draft.clear();
    try {
      const started = await act({ requestId: newRequestId(), roomId: r.roomId, action: 'start', payload: { text: text.trim(), to: 'all' }, baseSeq: null });
      if (!started.ok) setError(`房间已创建，但第一句话没有发出：${started.error}`);
    } catch (e) {
      setError(`房间已创建，第一句话结果未确认：${e instanceof Error ? e.message : String(e)}`);
    }
    setBusy(false);
    onCreated(r.roomId);
  };

  return (
    <View style={{ flex: 1, backgroundColor: p.t.bg }} testID="new-room-page" onLayout={e => setPageW(Math.round(e.nativeEvent.layout.width))}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: tight ? 16 : 24, paddingVertical: tight ? 16 : 24, gap: 18, maxWidth: 880, width: '100%', alignSelf: 'center' }}>
        <View style={[p.row, { gap: 10 }]}>
          <Button icon="ArrowLeft" kind="ghost" size="sm" onPress={onCancel} a11yLabel="返回" testID="new-back" />
          <Text style={p.title} accessibilityRole="header">新建讨论</Text>
        </View>
        {draft.conflict ? <DraftConflictBanner onOverwrite={() => void draft.resolve('overwrite')} onDiscard={() => void draft.resolve('discard')} /> : null}
        <Rows testID="new-room-rows">
          <FormRow tight={tight} title="项目" hint="它们在哪个目录里工作" testID="row-project">
            {typingProject ? <Field value={projectDir} onChangeText={setProjectDir} placeholder="D:\work\项目" testID="field-project" accessibilityLabel="项目目录" autoFocus />
              : <SelectBox anchorRef={projectAnchor} label={projectLabel} placeholder={projects.isLoading ? '正在读取项目…' : '选择项目'} onPress={openProjects} testID="field-project-select" />}
          </FormRow>
          <FormRow tight={tight} title="房间名" testID="row-name">
            <Field value={shortName} onChangeText={setShortName} placeholder="例如 结果回传" testID="field-short" accessibilityLabel="房间名" />
          </FormRow>
          <FormRow tight={tight} title="参与者" hint="每家一个会话；之后在房间里也能改" testID="row-participants">
            <View style={{ gap: 2 }}>
              {prows.map((r, i) => (
                <Prow tight={tight} key={`${r.provider}:${r.mode ?? ''}:${i}`} caps={caps} row={r} testID={`prow-${i}`}
                  onEdit={() => openEdit(i)}
                  onRemove={prows.length > min ? () => setProws(prows.filter((_, j) => j !== i)) : undefined} />
              ))}
              <View ref={addAnchor} collapsable={false} style={{ alignSelf: 'flex-start' }}>
                <Pressable accessibilityRole="button" onPress={openAdd} disabled={prows.length >= max} testID="add-participant"
                  style={state => ({ flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 7, paddingHorizontal: 11, borderRadius: 9, borderWidth: 1, borderStyle: 'dashed', borderColor: p.t.borderStrong, backgroundColor: (state as PressState).hovered ? p.t.hover : 'transparent', opacity: prows.length >= max ? 0.45 : 1 })}>
                  <Icon name="Plus" size={15} color={p.t.muted} />
                  <Text style={p.small}>添加参与者</Text>
                </Pressable>
              </View>
            </View>
          </FormRow>
          <FormRow tight={tight} title="第一句话" hint="发给全部参与者，各自回答；之后可以选一家接着聊" testID="row-first">
            <Field value={text} onChangeText={setText} multiline numberOfLines={3} style={{ minHeight: 84 }} placeholder="要讨论什么？" testID="field-text" accessibilityLabel="第一句话" />
          </FormRow>
          <FormRow tight={tight} title="高级设置" hint="不改就用默认值" testID="row-advanced">
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: advanced }} onPress={() => setAdvanced(!advanced)} testID="field-advanced"
              style={state => ({ minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 11, paddingVertical: 6, borderWidth: 1, borderColor: p.t.border, borderRadius: 9, backgroundColor: (state as PressState).hovered ? p.t.hover : p.t.bg })}>
              <Text style={[p.small, { flex: 1 }]}>{advanced ? '收起' : summary}</Text>
              <Icon name={advanced ? 'ChevronUp' : 'ChevronDown'} size={15} color={p.t.faint} />
            </Pressable>
          </FormRow>
          {advanced ? (
            <FormRow tight={tight} sub title="记录员" hint="对话太长时由它写摘要。建房后不能换人，配置可以改" testID="row-recorder">
              <Prow tight={tight} caps={caps} row={recorderCfg} role="记录员" fixed onEdit={() => openEdit('rec')} testID="prow-rec" />
            </FormRow>
          ) : null}
          {advanced ? (
            <FormRow tight={tight} sub title="附带方式" hint="提问时默认怎么带上别人的发言" testID="row-mode">
              <Seg<'auto' | 'none'> testID="field-mode" value={defaultMode} onChange={setDefaultMode} options={[{ value: 'auto', label: '自动' }, { value: 'none', label: '不附带' }]} />
            </FormRow>
          ) : null}
          {advanced ? (
            <FormRow tight={tight} sub title="上限" hint="到了先停下来问你" testID="row-limits">
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
                <LimitField label="提问次数" value={askLimit} onChange={setAskLimit} placeholder={String(catalog.defaults.guards.ask_limit ?? 30)} testID="field-ask-limit" />
                <LimitField label="token" value={tokenBudget} onChange={setTokenBudget} placeholder={String(catalog.defaults.guards.token_budget ?? 600000)} testID="field-token-budget" wide />
              </View>
            </FormRow>
          ) : null}
          {advanced ? (
            <FormRow tight={tight} sub title="记录目录" hint="不填就放在插件自己的目录里" testID="row-record">
              <Field value={recordDir} onChangeText={setRecordDir} placeholder={resolvedRecord} testID="field-record" accessibilityLabel="记录目录" />
              <Text style={p.mono} selectable testID="record-resolved">{resolvedRecord}</Text>
              {recordInProject ? <Text style={[p.small, { color: p.t.warn }]} testID="record-in-project">记录在项目目录里，执行方和可写的参与者能读到讨论内容</Text> : null}
            </FormRow>
          ) : null}
        </Rows>
        {error ? <Text style={[p.body, { color: p.t.danger }]} testID="form-error">{error}</Text> : null}
      </ScrollView>
      <View style={{ borderTopWidth: 1, borderColor: p.t.border, backgroundColor: p.t.surface, paddingHorizontal: tight ? 16 : 24, paddingVertical: 12 }}>
        <View style={[p.row, { maxWidth: 832, width: '100%', alignSelf: 'center', flexWrap: 'wrap' }]}>
          <Text style={[p.small, { flex: 1, minWidth: 160 }]} testID="form-note">{problems.length ? `还要：${problems.join('、')}` : `会新开 ${prows.length} 个会话，外加记录员 1 个`}</Text>
          <Button label="取消" onPress={onCancel} testID="new-cancel" />
          <Button label={busy ? '正在创建…' : '开始讨论'} kind="primary" disabled={problems.length > 0 || busy || !!draft.conflict} onPress={() => void submit()} testID="create-room" hint={draft.conflict ? '先处理草稿冲突' : problems.join('、')} />
        </View>
      </View>
      <SessionConfigSheet open={editing !== null} ctx="new" provider={editing?.provider ?? 'claude'} caps={caps}
        pick={editing?.pick ?? { model: null, thinking: null, mode: null }}
        onPick={pick => setEditing(e => e ? { ...e, pick } : e)}
        onDone={doneEdit} onClose={() => setEditing(null)} testID="new-cfg-sheet" />
    </View>
  );
}

function LimitField({ label, value, onChange, placeholder, testID, wide }: { label: string; value: string; onChange: (v: string) => void; placeholder: string; testID: string; wide?: boolean }) {
  const p = usePalette();
  return (
    <View style={[p.row, { gap: 6 }]}>
      <Text style={p.small}>{label}</Text>
      <Field value={value} onChangeText={onChange} keyboardType="numeric" placeholder={placeholder} style={{ width: wide ? 110 : 84 }} testID={testID} accessibilityLabel={`${label}上限`} />
    </View>
  );
}
