// 0.9 checkpoint two (R251–R253, §10.5.2): the data the new composer and timeline draw — preview
// groups that add up to the package they describe, the 附带 labels in the prototype's words, and an
// approved swap under way (正在写摘要 → 正在给新会话补上下文) that nothing may be sent into.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomFixture } from './helpers/room-fixture.ts';
import { FakeDaemon, tempHome, type Responder } from './helpers/fake.ts';
import { act, drive, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { openStops, sayBlocker, swapProgress, type SayOutcome } from '../shared/core/context.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { applyDraftAction, pruneRoomDraft } from '../shared/core/drafts.ts';

type Package = Extract<SayOutcome, { kind: 'package' }>;
const view = (fx: RoomFixture) => buildTalkView(fx.state, null, () => undefined, fx.state.lastTs, 4000);
const two = () => new RoomFixture({ participants: [{ provider: 'claude', label: 'Claude' }, { provider: 'codex', label: 'Codex' }], shortName: 'room-test-uidata' });

test('R252 preview groups carry their part as sent and add up to the package', () => {
  const fx = two();
  const q1 = fx.ask(['p1', 'p2'], '走 SFTP 回传还是中继推送？');
  fx.freeze(q1.batchId);
  fx.answer(q1.batchId, { p1: '倾向 SFTP。', p2: '倾向中继。' });
  fx.setTarget('p1');
  for (const q of ['那 SFTP 断线了怎么重传？', '重试几次合适？']) { const b = fx.ask(['p1'], q); fx.freeze(b.batchId); fx.accept('p1'); fx.reply('p1', `关于${q}的回答`); }
  const pin = fx.ask(['p1'], '只改 tools 目录。'); fx.freeze(pin.batchId); fx.accept('p1'); fx.reply('p1', '收到');
  fx.pin(pin.hostSeq);
  const c = fx.consult('p2', '最大的漏洞在哪？', 'fill');
  const out = fx.freeze(c.batchId).p2.outcome as Package;
  const fill = out.groups.find(g => g.key === 'fill')!;
  assert.equal(fill.rounds, 3, '补齐了 3 轮（三问）');
  assert.ok(fill.text && out.text.includes(fill.text));
  for (const g of out.groups) assert.equal(g.text?.length, g.chars, `${g.key} 的正文就是它的字数`);
  const parts = out.groups.map(g => (g.key === 'host' ? `【主持人】${g.text}` : g.text!));
  assert.equal(parts.join('\n\n'), out.text, '各组按顺序拼起来就是发出的包');
  assert.deepEqual(out.groups.map(g => g.key), ['changes', 'fill', 'host'], '约束变更、补齐、你的话');
});

test('R251/R252 附带 in the prototype\'s words: the note under the next message and the attach bar', () => {
  const fx = two();
  const q1 = fx.ask(['p1', 'p2'], '开场'); fx.freeze(q1.batchId); fx.answer(q1.batchId, { p1: 'a', p2: 'b' });
  fx.setTarget('p1');
  const c = fx.consult('p2', '漏洞在哪？', 'fill'); fx.freeze(c.batchId); fx.accept('p2'); fx.reply('p2', '改名会卡住');
  let v = view(fx);
  assert.equal(v.sendBars.main.attach!.label, '你问 Codex 的问题和它的回答');
  const next = fx.ask(['p1'], '你怎么看？'); fx.freeze(next.batchId);
  v = view(fx);
  const host = v.timeline.find(i => i.type === 'host' && i.seq === next.hostSeq);
  assert.ok(host && host.type === 'host' && host.attachNote === '附带了你问 Codex 的问答');
  fx.accept('p1'); fx.reply('p1', '同意');
  const blind = fx.consult('p2', '只看问题本身呢？', 'blind'); fx.freeze(blind.batchId); fx.accept('p2'); fx.reply('p2', '判断不一致');
  assert.equal(view(fx).sendBars.main.attach!.label, '你问 Codex 的问题和它的独立意见');
  const again = fx.consult('p2', '还有吗？', 'fill'); fx.freeze(again.batchId); fx.accept('p2'); fx.reply('p2', '没有了');
  assert.equal(view(fx).sendBars.main.attach!.label, '你问 Codex 的 2 个问题和它的回答');
  const plain = view(fx).timeline.find(i => i.type === 'host' && i.seq === q1.hostSeq);
  assert.ok(plain && plain.type === 'host' && plain.attachNote === null, '没附带的消息没有这一行');
});

test('R252 drafts: 问问 X and the 补齐 choice are kept while typing and gone after the send', () => {
  const draft = pruneRoomDraft({ composer: { text: '问一句', consult: 'p2', fill: 'blind' } });
  assert.deepEqual(draft.composer, { text: '问一句', consult: 'p2', fill: 'blind' });
  assert.deepEqual(applyDraftAction(draft, 'say', {}), {});
});

test('R236 a room threshold below a fresh session\'s baseline does not ask again right after the swap — only after it has answered', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const base = taskResponder();
  daemon.responder = ((agent, text, id) => agent.provider === 'claude' && !agent.title.includes('记录员')
    ? { ...base(agent, text, id), usage: { inputTokens: 1, outputTokens: 1, contextWindowUsedTokens: 30000, contextWindowMaxTokens: 1000000 } }
    : base(agent, text, id)) as Responder;
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId, since) => { const r = await read(agentId, messageId, since); return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r; };
  const svc = service(daemon);
  const suggestions = (room: { state: { stops: { reason: string }[] } }) => room.state.stops.filter(s => s.reason === 'context_swap_suggested').length;
  try {
    const room = svc.createRoom(spec(env.project, { guards: { context_swap_tokens: 22000 } }));
    await open(svc, room, '开场');
    await drive(svc, room, () => suggestions(room) === 1 && idle(room));
    const hint = openStops(room.state).find(s => s.reason === 'context_swap_suggested')!;
    act(svc, room, 'context_swap_now', { stop_seq: hint.seq });
    await drive(svc, room, () => room.state.participants[0].rotated.length === 1 && idle(room), 10000);
    for (let i = 0; i < 10; i++) await svc.tick();
    assert.equal(suggestions(room), 1, '新会话只回了重建包（3 万 > 2.2 万），不马上再问');
    assert.equal(sayBlocker(room.state, 'p1', false), null, '可以接着问它');
    act(svc, room, 'say', { text: '换完之后问一句', to: ['p1'] });
    await drive(svc, room, () => idle(room) && suggestions(room) === 2, 10000);
    assert.equal(suggestions(room), 2, '回答过一次之后照门槛再问');
  } finally { await svc.stop(); env.cleanup(); }
});

