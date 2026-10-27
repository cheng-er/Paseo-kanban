import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { fork, spawnSync } from 'node:child_process';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { tempHome, until } from './helpers/fake.ts';
import { ControllerEngine } from '../server/controller-engine.ts';
import { checkControllerResult } from '../server/controller-result.ts';
import { readSessionPreferences, writeSessionPreferences } from '../server/session-preferences.ts';
import { acquireWriter } from '../server/writer-lock.ts';

/** Ported from review-probes (Astra re-verification of e5aa4df): RV01–RV06 as fixed-behavior tests. */

async function lineFixture(f: Awaited<ReturnType<typeof controllerFixture>>) {
  const room = await f.service.create(f.spec);
  await f.service.dispatch(room, { title: 'r1 probe', tier: '照做', workdir: f.copy, brief: f.brief });
  const result = await f.sent(room);
  await until(() => result.round.sent && f.fake.agents.get(result.agentId)?.status === 'idle', 5000, 'idle and sent');
  return { room, ...result };
}
function injectPathError(target: string) {
  const native = fs.realpathSync.native;
  (fs.realpathSync as any).native = function (p: fs.PathLike, ...args: unknown[]) {
    if (path.resolve(String(p)).toLowerCase() === path.resolve(target).toLowerCase()) throw Object.assign(Error('review injected EACCES'), { code: 'EACCES' });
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

test('0.14.3 r1 RV02 (P04): 缺席的历史轮次不挡完成与结束房间', async () => {
  const f = await controllerFixture();
  const prefs = readSessionPreferences();
  try {
    writeSessionPreferences({ ...prefs.values, archive: { ...prefs.values.archive, replaced: false } }, prefs.prefsVersion);
    const { room, line, round, agentId } = await lineFixture(f);
    assert.equal(round.endedAt, null, 'host idle can precede the observation engine');
    await f.service.rework(room, line.id, f.brief, true);
    await until(() => line.rounds.length === 2 && line.rounds[1].sent && f.fake.agents.get(line.rounds[1].agentId!)?.status === 'idle', 5000);
    f.fake.agents.delete(agentId); // Host/user removes the old session before an end event was recorded.
    await f.service.stop(room, line.id);
    await f.service.confirmProcessesClear(room, line.id, true);
    await f.service.restore();
    const doneError = await f.service.done(room, line.id, { archive: false }).then(() => null, String);
    assert.equal(doneError, null, 'a replaced round whose session vanished must not block done');
    assert.equal(line.done, true);
    const closeError = await f.service.finishRoom(room, false).then(() => null, String);
    assert.equal(closeError, null, 'finishRoom must not be blocked either');
  } finally {
    writeSessionPreferences(prefs.values, prefs.prefsVersion);
    f.cleanup();
  }
});

test('0.14.3 r1 RV03 (P05): 工作区归档预检 EACCES 转成该意图的 deferred，不中断全局扫描', async () => {
  const f = await controllerFixture(); let restore = () => {}; let engine: ControllerEngine | undefined;
  try {
    const { room, line, round, agentId } = await lineFixture(f);
    await f.fake.archive(agentId);
    f.fake.agents.set('stray', { ...f.fake.agents.get(agentId)!, id: 'stray', workspaceId: undefined, cwd: f.project, archivedAt: null, status: 'idle' });
    f.service.sessionArchiver.intend(room, 'implementation', line, round, round.workspaceId!, null, 'workspace');
    const secondDir = path.join(f.home, 'other-main'); fs.mkdirSync(secondDir);
    const secondWs = await f.fake.createWorkspace(secondDir, 'other');
    const second = await f.service.create({ ...f.spec, shortName: '另一房间', projectDir: secondDir, workspaceId: secondWs, recordDir: path.join(secondDir, 'records') });
    const visited: string[] = []; const repair = f.service.repairNotices.bind(f.service);
    f.service.repairNotices = (r: typeof room) => { visited.push(r.id); return repair(r); };
    restore = injectPathError(f.copy); engine = new ControllerEngine(f.service);
    const errors: (string | null)[] = [];
    for (let i = 0; i < 2; i++) errors.push(await engine.tick().then(() => null, String));
    const intent = room.state.controller!.archives!.find(a => a.target === round.workspaceId)!;
    assert.ok(intent.status === 'deferred' || intent.status === 'failed', `intent settled with a reason, got ${intent.status}`);
    assert.ok(intent.reason, '归档意图带原因');
    assert.equal(visited.includes(second.id), true, 'one workspace realpath failure starved the second room on both ticks');
  } finally { restore(); await engine?.stop(); f.cleanup(); }
});

test('0.14.3 r1 RV05 (P06): 清理时 realpath 出错进入已有退避，不再逃出', async () => {
  const f = await controllerFixture(); let restore = () => {};
  try {
    const { room, round } = await lineFixture(f);
    const other = path.join(f.home, 'foreign-root'); fs.mkdirSync(other);
    f.fake.projects.set('foreign-project', other);
    restore = injectPathError(other);
    const error = await f.service.projectCleanup.sweep(room).then(() => null, String);
    restore();
    const retry = f.service.projectCleanup.retryState(room, f.copy, round.createdProjectId);
    assert.equal(error, null, 'a per-candidate realpath failure must not escape sweep');
    assert.ok(retry && retry.next > Date.now(), 'realpath rejection left no backoff entry');
    assert.equal(f.service.projectCleanup.due(room), false, 'deferred claim must not be retried immediately');
  } finally { restore(); f.cleanup(); }
});

test('0.14.3 r1 RV04 (P14): 成功的归档不被后续清理失败改写', async () => {
  const f = await controllerFixture(); let restore = () => {};
  try {
    const { room, line, round, agentId } = await lineFixture(f);
    await f.fake.archive(agentId);
    f.service.sessionArchiver.intend(room, 'implementation', line, round, round.workspaceId!, null, 'workspace');
    restore = injectPathError(f.project);
    await f.service.sessionArchiver.run(room);
    const a = room.state.controller!.archives!.find(a => a.target === round.workspaceId)!;
    const recorded = room.events.filter(e => e.event === 'session_archive_finished' && e.archive_id === a.id).map((e: any) => e.status);
    assert.equal(a.status, 'success', 'project cleanup is a separate effect after workspace archive succeeded');
    assert.deepEqual(recorded, ['success']);
    assert.ok(line.archivedWorkspaces.includes(round.workspaceId!));
  } finally { restore(); f.cleanup(); }
});

test('0.14.3 r3 W (P08): 并发回收时活租约拒绝第二个写者', async t => {
  const tmp = await controllerFixture(); const children: ReturnType<typeof fork>[] = [];
  const seed = await tmp.service.create(tmp.spec);
  const dir = path.join(tmp.home, 'lease-race'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'room.jsonl'), seed.events.map(e => JSON.stringify(e)).join('\n') + '\n');
  const dead = deadPid();
  const payload = JSON.stringify({ pid: dead, token: 'dead-token', createdAt: new Date(0).toISOString() });
  fs.writeFileSync(path.join(dir, '.room-writer.lock'), payload);
  const worker = fileURLToPath(new URL('./helpers/lease-worker.mjs', import.meta.url));
  function start(role: string) {
    const child = fork(worker, [dir, role], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const messages: Record<string, unknown>[] = []; let stderr = '';
    child.on('message', (m: Record<string, unknown>) => messages.push(m)); child.stderr!.on('data', data => { stderr += data; });
    children.push(child);
    return { child, messages, async wait(stage: string) { await until(() => messages.some(m => m.stage === stage), 12000, role + ' ' + stage + ' ' + stderr); return messages.find(m => m.stage === stage)!; } };
  }
  function release(role: string, stage: string) { fs.writeFileSync(path.join(dir, role + '-' + stage + '.gate'), 'go'); }
  try {
    // B pauses just before attempting its own `.reclaim` create — A gets the lease first.
    const b = start('B'); await b.wait('stale-checked');
    // A races in, takes the single `.reclaim` lease, and pauses before deleting the dead lock.
    const a = start('A'); await a.wait('lock-checked');
    // B resumes: its lease-create hits EEXIST — a live reclaimer holds it, so B is refused.
    release('B', 'stale-checked'); const br = await b.wait('acquired');
    assert.equal(br.writer, false, `second reclaim must be refused, got reason=${br.reason}`);
    assert.match(String(br.reason), /PID.*正在恢复/);
    release('A', 'lock-checked'); const ar = await a.wait('acquired');
    assert.equal(ar.writer, true); assert.equal(ar.owns, true);
    assert.ok(!fs.existsSync(path.join(dir, '.room-writer.lock.reclaim')), 'the winner removed its own lease');
    a.child.send('append'); await a.wait('append-checked');
    release('A', 'append-checked'); const aw = await a.wait('appended');
    assert.equal(aw.error, null);
    const appended = fs.readFileSync(path.join(dir, 'room.jsonl'), 'utf8').trim().split('\n').map((l: string) => JSON.parse(l)).filter((e: { event: string }) => e.event === 'controller_intro_reset');
    assert.equal(appended.length, 1, 'exactly one writer appended to the ledger');
    const seqs = fs.readFileSync(path.join(dir, 'room.jsonl'), 'utf8').trim().split('\n').map((l: string) => JSON.parse(l).seq);
    assert.equal(new Set(seqs).size, seqs.length, 'no duplicate seq in the ledger');
  } finally {
    for (const role of ['A', 'B']) for (const stage of ['stale-checked', 'lock-checked', 'append-checked']) release(role, stage);
    for (const child of children) if (child.connected) child.send('close');
    await Promise.all(children.map(child => child.exitCode !== null ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve))));
    tmp.cleanup();
  }
});

