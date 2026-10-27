import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';

test('T503: dispatch, original rework, fresh review and done preserve line identity and workspace ownership', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), c = room.state.controller!;
    const first = await f.service.dispatch(room, { title: '实现', brief: f.brief, tier: '复杂', workdir: f.copy, fast: true });
    const impl = await f.sent(room), agent = f.fake.agents.get(impl.agentId)!;
    assert.equal(agent.provider, 'codex'); assert.equal(agent.model, 'gpt-6.1-sol'); assert.equal(agent.thinking, 'xhigh'); assert.equal(agent.fast, true);
    assert.equal(agent.cwd, f.copy); assert.equal(agent.labels!['discussion-room.room'], room.id); assert.equal(agent.labels!['discussion-room.line'], first.line); assert.equal(agent.labels!['discussion-room.round'], '1'); assert.equal(agent.labels!['paseo.parent-agent-id'], c.agentId);
    assert.match(agent.timeline[0].text!, /只在副本里写文件/); assert.match(agent.timeline[0].text!, /DELIVERY.md/);
    await until(() => impl.round.sent && agent.status === 'idle');
    const rework = await f.service.rework(room, impl.line.id, f.brief, false);
    const s2 = await f.sent(room); assert.equal(s2.agentId, impl.agentId); assert.equal(c.lines[0].rounds.length, 2);
    await until(() => s2.round.sent && agent.status === 'idle');
    const review = await f.service.review(room, impl.line.id, f.brief);
    const rv = await f.sent(room); assert.notEqual(rv.agentId, impl.agentId); assert.equal(c.lines[0].rounds[2].role, 'review');
    assert.equal(f.fake.agents.get(rv.agentId)!.fast, false); assert.match(f.fake.agents.get(rv.agentId)!.timeline[0].text!, /REVIEW.md/);
    await until(() => rv.round.sent && f.fake.agents.get(rv.agentId)!.status === 'idle');
    await f.service.done(room, impl.line.id, { commit: 'abc', note: '总控决定通过' });
    assert.equal(c.lines[0].done, true);
    for (const r of c.lines[0].rounds) assert.equal(!!f.fake.agents.get(r.agentId!)!.archivedAt,r.role==='implementation');
    await f.service.sessionArchiver.run(room);
    for (const r of c.lines[0].rounds) if (r.ownedWorkspace) assert.equal(f.fake.workspaces.get(r.workspaceId!)!.archived, r.role==='implementation');
    assert.equal(f.fake.workspaces.get(f.spec.workspaceId)!.archived, false);
  } finally { f.cleanup(); }
});

test('T504: approval decisions and refusals are recorded; pending requests do not consume capacity', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), input = { title: '风险', brief: f.brief, tier: '高风险', workdir: f.copy };
    const pending = await f.service.dispatch(room, input);
    assert.equal(pending.status, 'pending'); assert.equal(room.state.controller!.lines.length, 0);
    const rejected = await f.service.decide(room, pending.pendingId!, false, '先不要做');
    assert.equal(rejected.status, 'rejected'); assert.equal(room.state.controller!.lines.length, 0);
    const next = await f.service.dispatch(room, input), approved = await f.service.decide(room, next.pendingId!, true, '可以');
    assert.equal(approved.status, 'dispatching'); await f.sent(room);
    const other = path.join(f.home, 'other'); fs.mkdirSync(other);
    await assert.rejects(f.service.dispatch(room, { ...input, workdir: other, brief: path.join(f.home, 'missing') }), /任务单文件不存在/);
    assert.ok(room.events.some(e => e.event === 'dispatch_rejected'));
    assert.equal(room.events.filter(e => e.event === 'dispatch_decided').length, 2);
  } finally { f.cleanup(); }
});

test('A-I2/R503: server rejects relative paths and any ancestor of the main workspace', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), input = {title:'目录',tier:'标准',workdir:f.copy,brief:f.brief};
    await assert.rejects(f.service.dispatch(room, {...input,workdir:path.relative(process.cwd(),f.copy)}), /绝对路径/);
    await assert.rejects(f.service.dispatch(room, {...input,brief:path.relative(process.cwd(),f.brief)}), /绝对路径/);
    await assert.rejects(f.service.dispatch(room, {...input,workdir:path.dirname(f.spec.projectDir)}), /主工作区/);
    assert.equal(room.state.controller!.lines.length, 0);
  } finally { f.cleanup(); }
});

test('T503: stale idle or known oversized context requires explicit new session; unavailable usage does not guess', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), first = await f.service.dispatch(room, { title: '实现', brief: f.brief, tier: '照做', workdir: f.copy });
    const impl = await f.sent(room), a = f.fake.agents.get(impl.agentId)!;
    assert.equal(a.terminal, false); assert.equal(a.model, 'swe-2-max'); await until(() => impl.round.sent && a.status === 'idle');
    a.lastUsage = { contextWindowUsedTokens: 300001 };
    await assert.rejects(f.service.rework(room, impl.line.id, f.brief, false), /--new-session/);
    const fresh = await f.service.rework(room, impl.line.id, f.brief, true); const s2 = await f.sent(room); assert.notEqual(s2.agentId, impl.agentId);
    await until(() => s2.round.sent && f.fake.agents.get(s2.agentId)!.status === 'idle');
    f.fake.observed.clear();
    const reused = await f.service.rework(room, impl.line.id, f.brief, false); const s3 = await f.sent(room); assert.equal(s3.agentId, s2.agentId);
  } finally { f.cleanup(); }
});
