import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { tempHome, until } from './helpers/fake.ts';
import { canonicalDirectory } from '../server/controller.ts';
import { checkControllerResult } from '../server/controller-result.ts';
import { realpathOrVanished } from '../server/realpath.ts';
import { acquireWriter } from '../server/writer-lock.ts';

/** A hang must fail the test, never the runner. */
function within<T>(promise: Promise<T>, ms = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('stuck: did not settle')), ms); timer.unref();
    promise.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

test('0.14.3 R01 done：宿主快照等待期间新一轮已送出，完成被拒（新会话改派）', async () => {
  const f = await controllerFixture();
  let release: (() => void) | undefined;
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    await f.service.dispatch(room, { title: 'race', tier: '照做', workdir: f.copy, brief: f.brief });
    const { line } = await f.sent(room);
    await until(() => line.rounds[0].sent && f.fake.agents.get(line.rounds[0].agentId!)!.status === 'idle', 5000, 'r1 idle');
    // Hold the host listing: the snapshot is taken before a concurrent rework can land.
    const real = f.fake.listAgents.bind(f.fake);
    let entered = false, first = true;
    f.fake.listAgents = async () => {
      const snapshot = await real();
      if (first) { first = false; entered = true; await new Promise<void>(r => { release = r; }); }
      return snapshot;
    };
    const finishing = within(f.service.done(room, line.id, { archive: false }));
    await until(() => entered, 5000, 'done inside listAgents');
    f.fake.responder = () => ({ gate: new Promise<void>(() => {}) });
    await f.service.rework(room, line.id, f.brief, true);
    await until(() => line.rounds.length === 2 && line.rounds[1].sent, 5000, 'second round sent');
    const current = line.rounds[1];
    release!();
    await assert.rejects(finishing, /还在运行|刚有变化/);
    assert.equal(line.done, false);
    assert.equal(line.finish, null);
    assert.equal(room.events.filter(e => e.event === 'line_finish_requested').length, 0);
    assert.equal(f.fake.agents.get(current.agentId!)!.status, 'running');
  } finally { release?.(); f.cleanup(); }
});

test('0.14.3 R01 done：沿原会话返工的轮次落在快照等待期间，完成被拒（指纹复核）', async () => {
  const f = await controllerFixture();
  let release: (() => void) | undefined;
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    await f.service.dispatch(room, { title: 'race', tier: '照做', workdir: f.copy, brief: f.brief });
    const { line, agentId } = await f.sent(room);
    await until(() => line.rounds[0].sent && f.fake.agents.get(agentId)!.status === 'idle', 5000, 'r1 idle');
    const real = f.fake.listAgents.bind(f.fake);
    let entered = false, first = true;
    f.fake.listAgents = async () => {
      const snapshot = await real();
      if (first) { first = false; entered = true; await new Promise<void>(r => { release = r; }); }
      return snapshot;
    };
    const finishing = within(f.service.done(room, line.id, { archive: false }));
    await until(() => entered, 5000, 'done inside listAgents');
    // Same-session rework: the new round reuses the agent the stale snapshot lists as idle, so only
    // the lifecycle fingerprint inside the planner section can catch it.
    await f.service.rework(room, line.id, f.brief, false);
    await until(() => line.rounds.length === 2 && line.rounds[1].sent, 5000, 'second round sent');
    release!();
    await assert.rejects(finishing, /刚有变化/);
    assert.equal(line.done, false);
    assert.equal(room.events.filter(e => e.event === 'line_finish_requested').length, 0);
    // Recovery: stop the new round, then done succeeds on a fresh snapshot.
    await f.service.stop(room, line.id);
    assert.equal((await f.service.done(room, line.id, { archive: false })).ok, true);
    assert.equal(line.done, true);
  } finally { release?.(); f.cleanup(); }
});

test('0.14.3 R01 done：快照里没有、又无结束或归档记录的会话按可能在运行处理', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    await f.service.dispatch(room, { title: 'gone', tier: '照做', workdir: f.copy, brief: f.brief });
    const { line, agentId } = await f.sent(room);
    await until(() => line.rounds[0].sent && f.fake.agents.get(agentId)!.status === 'idle', 5000, 'idle');
    f.fake.agents.delete(agentId);
    await assert.rejects(f.service.done(room, line.id, { archive: false }), /还在运行/);
    assert.equal(line.done, false);
  } finally { f.cleanup(); }
});

