// 0.7.1-r2 (R147–R149 / T201–T212): the r1 review found three gaps in the durable close.
//
// R147/F1: a 0.7.0 record with relay_closed + lock_released already written still owns the
// project while its executor is unconfirmed — record-level project claims block every other
// room before the lock file is even consulted (dispatchAtRisk / roomClaimsProject /
// projectAtRisk in ensureLock).
//
// R148/F2: the conclusion dedup is scoped to the current close cycle (artifact version =
// reopens + 1), so finish → reopen → finish regenerates and exports the current conclusion
// while a same-cycle retry stays idempotent.
//
// R149/F3: the recovery tag is provenance, not authorization — tagged events after
// room_closed must answer a specific anomaly in the folded state (recoveryDebt).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome, until } from './helpers/fake.ts';
import { act, drive, events, eventsOf, open, service, sleep, spec, taskResponder } from './helpers/task.ts';
import { openStops } from '../shared/core/context.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { finalizeEvent } from '../shared/core/record.ts';
import { handoffLock, projectKey, readLock } from '../server/store.ts';
import { service as oldService, spec as oldSpec, open as oldOpen, act as oldAct, drive as oldDrive, taskResponder as oldTaskResponder, FakeDaemon as OldFakeDaemon, SendError } from './helpers/legacy-0.7.0.ts';
import type { RoomService } from '../server/engine.ts';
import type { Room } from '../server/store.ts';

const svc = (daemon: FakeDaemon) => {
  const s = service(daemon);
  s.catalog.defaults.worker.waitSliceMs = 30;
  return s;
};
const ticks = async (s: RoomService, n = 30) => { for (let i = 0; i < n; i++) { await s.tick(); await sleep(15); } };
const relayOf = (room: Room) => room.state.relays.at(-1)!;
const execD = (room: Room) => relayOf(room).dispatches.map(seq => room.state.dispatches[seq]).find(d => d?.relayStep === 'execute');
const executorAgent = (room: Room) => room.state.executors.find(x => x.participant_id === relayOf(room).executorId)?.agentId ?? null;
const recoveries = (room: Room) => events(room).filter(e => e.recovery === '0.7.1-r1');

/** The 0.7.0-style durable tail: relay closed with its dispatch left open (the old close wrote all of this itself). */
function room_appendOrphanTail(room: Room, relayId: string, key: string): void {
  room.append({ event: 'relay_node', relay_id: relayId, node: 'closed', text: `派活 ${relayId.slice(1)} 已结束`, outcome: 'ended', reason: '0.7.0 提前关闭', verdict: null, request_id: null });
  room.append({ event: 'lock_released', project_key: key, relay_id: relayId, request_id: null });
  room.append({ event: 'relay_closed', relay_id: relayId, outcome: 'ended', note: '', verdict: null, reason: '0.7.0 提前关闭', request_id: null });
}

// ------------------------------------------------------------------ R147 / T201–T204

test('T201 a real 0.7.0 unsafe record keeps the project for every room until its turn is confirmed', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('派活 1 · 执行】') ? { reply: '<<<交付说明>>>\nroom-test pending work\n<<<交付说明结束>>>', delayMs: 120_000 } : null });
  // Real 0.7.0 engine: the task send lands then reports outcome_unknown — the old close writes
  // relay_closed(failed) and lock_released while the executor session stays running.
  const old = oldService(daemon as never);
  let fresh: ReturnType<typeof svc> | undefined;
  const originalSend = daemon.send.bind(daemon);
  daemon.send = async (id, text, messageId) => {
    await originalSend(id, text, messageId);
    if (text.includes('派活 1 · 执行】') && text.includes('room-test-071-r2-legacy')) throw new SendError('agent_request_outcome_unknown', 'outcome_unknown');
  };
  try {
    const a = old.createRoom(oldSpec(env.project, { shortName: 'room-test-071-r2-legacy' }));
    const b = old.createRoom(oldSpec(env.project, { shortName: 'room-test-071-r2-compete' }));
    await oldOpen(old, a); await oldOpen(old, b);
    oldAct(old, a, 'task_start', { text: 'room-test-071-r2-legacy', executor: { provider: 'codex', mode: 'auto' } });
    await oldDrive(old, a, () => Boolean(a.state.relays[0].closed));
    const oldAgent = a.state.executors[0].agentId!;
    assert.equal(daemon.agents.get(oldAgent)?.status, 'running', 'baseline 0.7.0 really created this unsafe state');
    await old.stop();

    daemon.cancel = async () => { throw new Error('room-test cancellation unavailable'); };
    fresh = svc(daemon);
    fresh.start();
    const loadedA = fresh.store.get(a.id)!;
    const loadedB = fresh.store.get(b.id)!;
    await until(() => openStops(loadedA.state).some(x => x.reason === 'stop_unconfirmed' && x.detail.blocking === true), 10000, 'A 的恢复停点阻塞');

    act(fresh, loadedB, 'task_start', { text: 'room-test-071-r2-new-task', executor: { provider: 'codex', mode: 'auto' } });
    for (let n = 0; n < 20; n++) { await fresh.tick(); await sleep(10); }
    const newAgent = loadedB.state.executors[0]?.agentId;
    const running = [oldAgent, newAgent].filter(id => id && daemon.agents.get(id)?.status === 'running').length;
    assert.equal(relayOf(loadedB).lock.state, 'waiting', 'B 等的是项目而不是发出去执行');
    assert.equal(execD(loadedB), undefined, 'B 没有执行包落地');
    assert.equal(running, 1, '没有第二个执行方在同一项目上运行');
    assert.equal(eventsOf(loadedB, 'lock_waiting').at(-1)?.holder_room_id, a.id, '等待原因指向有遗留的房间');
  } finally {
    for (const x of daemon.agents.values()) x.status = 'closed';
    await old.stop(); await fresh?.stop(); await sleep(320); env.cleanup();
  }
});

