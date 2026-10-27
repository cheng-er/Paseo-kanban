import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';

/** Resolves to 'settled' or 'stuck'; a deadlock must fail the test, never hang the runner. */
function settles(promise: Promise<unknown>, ms = 3000): Promise<'settled' | 'stuck'> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve('stuck'), ms); timer.unref();
    promise.then(() => { clearTimeout(timer); resolve('settled'); }, () => { clearTimeout(timer); resolve('settled'); });
  });
}

test('0.13.2 C01 其他房间资源操作 + 本轮第一阶段已完成 + 放弃：三者都能完成，不互等', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    // Count requests on the production resources queue so the interleaving is exact, not timed.
    let requests = 0;
    const resources = f.service.resources, run = resources.run.bind(resources);
    resources.run = ((key: string, fn: () => Promise<unknown>) => { requests++; return run(key, fn); }) as typeof resources.run;
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    // Another room's resource operation holds the global queue while this round finishes stage one.
    let releaseOther!: () => void;
    const before = requests;
    const other = resources.run('resources', () => new Promise<void>(r => { releaseOther = r; }));
    await until(() => !!round.gitPlanned && requests >= before + 2, 5000, 'stage one done, stage two queued on resources');
    const abandon = f.service.abandonRound(room, line.id, '测试放弃');
    await until(() => !!round.aborted, 5000, 'abandon recorded');
    releaseOther();
    await other;
    const probe = resources.run('resources', async () => 'probe');
    assert.equal(await settles(abandon), 'settled', '放弃必须完成');
    assert.equal(await settles(probe), 'settled', '之后的无关资源操作必须完成');
    // The dispatch job ends once it sees the abort; its queue slot is free again.
    const after = f.service.resources.run('resources', async () => 'after');
    assert.equal(await settles(after), 'settled');
    assert.equal(round.aborted, '测试放弃');
    assert.equal(round.sent, false);
    assert.equal(round.workspaceId, null, '中止后不建工作区');
    assert.equal(f.fake.createInputs.filter(i => i.labels?.['discussion-room.line'] === line.id).length, 0, '中止后不建会话');
    assert.equal(room.events.filter(e => e.event === 'round_aborted').length, 1);
  } finally { f.cleanup(); }
});

test('0.13.2 C01 停止派出中的轮次 + 并发资源操作：不互等', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    let requests = 0;
    const resources = f.service.resources, run = resources.run.bind(resources);
    resources.run = ((key: string, fn: () => Promise<unknown>) => { requests++; return run(key, fn); }) as typeof resources.run;
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    let releaseOther!: () => void;
    const before = requests;
    const other = resources.run('resources', () => new Promise<void>(r => { releaseOther = r; }));
    await until(() => !!round.gitPlanned && requests >= before + 2, 5000, 'stage two queued');
    const stop = f.service.stop(room, line.id);
    const finish = f.service.finishRoom(room, false);
    releaseOther();
    await other;
    assert.equal(await settles(stop), 'settled');
    assert.equal(await settles(finish), 'settled');
    assert.equal(await settles(resources.run('resources', async () => 0)), 'settled');
    assert.ok(round.aborted);
    assert.ok(room.state.closed, '结束房间完成');
  } finally { f.cleanup(); }
});
