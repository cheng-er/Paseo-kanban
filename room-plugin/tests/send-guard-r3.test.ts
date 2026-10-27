// 0.7.1-r3 (R152–R154 / T217–T226): the r2 review found the project guard missed the actual
// send boundary, treated ordinary discussion as a project claim, and the recovery check did not
// verify the event's target or close-order.
//
// R152/F1: the same fact gates the lock and the execute body — a persisted held lock or an old
// queue never authorizes a send while another unconfirmed executor turn exists
// (dispatchAtRisk / projectRiskForSend / holdForProjectRisk at the adapter.send boundary).
//
// R153/F2: only executor turns create project risk — ordinary discussion, recorder, sheet and
// verify dispatches never claim the project; self-exclusion is per dispatch, so an older risky
// relay of the same room still blocks a new send.
//
// R154/F3: a tagged recovery line must name the anomaly's real target (participant/session/
// relay/project) and follow the legal close order — tests run legal and illegal appends against
// the SAME anomaly prefix.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome, until } from './helpers/fake.ts';
import { act, drive, events, eventsOf, open, service, sleep, spec, taskResponder } from './helpers/task.ts';
import { openStops } from '../shared/core/context.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { finalizeEvent } from '../shared/core/record.ts';
import { projectKey } from '../server/store.ts';
import { service as oldService, spec as oldSpec, open as oldOpen, act as oldAct, drive as oldDrive, FakeDaemon as OldFakeDaemon, SendError } from './helpers/legacy-0.7.0.ts';
import type { RoomService } from '../server/engine.ts';
import type { Room } from '../server/store.ts';
import type { RoomEvent } from '../shared/core/record.ts';

const svc = (daemon: FakeDaemon) => {
  const s = service(daemon);
  s.catalog.defaults.worker.waitSliceMs = 30;
  return s;
};
const ticks = async (s: RoomService, n = 15) => { for (let i = 0; i < n; i++) { await s.tick(); await sleep(15); } };
const relayOf = (room: Room) => room.state.relays.at(-1)!;
const execD = (room: Room) => relayOf(room).dispatches.map(seq => room.state.dispatches[seq]).find(d => d?.relayStep === 'execute');
const executorAgent = (room: Room) => room.state.executors.find(x => x.participant_id === relayOf(room).executorId)?.agentId ?? null;
const endFake = (daemon: FakeDaemon) => { for (const a of daemon.agents.values()) a.status = 'closed'; };

/** A real 0.7.0 room: its execute lands, reports outcome_unknown, and the old close writes
 *  relay_closed + lock_released while the executor session stays running. */
async function oldUnsafeRoom(old: ReturnType<typeof oldService>, daemon: OldFakeDaemon, project: string, name: string, marker: string) {
  const a = old.createRoom(oldSpec(project, { shortName: name }));
  await oldOpen(old, a);
  oldAct(old, a, 'task_start', { text: marker, executor: { provider: 'codex', mode: 'auto' } });
  await oldDrive(old, a, () => Boolean(a.state.relays[0].closed));
  const agentId = a.state.executors[0].agentId!;
  assert.equal(daemon.agents.get(agentId)?.status, 'running', `baseline 0.7.0 unsafe state for ${name}`);
  return { room: a, agentId };
}

// ------------------------------------------------------------------ R152 / T217–T219

