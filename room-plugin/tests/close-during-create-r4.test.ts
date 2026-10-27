// 0.7.1-r4 (R158/R159 / T233–T237): ported unchanged from the r3 independent-acceptance probe
// acceptance/codex-0.7.1-r3-20260919/close-during-create.test.ts — imports re-pointed at the
// candidate helpers; every assertion is identical. The original stays read-only.
//
// R158/F1: finish/abandon landing while the executor session is still being created must stop
// the queued body from leaving — the close driver owns the dispatch from the durable intent on,
// so the pending send exits instead of racing it. R159/F2: a recovery interrupt_confirmed needs
// the target turn's terminal event; interruptPending alone is not proof the turn ended.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { service, spec, open, act, drive, sleep, taskResponder } from './helpers/task.ts';
import { service as oldService, open as oldOpen, act as oldAct, drive as oldDrive, SendError as OldSendError } from './helpers/legacy-0.7.0.ts';
import { finalizeEvent } from '../shared/core/record.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { Room } from '../server/store.ts';
import type { RoomService } from '../server/engine.ts';

const execD = (room: any) => Object.values(room.state.dispatches).find((d: any) => d.relayStep === 'execute') as any;
function endFake(daemon: FakeDaemon) { for (const a of daemon.agents.values()) a.status = 'closed'; }
async function ticks(s: RoomService, count = 30) { for (let i = 0; i < count; i++) { await s.tick(); await sleep(10); } }

for (const closeAction of ['finish', 'abandon']) {
  test(`${closeAction} arriving during executor creation must not bypass unresolved project risk and send`, async () => {
    const env = tempHome();
    const daemon = new FakeDaemon();
    daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】')
      ? { reply: '<<<交付说明>>>\nroom-test pending\n<<<交付说明结束>>>', delayMs: 120_000 } : null });
    const old = oldService(daemon as never);
    let fresh: ReturnType<typeof service> | undefined;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const send = daemon.send.bind(daemon);
    daemon.send = async (id, text, messageId) => {
      await send(id, text, messageId);
      if (text.includes('· 执行】') && text.includes('room-test-r3-old-risk')) throw new OldSendError('agent_request_outcome_unknown', 'outcome_unknown');
    };
    try {
      const a = old.createRoom(spec(env.project, { shortName: 'room-test-r3-close-A' }));
      const b = old.createRoom(spec(env.project, { shortName: 'room-test-r3-close-B' }));
      await oldOpen(old, a); await oldOpen(old, b);
      oldAct(old, a, 'task_start', { text: 'room-test-r3-old-risk', executor: { provider: 'codex', mode: 'auto' } });
      await oldDrive(old, a, () => Boolean(a.state.relays[0]?.closed));
      const aAgent = a.state.executors[0].agentId!;
      assert.equal(daemon.agents.get(aAgent)?.status, 'running');
      oldAct(old, b, 'task_start', { text: 'room-test-r3-wait-B', executor: { provider: 'codex', mode: 'auto' } });
      assert.equal(b.state.relays[0].lock.state, 'held');
      assert.equal(execD(b)?.phase, 'queued');
      assert.equal(b.state.executors[0].agentId, null);
      await old.stop();
      daemon.cancel = async () => { throw new Error('room-test cancel unavailable'); };
      const create = daemon.createAgent.bind(daemon);
      let entered = false;
      daemon.createAgent = async input => { entered = true; await barrier; return create(input); };
      fresh = service(daemon); fresh.catalog.defaults.worker.waitSliceMs = 20; fresh.start();
      const loadedB = fresh.store.get(b.id)! as unknown as Room;
      await drive(fresh, loadedB, () => entered);
      act(fresh, loadedB, closeAction, closeAction === 'finish' ? { note: 'room-test close before body', end_relay: true } : {});
      assert.ok(loadedB.state.finish, 'control: close intent is durable before the creation response');
      const intentBeforeBody = loadedB.state.finish!.outcome;
      release();
      await ticks(fresh);
      const bAgent = loadedB.state.executors[0].agentId;
      const bSent = bAgent ? daemon.agents.get(bAgent)!.sends.length : 0;
      const running = [aAgent, bAgent].filter(id => id && daemon.agents.get(id)?.status === 'running').length;
      assert.equal(bSent, 0, 'a close request before the body leaves must not turn a project-risk hold into permission to send');
      assert.ok(running <= 1);
      // r4 addition to the ported probe (T235): exiting the pending path frees the close driver —
      // B's own close must complete, not wedge on the send it replaced.
      await drive(fresh, loadedB, () => Boolean(loadedB.state.closed), 10_000);
      assert.equal(loadedB.state.closed?.outcome, intentBeforeBody === 'finished' ? 'finished' : 'abandoned');
    } finally { release(); endFake(daemon); await old.stop(); await fresh?.stop(); await sleep(320); env.cleanup(); }
  });
}

