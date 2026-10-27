// T159–T161 (R128): a close that crashed between relay_node(closed) and relay_closed is finished
// on reload — the node's outcome wins, and no step is ever queued or locked afterwards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, events, eventsOf, idle, open, service, sleep, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { finalizeEvent, type EventDraft } from '../shared/core/record.ts';
import type { RoomService } from '../server/engine.ts';
import type { Room } from '../server/store.ts';

const ticks = async (svc: RoomService, n = 30) => { for (let i = 0; i < n; i++) { await svc.tick(); await sleep(15); } };
/** A crash inside act(): the throw propagates to the caller like the process dying mid-close. */
const crashOnClose = (room: Room) => {
  const append = room.append.bind(room);
  room.append = (d: EventDraft) => { if (d.event === 'relay_closed') throw new Error('SIMULATED_CRASH'); return append(d); };
};
/** A crash inside an async turn continuation: the write is simply lost (throwing there would be
 *  an unhandled rejection, not a crash the test can observe). */
const dropClose = (room: Room) => {
  const append = room.append.bind(room);
  room.append = (d: EventDraft) => d.event === 'relay_closed' ? finalizeEvent(d, room.id, -1, new Date().toISOString()) : append(d);
};
const closedNodes = (room: Room, relayId: string) => eventsOf(room, 'relay_node').filter(e => e.relay_id === relayId && e.node === 'closed');

