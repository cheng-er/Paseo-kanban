// 资料抽屉 (审定稿 page 11, R39): management information that the conversation rarely needs —
// constraints, the summary with its history, participants (discussion, recorder, each relay), usage, files.
import { copyText, Icon, ScrollView, useToast } from '@getpaseo/plugin/client/react-native';
import { Pressable, Text, View, type ViewStyle } from 'react-native';
import type { TalkView } from '../shared/core/view.ts';
import { tileStatus, useRoom } from './room.tsx';
import { oneLine } from './timeline.tsx';
import { useBackClose } from './back.ts';
import { Button, fmtCount, fmtDay, fmtTime, Markdownish, Meter, Pill, Tile, useEscape, usePalette, wan } from './ui.tsx';

export type DrawerTab = 'pins' | 'summary' | 'brief' | 'participants' | 'usage' | 'files';

export function Drawer({ tab, setTab, onClose }: { tab: DrawerTab; setTab: (t: DrawerTab) => void; onClose: () => void }) {
  const p = usePalette();
  const { view, narrow } = useRoom();
  useEscape(true, onClose);
  // 0.9.1 (R265): Android Back closes the drawer before it leaves the room.
  useBackClose(true, onClose);
  const tabs: { id: DrawerTab; label: string; count?: number }[] = [
    { id: 'pins', label: '约束', count: view.pins.filter(x => x.status === 'active').length },
    { id: 'summary', label: '摘要' },
    { id: 'brief', label: '项目简报' },
    { id: 'participants', label: '参与者', count: view.sessionList.length },
    { id: 'usage', label: '用量' },
    { id: 'files', label: '文件', count: view.files.length },
  ];
  return (
    <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 40 }}>
      <Pressable accessibilityLabel="关闭资料" onPress={onClose} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
      <View testID="drawer" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: narrow ? '100%' : 400, maxWidth: '100%', backgroundColor: p.t.bg, borderLeftWidth: 1, borderColor: p.t.border, boxShadow: '0 24px 64px rgba(16,18,24,0.16), 0 2px 8px rgba(16,18,24,0.06)' } as ViewStyle}>
        <View style={[p.row, { height: 52, paddingLeft: 18, paddingRight: 10 }]}>
          <Text style={[p.strong, { flex: 1 }]} accessibilityRole="header">房间资料</Text>
          <Button icon="X" kind="ghost" size="sm" onPress={onClose} a11yLabel="关闭" testID="drawer-close" />
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, borderBottomWidth: 1, borderColor: p.t.border }} contentContainerStyle={{ paddingHorizontal: 18, gap: 16 }}>
          {tabs.map(x => {
            const on = x.id === tab;
            return (
              <Pressable key={x.id} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => setTab(x.id)} testID={`drawer-tab-${x.id}`}
                style={{ height: 38, justifyContent: 'center', borderBottomWidth: 2, borderColor: on ? p.t.fg : 'transparent' }}>
                <Text style={[p.small, { fontSize: 15, color: on ? p.t.fg : p.t.muted, fontWeight: on ? '600' : '400' }]}>{x.label}{x.count !== undefined ? <Text style={p.faint}> {x.count}</Text> : null}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 18, paddingVertical: 14, gap: 8 }}>
          {tab === 'pins' ? <PinsTab /> : tab === 'summary' ? <SummaryTab /> : tab === 'brief' ? <BriefTab /> : tab === 'participants' ? <ParticipantsTab /> : tab === 'usage' ? <UsageTab /> : <FilesTab />}
        </ScrollView>
      </View>
    </View>
  );
}

function Sect({ label }: { label: string }) {
  const p = usePalette();
  return <Text style={[p.faint, { fontWeight: '600', marginTop: 8 }]}>{label}</Text>;
}

