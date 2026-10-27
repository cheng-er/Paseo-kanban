// The room as the UI sees it. Built on the server from the state, the template, the
// capability table and the last agents.list; the client renders it and never folds
// events itself. Two shapes: the one room (room-1) and an old record (read only, R4).
import type { CapabilityTable } from './templates.ts';
import { RESUME_LABEL, WRITE_LABEL } from './templates.ts';
import { commitLine, diffCodeStates, diffLines, NOT_COMPARABLE } from './codestate.ts';
import { CONTEXT_SWAP_CONTINUE_LABEL, contextSwapContinuedMessage, contextSwapThreshold, participantStatus, roomActions, roomGuards, shouldKeepUserConfig, STATUS_LABEL, summaryUpdateUnavailable, sayUnavailable, openCompact, tokensExceeded, turnLimit, type ActionView, type LiveStatus, type ParticipantStatus, type RoomGuardView } from './flow.ts';
import { thinkingLabel, type ModelListView } from './models.ts';
import { providerDisplayName } from './provider-policy.ts';
import type { SessionConfig } from './record.ts';
import { clocks, configAt, configEquals, currentDispatch, isOpenPhase, participant, RECORDER_ID, sessions, type BatchState, type DispatchState, type ParticipantState, type RelayState, type RelayStep, type RoomState } from './state.ts';
import {
  defaultVerifier, docText, executorNeverStarted, freshVerifierSpec, parseVerdict, relayDiff, relayDispatches, relayRoleBlocker, relayRound, relaySettlePending, relayStepIndex, relayUnavailable, relativeToProject, reusableExecutor, sheetText, verifyDuringNotice,
  RELAY_OUTCOME_LABEL, RELAY_STEP_LABELS,
} from './relay.ts';
import {
  activePins, batchDispatches, batchStatus, contextSettings, conversationEntries, currentSummary, FOCUS_MAX, holdings, isConsultEntry, isOwn, latestBoundary, openStops,
  pinnedChars, pinSourceText, renderMentions, sayBlocker, sessionWho, SUMMARY_FAILURE_LABEL, swapProgress, threadPending, threadStatus, type BatchStatus, type Entry, type ThreadStatus,
} from './context.ts';

export interface ParticipantView {
  id: string; label: string; alias: string | null; provider: string; model: string | null; mode: string | null; role: string | null;
  write: string; writeLabel: string; resume: string; resumeLabel: string; modeLabel: string; agentId: string | null;
  status: ParticipantStatus; statusLabel: string; live: LiveStatus | null; runMs: number; waitMs: number;
  permission: { name: string; title: string | null } | null; dispatchCount: number; tokens: number; tokensEstimated: boolean;
  rebuilt: boolean; removed: boolean; subscribe: boolean; currentMessageId: string | null; currentKind: string | null;
  context: { used: number; max: number | null; estimated: boolean; rotations: number; threshold: number };
  /** 0.2 (R16): how the session was created, and whether a native reopen may have undone it. */
  userConfig: { skipUserInstructions: boolean; env: string[] } | null; reopenedNatively: boolean; userConfigNotice: string | null;
  keptUserConfig: boolean; keepSkipOnResume: boolean;
  /** room-1 (§3.12): why it cannot be asked now; null when it can. */
  blocker: string | null;
  interruptPending: boolean;
  /** room-1: seqs its current session has received, and how much an automatic package would carry now. */
  delivered: number[];
  unseen: { total: number; early: number; recent: number; summary: boolean };
  summaryRevisionHeld: number | null;
  /** 0.9 (R234): what the next automatic message to it would attach — 「问问另一家」 Q&A it has not seen (withheld ones excluded). */
  attach: { entries: ThreadEntryView[]; chars: number };
  /**
   * 0.9 (R235): where it stands — the 「X 看到这里」 line goes right after `seenThrough`; lag in host
   * questions (native-session turns included) and characters, withheld entries excluded; the
   * opening (rules and constraints given); context usage in tokens and percent of the window.
   */
  thread: ThreadStatus & { context: { used: number; max: number | null; percent: number | null; estimated: boolean } };
  /**
   * 0.8 (R207): the session's config as the host set it — expected values with display labels,
   * what the live defaults resolve to, whether the session already runs them, and whether the
   * host may change them right now (with the reason when not).
   */
  config: {
    model: string | null; modelLabel: string;
    thinking: string | null; thinkingLabel: string;
    mode: string | null; modeLabel: string;
    /** Where each 跟随默认 lands: the provider's default model + the in-effect model's default strength. Null when the list could not be fetched. */
    defaults: { model: string | null; modelLabel: string | null; thinking: string | null; thinkingLabel: string | null } | null;
    applied: SessionConfig | null;
    aligned: boolean;
    /** 「下一次提问起生效」 when a change is still waiting for the next send. */
    pendingNote: string | null;
    /** §8: the expected config was never checked — the model list was unavailable when it was set. */
    unchecked: boolean;
    change: { ok: boolean; reason: string | null };
  };
}

/** 0.9 (R234/R240): one entry a participant is behind on, as the composer lists it. */
export interface ThreadEntryView { seq: number; kind: string; author: string; chars: number; excerpt: string; consult: boolean }

function threadEntryView(state: RoomState, e: Entry): ThreadEntryView {
  const text = renderMentions(state, e.text, 'display').replace(/\s+/g, ' ').trim();
  return { seq: e.seq, kind: e.kind, author: e.author, chars: e.text.length, excerpt: text.length > 60 ? `${text.slice(0, 60)}…` : text, consult: isConsultEntry(state, e) };
}

/** 0.9 (R240): one composer bar — kind, how far behind (rounds, characters) and who; the attach list for 「附带」. */
export interface SendBarView {
  kind: 'fill' | 'attach' | null;
  rounds: number;
  chars: number;
  who: { participantId: string; rounds: number; chars: number }[];
  /** `label` says it the prototype's way: 「你问 Codex 的问题和它的回答」 (or 「…它的独立意见」). */
  attach: { entries: ThreadEntryView[]; chars: number; label: string } | null;
}

function sendBar(state: RoomState, to: readonly string[], single: boolean): SendBarView {
  const who = to.map(pid => ({ pid, pending: threadPending(state, pid) })).filter(x => x.pending.entries.length);
  if (!who.length) return { kind: null, rounds: 0, chars: 0, who: [], attach: null };
  const list = who.map(x => ({ participantId: x.pid, rounds: x.pending.rounds, chars: x.pending.chars }));
  const rounds = list.reduce((n, x) => n + x.rounds, 0);
  const chars = list.reduce((n, x) => n + x.chars, 0);
  const only = who[0].pending;
  if (single && only.entries.length === only.attach.length) {
    return { kind: 'attach', rounds, chars, who: list, attach: { entries: only.attach.map(e => threadEntryView(state, e)), chars: only.attachChars, label: consultLabel(state, only.attach) } };
  }
  return { kind: 'fill', rounds, chars, who: list, attach: null };
}

/** 0.9 (R252): 「你问 Codex 的问题和它的回答」 — who was asked, how many questions, blind answers said as 独立意见. */
function consultLabel(state: RoomState, entries: Entry[]): string {
  const names = new Set<string>();
  let questions = 0;
  let answers = 0;
  let blind = 0;
  for (const e of entries) {
    const batch = e.batchId ? state.batches.find(b => b.id === e.batchId) : null;
    for (const pid of batch?.to ?? []) names.add(participant(state, pid)?.label ?? pid);
    if (e.kind === 'reply') { answers++; if (batch?.mode === 'none') blind++; } else questions++;
  }
  const who = [...names].join('、');
  const them = names.size > 1 ? '它们' : '它';
  const what = answers === 0 ? '' : answers === blind ? `和${them}的独立意见` : `和${them}的回答`;
  return `你问 ${who} 的${questions > 1 ? ` ${questions} 个` : ''}问题${what}`;
}

function modeLabelOf(caps: CapabilityTable | null, p: ParticipantState): string {
  const entry = caps?.entries.find(e => e.provider === p.provider && e.mode === p.mode);
  const label = entry?.label ?? `${caps?.providers[p.provider]?.label ?? providerDisplayName(p.provider)}${p.mode ? ` · ${p.mode}` : ''}`;
  return label.includes(' · ') ? label.split(' · ').slice(1).join(' · ') : (p.mode ?? '无模式');
}

/** 0.8 (R207): a mode id as its capability label says it — the mode part after 「 · 」, or the raw id. */
function modeNameOf(caps: CapabilityTable | null, provider: string, mode: string | null): string {
  const entry = caps?.entries.find(e => e.provider === provider && e.mode === mode);
  const label = entry?.label ?? `${caps?.providers[provider]?.label ?? providerDisplayName(provider)}${mode ? ` · ${mode}` : ''}`;
  return label.includes(' · ') ? label.split(' · ').slice(1).join(' · ') : (mode ?? '无模式');
}

/** 0.8 (R207): model id → its live-list name; null = 跟随默认; an unfetched list shows the raw id. */
function modelNameOf(list: ModelListView | undefined, model: string | null): string {
  if (!model) return '跟随默认';
  return list?.models.find(m => m.id === model)?.name ?? model;
}

/** 0.8 (R207): thinking id → its Chinese label — the list's own label wins, then the shared table. */
function thinkingNameOf(list: ModelListView | undefined, model: string | null, thinking: string | null): string {
  if (!thinking) return '跟随默认';
  const entry = list?.models.find(m => m.id === model) ?? (model === null ? list?.models.find(m => m.id === list.defaultModel) : undefined);
  return entry?.thinking.find(t => t.id === thinking)?.label ?? thinkingLabel(thinking);
}

export interface ConfigTagView { model: string | null; modelLabel: string; thinking: string | null; thinkingLabel: string | null; label: string }

/**
 * 0.8 (R207): 「模型 · 思考」 for a stored config — follow-default resolves against the live list
 * (default model and that model's default strength); an unfetched list shows the raw ids, and a
 * strength-less model tags by its name alone.
 */
function configTag(list: ModelListView | undefined, cfg: SessionConfig | null): ConfigTagView | null {
  if (!cfg) return null;
  const model = cfg.model ?? list?.defaultModel ?? null;
  const entry = list?.models.find(m => m.id === model) ?? null;
  const thinking = cfg.thinking ?? entry?.defaultThinking ?? null;
  const tLabel = thinking ? (entry?.thinking.find(t => t.id === thinking)?.label ?? thinkingLabel(thinking)) : null;
  const mLabel = entry?.name ?? cfg.model ?? '跟随默认';
  return { model: cfg.model, modelLabel: mLabel, thinking: cfg.thinking, thinkingLabel: tLabel, label: tLabel ? `${mLabel} · ${tLabel}` : mLabel };
}

/** 0.8: the one-line config text —「GPT-5.5 · 思考 高」, or just the model when it has no strength. */
function cfgTagText(list: ModelListView | undefined, cfg: SessionConfig | null): string | null {
  const t = configTag(list, cfg);
  return t ? (t.thinkingLabel ? `${t.modelLabel} · 思考 ${t.thinkingLabel}` : t.modelLabel) : null;
}