test('T159 interrupt while waiting for the lock, crash after the closed node: reload closes it and never executes', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 2500 });
  const svc = service(daemon);
  let fresh: RoomService | undefined;
  try {
    const roomA = svc.createRoom(spec(env.project, { shortName: 'room-test-hold' }));
    const roomB = svc.createRoom(spec(env.project, { shortName: 'room-test-wait' }));
    await open(svc, roomA);
    await open(svc, roomB);
    act(svc, roomA, 'task_start', { text: 'A 占着项目', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, roomA, () => Object.values(roomA.state.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'accepted'));
    act(svc, roomB, 'task_start', { text: 'B 等项目', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, roomB, () => roomB.state.relays.at(-1)?.lock.state === 'waiting');

    crashOnClose(roomB);
    assert.throws(() => act(svc, roomB, 'task_interrupt', { expect: { relay_id: roomB.state.relays.at(-1)!.id } }), /SIMULATED_CRASH/);
    await svc.stop();

    fresh = service(daemon);
    fresh.store.loadAll(() => {});
    const A = fresh.store.get(roomA.id)!;
    const B = fresh.store.get(roomB.id)!;
    await drive(fresh, A, () => Boolean(A.state.relays.at(-1)?.closed), 15000);
    await ticks(fresh);

    const relayB = B.state.relays.at(-1)!;
    assert.equal(Object.values(B.state.dispatches).filter(d => d.relayStep === 'execute').length, 0, 'B 的执行方永远不能被派发');
    assert.equal(relayB.closed?.outcome, 'interrupted');
    assert.equal(relayB.closed?.reason, '主持人中断');
    assert.ok(!eventsOf(B, 'lock_acquired').some(e => e.relay_id === relayB.id), 'B 不能再取锁');
    const nodes = closedNodes(B, relayB.id);
    assert.equal(nodes.length, 1, 'closed 节点只有一条');
    assert.equal(nodes[0].outcome, 'interrupted', '节点带结局');
    assert.deepEqual(validateEvents(B.events), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T160 interrupt between steps while the summary turn runs: reload closes it, the summary still lands', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const base = taskResponder();
  daemon.responder = (agent, text, messageId) => {
    if (text.includes('· 记录员 · 写第')) return { reply: '<<<摘要>>>\n## 主持人的决定\n无\n## 各方立场与改变\n无\n## 未解决\n无\n## 证据与事实\n无\n## 待办\n无\n<<<摘要结束>>>', delayMs: 3000 };
    if (text.includes('先讨论一个比较长的问题')) return { reply: '详细的方案讨论，'.repeat(30), delayMs: 100 };
    return base(agent, text, messageId);
  };
  // The recorder must not use tools: the fake's replies always carry a tool_call, so the read
  // is patched for the recorder like context-swap.test.ts does.
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId) => {
    const reply = await read(agentId, messageId);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...reply, toolCount: 0 } : reply;
  };
  const svc = service(daemon);
  let fresh: RoomService | undefined;
  try {
    // A small catch-up budget: the writer's package (0.10 R401: the discussion rules, judged by
    // catchup_chars) asks for a fresh summary over a long exchange the writer has not seen.
    const room = svc.createRoom(spec(env.project, { context: { catchup_chars: 40 } }));
    await open(svc, room, '题目：先讨论一个比较长的问题');
    act(svc, room, 'say', { to: ['p2'], text: '只问 Codex：先讨论一个比较长的问题' });
    await drive(svc, room, () => idle(room));
    act(svc, room, 'task_start', { text: '把 relay-test.txt 改成 b', writer: 'p1', executor: { provider: 'codex', mode: 'auto' } });
    // The summary (compact) turn for the recorder is running; no relay dispatch exists yet.
    await drive(svc, room, () => Object.values(room.state.dispatches).some(d => d.kind === 'compact' && d.phase === 'accepted'), 15000);
    assert.ok(!Object.values(room.state.dispatches).some(d => d.relayId === 'r1'), '写说明的包还没排上');

    crashOnClose(room);
    assert.throws(() => act(svc, room, 'task_interrupt', { expect: { relay_id: 'r1' } }), /SIMULATED_CRASH/);
    // Let the summary turn finish on the old service so the record stays consistent, then stop.
    await drive(svc, room, () => eventsOf(room, 'summary_revision').length > 0, 20000);
    await svc.stop();

    fresh = service(daemon);
    fresh.store.loadAll(() => {});
    const loaded = fresh.store.get(room.id)!;
    await ticks(fresh);

    const relay = loaded.state.relays.at(-1)!;
    assert.ok(!Object.values(loaded.state.dispatches).some(d => d.relayId === relay.id && (d.relayStep === 'sheet' || d.relayStep === 'execute')), '没有写说明派活，也没有执行派活');
    assert.equal(relay.closed?.outcome, 'interrupted');
    assert.equal(relay.closed?.reason, '主持人中断');
    assert.equal(closedNodes(loaded, relay.id).length, 1);
    assert.deepEqual(validateEvents(loaded.events), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T161 the committed close wins: a failed close is finished as failed; a node without outcome closes as interrupted', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ extra: (_agent, text) => /派活 \d+ · 执行】/.test(text) ? { reply: '改完了，没写交付说明块' } : null });
  const svc = service(daemon);
  let fresh: RoomService | undefined;
  try {
    // (a) the executor's reply lacks the 交付说明 block → close(failed) → crash before relay_closed.
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    dropClose(room);
    await drive(svc, room, () => closedNodes(room, 'r1').length === 1, 15000);
    assert.equal(eventsOf(room, 'relay_closed').length, 0, 'relay_closed 没写盘');
    await svc.stop();

    fresh = service(daemon);
    fresh.store.loadAll(() => {});
    const loaded = fresh.store.get(room.id)!;
    await ticks(fresh);
    const relay = loaded.state.relays.at(-1)!;
    const node = closedNodes(loaded, relay.id)[0];
    assert.equal(relay.closed?.outcome, 'failed', 'relay_closed 以节点为准');
    assert.equal(node.outcome, 'failed');
    assert.equal(relay.closed?.reason, node.reason);
    assert.match(String(relay.closed?.reason), /交付说明/);
    assert.deepEqual(validateEvents(loaded.events), []);

    // (b) a 0.7.0-style record: closed node without the closing fields, no relay_closed.
    const host = loaded.append({ event: 'host_message', kind: 'implement', to: ['x9'], text: '旧派活', attachments: [] });
    loaded.append({
      event: 'relay_started', relay_id: 'r9', n: 9, basis: null, writer: null, verifier: 'p2', note: '', sheet_sections: [],
      flow: 'task', host_seq: host.seq, quote_seqs: [],
      executor: { participant_id: 'x9', provider: 'codex', model: null, mode: 'auto', label: 'Codex', write: 'direct', resume: 'native', env: {}, joined: true, reused_from: null },
    });
    loaded.append({ event: 'relay_node', relay_id: 'r9', node: 'closed', text: '派活 9：Codex 执行，中断' });
    await fresh.stop();
    const svc3 = service(daemon);
    try {
      svc3.store.loadAll(() => {});
      const loaded3 = svc3.store.get(room.id)!;
      await ticks(svc3);
      const r9 = loaded3.state.relays.find(r => r.id === 'r9')!;
      assert.equal(r9.closed?.outcome, 'interrupted');
      assert.equal(r9.closed?.reason, '关闭时中断，重启后补齐');
      assert.ok(!Object.values(loaded3.state.dispatches).some(d => d.relayId === 'r9'), '没有新派活');
      assert.equal(closedNodes(loaded3, 'r9').length, 1, '不重写 closed 节点');
      assert.deepEqual(validateEvents(loaded3.events), []);
    } finally { await svc3.stop(); }
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});