function PinsTab() {
  const p = usePalette();
  const { view, run, openSheet } = useRoom();
  const active = view.pins.filter(x => x.status === 'active');
  const old = view.pins.filter(x => x.status !== 'active');
  return (
    <View style={{ gap: 8 }} testID="drawer-pins">
      <Text style={p.small}>约束只在开场信息里给每家一次；改了、撤了，才在下一条里补一句。只有你能改。合计 {view.limits.pinnedChars} / {view.limits.pinnedLimit} 字。</Text>
      {view.focus ? (
        <View style={{ padding: 10, borderRadius: 10, backgroundColor: p.t.surface2, gap: 4 }}>
          <Text style={[p.faint, { fontWeight: '600' }]}>当前焦点</Text>
          <Text style={p.body}>{view.focus}</Text>
          <View style={[p.row, { gap: 4, marginLeft: -8 }]}>
            <Button label="修改" kind="ghost" size="sm" disabled={Boolean(view.closed)} onPress={() => openSheet({ kind: 'focus' })} />
            <Button label="清除" kind="ghost" size="sm" disabled={Boolean(view.closed)} onPress={() => void run('focus', { text: '' }, '清除焦点')} />
          </View>
        </View>
      ) : null}
      {!active.length ? <Text style={p.small}>没有有效的约束。</Text> : null}
      {active.map((x, i) => (
        <View key={x.id} style={{ paddingVertical: 10, borderTopWidth: i === 0 ? 0 : 1, borderColor: p.t.border, gap: 4 }} testID={`pin-${x.id}`}>
          <View style={p.row}>
            <Icon name="Pin" size={14} color={p.t.accent} />
            <Text style={[p.faint, { flex: 1 }]}>{x.topic ? '题目' : `约束`}{x.replaces ? ' · 替代了之前的一条' : ''}</Text>
            {!view.closed ? <Button label="撤销" kind="ghost" size="sm" onPress={() => (x.topic ? openSheet({ kind: 'confirm_unpin_topic', pinId: x.id }) : void run('unpin', { pin_id: x.id }, '撤销钉住'))} testID={`unpin-${x.id}`} /> : null}
          </View>
          <Text style={p.body} numberOfLines={4}>{x.text}</Text>
        </View>
      ))}
      {old.length ? <Sect label="已撤销" /> : null}
      {old.map(x => (
        <View key={x.id} style={{ paddingVertical: 6, gap: 2 }}>
          <Text style={p.faint}>{x.replacedBy ? '已被替代' : '已撤销'}</Text>
          <Text style={[p.small, { textDecorationLine: 'line-through' }]} numberOfLines={2}>{oneLine(x.text, 80)}</Text>
        </View>
      ))}
    </View>
  );
}

function SummaryTab() {
  const p = usePalette();
  const { view, run, openSheet, pending } = useRoom();
  const s = view.summary;
  const authorLabel = (a: string) => (a === 'host' ? '你' : '记录员');
  return (
    <View style={{ gap: 10 }} testID="drawer-summary">
      <Text style={p.small}>早先的对话由记录员写成摘要，补送时代替原文。{view.recorder ? `记录员：${view.recorder.label} · ${view.recorder.modeLabel}` : ''}</Text>
      <View style={[p.row, { gap: 6, flexWrap: 'wrap' }]}>
        <Button label="现在更新" icon="RefreshCw" disabled={!s.update.enabled || Boolean(s.compacting) || Boolean(view.closed) || pending !== null} hint={s.compacting ? '记录员正在更新摘要，写完才能再更新' : s.update.reason} onPress={() => void run('summary_update', {}, '现在更新摘要')} testID="summary-update" />
        <Button label="查看 / 更正" icon="PenLine" disabled={!s.current} hint={s.current ? null : '还没有摘要'} onPress={() => openSheet({ kind: 'summary' })} testID="summary-open" />
      </View>
      {/* One status line: the recorder at work, or why an update cannot run now (E3). */}
      {s.compacting ? (
        <View style={[p.row, { gap: 7 }]} testID="summary-status"><Icon name="LoaderCircle" size={14} color={p.t.warn} /><Text style={p.small}>记录员正在更新摘要，写完才能再更新</Text></View>
      ) : !s.update.enabled && s.update.reason && !view.closed ? <Text style={p.faint} testID="summary-status">{s.update.reason}</Text> : null}
      {s.current ? (
        <View style={{ borderWidth: 1, borderColor: p.t.border, borderRadius: 11, overflow: 'hidden' }}>
          <View style={[p.row, { paddingHorizontal: 12, paddingVertical: 8, backgroundColor: p.t.surface, borderBottomWidth: 1, borderColor: p.t.border }]}>
            <Text style={[p.strong, { flex: 1 }]}>第 {s.current.revision} 版</Text>
            <Text style={p.faint}>{authorLabel(s.current.author)}{s.current.reason === 'correct' ? '更正' : '写'} · {fmtTime(s.current.ts)}</Text>
          </View>
          <View style={{ padding: 12, gap: 6 }}>
            {s.current.note ? <Text style={p.small}>更正说明：{s.current.note}</Text> : null}
            <Markdownish text={s.current.text} lines={12} />
          </View>
        </View>
      ) : s.compacting ? null : <Text style={p.small}>还没有摘要。对话超过窗口时会自动请记录员写。</Text>}
      {s.holdersOld.length ? <Text style={p.small} testID="summary-holders">持有旧版的参与者：{s.holdersOld.join('、')}。下次问到他们时会收到新版。</Text> : null}
      {s.revisions.length ? <Sect label="版本历史" /> : null}
      {s.revisions.map(r => (
        <View key={r.revision} style={[p.row, { alignItems: 'flex-start', paddingVertical: 5 }]}>
          <Text style={[p.small, { width: 48, color: p.t.fg }]}>第 {r.revision} 版</Text>
          <Text style={[p.small, { flex: 1 }]}>{authorLabel(r.author)}{r.reason === 'correct' ? `更正：${r.note}` : '扩展'}</Text>
          <Text style={p.faint}>{fmtTime(r.ts)}</Text>
        </View>
      ))}
    </View>
  );
}

