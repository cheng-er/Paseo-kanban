import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { URL } from 'node:url';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { miniReact, loadSource, PORTAL } from './helpers/mini-react.ts';
import { panelHarness } from './helpers/panel-harness.ts';
import { controllerRoomHarness } from './helpers/controller-room-harness.ts';
import { strictButtons, composerText } from './helpers/strict-host.ts';
import { ControllerRpc } from '../server/controller-rpc.ts';
import { readSessionPreferences, writeSessionPreferences } from '../server/session-preferences.ts';
import { dataHome } from '../server/config.ts';
import { SESSION_DEFAULTS, validateSessionPreferences } from '../shared/core/session-preferences.ts';
import { buildControllerView } from '../shared/core/controller-view.ts';
import { checkControllerEvent, reduceController } from '../shared/core/controller.ts';
import { projectAttention } from '../shared/core/controller-attention.ts';
import { agentRoomEntry } from '../shared/core/provider-policy.ts';
import { roomCards } from '../shared/core/room-cards.ts';
import { notificationEnvelope, readNotificationDisplay } from '../shared/core/notification-display.ts';
import { openingEnvelope, readOpeningDisplay } from '../shared/core/opening-display.ts';
import type { RoomEvent } from '../shared/core/record.ts';
import type { useControllerActions } from '../client/controller-api.ts';

const epoch = Date.parse('2026-10-16T08:00:00.000Z');
const at = (ms: number) => new Date(epoch + ms).toISOString();
const ok = (r: { ok: boolean; error?: string | null }) => assert.equal(r.ok, true, r.error ?? undefined);
const source = (name: string) => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

async function fixture(tasks = true) {
  const f = await controllerFixture({ tasks });
  try {
    const room = await f.service.create(f.spec), rpc = new ControllerRpc(f.service);
    let serial = 0;
    const task = (op: string, options: Record<string, string | boolean> = {}) => f.service.command({ requestId: `ui-a-${++serial}`, roomId: room.id, command: 'task', line: null, options: { 'task-action': op, ...options }, callerId: null });
    const act = (action: string, payload: Record<string, unknown>) => rpc.act({ requestId: `ui-a-host-${++serial}`, roomId: room.id, action, baseSeq: room.state.lastSeq, payload });
    const propose = async (title = '任务', active = false) => {
      ok(await task('new', { title, steps: '["设计","实施","验证"]', note: '先核对设计' }));
      const t = room.state.controller!.tasks!.at(-1)!;
      if (active) ok(await act('task', { op: 'confirm', task: t.id, revision: t.revision }));
      return t;
    };
    const dispatch = async (stage = 'T1.1', tier = '照做') => {
      const workdir = path.join(f.home, `ui-a-copy-${++serial}`); fs.mkdirSync(workdir);
      return f.service.dispatch(room, { title: '派活', tier, brief: f.brief, workdir, taskStage: stage });
    };
    const view = (now = Date.now(), stuckMs?: number) => buildControllerView(room.state, room.events, undefined, f.service.health(), now, new Map(), { stuckMs });
    return { ...f, room, rpc, task, act, propose, dispatch, view };
  } catch (error) { f.cleanup(); throw error; }
}

async function ledger() {
  const f = await fixture(), state = structuredClone(f.room.state), events = structuredClone(f.room.events);
  let seq = state.lastSeq;
  const apply = (value: Record<string, unknown>, ms = 0) => {
    const e = { room_id: state.roomId, seq: ++seq, ts: at(ms), ...value } as RoomEvent;
    const errors: string[] = []; checkControllerEvent(state.controller!, e, error => errors.push(error));
    assert.deepEqual(errors, [], JSON.stringify(value));
    reduceController(state.controller!, e); state.lastSeq = seq; events.push(e);
  };
  const propose = (n: number) => apply({ event: 'task_proposed', task_id: `T${n}`, n, title: `任务 ${n}`, note: `说明 ${n}`, stages: ['设计', '实施', '验证'].map((name, i) => ({ id: `T${n}.${i + 1}`, name })), command_id: `new-${n}` });
  const confirm = (n: number, ms = 1000) => apply({ event: 'task_confirmed', task_id: `T${n}`, revision: 1, actor: 'host', request_id: `confirm-${n}` }, ms);
  const enter = (stage: string, ms: number, reason: string | null = null) => {
    const t = state.controller!.tasks!.find(t => t.id === stage.split('.')[0])!;
    apply({ event: 'task_stage_entered', task_id: t.id, stage_id: stage, previous: t.current, actor: 'controller', reason, command_id: `goto-${seq}`, request_id: null }, ms);
  };
  const view = (now = 8000, stuckMs?: number) => buildControllerView(state, events, undefined, f.service.health(), epoch + now, new Map(), { stuckMs });
  return { ...f, state, events, apply, propose, confirm, enter, view };
}

