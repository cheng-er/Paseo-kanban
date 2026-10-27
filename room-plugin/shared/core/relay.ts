// The relay as pure functions. 0.7 keeps the relay record (`relay_*` events, RelayState) but the
// flow is one dispatch: an optional writer drafts the 任务说明, the executor edits the project,
// the verifier checks, and the relay closes by itself — no host gates. Records without `flow`
// are pre-0.7 relays: the read helpers below keep them readable, the write helpers are gone.
import type { DispatchContext, RelayStepKind, RoleRules, VerifierSpec } from './record.ts';
import { capabilityFor, type CapabilityTable } from './templates.ts';
import { projectDocsPart, sameDocs, type ProjectDocs } from './projectdocs.ts';
import type { BatchSnapshot, Holdings, SayOutcome } from './context.ts';
import { activePins, aliasOf, briefConstraints, constraintsPart, contextSettings, entryLine, conversationEntries, holdings, openingPin, openStops, renderMentions, sayPackage, threadChanges, threadLine } from './context.ts';
import { diffCodeStates, diffLines, type NotComparable, type StateChange, type StateDiff } from './codestate.ts';
import { extractBlock, missingSections } from './parse.ts';
import { isOpenPhase, participant, relayById, replyFor, type DispatchState, type ParticipantState, type PinState, type RelayState, type RelayStep, type RoomState } from './state.ts';

export const RELAY_STEP_LABELS = ['写指令单', '过目', '执行', '验收', '等你决定'] as const;
export const RELAY_BLOCK: Record<RelayStepKind, string> = { sheet: '指令单', execute: '交付说明', verify: '验收报告' };
/** 0.7: in a task relay the `sheet` step writes a 任务说明 instead of a 指令单. */
export const TASK_BLOCK: Record<RelayStepKind, string> = { sheet: '任务说明', execute: '交付说明', verify: '验收报告' };
export const RELAY_OUTCOME_LABEL: Record<string, string> = {
  accepted: '已接受', accepted_with_defects: '带缺陷接受', ended: '已结束',
  completed: '已完成', failed: '失败', interrupted: '已中断',
};

export function relayStepIndex(step: RelayStep): number {
  return { sheet: 0, review: 1, execute: 2, verify: 3, decide: 4, closed: 5 }[step];
}

/** The current execute / verify round: one plus the rework decisions so far (legacy relays only; a task relay is always round 1). */
export function relayRound(relay: RelayState): number {
  return relay.rework + 1;
}

/** 0.7: task files live under 派活-<n>; pre-0.7 relays keep 接力-<n>. */
export function relayDir(relay: RelayState): string {
  return relay.flow === 'task' ? `派活-${relay.n}` : `接力-${relay.n}`;
}

/** The block name a step asks for, by flow. */
export function docBlock(relay: RelayState | null, kind: RelayStepKind): string {
  return (relay?.flow === 'task' ? TASK_BLOCK : RELAY_BLOCK)[kind];
}

