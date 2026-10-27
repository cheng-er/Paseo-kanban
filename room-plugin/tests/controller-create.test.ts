import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { RoomFixture } from './helpers/room-fixture.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';

test('creation accepts stored worker tiers for a disabled provider, but dispatch still rejects it', async () => {
  const f = await controllerFixture();
  try {
    const rules = await f.service.initialRules();
    const assertProvider = f.fake.assertProvider.bind(f.fake);
    f.fake.assertProvider = async provider => { if (provider === 'devin') throw Error('提供方 devin 未启用'); await assertProvider(provider); };
    f.fake.modelLists.devin = {models: null, error: 'Provider devin is disabled'};
    const reply = await new ControllerRpc(f.service).create({requestId:'create-disabled-worker',spec:{...f.spec,rules}});
    assert.equal(reply.ok, true, reply.error ?? undefined);
    const room = f.store.get(reply.roomId!)!;
    const tiers = room.state.controller!.rules.tiers.filter(t => t.provider === 'devin');
    assert.equal(tiers.length, 2);
    assert.ok(tiers.every(t => t.model === 'swe-2-max'));
    await assert.rejects(f.service.dispatch(room, {title:'仍然拒绝',tier:'标准',workdir:f.copy,brief:f.brief}), /devin 未启用/);
    assert.equal(room.state.controller!.lines.length, 0);
    assert.equal(f.fake.agents.size, 1);
  } finally { f.cleanup(); }
});

test('creation ignores room worker overrides and still rejects a disabled controller', async () => {
  const f = await controllerFixture();
  try {
    const rules = await f.service.initialRules();
    rules.tiers[0].model = 'missing-model';
    const room=await f.service.create({...f.spec,rules});assert.notEqual(room.state.controller!.rules.tiers[0].model,'missing-model');
    f.fake.assertProvider = async () => { throw Error('总控提供方未启用'); };
    await assert.rejects(f.service.create({...f.spec,recordDir:path.join(f.project,'disabled')}), /总控提供方未启用/);
    assert.equal(f.fake.agents.size, 1);
    assert.equal(f.store.rooms.size, 1);
  } finally { f.cleanup(); }
});

test('T501: new controller uses the selected main workspace and validates model configuration', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    assert.equal(room.state.kind, 'controller');
    assert.equal(room.state.controller!.workspaceId, f.spec.workspaceId);
    const agent = f.fake.agents.get(room.state.controller!.agentId!)!;
    assert.equal(agent.cwd, f.project); assert.equal(agent.workspaceId, f.spec.workspaceId);
    await assert.rejects(f.service.create({ ...f.spec, recordDir: path.join(f.project, 'bad'), controller: { ...f.spec.controller, model: 'missing' } }), /模型.*清单/);
    await assert.rejects(f.service.create({ ...f.spec, workspaceId: '' }), /主工作区/);
    await assert.rejects(f.service.create({ ...f.spec, projectDir: f.copy }), /主工作区.*目录/);
  } finally { f.cleanup(); }
});

test('T501: taking over one session twice is refused; archiving a controller leaves running lines alone', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), id = room.state.controller!.agentId!;
    await assert.rejects(f.service.create({ ...f.spec, recordDir: path.join(f.project, 'other'), controller: { source: 'existing', agentId: id } }), /别的房间/);
    f.service.onArchived(id);
    assert.equal(room.state.controller!.archived, true);
    assert.equal(f.fake.log.some(l => l.startsWith('cancel ')), false);
  } finally { f.cleanup(); }
});

test('T501: records without kind retain the discussion state shape', () => {
  const room = new RoomFixture({ participants: [{ provider: 'claude' }] });
  assert.equal('kind' in room.state, false); assert.equal('controller' in room.state, false);
  assert.equal(room.state.protocol, 'room-1');
});

test('R500/G15: initial Opus rules freeze an actual model ID from the daemon list', async () => {
  const f = await controllerFixture();
  try {
    f.fake.modelLists.claude = { models: [
      { id: 'haiku', label: 'Haiku', thinkingOptions: [] },
      { id: 'opus-current-id', label: 'Opus Current', isDefault: true, thinkingOptions: ['high', 'xhigh'].map(id => ({ id, label: id })) },
    ] };
    (f.service as any).tierSettings=async()=>undefined;
    const room = await f.service.create(f.spec);
    const tiers = room.state.controller!.rules.tiers.filter(t => t.provider === 'claude');
    assert.equal(tiers.length, 2); // R707: only high-risk and final-review defaults use Opus.
    assert.deepEqual(tiers.map(t=>t.model),['opus-current-id','haiku']);
    f.fake.modelLists.claude.models![1].id = 'opus-next-id';
    assert.deepEqual(tiers.map(t=>t.model),['opus-current-id','haiku']);
  } finally { f.cleanup(); }
});
