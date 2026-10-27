// 0.8 (R202 / T301): room creation carries model+thinking to the spec, the record and the
// daemon; the live list validates, and an unavailable list lets the room through unchecked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, eventsOf, service, spec } from './helpers/task.ts';
import { participant } from '../shared/core/state.ts';

test('T301: creation passes model+thinking to the spec, the created event and the session', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  const s = spec(env.project, {
    participants: [
      { provider: 'claude', model: 'fable-5.1', mode: 'plan', thinking: 'ultra' },
      { provider: 'codex', model: 'gpt-6-astra', mode: 'auto', thinking: 'high' },
    ],
    recorder: { provider: 'claude', model: 'haiku-5', mode: 'plan', thinking: null },
  });
  const checks = await svc.checkCreateConfig(s);
  const room = svc.createRoom(s, checks);

  const created = eventsOf(room, 'room_created')[0];
  assert.equal(created.participants[0].thinking, 'ultra');
  assert.equal(created.participants[1].thinking, 'high');
  assert.equal(created.recorder?.thinking, null);
  assert.equal(created.participants[0].unchecked ?? false, false);
  assert.deepEqual(participant(room.state, 'p1')!.configExpected, { model: 'fable-5.1', thinking: 'ultra', mode: 'plan' });
  assert.equal(participant(room.state, 'p1')!.configUnchecked, false);

  act(svc, room, 'start', { text: '题目：报出你的配置' });
  await drive(svc, room, () => Boolean(participant(room.state, 'p1')!.agentId && participant(room.state, 'p2')!.agentId));

  const createdEvents = eventsOf(room, 'participant_created');
  const p1 = createdEvents.find(e => e.participant_id === 'p1')!;
  assert.equal(p1.model, 'fable-5.1');
  assert.equal(p1.thinking, 'ultra');
  const agent = daemon.agents.get(p1.agent_id!)!;
  assert.equal(agent.model, 'fable-5.1');
  assert.equal(agent.thinking, 'ultra', 'session was created with the thinking strength');
  // The recorder session is created lazily at its first summary — same createParticipant path.
  assert.deepEqual(participant(room.state, 'recorder')!.configExpected, { model: 'haiku-5', thinking: null, mode: 'plan' });
  env.cleanup();
});

test('T301: a fetched list refuses an unknown model and an unsupported strength', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  const badModel = spec(env.project, { participants: [{ provider: 'claude', model: 'not-a-model', mode: 'plan', thinking: null }, { provider: 'codex', model: null, mode: 'auto' }] });
  await assert.rejects(() => svc.checkCreateConfig(badModel), /模型 not-a-model 不在 Claude 的清单里/);

  const badThinking = spec(env.project, { participants: [{ provider: 'claude', model: 'fable-5.1', mode: 'plan', thinking: 'not-a-strength' }, { provider: 'codex', model: null, mode: 'auto' }] });
  await assert.rejects(() => svc.checkCreateConfig(badThinking), /思考强度 not-a-strength 不在模型 Fable 5.1 的可选项里/);

  const noStrength = spec(env.project, { participants: [{ provider: 'claude', model: 'haiku-5', mode: 'plan', thinking: 'high' }, { provider: 'codex', model: null, mode: 'auto' }] });
  await assert.rejects(() => svc.checkCreateConfig(noStrength), /模型 Haiku 5 不能调思考强度/);
  env.cleanup();
});

test('T301: an unavailable list allows creation and marks the config unchecked', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.modelLists.claude = { provider: 'claude', models: null, error: 'provider offline' };
  const svc = service(daemon);
  const s = spec(env.project, {
    participants: [
      { provider: 'claude', model: 'anything', mode: 'plan', thinking: 'anything' },
      { provider: 'codex', model: 'gpt-6-astra', mode: 'auto', thinking: 'high' },
    ],
  });
  const checks = await svc.checkCreateConfig(s);
  assert.equal(checks.get('p1')!.unchecked, true);
  assert.equal(checks.get('p2')!.unchecked, false, 'codex list fetched fine');
  const room = svc.createRoom(s, checks);
  assert.equal(eventsOf(room, 'room_created')[0].participants[0].unchecked, true);
  assert.equal(participant(room.state, 'p1')!.configUnchecked, true);
  assert.equal(participant(room.state, 'p2')!.configUnchecked, false);
  env.cleanup();
});
