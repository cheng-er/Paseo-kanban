// 0.8 (R201): the model-list RPC surface — payload shaping, the one-place thinking labels, and
// the plugin-side config check the three entry points (建房 / 改配置 / 派活) all share.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSessionConfig, shapeModelList, thinkingLabel } from '../shared/core/models.ts';
import { FakeDaemon } from './helpers/fake.ts';
import { service } from './helpers/task.ts';

const list = () => shapeModelList({
  provider: 'claude', fetchedAt: 't0',
  models: [
    { id: 'fable-5.1', label: 'Fable 5.1', isDefault: true, thinkingOptions: [{ id: 'low', label: 'Low' }, { id: 'ultra', label: 'Ultra' }, { id: 'xtreme', label: 'Xtreme Nine' }], defaultThinkingOptionId: 'ultra' },
    { id: 'haiku-5', label: 'Haiku 5', description: '最快的模型', thinkingOptions: [] },
  ],
});

test('thinkingLabel: Chinese names from one table, unknown ids fall back to the Paseo label then the raw id', () => {
  for (const [id, label] of [['off', '关'], ['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '更高'], ['max', '最高'], ['ultra', '极高']]) {
    assert.equal(thinkingLabel(id), label);
  }
  assert.equal(thinkingLabel('xtreme', 'Xtreme Nine'), 'Xtreme Nine', 'unknown id shows the Paseo label');
  assert.equal(thinkingLabel('xtreme'), 'xtreme', 'unknown id without a label shows the id');
  assert.equal(thinkingLabel(null), '跟随默认');
  assert.equal(thinkingLabel(undefined), '跟随默认');
});

test('shapeModelList: entries carry name/note/thinking labels/defaultThinking; errors yield an empty list, never a throw', () => {
  const view = list();
  assert.equal(view.error, null);
  assert.equal(view.fetchedAt, 't0');
  assert.equal(view.defaultModel, 'fable-5.1');
  assert.deepEqual(view.models[0], {
    id: 'fable-5.1', name: 'Fable 5.1', note: null, defaultThinking: 'ultra',
    thinking: [{ id: 'low', label: '低' }, { id: 'ultra', label: '极高' }, { id: 'xtreme', label: 'Xtreme Nine' }],
  });
  assert.deepEqual(view.models[1], { id: 'haiku-5', name: 'Haiku 5', note: '最快的模型', defaultThinking: null, thinking: [] });

  const failed = shapeModelList({ provider: 'kimi', models: null, error: 'provider unreachable' });
  assert.deepEqual({ models: failed.models.length, error: failed.error }, { models: 0, error: 'provider unreachable' });
  assert.equal(shapeModelList(null, '连接断开了').error, '连接断开了');
  assert.equal(shapeModelList(null).error, '清单为空');
});

test('checkSessionConfig: fetched list rejects unknown model, foreign strength, and strength on a no-strength model', () => {
  const view = list();
  const ok = checkSessionConfig(view, 'Claude', { model: 'fable-5.1', thinking: 'ultra' });
  assert.deepEqual(ok, { ok: true, unchecked: false, thinking: 'ultra' });

  assert.deepEqual(checkSessionConfig(view, 'Claude', { model: 'zzz', thinking: null }), { ok: false, reason: '模型 zzz 不在 Claude 的清单里' });
  const foreign = checkSessionConfig(view, 'Claude', { model: 'fable-5.1', thinking: 'zzz' });
  assert.ok(!foreign.ok && foreign.reason.includes('思考强度 zzz 不在模型 Fable 5.1 的可选项里'));
  const noStrength = checkSessionConfig(view, 'Claude', { model: 'haiku-5', thinking: 'low' });
  assert.ok(!noStrength.ok && noStrength.reason.includes('模型 Haiku 5 不能调思考强度'));

  // No strength asked → allowed even on a model without options; stored thinking stays null.
  assert.deepEqual(checkSessionConfig(view, 'Claude', { model: 'haiku-5', thinking: null }), { ok: true, unchecked: false, thinking: null });
  // model null resolves against the list's default model.
  assert.deepEqual(checkSessionConfig(view, 'Claude', { model: null, thinking: 'ultra' }), { ok: true, unchecked: false, thinking: 'ultra' });
  assert.ok(!checkSessionConfig(view, 'Claude', { model: null, thinking: 'zzz' }).ok, 'default model still checks the strength');
});

test('checkSessionConfig: an unavailable list allows the config with unchecked — §8 放行不核对', () => {
  const unavailable = shapeModelList(null, '清单没取到');
  const check = checkSessionConfig(unavailable, 'Claude', { model: 'whatever', thinking: 'whatever' });
  assert.deepEqual(check, { ok: true, unchecked: true, thinking: 'whatever' });
});

test('room.models RPC surface: FakeDaemon payload reaches the view unchanged; a failed fetch is empty+reason, never thrown', async () => {
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  const view = await svc.providerModels('claude');
  assert.equal(view.error, null);
  assert.equal(view.defaultModel, 'fable-5.1');
  assert.equal(view.models[0].defaultThinking, 'high');
  assert.equal(view.models[0].thinking.at(-1)?.label, '极高', 'ultra carries its Chinese label');
  assert.equal(view.models[1].thinking.length, 0, 'haiku has no thinking options');

  daemon.modelLists.claude = { provider: 'claude', models: null, error: '网络断了' };
  const failed = await svc.providerModels('claude');
  assert.equal(failed.models.length, 0);
  assert.equal(failed.error, '网络断了');

  daemon.modelLists.codex = undefined as never;
  const unknown = await svc.providerModels('codex');
  assert.equal(unknown.models.length, 0);
  assert.ok(unknown.error !== null);
});
