// 0.7.1 (R135–R137 / T169–T176): the task settle. The interrupt intent is durable before any
// side effect; an unknown send outcome keeps the relay open and the project lock held until the
// possibly-started turn is stopped and confirmed ended; only then does the close write its node,
// free the lock and append relay_closed — exactly once, across crashes too.
//
// Ported from the independent 0.7 probes (acceptance/codex-0.7-20260917/task-boundaries.test.ts).
// Their mid-flight assertions pinned the buggy intermediate state (closed.outcome === 'interrupted'
// before the barrier opened); per R139 these tests instead check the fix: no early close or lock
// release, then a confirmed stop, then exactly one close.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, open, service, sleep, spec, taskResponder } from './helpers/task.ts';
import { RoomRpc } from '../server/rpc.ts';
import { SendError } from '../server/adapter/paseo.ts';
import { openStops } from '../shared/core/context.ts';
import { relaySettlePending } from '../shared/core/relay.ts';
import { projectKey } from '../server/store.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { RoomService } from '../server/engine.ts';
import type { Room } from '../server/store.ts';

/** service() with a short settle wait slice, so confirmed stops land in test time. */
const svc = (daemon: FakeDaemon) => {
  const s = service(daemon);
  s.catalog.defaults.worker.waitSliceMs = 30;
  return s;
};
const ticks = async (s: RoomService, n = 30) => { for (let i = 0; i < n; i++) { await s.tick(); await sleep(15); } };
const closedNodes = (room: Room, relayId: string) => eventsOf(room, 'relay_node').filter(e => e.relay_id === relayId && e.node === 'closed');
const relayOf = (room: Room) => room.state.relays.at(-1)!;
const execDispatch = (room: Room) => Object.values(room.state.dispatches).find(d => d.relayStep === 'execute');
const executorAgent = (room: Room) => room.state.executors.find(x => x.participant_id === relayOf(room).executorId)?.agentId ?? null;

/** node → unlock → relay_closed: the durable close state lands before the lock is freed (R137). */
function seqOrder(room: Room): boolean {
  const all = events(room);
  const at = (pick: (e: (typeof all)[number]) => boolean) => all.find(pick)?.seq ?? -1;
  const node = at(e => e.event === 'relay_node' && e.node === 'closed');
  const unlock = at(e => e.event === 'lock_released');
  const closed = at(e => e.event === 'relay_closed');
  return node > 0 && unlock > node && closed > unlock;
}

test('T169 interrupt while the send call is in flight: no early close or unlock; the landed turn is stopped, then interrupted', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  // The execute turn finishes only when the test releases the gate — no delayMs window to race.
  let writeGate!: () => void;
  const writeBarrier = new Promise<void>(resolve => { writeGate = resolve; });
  daemon.responder = taskResponder({ writeFile: 'late-write.txt', gate: writeBarrier });
  const s = svc(daemon);
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  let entered = false;
  let sentAgent = '';
  const send = daemon.send.bind(daemon);
  daemon.send = async (agentId, text, messageId) => {
    if (text.includes('派活 1 · 执行】')) { entered = true; sentAgent = agentId; await barrier; }
    return send(agentId, text, messageId);
  };
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071 delayed send', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => entered);
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await ticks(s, 6);

    // R135/R139: while the send call has not returned, the intent is durable, nothing is folded,
    // the relay stays open and the project lock stays held — no false "safely ended".
    const d = execDispatch(room)!;
    assert.equal(d.interruptRequested, true, '中断意图已持久化');
    assert.equal(relayOf(room).closed, null, '发送未返回前不关闭');
    assert.equal(relayOf(room).lock.state, 'held', '发送未返回前不放锁');
    assert.equal(eventsOf(room, 'relay_closed').length, 0);
    assert.equal(eventsOf(room, 'lock_released').length, 0);
    assert.equal(events(room).filter(e => e.event === 'turn_canceled' && e.messageId === d.messageId).length, 0, '不假报回合已取消');

    release();
    await drive(s, room, () => Boolean(relayOf(room).closed), 15000);
    const relay = relayOf(room);
    assert.equal(relay.closed?.outcome, 'interrupted');
    assert.ok(daemon.log.filter(l => l === `cancel ${sentAgent}`).length >= 1, '迟到的发送收到了停止请求');
    assert.equal(relay.lock.state, 'released');
    writeGate(); // the turn reply lands only now — after the cancel already did
    await ticks(s, 4);
    assert.equal(fs.existsSync(path.join(env.project, 'late-write.txt')), false, '中断后的迟到回合没有写文件');
    assert.equal(closedNodes(room, 'r1').length, 1);
    assert.equal(eventsOf(room, 'relay_closed').length, 1);
    assert.equal(eventsOf(room, 'lock_released').length, 1);
    assert.ok(seqOrder(room), '结束顺序：closed 节点 → 放锁 → relay_closed');
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); writeGate(); await s.stop(); env.cleanup(); }
});

