// 0.6.1 rework r1, R101: a superseded dispatch does not count as served — the retire and the
// replacement are two durable writes, and a crash between them must be re-served (T120–T122).
// Scenarios ported from acceptance/codex-20260916-recheck/r2/claude-gaps.test.ts (G1/G3 and the
// rebuild path) — same assertions, plugin-local helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { loadCatalog } from '../server/config.ts';
import { RoomService, type CreateSpec } from '../server/engine.ts';
import { readJsonl, type Room } from '../server/store.ts';
import { batchStatus } from '../shared/core/context.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { isOpenPhase } from '../shared/core/state.ts';
import type { EventDraft } from '../shared/core/record.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const rid = () => `req-gaps-${Date.now()}-${++n}`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const spec = (project: string, extra: Partial<CreateSpec> = {}): CreateSpec => ({
  template: 'room', shortName: 'room-test-gaps', projectDir: project,
  participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'kimi', model: null, mode: 'default' }],
  ...extra,
});

function service(daemon: FakeDaemon) {
  const catalog = loadCatalog(ROOT);
  const svc = new RoomService({ adapter: daemon, log: () => {}, catalog });
  svc.kick = () => {}; // drive ticks by hand; nothing sends unless tick() is called
  return svc;
}

const act = (svc: RoomService, room: Room, action: string, payload: Record<string, unknown> = {}) => svc.act(room, action, payload, rid(), null);
const idle = (room: Room) => !Object.values(room.state.dispatches).some(d => isOpenPhase(d.phase));
const sayServed = (room: Room, pid: string, batchId?: string) =>
  room.events.filter(e => e.event === 'dispatch_queued' && e.participant_id === pid && e.kind === 'say' && (!batchId || e.batch_id === batchId))
    .map(e => room.state.dispatches[e.seq])
    .filter(d => d && d.phase !== 'superseded');

async function drive(svc: RoomService, room: Room, condition: () => boolean, limit = 4000) {
  const end = Date.now() + limit;
  while (!condition()) {
    if (Date.now() > end) throw new Error('drive timeout');
    await svc.tick();
    await sleep(10);
  }
}

async function ticks(svc: RoomService, count = 10) {
  for (let i = 0; i < count; i++) { await svc.tick(); await sleep(10); }
}

/** Throw on the first append matching `hit` once `armed` events have been seen — a crash between two durable writes. */
function crashOn(room: Room, hit: (d: EventDraft) => boolean) {
  const original = room.append.bind(room);
  let fired = false;
  room.append = (d: EventDraft) => {
    if (!fired && hit(d)) { fired = true; throw new Error('SIMULATED_CRASH'); }
    return original(d);
  };
  return () => fired;
}

test('T120 a crash between retiring a queued package and queueing its replacement re-serves that recipient', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  let svc2: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    act(svc, room, 'start', { text: '只回复收到。' });
    let superseded = false;
    const fired = crashOn(room, d => {
      if (d.event === 'dispatch_superseded') { superseded = true; return false; }
      return superseded && d.event === 'dispatch_queued' && d.kind === 'say';
    });
    act(svc, room, 'cc', { to: ['p2'], text: '补充约束：只回一个词。' });
    assert.throws(() => act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq }), /SIMULATED_CRASH/);
    assert.ok(fired());
    const batch = room.state.batches[0];
    const missing = batch.to.filter(pid => !sayServed(room, pid).length);
    assert.equal(missing.length, 1, 'exactly one recipient was retired and never replaced');
    await svc.stop();
    svc2 = service(daemon);
    svc2.store.loadAll(() => {});
    const loaded = svc2.store.get(room.id)!;
    await drive(svc2, loaded, () => idle(loaded));
    await ticks(svc2);
    for (const pid of batch.to) assert.equal(sayServed(loaded, pid).length, 1, `${pid} got exactly one live dispatch`);
    assert.equal(batchStatus(loaded.state, loaded.state.batches[0]), 'ended');
    assert.deepEqual(validateEvents(readJsonl(loaded.jsonlPath).events), []);
  } finally { await svc.stop(); await svc2?.stop(); env.cleanup(); }
});

