// T426 (r1 U3): how the room names people in its sentences — 「由 Claude · 参与者甲 验收」 in the
// verifier menu; asking a dispatch's own verifier session gives 「X 是派活 N 的验收会话，不参与讨论」;
// two sessions with one name are told apart by 「（参与者甲）」 in the reason sentence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { participantName, sayBlocker } from '../shared/core/context.ts';
import { participantPickLabel } from '../shared/core/view.ts';

test('T426 the pick label is spaced like every other 「 · 」', () => {
  assert.equal(participantPickLabel({ label: 'Claude', alias: '甲' }), 'Claude · 参与者甲');
  assert.equal(participantPickLabel({ label: 'Codex', alias: null }), 'Codex');
  assert.equal(participantPickLabel(null), null);
});

test('T426 naming the dispatch\'s own verifier session: 「是派活 N 的验收会话，不参与讨论」', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 400 });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    const expected = 'Claude 是派活 1 的验收会话，不参与讨论';
    assert.equal(sayBlocker(room.state, 'v1', false), expected);
    assert.throws(() => act(svc, room, 'say', { to: ['v1'], text: '直接问验收会话' }), (e: Error) => e.message === expected);
    assert.equal(sayBlocker(room.state, 'x1', false), 'Codex 是派活的执行方，不参与讨论');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T426 two participants with one name: the reason sentence carries 「参与者甲」 / 「参与者乙」', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 400 });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { participants: [{ provider: 'claude', model: null, mode: 'plan', label: '设计' }, { provider: 'codex', model: null, mode: 'auto', label: '设计' }] }));
    act(svc, room, 'start', { text: '题目' });
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.phase === 'accepted'));
    assert.equal(participantName(room.state, 'p1'), '设计（参与者甲）');
    assert.equal(participantName(room.state, 'p2'), '设计（参与者乙）');
    assert.match(sayBlocker(room.state, 'p1', false) ?? '', /^设计（参与者甲） /);
    assert.match(sayBlocker(room.state, 'p2', false) ?? '', /^设计（参与者乙） /);
    await drive(svc, room, () => idle(room));
    // A unique name stays as it is.
    const room2 = svc.createRoom(spec(env.project, { shortName: 'room-test-names2' }));
    assert.equal(participantName(room2.state, 'p1'), 'Claude');
  } finally { await svc.stop(); env.cleanup(); }
});