test('T202 protection exists before the first failed stop and across a mid-recovery restart', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('派活 1 · 执行】') ? { reply: '<<<交付说明>>>\nroom-test pending\n<<<交付说明结束>>>', delayMs: 120_000 } : null });
  const old = oldService(daemon as never);
  let fresh: ReturnType<typeof svc> | undefined;
  const originalSend = daemon.send.bind(daemon);
  daemon.send = async (id, text, messageId) => {
    await originalSend(id, text, messageId);
    if (text.includes('派活 1 · 执行】') && text.includes('room-test-071-r2-early')) throw new SendError('agent_request_outcome_unknown', 'outcome_unknown');
  };
  try {
    const a = old.createRoom(oldSpec(env.project, { shortName: 'room-test-071-r2-early' }));
    const b = old.createRoom(oldSpec(env.project, { shortName: 'room-test-071-r2-earlyB' }));
    await oldOpen(old, a); await oldOpen(old, b);
    oldAct(old, a, 'task_start', { text: 'room-test-071-r2-early', executor: { provider: 'codex', mode: 'auto' } });
    await oldDrive(old, a, () => Boolean(a.state.relays[0].closed));
    await old.stop();
    assert.equal(readLock(projectKey(env.project)), null, '锁文件不存在：账面已放');

    // B dispatches immediately at load — before the recovery's first stop attempt fails.
    daemon.cancel = async () => { throw new Error('room-test cancel unavailable'); };
    fresh = svc(daemon);
    fresh.start();
    const loadedB = fresh.store.get(b.id)!;
    act(fresh, loadedB, 'task_start', { text: 'room-test-071-r2-early-new', executor: { provider: 'codex', mode: 'auto' } });
    for (let n = 0; n < 12; n++) { await fresh.tick(); await sleep(10); }
    assert.equal(relayOf(loadedB).lock.state, 'waiting', '加载即派活也被挡');
    assert.equal(execD(loadedB), undefined, '未发出执行正文');

    // Exit mid-recovery and load again — protection survives the restart window.
    await fresh.stop();
    fresh = svc(daemon);
    fresh.start();
    const loadedB2 = fresh.store.get(b.id)!;
    await until(() => eventsOf(loadedB2, 'lock_waiting').length >= 1, 8000, '重启后仍等锁');
    for (let n = 0; n < 10; n++) { await fresh.tick(); await sleep(10); }
    assert.equal(execD(loadedB2), undefined, '重启窗口也不发出执行正文');

    // A stale lock file left on disk is not authority either: the record says A released it, so
    // the orphan cleanup removes it — while A's unconfirmed turn still holds the project for B.
    await fresh.stop();
    handoffLock(projectKey(env.project), { id: a.id, shortName: a.state.shortName, projectDir: env.project });
    assert.equal(readLock(projectKey(env.project))?.room_id, a.id, '残留锁文件已就位');
    fresh = svc(daemon);
    fresh.start();
    await until(() => readLock(projectKey(env.project)) === null, 8000, '孤儿锁文件按记录清理');
    const loadedB3 = fresh.store.get(b.id)!;
    for (let n = 0; n < 10; n++) { await fresh.tick(); await sleep(10); }
    assert.equal(execD(loadedB3), undefined, '清掉残留文件也不放行：风险在记录里');
    assert.equal(eventsOf(loadedB3, 'lock_released').length, 0, 'B 不碰锁');
  } finally {
    for (const x of daemon.agents.values()) x.status = 'closed';
    await old.stop(); await fresh?.stop(); await sleep(320); env.cleanup();
  }
});

