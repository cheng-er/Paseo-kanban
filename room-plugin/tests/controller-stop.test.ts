import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { validateEvents } from '../shared/core/validate.ts';

const child = { pid: 42, created_at: '2026-10-03T00:00:00Z', command_hash: 'original', summary: 'node task.mjs', elapsed_ms: 12000 };

test('T508/G1/G7: all three providers preserve descendant ownership, cancel, wait, and leave residuals for host confirmation', async () => {
  for (const tier of ['标准', '照做', '终验']) {
    const f = await controllerFixture();
    try {
      f.fake.responder = () => ({ gate: new Promise(() => {}) });
      const room = await f.service.create(f.spec), dispatched = await f.service.dispatch(room, { title: '实现', tier, brief: f.brief, workdir: f.copy });
      await f.sent(room); await until(() => room.state.controller!.lines[0].rounds[0].sent);
      f.fake.processes.set(child.pid, child);
      const stopped = await f.service.stop(room, dispatched.line!);
      assert.equal(stopped.status, 'canceled'); assert.equal(stopped.residualCount, 1); assert.equal(f.fake.killed.length, 0);
      const round = room.state.controller!.lines[0].rounds[0];
      assert.equal(round.processes.length, 1); assert.deepEqual(f.fake.cancelWaits, [10000]);
      await assert.rejects(f.service.killProcesses(room, dispatched.line!, [999]), /未列出/);
      const killed = await f.service.killProcesses(room, dispatched.line!, [42]);
      assert.equal(killed.failed.length, 0); assert.equal(round.phase, 'stopped'); assert.deepEqual(f.fake.killed, [42]);
      assert.deepEqual(validateEvents(room.events), []);
    } finally { f.cleanup(); }
  }
});

test('T508: PID reuse and changed command lines are never killed; closed cancellation is already stopped', async () => {
  const f = await controllerFixture();
  try {
    f.fake.responder = () => ({ gate: new Promise(() => {}) });
    const room = await f.service.create(f.spec), dispatched = await f.service.dispatch(room, { title: '实现', tier: '标准', brief: f.brief, workdir: f.copy });
    const impl = await f.sent(room); await until(() => impl.round.sent);
    f.fake.processes.set(child.pid, child); await f.service.stop(room, dispatched.line!);
    f.fake.processes.set(child.pid, { ...child, command_hash: 'reused' });
    const killed = await f.service.killProcesses(room, dispatched.line!, [42]);
    assert.equal(killed.failed.length, 1); assert.match(killed.failed[0].reason, /变化/); assert.equal(f.fake.killed.length, 0);
    f.fake.processes.clear(); f.fake.agents.get(impl.agentId)!.status = 'closed';
    const closed = await f.service.stop(room, dispatched.line!); assert.equal(closed.status, 'stopped');
    assert.equal(f.fake.readCalls.length, 0); assert.equal(f.fake.turnReads.length, 0);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('T508: failed ownership checks stay visible and block completion; stopping never reads a timeline', async () => {
  const f = await controllerFixture();
  try {
    f.fake.responder = () => ({ gate: new Promise(() => {}) });
    const room = await f.service.create(f.spec), dispatched = await f.service.dispatch(room, { title: '实现', tier: '标准', brief: f.brief, workdir: f.copy });
    await f.sent(room); await until(() => room.state.controller!.lines[0].rounds[0].sent);
    f.fake.captureProcesses = async () => { throw Error('unavailable'); };
    const stopped = await f.service.stop(room, dispatched.line!);
    assert.equal(stopped.status, 'canceled'); assert.match(stopped.reason!, /未核对/);
    await assert.rejects(f.service.done(room, dispatched.line!), /先停止并核对/);
    await assert.rejects(f.service.confirmProcessesClear(room, dispatched.line!, false), /确认/);
    await f.service.confirmProcessesClear(room, dispatched.line!, true);
    await f.service.done(room, dispatched.line!);
    assert.equal(room.state.controller!.lines[0].done, true);
    assert.ok(room.events.some(e => e.event === 'processes_confirmed_clear'));
    assert.equal(f.fake.readCalls.length + f.fake.turnReads.length, 0);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('A-B1/R508: room health errors never leak into other rooms', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    f.service.reportError('归属失败', room.id);
    assert.equal(f.service.health(room.id).error, '归属失败');
    assert.equal(f.service.health('other-room').error, null);
  } finally { f.cleanup(); }
});

test('general-5/R508: already exited residuals are removed without recording them as killed', async () => {
  const f = await controllerFixture();
  try {
    f.fake.responder = () => ({gate:new Promise(()=>{})});
    const room=await f.service.create(f.spec), dispatched=await f.service.dispatch(room,{title:'残留',tier:'标准',workdir:f.copy,brief:f.brief});
    await f.sent(room);await until(()=>room.state.controller!.lines[0].rounds[0].sent);
    f.fake.processes.set(child.pid,child);await f.service.stop(room,dispatched.line!);f.fake.processes.delete(child.pid);
    const result=await f.service.killProcesses(room,dispatched.line!,[child.pid]);
    assert.deepEqual(result.killed,[]);assert.deepEqual(result.exited,[child.pid]);
    const e=room.events.findLast(e=>e.event==='processes_killed');assert.deepEqual(e?.pids,[]);
    assert.equal(room.state.controller!.lines[0].rounds[0].processes.length,0);assert.deepEqual(validateEvents(room.events),[]);
  } finally {f.cleanup();}
});
