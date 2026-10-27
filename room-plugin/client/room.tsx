import {RequestStatus} from './request-status.tsx';
import {useScrollAnchor} from './cached-ui.ts';
import {BusinessGate} from './ui.tsx';
// Room page (审定稿 pages 3–12; R37–R42). One continuous conversation: host messages
// on the right, replies on the left, several answers to one question side by side, room events
// as centred pills. Things that need the host sit above the composer, one at a time; a relay waiting
// for the host replaces the composer with its decision area. Old records
// open read only (R43).
import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import { ScrollView, useToast } from '@getpaseo/plugin/client/react-native';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, Text, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView as NativeScrollView } from 'react-native';
import type { ParticipantView, TalkView } from '../shared/core/view.ts';
import type { ComposerDraft, FormDraft } from '../shared/core/drafts.ts';
import { useArchiveRoom, useExport, useReopenRoom, useRoomActions, useRoomView, type RoomView } from './api.ts';
import { Composer, BannerBar, NoticeBanner } from './composer.tsx';
import { DraftConflictBanner } from './ui.tsx';
import { useRoomDraft } from './drafts.ts';
import { Drawer, type DrawerTab } from './drawer.tsx';
import { LegacyRoom } from './legacy.tsx';
import { ControllerRoom } from './controller-room.tsx';
import { RoomSheets, type SheetState } from './sheets.tsx';
import { Timeline } from './timeline.tsx';
import { Button, fmtCount, MenuButton, MenuList, Pill, Tile, usePalette, usePopover, VSep, type MenuItem, type TileStatus } from './ui.tsx';

type Nav = PluginSurfaceProps['navigation'];

export interface EntryRef { seq: number; author: string | null; text: string; ts: string; kind: 'reply' | 'task' | 'cc' | 'implement' | 'room' }

export interface RoomCtxValue {
  view: TalkView;
  narrow: boolean;
  run: (action: string, payload?: Record<string, unknown>, label?: string) => Promise<boolean>;
  pending: string | null;
  openAgent: (pid: string) => void;
  /** Open a specific agent session by id — for session-list rows that are not the participant's current session. */
  openAgentId: (agentId: string) => void;
  who: (pid: string | null) => ParticipantView | null;
  entry: (seq: number) => EntryRef | null;
  quotes: number[];
  toggleQuote: (seq: number) => void;
  clearQuotes: () => void;
  openSheet: (sheet: SheetState) => void;
  openDrawer: (tab: DrawerTab) => void;
  composer: ComposerDraft;
  setComposer: (partial: Partial<ComposerDraft>) => void;
  form: (name: string) => FormDraft;
  setForm: (name: string, value: FormDraft | null) => void;
  reopen: (note: string) => Promise<boolean>;
}

const RoomCtx = createContext<RoomCtxValue | null>(null);

/** 0.9.1 (R264): the plugin SDK has no safe-area insets, so a phone keeps a fixed gap above the gesture bar. */
export const SAFE_BOTTOM = 12;
export const useRoom = () => useContext(RoomCtx)!;

export function tileStatus(x: ParticipantView): TileStatus {
  if (['running', 'permission', 'queued', 'unknown_delivery'].includes(x.status)) return 'busy';
  if (['closed', 'closed_rebuild', 'removed', 'failed'].includes(x.status)) return 'off';
  return x.agentId ? 'idle' : null;
}

