// 0.9 §10.3 (W3, T370): after 换新会话 the first package does not repeat what the rebuild package gave
// the new session. A swap writes participant_created, the rebuild package, then participant_rotated;
// holdings() now counts the rebuild sent to this generation's session wherever it sits. ① the
// acceptor's probe (acceptance\room-0.9-cp1\adv-rotate-dup.test.ts); ② the worker stops between the
// rebuild line and participant_rotated; ③ a record the 0.8 engine wrote with that order; ④ the R243
// path (participant_rebuilt before its rebuild) is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome, type Responder } from './helpers/fake.ts';
import { legacyBuild } from './helpers/legacy-builds.ts';
import { act, drive, events, eventsOf, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { openStops } from '../shared/core/context.ts';
import type { RoomEvent } from '../shared/core/record.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { RoomService } from '../server/engine.ts';
import type { Room } from '../server/store.ts';

/** Claude reports 65% of a 1M window whenever the question mentions 用量. */
function highUsage(base: Responder): Responder {
  return (agent, text, id) => (agent.provider === 'claude' && text.includes('用量') && !text.includes('记录员'))
    ? { reply: 'ok', usage: { inputTokens: 1, outputTokens: 1, contextWindowUsedTokens: 650000, contextWindowMaxTokens: 1000000 } }
    : base(agent, text, id);
}
/** The fake adds one read tool call per turn; the recorder's summary must have none. */
function plainRecorder(daemon: FakeDaemon) {
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId, since) => {
    const r = await read(agentId, messageId, since);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r;
  };
}
function stopBefore(room: Room, name: RoomEvent['event']): void {
  const append = room.append.bind(room);
  let armed = true;
  room.append = ((event: Parameters<Room['append']>[0]) => {
    if (armed && event.event === name) { armed = false; throw new Error(`test: worker stopped before ${name}`); }
    return append(event);
  }) as Room['append'];
}
const said = (room: Room, pid: string) => Object.values(room.state.dispatches).filter(d => d.participantId === pid);

/** What the first package after the swap repeats from the rebuild. */
function repeats(room: Room) {
  const all = said(room, 'p1');
  const rebuild = all.filter(d => d.kind === 'rebuild').at(-1)!;
  const next = all.filter(d => d.kind === 'say').at(-1)!;
  const rebuildRaw = new Set(rebuild.context!.raw.map(x => x.seq));
  return {
    rebuild, next,
    raw: next.context!.raw.filter(x => rebuildRaw.has(x.seq)).map(x => x.seq),
    summary: Boolean(rebuild.context!.summary && next.context!.summary && next.context!.summary.revision === rebuild.context!.summary.revision),
    intro: Boolean(rebuild.context!.intro && next.context!.intro),
  };
}

/** Topic, a pin, two consults to Codex that come back to Claude, then Claude over the threshold. */
async function upToSwap(svc: RoomService, room: Room) {
  await open(svc, room, '开场：走 SFTP 还是中继？');
  act(svc, room, 'pin', { seq: room.state.hostMessages[0].seq });
  act(svc, room, 'set_target', { target: 'p1' });
  for (const q of ['Codex 怎么看断线？', 'Codex 怎么看校验？']) {
    act(svc, room, 'say', { text: q, to: ['p2'], consult: true, fill: 'fill' });
    await drive(svc, room, () => idle(room));
    act(svc, room, 'say', { text: `Claude 接着说：${q}` });
    await drive(svc, room, () => idle(room));
  }
  act(svc, room, 'say', { text: '用量拉高' });
  await drive(svc, room, () => openStops(room.state).some(s => s.reason === 'context_swap_suggested'));
  await drive(svc, room, () => idle(room));
  return openStops(room.state).find(s => s.reason === 'context_swap_suggested')!;
}

