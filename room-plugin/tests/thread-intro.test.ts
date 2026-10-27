// 0.9 R231 (T340–T342): only the host's words go out; the opening is given once per session
// generation, a constraint change once. Offline replays with the real reducer and package builder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomFixture, TASK } from './helpers/room-fixture.ts';
import { holdings, introDue, type SayOutcome } from '../shared/core/context.ts';
import { foldEvents } from '../shared/core/state.ts';

type Package = Extract<SayOutcome, { kind: 'package' }>;
const pkg = (o: SayOutcome): Package => { assert.equal(o.kind, 'package', JSON.stringify(o).slice(0, 300)); return o as Package; };
const two = () => new RoomFixture({ participants: [{ provider: 'claude', label: 'Claude' }, { provider: 'codex', label: 'Codex' }], shortName: 'room-test-th' });
const Q1 = 'A 端要拿到 B 端的执行结果，走 SFTP 回传还是走中继推送？各说理由。';
const Q2 = '那 SFTP 断线了怎么重传？';
const Q3 = '按 @{p2} 的顾虑，断点续传还要补什么？';
const PIN = '只改 tools\\relay 目录，不动别处。';

/** A question to one participant, frozen, delivered and answered. Returns its package. */
function turn(fx: RoomFixture, pid: string, text: string, answer = '好'): Package {
  const b = fx.ask([pid], text);
  const out = pkg(fx.freeze(b.batchId)[pid].outcome);
  fx.accept(pid);
  fx.reply(pid, answer);
  return out;
}

test('T340 first package = opening + the host\'s words; the second and third are exactly the host\'s words', () => {
  const fx = two();
  const q1 = fx.ask(['p1', 'p2'], Q1);
  const out = fx.freeze(q1.batchId);
  const opening = (alias: string) => `【讨论室守则】\n${TASK}\n\n【讨论室 · room-test-th】你是参与者${alias}，房间里有 2 位参与者。\n\n【主持人】${Q1}`;
  assert.equal(out.p1.text, opening('甲'));
  assert.equal(out.p2.text, opening('乙'));
  for (const pid of ['p1', 'p2']) assert.deepEqual(pkg(out[pid].outcome).context.intro, { rules: true, pins: [] });
  fx.answer(q1.batchId, { p1: '倾向 SFTP 回传。', p2: '倾向中继推送。' });

  const second = turn(fx, 'p1', Q2, '先写成 .part 临时文件。');
  assert.equal(second.text, Q2, '第二包逐字等于主持人输入');
  assert.equal(second.context.intro, undefined);
  assert.deepEqual(second.context.raw, [], '同一问并排的回答不自动补');
  assert.deepEqual(second.groups.map(g => g.key), ['host']);

  const third = turn(fx, 'p1', Q3);
  assert.equal(third.text, '按 @参与者乙 的顾虑，断点续传还要补什么？', '第三包同样只有原话（提及照旧渲染成别名）');
  assert.equal(third.context.intro, undefined);

  // Each participant's opening is its own: 乙 got it once in the first package, 甲 too.
  const s = fx.state;
  assert.ok(!introDue(s, 'p1', holdings(s, 'p1')) && !introDue(s, 'p2', holdings(s, 'p2')));
  const reloaded = foldEvents(JSON.parse(JSON.stringify(fx.events)));
  assert.deepEqual(holdings(reloaded, 'p1').intro, holdings(s, 'p1').intro, '重新加载后开场信息的记账不变');
});