function participantView(state: RoomState, p: ParticipantState, caps: CapabilityTable | null, live: (agentId: string | null) => LiveStatus | undefined, now: string, models?: Map<string, ModelListView>): ParticipantView {
  const l = live(p.agentId);
  const status = participantStatus(state, p, l, p.resume === 'rebuild' || shouldKeepUserConfig(p, caps, l));
  const d = currentDispatch(state, p.participant_id);
  const c = d ? clocks(d, now) : { runMs: 0, waitMs: 0 };
  const executor = state.executors.includes(p);
  const room = state.protocol !== null && p.participant_id !== RECORDER_ID && !executor;
  const held = room ? holdings(state, p.participant_id) : null;
  const pending = room ? threadPending(state, p.participant_id) : null;
  let unseen = { total: 0, early: 0, recent: 0, summary: false };
  if (room && held && pending) {
    // 0.9: the same entries an automatic package would catch up (side-by-side answers and withheld ones excluded).
    const summary = currentSummary(state);
    const through = summary?.throughSeq ?? 0;
    const early = pending.entries.filter(e => e.seq <= through).length;
    unseen = { total: pending.entries.length, early, recent: pending.entries.length - early, summary: Boolean(summary && held.summary?.revision !== summary.revision && (early > 0 || held.summary !== null)) };
  }
  const status0 = room ? threadStatus(state, p.participant_id) : { seenThrough: 0, lagRounds: 0, nativeLagRounds: 0, lagChars: 0, intro: { due: false, rules: null, constraints: { active: 0, held: 0, pending: 0 } } } as ThreadStatus;
  const used = p.contextUsedTokens ?? 0;
  // 0.8 (R207): expected config with labels. `defaults` says where each 跟随默认 lands —
  // the provider's default model, and the default strength of the model in effect.
  const list = models?.get(p.provider);
  const resolvedModel = p.configExpected.model ?? list?.defaultModel ?? null;
  const resolvedEntry = list?.models.find(m => m.id === resolvedModel) ?? null;
  const defaultModel = list?.defaultModel ?? null;
  const defaultThinking = resolvedEntry?.defaultThinking ?? null;
  const defaults = list && !list.error && defaultModel ? {
    model: defaultModel,
    modelLabel: list.models.find(m => m.id === defaultModel)?.name ?? defaultModel,
    thinking: defaultThinking,
    thinkingLabel: defaultThinking ? (resolvedEntry?.thinking.find(t => t.id === defaultThinking)?.label ?? thinkingLabel(defaultThinking)) : null,
  } : null;
  const aligned = configEquals(p.configExpected, p.configApplied ?? p.configExpected);
  // actConfig's guards, mirrored — the view says why a change would be refused before it is tried.
  const change: ParticipantView['config']['change'] = executor ? { ok: false, reason: '执行方会话的配置不能在这里改' }
    : !state.protocol ? { ok: false, reason: '旧版只读房间' }
    : state.closed ? { ok: false, reason: '房间已结束' }
    : state.finish ? { ok: false, reason: '正在结束房间' }
    : p.removed ? { ok: false, reason: `${p.label} 已移出` }
    : d && isOpenPhase(d.phase) ? { ok: false, reason: '它正在回答，答完再改' }
    : { ok: true, reason: null };
  return {
    id: p.participant_id, label: p.label, alias: p.alias ?? null, provider: p.provider, model: p.model, mode: p.mode, role: p.role,
    write: p.write, writeLabel: WRITE_LABEL[p.write], resume: p.resume, resumeLabel: RESUME_LABEL[p.resume], modeLabel: modeLabelOf(caps, p), agentId: p.agentId,
    // 0.9.1 (R262): between 换新会话 and the new session's first idle it is swapping, not answering.
    status, statusLabel: room && swapProgress(state, p.participant_id) ? '换新会话中' : STATUS_LABEL[status], live: l ?? null, runMs: c.runMs, waitMs: c.waitMs,
    permission: d?.phase === 'waiting' && d.permission ? { name: d.permission.name, title: d.permission.title } : null,
    dispatchCount: p.dispatchCount, tokens: p.tokens + p.tokensEstimated, tokensEstimated: p.usageUnknownTurns > 0, rebuilt: p.rebuilt.length > 0 || p.rotated.length > 0, removed: p.removed,
    context: { used: p.contextUsedTokens ?? 0, max: p.contextMaxTokens, estimated: p.contextEstimated, rotations: p.rotated.length, threshold: contextSwapThreshold(state, p) },
    // Never subscribe to a closed or not-yet-created session: reading its timeline reopens it (F4).
    subscribe: Boolean(p.agentId) && !p.removed && !['closed', 'closed_rebuild', 'not_created'].includes(status) && l !== undefined && l !== 'closed' && l !== 'missing',
    currentMessageId: d && isOpenPhase(d.phase) ? d.messageId : null, currentKind: d?.kind ?? null,
    userConfig: p.userConfig, reopenedNatively: p.reopenedNatively, userConfigNotice: caps?.userConfig[p.provider]?.notice ?? null,
    keptUserConfig: p.sessionChangeReason === 'keep_user_config', keepSkipOnResume: p.userConfig?.skipUserInstructions === true && caps?.userConfig[p.provider]?.nativeResumeKeepsEnv === false,
    blocker: room || executor ? sayBlocker(state, p.participant_id, l === 'running') : null,
    interruptPending: p.interruptPending,
    delivered: held ? [...held.delivered.keys()].sort((a, b) => a - b) : [],
    unseen,
    summaryRevisionHeld: held?.summary?.revision ?? null,
    attach: pending ? { entries: pending.attach.map(e => threadEntryView(state, e)), chars: pending.attachChars } : { entries: [], chars: 0 },
    thread: { ...status0, context: { used, max: p.contextMaxTokens, percent: p.contextMaxTokens ? Math.round((used / p.contextMaxTokens) * 1000) / 10 : null, estimated: p.contextEstimated } },
    config: {
      model: p.configExpected.model, modelLabel: modelNameOf(list, p.configExpected.model),
      thinking: p.configExpected.thinking, thinkingLabel: thinkingNameOf(list, p.configExpected.model, p.configExpected.thinking),
      mode: p.configExpected.mode, modeLabel: modeNameOf(caps, p.provider, p.configExpected.mode),
      defaults,
      applied: p.configApplied,
      aligned,
      pendingNote: aligned ? null : '下一次提问起生效',
      unchecked: p.configUnchecked,
      change,
    },
  };
}

function clip(text: string, max: number): { text: string; truncated: boolean } {
  return text.length > max ? { text: text.slice(0, max), truncated: true } : { text, truncated: false };
}

// ------------------------------------------------------------------ the one room

export interface ReplyView {
  seq: number; ts: string; participantId: string; text: string; truncated: boolean; runMs: number; toolCount: number; files: string[];
  final: { version: number; ts: string } | null; batchId: string | null;
  /** 0.8 (R207): the 「模型 · 思考」 this reply ran with. */
  config: ConfigTagView | null;
  /** 0.9 (R240): 「请教」 for an answer to a filled consult, 「独立意见 · 没看过讨论」 for a blind one. */
  tag: string | null;
}

export interface RecipientView {
  participantId: string; messageId: string | null; phase: string; reply: ReplyView | null;
  delivered: { raw: number; quote: number; summary: number | null; omitted: number; chars: number; changes: number; correction: boolean } | null;
}

export type TimelineItem =
  | { type: 'host'; seq: number; ts: string; kind: 'task' | 'cc' | 'implement'; to: string[]; text: string; truncated: boolean; pinned: { id: string; status: 'active' | 'revoked' } | null;
      /** R134/R120: an implement message carries its dispatch line — 交给谁、新会话或沿用、谁写
       *  说明、谁验收。relayId is null when the dispatch never began (crash between host_message
       *  and relay_started); meta then says 没有发出：派活没有开始，请重新派活. `head` is the
       *  bolded 交给… part; `rest` the remaining role words; quoteSeqs feed the bubble's quote strip. */
      implement: { relayId: string | null; head: string | null; rest: string; meta: string; quoteSeqs: number[] } | null;
      batch: { id: string; status: BatchStatus; mode: string; quoteSeqs: number[]; withdrawnReason: string | null; recipients: RecipientView[] } | null;
      /** 0.9 (R240): 「问问另一家」, the host's 补齐 / 只问这一句 choice, and the tag 「请教 · 补齐了 N 轮」/「请教 · 只问这一句」. */
      consult: boolean; fill: 'fill' | 'blind' | null; tag: string | null;
      /** 0.9 (R251): 「附带了你问 Codex 的问答」 under the bubble when its package carried consult Q&A. */
      attachNote: string | null }
  | { type: 'reply'; seq: number; ts: string; reply: ReplyView }
  /** 0.9 (R238/R240): a turn the host ran in the participant's native session, read back — tagged 「在原生会话里」. */
  | { type: 'native'; seq: number; ts: string; participantId: string; hostText: string; replyText: string; truncated: boolean; tag: string }
  | { type: 'event'; seq: number; ts: string; icon: string; text: string }
  | { type: 'relay'; seq: number; ts: string; relayId: string };

export interface RelayDocView { text: string; truncated: boolean; path: string; rel: string }

/** One pre-0.7 relay as its read-only card shows it. Task relays get a TaskView instead. */
export interface RelayView {
  id: string; n: number; seq: number; ts: string;
  step: RelayStep; at: number;
  pill: { label: string; tone: 'neutral' | 'active' | 'attn' };
  writer: string | null; executor: string; verifier: string; joined: boolean;
  basis: { replySeq: number; version: number } | null; note: string;
  round: number; rework: number; reworkLimit: number;
  sheet: (RelayDocView & { version: number; missing: string[]; confirmed: boolean }) | null;
  rejected: { version: number | null; note: string }[];
  delivery: (RelayDocView & { round: number }) | null;
  report: (RelayDocView & { round: number; passed: boolean | null; headline: string; failures: string[] }) | null;
  files: { changes: { path: string; change: 'added' | 'removed' | 'modified' }[]; note: string | null } | null;
  /** R54: files that changed between verify_before and verify_after of the current round. */
  verifyDuring: { kind: 'changed' | 'incomparable'; text: string } | null;
  turn: { participantId: string; kind: string; phase: string; runMs: number; limitMs: number } | null;
  lockHolder: string | null;
  closed: { outcome: string; label: string; note: string; ts: string; changed: number | null } | null;
  /** R122: every document as one read-only row — 指令单 vN（退回/确认发出）、交付说明、验收报告、改动文件。 */
  docRows: { key: string; title: string; sub: string | null; doc: RelayDocView | null }[];
  line: string;
}

export type TaskSectionState = 'pending' | 'live' | 'done' | 'bad' | 'off';
/** R120: `by`/`elapsedMs`/`chars` let the card compose the board's sub lines (用时 1:20 · 约 900 字). */
export interface TaskSectionView { state: TaskSectionState; sub: string; doc: RelayDocView | null; by: string | null; elapsedMs: number | null; chars: number | null }

/** One 0.7 派活 (R113): roles, the one-line status, and the four sections its card shows. */
export interface TaskView {
  id: string; n: number; seq: number; ts: string;
  /** writer is null for a direct dispatch; executorSession says 新会话 or 沿用派活 N 的会话.
   *  executorTag is the executor's 「模型 · 思考」 line (R204: the card and the dispatch line carry it). */
  roles: { writer: string | null; executor: string; executorSession: string; executorTag: string | null; verifier: string;
    /** 0.10 (R403/R408): a session of its own for this dispatch (「Codex · 新会话」) or a discussion participant (「参与者乙」). */
    verifierSession: 'fresh' | 'participant'; verifierLabel: string };
  status: { label: string; tone: 'neutral' | 'active' | 'attn' };
  sections: {
    spec: TaskSectionView;
    execute: TaskSectionView & { lockHolder: string | null };
    files: TaskSectionView & { changes: { path: string; change: 'added' | 'removed' | 'modified' }[]; note: string | null; headChanged: boolean };
    verify: TaskSectionView & { passed: boolean | null; headline: string | null; duringText: string | null; cases: { title: string; passed: boolean; note: string | null }[];
      /** 0.10 (R403/R408): the report's second line 「是否重跑了用例：是 / 否（原因）」; null when the report has none (0.9 and older). */
      reran: { yes: boolean; text: string } | null };
  };
  /** The live turn driving the current section (for progress display). */
  turn: { participantId: string; kind: string; phase: string; runMs: number; limitMs: number } | null;
  canInterrupt: boolean;
  /** R129: every execution dispatch went unaccepted with no unknown delivery — the executor never began. */
  neverStarted: boolean;
  closedReason: string | null;
  closedLabel: string | null;
  closedAt: string | null;
  closedOutcome: string | null;
  /** Checkpoint two (R214): the closed relay node's seq — the one quotable entry that carries
   *  the verdict (「派活 N …验收未通过」), used by 让执行方改 / 先问问大家. The client's entry map
   *  needs the text too: timeline items do not carry relay nodes, so the card lends it. */
  closedNodeSeq: number | null;
  closedNodeText: string | null;
  line: string;
}

