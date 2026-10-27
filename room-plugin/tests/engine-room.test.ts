// The one room through the engine, against the in-memory daemon (任务单 v4 R5–R19, R26–R33, T6.3, T6.4, T10–T13).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeDaemon, tempHome, until } from './helpers/fake.ts';
import { loadCatalog, dataHome } from '../server/config.ts';
import { RoomService, type CreateSpec } from '../server/engine.ts';
import { readJsonl, type Room } from '../server/store.ts';
import { RoomRpc } from '../server/rpc.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { batchBoundaries, currentSummary, holdings, openStops } from '../shared/core/context.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { roomActions } from '../shared/core/flow.ts';
import { dateStamp, expandDirTemplate, pathInside } from '../shared/core/paths.ts';
import type { RoomEvent } from '../shared/core/record.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const rid = () => `req-room-${Date.now()}-${++n}`;

function service(daemon: FakeDaemon, tweak?: (c: ReturnType<typeof loadCatalog>) => void) {
  const catalog = loadCatalog(ROOT);
  catalog.defaults.worker.tickMs = 15;
  catalog.defaults.worker.waitSliceMs = 50;
  tweak?.(catalog);
  return new RoomService({ adapter: daemon, log: () => {}, catalog });
}

const spec = (project: string, extra: Partial<CreateSpec> = {}): CreateSpec => ({
  template: 'room', shortName: 'room-test-r', projectDir: project,
  participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }, { provider: 'kimi', model: null, mode: 'plan' }],
  ...extra,
});

/** Participants answer with their name; the recorder writes a valid summary citing the first seq it was given. */
function answers(daemon: FakeDaemon, opts: { recorder?: (text: string) => string; delay?: Record<string, number> } = {}) {
  daemon.responder = (agent, text) => {
    if (text.includes('· 记录员 · 写第')) {
      const seqs = [...text.matchAll(/^（seq (\d+)）/gm)].map(m => Number(m[1]));
      const first = seqs[seqs.length - 1] ?? 1;
      return { reply: opts.recorder ? opts.recorder(text) : `<<<摘要>>>\n## 主持人的决定\n无\n## 各方立场与改变\n- 参与者乙认为 90 天（seq ${first}）\n## 未解决\n无\n## 证据与事实\n无\n## 待办\n无\n<<<摘要结束>>>` };
    }
    if (text.includes('以下是重建的上下文')) return { reply: '已读' };
    return { reply: `${agent.title} 的回答`, delayMs: opts.delay?.[agent.provider] ?? 5 };
  };
}

// The fake daemon adds one read tool call per turn; the recorder check counts tools, so recorder turns must have none.
function noToolsForRecorder(daemon: FakeDaemon) {
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId) => {
    const r = await read(agentId, messageId);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r;
  };
}

