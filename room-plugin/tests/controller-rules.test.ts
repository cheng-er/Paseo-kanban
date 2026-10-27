import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultControllerRules, resolveTier } from '../shared/core/controller.ts';
import { controllerFixture } from './helpers/controller-fixture.ts';

test('T503: default tiers, temporary remap, date switches and fast constraints match the approved table', () => {
  const rules = defaultControllerRules();
  assert.deepEqual(rules.tiers.map(t => t.name), ['照做', '标准', '复杂', '高风险', '终验']);
  assert.equal(rules.temporary.length, 2); assert.equal(rules.guidance.length, 5);
  assert.equal(resolveTier(rules, '复杂', 'implementation').provider, 'codex');
  assert.equal(resolveTier(rules, '复杂', 'implementation', false, '2026-09-29').provider, 'claude');
  assert.equal(resolveTier(rules, '标准', 'implementation', true).fast, true);
  assert.equal(resolveTier(rules, '终验', 'review', true).fast, true);
  assert.equal(resolveTier(rules, '终验', 'review').independent, true);
  const devin = resolveTier(rules, '照做', 'implementation');
  assert.equal(devin.model, 'swe-2-max'); assert.equal(devin.terminal, false);
  assert.equal(resolveTier(rules, '高风险', 'implementation').approval, true);
  rules.temporary.push({ id: 'cycle', name: 'cycle', kind: 'remap', since: '2026-01-01', enabled: true, from: '标准', to: '复杂', text: '' });
  assert.throws(() => resolveTier(rules, '复杂', 'implementation'), /循环/);
});

test('T503: shared settings validation rejects unknown models and unsupported thinking while room tiers stay historical', async () => {
 const f=await controllerFixture();try{
  const tier={...f.tiers[0],provider:'claude',model:'haiku',thinking:null};
  const values={providers:{claude:{controller:true,task:true,controllerReason:'',taskReason:''}},tiers:[tier]};
  await assert.rejects((f.service as any).validateSettings({...values,tiers:[{...tier,model:'missing-model'}]}),/模型 missing-model 不在 claude 的清单里/);
  await assert.rejects((f.service as any).validateSettings({...values,tiers:[{...tier,thinking:'unsupported'}]}),/模型 Haiku 不能调思考强度/);
  await (f.service as any).validateSettings(values);
  (f.service as any).providerPolicy=async()=>({claude:{...values.providers.claude,task:false}});
  await (f.service as any).validateSettings(values);
  await assert.rejects((f.service as any).validateSettings({...values,providers:{claude:{...values.providers.claude,taskModels:[]}}}),/不在执行可用清单/);
  const room=await f.service.create(f.spec),before=structuredClone(room.state.controller!.rules.tiers),rules=structuredClone(room.state.controller!.rules);
  rules.tiers[2].thinking='missing';rules.policies.maxRunning=2;
  f.fake.modelLists.codex={models:null,error:'暂不可用'};
  await f.service.changeRules(room,rules,null);
  assert.deepEqual(room.state.controller!.rules.tiers,before);assert.equal(room.state.controller!.rules.policies.maxRunning,2);
 }finally{f.cleanup();}
});
