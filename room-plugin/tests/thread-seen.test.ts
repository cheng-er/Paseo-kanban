// 0.9 R235 (T347) and R232 (T345): where each participant stands — seenThrough, lagRounds,
// lagChars — through a consult, a blind consult, a withhold and a new session generation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomFixture } from './helpers/room-fixture.ts';
import { threadStatus, type SayOutcome } from '../shared/core/context.ts';
import { buildTalkView } from '../shared/core/view.ts';

type Package = Extract<SayOutcome, { kind: 'package' }>;
const pkg = (o: SayOutcome): Package => { assert.equal(o.kind, 'package', JSON.stringify(o).slice(0, 300)); return o as Package; };
const two = () => new RoomFixture({ participants: [{ provider: 'claude', label: 'Claude' }, { provider: 'codex', label: 'Codex' }], shortName: 'room-test-sn' });

function exchange(fx: RoomFixture, pid: string, text: string, answer: string) {
  const b = fx.ask([pid], text);
  fx.freeze(b.batchId); fx.accept(pid);
  return { host: b.hostSeq, reply: fx.reply(pid, answer), chars: text.length + answer.length };
}

function consult(fx: RoomFixture, text: string, answer: string, fill: 'fill' | 'blind') {
  const c = fx.consult('p2', text, fill);
  const out = pkg(fx.freeze(c.batchId).p2.outcome);
  fx.accept('p2');
  return { host: c.hostSeq, reply: fx.reply('p2', answer), out, chars: text.length + answer.length };
}

test('T345 「只问这一句」: the package is the host\'s words exactly, and Codex is as far behind afterwards as before', () => {
  const fx = two();
  const q1 = fx.ask(['p1', 'p2'], '走 SFTP 回传还是走中继推送？');
  fx.freeze(q1.batchId);
  fx.answer(q1.batchId, { p1: 'SFTP', p2: '中继' });
  fx.setTarget('p1');
  const rounds = [1, 2, 3].map(i => exchange(fx, 'p1', `第 ${i} 问`, `第 ${i} 答`));
  const before = threadStatus(fx.state, 'p2');
  assert.equal(before.lagRounds, 3);
  const blind = consult(fx, '你觉得这套方案最大的漏洞在哪？', '两边对传完的判断不一致。', 'blind');
  assert.equal(blind.out.text, '你觉得这套方案最大的漏洞在哪？', '包等于原话');
  assert.deepEqual(blind.out.context.raw, []);
  const after = threadStatus(fx.state, 'p2');
  assert.equal(after.lagRounds, 3, '发完 Codex 的 lagRounds 不变');
  assert.equal(after.lagChars, before.lagChars);
  assert.equal(after.seenThrough, before.seenThrough, '虚线没动：它仍然没看过这 3 轮');
  assert.ok(rounds.every(r => r.host > after.seenThrough));
});

