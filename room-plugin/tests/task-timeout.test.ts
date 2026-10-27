// T136 (R109): a turn over its single-round limit is interrupted, then the dispatch closes as
// interrupted with 「超过单轮时限」.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, open, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('T136 executor turn over the single-round limit: interrupt then interrupted「超过单轮时限」', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  // The turn stays running until released — the single-round limit must be what ends it.
  let writeGate!: () => void;
  const writeBarrier = new Promise<void>(resolve => { writeGate = resolve; });
  daemon.responder = taskResponder({ gate: writeBarrier });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { guards: { implement_turn_minutes: 0.001 } }));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'accepted'));
    const exec = Object.values(room.state.dispatches).find(d => d.relayStep === 'execute')!;
    const relay = await closedRelay(svc, room);
    const all = events(room);
    assert.ok(all.some(e => e.event === 'interrupt_requested' && e.messageId === exec.messageId && e.reason === '单轮超时'), '先请求中断');
    assert.equal(relay.closed?.outcome, 'interrupted');
    assert.match(relay.closed?.reason ?? '', /超过单轮时限/);
    assert.equal(relay.lock.state, 'released');
    assert.deepEqual(validateEvents(all), []);
  } finally { writeGate(); await svc.stop(); env.cleanup(); }
});
