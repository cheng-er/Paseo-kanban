import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('T504/G15: a rewritten workspace directory aborts before any task session is created', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), original = f.fake.createWorkspace.bind(f.fake);
    f.fake.createWorkspace = async (_, title) => original(f.project, title);
    const out = await f.service.dispatch(room, { title: '实现', tier: '标准', brief: f.brief, workdir: f.copy });
    assert.equal(out.status, 'dispatching');
    const round = room.state.controller!.lines[0].rounds[0];
    await until(() => !!round.aborted, 5000, 'workspace verification abort'); assert.match(round.aborted!, /实际工作区目录/);
    assert.equal(f.fake.agents.size, 1);
    assert.equal(round.phase, 'error');
    await assert.rejects(f.service.ensureRound(room, room.state.controller!.lines[0], round), /中止/);
    assert.equal(f.fake.agents.size, 1);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('T504/G15: actual session configuration and labels are checked before the first message', async () => {
  for (const field of ['provider', 'model', 'thinking', 'mode', 'cwd', 'workspaceId', 'labels'] as const) {
    const f = await controllerFixture();
    try {
      const room = await f.service.create(f.spec), original = f.fake.createAgent.bind(f.fake);
      f.fake.createAgent = async input => {
        const id = await original(input), agent = f.fake.agents.get(id)!;
        if (field === 'labels') agent.labels = {};
        else agent[field] = field === 'cwd' ? f.project : 'rewritten';
        return id;
      };
      const out = await f.service.dispatch(room, { title: '实现', tier: '标准', brief: f.brief, workdir: f.copy });
      assert.equal(out.status, 'dispatching');
      const round = room.state.controller!.lines[0].rounds[0];
      await until(() => !!round.aborted, 5000, `session verification abort (${field})`); assert.match(round.aborted!, /实际会话/, field);
      const worker = [...f.fake.agents.values()].at(-1)!;
      assert.equal(worker.sends.length, 0, field);
      assert.equal(round.phase, 'error');
      assert.deepEqual(validateEvents(room.events), []);
    } finally { f.cleanup(); }
  }
});

test('T504/G15: ..cache is inside the main directory and unresolved returned paths fail closed', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), inside = path.join(f.project, '..cache'); fs.mkdirSync(inside);
    await assert.rejects(f.service.dispatch(room, { title: '实现', tier: '标准', brief: f.brief, workdir: inside }), /主工作区里面/);
    const original = f.fake.createWorkspace.bind(f.fake);
    f.fake.createWorkspace = async (_, title) => original(path.join(f.home, 'not-created'), title);
    const out = await f.service.dispatch(room, { title: '实现', tier: '标准', brief: f.brief, workdir: f.copy });
    assert.equal(out.status, 'dispatching');
    const round = room.state.controller!.lines[0].rounds[0];
    await until(() => !!round.aborted, 5000, 'workspace path verification abort'); assert.match(round.aborted!, /实际工作区目录/);
    assert.equal(f.fake.agents.size, 1);
  } finally { f.cleanup(); }
});
