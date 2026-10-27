// T401 (R401): the task writer's package follows the 0.9 discussion rules — the opening once per
// session, only what it has not seen, nothing withheld — plus the requirements once per session, and
// every time the constraints in force restated at the end, right before the dispatch message.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { loadCatalog } from '../server/config.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { ROOT } from './helpers/task.ts';

const WRITER_RULE = '任务说明写在回复里';
const ONE_LINER = '按之前的写说明要求写一份任务说明';
const CONS = '约束：只改 relay-test.txt，CONS-1';
const EXEC = { provider: 'codex', mode: 'auto' };

const writerPackages = (room: Parameters<typeof eventsOf>[0]) => eventsOf(room, 'dispatch_queued').filter(e => e.relay_step === 'sheet' && e.participant_id === 'p1');

test('T401 writer package: unseen discussion only, nothing withheld, requirements once per session, constraints restated every time', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  let compactNext = false;
  const base = taskResponder();
  daemon.responder = (agent, text, messageId) => {
    const turn = base(agent, text, messageId);
    if (compactNext && agent.title.includes('Claude') && !/派活 \d+ ·/.test(text)) { compactNext = false; return { ...turn, compaction: { trigger: 'auto', preTokens: 180000 } }; }
    return turn;
  };
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '题目：回传走哪条路？');
    // A constraint everyone already holds.
    act(svc, room, 'say', { to: 'all', text: CONS });
    const consSeq = room.state.hostMessages.at(-1)!.seq;
    act(svc, room, 'pin', { seq: consSeq });
    await drive(svc, room, () => idle(room));
    // Only Codex hears these two: the writer (Claude, p1) has not seen them.
    act(svc, room, 'say', { to: ['p2'], text: '只问 Codex：UNSEEN-A' });
    await drive(svc, room, () => idle(room));
    // Two more that the host keeps away from the writer for good.
    act(svc, room, 'say', { to: ['p2'], text: '扣下的问题 WITHHELD-Q' });
    await drive(svc, room, () => idle(room));
    const withheld = [room.state.hostMessages.at(-1)!.seq, room.state.replies.at(-1)!.seq];
    act(svc, room, 'withhold', { participant_id: 'p1', seqs: withheld });

    act(svc, room, 'task_start', { text: '把 relay-test.txt 改成 b DISPATCH-1', writer: 'p1', executor: EXEC });
    await closedRelay(svc, room);
    const [w1] = writerPackages(room);
    assert.ok(w1.text.includes('UNSEEN-A'), '它没看过的讨论补上');
    assert.ok(!w1.text.includes('WITHHELD-Q'), '扣下的问题不给');
    assert.ok(!w1.text.includes('【讨论室守则】') && !w1.text.includes('房间里有'), '开场信息已给过，不再给');
    assert.ok(w1.text.includes(WRITER_RULE), '第一次写说明带写说明要求');
    assert.equal(w1.context?.role_rules, 'writer', '记下给过写说明要求');
    const cons1 = w1.text.indexOf('【请遵守的约束】');
    assert.ok(cons1 > 0 && w1.text.indexOf(CONS, cons1) > cons1, '约束在包末尾重提');
    assert.ok(cons1 < w1.text.indexOf('【派活】'), '约束在派活消息之前');
    assert.ok(w1.text.indexOf('【派活】') < w1.text.indexOf('【当前任务】'), '当前任务在最后');
    assert.equal(w1.text.split(CONS).length - 1, 1, '约束原文只出现一次（补齐部分只说已钉成约束）');
    assert.ok(w1.context?.quote.some(q => q.seq === room.state.relays[0].hostSeq), '派活消息算给过');

    act(svc, room, 'task_start', { text: '再改一次 DISPATCH-2', writer: 'p1', executor: EXEC });
    await closedRelay(svc, room);
    const w2 = writerPackages(room)[1];
    assert.ok(!w2.text.includes(WRITER_RULE), '同一会话第二次写说明不带要求正文');
    assert.ok(w2.text.includes(ONE_LINER), '只写一句按之前的要求');
    assert.ok(!w2.context?.role_rules, '这一包没带要求正文');
    assert.ok(!w2.text.includes('UNSEEN-A'), '看过的不再给');
    assert.ok(w2.text.includes('【请遵守的约束】') && w2.text.includes(CONS), '每次都重提约束');
    assert.ok(!w2.text.includes('DISPATCH-1'), '上一次派活的消息不在补齐里重复');

    // The writer's CLI compacts its history: the next writer package opens the session again (room
    // line and constraints; the rules are in its system prompt) and carries the requirements again.
    compactNext = true;
    act(svc, room, 'say', { to: ['p1'], text: '压缩一下' });
    await drive(svc, room, () => idle(room) && room.state.participants[0].compactions.length === 1);
    act(svc, room, 'task_start', { text: '第三次 DISPATCH-3', writer: 'p1', executor: EXEC });
    await closedRelay(svc, room);
    const w3 = writerPackages(room)[2];
    assert.ok(w3.text.includes('房间里有 2 位参与者'), '压缩后重给开场信息');
    assert.ok(!w3.text.includes('【讨论室守则】'), '守则在系统提示词里，不进包');
    assert.equal(w3.context?.intro?.rules, false);
    assert.ok(w3.text.includes(WRITER_RULE), '压缩后重给写说明要求');
    assert.equal(w3.text.split(CONS).length - 1, 1, '开场信息与末尾重提不重复同一条约束');
    act(svc, room, 'task_start', { text: '第四次 DISPATCH-4', writer: 'p1', executor: EXEC });
    await closedRelay(svc, room);
    const w4 = writerPackages(room)[3];
    assert.ok(!w4.text.includes('房间里有 2 位参与者') && !w4.text.includes(WRITER_RULE), '之后不再给');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T401 the writer requirements file reads correctly wherever it lands', () => {
  const roles = loadCatalog(ROOT).roles;
  assert.ok(roles['task-writer'].includes(WRITER_RULE));
});
