// The task relay (0.7): one host message marked 实施 → (optional) a writer drafts the 任务说明 →
// the executor edits the project → the verifier checks → the relay closes by itself. Every step is
// written to the JSONL before its side effect; the step itself is derived from the record, so a
// restart picks up where it was. There are no host gates: nothing in here waits for a review, a
// decision or a rework choice, and a failure only ends the dispatch — it never parks on a stop.
// Pre-0.7 relays (relay_started without flow) are ended once on load and stay read-only history.
// The worker loop (send, wait, interrupt) is the room engine's; this module decides what to queue
// and what a finished turn means.
import type { ExecutorSpec, RelayStepKind } from '../shared/core/record.ts';
import { messageIdFor } from '../shared/core/record.ts';
import { activePins, conversationEntries, currentSummary, openStops } from '../shared/core/context.ts';
import { openCompact, tokensExceeded } from '../shared/core/flow.ts';
import { missingSections } from '../shared/core/parse.ts';
import { renderPrompt } from '../shared/core/pack.ts';
import {
  defaultVerifier, docBlock, docText, documentOf, freshVerifierSpec, parseVerdict, relayDir, relaySettlePending, relaySettleWork, reusableExecutor, specPackage, stepDispatches, stepKind,
  taskClosedNode, taskExecutePackage, taskStartBlocker, taskVerifyPackage,
} from '../shared/core/relay.ts';
import { capabilityFor } from '../shared/core/templates.ts';
import { isOpenPhase, openRelay, participant, relayById, type DispatchState, type RelayState, type RoomState } from '../shared/core/state.ts';
import type { Catalog } from './config.ts';
import { captureProjectState } from './project-state.ts';
import { findProjectDocs, readProjectDocs } from './project-docs.ts';
import { PROJECT_DOCS_DEFAULTS, projectDocsFor, type ProjectDocs } from '../shared/core/projectdocs.ts';
import { handoffLock, projectKey, releaseLock, tryLock, type Room } from './store.ts';

export class RelayError extends Error {
  readonly code: string;
  constructor(message: string, code = 'rejected') { super(message); this.code = code; }
}

/** 0.8 (R204/§8): the engine's live-list check result for a task_start executor spec. */
export interface TaskConfigCheck { unchecked: boolean; thinking: string | null }

export interface RelayHost {
  readonly catalog: Catalog;
  log(line: string): void;
  kick(): void;
  /** Room engine: queue the recorder up to a boundary for a package that needs a summary first. */
  queueCompact(room: Room, toSeq: number, purpose: 'relay', requestId: string | null): void;
  /** Record directories of every room on the project, so a project scan never lists room records. */
  recordDirsOn(projectDir: string): string[];
  /** Another room still holds the project (an open relay with the lock). */
  lockHolderLive(roomId: string): boolean;
  /** 0.7.1-r2 (R147): a loaded room whose record still claims this project — an open relay holds it, or a turn is still unconfirmed-ended. Checked before the lock file is consulted. */
  projectAtRisk(key: string): { id: string; shortName: string } | null;
  /** 0.7.1-r1 (R144): another loaded room whose open task relay still records this project lock as held — the file is handed to it instead of freed. */
  lockSuccessor(key: string, exceptRoomId: string): { id: string; shortName: string; projectDir: string } | null;
  /** Rooms waiting for this project's lock get another look. */
  wakeLockWaiters(): void;
  /** A queued send in flight must not be replaced. */
  sending(messageId: string): boolean;
  /** Room engine: interrupt a dispatch the way 「中断」 does (queued ones are canceled in place). */
  interrupt(room: Room, d: DispatchState, requestId: string | null): void;
  /** Room engine (0.7.1): drive the settle of a task relay — stop and confirm marked turns, then close. */
  ensureSettle(room: Room, relay: RelayState): void;
  /** Room engine: best-effort cancel of a live session, no record lines (0.7 legacy auto-end). */
  cancelTurn(room: Room, d: DispatchState): void;
  /** Room engine (0.9 R239): the session a package goes to has the room rules as its system prompt. */
  rulesInSession(state: RoomState, participantId: string): boolean;
}

type CloseOutcome = 'accepted' | 'accepted_with_defects' | 'ended' | 'completed' | 'failed' | 'interrupted';
interface CloseOptions {
  outcome: CloseOutcome;
  /** relay_closed.reason — the one-line cause (task flow). */
  reason?: string;
  /** relay_closed.note — host note / upgrade marker. */
  note?: string;
  verdict?: { passed: boolean | null; failures: number } | null;
  nodeText?: string;
  requestId: string | null;
}

export class RelayRunner {
  private readonly host: RelayHost;
  constructor(host: RelayHost) { this.host = host; }

  // ------------------------------------------------------------------ host actions

