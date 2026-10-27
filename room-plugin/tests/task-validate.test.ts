// T144 (R106): forged task records are caught by validateEvents — a gate event on a task,
// a legacy outcome on a task close, and a host_seq that does not point at an implement message.
// T162 (R128): a closed node whose outcome disagrees with relay_closed, and any dispatch or
// lock acquisition after a closed node, each report a line-numbered problem.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, open, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { messageIdFor } from '../shared/core/record.ts';
import { projectKey } from '../server/store.ts';

const EXEC_SPEC = { participant_id: 'x1', provider: 'codex', model: null, mode: 'auto', label: 'Codex', write: 'direct' as const, resume: 'native' as const, env: {}, joined: true };

test('T144 forged task events each report a line-numbered problem', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    // A normal question — its seq is a valid host_message but not an implement one.
    act(svc, room, 'say', { text: '普通提问', to: 'all' });
    await drive(svc, room, () => room.state.replies.length >= 1);
    const askSeq = room.state.hostMessages.find(m => m.kind === 'task')!.seq;

    // Forgery: a task relay whose host_seq points at the normal question.
    const forgedStart = room.append({ event: 'relay_started', relay_id: 'r1', n: 1, flow: 'task', host_seq: askSeq, quote_seqs: [], basis: null, writer: 'p1', executor: EXEC_SPEC, verifier: 'p2', note: '', sheet_sections: [] });
    // Forgery: a gate event on a task relay.
    const forgedGate = room.append({ event: 'gate_confirmed', gate: 'sheet', version: 1, artifacts: [], approved_version: 1, ack_missing_sections: [], note: '', relay_id: 'r1' });
    // Forgery: a legacy outcome on a task close.
    const forgedClose = room.append({ event: 'relay_closed', relay_id: 'r1', outcome: 'accepted' as never, note: '' });

    const issues = validateEvents(events(room));
    const at = (seq: number) => issues.filter(i => i.line === seq);
    assert.ok(at(forgedStart.seq).some(i => /host_seq.*派活消息/.test(i.message)), `host_seq 伪造要报：${JSON.stringify(issues)}`);
    assert.ok(at(forgedGate.seq).some(i => /不写 gate_confirmed/.test(i.message)), `gate 伪造要报：${JSON.stringify(issues)}`);
    assert.ok(at(forgedClose.seq).some(i => /outcome accepted 不属于它的流程/.test(i.message)), `outcome 伪造要报：${JSON.stringify(issues)}`);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T162 close contradictions each report a line-numbered problem', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    // One healthy task first, so the forgery is clearly the second relay's.
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);

    const host = room.append({ event: 'host_message', kind: 'implement', to: ['x9'], text: '第二次派活', attachments: [] });
    room.append({
      event: 'relay_started', relay_id: 'r9', n: 9, basis: null, writer: null, verifier: 'p2', note: '', sheet_sections: [],
      flow: 'task', host_seq: host.seq, quote_seqs: [],
      executor: { participant_id: 'x9', provider: 'codex', model: null, mode: 'auto', label: 'Codex', write: 'direct', resume: 'native', env: {}, joined: true, reused_from: null },
    });
    // Forgery: a closed node that committed to `interrupted`.
    room.append({ event: 'relay_node', relay_id: 'r9', node: 'closed', text: '派活 9：中断', outcome: 'interrupted', reason: '主持人中断', verdict: null });
    // Forgery: a dispatch queued after the closed node.
    const forgedDispatch = room.append({ event: 'dispatch_queued', participant_id: 'x9', agent_id: null, messageId: messageIdFor(room.id, room.state.lastSeq + 1), kind: 'execute', delivery: 'default', round: 1, counts_round: false, text: '执行', cc_seqs: [], provider: 'codex', model: null, mode: 'auto', template_version: 1, prompt_version: 1, relay_id: 'r9', relay_step: 'execute' });
    // Forgery: a lock acquisition after the closed node.
    const forgedLock = room.append({ event: 'lock_acquired', project_key: projectKey(env.project), relay_id: 'r9' });
    // Forgery: relay_closed contradicting the node's committed outcome.
    const forgedClose = room.append({ event: 'relay_closed', relay_id: 'r9', outcome: 'completed', note: '' });

    const issues = validateEvents(events(room));
    const at = (seq: number) => issues.filter(i => i.line === seq);
    assert.ok(at(forgedDispatch.seq).some(i => /closed 节点之后不应再有 dispatch_queued/.test(i.message)), `dispatch 伪造要报：${JSON.stringify(issues)}`);
    assert.ok(at(forgedLock.seq).some(i => /closed 节点之后不应再有 lock_acquired/.test(i.message)), `lock 伪造要报：${JSON.stringify(issues)}`);
    assert.ok(at(forgedClose.seq).some(i => /closed 节点结局是 interrupted.*relay_closed 却是 completed/.test(i.message)), `结局不一致要报：${JSON.stringify(issues)}`);
  } finally { await svc.stop(); env.cleanup(); }
});
