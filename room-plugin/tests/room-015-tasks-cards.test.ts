import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { ControllerRpc } from '../server/controller-rpc.ts';
import { ControllerEngine } from '../server/controller-engine.ts';
import { PaseoAdapter, subagentCall } from '../server/adapter/paseo.ts';
import type { WorkerConnection } from '../server/adapter/connection.ts';
import { checkControllerEvent, reduceController } from '../shared/core/controller.ts';
import { findTask, stageSpentMs } from '../shared/core/tasks.ts';
import { roomCards, readRoomCard, type RoomCard } from '../shared/core/room-cards.ts';
import type { RoomEvent } from '../shared/core/record.ts';
import { validateEvents } from '../shared/core/validate.ts';

const epoch = Date.parse('2026-10-16T08:00:00.000Z');
const at = (ms: number) => new Date(epoch + ms).toISOString();
const stages = (id: string, names: string[]) => names.map((name, i) => ({ id: `${id}.${i + 1}`, name }));
const ok = (result: { ok: boolean; error?: string | null }) => assert.equal(result.ok, true, result.error ?? undefined);

async function fixture(tasks = true) {
  const f = await controllerFixture({ tasks });
  try {
    const room = await f.service.create(f.spec), rpc = new ControllerRpc(f.service);
    let serial = 0;
    const command = (command: string, options: Record<string, string | boolean>) =>
      f.service.command({ requestId: `cards-${++serial}`, roomId: room.id, command, line: null, options, callerId: null });
    const task = (action: string, options: Record<string, string | boolean> = {}) => command('task', { 'task-action': action, ...options });
    const host = (payload: Record<string, unknown>) => rpc.act({ requestId: `host-cards-${++serial}`, roomId: room.id, action: 'task', baseSeq: room.state.lastSeq, payload });
    const active = async (title = '服务端') => {
      ok(await task('new', { title, steps: '["设计","实施","验证"]' }));
      const t = room.state.controller!.tasks!.at(-1)!;
      ok(await host({ op: 'confirm', task: t.id, revision: 1 }));
      return t;
    };
    const dispatch = (stage?: string, tier = '照做') => {
      const workdir = path.join(f.home, `cards-copy-${++serial}`); fs.mkdirSync(workdir);
      return command('dispatch', { title: '实施', tier, brief: f.brief, workdir, ...(stage ? { task: stage } : {}) });
    };
    return { ...f, room, task, host, active, dispatch };
  } catch (error) { f.cleanup(); throw error; }
}

// Keep the production room-created envelope, then fold checked events with fixed times.
// No wall-clock timing or service internals determine expected durations.
async function ledger() {
  const f = await fixture(), state = structuredClone(f.room.state), events = structuredClone(f.room.events);
  let seq = state.lastSeq;
  const apply = (value: Record<string, unknown>, ms = 0) => {
    const e = { room_id: state.roomId, seq: ++seq, ts: at(ms), ...value } as RoomEvent;
    const errors: string[] = []; checkControllerEvent(state.controller!, e, error => errors.push(error));
    assert.deepEqual(errors, [], JSON.stringify(value));
    reduceController(state.controller!, e); state.lastSeq = e.seq; events.push(e); return e;
  };
  const propose = (names = ['设计', '实施', '验证'], note = '首版说明') => {
    const n = (state.controller!.tasks?.length ?? 0) + 1, id = `T${n}`;
    apply({ event: 'task_proposed', task_id: id, n, title: `任务 ${n}`, note, stages: stages(id, names), command_id: `new-${n}` }); return id;
  };
  const confirm = (id = 'T1', ms = 1000, revision = 1) => apply({ event: 'task_confirmed', task_id: id, revision, actor: 'host', request_id: `confirm-${id}` }, ms);
  const get = (id = 'T1') => { const t = findTask(state.controller!.tasks, id); assert.ok(t); return t; };
  const enter = (stage: string, ms: number, reason: string | null = null) => apply({ event: 'task_stage_entered', task_id: stage.split('.')[0], stage_id: stage, previous: get(stage.split('.')[0]).current, actor: 'controller', reason, command_id: `goto-${seq}`, request_id: null }, ms);
  const done = (id = 'T1', ms = 6000) => apply({ event: 'task_done', task_id: id, actor: 'controller', skip_rest: true, command_id: `done-${id}`, request_id: null }, ms);
  const drop = (id = 'T1', ms = 6000) => apply({ event: 'task_dropped', task_id: id, actor: 'controller', reason: '取消', command_id: `drop-${id}`, request_id: null }, ms);
  const cards = () => roomCards(state, events);
  const card = (suffix: string) => { const c = cards().find(c => c.id === `room-${state.roomId}-task-${suffix}`); assert.ok(c, suffix); return c; };
  return { ...f, state, events, apply, propose, confirm, get, enter, done, drop, cards, card };
}
function source(card: RoomCard, event: RoomEvent) {
  assert.equal(card.data.sourceSeq, event.seq); assert.equal(card.data.occurredAt, event.ts);
  assert.deepEqual(readRoomCard(card.data), card.data);
}

