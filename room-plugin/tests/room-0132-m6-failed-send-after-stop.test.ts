import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { SendError } from '../server/adapter/paseo.ts';

/** A hang must fail the test, never the runner. */
function within<T>(promise: Promise<T>, ms = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('stuck: did not settle')), ms); timer.unref();
    promise.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

test('0.13.2 m6 发送在途时停止、随后发送失败：记为中止（任务未发出），done 直接成功（ADV-E）', async () => {
  const f = await controllerFixture();
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  try {
    const room = await f.service.create(f.spec);
    await until(() => f.fake.createInputs.length > 0, 5000, 'controller session');
    await f.service.dispatch(room, { title: 't', tier: '照做', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    const original = f.fake.send.bind(f.fake); let holding = false;
    f.fake.send = async (id: string, text: string, messageId: string) => { if (id === round.agentId && messageId === round.messageId) { holding = true; await gate; throw new SendError('agent canceled while sending', 'other'); } return original(id, text, messageId); };
    await until(() => holding, 5000, 'inside task send');
    const stopping = f.service.stop(room, line.id);
    await until(() => room.events.slice(-5).some(e => e.event === 'stop_requested'), 5000, 'stop requested');
    release();
    await within(stopping);
    await until(() => !!round.aborted || round.phase === 'error', 5000, 'send failure settled');
    await new Promise(r => setTimeout(r, 150));
    assert.equal(round.sent, false);
    assert.match(String(round.aborted), /主持人停止，任务未发出/);
    assert.ok(!room.events.some(e => e.event === 'round_progress' && (e as { phase?: string }).phase === 'error'), '不写「派出失败，待处理」');
    const done = await within(f.service.done(room, line.id));
    assert.equal(done.ok, true); assert.equal(line.done, true);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { release(); f.cleanup(); }
});
