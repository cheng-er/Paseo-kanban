import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { isActiveRound } from '../shared/core/controller.ts';
import { SendError } from '../server/adapter/paseo.ts';

/** A hang must fail the test, never the runner. */
function within<T>(promise: Promise<T>, ms = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('stuck: did not settle')), ms); timer.unref();
    promise.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

/**
 * I2 (0.13.2): the real host has no provider process tree for a session that never received a
 * message, so captureProcesses throws for it. Only the task sessions are affected here.
 */
function failCapture(f: Awaited<ReturnType<typeof controllerFixture>>, when: (id: string) => boolean) {
  const original = f.fake.captureProcesses.bind(f.fake);
  let calls = 0;
  f.fake.captureProcesses = async (id, cwd, previous) => { if (when(id)) { calls++; throw Error('Session provider tree could not be verified'); } return original(id, cwd, previous); };
  return () => calls;
}

/** Session created (round_started), task not sent; the pre-send host re-check is held. */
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
  const agentId = round.agentId!;
  const captures = failCapture(f, id => id === agentId && f.fake.agents.get(id)!.sends.length === 0);
  return { f, room, line, round, release, agentId, captures };
}

test('0.13.2 I2 未发出即停止：不核对进程，无残留无错误，done 直接成功', async () => {
  const { f, room, line, round, release, agentId, captures } = await heldBeforeSend();
  try {
    const stop = await within(f.service.stop(room, line.id));
    assert.equal(stop.ok, true);
    assert.match(String(stop.reason), /任务未发出/);
    assert.equal(captures(), 0, '不调用进程核对');
    assert.ok(f.fake.log.includes(`cancel ${agentId}`), '照常取消会话');
    const found = room.events.findLast(e => e.event === 'processes_found') as { processes: unknown[]; error?: string };
    assert.deepEqual(found.processes, []); assert.equal(found.error, undefined);
    assert.equal(round.processError, null);
    assert.equal(isActiveRound(round), false);
    release();
    await new Promise(r => setTimeout(r, 150));
    const done = await within(f.service.done(room, line.id));
    assert.equal(done.ok, true); assert.equal(line.done, true);
    assert.equal(f.fake.agents.get(agentId)!.sends.length, 0);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); f.cleanup(); }
});

test('0.13.2 I2 未发出时结束房间：一次就 room_closed，不重复停止', async () => {
  const { f, room, line, round, release, agentId } = await heldBeforeSend();
  try {
    const pending = f.service.finishRoom(room, false);
    await until(() => !!line.finish || !!room.state.closed, 5000, 'finish reached the line').catch(() => {});
    release();
    await within(pending);
    assert.ok(room.state.closed, 'room closed on the first finishRoom');
    assert.equal(room.events.filter(e => e.event === 'room_closed').length, 1);
    assert.equal(room.events.filter(e => e.event === 'stop_requested').length, 1, '只停止一次');
    await within(f.service.finishRoom(room, false));
    assert.equal(room.events.filter(e => e.event === 'stop_requested').length, 1, '再次结束不再停止');
    assert.equal(round.sent, false);
    assert.equal(f.fake.agents.get(agentId)!.sends.length, 0);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); f.cleanup(); }
});

test('0.13.2 I2 反例：已发送的轮次停止时进程核对失败，仍记错误，done 仍被拦', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => round.sent, 5000, 'sent');
    const agentId = round.agentId!;
    failCapture(f, id => id === agentId);
    const stop = await within(f.service.stop(room, line.id));
    assert.match(String(stop.reason), /进程归属未核对/);
    assert.match(String(round.processError), /进程归属未核对/);
    assert.equal(isActiveRound(round), true);
    await assert.rejects(within(f.service.done(room, line.id)), /请先停止并核对/);
    assert.equal(line.done, false);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('0.13.2 m8 发送结果不明后停止：不当作未发出，照常核对进程', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    f.fake.responder = () => ({ gate: new Promise(() => {}) }); // the delivered task keeps running
    // The host receives the task but the reply is lost.
    const original = f.fake.send.bind(f.fake); let lost = 0;
    f.fake.send = async (id: string, text: string, messageId: string) => { await original(id, text, messageId); if (messageId.startsWith('dr-line-') && lost++ === 0) throw new SendError('timeout waiting for agent message response', 'outcome_unknown'); };
    let captureCalls = 0; const capture = f.fake.captureProcesses.bind(f.fake);
    f.fake.captureProcesses = async (...args: Parameters<typeof capture>) => { captureCalls++; return capture(...args); };
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => !!round.dispatchUnknown, 5000, 'dispatch unknown');
    const stop = await within(f.service.stop(room, line.id));
    assert.equal(stop.ok, true);
    assert.ok(captureCalls > 0, '照常核对进程');
    assert.notEqual(stop.reason, '已停止（任务未发出，无需核对进程）');
    assert.ok(!room.events.some(e => e.event === 'round_aborted' && e.line_id === line.id && e.round === round.n), '不记「任务未发出」中止');
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});
