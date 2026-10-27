import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { ControllerRpc } from '../server/controller-rpc.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('R510: controller selectors use the daemon providers and modes, including Devin', async () => {
  const f=await controllerFixture();
  try { const out=await new ControllerRpc(f.service).options();
    assert.equal(out.error,null);
    const caps=out.capabilities as unknown as import('../shared/core/templates.ts').CapabilityTable;
    assert.deepEqual(Object.keys(caps.providers),['claude','codex','devin']);
    assert.ok(caps.entries.some(e=>e.provider==='devin'&&e.mode==='bypass'));
    assert.equal(f.fake.readCalls.length,0);
  } finally {f.cleanup();}
});

test('T510/T511: controller RPC creates once, returns server views and all command statuses', async () => {
  const f = await controllerFixture(), rpc = new ControllerRpc(f.service);
  try {
    const input = { requestId: 'create-request-1', spec: f.spec };
    const first = await rpc.create(input), second = await rpc.create(input);
    assert.equal(first.ok, true); assert.equal(second.roomId, first.roomId); assert.equal(f.fake.createInputs.length, 1);
    const room = f.store.get(first.roomId!)!, view = (await rpc.get(room.id)).view!;
    assert.equal(view.kind, 'controller'); assert.equal(view.baseSeq, room.state.lastSeq); assert.equal(view.controller.agentId, room.state.controller!.agentId);
    const result = await f.service.command({ requestId: 'dispatch-command-1', roomId: room.id, command: 'dispatch', line: null, callerId: null, options: { title: '实现', tier: '标准', brief: f.brief, workdir: f.copy } });
    assert.equal(result.ok, true);
    const after = (await rpc.get(room.id)).view!; assert.equal(after.lines.length, 1); assert.equal(after.conversation.filter(e => e.kind === 'dispatch').length, 1);
    const saved = await rpc.act({ requestId: 'rule-change-1', roomId: room.id, action: 'rules', baseSeq: view.baseSeq, payload: { rules: room.state.controller!.rules, rulesSeq: view.rulesSeq } });
    assert.equal(saved.ok, true); assert.equal(saved.error, null);
    const failed = await f.service.command({ requestId: 'bad-command-1', roomId: room.id, command: 'review', line: 'missing', options: { brief: f.brief }, callerId: null });
    assert.equal(failed.status, 'rejected'); assert.equal(failed.ok, false);
    const status = await f.service.command({ requestId: 'status-command-1', roomId: room.id, command: 'status', line: null, options: {}, callerId: null });
    assert.equal(status.lines?.length, 1); assert.equal(status.lines![0].line, result.line);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('T511/G5: closing explicitly archives recorded sessions and owned round workspaces, and closed status stays read only', async () => {
  const f = await controllerFixture();
  try {
    f.fake.responder = () => ({ gate: new Promise(() => {}) });
    const room = await f.service.create(f.spec);
    await f.service.dispatch(room, { title: '实现', tier: '照做', workdir: f.copy, brief: f.brief });
    await until(() => room.state.controller!.lines[0].rounds[0].sent);
    await f.service.finishRoom(room, true, 'finish-request-1');
    assert.equal(room.state.closed?.outcome, 'finished');
    assert.ok([...f.fake.agents.values()].every(a => a.archivedAt));
    assert.equal(f.fake.workspaces.get(f.spec.workspaceId)!.archived, false);
    assert.ok([...f.fake.workspaces].filter(([id]) => id !== f.spec.workspaceId).every(([, w]) => w.archived));
    const count = room.events.length;
    const status = await f.service.command({ requestId: 'closed-status-1', roomId: room.id, command: 'status', line: null, options: {}, callerId: null });
    assert.equal(status.status, 'closed'); assert.equal(room.events.length, count);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('G17: stale approval is rejected while a rule edit tolerates unrelated record events', async () => {
  const f = await controllerFixture(), rpc = new ControllerRpc(f.service);
  try {
    const room = await f.service.create(f.spec), version = room.state.lastSeq;
    const pending = await f.service.dispatch(room, { title: '风险', tier: '高风险', workdir: f.copy, brief: f.brief });
    const stale = await rpc.act({ requestId: 'approve-stale-1', roomId: room.id, action: 'approve', baseSeq: version, payload: { pendingId: pending.pendingId, reason: '同意' } });
    assert.equal(stale.ok, false); assert.match(stale.error!, /已变化/); assert.equal(room.state.controller!.pending[0].decision, null);
    const current = room.state.lastSeq, original = f.fake.listModels.bind(f.fake); let changed = false;
    f.fake.listModels = async provider => { if (!changed) { changed = true; f.service.resetIntro(room, '并发窗口'); } return original(provider); };
    const update = await rpc.act({ requestId: 'rules-race-1', roomId: room.id, action: 'rules', baseSeq: current, payload: { rules: room.state.controller!.rules, rulesSeq: room.state.controller!.rulesSeq } });
    assert.equal(update.ok, true); assert.equal(update.error, null); assert.equal(room.events.filter(e => e.event === 'rules_changed').length, 2);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('T511: creation that landed before binding resumes from the original record after reload', async () => {
  const f = await controllerFixture();
  try {
    const original = f.fake.agentMetadata.bind(f.fake); let first = true;
    f.fake.agentMetadata = async id => { if (first) { first = false; throw Error('connection lost'); } return original(id); };
    const rpc = new ControllerRpc(f.service), input = { requestId: 'create-partial-1', spec: f.spec };
    const failed = await rpc.create(input); assert.equal(failed.ok, false); assert.equal(failed.code, 'unconfirmed');
    const recovered = await new ControllerRpc(f.service).create(input);
    assert.equal(recovered.ok, true); assert.equal(f.fake.createInputs.length, 1); assert.equal(f.store.rooms.size, 1);
    const room = f.store.get(recovered.roomId!)!; assert.ok(room.state.controller!.agentId); assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('T511/G14: an approved request survives a crash before its round plan and recovers once', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    const pending = await f.service.dispatch(room, { title: '风险', tier: '高风险', workdir: f.copy, brief: f.brief });
    const original = room.append.bind(room); let fail = true;
    room.append = event => { if (fail && event.event === 'round_planned') { fail = false; throw Error('test disk interruption'); } return original(event); };
    await assert.rejects(f.service.decide(room, pending.pendingId!, true, '同意', room.state.lastSeq, 'approve-crash-1'), /interruption/);
    assert.equal(room.state.controller!.lines.length, 1);
    await f.service.restore();
    const line = room.state.controller!.lines[0];
    await until(() => line.rounds.length === 1 && line.rounds[0].sent);
    assert.equal(line.rounds.length, 1); assert.equal(line.rounds[0].sent, true);
    await f.service.restore();
    assert.equal(line.rounds.length, 1); assert.equal(f.fake.createInputs.length, 2);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('G15: later rules do not change the frozen parameters of an already planned round', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), original = f.fake.createWorkspace.bind(f.fake);
    f.fake.createWorkspace = async (...args) => {
      const id = await original(...args), rules = structuredClone(room.state.controller!.rules);
      rules.tiers = rules.tiers.filter(t => t.alias !== '标准');
      room.append({ event: 'rules_changed', rules, changes: ['移除标准档位'] }); return id;
    };
    const result = await f.service.dispatch(room, { title: '实现', tier: '标准', workdir: f.copy, brief: f.brief });
    const round = room.state.controller!.lines[0].rounds[0];
    assert.equal(result.ok,true); await until(() => round.sent); assert.equal(round.config.model,'swe-2-max');
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});
