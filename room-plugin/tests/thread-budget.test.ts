// 0.9 R232 (T344): a catch-up block carries whole entries (cut only above quote_chars) and needs the
// recorder only when the unseen original text passes catchup_chars. Synthetic long rounds:
// about 1600 characters per answer, a few over 2000.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomFixture } from './helpers/room-fixture.ts';
import { CONTEXT_DEFAULTS, FILL_HEAD, type SayOutcome } from '../shared/core/context.ts';
import { validateEvents } from '../shared/core/validate.ts';

type Package = Extract<SayOutcome, { kind: 'package' }>;
const pkg = (o: SayOutcome): Package => { assert.equal(o.kind, 'package', JSON.stringify(o).slice(0, 300)); return o as Package; };

/** Deterministic filler of about `n` characters for round `i`. */
export function synth(i: number, n: number): string {
  const base = `第 ${i} 轮回答：断点续传先写成临时文件，传完核对大小与校验值再改名，失败就写标记文件并等待重试。`;
  let out = '';
  while (out.length < n) out += base;
  return out.slice(0, n);
}

/** Fan-out topic, then `rounds` exchanges with 甲 only (the main line). Returns the answer texts. */
export function mainLine(fx: RoomFixture, rounds: number, longAt: readonly number[] = []): string[] {
  const q1 = fx.ask(['p1', 'p2'], 'A 端要拿到 B 端的执行结果，走 SFTP 回传还是走中继推送？');
  fx.freeze(q1.batchId);
  fx.answer(q1.batchId, { p1: '倾向 SFTP 回传。', p2: '倾向中继推送。' });
  fx.setTarget('p1');
  const answers: string[] = [];
  for (let i = 1; i <= rounds; i++) {
    const b = fx.ask(['p1'], `第 ${i} 问：细节 ${i} 怎么处理？`);
    fx.freeze(b.batchId);
    fx.accept('p1');
    const text = synth(i, longAt.includes(i) ? 2600 : 1600);
    fx.reply('p1', text);
    answers.push(text);
  }
  return answers;
}

const two = () => new RoomFixture({ participants: [{ provider: 'claude', label: 'Claude' }, { provider: 'codex', label: 'Codex' }], shortName: 'room-test-bd' });

test('T344 consulting Codex after 14 long rounds: the catch-up block carries every entry whole and needs no recorder', () => {
  const fx = two();
  const answers = mainLine(fx, 14, [3, 7, 11]);
  const c = fx.consult('p2', '你觉得 @{p1} 这套断点续传方案，最大的漏洞在哪？');
  const out = pkg(fx.preview(c.batchId, 'p2'));
  assert.equal(out.context.raw.length, 28, '14 问 14 答全部补齐');
  assert.ok(out.context.raw.every(r => r.excerpt === null), '整条给出，不节选');
  assert.deepEqual(out.context.omitted, []);
  for (const a of answers) assert.ok(out.text.includes(`参与者甲：${a}`), '每条回答原文都在');
  assert.ok(answers.filter(a => a.length > 2000).length === 3 && !out.text.includes('节选前'), '超过 2000 字的回答也整条给出');
  assert.ok(out.text.startsWith(`${FILL_HEAD}\n`), '补齐块在前');
  assert.ok(out.text.endsWith('\n\n【主持人】你觉得 @参与者甲 这套断点续传方案，最大的漏洞在哪？'), '最后是原话');
  const unseen = answers.reduce((n, a) => n + a.length, 0);
  assert.ok(unseen > 20000 && unseen < CONTEXT_DEFAULTS.catchup_chars, `没看过的原文 ${unseen} 字，在 2 万与 4 万之间：0.8 会找记录员，0.9 不找`);
  assert.ok(out.text.length <= CONTEXT_DEFAULTS.package_chars, `包 ${out.text.length} 字不超过整包上限`);
  assert.deepEqual(out.groups.map(g => g.key), ['fill', 'host'], '预览分组按包里的顺序');
  fx.freeze(c.batchId);
  assert.deepEqual(validateEvents(fx.events), []);
});

test('T344 past catchup_chars the earlier part goes to the recorder (the summary path); a single entry over quote_chars is cut', () => {
  const fx = two();
  mainLine(fx, 26);
  const c = fx.consult('p2', '你怎么看？');
  const out = fx.preview(c.batchId, 'p2');
  assert.equal(out.kind, 'needs_summary', '超过 4 万字走摘要路径');

  const one = two();
  const q1 = one.ask(['p1', 'p2'], '题目');
  one.freeze(q1.batchId);
  one.answer(q1.batchId, { p1: 'a', p2: 'b' });
  const b = one.ask(['p1'], '写长一点');
  one.freeze(b.batchId); one.accept('p1');
  const huge = one.reply('p1', synth(1, 9000));
  const cp = pkg(one.preview(one.consult('p2', '你看呢？').batchId, 'p2'));
  assert.deepEqual(cp.context.raw.find(r => r.seq === huge)?.excerpt, [0, CONTEXT_DEFAULTS.quote_chars], '单条超过 8000 字才节选');
  assert.match(cp.text, /节选前 8000 字，全文 9000 字/);
});
