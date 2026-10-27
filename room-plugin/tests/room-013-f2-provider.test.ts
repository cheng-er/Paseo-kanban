import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { buildControllerView } from '../shared/core/controller-view.ts';
import { controllerRoomHarness } from './helpers/controller-room-harness.ts';
import { providerDisplayName } from '../shared/core/provider-policy.ts';
import { until } from './helpers/fake.ts';

test('F2-I7 线页轮次胶囊的提供方经 providerDisplayName 格式化', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await f.service.dispatch(room, { title: 't', tier: '照做', brief: f.brief, workdir: f.copy });
    const sent = await f.sent(room);
    assert.equal(sent.round.config.provider, 'devin');
    const view = buildControllerView(room.state, room.events, undefined, f.service.health());
    const ui = controllerRoomHarness(view);
    ui.find('Seg', (p: any) => p.testID === 'controller-tabs')!.props.onChange('lines');
    ui.render();
    const texts = ui.text();
    assert.ok(texts.includes('Devin'), `应显示 Devin：${texts.slice(0, 400)}`);
    assert.equal(/\bdevin\b/.test(texts), false, '不得出现裸小写 devin');
  } finally { f.cleanup(); }
});

test('F2-I7 providerDisplayName 已知厂名映射与未知回退', () => {
  assert.equal(providerDisplayName('devin'), 'Devin');
  assert.equal(providerDisplayName('swe'), 'SWE-2');
  assert.equal(providerDisplayName('unknown-x'), 'Unknown-x');
});

test('F4-I7 controller options RPC labels Devin by display name, never the raw id', async () => {
  const { ControllerRpc } = await import('../server/controller-rpc.ts');
  const f = await controllerFixture();
  try {
    const out = await new ControllerRpc(f.service).options();
    assert.equal(out.error, null);
    const caps = out.capabilities as unknown as import('../shared/core/templates.ts').CapabilityTable;
    assert.equal(caps.providers.devin.label, 'Devin', 'the catalog has no devin label; the RPC must not fall back to the id');
    for (const [id, p] of Object.entries(caps.providers)) assert.notEqual(p.label, id, `${id} label is the raw id`);
    const devinModes = caps.entries.filter(e => e.provider === 'devin');
    assert.ok(devinModes.length && devinModes.every(e => e.label.startsWith('Devin · ')), JSON.stringify(devinModes.map(e => e.label)));
  } finally { f.cleanup(); }
});

test('F4-I7 config sheet model expander does not print the raw model count', async () => {
  const fs = await import('node:fs'), { URL: NodeURL } = await import('node:url');
  const source = fs.readFileSync(new NodeURL('../client/cfg-sheet.tsx', import.meta.url), 'utf8');
  assert.equal(/显示全部 \{[^}]*\} 个模型/.test(source), false);
});