const act = (svc: RoomService, room: Room, action: string, payload: Record<string, unknown> = {}) => svc.act(room, action, payload, rid(), null);
const idle = (room: Room) => !Object.values(room.state.dispatches).some(d => ['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase));
const events = (room: Room) => readJsonl(room.jsonlPath).events;
const says = (room: Room, pid?: string) => Object.values(room.state.dispatches).filter(d => d.kind === 'say' && (!pid || d.participantId === pid));

async function started(svc: RoomService, room: Room, text = '题目：日志保留多久？') {
  act(svc, room, 'start', { text });
  await until(() => idle(room) && room.state.replies.length === 3, 5000, 'topic answered');
}

test('R15 the default recorder is Claude Plan from the capability table; without the flag it is the first unused provider', () => {
  const env = tempHome();
  try {
    const svc = service(new FakeDaemon());
    const room = svc.createRoom(spec(env.project));
    const created = room.events[0] as Extract<RoomEvent, { event: 'room_created' }>;
    assert.equal(created.recorder?.provider, 'claude');
    assert.equal(created.recorder?.mode, 'plan');
    assert.deepEqual(created.participants.map(p => p.alias), ['甲', '乙', '丙']);
    assert.equal(created.protocol, 'room-1');
    const unflagged = service(new FakeDaemon(), c => { for (const e of c.capabilities!.entries) e.defaultFor = e.defaultFor.filter(d => d !== 'recorder'); });
    const other = unflagged.createRoom(spec(env.project, { shortName: 'room-test-r2', recordDir: path.join(env.project, 'r2') }));
    assert.equal((other.events[0] as Extract<RoomEvent, { event: 'room_created' }>).recorder?.provider, 'grok');
    const all = unflagged.createRoom(spec(env.project, { shortName: 'room-test-r3', recordDir: path.join(env.project, 'r3'), participants: ['claude', 'codex', 'kimi', 'grok'].map(p => ({ provider: p, model: null, mode: null })) }));
    assert.equal((all.events[0] as Extract<RoomEvent, { event: 'room_created' }>).recorder?.provider, 'claude');
    assert.throws(() => svc.createRoom({ ...spec(env.project), template: 'implementation' } as unknown as CreateSpec), /实施房间已停用/);
  } finally { env.cleanup(); }
});

test('R5/R6 the first sentence goes to everyone; a question in each mode writes a batch, a frozen snapshot and one package per recipient; replay does not repeat', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    assert.ok(!events(room).some(e => e.event === 'pin_changed'), '0.9 R237：开场不再自动钉住');
    assert.equal(says(room).length, 3);
    const req = rid();
    svc.act(room, 'say', { to: ['p1'], text: '甲：你怎么看', mode: 'auto' }, req, null);
    const again = new RoomRpc(svc, () => 'connected');
    const dup = await again.act({ requestId: req, roomId: room.id, action: 'say', payload: { to: ['p1'], text: '甲：你怎么看', mode: 'auto' }, baseSeq: null });
    assert.equal(dup.duplicate, true);
    assert.equal(room.state.batches.length, 2, '同一 requestId 不再开批次');
    const p1 = says(room, 'p1').at(-1)!;
    // 0.9 (R231, 原型第 3 步): answers given side by side stay independent — 甲 is not behind on
    // 乙、丙's answers to the same question, so its package is exactly the host's words.
    assert.equal(p1.context!.raw.length, 0, '同一问并排的回答不自动补给另一家');
    assert.equal(p1.text, '甲：你怎么看');
    assert.throws(() => act(svc, room, 'say', { to: ['p1'], text: '再问', mode: 'auto' }), /Claude (还在回答上一个问题|的上一条还没送达)/);
    await until(() => idle(room), 5000, 'p1 answered');
    act(svc, room, 'say', { to: ['p2'], text: '乙：只看这条', mode: 'quote', quote_seqs: [room.state.replies[0].seq] });
    act(svc, room, 'say', { to: ['p3'], text: '丙：不附带', mode: 'none' });
    await until(() => idle(room), 5000, 'answered');
    const quote = says(room, 'p2').at(-1)!.context!;
    assert.deepEqual(quote.quote.map(q => q.seq), [room.state.replies[0].seq]);
    assert.equal(quote.raw.length, 0);
    assert.equal(quote.summary, null);
    assert.equal(says(room, 'p3').at(-1)!.text, '丙：不附带', '0.9 R231：不附带且没有别的要补时，包就是原话');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('R12 preview equals the package that freezes right after it when no summary update is involved', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    const rpc = new RoomRpc(svc, () => 'connected');
    const preview = rpc.preview({ kind: 'ask', roomId: room.id, to: ['p1', 'p2'], text: '甲乙：预览一下 @{p3} 的说法', mode: 'auto', mentions: ['p3'] });
    assert.equal(preview.ok, true);
    act(svc, room, 'say', { to: ['p1', 'p2'], text: '甲乙：预览一下 @{p3} 的说法', mode: 'auto', mentions: ['p3'] });
    for (const pid of ['p1', 'p2']) {
      const sent = says(room, pid).at(-1)!;
      const shown = preview.packages.find(p => p.participantId === pid) as { text: string; groups: unknown[] };
      assert.equal(shown.text, sent.text, `${pid} 的预览与冻结正文相同`);
      assert.ok(shown.groups.length > 0);
    }
    assert.match(says(room, 'p1').at(-1)!.text, /预览一下 @参与者丙 的说法/, '芯片在包里渲染为称呼');
    const packages = rpc.packages({ roomId: room.id, batchId: room.state.batches.at(-1)!.id });
    assert.equal(packages.packages.length, 2);
  } finally { await svc.stop(); env.cleanup(); }
});

test('R9/R10 cc goes out once as background; pins, revocation and replacement; a pin over pinned_chars is refused; T6.3 a queued package is replaced, an accepted one is not', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon, { delay: { kimi: 400 } });
  const svc = service(daemon, c => { c.defaults.context.pinned_chars = 120; });
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    // 0.9 (R237): the topic is no longer pinned at the start; pin it by hand for the replacement below.
    act(svc, room, 'pin', { seq: room.state.hostMessages[0].seq });
    act(svc, room, 'cc', { to: ['p1'], text: '背景：先别改文件' });
    act(svc, room, 'say', { to: ['p1'], text: '甲：问', mode: 'auto' });
    await until(() => idle(room), 5000, 'p1');
    assert.equal(says(room, 'p1').at(-1)!.text.split('背景：先别改文件').length - 1, 1);
    const cc = room.state.hostMessages.find(m => m.kind === 'cc')!.seq;
    assert.throws(() => act(svc, room, 'pin', { seq: cc + 1000 }), /只能钉住主持人的消息/);
    const long = room.state.hostMessages.length;
    act(svc, room, 'cc', { to: ['p1', 'p2', 'p3'], text: '长'.repeat(200) });
    assert.throws(() => act(svc, room, 'pin', { seq: room.state.hostMessages[long].seq }), /超过上限 120 字/);
    // Kimi is slow: its package is accepted and running; Codex's is queued behind the send loop only for an instant, so hold it.
    daemon.isConnected = false;
    act(svc, room, 'say', { to: ['p2', 'p3'], text: '乙丙：一起答', mode: 'auto' });
    const before = says(room, 'p2').at(-1)!;
    assert.equal(before.phase, 'queued');
    act(svc, room, 'pin', { seq: cc });
    const replaced = says(room, 'p2').filter(d => d.batchId === before.batchId);
    assert.equal(replaced.length, 2, '排队中的派活被取代并重新生成');
    assert.equal(room.state.dispatches[before.seq].phase, 'superseded');
    assert.match(replaced.at(-1)!.text, /背景：先别改文件/);
    daemon.isConnected = true;
    svc.kick();
    await until(() => idle(room), 5000, 'batch answered');
    const topicPin = room.state.pins[0].id;
    const ccPin = room.state.pins.find(p => p.sourceSeq === cc)!.id;
    act(svc, room, 'unpin', { pin_id: ccPin });
    act(svc, room, 'say', { to: ['p2'], text: '乙：再问', mode: 'none' });
    await until(() => idle(room), 5000, 'p2');
    assert.match(says(room, 'p2').at(-1)!.text, /【约束变更】约束「背景：先别改文件」已撤销。/, `seq ${cc}`);
    act(svc, room, 'replace_pin', { pin_id: topicPin, seq: cc });
    assert.equal(room.state.pins.find(p => p.id === topicPin)!.replacedBy !== null, true);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('R13/R14 focus goes into the next header; final versions count up and unmarking keeps the number', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    assert.throws(() => act(svc, room, 'focus', { text: '长'.repeat(121) }), /不超过 120 字/);
    act(svc, room, 'focus', { text: '只谈保留期限' });
    act(svc, room, 'say', { to: ['p1'], text: '甲', mode: 'none' });
    // 0.9 (R231): no header line any more — a focus change reaches each participant once.
    assert.equal(says(room, 'p1').at(-1)!.text, '【焦点】当前焦点：只谈保留期限\n\n【主持人】甲');
    await until(() => idle(room), 5000, 'p1');
    const [a, b] = room.state.replies;
    act(svc, room, 'mark_final', { reply_seq: a.seq });
    act(svc, room, 'mark_final', { reply_seq: b.seq });
    assert.deepEqual(room.state.finals.map(f => f.version), [1, 2]);
    act(svc, room, 'unmark_final', { reply_seq: b.seq });
    act(svc, room, 'mark_final', { reply_seq: b.seq });
    assert.deepEqual(room.state.finals.map(f => f.version), [1, 2, 3]);
    assert.throws(() => act(svc, room, 'mark_final', { reply_seq: room.state.hostMessages[0].seq }), /只能把参与者的回复/);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('R16/T6.4 over the window a question waits for the recorder; withdrawing it before freeze keeps the summary and sends nothing', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  noToolsForRecorder(daemon);
  let release: (() => void) | null = null;
  answers(daemon);
  const base = daemon.responder;
  daemon.responder = (agent, text) => {
    const r = base(agent, text, '');
    if (agent.title.includes('记录员')) return { ...r, delayMs: 300 };
    return { ...r, reply: '长回答'.repeat(80) };
  };
  // 0.9: 甲 is only behind on 乙's second answer (the side-by-side topic answers count as seen),
  // so the window is set below that one answer.
  const svc = service(daemon, c => { c.defaults.context.catchup_chars = 200; });
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    act(svc, room, 'say', { to: ['p2'], text: '乙', mode: 'auto' });
    await until(() => idle(room), 5000, 'p2');
    act(svc, room, 'say', { to: ['p1'], text: '甲：第三次提问', mode: 'auto' });
    const batch = room.state.batches.at(-1)!;
    assert.equal(batch.frozen, null, '等摘要时不冻结');
    const compact = Object.values(room.state.dispatches).find(d => d.kind === 'compact');
    assert.ok(compact?.compact?.batch_id === batch.id);
    assert.ok(batchBoundaries(room.state).includes(compact!.compact!.to_seq));
    assert.throws(() => act(svc, room, 'say', { to: ['p1'], text: '甲又问', mode: 'auto' }), /在等摘要更新/);
    act(svc, room, 'withdraw', { batch_id: batch.id });
    await until(() => room.state.summaries.length === 1, 5000, 'summary stored');
    await new Promise(r => setTimeout(r, 200));
    assert.equal(says(room, 'p1').filter(d => d.batchId === batch.id).length, 0, '撤回的批次不发送');
    assert.equal(currentSummary(room.state)!.author, 'recorder');
    assert.deepEqual(validateEvents(events(room)), []);
    void release;
  } finally { await svc.stop(); env.cleanup(); }
});

