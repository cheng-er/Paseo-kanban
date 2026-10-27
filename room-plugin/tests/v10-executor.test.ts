// T402 (R402): a new executor session gets the requirements as its system prompt (a provider that
// takes one) and a complete first package; a reused session gets only what is new — the dispatch,
// new quotes, the task description, constraint changes said once — never the requirements again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';

const RULE = '这个项目当前唯一的写者';
const AGAIN = '按执行要求实施这次派活';
const CONS_X = '约束：只改 relay-test.txt，CONS-X';
const CONS_Y = '约束：提交前跑一遍测试，CONS-Y';

type RoomArg = Parameters<typeof eventsOf>[0];
const execPackages = (room: RoomArg) => eventsOf(room, 'dispatch_queued').filter(e => e.relay_step === 'execute');
const count = (text: string, needle: string) => text.split(needle).length - 1;

async function pinAll(svc: ReturnType<typeof service>, room: RoomArg, text: string) {
  act(svc, room as never, 'say', { to: 'all', text });
  const seq = (room as { state: { hostMessages: { seq: number }[] } }).state.hostMessages.at(-1)!.seq;
  act(svc, room as never, 'pin', { seq });
  await drive(svc, room as never, () => idle(room as never));
}

test('T402 new executor session: requirements in the system prompt, a complete first package; reuse: only what is new', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    await pinAll(svc, room, CONS_X);

    act(svc, room, 'task_start', { text: '第一次 DISPATCH-1', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    const [e1] = execPackages(room);
    const x1 = room.state.executors.find(p => p.participant_id === 'x1')!;
    assert.ok(daemon.agents.get(x1.agentId!)!.systemPrompt?.includes(RULE), '执行要求进了系统提示词');
    assert.ok(x1.systemPromptVersion, 'participant_created 记下系统提示词版本');
    assert.ok(!e1.text.includes(RULE), '第一包不再带执行要求正文');
    assert.ok(!e1.context?.role_rules);
    for (const part of ['【派活】第一次 DISPATCH-1', CONS_X, `【项目目录】${env.project}`, AGAIN]) assert.ok(e1.text.includes(part), `第一包有：${part}`);

    // Reused session, nothing changed: no requirements, no constraint, no project directory.
    act(svc, room, 'task_start', { text: '第二次 DISPATCH-2', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    const e2 = execPackages(room)[1];
    assert.equal(e2.agent_id, x1.agentId, '沿用同一个会话');
    assert.ok(e2.text.includes('【派活】第二次 DISPATCH-2'));
    for (const part of [RULE, CONS_X, '【项目目录】', 'DISPATCH-1']) assert.ok(!e2.text.includes(part), `沿用时不再给：${part}`);
    assert.deepEqual(e2.context?.pins, [], '没有新给的约束');

    // A new constraint is said once, in the next package only.
    await pinAll(svc, room, CONS_Y);
    act(svc, room, 'task_start', { text: '第三次 DISPATCH-3', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    const e3 = execPackages(room)[2];
    assert.equal(count(e3.text, CONS_Y), 1, '新约束在这一包出现一次');
    assert.ok(e3.text.includes('【约束变更】新增约束'), '按约束变更的说法');
    assert.ok(!e3.text.includes(CONS_X), '没变的约束不再给');
    act(svc, room, 'task_start', { text: '第四次 DISPATCH-4', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    const e4 = execPackages(room)[3];
    assert.ok(!e4.text.includes(CONS_Y) && !e4.text.includes('【约束变更】'), '之后不再给');

    // A revoked constraint is said once too.
    const pinX = room.state.pins.find(p => p.status === 'active' && room.state.hostMessages.find(m => m.seq === p.sourceSeq)?.text === CONS_X)!;
    act(svc, room, 'unpin', { pin_id: pinX.id });
    act(svc, room, 'task_start', { text: '第五次 DISPATCH-5', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    const e5 = execPackages(room)[4];
    assert.match(e5.text, /【约束变更】约束「约束：只改 relay-test\.txt，CONS-X」已撤销/);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T402 a provider without system prompts gets the requirements in its first package only', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '第一次', executor: { provider: 'kimi', mode: 'default' }, verifier: 'p1' });
    await closedRelay(svc, room);
    act(svc, room, 'task_start', { text: '第二次', executor: { provider: 'kimi', mode: 'default' }, verifier: 'p1' });
    await closedRelay(svc, room);
    const [k1, k2] = execPackages(room);
    const x1 = room.state.executors.find(p => p.participant_id === 'x1')!;
    assert.equal(daemon.agents.get(x1.agentId!)!.systemPrompt, null, 'Kimi 不传系统提示词');
    assert.ok(k1.text.includes(RULE) && k1.context?.role_rules === 'executor', '第一包带执行要求并记下');
    assert.ok(!k2.text.includes(RULE) && !k2.context?.role_rules && k2.text.includes(AGAIN), '沿用时只一句');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T402 a reused session replaced before its package went out gets a complete package instead', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    await pinAll(svc, room, CONS_X);
    // Claude with the skip-user-instructions switch: a closed session is replaced, never reopened.
    act(svc, room, 'task_start', { text: '第一次', executor: { provider: 'claude', mode: 'acceptEdits' } });
    await closedRelay(svc, room);
    const x1 = room.state.executors.find(p => p.participant_id === 'x1')!;
    const first = x1.agentId!;
    // The reused package is queued for the live session; the daemon restarts before it goes out.
    act(svc, room, 'task_start', { text: '第二次 AFTER-RESTART', executor: { provider: 'claude', mode: 'acceptEdits' } });
    assert.equal(execPackages(room).at(-1)!.agent_id, first, '增量包按沿用的会话生成');
    daemon.restart();
    await closedRelay(svc, room);
    const packs = execPackages(room);
    const superseded = eventsOf(room, 'dispatch_superseded').map(e => e.messageId);
    const incremental = packs.find(e => e.text.includes('AFTER-RESTART') && e.agent_id === first);
    assert.ok(incremental && superseded.includes(incremental.messageId), '按旧会话生成的增量包被取代');
    const full = packs.find(e => e.text.includes('AFTER-RESTART') && !superseded.includes(e.messageId))!;
    const now = room.state.executors.find(p => p.participant_id === 'x1')!.agentId!;
    assert.notEqual(now, first, '换了新会话');
    assert.ok(full.text.includes(CONS_X) && full.text.includes('【项目目录】'), '新会话收到完整的第一包');
    assert.ok(daemon.agents.get(now)!.sends.includes(full.messageId));
    assert.ok(!daemon.agents.get(now)!.sends.includes(incremental!.messageId), '增量包没有发给新会话');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
