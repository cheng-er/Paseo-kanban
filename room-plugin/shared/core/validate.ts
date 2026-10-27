// Record validation used by tools/validate-record.mjs, the smoke check and the tests.
import { EVENT_NAMES, REQUIRED_FIELDS, SCHEMA_VERSION, type RoomEvent, type EventName } from './record.ts';
import { checkControllerEvent, DISPATCH_STEPS } from './controller.ts';
import { configEquals, dispatchByMessageId, isOpenPhase, participant, reduce, sessions, structuredCloneEvent, type DispatchState, type RoomState } from './state.ts';
import { batchBoundaries, conversationEntries, currentSummary, isOwn, missingRecipients, openStops } from './context.ts';

export interface ValidationIssue { seq: number | null; line: number; message: string }

const PER_MESSAGE_AFTER_QUEUE = new Set<EventName>(['dispatch_accepted', 'dispatch_unknown', 'dispatch_resent', 'dispatch_confirmed', 'dispatch_superseded', 'turn_completed', 'turn_failed', 'turn_canceled', 'skipped', 'delivered']);
const TERMINAL = new Set<EventName>(['turn_completed', 'turn_failed', 'turn_canceled', 'skipped', 'dispatch_superseded']);
const AFTER_CLOSE_ALLOWED = new Set<EventName>(['lock_released', 'artifact_written', 'stop_cleared', 'conclusion_exported', 'conclusion_export_failed', 'room_reopened', 'sessions_archived']);
/**
 * 0.7.1-r1 (R144): an earlier version could write room_closed while a task relay still owed a
 * confirmed stop. The repair finishes that close on the closed room and tags every line it adds
 * with `recovery`. 0.7.1-r2 (R149): the tag is provenance, not authorization — a tagged line after
 * room_closed must answer an anomaly the record actually carries, checked against the state folded
 * so far (recoveryDebt below).
 */
const RECOVERY_TAG = '0.7.1-r1';
const RECOVERY_EVENTS = new Set<EventName>(['turn_canceled', 'interrupt_requested', 'interrupt_confirmed', 'relay_node', 'relay_closed', 'stop', 'stop_cleared', 'lock_released', 'artifact_written', 'conclusion_exported', 'conclusion_export_failed', 'sessions_archived']);

/**
 * 0.7.1-r2 (R149), strengthened in r3 (R154): whether the state folded so far owes the work this
 * tagged event performs — the tag is provenance, not authorization. Each event kind must answer
 * a specific anomaly the record carries: a still-open dispatch, an outstanding interrupt, an
 * unclosed relay, a held lock, a standing stop, or a conclusion the current close cycle never
 * wrote — and it must name the actual target of that anomaly: the participant/session the
 * dispatch belongs to, the relay the lock belongs to. Close-order is causal too: a node, a lock
 * release and a relay close are legal only once every turn of that relay is confirmed-ended and
 * the preceding steps have landed.
 */
