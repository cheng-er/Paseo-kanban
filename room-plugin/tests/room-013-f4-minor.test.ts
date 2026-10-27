import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { buildControllerView } from '../shared/core/controller-view.ts';
import { decidedElsewhereText } from '../shared/core/decision-feedback.ts';

const hhmm = (iso: string) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

test('F4-A5 a dialog decided on another device names the outcome and the device-local time', async () => {
  const f = await controllerFixture();
  try {
    f.fake.responder = () => ({ gate: new Promise(() => {}) });
    const room = await f.service.create(f.spec);
    const pending = await f.service.dispatch(room, { title: 'a5', tier: '高风险', brief: f.brief, workdir: f.copy });
    await f.service.decide(room, pending.pendingId!, false, 'no', room.state.lastSeq, 'a5-decision');
    const view = buildControllerView(room.state, room.events, undefined, f.service.health());
    const hit = view.decided!.find(d => d.id === pending.pendingId)!;
    assert.equal(hit.approved, false);
    assert.ok(hit.decidedAt, 'the decision instant travels with the view');
    assert.equal(decidedElsewhereText(view.decided, [pending.pendingId!]), `已在另一台设备处理：不派（${hhmm(hit.decidedAt!)}）`);
  } finally { f.cleanup(); }
});

test('F4-A5 wording for approved, unknown time and unknown request', () => {
  const at = '2026-10-09T01:41:00.000Z';
  assert.equal(decidedElsewhereText([{ id: 'p', approved: true, decidedAt: at }], ['p']), `已在另一台设备处理：已同意（${hhmm(at)}）`);
  assert.equal(decidedElsewhereText([{ id: 'p', approved: true, decidedAt: null }], ['p']), '已在另一台设备处理：已同意');
  assert.equal(decidedElsewhereText([], ['p']), '已在另一台设备处理');
});

import { cachePartition } from '../shared/core/client-cache.ts';
import * as cacheCore from '../shared/core/client-cache.ts';
import * as feedback from '../shared/core/decision-feedback.ts';
import { hookRuntime, clientModule, flushHooks } from './helpers/hook-runtime.ts';
import { panelHarness } from './helpers/panel-harness.ts';
import { menuSendingText } from '../shared/core/controller-presentation.ts';

function actionClient(partition: any, call: any, query: any, ids: () => string) {
  const runtime = hookRuntime();
  const module = clientModule('client/controller-api.ts', { react: runtime.react, './cache-scope.tsx': { useCachePartition: () => partition, resourceKey:(p:any,r:string)=>['discussion-room',p.hostId,p.version,r] }, '../shared/core/client-cache.ts': cacheCore, '../shared/contracts.ts': { controllerActRpc: 'act', controllerRequestRpc: 'query' }, './rpc.ts': { useRpc: (contract: any) => contract === 'act' ? call : query }, '@tanstack/react-query': { useQueryClient: () => ({ invalidateQueries: async () => {} }) }, 'react-native': { AppState: { addEventListener: () => ({ remove() {} }) } }, './api.ts': { newRequestId: ids, isTimeout: () => true }, '../shared/core/decision-feedback.ts': feedback });
  return { ...runtime, read: () => runtime.render(() => module.useControllerActions('room')) };
}

test('F4-I2 the red "结果未确认" clears by itself once the request lands, even when another card confirmed it', async () => {
  const p = cachePartition({ partitions: {} }, 'h', 'v');
  let landed = false, next = 0;
  const call = async () => { throw Error('timeout'); };
  const query = async () => landed ? { status: 'completed', reply: { ok: true, seq: 12, code: null, error: null }, error: null } : { status: 'missing', reply: null, error: null };
  const panel = actionClient(p, call, query, () => 'req-' + (++next));
  const card = actionClient(p, call, query, () => 'req-' + (++next));
  try {
    assert.equal(await panel.read().run('pause', {}, 7), false);
    assert.match(panel.read().error, /结果未确认/);
    landed = true;
    await card.read().recover();
    await flushHooks();
    assert.equal(panel.read().unconfirmed, null);
    assert.equal(panel.read().error, null, 'the error belonged to a request that has now landed');
  } finally { panel.dispose(); card.dispose(); }
});

