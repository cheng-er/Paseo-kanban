import {useRpc} from './rpc.ts';
// Relays in the room. 0.7: a task dispatch (派活) is one card with four sections — the spec, the
// execution, the changed files, the verification — and closes by itself; there is nothing for the
// host to decide. Pre-0.7 relays stay as read-only cards. The start dialog and the decision area
// are gone (checkpoint two builds the 派活 composer).
import {usePaseo} from '@getpaseo/plugin/client';
import { progressRpc } from '../shared/contracts.ts';
import { copyText, Icon, ScrollView, useToast } from '@getpaseo/plugin/client/react-native';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, Text, View, type ViewStyle } from 'react-native';
import type { RelayDocView, RelayView, TaskView } from '../shared/core/view.ts';
import { useRoom } from './room.tsx';
import { Button, Dots, fmtTime, Markdownish, Pill, Sheet, Tile, usePalette, type PillTone, type PressState } from './ui.tsx';

const TURN_LABEL: Record<string, string> = { sheet: '写说明', execute: '执行', verify: '验收' };

// ------------------------------------------------------------------ live progress of an open session

interface Progress { done: string[]; now: string | null }

function actionLine(item: Record<string, unknown>): string | null {
  const detail = (item.detail ?? {}) as Record<string, unknown>;
  const type = `${String(detail.type ?? '')} ${String(item.name ?? '')}`.toLowerCase();
  const target = typeof detail.filePath === 'string' ? detail.filePath : typeof detail.command === 'string' ? detail.command : typeof detail.pattern === 'string' ? detail.pattern : '';
  const short = target.length > 60 ? `${target.slice(0, 60)}…` : target;
  const verb = /read|view/.test(type) ? '读' : /edit|patch/.test(type) ? '改' : /write|create/.test(type) ? '写' : /grep|search|glob|find/.test(type) ? '搜索' : /shell|bash|command|exec/.test(type) ? '运行' : null;
  if (!short) return verb ? `${verb}${verb === '运行' ? '命令' : verb === '搜索' ? '' : '文件'}` : item.name ? String(item.name) : null;
  return `${verb ?? String(item.name ?? '工具')} ${short}`;
}

/**
 * Recent actions of the turn in progress. Only mounted for a session the view says is open (F4): reading a
 * closed session's timeline would reopen it. Nothing is written back; the record never depends on this.
 */
function useProgress(agentId: string | null, enabled: boolean): Progress {
  const paseo = usePaseo();
  const fetchProgress = useRpc(progressRpc);
  const { view } = useRoom();
  const [progress, setProgress] = useState<Progress>({ done: [], now: null });
  const acc = useRef<{ id: string; line: string }[]>([]);
  useEffect(() => {
    if (!agentId || !enabled) { setProgress({ done: [], now: null }); return; }
    let alive = true;
    acc.current = [];
    const flush = () => { if (alive) setProgress({ done: acc.current.slice(-5, -1).map(x => x.line), now: acc.current.at(-1)?.line ?? null }); };
    const take = (item: Record<string, unknown>) => {
      if (item.type === 'user_message') acc.current = [];
      if (item.type !== 'tool_call') return;
      const line = actionLine(item);
      if (!line) return;
      const id = String(item.callId ?? `${acc.current.length}:${line}`);
      const known = acc.current.find(x => x.id === id);
      if (known) { if (line.length >= known.line.length) known.line = line; } else acc.current.push({ id, line });
    };
    const timeline = paseo.agents.ref(agentId).timeline;
    void fetchProgress({ roomId: view.roomId, agentId }).then(page => {
      for (const item of page.items) take(item);
      flush();
    }).catch(() => {});
    const unsubscribe = timeline.subscribe(update => {
      const event = (update as { event?: { type?: string; item?: Record<string, unknown> } }).event;
      if (event?.type === 'timeline' && event.item) { take(event.item); flush(); }
    }) as unknown as () => void;
    return () => { alive = false; unsubscribe(); };
  }, [agentId, enabled, paseo, fetchProgress, view.roomId]);
  return progress;
}

// ------------------------------------------------------------------ cards

/** A `relay` timeline item is either a 0.7 派活 or a pre-0.7 relay. */
export function RelayCard({ relayId }: { relayId: string }) {
  const { view } = useRoom();
  const task = view.tasks.find(r => r.id === relayId);
  if (task) return <TaskCard task={task} />;
  const relay = view.relays.find(r => r.id === relayId);
  return relay ? <LegacyCard relay={relay} /> : null;
}

