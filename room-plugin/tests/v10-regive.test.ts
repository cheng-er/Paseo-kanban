// T407 (R407): 「重给开场信息」 — the next package to that participant carries its opening again (the
// room line and every constraint; the rules only when they are not its system prompt), the one after
// does not. Refused for a removed participant, an executor, the recorder and a closed room.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { buildTalkView, summarizeRoom } from '../shared/core/view.ts';
// @ts-expect-error the CLI ships as plain .mjs — no type declarations for it
import { regivePayload } from '../tools/room-args.mjs';
import type { Room } from '../server/store.ts';

const CONS = '约束：只改 tools 目录 CONS-R';
const lastSay = (room: Room, pid: string) => eventsOf(room, 'dispatch_queued').filter(e => e.participant_id === pid && e.kind === 'say').at(-1)!;

test('T407 regive: the next package opens again, the one after does not; rules only where they are not the system prompt', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'kimi', model: null, mode: 'default' }] }));
    await open(svc, room);
    act(svc, room, 'say', { to: 'all', text: CONS });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    await drive(svc, room, () => idle(room));
    act(svc, room, 'say', { to: 'all', text: '普通一问' });
    await drive(svc, room, () => idle(room));
    assert.equal(lastSay(room, 'p1').text, '普通一问', '平时只发原话');

    const before = room.state.lastSeq;
    act(svc, room, 'regive_intro', { participant_id: 'p1' });
    const line = eventsOf(room, 'intro_regive_requested').at(-1)!;
    assert.equal(line.participant_id, 'p1');
    assert.equal(room.state.lastSeq, before + 1, '只写一行');
    act(svc, room, 'say', { to: 'all', text: '重给之后的一问' });
    await drive(svc, room, () => idle(room));
    const claude = lastSay(room, 'p1');
    assert.match(claude.text, /【讨论室 · room-test-task】你是参与者甲，房间里有 2 位参与者。/, '重给房间信息');
    assert.ok(claude.text.includes(CONS), '和全部约束');
    assert.ok(!claude.text.includes('【讨论室守则】') && claude.context?.intro?.rules === false, '守则在系统提示词里：不带');
    assert.equal(lastSay(room, 'p2').text, '重给之后的一问', '没要求重给的不受影响');

    act(svc, room, 'say', { to: ['p1'], text: '再下一问' });
    await drive(svc, room, () => idle(room));
    assert.equal(lastSay(room, 'p1').text, '再下一问', '之后不再给');

    act(svc, room, 'regive_intro', { participant_id: 'p2' });
    act(svc, room, 'say', { to: ['p2'], text: 'Kimi 这一问' });
    await drive(svc, room, () => idle(room));
    const kimi = lastSay(room, 'p2');
    assert.ok(kimi.text.startsWith('【讨论室守则】') && kimi.context?.intro?.rules === true, '守则不在系统提示词里：连守则一起重给');

    // A package already queued when the host asks is regenerated with the opening.
    act(svc, room, 'say', { to: ['p1'], text: '排队中的一问' });
    const queued = lastSay(room, 'p1');
    act(svc, room, 'regive_intro', { participant_id: 'p1' });
    assert.ok(eventsOf(room, 'dispatch_superseded').some(e => e.messageId === queued.messageId), '排队的包按重给重新生成');
    assert.ok(lastSay(room, 'p1').text.includes('房间里有 2 位参与者'));
    await drive(svc, room, () => idle(room));
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T407 refused: a removed participant, an executor, the recorder, a closed room; the command line names participants only', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }, { provider: 'claude', model: null, mode: 'plan' }] }));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    act(svc, room, 'remove_participant', { participantId: 'p3' });
    const seq = room.state.lastSeq;
    assert.throws(() => act(svc, room, 'regive_intro', { participant_id: 'p3' }), /已移出/);
    assert.throws(() => act(svc, room, 'regive_intro', { participant_id: 'x1' }), /执行方/);
    assert.throws(() => act(svc, room, 'regive_intro', { participant_id: 'recorder' }), /记录员/);
    assert.throws(() => act(svc, room, 'regive_intro', { participant_id: 'nobody' }), /请选择参与者/);
    assert.equal(room.state.lastSeq, seq, '被拒不写事件');

    const view = [{ id: 'p1', alias: '甲', label: 'Claude 1' }, { id: 'p2', alias: '乙', label: 'Codex' }];
    assert.deepEqual(regivePayload({ _: ['room', '参与者乙'] }, view), { participant_id: 'p2' });
    assert.deepEqual(regivePayload({ _: ['room', 'p1'] }, view), { participant_id: 'p1' });
    assert.throws(() => regivePayload({ _: ['room', 'recorder'] }, view), /没有参与者/);
    assert.throws(() => regivePayload({ _: ['room', 'all'] }, view), /不能是 all/);

    act(svc, room, 'regive_intro', { participant_id: 'p1' });
    act(svc, room, 'abandon');
    await drive(svc, room, () => Boolean(room.state.closed));
    assert.throws(() => act(svc, room, 'regive_intro', { participant_id: 'p1' }), /房间已结束/);
    assert.deepEqual(validateEvents(events(room)), []);
    // A 0.10 record — own verifier session, briefs, a regive — re-renders and builds its views.
    assert.ok(room.state.briefs.length >= 1 && room.state.executors.some(p => p.role === 'verifier'));
    assert.ok(renderRoomMarkdown(events(room)).includes('验收 · 新会话'));
    buildTalkView(room.state, svc.catalog.capabilities, () => 'idle', room.state.lastTs, 4000);
    summarizeRoom(room.state, null);
  } finally { await svc.stop(); env.cleanup(); }
});
