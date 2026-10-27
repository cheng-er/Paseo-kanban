// 0.7.1-r1 (R141–R144 / T185–T197): the durable close. A room never writes room_closed and never
// frees its project while a related turn's stop is unconfirmed — the same rule for finish, abandon
// and task_interrupt, one room-scoped driver each, and an upgrade recovery that checks the real
// session before it repairs a record an older version left unsafe.
//
// Ported from the independent r1 probes (acceptance/codex-0.7.1-20260918/settle-review.test.ts,
// upgrade-review.test.ts). The originals waited for the buggy close to land before checking the
// still-running turn; per R146 these assert the fixed behaviour instead: while a stop is
// unconfirmed the room stays "closing" and the project stays owned, then a confirmed stop, then
// exactly one legal close.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome, until } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, open, service, sleep, spec, taskResponder } from './helpers/task.ts';
import { openStops } from '../shared/core/context.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { projectKey, readLock } from '../server/store.ts';
import { service as oldService, spec as oldSpec, open as oldOpen, act as oldAct, drive as oldDrive, taskResponder as oldTaskResponder, FakeDaemon as OldFakeDaemon, SendError } from './helpers/legacy-0.7.0.ts';
import type { RoomService } from '../server/engine.ts';
import type { Room } from '../server/store.ts';

const svc = (daemon: FakeDaemon) => {
  const s = service(daemon);
  s.catalog.defaults.worker.waitSliceMs = 30;
  return s;
};
const ticks = async (s: RoomService, n = 30) => { for (let i = 0; i < n; i++) { await s.tick(); await sleep(15); } };
const driveFor = async (s: RoomService, ms: number) => { const end = Date.now() + ms; while (Date.now() < end) { await s.tick(); await sleep(50); } };
const execD = (room: Room) => relayOf(room).dispatches.map(seq => room.state.dispatches[seq]).find(d => d?.relayStep === 'execute');
const relayOf = (room: Room) => room.state.relays.at(-1)!;
const executorAgent = (room: Room) => room.state.executors.find(x => x.participant_id === relayOf(room).executorId)?.agentId ?? null;
const cancelLog = (daemon: FakeDaemon, agentId: string | null) => daemon.log.filter(l => l === `cancel ${agentId}`);
const recoveries = (room: Room) => events(room).filter(e => e.recovery === '0.7.1-r1');
const closedNodes = (room: Room, relayId: string) => eventsOf(room, 'relay_node').filter(e => e.relay_id === relayId && e.node === 'closed');

/** node → unlock → relay_closed: the durable close state lands before the lock is freed (R137/R142). */
function seqOrder(room: Room): boolean {
  const all = events(room);
  const at = (pick: (e: (typeof all)[number]) => boolean) => all.find(pick)?.seq ?? -1;
  const node = at(e => e.event === 'relay_node' && e.node === 'closed');
  const unlock = at(e => e.event === 'lock_released');
  const closed = at(e => e.event === 'relay_closed');
  return node > 0 && unlock > node && closed > unlock;
}