test('§10.5.2 after a failed swap and 暂用旧会话 the participant is not blocked as swapping', () => {
  const fx = two();
  const q1 = fx.ask(['p1', 'p2'], '开场'); fx.freeze(q1.batchId); fx.answer(q1.batchId, { p1: 'a', p2: 'b' });
  const hint = fx.push({ event: 'context_swap_suggested', participant_id: 'p1', used_tokens: 600000, max_tokens: 1000000, threshold: 600000 });
  fx.push({ event: 'stop_cleared', reason: 'context_swap_suggested', action: 'context_swap_now', stop_seq: hint.seq });
  assert.equal(swapProgress(fx.state, 'p1')?.phase, 'summary');
  const failed = fx.push({ event: 'stop', reason: 'context_swap_failed', message: '摘要没写成', detail: { blocking: true, participant_id: 'p1' } });
  assert.equal(swapProgress(fx.state, 'p1'), null, '失败停点由它自己的横幅说');
  fx.push({ event: 'stop_cleared', reason: 'context_swap_failed', action: 'context_swap_continue', stop_seq: failed.seq });
  assert.equal(swapProgress(fx.state, 'p1'), null, '暂用旧会话：不算进行中');
  assert.equal(sayBlocker(fx.state, 'p1', false), null, '可以照常问它');
});

test('§10.5.2 an approved swap under way: 正在写摘要, then 正在给新会话补上下文, nothing sent into it', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const base = taskResponder();
  let slowRecorder = true;
  daemon.responder = ((agent, text, id) => {
    if (agent.title.includes('记录员')) return { ...base(agent, text, id), ...(slowRecorder ? { delayMs: 600 } : {}) };
    if (agent.provider === 'claude' && text.includes('用量')) return { reply: 'ok', usage: { inputTokens: 1, outputTokens: 1, contextWindowUsedTokens: 650000, contextWindowMaxTokens: 1000000 } };
    return base(agent, text, id);
  }) as Responder;
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId, since) => { const r = await read(agentId, messageId, since); return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r; };
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '开场');
    act(svc, room, 'set_target', { target: 'p1' });
    act(svc, room, 'say', { text: '用量拉高' });
    await drive(svc, room, () => openStops(room.state).some(s => s.reason === 'context_swap_suggested'));
    await drive(svc, room, () => idle(room));
    assert.equal(swapProgress(room.state, 'p1'), null, '提醒没回答前不算进行中');
    const hint = openStops(room.state).find(s => s.reason === 'context_swap_suggested')!;
    act(svc, room, 'context_swap_now', { stop_seq: hint.seq });
    assert.equal(swapProgress(room.state, 'p1')?.phase, 'summary', '批准后立即是「正在写摘要」');
    assert.equal(sayBlocker(room.state, 'p1', false), 'Claude 正在换新会话，写好摘要、补完上下文再问它');
    assert.throws(() => act(svc, room, 'say', { text: '这时候问一句', to: ['p1'] }), /正在换新会话/);
    assert.equal(sayBlocker(room.state, 'p2', false), null, '另一家照常能问');
    const seen: string[] = [];
    await drive(svc, room, () => {
      const x = swapProgress(room.state, 'p1');
      if (x && seen.at(-1) !== x.phase) seen.push(x.phase);
      return room.state.participants[0].rotated.length === 1 && idle(room);
    }, 10000);
    assert.deepEqual(seen.filter((x, i) => seen.indexOf(x) === i), ['summary', 'rebuild'], '依次：正在写摘要 → 正在给新会话补上下文');
    assert.equal(swapProgress(room.state, 'p1'), null, '新会话空闲后恢复');
    assert.equal(sayBlocker(room.state, 'p1', false), null);
    const v = buildTalkView(room.state, svc.catalog.capabilities, () => 'idle', new Date().toISOString(), 4000);
    assert.deepEqual(v.swapProgress, []);
  } finally { await svc.stop(); env.cleanup(); }
});
