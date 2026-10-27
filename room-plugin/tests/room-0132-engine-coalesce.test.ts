import test from 'node:test';
import assert from 'node:assert/strict';
import { ControllerEngine } from '../server/controller-engine.ts';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';

/** A stand-in service exposing only what ControllerEngine reads; scans are counted at listAgents. */
function slowService() {
  let release!: () => void, scans = 0, hold = true;
  const held = new Promise<void>(r => { release = r; });
  const service: any = {
    store: { rooms: new Map() }, flushActivity() {}, health: () => ({ ready: true, phase: 'recovered' }), recordsLoaded() {}, reportError() {}, observationLost() {},
    restore: async () => {}, providerWaiting: async () => {}, activity: async () => {},
    adapter: {
      connected: () => true, watchRunning: async () => {},
      listAgents: async () => { scans++; if (hold) { hold = false; await held; } return new Map(); },
      observeAgents: async () => async () => {},
    },
  };
  return { service, release: () => release(), scans: () => scans };
}

test('0.13.2 C08 慢扫描期间 50 次更新：恢复后扫描次数不超过 2', async () => {
  const s = slowService(), engine = new ControllerEngine(s.service);
  const first = engine.tick();
  await until(() => s.scans() === 1, 2000, 'first scan waiting on the host');
  const burst = Array.from({ length: 50 }, () => engine.tick());
  assert.equal(s.scans(), 1);
  s.release();
  await Promise.all([first, ...burst]);
  assert.ok(s.scans() <= 2, `scans after release: ${s.scans()}`);
  assert.equal(s.scans(), 2, 'one trailing scan for the updates seen during the slow one');
  await engine.tick();
  assert.equal(s.scans(), 3, 'a later update still scans');
});

test('0.13.2 C08 兜底计时从上次扫描完成算起，慢扫描期间不排队', async () => {
  const s = slowService(), engine = new ControllerEngine(s.service);
  await engine.start();
  try {
    await until(() => s.scans() === 1, 3000, 'first fallback scan');
    await new Promise(r => setTimeout(r, 2500));
    assert.equal(s.scans(), 1, 'no scan queued while the slow one runs');
    s.release();
    await new Promise(r => setTimeout(r, 400));
    assert.equal(s.scans(), 1, 'the next fallback waits a full second after completion');
    await until(() => s.scans() === 2, 2000, 'fallback after completion');
  } finally { await engine.stop(); }
});

test('0.13.2 C08 没有待送通知时 deliver 不取会话列表', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await until(() => !!room.state.controller!.agentId, 5000, 'controller bound');
    for (const n of room.state.controller!.notices.filter(n => n.status === 'queued')) room.append({ event: 'notice_withdrawn', notice_id: n.id, reason: 'test' });
    let lists = 0;
    const list = f.fake.listAgents.bind(f.fake);
    f.fake.listAgents = async () => { lists++; return list(); };
    const result = await f.service.deliver(room);
    assert.equal(result.sent, false);
    assert.equal(result.reason, '没有待送消息');
    assert.equal(lists, 0);
  } finally { f.cleanup(); }
});