for (const action of ['finish', 'abandon'] as const) {
  test(`T185/T186 ${action} while the stop call fails: still closing, project still owned, then a confirmed close`, async () => {
    const env = tempHome();
    const daemon = new FakeDaemon();
    daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r1 late work\n<<<交付说明结束>>>', writeFile: `r1-${action}.txt`, delayMs: 60_000 } : null });
    const s = svc(daemon);
    try {
      const room = s.createRoom(spec(env.project));
      const room2 = s.createRoom(spec(env.project)); // a second room on the same project
      await open(s, room); await open(s, room2);
      act(s, room, 'task_start', { text: 'room-test-071-r1 running task', executor: { provider: 'codex', mode: 'auto' } });
      await drive(s, room, () => execD(room)?.phase === 'accepted');
      const realCancel = daemon.cancel.bind(daemon);
      let unavailable = true;
      daemon.cancel = async id => { daemon.log.push(`cancel ${id}`); if (unavailable) throw new Error('room-test cancel unavailable'); await realCancel(id); };
      act(s, room, action, action === 'finish' ? { note: 'room-test r1 end', end_relay: true } : {});
      await drive(s, room, () => openStops(room.state).some(x => x.reason === 'stop_unconfirmed'), 10000);

      // R141/R142: while the stop is unconfirmed the room is "closing", never closed — the intent
      // is durable, the lock really held, the turn really running, and nothing is folded as done.
      assert.equal(room.state.closed, null, '停止未确认：房间不能最终关闭');
      assert.equal(eventsOf(room, action === 'finish' ? 'finish_requested' : 'abandon_requested').length, 1, '关房意图已持久化');
      assert.equal(relayOf(room).closed, null, '派活仍在收尾');
      assert.equal(relayOf(room).lock.state, 'held', '锁记录仍持有');
      assert.equal(daemon.agents.get(executorAgent(room)!)!.status, 'running', '回合确实还在运行');
      assert.ok(cancelLog(daemon, executorAgent(room)).length >= 1, '停止调用确实发出过');
      const view = buildTalkView(room.state, s.catalog.capabilities, () => 'idle', new Date().toISOString(), 4000);
      assert.match(view.status.label, action === 'finish' ? /正在结束/ : /正在放弃/, '界面显示处理中而不是已结束');

      // The same project stays occupied: the competitor's task waits for the lock, sends nothing.
      act(s, room2, 'task_start', { text: 'room-test-071-r1 competing task', executor: { provider: 'codex', mode: 'auto' } });
      await ticks(s, 12);
      assert.equal(execD(room2), undefined, '第二房间的执行包还没排上');
      assert.ok(eventsOf(room2, 'lock_waiting').length >= 1, '第二房间在等锁');
      const competitorExecutor = room2.state.executors.filter(p => p.role === 'executor').at(-1)?.agentId ?? null;
      assert.equal(competitorExecutor === null || daemon.agents.get(competitorExecutor)?.sends.length, true, '第二执行方没有收到任何派发');

      // T188: once the stop interface works again the close lands in the right order, exactly once.
      unavailable = false;
      await until(() => room.state.closed !== null, 10000, 'closed after the stop is confirmed');
      assert.equal(room.state.closed!.outcome, action === 'finish' ? 'finished' : 'abandoned');
      assert.equal(relayOf(room).lock.state, 'released');
      assert.equal(closedNodes(room, 'r1').length, 1, '结束节点恰好一次');
      assert.equal(eventsOf(room, 'relay_closed').length, 1, '派活关闭恰好一次');
      assert.equal(eventsOf(room, 'lock_released').length, 1, '放锁恰好一次');
      assert.ok(seqOrder(room), 'durable 节点 → 放锁 → relay_closed');
      assert.equal(events(room).filter(e => e.event !== 'sessions_archived').at(-1)!.event, 'room_closed', 'room_closed 之后除归档外没有补写常规事件');
      assert.deepEqual(validateEvents(events(room)), []);

      // Only now does the competitor acquire the project and actually run.
      await drive(s, room2, () => execD(room2)?.phase === 'accepted', 15000);
      assert.equal(daemon.agents.get(room2.state.executors.filter(p => p.role === 'executor').at(-1)!.agentId!)!.status, 'running', '放行后第二执行方才开工');
      assert.deepEqual(validateEvents(events(room2)), []);
    } finally { await s.stop(); env.cleanup(); }
  });
}

test('T187 interrupt pending + finish outlasts the old 30s window: still closing, lock effective, then recovers', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r1 t187\n<<<交付说明结束>>>', writeFile: 'r1-t187.txt', delayMs: 60_000 } : null });
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    const room2 = s.createRoom(spec(env.project));
    await open(s, room); await open(s, room2);
    act(s, room, 'task_start', { text: 'room-test-071-r1 t187', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execD(room)?.phase === 'accepted');
    const realCancel = daemon.cancel.bind(daemon);
    let unavailable = true;
    daemon.cancel = async id => { daemon.log.push(`cancel ${id}`); if (unavailable) throw new Error('room-test cancel unavailable'); await realCancel(id); };
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await drive(s, room, () => openStops(room.state).some(x => x.reason === 'stop_unconfirmed'), 10000);
    act(s, room, 'finish', { note: 'room-test r1 close while stopping', end_relay: true });

    // The old implementation closed the room 30 seconds into an unconfirmed stop. The correct
    // behaviour never does — this check deliberately outlasts that original window.
    await driveFor(s, 31_000);
    assert.equal(room.state.closed, null, '超过旧的 30 秒等待期限仍未关闭');
    assert.equal(relayOf(room).lock.state, 'held', '锁仍由本房间持有');
    assert.equal(daemon.agents.get(executorAgent(room)!)!.status, 'running', '回合仍在运行');
    const view = buildTalkView(room.state, s.catalog.capabilities, () => 'idle', new Date().toISOString(), 4000);
    assert.match(view.status.label, /正在结束/, '界面仍显示处理中');

    // The lock is effective, not just recorded: a same-project competitor cannot start.
    act(s, room2, 'task_start', { text: 'room-test-071-r1 t187 competitor', executor: { provider: 'codex', mode: 'auto' } });
    await ticks(s, 12);
    assert.equal(execD(room2), undefined, '第二房间仍在等锁');
    assert.equal(readLock(projectKey(env.project))?.room_id, room.id, '锁文件仍写着本房间');

    unavailable = false;
    await until(() => room.state.closed !== null, 10000, 'closed after the stop is confirmed');
    assert.equal(room.state.closed!.outcome, 'finished');
    assert.equal(eventsOf(room, 'relay_closed').length, 1);
    assert.equal(eventsOf(room, 'lock_released').length, 1);
    assert.equal(events(room).filter(e => e.event !== 'sessions_archived').at(-1)!.event, 'room_closed');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await s.stop(); env.cleanup(); }
});