function TaskCard({ task }: { task: TaskView }) {
  const p = usePalette();
  const { who, whoProvider } = useTaskCardHelpers();
  const role = (id: string | null, text: string, dashed = false) => {
    const x = id ? who(id) : null;
    return (
      <View style={[p.row, { gap: 5 }]}>
        <Tile provider={x?.provider ?? ''} size="sm" dashed={dashed} label={x?.label ?? '—'} />
        <Text style={p.small}>{text}</Text>
      </View>
    );
  };
  const s = task.sections;
  // On a closed card the first section without a document is the one that went wrong (bad);
  // later unfinished sections are simply hidden, like the boards show.
  const ordered: ('spec' | 'execute' | 'verify')[] = ['spec', 'execute', 'verify'];
  const closedBad = task.closedOutcome === 'interrupted' || task.closedOutcome === 'failed';
  const badKey = closedBad ? ordered.find(k => s[k].state !== 'done' && !(k === 'spec' && s.spec.state === 'off')) ?? null : null;
  return (
    <View style={{ borderWidth: 1, borderColor: p.t.borderStrong, borderRadius: 16, backgroundColor: p.t.bg, overflow: 'hidden', boxShadow: '0 4px 18px rgba(16,18,24,0.07)' } as ViewStyle} testID={`task-${task.n}`}>
      <View style={[p.row, { gap: 10, paddingHorizontal: 14, paddingVertical: 11, flexWrap: 'wrap' }]}>
        <View style={[p.row, { gap: 7 }]}><Icon name="Wrench" size={16} color={p.t.muted} /><Text style={p.strong}>派活 {task.n}</Text></View>
        <View style={[p.row, { gap: 6, flexWrap: 'wrap' }]}>
          {task.roles.writer ? <>{role(task.roles.writer, '写说明')}<Text style={p.faint}>·</Text></> : null}
          {role(task.roles.executor, `执行 · ${task.roles.executorSession}${task.roles.executorTag ? ` · ${task.roles.executorTag}` : ''}`, true)}
          <Text style={p.faint}>·</Text>
          {/* 0.10 (R408): 「验收 · Codex · 新会话」 or 「验收 · 参与者乙」. */}
          {role(task.roles.verifier, task.roles.verifierLabel ? `验收 · ${task.roles.verifierLabel}` : '验收')}
        </View>
        <View style={{ flex: 1 }} />
        <Pill label={task.status.label} tone={task.status.tone} testID={`task-pill-${task.n}`} />
      </View>
      <View style={{ borderTopWidth: 1, borderColor: p.t.border }} testID={`task-body-${task.n}`}>
        <SpecSection task={task} bad={badKey === 'spec'} whoProvider={whoProvider} />
        <ExecuteSection task={task} bad={badKey === 'execute'} whoProvider={whoProvider} />
        <FilesSection task={task} />
        <VerifySection task={task} bad={badKey === 'verify'} whoProvider={whoProvider} />
      </View>
    </View>
  );
}

/** Resolve participant views for the three task roles. */
function useTaskCardHelpers() {
  const { who } = useRoom();
  return { who, whoProvider: (id: string | null) => (id ? who(id)?.provider ?? null : null) };
}

function TaskMark({ state }: { state: 'done' | 'live' | 'bad' | 'off' }) {
  const p = usePalette();
  const bg = state === 'done' ? p.t.accentSoft : state === 'live' || state === 'bad' ? p.t.warnSoft : p.t.surface2;
  return (
    <View style={{ width: 19, height: 19, borderRadius: 10, backgroundColor: bg, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
      {state === 'done' ? <Icon name="Check" size={12} color={p.t.accent} />
        : state === 'live' ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: p.t.warn }} />
          : state === 'bad' ? <Icon name="CircleAlert" size={13} color={p.t.warn} />
            : <Icon name="X" size={11} color={p.t.faint} />}
    </View>
  );
}

/** One collapsible section: a clickable header row (chevron, mark, name, sub) plus an optional body. */
function TaskSec({ mark, title, sub, right, defaultOpen, testID, children }: {
  mark: 'done' | 'live' | 'bad' | 'off'; title: string; sub?: ReactNode; right?: ReactNode; defaultOpen?: boolean; testID: string; children?: ReactNode;
}) {
  const p = usePalette();
  const [open, setOpen] = useState(defaultOpen === true);
  const hasBody = Boolean(children);
  // 0.10 r1 (U1): the title never wraps; the line after it shrinks and ends in …, clear of the button on the right.
  return (
    <View testID={testID}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingRight: 8 }}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} disabled={!hasBody} onPress={() => setOpen(o => !o)}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 9, flex: 1, minWidth: 0, overflow: 'hidden', paddingLeft: 14, paddingVertical: 9 }}>
          <View style={{ transform: [{ rotate: open ? '0deg' : '-90deg' }], opacity: hasBody ? 1 : 0 }}>
            <Icon name="ChevronDown" size={14} color={p.t.faint} />
          </View>
          <TaskMark state={mark} />
          <Text style={[p.small, { fontWeight: '600', color: p.t.fg, flexShrink: 0 }]} numberOfLines={1} testID={`${testID}-title`}>{title}</Text>
          {sub ? <View style={{ flex: 1, flexShrink: 1, minWidth: 0 }} testID={`${testID}-sub`}>{sub}</View> : null}
        </Pressable>
        {right ? <View style={{ flexShrink: 0 }}>{right}</View> : null}
      </View>
      {open && hasBody ? <View style={{ paddingLeft: 47, paddingRight: 14, paddingBottom: 12, gap: 8 }}>{children}</View> : null}
    </View>
  );
}

