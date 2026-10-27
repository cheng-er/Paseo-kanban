// RoomState is a pure fold over the JSONL events. The snapshot file stores it with
// last_seq; on start the JSONL wins and the snapshot is rebuilt when they differ.
import type {
  ArchiveReason, Artifact, AttachMode, CodeState, CompactInfo, DispatchContext, DispatchKind, GateId, ParseResult, ParticipantSpec, PinRef, RecorderSpec,
  RelayStepKind, RoomEvent, RoomSettings, SessionConfig, StopReason, TemplateId, Usage,
} from './record.ts';
import { isRoomProtocol } from './record.ts';
import { initialControllerState, reduceController } from './controller.ts';

export type DispatchPhase = 'queued' | 'accepted' | 'unknown' | 'waiting' | 'completed' | 'failed' | 'canceled' | 'skipped' | 'superseded';

export interface DispatchState {
  seq: number;
  messageId: string;
  participantId: string;
  kind: DispatchKind;
  stage: string;
  stageRunId: string;
  round: number | null;
  countsRound: boolean;
  ccSeqs: number[];
  text: string;
  phase: DispatchPhase;
  queuedAt: string;
  acceptedAt: string | null;
  endedAt: string | null;
  // Run clock excludes permission waiting; both accumulate across pauses.
  runMs: number;
  waitMs: number;
  runningSince: string | null;
  waitingSince: string | null;
  permission: { id: string; name: string; kind: string; title: string | null } | null;
  replySeq: number | null;
  error: string | null;
  interruptRequested: boolean;
  resent: number;
  confirmed: boolean;
  /** room-1 (§3.4): a dispatch_accepted or dispatch_confirmed line exists. turn_started alone does not count. */
  acceptedRecorded: boolean;
  /** room-1 (0.7 R133): a dispatch_unknown line exists. A resend clears the phase, not this. */
  unknownSeen: boolean;
  batchId: string | null;
  context: DispatchContext | null;
  compact: CompactInfo | null;
  /** room-1 (§4.4): the relay and the document this dispatch asks for. */
  relayId: string | null;
  relayStep: RelayStepKind | null;
  /** room-1: the room as it stood when a relay package was generated (a regeneration keeps it, §3.8, E6). */
  snapshot: { cutoffSeq: number; summaryRevision: number | null } | null;
  /** 0.9 (§10.3): the session it was queued for (`dispatch_queued.agent_id`), then the one it landed on. */
  agentId: string | null;
}

export interface ParticipantState extends ParticipantSpec {
  agentId: string | null;
  agentIds: string[];
  closedObserved: boolean;
  rebuilt: { oldAgentId: string | null; newAgentId: string; seq: number }[];
  rotated: { oldAgentId: string; newAgentId: string; seq: number; usedTokens: number; estimated: boolean; summaryVersion: number }[];
  removed: boolean;
  removedReason: string | null;
  ccQueue: number[];
  dispatches: number[]; // seqs of dispatch_queued, in order
  dispatchCount: number;
  tokens: number;
  tokensEstimated: number;
  usageUnknownTurns: number;
  /** 0.4.1: current native context-window usage, or the cumulative-dispatch estimate. */
  contextUsedTokens: number | null;
  contextMaxTokens: number | null;
  contextEstimated: boolean;
  dispatchedChars: number;
  /** A host chose to continue in the old session after a failed swap; retry after a later turn. */
  contextSwapDeferredSeq: number;
  handover: boolean;
  /** 0.2 (R16): the session was closed and then reopened natively (no rebuild), so a create-time env is gone. */
  reopenedNatively: boolean;
  /** 0.2 (R16): how the session was created, from `participant_created`. */
  userConfig: { skipUserInstructions: boolean; env: string[] } | null;
  /** R56: a `participant_closed` was recorded in this session generation. */
  closedInGeneration: boolean;
  /** R56: `reason` on the last `participant_created` / `participant_rebuilt` that swapped the session. */
  sessionChangeReason: string | null;
  /** room-1 (§3.4): the session generation starts here (the last participant_rebuilt, or 0). */
  generationSeq: number;
  /** room-1 (§3.12): an interrupt of this participant waits for the host to confirm. */
  interruptPending: boolean;
  /** room-1 (§4.2): the relay an executor session belongs to. */
  relayId: string | null;
  joined: boolean;
  /** 0.8 (R200): the config the host wants this session to run with (from the spec or the last participant_config_changed). */
  configExpected: SessionConfig;
  /** 0.8 (R200): the config the live session actually has (participant_created/rebuilt/rotated/participant_config_applied). */
  configApplied: SessionConfig | null;
  /** 0.8 (R200): seq of the last participant_config_changed; null = the expected config still is the creation spec. */
  configChangedSeq: number | null;
  /** 0.8 (R202): the expected config was never checked — the model list was unavailable when it was set. */
  configUnchecked: boolean;
  /** 0.8 (R200): when each applied config took effect — a reply's config is the last entry at or before its seq. */
  configLog: { seq: number; config: SessionConfig }[];
  /** 0.8 (R207): each participant_config_changed as it landed — the timeline's config-change system lines. */
  configChanges: { seq: number; ts: string; config: SessionConfig; previous: SessionConfig }[];
  /** 0.8 (R206): the live session id appeared in sessions_archived; sending auto-retrieves it. */
  archived: boolean;
  /** 0.9 (R234): entries the host withheld from this participant (any generation) — never sent, not counted as behind. */
  withheld: number[];
  /** 0.9 (R239): the talker-rules version the current session was created with as its system prompt; null = none. */
  systemPromptVersion: string | null;
  /** 0.9 (§9.1): the last context_compacted line — the CLI compacted its own history; the next package re-opens (0 = never). */
  introResetSeq: number;
  /** 0.9 (§9.1): each context_compacted line, for the timeline's system line and deduplication. */
  compactions: { seq: number; ts: string; agentId: string | null; source: 'timeline' | 'usage_drop'; trigger: 'auto' | 'manual' | null; preTokens: number | null; timelineSeq: number | null }[];
  /** 0.9 (R239): the last reported context usage in this session, to compare the next turn against. */
  lastReportedUsed: { seq: number; tokens: number } | null;
  /** 0.9 (R236): usage when the host chose 「先继续聊」; the next suggestion waits 10 points of the window above it. */
  swapDeferredTokens: number | null;
  /** 0.9 (R236): seq of the host's 「换新会话」 answer in this generation (0 = not approved). */
  swapApprovedSeq: number;
  /** 0.10 (R407): the last intro_regive_requested line (0 = never); it also moves introResetSeq. */
  regiveSeq: number;
  /**
   * 0.10 (R404): recorder sessions a one-shot session replaced — the resident session of an older room
   * included — owed an archive (the record says whether it landed: sessions_archived).
   */
  retiredAgentIds: string[];
}

/** 0.10 (R406): one 项目简报.md version, as brief_written recorded it. */
export interface BriefState { seq: number; ts: string; version: number; path: string; sha256: string; pins: PinRef[]; summaryRevision: number | null; openingSeq: number | null }

/** 0.9 (R238): a turn the host ran in a participant's native session. */
export interface NativeTurn { seq: number; ts: string; participantId: string; agentId: string | null; turnId: string | null; hostText: string; replyText: string; files: string[]; claimSeq: number | null }

