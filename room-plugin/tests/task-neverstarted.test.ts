// T163 (R129): when the executor never started — waiting on the lock, a queued package never
// sent, or the writer step still running — the closed node and the task card say 执行方没有开始.
// Once the executor did start, the file comparison wording stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, eventsOf, open, service, spec, taskResponder } from './helpers/task.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { taskClosedNode } from '../shared/core/relay.ts';
import type { Room } from '../server/store.ts';
import type { DispatchState } from '../shared/core/state.ts';

const nodeText = (room: Parameters<typeof eventsOf>[0], relayId: string) =>
  eventsOf(room, 'relay_node').find(e => e.relay_id === relayId && e.node === 'closed')?.text ?? '';
const filesSection = (room: Parameters<typeof eventsOf>[0]) => {
  const view = buildTalkView(room.state, null, () => undefined, room.state.lastTs, 4000);
  const task = view.tasks.at(-1)!;
  return { files: task.sections.files, node: nodeText(room, task.id) };
};

test('T163a interrupted while waiting for the lock: 执行方没有开始', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 3000 });
  const svc = service(daemon);
  try {
    const roomA = svc.createRoom(spec(env.project, { shortName: 'room-test-hold' }));
    const roomB = svc.createRoom(spec(env.project, { shortName: 'room-test-wait' }));
    await open(svc, roomA);
    await open(svc, roomB);
    act(svc, roomA, 'task_start', { text: 'A 占着项目', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, roomA, () => Object.values(roomA.state.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'accepted'));
    act(svc, roomB, 'task_start', { text: 'B 等项目', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, roomB, () => roomB.state.relays.at(-1)?.lock.state === 'waiting');
    act(svc, roomB, 'task_interrupt', { expect: { relay_id: roomB.state.relays.at(-1)!.id } });

    const relayB = roomB.state.relays.at(-1)!;
    assert.equal(relayB.closed?.outcome, 'interrupted');
    const { files, node } = filesSection(roomB);
    assert.match(node, /执行方没有开始/, `节点：${node}`);
    assert.equal(files.state, 'off');
    assert.equal(files.sub, '执行方没有开始');
    await drive(svc, roomA, () => Boolean(roomA.state.relays.at(-1)?.closed), 15000);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T163b interrupted while the execute package is still queued: 执行方没有开始', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    // kick is stubbed: the package sits in queued until a tick sends it — interrupt before that.
    const queued = Object.values(room.state.dispatches).find(d => d.relayStep === 'execute')!;
    assert.equal(queued.phase, 'queued');
    act(svc, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    const relay = await closedRelay(svc, room);

    assert.equal(relay.closed?.outcome, 'interrupted');
    const { files, node } = filesSection(room);
    assert.match(node, /执行方没有开始/, `节点：${node}`);
    assert.equal(files.state, 'off');
    assert.equal(files.sub, '执行方没有开始');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T163c interrupted while the writer is working: 执行方没有开始', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 1500 });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', writer: 'p1', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.relayStep === 'sheet' && d.phase === 'accepted'));
    act(svc, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    const relay = await closedRelay(svc, room);

    assert.equal(relay.closed?.outcome, 'interrupted');
    const { files, node } = filesSection(room);
    assert.match(node, /执行方没有开始/, `节点：${node}`);
    assert.equal(files.state, 'off');
    assert.equal(files.sub, '执行方没有开始');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T163d interrupted mid-execution keeps the file wording', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 1500 });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'accepted'));
    act(svc, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    const relay = await closedRelay(svc, room);

    assert.equal(relay.closed?.outcome, 'interrupted');
    const { files, node } = filesSection(room);
    assert.doesNotMatch(node, /执行方没有开始/, `节点：${node}`);
    assert.match(node, /改动的文件无法比较|改动 \d+ 个文件|没有文件变化/, `节点：${node}`);
    assert.notEqual(files.sub, '执行方没有开始');
  } finally { await svc.stop(); env.cleanup(); }
});

/** Hand-made close after a real task_start: the engine wrote the lock and the queued execute
 *  dispatch; the test writes the interrupt and the close lines like a crash-free shutdown would. */
const forgeClose = (room: Room, d: DispatchState, unknown: boolean) => {
  const relayId = d.relayId!;
  const projectKey = eventsOf(room, 'lock_acquired').at(-1)!.project_key;
  if (unknown) room.append({ event: 'dispatch_unknown', participant_id: d.participantId, messageId: d.messageId, error: 'agent_request_outcome_unknown' });
  room.append({ event: 'interrupt_requested', participant_id: d.participantId, messageId: d.messageId, reason: '主持人中断', error: null });
  room.append({ event: 'turn_canceled', participant_id: d.participantId, messageId: d.messageId, reason: '主持人中断', run_ms: 0, wait_ms: 0 });
  room.append({ event: 'lock_released', relay_id: relayId, project_key: projectKey });
  room.append({ event: 'interrupt_confirmed' });
  const text = taskClosedNode(room.state, room.state.relays.find(r => r.id === relayId)!, { outcome: 'interrupted', reason: '主持人中断', verdict: null });
  room.append({ event: 'relay_node', relay_id: relayId, node: 'closed', text, outcome: 'interrupted', reason: '主持人中断', verdict: null });
  room.append({ event: 'relay_closed', relay_id: relayId, outcome: 'interrupted', note: '', reason: '主持人中断', verdict: null });
  return text;
};

test('T167 (R133) an unknown delivery that was later canceled keeps the file wording', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    // (a) dispatch went out with unknown delivery, then the turn was canceled and the task closed.
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    const d1 = Object.values(room.state.dispatches).find(x => x.relayStep === 'execute')!;
    const node1 = forgeClose(room, d1, true);
    assert.doesNotMatch(node1, /执行方没有开始/, `节点：${node1}`);
    assert.match(node1, /改动的文件无法比较|改动 \d+ 个文件|没有文件变化/, `节点：${node1}`);
    const task1 = buildTalkView(room.state, null, () => undefined, room.state.lastTs, 4000).tasks.at(-1)!;
    assert.notEqual(task1.sections.files.sub, '执行方没有开始');
    assert.notEqual(task1.sections.files.state, 'off');

    // (b) same close shape without the unknown line: the executor never started.
    act(svc, room, 'task_start', { text: '再派一次', executor: { provider: 'codex', mode: 'auto' }, new_session: true });
    const d2 = Object.values(room.state.dispatches).find(x => x.relayStep === 'execute' && x.phase === 'queued')!;
    const node2 = forgeClose(room, d2, false);
    assert.match(node2, /执行方没有开始/, `节点：${node2}`);
    const task2 = buildTalkView(room.state, null, () => undefined, room.state.lastTs, 4000).tasks.at(-1)!;
    assert.equal(task2.sections.files.sub, '执行方没有开始');
    assert.equal(task2.sections.files.state, 'off');
  } finally { await svc.stop(); env.cleanup(); }
});
