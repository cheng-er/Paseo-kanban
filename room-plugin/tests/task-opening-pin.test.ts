// T164–T166 (R130, D5): the pin placed on the room's opening question never travels into the
// executor's or the verifier's package — every other pin still does, and so does a manual
// re-pin of the same message.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, open, openAs08, ROOT, service, sleep, spec, taskResponder } from './helpers/task.ts';
import { openingPin } from '../shared/core/context.ts';
import { reduce, type RoomState } from '../shared/core/state.ts';
import { validateEvents } from '../shared/core/validate.ts';

const BAN = '不要修改任何文件';
const RULE = '只改 relay-test.txt';
const dispatch = (room: Parameters<typeof eventsOf>[0], step: string) =>
  eventsOf(room, 'dispatch_queued').find(e => e.relay_step === step)!;
const pinIds = (e: { context?: { pins?: { pin_id: string }[] } | null }) => (e.context?.pins ?? []).map(p => p.pin_id);

test('T164 executor and verifier packages skip the opening pin; the discussion got it once, the writer is not given it again', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await openAs08(svc, room, `题目：先讨论方案，${BAN}。`);
    const opening = openingPin(room.state)!;
    assert.ok(opening, '开场钉子存在');

    // A second, manual constraint that must reach the task packages.
    act(svc, room, 'say', { text: `约束：${RULE}`, to: ['p2'] });
    const ruleSeq = room.state.hostMessages.at(-1)!.seq;
    act(svc, room, 'pin', { seq: ruleSeq });
    const manual = room.state.pins.at(-1)!;
    await drive(svc, room, () => room.state.replies.length >= 3);

    act(svc, room, 'task_start', { text: '把 relay-test.txt 改成 b', writer: 'p1', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => eventsOf(room, 'dispatch_queued').some(e => e.relay_step === 'sheet'));
    const sheet = dispatch(room, 'sheet');
    // 0.10 (R401): the writer holds the opening question from its opening already, and the restated
    // constraints at the end of its package leave the opening pin out like the task packages do.
    assert.doesNotMatch(sheet.text, new RegExp(BAN), '写说明的包不重给开场题目（它早就有了）');
    assert.match(sheet.text, new RegExp(`【请遵守的约束】[\\s\\S]*${RULE}`), '写说明的包末尾重提手动约束');

    await drive(svc, room, () => eventsOf(room, 'dispatch_queued').some(e => e.relay_step === 'execute'));
    const exec = dispatch(room, 'execute');
    assert.doesNotMatch(exec.text, new RegExp(BAN), '执行包不带开场题目');
    assert.match(exec.text, new RegExp(RULE), '执行包带手动约束');
    assert.ok(!pinIds(exec).includes(opening.id), '执行包 context.pins 不含开场钉子');
    assert.ok(pinIds(exec).includes(manual.id), '执行包 context.pins 含手动钉子');

    await closedRelay(svc, room);
    const verify = dispatch(room, 'verify');
    assert.doesNotMatch(verify.text, new RegExp(BAN), '验收包不带开场题目');
    assert.match(verify.text, new RegExp(RULE), '验收包带手动约束');
    assert.ok(!pinIds(verify).includes(opening.id), '验收包 context.pins 不含开场钉子');
    assert.ok(pinIds(verify).includes(manual.id), '验收包 context.pins 含手动钉子');

    // The discussion got the opening question as a constraint in its opening (0.9 R231: once per
    // generation); a later discussion package does not repeat it, and the participant still holds it.
    const firstSay = eventsOf(room, 'dispatch_queued').find(e => e.kind === 'say' && e.participant_id === 'p1')!;
    assert.match(firstSay.text, new RegExp(BAN), '讨论的开场信息带开场题目');
    assert.ok(firstSay.context?.intro?.pins.some(x => x.pin_id === opening.id), '开场信息记下了开场钉子');
    const before = eventsOf(room, 'dispatch_queued').length;
    act(svc, room, 'say', { text: '再回到开场题目问一句', to: ['p1'] });
    await drive(svc, room, () => eventsOf(room, 'dispatch_queued').length > before);
    const say = eventsOf(room, 'dispatch_queued').at(-1)!;
    assert.equal(say.kind, 'say');
    assert.doesNotMatch(say.text, new RegExp(BAN), '之后的讨论包不再重发开场题目');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T165 unpinning the opening pin and re-pinning the same message makes a normal pin; a queued verify package is not replaced', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ delayMs: 800 });
  const svc = service(daemon);
  try {
    // ① revoke the opening pin, pin the same message by hand → the new pin reaches the executor.
    const room = svc.createRoom(spec(env.project));
    await openAs08(svc, room, `题目：先讨论方案，${BAN}。`);
    const opening = openingPin(room.state)!;
    const openingSeq = opening.sourceSeq;
    act(svc, room, 'unpin', { pin_id: opening.id });
    act(svc, room, 'pin', { seq: openingSeq });
    const repinned = room.state.pins.at(-1)!;
    assert.notEqual(repinned.id, opening.id);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => eventsOf(room, 'dispatch_queued').some(e => e.relay_step === 'execute'));
    const exec = dispatch(room, 'execute');
    assert.match(exec.text, new RegExp(BAN), '手动重钉的开场题目照常进执行包');
    assert.ok(pinIds(exec).includes(repinned.id));
    assert.ok(!pinIds(exec).includes(opening.id));
    await closedRelay(svc, room);

    // ② revoke the opening pin while the verify package is queued → it is not superseded, and the
    //    verifier hears about the revocation in its next discussion package instead.
    const room2 = svc.createRoom(spec(env.project, { shortName: 'room-test-pin2' }));
    await openAs08(svc, room2, `题目：先讨论方案，${BAN}。`);
    const opening2 = openingPin(room2.state)!;
    // A discussion participant verifies (0.10 R403: the host's pick), so it has a discussion to hear the change in.
    act(svc, room2, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' }, verifier_session: 'participant' });
    await drive(svc, room2, () => Object.values(room2.state.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'accepted'));
    // One more tick so the send loop attaches wait() to the running turn; after that the verify
    // package queues on its own (no tick needed) and stays queued until a tick sends it.
    await svc.tick();
    await sleep(0);
    let verifyState = null as null | { messageId: string; phase: string };
    const end = Date.now() + 15000;
    while (!verifyState && Date.now() < end) { await sleep(20); verifyState = Object.values(room2.state.dispatches).find(d => d.relayStep === 'verify') ?? null; }
    assert.equal(verifyState?.phase, 'queued', '验收包排队未送达');
    const verify = dispatch(room2, 'verify');
    act(svc, room2, 'unpin', { pin_id: opening2.id });
    assert.ok(!eventsOf(room2, 'dispatch_superseded').some(e => e.messageId === verify.messageId), '验收包没有被取代');
    assert.equal(Object.values(room2.state.dispatches).find(d => d.messageId === verify.messageId)!.phase, 'queued', '验收包仍在队列里');
    await closedRelay(svc, room2);

    const verifier = room2.state.relays.at(-1)!.verifier;
    const before = eventsOf(room2, 'dispatch_queued').length;
    act(svc, room2, 'say', { text: '验收结束后再问验收方一句', to: [verifier] });
    await drive(svc, room2, () => eventsOf(room2, 'dispatch_queued').length > before);
    const say = eventsOf(room2, 'dispatch_queued').at(-1)!;
    assert.match(say.text, /【约束变更】约束「题目：先讨论方案[^」]*」已撤销/, `讨论包告知开场钉子（seq ${opening2.sourceSeq}）已撤销`);
    assert.deepEqual(validateEvents(room2.events), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T166 / T349 openingPin: a 0.9 room pins nothing at the start; a 0.8-started room, a pre-pin record, a replaced pin, and all 39 historical records', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    // 0.9 (R237): the opening question is not pinned.
    const fresh = svc.createRoom(spec(env.project, { shortName: 'room-test-pin09' }));
    await open(svc, fresh, `题目：先讨论方案，${BAN}。`);
    assert.equal(eventsOf(fresh, 'pin_changed').length, 0, '新房间开场不钉约束');
    assert.equal(openingPin(fresh.state), null);
    const room = svc.createRoom(spec(env.project));
    await openAs08(svc, room, `题目：先讨论方案，${BAN}。`);
    const opening = openingPin(room.state)!;
    assert.equal(opening.sourceSeq, room.state.hostMessages[0].seq);
    assert.equal(opening.status, 'active');

    // Replaced: openingPin still points at the original, now-revoked pin; the replacement is a
    // normal pin that does reach the executor package.
    act(svc, room, 'say', { text: '约束：替代开场的新要求 NEWPIN', to: ['p2'] });
    const newSeq = room.state.hostMessages.at(-1)!.seq;
    act(svc, room, 'replace_pin', { seq: newSeq, pin_id: opening.id });
    const replacement = room.state.pins.at(-1)!;
    assert.notEqual(replacement.id, opening.id);
    assert.equal(replacement.replaces, opening.id);
    assert.equal(openingPin(room.state)!.id, opening.id, '仍认出原开场钉子');
    assert.equal(openingPin(room.state)!.status, 'revoked');
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await drive(svc, room, () => eventsOf(room, 'dispatch_queued').some(e => e.relay_step === 'execute'));
    assert.match(dispatch(room, 'execute').text, /NEWPIN/, '替代钉子进执行包');
    assert.ok(pinIds(dispatch(room, 'execute')).includes(replacement.id));
    await closedRelay(svc, room);
  } finally { await svc.stop(); env.cleanup(); }

  // An old record whose first host message never got an automatic pin → null.
  const env2 = tempHome();
  const daemon2 = new FakeDaemon();
  daemon2.responder = taskResponder();
  const svc2 = service(daemon2);
  try {
    const room = svc2.createRoom(spec(env2.project));
    await open(svc2, room);
    const evs = [room.events[0], room.events.find(e => e.event === 'host_message')!].map((e, i) => ({ ...e, seq: i + 1 }));
    let state: RoomState | null = null;
    for (const e of evs) state = reduce(state, e);
    assert.equal(openingPin(state!), null, '没有自动钉住的旧记录返回 null');
  } finally { await svc2.stop(); env2.cleanup(); }

  // Every historical record computes an answer without throwing.
  const files: string[] = [];
  for (const dir of ['selftest', 'verify']) {
    const start = path.join(ROOT, dir);
    if (!fs.existsSync(start)) continue;
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.jsonl')) files.push(p);
      }
    };
    walk(start);
  }
  assert.ok(files.length >= 39, `expected at least 39 records, found ${files.length}`);
  for (const f of files) {
    const list = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    let state: RoomState | null = null;
    for (const e of list) state = reduce(state, e);
    openingPin(state!); // must not throw
  }
});
