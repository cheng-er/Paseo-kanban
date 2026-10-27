// 0.9 R238 + §9.2/§9.3 (T351): a turn the room did not start is read back when it ends. The host's
// words become native_turn (its own entry for that participant, unseen by the others); the CLI's
// own turns (compaction, slash commands, autonomous turns) are not conversation; an unreadable turn
// says so once and is never retried.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome, until } from './helpers/fake.ts';
import { act, drive, events, eventsOf, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { PaseoAdapter } from '../server/adapter/paseo.ts';
import type { WorkerConnection } from '../server/adapter/connection.ts';
import { openStops } from '../shared/core/context.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { buildTalkView } from '../shared/core/view.ts';
import type { RoomService } from '../server/engine.ts';
import type { Room } from '../server/store.ts';

function wired(daemon: FakeDaemon, svc: RoomService) {
  daemon.onTurnStart = (agentId, turnId) => svc.onTurnStarted(agentId, turnId);
  daemon.onTurnEnd = (agentId, turnId) => { void svc.onTurnEnded(agentId, turnId); };
}
const handoverStops = (room: Room) => openStops(room.state).filter(s => s.reason === 'handover');

test('T351 a native turn becomes native_turn: every host message, the reply, usage; its own entry, unseen by the other; the stop clears; the swap check runs after it', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  wired(daemon, svc);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '走 SFTP 回传还是中继推送？');
    const claude = room.state.participants[0].agentId!;
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const turnId = daemon.nativeSend(claude, '日志要不要按天切？', { reply: '要，按天切，保留 14 天。', gate, usage: { inputTokens: 1, outputTokens: 1, contextWindowUsedTokens: 610000, contextWindowMaxTokens: 1000000 } });
    // The host adds a line while it runs (interjection): both belong to the turn.
    daemon.agents.get(claude)!.timeline.push({ type: 'user_message', text: '文件名带日期。', turnId });
    const stop = handoverStops(room)[0];
    assert.ok(stop, '回合开始时记接管停点');
    assert.equal(stop.message, 'Claude 的原生会话里有一个不是讨论室发起的回合在运行，结束前不能向它提问；如果是你在那里说的话，结束后会收进讨论室。');
    assert.equal(stop.detail.turn_id, turnId);
    release();
    await until(() => room.state.nativeTurns.length === 1, 5000, 'native turn collected');
    const line = eventsOf(room, 'native_turn')[0];
    assert.equal(line.host_text, '日志要不要按天切？\n\n文件名带日期。', '一回合两条主持人消息都进 host_text');
    assert.equal(line.reply_text, '要，按天切，保留 14 天。');
    assert.equal(line.turn_id, turnId);
    assert.equal(line.claim_seq, eventsOf(room, 'handover_claimed')[0].seq, '以 handover_claimed 的 seq 为键');
    assert.deepEqual(line.usage, { context_window_used_tokens: 610000, context_window_max_tokens: 1000000 }, '§9.3 带用量');
    assert.equal(handoverStops(room).length, 0, '收回后接管停点解除');
    await drive(svc, room, () => eventsOf(room, 'context_swap_suggested').length > 0);
    assert.equal(eventsOf(room, 'context_swap_suggested')[0].participant_id, 'p1', '原生回合的用量越过门槛后写出换会话提醒');
    const hint = openStops(room.state).find(s => s.reason === 'context_swap_suggested')!;
    act(svc, room, 'context_swap_defer', { stop_seq: hint.seq });

    // Not sent back to Claude; unseen by Codex, marked 「在原生会话里」.
    act(svc, room, 'say', { text: '按天切的话 A 端怎么取？', to: ['p1'] });
    const toClaude = Object.values(room.state.dispatches).filter(d => d.participantId === 'p1' && d.kind === 'say').at(-1)!;
    assert.equal(toClaude.text, '按天切的话 A 端怎么取？', '对本人不补发');
    await drive(svc, room, () => idle(room));
    act(svc, room, 'say', { text: '你怎么看？', to: ['p2'] });
    const toCodex = Object.values(room.state.dispatches).filter(d => d.participantId === 'p2' && d.kind === 'say').at(-1)!;
    assert.match(toCodex.text, /（在原生会话里）主持人 → 参与者甲：日志要不要按天切？\n\n文件名带日期。\n（在原生会话里）参与者甲：要，按天切，保留 14 天。/, '对别人算没看过，标「在原生会话里」');
    await drive(svc, room, () => idle(room));
    const view = buildTalkView(room.state, svc.catalog.capabilities, id => svc.liveStatus(id), new Date().toISOString(), 4000);
    assert.ok(view.timeline.some(i => i.type === 'native' && i.tag === '在原生会话里'));
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T351 §9.2 the CLI\'s own turns are not conversation: an autonomous compaction, /compact, another slash command', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  wired(daemon, svc);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '开场');
    const [claude, codex] = room.state.participants.map(p => p.agentId!);
    daemon.autonomousCompaction(codex, 28821);
    await until(() => eventsOf(room, 'context_compacted').length === 1, 5000, 'compaction noted');
    assert.equal(eventsOf(room, 'context_compacted')[0].participant_id, 'p2');
    daemon.nativeSend(claude, '/compact', { reply: '', compaction: { trigger: 'manual', preTokens: 43128 } });
    await until(() => eventsOf(room, 'context_compacted').length === 2, 5000, 'claude compaction noted');
    daemon.nativeSend(claude, '/model', { reply: 'Set model' });
    await until(() => handoverStops(room).length === 0 && eventsOf(room, 'handover_claimed').length === 3, 5000, 'stops cleared');
    await drive(svc, room, () => idle(room));
    assert.equal(eventsOf(room, 'native_turn').length, 0, '都不写 native_turn');
    assert.equal(eventsOf(room, 'native_turn_missed').length, 0, '也不写 native_turn_missed');
    assert.equal(eventsOf(room, 'context_compacted')[1].pre_tokens, 43128);
    // The next room read does not count the same compactions again.
    act(svc, room, 'say', { text: '压缩之后问一句', to: ['p2'] });
    await drive(svc, room, () => idle(room));
    act(svc, room, 'say', { text: '压缩之后问一句', to: ['p1'] });
    await drive(svc, room, () => idle(room));
    assert.equal(eventsOf(room, 'context_compacted').length, 2);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T351 §10.1 the host\'s real words and an automatic compaction in one turn: native_turn and context_compacted, the stop clears', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  wired(daemon, svc);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '走 SFTP 回传还是中继推送？');
    const claude = room.state.participants[0].agentId!;
    const turnId = daemon.nativeSend(claude, '断线重传要不要做断点续传？', { reply: '要，按块记偏移。', compaction: { trigger: 'auto', preTokens: 612000 } });
    await until(() => handoverStops(room).length === 0 && room.state.nativeTurns.length === 1, 5000, 'native turn collected');
    await drive(svc, room, () => idle(room));
    const native = eventsOf(room, 'native_turn');
    assert.equal(native.length, 1, '主持人的话照常收进房间');
    assert.equal(native[0].host_text, '断线重传要不要做断点续传？');
    assert.equal(native[0].reply_text, '要，按块记偏移。');
    assert.equal(native[0].turn_id, turnId);
    const compacted = eventsOf(room, 'context_compacted');
    assert.equal(compacted.length, 1, '同一回合的压缩另记一条');
    assert.deepEqual({ who: compacted[0].participant_id, source: compacted[0].source, trigger: compacted[0].trigger, pre: compacted[0].pre_tokens }, { who: 'p1', source: 'timeline', trigger: 'auto', pre: 612000 });
    assert.equal(eventsOf(room, 'native_turn_missed').length, 0);
    assert.equal(eventsOf(room, 'stop_cleared').filter(e => e.reason === 'handover').at(-1)!.action, 'native_collected');
    // The compaction re-opens: the next package to Claude carries the opening again (rules stay in its system prompt).
    act(svc, room, 'say', { text: '那块大小多少合适？', to: ['p1'] });
    const next = Object.values(room.state.dispatches).filter(d => d.participantId === 'p1' && d.kind === 'say').at(-1)!;
    assert.ok(next.context?.intro, '压缩后下一包重带开场信息');
    assert.ok(next.text.endsWith('【主持人】那块大小多少合适？'));
    assert.ok(!next.text.includes('断点续传'), '原生回合是它自己的，不补发');
    await drive(svc, room, () => idle(room));
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T351 unreadable native turns: closed meanwhile (never read), claimed before a restart (not read) — one line each, no retry', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  wired(daemon, svc);
  let fresh: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '开场');
    const claude = room.state.participants[0].agentId!;
    const gate = new Promise<void>(() => {});
    const turnId = daemon.nativeSend(claude, '这句会在关闭时丢掉', { reply: 'x', gate });
    daemon.restart(); // the session closes while the turn runs
    await drive(svc, room, () => room.state.participants[0].closedObserved);
    await svc.onTurnEnded(claude, turnId);
    assert.equal(eventsOf(room, 'native_turn_missed').length, 1);
    assert.match(eventsOf(room, 'native_turn_missed')[0].reason, /关闭或归档/);
    assert.ok(!daemon.turnReads.length, '已关闭的会话不读');
    assert.equal(handoverStops(room).length, 0);
    const view = buildTalkView(room.state, svc.catalog.capabilities, id => svc.liveStatus(id), new Date().toISOString(), 4000);
    assert.ok(view.timeline.some(i => i.type === 'event' && i.text.startsWith('Claude 原生会话里的这一轮没能收进讨论室')), '有系统行');
    await svc.onTurnEnded(claude, turnId);
    assert.equal(eventsOf(room, 'native_turn_missed').length, 1, '不重试');

    // A claim made by an earlier worker run: the new worker does not read it.
    const room2 = svc.createRoom(spec(env.project, { shortName: 'room-test-native2' }));
    await open(svc, room2, '开场');
    const codex = room2.state.participants[1].agentId!;
    daemon.nativeSend(codex, '重启前开始的一轮', { reply: 'y', gate });
    assert.equal(handoverStops(room2).length, 1);
    await svc.stop();
    fresh = service(daemon);
    wired(daemon, fresh);
    fresh.start();
    const loaded = fresh.store.get(room2.id)!;
    assert.equal(eventsOf(loaded, 'native_turn_missed').length, 1, 'worker 重建后遇到旧接管不读');
    assert.match(eventsOf(loaded, 'native_turn_missed')[0].reason, /插件重启过/);
    assert.equal(handoverStops(loaded).length, 0);
    for (const r of [room, loaded]) assert.deepEqual(validateEvents(events(r)), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T351 the adapter reads a native turn and a room reply with the same code: all assistant text plus plan submissions', async () => {
  const entries = [
    { seqStart: 1, turnId: 't1', item: { type: 'user_message', messageId: 'dr-room-1', text: '房间的问题' } },
    { seqStart: 2, turnId: 't1', item: { type: 'assistant_message', text: '先看看。' } },
    { seqStart: 3, turnId: 't1', item: { type: 'tool_call', callId: 'c1', detail: { type: 'plan', text: '计划正文' } } },
    { seqStart: 4, turnId: 't1', item: { type: 'assistant_message', text: '结论。' } },
    { seqStart: 5, turnId: 't2', item: { type: 'user_message', text: '原生的问题' } },
    { seqStart: 6, turnId: 't2', item: { type: 'user_message', text: '插一句' } },
    { seqStart: 7, turnId: 't2', item: { type: 'assistant_message', text: '先看看。' } },
    { seqStart: 8, turnId: 't2', item: { type: 'tool_call', callId: 'c2', detail: { type: 'plan', text: '计划正文' } } },
    { seqStart: 9, turnId: 't2', item: { type: 'assistant_message', text: '结论。' } },
    { seqStart: 10, turnId: 'autonomous-x', item: { type: 'compaction', status: 'loading', trigger: 'manual' } },
    { seqStart: 11, turnId: 'autonomous-x', item: { type: 'compaction', status: 'completed', trigger: 'manual' } },
  ];
  const connection = {
    status: 'connected',
    api: { agents: { ref: () => ({ timeline: { refetch: async () => ({ entries, hasOlder: false, startCursor: null }) } }) } },
    raw: { fetchAgent: async () => ({ agent: { lastUsage: { contextWindowUsedTokens: 25000, contextWindowMaxTokens: 1000000 } } }) },
  } as unknown as WorkerConnection;
  const adapter = new PaseoAdapter(connection, { epoch: () => 'test-boot' });
  adapter.observeTurn('a'); // This fixture represents an observed, open turn.
  const reply = await adapter.readReply('a', 'dr-room-1');
  const native = await adapter.readTurn('a', 't2');
  assert.equal(native.text, reply.text, 'reply_text 与 readReply 口径一致');
  assert.equal(native.text, '先看看。\n\n结论。\n\n【计划提交】\n计划正文');
  assert.deepEqual(native.hostTexts, ['原生的问题', '插一句']);
  assert.deepEqual(native.usage, { contextWindowUsedTokens: 25000, contextWindowMaxTokens: 1000000 });
  assert.deepEqual((await adapter.readTurn('a', 'autonomous-x')).compactions.map(c => c.seq), [11]);
  assert.deepEqual(reply.compactions?.map(c => c.seq), [11], '房间回复的扫描也看到回合之外的压缩');
});
