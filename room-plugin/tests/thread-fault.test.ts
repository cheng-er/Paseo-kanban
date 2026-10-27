// 0.9 (T354): the worker stops between two lines of one host action — after target_changed, before
// the question is written; after entries_withheld, before the package is generated or regenerated.
// The record is reloaded by a fresh worker: the target holds, withheld entries never go out, and
// nothing is sent twice. The stop is simulated by making room.append throw (test only).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, events, eventsOf, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { ATTACH_HEAD } from '../shared/core/context.ts';
import type { RoomEvent } from '../shared/core/record.ts';
import { isOpenPhase } from '../shared/core/state.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { RoomService } from '../server/engine.ts';
import type { Room } from '../server/store.ts';

/** From now on, appending an event of this name throws once, as if the worker stopped right there. */
function stopBefore(room: Room, name: RoomEvent['event']): void {
  const append = room.append.bind(room);
  let armed = true;
  room.append = ((event: Parameters<Room['append']>[0]) => {
    if (armed && event.event === name) { armed = false; throw new Error(`test: worker stopped before ${name}`); }
    return append(event);
  }) as Room['append'];
}

async function reload(svc: RoomService, daemon: FakeDaemon, room: Room): Promise<{ fresh: RoomService; loaded: Room }> {
  await svc.stop();
  const fresh = service(daemon);
  fresh.store.loadAll(() => {});
  return { fresh, loaded: fresh.store.get(room.id)! };
}

const saysTo = (room: Room, pid: string) => Object.values(room.state.dispatches).filter(d => d.participantId === pid && d.kind === 'say');
const sendsOf = (daemon: FakeDaemon, room: Room, pid: string) => daemon.agents.get(room.state.participants.find(p => p.participant_id === pid)!.agentId!)!.sends;

/** Target Claude, one question to it, then a consult to Codex; Claude is behind on the consult Q&A. */
async function consulted(svc: RoomService, room: Room): Promise<{ consultSeq: number; replySeq: number }> {
  await open(svc, room, '走 SFTP 回传还是走中继推送？');
  act(svc, room, 'set_target', { target: 'p1' });
  act(svc, room, 'say', { text: '那断线了怎么重传？' });
  await drive(svc, room, () => idle(room));
  act(svc, room, 'say', { text: '漏洞在哪？', to: ['p2'], consult: true, fill: 'blind' });
  await drive(svc, room, () => idle(room));
  return { consultSeq: room.state.hostMessages.at(-1)!.seq, replySeq: room.state.replies.at(-1)!.seq };
}

