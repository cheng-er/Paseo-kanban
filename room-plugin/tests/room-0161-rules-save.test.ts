import * as taskPolicy from '../shared/core/provider-policy.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ControllerRpc } from '../server/controller-rpc.ts';
import { buildControllerView } from '../shared/core/controller-view.ts';
import * as controller from '../shared/core/controller.ts';
import * as transport from '../shared/core/transport.ts';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { panelHarness } from './helpers/panel-harness.ts';
import { controllerRoomHarness } from './helpers/controller-room-harness.ts';
import { clientModule, hookRuntime, flushHooks } from './helpers/hook-runtime.ts';

const conflict = '规则表已被改过，请载入当前规则后再改';

test('0.16.1 rules save survives room activity before and during validation, persists and notifies', async () => {
  const f = await controllerFixture(), rpc = new ControllerRpc(f.service);
  try {
    const room = await f.service.create(f.spec), opened = (await rpc.get(room.id)).view!;
    const rulesSeq = room.state.controller!.rulesSeq, rules = structuredClone(opened.rules);
    f.fake.responder = () => ({ gate: new Promise(() => {}) });
    await f.service.dispatch(room, { title: '运行中的线', tier: '标准', workdir: f.copy, brief: f.brief });
    await until(() => room.state.controller!.lines[0].rounds[0].sent);
    const running = room.state.controller!.lines[0].rounds[0], oldConfig = structuredClone(running.config);
    const original = f.service.tierSettings.bind(f.service); let duringValidation = false;
    (f.service as any).tierSettings = async () => {
      if (!duringValidation) { duringValidation = true; f.service.resetIntro(room, '校验期间总控变化'); }
      return original();
    };
    rules.policies.maxRunning = 2;
    const saved = await rpc.act({ requestId: 'rules-active', roomId: room.id, action: 'rules', baseSeq: opened.baseSeq, payload: { rules, rulesSeq } });
    assert.equal(saved.ok, true, saved.error ?? '保存失败');
    assert.equal(duringValidation, true);
    const event = room.events.findLast(e => e.event === 'rules_changed')!;
    assert.ok(event.seq > rulesSeq); assert.equal(opened.rulesSeq, rulesSeq);
    const reopened = (await rpc.get(room.id)).view!;
    assert.equal(reopened.rulesSeq, event.seq); assert.equal(reopened.rules.policies.maxRunning, 2);
    assert.equal(JSON.parse(fs.readFileSync(path.join(room.recordDir, 'rules.json'), 'utf8')).policies.maxRunning, 2);
    assert.ok(room.events.some(e => e.event === 'notice_queued' && e.text.startsWith('主持人改了规则表：')));
    assert.deepEqual(running.config, oldConfig);
  } finally { f.cleanup(); }
});

test('0.16.1 rules save rejects old or missing rule versions and a change during validation', async () => {
  const f = await controllerFixture(), rpc = new ControllerRpc(f.service);
  try {
    const room = await f.service.create(f.spec), opened = (await rpc.get(room.id)).view!;
    const oldRulesSeq = room.state.controller!.rulesSeq, newer = structuredClone(opened.rules);
    newer.policies.maxRunning = 3;
    await f.service.changeRules(room, newer, null);
    const count = room.events.filter(e => e.event === 'rules_changed').length;
    const stale = await rpc.act({ requestId: 'rules-conflict', roomId: room.id, action: 'rules', baseSeq: room.state.lastSeq, payload: { rules: opened.rules, rulesSeq: oldRulesSeq } });
    assert.equal(stale.ok, false); assert.equal(stale.error, conflict);
    const missing = await rpc.act({ requestId: 'rules-missing-version', roomId: room.id, action: 'rules', baseSeq: room.state.lastSeq, payload: { rules: opened.rules } });
    assert.equal(missing.ok, false); assert.equal(missing.error, conflict);
    assert.equal(room.events.filter(e => e.event === 'rules_changed').length, count);
    const current = (await rpc.get(room.id)).view!, original = f.service.tierSettings.bind(f.service); let raced = false;
    (f.service as any).tierSettings = async () => {
      if (!raced) { raced = true; room.append({ event: 'rules_changed', rules: newer, changes: ['另一人保存'] }); }
      return original();
    };
    const race = await rpc.act({ requestId: 'rules-version-race', roomId: room.id, action: 'rules', baseSeq: current.baseSeq, payload: { rules: current.rules, rulesSeq: current.rulesSeq } });
    assert.equal(race.ok, false); assert.equal(race.error, conflict);
    assert.equal(room.events.filter(e => e.event === 'rules_changed').length, count + 1);
    assert.equal(room.state.controller!.rules.policies.maxRunning, 3);
  } finally { f.cleanup(); }
});