function SecSub({ provider, text }: { provider: string | null; text: string }) {
  const p = usePalette();
  return (
    <View style={[p.row, { gap: 5, flexShrink: 1, minWidth: 0 }]}>
      {provider ? <View style={{ flexShrink: 0 }}><Tile provider={provider} size="sm" /></View> : null}
      <Text style={[p.small, { flexShrink: 1, minWidth: 0 }]} numberOfLines={1}>{text}</Text>
    </View>
  );
}

function badSub(task: TaskView, who: string): string {
  if (task.closedOutcome === 'interrupted') {
    return task.closedReason === '主持人中断' && task.closedAt ? `${who} · 你在 ${fmtTime(task.closedAt)} 时中断` : `${who} · ${task.closedReason ?? '已中断'}`;
  }
  if (task.closedOutcome === 'failed') return `${who} · 回合失败`;
  return `${who} · ${task.closedReason ?? '已结束'}`;
}

function badNote(task: TaskView, key: 'spec' | 'execute' | 'verify'): string {
  if (task.neverStarted) return '执行方没有开始：派活发出后它一次都没有接手，可以重新派活。';
  if (task.closedOutcome === 'interrupted') {
    const noDoc = key === 'execute' ? '没有交付说明，所以没有验收。' : key === 'verify' ? '没有验收报告。' : '没有任务说明。';
    return `它的后台命令可能仍在运行，确认已经结束再派下一次活。${noDoc}`;
  }
  return `${task.closedReason ?? '回合失败'}。可以再派一次。`;
}

function SpecSection({ task, bad, whoProvider }: { task: TaskView; bad: boolean; whoProvider: (id: string | null) => string | null }) {
  const p = usePalette();
  const { who, openSheet } = useRoom();
  const sec = task.sections.spec;
  if (sec.state === 'off') return null;
  if (task.closedLabel && sec.state !== 'done' && !bad) return null;
  const writer = task.roles.writer;
  const live = sec.state === 'live';
  const mark = bad ? 'bad' : live ? 'live' : sec.state === 'done' ? 'done' : 'off';
  const sub = bad ? badSub(task, who(writer)?.label ?? '写说明方')
    : live ? `${who(writer)?.label ?? ''} · ${fmtDur(task.turn?.runMs)}`
    : sec.state === 'done' ? [sec.by ? `${sec.by} 写` : null, sec.elapsedMs != null ? `用时 ${fmtDur(sec.elapsedMs)}` : null, sec.chars != null ? `约 ${sec.chars} 字` : null].filter(Boolean).join(' · ')
      : `${who(writer)?.label ?? ''} · 等待开始`;
  return (
    <TaskSec mark={mark} title="任务说明" testID={`task-sheet-${task.n}`} defaultOpen={live || bad}
      sub={<SecSub provider={whoProvider(writer)} text={sub} />}
      right={sec.doc ? <Button label="单独查看" icon="PanelRight" kind="ghost" size="sm" onPress={() => openSheet({ kind: 'relay_doc', relayId: task.id, doc: 'sheet' })} testID={`task-sheet-open-${task.n}`} /> : null}>
      {bad ? (
        <>
          <Text style={[p.small, { color: p.t.warn }]} testID={`task-note-${task.n}`}>{badNote(task, 'spec')}</Text>
          {writer ? <Acts task={task} participantId={writer} interrupt={false} /> : null}
        </>
      ) : live ? <TurnProgress task={task} fallback={`正在写说明，写完自动交给${who(task.roles.executor)?.label ?? '执行方'}`} /> : null}
    </TaskSec>
  );
}