export function RoomScreen({ hostId, roomId, onBack, navigation, compact, pollMs, onMissing, onReturn }: { hostId: string; roomId: string; onBack: () => void; navigation: Nav; compact: boolean; pollMs: number; onMissing?: () => void; onReturn?: () => void }) {
  const p = usePalette();
  const [width, setWidth] = useState(0);
  const frame = useRef<View>(null);
  const [frameBottom, setFrameBottom] = useState(0);
  const [keyboardTop, setKeyboardTop] = useState<number | null>(null);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    setKeyboardTop(Keyboard.metrics()?.screenY ?? null);
    const show = Keyboard.addListener('keyboardDidShow', e => setKeyboardTop(e.endCoordinates.screenY));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardTop(null));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const keyboardPadding = keyboardTop === null ? 0 : Math.max(0, frameBottom - keyboardTop);
  const narrow = compact || (width > 0 && width < 720);
  const data = useRoomView(roomId, pollMs);
  const view = (data.data?.view ?? null) as RoomView | null;
  const verified=data.isVerified;
  const onLayout = (e: LayoutChangeEvent) => {
    setWidth(Math.round(e.nativeEvent.layout.width));
    // Measure the actual surface bottom, including the host header's offset.
    // measureInWindow subtracts Android's status-bar inset; pageY retains the
    // edge-to-edge root coordinates used by the keyboard's screenY.
    if (Platform.OS === 'android') frame.current?.measure((_x, _y, _w, h, _pageX, pageY) => setFrameBottom(pageY + h));
  };
  useEffect(() => { if (data.data?.error === '房间不存在') onMissing?.(); }, [data.data?.error, onMissing]);
  if (!view) {
    return (
      <View ref={frame} collapsable={false} style={{ flex: 1, backgroundColor: p.t.bg, padding: 24, gap: 12 }} onLayout={onLayout}>
        <Button business={false} label="返回房间列表" kind="ghost" icon="ArrowLeft" onPress={onBack} testID="room-back" style={{ alignSelf: 'flex-start' }} />
        <Button business={false} label="重试" onPress={()=>void data.refetch()}/>
        <Text style={p.small}>{data.isLoading ? '正在读取房间…' : data.data?.error ?? (data.error ? `读不到房间：${(data.error as Error).message}` : '房间不存在')}</Text>
      </View>
    );
  }
  return (
    <View ref={frame} collapsable={false} style={{ flex: 1, backgroundColor: p.t.bg }} onLayout={onLayout} testID="room-screen">
      <View style={{ flex: 1, paddingBottom: keyboardPadding }}>
        {view.kind === 'controller' ? <ControllerRoom hostId={hostId} view={view} onBack={onBack} onReturn={onReturn} narrow={narrow} navigation={navigation} /> : view.kind === 'legacy'
          ? <LegacyRoom verified={verified} view={view} onBack={onBack} narrow={narrow} worker={data.data?.worker ?? null} />
          : <TalkRoom verified={verified} view={view} onBack={onBack} narrow={narrow} navigation={navigation} worker={data.data?.worker ?? null} keyboard={keyboardPadding > 0} />}
      </View>
    </View>
  );
}