  act(room: Room, action: string, payload: Record<string, unknown>, requestId: string, taskCheck?: TaskConfigCheck): { seq: number } {
    // 0.7 (R111): every pre-0.7 relay action is gone — no review, decision, rework, resubmit or
    // redispatch exists any more, and old relays never take new actions.
    if (action.startsWith('relay_')) {
      throw new RelayError('0.7 起实施改为派活，这个动作已经没有了，请刷新页面', 'stale');
    }
    if (action === 'task_start') { this.start(room, payload, requestId, taskCheck); return { seq: room.state.lastSeq }; }
    if (action === 'task_interrupt') { this.interruptTask(room, payload, requestId); return { seq: room.state.lastSeq }; }
    throw new RelayError(`未知的派活动作 ${action}`);
  }

  /** task_start: validate, write host_message(implement) then relay_started(flow: 'task'), advance. */
  private start(room: Room, payload: Record<string, unknown>, requestId: string, taskCheck?: TaskConfigCheck): void {
    const s = room.state;
    const catalog = this.host.catalog;
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    if (!text) throw new RelayError('派活要写清做什么');
    const raw = (payload.executor ?? {}) as { provider?: unknown; model?: unknown; mode?: unknown; thinking?: unknown; joined?: unknown };
    const provider = String(raw.provider ?? '');
    if (!catalog.capabilities?.providers[provider]) throw new RelayError('执行方要选能力表里的 provider');
    const mode = raw.mode === null || raw.mode === undefined || raw.mode === '' ? null : String(raw.mode);
    const model = raw.model === null || raw.model === undefined || raw.model === '' ? null : String(raw.model);
    // §8: the engine already checked model+thinking against the live list — taskCheck carries the
    // normalized thinking and the unchecked flag. A direct act() call (tests) passes raw through.
    const thinking = taskCheck ? taskCheck.thinking : raw.thinking === null || raw.thinking === undefined || raw.thinking === '' ? null : String(raw.thinking);
    const writer = payload.writer === undefined || payload.writer === null ? null : String(payload.writer);
    // 0.10 (R403): the verifier is a session of this dispatch unless the host picks a discussion
    // participant — `verifier_session: 'participant'`, or (a 0.9 caller) a verifier named without it.
    const named = payload.verifier === undefined || payload.verifier === null ? null : String(payload.verifier);
    if (payload.verifier_session !== undefined && payload.verifier_session !== 'fresh' && payload.verifier_session !== 'participant') throw new RelayError('验收方只能是「新开会话」或「由讨论参与者验收」');
    const n = s.relays.length + 1;
    const wantFresh = payload.verifier_session === 'fresh' || (payload.verifier_session === undefined && named === null);
    const verifierSpec = wantFresh ? freshVerifierSpec(s, catalog.capabilities, provider, n) : null;
    // 0.7.1 (F3): the Q4 default is computed from the actual executor's provider alone — the
    // chosen writer is a usable candidate, not an exclusion.
    const verifier = verifierSpec ? verifierSpec.participant_id : named ?? defaultVerifier(s, provider);
    if (!verifier) throw new RelayError('没有可验收的讨论参与者，请选验收方', 'disabled');
    const blocked = taskStartBlocker(s, { writer, verifier: verifierSpec ? null : verifier });
    if (blocked) throw new RelayError(blocked, 'disabled');
    if (tokensExceeded(s)) throw new RelayError(`token 已到上限 ${s.settings.guards.token_budget}，提高预算后才能派活`, 'disabled');
    const entries = conversationEntries(s);
    const quoteSeqs = Array.isArray(payload.quote_seqs) ? [...new Set(payload.quote_seqs.map(Number))].filter(n => Number.isInteger(n)).sort((a, b) => a - b) : [];
    const badQuote = quoteSeqs.find(q => !entries.some(e => e.seq === q));
    if (badQuote !== undefined) throw new RelayError(`引用的 seq ${badQuote} 不是一条对话，请刷新后重新引用`, 'stale');

    const reuse = payload.new_session === true ? null : reusableExecutor(s, { provider, model, mode, thinking });
    const cap = capabilityFor(catalog.capabilities, provider, mode);
    const userConfig = catalog.capabilities.userConfig[provider];
    const executor: ExecutorSpec = reuse
      ? {
        participant_id: reuse.participant.participant_id, provider: reuse.participant.provider, model: reuse.participant.model, mode: reuse.participant.mode, thinking: reuse.participant.thinking ?? null,
        label: reuse.participant.label, write: reuse.participant.write, resume: reuse.participant.resume, env: reuse.participant.env,
        joined: reuse.participant.joined, reused_from: reuse.fromRelay.id, ...(reuse.participant.configUnchecked ? { unchecked: true } : {}),
      }
      : {
        participant_id: `x${n}`, provider, model, mode, thinking, label: catalog.capabilities.providers[provider].label, write: cap.write, resume: cap.resume,
        env: { ...cap.env, ...(userConfig?.defaultSkip ? userConfig.env : {}) }, joined: raw.joined === true, reused_from: null, ...(taskCheck?.unchecked ? { unchecked: true } : {}),
      };
    const host = room.append({ event: 'host_message', kind: 'implement', to: [executor.participant_id], text, attachments: [], request_id: requestId });
    room.append({
      event: 'relay_started', relay_id: `r${n}`, n, basis: null, writer, executor, verifier, note: '', sheet_sections: [],
      flow: 'task', host_seq: host.seq, quote_seqs: quoteSeqs, request_id: requestId,
      verifier_session: verifierSpec ? 'fresh' : 'participant', ...(verifierSpec ? { verifier_spec: verifierSpec } : {}),
    });
    this.advance(room);
    this.host.kick();
  }