test('T189 a close with nothing to stop is not slowed: finish, abandon and a normal task all behave', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = svc(daemon);
  try {
    const idle1 = s.createRoom(spec(env.project, { shortName: 'room-test-071-r1-idle1' }));
    await open(s, idle1);
    act(s, idle1, 'finish', { note: 'room-test r1 idle finish' });
    await until(() => idle1.state.closed !== null, 8000, 'idle room closes');
    assert.equal(idle1.state.closed!.outcome, 'finished');
    assert.ok(fs.existsSync(path.join(idle1.recordDir, '结论.md')), '结论照常写');
    assert.equal(events(idle1).at(-1)!.event, 'room_closed');
    assert.deepEqual(validateEvents(events(idle1)), []);

    const idle2 = s.createRoom(spec(env.project, { shortName: 'room-test-071-r1-idle2' }));
    await open(s, idle2);
    act(s, idle2, 'abandon');
    await until(() => idle2.state.closed !== null, 8000, 'idle abandon closes');
    assert.equal(idle2.state.closed!.outcome, 'abandoned');
    assert.equal(eventsOf(idle2, 'abandon_requested').length, 1);
    assert.deepEqual(validateEvents(events(idle2)), []);

    // A normal task still runs to automatic acceptance end to end.
    const room = s.createRoom(spec(env.project, { shortName: 'room-test-071-r1-normal' }));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071-r1 normal task', executor: { provider: 'codex', mode: 'auto' } });
    const relay = await closedRelay(s, room);
    assert.equal(relay.closed?.outcome, 'completed');
    assert.equal(relay.lock.state, 'released');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await s.stop(); env.cleanup(); }
});