test('T121 a crash between the R93 retire and its over-budget stop still tells the host', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  let svc2: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project, { context: { package_chars: 800 } }));
    act(svc, room, 'start', { text: '不要改文件。' });
    const fired = crashOn(room, d => d.event === 'stop' && (d.reason === 'package_over_budget' || d.reason === 'summary_over_budget'));
    act(svc, room, 'cc', { to: ['p2'], text: `新增约束必须遵守：${'甲'.repeat(1000)}` });
    assert.throws(() => act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq }), /SIMULATED_CRASH/);
    assert.ok(fired());
    const batch = room.state.batches[0];
    const missing = batch.to.filter(pid => !sayServed(room, pid).length);
    assert.equal(missing.length, 1, 'one recipient was retired before its stop was written');
    await svc.stop();
    svc2 = service(daemon);
    svc2.store.loadAll(() => {});
    const loaded = svc2.store.get(room.id)!;
    await ticks(svc2);
    await drive(svc2, loaded, () => idle(loaded)).catch(() => {});
    const told = new Set(loaded.state.stops.filter(s => (s.reason === 'package_over_budget' || s.reason === 'summary_over_budget') && s.detail.batch_id === batch.id).map(s => s.detail.participant_id));
    for (const pid of batch.to) assert.ok(told.has(pid) || sayServed(loaded, pid).length > 0, `${pid} was either served or the host was told`);
    assert.ok(told.has(missing[0]), 'the interrupted recipient got its over-budget stop on recovery');
    assert.deepEqual(validateEvents(readJsonl(loaded.jsonlPath).events), []);
  } finally { await svc.stop(); await svc2?.stop(); env.cleanup(); }
});

test('T122 a crash between the rebuild-path retire and its replacement re-serves that recipient', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  let svc2: RoomService | undefined;
  // The rebuild path runs inside `void this.send(...)`: the injected throw surfaces as an
  // unhandled rejection — that is exactly what a process crash looks like. Swallow only ours.
  const rejections: unknown[] = [];
  const onRejection = (err: unknown) => { if (/SIMULATED_CRASH/.test(String(err))) rejections.push(err); else throw err; };
  process.on('unhandledRejection', onRejection);
  try {
    const room = svc.createRoom(spec(env.project));
    act(svc, room, 'start', { text: '只回复收到。' });
    await drive(svc, room, () => idle(room), 4000); // first question served; sessions now exist
    act(svc, room, 'say', { to: ['p2'], text: '再回一个词。' }); // queued, not yet sent
    let superseded = false;
    const fired = crashOn(room, d => {
      if (d.event === 'dispatch_superseded') { superseded = true; return false; }
      return superseded && d.event === 'dispatch_queued' && d.kind === 'say';
    });
    // forceRebuild sends the next send() through rebuildRoomAsync: rebuild package, then
    // supersede the queued task and queue its replacement — the crash lands between them.
    act(svc, room, 'rebuild_participant', { participantId: 'p2' });
    await drive(svc, room, () => fired(), 4000);
    const batch = room.state.batches.at(-1)!;
    assert.equal(batch.to.filter(pid => !sayServed(room, pid, batch.id).length).length, 1, 'the rebuilt participant was retired and never replaced');
    await svc.stop();
    svc2 = service(daemon);
    svc2.store.loadAll(() => {});
    const loaded = svc2.store.get(room.id)!;
    await drive(svc2, loaded, () => idle(loaded));
    await ticks(svc2);
    for (const pid of batch.to) assert.equal(sayServed(loaded, pid, batch.id).length, 1, `${pid} got exactly one live dispatch`);
    assert.equal(batchStatus(loaded.state, loaded.state.batches.at(-1)!), 'ended');
    assert.deepEqual(validateEvents(readJsonl(loaded.jsonlPath).events), []);
  } finally {
    process.off('unhandledRejection', onRejection);
    await svc.stop(); await svc2?.stop(); env.cleanup();
  }
});