  /** task_interrupt: `expect.relay_id` must name the open task; then interrupt its turn or close it. */
  private interruptTask(room: Room, payload: Record<string, unknown>, requestId: string): void {
    const s = room.state;
    const relay = openRelay(s);
    const expect = (payload.expect ?? {}) as { relay_id?: unknown };
    if (!relay || relay.flow !== 'task' || expect.relay_id !== relay.id) {
      throw new RelayError('这条派活已经不在进行中了，请刷新页面', 'stale');
    }
    const open = relay.dispatches.map(seq => s.dispatches[seq]).filter((d): d is DispatchState => Boolean(d) && isOpenPhase(d.phase));
    if (open.length) {
      for (const d of open) this.host.interrupt(room, d, requestId);
      this.host.ensureSettle(room, relay);
      return; // the close lands when every marked turn is confirmed ended (0.7.1 settle)
    }
    // A settle already under way (a re-click, or a crash that replayed the intent) just continues.
    if (relaySettlePending(s, relay)) { this.host.ensureSettle(room, relay); return; }
    // Waiting on the project lock, or between steps: nothing to interrupt, just close.
    this.close(room, relay.id, { outcome: 'interrupted', reason: '主持人中断', requestId });
  }

  // ------------------------------------------------------------------ steps

  /** Queue what the current step needs, or turn a finished turn into its document. Called on every tick. */
  advance(room: Room): void {
    const s = room.state;
    const relay = openRelay(s);
    if (!relay || relay.flow !== 'task' || s.closed || s.finish) return;
    // R128: a closed node without relay_closed means the crash landed mid-close — finish the
    // close and never queue another step or take the lock. Nodes without an outcome (0.7.0
    // records) close as interrupted.
    if (relay.nodes.some(n => n.node === 'closed')) {
      this.close(room, relay.id, { outcome: 'interrupted', reason: '关闭时中断，重启后补齐', requestId: null });
      return;
    }
    // 0.7.1 (F1/F2): marked turns settle before anything new — no step is queued and the project
    // lock is not touched while a stop is unconfirmed. A verify report that already landed folds
    // into its own verdict first, so a crash between the report and the close still ends completed.
    const settling = relaySettleWork(s, relay).length > 0;
    if (!settling && relay.step === 'verify' && relay.reports.length) { this.finishVerify(room, relay); return; }
    if (settling || relaySettlePending(s, relay)) { this.host.ensureSettle(room, relay); return; }
    const kind = stepKind(relay.step);
    if (!kind) return;
    // A blocking stop for the step's participant (send_failed, outcome_unknown, key_conflict,
    // reopen_failed, context_swap_failed) means its dispatch will never move: end the dispatch.
    // 0.7.1-r3 (R153): only a stop that names THIS relay's own work counts — a stop scoped to
    // another relay/dispatch (an older unconfirmed turn on the reused executor, say) is a
    // project-risk wait handled by ensureLock and the send boundary, not a permanent failure.
    const who = kind === 'sheet' ? relay.writer : kind === 'execute' ? relay.executorId : relay.verifier;
    const ownIds = new Set(relay.dispatches.map(seq => s.dispatches[seq]?.messageId).filter((x): x is string => Boolean(x)));
    // 0.10 r1 (W3): a session that could not be created waits for the host's 重试 — the dispatch goes
    // on once it exists (interrupting the dispatch ends it and clears the stop).
    const stuck = who ? openStops(s).find(x => x.detail.participant_id === who && x.detail.blocking !== false && x.reason !== 'create_failed'
      && (typeof x.detail.relay_id !== 'string' || x.detail.relay_id === relay.id)
      && (typeof x.detail.messageId !== 'string' || ownIds.has(x.detail.messageId))) : null;
    if (stuck) { this.close(room, relay.id, { outcome: 'failed', reason: stuck.message, requestId: null }); return; }
    if (kind === 'execute' && !this.ensureLock(room, relay)) return;
    const ds = stepDispatches(room.state, relay);
    if (ds.some(d => isOpenPhase(d.phase))) return;
    const last = ds.at(-1);
    if (last?.phase === 'completed') { this.process(room, relay, last); return; }
    if (last) {
      // Defensive: afterTurn closes a failed/canceled turn; a reload between the two lands here.
      this.close(room, relay.id, last.phase === 'canceled'
        ? { outcome: 'interrupted', reason: last.error ?? '回合已取消', requestId: null }
        : { outcome: 'failed', reason: `回合失败：${last.error ?? ''}`, requestId: null });
      return;
    }
    this.queueStep(room, relay, kind);
  }

