// 0.9 §9.4 (T358): a session compacting out of band refuses input with ActiveTurnNotSteerable while
// Paseo reports it idle. That is busy, not failing: not counted, sent again; only after five minutes
// of it do the usual three failures stop the send.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, events, eventsOf, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { SendError } from '../server/adapter/paseo.ts';
import { openStops } from '../shared/core/context.ts';
import { validateEvents } from '../shared/core/validate.ts';

const NOT_STEERABLE = 'failed to submit turn input: ActiveTurnNotSteerable { turn_kind: Compact }';

/** The first `n` sends to `agentId` fail as busy (fault injection in the test only). */
function busyFor(daemon: FakeDaemon, agentId: () => string, n: number) {
  const send = daemon.send.bind(daemon);
  let left = n;
  daemon.send = async (id, text, messageId) => {
    if (id === agentId() && left > 0) { left--; throw new SendError(NOT_STEERABLE, 'other'); }
    return send(id, text, messageId);
  };
  return () => n - left;
}

test('T358 two NotSteerable refusals, then success: no send_failed stop, delivered once', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '开场');
    const codex = () => room.state.participants[1].agentId!;
    const refused = busyFor(daemon, codex, 2);
    act(svc, room, 'say', { text: '压缩刚结束就问', to: ['p2'] });
    await drive(svc, room, () => idle(room));
    assert.equal(refused(), 2, '前两次发送被拒');
    assert.ok(!openStops(room.state).some(x => x.reason === 'send_failed'), '没有「派活连续失败」');
    const d = Object.values(room.state.dispatches).filter(x => x.participantId === 'p2' && x.kind === 'say').at(-1)!;
    assert.equal(d.phase, 'completed');
    assert.equal(daemon.agents.get(codex())!.sends.filter(m => m === d.messageId).length, 1, '只送达一次');
    assert.equal(eventsOf(room, 'dispatch_accepted').filter(e => e.messageId === d.messageId).length, 1);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T358 busy for more than five minutes: from then on the usual three failures stop the send', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  const realNow = Date.now;
  let shift = 0;
  Date.now = () => realNow() + shift;
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '开场');
    const codex = () => room.state.participants[1].agentId!;
    const refused = busyFor(daemon, codex, 100);
    act(svc, room, 'say', { text: '一直忙', to: ['p2'] });
    await drive(svc, room, () => refused() >= 5);
    assert.ok(!openStops(room.state).some(x => x.reason === 'send_failed'), '五分钟内不计失败');
    shift = 5 * 60_000 + 1000;
    await drive(svc, room, () => openStops(room.state).some(x => x.reason === 'send_failed'));
    assert.ok(refused() >= 8, `之后按普通失败计：${refused()} 次`);
  } finally { Date.now = realNow; await svc.stop(); env.cleanup(); }
});
