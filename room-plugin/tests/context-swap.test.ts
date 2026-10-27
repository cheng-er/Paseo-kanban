// R61-R65: context-window rotation, driven through the real engine and an in-memory Paseo daemon.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeDaemon, tempHome, until } from './helpers/fake.ts';
import { loadCatalog } from '../server/config.ts';
import { RoomService, type CreateSpec } from '../server/engine.ts';
import { openStops } from '../shared/core/context.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { conclusionMarkdown } from '../shared/core/conclusion.ts';
import type { Room } from '../server/store.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let request = 0;
const rid = () => `req-context-swap-${Date.now()}-${++request}`;
const spec = (project: string, threshold: number | null = 100): CreateSpec => ({
  template: 'room', shortName: 'room-test-context-swap', projectDir: project,
  participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
  ...(threshold === null ? {} : { guards: { context_swap_tokens: threshold } }),
});
const idle = (room: Room) => !Object.values(room.state.dispatches).some(d => ['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase));

function service(daemon: FakeDaemon) {
  const catalog = loadCatalog(ROOT);
  catalog.defaults.worker.tickMs = 15;
  catalog.defaults.worker.waitSliceMs = 30;
  return new RoomService({ adapter: daemon, log: () => {}, catalog });
}

function validSummary(text: string): string {
  const seqs = [...text.matchAll(/^（seq (\d+)）/gm)].map(m => Number(m[1]));
  const cited = seqs.at(-1) ?? 1;
  return `<<<摘要>>>\n## 主持人的决定\n无\n## 各方立场与改变\n- 参与者甲已回答（seq ${cited}）\n## 未解决\n无\n## 证据与事实\n无\n## 待办\n无\n<<<摘要结束>>>`;
}

function noRecorderTools(daemon: FakeDaemon) {
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId) => {
    const reply = await read(agentId, messageId);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...reply, toolCount: 0 } : reply;
  };
}

function start(svc: RoomService, room: Room) {
  svc.act(room, 'start', { text: '说一句。' }, rid(), null);
}

/** 0.9 (R236): the room asks before it swaps — answer 「换新会话，用摘要接上」. */
async function approve(svc: RoomService, room: Room, pid = 'p1') {
  const open = () => openStops(room.state).find(s => s.reason === 'context_swap_suggested' && s.detail.participant_id === pid);
  await until(() => Boolean(open()), 5000, 'swap suggested');
  svc.act(room, 'context_swap_now', { stop_seq: open()!.seq }, rid(), null);
}

test('T54 reported usage rotates only at the ended batch: summary +1, same config, rebuild <=32000, event fields, old archive', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = (agent, text) => {
    if (agent.title.includes('记录员')) return { reply: validSummary(text), usage: { inputTokens: 10, outputTokens: 10 } };
    if (text.includes('以下是重建的上下文')) return { reply: '已读', usage: { inputTokens: 5, outputTokens: 1, contextWindowUsedTokens: 20, contextWindowMaxTokens: 400 } };
    return { reply: '好。', usage: { inputTokens: 10, outputTokens: 2, contextWindowUsedTokens: agent.provider === 'claude' ? 100 : 20, contextWindowMaxTokens: 400 } };
  };
  noRecorderTools(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    start(svc, room);
    await approve(svc, room);
    await until(() => room.state.participants[0].rotated.length === 1 && idle(room), 5000, 'context rotated');
    const p = room.state.participants[0];
    const rotation = p.rotated[0];
    const event = room.events.find(e => e.event === 'participant_rotated')!;
    assert.deepEqual({ participant_id: event.participant_id, old_agent_id: event.old_agent_id, new_agent_id: event.new_agent_id, reason: event.reason, used_tokens: event.used_tokens, estimated: event.estimated, summary_version: event.summary_version }, {
      participant_id: 'p1', old_agent_id: rotation.oldAgentId, new_agent_id: rotation.newAgentId, reason: 'context_window', used_tokens: 100, estimated: false, summary_version: 1,
    });
    const created = room.events.find(e => e.event === 'participant_created' && e.participant_id === 'p1' && e.reason === 'context_swap')!;
    const rebuild = room.events.find(e => e.event === 'dispatch_queued' && e.participant_id === 'p1' && e.kind === 'rebuild') as Extract<(typeof room.events)[number], { event: 'dispatch_queued' }>;
    const summary = room.events.find(e => e.event === 'summary_revision')!;
    assert.ok(summary.seq < created.seq && created.seq < rebuild.seq && rebuild.seq < event.seq);
    assert.ok(rebuild.text.length <= 32_000);
    const old = daemon.agents.get(rotation.oldAgentId)!;
    const fresh = daemon.agents.get(rotation.newAgentId)!;
    assert.ok(old.archivedAt);
    assert.deepEqual([fresh.provider, fresh.mode, fresh.env], ['claude', 'plan', old.env]);
    assert.equal(p.label, 'Claude');
    assert.equal(p.alias, '甲');
    for (const rendered of [renderRoomMarkdown(room.events), conclusionMarkdown(room.state, { recordFiles: [] })]) {
      assert.match(rendered, new RegExp(rotation.oldAgentId));
      assert.match(rendered, new RegExp(rotation.newAgentId));
    }
  } finally { await svc.stop(); env.cleanup(); }
});

