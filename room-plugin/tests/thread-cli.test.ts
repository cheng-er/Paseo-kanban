// 0.9 R241 (T353): the command line's thread commands — target, ask (no --to → the current target;
// --consult with --fill / --blind), withhold, show. The payloads and the `show` lines come from the
// exact functions tools/room.mjs runs (tools/room-args.mjs), built from the real view and sent
// through the engine, so what the command line sends is what the room does.
import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error the CLI ships as plain .mjs — no type declarations for it
import { askPayload, parseArgs, participantRef, threadLines, withholdPayload } from '../tools/room-args.mjs';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, events, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { validateEvents } from '../shared/core/validate.ts';

const ps = [{ id: 'p1', alias: '甲', label: 'Claude' }, { id: 'p2', alias: '乙', label: 'Codex' }];
const ask = (...line: string[]) => askPayload(parseArgs(['r', ...line]), ps);

test('T353 parsing: participant names, ask payloads, withhold', () => {
  assert.equal(participantRef(ps, 'p2'), 'p2');
  assert.equal(participantRef(ps, '参与者甲'), 'p1');
  assert.equal(participantRef(ps, '乙'), 'p2');
  assert.equal(participantRef(ps, 'claude'), 'p1', '名字不分大小写');
  assert.equal(participantRef(ps, 'all', { all: true }), 'all');
  assert.throws(() => participantRef(ps, 'all'), /不能是 all/);
  assert.throws(() => participantRef(ps, 'kimi'), /没有参与者 kimi/);
  assert.throws(() => participantRef([...ps, { id: 'p3', alias: '丙', label: 'Claude' }], 'Claude'), /有 2 位参与者叫 Claude/);

  // ask: no --to → no `to` (the room sends to its current target); flags never swallow the question.
  assert.deepEqual(ask('日志要按天切吗？'), { text: '日志要按天切吗？', mode: 'auto' });
  assert.deepEqual(ask('--text', '同上'), { text: '同上', mode: 'auto' });
  assert.deepEqual(ask('--to', 'Codex,p1', '两位都看看'), { text: '两位都看看', mode: 'auto', to: ['p2', 'p1'] });
  assert.deepEqual(ask('--to', 'all', '大家'), { text: '大家', mode: 'auto', to: 'all' });
  assert.deepEqual(ask('--consult', 'Codex', '--fill', '漏洞在哪？'), { text: '漏洞在哪？', mode: 'auto', fill: 'fill', to: ['p2'], consult: true });
  assert.deepEqual(ask('--consult', '乙', '--blind', '只看问题本身'), { text: '只看问题本身', mode: 'auto', fill: 'blind', to: ['p2'], consult: true });
  assert.deepEqual(ask('--fill', '补上再问'), { text: '补上再问', mode: 'auto', fill: 'fill' }, '补齐条也能在普通发送里选');
  assert.deepEqual(ask('--quote', '3,5', '引用'), { text: '引用', mode: 'quote', quote_seqs: [3, 5] });
  assert.throws(() => ask('--consult', 'p2', '没选补不补'), /--fill（补齐背景）或 --blind/);
  assert.throws(() => ask('--consult', 'p2', '--to', 'p1', '--fill', 'x'), /不要再给 --to/);
  assert.throws(() => ask('--fill', '--blind', 'x'), /--fill 与 --blind 二选一/);
  assert.throws(() => ask('--fill', '--none', 'x'), /不能和 --quote、--none/);
  assert.throws(() => ask('--text', 'a', 'b'), /--text，二选一/);
  assert.throws(() => ask(), /要问什么/);

  assert.deepEqual(withholdPayload(parseArgs(['r', 'Claude', '12', '15,16']), ps), { participant_id: 'p1', seqs: [12, 15, 16] });
  assert.throws(() => withholdPayload(parseArgs(['r', 'p1']), ps), /至少一个 seq/);
  // The 0.8 spellings parse as before.
  assert.deepEqual(parseArgs(['r', '--participant', 'claude:plan', '--participant', 'codex:auto', '--no-wait']), { _: ['r'], participant: ['claude:plan', 'codex:auto'], 'no-wait': true });
  assert.deepEqual(parseArgs(['r', '--to', 'p1', '--text', '问题', '--none']), { _: ['r'], to: 'p1', text: '问题', none: true });
});

