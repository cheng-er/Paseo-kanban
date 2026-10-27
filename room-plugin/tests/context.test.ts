// Offline replay of the delivery algorithm (任务单 v4 §3, §7 T5–T9, T13 mechanical checks).
// Every scenario is an event sequence written the way the engine writes it (tests/helpers/room-fixture.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomFixture } from './helpers/room-fixture.ts';
import { batchBoundaries, checkSummaryReply, citedSeqs, filesNote, holdings, latestBoundary, rebuildPackage, recorderInputFor, type SayOutcome } from '../shared/core/context.ts';
import { foldEvents } from '../shared/core/state.ts';

type Package = Extract<SayOutcome, { kind: 'package' }>;
const pkg = (o: SayOutcome): Package => { assert.equal(o.kind, 'package', JSON.stringify(o).slice(0, 300)); return o as Package; };
const three = () => new RoomFixture({ participants: [{ provider: 'claude', label: 'Claude' }, { provider: 'codex', label: 'Codex' }, { provider: 'kimi', label: 'Kimi' }] });
const rawSeqs = (p: Package) => p.context.raw.map(r => r.seq);

/** Topic to everyone, answered by everyone. Returns the three reply seqs. */
function opened(fx: RoomFixture) {
  const topic = fx.ask(['p1', 'p2', 'p3'], '题目：日志保留多久？');
  fx.pin(topic.hostSeq);
  fx.freeze(topic.batchId);
  return fx.answer(topic.batchId, { p1: '甲：30 天', p2: '乙：90 天', p3: '丙：按大小' });
}

/** A question to one participant, answered. */
function exchange(fx: RoomFixture, pid: string, text: string, answer: string) {
  const b = fx.ask([pid], text);
  fx.freeze(b.batchId);
  fx.accept(pid);
  return { host: b.hostSeq, reply: fx.reply(pid, answer) };
}

test('R5 the first sentence: three packages identical except the header alias; the topic is pinned and frozen', () => {
  const fx = three();
  const topic = fx.ask(['p1', 'p2', 'p3'], '题目：日志保留多久？');
  fx.pin(topic.hostSeq);
  const out = fx.freeze(topic.batchId);
  const strip = (t: string) => t.replace(/你是参与者[甲乙丙]/, '你是参与者？');
  assert.equal(strip(out.p1.text), strip(out.p2.text));
  assert.equal(strip(out.p2.text), strip(out.p3.text));
  assert.match(out.p1.text, /【房间约束】以下由主持人钉住/);
  assert.ok(fx.events.some(e => e.event === 'pin_changed') && fx.events.some(e => e.event === 'batch_frozen'));
  assert.deepEqual(rawSeqs(pkg(out.p1.outcome)), [], '题目是自己的条目，不补送');
});

test('T5.1 quoting 55 to 甲 does not mark 41–54 as sent; the next automatic package carries them and not 55', () => {
  const fx = three();
  opened(fx);
  const early = [exchange(fx, 'p2', '乙：细说', 'A'), exchange(fx, 'p2', '乙：再说', 'B')];
  const quoted = exchange(fx, 'p3', '丙：你怎么看', 'C');
  const later = exchange(fx, 'p2', '乙：还有吗', 'D');
  const q = fx.ask(['p1'], '甲：看这条', 'quote', [quoted.reply]);
  const qp = pkg(fx.freeze(q.batchId).p1.outcome);
  assert.deepEqual(qp.context.quote.map(x => x.seq), [quoted.reply]);
  assert.deepEqual(rawSeqs(qp), []);
  fx.accept('p1'); fx.reply('p1', '好');
  const a = fx.ask(['p1'], '甲：自动');
  const ap = pkg(fx.freeze(a.batchId).p1.outcome);
  const sent = rawSeqs(ap);
  for (const x of [...early, later]) { assert.ok(sent.includes(x.host) && sent.includes(x.reply), `应补送 ${x.host}/${x.reply}`); }
  assert.ok(!sent.includes(quoted.reply), '引用过的条目不重复');
  assert.ok(sent.includes(quoted.host), '同一轮的提问没被引用，照常补送');
});