test('T55/T62 recorder failure uses the one ruled message and three ordered choices, with no new participant session', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = (agent, text) => agent.title.includes('记录员')
    ? { reply: '没有摘要块' }
    : { reply: '好。', usage: { inputTokens: 1, outputTokens: 1, contextWindowUsedTokens: agent.provider === 'claude' ? 100 : 10, contextWindowMaxTokens: 400 } };
  noRecorderTools(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    start(svc, room);
    await approve(svc, room);
    await until(() => openStops(room.state).some(s => s.reason === 'context_swap_failed'), 5000, 'swap stop');
    assert.equal(room.state.participants[0].rotated.length, 0);
    assert.equal(room.events.filter(e => e.event === 'participant_created' && e.participant_id === 'p1').length, 1);
    const view = buildTalkView(room.state, svc.catalog.capabilities, id => svc.liveStatus(id), new Date().toISOString(), 4000);
    const stopped = openStops(room.state).find(s => s.reason === 'context_swap_failed')!;
    const expected = 'Claude 的上下文换新停住了：摘要更新失败（没有摘要块）。可以重试；或这回合先用旧会话，下回合结束后会再试换新；或结束房间。';
    assert.equal(stopped.message, expected, 'engine 停点正文');
    const banner = view.banners.find(b => b.key === `stop-${stopped.seq}`)!;
    assert.equal(banner.text, expected, 'view 横幅正文直接使用停点正文');
    assert.deepEqual(banner.actions.map(a => [a.id, a.label]), [['context_swap_retry', '重试'], ['context_swap_continue', '这回合先用旧会话'], ['open_finish', '结束房间']]);
    assert.equal(view.actions.find(a => a.id === 'context_swap_continue')?.label, '这回合先用旧会话', 'flow 动作表');
    assert.match(view.taskStart.blockers.p1 ?? '', /上下文换新停住/);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T63 continuing on the old session leaves a system line and retries only after the next completed turn', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = (agent, text) => agent.title.includes('记录员')
    ? { reply: '没有摘要块' }
    : { reply: '好。', delayMs: agent.provider === 'claude' ? 120 : 5, usage: { inputTokens: 1, outputTokens: 1, contextWindowUsedTokens: agent.provider === 'claude' ? 100 : 10, contextWindowMaxTokens: 400 } };
  noRecorderTools(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    start(svc, room);
    await approve(svc, room);
    await until(() => openStops(room.state).some(s => s.reason === 'context_swap_failed'), 5000, 'first swap stop');
    const first = openStops(room.state).find(s => s.reason === 'context_swap_failed')!;
    svc.act(room, 'context_swap_continue', { stop_seq: first.seq }, rid(), null);
    assert.equal(room.events.at(-1)?.event, 'stop_cleared');
    const after = buildTalkView(room.state, svc.catalog.capabilities, id => svc.liveStatus(id), new Date().toISOString(), 4000);
    assert.ok(after.timeline.some(x => x.type === 'event' && x.text === 'Claude 这回合先用旧会话，下回合结束后再试换新'));
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(room.state.participants[0].rotated.length, 0, '清除停点后不立即换新');
    svc.act(room, 'say', { to: ['p1'], text: '再答一句。', mode: 'none' }, rid(), null);
    await until(() => room.state.participants[0].dispatches.some(seq => room.state.dispatches[seq].phase === 'accepted'), 2000, 'next turn running');
    assert.equal(room.events.some(e => e.event === 'interrupt_requested' && e.participant_id === 'p1'), false);
    await until(() => openStops(room.state).some(s => s.reason === 'context_swap_failed' && s.seq > first.seq), 5000, 'swap retried after next turn');
    assert.equal(room.state.participants[0].rotated.length, 0);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T56 missing native context usage estimates cumulative accepted dispatch characters and marks the rotation estimated', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = (agent, text) => {
    if (agent.title.includes('记录员')) return { reply: validSummary(text), usage: { inputTokens: 2, outputTokens: 2 } };
    if (text.includes('以下是重建的上下文')) return { reply: '已读', usage: { inputTokens: 2, outputTokens: 1 } };
    return agent.provider === 'claude' ? { reply: '好。', usage: { inputTokens: 2, outputTokens: 1 } } : { reply: '好。', usage: { inputTokens: 2, outputTokens: 1, contextWindowUsedTokens: 1, contextWindowMaxTokens: 400 } };
  };
  noRecorderTools(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, 10));
    svc.start();
    start(svc, room);
    await approve(svc, room);
    await until(() => room.state.participants[0].rotated.length === 1, 5000, 'estimated rotation');
    const rotation = room.state.participants[0].rotated[0];
    assert.equal(rotation.estimated, true);
    assert.ok(rotation.usedTokens >= 10);
    const recorded = room.events.find(e => e.event === 'participant_rotated')!;
    assert.equal(recorded.estimated, true);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T58 usage view exposes used/max, estimated marker, swap count and the effective threshold for every participant', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = agent => agent.provider === 'claude'
    ? { reply: '好。', usage: { inputTokens: 2, outputTokens: 1 } }
    : { reply: '好。', usage: { inputTokens: 2, outputTokens: 1, contextWindowUsedTokens: 50, contextWindowMaxTokens: 400 } };
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, null));
    svc.start();
    start(svc, room);
    await until(() => idle(room) && room.state.replies.length === 2, 5000, 'usage collected');
    const view = buildTalkView(room.state, svc.catalog.capabilities, id => svc.liveStatus(id), new Date().toISOString(), 4000);
    assert.deepEqual(view.participants.map(p => ({ estimated: p.context.estimated, max: p.context.max, rotations: p.context.rotations, threshold: p.context.threshold })), [
      { estimated: true, max: null, rotations: 0, threshold: 200_000 },
      { estimated: false, max: 400, rotations: 0, threshold: 240 },
    ]);
    assert.ok(view.participants[0].context.used > 0);
    assert.equal(view.participants[1].context.used, 50);
    svc.act(room, 'raise_limit', { guard: 'context_swap_tokens', to: 250_000, note: '继续当前会话' }, rid(), null);
    assert.equal(room.state.settings.guards.context_swap_tokens, 250_000);
    assert.deepEqual(room.state.limitRaises.at(-1) && { guard: room.state.limitRaises.at(-1)!.guard, from: room.state.limitRaises.at(-1)!.from, to: room.state.limitRaises.at(-1)!.to }, { guard: 'context_swap_tokens', from: 200_000, to: 250_000 });
  } finally { await svc.stop(); env.cleanup(); }
});