/** 0.10 (R408): the room's 项目简报.md, read only — generated from the record, never edited here. */
function BriefTab() {
  const p = usePalette();
  const toast = useToast();
  const { view } = useRoom();
  const b = view.brief;
  return (
    <View style={{ gap: 10 }} testID="drawer-brief">
      <Text style={p.small}>简报只放稳定的内容：约束原文、开场问题和当前摘要，新会话的第一包按它来组织。在讨论室里改约束或更正摘要，简报会跟着更新。</Text>
      {b ? (
        <View style={{ borderWidth: 1, borderColor: p.t.border, borderRadius: 11, overflow: 'hidden' }}>
          <View style={[p.row, { paddingHorizontal: 12, paddingVertical: 8, backgroundColor: p.t.surface, borderBottomWidth: 1, borderColor: p.t.border, flexWrap: 'wrap', gap: 6 }]}>
            <Text style={[p.strong, { flex: 1 }]} testID="brief-version">第 {b.version} 版</Text>
            <Text style={p.faint} testID="brief-time">生成于 {fmtDay(b.ts)} {fmtTime(b.ts)}</Text>
          </View>
          <View style={{ padding: 12, gap: 6 }}>
            {/* r1 (U2): version, time and the note are said once, above; the file's own header lines are left out. */}
            {b.change ? <Text style={p.faint} testID="brief-change">这版改了什么：{b.change}</Text> : null}
            {b.text ? <Markdownish text={b.text} testID="brief-text" />
              : <Text style={[p.small, { color: p.t.warn }]} testID="brief-missing">简报文件不见了或被改过。记录没有受影响，下次加载这个房间时会按记录重新生成。</Text>}
          </View>
        </View>
      ) : <Text style={p.small} testID="brief-none">{view.started ? '还没有简报。' : '第一句话发出后生成第一版简报。'}</Text>}
      {b ? (
        <View style={[p.row, { gap: 10 }]}>
          <Icon name="FileText" size={16} color={p.t.muted} />
          <Text style={[p.mono, { flex: 1 }]} selectable numberOfLines={2}>{b.path}</Text>
          <Button icon="Copy" kind="ghost" size="sm" a11yLabel="复制项目简报路径" onPress={() => void copyText(b.path).then(() => toast.show('已复制路径', { variant: 'success' })).catch(() => toast.error('复制失败'))} />
        </View>
      ) : null}
    </View>
  );
}

type SessionRow = TalkView['sessionList'][number];

