// 0.9 R236 (T348): the swap threshold is 60% of the window (200k when unknown; a room override wins).
// Crossing it asks the host — a stop for that participant only — and never swaps by itself;
// 「先继续聊」 asks again 10 points of the window later; 「换新会话」 runs the summary-then-swap path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome, type Responder } from './helpers/fake.ts';
import { act, drive, events, eventsOf, idle, open, service, spec } from './helpers/task.ts';
import { openStops } from '../shared/core/context.ts';
import { contextSwapThreshold } from '../shared/core/flow.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { Room } from '../server/store.ts';
import type { RoomService } from '../server/engine.ts';

const SUMMARY = '<<<摘要>>>\n## 主持人的决定\n无\n## 各方立场与改变\n无\n## 未解决\n无\n## 证据与事实\n无\n## 待办\n无\n<<<摘要结束>>>';

/** `用量=N` in the package → that reported usage; Claude's window 1,000,000, Codex's 243,200 (as measured). */
function daemonWithUsage(): FakeDaemon {
  const daemon = new FakeDaemon();
  const responder: Responder = (agent, text) => {
    if (text.includes('· 记录员 · 写第')) return { reply: SUMMARY, usage: { inputTokens: 10, outputTokens: 10 } };
    if (text.includes('以下是重建的上下文')) return { reply: '已读', usage: { inputTokens: 5, outputTokens: 1, contextWindowUsedTokens: 30000, contextWindowMaxTokens: agent.provider === 'codex' ? 243200 : 1000000 } };
    const used = [...text.matchAll(/用量=(\d+)/g)].at(-1)?.[1];
    return { reply: `${agent.title} 的回答`, usage: { inputTokens: 100, outputTokens: 20, ...(used ? { contextWindowUsedTokens: Number(used), contextWindowMaxTokens: agent.provider === 'codex' ? 243200 : 1000000 } : {}) } };
  };
  daemon.responder = responder;
  // The fake adds one read tool call per turn; the recorder's summary must have none.
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId, since) => {
    const r = await read(agentId, messageId, since);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r;
  };
  return daemon;
}

const suggestion = (room: Room, pid: string) => openStops(room.state).find(s => s.reason === 'context_swap_suggested' && s.detail.participant_id === pid);
async function ask(svc: RoomService, room: Room, pid: string, text: string) {
  act(svc, room, 'say', { text, to: [pid] });
  await drive(svc, room, () => idle(room));
  await svc.tick();
}

test('T348 window 1,000,000: 29 万 does not ask, 60 万 asks and holds only this participant; 先继续聊 asks again at 70 万; 换新会话 swaps via the summary', async () => {
  const env = tempHome();
  const daemon = daemonWithUsage();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '开场 用量=28738');
    await ask(svc, room, 'p1', '聊了很久 用量=290000');
    assert.equal(contextSwapThreshold(room.state, room.state.participants[0]), 600000);
    assert.equal(eventsOf(room, 'context_swap_suggested').length, 0, '29 万（29%）不停');
    await ask(svc, room, 'p1', '又聊了很久 用量=600000');
    const hint = suggestion(room, 'p1')!;
    assert.ok(hint, '到 60 万写 context_swap_suggested');
    const line = eventsOf(room, 'context_swap_suggested').at(-1)!;
    assert.deepEqual({ used: line.used_tokens, max: line.max_tokens, threshold: line.threshold }, { used: 600000, max: 1000000, threshold: 600000 });
    const view = buildTalkView(room.state, svc.catalog.capabilities, id => svc.liveStatus(id), new Date().toISOString(), 4000);
    const banner = view.banners.find(b => b.key === `stop-${hint.seq}`)!;
    assert.equal(banner.title, 'Claude 的上下文已用 60%（60 万 / 100 万）');
    assert.deepEqual(banner.actions.map(a => a.label), ['先继续聊', '换新会话，用摘要接上']);
    assert.equal(banner.tone, 'notice');
    assert.throws(() => act(svc, room, 'say', { text: '再问', to: ['p1'] }), /换会话提醒还没回答/, '这一位停住');
    await ask(svc, room, 'p2', 'Codex 照常 用量=20000');
    assert.equal(room.state.participants[0].rotated.length, 0, '不自动换会话');

    act(svc, room, 'context_swap_defer', { stop_seq: hint.seq });
    assert.equal(room.state.participants[0].swapDeferredTokens, 600000);
    await ask(svc, room, 'p1', '继续 用量=650000');
    assert.equal(eventsOf(room, 'context_swap_suggested').length, 1, `65 万不再问：${JSON.stringify(eventsOf(room, 'context_swap_suggested').map(e => [e.seq, e.used_tokens]))}`);
    await ask(svc, room, 'p1', '继续 用量=700000');
    assert.equal(eventsOf(room, 'context_swap_suggested').length, 2, '70 万才再问');
    const again = suggestion(room, 'p1')!;

    act(svc, room, 'context_swap_now', { stop_seq: again.seq });
    await drive(svc, room, () => room.state.participants[0].rotated.length === 1 && idle(room), 8000);
    const kinds = events(room).filter(e => e.seq > again.seq).map(e => e.event);
    assert.ok(kinds.indexOf('summary_revision') < kinds.indexOf('participant_rotated'), '先摘要、再换会话');
    assert.equal(room.state.participants[0].rotated[0].usedTokens, 700000);
    await svc.tick();
    assert.equal(eventsOf(room, 'context_swap_suggested').length, 2, '换完不再问');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T348 a room override wins; Codex (243,200) after a 2.3 万-character catch-up is far from its threshold; estimated usage counts too', async () => {
  const env = tempHome();
  const daemon = daemonWithUsage();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { guards: { context_swap_tokens: 100000 } }));
    await open(svc, room, '开场 用量=30000');
    await ask(svc, room, 'p1', '到 15 万 用量=150000');
    const line = eventsOf(room, 'context_swap_suggested').at(-1)!;
    assert.equal(line.threshold, 100000, '房间覆盖值优先（15% 就问）');

    const plain = svc.createRoom(spec(env.project, { shortName: 'room-test-swap2' }));
    await open(svc, plain, '开场 用量=43600');
    const codex = plain.state.participants[1];
    assert.equal(contextSwapThreshold(plain.state, codex), 145920, 'Codex 门槛 = floor(0.6 × 243200)');
    act(svc, plain, 'set_target', { target: 'p1' });
    for (let i = 1; i <= 14; i++) await ask(svc, plain, 'p1', `第 ${i} 问 ${'细节'.repeat(800)}`);
    act(svc, plain, 'say', { text: '问问 Codex 用量=66600', to: ['p2'], consult: true, fill: 'fill' });
    const pkg = Object.values(plain.state.dispatches).filter(d => d.participantId === 'p2' && d.kind === 'say').at(-1)!;
    assert.ok(pkg.text.length > 23000, `补齐 ${pkg.text.length} 字`);
    await drive(svc, plain, () => idle(plain));
    await svc.tick();
    assert.equal(eventsOf(plain, 'context_swap_suggested').length, 0, '4.36 万 + 补齐 2.3 万字后不触发提醒');

    // No reported usage: the estimate (accepted package characters × 1.2) is judged the same way.
    const est = svc.createRoom(spec(env.project, { shortName: 'room-test-swap3', guards: { context_swap_tokens: 50 } }));
    await open(svc, est, '开场没有用量');
    await svc.tick();
    const e = eventsOf(est, 'context_swap_suggested');
    assert.ok(e.length >= 1 && e.every(x => x.estimated === true), '估算的用量同样按门槛问');
    for (const r of [room, plain, est]) assert.deepEqual(validateEvents(events(r)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
