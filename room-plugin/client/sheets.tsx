// Dialogs over the room: finishing (审定稿 page 12, R28/R42), the preview of what a recipient will
// receive (page 5, R12), what a sent question carried, the summary with correction (R19), raising
// a limit (R27), the focus line (R13), the second confirmation for unpinning the topic (R10), starting a
// relay and reading its documents (pages 7–10).
import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import { Icon, ScrollView } from '@getpaseo/plugin/client/react-native';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useCatalog, usePackages, type PreviewPackage, type SentPackage } from './api.ts';
import { SessionConfigSheet, type CfgPick } from './cfg-sheet.tsx';
import { EndsSheet, RelayDocSheet } from './relay.tsx';
import { useRoom } from './room.tsx';
import { oneLine } from './timeline.tsx';
import { approxChars, Button, Check, Field, fmtDuration, fmtTime, Markdownish, Seg, Sheet, Tile, ToggleChip, usePalette } from './ui.tsx';
import type { ParticipantView } from '../shared/core/view.ts';
import type { PreviewGroup } from '../shared/core/context.ts';

type Nav = PluginSurfaceProps['navigation'];

export type SheetState =
  | { kind: 'finish' } | { kind: 'abandon' } | { kind: 'reopen' } | { kind: 'focus' } | { kind: 'summary' }
  | { kind: 'raise'; guard: 'ask_limit' | 'token_budget' | 'context_swap_tokens' }
  | { kind: 'summary_write'; stopSeq: number }
  | { kind: 'confirm_unpin_topic'; pinId: string }
  | { kind: 'replace_pin'; seq: number }
  | { kind: 'preview'; packages: PreviewPackage[]; error: string | null }
  | { kind: 'packages'; batchId: string }
  | { kind: 'reply'; seq: number }
  | { kind: 'open_closed'; participantId: string }
  | { kind: 'config'; participantId: string }
  | { kind: 'relay_doc'; relayId: string; doc: 'sheet' | 'delivery' | 'report' }
  | { kind: 'task_ends'; n: number };

export function RoomSheets({ sheet, onClose, navigation }: { sheet: SheetState | null; onClose: () => void; navigation: Nav }) {
  if (!sheet) return null;
  switch (sheet.kind) {
    case 'finish': return <FinishSheet onClose={onClose} />;
    case 'abandon': return <AbandonSheet onClose={onClose} />;
    case 'reopen': return <ReopenSheet onClose={onClose} />;
    case 'focus': return <FocusSheet onClose={onClose} />;
    case 'summary': return <SummarySheet onClose={onClose} />;
    case 'raise': return <RaiseSheet guard={sheet.guard} onClose={onClose} />;
    case 'summary_write': return <SummaryWriteSheet stopSeq={sheet.stopSeq} onClose={onClose} />;
    case 'confirm_unpin_topic': return <UnpinTopicSheet pinId={sheet.pinId} onClose={onClose} />;
    case 'replace_pin': return <ReplacePinSheet seq={sheet.seq} onClose={onClose} />;
    case 'preview': return <PreviewSheet packages={sheet.packages} error={sheet.error} onClose={onClose} />;
    case 'packages': return <PackagesSheet batchId={sheet.batchId} onClose={onClose} />;
    case 'reply': return <ReplySheet seq={sheet.seq} onClose={onClose} />;
    case 'open_closed': return <OpenClosedSheet participantId={sheet.participantId} onClose={onClose} navigation={navigation} />;
    case 'config': return <ConfigSheet participantId={sheet.participantId} onClose={onClose} />;
    case 'relay_doc': return <RelayDocSheet relayId={sheet.relayId} doc={sheet.doc} onClose={onClose} />;
    case 'task_ends': return <EndsSheet n={sheet.n} onClose={onClose} />;
  }
}

function ReopenSheet({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { reopen } = useRoom();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    const ok = await reopen(note.trim());
    setBusy(false);
    if (ok) onClose();
  };
  const lines = [
    '会重新占用各参与者的会话',
    '提问次数、token 与换新次数不清零',
    '下次结束时结论会重新生成，项目里那份没改过就覆盖、改过就另存',
  ];
  return (
    <Sheet open onClose={onClose} title="继续讨论" subtitle="续接后回到讨论阶段" testID="sheet-reopen"
      footer={<><Button label="取消" onPress={onClose} /><Button label={busy ? '正在续接…' : '继续讨论'} kind="primary" disabled={busy} onPress={() => void submit()} testID="reopen-submit" /></>}>
      <View style={{ gap: 6 }}>
        {lines.map(line => <Text key={line} style={p.body}>{line}</Text>)}
      </View>
      <View style={{ gap: 6 }}>
        <Text style={p.strong}>续接说明<Text style={p.small}>　可不填</Text></Text>
        <Field value={note} onChangeText={setNote} multiline numberOfLines={3} style={{ minHeight: 76 }} placeholder="为什么继续讨论" testID="reopen-note" accessibilityLabel="续接说明" />
      </View>
    </Sheet>
  );
}