test('T353 the commands against a room: target, ask, ask --consult, withhold, show', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    const view = () => buildTalkView(room.state, svc.catalog.capabilities, () => 'idle', new Date().toISOString(), 4000);
    const run = (line: string[]) => askPayload(parseArgs(['r', ...line]), view().participants);
    const sent = (pid: string) => Object.values(room.state.dispatches).filter(d => d.participantId === pid && d.kind === 'say').at(-1)!;
    await open(svc, room, '走 SFTP 回传还是走中继推送？');
    assert.equal(threadLines(view())[0], '当前对象：全部');

    // target <room> Claude
    act(svc, room, 'set_target', { target: participantRef(view().participants, 'Claude', { all: true }) });
    assert.equal(room.state.target, 'p1');
    assert.equal(threadLines(view())[0], '当前对象：Claude（p1）');

    // ask <room> "…" → Claude, and the package is the question itself.
    act(svc, room, 'say', run(['那断线了怎么重传？']));
    assert.deepEqual(room.state.hostMessages.at(-1)!.to, ['p1']);
    await drive(svc, room, () => idle(room));
    assert.equal(sent('p1').text, '那断线了怎么重传？');
    let lines = threadLines(view());
    assert.match(lines.find((l: string) => l.startsWith('  p2'))!, /落后 1 轮 · \d+ 字/, 'show：Codex 落后 1 轮');
    assert.match(lines.find((l: string) => l.startsWith('  p1'))!, /← 当前对象 · 看到 seq \d+ · 不落后/);
    assert.match(lines.find((l: string) => l.startsWith('问问 Codex（p2）'))!, /补齐条 · 落后 1 轮/);

    // ask <room> "…" --consult Codex --fill: Codex catches up, the target stays Claude.
    act(svc, room, 'say', run(['--consult', 'Codex', '--fill', '漏洞在哪？']));
    const consult = room.state.hostMessages.at(-1)!;
    assert.deepEqual({ to: consult.to, consult: consult.consult, fill: consult.fill }, { to: ['p2'], consult: true, fill: 'fill' });
    await drive(svc, room, () => idle(room));
    assert.equal(room.state.target, 'p1');
    const consultReply = room.state.replies.at(-1)!.seq;
    lines = threadLines(view());
    assert.match(lines.find((l: string) => l.startsWith('  p2'))!, /不落后/, '补齐后 Codex 不落后');
    assert.match(lines.find((l: string) => l.startsWith('发给当前对象'))!, /附带条 · 请教问答 2 条/);

    // withhold <room> Claude <seq> <seq>: the next message to Claude is the question alone.
    act(svc, room, 'withhold', withholdPayload(parseArgs(['r', '参与者甲', String(consult.seq), String(consultReply)]), view().participants));
    assert.match(threadLines(view()).find((l: string) => l.startsWith('发给当前对象'))!, /不用补齐/);
    act(svc, room, 'say', run(['继续。']));
    await drive(svc, room, () => idle(room));
    assert.equal(sent('p1').text, '继续。');

    // ask --consult --blind: only the question.
    act(svc, room, 'say', run(['--consult', 'p2', '--blind', '只看问题本身呢？']));
    await drive(svc, room, () => idle(room));
    assert.equal(sent('p2').text, '只看问题本身呢？');
    assert.throws(() => act(svc, room, 'say', run(['--consult', 'Claude', '--fill', '问当前对象'])), /已经是当前对象/);

    // target all; ask without --to reaches everyone.
    act(svc, room, 'set_target', { target: participantRef(view().participants, 'all', { all: true }) });
    act(svc, room, 'say', run(['大家再看一眼。']));
    assert.deepEqual(room.state.hostMessages.at(-1)!.to, ['p1', 'p2']);
    await drive(svc, room, () => idle(room));
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