function ExecuteSection({ task, bad, whoProvider }: { task: TaskView; bad: boolean; whoProvider: (id: string | null) => string | null }) {
  const p = usePalette();
  const { who, openSheet, run, pending } = useRoom();
  const sec = task.sections.execute;
  if (sec.state === 'off') return null;
  if (task.closedLabel && sec.state !== 'done' && !bad) return null;
  const lock = sec.lockHolder;
  const live = sec.state === 'live' && !lock;
  const mark = bad ? 'bad' : live ? 'live' : sec.state === 'done' ? 'done' : 'off';
  const exec = task.roles.executor;
  const sub = bad ? badSub(task, who(exec)?.label ?? '执行方')
    : lock ? `同一项目正被「${lock}」占用，空出来后自动开始`
    : live ? `${who(exec)?.label ?? ''}${task.roles.executorTag ? ` · ${task.roles.executorTag}` : ''} · ${fmtDur(task.turn?.runMs)}${task.turn?.limitMs ? ` / 上限 ${Math.round(task.turn.limitMs / 60000)} 分钟` : ''}`
    : sec.state === 'done' ? [sec.by, sec.elapsedMs != null ? `用时 ${fmtDur(sec.elapsedMs)}` : null].filter(Boolean).join(' · ')
      : `${who(exec)?.label ?? ''} · ${task.roles.writer ? '任务说明写好后自动开始' : '等待开始'}`;
  return (
    <TaskSec mark={mark} title={sec.state === 'done' ? '交付说明' : '执行'} testID={`task-delivery-${task.n}`} defaultOpen={live || bad}
      sub={lock ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1, minWidth: 0 }}><Icon name="Lock" size={13} color={p.t.faint} /><Text style={[p.small, { flexShrink: 1, minWidth: 0 }]} numberOfLines={1}>{sub}</Text></View> : <SecSub provider={whoProvider(exec)} text={sub} />}
      right={lock && task.canInterrupt
        ? <Button label="中断" icon="Square" kind="ghost" size="sm" disabled={pending !== null} onPress={() => void run('task_interrupt', { expect: { relay_id: task.id } }, '中断派活')} testID={`task-interrupt-${task.n}`} />
        : sec.doc ? <Button label="单独查看" icon="PanelRight" kind="ghost" size="sm" onPress={() => openSheet({ kind: 'relay_doc', relayId: task.id, doc: 'delivery' })} testID={`task-delivery-open-${task.n}`} /> : null}>
      {bad ? (
        <>
          <Text style={[p.small, { color: p.t.warn }]} testID={`task-note-${task.n}`}>{badNote(task, 'execute')}</Text>
          <Acts task={task} participantId={exec} interrupt={false} />
        </>
      ) : live ? <TurnProgress task={task} /> : null}
    </TaskSec>
  );
}

const CHANGE_LABEL: Record<string, string> = { added: '新增', modified: '修改', removed: '删除' };

function FilesSection({ task }: { task: TaskView }) {
  const p = usePalette();
  const files = task.sections.files;
  if (files.state !== 'done' && files.state !== 'bad') return null;
  const sub = files.state === 'bad'
    ? files.note ?? '无法比较'
    : files.changes.length ? `${files.changes.length} 个${files.headChanged ? ' · 含新提交' : ''}` : '没有文件变化';
  return (
    <TaskSec mark={files.state === 'bad' ? 'bad' : 'done'} title="改动文件" testID={`task-files-${task.n}`} defaultOpen={files.state === 'done' && !task.closedLabel}
      sub={<Text style={[p.small, { flexShrink: 1, minWidth: 0 }]} numberOfLines={1}>{sub}</Text>}>
      {files.changes.slice(0, 30).map(c => (
        <View key={c.path} style={[p.row, { gap: 8 }]}>
          <View style={{ paddingHorizontal: 6, borderRadius: 5, backgroundColor: c.change === 'added' ? p.t.accentSoft : c.change === 'removed' ? p.t.warnSoft : p.t.surface2 }}>
            <Text style={{ fontSize: 13, lineHeight: 20, fontWeight: '600', color: c.change === 'added' ? p.t.accent : c.change === 'removed' ? p.t.warn : p.t.muted }}>{CHANGE_LABEL[c.change]}</Text>
          </View>
          <Text style={[p.mono, { flex: 1 }]} numberOfLines={1} selectable>{c.path}</Text>
        </View>
      ))}
      {files.changes.length > 30 ? <Text style={p.faint}>还有 {files.changes.length - 30} 个文件，见 room.md</Text> : null}
      {files.note ? <Text style={p.small} testID={`task-files-note-${task.n}`}>{files.note}</Text> : null}
    </TaskSec>
  );
}

