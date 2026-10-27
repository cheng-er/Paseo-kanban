// 0.8 (R206 / T310–T313): closing or abandoning a room archives every session it drove —
// after the close lands, durable choice on the intent line, failures recorded not blocking;
// removing a participant archives its sessions; prefs.json remembers the choice; a reopened
// room touches nothing until the next question retrieves the session as it was (S9).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome, until } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, idle, open, rid, service, spec, taskResponder } from './helpers/task.ts';
import { participant, sessions } from '../shared/core/state.ts';
import { prefsFile, readPrefs } from '../server/store.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { loadCatalog } from '../server/config.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { Room } from '../server/store.ts';

const allAgentIds = (room: Room) => sessions(room.state).flatMap(p => p.agentIds);
const archivedIds = (room: Room) => eventsOf(room, 'sessions_archived').flatMap(e => e.agent_ids);

test('T310 a finish archives every session after the close lands; keep archives nothing', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    // Give all four kinds a session: two participants, the recorder (summary), an executor.
    act(svc, room, 'summary_update', {});
    await svc.actTaskStart(room, { text: '派个活', executor: { provider: 'codex', model: null, mode: 'auto', thinking: null }, writer: null, verifier: 'p1' }, rid());
    await closedRelay(svc, room);
    await drive(svc, room, () => idle(room) && Boolean(room.state.recorder?.agentIds.length));
    const ids = allAgentIds(room);
    assert.equal(ids.length, 4, 'p1 + p2 + recorder + executor');
    act(svc, room, 'finish', { note: '收工' });
    await drive(svc, room, () => Boolean(room.state.closed));
    // 0.10 (R404): the recorder's own session was archived after its summary already (recorder_done).
    await until(() => room.state.sessionArchives.some(a => a.reason === 'room_closed'), 5000, 'sessions_archived');
    const closed = eventsOf(room, 'room_closed')[0];
    const arch = eventsOf(room, 'sessions_archived').find(e => e.reason === 'room_closed')!;
    assert.equal(closed.sessions, 'archived');
    assert.equal(arch.reason, 'room_closed');
    assert.ok(arch.seq > closed.seq, '归档在关闭收束之后');
    assert.deepEqual(new Set(arch.agent_ids), new Set(ids));
    assert.equal(arch.failed ?? null, null);
    for (const id of ids) assert.ok(daemon.agents.get(id)!.archivedAt, `${id} archived in Paseo`);
    assert.equal(eventsOf(room, 'room_closed').length, 1);
    assert.deepEqual(validateEvents(events(room)), []);

    // keep: nothing is archived, the choice lands on room_closed.
    const keep = svc.createRoom(spec(env.project, { shortName: 'room-test-keep' }));
    await open(svc, keep);
    act(svc, keep, 'finish', { note: '留着', sessions: 'keep' });
    await drive(svc, keep, () => Boolean(keep.state.closed));
    await until(() => keep.state.lastSeq >= keep.state.closed!.seq, 5000, 'keep close');
    assert.equal(eventsOf(keep, 'room_closed')[0].sessions, 'kept');
    assert.equal(eventsOf(keep, 'sessions_archived').length, 0, 'keep 不归档');
    for (const id of allAgentIds(keep)) assert.equal(daemon.agents.get(id)!.archivedAt, null);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T310b a restart between room_closed and sessions_archived archives through recovery', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const ids = allAgentIds(room);
    // Simulate the crash: close intent lands, room_closed written, then the worker dies before
    // the archive — replay by appending the two lines by hand (the intent carries the choice).
    room.append({ event: 'finish_requested', note: '收工', final_summary: false, sessions: 'archive' });
    room.append({ event: 'room_closed', outcome: 'finished', sessions: 'archived' });
    assert.equal(eventsOf(room, 'sessions_archived').length, 0);
    const svc2 = service(daemon);
    try {
      await svc2.start();
      const room2 = svc2.store.get(room.id)!;
      await drive(svc2, room2, () => room2.state.sessionArchives.length === 1);
      const arch = eventsOf(room2, 'sessions_archived')[0];
      assert.equal(arch.reason, 'room_closed');
      assert.equal(arch.recovery, '0.7.1-r1', '恢复驱动补的归档带恢复标');
      assert.deepEqual(new Set(arch.agent_ids), new Set(ids));
      for (const id of ids) assert.ok(daemon.agents.get(id)!.archivedAt);
      assert.deepEqual(validateEvents(events(room2)), []);
    } finally { await svc2.stop(); }
  } finally { await svc.stop(); env.cleanup(); }
});