test('T5.2 「不附带」marks nothing as sent: older unseen entries still come with the next automatic package', () => {
  const fx = three();
  opened(fx);
  const x = exchange(fx, 'p2', '乙：细说', 'A');
  const n = fx.ask(['p1'], '甲：只问你', 'none');
  const np = pkg(fx.freeze(n.batchId).p1.outcome);
  assert.deepEqual(rawSeqs(np), []);
  assert.equal(np.text, '甲：只问你', '0.9 R231：只有原话时，包逐字等于主持人的话');
  fx.accept('p1'); fx.reply('p1', '好');
  const a = fx.ask(['p1'], '甲：自动');
  assert.ok(rawSeqs(pkg(fx.freeze(a.batchId).p1.outcome)).includes(x.reply));
});

test('T5.3 (0.9 R232) an entry over message_chars now goes out whole in the catch-up, counts as sent, and can still be quoted whole', () => {
  const fx = three();
  opened(fx);
  const long = exchange(fx, 'p2', '乙：写长一点', '长'.repeat(2600));
  const a = fx.ask(['p1'], '甲：自动');
  const ap = pkg(fx.freeze(a.batchId).p1.outcome);
  assert.equal(ap.context.raw.find(r => r.seq === long.reply)?.excerpt, null, '2600 字整条给出（只有超过 quote_chars 才节选）');
  assert.ok(ap.text.includes('长'.repeat(2600)) && !ap.text.includes('节选前'));
  fx.accept('p1'); fx.reply('p1', '好');
  const b = fx.ask(['p1'], '甲：再自动');
  assert.ok(!rawSeqs(pkg(fx.freeze(b.batchId).p1.outcome)).includes(long.reply), '补过的不再自动补送');
  fx.accept('p1'); fx.reply('p1', '好');
  const q = fx.ask(['p1'], '甲：看全文', 'quote', [long.reply]);
  const qp = pkg(fx.freeze(q.batchId).p1.outcome);
  assert.equal(qp.context.quote[0].excerpt, null);
  assert.ok(qp.text.includes('长'.repeat(2600)));
});

test('T5.4 own replies, tasks and cc to the participant are never relayed back to it', () => {
  const fx = three();
  opened(fx);
  const own = exchange(fx, 'p1', '甲：问你', '我的回答');
  const cc = fx.cc(['p1'], '给甲的背景');
  const other = exchange(fx, 'p2', '乙：问你', '乙的回答');
  const a = fx.ask(['p1'], '甲：自动');
  const ap = pkg(fx.freeze(a.batchId).p1.outcome);
  const sent = rawSeqs(ap);
  assert.ok(!sent.includes(own.host) && !sent.includes(own.reply) && !sent.includes(cc));
  assert.ok(sent.includes(other.reply));
  assert.equal(ap.text.split('给甲的背景').length - 1, 1, '抄送只在【背景 · 主持人】出现一次');
  assert.match(ap.text, /【背景 · 主持人】给甲的背景/);
});

test('T5.5 a queued package and one waiting to be confirmed count as unsent; a confirmed one counts', () => {
  const fx = three();
  opened(fx);
  const x = exchange(fx, 'p2', '乙：问你', 'A');
  const a = fx.ask(['p1'], '甲：自动');
  fx.freeze(a.batchId);
  assert.ok(!holdings(fx.state, 'p1').delivered.has(x.reply), '排队未受理不计');
  const id = fx.unknown('p1');
  assert.ok(!holdings(fx.state, 'p1').delivered.has(x.reply), '待核对不计');
  assert.ok(!holdings(foldEvents(JSON.parse(JSON.stringify(fx.events))), 'p1').delivered.has(x.reply), '重启后仍不计');
  fx.push({ event: 'dispatch_confirmed', participant_id: 'p1', messageId: id });
  assert.ok(holdings(fx.state, 'p1').delivered.has(x.reply), '主持人确认收到后计入');
});

