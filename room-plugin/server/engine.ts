// The room engine: turns host actions and daemon observations into JSONL events,
// and performs the side effects those events call for (create, send, wait, cancel).
// Rules kept here on purpose:
//  - an event is written (and flushed) before the side effect it describes;
//  - a retry reuses the dispatch_queued text and messageId verbatim;
//  - closed sessions are only reopened by a dispatch; nothing here reads a timeline
//    except readReply for a turn that just ended on an open session;
//  - no process is looked up or killed; no permission is answered.
//
// Two kinds of record: the one room (protocol room-1) and old records (0.1 / old 0.2 discussion
// and implementation), which are read only (R4). The relay of a room (§4) is decided in relay.ts
// and runs through the same worker loop.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isPluginMessageId, messageIdFor, ROOM_PROTOCOL, type AttachMode, type CompactInfo, type ParticipantSpec, type RoomEvent, type StopReason, type GuardSettings, type ContextSettings } from '../shared/core/record.ts';
import { batchById, clocks, configEquals, currentDispatch, dispatchByMessageId, isOpenPhase, openRelay, participant, RECORDER_ID, relayById, replyFor, sessions, type BatchState, type DispatchState, type ParticipantState, type RelayState, type RoomState } from '../shared/core/state.ts';
import {
  activePins, ALIASES, askCount, askOrdinal, batchBoundaries, batchStatus, checkSummaryReply, contextSettings, conversationEntries, currentSummary, FOCUS_MAX, holdings, isOwnOrShared, latestBoundary,
  missingRecipients, nextPinId, openStops, pinById, pinnedChars, rebuildPackage, recorderInputFor, sayBlocker, sayPackage, sessionWho, SUMMARY_FAILURE_LABEL, SUMMARY_ID, type BatchSnapshot, type SayOutcome,
} from '../shared/core/context.ts';
import { contextSwapDue, contextSwapFailedMessage, contextSwapThreshold, estimateTokens, openCompact, roomActions, shouldKeepUserConfig, stageByAction, tokensExceeded, turnLimit, type LiveStatus } from '../shared/core/flow.ts';
import { extractBlock } from '../shared/core/parse.ts';
import { defaultVerifier, docBlock, relaySettlePending, reusableExecutor, settleMarked, specPackage, taskExecutePackage } from '../shared/core/relay.ts';
import { renderPrompt } from '../shared/core/pack.ts';
import { capabilityFor, defaultRecorderEntry, type TemplateDef } from '../shared/core/templates.ts';
import { conclusionMarkdown } from '../shared/core/conclusion.ts';
import { oneShotDebts, oneShotDone, recorderSessionFor } from '../shared/core/oneshot.ts';
import { BRIEF_FILE, briefBasis, briefChange, briefDue, briefFor, briefMarkdown } from '../shared/core/brief.ts';
import { pathInside, templateRootAfterProject, uniqueDir, validTimeZone, zonedStamp } from '../shared/core/paths.ts';
import { conclusionExportDirFor, dataHome, guardSettings, loadCatalog, recordDirFor, type Catalog } from './config.ts';
import { handoffLock, projectKey, readLock, readPrefs, releaseLock, RoomStore, sha256, writeAtomic, writePrefs, type Room } from './store.ts';
import { SendError, type AgentBrief, type RoomAdapter } from './adapter/paseo.ts';
import { checkSessionConfig, shapeModelList, type ModelListView } from '../shared/core/models.ts';
import { providerDisplayName } from '../shared/core/provider-policy.ts';
import { RelayError, RelayRunner, type TaskConfigCheck } from './relay.ts';

export {PLUGIN_VERSION} from '../shared/version.ts';
import {PLUGIN_VERSION} from '../shared/version.ts';

export class ActionError extends Error {
  readonly code: string;
  constructor(message: string, code = 'rejected') { super(message); this.code = code; }
}

export interface ParticipantInput { provider: string; model: string | null; mode: string | null; thinking?: string | null; role?: string | null; label?: string | null; loadUserConfig?: boolean }
export type GuardInput = Partial<Record<'discussion_turn_minutes' | 'sheet_turn_minutes' | 'implement_turn_minutes' | 'verify_turn_minutes' | 'ask_limit' | 'rework_limit' | 'token_budget' | 'context_swap_tokens', number>>;
export interface CreateSpec {
  template: 'room';
  shortName: string;
  projectDir: string;
  recordDir?: string | null;
  participants: ParticipantInput[];
  /** room-1: the recorder; the default follows §10. */
  recorder?: { provider: string; model: string | null; mode: string | null; thinking?: string | null } | null;
  guards?: GuardInput;
  context?: Partial<ContextSettings>;
  defaultMode?: AttachMode;
  requestId?: string;
}

const SHORT_NAME = /^[\p{Script=Han}A-Za-z0-9-]{1,24}$/u;
const PARTICIPANT_STOPS: StopReason[] = ['outcome_unknown', 'key_conflict', 'reopen_failed', 'send_failed', 'context_swap_failed', 'config_apply_failed', 'create_failed'];
/** 0.10 r1 (W3): tries at creating a session for one dispatch before the room stops and asks. */
const CREATE_TRIES = 3;

/** 0.10 r1 (W3): Paseo refused to create a session — counted per dispatch, never retried silently for ever. */
class CreateError extends Error {}
/** W1: how long closing a room waits for a send or an interrupt already under way, and for each stop call. */
const CLOSE_SETTLE_MS = 30_000;
const CLOSE_CANCEL_MS = 10_000;
/** §9.4: how long a session may refuse input as busy (NotSteerable) before the send counts as failing. */
const NOT_STEERABLE_GRACE_MS = 5 * 60_000;
/** 0.10 r1 (W1): a failed brief write is tried again after 2 s, then 4 s, 8 s … at most every 5 minutes. */
const BRIEF_RETRY_MS = 2000;
const BRIEF_RETRY_MAX_MS = 5 * 60_000;
/** R141: during the close-settle phase these are the only host actions still meaningful. */
const CLOSE_ACTIONS = new Set(['export', 'export_conclusion', 'summary_write', 'summary_retry', 'summary_skip']);

function describe(error: unknown): string { return error instanceof Error ? error.message : String(error); }
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** 0.9 (R234): the package carries an entry the host has since withheld from its participant. */
function carriesWithheld(state: RoomState, d: DispatchState): boolean {
  const withheld = participant(state, d.participantId)?.withheld ?? [];
  return withheld.length > 0 && (d.context?.raw ?? []).some(r => withheld.includes(r.seq));
}

export function defaultRecorder(catalog: Catalog, participants: readonly { provider: string }[]): { provider: string; model: null; mode: string | null; thinking: null } {
  return { ...defaultRecorderEntry(catalog.capabilities!, participants), model: null, thinking: null };
}

/** R119: one entry of a task preview — a rendered package or an explanatory note. */
export type TaskPreviewEntry =
  | { kind: 'say'; participantId: string; outcome: SayOutcome }
  | { kind: 'execute'; participantId: string; label: string; text: string; context: NonNullable<DispatchState['context']> }
  | { kind: 'later'; label: string; text: string };

export class RoomService {
  readonly store: RoomStore;
  catalog: Catalog;
  private readonly adapter: RoomAdapter;
  /** Plugin log line: room ids, event names and counts only — never reply text. */
  readonly log: (line: string) => void;
  readonly relay: RelayRunner;
  private live = new Map<string, AgentBrief>();
  private liveAt = 0;
  private liveOk = false;
  private readonly inflight = new Set<string>();
  private readonly interrupting = new Set<string>();
  /** 0.7.1-r1: dispatches whose stop call this process already sent — one cancel per dispatch per run; confirmation is re-checked every pass. */
  private readonly cancelSent = new Set<string>();
  /**
   * 0.7.1-r1 (R141): the close driver of a room whose durable intent (finish_requested /
   * abandon_requested) is being carried out. Resolves when room_closed lands — never earlier:
   * an unconfirmed stop keeps the room "closing" and the project occupied.
   */
  private readonly closing = new Map<string, { promise: Promise<void>; resolve: () => void; requestId: string | null }>();
  /** Rooms that cannot be written at all right now (project and record directory gone), with the reason. */
  readonly faults = new Map<string, string>();
  private readonly sendFailures = new Map<string, number>();
  /** 0.10 r1 (W3): per dispatch, session creations that failed in a row. */
  private readonly createFailures = new Map<string, number>();
  /** 0.10 r1 (W2): task executors' own turns (not sent by the room) to read for a compaction when they end. */
  private readonly pendingCompactScan = new Map<string, { roomId: string; participantId: string; agentId: string; turnId: string | null }>();
  /** 0.10 r1 (W1): per room, how many brief writes failed in a row and when to try again. */
  private readonly briefRetry = new Map<string, { failures: number; nextAt: number }>();
  /** §9.4: when a message first met a session that could not take input (NotSteerable). */
  private readonly notSteerableSince = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private stopped = false;
  readonly requestResults = new Map<string, unknown>();
  private readonly listeners = new Set<() => void>();
  private forceRebuild = new Set<string>();
  /** Old sessions created by automatic rotation are archived through Paseo; successful ids are memoized per worker run. */
  private readonly archivedRotations = new Set<string>();
  /** Creation grants a first send, never permission to read an unobserved timeline. */
  private readonly freshUnsentAgents = new Set<string>();
  /**
   * R238: turns claimed as native in this worker run, keyed `${roomId}:${claimSeq}` — memory only,
   * so a restart drops them (§8.2.4). `tainted` = the session closed or was archived meanwhile.
   */
  private readonly pendingNative = new Map<string, { roomId: string; participantId: string; agentId: string; turnId: string | null; claimSeq: number; stopSeq: number; tainted: string | null }>();

  constructor(options: { adapter: RoomAdapter; log: (line: string) => void; catalog?: Catalog }) {
    this.adapter = options.adapter;
    this.log = options.log;
    this.catalog = options.catalog ?? loadCatalog();
    this.store = new RoomStore(() => { for (const l of this.listeners) l(); }, { warn: line => this.log(line) });
    const service = this;
    this.relay = new RelayRunner({
      get catalog() { return service.catalog; },
      log: line => this.log(line),
      kick: () => this.kick(),
      queueCompact: (room, toSeq, purpose, requestId) => this.queueCompact(room, toSeq, purpose, null, requestId, false),
      recordDirsOn: dir => this.recordDirsOn(dir),
      lockHolderLive: id => this.lockHolderLive(id),
      projectAtRisk: key => this.projectAtRisk(key),
      lockSuccessor: (key, exceptRoomId) => this.lockSuccessor(key, exceptRoomId),
      wakeLockWaiters: () => this.kick(),
      sending: messageId => this.inflight.has(`send:${messageId}`),
      interrupt: (room, d, requestId) => { void this.interrupt(room, d, 'host', requestId); },
      ensureSettle: (room, relay) => this.ensureSettle(room, relay),
      cancelTurn: (room, d) => {
        const p = participant(room.state, d.participantId);
        if (p?.agentId) this.adapter.cancel(p.agentId).catch(error => this.log(`legacy relay cancel ${d.messageId}: ${describe(error)}`));
      },
      rulesInSession: (state, participantId) => this.rulesInSession(state, participantId),
    });
  }

  onChange(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }

  start(): void {
    if (!validTimeZone(this.catalog.defaults.timezone)) this.log(`invalid timezone ${this.catalog.defaults.timezone}; falling back to local time`);
    this.store.loadAll(this.log);
    const legacyOpen = [...this.store.rooms.values()].filter(r => !r.state.protocol && !r.state.closed).length;
    this.log(`loaded ${this.store.rooms.size} rooms${this.store.loadErrors.length ? `, ${this.store.loadErrors.length} failed` : ''}${legacyOpen ? `, ${legacyOpen} old rooms not closed (read only)` : ''}`);
    // R112: pre-0.7 relays that never closed are ended once, before the first tick.
    for (const room of this.store.rooms.values()) {
      if (room.state.controller || room.readOnlyReason) continue;
      try { this.relay.endLegacyRelays(room); } catch (error) { this.log(`room ${room.id} legacy relay end failed: ${describe(error)}`); }
    }
    // 0.7.1-r1: a 0.7.0 record can carry a closed task relay whose dispatch stayed open (the old
    // close ran before the outcome was known, and the live turn kept running). Fold what cannot
    // be live; mark the rest for the recovery pass — never confirm a stop that was not checked.
    for (const room of this.store.rooms.values()) {
      if (room.state.controller) continue;
      try { this.repairClosedTaskRelays(room); } catch (error) { this.log(`room ${room.id} task relay repair failed: ${describe(error)}`); }
    }
    this.sweepNativeClaims();
    // 0.10 (R406): a 项目简报.md deleted or edited while the plugin was down is written again from the record.
    for (const room of this.store.rooms.values()) {
      if (room.state.controller) continue;
      try { this.tryBrief(room, true); } catch (error) { this.log(`room ${room.id} brief check failed: ${describe(error)}`); }
    }
    this.timer = setInterval(() => void this.tick(), this.catalog.defaults.worker.tickMs);
    void this.tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.closing.size) {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled([...this.closing.values()].map(x => x.promise)),
          new Promise<void>(resolve => { deadline = setTimeout(resolve, CLOSE_SETTLE_MS + CLOSE_CANCEL_MS); }),
        ]);
      } finally {
        if (deadline !== undefined) clearTimeout(deadline);
      }
    }
  }

  /** The close of this room that is under way (W1/R141), for the RPC to wait on; null when there is none. */
  closingOf(room: Room): Promise<void> | null { return this.closing.get(room.id)?.promise ?? null; }

  templateFor(room: Room): TemplateDef {
    const t = this.catalog.templates[room.state.template];
    if (!t) throw new ActionError(`模板配置错误：${this.catalog.templateErrors[room.state.template] ?? '未加载'}`, 'template');
    return t;
  }

  liveStatus(agentId: string | null): LiveStatus | undefined {
    if (!agentId || !this.liveOk) return undefined;
    const a = this.live.get(agentId);
    if (!a) return 'missing';
    return a.status;
  }

  liveSnapshot(): Map<string, AgentBrief> { return this.live; }
  liveKnown(): boolean { return this.liveOk; }

  /** R201: the provider's live model list. A fetch failure is an empty list plus the reason — never a throw, never cached. */
  async providerModels(provider: string): Promise<ModelListView> {
    try { return shapeModelList(await this.adapter.listModels(provider)); }
    catch (error) { return shapeModelList(null, describe(error)); }
  }

  /**
   * R202/§8: check a room-creation spec's model+thinking against the live lists, one fetch per
   * provider. A fetched list refuses unknown values with a reason; an unreachable provider lets
   * the config through marked unchecked. Keys are the participant ids createRoom will assign.
   */
  async checkCreateConfig(spec: CreateSpec): Promise<Map<string, { unchecked: boolean; thinking: string | null }>> {
    const caps = this.catalog.capabilities;
    const label = (provider: string) => caps?.providers[provider]?.label ?? providerDisplayName(provider);
    const rows: { key: string; who: string; provider: string; model: string | null; thinking: string | null }[] = [
      ...spec.participants.map((p, i) => ({ key: `p${i + 1}`, who: p.label?.trim() || label(p.provider), provider: p.provider, model: p.model ?? null, thinking: p.thinking ?? null })),
      ...(spec.recorder ? [{ key: 'recorder', who: '记录员', provider: spec.recorder.provider, model: spec.recorder.model ?? null, thinking: spec.recorder.thinking ?? null }] : []),
    ];
    const lists = new Map<string, ModelListView>();
    for (const row of rows) if (!lists.has(row.provider)) lists.set(row.provider, await this.providerModels(row.provider));
    const out = new Map<string, { unchecked: boolean; thinking: string | null }>();
    for (const row of rows) {
      const check = checkSessionConfig(lists.get(row.provider)!, label(row.provider), { model: row.model, thinking: row.thinking });
      if (!check.ok) throw new ActionError(`${row.who}：${check.reason}`, 'config');
      out.set(row.key, { unchecked: check.unchecked, thinking: check.thinking });
    }
    return out;
  }

  /**
   * R203: the host-facing config change. The action itself only writes `participant_config_changed`
   * (intent); the engine aligns the session right before its next message. Guards: the participant
   * must be a discussion participant or the recorder (executor sessions are not configurable here),
   * `expect` must match the current expected config (stale window → nothing is written), and an
   * active dispatch refuses with「它正在回答，答完再改」.
   */
  async actConfig(room: Room, payload: Record<string, unknown>, requestId: string): Promise<{ seq: number }> {
    const s = room.state;
    const fault = this.faults.get(room.id);
    if (fault) throw new ActionError(fault, 'fault');
    if (!s.protocol) throw new ActionError('旧版只读房间不能改配置', 'read_only');
    if (s.closed) throw new ActionError('房间已结束，不能改配置', 'stale');
    if (this.closeActive(s)) throw new ActionError('房间正在结束，进行中的回合正在请求中断', 'stale');
    const norm = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));
    const pid = String(payload.participant_id ?? '');
    const p = s.participants.find(x => x.participant_id === pid) ?? (pid === RECORDER_ID ? s.recorder : null);
    if (!p) throw new ActionError(participant(s, pid) ? '执行方会话的配置不能在这里改' : '请选择参与者');
    if (p.removed) throw new ActionError(`${p.label} 已移出，不能改配置`);
    // model/thinking null = 跟随默认（Paseo 的 nullable 入参就是重置）；modeId 不接受 null，
    // 所以 mode 留空 = 这一项不变——记录里仍然写当前期望的那个 mode，不把「不变」伪装成「默认」。
    const cfg = { model: norm(payload.model), thinking: norm(payload.thinking), mode: norm(payload.mode) ?? p.configExpected.mode };
    const rawExpect = (payload.expect ?? {}) as Record<string, unknown>;
    if (!configEquals({ model: norm(rawExpect.model), thinking: norm(rawExpect.thinking), mode: norm(rawExpect.mode) }, p.configExpected)) {
      throw new ActionError('配置已经变过了，请刷新后重试', 'stale');
    }
    const d = currentDispatch(s, pid);
    if (d && isOpenPhase(d.phase)) throw new ActionError('它正在回答，答完再改', 'busy');
    const providerLabel = this.catalog.capabilities?.providers[p.provider]?.label ?? providerDisplayName(p.provider);
    // §8: permission choices come from the capability table; listModes is only a cross-check.
    if (cfg.mode !== null && !this.catalog.capabilities!.entries.some(e => e.provider === p.provider && e.mode === cfg.mode)) {
      throw new ActionError(`权限 ${cfg.mode} 不在 ${providerLabel} 的能力表里`, 'config');
    }
    const check = checkSessionConfig(await this.providerModels(p.provider), providerLabel, cfg);
    if (!check.ok) throw new ActionError(check.reason, 'config');
    const ev = room.append({
      event: 'participant_config_changed', participant_id: pid, model: cfg.model, thinking: check.thinking, mode: cfg.mode,
      previous: { ...p.configExpected }, request_id: requestId, ...(check.unchecked ? { unchecked: true } : {}),
    });
    return { seq: ev.seq };
  }

  /** Paseo says the session runs, and that observation is newer than the room's last turn on it (a stale list is not a reason to refuse). */
  private liveRunning(room: Room, p: ParticipantState): boolean {
    if (this.liveStatus(p.agentId) !== 'running') return false;
    const ended = p.dispatches.map(seq => room.state.dispatches[seq]?.endedAt).filter((x): x is string => Boolean(x)).sort().at(-1);
    return !ended || this.liveAt > Date.parse(ended);
  }

  /** Old records the engine no longer drives (R4). */
  isReadOnly(room: Room): boolean {
    return !!room.readOnlyReason || !room.state.protocol || !!room.state.controller;
  }

  /** 0.5.0: reopen a closed room without touching any provider session. */
  reopenRoom(room: Room, note: string, requestId: string): { seq: number } {
    const s = room.state;
    if (!s.protocol) throw new ActionError('旧版只读房间不能续接', 'read_only');
    if (this.closing.has(room.id) || this.closeActive(s)) throw new ActionError('房间正在结束，完成后才能续接', 'closing');
    if (!s.closed) throw new ActionError('房间尚未结束，不能续接', 'stale');
    // 0.7.1-r1: a closed record whose task relay is still open — or that still carries an open
    // dispatch the recovery has not confirmed — is mid-recovery; reopening now would abandon the
    // close the repair is finishing.
    if (openRelay(s) || Object.values(s.dispatches).some(d => isOpenPhase(d.phase))) throw new ActionError('房间记录在恢复中，等收尾补齐后才能续接', 'closing');
    if (s.closed.outcome !== 'finished' && s.closed.outcome !== 'abandoned') throw new ActionError('这个旧版结束状态不能续接', 'read_only');
    if (!fs.existsSync(s.projectDir) || !fs.statSync(s.projectDir).isDirectory()) throw new ActionError(`项目目录不存在：${s.projectDir}`, 'project_missing');
    const previous = s.closed.outcome;
    const reopened = room.append({ event: 'room_reopened', note: note.trim(), previous_outcome: previous, request_id: requestId });
    if (previous === 'abandoned') this.stopRoom(room, 'reopened_abandoned', '上次是放弃结束的，中断过的回合不会恢复', { blocking: false }, requestId);
    this.checkAskLimit(room);
    this.checkTokens(room);
    return { seq: reopened.seq };
  }

  // ------------------------------------------------------------------ creation

  /** R202: per-participant check results from checkCreateConfig, keyed by the ids assigned below. */
  createRoom(spec: CreateSpec, configChecks?: Map<string, { unchecked: boolean; thinking: string | null }>): Room {
    const catalog = this.catalog;
    if (spec.template !== 'room') throw new ActionError('实施房间已停用：0.2 起只有一种房间，实施在房间里以接力发起');
    const template = catalog.templates[spec.template];
    if (!template) throw new ActionError(`模板配置错误：${catalog.templateErrors[spec.template] ?? '未加载'}`, 'template');
    if (!catalog.capabilities) throw new ActionError(`能力表配置错误：${catalog.capabilitiesError}`, 'template');
    if (!SHORT_NAME.test(spec.shortName)) throw new ActionError('房间名只允许中英文、数字、短横线，最长 24 字符');
    const projectDir = path.resolve(spec.projectDir);
    if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) throw new ActionError(`项目目录不存在：${projectDir}`);
    const n = spec.participants.length;
    if (n < template.minParticipants || n > template.maxParticipants) throw new ActionError(`需要 ${template.minParticipants}–${template.maxParticipants} 个参与者，现在是 ${n} 个`);
    for (const [key, value] of Object.entries(spec.guards ?? {})) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new ActionError(`守卫 ${key} 要填正数`);
      if (['ask_limit', 'rework_limit', 'token_budget', 'context_swap_tokens'].includes(key) && !Number.isInteger(value)) throw new ActionError(`守卫 ${key} 要填正整数`);
    }
    const filled = spec.recordDir?.trim() ?? '';
    const createdAt = new Date();
    const computed = path.resolve(recordDirFor(catalog.defaults.recordDirTemplate, projectDir, spec.shortName, createdAt, dataHome(), catalog.defaults.timezone));
    const recordDir = filled
      ? path.resolve(recordDirFor(filled, projectDir, spec.shortName, createdAt, dataHome(), catalog.defaults.timezone))
      : uniqueDir(computed, dir => fs.existsSync(path.join(dir, 'room.jsonl')));
    const counts: Record<string, number> = {};
    const spec2participant = (p: ParticipantInput, id: string): ParticipantSpec => {
      const cap = capabilityFor(catalog.capabilities!, p.provider, p.mode);
      const providerLabel = catalog.capabilities!.providers[p.provider]?.label ?? providerDisplayName(p.provider);
      counts[providerLabel] = (counts[providerLabel] ?? 0) + 1;
      const userConfig = catalog.capabilities!.userConfig[p.provider];
      const env = userConfig && !(p.loadUserConfig ?? !userConfig.defaultSkip) ? { ...userConfig.env } : {};
      const check = configChecks?.get(id);
      return {
        participant_id: id, provider: p.provider, model: p.model || null, mode: p.mode || null, thinking: check ? check.thinking : p.thinking ?? null, role: p.role ?? null,
        label: p.label?.trim() || (counts[providerLabel] > 1 ? `${providerLabel} ${counts[providerLabel]}` : providerLabel),
        write: cap.write, resume: cap.resume, env: { ...cap.env, ...env },
        ...(check?.unchecked ? { unchecked: true } : {}),
      };
    };
    const participants: ParticipantSpec[] = spec.participants.map((p, i) => ({ ...spec2participant(p, `p${i + 1}`), ...(spec.template === 'room' ? { alias: ALIASES[i] } : {}) }));
    // Re-label the first of a duplicated provider so both carry a number.
    for (const [labelBase, count] of Object.entries(counts)) {
      if (count > 1) { const first = participants.find(p => p.label === labelBase); if (first) first.label = `${labelBase} 1`; }
    }
    const roomId = randomUUID();
    const base = { schema_version: 1, seq: 1, ts: createdAt.toISOString(), room_id: roomId, event: 'room_created' as const, request_id: spec.requestId ?? null, template_version: template.version, prompt_version: template.promptVersion, short_name: spec.shortName, project_dir: projectDir, record_dir: recordDir, plugin_version: PLUGIN_VERSION };
    let created: RoomEvent;
    {
      const chosen = spec.recorder ?? defaultRecorder(catalog, spec.participants);
      const cap = capabilityFor(catalog.capabilities!, chosen.provider, chosen.mode);
      const userConfig = catalog.capabilities!.userConfig[chosen.provider];
      const recorderEnv = userConfig?.defaultSkip ? { ...userConfig.env } : {};
      const context: ContextSettings = { ...catalog.defaults.context, ...(spec.context ?? {}) };
      for (const [key, value] of Object.entries(context)) {
        if (key !== 'scrub' && (typeof value !== 'number' || !Number.isInteger(value) || value <= 0)) throw new ActionError(`附带设置 ${key} 要填正整数`);
      }
      created = {
        ...base, template: 'room', protocol: ROOM_PROTOCOL, participants,
        recorder: { provider: chosen.provider, model: chosen.model || null, mode: chosen.mode || null, thinking: configChecks?.get('recorder')?.thinking ?? chosen.thinking ?? null, label: catalog.capabilities!.providers[chosen.provider]?.label ?? chosen.provider, write: cap.write, resume: cap.resume, env: { ...cap.env, ...recorderEnv }, ...(configChecks?.get('recorder')?.unchecked ? { unchecked: true } : {}) },
        settings: { guards: guardSettings(catalog.defaults, spec.guards), rebuild_max_chars: catalog.defaults.rebuildMaxChars, required_sheet_sections: catalog.sheetSections, context, default_mode: spec.defaultMode === 'none' ? 'none' : 'auto' },
      };
    }
    let room: Room;
    try { room = this.store.create(recordDir, created); }
    catch (error) { throw new ActionError(`记录目录不可用：${recordDir}（${describe(error)}）`); }
    this.log(`room ${roomId} created (${spec.template}, ${n} participants)`);
    return room;
  }

  // ------------------------------------------------------------------ host actions

  act(room: Room, action: string, payload: Record<string, unknown>, requestId: string, baseSeq: number | null, taskCheck?: TaskConfigCheck): { seq: number } {
    const fault = this.faults.get(room.id);
    if (fault) throw new ActionError(fault, 'fault');
    // 讨论动作不按状态序号拒绝（锁等待、摘要更新这类后台事件也会让序号变）；接力闸门按 expect 绑定，见 R90。
    void baseSeq;
    if (room.state.protocol) return this.actRoom(room, action, payload, requestId, taskCheck);
    if (action === 'export') return { seq: room.state.lastSeq };
    throw new ActionError('旧版房间已停用，只读，不迁移', 'read_only');
  }

  /**
   * R204/§8: task_start is async — the executor's model+thinking is checked against the live
   * provider list first (the third check place, after creation and participant_config). A fetch
   * failure lets the dispatch through with `unchecked`. The normalized result flows into the
   * relay spec: reuse matches provider+model+mode+thinking; a new session is created with it.
   */
  async actTaskStart(room: Room, payload: Record<string, unknown>, requestId: string): Promise<{ seq: number }> {
    const raw = (payload.executor ?? {}) as { provider?: unknown; model?: unknown; thinking?: unknown };
    const provider = String(raw.provider ?? '');
    const providerLabel = this.catalog.capabilities?.providers[provider]?.label ?? providerDisplayName(provider);
    const norm = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));
    const check = checkSessionConfig(await this.providerModels(provider), providerLabel, { model: norm(raw.model), thinking: norm(raw.thinking) });
    if (!check.ok) throw new ActionError(`执行方：${check.reason}`, 'config');
    return this.act(room, 'task_start', payload, requestId, null, check);
  }

  // ---------------- the one room

  private actRoom(room: Room, action: string, payload: Record<string, unknown>, requestId: string, taskCheck?: TaskConfigCheck): { seq: number } {
    const s = room.state;
    const req = { request_id: requestId };
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    const note = typeof payload.note === 'string' ? payload.note.trim() : '';
    const settings = contextSettings(s);

    // R141: once the close intent is durable the room is closing for every later call — including
    // a retry after the RPC timed out or a restart. Only the actions that can still help land.
    if (this.closeActive(s) && !CLOSE_ACTIONS.has(action)) throw new ActionError('房间正在结束，进行中的回合正在请求中断', 'stale');
    if (action.startsWith('relay_') || action.startsWith('task_')) {
      try { return this.relay.act(room, action, payload, requestId, taskCheck); } catch (error) { throw error instanceof RelayError ? new ActionError(error.message, error.code) : error; }
    }
    if (!s.stage) {
      if (action === 'start') { this.startRoom(room, text, payload.to, requestId); return { seq: room.state.lastSeq }; }
      if (action === 'abandon') { room.append({ event: 'room_closed', outcome: 'abandoned', ...req }); return { seq: room.state.lastSeq }; }
      if (action !== 'export') throw new ActionError('还没写第一句话', 'stale');
      return { seq: s.lastSeq };
    }
    if (action === 'regive_intro' && s.closed) throw new ActionError('房间已结束，不能重给开场信息', 'stale');
    const allowed = roomActions(s).find(a => a.id === action);
    if (!allowed) throw new ActionError(`现在不能「${action}」，请刷新房间`, 'stale');
    if (!allowed.enabled) throw new ActionError(allowed.reason ?? '现在不可用', 'disabled');
    const stopSeq = typeof payload.stop_seq === 'number' ? payload.stop_seq : null;
    const openStop = (reasons: StopReason[]) => {
      const found = openStops(room.state).find(x => (stopSeq === null || x.seq === stopSeq) && reasons.includes(x.reason));
      if (!found) throw new ActionError('这个提示已经处理过了，请刷新房间', 'stale');
      return found;
    };
    const clear = (stop: { seq: number; reason: StopReason }, label: string) => room.append({ event: 'stop_cleared', reason: stop.reason, action: label, stop_seq: stop.seq, ...req });
    const targetParticipant = () => {
      const pid = String(payload.participantId ?? '');
      const p = participant(room.state, pid);
      if (!p) throw new ActionError('请选择参与者');
      return p;
    };

    switch (action) {
      case 'set_target': {
        // R233: who a message without explicit recipients goes to.
        const target = typeof payload.target === 'string' ? payload.target : '';
        if (target !== 'all') {
          const p = s.participants.find(x => x.participant_id === target);
          if (!p) throw new ActionError(target === RECORDER_ID ? '记录员不能设为当前对象' : participant(s, target) ? '派活的执行方不能设为当前对象' : '请选择参与者');
          if (p.removed) throw new ActionError(`${p.label} 已移出，不能设为当前对象`);
        }
        if (s.target !== target) room.append({ event: 'target_changed', target, ...req });
        break;
      }
      case 'withhold': {
        // R234: entries this participant has not seen and should never get; a queued package that carries them is regenerated.
        const pid = String(payload.participant_id ?? '');
        const p = s.participants.find(x => x.participant_id === pid);
        if (!p) throw new ActionError(participant(s, pid) ? '只能对讨论参与者扣下条目' : '请选择参与者');
        if (p.removed) throw new ActionError(`${p.label} 已移出`);
        const seqs = Array.isArray(payload.seqs) ? [...new Set(payload.seqs.map(Number))].filter(n => Number.isInteger(n)).sort((a, b) => a - b) : [];
        if (!seqs.length) throw new ActionError('要选扣下哪些条目');
        const entries = conversationEntries(s);
        const held = holdings(s, pid);
        for (const seq of seqs) {
          const entry = entries.find(e => e.seq === seq);
          if (!entry) throw new ActionError(`seq ${seq} 不是对话条目`);
          if (isOwnOrShared(s, entry, pid)) throw new ActionError(`seq ${seq} 是 ${p.label} 自己看过的`);
          if (held.delivered.has(seq)) throw new ActionError(`seq ${seq} 已经发给 ${p.label} 了`);
        }
        const fresh = seqs.filter(seq => !p.withheld.includes(seq));
        if (fresh.length) {
          room.append({ event: 'entries_withheld', participant_id: pid, seqs: fresh, ...req });
          this.supersedeQueued(room, '主持人扣下了条目，重新生成', requestId, pid);
        }
        break;
      }
      case 'regive_intro': {
        // 0.10 (R407): the next package gives this discussion participant its opening again — the room
        // line and every constraint (and the rules when they are not its system prompt); a package
        // already queued for it is regenerated with it.
        const pid = String(payload.participant_id ?? '');
        const p = s.participants.find(x => x.participant_id === pid);
        if (!p) throw new ActionError(pid === RECORDER_ID ? '记录员每次写摘要都新开会话，不需要重给开场信息' : participant(s, pid) ? '派活的执行方和验收会话不在讨论里，不需要重给开场信息' : '请选择参与者');
        if (p.removed) throw new ActionError(`${p.label} 已移出，不能重给开场信息`);
        room.append({ event: 'intro_regive_requested', participant_id: pid, ...req });
        this.supersedeQueued(room, '主持人要求重给开场信息，重新生成', requestId, pid);
        break;
      }
      case 'say': {
        if (!text) throw new ActionError('问题不能为空');
        // R233: no recipients named → the current target; 「问问另一家」 names exactly one other participant.
        const consult = payload.consult === true;
        if (consult && (payload.to === undefined || payload.to === null)) throw new ActionError('「问问另一家」要选一位参与者');
        const to = this.targets(room, payload.to ?? (s.target === 'all' ? 'all' : [s.target]));
        if (consult) {
          if (to.length !== 1) throw new ActionError('「问问另一家」只能问一位参与者');
          if (to[0] === s.target) throw new ActionError(`${participant(s, to[0])!.label} 已经是当前对象，直接发给它就行`);
        }
        for (const id of to) {
          const p = participant(s, id)!;
          const blocked = sayBlocker(s, id, this.liveRunning(room, p));
          if (blocked) throw new ActionError(blocked, 'disabled'); // R263: already 「谁 + 原因」
        }
        // R233/R234: 补齐背景 / 只问这一句 map to the batch's auto / none and are recorded for the labels.
        const fill = payload.fill === 'fill' || payload.fill === 'blind' ? payload.fill : null;
        const mode = fill ? (fill === 'fill' ? 'auto' : 'none') : (['auto', 'quote', 'none'] as const).find(m => m === payload.mode) ?? 'auto';
        const entries = conversationEntries(s);
        const quote = Array.isArray(payload.quote_seqs) ? [...new Set(payload.quote_seqs.map(Number))].filter(n => Number.isInteger(n)).sort((a, b) => a - b) : [];
        if (mode === 'quote') {
          if (!quote.length) throw new ActionError('「只引用」要先选要引用的发言');
          const missing = quote.filter(q => !entries.some(e => e.seq === q));
          if (missing.length) throw new ActionError(`有 ${missing.length} 条引用的发言不存在或不是对话，请刷新后重新引用`);
        }
        const mentions = Array.isArray(payload.mentions) ? [...new Set(payload.mentions.map(String))].filter(id => s.participants.some(p => p.participant_id === id)) : [];
        const host = room.append({ event: 'host_message', kind: 'task', to, text, attachments: [], ...(mentions.length ? { mentions } : {}), ...(consult ? { consult: true } : {}), ...(fill ? { fill } : {}), ...req });
        room.append({ event: 'batch_opened', batch_id: `b${host.seq}`, host_message_seq: host.seq, to, mode, quote_seqs: mode === 'quote' ? quote : [], ...req });
        this.checkAskLimit(room);
        this.processBatch(room, batchById(room.state, `b${host.seq}`)!, requestId);
        break;
      }
      case 'cc': {
        if (!text) throw new ActionError('抄送内容不能为空');
        const to = this.targets(room, payload.to);
        room.append({ event: 'host_message', kind: 'cc', to, text, attachments: [], ...req });
        break;
      }
      case 'pin':
      case 'replace_pin': {
        const seq = Number(payload.seq);
        const message = s.hostMessages.find(m => m.seq === seq);
        if (!message) throw new ActionError('只能钉住主持人的消息');
        const batch = s.batches.find(b => b.hostSeq === seq);
        if (batch?.withdrawn) throw new ActionError('这条消息所在的提问已撤回，不能钉住');
        if (s.pins.some(p => p.sourceSeq === seq && p.status === 'active')) throw new ActionError('这条消息已经钉住了');
        const old = action === 'replace_pin' ? pinById(s, String(payload.pin_id ?? '')) : null;
        if (action === 'replace_pin' && (!old || old.status !== 'active')) throw new ActionError('要替代的约束已经不是有效钉住');
        const after = activePins(s).filter(p => p !== old);
        const total = pinnedChars(s, after) + message.text.length;
        if (total > settings.pinned_chars) throw new ActionError(`钉住后约束合计 ${total} 字，超过上限 ${settings.pinned_chars} 字。先撤销或替代别的约束，不截断。`, 'disabled');
        room.append({ event: 'pin_changed', pin_id: nextPinId(s), action: old ? 'replace' : 'pin', source_seq: seq, replaces: old?.id ?? null, ...req });
        this.supersedeQueued(room, '约束变化，按原快照重新生成', requestId);
        break;
      }
      case 'unpin': {
        const pin = pinById(s, String(payload.pin_id ?? ''));
        if (!pin || pin.status !== 'active') throw new ActionError('这条约束已经不是有效钉住');
        room.append({ event: 'pin_changed', pin_id: pin.id, action: 'unpin', source_seq: pin.sourceSeq, replaces: null, ...req });
        this.supersedeQueued(room, '约束变化，按原快照重新生成', requestId);
        break;
      }
      case 'focus': {
        if (text.length > FOCUS_MAX) throw new ActionError(`焦点不超过 ${FOCUS_MAX} 字`);
        room.append({ event: 'focus_changed', text, ...req });
        break;
      }
      case 'mark_final': {
        const seq = Number(payload.reply_seq);
        const entry = conversationEntries(s).find(e => e.seq === seq && e.kind === 'reply');
        if (!entry) throw new ActionError('只能把参与者的回复标为最终版本');
        if (s.finals.some(f => f.replySeq === seq && f.unmarkedSeq === null)) throw new ActionError('这条回复已经是最终版本');
        const version = Math.max(0, ...s.finals.map(f => f.version)) + 1;
        room.append({ event: 'final_marked', reply_seq: seq, final_version: version, ...req });
        break;
      }
      case 'unmark_final': {
        const seq = Number(payload.reply_seq);
        const mark = s.finals.find(f => f.replySeq === seq && f.unmarkedSeq === null);
        if (!mark) throw new ActionError('这条回复不是最终版本');
        room.append({ event: 'final_unmarked', reply_seq: seq, final_version: mark.version, ...req });
        break;
      }
      case 'summary_update': {
        const boundary = latestBoundary(s);
        if (boundary === null) throw new ActionError('没有新的对话可以写进摘要', 'disabled');
        this.queueCompact(room, boundary, 'manual', null, requestId, false);
        break;
      }
      case 'summary_correct': {
        const current = currentSummary(s)!;
        if (!note) throw new ActionError('更正要写说明');
        if (!text) throw new ActionError('更正后的摘要不能为空');
        if (text.length > settings.summary_chars) throw new ActionError(`摘要 ${text.length} 字，超过上限 ${settings.summary_chars} 字`);
        room.append({ event: 'summary_revision', summary_id: SUMMARY_ID, revision: current.revision + 1, through_seq: current.throughSeq, text, author: 'host', reason: 'correct', note, input_seqs: [], input_sha256: sha256(text), ...req });
        this.supersedeQueued(room, '摘要更正，重新生成', requestId);
        break;
      }
      case 'summary_write': {
        const stop = openStop(['summary_failed']);
        const failure = s.summaryFailures.find(f => f.seq === stop.detail.failure_seq) ?? s.summaryFailures.at(-1);
        if (!failure) throw new ActionError('找不到这次失败的范围', 'stale');
        if (!text) throw new ActionError('手写的摘要不能为空');
        if (text.length > settings.summary_chars) throw new ActionError(`摘要 ${text.length} 字，超过上限 ${settings.summary_chars} 字`);
        const previous = currentSummary(s);
        if (previous && previous.throughSeq >= failure.toSeq) throw new ActionError('摘要已经覆盖到这里了，请刷新', 'stale');
        const inputSeqs = conversationEntries(s).filter(e => e.seq > (previous?.throughSeq ?? 0) && e.seq <= failure.toSeq).map(e => e.seq);
        room.append({ event: 'summary_revision', summary_id: SUMMARY_ID, revision: (previous?.revision ?? 0) + 1, through_seq: failure.toSeq, text, author: 'host', reason: 'extend', note: '', input_seqs: inputSeqs, input_sha256: failure.inputSha256, ...req });
        clear(stop, 'summary_write');
        this.kick();
        break;
      }
      case 'summary_retry': {
        const stop = openStop(['summary_failed']);
        const failure = s.summaryFailures.find(f => f.seq === stop.detail.failure_seq) ?? s.summaryFailures.at(-1);
        if (!failure) throw new ActionError('找不到这次失败的范围', 'stale');
        if (openCompact(s)) throw new ActionError('记录员正在写摘要', 'disabled');
        clear(stop, 'summary_retry');
        const boundary = failure.toSeq > (currentSummary(room.state)?.throughSeq ?? 0) ? failure.toSeq : latestBoundary(room.state);
        if (boundary !== null) this.queueCompact(room, boundary, failure.purpose ?? 'manual', failure.batchId, requestId, true);
        break;
      }
      case 'summary_skip': {
        const stop = openStop(['summary_failed']);
        clear(stop, 'skip_summary');
        this.kick();
        break;
      }
      case 'config_apply_retry': {
        // R203: clear the stop — the still-queued dispatch aligns again on its next send,
        // reapplying all three fields (a mid-fallback failure never lands a partial applied).
        const stop = openStop(['config_apply_failed']);
        clear(stop, '重试对齐配置');
        this.kick();
        break;
      }
      case 'create_retry': {
        // 0.10 r1 (W3): the dispatch is still queued; clearing the stop lets the next tick create again.
        const stop = openStop(['create_failed']);
        clear(stop, '重试建会话');
        this.kick();
        break;
      }
      case 'config_apply_revert': {
        // R203: restore the expected config to what the session actually runs — no Paseo call.
        const stop = openStop(['config_apply_failed']);
        const p = participant(s, String(stop.detail.participant_id ?? ''));
        if (!p) throw new ActionError('找不到这次失败的参与者', 'stale');
        const applied = p.configApplied ?? { model: p.model, thinking: p.thinking ?? null, mode: p.mode };
        clear(stop, '改回原来的配置');
        room.append({ event: 'participant_config_changed', participant_id: p.participant_id, model: applied.model, thinking: applied.thinking, mode: applied.mode, previous: { ...p.configExpected }, ...req });
        break;
      }
      case 'context_swap_retry': {
        const stop = openStop(['context_swap_failed']);
        const failure = s.summaryFailures.find(f => f.seq === stop.detail.failure_seq) ?? s.summaryFailures.at(-1);
        const participantId = String(stop.detail.participant_id ?? '');
        if (!failure || !participant(s, participantId)) throw new ActionError('找不到这次换新的摘要范围', 'stale');
        if (openCompact(s)) throw new ActionError('记录员正在写摘要', 'disabled');
        clear(stop, 'context_swap_retry');
        this.queueCompact(room, failure.toSeq, 'context_swap', failure.batchId, requestId, true, participantId);
        break;
      }
      case 'context_swap_continue': {
        const stop = openStop(['context_swap_failed']);
        clear(stop, 'context_swap_continue');
        this.kick();
        break;
      }
      case 'context_swap_defer':
      case 'context_swap_now': {
        // R236: 先继续聊 records the usage (the next question comes 10 points later); 换新会话 runs the
        // existing summary-then-swap path for this participant.
        const stop = openStop(['context_swap_suggested']);
        clear(stop, action);
        this.kick();
        break;
      }
      case 'withdraw': {
        const batch = batchById(s, String(payload.batch_id ?? '')) ?? [...s.batches].reverse().find(b => !b.frozen && !b.withdrawn);
        if (!batch || batch.frozen || batch.withdrawn) throw new ActionError('只有还没发出的提问可以撤回');
        room.append({ event: 'batch_withdrawn', batch_id: batch.id, reason: 'host', ...req });
        for (const stop of openStops(room.state).filter(x => x.reason === 'summary_failed' && x.detail.batch_id === batch.id)) clear(stop, 'withdraw');
        break;
      }
      case 'raise_limit': {
        const guard = payload.guard === 'token_budget' ? 'token_budget' : payload.guard === 'ask_limit' ? 'ask_limit' : payload.guard === 'context_swap_tokens' ? 'context_swap_tokens' : null;
        if (!guard) throw new ActionError('请选择要提高的上限');
        const from = guard === 'ask_limit' ? s.settings.guards.ask_limit ?? 30 : guard === 'token_budget' ? s.settings.guards.token_budget : Math.max(...s.participants.map(p => contextSwapThreshold(s, p)));
        const to = Number(payload.to);
        if (!Number.isInteger(to) || to <= from) throw new ActionError(`新的上限要是大于 ${from} 的整数`);
        if (!note) throw new ActionError('提高上限要写理由');
        room.append({ event: 'limit_raised', guard, from, to, note, ...req });
        const reason: StopReason | null = guard === 'ask_limit' ? 'ask_limit' : guard === 'token_budget' ? 'token_limit' : null;
        if (reason) for (const stop of openStops(room.state).filter(x => x.reason === reason)) clear(stop, 'raise_limit');
        this.checkAskLimit(room);
        this.checkTokens(room);
        break;
      }
      case 'interrupt': {
        const p = targetParticipant();
        const d = p.dispatches.map(seq => room.state.dispatches[seq]).find(x => x && isOpenPhase(x.phase));
        if (!d) throw new ActionError(`${p.label} 没有进行中的回合`);
        void this.interrupt(room, d, 'host', requestId);
        break;
      }
      case 'confirm_interrupt': {
        const p = targetParticipant();
        if (!p.interruptPending) throw new ActionError('没有待确认的中断', 'stale');
        room.append({ event: 'interrupt_confirmed', participant_id: p.participant_id, ...req });
        for (const stop of openStops(room.state).filter(x => x.reason === 'interrupted' && x.detail.participant_id === p.participant_id)) clear(stop, 'confirm_interrupt');
        break;
      }
      case 'confirm_received':
      case 'resend_same': {
        const stop = openStop(['outcome_unknown']);
        const d = room.state.dispatches[room.state.byMessageId[String(stop.detail.messageId)]];
        if (!d || d.phase !== 'unknown') throw new ActionError('没有待核对的派活', 'stale');
        // 0.7.1: a dispatch of a closed relay can never be sent or advanced again.
        if (d.relayId && relayById(s, d.relayId)?.closed) throw new ActionError('这条派活已经结束，不能重发或确认', 'stale');
        if (action === 'confirm_received') room.append({ event: 'dispatch_confirmed', participant_id: d.participantId, messageId: d.messageId, ...req });
        else room.append({ event: 'dispatch_resent', participant_id: d.participantId, messageId: d.messageId, reason: '主持人确认未收到', ...req });
        clear(stop, action);
        break;
      }
      case 'remove_participant': {
        const p = targetParticipant();
        if (p.participant_id === RECORDER_ID) throw new ActionError('记录员不能移出');
        room.append({ event: 'participant_removed', participant_id: p.participant_id, reason: '主持人移出', ...req });
        for (const stop of openStops(room.state).filter(x => x.detail.participant_id === p.participant_id && x.detail.blocking !== false)) clear(stop, 'remove_participant');
        // 0.8 (R206): removing a participant archives its sessions — same default as closing the room.
        // Routed through archiveDebtRun so it shares the per-room in-flight guard and the live
        // refresh with the close path instead of racing it.
        if (p.agentIds.length) void this.archiveDebtRun(room, 'participant_removed').catch(e => this.log(`room ${room.id}: archive after removal failed: ${describe(e)}`));
        this.kick();
        break;
      }
      case 'rebuild_participant': {
        const p = targetParticipant();
        for (const stop of openStops(room.state).filter(x => x.reason === 'reopen_failed' && x.detail.participant_id === p.participant_id)) clear(stop, 'rebuild_participant');
        this.forceRebuild.add(`${p.participant_id}:${room.id}`);
        this.kick();
        break;
      }
      case 'ack_notice': {
        const stop = openStops(s).find(x => x.seq === stopSeq && x.detail.blocking === false);
        if (!stop) throw new ActionError('这个提示已经处理过了', 'stale');
        clear(stop, 'ack_notice');
        break;
      }
      case 'finish': {
        if (!note) throw new ActionError('结语不能为空');
        const relay = openRelay(s);
        if (relay && payload.end_relay !== true) throw new ActionError(`派活 ${relay.n} 还没结束，结束房间会中断它`, 'needs_ack');
        const sessionsChoice = this.finishSessions(payload);
        const wantSummary = payload.final_summary === true && latestBoundary(s) !== null && Boolean(s.recorder && !s.recorder.removed);
        room.append({ event: 'finish_requested', note, final_summary: wantSummary, sessions: sessionsChoice, ...req });
        if (wantSummary && !openCompact(room.state)) this.queueCompact(room, latestBoundary(room.state)!, 'finish', null, requestId, false);
        else if (!wantSummary) this.completeFinish(room, requestId);
        break;
      }
      case 'abandon': {
        // R141: the intent is durable before any side effect — same rule as finish and
        // task_interrupt. The close driver stops and confirms every open turn first.
        room.append({ event: 'abandon_requested', note, sessions: this.finishSessions(payload), ...req });
        this.startClose(room, requestId);
        break;
      }
      case 'export': break;
      case 'export_conclusion': this.exportConclusion(room, requestId); break;
      default: throw new ActionError(`未知动作 ${action}`);
    }
    return { seq: room.state.lastSeq };
  }

  private startRoom(room: Room, text: string, rawTo: unknown, requestId: string): void {
    if (!text) throw new ActionError('第一句话不能为空');
    const to = this.targets(room, rawTo);
    const req = { request_id: requestId };
    const template = this.templateFor(room);
    this.enterStage(room, stageByAction(template, 'host_input').id, '主持人写第一句话', requestId);
    this.enterStage(room, stageByAction(template, 'converse').id, '第一句话发出后进入讨论', requestId);
    const host = room.append({ event: 'host_message', kind: 'task', to, text, attachments: [], ...req });
    // 0.9 (R237): the opening question is no longer pinned as a constraint (0.7–0.8 did; openingPin still
    // recognizes those records). A new session generation gets it as 【开场问题】 in its rebuild (§9.5).
    room.append({ event: 'batch_opened', batch_id: `b${host.seq}`, host_message_seq: host.seq, to, mode: 'auto', quote_seqs: [], ...req });
    this.checkAskLimit(room);
    this.processBatch(room, batchById(room.state, `b${host.seq}`)!, requestId);
  }

  private targets(room: Room, raw: unknown): string[] {
    const s = room.state;
    const active = s.participants.filter(p => !p.removed).map(p => p.participant_id);
    const list = raw === 'all' || raw === undefined ? active : Array.isArray(raw) ? raw.map(String) : [];
    // 0.10 r1 (U3): a session that is not in the discussion (an executor, a dispatch's verifier session,
    // the recorder) named on purpose is answered with its own sentence, not dropped.
    for (const id of list) {
      if (s.participants.some(p => p.participant_id === id) || !participant(s, id)) continue;
      throw new ActionError(sayBlocker(s, id, false) ?? `${id} 不是讨论参与者`, 'disabled');
    }
    const valid = [...new Set(list.filter(id => active.includes(id)))];
    if (!valid.length) throw new ActionError('请至少选择一个参与者');
    return s.participants.map(p => p.participant_id).filter(id => valid.includes(id));
  }

  private stopRoom(room: Room, reason: StopReason, message: string, detail: Record<string, unknown>, requestId: string | null = null, rec: { recovery?: '0.7.1-r1' } = {}): void {
    room.append({ event: 'stop', reason, message, detail, request_id: requestId, ...rec });
  }

  private checkAskLimit(room: Room): void {
    const s = room.state;
    const limit = s.settings.guards.ask_limit ?? 30;
    if (askCount(s) >= limit && !openStops(s).some(x => x.reason === 'ask_limit')) {
      this.stopRoom(room, 'ask_limit', `已经提问 ${askCount(s)} 次，到了上限 ${limit} 次。进行中的回答照常完成；要继续提问，先提高上限。`, { blocking: true });
    }
  }

  /** Current snapshot values: what a batch freezing now would carry. */
  private snapshotNow(state: RoomState): BatchSnapshot {
    return { cutoffSeq: state.lastSeq, summaryRevision: currentSummary(state)?.revision ?? null, pins: activePins(state).map(p => ({ pin_id: p.id, version: p.version })) };
  }

  /** Preview (R12): the packages a question would produce now, written nowhere. */
  preview(room: Room, payload: { to?: unknown; text: string; mode?: AttachMode; fill?: 'fill' | 'blind'; consult?: boolean; quote_seqs?: number[]; mentions?: string[] }): { participantId: string; outcome: SayOutcome; needsSummary: boolean }[] {
    const s = room.state;
    if (!s.protocol) throw new ActionError('旧版房间没有预览');
    // 0.9 (R233): the same default recipient as `say` — the current target.
    const to = this.targets(room, payload.to ?? (s.target === 'all' ? 'all' : [s.target]));
    const mode: AttachMode = payload.fill ? (payload.fill === 'fill' ? 'auto' : 'none') : payload.mode ?? 'auto';
    // A throwaway copy of the state with the host message and batch the question would add.
    const draft = JSON.parse(JSON.stringify(s)) as RoomState;
    const hostSeq = draft.lastSeq + 1;
    draft.hostMessages.push({ seq: hostSeq, ts: draft.lastTs, kind: 'task', to, text: payload.text, attachments: [], stage: draft.stage ?? '', mentions: payload.mentions ?? [], consult: payload.consult === true, fill: payload.fill ?? null });
    const batch: BatchState = { id: `b${hostSeq}`, hostSeq, openedSeq: hostSeq + 1, openedAt: draft.lastTs, to, mode, quoteSeqs: payload.quote_seqs ?? [], frozen: null, withdrawn: null, skipSummary: false, dispatches: [] };
    draft.batches.push(batch);
    draft.lastSeq = hostSeq + 1;
    const snapshot = this.snapshotNow(draft);
    return to.map(pid => {
      const outcome = sayPackage({ state: draft, participantId: pid, batch: { hostSeq, mode: batch.mode, quoteSeqs: batch.quoteSeqs, ordinal: askOrdinal(draft, batch) }, snapshot, task: this.catalog.roles.talker ?? '', systemPrompt: this.rulesInSession(draft, pid) });
      return { participantId: pid, outcome, needsSummary: outcome.kind === 'needs_summary' };
    });
  }

  /**
   * R119: preview a task dispatch — nothing is written. Without a writer this is the executor's
   * package; with one it is the writer's package plus a note that the execute package is built
   * when the task description lands. Mirrors RelayRunner.start's defaults (verifier, reuse).
   */
  previewTask(room: Room, payload: { text: string; executor: { provider: string; model: string | null; mode: string | null; thinking?: string | null }; new_session: boolean; writer: string | null; verifier: string | null; quote_seqs?: number[] }): TaskPreviewEntry[] {
    const s = room.state;
    if (!s.protocol) throw new ActionError('旧版房间没有预览');
    const catalog = this.catalog;
    const provider = payload.executor.provider;
    if (!catalog.capabilities?.providers[provider]) throw new ActionError('执行方要选能力表里的 provider');
    const writer = payload.writer ?? null;
    // 0.7.1 (F3): the same Q4 rule as task start — the writer is a usable candidate, not excluded.
    const verifier = payload.verifier ?? defaultVerifier(s, provider);
    const draft = JSON.parse(JSON.stringify(s)) as RoomState;
    const n = draft.relays.length + 1;
    const reuse = payload.new_session ? null : reusableExecutor(draft, { provider, model: payload.executor.model, mode: payload.executor.mode, thinking: payload.executor.thinking ?? null });
    const executorId = reuse ? reuse.participant.participant_id : `x${n}`;
    const executorLabel = reuse ? reuse.participant.label : catalog.capabilities.providers[provider].label;
    const hostSeq = draft.lastSeq + 1;
    draft.hostMessages.push({ seq: hostSeq, ts: draft.lastTs, kind: 'implement', to: [executorId], text: payload.text, attachments: [], stage: draft.stage ?? '', mentions: [] });
    const relay: RelayState = {
      id: `r${n}`, n, seq: hostSeq + 1, ts: draft.lastTs, flow: 'task', hostSeq, quoteSeqs: payload.quote_seqs ?? [],
      reusedFrom: reuse?.fromRelay.id ?? null, basis: null, writer, verifier: verifier ?? '', verifierSession: 'participant', executorId, note: '',
      sheetSections: [], step: writer ? 'sheet' : 'execute', sheets: [], confirmed: null, deliveries: [], reports: [],
      codeStates: [], rework: 0, decisions: [], lock: { state: 'none', holderRoomId: null, holderName: null, projectKey: null },
      nodes: [], closed: null, dispatches: [], skipSummary: false,
    };
    draft.relays.push(relay);
    draft.lastSeq = hostSeq + 1;
    if (writer) {
      const outcome = specPackage({ state: draft, relay, snapshot: this.snapshotNow(draft), prompt: renderPrompt(catalog.roles['task-writer'] ?? '', {}), talker: catalog.roles.talker ?? '', systemPrompt: this.rulesInSession(draft, writer) });
      return [
        { kind: 'say', participantId: writer, outcome },
        { kind: 'later', label: `执行方 ${executorLabel}`, text: '写说明的参与者交回任务说明后，才会生成执行包发出去。' },
      ];
    }
    // 0.10 (R405): the preview names the project files the executor session would be pointed at.
    const cap = capabilityFor(catalog.capabilities, provider, payload.executor.mode);
    const skip = catalog.capabilities.userConfig[provider];
    const session = reuse ? reuse.participant : { provider, env: { ...cap.env, ...(skip?.defaultSkip ? skip.env : {}) } };
    const docs = this.relay.docsForSession(draft.projectDir, session);
    const pack = taskExecutePackage(draft, relay, { prompt: renderPrompt(catalog.roles['task-executor'] ?? '', {}), rulesInSession: reuse ? this.rulesInSession(draft, executorId) : catalog.capabilities.providers[provider]?.systemPrompt === true, docs });
    return [{ kind: 'execute', participantId: executorId, label: `执行方 ${executorLabel}`, text: pack.text, context: pack.context }];
  }

  /**
   * §3.3/§3.7: freeze a batch — every recipient's package from one snapshot — or send the recorder
   * first when the conversation outgrew the window. A batch that is waiting does nothing here.
   */
  processBatch(room: Room, batch: BatchState, requestId: string | null): void {
    const s = room.state;
    if (s.closed || s.finish || batch.frozen || batch.withdrawn) return;
    if (openCompact(s)) return; // a summary is being written; recompute after it lands
    if (openStops(s).some(x => x.reason === 'summary_failed' && (x.detail.batch_id === batch.id || (x.detail.purpose !== 'batch' && !x.detail.batch_id)))) return;
    const snapshot = this.snapshotNow(s);
    const ordinal = askOrdinal(s, batch);
    const task = this.catalog.roles.talker ?? '';
    const outcomes = batch.to.map(pid => ({ pid, outcome: sayPackage({ state: s, participantId: pid, batch: { hostSeq: batch.hostSeq, mode: batch.mode, quoteSeqs: batch.quoteSeqs, ordinal, skipSummary: batch.skipSummary }, snapshot, task, systemPrompt: this.rulesInSession(s, pid) }) }));
    const needs = outcomes.find(o => o.outcome.kind === 'needs_summary');
    if (needs && needs.outcome.kind === 'needs_summary') {
      this.queueCompact(room, needs.outcome.boundary, 'batch', batch.id, requestId, false);
      return;
    }
    const over = outcomes.find(o => o.outcome.kind === 'over_budget');
    if (over && over.outcome.kind === 'over_budget') {
      const who = participant(s, over.pid)!;
      room.append({ event: 'batch_withdrawn', batch_id: batch.id, reason: over.outcome.reason, request_id: requestId });
      const what = over.outcome.reason === 'summary_over_budget' ? '带上摘要后' : '必需部分（约束、背景、问题）';
      this.stopRoom(room, over.outcome.reason, `这次提问没有发出：给 ${who.label} 的包${what}有 ${over.outcome.chars} 字，超过整包上限 ${over.outcome.limit} 字。不截断；可以撤销部分约束、改用「不附带」或缩短问题后重新提问。`, { blocking: false, batch_id: batch.id, participant_id: over.pid, chars: over.outcome.chars, limit: over.outcome.limit }, requestId);
      return;
    }
    room.append({ event: 'batch_frozen', batch_id: batch.id, cutoff_seq: snapshot.cutoffSeq, summary: snapshot.summaryRevision ? { summary_id: SUMMARY_ID, revision: snapshot.summaryRevision } : null, pins: snapshot.pins, request_id: requestId });
    for (const { pid, outcome } of outcomes) {
      if (outcome.kind !== 'package') continue;
      this.queueSay(room, participant(room.state, pid)!, batch.id, outcome, requestId);
    }
  }

  private queueSay(room: Room, p: ParticipantState, batchId: string, outcome: Extract<SayOutcome, { kind: 'package' }>, requestId: string | null): DispatchState {
    const s = room.state;
    const seq = s.lastSeq + 1;
    room.append({
      event: 'dispatch_queued', participant_id: p.participant_id, agent_id: p.agentId, messageId: messageIdFor(s.roomId, seq), kind: 'say', delivery: 'default', round: null, counts_round: false,
      text: outcome.text, cc_seqs: outcome.ccSeqs, provider: p.provider, model: p.configExpected.model, mode: p.configExpected.mode, thinking: p.configExpected.thinking, template_version: s.templateVersion, prompt_version: s.promptVersion,
      stage_run_id: s.stageRunId, request_id: requestId, batch_id: batchId, context: outcome.context,
    });
    this.kick();
    return room.state.dispatches[seq];
  }

  /** §3.8: a queued package whose basis changed is replaced, from the same batch snapshot, under a new number. */
  private supersedeQueued(room: Room, reason: string, requestId: string | null, only?: string): void {
    const s = room.state;
    for (const batch of s.batches) {
      if (!batch.frozen || batch.withdrawn) continue;
      for (const seq of batch.dispatches) {
        const d = room.state.dispatches[seq];
        if (!d || d.kind !== 'say' || d.phase !== 'queued' || d.interruptRequested || this.inflight.has(`send:${d.messageId}`)) continue;
        if (only && d.participantId !== only) continue;
        const p = participant(room.state, d.participantId)!;
        const pendingRebuild = p.dispatches.some(x => x > p.generationSeq && room.state.dispatches[x]?.kind === 'rebuild' && isOpenPhase(room.state.dispatches[x].phase));
        const snapshot: BatchSnapshot = { cutoffSeq: batch.frozen.cutoffSeq, summaryRevision: batch.frozen.summary?.revision ?? null, pins: activePins(room.state).map(x => ({ pin_id: x.id, version: x.version })) };
        const outcome = sayPackage({ state: room.state, participantId: p.participant_id, batch: { hostSeq: batch.hostSeq, mode: batch.mode, quoteSeqs: batch.quoteSeqs, ordinal: askOrdinal(room.state, batch), skipSummary: true }, snapshot, task: this.catalog.roles.talker ?? '', systemPrompt: this.rulesInSession(room.state, p.participant_id), pendingRebuild });
        if (outcome.kind !== 'package') {
          if (outcome.kind === 'over_budget') {
            // R93: the regenerated package cannot be sent — retire the old one first so the
            // constraints it lacks are never delivered, then leave a non-blocking stop.
            room.append({ event: 'dispatch_superseded', participant_id: p.participant_id, messageId: d.messageId, reason, request_id: requestId });
            this.stopRoom(room, outcome.reason, `约束变了，给 ${p.label} 重新生成的包有 ${outcome.chars} 字，超过整包上限 ${outcome.limit} 字，这份没有发出。可以撤销部分约束后重新提问。`, { blocking: false, batch_id: batch.id, participant_id: p.participant_id, chars: outcome.chars, limit: outcome.limit, regenerated: true }, requestId);
            continue;
          }
          this.log(`room ${room.id}: kept ${d.messageId}, regenerated package would be ${outcome.kind}`);
          continue;
        }
        if (outcome.text === d.text) continue;
        room.append({ event: 'dispatch_superseded', participant_id: p.participant_id, messageId: d.messageId, reason, request_id: requestId });
        this.queueSay(room, participant(room.state, p.participant_id)!, batch.id, outcome, requestId);
      }
    }
    // E6: a queued relay package (sheet or verification) is regenerated the same way — unless it
    // carries the interrupt mark, in which case the settle folds it, never a regeneration.
    const relay = openRelay(room.state);
    for (const seq of relay?.dispatches ?? []) {
      const d = room.state.dispatches[seq];
      if (d && d.phase === 'queued' && !d.interruptRequested && (!only || d.participantId === only)) this.relay.regenerate(room, d, requestId);
    }
  }

  private queueCompact(room: Room, toSeq: number, purpose: CompactInfo['purpose'], batchId: string | null, requestId: string | null, force: boolean, participantId: string | null = null): void {
    const s = room.state;
    const recorder = s.recorder;
    // 0.10 (R404): each summary gets a new session; the recorder requirements go into its system
    // prompt when the provider takes one, and then stay out of the package.
    const inSystem = Boolean(recorder && this.catalog.capabilities?.providers[recorder.provider]?.systemPrompt === true);
    const input = recorderInputFor(s, toSeq, inSystem ? '' : this.catalog.roles.recorder ?? '');
    const inputSha256 = sha256(input.text);
    const fail = (reason: string, detail: string | null) => {
      const failure = room.append({ event: 'summary_failed', reason, from_seq: input.fromSeq, to_seq: toSeq, input_sha256: inputSha256, batch_id: batchId, purpose, detail, request_id: requestId });
      this.summaryStop(room, failure.seq, reason, null, batchId, purpose, requestId, participantId);
    };
    if (!recorder || recorder.removed) { fail('unavailable', '记录员已移出'); return; }
    if (!force) {
      const previous = s.summaryFailures.find(f => f.inputSha256 === inputSha256);
      if (previous) {
        // §3.10: the same input is never re-run automatically; the host decides.
        this.summaryStop(room, previous.seq, previous.reason, `同样的输入之前失败过（${SUMMARY_FAILURE_LABEL[previous.reason] ?? previous.reason}），不会自动重跑`, batchId, purpose, requestId, participantId);
        return;
      }
    }
    const seq = s.lastSeq + 1;
    room.append({
      event: 'dispatch_queued', participant_id: RECORDER_ID, agent_id: recorder.agentId, messageId: messageIdFor(s.roomId, seq), kind: 'compact', delivery: 'default', round: null, counts_round: false,
      text: input.text, cc_seqs: [], provider: recorder.provider, model: recorder.configExpected.model, mode: recorder.configExpected.mode, thinking: recorder.configExpected.thinking, template_version: s.templateVersion, prompt_version: s.promptVersion,
      stage_run_id: s.stageRunId, request_id: requestId, compact: { from_seq: input.fromSeq, to_seq: toSeq, input_seqs: input.inputSeqs, input_sha256: inputSha256, base_revision: input.baseRevision, batch_id: batchId, purpose, ...(participantId ? { participant_id: participantId } : {}) },
    });
    this.kick();
  }

  /** `note` is host wording for the banner; technical details (entries, boundaries) stay on `summary_failed`. */
  private summaryStop(room: Room, failureSeq: number, reason: string, note: string | null, batchId: string | null, purpose: CompactInfo['purpose'], requestId: string | null, participantId: string | null = null): void {
    const label = SUMMARY_FAILURE_LABEL[reason] ?? reason;
    if (purpose === 'context_swap') {
      const p = participant(room.state, participantId);
      this.stopRoom(room, 'context_swap_failed', contextSwapFailedMessage(p?.label ?? '参与者', `${label}${note ? `；${note}` : ''}`), { blocking: true, failure_seq: failureSeq, batch_id: batchId, purpose, participant_id: participantId }, requestId);
      return;
    }
    const next = purpose === 'batch' ? '可以手写摘要、重试一次、这次不更新摘要，或撤回这次提问。' : purpose === 'finish' ? '可以手写摘要、重试一次，或不更新摘要直接结束。' : '可以手写摘要、重试一次，或这次不更新摘要。';
    this.stopRoom(room, 'summary_failed', `摘要更新失败：${label}${note ? `（${note}）` : ''}。${next}`, { blocking: true, failure_seq: failureSeq, batch_id: batchId, purpose }, requestId);
  }

  private completeFinish(room: Room, requestId: string | null): void {
    if (room.state.finish?.outcome !== 'finished') return;
    this.startClose(room, requestId);
  }

  /**
   * R141/R142: whether the durable close intent has reached the phase where the close driver owns
   * every dispatch of the room — no send starts, the per-relay settle stands down, host actions
   * are refused. 'finished' waits only on the final summary it asked for (purpose 'finish');
   * any other recorder turn in flight is stopped like every other turn. 'abandoned' never waits.
   * This reads the record, not memory: it survives a restart.
   */
  private closeActive(s: RoomState): boolean {
    if (!s.protocol || s.closed || !s.finish) return false;
    if (s.finish.outcome === 'abandoned') return true;
    if (Object.values(s.dispatches).some(d => isOpenPhase(d.phase) && d.kind === 'compact' && d.compact?.purpose === 'finish')) return false;
    return !openStops(s).some(x => x.reason === 'summary_failed' && x.detail.purpose === 'finish');
  }

  private startClose(room: Room, requestId: string | null): void {
    this.ensureClose(room);
    const entry = this.closing.get(room.id);
    if (entry && !entry.requestId) entry.requestId = requestId;
  }

  /**
   * Drive the close of a room whose intent is durable: every open turn is stopped and confirmed
   * ended before the room closes and the project frees. Re-entered from the worker tick, from
   * send/interrupt tails and after a restart — the in-flight key keeps exactly one run per room.
   */
  private ensureClose(room: Room): void {
    if (!this.closeActive(room.state)) return;
    if (!this.closing.has(room.id)) {
      let resolve!: () => void;
      const promise = new Promise<void>(r => { resolve = r; });
      this.closing.set(room.id, { promise, resolve, requestId: null });
    }
    const key = `close:${room.id}`;
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    // A close step that throws (a transient write failure between the artifact, the export and
    // room_closed) must not escape as an unhandled rejection — the record keeps the intent and
    // the next tick drives the close again, idempotently (R148).
    void this.closeLoop(room)
      .catch(err => { this.log(`room ${room.id}: close driver error, will retry: ${describe(err)}`); })
      .finally(() => { this.inflight.delete(key); });
  }

  private async closeLoop(room: Room): Promise<void> {
    for (;;) {
      if (this.stopped) return;
      const s = room.state;
      if (s.closed || !s.finish || !this.closeActive(s)) return;
      const open = Object.values(s.dispatches).filter(d => isOpenPhase(d.phase));
      // A send or an interrupt already under way lands first; a task settle or a rotate of this
      // room still running gets the same wait (room-scoped: another room's work never stalls it).
      const busy = open.some(d => this.inflight.has(`send:${d.messageId}`) || this.inflight.has(`interrupt:${d.messageId}`))
        || [...this.inflight].some(k => k.startsWith(`settle:${room.id}:`) || k.startsWith(`rotate:${room.id}:`));
      if (busy) { await sleep(60); continue; }
      if (!open.length) { this.finishClose(room); return; }
      if (await this.closePass(room, open)) continue;
      // A stop is unconfirmed: the room stays "closing" and the close is retried — there is no
      // timeout that turns "still running" into "closed" (R142).
      await sleep(200);
    }
  }

  /**
   * One close pass over every open dispatch of the room: the interrupt intent is persisted first
   * (same durable mark 「中断」 writes), then each turn is stopped and its end confirmed before it
   * folds. A turn that cannot be confirmed stopped gets a stop_unconfirmed notice and the close
   * waits — there is no timeout that turns "still running" into "closed" (R142).
   */
  private async closePass(room: Room, open: DispatchState[]): Promise<boolean> {
    const s = room.state;
    const reason = s.finish!.outcome === 'abandoned' ? '房间放弃' : '房间结束';
    let progress = false;
    for (const d of open) {
      if (this.stopped || room.state.closed) return progress;
      const cur = room.state.dispatches[d.seq];
      if (!isOpenPhase(cur.phase)) { progress = true; continue; }
      const p = participant(room.state, cur.participantId);
      const agentId = p?.agentId ?? null;
      if (!cur.interruptRequested && cur.phase !== 'queued') {
        room.append({ event: 'interrupt_requested', participant_id: cur.participantId, agent_id: agentId, messageId: cur.messageId, reason, error: null });
        progress = true;
      }
      if (cur.phase === 'queued' && !agentId) {
        // Never sent and no session exists — nothing can be running; fold it in place.
        room.append({ event: 'turn_canceled', participant_id: cur.participantId, agent_id: null, messageId: cur.messageId, reason: `${reason}，排队未发`, run_ms: 0, wait_ms: 0 });
        progress = true;
        continue;
      }
      const res = await this.stopConfirm(room, cur, agentId, '房间');
      if (res === 'unconfirmed') continue;
      const now = room.state.dispatches[d.seq];
      if (isOpenPhase(now.phase)) {
        const c = clocks(now, new Date().toISOString());
        const why = cur.phase === 'queued' ? (res === 'stopped' ? `${reason}，发送途中收尾` : `${reason}，排队未发`) : `${reason}，已请求中断`;
        room.append({ event: 'turn_canceled', participant_id: now.participantId, agent_id: agentId, messageId: now.messageId, reason: why, run_ms: c.runMs, wait_ms: c.waitMs });
      }
      progress = true;
    }
    return progress;
  }

  /**
   * The stop call for this dispatch already went out: either this process sent it, or a durable
   * 「中断」 mark on a discussion/recorder dispatch recorded one (「中断」 stops the session before
   * the mark lands — a mark without an error means the call returned). A task-relay mark proves
   * nothing: its stop is sent by the settle or the close, never by the mark itself.
   */
  private stopAsked(room: Room, d: DispatchState): boolean {
    if (this.cancelSent.has(d.messageId)) return true;
    if (!d.interruptRequested || d.relayId) return false;
    return room.events.some(e => e.event === 'interrupt_requested' && e.messageId === d.messageId && e.error === null && (e.reason === '主持人中断' || e.reason === '单轮超时'));
  }

  /**
   * Stop the live turn if there is one, then confirm it ended — shared by the task settle, the
   * room close and the upgrade recovery. 'idle' = nothing was ever sent or the session is already
   * quiet; 'stopped' = the turn was stopped and its end confirmed; 'unconfirmed' = still running
   * or unknowable, with a stop_unconfirmed notice recorded and the caller left to retry later.
   */
  private async stopConfirm(room: Room, d: DispatchState, agentId: string | null, scope: '派活' | '房间' | '恢复', rec: { recovery?: '0.7.1-r1' } = {}): Promise<'idle' | 'stopped' | 'unconfirmed'> {
    const fail = (why: string): 'unconfirmed' => { this.unconfirmed(room, d, why, scope, rec); return 'unconfirmed'; };
    if (!agentId) return 'idle'; // no session exists — nothing the daemon could be running
    if (!this.adapter.connected()) return fail('与守护进程的连接断开了');
    if (d.phase === 'queued') {
      // Never sent — it folds when the session is confirmed quiet. A busy session means a send
      // landed without a line; that turn is stopped like a delivered one.
      if (await this.turnEnded(agentId)) return 'idle';
      if (this.cancelSent.has(d.messageId)) return fail('回合仍在运行，停止尚未确认');
      try {
        await Promise.race([this.adapter.cancel(agentId), sleep(CLOSE_CANCEL_MS).then(() => { throw new Error(`停止接口 ${CLOSE_CANCEL_MS / 1000} 秒没有返回`); })]);
        this.cancelSent.add(d.messageId);
      } catch (error) { return fail(describe(error)); }
      return (await this.turnEnded(agentId)) ? 'stopped' : fail('回合仍在运行，停止尚未确认');
    }
    if (!this.stopAsked(room, d)) {
      try {
        await Promise.race([this.adapter.cancel(agentId), sleep(CLOSE_CANCEL_MS).then(() => { throw new Error(`停止接口 ${CLOSE_CANCEL_MS / 1000} 秒没有返回`); })]);
        this.cancelSent.add(d.messageId);
      } catch (error) { return fail(describe(error)); }
    }
    return (await this.turnEnded(agentId)) ? 'stopped' : fail('回合仍在运行，停止尚未确认');
  }

  /** R142: the close lands only when every related turn is confirmed ended — interrupt acks end with the room, then the relay's stop cleanup, close node, lock release and relay close, then the room's products and room_closed. */
  private finishClose(room: Room): void {
    const s = room.state;
    if (s.closed || !s.finish) return;
    const outcome = s.finish.outcome;
    const requestId = this.closing.get(room.id)?.requestId ?? null;
    const req = { request_id: requestId };
    const reason = outcome === 'abandoned' ? '房间放弃' : '房间结束';
    // Pending interrupt acks end with the room: every turn above is confirmed ended.
    for (const p of sessions(s)) {
      if (p.interruptPending) room.append({ event: 'interrupt_confirmed', participant_id: p.participant_id, ...req });
    }
    // stop_unconfirmed notices written during the settle are answered by the close.
    for (const stop of openStops(s).filter(x => x.reason === 'stop_unconfirmed')) {
      room.append({ event: 'stop_cleared', reason: stop.reason, action: 'room_closed', stop_seq: stop.seq, ...req });
    }
    const relay = openRelay(s);
    if (relay) this.relay.end(room, relay.id, '', reason, requestId);
    // 0.8 (R206): the close lands first — every turn settled, the lock released — then the room's
    // sessions are archived as a post-close step. The archive stays inside the `closing` lifecycle:
    // closeDone waits for the sessions_archived line, so a reopen can never slip between the two —
    // the record order is always room_closed → sessions_archived → room_reopened, and an archived
    // session is never re-archived after being retrieved. A restart between them is picked up by
    // the recovery driver (archiveDebt).
    const sessionsChoice = s.finish.sessions === 'keep' ? 'kept' : 'archived';
    if (outcome === 'abandoned') {
      room.append({ event: 'room_closed', outcome: 'abandoned', sessions: sessionsChoice, ...req });
      if (sessionsChoice === 'archived') void this.archiveDebtRun(room, 'room_closed').catch(e => this.log(`room ${room.id}: archive after close failed: ${describe(e)}`)).finally(() => this.closeDone(room));
      else this.closeDone(room);
      return;
    }
    const template = this.templateFor(room);
    const finish = template.stages.find(x => x.action === 'finish')!;
    // R148: the dedup is scoped to the current close cycle — the artifact's version is the cycle
    // number, so a conclusion from a previous cycle does not satisfy this finish, while a retry of
    // THIS close (same reopen count, e.g. after a mid-close restart) still dedups by version.
    const cycle = s.reopens.length + 1;
    if (!s.artifacts.some(a => a.kind === 'conclusion' && a.version === cycle)) {
      const md = conclusionMarkdown(room.state, { recordFiles: this.recordFiles(room) });
      const written = room.writeRecordFile(finish.artifact ?? '结论.md', md);
      room.append({ event: 'artifact_written', kind: 'conclusion', version: cycle, artifacts: [written], sheet_version: null, missing_sections: [], source_seq: room.state.lastSeq, ...req });
    }
    this.exportConclusion(room, requestId);
    if (s.stage !== finish.id) this.enterStage(room, finish.id, '主持人结束房间', requestId);
    room.append({ event: 'room_closed', outcome: 'finished', sessions: sessionsChoice, ...req });
    if (sessionsChoice === 'archived') void this.archiveDebtRun(room, 'room_closed').catch(e => this.log(`room ${room.id}: archive after close failed: ${describe(e)}`)).finally(() => this.closeDone(room));
    else this.closeDone(room);
  }

  /**
   * 0.8 (R206): the sessions choice of finish/abandon — payload wins, then the remembered
   * preference, then archive. The explicit choice is remembered for the next form.
   */
  private finishSessions(payload: Record<string, unknown>): 'archive' | 'keep' {
    if (payload.sessions !== undefined && payload.sessions !== 'archive' && payload.sessions !== 'keep') {
      throw new ActionError('sessions 只能是 archive 或 keep');
    }
    const choice = (payload.sessions as 'archive' | 'keep' | undefined) ?? readPrefs().finishSessions ?? 'archive';
    writePrefs({ finishSessions: choice });
    return choice;
  }

  /**
   * 0.8 (R206): archive debt — a close recorded sessions:'archived' but the sessions_archived
   * line never landed (restart between them), or a removed participant's sessions were never
   * archived. A landed line clears the debt even when it lists failed ids: failures are reported,
   * not retried forever.
   */
  private archiveDebt(s: RoomState): 'room_closed' | 'participant_removed' | null {
    if (s.closed?.sessions === 'archived' && !s.sessionArchives.some(a => a.reason === 'room_closed')) return 'room_closed';
    // Only a host-initiated removal owes archiving — a session Paseo itself archived or deleted
    // needs nothing from the room.
    if (s.participants.concat(s.executors).some(p => p.removed && p.removedReason === '主持人移出' && p.agentIds.length && !s.sessionArchives.some(a => a.reason === 'participant_removed' && p.agentIds.some(id => a.agentIds.includes(id))))) return 'participant_removed';
    return null;
  }

  private async archiveDebtRun(room: Room, debt: 'room_closed' | 'participant_removed', rec: { recovery?: '0.7.1-r1' } = {}): Promise<void> {
    // The close path and the recovery driver can both reach here — one in-flight archive per room;
    // whoever waits re-checks the debt, which the first run's sessions_archived already cleared.
    const key = `archive:${room.id}`;
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    try {
      await this.refreshLive();
      if (this.archiveDebt(room.state) !== debt) return;
      if (debt === 'room_closed') {
        // 未移出的参与者、记录员、历次执行方 — every agent id each of them ever used.
        const ids = sessions(room.state).filter(p => !p.removed).flatMap(p => p.agentIds);
        await this.archiveSessions(room, ids, 'room_closed', null, rec);
        return;
      }
      for (const p of room.state.participants.concat(room.state.executors)) {
        if (!p.removed || p.removedReason !== '主持人移出' || !p.agentIds.length) continue;
        if (room.state.sessionArchives.some(a => a.reason === 'participant_removed' && p.agentIds.some(id => a.agentIds.includes(id)))) continue;
        await this.archiveSessions(room, p.agentIds, 'participant_removed', null, rec);
      }
    } finally { this.inflight.delete(key); }
  }

  /**
   * 0.8 (R206): archive each agent id through Paseo, then record the outcome. An id Paseo already
   * reports as archived is not called again but still lands in agent_ids — the line states which
   * sessions are archived, not which calls ran. Failures go into `failed`; they never block the
   * close or the removal.
   */
  private async archiveSessions(room: Room, agentIds: readonly string[], reason: 'room_closed' | 'participant_removed', requestId: string | null, rec: { recovery?: '0.7.1-r1' } = {}): Promise<void> {
    const ids = [...new Set(agentIds)];
    if (!ids.length) return;
    const failed: { agent_id: string; error: string }[] = [];
    for (const id of ids) {
      if (this.live.get(id)?.archivedAt) continue;
      try { await this.adapter.archive(id); this.liveAt = 0; }
      catch (error) { failed.push({ agent_id: id, error: error instanceof Error ? error.message : String(error) }); }
    }
    room.append({ event: 'sessions_archived', agent_ids: ids, reason, failed: failed.length ? failed : null, request_id: requestId, ...rec });
  }

  /**
   * 0.10 (R403/R404): archive the sessions of finished one-job work — a dispatch's own verifier once
   * the dispatch ended, a recorder session once its summary was written (or failed), and the session
   * a one-shot recorder replaced. Paseo first, then the line; a session Paseo already shows archived
   * (the worker stopped between the two) only gets its line. A failure is reported on the line.
   */
  private ensureOneShots(room: Room): void {
    const key = `oneshot:${room.id}`;
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    void this.archiveOneShots(room).catch(error => this.log(`room ${room.id}: one-shot archive failed: ${describe(error)}`)).finally(() => this.inflight.delete(key));
  }

  private async archiveOneShots(room: Room): Promise<void> {
    for (const debt of oneShotDebts(room.state)) {
      if (this.stopped || this.closeActive(room.state)) return;
      const failed: { agent_id: string; error: string }[] = [];
      for (const id of debt.agentIds) {
        if (this.live.get(id)?.archivedAt) continue;
        try { await this.adapter.archive(id); this.liveAt = 0; }
        catch (error) { failed.push({ agent_id: id, error: describe(error) }); }
      }
      // Re-check: another path (the room's own close) may have recorded these ids meanwhile.
      if (!oneShotDebts(room.state).some(d => d.participantId === debt.participantId)) continue;
      room.append({ event: 'sessions_archived', participant_id: debt.participantId, agent_ids: debt.agentIds, reason: debt.reason, failed: failed.length ? failed : null });
    }
  }

  /**
   * 0.10 r1 (W1): the brief is a derived file — failing to write it never holds the room. A failure
   * backs off (2 s, doubling up to 5 min, in memory) and raises one non-blocking notice; the attempt
   * that succeeds clears it. brief_written is only written after the file is.
   */
  private tryBrief(room: Room, checkFile = false): void {
    const retry = this.briefRetry.get(room.id);
    if (retry && Date.now() < retry.nextAt) return;
    try {
      this.ensureBrief(room, checkFile);
    } catch (error) {
      const failures = (retry?.failures ?? 0) + 1;
      this.briefRetry.set(room.id, { failures, nextAt: Date.now() + Math.min(BRIEF_RETRY_MAX_MS, BRIEF_RETRY_MS * 2 ** (failures - 1)) });
      this.log(`room ${room.id} brief write failed (${failures}): ${describe(error)}`);
      if (!room.state.closed && !openStops(room.state).some(x => x.reason === 'brief_failed')) {
        this.stopRoom(room, 'brief_failed', `项目简报写不进去：${describe(error)}。提问、派活照常进行；过一会儿会自动再写，写成功后这条提示自动消失。`, { blocking: false });
      }
      return;
    }
    this.briefRetry.delete(room.id);
    for (const stop of openStops(room.state).filter(x => x.reason === 'brief_failed')) room.append({ event: 'stop_cleared', reason: stop.reason, action: 'brief_written', stop_seq: stop.seq });
  }

  /**
   * 0.10 (R406): write 项目简报.md when its basis (constraints, summary version, opening question)
   * moved, or — `checkFile`, on load — when the file is gone or no longer what the last
   * brief_written recorded. The file first, then the line; a stop between the two is caught by the
   * same check on the next load and written again as a new version.
   */
  private ensureBrief(room: Room, checkFile = false): void {
    const s = room.state;
    if (!s.protocol || s.closed || !s.hostMessages.length || this.closeActive(s)) return;
    const last = s.briefs.at(-1);
    let reason: 'basis' | 'file' | null = briefDue(s) ? 'basis' : null;
    if (!reason && checkFile && last) {
      let onDisk: string | null = null;
      try { onDisk = sha256(fs.readFileSync(last.path)); } catch { onDisk = null; }
      if (onDisk !== last.sha256) reason = 'file';
    }
    if (!reason) return;
    const basis = briefBasis(s);
    const version = (last?.version ?? 0) + 1;
    // r1 (U2): the room's own time zone, named — not UTC.
    const ts = zonedStamp(new Date(), this.catalog.defaults.timezone);
    const written = room.writeRecordFile(BRIEF_FILE, briefMarkdown(s, basis, version, ts, briefChange(s, basis, reason)));
    room.append({ event: 'brief_written', version, path: written.path, sha256: written.sha256, pins: basis.pins, summary_revision: basis.summaryRevision, opening_seq: basis.openingSeq });
  }

  /** 0.10 (R406): the brief version a rebuild from this snapshot follows (null when no version shows it). */
  private briefOf(state: RoomState, snapshot: BatchSnapshot): { version: number } | null {
    const brief = briefFor(state, { pins: snapshot.pins, summaryRevision: snapshot.summaryRevision, openingSeq: state.hostMessages[0]?.seq ?? null });
    return brief ? { version: brief.version } : null;
  }

  private closeDone(room: Room): void {
    const entry = this.closing.get(room.id);
    this.closing.delete(room.id);
    entry?.resolve();
  }

  private recordFiles(room: Room): string[] {
    try {
      // Relay documents live one level down, in 接力-<n> (pre-0.7) or 派活-<n>.
      return fs.readdirSync(room.recordDir, { withFileTypes: true }).filter(f => !f.name.startsWith('.'))
        .flatMap(f => (f.isDirectory() && (f.name.startsWith('接力-') || f.name.startsWith('派活-')) ? fs.readdirSync(`${room.recordDir}/${f.name}`).sort().map(x => `${f.name}/${x}`) : [f.name])).sort();
    } catch { return []; }
  }

  enterStage(room: Room, stage: string, reason: string, requestId: string | null): void {
    const n = (room.state.stageRuns[stage] ?? 0) + 1;
    room.append({ event: 'stage_entered', stage, reason, stage_run_id: `${stage}-${n}`, request_id: requestId });
  }

  // ------------------------------------------------------------------ worker loop

  kick(): void { setTimeout(() => void this.tick(), 10); }

  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      const rooms = [...this.store.rooms.values()].filter(r => !this.isReadOnly(r) && r.state.protocol);
      // R141: a room whose close intent is durable keeps being driven until room_closed lands —
      // an unconfirmed stop pauses the close, it never abandons it (R142).
      const closing = rooms.filter(r => !r.state.closed && this.closeActive(r.state));
      const active = rooms.filter(r => !r.state.closed && !this.closeActive(r.state));
      // R142/R144: a closed room — or an open room carrying a closed relay's leftover — may still
      // owe turn confirmation, a relay close or a stale stop: the recovery driver repairs it.
      const orphans = rooms.filter(r => this.needsRecovery(r.state));
      // 0.10 (R403/R404): one-job sessions whose job is over — open or closed rooms alike.
      const oneShots = rooms.filter(r => !this.closeActive(r.state) && oneShotDebts(r.state).length > 0);
      if (!active.length && !closing.length && !orphans.length && !oneShots.length) return;
      if (Date.now() - this.liveAt > 4000) await this.refreshLive();
      for (const room of active) {
        try { await this.step(room); } catch (error) { this.log(`room ${room.id} step failed: ${describe(error)}`); }
      }
      for (const room of closing) this.ensureClose(room);
      for (const room of orphans) this.ensureRecover(room);
      for (const room of rooms) if (!this.closeActive(room.state) && oneShotDebts(room.state).length) this.ensureOneShots(room);
    } finally {
      this.ticking = false;
    }
  }

  private async refreshLive(): Promise<void> {
    try {
      this.live = await this.adapter.listAgents({fresh:true});
      this.liveAt = Date.now();
      this.liveOk = true;
    } catch (error) {
      this.liveOk = false;
      this.log(`agents.list failed: ${describe(error)}`);
    }
  }

  private async step(room: Room): Promise<void> {
    const template = this.catalog.templates[room.state.template];
    if (!template || !room.state.protocol) return;
    const s = room.state;
    this.observeParticipants(room);
    if (room.state.closed) return;
    const now = new Date().toISOString();
    // §6: the project directory was removed. Nothing is sent until it is back.
    if (!fs.existsSync(s.projectDir)) {
      if (!fs.existsSync(room.jsonlPath)) {
        if (!this.faults.has(room.id)) this.log(`room ${room.id} held: project and record directory missing`);
        this.faults.set(room.id, `项目目录不存在：${s.projectDir}，房间记录也随之不在了。恢复目录后房间自动继续；在此之前不能操作。`);
        return;
      }
      if (!openStops(s).some(x => x.reason === 'project_missing')) this.stopRoom(room, 'project_missing', `项目目录不存在：${s.projectDir}。恢复目录前不会发出任何派活。`, { blocking: true });
      return;
    }
    if (this.faults.delete(room.id)) this.log(`room ${room.id} resumed: project directory is back`);
    for (const stop of openStops(s).filter(x => x.reason === 'project_missing')) room.append({ event: 'stop_cleared', reason: stop.reason, action: 'project_back', stop_seq: stop.seq });
    // 0.10 r1 (W3): a creation stop whose dispatch ended some other way (interrupted, the room closing) blocks nothing any more.
    for (const stop of openStops(s).filter(x => x.reason === 'create_failed')) {
      const d = typeof stop.detail.messageId === 'string' ? dispatchByMessageId(s, stop.detail.messageId) : null;
      if (!d || !isOpenPhase(d.phase)) room.append({ event: 'stop_cleared', reason: stop.reason, action: 'dispatch_ended', stop_seq: stop.seq });
    }
    // 0.10 (R406): the brief follows constraints, summary and opening before any new session is built
    // from it; r1 (W1): a failed write never holds the rest of the step.
    this.tryBrief(room);
    this.finishRotations(room);

    for (const p of sessions(s)) {
      if (p.removed) continue;
      // 0.7.1-r1 (R144): a dispatch the recovery driver owns (a closed relay's leftover on an open
      // room) is never sent, watched or interrupted by the ordinary worker — the recovery checks
      // the real session and folds it, a worker path cannot be trusted with the fold.
      const open = p.dispatches.map(seq => s.dispatches[seq]).filter(d => d && isOpenPhase(d.phase) && !this.recoveryOwns(s, d));
      if (!open.length) continue;
      // A rebuild package always goes before the task it prepares.
      const next = open.find(d => d.kind === 'rebuild') ?? open[0];
      if (next.phase === 'queued') void this.send(room, template, p, next);
      else if (next.phase === 'accepted' || next.phase === 'waiting') {
        void this.wait(room, template, p, next);
        // §3.12: a slow answer in the discussion is pointed out; §4.7: a relay step and the recorder are interrupted.
        const limit = turnLimit(s, next);
        if (limit !== null && clocks(next, now).runMs > limit && !next.interruptRequested) {
          if (!next.relayId && next.kind !== 'compact') this.timeoutNotice(room, p, next, limit);
          else void this.interrupt(room, next, 'guard_timeout', null);
        }
      }
    }
    this.advanceRoom(room);
    this.relay.advance(room);
    // 0.7.1 (F1/F2): settle work left after a landed turn, a crash, or a cleared repair stop.
    const pending = room.state.relays.find(r => r.flow === 'task' && !r.closed && relaySettlePending(room.state, r));
    if (pending) this.ensureSettle(room, pending);
    await this.maybeSwapContexts(room);
    await this.archiveRotatedSessions(room);
    this.checkTokens(room);
  }

  /** §3.12: a slow answer is only pointed out, once; the host may interrupt. */
  private timeoutNotice(room: Room, p: ParticipantState, d: DispatchState, limitMs: number): void {
    if (room.state.stops.some(x => x.reason === 'turn_timeout' && x.detail.messageId === d.messageId)) return;
    this.stopRoom(room, 'turn_timeout', `${p.label} 这一轮已经超过 ${Math.round(limitMs / 60000)} 分钟还没答完。可以继续等，也可以中断；晚到的回复照常记入。`, { blocking: false, participant_id: p.participant_id, messageId: d.messageId });
  }

  /** Waiting batches first (in order), then a finish that was waiting for its summary. */
  private advanceRoom(room: Room): void {
    for (const batch of room.state.batches) {
      if (room.state.closed) return;
      if (!batch.frozen && !batch.withdrawn) this.processBatch(room, batch, null);
    }
    // R92: a frozen batch whose dispatch loop was interrupted still owes its missing recipients.
    // Each tick re-offers them a package built from the frozen snapshot, like supersedeQueued.
    for (const batch of room.state.batches) {
      if (room.state.closed) return;
      if (!batch.frozen || batch.withdrawn) continue;
      for (const pid of missingRecipients(room.state, batch)) {
        const p = participant(room.state, pid);
        if (!p || p.removed) continue;
        const pendingRebuild = p.dispatches.some(x => x > p.generationSeq && room.state.dispatches[x]?.kind === 'rebuild' && isOpenPhase(room.state.dispatches[x].phase));
        const snapshot: BatchSnapshot = { cutoffSeq: batch.frozen.cutoffSeq, summaryRevision: batch.frozen.summary?.revision ?? null, pins: activePins(room.state).map(x => ({ pin_id: x.id, version: x.version })) };
        const outcome = sayPackage({ state: room.state, participantId: pid, batch: { hostSeq: batch.hostSeq, mode: batch.mode, quoteSeqs: batch.quoteSeqs, ordinal: askOrdinal(room.state, batch), skipSummary: true }, snapshot, task: this.catalog.roles.talker ?? '', systemPrompt: this.rulesInSession(room.state, pid), pendingRebuild });
        if (outcome.kind === 'package') this.queueSay(room, p, batch.id, outcome, null);
        else if (outcome.kind === 'over_budget') {
          // The stop marks the recipient as handled, so this does not retry every tick (R92/R93).
          this.stopRoom(room, outcome.reason, `给 ${p.label} 补派的包有 ${outcome.chars} 字，超过整包上限 ${outcome.limit} 字，这份没有发出。可以撤销部分约束后重新提问。`, { blocking: false, batch_id: batch.id, participant_id: pid, chars: outcome.chars, limit: outcome.limit });
        }
      }
    }
    const s = room.state;
    if (s.finish && !s.closed && !openCompact(s)) {
      const failed = openStops(s).some(x => x.reason === 'summary_failed' && x.detail.purpose === 'finish');
      if (!failed) this.completeFinish(room, null);
    }
  }

  /**
   * R61/R62: decide only after a participant turn and, for discussion, after the whole batch ended.
   * 0.9 (R236): only a swap the host approved (「换新会话」 on the suggestion) runs.
   */
  private contextSwapCandidate(state: RoomState, p: ParticipantState): DispatchState | null {
    if (p.removed || p.relayId || p.contextUsedTokens === null || p.swapApprovedSeq <= p.generationSeq) return null;
    if (this.liveStatus(p.agentId) !== 'idle') return null;
    if (openStops(state).some(x => x.reason === 'context_swap_failed' && x.detail.participant_id === p.participant_id)) return null;
    if (p.dispatches.some(seq => { const d = state.dispatches[seq]; return d && isOpenPhase(d.phase); })) return null;
    const completed = p.dispatches.map(seq => state.dispatches[seq]).filter(d => d && d.phase === 'completed' && d.kind !== 'rebuild' && d.kind !== 'compact');
    const last = completed.at(-1) ?? null;
    if (!last || last.seq <= p.generationSeq || (p.contextSwapDeferredSeq > 0 && (last.replySeq ?? last.seq) <= p.contextSwapDeferredSeq)) return null;
    if (last.kind === 'say') {
      const batch = batchById(state, last.batchId);
      if (!batch || batchStatus(state, batch) !== 'ended') return null;
    }
    return last;
  }

  private async maybeSwapContexts(room: Room): Promise<void> {
    const s = room.state;
    if (s.closed || s.finish || this.closing.has(room.id) || openCompact(s)) return;
    // 0.9 (R236): over the threshold the room asks first — a stop for this participant only — and
    // never swaps by itself. Checked every pass, so usage from native turns (§9.3) counts as well.
    for (const p of s.participants) {
      if (!contextSwapDue(room.state, p) || this.liveStatus(p.agentId) !== 'idle') continue;
      if (p.dispatches.some(seq => isOpenPhase(room.state.dispatches[seq]?.phase ?? 'completed'))) continue;
      room.append({ event: 'context_swap_suggested', participant_id: p.participant_id, agent_id: p.agentId, used_tokens: p.contextUsedTokens!, max_tokens: p.contextMaxTokens, threshold: contextSwapThreshold(room.state, p), ...(p.contextEstimated ? { estimated: true } : {}) });
    }
    const candidate = s.participants.map(p => ({ p, d: this.contextSwapCandidate(s, p) })).find(x => x.d !== null);
    if (!candidate) return;
    const boundary = batchBoundaries(s).at(-1) ?? null;
    if (boundary === null) return;
    const summary = currentSummary(s);
    const turnSeq = candidate.d!.replySeq ?? candidate.d!.seq;
    // The swap must be preceded by a summary revision written after this threshold-crossing turn.
    // A writer may therefore wait at review until sheet confirmation adds the next room boundary.
    if (!summary || summary.seq <= turnSeq || summary.throughSeq < boundary) {
      const next = latestBoundary(s);
      if (next === null) return;
      this.queueCompact(room, next, 'context_swap', candidate.d!.batchId, null, false, candidate.p.participant_id);
      return;
    }
    await this.rotateParticipant(room, candidate.p, summary.revision, boundary);
  }

  /** The package is recorded before it can be sent; the rotation line closes the old generation. */
  private async rotateParticipant(room: Room, p: ParticipantState, summaryVersion: number, cutoffSeq: number): Promise<void> {
    const key = `rotate:${room.id}:${p.participant_id}`;
    if (this.inflight.has(key) || !p.agentId) return;
    this.inflight.add(key);
    const oldAgent = p.agentId;
    const usedTokens = p.contextUsedTokens ?? Math.ceil(p.dispatchedChars * 1.2);
    const estimated = p.contextEstimated;
    try {
      const snapshot: BatchSnapshot = { cutoffSeq, summaryRevision: summaryVersion, pins: activePins(room.state).map(x => ({ pin_id: x.id, version: x.version })) };
      const pack = rebuildPackage(room.state, p.participant_id, snapshot, null, { rules: this.rebuildRules(room.state, p), brief: this.briefOf(room.state, snapshot) });
      const newAgent = await this.createParticipant(room, p, `rotate-${p.participant_id}-${p.rotated.length}`, 'context_swap');
      const current = participant(room.state, p.participant_id)!;
      const seq = room.state.lastSeq + 1;
      room.append({
        event: 'dispatch_queued', participant_id: p.participant_id, agent_id: newAgent, messageId: messageIdFor(room.id, seq), kind: 'rebuild', delivery: 'default', round: null, counts_round: false,
        text: pack.text, cc_seqs: [], provider: current.provider, model: current.configExpected.model, mode: current.configExpected.mode, thinking: current.configExpected.thinking, template_version: room.state.templateVersion, prompt_version: room.state.promptVersion,
        stage_run_id: room.state.stageRunId, batch_id: null, context: pack.context,
      });
      room.append({ event: 'participant_rotated', participant_id: p.participant_id, agent_id: newAgent, old_agent_id: oldAgent, new_agent_id: newAgent, reason: 'context_window', used_tokens: usedTokens, estimated, summary_version: summaryVersion });
      try { await this.adapter.archive(oldAgent); this.archivedRotations.add(oldAgent); this.liveAt = 0; }
      catch (error) { this.log(`room ${room.id}: archive rotated session failed: ${describe(error)}`); }
      this.kick();
    } finally {
      this.inflight.delete(key);
    }
  }

  /**
   * §10.3 (W3/T370): a swap writes participant_created, the rebuild package, then participant_rotated.
   * A worker that stopped before the last line left the participant on its new session, rebuild
   * queued, without the rotation — it is finished here, never started over (no second session).
   */
  private finishRotations(room: Room): void {
    const s = room.state;
    if (s.closed) return;
    for (const p of s.participants) {
      if (p.removed || p.sessionChangeReason !== 'context_swap' || !p.agentId) continue;
      if (this.inflight.has(`rotate:${room.id}:${p.participant_id}`) || p.rotated.some(r => r.newAgentId === p.agentId)) continue;
      const rebuild = p.dispatches.map(seq => s.dispatches[seq]).find(d => d?.kind === 'rebuild' && d.agentId === p.agentId && d.context?.mode === 'rebuild');
      const oldAgent = [...p.agentIds].reverse().find(id => id !== p.agentId);
      if (!rebuild || !oldAgent) continue;
      room.append({
        event: 'participant_rotated', participant_id: p.participant_id, agent_id: p.agentId, old_agent_id: oldAgent, new_agent_id: p.agentId, reason: 'context_window',
        used_tokens: p.contextUsedTokens ?? Math.ceil(p.dispatchedChars * 1.2), estimated: p.contextEstimated, summary_version: rebuild.context!.summary?.revision ?? currentSummary(s)?.revision ?? 0,
      });
      this.log(`room ${room.id}: ${p.participant_id} context swap to ${p.agentId} was cut off before participant_rotated; finished`);
    }
  }

  /** Retry archive after a transient daemon error, including after a worker restart. */
  private async archiveRotatedSessions(room: Room): Promise<void> {
    for (const rotation of room.state.participants.flatMap(p => p.rotated)) {
      if (this.archivedRotations.has(rotation.oldAgentId)) continue;
      const brief = this.live.get(rotation.oldAgentId);
      if (brief?.archivedAt) { this.archivedRotations.add(rotation.oldAgentId); continue; }
      if (!brief) continue;
      try { await this.adapter.archive(rotation.oldAgentId); this.archivedRotations.add(rotation.oldAgentId); this.liveAt = 0; }
      catch (error) { this.log(`room ${room.id}: retry archive rotated session failed: ${describe(error)}`); }
      return;
    }
  }

  private observeParticipants(room: Room): void {
    // R142: a closed room's leftover turns are the recovery driver's, not the observer's — a
    // line written here would land after room_closed with no recovery tag.
    if (!this.liveOk || room.state.closed) return;
    const s = room.state;
    for (const p of sessions(s)) {
      if (p.removed || !p.agentId) continue;
      // 0.10 (R403/R404): a one-job session whose job is over has nothing left to watch — the room
      // archives it itself, and one archived before its sessions_archived line landed is that archive,
      // neither a removal nor a closed session.
      if (oneShotDone(room.state, p)) continue;
      const brief = this.live.get(p.agentId);
      const d = currentDispatch(room.state, p.participant_id);
      // The adapter deliberately reports unobserved sessions as closed. A session
      // just created by this instance has not lost env by native resume; poisoning
      // its generation here would rebuild it after every first reply. An explicit
      // native close or archive still counts. This grants no timeline access.
      if (this.freshUnsent(p) && brief) continue;
      // 0.8 (R206/S9): a session the room itself archived (p.archived) is expected — a normal send
      // retrieves it; only an external archive (or a delete) marks the participant removed.
      if (!brief || (brief.archivedAt && !p.archived)) {
        room.append({ event: 'participant_removed', participant_id: p.participant_id, agent_id: p.agentId, reason: brief ? '会话已在 Paseo 里归档' : '会话已在 Paseo 里删除' });
        this.stopRoom(room, 'participant_removed', `${p.participant_id === RECORDER_ID ? '记录员' : p.label} 的会话已${brief ? '归档' : '删除'}，已标为移出。${p.participant_id === RECORDER_ID ? '之后的摘要更新会失败，可以手写摘要。' : '其他参与者照常讨论。'}`, { blocking: false, participant_id: p.participant_id });
        continue;
      }
      // R238: a native turn whose session closed or was archived before it ended is not read.
      if (brief.status === 'closed' || brief.archivedAt) {
        for (const x of this.pendingNative.values()) if (x.roomId === room.id && x.participantId === p.participant_id && !x.tainted) x.tainted = '这一轮期间会话被关闭或归档，不读取';
      }
      if (brief.status === 'closed' && !p.closedObserved && !(d && ['accepted', 'waiting'].includes(d.phase))) {
        room.append({ event: 'participant_closed', participant_id: p.participant_id, agent_id: p.agentId, observed: 'agents.list' });
      }
      if (brief.status === 'closed' && d && ['accepted', 'waiting'].includes(d.phase) && !this.inflight.has(`send:${d.messageId}`) && !this.recoveryOwns(s, d)) {
        // The daemon restarted mid-turn: that turn is gone. Nothing is reopened here. A dispatch
        // the recovery owns is left to the recovery driver — it checks the same closed session and
        // folds with the recovery tag instead of the restart reason.
        const c = clocks(d, new Date().toISOString());
        room.append({ event: 'turn_canceled', participant_id: p.participant_id, agent_id: p.agentId, messageId: d.messageId, reason: '守护进程重启，回合中断', run_ms: c.runMs, wait_ms: c.waitMs });
        room.append({ event: 'participant_closed', participant_id: p.participant_id, agent_id: p.agentId, observed: 'agents.list' });
        if (d.kind === 'compact') this.afterCompact(room, room.state.dispatches[d.seq]);
        else if (d.relayId) this.relay.restartCanceled(room, room.state.dispatches[d.seq]);
        else this.stopRoom(room, 'restart_canceled', `守护进程重启，${p.label} 的回合中断了，这个问题没有得到回答。可以重新提问；它的后台命令可能仍在运行。`, { blocking: false, participant_id: p.participant_id, messageId: d.messageId });
      }
    }
  }

  // ---------------- send

  private freshUnsent(p: ParticipantState): boolean {
    const brief = p.agentId ? this.live.get(p.agentId) : undefined;
    return Boolean(p.agentId && this.freshUnsentAgents.has(p.agentId) && !p.closedInGeneration && !p.reopenedNatively && !p.archived && brief?.rawStatus !== 'closed' && !brief?.archivedAt);
  }

  private blockedForParticipant(room: Room, p: ParticipantState): boolean {
    const s = room.state;
    if (openStops(s).some(x => x.reason === 'project_missing')) return true;
    return openStops(s).some(x => PARTICIPANT_STOPS.includes(x.reason) && x.detail.participant_id === p.participant_id);
  }

  /**
   * 0.8 (R203): align a live session to the expected config. On success writes
   * participant_config_applied — with the capability-derived write/resume of the new mode — and
   * returns true. On failure the message that triggered it is NOT sent; only this participant is
   * blocked by a config_apply_failed stop (「重试」/「改回原来的配置」, no automatic retry).
   */
  private async alignParticipant(room: Room, participantId: string): Promise<boolean> {
    const p = participant(room.state, participantId);
    const agentId = p?.agentId;
    if (!p || !agentId || configEquals(p.configExpected, p.configApplied)) return true;
    const target = { ...p.configExpected };
    // 「跟随默认」在对齐时解析为 provider 当前默认模型的具体 id——校验（checkSessionConfig）与
    // 应用对准同一个模型。直接传 modelId:null 会把会话重置成 'default' 别名，它的强度可选项更窄
    // （S8b：'off' 不在其中），清单里合法的值到别名上会被拒。清单取不到时回退传 null（别名），
    // 不合法的组合仍由 config_apply_failed 接住。
    const resolved = target.model === null
      ? { ...target, model: (await this.providerModels(p.provider)).defaultModel }
      : target;
    try {
      const notice = await this.adapter.applyConfig(agentId, resolved);
      const cap = capabilityFor(this.catalog.capabilities!, p.provider, target.mode);
      room.append({
        event: 'participant_config_applied', participant_id: participantId, agent_id: agentId,
        model: target.model, thinking: target.thinking, mode: target.mode,
        notice: notice ? { type: notice.type, message: notice.message } : null,
        caps: { write: cap.write, resume: cap.resume },
      });
      this.liveAt = 0;
      return true;
    } catch (error) {
      const who = participantId === RECORDER_ID ? '记录员' : p.label;
      if (!openStops(room.state).some(x => x.reason === 'config_apply_failed' && x.detail.participant_id === participantId)) {
        this.stopRoom(room, 'config_apply_failed', `${who} 的配置没有改成功：${describe(error)}。它的下一条消息先不发；可以「重试」，或「改回原来的配置」。`, { blocking: true, participant_id: participantId });
      }
      return false;
    }
  }

  /** 0.8 (R203/S7b): a turn that went out under the old config is aligned once its session is open again. */
  private async alignPending(room: Room, participantId: string): Promise<void> {
    const key = `align:${participantId}`;
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    try {
      const p = participant(room.state, participantId);
      if (!p || !p.agentId || p.archived || room.state.closed || this.closeActive(room.state)) return;
      if (configEquals(p.configExpected, p.configApplied)) return;
      // The send that retrieved the session raced the last agents.list — refresh before judging.
      if (this.liveStatus(p.agentId) === 'closed' || this.liveStatus(p.agentId) === undefined) await this.refreshLive();
      if (this.liveStatus(p.agentId) === 'closed') return; // still closed — its next send aligns instead
      if (openStops(room.state).some(x => x.reason === 'config_apply_failed' && x.detail.participant_id === participantId)) return;
      await this.alignParticipant(room, participantId);
    } finally {
      this.inflight.delete(key);
    }
  }

  private async send(room: Room, template: TemplateDef, p: ParticipantState, d: DispatchState): Promise<void> {
    const key = `send:${d.messageId}`;
    if (this.inflight.has(key)) return;
    if (this.blockedForParticipant(room, p)) return;
    // 0.7.1 (F1): the interrupt intent is persisted before any side effect — a dispatch carrying
    // it is never sent, whether it is still queued or was marked while a send was already under way.
    if (room.state.dispatches[d.seq].interruptRequested) return;
    // 0.7.1-r1 (R141): the room's close intent owns every dispatch from the moment it is durable.
    if (room.state.closed || this.closeActive(room.state)) return;
    // 0.7.1 (F2): a dispatch of a closed relay is never sent — a stale stop action cannot revive it.
    const dispatchRelay = relayById(room.state, d.relayId);
    if (dispatchRelay?.closed) return;
    this.inflight.add(key);
    try {
      let agentId = p.agentId;
      const live = this.liveStatus(agentId);
      const forced = this.forceRebuild.has(`${p.participant_id}:${room.id}`);
      const fresh = this.freshUnsent(p);
      const keep = !fresh && shouldKeepUserConfig(p, this.catalog.capabilities, live);
      const replace = keep || (!fresh && live === 'closed' && p.resume === 'rebuild');
      const keepReason = keep ? 'keep_user_config' : undefined;
      if (agentId && live === undefined) return; // unknown: never guess
      if (agentId && live === 'running' && d.kind !== 'rebuild') return; // only dispatch at turn boundaries
      // 0.9 (R234/T354): a queued package that carries entries the host withheld afterwards means the
      // withhold was cut off before it regenerated the package (the worker stopped between the two
      // lines). It is regenerated now instead of sent — unless it already reached the session, in
      // which case this is the ordinary resend of the same id and the session keeps its one copy.
      if (d.kind === 'say' && carriesWithheld(room.state, d)) {
        const read = agentId && live !== 'closed' ? await this.adapter.readReply(agentId, d.messageId).catch(() => null) : null;
        const landed = agentId && live !== 'closed' ? read?.userMessageFound ?? true : false;
        if (!landed && room.state.dispatches[d.seq].phase === 'queued') {
          this.inflight.delete(key);
          this.supersedeQueued(room, '主持人扣下了条目，重新生成', null, p.participant_id);
          return;
        }
      }
      if (p.participant_id === RECORDER_ID) {
        // 0.10 (R404): every summary is written in a session of its own — the one made for this
        // package (a resend of it keeps it), else a new one; the one it replaces is archived after.
        if (!recorderSessionFor(room.state, d, live)) agentId = await this.createParticipant(room, p, `recorder-${d.seq}-${p.agentIds.length}`, 'one_shot');
      } else if (!agentId) {
        agentId = await this.createParticipant(room, p, `create-${p.participant_id}-${p.agentIds.length}`);
      } else if (p.relayId && replace) {
        // §4.7 / R56: an executor only needs its sheet, which the package carries — a new session gets the same package.
        agentId = await this.createParticipant(room, p, `recreate-${p.participant_id}-${p.agentIds.length}`, keepReason);
      } else if (d.kind !== 'rebuild' && d.kind !== 'compact' && (forced || replace)) {
        this.forceRebuild.delete(`${p.participant_id}:${room.id}`);
        await this.rebuildRoomAsync(room, p, d, keepReason);
        return;
      }
      const current = participant(room.state, p.participant_id)!;
      agentId = current.agentId!;
      this.createFailures.delete(d.messageId);
      // 0.10 (R402): a package built for the session the executor had when it was queued (a reused
      // session gets only what is new) never goes to a session that replaced it — that one needs it all.
      const built = room.state.dispatches[d.seq];
      if (built.relayStep === 'execute' && built.agentId && built.agentId !== agentId && !built.acceptedRecorded && !built.unknownSeen) {
        this.relay.regenerateExecute(room, built, '执行方换了新会话，按新会话重新生成');
        return;
      }
      // 0.10 r1 (W2): nor to a session whose CLI compacted after an incremental package was built for it.
      if (built.relayStep === 'execute' && !built.acceptedRecorded && !built.unknownSeen && !built.text.includes('【项目目录】')
        && current.compactions.some(c => (c.agentId === agentId || c.agentId === null) && c.seq > built.seq)) {
        this.relay.regenerateExecute(room, built, '执行方的会话压缩过上下文，按新会话重新生成');
        return;
      }
      // 0.7.1-r4 (R158): close/interrupt intent may have landed while create/rebuild/reopen was
      // awaited — re-read the record here, before the body leaves. A closing room owns this
      // dispatch: exit the pending path so the close driver stops waiting on it and folds it
      // itself (the finally below releases the in-flight key and nudges ensureClose). The only
      // send a 'finished' close still waits on is the final summary it asked for.
      if (room.state.dispatches[d.seq].interruptRequested) return;
      if (room.state.closed) return;
      if (room.state.finish && !(room.state.finish.outcome === 'finished' && d.kind === 'compact' && d.compact?.purpose === 'finish')) return;
      if (relayById(room.state, d.relayId)?.closed) return;
      // 0.7.1-r3 (R152): the execute body itself is gated by the same project fact — a persisted
      // held lock or an old queue never authorizes a send while another unconfirmed executor turn
      // exists. Checked here, after the async session work, right before the body leaves.
      if (d.relayStep === 'execute' && this.holdForProjectRisk(room, d)) return;
      // 0.8 (R203): a pending config change is aligned right before the body leaves — except on a
      // session Paseo cannot configure while closed (S7b): it answers this turn under the old
      // config and is aligned right after the turn ends, without an extra wake-up message.
      if (!configEquals(current.configExpected, current.configApplied) && live !== 'closed' && !current.archived) {
        if (!(await this.alignParticipant(room, p.participant_id))) return;
      }
      try {
        await this.adapter.send(agentId, d.text, d.messageId);
      } catch (error) {
        const code = error instanceof SendError ? error.code : 'other';
        const message = describe(error);
        const who = p.participant_id === RECORDER_ID ? '记录员' : p.label;
        if (code === 'outcome_unknown') {
          room.append({ event: 'dispatch_unknown', participant_id: p.participant_id, agent_id: agentId, messageId: d.messageId, error: message });
          // 0.7.1 (F2): on a task relay the settle worker stops and confirms the possibly-started
          // turn before the relay closes and the lock frees — the stop is internal, not a question.
          room.append({ event: 'stop', reason: 'outcome_unknown', message: d.relayId ? `派活待核对：发给 ${who} 的消息无法确定是否送达。系统先停止可能已开始的回合，确认结束后才结束这次派活并释放项目占用。` : `派活待核对：发给 ${who} 的消息无法确定是否送达。打开会话看一眼，再选「已收到，继续等」或「未收到，按原编号重发」。`, detail: { blocking: true, participant_id: p.participant_id, messageId: d.messageId, ...(d.relayId ? { relay_id: d.relayId } : {}) } });
          return;
        }
        if (code === 'key_conflict') {
          room.append({ event: 'stop', reason: 'key_conflict', message: `程序错误：派活编号冲突（${d.messageId}）。发给 ${who} 的派活停住了。`, detail: { blocking: true, participant_id: p.participant_id, messageId: d.messageId, ...(d.relayId ? { relay_id: d.relayId } : {}) } });
          return;
        }
        if (live === 'closed') {
          if (p.participant_id === RECORDER_ID || p.relayId) {
            this.log(`room ${room.id}: ${p.participant_id} session could not reopen, creating a new one`);
            await this.createParticipant(room, p, `recreate-${p.participant_id}-${p.agentIds.length}`, p.participant_id === RECORDER_ID ? 'one_shot' : undefined);
            return;
          }
          room.append({ event: 'stop', reason: 'reopen_failed', message: `${who} 的会话重开失败：${message}`, detail: { blocking: true, participant_id: p.participant_id } });
          return;
        }
        // §9.4: Codex compacting out of band (`ActiveTurnNotSteerable { turn_kind: Compact }`) is busy,
        // not failing — Paseo reports idle within milliseconds while the compaction runs ~30 s. Not
        // counted, logged once, sent again on the next pass; only after 5 minutes of it does it count.
        if (/NotSteerable/i.test(message)) {
          const since = this.notSteerableSince.get(d.messageId);
          if (since === undefined) { this.notSteerableSince.set(d.messageId, Date.now()); this.log(`send ${d.messageId}: session busy (${message}); will send again`); return; }
          if (Date.now() - since < NOT_STEERABLE_GRACE_MS) return;
        }
        const failures = (this.sendFailures.get(d.messageId) ?? 0) + 1;
        this.sendFailures.set(d.messageId, failures);
        this.log(`send ${d.messageId} failed (${failures}): ${message}`);
        if (failures >= 3) room.append({ event: 'stop', reason: 'send_failed', message: `发给 ${who} 的派活连续失败 ${failures} 次：${message}`, detail: { blocking: true, participant_id: p.participant_id, messageId: d.messageId, ...(d.relayId ? { relay_id: d.relayId } : {}) } });
        return;
      }
      this.sendFailures.delete(d.messageId);
      this.freshUnsentAgents.delete(agentId);
      this.notSteerableSince.delete(d.messageId);
      // A new turn starts on this id: a stop call remembered from an earlier send does not cover it.
      this.cancelSent.delete(d.messageId);
      // Test switch for R5: widen the window between a send Paseo accepted and the line that records it.
      const pause = this.catalog.defaults.debug.pauseAfterSendMs ?? 0;
      if (pause > 0) { this.log(`debug pause ${pause} ms after sending ${d.messageId}`); await sleep(pause); if (this.stopped) return; }
      // R142: on an already-closed record the landing is only logged — the recovery driver folds
      // the dispatch after checking the real session; no result lines after room_closed.
      if (room.state.dispatches[d.seq].phase === 'queued' && !room.state.closed) {
        room.append({ event: 'dispatch_accepted', participant_id: p.participant_id, agent_id: agentId, messageId: d.messageId, delivery_state: 'accepted' });
        for (const cc of d.ccSeqs) room.append({ event: 'delivered', participant_id: p.participant_id, agent_id: agentId, messageId: d.messageId, cc_seq: cc, delivery_state: 'accepted' });
      }
      if (room.state.closed || this.closeActive(room.state)) {
        // R141: the room is closing (or closed) while this send was under way. A head-start cancel
        // goes out now; the close driver still owns the record fold and the stop confirmation.
        this.log(`room ${room.id}: ${d.messageId} landed after the room closed, asking Paseo to stop it`);
        try { await this.adapter.cancel(agentId); } catch (error) { this.log(`cancel after close ${d.messageId}: ${describe(error)}`); }
      }
      this.liveAt = 0;
    } catch (error) {
      if (error instanceof CreateError) this.createFailed(room, p, d, error.message);
      else this.log(`send ${d.messageId} error: ${describe(error)}`);
    } finally {
      this.inflight.delete(key);
      // 0.7.1 (F1/F2): whatever this send did, a marked relay dispatch is settled from here —
      // a late landing is stopped, an unknown or a failed outcome is folded into the close.
      const latest = room.state.dispatches[d.seq];
      const relay = relayById(room.state, latest?.relayId);
      if (relay?.flow === 'task' && !relay.closed) this.ensureSettle(room, relay);
      // R141: and the room's own close — waiting on this landing — is nudged to re-check.
      this.ensureClose(room);
    }
  }

  private async createParticipant(room: Room, p: ParticipantState, keySuffix: string, reason?: string): Promise<string> {
    const s = room.state;
    const relay = relayById(s, p.relayId);
    const verifier = Boolean(relay) && p.role === 'verifier';
    const who = p.participant_id === RECORDER_ID ? '记录员' : relay ? `${relay.flow === 'task' ? '派活' : '接力'} ${relay.n} · ${verifier ? '验收' : '执行'}` : p.label;
    // Keep the participant/role visible before a narrow session list truncates the room name.
    const title = `${who} · [讨论室] ${s.shortName}`;
    // 0.8: a fresh session is created with the expected config — a pending change needs no alignment.
    const cfg = p.configExpected;
    // 0.9 (R239): a discussion participant of a provider that takes a system prompt gets the talker rules there.
    const systemPrompt = this.systemPromptFor(room.state, p);
    let agentId: string;
    try {
      agentId = await this.adapter.createAgent({ provider: p.provider, model: cfg.model, thinking: cfg.thinking, mode: cfg.mode, cwd: s.projectDir, title, env: p.env, idempotencyKey: `dr-${s.roomId}-${keySuffix}`, ...(systemPrompt ? { systemPrompt } : {}) });
    } catch (error) {
      throw new CreateError(describe(error));
    }
    // R16: what this session was actually created with. Names only — no values ever reach the record.
    const skipKeys = Object.keys(this.catalog.capabilities?.userConfig[p.provider]?.env ?? {});
    const userConfig = { skip_user_instructions: skipKeys.length > 0 && skipKeys.every(k => k in p.env), env: Object.keys(p.env) };
    room.append({ event: 'participant_created', participant_id: p.participant_id, agent_id: agentId, provider: p.provider, model: cfg.model, mode: cfg.mode, thinking: cfg.thinking, title, user_config: userConfig, role: p.participant_id === RECORDER_ID ? 'recorder' : relay ? (verifier ? 'verifier' : 'executor') : 'participant', ...(relay ? { relay_id: relay.id } : {}), ...(reason ? { reason } : {}), ...(systemPrompt ? { system_prompt: { version: sha256(systemPrompt).slice(0, 12) } } : {}) });
    this.freshUnsentAgents.add(agentId);
    this.liveAt = 0;
    return agentId;
  }

  /**
   * 0.10 r1 (W3): a session could not be created for this dispatch. After CREATE_TRIES failures in a row
   * the room stops instead of trying every tick: 「X 的会话建不起来：错误原文」, blocking only that
   * session until the host says 重试 (the dispatch stays queued; the creation keeps its idempotency
   * key, so a retry never makes a second session). The recorder takes the summary-failure way instead
   * — this summary attempt ends and the host writes, retries or skips it — so a question waiting for
   * its summary never sits there silently. The count lives in memory; the stop is in the record.
   */
  private createFailed(room: Room, p: ParticipantState, d: DispatchState, message: string): void {
    const failures = (this.createFailures.get(d.messageId) ?? 0) + 1;
    this.createFailures.set(d.messageId, failures);
    this.log(`room ${room.id}: creating a session for ${p.participant_id} (${d.messageId}) failed (${failures}): ${message}`);
    if (failures < CREATE_TRIES) return;
    this.createFailures.delete(d.messageId);
    const s = room.state;
    const latest = s.dispatches[d.seq];
    if (!latest || latest.phase !== 'queued' || s.closed) return;
    if (p.participant_id === RECORDER_ID && latest.kind === 'compact' && latest.compact) {
      const info = latest.compact;
      const c = clocks(latest, new Date().toISOString());
      room.append({ event: 'turn_failed', participant_id: p.participant_id, agent_id: p.agentId, messageId: d.messageId, error: `记录员的会话建不起来：${message}`, run_ms: c.runMs, wait_ms: c.waitMs });
      const failure = room.append({ event: 'summary_failed', reason: 'unavailable', from_seq: info.from_seq, to_seq: info.to_seq, input_sha256: info.input_sha256, batch_id: info.batch_id, purpose: info.purpose, detail: `会话建不起来：${message}` });
      this.summaryStop(room, failure.seq, 'unavailable', `会话建不起来：${message}`, info.batch_id, info.purpose, null, info.participant_id ?? null);
      return;
    }
    if (openStops(s).some(x => x.reason === 'create_failed' && x.detail.participant_id === p.participant_id)) return;
    this.stopRoom(room, 'create_failed', `${sessionWho(s, p.participant_id)} 的会话建不起来：${message}`, { blocking: true, participant_id: p.participant_id, messageId: d.messageId });
  }

  /**
   * 0.9 (R239): the talker rules as a system prompt for a discussion participant of a provider the
   * capability table marks `systemPrompt`. 0.10: a task executor (R402), a dispatch's own verifier
   * session (R403) and the recorder (R404) get their requirements there.
   */
  private systemPromptFor(state: RoomState, p: ParticipantState): string | null {
    if (this.catalog.capabilities?.providers[p.provider]?.systemPrompt !== true) return null;
    if (state.participants.some(x => x.participant_id === p.participant_id)) return this.catalog.roles.talker?.trim() || null;
    if (p.participant_id === RECORDER_ID) return this.catalog.roles.recorder?.trim() || null;
    if (relayById(state, p.relayId)?.flow === 'task') {
      if (p.role === 'executor') return renderPrompt(this.catalog.roles['task-executor'] ?? '', {}).trim() || null;
      if (p.role === 'verifier') return renderPrompt(this.catalog.roles['task-verifier'] ?? '', {}).trim() || null;
    }
    return null;
  }

  /**
   * 0.9 (R239): does the session a package goes to have the rules as its system prompt? An existing
   * session says so in its participant_created; one not created yet (packages are built before the
   * first send creates it) will get them if its provider takes a system prompt.
   */
  private rulesInSession(state: RoomState, participantId: string): boolean {
    const p = participant(state, participantId);
    if (!p) return false;
    return p.agentId ? p.systemPromptVersion !== null : this.systemPromptFor(state, p) !== null;
  }

  /** 0.9 (R231/R239): the rules a rebuild must carry — none when the new session gets them as its system prompt. */
  private rebuildRules(state: RoomState, p: ParticipantState): string | null {
    return this.systemPromptFor(state, p) ? null : this.catalog.roles.talker ?? null;
  }

  /** §3.9: new session, a rebuild package from the batch snapshot, then the batch's package again under a new number. */
  private async rebuildRoomAsync(room: Room, p: ParticipantState, task: DispatchState, reason?: string): Promise<void> {
    const batch = batchById(room.state, task.batchId);
    const frozen = batch?.frozen ?? null;
    // §3.9: a relay step rebuilds from the room as it was when its package was generated.
    const snapshot: BatchSnapshot | null = frozen ? { cutoffSeq: frozen.cutoffSeq, summaryRevision: frozen.summary?.revision ?? null, pins: frozen.pins }
      : task.snapshot ? { cutoffSeq: task.snapshot.cutoffSeq, summaryRevision: task.snapshot.summaryRevision, pins: activePins(room.state).map(x => ({ pin_id: x.id, version: x.version })) } : null;
    if (!snapshot) return;
    const oldAgent = p.agentId;
    const pack = rebuildPackage(room.state, p.participant_id, snapshot, batch ? { hostSeq: batch.hostSeq } : null, { rules: this.rebuildRules(room.state, p), brief: this.briefOf(room.state, snapshot) });
    const newAgent = await this.createParticipant(room, p, `rebuild-${p.participant_id}-${task.seq}`, reason);
    room.append({ event: 'participant_rebuilt', participant_id: p.participant_id, agent_id: newAgent, old_agent_id: oldAgent, new_agent_id: newAgent, messages: pack.messages, omitted: pack.omitted, chars: pack.text.length, ...(reason ? { reason } : {}) });
    const s = room.state;
    const current = participant(s, p.participant_id)!;
    const seq = s.lastSeq + 1;
    room.append({
      event: 'dispatch_queued', participant_id: p.participant_id, agent_id: newAgent, messageId: messageIdFor(s.roomId, seq), kind: 'rebuild', delivery: 'default', round: null, counts_round: false,
      text: pack.text, cc_seqs: [], provider: current.provider, model: current.configExpected.model, mode: current.configExpected.mode, thinking: current.configExpected.thinking, template_version: s.templateVersion, prompt_version: s.promptVersion,
      stage_run_id: s.stageRunId, batch_id: batch?.id ?? null, context: pack.context, relay_id: task.relayId,
    });
    if (!batch) { this.relay.regenerate(room, room.state.dispatches[task.seq], null, true); return; }
    const outcome = sayPackage({ state: room.state, participantId: p.participant_id, batch: { hostSeq: batch.hostSeq, mode: batch.mode, quoteSeqs: batch.quoteSeqs, ordinal: askOrdinal(room.state, batch), skipSummary: true }, snapshot, task: this.catalog.roles.talker ?? '', systemPrompt: this.rulesInSession(room.state, p.participant_id), pendingRebuild: true });
    if (outcome.kind === 'package') {
      room.append({ event: 'dispatch_superseded', participant_id: p.participant_id, messageId: task.messageId, reason: '参与者重建上下文，按批次快照重新生成' });
      this.queueSay(room, participant(room.state, p.participant_id)!, batch.id, outcome, null);
    }
  }

  // ---------------- wait

  private async wait(room: Room, template: TemplateDef, p: ParticipantState, d: DispatchState): Promise<void> {
    const key = `wait:${d.messageId}`;
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    try {
      const agentId = participant(room.state, p.participant_id)!.agentId!;
      for (;;) {
        // R142: a closed room's leftover turn is confirmed by the recovery driver — this watcher
        // must not write result lines after room_closed.
        if (this.stopped || room.state.closed) return;
        const current = room.state.dispatches[d.seq];
        if (!isOpenPhase(current.phase) || current.phase === 'queued' || current.phase === 'unknown') return;
        // R144: the relay closed under this watcher — the recovery driver owns the dispatch now;
        // a result line here would race the recovery's verified fold.
        if (this.recoveryOwns(room.state, current)) return;
        let result;
        try { result = await this.adapter.waitForFinish(agentId, this.catalog.defaults.worker.waitSliceMs); }
        catch (error) { this.log(`wait ${d.messageId}: ${describe(error)}`); await sleep(3000); if (!this.adapter.connected()) return; continue; }
        // A stopped worker may receive its outstanding wait after a replacement has loaded the room.
        if (this.stopped || this.isReadOnly(room)) return;
        const now = room.state.dispatches[d.seq];
        if (!isOpenPhase(now.phase)) return;
        if (result.agentStatus === 'closed') return; // observeParticipants records the cancellation
        if (result.status === 'timeout') continue;
        if (result.status === 'permission') {
          const perm = result.permissions[0];
          if (perm && (now.phase !== 'waiting' || now.permission?.id !== perm.id)) {
            room.append({ event: 'permission_waiting', participant_id: p.participant_id, agent_id: agentId, permission_id: perm.id, name: perm.name, kind: perm.kind, title: perm.title });
          }
          await sleep(2000);
          continue;
        }
        // An interrupt under way takes the permission with it; the turn ends as canceled, not as a resolved permission.
        if (now.phase === 'waiting' && now.permission && !this.interrupting.has(d.messageId) && !now.interruptRequested) {
          room.append({ event: 'permission_resolved', participant_id: p.participant_id, agent_id: agentId, permission_id: now.permission.id });
        }
        await this.finishTurn(room, template, p, room.state.dispatches[d.seq], agentId, result);
        return;
      }
    } finally {
      this.inflight.delete(key);
    }
  }

  private async finishTurn(room: Room, template: TemplateDef, p: ParticipantState, d: DispatchState, agentId: string, result: Awaited<ReturnType<RoomAdapter['waitForFinish']>>): Promise<void> {
    if (this.stopped || this.isReadOnly(room)) return;
    // The stop call can end the turn before interrupt_requested is written; interrupt() kicks the worker once it is.
    // R141: once the close intent owns the dispatches the close driver folds them — this watcher
    // must not race a turn_completed or a turn_canceled line in with its own wording.
    if (this.interrupting.has(d.messageId) || room.state.closed || this.closeActive(room.state)) return;
    // R144: a dispatch the recovery owns must not be folded by a stale watcher result.
    if (this.recoveryOwns(room.state, room.state.dispatches[d.seq])) return;
    const c = clocks(d, new Date().toISOString());
    if (result.status === 'error') {
      if (!isOpenPhase(room.state.dispatches[d.seq].phase)) return;
      if (room.state.dispatches[d.seq].interruptRequested) {
        room.append({ event: 'turn_canceled', participant_id: p.participant_id, agent_id: agentId, messageId: d.messageId, reason: '已请求中断', run_ms: c.runMs, wait_ms: c.waitMs });
      } else {
        room.append({ event: 'turn_failed', participant_id: p.participant_id, agent_id: agentId, messageId: d.messageId, error: result.error ?? '回合失败', run_ms: c.runMs, wait_ms: c.waitMs });
      }
      this.afterTurn(room, template, room.state.dispatches[d.seq]);
      return;
    }
    let read;
    try { read = await this.adapter.readReply(agentId, d.messageId, this.previousRoomMessage(room.state, p.participant_id, d)); }
    catch (error) { this.log(`readReply ${d.messageId}: ${describe(error)}`); return; }
    if (this.stopped || this.isReadOnly(room)) return;
    if (!isOpenPhase(room.state.dispatches[d.seq].phase) || this.interrupting.has(d.messageId)) return;
    if (!read.found) {
      room.append({ event: 'turn_failed', participant_id: p.participant_id, agent_id: agentId, messageId: d.messageId, error: '这条派活没有出现在会话时间线里', run_ms: c.runMs, wait_ms: c.waitMs });
      this.afterTurn(room, template, room.state.dispatches[d.seq]);
      return;
    }
    // An interrupted turn is canceled even when it already said something: a partial reply is
    // not an answer, a sheet or a report.
    if (room.state.dispatches[d.seq].interruptRequested) {
      room.append({ event: 'turn_canceled', participant_id: p.participant_id, agent_id: agentId, messageId: d.messageId, reason: read.text ? '已请求中断（已有的部分回复不作为本轮结果）' : '已请求中断', run_ms: c.runMs, wait_ms: c.waitMs });
      this.afterTurn(room, template, room.state.dispatches[d.seq]);
      return;
    }
    // Reported usage = input + output as the provider reports them (cache hits are not counted:
    // a Claude turn re-reads a ~50k cached prompt, which would exhaust the budget without costing it).
    // A provider that reports nothing is estimated, never counted as zero.
    const u = result.usage;
    const tokens = u && (u.inputTokens !== undefined || u.outputTokens !== undefined) ? (u.inputTokens ?? 0) + (u.outputTokens ?? 0) : null;
    const usage = {
      ...(tokens !== null ? { tokens, source: 'reported' as const } : { tokens: estimateTokens(d.text, read.text), source: 'estimated' as const }),
      ...(typeof u?.contextWindowUsedTokens === 'number' ? { context_window_used_tokens: u.contextWindowUsedTokens } : { context_estimated: true }),
      ...(typeof u?.contextWindowMaxTokens === 'number' ? { context_window_max_tokens: u.contextWindowMaxTokens } : {}),
    };
    const fault = d.kind === 'compact' ? this.catalog.defaults.debug.recorderFault ?? null : null;
    const replyText = fault ? this.injectRecorderFault(read.text, fault) : read.text;
    const toolCount = fault === 'tools_used' ? Math.max(1, read.toolCount) : read.toolCount;
    const prevUsed = this.previousUsage(room.state, p.participant_id);
    room.append({
      event: 'turn_completed', participant_id: p.participant_id, agent_id: agentId, messageId: d.messageId, text: replyText,
      tools: { count: toolCount, files: read.files }, parse: this.parseFor(room, d, replyText), usage, run_ms: c.runMs, wait_ms: c.waitMs,
    });
    // §9.1: before the next package is built — a compaction re-opens it.
    this.noteCompactions(room, p.participant_id, agentId, read, prevUsed, typeof u?.contextWindowUsedTokens === 'number' ? u.contextWindowUsedTokens : null);
    this.afterTurn(room, template, room.state.dispatches[d.seq]);
  }

  /** §9.1: the previous room message of this participant's current session — where the compaction scan starts. */
  private previousRoomMessage(s: RoomState, participantId: string, d: DispatchState): string | null {
    const p = participant(s, participantId);
    if (!p) return null;
    const prev = p.dispatches.filter(seq => seq < d.seq && seq > p.generationSeq).map(seq => s.dispatches[seq])
      .filter(x => x && x.acceptedRecorded && x.phase !== 'superseded').at(-1);
    return prev?.messageId ?? null;
  }

  /** §9.1: the last reported usage of this session generation, for the usage-drop fallback. */
  private previousUsage(s: RoomState, participantId: string): number | null {
    const p = participant(s, participantId);
    return p?.lastReportedUsed && p.lastReportedUsed.seq > p.generationSeq ? p.lastReportedUsed.tokens : null;
  }

  /**
   * §9.1: the CLI compacted its own history. Main signal: completed `compaction` items the read
   * found (this turn and anything since the previous room message), one line per item, keyed by
   * agent id + timeline seq. Fallback, only when that range could not be read whole: reported
   * usage fell by 40% or more since the previous turn. Discussion participants, and (0.10 r1, W2) task
   * executors: a reused executor session that compacted gets its next package whole again.
   */
  private noteCompactions(room: Room, participantId: string, agentId: string, read: { compactions?: { seq: number; trigger: 'auto' | 'manual' | null; preTokens: number | null }[]; scanComplete?: boolean } | null, prevUsed: number | null, usedNow: number | null): void {
    const s = room.state;
    const p = s.participants.find(x => x.participant_id === participantId) ?? s.executors.find(x => x.participant_id === participantId && x.role !== 'verifier');
    if (!p) return;
    let wrote = false;
    for (const c of read?.compactions ?? []) {
      if (participant(room.state, participantId)!.compactions.some(x => x.agentId === agentId && x.timelineSeq === c.seq)) continue;
      room.append({ event: 'context_compacted', participant_id: participantId, agent_id: agentId, trigger: c.trigger, ...(c.preTokens !== null ? { pre_tokens: c.preTokens } : {}), timeline_seq: c.seq, source: 'timeline' });
      wrote = true;
    }
    if (!wrote && read?.scanComplete === false && prevUsed !== null && usedNow !== null && prevUsed > 0 && usedNow <= prevUsed * 0.6) {
      room.append({ event: 'context_compacted', participant_id: participantId, agent_id: agentId, trigger: null, source: 'usage_drop' });
    }
    if (wrote) this.log(`room ${room.id}: ${participantId} compacted its context (timeline)`);
  }

  /** Test switch R18: make one mechanical check fail on purpose. The record shows the altered text. */
  private injectRecorderFault(text: string, fault: string): string {
    if (fault === 'missing_block') return text.replace(/<<<摘要>>>/g, '').replace(/<<<摘要结束>>>/g, '');
    if (fault === 'missing_section') return text.replace(/^\s*#{1,6}\s*待办\s*$/m, '');
    if (fault === 'bad_citation') return text.replace('<<<摘要结束>>>', '（seq 999999）\n<<<摘要结束>>>');
    return text;
  }

  private parseFor(room: Room, d: DispatchState, text: string) {
    switch (d.kind) {
      case 'sheet': case 'resubmit': case 'execute': case 'verify': {
        const name = d.relayStep ? docBlock(relayById(room.state, d.relayId), d.relayStep) : null;
        const block = name ? extractBlock(text, name) : null;
        return { ok: Boolean(block), fields: { block: name, found: Boolean(block) } };
      }
      case 'compact': {
        const check = this.checkCompact(room, d, text, 0);
        return { ok: check.ok, fields: check.ok ? {} : { reason: check.reason, detail: check.detail } };
      }
      default: return { ok: true, fields: {} };
    }
  }

  private checkCompact(room: Room, d: DispatchState, text: string, toolCount: number) {
    const base = d.compact?.base_revision ? room.state.summaries.find(x => x.revision === d.compact!.base_revision) : null;
    return checkSummaryReply({ text, toolCount, inputSeqs: d.compact?.input_seqs ?? [], previousText: base?.text ?? null, summaryChars: contextSettings(room.state).summary_chars });
  }

  private afterTurn(room: Room, template: TemplateDef, d: DispatchState): void {
    void template;
    this.liveAt = 0;
    {
      if (d.relayId) this.relay.afterTurn(room, d);
      else if (d.kind === 'compact') this.afterCompact(room, d);
      else if (d.kind === 'say' && d.interruptRequested && ['canceled', 'failed', 'completed'].includes(d.phase)) {
        const p = participant(room.state, d.participantId)!;
        if (!room.state.stops.some(x => x.reason === 'interrupted' && x.detail.messageId === d.messageId)) {
          this.stopRoom(room, 'interrupted', `已中断 ${p.label}。它的后台命令可能仍在运行（Codex、Grok 已知不会随中断退出），确认已结束后点「已确认」，才能再问它。`, { blocking: false, participant_id: p.participant_id, messageId: d.messageId });
        }
      } else if (d.kind === 'say' && d.phase === 'failed') {
        const p = participant(room.state, d.participantId)!;
        this.stopRoom(room, 'turn_failed', `${p.label} 的回合失败：${d.error ?? ''}。这个问题没有得到回答，可以重新提问。`, { blocking: false, participant_id: p.participant_id, messageId: d.messageId });
      }
      this.advanceRoom(room);
      this.checkTokens(room);
      // 0.8 (R203/S7b): a turn that went out under the old config — the session was closed or
      // archived when it was asked — is aligned now that Paseo retrieved it.
      const tp = participant(room.state, d.participantId);
      if (tp && !tp.relayId && tp.agentId && !tp.archived && !configEquals(tp.configExpected, tp.configApplied)) {
        void this.alignPending(room, tp.participant_id);
      }
      // R141: a close waiting on this dispatch is nudged to re-check.
      this.ensureClose(room);
    }
  }

  /** §3.10: a finished recorder turn becomes a summary revision or a recorded failure. */
  private afterCompact(room: Room, d: DispatchState): void {
    const info = d.compact;
    if (!info || room.state.summaryFailures.some(f => f.seq > d.seq && f.inputSha256 === info.input_sha256 && f.toSeq === info.to_seq) || room.state.summaries.some(x => x.seq > d.seq && x.inputSha256 === info.input_sha256)) return;
    const fail = (reason: string, detail: string | null) => {
      const failure = room.append({ event: 'summary_failed', reason, from_seq: info.from_seq, to_seq: info.to_seq, input_sha256: info.input_sha256, batch_id: info.batch_id, purpose: info.purpose, detail });
      this.summaryStop(room, failure.seq, reason, null, info.batch_id, info.purpose, null, info.participant_id ?? null);
    };
    if (d.phase !== 'completed') {
      const timedOut = room.events.some(e => e.event === 'interrupt_requested' && e.messageId === d.messageId && e.reason === '单轮超时');
      fail(timedOut ? 'timeout' : d.phase === 'failed' ? 'turn_failed' : 'canceled', d.error);
      return;
    }
    const reply = replyFor(room.state, d);
    if (!reply) return;
    const current = currentSummary(room.state);
    if ((current?.revision ?? null) !== info.base_revision) {
      // The summary changed while the recorder was writing (a host correction): its text is based on
      // an older version, so it is not stored. The next attempt has a different input and runs again.
      const failure = room.append({ event: 'summary_failed', reason: 'base_changed', from_seq: info.from_seq, to_seq: info.to_seq, input_sha256: info.input_sha256, batch_id: info.batch_id, purpose: info.purpose, detail: `写作期间摘要从第 ${info.base_revision ?? 0} 版变成了第 ${current?.revision ?? 0} 版` });
      if (info.purpose === 'context_swap') this.summaryStop(room, failure.seq, 'base_changed', null, info.batch_id, info.purpose, null, info.participant_id ?? null);
      else if (info.purpose !== 'batch') { const boundary = latestBoundary(room.state); if (boundary !== null) this.queueCompact(room, boundary, info.purpose, info.batch_id, null, false); }
      return;
    }
    const check = this.checkCompact(room, d, reply.text, reply.toolCount);
    if (!check.ok) { fail(check.reason, check.detail); return; }
    if (!batchBoundaries(room.state).includes(info.to_seq)) { fail('bad_boundary', `seq ${info.to_seq} 已经不是批次边界`); return; }
    room.append({
      event: 'summary_revision', summary_id: SUMMARY_ID, revision: (current?.revision ?? 0) + 1, through_seq: info.to_seq, text: check.summary, author: 'recorder', reason: 'extend', note: '',
      input_seqs: info.input_seqs, input_sha256: info.input_sha256, doubt: check.doubt,
    });
  }

  async interrupt(room: Room, d: DispatchState, reason: 'host' | 'guard_timeout', requestId: string | null): Promise<void> {
    const key = `interrupt:${d.messageId}`;
    if (this.inflight.has(key) || room.state.dispatches[d.seq].interruptRequested) return;
    this.inflight.add(key);
    this.interrupting.add(d.messageId);
    let relay: RelayState | null = null;
    try {
      const p = participant(room.state, d.participantId)!;
      relay = relayById(room.state, d.relayId);
      if (relay?.flow === 'task') {
        // 0.7.1 (F1): the intent is durable before any side effect, so an async create/send or a
        // crash cannot lose it. The settle worker (finally below) stops and confirms the turn —
        // the relay closes and the lock frees only after that.
        room.append({ event: 'interrupt_requested', participant_id: p.participant_id, agent_id: p.agentId, messageId: d.messageId, reason: reason === 'host' ? '主持人中断' : '单轮超时', error: null, request_id: requestId });
        return;
      }
      let error: string | null = null;
      if (p.agentId && d.phase !== 'queued') {
        try { await this.adapter.cancel(p.agentId); } catch (e) { error = describe(e); }
      }
      room.append({ event: 'interrupt_requested', participant_id: p.participant_id, agent_id: p.agentId, messageId: d.messageId, reason: reason === 'host' ? '主持人中断' : '单轮超时', error, request_id: requestId });
      if (d.participantId === RECORDER_ID) room.append({ event: 'interrupt_confirmed', participant_id: RECORDER_ID, request_id: requestId });
      if (d.phase === 'queued') {
        room.append({ event: 'turn_canceled', participant_id: p.participant_id, agent_id: p.agentId, messageId: d.messageId, reason: '发送前中断', run_ms: 0, wait_ms: 0 });
        this.afterTurn(room, this.templateFor(room), room.state.dispatches[d.seq]);
      }
    } finally {
      this.interrupting.delete(d.messageId);
      this.inflight.delete(key);
      if (relay?.flow === 'task' && !relay.closed) this.ensureSettle(room, relay);
      // R141: a close waiting on this interrupt in flight is nudged to re-check.
      this.ensureClose(room);
      this.kick();
    }
  }

  // ---------------- 0.7.1 settle (F1/F2)

  /**
   * Drive the settle of a task relay: every marked turn is stopped and confirmed ended before the
   * relay closes and the project lock frees. Re-entered from the worker tick, from send/interrupt
   * tails and from a host re-click — the in-flight key is room-scoped (R143): relays of two rooms
   * can share an id and must never block each other. While the room's own close intent is being
   * carried out the close driver owns the dispatches and the settle stands down.
   */
  private ensureSettle(room: Room, relay: RelayState): void {
    if (relay.flow !== 'task' || relay.closed || room.state.closed || this.closeActive(room.state)) return;
    if (!relaySettlePending(room.state, relay)) return;
    const key = `settle:${room.id}:${relay.id}`;
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    void this.settleRelay(room, relay.id).finally(() => { this.inflight.delete(key); });
  }

  private async settleRelay(room: Room, relayId: string): Promise<void> {
    for (;;) {
      if (this.stopped || this.closeActive(room.state) || room.state.closed) return;
      const relay = relayById(room.state, relayId);
      if (!relay || relay.closed) return;
      // The pass settles every open dispatch of the relay, marked or not — a sibling queued turn
      // (e.g. a rebuild package) goes down with the same settle, never alone.
      const work = relay.dispatches.map(seq => room.state.dispatches[seq]).filter((d): d is DispatchState => Boolean(d) && isOpenPhase(d.phase));
      if (!work.length) {
        if (relaySettlePending(room.state, relay)) this.closeSettled(room, relay);
        return;
      }
      if (!await this.settlePass(room, work)) return; // an in-flight send or an unconfirmed stop — a later nudge resumes it
    }
  }

  /** One settle pass: stop every open turn, then confirm it ended. False = nothing moved. */
  private async settlePass(room: Room, work: DispatchState[]): Promise<boolean> {
    let progress = false;
    for (const d of work) {
      if (this.stopped || this.closeActive(room.state) || room.state.closed) return progress;
      const cur = room.state.dispatches[d.seq];
      if (!isOpenPhase(cur.phase)) { progress = true; continue; }
      if (this.inflight.has(`send:${cur.messageId}`) || this.inflight.has(`interrupt:${cur.messageId}`)) continue;
      const agentId = this.dispatchAgent(room.state, cur);
      if (!settleMarked(room.state, cur)) {
        // A queued sibling goes down with the settle; a sent one the host let through is left alone.
        if (cur.phase === 'queued') {
          room.append({ event: 'turn_canceled', participant_id: cur.participantId, agent_id: agentId, messageId: cur.messageId, reason: '发送前收尾', run_ms: 0, wait_ms: 0 });
          progress = true;
        }
        continue;
      }
      if (cur.phase === 'queued' && !agentId) {
        // Marked but never sent and no session exists — nothing can be running; fold it in place.
        room.append({ event: 'turn_canceled', participant_id: cur.participantId, agent_id: null, messageId: cur.messageId, reason: cur.interruptRequested ? '发送前中断' : '发送前收尾', run_ms: 0, wait_ms: 0 });
        progress = true;
        continue;
      }
      const res = await this.stopConfirm(room, cur, agentId, '派活');
      if (this.stopped || this.isReadOnly(room)) return progress;
      if (res === 'unconfirmed') continue;
      const now = room.state.dispatches[d.seq];
      if (isOpenPhase(now.phase)) {
        const c = clocks(now, new Date().toISOString());
        const why = cur.phase === 'queued' ? (cur.interruptRequested ? '发送前中断' : '发送前收尾') : now.interruptRequested ? '已请求中断' : '派活收尾';
        room.append({ event: 'turn_canceled', participant_id: now.participantId, agent_id: agentId, messageId: now.messageId, reason: why, run_ms: c.runMs, wait_ms: c.waitMs });
      }
      progress = true;
    }
    return progress;
  }

  /** The session a dispatch's turn could still be running on — the participant's current one, else the last it ever had (a removed participant keeps its history). */
  private dispatchAgent(s: RoomState, d: DispatchState): string | null {
    const p = participant(s, d.participantId);
    return p?.agentId ?? p?.agentIds.at(-1) ?? null;
  }

  /** True when the session has no live turn for this dispatch — confirmed by the daemon, not guessed. */
  private async turnEnded(agentId: string | null): Promise<boolean> {
    if (!agentId) return true;
    try {
      const r = await this.adapter.waitForFinish(agentId, this.catalog.defaults.worker.waitSliceMs);
      if (r.agentStatus === 'closed') return true;
      return r.status === 'idle' || r.status === 'error';
    } catch { return false; }
  }

  /**
   * A stop cannot be confirmed: the lock stays held either way. A room close keeps it a notice;
   * the upgrade recovery makes it blocking — the record is unsafe until the turn is verified.
   */
  private unconfirmed(room: Room, d: DispatchState, detail: string, scope: '派活' | '房间' | '恢复' = '派活', rec: { recovery?: '0.7.1-r1' } = {}): void {
    const blocking = scope === '恢复';
    // Dedup per (messageId, blocking): an existing non-blocking notice does not satisfy the
    // recovery — the unsafe record must visibly block new work on the project until verified.
    if (openStops(room.state).some(x => x.reason === 'stop_unconfirmed' && x.detail.messageId === d.messageId && (x.detail.blocking === true) === blocking)) return;
    const who = participant(room.state, d.participantId)?.label ?? d.participantId;
    const message = scope === '恢复'
      ? `升级收尾核对：发给 ${who} 的回合${detail}。这条记录是旧版本在回合未确认停止时写下的，系统会继续停止并核对；确认前不放行项目。`
      : `${scope === '房间' ? '房间收尾' : '派活收尾'}待确认：发给 ${who} 的回合${detail}。系统会继续停止并核对；确认前不结束、不释放项目占用。`;
    this.stopRoom(room, 'stop_unconfirmed', message, { blocking, ...rec, relay_id: d.relayId, participant_id: d.participantId, messageId: d.messageId }, null, rec);
  }

  /** Every open dispatch ended: fold the recorded cause into one close — intent first, then the failure. */
  private closeSettled(room: Room, relay: RelayState): void {
    const ds = relay.dispatches.map(seq => room.state.dispatches[seq]).filter((d): d is DispatchState => Boolean(d));
    const intent = ds.find(d => d.interruptRequested);
    if (intent) {
      const timedOut = room.events.some(e => e.event === 'interrupt_requested' && e.messageId === intent.messageId && e.reason === '单轮超时');
      const who = participant(room.state, intent.participantId)?.label ?? intent.participantId;
      this.relay.closeAfterSettle(room, relay.id, { outcome: 'interrupted', reason: timedOut ? `${who} 超过单轮时限` : '主持人中断', requestId: null });
      return;
    }
    const ids = new Set(ds.map(d => d.messageId));
    const stop = openStops(room.state).find(x => x.detail.blocking !== false && (x.detail.relay_id === relay.id || (typeof x.detail.messageId === 'string' && ids.has(x.detail.messageId))));
    this.relay.closeAfterSettle(room, relay.id, { outcome: 'failed', reason: stop?.message ?? '派活收尾', requestId: null });
  }

  /**
   * 0.7.1-r1 (R144): whether a leftover dispatch belongs to the recovery driver. On a closed room
   * every open dispatch is a leftover (the close confirmed-or-wrote every turn first); on an open
   * room only dispatches of an already-closed task relay are — live turns belong to the worker.
   */
  private recoveryOwns(s: RoomState, d: DispatchState): boolean {
    if (!isOpenPhase(d.phase)) return false;
    if (s.closed) return true;
    return Boolean(d.relayId && relayById(s, d.relayId)?.closed);
  }

  /** The record carries recovery work: leftover dispatches, an orphan relay on a closed room, a stale stop a closed relay left standing, or an archive the close/removal never recorded (0.8/R206). */
  private needsRecovery(s: RoomState): boolean {
    if (!s.protocol) return false;
    if (Object.values(s.dispatches).some(d => this.recoveryOwns(s, d))) return true;
    if (s.closed && s.relays.some(r => r.flow === 'task' && !r.closed)) return true;
    if (this.archiveDebt(s)) return true;
    const closedRelays = s.relays.filter(r => r.flow === 'task' && r.closed);
    if (!closedRelays.length) return false;
    const closedIds = new Set(closedRelays.map(r => r.id));
    const closedMsg = new Set(closedRelays.flatMap(r => r.dispatches.map(seq => s.dispatches[seq]?.messageId).filter((x): x is string => Boolean(x))));
    return openStops(s).some(x => (typeof x.detail.relay_id === 'string' && closedIds.has(x.detail.relay_id)) || (typeof x.detail.messageId === 'string' && closedMsg.has(x.detail.messageId)));
  }

  /**
   * 0.7.1-r1 (R142/R144): the recovery driver. A closed room can still owe work — an earlier
   * version wrote room_closed while a turn's stop was unconfirmed (open dispatches, an open task
   * relay, a held lock); an open room can carry a closed relay's leftover the same way. The tick
   * drives the recovery: the real session is checked before anything folds, every line carries
   * the recovery tag, and only then does the relay close, the lock free and the stale stop clear.
   * A room whose close driver runs is left to it — the close owns every open dispatch already.
   */
  private ensureRecover(room: Room): void {
    if (!this.needsRecovery(room.state) || this.closeActive(room.state)) return;
    const key = `recover:${room.id}`;
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    void this.recoverLoop(room).finally(() => { this.inflight.delete(key); });
  }

  private async recoverLoop(room: Room): Promise<void> {
    const rec = { recovery: '0.7.1-r1' as const };
    const owners = new Set<string>(); // participants whose leftover the recovery folded
    for (;;) {
      if (this.stopped) return;
      if (this.closeActive(room.state)) return; // the close driver took over — it owns every open dispatch now
      const open = Object.values(room.state.dispatches).filter(d => this.recoveryOwns(room.state, d));
      let progress = false;
      for (const d of open) {
        if (this.stopped || this.closeActive(room.state)) return;
        const cur = room.state.dispatches[d.seq];
        if (!this.recoveryOwns(room.state, cur)) { progress = true; continue; }
        const agentId = this.dispatchAgent(room.state, cur);
        if (cur.phase === 'queued' && !agentId) {
          room.append({ event: 'turn_canceled', participant_id: cur.participantId, agent_id: null, messageId: cur.messageId, reason: '升级恢复：排队未发，会话不存在', run_ms: 0, wait_ms: 0, ...rec });
          owners.add(cur.participantId);
          progress = true;
          continue;
        }
        if ((await this.stopConfirm(room, cur, agentId, '恢复', rec)) === 'unconfirmed') continue;
        const now = room.state.dispatches[d.seq];
        if (isOpenPhase(now.phase)) {
          const c = clocks(now, new Date().toISOString());
          room.append({ event: 'turn_canceled', participant_id: now.participantId, agent_id: agentId, messageId: now.messageId, reason: '升级恢复：已核对回合停止', run_ms: c.runMs, wait_ms: c.waitMs, ...rec });
          owners.add(now.participantId);
        }
        progress = true;
      }
      if (!Object.values(room.state.dispatches).some(d => this.recoveryOwns(room.state, d))) {
        // Every leftover turn is confirmed ended: pending interrupt acks end here, then (on a
        // closed room) the orphan relay's own close — node, lock, relay_closed — and the stale
        // stops, all tagged as recovery. On an open room only this recovery's participants and
        // the closed relay's own stops are touched; live work stays with the worker.
        for (const p of sessions(room.state)) {
          if (p.interruptPending && (room.state.closed !== null || owners.has(p.participant_id))) room.append({ event: 'interrupt_confirmed', participant_id: p.participant_id, ...rec });
        }
        if (room.state.closed) {
          const orphan = room.state.relays.find(r => r.flow === 'task' && !r.closed);
          if (orphan) this.relay.recoverOrphanRelay(room, relayById(room.state, orphan.id)!);
        }
        // A 0.7.0 close could record the release yet leave the lock file behind — clear it now
        // that every relay of this room is closed (a live claimant gets the file handed to it).
        this.releaseOrphanLockFile(room);
        // Stale stops of an already-closed task relay (R144: outcome_unknown et al.) are answered
        // by the recovery — same relay/messageId matching the relay close uses.
        const closedRelays = room.state.relays.filter(r => r.flow === 'task' && r.closed);
        const closedIds = new Set(closedRelays.flatMap(r => r.dispatches.map(seq => room.state.dispatches[seq]?.messageId).filter((x): x is string => Boolean(x))));
        const closedRelayIds = new Set(closedRelays.map(r => r.id));
        for (const stop of openStops(room.state)) {
          const own = stop.detail.recovery === '0.7.1-r1' || (typeof stop.detail.relay_id === 'string' && closedRelayIds.has(stop.detail.relay_id)) || (typeof stop.detail.messageId === 'string' && closedIds.has(stop.detail.messageId));
          if (own) room.append({ event: 'stop_cleared', reason: stop.reason, action: 'recovery_done', stop_seq: stop.seq, ...rec });
        }
        // 0.8 (R206): a close/removal that recorded its intent but died before archiving lands
        // its sessions_archived here — after every turn is confirmed ended, same as the close.
        const debt = this.archiveDebt(room.state);
        if (debt) await this.archiveDebtRun(room, debt, rec);
        return;
      }
      // Unconfirmed stops keep the record unsafe — poll again until every turn is verified.
      if (!progress) await sleep(300);
    }
  }

  /**
   * 0.7.1-r1 (R144): a 0.7.0/5bcde23 record can carry a closed task relay whose dispatch stayed
   * open (on an open or an already-closed room). Only a dispatch that provably never reached a
   * session — queued and no session exists at all — is folded here; everything else is left for
   * the recovery pass, which checks the real session first: a record line never turns "still
   * running" into "canceled".
   */
  private repairClosedTaskRelays(room: Room): void {
    if (!room.state.protocol) return;
    const rec = { recovery: '0.7.1-r1' as const };
    for (const d of Object.values(room.state.dispatches)) {
      if (!this.recoveryOwns(room.state, d) || d.phase !== 'queued') continue;
      const p = participant(room.state, d.participantId);
      if (p && (p.agentId || p.agentIds.length)) continue;
      room.append({ event: 'turn_canceled', participant_id: d.participantId, agent_id: null, messageId: d.messageId, reason: '0.7.1-r1 收尾补齐：排队未发且会话不存在', run_ms: 0, wait_ms: 0, ...rec });
    }
    // Same leftover as the recovery pass: a release recorded but a lock file left on disk.
    this.releaseOrphanLockFile(room);
  }

  private checkTokens(room: Room): void {
    const s = room.state;
    if (s.closed) return;
    const total = sessions(s).reduce((a, p) => a + p.tokens + p.tokensEstimated, 0);
    if (tokensExceeded(s) && !openStops(s).some(x => x.reason === 'token_limit')) {
      this.stopRoom(room, 'token_limit', `累计 token 约 ${total}，到了上限 ${s.settings.guards.token_budget}${sessions(s).some(p => p.usageUnknownTurns) ? '（含估算）' : ''}。进行中的回答照常完成；要继续提问，先提高预算。`, { blocking: true });
    }
  }

  // ---------------- project lock (§4.1)

  /**
   * Copy 结论.md into the project (R51). Failures are recorded and do not block close.
   * Skipped when the record directory is already inside the project, or there is no conclusion yet.
   */
  private exportConclusion(room: Room, requestId: string | null): void {
    const s = room.state;
    const req = { request_id: requestId };
    if (!s.artifacts.some(a => a.kind === 'conclusion')) return;
    if (pathInside(s.projectDir, s.recordDir)) return;
    const template = this.catalog.defaults.conclusionExportDirTemplate;
    const intended = path.resolve(conclusionExportDirFor(template, s.projectDir, s.shortName, new Date(s.createdAt), this.catalog.defaults.timezone));
    const destOf = (dir: string) => path.join(dir, '结论.md');
    const fail = (dir: string, error: string) => {
      room.append({ event: 'conclusion_export_failed', path: destOf(dir), error, ...req });
    };
    if (this.catalog.defaults.debug.conclusionExportFault === 'unwritable') {
      fail(intended, '测试开关：导出按失败处理');
      return;
    }
    if (!fs.existsSync(s.projectDir)) {
      fail(intended, `项目目录不存在：${s.projectDir}`);
      return;
    }
    try {
      const body = fs.readFileSync(path.join(room.recordDir, '结论.md'), 'utf8');
      const text = `讨论过程记录：${path.resolve(s.recordDir)}\n${body}`;
      const previous = [...room.events].reverse().find((e): e is Extract<RoomEvent, { event: 'conclusion_exported' }> => e.event === 'conclusion_exported');
      const canReplace = Boolean(previous && pathInside(s.projectDir, previous.path) && path.basename(previous.path) === '结论.md'
        && fs.existsSync(previous.path) && fs.statSync(previous.path).isFile() && sha256(fs.readFileSync(previous.path)) === previous.sha256);
      const dir = canReplace ? path.dirname(previous!.path) : uniqueDir(intended, d => fs.existsSync(d));
      fs.mkdirSync(dir, { recursive: true });
      const dest = canReplace ? previous!.path : destOf(dir);
      writeAtomic(dest, text);
      room.append({ event: 'conclusion_exported', path: dest, sha256: sha256(text), replaced: canReplace, ...req });
    } catch (error) {
      fail(intended, describe(error));
    }
  }

  /** Record directories of every room on this project, plus the conclusion-export root, so a project diff never lists room records or exported 结论.md. */
  private recordDirsOn(projectDir: string): string[] {
    const key = projectKey(projectDir);
    const rooms = [...this.store.rooms.values()].filter(r => projectKey(r.state.projectDir) === key).map(r => r.recordDir);
    const root = templateRootAfterProject(this.catalog.defaults.conclusionExportDirTemplate);
    const extra = root ? [path.join(projectDir, root)] : [];
    return [...rooms, ...extra];
  }

  /**
   * 0.7.1-r2 (R147), narrowed in r3 (R153): an *executor* turn that may still be running without
   * a confirmed end — either the recovery driver owns it (closed room or closed relay) or it is
   * in flight on a live relay. Ordinary discussion, recorder, sheet and verify turns never make
   * a project claim for other rooms (R153: the lock constrains task execution, not talk).
   * A queued-and-never-sent dispatch of a live relay carries no running turn, so it cannot hold
   * the project; a queued leftover of a closed relay/room is still unconfirmed, so it counts.
   * `except` excludes the very dispatch whose send is being decided — self-exclusion is by
   * messageId, not roomId, so an older risky relay of the same room still counts.
   */
  private dispatchAtRisk(s: RoomState, d: DispatchState, except?: DispatchState): boolean {
    if (except !== undefined && d.messageId === except.messageId) return false;
    if (!isOpenPhase(d.phase)) return false;
    if (d.relayStep !== 'execute') return false;
    if (this.recoveryOwns(s, d)) return true;
    return d.phase !== 'queued';
  }

  /**
   * Whether a loaded room still claims this project on the record: an open relay records the lock
   * held, or an executor turn remains unconfirmed-ended. This one fact feeds the lock file holder
   * check, the lock successor, the orphan-file cleanup, and the pre-acquire wait — a 0.7.0 close
   * that wrote relay_closed/lock_released early keeps the project owned until its turn is verified.
   */
  private roomClaimsProject(s: RoomState): boolean {
    if (!s.protocol) return false;
    if (s.relays.some(r => !r.closed && r.lock.state === 'held')) return true;
    return Object.values(s.dispatches).some(d => this.dispatchAtRisk(s, d));
  }

  /**
   * A lock counts while its room is loaded and still claims the project on the record — R142/R147:
   * even a closed room counts. A correct close releases the lock before relay_closed, so a held
   * lock or an unconfirmed turn on a closed record is exactly the unsafe close this version
   * repairs; treating it as free would hand the project to another room under a live executor.
   */
  private lockHolderLive(roomId: string): boolean {
    const holder = this.store.get(roomId);
    if (!holder || !holder.state.protocol) return false;
    return this.roomClaimsProject(holder.state);
  }

  /**
   * 0.7.1-r2 (R147): a loaded room whose record still claims this project — the wait reason shown
   * to rooms blocked before they can even take the lock file.
   */
  private projectAtRisk(key: string): { id: string; shortName: string } | null {
    for (const room of this.store.rooms.values()) {
      if (!room.state.protocol) continue;
      if (projectKey(room.state.projectDir) !== key) continue;
      if (this.roomClaimsProject(room.state)) {
        return { id: room.id, shortName: room.state.shortName };
      }
    }
    return null;
  }

  /**
   * 0.7.1-r3 (R152): the send-boundary view of the same fact — another room's (or an older relay
   * of this room's) unconfirmed executor turn. Unlike `projectAtRisk`, the sending room's own
   * held lock is not a risk to itself and the dispatch being sent never counts — the check is
   * per dispatch, so an older risky relay of the same room still blocks a new send.
   */
  private projectRiskForSend(s: RoomState, d: DispatchState): { id: string; shortName: string } | null {
    const key = projectKey(s.projectDir);
    for (const room of this.store.rooms.values()) {
      if (!room.state.protocol) continue;
      if (projectKey(room.state.projectDir) !== key) continue;
      if (Object.values(room.state.dispatches).some(dd => this.dispatchAtRisk(room.state, dd, d))) {
        return { id: room.id, shortName: room.state.shortName };
      }
    }
    return null;
  }

  /**
   * 0.7.1-r3 (R152): hold an execute dispatch at its send boundary while another unconfirmed
   * executor turn exists on this project. The dispatch stays `queued` — every tick (and every
   * restart reload) re-evaluates, so it resumes exactly once when the risk clears. The wait is
   * recorded accurately: a `lock_waiting` line when this relay does not already record the lock
   * held (a held record must never fold to "waiting"), plus a non-blocking `lock_wait` notice
   * naming the room whose turn is unconfirmed. The notice is cleared when the send goes ahead.
   */
  private holdForProjectRisk(room: Room, d: DispatchState): boolean {
    const s = room.state;
    if (this.closeActive(s)) return false; // the close driver owns the dispatch — existing cancel/fold semantics apply
    if (relayById(s, d.relayId)?.closed) return true; // closed while the session work ran — line 1240's gate passed earlier
    const risk = this.projectRiskForSend(s, d);
    const waitStops = openStops(s).filter(x => x.reason === 'lock_wait' && x.detail.messageId === d.messageId);
    if (!risk) {
      for (const stop of waitStops) room.append({ event: 'stop_cleared', reason: stop.reason, action: 'risk_cleared', stop_seq: stop.seq });
      return false;
    }
    const relay = relayById(s, d.relayId);
    if (relay && relay.lock.state !== 'held' && !(relay.lock.state === 'waiting' && relay.lock.holderRoomId === risk.id)) {
      room.append({ event: 'lock_waiting', project_key: projectKey(s.projectDir), holder_room_id: risk.id, holder_name: risk.shortName, relay_id: relay.id });
    }
    const stale = waitStops.filter(x => x.detail.holder_room_id !== risk.id);
    for (const stop of stale) room.append({ event: 'stop_cleared', reason: stop.reason, action: 'risk_changed', stop_seq: stop.seq });
    if (waitStops.length === stale.length) {
      this.stopRoom(room, 'lock_wait', `项目被房间「${risk.shortName}」未确认结束的回合占用：确认它结束后才会发出这次执行。`, { blocking: false, holder_room_id: risk.id, holder_name: risk.shortName, messageId: d.messageId, relay_id: d.relayId });
    }
    return true;
  }

  /**
   * 0.7.1-r1 (R144): another loaded room whose record still claims this project — an open task
   * relay recording the lock held, or a turn still unconfirmed-ended. Several unsafe records can
   * point at one project — the releasing room hands the lock file to the remaining claimant
   * rather than freeing the project under an unconfirmed turn.
   */
  private lockSuccessor(key: string, exceptRoomId: string): { id: string; shortName: string; projectDir: string } | null {
    for (const room of this.store.rooms.values()) {
      if (room.id === exceptRoomId || !room.state.protocol) continue;
      if (projectKey(room.state.projectDir) !== key) continue;
      if (this.roomClaimsProject(room.state)) {
        return { id: room.id, shortName: room.state.shortName, projectDir: room.state.projectDir };
      }
    }
    return null;
  }

  /**
   * 0.7.1-r1 (R144): a 0.7.0 close could record lock_released yet leave the lock file on disk —
   * a file this room's record no longer claims must not keep blocking the project. It is removed
   * only once every relay of this room is closed: an open relay may be mid-acquire, its claim not
   * yet durable, and removing the file then would be forging a release.
   */
  private releaseOrphanLockFile(room: Room): void {
    const s = room.state;
    if (!s.protocol || s.relays.some(r => !r.closed)) return;
    const key = projectKey(s.projectDir);
    if (readLock(key)?.room_id !== room.id) return;
    const successor = this.lockSuccessor(key, room.id);
    if (successor) handoffLock(key, successor); else releaseLock(key, room.id);
  }

  // ------------------------------------------------------------------ hooks

  onTurnStarted(agentId: string, turnId: string | null): void {
    for (const room of this.store.rooms.values()) {
      if (room.state.closed || this.isReadOnly(room)) continue;
      const p = sessions(room.state).find(x => x.agentId === agentId && !x.removed);
      if (!p) continue;
      const d = currentDispatch(room.state, p.participant_id);
      if (d && isOpenPhase(d.phase)) {
        if (d.phase === 'queued' && this.inflight.has(`send:${d.messageId}`)) return;
        // 0.10 r1 (W2): an executor whose package has not gone out yet cannot be running it — this is a
        // turn of its own (Codex compacting). The package stays queued (it is rebuilt whole if the turn
        // compacted); a compaction in the turn is noted when it ends.
        if (d.phase === 'queued' && p.relayId && p.role !== 'verifier') {
          this.pendingCompactScan.set(`${room.id}:${agentId}:${turnId ?? ''}`, { roomId: room.id, participantId: p.participant_id, agentId, turnId });
          return;
        }
        if (d.phase === 'accepted' || d.phase === 'waiting' || d.phase === 'queued') {
          room.append({ event: 'turn_started', participant_id: p.participant_id, agent_id: agentId, messageId: d.messageId, turnId });
        }
        return;
      }
      // A turn nobody in the room dispatched: the host in the native session — or the CLI itself
      // (Paseo numbers those autonomous-…, §9.2). Only this participant is busy; the room carries on.
      const claim = room.append({ event: 'handover_claimed', participant_id: p.participant_id, agent_id: agentId, turnId, messageId: null });
      if (room.state.participants.some(x => x.participant_id === p.participant_id)) {
        // R238: a discussion participant's turn is read back when it ends (memory only, this worker run).
        this.stopRoom(room, 'handover', `${p.label} 的原生会话里有一个不是讨论室发起的回合在运行，结束前不能向它提问；如果是你在那里说的话，结束后会收进讨论室。`, { blocking: false, participant_id: p.participant_id, turn_id: turnId, claim_seq: claim.seq });
        this.pendingNative.set(`${room.id}:${claim.seq}`, { roomId: room.id, participantId: p.participant_id, agentId, turnId, claimSeq: claim.seq, stopSeq: room.state.lastSeq, tainted: null });
      } else {
        this.stopRoom(room, 'handover', `检测到你在原生会话里直接操作了 ${p.label}。它的回合结束前不能向它提问；这段操作不会记进讨论室。`, { blocking: false, participant_id: p.participant_id });
        // 0.10 r1 (W2): a task executor's own turn (Codex compacts out of band) — a compaction in it is noted when it ends.
        if (p.relayId && p.role !== 'verifier') this.pendingCompactScan.set(`${room.id}:${agentId}:${turnId ?? ''}`, { roomId: room.id, participantId: p.participant_id, agentId, turnId });
      }
    }
  }

  /**
   * R238 / §8.2.6: a turn ended. The status is refreshed at once (not on the next poll); a turn this
   * worker claimed as native is read back by its turn id — only on a session still open.
   */
  async onTurnEnded(agentId: string, turnId: string | null): Promise<void> {
    this.liveAt = 0;
    const scans = [...this.pendingCompactScan.entries()].filter(([, x]) => x.agentId === agentId && x.turnId === turnId);
    for (const [key, x] of scans) {
      this.pendingCompactScan.delete(key);
      const room = this.store.rooms.get(x.roomId);
      if (room) {
        try { await this.scanOwnTurn(room, x); } catch (error) { this.log(`room ${room.id}: reading ${x.participantId}'s own turn ${x.turnId} failed: ${describe(error)}`); }
      }
    }
    const mine = [...this.pendingNative.values()].filter(x => x.agentId === agentId && x.turnId === turnId);
    if (mine.length) {
      await this.refreshLive();
      for (const x of mine) {
        this.pendingNative.delete(`${x.roomId}:${x.claimSeq}`);
        const room = this.store.rooms.get(x.roomId);
        if (room) {
          try { await this.collectNative(room, x); } catch (error) { this.log(`room ${room.id}: collecting native turn ${x.turnId} failed: ${describe(error)}`); }
        }
      }
    }
    this.kick();
  }

  /**
   * 0.10 r1 (W2): a task executor's own turn ended — only its compaction matters (the next package
   * opens the session again). Read by turn id, only while the session is open and not archived.
   */
  private async scanOwnTurn(room: Room, x: { participantId: string; agentId: string; turnId: string | null }): Promise<void> {
    if (room.state.closed || !x.turnId) return;
    await this.refreshLive();
    const brief = this.live.get(x.agentId);
    if (!this.liveOk || !brief || brief.status === 'closed' || brief.archivedAt) return;
    const read = await this.adapter.readTurn(x.agentId, x.turnId);
    if (read.found && read.compactions.length) this.noteCompactions(room, x.participantId, x.agentId, { compactions: read.compactions, scanComplete: true }, null, null);
  }

  /**
   * §8.2 / §9.2: read one native turn back. Compaction or a slash command → no native_turn (a
   * compaction is recorded as context_compacted); no host message (the CLI's own turn) → log only;
   * host messages → native_turn with every host message, the reply read like room replies, and the
   * session's usage. Unreadable (restart, closed/archived meanwhile, no such turn, read error) →
   * native_turn_missed and a log line, no retry. The handover stop is cleared in every case.
   */
  private async collectNative(room: Room, x: { participantId: string; agentId: string; turnId: string | null; claimSeq: number; stopSeq: number; tainted: string | null }): Promise<void> {
    const s = room.state;
    if (s.closed) return;
    const pid = x.participantId;
    const finish = (action: string) => {
      if (openStops(room.state).some(st => st.seq === x.stopSeq)) room.append({ event: 'stop_cleared', reason: 'handover', action, stop_seq: x.stopSeq });
    };
    if (s.nativeTurns.some(n => n.claimSeq === x.claimSeq) || s.nativeMissed.some(n => n.claimSeq === x.claimSeq)) { finish('native_collected'); return; }
    const missed = (reason: string) => {
      this.log(`room ${room.id}: native turn ${x.turnId ?? '?'} of ${pid} not collected: ${reason}`);
      room.append({ event: 'native_turn_missed', participant_id: pid, agent_id: x.agentId, turn_id: x.turnId, reason, claim_seq: x.claimSeq });
      finish('native_missed');
    };
    if (x.tainted) { missed(x.tainted); return; }
    const brief = this.live.get(x.agentId);
    if (!this.liveOk || !brief || brief.status === 'closed' || brief.archivedAt) { missed('会话已关闭或已归档，不读取'); return; }
    if (!x.turnId) { missed('这一轮没有回合编号，读不回'); return; }
    let read;
    try { read = await this.adapter.readTurn(x.agentId, x.turnId); }
    catch (error) { missed(`读取出错：${describe(error)}`); return; }
    if (!read.found) { missed('按回合编号取不到这一轮'); return; }
    // §10.1 (W1): a slash command or the CLI's own turn is not conversation — only its compaction is
    // noted. A turn with the host's real words is collected, and a compaction in it is noted as well.
    const slash = read.hostTexts.some(t => t.trim().startsWith('/'));
    if (slash || !read.hostTexts.length) {
      this.noteCompactions(room, pid, x.agentId, { compactions: read.compactions, scanComplete: true }, null, null);
      if (slash) this.log(`room ${room.id}: ${pid} ran a slash command in its native session (${x.turnId}); not collected`);
      else this.log(`room ${room.id}: ${pid} had a turn of its own (${x.turnId}) with no host message; nothing to collect`);
      finish('native_skipped');
      return;
    }
    const usage = read.usage && (typeof read.usage.contextWindowUsedTokens === 'number' || typeof read.usage.contextWindowMaxTokens === 'number')
      ? { ...(typeof read.usage.contextWindowUsedTokens === 'number' ? { context_window_used_tokens: read.usage.contextWindowUsedTokens } : {}), ...(typeof read.usage.contextWindowMaxTokens === 'number' ? { context_window_max_tokens: read.usage.contextWindowMaxTokens } : {}) }
      : null;
    room.append({
      event: 'native_turn', participant_id: pid, agent_id: x.agentId, turn_id: x.turnId, host_text: read.hostTexts.join('\n\n'), reply_text: read.text,
      ...(read.files.length ? { files: read.files } : {}), ...(usage ? { usage } : {}), claim_seq: x.claimSeq,
    });
    if (read.compactions.length) this.noteCompactions(room, pid, x.agentId, { compactions: read.compactions, scanComplete: true }, null, null);
    finish('native_collected');
  }

  /**
   * §8.2.4: a handover claimed by an earlier worker run is not read — its turn may have ended while
   * no one watched, or the session may have reloaded. Said once, when this worker starts.
   */
  private sweepNativeClaims(): void {
    for (const room of this.store.rooms.values()) {
      if (!room.state.protocol || room.state.closed || this.isReadOnly(room)) continue;
      for (const stop of openStops(room.state).filter(x => x.reason === 'handover' && typeof x.detail.claim_seq === 'number')) {
        const claimSeq = stop.detail.claim_seq as number;
        const pid = String(stop.detail.participant_id ?? '');
        try {
          if (!room.state.nativeTurns.some(n => n.claimSeq === claimSeq) && !room.state.nativeMissed.some(n => n.claimSeq === claimSeq)) {
            const claim = room.state.handoverClaims.find(c => c.seq === claimSeq);
            room.append({ event: 'native_turn_missed', participant_id: pid, agent_id: participant(room.state, pid)?.agentId ?? null, turn_id: claim?.turnId ?? null, reason: '插件重启过，这一轮没有读回', claim_seq: claimSeq });
          }
          room.append({ event: 'stop_cleared', reason: 'handover', action: 'native_missed', stop_seq: stop.seq });
          this.log(`room ${room.id}: native turn claimed before the restart (seq ${claimSeq}) not collected`);
        } catch (error) { this.log(`room ${room.id}: native sweep failed: ${describe(error)}`); }
      }
    }
  }

  onPermission(agentId: string, request: { id: string; name: string; kind: string; title?: string | null } | null, resolvedId: string | null): void {
    for (const room of this.store.rooms.values()) {
      if (room.state.closed || this.isReadOnly(room)) continue;
      const p = sessions(room.state).find(x => x.agentId === agentId && !x.removed);
      if (!p) continue;
      const d = currentDispatch(room.state, p.participant_id);
      if (!d || !isOpenPhase(d.phase) || d.phase === 'queued') continue;
      if (request && !(d.phase === 'waiting' && d.permission?.id === request.id)) {
        room.append({ event: 'permission_waiting', participant_id: p.participant_id, agent_id: agentId, permission_id: request.id, name: request.name, kind: request.kind, title: request.title ?? null });
      }
      // As in wait(): a permission that goes away with an interrupt under way is not recorded as resolved.
      if (resolvedId && d.phase === 'waiting' && d.permission?.id === resolvedId && !this.interrupting.has(d.messageId) && !d.interruptRequested) {
        room.append({ event: 'permission_resolved', participant_id: p.participant_id, agent_id: agentId, permission_id: resolvedId });
      }
    }
  }

  onArchived(agentId: string): void { this.liveAt = 0; void agentId; this.kick(); }

  isPluginMessage(messageId: string | null): boolean { return isPluginMessageId(messageId); }

  guardOverrideKeys(): (keyof GuardSettings)[] { return ['discussion_turn_ms', 'sheet_turn_ms', 'implement_turn_ms', 'verify_turn_ms', 'ask_limit', 'rework_limit', 'token_budget', 'context_swap_tokens']; }
}