/** R215 (原型步 27/38): the 参与者 tab is the room's session list — one row per agent session,
 *  config, read/answer stats, a status capsule, 更改 and the native-session link. */
function SessionRowView({ row }: { row: SessionRow }) {
  const p = usePalette();
  const { view, who, openSheet, openAgent, openAgentId } = useRoom();
  const x = who(row.participantId);
  const cfg = x?.config;
  const cfgText = cfg
    ? `${cfg.modelLabel}${cfg.model === null ? '（默认）' : ''}${cfg.thinkingLabel ? ` · 思考 ${cfg.thinkingLabel}` : ''} · ${cfg.modeLabel}`
    : row.provider;
  const servedNs = row.role === '执行方' ? view.tasks.filter(t => t.roles.executor === row.participantId).map(t => t.n) : [];
  // 0.10 (R403/R404): the recorder and a dispatch's own verifier are one session per job, archived when it is done.
  const extra = row.role === '记录员'
    ? '写一次摘要开一个会话，写完归档'
    : row.role === '验收方'
      ? `派活 ${row.relay ?? '—'} 的验收会话，派活结束就归档`
      : row.role === '执行方'
        ? `${servedNs.length > 1 ? `派活 ${servedNs.join('、')} 用的是同一个会话` : `派活 ${row.relay ?? servedNs[0] ?? '—'} 的会话`} · 配置在每次派活时选`
        : `已读 ${fmtCount(row.tokens)} token · 回答 ${row.turns} 次`;
  const gone = row.archived || !row.current;
  const canChange = !view.closed && row.current && !row.removed && !row.archived && row.role !== '执行方' && row.role !== '验收方';
  // R254 (原型 step 17): a discussion participant's current session says where it stands.
  const thread = row.role === '参与者' && row.current && x && !x.removed ? x.thread : null;
  const current = Boolean(thread) && view.started && view.target.id === row.participantId;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 11, paddingVertical: 9, borderTopWidth: 1, borderColor: p.t.border }} testID={`drawer-session-${row.agentId}`}>
      <Tile provider={row.provider} size="lg" status={gone || view.closed ? null : x ? tileStatus(x) : null} label={row.label} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <View style={[p.row, { gap: 6, flexWrap: 'wrap' }]}>
          <Text style={p.strong} numberOfLines={1}>{row.label} <Text style={[p.faint, { fontWeight: '400' }]}>{row.role}{row.removed ? ' · 已移出' : ''}</Text></Text>
          {current ? <Pill label="当前" tone="active" testID={`drawer-current-${row.participantId}`} /> : null}
        </View>
        <Text style={p.small} numberOfLines={1}>{cfgText}</Text>
        {thread ? <ThreadLines thread={thread} pid={row.participantId} /> : <Text style={p.faint} numberOfLines={2}>{extra}</Text>}
      </View>
      <Pill label={row.statusLabel} tone={row.statusLabel === '运行中' || row.statusLabel === '等权限' || row.statusLabel === '待送达' ? 'active' : 'neutral'} testID={`session-pill-${row.agentId}`} />
      <View style={{ flexDirection: 'row', gap: 2 }}>
        {canChange ? <Button label="更改" icon="SlidersHorizontal" kind="ghost" size="sm" onPress={() => openSheet({ kind: 'config', participantId: row.participantId })} testID={`session-cfg-${row.agentId}`} /> : null}
        <Button icon="ExternalLink" kind="ghost" size="sm" a11yLabel={`打开 ${row.label} 的原生会话`}
          onPress={() => (row.current ? openAgent(row.participantId) : openAgentId(row.agentId))} testID={`session-open-${row.agentId}`} />
      </View>
    </View>
  );
}