function recoveryDebt(s: RoomState | null, e: RoomEvent, prior: readonly RoomEvent[]): boolean {
  if (!s) return false;
  const raw = (e as { detail?: unknown }).detail;
  const detail = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const openOnRelay = (relayId: string) => Object.values(s.dispatches).some(d => d.relayId === relayId && isOpenPhase(d.phase));
  // The agent id a recovery line may legitimately name for this dispatch's participant: the
  // live session, or any earlier session the participant had (rebuilds/rotations keep history).
  const agentMatches = (d: DispatchState, agentId: string | null | undefined) => {
    if (!agentId) return true;
    const p = participant(s, d.participantId);
    return Boolean(p && (p.agentId === agentId || p.agentIds.includes(agentId)));
  };
  switch (e.event) {
    case 'interrupt_requested': {
      const d = e.messageId ? dispatchByMessageId(s, e.messageId)
        : Object.values(s.dispatches).find(x => x.participantId === e.participant_id && isOpenPhase(x.phase));
      if (!d || !isOpenPhase(d.phase)) return false;
      // A messageId identifies the dispatch — the interrupt must name its own participant.
      if (e.messageId && e.participant_id && d.participantId !== e.participant_id) return false;
      return agentMatches(d, e.agent_id);
    }
    case 'turn_canceled': {
      const d = e.messageId ? dispatchByMessageId(s, e.messageId) : null;
      if (!d || !isOpenPhase(d.phase)) return false;
      if (e.participant_id && d.participantId !== e.participant_id) return false;
      return agentMatches(d, e.agent_id);
    }
    case 'interrupt_confirmed': {
      const p = participant(s, e.participant_id);
      // A legal close can confirm an interrupt whose turn was just canceled: pending still stands.
      if (!p?.interruptPending) return false;
      // 0.7.1-r4 (R159): pending alone does not prove the turn ended. The confirmation must answer
      // an outstanding request on this participant, and that request's own target turn must have
      // reached a terminal state in the record — a bare request confirms nothing.
      const outstanding: RoomEvent[] = [];
      for (const x of prior) {
        if (x.participant_id !== e.participant_id) continue;
        if (x.event === 'interrupt_requested') outstanding.push(x);
        else if (x.event === 'interrupt_confirmed') outstanding.length = 0;
      }
      if (!outstanding.length) return false;
      const messageIdOf = (x: RoomEvent) => (x as { messageId?: string }).messageId;
      const confirmMessageId = messageIdOf(e);
      if (confirmMessageId && !outstanding.some(req => messageIdOf(req) === confirmMessageId)) return false;
      for (const req of outstanding) {
        const reqMessageId = messageIdOf(req);
        const d = reqMessageId ? dispatchByMessageId(s, reqMessageId) : null;
        if (reqMessageId) {
          if (!d || d.participantId !== e.participant_id || isOpenPhase(d.phase)) return false;
        } else if (Object.values(s.dispatches).some(x => x.participantId === e.participant_id && isOpenPhase(x.phase))) {
          return false;
        }
        if (e.relay_id && (!d || d.relayId !== e.relay_id)) return false;
        if (e.agent_id && d && !agentMatches(d, e.agent_id)) return false;
      }
      return true;
    }
    case 'relay_node': {
      const relay = s.relays.find(r => r.id === e.relay_id);
      if (!relay || relay.closed || e.node !== 'closed') return false;
      return !openOnRelay(relay.id);
    }
    case 'relay_closed': {
      const relay = s.relays.find(r => r.id === e.relay_id);
      if (!relay || relay.closed || openOnRelay(relay.id)) return false;
      // Legal order: the closed node landed, the lock left, every turn confirmed-ended.
      if (!relay.nodes.some(n => n.node === 'closed')) return false;
      return relay.lock.state !== 'held';
    }
    case 'lock_released': {
      const relay = s.relays.find(r => r.id === e.relay_id);
      if (!relay || relay.lock.state !== 'held') return false;
      if (relay.lock.projectKey && e.project_key && relay.lock.projectKey !== e.project_key) return false;
      // The release follows the closed node and only lands once no turn may still run.
      if (openOnRelay(relay.id)) return false;
      return relay.nodes.some(n => n.node === 'closed');
    }
    case 'stop': {
      if (typeof detail.messageId === 'string') {
        const d = dispatchByMessageId(s, detail.messageId);
        return Boolean(d && isOpenPhase(d.phase));
      }
      if (typeof detail.relay_id === 'string') {
        return Object.values(s.dispatches).some(d => d.relayId === detail.relay_id && isOpenPhase(d.phase));
      }
      return false;
    }
    case 'stop_cleared': {
      const seq = (e as { stop_seq?: number }).stop_seq;
      if (seq === undefined) return false;
      return openStops(s).some(x => x.seq === seq);
    }
    case 'artifact_written': {
      // A close that was finalized without this cycle's conclusion still owes it.
      return e.kind === 'conclusion' && !s.artifacts.some(a => a.kind === 'conclusion' && a.version === s.reopens.length + 1);
    }
    case 'conclusion_exported':
    case 'conclusion_export_failed':
      return s.artifacts.some(a => a.kind === 'conclusion');
    case 'sessions_archived': {
      // 0.8: a close recorded sessions:'archived' but the archive lines never landed, or a
      // removed participant's session was never archived — the retry answers that debt.
      if (e.reason === 'room_closed') {
        if (!s.closed || s.closed.sessions !== 'archived') return false;
        return !s.sessionArchives.some(a => a.reason === 'room_closed');
      }
      return s.participants.concat(s.executors).some(p =>
        p.removed && p.agentIds.some(id => e.agent_ids.includes(id)) && !(p.agentId && e.agent_ids.includes(p.agentId) && p.archived));
    }
    default:
      return false;
  }
}

