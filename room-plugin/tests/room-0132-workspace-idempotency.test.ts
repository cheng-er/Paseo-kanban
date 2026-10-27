import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { FakeDaemon, until } from './helpers/fake.ts';

const sameDir = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

test('0.13.2 C04 FakeDaemon 按真宿主语义处理工作区 idempotencyKey', async () => {
  const fake = new FakeDaemon(), dir = process.cwd();
  const a = await fake.createWorkspace(dir, 't', 'k1');
  assert.equal(await fake.createWorkspace(dir, 't', 'k1'), a, '同键同请求拿回同一个工作区');
  await assert.rejects(fake.createWorkspace(dir, 'other title', 'k1'), /workspace_request_key_conflict/, '同键不同请求冲突');
  assert.notEqual(await fake.createWorkspace(dir, 't'), await fake.createWorkspace(dir, 't'), '不带键时每次新建（宿主按目录不去重）');
  fake.workspaceCrashes = 1;
  await assert.rejects(fake.createWorkspace(dir, 'u', 'k2'), /connection/);
  await assert.rejects(fake.createWorkspace(dir, 'u', 'k2'), /workspace_request_outcome_unknown/, '创建途中宿主中断：该键永久结果不明');
});

test('0.13.2 C04 宿主建成功、回执超时：重试拿回同一个工作区，项目归属不丢', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    f.fake.workspaceReceiptsLost = 1;
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => !!round.dispatchUnknown, 5000, 'dispatch outcome unknown');
    const created = () => [...f.fake.workspaces.values()].filter(w => sameDir(w.cwd, f.copy));
    assert.equal(created().length, 1, '宿主已建好一个');
    assert.equal(round.workspaceId, null, '账本还不知道');
    await f.service.retryDispatch(room, line.id);
    await until(() => round.sent, 5000, 'sent after retry');
    assert.equal(created().length, 1, '重试后仍只有一个工作区');
    assert.equal(round.workspaceId, [...f.fake.workspaces].find(([, w]) => sameDir(w.cwd, f.copy))![0]);
    assert.ok(round.createdProjectRoot && sameDir(round.createdProjectRoot, f.copy), `createdProjectRoot=${round.createdProjectRoot}`);
    assert.ok(f.fake.workspaceKeys().includes(`${room.id}/${line.id}/r1`), '用 房间id/线号/r轮次 作为稳定键');
    const intents = room.events.filter(e => e.event === 'round_workspace_intended');
    assert.equal(intents.length, 1, '创建意图只落盘一次');
  } finally { f.cleanup(); }
});

test('0.13.2 C04 宿主创建途中中断（该键结果不明）：按标题和目录认领唯一候选，不重复创建', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    f.fake.workspaceCrashes = 1;
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => !!round.dispatchUnknown, 5000, 'dispatch outcome unknown');
    await f.service.retryDispatch(room, line.id);
    await until(() => round.sent, 5000, 'sent after retry');
    assert.equal([...f.fake.workspaces.values()].filter(w => sameDir(w.cwd, f.copy)).length, 1);
    assert.ok(round.createdProjectRoot && sameDir(round.createdProjectRoot, f.copy));
  } finally { f.cleanup(); }
});
