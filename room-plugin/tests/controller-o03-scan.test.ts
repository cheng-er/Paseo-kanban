// WP4b O03: the per-second background pass must not rescan a grown ledger or re-read an unchanged
// settings file; the timeline subscription is only resent when it actually changes or the link rebuilds.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { tempHome, until } from './helpers/fake.ts';
import { PaseoAdapter } from '../server/adapter/paseo.ts';
import type { WorkerConnection } from '../server/adapter/connection.ts';
import { ControllerService } from '../server/controller.ts';
import { Room } from '../server/store.ts';
import { dataHome } from '../server/config.ts';
import { SESSION_DEFAULTS } from '../shared/core/session-preferences.ts';
import { readSessionPreferencesForRuntime, writeSessionPreferences } from '../server/session-preferences.ts';

test('O03 watchRunning only resubscribes when the running set changes or the connection is rebuilt', async () => {
  let status: (value: string) => void = () => {};
  const calls: string[][] = [];
  const agent = (id: string) => ({ id, provider: 'claude', status: 'running', pendingPermissions: [], labels: {}, cwd: 'D:/test', updatedAt: new Date().toISOString() });
  const connection = {
    status: 'connected', close: async () => {}, onStatus: (callback: (value: string) => void) => { status = callback; return () => {}; },
    raw: { on: () => () => {}, setAgentTimelineSubscription: async (ids: string[]) => { calls.push([...ids]); } },
    api: { agents: { list: async () => ({ entries: [{ agent: agent('a') }, { agent: agent('b') }], pageInfo: { hasMore: false } }) } },
  };
  const adapter = new PaseoAdapter(connection as unknown as WorkerConnection, { epoch: () => 'boot-1' });
  const release = await adapter.observeAgents({ snapshot: () => {}, update: () => {}, error: () => {} });
  try {
    adapter.observeTurn('a'); adapter.observeTurn('b');
    await adapter.watchRunning(['a']);
    assert.deepEqual(calls, [['a']]);
    await adapter.watchRunning(['a']);
    assert.equal(calls.length, 1, 'an unchanged set sends nothing');
    await adapter.watchRunning(['b', 'a']);
    assert.deepEqual(calls, [['a'], ['a', 'b']], 'a changed set is sorted and sent once');
    await adapter.watchRunning(['a', 'b']);
    assert.equal(calls.length, 2);
    status('disconnected'); status('connected');
    await adapter.watchRunning(['a', 'b']);
    assert.equal(calls.length, 3, 'a rebuilt connection subscribes again');
  } finally { await release(); }
});

test('O03 repairNotices scans only the new tail, and still notices a round_checked appended after the first scan', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    const out = await f.service.dispatch(room, { title: '增量补发', tier: '照做', brief: f.brief, workdir: f.copy });
    assert.equal(out.status, 'dispatching', out.error);
    const { line, round } = await f.sent(room);
    f.service.repairNotices(room);
    assert.equal(room.state.controller!.notices.filter(n => n.lineId === line.id && n.kind === 'result').length, 0, 'nothing checked yet');
    room.append({ event: 'round_checked', line_id: line.id, round: round.n, checks: [{ name: '回合正常结束', status: 'passed', detail: '正常结束' }], verdict: '通过', result_path: path.join(f.copy, 'DELIVERY.md'), report: '完成。', elapsed_ms: 1200 });
    f.service.repairNotices(room);
    f.service.repairNotices(room);
    assert.equal(room.state.controller!.notices.filter(n => n.lineId === line.id && n.kind === 'result').length, 1, 'the new fact is queued once');
  } finally { f.cleanup(); }
});

