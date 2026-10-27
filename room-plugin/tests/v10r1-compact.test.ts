// T421 (r1 W2): a reused executor session whose CLI compacted its history is given everything again —
// constraints verbatim, the project directory, the project instruction files, and the requirements
// when they are not its system prompt. Both forms are recorded: Claude's compaction item inside a
// room turn, Codex's compaction in a turn of its own (before the next dispatch, or after an
// incremental package for it was already queued). Without a compaction the reuse stays incremental.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, idle, open, service, sleep, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { buildTalkView } from '../shared/core/view.ts';
import type { Room } from '../server/store.ts';
import type { RoomService } from '../server/engine.ts';

const CONS = '约束：只改 relay-test.txt 这一个文件 CONS-W2';
const RULE = '唯一需求来源';
type RoomArg = Parameters<typeof eventsOf>[0];
const execPackages = (room: RoomArg) => eventsOf(room, 'dispatch_queued').filter(e => e.relay_step === 'execute');
const lastExec = (room: RoomArg) => execPackages(room).at(-1)!;
const accepted = (room: RoomArg) => execPackages(room).filter(e => eventsOf(room, 'dispatch_accepted').some(a => a.messageId === e.messageId));

async function pin(svc: RoomService, room: Room) {
  act(svc, room, 'say', { to: 'all', text: CONS });
  act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
  await drive(svc, room, () => idle(room));
}
const full = (text: string, project: string) => text.includes(CONS) && text.includes(`【项目目录】${project}`) && /【项目说明】[\s\S]*CLAUDE\.md/.test(text);

test('T421 Claude: a compaction inside the executor\'s room turn — the reused session gets constraints, directory and docs again', async () => {
  const env = tempHome();
  fs.writeFileSync(path.join(env.project, 'CLAUDE.md'), '# 规矩\n');
  const daemon = new FakeDaemon();
  const base = taskResponder();
  daemon.responder = (agent, text, messageId) => {
    const turn = base(agent, text, messageId);
    return agent.title.includes('派活 1 · 执行') ? { ...turn, compaction: { trigger: 'auto' as const, preTokens: 180000 } } : turn;
  };
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    await pin(svc, room);
    act(svc, room, 'task_start', { text: '第一次 W2-A', executor: { provider: 'claude', mode: 'acceptEdits' } });
    await closedRelay(svc, room);
    const x1 = room.state.executors.find(p => p.participant_id === 'x1')!;
    assert.equal(x1.compactions.length, 1, '执行方会话的压缩记下来了');
    assert.equal(eventsOf(room, 'context_compacted').at(-1)?.source, 'timeline');
    act(svc, room, 'task_start', { text: '第二次 W2-B', executor: { provider: 'claude', mode: 'acceptEdits' } });
    await closedRelay(svc, room);
    const second = lastExec(room);
    assert.equal(second.participant_id, 'x1', '沿用了同一个执行方会话');
    assert.ok(full(second.text, env.project), '压缩过：约束原文、项目目录、项目说明都重新给');
    assert.ok(!second.text.includes(RULE), 'Claude 的执行要求在系统提示词里，照旧不进包');
    const view = buildTalkView(room.state, svc.catalog.capabilities, () => 'idle', room.state.lastTs, 4000);
    assert.ok(view.timeline.some(i => i.type === 'event' && i.text.includes('（派活执行）的会话自己压缩过上下文')), '对话里有一行说明');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T421 Codex: a compaction in a turn of its own — before the next dispatch, and after an incremental package was queued', async () => {
  const env = tempHome();
  fs.writeFileSync(path.join(env.project, 'CLAUDE.md'), '# 规矩\n');
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  daemon.onTurnStart = (agentId, turnId) => svc.onTurnStarted(agentId, turnId);
  daemon.onTurnEnd = (agentId, turnId) => { void svc.onTurnEnded(agentId, turnId); };
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    await pin(svc, room);
    act(svc, room, 'task_start', { text: '第一次 W2-C', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    const x1 = () => room.state.executors.find(p => p.participant_id === 'x1')!;

    // Between dispatches: the compaction is noted when its own turn ends; the next package is whole.
    daemon.autonomousCompaction(x1().agentId!, 30000);
    await drive(svc, room, () => x1().compactions.length === 1);
    act(svc, room, 'task_start', { text: '第二次 W2-D', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    assert.equal(lastExec(room).participant_id, 'x1');
    assert.ok(full(lastExec(room).text, env.project), '两次派活之间压缩过：整包重给');

    // After an incremental package was built for it: the package is rebuilt before it goes out.
    act(svc, room, 'task_start', { text: '第三次 W2-E', executor: { provider: 'codex', mode: 'auto' } });
    const queued = lastExec(room);
    assert.ok(!queued.text.includes('【项目目录】'), '排队时是只给新内容的包');
    daemon.autonomousCompaction(x1().agentId!, 30000);
    await sleep(50);
    assert.equal(x1().compactions.length, 2);
    await closedRelay(svc, room);
    assert.ok(eventsOf(room, 'dispatch_superseded').some(e => e.messageId === queued.messageId && /压缩过上下文/.test(e.reason)), '排队的包作废');
    const went = accepted(room).at(-1)!;
    assert.notEqual(went.messageId, queued.messageId);
    assert.ok(full(went.text, env.project), '发出去的是整包');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T421 an executor without system prompts gets its requirements again after a compaction', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const base = taskResponder();
  daemon.responder = (agent, text, messageId) => {
    const turn = base(agent, text, messageId);
    return agent.title.includes('派活 1 · 执行') ? { ...turn, compaction: { trigger: 'auto' as const } } : turn;
  };
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '第一次', executor: { provider: 'kimi', mode: 'default' }, verifier: 'p1' });
    await closedRelay(svc, room);
    act(svc, room, 'task_start', { text: '第二次', executor: { provider: 'kimi', mode: 'default' }, verifier: 'p1' });
    await closedRelay(svc, room);
    const [k1, k2] = execPackages(room);
    assert.equal(k2.participant_id, k1.participant_id);
    assert.ok(k1.text.includes(RULE) && k2.text.includes(RULE) && k2.context?.role_rules === 'executor', '压缩后执行要求重给一次');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T421 without a compaction the reused executor still gets only what is new', async () => {
  const env = tempHome();
  fs.writeFileSync(path.join(env.project, 'CLAUDE.md'), '# 规矩\n');
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    await pin(svc, room);
    act(svc, room, 'task_start', { text: '第一次', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    act(svc, room, 'task_start', { text: '第二次 W2-F', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    const [e1, e2] = execPackages(room);
    assert.ok(full(e1.text, env.project), '第一包齐全');
    assert.equal(e2.participant_id, e1.participant_id);
    assert.ok(!e2.text.includes(CONS) && !e2.text.includes('【项目目录】') && !e2.text.includes('【项目说明】'), '没压缩：只给新的');
    assert.equal(room.state.executors.find(p => p.participant_id === 'x1')!.compactions.length, 0);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
