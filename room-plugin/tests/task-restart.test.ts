// T137 (R109): ① a daemon restart mid-turn ends the dispatch as interrupted;
// ② a queued-but-undelivered verify package survives a plugin reload and finishes normally.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, open, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { participant } from '../shared/core/state.ts';

test('T137a daemon restart during execution: interrupted「守护进程重启，回合中断」', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 8000 });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'accepted'));
    daemon.restart();
    const relay = await closedRelay(svc, room);
    assert.equal(relay.closed?.outcome, 'interrupted');
    assert.match(relay.closed?.reason ?? '', /守护进程重启，回合中断/);
    assert.equal(relay.lock.state, 'released');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T137b reload with a queued verify package: it is delivered and the task completes', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ writeFile: 'relay-test.txt' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    // Drive until the delivery is on disk and the verify package is queued — but not yet sent.
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.relayStep === 'verify' && d.phase === 'queued'));
    const verifyDispatch = Object.values(room.state.dispatches).find(d => d.relayStep === 'verify')!;
    assert.equal(verifyDispatch.phase, 'queued', '验收派活排队未发');
    // 0.10 (R403): the verifier is the dispatch's own session — it is created when its package goes out.
    const agentSends = (r: typeof room) => { const id = participant(r.state, r.state.relays[0].verifier)?.agentId; return id ? daemon.agents.get(id)!.sends : []; };
    assert.ok(!agentSends(room).includes(verifyDispatch.messageId), '验收包还没送达');
    await svc.stop();

    // A fresh RoomService over the same store picks up exactly where the record left off.
    const svc2 = service(daemon);
    try {
      svc2.start();
      const room2 = svc2.store.rooms.get(room.id)!;
      await drive(svc2, room2, () => Boolean(room2.state.relays.at(-1)?.closed), 15000);
      const relay = room2.state.relays.at(-1)!;
      assert.equal(relay.closed?.outcome, 'completed');
      assert.ok(agentSends(room2).includes(verifyDispatch.messageId), '排队中的验收包照常送达');
      assert.ok(events(room).some(e => e.event === 'artifact_written' && e.kind === 'verify_report'));
      assert.deepEqual(validateEvents(events(room)), []);
    } finally { await svc2.stop(); }
  } finally { env.cleanup(); }
});
