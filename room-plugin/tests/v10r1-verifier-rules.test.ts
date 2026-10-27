// T423 (r1 W4): a discussion participant verifying gets the verifier requirements once per session
// generation (role_rules 'verifier'), like the writer: again after 「重给开场信息」, after its CLI
// compacted, and in a new session — otherwise only the one line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { VERIFY_AGAIN } from '../shared/core/relay.ts';
import { validateEvents } from '../shared/core/validate.ts';

const RULE = '独立重跑能验证交付的用例';
type RoomArg = Parameters<typeof eventsOf>[0];
const sentVerify = (room: RoomArg) => eventsOf(room, 'dispatch_queued').filter(e => e.relay_step === 'verify' && eventsOf(room, 'dispatch_accepted').some(a => a.messageId === e.messageId));

test('T423 participant verifier: requirements once per session generation, again after regive, compaction and a new session', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const base = taskResponder();
  daemon.responder = (agent, text, messageId) => {
    const turn = base(agent, text, messageId);
    return text.includes('COMPACT-ME') ? { ...turn, compaction: { trigger: 'auto' as const, preTokens: 150000 } } : turn;
  };
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const dispatch = async (n: number) => {
      act(svc, room, 'task_start', { text: `第 ${n} 次 W4`, executor: { provider: 'codex', mode: 'auto' }, verifier_session: 'participant', verifier: 'p1' });
      await closedRelay(svc, room);
      return sentVerify(room).at(-1)!;
    };
    type Pkg = { text: string; context?: { role_rules?: string | null } | null };
    const has = (pkg: Pkg) => pkg.text.includes(RULE) && pkg.context?.role_rules === 'verifier';
    const line = (pkg: Pkg) => !pkg.text.includes(RULE) && !pkg.context?.role_rules && pkg.text.includes(VERIFY_AGAIN);

    assert.ok(has(await dispatch(1)), '第一次：给验收要求并记下');
    assert.ok(line(await dispatch(2)), '同一会话第二次：只一句');

    act(svc, room, 'regive_intro', { participant_id: 'p1' });
    assert.ok(has(await dispatch(3)), '主持人点了重给：再给一次');
    assert.ok(line(await dispatch(4)), '之后又只一句');

    act(svc, room, 'say', { to: ['p1'], text: 'COMPACT-ME 随便说一句' });
    await drive(svc, room, () => idle(room));
    assert.equal(room.state.participants[0].compactions.length, 1, 'p1 的会话压缩过');
    assert.ok(has(await dispatch(5)), 'CLI 压缩过：再给一次');

    const before = room.state.participants[0].agentId;
    daemon.restart();
    const sixth = await dispatch(6);
    assert.notEqual(room.state.participants[0].agentId, before, '换了新会话');
    assert.equal(sixth.agent_id, room.state.participants[0].agentId, '发给了新会话');
    assert.ok(has(sixth), '新会话：再给一次');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