function useSubmit(onClose: () => void) {
  const { run } = useRoom();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    submit: async (action: string, payload: Record<string, unknown>, label: string) => {
      setBusy(true);
      const ok = await run(action, payload, label);
      setBusy(false);
      if (ok) onClose();
    },
  };
}

/** R212 (原型 cfgSheet ctx 'room'): the participant's config; the expect block is captured once
 *  at open so a change from another window while this sheet is open is rejected as stale. */
function ConfigSheet({ participantId, onClose }: { participantId: string; onClose: () => void }) {
  const { who, run } = useRoom();
  const catalog = useCatalog();
  const x = who(participantId);
  const [pick, setPick] = useState<CfgPick | null>(null);
  const [busy, setBusy] = useState(false);
  const [expect] = useState(() => x ? { model: x.config.model, thinking: x.config.thinking, mode: x.config.mode } : null);
  if (!x) return null;
  const cur = pick ?? { model: x.config.model, thinking: x.config.thinking, mode: x.config.mode };
  const submit = async () => {
    setBusy(true);
    const ok = await run('participant_config', { participant_id: x.id, model: cur.model, thinking: cur.thinking, mode: cur.mode, expect }, `${x.label} 改配置`);
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <SessionConfigSheet open ctx="room" provider={x.provider} caps={catalog.data?.capabilities ?? null}
      pick={cur} onPick={setPick} busy={busy}
      onDone={() => void submit()} onClose={onClose} testID="cfg-sheet-room" />
  );
}

/** R216 (原型 finish sheet): 归档 / 留着 for the room's sessions — the default is the last
 *  choice (catalog.prefs.finishSessions), the explanation follows the selection. */
function SessionsFate({ formName, testID }: { formName: 'finish' | 'abandon'; testID: string }) {
  const p = usePalette();
  const { view, form, setForm } = useRoom();
  const catalog = useCatalog();
  const f = form(formName);
  const stored = f.sessions === 'keep' || f.sessions === 'archive' ? (f.sessions as 'archive' | 'keep') : undefined;
  const choice: 'archive' | 'keep' = stored ?? (catalog.data?.prefs?.finishSessions === 'keep' ? 'keep' : 'archive');
  const live = view.sessionList.filter(r => !r.archived);
  const names = [...new Set(live.map(r => r.role === '参与者' ? (catalog.data?.capabilities?.providers[r.provider]?.label ?? r.provider) : r.role))];
  return (
    <View style={{ gap: 7 }} testID={testID}>
      <Text style={p.strong}>这个房间的 {live.length} 个会话<Text style={p.small}>　{names.join('、')}</Text></Text>
      <Seg options={[{ value: 'archive' as const, label: '归档' }, { value: 'keep' as const, label: '留着' }]}
        value={choice} onChange={v => setForm(formName, { ...f, sessions: v })} testID={`${testID}-seg`} />
      <View style={[p.row, { gap: 7, alignItems: 'flex-start' }]}>
        <View style={{ marginTop: 2 }}><Icon name="Info" size={14} color={p.t.faint} /></View>
        <Text style={[p.faint, { flex: 1 }]}>{choice === 'keep' ? '留着：它们继续出现在 Paseo 侧栏里，你可以去原生会话接着用。' : '归档：从 Paseo 侧栏里收起来，不删除，随时找得回；续接房间后问到谁就取回谁的。'}下次会记住你这次的选择。要彻底删除请到 Paseo 里删。</Text>
      </View>
    </View>
  );
}