test('T1550 stage time accumulates forward, backward and re-entry, then freezes on completion', async () => {
  const f = await ledger(); try {
    f.propose(); const t = f.get(); assert.deepEqual(t.stages.map(s => s.spentMs), [0, 0, 0]);
    assert.equal(stageSpentMs(t.stages[0], epoch + 999), 0);
    f.confirm(); assert.equal(stageSpentMs(t.stages[0], epoch + 1500), 500);
    f.enter('T1.2', 3000); assert.equal(t.stages[0].spentMs, 2000); assert.equal(stageSpentMs(t.stages[0], epoch + 99999), 2000);
    f.enter('T1.1', 4500, '返工'); assert.equal(t.stages[1].spentMs, 1500); assert.equal(t.stages[0].spentMs, 2000);
    assert.equal(stageSpentMs(t.stages[0], epoch + 5000), 2500);
    f.done('T1', 6000); assert.deepEqual(t.stages.map(s => s.spentMs), [3500, 1500, 0]);
    assert.deepEqual(t.stages.map(s => stageSpentMs(s, epoch + 100000)), [3500, 1500, 0]);
  } finally { f.cleanup(); }
});

test('T1551 dropping active tasks closes the last visit; proposed drop and decline spend zero', async () => {
  const f = await ledger(); try {
    f.propose(); f.confirm(); f.enter('T1.2', 2500); f.drop('T1', 4000);
    assert.deepEqual(f.get().stages.map(s => s.spentMs), [1500, 1500, 0]);
    assert.deepEqual(f.get().stages.map(s => stageSpentMs(s, epoch + 9000)), [1500, 1500, 0]);
    f.propose(); f.drop('T2'); f.propose();
    f.apply({ event: 'task_declined', task_id: 'T3', actor: 'host', request_id: 'decline' }, 6000);
    for (const id of ['T2', 'T3']) assert.deepEqual(f.get(id).stages.map(s => stageSpentMs(s, epoch + 9000)), [0, 0, 0]);
  } finally { f.cleanup(); }
});

