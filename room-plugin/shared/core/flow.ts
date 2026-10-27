// Decisions that do not need IO: participant status, guards and
// the host actions allowed at the current stop point. The server engine and the UI
// both use these, so a button the UI enables is one the server accepts.
import type { CapabilityTable, StageDef, TemplateDef } from './templates.ts';
import { clocks, currentDispatch, isOpenPhase, RECORDER_ID, sessions, type DispatchState, type ParticipantState, type RoomState } from './state.ts';
import { askCount, conversationEntries, currentSummary, latestBoundary, openStops } from './context.ts';

export type LiveStatus = 'initializing' | 'idle' | 'running' | 'error' | 'closed' | 'missing' | 'unknown';

export type ParticipantStatus =
  | 'not_created' | 'idle' | 'running' | 'permission' | 'closed' | 'closed_rebuild' | 'skipped' | 'failed' | 'removed' | 'queued' | 'unknown_delivery' | 'archived';

export const STATUS_LABEL: Record<ParticipantStatus, string> = {
  not_created: '未创建', idle: '空闲', running: '运行中', permission: '等权限', closed: '已关闭 · 待重开', closed_rebuild: '已关闭 · 待重建',
  skipped: '超时跳过', failed: '失败', removed: '移出', queued: '待送达', unknown_delivery: '派活待核对', archived: '已归档',
};

export const CONTEXT_SWAP_CONTINUE_LABEL = '这回合先用旧会话';
export const contextSwapFailedMessage = (participant: string, reason: string) => `${participant} 的上下文换新停住了：摘要更新失败（${reason}）。可以重试；或这回合先用旧会话，下回合结束后会再试换新；或结束房间。`;
export const contextSwapContinuedMessage = (participant: string) => `${participant} 这回合先用旧会话，下回合结束后再试换新`;

/**
 * R56: skip-user-instructions sessions whose provider loses env on native resume. 0.9 (R243): an
 * archived session counts too — Paseo retrieves it without the env (agent-manager.js:730), so the
 * room opens a new session with a rebuild instead of retrieving the old one.
 */
export function shouldKeepUserConfig(p: ParticipantState, caps: CapabilityTable | null, live?: LiveStatus): boolean {
  if (!p.userConfig?.skipUserInstructions) return false;
  if (caps?.userConfig[p.provider]?.nativeResumeKeepsEnv !== false) return false;
  return p.closedInGeneration || p.reopenedNatively || p.archived || live === 'closed';
}

export function participantStatus(state: RoomState, p: ParticipantState, live: LiveStatus | undefined, rebuildOnClose?: boolean): ParticipantStatus {
  if (p.removed) return 'removed';
  const d = currentDispatch(state, p.participant_id);
  if (d?.phase === 'waiting') return 'permission';
  if (d?.phase === 'accepted') return 'running';
  if (d?.phase === 'unknown') return 'unknown_delivery';
  if (d?.phase === 'queued') return 'queued';
  if (!p.agentId) return 'not_created';
  // 0.8 (R206): an archived session is its own status — a normal send retrieves it (S9).
  if (p.archived) return 'archived';
  const closed = live === 'closed' || (live === undefined && p.closedObserved);
  if (closed) return (rebuildOnClose ?? p.resume === 'rebuild') ? 'closed_rebuild' : 'closed';
  if (d?.phase === 'skipped') return 'skipped';
  if (d?.phase === 'failed') return 'failed';
  if (live === 'running') return 'running';
  return 'idle';
}

export function stageByAction(template: TemplateDef, action: StageDef['action'], index = 0): StageDef {
  return template.stages.filter(s => s.action === action)[index];
}

/** Rough token estimate for a turn whose provider reported nothing: about two characters per token for mixed Chinese text. */
export function estimateTokens(sent: string, received: string): number {
  return Math.ceil((sent.length + received.length) / 2);
}

export interface ActionView {
  id: string;
  label: string;
  enabled: boolean;
  reason: string | null;
  kind: 'primary' | 'secondary' | 'danger';
  needs?: 'text' | 'targets' | 'ack' | 'note';
}

function act(id: string, label: string, enabled = true, reason: string | null = null, kind: ActionView['kind'] = 'secondary', needs?: ActionView['needs']): ActionView {
  return { id, label, enabled, reason: enabled ? null : reason, kind, needs };
}