test('T170a interrupt while createAgent is in flight: the session is made but the task text is never sent', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ writeFile: 'late-write.txt' });
  const s = svc(daemon);
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  let armed = false;
  let entered = false;
  const create = daemon.createAgent.bind(daemon);
  daemon.createAgent = async input => {
    if (armed && input.provider === 'codex') { entered = true; await barrier; }
    return create(input);
  };
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room); // the codex participant session exists already; the barrier arms on the next codex create
    armed = true;
    act(s, room, 'task_start', { text: 'room-test-071 slow session', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => entered);
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    release();
    await drive(s, room, () => Boolean(relayOf(room).closed), 15000);

    const agentId = executorAgent(room)!;
    assert.ok(agentId, '执行方会话确实建出来了');
    assert.equal(daemon.agents.get(agentId)!.sends.length, 0, '建会话返回后不再发任务正文');
    assert.ok(!daemon.log.some(l => l === `send ${agentId}`), '适配层没有 send 调用');
    assert.equal(relayOf(room).closed?.outcome, 'interrupted');
    assert.equal(relayOf(room).lock.state, 'released');
    const d = execDispatch(room)!;
    assert.equal(d.phase, 'canceled');
    assert.equal(closedNodes(room, 'r1').length, 1);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); await s.stop(); env.cleanup(); }
});

test('T170b interrupt a dispatch that was never sent: no session is created, no model is woken', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ writeFile: 'late-write.txt' });
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    const callsBefore = daemon.log.length;
    act(s, room, 'task_start', { text: 'room-test-071 queued interrupt', executor: { provider: 'codex', mode: 'auto' } });
    assert.equal(execDispatch(room)?.phase, 'queued', 'kick 被压住，执行包还在排队');
    assert.equal(relayOf(room).lock.state, 'held', '锁已按顺序先拿到');
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await drive(s, room, () => Boolean(relayOf(room).closed), 15000);

    assert.equal(relayOf(room).closed?.outcome, 'interrupted');
    assert.equal(relayOf(room).lock.state, 'released');
    assert.ok(!daemon.log.slice(callsBefore).some(l => l.startsWith('send ') || l.startsWith('create ')), '排队中的派发不建会话、不发消息');
    assert.equal(execDispatch(room)?.phase, 'canceled');
    assert.equal(closedNodes(room, 'r1').length, 1);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { await s.stop(); env.cleanup(); }
});

test('T171 interrupt a running execute turn: only that turn stops, a stale expect.relay_id cannot hit the next task', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  let writeGate!: () => void;
  const writeBarrier = new Promise<void>(resolve => { writeGate = resolve; });
  daemon.responder = taskResponder({ writeFile: 'r1.txt', gate: writeBarrier });
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071 first task', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execDispatch(room)?.phase === 'accepted');
    const agentId = executorAgent(room)!;
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await drive(s, room, () => Boolean(relayOf(room).closed), 15000);

    assert.equal(relayOf(room).closed?.outcome, 'interrupted');
    assert.ok(daemon.log.filter(l => l === `cancel ${agentId}`).length >= 1, '执行回合收到了停止');
    assert.ok(!Object.values(room.state.dispatches).some(d => d.relayStep === 'verify'), '收尾完成前没有进入下一步');
    writeGate(); // the canceled turn's reply lands only now
    await ticks(s, 4);
    assert.equal(fs.existsSync(path.join(env.project, 'r1.txt')), false, '被停掉的回合没有交付写文件');

    // The next task works; an old expect.relay_id cannot hit it.
    daemon.responder = taskResponder({ writeFile: 'r2.txt' });
    act(s, room, 'task_start', { text: 'room-test-071 second task', executor: { provider: 'codex', mode: 'auto' } });
    assert.equal(room.state.relays.length, 2);
    assert.throws(() => act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } }), /已经不在进行中|刷新/);
    const relay2 = await closedRelay(s, room);
    assert.equal(relay2.id, 'r2');
    assert.equal(relay2.closed?.outcome, 'completed', '第二次派活正常走完自动验收');
    assert.deepEqual(validateEvents(room.events), []);
  } finally { writeGate(); await s.stop(); env.cleanup(); }
});

