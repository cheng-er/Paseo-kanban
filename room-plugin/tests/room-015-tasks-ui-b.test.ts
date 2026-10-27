import test from 'node:test';
import assert from 'node:assert/strict';
import { taskBoardRuntime } from './helpers/task-board-harness.ts';
import { panelHarness } from './helpers/panel-harness.ts';
import { controllerRoomHarness } from './helpers/controller-room-harness.ts';
import { flushHooks } from './helpers/hook-runtime.ts';
import { newControllerRules } from '../shared/core/controller.ts';
import { fmtSpan } from '../shared/core/tasks.ts';
import { PLUGIN_VERSION } from '../shared/version.ts';
import type { ControllerView, TaskView, TaskStageView, TaskStats } from '../shared/core/controller-view.ts';

const now = Date.parse('2026-10-16T08:30:00.000Z');
const iso = (minutes: number) => new Date(now + minutes * 60000).toISOString();
const localTime = (at: string) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const lineWorker = { kind: 'line' as const, lineId: 'L2', round: 2, provider: 'codex', model: 'sol', label: '运行中', phase: 'running', agentId: 'worker' };

function task(n = 3, patch: Partial<TaskView> = {}): TaskView {
  const stages: TaskStageView[] = ['设计', '实施', '实测', '收尾'].map((name, i) => ({
    id: `T${n}.${i + 1}`, name, added: false, state: i === 0 ? 'done' : i === 1 ? 'current' : i === 2 ? 'todo' : 'skipped',
    enteredAt: i < 2 ? iso(i === 0 ? -30 : -20) : null, endedAt: i === 0 ? iso(-20) : null,
    spentMs: i === 0 ? 600000 : i === 1 ? 1200000 : 0, visitMs: i === 1 ? 1200000 : 0, quietMs: i === 1 ? 1200000 : 0, stuck: false,
    worker: i === 0 ? { kind: 'controller' } : i === 1 ? { ...lineWorker } : null, lineIds: i === 1 ? ['L2', 'L10'] : [],
  }));
  return { id: `T${n}`, n, title: `任务 ${n}`, status: 'active', revision: 2, note: '按阶段执行', reason: null, proposedAt: iso(-31), confirmedAt: iso(-30), endedAt: null, current: `T${n}.2`, currentIndex: 1, totalMs: 1800000, stuck: false, stages, unregistered: [], ...patch };
}
function view(tasks: TaskView[] = [task()], stats?: Partial<TaskStats>): ControllerView {
  return {
    kind: 'controller', roomId: 'task-ui-b', shortName: '测试房间', projectDir: 'D:/project', recordDir: 'D:/records', baseSeq: 10, significantSeq: 10, closed: false,
    health: { phase: 'ready', ready: true, text: 'ready', error: null }, controller: { agentId: 'controller', provider: 'claude', workspaceId: 'workspace', archived: false, setupError: null, status: 'running', pendingCount: 0 },
    rules: newControllerRules(), rulesSeq: 0, lines: [], conversation: [], notices: [], pending: [], attention: [], attentionCount: 0, executionPlan: null, stageReady: false,
    tasks, taskStats: { active: tasks.filter(t => t.status === 'active').length, proposed: tasks.filter(t => t.status === 'proposed').length, stuck: tasks.filter(t => t.stuck).length, finished: tasks.filter(t => ['done', 'dropped'].includes(t.status)).length, controllerDoing: [], ...stats },
  };
}
function mount(v = view(), extra: Record<string, unknown> = {}, component = 'TaskBoard') {
  const { mr, mod } = taskBoardRuntime(), calls: any[] = [], lineCalls: string[] = [];
  let result = true, selected:string|undefined;
  const props:any = {onOpenTask:(id:string)=>{selected=id;},onBack:()=>{selected=undefined;}, view: v, now, disabled: false, run: async (...args: any[]) => { calls.push(args); return result; }, renderLine: (id: string) => { lineCalls.push(id); return { type: 'View', props: { testID: 'rendered-' + id, children: { type: 'Text', props: { children: id } } } }; }, ...extra };
  const render = () => mr.render({ type: mod[selected?'TaskDetail':component], props:{...props,...(selected?{taskId:selected}:{})} });
  const get = (id: string) => mr.nodes().find(n => typeof n.type === 'string' && n.props.testID === id);
  const need = (id: string) => { const n = get(id); assert.ok(n, 'missing ' + id); return n; };
  const click = async (id: string) => { const n = pressTarget(need(id)); assert.notEqual(n.props.disabled, true, id + ' disabled'); await n.props.onPress();await flushHooks();if(/^task-(goto-T|done-submit|rename-submit|drop-submit)/.test(id))await new Promise(resolve=>setTimeout(resolve,520));render(); };
  const change = (id: string, value: string) => { need(id).props.onChangeText(value); render(); };
  const menu = (id = 'T3') => {if(!selected&&component==='TaskBoard'){selected=id;render();}const n = mr.nodes().find(n => n.type === 'MenuButton' && n.props.a11yLabel === id + ' 更多'); assert.ok(n, id + ' menu'); return n; };
  const choose = (id: string, taskId = 'T3') => { const item = menu(taskId).props.items.find((i: any) => i.id === id); assert.ok(item, id); assert.notEqual(item.disabled, true); item.onPress(); render(); };
  render();
  return { mr, props, calls, lineCalls, render, get, need, click, change, menu, choose, text: (id?: string) => mr.text(id ? need(id) : undefined), fail: () => { result = false; } };
}
function allNodes(root: any): any[] { const out: any[] = []; const walk = (n: any) => { if (Array.isArray(n)) { n.forEach(walk); return; } if (!n || typeof n !== 'object') return; out.push(n); walk('out' in n ? n.out : n.props?.children); }; walk(root); return out; }
function textOf(root: any): string {
  if (Array.isArray(root)) return root.map(textOf).join('');
  if (typeof root === 'string' || typeof root === 'number') return String(root);
  if (!root || typeof root !== 'object') return '';
  return textOf('out' in root ? root.out : root.props?.children);
}
function byId(h: { nodes(): any[] }, id: string) { const n = h.nodes().find(n => n.props.testID === id); assert.ok(n, 'missing ' + id); return n; }
function absent(h: { nodes(): any[] }, ...ids: string[]) { for (const id of ids) assert.equal(h.nodes().some(n => n.props.testID === id), false, id + ' must be absent'); }
function color(n: any) { return Object.assign({}, ...[n.props.style].flat().filter(Boolean)).color; }
function pressTarget(root: any) { const n = allNodes(root).find(n => typeof n.props?.onPress === 'function'); assert.ok(n, 'pressable descendant of ' + root.props.testID); return n; }
function gated(h: { nodes(): any[] }, node: any) { return node.props.disabled === true || h.nodes().some(n => n.type === 'BusinessGate' && n.props.disabled && allNodes(n).includes(node)); }
function textParts(root: any) { return allNodes(root).filter(n => n.type === 'Text').map(n => textOf(n)); }