test('T347 seenThrough / lagRounds / lagChars after a consult, a withhold and a new session generation', () => {
  const fx = two();
  const q1 = fx.ask(['p1', 'p2'], '走 SFTP 回传还是走中继推送？');
  fx.freeze(q1.batchId);
  const fan = fx.answer(q1.batchId, { p1: 'SFTP 回传', p2: '中继推送' });
  const fanEnd = Math.max(fan.p1, fan.p2);
  for (const pid of ['p1', 'p2']) {
    const s = threadStatus(fx.state, pid);
    assert.equal(s.seenThrough, fanEnd, `${pid}：并排回答两家都算看过`);
    assert.equal(s.lagRounds, 0);
  }

  fx.setTarget('p1');
  const main = [1, 2, 3].map(i => exchange(fx, 'p1', `第 ${i} 问`, `第 ${i} 答：${'细节'.repeat(20)}`));
  let codex = threadStatus(fx.state, 'p2');
  assert.equal(codex.seenThrough, fanEnd, 'Codex 看到开场那一问为止');
  assert.equal(codex.lagRounds, 3);
  assert.equal(codex.lagChars, main.reduce((n, x) => n + x.chars, 0));
  assert.equal(threadStatus(fx.state, 'p1').seenThrough, main[2].reply, '当前对象看到最新');

  // A blind consult: Codex still behind, Claude now one round behind (the consult it has not seen).
  const blind = consult(fx, '只看问题本身，漏洞在哪？', '判断不一致', 'blind');
  assert.equal(threadStatus(fx.state, 'p2').lagRounds, 3);
  let claude = threadStatus(fx.state, 'p1');
  assert.equal(claude.lagRounds, 1);
  assert.equal(claude.lagChars, blind.chars);
  assert.equal(claude.seenThrough, main[2].reply);

  // A filled consult: Codex catches up completely; Claude is now two rounds behind.
  const filled = consult(fx, '补齐以后再看，漏洞在哪？', '改名那步会被占用卡住', 'fill');
  assert.equal(filled.out.context.raw.length, 6, 'Codex 补齐了 3 轮');
  codex = threadStatus(fx.state, 'p2');
  assert.equal(codex.lagRounds, 0);
  assert.equal(codex.lagChars, 0);
  assert.equal(codex.seenThrough, filled.reply, '补齐后虚线到最底下');
  claude = threadStatus(fx.state, 'p1');
  assert.equal(claude.lagRounds, 2);
  assert.equal(claude.lagChars, blind.chars + filled.chars);

  // Withhold the blind consult from Claude: not counted, and the line passes over it.
  fx.push({ event: 'entries_withheld', participant_id: 'p1', seqs: [blind.host, blind.reply], request_id: 'fx-w' });
  claude = threadStatus(fx.state, 'p1');
  assert.equal(claude.lagRounds, 1, '扣下的不算落后');
  assert.equal(claude.lagChars, filled.chars);
  assert.equal(claude.seenThrough, blind.reply, '扣下的算「不会再给」，虚线越过它停在下一条没看过的前面');

  // The attach reaches Claude: nothing left.
  const next = exchange(fx, 'p1', 'Codex 说改名会卡住，你怎么看？', '成立');
  claude = threadStatus(fx.state, 'p1');
  assert.equal(claude.lagRounds, 0);
  assert.equal(claude.seenThrough, next.reply);

  // A new generation for Codex: until the rebuild lands its new session has seen nothing; after it, the rebuild's range counts.
  const b = fx.ask(['p2'], '换会话以后的第一问');
  const frozen = fx.freeze(b.batchId);
  fx.push({ event: 'dispatch_superseded', participant_id: 'p2', messageId: frozen.p2.messageId, reason: '参与者重建上下文' });
  fx.rebuild('p2', b.batchId);
  assert.equal(threadStatus(fx.state, 'p2').seenThrough, 0, '新会话还什么都没收到');
  fx.accept('p2');
  codex = threadStatus(fx.state, 'p2');
  assert.equal(codex.lagRounds, 0, '重建包送达后不落后');
  assert.ok(codex.seenThrough >= next.reply, `重建包覆盖到 seq ${next.reply}，现在是 ${codex.seenThrough}`);

  // The view carries the same numbers (Claude is now one round behind the question to Codex).
  claude = threadStatus(fx.state, 'p1');
  assert.equal(claude.lagRounds, 1);
  const view = buildTalkView(fx.state, null, () => undefined, fx.state.lastTs, 4000);
  const p1 = view.participants.find(p => p.id === 'p1')!;
  assert.deepEqual({ seen: p1.thread.seenThrough, rounds: p1.thread.lagRounds, chars: p1.thread.lagChars }, { seen: claude.seenThrough, rounds: claude.lagRounds, chars: claude.lagChars });
  assert.equal(p1.thread.intro.due, false);
  assert.equal(p1.thread.intro.rules, 'package');
});