export interface StopState { seq: number; reason: StopReason; message: string; detail: Record<string, unknown>; cleared: number | null; clearedAction: string | null }

export interface HostMessage { seq: number; ts: string; kind: 'task' | 'cc' | 'implement'; to: string[]; text: string; attachments: string[]; stage: string; mentions: string[]; consult?: boolean; fill?: 'fill' | 'blind' | null }

export interface Reply { seq: number; ts: string; participantId: string; messageId: string; kind: DispatchKind; stage: string; stageRunId: string; text: string; parse: ParseResult; usage: Usage; runMs: number; waitMs: number; toolCount: number; files: string[] }

export interface SheetVersion { version: number; path: string; sha256: string; missing: string[]; seq: number; sourceSeq: number; text: string | null }
export interface RoundDoc { round: number; path: string; sha256: string; seq: number; sourceSeq: number; sheetVersion: number | null }

export interface BatchState {
  id: string;
  hostSeq: number;
  openedSeq: number;
  openedAt: string;
  to: string[];
  mode: AttachMode;
  quoteSeqs: number[];
  frozen: { seq: number; cutoffSeq: number; summary: { summary_id: string; revision: number } | null; pins: PinRef[] } | null;
  withdrawn: { seq: number; reason: string } | null;
  /** The host chose「这次不更新摘要」after a failed update for this batch. */
  skipSummary: boolean;
  dispatches: number[];
}

export interface PinState { id: string; sourceSeq: number; version: number; status: 'active' | 'revoked'; replaces: string | null; replacedBy: string | null; seq: number; changedSeq: number }

export interface SummaryRevision { seq: number; ts: string; summaryId: string; revision: number; throughSeq: number; text: string; author: 'recorder' | 'host'; reason: 'extend' | 'correct'; note: string; inputSeqs: number[]; inputSha256: string; doubt: string | null }

/** room-1 (§4): a relay's step. Legacy relays walk sheet→review→execute→verify→decide→closed;
 * a 0.7 task (flow 'task') uses only sheet (writing the 任务说明) → execute → verify → closed. */
export type RelayStep = 'sheet' | 'review' | 'execute' | 'verify' | 'decide' | 'closed';

export interface RelayState {
  id: string;
  n: number;
  seq: number;
  ts: string;
  /** 'task' for a 0.7 派活; null for a pre-0.7 relay (read-only history). */
  flow: 'task' | null;
  /** Task flow: the implement host message and the entries it quoted. */
  hostSeq: number | null;
  quoteSeqs: number[];
  /** Task flow: the relay this executor session was reused from. */
  reusedFrom: string | null;
  basis: { replySeq: number; version: number } | null;
  /** Task flow may start without a writer (no 任务说明 step). */
  writer: string | null;
  verifier: string;
  /** 0.10 (R403): 'fresh' = the verifier is this dispatch's own session (in `executors`, role verifier); older records are 'participant'. */
  verifierSession: 'fresh' | 'participant';
  executorId: string;
  note: string;
  sheetSections: string[];
  step: RelayStep;
  sheets: SheetVersion[];
  confirmed: { version: number; sha256: string; seq: number; ack: string[]; note: string } | null;
  deliveries: RoundDoc[];
  reports: RoundDoc[];
  codeStates: { phase: string; round: number; state: CodeState; seq: number }[];
  /** Rework decisions so far; the current round is rework + 1. */
  rework: number;
  decisions: { seq: number; ts: string; gate: GateId; confirmed: boolean; version: number | null; note: string; outcome?: 'accepted' | 'accepted_with_defects' | null; requestId?: string | null }[];
  lock: { state: 'none' | 'waiting' | 'held' | 'released'; holderRoomId: string | null; holderName: string | null; projectKey: string | null };
  nodes: { seq: number; ts: string; node: string; text: string; outcome?: string | null; reason?: string | null; verdict?: { passed: boolean | null; failures: number } | null }[];
  closed: { outcome: string; seq: number; ts: string; note: string; reason: string | null; verdict: { passed: boolean | null; failures: number } | null } | null;
  dispatches: number[];
  /** The host chose「这次不更新摘要」after a failed update for the writer's package. */
  skipSummary: boolean;
}

export interface SummaryFailure { seq: number; ts: string; reason: string; fromSeq: number; toSeq: number; inputSha256: string; batchId: string | null; purpose: CompactInfo['purpose'] | null; detail: string | null }

export interface ReopenState {
  closeSeq: number;
  closedAt: string;
  previousOutcome: 'finished' | 'abandoned';
  previousFinishNote: string;
  reopenSeq: number;
  reopenedAt: string;
  note: string;
}

export interface RoomState {
  kind?: 'controller';
  controller?: import('./controller.ts').ControllerState;
  roomId: string;
  template: TemplateId;
  templateVersion: number;
  promptVersion: number;
  shortName: string;
  projectDir: string;
  recordDir: string;
  createdAt: string;
  settings: RoomSettings;
  pluginVersion: string;
  /** `room-1` for the one room; null for an old record (read only, R4). */
  protocol: string | null;
  participants: ParticipantState[];
  recorder: ParticipantState | null;
  stage: string | null;
  stageRunId: string | null;
  stageRuns: Record<string, number>;
  stageHistory: { stage: string; seq: number; ts: string; reason: string }[];
  dispatchTotal: number;
  dispatches: Record<number, DispatchState>;
  byMessageId: Record<string, number>;
  hostMessages: HostMessage[];
  replies: Reply[];
  stop: StopState | null;
  stops: StopState[];
  /** A token-budget stop the host has not answered yet (old records). */
  tokenHold: boolean;
  lastSeq: number;
  lastTs: string;
  controlSeq: number;
  requestIds: Record<string, number>;
  closed: { outcome: string; seq: number; ts: string; sessions: 'archived' | 'kept' | null } | null;
  /** 0.8 (R206): every sessions_archived line, in order. */
  sessionArchives: { seq: number; reason: ArchiveReason; agentIds: string[]; failed: { agent_id: string; error: string }[] }[];
  /** 0.5.0: every completed close/reopen pair; current close remains in `closed`. */
  reopens: ReopenState[];
  // room-1
  /** 0.9 (R233): who a message without explicit recipients goes to — a participant id or 'all'. */
  target: string;
  /** 0.9 (R233): every change of target, including the fall-back to 'all' when the target was removed. */
  targetChanges: { seq: number; ts: string; target: string; reason: 'host' | 'removed' }[];
  /** 0.9 (R238): turns read back from native sessions, and the ones that could not be. */
  nativeTurns: NativeTurn[];
  /** 0.9 (R238): every handover_claimed line — a native line answers one of them (claim_seq). */
  handoverClaims: { seq: number; participantId: string; turnId: string | null }[];
  nativeMissed: { seq: number; ts: string; participantId: string; turnId: string | null; reason: string; claimSeq: number | null }[];
  batches: BatchState[];
  pins: PinState[];
  summaries: SummaryRevision[];
  summaryFailures: SummaryFailure[];
  limitRaises: { seq: number; ts: string; guard: string; from: number; to: number; note: string }[];
  focus: { text: string; seq: number; ts: string } | null;
  /** 0.9 (R231): seq of the last focus_changed line, set or cleared (0 = never) — a change reaches each participant once. */
  focusSeq: number;
  finals: { replySeq: number; version: number; seq: number; ts: string; unmarkedSeq: number | null }[];
  /** 0.7.1-r1: the durable close intent — finish_requested or abandon_requested. The room stays in this state until the close driver writes room_closed. `sessions` (0.8/R206) is the durable archive-or-keep choice. */
  finish: { note: string; finalSummary: boolean; seq: number; outcome: 'finished' | 'abandoned'; sessions: 'archive' | 'keep' } | null;
  /** R51: last attempt to copy 结论.md into the project. Absent on old rooms. */
  conclusionExport: { path: string; sha256: string | null; error: string | null; seq: number; replaced: boolean | null } | null;
  relays: RelayState[];
  /**
   * Executor sessions of every relay (§4.2), apart from the discussion participants. 0.10 (R403): a
   * dispatch's own verifier session lives here too, with `role: 'verifier'`.
   */
  executors: ParticipantState[];
  /** 0.10 (R406): every brief_written line, oldest first. */
  briefs: BriefState[];
  // old records: discussion
  round: number;
  roundsExtendedLog: { seq: number; ts: string; from: number; to: number; note: string }[];
  anonymized: Record<string, string> | null;
  verdict: { choice: string; proposal: string | null; note: string; seq: number } | null;
  // old records: implementation
  sheets: SheetVersion[];
  confirmedSheet: { version: number; sha256: string; seq: number; ack: string[] } | null;
  deliveries: RoundDoc[];
  reports: RoundDoc[];
  artifacts: { kind: string; version: number | null; artifacts: Artifact[]; seq: number; relayId: string | null }[];
  codeStates: { phase: string; round: number; state: CodeState; seq: number }[];
  rework: number;
  implementRound: number;
  lock: { state: 'none' | 'waiting' | 'held' | 'released'; holderRoomId: string | null; holderName: string | null; projectKey: string | null };
  interrupt: { pending: boolean; seq: number | null; participantId: string | null };
  handover: { pending: boolean; participantId: string | null; seq: number | null };
  gates: { gate: GateId; confirmed: boolean; version: number | null; seq: number; note: string }[];
}