test('T1600 summary uses task facts and colors only host waits and stalls',()=>{
 const t=task();t.stages[1].stuck=true;const v=view([t]);v.attentionCount=2;const h=mount(v,{},'TaskStatsLine');assert.match(h.text(),/1 个任务在做/);assert.match(h.text(),/2 件等你/);assert.match(h.text(),/1 个卡住/);assert.equal(color(allNodes(h.need('task-stats')).find(n=>n.type==='Text'&&textOf(n).includes('2 件等你')&&color(n)==='warn')),'warn');
});
for(const count of [0,1,2])test('T1601 summary reflects '+count+' active tasks',()=>{const h=mount(view(Array.from({length:count},(_,i)=>task(i+1))),{},'TaskStatsLine');assert.match(h.text(),count?new RegExp(count+' 个任务在做'):/还没有任务/);});

test('T1602 active rows use numeric order, active count, total time and one bar segment per stage', () => {
  const h = mount(view([task(10), task(5, { status: 'proposed' }), task(3), task(2, { totalMs: 59999 }), task(1, { totalMs: 60000 })]));
  assert.equal(textOf(h.need('tasks-head')), '进行中 4');
  assert.match(h.text('task-row-T3'),/第 2\/4 段/);assert.equal(h.get('task-total-T3'),undefined);
  assert.equal(h.get('task-row-T5'), undefined);
  assert.deepEqual(allNodes(h.need('task-bar-T3')).filter(n => /^task-bar-T3-\d+$/.test(n.props.testID ?? '')).map(n => n.props.testID), [0, 1, 2, 3].map(i => 'task-bar-T3-' + i));
  assert.deepEqual(h.mr.nodes().filter(n => /^task-row-T\d+$/.test(n.props.testID ?? '')).map(n => n.props.testID), ['task-row-T1', 'task-row-T2', 'task-row-T3', 'task-row-T10']);
});
for (const [kind, stuck, expected] of [['line', false, 'T3.2 实施 · Codex 运行中'], ['controller', false, 'T3.2 实测 · 总控在做 20 分'], ['line', true, 'T3.2 实测 · 已 20 分 没推进'], ['controller', true, 'T3.2 实测 · 已 20 分 没推进']] as const) test(`T1603 ${kind} stuck=${stuck} status priority and warning`, () => {
  const t = task(); Object.assign(t.stages[1], { name: kind === 'line' && !stuck ? '实施' : '实测', worker: kind === 'line' ? lineWorker : { kind }, stuck });
  const h = mount(view([t])); assert.equal(h.text('task-status-T3'), expected);
  if (stuck) assert.equal(color(h.need('task-status-T3')), 'warn');
});
test('T1604 row toggles stages, all four marks, added tag, worker and time cells', async () => {
  const t = task(); t.stages[2].added = true;
  const h = mount(view([t])); assert.equal(h.get('task-stages-T3'), undefined); await h.click('task-row-T3');
  assert.ok(h.get('task-stages-T3'));
  for (const [i, label] of ['已完成', '进行中', '未开始', '跳过'].entries()) assert.equal(h.need(`task-stage-mark-T3.${i + 1}`).props.accessibilityLabel, label);
  assert.equal(h.text('task-stage-added-T3.3'), '新加');
  assert.equal(h.text('task-stage-who-T3.1'), '总控'); assert.equal(h.text('task-stage-who-T3.2'), 'Codex · L2');
  assert.equal(h.text('task-stage-time-T3.1'), '10 分'); assert.equal(h.text('task-stage-time-T3.2'), '运行中 20 分');
  for (const id of ['T3.3']) { assert.equal(h.get('task-stage-who-' + id) ? h.text('task-stage-who-' + id) : '', ''); assert.equal(h.get('task-stage-time-' + id) ? h.text('task-stage-time-' + id) : '', ''); }
  await h.click('task-detail-back'); assert.equal(h.get('task-stages-T3'), undefined);
});
for (const stuck of [false, true]) test(`T1605 current controller stage uses elapsed duration, stuck=${stuck}`, async () => {
  const t = task(); Object.assign(t.stages[1], { worker: { kind: 'controller' }, stuck });
  const h = mount(view([t])); await h.click('task-row-T3');
  assert.equal(h.text('task-stage-time-T3.2'), stuck ? '卡住 20 分' : '总控在做 20 分'); if (stuck) assert.equal(color(h.need('task-stage-time-T3.2')), 'warn');
});
test('T1606 renderLine IDs stay ordered under their own stage and unregistered count uses earliest local time', async () => {
  const t = task(); t.stages[0].lineIds = ['L1'];
  t.unregistered = [
    { callId: 'late', title: '后开', at: iso(-2), stageId: 'T3.2' }, { callId: 'early', title: '先开', at: iso(-5), stageId: 'T3.2' },
    { callId: 'other', title: '其他阶段', at: iso(-20), stageId: 'T3.1' }, { callId: 'none', title: '未归属', at: iso(-30), stageId: null },
  ];
  const h = mount(view([t])); h.lineCalls.length = 0; await h.click('task-row-T3');
  assert.deepEqual(h.lineCalls, ['L1', 'L2', 'L10']);
  // A stage row and the lines beneath it share the smallest enclosing stage group.
  for (const [stage, ids] of [['T3.1', ['L1']], ['T3.2', ['L2', 'L10']], ['T3.3', []]] as const) {
    const stageNode = h.need('task-stage-' + stage);
    const group = h.mr.nodes().find(n => n.type === 'View' && Array.isArray(n.props.children) && n.props.children.includes(stageNode)); assert.ok(group);
    const own = allNodes(group).filter(n => n.props.testID?.startsWith('rendered-')).map(n => n.props.testID.slice(9));
    assert.deepEqual(own, ids);
  }
  assert.equal(h.text('task-unregistered-T3.2'), `${localTime(iso(-5))} 总控自己开了 2 个子智能体，没经任务台派出，未登记`);
  assert.ok(allNodes(h.need('task-unregistered-T3.2')).some(n => n.type === 'Icon' && n.props.color === 'warn' || n.type === 'Text' && color(n) === 'warn')); assert.equal(h.get('task-unregistered-T3.3'), undefined);
});
test('T1607 externally managed task open calls onOpenTask instead of inline expansion', async () => {
  const opened: string[] = [], h = mount(view(), { openTaskId: null, onOpenTask: (id: string) => opened.push(id) });
  await h.click('task-row-T3'); assert.deepEqual(opened, ['T3']); assert.equal(h.get('task-stages-T3'), undefined);
});