test('T172 outcome_unknown after an accepted send: the lock is held while the turn may run; a competing room cannot start on the same project', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  // R222: the late write waits on a test-released gate, not a 700ms race.
  let writeGate!: () => void;
  const writeBarrier = new Promise<void>(resolve => { writeGate = resolve; });
  daemon.responder = taskResponder({
    delayMs: 60,
    extra: (_agent, text) => text.includes('派活 1 · 执行】') && text.includes('room-test-071 response lost')
      ? { reply: '<<<交付说明>>>\nroom-test-071 delayed write\n<<<交付说明结束>>>', gate: writeBarrier, writeFile: 'r1-late.txt' }
      : text.includes('派活 1 · 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071 competing write\n<<<交付说明结束>>>', delayMs: 60, writeFile: 'r2.txt' } : null,
  });
  const s = svc(daemon);
  let executor = '';
  const send = daemon.send.bind(daemon);
  daemon.send = async (agentId, text, messageId) => {
    await send(agentId, text, messageId);
    if (text.includes('派活 1 · 执行】') && text.includes('room-test-071 response lost')) {
      executor = agentId;
      throw new SendError('agent_request_outcome_unknown', 'outcome_unknown');
    }
  };
  // Hold the settle's stop call at a barrier so the intermediate state is deterministic.
  let cancelGate!: () => void;
  const cancelBarrier = new Promise<void>(resolve => { cancelGate = resolve; });
  const cancel = daemon.cancel.bind(daemon);
  daemon.cancel = async agentId => { await cancelBarrier; return cancel(agentId); };
  try {
    const room1 = s.createRoom(spec(env.project));
    const room2 = s.createRoom(spec(env.project, { shortName: 'room-test-071-b' }));
    await open(s, room1);
    await open(s, room2);

    act(s, room1, 'task_start', { text: 'room-test-071 response lost after accepted send', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room1, () => execDispatch(room1)?.phase === 'unknown', 15000);
    await ticks(s, 6); // the settle is blocked at the cancel barrier
    assert.ok(openStops(room1.state).some(x => x.reason === 'outcome_unknown'), 'outcome_unknown 停点在案');
    assert.equal(relayOf(room1).closed, null, '送达不明不直接关闭');
    assert.equal(relayOf(room1).lock.state, 'held', '回合未收束前不放锁');
    assert.equal(daemon.agents.get(executor)?.status, 'running', '回合确实可能还在跑');

    // A competing room on the same project cannot start executing while the first relay settles.
    act(s, room2, 'task_start', { text: 'room-test-071 competing task', executor: { provider: 'codex', mode: 'auto' } });
    await ticks(s, 8);
    assert.ok(!execDispatch(room2) || execDispatch(room2)!.phase === 'queued', '占用未释放前第二个房间不能开工');
    assert.equal(relayOf(room2).closed, null);

    cancelGate();
    await drive(s, room1, () => Boolean(relayOf(room1).closed), 15000);
    assert.ok(daemon.log.filter(l => l === `cancel ${executor}`).length >= 1, '可能已受理的回合被停止');
    assert.equal(relayOf(room1).closed?.outcome, 'failed');
    assert.match(String(relayOf(room1).closed?.reason ?? ''), /无法确定|核对/, '失败原因保留');
    assert.equal(relayOf(room1).lock.state, 'released');
    assert.ok(!openStops(room1.state).some(x => x.reason === 'outcome_unknown'), '结束后不再留下关联停点');
    writeGate(); // the late reply arrives only now — after the cancel already landed
    await ticks(s, 4);
    assert.equal(fs.existsSync(path.join(env.project, 'r1-late.txt')), false, '被停止的回合没有写文件');

    // Only after the first lock is released does the competing task run — never two at once.
    const relay2 = await closedRelay(s, room2);
    assert.equal(relay2.closed?.outcome, 'completed');
    assert.ok(seqOrder(room1));
    assert.deepEqual(validateEvents(room1.events), []);
    assert.deepEqual(validateEvents(room2.events), []);
  } finally { cancelGate(); writeGate(); await s.stop(); env.cleanup(); }
});

