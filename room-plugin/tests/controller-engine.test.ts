import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { ControllerEngine } from '../server/controller-engine.ts';

test('T509/G13,G16: owned observation drives activity, immediate permission notices, results and idle delivery', async () => {
  const f = await controllerFixture(), engine = new ControllerEngine(f.service);
  try {
    await engine.start();
    const room = await f.service.create(f.spec);
    f.service.queueHost(room, '开始'); await engine.tick();
    await until(() => f.fake.agents.get(room.state.controller!.agentId!)?.status === 'idle');
    f.fake.responder = () => ({ permission: { name: 'shell' }, gate: new Promise(() => {}) });
    const result = await f.service.dispatch(room, { title: '实现', tier: '标准', workdir: f.copy, brief: f.brief });
    const sent = await f.sent(room), line = sent.line, round = sent.round;
    await until(() => round.sent);
    await engine.tick();
    assert.equal(round.phase, 'permission'); assert.equal(round.checks, null);
    assert.equal(room.state.controller!.notices.filter(n => n.lineId === line.id).length, 1);
    assert.equal(f.fake.readCalls.length, 0);
    const actionAt = round.actionAt;
    await engine.tick(); assert.equal(round.actionAt, actionAt);
    f.fake.agents.get(sent.agentId)!.pending = [];
    await engine.tick();
    await f.fake.emitActivity(sent.agentId, '写文件', '2026-10-03T10:00:00Z');
    assert.equal(round.action, '写文件'); assert.equal(round.actionAt, '2026-10-03T10:00:00Z');
    fs.writeFileSync(path.join(f.copy, 'DELIVERY.md'), '## 回报\n已经写文件。\n自检退出码: 0');
    const stamp = new Date(Date.parse(round.startedAt!) + 1000); fs.utimesSync(path.join(f.copy, 'DELIVERY.md'), stamp, stamp);
    f.fake.agents.get(sent.agentId)!.status = 'idle'; await engine.tick();
    assert.ok(room.state.controller!.lines[0].rounds[0].checks?.some(check => check.name === '回合正常结束' && check.status === 'passed')); assert.ok(round.idleSince);
    assert.equal(room.state.controller!.notices.filter(n => n.kind === 'result' && n.lineId === line.id).length, 1);
    await engine.tick(); assert.equal(room.state.controller!.notices.filter(n => n.kind === 'result').length, 1);
    assert.ok(f.fake.watched.every(id => f.fake.isLive(id)));
  } finally { await engine.stop(); f.cleanup(); }
  assert.equal(f.fake.observers.size, 0);
});

test('T509: observation errors pause the clock; reconnect reconciles files without any closed timeline read', async () => {
  const f = await controllerFixture(), engine = new ControllerEngine(f.service);
  try {
    await engine.start(); f.fake.responder = () => ({ gate: new Promise(() => {}) });
    const room = await f.service.create(f.spec); await f.service.dispatch(room, { title: '实现', tier: '标准', workdir: f.copy, brief: f.brief });
    const round = room.state.controller!.lines[0].rounds[0]; await until(() => round.sent);
    await f.fake.emitError('connection lost');
    assert.equal(f.service.health().ready, false); assert.equal(round.unobserved, true);
    f.fake.restart(); await f.fake.emitSnapshot();
    assert.equal(round.phase, 'interrupted'); assert.equal(f.service.health().ready, true);
    assert.equal(f.fake.readCalls.length + f.fake.turnReads.length, 0);
  } finally { await engine.stop(); f.cleanup(); }
});