test('F4-I2 a genuine failure reported after recovery stays visible', async () => {
  const p = cachePartition({ partitions: {} }, 'h', 'v');
  let landed = false;
  const call = async () => { throw Error('timeout'); };
  const query = async () => landed ? { status: 'completed', reply: { ok: false, seq: null, code: 'stale', error: '房间已变化' }, error: null } : { status: 'missing', reply: null, error: null };
  const panel = actionClient(p, call, query, () => 'req-1');
  try {
    await panel.read().run('pause', {}, 7);
    landed = true;
    await panel.read().recover();
    await flushHooks();
    assert.equal(panel.read().error, '房间已变化');
  } finally { panel.dispose(); }
});

test('F4-I2 pausing from the room menu shows 发送中 while in flight', () => {
  assert.equal(menuSendingText(new Set(['pause'])), '正在暂停整个房间 · 发送中…');
  assert.equal(menuSendingText(new Set(['unpause'])), '正在恢复房间 · 发送中…');
  assert.equal(menuSendingText(new Set(['say'])), null, 'actions with their own button keep their own label');
  const h = panelHarness();
  try {
    assert.equal(h.find('Text', p => p.testID === 'panel-menu-sending'), undefined);
    h.actions.pendingActions = new Set(['pause']); h.render();
    assert.equal(h.find('Text', p => p.testID === 'panel-menu-sending')?.props.children, '正在暂停整个房间 · 发送中…');
  } finally { h.dispose(); }
});

test('F4-banner a banner cleared by controller activity names the activity, so the recovered card says what moved', async () => {
  let now = 0;
  const f = await controllerFixture({ clock: () => now });
  try {
    const room = await f.service.create(f.spec), id = room.state.controller!.agentId!;
    f.fake.responder = () => ({ reply: 'done' });
    await f.service.dispatch(room, { title: 'x', tier: '照做', brief: f.brief, workdir: f.copy }); await f.sent(room);
    f.fake.responder = a => a.id === id ? { gate: new Promise<void>(() => {}) } : { reply: 'done' };
    f.fake.nativeSend(id, 'long', { gate: new Promise<void>(() => {}) });
    room.append({ event: 'notice_queued', notice_id: 'r1', message_id: 'dr-r1', line_id: null, round: null, kind: 'result', text: 'one' });
    f.service.reconcileControllerSilence(room, await f.fake.listAgents()); now = 660000; f.service.reconcileControllerSilence(room, await f.fake.listAgents());
    assert.ok(room.state.controller!.silence?.banner, 'banner shown');
    await f.service.activity(id, '工具：Terminal', new Date(Date.parse(room.state.controller!.silence!.since) + 700000).toISOString());
    const cleared = room.events.findLast(e => e.event === 'controller_banner_cleared') as any;
    assert.equal(cleared?.reason, '总控有了新动静（工具：Terminal）');
  } finally { f.cleanup(); }
});

import { hostErrorText } from '../shared/core/host-error.ts';
import { receiptFacts } from '../shared/core/dispatch-receipt.ts';
import { roomCards } from '../shared/core/room-cards.ts';

test('F4-I4 host errors read in Chinese; unknown English text is not echoed', () => {
  assert.equal(hostErrorText(`Couldn't confirm model "claude-haiku-4-5" with the API. Try again, or run /model to see available models.`), '宿主没能向服务方确认模型 claude-haiku-4-5，可能当前账号不能用它');
  assert.equal(hostErrorText('Something odd happened'), '宿主报错（原文见这条线的详情）');
  assert.equal(hostErrorText('原会话已关闭，不能调整配置'), '原会话已关闭，不能调整配置');
});

