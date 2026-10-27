// The composer card (讨论室0.9原型 steps 2, 4–10, 13, 14; R252). 发给 is the room's current target
// (a pick sets it for everyone); 「问问 X」 sends this one message to X and the next goes back; one grey
// line says who gets it. Above the input: the 补齐条 when a recipient is behind (补齐背景 / 只问这一句),
// or the 附带条 when the target is behind only on a consult's Q&A (× keeps it away for good). A
// message always carries the recipients this card shows (§10.5.1). R119: a 提问|实施 segment turns
// it into the 派活 composer — executor / verifier / optional writer picks, the task text and the 派活
// button, unchanged from 0.8. Anything that needs the host shows as one banner above it — amber when
// it blocks or asks, grey when it only informs; a swap under way shows its progress the same way.
import { Icon, TextInput } from '@getpaseo/plugin/client/react-native';
import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { participantPickLabel, type BannerView, type ParticipantView, type SendBarView, type TalkView } from '../shared/core/view.ts';
import type { ImplDraft } from '../shared/core/drafts.ts';
import { pickDefaultVerifier } from '../shared/core/relay.ts';
import { useCatalog, useModels, usePreview, type AskPreviewInput } from './api.ts';
import { cfgLine, reuseFor, SessionConfigSheet, type CfgPick } from './cfg-sheet.tsx';
import { useRoom } from './room.tsx';
import { oneLine } from './timeline.tsx';
import { approxChars, Button, Dots, MenuList, Seg, Switch, Tile, usePalette, usePopover, type MenuItem, type PressState } from './ui.tsx';

/** `@Codex` or `@乙` in the text become `@{p2}`, so packages carry the alias and the record the id (§3.11). */
export function encodeMentions(text: string, participants: ParticipantView[]): { text: string; mentions: string[] } {
  const mentions = new Set<string>();
  const names = participants.flatMap(x => [
    { name: x.label, id: x.id },
    ...(x.alias ? [{ name: `参与者${x.alias}`, id: x.id }, { name: x.alias, id: x.id }] : []),
  ]).sort((a, b) => b.name.length - a.name.length);
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '@') {
      const hit = names.find(n => text.startsWith(n.name, i + 1));
      if (hit) { out += `@{${hit.id}}`; mentions.add(hit.id); i += hit.name.length; continue; }
    }
    out += text[i];
  }
  return { text: out, mentions: [...mentions] };
}

/** §4.5: the relay hint closed by the host stays closed for that relay while the page lives. */
const closedRelayHints = new Set<string>();

const CN = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九', '十'];
const howMany = (n: number) => (n <= 10 ? CN[n] : String(n));

export function NoticeBanner({ text }: { text: string }) {
  const p = usePalette();
  return (
    <View style={[p.row, { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10, backgroundColor: p.t.surface2 }]}>
      <Icon name="Info" size={15} color={p.t.muted} />
      <Text style={[p.small, { flex: 1 }]}>{text}</Text>
    </View>
  );
}

/** 原型 .banner: amber, icon, a bold line and one sentence, the actions on the right (wrapping under on narrow widths).
 *  0.9.1 (R261): on a phone it starts as one line — `short` or the bold line — and opens on a tap. */
