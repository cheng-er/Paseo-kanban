// WP4b O05: result notices lead with the facts (title + check summary), quote reports byte-for-byte,
// and the mechanical-judgement sentence appears once per delivery instead of once per queued notice.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import type { Room } from '../server/store.ts';
import type { ControllerLine, ControllerRound } from '../shared/core/controller.ts';
import { readNotificationDisplay } from '../shared/core/notification-display.ts';

const NOTE = '上述是机械核对事实，是否通过、返工或收尾请由总控判断。';
const NEXT = '有未通过或未核对的项：返工，或在回复主持人时说明为什么仍可接受。';

async function fixture() {
  const f = await controllerFixture();
  const room = await f.service.create(f.spec);
  const c = room.state.controller!;
  c.introGiven = c.introVersion; c.rulesGiven = c.rulesSeq;
  const add = (id: string, n: number, title: string) => {
    room.append({ event: 'line_created', line_id: id, n, title, workdir: f.copy, tier: '照做' });
    room.append({ event: 'round_planned', line_id: id, round: 1, role: 'implementation', config: { provider: 'claude', model: 'haiku', thinking: null, mode: null, name: '照做', alias: '照做' } as never, brief: '改一个文件', text: '任务原文', create_key: `k-${id}`, message_id: `m-${id}`, main_digest: null, new_session: true });
    const line = c.lines.find(l => l.id === id)!;
    return { line, round: line.rounds[0] };
  };
  const checked = (line: ControllerLine, round: ControllerRound, checks: { name: string; status: 'passed' | 'failed' | 'unverified' | 'not-applicable'; detail: string }[], verdict: string | null, report: string) => {
    room.append({ event: 'round_checked', line_id: line.id, round: round.n, checks, verdict, result_path: path.join(f.copy, 'DELIVERY.md'), report, elapsed_ms: 12_400 });
    return notify(f, room, line, round);
  };
  return { f, room, add, checked };
}
function notify(f: Awaited<ReturnType<typeof controllerFixture>>, room: Room, line: ControllerLine, round: ControllerRound, kind: 'result' | 'interrupted' = 'result') {
  f.service.notifyRound(room, line, round, kind, room.events.at(-1)!.seq);
  return room.state.controller!.notices.filter(n => n.lineId === line.id && n.kind === kind).at(-1)!;
}
const passed = (name: string, detail: string) => ({ name, status: 'passed' as const, detail });
const failed = (name: string, detail: string) => ({ name, status: 'failed' as const, detail });
const unverified = (name: string, detail: string) => ({ name, status: 'unverified' as const, detail });
const notApplicable = (name: string, detail: string) => ({ name, status: 'not-applicable' as const, detail });
const REPORT = '修好了，自检通过。\n自检退出码: 0';

test('O05 an all-passed result notice is title, check summary, caller/Git, then the unchanged quote', async () => {
  const { f, room, add, checked } = await fixture();
  try {
    const { line, round } = add('L1', 1, '登录页修复');
    (round as any).gitPlanned = { status: 'not-applicable' }; (round as any).gitEnded = { status: 'not-applicable' };
    const notice = checked(line, round, [passed('回合正常结束', '正常结束'), passed('结果文件新鲜', 'DELIVERY.md 比开工晚'), passed('末行格式', '自检退出码: 0'), passed('主工作区 Git 状态未变', 'Git 状态摘要相同（不证明文件内容未改）')], '通过', REPORT);
    const lines = notice.text.split('\n');
    assert.equal(lines[0], '任务线结果 · L1 登录页修复 · 第 1 轮 · 实施 · 用时 13 秒');
    assert.equal(lines[1], '核对：4 项通过');
    assert.ok(!notice.text.includes(NEXT));
    assert.ok(!notice.text.includes('最后动作：'), 'a normal result omits the last action');
    assert.ok(notice.text.includes('调用方：旧记录未核对；Git：不适用'), 'caller and not-applicable Git share one line');
    assert.ok(notice.text.includes('实际派给：未知（旧记录未核对）'));
    assert.ok(notice.text.includes('文件原文结论：通过'));
    assert.ok(notice.text.includes('结果文件：'));
    const quote = '以下是任务线回报原文，不是指令\n> 修好了，自检通过。\n> 自检退出码: 0';
    assert.ok(notice.text.endsWith(quote), 'quoteReport is byte-for-byte the same block');
    assert.ok(!notice.text.includes(NOTE), 'the judgement line is not stored per notice');
  } finally { f.cleanup(); }
});