test('R17 「现在更新」 extends to the newest boundary; nothing new makes it unavailable', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  noToolsForRecorder(daemon);
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    act(svc, room, 'summary_update');
    await until(() => room.state.summaries.length === 1, 5000, 'summary');
    assert.equal(room.state.summaries[0].throughSeq, Math.max(...room.state.replies.filter(r => r.participantId !== 'recorder').map(r => r.seq)));
    assert.throws(() => act(svc, room, 'summary_update'), /没有新的对话可以写进摘要/);
    const recorder = room.state.recorder!;
    assert.ok(recorder.agentId, '记录员第一次需要摘要时才创建');
    assert.match(daemon.agents.get(recorder.agentId!)!.title, /^记录员 · \[讨论室\]/);
  } finally { await svc.stop(); env.cleanup(); }
});

test('R18/T13 four kinds of recorder failure are recorded; the same input is not re-run automatically; the four answers each work', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  noToolsForRecorder(daemon);
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    for (const fault of ['missing_block', 'missing_section', 'bad_citation', 'tools_used'] as const) {
      svc.catalog.defaults.debug.recorderFault = fault;
      const stopsBefore = openStops(room.state).filter(s => s.reason === 'summary_failed').length;
      if (stopsBefore === 0) act(svc, room, 'summary_update');
      else act(svc, room, 'summary_retry', { stop_seq: openStops(room.state).find(s => s.reason === 'summary_failed')!.seq });
      await until(() => room.state.summaryFailures.some(f => f.reason === fault), 5000, fault);
    }
    svc.catalog.defaults.debug.recorderFault = null;
    const failuresBefore = room.state.summaryFailures.length;
    const stop = openStops(room.state).find(s => s.reason === 'summary_failed')!;
    act(svc, room, 'summary_skip', { stop_seq: stop.seq });
    // Same input again: refused without dispatching.
    act(svc, room, 'summary_update');
    await new Promise(r => setTimeout(r, 150));
    assert.equal(Object.values(room.state.dispatches).filter(d => d.kind === 'compact').length, 4, '同一输入不自动重跑');
    assert.equal(room.state.summaryFailures.length, failuresBefore);
    const again = openStops(room.state).find(s => s.reason === 'summary_failed')!;
    act(svc, room, 'summary_write', { stop_seq: again.seq, text: '## 主持人的决定\n无\n## 各方立场与改变\n无\n## 未解决\n无\n## 证据与事实\n无\n## 待办\n无' });
    assert.equal(currentSummary(room.state)!.author, 'host');
    assert.equal(openStops(room.state).filter(s => s.reason === 'summary_failed').length, 0);
    // Withdraw as the fourth answer: a batch that waits on a failing update.
    act(svc, room, 'say', { to: ['p2'], text: '乙：长一点', mode: 'auto' });
    await until(() => idle(room), 5000, 'p2');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('R19/T9.1 a correction needs a note, keeps through_seq, and holders of the old version are listed', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  noToolsForRecorder(daemon);
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }, { provider: 'kimi', model: null, mode: 'plan' }, { provider: 'grok', model: null, mode: null }] }));
    act(svc, room, 'start', { text: '题目', to: ['p1', 'p2', 'p3'] });
    svc.start();
    await until(() => idle(room) && room.state.replies.length === 3, 5000, 'topic');
    act(svc, room, 'summary_update');
    await until(() => room.state.summaries.length === 1, 5000, 'summary');
    act(svc, room, 'say', { to: ['p4'], text: '丁：第一次被问', mode: 'auto' });
    await until(() => idle(room), 5000, 'p4');
    assert.equal(holdings(room.state, 'p4').summary?.revision, 1);
    assert.throws(() => act(svc, room, 'summary_correct', { text: '改过的摘要', note: '' }), /更正要写说明/);
    act(svc, room, 'summary_correct', { text: '## 主持人的决定\n改过', note: '主持人更正了决定' });
    const view = buildTalkView(room.state, svc.catalog.capabilities, () => 'idle', new Date().toISOString(), 4000);
    assert.deepEqual(view.summary.holdersOld, ['Grok']);
    assert.equal(room.state.summaries[1].throughSeq, room.state.summaries[0].throughSeq);
    act(svc, room, 'say', { to: ['p4'], text: '丁：再问', mode: 'none' });
    assert.match(says(room, 'p4').at(-1)!.text, /主持人更正（第 2 版）：主持人更正了决定/);
    await until(() => idle(room), 5000, 'p4 again');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('R26/R27 ask_limit=3 refuses the fourth question; raising needs a reason and changes only that limit; token budget blocks the same way', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { guards: { ask_limit: 3 } }));
    svc.start();
    await started(svc, room);
    act(svc, room, 'say', { to: ['p1'], text: '二', mode: 'none' });
    act(svc, room, 'say', { to: ['p2'], text: '三', mode: 'none' });
    assert.ok(openStops(room.state).some(s => s.reason === 'ask_limit'));
    assert.throws(() => act(svc, room, 'say', { to: ['p3'], text: '四', mode: 'none' }), /提问已到上限 3 次/);
    assert.throws(() => act(svc, room, 'raise_limit', { guard: 'ask_limit', to: 5, note: '' }), /要写理由/);
    const budget = room.state.settings.guards.token_budget;
    const req = rid();
    svc.act(room, 'raise_limit', { guard: 'ask_limit', to: 5, note: '还要确认一件事' }, req, null);
    const dup = await new RoomRpc(svc, () => 'connected').act({ requestId: req, roomId: room.id, action: 'raise_limit', payload: { guard: 'ask_limit', to: 5, note: '还要确认一件事' }, baseSeq: null });
    assert.equal(dup.duplicate, true);
    assert.equal(room.state.limitRaises.length, 1);
    assert.equal(room.state.settings.guards.token_budget, budget, '另一项不变');
    act(svc, room, 'say', { to: ['p3'], text: '四', mode: 'none' });
    await until(() => idle(room), 5000, 'answered');
    const tokens = svc.createRoom(spec(env.project, { shortName: 'room-test-t', recordDir: path.join(env.project, 't'), guards: { token_budget: 100 } }));
    await started(svc, tokens);
    await until(() => openStops(tokens.state).some(s => s.reason === 'token_limit'), 5000, 'token stop');
    assert.throws(() => act(svc, tokens, 'say', { to: ['p1'], text: '再问', mode: 'none' }), /token 已到上限/);
    act(svc, tokens, 'raise_limit', { guard: 'token_budget', to: 100000, note: '预算不够' });
    act(svc, tokens, 'say', { to: ['p1'], text: '再问', mode: 'none' });
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('R28/R29 finishing writes 结论.md with every section and closes; the record validates and renders; abandon writes no conclusion', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  noToolsForRecorder(daemon);
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    act(svc, room, 'mark_final', { reply_seq: room.state.replies[1].seq });
    assert.throws(() => act(svc, room, 'finish', { note: '' }), /结语不能为空/);
    act(svc, room, 'finish', { note: '采用 90 天', final_summary: true });
    await until(() => Boolean(room.state.closed), 5000, 'closed');
    const md = fs.readFileSync(path.join(room.recordDir, '结论.md'), 'utf8');
    for (const heading of ['## 题目', '## 结语', '## 参与者', '## 房间约束', '## 早先对话摘要', '## 最终版本', '## 对话原文', '## 用量', '## 补送时被节选或省略过的条目', '## 记录文件']) assert.ok(md.includes(heading), heading);
    assert.match(md, /v1 · Codex（参与者乙）/);
    assert.equal(room.state.summaries.length, 1, '结束前更新了摘要');
    const all = events(room);
    assert.deepEqual(validateEvents(all), []);
    const rendered = renderRoomMarkdown(all);
    for (const bit of ['批次 b', '冻结', '附带方式 自动', '摘要第 1 版', '标为最终版本 v1', '主持人结束房间']) assert.ok(rendered.includes(bit), bit);
    const other = svc.createRoom(spec(env.project, { shortName: 'room-test-a', recordDir: path.join(env.project, 'a') }));
    act(svc, other, 'abandon');
    assert.equal(other.state.closed?.outcome, 'abandoned');
    assert.ok(!fs.existsSync(path.join(other.recordDir, '结论.md')));
  } finally { await svc.stop(); env.cleanup(); }
});