// Events that change what the host can do. Optimistic concurrency compares against the last one.
const CONTROL_EVENTS = new Set<RoomEvent['event']>([
  'stage_entered', 'stop', 'stop_cleared', 'gate_confirmed', 'gate_rejected', 'interrupt_requested', 'interrupt_confirmed', 'rounds_extended',
  'handover_claimed', 'auto_resumed', 'dispatch_unknown', 'dispatch_confirmed', 'dispatch_resent', 'verdict', 'artifact_written',
  'lock_waiting', 'lock_acquired', 'room_closed', 'room_reopened', 'participant_removed', 'participant_rotated',
  'batch_opened', 'batch_frozen', 'batch_withdrawn', 'pin_changed', 'summary_revision', 'summary_failed', 'limit_raised', 'focus_changed',
  'final_marked', 'final_unmarked', 'finish_requested', 'abandon_requested', 'conclusion_exported', 'conclusion_export_failed', 'relay_started', 'relay_closed',
  'participant_config_changed', 'participant_config_applied', 'sessions_archived',
  'target_changed', 'entries_withheld', 'context_swap_suggested', 'native_turn_missed',
]);

export const RECORDER_ID = 'recorder';

function ms(a: string, b: string): number {
  return Math.max(0, Date.parse(b) - Date.parse(a));
}

function sessionState(spec: ParticipantSpec): ParticipantState {
  return {
    ...spec, agentId: null, agentIds: [], closedObserved: false, rebuilt: [], rotated: [], removed: false, removedReason: null, ccQueue: [], dispatches: [],
    dispatchCount: 0, tokens: 0, tokensEstimated: 0, usageUnknownTurns: 0,
    contextUsedTokens: null, contextMaxTokens: null, contextEstimated: false, dispatchedChars: 0, contextSwapDeferredSeq: 0,
    handover: false, reopenedNatively: false, userConfig: null,
    closedInGeneration: false, sessionChangeReason: null,
    generationSeq: 0, interruptPending: false, relayId: null, joined: false,
    configExpected: { model: spec.model, thinking: spec.thinking ?? null, mode: spec.mode },
    configApplied: null, configChangedSeq: null, configUnchecked: spec.unchecked ?? false, configLog: [], configChanges: [], archived: false,
    withheld: [], systemPromptVersion: null, introResetSeq: 0, compactions: [], lastReportedUsed: null, swapDeferredTokens: null, swapApprovedSeq: 0,
    regiveSeq: 0, retiredAgentIds: [],
  };
}

/** 0.9: a new session generation starts over on usage, swap decisions and self-compaction tracking. */
function newGeneration(p: ParticipantState): void {
  p.lastReportedUsed = null;
  p.swapDeferredTokens = null;
  p.swapApprovedSeq = 0;
}

export function recorderSpec(spec: RecorderSpec): ParticipantSpec {
  return { ...spec, participant_id: RECORDER_ID, role: 'recorder' };
}

export function initialState(e: Extract<RoomEvent, { event: 'room_created' }>): RoomState {
  const room = isRoomProtocol(e);
  return {
    ...(e.kind === 'controller' ? { kind: e.kind, controller: initialControllerState() } : {}),
    roomId: e.room_id, template: e.template, templateVersion: e.template_version, promptVersion: e.prompt_version,
    shortName: e.short_name, projectDir: e.project_dir, recordDir: e.record_dir, createdAt: e.ts, settings: e.settings,
    pluginVersion: e.plugin_version, protocol: e.kind==='controller' ? e.protocol??'controller-1' : room ? e.protocol ?? null : null,
    participants: e.participants.map(sessionState),
    recorder: room && e.recorder ? sessionState(recorderSpec(e.recorder)) : null,
    stage: null, stageRunId: null, stageRuns: {}, stageHistory: [], dispatchTotal: 0, dispatches: {}, byMessageId: {},
    hostMessages: [], replies: [], stop: null, stops: [], tokenHold: false, lastSeq: e.seq, lastTs: e.ts, controlSeq: e.seq, requestIds: {},
    closed: null, sessionArchives: [], reopens: [], target: 'all', targetChanges: [], nativeTurns: [], handoverClaims: [], nativeMissed: [], batches: [], pins: [], summaries: [], summaryFailures: [], limitRaises: [], focus: null, focusSeq: 0, finals: [], finish: null, conclusionExport: null, relays: [], executors: [], briefs: [],
    round: 0, roundsExtendedLog: [], anonymized: null, verdict: null, sheets: [], confirmedSheet: null, deliveries: [], reports: [],
    artifacts: [], codeStates: [], rework: 0, implementRound: 0,
    lock: { state: 'none', holderRoomId: null, holderName: null, projectKey: null },
    interrupt: { pending: false, seq: null, participantId: null },
    handover: { pending: false, participantId: null, seq: null }, gates: [],
  };
}

/** A participant, the recorder (id `recorder`) or a relay executor. */
export function participant(state: RoomState, id: string | null | undefined): ParticipantState | null {
  if (id === RECORDER_ID) return state.recorder;
  return state.participants.find(p => p.participant_id === id) ?? state.executors.find(p => p.participant_id === id) ?? null;
}

