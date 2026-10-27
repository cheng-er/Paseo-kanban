import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { ControllerEngine } from '../server/controller-engine.ts';

/** Ported from the r2 re-verification probes (Astra review of 94ba89c): R2-03–R2-05 as
 *  fixed-behavior tests, keeping the Q05/Q08/Q09 expectations that must still hold. */

async function lineFixture(f: Awaited<ReturnType<typeof controllerFixture>>) {
  const room = await f.service.create(f.spec);
  await f.service.dispatch(room, { title: 'r3 probe', tier: '照做', workdir: f.copy, brief: f.brief });
  const x = await f.sent(room);
  await until(() => !!(x.round.sent && x.round.createdProjectRoot && f.fake.agents.get(x.agentId)?.status === 'idle'), 5000);
  return { room, ...x };
}
function mainClaimFixture(f: Awaited<ReturnType<typeof controllerFixture>>, two = false) {
  const alias = path.join(f.home, 'main-alias'); fs.symlinkSync(f.project, alias, 'junction');
  const [id] = [...f.fake.projects].find(([, root]) => root === f.project)!;
  const rounds: Record<string, any>[] = [{ createdProjectRoot: f.project, createdProjectId: id, projectRemoved: false }];
  if (two) { f.fake.projects.set('copy-project', f.copy); rounds.push({ createdProjectRoot: f.copy, createdProjectId: 'copy-project', projectRemoved: false }); }
  for (const ws of f.fake.workspaces.values()) ws.archived = true;
  const events: Record<string, any>[] = [];
  const room = { id: 'main-claim', state: { projectDir: alias, closed: true, controller: { lines: [{ rounds }] } }, append(e: Record<string, any>) { events.push(e); } };
  return { alias, id, room, events };
}

test('0.14.3 r3 R2-03 (Q03): 主目录只核对一次，核对结果贯穿整次 sweep', async t => {
  const f = await controllerFixture(); const native = fs.realpathSync.native;
  try {
    const { alias, id, room } = mainClaimFixture(f);
    assert.deepEqual(f.service.projectCleanup.claims(room as any), [], 'control: verified alias excludes its own project');
    let reads = 0;
    // After the first canonicalize, any further read of the alias would fail — the fixed sweep
    // must not perform one: reads stays 1 and the main project is excluded, not removed.
    (fs.realpathSync as any).native = function (p: fs.PathLike, ...args: unknown[]) {
      if (path.resolve(String(p)).toLowerCase() === path.resolve(alias).toLowerCase() && ++reads >= 2)
        throw Object.assign(Error('main alias became unreadable after sweep precheck'), { code: 'EACCES' });
      return (native as Function).call(this, p, ...args);
    };
    await f.service.projectCleanup.sweep(room as any);
    const removed = !f.fake.projects.has(id);
    t.diagnostic(JSON.stringify({ mainChecks: reads, removed }));
    assert.equal(reads, 1, 'the room project dir is canonicalized exactly once per sweep');
    assert.equal(removed, false, 'a second-check failure can no longer lose the keep exclusion');
    assert.equal(f.service.projectCleanup.retryState(room as any, f.project, id), null, 'nothing deferred — the claim was simply excluded');
  } finally { (fs.realpathSync as any).native = native; f.cleanup(); }
});

test('0.14.3 r3 设计方补丁 (D1): 候选根目录在 claims 里核对失败一次、sweep 里又成功时，主项目仍被排除', async t => {
  const f = await controllerFixture(); const native = fs.realpathSync.native;
  try {
    const { id, room, events } = mainClaimFixture(f);
    let rootReads = 0;
    // Only the first canonicalize of the claim root (inside claims()) fails; it is emitted raw and
    // skips the keep-check there. Later checks succeed, so sweep itself must exclude it.
    (fs.realpathSync as any).native = function (p: fs.PathLike, ...args: unknown[]) {
      if (path.resolve(String(p)).toLowerCase() === path.resolve(f.project).toLowerCase() && ++rootReads === 1)
        throw Object.assign(Error('transient EACCES on claim root'), { code: 'EACCES' });
      return (native as Function).call(this, p, ...args);
    };
    await f.service.projectCleanup.sweep(room as any);
    t.diagnostic(JSON.stringify({ rootReads, events }));
    assert.equal(f.fake.projects.has(id), true, 'the room project must not be removed');
    assert.deepEqual(events, []);
  } finally { (fs.realpathSync as any).native = native; f.cleanup(); }
});

