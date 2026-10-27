import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { ControllerService } from '../server/controller.ts';
import { RoomStore } from '../server/store.ts';
import { validateEvents } from '../shared/core/validate.ts';
import {readNotificationDisplay} from '../shared/core/notification-display.ts';

async function awake(f: Awaited<ReturnType<typeof controllerFixture>>, id: string) { await f.fake.send(id, 'ready', 'ready'); await until(() => f.fake.agents.get(id)!.status === 'idle'); }
async function timedFixture(){let now=Date.now();const f=await controllerFixture({clock:()=>now});return {...f,advance:(ms:number)=>{now+=ms;},time:()=>now};}
async function automatic(f:Awaited<ReturnType<typeof timedFixture>>,room:import('../server/store.ts').Room){await f.service.deliver(room);f.advance(2000);return f.service.deliver(room);}

test('A-I1/R506: reload subscription eligibility and force-send both keep following notices automatic', async () => {
  const f = await timedFixture();
  try {
    const room = await f.service.create(f.spec), id = room.state.controller!.agentId!;
    f.fake.observed.clear(); f.fake.sendConfirmed.add(id);
    f.service.queueSystem(room, '重载通知'); f.service.queueSystem(room, '后续通知');
    assert.equal((await automatic(f,room)).sent, true);
    await until(() => f.fake.agents.get(id)!.status === 'idle');
    assert.equal((await f.service.deliver(room)).sent, false);
    await until(() => f.fake.agents.get(id)!.status === 'idle');
    f.service.queueSystem(room, '现在送'); f.service.queueSystem(room, '继续自动送');
    assert.equal((await f.service.deliver(room, {force:true,acknowledged:true,pendingCount:0})).sent, true);
    await until(() => f.fake.agents.get(id)!.status === 'idle');
    f.service.queueSystem(room,'新回报');f.advance(30000);assert.equal((await automatic(f,room)).sent, true);
    assert.equal(f.fake.readCalls.length + f.fake.turnReads.length, 0);
  } finally { f.cleanup(); }
});

test('T506/G4/G9: queued notices require observed idle, and permissions are rechecked immediately before sending', async () => {
  const f = await timedFixture();
  try {
    const room = await f.service.create(f.spec), id = room.state.controller!.agentId!;
    f.service.queueSystem(room, '结果');
    assert.equal((await f.service.deliver(room)).sent, false); assert.equal(f.fake.userMessages(id), 0);
    await awake(f, id);
    await f.service.deliver(room);f.advance(2000);
    const list = f.fake.listAgents.bind(f.fake); let calls = 0;
    f.fake.listAgents = async () => { if (++calls === 2) f.fake.agents.get(id)!.pending.push({ id: 'p', name: 'tool', kind: 'tool', title: null }); return list(); };
    assert.equal((await f.service.deliver(room)).sent, false); assert.equal(f.fake.userMessages(id), 1);
    f.fake.agents.get(id)!.pending = [];
    assert.equal((await automatic(f,room)).sent, true); assert.equal(f.fake.userMessages(id), 2);
    assert.equal((await f.service.deliver(room)).sent, false);
  } finally { f.cleanup(); }
});

test('T506: concurrent host and notification calls share one queue and preserve order through a busy controller', async () => {
  const f = await timedFixture();
  try {
    const room = await f.service.create(f.spec), id = room.state.controller!.agentId!;
    await awake(f, id);
    // 0.13.2 C08: with nothing queued, the idle gate is primed by the engine's tick snapshot.
    await f.service.deliver(room,{agents:await f.fake.listAgents()});f.advance(2000);
    f.service.queueHost(room, '主持人消息'); f.service.queueSystem(room, '结果通知');
    await Promise.all([f.service.deliver(room), f.service.deliver(room)]);
    assert.equal(f.fake.userMessages(id), 2);
    await until(() => f.fake.agents.get(id)!.status === 'idle');
    await f.service.deliver(room);
    const messages=f.fake.agents.get(id)!.timeline.filter(i=>i.type==='user_message').map(i=>i.text!);
    assert.ok(readNotificationDisplay(messages[1]));
    assert.deepEqual(messages.map(text=>readNotificationDisplay(text)?.fullText??text), ['ready', '主持人消息\n\n---\n\n结果通知']);
  } finally { f.cleanup(); }
});