function TalkRoom({ verified,view, onBack, narrow, navigation, worker, keyboard = false }: { verified:()=>boolean;view: TalkView; onBack: () => void; narrow: boolean; navigation: Nav; worker: string | null; keyboard?: boolean }) {
  const p = usePalette();
  const toast = useToast();
  const actions = useRoomActions(view.roomId);
  const exportRoom = useExport();
  const archiveRoom = useArchiveRoom();
  const reopenRoom = useReopenRoom();
  const draft = useRoomDraft(view.roomId);
  const quotes = draft.composer.quotes ?? [];
  const sheet = (draft.ui.sheet ?? null) as SheetState | null;
  const drawer = (draft.ui.drawer ?? null) as DrawerTab | null;
  const anchor=useScrollAnchor(view.roomId,'talk','conversation',true),scroll=anchor.ref;
  const positions = useRef(new Map<number, number>());
  const stick = useRef(true);

  const all = [...view.participants, ...(view.recorder ? [view.recorder] : []), ...view.executors];
  const who = (pid: string | null) => all.find(x => x.id === pid) ?? null;
  const entries = useMemo(() => {
    const map = new Map<number, EntryRef>();
    for (const item of view.timeline) {
      if (item.type === 'host') {
        map.set(item.seq, { seq: item.seq, author: null, text: item.text, ts: item.ts, kind: item.kind });
        for (const r of item.batch?.recipients ?? []) if (r.reply) map.set(r.reply.seq, { seq: r.reply.seq, author: r.reply.participantId, text: r.reply.text, ts: r.reply.ts, kind: 'reply' });
      } else if (item.type === 'reply') map.set(item.seq, { seq: item.seq, author: item.reply.participantId, text: item.reply.text, ts: item.ts, kind: 'reply' });
    }
    // Relay milestones are quotable entries too (kind 'room'); the timeline only carries the
    // relay card, so the closed node's seq+text come from the task view (R214 quotes it).
    for (const t of view.tasks ?? []) {
      if (t.closedNodeSeq != null && t.closedNodeText != null) map.set(t.closedNodeSeq, { seq: t.closedNodeSeq, author: 'room', text: t.closedNodeText, ts: t.closedAt ?? t.ts, kind: 'room' });
    }
    return map;
  }, [view.timeline, view.tasks]);

  const run = async (action: string, payload: Record<string, unknown> = {}, label = action) => {
    if(!verified())return false;
    const outcome = await actions.run(action, payload, view.controlSeq, label, draft.draftVersion());
    if (outcome.ok === false) { toast.error(outcome.error); return false; }
    if (outcome.ok === true) { draft.afterAction(action, payload); return true; }
    // A timeout means the result is unknown, not successful. Keep every draft until the room
    // view proves the action landed; the host can then decide what to do with the saved text.
    return false;
  };
  const openAgent = (pid: string) => {
    const x = who(pid);
    if (!x?.agentId || !navigation) return;
    if (['closed', 'closed_rebuild'].includes(x.status)) { draft.setUi({ sheet: { kind: 'open_closed', participantId: pid } }); return; }
    navigation.openAgent({ agentId: x.agentId });
  };
  const setQuotes = (next: number[] | ((prev: number[]) => number[])) => {
    const resolved = typeof next === 'function' ? next(quotes) : next;
    draft.setComposer({ quotes: resolved });
  };
  const setSheet = (s: SheetState | null) => draft.setUi({ sheet: s });
  const setDrawer = (tab: DrawerTab | null) => draft.setUi({ drawer: tab });
  const ctx: RoomCtxValue = {
    view, narrow, run, pending: actions.pending, openAgent, openAgentId: agentId => navigation?.openAgent({ agentId }), who, entry: seq => entries.get(seq) ?? null,
    quotes, toggleQuote: seq => setQuotes(prev => prev.includes(seq) ? prev.filter(x => x !== seq) : [...prev, seq].sort((a, b) => a - b)), clearQuotes: () => setQuotes([]),
    openSheet: s => draft.setUi({ sheet: s }), openDrawer: tab => draft.setUi({ drawer: tab }),
    composer: draft.composer, setComposer: draft.setComposer,
    form: name => draft.draft.forms?.[name] ?? {}, setForm: draft.setForm,
    reopen: async note => {
      if(!verified()||actions.retained)return false;
      const outcome = await reopenRoom(view.roomId, note);
      if (!outcome.ok) { toast.error(outcome.error ?? '续接失败'); return false; }
      return true;
    },
  };
  useEffect(() => {
    const current = draft.composer.quotes ?? [];
    const next = current.filter(seq => entries.has(seq));
    if (next.length !== current.length) draft.setComposer({ quotes: next });
  }, [entries]);

  const jump = (seq: number) => {
    const ids = [...positions.current.keys()].filter(k => k <= seq).sort((a, b) => b - a);
    const y = positions.current.get(ids[0] ?? seq);
    if (y !== undefined) { stick.current = false; scroll.current?.scrollTo({ y: Math.max(0, y - 12), animated: true }); }
  };
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    stick.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 80;
  };

  const menu: MenuItem[] = view.closed ? [
    { id: 'reopen', label: '继续讨论…', icon: 'RotateCcw', onPress: () => setSheet({ kind: 'reopen' }) },
    { id: 'export', label: '重新生成 room.md', icon: 'FileText', onPress: () => void doExport() },
    { id: 'archive', label: view.archivedAt ? '取消归档' : '归档', icon: 'Archive', onPress: () => void doArchive(!view.archivedAt) },
  ] : [
    { id: 'focus', label: view.focus ? '修改当前焦点' : '设置当前焦点', icon: 'Crosshair', onPress: () => setSheet({ kind: 'focus' }) },
    ...(view.focus ? [{ id: 'focus-clear', label: '清除当前焦点', icon: 'CircleOff', onPress: () => void run('focus', { text: '' }, '清除焦点') }] : []),
    { id: 'finish', label: '结束房间…', icon: 'CircleCheck', disabled: !view.actions.find(a => a.id === 'finish')?.enabled, hint: view.actions.find(a => a.id === 'finish')?.reason, onPress: () => setSheet({ kind: 'finish' }) },
    { id: 'abandon', label: '放弃房间…', icon: 'CircleX', danger: true, onPress: () => setSheet({ kind: 'abandon' }) },
    { id: 'export', label: '重新生成 room.md', icon: 'FileText', onPress: () => void doExport() },
    { id: 'archive', label: view.archivedAt ? '取消归档' : '归档', icon: 'Archive', onPress: () => void doArchive(!view.archivedAt) },
  ];
  async function doExport() {
    if(!verified()||actions.retained)return;const r = await exportRoom(view.roomId);
    if (r.ok) toast.show('已重新生成 room.md', { variant: 'success' }); else toast.error(r.error ?? '生成失败');
  }
  async function doArchive(archived: boolean) {
    if(!verified()||actions.retained)return;const r = await archiveRoom(view.roomId, archived);
    if (r.ok) toast.show(archived ? '已归档；记录没有删' : '已取消归档', { variant: 'success' }); else toast.error(r.error ?? '归档失败');
  }

  const banner = view.banners[0] ?? null;
  const notices = [
    worker && worker !== 'connected' ? '与守护进程断开，重连中。房间状态不变。' : null,
    actions.unconfirmed ? `「${actions.unconfirmed}」30 秒没有返回，正在核对，不要重复点。` : null,
    view.archivedAt ? '这个房间已归档，记录没有删。' : null,
  ].filter((x): x is string => Boolean(x));

  return (
    <RoomCtx.Provider value={ctx}><BusinessGate disabled={!verified()||!!actions.unconfirmed}>
      <View style={{ flex: 1 }}>
        <RequestStatus actions={{unconfirmed:actions.retained,pending:!!actions.pending,recover:actions.recover}} canRetry={()=>verified()&&(!view.closed||actions.retained?.action==='reopen')}/><Header view={view} narrow={narrow} onBack={onBack} menu={menu} onToc={jump} onDrawer={() => setDrawer('pins')} />
        {view.focus ? (
          <View style={{ paddingHorizontal: narrow ? 16 : 20, paddingVertical: 6, borderBottomWidth: 1, borderColor: p.t.border, backgroundColor: p.t.surface }} testID="focus-line">
            <Text style={p.small} numberOfLines={1}>当前焦点：{view.focus}</Text>
          </View>
        ) : null}
        <ScrollView ref={scroll} {...anchor.props} style={{ flex: 1 }} onScroll={e=>{onScroll(e);anchor.props.onScroll(e);}} testID="room-flow"
          contentContainerStyle={{ paddingHorizontal: narrow ? 14 : 24, paddingTop: 20, paddingBottom: 28 }}>
          <View style={{ maxWidth: 930, width: '100%', alignSelf: 'center', gap: 20 }}>
            <Timeline onLayoutItem={(seq,y)=>positions.current.set(seq,y)} onAnchorLayout={anchor.onItemLayout}/>
          </View>
        </ScrollView>
        {/* 0.9.1 (R261): a phone keeps the input area tight — and tighter still while the keyboard is up.
            R264: without the keyboard it keeps SAFE_BOTTOM clear of the gesture bar (the host gives no insets). */}
        <View style={{ flexShrink: 0, borderTopWidth: 1, borderColor: p.t.border, paddingHorizontal: narrow ? 12 : 20, paddingTop: narrow ? 8 : 10, paddingBottom: narrow ? (keyboard ? 6 : 14 + SAFE_BOTTOM) : 14, backgroundColor: p.t.bg }}>
          <View style={{ maxWidth: 930, width: '100%', alignSelf: 'center', gap: 7 }}>
            {notices.map(text => <NoticeBanner key={text} text={text} />)}
            {draft.conflict ? <DraftConflictBanner onOverwrite={() => void draft.resolve('overwrite')} onDiscard={() => void draft.resolve('discard')} /> : null}
            {view.closed ? (
              <>
                {banner ? <BannerBar banner={banner} count={view.banners.length} /> : null}
                <View style={{ paddingVertical: 8 }} testID="closed-line">
                  <Text style={p.small}>{
                    view.closed === 'abandoned' ? '房间已放弃，只能查看记录。'
                      : view.conclusionExport?.ok ? `房间已结束。结论已导出到 ${view.conclusionExport.path}`
                        : '房间已结束，结论写在记录目录的 结论.md。'
                  }</Text>
                  <Button label="继续讨论…" kind="primary" size="sm" icon="RotateCcw" onPress={() => setSheet({ kind: 'reopen' })} testID="room-reopen" style={{ alignSelf: 'flex-start', marginTop: 8 }} />
                </View>
              </>
            ) : (
              <Composer banner={banner} bannerCount={view.banners.length} />
            )}
          </View>
        </View>
        {drawer ? <Drawer tab={drawer} setTab={tab => setDrawer(tab)} onClose={() => setDrawer(null)} /> : null}
        <RoomSheets sheet={sheet} onClose={() => setSheet(null)} navigation={navigation} />
      </View>
    </BusinessGate></RoomCtx.Provider>
  );
}