test('F4-I4 a failed dispatch puts a Chinese, line-scoped error at the top that goes away once the line is handled', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await f.service.dispatch(room, { title: 'x', tier: '复杂', workdir: f.copy, brief: f.brief });
    const impl = await f.sent(room), agent = f.fake.agents.get(impl.agentId)!, line = impl.line;
    await until(() => impl.round.sent && agent.status === 'idle');
    const other = 'gpt-6-astra';
    (f.fake.modelLists.codex as any).models.push({ id: other, label: 'Astra', thinkingOptions: ['low', 'xhigh'].map(id => ({ id, label: id })) });
    f.fake.applyConfigErrors.set('*', `Couldn't confirm model "${other}" with the API. Try again, or run /model to see available models.`);
    await f.service.rework(room, line.id, '', false, undefined, undefined, other);
    const round = line.rounds.at(-1)!;
    await until(() => round.phase === 'error' || !!round.aborted, 5000, 'round failed');
    assert.equal(round.aborted ?? null, null, 'a host error leaves the round failed, not aborted');
    const error = f.service.health(room.id).error!;
    assert.match(error, new RegExp(`^L1 第 ${round.n} 轮没派出去：宿主没能向服务方确认模型 ${other}`));
    assert.doesNotMatch(error, /Couldn't/);
    const card = roomCards(room.state, room.events).find(c => c.id.endsWith(`dispatch-L1-${round.n}`));
    if (card) assert.match(card.data.title, /派出失败/, 'the dispatch card follows the failed round');
    assert.equal(round.config.name, 'Astra · 复杂', 'the tier name follows the picked model');
    await f.service.abandonRound(room, line.id, '主持人放弃');
    assert.equal(f.service.health(room.id).error, null, 'handled line clears the top error');
  } finally { f.cleanup(); }
});

test('F4-I4 a hand-picked model is shown with the tier alias, not the tier name of another model', () => {
  const config: any = { name: 'Haiku 5.5 · 照做', alias: '照做', provider: 'claude', model: 'claude-haiku-4-5', thinking: null };
  const facts = receiptFacts({ requested: { tier: 'Haiku 5.5 · 照做', model: 'claude-haiku-4-5', config }, effective: config, actual: null, session: '原会话', commandId: null } as any);
  assert.equal(facts[0], '请求：照做 · claude-haiku-4-5');
  assert.match(facts[2], /^实际：模型未知 · /, 'no "实际：实际模型未知"');
});

test('F4-I3 the rules conflict text says what 载入当前规则 does: it drops the edit', async () => {
  const fs = await import('node:fs'); const { URL: NodeURL } = await import('node:url');
  const source = fs.readFileSync(new NodeURL('../client/controller-rules.tsx', import.meta.url), 'utf8');
  assert.equal(source.includes('当前编辑仍保留'), false);
  assert.match(source, /点「载入当前规则」会丢掉你这次的编辑/);
  assert.match(source, /label="载入当前规则" onPress=\{\(\)=>\{setDraft\(structuredClone\(view\.rules\)\)/, 'the button really replaces the draft');
});

import { panelProgress } from '../shared/core/panel-progress.ts';
import { ControllerRpc } from '../server/controller-rpc.ts';

test('F4-m2 the pill count equals the panel title "N 等你", including a failed line', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), rpc = new ControllerRpc(f.service);
    await f.service.dispatch(room, { title: 'x', tier: '复杂', workdir: f.copy, brief: f.brief });
    const impl = await f.sent(room), agent = f.fake.agents.get(impl.agentId)!;
    await until(() => impl.round.sent && agent.status === 'idle');
    (f.fake.modelLists.codex as any).models.push({ id: 'gpt-6-astra', label: 'Astra', thinkingOptions: [{ id: 'xhigh', label: 'xhigh' }] });
    f.fake.applyConfigErrors.set('*', 'boom');
    await f.service.rework(room, impl.line.id, '', false, undefined, undefined, 'gpt-6-astra');
    await until(() => impl.line.rounds.at(-1)!.phase === 'error', 5000, 'round failed');
    const view = buildControllerView(room.state, room.events, undefined, f.service.health(room.id), Date.now(), await f.fake.listAgents());
    const title = panelProgress(view).counts.attention;
    assert.equal(title, 1, 'panel title says 1 等你');
    assert.equal(view.waitingCount, title);
    const entries: any[] = (await rpc.entries() as any).entries ?? await rpc.entries();
    const mine = entries.find(e => e.role === 'controller' && e.roomId === room.id);
    assert.equal(mine.attentionCount, title);
    assert.match(mine.label, new RegExp(`${title} 件等你`));
  } finally { f.cleanup(); }
});

