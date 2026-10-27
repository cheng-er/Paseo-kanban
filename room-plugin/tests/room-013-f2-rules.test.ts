import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { ruleChanges } from '../shared/core/controller.ts';

test('F2-I3 room edits cannot rename shared presets or rewrite old ledger names',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),before=structuredClone(room.state.controller!.rules),rules=structuredClone(before);
  rules.tiers[0].name='便宜Haiku · 照做';rules.tiers[0].nameIsGenerated=false;
  assert.deepEqual(await f.service.changeRules(room,rules,null),[]);
  assert.deepEqual(room.state.controller!.rules.tiers,before.tiers);
  f.tiers[0].name='共享自定义名字';
  assert.match(await f.service.introduction(room),/共享自定义名字/);
  assert.deepEqual(room.state.controller!.rules.tiers,before.tiers);
 }finally{f.cleanup();}
});
test('F2-I3 shared model changes preserve user-selected preset names',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec),old=structuredClone(room.state.controller!.rules.tiers),tier=f.tiers.find(t=>t.alias==='终验')!;
  tier.model='haiku';tier.thinking=null;tier.name='我的验收';
  const active=await f.service.effectiveRules(room);
  assert.equal(active.tiers.find(t=>t.alias==='终验')!.name,'我的验收');
  assert.equal(active.tiers.find(t=>t.alias==='终验')!.model,'haiku');
  assert.deepEqual(room.state.controller!.rules.tiers,old);
 }finally{f.cleanup();}
});

test('F2-I3 ruleChanges 按别名匹配：改名+字段变化分列', () => {
  const f = (name: string) => ({ name, alias: '照做', purpose: 'p', provider: 'devin', model: 'm1', thinking: null, mode: 'bypass', fast: false, terminal: false, approval: false, independent: false });
  const before: any = { tiers: [f('SWE-2 · 照做')], temporary: [], policies: { maxRunning: 4 }, guidance: [] };
  const renamed = { ...f('便宜Haiku · 照做'), nameIsGenerated: false };
  const after: any = { tiers: [renamed], temporary: [], policies: { maxRunning: 4 }, guidance: [] };
  const changes = ruleChanges(before, after);
  assert.deepEqual(changes, ['档位 照做 改名：SWE-2 · 照做 → 便宜Haiku · 照做']);
});