function flatten(tree: any): any[] {
  if (Array.isArray(tree)) return tree.flatMap(flatten);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...flatten(tree.props?.children)];
}
function rulesHarness(inSheet: boolean) {
  const rt = hookRuntime(), jsx = (type: any, props: any) => ({ type, props });
  const ui: any = { usePalette: () => ({ t: {}, row: {}, title: {}, small: {}, strong: {}, body: {} }) };
  for (const name of ['Button', 'Check', 'Field', 'Select', 'Tile']) ui[name] = name;
  const module = clientModule('client/controller-rules.tsx', {'./controller-settings.tsx':{TaskSettingsLink:'TaskSettingsLink'},'../shared/core/provider-policy.ts':taskPolicy,
    react: rt.react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-native': { Text: 'Text', View: 'View' },
    '@getpaseo/plugin/client/react-native': { ScrollView: 'ScrollView' },
    '../shared/core/controller.ts': controller, '../shared/core/transport.ts': transport,
    './api.ts': { useModels: () => ({ data: null }) }, './controller-api.ts': { useControllerOptions: () => ({ data: null }) },
    './session-preferences.tsx': { SessionPreferencesForm: 'SessionPreferencesForm' },
    './cfg-sheet.tsx': { SessionConfigSheet: 'SessionConfigSheet', cfgLine: () => '' }, './ui.tsx': ui,
  });
  const props: any = { view: { rules: controller.newControllerRules(), rulesSeq: 4, baseSeq: 10, significantSeq: 10, closed: false }, inSheet, busy: false, error: null, onSave: async () => true, onBack() {} };
  let tree: any;
  const render = () => tree = rt.render(() => module.ControllerRulesPage(props));
  const find = (testID: string) => flatten(tree).find(n => n.props?.testID === testID);
  render();
  return { props, render, find, tree: () => tree, dispose: rt.dispose };
}