test('0.14.3 R01 done：无并发时照常完成；派出进行中仍拒（C02 照旧）', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    // Dispatching rounds are still refused (0.13.2 C02).
    let release!: () => void;
    f.fake.createGate = new Promise<void>(r => { release = r; });
    const entered = f.fake.createEntered;
    await f.service.dispatch(room, { title: 'held', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0];
    await until(() => f.fake.createEntered > entered, 5000, 'dispatch inside createAgent');
    await assert.rejects(f.service.done(room, line.id, { archive: false }), /派出还在进行/);
    assert.equal(line.done, false);
    release();
    await until(() => line.rounds[0].sent, 5000, 'sent after release');
    // Undisturbed, done completes the line.
    await until(() => f.fake.agents.get(line.rounds[0].agentId!)!.status === 'idle', 5000, 'idle');
    const result = await f.service.done(room, line.id, { archive: false });
    assert.equal(result.ok, true);
    assert.equal(line.done, true);
  } finally { f.cleanup(); }
});

test('0.14.3 R02 realpathOrVanished：ENOENT/ENOTDIR 按解析路径，其他错误抛出', () => {
  const tmp = tempHome();
  try {
    const gone = path.join(tmp.home, 'gone');
    assert.equal(realpathOrVanished(gone), path.resolve(gone));
    assert.equal(canonicalDirectory(gone), path.resolve(gone).replace(/[\\/]+$/, '').toLowerCase());
    const file = path.join(tmp.home, 'f.txt');
    fs.writeFileSync(file, 'x');
    assert.equal(realpathOrVanished(path.join(file, 'sub')), path.resolve(path.join(file, 'sub')));
    const native = fs.realpathSync.native;
    (fs.realpathSync as any).native = () => { const e: NodeJS.ErrnoException = new Error('injected EACCES'); e.code = 'EACCES'; throw e; };
    try { assert.throws(() => realpathOrVanished(tmp.project), /injected EACCES/); assert.throws(() => canonicalDirectory(tmp.project), /injected EACCES/); }
    finally { (fs.realpathSync as any).native = native; }
  } finally { tmp.cleanup(); }
});

test('0.14.3 R02 主工作区别名目录 realpath 失败：派活被拒而不是按字面值放行（AUDIT-02）', async () => {
  const f = await controllerFixture();
  const native = fs.realpathSync.native;
  try {
    const alias = path.join(f.home, 'main-alias');
    fs.symlinkSync(f.project, alias, 'junction');
    const room = await f.service.create({ ...f.spec, projectDir: alias });
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    const child = path.join(f.project, 'child');
    fs.mkdirSync(child);
    (fs.realpathSync as any).native = (p: fs.PathLike, ...rest: unknown[]) => {
      if (path.resolve(String(p)).toLowerCase() === path.resolve(alias).toLowerCase()) { const e: NodeJS.ErrnoException = new Error('injected EACCES'); e.code = 'EACCES'; throw e; }
      return (native as Function).call(fs.realpathSync, p, ...rest);
    };
    await assert.rejects(f.service.dispatch(room, { title: 'alias', tier: '照做', brief: f.brief, workdir: child }), /injected EACCES/);
    assert.ok(room.events.some(e => e.event === 'dispatch_rejected'));
    assert.equal(room.state.controller!.lines.length, 0);
  } finally { (fs.realpathSync as any).native = native; f.cleanup(); }
});