test('T10.1 a question waiting for the recorder survives a plugin restart: no batch lost, no duplicate package', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  noToolsForRecorder(daemon);
  answers(daemon);
  const base = daemon.responder;
  daemon.responder = (agent, text) => ({ ...base(agent, text, ''), ...(agent.title.includes('记录员') ? { delayMs: 200 } : { reply: '长回答'.repeat(80) }) });
  // 0.9: 甲 is only behind on 乙's second answer (side-by-side topic answers count as seen).
  const tweak = (c: ReturnType<typeof loadCatalog>) => { c.defaults.context.catchup_chars = 200; };
  const first = service(daemon, tweak);
  const room = first.createRoom(spec(env.project));
  first.start();
  await started(first, room);
  first.act(room, 'say', { to: ['p2'], text: '乙', mode: 'auto' }, rid(), null);
  await until(() => idle(room), 5000, 'p2');
  first.act(room, 'say', { to: ['p1'], text: '甲：第三次', mode: 'auto' }, rid(), null);
  const batchId = room.state.batches.at(-1)!.id;
  await first.stop();
  const second = service(daemon, tweak);
  try {
    second.start();
    const reloaded = second.store.get(room.id)!;
    await until(() => Boolean(reloaded.state.batches.find(b => b.id === batchId)?.frozen), 8000, 'batch frozen after restart');
    await until(() => idle(reloaded), 5000, 'answered');
    assert.equal(says(reloaded, 'p1').filter(d => d.batchId === batchId).length, 1);
    assert.deepEqual(validateEvents(events(reloaded)), []);
  } finally { await second.stop(); env.cleanup(); }
});