test('T217 a persisted held-and-queued task rechecks project risk at the send boundary after restart', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】')
    ? { reply: '<<<交付说明>>>\nroom-test pending\n<<<交付说明结束>>>', delayMs: 120_000 } : null });
  const old = oldService(daemon as never);
  let fresh: ReturnType<typeof svc> | undefined;
  const send = daemon.send.bind(daemon);
  daemon.send = async (id, text, messageId) => {
    await send(id, text, messageId);
    if (text.includes('· 执行】') && text.includes('room-test-r3-legacy')) throw new SendError('agent_request_outcome_unknown', 'outcome_unknown');
  };
  try {
    const { room: a, agentId: aAgent } = await oldUnsafeRoom(old, daemon as never, env.project, 'room-test-071-r3-risk', 'room-test-r3-legacy');
    // The old engine can hold B's lock and persist the queue before a worker gets to send.
    const b = old.createRoom(oldSpec(env.project, { shortName: 'room-test-071-r3-queued' }));
    await oldOpen(old, b);
    oldAct(old, b, 'task_start', { text: 'room-test-r3-queued-B', executor: { provider: 'codex', mode: 'auto' } });
    assert.equal(b.state.relays[0].lock.state, 'held', 'B 的持锁已落盘');
    assert.equal(execD(b as unknown as Room)?.phase, 'queued', 'B 的执行派发已排队');
    assert.equal(b.state.executors[0].agentId, null, 'B 尚无执行会话');
    await old.stop();

    daemon.cancel = async () => { throw new Error('room-test cancel unavailable'); };
    fresh = svc(daemon);
    fresh.start();
    const loadedB = fresh.store.get(b.id)!;
    await ticks(fresh, 30);
    const bAgent = loadedB.state.executors[0].agentId;
    const running = [aAgent, bAgent].filter(id => id && daemon.agents.get(id)?.status === 'running').length;
    assert.equal(bAgent ? daemon.agents.get(bAgent)!.sends.length : 0, 0, '持锁+排队不等于可以发送');
    assert.ok(running <= 1, '不出现第二个运行中的执行方');
    assert.equal(execD(loadedB)?.phase, 'queued', '被挡任务保持可恢复的排队态');
    assert.ok(openStops(loadedB.state).some(x => x.reason === 'lock_wait' && x.detail.holder_room_id === a.id), '等待原因指向有遗留的房间');
  } finally {
    endFake(daemon);
    await old.stop(); await fresh?.stop(); await sleep(320); env.cleanup();
  }
});

test('T218 a session created for a queued execute still rechecks risk before the body leaves', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】')
    ? { reply: '<<<交付说明>>>\nroom-test pending\n<<<交付说明结束>>>', delayMs: 120_000 } : null });
  const old = oldService(daemon as never);
  let fresh: ReturnType<typeof svc> | undefined;
  const send = daemon.send.bind(daemon);
  daemon.send = async (id, text, messageId) => {
    await send(id, text, messageId);
    if (text.includes('· 执行】') && text.includes('room-test-r3-async')) throw new SendError('agent_request_outcome_unknown', 'outcome_unknown');
  };
  try {
    const { room: a, agentId: aAgent } = await oldUnsafeRoom(old, daemon as never, env.project, 'room-test-071-r3-asyA', 'room-test-r3-async');
    const b = old.createRoom(oldSpec(env.project, { shortName: 'room-test-071-r3-asyB' }));
    await oldOpen(old, b);
    oldAct(old, b, 'task_start', { text: 'room-test-r3-waiterB', executor: { provider: 'codex', mode: 'auto' } });
    assert.equal(execD(b as unknown as Room)?.phase, 'queued');
    await old.stop();

    // The recovery can confirm A once the cancel channel works — but only after the test lets it.
    const realCancel = daemon.cancel.bind(daemon);
    let blockA = true;
    daemon.cancel = async id => {
      if (blockA && id === aAgent) throw new Error('room-test cancel unavailable');
      await realCancel(id);
    };
    fresh = svc(daemon);
    fresh.start();
    const loadedB = fresh.store.get(b.id)!;
    // B's executor session is created (async work done), the body is still gated by A's risk.
    await until(() => Boolean(loadedB.state.executors[0].agentId), 10000, 'B 的执行会话已建');
    await ticks(fresh, 15);
    const bAgent = loadedB.state.executors[0].agentId!;
    assert.equal(daemon.agents.get(bAgent)!.sends.length, 0, '会话已建也不发执行正文');
    assert.equal(execD(loadedB)?.phase, 'queued', '保持排队可恢复');

    // Risk confirmed-ended: the queued dispatch resumes and sends exactly once.
    blockA = false;
    await until(() => daemon.agents.get(bAgent)!.sends.length === 1, 15000, '风险消除后只发一次');
    await ticks(fresh, 10);
    assert.equal(daemon.agents.get(bAgent)!.sends.length, 1, '重复 tick 不造成重复发送');
    assert.equal(execD(loadedB)?.phase, 'accepted');
    assert.equal(openStops(loadedB.state).filter(x => x.reason === 'lock_wait').length, 0, '放行后等待提示已解除');
  } finally {
    endFake(daemon);
    await old.stop(); await fresh?.stop(); await sleep(320); env.cleanup();
  }
});

