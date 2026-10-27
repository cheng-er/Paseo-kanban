// 0.8 (R204 / T308): task_start carries thinking into the executor spec and the session;
// reuse matches provider+model+mode+thinking; the live-list check is the third place (§8).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, idle, open, rid, service, spec, taskResponder } from './helpers/task.ts';
import { participant } from '../shared/core/state.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { Room } from '../server/store.ts';
import type { RoomService } from '../server/engine.ts';

/** 0.10 (R403): a dispatch's own verifier session sits next to the executors — pick the executor. */
const executor = (room: Room) => room.state.executors.filter(p => p.role === 'executor').at(-1)!;
const startTask = async (svc: RoomService, room: Room, exec: { provider: string; model?: string | null; mode: string | null; thinking?: string | null }, text = '把文件改一个字符') =>
  svc.actTaskStart(room, { text, executor: { provider: exec.provider, model: exec.model ?? null, mode: exec.mode, thinking: exec.thinking ?? null } }, rid());

test('T308 task_start carries thinking into the spec, the session and the dispatch', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    await startTask(svc, room, { provider: 'codex', model: 'gpt-6-astra', mode: 'auto', thinking: 'high' });
    const relay = await closedRelay(svc, room);

    const started = eventsOf(room, 'relay_started')[0];
    assert.equal(started.executor.thinking, 'high');
    assert.equal(started.executor.unchecked ?? false, false);
    const x = executor(room);
    assert.equal(x.participant_id, 'x1');
    assert.deepEqual(x.configExpected, { model: 'gpt-6-astra', thinking: 'high', mode: 'auto' });
    const agent = daemon.agents.get(x.agentId!)!;
    assert.equal(agent.thinking, 'high', 'the executor session was created with the strength');
    const queued = eventsOf(room, 'dispatch_queued').find(e => e.relay_step === 'execute')!;
    assert.equal(queued.thinking, 'high');
    assert.equal(queued.model, 'gpt-6-astra');
    assert.ok(relay.closed, 'the task relay completed');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T308 reuse matches thinking: the same spec reuses, a different strength opens a new session', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    await startTask(svc, room, { provider: 'codex', mode: 'auto', thinking: 'high' });
    await closedRelay(svc, room);
    const first = room.state.executors[0];
    const firstAgent = first.agentId!;

    // Same spec → reused: same participant id and session, reused_from points at relay 1.
    await startTask(svc, room, { provider: 'codex', mode: 'auto', thinking: 'high' }, '再改一个字符');
    await closedRelay(svc, room);
    assert.equal(room.state.executors.filter(p => p.role === 'executor').length, 1, 'no new executor participant for the same spec');
    const reused = eventsOf(room, 'relay_started')[1];
    assert.equal(reused.executor.participant_id, first.participant_id);
    assert.equal(reused.executor.reused_from, 'r1');
    assert.equal(reused.executor.thinking, 'high');
    assert.equal(participant(room.state, first.participant_id)!.agentId, firstAgent, 'the same session was reused');

    // A different strength → a new executor session.
    await startTask(svc, room, { provider: 'codex', mode: 'auto', thinking: 'low' }, '换个强度再改');
    await closedRelay(svc, room);
    const third = eventsOf(room, 'relay_started')[2];
    assert.equal(third.executor.participant_id, 'x3');
    assert.equal(third.executor.reused_from ?? null, null);
    assert.equal(third.executor.thinking, 'low');
    const newAgent = room.state.executors.filter(p => p.role === 'executor').at(-1)!.agentId!;
    assert.notEqual(newAgent, firstAgent);
    assert.equal(daemon.agents.get(newAgent)!.thinking, 'low');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T308 the live list refuses a bad executor config; an unavailable list passes unchecked', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    await assert.rejects(
      () => startTask(svc, room, { provider: 'codex', model: 'gpt-6-astra', mode: 'auto', thinking: 'ultra' }),
      /执行方：思考强度 ultra 不在模型 GPT-6 Astra 的可选项里/,
    );
    await assert.rejects(
      () => startTask(svc, room, { provider: 'codex', model: 'not-a-model', mode: 'auto' }),
      /执行方：模型 not-a-model 不在 Codex 的清单里/,
    );
    assert.equal(eventsOf(room, 'relay_started').length, 0, 'refused before any event lands');

    daemon.modelLists.codex = { provider: 'codex', models: null, error: 'provider offline' };
    await startTask(svc, room, { provider: 'codex', model: 'anything', mode: 'auto', thinking: 'whatever' });
    const started = eventsOf(room, 'relay_started')[0];
    assert.equal(started.executor.unchecked, true, 'the unchecked flag lands on the executor spec');
    assert.equal(started.executor.thinking, 'whatever');
    await closedRelay(svc, room);
    assert.equal(room.state.executors[0].configUnchecked, true);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