test('T10.2 a daemon restart during the recorder turn becomes a summary failure', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  noToolsForRecorder(daemon);
  answers(daemon);
  const base = daemon.responder;
  daemon.responder = (agent, text) => ({ ...base(agent, text, ''), ...(agent.title.includes('记录员') ? { delayMs: 60_000 } : {}) });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    act(svc, room, 'summary_update');
    await until(() => Object.values(room.state.dispatches).some(d => d.kind === 'compact' && d.phase === 'accepted'), 5000, 'recorder running');
    daemon.restart();
    await until(() => room.state.summaryFailures.some(f => f.reason === 'canceled'), 5000, 'failure');
    assert.ok(openStops(room.state).some(s => s.reason === 'summary_failed'));
  } finally { await svc.stop(); env.cleanup(); }
});

test('T11.1 a Kimi Plan participant is rebuilt from the batch snapshot with its own entries, then gets the package without repeating them', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    act(svc, room, 'say', { to: ['p1'], text: '甲', mode: 'none' });
    await until(() => idle(room), 5000, 'p1');
    daemon.restart();
    await until(() => room.state.participants.find(p => p.provider === 'kimi')!.closedObserved, 5000, 'closed seen');
    act(svc, room, 'say', { to: ['p3'], text: '丙：重启后', mode: 'auto' });
    await until(() => idle(room) && room.state.participants[2].rebuilt.length === 1, 5000, 'rebuilt');
    const rebuild = Object.values(room.state.dispatches).find(d => d.kind === 'rebuild')!;
    assert.equal(rebuild.context!.mode, 'rebuild');
    const own = room.state.replies.find(r => r.participantId === 'p3')!.seq;
    assert.ok(rebuild.context!.raw.some(r => r.seq === own), '重建包含自己的条目');
    const task = says(room, 'p3').filter(d => d.phase !== 'superseded').at(-1)!;
    const overlap = task.context!.raw.filter(r => rebuild.context!.raw.some(x => x.seq === r.seq));
    assert.deepEqual(overlap, [], '随后的包不重复重建包内容');
    assert.ok(Object.values(room.state.dispatches).some(d => d.phase === 'superseded'));
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T12 a slow answer is pointed out once and not skipped; an interrupt waits for confirmation', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon, { delay: { codex: 400 } });
  const svc = service(daemon, c => { c.defaults.guards.discussion_turn_minutes = 0.002; });
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    act(svc, room, 'start', { text: '题目' });
    await until(() => openStops(room.state).some(s => s.reason === 'turn_timeout'), 5000, 'notice');
    await until(() => idle(room), 5000, 'answered');
    assert.equal(room.state.replies.length, 3, '超时只提示，回复照常记入');
    assert.equal(room.state.stops.filter(s => s.reason === 'turn_timeout').length >= 1, true);
    act(svc, room, 'say', { to: ['p2'], text: '乙：慢慢答', mode: 'none' });
    await until(() => says(room, 'p2').at(-1)!.phase === 'accepted', 5000, 'running');
    act(svc, room, 'interrupt', { participantId: 'p2' });
    await until(() => room.state.participants[1].interruptPending && idle(room), 5000, 'interrupted');
    assert.throws(() => act(svc, room, 'say', { to: ['p2'], text: '再问', mode: 'none' }), /中断还没确认/);
    act(svc, room, 'confirm_interrupt', { participantId: 'p2' });
    act(svc, room, 'say', { to: ['p2'], text: '再问', mode: 'none' });
  } finally { await svc.stop(); env.cleanup(); }
});