function VerifySection({ task, bad, whoProvider }: { task: TaskView; bad: boolean; whoProvider: (id: string | null) => string | null }) {
  const p = usePalette();
  const { who, openSheet, view } = useRoom();
  const sec = task.sections.verify;
  if (sec.state === 'off') return null;
  if (task.closedLabel && sec.state !== 'done' && !bad) return null;
  const failed = sec.state === 'done' && sec.passed === false;
  const live = sec.state === 'live';
  const mark = bad || failed ? 'bad' : live ? 'live' : sec.state === 'done' ? 'done' : 'off';
  const verifier = task.roles.verifier;
  const sub = bad ? badSub(task, who(verifier)?.label ?? '验收方')
    : live ? `${who(verifier)?.label ?? ''} · ${fmtDur(task.turn?.runMs)}`
    : sec.state === 'done' ? [sec.by, sec.elapsedMs != null ? `用时 ${fmtDur(sec.elapsedMs)}` : null, sec.headline ? `结论：${sec.headline}` : null, sec.reran ? (sec.reran.yes ? '重跑了用例' : '没有重跑用例') : null].filter(Boolean).join(' · ')
      : `${who(verifier)?.label ?? ''} · 执行方交回后自动开始`;
  // 0.10 (R403/R408): the report's second line, said plainly — the reason when it did not re-run.
  const reranWhy = sec.reran && !sec.reran.yes ? sec.reran.text.replace(/^否\s*[（(]?/, '').replace(/[）)]\s*$/, '').trim() : '';
  return (
    <TaskSec mark={mark} title={sec.state === 'done' ? '验收报告' : '验收'} testID={`task-report-${task.n}`} defaultOpen={live || bad || (sec.state === 'done' && Boolean(task.closedLabel))}
      sub={<SecSub provider={whoProvider(verifier)} text={sub} />}
      right={sec.doc ? <Button label="单独查看" icon="PanelRight" kind="ghost" size="sm" onPress={() => openSheet({ kind: 'relay_doc', relayId: task.id, doc: 'report' })} testID={`task-report-open-${task.n}`} /> : null}>
      {bad ? (
        <>
          <Text style={[p.small, { color: p.t.warn }]} testID={`task-note-${task.n}`}>{badNote(task, 'verify')}</Text>
          <Acts task={task} participantId={verifier} interrupt={false} />
        </>
      ) : live ? (
        <TurnProgress task={task} />
      ) : sec.state === 'done' ? (
        <>
          {sec.headline ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Icon name={sec.passed === false ? 'CircleAlert' : 'CircleCheck'} size={15} color={sec.passed === false ? p.t.warn : p.t.accent} />
              <Text style={{ fontSize: 14, fontWeight: '700', color: sec.passed === false ? p.t.warn : p.t.accent }} testID={`task-verdict-${task.n}`}>{sec.headline}</Text>
            </View>
          ) : null}
          {sec.reran ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }} testID={`task-reran-${task.n}`}>
              <Pill label={sec.reran.yes ? '重跑了用例' : '没有重跑用例'} tone={sec.reran.yes ? 'active' : 'attn'} />
              {reranWhy ? <Text style={[p.small, { color: p.t.warn, flexShrink: 1 }]}>{reranWhy}</Text> : null}
            </View>
          ) : null}
          {sec.cases.length ? (
            <View style={{ gap: 3, paddingLeft: 14 }}>
              {[...sec.cases].sort((a, b) => Number(a.passed) - Number(b.passed)).map((c, i) => (
                <Text key={i} style={[p.body, { fontSize: 13, color: c.passed ? p.t.fg2 : p.t.fg }]}>
                  {c.passed ? `${c.title} · 通过` : `${c.title} · 不符：${c.note ?? ''}`}
                </Text>
              ))}
            </View>
          ) : null}
          {sec.duringText ? <Text style={[p.small, { color: p.t.muted }]} testID={`task-verify-during-${task.n}`}>{sec.duringText}</Text> : null}
          {failed && !view.closed && task.closedNodeSeq != null ? <FailNext task={task} /> : null}
        </>
      ) : null}
    </TaskSec>
  );
}

function Acts({ task, participantId, interrupt }: { task: TaskView; participantId: string; interrupt: boolean }) {
  const { who, openAgent, run, pending } = useRoom();
  const x = who(participantId);
  return (
    <View style={{ flexDirection: 'row', gap: 2, marginLeft: -8, flexWrap: 'wrap' }}>
      <Button label="打开原生会话" icon="ExternalLink" kind="ghost" size="sm" disabled={!x?.agentId} onPress={() => openAgent(participantId)} testID={`task-open-${task.n}`} />
      {interrupt && task.canInterrupt ? <Button label="中断" icon="Square" kind="ghost" size="sm" disabled={pending !== null} onPress={() => void run('task_interrupt', { expect: { relay_id: task.id } }, '中断派活')} testID={`task-interrupt-${task.n}`} /> : null}
    </View>
  );
}

