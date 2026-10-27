// 0.8 (R203 / T302–T307): the participant_config action — durable intent, alignment right
// before the next message, stale/busy rejection, apply-failure stops with retry/revert,
// restart windows between the two writes, and the closed/archived old-config turn (S7b).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome, until } from './helpers/fake.ts';
import { act, drive, events, eventsOf, idle, open, rid, seqOf, service, spec } from './helpers/task.ts';
import type { Room } from '../server/store.ts';
import type { RoomService } from '../server/engine.ts';
import { configAt, configEquals, isOpenPhase, participant } from '../shared/core/state.ts';
import { openStops } from '../shared/core/context.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { SessionConfig } from '../shared/core/record.ts';

const expectOf = (room: Room, pid: string): SessionConfig => ({ ...participant(room.state, pid)!.configExpected });
const cfg = (room: Room, pid: string, next: Partial<SessionConfig>) => svc_cfg(room, pid, { model: null, thinking: null, mode: null, ...next });
// A full participant_config payload: the given values plus the current expectation as `expect`.
const svc_cfg = (room: Room, pid: string, next: SessionConfig) => ({ participant_id: pid, ...next, expect: expectOf(room, pid) });
const lastSeqOf = (room: Room, pick: (e: ReturnType<typeof events>[number]) => boolean) => [...events(room)].reverse().find(pick)?.seq ?? -1;
const appliedSeqs = (room: Room) => eventsOf(room, 'participant_config_applied').map(e => e.seq);
const stopSeq = (room: Room, reason: string) => openStops(room.state).find(s => s.reason === reason)!.seq;
/** Force the next tick to refresh the agents list (the daemon changed behind its back). */
const staleLive = (svc: RoomService) => { (svc as unknown as { liveAt: number }).liveAt = 0; };