test('T1570 task view projects every status, ordered stages, backward time, added stages and unregistered stage IDs', async () => {
  const f = await ledger(); try {
    for (let n = 1; n <= 6; n++) f.propose(n);
    for (const n of [1, 3, 4, 6]) f.confirm(n);
    f.enter('T1.2', 3000); f.enter('T1.1', 5000, '重新核对');
    f.apply({ event: 'task_stage_added', task_id: 'T1', stage_id: 'T1.4', name: '补测', after: 'T1.1', command_id: 'added' }, 5500);
    f.apply({ event: 'task_done', task_id: 'T3', actor: 'controller', skip_rest: true, command_id: 'done', request_id: null }, 6000);
    f.apply({ event: 'task_dropped', task_id: 'T4', actor: 'controller', reason: '需求取消', command_id: 'drop', request_id: null }, 7000);
    f.apply({ event: 'task_declined', task_id: 'T5', actor: 'host', request_id: 'decline' }, 7500);
    f.apply({ event: 'task_subagent_unregistered', stage_id: 'T1.1', call_id: 'native-one', title: '查资料' }, 6500);
    f.state.controller!.tasks!.reverse();
    const v = f.view(8000, 5000), tasks = v.tasks!;
    assert.deepEqual(tasks.map(t => [t.id, t.n, t.status, t.totalMs, t.currentIndex]), [
      ['T1', 1, 'active', 7000, 0], ['T2', 2, 'proposed', 0, -1], ['T3', 3, 'done', 5000, -1],
      ['T4', 4, 'dropped', 6000, -1], ['T5', 5, 'declined', 0, -1], ['T6', 6, 'active', 7000, 0],
    ]);
    const t = tasks[0];
    assert.deepEqual({ title: t.title, revision: t.revision, note: t.note, reason: t.reason, proposedAt: t.proposedAt, confirmedAt: t.confirmedAt, endedAt: t.endedAt, current: t.current }, { title: '任务 1', revision: 1, note: '说明 1', reason: null, proposedAt: at(0), confirmedAt: at(1000), endedAt: null, current: 'T1.1' });
    assert.deepEqual(t.stages.map(s => [s.id, s.name, s.added, s.state, s.enteredAt, s.endedAt, s.spentMs, s.stuck, s.worker, s.lineIds]), [
      ['T1.1', '设计', false, 'current', at(5000), null, 5000, false, { kind: 'controller' }, []],
      ['T1.4', '补测', true, 'todo', null, null, 0, false, null, []],
      ['T1.2', '实施', false, 'todo', at(3000), at(5000), 2000, false, { kind: 'controller' }, []],
      ['T1.3', '验证', false, 'todo', null, null, 0, false, null, []],
    ]);
    assert.deepEqual(tasks[1].stages.map(s => s.state), ['todo', 'todo', 'todo']);
    assert.deepEqual(tasks[2].stages.map(s => s.state), ['done', 'skipped', 'skipped']);
    assert.deepEqual(tasks[3].stages.map(s => s.state), ['skipped', 'skipped', 'skipped']);
    assert.deepEqual(tasks[4].stages.map(s => s.state), ['skipped', 'skipped', 'skipped']);
    assert.equal(tasks[3].reason, '需求取消'); assert.equal(tasks[2].endedAt, at(6000));
    assert.deepEqual(t.unregistered, [{ callId: 'native-one', title: '查资料', at: at(6500), stageId: 'T1.1' }]);
    assert.deepEqual(v.taskStats, { active: 2, proposed: 1, stuck: 1, finished: 2, controllerDoing: ['T1', 'T6'] });
    // R03: T1.1 was re-entered at 5000, so its no-progress clock restarts there; spentMs keeps the earlier visit.
    assert.equal(f.view(8001, 5000).tasks![0].stuck, false); assert.equal(f.view(8001, 5000).tasks![0].stages[0].visitMs, 3001);
    assert.equal(f.view(10000, 5000).tasks![0].stuck, false); assert.equal(f.view(10001, 5000).tasks![0].stuck, true, 'strictly greater than the threshold');
    assert.equal(f.view(8000, 8000).taskStats!.stuck, 0);
    assert.equal(f.view(100000, 1).tasks![2].stuck, false, 'finished stages cannot be stuck');
    assert.equal(f.view(2701000).tasks![5].stuck, false, 'default is 45 minutes, strict boundary');
    assert.equal(f.view(2701001).tasks![5].stuck, true);
    f.enter('T1.4', 9000); assert.equal(f.view(10000).tasks![0].currentIndex, 1, 'index follows ordered stages, not stage-number suffix');
    assert.equal(f.view(10000).tasks![0].stages[1].state, 'current');
  } finally { f.cleanup(); }
});

test('T1571 stage worker uses latest planning time then round number; line IDs are numeric, unique and stage-specific', async () => {
  const f = await fixture(); try {
    await f.propose('有派活', true); await f.dispatch(); const { line, round } = await f.sent(f.room); await until(() => round.sent);
    const state = structuredClone(f.room.state), c = state.controller!, seed = structuredClone(line);
    const make = (id: string, n: number, rounds: { n: number; plannedAt: string; taskStage: string }[]) => ({ ...structuredClone(seed), id, n, rounds: rounds.map(r => ({ ...structuredClone(round), ...r, phase: 'delivered' as const })) });
    c.lines = [make('L10', 10, [{ n: 3, plannedAt: at(2000), taskStage: 'T1.1' }, { n: 4, plannedAt: at(3000), taskStage: 'T1.1' }]), make('L2', 2, [{ n: 9, plannedAt: at(3000), taskStage: 'T1.1' }, { n: 10, plannedAt: at(1000), taskStage: 'T1.2' }]), make('L1', 1, [{ n: 20, plannedAt: at(1000), taskStage: 'T1.1' }])];
    const v = buildControllerView(state, [], undefined, f.service.health(), epoch + 8000), stage = v.tasks![0].stages[0];
    assert.deepEqual(stage.lineIds, ['L1', 'L2', 'L10']);
    assert.deepEqual(stage.worker, { kind: 'line', lineId: 'L2', round: 9, provider: round.config.provider, model: round.config.model, label: v.lines.find(l => l.id === 'L2')!.rounds[0].label, phase: 'delivered', agentId: round.agentId });
    assert.deepEqual(v.taskStats!.controllerDoing, []);
    assert.deepEqual(v.tasks![0].stages[1].lineIds, ['L2']); assert.equal(v.tasks![0].stages[2].worker, null);
    c.lines[1].rounds[0].agentId = null;
    const worker = buildControllerView(state, [], undefined, f.service.health()).tasks![0].stages[0].worker;
    assert.equal(worker?.kind === 'line' ? worker.agentId : 'wrong worker', null);
  } finally { f.cleanup(); }
});

test('T1572 legacy room omits task data while an empty task room exposes empty arrays and zero stats', async () => {
  for (const tasks of [false, true]) {
    const f = await fixture(tasks); try {
      const v = f.view(); assert.deepEqual(v.tasks, tasks ? [] : undefined);
      assert.deepEqual(v.taskStats, tasks ? { active: 0, proposed: 0, stuck: 0, finished: 0, controllerDoing: [] } : undefined);
    } finally { f.cleanup(); }
  }
});