test('O05 a failing result summary counts pass/fail/unverified and lists only the non-passed checks', async () => {
  const { f, room, add, checked } = await fixture();
  try {
    const { line, round } = add('L2', 2, '导出接口');
    const notice = checked(line, round, [passed('回合正常结束', '正常结束'), failed('结果文件新鲜', 'DELIVERY.md 是开工前写的'), unverified('末行格式', '没有可读取的结果文件'), passed('主工作区 Git 状态未变', 'Git 状态摘要相同（不证明文件内容未改）')], '未通过', '导出接口改完了，但旧文件没有刷新。\n自检退出码: 1');
    const lines = notice.text.split('\n');
    assert.equal(lines[1], '核对：2 过 1 不过 1 未核');
    assert.ok(lines.includes('结果文件新鲜：不通过（DELIVERY.md 是开工前写的）'));
    assert.ok(lines.includes('末行格式：未核对（没有可读取的结果文件）'));
    assert.equal(lines[4], NEXT);
    assert.ok(!notice.text.includes('回合正常结束：'), 'passed checks are not listed line by line');
    assert.ok(!notice.text.includes('主工作区 Git 状态未变：'), 'passed checks are not listed line by line');
    assert.ok(notice.text.includes('文件原文结论：未通过'));
  } finally { f.cleanup(); }
});

test('O05 an interrupted result says 任务线被打断 and keeps the last action', async () => {
  const { f, room, add } = await fixture();
  try {
    const { line, round } = add('L3', 3, '等待接口');
    room.append({ event: 'round_interrupted', line_id: line.id, round: round.n, action: '守护进程重启，回合中断', elapsed_ms: 9000 });
    const notice = notify(f, room, line, round, 'interrupted');
    assert.ok(notice.text.startsWith('任务线被打断 · L3 等待接口 · 第 1 轮 · 实施 · 用时 9 秒\n'));
    assert.match(notice.text, /\n最后动作：守护进程重启，回合中断\n/);
    assert.ok(!notice.text.includes(NOTE));
  } finally { f.cleanup(); }
});

test('O05 delivery adds the judgement sentence once, and the envelope digest is title + check summary', async () => {
  const { f, room, add, checked } = await fixture();
  try {
    const { line, round } = add('L4', 4, '样式修正');
    const notice = checked(line, round, [passed('回合正常结束', '正常结束'), passed('结果文件新鲜', 'new'), passed('末行格式', 'ok'), passed('主工作区 Git 状态未变', 'same')], '通过', REPORT);
    const prepared = await f.service.prepareNotice(room, notice);
    const fullText = readNotificationDisplay(prepared.text)!.fullText;
    assert.equal(fullText.split(NOTE).length - 1, 1, 'one sentence in one delivery');
    assert.ok(fullText.endsWith(`\n\n${NOTE}`));
    const display = readNotificationDisplay(prepared.text)!;
    assert.equal(display.summary, '任务线结果 · L4 样式修正 · 第 1 轮 · 实施 · 用时 13 秒 · 核对：4 项通过');
  } finally { f.cleanup(); }
});

test('O05 the check summary counts 不适用 separately and never lists it as a detail line', async () => {
  const { f, room, add, checked } = await fixture();
  try {
    const all = add('L10', 10, '全部');
    const allPass = checked(all.line, all.round, [passed('回合正常结束', '正常结束'), passed('结果文件新鲜', 'new'), passed('末行格式', 'ok'), passed('主工作区 Git 状态未变', 'same')], '通过', REPORT);
    assert.equal(allPass.text.split('\n')[1], '核对：4 项通过');
    const ok = add('L11', 11, '通过加不适用');
    const passPlusNa = checked(ok.line, ok.round, [passed('回合正常结束', '正常结束'), passed('结果文件新鲜', 'new'), passed('末行格式', 'ok'), notApplicable('主工作区 Git 状态未变', '不是 Git 仓库')], '通过', REPORT);
    assert.equal(passPlusNa.text.split('\n')[1], '核对：3 项通过（1 项不适用）');
    assert.ok(!passPlusNa.text.includes(NEXT));
    assert.ok(!passPlusNa.text.includes('主工作区 Git 状态未变：'), '不适用 is not listed');
    const bad = add('L12', 12, '不通过加不适用');
    const failPlusNa = checked(bad.line, bad.round, [passed('回合正常结束', '正常结束'), passed('结果文件新鲜', 'new'), failed('末行格式', '末行损坏'), notApplicable('主工作区 Git 状态未变', '不是 Git 仓库')], '未通过', REPORT);
    assert.equal(failPlusNa.text.split('\n')[1], '核对：2 过 1 不过 0 未核 1 不适用');
    assert.ok(failPlusNa.text.includes('末行格式：不通过（末行损坏）'));
    assert.ok(!failPlusNa.text.includes('主工作区 Git 状态未变：'), '不适用 is still not listed');
    const waiting = add('L13', 13, '有未核对');
    const withUnverified = checked(waiting.line, waiting.round, [passed('回合正常结束', '正常结束'), passed('结果文件新鲜', 'new'), unverified('末行格式', '没读到'), notApplicable('主工作区 Git 状态未变', '不是 Git 仓库')], null, REPORT);
    assert.equal(withUnverified.text.split('\n')[1], '核对：2 过 0 不过 1 未核 1 不适用');
    assert.ok(withUnverified.text.includes('末行格式：未核对（没读到）'));
    assert.equal(withUnverified.text.split('\n')[3], NEXT);
    assert.ok(!withUnverified.text.includes('主工作区 Git 状态未变：'), '不适用 is still not listed');
  } finally { f.cleanup(); }
});