test('0.14.3 R02 项目清理：已删除的认领根目录照旧容忍，其他 realpath 错误不再静默', async () => {
  const f = await controllerFixture();
  const native = fs.realpathSync.native;
  try {
    const root = path.join(f.home, 'ghost-project');
    fs.mkdirSync(root); fs.rmSync(root, { recursive: true, force: true });
    // A workspace the host still lists under the deleted root defers the claim (nothing removed).
    f.fake.workspaces.set('w-ghost', { cwd: path.join(root, 'sub'), title: 'ghost', archived: false });
    f.fake.projects.set('p-ghost', root);
    const appended: Record<string, unknown>[] = [];
    const room = { id: 'room-stub', recordDir: f.home, state: { projectDir: f.project, closed: false, controller: { lines: [{ id: 'L1', rounds: [{ n: 1, createdProjectRoot: root, createdProjectId: 'p-ghost', projectRemoved: false }] }] } }, append(e: Record<string, unknown>) { appended.push(e); } } as never;
    await f.service.projectCleanup.sweep(room);
    assert.ok(!appended.some(e => e.event === 'project_removed'));
    assert.ok(f.fake.projects.has('p-ghost'));
    // ENOENT on the claim root is tolerated; other realpath failures now defer into backoff (r1 RV05).
    f.fake.workspaces.delete('w-ghost');
    (fs.realpathSync as any).native = (p: fs.PathLike, ...rest: unknown[]) => {
      if (path.resolve(String(p)) === path.resolve(root)) { const e: NodeJS.ErrnoException = new Error('injected EACCES'); e.code = 'EACCES'; throw e; }
      return (native as Function).call(fs.realpathSync, p, ...rest);
    };
    assert.equal(f.service.projectCleanup.claims(room).length, 1, 'an unverifiable root is still a claim');
    await f.service.projectCleanup.sweep(room);
    assert.ok(!appended.some(e => e.event === 'project_removed'), 'nothing removed while unverifiable');
    assert.ok(f.fake.projects.has('p-ghost'));
    const retry = f.service.projectCleanup.retryState(room, root, 'p-ghost');
    assert.ok(retry && retry.next > Date.now(), 'the failure entered the existing backoff');
  } finally { (fs.realpathSync as any).native = native; f.cleanup(); }
});

test('0.14.3 R02 会话归档：已删除的工作区目录照常比较，其他 realpath 错误不静默', async () => {
  const f = await controllerFixture();
  const native = fs.realpathSync.native;
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const { line, round, agentId } = await f.sent(room);
    await until(() => round.sent && f.fake.agents.get(agentId)!.status === 'idle', 5000, 'idle');
    await f.fake.archive(agentId);
    // A stray session with no registered workspace reaches the cwd-containment probe (inside()).
    f.fake.agents.set('stray', { id: 'stray', provider: 'claude', mode: null, thinking: null, model: null, title: 'stray', cwd: f.project, env: {}, status: 'idle', archivedAt: null, timeline: [], pending: [], lastUsage: null, turnError: null, sends: [], systemPrompt: null });
    const wsId = round.workspaceId!;
    fs.rmSync(f.copy, { recursive: true, force: true });
    f.service.sessionArchiver.intend(room, 'implementation', line, round, wsId, null, 'workspace');
    await f.service.sessionArchiver.run(room);
    const intent=room.state.controller!.archives!.find(a => a.id === `workspace:${wsId}`)!;
    assert.equal(intent.status,'success');assert.equal(intent.reason,'宿主接受归档');
    assert.equal(f.fake.workspaces.get(wsId)!.archived,true);
  } finally { (fs.realpathSync as any).native = native; f.cleanup(); }
});

test('0.14.3 R02 会话归档：工作区目录 realpath 非 ENOENT 错误时归档失败而非静默放行', async () => {
  const f = await controllerFixture();
  const native = fs.realpathSync.native;
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const { line, round, agentId } = await f.sent(room);
    await until(() => round.sent && f.fake.agents.get(agentId)!.status === 'idle', 5000, 'idle');
    await f.fake.archive(agentId);
    f.fake.agents.set('stray', { id: 'stray', provider: 'claude', mode: null, thinking: null, model: null, title: 'stray', cwd: f.project, env: {}, status: 'idle', archivedAt: null, timeline: [], pending: [], lastUsage: null, turnError: null, sends: [], systemPrompt: null });
    const wsId = round.workspaceId!;
    f.service.sessionArchiver.intend(room, 'implementation', line, round, wsId, null, 'workspace');
    (fs.realpathSync as any).native = (p: fs.PathLike, ...rest: unknown[]) => {
      if (path.resolve(String(p)) === path.resolve(f.copy)) { const e: NodeJS.ErrnoException = new Error('injected EACCES'); e.code = 'EACCES'; throw e; }
      return (native as Function).call(fs.realpathSync, p, ...rest);
    };
    // r1 (RV03): the precheck failure settles as this intent's deferred result, not a thrown error.
    await f.service.sessionArchiver.run(room);
    const intent = room.state.controller!.archives!.find(a => a.id === `workspace:${wsId}`)!;
    assert.equal(intent.status, 'deferred');
    assert.match(intent.reason ?? '', /injected EACCES/);
  } finally { (fs.realpathSync as any).native = native; f.cleanup(); }
});

