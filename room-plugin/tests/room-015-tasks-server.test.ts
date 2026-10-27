import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { ControllerRpc } from '../server/controller-rpc.ts';
import { findTask, taskLine } from '../shared/core/tasks.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { lineRpc, controllerActRpc, controllerCreateRpc } from '../shared/contracts.ts';
import { CONTRACT_VERSION, PLUGIN_VERSION } from '../shared/version.ts';

async function fixture(tasks = true) {
  const f = await controllerFixture({ tasks });
  try {
    const room = await f.service.create(f.spec), rpc = new ControllerRpc(f.service);
    let id = 0, dispatchId = 0;
    const command = (command: string, options: Record<string, string | boolean> = {}, line: string | null = null, requestId = `task-test-${++id}`) =>
      f.service.command({ requestId, roomId: room.id, command, line, options, callerId: null });
    const task = (action: string, options: Record<string, string | boolean> = {}, requestId?: string) => command('task', { 'task-action': action, ...options }, null, requestId);
    const host = (payload: Record<string, unknown>, requestId = `host-test-${++id}`) =>
      rpc.act({ requestId, roomId: room.id, action: 'task', baseSeq: room.state.lastSeq, payload });
    const state = () => room.state.controller!;
    const get = (taskId = 'T1') => { const t = findTask(state().tasks, taskId); assert.ok(t, taskId); return t; };
    const propose = async (title = '服务端', names = ['设计', '实施', '验证']) => {
      const result = await task('new', { title, steps: JSON.stringify(names) }); assert.equal(result.ok, true, result.error); return state().tasks!.at(-1)!;
    };
    const active = async (title?: string, names?: string[]) => {
      const t = await propose(title, names); const result = await host({ op: 'confirm', task: t.id, revision: t.revision }); assert.equal(result.ok, true, result.error ?? undefined); return t;
    };
    const dispatch = (stage?: string, tier = '照做') => {
      const workdir = path.join(f.home, `task-copy-${++dispatchId}`); fs.mkdirSync(workdir);
      return command('dispatch', { title: '实现', tier, brief: f.brief, workdir, ...(stage ? { task: stage } : {}) });
    };
    const taskEvents = () => room.events.filter(e => e.event.startsWith('task_'));
    return { ...f, room, rpc, command, task, host, state, get, propose, active, dispatch, taskEvents };
  } catch (error) { f.cleanup(); throw error; }
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
function rejected(result: { ok: boolean; error?: string | null }, problem?: RegExp) {
  assert.equal(result.ok, false); assert.match(result.error ?? '', /正确写法：/); assert.match(result.error ?? '', /当前：/);
  if (problem) assert.match(result.error ?? '', problem);
}
async function replay(f: Fixture, action: string, options: Record<string, string | boolean>, requestId: string) {
  const first = await f.task(action, options, requestId); assert.equal(first.ok, true, first.error);
  const count = f.taskEvents().length;
  const second = await f.task(action, options, requestId); assert.equal(second.ok, true, second.error);
  assert.equal(f.taskEvents().length, count, 'replay cannot write another task event');
  if (action === 'ls') assert.deepEqual(second.tasks, f.state().tasks!.map(taskLine));
  else assert.equal(second.task, taskLine(f.get(options.task?.toString().split('.')[0] ?? 'T1')));
  return first;
}

test('T1515 default create enables tasks immediately after timezone; false preserves legacy rooms', async () => {
  for (const enabled of [true, false]) {
    const f = await fixture(enabled);
    try {
      assert.equal(f.state().tasksRequired === true, enabled);
      const events = f.room.events.map(e => e.event);
      assert.equal(events.filter(e => e === 'tasks_enabled').length, enabled ? 1 : 0);
      if (enabled) { assert.equal('tasks' in f.spec, false); assert.equal(events.indexOf('tasks_enabled'), events.indexOf('room_timezone_set') + 1); }
      assert.deepEqual(validateEvents(f.room.events), []);
    } finally { f.cleanup(); }
  }
});

test('T1516 new proposes numbered stages, asks confirmation, deduplicates open titles and replays', async () => {
  const f = await fixture();
  try {
    const options = { title: '服务端', steps: '["设计","实施"]', note: '先设计' };
    const result = await replay(f, 'new', options, 'new-replay');
    assert.equal(result.status, 'proposed'); assert.match(result.note!, /请确认/);
    assert.equal(f.get().note, '先设计'); assert.deepEqual(f.get().stages.map(s => s.id), ['T1.1', 'T1.2']);
    const count = f.taskEvents().length;
    assert.equal((await f.task('new', options)).status, 'exists'); assert.equal(f.taskEvents().length, count);
    await f.host({ op: 'confirm', task: 'T1', revision: 1 });
    assert.equal((await f.task('new', options)).status, 'exists');
    await f.task('done', { task: 'T1', 'skip-rest': true });
    assert.equal((await f.task('new', options)).status, 'proposed'); assert.equal(f.get('T2').n, 2);
  } finally { f.cleanup(); }
});

test('T1517 steps revises only proposals and replays once', async () => {
  const f = await fixture();
  try {
    await f.propose(); await replay(f, 'steps', { task: 'T1', steps: '["复核","交付"]', note: '改步骤' }, 'steps-replay');
    assert.equal(f.get().revision, 2); assert.equal(f.get().note, '改步骤');
    assert.deepEqual(f.get().stages.map(s => [s.id, s.name]), [['T1.1', '复核'], ['T1.2', '交付']]);
    assert.equal(f.taskEvents().filter(e => e.event === 'task_revised').length, 1);
    await f.host({ op: 'confirm', task: 'T1', revision: 2 });
    rejected(await f.task('steps', { task: 'T1', steps: '["不能改"]' }));
    assert.equal(f.get().revision, 2); assert.equal(f.get().status, 'active');
  } finally { f.cleanup(); }
});

test('T1518 goto no-op, forward, backward reason and replay', async () => {
  const f = await fixture();
  try {
    await f.active(); const count = f.taskEvents().length;
    await replay(f, 'goto', { task: 'T1.1' }, 'goto-noop'); assert.equal(f.taskEvents().length, count);
    await replay(f, 'goto', { task: 'T1.3' }, 'goto-forward'); assert.equal(f.get().current, 'T1.3');
    rejected(await f.task('goto', { task: 'T1.2' }), /原因/);
    await replay(f, 'goto', { task: 'T1.2', reason: '重新实施' }, 'goto-back');
    assert.equal(f.get().current, 'T1.2');
    const events = f.taskEvents().filter(e => e.event === 'task_stage_entered');
    assert.ok(events.every(e => e.actor === 'controller')); assert.equal(events.at(-1)!.reason, '重新实施');
  } finally { f.cleanup(); }
});

test('T1519 add numbers monotonically, supports insertion, rejects duplicates and proposals', async () => {
  const f = await fixture();
  try {
    await f.propose(); rejected(await f.task('add', { task: 'T1', title: '补测' })); assert.equal(f.get().stages.length, 3);
    await f.host({ op: 'confirm', task: 'T1', revision: 1 });
    await replay(f, 'add', { task: 'T1', title: '补测', after: 'T1.2' }, 'add-replay');
    assert.deepEqual(f.get().stages.map(s => s.id), ['T1.1', 'T1.2', 'T1.4', 'T1.3']);
    assert.equal(f.get().stages[2].added, true);
    rejected(await f.task('add', { task: 'T1', title: '补测' })); assert.equal(f.get().stages.length, 4);
    await f.task('add', { task: 'T1', title: '上线' }); assert.equal(f.get().stages.at(-1)!.id, 'T1.5');
  } finally { f.cleanup(); }
});

test('T1520 done requires last stage or skip-rest and remains idempotent', async () => {
  const f = await fixture();
  try {
    await f.active(); rejected(await f.task('done', { task: 'T1' }), /skip-rest/);
    await replay(f, 'done', { task: 'T1', 'skip-rest': true }, 'done-replay'); assert.equal(f.get().status, 'done');
    const count = f.taskEvents().length; assert.equal((await f.task('done', { task: 'T1' })).ok, true); assert.equal(f.taskEvents().length, count);
    await f.active('单阶段', ['验收']); await replay(f, 'done', { task: 'T2' }, 'done-last'); assert.equal(f.get('T2').status, 'done');
  } finally { f.cleanup(); }
});

test('T1521 drop requires reason, records it and remains idempotent', async () => {
  const f = await fixture();
  try {
    await f.active(); rejected(await f.task('drop', { task: 'T1' }), /原因/);
    await replay(f, 'drop', { task: 'T1', reason: '需求取消' }, 'drop-replay');
    assert.equal(f.get().status, 'dropped'); assert.equal(f.get().reason, '需求取消');
    const count = f.taskEvents().length; assert.equal((await f.task('drop', { task: 'T1', reason: '需求取消' })).ok, true); assert.equal(f.taskEvents().length, count);
  } finally { f.cleanup(); }
});

test('T1522 ls/show return taskLine, are read-only and replay returns current state', async () => {
  const f = await fixture();
  try {
    assert.deepEqual((await f.task('ls')).tasks, []); await f.active(); await f.propose('下一项');
    const count = f.taskEvents().length, ledgerCount = f.room.events.length;
    await replay(f, 'ls', {}, 'ls-replay'); await replay(f, 'show', { task: 'T1' }, 'show-replay'); assert.equal(f.taskEvents().length, count);
    assert.equal(f.room.events.length, ledgerCount, 'ls/show do not write command or task events');
    await f.task('goto', { task: 'T1.2' });
    assert.equal((await f.task('show', { task: 'T1' }, 'show-replay')).task, taskLine(f.get()));
    assert.deepEqual((await f.task('ls', {}, 'ls-replay')).tasks, f.state().tasks!.map(taskLine));
  } finally { f.cleanup(); }
});

const invalidCommands: [string, Record<string, string | boolean>][] = [
  ['new', { title: '', steps: '["A"]' }], ['new', { title: '坏步骤', steps: 'not-json' }],
  ['new', { title: '无步骤', steps: '[]' }], ['new', { title: '重复步骤', steps: '["A","A"]' }],
  ['steps', { task: 'T99', steps: '["A"]' }], ['goto', { task: 'T99.1' }],
  ['add', { task: 'T99', title: '阶段' }], ['done', { task: 'T99' }], ['drop', { task: 'T99', reason: '取消' }], ['show', { task: 'T99' }],
];
for (const [action, options] of invalidCommands) test(`T1523 ${action} rejects invalid input ${JSON.stringify(options)} with corrective syntax and state`, async () => {
  const f = await fixture(); try { rejected(await f.task(action, options)); assert.equal(f.taskEvents().length, 0); } finally { f.cleanup(); }
});

const hostCases = [
  { op: 'confirm', event: 'task_confirmed', proposed: true, payload: { revision: 1 }, text: '主持人已确认 T1「服务端」（第 1 版，3 个阶段），从 T1.1 设计 开始。' },
  { op: 'decline', event: 'task_declined', proposed: true, payload: {}, text: '主持人选择不建 T1「服务端」：这件事按普通对话处理，不要再登记成任务。' },
  { op: 'goto', event: 'task_stage_entered', payload: { stage: 'T1.3', reason: '先验证' }, text: '主持人把 T1「服务端」跳到 T1.3 验证（先验证）。' },
  { op: 'goto', event: 'task_stage_entered', payload: { stage: 'T1.2' }, text: '主持人把 T1「服务端」跳到 T1.2 实施。' },
  { op: 'done', event: 'task_done', payload: {}, text: '主持人把 T1「服务端」标为完成。后面的阶段不再做。' },
  { op: 'rename', event: 'task_renamed', payload: { title: '新标题' }, text: '主持人把 T1 改名为「新标题」。' },
  { op: 'drop', event: 'task_dropped', payload: { reason: '需求取消' }, text: '主持人放弃了 T1「服务端」：需求取消。' },
];
for (const c of hostCases) test(`T1524 host ${c.op} writes host identity, exact notice and deduplicates: ${c.text}`, async () => {
  const f = await fixture();
  try {
    if (c.proposed) await f.propose(); else await f.active();
    const before = f.taskEvents().length, notices = f.state().notices.length;
    const requestId = `host-${c.op}`, payload = { op: c.op, task: 'T1', ...c.payload };
    const input = { requestId, roomId: f.room.id, action: 'task', baseSeq: f.room.state.lastSeq, payload };
    const result = await f.rpc.act(input); assert.equal(result.ok, true, result.error ?? undefined);
    assert.equal(result.result?.task, taskLine(f.get()));
    const events = f.taskEvents().slice(before); assert.equal(events.length, 1); assert.equal(events[0].event, c.event);
    assert.ok('actor' in events[0]); assert.ok('request_id' in events[0]);
    assert.equal(events[0].actor, 'host'); assert.equal(events[0].request_id, requestId);
    assert.equal(f.state().notices.length, notices + 1); assert.equal(f.state().notices.at(-1)!.kind, 'system'); assert.equal(f.state().notices.at(-1)!.text, c.text);
    assert.equal((await f.rpc.act(input)).ok, true); assert.equal(f.taskEvents().length, before + 1); assert.equal(f.state().notices.length, notices + 1);
    assert.deepEqual(validateEvents(f.room.events), []);
  } finally { f.cleanup(); }
});

test('T1525 host rejects obsolete confirmation without event or notification', async () => {
  const f = await fixture();
  try {
    await f.propose(); await f.task('steps', { task: 'T1', steps: '["新阶段"]' });
    const before = f.taskEvents().length, notices = f.state().notices.length;
    const result = await f.host({ op: 'confirm', task: 'T1', revision: 1 });
    assert.equal(result.ok, false); assert.match(result.error!, /总控已经改成第 2 版/);
    assert.equal(f.taskEvents().length, before); assert.equal(f.state().notices.length, notices); assert.equal(f.get().status, 'proposed');
  } finally { f.cleanup(); }
});

test('T1526 host backward goto supplies default reason and final-stage done omits skipped-rest notice', async () => {
  const f = await fixture();
  try {
    await f.active(); await f.task('goto', { task: 'T1.3' });
    assert.equal((await f.host({ op: 'goto', task: 'T1', stage: 'T1.1' })).ok, true);
    assert.equal(f.state().notices.at(-1)!.text, '主持人把 T1「服务端」跳到 T1.1 设计（主持人调回）。');
    const entered = f.room.events.findLast(e => e.event === 'task_stage_entered')!;
    assert.equal(entered.reason, '主持人调回');
    await f.task('goto', { task: 'T1.3' }); await f.host({ op: 'done', task: 'T1' });
    assert.equal(f.state().notices.at(-1)!.text, '主持人把 T1「服务端」标为完成。');
  } finally { f.cleanup(); }
});

test('T1527 dispatch requires task and rejects proposed or ended tasks', async () => {
  const f = await fixture();
  try {
    const missing = await f.dispatch(); assert.equal(missing.ok, false); assert.match(missing.error!, /--task/); assert.match(missing.error!, /task ls/);
    await f.propose(); const proposed = await f.dispatch('T1.1'); assert.equal(proposed.ok, false); assert.match(proposed.error!, /确认/);
    await f.host({ op: 'confirm', task: 'T1', revision: 1 }); await f.task('done', { task: 'T1', 'skip-rest': true });
    const ended = await f.dispatch('T1.1'); assert.equal(ended.ok, false); assert.match(ended.error!, /结束/); assert.equal(f.state().lines.length, 0);
  } finally { f.cleanup(); }
});

test('T1528 dispatch canonicalizes current stage and stores it on line, round and events', async () => {
  const f = await fixture();
  try {
    await f.active(); const result = await f.dispatch('t1.1'); assert.equal(result.ok, true, result.error);
    const { line, round } = await f.sent(f.room); await until(() => round.sent);
    assert.equal(line.taskStage, 'T1.1'); assert.equal(round.taskStage, 'T1.1');
    for (const name of ['line_created', 'round_planned']) {
      const event = f.room.events.findLast(e => e.event === name)!;
      assert.ok('task_stage' in event); assert.equal(event.task_stage, 'T1.1');
    }
    assert.deepEqual(validateEvents(f.room.events), []);
  } finally { f.cleanup(); }
});

test('T1529 forward dispatch advances before line creation; earlier dispatch offers both recovery routes', async () => {
  const f = await fixture();
  try {
    await f.active(); const result = await f.dispatch('T1.3'); assert.equal(result.ok, true, result.error);
    const { round } = await f.sent(f.room); await until(() => round.sent);
    assert.equal(f.get().current, 'T1.3');
    const entered = f.room.events.findLast(e => e.event === 'task_stage_entered')!;
    assert.equal(entered.actor, 'dispatch'); assert.ok(entered.seq < f.room.events.findLast(e => e.event === 'line_created')!.seq);
    const old = await f.dispatch('T1.1'); assert.equal(old.ok, false); assert.match(old.error!, /--task T1\.3/); assert.match(old.error!, /task goto/); assert.equal(f.state().lines.length, 1);
  } finally { f.cleanup(); }
});

for (const command of ['rework', 'review', 'restart']) test(`T1530 ${command} inherits latest round stage, supports override, and inherits the override`, async () => {
  const f = await fixture();
  try {
    await f.active(); assert.equal((await f.dispatch('T1.1')).ok, true);
    const { line } = await f.sent(f.room);
    const idle = () => until(() => { const round = line.rounds.at(-1)!; return round.sent && !!round.agentId && f.fake.agents.get(round.agentId)?.status === 'idle'; });
    const prepare = () => { if (command === 'restart') f.room.append({ event: 'round_interrupted', line_id: line.id, round: line.rounds.at(-1)!.n, action: 'test interruption before restart', elapsed_ms: 0 }); };
    await idle();
    prepare();
    const inherited = await f.command(command, { brief: f.brief }, line.id); assert.equal(inherited.ok, true, inherited.error); await idle();
    assert.equal(line.rounds.at(-1)!.taskStage, 'T1.1');
    prepare();
    const override = await f.command(command, { brief: f.brief, task: 't1.2' }, line.id); assert.equal(override.ok, true, override.error); await idle();
    assert.equal(line.rounds.at(-1)!.taskStage, 'T1.2'); assert.equal(f.get().current, 'T1.2');
    prepare();
    const latest = await f.command(command, { brief: f.brief }, line.id); assert.equal(latest.ok, true, latest.error); await idle();
    assert.equal(line.rounds.at(-1)!.taskStage, 'T1.2'); assert.equal(line.rounds.length, 4);
    assert.deepEqual(validateEvents(f.room.events), []);
  } finally { f.cleanup(); }
});

test('T1531 pending approval stores canonical stage and revalidates it after task advances', async () => {
  const f = await fixture();
  try {
    await f.active(); const result = await f.dispatch('t1.1', '高风险'); assert.equal(result.ok, true, result.error);
    assert.equal(f.state().pending[0].input.taskStage, 'T1.1'); assert.equal(f.state().lines.length, 0);
    await f.task('goto', { task: 'T1.2' });
    const approval = await f.rpc.act({ requestId: 'approve-task-stale', roomId: f.room.id, action: 'approve', baseSeq: f.room.state.lastSeq, payload: { pendingId: result.pendingId, reason: '同意' } });
    assert.equal(approval.ok, false); assert.match(approval.error!, /--task T1\.2/); assert.equal(f.state().lines.length, 0);
  } finally { f.cleanup(); }
});

test('T1532 legacy rooms dispatch without task and reject explicit task', async () => {
  const f = await fixture(false);
  try {
    assert.equal((await f.dispatch()).ok, true); const { round } = await f.sent(f.room); await until(() => round.sent);
    const explicit = await f.dispatch('T1.1'); assert.equal(explicit.ok, false); assert.match(explicit.error!, /没有启用任务台/);
  } finally { f.cleanup(); }
});

for (const action of ['new', 'steps', 'goto', 'add', 'done', 'drop', 'ls', 'show']) test(`T1544 legacy room task ${action} rejects with plan guidance and three-part error`, async () => {
  const f = await fixture(false);
  try { rejected(await f.task(action), /plan/); assert.equal(f.taskEvents().length, 0); }
  finally { f.cleanup(); }
});

for (const action of ['set', 'enter']) test(`T1533 task rooms reject plan ${action}`, async () => {
  const f = await fixture();
  try {
    const options: Record<string, string> = action === 'set' ? { definition: JSON.stringify({ version: 1, stages: [{ id: 'P1', title: '设计', items: [] }] }) } : { phase: '1' };
    const result = await f.command('plan', { 'plan-action': action, ...options }); assert.equal(result.ok, false); assert.match(result.error!, /task/);
  }
  finally { f.cleanup(); }
});

test('T1534 contract version and RPC schemas preserve task command outputs and host action', () => {
  assert.equal(CONTRACT_VERSION, 12); assert.equal(PLUGIN_VERSION, '0.19.0');
  const output = { ok: true, line: null, agentId: null, status: 'proposed', task: 'T1 服务端', tasks: ['T1 服务端'], note: '请确认' };
  const parsed = lineRpc.output.parse(output);
  assert.equal(parsed.task, output.task); assert.deepEqual(parsed.tasks, output.tasks); assert.equal(parsed.note, output.note);
  const roomId = '11111111-2222-4333-8444-555555555555';
  assert.equal(lineRpc.input.parse({ requestId: 'contract-task', roomId, command: 'task', line: null, options: { 'task-action': 'ls' }, callerId: null }).command, 'task');
  assert.equal(controllerActRpc.input.parse({ requestId: 'contract-host', roomId, action: 'task', baseSeq: 0, payload: { op: 'confirm', task: 'T1', revision: 1 } }).action, 'task');
  // Public creation must not expose the service-only legacy opt-out.
  const create = controllerCreateRpc.input.parse({ requestId: 'contract-create', spec: { tasks: false, shortName: '任务台', projectDir: 'D:/project', workspaceId: 'workspace', recordDir: 'D:/records', controller: { source: 'new', provider: 'claude', model: 'haiku', thinking: null, mode: 'bypassPermissions' } } });
  assert.equal('tasks' in create.spec, false);
});

const stateRejections: { action: string; state: 'proposed' | 'active' | 'done'; options: Record<string, string | boolean> }[] = [
  { action: 'steps', state: 'proposed', options: { task: 'T1', steps: '["A","A"]' } },
  { action: 'steps', state: 'done', options: { task: 'T1', steps: '["A"]' } },
  { action: 'goto', state: 'proposed', options: { task: 'T1.1' } },
  { action: 'goto', state: 'done', options: { task: 'T1.1', reason: '已结束不能返回' } },
  { action: 'goto', state: 'active', options: { task: 'T1.99' } },
  { action: 'add', state: 'active', options: { task: 'T1', title: '' } },
  { action: 'add', state: 'active', options: { task: 'T1', title: '补测', after: 'T1.99' } },
  { action: 'add', state: 'done', options: { task: 'T1', title: '补测' } },
  { action: 'done', state: 'proposed', options: { task: 'T1', 'skip-rest': true } },
  { action: 'drop', state: 'active', options: { task: 'T1', reason: ' ' } },
];
for (const c of stateRejections) test(`T1535 ${c.action} rejects ${c.state}: ${JSON.stringify(c.options)} without task mutation`, async () => {
  const f = await fixture();
  try {
    if (c.state === 'proposed') await f.propose(); else await f.active();
    if (c.state === 'done') assert.equal((await f.task('done', { task: 'T1', 'skip-rest': true })).ok, true);
    const before = structuredClone(f.get()), count = f.taskEvents().length;
    rejected(await f.task(c.action, c.options)); assert.deepEqual(f.get(), before); assert.equal(f.taskEvents().length, count);
  } finally { f.cleanup(); }
});

for (const action of ['new', 'goto']) test(`T1536 ${action} replay returns current task state without restoring its original state`, async () => {
  const f = await fixture();
  try {
    const options = { title: '服务端', steps: '["设计","实施"]' };
    assert.equal((await f.task('new', options, 'new-current')).ok, true);
    await f.host({ op: 'confirm', task: 'T1', revision: 1 });
    await f.task('goto', { task: 'T1.2' }, 'goto-current');
    await f.host({ op: 'rename', task: 'T1', title: '改名后的服务端' });
    const count = f.taskEvents().length;
    const opts = action === 'new' ? options : { task: 'T1.2' };
    const replayed = await f.task(action, opts, `${action}-current`); assert.equal(replayed.ok, true); assert.equal(replayed.task, taskLine(f.get()));
    assert.equal(f.taskEvents().length, count); assert.equal(f.get().current, 'T1.2');
  } finally { f.cleanup(); }
});

test('T1537 approval succeeds when the canonical stage is still current', async () => {
  const f = await fixture();
  try {
    await f.active(); const pending = await f.dispatch('t1.1', '高风险'); assert.equal(pending.ok, true, pending.error);
    const approved = await f.rpc.act({ requestId: 'approve-current-task', roomId: f.room.id, action: 'approve', baseSeq: f.room.state.lastSeq, payload: { pendingId: pending.pendingId, reason: '同意' } });
    assert.equal(approved.ok, true, approved.error ?? undefined);
    const { line, round } = await f.sent(f.room); await until(() => round.sent);
    assert.equal(line.taskStage, 'T1.1'); assert.equal(round.taskStage, 'T1.1'); assert.deepEqual(validateEvents(f.room.events), []);
  } finally { f.cleanup(); }
});

test('T1538 explicit service tasks:true enables task board', async () => {
  const f = await controllerFixture({ tasks: true });
  try { const room = await f.service.create({ ...f.spec, tasks: true }); assert.equal(room.state.controller!.tasksRequired, true); assert.equal(room.events.filter(e => e.event === 'tasks_enabled').length, 1); }
  finally { f.cleanup(); }
});

test('T1539 rework falls back to line stage when the latest projected round has no stage', async () => {
  const f = await fixture();
  try {
    await f.active(); assert.equal((await f.dispatch('T1.1')).ok, true);
    const { line, round } = await f.sent(f.room); await until(() => round.sent && f.fake.agents.get(round.agentId!)?.status === 'idle');
    // Exercise the compatibility branch for an optional projected field; no production fixture or ledger is rewritten.
    delete round.taskStage;
    const result = await f.command('rework', { brief: f.brief }, line.id); assert.equal(result.ok, true, result.error);
    await until(() => line.rounds.at(-1)!.sent); assert.equal(line.rounds.at(-1)!.taskStage, 'T1.1');
  } finally { f.cleanup(); }
});

for (const op of ['drop', 'decline']) test(`T1540 dispatch rejects ${op} tasks without creating a line`, async () => {
  const f = await fixture();
  try {
    await f.propose(); assert.equal((await f.host({ op, task: 'T1', reason: '取消' })).ok, true);
    const result = await f.dispatch('T1.1'); assert.equal(result.ok, false); assert.match(result.error!, /结束/); assert.equal(f.state().lines.length, 0);
  } finally { f.cleanup(); }
});

test('T1541 host drop without reason uses the documented fallback and exact notification', async () => {
  const f = await fixture();
  try {
    await f.active(); const result = await f.host({ op: 'drop', task: 'T1' }); assert.equal(result.ok, true, result.error ?? undefined);
    assert.equal(f.get().reason, '未写原因'); assert.equal(f.state().notices.at(-1)!.text, '主持人放弃了 T1「服务端」。');
  } finally { f.cleanup(); }
});