test('T219 restart mid-recovery and gradual multi-risk confirmation: the waiter sends once, no resend', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】')
    ? { reply: '<<<交付说明>>>\nroom-test pending\n<<<交付说明结束>>>', delayMs: 120_000 } : null });
  const old = oldService(daemon as never);
  let fresh: ReturnType<typeof svc> | undefined;
  const send = daemon.send.bind(daemon);
  daemon.send = async (id, text, messageId) => {
    await send(id, text, messageId);
    if (text.includes('· 执行】') && text.includes('room-test-r3-multi')) throw new SendError('agent_request_outcome_unknown', 'outcome_unknown');
  };
  try {
    const { room: a1, agentId: a1Agent } = await oldUnsafeRoom(old, daemon as never, env.project, 'room-test-071-r3-mA1', 'room-test-r3-multi-1');
    const { room: a2, agentId: a2Agent } = await oldUnsafeRoom(old, daemon as never, env.project, 'room-test-071-r3-mA2', 'room-test-r3-multi-2');
    const b = old.createRoom(oldSpec(env.project, { shortName: 'room-test-071-r3-mB' }));
    await oldOpen(old, b);
    oldAct(old, b, 'task_start', { text: 'room-test-r3-waiterB', executor: { provider: 'codex', mode: 'auto' } });
    assert.equal(execD(b as unknown as Room)?.phase, 'queued');
    await old.stop();

    const realCancel = daemon.cancel.bind(daemon);
    const blocked = new Set([a1Agent, a2Agent]);
    daemon.cancel = async id => {
      if (blocked.has(id)) throw new Error('room-test cancel unavailable');
      await realCancel(id);
    };
    fresh = svc(daemon);
    fresh.start();
    const loadedB = () => fresh!.store.get(b.id)!;
    await ticks(fresh, 15);
    assert.equal(execD(loadedB())?.phase, 'queued', '两条遗留：B 被挡');

    // Restart mid-recovery: the hold survives a reload.
    await fresh.stop();
    fresh = svc(daemon);
    fresh.start();
    await ticks(fresh, 15);
    assert.equal(execD(loadedB())?.phase, 'queued', '恢复中再重启仍被挡');

    // Confirm A1 only: A2 still holds the project.
    blocked.delete(a1Agent);
    await until(() => Object.values(fresh!.store.get(a1.id)!.state.dispatches).every(d => !['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase)), 15000, 'A1 的回合确认结束');
    await ticks(fresh, 10);
    const bAgent = loadedB().state.executors[0].agentId;
    assert.equal(bAgent ? daemon.agents.get(bAgent)!.sends.length : 0, 0, '只确认一条不放行');

    // Confirm A2 as well: B resumes, sends exactly once.
    blocked.delete(a2Agent);
    await until(() => Boolean(loadedB().state.executors[0].agentId) && daemon.agents.get(loadedB().state.executors[0].agentId!)!.sends.length === 1, 20000, '全确认后恢复发送');
    await ticks(fresh, 10);
    assert.equal(daemon.agents.get(loadedB().state.executors[0].agentId!)!.sends.length, 1, '没有重复发送');
    assert.equal(execD(loadedB())?.phase, 'accepted');
    assert.deepEqual(validateEvents(events(loadedB())), []);
  } finally {
    endFake(daemon);
    await old.stop(); await fresh?.stop(); await sleep(320); env.cleanup();
  }
});

// ------------------------------------------------------------------ R152+R153 / T220–T221

test('T220 an older risky relay of the same room blocks a new send; a normal task never self-waits', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】')
    ? { reply: '<<<交付说明>>>\nroom-test pending\n<<<交付说明结束>>>', delayMs: 120_000 } : null });
  const old = oldService(daemon as never);
  let fresh: ReturnType<typeof svc> | undefined;
  const send = daemon.send.bind(daemon);
  daemon.send = async (id, text, messageId) => {
    await send(id, text, messageId);
    if (text.includes('· 执行】') && text.includes('room-test-r3-sameroom')) throw new SendError('agent_request_outcome_unknown', 'outcome_unknown');
  };
  try {
    // Same-room anomaly: R's first relay closed early on paper; its executor still runs.
    const { room: r, agentId: rAgent } = await oldUnsafeRoom(old, daemon as never, env.project, 'room-test-071-r3-same', 'room-test-r3-sameroom');
    await old.stop();

    const realCancel = daemon.cancel.bind(daemon);
    let blockR = true;
    daemon.cancel = async id => {
      if (blockR && id === rAgent) throw new Error('room-test cancel unavailable');
      await realCancel(id);
    };
    fresh = svc(daemon);
    fresh.start();
    const loadedR = fresh.store.get(r.id)!;
    // A new task on the SAME room must not bypass the old relay's unconfirmed turn.
    act(fresh, loadedR, 'task_start', { text: 'room-test-r3-same-new', executor: { provider: 'codex', mode: 'auto' } });
    await drive(fresh, loadedR, () => {
      const rel = loadedR.state.relays.at(-1);
      if (!rel || rel.lock.state === 'waiting') return true;
      return rel.dispatches.some(seq => loadedR.state.dispatches[seq]?.relayStep === 'execute');
    }, 30000);
    assert.equal(loadedR.state.relays.length, 2, '新派活是第二条接力');
    const newRelay = loadedR.state.relays.at(-1)!;
    const newExec = newRelay.dispatches.map(seq => loadedR.state.dispatches[seq]).find(d => d?.relayStep === 'execute');
    assert.equal(newExec?.phase ?? 'none', 'none', '同房间旧风险挡住新执行派发落地');
    assert.equal(newRelay.lock.state, 'waiting', '新接力等的是自己房间的历史风险');
    assert.equal(newRelay.lock.holderRoomId, r.id, '等待原因指向本房间的风险接力而非自己的锁');

    // Once the old turn is confirmed-ended the new task proceeds — exclusion is per dispatch,
    // not per room: the room's own valid lock claim is what it resumes on.
    blockR = false;
    await drive(fresh, loadedR, () => {
      const d = loadedR.state.relays.at(-1)!.dispatches.map(seq => loadedR.state.dispatches[seq]).find(x => x?.relayStep === 'execute');
      return d?.phase === 'accepted';
    }, 20000);
    assert.deepEqual(validateEvents(events(loadedR)), []);
  } finally {
    endFake(daemon);
    await old.stop(); await fresh?.stop(); await sleep(320); env.cleanup();
  }
});

