// The one room's delivery algorithm (任务单 v4 §3), as pure functions over RoomState.
// Input: the room state and one batch request. Output: the exact package text for each
// recipient and the delivery manifest (`dispatch_queued.context`) that goes with it.
// Nothing here reads a clock, a file or Paseo; the engine writes what these return.
import type { AttachMode, ContextSettings, DispatchContext, PinRef, RoleRules } from './record.ts';
import { isOpenPhase, participant, RECORDER_ID, relayById, type BatchState, type ParticipantState, type PinState, type RoomState, type StopState, type SummaryRevision } from './state.ts';

/**
 * 0.9 (R232): `catchup_chars` (40000) decides when a catch-up needs the recorder; `package_chars`
 * rises to 48000. A room written before keeps what it stored; a key it never stored takes these.
 */
export const CONTEXT_DEFAULTS: Required<ContextSettings> = {
  scrub: true, window_chars: 20000, message_chars: 2000, quote_chars: 8000, package_chars: 48000, summary_chars: 6000, pinned_chars: 3000, files_chars: 200, catchup_chars: 40000,
};
export const ALIASES = ['甲', '乙', '丙', '丁', '戊', '己'];
export const SUMMARY_ID = 'summary';
export const FOCUS_MAX = 120;
export const SUMMARY_SECTIONS = ['主持人的决定', '各方立场与改变', '未解决', '证据与事实', '待办'] as const;

export function contextSettings(state: RoomState): Required<ContextSettings> {
  return { ...CONTEXT_DEFAULTS, ...(state.settings.context ?? {}) };
}

// ------------------------------------------------------------------ stops

/** room-1: stops that no stop_cleared has answered yet. */
export function openStops(state: RoomState): StopState[] {
  return state.stops.filter(s => s.cleared === null);
}

// ------------------------------------------------------------------ entries (§3.1, §3.2)

export interface Entry {
  seq: number;
  ts: string;
  /** 0.9 (R238): `native` = a turn the host ran in the participant's native session (author = that participant). */
  kind: 'task' | 'cc' | 'implement' | 'reply' | 'room' | 'native';
  /** A participant id, `host` or `room`. */
  author: string;
  to: string[];
  text: string;
  files: string[];
  batchId: string | null;
  /** 0.9 (R238): a native turn's two halves — the host's words and the answer (`text` is both, for counting). */
  native?: { host: string; reply: string };
}

export function batchForHostMessage(state: RoomState, seq: number): BatchState | null {
  return state.batches.find(b => b.hostSeq === seq) ?? null;
}

/** Host messages outside withdrawn batches, and replies to `say` dispatches, in seq order. */
export function conversationEntries(state: RoomState): Entry[] {
  const out: Entry[] = [];
  for (const m of state.hostMessages) {
    if (m.kind === 'cc') { out.push({ seq: m.seq, ts: m.ts, kind: 'cc', author: 'host', to: m.to, text: m.text, files: [], batchId: null }); continue; }
    // 0.7: an implement message has no batch; it is an entry like any other and is
    // supplemented to the participants of later questions by the usual automatic rule.
    if (m.kind === 'implement') { out.push({ seq: m.seq, ts: m.ts, kind: 'implement', author: 'host', to: m.to, text: m.text, files: [], batchId: null }); continue; }
    const batch = batchForHostMessage(state, m.seq);
    if (!batch || batch.withdrawn) continue;
    out.push({ seq: m.seq, ts: m.ts, kind: 'task', author: 'host', to: m.to, text: m.text, files: [], batchId: batch.id });
  }
  for (const r of state.replies) {
    const d = state.dispatches[state.byMessageId[r.messageId]];
    if (!d || d.kind !== 'say') continue;
    out.push({ seq: r.seq, ts: r.ts, kind: 'reply', author: r.participantId, to: [], text: r.text, files: r.files, batchId: d.batchId });
  }
  // §4.6: relay milestones are entries written by the room.
  for (const relay of state.relays) {
    for (const node of relay.nodes) out.push({ seq: node.seq, ts: node.ts, kind: 'room', author: 'room', to: [], text: node.text, files: [], batchId: null });
  }
  // 0.9 (R238): a turn the host ran in a participant's native session — its own entry, others' unseen.
  for (const n of state.nativeTurns) {
    out.push({ seq: n.seq, ts: n.ts, kind: 'native', author: n.participantId, to: [n.participantId], text: `${n.hostText}\n${n.replyText}`, files: n.files, batchId: null, native: { host: n.hostText, reply: n.replyText } });
  }
  return out.sort((a, b) => a.seq - b.seq);
}

export function isOwn(entry: Entry, participantId: string): boolean {
  if (entry.kind === 'reply' || entry.kind === 'native') return entry.author === participantId;
  if (entry.kind === 'task' || entry.kind === 'cc' || entry.kind === 'implement') return entry.to.includes(participantId);
  return false;
}

/**
 * 0.9 (R231, 原型第 2–3 步): answers given side by side to one question stay independent — a
 * co-recipient's answer in a batch this participant also answered is not something it is behind
 * on, and is never caught up automatically (the host can still quote it). Own entries included.
 */
export function isOwnOrShared(state: RoomState, entry: Entry, participantId: string): boolean {
  if (isOwn(entry, participantId)) return true;
  if (entry.kind !== 'reply' || !entry.batchId) return false;
  return Boolean(state.batches.find(b => b.id === entry.batchId)?.to.includes(participantId));
}

// ------------------------------------------------------------------ batches (§3.3)

export type BatchStatus = 'opened' | 'waiting_summary' | 'frozen' | 'ended' | 'withdrawn';

export function batchDispatches(state: RoomState, batch: BatchState) {
  return batch.dispatches.map(seq => state.dispatches[seq]).filter(d => d && d.kind === 'say' && d.phase !== 'superseded');
}

/**
 * R92/R101: recipients of a frozen batch that were never dispatched. A recipient counts as
 * handled when the batch holds a say dispatch for it that was not superseded — a superseded
 * one does not count: retiring the old package and writing its replacement are two separate
 * appends, and only "not handled" lets a crash between them be re-served on the next tick.
 * Removed recipients need nothing, and an over-budget stop already recorded counts as handled.
 */
export function missingRecipients(state: RoomState, batch: BatchState): string[] {
  const stopped = new Set(
    state.stops
      .filter(x => (x.reason === 'package_over_budget' || x.reason === 'summary_over_budget') && x.detail.batch_id === batch.id)
      .map(x => x.detail.participant_id as string),
  );
  return batch.to.filter(pid => {
    if (participant(state, pid)?.removed) return false;
    if (batch.dispatches.some(seq => { const d = state.dispatches[seq]; return d && d.kind === 'say' && d.participantId === pid && d.phase !== 'superseded'; })) return false;
    return !stopped.has(pid);
  });
}

export function batchStatus(state: RoomState, batch: BatchState): BatchStatus {
  if (batch.withdrawn) return 'withdrawn';
  // R92: a frozen batch with recipients still owed a dispatch stays frozen, not ended.
  if (batch.frozen) return missingRecipients(state, batch).length || batchDispatches(state, batch).some(d => isOpenPhase(d.phase)) ? 'frozen' : 'ended';
  const compacting = Object.values(state.dispatches).some(d => d.kind === 'compact' && d.compact?.batch_id === batch.id && isOpenPhase(d.phase));
  const failed = openStops(state).some(s => s.reason === 'summary_failed' && s.detail.batch_id === batch.id);
  return compacting || failed ? 'waiting_summary' : 'opened';
}

/** The n-th question of the room, counting batches that were not withdrawn. */
export function askOrdinal(state: RoomState, batch: BatchState): number {
  return state.batches.filter(b => !b.withdrawn && b.hostSeq <= batch.hostSeq).length;
}

export function askCount(state: RoomState): number {
  return state.batches.filter(b => !b.withdrawn).length;
}

/**
 * §3.6: a summary may only end at a batch boundary — every batch opened at or before it has
 * ended, and it is the last conversation entry among those batches and the cc between them.
 */
export function batchBoundaries(state: RoomState): number[] {
  const entries = conversationEntries(state);
  const live = state.batches.filter(b => !b.withdrawn).sort((a, b) => a.hostSeq - b.hostSeq).map(b => {
    const replies = batchDispatches(state, b).map(d => d.replySeq ?? 0);
    return { hostSeq: b.hostSeq, ended: batchStatus(state, b) === 'ended', last: Math.max(b.hostSeq, ...replies) };
  });
  const out: number[] = [];
  let i = 0;
  let maxEnd = 0;
  for (const e of entries) {
    let blocked = false;
    while (i < live.length && live[i].hostSeq <= e.seq) {
      if (!live[i].ended) blocked = true;
      maxEnd = Math.max(maxEnd, live[i].last);
      i++;
    }
    if (blocked) break;
    if (maxEnd <= e.seq) out.push(e.seq);
  }
  return out;
}

