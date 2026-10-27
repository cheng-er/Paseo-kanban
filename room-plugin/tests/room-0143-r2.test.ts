import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { tempHome, until } from './helpers/fake.ts';
import { ControllerEngine } from '../server/controller-engine.ts';
import { acquireWriter } from '../server/writer-lock.ts';
import { dataHome } from '../server/config.ts';
import { readSessionPreferences, writeSessionPreferences } from '../server/session-preferences.ts';

/** Ported from the r1 re-verification probes (Astra review of 6ea2fd6): R1-01–R1-03 + archive
 *  failure isolation as fixed-behavior tests. */

async function lineFixture(f: Awaited<ReturnType<typeof controllerFixture>>) {
  const room = await f.service.create(f.spec);
  await f.service.dispatch(room, { title: 'r2 probe', tier: '照做', workdir: f.copy, brief: f.brief });
  const result = await f.sent(room);
  await until(() => result.round.sent && f.fake.agents.get(result.agentId)?.status === 'idle', 5000, 'idle and sent');
  return { room, ...result };
}
function injectPathError(target: string, message = 'review injected EACCES') {
  const native = fs.realpathSync.native;
  (fs.realpathSync as any).native = function (p: fs.PathLike, ...args: unknown[]) {
    if (path.resolve(String(p)).toLowerCase() === path.resolve(target).toLowerCase()) throw Object.assign(Error(message), { code: 'EACCES' });
    return (native as Function).call(this, p, ...args);
  };
  return () => { (fs.realpathSync as any).native = native; };
}
function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8', windowsHide: true });
  assert.equal(child.status, 0);
  const pid = Number(child.stdout);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  return pid;
}
const deadPayload = () => JSON.stringify({ pid: deadPid(), token: 'dead-token', createdAt: new Date(0).toISOString() });

test('0.14.3 r3 W (N01 改写): 残留租约不再自动回收，按持有者给手动恢复提示', () => {
  const tmp = tempHome();
  try {
    const dir = path.join(tmp.home, 'manual-lease'); fs.mkdirSync(dir);
    const payload = deadPayload();
    const lock = path.join(dir, '.room-writer.lock');
    fs.writeFileSync(lock, payload);
    // Dead-pid lease: refused with the dead pid and the full lease path; the file stays.
    fs.writeFileSync(lock + '.reclaim', payload);
    const dead = acquireWriter(dir, 0);
    assert.equal(dead.writer, null);
    assert.match(dead.reason!, /PID \d+ 已退出/);
    assert.ok(dead.reason!.includes(lock + '.reclaim'), 'the hint names the lease file to delete');
    assert.ok(fs.existsSync(lock + '.reclaim'), 'the leftover lease is never auto-deleted');
    // Live-pid lease: refused as a recovery still in flight.
    fs.writeFileSync(lock + '.reclaim', JSON.stringify({ pid: process.pid, token: 'live', createdAt: new Date(0).toISOString() }));
    const live = acquireWriter(dir, 0);
    assert.equal(live.writer, null); assert.match(live.reason!, new RegExp(`PID ${process.pid} 正在恢复`));
    assert.ok(fs.existsSync(lock + '.reclaim'));
    // Empty lease and unparseable lease: holder unidentifiable, hint still names the path.
    fs.writeFileSync(lock + '.reclaim', '');
    const empty = acquireWriter(dir, 0);
    assert.equal(empty.writer, null); assert.match(empty.reason!, /无法识别持有者.*\.reclaim/s);
    fs.writeFileSync(lock + '.reclaim', 'not json');
    const garbage = acquireWriter(dir, 0);
    assert.equal(garbage.writer, null); assert.match(garbage.reason!, /无法识别持有者/);
    assert.ok(fs.existsSync(lock + '.reclaim'), 'unparseable lease stays too');
    // Manual removal is the documented recovery — then a fresh acquire wins.
    fs.unlinkSync(lock + '.reclaim');
    const recovered = acquireWriter(dir, 0);
    try { assert.ok(recovered.writer, recovered.reason ?? 'expected writer after manual deletion'); }
    finally { recovered.close(); }
  } finally { tmp.cleanup(); }
});