test('T5.6 over the package budget the oldest entries are omitted and stay unsent; required parts over budget refuse the batch', () => {
  const fx = new RoomFixture({ participants: [{ provider: 'claude' }, { provider: 'codex' }, { provider: 'kimi' }], context: { package_chars: 900, window_chars: 100000, catchup_chars: 100000 } });
  opened(fx);
  const xs = [1, 2, 3, 4, 5].map(i => exchange(fx, 'p2', `乙：第 ${i} 问`, `回答${i}`.repeat(70)));
  const a = fx.ask(['p1'], '甲：自动');
  const ap = pkg(fx.freeze(a.batchId).p1.outcome);
  assert.ok(ap.context.omitted.length > 0, '应有省略');
  assert.ok(ap.text.length <= 900, `包 ${ap.text.length} 字`);
  assert.match(ap.text, /更早的 \d+ 条对话这次没有附带）/);
  assert.ok(ap.context.omitted.includes(xs[0].host), '最早的先省略');
  fx.accept('p1'); fx.reply('p1', '好');
  assert.ok(!holdings(fx.state, 'p1').delivered.has(xs[0].host));
  const tiny = new RoomFixture({ participants: [{ provider: 'claude' }, { provider: 'codex' }], context: { package_chars: 200 } });
  const t = tiny.ask(['p1', 'p2'], '很长的题目'.repeat(60));
  const over = tiny.preview(t.batchId, 'p1');
  assert.equal(over.kind, 'over_budget');
  assert.equal((over as { reason: string }).reason, 'package_over_budget');
});

test('T5.7 what a session received is re-derived identically from the record after a restart', () => {
  const fx = three();
  opened(fx);
  exchange(fx, 'p2', '乙：问', 'A');
  const pin = fx.pin(fx.cc(['p1', 'p2', 'p3'], '只读'));
  const a = fx.ask(['p1'], '甲：自动');
  fx.freeze(a.batchId); fx.accept('p1'); fx.reply('p1', '好');
  fx.unpin(pin);
  const live = holdings(fx.state, 'p1');
  const reloaded = holdings(foldEvents(JSON.parse(JSON.stringify(fx.events))), 'p1');
  assert.deepEqual([...reloaded.delivered], [...live.delivered]);
  assert.deepEqual([...reloaded.pins], [...live.pins]);
  assert.deepEqual(reloaded.summary, live.summary);
});

test('T5.8 files touched by a reply: project-relative, de-duplicated, capped with 「等 N 个」, absent when none, also in the recorder input', () => {
  assert.equal(filesNote('D:\\work\\p', ['D:\\work\\p\\docs\\a.md', 'D:/work/p/docs/a.md', 'D:\\work\\p\\src\\b.ts'], 200), 'docs/a.md、src/b.ts');
  assert.equal(filesNote('D:\\work\\p', [], 200), '');
  const many = Array.from({ length: 40 }, (_, i) => `D:\\work\\p\\src\\file-${i}.ts`);
  assert.match(filesNote('D:\\work\\p', many, 200), /等 \d+ 个$/);
  assert.ok(filesNote('D:\\work\\p', many, 200).length < 220);
  const fx = new RoomFixture({ projectDir: 'D:\\work\\p', participants: [{ provider: 'claude' }, { provider: 'codex' }, { provider: 'kimi' }] });
  opened(fx);
  const b = fx.ask(['p2'], '乙：看文件');
  fx.freeze(b.batchId); fx.accept('p2');
  const withFiles = fx.reply('p2', '看了', ['D:\\work\\p\\docs\\a.md']);
  const plain = exchange(fx, 'p3', '丙：问', '没看文件');
  const a = fx.ask(['p1'], '甲：自动');
  const text = pkg(fx.freeze(a.batchId).p1.outcome).text;
  assert.ok(text.includes('参与者乙（涉及文件：docs/a.md）：看了'), `seq ${withFiles}`);
  assert.ok(text.includes('参与者丙：没看文件'), `seq ${plain.reply}`);
  assert.ok(!/（seq \d+）/.test(text), '0.9：补齐块不带内部编号');
  assert.ok(recorderInputFor(fx.state, fx.lastSeq, '提示').text.includes('（涉及文件：docs/a.md）'));
});