export function relativeToProject(projectDir: string, file: string): string {
  const norm = (x: string) => x.replace(/\//g, '\\').replace(/\\+$/, '');
  const root = norm(projectDir);
  const f = norm(file);
  return f.toLowerCase().startsWith(`${root.toLowerCase()}\\`) ? f.slice(root.length + 1) : f;
}

/** Dispatches of a relay for one document kind, oldest first, without the ones a regeneration replaced. */
export function relayDispatches(state: RoomState, relay: RelayState, kind?: RelayStepKind): DispatchState[] {
  return relay.dispatches.map(seq => state.dispatches[seq]).filter((d): d is DispatchState => Boolean(d) && d.phase !== 'superseded' && d.kind !== 'rebuild' && (!kind || d.relayStep === kind));
}

/** The step a dispatch serves, for the step the relay is on: sheet → sheet, execute → execute, verify → verify. */
export function stepKind(step: RelayStep): RelayStepKind | null {
  return step === 'sheet' ? 'sheet' : step === 'execute' ? 'execute' : step === 'verify' ? 'verify' : null;
}

/** Dispatches since the step was last entered (a rejection or a rework starts it again). */
export function stepDispatches(state: RoomState, relay: RelayState): DispatchState[] {
  const kind = stepKind(relay.step);
  if (!kind) return [];
  const since = stepStartedSeq(relay);
  return relayDispatches(state, relay, kind).filter(d => d.seq > since);
}

/** The line after which the current step began. */
export function stepStartedSeq(relay: RelayState): number {
  const marks = [relay.seq, ...relay.decisions.map(d => d.seq), ...relay.sheets.map(x => x.seq), ...relay.deliveries.map(x => x.seq), ...relay.reports.map(x => x.seq)];
  return Math.max(...marks);
}

/** The document a completed step dispatch returned, or null when the block is missing. */
export function documentOf(state: RoomState, d: DispatchState): string | null {
  const reply = replyFor(state, d);
  const relay = relayById(state, d.relayId);
  return reply && d.relayStep && relay ? extractBlock(reply.text, docBlock(relay, d.relayStep)) : null;
}

export function docText(state: RoomState, sourceSeq: number, kind: RelayStepKind, relay?: RelayState | null): string {
  const reply = state.replies.find(r => r.seq === sourceSeq);
  const block = relay ? docBlock(relay, kind) : RELAY_BLOCK[kind];
  return reply ? extractBlock(reply.text, block) ?? '' : '';
}

/**
 * R91: the sheet body has exactly one source. A version imported from a file edit after confirmation
 * carries its text on the record (its source reply holds the delivery block, not the sheet); every
 * other version still comes from the writer's reply block. Untrimmed — callers trim for sending.
 */
export function sheetText(state: RoomState, sheet: { sourceSeq: number; text: string | null }, relay?: RelayState | null): string {
  return sheet.text ?? docText(state, sheet.sourceSeq, 'sheet', relay);
}

/**
 * The verification report's first line: 「结论：通过」 or 「结论：2 项不符」, then the failed items under
 * 「## 用例结果」 (lines containing 不符). Anything else is reported as unreadable, never as passed.
 */
export function parseVerdict(report: string): { passed: boolean | null; failures: string[]; headline: string } {
  const first = report.split('\n').map(l => l.trim()).find(Boolean) ?? '';
  const m = first.match(/^结论\s*[：:]\s*(通过|(\d+)\s*项不符)/);
  const failures: string[] = [];
  let inCases = false;
  for (const raw of report.split('\n')) {
    const line = raw.trim();
    if (/^#{1,6}\s/.test(line)) { inCases = /用例结果/.test(line); continue; }
    if (!inCases || !/不符/.test(line)) continue;
    const title = line.replace(/^[-*+]\s*/, '').replace(/^\d+(?:[.)、]\s*|\s+)/, '').split(/\s*[·：:]\s*(?:不符|不通过)/)[0].trim();
    if (title) failures.push(title);
  }
  if (!m) return { passed: null, failures, headline: '结论没有按格式写' };
  const passed = m[1] === '通过';
  const count = passed ? 0 : Number(m[2]);
  return { passed, failures, headline: passed ? '通过' : `${count} 项不符` };
}

/** §4.1/0.7: why no dispatch can start in this room now, whoever is picked (null: one can). */
export function relayUnavailable(state: RoomState): string | null {
  if (state.closed) return '房间已结束';
  if (state.finish) return state.finish.outcome === 'abandoned' ? '正在放弃房间' : '正在结束房间';
  if (!state.stage) return '还没写第一句话';
  // 0.7.1-r1 (R144): a recovered dispatch may still be running — the project stays held until its
  // stop is confirmed, so nothing new can start on it.
  if (openStops(state).some(s => s.detail.blocking === true && s.detail.recovery)) return '正在核对旧版本遗留的回合，确认前不能派活';
  const open = state.relays.find(r => !r.closed);
  if (open) return `派活 ${open.n} 还没结束，同一时间只能有一次派活`;
  return null;
}

/** §4.2: why a discussion participant cannot write the description or verify now (null: it can). */
export function relayRoleBlocker(state: RoomState, id: string): string | null {
  const p = participant(state, id);
  if (!p || p.removed || p.relayId) return '要选房间里的讨论参与者';
  if (p.dispatches.some(seq => state.dispatches[seq] && isOpenPhase(state.dispatches[seq].phase))) return `${p.label} 还有进行中的派活`;
  if (p.interruptPending) return `${p.label} 的中断还没确认`;
  if (openStops(state).some(s => s.reason === 'context_swap_failed' && s.detail.participant_id === id)) return `${p.label} 的上下文换新停住了`;
  return null;
}

/** 0.7: why this dispatch cannot start now (null: it can). `writer` may be null; so may `verifier` (0.10: a fresh session verifies). */
export function taskStartBlocker(state: RoomState, input: { writer: string | null; verifier: string | null }): string | null {
  const general = relayUnavailable(state);
  if (general) return general;
  for (const [role, id] of [['写说明的', input.writer], ['验收方', input.verifier]] as const) {
    if (id === null) continue;
    const blocked = relayRoleBlocker(state, id);
    if (blocked) return blocked.startsWith('要选') ? `${role}${blocked}` : `${role} ${blocked}`;
  }
  return null;
}

/**
 * 0.7.1 (Q4): the default verifier on a candidate list — the first usable candidate on a different
 * provider than the executor; when there is none, the first usable candidate at all; null when no
 * candidate is usable. The composer, the preview and task start all pick through this one rule.
 */
export function pickDefaultVerifier(candidates: readonly { id: string; provider: string; blocker?: string | null }[], executorProvider: string | null): string | null {
  const usable = candidates.filter(c => !c.blocker);
  return usable.find(c => c.provider !== executorProvider)?.id ?? usable[0]?.id ?? null;
}

/**
 * 0.7 (Q4): the default verifier — the first active discussion participant on a different provider
 * than the executor; when there is none, the first active participant of any provider; when the room
 * has no usable participant at all, null (the host must choose, or the dispatch is refused).
 * `usable` here means not removed, not a relay executor and not blocked for a relay role (0.7.1).
 */
export function defaultVerifier(state: RoomState, executorProvider: string, exclude: readonly string[] = []): string | null {
  const active = state.participants.filter(p => !p.removed && !p.relayId && !exclude.includes(p.participant_id));
  return pickDefaultVerifier(active.map(p => ({ id: p.participant_id, provider: p.provider, blocker: relayRoleBlocker(state, p.participant_id) })), executorProvider);
}

/**
 * 0.10 (R403): the default verifier — a session of this dispatch on the first provider of the
 * capability table that can be one (`providers.<id>.freshVerifier`, never an ACP one) and is not the
 * executor's, in the mode the table gives it (Codex `auto` runs the tests itself; Claude `default`
 * asks the host before each command — the plugin never answers for it), with the model and strength
 * of the room's first participant on that provider (none: the provider default). Null when there is
 * no such provider.
 */
export function freshVerifierSpec(state: RoomState, caps: CapabilityTable, executorProvider: string, n: number): VerifierSpec | null {
  const provider = Object.keys(caps.providers).find(id => caps.providers[id].freshVerifier && caps.providers[id].acp !== true && id !== executorProvider);
  if (!provider) return null;
  const mode = caps.providers[provider].freshVerifier!.mode;
  const cap = capabilityFor(caps, provider, mode);
  const userConfig = caps.userConfig[provider];
  const peer = state.participants.find(p => !p.removed && p.provider === provider);
  return {
    participant_id: `v${n}`, provider, model: peer?.configExpected.model ?? null, mode, thinking: peer?.configExpected.thinking ?? null,
    label: caps.providers[provider].label, write: cap.write, resume: cap.resume,
    env: { ...cap.env, ...(userConfig?.defaultSkip ? userConfig.env : {}) },
    ...(peer?.configUnchecked && (peer.configExpected.model !== null || peer.configExpected.thinking !== null) ? { unchecked: true } : {}),
  };
}

// ------------------------------------------------------------------ settle (0.7.1, F1/F2)

const SETTLE_STOP_REASONS = new Set(['outcome_unknown', 'send_failed', 'key_conflict']);

/**
 * 0.7.1: the mark that puts a dispatch into a task relay's settle set — interrupt intent persisted
 * (F1), a send whose outcome was never confirmed (F2: unknown without a host confirm; a same-id
 * resend the host asked for is let through instead), or a blocking send stop for its message id.
 */
export function settleMarked(state: RoomState, d: DispatchState): boolean {
  if (d.interruptRequested) return true;
  // Unknown only while it sits unknown: confirm_received confirms it, resend_same re-queues it —
  // both are the host letting it through, so neither stays marked once acted on.
  if (d.phase === 'unknown' && d.unknownSeen && !d.confirmed) return true;
  return openStops(state).some(x => SETTLE_STOP_REASONS.has(x.reason) && x.detail.messageId === d.messageId);
}

/** Open dispatches of the relay that still carry a settle mark. */
export function relaySettleWork(state: RoomState, relay: RelayState): DispatchState[] {
  return relay.dispatches.map(seq => state.dispatches[seq]).filter((d): d is DispatchState => Boolean(d) && isOpenPhase(d.phase) && settleMarked(state, d));
}

/**
 * 0.7.1: the relay owes a settle — an open dispatch still carries a mark, or a marked dispatch
 * already ended without the relay closing (a crash between the two writes). While this holds the
 * relay takes no new step, does not touch the project lock, and is not advanced after closure.
 */
export function relaySettlePending(state: RoomState, relay: RelayState): boolean {
  if (relay.flow !== 'task' || relay.closed) return false;
  return relay.dispatches.some(seq => {
    const d = state.dispatches[seq];
    return Boolean(d) && settleMarked(state, d);
  });
}

/**
 * 0.7 (Q1): the executor session a new dispatch may reuse — the newest closed task relay whose
 * executor has the same provider, model, mode and thinking strength (0.8) and whose session is
 * still usable (exists, not removed, not observed closed). Returns the participant id and the
 * relay it comes from.
 */
export function reusableExecutor(state: RoomState, spec: { provider: string; model: string | null; mode: string | null; thinking: string | null }): { participant: ParticipantState; fromRelay: RelayState } | null {
  for (const relay of [...state.relays].reverse()) {
    if (relay.flow !== 'task' || !relay.closed) continue;
    const p = state.executors.find(x => x.participant_id === relay.executorId);
    if (!p || p.removed || !p.agentId || p.closedObserved) continue;
    if (p.provider === spec.provider && p.model === spec.model && p.mode === spec.mode && (p.thinking ?? null) === spec.thinking) return { participant: p, fromRelay: relay };
  }
  return null;
}

// ------------------------------------------------------------------ task packages (0.7)

function relayHeader(state: RoomState, relay: RelayState, what: string, participantId: string | null): string {
  const settings = contextSettings(state);
  const who = participantId ? (settings.scrub ? `你是${aliasOf(state, participantId)}` : `你是 ${participant(state, participantId)?.label ?? participantId}`) : '你是这次派活的执行方';
  const noun = relay.flow === 'task' ? `派活 ${relay.n}` : `实施接力 ${relay.n}`;
  const lines = [`【讨论室 · ${state.shortName} · ${noun} · ${what}】${who}。`];
  if (participantId && state.focus?.text) lines.push(`当前焦点：${state.focus.text}`);
  return lines.join('\n');
}

/** The implement host message of a task relay. */
export function taskHostMessage(state: RoomState, relay: RelayState) {
  return relay.hostSeq === null ? null : state.hostMessages.find(m => m.seq === relay.hostSeq) ?? null;
}

/**
 * 「【派活】…」 + the quoted entries, shared by the executor and verifier packages. 0.10 (R402): a
 * session that already received a quoted entry (`held`) is not given it again.
 */
function taskBody(state: RoomState, relay: RelayState, held: Holdings | null = null): { parts: string[]; quotedSeqs: number[] } {
  const parts: string[] = [];
  const host = taskHostMessage(state, relay);
  if (host) parts.push(`【派活】${renderMentions(state, host.text, 'package').trim()}`);
  const entries = conversationEntries(state);
  const quoted = relay.quoteSeqs.map(seq => entries.find(e => e.seq === seq)).filter((e): e is NonNullable<typeof e> => Boolean(e) && !held?.delivered.has(e!.seq)).sort((a, b) => a.seq - b.seq);
  if (quoted.length) parts.push(`【引用的对话】\n${quoted.map(e => entryLine(state, e, { limit: null }).line).join('\n\n')}`);
  return { parts, quotedSeqs: quoted.map(e => e.seq) };
}

/** The written task description (派活-<n>\任务说明.md came from a `sheet` artifact). */
export function taskSpecText(state: RoomState, relay: RelayState): string | null {
  const spec = relay.sheets.at(-1);
  return spec ? sheetText(state, spec, relay).trim() : null;
}

export interface TaskSpecRequest {
  state: RoomState;
  relay: RelayState;
  snapshot: BatchSnapshot;
  /** templates/roles/task-writer.md, rendered. */
  prompt: string;
  /** 0.10 (R401): templates/roles/talker.md — the room rules, for an opening that is due and not in the system prompt. */
  talker?: string;
  /** 0.10 (R401): the writer's session has the room rules as its system prompt (default: its participant_created says). */
  systemPrompt?: boolean;
  pendingRebuild?: boolean;
  skipSummary?: boolean;
}

/** 0.10 (R401): the one line a session that already has the writer requirements gets instead of them. */
export const WRITER_AGAIN = '按之前的写说明要求写一份任务说明。';

/**
 * 0.10 (R401–R403): whether this session already holds the requirements of a role as text — a package
 * that carried them (context.role_rules) was accepted by the participant's current session, and that
 * session has not compacted its history since, nor (r1, W4) did the host ask to give its opening again.
 * Rules given in a system prompt are not counted here.
 */
export function roleRulesHeld(state: RoomState, participantId: string, role: RoleRules): boolean {
  const p = participant(state, participantId);
  if (!p?.agentId) return false;
  const since = Math.max(p.compactions.filter(c => c.agentId === p.agentId || c.agentId === null).at(-1)?.seq ?? 0, p.regiveSeq ?? 0);
  return p.dispatches.some(seq => {
    const d = state.dispatches[seq];
    return Boolean(d) && seq > since && d.context?.role_rules === role && d.acceptedRecorded && d.phase !== 'superseded' && d.agentId === p.agentId;
  });
}

/** 0.10 (R401): every constraint in force, verbatim and numbered — the writer's package restates them each time. */
export function restatedConstraints(state: RoomState, pins: readonly PinState[]): string | null {
  if (!pins.length) return null;
  return ['【请遵守的约束】以下是房间里现在生效的约束：', ...briefConstraints(state, pins)].join('\n');
}

/**
 * Write the task description, in the writer's own session. 0.10 (R401): built by the discussion rules
 * (the opening when due, only what it has not seen, withheld entries never) under the 派活 header;
 * then the requirements — once per session, one line afterwards — the constraints in force restated,
 * the dispatch message and the quoted entries (these count as given and are never caught up).
 */
export function specPackage(req: TaskSpecRequest): SayOutcome {
  const { state, relay } = req;
  const writer = relay.writer!;
  const host = taskHostMessage(state, relay);
  const entries = conversationEntries(state);
  const quoted = relay.quoteSeqs.map(seq => entries.find(e => e.seq === seq)).filter((e): e is NonNullable<typeof e> => Boolean(e)).sort((a, b) => a.seq - b.seq);
  const limit = contextSettings(state).quote_chars;
  const opening = openingPin(state);
  const tailPins = req.snapshot.pins.map(r => state.pins.find(p => p.id === r.pin_id)).filter((p): p is PinState => Boolean(p) && p!.id !== opening?.id).sort((a, b) => a.sourceSeq - b.sourceSeq);
  const rules = roleRulesHeld(state, writer, 'writer') ? null : req.prompt.trim() || null;
  const tail = [
    restatedConstraints(state, tailPins),
    host ? `【派活】${renderMentions(state, host.text, 'package').trim()}` : null,
    quoted.length ? ['【引用的对话】', ...quoted.map(e => threadLine(state, e, limit).line)].join('\n') : null,
    `【当前任务】${rules ?? WRITER_AGAIN}`,
  ].filter((x): x is string => Boolean(x));
  return sayPackage({
    state, participantId: writer, snapshot: req.snapshot, task: req.talker ?? '', pendingRebuild: req.pendingRebuild, systemPrompt: req.systemPrompt,
    batch: { hostSeq: 0, mode: 'auto', quoteSeqs: [], ordinal: 0, skipSummary: req.skipSummary },
    relay: { title: `派活 ${relay.n} · 写任务说明`, basisSeqs: [...(relay.hostSeq === null ? [] : [relay.hostSeq]), ...quoted.map(e => e.seq)], tail, tailPins, roleRules: rules ? 'writer' : null },
  });
}

/** R130/D5: pins for executor and verifier packages — every active pin except the opening one. */
function taskPins(state: RoomState): PinState[] {
  const opening = openingPin(state);
  return activePins(state).filter(p => p.id !== opening?.id);
}

function relayContext(state: RoomState, participantId: string, text: string, quotedSeqs: number[], pins: readonly PinState[], changes: DispatchContext['pin_changes']): DispatchContext {
  return {
    mode: 'relay', pins: pins.map(p => ({ pin_id: p.id, version: p.version })), pin_changes: changes,
    summary: null, summary_correction_from: null, raw: [], quote: quotedSeqs.map(seq => ({ seq, excerpt: null })), omitted: [], chars: text.length,
  };
}

/** 0.10 (R402): the line a session that already has the executor requirements gets instead of them. */
export const EXECUTE_AGAIN = '按执行要求实施这次派活，完成后在回复里交回交付说明。';

/** 0.10 (R402/R403): how the role requirements reach a relay session. */
export interface RoleInput {
  /** The requirements text (templates/roles/task-executor.md or task-verifier.md, rendered). */
  prompt: string;
  /** The session has them as its system prompt — or will, when it is created for this package. */
  rulesInSession: boolean;
  /** 0.10 (R405): the project instruction files this session is to be pointed at (found now, its provider's own ones left out). */
  docs?: ProjectDocs | null;
}

/** 0.10 (R405): the instruction files the session was last pointed at (the latest accepted package that named them). */
function heldDocs(state: RoomState, participantId: string): string[] | null {
  const p = participant(state, participantId);
  if (!p?.agentId) return null;
  const given = p.dispatches.map(seq => state.dispatches[seq]).filter(d => d && d.acceptedRecorded && d.phase !== 'superseded' && d.agentId === p.agentId && Array.isArray(d.context?.project_docs));
  return given.at(-1)?.context?.project_docs ?? null;
}

/** 0.10 (R405): the docs to give now — none found, or the same set this session already has, gives none. */
function docsToGive(state: RoomState, participantId: string, docs: ProjectDocs | null | undefined, opening: boolean): ProjectDocs | null {
  if (!docs?.files.length) return null;
  return opening || !sameDocs(heldDocs(state, participantId), docs.files) ? docs : null;
}

/**
 * 0.10 (R402): whether a session still has what its first package gave — it accepted a package, and
 * (r1, W2) its CLI has not compacted its history since. Otherwise the next package opens it again.
 */
export function sessionOpened(state: RoomState, participantId: string): boolean {
  const p = participant(state, participantId);
  if (!p?.agentId) return false;
  const since = p.compactions.filter(c => c.agentId === p.agentId || c.agentId === null).at(-1)?.seq ?? 0;
  return p.dispatches.some(seq => { const d = state.dispatches[seq]; return Boolean(d) && seq > since && d.acceptedRecorded && d.phase !== 'superseded' && d.agentId === p.agentId; });
}

/**
 * Execute, in the executor's own session: the dispatch message, the quoted entries, the task
 * description when one was written, the constraints, the project directory. No other discussion.
 * 0.10 (R402): a session gets the constraints, the project directory and the requirements (unless they
 * are its system prompt) once — in the first package it accepts. A reused session gets only what is
 * new: the dispatch, quotes it has not seen, the task description, constraint changes said once.
 * r1 (W2): a reused session whose CLI compacted its history since gets it all again, like a new one.
 */
export function taskExecutePackage(state: RoomState, relay: RelayState, role: RoleInput): { text: string; context: DispatchContext } {
  const pid = relay.executorId;
  const p = participant(state, pid);
  const opening = !sessionOpened(state, pid);
  const held = holdings(state, pid, { agentId: p?.agentId ?? null });
  const { parts, quotedSeqs } = taskBody(state, relay, opening ? null : held);
  const spec = taskSpecText(state, relay);
  const pins = taskPins(state);
  const change = opening ? null : threadChanges(state, held, pins, true);
  const rules = role.rulesInSession || (!opening && roleRulesHeld(state, pid, 'executor')) ? null : role.prompt.trim() || null;
  const docs = docsToGive(state, pid, role.docs, opening);
  const all = [
    relayHeader(state, relay, '执行', null),
    ...parts,
    spec ? `【任务说明】\n${spec}` : null,
    opening ? constraintsPart(state, pins) : change?.text ?? null,
    opening ? `【项目目录】${state.projectDir}` : null,
    projectDocsPart(docs),
    `【当前任务】${rules ?? EXECUTE_AGAIN}`,
  ].filter((x): x is string => Boolean(x));
  const text = all.join('\n\n');
  const context = relayContext(state, pid, text, quotedSeqs, opening ? pins : change?.pins ?? [], change?.changes ?? []);
  if (rules) context.role_rules = 'executor';
  if (docs) context.project_docs = docs.files;
  return { text, context };
}

/** What the executor changed: the state before it started against the state before verification. */
export function relayDiff(relay: RelayState, round = relayRound(relay)): StateDiff {
  const before = relay.codeStates.find(c => c.phase === 'execute_before')?.state ?? null;
  const after = [...relay.codeStates].reverse().find(c => c.phase === 'verify_before' && c.round === round)?.state ?? null;
  return diffCodeStates(before, after);
}

/** R54: files that changed while the verifier was working (verify_before vs verify_after of one round). */
export function verifyDuringDiff(relay: RelayState, round = relayRound(relay)): StateDiff {
  const before = relay.codeStates.find(c => c.phase === 'verify_before' && c.round === round)?.state ?? null;
  const after = [...relay.codeStates].reverse().find(c => c.phase === 'verify_after' && c.round === round)?.state ?? null;
  return diffCodeStates(before, after);
}

export const VERIFY_DURING_MAX = 5;

const VERIFY_INCOMPARABLE: Record<NotComparable, string> = {
  missing: '缺少验收前或验收后的项目状态',
  kind: '两次采集的项目类型不同',
  truncated: '采集不完整',
  history: '两次采集之间的提交历史对不上',
};

export type VerifyDuringNotice =
  | { kind: 'none' }
  | { kind: 'changed'; text: string; changes: StateChange[]; extra: number }
  | { kind: 'incomparable'; text: string; reason: NotComparable };

/** R54: a line under the changed-files list. No capture yet → nothing; no difference → nothing. */
export function verifyDuringNotice(relay: RelayState, round = relayRound(relay)): VerifyDuringNotice {
  const before = relay.codeStates.find(c => c.phase === 'verify_before' && c.round === round)?.state ?? null;
  const after = [...relay.codeStates].reverse().find(c => c.phase === 'verify_after' && c.round === round)?.state ?? null;
  // Before the verifier has finished there is nothing to report yet. Once `verify_after` exists,
  // however, a missing `verify_before` is itself the not-comparable condition R54 asks us to show.
  if (!after) return { kind: 'none' };
  const diff = diffCodeStates(before, after);
  if (!diff.comparable) {
    return { kind: 'incomparable', text: `验收前后没法比较：${VERIFY_INCOMPARABLE[diff.reason ?? 'missing']}`, reason: diff.reason ?? 'missing' };
  }
  // R95: no worktree change but a commit in between is still a change the host should see.
  if (!diff.changes.length && !diff.headChanged) return { kind: 'none' };
  if (!diff.changes.length) return { kind: 'changed', text: '验收期间项目有新提交', changes: [], extra: 0 };
  const extra = Math.max(0, diff.changes.length - VERIFY_DURING_MAX);
  const shown = diff.changes.slice(0, VERIFY_DURING_MAX).map(c => c.path);
  const list = extra ? `${shown.join('、')} 等 ${extra} 个` : shown.join('、');
  return { kind: 'changed', text: `验收期间项目又有改动：${list}`, changes: diff.changes, extra };
}

/** 0.10 (R403): the line a verifier session that has its requirements (system prompt) gets instead of them. */
export const VERIFY_AGAIN = '按验收要求独立验收这次交付，在回复里交回验收报告。';

/**
 * Verify: the dispatch message and its quoted entries, the task description when there is one, the
 * delivery note in full, the project diff, the requirements. No other discussion is supplemented.
 * 0.10 (R403): a dispatch's own verifier session (the default) gets it all in one package — the
 * constraints in force, the requirements only when they are not its system prompt. A discussion
 * participant verifying (the host's pick, and every older dispatch) holds the constraints already:
 * its package says only what changed since. r1 (W4): it gets the requirements once per session
 * generation too (role_rules 'verifier'), again after a new session, a compaction or 「重给」.
 */
export function taskVerifyPackage(state: RoomState, relay: RelayState, role: RoleInput): { text: string; context: DispatchContext } {
  const pins = taskPins(state);
  const fresh = relay.verifierSession === 'fresh';
  const { parts, quotedSeqs } = taskBody(state, relay);
  const spec = taskSpecText(state, relay);
  const delivery = relay.deliveries.at(-1)!;
  const round = delivery.round;
  let constraints: string | null;
  let given: readonly PinState[];
  let changes: DispatchContext['pin_changes'] = [];
  if (fresh) {
    constraints = constraintsPart(state, pins);
    given = pins;
  } else {
    // The opening pin is never in a task package, so its revocation is not reported here either —
    // the verifier's next discussion package still tells it (the change stays unrecorded).
    const opening = openingPin(state);
    const held = holdings(state, relay.verifier);
    const change = threadChanges(state, { ...held, pins: new Map([...held.pins].filter(([id]) => id !== opening?.id)) }, pins, true);
    constraints = change.text;
    given = change.pins;
    changes = change.changes;
  }
  // A participant's system prompt is the talker rules, never these: only what its session was given counts.
  const rules = (fresh ? role.rulesInSession : roleRulesHeld(state, relay.verifier, 'verifier')) ? null : role.prompt.trim() || null;
  const docs = docsToGive(state, relay.verifier, role.docs, fresh);
  const all = [
    fresh ? `【讨论室 · ${state.shortName} · 派活 ${relay.n} · 验收】你是这次派活的验收方。` : relayHeader(state, relay, '验收', relay.verifier),
    constraints,
    ...parts,
    spec ? `【任务说明】\n${spec}` : null,
    `【交付说明】\n${docText(state, delivery.sourceSeq, 'execute', relay).trim()}`,
    `【项目前后差异】执行方开工前到交付时：\n${diffLines(relayDiff(relay, round)).map(l => `- ${l}`).join('\n')}`,
    projectDocsPart(docs),
    `【当前任务】${rules ?? VERIFY_AGAIN}`,
  ].filter((x): x is string => Boolean(x));
  const text = all.join('\n\n');
  const context = relayContext(state, relay.verifier, text, quotedSeqs, given, changes);
  if (rules) context.role_rules = 'verifier';
  if (docs) context.project_docs = docs.files;
  return { text, context };
}

export function sheetMissing(relay: RelayState, text: string): string[] {
  return missingSections(text, relay.sheetSections);
}

// ------------------------------------------------------------------ milestones

/**
 * 0.7: the closing node of a task relay — who executed, who verified, the result, the file count.
 * e.g. 「派活 1：Codex 执行，Claude 验收，验收通过，改动 2 个文件」.
 */
/** R129: the executor never started — no execute dispatch was ever accepted and none went out
 *  with unknown delivery (unknown may have started, so it keeps the file-comparison wording). */
export function executorNeverStarted(state: RoomState, relay: RelayState): boolean {
  const exec = relay.dispatches.map(seq => state.dispatches[seq]).filter((d): d is DispatchState => Boolean(d) && d.relayStep === 'execute');
  return exec.every(d => d.acceptedAt === null && !d.unknownSeen);
}

export function taskClosedNode(state: RoomState, relay: RelayState, closing?: { outcome: string; reason?: string; verdict?: { passed: boolean | null; failures: number } | null }): string {
  const closed = closing ?? relay.closed;
  const label = (id: string | null) => (id ? participant(state, id)?.label ?? id : null);
  const executor = label(relay.executorId) ?? relay.executorId;
  const verifier = label(relay.verifier) ?? relay.verifier;
  const writer = relay.writer ? label(relay.writer) : null;
  const roles = `${writer ? `${writer} 写说明，` : ''}${executor} 执行，${verifier} 验收`;
  const result = !closed ? '进行中'
    : closed.outcome === 'completed'
      ? closed.verdict?.passed === true ? '验收通过'
        : closed.verdict?.passed === false ? `验收 ${closed.verdict.failures} 项不符`
          : '验收结论不明'
      : closed.outcome === 'failed' ? `失败${closed.reason ? `：${closed.reason}` : ''}`
        : closed.outcome === 'interrupted' ? `中断${closed.reason ? `：${closed.reason}` : ''}`
          : `结束${closed.reason ? `：${closed.reason}` : ''}`;
  const diff = relayDiff(relay);
  const files = executorNeverStarted(state, relay) ? '执行方没有开始' : diff.comparable ? `改动 ${diff.changes.length} 个文件` : '改动的文件无法比较';
  return `派活 ${relay.n}：${roles}，${result}，${files}`;
}

// ------------------------------------------------------------------ legacy view support

/** The open stop of a relay that needs the host (legacy relays only — a task relay never writes one). */
export function relayProblem(state: RoomState, relay: RelayState) {
  return [...state.stops].reverse().find(x => x.cleared === null && x.detail.relay_id === relay.id && x.detail.blocking !== false) ?? null;
}