/** §3.7 step 4: the first boundary after `throughSeq` that leaves no more than `windowChars` of room conversation up to `cutoffSeq`. */
export function boundaryForWindow(state: RoomState, throughSeq: number, cutoffSeq: number, windowChars: number): number | null {
  const entries = conversationEntries(state).filter(e => e.seq <= cutoffSeq);
  for (const b of batchBoundaries(state)) {
    if (b <= throughSeq || b > cutoffSeq) continue;
    const after = entries.filter(e => e.seq > b).reduce((sum, e) => sum + e.text.length, 0);
    if (after <= windowChars) return b;
  }
  return null;
}

/** R17: the newest boundary the summary can be extended to, or null when there is nothing new. */
export function latestBoundary(state: RoomState): number | null {
  const through = currentSummary(state)?.throughSeq ?? 0;
  const found = batchBoundaries(state).filter(b => b > through);
  return found.length ? found[found.length - 1] : null;
}

// ------------------------------------------------------------------ pins (§3.5)

export function activePins(state: RoomState): PinState[] {
  return state.pins.filter(p => p.status === 'active').sort((a, b) => a.sourceSeq - b.sourceSeq);
}

export function pinById(state: RoomState, id: string): PinState | null {
  return state.pins.find(p => p.id === id) ?? null;
}

/**
 * 0.7 r1 (R130, D5): the pin the room start placed on the first host message — the opening
 * topic. Recognized by structure, not by status: sourceSeq is the first host_message, replaces
 * is null, and its pin_changed seq is sourceSeq + 1 (startRoom writes it right after the message).
 * Still returned after it was revoked or replaced (the replacement is a normal pin); null when
 * the record predates automatic pinning. Task packages for the executor and verifier leave it out.
 */
export function openingPin(state: RoomState): PinState | null {
  const first = state.hostMessages[0];
  if (!first) return null;
  return state.pins.find(p => p.sourceSeq === first.seq && p.replaces === null && p.seq === first.seq + 1) ?? null;
}

export function pinSourceText(state: RoomState, pin: PinState): string {
  return state.hostMessages.find(m => m.seq === pin.sourceSeq)?.text ?? '';
}

export function pinnedChars(state: RoomState, pins: readonly PinState[] = activePins(state)): number {
  return pins.reduce((sum, p) => sum + pinSourceText(state, p).length, 0);
}

export function nextPinId(state: RoomState): string {
  return `pin-${state.pins.length + 1}`;
}

// ------------------------------------------------------------------ summary (§3.6)

export function currentSummary(state: RoomState): SummaryRevision | null {
  return state.summaries.length ? state.summaries[state.summaries.length - 1] : null;
}

export function summaryRevision(state: RoomState, revision: number | null | undefined): SummaryRevision | null {
  if (!revision) return null;
  return state.summaries.find(s => s.revision === revision) ?? null;
}

function corrections(state: RoomState, afterRevision: number, throughRevision: number): SummaryRevision[] {
  return state.summaries.filter(s => s.reason === 'correct' && s.revision > afterRevision && s.revision <= throughRevision);
}

// ------------------------------------------------------------------ holdings (§3.4)

export interface Holdings {
  generationSeq: number;
  /** seq → excerpt range, or null when the whole entry went out. */
  delivered: Map<number, [number, number] | null>;
  summary: { revision: number; throughSeq: number } | null;
  pins: Map<string, number>;
  /** Corrections up to this revision have reached the participant. */
  correctedThrough: number;
  /** 0.9 (R231): the last package of this generation that opened it (room line, constraints, rules when `rules`). */
  intro: { seq: number; rules: boolean } | null;
  /** 0.9 (R231): the focus_changed line whose focus reached the participant (0 = none). */
  focusSeq: number;
  /** 0.9 (R234): entries the host withheld from this participant — never sent, not behind on (any generation). */
  withheld: Set<number>;
}

/**
 * What the participant's current session has received: only dispatches Paseo accepted
 * (dispatch_accepted or dispatch_confirmed). `pendingRebuild` also counts the rebuild package
 * queued for this generation, because it always goes out before the task generated after it.
 */
export function holdings(state: RoomState, participantId: string, options: { pendingRebuild?: boolean; agentId?: string | null } = {}): Holdings {
  const p = participant(state, participantId);
  const out: Holdings = { generationSeq: p?.generationSeq ?? 0, delivered: new Map(), summary: null, pins: new Map(), correctedThrough: 0, intro: null, focusSeq: 0, withheld: new Set(p?.withheld ?? []) };
  if (!p) return out;
  // 0.10 (R402/R403): a relay session counts by the session itself — what that agent accepted —
  // because an executor's session can be replaced without a new generation (§4.7 recreate).
  const bySession = options.agentId !== undefined;
  if (bySession && !options.agentId) return out;
  for (const seq of p.dispatches) {
    const d = state.dispatches[seq];
    if (!d?.context) continue;
    if (bySession && d.agentId !== options.agentId) continue;
    // §10.3 (W3): the rebuild package sent to this generation's session belongs to it even when it
    // was queued before the generation began (a context swap queues it, then writes participant_rotated).
    const ownRebuild = d.context.mode === 'rebuild' && d.agentId !== null && d.agentId !== undefined && d.agentId === p.agentId;
    if (!bySession && seq <= out.generationSeq && !ownRebuild) continue;
    const counts = (d.acceptedRecorded && d.phase !== 'superseded') || (options.pendingRebuild && d.context.mode === 'rebuild' && isOpenPhase(d.phase));
    if (!counts) continue;
    const c = d.context;
    for (const item of [...c.raw, ...c.quote]) {
      const had = out.delivered.get(item.seq);
      if (had === undefined || (had !== null && (item.excerpt === null || item.excerpt[1] > had[1]))) out.delivered.set(item.seq, item.excerpt);
    }
    if (c.summary && (!out.summary || c.summary.revision > out.summary.revision)) out.summary = { revision: c.summary.revision, throughSeq: c.summary.through_seq };
    if (c.summary) out.correctedThrough = Math.max(out.correctedThrough, c.summary.revision);
    if (c.summary_correction_from !== null && d.batchId) {
      const batch = state.batches.find(b => b.id === d.batchId);
      out.correctedThrough = Math.max(out.correctedThrough, batch?.frozen?.summary?.revision ?? 0);
    }
    for (const pin of c.pins) out.pins.set(pin.pin_id, Math.max(out.pins.get(pin.pin_id) ?? 0, pin.version));
    for (const change of c.pin_changes) out.pins.set(change.pin_id, Math.max(out.pins.get(change.pin_id) ?? 0, change.version));
    if (c.intro && (!out.intro || seq > out.intro.seq)) out.intro = { seq, rules: c.intro.rules };
    if (typeof c.focus_seq === 'number') out.focusSeq = Math.max(out.focusSeq, c.focus_seq);
  }
  return out;
}

/**
 * 0.9 (R231/R239): does the next package have to open the session generation again? Yes when no
 * package of this generation carried the opening yet, or the CLI compacted its own history after
 * the last one did (a 40% drop of reported usage, folded as introResetSeq).
 */
export function introDue(state: RoomState, participantId: string, held: Holdings): boolean {
  const p = participant(state, participantId);
  if (!held.intro) return true;
  return Boolean(p && p.introResetSeq > held.intro.seq);
}

// ------------------------------------------------------------------ names and lines (§3.11)

export function aliasOf(state: RoomState, participantId: string): string {
  if (participantId === RECORDER_ID) return '记录员';
  const p = participant(state, participantId);
  if (!p) return participantId;
  return contextSettings(state).scrub ? `参与者${p.alias ?? '?'}` : p.label;
}

/** Participant chips in host text are stored as `@{p2}`: the page shows the real name, the package the alias. */
export const MENTION = /@\{(p\d+)\}/g;

export function renderMentions(state: RoomState, text: string, target: 'package' | 'display'): string {
  return text.replace(MENTION, (whole, id: string) => {
    const p = participant(state, id);
    if (!p) return whole;
    return `@${target === 'package' ? aliasOf(state, id) : p.label}`;
  });
}

