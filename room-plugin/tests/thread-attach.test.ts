// 0.9 R234 (T346): a consult's Q&A comes back to the main line by itself — the next package to the
// current target attaches it; `withhold` keeps chosen entries away from one participant for good.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomFixture } from './helpers/room-fixture.ts';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, events, eventsOf, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { ATTACH_HEAD, FILL_HEAD, holdings, threadPending, type SayOutcome } from '../shared/core/context.ts';
import { foldEvents } from '../shared/core/state.ts';
import { validateEvents } from '../shared/core/validate.ts';

type Package = Extract<SayOutcome, { kind: 'package' }>;
const pkg = (o: SayOutcome): Package => { assert.equal(o.kind, 'package', JSON.stringify(o).slice(0, 300)); return o as Package; };

function mainLine(fx: RoomFixture, rounds: number) {
  const q1 = fx.ask(['p1', 'p2'], '走 SFTP 回传还是走中继推送？');
  fx.freeze(q1.batchId);
  fx.answer(q1.batchId, { p1: '倾向 SFTP。', p2: '倾向中继。' });
  fx.setTarget('p1');
  for (let i = 1; i <= rounds; i++) {
    const b = fx.ask(['p1'], `第 ${i} 问`);
    fx.freeze(b.batchId); fx.accept('p1'); fx.reply('p1', `第 ${i} 答`);
  }
}

function consult(fx: RoomFixture, text: string, answer: string, fill: 'fill' | 'blind' = 'fill') {
  const c = fx.consult('p2', text, fill);
  const out = pkg(fx.freeze(c.batchId).p2.outcome);
  fx.accept('p2');
  const reply = fx.reply('p2', answer);
  return { hostSeq: c.hostSeq, reply, out };
}

test('T346 the consult Q&A is attached to the next package to the target, once; withheld entries never go and are not counted', () => {
  const fx = new RoomFixture({ participants: [{ provider: 'claude', label: 'Claude' }, { provider: 'codex', label: 'Codex' }], shortName: 'room-test-at' });
  mainLine(fx, 3);
  const c1 = consult(fx, '你觉得 @{p1} 的方案最大的漏洞在哪？', '改名那步会被占用卡住。');
  assert.ok(c1.out.text.startsWith(`${FILL_HEAD}\n`), 'Codex 补齐了 3 轮');
  assert.equal(c1.out.context.raw.length, 6);

  const before = threadPending(fx.state, 'p1');
  assert.deepEqual(before.attach.map(e => e.seq), [c1.hostSeq, c1.reply], '甲下一条要附带的正是这段请教问答');
  assert.equal(before.fill.length, 0);
  assert.equal(before.rounds, 1);
  const b = fx.ask(['p1'], 'Codex 说改名那步会被占用卡住，你怎么看？');
  const back = pkg(fx.freeze(b.batchId).p1.outcome);
  assert.equal(back.text, `${ATTACH_HEAD}\n主持人 → 参与者乙：你觉得 @参与者甲 的方案最大的漏洞在哪？\n参与者乙：改名那步会被占用卡住。\n\n【主持人】Codex 说改名那步会被占用卡住，你怎么看？`);
  assert.deepEqual(back.groups.map(g => g.key), ['attach', 'host']);
  fx.accept('p1'); fx.reply('p1', '成立，加重试。');
  assert.equal(threadPending(fx.state, 'p1').entries.length, 0, '附带只一次');
  const plain = fx.ask(['p1'], '继续。');
  assert.equal(pkg(fx.freeze(plain.batchId).p1.outcome).text, '继续。');
  fx.accept('p1'); fx.reply('p1', '好');

  // An independent opinion the host keeps away from the main line: withheld, never sent, not counted.
  const c2 = consult(fx, '只看问题本身，漏洞在哪？', '两边对「传完了」的判断不一致。', 'blind');
  assert.equal(c2.out.text, '只看问题本身，漏洞在哪？', '只问这一句：包就是原话');
  const pending = threadPending(fx.state, 'p1');
  assert.deepEqual(pending.attach.map(e => e.seq), [c2.hostSeq, c2.reply]);
  fx.push({ event: 'entries_withheld', participant_id: 'p1', seqs: [c2.hostSeq, c2.reply], request_id: 'fx-withhold' });
  const after = threadPending(fx.state, 'p1');
  assert.equal(after.entries.length, 0, '扣下后不再出现在附带条');
  assert.equal(after.rounds, 0, '也不算落后轮数');
  assert.equal(after.chars, 0);
  const d = fx.ask(['p1'], '开始写伪代码。');
  const dp = pkg(fx.freeze(d.batchId).p1.outcome);
  assert.equal(dp.text, '开始写伪代码。', '扣下的不附带');
  fx.accept('p1'); fx.reply('p1', '好');
  const e = fx.ask(['p1'], '再写一段。');
  assert.ok(!pkg(fx.freeze(e.batchId).p1.outcome).text.includes('判断不一致'), '以后也不再发');
  const reloaded = foldEvents(JSON.parse(JSON.stringify(fx.events)));
  assert.deepEqual([...holdings(reloaded, 'p1').withheld].sort(), [c2.hostSeq, c2.reply].sort(), '重新加载后扣下的仍然扣下');
  assert.deepEqual(validateEvents(fx.events), []);
});

test('T346 withhold through the engine: checks, and a queued package that carried the entries is regenerated without them', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '走 SFTP 回传还是走中继推送？');
    act(svc, room, 'set_target', { target: 'p1' });
    act(svc, room, 'say', { text: '那断线了怎么重传？' });
    await drive(svc, room, () => idle(room));
    act(svc, room, 'say', { text: '漏洞在哪？', to: ['p2'], consult: true, fill: 'blind' });
    await drive(svc, room, () => idle(room));
    const consultSeq = room.state.hostMessages.at(-1)!.seq;
    const replySeq = room.state.replies.at(-1)!.seq;

    assert.throws(() => act(svc, room, 'withhold', { participant_id: 'p1', seqs: [] }), /要选扣下哪些条目/);
    assert.throws(() => act(svc, room, 'withhold', { participant_id: 'p1', seqs: [room.state.hostMessages[0].seq] }), /自己看过的/);
    assert.throws(() => act(svc, room, 'withhold', { participant_id: 'recorder', seqs: [replySeq] }), /只能对讨论参与者/);

    // The next package to 甲 is queued (not sent yet) and carries the consult; withholding regenerates it.
    act(svc, room, 'say', { text: '你怎么看？' });
    const queued = Object.values(room.state.dispatches).filter(x => x.participantId === 'p1' && x.kind === 'say').at(-1)!;
    assert.equal(queued.phase, 'queued');
    assert.ok(queued.text.includes('漏洞在哪？'), '排队的包附带了请教');
    act(svc, room, 'withhold', { participant_id: 'p1', seqs: [consultSeq, replySeq] });
    assert.deepEqual(eventsOf(room, 'entries_withheld').at(-1)!.seqs, [consultSeq, replySeq]);
    assert.equal(room.state.dispatches[queued.seq].phase, 'superseded');
    const regenerated = Object.values(room.state.dispatches).filter(x => x.participantId === 'p1' && x.kind === 'say').at(-1)!;
    assert.equal(regenerated.text, '你怎么看？', '重新生成的包不附带');
    await drive(svc, room, () => idle(room));
    assert.throws(() => act(svc, room, 'withhold', { participant_id: 'p1', seqs: [room.state.replies.at(-1)!.seq] }), /自己看过的/);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