test('T1573 waiting and attention add proposals after priority zero dispatches and before permissions', async () => {
  const f = await fixture(); try {
    await f.propose('进行中', true); await f.dispatch('T1.1', '高风险');
    const before = f.view().waitingCount!;
    await f.propose('待你确认'); await f.propose('第二件');
    ok(await f.task('steps', { task: 'T2', steps: '["新阶段"]' }));
    const c = f.room.state.controller!, agents = new Map([[c.agentId!, { id: c.agentId!, status: 'running', pendingPermissions: [{ id: 'p1', name: 'run', kind: 'tool', title: null }] }]]);
    const a = projectAttention(c, agents);
    assert.deepEqual(a.items.filter(i => i.kind === 'task'), [
      { id: 'task-T2-v2', kind: 'task', priority: 0, title: 'T2 待你确认', counted: true, taskId: 'T2', revision: 2, action: 'task-confirm' },
      { id: 'task-T3-v1', kind: 'task', priority: 0, title: 'T3 第二件', counted: true, taskId: 'T3', revision: 1, action: 'task-confirm' },
    ]);
    assert.deepEqual(a.items.map(i => i.kind), ['dispatch', 'task', 'task', 'permission']); assert.equal(a.count, 4);
    assert.equal(f.view().waitingCount, before + 2);
    const v = buildControllerView(f.room.state, f.room.events, undefined, f.service.health(), Date.now(), agents);
    assert.deepEqual(v.attention, a.items); assert.equal(v.attentionCount, 4);
  } finally { f.cleanup(); }
});

test('T1574 stuckMinutes defaults and inclusive integer limits retain old preference files', () => {
  const old: Record<string, unknown> = { ...SESSION_DEFAULTS }; delete old.stuckMinutes;
  assert.equal(SESSION_DEFAULTS.stuckMinutes, 45); assert.equal(validateSessionPreferences(old).stuckMinutes, 45);
  assert.equal('stuckMinutes' in old, false, 'validation does not mutate an old settings object');
  for (const value of [5, 45, 1440]) assert.equal(validateSessionPreferences({ ...old, stuckMinutes: value }).stuckMinutes, value);
  for (const value of [4, 1441, 5.5, 0, -1, '45', null, NaN, Infinity]) assert.throws(() => validateSessionPreferences({ ...old, stuckMinutes: value }), /会话管理设置无效/, String(value));
});

test('T1575 ControllerRpc.get reads configured stuck threshold and uses 45 minutes when settings are unreadable', async () => {
  const f = await fixture(); try {
    const task = await f.propose('阈值', true), stage = task.stages[0];
    stage.enteredAt = new Date(Date.now() - 10 * 60000).toISOString();
    const prefs = readSessionPreferences(); ok(writeSessionPreferences({ ...prefs.values, stuckMinutes: 5 }, prefs.prefsVersion));
    const short = await f.rpc.get(f.room.id); assert.equal(short.error, null); assert.equal(short.view!.tasks![0].stuck, true);
    const next = readSessionPreferences(); ok(writeSessionPreferences({ ...next.values, stuckMinutes: 15 }, next.prefsVersion));
    assert.equal((await f.rpc.get(f.room.id)).view!.tasks![0].stuck, false);
    fs.writeFileSync(path.join(dataHome(), 'session-prefs.json'), 'broken');
    const fallback = await f.rpc.get(f.room.id); assert.equal(fallback.error, null); assert.equal(fallback.view!.tasks![0].stuck, false);
    stage.enteredAt = new Date(Date.now() - 46 * 60000).toISOString();
    assert.equal((await f.rpc.get(f.room.id)).view!.tasks![0].stuck, true);
  } finally { f.cleanup(); }
});

test('T1576 composer labels prioritize attention, count only active tasks and retain task line identity', async () => {
  const f = await fixture(); try {
    const id = f.room.state.controller!.agentId!, label = (count = 0) => agentRoomEntry(f.room.state, id, count)?.label;
    assert.equal(label(), '任务台'); await f.propose('待确认'); assert.equal(label(), '任务台');
    await f.propose('进行中', true); await f.propose('也进行中', true); assert.equal(label(), '任务台 · 2 个任务进行中');
    assert.equal(label(3), '任务台 · 3 件等你');
    await f.dispatch('T2.1'); const { round } = await f.sent(f.room); await until(() => round.sent);
    assert.equal(agentRoomEntry(f.room.state, round.agentId!, 9)?.label, '任务台 · L1');
    await until(()=>f.fake.agents.get(round.agentId!)?.status==='idle');await f.service.done(f.room,'L1',{archive:false});
    ok(await f.task('done', { task: 'T2', 'skip-rest': true })); assert.equal(label(), '任务台 · 1 个任务进行中');
    assert.equal(agentRoomEntry(f.room.state, 'missing'), null);
  } finally { f.cleanup(); }
});

for (const action of ['delivery-rework', 'delivery-review', 'rework', 'restart', 'review']) for (const ended of [false, true]) test(`T1577 host ${action} ${ended ? 'rejects ended tasks' : 'follows the current task stage after an old round'}`, async () => {
  const f = await fixture(); try {
    await f.propose('主持人续派', true); await f.dispatch();
    const { line, round } = await f.sent(f.room); await until(() => round.sent && f.fake.agents.get(round.agentId!)?.status === 'idle');
    f.room.append({ event: 'round_checked', line_id: line.id, round: 1, checks: [{ name: 'fact', status: 'passed', detail: 'verified' }], verdict: null, result_path: path.join(line.workdir, 'DELIVERY.md'), report: '完成', elapsed_ms: 0 });
    ok(await f.task('goto', { task: 'T1.2' })); assert.equal(f.service.hostStage(f.room, line.id), 'T1.2');
    if (action === 'restart') f.room.append({ event: 'round_interrupted', line_id: line.id, round: 1, action: '测试中断', elapsed_ms: 0 });
    if (ended) {
      // Dropping a task still leaves its lines for cleanup; dispatch must refuse the ended task.
      ok(await f.task('drop', { task: 'T1', reason: '用户取消' })); assert.equal(f.service.hostStage(f.room, line.id), undefined);
      const rejected = await f.act(action, { line: line.id, round: 1, reason: '再做', note: '再做', brief: f.brief });
      assert.equal(rejected.ok, false); assert.match(rejected.error!, /已经结束/); assert.equal(line.rounds.length, 1);
      return;
    }
    ok(await f.act(action, { line: line.id, round: 1, reason: '补验证', note: '补验证', brief: f.brief }));
    assert.equal(line.rounds.length, 2); assert.equal(line.rounds[1].taskStage, 'T1.2');
    await until(() => line.rounds[1].sent && !!line.rounds[1].agentId && f.fake.agents.get(line.rounds[1].agentId!)?.status === 'idle');
  } finally { f.cleanup(); }
});