test('0.14.3 r3 W 写锁：已死持有者可回收；残留租约只给手动恢复提示，不自动回收', () => {
  const tmp = tempHome();
  const lock = (dir: string) => path.join(dir, '.room-writer.lock');
  const lease = (dir: string) => lock(dir) + '.reclaim';
  const payload = (pid: number) => JSON.stringify({ pid, token: 'foreign-token', createdAt: new Date().toISOString() });
  const dead = (() => { for (let pid = 20_000_000; ; pid++) { try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return pid; } } })();
  const dir = (name: string) => { const d = path.join(tmp.home, name); fs.mkdirSync(d); return d; };
  try {
    // A live lock holder still wins, whatever the lease says.
    const live = dir('live');
    fs.writeFileSync(lock(live), payload(process.pid));
    assert.match(acquireWriter(live, 1).reason ?? '', /持有房间写锁/);
    // Dead holder, no lease: plain reclaim, the new claim carries {pid,token,createdAt}.
    const plain = dir('plain');
    fs.writeFileSync(lock(plain), payload(dead));
    const acquired = acquireWriter(plain, 1);
    assert.ok(acquired.writer, acquired.reason ?? 'expected writer');
    const holder = JSON.parse(fs.readFileSync(lock(plain), 'utf8'));
    assert.equal(holder.pid, process.pid);
    assert.equal(typeof holder.token, 'string');
    assert.ok(holder.createdAt);
    acquired.close();
    assert.ok(!fs.existsSync(lock(plain)));
    // r3: a dead reclaimer's lease is NEVER auto-reclaimed — it yields the manual-recovery hint
    // (dead pid + full lease path) and stays put until the user deletes it.
    const deadLease = dir('dead-lease');
    fs.writeFileSync(lock(deadLease), payload(dead));
    fs.writeFileSync(lease(deadLease), JSON.stringify({ pid: dead, token: 'stale', createdAt: new Date(0).toISOString() }));
    const reclaimed = acquireWriter(deadLease, 1);
    assert.equal(reclaimed.writer, null);
    assert.match(reclaimed.reason ?? '', new RegExp(`PID ${dead} 已退出`));
    assert.ok(reclaimed.reason!.includes(lease(deadLease)), 'hint names the lease path');
    assert.ok(fs.existsSync(lease(deadLease)), '残留租约不被自动回收');
    fs.unlinkSync(lease(deadLease));
    const after = acquireWriter(deadLease, 1);
    try { assert.ok(after.writer, after.reason ?? 'expected writer after manual deletion'); }
    finally { after.close(); }
    // r3: an unparseable lease (any age) is likewise never auto-reclaimed — unidentifiable holder.
    const oldStub = dir('old-stub');
    fs.writeFileSync(lock(oldStub), payload(dead));
    fs.writeFileSync(lease(oldStub), 'not json');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lease(oldStub), past, past);
    const stub = acquireWriter(oldStub, 1);
    assert.equal(stub.writer, null);
    assert.match(stub.reason ?? '', /无法识别持有者/);
    assert.ok(stub.reason!.includes(lease(oldStub)));
    assert.ok(fs.existsSync(lease(oldStub)), '无法解析的租约同样保留');
    // Dead holder + fresh empty lease: holder unidentifiable → manual-recovery hint.
    const freshStub = dir('fresh-stub');
    fs.writeFileSync(lock(freshStub), payload(dead));
    fs.writeFileSync(lease(freshStub), '');
    const refused = acquireWriter(freshStub, 1);
    assert.equal(refused.writer, null);
    assert.match(refused.reason ?? '', /无法识别持有者/);
    // Dead holder + lease held by a live process: refused as recovery in flight; lease kept.
    const liveLease = dir('live-lease');
    fs.writeFileSync(lock(liveLease), payload(dead));
    fs.writeFileSync(lease(liveLease), JSON.stringify({ pid: process.pid, token: 'other', createdAt: new Date(0).toISOString() }));
    const blocked = acquireWriter(liveLease, 1);
    assert.equal(blocked.writer, null);
    assert.match(blocked.reason ?? '', new RegExp(`PID ${process.pid} 正在恢复`));
    assert.ok(fs.existsSync(lease(liveLease)), '活租约不因超时删除');
  } finally { tmp.cleanup(); }
});