test('T302 a config change is intent-only until the next question, which aligns first', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const agentId = participant(room.state, 'p1')!.agentId!;
    const changeSeq = (await svc.actConfig(room, cfg(room, 'p1', { model: 'fable-5.1', thinking: 'ultra', mode: 'acceptEdits' }), rid())).seq;
    assert.equal(eventsOf(room, 'participant_config_changed').length, 1);
    assert.equal(eventsOf(room, 'participant_config_applied').length, 0, 'the action writes intent only — Paseo not touched');
    assert.equal(daemon.applyCalls.length, 0);

    act(svc, room, 'say', { to: ['p1'], text: '第二问', mode: 'none' });
    await drive(svc, room, () => idle(room));
    const applied = eventsOf(room, 'participant_config_applied')[0];
    assert.ok(applied.seq > changeSeq && applied.seq < lastSeqOf(room, e => e.event === 'dispatch_accepted'), 'applied lands between changed and the send');
    assert.deepEqual({ model: applied.model, thinking: applied.thinking, mode: applied.mode }, { model: 'fable-5.1', thinking: 'ultra', mode: 'acceptEdits' });
    assert.equal(daemon.applyCalls.length, 1, 'aligned exactly once');
    const agent = daemon.agents.get(agentId)!;
    assert.equal(agent.model, 'fable-5.1');
    assert.equal(agent.thinking, 'ultra');
    assert.equal(agent.mode, 'acceptEdits');
    const p1 = participant(room.state, 'p1')!;
    assert.ok(configEquals(p1.configExpected, p1.configApplied));
    assert.equal(p1.write, 'direct', 'acceptEdits capability landed with the applied event');
    const reply = room.state.replies.at(-1)!;
    assert.deepEqual(configAt(p1, reply.seq), { model: 'fable-5.1', thinking: 'ultra', mode: 'acceptEdits' }, 'the reply carries the config it ran under');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T303 changing while it answers is refused; after the answer it succeeds', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = (_a, text) => (text.includes('慢问') ? { reply: '慢答', delayMs: 200 } : { reply: 'ok' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'say', { to: ['p1'], text: '慢问', mode: 'none' });
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => isOpenPhase(d.phase)));
    await assert.rejects(
      () => svc.actConfig(room, cfg(room, 'p1', { thinking: 'low' }), rid()),
      /它正在回答，答完再改/,
    );
    assert.equal(eventsOf(room, 'participant_config_changed').length, 0, 'nothing was written');
    await drive(svc, room, () => idle(room));
    await svc.actConfig(room, cfg(room, 'p1', { thinking: 'low' }), rid());
    assert.equal(eventsOf(room, 'participant_config_changed').length, 1, 'after the answer the same change lands');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T303b a null model is applied as the resolved default id — validation and apply see the same model', async () => {
  // S8b: applyAgentConfig(modelId:null) resets the session to the 'default' alias whose thinking
  // set is narrower than the named default's (off is missing there). The engine resolves 跟随默认
  // to the list's defaultModel at align time, so an option that passed the list check also applies.
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const agentId = participant(room.state, 'p1')!.agentId!;
    await svc.actConfig(room, cfg(room, 'p1', { thinking: 'low' }), rid());
    act(svc, room, 'say', { to: ['p1'], text: '第二问', mode: 'none' });
    await drive(svc, room, () => idle(room));
    assert.equal(daemon.applyCalls.length, 1);
    assert.equal(daemon.applyCalls[0].config.model, 'fable-5.1', 'the alias is never sent — the concrete default goes instead');
    assert.equal(daemon.applyCalls[0].config.thinking, 'low');
    assert.equal(daemon.agents.get(agentId)!.model, 'fable-5.1');
    const applied = eventsOf(room, 'participant_config_applied')[0];
    assert.deepEqual({ model: applied.model, thinking: applied.thinking, mode: applied.mode }, { model: null, thinking: 'low', mode: 'plan' }, 'the applied event records the expectation, not the resolved id');
    assert.deepEqual(participant(room.state, 'p1')!.configExpected, { model: null, thinking: 'low', mode: 'plan' });
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T304 a stale expect is refused and writes nothing; a bad mode/model is refused too', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    await assert.rejects(
      () => svc.actConfig(room, { participant_id: 'p1', model: 'fable-5.1', thinking: 'low', mode: 'plan', expect: { model: 'zzz', thinking: 'low', mode: 'plan' } }, rid()),
      /配置已经变过了/,
    );
    await assert.rejects(
      () => svc.actConfig(room, cfg(room, 'p1', { mode: 'not-a-mode' }), rid()),
      /权限 not-a-mode 不在 Claude 的能力表里/,
    );
    await assert.rejects(
      () => svc.actConfig(room, cfg(room, 'p1', { model: 'not-a-model' }), rid()),
      /模型 not-a-model 不在 Claude 的清单里/,
    );
    await assert.rejects(
      () => svc.actConfig(room, { participant_id: 'p9', model: null, thinking: 'low', mode: 'plan', expect: { model: null, thinking: null, mode: 'plan' } }, rid()),
      /请选择参与者/,
    );
    assert.equal(eventsOf(room, 'participant_config_changed').length, 0);
    // An unavailable list lets the change through, marked unchecked.
    daemon.modelLists.claude = { provider: 'claude', models: null, error: 'provider offline' };
    await svc.actConfig(room, cfg(room, 'p1', { model: 'anything', thinking: 'anything' }), rid());
    const changed = eventsOf(room, 'participant_config_changed').at(-1)!;
    assert.equal(changed.unchecked, true, 'the intent carries unchecked when the list could not be fetched');
    assert.equal(participant(room.state, 'p1')!.configUnchecked, true);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T305 an apply failure blocks only this participant; retry and revert are the two ways out', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const agentId = participant(room.state, 'p1')!.agentId!;
    const sendsBefore = daemon.agents.get(agentId)!.sends.length;

    daemon.applyConfigErrors.set('*', 'mode not supported');
    const changeSeq = (await svc.actConfig(room, cfg(room, 'p1', { model: 'fable-5.1', thinking: 'ultra', mode: 'acceptEdits' }), rid())).seq;
    act(svc, room, 'say', { to: ['p1'], text: '第三问', mode: 'none' });
    await drive(svc, room, () => openStops(room.state).some(s => s.reason === 'config_apply_failed'));
    assert.equal(daemon.agents.get(agentId)!.sends.length, sendsBefore, 'the message was NOT sent');
    assert.equal(eventsOf(room, 'participant_config_applied').length, 0, 'no applied line on failure');
    const queued = Object.values(room.state.dispatches).find(d => d.seq > changeSeq)!;
    assert.equal(queued.phase, 'queued', 'the dispatch stays queued behind the stop');

    // The stop blocks only this participant — p2 keeps answering.
    const p2Agent = participant(room.state, 'p2')!.agentId!;
    const p2Sends = daemon.agents.get(p2Agent)!.sends.length;
    act(svc, room, 'say', { to: ['p2'], text: '问p2', mode: 'none' });
    // p1's queued dispatch keeps idle() false — wait on the p2 send + its reply instead.
    await drive(svc, room, () => daemon.agents.get(p2Agent)!.sends.length > p2Sends && room.state.replies.some(r => r.participantId === 'p2' && r.seq > changeSeq));

    // Retry re-applies all three fields once, then the queued message goes out.
    daemon.applyConfigErrors.clear();
    act(svc, room, 'config_apply_retry', { stop_seq: stopSeq(room, 'config_apply_failed') });
    await drive(svc, room, () => idle(room) && eventsOf(room, 'participant_config_applied').length === 1);
    assert.equal(daemon.applyCalls.length, 1);
    assert.deepEqual(daemon.applyCalls[0].config, { model: 'fable-5.1', thinking: 'ultra', mode: 'acceptEdits' });
    assert.ok(appliedSeqs(room)[0] < lastSeqOf(room, e => e.event === 'dispatch_accepted'), 'applied before the retried send');

    // A second failure + revert: the expectation returns to the last applied config and the
    // still-queued question goes out — without any Paseo call at all.
    daemon.applyConfigErrors.set('*', 'still bad');
    await svc.actConfig(room, cfg(room, 'p1', { model: 'haiku-5', thinking: null, mode: 'plan' }), rid());
    act(svc, room, 'say', { to: ['p1'], text: '第四问', mode: 'none' });
    await drive(svc, room, () => openStops(room.state).some(s => s.reason === 'config_apply_failed'));
    const callsBeforeRevert = daemon.applyCalls.length;
    act(svc, room, 'config_apply_revert', { stop_seq: stopSeq(room, 'config_apply_failed') });
    assert.equal(daemon.applyCalls.length, callsBeforeRevert, 'revert never calls Paseo');
    assert.deepEqual(participant(room.state, 'p1')!.configExpected, { model: 'fable-5.1', thinking: 'ultra', mode: 'acceptEdits' }, 'expectation restored to the last applied config');
    const reverted = eventsOf(room, 'participant_config_changed').at(-1)!;
    assert.deepEqual(reverted.previous, { model: 'haiku-5', thinking: null, mode: 'plan' }, 'the failed intent is what previous records');
    await drive(svc, room, () => idle(room) && room.state.replies.some(r => r.participantId === 'p1' && r.seq > reverted.seq));
    assert.equal(daemon.applyCalls.length, callsBeforeRevert, 'the restored config needs no apply — the queued question went straight out');
    assert.deepEqual(configAt(participant(room.state, 'p1')!, room.state.replies.at(-1)!.seq), { model: 'fable-5.1', thinking: 'ultra', mode: 'acceptEdits' });
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T306 restart between the two writes: changed without applied aligns once; applied without send does not re-apply', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  let svc2: RoomService | undefined;
  let svc3: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    await svc.actConfig(room, cfg(room, 'p1', { model: 'fable-5.1', thinking: 'ultra', mode: 'acceptEdits' }), rid());
    await svc.stop();

    // ① changed is durable, applied never landed — the next question aligns exactly once.
    svc2 = service(daemon);
    svc2.start();
    const room2 = svc2.store.rooms.get(room.id)!;
    act(svc2, room2, 'say', { to: ['p1'], text: '重启后第一问', mode: 'none' });
    await drive(svc2, room2, () => idle(room2));
    assert.equal(daemon.applyCalls.length, 1, 'aligned exactly once across the restart');
    assert.equal(eventsOf(room2, 'participant_config_applied').length, 1);
    assert.ok(configEquals(participant(room2.state, 'p1')!.configExpected, participant(room2.state, 'p1')!.configApplied));

    // ② applied is durable, the send then failed — after a restart the message resends without re-applying.
    daemon.injected.set('*', 'agent_request_outcome_unknown');
    await svc2.actConfig(room2, cfg(room2, 'p1', { model: 'haiku-5', thinking: null, mode: 'plan' }), rid());
    act(svc2, room2, 'say', { to: ['p1'], text: '发送会失败的一问', mode: 'none' });
    await drive(svc2, room2, () => openStops(room2.state).some(s => s.reason === 'outcome_unknown'));
    assert.equal(eventsOf(room2, 'participant_config_applied').length, 2, 'applied landed before the failed send');
    const callsBefore = daemon.applyCalls.length;
    await svc2.stop();

    svc3 = service(daemon);
    svc3.start();
    const room3 = svc3.store.rooms.get(room.id)!;
    daemon.injected.clear();
    act(svc3, room3, 'resend_same', { stop_seq: stopSeq(room3, 'outcome_unknown') });
    await drive(svc3, room3, () => idle(room3));
    assert.equal(daemon.applyCalls.length, callsBefore, 'no re-apply — the record already holds applied');
    assert.ok(room3.state.replies.some(r => r.participantId === 'p1'), 'the resent question answered');
    assert.deepEqual(validateEvents(events(room3)), []);
  } finally { await svc.stop(); await svc2?.stop(); await svc3?.stop(); env.cleanup(); }
});