/** Failed verification (原型步 21–24): stops here, no automatic rework; the host picks the next step. */
function FailNext({ task }: { task: TaskView }) {
  const p = usePalette();
  const { composer, setComposer, openSheet } = useRoom();
  const seq = task.closedNodeSeq!;
  const quote = () => ((composer.quotes ?? []).includes(seq) ? composer.quotes! : [...(composer.quotes ?? []), seq].sort((a, b) => a - b));
  return (
    <View style={{ borderWidth: 1, borderColor: p.t.border, borderRadius: 10, backgroundColor: p.t.surface, paddingHorizontal: 12, paddingVertical: 10, gap: 8 }} testID={`task-next-${task.n}`}>
      <Text style={[p.small, { fontWeight: '700', color: p.t.fg }]}>验完就停在这里，不会自动返工。</Text>
      <Text style={p.small}>项目已经放开，房间空闲。接下来由你定：</Text>
      <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
        <Button label="让执行方改" icon="Wrench" kind="secondary" size="sm" testID={`task-redo-${task.n}`}
          onPress={() => setComposer({ impl: { ...(composer.impl ?? {}), on: true }, quotes: quote() })} />
        <Button label="先问问大家" icon="Quote" kind="ghost" size="sm" testID={`task-ask-${task.n}`}
          onPress={() => setComposer({ quotes: quote() })} />
        {task.sections.verify.doc ? <Button label="单独查看" icon="PanelRight" kind="ghost" size="sm" onPress={() => openSheet({ kind: 'relay_doc', relayId: task.id, doc: 'report' })} /> : null}
        <Button label="其他几种结局" icon="Info" kind="ghost" size="sm" onPress={() => openSheet({ kind: 'task_ends', n: task.n })} testID={`task-ends-${task.n}`} />
      </View>
      <Text style={p.faint}>不处理也可以：这一项你觉得无所谓，就接着聊别的。</Text>
    </View>
  );
}

// 原型第 23 步逐字：胶囊用 Pill，色调与卡片上同一状态的显示一致（completed 通过 active、
// 不符 attn、结论不明 active、failed attn、interrupted 与等项目空闲 neutral——同 view.ts status.tone）。
const END_ROWS: [string, PillTone, string, string][] = [
  ['已完成 · 验收通过', 'active', '做完了，验收也过了', '什么都不用做。改动的文件和验收报告留在卡片里。'],
  ['已完成 · 2 项不符', 'attn', '做完了，验收有不符', '不会自动返工。「让执行方改」会引用报告再派一次，默认沿用它上次的会话；也可以先拿报告去问参与者，或者不管。'],
  ['已完成 · 结论不明', 'active', '验收方没写清结论', '报告照样给你看，由你判断；也可以换一家再验一次。'],
  ['失败', 'attn', '执行方或验收方没交出东西', '比如回合出错、回复里没有交付说明。卡片写明卡在哪一步、原因是什么，可以原样再派一次。'],
  ['已中断', 'neutral', '你点了中断，或者单轮超时', '卡片会提醒：它的后台命令可能还在跑，确认结束了再派下一次。执行方还没开始的话，会写「执行方没有开始」。'],
  ['等项目空闲 · 占用：另一个房间', 'neutral', '另一个房间正在改同一个项目', '不算结局，是在排队。轮到了自动开始；不想等可以中断。'],
];

export function EndsSheet({ n, onClose }: { n: number; onClose: () => void }) {
  const p = usePalette();
  // R256: the sheet's own width decides — in a narrow content area the pill sits on top of its text.
  const [w, setW] = useState(0);
  const stacked = p.narrow || (w > 0 && w < 520);
  return (
    <Sheet open onClose={onClose} narrow={false} title="一次派活的几种结局" subtitle="不管哪一种，结束后项目都会放开、房间回到空闲，不会有东西拦着你。" testID={`task-ends-sheet-${n}`}
      footer={<Button label="关闭" kind="primary" onPress={onClose} testID={`task-ends-close-${n}`} />}>
      <View style={{ gap: 0 }} onLayout={e => setW(Math.round(e.nativeEvent.layout.width))}>
        {END_ROWS.map(([pill, tone, t, d], i) => (
          <View key={pill} style={{ flexDirection: stacked ? 'column' : 'row', gap: 8, paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderColor: p.t.border, alignItems: 'flex-start' }} testID={`task-ends-row-${n}-${i}`}>
            <View style={stacked ? undefined : { width: Math.min(205, Math.round(w * 0.36)) || 205, flexShrink: 0 }}>
              <Pill label={pill} tone={tone} testID={`task-ends-pill-${n}-${i}`} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={[p.small, { fontWeight: '600', color: p.t.fg }]}>{t}</Text>
              <Text style={[p.small, { color: p.t.muted }]}>{d}</Text>
            </View>
          </View>
        ))}
      </View>
    </Sheet>
  );
}