function Header({ view, narrow, onBack, menu, onToc, onDrawer }: { view: TalkView; narrow: boolean; onBack: () => void; menu: MenuItem[]; onToc: (seq: number) => void; onDrawer: () => void }) {
  const p = usePalette();
  const toc: MenuItem[] = view.toc.length
    ? view.toc.map(x => ({ id: `toc-${x.seq}-${x.kind}`, label: x.label, icon: x.kind === 'fan' ? 'Columns3' : x.kind === 'final' ? 'BadgeCheck' : x.kind === 'relay' ? 'Workflow' : 'NotebookPen', onPress: () => onToc(x.seq) }))
    : [{ id: 'toc-empty', label: '还没有关键时刻', disabled: true, hint: '几家同时回答、最终版本、接力和摘要会列在这里', onPress: () => {} }];
  const openTask = view.tasks.find(t => !t.closedLabel);
  const openRelay = view.relays.find(r => !r.closed);
  // 0.10 (R408): a dispatch's own verifier session shows beside its executor once it exists.
  const freshVerifier = (id: string) => Boolean(openTask && openTask.roles.verifierSession === 'fresh' && id === openTask.roles.verifier);
  const execs = view.executors.filter(x => (openTask && x.id === openTask.roles.executor) || (freshVerifier(x.id) && x.agentId) || (openRelay && x.id === openRelay.executor));
  const chips = view.participants.filter(x => !x.removed).map(x => <WhoChip key={x.id} x={x} testID={`who-${x.id}`} />);
  const execTiles = execs.map(x => (
    <View key={x.id} style={{ opacity: 0.9, justifyContent: 'center' }}>
      <Tile provider={x.provider} status={tileStatus(x)} dashed label={`${x.label} · ${openTask && (x.id === openTask.roles.executor || freshVerifier(x.id)) ? `派活 ${openTask.n}` : `接力 ${openRelay!.n}`} ${freshVerifier(x.id) ? '验收' : '执行'}`} testID={`who-${x.id}`} />
    </View>
  ));
  // R250: the cells sit in the title row when it has room (原型 .rh), otherwise on a row of their own
  // under it — never squeezing the room name away (a phone always takes the second row, §9.6).
  const [width, setWidth] = useState(0);
  const row2 = narrow || (width > 0 && width < 560 + (chips.length + execTiles.length) * 250);
  return (
    <View style={{ flexShrink: 0, borderBottomWidth: 1, borderColor: p.t.border }} testID="room-header" onLayout={e => setWidth(Math.round(e.nativeEvent.layout.width))}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingLeft: narrow ? 8 : 12, paddingRight: narrow ? 8 : 14, paddingVertical: narrow ? 6 : 0 }}>
      <Button business={false} icon="ArrowLeft" kind="ghost" size="sm" onPress={onBack} a11yLabel="返回房间列表" testID="room-back" />
      <View style={{ flexShrink: 1, flexDirection: narrow ? 'column' : 'row', alignItems: narrow ? 'flex-start' : 'center', gap: narrow ? 0 : 10, minWidth: 0 }}>
        <Text style={[p.strong, { fontSize: 15 }]} numberOfLines={1} accessibilityRole="header">{view.shortName}</Text>
        {!narrow ? <Text style={p.faint} numberOfLines={1}>{view.projectName}</Text> : <Pill label={view.status.label} tone={view.status.tone} testID="room-status" />}
      </View>
      {!narrow ? <Pill label={view.status.label} tone={view.status.tone} testID="room-status" /> : null}
      <View style={{ flex: 1 }} />
      {!row2 ? <View style={[p.row, { gap: 6 }]} testID="room-header-who">{chips}{execTiles}</View> : null}
      {!row2 ? <VSep /> : null}
      <MenuButton label={narrow ? undefined : '目录'} icon="List" a11yLabel="目录" width={300} testID="room-toc" render={close => <MenuList items={toc} close={close} />} />
      <Button label={narrow ? undefined : '资料'} icon="PanelRight" kind="ghost" size="sm" onPress={onDrawer} a11yLabel="资料" testID="room-drawer" />
      <MenuButton icon="Ellipsis" a11yLabel="更多" items={menu} testID="room-more" />
    </View>
    {row2 ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: narrow ? 8 : 12, paddingBottom: 7 }} testID="room-header-who">{chips}{execTiles}</View> : null}
    </View>
  );
}