test('T370 ① after 换新会话 the first package repeats nothing the rebuild gave (summary, window, opening)', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = highUsage(taskResponder());
  plainRecorder(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    const hint = await upToSwap(svc, room);
    act(svc, room, 'context_swap_now', { stop_seq: hint.seq });
    await drive(svc, room, () => room.state.participants[0].rotated.length === 1 && idle(room), 8000);
    // One more Codex turn so Claude has something genuinely new, then ask Claude.
    act(svc, room, 'say', { text: 'Codex 再补一句？', to: ['p2'], consult: true, fill: 'fill' });
    await drive(svc, room, () => idle(room));
    act(svc, room, 'say', { text: '换完之后问 Claude' });
    const r = repeats(room);
    assert.ok(r.rebuild.seq < room.state.participants[0].rotated[0].seq, '重建包排在 participant_rotated 之前（写记录的顺序不变）');
    assert.deepEqual(r.raw, [], '重建包给过的原文不再补');
    assert.equal(r.summary, false, '重建包给过的摘要不再给');
    assert.equal(r.intro, false, '开场信息每代次只给一次');
    assert.equal(r.next.context!.pins.length, 0, '约束也不重给');
    assert.ok(r.next.text.endsWith('【主持人】换完之后问 Claude'));
    assert.ok(r.next.text.includes('Codex 再补一句？'), '换会话之后的新内容照常附带（不漏）');
    await drive(svc, room, () => idle(room));
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T370 ② stopped after the rebuild line, before participant_rotated: the reload finishes the swap — one new session, nothing repeated or missed', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = highUsage(taskResponder());
  plainRecorder(daemon);
  const svc = service(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    const hint = await upToSwap(svc, room);
    const oldAgent = room.state.participants[0].agentId!;
    stopBefore(room, 'participant_rotated');
    act(svc, room, 'context_swap_now', { stop_seq: hint.seq });
    await drive(svc, room, () => said(room, 'p1').some(d => d.kind === 'rebuild' && d.agentId === room.state.participants[0].agentId && d.agentId !== oldAgent), 8000);
    assert.equal(eventsOf(room, 'participant_rotated').length, 0, '停在 participant_rotated 之前');
    const newAgent = room.state.participants[0].agentId!;
    await svc.stop();

    fresh = service(daemon);
    fresh.store.loadAll(() => {});
    const loaded = fresh.store.get(room.id)!;
    await drive(fresh, loaded, () => loaded.state.participants[0].rotated.length === 1 && idle(loaded), 8000);
    const rotated = eventsOf(loaded, 'participant_rotated');
    assert.equal(rotated.length, 1, '重载后补上换会话');
    assert.deepEqual({ old: rotated[0].old_agent_id, now: rotated[0].new_agent_id }, { old: oldAgent, now: newAgent });
    assert.equal(loaded.state.participants[0].agentId, newAgent, '没有再开第二个新会话');
    assert.equal(eventsOf(loaded, 'participant_created').filter(e => e.participant_id === 'p1').length, 2, 'Claude 一共两个会话');
    const rebuilds = said(loaded, 'p1').filter(d => d.kind === 'rebuild');
    assert.equal(rebuilds.length, 1, '重建包只排一次');
    assert.equal(daemon.agents.get(newAgent)!.sends.filter(m => m === rebuilds[0].messageId).length, 1, '重建包只送一次');
    await drive(fresh, loaded, () => openStops(loaded.state).every(s => s.reason !== 'context_swap_suggested') && idle(loaded));

    act(fresh, loaded, 'say', { text: 'Codex 再补一句？', to: ['p2'], consult: true, fill: 'fill' });
    await drive(fresh, loaded, () => idle(loaded));
    act(fresh, loaded, 'say', { text: '换完之后问 Claude' });
    const r = repeats(loaded);
    assert.deepEqual(r.raw, [], '不重复原文');
    assert.equal(r.summary, false, '不重复摘要');
    assert.equal(r.intro, false, '不重复开场信息');
    assert.ok(r.next.text.includes('Codex 再补一句？') && r.next.text.endsWith('【主持人】换完之后问 Claude'), '不漏');
    await drive(fresh, loaded, () => idle(loaded));
    assert.equal(eventsOf(loaded, 'participant_rotated').length, 1, '之后也不再换');
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T370 ③ a record the 0.8 engine wrote with that order (rebuild, then participant_rotated): 0.9 does not repeat it', async () => {
  const { task: old, FakeDaemon: OldFakeDaemon } = await legacyBuild('0.8.0');
  const env = tempHome();
  const daemon = new OldFakeDaemon();
  daemon.responder = highUsage(old.taskResponder());
  plainRecorder(daemon as unknown as FakeDaemon);
  const legacy = old.service(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = legacy.createRoom(old.spec(env.project, { shortName: 'room-test-rotate-08' }));
    await old.open(legacy, room, '开场：走 SFTP 还是中继？');
    old.act(legacy, room, 'say', { to: ['p2'], text: 'Codex 怎么看断线？', mode: 'auto' });
    await old.drive(legacy, room, () => old.idle(room));
    old.act(legacy, room, 'say', { to: ['p1'], text: '用量拉高', mode: 'auto' });
    // 0.8 swaps by itself above min(25% window, 200k): summary first, then the rotation.
    await old.drive(legacy, room, () => room.state.participants[0].rotated.length === 1 && old.idle(room), 15000);
    await legacy.stop();
    const all = events(room);
    const rebuildLine = all.filter(e => e.event === 'dispatch_queued' && e.participant_id === 'p1' && (e as { kind?: string }).kind === 'rebuild').at(-1)!;
    const rotatedLine = all.find(e => e.event === 'participant_rotated')!;
    assert.equal((all[0] as { plugin_version?: string }).plugin_version, '0.8.0');
    assert.ok(rebuildLine.seq < rotatedLine.seq, '0.8 的记录同样是重建包在前');

    fresh = service(daemon as unknown as FakeDaemon);
    fresh.store.loadAll(() => {});
    const loaded = fresh.store.get(room.id)!;
    act(fresh, loaded, 'say', { text: 'Codex 再补一句？', to: ['p2'] });
    await drive(fresh, loaded, () => idle(loaded));
    act(fresh, loaded, 'say', { text: '换完之后问 Claude', to: ['p1'] });
    const r = repeats(loaded);
    assert.deepEqual(r.raw, [], '0.8 重建包给过的原文不再补');
    assert.equal(r.summary, false, '0.8 重建包给过的摘要不再给');
    assert.ok(r.next.text.includes('Codex 再补一句？'), '之后的新内容照常补');
    // A 0.8 session gets the 0.9 opening once (R231/T350), then only the host's words.
    await drive(fresh, loaded, () => idle(loaded));
    act(fresh, loaded, 'say', { text: '再问一句', to: ['p1'] });
    assert.equal(said(loaded, 'p1').filter(d => d.kind === 'say').at(-1)!.text, '再问一句');
    await drive(fresh, loaded, () => idle(loaded));
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await legacy.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T370 ④ the R243 path (participant_rebuilt, then its rebuild) still counts once: the package after it is the host\'s words', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  plainRecorder(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '开场问题：结果怎么回传？');
    act(svc, room, 'finish', { note: '先到这里' });
    await drive(svc, room, () => Boolean(room.state.closed) && room.state.sessionArchives.length > 0);
    svc.reopenRoom(room, '接着聊', 'req-reopen-t370');
    act(svc, room, 'say', { text: '续接后问 Claude', to: ['p1'] });
    await drive(svc, room, () => idle(room));
    const rebuilt = eventsOf(room, 'participant_rebuilt').at(-1)!;
    const rebuild = said(room, 'p1').filter(d => d.kind === 'rebuild').at(-1)!;
    assert.ok(rebuilt.seq < rebuild.seq, 'R243 先写已重建、再排重建包');
    assert.equal(said(room, 'p1').filter(d => d.kind === 'say').at(-1)!.text, '续接后问 Claude', '重建之后那一包就是原话');
    act(svc, room, 'say', { text: '再问一句', to: ['p1'] });
    assert.equal(said(room, 'p1').filter(d => d.kind === 'say').at(-1)!.text, '再问一句');
    await drive(svc, room, () => idle(room));
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
