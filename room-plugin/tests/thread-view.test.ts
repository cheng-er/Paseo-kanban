// 0.9 R240: the view data the checkpoint-two UI draws — current target, message tags, the composer
// bar (补齐 / 附带) for the target and for 「问问 X」, swap hints, native turns.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomFixture } from './helpers/room-fixture.ts';
import { buildTalkView, type TimelineItem } from '../shared/core/view.ts';

const view = (fx: RoomFixture) => buildTalkView(fx.state, null, () => undefined, fx.state.lastTs, 4000);
const hostItem = (fx: RoomFixture, seq: number) => view(fx).timeline.find((i): i is Extract<TimelineItem, { type: 'host' }> => i.type === 'host' && i.seq === seq)!;
const replyItem = (fx: RoomFixture, seq: number) => view(fx).timeline.find((i): i is Extract<TimelineItem, { type: 'reply' }> => i.type === 'reply' && i.seq === seq)!;

test('R240 target, tags, composer bars and swap hints', () => {
  const fx = new RoomFixture({ participants: [{ provider: 'claude', label: 'Claude' }, { provider: 'codex', label: 'Codex' }], shortName: 'room-test-vw' });
  const q1 = fx.ask(['p1', 'p2'], '开场');
  fx.freeze(q1.batchId);
  fx.answer(q1.batchId, { p1: 'a', p2: 'b' });
  let v = view(fx);
  assert.deepEqual(v.target, { id: 'all', label: '全部' });
  assert.equal(v.sendBars.main.kind, null, '并排回答后谁都不落后');

  fx.setTarget('p1');
  for (const i of [1, 2, 3]) { const b = fx.ask(['p1'], `第 ${i} 问`); fx.freeze(b.batchId); fx.accept('p1'); fx.reply('p1', `第 ${i} 答`); }
  v = view(fx);
  assert.deepEqual(v.target, { id: 'p1', label: 'Claude' });
  assert.equal(v.sendBars.main.kind, null, '当前对象看过全部');
  assert.deepEqual({ kind: v.sendBars.consult.p2.kind, rounds: v.sendBars.consult.p2.rounds }, { kind: 'fill', rounds: 3 }, '问问 Codex：补齐条，落后 3 轮');
  assert.equal(v.participants.find(p => p.id === 'p2')!.thread.lagRounds, 3);

  const c = fx.consult('p2', '漏洞在哪？', 'fill');
  fx.freeze(c.batchId); fx.accept('p2');
  const answer = fx.reply('p2', '改名会卡住');
  assert.equal(hostItem(fx, c.hostSeq).tag, '请教 · 补齐了 3 轮');
  assert.equal(hostItem(fx, c.hostSeq).consult, true);
  assert.equal(replyItem(fx, answer).reply.tag, '请教');
  v = view(fx);
  assert.equal(v.sendBars.main.kind, 'attach', '当前对象只差请教的问答：附带条');
  assert.deepEqual(v.sendBars.main.attach!.entries.map(e => e.seq), [c.hostSeq, answer]);
  assert.equal(v.sendBars.main.attach!.chars, '漏洞在哪？'.length + '改名会卡住'.length);

  const blind = fx.consult('p2', '只看问题本身呢？', 'blind');
  fx.freeze(blind.batchId); fx.accept('p2');
  const solo = fx.reply('p2', '判断不一致');
  assert.equal(hostItem(fx, blind.hostSeq).tag, '请教 · 只问这一句');
  assert.equal(replyItem(fx, solo).reply.tag, '独立意见 · 没看过讨论');
  assert.equal(view(fx).sendBars.main.kind, 'attach');

  // A plain message the target has not seen (a cc to Codex) turns the bar into 补齐.
  fx.cc(['p2'], '给 Codex 的背景');
  assert.equal(view(fx).sendBars.main.kind, 'fill');
  fx.setTarget('all');
  const all = view(fx).sendBars.main;
  assert.equal(all.kind, 'fill');
  assert.deepEqual(all.who.map(w => w.participantId), ['p1'], '发给全部时列出落后的那几家（抄送是 Codex 自己的）');

  fx.push({ event: 'context_swap_suggested', participant_id: 'p1', used_tokens: 600000, max_tokens: 1000000, threshold: 600000 });
  assert.deepEqual(view(fx).swapHints.map(h => ({ who: h.participantId, percent: h.percent })), [{ who: 'p1', percent: 60 }]);

  fx.push({ event: 'native_turn', participant_id: 'p1', agent_id: null, turn_id: 't', host_text: '日志要按天切吗？', reply_text: '要。' });
  const native = view(fx).timeline.find(i => i.type === 'native');
  assert.ok(native && native.type === 'native' && native.tag === '在原生会话里');
  assert.equal(view(fx).participants.find(p => p.id === 'p2')!.thread.nativeLagRounds, 1, '落后里有 1 轮是原生会话里的');
});