test('T1608 task menu has the four specified IDs and labels', () => {
  assert.deepEqual(plain(mount().menu().props.items.map((i: any) => [i.id, i.label])), [['goto', '跳到阶段…'], ['done', '标为完成'], ['rename', '改名'], ['drop', '放弃任务…']]);
});
for (const reason of ['', '  回到验证  ']) test(`T1609 goto excludes current stage and submits trimmed optional reason ${JSON.stringify(reason)}`, async () => {
  const h = mount(); h.choose('goto'); h.need('task-goto-sheet');
  assert.equal(h.get('task-goto-T3.2'), undefined); for (const id of ['T3.1', 'T3.3', 'T3.4']) h.need('task-goto-' + id);
  h.change('task-goto-reason', reason); await h.click('task-goto-T3.4');
  assert.deepEqual(plain(h.calls), [['task', { op: 'goto', task: 'T3', stage: 'T3.4', reason: reason.trim() }]]); assert.equal(h.get('task-goto-sheet'), undefined);
});
for (const last of [false, true]) test(`T1610 done sheet communicates skipped later stages, last=${last}`, async () => {
  const t = task(); if (last) { t.currentIndex = 3; t.current = 'T3.4'; t.stages[1].state = 'done'; t.stages[3].state = 'current'; }
  const h = mount(view([t])); h.choose('done'); h.need('task-done-sheet');
  if (!last) assert.match(h.text('task-done-sheet'), /后面的阶段不再做/);
  else assert.doesNotMatch(h.text('task-done-sheet'), /后面的阶段不再做/);
  await h.click('task-done-submit'); assert.deepEqual(plain(h.calls), [['task', { op: 'done', task: 'T3' }]]); assert.equal(h.get('task-done-sheet'), undefined);
});
test('T1611 rename starts with current title, rejects blank/unchanged and submits trimmed new title', async () => {
  const h = mount(); h.choose('rename'); h.need('task-rename-sheet'); assert.equal(h.need('task-rename-input').props.value, '任务 3');
  for (const title of ['任务 3', ' 任务 3 ', '', '   ']) { h.change('task-rename-input', title); assert.equal(h.need('task-rename-submit').props.disabled, true); }
  h.change('task-rename-input', '  新标题  '); await h.click('task-rename-submit');
  assert.deepEqual(plain(h.calls), [['task', { op: 'rename', task: 'T3', title: '新标题' }]]); assert.equal(h.get('task-rename-sheet'), undefined);
});
test('T1612 drop requires a reason and uses a danger submit button', async () => {
  const h = mount(); h.choose('drop'); h.need('task-drop-sheet');
  assert.equal(h.need('task-drop-submit').props.kind, 'danger');
  for (const reason of ['', '   ']) { h.change('task-drop-input', reason); assert.equal(h.need('task-drop-submit').props.disabled, true); }
  h.change('task-drop-input', '需求取消'); await h.click('task-drop-submit');
  assert.deepEqual(plain(h.calls), [['task', { op: 'drop', task: 'T3', reason: '需求取消' }]]); assert.equal(h.get('task-drop-sheet'), undefined);
});
for (const op of ['goto', 'done', 'rename', 'drop']) test(`T1613 ${op} keeps form open after failed action and disables controls when connection is lost`, async () => {
  const h = mount(); h.choose(op); if (op === 'rename') h.change('task-rename-input', '新名称'); if (op === 'drop') h.change('task-drop-input', '不需要');
  const submit = op === 'goto' ? 'task-goto-T3.4' : 'task-' + op + '-submit'; h.fail(); await h.click(submit); h.need('task-' + op + '-sheet');
  h.props.disabled = true; h.render(); assert.equal(h.need(submit).props.disabled, true); assert.equal(gated(h.mr, h.menu()), true);
});
test('T1614 disabled board menu is unavailable', () => { const h = mount(view(), { disabled: true }); assert.equal(gated(h.mr, h.menu()), true); assert.equal(h.calls.length, 0); });

