import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { ControllerService } from '../server/controller.ts';
import { RoomStore } from '../server/store.ts';
import { SendError } from '../server/adapter/paseo.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('T511: an agent created before round_started survives reload without duplicate creation or timeline reads', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), append = room.append.bind(room);
    room.append = draft => { if (draft.event === 'round_started') throw Error('disk fault'); return append(draft); };
    const out = await f.service.dispatch(room, { title: '实现', tier: '标准', brief: f.brief, workdir: f.copy });
    assert.equal(out.status, 'dispatching');
    await until(() => [...f.fake.agents.values()].some(a => a.labels?.['discussion-room.line']));
    await f.service.resources.run('resources', () => Promise.resolve());
    const before = f.fake.agents.size;
    const store = new RoomStore(() => {}); store.loadAll(() => {});
    const next = new ControllerService({ adapter: f.fake, store, catalog: f.catalog, commandPath:f.service.commandPath,tierSettings:f.service.tierSettings }), loaded = store.get(room.id)!;
    await next.ensureRound(loaded, loaded.state.controller!.lines[0], loaded.state.controller!.lines[0].rounds[0]);
    assert.equal(f.fake.agents.size, before); assert.equal(f.fake.readCalls.length, 0); assert.equal(f.fake.turnReads.length, 0);
    assert.equal(f.fake.userMessages(loaded.state.controller!.lines[0].rounds[0].agentId!), 1);
    assert.deepEqual(validateEvents(loaded.events), []);
  } finally { f.cleanup(); }
});

test('T511/G10: unknown creation adopts the uniquely tagged partial session, or records a new key when none exists', async () => {
  for (const partial of [false, true]) {
    const f = await controllerFixture();
    try {
      const room = await f.service.create(f.spec), original = f.fake.createAgent.bind(f.fake), attempts: string[] = [];
      f.fake.createAgent = async input => {
        attempts.push(input.idempotencyKey);
        if (attempts.length === 1) {
          if (partial) await original(input);
          throw new SendError('agent_request_outcome_unknown', 'outcome_unknown');
        }
        return original(input);
      };
      const result = await f.service.dispatch(room, { title: '实现', tier: '标准', brief: f.brief, workdir: f.copy });
      assert.equal(result.status, 'dispatching');
      const sent = await f.sent(room);
      assert.equal(f.fake.agents.size, 2);
      assert.equal(attempts.length, partial ? 1 : 2);
      if (!partial) assert.notEqual(attempts[0], attempts[1]);
      const recovery = room.events.find(e => e.event === 'round_creation_recovered');
      assert.ok(recovery?.event === 'round_creation_recovered');
      assert.equal(recovery.adopted_agent_id, partial ? sent.agentId : null);
      assert.deepEqual(validateEvents(room.events), []);
    } finally { f.cleanup(); }
  }
});