test('T1578 hostStage falls back to the line only when the latest round has no stage; explicit host stage wins', async () => {
  const f = await fixture(); try {
    await f.propose('任务一', true); await f.propose('任务二', true); await f.dispatch();
    const { line, round } = await f.sent(f.room); await until(() => round.sent && f.fake.agents.get(round.agentId!)?.status === 'idle');
    ok(await f.task('goto', { task: 'T1.2' })); delete round.taskStage;
    assert.equal(f.service.hostStage(f.room, line.id), 'T1.2');
    round.taskStage = 'T2.1'; assert.equal(f.service.hostStage(f.room, line.id), 'T2.1');
    assert.equal(f.service.hostStage(f.room, 'L999'), undefined);
    round.taskStage = 'T1.1';
    ok(await f.act('rework', { line: line.id, task: 'T2.2', brief: f.brief, note: '明确指定' }));
    assert.equal(line.rounds.at(-1)!.taskStage, 'T2.2');
  } finally { f.cleanup(); }
});

const theme = { colors: new Proxy({}, { get: (_t, k) => k === 'foreground' ? '#111111' : '#ffffff' }) };
function mountCard(view: any, data: any, os: 'web' | 'android' = 'web') {
  const mr = miniReact(), calls: any[] = [];
  function Modal(props: any) { return { type: 'NativeModal', props: { ...props, children: { type: PORTAL, props: { children: props.children } } } }; }
  Modal.Content = (props: any) => ({ type: 'ModalContent', props });
  const actions = { isWritable: () => true, pending: false, error: null, message: null, requests: [], lastSeq: () => view.baseSeq, dismissError() {}, run: async (...args: any[]) => { calls.push(args); return true; } };
  const mod = loadSource('client/room-card.tsx', {
    react: mr.react, 'react/jsx-runtime': mr.jsxRuntime,
    'react-native': { Text: 'Text', View: 'View', Pressable: 'Pressable', Image: 'Image', Platform: { OS: os, select: (o: any) => o[os] ?? o.default }, Keyboard: { metrics: () => null, addListener: () => ({ remove() {} }), dismiss() {} }, BackHandler: { addEventListener: () => ({ remove() {} }) }, useWindowDimensions: () => ({ width: 400, height: 800 }) },
    '@getpaseo/plugin/client/react-native': { Icon: 'Icon', Modal, ScrollView: 'ScrollView', TextInput: 'TextInput' },
  }, {
    'client/rpc.ts': { useRpc: () => async () => { throw Error('Unexpected derived retry'); } }, 'shared/contracts.ts': { retryDerivedRpc: {} },
    'client/api.ts': { useModels: () => ({ data: null }) },
    'client/controller-api.ts': { useControllerActions: () => actions, useControllerOptions: () => ({ data: null }) },
    'client/verified-room.ts': { useVerifiedRoom: () => ({ view, stale: false, connectionMessage: null, connectionSeen: false, isFresh: () => true, refresh: async () => {} }) },
    'client/panel-target.ts': { requestPanelLine() {} }, 'client/provider-png.ts': { PROVIDER_PNG: {} },
    'client/tick.ts': { useSecondTick: () => epoch + 181000, useLiveElapsed: (ms: number) => ms },
  });
  mr.render({ type: mod.RoomCard, props: { item: { data }, host: { id: 'h' }, agentId: view.controller.agentId, workspaceId: 'w', layout: { compact: os === 'android' }, theme, client: { openPanel() {} } } });
  const host = (testID: string) => mr.nodes().find(n => typeof n.type === 'string' && n.props.testID === testID);
  return { mr, calls, host };
}

for(const os of ['web','android'] as const)test(`WP8 ${os} question timeline card uses recommended buttons, live answers and verified action revision`,async()=>{
 const f=await fixture();try{
  await f.propose();ok(await f.service.command({requestId:'ask-ui',roomId:f.room.id,command:'ask',line:null,options:{question:'先做哪件事？',choices:'[{"key":"A","text":"验证"},{"key":"B","text":"实施"}]',recommend:'B',task:'T1'},callerId:null}));
  const data=roomCards(f.room.state,f.room.events).find(c=>c.data.type==='question')!.data,view=f.view(),ui=mountCard(view,data,os);
  assert.match(ui.mr.text(),/Q1 等你拍板 · T1/);assert.match(ui.mr.text(),/先做哪件事？/);assert.equal(ui.mr.text(ui.host('question-Q1-B')),'B. 实施（推荐）');
  await ui.host('question-Q1-A')!.props.onPress();assert.deepEqual(plain(ui.calls[0]),['question-answer',{question:'Q1',key:'A'},view.baseSeq]);
  const answered=mountCard({...view,questions:view.questions!.map(q=>({...q,answer:'A'}))},data,os);assert.match(answered.mr.text(),/已选 A/);assert.equal(answered.host('question-Q1-A')!.props.disabled,true);assert.equal(answered.host('question-Q1-B')!.props.disabled,true);
 }finally{f.cleanup();}
});

for (const os of ['web', 'android'] as const) test(`T1579 ${os} proposed card shows exact title, revision, numbered stages, note and confirm/decline payloads`, async () => {
  const f = await fixture(); try {
    await f.propose(); ok(await f.task('steps', { task: 'T1', steps: '["复核","交付"]', note: '改后说明' }));
    const card = roomCards(f.room.state, f.room.events).find(c => c.data.type === 'task-proposal' && c.data.revision === 2)!;
    const ui = mountCard(f.view(), card.data, os), text = ui.mr.text();
    assert.ok(ui.host('task-proposal-T1-v2')); assert.match(text, /T1 任务/); assert.match(text, /新任务 · 2 个阶段 · 第 2 版 · 待你确认/);
    assert.match(text, /1[.、\s]*复核/); assert.match(text, /2[.、\s]*交付/); assert.match(text, /总控说：改后说明/); assert.match(text, /要改阶段，直接在对话里说/);
    assert.equal(ui.mr.text(ui.host('task-start-T1')), '开始'); assert.equal(ui.mr.text(ui.host('task-decline-T1')), '不建');
    await ui.host('task-start-T1')!.props.onPress(); await ui.host('task-decline-T1')!.props.onPress();
    assert.deepEqual(plain(ui.calls.map(c => c.slice(0, 2))), [['task', { op: 'confirm', task: 'T1', revision: 2 }], ['task', { op: 'decline', task: 'T1' }]]);
    assert.ok(ui.calls.every(c => c[2] === f.view().baseSeq));
    const first = mountCard({ ...f.view(), tasks: undefined }, { ...card.data, revision: 1, text: '' }, os);
    assert.match(first.mr.text(), /新任务 · 2 个阶段 · 待你确认/); assert.doesNotMatch(first.mr.text(), /第 1 版/);
    assert.doesNotMatch(first.mr.text(), /总控说：/);
  } finally { f.cleanup(); }
});