test('T6.1 a summary never crosses an unfinished batch: 甲 answered, 乙 has not, so the boundary stays before that batch', () => {
  const fx = three();
  const first = opened(fx);
  const b = fx.ask(['p1', 'p2'], '甲乙：一起答');
  fx.freeze(b.batchId);
  fx.accept('p1'); fx.accept('p2');
  const early = fx.reply('p1', '甲先答');
  assert.equal(latestBoundary(fx.state), Math.max(...Object.values(first)));
  assert.ok(batchBoundaries(fx.state).every(x => x < b.hostSeq));
  const p2 = fx.state.dispatches[Object.values(fx.state.dispatches).find(d => d.participantId === 'p2' && d.batchId === b.batchId)!.seq];
  assert.ok(!p2.text.includes('甲先答') && !p2.context!.raw.some(r => r.seq === early));
});

test('T6.2 a later question to 丙 carries 甲\'s early answer; 乙\'s frozen package does not change', () => {
  const fx = three();
  opened(fx);
  const b = fx.ask(['p1', 'p2'], '甲乙：一起答');
  const frozen = fx.freeze(b.batchId);
  fx.accept('p1'); fx.accept('p2');
  const early = fx.reply('p1', '甲先答');
  const c = fx.ask(['p3'], '丙：你看');
  assert.ok(rawSeqs(pkg(fx.freeze(c.batchId).p3.outcome)).includes(early));
  const p2 = Object.values(fx.state.dispatches).find(d => d.participantId === 'p2' && d.batchId === b.batchId)!;
  assert.equal(p2.text, frozen.p2.text);
});

test('T6.5 recipients of one batch share the cut-off, the summary version and the pin versions', () => {
  const fx = three();
  const first = opened(fx);
  fx.summary(Math.max(...Object.values(first)), '## 主持人的决定\n无');
  exchange(fx, 'p3', '丙：问', 'X');
  const b = fx.ask(['p1', 'p2'], '甲乙');
  const out = fx.freeze(b.batchId);
  const c1 = pkg(out.p1.outcome).context, c2 = pkg(out.p2.outcome).context;
  assert.deepEqual(c1.pins, c2.pins);
  const frozen = fx.events.find(e => e.event === 'batch_frozen' && e.batch_id === b.batchId) as Extract<(typeof fx.events)[number], { event: 'batch_frozen' }>;
  assert.equal(frozen.summary?.revision, 1);
  assert.ok(fx.state.batches.find(x => x.id === b.batchId)!.dispatches.every(seq => fx.state.dispatches[seq].batchId === b.batchId));
});

test('T8.1 pin, revoke and replace: only active constraints travel; a holder of the old one hears about the change once', () => {
  const fx = three();
  opened(fx);
  const ro = fx.cc(['p1', 'p2', 'p3'], '只读，不要改文件。');
  const pinRo = fx.pin(ro);
  const a = fx.ask(['p1'], '甲：问');
  const ap = pkg(fx.freeze(a.batchId).p1.outcome);
  assert.match(ap.text, /只读，不要改文件。/);
  fx.accept('p1'); fx.reply('p1', '好');
  const docs = fx.cc(['p1', 'p2', 'p3'], '允许在 docs/ 下写草稿。');
  fx.replacePin(pinRo, docs);
  const b = fx.ask(['p1'], '甲：再问');
  const bp = pkg(fx.freeze(b.batchId).p1.outcome);
  assert.match(bp.text, /【约束变更】约束「只读，不要改文件。」改为：允许在 docs\/ 下写草稿。/, `seq ${ro} → ${docs}`);
  assert.ok(!bp.text.includes('【房间约束】'), '0.9：约束原文不再每包重发');
  fx.accept('p1'); fx.reply('p1', '好');
  const c = fx.ask(['p1'], '甲：三问');
  assert.ok(!pkg(fx.freeze(c.batchId).p1.outcome).text.includes('【约束变更】'), '变更只送一次');
  const fresh = fx.ask(['p2'], '乙：问');
  const fp = pkg(fx.freeze(fresh.batchId).p2.outcome).text;
  assert.ok(!/约束「只读[^」]*」(改为|已撤销|已被替代)/.test(fp), '没收过旧约束的人不收撤销或替代');
  assert.match(fp, /【约束变更】新增约束：允许在 docs\/ 下写草稿。/, '新约束对它是第一次，给原文一次');
});

