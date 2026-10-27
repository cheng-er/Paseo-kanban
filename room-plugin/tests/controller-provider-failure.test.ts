import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('A-B2/R503/R507: unavailable providers reject dispatch while room policy edits remain available', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    f.fake.assertProvider = async p => { if (p === 'codex') throw Error('提供方 codex 未启用'); };
    await assert.rejects(f.service.dispatch(room, {title:'拒绝',tier:'复杂',workdir:f.copy,brief:f.brief}), /未启用/);
    await f.service.changeRules(room, structuredClone(room.state.controller!.rules), []);
    assert.equal(room.state.controller!.lines.length, 0);
  } finally { f.cleanup(); }
});

test('A-B2/R503/R507: deterministic creation failure aborts its round, archives workspace, and never blocks recovery', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    f.fake.createAgent = async () => { throw Error('提供方 codex 未启用'); };
    const out = await f.service.dispatch(room, {title:'失败',tier:'标准',workdir:f.copy,brief:f.brief});
    assert.equal(out.status, 'dispatching');
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => !!round.aborted, 5000, 'deterministic creation abort'); assert.match(round.aborted!, /未启用/);
    assert.ok(line.archivedWorkspaces.includes(round.workspaceId!));
    f.service.observationLost('插件停用'); await f.service.restore();
    assert.equal(f.service.health().ready, true);
    await f.service.abandonRound(room, line.id, '主持人放弃');
    await f.service.done(room, line.id);
    assert.equal(line.done, true); assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('A-B2/R507: a recoverable round failure remains pending while global ready completes', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    let attempts = 0;
    f.fake.createAgent = async () => { attempts++; throw Error('connection timeout'); };
    const out = await f.service.dispatch(room, {title:'待处理',tier:'标准',workdir:f.copy,brief:f.brief});
    assert.equal(out.status, 'dispatching');
    const round = room.state.controller!.lines[0].rounds[0];
    await until(() => !!round.dispatchUnknown, 5000, 'recoverable dispatch unknown'); assert.match(round.dispatchUnknown!, /timeout/);
    const before = attempts;
    await f.service.restore();
    assert.equal(f.service.health().ready, true);
    await until(() => attempts > before, 5000, 'restore retries the unknown dispatch');
    await until(() => !!round.dispatchUnknown, 5000, 'retry keeps the unknown outcome');
    assert.match(round.dispatchUnknown!, /timeout/, 'the retry outcome must still be reported, not silently dropped');
    assert.equal(f.service.health('other-room').error, null);
  } finally { f.cleanup(); }
});