test('O03 a reloaded service performs one full notice scan and repairs a fact missed before reload', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    const out = await f.service.dispatch(room, { title: '重载补发', tier: '照做', brief: f.brief, workdir: f.copy });
    assert.equal(out.status, 'dispatching', out.error);
    const { line, round } = await f.sent(room);
    room.append({ event: 'round_checked', line_id: line.id, round: round.n, checks: [{ name: '回合正常结束', status: 'passed', detail: '正常结束' }], verdict: '通过', result_path: path.join(f.copy, 'DELIVERY.md'), report: '完成。', elapsed_ms: 1200 });
    assert.equal(room.state.controller!.notices.filter(n => n.lineId === line.id && n.kind === 'result').length, 0, 'the fact is not notified before the reload');
    const reloaded = new ControllerService({ adapter: f.fake, store: f.store, catalog: f.catalog, commandPath:f.service.commandPath,tierSettings:f.service.tierSettings });
    reloaded.recordsLoaded();
    reloaded.repairNotices(room);
    assert.equal(room.state.controller!.notices.filter(n => n.lineId === line.id && n.kind === 'result').length, 1, 'the full startup scan repairs it');
  } finally { f.cleanup(); }
});

test('WP4b r1 O03 a finished line still withdraws an active quiet episode and its queued notice', async () => {
  const f = await controllerFixture();
  try {
    f.fake.responder = () => ({ gate: new Promise(() => {}) });
    const room = await f.service.create(f.spec);
    await f.service.dispatch(room, { title: 'quiet then done', tier: '标准', brief: f.brief, workdir: f.copy });
    const impl = await f.sent(room);
    await until(() => impl.round.sent);
    const since = Date.parse(impl.round.observedSince!);
    f.service.reconcileQuiet(room, since + 600001);
    const episode = impl.round.quietEpisode!;
    assert.ok(episode, 'the quiet reminder is active');
    const notice = room.state.controller!.notices.find(n => n.id === episode)!;
    assert.equal(notice.status, 'queued'); assert.equal(notice.prepared, null);
    impl.line.done = true;
    f.service.reconcileQuiet(room, since + 700000);
    assert.equal(impl.round.quietEpisode, null);
    assert.equal(room.state.controller!.notices.find(n => n.id === episode)!.status, 'withdrawn');
    assert.equal((room.events.filter(e => e.event === 'quiet_changed' && e.episode === episode).at(-1) as { active: boolean }).active, false);
  } finally { f.cleanup(); }
});

const UPGRADE = { event: 'controller_protocol_upgraded' as const, from: 'controller-1' as const, to: 'controller-2' as const, features: ['stages', 'cards', 'batched-notices', 'attention'], min_writer_version: '0.12.0', schema_version: 1 };
async function legacyRoom(withUpgrade: boolean) {
  const f = await controllerFixture();
  f.fake.responder = () => ({ gate: new Promise(() => {}) });
  const modern = await f.service.create(f.spec);
  await f.service.dispatch(modern, { title: 'legacy quiet', tier: '标准', brief: f.brief, workdir: f.copy });
  const impl = await f.sent(modern); await until(() => impl.round.sent);
  modern.close();
  let events = structuredClone(modern.events) as any[];
  events[0].protocol = 'controller-1';
  if (withUpgrade) {
    const marker = { ...UPGRADE, room_id: events[0].room_id, seq: 2, ts: events[0].ts };
    events = [events[0], marker, ...events.slice(1).map((e: any) => ({ ...e, seq: e.seq + 1 }))];
  }
  const room = new Room(modern.recordDir, events, () => {});
  f.store.rooms.set(room.id, room);
  const line = room.state.controller!.lines[0];
  return { f, room, line, round: line.rounds.at(-1)! };
}

test('R01 a controller-1 room without an upgrade marker appends nothing in reconcileQuiet', async () => {
  const { f, room, round } = await legacyRoom(false);
  try {
    assert.equal(room.state.protocol, 'controller-1');
    const since = Date.parse(round.observedSince!), before = room.state.lastSeq;
    f.service.reconcileQuiet(room, since + 10 * 60 * 60 * 1000);
    const added = room.events.filter(e => e.seq > before).map(e => e.event);
    assert.deepEqual(added, [], 'a legacy round without the marker is skipped completely');
  } finally { room.close(); f.cleanup(); }
});