test('T1552 proposal revisions preserve their own stages and notes, with current titles and exact identities', async () => {
  const f = await ledger(); try {
    // Exercise the exact T5 identity in the contract, not a special-case first task.
    for (let i = 0; i < 5; i++) f.propose();
    const first = f.events.find(e => e.event === 'task_proposed' && e.task_id === 'T5')!;
    let c = f.card('T5-v1'); source(c, first);
    assert.equal(c.data.type, 'task-proposal'); assert.equal(c.data.title, 'T5 任务 5'); assert.equal(c.data.taskId, 'T5');
    assert.equal(c.data.revision, 1); assert.equal(c.data.status, 'proposed'); assert.equal(c.data.active, true);
    assert.deepEqual(c.data.stages, stages('T5', ['设计', '实施', '验证']).map(s => ({ ...s, added: false, entered: false, spentMs: 0 })));
    const revised = f.apply({ event: 'task_revised', task_id: 'T5', revision: 2, title: '新版', note: '新版说明', stages: stages('T5', ['验证', '重做']), command_id: 'rev' }, 100);
    assert.deepEqual(f.get('T5').stages.map(s => s.spentMs), [0, 0]);
    c = f.card('T5-v1'); assert.equal(c.data.status, 'superseded'); assert.equal(c.data.active, false); assert.equal(c.data.text, '首版说明');
    assert.deepEqual(c.data.stages!.map(s => s.name), ['设计', '实施', '验证']); source(c, first);
    const next = f.card('T5-v2'); source(next, revised); assert.equal(next.data.revision, 2); assert.equal(next.data.status, 'proposed'); assert.equal(next.data.active, true); assert.equal(next.data.text, '新版说明');
    assert.deepEqual(next.data.stages, stages('T5', ['验证', '重做']).map(s => ({ ...s, added: false, entered: false, spentMs: 0 })));
    f.apply({ event: 'task_renamed', task_id: 'T5', title: '主持人改名', actor: 'host', request_id: 'rename' }, 200);
    for (const version of [1, 2]) assert.equal(f.card(`T5-v${version}`).data.title, 'T5 主持人改名');
    const confirmed = f.confirm('T5', 1000, 2), start = f.card('T5-start'); source(start, confirmed);
    assert.equal(start.data.type, 'task-line'); assert.equal(start.data.title, 'T5 开始'); assert.equal(start.data.taskId, 'T5');
    assert.equal(f.card('T5-v1').data.status, 'superseded'); assert.equal(f.card('T5-v2').data.status, 'confirmed'); assert.equal(f.card('T5-v2').data.active, false);
    assert.ok(f.card('T5-v2').data.stages!.every(s => !s.entered && s.spentMs === 0));
  } finally { f.cleanup(); }
});

for (const ending of ['declined', 'dropped', 'active-drop', 'done'] as const) test(`T1553 proposal status after ${ending}, with no extra drop/goto/rename cards`, async () => {
  const f = await ledger(); try {
    f.propose(['A'], '');
    assert.ok(!f.card('T1-v1').data.text);
    if (ending === 'active-drop' || ending === 'done') f.confirm();
    if (ending === 'declined') {
      const e = f.apply({ event: 'task_declined', task_id: 'T1', actor: 'host', request_id: 'decline' }, 2000);
      const c = f.card('T1-declined'); source(c, e); assert.equal(c.data.type, 'task-line'); assert.equal(c.data.title, 'T1 未建，按普通对话处理'); assert.equal(c.data.taskId, 'T1');
    } else if (ending === 'done') f.done(); else f.drop();
    const expected = ending === 'active-drop' || ending === 'done' ? 'confirmed' : ending;
    assert.equal(f.card('T1-v1').data.status, expected); assert.equal(f.card('T1-v1').data.active, false);
    assert.equal(f.cards().filter(c => c.data.type.startsWith('task-')).length, ending === 'done' ? 3 : ending === 'dropped' ? 1 : 2);
  } finally { f.cleanup(); }
});

test('T1554 added-stage line and done card use current ordered stages, exact elapsed time and unvisited flags', async () => {
  const f = await ledger(); try {
    f.propose(['A', 'B', 'C', 'D']); f.confirm();
    const added = f.apply({ event: 'task_stage_added', task_id: 'T1', stage_id: 'T1.5', name: '返工', after: 'T1.1', command_id: 'add' }, 1500);
    const addCard = f.card('T1-add-T1.5'); source(addCard, added); assert.equal(addCard.data.type, 'task-line'); assert.equal(addCard.data.title, 'T1 加了阶段：返工'); assert.equal(addCard.data.taskId, 'T1');
    assert.equal(f.get().stages[1].spentMs, 0);
    f.enter('T1.5', 3000); f.enter('T1.1', 4500, '复查');
    f.apply({ event: 'task_renamed', task_id: 'T1', title: '交付名称', actor: 'host', request_id: 'rename-active' }, 5000);
    assert.equal(f.card('T1-v1').data.title, 'T1 交付名称');
    const finished = f.done('T1', 6000);
    const c = f.card('T1-done'); source(c, finished); assert.equal(c.data.type, 'task-done'); assert.equal(c.data.title, 'T1 交付名称 · 完成'); assert.equal(c.data.taskId, 'T1');
    assert.equal(c.data.startedAt, at(1000)); assert.equal(c.data.totalMs, 5000);
    assert.deepEqual(c.data.stages, [
      { id: 'T1.1', name: 'A', added: false, entered: true, spentMs: 3500 },
      { id: 'T1.5', name: '返工', added: true, entered: true, spentMs: 1500 },
      ...['B', 'C', 'D'].map((name, i) => ({ id: `T1.${i + 2}`, name, added: false, entered: false, spentMs: 0 })),
    ]);
    assert.equal(f.cards().filter(c => c.data.type.startsWith('task-')).length, 4);
  } finally { f.cleanup(); }
});