test('T1615 finished is collapsed, then sorted newest first with duration/local time/drop tag; declined never renders', async () => {
  const h = mount(view([task(4, { status: 'done', endedAt: iso(-8), totalMs: 60000 }), task(5, { status: 'dropped', endedAt: iso(-2), totalMs: 120000 }), task(6, { status: 'declined', endedAt: iso(-1), title: '绝不展示的不建任务' }), task()]));
  assert.match(h.text('tasks-finished-toggle'), /已完成.*2/); assert.equal(h.get('task-finished-T4'), undefined);
  await h.click('tasks-finished-toggle');
  assert.deepEqual(h.mr.nodes().filter(n => /^task-finished-T\d+$/.test(n.props.testID ?? '')).map(n => n.props.testID), ['task-finished-T5', 'task-finished-T4']);
  for (const [id, title, duration, ended] of [['T5', '任务 5', '2 分', iso(-2)], ['T4', '任务 4', '1 分', iso(-8)]]) for (const text of [id, title, duration, localTime(ended)]) assert.ok(h.text('task-finished-' + id).includes(text), text);
  assert.match(h.text('task-finished-T5'),/已放弃/);assert.doesNotMatch(h.text('task-finished-T4'),/已放弃/); assert.doesNotMatch(h.text(), /绝不展示的不建任务/);
  await h.click('tasks-finished-toggle'); assert.equal(h.get('task-finished-T5'), undefined);
});
for (const tasks of [[], [task(5, { status: 'proposed' })], [task(4, { status: 'done', endedAt: iso(-1) })]]) test(`T1616 no active task shows empty copy (${tasks[0]?.status ?? 'empty'})`, () => {
  const h = mount(view(tasks)); assert.equal(textOf(h.need('tasks-head')), '进行中 0'); assert.match(h.text(), /还没有进行中的任务/);
});