/** R213: one executor session reusableExecutor could return, with the spec it ran. */
export interface ReusableRow { participantId: string; relayId: string; n: number; provider: string; mode: string | null; model: string | null; thinking: string | null }

export interface BannerAction { id: string; label: string; kind: 'primary' | 'secondary' | 'ghost' | 'danger'; payload: Record<string, unknown>; needs?: 'text' | 'note' | 'limit' | 'finish' }
export interface BannerView { key: string; seq: number | null; tone: 'block' | 'notice'; title: string; text: string; participantId: string | null; actions: BannerAction[] }

export interface TalkView {
  kind: 'room';
  roomId: string; shortName: string; projectDir: string; projectName: string; recordDir: string; createdAt: string; closed: string | null;
  /** Checkpoint two (R215): what the close did with the room's sessions — for the session-list note. */
  closedSessions: 'archived' | 'kept' | null;
  lastSeq: number; controlSeq: number; now: string; archivedAt: string | null; loadError: string | null;
  /** False until the first sentence is sent (the room was created but `start` did not go through). */
  started: boolean;
  status: { label: string; tone: 'neutral' | 'active' | 'attn' };
  focus: string | null;
  participants: ParticipantView[];
  recorder: ParticipantView | null;
  timeline: TimelineItem[];
  banners: BannerView[];
  composer: { enabled: boolean; reason: string | null; defaultMode: string; waitingBatch: { id: string; status: BatchStatus; to: string[] } | null };
  /** 0.9 (R233/R240): the current target — a participant id or 'all' — and its label. */
  target: { id: string; label: string };
  /**
   * 0.9 (R234/R240): the bar above the composer. `main` is for a message to the current target:
   * 「附带」 (only ×) when the target is behind only on consult Q&A, otherwise 「补齐」 (补齐背景 /
   * 只问这一句) when any recipient is behind. `consult` is the same for 「问问 X」, per participant.
   */
  sendBars: { main: SendBarView; consult: Record<string, SendBarView> };
  /** 0.9 (R236/R253): open swap suggestions, for the reminder bar. */
  swapHints: { participantId: string; stopSeq: number; used: number; max: number | null; percent: number | null; estimated: boolean }[];
  /** 0.9 (§10.5.2): an approved swap under way — 正在写摘要, then 正在给新会话补上下文; nothing goes to it meanwhile. */
  swapProgress: { participantId: string; phase: 'summary' | 'rebuild'; label: string }[];
  pins: { id: string; sourceSeq: number; text: string; status: 'active' | 'revoked'; version: number; replaces: string | null; replacedBy: string | null; topic: boolean }[];
  summary: {
    current: { revision: number; throughSeq: number; text: string; author: string; reason: string; note: string; ts: string } | null;
    revisions: { revision: number; throughSeq: number; author: string; reason: string; note: string; ts: string }[];
    holdersOld: string[];
    update: { enabled: boolean; reason: string | null; boundary: number | null };
    compacting: { toSeq: number; purpose: string } | null;
  };
  finals: { replySeq: number; version: number; ts: string; unmarked: boolean }[];
  usage: RoomGuardView;
  toc: { seq: number; kind: 'fan' | 'final' | 'summary' | 'relay'; label: string }[];
  files: { label: string; path: string }[];
  actions: ActionView[];
  /** R51: last attempt to copy 结论.md into the project. Null on old rooms and when export was skipped. */
  conclusionExport: { path: string; ok: boolean; error: string | null } | null;
  /** 0.8 (R206/T311): non-blocking hint when sessions could not be archived — the failures stay in Paseo. */
  sessionNotice: string | null;
  /** §4: pre-0.7 relays, read only. 0.7 派活 are in `tasks`. */
  relays: RelayView[];
  /** 0.7: task dispatches in order. */
  tasks: TaskView[];
  executors: ParticipantView[];
  /**
   * 0.8 (R207): every session the room drives, one row per agent id — discussion participants,
   * the recorder and relay executors merged; `relay` says which 派活 an executor session served.
   */
  sessionList: { participantId: string; label: string; role: string; agentId: string; provider: string; relay: number | null; current: boolean; archived: boolean; removed: boolean; statusLabel: string;
    /** Checkpoint two (R215): the session-list row's stats — tokens read and answers given (participant-level). */
    tokens: number; turns: number }[];
  /** R113: everything the composer needs to offer a 派活 (checkpoint two builds the UI). */
  taskStart: {
    enabled: boolean; reason: string | null;
    blockers: Record<string, string | null>;
    /** Capability entries that may write the project, with reuse and ACP info per option. The model list comes from room.models(provider); lastConfig is what the same provider+mode ran last. */
    executorOptions: { provider: string; mode: string | null; label: string; writeLabel: string; acp: boolean; reuse: { relayId: string; n: number; participantId: string } | null; lastConfig: SessionConfig | null }[];
    /** Checkpoint two (R213): every reusable executor session with the spec it ran, so the
     *  composer sheet can match 沿用 against the config being picked right now. */
    reusable: ReusableRow[];
    defaultExecutor: { provider: string; mode: string | null } | null;
    /** Active discussion participants usable as writer or verifier, with why-not per id. */
    candidates: { id: string; label: string; provider: string; blocker: string | null }[];
    defaultVerifier: string | null;
    /**
     * 0.10 (R403/R408): the session of its own a dispatch opens to verify, per executor provider —
     * the other of Claude and Codex, its mode, and whether its commands wait for the host's approval.
     * Null for a provider with no such other one (the host then picks a participant).
     */
    freshVerifiers: Record<string, { provider: string; label: string; mode: string; modeLabel: string; asksToRun: boolean } | null>;
  };
  /**
   * 0.10 (R406/R408): the newest 项目简报 — version, when it was written, where. `text` is the file from
   * its first section on (r1 U2: the page has its own header) and `change` its 「这版改了什么」; both
   * null when the file is missing or no longer matches the record.
   */
  brief: { version: number; ts: string; path: string; change: string | null; text: string | null } | null;
  /** §4.5: shown under the composer until the first question during a 派活, or until the host closes it. */
  taskHint: { key: string; text: string } | null;
  limits: { focusMax: number; pinnedChars: number; pinnedLimit: number; summaryChars: number; askLimit: number; tokenBudget: number; contextSwapThreshold: number };
}

/** 0.10 r1 (U3): a participant in a pick list or a hint — 「Claude · 参与者甲」, spaced like every other 「 · 」. */
export function participantPickLabel(x: { label: string; alias: string | null } | null | undefined): string | null {
  return x ? (x.alias ? `${x.label} · 参与者${x.alias}` : x.label) : null;
}

/** 0.9 (R236): tokens as 万 — 600000 → 「60 万」, 243200 → 「24.32 万」. */
export function wan(n: number): string {
  return `${Number((n / 10000).toFixed(2))} 万`;
}

const BLOCKING_REASONS = new Set(['summary_failed', 'context_swap_failed', 'ask_limit', 'token_limit', 'outcome_unknown', 'key_conflict', 'reopen_failed', 'send_failed', 'project_missing', 'config_apply_failed', 'create_failed']);

function banner(state: RoomState, stop: RoomState['stops'][number]): BannerView {
  const pid = (stop.detail.participant_id as string | undefined) ?? null;
  const who = pid ? (pid === RECORDER_ID ? '记录员' : participant(state, pid)?.label ?? pid) : null;
  const base = { key: `stop-${stop.seq}`, seq: stop.seq, participantId: pid, text: stop.message };
  const ack: BannerAction = { id: 'ack_notice', label: '知道了', kind: 'ghost', payload: { stop_seq: stop.seq } };
  switch (stop.reason) {
    case 'summary_failed': {
      const actions: BannerAction[] = [
        { id: 'summary_write', label: '手写摘要', kind: 'secondary', payload: { stop_seq: stop.seq }, needs: 'text' },
        { id: 'summary_retry', label: '重试一次', kind: 'secondary', payload: { stop_seq: stop.seq } },
        { id: 'summary_skip', label: stop.detail.purpose === 'finish' ? '不更新，直接结束' : '这次不更新摘要', kind: 'primary', payload: { stop_seq: stop.seq } },
      ];
      if (stop.detail.batch_id) actions.push({ id: 'withdraw', label: '撤回这次提问', kind: 'ghost', payload: { batch_id: stop.detail.batch_id } });
      return { ...base, tone: 'block', title: '摘要更新失败', actions };
    }
    case 'context_swap_suggested': {
      // 0.9 (R236): 「Claude 的上下文已用 60%（60 万 / 100 万）」 with the two ways on.
      const used = Number(stop.detail.used_tokens ?? 0);
      const max = typeof stop.detail.max_tokens === 'number' ? stop.detail.max_tokens : null;
      const amount = max ? `${Math.round((used / max) * 100)}%（${wan(used)} / ${wan(max)}）` : `${wan(used)}${stop.detail.estimated ? '（估算）' : ''}`;
      return {
        ...base, tone: 'notice', title: `${who} 的上下文已用 ${amount}`,
        text: '再往上它可能变慢、容易忘掉前面的内容。要不要现在换新会话？',
        actions: [
          { id: 'context_swap_defer', label: '先继续聊', kind: 'secondary', payload: { stop_seq: stop.seq } },
          { id: 'context_swap_now', label: '换新会话，用摘要接上', kind: 'ghost', payload: { stop_seq: stop.seq } },
        ],
      };
    }
    case 'context_swap_failed': return { ...base, tone: 'block', title: `${who} 的上下文换新停住了`, actions: [
      { id: 'context_swap_retry', label: '重试', kind: 'secondary', payload: { stop_seq: stop.seq } },
      { id: 'context_swap_continue', label: CONTEXT_SWAP_CONTINUE_LABEL, kind: 'primary', payload: { stop_seq: stop.seq } },
      { id: 'open_finish', label: '结束房间', kind: 'danger', payload: {}, needs: 'finish' },
    ] };
    case 'ask_limit': return { ...base, tone: 'block', title: '提问到了上限', actions: [{ id: 'raise_limit', label: '提高上限', kind: 'primary', payload: { guard: 'ask_limit' }, needs: 'limit' }] };
    case 'token_limit': return { ...base, tone: 'block', title: 'token 到了预算', actions: [{ id: 'raise_limit', label: '提高预算', kind: 'primary', payload: { guard: 'token_budget' }, needs: 'limit' }] };
    case 'outcome_unknown': return { ...base, tone: 'block', title: `发给 ${who} 的消息待核对`, actions: [
      { id: 'open_agent', label: '打开原生会话', kind: 'ghost', payload: { participantId: pid } },
      { id: 'resend_same', label: '未收到，按原编号重发', kind: 'secondary', payload: { stop_seq: stop.seq } },
      { id: 'confirm_received', label: '已收到，继续等', kind: 'primary', payload: { stop_seq: stop.seq } }] };
    case 'key_conflict': return { ...base, tone: 'block', title: '派活编号冲突', actions: [{ id: 'remove_participant', label: `移出 ${who}`, kind: 'danger', payload: { participantId: pid } }] };
    case 'reopen_failed': return { ...base, tone: 'block', title: `${who} 的会话重开失败`, actions: [
      { id: 'remove_participant', label: '移出', kind: 'ghost', payload: { participantId: pid } },
      { id: 'rebuild_participant', label: '重建上下文', kind: 'primary', payload: { participantId: pid } }] };
    case 'send_failed': return { ...base, tone: 'block', title: `发给 ${who} 的派活连续失败`, actions: [{ id: 'remove_participant', label: '移出', kind: 'ghost', payload: { participantId: pid } }] };
    case 'project_missing': return { ...base, tone: 'block', title: '项目目录不见了', actions: [] };
    // 0.8 (R203/R207): a failed alignment blocks only this participant's next send — retry or revert.
    case 'config_apply_failed': return { ...base, tone: 'block', title: `${who} 的配置没有改成功`, actions: [
      { id: 'config_apply_retry', label: '重试', kind: 'primary', payload: { stop_seq: stop.seq } },
      { id: 'config_apply_revert', label: '改回原来的配置', kind: 'secondary', payload: { stop_seq: stop.seq } }] };
    // 0.10 r1 (W3): 「X 的会话建不起来：错误原文」 — only the host's 重试 tries again.
    case 'create_failed': return { ...base, tone: 'block', title: `${pid ? sessionWho(state, pid) : '会话'} 的会话建不起来`, actions: [
      { id: 'create_retry', label: '重试', kind: 'primary', payload: { stop_seq: stop.seq } }] };
    case 'reopened_abandoned': return { ...base, tone: 'notice', title: '房间已续接', actions: [ack] };
    case 'stop_unconfirmed': return { ...base, tone: stop.detail.blocking === false ? 'notice' : 'block', title: '停止尚未确认，项目仍占用', actions: stop.detail.blocking === false ? [ack] : [] };
    case 'interrupted': {
      const pending = pid ? participant(state, pid)?.interruptPending : false;
      return { ...base, tone: 'block', title: `已中断 ${who}`, actions: pending ? [{ id: 'confirm_interrupt', label: '已确认，继续', kind: 'primary', payload: { participantId: pid } }] : [ack] };
    }
    case 'turn_timeout': {
      const d = pid ? currentDispatch(state, pid) : null;
      const running = d && isOpenPhase(d.phase) && d.messageId === stop.detail.messageId;
      return { ...base, tone: 'notice', title: `${who} 答得比较久`, actions: running ? [ack, { id: 'interrupt', label: '中断', kind: 'danger', payload: { participantId: pid } }] : [ack] };
    }
    default: return { ...base, tone: stop.detail.blocking === false ? 'notice' : 'block', title: ({ package_over_budget: '这次提问没有发出', summary_over_budget: '这次提问没有发出', participant_removed: '参与者已移出', restart_canceled: '回合被重启打断', turn_failed: '回合失败', brief_failed: '项目简报没写进去', handover: stop.detail.claim_seq !== undefined ? '原生会话里有回合在运行' : '你在原生会话里操作了参与者' } as Record<string, string>)[stop.reason] ?? '提示', actions: [ack] };
  }
}