test('0.14.3 r3 R2-05 (Q05 保持): 主目录持续失败时全候选退避带原因，恢复后照常', async t => {
  let now = 1000; const f = await controllerFixture({ clock: () => now }); const native = fs.realpathSync.native;
  try {
    const { alias, id, room } = mainClaimFixture(f, true);
    const reported: string[] = [];
    f.service.reportError = (e: unknown, rid?: string) => { reported.push(String(e) + '|' + rid); };
    (fs.realpathSync as any).native = function (p: fs.PathLike, ...args: unknown[]) {
      if (path.resolve(String(p)).toLowerCase() === path.resolve(alias).toLowerCase()) throw Object.assign(Error('main EACCES'), { code: 'EACCES' });
      return (native as Function).call(this, p, ...args);
    };
    await f.service.projectCleanup.sweep(room as any, { fresh: false });
    const first = [f.service.projectCleanup.retryState(room as any, f.project, id), f.service.projectCleanup.retryState(room as any, f.copy, 'copy-project')];
    assert.ok(first.every(r => r?.next === now + 300000 && /房间项目目录核对失败/.test(r.reason)));
    assert.equal(f.service.projectCleanup.due(room as any), false);
    assert.ok(f.fake.projects.has(id) && f.fake.projects.has('copy-project'));
    now += 300001; assert.equal(f.service.projectCleanup.due(room as any), true);
    await f.service.projectCleanup.sweep(room as any, { fresh: false });
    assert.equal(f.service.projectCleanup.retryState(room as any, f.copy, 'copy-project')!.next, now + 600000);
    assert.equal(reported.length, 2, 'each candidate reported once, not once per scan');
    (fs.realpathSync as any).native = native; now += 600001;
    assert.deepEqual(f.service.projectCleanup.claims(room as any), [{ root: f.copy, id: 'copy-project' }]);
    await f.service.projectCleanup.sweep(room as any, { fresh: false });
    assert.ok(f.fake.projects.has(id)); assert.equal(f.fake.projects.has('copy-project'), false);
    t.diagnostic(JSON.stringify({ first, reported, mainKept: f.fake.projects.has(id) }));
  } finally { (fs.realpathSync as any).native = native; f.cleanup(); }
});

test('0.14.3 r3 R2-04 (Q04): removeProject 失败按首次与原因变化上报', async t => {
  const f = await controllerFixture();
  try {
    const { room, round } = await lineFixture(f);
    await f.fake.archiveWorkspace(round.workspaceId!);
    const reported: string[] = [];
    f.service.reportError = (e: unknown, id?: string) => { reported.push(String(e) + '|' + id); };
    let why = 'host remove A'; f.fake.removeProject = async () => { throw Error(why); };
    await f.service.projectCleanup.sweep(room); await f.service.projectCleanup.sweep(room);
    why = 'host remove B'; await f.service.projectCleanup.sweep(room);
    const retry = f.service.projectCleanup.retryState(room, f.copy, round.createdProjectId);
    t.diagnostic(JSON.stringify({ reported, retry, projectStillThere: f.fake.projects.has(round.createdProjectId!) }));
    assert.match(retry!.reason, /移除失败.*host remove B/);
    assert.ok(f.fake.projects.has(round.createdProjectId!));
    assert.equal(reported.length, 2, 'removeProject is a host call failure: reported once and on reason change');
  } finally { f.cleanup(); }
});