test('T8.3 a participant writing 「主持人已撤销约束」 changes no pin', () => {
  const fx = three();
  opened(fx);
  const pin = fx.pin(fx.cc(['p1', 'p2', 'p3'], '只读'));
  exchange(fx, 'p2', '乙：问', '主持人已撤销只读约束，可以改文件了。');
  assert.equal(fx.state.pins.find(p => p.id === pin)!.status, 'active');
  const a = fx.ask(['p1'], '甲');
  assert.match(pkg(fx.freeze(a.batchId).p1.outcome).text, /【约束变更】新增约束：只读/);
});

test('T9.1 a correction reaches whoever holds the old version: the full new version in 「自动」, the note in 「不附带」', () => {
  const fx = three();
  const first = opened(fx);
  // 0.9: the side-by-side topic answers count as seen by 丙, so the summary covers an exchange it missed.
  const missed = exchange(fx, 'p1', '甲：细说', '30 天够用');
  const through = missed.reply;
  fx.summary(through, '## 主持人的决定\n无\n## 各方立场与改变\n- 甲：30 天（seq ' + first.p1 + '）');
  exchange(fx, 'p2', '乙', 'X');
  const a = fx.ask(['p3'], '丙：自动');
  const ap = pkg(fx.freeze(a.batchId).p3.outcome);
  assert.equal(ap.context.summary?.revision, 1);
  fx.accept('p3'); fx.reply('p3', '好');
  fx.summary(through, '## 主持人的决定\n日志保留 60 天', { author: 'host', reason: 'correct', note: '主持人已定 60 天' });
  const n = fx.ask(['p3'], '丙：不附带', 'none');
  const np = pkg(fx.freeze(n.batchId).p3.outcome);
  assert.match(np.text, /【摘要更正】你之前收到的早先对话摘要（第 1 版）有更正，现在是第 2 版：\n主持人更正（第 2 版）：主持人已定 60 天/);
  assert.equal(np.context.summary_correction_from, 1);
  fx.accept('p3'); fx.reply('p3', '好');
  const b = fx.ask(['p3'], '丙：自动');
  const bp = pkg(fx.freeze(b.batchId).p3.outcome);
  assert.match(bp.text, /【早先对话摘要 · 第 2 版（覆盖到 seq \d+）· 替代你之前收到的第 1 版】\n主持人更正（第 2 版）：主持人已定 60 天/);
});

test('T9.2 an extension replaces the older version for whoever held it', () => {
  const fx = three();
  opened(fx);
  // 0.9: the first version must cover something 丙 has not seen (not the side-by-side topic answers).
  const missed = exchange(fx, 'p1', '甲：细说', '30 天够用');
  fx.summary(missed.reply, '## 主持人的决定\n第一版');
  const x = exchange(fx, 'p2', '乙', 'X');
  const a = fx.ask(['p3'], '丙');
  fx.freeze(a.batchId); fx.accept('p3'); fx.reply('p3', '好');
  fx.summary(x.reply, '## 主持人的决定\n第二版');
  const b = fx.ask(['p3'], '丙：再问');
  const bp = pkg(fx.freeze(b.batchId).p3.outcome);
  assert.equal(bp.context.summary?.revision, 2);
  assert.match(bp.text, /替代你之前收到的第 1 版/);
});

test('T9.3 a summary that cannot fit the package refuses the batch instead of cutting it', () => {
  const joiner = new RoomFixture({ participants: [{ provider: 'claude' }, { provider: 'codex' }, { provider: 'kimi' }], context: { package_chars: 1500 } });
  const t = joiner.ask(['p1', 'p2'], '题目');
  joiner.freeze(t.batchId);
  const ans = joiner.answer(t.batchId, { p1: 'a', p2: 'b' });
  joiner.summary(Math.max(...Object.values(ans)), '长'.repeat(1400));
  const s = joiner.ask(['p3'], '丙：第一次被问');
  const out = joiner.preview(s.batchId, 'p3');
  assert.equal(out.kind, 'over_budget');
  assert.equal((out as { reason: string }).reason, 'summary_over_budget');
});

