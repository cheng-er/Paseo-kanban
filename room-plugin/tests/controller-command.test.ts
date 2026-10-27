import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { ControllerService } from '../server/controller.ts';
import { RoomStore } from '../server/store.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('T511/G14: simultaneous takeovers share the dispatch serialization boundary', async () => {
  const f = await controllerFixture();
  try {
    const first = await f.service.create(f.spec), id = first.state.controller!.agentId!;
    first.append({ event: 'room_closed', outcome: 'finished', sessions: 'kept' });
    const results = await Promise.allSettled(['one', 'two'].map(name => f.service.create({ ...f.spec, shortName: name, recordDir: path.join(f.project, name), controller: { source: 'existing', agentId: id } })));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal([...f.store.rooms.values()].filter(r => !r.state.closed && r.state.controller?.agentId === id).length, 1);
  } finally { f.cleanup(); }
});

test('T511/G14: an in-flight command joins by number, rejects conflicting input, and can be queried after reload', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), callerId = room.state.controller!.agentId!;
    const input = { requestId: 'cmd-same', roomId: room.id, command: 'dispatch', line: null, callerId, options: { title: '实现', tier: '标准', brief: f.brief, workdir: f.copy } };
    const [one, two] = await Promise.all([f.service.command(input), f.service.command(input)]);
    assert.equal(one.ok, true); assert.equal(two.line, one.line); assert.equal(room.state.controller!.lines.length, 1);
    await until(() => f.fake.agents.size === 2);
    const conflict = await f.service.command({ ...input, options: { ...input.options, title: '不同任务' } });
    assert.equal(conflict.ok, false); assert.match(conflict.error!, /编号.*不同/);
    await until(() => room.state.controller!.lines[0].rounds[0].sent);
    const store = new RoomStore(() => {}); store.loadAll(() => {});
    const next = new ControllerService({ adapter: f.fake, store, catalog: f.catalog, commandPath:f.service.commandPath,tierSettings:f.service.tierSettings });
    next.recordsLoaded(); await next.restore();
    assert.equal(next.commandResult(room.id, input.requestId).line, one.line);
    const repeat = await next.command(input); assert.equal(repeat.line, one.line); assert.equal(f.fake.agents.size, 2);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('T511/G14: a crash after dispatch reservation resumes that round instead of dispatching a second line', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), original = f.fake.createAgent.bind(f.fake);
    f.fake.createAgent = async () => { throw Error('connection timed out'); };
    const input = { requestId: 'cmd-recover', roomId: room.id, command: 'dispatch', line: null, callerId: room.state.controller!.agentId!, options: { title: '实现', tier: '标准', brief: f.brief, workdir: f.copy } };
    const pending = await f.service.command(input);
    assert.equal(pending.status, 'dispatching');
    await until(() => !!room.state.controller!.lines[0].rounds[0].dispatchUnknown || room.state.controller!.lines[0].rounds[0].sent);
    f.fake.createAgent = original;
    const store = new RoomStore(() => {}); store.loadAll(() => {});
    const next = new ControllerService({ adapter: f.fake, store, catalog: f.catalog, commandPath:f.service.commandPath,tierSettings:f.service.tierSettings });
    next.recordsLoaded(); await next.restore();
    await until(() => store.get(room.id)!.state.controller!.lines[0].rounds[0].sent);
    const result = await next.command(input);
    assert.equal(result.ok, true); assert.equal(store.get(room.id)!.state.controller!.lines.length, 1); assert.equal(f.fake.agents.size, 2);
    assert.deepEqual(validateEvents(store.get(room.id)!.events), []);
  } finally { f.cleanup(); }
});
