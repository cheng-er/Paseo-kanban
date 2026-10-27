import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';

test('general-2/R507: idle after restart without a result is ended, with zero closed timeline reads',async()=>{
  const f=await controllerFixture();
  try{
    const room=await f.service.create(f.spec),result=await f.service.dispatch(room,{title:'已结束',tier:'标准',workdir:f.copy,brief:f.brief});
    const impl=await f.sent(room);await until(()=>impl.round.sent);
    f.fake.restart();f.fake.agents.get(impl.agentId)!.status='idle';await f.service.restore();
    const round=room.state.controller!.lines[0].rounds[0];
    assert.equal(round.phase,'queued');assert.equal(round.action,'已结束但没有结果文件');
    assert.equal(room.events.some(e=>e.event==='round_interrupted'),false);assert.equal(f.fake.readCalls.length,0);assert.equal(f.fake.turnReads.length,0);
  }finally{f.cleanup();}
});

test('T507/G18: plugin reload in the same daemon cycle leaves an unobserved running task running', async () => {
  const f = await controllerFixture();
  try {
    f.fake.responder = () => ({ gate: new Promise(() => {}) });
    const room = await f.service.create(f.spec);
    await f.service.dispatch(room, { title: '实现', tier: '标准', workdir: f.copy, brief: f.brief });
    const round = room.state.controller!.lines[0].rounds[0]; await until(() => round.sent);
    f.fake.observed.clear(); await f.service.restore();
    assert.equal(round.phase, 'running'); assert.equal(round.unobserved, true); assert.equal(round.observationActive, false);
    assert.equal(room.events.some(e => e.event === 'round_interrupted'), false);
    assert.equal(f.fake.readCalls.length, 0); assert.equal(f.fake.turnReads.length, 0);
  } finally { f.cleanup(); }
});

test('T507: restarted or unobserved stale-running rounds interrupt with zero timeline reads; resume stays in the same round', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), result = await f.service.dispatch(room, { title: '实现', tier: '标准', workdir: f.copy, brief: f.brief });
    const impl = await f.sent(room); await until(() => impl.round.sent);
    f.fake.restart(); f.fake.agents.get(impl.agentId)!.status = 'running';
    await f.service.restore();
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    assert.equal(round.phase, 'interrupted'); assert.equal(f.fake.readCalls.length, 0); assert.equal(f.fake.turnReads.length, 0);
    assert.equal(room.state.controller!.notices.filter(n => n.kind === 'interrupted').length, 1);
    const resumed = await f.service.resume(room, line.id);
    assert.equal(resumed.agentId, impl.agentId); assert.equal(line.rounds.length, 1);
    await until(() => !!round.resume?.sent);
    assert.match(f.fake.agents.get(impl.agentId)!.timeline.filter(i => i.type === 'user_message').at(-1)!.text!, /先检查工作目录现状.*git status/);
    assert.ok(room.events.some(e => e.event === 'round_resumed'));
  } finally { f.cleanup(); }
});

test('T507: a fresh result after restart is checked as unverified turn completion, never falsely interrupted', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), result = await f.service.dispatch(room, { title: '实现', tier: '照做', workdir: f.copy, brief: f.brief });
    const impl = await f.sent(room); await until(() => impl.round.sent);
    f.fake.restart();
    const file = path.join(f.copy, 'DELIVERY.md'); fs.writeFileSync(file, '## 回报\n已写文件\n自检退出码: 0\n');
    const newer = new Date(Date.now() + 1000); fs.utimesSync(file, newer, newer);
    await f.service.restore();
    const round = room.state.controller!.lines[0].rounds[0];
    assert.equal(room.events.some(e => e.event === 'round_interrupted'), false);
    assert.equal(round.checks![0].status, 'unverified'); assert.equal(round.checks![1].status, 'passed');
    assert.equal(f.fake.readCalls.length, 0); assert.equal(f.fake.turnReads.length, 0);
    assert.equal(f.fake.userMessages(impl.agentId), 1);
  } finally { f.cleanup(); }
});

test('T507/T511: restart makes a fresh round; rules.json is always rebuilt from the record', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), first = await f.service.dispatch(room, { title: '实现', tier: '标准', workdir: f.copy, brief: f.brief });
    const impl = await f.sent(room); await until(() => impl.round.sent);
    f.fake.restart(); fs.writeFileSync(path.join(room.recordDir, 'rules.json'), '{}');
    await f.service.restore();
    const next = await f.service.restart(room, impl.line.id);
    const s2 = await f.sent(room); assert.notEqual(s2.agentId, impl.agentId); assert.equal(room.state.controller!.lines[0].rounds.length, 2);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(room.recordDir, 'rules.json'), 'utf8')), room.state.controller!.rules);
  } finally { f.cleanup(); }
});