test('T311 an archive failure still closes the room; failed lists it and the view hints', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const p1Agent = participant(room.state, 'p1')!.agentId!;
    const orig = daemon.archive.bind(daemon);
    daemon.archive = async (id: string) => { if (id === p1Agent) throw new Error('归档服务不可用'); return orig(id); };
    act(svc, room, 'finish', { note: '收工' });
    await drive(svc, room, () => Boolean(room.state.closed));
    await until(() => room.state.sessionArchives.length === 1, 5000, 'sessions_archived');
    const arch = eventsOf(room, 'sessions_archived')[0];
    assert.deepEqual(arch.failed, [{ agent_id: p1Agent, error: '归档服务不可用' }]);
    assert.equal(participant(room.state, 'p1')!.archived, false, 'failed id 不算归档');
    assert.equal(participant(room.state, 'p2')!.archived, true);
    const catalog = loadCatalog(path.resolve('.'));
    const view = buildTalkView(room.state, catalog.capabilities, () => undefined, new Date().toISOString(), 120);
    assert.match(view.sessionNotice ?? '', /1 个会话没能归档/, '不拦路的提示');
    assert.equal(view.banners.some(b => b.tone === 'block'), false, '失败不拦路');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T312 removing a participant archives its sessions; the sessions choice is remembered', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const p2Ids = participant(room.state, 'p2')!.agentIds;
    act(svc, room, 'remove_participant', { participantId: 'p2' });
    await until(() => room.state.sessionArchives.length === 1, 5000, 'sessions_archived');
    const arch = eventsOf(room, 'sessions_archived')[0];
    assert.equal(arch.reason, 'participant_removed');
    assert.deepEqual(arch.agent_ids, p2Ids);
    assert.equal(participant(room.state, 'p2')!.archived, true);
    for (const id of p2Ids) assert.ok(daemon.agents.get(id)!.archivedAt);
    assert.equal(participant(room.state, 'p1')!.removed, false, '别人不受影响');
    // prefs: an explicit keep is remembered and becomes the next default.
    act(svc, room, 'finish', { note: '收工', sessions: 'keep' });
    await drive(svc, room, () => Boolean(room.state.closed));
    assert.equal(readPrefs().finishSessions, 'keep');
    assert.ok(fs.existsSync(prefsFile()));

    const room2 = svc.createRoom(spec(env.project, { shortName: 'room-test-pref' }));
    await open(svc, room2);
    act(svc, room2, 'finish', { note: '默认沿用' });
    await drive(svc, room2, () => Boolean(room2.state.closed));
    assert.equal(eventsOf(room2, 'room_closed')[0].sessions, 'kept', '上次的选择成了默认');
    assert.equal(eventsOf(room2, 'sessions_archived').length, 0);
    assert.deepEqual(validateEvents(events(room)), []);
    assert.deepEqual(validateEvents(events(room2)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T313 reopening touches no session; the next question retrieves it as it was (S9)', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const p2Agent = participant(room.state, 'p2')!.agentId!;
    act(svc, room, 'finish', { note: '收工' });
    await drive(svc, room, () => Boolean(room.state.closed));
    await until(() => room.state.sessionArchives.length === 1, 5000, 'sessions_archived');
    assert.ok(daemon.agents.get(p2Agent)!.archivedAt);
    const callsBefore = daemon.log.length;
    svc.reopenRoom(room, '回来', rid());
    assert.equal(room.state.closed, null);
    assert.equal(daemon.log.length, callsBefore, '续接本身不触碰任何会话');
    assert.equal(participant(room.state, 'p2')!.archived, true, '归档标记还在');

    act(svc, room, 'say', { to: ['p2'], text: '续接第一问', mode: 'none' });
    await drive(svc, room, () => idle(room));
    assert.equal(daemon.agents.get(p2Agent)!.archivedAt, null, '照常发送自动取回');
    assert.equal(participant(room.state, 'p2')!.archived, false);
    assert.ok(room.state.replies.at(-1)!.text.length > 0);
    assert.equal(eventsOf(room, 'participant_removed').length, 0, '房间自己的归档不被当成移出');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