  private queueStep(room: Room, relay: RelayState, kind: RelayStepKind, o: { requestId?: string | null; pendingRebuild?: boolean; supersedes?: DispatchState } = {}): void {
    const s = room.state;
    if (kind === 'sheet') { this.queueSpec(room, relay, o); return; }
    if (kind === 'execute') {
      if (!relay.codeStates.some(c => c.phase === 'execute_before')) {
        room.append({ event: 'code_state', phase: 'execute_before', state: captureProjectState(s.projectDir, this.host.recordDirsOn(s.projectDir)), round: 1, relay_id: relay.id });
      }
      const pack = this.executePackage(room, relayById(room.state, relay.id)!);
      this.append(room, relay, relay.executorId, 'execute', pack.text, pack.context, null, o.requestId ?? null);
      return;
    }
    const pack = this.verifyPackage(room, relay);
    this.append(room, relay, relay.verifier, 'verify', pack.text, pack.context, { cutoff_seq: s.lastSeq, summary_revision: currentSummary(s)?.revision ?? null }, o.requestId ?? null);
  }

  /** 0.10 (R403): the verifier's package — a dispatch's own session has the requirements as its system prompt. */
  private verifyPackage(room: Room, relay: RelayState) {
    const role = { prompt: renderPrompt(this.host.catalog.roles['task-verifier'] ?? '', {}), rulesInSession: this.host.rulesInSession(room.state, relay.verifier), docs: this.docsFor(room, relay.verifier) };
    return taskVerifyPackage(room.state, relay, role);
  }

  /** 0.10 (R402): the executor's package for the session it will reach — the requirements stay out when that session has them as its system prompt. */
  private executePackage(room: Room, relay: RelayState) {
    const role = { prompt: renderPrompt(this.host.catalog.roles['task-executor'] ?? '', {}), rulesInSession: this.host.rulesInSession(room.state, relay.executorId), docs: this.docsFor(room, relay.executorId) };
    return taskExecutePackage(room.state, relay, role);
  }

  /** 0.10 (R405): the project instruction files for this session, found now, minus what its CLI reads by itself. */
  docsFor(room: Room, participantId: string): ProjectDocs | null {
    const p = participant(room.state, participantId);
    return p ? this.docsForSession(room.state.projectDir, p) : null;
  }

  /** 0.10 (R405): the same for a session described by its provider and env (a task preview's new executor). */
  docsForSession(projectDir: string, session: { provider: string; env: Record<string, string> }): ProjectDocs | null {
    const caps = this.host.catalog.capabilities;
    if (!caps) return null;
    const settings = { ...PROJECT_DOCS_DEFAULTS, ...(this.host.catalog.defaults.projectDocs ?? {}) };
    const files = projectDocsFor(caps, session, findProjectDocs(projectDir));
    return { ...settings, files, ...(settings.mode === 'inline' ? { contents: readProjectDocs(projectDir, files) } : {}) };
  }

  /**
   * 0.10 (R402): a queued execute package built for the session the executor had then — a reused
   * session gets only what is new — but that session was replaced before it went out (§4.7: a closed
   * session that cannot keep its switch is recreated). The new session needs the complete package.
   */
  regenerateExecute(room: Room, d: DispatchState, reason: string): boolean {
    const relay = relayById(room.state, d.relayId);
    if (!relay || relay.closed || relay.flow !== 'task' || d.relayStep !== 'execute' || d.phase !== 'queued' || d.interruptRequested || d.unknownSeen) return false;
    room.append({ event: 'dispatch_superseded', participant_id: d.participantId, messageId: d.messageId, reason, request_id: null });
    const pack = this.executePackage(room, relayById(room.state, relay.id)!);
    this.append(room, relay, relay.executorId, 'execute', pack.text, pack.context, null, null);
    return true;
  }