test('T173a outcome_unknown where nothing was accepted: no resend, the dispatch and stop end exactly, the next task works', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    let sendAttempts = 0;
    const send = daemon.send.bind(daemon);
    daemon.send = async (agentId, text, messageId) => {
      if (text.includes('派活 1 · 执行】')) { sendAttempts++; throw new SendError('agent_request_outcome_unknown', 'outcome_unknown'); }
      return send(agentId, text, messageId);
    };
    act(s, room, 'task_start', { text: 'room-test-071 never accepted', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => Boolean(relayOf(room).closed), 15000);

    assert.equal(sendAttempts, 1, '不自动用同一编号重发');
    const d = execDispatch(room)!;
    assert.equal(d.phase, 'canceled', '没受理的派发归入取消');
    assert.equal(relayOf(room).closed?.outcome, 'failed');
    assert.equal(relayOf(room).lock.state, 'released');
    assert.equal(daemon.agents.get(executorAgent(room)!)!.sends.length, 0, '会话里确实没有收到正文');
    assert.ok(!openStops(room.state).some(x => x.reason === 'outcome_unknown'), '关联停点已清');
    assert.equal(closedNodes(room, 'r1').length, 1);
    assert.equal(eventsOf(room, 'relay_closed').length, 1);

    daemon.send = send;
    act(s, room, 'task_start', { text: 'room-test-071 next task after unknown', executor: { provider: 'codex', mode: 'auto' } });
    const relay2 = await closedRelay(s, room);
    assert.equal(relay2.closed?.outcome, 'completed', '下一次正常派活可用');
    assert.deepEqual(validateEvents(room.events), []);
  } finally { await s.stop(); env.cleanup(); }
});

test('T173b key_conflict settles as failed without a retry, and an unrelated participant stop survives the close', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const s = svc(daemon);
  const base = taskResponder();
  daemon.responder = (agent, text, messageId) => text.includes('room-test-071 say something slow') ? { reply: '慢一点', delayMs: 800 } : base(agent, text, messageId);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    // An unrelated participant stop: interrupt a normal question to p2 → the 'interrupted' notice.
    act(s, room, 'say', { to: ['p2'], text: 'room-test-071 say something slow', mode: 'none' });
    await drive(s, room, () => Object.values(room.state.dispatches).some(d => d.kind === 'say' && d.phase === 'accepted'));
    const sayD = Object.values(room.state.dispatches).find(d => d.kind === 'say' && d.phase === 'accepted')!;
    act(s, room, 'interrupt', { participantId: 'p2' });
    await drive(s, room, () => openStops(room.state).some(x => x.reason === 'interrupted' && x.detail.messageId === sayD.messageId), 15000);
    const sayStop = openStops(room.state).find(x => x.reason === 'interrupted')!;

    let sendAttempts = 0;
    const send = daemon.send.bind(daemon);
    daemon.send = async (agentId, text, messageId) => {
      if (text.includes('派活 1 · 执行】')) { sendAttempts++; throw new SendError('agent_request_key_conflict', 'key_conflict'); }
      return send(agentId, text, messageId);
    };
    act(s, room, 'task_start', { text: 'room-test-071 conflicting id', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => Boolean(relayOf(room).closed), 15000);

    assert.equal(sendAttempts, 1, '编号冲突不重发');
    assert.equal(relayOf(room).closed?.outcome, 'failed');
    assert.match(String(relayOf(room).closed?.reason ?? ''), /冲突/);
    assert.equal(relayOf(room).lock.state, 'released');
    assert.ok(openStops(room.state).some(x => x.seq === sayStop.seq), '无关的讨论停点不被误清');
    assert.ok(!openStops(room.state).some(x => x.reason === 'key_conflict'), '本派活的停点按 messageId 清掉');
    assert.deepEqual(validateEvents(room.events), []);
  } finally { await s.stop(); env.cleanup(); }
});