test('T221 same-project waiters arbitrate on the lock, not on phantom risk; other projects unaffected', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】')
    ? { reply: '<<<交付说明>>>\nroom-test t221\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  const s = svc(daemon);
  try {
    const otherDir = fs.mkdtempSync(path.join(env.home, 'other-'));
    const other = s.createRoom(spec(otherDir, { shortName: 'room-test-071-r3-t221o' }));
    const a = s.createRoom(spec(env.project, { shortName: 'room-test-071-r3-t221a' }));
    const b = s.createRoom(spec(env.project, { shortName: 'room-test-071-r3-t221b' }));
    await open(s, other); await open(s, a); await open(s, b);

    // A runs long; B queues behind A's lock — not behind a phantom "queued tasks are risky".
    act(s, a, 'task_start', { text: 'room-test-071-r3-t221a', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, a, () => execD(a)?.phase === 'accepted');
    act(s, b, 'task_start', { text: 'room-test-071-r3-t221b', executor: { provider: 'codex', mode: 'auto' } });
    await until(() => eventsOf(b, 'lock_waiting').length >= 1, 8000, 'B 在等锁');
    assert.equal(relayOf(b).lock.holderRoomId, a.id, 'B 等的是持锁的 A');
    assert.equal(execD(b), undefined, 'B 未发出执行');
    // A different project is untouched.
    act(s, other, 'task_start', { text: 'room-test-071-r3-t221o', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, other, () => execD(other)?.phase === 'accepted', 15000);

    // Interrupting the waiter does not release the real holder's lock.
    act(s, b, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await until(() => Boolean(relayOf(b).closed), 10000, 'B 的等待收尾');
    assert.equal(eventsOf(b, 'lock_released').length, 0, 'B 未持锁：中断不写放锁');
    assert.equal(relayOf(a).lock.state, 'held', 'A 的锁不受影响');
    assert.equal(daemon.agents.get(executorAgent(a)!)!.status, 'running', 'A 的执行继续');
    assert.deepEqual(validateEvents(events(b)), []);
  } finally {
    endFake(daemon);
    await s.stop(); env.cleanup();
  }
});

// ------------------------------------------------------------------ R153 / T222–T223

test('T222 ordinary read-only discussion does not claim the project: the task starts on its own lock', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('room-test-r3-readonly')
    ? { reply: 'room-test discussion only', delayMs: 120_000 }
    : text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test pending\n<<<交付说明结束>>>', delayMs: 120_000 } : null });
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    // p1 is Claude Plan (read-only), p2 stays free to verify — the action permits this task.
    act(s, room, 'say', { to: ['p1'], text: 'room-test-r3-readonly', mode: 'none' });
    await drive(s, room, () => Object.values(room.state.dispatches).some(d => d.participantId === 'p1' && d.phase === 'accepted'));
    act(s, room, 'task_start', { text: 'room-test-r3-independent', executor: { provider: 'codex', mode: 'auto' }, verifier: 'p2' });
    await drive(s, room, () => execD(room)?.phase === 'accepted', 15000);
    assert.equal(room.state.relays[0].lock.holderRoomId, room.id, '自己合法持锁');
    assert.equal(eventsOf(room, 'lock_waiting').length, 0, '没有自等待记录');
    assert.equal(daemon.agents.get(executorAgent(room)!)!.sends.length, 1, '执行正文已发出');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally {
    endFake(daemon);
    await s.stop(); env.cleanup();
  }
});

test('T223 another room\'s discussion and recorder work never gate a same-project task', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('room-test-r3-otherroom')
    ? { reply: 'room-test discussion only', delayMs: 120_000 }
    : text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test t223\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  const s = svc(daemon);
  try {
    const c = s.createRoom(spec(env.project, { shortName: 'room-test-071-r3-t223c' }));
    const b = s.createRoom(spec(env.project, { shortName: 'room-test-071-r3-t223b' }));
    await open(s, c); await open(s, b);
    // C's ordinary discussion is running long (and its recorder may compact) — neither gates B.
    act(s, c, 'say', { to: ['p1'], text: 'room-test-r3-otherroom', mode: 'none' });
    await drive(s, c, () => Object.values(c.state.dispatches).some(d => d.participantId === 'p1' && d.phase === 'accepted'));
    act(s, b, 'task_start', { text: 'room-test-071-r3-t223b', executor: { provider: 'codex', mode: 'auto' }, verifier: 'p2' });
    await drive(s, b, () => execD(b)?.phase === 'accepted', 15000);
    assert.equal(eventsOf(b, 'lock_waiting').length, 0, 'B 没有等锁');
    assert.equal(daemon.agents.get(executorAgent(b)!)!.status, 'running', 'B 的执行在跑');
    assert.ok(Object.values(c.state.dispatches).some(d => d.participantId === 'p1' && d.phase === 'accepted'), 'C 的讨论仍在进行');
    assert.deepEqual(validateEvents(events(b)), []);
  } finally {
    endFake(daemon);
    await s.stop(); env.cleanup();
  }
});

// ------------------------------------------------------------------ R154 / T224–T226

/** The 5bcde23-style anomaly prefix: the open relay's execute accepted, the lock held, then
 *  room_closed — the shape the recovery repair finishes. Synthetic validator fixture. */
function anomalyPrefix(room: Room): { base: RoomEvent[]; d: { messageId: string; participantId: string }; relayId: string; x1Agent: string | null; p1Agent: string | null; project: string } {
  const relay = room.state.relays.find(r => !r.closed) ?? room.state.relays[0];
  const d = Object.values(room.state.dispatches).find(x => x.relayStep === 'execute' && x.relayId === relay.id)!;
  const x1Agent = room.state.executors.find(x => x.participant_id === relay.executorId)?.agentId ?? null;
  const base = [...room.events, finalizeEvent({ event: 'room_closed', outcome: 'finished' } as never, room.id, room.events.length + 1, room.events.at(-1)!.ts)];
  return { base, d: { messageId: d.messageId, participantId: d.participantId }, relayId: relay.id, x1Agent, p1Agent: room.state.participants[0].agentId, project: room.state.projectDir };
}
const REC = '0.7.1-r1';
const app = (prefix: RoomEvent[], room: Room, draft: object) => [...prefix, finalizeEvent(draft as never, room.id, prefix.length + 1, prefix.at(-1)!.ts)];

test('T224 on one anomaly prefix: a targeted interrupt passes, wrong participant/agent/message is rejected', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】')
    ? { reply: '<<<交付说明>>>\nroom-test pending\n<<<交付说明结束>>>', delayMs: 120_000 } : null });
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-r3-validation', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execD(room)?.phase === 'accepted');
    const f = anomalyPrefix(room);
    assert.deepEqual(validateEvents(f.base), [], 'control: the anomaly prefix itself is recognized');

    // Correct target: x1's dispatch, participant and live session — the legal recovery line.
    const correct = app(f.base, room, { event: 'interrupt_requested', participant_id: f.d.participantId, agent_id: f.x1Agent, messageId: f.d.messageId, reason: 'test recovery', error: null, recovery: REC });
    assert.deepEqual(validateEvents(correct), [], '正例：目标与会话都指向 x1');
    // Wrong participant on the right messageId.
    const wrongPid = app(f.base, room, { event: 'interrupt_requested', participant_id: 'p1', agent_id: f.p1Agent, messageId: f.d.messageId, reason: 'test', error: null, recovery: REC });
    // Right participant but another participant's session.
    const wrongAgent = app(f.base, room, { event: 'interrupt_requested', participant_id: f.d.participantId, agent_id: f.p1Agent, messageId: f.d.messageId, reason: 'test', error: null, recovery: REC });
    // A messageId that was never queued.
    const wrongMsg = app(f.base, room, { event: 'interrupt_requested', participant_id: f.d.participantId, agent_id: f.x1Agent, messageId: 'dr-nonexistent-1', reason: 'test', error: null, recovery: REC });
    for (const [name, variant] of [['wrongPid', wrongPid], ['wrongAgent', wrongAgent], ['wrongMsg', wrongMsg]] as const) {
      const issues = validateEvents(variant);
      assert.ok(issues.length > 0, `${name} 必须被定位拒绝`);
    }
    assert.ok(validateEvents(wrongPid).some(x => x.seq === f.base.length + 1), '问题定位到追加行');
    assert.ok(validateEvents(wrongAgent).some(x => x.seq === f.base.length + 1));
    assert.ok(validateEvents(wrongMsg).some(x => x.seq === f.base.length + 1));
  } finally {
    endFake(daemon);
    await s.stop(); env.cleanup();
  }
});