test('T1555 dispatch and checked delivery labels use current list position, update after insertion, omit unknown stages', async () => {
  const f = await fixture(); try {
    await f.active(); f.fake.responder = () => ({ gate: new Promise(() => {}) }); ok(await f.dispatch('T1.2'));
    const { line, round } = await f.sent(f.room); await until(() => round.sent);
    const checked = f.room.append({ event: 'round_checked', line_id: line.id, round: round.n, checks: [{ name: '验收', status: 'passed', detail: '完成' }], verdict: null, result_path: path.join(line.workdir, 'DELIVERY.md'), report: '已经完成\n验证通过', elapsed_ms: 1000 });
    const selected = () => roomCards(f.room.state, f.room.events).filter(c => c.data.lineId === line.id && ['dispatch', 'delivery'].includes(c.data.type));
    assert.equal(selected().length, 2);
    for (const c of selected()) { assert.equal(c.data.stageLabel, 'T1 · 第 2 阶段'); source(c, c.data.type === 'delivery' ? checked : f.room.events.find(e => e.event === 'round_planned')!); }
    ok(await f.task('add', { task: 'T1', title: '补做', after: 'T1.1' }));
    for (const c of selected()) assert.equal(c.data.stageLabel, 'T1 · 第 3 阶段');
    round.taskStage = 'T99.1'; for (const c of selected()) assert.equal(c.data.stageLabel, undefined);
    delete round.taskStage; for (const c of selected()) assert.equal(c.data.stageLabel, undefined);
  } finally { f.cleanup(); }
});

test('T1556 pending approval batch labels belong to individual rows and follow current positions', async () => {
  const f = await fixture(); try {
    await f.active(); ok(await f.dispatch('T1.1', '高风险')); ok(await f.dispatch('T1.2', '高风险'));
    // The service can submit requests separately; put their projected requests in one batch
    // to independently exercise the card projection for a heterogeneous batch.
    const pending = f.room.state.controller!.pending; assert.equal(pending.length, 2);
    for (const p of pending) p.batchId = 'two-stage-batch';
    const events = f.room.events.map(e => e.event === 'dispatch_pending' ? { ...e, batch_id: 'two-stage-batch' } : e);
    const read = () => roomCards(f.room.state, events).filter(c => c.data.batchId === 'two-stage-batch');
    assert.equal(read().length, 1); const c = read()[0];
    assert.deepEqual(c.data.rows!.map(r => r.stageLabel), ['T1 · 第 1 阶段', 'T1 · 第 2 阶段']); assert.equal(c.data.stageLabel, undefined);
    source(c, events.find(e => e.event === 'dispatch_pending')!);
    ok(await f.task('add', { task: 'T1', title: '插入阶段', after: 'T1.1' }));
    assert.deepEqual(read()[0].data.rows!.map(r => r.stageLabel), ['T1 · 第 1 阶段', 'T1 · 第 3 阶段']);
    pending[1].input.taskStage = 'T1.99'; assert.equal(read()[0].data.rows![1].stageLabel, undefined);
  } finally { f.cleanup(); }
});

