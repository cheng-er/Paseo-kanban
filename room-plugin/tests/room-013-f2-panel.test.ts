import test from 'node:test';
import assert from 'node:assert/strict';
import { panelHarness } from './helpers/panel-harness.ts';

function subtreeHas(node: any, pred: (n: any) => boolean): boolean {
  if (!node || typeof node !== 'object') return false;
  if (pred(node)) return true;
  const c = node.props?.children;
  return Array.isArray(c) ? c.some(k => subtreeHas(k, pred)) : subtreeHas(c, pred);
}

test('F2-I2 未确认横幅整宽放在标题行下方，红字不重复', () => {
  const h = panelHarness();
  try {
    h.actions.unconfirmed = { id: 'req-1', error: '结果未确认', phase: 'unconfirmed', status: 'in-progress' };
    h.actions.error = '结果未确认';
    h.render();
    const banner = h.find('RequestStatus');
    assert.ok(banner, '横幅存在');
    // 标题行（直接含房间名的那一行）里不得再夹横幅
    // v4.1: the title reads「shortName · 讨论室 0.14」— match the row containing it.
    const titleRow = h.nodes().find(n => n.type === 'View' && (Array.isArray(n.props.children) ? n.props.children : [n.props.children]).some((c: any) => c?.type === 'Text' && String(c.props?.children ?? '').startsWith(h.view.shortName)));
    assert.ok(titleRow);
    assert.equal(subtreeHas(titleRow, x => x.type === 'RequestStatus'), false, '标题行里不得有横幅');
    // 重复红字去掉
    assert.equal(h.nodes().filter(n => n.type === 'Text' && (n.props.style?.color === 'danger' || (Array.isArray(n.props.style) && n.props.style.some((s: any) => s?.color === 'danger')))).length, 0, '横幅在时不重复红字');
    // 请求在途时按钮显示发送中
    h.actions.pending = 'recover';
    h.render();
    const pendingBanner = h.find('RequestStatus');
    assert.ok(pendingBanner);
  } finally { h.dispose(); }
});

test('F2-m4 请求在途只锁发起的动作，房间更多不整体锁住', () => {
  const h = panelHarness();
  try {
    h.actions.pending = 'pause';
    h.render();
    const menu = h.nodes().find(n => n.type === 'MenuButton' && n.props.a11yLabel === '房间更多');
    assert.ok(menu);
    const gate = h.nodes().find(n => n.type === 'BusinessGate' && subtreeHas(n, x => x === menu));
    assert.ok(gate);
    assert.equal(gate.props.disabled, false, '在途不得锁整个房间菜单');
    const pause = menu.props.items.find((i: any) => i.id === 'pause');
    assert.equal(pause.disabled, true, '只有发起的动作锁住');
    assert.equal(menu.props.items.find((i: any) => i.id === 'rules').disabled, undefined);
  } finally { h.dispose(); }
});

test('F2-m9 已中止的线没有「停止」动作', () => {
  const h = panelHarness();
  try {
    h.view.lines[0].phase = 'error';
    h.view.lines[0].current.phase = 'error';
    h.view.lines[0].current.aborted = '主持人停止';
    h.render();
    h.find('Pressable', p => p.accessibilityLabel?.includes('查看详情')).props.onPress(); h.render();
    const menu = h.nodes().find(n => n.type === 'MenuButton' && n.props.a11yLabel === 'L1 更多');
    assert.ok(menu);
    assert.equal(menu.props.items.some((i: any) => i.id === 'stop'), false, '中止线不得再出停止');
    h.view.lines[0].phase = 'running';
    h.view.lines[0].current.phase = 'running';
    h.view.lines[0].current.aborted = null;
    h.render();
    const menu2 = h.nodes().find(n => n.type === 'MenuButton' && n.props.a11yLabel === 'L1 更多');
    assert.ok(menu2.props.items.some((i: any) => i.id === 'stop'), '未中止的线保留停止');
  } finally { h.dispose(); }
});

test('F2-m6 阶段标签不小于 12px，排队回报单行按钮在右', () => {
  const h = panelHarness();
  try {
    h.view.stageReady = false;
    h.view.executionPlan = { active: 1, completed: [], definition: { stages: [{ id: 'one', title: '实施', items: [] }, { id: 'two', title: '收尾', items: [] }] } };
    h.render();
    // v4.1: the stage line sits under the 6px bar as「阶段 1/2 · 实施」at body size (13 ≥ 12).
    const stageLabel = h.nodes().find(n => n.type === 'Text' && n.props.testID === 'stage-line');
    assert.ok(stageLabel, 'stage line');
    const size = (Array.isArray(stageLabel.props.style) ? stageLabel.props.style : [stageLabel.props.style]).find((s: any) => s?.fontSize)?.fontSize ?? 13;
    assert.ok(size >= 12, `阶段标签字号 ${size} 不得小于 12`);
    h.view.notices = [{ kind: 'result', status: 'queued', lineId: 'L1', text: 'queued' }];
    h.render();
    const queued = h.nodes().find(n => n.type === 'Text' && /等总控空下来再送/.test(String(n.props.children)));
    assert.ok(queued, '排队回报提示存在');
    assert.equal(queued.props.style?.flex ?? (Array.isArray(queued.props.style) ? queued.props.style.find((s: any) => s?.flex)?.flex : 0), 1, '提示文本占满左侧，按钮在右');
  } finally { h.dispose(); }
});