function seedPanel(h: ReturnType<typeof panelHarness>) {
  const t = task(); t.stages[1].lineIds = ['L1']; t.stages[1].worker = { ...lineWorker, lineId: 'L1' };
  const oldLines = h.view.lines, plan = h.view.executionPlan;
  Object.assign(h.view, view([t]), { lines: oldLines, executionPlan: plan });
  h.view.lines[0].current.report = '完整的核对回报';
  h.view.lines[0].rounds = [h.view.lines[0].current];
  h.render(); return t;
}
async function press(h: { nodes(): any[]; render(): any }, id: string) {
  const n = pressTarget(byId(h, id)); assert.notEqual(n.props.disabled, true, id + ' disabled');
  await n.props.onPress(); await flushHooks(); h.render();
}
function button(h: { nodes(): any[] }, label: string) { const n = h.nodes().find(n => n.type === 'Button' && n.props.label === label); assert.ok(n, 'button ' + label); return n; }

test('T1617 task panel replaces legacy progress/groups, retains title, and expands existing line actions', async () => {
  const h = panelHarness(); try {
    seedPanel(h); byId(h, 'task-stats'); byId(h, 'tasks-head');
    absent(h, 'stage-bar', 'stage-line', 'progress-summary', 'lines-head', 'stage-1');
    assert.equal(textOf(byId(h, 'panel-title')), '测试房间 · 任务台');
    assert.match(h.text(), /刚刚核对过/);
    await press(h, 'task-row-T3'); byId(h, 'task-line-L1');
    const opener = h.nodes().find(n => n.type === 'Pressable' && n.props.accessibilityLabel?.startsWith('L1 ') && n.props.testID==='task-line-L1'); assert.ok(opener);
    opener.props.onPress(); h.render(); byId(h, 'controller-detail');
    button(h, '打开会话').props.onPress(); h.render(); assert.deepEqual(h.navigation.opened, ['worker']); byId(h,'controller-detail');

    button(h, '回报全文').props.onPress(); h.render(); assert.ok(h.find('Sheet', p => p.open && /回报/.test(p.title)));
    const report = h.find('Sheet', p => p.open && /回报/.test(p.title))!; report.props.onClose(); h.render();
    button(h,'任务单').props.onPress(); h.render(); assert.ok(h.find('Sheet', p => p.open && /任务单/.test(p.title)));
    h.find('Sheet', p => p.open && /任务单/.test(p.title))!.props.onClose(); h.render();
    button(h, '停止').props.onPress(); h.render(); assert.ok(h.find('Sheet', p => p.open && /停止/.test(p.title)));
  } finally { h.dispose(); }
});
test('T1618 task panel retains line rework form and proposed tasks in waiting rather than active rows', async () => {
  const h = panelHarness(); try {
    seedPanel(h); const l = h.view.lines[0]; l.phase = 'delivered'; l.current.phase = 'delivered'; l.current.sent = true;
    const proposed = task(5, { status: 'proposed', revision: 3 }); h.view.tasks.push(proposed); h.view.taskStats.proposed = 1;
    h.view.attention = [{ id: 'task-T5-v3', kind: 'task', priority: 0, title: 'T5 任务 5', counted: true, taskId: 'T5', revision: 3, action: 'task-confirm' }]; h.view.attentionCount = 1; h.render();
    byId(h, 'wait-task-T5-v3'); absent(h, 'task-row-T5');
    await press(h, 'task-row-T3'); h.nodes().find(n => n.type === 'Pressable' && n.props.accessibilityLabel?.includes('L1 ') && n.props.testID==='task-line-L1')!.props.onPress(); h.render();
    button(h,'返工').props.onPress();h.render();
    assert.ok(h.find('Sheet', p => p.open && /接着做|返工/.test(p.title)));
  } finally { h.dispose(); }
});
test('T1619 legacy panel retains stage summary, line grouping and line interactions', () => {
  const h = panelHarness(); try {
    assert.equal(h.view.tasks, undefined); for (const id of ['stage-bar', 'stage-line', 'progress-summary', 'lines-head', 'panel-line-L1']) byId(h, id);
    absent(h, 'task-stats', 'tasks-head');
    h.nodes().find(n => n.type === 'Pressable' && n.props.accessibilityLabel?.includes('查看详情'))!.props.onPress(); h.render(); byId(h, 'panel-line-detail-L1'); button(h, '停止'); button(h, '打开会话');
  } finally { h.dispose(); }
});