  /** The writer's package goes through the delivery algorithm — a summary may have to come first. */
  private queueSpec(room: Room, relay: RelayState, o: { requestId?: string | null; snapshot?: { cutoffSeq: number; summaryRevision: number | null }; pendingRebuild?: boolean; supersedes?: DispatchState }): boolean {
    const s = room.state;
    const snapshot = { cutoffSeq: o.snapshot?.cutoffSeq ?? s.lastSeq, summaryRevision: o.snapshot ? o.snapshot.summaryRevision : currentSummary(s)?.revision ?? null, pins: activePins(s).map(p => ({ pin_id: p.id, version: p.version })) };
    const prompt = renderPrompt(this.host.catalog.roles['task-writer'] ?? '', {});
    const outcome = specPackage({ state: s, relay, snapshot, prompt, talker: this.host.catalog.roles.talker ?? '', systemPrompt: this.host.rulesInSession(s, relay.writer!), pendingRebuild: o.pendingRebuild, skipSummary: relay.skipSummary || Boolean(o.supersedes) });
    if (outcome.kind === 'needs_summary') {
      if (openCompact(s) || openStops(s).some(x => x.reason === 'summary_failed' && x.detail.purpose === 'relay')) return false;
      this.host.queueCompact(room, outcome.boundary, 'relay', o.requestId ?? null);
      return false;
    }
    if (outcome.kind === 'over_budget') {
      if (o.supersedes) room.append({ event: 'dispatch_superseded', participant_id: o.supersedes.participantId, messageId: o.supersedes.messageId, reason: o.pendingRebuild ? '写说明的重建上下文，按原快照重新生成' : '约束变化，按原快照重新生成', request_id: o.requestId ?? null });
      this.close(room, relay.id, { outcome: 'failed', reason: `任务说明的包${outcome.reason === 'summary_over_budget' ? '带上摘要后' : '必需部分'}有 ${outcome.chars} 字，超过整包上限 ${outcome.limit} 字，没有发出`, requestId: o.requestId ?? null });
      return false;
    }
    if (o.supersedes) {
      if (outcome.text === o.supersedes.text) return false;
      room.append({ event: 'dispatch_superseded', participant_id: o.supersedes.participantId, messageId: o.supersedes.messageId, reason: o.pendingRebuild ? '写说明的重建上下文，按原快照重新生成' : '约束变化，按原快照重新生成', request_id: o.requestId ?? null });
    }
    this.append(room, relay, relay.writer!, 'sheet', outcome.text, outcome.context, { cutoff_seq: snapshot.cutoffSeq, summary_revision: snapshot.summaryRevision }, o.requestId ?? null);
    return true;
  }

  private append(room: Room, relay: RelayState, pid: string, step: RelayStepKind, text: string, context: DispatchState['context'], snapshot: { cutoff_seq: number; summary_revision: number | null } | null, requestId: string | null): void {
    const s = room.state;
    const p = participant(s, pid)!;
    const seq = s.lastSeq + 1;
    room.append({
      event: 'dispatch_queued', participant_id: pid, agent_id: p.agentId, messageId: messageIdFor(s.roomId, seq), kind: step, delivery: 'default', round: 1, counts_round: false,
      text, cc_seqs: [], provider: p.provider, model: p.configExpected.model, mode: p.configExpected.mode, thinking: p.configExpected.thinking, template_version: s.templateVersion, prompt_version: s.promptVersion, stage_run_id: s.stageRunId,
      relay_id: relay.id, relay_step: step, context, snapshot, request_id: requestId,
    });
    this.host.kick();
  }

  /** A completed step turn becomes a document under 派活-<n>; a missing block ends the dispatch. */
  private process(room: Room, relay: RelayState, d: DispatchState): void {
    const s = room.state;
    const kind = d.relayStep!;
    const reply = s.replies.find(r => r.seq === d.replySeq);
    if (!reply) return;
    const block = documentOf(s, d);
    const what = docBlock(relay, kind);
    const who = participant(s, d.participantId)?.label ?? '';
    if (!block) {
      this.close(room, relay.id, { outcome: 'failed', reason: `${who} 的回复里没有完整的${what}（缺少 <<<${what}>>> 或 <<<${what}结束>>>）`, requestId: null });
      return;
    }
    const dir = relayDir(relay);
    if (kind === 'sheet') {
      const written = room.writeRecordFile(`${dir}\\任务说明.md`, block);
      room.append({ event: 'artifact_written', kind: 'sheet', version: 1, artifacts: [written], sheet_version: null, missing_sections: missingSections(block, relay.sheetSections), source_seq: reply.seq, relay_id: relay.id });
      this.advance(room);
      return;
    }
    if (kind === 'execute') {
      const written = room.writeRecordFile(`${dir}\\交付说明.md`, block);
      room.append({ event: 'artifact_written', kind: 'delivery', version: 1, artifacts: [written], sheet_version: null, missing_sections: [], source_seq: reply.seq, relay_id: relay.id });
      const baseHead = relay.codeStates.find(c => c.phase === 'execute_before')?.state.head ?? null;
      room.append({ event: 'code_state', phase: 'verify_before', state: captureProjectState(s.projectDir, this.host.recordDirsOn(s.projectDir), baseHead), round: 1, relay_id: relay.id });
      this.advance(room);
      return;
    }
    const written = room.writeRecordFile(`${dir}\\验收报告.md`, block);
    room.append({ event: 'artifact_written', kind: 'verify_report', version: 1, artifacts: [written], sheet_version: null, missing_sections: [], source_seq: reply.seq, relay_id: relay.id });
    const verifyBefore = relay.codeStates.find(c => c.phase === 'verify_before' && c.round === 1)?.state.head ?? null;
    room.append({ event: 'code_state', phase: 'verify_after', state: captureProjectState(s.projectDir, this.host.recordDirsOn(s.projectDir), verifyBefore), round: 1, relay_id: relay.id });
    this.finishVerify(room, relayById(room.state, relay.id)!);
  }