const cardData = { schemaVersion: 1, roomId: 'R', sourceSeq: 1, occurredAt: at(0), title: '任务卡', type: 'task-proposal', taskId: 'T1', revision: 1, status: 'proposed', active: true, stages: [{ id: 'T1.1', name: '设计', added: false, entered: false, spentMs: 0 }], startedAt: at(0), totalMs: 1000, stageLabel: 'T1 · 第 1 阶段' };
test('T1557 readRoomCard round-trips all task types, fields and row stage labels', () => {
  for (const type of ['task-proposal', 'task-line', 'task-done']) { const data = { ...cardData, type }; assert.deepEqual(readRoomCard(data), data); }
  const data = { ...cardData, type: 'dispatch', rows: [{ id: 'p1', title: '派活', model: 'haiku', reason: '', approved: null, stageLabel: 'T1 · 第 1 阶段' }] };
  assert.deepEqual(readRoomCard(data), data);
});
const invalidFields: [string, unknown][] = [
  ['taskId', 1], ['revision', '1'], ['status', 3], ['startedAt', 1], ['totalMs', '1000'], ['stageLabel', false],
  ['stages', {}], ['stages', [null]], ['stages', [{}]],
  ...(['id', 'name', 'added', 'entered', 'spentMs'] as const).map(key => [`stages.${key}`, { ...cardData.stages[0], [key]: ['added', 'entered'].includes(key) ? 'false' : key === 'spentMs' ? '0' : 1 }] as [string, unknown]),
];
for (const [key, value] of invalidFields) test(`T1558 readRoomCard rejects wrong type: ${key}`, () => {
  const data = key.startsWith('stages.') ? { ...cardData, stages: [value] } : { ...cardData, [key]: value };
  assert.equal(readRoomCard(data), null);
});
test('T1559 readRoomCard rejects non-string row stageLabel', () => {
  assert.equal(readRoomCard({ ...cardData, type: 'dispatch', rows: [{ id: 'p', title: '派活', model: 'haiku', reason: '', approved: null, stageLabel: 2 }] }), null);
});

test('T1560 legacy room card list retains connection and dispatch with no task cards or stageLabel', async () => {
  const f = await fixture(false); try {
    assert.deepEqual(roomCards(f.room.state, f.room.events).map(c => c.data.type), ['connection']);
    f.fake.responder = () => ({ gate: new Promise(() => {}) }); ok(await f.dispatch());
    const { round } = await f.sent(f.room); await until(() => round.sent);
    const cards = roomCards(f.room.state, f.room.events); assert.deepEqual(cards.map(c => c.data.type), ['connection', 'dispatch']);
    for (const c of cards) { assert.equal(c.data.stageLabel, undefined); assert.ok(c.data.rows?.every(r => r.stageLabel === undefined) ?? true); assert.ok(readRoomCard(c.data)); }
  } finally { f.cleanup(); }
});

