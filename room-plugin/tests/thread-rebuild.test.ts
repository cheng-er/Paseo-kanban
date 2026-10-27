// 0.9 §9.5 (T359): a new session generation always gets the room's opening question — 【开场问题】
// after the room line and constraints, before the summary — unless the rebuild's window has it already.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomFixture, TASK } from './helpers/room-fixture.ts';

const Q1 = 'A 端要拿到 B 端的执行结果，走 SFTP 回传还是走中继推送？各说理由。';
const two = () => new RoomFixture({ participants: [{ provider: 'claude', label: 'Claude' }, { provider: 'codex', label: 'Codex' }], shortName: 'room-test-rb' });
const count = (text: string, part: string) => text.split(part).length - 1;

function start(fx: RoomFixture) {
  const q1 = fx.ask(['p1', 'p2'], Q1);
  fx.freeze(q1.batchId);
  fx.answer(q1.batchId, { p1: 'SFTP 回传', p2: '中继推送' });
  const rounds = [1, 2].map(i => {
    const b = fx.ask(['p1'], `第 ${i} 问`);
    fx.freeze(b.batchId); fx.accept('p1');
    return fx.reply('p1', `第 ${i} 答`);
  });
  return rounds;
}

function rebuildFor(fx: RoomFixture, pid: string) {
  const b = fx.ask([pid], '换会话以后的第一问');
  const frozen = fx.freeze(b.batchId);
  fx.push({ event: 'dispatch_superseded', participant_id: pid, messageId: frozen[pid].messageId, reason: '参与者重建上下文' });
  return fx.rebuild(pid, b.batchId);
}

test('T359 the summary already covers the opening question: the rebuild carries it as 【开场问题】, once, before the summary', () => {
  const fx = two();
  const rounds = start(fx);
  fx.summary(rounds[1], '## 主持人的决定\n无');
  const r = rebuildFor(fx, 'p2');
  assert.equal(count(r.text, Q1), 1, '开场原话只出现一次');
  assert.ok(r.text.includes(`【开场问题】${Q1}`));
  const at = (s: string) => r.text.indexOf(s);
  assert.ok(at(`【讨论室守则】\n${TASK}`) < at('【讨论室 · room-test-rb】') && at('【讨论室 · room-test-rb】') < at('【开场问题】'), '在守则、房间信息之后');
  assert.ok(at('【开场问题】') < at('【早先对话摘要'), '在摘要之前');
  assert.deepEqual(r.context.quote.map(q => q.seq), [fx.state.hostMessages[0].seq], '记为送达');
});

test('T359 the opening question is still in the window: not repeated', () => {
  const fx = two();
  start(fx);
  const r = rebuildFor(fx, 'p2');
  assert.ok(!r.text.includes('【开场问题】'));
  assert.equal(count(r.text, Q1), 1, '只在原文窗口里出现一次');
  assert.ok(r.context.raw.some(x => x.seq === fx.state.hostMessages[0].seq));
});

test('T359 a very long opening question is cut at quote_chars', () => {
  const fx = new RoomFixture({ participants: [{ provider: 'claude' }, { provider: 'codex' }], shortName: 'room-test-rb', context: { package_chars: 60000 } });
  const long = '开场'.repeat(4500);
  const q1 = fx.ask(['p1', 'p2'], long);
  fx.freeze(q1.batchId);
  const answered = fx.answer(q1.batchId, { p1: 'a', p2: 'b' });
  fx.summary(Math.max(...Object.values(answered)), '## 主持人的决定\n无');
  const r = rebuildFor(fx, 'p2');
  assert.match(r.text, /【开场问题】(开场)+……（节选前 8000 字，全文 9000 字）/);
  assert.deepEqual(r.context.quote[0].excerpt, [0, 8000]);
});
