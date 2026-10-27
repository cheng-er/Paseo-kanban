import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { validateEvents } from '../shared/core/validate.ts';

/** A hang must fail the test, never the runner. */
function within<T>(promise: Promise<T>, ms = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('stuck: did not settle')), ms); timer.unref();
    promise.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

test('0.13.2 m1 建工作区期间停止：不调用 createAgent，自建工作区归档', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    const entered = f.fake.createEntered;
    const original = f.fake.createWorkspace.bind(f.fake);
    let release!: () => void; const gate = new Promise<void>(r => { release = r; });
    let holding = false;
    f.fake.createWorkspace = async (cwd: string, title: string, key?: string) => { const id = await original(cwd, title, key); if (key) { holding = true; await gate; } return id; };
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => holding, 5000, 'inside createWorkspace');
    const stop = await within(f.service.stop(room, line.id));
    assert.equal(stop.ok, true);
    assert.ok(round.aborted);
    release();
    await until(() => f.fake.log.some(l => l.startsWith('archive workspace') && round.workspaceId && l.includes(round.workspaceId)), 5000, 'own workspace archived');
    await new Promise(r => setTimeout(r, 100));
    assert.equal(f.fake.createEntered, entered, '不调用 createAgent');
    assert.equal(round.agentId, null);
    assert.equal(round.sent, false);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});