test('T174a the stop call fails once: no false close, lock held, 正在停止 visible; the next pass finishes the settle', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  let writeGate!: () => void;
  const writeBarrier = new Promise<void>(resolve => { writeGate = resolve; });
  daemon.responder = taskResponder({ writeFile: 't174.txt', gate: writeBarrier });
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071 flaky stop', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execDispatch(room)?.phase === 'accepted');

    let failOnce = true;
    const cancel = daemon.cancel.bind(daemon);
    daemon.cancel = async agentId => { if (failOnce) { failOnce = false; throw new Error('stop interface gone'); } return cancel(agentId); };
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await drive(s, room, () => openStops(room.state).some(x => x.reason === 'stop_unconfirmed'), 15000);

    assert.equal(relayOf(room).closed, null, '停止未确认不虚报关闭');
    assert.equal(relayOf(room).lock.state, 'held', '停止未确认不放锁');
    const view = buildTalkView(room.state, s.catalog.capabilities, () => 'idle', new Date().toISOString(), 4000);
    assert.equal(view.tasks.at(-1)?.status.label, '正在停止…', '卡片显示收尾中而不是已结束');

    await drive(s, room, () => Boolean(relayOf(room).closed), 15000);
    assert.equal(relayOf(room).closed?.outcome, 'interrupted');
    assert.equal(relayOf(room).lock.state, 'released');
    assert.ok(!openStops(room.state).some(x => x.reason === 'stop_unconfirmed'), '恢复后不再留下待确认停点');
    writeGate();
    await ticks(s, 4);
    assert.equal(fs.existsSync(path.join(env.project, 't174.txt')), false);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { writeGate(); await s.stop(); env.cleanup(); }
});

test('T174b the daemon is unreachable during the settle: settling waits, then finishes after reconnect', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  let writeGate!: () => void;
  const writeBarrier = new Promise<void>(resolve => { writeGate = resolve; });
  daemon.responder = taskResponder({ writeFile: 't174b.txt', gate: writeBarrier });
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071 offline settle', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execDispatch(room)?.phase === 'accepted');
    // The daemon goes dark: the stop call and the ended check both fail while offline.
    const cancel = daemon.cancel.bind(daemon);
    const wait = daemon.waitForFinish.bind(daemon);
    daemon.isConnected = false;
    daemon.cancel = async agentId => { if (!daemon.isConnected) throw new Error('daemon unreachable'); return cancel(agentId); };
    daemon.waitForFinish = async (agentId, ms) => { if (!daemon.isConnected) throw new Error('daemon unreachable'); return wait(agentId, ms); };
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await ticks(s, 8);

    assert.equal(relayOf(room).closed, null, '断连不关门');
    assert.equal(relayOf(room).lock.state, 'held', '断连不放锁');
    assert.equal(daemon.agents.get(executorAgent(room)!)?.status, 'running', '回合没人去停，仍在跑');
    assert.ok(relaySettlePending(room.state, relayOf(room)), '收尾仍然欠着');

    daemon.isConnected = true;
    await drive(s, room, () => Boolean(relayOf(room).closed), 15000); // reconnect: the next settle pass cancels and confirms
    assert.equal(relayOf(room).closed?.outcome, 'interrupted');
    assert.equal(relayOf(room).lock.state, 'released');
    assert.ok(daemon.log.filter(l => l === `cancel ${executorAgent(room)}`).length >= 1, '重连后补发停止');
    writeGate();
    assert.deepEqual(validateEvents(room.events), []);
  } finally { writeGate(); await s.stop(); env.cleanup(); }
});

