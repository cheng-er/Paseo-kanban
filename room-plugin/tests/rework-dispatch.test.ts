// 0.6.1 rework, R93: a regenerated package that cannot be sent retires the old one first (T101–T103).
// Scenarios ported from acceptance/codex-20260916/context/probe-context.test.ts — same assertions,
// deterministic ticks (kick is stubbed and svc.tick() is called by hand, never svc.start()).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { loadCatalog } from '../server/config.ts';
import { RoomService, type CreateSpec } from '../server/engine.ts';
import { readJsonl, type Room } from '../server/store.ts';
import { batchStatus, missingRecipients } from '../shared/core/context.ts';
import { validateEvents } from '../shared/core/validate.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const rid = () => `req-dispatch-${Date.now()}-${++n}`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const spec = (project: string, extra: Partial<CreateSpec> = {}): CreateSpec => ({
  template: 'room', shortName: 'room-test-dispatch', projectDir: project,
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
const idle = (room: Room) => !Object.values(room.state.dispatches).some(d => ['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase));

async function drive(svc: RoomService, room: Room, condition: () => boolean, limit = 3000) {
  const end = Date.now() + limit;
  while (!condition()) {
    if (Date.now() > end) throw new Error('drive timeout');
    await svc.tick();
    await sleep(10);
  }
}

test('T101 a regenerated package over budget supersedes the old one instead of sending it', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { context: { package_chars: 800 } }));
    act(svc, room, 'start', { text: '只回复收到。' });
    assert.equal(Object.values(room.state.dispatches).length, 2);
    const constraint = `新增约束必须遵守：${'甲'.repeat(1000)}`;
    act(svc, room, 'cc', { to: ['p2'], text: constraint });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    const batch = room.state.batches[0];
    const queued = batch.dispatches.map(seq => room.state.dispatches[seq]);
    for (const d of queued) assert.equal(d.phase, 'superseded', 'the old package is retired before anything sends');
    await drive(svc, room, () => idle(room));
    const stops = room.state.stops.filter(x => (x.reason === 'package_over_budget' || x.reason === 'summary_over_budget') && x.detail.regenerated === true);
    assert.ok(stops.length >= 1, 'a non-blocking over-budget stop is recorded');
    assert.match(stops[0].message, /约束变了，给 .* 重新生成的包有 \d+ 字，超过整包上限 \d+ 字/);
    assert.equal(stops[0].detail.blocking, false);
    assert.equal(stops[0].detail.batch_id, batch.id);
    // Nothing that reached an agent can lack the new constraint.
    for (const p of room.state.participants) {
      const agent = daemon.agents.get(p.agentId!);
      const sent = (agent?.timeline ?? []).filter(i => i.type === 'user_message').map(i => i.text!);
      for (const text of sent) assert.ok(text.includes(constraint), `${p.participant_id} received a package without the new constraint`);
    }
  } finally { await svc.stop(); env.cleanup(); }
});

test('T102 the over-budget stop does not repeat and the batch still ends', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { context: { package_chars: 800 } }));
    act(svc, room, 'start', { text: '只回复收到。' });
    act(svc, room, 'cc', { to: ['p2'], text: `新增约束必须遵守：${'甲'.repeat(1000)}` });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    await drive(svc, room, () => idle(room));
    const stopCount = room.state.stops.length;
    const dispatchCount = room.events.filter(e => e.event === 'dispatch_queued').length;
    for (let i = 0; i < 20; i++) { await svc.tick(); await sleep(10); }
    assert.equal(room.state.stops.length, stopCount, 'no repeated stops');
    assert.equal(room.events.filter(e => e.event === 'dispatch_queued').length, dispatchCount, 'no re-dispatch');
    assert.equal(batchStatus(room.state, room.state.batches[0]), 'ended');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T103 a queued spec package is superseded before the task fails over budget', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = (_agent, text) => /· 写任务说明】/.test(text) ? { reply: '<<<任务说明>>>\n## 目标\nx\n<<<任务说明结束>>>' } : { reply: 'ok' };
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { context: { package_chars: 800 } }));
    act(svc, room, 'start', { text: '只回复收到。' });
    await drive(svc, room, () => idle(room));
    act(svc, room, 'task_start', { text: '把测试文件改一个字符', writer: 'p1', executor: { provider: 'codex', mode: 'auto' } });
    const specDispatch = Object.values(room.state.dispatches).find(d => d.relayStep === 'sheet')!;
    assert.equal(specDispatch.phase, 'queued', 'the spec package waits unsent');
    act(svc, room, 'cc', { to: ['p1'], text: `新增约束必须遵守：${'甲'.repeat(1000)}` });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    const reloaded = room.state.dispatches[specDispatch.seq];
    assert.equal(reloaded.phase, 'superseded', 'the old spec package is retired first');
    assert.equal(Object.values(room.state.dispatches).filter(d => d.relayStep === 'sheet').length, 1, 'no replacement was queued');
    // 0.7: an over-budget regeneration closes the task instead of parking on a decision.
    const relay = room.state.relays.at(-1)!;
    assert.equal(relay.closed?.outcome, 'failed');
    assert.match(relay.closed?.reason ?? '', /超过整包上限/);
    await drive(svc, room, () => idle(room));
    const writer = daemon.agents.get(room.state.participants[0].agentId!)!;
    const delivered = writer.timeline.filter(i => i.type === 'user_message' && i.messageId === specDispatch.messageId);
    assert.equal(delivered.length, 0, 'the superseded package is never sent');
    assert.deepEqual(validateEvents(readJsonl(room.jsonlPath).events), []);
  } finally { await svc.stop(); env.cleanup(); }
});

