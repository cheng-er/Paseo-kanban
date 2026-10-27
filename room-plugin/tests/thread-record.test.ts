// 0.9 R230 / §9.1 / §9.3: the new lines fold and validate; their mistakes are caught; a record
// re-folds to the same state. Written the way the engine writes them (RoomFixture).
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomFixture } from './helpers/room-fixture.ts';
import { foldEvents } from '../shared/core/state.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { openStops } from '../shared/core/context.ts';
import type { RoomEvent } from '../shared/core/record.ts';

function room() {
  const fx = new RoomFixture({ participants: [{ provider: 'claude', label: 'Claude' }, { provider: 'codex', label: 'Codex' }], shortName: 'room-test-rc' });
  const q1 = fx.ask(['p1', 'p2'], '题目');
  fx.freeze(q1.batchId);
  fx.answer(q1.batchId, { p1: 'a', p2: 'b' });
  fx.push({ event: 'participant_created', participant_id: 'p1', agent_id: 'agent-p1', provider: 'claude', model: null, mode: null, title: 'Claude · [讨论室] room-test-rc' });
  fx.push({ event: 'participant_created', participant_id: 'p2', agent_id: 'agent-p2', provider: 'codex', model: null, mode: null, title: 'Codex · [讨论室] room-test-rc' });
  return fx;
}

const issues = (events: RoomEvent[]) => validateEvents(events).map(i => i.message);

test('R230 §9.1 §9.3 the new lines fold, validate, render and re-fold the same', () => {
  const fx = room();
  fx.setTarget('p1');
  const c = fx.consult('p2', '你怎么看？', 'blind');
  fx.freeze(c.batchId); fx.accept('p2');
  const reply = fx.reply('p2', '独立意见');
  fx.push({ event: 'entries_withheld', participant_id: 'p1', seqs: [c.hostSeq, reply], request_id: 'r-w' });
  fx.push({ event: 'native_turn', participant_id: 'p1', agent_id: 'agent-p1', turn_id: 'foreground-turn-3', host_text: '日志要不要按天切？', reply_text: '要，保留 14 天。', usage: { context_window_used_tokens: 610000, context_window_max_tokens: 1000000 } });
  fx.push({ event: 'context_compacted', participant_id: 'p2', agent_id: 'agent-p2', trigger: 'manual', timeline_seq: 57, source: 'timeline' });
  fx.push({ event: 'context_swap_suggested', participant_id: 'p1', used_tokens: 610000, max_tokens: 1000000, threshold: 600000 });
  const s = fx.state;
  assert.equal(s.target, 'p1');
  assert.equal(s.hostMessages.at(-1)!.consult, true);
  assert.equal(s.hostMessages.at(-1)!.fill, 'blind');
  assert.deepEqual(s.participants[0].withheld, [c.hostSeq, reply]);
  assert.equal(s.nativeTurns.length, 1);
  assert.equal(s.participants[0].contextUsedTokens, 610000, '§9.3 原生回合的用量进状态');
  assert.equal(s.participants[0].contextMaxTokens, 1000000);
  assert.equal(s.participants[1].introResetSeq, s.participants[1].compactions[0].seq, '§9.1 压缩归约成开场信息要重给');
  const hint = openStops(s).find(x => x.reason === 'context_swap_suggested')!;
  assert.equal(hint.detail.participant_id, 'p1');
  fx.push({ event: 'stop_cleared', reason: 'context_swap_suggested', action: 'context_swap_defer', stop_seq: hint.seq });
  assert.equal(fx.state.participants[0].swapDeferredTokens, 610000, '先继续聊记下当时的用量');
  assert.deepEqual(issues(fx.events), []);
  assert.ok(renderRoomMarkdown(fx.events).includes('收回原生会话里的一轮'));
  assert.doesNotThrow(() => buildTalkView(fx.state, null, () => undefined, fx.state.lastTs, 4000));
  assert.deepEqual(foldEvents(JSON.parse(JSON.stringify(fx.events))), fx.state, '重新折叠得到同样的状态');
});

test('R230 validation catches the new lines\' mistakes', () => {
  const bad = (mutate: (fx: RoomFixture) => void, pattern: RegExp) => {
    const fx = room();
    mutate(fx);
    const found = issues(fx.events);
    assert.ok(found.some(m => pattern.test(m)), `应报 ${pattern}，实际：${found.join(' | ')}`);
  };
  bad(fx => { fx.setTarget('p1'); fx.consult('p1', '问当前对象'); }, /不能发给当前对象/);
  bad(fx => fx.ask(['p1', 'p2'], '两位', 'auto', [], { consult: true }), /只能发给一位参与者/);
  bad(fx => fx.push({ event: 'host_message', kind: 'task', to: ['p1'], text: 'x', attachments: [], fill: 'maybe' as 'fill' }), /fill 只能是/);
  bad(fx => fx.setTarget('p9'), /不是讨论参与者/);
  bad(fx => fx.push({ event: 'entries_withheld', participant_id: 'p1', seqs: [fx.state.hostMessages[0].seq], request_id: 'r' }), /自己的条目/);
  bad(fx => fx.push({ event: 'entries_withheld', participant_id: 'p1', seqs: [999], request_id: 'r' }), /不是对话条目/);
  bad(fx => fx.push({ event: 'native_turn', participant_id: 'p1', agent_id: 'agent-p1', turn_id: null, host_text: ' ', reply_text: 'x' }), /没有主持人原文/);
  bad(fx => fx.push({ event: 'context_compacted', participant_id: 'p1', agent_id: 'agent-x', trigger: null, source: 'timeline' }), /不是 p1 的会话/);
  bad(fx => {
    fx.push({ event: 'context_compacted', participant_id: 'p1', agent_id: 'agent-p1', trigger: 'auto', timeline_seq: 9, source: 'timeline' });
    fx.push({ event: 'context_compacted', participant_id: 'p1', agent_id: 'agent-p1', trigger: 'auto', timeline_seq: 9, source: 'timeline' });
  }, /重复记了同一个压缩条目/);
  bad(fx => {
    fx.push({ event: 'context_swap_suggested', participant_id: 'p1', used_tokens: 1, max_tokens: null, threshold: 1 });
    fx.push({ event: 'context_swap_suggested', participant_id: 'p1', used_tokens: 2, max_tokens: null, threshold: 1 });
  }, /未回答的换会话提醒/);
});