test('T175a a crash mid-settle reloads into the same settle: one cancel, one close, no replayed step', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  let writeGate!: () => void;
  const writeBarrier = new Promise<void>(resolve => { writeGate = resolve; });
  daemon.responder = taskResponder({ writeFile: 't175.txt', gate: writeBarrier });
  const s = svc(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071 crash during settle', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execDispatch(room)?.phase === 'accepted');
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    // The process dies between the durable intent and the settle — the record holds an open,
    // marked dispatch on an open relay.
    await s.stop();

    fresh = svc(daemon);
    fresh.store.loadAll(() => {});
    const loaded = fresh.store.get(room.id)!;
    assert.equal(execDispatch(loaded)?.interruptRequested, true, '停止意图在重载后仍在');
    assert.equal(relayOf(loaded).closed, null);

    await drive(fresh, loaded, () => Boolean(relayOf(loaded).closed), 15000);
    assert.equal(relayOf(loaded).closed?.outcome, 'interrupted');
    assert.equal(relayOf(loaded).lock.state, 'released');
    assert.ok(daemon.log.filter(l => l === `cancel ${executorAgent(loaded)}`).length >= 1, '重载后补发停止');
    assert.ok(!Object.values(loaded.state.dispatches).some(d => d.relayStep === 'verify'), '不重放也不推进下一步');
    assert.equal(closedNodes(loaded, 'r1').length, 1);
    assert.equal(eventsOf(loaded, 'relay_closed').length, 1);
    assert.equal(eventsOf(loaded, 'lock_released').length, 1);
    assert.deepEqual(validateEvents(loaded.events), []);
  } finally { writeGate(); await s.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T175b a 0.7.0 leftover — closed relay with an open dispatch and a stale stop — is folded on load, never sent', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = svc(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071 0.7.0 leftover', executor: { provider: 'codex', mode: 'auto' } });
    // The real execute package is queued but kick is stubbed, so it stays open — the same open
    // dispatch a 0.7.0 record could carry when its close ran before the outcome was known.
    const stale = execDispatch(room)!;
    assert.equal(stale.phase, 'queued');
    const relay = relayOf(room);
    assert.equal(relay.lock.state, 'held');
    // Craft the 0.7.0-style tail: node → unlock → relay_closed, with the dispatch left open and a
    // stale outcome_unknown stop still standing (the old close wrote all of this itself).
    room.append({ event: 'relay_node', relay_id: 'r1', node: 'closed', text: '派活 1 已结束', outcome: 'ended', reason: '0.7.0 提前关闭', verdict: null, request_id: null });
    room.append({ event: 'lock_released', project_key: relay.lock.projectKey ?? projectKey(room.state.projectDir), relay_id: 'r1', request_id: null });
    room.append({ event: 'relay_closed', relay_id: 'r1', outcome: 'ended', note: '', verdict: null, reason: '0.7.0 提前关闭', request_id: null });
    room.append({ event: 'stop', reason: 'outcome_unknown', message: '0.7.0 遗留的核对停点', detail: { blocking: true, participant_id: stale.participantId, messageId: stale.messageId, relay_id: 'r1' } });
    assert.equal(relayOf(room).closed?.outcome, 'ended');
    await s.stop();

    fresh = svc(daemon);
    fresh.start(); // the repair runs at start — the production load path
    const loaded = fresh.store.get(room.id)!;
    await ticks(fresh);

    const folded = Object.values(loaded.state.dispatches).find(d => d.messageId === stale.messageId)!;
    assert.equal(folded.phase, 'canceled', '已关接力的遗留派发被折成终态');
    assert.ok(!openStops(loaded.state).some(x => x.detail.messageId === stale.messageId), '遗留停点被清');
    assert.ok(![...daemon.agents.values()].some(a => a.sends.includes(stale.messageId)), '遗留派发不会复活重发');
    assert.equal(eventsOf(loaded, 'relay_closed').filter(e => e.relay_id === 'r1').length, 1, '不重复写结束');
    assert.equal(closedNodes(loaded, 'r1').length, 1, '不重复写节点');
    assert.deepEqual(validateEvents(loaded.events), []);
  } finally { await s.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T176a a send landing unknown after the interrupt intent still settles once: interrupted, one close', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  let writeGate!: () => void;
  const writeBarrier = new Promise<void>(resolve => { writeGate = resolve; });
  daemon.responder = taskResponder({ gate: writeBarrier, writeFile: 't176.txt' });
  const s = svc(daemon);
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  let entered = false;
  const send = daemon.send.bind(daemon);
  daemon.send = async (agentId, text, messageId) => {
    if (text.includes('派活 1 · 执行】')) {
      entered = true;
      await barrier;
      await send(agentId, text, messageId);
      throw new SendError('agent_request_outcome_unknown', 'outcome_unknown');
    }
    return send(agentId, text, messageId);
  };
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071 interrupt then unknown', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => entered);
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    release();
    await drive(s, room, () => Boolean(relayOf(room).closed), 15000);

    // The durable intent wins over the late unknown: one close as interrupted, cause stable.
    assert.equal(relayOf(room).closed?.outcome, 'interrupted');
    assert.equal(relayOf(room).lock.state, 'released');
    assert.equal(execDispatch(room)?.phase, 'canceled');
    assert.ok(!openStops(room.state).some(x => x.reason === 'outcome_unknown'), '迟到的不明停点一并清掉');
    assert.equal(closedNodes(room, 'r1').length, 1);
    assert.equal(eventsOf(room, 'relay_closed').length, 1);
    writeGate();
    await ticks(s, 4);
    assert.equal(fs.existsSync(path.join(env.project, 't176.txt')), false);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); writeGate(); await s.stop(); env.cleanup(); }
});