test('T307 a closed session answers once under the old config, then aligns (S7b); an archived one the same', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    // p2 is codex: a closed session resumes natively (claude would be rebuilt instead).
    const p2 = () => participant(room.state, 'p2')!;
    const agentId = p2().agentId!;
    const oldCfg = expectOf(room, 'p2');
    const sendsBefore = daemon.agents.get(agentId)!.sends.length;

    await svc.actConfig(room, cfg(room, 'p2', { model: 'gpt-6-astra', thinking: 'high', mode: 'full-access' }), rid());
    daemon.restart();
    staleLive(svc);
    await svc.tick();
    assert.equal(p2().closedObserved, true, 'the close was observed');

    act(svc, room, 'say', { to: ['p2'], text: '会话已关后的第一问', mode: 'none' });
    await drive(svc, room, () => idle(room) && eventsOf(room, 'participant_config_applied').length === 1);
    const evs = events(room);
    const acceptedSeq = lastSeqOf(room, e => e.event === 'dispatch_accepted' && e.participant_id === 'p2');
    const completedSeq = lastSeqOf(room, e => e.event === 'turn_completed' && e.participant_id === 'p2');
    const appliedSeq = appliedSeqs(room)[0];
    assert.ok(acceptedSeq > 0 && acceptedSeq < completedSeq && completedSeq < appliedSeq, 'send first, turn under the old config, align after');
    assert.equal(daemon.agents.get(agentId)!.sends.length, sendsBefore + 1, 'no extra wake-up message');
    const reply = room.state.replies.at(-1)!;
    assert.deepEqual(configAt(p2(), reply.seq), oldCfg, 'this answer ran under the old config');
    assert.deepEqual(daemon.applyCalls[0].config, { model: 'gpt-6-astra', thinking: 'high', mode: 'full-access' });

    // The next question uses the new config with no further apply.
    act(svc, room, 'say', { to: ['p2'], text: '第二问用新配置', mode: 'none' });
    await drive(svc, room, () => idle(room) && room.state.replies.length >= 2);
    assert.equal(daemon.applyCalls.length, 1, 'aligned once, not per question');
    assert.deepEqual(validateEvents(events(room)), []);

    // Archived: abandon with the default archives the sessions itself (R206) — a reopen then
    // retrieves it on the next send, no extra call.
    const room2 = svc.createRoom(spec(env.project));
    await open(svc, room2);
    const agent2 = participant(room2.state, 'p2')!.agentId!;
    act(svc, room2, 'abandon', {});
    await drive(svc, room2, () => Boolean(room2.state.closed));
    await until(() => room2.state.sessionArchives.length === 1, 5000, 'sessions_archived');
    assert.ok(daemon.agents.get(agent2)!.archivedAt, 'the room closed and archived it');
    await svc.closingOf(room2);
    svc.reopenRoom(room2, '回来', rid());
    staleLive(svc);
    await svc.tick();
    assert.equal(eventsOf(room2, 'participant_removed').length, 0, 'a room-archived session is not marked removed');
    assert.equal(participant(room2.state, 'p2')!.archived, true);
    await svc.actConfig(room2, svc_cfg(room2, 'p2', { model: 'gpt-6-astra', thinking: 'high', mode: 'auto' }), rid());
    const sends2 = daemon.agents.get(agent2)!.sends.length;
    act(svc, room2, 'say', { to: ['p2'], text: '归档后的第一问', mode: 'none' });
    await drive(svc, room2, () => idle(room2) && eventsOf(room2, 'participant_config_applied').length === 1);
    assert.equal(daemon.agents.get(agent2)!.sends.length, sends2 + 1, 'the question itself retrieved the session');
    assert.equal(daemon.agents.get(agent2)!.archivedAt, null, 'Paseo auto-retrieved on send');
    assert.equal(participant(room2.state, 'p2')!.archived, false, 'dispatch_accepted cleared the marker');
    const archivedReply = room2.state.replies.at(-1)!;
    assert.deepEqual(configAt(participant(room2.state, 'p2')!, archivedReply.seq), { model: null, thinking: null, mode: 'auto' }, 'the retrieval turn ran under the old config');
    assert.deepEqual(validateEvents(events(room2)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