for (const narrow of [true, false]) test(`T1620 task page narrow=${narrow} contains stats/waiting/board in order and no conversation controls`, () => {
  const v = view([task(), task(5, { status: 'proposed' })]);
  v.attention = [{ id: 'task-T5-v2', kind: 'task', priority: 0, title: 'T5 任务 5', counted: true, taskId: 'T5', revision: 2, action: 'task-confirm' }]; v.attentionCount = 1;
  let returned = 0; const h = controllerRoomHarness(v, { narrow, onReturn: () => { returned++; } });
  byId(h, 'task-page'); const nodes = h.nodes();
  const indices = ['task-stats', 'task-page-waiting', 'tasks-head'].map(id => nodes.indexOf(byId(h, id))); assert.ok(indices[0] < indices[1] && indices[1] < indices[2]);
  absent(h, 'controller-conversation', 'controller-message', 'controller-send', 'controller-tabs', 'controller-back');
  assert.ok(h.nodes().some(n => n.type === 'Text' && textOf(n) === '测试房间 · 任务台')); assert.match(textOf(byId(h, 'task-page-waiting')), /等你 1/);
  byId(h,'controller-return').props.onPress();assert.equal(returned,1);const menu=h.find('MenuButton',p=>p.a11yLabel==='房间更多')!;assert.ok(menu.props.items.some((i:any)=>i.id==='rules'));
  assert.ok(h.nodes().some(n=>n.type==='MenuButton'&&n.props.items.some((i:any)=>i.id==='bind')));
  assert.ok(h.nodes().some(n => n.type === 'MenuButton' && n.props.items.some((i: any) => i.id === 'finish' && i.label === '结束任务台')));
});
for (const op of ['confirm', 'decline']) test(`T1621 task page ${op} sends exact task/revision payload`, async () => {
  const v = view([task(5, { status: 'proposed', revision: 7 })]); v.attention = [{ id: 'task-T5-v7', kind: 'task', priority: 0, title: 'T5 任务 5', counted: true, taskId: 'T5', revision: 7, action: 'task-confirm' }]; v.attentionCount = 1;
  const h = controllerRoomHarness(v); byId(h,'wait-task-T5-v7'); absent(h, 'task-row-T5');
  assert.equal(button(h,'确认').props.label, '确认'); assert.equal(button(h,'不建').props.label, '不建');
  await button(h,op==='confirm'?'确认':'不建').props.onPress();await flushHooks();h.render(); assert.equal(h.calls.length, 1);
  assert.deepEqual(plain(h.calls[0].slice(0, 2)), ['task', { op, task: 'T5', ...(op === 'confirm' ? { revision: 7 } : {}) }]);
});
test('T1622 task page hides waiting section when empty and uses list back without onReturn', () => {
  let backs = 0; const h = controllerRoomHarness(view(), { onBack: () => { backs++; } });
  absent(h,'task-page-waiting','controller-return');byId(h,'controller-back').props.onPress(); assert.equal(backs, 1);
});
test('T1623 narrow page opens task detail with stage metadata, task menu and existing line card then returns', async () => {
  const panel = panelHarness(); try {
    const t = seedPanel(panel), h = controllerRoomHarness(panel.view);
    await press(h, 'task-row-T3'); const detail = byId(h, 'task-detail-T3');
    assert.match(textOf(detail), /T3 任务 3/); assert.match(textOf(detail), /第 2\/4 段/);
    assert.ok(textOf(detail).includes(`${localTime(t.confirmedAt!)} 开始 · 已 ${fmtSpan(t.totalMs)}`));
    byId(h, 'task-stages-T3'); byId(h, 'task-line-L1');
    assert.equal(byId(h, 'task-detail-back').props.label, '任务台');
    const menu = h.find('MenuButton', p => p.a11yLabel === 'T3 更多'); assert.ok(menu); assert.deepEqual(plain(menu.props.items.map((i: any) => i.id)), ['goto', 'done', 'rename', 'drop']);
    menu.props.items.find((i: any) => i.id === 'rename').onPress(); h.render(); byId(h, 'task-rename-sheet');
    byId(h, 'task-rename-input').props.onChangeText('详情改名'); h.render(); await press(h, 'task-rename-submit');
    assert.deepEqual(plain(h.calls[0].slice(0, 2)), ['task', { op: 'rename', task: 'T3', title: '详情改名' }]);
    await press(h, 'task-detail-back'); byId(h, 'task-page'); absent(h, 'task-detail-T3');
  } finally { panel.dispose(); }
});
test('T1624 wide task page uses the same three layers and line controls', async () => {
  const panel = panelHarness(); try {
    seedPanel(panel); const h = controllerRoomHarness(panel.view, { narrow: false });
    await press(h, 'task-row-T3'); byId(h,'task-detail-T3'); byId(h, 'task-stages-T3'); byId(h, 'task-line-L1'); absent(h, 'task-page');await press(h,'task-line-L1');
    button(h, '打开会话'); button(h, '任务单'); button(h, '停止');
    await press(h,'line-detail-back');await press(h,'task-detail-back');absent(h,'task-stages-T3');
  } finally { panel.dispose(); }
});
for (const narrow of [true, false]) test(`T1625 legacy page narrow=${narrow} preserves conversation/composer and old line navigation`, () => {
  const panel = panelHarness(); try {
    const h = controllerRoomHarness(panel.view, { narrow });
    byId(h, 'controller-conversation'); byId(h, 'controller-message'); byId(h, 'controller-send'); absent(h, 'task-page', 'task-stats', 'tasks-head');
    if (narrow) { byId(h, 'controller-tabs').props.onChange('lines'); h.render(); }
    else absent(h, 'controller-tabs');
    byId(h, 'controller-line-L1');
  } finally { panel.dispose(); }
});
test('T1626 task page retains approve/reject cards and renders other attention rows with look buttons', async () => {
  const v = view(); v.pending = [{ id: 'pending-one', input: { title: '高风险派活', workdir: 'D:/work' } as any, config: { provider: 'codex' } as any }];
  v.attention = [
    { id: 'dispatch-one', kind: 'dispatch', priority: 0, title: '1 条派活等你同意', counted: true, pendingIds: ['pending-one'], action: 'approve-batch' },
    { id: 'permission-one', kind: 'permission', priority: 1, title: '总控 等会话批准', counted: true, agentId: 'controller', action: 'open-agent' },
    { id: 'unknown-one', kind: 'unknown', priority: 2, title: '送达不明', counted: true, noticeId: 'notice-one', action: 'notice-decision' },
    { id: 'interrupted-one', kind: 'unknown', priority: 2, title: 'L1 中断待核', counted: true, lineId: 'L1', action: 'line-detail' },
    { id: 'quiet-one', kind: 'quiet', priority: 3, title: 'L2 没动静', counted: true, lineId: 'L2', action: 'line-detail' },
  ]; v.attentionCount = 5;
  const h = controllerRoomHarness(v); button(h,'批准');button(h,'不派');
  const waiting = byId(h, 'task-page-waiting'); assert.match(textOf(waiting), /等你 5/);
  for (const item of v.attention.slice(1)) assert.ok(textOf(waiting).includes(item.title));
  // 送达不明 has no page to jump to; its row points at the delivery-unknown actions above instead of a dead 看看.
  assert.equal(allNodes(waiting).filter(n => n.type === 'Button' && n.props.label === '看看').length, 4);
  assert.ok(allNodes(waiting).some(n=>n.type==='Button'&&n.props.label==='处理'));
  await button(h,'批准').props.onPress(); assert.deepEqual(plain(h.calls[0].slice(0, 2)), ['approve', { pendingId: 'pending-one' }]);
  button(h,'不派').props.onPress();h.render();h.find('Field',p=>p.placeholder==='给总控一句理由（可不填）')!.props.onChangeText('先补方案');h.render();await h.find('Sheet',p=>p.title==='不派这一条')!.props.children[1].props.onPress();
  assert.deepEqual(plain(h.calls[1].slice(0, 2)), ['reject', { pendingId: 'pending-one', reason: '先补方案' }]);
});
for (const reason of ['closed', 'offline']) test(`T1627 readonly/disconnected ${reason} disables task menu and page proposal actions`, () => {
  const v = view([task(), task(5, { status: 'proposed' })]); if (reason === 'closed') v.closed = true; else v.health.ready = false;
  v.attention = [{ id: 'task-T5-v2', kind: 'task', priority: 0, title: 'T5 任务 5', counted: true, taskId: 'T5', revision: 2, action: 'task-confirm' }]; v.attentionCount = 1;
  const h = controllerRoomHarness(v); assert.equal(gated(h,button(h,'确认')),true);
  assert.equal(gated(h,button(h,'确认')),true);assert.equal(gated(h,button(h,'不建')),true);
  const panel = panelHarness(); try { seedPanel(panel); if (reason === 'closed') panel.view.closed = true; else panel.view.health.ready = false; panel.render(); const t=panel.find('Pressable',p=>p.testID==='task-row-T3')!;t.props.onPress();panel.render();assert.equal(panel.find('Pressable',p=>p.testID==='task-operation-rename')!.props.disabled,true); } finally { panel.dispose(); }
});