test('T354 stopped after target_changed, before the question: the target holds, the question goes once', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '走 SFTP 回传还是走中继推送？');
    const before = { p1: sendsOf(daemon, room, 'p1').length, p2: sendsOf(daemon, room, 'p2').length };
    act(svc, room, 'set_target', { target: 'p1' });
    stopBefore(room, 'host_message');
    assert.throws(() => act(svc, room, 'say', { text: '那断线了怎么重传？' }), /worker stopped/);

    let loaded: Room;
    ({ fresh, loaded } = await reload(svc, daemon, room));
    assert.equal(loaded.state.target, 'p1', '当前对象已落盘');
    assert.ok(!loaded.state.hostMessages.some(m => m.text === '那断线了怎么重传？'), '问题没写进记录');
    await drive(fresh, loaded, () => idle(loaded));
    assert.deepEqual({ p1: sendsOf(daemon, loaded, 'p1').length, p2: sendsOf(daemon, loaded, 'p2').length }, before, '重载后什么也没发');

    act(fresh, loaded, 'say', { text: '那断线了怎么重传？' });
    assert.deepEqual(loaded.state.hostMessages.at(-1)!.to, ['p1']);
    await drive(fresh, loaded, () => idle(loaded));
    assert.deepEqual({ p1: sendsOf(daemon, loaded, 'p1').length, p2: sendsOf(daemon, loaded, 'p2').length }, { p1: before.p1 + 1, p2: before.p2 }, '只发给当前对象，只发一次');
    assert.equal(saysTo(loaded, 'p1').at(-1)!.text, '那断线了怎么重传？');
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T354 stopped after the question, before its package: the package generated on reload leaves withheld entries out', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    const { consultSeq, replySeq } = await consulted(svc, room);
    act(svc, room, 'withhold', { participant_id: 'p1', seqs: [consultSeq, replySeq] });
    const before = sendsOf(daemon, room, 'p1').length;
    stopBefore(room, 'dispatch_queued');
    assert.throws(() => act(svc, room, 'say', { text: '你怎么看？' }), /worker stopped/);
    assert.equal(saysTo(room, 'p1').filter(d => d.text.includes('你怎么看？')).length, 0, '包还没生成');

    let loaded: Room;
    ({ fresh, loaded } = await reload(svc, daemon, room));
    await drive(fresh, loaded, () => idle(loaded) && saysTo(loaded, 'p1').some(d => d.text === '你怎么看？'));
    await drive(fresh, loaded, () => idle(loaded));
    assert.equal(saysTo(loaded, 'p1').at(-1)!.text, '你怎么看？', '重载后生成的包不带扣下的请教');
    assert.equal(sendsOf(daemon, loaded, 'p1').length, before + 1, '只发一次');
    assert.equal(loaded.state.batches.filter(b => b.hostSeq === loaded.state.hostMessages.at(-1)!.seq).length, 1);
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T354 stopped after entries_withheld, before the queued package is regenerated: reload regenerates it, sends once', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    const { consultSeq, replySeq } = await consulted(svc, room);
    act(svc, room, 'say', { text: '你怎么看？' });
    const queued = saysTo(room, 'p1').at(-1)!;
    assert.equal(queued.phase, 'queued');
    assert.ok(queued.text.startsWith(ATTACH_HEAD), '排队的包附带了请教');
    const before = sendsOf(daemon, room, 'p1').length;
    stopBefore(room, 'dispatch_superseded');
    assert.throws(() => act(svc, room, 'withhold', { participant_id: 'p1', seqs: [consultSeq, replySeq] }), /worker stopped/);
    assert.equal(eventsOf(room, 'entries_withheld').length, 1, '扣下已落盘');
    assert.equal(room.state.dispatches[queued.seq].phase, 'queued', '旧包还在排队');

    let loaded: Room;
    ({ fresh, loaded } = await reload(svc, daemon, room));
    await drive(fresh, loaded, () => idle(loaded) && loaded.state.dispatches[queued.seq].phase === 'superseded');
    await drive(fresh, loaded, () => idle(loaded));
    const sends = sendsOf(daemon, loaded, 'p1');
    assert.ok(!sends.includes(queued.messageId), '带着扣下条目的旧包没有发出');
    assert.equal(sends.length, before + 1, '重新生成的包发了一次');
    assert.equal(saysTo(loaded, 'p1').at(-1)!.text, '你怎么看？');
    assert.equal(eventsOf(loaded, 'dispatch_superseded').filter(e => e.messageId === queued.messageId).length, 1);
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T354 the same, but the old package had already reached the session: resent under its own id, not regenerated', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    const { consultSeq, replySeq } = await consulted(svc, room);
    act(svc, room, 'say', { text: '你怎么看？' });
    const queued = saysTo(room, 'p1').at(-1)!;
    const agentId = room.state.participants[0].agentId!;
    const before = sendsOf(daemon, room, 'p1').length;
    // The send was on its way when the host withheld (so the withhold left it alone); the worker
    // stopped before the landing was recorded.
    await daemon.send(agentId, queued.text, queued.messageId);
    room.append({ event: 'entries_withheld', participant_id: 'p1', seqs: [consultSeq, replySeq], request_id: 'req-t354' });

    let loaded: Room;
    ({ fresh, loaded } = await reload(svc, daemon, room));
    await drive(fresh, loaded, () => !isOpenPhase(loaded.state.dispatches[queued.seq].phase));
    await drive(fresh, loaded, () => idle(loaded));
    assert.notEqual(loaded.state.dispatches[queued.seq].phase, 'superseded', '已送达的不重新生成');
    assert.equal(sendsOf(daemon, loaded, 'p1').length, before + 1, '会话里只有一份');
    assert.equal(saysTo(loaded, 'p1').at(-1)!.seq, queued.seq, '没有第二个包');
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});