test('T341 a new, revoked or replaced constraint reaches each participant once, in the next package only', () => {
  const fx = two();
  const q1 = fx.ask(['p1', 'p2'], Q1);
  fx.freeze(q1.batchId);
  fx.answer(q1.batchId, { p1: 'a', p2: 'b' });
  const source = fx.ask(['p1'], PIN);
  fx.freeze(source.batchId); fx.accept('p1'); fx.reply('p1', '收到');
  const pin = fx.pin(source.hostSeq);

  const a1 = turn(fx, 'p1', '开始写回传脚本的伪代码。');
  assert.equal(a1.text, `【约束变更】新增约束：${PIN}\n\n【主持人】开始写回传脚本的伪代码。`);
  assert.deepEqual(a1.context.pins.map(p => p.pin_id), [pin]);
  const a2 = turn(fx, 'p1', '再细一点。');
  assert.equal(a2.text, '再细一点。', '约束变更只补一次');

  // 乙 never held it: its next package gets the constraint once too (with what it has not seen).
  const b1 = turn(fx, 'p2', '你怎么看？');
  assert.equal(b1.text.split('【约束变更】').length - 1, 1);
  assert.match(b1.text, new RegExp(`【约束变更】新增约束：${PIN.replace(/\\/g, '\\\\')}`));
  const b2 = turn(fx, 'p2', '还有吗？');
  assert.ok(!b2.text.includes('【约束变更】'), '乙也只补一次');

  // Revoke: each holder hears it once.
  fx.unpin(pin);
  const a3 = turn(fx, 'p1', '继续。');
  assert.ok(a3.text.startsWith(`【约束变更】约束「${PIN}」已撤销。\n\n（以下是你没看到的讨论，按时间顺序）\n`), '撤销一次，并补上它没看过的乙的两轮');
  assert.ok(a3.text.endsWith('\n\n【主持人】继续。'));
  assert.equal(turn(fx, 'p1', '再继续。').text, '再继续。');
  const b3 = turn(fx, 'p2', '你呢？');
  assert.match(b3.text, /【约束变更】约束「只改 tools\\relay 目录，不动别处。」已撤销。/);
  assert.ok(!turn(fx, 'p2', '你呢？').text.includes('【约束变更】'));

  // Replace: the holder of the old one reads old → new once; a participant that never held the old one just gets the new one.
  const oldSource = fx.ask(['p1'], '只读，不要改文件。');
  fx.freeze(oldSource.batchId); fx.accept('p1'); fx.reply('p1', '好');
  const old = fx.pin(oldSource.hostSeq);
  turn(fx, 'p1', '记住了吗？');
  const newSource = fx.ask(['p1'], '允许在 docs/ 下写草稿。');
  fx.freeze(newSource.batchId); fx.accept('p1'); fx.reply('p1', '好');
  fx.replacePin(old, newSource.hostSeq);
  const a4 = turn(fx, 'p1', '现在呢？');
  assert.equal(a4.text, '【约束变更】约束「只读，不要改文件。」改为：允许在 docs/ 下写草稿。\n\n【主持人】现在呢？');
  assert.equal(turn(fx, 'p1', '好的。').text, '好的。');
  const b4 = turn(fx, 'p2', '你看呢？');
  assert.match(b4.text, /【约束变更】新增约束：允许在 docs\/ 下写草稿。/);
  assert.ok(!/约束「只读/.test(b4.text), '乙没收过旧约束，不告诉它替代');
});

test('T342 a new session generation opens again: the rebuild package carries the opening, the task after it does not repeat it', () => {
  const fx = two();
  const q1 = fx.ask(['p1', 'p2'], Q1);
  fx.freeze(q1.batchId);
  fx.answer(q1.batchId, { p1: 'a', p2: 'b' });
  const source = fx.ask(['p1'], PIN);
  fx.freeze(source.batchId); fx.accept('p1'); fx.reply('p1', '收到');
  const pin = fx.pin(source.hostSeq);
  turn(fx, 'p1', '记住约束。');
  assert.equal(turn(fx, 'p1', '平时只有原话。').text, '平时只有原话。');

  // The session is replaced (restart / keep-user-config / swap): the rebuild opens the new generation.
  const b = fx.ask(['p1'], '换会话以后的第一问');
  const frozen = fx.freeze(b.batchId);
  // As the engine does: the old session's package is retired, the rebuild goes first.
  fx.push({ event: 'dispatch_superseded', participant_id: 'p1', messageId: frozen.p1.messageId, reason: '参与者重建上下文' });
  const rebuilt = fx.rebuild('p1', b.batchId);
  assert.match(rebuilt.text, new RegExp(`【讨论室守则】\\n${TASK}`), '重建包带守则');
  assert.match(rebuilt.text, /【讨论室 · room-test-th】你是参与者甲。房间里有 2 位参与者。/);
  assert.match(rebuilt.text, /【房间约束】[\s\S]*只改 tools\\relay 目录/, '重建包带全部生效约束');
  assert.deepEqual(rebuilt.context.intro, { rules: true, pins: [{ pin_id: pin, version: 1 }] });

  // While the rebuild waits, the task generated after it relies on it; without it the task would open by itself.
  assert.ok(pkg(fx.preview(b.batchId, 'p1')).context.intro, '重建包还没送达时，这一问会自己带开场信息');
  fx.accept('p1');
  const after = pkg(fx.preview(b.batchId, 'p1'));
  assert.equal(after.text, '换会话以后的第一问', '重建包送达后，这一问只有原话');

  // A generation without an accepted opening (e.g. rotated, rebuild not yet through) opens in its first package.
  fx.push({ event: 'participant_rotated', participant_id: 'p2', agent_id: 'agent-p2-2', old_agent_id: 'agent-p2', new_agent_id: 'agent-p2-2', reason: 'context_window', used_tokens: 1, estimated: false, summary_version: 0 });
  const c = fx.ask(['p2'], '新代次第一问');
  const first = pkg(fx.freeze(c.batchId).p2.outcome);
  assert.match(first.text, /^【讨论室守则】/);
  assert.match(first.text, /你是参与者乙，房间里有 2 位参与者。/);
  assert.match(first.text, /【房间约束】[\s\S]*只改 tools\\relay 目录/);
  assert.ok(first.context.intro);
});