test('T190 restart with the close intent durable: the original finish/abandon completes, nothing resent or repeated', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r1 t190\n<<<交付说明结束>>>', writeFile: 'r1-t190.txt', delayMs: 60_000 } : null });
  const s = svc(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071-r1 t190', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execD(room)?.phase === 'accepted');
    const realCancel = daemon.cancel.bind(daemon);
    let unavailable = true;
    daemon.cancel = async id => { daemon.log.push(`cancel ${id}`); if (unavailable) throw new Error('room-test cancel unavailable'); await realCancel(id); };
    act(s, room, 'finish', { note: 'room-test r1 durable finish', end_relay: true });
    await drive(s, room, () => openStops(room.state).some(x => x.reason === 'stop_unconfirmed'), 10000);
    const d = execD(room)!;
    const beforeSends = daemon.agents.get(executorAgent(room)!)!.sends.length;
    // The process dies between the durable intent and the confirmed stop.
    await s.stop();

    fresh = svc(daemon);
    fresh.start();
    const loaded = fresh.store.get(room.id)!;
    assert.equal(loaded.state.closed, null);
    assert.equal(loaded.state.finish?.outcome, 'finished', '意图在重载后仍在');

    unavailable = false;
    await until(() => loaded.state.closed !== null, 10000, 'close completes after reload');
    assert.equal(loaded.state.closed!.outcome, 'finished', '完成的是原 finish 目标');
    assert.equal(daemon.agents.get(executorAgent(loaded)!)!.sends.length, beforeSends, '不重发执行正文');
    assert.equal(closedNodes(loaded, 'r1').length, 1);
    assert.equal(eventsOf(loaded, 'relay_closed').length, 1);
    assert.equal(eventsOf(loaded, 'lock_released').length, 1);
    assert.equal(events(loaded).filter(e => e.event !== 'sessions_archived').at(-1)!.event, 'room_closed');
    assert.deepEqual(validateEvents(events(loaded)), []);
    assert.ok(eventsOf(loaded, 'interrupt_requested').some(e => e.messageId === d.messageId), '中断意图已持久化');
  } finally { await s.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T191 a stalled stop in project A never blocks the settle of project B with the same relay id', async () => {
  const env = tempHome();
  const projectB = path.join(env.home, 'project-b');
  fs.mkdirSync(projectB);
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r1 t191\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  const s = svc(daemon);
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  try {
    const a = s.createRoom(spec(env.project, { shortName: 'room-test-071-r1-a' }));
    const b = s.createRoom(spec(projectB, { shortName: 'room-test-071-r1-b' }));
    await open(s, a); await open(s, b);
    act(s, a, 'task_start', { text: 'room-test-071-r1 t191 a', executor: { provider: 'codex', mode: 'auto' } });
    act(s, b, 'task_start', { text: 'room-test-071-r1 t191 b', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, a, () => execD(a)?.phase === 'accepted');
    await drive(s, b, () => execD(b)?.phase === 'accepted');
    assert.equal(relayOf(a).id, relayOf(b).id, '两个房间碰巧都是 r1 —— 正是旧键的冲突形态');

    const realCancel = daemon.cancel.bind(daemon);
    let aEntered = false;
    let bCalls = 0;
    daemon.cancel = async id => {
      if (id === executorAgent(a)) { aEntered = true; await barrier; }
      if (id === executorAgent(b)) bCalls++;
      return realCancel(id);
    };
    act(s, a, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await until(() => aEntered, 10000, 'A 的停止进入屏障');
    act(s, b, 'task_interrupt', { expect: { relay_id: 'r1' } });
    // R143: settle keys are room-scoped — B's stop goes out while A's is still inside the barrier.
    await until(() => Boolean(relayOf(b).closed), 10000, 'B 的收尾独立完成');
    assert.ok(bCalls >= 1, 'B 的停止调用在 A 被屏障期间就发出了');
    assert.equal(relayOf(b).closed!.outcome, 'interrupted');
    assert.equal(relayOf(a).closed, null, 'A 仍在等自己的停止返回');

    release();
    await until(() => Boolean(relayOf(a).closed), 10000, 'A 随后也完成');
    assert.equal(relayOf(a).closed!.outcome, 'interrupted');
    assert.deepEqual(validateEvents(events(a)), []);
    assert.deepEqual(validateEvents(events(b)), []);
  } finally { release(); await s.stop(); env.cleanup(); }
});

test('T192 interrupting the lock waiter leaves the holder untouched: A keeps the lock, B closes empty-handed', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r1 t192\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  const s = svc(daemon);
  try {
    const a = s.createRoom(spec(env.project, { shortName: 'room-test-071-r1-a' }));
    const b = s.createRoom(spec(env.project, { shortName: 'room-test-071-r1-b' }));
    await open(s, a); await open(s, b);
    act(s, a, 'task_start', { text: 'room-test-071-r1 t192 a', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, a, () => execD(a)?.phase === 'accepted');
    act(s, b, 'task_start', { text: 'room-test-071-r1 t192 b', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, b, () => eventsOf(b, 'lock_waiting').length >= 1);
    assert.equal(relayOf(b).lock.state, 'waiting');

    act(s, b, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await until(() => Boolean(relayOf(b).closed), 10000, 'B 立即结束');
    assert.equal(relayOf(b).closed!.outcome, 'interrupted');
    // B never held the lock and never created a turn: nothing is released, nothing is canceled.
    assert.equal(eventsOf(b, 'lock_released').length, 0, 'B 不写放锁');
    assert.equal(b.state.executors.filter(p => p.role === 'executor').at(-1)?.agentId ?? null, null, 'B 的执行方会话从未创建');
    assert.equal(relayOf(a).lock.state, 'held', 'A 的锁不受影响');
    assert.equal(readLock(projectKey(env.project))?.room_id, a.id, '锁文件仍是 A 的');
    assert.equal(daemon.agents.get(executorAgent(a)!)!.status, 'running', 'A 的回合还在运行');
    assert.deepEqual(validateEvents(events(b)), []);

    // Cleanup: interrupt A and let it settle so the temp project is free.
    act(s, a, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await until(() => Boolean(relayOf(a).closed), 10000, 'A 收尾');
    assert.deepEqual(validateEvents(events(a)), []);
  } finally { await s.stop(); env.cleanup(); }
});

test('T193 a settle stuck in room A does not stall a clean close in room C', async () => {
  const env = tempHome();
  const projectB = path.join(env.home, 'project-b');
  const projectC = path.join(env.home, 'project-c');
  fs.mkdirSync(projectB); fs.mkdirSync(projectC);
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r1 t193\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  const s = svc(daemon);
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  try {
    const a = s.createRoom(spec(env.project, { shortName: 'room-test-071-r1-a' }));
    const c = s.createRoom(spec(projectC, { shortName: 'room-test-071-r1-c' }));
    await open(s, a); await open(s, c);
    act(s, a, 'task_start', { text: 'room-test-071-r1 t193 a', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, a, () => execD(a)?.phase === 'accepted');
    const realCancel = daemon.cancel.bind(daemon);
    daemon.cancel = async id => { daemon.log.push(`cancel ${id}`); if (id === executorAgent(a)) await barrier; await realCancel(id); };
    act(s, a, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await until(() => daemon.log.includes(`cancel ${executorAgent(a)}`), 10000, 'A 的停止进入屏障');

    // C is a different project with no live turns: its finish must land while A's settle is stuck.
    act(s, c, 'finish', { note: 'room-test r1 idle close' });
    await until(() => c.state.closed !== null, 10000, 'C 正常关闭');
    assert.equal(c.state.closed!.outcome, 'finished');
    assert.equal(relayOf(a).closed, null, 'A 仍在屏障里');
    assert.deepEqual(validateEvents(events(c)), []);
  } finally { release(); await s.stop(); env.cleanup(); }
});

test('T194 a real 0.7.0 leftover — closed relay, accepted turn still running — is stopped, confirmed, then folded', async () => {
  const env = tempHome();
  // The daemon belongs to the old tree too: the 0.7.0 helpers are typed on it, and it is
  // structurally identical so the candidate service accepts it as a RoomAdapter.
  const daemon = new OldFakeDaemon();
  daemon.responder = oldTaskResponder({ extra: (_a: { title: string }, text: string) => text.includes('派活 1 · 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r1 0.7.0 leftover\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  // The old service is the real 0.7.0 implementation from the main checkout: it writes the
  // reachable failure (send landed, outcome recorded unknown, relay closed anyway).
  const old = oldService(daemon);
  let fresh: RoomService | undefined;
  const originalSend = daemon.send.bind(daemon);
  daemon.send = async (id, text, messageId) => {
    await originalSend(id, text, messageId);
    if (text.includes('派活 1 · 执行】')) throw new SendError('agent_request_outcome_unknown', 'outcome_unknown');
  };
  try {
    const room = old.createRoom(oldSpec(env.project));
    await oldOpen(old, room);
    oldAct(old, room, 'task_start', { text: 'room-test-071-r1 reproduce 0.7.0 failure', executor: { provider: 'codex', mode: 'auto' } });
    await oldDrive(old, room, () => Boolean(room.state.relays[0].closed), 15000);
    const executor = room.state.executors[0].agentId!;
    const messageId = Object.values(room.state.dispatches).find(d => d.relayStep === 'execute')!.messageId;
    assert.equal(room.state.relays[0].closed !== null, true, '0.7.0 确实提前关了派活');
    assert.equal(daemon.agents.get(executor)!.status, 'running', '回合确实还在运行 —— 真实遗留');
    await old.stop();

    fresh = svc(daemon as unknown as FakeDaemon);
    fresh.start();
    const loaded = fresh.store.get(room.id)!;
    await until(() => loaded.state.dispatches[loaded.state.byMessageId[messageId]]?.phase === 'canceled', 10000, '恢复折叠遗留派发');

    const folded = eventsOf(loaded, 'turn_canceled').find(e => e.messageId === messageId);
    assert.equal(folded?.recovery, '0.7.1-r1', '恢复写入带来源标记');
    assert.ok(daemon.log.filter(l => l === `cancel ${executor}`).length >= 1, '先发出真实停止调用');
    assert.equal(daemon.agents.get(executor)!.status, 'idle', '回合确认已结束才折叠');
    assert.equal(daemon.agents.get(executor)!.sends.filter(m => m === messageId).length, 1, '不重发旧正文');
    assert.ok(!openStops(loaded.state).some(x => x.detail.messageId === messageId), '遗留停点按确认结果清掉');
    assert.ok(eventsOf(loaded, 'stop_cleared').some(e => e.recovery === '0.7.1-r1'), '清点也带恢复标记');
    assert.equal(eventsOf(loaded, 'relay_closed').length, 1, '不重复写派活关闭');
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { for (const a of daemon.agents.values()) a.status = 'closed'; await old.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T195 a 5bcde23 leftover — room_closed over an unconfirmed stop — is repaired into a valid record', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r1 t195\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  const s = svc(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071-r1 t195', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execD(room)?.phase === 'accepted');
    const realCancel = daemon.cancel.bind(daemon);
    daemon.cancel = async id => { daemon.log.push(`cancel ${id}`); throw new Error('room-test cancel unavailable'); };
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await drive(s, room, () => openStops(room.state).some(x => x.reason === 'stop_unconfirmed'), 10000);
    const d = execD(room)!;
    // Craft the durable state 5bcde23 produced after its 30s wait: finish intent, room_closed,
    // an open dispatch on an open relay and the lock still held — all while the turn runs.
    room.append({ event: 'finish_requested', note: 'room-test r1 5bcde23 leftover', final_summary: false });
    room.append({ event: 'room_closed', outcome: 'finished' });
    assert.equal(room.state.closed?.outcome, 'finished');
    assert.equal(relayOf(room).lock.state, 'held');
    await s.stop();

    daemon.cancel = async id => { daemon.log.push(`cancel ${id}`); await realCancel(id); };
    fresh = svc(daemon);
    fresh.start();
    const loaded = fresh.store.get(room.id)!;
    await until(() => Boolean(relayOf(loaded).closed), 10000, '恢复把派活收尾完成');

    const dNow = loaded.state.dispatches[d.seq];
    assert.equal(dNow.phase, 'canceled', '未确认过的派发由恢复核实后折叠');
    const fold = eventsOf(loaded, 'turn_canceled').find(e => e.messageId === d.messageId);
    assert.equal(fold?.recovery, '0.7.1-r1');
    assert.ok(cancelLog(daemon, executorAgent(loaded)).length >= 1, '恢复发出真实停止');
    assert.equal(daemon.agents.get(executorAgent(loaded)!)!.status, 'idle', '确认结束才收尾');
    assert.equal(relayOf(loaded).lock.state, 'released', '恢复最终释放锁');
    assert.equal(readLock(projectKey(env.project)), null, '锁文件也清掉了');
    for (const e of recoveries(loaded)) assert.equal(e.recovery, '0.7.1-r1');
    assert.ok(recoveries(loaded).length >= 2, '恢复写入均带标记');
    assert.ok(!openStops(loaded.state).length, '遗留停点全部清掉');
    assert.deepEqual(validateEvents(events(loaded)), [], '修复后的记录合法');
  } finally { await s.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T196 three leftovers: queued never-sent, session actually gone, stop temporarily failing', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = svc(daemon);
  let fresh: RoomService | undefined;
  try {
    // (a) queued execute package, executor session never created — folds without touching Paseo.
    const a = s.createRoom(spec(env.project, { shortName: 'room-test-071-r1-t196a' }));
    await open(s, a);
    act(s, a, 'task_start', { text: 'room-test-071-r1 t196a', executor: { provider: 'codex', mode: 'auto' } });
    const stale = execD(a)!;
    assert.equal(stale.phase, 'queued');
    assert.equal(a.state.executors.filter(p => p.role === 'executor').at(-1)?.agentId ?? null, null, '执行方会话还没建');
    const relay = relayOf(a);
    room_appendOrphanTail(a, relay.id, relay.lock.projectKey ?? projectKey(env.project));
    await s.stop();

    fresh = svc(daemon);
    fresh.start();
    const aL = fresh.store.get(a.id)!;
    await until(() => aL.state.dispatches[stale.seq].phase === 'canceled', 8000, 'queued 无会话：直接核实折叠');
    const fold = eventsOf(aL, 'turn_canceled').find(e => e.messageId === stale.messageId);
    assert.equal(fold?.recovery, '0.7.1-r1');
    assert.equal(fold?.agent_id, null);
    assert.ok(![...daemon.agents.values()].some(x => x.sends.includes(stale.messageId)), '正文从未发出');
    assert.ok(!daemon.log.some(l => l.startsWith('cancel')), '没有会话可停：不发停止调用');
    assert.deepEqual(validateEvents(events(aL)), []);
    await fresh.stop(); fresh = undefined;
  } finally { await s.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T196b a queued leftover whose session exists but is already closed folds without waking it', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = svc(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071-r1 t196b first', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(s, room);
    const executor = room.state.executors.filter(p => p.role === 'executor').at(-1)!.agentId!;
    daemon.restart(); // the daemon bounced: every session is closed, nothing in the record knows yet
    act(s, room, 'task_start', { text: 'room-test-071-r1 t196b reuse', executor: { provider: 'codex', mode: 'auto' } });
    const stale = execD(room)!;
    assert.equal(stale.phase, 'queued');
    const relay = relayOf(room);
    room_appendOrphanTail(room, relay.id, relay.lock.projectKey ?? projectKey(env.project));
    await s.stop();

    fresh = svc(daemon);
    fresh.start();
    const loaded = fresh.store.get(room.id)!;
    await until(() => loaded.state.dispatches[stale.seq].phase === 'canceled', 8000, '会话已关：核实后折叠');
    const fold = eventsOf(loaded, 'turn_canceled').find(e => e.messageId === stale.messageId);
    assert.equal(fold?.recovery, '0.7.1-r1');
    assert.equal(daemon.agents.get(executor)!.status, 'closed', '已关会话没有被唤醒');
    assert.ok(!daemon.log.includes(`cancel ${executor}`), '已关会话不发停止');
    assert.ok(!daemon.log.some(l => l === `send ${executor} ${stale.messageId}`), '不重发旧正文');
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await s.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T196c a live leftover with the stop failing: blocking reason kept, project protected, then folded', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r1 t196c\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  const s = svc(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071-r1 t196c', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execD(room)?.phase === 'accepted');
    const stale = execD(room)!;
    const relay = relayOf(room);
    room_appendOrphanTail(room, relay.id, relay.lock.projectKey ?? projectKey(env.project));
    await s.stop();

    const realCancel = daemon.cancel.bind(daemon);
    let unavailable = true;
    daemon.cancel = async id => { daemon.log.push(`cancel ${id}`); if (unavailable) throw new Error('room-test cancel unavailable'); await realCancel(id); };
    fresh = svc(daemon);
    fresh.start();
    const loaded = fresh.store.get(room.id)!;
    await until(() => openStops(loaded.state).some(x => x.reason === 'stop_unconfirmed' && x.detail.blocking === true), 10000, '恢复未确认：阻塞原因在');

    assert.equal(loaded.state.dispatches[stale.seq].phase, 'accepted', '未确认前不改成 canceled');
    assert.equal(daemon.agents.get(executorAgent(loaded)!)!.status, 'running', '回合仍运行');
    assert.throws(() => act(fresh!, loaded, 'task_start', { text: 'room-test-071-r1 t196c blocked', executor: { provider: 'codex', mode: 'auto' } }), /正在核对旧版本遗留的回合|不能派活/, '恢复未确认：新派活被挡');

    unavailable = false;
    await until(() => loaded.state.dispatches[stale.seq].phase === 'canceled', 10000, '确认后折叠');
    const fold = eventsOf(loaded, 'turn_canceled').find(e => e.messageId === stale.messageId);
    assert.equal(fold?.recovery, '0.7.1-r1');
    assert.ok(cancelLog(daemon, executorAgent(loaded)).length >= 1);
    assert.ok(!openStops(loaded.state).length, '确认后停点也清掉');
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await s.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T197 two abnormal records on one project, a mid-recovery exit, a repeated load: nothing lost, nothing replayed', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r1 t197\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  const s = svc(daemon);
  let fresh: RoomService | undefined;
  try {
    // Record 1 (5bcde23-style): room_closed over an unconfirmed stop — open dispatch, open relay,
    // lock file held, the executor turn still running.
    const a = s.createRoom(spec(env.project, { shortName: 'room-test-071-r1-t197a' }));
    await open(s, a);
    act(s, a, 'task_start', { text: 'room-test-071-r1 t197 a', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, a, () => execD(a)?.phase === 'accepted');
    const realCancel = daemon.cancel.bind(daemon);
    let unavailable = true;
    daemon.cancel = async id => { daemon.log.push(`cancel ${id}`); if (unavailable) throw new Error('room-test cancel unavailable'); await realCancel(id); };
    act(s, a, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await drive(s, a, () => openStops(a.state).some(x => x.reason === 'stop_unconfirmed'), 10000);
    a.append({ event: 'finish_requested', note: 'room-test r1 5bcde23 leftover', final_summary: false });
    a.append({ event: 'room_closed', outcome: 'finished' });
    const aD = execD(a)!;

    // Record 2 (same project): a room that closed while its task relay still waited for A's lock —
    // the relay is open, never held the lock, and never sent a turn.
    const b = s.createRoom(spec(env.project, { shortName: 'room-test-071-r1-t197b' }));
    await open(s, b);
    act(s, b, 'task_start', { text: 'room-test-071-r1 t197 b', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, b, () => eventsOf(b, 'lock_waiting').length >= 1);
    b.append({ event: 'room_closed', outcome: 'finished' });
    await s.stop();

    // First load with the stop still failing: A's recovery holds, B's leftover closes on its own,
    // and the project stays owned — a new room on the same project cannot start.
    fresh = svc(daemon);
    fresh.start();
    let aL = fresh.store.get(a.id)!;
    let bL = fresh.store.get(b.id)!;
    await until(() => openStops(aL.state).some(x => x.reason === 'stop_unconfirmed' && x.detail.recovery === '0.7.1-r1'), 10000, 'A 的恢复待确认');
    await until(() => Boolean(relayOf(bL).closed), 10000, 'B 的等锁派活由恢复补齐关闭');
    assert.equal(relayOf(bL).closed!.outcome, 'ended');
    assert.equal(eventsOf(bL, 'lock_released').length, 0, 'B 从未持锁：恢复不写放锁');
    assert.equal(readLock(projectKey(env.project))?.room_id, a.id, 'B 的收尾不动 A 的锁文件');
    assert.equal(relayOf(aL).lock.state, 'held', 'A 的锁记录仍持有');

    const c = fresh.createRoom(spec(env.project, { shortName: 'room-test-071-r1-t197c' }));
    await open(fresh, c);
    act(fresh, c, 'task_start', { text: 'room-test-071-r1 t197 competitor', executor: { provider: 'codex', mode: 'auto' } });
    await ticks(fresh, 10);
    assert.equal(execD(c), undefined, 'A 的回合未确认前，新项目不能执行');

    // Exit mid-recovery, load again — the recovery resumes, not repeats.
    await fresh.stop();
    fresh = svc(daemon);
    fresh.start();
    aL = fresh.store.get(a.id)!;
    bL = fresh.store.get(b.id)!;
    const cL = fresh.store.get(c.id)!; // c was created on the previous instance — re-read after reload

    unavailable = false;
    await until(() => Boolean(relayOf(aL).closed), 10000, 'A 的派活恢复关闭');
    assert.equal(aL.state.dispatches[aD.seq].phase, 'canceled');
    assert.equal(relayOf(aL).lock.state, 'released');
    assert.notEqual(readLock(projectKey(env.project))?.room_id ?? null, a.id, 'A 确认后锁文件才放');
    assert.ok(recoveries(aL).length >= 2 && eventsOf(aL, 'stop_cleared').some(e => e.recovery === '0.7.1-r1'), '恢复写入均带标记');
    assert.deepEqual(validateEvents(events(aL)), []);
    assert.deepEqual(validateEvents(events(bL)), []);

    // Only with every abnormal record confirmed does the competitor get the project.
    await drive(fresh, cL, () => execD(cL)?.phase === 'accepted', 15000);
    assert.equal(daemon.agents.get(cL.state.executors.filter(p => p.role === 'executor').at(-1)!.agentId!)!.status, 'running', '两条异常都确认后才放行');

    // A second load writes nothing at all: the repair is idempotent.
    const linesA = events(aL).length;
    const linesB = events(bL).length;
    await fresh.stop();
    const fresh2 = svc(daemon);
    fresh2.start();
    await ticks(fresh2, 6);
    assert.equal(events(fresh2.store.get(a.id)!).length, linesA, '重复加载不再写 A');
    assert.equal(events(fresh2.store.get(b.id)!).length, linesB, '重复加载不再写 B');
    await fresh2.stop();
  } finally { await s.stop(); await fresh?.stop(); env.cleanup(); }
});

/** The 0.7.0-style durable tail: relay closed with its dispatch left open (the old close wrote all of this itself). */
function room_appendOrphanTail(room: Room, relayId: string, key: string): void {
  room.append({ event: 'relay_node', relay_id: relayId, node: 'closed', text: `派活 ${relayId.slice(1)} 已结束`, outcome: 'ended', reason: '0.7.0 提前关闭', verdict: null, request_id: null });
  room.append({ event: 'lock_released', project_key: key, relay_id: relayId, request_id: null });
  room.append({ event: 'relay_closed', relay_id: relayId, outcome: 'ended', note: '', verdict: null, reason: '0.7.0 提前关闭', request_id: null });
}
