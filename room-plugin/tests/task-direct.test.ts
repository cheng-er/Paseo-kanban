// T126 (R106–R109): a direct dispatch — no writer — runs start to close on its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, idle, open, seqOf, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('T126 direct dispatch: implement → started → execute → verify → closed, no gates, no stops', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ writeFile: 'relay-test.txt' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const before = room.state.lastSeq;
    act(svc, room, 'task_start', { text: '把 relay-test.txt 改一个字符', executor: { provider: 'codex', mode: 'auto' } });
    const relay = await closedRelay(svc, room);

    const all = events(room).filter(e => e.seq > before);
    const implement = seqOf(all, e => e.event === 'host_message' && e.kind === 'implement');
    const started = seqOf(all, e => e.event === 'relay_started' && e.flow === 'task');
    const lock = seqOf(all, e => e.event === 'lock_acquired');
    const execDispatch = seqOf(all, e => e.event === 'dispatch_queued' && e.relay_step === 'execute');
    const delivery = seqOf(all, e => e.event === 'artifact_written' && e.kind === 'delivery');
    const verifyDispatch = seqOf(all, e => e.event === 'dispatch_queued' && e.relay_step === 'verify');
    const report = seqOf(all, e => e.event === 'artifact_written' && e.kind === 'verify_report');
    const unlock = seqOf(all, e => e.event === 'lock_released');
    const node = seqOf(all, e => e.event === 'relay_node' && e.node === 'closed');
    const closed = seqOf(all, e => e.event === 'relay_closed');
    for (const [name, seq] of Object.entries({ implement, started, lock, execDispatch, delivery, verifyDispatch, report, unlock, node, closed })) assert.ok(seq > 0, `缺事件 ${name}`);
    // R108: the project lock is taken before the execute package is queued; the rest follows in
    // order. 0.7.1 (R137): the durable closed node lands before the lock is released, and
    // relay_closed after that — a crash mid-close re-enters and still frees the lock.
    assert.ok(implement < started && started < lock && lock < execDispatch && execDispatch < delivery && delivery < verifyDispatch && verifyDispatch < report && report < node && node < unlock && unlock < closed);

    assert.ok(!all.some(e => e.event === 'gate_confirmed' || e.event === 'gate_rejected'), '没有任何 gate 事件');
    assert.ok(!all.some(e => e.event === 'stop'), '没有任何停点');
    assert.equal(relay.flow, 'task');
    assert.equal(relay.closed?.outcome, 'completed');
    assert.deepEqual(relay.closed?.verdict, { passed: true, failures: 0 });
    assert.ok(!relay.closed?.reason, 'completed 不带原因');
    assert.equal(relay.lock.state, 'released');
    assert.equal(relay.executorId, 'x1');
    const nodeText = eventsOf(room, 'relay_node').find(e => e.node === 'closed')!.text;
    assert.ok(nodeText.includes('验收通过') && nodeText.includes('Codex') && nodeText.includes('Claude'), `closed 节点正文：${nodeText}`);
    // The implement message is addressed to the executor session.
    const host = eventsOf(room, 'host_message').find(e => e.kind === 'implement')!;
    assert.deepEqual(host.to, ['x1']);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