  /** The report is on disk: read the verdict and close. Called by process and by advance on recovery. */
  private finishVerify(room: Room, relay: RelayState): void {
    const report = relay.reports.at(-1);
    const verdict = parseVerdict(report ? docText(room.state, report.sourceSeq, 'verify', relay) : '');
    this.close(room, relay.id, { outcome: 'completed', verdict: { passed: verdict.passed, failures: verdict.passed === false ? verdict.failures.length || Number(verdict.headline.match(/^\d+/)?.[0] ?? 0) : 0 }, requestId: null });
  }

  /** A task turn that ended without a result ends the dispatch (§4.7 of 0.7: never a blocking stop). */
  afterTurn(room: Room, d: DispatchState): void {
    const relay = relayById(room.state, d.relayId);
    if (!relay || relay.closed || relay.flow !== 'task') return;
    const who = participant(room.state, d.participantId)?.label ?? d.participantId;
    // 0.7.1: while a marked sibling is still open the settle owns the close — ending this turn
    // must not release the lock under a turn whose stop is unconfirmed.
    const settling = relaySettlePending(room.state, relay);
    if (d.interruptRequested && ['canceled', 'failed', 'completed'].includes(d.phase)) {
      if (settling) { this.host.ensureSettle(room, relay); return; }
      const timedOut = room.events.some(e => e.event === 'interrupt_requested' && e.messageId === d.messageId && e.reason === '单轮超时');
      this.close(room, relay.id, { outcome: 'interrupted', reason: timedOut ? `${who} 超过单轮时限` : '主持人中断', requestId: null });
      return;
    }
    if (d.phase === 'failed') {
      if (settling) { this.host.ensureSettle(room, relay); return; }
      this.close(room, relay.id, { outcome: 'failed', reason: `${who} 的回合失败：${d.error ?? ''}`, requestId: null });
      return;
    }
    if (d.phase === 'canceled') {
      if (settling) { this.host.ensureSettle(room, relay); return; }
      this.close(room, relay.id, { outcome: 'interrupted', reason: d.error ?? '回合已取消', requestId: null });
      return;
    }
    if (d.phase === 'completed') this.advance(room);
  }

  /** The daemon restarted mid-turn: that turn is gone; the dispatch ends as interrupted. */
  restartCanceled(room: Room, d: DispatchState): void {
    const relay = relayById(room.state, d.relayId);
    if (!relay || relay.closed || relay.flow !== 'task') return;
    // 0.7.1: only this session is known dead — a marked sibling elsewhere still settles first.
    if (relaySettlePending(room.state, relay)) { this.host.ensureSettle(room, relay); return; }
    this.close(room, relay.id, { outcome: 'interrupted', reason: '守护进程重启，回合中断', requestId: null });
  }

  /**
   * §3.8, E6: a queued spec or verification package whose basis changed is replaced, keeping the
   * original cut-off and summary version and taking the pins in force now. Returns true when a new
   * package was queued.
   */
  regenerate(room: Room, d: DispatchState, requestId: string | null, pendingRebuild = false): boolean {
    const relay = relayById(room.state, d.relayId);
    // A rebuild runs inside the send of this very package, so only then is an in-flight send not a reason to keep it.
    if (!relay || relay.closed || relay.flow !== 'task' || d.phase !== 'queued' || d.interruptRequested || (!pendingRebuild && this.host.sending(d.messageId)) || !d.relayStep || d.relayStep === 'execute') return false;
    if (d.relayStep === 'sheet') {
      return this.queueSpec(room, relay, { requestId, snapshot: d.snapshot ?? undefined, pendingRebuild, supersedes: d });
    }
    const pack = this.verifyPackage(room, relay);
    if (pack.text === d.text) return false;
    room.append({ event: 'dispatch_superseded', participant_id: d.participantId, messageId: d.messageId, reason: pendingRebuild ? '验收方重建上下文，重新生成' : '约束变化，重新生成', request_id: requestId });
    this.append(room, relay, relay.verifier, 'verify', pack.text, pack.context, d.snapshot ? { cutoff_seq: d.snapshot.cutoffSeq, summary_revision: d.snapshot.summaryRevision } : null, requestId);
    return true;
  }

