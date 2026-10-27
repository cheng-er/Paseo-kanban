// T422 (r1 W3): a session that cannot be created is tried three times for one dispatch, then the room
// stops and says so — 「X 的会话建不起来：错误原文」 — for a discussion participant, a task executor and a
// dispatch's own verifier; the recorder ends that summary attempt the summary-failure way. The stop
// survives a reload (and nothing is tried meanwhile); the host's 重试 goes on without a second session.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { openStops } from '../shared/core/context.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { buildTalkView } from '../shared/core/view.ts';
import type { Room } from '../server/store.ts';
import type { RoomService } from '../server/engine.ts';

/** Make createAgent fail for sessions whose title matches, counting the attempts. */
function failCreate(daemon: FakeDaemon, match: (title: string) => boolean) {
  const real = daemon.createAgent.bind(daemon);
  const ctl = { attempts: 0, on: true };
  daemon.createAgent = async input => {
    if (ctl.on && match(input.title)) { ctl.attempts++; throw new Error('create failed (simulated)'); }
    return real(input);
  };
  return ctl;
}
const settle = async (svc: RoomService, room: Room, ms = 600) => { try { await drive(svc, room, () => false, ms); } catch { /* ran the ticks */ } };
const createStops = (room: Room) => openStops(room.state).filter(x => x.reason === 'create_failed');
const titled = (daemon: FakeDaemon, part: string) => [...daemon.agents.values()].filter(a => a.title.includes(part));

test('T422 a discussion participant: three tries, a stop, still there after a reload, 重试 goes on with one session', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    const ctl = failCreate(daemon, t => t.startsWith('Claude · [讨论室]'));
    act(svc, room, 'start', { text: '题目：只改一个字符' });
    await drive(svc, room, () => createStops(room).length > 0);
    await settle(svc, room);
    assert.equal(ctl.attempts, 3, '只试三次');
    const [stop] = createStops(room);
    assert.equal(stop.message, 'Claude 的会话建不起来：create failed (simulated)');
    assert.equal(stop.detail.blocking, true);
    assert.ok(room.state.replies.some(r => r.participantId === 'p2'), '别的参与者照常回答');
    const view = buildTalkView(room.state, svc.catalog.capabilities, () => 'idle', room.state.lastTs, 4000);
    const banner = view.banners.find(b => b.key === `stop-${stop.seq}`)!;
    assert.equal(banner.title, 'Claude 的会话建不起来');
    assert.deepEqual(banner.actions.map(a => a.id), ['create_retry']);
    assert.equal(view.participants[0].blocker, 'Claude 的会话建不起来，在提示里点「重试」后再问它');

    // A reload: the stop is in the record, nothing is tried on its own.
    await svc.stop();
    fresh = service(daemon);
    fresh.store.loadAll(() => {});
    const loaded = fresh.store.get(room.id)!;
    await settle(fresh, loaded);
    assert.equal(createStops(loaded).length, 1, '重载后停点还在');
    assert.equal(ctl.attempts, 3, '重载后也不自己重试');

    ctl.on = false;
    act(fresh, loaded, 'create_retry', { stop_seq: stop.seq });
    await drive(fresh, loaded, () => loaded.state.replies.some(r => r.participantId === 'p1') && idle(loaded));
    assert.equal(createStops(loaded).length, 0);
    assert.equal(titled(daemon, 'Claude · [讨论室]').length, 1, '重试后只建了一个会话');
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T422 a task executor and a dispatch\'s own verifier: a stop each, 重试 finishes the dispatch', async () => {
  for (const [part, who] of [['派活 1 · 执行', 'Codex（派活 1 执行）'], ['派活 1 · 验收', 'Claude（派活 1 验收）']] as const) {
    const env = tempHome();
    const daemon = new FakeDaemon();
    daemon.responder = taskResponder();
    const svc = service(daemon);
    try {
      const room = svc.createRoom(spec(env.project));
      await open(svc, room);
      const ctl = failCreate(daemon, t => t.includes(part));
      act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
      await drive(svc, room, () => createStops(room).length > 0);
      await settle(svc, room);
      assert.equal(ctl.attempts, 3, `${who}：只试三次`);
      assert.equal(createStops(room)[0].message, `${who} 的会话建不起来：create failed (simulated)`);
      assert.ok(!room.state.relays.at(-1)!.closed, '派活停在这里等主持人');
      ctl.on = false;
      act(svc, room, 'create_retry', { stop_seq: createStops(room)[0].seq });
      const relay = await closedRelay(svc, room);
      assert.equal(relay.closed?.outcome, 'completed', `${who}：重试后派活完成`);
      assert.equal(titled(daemon, part).length, 1, `${who}：只建了一个会话`);
      assert.deepEqual(validateEvents(events(room)), []);
    } finally { await svc.stop(); env.cleanup(); }
  }
});

test('T422 interrupting a dispatch parked on a creation stop ends it and clears the stop', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    failCreate(daemon, t => t.includes('派活 1 · 执行'));
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => createStops(room).length > 0);
    act(svc, room, 'task_interrupt', { expect: { relay_id: room.state.relays.at(-1)!.id } });
    const relay = await closedRelay(svc, room);
    assert.equal(relay.closed?.outcome, 'interrupted');
    await drive(svc, room, () => createStops(room).length === 0);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T422 the recorder: the summary attempt fails the summary way (write, retry, skip) and a retry writes it', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId, since) => {
    const r = await read(agentId, messageId, since);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r;
  };
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'say', { to: 'all', text: '再聊一句，好让摘要有内容' });
    await drive(svc, room, () => idle(room));
    const ctl = failCreate(daemon, t => t.includes('记录员'));
    act(svc, room, 'summary_update', {});
    await drive(svc, room, () => openStops(room.state).some(x => x.reason === 'summary_failed'));
    await settle(svc, room);
    assert.equal(ctl.attempts, 3, '只试三次');
    const stop = openStops(room.state).find(x => x.reason === 'summary_failed')!;
    assert.match(stop.message, /摘要更新失败：记录员不可用（会话建不起来：create failed \(simulated\)）/);
    const view = buildTalkView(room.state, svc.catalog.capabilities, () => 'idle', room.state.lastTs, 4000);
    assert.deepEqual(view.banners.find(b => b.key === `stop-${stop.seq}`)!.actions.map(a => a.id), ['summary_write', 'summary_retry', 'summary_skip']);
    assert.ok(idle(room), '没有卡住的派发');
    ctl.on = false;
    act(svc, room, 'summary_retry', { stop_seq: stop.seq });
    await drive(svc, room, () => room.state.summaries.length > 0 && idle(room));
    assert.equal(titled(daemon, '记录员').length, 1);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
