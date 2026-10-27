// T143 (R113): the one-line task status, the room header and the room list summary are the same
// words at every phase — 写说明中 / 执行中 / 验收中 / 等项目空闲 / closed labels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, open, service, spec, taskResponder } from './helpers/task.ts';
import { buildTalkView, summarizeRoom } from '../shared/core/view.ts';
import type { Room } from '../server/store.ts';

const statusOf = (room: Room) => {
  const view = buildTalkView(room.state, null, () => undefined, room.state.lastTs, 4000);
  const task = view.tasks.at(-1)!;
  return { task: task.status.label, top: view.status.label, list: summarizeRoom(room.state).status.label };
};

const same = (room: Room, prefix: string) => {
  const s = statusOf(room);
  assert.ok(s.task.startsWith(prefix), `TaskView 状态应是 ${prefix}，实际 ${s.task}`);
  assert.equal(s.top, s.list, '顶栏与列表同一行');
  assert.match(s.top, new RegExp(`${prefix} · 派活 \\d+`), `顶栏应是 ${prefix} · 派活 N，实际 ${s.top}`);
};

test('T143 status text at every phase is one source', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 1200, writeFile: 'relay-test.txt' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '先写说明再改 relay-test.txt', writer: 'p1', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.relayStep === 'sheet' && d.phase === 'accepted'));
    same(room, '写说明中');
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'accepted'));
    same(room, '执行中');
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.relayStep === 'verify' && d.phase === 'accepted'));
    same(room, '验收中');
    const relay = await closedRelay(svc, room);
    assert.equal(relay.closed?.outcome, 'completed');
    const done = statusOf(room);
    assert.equal(done.task, '已完成 · 验收通过');
    assert.equal(done.top, done.list);
    assert.ok(!/派活/.test(done.top), '关闭后顶栏不再有派活状态');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T143 waiting for the lock shows 等项目空闲 with the holder name', async () => {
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
    act(svc, roomB, 'task_start', { text: 'B 等项目', executor: { provider: 'claude', mode: 'plan' } });
    await drive(svc, roomB, () => roomB.state.relays.at(-1)?.lock.state === 'waiting');
    const s = statusOf(roomB);
    assert.ok(s.task.startsWith('等项目空闲'), `TaskView 状态 ${s.task}`);
    assert.equal(s.top, s.list);
    assert.match(s.top, /等项目空闲 · 占用：room-test-hold/);
    await drive(svc, roomA, () => Boolean(roomA.state.relays.at(-1)?.closed), 10000);
    await drive(svc, roomB, () => Boolean(roomB.state.relays.at(-1)?.closed), 10000);
    assert.equal(statusOf(roomB).task, '已完成 · 验收通过');
  } finally { await svc.stop(); env.cleanup(); }
});