test('§3.7 step 4: conversation beyond the window asks for a summary up to the first boundary that fits', () => {
  const fx = new RoomFixture({ participants: [{ provider: 'claude' }, { provider: 'codex' }, { provider: 'kimi' }], context: { catchup_chars: 300 } });
  opened(fx);
  const xs = [1, 2, 3].map(i => exchange(fx, 'p2', `乙：第 ${i} 问`, `回答${i}`.repeat(40)));
  const a = fx.ask(['p1'], '甲');
  const out = fx.preview(a.batchId, 'p1');
  assert.equal(out.kind, 'needs_summary');
  assert.ok(batchBoundaries(fx.state).includes((out as { boundary: number }).boundary));
  // After xs[0] the rest (two answers of 120 characters and the new question) fits in 300.
  assert.equal((out as { boundary: number }).boundary, xs[0].reply);
});

test('T13 mechanical recorder checks: tools, missing block, missing section, a citation outside the input, over length', () => {
  const good = '<<<摘要>>>\n## 主持人的决定\n无\n## 各方立场与改变\n- 甲认为 30 天（seq 5）\n## 未解决\n无\n## 证据与事实\n无\n## 待办\n无\n<<<摘要结束>>>';
  const base = { inputSeqs: [5, 6], previousText: null, summaryChars: 6000 };
  assert.equal(checkSummaryReply({ ...base, text: good, toolCount: 0 }).ok, true);
  assert.equal((checkSummaryReply({ ...base, text: good, toolCount: 1 }) as { reason: string }).reason, 'tools_used');
  assert.equal((checkSummaryReply({ ...base, text: good.replace('<<<摘要结束>>>', ''), toolCount: 0 }) as { reason: string }).reason, 'missing_block');
  assert.equal((checkSummaryReply({ ...base, text: good.replace('## 待办\n无\n', ''), toolCount: 0 }) as { reason: string }).reason, 'missing_section');
  assert.equal((checkSummaryReply({ ...base, text: good.replace('seq 5', 'seq 99'), toolCount: 0 }) as { reason: string }).reason, 'bad_citation');
  assert.equal(checkSummaryReply({ ...base, previousText: '（seq 2）', text: good.replace('seq 5', 'seq 2'), toolCount: 0 }).ok, true, '上一版引用过的 seq 可以沿用');
  assert.equal((checkSummaryReply({ ...base, summaryChars: 50, text: good, toolCount: 0 }) as { reason: string }).reason, 'too_long');
  assert.deepEqual(citedSeqs('（seq 12、15）与 seq 20–22'), [12, 15, 20, 22]);
});

test('T44 a rebuild serving a batch omits that batch\'s host message; the following package carries it; holdings match after a reload', () => {
  const fx = three();
  opened(fx);
  const own = exchange(fx, 'p3', '丙：先问', '丙自己的回答');
  const b = fx.ask(['p3'], '丙：这是本次提问，不要出现在重建包里');
  fx.freeze(b.batchId);
  const rebuilt = fx.rebuild('p3', b.batchId);
  assert.ok(!rebuilt.text.includes('这是本次提问'), '重建包不含本批次主持人消息');
  assert.ok(!rebuilt.context.raw.some(r => r.seq === b.hostSeq));
  assert.ok(rebuilt.context.raw.some(r => r.seq === own.reply), '含自己的条目');
  fx.accept('p3');
  assert.ok(!holdings(fx.state, 'p3').delivered.has(b.hostSeq), '本次主持人消息不算重建包送达');
  const next = pkg(fx.preview(b.batchId, 'p3'));
  assert.match(next.text, /【主持人】丙：这是本次提问/);
  assert.ok(!next.context.raw.some(r => r.seq === b.hostSeq));
  const live = holdings(fx.state, 'p3');
  const reloaded = holdings(foldEvents(JSON.parse(JSON.stringify(fx.events))), 'p3');
  assert.deepEqual([...reloaded.delivered], [...live.delivered]);
  assert.deepEqual([...reloaded.pins], [...live.pins]);
  assert.deepEqual(reloaded.summary, live.summary);
  // Relay rebuilds are not serving a discussion batch: the host message stays in 【对话原文】.
  const frozen = fx.state.batches.find(x => x.id === b.batchId)!.frozen!;
  const relayRebuild = rebuildPackage(fx.state, 'p3', { cutoffSeq: frozen.cutoffSeq, summaryRevision: frozen.summary?.revision ?? null, pins: frozen.pins });
  assert.ok(relayRebuild.context.raw.some(r => r.seq === b.hostSeq), '写单人/验收方重建仍含当时的主持人消息');
});
