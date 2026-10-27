import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { ControllerEngine } from '../server/controller-engine.ts';
import { ControllerService } from '../server/controller.ts';
import { ProjectCleanup } from '../server/project-cleanup.ts';
import { RoomStore } from '../server/store.ts';
import { validateEvents } from '../shared/core/validate.ts';

const MIN = 60_000;
type F = Awaited<ReturnType<typeof controllerFixture>>;
const projectAt = (f: F, dir: string) => [...f.fake.projects].find(([, root]) => root === dir)?.[0];

async function finishedLine(f: F) {
  const room = await f.service.create(f.spec);
  await f.service.dispatch(room, { title: 'cleanup', tier: '照做', brief: f.brief, workdir: f.copy });
  const { line, agentId } = await f.sent(room);
  await until(() => f.fake.agents.get(agentId)!.status === 'idle');
  return { room, line, workspaceId: line.rounds[0].workspaceId! };
}
/** removeProject fails `times` times, then behaves like the host again. */
function failingRemove(f: F, times: number) {
  const remove = f.fake.removeProject.bind(f.fake); let attempts = 0;
  f.fake.removeProject = async (id: string) => { attempts++; if (times-- > 0) throw Error('timeout'); return remove(id); };
  return () => attempts;
}

test('0.13.2 C06 删除失败后，没有新的归档也会由后台补扫删除；退避 5 分钟起、翻倍', async () => {
  let now = Date.parse('2026-10-10T00:00:00Z');
  const f = await controllerFixture({ clock: () => now });
  try {
    const { room, line } = await finishedLine(f);
    assert.ok(line.rounds[0].createdProjectId, '认领记下项目 id');
    const attempts = failingRemove(f, 2);
    await f.service.done(room, line.id); await f.service.sessionArchiver.run(room);
    assert.equal(attempts(), 1); assert.ok(projectAt(f, f.copy), '第一次删除失败，项目还在');
    const engine = new ControllerEngine(f.service);
    await engine.tick();
    assert.equal(attempts(), 1, '退避期内不重试');
    now += 5 * MIN; await engine.tick();
    assert.equal(attempts(), 2, '5 分钟后重试（又失败）');
    now += 9 * MIN; await engine.tick();
    assert.equal(attempts(), 2, '第二次退避是 10 分钟');
    now += 1 * MIN; await engine.tick();
    assert.equal(attempts(), 3);
    assert.equal(projectAt(f, f.copy), undefined, '补扫删除成功');
    assert.ok(room.events.some(e => e.event === 'project_removed' && e.project_root === f.copy && !e.absent));
    now += 120 * MIN; await engine.tick();
    assert.equal(attempts(), 3, '成功后不再重试');
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('0.13.2 C06 退避上限 1 小时；被占用跳过也算待补扫', async () => {
  let now = Date.parse('2026-10-10T00:00:00Z');
  const f = await controllerFixture({ clock: () => now });
  try {
    const { room, line } = await finishedLine(f);
    const other = await f.fake.createWorkspace(f.copy, 'host opened this folder too');
    await f.service.done(room, line.id); await f.service.sessionArchiver.run(room);
    assert.ok(projectAt(f, f.copy), '被占用，保留');
    const engine = new ControllerEngine(f.service);
    for (let i = 0; i < 6; i++) { now += 60 * MIN; await engine.tick(); }
    const state = f.service.projectCleanup.retryState(room, line.rounds[0].createdProjectRoot!, line.rounds[0].createdProjectId!)!;
    assert.ok(state.next - now <= ProjectCleanup.RETRY_MAX_MS, `next in ${(state.next - now) / MIN} min`);
    await f.fake.archiveWorkspace(other);
    now += 60 * MIN; await engine.tick();
    assert.equal(projectAt(f, f.copy), undefined, '占用解除后由后台删除');
  } finally { f.cleanup(); }
});

test('0.13.2 C06 结束房间时删除失败：房间已结束后由后台补扫删除，账本仍合法', async () => {
  let now = Date.parse('2026-10-10T00:00:00Z');
  const f = await controllerFixture({ clock: () => now });
  try {
    const { room } = await finishedLine(f);
    const attempts = failingRemove(f, 1);
    await f.service.finishRoom(room, true);
    assert.ok(room.state.closed); assert.equal(attempts(), 1); assert.ok(projectAt(f, f.copy));
    now += 5 * MIN; await new ControllerEngine(f.service).tick();
    assert.equal(attempts(), 2); assert.equal(projectAt(f, f.copy), undefined);
    assert.deepEqual(validateEvents(room.events), []);
    assert.deepEqual(f.service.projectCleanup.candidates(room), []);
  } finally { f.cleanup(); }
});

test('0.13.2 C06 重启后从账本恢复候选项并补扫', async () => {
  const f = await controllerFixture();
  try {
    const { room, line } = await finishedLine(f);
    failingRemove(f, 1);
    await f.service.done(room, line.id); await f.service.sessionArchiver.run(room);
    assert.ok(projectAt(f, f.copy));
    const store = new RoomStore(() => {}); store.loadAll(() => {});
    const next = new ControllerService({ adapter: f.fake, store, catalog: f.catalog, commandPath:f.service.commandPath,tierSettings:f.service.tierSettings });
    next.recordsLoaded(); await next.restore();
    assert.deepEqual(next.projectCleanup.candidates(store.get(room.id)!), [f.copy], '候选项来自账本');
    await new ControllerEngine(next).tick();
    assert.equal(projectAt(f, f.copy), undefined);
  } finally { f.cleanup(); }
});

test('0.13.2 C05 同路径后来重建的项目不会被误删（按项目 id 认领）', async () => {
  const f = await controllerFixture();
  try {
    const { room, line } = await finishedLine(f);
    const ours = line.rounds[0].createdProjectId!;
    assert.equal(projectAt(f, f.copy), ours);
    // The host user removes the project, then a new project is registered at the same path.
    f.fake.projects.delete(ours); f.fake.projects.set('project-recreated', f.copy);
    await f.service.done(room, line.id); await f.service.sessionArchiver.run(room);
    assert.equal(f.fake.projects.get('project-recreated'), f.copy, '重建的项目保留');
    assert.equal(f.fake.log.some(l => l.startsWith('remove project')), false);
    assert.ok(room.events.some(e => e.event === 'project_removed' && e.absent === true && e.project_id === ours), '记为已不在，不再补扫');
    assert.deepEqual(f.service.projectCleanup.candidates(room), []);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('0.13.2 C05 旧记录（round_project_created 无 project_id）照样回放并按路径清理', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    // A 0.13.1 writer: the claim carries only the root.
    const append = room.append.bind(room);
    room.append = (d: any) => { if (d.event === 'round_project_created') { const { project_id: _drop, ...old } = d; return append(old); } return append(d); };
    await f.service.dispatch(room, { title: 'legacy', tier: '照做', brief: f.brief, workdir: f.copy });
    const { line, agentId } = await f.sent(room);
    await until(() => f.fake.agents.get(agentId)!.status === 'idle');
    room.append = append;
    assert.equal(line.rounds[0].createdProjectRoot, f.copy);
    assert.equal(line.rounds[0].createdProjectId, undefined);
    assert.deepEqual(validateEvents(room.events), []);
    const store = new RoomStore(() => {}); store.loadAll(() => {});
    assert.equal(store.get(room.id)!.readOnlyReason, null, '旧形状可回放');
    await f.service.done(room, line.id); await f.service.sessionArchiver.run(room);
    assert.equal(projectAt(f, f.copy), undefined);
  } finally { f.cleanup(); }
});

test('0.13.2 C05 最后一次查询与删除之间没有其他宿主调用', async () => {
  const f = await controllerFixture();
  try {
    const { room, line } = await finishedLine(f);
    const order: string[] = [];
    const lp = f.fake.listProjects.bind(f.fake), lw = f.fake.listWorkspaces.bind(f.fake), rp = f.fake.removeProject.bind(f.fake);
    f.fake.listProjects = async () => { order.push('listProjects'); return lp(); };
    f.fake.listWorkspaces = async () => { order.push('listWorkspaces'); return lw(); };
    f.fake.removeProject = async (id: string) => { order.push('remove'); return rp(id); };
    await f.service.done(room, line.id); await f.service.sessionArchiver.run(room);
    const i = order.lastIndexOf('remove');
    assert.ok(i > 0); assert.equal(order[i - 1], 'listWorkspaces', order.join(','));
  } finally { f.cleanup(); }
});