test('T203 several at-risk records on one project: confirming one does not free it, all confirmed frees the waiter', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r2 t203\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  const s = svc(daemon);
  let fresh: ReturnType<typeof svc> | undefined;
  try {
    // Record A (5bcde23-style): room_closed over an unconfirmed stop — open dispatch, open relay,
    // lock file held, the executor turn still running.
    const a = s.createRoom(spec(env.project, { shortName: 'room-test-071-r2-t203a' }));
    await open(s, a);
    act(s, a, 'task_start', { text: 'room-test-071-r2 t203 a', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, a, () => execD(a)?.phase === 'accepted');
    const realCancel = daemon.cancel.bind(daemon);
    let aBlocked = true;
    daemon.cancel = async id => {
      daemon.log.push(`cancel ${id}`);
      if (aBlocked && id === executorAgent(a)!) throw new Error('room-test cancel unavailable');
      await realCancel(id);
    };
    act(s, a, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await drive(s, a, () => openStops(a.state).some(x => x.reason === 'stop_unconfirmed'), 10000);
    a.append({ event: 'finish_requested', note: 'room-test r2 leftover', final_summary: false });
    a.append({ event: 'room_closed', outcome: 'finished' });

    // Record B (same project): a room that closed while its task relay still waited for A's lock —
    // the relay is open, never held the lock, and never sent a turn. Its leftover folds on load,
    // but until it does it is a second unconfirmed record on the same project.
    const b = s.createRoom(spec(env.project, { shortName: 'room-test-071-r2-t203b' }));
    await open(s, b);
    act(s, b, 'task_start', { text: 'room-test-071-r2 t203 b', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, b, () => eventsOf(b, 'lock_waiting').length >= 1);
    b.append({ event: 'room_closed', outcome: 'finished' });
    await s.stop();

    fresh = svc(daemon);
    fresh.start();
    const aL = fresh.store.get(a.id)!;
    const bL = fresh.store.get(b.id)!;
    const c = fresh.createRoom(spec(env.project, { shortName: 'room-test-071-r2-t203c' }));
    await open(fresh, c);
    act(fresh, c, 'task_start', { text: 'room-test-071-r2 t203 waiter', executor: { provider: 'codex', mode: 'auto' } });
    await ticks(fresh, 10);
    assert.equal(execD(c), undefined, '两条遗留未确认：等锁方不能执行');

    // B's leftover folds first (queued, never sent — no stop needed): C still waits on A's turn.
    await until(() => Boolean(relayOf(bL).closed), 10000, 'B 的等锁派活由恢复补齐关闭');
    assert.equal(eventsOf(bL, 'lock_released').length, 0, 'B 从未持锁：恢复不写放锁');
    assert.equal(readLock(projectKey(env.project))?.room_id, a.id, 'B 的收尾不动 A 的锁文件');
    await ticks(fresh, 8);
    assert.equal(execD(c), undefined, '只确认一条不放行：A 的遗留仍在');

    // Confirm A as well: the waiter's task can now run.
    aBlocked = false;
    await drive(fresh, c, () => execD(c)?.phase === 'accepted', 15000);
    assert.equal(daemon.agents.get(c.state.executors.filter(p => p.role === 'executor').at(-1)!.agentId!)!.status, 'running', '全确认后等锁方开工');
    assert.deepEqual(validateEvents(events(aL)), []);
    assert.deepEqual(validateEvents(events(bL)), []);
  } finally {
    for (const x of daemon.agents.values()) x.status = 'closed';
    await s.stop(); await fresh?.stop(); env.cleanup();
  }
});

test('T204 a waiter interrupted mid-risk frees nobody: the at-risk room keeps its record untouched', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r2 t204\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  const s = svc(daemon);
  let fresh: ReturnType<typeof svc> | undefined;
  try {
    fs.mkdirSync(path.join(env.home, 'other-project'), { recursive: true });
    const other = s.createRoom(spec(path.join(env.home, 'other-project'), { shortName: 'r2-t204-other' }));
    await open(s, other);

    const a = s.createRoom(spec(env.project, { shortName: 'room-test-071-r2-t204a' }));
    await open(s, a);
    act(s, a, 'task_start', { text: 'room-test-071-r2 t204 a', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, a, () => execD(a)?.phase === 'accepted');
    // The cancel channel is already broken when the interrupt lands, so A's turn can never be
    // confirmed — the record keeps an open dispatch, a held lock and a stop_unconfirmed stop.
    daemon.cancel = async () => { throw new Error('room-test cancel unavailable'); };
    act(s, a, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await drive(s, a, () => openStops(a.state).some(x => x.reason === 'stop_unconfirmed'), 10000);
    a.append({ event: 'finish_requested', note: 'x', final_summary: false });
    a.append({ event: 'room_closed', outcome: 'finished' });
    await s.stop();

    fresh = svc(daemon);
    fresh.start();
    const aL = fresh.store.get(a.id)!;
    const oL = fresh.store.get(other.id)!;

    // A different project is unaffected.
    act(fresh, oL, 'task_start', { text: 'room-test-071-r2 t204 other', executor: { provider: 'codex', mode: 'auto' } });
    await drive(fresh, oL, () => execD(oL)?.phase === 'accepted', 15000);

    // The same-project waiter gets interrupted — the at-risk record is untouched.
    const b = fresh.createRoom(spec(env.project, { shortName: 'room-test-071-r2-t204b' }));
    await open(fresh, b);
    act(fresh, b, 'task_start', { text: 'room-test-071-r2 t204 b', executor: { provider: 'codex', mode: 'auto' } });
    await until(() => eventsOf(b, 'lock_waiting').length >= 1, 8000, 'B 进入等锁');
    act(fresh, b, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await until(() => Boolean(relayOf(b).closed), 10000, 'B 的等待收尾');
    assert.equal(eventsOf(b, 'lock_released').length, 0, 'B 未持锁：中断不写放锁');
    assert.equal(relayOf(aL).lock.state, 'held', 'A 的记录不受影响');
    assert.ok(openStops(aL.state).length > 0, 'A 的遗留停点仍在');
  } finally {
    for (const x of daemon.agents.values()) x.status = 'closed';
    await s.stop(); await fresh?.stop(); env.cleanup();
  }
});

// ------------------------------------------------------------------ R148 / T205–T207

test('T205 finish, reopen, new discussion, finish again — every cycle writes its own conclusion', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'finish', { note: 'room-test-r2-FIRST-FINAL' });
    await drive(s, room, () => Boolean(room.state.closed));
    const first = fs.readFileSync(path.join(room.recordDir, '结论.md'), 'utf8');
    assert.ok(first.includes('room-test-r2-FIRST-FINAL'), 'control: first conclusion');

    // 0.8 (R206): the archive tail still holds `closing` after room_closed — wait it out.
    await s.closingOf(room);
    s.reopenRoom(room, 'room-test-r2 new evidence', 'r2-reopen-1');
    act(s, room, 'say', { to: ['p1'], text: 'room-test-r2-SECOND-EVIDENCE', mode: 'none' });
    await drive(s, room, () => !Object.values(room.state.dispatches).some(d => ['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase)));
    act(s, room, 'finish', { note: 'room-test-r2-SECOND-FINAL' });
    await drive(s, room, () => Boolean(room.state.closed));
    const second = fs.readFileSync(path.join(room.recordDir, '结论.md'), 'utf8');
    assert.ok(second.includes('room-test-r2-SECOND-FINAL'), 'current cycle needs a new conclusion');
    assert.notEqual(first, second, 'not the prior-cycle file');
    const exported = room.state.conclusionExport?.path;
    assert.ok(exported && fs.readFileSync(exported, 'utf8').includes('room-test-r2-SECOND-FINAL'), '项目导出也是本轮');

    // A third cycle: reopen once more and close again.
    await s.closingOf(room);
    s.reopenRoom(room, 'room-test-r2 third cycle', 'r2-reopen-2');
    act(s, room, 'say', { to: ['p1'], text: 'room-test-r2-THIRD-EVIDENCE', mode: 'none' });
    await drive(s, room, () => !Object.values(room.state.dispatches).some(d => ['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase)));
    act(s, room, 'finish', { note: 'room-test-r2-THIRD-FINAL' });
    await drive(s, room, () => Boolean(room.state.closed));
    const third = fs.readFileSync(path.join(room.recordDir, '结论.md'), 'utf8');
    assert.ok(third.includes('room-test-r2-THIRD-FINAL'), '第三轮也生成本轮结论');
    const versions = eventsOf(room, 'artifact_written').filter(e => e.kind === 'conclusion').map(e => e.version);
    assert.deepEqual(versions, [1, 2, 3], '每轮产物版本独立');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await s.stop(); env.cleanup(); }
});

test('T206 a repeated finish in one cycle stays idempotent — one artifact and one close per cycle', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'finish', { note: 'room-test-r2-c1' });
    await drive(s, room, () => Boolean(room.state.closed));
    // Worker re-drives the closed room and a second finish request is refused — one artifact.
    await ticks(s, 8);
    assert.equal(eventsOf(room, 'artifact_written').filter(e => e.kind === 'conclusion').length, 1, '同周期不重复产物');
    assert.equal(eventsOf(room, 'room_closed').length, 1, '同周期不重复关房');

    await s.closingOf(room);
    s.reopenRoom(room, 'room-test-r2 again', 'r2-reopen-dup');
    act(s, room, 'say', { to: ['p1'], text: 'room-test-r2-dup-evidence', mode: 'none' });
    await drive(s, room, () => !Object.values(room.state.dispatches).some(d => ['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase)));
    act(s, room, 'finish', { note: 'room-test-r2-c2' });
    await drive(s, room, () => Boolean(room.state.closed));
    assert.equal(eventsOf(room, 'artifact_written').filter(e => e.kind === 'conclusion').length, 2, '第二轮独立产物');
    const second = fs.readFileSync(path.join(room.recordDir, '结论.md'), 'utf8');
    assert.ok(second.includes('room-test-r2-c2'));
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await s.stop(); env.cleanup(); }
});

test('T207 a second close that dies mid-products restarts cleanly: current file, no dup artifact, export retried', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = svc(daemon);
  let fresh: ReturnType<typeof svc> | undefined;
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'finish', { note: 'room-test-r2-cyc1' });
    await drive(s, room, () => Boolean(room.state.closed));
    await s.closingOf(room);
    s.reopenRoom(room, 'room-test-r2 again', 'r2-reopen-crash');
    act(s, room, 'say', { to: ['p1'], text: 'room-test-r2-crash-evidence', mode: 'none' });
    await drive(s, room, () => !Object.values(room.state.dispatches).some(d => ['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase)));

    // A persistent fault between the conclusion artifact and room_closed — a storage-boundary
    // injection: every room_closed append throws while armed, so the durable record holds the
    // intent and the cycle-2 artifact but not the close. The export fault switch is on too, so
    // the export attempt is honestly recorded as failed — never faked.
    const origAppend = room.append.bind(room);
    let armed = true;
    let crashes = 0;
    room.append = (e: Parameters<typeof origAppend>[0]) => {
      if (armed && e.event === 'room_closed') { crashes++; throw new Error('room-test mid-close crash'); }
      return origAppend(e);
    };
    s.catalog.defaults.debug.conclusionExportFault = 'unwritable';
    try { act(s, room, 'finish', { note: 'room-test-r2-cyc2' }); } catch { /* the injected crash may surface synchronously */ }
    await until(() => eventsOf(room, 'artifact_written').filter(e => e.kind === 'conclusion').length === 2, 10000, '本轮产物事件已写');
    assert.equal(room.state.closed, null, '故障持续：关房事件不落');
    // The close driver swallows the failure and the next tick retries it — the same crash again.
    await drive(s, room, () => crashes >= 2, 8000);
    assert.equal(room.state.closed, null, '故障持续：重试后关房事件仍不落');
    await s.stop();
    armed = false;

    // Reload with the export fault still armed: the close finishes but the export retry fails
    // again — recorded, not faked. Clearing the switch and asking for the export retries it for real.
    fresh = svc(daemon);
    fresh.catalog.defaults.debug.conclusionExportFault = 'unwritable';
    fresh.start();
    const loaded = fresh.store.get(room.id)!;
    await drive(fresh, loaded, () => Boolean(loaded.state.closed), 10000);
    assert.equal(eventsOf(loaded, 'artifact_written').filter(e => e.kind === 'conclusion').length, 2, '重试不另造同版本产物');
    assert.equal(eventsOf(loaded, 'room_closed').length, 2, '两周期各一次关房');
    assert.ok(eventsOf(loaded, 'conclusion_export_failed').length >= 2, '导出失败如实记录，不假报成功');
    assert.ok(loaded.state.conclusionExport?.error, '导出状态是失败而非假成功');
    const body = fs.readFileSync(path.join(loaded.recordDir, '结论.md'), 'utf8');
    assert.ok(body.includes('room-test-r2-cyc2'), '最终文件属于本轮');

    fresh.catalog.defaults.debug.conclusionExportFault = null;
    act(fresh, loaded, 'export_conclusion');
    assert.equal(loaded.state.conclusionExport!.error, null, '导出重试成功');
    const exported = loaded.state.conclusionExport!.path;
    assert.ok(fs.readFileSync(exported, 'utf8').includes('room-test-r2-cyc2'), '导出的也是本轮');
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await s.stop(); await fresh?.stop(); env.cleanup(); }
});

// ------------------------------------------------------------------ R150 / T208

test('T208 ordinary close, abandon, legal reopen and a no-live-turn finish keep the r1 order', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r2 t208\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  const s = svc(daemon);
  try {
    // A finish over a still-running task turn: durable intent, interrupt, confirmed end, then
    // node → lock → relay → products → room_closed — the R141/R142 order, with nothing unconfirmed.
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071-r2 t208', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execD(room)?.phase === 'accepted');
    act(s, room, 'finish', { note: 'room-test-r2-normal', end_relay: true });
    await drive(s, room, () => Boolean(room.state.closed), 15000);
    const names: string[] = events(room).map(e => e.event);
    const order = ['finish_requested', 'interrupt_requested', 'turn_canceled', 'interrupt_confirmed', 'relay_node', 'lock_released', 'relay_closed', 'artifact_written', 'room_closed'];
    let at = -1;
    for (const want of order) {
      const idx = names.indexOf(want, at + 1);
      assert.ok(idx > at, `${want} 按关房顺序落盘`);
      at = idx;
    }
    assert.equal(eventsOf(room, 'stop').filter(e => e.reason === 'stop_unconfirmed').length, 0, '停止已确认：无未确认停点');
    assert.deepEqual(validateEvents(events(room)), []);

    // A legal reopen on a clean closed record still works.
    await s.closingOf(room);
    s.reopenRoom(room, 'room-test-r2 t208 reopen', 'r2-t208');
    assert.equal(room.state.closed, null, '干净记录可续接');

    // Abandon on a quiet room: durable intent → room_closed(abandoned), no conclusion owed.
    const b = s.createRoom(spec(env.project));
    await open(s, b);
    act(s, b, 'abandon', { note: 'room-test-r2-abandon' });
    await drive(s, b, () => Boolean(b.state.closed));
    assert.equal(b.state.closed!.outcome, 'abandoned');
    assert.equal(eventsOf(b, 'abandon_requested').length, 1, '放弃意图先落盘');
    assert.equal(eventsOf(b, 'artifact_written').filter(e => e.kind === 'conclusion').length, 0, '放弃不写结论产物');
    assert.deepEqual(validateEvents(events(b)), []);

    // Finish on a quiet room: no live turn, so nothing is stopped and nothing is interrupted.
    const c = s.createRoom(spec(env.project));
    await open(s, c);
    const cancels = daemon.log.filter(l => l.startsWith('cancel')).length;
    act(s, c, 'finish', { note: 'room-test-r2-quiet' });
    await drive(s, c, () => Boolean(c.state.closed));
    assert.equal(daemon.log.filter(l => l.startsWith('cancel')).length, cancels, '无活回合：关房不停止任何东西');
    assert.equal(eventsOf(c, 'interrupt_requested').length, 0, '无活回合：无中断标记');
    assert.deepEqual(validateEvents(events(c)), []);
  } finally { await s.stop(); env.cleanup(); }
});

// ------------------------------------------------------------------ R149 / T209–T212

test('T209 a tagged interrupt on a completed dispatch of a clean close is still rejected', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'finish', { note: 'room-test-r2 clean close' });
    await drive(s, room, () => Boolean(room.state.closed));
    assert.deepEqual(validateEvents(events(room)), [], 'control: clean record');
    const d = Object.values(room.state.dispatches).find(x => x.phase === 'completed')!;
    const draft = { event: 'interrupt_requested' as const, participant_id: d.participantId,
      agent_id: room.state.participants[0].agentId, messageId: d.messageId,
      reason: 'synthetic invalid recovery', error: null };
    const plain = finalizeEvent(draft, room.id, room.state.lastSeq + 1, room.state.lastTs);
    const tagged = { ...plain, recovery: '0.7.1-r1' as const };
    const withoutTag = validateEvents([...events(room), plain]);
    const withTag = validateEvents([...events(room), tagged]);
    assert.ok(withoutTag.length > 0, '无标：拒绝');
    assert.ok(withTag.length > 0, '带标也拒绝：目标已终结');
    assert.ok(withTag.some(i => i.line === events(room).length + 1), '问题定位到追加行');
  } finally { await s.stop(); env.cleanup(); }
});

test('T210 tagged recovery for wrong, missing or already-finished targets is rejected', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    // Run one task to completion so the record carries a properly closed relay, then close.
    act(s, room, 'task_start', { text: 'room-test-r2 t210 task', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => Boolean(room.state.relays[0]?.closed), 15000);
    act(s, room, 'finish', { note: 'room-test-r2 clean close 2' });
    await drive(s, room, () => Boolean(room.state.closed));
    assert.deepEqual(validateEvents(events(room)), []);
    const base = events(room);
    const seq = room.state.lastSeq + 1;
    const ts = room.state.lastTs;
    const tag = { recovery: '0.7.1-r1' as const };
    const closedRelay = room.state.relays.find(r => r.closed)!;

    // turn_canceled for a messageId that never existed.
    const bogusCancel = { ...finalizeEvent({ event: 'turn_canceled' as const, participant_id: 'p1', messageId: 'dr-nonexistent', reason: 'x', run_ms: 0, wait_ms: 0 }, room.id, seq, ts), ...tag };
    assert.ok(validateEvents([...base, bogusCancel]).length > 0, '不存在的派发不能恢复取消');

    // turn_canceled for the relay's own turn — already terminal, so a duplicate close is rejected.
    const done = Object.values(room.state.dispatches).find(d => ['completed', 'canceled', 'failed'].includes(d.phase))!;
    const dupCancel = { ...finalizeEvent({ event: 'turn_canceled' as const, participant_id: done.participantId, messageId: done.messageId, reason: 'x', run_ms: 0, wait_ms: 0 }, room.id, seq, ts), ...tag };
    assert.ok(validateEvents([...base, dupCancel]).length > 0, '已终结的派发不能重复终态');

    // interrupt_confirmed for a participant with nothing pending.
    const bogusConfirm = { ...finalizeEvent({ event: 'interrupt_confirmed' as const, participant_id: 'p1' }, room.id, seq, ts), ...tag };
    assert.ok(validateEvents([...base, bogusConfirm]).length > 0, '无待确认中断不能确认');

    // relay_node(closed) / relay_closed / lock_released for a relay that is already closed and released.
    const bogusNode = { ...finalizeEvent({ event: 'relay_node' as const, relay_id: closedRelay.id, node: 'closed' as const, text: 'x', outcome: 'ended' as const, reason: '', verdict: null }, room.id, seq, ts), ...tag };
    assert.ok(validateEvents([...base, bogusNode]).length > 0, '已关接力不能再关节点');
    const bogusRelayClose = { ...finalizeEvent({ event: 'relay_closed' as const, relay_id: closedRelay.id, outcome: 'ended' as const, note: '', verdict: null, reason: '' }, room.id, seq, ts), ...tag };
    assert.ok(validateEvents([...base, bogusRelayClose]).length > 0, '已关接力不能重复终态');
    const bogusUnlock = { ...finalizeEvent({ event: 'lock_released' as const, project_key: projectKey(env.project), relay_id: closedRelay.id }, room.id, seq, ts), ...tag };
    assert.ok(validateEvents([...base, bogusUnlock]).length > 0, '已放锁不能重复放');

    // A conclusion artifact for the cycle that already has one, and a stop with no live target.
    const dupArtifact = { ...finalizeEvent({ event: 'artifact_written' as const, kind: 'conclusion' as const, version: room.state.reopens.length + 1, artifacts: [], sheet_version: null, missing_sections: [], source_seq: seq }, room.id, seq, ts), ...tag };
    assert.ok(validateEvents([...base, dupArtifact]).length > 0, '本轮已有结论不能再造');
    const deadStop = { ...finalizeEvent({ event: 'stop' as const, reason: 'stop_unconfirmed' as const, message: 'x', detail: { blocking: true, recovery: '0.7.1-r1', messageId: 'dr-none' } }, room.id, seq, ts), ...tag };
    assert.ok(validateEvents([...base, deadStop]).length > 0, '无活回合不能写恢复停点');

    // An unknown recovery tag never authorizes.
    const forged = { ...finalizeEvent({ event: 'interrupt_confirmed' as const, participant_id: 'p1' }, room.id, seq, ts), recovery: '0.7.1-r2' as never };
    assert.ok(validateEvents([...base, forged]).length > 0, '伪造标签不放行');
  } finally { await s.stop(); env.cleanup(); }
});

test('T211 a real legacy anomaly repaired end-to-end: the full tagged sequence validates', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】') ? { reply: '<<<交付说明>>>\nroom-test-071-r2 t211\n<<<交付说明结束>>>', delayMs: 60_000 } : null });
  const s = svc(daemon);
  let fresh: ReturnType<typeof svc> | undefined;
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'task_start', { text: 'room-test-071-r2 t211', executor: { provider: 'codex', mode: 'auto' } });
    await drive(s, room, () => execD(room)?.phase === 'accepted');
    const realCancel = daemon.cancel.bind(daemon);
    daemon.cancel = async id => { daemon.log.push(`cancel ${id}`); throw new Error('room-test cancel unavailable'); };
    act(s, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    await drive(s, room, () => openStops(room.state).some(x => x.reason === 'stop_unconfirmed'), 10000);
    room.append({ event: 'finish_requested', note: 'x', final_summary: false });
    room.append({ event: 'room_closed', outcome: 'finished' });
    await s.stop();

    daemon.cancel = async id => { daemon.log.push(`cancel ${id}`); await realCancel(id); };
    fresh = svc(daemon);
    fresh.start();
    const loaded = fresh.store.get(room.id)!;
    await until(() => Boolean(relayOf(loaded).closed), 10000, '恢复完成');
    // The legal order: interrupt_requested → turn_canceled → interrupt_confirmed → node/lock/relay.
    const tagged = recoveries(loaded);
    const order = tagged.map(e => e.event);
    const ci = order.indexOf('interrupt_confirmed'), tc = order.indexOf('turn_canceled');
    assert.ok(tc >= 0 && ci > tc, '取消之后才确认中断：合法序列通过');
    assert.deepEqual(validateEvents(events(loaded)), [], '完整恢复序列合法');
    // Folding the finished record again is a no-op: nothing new, still valid.
    const lines = events(loaded).length;
    await fresh.stop();
    const again = svc(daemon);
    again.start();
    await ticks(again, 4);
    const reloaded = again.store.get(room.id)!;
    assert.equal(events(reloaded).length, lines, '已完成的恢复不再写');
    assert.deepEqual(validateEvents(events(reloaded)), [], '再加载仍合法');
    await again.stop();
  } finally { await s.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T212 post-close retries that were always legal still pass, and re-folding adds nothing', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = svc(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    act(s, room, 'finish', { note: 'room-test-r2 export retry' });
    await drive(s, room, () => Boolean(room.state.closed));
    const base = events(room);
    const seq = room.state.lastSeq + 1;
    const ts = room.state.lastTs;
    const tag = { recovery: '0.7.1-r1' as const };

    // An export retry event after close is an existing legal post-close operation — tagged or not.
    const retryExport = finalizeEvent({ event: 'conclusion_exported' as const, path: path.join(env.project, '导出-1', '结论.md'), sha256: 'x'.repeat(64) }, room.id, seq, ts);
    assert.deepEqual(validateEvents([...base, retryExport]), [], '普通导出重试事件合法');
    const taggedExport = { ...retryExport, ...tag };
    assert.deepEqual(validateEvents([...base, taggedExport]), [], '恢复导出的重试也合法（有本轮结论）');

    // A tagged conclusion artifact for the cycle that already has one is still rejected.
    const dupArtifact = { ...finalizeEvent({ event: 'artifact_written' as const, kind: 'conclusion' as const, version: room.state.reopens.length + 1, artifacts: [], sheet_version: null, missing_sections: [], source_seq: seq }, room.id, seq, ts), ...tag };
    assert.ok(validateEvents([...base, dupArtifact]).length > 0, '已有本轮结论不能再造');

    // A plain reopen cycle stays legal.
    await s.closingOf(room);
    s.reopenRoom(room, 'room-test-r2 once more', 'r2-reopen-post');
    act(s, room, 'finish', { note: 'room-test-r2 post' });
    await drive(s, room, () => Boolean(room.state.closed));
    assert.deepEqual(validateEvents(events(room)), [], '续接后再关合法');
    assert.equal(eventsOf(room, 'artifact_written').filter(e => e.kind === 'conclusion').length, 2, '两轮各一份结论');
  } finally { await s.stop(); env.cleanup(); }
});