test('0.14.3 r3 W: 回收成功且租约带 {pid,token,createdAt}，写入失败撤自己租约并报错', () => {
  const tmp = tempHome();
  try {
    const dir = path.join(tmp.home, 'plain-reclaim'); fs.mkdirSync(dir);
    const payload = deadPayload();
    const lock = path.join(dir, '.room-writer.lock');
    fs.writeFileSync(lock, payload);
    // Capture the lease payload as it is written — it must identify the holder like the lock.
    const write = fs.writeFileSync; let leasePayload: unknown = null;
    (fs as any).writeFileSync = function (fd: number, data: unknown, ...args: unknown[]) {
      leasePayload ??= (() => { try { return JSON.parse(String(data)); } catch { return null; } })();
      return (write as Function).call(this, fd, data, ...args);
    };
    let acquired: ReturnType<typeof acquireWriter>;
    try { acquired = acquireWriter(dir, 0); } finally { (fs as any).writeFileSync = write; }
    try {
      assert.ok(acquired!.writer, acquired!.reason ?? 'expected writer');
      const lp = leasePayload as { pid?: unknown; token?: unknown; createdAt?: unknown };
      assert.equal(lp?.pid, process.pid); assert.equal(typeof lp?.token, 'string'); assert.ok(lp?.createdAt);
      assert.ok(!fs.existsSync(lock + '.reclaim'), 'no lease residue after a successful reclaim');
    } finally { acquired!.close(); }
    // A lease-write failure withdraws our own lease and returns the error.
    const dir2 = path.join(tmp.home, 'lease-write-fail'); fs.mkdirSync(dir2);
    const lock2 = path.join(dir2, '.room-writer.lock');
    fs.writeFileSync(lock2, payload);
    const realWrite = fs.writeFileSync;
    (fs as any).writeFileSync = function (fd: number, data: unknown, ...args: unknown[]) {
      throw Object.assign(Error('lease write EIO'), { code: 'EIO' });
    };
    let failed: ReturnType<typeof acquireWriter> | undefined;
    try { failed = acquireWriter(dir2, 0); } finally { (fs as any).writeFileSync = realWrite; }
    assert.equal(failed!.writer, null); assert.match(failed!.reason!, /EIO/);
    assert.ok(!fs.existsSync(lock2 + '.reclaim'), 'a failed lease write leaves no own-lease residue');
  } finally { tmp.cleanup(); }
});

test('0.14.3 r2 R1-02 (N02): 房间自身项目目录无法核实时，全部清理候选退避不删除', async t => {
  const f = await controllerFixture(); let restore = () => {};
  try {
    const alias = path.join(f.home, 'main-alias'); fs.symlinkSync(f.project, alias, 'junction');
    const main = [...f.fake.projects.entries()].find(([, root]) => root === f.project)!;
    assert.ok(main);
    const events: Record<string, any>[] = [], reported: string[] = [];
    // A replayed historical claim: its root and the room path denote the same project. A closed
    // room has no live workspace, so occupancy is no substitute for the keep rule.
    const room = { id: 'historical-main-claim', state: { projectDir: alias, closed: true, controller: { lines: [{ rounds: [{ createdProjectRoot: f.project, createdProjectId: main[0], projectRemoved: false }] }] } }, append(e: Record<string, any>) { events.push(e); } };
    for (const ws of f.fake.workspaces.values()) ws.archived = true;
    assert.deepEqual(await f.fake.listWorkspaces(), []);
    assert.deepEqual(f.service.projectCleanup.claims(room as any), [], 'control: verified alias is correctly excluded');
    f.service.reportError = (e: unknown, id?: string) => { reported.push(String(e) + '|' + id); };
    restore = injectPathError(alias);
    const claims = f.service.projectCleanup.claims(room as any);
    await f.service.projectCleanup.sweep(room as any);
    const removed = !f.fake.projects.has(main[0]);
    const retry = f.service.projectCleanup.retryState(room as any, f.project, main[0]);
    t.diagnostic(JSON.stringify({ claims, removed, events, retry, reported }));
    assert.equal(removed, false, 'own main project must not be removed while its alias is unverifiable');
    assert.ok(retry && retry.next > Date.now(), 'the claim is deferred into backoff, not dropped');
    assert.match(retry!.reason, /核对失败|EACCES/, 'the reason is inspectable');
    assert.equal(reported.length, 1, 'the exceptional reason is reported once');
    // After recovery the normal keep-exclusion returns.
    restore(); restore = () => {};
    assert.deepEqual(f.service.projectCleanup.claims(room as any), []);
    await f.service.projectCleanup.sweep(room as any);
    assert.equal(f.fake.projects.has(main[0]), true, 'still not removed');
    assert.equal(events.filter(e => e.event === 'project_removed').length, 0);
  } finally { restore(); f.cleanup(); }
});

