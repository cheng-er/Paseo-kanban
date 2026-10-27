import test from 'node:test';
import assert from 'node:assert/strict';
import { PaseoAdapter } from '../server/adapter/paseo.ts';
import type { WorkerConnection } from '../server/adapter/connection.ts';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { defaultControllerRules, resolveTier } from '../shared/core/controller.ts';
import { buildControllerView } from '../shared/core/controller-view.ts';
import { providerTransport } from '../shared/core/transport.ts';

test('T700/R613 all ACP transports, custom inheritance and unknown disable host terminal', async () => {
  assert.deepEqual(providerTransport('custom',{custom:{extends:'acp'}}),{transport:'acp',source:'custom 继承 acp：已核实的内置 ACP 接入'});
  for (const provider of ['devin','kimi','grok','copilot','custom','unknown','claude','codex']) {
    let config: any;
    const adapter = new PaseoAdapter({raw:{getDaemonConfig:async()=>({config:{providers:{custom:{extends:'copilot'}}}}),createAgent:async(input:any)=>{config=input.config;return {id:'a'};},setAgentFeature:async()=>{}}} as unknown as WorkerConnection);
    await adapter.createAgent({provider,model:null,thinking:null,mode:null,cwd:'D:/project',title:'test',env:{},idempotencyKey:'test',terminal:true});
    if (['claude','codex'].includes(provider)) assert.equal(config.providerOptions, undefined);
    else assert.equal(config.providerOptions?.clientCapabilities?.terminal, false, provider);
  }
});

test('T700/R614 one persistent quiet episode; activity withdraws queued notice and starts a new episode', async () => {
  const f=await controllerFixture();
  try {
    f.fake.responder=()=>({gate:new Promise(()=>{})});
    const room=await f.service.create(f.spec), result=await f.service.dispatch(room,{title:'quiet',tier:'标准',brief:f.brief,workdir:f.copy});
    const impl=await f.sent(room);await until(()=>impl.round.sent);
    const round=impl.round, since=Date.parse(round.observedSince!);
    f.service.reconcileQuiet(room,since+599999);
    assert.equal(round.quietEpisode,undefined);
    f.service.reconcileQuiet(room,since+600001);
    const episode=round.quietEpisode!;
    f.service.reconcileQuiet(room,since+700000);
    assert.equal(room.state.controller!.notices.filter(n=>n.id===episode).length,1);
    assert.equal(round.phase,'running');
    await f.service.activity(impl.agentId,'tool: write',new Date(since+700001).toISOString());
    assert.equal(round.quietEpisode,null);
    assert.equal(room.state.controller!.notices.find(n=>n.id===episode)!.status,'withdrawn');
    assert.ok(!buildControllerView(room.state,room.events,undefined,f.service.health()).notices.some(n=>n.id===episode));
    f.service.reconcileQuiet(room,since+1300002);
    assert.notEqual(round.quietEpisode,episode);
    round.phase='permission'; f.service.reconcileQuiet(room,since+2000000);
    assert.equal(round.quietEpisode,null);
  } finally {f.cleanup();}
});

test('T700/R610 new rooms use R707 named defaults and old defaults retain their names', async () => {
  const f=await controllerFixture();
  try {
    const room=await f.service.create(f.spec), rules=room.state.controller!.rules;
    assert.deepEqual(rules.tiers.map(t=>[t.provider,t.model]),[['devin','swe-2-max'],['devin','swe-2-max'],['codex','gpt-6.1-sol'],['claude','opus'],['claude','opus']]);
    assert.ok(rules.tiers.every(t=>/SWE-2|Sol|Opus/.test(t.name)));
    assert.equal(new Set(rules.tiers.map(t=>t.name)).size,5);
    assert.equal(resolveTier(rules,'高风险','implementation').approval,true);
    assert.equal(resolveTier(rules,'终验','review').independent,true);
    assert.deepEqual(defaultControllerRules().tiers.map(t=>t.name),['照做','标准','复杂','高风险','终验']);
  } finally {f.cleanup();}
});