test('T176b interrupting twice settles once: one intent line per dispatch, one close', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  let writeGate!: () => void;
  const writeBarrier = new Promise<void>(resolve => { writeGate = resolve; });
  daemon.responder = taskResponder({ gate: writeBarrier, writeFile: 't176b.txt' });
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071 double interrupt', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execDispatch(room)?.phase === 'accepted');
    const d = execDispatch(room)!;
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await drive(s, room, () => Boolean(relayOf(room).closed), 15000);

    assert.equal(events(room).filter(e => e.event === 'interrupt_requested' && e.messageId === d.messageId).length, 1, '重复中断不重复写意图');
    assert.equal(closedNodes(room, 'r1').length, 1);
    assert.equal(eventsOf(room, 'relay_closed').length, 1);
    assert.equal(relayOf(room).closed?.outcome, 'interrupted');
    assert.deepEqual(validateEvents(room.events), []);
  } finally { writeGate(); await s.stop(); env.cleanup(); }
});

test('T176c finish while the settle runs: the room closes after the settle, the relay closed exactly once', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  let writeGate!: () => void;
  const writeBarrier = new Promise<void>(resolve => { writeGate = resolve; });
  daemon.responder = taskResponder({ gate: writeBarrier, writeFile: 't176c.txt' });
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071 finish during settle', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execDispatch(room)?.phase === 'accepted');
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    const rpc = new RoomRpc(s, () => 'connected');
    const reply = await rpc.act({ requestId: `req-t176c-${Date.now()}`, roomId: room.id, action: 'finish', payload: { note: '收工', end_relay: true }, baseSeq: null });

    assert.equal(reply.ok, true, reply.error ?? '');
    assert.equal(room.state.closed?.outcome, 'finished');
    // Either the settle closes first ('interrupted') or the room close ends it after the turn is
    // confirmed stopped ('ended') — what must hold is: one close, after a confirmed stop, with the
    // lock released only once the close is durable.
    assert.ok(['interrupted', 'ended'].includes(String(relayOf(room).closed?.outcome)), `结局只记一次且已确认停止：${relayOf(room).closed?.outcome}`);
    assert.equal(closedNodes(room, 'r1').length, 1);
    assert.equal(eventsOf(room, 'relay_closed').length, 1);
    assert.equal(eventsOf(room, 'lock_released').length, 1);
    writeGate();
    await ticks(s, 4);
    assert.equal(fs.existsSync(path.join(env.project, 't176c.txt')), false, '收尾确认过的回合没有写文件');
    assert.deepEqual(validateEvents(room.events), []);
  } finally { writeGate(); await s.stop(); env.cleanup(); }
});