function normalizePath(file: string): string {
  return file.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** 涉及文件: project-relative, de-duplicated, at most `limit` characters, the rest as「等 N 个」. */
export function filesNote(projectDir: string, files: readonly string[], limit: number): string {
  if (!files.length) return '';
  const root = normalizePath(projectDir).toLowerCase();
  const seen = new Set<string>();
  const list: string[] = [];
  for (const raw of files) {
    const norm = normalizePath(raw);
    const rel = norm.toLowerCase().startsWith(`${root}/`) ? norm.slice(root.length + 1) : norm;
    if (!rel || seen.has(rel.toLowerCase())) continue;
    seen.add(rel.toLowerCase());
    list.push(rel);
  }
  if (!list.length) return '';
  const shown: string[] = [];
  let length = 0;
  for (const item of list) {
    const next = length + (shown.length ? 1 : 0) + item.length;
    if (next > limit) break;
    shown.push(item);
    length = next;
  }
  const rest = list.length - shown.length;
  if (!shown.length) return `等 ${rest} 个`;
  return `${shown.join('、')}${rest ? ` 等 ${rest} 个` : ''}`;
}

function targetsText(state: RoomState, to: readonly string[]): string {
  const everyone = state.participants.every(p => to.includes(p.participant_id));
  return everyone ? '全体' : to.map(id => aliasOf(state, id)).join('、');
}

export function authorHeader(state: RoomState, entry: Entry): string {
  if (entry.kind === 'native') return `（seq ${entry.seq}）${aliasOf(state, entry.author)}的原生会话`;
  if (entry.kind === 'reply') {
    const files = filesNote(state.projectDir, entry.files, contextSettings(state).files_chars);
    return `（seq ${entry.seq}）${aliasOf(state, entry.author)}${files ? `（涉及文件：${files}）` : ''}`;
  }
  if (entry.kind === 'task') return `（seq ${entry.seq}）主持人 → ${targetsText(state, entry.to)}`;
  // 0.7: the dispatch message names the executor session, which has no 参与者 alias.
  if (entry.kind === 'implement') return `（seq ${entry.seq}）主持人派活 → ${entry.to.map(id => participant(state, id)?.label ?? id).join('、')}`;
  if (entry.kind === 'cc') return `（seq ${entry.seq}）主持人抄送 → ${targetsText(state, entry.to)}`;
  return `（seq ${entry.seq}）房间`;
}

interface LineOptions { limit: number | null }

/** One entry as it appears in a package. The source of an active pin is not repeated. */
export function entryLine(state: RoomState, entry: Entry, options: LineOptions): { line: string; excerpt: [number, number] | null } {
  if (entry.native) return nativeLines(state, entry, options.limit, `（seq ${entry.seq}）`);
  const head = authorHeader(state, entry);
  const pin = state.pins.find(p => p.sourceSeq === entry.seq && p.status === 'active');
  if (pin) return { line: `${head}：（seq ${entry.seq} 是房间约束，见上）`, excerpt: null };
  const revoked = state.pins.some(p => p.sourceSeq === entry.seq && p.status === 'revoked');
  const body = entry.kind === 'reply' ? entry.text : renderMentions(state, entry.text, 'package');
  let text = body.trim();
  let excerpt: [number, number] | null = null;
  if (options.limit !== null && text.length > options.limit) {
    excerpt = [0, options.limit];
    text = `${text.slice(0, options.limit)}……（节选前 ${options.limit} 字，全文 ${body.trim().length} 字）`;
  }
  return { line: `${head}：${text}${revoked ? '（该消息曾是约束，已撤销）' : ''}`, excerpt };
}

// ------------------------------------------------------------------ packages (§3.7, §3.13)

export interface BatchSnapshot { cutoffSeq: number; summaryRevision: number | null; pins: PinRef[] }

/** 0.9 (R231) groups of a discussion package: intro · changes · summary/correction · fill · attach · quote · background · host. `constraints`/`raw`/`basis` belong to relay packages. */
export interface PreviewGroup {
  key: 'intro' | 'constraints' | 'changes' | 'summary' | 'correction' | 'fill' | 'attach' | 'raw' | 'quote' | 'background' | 'host' | 'basis'; title: string; count: number; chars: number; items: { seq: number; author: string; excerpt: string }[];
  /** 0.9 (R252): the part of the package this group is, as sent — discussion packages only. */
  text?: string;
  /** 0.9 (R252): host questions (native turns included) a catch-up group carries. */
  rounds?: number;
}

export interface SayRequest {
  state: RoomState;
  participantId: string;
  /** The batch this package serves. */
  batch: { hostSeq: number; mode: AttachMode; quoteSeqs: readonly number[]; ordinal: number; skipSummary?: boolean };
  snapshot: BatchSnapshot;
  /** The role prompt (templates/roles/talker.md). */
  task: string;
  /** Count the generation's queued rebuild package as delivered (the task follows it). */
  pendingRebuild?: boolean;
  /**
   * 0.9 (R239): the session this package goes to has the rules as its system prompt — or will, when
   * it is created for this package. Absent: taken from the current session's participant_created.
   */
  systemPrompt?: boolean;
  /** 0.10 (R401): the task writer's package — the discussion rules, with the relay parts instead of 【主持人】. */
  relay?: WriterStep;
}

/**
 * 0.10 (R401): what a task-writer package adds to the discussion rules. The header opens it; the tail
 * replaces the host's words: the requirements (or one line), the constraints in force restated, the
 * dispatch message and the quoted entries. Those entries (`basisSeqs`) are never caught up and count
 * as given; the restated constraints (`tailPins`, all active but the opening pin) count as held.
 */
export interface WriterStep {
  /** e.g. 「派活 2 · 写任务说明」 — the header reads 【讨论室 · 房间 · 派活 2 · 写任务说明】. */
  title: string;
  basisSeqs: number[];
  tail: string[];
  tailPins: PinState[];
  roleRules: RoleRules | null;
}

export type SayOutcome =
  | { kind: 'package'; text: string; context: DispatchContext; ccSeqs: number[]; groups: PreviewGroup[] }
  | { kind: 'needs_summary'; boundary: number; recentChars: number }
  | { kind: 'over_budget'; reason: 'package_over_budget' | 'summary_over_budget'; chars: number; limit: number };

function snapshotPins(state: RoomState, refs: readonly PinRef[]): PinState[] {
  return refs.map(r => pinById(state, r.pin_id)).filter((p): p is PinState => Boolean(p)).sort((a, b) => a.sourceSeq - b.sourceSeq);
}

export function constraintsPart(state: RoomState, pins: readonly PinState[]): string | null {
  if (!pins.length) return null;
  const lines = pins.map(pin => {
    const m = state.hostMessages.find(x => x.seq === pin.sourceSeq);
    const to = m ? targetsText(state, m.to) : '全体';
    return `（seq ${pin.sourceSeq}）主持人 → ${to}：${renderMentions(state, pinSourceText(state, pin), 'package').trim()}`;
  });
  return ['【房间约束】以下由主持人钉住，只有主持人在讨论室里的操作能改变。', ...lines].join('\n');
}

function pinChanges(state: RoomState, held: Holdings, snapshotActive: readonly PinState[]): DispatchContext['pin_changes'] {
  const out: DispatchContext['pin_changes'] = [];
  for (const [id, version] of held.pins) {
    const pin = pinById(state, id);
    if (!pin || pin.status !== 'revoked' || pin.version <= version) continue;
    if (snapshotActive.some(p => p.id === id)) continue;
    out.push({ pin_id: id, change: pin.replacedBy ? 'replaced' : 'revoked', version: pin.version });
  }
  return out.sort((a, b) => (pinById(state, a.pin_id)?.sourceSeq ?? 0) - (pinById(state, b.pin_id)?.sourceSeq ?? 0));
}

function summaryPart(state: RoomState, revision: SummaryRevision, heldRevision: number | null): string {
  const replaces = heldRevision && heldRevision < revision.revision ? `· 替代你之前收到的第 ${heldRevision} 版` : '';
  const lines = [`【早先对话摘要 · 第 ${revision.revision} 版（覆盖到 seq ${revision.throughSeq}）${replaces}】`];
  if (heldRevision && heldRevision < revision.revision) for (const c of corrections(state, heldRevision, revision.revision)) lines.push(`主持人更正（第 ${c.revision} 版）：${c.note}`);
  lines.push(revision.text.trim());
  return lines.join('\n');
}

function correctionPart(state: RoomState, heldRevision: number, fromRevision: number, current: SummaryRevision): string | null {
  const list = corrections(state, fromRevision, current.revision);
  if (!list.length) return null;
  return [`【摘要更正】你之前收到的早先对话摘要（第 ${heldRevision} 版）有更正，现在是第 ${current.revision} 版：`, ...list.map(c => `主持人更正（第 ${c.revision} 版）：${c.note}`)].join('\n');
}

function joinLength(parts: readonly string[]): number {
  return parts.reduce((sum, part) => sum + part.length, 0) + Math.max(0, parts.length - 1) * 2;
}

function omittedNote(seqs: readonly number[]): string {
  return `（更早的 ${seqs.length} 条对话这次没有附带，seq ${seqs.join('、')}）`;
}

function excerptText(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** Preview lines are for the host: real names, one line. */
function previewExcerpt(state: RoomState, text: string): string {
  return excerptText(renderMentions(state, text, 'display').replace(/\s+/g, ' ').trim(), 60);
}

/**
 * Newest first until the package is full. Returns the lines oldest first, what went out and what
 * did not. `limit` is the per-entry cap (null: whole entries).
 */
function fillRaw(state: RoomState, entries: readonly Entry[], budget: number, limit: number | null, heading: string) {
  const newestFirst = [...entries].sort((a, b) => b.seq - a.seq).map(e => ({ entry: e, ...entryLine(state, e, { limit }) }));
  const chosen: typeof newestFirst = [];
  let linesLength = 0;
  for (let i = 0; i < newestFirst.length; i++) {
    const candidate = newestFirst[i];
    const nextLines = linesLength + (chosen.length ? 1 : 0) + candidate.line.length;
    const rest = newestFirst.slice(i + 1).map(x => x.entry.seq).sort((a, b) => a - b);
    const note = rest.length ? omittedNote(rest).length + 1 : 0;
    if (heading.length + 1 + note + nextLines > budget) break;
    chosen.push(candidate);
    linesLength = nextLines;
  }
  const omitted = newestFirst.slice(chosen.length).map(x => x.entry.seq).sort((a, b) => a - b);
  const oldestFirst = [...chosen].reverse();
  const body = [...(omitted.length ? [omittedNote(omitted)] : []), ...oldestFirst.map(x => x.line)];
  const part = body.length ? [heading, ...body].join('\n') : null;
  return { part: part && part.length <= budget ? part : null, items: oldestFirst, omitted };
}

// ------------------------------------------------------------------ discussion packages (0.9, R231)

export const FILL_HEAD = '（以下是你没看到的讨论，按时间顺序）';
export const ATTACH_HEAD = '（以下是主持人另外请教其他参与者的问答，你没看过）';

/** 0.9 (R234): a conversation entry of a 「问问另一家」 batch — its question or an answer to it. */
export function isConsultEntry(state: RoomState, entry: Entry): boolean {
  if (!entry.batchId) return false;
  const batch = state.batches.find(b => b.id === entry.batchId);
  return Boolean(batch && state.hostMessages.find(m => m.seq === batch.hostSeq)?.consult);
}

/** 0.9 (R234/R235): what a participant is behind on — the entries an automatic package would catch up. */
export interface ThreadPending {
  /** Unseen entries, oldest first: not its own, not a side-by-side answer, not delivered, not withheld, after the summary it holds. */
  entries: Entry[];
  /** Split as the package splits them: 「问问另一家」 entries go into the attach block. */
  fill: Entry[];
  attach: Entry[];
  /** Host questions it has not seen — native-session turns included (R235 lagRounds). */
  rounds: number;
  nativeRounds: number;
  chars: number;
  attachChars: number;
}

export function threadPending(state: RoomState, participantId: string): ThreadPending {
  const held = holdings(state, participantId);
  const entries = conversationEntries(state).filter(e => !isOwnOrShared(state, e, participantId) && !held.delivered.has(e.seq) && !held.withheld.has(e.seq) && e.seq > (held.summary?.throughSeq ?? 0));
  const attach = entries.filter(e => isConsultEntry(state, e));
  const fill = entries.filter(e => !attach.includes(e));
  const nativeRounds = entries.filter(e => e.kind === 'native').length;
  return {
    entries, fill, attach,
    rounds: entries.filter(e => e.kind === 'task').length + nativeRounds, nativeRounds,
    chars: entries.reduce((n, e) => n + e.text.length, 0),
    attachChars: attach.reduce((n, e) => n + e.text.length, 0),
  };
}

/** 0.9 (R235): where a participant stands in the conversation. */
export interface ThreadStatus {
  /**
   * The conversation up to this seq is all known to its current session: delivered in this
   * generation (a rebuild counts for the range it covered), covered by the summary it holds,
   * its own or side-by-side in this generation, or withheld. The timeline's 「X 看到这里」 line
   * sits right after it. 0 = nothing yet.
   */
  seenThrough: number;
  lagRounds: number;
  nativeLagRounds: number;
  lagChars: number;
  /** The opening: whether the next package must carry it, where the rules are, how many active constraints it holds. */
  intro: { due: boolean; rules: 'system_prompt' | 'package' | null; constraints: { active: number; held: number; pending: number } };
}

export function threadStatus(state: RoomState, participantId: string): ThreadStatus {
  const p = participant(state, participantId);
  const held = holdings(state, participantId);
  const pending = threadPending(state, participantId);
  let seenThrough = 0;
  for (const e of conversationEntries(state)) {
    const known = held.delivered.has(e.seq) || held.withheld.has(e.seq) || e.seq <= (held.summary?.throughSeq ?? 0)
      || (e.seq > held.generationSeq && isOwnOrShared(state, e, participantId));
    if (!known) break;
    seenThrough = e.seq;
  }
  const active = activePins(state);
  const heldActive = active.filter(pin => held.pins.has(pin.id)).length;
  return {
    seenThrough,
    lagRounds: pending.rounds,
    nativeLagRounds: pending.nativeRounds,
    lagChars: pending.chars,
    intro: {
      due: introDue(state, participantId, held),
      rules: p?.systemPromptVersion ? 'system_prompt' : held.intro?.rules ? 'package' : null,
      constraints: { active: active.length, held: heldActive, pending: active.length - heldActive },
    },
  };
}

/** 0.9: the room line of the opening — who the participant is, how many are in the room, the focus. */
function roomLine(state: RoomState, participantId: string): string {
  const count = state.participants.filter(p => !p.removed).length;
  const who = contextSettings(state).scrub ? `你是${aliasOf(state, participantId)}` : `你是 ${participant(state, participantId)?.label ?? participantId}`;
  const lines = [`【讨论室 · ${state.shortName}】${who}，房间里有 ${count} 位参与者。`];
  if (state.focus?.text) lines.push(`当前焦点：${state.focus.text}`);
  return lines.join('\n');
}

/** 0.9: the constraints as a participant reads them — whole text, no internal numbers. */
function threadConstraints(state: RoomState, pins: readonly PinState[]): string | null {
  if (!pins.length) return null;
  return ['【房间约束】以下由主持人钉住，只有主持人在讨论室里的操作能改变。', ...pins.map(pin => `- ${renderMentions(state, pinSourceText(state, pin), 'package').trim()}`)].join('\n');
}

function pinExcerpt(state: RoomState, pin: PinState): string {
  return excerptText(renderMentions(state, pinSourceText(state, pin), 'package').replace(/\s+/g, ' ').trim(), 40);
}

/**
 * 0.9 (R231): what changed in the constraints since this participant last got them, said once —
 * revocations and replacements of constraints it held, and the full text of active constraints it
 * never received. `pins` = the new texts that go out (they count as held from then on).
 */
export function threadChanges(state: RoomState, held: Holdings, active: readonly PinState[], withNew: boolean): { text: string | null; pins: PinState[]; changes: DispatchContext['pin_changes'] } {
  const changes = pinChanges(state, held, active);
  const fresh = withNew ? active.filter(pin => !held.pins.has(pin.id)) : [];
  const lines: string[] = [];
  const told = new Set<string>();
  for (const c of changes) {
    const old = pinById(state, c.pin_id)!;
    const by = old.replacedBy ? pinById(state, old.replacedBy) : null;
    if (by && fresh.includes(by)) {
      lines.push(`约束「${pinExcerpt(state, old)}」改为：${renderMentions(state, pinSourceText(state, by), 'package').trim()}`);
      told.add(by.id);
    } else lines.push(by ? `约束「${pinExcerpt(state, old)}」已被替代。` : `约束「${pinExcerpt(state, old)}」已撤销。`);
  }
  for (const pin of fresh) if (!told.has(pin.id)) lines.push(`新增约束：${renderMentions(state, pinSourceText(state, pin), 'package').trim()}`);
  const text = lines.length ? `【约束变更】${lines.length === 1 ? lines[0] : `\n${lines.map(l => `- ${l}`).join('\n')}`}` : null;
  return { text, pins: fresh, changes };
}

/**
 * 0.9 (R238): a native turn as two lines — the host's words and the answer, both marked
 * 「（在原生会话里）」. `limit` cuts the answer (the host's words stay whole unless they alone exceed it).
 */
function nativeLines(state: RoomState, entry: Entry, limit: number | null, prefix = ''): { line: string; excerpt: [number, number] | null } {
  const who = aliasOf(state, entry.author);
  const cut = (text: string) => (limit !== null && text.length > limit ? `${text.slice(0, limit)}……（节选前 ${limit} 字，全文 ${text.length} 字）` : text);
  const host = entry.native!.host.trim();
  const reply = entry.native!.reply.trim();
  const over = limit !== null && (host.length > limit || reply.length > limit);
  return {
    line: `${prefix}（在原生会话里）主持人 → ${who}：${cut(host)}\n${prefix}（在原生会话里）${who}：${cut(reply)}`,
    excerpt: over ? [0, limit!] : null,
  };
}

/** 0.9 (R231): one entry of a catch-up or attach block — author and text, no internal numbers. */
export function threadLine(state: RoomState, entry: Entry, limit: number | null): { line: string; excerpt: [number, number] | null } {
  if (entry.native) return nativeLines(state, entry, limit);
  let head: string;
  if (entry.kind === 'reply') {
    const files = filesNote(state.projectDir, entry.files, contextSettings(state).files_chars);
    head = `${aliasOf(state, entry.author)}${files ? `（涉及文件：${files}）` : ''}`;
  } else if (entry.kind === 'task') head = `主持人 → ${targetsText(state, entry.to)}`;
  else if (entry.kind === 'cc') head = `主持人（抄送 → ${targetsText(state, entry.to)}）`;
  else if (entry.kind === 'implement') head = `主持人派活 → ${entry.to.map(id => participant(state, id)?.label ?? id).join('、')}`;
  else head = '房间';
  if (state.pins.some(p => p.sourceSeq === entry.seq && p.status === 'active')) return { line: `${head}：（这条已钉成房间约束）`, excerpt: null };
  const revoked = state.pins.some(p => p.sourceSeq === entry.seq && p.status === 'revoked');
  const body = (entry.kind === 'reply' ? entry.text : renderMentions(state, entry.text, 'package')).trim();
  let text = body;
  let excerpt: [number, number] | null = null;
  if (limit !== null && body.length > limit) {
    excerpt = [0, limit];
    text = `${body.slice(0, limit)}……（节选前 ${limit} 字，全文 ${body.length} 字）`;
  }
  return { line: `${head}：${text}${revoked ? '（该消息曾是约束，已撤销）' : ''}`, excerpt };
}

/**
 * Newest first until the budget is full, then split into the catch-up block and the attach block
 * (entries of 「问问另一家」 batches), each oldest first. The budget counts both headings and the
 * omission note up front, so the result never outgrows it.
 */
function fillThread(state: RoomState, entries: readonly Entry[], budget: number, limit: number | null) {
  const newestFirst = [...entries].sort((a, b) => b.seq - a.seq).map(e => ({ entry: e, consult: isConsultEntry(state, e), ...threadLine(state, e, limit) }));
  const chosen: typeof newestFirst = [];
  let used = FILL_HEAD.length + ATTACH_HEAD.length + 4;
  for (let i = 0; i < newestFirst.length; i++) {
    const rest = newestFirst.length - i - 1;
    const note = rest ? omittedThreadNote(rest).length + 1 : 0;
    if (used + candidateLength(newestFirst[i].line) + note > budget) break;
    chosen.push(newestFirst[i]);
    used += candidateLength(newestFirst[i].line);
  }
  const omitted = newestFirst.slice(chosen.length).map(x => x.entry.seq).sort((a, b) => a - b);
  const oldestFirst = [...chosen].reverse();
  const fill = oldestFirst.filter(x => !x.consult);
  const attach = oldestFirst.filter(x => x.consult);
  const fillBody = [...(omitted.length ? [omittedThreadNote(omitted.length)] : []), ...fill.map(x => x.line)];
  return {
    fillPart: fillBody.length ? [FILL_HEAD, ...fillBody].join('\n') : null,
    attachPart: attach.length ? [ATTACH_HEAD, ...attach.map(x => x.line)].join('\n') : null,
    fill, attach, items: oldestFirst, omitted,
  };
}

/** 0.9: cc background for a discussion package — a pinned cc was given as a constraint already. */
function threadBackground(state: RoomState, p: ParticipantState): { parts: string[]; ccSeqs: number[] } {
  const parts: string[] = [];
  const ccSeqs: number[] = [];
  for (const seq of p.ccQueue) {
    const m = state.hostMessages.find(x => x.seq === seq);
    if (!m) continue;
    ccSeqs.push(seq);
    const pinned = state.pins.some(x => x.sourceSeq === seq && x.status === 'active');
    parts.push(`【背景 · 主持人】${pinned ? '（这条已钉成房间约束）' : renderMentions(state, m.text, 'package').trim()}`);
  }
  return { parts, ccSeqs };
}

function candidateLength(line: string): number { return line.length + 1; }
function omittedThreadNote(count: number): string { return `（更早的 ${count} 条对话这次没有附带）`; }

/**
 * The package one participant gets for one question. Discussion packages (0.9, R231) carry only the
 * host's words unless something else is due: the opening once per session generation, a
 * constraint change once, the catch-up block, the attach block — in that order, the host's words
 * last and labelled 【主持人】 only when anything precedes them. 0.10 (R401): the task writer's package
 * follows the same rules under its own header, with the relay tail (WriterStep) in place of the
 * host's words; the constraints restated there are not given again in the opening or as changes.
 */
export function sayPackage(req: SayRequest): SayOutcome {
  const { state, participantId, batch, snapshot } = req;
  const writer = req.relay ?? null;
  const settings = contextSettings(state);
  const p = participant(state, participantId);
  if (!p) throw new Error(`没有参与者 ${participantId}`);
  const held = holdings(state, participantId, { pendingRebuild: req.pendingRebuild });
  const pins = snapshotPins(state, snapshot.pins);
  const refs = (list: readonly PinState[]) => list.map(x => ({ pin_id: x.id, version: x.version }));
  const current = summaryRevision(state, snapshot.summaryRevision);
  const T = current?.throughSeq ?? 0;
  const heldRevision = held.summary?.revision ?? null;
  const hostMessage = state.hostMessages.find(m => m.seq === batch.hostSeq);
  const groups: PreviewGroup[] = [];
  const context: DispatchContext = {
    mode: batch.mode, pins: [], pin_changes: [], summary: null,
    summary_correction_from: null, raw: [], quote: [], omitted: [], chars: 0,
  };

  // The opening, or what changed since it: constraints and focus.
  let introText: string | null = null;
  let changesText: string | null = null;
  let focusText: string | null = null;
  const due = introDue(state, participantId, held);
  if (due) {
    const rules = (req.systemPrompt ?? Boolean(p.systemPromptVersion)) ? null : req.task.trim() || null;
    // R401: the writer's tail restates every constraint but the opening pin — the opening keeps only that one.
    const opened = writer ? pins.filter(x => !writer.tailPins.some(t => t.id === x.id)) : pins;
    introText = [rules ? `【讨论室守则】\n${rules}` : null, roomLine(state, participantId), threadConstraints(state, opened)].filter((x): x is string => Boolean(x)).join('\n\n');
    context.intro = { rules: Boolean(rules), pins: refs(writer ? [...opened, ...writer.tailPins] : pins) };
    context.pins = context.intro.pins;
    if (state.focusSeq) context.focus_seq = state.focusSeq;
    groups.push({ key: 'intro', title: '开场信息', count: pins.length, chars: introText.length, items: [], text: introText });
    // After a self-compaction the session may still believe in constraints revoked since: say so once.
    const revoked = threadChanges(state, held, pins, false);
    if (revoked.text) { changesText = revoked.text; context.pin_changes = revoked.changes; }
  } else {
    // R401: a new constraint reaches the writer in the restated list, so only revocations are said here.
    const change = threadChanges(state, held, pins, !writer);
    if (change.text) {
      changesText = change.text;
      context.pins = refs(change.pins);
      context.pin_changes = change.changes;
    }
    if (writer) context.pins = refs(writer.tailPins);
    if (state.focusSeq > held.focusSeq) {
      focusText = state.focus?.text ? `【焦点】当前焦点：${state.focus.text}` : '【焦点】主持人清除了当前焦点。';
      context.focus_seq = state.focusSeq;
    }
  }
  // A focus change rides in the same group, so the groups add up to the package (R252 preview).
  const changeGroup = [changesText, focusText].filter((x): x is string => Boolean(x)).join('\n\n');
  if (changeGroup) groups.push({ key: 'changes', title: changesText && focusText ? '约束与焦点变更' : changesText ? '约束变更' : '焦点变更', count: context.pin_changes.length + context.pins.length + (focusText ? 1 : 0), chars: changeGroup.length, items: [], text: changeGroup });

  const background = threadBackground(state, p);
  if (background.parts.length) groups.push({ key: 'background', title: '抄送给它的背景', count: background.parts.length, chars: joinLength(background.parts), items: background.ccSeqs.map(seq => ({ seq, author: 'host', excerpt: previewExcerpt(state, state.hostMessages.find(m => m.seq === seq)?.text ?? '') })), text: background.parts.join('\n\n') });
  const words = renderMentions(state, hostMessage?.text ?? '', 'package').trim();
  // R401: the writer's header opens its package; its tail stands where the host's words stand.
  const who = contextSettings(state).scrub ? `你是${aliasOf(state, participantId)}。` : `你是 ${p.label}。`;
  const header = writer ? `【讨论室 · ${state.shortName} · ${writer.title}】${due ? '' : who}` : null;
  const last = writer ? writer.tail : [`【主持人】${words}`];
  if (writer) groups.push({ key: 'basis', title: '派活', count: writer.basisSeqs.length, chars: joinLength(writer.tail), items: [], text: writer.tail.join('\n\n') });
  else groups.push({ key: 'host', title: '你的话', count: 1, chars: words.length, items: [], text: words });

  let summaryText: string | null = null;
  let correction: string | null = null;
  let fillPart: string | null = null;
  let attachPart: string | null = null;
  let quotePart: string | null = null;
  const basis = new Set(writer?.basisSeqs ?? []);
  const entries = conversationEntries(state).filter(e => e.seq <= snapshot.cutoffSeq && !basis.has(e.seq));
  const opening = [header, introText, changesText, focusText].filter((x): x is string => Boolean(x));

  if (batch.mode === 'auto') {
    const U = entries.filter(e => !isOwnOrShared(state, e, participantId) && !held.delivered.has(e.seq) && !held.withheld.has(e.seq) && e.seq > (held.summary?.throughSeq ?? 0));
    const early = U.filter(e => e.seq <= T);
    const recent = U.filter(e => e.seq > T);
    if (current && heldRevision !== current.revision && (early.length > 0 || heldRevision !== null)) {
      summaryText = summaryPart(state, current, heldRevision);
      context.summary = { summary_id: current.summaryId, revision: current.revision, through_seq: current.throughSeq };
    }
    // R232: unseen original text up to catchup_chars is caught up whole — no recorder; beyond it the
    // earlier part goes to the recorder first (the existing summary path).
    const recentChars = recent.reduce((sum, e) => sum + e.text.length, 0);
    if (!batch.skipSummary && recentChars > settings.catchup_chars) {
      const boundary = boundaryForWindow(state, T, snapshot.cutoffSeq, settings.catchup_chars);
      if (boundary !== null) return { kind: 'needs_summary', boundary, recentChars };
    }
    const required = [...opening, ...background.parts, ...last];
    const requiredLength = joinLength(required);
    if (requiredLength > settings.package_chars) return { kind: 'over_budget', reason: 'package_over_budget', chars: requiredLength, limit: settings.package_chars };
    const withSummary = summaryText ? requiredLength + 2 + summaryText.length : requiredLength;
    if (withSummary > settings.package_chars) return { kind: 'over_budget', reason: 'summary_over_budget', chars: withSummary, limit: settings.package_chars };
    if (summaryText) groups.push({ key: 'summary', title: `早先对话摘要 · 第 ${current!.revision} 版`, count: 1, chars: summaryText.length, items: [], text: summaryText });
    // R232: whole entries; only one over quote_chars is cut.
    const filled = fillThread(state, recent, settings.package_chars - withSummary - 4, settings.quote_chars);
    fillPart = filled.fillPart;
    attachPart = filled.attachPart;
    context.raw = filled.items.map(x => ({ seq: x.entry.seq, excerpt: x.excerpt }));
    context.omitted = filled.omitted;
    if (filled.fill.length || filled.omitted.length) {
      groups.push({ key: 'fill', title: '补齐背景', count: filled.fill.length, chars: fillPart?.length ?? 0, items: filled.fill.map(x => ({ seq: x.entry.seq, author: x.entry.author, excerpt: previewExcerpt(state, x.entry.text) })), ...(fillPart ? { text: fillPart } : {}), rounds: filled.fill.filter(x => x.entry.kind === 'task' || x.entry.kind === 'native').length });
    }
    if (filled.attach.length) {
      groups.push({ key: 'attach', title: '附带', count: filled.attach.length, chars: attachPart?.length ?? 0, items: filled.attach.map(x => ({ seq: x.entry.seq, author: x.entry.author, excerpt: previewExcerpt(state, x.entry.text) })), ...(attachPart ? { text: attachPart } : {}) });
    }
  } else {
    if (current && heldRevision !== null && heldRevision < current.revision) {
      const from = Math.max(heldRevision, held.correctedThrough);
      correction = correctionPart(state, heldRevision, from, current);
      if (correction) { context.summary_correction_from = heldRevision; groups.push({ key: 'correction', title: '摘要更正', count: 1, chars: correction.length, items: [], text: correction }); }
    }
    const required = [...opening, correction, ...background.parts, ...last].filter((x): x is string => Boolean(x));
    const requiredLength = joinLength(required);
    if (requiredLength > settings.package_chars) return { kind: 'over_budget', reason: 'package_over_budget', chars: requiredLength, limit: settings.package_chars };
    if (batch.mode === 'quote') {
      const quoted = batch.quoteSeqs.map(seq => conversationEntries(state).find(e => e.seq === seq)).filter((e): e is Entry => Boolean(e)).sort((a, b) => a.seq - b.seq);
      const lines = quoted.map(e => ({ entry: e, ...threadLine(state, e, settings.quote_chars) }));
      quotePart = lines.length ? ['【主持人引用的发言】', ...lines.map(x => x.line)].join('\n') : null;
      context.quote = lines.map(x => ({ seq: x.entry.seq, excerpt: x.excerpt }));
      if (quotePart) groups.push({ key: 'quote', title: '引用的发言', count: lines.length, chars: quotePart.length, items: lines.map(x => ({ seq: x.entry.seq, author: x.entry.author, excerpt: previewExcerpt(state, x.entry.text) })), text: quotePart });
      if (quotePart && requiredLength + 2 + quotePart.length > settings.package_chars) return { kind: 'over_budget', reason: 'package_over_budget', chars: requiredLength + 2 + quotePart.length, limit: settings.package_chars };
    }
  }

  const before = [...opening, correction, summaryText, fillPart, attachPart, quotePart, ...background.parts].filter((x): x is string => Boolean(x));
  // R231: a package that is only the host's words is exactly the host's words.
  const text = before.length || writer ? [...before, ...last].join('\n\n') : words;
  if (writer) {
    // R401: the dispatch message and the quoted entries went out whole in the tail.
    context.quote = writer.basisSeqs.map(seq => ({ seq, excerpt: null }));
    if (writer.roleRules) context.role_rules = writer.roleRules;
  }
  context.chars = text.length;
  groups.sort((a, b) => GROUP_ORDER.indexOf(a.key) - GROUP_ORDER.indexOf(b.key));
  return { kind: 'package', text, context, ccSeqs: background.ccSeqs, groups };
}

/** 0.9 (R231): preview groups in the order the parts appear in the package; 0.10 (R401) the writer's tail last. */
const GROUP_ORDER: PreviewGroup['key'][] = ['intro', 'changes', 'correction', 'summary', 'fill', 'attach', 'quote', 'background', 'host', 'basis'];

/** 0.10 (R406): the constraints as the 项目简报 (and a rebuild made from it) states them — verbatim, numbered. */
export function briefConstraints(state: RoomState, pins: readonly PinState[]): string[] {
  return pins.map((pin, i) => `${i + 1}. ${renderMentions(state, pinSourceText(state, pin), 'package').trim()}`);
}

/** 0.10 (R406): the opening question verbatim, mentions as the package shows them. */
export function openingText(state: RoomState, seq: number | null): string | null {
  const m = seq === null ? null : state.hostMessages.find(x => x.seq === seq);
  return m ? renderMentions(state, m.text, 'package').trim() : null;
}

export const REBUILD_HEAD = '【讨论室 · 以下是重建的上下文，不是新的指令】\n不要调用任何工具，不要读写文件，不要执行命令；现在只回复「已读」。';
export const REBUILD_TAIL = '【以上是重建的上下文。下一条消息是当前任务，请等它到达后再作答。不要调用任何工具，不要读写文件，不要执行命令；现在只回复「已读」。】';

/**
 * §3.9 / R55: constraints, the snapshot's summary and every entry after it (the participant's own
 * included), within the package budget. A rebuild that prepares a discussion batch omits that
 * batch's host message — the following package still carries it as 【主持人】.
 */
export function rebuildPackage(state: RoomState, participantId: string, snapshot: BatchSnapshot, serving?: { hostSeq: number } | null, options: { rules?: string | null; brief?: { version: number } | null } = {}): { text: string; context: DispatchContext; messages: number; omitted: number } {
  const settings = contextSettings(state);
  const pins = snapshotPins(state, snapshot.pins);
  const current = summaryRevision(state, snapshot.summaryRevision);
  const count = state.participants.filter(p => !p.removed).length;
  const who = settings.scrub ? `你是${aliasOf(state, participantId)}` : `你是 ${participant(state, participantId)?.label ?? participantId}`;
  // 0.9 (R231): the rebuild is the first package of the new generation — it opens it: the rules
  // (unless the new session has them as its system prompt), the room line with the focus, constraints.
  const rules = options.rules?.trim() ? `【讨论室守则】\n${options.rules.trim()}` : null;
  const intro = [`【讨论室 · ${state.shortName}】${who}。房间里有 ${count} 位参与者。以下是这个房间到目前为止的内容。`, ...(state.focus?.text ? [`当前焦点：${state.focus.text}`] : [])].join('\n');
  // 0.10 (R406): organized from the 项目简报 — its constraints (verbatim, numbered), its opening
  // question and its summary — then the conversation after that summary; `context.brief` says which version.
  const constraints = pins.length ? ['【房间约束】以下由主持人钉住，只有主持人在讨论室里的操作能改变。', ...briefConstraints(state, pins)].join('\n') : null;
  const summaryText = current ? summaryPart(state, current, null) : null;
  const T = current?.throughSeq ?? 0;
  const skip = serving?.hostSeq ?? null;
  // 0.9 (R234): what the host withheld from this participant stays out of its rebuild too.
  const withheld = new Set(participant(state, participantId)?.withheld ?? []);
  // §9.5: the room's first host message always travels with a new generation as 【开场问题】 — after
  // the room line and constraints, before the summary — unless this rebuild's window already has it,
  // the package right after carries it (it is the batch being served), or it is an active constraint.
  const first = state.hostMessages[0] ?? null;
  const openingEligible = Boolean(first && first.seq !== skip && !pins.some(p => p.sourceSeq === first.seq));
  const openingPart = (() => {
    if (!first) return null;
    const body = renderMentions(state, first.text, 'package').trim();
    return `【开场问题】${body.length > settings.quote_chars ? `${body.slice(0, settings.quote_chars)}……（节选前 ${settings.quote_chars} 字，全文 ${body.length} 字）` : body}`;
  })();
  const build = (withOpening: boolean) => {
    const required = [REBUILD_HEAD, rules, intro, constraints, withOpening ? openingPart : null, REBUILD_TAIL].filter((x): x is string => Boolean(x));
    let used = joinLength(required);
    let includeSummary = Boolean(summaryText);
    if (summaryText && used + 2 + summaryText.length > settings.package_chars) includeSummary = false;
    if (includeSummary) used += 2 + summaryText!.length;
    const entries = conversationEntries(state).filter(e => e.seq > (includeSummary ? T : 0) && e.seq <= snapshot.cutoffSeq && e.seq !== skip && !withheld.has(e.seq) && !(withOpening && e.seq === first?.seq));
    const filled = fillRaw(state, entries, settings.package_chars - used - 2, settings.message_chars, '【对话原文】');
    return { includeSummary, filled };
  };
  let withOpening = false;
  let built = build(false);
  if (openingEligible && !built.filled.items.some(x => x.entry.seq === first!.seq)) { withOpening = true; built = build(true); }
  const { includeSummary, filled } = built;
  const openingSeq = withOpening ? first!.seq : null;
  const openingExcerpt: [number, number] | null = withOpening && renderMentions(state, first!.text, 'package').trim().length > settings.quote_chars ? [0, settings.quote_chars] : null;
  const parts = [REBUILD_HEAD, rules, intro, constraints, withOpening ? openingPart : null, includeSummary ? summaryText : null, filled.part, REBUILD_TAIL].filter((x): x is string => Boolean(x));
  const text = parts.join('\n\n');
  const pinRefs = pins.map(x => ({ pin_id: x.id, version: x.version }));
  return {
    text,
    context: {
      mode: 'rebuild', pins: pinRefs, pin_changes: [],
      summary: includeSummary && current ? { summary_id: current.summaryId, revision: current.revision, through_seq: current.throughSeq } : null,
      summary_correction_from: null, raw: filled.items.map(x => ({ seq: x.entry.seq, excerpt: x.excerpt })),
      quote: openingSeq !== null ? [{ seq: openingSeq, excerpt: openingExcerpt }] : [], omitted: filled.omitted, chars: text.length,
      intro: { rules: Boolean(rules), pins: pinRefs },
      ...(state.focusSeq ? { focus_seq: state.focusSeq } : {}),
      ...(options.brief !== undefined ? { brief: options.brief } : {}),
    },
    messages: filled.items.length,
    omitted: filled.omitted.length,
  };
}

// ------------------------------------------------------------------ recorder (§3.10)

export interface RecorderInput {
  shortName: string;
  revision: number;
  previous: { revision: number; throughSeq: number; text: string } | null;
  pins: readonly string[];
  entries: readonly { seq: number; line: string }[];
  fromSeq: number;
  toSeq: number;
  prompt: string;
}

/**
 * The recorder's package is self-contained: it never depends on what its session remembers. 0.10
 * (R404): only the previous summary, the new conversation and the constraints — the requirements
 * are the new session's system prompt when its provider takes one (`prompt` empty then).
 */
export function recorderPackageText(input: RecorderInput): string {
  const parts = [
    `【讨论室 · ${input.shortName} · 记录员 · 写第 ${input.revision} 版摘要】`,
    ...(input.prompt.trim() ? [input.prompt.trim()] : []),
    input.previous
      ? `【上一版摘要 · 第 ${input.previous.revision} 版（覆盖到 seq ${input.previous.throughSeq}）】\n${input.previous.text.trim()}`
      : '【上一版摘要】这是第一版，没有上一版。',
    input.pins.length ? ['【房间约束 · 供理解，不要改写，不要写进摘要】', ...input.pins].join('\n') : '【房间约束 · 供理解，不要改写，不要写进摘要】（没有）',
    [`【本次范围内的对话 · seq ${input.fromSeq}–${input.toSeq}】`, ...input.entries.map(e => e.line)].join('\n'),
  ];
  return parts.join('\n\n');
}

export function recorderInputFor(state: RoomState, toSeq: number, prompt: string): { text: string; fromSeq: number; toSeq: number; inputSeqs: number[]; baseRevision: number | null } {
  const previous = currentSummary(state);
  const from = previous?.throughSeq ?? 0;
  const entries = conversationEntries(state).filter(e => e.seq > from && e.seq <= toSeq);
  const pins = activePins(state).map(pin => {
    const m = state.hostMessages.find(x => x.seq === pin.sourceSeq);
    return `（seq ${pin.sourceSeq}）主持人 → ${m ? targetsText(state, m.to) : '全体'}：${renderMentions(state, pinSourceText(state, pin), 'package').trim()}`;
  });
  const lines = entries.map(e => ({ seq: e.seq, line: entryLine(state, e, { limit: null }).line }));
  const fromSeq = entries.length ? entries[0].seq : from + 1;
  const text = recorderPackageText({ shortName: state.shortName, revision: (previous?.revision ?? 0) + 1, previous: previous ? { revision: previous.revision, throughSeq: previous.throughSeq, text: previous.text } : null, pins, entries: lines, fromSeq, toSeq, prompt });
  return { text, fromSeq, toSeq, inputSeqs: entries.map(e => e.seq), baseRevision: previous?.revision ?? null };
}

export type SummaryCheck =
  | { ok: true; summary: string; doubt: string | null }
  | { ok: false; reason: 'tools_used' | 'missing_block' | 'missing_section' | 'bad_citation' | 'too_long'; detail: string };

function block(text: string, name: string): string | null {
  const start = `<<<${name}>>>`;
  const end = `<<<${name}结束>>>`;
  const endAt = text.lastIndexOf(end);
  if (endAt < 0) return null;
  const startAt = text.lastIndexOf(start, endAt);
  if (startAt < 0) return null;
  return text.slice(startAt + start.length, endAt).trim();
}

/** Every number written after 「seq」, including lists (seq 3、5) and ranges (seq 3–5). */
export function citedSeqs(text: string): number[] {
  const out = new Set<number>();
  for (const m of text.matchAll(/seq\s*((?:\d+(?:\s*(?:[、,，/~～–—-]|到|和|及|与)\s*(?=\d))?)+)/gi)) {
    for (const n of m[1].matchAll(/\d+/g)) out.add(Number(n[0]));
  }
  return [...out].sort((a, b) => a - b);
}

export function sectionsPresent(summary: string): string[] {
  const titles = [...summary.matchAll(/^\s*#{1,6}\s*(?:\d+[.、．]\s*)?(.+?)\s*#*\s*$/gm)].map(m => m[1].replace(/[：:]$/, '').trim());
  return SUMMARY_SECTIONS.filter(name => titles.some(t => t === name));
}

/** §3.10 failure rules, applied mechanically to one recorder reply. */
export function checkSummaryReply(input: { text: string; toolCount: number; inputSeqs: readonly number[]; previousText: string | null; summaryChars: number }): SummaryCheck {
  if (input.toolCount > 0) return { ok: false, reason: 'tools_used', detail: `记录员调用了 ${input.toolCount} 次工具` };
  const summary = block(input.text, '摘要');
  if (!summary) return { ok: false, reason: 'missing_block', detail: '回复里没有完整的 <<<摘要>>> … <<<摘要结束>>> 块，或块是空的' };
  const present = sectionsPresent(summary);
  const missing = SUMMARY_SECTIONS.filter(x => !present.includes(x));
  if (missing.length) return { ok: false, reason: 'missing_section', detail: `缺少：${missing.join('、')}` };
  const allowed = new Set<number>([...input.inputSeqs, ...(input.previousText ? citedSeqs(input.previousText) : [])]);
  const bad = citedSeqs(summary).filter(n => !allowed.has(n));
  if (bad.length) return { ok: false, reason: 'bad_citation', detail: `引用了不在输入里的 seq ${bad.join('、')}` };
  if (summary.length > input.summaryChars) return { ok: false, reason: 'too_long', detail: `摘要 ${summary.length} 字，上限 ${input.summaryChars}` };
  return { ok: true, summary, doubt: block(input.text, '存疑') };
}

export const SUMMARY_FAILURE_LABEL: Record<string, string> = {
  tools_used: '记录员调用了工具', missing_block: '没有摘要块', missing_section: '缺节', bad_citation: '摘要引用了这次范围之外的发言', bad_boundary: '摘要的截止位置已经不在一次提问的结尾', too_long: '摘要超长',
  turn_failed: '记录员回合失败', canceled: '记录员回合被取消', timeout: '记录员超时', unavailable: '记录员不可用',
};

// ------------------------------------------------------------------ who can be asked (§3.12)

/**
 * 0.9 (§10.5.2): a swap the host approved is under way — the recorder writing the summary for it
 * (or the room about to rotate after it), then the new session receiving its rebuild package. Null
 * when no swap is in progress, including after 「暂用旧会话」 (the next attempt comes after a turn).
 */
export function swapProgress(state: RoomState, participantId: string): { phase: 'summary' | 'rebuild'; label: string } | null {
  const p = participant(state, participantId);
  if (!p || p.removed || p.relayId || participantId === RECORDER_ID) return null;
  const rebuilding = p.agentId !== null && p.sessionChangeReason === 'context_swap'
    && p.dispatches.some(seq => { const d = state.dispatches[seq]; return d?.kind === 'rebuild' && isOpenPhase(d.phase) && d.agentId === p.agentId; });
  if (rebuilding) return { phase: 'rebuild', label: '正在给新会话补上下文' };
  const compact = Object.values(state.dispatches).find(d => d.kind === 'compact' && isOpenPhase(d.phase));
  if (compact?.compact?.purpose === 'context_swap' && compact.compact.participant_id === participantId) return { phase: 'summary', label: '正在写摘要' };
  const approved = p.swapApprovedSeq > p.generationSeq && p.contextSwapDeferredSeq < p.swapApprovedSeq
    && !openStops(state).some(s => s.reason === 'context_swap_failed' && s.detail.participant_id === participantId);
  return approved ? { phase: 'summary', label: '正在写摘要' } : null;
}

/**
 * 0.10 r1 (U3): a discussion participant's name in a sentence — its label, and 「（参与者甲）」 after it
 * when another session of the room (a participant, an executor, a verifier session) has the same label.
 */
export function participantName(state: RoomState, participantId: string): string {
  const p = participant(state, participantId);
  if (!p) return participantId;
  const same = [...state.participants, ...state.executors].some(x => x !== p && x.label === p.label);
  return same && p.alias && state.participants.includes(p) ? `${p.label}（参与者${p.alias}）` : p.label;
}

/**
 * 0.10 r1 (W3): how a stop names a session — 「记录员」, 「Codex（派活 2 执行）」, 「Claude（派活 1 验收）」,
 * or a discussion participant's name. A reused executor is named by the dispatch it serves last.
 */
export function sessionWho(state: RoomState, participantId: string): string {
  if (participantId === RECORDER_ID) return '记录员';
  const p = participant(state, participantId);
  if (!p) return participantId;
  if (!state.executors.includes(p)) return participantName(state, participantId);
  const relay = [...state.relays].reverse().find(r => r.executorId === participantId || r.verifier === participantId) ?? null;
  return relay ? `${p.label}（${relay.flow === 'task' ? '派活' : '接力'} ${relay.n} ${p.role === 'verifier' ? '验收' : '执行'}）` : p.label;
}

/**
 * Why this participant cannot be asked now, as the one sentence the host reads — 0.9.1 (R263): it
 * starts with the participant's name and has at most one 「：」, so callers show it as it is.
 */
export function sayBlocker(state: RoomState, participantId: string, liveRunning: boolean): string | null {
  const p = participant(state, participantId);
  // 0.10 r1 (U3): a same-named participant is told apart by its alias; a dispatch's own sessions say which dispatch.
  const name = participantId === RECORDER_ID ? '记录员' : p ? participantName(state, participantId) : participantId;
  if (!p || participantId === RECORDER_ID) return `${name} 不是讨论参与者`;
  if (state.executors.includes(p)) {
    const relay = [...state.relays].reverse().find(r => r.executorId === participantId || r.verifier === participantId);
    if (p.role === 'verifier') return `${name} 是派活 ${relay?.n ?? '?'} 的验收会话，不参与讨论`;
    return `${name} 是派活的执行方，不参与讨论`;
  }
  if (p.removed) return `${name} 已移出房间`;
  if (p.interruptPending) return `${name} 的中断还没确认`;
  // 0.10 r1 (W3): its session could not be created; nothing goes to it until the host retries.
  if (openStops(state).some(s => s.reason === 'create_failed' && s.detail.participant_id === participantId)) return `${name} 的会话建不起来，在提示里点「重试」后再问它`;
  if (openStops(state).some(s => s.reason === 'context_swap_failed' && s.detail.participant_id === participantId)) return `${name} 的上下文换新停住了，先选重试或暂用旧会话`;
  // 0.9 (R236): the room asks before it swaps — this participant waits for the answer.
  if (openStops(state).some(s => s.reason === 'context_swap_suggested' && s.detail.participant_id === participantId)) return `${name} 的换会话提醒还没回答：先继续聊，或换新会话`;
  // §10.5.2: nothing goes to it until the new session has its context.
  const swapping = swapProgress(state, participantId);
  if (swapping) return `${name} 正在换新会话，${swapping.phase === 'summary' ? '写好摘要、补完上下文再问它' : '补完上下文再问它'}`;
  const open = p.dispatches.map(seq => state.dispatches[seq]).filter(d => d && isOpenPhase(d.phase));
  if (open.some(d => d.phase === 'unknown')) return `${name} 的上一条派活待核对`;
  if (open.some(d => d.phase === 'queued')) return `${name} 的上一条还没送达`;
  const relayTurn = open.find(d => d.relayStep);
  if (relayTurn) {
    const task = relayById(state, relayTurn.relayId)?.flow === 'task';
    const what = relayTurn.relayStep === 'sheet' ? (task ? '写任务说明' : '写指令单') : relayTurn.relayStep === 'execute' ? '执行' : '验收';
    return `${name} 正在为${task ? '派活' : '接力'}${what}`;
  }
  if (open.length) return `${name} 还在回答上一个问题`;
  // §4.5, R22: while a relay turn runs, its writer and verifier stay out of the discussion.
  const relay = state.relays.find(r => !r.closed);
  if (relay && (relay.writer === participantId || relay.verifier === participantId)
    && relay.dispatches.some(seq => state.dispatches[seq] && isOpenPhase(state.dispatches[seq].phase))) {
    const noun = relay.flow === 'task' ? '派活' : '接力';
    const writeRole = relay.flow === 'task' ? '写说明的' : '写单人';
    const role = relay.writer === participantId && relay.verifier === participantId ? `${writeRole}和验收方` : relay.writer === participantId ? writeRole : '验收方';
    return `${name} 是${noun} ${relay.n} 的${role}，${noun}回合进行中不能 @`;
  }
  if (state.batches.some(b => !b.frozen && !b.withdrawn && b.to.includes(participantId))) return `${name} 的上一个问题在等摘要更新`;
  if (liveRunning) return `${name} 在 Paseo 里显示正在运行`;
  return null;
}