  // ------------------------------------------------------------------ lock, close

  private ensureLock(room: Room, relay: RelayState): boolean {
    if (relay.lock.state === 'held') return true;
    const s = room.state;
    const key = projectKey(s.projectDir);
    // 0.7.1-r2 (R147): a record-level claim beats the lock file — a 0.7.0 close could write
    // relay_closed and lock_released while the executor kept running, so a turn that is still
    // unconfirmed-ended anywhere on this project holds it for every room, whatever the file says.
    const risk = this.host.projectAtRisk(key);
    if (risk) {
      if (!(relay.lock.state === 'waiting' && relay.lock.holderRoomId === risk.id)) {
        room.append({ event: 'lock_waiting', project_key: key, holder_room_id: risk.id, holder_name: risk.shortName, relay_id: relay.id });
      }
      return false;
    }
    const got = tryLock(key, { id: s.roomId, shortName: s.shortName, projectDir: s.projectDir }, id => this.host.lockHolderLive(id));
    if (!got.acquired) {
      if (!(relay.lock.state === 'waiting' && relay.lock.holderRoomId === got.holder.room_id)) {
        room.append({ event: 'lock_waiting', project_key: key, holder_room_id: got.holder.room_id, holder_name: got.holder.short_name, relay_id: relay.id });
      }
      return false;
    }
    room.append({ event: 'lock_acquired', project_key: key, relay_id: relay.id });
    return true;
  }

  private release(room: Room, relay: RelayState, requestId: string | null): void {
    if (relay.lock.state !== 'held') return;
    const key = relay.lock.projectKey ?? projectKey(room.state.projectDir);
    // 0.7.1-r1 (R144): another room's open task relay may still record this project lock as held
    // (several unsafe records can point at one project). The file is handed to that claimant —
    // freeing it now would release the project under a turn whose stop was never confirmed.
    const successor = this.host.lockSuccessor(key, room.state.roomId);
    if (successor) handoffLock(key, successor); else releaseLock(key, room.state.roomId);
    // 0.7.1-r1: on a room already closed this line is the repair finishing an unsafe record.
    room.append({ event: 'lock_released', project_key: key, relay_id: relay.id, request_id: requestId, ...(room.state.closed ? { recovery: '0.7.1-r1' as const } : {}) });
    this.host.wakeLockWaiters();
  }

  private close(room: Room, relayId: string, o: CloseOptions): void {
    const relay = relayById(room.state, relayId)!;
    if (relay.closed) return; // 0.7.1: re-entry after a completed close is a no-op
    // 0.7.1-r1 (R144): closing a relay on a room whose record already says room_closed is the
    // repair finishing an unsafe close — every line it adds is tagged so the validator and a
    // reader can tell recovery work from what the old version wrote.
    const rec = room.state.closed ? { recovery: '0.7.1-r1' as const } : {};
    // 0.7.1: stops of this relay's dispatches are cleared too — an outcome_unknown stop written
    // before 0.7.1 carries no relay_id, so the message id is matched as well (F2).
    const messageIds = new Set(relay.dispatches.map(seq => room.state.dispatches[seq]?.messageId).filter((x): x is string => Boolean(x)));
    for (const stop of openStops(room.state).filter(x => x.detail.relay_id === relayId || (typeof x.detail.messageId === 'string' && messageIds.has(x.detail.messageId)))) {
      // Ending the relay answers an interrupted relay turn as well: that participant can be asked again.
      const pid = stop.reason === 'interrupted' ? stop.detail.participant_id as string | undefined : undefined;
      if (pid && participant(room.state, pid)?.interruptPending) room.append({ event: 'interrupt_confirmed', participant_id: pid, request_id: o.requestId, ...rec });
      room.append({ event: 'stop_cleared', reason: stop.reason, action: 'relay_closed', stop_seq: stop.seq, request_id: o.requestId, ...rec });
    }
    // A host interrupt of a writer/verifier marks it pending; closing the dispatch confirms it.
    for (const pid of [relay.writer, relay.verifier, relay.executorId]) {
      if (pid && participant(room.state, pid)?.interruptPending) room.append({ event: 'interrupt_confirmed', participant_id: pid, request_id: o.requestId, ...rec });
    }
    const fresh = relayById(room.state, relayId)!;
    // R104/R128: recovery re-enters close() when relay_closed was never written, even though the
    // closed node may already be durable — a second one must not be appended, and when the node
    // carries the closing fields (R128) they win over whatever the caller passed.
    const closedNode = fresh.nodes.find(n => n.node === 'closed');
    if (closedNode) {
      o = { ...o, outcome: (closedNode.outcome as CloseOutcome | null) ?? o.outcome, reason: closedNode.reason ?? o.reason, verdict: closedNode.verdict ?? o.verdict };
    } else {
      const text = o.nodeText ?? (fresh.flow === 'task' ? taskClosedNode(room.state, fresh, { outcome: o.outcome, reason: o.reason ?? '', verdict: o.verdict ?? null }) : `实施接力 ${fresh.n} ${o.outcome === 'ended' ? '已结束' : o.outcome}`);
      room.append({ event: 'relay_node', relay_id: relayId, node: 'closed', text, outcome: o.outcome, reason: o.reason ?? '', verdict: o.verdict ?? null, request_id: o.requestId, ...rec });
    }
    // 0.7.1 (F2): the lock is released only once the close is durable — a crash after the node
    // re-enters here and still releases it, but the lock is never freed while a turn may run.
    this.release(room, fresh, o.requestId);
    room.append({ event: 'relay_closed', relay_id: relayId, outcome: o.outcome, note: o.note ?? '', verdict: o.verdict ?? null, reason: o.reason ?? '', request_id: o.requestId, ...rec });
    this.host.log(`room ${room.id} relay ${relayId} closed (${o.outcome}${o.reason ? `, ${o.reason}` : ''})`);
  }