function replyView(state: RoomState, seq: number, displayChars: number, models?: Map<string, ModelListView>): ReplyView | null {
  const r = state.replies.find(x => x.seq === seq);
  if (!r) return null;
  const d = state.dispatches[state.byMessageId[r.messageId]];
  const final = state.finals.find(f => f.replySeq === seq && f.unmarkedSeq === null);
  const c = clip(r.text, displayChars);
  const p = participant(state, r.participantId);
  const host = consultHost(state, d?.batchId ?? null);
  return { seq, ts: r.ts, participantId: r.participantId, text: c.text, truncated: c.truncated, runMs: r.runMs, toolCount: r.toolCount, files: r.files, final: final ? { version: final.version, ts: final.ts } : null, batchId: d?.batchId ?? null,
    config: configTag(p ? models?.get(p.provider) : undefined, p ? configAt(p, seq) : null),
    tag: host ? (host.blind ? '独立意见 · 没看过讨论' : '请教') : null };
}

/** 0.9 (R240): the 「问问另一家」 question a batch serves, and whether it was asked blind (只问这一句). */
function consultHost(state: RoomState, batchId: string | null): { seq: number; blind: boolean } | null {
  const batch = batchId ? state.batches.find(b => b.id === batchId) : null;
  const m = batch ? state.hostMessages.find(x => x.seq === batch.hostSeq) : null;
  if (!batch || !m?.consult) return null;
  return { seq: m.seq, blind: m.fill === 'blind' || batch.mode === 'none' };
}

/** 0.9 (R240): 「请教 · 补齐了 N 轮」 — N counts the host questions (native turns included) its package caught up. */
function consultTag(state: RoomState, batchId: string | null): string | null {
  const host = consultHost(state, batchId);
  if (!host) return null;
  if (host.blind) return '请教 · 只问这一句';
  const batch = state.batches.find(b => b.id === batchId)!;
  const d = batchDispatches(state, batch).filter(x => x.acceptedRecorded || x.phase === 'queued').at(-1);
  const entries = conversationEntries(state);
  const rounds = (d?.context?.raw ?? []).filter(r => { const e = entries.find(x => x.seq === r.seq); return e?.kind === 'task' || e?.kind === 'native'; }).length;
  return rounds ? `请教 · 补齐了 ${rounds} 轮` : '请教';
}

function recipientView(state: RoomState, d: DispatchState | undefined, pid: string, displayChars: number, models?: Map<string, ModelListView>): RecipientView {
  const c = d?.context;
  return {
    participantId: pid, messageId: d?.messageId ?? null, phase: d?.phase ?? 'waiting_summary', reply: d?.replySeq ? replyView(state, d.replySeq, displayChars, models) : null,
    delivered: c ? { raw: c.raw.length, quote: c.quote.length, summary: c.summary?.revision ?? null, omitted: c.omitted.length, chars: c.chars, changes: c.pin_changes.length, correction: c.summary_correction_from !== null } : null,
  };
}

const PHASE_LABEL: Record<string, string> = { queued: '待送达', accepted: '在回答', waiting: '等权限', unknown: '待核对', completed: '已回答', failed: '失败', canceled: '已取消', skipped: '跳过', superseded: '已取代', waiting_summary: '等摘要' };
export { PHASE_LABEL };

/** 「16:49 Kimi 的回答」: where a summary range ends, said without internal numbers (E1). */
function entryAt(state: RoomState, seq: number): string {
  const entry = conversationEntries(state).find(e => e.seq === seq);
  if (!entry) return '最近一次答完的地方';
  const d = new Date(entry.ts);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const who = entry.kind === 'reply' ? `${participant(state, entry.author)?.label ?? entry.author} 的回答` : entry.kind === 'task' ? '你的提问' : entry.kind === 'implement' ? '你的派活' : entry.kind === 'cc' ? '你的抄送' : '接力的进展';
  return `${time} ${who}`;
}