// R92: a frozen batch owes every recipient exactly one dispatch, however the process died (T96–T100).
/** Throw on the nth dispatch_queued append, simulating a dead process mid-freeze. */
function crashOnDispatch(room: Room, nth: number): void {
  const originalAppend = room.append.bind(room);
  let seen = 0;
  room.append = draft => {
    if (draft.event === 'dispatch_queued' && ++seen === nth) throw new Error('simulated crash inside the dispatch loop');
    return originalAppend(draft);
  };
}

const sayDispatches = (room: Room, pid: string) =>
  room.events.filter(e => e.event === 'dispatch_queued' && e.participant_id === pid && e.kind === 'say');

test('T96 a crash after batch_frozen with no dispatch re-serves every recipient once', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  let svc2: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    crashOnDispatch(room, 1);
    assert.throws(() => act(svc, room, 'start', { text: '只回复收到。' }), /simulated crash/);
    const batch = room.state.batches[0];
    assert.equal(batch.frozen !== null, true, 'batch_frozen is durable');
    assert.equal(batch.dispatches.length, 0, 'no dispatch was written');
    await svc.stop();
    svc2 = service(daemon);
    svc2.store.loadAll(() => {});
    const loaded = svc2.store.get(room.id)!;
    assert.deepEqual(missingRecipients(loaded.state, loaded.state.batches[0]).sort(), ['p1', 'p2']);
    await drive(svc2, loaded, () => loaded.state.batches[0].dispatches.length === 2 && idle(loaded));
    assert.equal(sayDispatches(loaded, 'p1').length, 1);
    assert.equal(sayDispatches(loaded, 'p2').length, 1);
    assert.equal(batchStatus(loaded.state, loaded.state.batches[0]), 'ended');
    assert.deepEqual(validateEvents(readJsonl(loaded.jsonlPath).events), []);
  } finally { await svc.stop(); await svc2?.stop(); env.cleanup(); }
});

test('T97 a crash between recipients re-serves only the missing one', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  let svc2: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    crashOnDispatch(room, 2);
    assert.throws(() => act(svc, room, 'start', { text: '只回复收到。' }), /simulated crash/);
    assert.equal(sayDispatches(room, 'p1').length, 1, 'p1 was already durable');
    assert.equal(sayDispatches(room, 'p2').length, 0);
    await svc.stop();
    svc2 = service(daemon);
    svc2.store.loadAll(() => {});
    const loaded = svc2.store.get(room.id)!;
    await drive(svc2, loaded, () => idle(loaded));
    assert.equal(sayDispatches(loaded, 'p1').length, 1, 'p1 is not dispatched twice');
    assert.equal(sayDispatches(loaded, 'p2').length, 1, 'p2 is recovered once');
    assert.equal(batchStatus(loaded.state, loaded.state.batches[0]), 'ended');
    assert.deepEqual(validateEvents(readJsonl(loaded.jsonlPath).events), []);
  } finally { await svc.stop(); await svc2?.stop(); env.cleanup(); }
});

test('T98 a crash after every dispatch was written adds nothing on recovery', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  let svc2: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    act(svc, room, 'start', { text: '只回复收到。' });
    assert.equal(room.state.batches[0].dispatches.length, 2);
    const queued = room.events.filter(e => e.event === 'dispatch_queued').length;
    await svc.stop();
    svc2 = service(daemon);
    svc2.store.loadAll(() => {});
    const loaded = svc2.store.get(room.id)!;
    await drive(svc2, loaded, () => idle(loaded));
    assert.equal(loaded.events.filter(e => e.event === 'dispatch_queued').length, queued, 'no extra dispatch');
    assert.deepEqual(validateEvents(readJsonl(loaded.jsonlPath).events), []);
  } finally { await svc.stop(); await svc2?.stop(); env.cleanup(); }
});

test('T99 a transient append failure is recovered by the next tick without a restart', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    crashOnDispatch(room, 2);
    assert.throws(() => act(svc, room, 'start', { text: '只回复收到。' }), /simulated crash/);
    assert.equal(sayDispatches(room, 'p2').length, 0);
    assert.equal(batchStatus(room.state, room.state.batches[0]), 'frozen', 'a missing recipient keeps the batch frozen');
    await drive(svc, room, () => idle(room));
    assert.equal(sayDispatches(room, 'p1').length, 1);
    assert.equal(sayDispatches(room, 'p2').length, 1, 'the missed recipient is dispatched once');
    assert.equal(batchStatus(room.state, room.state.batches[0]), 'ended');
    assert.deepEqual(validateEvents(readJsonl(room.jsonlPath).events), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T100 a frozen batch missing a recipient reads frozen, validates, and respects removal', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    crashOnDispatch(room, 2);
    assert.throws(() => act(svc, room, 'start', { text: '只回复收到。' }), /simulated crash/);
    const batch = room.state.batches[0];
    assert.equal(batchStatus(room.state, batch), 'frozen', 'frozen, not ended, while p2 is owed');
    // The forged record ends here: a frozen batch that never reached p2.
    const issues = validateEvents(readJsonl(room.jsonlPath).events);
    assert.ok(issues.some(x => /批次 .* 冻结后没有给 p2 派活/.test(x.message)), 'the validator names the missing recipient');
    // p2 removed after the freeze is no longer owed anything.
    act(svc, room, 'remove_participant', { participantId: 'p2' });
    assert.deepEqual(missingRecipients(room.state, batch), []);
    await drive(svc, room, () => idle(room));
    assert.equal(sayDispatches(room, 'p2').length, 0, 'a removed recipient is never dispatched');
    assert.deepEqual(validateEvents(readJsonl(room.jsonlPath).events), []);
  } finally { await svc.stop(); env.cleanup(); }
});