test('T61 reaching the threshold during a running turn never interrupts it; rotation starts only after acceptance', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  daemon.responder = (agent, text) => {
    if (agent.title.includes('记录员')) return { reply: validSummary(text) };
    if (text.includes('以下是重建的上下文')) return { reply: '已读' };
    // O11: gate the Claude turn instead of racing a 250 ms delay; the assertions below run while it
    // is provably still running, and only release lets the turn end.
    return { reply: '好。', ...(agent.provider === 'claude' ? { gate } : { delayMs: 5 }), usage: { contextWindowUsedTokens: agent.provider === 'claude' ? 100 : 1, contextWindowMaxTokens: 400 } };
  };
  noRecorderTools(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    start(svc, room);
    await until(() => room.state.participants[0].dispatches.some(seq => room.state.dispatches[seq].phase === 'accepted'), 2000, 'p1 running');
    const p1 = room.state.participants[0].agentId!;
    await until(() => daemon.agents.get(p1)?.status === 'running', 2000, 'p1 turn running');
    assert.equal(room.state.participants[0].rotated.length, 0);
    assert.equal(room.events.some(e => e.event === 'interrupt_requested' && e.participant_id === 'p1'), false);
    assert.ok(!room.events.some(e => e.event === 'context_swap_suggested'), '回合进行中不提醒');
    release();
    await approve(svc, room);
    await until(() => room.state.participants[0].rotated.length === 1, 5000, 'rotation after turn');
  } finally { await svc.stop(); env.cleanup(); }
});
