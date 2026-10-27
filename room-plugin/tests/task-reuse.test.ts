// T130 (R107/Q1): a second dispatch to the same provider/model/mode reuses the executor session;
// `new_session: true` builds a fresh one. T131 (R107): one open dispatch at a time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, idle, open, seqOf, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';

const EXEC = { provider: 'codex', mode: 'auto' };

test('T130 executor session reuse and new_session', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);

    act(svc, room, 'task_start', { text: '第一次：改一个字符', executor: EXEC });
    const first = await closedRelay(svc, room);
    assert.equal(first.executorId, 'x1');
    const agent1 = room.state.executors.find(p => p.participant_id === 'x1')!.agentId!;
    const created1 = events(room).filter(e => e.event === 'participant_created').length;

    // Same provider/model/mode → the same session is reused: x1 again, reused_from r1, no new participant.
    act(svc, room, 'task_start', { text: '第二次：再改一个字符', executor: EXEC });
    const second = await closedRelay(svc, room);
    const started2 = eventsOf(room, 'relay_started').find(e => e.relay_id === 'r2')!;
    assert.equal(second.executorId, 'x1');
    assert.equal(started2.executor.participant_id, 'x1');
    assert.equal(started2.executor.reused_from, 'r1');
    // 0.10 (R403): each dispatch's own verifier session is new; the executor's is not.
    const executorCreated = () => events(room).filter(e => e.event === 'participant_created' && e.role === 'executor').length;
    assert.equal(executorCreated(), 1, '沿用不写新的执行方 participant_created');
    // The package went to the same agent session.
    const exec2 = eventsOf(room, 'dispatch_queued').find(e => e.relay_id === 'r2' && e.relay_step === 'execute')!;
    assert.equal(exec2.agent_id, agent1);
    assert.ok(daemon.agents.get(agent1)!.sends.includes(exec2.messageId), '同一个会话收到了第二个包');

    // new_session: true builds a fresh executor session.
    act(svc, room, 'task_start', { text: '第三次：新会话', executor: { ...EXEC }, new_session: true });
    const third = await closedRelay(svc, room);
    const started3 = eventsOf(room, 'relay_started').find(e => e.relay_id === 'r3')!;
    assert.equal(started3.executor.participant_id, 'x3');
    assert.equal(started3.executor.reused_from, null);
    assert.equal(executorCreated(), 2, '新会话写了执行方 participant_created');
    void created1;
    assert.equal(third.executorId, 'x3');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T131 one open dispatch at a time: a second task_start is refused and writes nothing', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 2000 });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '第一次派活', executor: EXEC });
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'accepted'));
    const seq = room.state.lastSeq;
    assert.throws(() => act(svc, room, 'task_start', { text: '第二次派活', executor: EXEC }), /只能有一次派活|还没结束/);
    assert.equal(room.state.lastSeq, seq, '被拒的派活不写事件');
  } finally { await svc.stop(); env.cleanup(); }
});