function AmberBar({ testID, icon, title, short, text, children, busy }: { testID: string; icon: string; title: string; short?: string; text: string; children?: React.ReactNode; busy?: boolean }) {
  const p = usePalette();
  const { narrow } = useRoom();
  const [open, setOpen] = useState(false);
  if (narrow && !open) {
    return (
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${short ?? title}，点开看全文`} onPress={() => setOpen(true)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 11, paddingVertical: 7, borderRadius: 10, borderWidth: 1, borderColor: p.t.warnLine, backgroundColor: p.t.warnSoft }}>
        {busy ? <Dots /> : <Icon name={icon} size={16} color={p.t.warn} />}
        <Text style={[p.strong, { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20 }]} numberOfLines={1} testID={`${testID}-line`}>{short ?? title}</Text>
        <Icon name="ChevronDown" size={15} color={p.t.warn} />
      </Pressable>
    );
  }
  return (
    <View testID={testID} style={{ flexDirection: narrow ? 'column' : 'row', alignItems: narrow ? 'stretch' : 'center', gap: 10, paddingHorizontal: 13, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: p.t.warnLine, backgroundColor: p.t.warnSoft }}>
      <View style={{ flexDirection: 'row', gap: 10, flex: narrow ? undefined : 1, minWidth: 0 }}>
        <View style={{ paddingTop: 2 }}>{busy ? <Dots /> : <Icon name={icon} size={17} color={p.t.warn} />}</View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={p.strong}>{title}</Text>
          <Text style={[p.small, { color: p.t.fg2 }]}>{text}</Text>
        </View>
        {narrow ? <Button icon="ChevronUp" kind="ghost" size="sm" a11yLabel="收起" onPress={() => setOpen(false)} testID={`${testID}-fold`} /> : null}
      </View>
      {children ? <View style={[p.row, { gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }]}>{children}</View> : null}
    </View>
  );
}

export function BannerBar({ banner, count }: { banner: BannerView; count: number }) {
  const p = usePalette();
  const { run, openAgent, openSheet, pending, narrow } = useRoom();
  const block = banner.tone === 'block';
  const press = (a: BannerView['actions'][number]) => {
    if (a.id === 'open_agent') { if (a.payload.participantId) openAgent(String(a.payload.participantId)); return; }
    if (a.needs === 'text') { openSheet({ kind: 'summary_write', stopSeq: Number(a.payload.stop_seq) }); return; }
    if (a.needs === 'limit') { openSheet({ kind: 'raise', guard: a.payload.guard === 'token_budget' ? 'token_budget' : a.payload.guard === 'context_swap_tokens' ? 'context_swap_tokens' : 'ask_limit' }); return; }
    if (a.needs === 'finish') { openSheet({ kind: 'finish' }); return; }
    void run(a.id, a.payload, a.label);
  };
  const actions = banner.actions.map(a => <Button key={a.id} label={a.label} kind={a.kind === 'danger' ? 'danger' : a.kind} size="sm" disabled={pending !== null} onPress={() => press(a)} testID={`banner-action-${a.id}`} />);
  // R253 (原型 step 16): the swap reminder asks in amber, like the prototype's .banner.
  if (banner.actions.some(a => a.id === 'context_swap_now')) {
    return <AmberBar testID={`banner-${banner.key}`} icon="CircleAlert" title={`${banner.title}${count > 1 ? `　还有 ${count - 1} 件` : ''}`} text={banner.text}>{actions}</AmberBar>;
  }
  return (
    <View testID={`banner-${banner.key}`} style={{ flexDirection: narrow ? 'column' : 'row', alignItems: narrow ? 'stretch' : 'center', gap: 10, paddingHorizontal: 13, paddingVertical: 9, borderRadius: 12, borderWidth: 1, borderColor: block ? p.t.warnLine : p.t.border, backgroundColor: block ? p.t.warnSoft : p.t.surface2 }}>
      <View style={{ flexDirection: 'row', gap: 10, flex: narrow ? undefined : 1, minWidth: 0 }}>
        <Icon name={block ? 'CircleAlert' : 'Info'} size={17} color={block ? p.t.warn : p.t.muted} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={p.strong}>{banner.title}{count > 1 ? <Text style={p.faint}>　还有 {count - 1} 件</Text> : null}</Text>
          <Text style={p.small}>{banner.text}</Text>
        </View>
      </View>
      {actions.length ? <View style={[p.row, { gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }]}>{actions}</View> : null}
    </View>
  );
}

/** §10.5.2: after 换新会话 — 正在写摘要, then 正在给新会话补上下文 — in the reminder's own style. */
export function SwapProgressBar({ x }: { x: TalkView['swapProgress'][number] }) {
  const { who } = useRoom();
  const label = who(x.participantId)?.label ?? x.participantId;
  const text = x.phase === 'summary'
    ? '正在写摘要：写好后开新会话，用摘要接上。这期间不能给它发消息。'
    : '正在给新会话补上下文：补完就能接着聊。这期间不能给它发消息。';
  // One line on a phone still says which step it is at.
  const short = `${label} 正在换新会话 · ${x.phase === 'summary' ? '正在写摘要' : '正在补上下文'}`;
  return <AmberBar testID={`swap-progress-${x.participantId}`} icon="RotateCcw" busy title={`${label} 正在换新会话`} short={short} text={text} />;
}

/** 审定稿 .pick: a labelled dropdown — muted tag text, then the select with tile, name and detail.
 *  R213: `onOpen` replaces the menu — the executor pick opens the shared config sheet. */
function ImplPick({ tag, provider, main, sub, items, testID, a11y, width = 260, onOpen }: {
  tag: string; provider: string | null; main: string; sub: string | null; items?: MenuItem[]; testID: string; a11y: string; width?: number; onOpen?: () => void;
}) {
  const p = usePalette();
  const anchor = useRef<View>(null);
  const popover = usePopover();
  // 0.10 (R408): on a narrow screen a long 「模型 · 思考 · 权限」 line ends in … instead of running off the edge.
  return (
    <View style={[p.row, { gap: 7, flexShrink: 1, maxWidth: '100%' }]}>
      <Text style={[p.small, { flexShrink: 0 }]}>{tag}</Text>
      <View ref={anchor} collapsable={false} style={{ flexShrink: 1, minWidth: 0 }}>
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={a11y}
          onPress={() => onOpen ? onOpen() : popover.open(anchor.current, 'left', width, close => <MenuList items={items ?? []} close={close} />)}
          style={state => {
            const { hovered, focused } = state as PressState;
            return { flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, paddingLeft: 4, paddingRight: 8, borderRadius: 8, borderWidth: 1, borderColor: focused ? p.t.accent : p.t.border, backgroundColor: hovered ? p.t.hover : p.t.bg, maxWidth: '100%' };
          }}>
          {provider ? <Tile provider={provider} size="sm" /> : null}
          <Text style={{ color: p.t.fg, fontSize: 13, lineHeight: 18, flexShrink: 0 }} numberOfLines={1}>{main}</Text>
          {sub ? <Text style={[p.small, { flexShrink: 1, minWidth: 0 }]} numberOfLines={1}>{sub}</Text> : null}
          <Icon name="ChevronDown" size={13} color={p.t.faint} />
        </Pressable>
      </View>
    </View>
  );
}

// 0.10 r1 (U3): 「Claude · 参与者甲」, shared so it reads the same everywhere.
const participantLabel = participantPickLabel;

/** 原型 .target: 发给 — the target's tile and name (all tiles and 全部), blue when 「问问 X」 holds this one message. */
function TargetPick({ ids, label, oneoff, options, current, onPick, disabled, note }: {
  ids: string[]; label: string; oneoff: boolean; options: { id: string; label: string; provider: string | null }[]; current: string; onPick: (id: string) => void; disabled?: boolean;
  /** 0.9.1 (R261): on a phone the grey line may not fit beside the pick; the menu says it in full. */
  note?: string;
}) {
  const p = usePalette();
  const { who } = useRoom();
  const anchor = useRef<View>(null);
  const popover = usePopover();
  const open = () => popover.open(anchor.current, 'left', 230, close => (
    <View testID="target-menu">
      {note ? <Text style={[p.small, { paddingHorizontal: 10, paddingTop: 5, paddingBottom: 6 }]} testID="target-menu-note">{note}</Text> : null}
      {options.map(o => (
        <Pressable key={o.id} accessibilityRole="menuitem" testID={`target-${o.id}`} onPress={() => { close(); onPick(o.id); }}
          style={state => ({ flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 36, paddingHorizontal: 10, borderRadius: 7, backgroundColor: (state as PressState).hovered ? p.t.hover : 'transparent' })}>
          {o.provider ? <Tile provider={o.provider} size="sm" label={o.label} /> : <Icon name="Users" size={16} color={p.t.muted} />}
          <Text style={[p.body, { flex: 1 }]} numberOfLines={1}>{o.label}</Text>
          {o.id === current && !oneoff ? <Icon name="Check" size={15} color={p.t.accent} /> : null}
        </Pressable>
      ))}
    </View>
  ));
  return (
    <View ref={anchor} collapsable={false}>
      <Pressable testID="composer-target" accessibilityRole="button" accessibilityLabel={`发给 ${label}`} disabled={disabled} onPress={open}
        style={state => {
          const { hovered, focused } = state as PressState;
          return {
            flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, paddingLeft: 5, paddingRight: 7, borderRadius: 8, borderWidth: 1,
            borderColor: focused ? p.t.accent : oneoff ? p.t.infoLine : p.t.border, backgroundColor: oneoff ? p.t.infoSoft : hovered ? p.t.hover : p.t.bg, opacity: disabled ? 0.45 : 1,
          };
        }}>
        <View style={[p.row, { gap: 3 }]}>
          {ids.map(id => <Tile key={id} provider={who(id)?.provider ?? ''} size="sm" label={who(id)?.label} />)}
        </View>
        <Text style={{ color: oneoff ? p.t.info : p.t.fg, fontSize: 13, lineHeight: 18, fontWeight: '600' }} numberOfLines={1}>{label}</Text>
        <Icon name="ChevronDown" size={14} color={oneoff ? p.t.info : p.t.faint} />
      </Pressable>
    </View>
  );
}

const FILL_LABEL = { fill: '补齐背景', blind: '只问这一句' } as const;

/** 原型 .strip: who has not seen how many rounds, 补齐背景 / 只问这一句, and one sentence on what that means.
 *  0.9.1 (R261): on a phone it is one line — who, how much, and the choice; the choice opens both with their sentences. */
function FillStrip({ bar, oneoff, targetLabel, value, onChange }: { bar: SendBarView; oneoff: boolean; targetLabel: string; value: 'fill' | 'blind'; onChange: (v: 'fill' | 'blind') => void }) {
  const p = usePalette();
  const { who, narrow } = useRoom();
  const popover = usePopover();
  const anchor = useRef<View>(null);
  const single = bar.who.length === 1 ? bar.who[0] : null;
  const rounds = (n: number) => (n > 0 ? `${n} 轮` : '一些内容');
  const name = (pid: string) => who(pid)?.label ?? pid;
  const exOf = (v: 'fill' | 'blind') => v === 'fill'
    ? single ? (single.rounds > 0 ? `把这 ${single.rounds} 轮原文一次补给它，它就能接着讨论。` : '把它没看过的原文一次补给它，它就能接着讨论。') : '把各家没看过的原文一次补上，它们就能接着讨论。'
    : oneoff ? `它只看到你这句话，给的是没受 ${targetLabel === '全部' ? '讨论' : targetLabel} 影响的独立意见。`
      : single ? `它只看到你这句话，不补它没看过的${single.rounds > 0 ? ` ${single.rounds} 轮` : '内容'}。` : '它们只看到你这句话，不补没看过的内容。';
  const ex = exOf(value);
  if (narrow) {
    const whoText = single
      ? `${name(single.participantId)} 还没看过 ${rounds(single.rounds)}`
      : `还没看过：${bar.who.map(w => `${name(w.participantId)} ${rounds(w.rounds)}`).join('、')}`;
    const chars = approxChars(single ? single.chars : bar.chars);
    const open = () => popover.open(anchor.current, 'right', 290, close => (
      <View testID="fill-menu">
        <Text style={[p.small, { paddingHorizontal: 10, paddingTop: 5, paddingBottom: 6 }]}>{whoText}（{chars}）</Text>
        {(['fill', 'blind'] as const).map(v => (
          <Pressable key={v} accessibilityRole="menuitem" accessibilityState={{ selected: v === value }} testID={`fill-seg-${v}`} onPress={() => { close(); onChange(v); }}
            style={state => ({ gap: 2, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 7, backgroundColor: (state as PressState).hovered ? p.t.hover : 'transparent' })}>
            <View style={[p.row, { gap: 6 }]}>
              <Text style={[p.body, { flex: 1, fontWeight: v === value ? '600' : '400' }]}>{FILL_LABEL[v]}</Text>
              {v === value ? <Icon name="Check" size={15} color={p.t.accent} /> : null}
            </View>
            <Text style={p.small}>{exOf(v)}</Text>
          </Pressable>
        ))}
      </View>
    ));
    return (
      <View testID="fill-strip" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginHorizontal: 6, marginTop: 6, paddingLeft: 8, paddingRight: 2, paddingVertical: 2, borderRadius: 9, borderWidth: 1, borderColor: p.t.infoLine, backgroundColor: p.t.infoSoft }}>
        {single ? <Tile provider={who(single.participantId)?.provider ?? ''} size="sm" label={name(single.participantId)} /> : null}
        <Text style={[p.small, { color: p.t.fg2, flex: 1, minWidth: 0 }]} numberOfLines={1} testID="fill-strip-text">{whoText} · {chars}</Text>
        <View ref={anchor} collapsable={false}>
          <Pressable testID="fill-choice" accessibilityRole="button" accessibilityLabel={`${FILL_LABEL[value]}，点开看两种做法`} onPress={open}
            style={state => ({ flexDirection: 'row', alignItems: 'center', gap: 3, height: 26, paddingLeft: 8, paddingRight: 6, borderRadius: 7, backgroundColor: (state as PressState).hovered ? p.t.hover : p.t.bg })}>
            <Text style={{ color: p.t.info, fontSize: 13, lineHeight: 18, fontWeight: '600' }} numberOfLines={1}>{FILL_LABEL[value]}</Text>
            <Icon name="ChevronDown" size={13} color={p.t.info} />
          </Pressable>
        </View>
      </View>
    );
  }
  return (
    <View testID="fill-strip" style={{ marginHorizontal: 8, marginTop: 8, paddingHorizontal: 11, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: p.t.infoLine, backgroundColor: p.t.infoSoft, gap: 7 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 14, rowGap: 7 }}>
        <View style={[p.row, { gap: 6, flexShrink: 1 }]}>
          {single ? <Tile provider={who(single.participantId)?.provider ?? ''} size="sm" label={name(single.participantId)} /> : null}
          <Text style={[p.small, { color: p.t.fg2, flexShrink: 1 }]} testID="fill-strip-text">
            {single
              ? <>{name(single.participantId)} 还没看过 <Text style={{ color: p.t.fg, fontWeight: '700' }}>{rounds(single.rounds)}</Text>（{approxChars(single.chars)}）</>
              : <>还没看过：{bar.who.map((w, i) => <Text key={w.participantId}>{i ? '、' : ''}{name(w.participantId)} <Text style={{ color: p.t.fg, fontWeight: '700' }}>{rounds(w.rounds)}</Text></Text>)}（{approxChars(bar.chars)}）</>}
          </Text>
        </View>
        <Seg<'fill' | 'blind'> testID="fill-seg" value={value} onChange={onChange} options={[{ value: 'fill', label: '补齐背景' }, { value: 'blind', label: '只问这一句' }]} />
      </View>
      <Text style={p.small} testID="fill-strip-ex">{ex}</Text>
    </View>
  );
}

/** 原型 .attach: what goes along — the consult's Q&A the target has not seen — and × to keep it away. */
function AttachStrip({ bar, onDrop, disabled }: { bar: SendBarView; onDrop: () => void; disabled: boolean }) {
  const p = usePalette();
  const { narrow } = useRoom();
  // 0.9.1 (R261): one line on a phone; a tap on the words shows all of them.
  const [open, setOpen] = useState(false);
  const words = `附带：${bar.attach!.label} · ${bar.attach!.chars.toLocaleString('en-US')} 字`;
  return (
    <View testID="attach-strip" style={[p.row, { marginHorizontal: narrow ? 6 : 8, marginTop: narrow ? 6 : 8, paddingLeft: 10, paddingRight: 4, paddingVertical: narrow ? 2 : 4, borderRadius: 9, backgroundColor: p.t.surface2, gap: 8 }]}>
      <View style={{ width: 9, height: 9, borderRadius: 2, backgroundColor: p.t.lav }} />
      {narrow ? (
        <Pressable style={{ flex: 1, minWidth: 0 }} accessibilityRole="button" accessibilityLabel={words} onPress={() => setOpen(o => !o)}>
          <Text style={[p.small, { color: p.t.fg2 }]} numberOfLines={open ? undefined : 1} testID="attach-strip-text">{words}</Text>
        </Pressable>
      ) : (
        <Text style={[p.small, { color: p.t.fg2, flex: 1 }]} numberOfLines={2} testID="attach-strip-text">{words}</Text>
      )}
      <Button icon="X" kind="ghost" size="sm" a11yLabel="不附带" disabled={disabled} onPress={onDrop} testID="attach-drop" />
    </View>
  );
}

/** 0.9.1 (R264): a line under the input — one line on a phone, all of it after a tap; unchanged on a desktop.
 *  `row`: it sits in a row beside an icon (and takes the rest of it). */
function FoldText({ text, style, testID, row }: { text: string; style: StyleProp<TextStyle>; testID?: string; row?: boolean }) {
  const { narrow } = useRoom();
  const [open, setOpen] = useState(false);
  if (!narrow) return <Text style={style} testID={testID}>{text}</Text>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={text} onPress={() => setOpen(o => !o)} style={row ? { flex: 1, minWidth: 0 } : undefined}>
      <Text style={style} numberOfLines={open ? undefined : 1} testID={testID}>{text}</Text>
    </Pressable>
  );
}

/** 0.9.1 (R261): the grey line beside 发给 on a phone — shown only where a few words fit. */
function SayFit({ text }: { text: string }) {
  const p = usePalette();
  const [width, setWidth] = useState(0);
  return (
    <View style={{ flex: 1, minWidth: 0 }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {width >= 48 ? <Text style={p.faint} numberOfLines={1} testID="composer-say">{text}</Text> : null}
    </View>
  );
}

export function Composer({ banner, bannerCount }: { banner: BannerView | null; bannerCount: number }) {
  const p = usePalette();
  const { view, run, quotes, clearQuotes, entry, who, openSheet, pending, narrow, composer, setComposer } = useRoom();
  const preview = usePreview(view.roomId);
  const catalog = useCatalog();
  const text = composer.text ?? '';
  const setText = (v: string) => setComposer({ text: v });
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState<'send' | 'cc' | 'preview' | 'task' | 'drop' | null>(null);
  const [, setHintClosed] = useState(0);

  // R119: implementation mode rides in the same draft; `impl.on` switches the composer (R123).
  const impl = composer.impl?.on === true;
  const implD = composer.impl ?? {};
  const setImpl = (partial: Partial<ImplDraft>) => setComposer({ impl: { ...implD, ...partial } });
  const ts = view.taskStart;
  const started = view.started;

  const execOpts = ts.executorOptions;
  const execCfg = implD.executor ?? null;
  const execOpt = execOpts.find(o => execCfg && o.provider === execCfg.provider && o.mode === execCfg.mode)
    ?? (execCfg ? execOpts.find(o => o.provider === execCfg.provider) : null)
    ?? execOpts.find(o => ts.defaultExecutor && o.provider === ts.defaultExecutor.provider && o.mode === ts.defaultExecutor.mode)
    ?? execOpts[0] ?? null;
  // R213: model/thinking ride in the pick; unset means 跟随默认, and a provider+mode's
  // lastConfig fills them the way the previous 派活 left them (「下次派活会记住你上次的选择」).
  const lastCfg = execOpt?.lastConfig ?? null;
  const execPick: CfgPick = { model: execCfg?.model ?? lastCfg?.model ?? null, thinking: execCfg?.thinking ?? lastCfg?.thinking ?? null, mode: execOpt?.mode ?? null };
  const reuse = execOpt ? reuseFor(ts.reusable, execOpt.provider, execPick) : null;
  const newSession = implD.newSession === true || !reuse;
  const sessionText = reuse && !newSession ? `沿用派活 ${reuse.n} 的会话` : '新会话';
  const execModels = useModels(impl ? execOpt?.provider ?? null : null);
  const [execSheet, setExecSheet] = useState<{ provider: string; pick: CfgPick; session: 'new' | 'reuse' } | null>(null);
  const candidates = ts.candidates;
  // 0.10 (R403/R408): by default the dispatch verifies in a session of its own (the other of Claude
  // and Codex); the host may pick 由讨论参与者验收 instead. Without such a provider only that is left.
  const fresh = execOpt ? ts.freshVerifiers?.[execOpt.provider] ?? null : null;
  const verifierSession: 'fresh' | 'participant' = fresh && implD.verifierSession !== 'participant' ? 'fresh' : 'participant';
  // 0.7.1 (F3): the default follows the executor actually selected — an explicit verifier pick
  // (implD.verifier) is the only thing that overrides the Q4 rule.
  const verifier = verifierSession === 'fresh' ? null
    : (implD.verifier && candidates.some(c => c.id === implD.verifier) ? implD.verifier : null)
      ?? pickDefaultVerifier(candidates, execOpt?.provider ?? null)
      ?? ts.defaultVerifier ?? null;
  const writerOn = implD.writerOn === true;
  const writer = writerOn ? ((implD.writer && candidates.some(c => c.id === implD.writer) ? implD.writer : null) ?? candidates.find(c => !c.blocker)?.id ?? null) : null;
  const acpOf = (provider: string | null | undefined) => provider != null && catalog.data?.capabilities?.providers[provider]?.acp === true;
  const acpWarn = impl && (execOpt?.acp === true || acpOf(who(verifier)?.provider) || (writerOn && acpOf(who(writer)?.provider)));

  // ---- 0.9 (R252): who this message goes to, as the card shows it.
  const active = view.participants.filter(x => !x.removed);
  const activeIds = active.map(x => x.id);
  const target = view.target;
  const localTo = (composer.to ?? []).filter(id => activeIds.includes(id));
  const consult = started && composer.consult && activeIds.includes(composer.consult) && composer.consult !== target.id ? composer.consult : null;
  useEffect(() => {
    // A consult target that became the current target (another window) or left the room is dropped.
    if (composer.consult && !consult) setComposer({ consult: undefined, fill: undefined });
  }, [composer.consult, consult]);
  const shownIds = !started ? (localTo.length ? localTo : activeIds) : consult ? [consult] : target.id === 'all' ? activeIds : [target.id];
  const allShown = !started ? localTo.length === 0 : !consult && target.id === 'all';
  const shownLabel = allShown ? '全部' : who(shownIds[0])?.label ?? shownIds[0];
  const targetLabel = target.id === 'all' ? '全部' : target.label;
  const others = started && target.id !== 'all' ? active.filter(x => x.id !== target.id) : [];
  const bar: SendBarView | null = !started || impl ? null : consult ? view.sendBars.consult[consult] ?? null : view.sendBars.main;
  const quoting = quotes.length > 0;
  const showFill = bar?.kind === 'fill' && !quoting;
  const showAttach = bar?.kind === 'attach' && !quoting && !consult && target.id !== 'all';
  const fillChoice = composer.fill ?? 'fill';
  const say = !started ? (allShown ? `${howMany(activeIds.length)}家各自回答` : `只发给 ${shownLabel}`)
    : consult ? `只这一条，下一条自动回到${target.id === 'all' ? '「全部」' : ` ${targetLabel}`}`
      : target.id === 'all' ? `${howMany(activeIds.length)}家各自回答` : `不点名就发给 ${targetLabel}`;
  const pickTarget = (id: string) => {
    if (!started) { setComposer({ to: id === 'all' ? [] : [id] }); return; }
    if (composer.consult) setComposer({ consult: undefined, fill: undefined });
    if (id !== target.id) void run('set_target', { target: id }, id === 'all' ? '发给全部' : `和 ${who(id)?.label ?? id} 继续聊`);
  };
  const targetOptions = [{ id: 'all', label: '全部', provider: null }, ...active.map(x => ({ id: x.id, label: x.label, provider: x.provider }))];

  const recipients = shownIds.map(id => who(id)).filter((x): x is ParticipantView => Boolean(x));
  const blocked = recipients.filter(x => x.blocker);
  const canSend = view.composer.enabled || !started;
  // 0.9.1 (R263): the blocker is already a sentence that starts with the participant's name.
  const reason = !started ? null : !view.composer.enabled ? view.composer.reason : blocked.length ? blocked[0].blocker : null;
  const ready = Boolean(text.trim()) && recipients.length > 0 && canSend && !blocked.length && busy === null && pending === null;

  const implReason = !started ? null
    : !ts.enabled ? ts.reason ?? '现在不能派活'
    : !execOpt ? '能力表里没有能写项目的执行方'
    : verifierSession === 'participant' && !verifier ? '没有可验收的讨论参与者'
    : writerOn && !writer ? '写说明要选一家讨论参与者'
    : null;
  const implReady = impl && Boolean(text.trim()) && implReason === null && busy === null && pending === null;

  // §10.5.1: always the recipients shown — never the room's target as it may have become meanwhile.
  const payload = (): AskPreviewInput => {
    const encoded = encodeMentions(text.trim(), view.participants);
    const base = { to: shownIds, text: encoded.text, mentions: encoded.mentions, ...(consult ? { consult: true } : {}) };
    if (quoting) return { ...base, mode: 'quote', quote_seqs: quotes };
    return { ...base, mode: 'auto', quote_seqs: [], ...(showFill ? { fill: fillChoice } : consult ? { fill: 'fill' as const } : {}) };
  };
  const taskPayload = () => ({
    kind: 'task' as const,
    text: text.trim(),
    executor: { provider: execOpt!.provider, model: execPick.model, mode: execOpt!.mode, thinking: execPick.thinking },
    new_session: newSession,
    writer,
    verifier,
    verifier_session: verifierSession,
    quote_seqs: quotes,
  });
  // run() applies the shared draft cleanup only after success; it clears the one-off 问问 X and 补齐 choice too.
  const send = async () => {
    if (!ready) return;
    setBusy('send');
    if (started) await run('say', { ...payload() }, consult ? `问问 ${shownLabel}` : '发送');
    else await run('start', { text: text.trim(), to: localTo.length ? localTo : 'all' }, '发出第一句话');
    setBusy(null);
  };
  const dispatch = async () => {
    if (!implReady) return;
    setBusy('task');
    await run('task_start', taskPayload(), '派活');
    setBusy(null);
  };
  const cc = async () => {
    if (!text.trim() || !shownIds.length) return;
    setBusy('cc');
    await run('cc', { to: shownIds, text: encodeMentions(text.trim(), view.participants).text }, '抄送');
    setBusy(null);
  };
  const drop = async () => {
    if (!bar?.attach) return;
    setBusy('drop');
    await run('withhold', { participant_id: target.id, seqs: bar.attach.entries.map(e => e.seq) }, '不附带');
    setBusy(null);
  };
  const openPreview = async () => {
    if (!text.trim() || (impl ? implReason !== null : !shownIds.length)) return;
    setBusy('preview');
    try {
      const r = impl ? await preview(taskPayload()) : await preview(payload());
      if (!r.ok) openSheet({ kind: 'preview', packages: [], error: r.error ?? '预览失败' });
      else openSheet({ kind: 'preview', packages: r.packages, error: null });
    } finally { setBusy(null); }
  };

  // One hint line, only when there is something to say: why it cannot go, or what a quote limits.
  let hint: string | null = null;
  if (impl) {
    const byWhom = verifierSession === 'fresh' && fresh ? `新开一个 ${fresh.label} 会话` : `请${participantLabel(who(verifier)) ?? '验收方'}`;
    // R408: a Claude session of its own asks before each command — the plugin never answers for the host.
    const asks = verifierSession === 'fresh' && fresh?.asksToRun ? `验收的 ${fresh.label} 跑测试的命令要你批准；` : '';
    hint = implReason ?? `执行方会直接改项目文件；做完自动${byWhom}验收，验完停下等你。${asks}同一项目同一时间只有一家在改。`;
  }
  else if (reason) hint = reason;
  else if (quoting) hint = `${recipients.map(x => x.label).join('、')} 只会看到你引用的${quotes.length === 1 ? '这一条' : ` ${quotes.length} 条`}，不补别的发言`;

  const tray = quotes.length ? (() => {
    const refs = quotes.map(seq => entry(seq)).filter(Boolean);
    const first = refs[0];
    const title = refs.length === 1 ? (first!.author === 'room' ? '房间' : first!.author ? `${who(first!.author)?.label ?? first!.author} 的回答` : '你的消息') : `${refs.length} 条发言`;
    const ex = refs.length === 1 ? oneLine(first!.text, 60) : refs.map(r => (r!.author ? who(r!.author)?.label ?? r!.author : '你')).join('、');
    return { title, ex };
  })() : null;

  const openExecSheet = () => {
    if (!execOpt) return;
    setExecSheet({ provider: execOpt.provider, pick: { ...execPick }, session: newSession ? 'new' : 'reuse' });
  };
  /** 谁来做 switched inside the sheet: reset to that provider's default writable mode and the
   *  config its last 派活 ran with; the reuse seg falls back to 新会话 until a match exists. */
  const sheetProvider = (pid: string) => {
    const opt = execOpts.find(o => o.provider === pid);
    const lc = opt?.lastConfig ?? null;
    setExecSheet(s => s ? { provider: pid, pick: { model: lc?.model ?? null, thinking: lc?.thinking ?? null, mode: opt?.mode ?? null }, session: 'new' } : s);
  };
  const doneExecSheet = () => {
    if (!execSheet) return;
    setImpl({ executor: { provider: execSheet.provider, mode: execSheet.pick.mode, model: execSheet.pick.model, thinking: execSheet.pick.thinking }, newSession: execSheet.session === 'new' });
    setExecSheet(null);
  };
  const candItems = (pick: (id: string) => void, sel: string | null): MenuItem[] => candidates.map(c => ({
    id: `cand-${c.id}`,
    label: participantLabel(who(c.id)) ?? c.label,
    icon: c.id === sel ? 'Check' : undefined,
    disabled: Boolean(c.blocker),
    hint: c.blocker,
    onPress: () => pick(c.id),
  }));
  // 0.10 (R408): 新开会话 first (the default), then 由讨论参与者验收, one row per candidate.
  const verifierItems: MenuItem[] = [
    { id: 'fresh', label: fresh ? `新开会话 · ${fresh.label}` : '新开会话', icon: verifierSession === 'fresh' ? 'Check' : undefined,
      sub: fresh ? (fresh.asksToRun ? `${fresh.modeLabel} · 它跑测试的命令要你批准` : `${fresh.modeLabel} · 能直接跑测试`) : undefined,
      disabled: !fresh, hint: fresh ? null : '执行方之外没有 Claude 或 Codex 可以新开', onPress: () => setImpl({ verifierSession: 'fresh' }) },
    ...candidates.map(c => ({
      id: `cand-${c.id}`, label: `由 ${participantLabel(who(c.id)) ?? c.label} 验收`, icon: verifierSession === 'participant' && c.id === verifier ? 'Check' : undefined,
      disabled: Boolean(c.blocker), hint: c.blocker,
      onPress: () => setImpl({ verifierSession: 'participant', verifier: c.id }),
    })),
  ];
  const askItems: MenuItem[] = others.map(x => ({ id: `ask-${x.id}`, label: `问问 ${x.label}`, sub: '只这一条', onPress: () => setComposer({ consult: x.id, fill: undefined }) }));
  const askAnchor = useRef<View>(null);
  const popover = usePopover();

  return (
    <View style={{ gap: 7 }}>
      {view.swapProgress.map(x => <SwapProgressBar key={x.participantId} x={x} />)}
      {banner ? <BannerBar banner={banner} count={bannerCount} /> : null}
      <View style={{ borderWidth: 1, borderColor: impl ? p.t.accentLine : focused ? p.t.accentLine : p.t.borderStrong, borderRadius: 14, backgroundColor: p.t.bg, boxShadow: impl ? `0 0 0 3px ${p.t.accentSoft}` : '0 2px 10px rgba(16,18,24,0.05)' } as never} testID="composer">
        {impl ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 16, rowGap: 7, marginHorizontal: 8, marginTop: 8, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, backgroundColor: p.t.surface2 }} testID="composer-implrow">
            <ImplPick tag="执行方" provider={execOpt?.provider ?? null} testID="impl-executor" a11y="执行方"
              main={execOpt ? execOpt.label.split(' · ')[0] : '没有可写的执行方'}
              sub={execOpt ? `· ${cfgLine(execModels.data ?? null, execPick, catalog.data?.capabilities ?? null, execOpt.provider)} · ${sessionText}` : null}
              onOpen={openExecSheet} />
            <ImplPick tag="验收方" provider={verifierSession === 'fresh' ? fresh?.provider ?? null : who(verifier)?.provider ?? null} testID="impl-verifier" a11y="验收方" width={300}
              main={verifierSession === 'fresh' && fresh ? `${fresh.label} · 新会话` : who(verifier)?.label ?? '没有可验收的人'}
              sub={verifierSession === 'fresh' && fresh ? `· ${fresh.modeLabel}` : who(verifier)?.alias ? `· 参与者${who(verifier)!.alias}` : null}
              items={verifierItems} />
            <Switch on={writerOn} onChange={v => setImpl({ writerOn: v })} label="先让一家写任务说明" testID="impl-writer-on" />
            {writerOn ? (
              <ImplPick tag="写说明" provider={who(writer)?.provider ?? null} testID="impl-writer" a11y="写说明的参与者"
                main={who(writer)?.label ?? '选一家'}
                sub={who(writer)?.alias ? `· 参与者${who(writer)!.alias}` : null}
                items={candItems(id => setImpl({ writer: id }), writer)} />
            ) : null}
          </View>
        ) : null}
        {showFill && bar ? <FillStrip bar={bar} oneoff={Boolean(consult)} targetLabel={targetLabel} value={fillChoice} onChange={v => setComposer({ fill: v })} /> : null}
        {showAttach && bar ? <AttachStrip bar={bar} onDrop={() => void drop()} disabled={busy !== null || pending !== null} /> : null}
        {tray ? (
          <View style={[p.row, { marginHorizontal: 8, marginTop: 8, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 9, backgroundColor: p.t.surface2, gap: 7 }]} testID="quote-tray">
            <Icon name="Quote" size={14} color={p.t.faint} />
            <Text style={p.small}>引用</Text>
            <Text style={[p.small, { color: p.t.fg, fontWeight: '600' }]} numberOfLines={1}>{tray.title}</Text>
            <Text style={[p.small, { flex: 1 }]} numberOfLines={1}>{tray.ex}</Text>
            <Button icon="X" kind="ghost" size="sm" onPress={clearQuotes} a11yLabel="清空引用" testID="quote-clear" />
          </View>
        ) : null}
        <TextInput value={text} onChangeText={setText} multiline {...(narrow && Platform.OS === 'web' ? { numberOfLines: 1 } : {})} placeholder={impl ? '写下要做的任务…' : started ? '写下你想问的…' : '写下第一句话…'} placeholderTextColor={p.t.faint} testID="composer-input" accessibilityLabel={impl ? '任务' : '消息'}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          style={{ color: p.t.fg, fontSize: 15, lineHeight: 22, minHeight: narrow ? 36 : 54, maxHeight: narrow ? 132 : 220, paddingHorizontal: narrow ? 12 : 14, paddingTop: narrow ? 8 : 11, paddingBottom: narrow ? 6 : 4, textAlignVertical: 'top', outlineStyle: 'none' } as unknown as TextStyle} />
        {narrow ? (
          // 0.9.1 (R261): one row on a phone — 提问 / 实施, 发给 (and 问问 X), the grey line where it
          // fits (the 发给 menu says it in full), then preview and send at the end.
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 8, paddingRight: 6, paddingTop: 1, paddingBottom: 5 }} testID="composer-row">
            <Seg<'ask' | 'impl'> testID="composer-flow" compact value={impl ? 'impl' : 'ask'}
              onChange={v => setImpl({ on: v === 'impl' })}
              options={[
                { value: 'ask', label: '提问' },
                { value: 'impl', label: '实施', disabled: !started || !ts.enabled, hint: !started ? '房间开始后才能派活' : ts.reason ?? undefined },
              ]} />
            {impl ? (
              <Text style={[p.small, { flex: 1, minWidth: 0 }]} numberOfLines={1} testID="composer-impl-lbl">执行方只收到这条消息、引用和约束（不含开场题目），不附带讨论</Text>
            ) : (
              <>
                <View style={{ flexShrink: 1, minWidth: 0 }} testID="composer-to">
                  <TargetPick ids={allShown ? activeIds : shownIds} label={shownLabel} oneoff={Boolean(consult)} options={targetOptions} current={started ? target.id : allShown ? 'all' : shownIds[0]} onPick={pickTarget} disabled={pending !== null} note={say} />
                </View>
                {!consult && others.length === 1 ? (
                  <Button icon="MessageCircleQuestion" kind="ghost" size="sm" a11yLabel={`问问 ${others[0].label}`} onPress={() => setComposer({ consult: others[0].id, fill: undefined })} testID={`ask-${others[0].id}`} />
                ) : !consult && others.length > 1 ? (
                  <View ref={askAnchor} collapsable={false}>
                    <Button icon="MessageCircleQuestion" kind="ghost" size="sm" a11yLabel="问问…" onPress={() => popover.open(askAnchor.current, 'left', 220, close => <MenuList items={askItems} close={close} />)} testID="ask-menu" />
                  </View>
                ) : null}
                <SayFit text={say} />
              </>
            )}
            <Button icon="Eye" kind="ghost" size="sm" a11yLabel={impl ? '预览执行方会收到什么' : '预览它会收到什么'} disabled={!text.trim() || busy !== null || (impl ? implReason !== null : !shownIds.length || !started)} onPress={() => void openPreview()} testID="composer-preview" />
            {impl
              ? <Button label={busy === 'task' ? '派活中' : '派活'} icon="ArrowUp" kind="primary" size="sm" disabled={!implReady} hint={implReason} onPress={() => void dispatch()} testID="composer-dispatch" />
              : <Button label={busy === 'send' ? '发送中' : '发送'} icon="ArrowUp" kind="primary" size="sm" disabled={!ready} hint={reason} onPress={() => void send()} testID="composer-send" />}
          </View>
        ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, paddingLeft: 11, paddingRight: 8, paddingTop: 6, paddingBottom: 8 }}>
          <Seg<'ask' | 'impl'> testID="composer-flow" value={impl ? 'impl' : 'ask'}
            onChange={v => setImpl({ on: v === 'impl' })}
            options={[
              { value: 'ask', label: '提问' },
              { value: 'impl', label: '实施', icon: 'Wrench', disabled: !started || !ts.enabled, hint: !started ? '房间开始后才能派活' : ts.reason ?? undefined },
            ]} />
          {impl ? (
            <Text style={[p.small, { flexShrink: 1 }]} testID="composer-impl-lbl">执行方只收到这条消息、引用和约束（不含开场题目），不附带讨论</Text>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, flexShrink: 1 }} testID="composer-to">
              <Text style={p.small}>发给</Text>
              <TargetPick ids={allShown ? activeIds : shownIds} label={shownLabel} oneoff={Boolean(consult)} options={targetOptions} current={started ? target.id : allShown ? 'all' : shownIds[0]} onPick={pickTarget} disabled={pending !== null} />
              {!consult && others.length === 1 ? (
                <Button label={`问问 ${others[0].label}`} icon="MessageCircleQuestion" kind="ghost" size="sm" onPress={() => setComposer({ consult: others[0].id, fill: undefined })} testID={`ask-${others[0].id}`} />
              ) : !consult && others.length > 1 ? (
                <View ref={askAnchor} collapsable={false}>
                  <Button label="问问…" icon="MessageCircleQuestion" kind="ghost" size="sm" onPress={() => popover.open(askAnchor.current, 'left', 220, close => <MenuList items={askItems} close={close} />)} testID="ask-menu" />
                </View>
              ) : null}
              <Text style={[p.faint, { flexShrink: 1 }]} testID="composer-say">{say}</Text>
            </View>
          )}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 'auto' }} testID="composer-buttons">
            {!impl && started && !narrow ? <Button label="抄送" icon="Mail" kind="ghost" size="sm" disabled={!text.trim() || !shownIds.length || busy !== null} onPress={() => void cc()} hint="发给所选参与者作背景，不需要回答" testID="composer-cc" /> : null}
            <Button icon="Eye" kind="ghost" size="sm" a11yLabel={impl ? '预览执行方会收到什么' : '预览它会收到什么'} disabled={!text.trim() || busy !== null || (impl ? implReason !== null : !shownIds.length || !started)} onPress={() => void openPreview()} testID="composer-preview" />
            {impl
              ? <Button label={busy === 'task' ? '派活中' : '派活'} icon="ArrowUp" kind="primary" size="sm" disabled={!implReady} hint={implReason} onPress={() => void dispatch()} testID="composer-dispatch" />
              : <Button label={busy === 'send' ? '发送中' : '发送'} icon="ArrowUp" kind="primary" size="sm" disabled={!ready} hint={reason} onPress={() => void send()} testID="composer-send" />}
          </View>
        </View>
        )}
      </View>
      {view.taskHint && !closedRelayHints.has(view.taskHint.key) && !(impl ? implReason : reason) ? (
        <View style={[p.row, { gap: 4, paddingLeft: 4 }]} testID="composer-task-hint">
          <Icon name="Workflow" size={13} color={p.t.warn} />
          <FoldText row text={view.taskHint.text} style={[p.faint, { flex: 1, color: p.t.muted }]} />
          <Button icon="X" kind="ghost" size="sm" a11yLabel="不再提示" onPress={() => { closedRelayHints.add(view.taskHint!.key); setHintClosed(n => n + 1); }} testID="composer-task-hint-close" />
        </View>
      ) : acpWarn ? (
        <View style={[p.row, { gap: 4, paddingLeft: 4 }]} testID="composer-acp-warn">
          <Icon name="Info" size={13} color={p.t.warn} />
          <FoldText row text="Kimi、Grok、Devin 通过 ACP 接入：Paseo 0.8.0 在它们运行输出很多的命令时可能卡住，上游修好前建议执行方和验收方选 Claude 或 Codex。" style={[p.faint, { flex: 1, color: p.t.warn }]} />
        </View>
      ) : hint ? (
        <FoldText text={hint} style={[p.faint, { paddingHorizontal: 4, color: reason || implReason ? p.t.warn : p.t.faint }]} testID="composer-hint" />
      ) : null}
      <SessionConfigSheet open={execSheet !== null} ctx="exec" provider={execSheet?.provider ?? execOpt?.provider ?? 'claude'}
        caps={catalog.data?.capabilities ?? null}
        pick={execSheet?.pick ?? { model: null, thinking: null, mode: null }}
        onPick={pick => setExecSheet(s => s ? { ...s, pick } : s)}
        onProvider={sheetProvider}
        session={execSheet?.session ?? 'new'}
        onSession={session => setExecSheet(s => s ? { ...s, session } : s)}
        reusable={ts.reusable}
        onDone={doneExecSheet} onClose={() => setExecSheet(null)} testID="exec-cfg-sheet" />
    </View>
  );
}