test('T225 on the same prefix: closing node/lock/relay while the turn is open is rejected; the legal order passes', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】')
    ? { reply: '<<<交付说明>>>\nroom-test pending\n<<<交付说明结束>>>', delayMs: 120_000 } : null });
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-r3-order', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execD(room)?.phase === 'accepted');
    const f = anomalyPrefix(room);
    const key = projectKey(f.project);

    // x1's turn is still open — every close step is premature.
    const premature = app(f.base, room, { event: 'relay_node', relay_id: f.relayId, node: 'closed', text: 'test close', outcome: 'ended', reason: 'test', verdict: null, recovery: REC });
    const p2 = app(premature, room, { event: 'lock_released', relay_id: f.relayId, project_key: key, recovery: REC });
    const p3 = app(p2, room, { event: 'relay_closed', relay_id: f.relayId, outcome: 'ended', note: '', verdict: null, reason: 'test', recovery: REC });
    for (const [name, variant] of [['node', premature], ['lock', p2], ['closed', p3]] as const) {
      assert.ok(validateEvents(variant).length > 0, `${name}: 回合未结束就收尾必须被拒`);
    }

    // Legal order on the same prefix: interrupt → turn ended → confirm → node → lock → close.
    let legal = app(f.base, room, { event: 'interrupt_requested', participant_id: f.d.participantId, agent_id: f.x1Agent, messageId: f.d.messageId, reason: 'test recovery', error: null, recovery: REC });
    legal = app(legal, room, { event: 'turn_canceled', participant_id: f.d.participantId, agent_id: f.x1Agent, messageId: f.d.messageId, reason: '已请求中断', run_ms: 10, wait_ms: 0, recovery: REC });
    legal = app(legal, room, { event: 'interrupt_confirmed', participant_id: f.d.participantId, recovery: REC });
    legal = app(legal, room, { event: 'relay_node', relay_id: f.relayId, node: 'closed', text: 'test close', outcome: 'ended', reason: 'test', verdict: null, recovery: REC });
    legal = app(legal, room, { event: 'lock_released', relay_id: f.relayId, project_key: key, recovery: REC });
    legal = app(legal, room, { event: 'relay_closed', relay_id: f.relayId, outcome: 'ended', note: '', verdict: null, reason: 'test', recovery: REC });
    assert.deepEqual(validateEvents(legal), [], '合法收尾序列在同一前缀上通过');

    // Order violations on a prefix whose turn IS ended: lock before node, close before release.
    let ended = app(f.base, room, { event: 'turn_canceled', participant_id: f.d.participantId, agent_id: f.x1Agent, messageId: f.d.messageId, reason: 'test', run_ms: 0, wait_ms: 0, recovery: REC });
    const lockEarly = app(ended, room, { event: 'lock_released', relay_id: f.relayId, project_key: key, recovery: REC });
    assert.ok(validateEvents(lockEarly).length > 0, '节点落地前放锁被拒');
    const withNode = app(ended, room, { event: 'relay_node', relay_id: f.relayId, node: 'closed', text: 'test', outcome: 'ended', reason: 'test', verdict: null, recovery: REC });
    const closeEarly = app(withNode, room, { event: 'relay_closed', relay_id: f.relayId, outcome: 'ended', note: '', verdict: null, reason: 'test', recovery: REC });
    assert.ok(validateEvents(closeEarly).length > 0, '放锁前关接力被拒');
    // A lock release that names another project does not discharge this relay's held lock.
    const wrongKey = app(withNode, room, { event: 'lock_released', relay_id: f.relayId, project_key: 'deadbeef'.repeat(4), recovery: REC });
    assert.ok(validateEvents(wrongKey).length > 0, '项目归属不符的放锁被拒');
  } finally {
    endFake(daemon);
    await s.stop(); env.cleanup();
  }
});