/** R250 (原型 steps 3, 12, 13): one cell per participant — tile with status dot, name, 「模型 · 思考」,
 *  and 「当前」 for the target or 「落后 N 轮」 for one behind; it opens 和它继续聊 / 只问它一句 / 更改配置 /
 *  打开原生会话 (and 0.8's 移出房间 below them). */
function WhoChip({ x, testID }: { x: ParticipantView; testID?: string }) {
  const p = usePalette();
  const { view, openSheet, openAgent, run, narrow, composer, setComposer } = useRoom();
  const popover = usePopover();
  const anchor = useRef<View>(null);
  const c = x.config;
  // The chip resolves 跟随默认 against the live list; without the list the raw expectation shows.
  const modelTxt = c.model ? c.modelLabel : (c.defaults?.modelLabel ?? c.modelLabel);
  const thinkTxt = c.thinking ? c.thinkingLabel : c.defaults?.thinkingLabel;
  const cfgTxt = `${modelTxt}${c.model ? '' : '（默认）'}${thinkTxt ? ` · 思考 ${thinkTxt}` : ''} · ${c.modeLabel}`;
  const current = view.started && view.target.id === x.id;
  const lag = !current && !view.closed ? x.thread.lagRounds : 0;
  const notYet = !view.started ? '第一句话发出后才能选' : null;
  const items: MenuItem[] = [
    { id: 'main', label: `和 ${x.label} 继续聊`, icon: 'ArrowRightLeft', sub: current ? '已经是当前对象' : '设为当前', disabled: current || Boolean(view.closed) || Boolean(notYet), hint: notYet,
      onPress: () => { setComposer({ consult: undefined, fill: undefined }); void run('set_target', { target: x.id }, `和 ${x.label} 继续聊`); } },
    { id: 'ask', label: '只问它一句', icon: 'MessageCircleQuestion', sub: current ? '它就是当前对象' : '只这一条，下一条回到当前对象', disabled: current || Boolean(view.closed) || Boolean(notYet), hint: notYet,
      onPress: () => setComposer({ consult: x.id, fill: undefined, ...(composer.impl?.on ? { impl: { ...composer.impl, on: false } } : {}) }) },
    { id: 'cfg', label: '更改配置', icon: 'SlidersHorizontal', sub: '模型 · 思考 · 权限', disabled: !c.change.ok, hint: c.change.reason, onPress: () => openSheet({ kind: 'config', participantId: x.id }) },
    { id: 'open', label: '打开原生会话', icon: 'ExternalLink', sub: '在那边说的话会收回房间', disabled: !x.agentId, onPress: () => openAgent(x.id) },
    // 0.10 (R407/R408): the only way to give the opening again besides a new session — nothing does it by itself.
    { id: 'regive', label: '重给开场信息', icon: 'RotateCcw', sub: '下一条消息重新附上房间信息和约束', disabled: Boolean(view.closed) || x.removed || x.thread.intro.due,
      hint: view.closed ? '房间已结束' : x.thread.intro.due ? '下一条消息本来就会带上开场信息' : null,
      onPress: () => void run('regive_intro', { participant_id: x.id }, `重给 ${x.label} 开场信息`) },
    { id: 'rm', label: '移出房间', icon: 'X', danger: true, sub: '它的会话会归档', disabled: x.removed || Boolean(view.closed), onPress: () => void run('remove_participant', { participant_id: x.id }, `移出 ${x.label}`) },
  ];
  const summary = [cfgTxt, x.statusLabel, lag ? `落后 ${lag} 轮` : current ? '当前对象' : null].filter(Boolean).join(' · ');
  return (
    <View ref={anchor} collapsable={false}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${x.label}${current ? '，当前对象' : lag ? `，落后 ${lag} 轮` : ''}`} testID={testID}
        onPress={() => popover.open(anchor.current, narrow ? 'left' : 'right', 300, close => (
          <View testID={`who-menu-${x.id}`}>
            <View style={{ paddingHorizontal: 10, paddingVertical: 8, gap: 2, borderBottomWidth: 1, borderColor: p.t.border }}>
              <Text style={p.strong}>{x.label}{x.alias ? <Text style={p.small}> · 参与者{x.alias}</Text> : null}</Text>
              <Text style={p.small}>{summary}{c.unchecked ? '（配置没有核对过）' : ''}</Text>
              {c.pendingNote ? <Text style={[p.small, { color: p.t.warn }]}>{c.pendingNote}</Text> : null}
            </View>
            <MenuList items={items.slice(0, 5)} close={close} />
            <View style={{ height: 1, backgroundColor: p.t.border, marginVertical: 3 }} />
            <MenuList items={items.slice(5)} close={close} />
          </View>
        ))}
        style={state => ({
          flexDirection: 'row', alignItems: 'center', gap: 7, height: 32, paddingLeft: 4, paddingRight: 8, borderRadius: 9, borderWidth: 1,
          borderColor: current ? p.t.accentLine : (state as { hovered?: boolean }).hovered ? p.t.border : 'transparent',
          backgroundColor: current ? p.t.accentSoft : (state as { hovered?: boolean }).hovered ? p.t.surface : 'transparent',
        })}>
        <Tile provider={x.provider} status={view.closed ? null : tileStatus(x)} size="sm" label={x.label} />
        <Text style={[p.small, { color: p.t.fg }]} numberOfLines={1}>{x.label}</Text>
        {!narrow ? <Text style={[p.small, { fontSize: 12 }]} numberOfLines={1}>{modelTxt}{thinkTxt ? ` · ${thinkTxt}` : ''}</Text> : null}
        {current ? (
          <View style={{ paddingHorizontal: 6, borderRadius: 5, backgroundColor: p.t.accent }} testID={`who-now-${x.id}`}><Text style={{ color: p.t.accentFg, fontSize: 12, lineHeight: 17, fontWeight: '700' }}>当前</Text></View>
        ) : lag ? (
          <View style={{ paddingHorizontal: 6, borderRadius: 5, backgroundColor: p.t.warnSoft }} testID={`who-lag-${x.id}`}><Text style={{ color: p.t.warn, fontSize: 12, lineHeight: 17, fontWeight: '700' }} numberOfLines={1}>落后 {lag} 轮</Text></View>
        ) : null}
      </Pressable>
    </View>
  );
}