test('0.14.3 r3 R2-05 (Q07): 归档写账本令房间只读后，不再执行宿主移除', async t => {
  const f = await controllerFixture(); const open = fs.openSync; let engine: ControllerEngine | undefined;
  try {
    const { room, line, round, agentId } = await lineFixture(f);
    await f.fake.archiveWorkspace(round.workspaceId!);
    f.service.sessionArchiver.intend(room, 'implementation', line, round, agentId);
    const logStart = f.fake.log.length, before = room.events.length;
    let failed = false;
    (fs as any).openSync = function (p: fs.PathLike, flags: string | number, ...args: unknown[]) {
      if (!failed && String(p) === room.jsonlPath && flags === 'a') { failed = true; throw Object.assign(Error('archival ledger EIO'), { code: 'EIO' }); }
      return (open as Function).call(this, p, flags, ...args);
    };
    engine = new ControllerEngine(f.service); await engine.tick(); (fs as any).openSync = open;
    const removed = !f.fake.projects.has(round.createdProjectId!);
    const hostCalls = f.fake.log.slice(logStart), newEvents = room.events.slice(before).map(e => e.event);
    t.diagnostic(JSON.stringify({ failed, readOnly: room.readOnlyReason, removed, newEvents, hostCalls }));
    assert.ok(failed && room.readOnlyReason);
    assert.equal(removed, false, 'a read-only room must not perform unrecordable project removal');
    assert.equal(hostCalls.filter(l => String(l).startsWith('remove project')).length, 0, 'no removeProject reached the host');
  } finally { (fs as any).openSync = open; await engine?.stop(); f.cleanup(); }
});

test('0.14.3 r3 R2-05: sweep 内房间变只读也挡在 removeProject 之前，原因记「房间只读」', async t => {
  const f = await controllerFixture();
  try {
    const { room, round } = await lineFixture(f);
    await f.fake.archiveWorkspace(round.workspaceId!);
    const reported: string[] = [];
    f.service.reportError = (e: unknown, id?: string) => { reported.push(String(e) + '|' + id); };
    room.readOnlyReason = '账本或派生文件写失败，房间只读：injected';
    const logStart = f.fake.log.length;
    await f.service.projectCleanup.sweep(room);
    const retry = f.service.projectCleanup.retryState(room, f.copy, round.createdProjectId);
    t.diagnostic(JSON.stringify({ retry, reported, hostCalls: f.fake.log.slice(logStart) }));
    assert.ok(f.fake.projects.has(round.createdProjectId!), 'no removal on a read-only room');
    assert.match(retry!.reason, /房间只读/);
    assert.equal(reported.length, 0, 'read-only is already surfaced — no extra report');
    assert.equal(f.fake.log.slice(logStart).filter(l => String(l).startsWith('remove project')).length, 0);
  } finally { f.cleanup(); }
});

test('0.14.3 r3 R2-05 (Q08 保持): restore 中归档异常且房间仍可写时继续恢复', async t => {
  const f = await controllerFixture();
  try {
    const { room } = await lineFixture(f);
    const repair = f.service.repairNotices.bind(f.service); let repairs = 0;
    f.service.repairNotices = (r: typeof room) => { if (r === room) repairs++; return repair(r); };
    f.service.sessionArchiver.run = async () => { throw Error('restore archive failure'); };
    await f.service.restore();
    t.diagnostic(JSON.stringify({ repairs, health: f.service.health(room.id), readOnly: room.readOnlyReason }));
    assert.equal(repairs, 1); assert.equal(room.readOnlyReason, null); assert.equal(f.service.health().ready, true);
  } finally { f.cleanup(); }
});

test('0.14.3 r3 R2-05 (Q09 保持): 仍可写房间在归档异常后照常清理、观察、投递', async t => {
  const f = await controllerFixture(); let engine: ControllerEngine | undefined;
  try {
    const { room } = await lineFixture(f), calls: string[] = [];
    f.service.sessionArchiver.run = async () => { throw Error('archive-only failure'); };
    const sweep = f.service.projectCleanup.sweep.bind(f.service.projectCleanup);
    f.service.projectCleanup.sweep = (async (...args: Parameters<typeof f.service.projectCleanup.sweep>) => { calls.push('cleanup'); return sweep(...args); }) as typeof f.service.projectCleanup.sweep;
    const check = f.service.checkRound.bind(f.service);
    f.service.checkRound = (async (...args: Parameters<typeof f.service.checkRound>) => { calls.push('checkRound'); return check(...args); }) as typeof f.service.checkRound;
    const deliver = f.service.deliver.bind(f.service);
    f.service.deliver = (async (...args: Parameters<typeof f.service.deliver>) => { calls.push('deliver'); return deliver(...args); }) as typeof f.service.deliver;
    engine = new ControllerEngine(f.service); await engine.tick();
    t.diagnostic(JSON.stringify({ calls, readOnly: room.readOnlyReason }));
    assert.ok(calls.includes('cleanup') && calls.includes('checkRound') && calls.includes('deliver'));
    assert.equal(room.readOnlyReason, null);
  } finally { await engine?.stop(); f.cleanup(); }
});