test('0.16.1 both rules layouts keep failures beside save, lock while saving and track only the rule version', async () => {
  for (const inSheet of [false, true]) {
    const h = rulesHarness(inSheet);
    try {
      h.props.error = '规则校验失败'; h.render();
      const save = h.find('controller-rules-save'), error = flatten(h.tree()).find(n => n.type === 'Text' && n.props.children === '规则校验失败');
      assert.ok(error);
      const toolbar = flatten(h.tree()).find(n => flatten(n).includes(save) && flatten(n).includes(error) && !flatten(n).some(c => c.type === 'ScrollView'));
      assert.ok(toolbar, '错误必须在保存按钮旁的顶栏，不能随规则内容滚走');
      assert.equal(save.props.business, false, '保存需要能刷新过期数据');
      h.props.error = null; h.render();
      assert.equal(h.find('controller-rules-save-error').props.children, '规则校验失败');
      h.find('rules-error-close').props.onPress();
      h.props.view = { ...h.props.view, baseSeq: 20, significantSeq: 20 }; h.render();
      assert.equal(h.find('controller-rules-conflict'), undefined);
      h.props.view = { ...h.props.view, rulesSeq: 9 }; h.render();
      assert.equal(h.find('controller-rules-conflict').props.children, '规则表已被改过。直接保存会被拒；点「载入当前规则」会丢掉你这次的编辑，换成最新规则。');
      h.find('controller-rules-reload').props.onPress(); h.render();
      assert.equal(h.find('controller-rules-conflict'), undefined);
      let release!: (ok: boolean) => void, back = 0; const calls: any[] = [];
      h.props.onBack = () => back++;
      h.props.onSave = (...args: any[]) => { calls.push(args); return new Promise<boolean>(resolve => release = resolve); };
      h.render();
      h.find('controller-rules-save').props.onPress(); h.render();
      assert.equal(h.find('controller-rules-save').props.disabled, true);
      assert.equal(calls[0][1], 20); assert.equal(calls[0][2], 9);
      release(false); await flushHooks(); h.render();
      assert.equal(back, 0); assert.equal(h.find('controller-rules-save').props.disabled, false);
      h.props.onSave = async () => { throw Error('刷新失败：离线'); };
      h.render();
      h.find('controller-rules-save').props.onPress(); await flushHooks(); h.render();
      assert.equal(h.find('controller-rules-save-error').props.children, '刷新失败：离线');
      h.props.onSave = async () => true;
      h.render();
      h.find('controller-rules-save').props.onPress(); await flushHooks(); h.render();
      assert.equal(back, 1);
    } finally { h.dispose(); }
  }
});

test('0.16.1 stale panel rules refresh before saving, forward the rule version and surface refresh failure', async () => {
  const h = panelHarness();
  try {
    h.view.rulesSeq = 7;
    h.find('MenuButton', p => p.a11yLabel === '房间更多')!.props.items.find((item: any) => item.id === 'rules').onPress();
    h.verified.stale = true; h.verified.isFresh = () => false; h.render();
    const order: string[] = [], payloads: any[] = [];
    h.verified.refresh = async () => { order.push('refresh'); return { error: null }; };
    h.actions.run = async (...args: any[]) => { order.push('save'); payloads.push(args); return true; };
    assert.equal(await h.find('ControllerRulesPage')!.props.onSave(h.view.rules, 1, 7), true);
    assert.equal(h.find('ControllerRulesPage')!.props.busy, false);
    assert.equal(h.find('Sheet', p => p.title === '规则表')!.props.scrollable, false);
    assert.deepEqual(order, ['refresh', 'save', 'refresh']);
    assert.equal(payloads[0][0], 'rules'); assert.equal(payloads[0][1].rulesSeq, 7); assert.equal(payloads[0][2], 1);
    h.verified.refresh = async () => ({ error: '刷新失败：后台不可用' });
    await assert.rejects(h.find('ControllerRulesPage')!.props.onSave(h.view.rules, 1, 7), /刷新失败：后台不可用/);
    assert.equal(payloads.length, 1);
  } finally { h.dispose(); }
});

test('0.16.1 standalone rules forward the captured rule version and shared save error', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), h = controllerRoomHarness(buildControllerView(room.state, room.events, undefined, f.service.health(room.id)));
    h.find('Button', p => p.testID === 'controller-rules-open')!.props.onPress(); h.render();
    h.actions.error = conflict as any; h.render();
    const page = h.find('ControllerRulesPage')!;
    assert.equal(page.props.error, conflict);
    let release!: () => void, completed = false;
    h.verified.refresh = () => new Promise<void>(resolve => release = resolve);
    const saved = page.props.onSave(h.view.rules, h.view.baseSeq, h.view.rulesSeq).then((ok: boolean) => { completed = true; return ok; });
    await flushHooks(); assert.equal(completed, false);
    release(); assert.equal(await saved, true);
    assert.equal(h.calls[0][1].rulesSeq, room.state.controller!.rulesSeq);
    assert.equal(h.calls[0][2], h.view.baseSeq);
  } finally { f.cleanup(); }
});