test('T1561 task introduction selects the new template and preserves task, autonomy and memory-boundary rules', async () => {
  const f = await fixture(); try {
    const template = fs.readFileSync(new URL('../templates/roles/controller-tasks.md', import.meta.url), 'utf8');
    const old = fs.readFileSync(new URL('../templates/roles/controller.md', import.meta.url), 'utf8');
    const text = (await f.service.introduction(f.room));
    const expected = template.replaceAll('{{command}}', f.service.commandPath).replaceAll('{{room}}', f.room.id).replaceAll('{{rules}}', f.service.rulesText(f.room.state.controller!.rules));
    assert.equal(text, `【讨论室开场说明 · ${f.room.id}】\n${expected}\n【开场说明结束】`);
    for (const pattern of [/task\s+new/, /task\s+steps/, /task\s+goto/, /task\s+add/, /task\s+done/, /task\s+drop/, /task\s+ls/, /--task/, /--skip-rest/, /--reason/, /三步以上/, /请确认/, /待办/, /不要读记忆库/, /D:\\Obsidian\\AIMemory/, /不轮询/, /不睡眠/, /卡片和回执/]) assert.match(text, pattern);
    assert.doesNotMatch(text, /plan\s+set|plan\s+enter|--phase|\{\{/);
    assert.ok([...template.matchAll(/\{\{(.*?)\}\}/g)].every(m => ['command', 'room', 'rules'].includes(m[1])));
    // 0.16.0: ask shares the 520-character budget checked by T1669.
    assert.ok(template.replaceAll('\r', '').length - old.replaceAll('\r', '').length <= 520);
  } finally { f.cleanup(); }
});
test('T1562 non-task controller introduction still exactly selects controller.md', async () => {
  const f = await fixture(false); try {
    const expected = f.catalog.roles.controller.replaceAll('{{command}}', f.service.commandPath).replaceAll('{{room}}', f.room.id).replaceAll('{{rules}}', f.service.rulesText(f.room.state.controller!.rules));
    assert.equal((await f.service.introduction(f.room)), `【讨论室开场说明 · ${f.room.id}】\n${expected}\n【开场说明结束】`); assert.match(expected, /plan set/);
  } finally { f.cleanup(); }
});

const native = (detail: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ type: 'tool_call', callId: 'native-1', name: 'ToolName', detail: { type: 'sub_agent', ...detail }, ...extra });
test('T1563 subagentCall accepts only sub-agent tool calls with nonempty string callId', () => {
  for (const value of [null, undefined, 1, 'tool_call', {}, [], native({}, { type: 'assistant_message' }), native({}, { detail: null }), native({}, { detail: { type: 'shell' } }), native({}, { callId: '' }), native({}, { callId: 1 }), native({}, { callId: null })]) assert.equal(subagentCall(value), null, JSON.stringify(value));
  assert.deepEqual(subagentCall(native({ description: '  查原因  ', subAgentType: 'Explore' })), { callId: 'native-1', title: '查原因' });
});
test('T1564 subagentCall title fallbacks, whitespace and 80-character truncation', () => {
  const cases: [Record<string, unknown>, string][] = [
    [native({ subAgentType: '  Explore  ' }), 'Explore'], [native(), 'ToolName'],
    [native({}, { name: undefined }), '子智能体'], [native({ description: ' ', subAgentType: ' Explore ' }), 'Explore'],
    [native({ description: 123, subAgentType: 'Explore' }), 'Explore'],
    [native({ description: '  ' + '汉'.repeat(81) + '  ' }), '汉'.repeat(80)],
    [native({ description: '😀'.repeat(81) }), '😀'.repeat(80)],
  ];
  for (const [input, title] of cases) assert.deepEqual(subagentCall(input), { callId: 'native-1', title });
});

test('T1565 subagentObserved records once on the latest active stage and preserves optimistic host base', async () => {
  const f = await fixture(); try {
    await f.active(); await f.active('另一任务');
    // Avoid millisecond ties: stage selection is based on enteredAt, not task array order.
    const tasks = f.room.state.controller!.tasks!; tasks[0].stages[0].enteredAt = at(1000); tasks[1].stages[0].enteredAt = at(2000);
    const oldSeq = f.room.state.lastSeq, agent = f.room.state.controller!.agentId!;
    f.service.subagentObserved(agent, { callId: 'native-1', title: 'Explore' }, at(3000));
    f.service.subagentObserved(agent, { callId: 'native-1', title: 'Updated' }, at(4000));
    const recorded = f.room.events.filter(e => e.event === 'task_subagent_unregistered'); assert.equal(recorded.length, 1);
    assert.equal(recorded[0].call_id, 'native-1'); assert.equal(recorded[0].title, 'Explore'); assert.equal(recorded[0].stage_id, 'T2.1'); assert.ok(Number.isFinite(Date.parse(recorded[0].ts)));
    assert.equal(tasks[0].unregistered.length, 0); assert.equal(tasks[1].unregistered.length, 1);
    assert.doesNotThrow(() => f.service.assertBase(f.room, oldSeq));
    const result = await new ControllerRpc(f.service).act({ requestId: 'host-after-observation', roomId: f.room.id, action: 'task', baseSeq: oldSeq, payload: { op: 'rename', task: 'T2', title: '主持人仍可操作' } }); ok(result);
    // The call stays deduplicated even after another task becomes the latest active stage.
    tasks[0].stages[0].enteredAt = at(5000); f.service.subagentObserved(agent, { callId: 'native-1', title: 'Duplicate' }, at(6000));
    assert.equal(f.room.events.filter(e => e.event === 'task_subagent_unregistered').length, 1);
    assert.deepEqual(validateEvents(f.room.events), []);
  } finally { f.cleanup(); }
});

for (const mode of ['empty', 'proposed', 'done', 'dropped', 'other-agent', 'line-agent', 'legacy', 'readonly', 'closed'] as const) test(`T1566 subagentObserved ignores ${mode}`, async () => {
  const f = await fixture(mode !== 'legacy'); try {
    if (!['empty', 'proposed', 'legacy'].includes(mode)) await f.active();
    if (mode === 'proposed') ok(await f.task('new', { title: '待确认', steps: '["A"]' }));
    if (mode === 'done') ok(await f.task('done', { task: 'T1', 'skip-rest': true }));
    if (mode === 'dropped') ok(await f.task('drop', { task: 'T1', reason: '取消' }));
    let agent = f.room.state.controller!.agentId!;
    if (mode === 'other-agent') agent = 'unknown-agent';
    if (mode === 'line-agent') { ok(await f.dispatch('T1.1')); const sent = await f.sent(f.room); await until(() => sent.round.sent); agent = sent.agentId; }
    if (mode === 'readonly') f.room.readOnlyReason = '测试只读';
    if (mode === 'closed') f.room.append({ event: 'room_closed', outcome: 'finished', sessions: 'kept' });
    const before = f.room.events.length;
    assert.doesNotThrow(() => f.service.subagentObserved(agent, { callId: 'ignored', title: 'Explore' }, at(3000)));
    assert.equal(f.room.events.length, before); assert.equal(f.room.events.filter(e => e.event === 'task_subagent_unregistered').length, 0);
  } finally { f.cleanup(); }
});

test('T1567 ControllerEngine forwards observed subagents with the original agent, call and time', async () => {
  const f = await fixture(), engine = new ControllerEngine(f.service);
  try {
    await f.active(); await engine.start(); assert.ok(f.fake.observers.size > 0);
    const agent = f.room.state.controller!.agentId!, call = { callId: 'engine-native', title: 'Explore via engine' };
    const received: unknown[][] = [], observe = f.service.subagentObserved.bind(f.service);
    f.service.subagentObserved = (...args) => { received.push(args); observe(...args); };
    for (const observer of f.fake.observers) { assert.equal(typeof observer.subagent, 'function'); observer.subagent!(agent, call, at(9000)); }
    assert.deepEqual(received, [[agent, call, at(9000)]]);
    const events = f.room.events.filter(e => e.event === 'task_subagent_unregistered'); assert.equal(events.length, 1);
    assert.equal(events[0].call_id, call.callId); assert.equal(events[0].title, call.title); assert.equal(events[0].stage_id, 'T1.1');
  } finally { await engine.stop(); f.cleanup(); }
});

test('T1568 live adapter stream reports subagents only for observed running sessions, without timeline reads', async () => {
  let handler: (event: any) => void = () => {}, reads = 0;
  const observed: { id: string; call: { callId: string; title: string }; at: string }[] = [];
  const agent = { id: 'native-controller', provider: 'claude', status: 'running', pendingPermissions: [], labels: {}, title: 'controller' };
  const connection = {
    status: 'connected', onStatus: () => () => {}, close: async () => {},
    raw: { on: (h: typeof handler) => { handler = h; return () => {}; } },
    api: { agents: { list: async () => ({ entries: [{ agent }], pageInfo: { hasMore: false } }), ref: () => ({ timeline: { refetch: async () => { reads++; } } }) } },
  };
  const adapter = new PaseoAdapter(connection as unknown as WorkerConnection, { epoch: () => 'test-boot' });
  const release = await adapter.observeAgents({ snapshot: () => {}, update: () => {}, error: () => {}, subagent: (id, call, time) => { observed.push({ id, call, at: time }); } });
  try {
    const stream = { type: 'agent_stream', agentId: agent.id, timestamp: at(1234), event: { type: 'timeline', item: native({ description: '流内子智能体' }) } };
    handler(stream); await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(observed.length, 0);
    adapter.observeTurn(agent.id); handler(stream);
    await until(() => observed.length === 1);
    assert.deepEqual(observed, [{ id: agent.id, call: { callId: 'native-1', title: '流内子智能体' }, at: at(1234) }]);
    handler({ ...stream, event: { type: 'timeline', item: native({}, { detail: { type: 'shell' } }) } });
    await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(observed.length, 1);
    for (const status of ['idle', 'closed']) {
      agent.status = status; handler({ type: 'agent_update', payload: { kind: 'upsert', agent } }); handler(stream);
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(observed.length, 1, status);
    }
    assert.equal(reads, 0);
  } finally { await release(); }
});