/** Every session the room drives: participants, the recorder, relay executors. */
export function sessions(state: RoomState): ParticipantState[] {
  return [...state.participants, ...(state.recorder ? [state.recorder] : []), ...state.executors];
}

/** 0.8 (R200): field-wise config comparison — expected vs applied, expect tokens. */
export function configEquals(a: SessionConfig | null | undefined, b: SessionConfig | null | undefined): boolean {
  return Boolean(a && b) && a!.model === b!.model && a!.thinking === b!.thinking && a!.mode === b!.mode;
}

/** 0.8 (R200): the config a session ran with at `seq` — the last applied entry at or before it. */
export function configAt(p: ParticipantState, seq: number): SessionConfig | null {
  let found: SessionConfig | null = null;
  for (const e of p.configLog) { if (e.seq <= seq) found = e.config; else break; }
  return found ?? p.configApplied ?? p.configExpected;
}

export function relayById(state: RoomState, id: string | null | undefined): RelayState | null {
  return id ? state.relays.find(r => r.id === id) ?? null : null;
}

/** §4.1: at most one relay is open in a room. */
export function openRelay(state: RoomState): RelayState | null {
  return state.relays.find(r => !r.closed) ?? null;
}

export function batchById(state: RoomState, id: string | null | undefined): BatchState | null {
  return id ? state.batches.find(b => b.id === id) ?? null : null;
}

/**
 * The dispatch a participant is on: while any is open, the one the worker handles first (a
 * rebuild package goes before the task it prepares, although it is queued after it); otherwise
 * the latest.
 */
export function currentDispatch(state: RoomState, participantId: string): DispatchState | null {
  const p = participant(state, participantId);
  if (!p?.dispatches.length) return null;
  const all = p.dispatches.map(seq => state.dispatches[seq]).filter((d): d is DispatchState => Boolean(d));
  const open = all.filter(d => isOpenPhase(d.phase));
  if (open.length) return open.find(d => d.kind === 'rebuild') ?? open[0];
  return all.at(-1) ?? null;
}

export function dispatchByMessageId(state: RoomState, messageId: string | null | undefined): DispatchState | null {
  if (!messageId) return null;
  const seq = state.byMessageId[messageId];
  return seq === undefined ? null : state.dispatches[seq];
}

export function isOpenPhase(phase: DispatchPhase): boolean {
  return phase === 'queued' || phase === 'accepted' || phase === 'unknown' || phase === 'waiting';
}

function stopClock(d: DispatchState, ts: string) {
  if (d.runningSince) { d.runMs += ms(d.runningSince, ts); d.runningSince = null; }
  if (d.waitingSince) { d.waitMs += ms(d.waitingSince, ts); d.waitingSince = null; }
}

