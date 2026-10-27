import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('0.13.2 m7 建会话期间停止、新会话复核失败：新会话取消并归档，自建工作区归档，账本合法', async () => {
  const f = await controllerFixture();
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    const controllerId = room.state.controller!.agentId;
    const entered = f.fake.createEntered;
    f.fake.createGate = gate;
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => f.fake.createEntered > entered, 5000, 'inside createAgent');
    await f.service.stop(room, line.id);
    assert.ok(round.aborted);
    // The new session then fails its post-creation check.
    const meta = f.fake.agentMetadata.bind(f.fake);
    f.fake.agentMetadata = async (id: string) => { const m = await meta(id); return m && id !== controllerId ? { ...m, model: 'mismatch' } : m; };
    f.fake.createGate = null; release();
    const newAgent = () => [...f.fake.agents.values()].find(a => a.labels?.['discussion-room.line'] === line.id);
    await until(() => !!newAgent()?.archivedAt, 5000, 'new session archived').catch(() => {});
    await new Promise(r => setTimeout(r, 150));
    const agent = newAgent()!;
    assert.ok(agent, 'session was created');
    assert.ok(f.fake.log.includes(`cancel ${agent.id}`), '新会话被取消');
    assert.ok(agent.archivedAt, '新会话被归档');
    assert.ok(round.workspaceId && f.fake.workspaces.get(round.workspaceId)!.archived, '自建工作区被归档');
    assert.ok(room.events.some(e => e.event === 'line_archived' && (e as { agent_ids: string[] }).agent_ids.includes(agent.id)), '账本记下新会话');
    assert.equal(room.events.filter(e => e.event === 'round_aborted').length, 1, '不重复记中止');
    assert.equal(agent.sends.length, 0);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.fake.createGate = null; release(); f.cleanup(); }
});