export function validateEvents(events: readonly RoomEvent[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (index: number, message: string) => issues.push({ seq: events[index]?.seq ?? null, line: index + 1, message });
  if (!events.length) return [{ seq: null, line: 0, message: '记录为空' }];
  const roomId = events[0].room_id;
  const participants = new Set<string>();
  // 0.7: host_message(implement) names the executor before relay_started introduces it.
  const executorIds = new Set<string>();
  for (const e of events) if (e.event === 'relay_started' && e.executor?.participant_id) executorIds.add(e.executor.participant_id);
  const queued = new Map<string, { participant: string; ended: boolean }>();
  const hostMessages = new Set<number>();
  let closedAt: number | null = null;
  let stageEntered = false;
  // room-1 records are also folded line by line, so rules that depend on the room so far can be checked.
  const controller = events[0].event === 'room_created' && events[0].kind === 'controller';
  const room = events[0].event === 'room_created' && events[0].template === 'room' && !controller;
  let state: RoomState | null = null;

  events.forEach((e, i) => {
    if (e.schema_version !== SCHEMA_VERSION) add(i, `schema_version 应为 ${SCHEMA_VERSION}，实际 ${String(e.schema_version)}`);
    if (e.seq !== i + 1) add(i, `seq 不连续：期望 ${i + 1}，实际 ${String(e.seq)}`);
    if (e.room_id !== roomId) add(i, `room_id 与第一行不一致`);
    if (typeof e.ts !== 'string' || Number.isNaN(Date.parse(e.ts))) add(i, 'ts 不是有效时间');
    if (i > 0 && Date.parse(e.ts) < Date.parse(events[i - 1].ts)) add(i, 'ts 早于上一行');
    if (!EVENT_NAMES.includes(e.event as EventName)) { add(i, `未知事件类型 ${String(e.event)}`); return; }
    for (const field of REQUIRED_FIELDS[e.event as EventName]) {
      if (!(field in e)) add(i, `${e.event} 缺少字段 ${field}`);
    }
    if (i === 0 && e.event !== 'room_created') add(i, '第一条事件必须是 room_created');
    if (i > 0 && e.event === 'room_created') add(i, 'room_created 只能出现一次');
    if(e.event==='rpc_completed'){
      const prior=events.slice(0,i),basis=prior.some(p=>p.request_id===e.request_id&&p.event!=='rpc_completed')||e.action==='export'&&e.reply.seq===e.seq;
      if(e.reply?.ok!==true||!e.action||!/^[a-f0-9]{64}$/.test(e.fingerprint)||!basis||prior.some(p=>p.event==='rpc_completed'&&p.request_id===e.request_id))add(i,'命令核实回执缺少成功结果或原请求依据');
    }
    if (controller) {
      if (e.event === 'round_step_started' && !DISPATCH_STEPS.includes(e.step)) add(i, '派出步骤无效');
      if (state?.controller) checkControllerEvent(state.controller, e, message => add(i, message));
      if (closedAt !== null) {
        const archives=state?.controller?.archives??[];
        const debt='archive_id'in e&&e.event!=='session_archive_intended'&&archives.some(a=>a.id===e.archive_id&&a.status!=='success')||e.event==='session_archive_intended'&&e.kind==='workspace'&&archives.some(a=>a.kind==='agent'&&a.status==='success'&&a.lineId===e.line_id&&a.round===e.round)&&state?.controller?.lines.find(l=>l.id===e.line_id)?.rounds.some(r=>r.n===e.round&&r.ownedWorkspace&&r.workspaceId===e.target)||e.event==='line_archived'&&[...e.agent_ids,...e.workspace_ids].every(id=>archives.some(a=>a.target===id&&a.lineId===e.line_id&&a.status==='success'))||e.event==='controller_archived'&&archives.some(a=>a.target===e.agent_id&&a.principle==='controller'&&a.status==='success');
        const receipt=e.event==='controller_rpc_completed'&&['finish','archive-retry'].includes(e.action)&&(events.slice(0,i).some(prior=>prior.request_id===e.request_id&&prior.event!=='controller_rpc_completed')||e.action==='finish'&&events.slice(0,i).some(prior=>prior.event==='room_closed'));
        // Closing archives the last owned workspaces, so removing the projects they created is a tail of that debt.
        const project=e.event==='project_removed'&&!!state?.controller?.lines.some(l=>l.rounds.some(r=>r.createdProjectRoot===e.project_root&&!r.projectRemoved));
         if(!debt&&!receipt&&!project)add(i,`房间在 seq ${closedAt} 已结束`);
      }
      if (e.event === 'room_closed') closedAt = e.seq;
      try { state = reduce(state, structuredCloneEvent(e)); } catch (error) { add(i, `无法折叠：${error instanceof Error ? error.message : String(error)}`); }
      return;
    }
    if (closedAt !== null) {
      if (e.recovery === RECOVERY_TAG && RECOVERY_EVENTS.has(e.event as EventName)) {
        // A tagged line must answer a real anomaly even when the event kind is one that a
        // normal close may also write after room_closed — provenance is not authorization.
        if (!recoveryDebt(state, e, events.slice(0, i))) add(i, `恢复标记不能为无依据的 ${e.event} 放行`);
      } else if (!AFTER_CLOSE_ALLOWED.has(e.event)&&e.event!=='rpc_completed') {
        add(i, `房间在 seq ${closedAt} 已结束，之后不应再有 ${e.event}`);
      }
    }

    switch (e.event) {
      case 'room_created':
        for (const p of e.participants ?? []) participants.add(p.participant_id);
        if (e.recorder) participants.add('recorder');
        if (room && !e.recorder) add(i, 'room 记录缺少 recorder');
        break;
      case 'stage_entered': stageEntered = true; break;
      case 'room_reopened': stageEntered = true; break;
      case 'relay_started':
        if (e.executor?.participant_id) participants.add(e.executor.participant_id);
        // 0.10 (R403): a dispatch's own verifier session is a session of the room from here on.
        if (e.verifier_session === 'fresh' && e.verifier_spec?.participant_id) participants.add(e.verifier_spec.participant_id);
        break;
      case 'host_message':
        hostMessages.add(e.seq);
        for (const to of e.to ?? []) if ((!participants.has(to) && !executorIds.has(to)) || to === 'recorder') add(i, `host_message 发给了不存在的参与者 ${to}`);
        break;
      case 'dispatch_queued':
        if (!stageEntered) add(i, 'dispatch_queued 出现在任何阶段开始之前');
        if (queued.has(e.messageId)) add(i, `messageId ${e.messageId} 被重复排队`);
        queued.set(e.messageId, { participant: e.participant_id ?? '', ended: false });
        for (const cc of e.cc_seqs ?? []) if (!hostMessages.has(cc)) add(i, `拼包引用了不存在的抄送 seq ${cc}`);
        break;
      default: break;
    }
    if ('participant_id' in e && e.participant_id && !participants.has(e.participant_id)) add(i, `引用了不存在的参与者 ${e.participant_id}`);
    if (PER_MESSAGE_AFTER_QUEUE.has(e.event)) {
      const messageId = (e as { messageId?: string }).messageId;
      const q = messageId ? queued.get(messageId) : undefined;
      if (!q) add(i, `${e.event} 引用的 messageId ${String(messageId)} 之前没有 dispatch_queued`);
      else {
        if (q.participant !== e.participant_id) add(i, `${e.event} 的参与者与派活不一致`);
        if (TERMINAL.has(e.event)) { if (q.ended) add(i, `messageId ${messageId} 的回合结束了两次`); q.ended = true; }
      }
    }
    if (room && state) checkRoomRules(state, e, message => add(i, message));
    if (e.event === 'room_closed') closedAt = e.seq;
    else if (e.event === 'room_reopened') closedAt = null;
    try { state = reduce(state, structuredCloneEvent(e)); } catch (error) { if (room) add(i, `无法折叠：${error instanceof Error ? error.message : String(error)}`); }
  });
  // R92: a frozen batch owes every recipient a dispatch, a removal, or an over-budget stop.
  const folded = state as RoomState | null;
  if (folded) {
    for (const batch of folded.batches) {
      if (!batch.frozen || batch.withdrawn) continue;
      for (const pid of missingRecipients(folded, batch)) add(events.length - 1, `批次 ${batch.id} 冻结后没有给 ${pid} 派活`);
    }
  }
  return issues;
}

/** R32: the one room's consistency rules, checked against the room as it was just before the line. */
function checkRoomRules(s: RoomState, e: RoomEvent, fail: (message: string) => void): void {
  // §4.1, §4.4: a line of a relay needs its relay_started, and a closed relay takes no more lines.
  if (e.relay_id && e.event !== 'relay_started') {
    const relay = s.relays.find(r => r.id === e.relay_id);
    if (!relay) fail(`${e.event} 的 relay_id ${e.relay_id} 之前没有 relay_started`);
    else if (relay.closed && e.event !== 'stop_cleared') fail(`接力 ${e.relay_id} 已在 seq ${relay.closed.seq} 结束，之后不应再有 ${e.event}`);
  }
  switch (e.event) {
    case 'relay_started': {
      const open = s.relays.find(r => !r.closed);
      if (open) fail(`接力 ${open.id} 还没结束，同一时间最多一个未关闭的接力`);
      if (s.relays.some(r => r.id === e.relay_id)) fail(`接力编号 ${e.relay_id} 重复`);
      const task = e.flow === 'task';
      const fresh = e.verifier_session === 'fresh';
      if (e.verifier_session !== undefined && e.verifier_session !== 'fresh' && e.verifier_session !== 'participant') fail(`relay_started.verifier_session 只能是 fresh 或 participant，实际是 ${String(e.verifier_session)}`);
      for (const [role, id] of [['writer', e.writer], ['verifier', e.verifier]] as const) {
        if (id === null || id === undefined) { if (!task || role !== 'writer') fail(`relay_started 的 ${role} 不能为空`); continue; }
        if (role === 'verifier' && fresh) continue;
        if (!s.participants.some(p => p.participant_id === id)) fail(`relay_started 的 ${role} ${id} 不是讨论参与者`);
      }
      if (fresh) {
        // 0.10 (R403): the verifier is this dispatch's own session — new id, not the executor, another provider.
        const v = e.verifier_spec;
        if (!task) fail('只有派活（flow:"task"）能让验收方新开会话');
        if (!v) fail('relay_started 的 verifier_session 是 fresh，却没有 verifier_spec');
        else {
          if (v.participant_id !== e.verifier) fail(`relay_started 的 verifier ${e.verifier} 与 verifier_spec 的 ${v.participant_id} 不一致`);
          if (v.participant_id === e.executor.participant_id || s.participants.some(p => p.participant_id === v.participant_id) || s.executors.some(p => p.participant_id === v.participant_id)) fail(`验收方会话编号 ${v.participant_id} 已被使用`);
          if (v.provider === e.executor.provider) fail(`新开的验收方与执行方同为 ${v.provider}，验收方要换一家`);
        }
      } else if (e.verifier_spec !== undefined) fail('relay_started 只有 verifier_session 为 fresh 时才写 verifier_spec');
      if (s.participants.some(p => p.participant_id === e.executor.participant_id) || s.executors.some(p => p.participant_id === e.executor.participant_id)) {
        // 0.7: reusing a closed task's executor session keeps its participant id.
        const reused = task && e.executor.reused_from
          ? s.relays.find(r => r.id === e.executor.reused_from && r.flow === 'task' && r.closed && r.executorId === e.executor.participant_id)
          : null;
        if (!reused) fail(`执行方编号 ${e.executor.participant_id} 已被使用`);
      }
      if (task) {
        const host = e.host_seq === undefined ? null : s.hostMessages.find(m => m.seq === e.host_seq);
        if (!host || host.kind !== 'implement') fail(`relay_started 的 host_seq ${e.host_seq} 不是一条派活消息`);
        for (const q of e.quote_seqs ?? []) {
          if (!s.hostMessages.some(m => m.seq === q) && !s.replies.some(r => r.seq === q)) fail(`relay_started 的 quote_seqs 引用了不存在的对话 seq ${q}`);
        }
        if (e.basis !== null || e.note !== '' || e.sheet_sections.length) fail('flow:task 的 relay_started 不写 basis/note/sheet_sections');
      }
      break;
    }
    case 'relay_closed': {
      const relay = s.relays.find(r => r.id === e.relay_id);
      if (relay?.lock.state === 'held') fail(`接力 ${e.relay_id} 结束时仍持有项目锁`);
      if (relay) {
        const ok = relay.flow === 'task' ? ['completed', 'failed', 'interrupted', 'ended'] : ['accepted', 'accepted_with_defects', 'ended'];
        if (!ok.includes(e.outcome)) fail(`${relay.flow === 'task' ? '派活' : '接力'} ${e.relay_id} 的 outcome ${e.outcome} 不属于它的流程`);
        // R128: a closed node carrying an outcome is authoritative — relay_closed must match it.
        const node = relay.nodes.find(n => n.node === 'closed' && n.outcome != null);
        if (node && node.outcome !== e.outcome) fail(`接力 ${relay.id} 的 closed 节点结局是 ${node.outcome}，relay_closed 却是 ${e.outcome}`);
      }
      break;
    }
    case 'gate_confirmed':
    case 'gate_rejected': {
      const relay = s.relays.find(r => r.id === e.relay_id);
      if (!relay) break;
      if (relay.flow === 'task') { fail(`派活 ${relay.id} 不写 ${e.event}`); break; }
      if (e.gate === 'sheet' && relay.step !== 'review') fail(`接力 ${relay.id} 不在过目，不能${e.event === 'gate_confirmed' ? '确认' : '退回'}指令单`);
      if (e.gate === 'verify' && relay.step !== 'decide') fail(`接力 ${relay.id} 不在等你决定，不能对验收做决定`);
      if (e.event === 'gate_rejected' && !e.note?.trim()) fail(`接力 ${relay.id} 的${e.gate === 'sheet' ? '退回' : '返工'}缺少附言`);
      break;
    }
    case 'batch_opened': {
      const m = s.hostMessages.find(x => x.seq === e.host_message_seq);
      if (!m || m.kind !== 'task') fail(`batch_opened 引用的 host_message_seq ${e.host_message_seq} 不是主持人提问`);
      if (s.batches.some(b => b.id === e.batch_id)) fail(`批次 ${e.batch_id} 重复打开`);
      break;
    }
    case 'batch_frozen': {
      const b = s.batches.find(x => x.id === e.batch_id);
      if (!b) fail(`batch_frozen 引用的批次 ${e.batch_id} 没有 batch_opened`);
      else if (b.frozen || b.withdrawn) fail(`批次 ${e.batch_id} 已经${b.frozen ? '冻结' : '撤回'}，不能再冻结`);
      if (e.summary && !s.summaries.some(x => x.revision === e.summary!.revision)) fail(`batch_frozen 引用的摘要第 ${e.summary.revision} 版不存在`);
      if (e.cutoff_seq > s.lastSeq) fail(`batch_frozen 的 cutoff_seq ${e.cutoff_seq} 超过了当时的记录`);
      break;
    }
    case 'batch_withdrawn': {
      const b = s.batches.find(x => x.id === e.batch_id);
      if (!b) fail(`batch_withdrawn 引用的批次 ${e.batch_id} 没有 batch_opened`);
      else if (b.frozen) fail(`批次 ${e.batch_id} 已冻结，不能撤回`);
      break;
    }
    case 'dispatch_queued': {
      if (e.batch_id) {
        const b = s.batches.find(x => x.id === e.batch_id);
        if (!b?.frozen) fail(`dispatch_queued 的 batch_id ${e.batch_id} 之前没有 batch_frozen`);
      }
      if (e.kind === 'say' && !e.batch_id) fail('say 派活缺少 batch_id');
      if (e.kind === 'compact' && !e.compact) fail('compact 派活缺少 compact 范围');
      // R128: a closed node commits the relay to ending — nothing may be queued after it.
      const dr = e.relay_id ? s.relays.find(r => r.id === e.relay_id) : null;
      if (dr?.nodes.some(n => n.node === 'closed')) fail(`接力 ${dr.id} 的 closed 节点之后不应再有 dispatch_queued`);
      break;
    }
    case 'lock_acquired': {
      // R128: same boundary — the lock is taken only before the close is committed.
      const lr = e.relay_id ? s.relays.find(r => r.id === e.relay_id) : null;
      if (lr?.nodes.some(n => n.node === 'closed')) fail(`接力 ${lr.id} 的 closed 节点之后不应再有 lock_acquired`);
      break;
    }
    case 'pin_changed': {
      if (!s.hostMessages.some(m => m.seq === e.source_seq)) fail(`pin_changed 的 source_seq ${e.source_seq} 不是主持人消息`);
      const target = e.action === 'unpin' ? e.pin_id : e.action === 'replace' ? e.replaces : null;
      if (target && !s.pins.some(p => p.id === target && p.status === 'active')) fail(`pin_changed ${e.action} 引用的 ${target} 不是有效钉住`);
      if (e.action !== 'unpin' && s.pins.some(p => p.id === e.pin_id)) fail(`钉住编号 ${e.pin_id} 重复`);
      break;
    }
    case 'summary_revision': {
      const previous = currentSummary(s);
      if (e.revision !== (previous?.revision ?? 0) + 1) fail(`摘要版本不连续：上一版 ${previous?.revision ?? 0}，这一版 ${e.revision}`);
      if (e.reason === 'correct') {
        if (!previous) fail('摘要更正之前没有摘要');
        else if (e.through_seq !== previous.throughSeq) fail(`摘要更正改变了 through_seq（${previous.throughSeq} → ${e.through_seq}）`);
        if (!e.note?.trim()) fail('摘要更正缺少说明');
      } else {
        if (e.through_seq <= (previous?.throughSeq ?? 0)) fail(`摘要扩展的 through_seq ${e.through_seq} 没有超过上一版 ${previous?.throughSeq ?? 0}`);
        if (!batchBoundaries(s).includes(e.through_seq)) fail(`摘要的 through_seq ${e.through_seq} 不在批次边界上`);
      }
      break;
    }
    case 'final_marked': {
      if (!s.replies.some(r => r.seq === e.reply_seq)) fail(`final_marked 的 reply_seq ${e.reply_seq} 不是参与者回复`);
      if (e.final_version <= Math.max(0, ...s.finals.map(f => f.version))) fail(`最终版本号 v${e.final_version} 没有递增`);
      break;
    }
    case 'final_unmarked': {
      if (!s.finals.some(f => f.replySeq === e.reply_seq && f.version === e.final_version && f.unmarkedSeq === null)) fail(`final_unmarked 引用的 v${e.final_version}（seq ${e.reply_seq}）不是有效的最终版本`);
      break;
    }
    case 'limit_raised': {
      if (!(e.to > e.from)) fail(`limit_raised 没有提高（${e.from} → ${e.to}）`);
      if (!e.note?.trim()) fail('limit_raised 缺少理由');
      break;
    }
    case 'conclusion_exported': {
      if (!s.artifacts.some(a => a.kind === 'conclusion')) fail('conclusion_exported 之前必须有 kind: conclusion 的 artifact_written');
      break;
    }
    case 'participant_config_changed': {
      // 0.8 (R203): only discussion participants and the recorder use this action — never an executor.
      const p = participant(s, e.participant_id);
      if (!p || s.executors.includes(p)) fail(`participant_config_changed 的 ${e.participant_id} 不是讨论参与者或记录员`);
      else {
        if (p.removed) fail(`participant_config_changed 的 ${e.participant_id} 已被移出`);
        if (!configEquals(e.previous, p.configExpected)) fail(`participant_config_changed 的 previous 与当时的期望配置不一致`);
      }
      break;
    }
    case 'participant_config_applied': {
      const p = participant(s, e.participant_id);
      if (!p || s.executors.includes(p)) { fail(`participant_config_applied 的 ${e.participant_id} 不是讨论参与者或记录员`); break; }
      if (!p.agentId && !p.agentIds.length) fail(`participant_config_applied 的 ${e.participant_id} 还没有会话`);
      else if (!(e.agent_id === p.agentId || (e.agent_id && p.agentIds.includes(e.agent_id)))) fail(`participant_config_applied 的 agent_id ${e.agent_id} 不是这位参与者的会话`);
      if (!configEquals({ model: e.model, thinking: e.thinking, mode: e.mode }, p.configExpected)) fail(`participant_config_applied 的值与当时的期望配置不一致`);
      if (p.configChangedSeq === null) fail(`participant_config_applied 之前没有 ${e.participant_id} 的 participant_config_changed`);
      break;
    }
    case 'sessions_archived': {
      const known = new Set<string>();
      for (const q of sessions(s)) for (const id of [q.agentId, ...q.agentIds]) if (id) known.add(id);
      for (const id of e.agent_ids) if (!known.has(id)) fail(`sessions_archived 的 ${id} 不是这个房间的会话`);
      for (const f of e.failed ?? []) if (!e.agent_ids.includes(f.agent_id)) fail(`sessions_archived.failed 的 ${f.agent_id} 不在 agent_ids 里`);
      if (e.reason === 'room_closed' && !s.closed) fail(`sessions_archived(room_closed) 之前房间还没有结束`);
      if (e.reason === 'participant_removed' && !s.participants.concat(s.executors).some(p => p.removed && p.agentIds.some(id => e.agent_ids.includes(id)))) {
        fail(`sessions_archived(participant_removed) 不属于任何已移出的参与者`);
      }
      // 0.10 (R403/R404): one-shot sessions — a recorder session, or a dispatch's own verifier session.
      if (e.reason === 'recorder_done' && !e.agent_ids.every(id => s.recorder?.agentIds.includes(id))) fail('sessions_archived(recorder_done) 里有不是记录员的会话');
      if (e.reason === 'relay_done' && !e.agent_ids.every(id => s.executors.some(p => p.role === 'verifier' && p.agentIds.includes(id)))) fail('sessions_archived(relay_done) 里有不是派活验收方的会话');
      break;
    }
    // ---------------- 0.9
    case 'host_message': {
      if (e.consult) {
        if (e.kind !== 'task') fail('只有提问能标为「问问另一家」');
        if (e.to.length !== 1) fail(`「问问另一家」只能发给一位参与者，这条发给了 ${e.to.length} 位`);
        else if (e.to[0] === s.target) fail(`「问问另一家」不能发给当前对象 ${s.target}`);
      }
      if (e.fill !== undefined && e.fill !== 'fill' && e.fill !== 'blind') fail(`host_message.fill 只能是 fill 或 blind，实际是 ${String(e.fill)}`);
      break;
    }
    case 'target_changed': {
      if (e.target !== 'all') {
        const p = s.participants.find(x => x.participant_id === e.target);
        if (!p) fail(`target_changed 的 ${e.target} 不是讨论参与者`);
        else if (p.removed) fail(`target_changed 的 ${e.target} 已被移出`);
      }
      break;
    }
    case 'entries_withheld': {
      const p = s.participants.find(x => x.participant_id === e.participant_id);
      if (!p) { fail(`entries_withheld 的 ${e.participant_id} 不是讨论参与者`); break; }
      if (!Array.isArray(e.seqs) || !e.seqs.length) fail('entries_withheld 没有列出条目');
      const entries = conversationEntries(s);
      for (const seq of e.seqs ?? []) {
        const entry = entries.find(x => x.seq === seq);
        if (!entry) fail(`entries_withheld 的 seq ${seq} 不是对话条目`);
        else if (isOwn(entry, p.participant_id)) fail(`entries_withheld 的 seq ${seq} 是 ${p.participant_id} 自己的条目`);
      }
      break;
    }
    case 'native_turn':
    case 'native_turn_missed': {
      const p = s.participants.find(x => x.participant_id === e.participant_id);
      if (!p) fail(`${e.event} 的 ${e.participant_id} 不是讨论参与者`);
      if (e.event === 'native_turn' && (typeof e.host_text !== 'string' || !e.host_text.trim())) fail('native_turn 没有主持人原文');
      // §9.7: keyed by the handover it answers — one native line per claim, for the same participant.
      if (typeof e.claim_seq === 'number') {
        const claim = s.handoverClaims.find(c => c.seq === e.claim_seq);
        if (!claim) fail(`${e.event} 的 claim_seq ${e.claim_seq} 不是一条 handover_claimed`);
        else if (claim.participantId !== e.participant_id) fail(`${e.event} 的 claim_seq ${e.claim_seq} 属于 ${claim.participantId}`);
        if (s.nativeTurns.some(x => x.claimSeq === e.claim_seq) || s.nativeMissed.some(x => x.claimSeq === e.claim_seq)) fail(`handover_claimed ${e.claim_seq} 已经有过一条原生会话的记录`);
      }
      break;
    }
    case 'context_compacted': {
      // 0.10 r1 (W2): a task executor's session is watched as well.
      const p = s.participants.find(x => x.participant_id === e.participant_id) ?? s.executors.find(x => x.participant_id === e.participant_id && x.role !== 'verifier');
      if (!p) { fail(`context_compacted 的 ${e.participant_id} 不是讨论参与者或派活执行方`); break; }
      if (e.source !== 'timeline' && e.source !== 'usage_drop') fail(`context_compacted.source 只能是 timeline 或 usage_drop，实际是 ${String(e.source)}`);
      if (e.agent_id && !p.agentIds.includes(e.agent_id)) fail(`context_compacted 的 agent_id ${e.agent_id} 不是 ${p.participant_id} 的会话`);
      if (e.source === 'timeline' && typeof e.timeline_seq === 'number' && p.compactions.some(c => c.agentId === (e.agent_id ?? null) && c.timelineSeq === e.timeline_seq)) fail(`context_compacted 重复记了同一个压缩条目（${e.agent_id} · ${e.timeline_seq}）`);
      break;
    }
    case 'context_swap_suggested': {
      const p = s.participants.find(x => x.participant_id === e.participant_id);
      if (!p) fail(`context_swap_suggested 的 ${e.participant_id} 不是讨论参与者`);
      if (openStops(s).some(x => x.reason === 'context_swap_suggested' && x.detail.participant_id === e.participant_id)) fail(`${e.participant_id} 已有一条未回答的换会话提醒`);
      break;
    }
    // ---------------- 0.10
    case 'brief_written': {
      const last = s.briefs.at(-1);
      if (e.version !== (last?.version ?? 0) + 1) fail(`项目简报版本不连续：上一版 ${last?.version ?? 0}，这一版 ${e.version}`);
      if (!Array.isArray(e.pins)) fail('brief_written.pins 应为数组');
      if (e.summary_revision !== null && !s.summaries.some(x => x.revision === e.summary_revision)) fail(`brief_written 引用的摘要第 ${e.summary_revision} 版不存在`);
      if (e.opening_seq !== null && !s.hostMessages.some(m => m.seq === e.opening_seq)) fail(`brief_written 的 opening_seq ${e.opening_seq} 不是主持人消息`);
      break;
    }
    case 'intro_regive_requested': {
      const p = s.participants.find(x => x.participant_id === e.participant_id);
      if (!p) fail(`intro_regive_requested 的 ${e.participant_id} 不是讨论参与者`);
      else if (p.removed) fail(`intro_regive_requested 的 ${e.participant_id} 已被移出`);
      break;
    }
    case 'room_reopened': {
      if (!s.protocol) fail('旧版只读房间不能续接');
      if (!s.closed) fail('房间尚未结束，不能续接');
      else if (s.closed.outcome !== e.previous_outcome) fail(`room_reopened 的 previous_outcome ${e.previous_outcome} 与前态 ${s.closed.outcome} 不一致`);
      if (e.previous_outcome !== 'finished' && e.previous_outcome !== 'abandoned') fail('room_reopened 的 previous_outcome 只能是 finished 或 abandoned');
      break;
    }
    default: break;
  }
}