test('recovery cannot confirm an interrupt while its target execution is still open', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_a, text) => text.includes('· 执行】')
    ? { reply: '<<<交付说明>>>\nroom-test pending\n<<<交付说明结束>>>', delayMs: 120_000 } : null });
  const svc = service(daemon); svc.catalog.defaults.worker.waitSliceMs = 20;
  try {
    const room = svc.createRoom(spec(env.project)); await open(svc, room);
    act(svc, room, 'task_start', { text: 'room-test-r3-confirm', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => execD(room)?.phase === 'accepted');
    const d = execD(room), agent = room.state.executors[0].agentId;
    const append = (prefix: any[], draft: any) => [...prefix, finalizeEvent(draft, room.id, prefix.length + 1, prefix.at(-1).ts)];
    // Pure validation fixture for an old early-close anomaly. No invalid event is persisted.
    let prefix = append(room.events, { event: 'room_closed', outcome: 'finished' });
    prefix = append(prefix, { event: 'interrupt_requested', participant_id: d.participantId,
      agent_id: agent, messageId: d.messageId, reason: 'test recovery', error: null, recovery: '0.7.1-r1' });
    assert.deepEqual(validateEvents(prefix), [], 'control: a recovery stop request is legitimate');
    const early = append(prefix, { event: 'interrupt_confirmed', participant_id: d.participantId, recovery: '0.7.1-r1' });
    let legal = append(prefix, { event: 'turn_canceled', participant_id: d.participantId, agent_id: agent,
      messageId: d.messageId, reason: 'test confirmed stop', run_ms: 0, wait_ms: 0, recovery: '0.7.1-r1' });
    legal = append(legal, { event: 'interrupt_confirmed', participant_id: d.participantId, recovery: '0.7.1-r1' });
    const earlyIssues = validateEvents(early), legalIssues = validateEvents(legal);
    assert.deepEqual(legalIssues, [], 'legal cancellation then confirmation must remain valid');
    assert.ok(earlyIssues.length > 0, 'interruptPending alone does not prove the turn ended');
    // R159 (T237): same anomaly prefix, the rest of the matrix — a second confirm, a confirm for
    // the wrong participant, and one naming a messageId that was never requested all stay refused.
    const dup = append(legal, { event: 'interrupt_confirmed', participant_id: d.participantId, recovery: '0.7.1-r1' });
    const otherPid = room.state.participants.find((x: any) => x.participant_id !== d.participantId)?.participant_id ?? 'p9';
    const wrongPid = append(legal, { event: 'interrupt_confirmed', participant_id: otherPid, recovery: '0.7.1-r1' });
    const wrongMid = append(prefix, { event: 'turn_canceled', participant_id: d.participantId, agent_id: agent,
      messageId: d.messageId, reason: 'test confirmed stop', run_ms: 0, wait_ms: 0, recovery: '0.7.1-r1' });
    const wrongMidC = append(wrongMid, { event: 'interrupt_confirmed', participant_id: d.participantId, messageId: 'm-never-requested', recovery: '0.7.1-r1' });
    assert.ok(validateEvents(dup).length > 0, 'a second confirm has no outstanding request');
    assert.ok(validateEvents(wrongPid).length > 0, 'a confirm for another participant is refused');
    assert.ok(validateEvents(wrongMidC).length > 0, 'a confirm naming a never-requested messageId is refused');
    // The refusal names the offending line — the issue must point at the appended confirm.
    const last = validateEvents(dup).at(-1)!;
    assert.equal(last.line, dup.length, 'the reported line is the duplicate confirm itself');
  } finally { endFake(daemon); await svc.stop(); await sleep(100); env.cleanup(); }
});
