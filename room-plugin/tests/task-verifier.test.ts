// T129 (R107/Q4): the default verifier is the first active participant on a different provider;
// T132 (R109/D3): a failed verdict still closes the dispatch as completed, and nothing restarts it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { RoomFixture } from './helpers/room-fixture.ts';
import { act, closedRelay, drive, events, open, service, spec, taskResponder } from './helpers/task.ts';
import { defaultVerifier } from '../shared/core/relay.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('T129 defaultVerifier: different provider first, same provider next, none rejects the dispatch', async () => {
  // [codex, claude] executor codex → p2 (different provider wins).
  const a = new RoomFixture({ participants: [{ provider: 'codex' }, { provider: 'claude' }] });
  assert.equal(defaultVerifier(a.state, 'codex'), 'p2');
  // [codex, codex] executor codex → p1 (same provider is still better than nobody).
  const b = new RoomFixture({ participants: [{ provider: 'codex' }, { provider: 'codex' }] });
  assert.equal(defaultVerifier(b.state, 'codex'), 'p1');
  // No usable participant → null.
  const c = new RoomFixture({ participants: [{ provider: 'claude' }] });
  c.push({ event: 'participant_removed', participant_id: 'p1', agent_id: null, reason: 'test' });
  assert.equal(defaultVerifier(c.state, 'codex'), null);

  // Engine leg: with every participant removed, task_start is refused with 请选验收方.
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    for (const p of room.state.participants) daemon.agents.get(p.agentId!)!.archivedAt = new Date().toISOString();
    await drive(svc, room, () => room.state.participants.every(p => p.removed), 5000);
    const seq = room.state.lastSeq;
    // 0.10 (R403): the default verifier is a session of the dispatch; the host's pick of a discussion participant is refused here.
    assert.throws(() => act(svc, room, 'task_start', { text: '改个字符', executor: { provider: 'codex', mode: 'auto' }, verifier_session: 'participant' }), /请选验收方/);
    assert.equal(room.state.lastSeq, seq, '被拒的派活不写事件');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T132 verdict with failures: completed + verdict {passed:false, failures:2}, and nothing new after close', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ report: '结论：2 项不符\n\n## 用例结果\n- 目标不符\n- 约束不符' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    const relay = await closedRelay(svc, room);
    assert.equal(relay.closed?.outcome, 'completed');
    assert.deepEqual(relay.closed?.verdict, { passed: false, failures: 2 });

    // 0.10 (R403): the dispatch's own verifier session is archived once it closed — the one line allowed after.
    await drive(svc, room, () => room.state.sessionArchives.some(a => a.reason === 'relay_done'));
    const count = room.state.lastSeq;
    const dispatches = Object.keys(room.state.dispatches).length;
    for (let i = 0; i < 20; i++) await svc.tick();
    assert.equal(room.state.lastSeq, count, '关闭后再 tick 不写任何新事件');
    assert.equal(Object.keys(room.state.dispatches).length, dispatches, '没有任何新派活');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