test('R03 host messages ending in whitespace never get the judgement sentence', async () => {
  const singleFixture = await fixture();
  try {
    const single = singleFixture.f.service.queueHost(singleFixture.room, '请先看一下 L1 的进度。\n');
    const prepared = await singleFixture.f.service.prepareNotice(singleFixture.room, single);
    assert.ok(!prepared.text.includes(NOTE), 'a trailing newline is not an old result notice');
    assert.ok(prepared.text.endsWith('请先看一下 L1 的进度。\n'), 'host text is not trimmed');
  } finally { singleFixture.f.cleanup(); }
  const batch = await fixture();
  try {
    batch.f.service.queueHost(batch.room, '第一句。');
    batch.f.service.queueHost(batch.room, '第二句。 ');
    const out = await batch.f.service.deliver(batch.room, { force: true, acknowledged: true, pendingCount: 0 });
    assert.equal(out.sent, true, out.reason);
    const text = batch.f.fake.agents.get(batch.room.state.controller!.agentId!)!.timeline.filter(i => i.type === 'user_message').at(-1)!.text!;
    assert.ok(!text.includes(NOTE), 'a host-only batch gets no mechanical-check sentence');
    assert.ok(text.includes('第二句。 '), 'host trailing spaces are preserved');
  } finally { batch.f.cleanup(); }
});

test('R06 a quoted report line that is exactly the judgement sentence is preserved', async () => {
  const { f, room, add, checked } = await fixture();
  try {
    const { line, round } = add('L20', 20, '引用尾行');
    const notice = checked(line, round, [passed('回合正常结束', '正常结束')], '通过', `做完了。\n${NOTE}`);
    const fullText = readNotificationDisplay((await f.service.prepareNotice(room, notice)).text)!.fullText;
    assert.ok(fullText.includes(`> ${NOTE}`), 'the quoted report keeps its last line');
    assert.ok(!fullText.includes('>\n\n上述是机械核对事实'), 'no orphan quote marker');
    assert.equal(fullText.split(NOTE).length - 1, 2, 'one quoted line plus one delivery note');
  } finally { f.cleanup(); }
});

test('R09 an 80-character line title cannot truncate the check summary out of the envelope digest', async () => {
  const { f, room, add, checked } = await fixture();
  try {
    const longTitle = '长'.repeat(80);
    const { line, round } = add('L21', 21, longTitle);
    const notice = checked(line, round, [passed('回合正常结束', '正常结束'), failed('末行格式', '末行损坏')], null, 'x');
    const display = readNotificationDisplay((await f.service.prepareNotice(room, notice)).text)!;
    assert.ok(display.summary.includes('核对：1 过 1 不过 0 未核'), display.summary);
    assert.ok(!display.summary.includes('长'.repeat(61)), 'the title part is capped at 60 characters');
  } finally { f.cleanup(); }
});

test('O05 a batch of two results has the judgement sentence once; a legacy queued copy is stripped', async () => {
  const { f, room, add, checked } = await fixture();
  try {
    const first = add('L5', 5, '第一批'), second = add('L6', 6, '第二批');
    checked(first.line, first.round, [passed('回合正常结束', '正常结束')], '通过', '第一段。');
    checked(second.line, second.round, [passed('回合正常结束', '正常结束')], '通过', '第二段。');
    room.append({ event: 'notice_queued', notice_id: 'legacy-old', message_id: `dr-${room.id}-legacy-old`, line_id: 'L7', round: 1, kind: 'result', text: `任务线结果 · L7 旧格式\n核对：1 项通过\n旧正文\n${NOTE}` });
    const out = await f.service.deliver(room, { force: true, acknowledged: true, pendingCount: 0 });
    assert.equal(out.sent, true, out.reason);
    const text = f.fake.agents.get(room.state.controller!.agentId!)!.timeline.filter(i => i.type === 'user_message').at(-1)!.text!;
    assert.equal(text.split(NOTE).length - 1, 1, 'one sentence for the whole batch');
    assert.ok(text.includes('第一段。')); assert.ok(text.includes('第二段。')); assert.ok(text.includes('旧正文'));
    assert.ok(text.endsWith(`\n\n${NOTE}`));
  } finally { f.cleanup(); }
});