  /** 0.7.1: the engine's settle ended every open dispatch of this relay — close it now. */
  closeAfterSettle(room: Room, relayId: string, o: { outcome: 'failed' | 'interrupted'; reason: string; requestId: string | null }): void {
    const relay = relayById(room.state, relayId);
    if (!relay || relay.closed) return;
    this.close(room, relayId, { outcome: o.outcome, reason: o.reason, requestId: o.requestId });
  }

  /** Room finish/abandon while a task is open: queued turns are dropped, the lock is released. */
  end(room: Room, relayId: string, note: string, reason: string, requestId: string | null): void {
    const relay = relayById(room.state, relayId);
    if (!relay || relay.closed) return;
    // 0.7.1 (F2): a settle still owes a confirmed stop — the worker tick finishes it on the closed
    // room; ending now would free the project lock under a turn that may still run. Marks left on
    // already-ended dispatches do not block: the close itself is the fold they waited for.
    if (relay.flow === 'task' && relaySettleWork(room.state, relay).length > 0) return;
    for (const seq of relay.dispatches) {
      const d = room.state.dispatches[seq];
      if (d && isOpenPhase(d.phase)) room.append({ event: 'turn_canceled', participant_id: d.participantId, messageId: d.messageId, reason, run_ms: d.runMs, wait_ms: d.waitMs, request_id: requestId });
    }
    this.close(room, relayId, { outcome: 'ended', reason, note, requestId });
  }

  /**
   * 0.7.1-r1 (R144): a task relay left open on a room that is already closed — an earlier version
   * wrote room_closed first. Every dispatch it had is already folded; close it the way its own
   * record dictates: a durable closed node keeps its outcome, a landed report is read, an
   * interrupt mark ends interrupted, otherwise the room's close is what ended it.
   */
  recoverOrphanRelay(room: Room, relay: RelayState): void {
    if (relay.closed || relay.flow !== 'task') return;
    if (relay.nodes.some(n => n.node === 'closed')) { this.close(room, relay.id, { outcome: 'interrupted', reason: '升级恢复：关闭节点补齐', requestId: null }); return; }
    if (relay.step === 'verify' && relay.reports.length) { this.finishVerify(room, relay); return; }
    const marked = relay.dispatches.some(seq => room.state.dispatches[seq]?.interruptRequested);
    this.close(room, relay.id, { outcome: marked ? 'interrupted' : 'ended', reason: '升级恢复：房间已结束，补齐派活收尾', requestId: null });
  }

  /**
   * R112: pre-0.7 relays that never closed are ended once at load — their turns are canceled (the
   * live session gets a best-effort cancel), the lock is released, and the record says the upgrade
   * ended them. They take no part in the new flow afterwards.
   */
  endLegacyRelays(room: Room): void {
    for (const relay of room.state.relays) {
      if (relay.closed || relay.flow === 'task') continue;
      for (const seq of relay.dispatches) {
        const d = room.state.dispatches[seq];
        if (!d || !isOpenPhase(d.phase)) continue;
        if (d.phase !== 'queued') this.host.cancelTurn(room, d);
        room.append({ event: 'turn_canceled', participant_id: d.participantId, messageId: d.messageId, reason: '0.7 升级：旧版接力已结束', run_ms: d.runMs, wait_ms: d.waitMs });
      }
      this.close(room, relay.id, { outcome: 'ended', reason: '0.7 升级', note: '0.7 升级', nodeText: `0.7 升级：旧版实施接力 ${relay.n} 已结束。要继续改，请直接派活。`, requestId: null });
      this.host.log(`room ${room.id} legacy relay ${relay.id} ended on load`);
    }
  }
}
