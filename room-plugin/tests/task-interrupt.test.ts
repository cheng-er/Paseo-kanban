// T134/T135 (R110): task_interrupt — during a running turn it interrupts first and closes when
// the turn ends; while waiting on the project lock it closes at once and the holder is untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, open, seqOf, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('T134 interrupt during execution: interrupt requested, closed interrupted, lock released', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 1500 });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'accepted'));
    const exec = Object.values(room.state.dispatches).find(d => d.relayStep === 'execute')!;
    act(svc, room, 'task_interrupt', { expect: { relay_id: 'r1' } });
    // interrupt_requested is written asynchronously, after the adapter's cancel returns.
    await drive(svc, room, () => eventsOf(room, 'interrupt_requested').some(e => e.messageId === exec.messageId && e.reason === '主持人中断'));
    const relay = await closedRelay(svc, room);
    assert.equal(relay.closed?.outcome, 'interrupted');
    assert.equal(relay.closed?.reason, '主持人中断');
    assert.equal(relay.lock.state, 'released');
    // The stale expect value is refused.
    assert.throws(() => act(svc, room, 'task_interrupt', { expect: { relay_id: 'r1' } }), /stale|不在进行中/);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T135 interrupt while waiting for the lock: closes at once, the other room is untouched', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 3000 });
  const svc = service(daemon);
  try {
    const roomA = svc.createRoom(spec(env.project, { shortName: 'room-test-hold' }));
    const roomB = svc.createRoom(spec(env.project, { shortName: 'room-test-wait' }));
    await open(svc, roomA);
    await open(svc, roomB);
    // A takes the project lock and keeps its executor busy.
    act(svc, roomA, 'task_start', { text: 'A 占着项目', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, roomA, () => Object.values(roomA.state.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'accepted'));
    // B's dispatch waits on the lock — no turn exists for it yet.
    act(svc, roomB, 'task_start', { text: 'B 等项目', executor: { provider: 'claude', mode: 'plan' } });
    await drive(svc, roomB, () => roomB.state.relays.at(-1)?.lock.state === 'waiting');
    assert.ok(events(roomB).some(e => e.event === 'lock_waiting'), 'B 写了等锁事件');

    act(svc, roomB, 'task_interrupt', { expect: { relay_id: roomB.state.relays.at(-1)!.id } });
    const relayB = roomB.state.relays.at(-1)!;
    assert.equal(relayB.closed?.outcome, 'interrupted');
    assert.equal(relayB.closed?.reason, '主持人中断');
    // The holder is unaffected: A's lock and task are still running.
    assert.equal(roomA.state.relays.at(-1)!.lock.state, 'held');
    assert.equal(roomA.state.relays.at(-1)!.closed, null);
    await drive(svc, roomA, () => Boolean(roomA.state.relays.at(-1)?.closed), 10000);
    assert.equal(roomA.state.relays.at(-1)!.closed?.outcome, 'completed');
    assert.deepEqual(validateEvents(events(roomA)), []);
    assert.deepEqual(validateEvents(events(roomB)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