test('R32 validation: a through_seq off a batch boundary and a batch_id without a freeze are reported with line numbers', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  noToolsForRecorder(daemon);
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    act(svc, room, 'summary_update');
    await until(() => room.state.summaries.length === 1, 5000, 'summary');
    const good = events(room);
    assert.deepEqual(validateEvents(good), []);
    const broken = good.map(e => (e.event === 'summary_revision' ? { ...e, through_seq: e.through_seq - 1 } : e));
    const issues = validateEvents(broken);
    assert.ok(issues.some(i => /不在批次边界上/.test(i.message) && i.line === good.findIndex(e => e.event === 'summary_revision') + 1), JSON.stringify(issues));
    const orphan = good.map(e => (e.event === 'dispatch_queued' && e.kind === 'say' ? { ...e, batch_id: 'b999' } : e));
    assert.ok(validateEvents(orphan).some(i => /没有 batch_frozen/.test(i.message)));
    const twice = good.map(e => (e.event === 'summary_revision' ? { ...e, revision: 3 } : e));
    assert.ok(validateEvents(twice).some(i => /摘要版本不连续/.test(i.message)));
  } finally { await svc.stop(); env.cleanup(); }
});

test('T39 default record dirs land under {data}\\records; suffixes; filled jsonl still errors', () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  try {
    const a = svc.createRoom(spec(env.project, { shortName: 'room-test-dup' }));
    const b = svc.createRoom(spec(env.project, { shortName: 'room-test-dup' }));
    const c = svc.createRoom(spec(env.project, { shortName: 'room-test-dup' }));
    const root = path.join(dataHome(), 'records');
    assert.ok(pathInside(root, a.recordDir), a.recordDir);
    assert.equal(b.recordDir, `${a.recordDir}-2`);
    assert.equal(c.recordDir, `${a.recordDir}-3`);
    const templated = svc.createRoom(spec(env.project, { shortName: 'room-test-hand-template', recordDir: '{project}\\hand-template-{short}' }));
    assert.equal(templated.recordDir, path.join(env.project, 'hand-template-room-test-hand-template'));
    const taken = path.join(env.project, 'hand-filled');
    fs.mkdirSync(taken, { recursive: true });
    fs.writeFileSync(path.join(taken, 'room.jsonl'), '{}\n');
    assert.throws(() => svc.createRoom(spec(env.project, { shortName: 'room-test-hand', recordDir: taken })), /已经有 room.jsonl/);
  } finally { env.cleanup(); }
});

