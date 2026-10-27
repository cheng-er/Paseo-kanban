import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';

test('T502: supported providers receive controller instructions as system prompt; Devin waits for an explicit message', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), c = room.state.controller!;
    assert.match(f.fake.agents.get(c.agentId!)!.systemPrompt!, /room-line.cmd/);
    assert.match(f.fake.agents.get(c.agentId!)!.systemPrompt!, /dispatch.*--brief/);
    assert.equal(c.introGiven, c.introVersion);
    const devin = await f.service.create({ ...f.spec, recordDir: path.join(f.project, 'devin-record'), controller: { source: 'new', provider: 'devin', model: 'swe-2-max', mode: 'bypass', thinking: null } });
    const dc = devin.state.controller!;
    assert.equal(f.fake.agents.get(dc.agentId!)!.systemPrompt, null);
    assert.equal(dc.notices.length, 0);
    assert.match((await f.service.prepareNotice(devin, f.service.queueHost(devin,'主持人发来的任务'))).text, /总控的职责/);
  } finally { f.cleanup(); }
});

test('T502: takeover, manual reset and compaction each restore intro once; rule edits carry only changes', async () => {
  const f = await controllerFixture();
  try {
    const id = await f.fake.createAgent({ provider: 'claude', model: 'haiku', mode: 'bypassPermissions', thinking: null, cwd: f.project, title: 'existing', env: {}, idempotencyKey: 'existing',workspaceId:f.spec.workspaceId });
    const room = await f.service.create({ ...f.spec, controller: { source: 'existing', agentId: id } }), c = room.state.controller!;
    const deliver = async (text: string) => { const n = f.service.queueHost(room, text); const p = await f.service.prepareNotice(room, n); room.append({ event: 'notice_delivered', notice_id: n.id, agent_id: id }); return p.text; };
    assert.match(await deliver('第一问'), /总控的职责/);
    assert.doesNotMatch(await deliver('第二问'), /总控的职责/);
    f.service.resetIntro(room, '主持人手动重给'); assert.match(await deliver('第三问'), /总控的职责/);
    assert.doesNotMatch(await deliver('第四问'), /总控的职责/);
    const rules = structuredClone(c.rules); rules.policies.maxRunning = 2;
    await f.service.changeRules(room, rules, ['并行上限：4 → 2']);
    const changed = await deliver('第五问'); assert.match(changed, /规则表有变化：并行上限：4 → 2/); assert.doesNotMatch(changed, /总控的职责/);
    assert.doesNotMatch(await deliver('第六问'), /规则表有变化/);
    f.service.resetIntro(room, '压缩记录'); assert.match(await deliver('第七问'), /总控的职责/);
  } finally { f.cleanup(); }
});
