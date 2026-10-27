// The conversation (审定稿 pages 3, 4, 6; R10, R11, R14, R37): host messages on the right with one
// meta line, replies on the left, several answers to one question side by side, a reply marked
// final as a document card, room events as centred pills, a relay as its card (pages 7–10).
import { Icon } from '@getpaseo/plugin/client/react-native';
import { useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { ParticipantView, RecipientView, ReplyView, TimelineItem } from '../shared/core/view.ts';
import { RelayCard } from './relay.tsx';
import { useRoom } from './room.tsx';
import { Button, DaySeparator, Dots, EventPill, fmtDay, fmtDuration, fmtTime, Markdownish, MenuButton, Tag, tagTone, Tile, usePalette, type MenuItem, type PressState } from './ui.tsx';

type HostItem = Extract<TimelineItem, { type: 'host' }>;

const PHASE_TEXT: Record<string, string> = {
  queued: '待送达', accepted: '正在回答', waiting: '等权限', unknown: '送达待核对', completed: '已回答', failed: '回合失败', canceled: '已取消',
  skipped: '跳过', superseded: '已换新包重发', waiting_summary: '等摘要更新后发出',
};

export function oneLine(text: string, max = 40): string {
  const flat = text.replace(/[#*`>]/g, '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export function Timeline({onLayoutItem,onAnchorLayout}:{onLayoutItem:(seq:number,y:number)=>void;onAnchorLayout?:(id:string,y:number)=>void}) {
  const p = usePalette();
  const { view } = useRoom();
  const out: ReactNode[] = [];
  let lastDay = '';
  let lastTs = view.createdAt;
  if (!view.timeline.length) {
    out.push(<EventPill key="empty" icon="MessageSquare" text={view.started ? '还没有对话' : '房间建好了，第一句话还没发出。在下面写下第一句话并选发给谁。'} testID="timeline-empty" />);
  }
  // R251 (原型 steps 4, 9, 12): where each participant other than the current target has read up to —
  // one dashed 「X 看到这里」 line each, right after the last item it knows.
  const readers = view.started && view.target.id !== 'all' && !view.closed
    ? view.participants.filter(x => !x.removed && x.id !== view.target.id) : [];
  const lines = new Map<number, ParticipantView[]>();
  const anchors = view.timeline.map(anchorSeq);
  for (const x of readers) {
    let at = -1;
    anchors.forEach((a, i) => { if (a !== null && a <= x.thread.seenThrough) at = i; });
    lines.set(at, [...(lines.get(at) ?? []), x]);
  }
  const readLines = (at: number) => (lines.get(at) ?? []).map(x => <ReadLine key={`read-${x.id}`} x={x} />);
  out.push(...readLines(-1));
  view.timeline.forEach((item, index) => {
    const ts = item.ts || lastTs;
    lastTs = ts;
    const day = fmtDay(ts);
    if (day !== lastDay) { out.push(<DaySeparator key={`day-${item.seq}`} label={day} />); lastDay = day; }
    const body = item.type === 'host' ? <HostBlock item={item} /> : item.type === 'reply' ? <AgentReply reply={item.reply} /> : item.type === 'relay' ? <RelayCard relayId={item.relayId} />
      : item.type === 'native' ? <NativeTurn item={item} />
        : <EventPill icon={item.icon} text={item.text} testID={`event-${item.seq}`} />;
    out.push(<View key={`${item.type}-${item.seq}`} onLayout={e=>{onLayoutItem(item.seq,e.nativeEvent.layout.y);onAnchorLayout?.(item.seq+':'+item.type,e.nativeEvent.layout.y);}} style={{ gap: 6 }}>{body}</View>);
    out.push(...readLines(index));
  });
  return <View style={{ gap: 20 }} testID="timeline">{out.length ? out : <Text style={p.small}>还没有对话</Text>}</View>;
}

/** The last conversation seq an item shows (a question with its side-by-side answers ends at the last answer); null for lines that are not conversation. */
function anchorSeq(item: TimelineItem): number | null {
  if (item.type === 'host') return Math.max(item.seq, ...(item.batch?.recipients ?? []).map(r => r.reply?.seq ?? 0));
  if (item.type === 'reply' || item.type === 'native') return item.seq;
  return null;
}

/** 原型 .readline: a blue dashed rule with the participant's tile and 「X 看到这里」. */
function ReadLine({ x }: { x: ParticipantView }) {
  const p = usePalette();
  const rule = { flex: 1, height: 0, borderTopWidth: 1.5, borderStyle: 'dashed' as const, borderColor: p.t.infoLine };
  return (
    <View style={[p.row, { gap: 8 }]} testID={`readline-${x.id}`} accessibilityLabel={`${x.label} 看到这里`}>
      <View style={rule} />
      <Tile provider={x.provider} size="sm" label={x.label} />
      <Text style={{ color: p.t.info, fontSize: 13, lineHeight: 18 }}>{x.label} 看到这里</Text>
      <View style={rule} />
    </View>
  );
}

/** R251 (原型 step 15): a turn the host had in a participant's own session — its words and the answer, both tagged. */
function NativeTurn({ item }: { item: Extract<TimelineItem, { type: 'native' }> }) {
  const p = usePalette();
  const { who, narrow } = useRoom();
  const x = who(item.participantId);
  return (
    <View style={{ gap: 20 }} testID={`native-${item.seq}`}>
      <View style={{ alignSelf: 'flex-end', maxWidth: narrow ? '92%' : '72%', alignItems: 'flex-end', gap: 4 }}>
        <View style={[p.row, { gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }]}>
          <Tag label={item.tag} tone="nat" />
          <Text style={p.faint}><Text style={{ color: p.t.muted, fontWeight: '600' }}>你</Text> → {x?.label ?? item.participantId} · {fmtTime(item.ts)}</Text>
        </View>
        <View style={{ backgroundColor: p.t.me, borderWidth: 1, borderColor: p.t.meLine, borderTopLeftRadius: 15, borderTopRightRadius: 15, borderBottomRightRadius: 5, borderBottomLeftRadius: 15, paddingHorizontal: 13, paddingVertical: 9 }}>
          <Markdownish text={item.hostText} />
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 11, maxWidth: narrow ? '100%' : '86%' }}>
        <Tile provider={x?.provider ?? ''} label={x?.label} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={[p.row, { alignItems: 'center', marginBottom: 2, flexWrap: 'wrap' }]}>
            <Text style={p.strong}>{x?.label ?? item.participantId}</Text>
            <Tag label={item.tag} tone="nat" />
            <Text style={p.faint}>{fmtTime(item.ts)}</Text>
          </View>
          <Markdownish text={item.replyText} />
          {item.truncated ? <Text style={[p.faint, { marginTop: 4 }]}>界面只显示前一部分，全文在原生会话和记录里</Text> : null}
        </View>
      </View>
    </View>
  );
}

function HostBlock({ item }: { item: HostItem }) {
  const recipients = item.batch?.recipients ?? [];
  const many = recipients.length > 1;
  const single = recipients.length === 1 ? recipients[0] : null;
  return (
    <>
      <HostMessage item={item} />
      {/* the fan and the pending reply sit right under the question; replies after it keep the flow gap */}
      {many && item.batch?.status !== 'withdrawn' && item.batch?.status !== 'waiting_summary' ? <FanCard item={item} /> : null}
      {many ? recipients.filter(r => r.reply?.final).map(r => <View key={r.reply!.seq} style={{ marginTop: 14 }}><AgentReply reply={r.reply!} /></View>) : null}
      {single && !single.reply && item.batch?.status !== 'withdrawn' ? <PendingReply recipient={single} /> : null}
    </>
  );
}

function carried(item: HostItem): string {
  const b = item.batch;
  if (item.kind === 'cc') return '只作背景，不用回答';
  if (!b) return '';
  if (b.status === 'withdrawn') return b.withdrawnReason === 'host' ? '已撤回，没有发出' : '没有发出';
  if (b.status === 'waiting_summary') return '等记录员更新摘要后发出';
  if (b.mode === 'none') return '不附带';
  if (b.mode === 'quote') return `附带引用 ${b.quoteSeqs.length} 条`;
  const sent = b.recipients.map(r => r.delivered).filter((d): d is NonNullable<RecipientView['delivered']> => Boolean(d));
  if (!sent.length) return '附带没见过的发言';
  const counts = [...new Set(sent.map(d => d.raw))].sort((a, c) => a - c);
  const summary = sent.some(d => d.summary !== null);
  const n = counts.length === 1 ? `${counts[0]}` : `${counts[0]}–${counts.at(-1)}`;
  if (counts.at(-1) === 0) return summary ? '附带摘要' : '';
  return `附带${summary ? '摘要和 ' : ' '}${n} 条发言`;
}

function HostMessage({ item }: { item: HostItem }) {
  const p = usePalette();
  const { view, who, entry, quotes, run, openSheet, narrow } = useRoom();
  const [hover, setHover] = useState(false);
  const label = (pid: string) => who(pid)?.label ?? pid;
  // 原型 step 2: a question to everyone reads 「你 → 全部」.
  const everyone = view.participants.filter(x => !x.removed).map(x => x.id);
  const names = item.to.length > 1 && everyone.every(id => item.to.includes(id)) ? '全部' : item.to.map(label).join('、');
  const b = item.batch;
  const carry = carried(item);
  const openable = b && b.status !== 'withdrawn' && b.status !== 'waiting_summary';
  const pin = item.pinned?.status === 'active' ? view.pins.find(x => x.id === item.pinned!.id) ?? null : null;
  const quotedSeqs = item.kind === 'implement' ? item.implement?.quoteSeqs ?? [] : b?.mode === 'quote' ? b.quoteSeqs : [];
  const quoted = quotedSeqs.map(seq => entry(seq)).filter(Boolean);
  const withdrawn = b?.status === 'withdrawn';
  const menu: MenuItem[] = [
    pin
      ? { id: `unpin-${item.seq}`, label: '撤销钉住', icon: 'PinOff', onPress: () => (pin.topic ? openSheet({ kind: 'confirm_unpin_topic', pinId: pin.id }) : void run('unpin', { pin_id: pin.id }, '撤销钉住')) }
      : { id: `pin-${item.seq}`, label: '钉住', icon: 'Pin', disabled: withdrawn, hint: withdrawn ? '撤回的提问不能钉住' : null, onPress: () => void run('pin', { seq: item.seq }, '钉住') },
    ...(!pin ? [{ id: `replace-${item.seq}`, label: '用这条替代…', icon: 'Replace', disabled: withdrawn || !view.pins.some(x => x.status === 'active'), hint: withdrawn ? '撤回的提问不能钉住' : '没有有效的约束', onPress: () => openSheet({ kind: 'replace_pin', seq: item.seq }) }] : []),
    ...(b?.status === 'waiting_summary' ? [{ id: `withdraw-${item.seq}`, label: '撤回这次提问', icon: 'Undo2', onPress: () => void run('withdraw', { batch_id: b.id }, '撤回这次提问') }] : []),
  ];
  const showActs = hover || narrow || quotes.includes(item.seq);
  return (
    <Pressable onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)} style={{ alignSelf: 'flex-end', maxWidth: narrow ? '92%' : '72%', alignItems: 'flex-end', gap: 4, cursor: 'auto' } as never} testID={`host-${item.seq}`}>
      <View style={[p.row, { gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end', minHeight: 28 }]}>
        {!view.closed ? (
          <View style={[p.row, { gap: 0, opacity: showActs ? 1 : 0 }]}>
            <QuoteAction seq={item.seq} />
            <MenuButton icon="Ellipsis" a11yLabel="消息操作" items={menu} testID={`host-more-${item.seq}`} />
          </View>
        ) : null}
        {pin ? <View style={[p.row, { gap: 3 }]}><Icon name="Pin" size={13} color={p.t.faint} /><Text style={p.faint}>约束</Text><Text style={p.faint}>·</Text></View> : null}
        {item.kind === 'implement' && item.implement ? (
          <>
            <View style={[p.row, { gap: 4, height: 18, paddingHorizontal: 7, borderRadius: 6, backgroundColor: p.t.accentSoft }]} testID={`impl-tag-${item.seq}`}>
              <Icon name="Wrench" size={11} color={p.t.accent} />
              <Text style={{ fontSize: 12, fontWeight: '700', color: p.t.accent }}>实施</Text>
            </View>
            {item.implement.relayId ? (
              <>
                <Text style={[p.faint, { color: p.t.muted, fontWeight: '600' }]} testID={`impl-head-${item.seq}`}>{item.implement.head}</Text>
                {item.implement.rest ? <Text style={p.faint}>· {item.implement.rest}</Text> : null}
              </>
            ) : (
              <Text style={[p.faint, { color: p.t.warn }]} testID={`impl-unsent-${item.seq}`}>{item.implement.meta}</Text>
            )}
          </>
        ) : (
          <>
            {item.tag ? <Tag label={item.tag} tone={tagTone(item.tag)} testID={`host-tag-${item.seq}`} /> : null}
            {/* 原型 .me .meta: 「你 → Codex」; it opens what each recipient actually received. */}
            {openable ? (
              <Pressable accessibilityRole="button" accessibilityHint="看它们实际收到了什么" onPress={() => openSheet({ kind: 'packages', batchId: b!.id })} testID={`carried-${item.seq}`}>
                {state => <Text style={[p.faint, { color: (state as PressState).hovered ? p.t.fg : p.t.faint, textDecorationLine: (state as PressState).hovered ? 'underline' : 'none', textDecorationStyle: 'dotted' } as never]}><Text style={{ color: p.t.muted, fontWeight: '600' }}>你</Text> → {names}</Text>}
              </Pressable>
            ) : <Text style={p.faint}><Text style={{ color: p.t.muted, fontWeight: '600' }}>你</Text> → {names}</Text>}
            {carry && item.kind === 'cc' ? <Text style={p.faint}>· 抄送，{carry}</Text> : null}
            {carry && (b?.status === 'withdrawn' || b?.status === 'waiting_summary') ? <Text style={[p.faint, b?.status === 'waiting_summary' ? { color: p.t.warn } : null]}>· {carry}</Text> : null}
          </>
        )}
        <Text style={p.faint}>· {fmtTime(item.ts)}</Text>
      </View>
      {/* R251: a question to another participant (问问另一家) sits on light blue. */}
      <View style={{ backgroundColor: item.consult ? p.t.infoSoft : p.t.me, borderWidth: 1, borderColor: item.consult ? p.t.infoLine : p.t.meLine, borderTopLeftRadius: 15, borderTopRightRadius: 15, borderBottomRightRadius: 5, borderBottomLeftRadius: 15, paddingHorizontal: 13, paddingVertical: 9, opacity: withdrawn ? 0.6 : 1 }} testID={`host-bubble-${item.seq}`}>
        {quoted.length ? (
          <View style={{ flexDirection: 'row', gap: 7, paddingBottom: 7, marginBottom: 7, borderBottomWidth: 1, borderStyle: 'dashed', borderColor: p.t.meLine }}>
            <Icon name="Quote" size={14} color={p.t.faint} />
            <Text style={[p.small, { flexShrink: 1 }]} numberOfLines={2}>{quoted.map(q => `${q!.kind === 'room' ? `房间 ${fmtTime(q!.ts)}` : q!.author ? `${label(q!.author)} ${fmtTime(q!.ts)} 的回答` : `你 ${fmtTime(q!.ts)} 的${q!.kind === 'cc' ? '抄送' : q!.kind === 'implement' ? '派活' : '提问'}`} · ${oneLine(q!.text, 30)}`).join('　')}</Text>
          </View>
        ) : null}
        <Markdownish text={item.text} />
        {item.truncated ? <Text style={[p.faint, { marginTop: 4 }]}>界面只显示前一部分，全文在记录里</Text> : null}
      </View>
      {item.attachNote ? (
        <View style={[p.row, { gap: 6 }]} testID={`host-attach-${item.seq}`}>
          <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: p.t.lav }} />
          <Text style={{ color: p.t.lav, fontSize: 13, lineHeight: 18 }}>{item.attachNote}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

function QuoteAction({ seq }: { seq: number }) {
  const p = usePalette();
  const { quotes, toggleQuote, view } = useRoom();
  if (view.closed) return null;
  if (quotes.includes(seq)) {
    return (
      <View style={[p.row, { gap: 2 }]}>
        <View style={[p.row, { gap: 4, paddingHorizontal: 8 }]}><Icon name="Check" size={14} color={p.t.accent} /><Text style={[p.small, { color: p.t.accent, fontWeight: '600' }]}>已引用</Text></View>
        <Button label="取消" kind="ghost" size="sm" onPress={() => toggleQuote(seq)} testID={`unquote-${seq}`} />
      </View>
    );
  }
  return <Button label="引用" icon="Quote" kind="ghost" size="sm" onPress={() => toggleQuote(seq)} testID={`quote-${seq}`} />;
}

function replyMenu(reply: ReplyView, ctx: ReturnType<typeof useRoom>): MenuItem[] {
  const x = ctx.who(reply.participantId);
  return [
    // T155/R119: 「引用到派活」replaces the old 从最终版本发起接力 — impl mode + this reply quoted.
    { id: `impl-${reply.seq}`, label: '引用到派活', icon: 'Wrench', disabled: Boolean(ctx.view.closed) || !ctx.view.taskStart.enabled, hint: ctx.view.closed ? '房间已结束' : ctx.view.taskStart.reason ?? undefined,
      onPress: () => ctx.setComposer({ impl: { ...(ctx.composer.impl ?? {}), on: true }, quotes: ctx.quotes.includes(reply.seq) ? ctx.quotes : [...ctx.quotes, reply.seq].sort((a, b) => a - b) }) },
    reply.final
      ? { id: `unfinal-${reply.seq}`, label: `取消最终版本 v${reply.final.version}`, icon: 'BadgeX', onPress: () => void ctx.run('unmark_final', { reply_seq: reply.seq }, '取消最终版本') }
      : { id: `final-${reply.seq}`, label: '标为最终版本', icon: 'BadgeCheck', disabled: Boolean(ctx.view.closed), onPress: () => void ctx.run('mark_final', { reply_seq: reply.seq }, '标为最终版本') },
    { id: `native-${reply.seq}`, label: '打开原生会话', icon: 'ExternalLink', disabled: !x?.agentId, onPress: () => ctx.openAgent(reply.participantId) },
  ];
}

function AgentReply({ reply }: { reply: ReplyView }) {
  const p = usePalette();
  const ctx = useRoom();
  const x = ctx.who(reply.participantId);
  if (reply.final) return <FinalDoc reply={reply} />;
  return (
    <View style={{ flexDirection: 'row', gap: 11, maxWidth: ctx.narrow ? '100%' : '86%' }} testID={`reply-${reply.seq}`}>
      <Tile provider={x?.provider ?? ''} label={x?.label} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={[p.row, { alignItems: 'center', marginBottom: 2, flexWrap: 'wrap' }]}>
          <Text style={p.strong}>{x?.label ?? reply.participantId}</Text>
          {reply.tag ? <Tag label={reply.tag} tone={tagTone(reply.tag)} testID={`reply-tag-${reply.seq}`} /> : null}
          <Text style={p.faint}>{reply.config ? `${reply.config.label} · ` : ''}{fmtTime(reply.ts)} · {fmtDuration(reply.runMs)}</Text>
        </View>
        <Markdownish text={reply.text} />
        {reply.truncated ? <Text style={[p.faint, { marginTop: 4 }]}>界面只显示前一部分，全文在原生会话和记录里</Text> : null}
        {reply.files.length ? <Text style={[p.faint, { marginTop: 4 }]} numberOfLines={2}>涉及文件：{reply.files.join('、')}</Text> : null}
        <View style={[p.row, { gap: 2, marginTop: 4, marginLeft: -8 }]}>
          <QuoteAction seq={reply.seq} />
          <MenuButton icon="Ellipsis" a11yLabel="回复操作" items={replyMenu(reply, ctx)} testID={`reply-more-${reply.seq}`} />
        </View>
      </View>
    </View>
  );
}

function PendingReply({ recipient }: { recipient: RecipientView }) {
  const p = usePalette();
  const ctx = useRoom();
  const x = ctx.who(recipient.participantId);
  const running = recipient.phase === 'accepted';
  return (
    <View style={{ flexDirection: 'row', gap: 11 }} testID={`pending-${recipient.participantId}`}>
      <Tile provider={x?.provider ?? ''} label={x?.label} />
      <View style={{ gap: 2 }}>
        <View style={[p.row, { alignItems: 'baseline' }]}><Text style={p.strong}>{x?.label ?? recipient.participantId}</Text></View>
        <View style={[p.row, { gap: 7 }]}>
          {running || recipient.phase === 'queued' || recipient.phase === 'waiting_summary' ? <Dots /> : null}
          <Text style={p.small}>{PHASE_TEXT[recipient.phase] ?? recipient.phase}{recipient.phase === 'waiting' && x?.permission ? `：${x.permission.title ?? x.permission.name}` : ''}</Text>
        </View>
      </View>
    </View>
  );
}

function FanCard({ item }: { item: HostItem }) {
  const p = usePalette();
  const ctx = useRoom();
  const recipients = item.batch!.recipients;
  const tabs = recipients.length > 3;
  const [active, setActive] = useState(0);
  const shown = tabs ? [recipients[Math.min(active, recipients.length - 1)]] : recipients;
  const stacked = !tabs && ctx.narrow;
  const done = recipients.filter(r => r.reply).length;
  return (
    <View style={{ borderWidth: 1, borderColor: p.t.border, borderRadius: 13, backgroundColor: p.t.bg, overflow: 'hidden' }} testID={`fan-${item.seq}`}>
      <View style={[p.row, { paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: 1, borderColor: p.t.border }]}>
        <Text style={[p.small, { flex: 1 }]}>{['', '一', '两', '三', '四', '五', '六'][recipients.length] ?? recipients.length}家各自回答，互相看不到{done < recipients.length ? ` · 已答 ${done} 家` : ''}</Text>
        <Text style={p.faint}>{fmtTime(item.ts)}</Text>
      </View>
      {tabs ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, paddingHorizontal: 10, paddingTop: 8 }} accessibilityRole="tablist">
          {recipients.map((r, i) => {
            const x = ctx.who(r.participantId);
            const on = i === active;
            return (
              <Pressable key={r.participantId} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => setActive(i)} testID={`fan-tab-${item.seq}-${r.participantId}`}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, paddingHorizontal: 8, borderRadius: 8, backgroundColor: on ? p.t.surface2 : 'transparent' }}>
                <Tile provider={x?.provider ?? ''} size="sm" label={x?.label} />
                <Text style={[p.small, { color: on ? p.t.fg : p.t.muted, fontWeight: on ? '600' : '400' }]}>{x?.label ?? r.participantId}</Text>
                {r.reply && ctx.quotes.includes(r.reply.seq) ? <Icon name="Check" size={13} color={p.t.accent} /> : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <View style={{ flexDirection: stacked ? 'column' : 'row' }}>
        {shown.map((r, i) => <FanColumn key={r.participantId} recipient={r} first={i === 0} stacked={stacked} />)}
      </View>
    </View>
  );
}

function FanColumn({ recipient: r, first, stacked }: { recipient: RecipientView; first: boolean; stacked: boolean }) {
  const p = usePalette();
  const ctx = useRoom();
  const x = ctx.who(r.participantId);
  const picked = Boolean(r.reply && ctx.quotes.includes(r.reply.seq));
  return (
    <View style={{ flex: stacked ? undefined : 1, minWidth: 0, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 8, backgroundColor: picked ? p.t.accentSoft : 'transparent', borderColor: p.t.border, ...(first ? {} : stacked ? { borderTopWidth: 1 } : { borderLeftWidth: 1 }) }} testID={`fan-col-${r.participantId}`}>
      <View style={[p.row, { marginBottom: 7 }]}>
        <Tile provider={x?.provider ?? ''} size="sm" label={x?.label} />
        <Text style={p.strong} numberOfLines={1}>{x?.label ?? r.participantId}</Text>
        {r.reply?.final ? <Text style={[p.faint, { color: p.t.accent }]}>最终版本 v{r.reply.final.version}</Text> : null}
        <View style={{ flex: 1 }} />
        <Text style={p.faint}>{r.reply ? fmtDuration(r.reply.runMs) : ''}</Text>
      </View>
      {r.reply ? <Markdownish text={r.reply.text} lines={6} /> : (
        <View style={[p.row, { gap: 7, paddingVertical: 4 }]}>
          {r.phase === 'accepted' || r.phase === 'queued' ? <Dots /> : null}
          <Text style={p.small}>{PHASE_TEXT[r.phase] ?? r.phase}{r.phase === 'waiting' && x?.permission ? `：${x.permission.title ?? x.permission.name}` : ''}</Text>
        </View>
      )}
      {r.reply ? (
        <View style={[p.row, { gap: 2, marginTop: 8, marginLeft: -8, flexWrap: 'wrap' }]}>
          {/* R251 (原型 step 3): pick one of the side-by-side answers to carry on with — it becomes the target. */}
          {!ctx.view.closed && x && !x.removed ? (
            <Button label={`接着和 ${x.label} 聊`} icon="ArrowRightLeft" kind="ghost" size="sm" disabled={ctx.view.target.id === x.id}
              onPress={() => { ctx.setComposer({ consult: undefined, fill: undefined }); void ctx.run('set_target', { target: x.id }, `和 ${x.label} 继续聊`); }} testID={`follow-${r.participantId}-${r.reply.seq}`} />
          ) : null}
          <QuoteAction seq={r.reply.seq} />
          <Button label="展开" icon="Maximize2" kind="ghost" size="sm" onPress={() => ctx.openSheet({ kind: 'reply', seq: r.reply!.seq })} testID={`expand-${r.reply.seq}`} />
        </View>
      ) : null}
    </View>
  );
}

/** The first line of a document, without Markdown marks, as its title. */
export function finalTitle(text: string): string {
  const firstLine = text.split('\n').map(l => l.replace(/^[#\s>*-]+/, '').replace(/[*`]/g, '').trim()).find(Boolean) ?? '最终版本';
  return firstLine.length > 30 ? `${firstLine.slice(0, 30)}…` : firstLine;
}

/** A reply marked final (审定稿 page 6): a versioned document card; the relay starts from here (page 7). */
function FinalDoc({ reply }: { reply: ReplyView }) {
  const p = usePalette();
  const ctx = useRoom();
  const [open, setOpen] = useState(false);
  const x = ctx.who(reply.participantId);
  const title = finalTitle(reply.text);
  const long = reply.text.length > 360 || reply.text.split('\n').length > 10;
  return (
    <View style={{ flexDirection: 'row', gap: 11 }} testID={`final-${reply.seq}`}>
      <Tile provider={x?.provider ?? ''} label={x?.label} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={[p.row, { alignItems: 'baseline', marginBottom: 4 }]}>
          <Text style={p.strong}>{x?.label ?? reply.participantId}</Text>
          <Text style={p.faint}>{reply.config ? `${reply.config.label} · ` : ''}{fmtTime(reply.ts)} · {fmtDuration(reply.runMs)}</Text>
        </View>
        <View style={{ borderWidth: 1, borderColor: p.t.border, borderRadius: 13, backgroundColor: p.t.bg, overflow: 'hidden' }}>
          <View style={[p.row, { paddingLeft: 14, paddingRight: 12, paddingVertical: 9, backgroundColor: p.t.surface, borderBottomWidth: 1, borderColor: p.t.border, flexWrap: 'wrap' }]}>
            <Icon name="FileText" size={16} color={p.t.muted} />
            <Text style={[p.strong, { flexShrink: 1 }]} numberOfLines={1}>{title}</Text>
            <View style={[p.row, { gap: 4, height: 22, paddingHorizontal: 7, borderRadius: 6, backgroundColor: p.t.fg }]}>
              <Icon name="BadgeCheck" size={13} color={p.t.bg} />
              <Text style={{ color: p.t.bg, fontSize: 13, lineHeight: 18, fontWeight: '700' }}>最终版本</Text>
            </View>
            <View style={{ height: 22, paddingHorizontal: 7, borderRadius: 6, backgroundColor: p.t.surface2, justifyContent: 'center' }}><Text style={{ color: p.t.muted, fontSize: 13, lineHeight: 18, fontWeight: '700' }}>v{reply.final!.version}</Text></View>
            <View style={{ flex: 1 }} />
            <Text style={p.faint}>你标记于 {fmtTime(reply.final!.ts)}</Text>
          </View>
          <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, maxHeight: open || !long ? undefined : 250, overflow: 'hidden' }}>
            <Markdownish text={reply.text} color={p.t.fg2} />
            {!open && long ? (
              <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 44 }}>
                {[0.15, 0.35, 0.6, 0.85].map((o, i) => <View key={i} style={{ flex: 1, backgroundColor: p.t.bg, opacity: o }} />)}
              </View>
            ) : null}
          </View>
          <View style={[p.row, { gap: 4, paddingHorizontal: 10, paddingVertical: 7, borderTopWidth: 1, borderColor: p.t.border, flexWrap: 'wrap' }]}>
            {long ? <Button label={open ? '收起' : '展开全文'} icon={open ? 'Minimize2' : 'Maximize2'} kind="ghost" size="sm" onPress={() => setOpen(!open)} testID={`final-expand-${reply.seq}`} /> : null}
            <QuoteAction seq={reply.seq} />
            <MenuButton icon="Ellipsis" a11yLabel="最终版本操作" items={replyMenu(reply, ctx)} testID={`final-more-${reply.seq}`} />
            <View style={{ flex: 1 }} />
          </View>
        </View>
      </View>
    </View>
  );
}