export function reduce(state: RoomState | null, e: RoomEvent): RoomState {
  if (e.event === 'room_created') return initialState(e);
  if (!state) throw new Error(`第一条事件必须是 room_created，实际是 ${e.event}`);
  const s = state;
  s.lastSeq = e.seq;
  s.lastTs = e.ts;
  if (e.request_id) s.requestIds[e.request_id] = e.seq;
  if (s.controller) {
    if(e.event==='controller_protocol_upgraded')s.protocol=e.to;
    reduceController(s.controller, e);
    if (e.event === 'room_closed') s.closed = { outcome: e.outcome, seq: e.seq, ts: e.ts, sessions: e.sessions ?? null };
    s.controlSeq = e.seq;
    return s;
  }
  if (CONTROL_EVENTS.has(e.event)) s.controlSeq = e.seq;
  const p = participant(s, e.participant_id);
  const room = s.protocol !== null;

  switch (e.event) {
    case 'stage_entered': {
      s.stageRuns[e.stage] = (s.stageRuns[e.stage] ?? 0) + 1;
      s.stage = e.stage;
      s.stageRunId = e.stage_run_id ?? `${e.stage}-${s.stageRuns[e.stage]}`;
      s.stageHistory.push({ stage: e.stage, seq: e.seq, ts: e.ts, reason: e.reason });
      break;
    }
    case 'host_message': {
      s.hostMessages.push({ seq: e.seq, ts: e.ts, kind: e.kind, to: e.to, text: e.text, attachments: e.attachments, stage: s.stage ?? '', mentions: e.mentions ?? [], consult: e.consult === true, fill: e.fill ?? null });
      if (e.kind === 'cc') for (const id of e.to) participant(s, id)?.ccQueue.push(e.seq);
      break;
    }
    case 'participant_created': {
      if (p) {
        // 0.10 (R404): a one-shot recorder session retires the one before it (the resident session of an older room too).
        if (e.reason === 'one_shot' && p.agentId && p.agentId !== e.agent_id && !p.retiredAgentIds.includes(p.agentId)) p.retiredAgentIds.push(p.agentId);
        p.agentId = e.agent_id ?? null; if (e.agent_id) p.agentIds.push(e.agent_id); p.closedObserved = false;
        p.reopenedNatively = false;
        p.closedInGeneration = false;
        p.archived = false;
        p.sessionChangeReason = e.reason ?? null;
        if (e.user_config) p.userConfig = { skipUserInstructions: e.user_config.skip_user_instructions, env: e.user_config.env };
        p.systemPromptVersion = e.system_prompt?.version ?? null;
        p.lastReportedUsed = null;
        // 0.8: the session was created with these values, so they are applied by definition.
        p.configApplied = { model: e.model, thinking: e.thinking ?? null, mode: e.mode };
        p.configLog.push({ seq: e.seq, config: p.configApplied });
      }
      break;
    }
    case 'dispatch_queued': {
      const d: DispatchState = {
        seq: e.seq, messageId: e.messageId, participantId: e.participant_id!, kind: e.kind, stage: s.stage ?? '', stageRunId: e.stage_run_id ?? s.stageRunId ?? '',
        round: e.round, countsRound: e.counts_round, ccSeqs: e.cc_seqs, text: e.text, phase: 'queued', queuedAt: e.ts, acceptedAt: null, endedAt: null,
        runMs: 0, waitMs: 0, runningSince: null, waitingSince: null, permission: null, replySeq: null, error: null, interruptRequested: false, resent: 0, confirmed: false,
        acceptedRecorded: false, unknownSeen: false, batchId: e.batch_id ?? null, context: e.context ?? null, compact: e.compact ?? null,
        relayId: e.relay_id ?? null, relayStep: e.relay_step ?? null, snapshot: e.snapshot ? { cutoffSeq: e.snapshot.cutoff_seq, summaryRevision: e.snapshot.summary_revision } : null,
        agentId: e.agent_id ?? null,
      };
      s.dispatches[e.seq] = d;
      s.byMessageId[e.messageId] = e.seq;
      s.dispatchTotal++;
      if (e.counts_round && e.round !== null) s.round = Math.max(s.round, e.round);
      const batch = batchById(s, e.batch_id);
      if (batch) batch.dispatches.push(e.seq);
      relayById(s, e.relay_id)?.dispatches.push(e.seq);
      if (p) {
        p.dispatches.push(e.seq);
        if (e.kind !== 'rebuild') p.dispatchCount++;
        p.handover = false;
      }
      break;
    }
    case 'delivered': {
      if (p) p.ccQueue = p.ccQueue.filter(seq => seq !== e.cc_seq);
      break;
    }
    case 'dispatch_accepted': {
      // R16: a dispatch accepted by a session we had seen closed means Paseo reopened it as it was;
      // the environment given at creation (e.g. the CLAUDE.md switch) is not part of that reopen.
      if (p?.closedObserved) { p.reopenedNatively = true; p.closedObserved = false; }
      if (p) p.archived = false;
      const d = dispatchByMessageId(s, e.messageId);
      if (d && e.agent_id) d.agentId = e.agent_id;
      if (d && (d.phase === 'queued' || d.phase === 'unknown')) {
        d.phase = 'accepted';
        d.acceptedAt = d.acceptedAt ?? e.ts;
        d.runningSince = e.ts;
      }
      if (d && !d.acceptedRecorded && p) p.dispatchedChars += d.text.length;
      if (d) d.acceptedRecorded = true;
      if (p) p.closedObserved = false;
      break;
    }
    case 'dispatch_unknown': {
      const d = dispatchByMessageId(s, e.messageId);
      if (d) { d.phase = 'unknown'; d.error = e.error; d.unknownSeen = true; }
      break;
    }
    case 'dispatch_resent': {
      const d = dispatchByMessageId(s, e.messageId);
      if (d) { d.resent++; if (d.phase === 'unknown') d.phase = 'queued'; }
      break;
    }
    case 'dispatch_confirmed': {
      const d = dispatchByMessageId(s, e.messageId);
      if (p) p.archived = false;
      if (d && e.agent_id) d.agentId = e.agent_id;
      if (d && d.phase === 'unknown') { d.phase = 'accepted'; d.confirmed = true; d.acceptedAt = d.acceptedAt ?? e.ts; d.runningSince = e.ts; }
      if (d && !d.acceptedRecorded && p) p.dispatchedChars += d.text.length;
      if (d) d.acceptedRecorded = true;
      break;
    }
    case 'dispatch_superseded': {
      const d = dispatchByMessageId(s, e.messageId);
      if (d && isOpenPhase(d.phase)) { stopClock(d, e.ts); d.phase = 'superseded'; d.endedAt = e.ts; d.error = e.reason; }
      break;
    }
    case 'turn_started': {
      const d = dispatchByMessageId(s, e.messageId);
      if (d && d.phase === 'queued') { d.phase = 'accepted'; d.acceptedAt = e.ts; d.runningSince = e.ts; }
      if (p) { p.closedObserved = false; p.archived = false; }
      break;
    }
    case 'permission_waiting': {
      const d = p ? currentDispatch(s, p.participant_id) : null;
      if (d && isOpenPhase(d.phase)) {
        if (d.runningSince) { d.runMs += ms(d.runningSince, e.ts); d.runningSince = null; }
        if (!d.waitingSince) d.waitingSince = e.ts;
        d.phase = 'waiting';
        d.permission = { id: e.permission_id, name: e.name, kind: e.kind, title: e.title };
      }
      break;
    }
    case 'permission_resolved': {
      const d = p ? currentDispatch(s, p.participant_id) : null;
      if (d && d.phase === 'waiting' && d.permission?.id === e.permission_id) {
        if (d.waitingSince) { d.waitMs += ms(d.waitingSince, e.ts); d.waitingSince = null; }
        d.runningSince = e.ts;
        d.phase = 'accepted';
        d.permission = null;
      }
      break;
    }
    case 'turn_completed': {
      const d = dispatchByMessageId(s, e.messageId);
      if (d) { stopClock(d, e.ts); d.runMs = e.run_ms; d.waitMs = e.wait_ms; d.phase = 'completed'; d.endedAt = e.ts; d.replySeq = e.seq; d.permission = null; }
      s.replies.push({ seq: e.seq, ts: e.ts, participantId: e.participant_id!, messageId: e.messageId, kind: d?.kind ?? 'task', stage: d?.stage ?? s.stage ?? '', stageRunId: d?.stageRunId ?? '', text: e.text, parse: e.parse, usage: e.usage, runMs: e.run_ms, waitMs: e.wait_ms, toolCount: e.tools.count, files: e.tools.files });
      if (p) {
        if (e.usage.source === 'reported' && e.usage.tokens !== null) p.tokens += e.usage.tokens;
        else if (e.usage.source === 'estimated' && e.usage.tokens !== null) { p.tokensEstimated += e.usage.tokens; p.usageUnknownTurns++; }
        else p.usageUnknownTurns++;
        if (typeof e.usage.context_window_max_tokens === 'number') p.contextMaxTokens = e.usage.context_window_max_tokens;
        if (typeof e.usage.context_window_used_tokens === 'number') {
          const used = e.usage.context_window_used_tokens;
          // 0.9 (§9.1): kept for the engine's usage-drop fallback; the reset itself is context_compacted.
          p.lastReportedUsed = { seq: e.seq, tokens: used };
          p.contextUsedTokens = used;
          p.contextEstimated = false;
        } else {
          p.contextUsedTokens = Math.ceil(p.dispatchedChars * 1.2);
          p.contextEstimated = true;
        }
      }
      break;
    }
    case 'turn_failed':
    case 'turn_canceled': {
      const d = dispatchByMessageId(s, e.messageId);
      if (d && isOpenPhase(d.phase)) { stopClock(d, e.ts); d.runMs = e.run_ms; d.waitMs = e.wait_ms; d.phase = e.event === 'turn_failed' ? 'failed' : 'canceled'; d.endedAt = e.ts; d.error = e.event === 'turn_failed' ? e.error : e.reason; d.permission = null; }
      break;
    }
    case 'skipped': {
      const d = dispatchByMessageId(s, e.messageId);
      if (d) { stopClock(d, e.ts); d.phase = 'skipped'; d.endedAt = d.endedAt ?? e.ts; d.error = e.reason; d.permission = null; }
      break;
    }
    case 'participant_closed': { if (p) { p.closedObserved = true; p.closedInGeneration = true; } break; }
    case 'participant_rebuilt': {
      if (p) {
        p.rebuilt.push({ oldAgentId: e.old_agent_id, newAgentId: e.new_agent_id, seq: e.seq });
        p.agentId = e.new_agent_id; if (!p.agentIds.includes(e.new_agent_id)) p.agentIds.push(e.new_agent_id); p.closedObserved = false;
        p.reopenedNatively = false;
        p.closedInGeneration = false;
        p.sessionChangeReason = e.reason ?? null;
        p.generationSeq = e.seq; // §3.4: what the old session received no longer counts
        p.contextUsedTokens = 0;
        p.contextEstimated = false;
        p.dispatchedChars = 0;
        p.contextSwapDeferredSeq = 0;
        newGeneration(p);
        // 0.8: a rebuilt session is created with the expected config.
        p.archived = false;
        p.configApplied = { ...p.configExpected };
        p.configLog.push({ seq: e.seq, config: p.configApplied });
      }
      break;
    }
    case 'participant_rotated': {
      if (p) {
        p.rotated.push({ oldAgentId: e.old_agent_id, newAgentId: e.new_agent_id, seq: e.seq, usedTokens: e.used_tokens, estimated: e.estimated, summaryVersion: e.summary_version });
        p.agentId = e.new_agent_id;
        if (!p.agentIds.includes(e.new_agent_id)) p.agentIds.push(e.new_agent_id);
        p.closedObserved = false;
        p.reopenedNatively = false;
        p.closedInGeneration = false;
        p.sessionChangeReason = 'context_swap';
        p.generationSeq = e.seq;
        p.contextUsedTokens = 0;
        p.contextEstimated = false;
        p.dispatchedChars = 0;
        p.contextSwapDeferredSeq = 0;
        newGeneration(p);
        p.archived = false;
        p.configApplied = { ...p.configExpected };
        p.configLog.push({ seq: e.seq, config: p.configApplied });
      }
      break;
    }
    case 'participant_removed': {
      // 0.9 (R233): a removed target hands the default recipient back to everyone.
      if (p && s.target === p.participant_id) {
        s.target = 'all';
        s.targetChanges.push({ seq: e.seq, ts: e.ts, target: 'all', reason: 'removed' });
      }
      if (p) {
        p.removed = true; p.removedReason = e.reason;
        for (const seq of p.dispatches) {
          const d = s.dispatches[seq];
          if (d && isOpenPhase(d.phase)) { stopClock(d, e.ts); d.phase = 'canceled'; d.endedAt = e.ts; d.error = '移出'; }
        }
      }
      break;
    }
    case 'interrupt_requested': {
      if (room) { if (p) p.interruptPending = true; }
      else s.interrupt = { pending: s.template === 'implementation', seq: e.seq, participantId: e.participant_id ?? null };
      const d = dispatchByMessageId(s, e.messageId);
      if (d) d.interruptRequested = true;
      break;
    }
    case 'interrupt_confirmed': {
      if (room) { if (p) p.interruptPending = false; }
      else s.interrupt = { pending: false, seq: e.seq, participantId: null };
      break;
    }
    case 'rounds_extended': {
      // Old discussion records only: the ceiling moved, nothing else did.
      s.settings = { ...s.settings, guards: { ...s.settings.guards, discussion_rounds: e.to } };
      s.roundsExtendedLog.push({ seq: e.seq, ts: e.ts, from: e.from, to: e.to, note: e.note });
      break;
    }
    case 'gate_confirmed': {
      const relay = relayById(s, e.relay_id);
      if (relay) {
        relay.decisions.push({ seq: e.seq, ts: e.ts, gate: e.gate, confirmed: true, version: e.version, note: e.note, outcome: e.outcome ?? null, requestId: e.request_id ?? null });
        if (e.gate === 'sheet' && e.version !== null) {
          relay.confirmed = { version: e.version, sha256: e.artifacts[0]?.sha256 ?? '', seq: e.seq, ack: e.ack_missing_sections, note: e.note };
          relay.step = 'execute';
        }
        break;
      }
      s.gates.push({ gate: e.gate, confirmed: true, version: e.version, seq: e.seq, note: e.note });
      if (e.gate === 'sheet' && e.version !== null) s.confirmedSheet = { version: e.version, sha256: e.artifacts[0]?.sha256 ?? '', seq: e.seq, ack: e.ack_missing_sections };
      break;
    }
    case 'gate_rejected': {
      const relay = relayById(s, e.relay_id);
      if (relay) {
        relay.decisions.push({ seq: e.seq, ts: e.ts, gate: e.gate, confirmed: false, version: e.version, note: e.note, outcome: null, requestId: e.request_id ?? null });
        if (e.gate === 'sheet') relay.step = 'sheet';
        if (e.gate === 'verify') { relay.rework++; relay.step = 'execute'; }
        break;
      }
      s.gates.push({ gate: e.gate, confirmed: false, version: e.version, seq: e.seq, note: e.note });
      if (e.gate === 'verify') s.rework++;
      break;
    }
    case 'handover_claimed': {
      s.handover = { pending: true, participantId: e.participant_id ?? null, seq: e.seq };
      s.handoverClaims.push({ seq: e.seq, participantId: e.participant_id ?? '', turnId: e.turnId ?? null });
      if (p) p.handover = true;
      break;
    }
    case 'auto_resumed': {
      s.handover = { pending: false, participantId: null, seq: null };
      for (const q of sessions(s)) q.handover = false;
      break;
    }
    case 'stop': {
      s.stop = { seq: e.seq, reason: e.reason, message: e.message, detail: e.detail, cleared: null, clearedAction: null };
      s.stops.push(s.stop);
      if (e.reason === 'token_limit') s.tokenHold = true;
      break;
    }
    case 'stop_cleared': {
      if (room && e.stop_seq !== undefined) {
        // room-1: several stops can be open at once; a clear names the one it answers.
        const target = s.stops.find(x => x.seq === e.stop_seq);
        if (target) {
          target.cleared = e.seq;
          target.clearedAction = e.action;
          if (e.action === 'skip_summary') {
            const b = batchById(s, target.detail.batch_id as string | undefined);
            if (b) b.skipSummary = true;
            const relay = relayById(s, target.detail.relay_id as string | undefined);
            if (relay) relay.skipSummary = true;
          }
          if (e.action === 'context_swap_continue') {
            const deferred = participant(s, String(target.detail.participant_id ?? ''));
            if (deferred) deferred.contextSwapDeferredSeq = e.seq;
          }
          // 0.9 (R236): the host's answer to a swap suggestion.
          if (target.reason === 'context_swap_suggested') {
            const q = participant(s, String(target.detail.participant_id ?? ''));
            if (q && e.action === 'context_swap_defer') q.swapDeferredTokens = q.contextUsedTokens ?? Number(target.detail.used_tokens ?? 0);
            if (q && e.action === 'context_swap_now') q.swapApprovedSeq = e.seq;
          }
        }
        if (s.stop && s.stop.seq === e.stop_seq) s.stop = null;
      } else {
        if (s.stop) { s.stop.cleared = e.seq; s.stop.clearedAction = e.action; }
        s.stop = null;
        if (e.reason === 'token_limit') s.tokenHold = false;
      }
      break;
    }
    case 'artifact_written': {
      s.artifacts.push({ kind: e.kind, version: e.version, artifacts: e.artifacts, seq: e.seq, relayId: e.relay_id ?? null });
      const a = e.artifacts[0];
      const relay = relayById(s, e.relay_id);
      if (relay) {
        const task = relay.flow === 'task';
        // Task flow has no review/decide gates: the 任务说明 goes straight to execution, and a
        // verification report stays in 'verify' until the runner closes the relay in the same tick.
        if (e.kind === 'sheet' && a && e.version !== null) { relay.sheets.push({ version: e.version, path: a.path, sha256: a.sha256, missing: e.missing_sections, seq: e.seq, sourceSeq: e.source_seq, text: e.text ?? null }); relay.step = task ? 'execute' : 'review'; }
        if (e.kind === 'delivery' && a && e.version !== null) { relay.deliveries.push({ round: e.version, path: a.path, sha256: a.sha256, seq: e.seq, sourceSeq: e.source_seq, sheetVersion: e.sheet_version }); relay.step = 'verify'; }
        if (e.kind === 'verify_report' && a && e.version !== null) { relay.reports.push({ round: e.version, path: a.path, sha256: a.sha256, seq: e.seq, sourceSeq: e.source_seq, sheetVersion: e.sheet_version }); relay.step = task ? 'verify' : 'decide'; }
        break;
      }
      if (e.kind === 'sheet' && a && e.version !== null) s.sheets.push({ version: e.version, path: a.path, sha256: a.sha256, missing: e.missing_sections, seq: e.seq, sourceSeq: e.source_seq, text: e.text ?? null });
      if (e.kind === 'delivery' && a && e.version !== null) s.deliveries.push({ round: e.version, path: a.path, sha256: a.sha256, seq: e.seq, sourceSeq: e.source_seq, sheetVersion: e.sheet_version });
      if (e.kind === 'verify_report' && a && e.version !== null) s.reports.push({ round: e.version, path: a.path, sha256: a.sha256, seq: e.seq, sourceSeq: e.source_seq, sheetVersion: e.sheet_version });
      break;
    }
    case 'code_state': {
      const relay = relayById(s, e.relay_id);
      (relay ? relay.codeStates : s.codeStates).push({ phase: e.phase, round: e.round, state: e.state, seq: e.seq });
      break;
    }
    case 'anonymized': { s.anonymized = e.order; break; }
    case 'verdict': { s.verdict = { choice: e.choice, proposal: e.proposal, note: e.note, seq: e.seq }; break; }
    case 'lock_waiting':
    case 'lock_acquired':
    case 'lock_released': {
      const lock = e.event === 'lock_waiting' ? { state: 'waiting' as const, holderRoomId: e.holder_room_id, holderName: e.holder_name, projectKey: e.project_key }
        : e.event === 'lock_acquired' ? { state: 'held' as const, holderRoomId: s.roomId, holderName: s.shortName, projectKey: e.project_key }
          : { state: 'released' as const, holderRoomId: null, holderName: null, projectKey: e.project_key };
      const relay = relayById(s, e.relay_id);
      if (relay) relay.lock = lock; else s.lock = lock;
      break;
    }
    case 'participant_config_changed': {
      if (p) {
        p.configExpected = { model: e.model, thinking: e.thinking, mode: e.mode }; p.configChangedSeq = e.seq; p.configUnchecked = e.unchecked ?? false;
        p.configChanges.push({ seq: e.seq, ts: e.ts, config: p.configExpected, previous: e.previous });
      }
      break;
    }
    case 'participant_config_applied': {
      if (p) {
        p.configApplied = { model: e.model, thinking: e.thinking, mode: e.mode };
        p.configLog.push({ seq: e.seq, config: p.configApplied });
        // 0.8 (R203): the session now really runs these values — the spec fields and the
        // capability-derived write/resume follow the applied mode.
        p.model = e.model; p.thinking = e.thinking; p.mode = e.mode;
        if (e.caps) { p.write = e.caps.write; p.resume = e.caps.resume; }
      }
      break;
    }
    case 'sessions_archived': {
      const failed = new Set((e.failed ?? []).map(f => f.agent_id));
      s.sessionArchives.push({ seq: e.seq, reason: e.reason, agentIds: e.agent_ids, failed: e.failed ?? [] });
      for (const q of sessions(s)) if (q.agentId && e.agent_ids.includes(q.agentId) && !failed.has(q.agentId)) q.archived = true;
      break;
    }
    // ---------------- 0.9
    case 'target_changed': {
      s.target = e.target;
      s.targetChanges.push({ seq: e.seq, ts: e.ts, target: e.target, reason: 'host' });
      break;
    }
    case 'entries_withheld': {
      if (p) for (const seq of e.seqs) if (!p.withheld.includes(seq)) p.withheld.push(seq);
      break;
    }
    case 'native_turn': {
      s.nativeTurns.push({ seq: e.seq, ts: e.ts, participantId: e.participant_id!, agentId: e.agent_id ?? null, turnId: e.turn_id, hostText: e.host_text, replyText: e.reply_text, files: e.files ?? [], claimSeq: e.claim_seq ?? null });
      if (p) {
        p.handover = false;
        // §9.3: the session's usage moves with native turns too — the swap threshold reads it.
        if (typeof e.usage?.context_window_max_tokens === 'number') p.contextMaxTokens = e.usage.context_window_max_tokens;
        if (typeof e.usage?.context_window_used_tokens === 'number') {
          p.contextUsedTokens = e.usage.context_window_used_tokens;
          p.contextEstimated = false;
          p.lastReportedUsed = { seq: e.seq, tokens: e.usage.context_window_used_tokens };
        }
      }
      break;
    }
    case 'native_turn_missed': {
      s.nativeMissed.push({ seq: e.seq, ts: e.ts, participantId: e.participant_id!, turnId: e.turn_id, reason: e.reason, claimSeq: e.claim_seq ?? null });
      if (p) p.handover = false;
      break;
    }
    case 'context_compacted': {
      // §9.1: the CLI compacted its history — constraints and the room line given once may be gone.
      if (p) {
        p.introResetSeq = e.seq;
        p.compactions.push({ seq: e.seq, ts: e.ts, agentId: e.agent_id ?? null, source: e.source, trigger: e.trigger ?? null, preTokens: e.pre_tokens ?? null, timelineSeq: e.timeline_seq ?? null });
      }
      break;
    }
    // ---------------- 0.10
    case 'intro_regive_requested': {
      // R407: the next package gives this participant its opening again, as after a self-compaction.
      if (p) { p.introResetSeq = e.seq; p.regiveSeq = e.seq; }
      break;
    }
    case 'brief_written': {
      s.briefs.push({ seq: e.seq, ts: e.ts, version: e.version, path: e.path, sha256: e.sha256, pins: e.pins, summaryRevision: e.summary_revision, openingSeq: e.opening_seq });
      break;
    }
    case 'context_swap_suggested': {
      // A stop for this participant only: the banner text is built by the view from `detail`.
      s.stop = { seq: e.seq, reason: 'context_swap_suggested', message: '', detail: { blocking: false, participant_id: e.participant_id, used_tokens: e.used_tokens, max_tokens: e.max_tokens, threshold: e.threshold, estimated: e.estimated ?? false }, cleared: null, clearedAction: null };
      s.stops.push(s.stop);
      break;
    }
    case 'room_closed': { s.closed = { outcome: e.outcome, seq: e.seq, ts: e.ts, sessions: e.sessions ?? null }; break; }
    case 'room_reopened': {
      if (s.closed) {
        s.reopens.push({
          closeSeq: s.closed.seq, closedAt: s.closed.ts,
          previousOutcome: e.previous_outcome, previousFinishNote: s.finish?.note ?? '',
          reopenSeq: e.seq, reopenedAt: e.ts, note: e.note,
        });
      }
      s.closed = null;
      s.finish = null;
      s.stageRuns.talk = (s.stageRuns.talk ?? 0) + 1;
      s.stage = 'talk';
      s.stageRunId = `talk-${s.stageRuns.talk}`;
      s.stageHistory.push({ stage: 'talk', seq: e.seq, ts: e.ts, reason: '房间续接' });
      break;
    }
    // ---------------- room-1
    case 'batch_opened': {
      s.batches.push({ id: e.batch_id, hostSeq: e.host_message_seq, openedSeq: e.seq, openedAt: e.ts, to: e.to, mode: e.mode, quoteSeqs: e.quote_seqs, frozen: null, withdrawn: null, skipSummary: false, dispatches: [] });
      break;
    }
    case 'batch_frozen': {
      const b = batchById(s, e.batch_id);
      if (b) b.frozen = { seq: e.seq, cutoffSeq: e.cutoff_seq, summary: e.summary, pins: e.pins };
      break;
    }
    case 'batch_withdrawn': {
      const b = batchById(s, e.batch_id);
      if (b) b.withdrawn = { seq: e.seq, reason: e.reason ?? 'host' };
      break;
    }
    case 'pin_changed': {
      if (e.action === 'pin' || e.action === 'replace') {
        s.pins.push({ id: e.pin_id, sourceSeq: e.source_seq, version: 1, status: 'active', replaces: e.replaces, replacedBy: null, seq: e.seq, changedSeq: e.seq });
      }
      const revoked = e.action === 'unpin' ? e.pin_id : e.action === 'replace' ? e.replaces : null;
      const old = revoked ? s.pins.find(x => x.id === revoked) : null;
      if (old && old.status === 'active') {
        old.status = 'revoked'; old.version++; old.changedSeq = e.seq;
        if (e.action === 'replace') old.replacedBy = e.pin_id;
      }
      break;
    }
    case 'summary_revision': {
      s.summaries.push({ seq: e.seq, ts: e.ts, summaryId: e.summary_id, revision: e.revision, throughSeq: e.through_seq, text: e.text, author: e.author, reason: e.reason, note: e.note, inputSeqs: e.input_seqs, inputSha256: e.input_sha256, doubt: e.doubt ?? null });
      break;
    }
    case 'summary_failed': {
      s.summaryFailures.push({ seq: e.seq, ts: e.ts, reason: e.reason, fromSeq: e.from_seq, toSeq: e.to_seq, inputSha256: e.input_sha256, batchId: e.batch_id ?? null, purpose: e.purpose ?? null, detail: e.detail ?? null });
      break;
    }
    case 'limit_raised': {
      s.settings = { ...s.settings, guards: { ...s.settings.guards, [e.guard]: e.to } };
      s.limitRaises.push({ seq: e.seq, ts: e.ts, guard: e.guard, from: e.from, to: e.to, note: e.note });
      break;
    }
    case 'focus_changed': { s.focus = e.text ? { text: e.text, seq: e.seq, ts: e.ts } : null; s.focusSeq = e.seq; break; }
    case 'final_marked': { s.finals.push({ replySeq: e.reply_seq, version: e.final_version, seq: e.seq, ts: e.ts, unmarkedSeq: null }); break; }
    case 'final_unmarked': {
      const f = s.finals.find(x => x.replySeq === e.reply_seq && x.version === e.final_version && x.unmarkedSeq === null);
      if (f) f.unmarkedSeq = e.seq;
      break;
    }
    case 'finish_requested': { s.finish = { note: e.note, finalSummary: e.final_summary, seq: e.seq, outcome: 'finished', sessions: e.sessions ?? 'archive' }; break; }
    case 'abandon_requested': { s.finish = { note: e.note, finalSummary: false, seq: e.seq, outcome: 'abandoned', sessions: e.sessions ?? 'archive' }; break; }
    case 'conclusion_exported': { s.conclusionExport = { path: e.path, sha256: e.sha256, error: null, seq: e.seq, replaced: e.replaced ?? null }; break; }
    case 'conclusion_export_failed': { s.conclusionExport = { path: e.path, sha256: null, error: e.error, seq: e.seq, replaced: null }; break; }
    case 'relay_started': {
      const x = e.executor;
      const task = e.flow === 'task';
      s.relays.push({
        id: e.relay_id, n: e.n, seq: e.seq, ts: e.ts, flow: task ? 'task' : null,
        hostSeq: e.host_seq ?? null, quoteSeqs: e.quote_seqs ?? [], reusedFrom: x.reused_from ?? null,
        basis: e.basis ? { replySeq: e.basis.reply_seq, version: e.basis.final_version } : null,
        writer: e.writer, verifier: e.verifier, verifierSession: e.verifier_session === 'fresh' ? 'fresh' : 'participant', executorId: x.participant_id, note: e.note, sheetSections: e.sheet_sections,
        step: task && !e.writer ? 'execute' : 'sheet',
        sheets: [], confirmed: null, deliveries: [], reports: [], codeStates: [], rework: 0, decisions: [],
        lock: { state: 'none', holderRoomId: null, holderName: null, projectKey: null }, nodes: [], closed: null, dispatches: [], skipSummary: false,
      });
      // Reused executor session (0.7): the participant already exists and keeps its session;
      // it now belongs to the new relay. A fresh executor gets a new ParticipantState.
      const reused = x.reused_from ? s.executors.find(p => p.participant_id === x.participant_id) : undefined;
      if (reused) reused.relayId = e.relay_id;
      else s.executors.push({ ...sessionState({ participant_id: x.participant_id, provider: x.provider, model: x.model, mode: x.mode, thinking: x.thinking ?? null, unchecked: x.unchecked ?? false, role: 'executor', label: x.label, write: x.write, resume: x.resume, env: x.env }), relayId: e.relay_id, joined: x.joined });
      // 0.10 (R403): the dispatch's own verifier session, next to the executors (never reused).
      const v = e.verifier_session === 'fresh' ? e.verifier_spec : undefined;
      if (v && !s.executors.some(p => p.participant_id === v.participant_id)) {
        s.executors.push({ ...sessionState({ participant_id: v.participant_id, provider: v.provider, model: v.model, mode: v.mode, thinking: v.thinking ?? null, unchecked: v.unchecked ?? false, role: 'verifier', label: v.label, write: v.write, resume: v.resume, env: v.env }), relayId: e.relay_id, joined: false });
      }
      break;
    }
    case 'relay_node': { relayById(s, e.relay_id)?.nodes.push({ seq: e.seq, ts: e.ts, node: e.node, text: e.text, outcome: e.outcome ?? null, reason: e.reason ?? null, verdict: e.verdict ?? null }); break; }
    case 'relay_closed': {
      const relay = relayById(s, e.relay_id);
      if (relay) { relay.closed = { outcome: e.outcome, seq: e.seq, ts: e.ts, note: e.note ?? relay.decisions.at(-1)?.note ?? '', reason: e.reason ?? null, verdict: e.verdict ?? null }; relay.step = 'closed'; }
      break;
    }
    default: break;
  }
  return s;
}

export function foldEvents(events: readonly RoomEvent[]): RoomState {
  let state: RoomState | null = null;
  for (const e of events) state = reduce(state, structuredCloneEvent(e));
  if (!state) throw new Error('记录为空');
  return state;
}

// Events are treated as immutable; the reducer keeps references to arrays inside them.
export function structuredCloneEvent(e: RoomEvent): RoomEvent {
  return JSON.parse(JSON.stringify(e)) as RoomEvent;
}

/** Live clocks for a dispatch at `now` (runtime excludes permission waiting). */
export function clocks(d: DispatchState, now: string): { runMs: number; waitMs: number } {
  return {
    runMs: d.runMs + (d.runningSince ? ms(d.runningSince, now) : 0),
    waitMs: d.waitMs + (d.waitingSince ? ms(d.waitingSince, now) : 0),
  };
}

export function replyFor(state: RoomState, d: DispatchState | null): Reply | null {
  if (!d || d.replySeq === null) return null;
  return state.replies.find(r => r.seq === d.replySeq) ?? null;
}