/** 看到了最新 / 落后 N 轮（其中几轮在原生会话里）· 开场信息已给：守则、约束 N 条 · 上下文已用 x%（已用 / 窗口）. */
function ThreadLines({ thread: t, pid }: { thread: TalkView['participants'][number]['thread']; pid: string }) {
  const p = usePalette();
  const c = t.intro.constraints;
  const given = [t.intro.rules === 'system_prompt' ? '守则（在系统提示词里）' : t.intro.rules === 'package' ? '守则' : null, c.held ? `约束 ${c.held} 条` : null].filter(Boolean).join('、') || '房间信息';
  const intro = t.intro.due ? '开场信息：下一条消息时给' : `开场信息已给：${given}${c.pending ? '；新约束下次发时补' : ''}`;
  const ctx = t.context.max ? `上下文已用 ${Math.round(t.context.percent ?? 0)}%（${wan(t.context.used)} / ${wan(t.context.max)}）` : t.context.used ? `上下文已用约 ${wan(t.context.used)} token` : '上下文用量还不知道';
  return (
    <View style={{ gap: 1 }} testID={`drawer-thread-${pid}`}>
      <Text style={p.small} testID={`drawer-seen-${pid}`}>
        {t.lagRounds ? <Text style={{ color: p.t.warn, fontWeight: '600' }}>落后 {t.lagRounds} 轮</Text> : '看到了最新'}
        {t.lagRounds && t.nativeLagRounds ? `（有 ${t.nativeLagRounds} 轮是原生会话里的）` : ''}
      </Text>
      <Text style={p.small} testID={`drawer-intro-${pid}`}>{intro}</Text>
      <Text style={p.small} testID={`drawer-ctx-${pid}`}>{ctx}{t.context.estimated ? '（估算）' : ''}</Text>
    </View>
  );
}

function ParticipantsTab() {
  const p = usePalette();
  const { view } = useRoom();
  const n = view.sessionList.length;
  const note = view.closed
    ? view.closedSessions === 'kept'
      ? '房间结束时你选了留着，它们还在 Paseo 侧栏里。'
      : '房间结束时已经归档，不再出现在 Paseo 侧栏里；续接房间后，问到谁就把谁的会话取回来。'
    : '房间结束时默认把它们归档。';
  return (
    <View testID="drawer-participants">
      <Text style={p.small}>这个房间一共 {n} 个会话：讨论参与者每家一个；记录员每写一次摘要、验收方每次派活各开一个，用完就归档。{note}</Text>
      {view.sessionNotice ? <Text style={[p.small, { color: p.t.warn }]} testID="session-notice">{view.sessionNotice}</Text> : null}
      <View>
        {view.sessionList.map(row => <SessionRowView key={row.agentId} row={row} />)}
        {/* R254: a participant not asked yet has no session row; where it stands still shows. */}
        {view.participants.filter(x => !x.removed && !view.sessionList.some(r => r.participantId === x.id && r.current)).map(x => (
          <View key={x.id} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 11, paddingVertical: 9, borderTopWidth: 1, borderColor: p.t.border }} testID={`drawer-nosession-${x.id}`}>
            <Tile provider={x.provider} size="lg" label={x.label} />
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <View style={[p.row, { gap: 6, flexWrap: 'wrap' }]}>
                <Text style={p.strong} numberOfLines={1}>{x.label} <Text style={[p.faint, { fontWeight: '400' }]}>参与者</Text></Text>
                {view.started && view.target.id === x.id ? <Pill label="当前" tone="active" testID={`drawer-current-${x.id}`} /> : null}
              </View>
              <Text style={p.small} numberOfLines={1}>还没有会话，第一次问它时新开</Text>
              <ThreadLines thread={x.thread} pid={x.id} />
            </View>
          </View>
        ))}
      </View>
      {/* R254 (原型 step 17): the recorder has no session until a catch-up is too long to send as it is. */}
      {!view.closed && !view.sessionList.some(r => r.role === '记录员') ? (
        <Text style={[p.small, { marginTop: 6 }]} testID="drawer-recorder-idle">记录员这次还没用上：只有要补的内容特别多时，才请它把更早的部分写成摘要。</Text>
      ) : null}
      <View style={[p.row, { gap: 7, alignItems: 'flex-start', marginTop: 6 }]}>
        <View style={{ marginTop: 2 }}><Icon name="Info" size={14} color={p.t.faint} /></View>
        <Text style={[p.faint, { flex: 1 }]}>在原生会话里直接跟它说的话，回合结束后会收进讨论室，标着「在原生会话里」，也算进别家没看过的内容；插件重启过或那个会话被关掉时收不回来。</Text>
      </View>
    </View>
  );
}