function FinishSheet({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { view, form, setForm } = useRoom();
  const { busy, submit } = useSubmit(onClose);
  const finish = form('finish');
  const note = String(finish.note ?? '');
  const finalSummary = Boolean(finish.finalSummary);
  const endRelay = Boolean(finish.endRelay);
  const sessions = finish.sessions === 'keep' || finish.sessions === 'archive' ? (finish.sessions as 'archive' | 'keep') : undefined;
  const setNote = (v: string) => setForm('finish', { ...form('finish'), note: v, finalSummary, endRelay });
  const canSummary = view.summary.update.enabled && Boolean(view.recorder && !view.recorder.removed);
  const final = [...view.finals].filter(f => !f.unmarked).sort((a, b) => b.version - a.version)[0];
  const openRelay = view.relays.find(r => !r.closed) ?? null;
  const openTask = view.tasks.find(t => !t.closedLabel) ?? null;
  const openWork = openTask ?? openRelay;
  const contents = [
    '题目与结语',
    '参与者与房间约束',
    view.summary.current || finalSummary ? `早先对话摘要${view.summary.current ? `（第 ${view.summary.current.revision} 版${finalSummary ? '，结束前再更新一次' : ''}）` : '（结束前生成）'}` : null,
    final ? `最终版本 v${final.version} 全文` : null,
    view.tasks.length ? `${view.tasks.length} 次派活的任务说明、交付说明、验收结论和改动文件` : null,
    view.relays.length ? `${view.relays.length} 次接力的指令单版本、验收结论和改动文件` : null,
    view.summary.current ? '摘要之后的对话原文' : '全部对话原文',
    '提问次数、实际调用和 token',
  ].filter((x): x is string => Boolean(x));
  return (
    <Sheet open onClose={onClose} title="结束房间" subtitle="结束后写入结论文件，对话记录保留在记录目录" testID="sheet-finish" footerNote="结论.md · 记录目录"
      footer={<><Button label="取消" onPress={onClose} /><Button label={busy ? '正在结束…' : '写结论并结束'} kind="primary" disabled={!note.trim() || busy || (Boolean(openWork) && !endRelay)} hint={!note.trim() ? '先写结语' : openWork && !endRelay ? `先确认按「结束${openTask ? '派活' : '接力'}」处理` : null} onPress={() => void submit('finish', { note: note.trim(), final_summary: finalSummary, ...(sessions ? { sessions } : {}), ...(openWork ? { end_relay: true } : {}) }, '结束房间')} testID="finish-submit" /></>}>
      <View style={{ gap: 6 }}>
        <Text style={p.strong}>结语<Text style={p.small}>　写在结论开头</Text></Text>
        <Field value={note} onChangeText={setNote} multiline numberOfLines={3} style={{ minHeight: 84 }} placeholder="这次讨论定下了什么" testID="finish-note" accessibilityLabel="结语" />
      </View>
      <View style={{ gap: 6 }}>
        <Text style={p.strong}>结论文件会包含</Text>
        {contents.map(x => <View key={x} style={[p.row, { gap: 8 }]}><Icon name="Check" size={15} color={p.t.accent} /><Text style={[p.body, { color: p.t.fg2 }]}>{x}</Text></View>)}
      </View>
      {canSummary ? <Check on={finalSummary} onPress={() => setForm('finish', { ...form('finish'), note, finalSummary: !finalSummary, endRelay })} label="结束前让记录员把摘要更新到最新" testID="finish-summary" /> : null}
      {openTask ? (
        <View style={{ gap: 6, padding: 12, borderRadius: 11, borderWidth: 1, borderColor: p.t.warnLine, backgroundColor: p.t.warnSoft }} testID="finish-relay">
          <Text style={[p.body, { color: p.t.fg }]}>派活 {openTask.n} 还在进行（{openTask.status.label}）。结束房间会按「结束派活」处理：进行中的回合先请求中断，再释放项目锁。执行方的后台命令可能仍在运行，已经改过的文件不会还原。</Text>
          <Check on={endRelay} onPress={() => setForm('finish', { ...form('finish'), note, finalSummary, endRelay: !endRelay })} label="我知道，结束派活并结束房间" testID="finish-end-relay" />
        </View>
      ) : openRelay ? (
        <View style={{ gap: 6, padding: 12, borderRadius: 11, borderWidth: 1, borderColor: p.t.warnLine, backgroundColor: p.t.warnSoft }} testID="finish-relay">
          <Text style={[p.body, { color: p.t.fg }]}>实施接力 {openRelay.n} 还在进行（{openRelay.pill.label}）。结束房间会按「结束接力」处理：进行中的接力回合先请求中断，再释放项目锁。执行方的后台命令可能仍在运行，已经改过的文件不会还原。</Text>
          <Check on={endRelay} onPress={() => setForm('finish', { ...form('finish'), note, finalSummary, endRelay: !endRelay })} label="我知道，结束接力并结束房间" testID="finish-end-relay" />
        </View>
      ) : null}
      <SessionsFate formName="finish" testID="finish-sessions" />
      <OpenTurns verb="结束" testID="finish-running" />
    </Sheet>
  );
}

/**
 * W1: what closing the room does to turns still open, as it happens — a turn that reached its session is
 * interrupted through Paseo (a background command may keep running), one not yet sent is dropped.
 */
function OpenTurns({ verb, testID }: { verb: '结束' | '放弃'; testID: string }) {
  const p = usePalette();
  const { view } = useRoom();
  const everyone = [...view.participants, ...(view.recorder ? [view.recorder] : []), ...view.executors].filter(x => !x.removed);
  // An executor shares its provider's name with a participant, so it is named by its role.
  const name = (x: ParticipantView) => (x === view.recorder ? '记录员' : view.executors.includes(x) ? `${x.label}（派活${x.role === 'verifier' ? '验收' : '执行'}）` : x.label);
  const answering = everyone.filter(x => ['running', 'permission', 'unknown_delivery'].includes(x.status)).map(x => `${name(x)}${x.status === 'permission' ? '在等权限' : '还在回答'}`);
  const queued = everyone.filter(x => x.status === 'queued').map(name);
  if (!answering.length && !queued.length) return null;
  return (
    <View style={{ gap: 4 }} testID={testID}>
      {answering.length ? <Text style={[p.small, { color: p.t.warn }]}>{answering.join('、')}：{verb}时会请求中断，这一轮的回答不会记入。后台命令可能仍在运行，已经改过的文件不会还原。</Text> : null}
      {queued.length ? <Text style={[p.small, { color: p.t.warn }]}>{queued.join('、')} 的派活还没发出，会直接取消。</Text> : null}
    </View>
  );
}

function AbandonSheet({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { view, form } = useRoom();
  const { busy, submit } = useSubmit(onClose);
  const openRelay = view.relays.find(r => !r.closed) ?? null;
  const openTask = view.tasks.find(t => !t.closedLabel) ?? null;
  const sessions = form('abandon').sessions === 'keep' || form('abandon').sessions === 'archive' ? (form('abandon').sessions as 'archive' | 'keep') : undefined;
  return (
    <Sheet open onClose={onClose} title="放弃房间" subtitle="不写结论，记录保留" testID="sheet-abandon"
      footer={<><Button label="取消" onPress={onClose} /><Button label={busy ? '正在放弃…' : '放弃房间'} kind="primary" disabled={busy} onPress={() => void submit('abandon', sessions ? { sessions } : {}, '放弃房间')} testID="abandon-submit" /></>}>
      <Text style={p.body}>放弃后不能再提问。进行中的回答会先请求中断，还没发出的派活直接取消；后台命令可能仍在运行，已经改过的文件不会还原。</Text>
      {openTask ? <Text style={[p.body, { color: p.t.fg2 }]} testID="abandon-relay">派活 {openTask.n}（{openTask.status.label}）会按「结束派活」处理，项目锁在中断请求发出后释放。</Text>
        : openRelay ? <Text style={[p.body, { color: p.t.fg2 }]} testID="abandon-relay">实施接力 {openRelay.n}（{openRelay.pill.label}）会按「结束接力」处理，项目锁在中断请求发出后释放。</Text> : null}
      <SessionsFate formName="abandon" testID="abandon-sessions" />
      <OpenTurns verb="放弃" testID="abandon-running" />
    </Sheet>
  );
}

function FocusSheet({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { view, form, setForm } = useRoom();
  const close = () => { setForm('focus', null); onClose(); };
  const { busy, submit } = useSubmit(close);
  const stored = form('focus');
  const text = 'text' in stored ? String(stored.text ?? '') : (view.focus ?? '');
  const setText = (v: string) => setForm('focus', { text: v });
  const over = text.trim().length > view.limits.focusMax;
  return (
    <Sheet open onClose={close} title="当前焦点" subtitle="写在之后每个包的开头，提醒大家现在聚焦什么" testID="sheet-focus"
      footer={<><Button label="取消" onPress={close} /><Button label="保存" kind="primary" disabled={busy || over || !text.trim()} onPress={() => void submit('focus', { text: text.trim() }, '设置焦点')} testID="focus-submit" /></>}>
      <Field value={text} onChangeText={setText} placeholder="例如 只比较离线队列和主动推两种方案" testID="focus-text" accessibilityLabel="当前焦点" autoFocus />
      <Text style={[p.small, over ? { color: p.t.danger } : null]}>{text.trim().length} / {view.limits.focusMax} 字</Text>
    </Sheet>
  );
}

function RaiseSheet({ guard, onClose }: { guard: 'ask_limit' | 'token_budget' | 'context_swap_tokens'; onClose: () => void }) {
  const p = usePalette();
  const { view, form, setForm } = useRoom();
  const { busy, submit } = useSubmit(onClose);
  const from = guard === 'ask_limit' ? view.limits.askLimit : guard === 'token_budget' ? view.limits.tokenBudget : view.limits.contextSwapThreshold;
  const formName = guard === 'ask_limit' ? 'raise_ask_limit' : guard === 'token_budget' ? 'raise_token_budget' : 'raise_context_swap_tokens';
  const raise = form(formName);
  const to = 'to' in raise ? String(raise.to ?? '') : String(guard === 'ask_limit' ? from + 10 : from + 200_000);
  const note = String(raise.note ?? '');
  const setTo = (v: string) => setForm(formName, { ...form(formName), guard, to: v, note });
  const setNote = (v: string) => setForm(formName, { ...form(formName), guard, to, note: v });
  const n = Number(to);
  const valid = Number.isInteger(n) && n > from;
  return (
    <Sheet open onClose={onClose} title={guard === 'ask_limit' ? '提高提问上限' : guard === 'token_budget' ? '提高 token 预算' : '提高上下文换新阈值'} subtitle={`现在是 ${from}${guard === 'ask_limit' ? ' 次' : ' token'}；理由会写进记录`} testID="sheet-raise"
      footer={<><Button label="取消" onPress={onClose} /><Button label="提高" kind="primary" disabled={busy || !valid || !note.trim()} onPress={() => void submit('raise_limit', { guard, to: n, note: note.trim() }, '提高上限')} testID="raise-submit" /></>}>
      <View style={[p.row, { gap: 10 }]}>
        <Text style={p.body}>提高到</Text>
        <Field value={to} onChangeText={setTo} keyboardType="numeric" style={{ width: 140 }} testID="raise-to" accessibilityLabel="新的上限" />
      </View>
      <Field value={note} onChangeText={setNote} multiline numberOfLines={2} style={{ minHeight: 60 }} placeholder="为什么还要继续" testID="raise-note" accessibilityLabel="理由" />
    </Sheet>
  );
}

function SummaryWriteSheet({ stopSeq, onClose }: { stopSeq: number; onClose: () => void }) {
  const p = usePalette();
  const { view, form, setForm } = useRoom();
  const close = () => { setForm('summary_write', null); onClose(); };
  const { busy, submit } = useSubmit(close);
  const stored = form('summary_write');
  const text = 'text' in stored ? String(stored.text ?? '') : (view.summary.current?.text ?? '');
  const setText = (v: string) => setForm('summary_write', { text: v, stopSeq });
  const over = text.length > view.limits.summaryChars;
  return (
    <Sheet open onClose={close} narrow={false} title="手写摘要" subtitle="代替记录员这次没写成的摘要，之后补送用它" testID="sheet-summary-write"
      footer={<><Button label="取消" onPress={close} /><Button label="保存摘要" kind="primary" disabled={busy || !text.trim() || over} onPress={() => void submit('summary_write', { stop_seq: stopSeq, text: text.trim() }, '手写摘要')} testID="summary-write-submit" /></>}>
      <Field value={text} onChangeText={setText} multiline numberOfLines={14} style={{ minHeight: 280 }} testID="summary-write-text" accessibilityLabel="摘要" />
      <Text style={[p.small, over ? { color: p.t.danger } : null]}>{text.length} / {view.limits.summaryChars} 字</Text>
    </Sheet>
  );
}

function SummarySheet({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { view, form, setForm } = useRoom();
  const { busy, submit } = useSubmit(onClose);
  const current = view.summary.current;
  const stored = form('summary');
  const [editing, setEditing] = useState(Boolean(stored.note || (stored.text && stored.text !== current?.text)));
  const text = 'text' in stored ? String(stored.text ?? '') : (current?.text ?? '');
  const note = String(stored.note ?? '');
  const setText = (v: string) => setForm('summary', { ...form('summary'), text: v, note });
  const setNote = (v: string) => setForm('summary', { ...form('summary'), text, note: v });
  if (!current) return null;
  const over = text.length > view.limits.summaryChars;
  const close = () => { if (editing) setForm('summary', null); onClose(); };
  return (
    <Sheet open onClose={close} narrow={false} title={`摘要 · 第 ${current.revision} 版`} subtitle={`${current.author === 'host' ? '你' : '记录员'}${current.reason === 'correct' ? '更正' : '写'}于 ${fmtTime(current.ts)}${current.note ? ` · ${current.note}` : ''}`} testID="sheet-summary"
      footerNote={view.summary.holdersOld.length ? `持有旧版的参与者：${view.summary.holdersOld.join('、')}` : null}
      footer={editing
        ? <><Button label="取消更正" onPress={() => { setEditing(false); setForm('summary', null); }} /><Button label="保存更正" kind="primary" disabled={busy || !note.trim() || !text.trim() || over || text.trim() === current.text.trim()} hint={note.trim() ? null : '更正要写说明'} onPress={() => void submit('summary_correct', { text: text.trim(), note: note.trim() }, '更正摘要')} testID="summary-correct-submit" /></>
        : <><Button label="关闭" onPress={close} /><Button label="更正" icon="PenLine" kind="primary" disabled={Boolean(view.closed)} onPress={() => setEditing(true)} testID="summary-correct" /></>}>
      {editing ? (
        <>
          <Field value={note} onChangeText={setNote} placeholder="更正说明（必填），会随新版一起送给收过旧版的人" testID="summary-correct-note" accessibilityLabel="更正说明" />
          <Field value={text} onChangeText={setText} multiline numberOfLines={14} style={{ minHeight: 280 }} testID="summary-correct-text" accessibilityLabel="摘要" />
          <Text style={[p.small, over ? { color: p.t.danger } : null]}>{text.length} / {view.limits.summaryChars} 字</Text>
        </>
      ) : <Markdownish text={current.text} testID="summary-text" />}
      {!editing && view.summary.revisions.length > 1 ? (
        <View style={{ gap: 4 }}>
          <Text style={[p.faint, { fontWeight: '600' }]}>版本历史</Text>
          {view.summary.revisions.map(r => <Text key={r.revision} style={p.small}>第 {r.revision} 版 · {r.author === 'host' ? '你' : '记录员'}{r.reason === 'correct' ? `更正：${r.note}` : '扩展'} · {fmtTime(r.ts)}</Text>)}
        </View>
      ) : null}
    </Sheet>
  );
}

function UnpinTopicSheet({ pinId, onClose }: { pinId: string; onClose: () => void }) {
  const p = usePalette();
  const { view } = useRoom();
  const { busy, submit } = useSubmit(onClose);
  const pin = view.pins.find(x => x.id === pinId);
  return (
    <Sheet open onClose={onClose} title="撤销题目的钉住？" subtitle="之后的提问不再附带题目" testID="sheet-unpin-topic"
      footer={<><Button label="保留" onPress={onClose} /><Button label="撤销钉住" kind="primary" disabled={busy} onPress={() => void submit('unpin', { pin_id: pinId }, '撤销题目钉住')} testID="unpin-topic-submit" /></>}>
      <Text style={p.body} numberOfLines={4}>{pin?.text}</Text>
      <Text style={p.small}>收过题目的参与者下次会被告知它已撤销。</Text>
    </Sheet>
  );
}

function ReplacePinSheet({ seq, onClose }: { seq: number; onClose: () => void }) {
  const p = usePalette();
  const { view, entry } = useRoom();
  const { busy, submit } = useSubmit(onClose);
  const active = view.pins.filter(x => x.status === 'active');
  const [picked, setPicked] = useState<string | null>(active.length === 1 ? active[0].id : null);
  return (
    <Sheet open onClose={onClose} title="用这条替代" subtitle="被替代的约束不再附带，收过它的人下次会被告知" testID="sheet-replace-pin"
      footer={<><Button label="取消" onPress={onClose} /><Button label="替代" kind="primary" disabled={busy || !picked} onPress={() => void submit('replace_pin', { seq, pin_id: picked }, '替代约束')} testID="replace-submit" /></>}>
      <Text style={p.small}>新约束：{oneLine(entry(seq)?.text ?? '', 80)}</Text>
      <View style={{ gap: 6 }}>
        {active.map(x => <ToggleChip key={x.id} label={oneLine(x.text, 48)} on={picked === x.id} onPress={() => setPicked(x.id)} testID={`replace-${x.id}`} />)}
      </View>
    </Sheet>
  );
}

// 0.9 (R231): the order the parts appear in the package.
const GROUP_ORDER = ['intro', 'constraints', 'changes', 'correction', 'summary', 'fill', 'raw', 'attach', 'quote', 'background', 'host'];
const GROUP_ICON: Record<string, string> = { constraints: 'ShieldCheck', changes: 'Pin', summary: 'NotebookPen', correction: 'PenLine', raw: 'Quote', quote: 'Quote', background: 'Mail', host: 'PenLine' };

/** An entry the room itself wrote (a relay node): named 「房间」, as in the packages the participants receive. */
function RoomTile() {
  const { t } = usePalette();
  return (
    <View accessibilityLabel="房间" style={{ height: 22, paddingHorizontal: 6, borderRadius: 6, backgroundColor: t.surface2, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: t.fg2, fontSize: 12, fontWeight: '600' }}>房间</Text>
    </View>
  );
}

/** 0.9 (R252, 原型 step 6): one block per part of the package, in the order it is sent — a colour
 *  swatch, what the part is and how big, and the part itself as the participant will read it. */
const PART: Record<string, { label: (g: PreviewGroup) => string; detail: (g: PreviewGroup) => string }> = {
  intro: { label: () => '开场信息', detail: g => `${g.count ? `约束 ${g.count} 条 · ` : ''}${g.chars.toLocaleString('en-US')} 字 · 这个会话只给这一次` },
  changes: { label: g => g.title, detail: g => `${g.chars.toLocaleString('en-US')} 字 · 只补这一次` },
  correction: { label: () => '摘要更正', detail: g => `${g.chars.toLocaleString('en-US')} 字` },
  summary: { label: g => g.title, detail: g => `${g.chars.toLocaleString('en-US')} 字 · 更早的部分由记录员写成` },
  fill: { label: () => '它没看过的对话', detail: g => `${g.rounds ? `${g.rounds} 轮 · ` : ''}${g.chars.toLocaleString('en-US')} 字 · 原文，按时间顺序` },
  attach: { label: () => '附带', detail: g => `${g.chars.toLocaleString('en-US')} 字 · 你请教另一家的问答，只附这一次` },
  quote: { label: () => '引用的发言', detail: g => `${g.count} 条 · ${g.chars.toLocaleString('en-US')} 字` },
  background: { label: () => '抄送给它的背景', detail: g => `${g.count} 条 · ${g.chars.toLocaleString('en-US')} 字` },
  host: { label: () => '你的问题', detail: g => `${g.chars.toLocaleString('en-US')} 字` },
};

function PreviewSheet({ packages, error, onClose }: { packages: PreviewPackage[]; error: string | null; onClose: () => void }) {
  const p = usePalette();
  const { who, view } = useRoom();
  const [index, setIndex] = useState(0);
  const pkg = packages[Math.min(index, packages.length - 1)];
  const scrub = view.participants.some(x => x.alias);
  const taskCtx = pkg?.kind === 'task_package' ? pkg.context : null;
  const swatch = (key: string) => key === 'fill' ? p.t.info : key === 'attach' ? p.t.lav : key === 'changes' ? p.t.warn : key === 'host' ? p.t.accent : key === 'intro' ? p.t.faint : p.t.borderStrong;
  const intro = pkg?.kind === 'package' && pkg.groups.some(g => g.key === 'intro');
  const say = pkg?.kind === 'package'
    ? `共约 ${approxChars(pkg.chars).replace(/^约 /, '')}。${intro ? '开场信息只在这个会话的第一条里给一次。' : '开场信息它收过，不再重发。'}`
    : pkg?.kind === 'task_package' ? `共约 ${pkg.chars} 字` : error ?? undefined;
  return (
    <Sheet open onClose={onClose} narrow={false} title={pkg ? `${pkg.label} 这次会收到什么` : '预览'} subtitle={say} testID="sheet-preview"
      footer={<Button label="关闭" onPress={onClose} testID="preview-close" />}>
      {packages.length > 1 ? <Seg<string> value={String(index)} onChange={v => setIndex(Number(v))} options={packages.map((x, i) => ({ value: String(i), label: x.label }))} testID="preview-who" /> : null}
      {error ? <Text style={[p.body, { color: p.t.danger }]}>{error}</Text> : null}
      {pkg?.kind === 'needs_summary' ? <Text style={p.body} testID="preview-needs-summary">它没看过的内容太多，发送后会先请记录员把更早的部分写成摘要，再按新摘要发出；现在还不知道确切内容。</Text> : null}
      {pkg?.kind === 'task_later' ? <Text style={p.body} testID="preview-task-later">{pkg.text}</Text> : null}
      {pkg?.kind === 'over_budget' ? <Text style={[p.body, { color: p.t.warn }]} testID="preview-over">{pkg.reason === 'summary_over_budget' ? '带上摘要后' : '必需部分'}约 {pkg.chars} 字，超过整包上限 {pkg.limit} 字，这样发不出去。</Text> : null}
      {pkg?.kind === 'task_package' && taskCtx ? (
        <>
          <Text style={p.small} testID="preview-task-manifest">
            {[`约束（不含开场题目）`, taskCtx.quote.length ? `引用 ${taskCtx.quote.length} 条` : null, `共 ${taskCtx.chars} 字`].filter(Boolean).join(' · ')}
          </Text>
          <ScrollView style={{ maxHeight: 420, borderWidth: 1, borderColor: p.t.border, borderRadius: 10 }} contentContainerStyle={{ padding: 12 }}>
            <Text style={[p.mono, { lineHeight: 20 }]} selectable testID="preview-task-text">{pkg.text}</Text>
          </ScrollView>
        </>
      ) : null}
      {pkg?.kind === 'package' ? (
        <View style={{ gap: 14 }} testID="preview-groups">
          {[...pkg.groups].sort((a, b) => GROUP_ORDER.indexOf(a.key) - GROUP_ORDER.indexOf(b.key)).map(g => {
            const part = PART[g.key] ?? { label: () => g.title, detail: (x: PreviewGroup) => `${x.chars} 字` };
            return (
              <View key={g.key} style={{ gap: 6 }} testID={`preview-group-${g.key}`}>
                <View style={[p.row, { gap: 7, flexWrap: 'wrap' }]}>
                  <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: swatch(g.key) }} />
                  <Text style={[p.small, { color: p.t.fg2, fontWeight: '700' }]}>{part.label(g)}</Text>
                  <Text style={p.faint} testID={`preview-group-${g.key}-size`}>{part.detail(g)}</Text>
                </View>
                {g.text !== undefined ? (
                  <ScrollView style={{ maxHeight: 250, borderWidth: 1, borderColor: p.t.border, borderRadius: 10, backgroundColor: p.t.surface }} contentContainerStyle={{ paddingHorizontal: 13, paddingVertical: 10 }}>
                    <Text style={[p.body, { color: p.t.fg2, fontSize: 14, lineHeight: 21 }]} selectable>{g.text}</Text>
                  </ScrollView>
                ) : g.items.length ? (
                  <View style={{ borderWidth: 1, borderColor: p.t.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, gap: 6 }}>
                    {g.items.map(it => {
                      const x = it.author === 'host' || it.author === 'room' ? null : who(it.author);
                      return (
                        <View key={`${g.key}-${it.seq}`} style={[p.row, { alignItems: 'flex-start' }]}>
                          {it.author === 'room' ? <RoomTile /> : <Tile provider={it.author === 'host' ? 'host' : x?.provider ?? ''} size="sm" label={x?.label ?? '你'} />}
                          <Text style={[p.body, { flex: 1, color: p.t.fg2 }]} numberOfLines={2}>{it.excerpt.replace(/\s+/g, ' ')}</Text>
                        </View>
                      );
                    })}
                  </View>
                ) : null}
              </View>
            );
          })}
          {scrub ? <Text style={p.small}>包里的名字仍然是「{view.participants.map(x => x.alias).filter(Boolean).map(a => `参与者${a}`).join('、')}」，和以前一样，免得它按品牌站队。</Text> : null}
        </View>
      ) : null}
    </Sheet>
  );
}

function PackagesSheet({ batchId, onClose }: { batchId: string; onClose: () => void }) {
  const p = usePalette();
  const { view } = useRoom();
  const load = usePackages(view.roomId);
  const [packages, setPackages] = useState<SentPackage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  useEffect(() => { void load(batchId).then(r => { if (r.ok) setPackages(r.packages.filter(x => x.kind === 'say')); else setError(r.error ?? '读取失败'); }).catch(e => setError(String(e))); }, [batchId]);
  const pkg = packages?.[Math.min(index, packages.length - 1)];
  const c = pkg?.context;
  return (
    <Sheet open onClose={onClose} narrow={false} title={pkg ? `${pkg.label} 收到的内容` : '这次发出的内容'} subtitle="记录里保存的正文和送达清单" testID="sheet-packages" footer={<Button label="关闭" onPress={onClose} />}>
      {error ? <Text style={[p.body, { color: p.t.danger }]}>{error}</Text> : null}
      {!packages && !error ? <Text style={p.small}>正在读取…</Text> : null}
      {packages && packages.length > 1 ? <Seg<string> value={String(index)} onChange={v => setIndex(Number(v))} options={packages.map((x, i) => ({ value: String(i), label: `${x.label}${x.phase === 'superseded' ? '（已换新包）' : ''}` }))} testID="packages-who" /> : null}
      {c ? (
        <Text style={p.small} testID="packages-manifest">
          {[`附带发言 ${c.raw.length} 条`, c.quote.length ? `引用 ${c.quote.length} 条` : null, c.summary ? `摘要第 ${c.summary.revision} 版` : null, c.pin_changes.length ? `约束变更 ${c.pin_changes.length} 条` : null, c.omitted.length ? `超出上限没附带 ${c.omitted.length} 条` : null, `共 ${c.chars} 字`].filter(Boolean).join(' · ')}
        </Text>
      ) : null}
      {pkg ? (
        <ScrollView horizontal={false} style={{ maxHeight: 420, borderWidth: 1, borderColor: p.t.border, borderRadius: 10 }} contentContainerStyle={{ padding: 12 }}>
          <Text style={[p.mono, { lineHeight: 20 }]} selectable testID="packages-text">{pkg.text}</Text>
        </ScrollView>
      ) : null}
    </Sheet>
  );
}

function ReplySheet({ seq, onClose }: { seq: number; onClose: () => void }) {
  const p = usePalette();
  const { view, who, run, quotes, toggleQuote } = useRoom();
  let reply = null as import('../shared/core/view.ts').ReplyView | null;
  for (const item of view.timeline) {
    if (item.type === 'reply' && item.seq === seq) reply = item.reply;
    if (item.type === 'host') for (const r of item.batch?.recipients ?? []) if (r.reply?.seq === seq) reply = r.reply;
  }
  if (!reply) return null;
  const x = who(reply.participantId);
  const quoted = quotes.includes(seq);
  return (
    <Sheet open onClose={onClose} narrow={false} title={x?.label ?? reply.participantId} subtitle={`${fmtTime(reply.ts)} · 用时 ${fmtDuration(reply.runMs)}`} testID="sheet-reply"
      footer={<>
        {!view.closed ? <Button label={reply.final ? `取消最终版本 v${reply.final.version}` : '标为最终版本'} icon="BadgeCheck" onPress={() => void run(reply!.final ? 'unmark_final' : 'mark_final', { reply_seq: seq }, '最终版本').then(ok => ok && onClose())} testID="reply-final" /> : null}
        {!view.closed ? <Button label={quoted ? '取消引用' : '引用'} icon="Quote" kind="primary" onPress={() => { toggleQuote(seq); onClose(); }} testID="reply-quote" /> : null}
      </>}>
      <Markdownish text={reply.text} />
      {reply.files.length ? <Text style={p.faint}>涉及文件：{reply.files.join('、')}</Text> : null}
    </Sheet>
  );
}

function OpenClosedSheet({ participantId, onClose, navigation }: { participantId: string; onClose: () => void; navigation: Nav }) {
  const p = usePalette();
  const { who } = useRoom();
  const x = who(participantId);
  return (
    <Sheet open onClose={onClose} title="打开已关闭的会话？" subtitle="打开会拉起它的进程" testID="sheet-open-closed"
      footer={<><Button label="取消" onPress={onClose} /><Button label="仍然打开" kind="primary" onPress={() => { if (x?.agentId) navigation?.openAgent({ agentId: x.agentId }); onClose(); }} testID="confirm-open-closed" /></>}>
      <Text style={p.body}>{x?.label} 的会话已关闭{x?.status === 'closed_rebuild' ? '；它重启后无法续接，下次问它时会新开会话重建上下文，打开旧会话可能失败' : ''}。</Text>
      {x?.keepSkipOnResume ? <Text style={p.body} testID="open-closed-keep-config">打开后这个会话会加载你的用户级说明；下次问它时插件会换新会话并补发前情。</Text> : null}
    </Sheet>
  );
}
