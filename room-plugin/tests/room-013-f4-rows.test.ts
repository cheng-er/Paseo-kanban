import test from 'node:test';
import assert from 'node:assert/strict';
import { panelHarness } from './helpers/panel-harness.ts';

test('F4-m6 a panel line row has exactly one status dot; unread shows as a badge on the provider tile', () => {
  const h = panelHarness();
  try {
    const row = () => { const all: any[] = []; const walk = (n: any) => { if (Array.isArray(n)) { n.forEach(walk); return; } if (!n || typeof n !== 'object') return; all.push(n); walk(n.props?.children); }; walk(h.find('View', p => p.testID === 'panel-line-L1')); return all; };
    // v4.1: the status dot is 8px; the unread mark is a separate blue dot on the tile, so the
    // title itself is never emboldened.
    const dots = () => row().filter(n => n.type === 'View' && n.props.style?.borderRadius && n.props.style?.width <= 8 && n.props.style?.width === n.props.style?.height && n.props.testID !== 'unread-L1');
    h.view.lines[0].lastChangedSeq = 99; h.render();
    assert.equal(dots().length, 1, 'unread line still has one status dot');
    const unread = row().find(n => n.props.testID === 'unread-L1');
    assert.ok(unread, 'unread badge on the tile');
    assert.equal(unread.props.style.backgroundColor, 'info');
    assert.ok(!row().some(n => n.type === 'Text' && n.props.children === 'task' && n.props.style?.some?.((s: any) => s?.fontWeight === '700')), 'title keeps regular weight');
  } finally { h.dispose(); }
});

import { canStopLine } from '../shared/core/controller-presentation.ts';

test('F4-m9 停止 is offered only while something can still be stopped', () => {
  for (const phase of ['running', 'dispatching', 'permission', 'canceled']) assert.equal(canStopLine({ done: false, phase, current: {} }), true, phase);
  for (const phase of ['stopped', 'delivered', 'queued', 'checking', 'error', 'interrupted']) assert.equal(canStopLine({ done: false, phase, current: {} }), false, phase);
  assert.equal(canStopLine({ done: false, phase: 'running', current: { aborted: '中止' } }), false);
  assert.equal(canStopLine({ done: true, phase: 'running', current: {} }), false);
  const h = panelHarness();
  try {
    h.find('Pressable', p => p.accessibilityLabel?.includes('查看详情')).props.onPress(); h.render();
    const menu = () => h.find('MenuButton', p => p.a11yLabel === 'L1 更多')!.props.items.map((i: any) => i.id);
    assert.ok(menu().includes('stop'), 'running line can be stopped');
    Object.assign(h.view.lines[0], { phase: 'delivered', label: '已送达' }); h.render();
    assert.ok(!menu().includes('stop'), 'delivered line has no 停止');
    Object.assign(h.view.lines[0], { phase: 'stopped', label: '已停止' }); h.render();
    assert.ok(!menu().includes('stop'), 'stopped line has no 停止');
  } finally { h.dispose(); }
});

import fs from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { buildControllerView } from '../shared/core/controller-view.ts';
import { controllerRoomHarness } from './helpers/controller-room-harness.ts';

test('F4-room an aborted current round reads the same on the room page as in the panel and is not highlighted green', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await f.service.dispatch(room, { title: 'x', tier: '复杂', workdir: f.copy, brief: f.brief });
    const impl = await f.sent(room), agent = f.fake.agents.get(impl.agentId)!;
    await until(() => impl.round.sent && agent.status === 'idle');
    room.append({ event: 'round_progress', line_id: 'L1', round: 1, phase: 'error', action: '出错了' } as any);
    room.append({ event: 'round_aborted', line_id: 'L1', round: 1, agent_id: impl.agentId, reason: '档位核对失败' } as any);
    const view = buildControllerView(room.state, room.events, undefined, f.service.health(room.id));
    const ui = controllerRoomHarness(view);
    ui.render(false);
    assert.equal(ui.find('Pill', p => p.testID === 'controller-line-status-L1')?.props.label, '已中止', 'same word as the panel');
    const chip = ui.find('Text', p => p.testID === 'controller-round-chip-L1-1')!;
    assert.match([chip.props.children].flat().join(''), /已中止/);
    const source = fs.readFileSync(new NodeURL('../client/controller-room.tsx', import.meta.url), 'utf8');
    assert.match(source, /backgroundColor:current\?\(failed\?p\.t\.warnSoft:p\.t\.accentSoft\)/, 'a failed current round uses the warning colours (the harness palette is empty)');
  } finally { f.cleanup(); }
});
