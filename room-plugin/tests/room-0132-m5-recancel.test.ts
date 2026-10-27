import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { validateEvents } from '../shared/core/validate.ts';

/** A hang must fail the test, never the runner. */
function within<T>(promise: Promise<T>, ms = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('stuck: did not settle')), ms); timer.unref();
    promise.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}
const lastSend = (log: string[], id: string) => log.findLastIndex(l => l.startsWith(`send ${id} `));
const lastCancel = (log: string[], id: string) => log.findLastIndex(l => l === `cancel ${id}`);
/** m5: the last cancel of the session must come after its send reached the host. */
function assertCancelAfterSend(log: string[], agentId: string) {
  assert.ok(lastSend(log, agentId) >= 0, 'sent');
  assert.ok(lastCancel(log, agentId) > lastSend(log, agentId), `最后一次 cancel 在 send 之后：${JSON.stringify(log.filter(l => l.includes(agentId)))}`);
}

test('0.13.2 m5 续发在途时停止：send 落地后再取消一次（ADV-B）', async () => {
  const f = await controllerFixture();
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    await f.service.dispatch(room, { title: '实现', tier: '标准', workdir: f.copy, brief: f.brief });
    const impl = await f.sent(room); await until(() => impl.round.sent, 5000, 'first send');
    f.fake.restart(); f.fake.agents.get(impl.agentId)!.status = 'running';
    await f.service.restore();
    const line = room.state.controller!.lines[0], round = line.rounds[0], agentId = impl.agentId;
    assert.equal(round.phase, 'interrupted');
    const original = f.fake.send.bind(f.fake); let holding = false;
    f.fake.send = async (id: string, text: string, messageId: string) => { if (id === agentId && round.resume && messageId === round.resume.messageId) { holding = true; await gate; } return original(id, text, messageId); };
    await f.service.resume(room, line.id);
    await until(() => holding, 5000, 'inside resend');
    const stopping = f.service.stop(room, line.id);
    await until(() => room.events.slice(-5).some(e => e.event === 'stop_requested'), 5000, 'stop requested');
    release();
    await within(stopping);
    await until(() => round.sent, 5000, 'resend landed');
    await until(() => lastCancel(f.fake.log, agentId) > lastSend(f.fake.log, agentId), 3000, 'cancel after send').catch(() => {});
    assertCancelAfterSend(f.fake.log, agentId);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); f.cleanup(); }
});

test('0.13.2 m5 任务发送在途时结束房间：send 落地后再取消一次（ADV-D）', async () => {
  const f = await controllerFixture();
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    const original = f.fake.send.bind(f.fake); let holding = false;
    f.fake.send = async (id: string, text: string, messageId: string) => { if (id === round.agentId && messageId === round.messageId) { holding = true; await gate; } return original(id, text, messageId); };
    await until(() => holding, 5000, 'inside task send');
    const agentId = round.agentId!;
    const finishing = f.service.finishRoom(room, false);
    await until(() => room.events.some(e => e.event === 'stop_requested'), 5000, 'stop requested');
    release();
    await within(finishing);
    await until(() => round.sent, 5000, 'send landed');
    await until(() => lastCancel(f.fake.log, agentId) > lastSend(f.fake.log, agentId), 3000, 'cancel after send').catch(() => {});
    assertCancelAfterSend(f.fake.log, agentId);
    assert.ok(room.state.closed);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); f.cleanup(); }
});