for (const [status, tag] of [['superseded', '已被第 2 版替换'], ['confirmed', '已确认'], ['declined', '未建'], ['dropped', '已放弃']]) test(`T1580 proposal ${status} collapses to a single summary with exact tag and no actions`, async () => {
  const f = await fixture(); try {
    await f.propose(); const data = roomCards(f.room.state, f.room.events).find(c => c.data.type === 'task-proposal')!.data;
    const ui = mountCard({ ...f.view(), tasks: undefined }, { ...data, status, active: false });
    assert.ok(ui.host('task-proposal-T1-v1')); assert.equal(ui.mr.text(ui.host('task-proposal-tag-T1-v1')), tag);
    assert.match(ui.mr.text(), /T1 任务 · 第 1 版 · 3 个阶段/);
    assert.equal(ui.host('task-start-T1'), undefined); assert.equal(ui.host('task-decline-T1'), undefined);
    assert.doesNotMatch(ui.mr.text(), /总控说：|要改阶段/);
  } finally { f.cleanup(); }
});

test('T1581 task divider uses local occurredAt time and completion shows exact duration and unvisited stage labels', async () => {
  const f = await ledger(); try {
    f.propose(1); f.confirm(1); f.enter('T1.2', 121000);
    f.apply({ event: 'task_done', task_id: 'T1', actor: 'controller', skip_rest: true, command_id: 'done', request_id: null }, 181000);
    const cards = roomCards(f.state, f.events), time = (s: string) => { const d = new Date(s); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    const lines = cards.filter(c => c.data.type === 'task-line'); assert.ok(lines.length >= 1);
    for (const c of lines) { const ui = mountCard(f.view(), c.data); assert.equal(ui.mr.text(ui.host('task-line-T1')), `${time(c.data.occurredAt)} · ${c.data.title}`); }
    const done = cards.find(c => c.data.type === 'task-done')!;
    const ui = mountCard(f.view(), done.data); assert.ok(ui.host('task-done-T1')); assert.match(ui.mr.text(), /T1 任务 1 · 完成/);
    assert.ok(ui.mr.text().includes(`3 个阶段 · ${time(at(1000))} 开始 · 用时 3 分`));
    assert.equal(ui.mr.text(ui.host('task-done-stage-T1.1')), '设计 2 分');
    assert.equal(ui.mr.text(ui.host('task-done-stage-T1.2')), '实施 1 分');
    assert.equal(ui.mr.text(ui.host('task-done-stage-T1.3')), '验证 · 未做');
  } finally { f.cleanup(); }
});

for (const mode of ['dispatch-running', 'dispatch-settled', 'dispatch-failed', 'dispatch-unknown', 'dispatch-aborted', 'delivery']) test(`T1582 ${mode} renders a stage tag while old cards omit it`, async () => {
  const f = await fixture(); try {
    await f.propose('派活显示', true); await f.dispatch('T1.2'); const { line, round } = await f.sent(f.room); await until(() => round.sent);
    f.room.append({ event: 'round_checked', line_id: line.id, round: 1, checks: [{ name: 'a', status: 'passed', detail: '' }], verdict: null, result_path: path.join(line.workdir, 'DELIVERY.md'), report: '交付摘要', elapsed_ms: 100 });
    const cards = roomCards(f.room.state, f.room.events).filter(c => ['dispatch', 'delivery'].includes(c.data.type)); assert.equal(cards.length, 2);
    const card = cards.find(c => c.data.type === (mode === 'delivery' ? 'delivery' : 'dispatch'))!, view = f.view();
    if (mode === 'dispatch-running') { view.lines[0].rounds[0].phase = 'running'; view.lines[0].rounds[0].checks = null; view.lines[0].rounds[0].label = '运行中'; }
    if (['dispatch-failed', 'dispatch-unknown', 'dispatch-aborted'].includes(mode)) {
      const r = view.lines[0].rounds[0], outcome = mode === 'dispatch-failed' ? 'failed' : mode === 'dispatch-unknown' ? 'unknown' : 'aborted';
      r.phase = outcome === 'failed' ? 'error' : outcome === 'unknown' ? 'dispatching' : 'stopped'; r.sent = false; r.checks = null;
      r.dispatchUnknown = outcome === 'unknown' ? '回执未核实' : null; r.aborted = outcome === 'aborted' ? '主持人取消' : null;
      r.dispatch = { ...r.dispatch!, outcome };
    }
    const ui = mountCard(view, card.data); assert.ok(ui.host('stage-tag-L1-1'), mode + ': stage tag missing'); assert.ok(ui.mr.text(ui.host('stage-tag-L1-1')).includes('T1 · 第 2 阶段'));
    const old = mountCard(view, { ...card.data, stageLabel: undefined }); assert.equal(old.host('stage-tag-L1-1'), undefined);
    assert.doesNotMatch(old.mr.text(), /这张卡片没能显示/);
  } finally { f.cleanup(); }
});

test('T1583 public entry labels rename to task desk, preserve /room and rooms page, and remove sidebar and new-kind switch', () => {
  const index = source('index.client.tsx');
  for (const label of ['任务台 +', '新建任务台', '打开任务台面板', '任务台列表', '任务台设置']) assert.ok(index.includes(label), label);
  assert.match(index, /addWorkspacePanel\(\{[^\n]*title:\s*['"]任务台['"]/); assert.match(index, /任务台 · \$\{count\} 件等你/);
  assert.doesNotMatch(index, /(?:label|title|description):\s*['"`][^'"`\n]*讨论室/);
  assert.doesNotMatch(index, /\.addSidebarItem\s*\(/); assert.match(index, /addScreen\(client,\s*['"]rooms['"]/); assert.match(index, /name:\s*['"]room['"]/);
  const app = source('client/app.tsx'), newRoom = app.slice(app.indexOf('function NewRoomKind'));
  assert.ok(newRoom.includes('NewController')); assert.doesNotMatch(newRoom, /new-room-kind|多方讨论|<Seg\b/);
  assert.match(app, /RoomPage|RoomScreen|RoomView/);
  for (const name of ['client/controller-panel.tsx', 'client/controller-room.tsx']) assert.match(source(name), /任务台/);
  // The client derives its action union from contracts; check assignability instead of requiring a duplicated literal.
  const action: Parameters<ReturnType<typeof useControllerActions>['run']>[0] = 'task'; assert.equal(action, 'task');
});

test('T1586 actual entry registration removes sidebar, keeps rooms, and live zero retains the server task count label', async () => {
  const ts = createRequire(import.meta.url)('typescript'), buttons = strictButtons(), specs = new Map<string, any[]>();
  const state = { count: 0 as number | null,rows:0 }, timers: (() => void)[] = [], jsx = (type: unknown, props: unknown) => ({ type, props }), exports: any = {};
  const client: any = { rpc: async () => ({ entries: [{ agentId: 'a1', workspaceId: 'w1', roomId: 'r1', role: 'controller', controllerAgentId: 'a1', controllerWorkspaceId: 'w1', label: '任务台 · 2 个任务进行中', attentionCount: 0 }], workspaces: [{ id: 'w1' }] }), paseo: { workspaces: { list: async () => [] } }, addComposerPill: buttons.addComposerPill, addHeaderButton: buttons.addHeaderButton };
  for (const name of ['SlashCommand', 'Surface', 'Screen', 'SettingsScreen', 'CommandCenterItem', 'SidebarItem', 'WorkspacePanel', 'TimelineRenderer', 'TimelineTransformer']) client['add' + name] = (...args: any[]) => { const list = specs.get(name) ?? []; list.push(args[0]); specs.set(name, list); return () => {}; };
  const imports: Record<string, unknown> = {
    './client/cache-scope.tsx': { withCacheScope: (c: unknown) => c },
    './shared/core/backend-connection.ts': { createHostProbe: () => ({ refresh: async () => {}, tick() {}, status: 'ok' }), connectionExplanation: () => null },
    './client/verified-room.ts': { controllerStateFor: () => ({observed:false,popoverCount:state.rows}), connectionStateFor: () => null, roomAttentionFor: () => state.count },
    './shared/version.ts': { CONTRACT_VERSION: 11 }, './shared/contracts.ts': {}, './shared/core/opening-display.ts': {}, './shared/core/notification-display.ts': {}, './client/panel-target.ts': {},
    'react-native': { Text: 'Text', View: 'View', Dimensions: { get:()=>({width:1440}),addEventListener:()=>({remove(){}}) } }, '@getpaseo/plugin/client/react-native': { Icon: 'Icon' }, zod: createRequire(import.meta.url)('zod'), 'react/jsx-runtime': { jsx, jsxs: jsx },
  };
  for (const name of ['attention-popover','app', 'controller-panel', 'room-card', 'controller-create', 'controller-settings', 'opening-card', 'notification-card', 'controller-takeover', 'controller-select']) imports['./client/' + name + '.tsx'] = {};
  vm.runInNewContext(ts.transpileModule(source('index.client.tsx'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText, { exports, require: (id: string) => { assert.ok(id in imports, id); return imports[id]; }, Date, console, setTimeout: () => 1, setInterval: (f: () => void) => { timers.push(f); return timers.length; }, clearTimeout() {}, clearInterval() {} });
  const dispose = exports.default(client);
  try {
    for (let i = 0; i < 30; i++) await Promise.resolve();
    assert.equal(specs.get('SidebarItem'), undefined);
    assert.equal(specs.get('Screen')!.find(s => s.id === 'rooms').title, '任务台');
    assert.equal(specs.get('WorkspacePanel')![0].title, '任务台');
    assert.equal(specs.get('SettingsScreen')![0].title, '任务台设置');
    assert.deepEqual(specs.get('CommandCenterItem')!.map(s => s.title), ['新建任务台', '打开任务台面板', '任务台列表']);
    assert.equal(specs.get('SlashCommand')![0].name, 'room'); assert.doesNotMatch(specs.get('SlashCommand')![0].description, /讨论室/);
    const header = buttons.live().find(b => b.placement === 'header')!;
    assert.equal(header.button.title, '新建任务台'); assert.equal(header.button.label, '任务台 +');
    assert.equal(header.button.behavior.kind,'menu');assert.deepEqual(Array.from(header.button.behavior.items,(i:any)=>i.title),['使用已有对话','新建对话']);
    const pill = () => buttons.live().find(b => b.placement === 'composer')!;
    pill().button.icon({ context: 'agent', host: { id: 'h' }, agentId: 'a1', workspaceId: 'w1', layout: { compact: false }, size: 14, color: 'gray', theme: { colors: { statusWarning: 'yellow', surface0: 'white' } } });
    const tick = () => timers.forEach(f => f());
    tick(); assert.equal(composerText(pill().button), '任务台 · 2 个任务进行中');
    state.count = 3; tick(); assert.equal(composerText(pill().button), '任务台 · 3 件等你');
    state.count = 0; tick(); assert.equal(composerText(pill().button), '任务台 · 2 个任务进行中');
    state.count = null; tick(); assert.equal(composerText(pill().button), '任务台 · 2 个任务进行中');
    state.count=0;state.rows=1;tick();assert.equal(pill().button.behavior.kind,'popover','A01 uncounted attention still has a row');
    state.count=1;state.rows=0;tick();assert.equal(pill().button.behavior.kind,'action','A01 error count without a listed item opens task desk');
  } finally { dispose(); }
});

test('T1584 old notification and opening envelopes still round-trip unchanged', () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const notification = `【讨论室通知 · ${id}】\n{"title":"旧通知","summary":"摘要"}\n【通知全文】\n正文`;
  assert.deepEqual(readNotificationDisplay(notification), { roomId: id, title: '旧通知', summary: '摘要', fullText: '正文' });
  assert.ok(notificationEnvelope(id, [{ kind: 'system', text: '正文' }], '正文').startsWith(`【讨论室通知 · ${id}】`));
  assert.deepEqual(readOpeningDisplay(`【讨论室开场说明 · ${id}】\n旧开场\n【开场说明结束】\n\n后续消息`), { roomId: id, instructions: '旧开场', message: '后续消息' });
  assert.equal(openingEnvelope(id, '旧开场'), `【讨论室开场说明 · ${id}】\n旧开场\n【开场说明结束】`);
});

for (const surface of ['panel', 'page']) for (const archive of [false, true]) test(`T1585 ${surface} finish defaults unchecked and sends archive=${archive} after the selected checkbox state`, async () => {
  const panel = panelHarness();
  try {
    const ui = surface === 'panel' ? panel : controllerRoomHarness(panel.view), calls: any[] = [];
    ui.actions.run = async (...args: any[]) => { calls.push(args); return true; };
    const menu = ui.nodes().find(n => n.type === 'MenuButton' && n.props.items.some((i: any) => i.id === (surface === 'panel' ? 'finish' : 'finish-controller')))!;
    const item = menu.props.items.find((i: any) => i.id === (surface === 'panel' ? 'finish' : 'finish-controller'));
    assert.equal(item.label, '结束任务台'); item.onPress(); ui.render();
    assert.ok(ui.find('Sheet', p => p.open && p.title === '结束任务台'));
    const check = ui.find('Check', p => p.label === '同时归档这个对话'); assert.ok(check); assert.equal(check.props.testID, 'finish-archive'); assert.equal(check.props.on, false);
    for (const pattern of [/派活|回合/, /按设置/, /子智能体/, /普通对话/, /任务记录/, /只读/]) assert.match(ui.text(), pattern);
    if (archive) { check.props.onPress(); ui.render(); assert.equal(ui.find('Check', p => p.label === '同时归档这个对话')!.props.on, true); }
    const sheet = ui.find('Sheet', p => p.open && p.title === '结束任务台')!;
    if (surface === 'page') {
      const buttons: any[] = []; const walk = (n: any) => { if (Array.isArray(n)) return n.forEach(walk); if (!n || typeof n !== 'object') return; if (n.type === 'Button') buttons.push(n); walk(n.props?.children); }; walk(sheet.props.footer);
      buttons.find(n => n.props.testID === 'controller-confirm-submit')!.props.onPress();
    } else ui.find('Button', p => p.label === '确认')!.props.onPress();
    await Promise.resolve(); assert.equal(calls.length, 1); assert.equal(calls[0][0], 'finish'); assert.deepEqual(plain(calls[0][1]), { archive });
  } finally { panel.dispose(); }
});

for (const revision of [1, 2]) test(`T1587 panel task attention revision ${revision} renders and confirms the exact task revision`, async () => {
  const f = await fixture(), h = panelHarness();
  try {
    await f.propose('面板确认');
    if (revision === 2) ok(await f.task('steps', { task: 'T1', steps: '["改后设计","改后验证"]' }));
    Object.assign(h.view, f.view()); const calls: any[] = [];
    h.actions.run = async (...args: any[]) => { calls.push(args); return true; }; h.render();
    const row = h.nodes().find(n => n.props.testID === `wait-task-T1-v${revision}`); assert.ok(row);
    assert.match(h.text(), /T1 面板确认/);
    assert.ok(h.text().includes(revision === 1 ? '新任务 · 3 个阶段 · 待你确认' : '第 2 版 · 2 个阶段 · 待你确认'));
    const button = h.find('Button', p => p.label === '确认'); assert.ok(button); await button.props.onPress();
    assert.deepEqual(plain(calls[0].slice(0, 2)), ['task', { op: 'confirm', task: 'T1', revision }]);
  } finally { h.dispose(); f.cleanup(); }
});

for (const status of ['confirmed', 'superseded', 'declined', 'dropped']) test(`T1588 live task status ${status} folds a stale proposed card without actionable buttons`, async () => {
  const f = await fixture(); try {
    await f.propose(); const old = roomCards(f.room.state, f.room.events).find(c => c.data.type === 'task-proposal')!.data;
    assert.equal(old.status, 'proposed');
    if (status === 'confirmed') ok(await f.act('task', { op: 'confirm', task: 'T1', revision: 1 }));
    if (status === 'superseded') ok(await f.task('steps', { task: 'T1', steps: '["新阶段"]' }));
    if (status === 'declined') ok(await f.act('task', { op: 'decline', task: 'T1' }));
    if (status === 'dropped') ok(await f.task('drop', { task: 'T1', reason: '不再需要' }));
    const ui = mountCard(f.view(), old), labels: Record<string, string> = { confirmed: '已确认', superseded: '已被第 2 版替换', declined: '未建', dropped: '已放弃' };
    assert.equal(ui.mr.text(ui.host('task-proposal-tag-T1-v1')), labels[status]);
    assert.equal(ui.host('task-start-T1'), undefined); assert.equal(ui.host('task-decline-T1'), undefined);
  } finally { f.cleanup(); }
});

for (const title of ['', '!!!']) test(`T1589 takeover fallback name is task desk for title ${JSON.stringify(title)}`, () => {
  const mr = miniReact(), mod = loadSource('client/controller-takeover.tsx', { react: mr.react, 'react/jsx-runtime': mr.jsxRuntime, 'react-native': { Text: 'Text', View: 'View' } }, {
    'client/controller-api.ts': { useControllerCreate: () => async () => ({ ok: true }) }, 'client/rpc.ts': { useRpc: () => async () => ({}) }, 'client/panel-target.ts': {}, 'shared/contracts.ts': {},
    'client/ui.tsx': { usePalette: () => ({ t: {}, body: {}, row: {}, strong: {}, small: {} }), Button: 'Button', Check: 'Check', Field: 'Field', PaletteProvider: 'PaletteProvider', PopoverHost: 'PopoverHost', Sheet: 'Sheet' },
  });
  mr.render({ type: mod.ControllerTakeover, props: { theme, layout: { compact: false }, host: { id: 'h' }, client: {}, input: { agent: { id: 'a', title, provider: 'claude', currentModeId: 'bypassPermissions' }, workspace: { id: 'w', directory: 'D:/project' } } } });
  const field = mr.nodes().find(n => n.type === 'Field' && n.props.accessibilityLabel === '房间简称'); assert.ok(field); assert.equal(field.props.value, '任务台');
});

for (const ctx of ['tier', 'new']) test(`T1590 task desk ${ctx} configuration ACP explanation uses the new product name`, () => {
  const mr = miniReact(), mod = loadSource('client/cfg-sheet.tsx', { react: mr.react, 'react/jsx-runtime': mr.jsxRuntime, 'react-native': { Text: 'Text', View: 'View', Pressable: 'Pressable' }, '@getpaseo/plugin/client/react-native': { Icon: 'Icon' } }, {
    'client/api.ts': { useModels: () => ({ data: null }) }, 'client/controller-api.ts': { useControllerOptions: () => ({ data: null }) },
    'client/ui.tsx': { usePalette: () => ({ t: {}, body: {}, small: {}, strong: {} }), Button: 'Button', Seg: 'Seg', Sheet: 'Sheet', Tile: 'Tile' },
  });
  mr.render({ type: mod.SessionConfigSheet, props: { open: true, ctx, provider: 'claude', pick: { model: null, thinking: null, mode: 'bypassPermissions' }, onPick() {}, onDone() {}, onClose() {}, caps: { providers: { claude: { label: 'Claude', acp: true } }, entries: [{ provider: 'claude', mode: 'bypassPermissions', label: 'Claude · bypass', write: 'write' }] } } });
  assert.match(mr.text(), /ACP 通道/); assert.doesNotMatch(mr.text(), /讨论室/);
});

for (const [archive, archiveImplementation] of [[false, true], [true, true], [false, false]]) test(`T1591 finish archive=${archive}, implementation setting=${archiveImplementation} preserves readonly task records and follows separate archive choices`, async () => {
  const f = await fixture(); try {
    const prefs = readSessionPreferences(); ok(writeSessionPreferences({ ...prefs.values, archive: { ...prefs.values.archive, implementation: archiveImplementation } }, prefs.prefsVersion));
    await f.propose('结束后保留', true); await f.dispatch(); const { round } = await f.sent(f.room);
    await until(() => round.sent && f.fake.agents.get(round.agentId!)?.status === 'idle');
    const before = structuredClone(f.room.state.controller!.tasks), controller = f.room.state.controller!.agentId!;
    ok(await f.act('finish', { archive }));
    assert.ok(f.room.state.closed); assert.deepEqual(f.room.state.controller!.tasks, before);
    assert.equal(!!f.fake.agents.get(controller)!.archivedAt, archive);
    assert.equal(!!f.fake.agents.get(round.agentId!)!.archivedAt, archiveImplementation);
    assert.equal(f.view().closed, true); assert.equal(f.view().tasks!.length, 1);
    const mutate = await f.act('task', { op: 'rename', task: 'T1', title: '不得改写' }); assert.equal(mutate.ok, false);
    assert.deepEqual(f.room.state.controller!.tasks, before);
  } finally { f.cleanup(); }
});

// Astra pre-deploy review fixes (R04, R07).
for (const batch of [false, true]) test(`T1660 approval ${batch ? 'batch' : 'single'} card rows carry their task stage tag; rows without one render as before`, async () => {
  const f = await fixture(); try {
    await f.propose('待批', true);
    (await f.service.tierSettings())!.find(t => t.alias === '照做' || t.name === '照做')!.approval = true;
    (f.service as any).kickRound = () => {};
    ok(await f.dispatch('T1.1')); if (batch) ok(await f.dispatch('T1.2'));
    const card = roomCards(f.room.state, f.room.events).find(c => c.data.type === 'dispatch')!, rows = card.data.rows!;
    assert.equal(rows.length, batch ? 2 : 1);
    const ui = mountCard(f.view(), card.data);
    for (const [i, row] of rows.entries()) { const tag = ui.host(`stage-tag-row-${row.id}`); assert.ok(tag, 'row tag'); assert.ok(ui.mr.text(tag).includes(`T1 · 第 ${i + 1} 阶段`)); }
    const old = mountCard(f.view(), { ...card.data, rows: rows.map(r => ({ ...r, stageLabel: undefined })) });
    for (const row of rows) assert.equal(old.host(`stage-tag-row-${row.id}`), undefined);
    assert.doesNotMatch(old.mr.text(), /T1 · 第/);
  } finally { f.cleanup(); }
});

function mountOpening(data: any) {
  const mr = miniReact();
  function Modal(props: any) { return { type: 'NativeModal', props: { ...props, children: { type: PORTAL, props: { children: props.children } } } }; }
  Modal.Content = (props: any) => ({ type: 'ModalContent', props });
  const mod = loadSource('client/opening-card.tsx', {
    react: mr.react, 'react/jsx-runtime': mr.jsxRuntime,
    'react-native': { Text: 'Text', View: 'View', Pressable: 'Pressable', Image: 'Image', Platform: { OS: 'web', select: (o: any) => o.web ?? o.default }, Keyboard: { metrics: () => null, addListener: () => ({ remove() {} }), dismiss() {} }, BackHandler: { addEventListener: () => ({ remove() {} }) }, useWindowDimensions: () => ({ width: 400, height: 800 }) },
    '@getpaseo/plugin/client/react-native': { Icon: 'Icon', Modal, ScrollView: 'ScrollView', TextInput: 'TextInput' },
  }, {});
  mr.render({ type: mod.OpeningCard, props: { item: { data }, layout: { compact: false }, theme } });
  return mr;
}
test('T1661 a 任务台 opening is one line 已接入任务台 · 查看说明; the host\'s own words stay; older openings keep their wording', () => {
  const tasks = source('templates/roles/controller-tasks.md'), old = source('templates/roles/controller.md');
  for (const message of ['', '请按开场说明等待主持人的任务。', '你已接管本房间的总控，请按开场说明等待主持人的任务。']) {
    const text = mountOpening({ roomId: 'r', instructions: tasks, message }).text();
    assert.match(text, /已接入任务台/); assert.match(text, /查看说明/);
    assert.doesNotMatch(text, /总控已就位|房间说明已交给总控|查看开场说明|请按开场说明/);
  }
  const own = mountOpening({ roomId: 'r', instructions: tasks, message: '先看看登录页' }).text();
  assert.match(own, /先看看登录页/); assert.match(own, /已接入任务台/);
  for (const [message, first] of [['', '总控已就位，等待你的任务。'], ['请按开场说明等待主持人的任务。', '请按开场说明等待主持人的任务。']]) {
    const text = mountOpening({ roomId: 'r', instructions: old, message }).text();
    assert.ok(text.includes(first)); assert.match(text, /房间说明已交给总控/); assert.match(text, /查看开场说明/); assert.doesNotMatch(text, /已接入任务台/);
  }
});
