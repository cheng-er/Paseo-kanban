// T133 (R109): a reply without the required block closes the dispatch as failed — the lock is
// released and no further step is queued.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, open, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('T133 executor reply without 交付说明: failed, lock released, no verify dispatch', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delivery: undefined, extra: (_a, text) => /派活 \d+ · 执行】/.test(text) ? { reply: '我改完了但忘了写块' } : null });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    const relay = await closedRelay(svc, room);
    assert.equal(relay.closed?.outcome, 'failed');
    assert.match(relay.closed?.reason ?? '', /交付说明/);
    assert.equal(relay.lock.state, 'released');
    assert.ok(!events(room).some(e => e.event === 'dispatch_queued' && e.relay_step === 'verify'), '没有验收派活');
    assert.ok(events(room).some(e => e.event === 'lock_released'));
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T133 writer reply without 任务说明: failed, no execute dispatch', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => /派活 \d+ · 写任务说明】/.test(text) ? { reply: '想了想没写出来' } : null });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', writer: 'p1', executor: { provider: 'codex', mode: 'auto' } });
    const relay = await closedRelay(svc, room);
    assert.equal(relay.closed?.outcome, 'failed');
    assert.match(relay.closed?.reason ?? '', /任务说明/);
    assert.ok(!events(room).some(e => e.event === 'dispatch_queued' && e.relay_step === 'execute'), '没有执行派活');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