test('T226 on the same prefix: duplicate terminals, unfounded tagged lines and wrong relays are rejected', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  // Only the second task's execute is slow — the first finishes quickly and closes its relay.
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('room-test-r3-dup')
    ? { reply: '<<<交付说明>>>\nroom-test pending\n<<<交付说明结束>>>', delayMs: 120_000 } : null });
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    // A first task completes normally — its closed relay is the "wrong relay" below; the second
    // task's accepted execute is the anomaly the prefix carries.
    act(s, room, 'task_start', { text: 'room-test-r3-first', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => Boolean(room.state.relays[0].closed), 20000);
    const closedRelayId = room.state.relays[0].id;
    act(s, room, 'task_start', { text: 'room-test-r3-dup', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => room.state.relays.length === 2 && Object.values(room.state.dispatches).some(d => d.relayStep === 'execute' && d.relayId === room.state.relays[1].id && d.phase === 'accepted'), 20000);
    const f = anomalyPrefix(room);
    const key = projectKey(f.project);

    // Fold the turn legally first, then every duplicate/mistargeted line must fail.
    let prefix = app(f.base, room, { event: 'interrupt_requested', participant_id: f.d.participantId, agent_id: f.x1Agent, messageId: f.d.messageId, reason: 'test', error: null, recovery: REC });
    prefix = app(prefix, room, { event: 'turn_canceled', participant_id: f.d.participantId, agent_id: f.x1Agent, messageId: f.d.messageId, reason: 'test', run_ms: 0, wait_ms: 0, recovery: REC });
    const dupCancel = app(prefix, room, { event: 'turn_canceled', participant_id: f.d.participantId, agent_id: f.x1Agent, messageId: f.d.messageId, reason: 'test', run_ms: 0, wait_ms: 0, recovery: REC });
    assert.ok(validateEvents(dupCancel).length > 0, '重复终态被拒');
    const noDebtConfirm = app(f.base, room, { event: 'interrupt_confirmed', participant_id: f.d.participantId, recovery: REC });
    assert.ok(validateEvents(noDebtConfirm).length > 0, '没有 pending 的确认被拒');
    const confirmed = app(prefix, room, { event: 'interrupt_confirmed', participant_id: f.d.participantId, recovery: REC });
    const dupConfirm = app(confirmed, room, { event: 'interrupt_confirmed', participant_id: f.d.participantId, recovery: REC });
    assert.ok(validateEvents(dupConfirm).length > 0, '重复中断确认被拒');
    // A tagged stop naming an already-ended turn has no anomaly to answer.
    const unfounded = app(prefix, room, { event: 'stop', reason: 'outcome_unknown', message: 'test', detail: { blocking: true, participant_id: f.d.participantId, messageId: f.d.messageId }, recovery: REC });
    assert.ok(validateEvents(unfounded).length > 0, '对已终结回合的带标停点被拒');
    // A relay that never existed cannot be closed or released.
    const ghostNode = app(prefix, room, { event: 'relay_node', relay_id: 'r99', node: 'closed', text: 'test', outcome: 'ended', reason: 'test', verdict: null, recovery: REC });
    assert.ok(validateEvents(ghostNode).length > 0, '不存在的接力节点被拒');
    const ghostLock = app(prefix, room, { event: 'lock_released', relay_id: 'r99', project_key: key, recovery: REC });
    assert.ok(validateEvents(ghostLock).length > 0, '不存在的接力放锁被拒');
    // The first relay really exists but is closed and holds nothing — naming it borrows nothing.
    const wrongRelayLock = app(prefix, room, { event: 'lock_released', relay_id: closedRelayId, project_key: key, recovery: REC });
    assert.ok(validateEvents(wrongRelayLock).length > 0, '已关且未持锁的接力不能借 held 锁放行');
    const wrongRelayClose = app(prefix, room, { event: 'relay_closed', relay_id: closedRelayId, outcome: 'ended', note: '', verdict: null, reason: 'test', recovery: REC });
    assert.ok(validateEvents(wrongRelayClose).length > 0, '重复关已关接力被拒');
  } finally {
    endFake(daemon);
    await s.stop(); env.cleanup();
  }
});
