// T141 (R109/R111): finish/abandon with an open dispatch needs the end_relay acknowledgement;
// with it, the dispatch ends and the room closes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, events, open, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('T141 finish needs end_relay for an open dispatch; with it the task ends and the room closes', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 2000 });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'accepted'));
    assert.throws(() => act(svc, room, 'finish', { note: '收工' }), /派活 1 还没结束/, '不带 end_relay 要拒绝');
    act(svc, room, 'finish', { note: '收工', end_relay: true });
    await drive(svc, room, () => Boolean(room.state.closed), 10000);
    const relay = room.state.relays.at(-1)!;
    assert.equal(relay.closed?.outcome, 'ended');
    assert.equal(relay.closed?.reason, '房间结束');
    assert.equal(relay.lock.state, 'released');
    assert.equal(room.state.closed?.outcome, 'finished');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T141 abandon with an open dispatch ends the task as 房间放弃 and closes the room', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 2000 });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'accepted'));
    act(svc, room, 'abandon');
    await drive(svc, room, () => Boolean(room.state.closed), 10000);
    const relay = room.state.relays.at(-1)!;
    assert.equal(relay.closed?.outcome, 'ended');
    assert.equal(relay.closed?.reason, '房间放弃');
    assert.equal(room.state.closed?.outcome, 'abandoned');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