const mmss = (ms: number) => { const sec = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
function relayView(state: RoomState, relay: RelayState, now: string, displayChars: number): RelayView {
  const rel = (file: string) => relativeToProject(state.projectDir, file);
  const doc = (sourceSeq: number, kind: 'sheet' | 'execute' | 'verify', path: string): RelayDocView => ({ ...clip(docText(state, sourceSeq, kind), displayChars), path, rel: rel(path) });
  const round = relayRound(relay);
  const limit = state.settings.guards.rework_limit;
  const last = relay.sheets.at(-1) ?? null;
  // R91: when the recorded sheet text failed the hash check, the card says so instead of showing a body.
  const sheetBad = last ? state.stops.some(x => x.reason === 'sheet_text_mismatch' && x.cleared === null && x.detail.relay_id === relay.id && x.detail.version === last.version) : false;
  const sheet = last ? { ...(sheetBad ? { text: `正文不可用，见文件 ${rel(last.path)}`, truncated: false, path: last.path, rel: rel(last.path) } : { ...clip(sheetText(state, last), displayChars), path: last.path, rel: rel(last.path) }), version: last.version, missing: last.missing, confirmed: relay.confirmed?.version === last.version } : null;
  const delivery = relay.deliveries.at(-1) ?? null;
  const report = relay.reports.at(-1) ?? null;
  const reportText = report ? docText(state, report.sourceSeq, 'verify') : '';
  const verdict = report ? parseVerdict(reportText) : null;
  const diffRound = [...relay.codeStates].reverse().find(c => c.phase === 'verify_before')?.round ?? null;
  let files: RelayView['files'] = null;
  if (diffRound !== null) {
    const diff = relayDiff(relay, diffRound);
    const notes = [diff.comparable ? commitLine(diff) : NOT_COMPARABLE[diff.reason ?? 'missing'], diff.unreadable ? `${diff.unreadable} 个文件无法读取，没有参与比较` : null].filter(Boolean);
    files = { changes: diff.changes, note: notes.length ? notes.join('；') : null };
  }
  const during = verifyDuringNotice(relay, round);
  const verifyDuring = during.kind === 'none' ? null : { kind: during.kind, text: during.text };
  const open = relayDispatches(state, relay).filter(d => isOpenPhase(d.phase)).at(-1) ?? null;
  const turn = open ? { participantId: open.participantId, kind: open.relayStep ?? '', phase: open.phase, runMs: clocks(open, now).runMs, limitMs: turnLimit(state, open) } : null;
  const executor = participant(state, relay.executorId);
  const at = relayStepIndex(relay.step);
  const closedLabel = relay.closed ? RELAY_OUTCOME_LABEL[relay.closed.outcome] ?? relay.closed.outcome : '';
  const pill: RelayView['pill'] = relay.closed
    ? { label: closedLabel, tone: 'neutral' }
    : { label: RELAY_STEP_LABELS[Math.min(at, 4)], tone: 'active' };
  const changed = files && !files.note ? files.changes.length : null;
  const line = relay.closed
    ? [`实施接力 ${relay.n}`, closedLabel, relay.confirmed ? `指令单 v${relay.confirmed.version}` : null, relay.reports.length ? `验收 ${relay.reports.length} 轮` : null, changed !== null ? `改动 ${changed} 个文件` : null].filter(Boolean).join(' · ')
    : `实施接力 ${relay.n} · ${RELAY_STEP_LABELS[Math.min(at, 4)]}`;
  // R122: the read-only card lists every document as one row.
  const docRows: RelayView['docRows'] = [];
  relay.sheets.forEach((s, i) => {
    const confirmedThis = relay.confirmed?.version === s.version;
    const rejectedThis = relay.decisions.some(d => d.gate === 'sheet' && !d.confirmed && (d.version === s.version || d.version === null));
    docRows.push({
      key: `sheet-${i}`, title: `指令单 v${s.version}`, sub: confirmedThis ? '确认发出' : rejectedThis ? '退回' : null,
      doc: { ...clip(sheetText(state, s, relay), displayChars), path: s.path, rel: rel(s.path) },
    });
  });
  relay.deliveries.forEach((d, i) => {
    docRows.push({ key: `delivery-${i}`, title: `交付说明 · 第 ${d.round} 轮`, sub: null, doc: doc(d.sourceSeq, 'execute', d.path) });
  });
  relay.reports.forEach((r, i) => {
    const text = docText(state, r.sourceSeq, 'verify');
    const v = parseVerdict(text);
    docRows.push({ key: `report-${i}`, title: `验收报告 · 第 ${r.round} 轮`, sub: `结论：${v.headline}`, doc: { ...clip(text, displayChars), path: r.path, rel: rel(r.path) } });
  });
  if (files) docRows.push({ key: 'files', title: `改动文件 ${files.note ? '' : `${files.changes.length} 个`}`.trim(), sub: null, doc: null });
  return {
    id: relay.id, n: relay.n, seq: relay.seq, ts: relay.ts, step: relay.step, at, pill,
    writer: relay.writer, executor: relay.executorId, verifier: relay.verifier, joined: executor?.joined ?? false,
    basis: relay.basis, note: relay.note, round, rework: relay.rework, reworkLimit: limit,
    sheet, rejected: relay.decisions.filter(x => x.gate === 'sheet' && !x.confirmed).map(x => ({ version: x.version, note: x.note })),
    delivery: delivery ? { ...doc(delivery.sourceSeq, 'execute', delivery.path), round: delivery.round } : null,
    report: report && verdict ? { ...clip(reportText, displayChars), path: report.path, rel: rel(report.path), round: report.round, passed: verdict.passed, headline: verdict.headline, failures: verdict.failures } : null,
    files, verifyDuring, turn, lockHolder: relay.step === 'execute' && relay.lock.state === 'waiting' ? relay.lock.holderName : null,
    closed: relay.closed ? { outcome: relay.closed.outcome, label: closedLabel, note: relay.closed.note, ts: relay.closed.ts, changed } : null,
    docRows,
    line,
  };
}

/** 0.10 (R403): the report's 「是否重跑了用例：是 / 否（原因）」 line — `text` is what follows the colon. */
export function reportReran(report: string): { yes: boolean; text: string } | null {
  const m = report.match(/^\s*是否重跑了?用例\s*[：:]\s*(.+?)\s*$/m);
  if (!m) return null;
  return { yes: /^是/.test(m[1]), text: m[1] };
}

/** 0.10 (R408): how a task card and the dispatch line name the verifier — 「Codex · 新会话」 or 「参与者乙」. */
export function verifierLabel(state: RoomState, relay: RelayState): string {
  const v = participant(state, relay.verifier);
  if (relay.verifierSession === 'fresh') return `${v?.label ?? relay.verifier} · 新会话`;
  return v?.alias ? `参与者${v.alias}` : v?.label ?? relay.verifier;
}

/** R120: the 「## 用例结果」 list from a verification report, one entry per case. */
function reportCases(report: string): { title: string; passed: boolean; note: string | null }[] {
  let inCases = false;
  const out: { title: string; passed: boolean; note: string | null }[] = [];
  for (const raw of report.split('\n')) {
    const line = raw.trim();
    if (/^#{1,6}\s/.test(line)) { inCases = /用例结果/.test(line); continue; }
    if (!inCases || !line) continue;
    const item = line.replace(/^[-*+]\s*/, '').replace(/^\d+(?:[.)、]\s*|\s+)/, '');
    const m = item.match(/^(.*?)\s*[·：:]\s*(通过|不符|不通过)\s*[：:]?\s*(.*)$/);
    if (m) out.push({ title: m[1].trim(), passed: m[2] === '通过', note: m[3].trim() || null });
  }
  return out;
}

/** 0.7 (R113): a task relay as the card and the room status show it. */
function taskView(state: RoomState, relay: RelayState, now: string, displayChars: number, models?: Map<string, ModelListView>): TaskView {
  const rel = (file: string) => relativeToProject(state.projectDir, file);
  const doc = (sourceSeq: number, kind: 'sheet' | 'execute' | 'verify', path: string): RelayDocView => ({ ...clip(docText(state, sourceSeq, kind, relay), displayChars), path, rel: rel(path) });
  const spec = relay.sheets.at(-1) ?? null;
  const delivery = relay.deliveries.at(-1) ?? null;
  const report = relay.reports.at(-1) ?? null;
  const reportText = report ? docText(state, report.sourceSeq, 'verify', relay) : '';
  const verdict = report ? parseVerdict(reportText) : null;
  const diffRound = [...relay.codeStates].reverse().find(c => c.phase === 'verify_before')?.round ?? null;
  const diff = diffRound !== null ? relayDiff(relay, diffRound) : null;
  const during = verifyDuringNotice(relay, relayRound(relay));
  const open = relayDispatches(state, relay).filter(d => isOpenPhase(d.phase)).at(-1) ?? null;
  const turn = open ? { participantId: open.participantId, kind: open.relayStep ?? '', phase: open.phase, runMs: clocks(open, now).runMs, limitMs: turnLimit(state, open) } : null;
  const executor = participant(state, relay.executorId);
  const closedLabel = relay.closed ? RELAY_OUTCOME_LABEL[relay.closed.outcome] ?? relay.closed.outcome : null;
  // relay.step reads 'closed' once relay_closed lands; the failed step is the one with no document.
  const failedStep = relay.closed?.outcome === 'failed'
    ? (!spec && relay.writer ? 'sheet' : !delivery ? 'execute' : 'verify')
    : null;
  const sec = (state_: TaskSectionState, sub: string, docv: RelayDocView | null = null, extra: Partial<Pick<TaskSectionView, 'by' | 'elapsedMs' | 'chars'>> = {}): TaskSectionView =>
    ({ state: state_, sub, doc: docv, by: extra.by ?? null, elapsedMs: extra.elapsedMs ?? null, chars: extra.chars ?? null });
  const doneDispatch = (kind: 'sheet' | 'execute' | 'verify') => relayDispatches(state, relay, kind).filter(d => d.phase === 'completed').at(-1) ?? null;
  const liveSub = turn ? `${participant(state, turn.participantId)?.label ?? turn.participantId} · 用时 ${mmss(turn.runMs)}` : '';
  const specTurn = spec ? doneDispatch('sheet') : null;
  const specSection: TaskSectionView = !relay.writer ? sec('off', '没有写说明')
    : spec ? sec('done', '已落盘', doc(spec.sourceSeq, 'sheet', spec.path), { by: participant(state, relay.writer)?.label ?? relay.writer, elapsedMs: specTurn?.runMs ?? null, chars: sheetText(state, spec, relay).trim().length })
      : failedStep === 'sheet' ? sec('bad', relay.closed?.reason ?? '', null, { by: participant(state, relay.writer)?.label ?? relay.writer })
        : relay.step === 'sheet' ? sec('live', liveSub || '准备中')
          : sec('pending', '');
  const lockHolder = relay.step === 'execute' && relay.lock.state === 'waiting' ? relay.lock.holderName : null;
  const execTurn = delivery ? doneDispatch('execute') : null;
  const execLabel = executor?.label ?? relay.executorId;
  const executeSection: TaskView['sections']['execute'] = {
    ...delivery ? sec('done', '已落盘', doc(delivery.sourceSeq, 'execute', delivery.path), { by: execLabel, elapsedMs: execTurn?.runMs ?? null, chars: docText(state, delivery.sourceSeq, 'execute', relay).trim().length })
      : failedStep === 'execute' ? sec('bad', relay.closed?.reason ?? '', null, { by: execLabel })
        : relay.step === 'execute' ? sec('live', lockHolder ? `等项目空闲 · ${lockHolder}` : liveSub || '准备中')
          : sec('pending', ''),
    lockHolder,
  };
  // R129: a closed task whose executor never started says so instead of a file comparison.
  const neverStarted = Boolean(relay.closed) && executorNeverStarted(state, relay);
  const filesSection: TaskView['sections']['files'] = {
    ...(neverStarted ? sec('off', '执行方没有开始') : diff && diff.comparable ? sec('done', diff.changes.length ? `改动 ${diff.changes.length} 个文件` : '没有文件变化') : diff ? sec('bad', NOT_COMPARABLE[diff.reason ?? 'missing']) : sec('pending', '')),
    changes: diff?.comparable ? diff.changes : [],
    note: diff ? [diff.comparable ? commitLine(diff) : NOT_COMPARABLE[diff.reason ?? 'missing'], diff.unreadable ? `${diff.unreadable} 个文件无法读取，没有参与比较` : null].filter(Boolean).join('；') || null : null,
    headChanged: diff?.comparable ? diff.headChanged : false,
  };
  const verifyTurn = report ? doneDispatch('verify') : null;
  const verifySection: TaskView['sections']['verify'] = {
    ...(report && verdict ? sec('done', verdict.headline, { ...clip(reportText, displayChars), path: report.path, rel: rel(report.path) }, { by: participant(state, relay.verifier)?.label ?? relay.verifier, elapsedMs: verifyTurn?.runMs ?? null, chars: reportText.trim().length })
      : failedStep === 'verify' ? sec('bad', relay.closed?.reason ?? '', null, { by: participant(state, relay.verifier)?.label ?? relay.verifier })
        : relay.step === 'verify' ? sec('live', liveSub || '准备中')
          : sec('pending', '')),
    passed: verdict?.passed ?? null, headline: verdict?.headline ?? null,
    duringText: during.kind === 'none' ? null : during.text,
    cases: report ? reportCases(reportText) : [],
    reran: report ? reportReran(reportText) : null,
  };
  const status: TaskView['status'] = relay.closed
    ? {
      label: relay.closed.outcome === 'completed' ? `已完成 · ${relay.closed.verdict?.passed === true ? '验收通过' : relay.closed.verdict?.passed === false ? `${relay.closed.verdict.failures} 项不符` : '结论不明'}` : closedLabel ?? relay.closed.outcome,
      tone: relay.closed.outcome === 'completed' ? (relay.closed.verdict?.passed === false ? 'attn' : 'active') : relay.closed.outcome === 'failed' ? 'attn' : 'neutral',
    }
    : relaySettlePending(state, relay) ? { label: '正在停止…', tone: 'attn' }
      : relay.step === 'sheet' ? { label: `写说明中${turn ? ` · ${mmss(turn.runMs)}` : ''}`, tone: 'active' }
      : relay.step === 'verify' ? { label: `验收中${turn ? ` · ${mmss(turn.runMs)}` : ''}`, tone: 'active' }
        : relay.lock.state === 'waiting' ? { label: `等项目空闲${relay.lock.holderName ? ` · 占用：${relay.lock.holderName}` : ''}`, tone: 'neutral' }
          : { label: `执行中${turn ? ` · ${mmss(turn.runMs)}` : ''}`, tone: 'active' };
  const changed = diff && diff.comparable ? diff.changes.length : null;
  const line = relay.closed
    ? [`派活 ${relay.n}`, status.label, changed !== null ? `改动 ${changed} 个文件` : null].filter(Boolean).join(' · ')
    : `派活 ${relay.n} · ${status.label}`;
  return {
    id: relay.id, n: relay.n, seq: relay.seq, ts: relay.ts,
    roles: {
      writer: relay.writer, executor: relay.executorId,
      executorSession: relay.reusedFrom ? `沿用派活 ${relayByIdN(state, relay.reusedFrom)} 的会话` : '新会话',
      executorTag: executor && (executor.configExpected.model !== null || executor.configExpected.thinking !== null)
        ? cfgTagText(models?.get(executor.provider), executor.configExpected) : null,
      verifier: relay.verifier, verifierSession: relay.verifierSession, verifierLabel: verifierLabel(state, relay),
    },
    status,
    sections: { spec: specSection, execute: executeSection, files: filesSection, verify: verifySection },
    turn,
    canInterrupt: !relay.closed && !state.closed,
    neverStarted,
    closedReason: relay.closed?.reason ?? null,
    closedLabel,
    closedAt: relay.closed?.ts ?? null,
    closedOutcome: relay.closed?.outcome ?? null,
    closedNodeSeq: relay.nodes.find(n => n.node === 'closed')?.seq ?? null,
    closedNodeText: relay.nodes.find(n => n.node === 'closed')?.text ?? null,
    line,
  };
}

function relayByIdN(state: RoomState, id: string): number | string {
  return state.relays.find(r => r.id === id)?.n ?? id;
}

/** 0.9 (R251): the consult Q&A a batch's packages carried (attach block), said the prototype's way. */
function attachNote(state: RoomState, batch: BatchState): string | null {
  const entries = conversationEntries(state);
  const consultees = new Set<string>();
  let answers = 0;
  let blind = 0;
  for (const d of batchDispatches(state, batch)) {
    if (d.phase === 'superseded' || !d.context) continue;
    for (const r of d.context.raw) {
      const e = entries.find(x => x.seq === r.seq);
      if (!e || !isConsultEntry(state, e)) continue;
      const b = e.batchId ? state.batches.find(x => x.id === e.batchId) : null;
      if (e.kind === 'reply') { answers++; if (b?.mode === 'none') blind++; }
      for (const pid of b?.to ?? []) consultees.add(participant(state, pid)?.label ?? pid);
    }
  }
  if (!consultees.size) return null;
  const names = [...consultees].join('、');
  return answers && blind === answers ? `附带了你问 ${names} 的问题和它的独立意见` : `附带了你问 ${names} 的问答`;
}

/** R134/R120: the dispatch line under an implement message — 交给 Codex（新会话）· Claude 先写
 *  说明 · Claude 验收; or the not-sent line when no relay_started ever pointed at the message. */
function implementMeta(state: RoomState, hostSeq: number, models?: Map<string, ModelListView>): { relayId: string | null; head: string | null; rest: string; meta: string; quoteSeqs: number[] } {
  const relay = state.relays.find(r => r.hostSeq === hostSeq);
  if (!relay) return { relayId: null, head: null, rest: '', meta: '没有发出：派活没有开始，请重新派活', quoteSeqs: [] };
  const label = (id: string | null) => (id ? participant(state, id)?.label ?? id : null);
  const session = relay.reusedFrom ? `沿用派活 ${relayByIdN(state, relay.reusedFrom)} 的会话` : '新会话';
  // 0.8 (R204, 原型实施行): a fresh executor's parens carry its「模型 · 思考」; a reused session speaks for itself.
  const exec = participant(state, relay.executorId);
  const picked = Boolean(exec?.configExpected.model || exec?.configExpected.thinking);
  const tag = relay.reusedFrom || !picked ? null : cfgTagText(exec ? models?.get(exec.provider) : undefined, exec?.configExpected ?? null);
  const head = `交给 ${label(relay.executorId) ?? relay.executorId}（${[session, tag].filter(Boolean).join(' · ')}）`;
  // 0.10 (R408): a verifier session of its own says so — 「Claude（新会话）验收」.
  const verifierWho = relay.verifierSession === 'fresh' ? `${label(relay.verifier)}（新会话）` : label(relay.verifier);
  const rest = [...(relay.writer ? [`${label(relay.writer)} 先写说明`] : []), `${verifierWho} 验收`].join(' · ');
  return { relayId: relay.id, head, rest, meta: [head, rest].filter(Boolean).join(' · '), quoteSeqs: relay.quoteSeqs };
}

export function buildTalkView(state: RoomState, caps: CapabilityTable | null, live: (agentId: string | null) => LiveStatus | undefined, now: string, displayChars: number, models?: Map<string, ModelListView>): TalkView {
  const settings = contextSettings(state);
  const participants = state.participants.map(p => participantView(state, p, caps, live, now, models));
  const recorder = state.recorder ? participantView(state, state.recorder, caps, live, now, models) : null;
  const display = (text: string) => renderMentions(state, text, 'display');
  const timeline: TimelineItem[] = [];
  const grouped = new Set<number>();
  for (const m of state.hostMessages) {
    const batch = state.batches.find(b => b.hostSeq === m.seq) ?? null;
    const pin = state.pins.filter(p => p.sourceSeq === m.seq).sort((a, b) => b.seq - a.seq)[0];
    let batchView: Extract<TimelineItem, { type: 'host' }>['batch'] = null;
    if (batch) {
      const says = batchDispatches(state, batch);
      const recipients = batch.to.map(pid => recipientView(state, says.filter(d => d.participantId === pid).sort((a, b) => b.seq - a.seq)[0], pid, displayChars, models));
      // Several recipients answer side by side inside the question's card; a single answer stays in the flow.
      if (batch.to.length > 1) for (const r of recipients) if (r.reply) grouped.add(r.reply.seq);
      batchView = { id: batch.id, status: batchStatus(state, batch), mode: batch.mode, quoteSeqs: batch.quoteSeqs, withdrawnReason: batch.withdrawn?.reason ?? null, recipients };
    }
    const c = clip(display(m.text), displayChars);
    const implement = m.kind === 'implement' ? implementMeta(state, m.seq, models) : null;
    timeline.push({ type: 'host', seq: m.seq, ts: m.ts, kind: m.kind, to: m.to, text: c.text, truncated: c.truncated, pinned: pin ? { id: pin.id, status: pin.status } : null, implement, batch: batchView,
      consult: m.consult === true, fill: m.fill ?? null, tag: batch ? consultTag(state, batch.id) : null, attachNote: batch ? attachNote(state, batch) : null });
  }
  for (const r of state.replies) {
    const d = state.dispatches[state.byMessageId[r.messageId]];
    if (!d || d.kind !== 'say' || grouped.has(r.seq)) continue;
    const v = replyView(state, r.seq, displayChars, models);
    if (v) timeline.push({ type: 'reply', seq: r.seq, ts: r.ts, reply: v });
  }
  const label = (id: string) => participant(state, id)?.label ?? id;
  const ev = (seq: number, ts: string, icon: string, text: string) => timeline.push({ type: 'event', seq, ts, icon, text });
  // 0.9 (R238): native turns read back, and the ones that could not be.
  for (const n of state.nativeTurns) {
    const reply = clip(n.replyText, displayChars);
    timeline.push({ type: 'native', seq: n.seq, ts: n.ts, participantId: n.participantId, hostText: clip(n.hostText, displayChars).text, replyText: reply.text, truncated: reply.truncated, tag: '在原生会话里' });
  }
  for (const m of state.nativeMissed) ev(m.seq, m.ts, 'CircleAlert', `${label(m.participantId)} 原生会话里的这一轮没能收进讨论室：${m.reason}`);
  const firstSeq = state.hostMessages[0]?.seq;
  for (const pin of state.pins) {
    const autoTopic = pin.sourceSeq === firstSeq && pin.seq === pin.sourceSeq + 1;
    const excerpt = (text: string) => { const one = display(text).replace(/\s+/g, ' ').trim(); return one.length > 24 ? `${one.slice(0, 24)}…` : one; };
    if (pin.replaces) ev(pin.seq, '', 'Pin', `你用「${excerpt(pinSourceText(state, pin))}」替代了之前的约束，收过旧约束的人下次会被告知`);
    else if (!autoTopic) ev(pin.seq, '', 'Pin', `你把「${excerpt(pinSourceText(state, pin))}」钉成了约束`);
    if (pin.status === 'revoked' && !pin.replacedBy) ev(pin.changedSeq, '', 'PinOff', `你撤销了约束「${excerpt(pinSourceText(state, pin))}」，收过它的人下次会被告知`);
  }
  for (const s of state.summaries) ev(s.seq, s.ts, 'NotebookPen', s.reason === 'correct' ? `你更正了摘要，现在是第 ${s.revision} 版` : `${s.author === 'host' ? '你手写了' : '记录员写好了'}摘要第 ${s.revision} 版`);
  for (const f of state.summaryFailures.filter(x => x.reason !== 'base_changed')) ev(f.seq, f.ts, 'CircleAlert', `摘要更新失败：${SUMMARY_FAILURE_LABEL[f.reason] ?? f.reason}`);
  for (const stop of state.stops.filter(x => x.reason === 'context_swap_failed' && x.cleared !== null && x.clearedAction === 'context_swap_continue')) {
    ev(stop.cleared!, '', 'RotateCcw', contextSwapContinuedMessage(label(String(stop.detail.participant_id ?? ''))));
  }
  // 0.9 (R236): the host's answer to a swap suggestion.
  for (const stop of state.stops.filter(x => x.reason === 'context_swap_suggested' && x.cleared !== null)) {
    const who = label(String(stop.detail.participant_id ?? ''));
    if (stop.clearedAction === 'context_swap_defer') ev(stop.cleared!, '', 'Clock', `你让 ${who} 先继续聊，用量再涨 10 个百分点会再问`);
    if (stop.clearedAction === 'context_swap_now') ev(stop.cleared!, '', 'RotateCcw', `你让 ${who} 换新会话，先更新摘要再接上`);
  }
  for (const f of state.finals) {
    ev(f.seq, f.ts, 'BadgeCheck', `你把 ${label(state.replies.find(r => r.seq === f.replySeq)?.participantId ?? '')} 的回复标为最终版本 v${f.version}`);
    if (f.unmarkedSeq !== null) ev(f.unmarkedSeq, '', 'BadgeX', `你取消了最终版本 v${f.version}`);
  }
  for (const x of state.limitRaises) ev(x.seq, x.ts, 'ArrowUpCircle', `你把${x.guard === 'ask_limit' ? '提问上限' : 'token 预算'}从 ${x.from} 提高到 ${x.to}：${x.note}`);
  for (const b of state.batches.filter(x => x.withdrawn)) ev(b.withdrawn!.seq, '', 'Undo2', b.withdrawn!.reason === 'host' ? '你撤回了这次提问，没有发出' : '这次提问没有发出：包超过整包上限');
  for (const p of state.participants) for (const r of p.rebuilt) ev(r.seq, '', 'RotateCcw', `${p.label} 的会话换了新的，已重建上下文`);
  // 0.9 (§9.1): the CLI compacted its own history — the next message re-opens with the room line and constraints.
  for (const p of state.participants) for (const c of p.compactions) ev(c.seq, c.ts, 'Shrink', `${p.label} 的会话自己压缩过上下文${c.trigger === 'manual' ? '（手动）' : c.trigger === 'auto' ? '（自动）' : ''}，下一条消息会重新带上开场信息`);
  // 0.10 r1 (W2): a reused executor session that compacted is given everything again on its next dispatch.
  for (const p of state.executors.filter(x => x.role !== 'verifier')) for (const c of p.compactions) ev(c.seq, c.ts, 'Shrink', `${p.label}（派活执行）的会话自己压缩过上下文${c.trigger === 'manual' ? '（手动）' : c.trigger === 'auto' ? '（自动）' : ''}，下次派活给它时会重新给齐约束、项目目录和项目说明`);
  // 0.8 (R207): a config change is a system line — what it became, what it was, and that the
  // next question picks it up (a failed alignment is a blocking banner instead).
  for (const p of sessions(state)) for (const c of p.configChanges) {
    const now_ = configTag(models?.get(p.provider), c.config);
    const old = configTag(models?.get(p.provider), c.previous);
    const nowText = now_ ? (now_.thinkingLabel ? `${now_.modelLabel} · 思考 ${now_.thinkingLabel}` : now_.modelLabel) : '跟随默认';
    const oldText = old ? (old.thinkingLabel ? `${old.modelLabel} · ${old.thinkingLabel}` : old.modelLabel) : '跟随默认';
    const modePart = c.config.mode !== c.previous.mode ? `，权限改为 ${modeNameOf(caps, p.provider, c.config.mode)}` : '';
    ev(c.seq, c.ts, 'Settings2', `你把 ${p.label} 改为 ${nowText}（原来是 ${oldText}）${modePart}，下一次提问起生效`);
  }
  if (state.finish && !state.closed) ev(state.finish.seq, '', 'Hourglass', state.finish.outcome === 'abandoned' ? '你要放弃房间' : state.finish.finalSummary ? '你要结束房间，记录员先更新摘要' : '你要结束房间');
  for (const x of state.reopens) {
    ev(x.closeSeq, x.closedAt, x.previousOutcome === 'abandoned' ? 'CircleX' : 'CircleCheck', x.previousOutcome === 'abandoned' ? '你放弃了这个房间' : `你结束了房间${x.previousFinishNote ? `：${x.previousFinishNote}` : ''}`);
    ev(x.reopenSeq, x.reopenedAt, 'RotateCcw', `房间已续接${x.note ? ` · ${x.note}` : ''}`);
  }
  if (state.closed) ev(state.closed.seq, state.closed.ts, state.closed.outcome === 'abandoned' ? 'CircleX' : 'CircleCheck', state.closed.outcome === 'abandoned' ? '你放弃了这个房间' : `你结束了房间${state.finish?.note ? `：${state.finish.note}` : ''}`);
  const relays = state.relays.filter(r => r.flow !== 'task').map(r => relayView(state, r, now, displayChars));
  const tasks = state.relays.filter(r => r.flow === 'task').map(r => taskView(state, r, now, displayChars, models));
  for (const r of [...relays.map(x => ({ seq: x.seq, ts: x.ts, id: x.id, joined: x.joined, executor: x.executor })), ...tasks.map(x => ({ seq: x.seq, ts: x.ts, id: x.id, joined: false, executor: x.roles.executor }))].sort((a, b) => a.seq - b.seq)) {
    if (r.joined) ev(r.seq, r.ts, 'UserPlus', `${label(r.executor)} · 执行 临时加入房间`);
    timeline.push({ type: 'relay', seq: r.seq, ts: r.ts, relayId: r.id });
  }
  const executors = state.executors.map(p => participantView(state, p, caps, live, now, models));
  const compact = openCompact(state);
  if (compact?.compact) ev(compact.seq, compact.queuedAt, 'LoaderCircle', `记录员正在更新摘要 · 写到 ${entryAt(state, compact.compact.to_seq)}`);
  timeline.sort((a, b) => a.seq - b.seq);

  const banners: BannerView[] = [];
  for (const x of executors) if (x.permission) banners.push({ key: `perm-${x.id}`, seq: null, tone: 'block', title: `${x.label} 在等权限（派活${x.role === 'verifier' ? '验收' : '执行'}）`, text: `${x.permission.title ?? x.permission.name}。讨论室不代答权限，去原生会话里批准或拒绝。`, participantId: x.id, actions: [{ id: 'open_agent', label: '去原生页处理', kind: 'primary', payload: { participantId: x.id } }] });
  for (const p of participants) if (p.permission) banners.push({ key: `perm-${p.id}`, seq: null, tone: 'block', title: `${p.label} 在等权限`, text: `${p.permission.title ?? p.permission.name}。讨论室不代答权限，去原生会话里批准或拒绝。`, participantId: p.id, actions: [{ id: 'open_agent', label: '去原生页处理', kind: 'primary', payload: { participantId: p.id } }] });
  for (const stop of openStops(state)) {
    // A relay that needs the host says so in the decision area, not in a banner (R40).
    if (stop.detail.relay_id && stop.detail.blocking !== false) continue;
    if (stop.reason === 'turn_timeout' || stop.reason === 'interrupted' || stop.reason === 'handover' || BLOCKING_REASONS.has(stop.reason) || stop.detail.blocking === false) banners.push(banner(state, stop));
  }
  banners.sort((a, b) => (a.tone === b.tone ? (b.seq ?? 0) - (a.seq ?? 0) : a.tone === 'block' ? -1 : 1));
  if (state.closed?.outcome === 'finished' && state.conclusionExport?.error) {
    banners.unshift({
      key: 'conclusion-export-failed', seq: state.conclusionExport.seq, tone: 'block',
      title: `结论没能导出到项目：${state.conclusionExport.error}`,
      text: '房间已经结束。可以再导出一次。', participantId: null,
      actions: [{ id: 'export_conclusion', label: '再导出一次', kind: 'primary', payload: {} }],
    });
  }

  const summary = currentSummary(state);
  const say = sayUnavailable(state);
  const waiting = [...state.batches].reverse().find(b => !b.frozen && !b.withdrawn) ?? null;
  const update = summaryUpdateUnavailable(state);
  const running = participants.filter(p => ['running', 'permission', 'queued'].includes(p.status));
  // 0.9.1 (R262): a swap under way reads 「X 在换新会话」 — it is reading its rebuild package, or its summary is being written.
  const swapping = participants.filter(p => !p.removed && swapProgress(state, p.id));
  const busyLine = (list: ParticipantView[]) => [
    swapping.length ? `${swapping.map(p => p.label).join('、')} 在换新会话` : null,
    list.some(p => !swapping.includes(p)) ? `${list.filter(p => !swapping.includes(p)).map(p => p.label).join('、')} 在回答` : null,
  ].filter(Boolean).join(' · ');
  const openTask = tasks.find(r => !r.closedLabel) ?? null;
  const waitingLock = state.relays.find(r => !r.closed && r.flow === 'task' && r.step === 'execute' && r.lock.state === 'waiting') ?? null;
  let status: TalkView['status'];
  if (state.closed) status = { label: state.closed.outcome === 'abandoned' ? '已放弃' : '已结束', tone: 'neutral' };
  // 0.7.1-r1: the close intent is durable — while turns are being stopped the room says so, and
  // an unconfirmed stop says the project stays occupied instead of looking finished (R142).
  else if (state.finish) {
    const block = banners.find(b => b.tone === 'block');
    const pendingStop = openStops(state).some(x => x.reason === 'stop_unconfirmed');
    const lead = state.finish.outcome === 'abandoned' ? '正在放弃房间' : '正在结束房间';
    status = { label: block ? `${lead} · 等你处理：${block.title}` : pendingStop ? `${lead} · 停止尚未确认，项目仍占用` : lead, tone: 'attn' };
  }
  else if (banners.some(b => b.tone === 'block')) status = { label: `等你处理：${banners.find(b => b.tone === 'block')!.title}`, tone: 'attn' };
  else if (waitingLock) status = { label: `等项目空闲 · 占用：${waitingLock.lock.holderName ?? '另一个房间'}`, tone: 'neutral' };
  else if (openTask) {
    const others = openTask.turn ? running.filter(p => p.id !== openTask.turn!.participantId) : running;
    const busy = busyLine(others);
    status = { label: `${openTask.status.label.replace(/ · \d+:\d+$/, '')} · 派活 ${openTask.n}${busy ? ` · ${busy}` : ''}`, tone: openTask.status.tone };
  }
  else if (running.length || swapping.length) status = { label: busyLine(running), tone: 'active' };
  else if (compact) status = { label: '记录员在写摘要', tone: 'active' };
  else status = { label: '等你发言', tone: 'neutral' };

  const toc: TalkView['toc'] = [];
  for (const item of timeline) {
    if (item.type === 'host' && item.batch && item.batch.recipients.length > 1) toc.push({ seq: item.seq, kind: 'fan', label: `${item.batch.recipients.length} 家同时回答 · ${item.text.slice(0, 18)}` });
  }
  for (const f of state.finals.filter(x => x.unmarkedSeq === null)) toc.push({ seq: f.replySeq, kind: 'final', label: `最终版本 v${f.version} · ${label(state.replies.find(r => r.seq === f.replySeq)?.participantId ?? '')}` });
  if (summary) toc.push({ seq: summary.throughSeq, kind: 'summary', label: `摘要第 ${summary.revision} 版覆盖到这里` });
  for (const r of [...relays, ...tasks.map(t => ({ seq: t.seq, line: t.line }))]) toc.push({ seq: r.seq, kind: 'relay', label: r.line });
  toc.sort((a, b) => a.seq - b.seq);

  const relayFiles = state.relays.flatMap(r => [
    ...r.sheets.map(x => ({ label: `${r.flow === 'task' ? '派活' : '接力'} ${r.n} · ${r.flow === 'task' ? '任务说明' : `指令单 v${x.version}`}`, path: x.path })),
    ...r.deliveries.map(x => ({ label: `${r.flow === 'task' ? '派活' : '接力'} ${r.n} · 交付说明${r.flow === 'task' ? '' : ` 第 ${x.round} 轮`}`, path: x.path })),
    ...r.reports.map(x => ({ label: `${r.flow === 'task' ? '派活' : '接力'} ${r.n} · 验收报告${r.flow === 'task' ? '' : ` 第 ${x.round} 轮`}`, path: x.path })),
  ]);
  const files = [
    { label: 'room.md（由 room.jsonl 生成）', path: `${state.recordDir}\\room.md` },
    ...relayFiles,
    ...state.artifacts.filter(a => a.kind === 'conclusion').flatMap(a => a.artifacts.map(x => ({ label: '结论.md', path: x.path }))),
    ...(state.conclusionExport?.sha256 ? [{ label: '结论.md（项目里）', path: state.conclusionExport.path }] : []),
    { label: '记录目录', path: state.recordDir },
  ];
  const topicSeq = state.hostMessages[0]?.seq;
  const taskStartReason = relayUnavailable(state) ?? (tokensExceeded(state) ? `token 已到上限 ${state.settings.guards.token_budget}，提高预算后才能派活` : null);
  return {
    kind: 'room', roomId: state.roomId, shortName: state.shortName, projectDir: state.projectDir, projectName: state.projectDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? state.projectDir,
    recordDir: state.recordDir, createdAt: state.createdAt, closed: state.closed?.outcome ?? null, closedSessions: state.closed?.sessions ?? null, lastSeq: state.lastSeq, controlSeq: state.controlSeq, now, archivedAt: null, loadError: null,
    started: state.stage !== null, status, focus: state.focus?.text ?? null, participants, recorder, timeline, banners,
    composer: { enabled: say === null, reason: say, defaultMode: state.settings.default_mode ?? 'auto', waitingBatch: waiting ? { id: waiting.id, status: batchStatus(state, waiting), to: waiting.to } : null },
    target: { id: state.target, label: state.target === 'all' ? '全部' : label(state.target) },
    sendBars: (() => {
      const active = state.participants.filter(p => !p.removed).map(p => p.participant_id);
      const main = state.target === 'all' ? sendBar(state, active, false) : sendBar(state, [state.target], true);
      const consult = Object.fromEntries(active.filter(pid => pid !== state.target).map(pid => [pid, { ...sendBar(state, [pid], false), attach: null }]));
      return { main, consult };
    })(),
    swapProgress: state.participants.filter(p => !p.removed).flatMap(p => { const x = swapProgress(state, p.participant_id); return x ? [{ participantId: p.participant_id, ...x }] : []; }),
    swapHints: openStops(state).filter(x => x.reason === 'context_swap_suggested').map(x => {
      const used = Number(x.detail.used_tokens ?? 0);
      const max = typeof x.detail.max_tokens === 'number' ? x.detail.max_tokens : null;
      return { participantId: String(x.detail.participant_id ?? ''), stopSeq: x.seq, used, max, percent: max ? Math.round((used / max) * 1000) / 10 : null, estimated: x.detail.estimated === true };
    }),
    pins: [...state.pins].sort((a, b) => a.sourceSeq - b.sourceSeq).map(p => ({ id: p.id, sourceSeq: p.sourceSeq, text: display(pinSourceText(state, p)), status: p.status, version: p.version, replaces: p.replaces, replacedBy: p.replacedBy, topic: p.sourceSeq === topicSeq })),
    summary: {
      current: summary ? { revision: summary.revision, throughSeq: summary.throughSeq, text: summary.text, author: summary.author, reason: summary.reason, note: summary.note, ts: summary.ts } : null,
      revisions: state.summaries.map(s => ({ revision: s.revision, throughSeq: s.throughSeq, author: s.author, reason: s.reason, note: s.note, ts: s.ts })).reverse(),
      holdersOld: summary ? participants.filter(p => p.summaryRevisionHeld !== null && p.summaryRevisionHeld < summary.revision).map(p => p.label) : [],
      update: { enabled: update === null, reason: update, boundary: latestBoundary(state) },
      compacting: compact?.compact ? { toSeq: compact.compact.to_seq, purpose: compact.compact.purpose } : null,
    },
    finals: state.finals.map(f => ({ replySeq: f.replySeq, version: f.version, ts: f.ts, unmarked: f.unmarkedSeq !== null })),
    usage: roomGuards(state, now), toc, files, actions: roomActions(state),
    sessionNotice: (() => {
      const failed = state.sessionArchives.flatMap(a => a.failed);
      return failed.length ? `${failed.length} 个会话没能归档，仍留在 Paseo 里` : null;
    })(),
    relays, tasks, executors,
    sessionList: sessions(state).flatMap(p => {
      const role = p.participant_id === RECORDER_ID ? '记录员' : state.executors.includes(p) ? (p.role === 'verifier' ? '验收方' : '执行方') : '参与者';
      const relay = p.relayId ? (state.relays.find(r => r.id === p.relayId)?.n ?? null) : null;
      const statusLabel = participantStatus(state, p, live(p.agentId), p.resume === 'rebuild' || shouldKeepUserConfig(p, caps, live(p.agentId)));
      return p.agentIds.map(agentId => {
        const archived = state.sessionArchives.some(a => a.agentIds.includes(agentId) && !a.failed.some(f => f.agent_id === agentId));
        return { participantId: p.participant_id, label: p.label, role, agentId, provider: p.provider, relay, current: agentId === p.agentId, archived, removed: p.removed,
          statusLabel: agentId === p.agentId ? STATUS_LABEL[statusLabel] : archived ? '已归档' : '已换会话',
          tokens: p.tokens + p.tokensEstimated, turns: p.dispatchCount };
      });
    }),
    taskStart: (() => {
      const options = (caps?.entries ?? []).filter(e => e.write !== 'readonly').map(e => {
        const reuse = reusableExecutor(state, { provider: e.provider, model: null, mode: e.mode, thinking: null });
        return {
          provider: e.provider, mode: e.mode, label: e.label, writeLabel: WRITE_LABEL[e.write],
          acp: caps?.providers[e.provider]?.acp === true,
          reuse: reuse ? { relayId: reuse.fromRelay.id, n: reuse.fromRelay.n, participantId: reuse.participant.participant_id } : null,
          // 0.8 (R207): the config the same provider+mode ran last — the composer's starting pick.
          lastConfig: [...state.executors].reverse().find(x => x.provider === e.provider && x.mode === e.mode)?.configExpected ?? null,
        };
      });
      const dfltEntry = (caps?.entries ?? []).find(e => e.write !== 'readonly' && e.defaultFor.includes('executor')) ?? (caps?.entries ?? []).find(e => e.write !== 'readonly') ?? null;
      const dflt = dfltEntry ? { provider: dfltEntry.provider, mode: dfltEntry.mode } : null;
      const usable = state.participants.filter(p => !p.removed && !p.relayId);
      // R213: every session reusableExecutor could return, with its spec — newest relay first,
      // one row per executor participant (the newest relay it served decides the 沿用 label).
      const seenExec = new Set<string>();
      const reusable = [...state.relays].reverse().flatMap(r => {
        if (r.flow !== 'task' || !r.closed) return [];
        const p = state.executors.find(x => x.participant_id === r.executorId);
        if (!p || p.removed || !p.agentId || p.closedObserved || seenExec.has(p.participant_id)) return [];
        seenExec.add(p.participant_id);
        return [{ participantId: p.participant_id, relayId: r.id, n: r.n, provider: p.provider, mode: p.mode, model: p.model ?? null, thinking: p.thinking ?? null }];
      });
      return {
        enabled: taskStartReason === null, reason: taskStartReason,
        blockers: Object.fromEntries(state.participants.map(p => [p.participant_id, relayRoleBlocker(state, p.participant_id)])),
        executorOptions: options, reusable,
        defaultExecutor: dflt ? { provider: dflt.provider, mode: dflt.mode } : null,
        candidates: usable.map(p => ({ id: p.participant_id, label: p.label, provider: p.provider, blocker: relayRoleBlocker(state, p.participant_id) })),
        defaultVerifier: dflt ? defaultVerifier(state, dflt.provider) : null,
        freshVerifiers: Object.fromEntries([...new Set(options.map(o => o.provider))].map(pv => {
          const spec = caps ? freshVerifierSpec(state, caps, pv, 0) : null;
          return [pv, spec && spec.mode ? { provider: spec.provider, label: spec.label, mode: spec.mode, modeLabel: modeNameOf(caps, spec.provider, spec.mode), asksToRun: caps?.providers[spec.provider]?.freshVerifier?.asksToRun === true } : null];
        })),
      };
    })(),
    brief: (() => {
      const b = state.briefs.at(-1);
      return b ? { version: b.version, ts: b.ts, path: b.path, change: null, text: null } : null;
    })(),
    taskHint: openTask && !state.hostMessages.some(m => m.kind === 'task' && m.seq > openTask.seq) ? { key: `${state.roomId}:${openTask.id}`, text: '派活进行中：其他参与者请保持只读；项目锁挡不住可写的参与者改文件' } : null,
    limits: { focusMax: FOCUS_MAX, pinnedChars: pinnedChars(state, activePins(state)), pinnedLimit: settings.pinned_chars, summaryChars: settings.summary_chars, askLimit: state.settings.guards.ask_limit ?? 30, tokenBudget: state.settings.guards.token_budget, contextSwapThreshold: Math.max(...state.participants.map(p => contextSwapThreshold(state, p))) },
    conclusionExport: state.conclusionExport
      ? { path: state.conclusionExport.path, ok: !state.conclusionExport.error, error: state.conclusionExport.error }
      : null,
  };
}

// ------------------------------------------------------------------ old records (read only)

export interface LegacyMessage { seq: number; ts: string; type: 'host' | 'reply' | 'system'; kind: string; participantId: string | null; to: string[]; text: string; truncated: boolean }

export interface LegacyView {
  kind: 'legacy';
  roomId: string; shortName: string; template: string; templateName: string; projectDir: string; recordDir: string; createdAt: string; closed: string | null;
  lastSeq: number; controlSeq: number; now: string; archivedAt: string | null; loadError: string | null; pluginVersion: string;
  notice: string; participants: ParticipantView[]; messages: LegacyMessage[]; artifacts: { label: string; path: string }[]; actions: ActionView[];
  /** Old implementation records: the project difference around the last verification (R14 wording kept). */
  diff: { round: number; lines: string[] } | null;
}

const LEGACY_NAME: Record<string, string> = { discussion: '旧版讨论', implementation: '旧版实施' };
const KIND_LABEL: Record<string, string> = { task: '派活', critique: '交叉质疑', summary: '分歧摘要', followup: '追问', sheet: '任务单', execute: '实施', verify: '验收', resubmit: '补交', rebuild: '重建包' };

function legacyDiff(state: RoomState): LegacyView['diff'] {
  const after = state.codeStates.filter(c => c.phase === 'verify_after').at(-1);
  if (!after) return null;
  const before = state.codeStates.filter(c => c.phase === 'verify_before' && c.round === after.round).at(-1) ?? null;
  return { round: after.round, lines: diffLines(diffCodeStates(before?.state ?? null, after.state)) };
}

export function buildLegacyView(state: RoomState, caps: CapabilityTable | null, now: string, displayChars: number): LegacyView {
  const messages: LegacyMessage[] = [];
  for (const m of state.hostMessages) { const c = clip(m.text, displayChars); messages.push({ seq: m.seq, ts: m.ts, type: 'host', kind: m.kind === 'cc' ? '抄送' : '派活', participantId: null, to: m.to, text: c.text, truncated: c.truncated }); }
  for (const r of state.replies) {
    const d = state.dispatches[state.byMessageId[r.messageId]];
    if (d?.kind === 'rebuild') continue;
    const c = clip(r.text, displayChars);
    messages.push({ seq: r.seq, ts: r.ts, type: 'reply', kind: KIND_LABEL[r.kind] ?? r.kind, participantId: r.participantId, to: [], text: c.text, truncated: c.truncated });
  }
  for (const x of state.roundsExtendedLog) messages.push({ seq: x.seq, ts: x.ts, type: 'system', kind: 'rounds_extended', participantId: null, to: [], text: `主持人加了 ${x.to - x.from} 轮（上限 ${x.from} → ${x.to}）：${x.note}`, truncated: false });
  if (state.verdict) messages.push({ seq: state.verdict.seq, ts: '', type: 'system', kind: 'verdict', participantId: null, to: [], text: `裁决：${state.verdict.choice === 'proposal' ? `选方案 ${state.verdict.proposal}` : state.verdict.choice === 'merge' ? '合并意见' : '只导出记录'}${state.verdict.note ? `。${state.verdict.note}` : ''}`, truncated: false });
  for (const s of state.stops) messages.push({ seq: s.seq, ts: '', type: 'system', kind: s.reason, participantId: (s.detail.participant_id as string) ?? null, to: [], text: s.message, truncated: false });
  messages.sort((a, b) => a.seq - b.seq);
  const ARTIFACT_LABEL: Record<string, string> = { sheet: '任务单', delivery: '交付说明', verify_report: '验收报告', conclusion: '结论' };
  const artifacts = [{ label: 'room.md（由 room.jsonl 生成）', path: `${state.recordDir}\\room.md` },
    ...state.artifacts.flatMap(a => a.artifacts.map(x => ({ label: `${ARTIFACT_LABEL[a.kind] ?? a.kind}${a.version !== null ? (a.kind === 'sheet' ? ` v${a.version}` : ` r${a.version}`) : ''}`, path: x.path })))];
  return {
    kind: 'legacy', roomId: state.roomId, shortName: state.shortName, template: state.template, templateName: LEGACY_NAME[state.template] ?? state.template,
    projectDir: state.projectDir, recordDir: state.recordDir, createdAt: state.createdAt, closed: state.closed?.outcome ?? null, lastSeq: state.lastSeq, controlSeq: state.controlSeq,
    now, archivedAt: null, loadError: null, pluginVersion: state.pluginVersion,
    notice: state.closed ? '旧版房间，只读。' : '旧版房间已停用，只读，不迁移。这个房间没有结束，但插件不会再给它派活。',
    participants: state.participants.map(p => participantView(state, p, caps, () => undefined, now)),
    messages, artifacts, actions: [{ id: 'export', label: '重新生成 room.md', enabled: true, reason: null, kind: 'secondary' }],
    diff: legacyDiff(state),
  };
}

// ------------------------------------------------------------------ list

export interface RoomSummary {
  roomId: string; shortName: string; template: string; legacy: boolean; updatedAt: string; closed: string | null;
  waitingFor: string | null; status: { label: string; tone: 'neutral' | 'active' | 'attn' }; participants: string[]; providers: string[]; projectDir: string; projectName: string;
  relays: number;
  /** 0.7 dispatches only (relays counts every relay, legacy flow included). */
  tasks: number;
  /** R121: the n of the dispatch still running, so the row can say 派活 N like the pill does. */
  openTaskN: number | null;
  /** 0.2 (R13): the server fills this in from archive.json; the record knows nothing about it. */
  archivedAt: string | null;
}

export function summarizeRoom(state: RoomState, caps: CapabilityTable | null = null): RoomSummary {
  const base = {
    roomId: state.roomId, shortName: state.shortName, template: state.template, legacy: state.protocol === null, updatedAt: state.lastTs, closed: state.closed?.outcome ?? null,
    participants: state.participants.map(p => p.label), providers: state.participants.map(p => p.provider), projectDir: state.projectDir,
    tasks: state.relays.filter(r => r.flow === 'task').length,
    projectName: state.projectDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? state.projectDir, relays: state.relays.length, openTaskN: null, archivedAt: null,
  };
  if (state.protocol === null) {
    return { ...base, waitingFor: null, status: { label: state.closed ? '只读' : '旧版 · 只读', tone: 'neutral' } };
  }
  const view = buildTalkView(state, caps, () => undefined, state.lastTs, 0);
  const block = view.banners.find(b => b.tone === 'block');
  const openTask = view.tasks.find(t => !t.closedLabel) ?? null;
  return { ...base, waitingFor: state.closed ? null : block?.title ?? null, status: view.status, openTaskN: openTask?.n ?? null };
}
