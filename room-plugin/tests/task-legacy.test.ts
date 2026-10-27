// T138 (R111): the nine pre-0.7 relay actions are all refused as stale and write nothing.
// T139 (R112): an unfinished pre-0.7 relay is ended once on load; a closed one is untouched.
// T140 (R106/R113): legacy relays fold into a read-only view; 0.7 tasks live in `tasks`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, open, service, spec, taskResponder } from './helpers/task.ts';
import { messageIdFor } from '../shared/core/record.ts';
import { projectKey } from '../server/store.ts';
import { buildTalkView } from '../shared/core/view.ts';

const EXEC_SPEC = (id: string) => ({ participant_id: id, provider: 'codex', model: null, mode: 'auto', label: 'Codex', write: 'direct' as const, resume: 'native' as const, env: {}, joined: true });

test('T138 the nine legacy relay actions are refused with code stale and write no events', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const stale = ['relay_start', 'relay_confirm', 'relay_reject', 'relay_decide', 'relay_redispatch', 'relay_resubmit', 'relay_accept', 'relay_accept_with_defects', 'relay_rework', 'relay_end'];
    for (const action of stale) {
      const seq = room.state.lastSeq;
      assert.throws(() => act(svc, room, action, {}), (e: unknown) => e instanceof Error && /派活|已经没有/.test((e as Error).message), `${action} 要拒绝`);
      assert.equal(room.state.lastSeq, seq, `${action} 不写事件`);
    }
  } finally { await svc.stop(); env.cleanup(); }
});

test('T139 an unfinished pre-0.7 relay is ended once on load; a closed one is left alone', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const p1 = room.state.participants[0];

    // Forge a closed 0.6 relay (r1): started and accepted — the record stays as it was.
    room.append({ event: 'relay_started', relay_id: 'r1', n: 1, basis: null, writer: 'p1', executor: EXEC_SPEC('x1'), verifier: 'p2', note: '', sheet_sections: [] });
    room.append({ event: 'relay_closed', relay_id: 'r1', outcome: 'accepted', note: '旧版结束' });
    const r1Seq = room.state.lastSeq;

    // Forge an open 0.6 relay (r2) stopped at 「等你过目」: sheet written, never confirmed.
    room.append({ event: 'relay_started', relay_id: 'r2', n: 2, basis: null, writer: 'p1', executor: EXEC_SPEC('x2'), verifier: 'p2', note: '', sheet_sections: [] });
    const mid1 = messageIdFor(room.id, room.state.lastSeq + 1);
    room.append({ event: 'dispatch_queued', participant_id: 'p1', agent_id: p1.agentId, messageId: mid1, kind: 'sheet', delivery: 'default', round: 1, counts_round: false, text: '写指令单', cc_seqs: [], provider: 'claude', model: null, mode: 'plan', template_version: 1, prompt_version: 1, relay_id: 'r2', relay_step: 'sheet' });
    const t = room.append({ event: 'turn_completed', participant_id: 'p1', agent_id: p1.agentId, messageId: mid1, text: '<<<指令单>>>\n## 目标\nx\n<<<指令单结束>>>', tools: { count: 0, files: [] }, parse: { ok: true, fields: {} }, usage: { tokens: 10, source: 'reported' }, run_ms: 1, wait_ms: 0 });
    const sheet = room.writeRecordFile('接力-2\\指令单 v1.md', '## 目标\nx');
    room.append({ event: 'artifact_written', kind: 'sheet', version: 1, artifacts: [sheet], sheet_version: null, missing_sections: [], source_seq: t.seq, relay_id: 'r2' });
    assert.equal(room.state.relays.at(-1)!.step, 'review', '停在等你过目');

    // A real 0.6 room never had two open relays, but the forgery exercises the other load path too:
    // r3 mid-execute with the lock held and a live executor turn.
    room.append({ event: 'relay_started', relay_id: 'r3', n: 3, basis: null, writer: 'p1', executor: EXEC_SPEC('x3'), verifier: 'p2', note: '', sheet_sections: [] });
    room.append({ event: 'gate_confirmed', gate: 'sheet', version: 1, artifacts: [sheet], approved_version: 1, ack_missing_sections: [], note: '', relay_id: 'r3' });
    room.append({ event: 'lock_acquired', project_key: projectKey(env.project), relay_id: 'r3' });
    const x3 = await daemon.createAgent({ provider: 'codex', model: null, thinking: null, mode: 'auto', cwd: env.project, title: '旧执行方', env: {}, idempotencyKey: 'legacy-x3' });
    daemon.agents.get(x3)!.status = 'running';
    room.append({ event: 'participant_created', participant_id: 'x3', agent_id: x3, provider: 'codex', model: null, mode: 'auto', title: '旧执行方', role: 'executor', relay_id: 'r3' });
    const mid3 = messageIdFor(room.id, room.state.lastSeq + 1);
    room.append({ event: 'dispatch_queued', participant_id: 'x3', agent_id: x3, messageId: mid3, kind: 'execute', delivery: 'default', round: 1, counts_round: false, text: '执行', cc_seqs: [], provider: 'codex', model: null, mode: 'auto', template_version: 1, prompt_version: 1, relay_id: 'r3', relay_step: 'execute' });
    room.append({ event: 'dispatch_accepted', participant_id: 'x3', messageId: mid3, delivery_state: 'accepted' });
    await svc.stop();

    // Load again: the first tick ends every unfinished legacy relay once.
    const svc2 = service(daemon);
    try {
      svc2.start();
      const room2 = svc2.store.rooms.get(room.id)!;
      await drive(svc2, room2, () => room2.state.relays.filter(r => !r.closed).length === 0);
      const r1 = room2.state.relays.find(r => r.id === 'r1')!;
      const r2 = room2.state.relays.find(r => r.id === 'r2')!;
      const r3 = room2.state.relays.find(r => r.id === 'r3')!;
      assert.equal(r1.closed?.outcome, 'accepted', '已关闭的旧接力不动');
      assert.ok(!events(room).some(e => e.relay_id === 'r1' && e.seq > r1Seq), 'r1 不写新事件');
      for (const r of [r2, r3]) {
        assert.equal(r.closed?.outcome, 'ended');
        assert.equal(r.closed?.note, '0.7 升级');
        assert.equal(eventsOf(room, 'relay_node').find(e => e.relay_id === r.id && e.node === 'closed')!.text,
          `0.7 升级：旧版实施接力 ${r.n} 已结束。要继续改，请直接派活。`);
      }
      assert.equal(r2.lock.state, 'none', '等你过目不持锁');
      assert.equal(r3.lock.state, 'released', '执行中的锁要释放');
      assert.ok(daemon.log.includes(`cancel ${x3}`), '进行中的回合被尽力中断');
      // T140: legacy relays build a read-only view; tasks live in `tasks`.
      const view = buildTalkView(room2.state, null, () => undefined, room2.state.lastTs, 4000);
      assert.equal(view.tasks.length, 0);
      assert.equal(view.relays.length, 3);
      assert.ok(!('options' in view.relays[1]) && !('decision' in view.relays[1]), '旧接力只读、没有动作');
      assert.match(view.relays[1].line, /实施接力 2/);
    } finally { await svc2.stop(); }
  } finally { env.cleanup(); }
});
