import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { validateEvents } from '../shared/core/validate.ts';

/** A hang must fail the test, never the runner. */
function within<T>(promise: Promise<T>, ms = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('stuck: did not settle')), ms); timer.unref();
    promise.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

/**
 * I1 (0.13.2 re-review): the session exists (round_started) but the task is not sent yet
 * (no round_sent). The pre-send host re-checks (workspaceDirectory) are held open by a gate.
 */
async function heldBeforeSend() {
  const f = await controllerFixture();
  const room = await f.service.create(f.spec);
  await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
  const original = f.fake.workspaceDirectory.bind(f.fake);
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  let holding = false;
  await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
  const line = room.state.controller!.lines[0], round = line.rounds[0];
  f.fake.workspaceDirectory = async (id: string) => { if (round.startedAt && !round.sent) { holding = true; await gate; } return original(id); };
  await until(() => holding, 5000, 'held between round_started and round_sent');
  assert.ok(round.agentId, 'session created');
  assert.equal(round.sent, false);
  return { f, room, line, round, release, agentId: round.agentId! };
}

function assertNotSent(room: { events: { event: string }[] }, f: Awaited<ReturnType<typeof controllerFixture>>, round: { sent: boolean; aborted: string | null }, agentId: string) {
  assert.equal(round.sent, false, 'round not sent');
  assert.equal(room.events.filter(e => e.event === 'round_sent').length, 0, '账本无 round_sent');
  assert.equal(f.fake.agents.get(agentId)!.sends.length, 0, 'FakeDaemon 发送计数为 0');
  assert.ok(room.events.some(e => e.event === 'round_aborted'), '有 round_aborted');
  assert.ok(round.aborted, 'round aborted');
}

test('0.13.2 I1 已建会话、未发出时停止：记 round_aborted，任务不发出', async () => {
  const { f, room, line, round, release, agentId } = await heldBeforeSend();
  try {
    const stop = await within(f.service.stop(room, line.id));
    assert.equal(stop.ok, true);
    assert.match(String(round.aborted), /主持人停止，任务未发出/);
    release();
    await new Promise(r => setTimeout(r, 200));
    assertNotSent(room, f, round, agentId);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); f.cleanup(); }
});

test('0.13.2 I1 已建会话、未发出时停止后完成：线完成，任务不发出', async () => {
  const { f, room, line, round, release, agentId } = await heldBeforeSend();
  try {
    await within(f.service.stop(room, line.id));
    // Archiving after done also re-reads the workspace directory, which the gate holds.
    const pending = f.service.done(room, line.id);
    await until(() => !!line.finish, 5000, 'done accepted (line_finish_requested)');
    release();
    const done = await within(pending);
    assert.equal(done.ok, true);
    assert.equal(line.done, true);
    await new Promise(r => setTimeout(r, 200));
    assertNotSent(room, f, round, agentId);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); f.cleanup(); }
});

test('0.13.2 I1 已建会话、未发出时结束房间：房间正常关闭，任务不发出，账本合法', async () => {
  const { f, room, line, round, release, agentId } = await heldBeforeSend();
  try {
    const pending = f.service.finishRoom(room, false);
    await until(() => !!line.finish, 5000, 'finish accepted');
    release();
    await within(pending);
    assert.ok(room.state.closed, 'room closed');
    assert.equal(line.done, true);
    await new Promise(r => setTimeout(r, 200));
    assertNotSent(room, f, round, agentId);
    assert.ok(room.events.some(e => e.event === 'room_closed'));
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); f.cleanup(); }
});

test('0.13.2 I1 发送前复核：旧账本只有 stop_requested（无 round_aborted）也不发出', async () => {
  const { f, room, line, round, release, agentId } = await heldBeforeSend();
  try {
    // A 0.13.2-pre ledger: stop only wrote stop_requested for a started round.
    room.append({ event: 'stop_requested', line_id: line.id, round: round.n });
    release();
    await until(() => !!round.aborted, 5000, 'aborted before send');
    await new Promise(r => setTimeout(r, 100));
    assertNotSent(room, f, round, agentId);
    assert.match(String(round.aborted), /主持人停止，任务未发出/);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); f.cleanup(); }
});

test('0.13.2 I1 发送进行中停止：不补记 round_aborted，按已发出取消，账本合法', async () => {
  const f = await controllerFixture();
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    const original = f.fake.send.bind(f.fake);
    let holding = false;
    f.fake.send = async (id: string, text: string, messageId: string) => { if (id === round.agentId) { holding = true; await gate; } return original(id, text, messageId); };
    await until(() => holding, 5000, 'inside the task send');
    const stopping = f.service.stop(room, line.id);
    await until(() => room.events.some(e => e.event === 'stop_requested'), 5000, 'stop requested');
    assert.equal(round.aborted, null, 'an in-flight send is not recorded as aborted');
    release();
    await within(stopping);
    await until(() => round.sent, 5000, 'send completed');
    assert.equal(round.aborted, null);
    assert.equal(room.events.filter(e => e.event === 'round_aborted').length, 0);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); f.cleanup(); }
});