test('0.14.3 r3 W: 死租约只给手动恢复提示、不自动回收；手动删除后可重入', () => {
  const tmp = tempHome();
  const lock = (dir: string) => path.join(dir, '.room-writer.lock');
  try {
    const dir = path.join(tmp.home, 'dead-lease'); fs.mkdirSync(dir);
    const dead = deadPid();
    const stale = JSON.stringify({ pid: dead, token: 'stale-token', createdAt: new Date(0).toISOString() });
    fs.writeFileSync(lock(dir), stale);
    fs.writeFileSync(lock(dir) + '.reclaim', stale);
    const refused = acquireWriter(dir, 1);
    assert.equal(refused.writer, null);
    assert.match(refused.reason!, new RegExp(`PID ${dead} 已退出`));
    assert.match(refused.reason!, /删除 .*\.room-writer\.lock\.reclaim/);
    assert.ok(fs.existsSync(lock(dir) + '.reclaim'), '残留租约不被自动删除');
    fs.unlinkSync(lock(dir) + '.reclaim');
    const acquired = acquireWriter(dir, 1);
    try {
      assert.ok(acquired.writer, acquired.reason ?? 'expected writer after manual lease removal');
      assert.ok(!fs.existsSync(lock(dir) + '.reclaim'), 'the winner removed its own lease');
    } finally { acquired.close(); }
  } finally { tmp.cleanup(); }
});

async function summary(f: Awaited<ReturnType<typeof controllerFixture>>, role: 'review' | 'implementation', lastReply: string) {
  return checkControllerResult({ workdir: f.copy, mainDir: f.project, role, startedAt: new Date(Date.now() - 10000).toISOString(), turnStatus: 'idle', mainDigest: null, lastReply });
}
test('0.14.3 r1 RV06 (P09): 超长末段从段落开头截取并标省略，不从中间截', async () => {
  const f = await controllerFixture();
  try {
    const text = '段落开头：' + '甲'.repeat(240) + '，最终已完成核验。';
    const result = await summary(f, 'implementation', text);
    assert.ok(result.report.startsWith('段落开头：'), `summary must lead with the paragraph start, got: ${result.report.slice(0, 30)}`);
    assert.ok(result.report.endsWith('…'), 'truncated paragraph is marked with an ellipsis');
    assert.equal(Array.from(result.report).length, 200);
  } finally { f.cleanup(); }
});

test('0.14.3 r1 RV06 (P10): 全空白输入返回空摘要', async () => {
  const f = await controllerFixture();
  try { const r = await summary(f, 'implementation', ' \r\n\r\n\t\r\n \r\n'); assert.equal(r.report, ''); }
  finally { f.cleanup(); }
});