test('T1628 stuck line stage time overrides worker label and remains warning colored', async () => {
  const t = task(); t.stages[1].stuck = true; const h = mount(view([t])); await h.click('task-row-T3');
  assert.equal(h.text('task-stage-time-T3.2'), '卡住 20 分'); assert.equal(color(h.need('task-stage-time-T3.2')), 'warn');
  assert.equal(h.text('task-stage-who-T3.2'), 'Codex · L2');
});
test('T1629 detail handles missing/finished tasks without actionable task menu', () => {
  const missing = mount(view([]), { taskId: 'T3', onBack() {} }, 'TaskDetail');
  assert.match(missing.text('task-detail-T3'), /这个任务已不在账本里。/); missing.need('task-detail-back');
  for (const status of ['done', 'dropped'] as const) {
    const h = mount(view([task(3, { status, currentIndex: -1, current: null, endedAt: iso(-1) })]), { taskId: 'T3', onBack() {} }, 'TaskDetail');
    h.need('task-stages-T3'); assert.equal(h.mr.nodes().some(n => n.type === 'MenuButton'), false);
  }
});
test('T1630 narrow page system back returns from task detail and proposal card includes stages and controller note', async () => {
  const v = view([task(), task(5, { status: 'proposed' })]); v.attention = [{ id: 'task-T5-v2', kind: 'task', priority: 0, title: 'T5 任务 5', counted: true, taskId: 'T5', revision: 2, action: 'task-confirm' }]; v.attentionCount = 1;
  const opened:string[]=[];const h = controllerRoomHarness(v,{navigation:{openAgent:({agentId}:{agentId:string})=>opened.push(agentId)}});
  const textArea=byId(h,'wait-task-T5-v2-text'),proposal=textOf(textArea);for(const text of ['1. 设计','2. 实施','3. 实测','4. 收尾','总控说：按阶段执行'])assert.ok(proposal.includes(text),text);
  textArea.props.onPress();assert.deepEqual(opened,[v.controller.agentId]);
  await press(h, 'task-row-T3'); byId(h, 'task-detail-T3'); h.back(); byId(h, 'task-page'); absent(h, 'task-detail-T3');
});
test('T1631 no finished tasks omits the completed toggle and menu icons retain their specified meanings', () => {
  const h = mount(); assert.equal(h.get('tasks-finished-toggle'), undefined);
  assert.deepEqual(plain(h.menu().props.items.map((i: any) => [i.id, i.icon])), [['goto', 'ArrowRightLeft'], ['done', 'Check'], ['rename', 'PenLine'], ['drop', 'Archive']]);
  assert.equal(h.menu().props.items.find((i: any) => i.id === 'drop').danger, true);
});
test('T1632 task page retains send-now and delivery-unknown resolutions without restoring composer', async () => {
  const v = view(); v.notices = [{ id: 'notice-one', kind: 'report', text: '回报', status: 'unknown', error: '未确认送达' }];
  const h = controllerRoomHarness(v); absent(h, 'controller-message', 'controller-send');
  assert.match(textOf(byId(h,'task-page')),/送达不明/);
  await button(h, '按已送处理').props.onPress(); await flushHooks();
  await button(h, '用原编号重发').props.onPress(); await flushHooks();
  assert.deepEqual(plain(h.calls.map(c => c.slice(0, 2))), [['notice-decision', { noticeId: 'notice-one', decision: 'delivered' }], ['notice-decision', { noticeId: 'notice-one', decision: 'retry' }]]);
  h.find('MenuButton',p=>p.a11yLabel==='房间更多')!.props.items.find((i:any)=>i.id==='send-now').onPress();h.render();const sheet = byId(h, 'controller-confirm'); assert.equal(sheet.props.open, true); assert.equal(sheet.props.title, '现在就送');
});
for (const tasks of [false, true]) test(`T1633 panel waiting look reveals the referenced line even when task is collapsed, taskRoom=${tasks}`, async () => {
  const h = panelHarness(); try {
    if (tasks) seedPanel(h);
    h.view.attention = [{ id: 'quiet-L1', kind: 'quiet', priority: 3, title: 'L1 没动静', counted: true, lineId: 'L1', action: 'line-detail' }]; h.view.attentionCount = 1; h.render();
    const wait = byId(h, 'wait-quiet-L1'), look = allNodes(wait).find(n => n.type === 'Button' && n.props.label === '看看'); assert.ok(look);
    await look.props.onPress(); await flushHooks(); h.render();
    byId(h,tasks?'controller-detail':'panel-line-detail-L1');button(h,'打开会话');button(h,'停止');
  } finally { h.dispose(); }
});
test('T1634 page attention look opens the requested permission session and interrupted line details', async () => {
  const panel = panelHarness(); try {
    seedPanel(panel); const v = panel.view, opened: string[] = [];
    v.attention = [{ id: 'permission', kind: 'permission', priority: 1, title: '总控 等会话批准', counted: true, agentId: 'controller', action: 'open-agent' }, { id: 'interrupted', kind: 'unknown', priority: 2, title: 'L1 中断待核', counted: true, lineId: 'L1', action: 'line-detail' }]; v.attentionCount = 2;
    const h = controllerRoomHarness(v, { navigation: { openAgent: ({ agentId }: any) => opened.push(agentId) } });
    const looks = allNodes(byId(h, 'task-page-waiting')).filter(n => n.type === 'Button' && n.props.label === '看看');
    looks[0].props.onPress(); assert.deepEqual(opened, ['controller']);
    await looks[1].props.onPress(); await flushHooks(); h.render(); const detail = byId(h, 'controller-detail'); assert.match(textOf(detail), /L1 task/);
    h.back();byId(h,'task-detail-T3');h.back();byId(h,'task-page');
  } finally { panel.dispose(); }
});

// 0.15.6: the no-progress label uses quiet time, while total time retains its meaning.
test('T1662 a stuck stage reports quiet time, while its time cell totals stay', () => {
  const t = task(); Object.assign(t.stages[1], { worker: { kind: 'controller' }, spentMs: 50 * 60000, visitMs: 49 * 60000, quietMs: 46 * 60000, stuck: true });
  const h = mount(view([t])); assert.equal(h.text('task-status-T3'), 'T3.2 实施 · 已 46 分 没推进');
});