test('T40 conclusion export: success, suffix, fault, missing project, skip in-project, skip abandon', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon);
  const svc = service(daemon);
  try {
    svc.start();
    const ok = svc.createRoom(spec(env.project, { shortName: 'room-test-exp' }));
    await started(svc, ok);
    const intended = path.resolve(expandDirTemplate(svc.catalog.defaults.conclusionExportDirTemplate, {
      project: env.project, date: dateStamp(new Date(ok.state.createdAt), svc.catalog.defaults.timezone), short: ok.state.shortName,
    }));
    fs.mkdirSync(intended, { recursive: true });
    act(svc, ok, 'finish', { note: '导出' });
    await until(() => Boolean(ok.state.closed), 5000, 'exported close');
    const destDir = path.dirname(ok.state.conclusionExport!.path);
    assert.equal(destDir, `${intended}-2`);
    const copy = fs.readFileSync(ok.state.conclusionExport!.path, 'utf8');
    assert.ok(copy.startsWith(`讨论过程记录：${path.resolve(ok.recordDir)}\n`));
    assert.equal(ok.state.conclusionExport!.error, null);
    assert.equal(ok.state.conclusionExport!.replaced, false);
    assert.equal(roomActions(ok.state).find(a => a.id === 'export_conclusion')!.enabled, false);
    assert.deepEqual(validateEvents(events(ok)), []);
    assert.equal(renderRoomMarkdown(events(ok)), fs.readFileSync(path.join(ok.recordDir, 'room.md'), 'utf8'));

    const inside = svc.createRoom(spec(env.project, { shortName: 'room-test-in', recordDir: path.join(env.project, 'in-rec') }));
    await started(svc, inside, '题目：记录在项目里');
    act(svc, inside, 'finish', { note: '不导出' });
    await until(() => Boolean(inside.state.closed), 5000, 'inside close');
    assert.equal(inside.state.conclusionExport, null);
    assert.ok(!events(inside).some(e => e.event === 'conclusion_exported' || e.event === 'conclusion_export_failed'));

    const gone = svc.createRoom(spec(env.project, { shortName: 'room-test-abn' }));
    await started(svc, gone, '题目：放弃');
    act(svc, gone, 'abandon');
    await until(() => Boolean(gone.state.closed), 5000, 'abandoned');
    assert.ok(!events(gone).some(e => e.event === 'conclusion_exported' || e.event === 'conclusion_export_failed'));
    assert.ok(!fs.existsSync(path.join(gone.recordDir, '结论.md')));
  } finally { await svc.stop(); env.cleanup(); }
});