test('0.14.3 r2 R1-03 (N07): 路径异常进入退避时保留原因，异常原因按次与变化上报', async t => {
  const f = await controllerFixture(); let restore = () => {};
  try {
    const { room, round } = await lineFixture(f);
    const other = path.join(f.home, 'foreign-root'); fs.mkdirSync(other);
    f.fake.projects.set('foreign-project', other);
    const reported: string[] = [];
    f.service.reportError = (e: unknown, id?: string) => { reported.push(String(e) + '|' + id); };
    restore = injectPathError(other);
    await f.service.projectCleanup.sweep(room);
    const retry = f.service.projectCleanup.retryState(room, f.copy, round.createdProjectId);
    assert.ok(retry && retry.next > Date.now(), 'backoff is still set');
    assert.match(retry!.reason, /EACCES/, 'the caught canonical error is kept as the defer reason');
    assert.equal(f.service.projectCleanup.due(room), false);
    assert.ok(f.fake.projects.has(round.createdProjectId!), 'nothing was removed');
    assert.equal(reported.length, 1, 'the exceptional reason is reported once');
    await f.service.projectCleanup.sweep(room);
    assert.equal(reported.length, 1, 'an unchanged reason is not re-reported every scan');
    restore(); restore = injectPathError(other, 'probe different EACCES');
    await f.service.projectCleanup.sweep(room);
    assert.equal(reported.length, 2, 'a changed reason is reported again');
    assert.match(f.service.projectCleanup.retryState(room, f.copy, round.createdProjectId)!.reason, /different/);
    // Occupancy deferral is normal contention — recorded as a reason but never reported.
    restore(); restore = () => {};
    await f.service.projectCleanup.sweep(room);
    assert.equal(reported.length, 2, 'occupied is not an error');
    assert.match(f.service.projectCleanup.retryState(room, f.copy, round.createdProjectId)!.reason, /占用中/);
  } finally { restore(); f.cleanup(); }
});

test('0.14.3 r2 归档失败 (N05): 归档持续异常时出错房间仍被逐 tick 观察', async t => {
  const f = await controllerFixture(); let engine: ControllerEngine | undefined;
  try {
    const room = await f.service.create(f.spec);
    const dir = path.join(f.home, 'second'); fs.mkdirSync(dir);
    const workspaceId = await f.fake.createWorkspace(dir, 'second');
    const second = await f.service.create({ ...f.spec, shortName: '另一房间', projectDir: dir, workspaceId, recordDir: path.join(dir, 'records') });
    const run = f.service.sessionArchiver.run.bind(f.service.sessionArchiver);
    f.service.sessionArchiver.run = async (r: typeof room) => { if (r === room) throw Error('probe persistent archive failure'); return run(r); };
    const observed: string[] = [], reported: string[] = [];
    const repair = f.service.repairNotices.bind(f.service);
    f.service.repairNotices = (r: typeof room) => { observed.push(r.id); return repair(r); };
    f.service.reportError = (e: unknown, id?: string) => { reported.push(String(e) + '|' + id); };
    engine = new ControllerEngine(f.service);
    for (let i = 0; i < 3; i++) await engine.tick();
    t.diagnostic(JSON.stringify({ observed, reported }));
    assert.equal(observed.filter(id => id === room.id).length, 3, 'the failed room itself is still observed every tick');
    assert.equal(observed.filter(id => id === second.id).length, 3, 'the healthy room too');
    assert.equal(reported.length, 3, 'the failure is still reported once per tick');
  } finally { await engine?.stop(); f.cleanup(); }
});

test('0.14.3 r2 归档失败 (N06): 归档偏好损坏时 checkRound 仍被调用，修复后照常', async t => {
  const f = await controllerFixture(); let engine: ControllerEngine | undefined;
  try {
    const { room } = await lineFixture(f);
    const prefs = readSessionPreferences(); writeSessionPreferences(prefs.values, prefs.prefsVersion);
    const file = path.join(dataHome(), 'session-prefs.json'), original = fs.readFileSync(file, 'utf8');
    const errors: string[] = []; let observations = 0;
    const check = f.service.checkRound.bind(f.service);
    f.service.checkRound = (async (...args: Parameters<typeof f.service.checkRound>) => { observations++; return check(...args); }) as typeof f.service.checkRound;
    f.service.reportError = (e: unknown, id?: string) => { errors.push(String(e) + '|' + id); };
    fs.writeFileSync(file, '{broken-json');
    engine = new ControllerEngine(f.service);
    for (let i = 0; i < 3; i++) await engine.tick();
    const whileBroken = observations, brokenErrors = errors.length;
    fs.writeFileSync(file, original);
    await engine.tick();
    t.diagnostic(JSON.stringify({ errors, whileBroken, brokenErrors, afterRepair: observations }));
    assert.ok(whileBroken > 0, 'checkRound is still called while the archive prefs are broken');
    assert.equal(brokenErrors, 1, 'B03: one readable error per cause, not one per broken tick');
    assert.match(errors[0]!, /会话管理设置文件读不出/);
    assert.equal(errors.length, brokenErrors, 'no new errors after the file is repaired');
    assert.equal(room.readOnlyReason, null);
  } finally { await engine?.stop(); f.cleanup(); }
});
