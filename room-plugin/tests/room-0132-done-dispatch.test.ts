import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';

/** A hang must fail the test, never the runner. */
function within<T>(promise: Promise<T>, ms = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('stuck: did not settle')), ms); timer.unref();
    promise.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

test('0.13.2 C02 派出途中 done 被拒：提示先停止或放弃，线不完成', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    // Hold the task session creation: the round intent is durable but nothing has been sent.
    let release!: () => void;
    f.fake.createGate = new Promise<void>(r => { release = r; });
    const entered = f.fake.createEntered;
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => f.fake.createEntered > entered, 5000, 'dispatch inside createAgent');
    await assert.rejects(within(f.service.done(room, line.id)), /派出还在进行，请先停止或放弃本轮/);
    assert.equal(line.done, false);
    assert.equal(line.finish, null);
    // The CLI entry gives the same refusal.
    const reply = await within(f.service.command({ roomId: room.id, requestId: 'done-mid-dispatch', command: 'done', line: line.id, options: {}, callerId: null } as never));
    assert.equal(reply.ok, false);
    assert.match(String(reply.error), /派出还在进行/);
    assert.equal(room.events.filter(e => e.event === 'line_finish_requested').length, 0);
    release();
    await until(() => round.sent, 5000, 'round sent after release');
  } finally { f.cleanup(); }
});

test('0.13.2 C02 派出第二段遇到已完成的线（旧账本回放）：不建工作区、不建会话，本轮记为中止', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    const workspacesBefore = f.fake.workspaces.size, agentsBefore = f.fake.createInputs.length;
    let requests = 0;
    const resources = f.service.resources, run = resources.run.bind(resources);
    resources.run = ((key: string, fn: () => Promise<unknown>) => { requests++; return run(key, fn); }) as typeof resources.run;
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    // Another resource operation holds the queue, so stage two waits after stage one.
    let releaseOther!: () => void;
    const before = requests;
    const other = resources.run('resources', () => new Promise<void>(r => { releaseOther = r; }));
    await until(() => !!round.gitPlanned && requests >= before + 2, 5000, 'stage two queued on resources');
    // A 0.13.1 ledger could already hold done for a line whose dispatch had not been sent.
    room.append({ event: 'line_finish_requested', line_id: line.id, commit: null, note: '', archive: false });
    room.append({ event: 'line_done', line_id: line.id });
    releaseOther(); await other;
    await until(() => !!round.aborted, 5000, 'round aborted by the guard');
    await resources.run('resources', async () => 0);
    assert.equal(round.sent, false);
    assert.equal(round.workspaceId, null, '不建工作区');
    assert.equal(f.fake.workspaces.size, workspacesBefore);
    assert.equal(f.fake.createInputs.length, agentsBefore, '不建会话');
    assert.match(String(round.aborted), /已完成|已结束/);
  } finally { f.cleanup(); }
});

test('0.13.2 C02 收尾已开始的线不能再派新一轮', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0];
    await until(() => line.rounds[0].sent, 5000, 'sent');
    await until(() => f.fake.agents.get(line.rounds[0].agentId!)?.status === 'idle', 5000, 'idle');
    room.append({ event: 'line_finish_requested', line_id: line.id, commit: null, note: '', archive: false });
    await assert.rejects(f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief, line: line.id, newSession: true }), /任务线不存在或已完成/);
    assert.equal(line.rounds.length, 1);
  } finally { f.cleanup(); }
});