function UsageTab() {
  const p = usePalette();
  const { view, openSheet } = useRoom();
  const u = view.usage;
  const bar = (label: string, value: number, max: number, text: string) => (
    <View style={[p.row, { gap: 10 }]}>
      <Text style={[p.small, { width: 44 }]}>{label}</Text>
      <Meter value={value} max={max} />
      <Text style={[p.small, { color: p.t.fg, minWidth: 96, textAlign: 'right' }]}>{text}</Text>
    </View>
  );
  return (
    <View style={{ gap: 12 }} testID="drawer-usage">
      <View style={{ padding: 12, borderRadius: 11, backgroundColor: p.t.surface2, gap: 8 }}>
        {bar('提问', u.asks.used, u.asks.limit, `${u.asks.used} / ${u.asks.limit} 次`)}
        {bar('token', u.tokens.total, u.tokens.limit, `${fmtCount(u.tokens.total)} / ${fmtCount(u.tokens.limit)}`)}
      </View>
      <Sect label="参与者上下文" />
      {view.participants.map(x => (
        <View key={x.id} style={{ gap: 5 }} testID={`context-usage-${x.id}`}>
          <View style={p.row}>
            <Text style={[p.small, { flex: 1 }]}>{x.label}</Text>
            <Text style={p.small}>{fmtCount(x.context.used)} / {x.context.max === null ? '未知' : fmtCount(x.context.max)}{x.context.estimated ? '（估算）' : ''}</Text>
          </View>
          <Meter value={x.context.used} max={x.context.max ?? x.context.threshold} />
          <Text style={p.faint}>已换新 {x.context.rotations} 次 · 阈值 {fmtCount(x.context.threshold)} token</Text>
        </View>
      ))}
      {!u.tokens.reliable ? <Text style={p.faint}>有 {u.tokens.unknownTurns} 个回合没有报 token，按字数估算。</Text> : null}
      <Sect label="实际调用" />
      <Text style={p.body}>参与者 {u.calls.participants} 次 · 记录员 {u.calls.recorder} 次 · 派活 {u.calls.relay} 次</Text>
      <Text style={p.small}>token：参与者 {fmtCount(u.tokens.participants)} · 记录员 {fmtCount(u.tokens.recorder)}</Text>
      {!view.closed ? (
        <View style={[p.row, { gap: 6, flexWrap: 'wrap' }]}>
          <Button label="提高提问上限" onPress={() => openSheet({ kind: 'raise', guard: 'ask_limit' })} testID="raise-ask" />
          <Button label="提高 token 预算" onPress={() => openSheet({ kind: 'raise', guard: 'token_budget' })} testID="raise-token" />
          <Button label="提高换新阈值" onPress={() => openSheet({ kind: 'raise', guard: 'context_swap_tokens' })} testID="raise-context-swap" />
        </View>
      ) : null}
    </View>
  );
}

function FilesTab() {
  const p = usePalette();
  const toast = useToast();
  const { view } = useRoom();
  return (
    <View testID="drawer-files">
      <Text style={p.small}>{view.tasks.length || view.relays.length ? '任务说明、交付说明和验收报告都在记录目录里，按派活列出。' : '派活后，任务说明、交付说明和验收报告也会列在这里。'}</Text>
      {view.files.map((f, i) => (
        <View key={f.path} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, borderTopWidth: i === 0 ? 0 : 1, borderColor: p.t.border }}>
          <Icon name={f.label === '记录目录' ? 'Folder' : 'FileText'} size={16} color={p.t.muted} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={p.body}>{f.label}</Text>
            <Text style={p.mono} selectable numberOfLines={2}>{f.path}</Text>
          </View>
          <Button icon="Copy" kind="ghost" size="sm" a11yLabel={`复制 ${f.label} 路径`} onPress={() => void copyText(f.path).then(() => toast.show('已复制路径', { variant: 'success' })).catch(() => toast.error('复制失败'))} />
        </View>
      ))}
    </View>
  );
}