export function canonicalProjectKeyInput(dir: string): string {
  return dir.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

// ------------------------------------------------------------------ the one room (room-1)

export interface RoomGuardView {
  asks: { used: number; limit: number };
  tokens: { reported: number; estimated: number; unknownTurns: number; limit: number; reliable: boolean; total: number; participants: number; recorder: number };
  calls: { participants: number; recorder: number; relay: number; total: number };
  turn: { participantId: string; runMs: number; waitMs: number; limitMs: number | null } | null;
}

/** The turn limit of a dispatch: a relay step has its own (§4.7), everything else the discussion turn. */
export function turnLimit(state: RoomState, d: DispatchState): number {
  const g = state.settings.guards;
  if (d.relayStep === 'sheet') return g.sheet_turn_ms;
  if (d.relayStep === 'execute') return g.implement_turn_ms;
  if (d.relayStep === 'verify') return g.verify_turn_ms;
  return g.discussion_turn_ms;
}

export function roomGuards(state: RoomState, now: string): RoomGuardView {
  const all = sessions(state);
  const reported = all.reduce((a, p) => a + p.tokens, 0);
  const estimated = all.reduce((a, p) => a + p.tokensEstimated, 0);
  const unknownTurns = all.reduce((a, p) => a + p.usageUnknownTurns, 0);
  const recorderTokens = state.recorder ? state.recorder.tokens + state.recorder.tokensEstimated : 0;
  const dispatches = Object.values(state.dispatches).filter(d => d.phase !== 'superseded');
  const recorderCalls = dispatches.filter(d => d.participantId === RECORDER_ID).length;
  const relayCalls = dispatches.filter(d => d.relayId !== null).length;
  let turn: RoomGuardView['turn'] = null;
  for (const p of all) {
    const d = currentDispatch(state, p.participant_id);
    if (!d || !isOpenPhase(d.phase)) continue;
    const c = clocks(d, now);
    if (!turn || c.runMs > turn.runMs) turn = { participantId: p.participant_id, runMs: c.runMs, waitMs: c.waitMs, limitMs: turnLimit(state, d) };
  }
  return {
    asks: { used: askCount(state), limit: state.settings.guards.ask_limit ?? 30 },
    tokens: { reported, estimated, unknownTurns, limit: state.settings.guards.token_budget, reliable: unknownTurns === 0, total: reported + estimated, participants: reported + estimated - recorderTokens, recorder: recorderTokens },
    calls: { participants: dispatches.length - recorderCalls - relayCalls, recorder: recorderCalls, relay: relayCalls, total: dispatches.length },
    turn,
  };
}

export function tokensExceeded(state: RoomState): boolean {
  return sessions(state).reduce((a, p) => a + p.tokens + p.tokensEstimated, 0) >= state.settings.guards.token_budget;
}

/** 0.9 (R236): a room override wins; otherwise 60% of a known native window; an unknown window 200k. */
export function contextSwapThreshold(state: RoomState, p: ParticipantState): number {
  const override = state.settings.guards.context_swap_tokens;
  if (typeof override === 'number') return override;
  return p.contextMaxTokens === null ? 200_000 : Math.max(1, Math.floor(p.contextMaxTokens * 0.6));
}

/**
 * 0.9 (R236): after 「先继续聊」 the next suggestion waits for another 10 points of the window; an
 * unknown window counts as threshold / 0.6 (the threshold is 60% of it).
 */
export function contextSwapStep(state: RoomState, p: ParticipantState): number {
  const window = p.contextMaxTokens ?? contextSwapThreshold(state, p) / 0.6;
  return Math.max(1, Math.floor(window * 0.1));
}

/**
 * 0.9 (R236): whether the room should ask about a new session for this participant now — over the
 * threshold, no suggestion open, not approved yet, and past the deferral step when the host chose to
 * carry on. Estimated usage counts the same way.
 */
export function contextSwapDue(state: RoomState, p: ParticipantState): boolean {
  if (p.removed || p.relayId || p.contextUsedTokens === null) return false;
  if (p.swapApprovedSeq > p.generationSeq) return false;
  // A session is judged once it has answered the host in this generation — its rebuild alone does not
  // count, or a threshold below a fresh session's baseline would ask again right after the swap (as 0.8's
  // automatic swap waited for a turn after the rotation).
  const answered = p.dispatches.some(seq => seq > p.generationSeq && state.dispatches[seq]?.kind === 'say' && state.dispatches[seq]?.phase === 'completed')
    || state.nativeTurns.some(n => n.participantId === p.participant_id && n.seq > p.generationSeq);
  if (!answered) return false;
  if (p.contextUsedTokens < contextSwapThreshold(state, p)) return false;
  if (state.stops.some(x => x.reason === 'context_swap_suggested' && x.cleared === null && x.detail.participant_id === p.participant_id)) return false;
  return p.swapDeferredTokens === null || p.contextUsedTokens >= p.swapDeferredTokens + contextSwapStep(state, p);
}

export function openCompact(state: RoomState): DispatchState | null {
  return Object.values(state.dispatches).find(d => d.kind === 'compact' && isOpenPhase(d.phase)) ?? null;
}

/** Why a new question cannot be asked at all right now (null: it can). Per-participant reasons come from sayBlocker. */
export function sayUnavailable(state: RoomState): string | null {
  if (state.closed) return '房间已结束';
  if (state.finish) return state.finish.outcome === 'abandoned' ? '正在放弃房间' : '正在结束房间';
  if (!state.stage) return '还没写第一句话';
  if (openStops(state).some(s => s.reason === 'project_missing')) return '项目目录不存在，恢复之前不能提问';
  if (askCount(state) >= (state.settings.guards.ask_limit ?? 30)) return `提问已到上限 ${state.settings.guards.ask_limit} 次，提高上限后才能继续`;
  if (tokensExceeded(state)) return `token 已到上限 ${state.settings.guards.token_budget}，提高预算后才能继续`;
  return null;
}

/** R17: why「现在更新」cannot run (null: it can). */
export function summaryUpdateUnavailable(state: RoomState): string | null {
  if (state.closed) return '房间已结束';
  if (!state.recorder || state.recorder.removed) return '记录员不可用';
  if (openCompact(state)) return '记录员正在写摘要';
  if (latestBoundary(state) !== null) return null;
  const through = currentSummary(state)?.throughSeq ?? 0;
  const pending = conversationEntries(state).some(e => e.seq > through);
  return pending ? '还有提问没有答完，摘要只能写到已经答完的地方' : '没有新的对话可以写进摘要';
}

/** Everything the host may do in the one room, with the reason when an action is not available now. */
export function roomActions(state: RoomState): ActionView[] {
  if (state.closed) {
    const retry = Boolean(state.conclusionExport?.error);
    return [
      act('export_conclusion', '再导出一次', retry, retry ? null : '结论已经导出到项目，或这个房间不用导出'),
      act('export', '重新生成 room.md', true),
    ];
  }
  const say = sayUnavailable(state);
  const summary = currentSummary(state);
  const update = summaryUpdateUnavailable(state);
  const unfrozen = state.batches.some(b => !b.frozen && !b.withdrawn);
  return [
    act('say', '发送', say === null, say, 'primary', 'targets'),
    // 0.9 (R233): the default recipient; the engine checks the participant.
    act('set_target', '设为当前', !state.finish, state.finish?.outcome === 'abandoned' ? '正在放弃房间' : '正在结束房间'),
    // 0.9 (R234): keep chosen entries away from one participant for good.
    act('withhold', '不附带', !state.finish, state.finish?.outcome === 'abandoned' ? '正在放弃房间' : '正在结束房间'),
    // 0.10 (R407): the next package gives this participant its opening again (room line, constraints).
    act('regive_intro', '重给开场信息', !state.finish, state.finish?.outcome === 'abandoned' ? '正在放弃房间' : '正在结束房间'),
    act('cc', '抄送', !state.finish, state.finish?.outcome === 'abandoned' ? '正在放弃房间' : '正在结束房间', 'secondary', 'targets'),
    act('pin', '钉住', true), act('unpin', '撤销钉住', state.pins.some(p => p.status === 'active'), '没有有效的钉住'),
    act('replace_pin', '用这条替代…', state.pins.some(p => p.status === 'active'), '没有有效的钉住'),
    act('focus', '设置焦点', true),
    act('mark_final', '标为最终版本', true), act('unmark_final', '取消最终版本', state.finals.some(f => f.unmarkedSeq === null), '没有标记过的最终版本'),
    act('summary_update', '现在更新', update === null, update),
    act('summary_correct', '更正摘要', Boolean(summary), '还没有摘要', 'secondary', 'note'),
    act('summary_write', '手写摘要', true, null, 'secondary', 'text'), act('summary_retry', '重试一次', true), act('summary_skip', '这次不更新摘要', true),
    act('context_swap_retry', '重试换新', true), act('context_swap_continue', CONTEXT_SWAP_CONTINUE_LABEL, true),
    // 0.9 (R236): the two answers to a swap suggestion.
    act('context_swap_defer', '先继续聊', true), act('context_swap_now', '换新会话，用摘要接上', true),
    // 0.8 (R203): per-session config — intent only; the two stop actions resolve a failed alignment.
    act('participant_config', '改配置', !state.finish, state.finish?.outcome === 'abandoned' ? '正在放弃房间' : '正在结束房间'),
    act('config_apply_retry', '重试', true), act('config_apply_revert', '改回原来的配置', true),
    // 0.10 r1 (W3): a session that could not be created three times in a row is tried again on the host's word.
    act('create_retry', '重试', true),
    act('withdraw', '撤回这次提问', unfrozen, '没有在等待中的提问'),
    act('raise_limit', '提高上限', true, null, 'secondary', 'note'),
    act('interrupt', '中断', true, null, 'danger'), act('confirm_interrupt', '已确认，继续', true, null, 'primary'),
    act('confirm_received', '已收到，继续等', true), act('resend_same', '未收到，按原编号重发', true),
    act('remove_participant', '移出该参与者', true, null, 'danger'), act('rebuild_participant', '重建上下文', true),
    act('ack_notice', '知道了', true),
    act('finish', '结束房间', !state.finish, state.finish?.outcome === 'abandoned' ? '正在放弃房间' : '正在结束房间', 'danger', 'note'), act('abandon', '放弃房间', !state.finish, state.finish?.outcome === 'abandoned' ? '正在放弃房间' : '正在结束房间', 'danger'),
    act('export', '重新生成 room.md', true),
  ];
}