test('0.14.3 E03 终验摘要以结论开头：无「回报」节时写结论再引报告首段', async () => {
  const f = await controllerFixture();
  try {
    fs.writeFileSync(path.join(f.copy, 'REVIEW.md'), '验收对象：L1 @ ' + 'a'.repeat(40) + '，git status 干净\n\n## 验收内容\n已完成核验。\n\n结论: 通过\n');
    const opening = '我理解了。这是隔离审查任务。接下来先读取任务单，再检查文件。'.repeat(12);
    const lastReply = opening + '\n\n' + '验收已经结束，结论通过。';
    const facts = await checkControllerResult({ workdir: f.copy, mainDir: f.project, role: 'review', startedAt: new Date(Date.now() - 10_000).toISOString(), turnStatus: 'idle', mainDigest: null, lastReply });
    assert.equal(facts.verdict, '通过');
    assert.ok(facts.report.startsWith('终验报告已生成，结论：通过'), facts.report);
    assert.ok(facts.report.includes('已完成核验'), facts.report);
    assert.ok(!facts.report.includes('我理解了'), facts.report);
    assert.ok(Array.from(facts.report).length <= 200);
  } finally { f.cleanup(); }
});

test('0.14.3 E03 实施轮有「回报」节仍用它；末行格式照旧', async () => {
  const f = await controllerFixture();
  try {
    fs.writeFileSync(path.join(f.copy, 'DELIVERY.md'), '实施说明若干。\n\n## 回报\n修好并验证。\n\n自检退出码: 0\n');
    const facts = await checkControllerResult({ workdir: f.copy, mainDir: f.project, role: 'implementation', startedAt: new Date(Date.now() - 10_000).toISOString(), turnStatus: 'idle', mainDigest: null, lastReply: '开场白若干。\n\n最后：全部完成。' });
    assert.equal(facts.report, '修好并验证。');
    assert.equal(facts.checks.find(c => c.name === '末行格式')!.status, 'passed');
  } finally { f.cleanup(); }
});

test('0.14.3 E03 没有结果文件：摘要取回复末尾完整段落而非开头', async () => {
  const f = await controllerFixture();
  try {
    const opening = '我理解了。这是隔离审查任务。接下来先读取任务单，再检查文件。'.repeat(12);
    const facts = await checkControllerResult({ workdir: f.copy, mainDir: f.project, role: 'implementation', startedAt: new Date().toISOString(), turnStatus: 'idle', mainDigest: null, lastReply: opening + '\n\n' + '中途说明。\n\n' + '改完了，自检通过。' });
    assert.equal(facts.report, '中途说明。\n\n改完了，自检通过。');
    assert.ok(!facts.report.includes('我理解了'));
    const lastOnly = await checkControllerResult({ workdir: f.copy, mainDir: f.project, role: 'implementation', startedAt: new Date().toISOString(), turnStatus: 'idle', mainDigest: null, lastReply: opening + '\n\n' + '长'.repeat(300) });
    // r1 (RV06): an overlong last paragraph is cut from its start and marked, never mid-sentence.
    assert.equal(Array.from(lastOnly.report).length, 200);
    assert.ok(lastOnly.report.startsWith('长'));
    assert.ok(lastOnly.report.endsWith('…'));
  } finally { f.cleanup(); }
});