function fmtDur(ms: number | null | undefined): string {
  const s = Math.max(0, Math.round((ms ?? 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function TurnProgress({ task, fallback }: { task: TaskView; fallback?: string }) {
  const p = usePalette();
  const { who } = useRoom();
  const turn = task.turn!;
  const x = who(turn.participantId);
  const open = Boolean(x?.subscribe) && ['running', 'permission'].includes(x?.status ?? '');
  const progress = useProgress(x?.agentId ?? null, open);
  const what = TURN_LABEL[turn.kind] ?? '回合';
  const nowText = turn.phase === 'queued' ? '待送达' : turn.phase === 'unknown' ? '送达待核对' : progress.now ?? fallback ?? `正在${what}`;
  return (
    <View style={{ gap: 9 }} testID={`task-turn-${task.n}`}>
      <View style={{ gap: 6 }}>
        {progress.done.map((line, i) => (
          <View key={`${i}-${line}`} style={[p.row, { gap: 8 }]}><Icon name="Check" size={14} color={p.t.accent} /><Text style={[p.small, { flex: 1 }]} numberOfLines={1}>{line}</Text></View>
        ))}
        {turn.phase === 'waiting' && x?.permission ? (
          <View style={[p.row, { gap: 8 }]}><Icon name="Hand" size={14} color={p.t.warn} /><Text style={[p.body, { flex: 1, color: p.t.warn }]} numberOfLines={2}>等权限：{x.permission.title ?? x.permission.name}</Text></View>
        ) : (
          <View style={[p.row, { gap: 8 }]}><Dots /><Text style={[p.body, { flex: 1 }]} numberOfLines={1}>{nowText}</Text></View>
        )}
      </View>
      {turn.kind === 'execute' ? <Text style={p.faint}>这里只列它做到哪一步。每条命令、每处改动的原文在原生会话里。</Text> : null}
      <Acts task={task} participantId={turn.participantId} interrupt />
    </View>
  );
}

// ------------------------------------------------------------------ pre-0.7 relay (read only)

function LegacyCard({ relay }: { relay: RelayView }) {
  const p = usePalette();
  const { who } = useRoom();
  const [filesOpen, setFilesOpen] = useState(false);
  const [openDoc, setOpenDoc] = useState<{ title: string; doc: RelayDocView } | null>(null);
  const label = (id: string | null) => (id ? who(id)?.label ?? id : '—');
  const rowIcon = (key: string) => key.startsWith('report') ? 'ShieldCheck' : key === 'files' ? 'Folder' : 'FileText';
  return (
    <View style={{ borderWidth: 1, borderColor: p.t.borderStrong, borderRadius: 16, backgroundColor: p.t.bg, overflow: 'hidden' }} testID={`relay-${relay.n}`}>
      <View style={[p.row, { gap: 10, paddingHorizontal: 14, paddingVertical: 11, flexWrap: 'wrap' }]}>
        <View style={[p.row, { gap: 7 }]}><Icon name="History" size={16} color={p.t.muted} /><Text style={p.strong}>实施接力 {relay.n}</Text></View>
        <View style={{ height: 19, paddingHorizontal: 7, borderRadius: 6, backgroundColor: p.t.surface2, justifyContent: 'center' }} testID={`relay-legacy-${relay.n}`}>
          <Text style={{ fontSize: 11, lineHeight: 18, fontWeight: '700', color: p.t.muted }}>旧版 · 只读</Text>
        </View>
        <Text style={[p.small, { color: p.t.muted }]}>{`写单 ${label(relay.writer)} · 执行 ${label(relay.executor)} · 验收 ${label(relay.verifier)}`}</Text>
        <View style={{ flex: 1 }} />
        <Pill label={relay.pill.label} tone={relay.pill.tone} testID={`relay-pill-${relay.n}`} />
      </View>
      <View style={{ borderTopWidth: 1, borderColor: p.t.border, paddingHorizontal: 14, paddingTop: 11, paddingBottom: 12, gap: 10, backgroundColor: p.t.surface }} testID={`relay-body-${relay.n}`}>
        <View style={[p.row, { gap: 7, alignItems: 'flex-start' }]}>
          <View style={{ marginTop: 2 }}><Icon name="CircleAlert" size={14} color={p.t.faint} /></View>
          <Text style={[p.small, { flex: 1, color: p.t.muted }]}>这是 0.6 及更早版本的接力，按原记录显示，不能再操作。要继续改，直接派一次活。</Text>
        </View>
        <View>
          {relay.docRows.map((row, i) => (
            <View key={row.key} style={{ borderTopWidth: i ? 1 : 0, borderStyle: 'dashed', borderColor: p.t.border }}>
              <View style={[p.row, { gap: 9, paddingVertical: 6 }]} testID={`relay-docrow-${relay.n}-${i}`}>
                <Icon name={rowIcon(row.key)} size={15} color={p.t.muted} />
                <Text style={p.body}>{row.title}</Text>
                {row.sub ? <Text style={p.faint}>· {row.sub}</Text> : null}
                <View style={{ flex: 1 }} />
                {row.key === 'files' ? (
                  <Button label={filesOpen ? '收起' : '展开'} icon={filesOpen ? 'ChevronUp' : 'ChevronDown'} kind="ghost" size="sm" onPress={() => setFilesOpen(o => !o)} testID={`relay-files-open-${relay.n}`} />
                ) : row.doc ? (
                  <Button label="查看" icon="PanelRight" kind="ghost" size="sm" onPress={() => setOpenDoc({ title: row.title, doc: row.doc! })} testID={`relay-docrow-open-${relay.n}-${i}`} />
                ) : null}
              </View>
              {row.key === 'files' && filesOpen && relay.files ? (
                <View style={{ gap: 6, paddingLeft: 24, paddingBottom: 8 }}>
                  {relay.files.changes.slice(0, 30).map(c => (
                    <View key={c.path} style={[p.row, { gap: 8 }]}>
                      <View style={{ paddingHorizontal: 6, borderRadius: 5, backgroundColor: c.change === 'added' ? p.t.accentSoft : c.change === 'removed' ? p.t.warnSoft : p.t.surface2 }}>
                        <Text style={{ fontSize: 13, lineHeight: 20, fontWeight: '600', color: c.change === 'added' ? p.t.accent : c.change === 'removed' ? p.t.warn : p.t.muted }}>{CHANGE_LABEL[c.change]}</Text>
                      </View>
                      <Text style={[p.mono, { flex: 1 }]} numberOfLines={1} selectable>{c.path}</Text>
                    </View>
                  ))}
                  {!relay.files.changes.length && !relay.files.note ? <Text style={p.small}>没有文件变化</Text> : null}
                  {relay.files.note ? <Text style={[p.small, { color: p.t.warn }]}>{relay.files.note}</Text> : null}
                </View>
              ) : null}
            </View>
          ))}
        </View>
      </View>
      {openDoc ? (
        <Sheet open onClose={() => setOpenDoc(null)} narrow={false} title={`实施接力 ${relay.n} · ${openDoc.title}`} subtitle={openDoc.doc.rel} testID="sheet-legacy-doc"
          footer={<><Button label="复制路径" icon="Copy" onPress={() => void copyText(openDoc.doc.path)} /><Button label="关闭" kind="primary" onPress={() => setOpenDoc(null)} /></>}>
          <ScrollView style={{ maxHeight: 480 }}>
            <Markdownish text={openDoc.doc.text} />
          </ScrollView>
          {openDoc.doc.truncated ? <Text style={p.faint}>界面只显示前一部分，全文在上面的文件里</Text> : null}
        </Sheet>
      ) : null}
    </View>
  );
}

// ------------------------------------------------------------------ document viewer (both flows)

export function RelayDocSheet({ relayId, doc, onClose }: { relayId: string; doc: 'sheet' | 'delivery' | 'report'; onClose: () => void }) {
  const p = usePalette();
  const toast = useToast();
  const { view } = useRoom();
  const relay = view.relays.find(r => r.id === relayId);
  const task = view.tasks.find(r => r.id === relayId);
  const d = relay
    ? (doc === 'sheet' ? relay.sheet : doc === 'delivery' ? relay.delivery : relay.report)
    : task
      ? (doc === 'sheet' ? task.sections.spec.doc : doc === 'delivery' ? task.sections.execute.doc : task.sections.verify.doc)
      : null;
  if (!d || (!relay && !task)) return null;
  const title = relay
    ? `实施接力 ${relay.n} · ${doc === 'sheet' ? `指令单 v${relay.sheet!.version}` : doc === 'delivery' ? `交付说明 · 第 ${relay.delivery!.round} 轮` : `验收报告 · 第 ${relay.report!.round} 轮`}`
    : `派活 ${task!.n} · ${doc === 'sheet' ? '任务说明' : doc === 'delivery' ? '交付说明' : '验收报告'}`;
  return (
    <Sheet open onClose={onClose} narrow={false} title={title} subtitle={d.rel} testID="sheet-relay-doc"
      footer={<><Button label="复制路径" icon="Copy" onPress={() => void copyText(d.path).then(() => toast.show('已复制路径', { variant: 'success' })).catch(() => toast.error('复制失败'))} /><Button label="关闭" kind="primary" onPress={onClose} /></>}>
      <ScrollView style={{ maxHeight: 480 }}>
        <Markdownish text={d.text} />
      </ScrollView>
      {d.truncated ? <Text style={p.faint}>界面只显示前一部分，全文在上面的文件里</Text> : null}
    </Sheet>
  );
}