test('R01 a controller-1 room with an upgrade marker before round_planned still gets the quiet reminder', async () => {
  const { f, room, round } = await legacyRoom(true);
  try {
    const since = Date.parse(round.observedSince!), before = room.state.lastSeq;
    f.service.reconcileQuiet(room, since + 10 * 60 * 60 * 1000);
    const added = room.events.filter(e => e.seq > before).map(e => e.event);
    assert.ok(added.includes('quiet_changed'), JSON.stringify(added));
    assert.ok(added.includes('notice_queued'), JSON.stringify(added));
  } finally { room.close(); f.cleanup(); }
});

test('R08 an in-flight watchRunning subscription cannot mark a rebuilt connection', async () => {
  let status: (value: string) => void = () => {}, calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const a = { id: 'a', provider: 'claude', status: 'running', pendingPermissions: [], labels: {}, cwd: 'D:/test', updatedAt: new Date().toISOString() };
  const connection = {
    status: 'connected', close: async () => {}, onStatus: (callback: (value: string) => void) => { status = callback; return () => {}; },
    raw: { on: () => () => {}, setAgentTimelineSubscription: async () => { calls++; if (calls === 1) await gate; } },
    api: { agents: { list: async () => ({ entries: [{ agent: a }], pageInfo: { hasMore: false } }) } },
  };
  const adapter = new PaseoAdapter(connection as unknown as WorkerConnection, { epoch: () => 'boot-1' });
  const releaseAdapter = await adapter.observeAgents({ snapshot: () => {}, update: () => {}, error: () => {} });
  try {
    adapter.observeTurn('a');
    const pending = adapter.watchRunning(['a']);
    await until(() => calls === 1);
    status('disconnected'); status('connected');
    release();
    await pending;
    await adapter.watchRunning(['a']);
    assert.equal(calls, 2, 'the rebuilt connection subscribes again');
  } finally { await releaseAdapter(); }
});

test('O03 runtime session settings are cached by mtime and size; strict reads stay uncached and writes invalidate', () => {
  const f = tempHome();
  const file = path.join(dataHome(), 'session-prefs.json');
  const original = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = ((...args: Parameters<typeof fs.readFileSync>) => {
    if (path.resolve(String(args[0])) === path.resolve(file)) reads++;
    return original(...args);
  }) as typeof fs.readFileSync;
  try {
    fs.mkdirSync(dataHome(), { recursive: true });
    const write = (values: unknown) => fs.writeFileSync(file, JSON.stringify({ prefsVersion: 1, values }));
    write(SESSION_DEFAULTS);
    assert.equal(readSessionPreferencesForRuntime().values.stuckMinutes, 45);
    assert.equal(readSessionPreferencesForRuntime().values.stuckMinutes, 45);
    assert.equal(reads, 1, 'an unchanged file is read once');
    write({ ...SESSION_DEFAULTS, stuckMinutes: 5, taskName: '{房间} · 新名字' });
    assert.equal(readSessionPreferencesForRuntime().values.stuckMinutes, 5);
    assert.equal(reads, 2, 'a changed file is read again');
    fs.writeFileSync(file, '{"prefsVersion":1,"values":');
    assert.ok(readSessionPreferencesForRuntime().error);
    const afterBad = reads;
    assert.ok(readSessionPreferencesForRuntime().error);
    assert.equal(reads, afterBad, 'the unreadable result is cached too');
    write({ ...SESSION_DEFAULTS, busyMinutes: 7 });
    const fixed = readSessionPreferencesForRuntime();
    assert.equal(fixed.error, null); assert.equal(fixed.values.busyMinutes, 7);
    const written = writeSessionPreferences({ ...fixed.values, busyMinutes: 9 }, fixed.prefsVersion);
    assert.equal(written.ok, true);
    reads = 0;
    assert.equal(readSessionPreferencesForRuntime().values.busyMinutes, 9);
    assert.equal(readSessionPreferencesForRuntime().values.busyMinutes, 9);
    assert.equal(reads, 1, 'a successful write invalidates the runtime cache');
  } finally { fs.readFileSync = original; f.cleanup(); }
});
