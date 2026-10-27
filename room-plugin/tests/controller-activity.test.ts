import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { ControllerService } from '../server/controller.ts';
import { until } from './helpers/fake.ts';

test('G18: registered and disconnected services reject create, bind and dispatch until recovery is complete', async () => {
  const f = await controllerFixture();
  try {
    const service = new ControllerService({ adapter: f.fake, store: f.store, catalog: f.catalog, commandPath:f.service.commandPath,tierSettings:f.service.tierSettings });
    assert.equal(service.health().phase, 'registered');
    await assert.rejects(service.create(f.spec), /恢复中/);
    service.recordsLoaded(); assert.equal(service.health().phase, 'records_loaded');
    f.fake.isConnected = false; await assert.rejects(service.restore(), /恢复中/);
    f.fake.isConnected = true; await service.restore(); assert.equal(service.health().phase, 'recovered');
    const room = await service.create(f.spec);
    service.observationLost('期间未观察');
    await assert.rejects(service.dispatch(room, { title: '实现', tier: '标准', brief: f.brief, workdir: f.copy }), /恢复中/);
    await assert.rejects(service.bind(room, room.state.controller!.agentId!, f.spec.workspaceId, false), /恢复中/);
  } finally { f.cleanup(); }
});

test('T509/G16: timeline activity clocks and observation gaps are independent of metadata and own idle end time', async () => {
  const f = await controllerFixture();
  try {
    f.fake.responder = () => ({ gate: new Promise(() => {}) });
    const room = await f.service.create(f.spec), result = await f.service.dispatch(room, { title: '实现', tier: '标准', brief: f.brief, workdir: f.copy });
    const impl = await f.sent(room); await until(() => impl.round.sent);
    const round = room.state.controller!.lines[0].rounds[0];
    await f.service.activity(impl.agentId, '工具：写文件', new Date(Date.parse(round.observedSince!)+1000).toISOString());
    assert.equal(round.actionAt, new Date(Date.parse(round.observedSince!)+1000).toISOString());
    assert.equal(f.service.quiet(round, Date.parse(round.actionAt) + 600001, room), true);
    f.service.observationLost('期间未观察'); assert.equal(round.unobserved, true);
    assert.equal(f.service.quiet(round, Date.parse(round.actionAt) + 600001, room), false);
    assert.equal(f.fake.readCalls.length, 0);
    f.fake.agents.get(impl.agentId)!.status = 'idle';
    f.fake.observed.add(impl.agentId); await f.service.restore();
    await f.service.onTurnEnded(impl.agentId, 'real-end');
    assert.ok(round.idleSince);
    round.idleSince = new Date(Date.now() - 3600001).toISOString();
    await assert.rejects(f.service.rework(room, result.line!, f.brief, false), /--new-session/);
  } finally { f.cleanup(); }
});