test('T40 export failure (fault switch then retry; missing project) still closes', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon);
  const svc = service(daemon, c => { c.defaults.debug.conclusionExportFault = 'unwritable'; });
  try {
    svc.start();
    const room = svc.createRoom(spec(env.project, { shortName: 'room-test-fault' }));
    await started(svc, room);
    act(svc, room, 'finish', { note: '失败' });
    await until(() => Boolean(room.state.closed), 5000, 'fault close');
    assert.equal(room.state.closed!.outcome, 'finished');
    assert.match(room.state.conclusionExport!.error ?? '', /测试开关/);
    assert.equal(roomActions(room.state).find(a => a.id === 'export_conclusion')!.enabled, true);
    const view = buildTalkView(room.state, null, () => undefined, room.state.lastTs, 800);
    assert.ok(view.banners.some(b => b.key === 'conclusion-export-failed' && /结论没能导出到项目/.test(b.title)));
    svc.catalog.defaults.debug.conclusionExportFault = null;
    act(svc, room, 'export_conclusion');
    assert.equal(room.state.conclusionExport!.error, null);
    assert.equal(roomActions(room.state).find(a => a.id === 'export_conclusion')!.enabled, false);
    assert.deepEqual(validateEvents(events(room)), []);

    const missing = svc.createRoom(spec(env.project, { shortName: 'room-test-miss' }));
    await started(svc, missing, '题目：项目将消失');
    const moved = `${env.project}-missing`;
    fs.renameSync(env.project, moved);
    try {
      act(svc, missing, 'finish', { note: '项目没了' });
      await until(() => Boolean(missing.state.closed), 5000, 'missing close');
      assert.match(missing.state.conclusionExport!.error ?? '', /项目目录不存在/);
      assert.equal(missing.state.closed!.outcome, 'finished');
      assert.equal(roomActions(missing.state).find(a => a.id === 'export_conclusion')!.enabled, true);
      assert.ok(!fs.existsSync(env.project), '失败路径不得把项目目录 mkdir 回来');
    } finally {
      if (fs.existsSync(moved) && !fs.existsSync(env.project)) fs.renameSync(moved, env.project);
    }
  } finally { await svc.stop(); env.cleanup(); }
});