test('T511: notification sent before record write is recovered with its original messageId and no timeline scan', async () => {
  const f = await timedFixture();
  try {
    const room = await f.service.create(f.spec), id = room.state.controller!.agentId!; await awake(f, id);
    f.service.queueSystem(room, '完成通知'); const n = room.state.controller!.notices[0];
    const append = room.append.bind(room); room.append = d => { if (d.event === 'notice_delivered') throw Error('disk fault'); return append(d); };
    await assert.rejects(automatic(f,room), /disk fault/);
    await until(() => f.fake.agents.get(id)!.status === 'idle');
    const store = new RoomStore(() => {}); store.loadAll(() => {});
    const next = new ControllerService({ adapter: f.fake, store, catalog: f.catalog, commandPath:f.service.commandPath,tierSettings:f.service.tierSettings,clock:f.time });
    next.recordsLoaded();await next.restore();next.decideNotice(store.get(room.id)!,n.id,'retry');
    await next.deliver(store.get(room.id)!);f.advance(2000);await next.deliver(store.get(room.id)!);
    assert.equal(f.fake.userMessages(id, n.messageId), 1);
    assert.equal(f.fake.readCalls.length, 0); assert.equal(f.fake.turnReads.length, 0);
    assert.equal(store.get(room.id)!.state.controller!.notices[0].status, 'delivered');
    assert.deepEqual(validateEvents(store.get(room.id)!.events), []);
  } finally { f.cleanup(); }
});

test('T506: outcome_unknown and timeout pause for a decision; retry keeps the frozen message', async () => {
  for (const code of ['agent_request_outcome_unknown', 'agent_request_key_conflict', 'request timed out']) {
    const f = await timedFixture();
    try {
      const room = await f.service.create(f.spec), id = room.state.controller!.agentId!; await awake(f, id);
      f.service.queueSystem(room, '通知'); const n = room.state.controller!.notices[0];
      const send = f.fake.send.bind(f.fake); f.fake.send = async () => { throw Error(code); };
      await automatic(f,room);
      assert.equal(n.status, 'unknown'); assert.match(n.error!, /unknown|conflict|timed out/);
      f.fake.send = send;
      if (n.status === 'unknown') f.service.decideNotice(room, n.id, 'retry');
      await automatic(f,room); assert.equal(n.status, 'delivered'); assert.equal(f.fake.userMessages(id, n.messageId), 1);
    } finally { f.cleanup(); }
  }
});

test('T506: force-send requires acknowledgment of interruption and all currently pending requests', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), id = room.state.controller!.agentId!; await awake(f, id);
    f.fake.agents.get(id)!.status = 'running'; f.fake.agents.get(id)!.pending = [{ id: 'p', name: 'tool', kind: 'tool', title: null }];
    f.service.queueSystem(room, '通知');
    await assert.rejects(f.service.deliver(room, { force: true }), /确认.*1.*待批准/);
    assert.equal((await f.service.deliver(room, { force: true, acknowledged: true, pendingCount: 1 })).sent, true);
  } finally { f.cleanup(); }
});

test('T502/T506: native controller replies are captured once and a compaction restores opening on next message', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), id = room.state.controller!.agentId!;
    const turnId = f.fake.nativeSend(id, '主持人的原生消息', { reply: '总控回复', compaction: { trigger: 'auto' } });
    await until(() => f.fake.agents.get(id)!.status === 'idle');
    await f.service.captureControllerTurn(id, turnId); await f.service.captureControllerTurn(id, turnId);
    assert.equal(room.state.controller!.turns.length, 1); assert.equal(room.state.controller!.turns[0].replyText, '总控回复');
    assert.match((await f.service.prepareNotice(room, f.service.queueHost(room, '下一条'))).text, /总控的职责/);
    f.fake.restart(); const reads = f.fake.turnReads.length;
    await f.service.captureControllerTurn(id, 'closed-turn'); assert.equal(f.fake.turnReads.length, reads);
  } finally { f.cleanup(); }
});
