import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { currentRound } from '../shared/core/controller.ts';

test('F2-I9 派出中点停止：刚建出的会话被取消、不发送、不重复报错，重启也不复活', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    let release!: () => void;
    f.fake.createGate = new Promise<void>(r => { release = r; });
    const result = await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    assert.equal(result.status, 'dispatching');
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => f.fake.createEntered > 1, 5000, 'task createAgent entered');
    const stop = await f.service.stop(room, line.id);
    assert.equal(stop.ok, true, '派出中不得因未建会话而失败');
    release();
    await until(() => !!round.aborted, 5000, 'round aborted');
    assert.equal(round.aborted, '主持人停止');
    await until(() => f.fake.log.some(l => l.startsWith('cancel ')), 5000, 'cancel created session');
    const agentId = [...f.fake.agents.values()].find(a => a.labels?.['discussion-room.line'] === line.id)!.id;
    assert.equal(f.fake.userMessages(agentId), 0, '中止后不得发出任务文本');
    assert.equal(round.sent, false);
    assert.equal(round.agentId, null);
    assert.ok(round.workspaceId && f.fake.workspaces.get(round.workspaceId)?.archived, '自有工作区已归档');
    assert.equal(f.service.health(room.id).error, null, '已中止轮次不得再报房间错误');
    f.fake.restart();
    await f.service.restore();
    assert.equal(round.sent, false);
    assert.equal(f.fake.userMessages(agentId), 0, '重启不得复活已停止轮次');
  } finally { f.cleanup(); }
});

test('F2-I9 派出中点放弃：拿创建锁串行化，建完后有序停下', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    let release!: () => void;
    f.fake.createGate = new Promise<void>(r => { release = r; });
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => f.fake.createEntered > 1, 5000, 'task createAgent entered');
    const abandoning = f.service.abandonRound(room, line.id, '测试放弃');
    release();
    const out = await abandoning;
    assert.equal(out.ok, true);
    await until(() => round.aborted === '测试放弃' || !!round.aborted, 5000, 'aborted');
    assert.equal(room.events.filter(e => e.event === 'round_aborted' && e.line_id === line.id).length, 1, '中止只记一次');
    const agentId = [...f.fake.agents.values()].find(a => a.labels?.['discussion-room.line'] === line.id)!.id;
    assert.ok(f.fake.log.includes(`cancel ${agentId}`), '建出的会话被有序取消');
  } finally { f.cleanup(); }
});

test('F2-I9 重启时有已停止轮次：restore 不得重新派出', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const impl = await f.sent(room);
    await until(() => impl.round.sent);
    await f.service.stop(room, impl.line.id);
    await until(() => ['stopped', 'canceled'].includes(impl.round.phase), 5000, 'stopped');
    const created = f.fake.createInputs.length;
    f.fake.restart();
    await f.service.restore();
    assert.equal(f.fake.createInputs.length, created, 'restore 不得为已停止轮次再建会话');
    assert.equal(f.fake.userMessages(impl.agentId), 1, '不得重发任务文本');
    assert.ok(['stopped', 'canceled', 'error'].includes(impl.round.phase));
  } finally { f.cleanup(); }
});

test('0.18 presets: 模型覆盖后不支持继承的思考强度时明确拒绝，不静默降级', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    // 「终验」档 claude/xhigh；换到不支持思考强度的 haiku（报告的 Haiku 4.5 同型）
    await assert.rejects(f.service.dispatch(room, { title: 't', tier: '终验', model: 'haiku', workdir: f.copy, brief: f.brief }),/模型 Haiku 不能调思考强度/);
    assert.equal(room.state.controller!.lines.length,0);
    assert.equal(f.tiers.find(t=>t.alias==='终验')!.thinking,'xhigh');
    assert.ok(room.events.some(e=>e.event==='dispatch_rejected'&&/不能调思考强度/.test(e.reason)));
  } finally { f.cleanup(); }
});

test('0.17.1 Grok 在派活前明确拒绝，合法模型仍可派出', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await assert.rejects(f.service.dispatch(room, { title: 't', tier: '终验', model: 'grok-4', workdir: f.copy, brief: f.brief }), /Grok：余额已停用/);
    assert.equal(room.state.controller!.lines.length,0);
    const result=await f.service.dispatch(room,{title:'t',tier:'标准',workdir:f.copy,brief:f.brief});
    assert.equal(result.ok,true);
    await until(() => currentRound(room.state.controller!.lines[0])!.sent, 5000, 'valid round sent');
    assert.equal(f.service.health(room.id).error, null, '处理后清掉失败提示');
  } finally { f.cleanup(); }
});
