// T408: the worker stops between two writes and a new worker picks the record up. Faults are
// injected by wrapping room.append in the test only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { sha256 } from '../server/store.ts';
import { act, closedRelay, drive, events, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { EventDraft } from '../shared/core/record.ts';
import type { Room } from '../server/store.ts';

/** The next append matching `when` throws before anything is written — the worker stopped there. */
function stopBefore(room: Room, when: (draft: EventDraft) => boolean): void {
  const real = room.append.bind(room);
  let armed = true;
  room.append = (draft: EventDraft) => {
    if (armed && when(draft)) { armed = false; throw new Error('SIMULATED_STOP'); }
    return real(draft);
  };
}

test('T408 the verifier session was created but participant_created never landed: the reload reuses it (idempotency key)', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  let fresh: ReturnType<typeof service> | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    stopBefore(room, d => d.event === 'participant_created' && d.participant_id === 'v1');
    const verifierAgents = () => [...daemon.agents.values()].filter(a => a.title.includes('派活 1 · 验收'));
    await drive(svc, room, () => verifierAgents().length === 1 && Object.values(room.state.dispatches).some(d => d.relayStep === 'verify'));
    await svc.stop();
    assert.equal(room.state.executors.find(p => p.participant_id === 'v1')!.agentId, null, '记录里还没有这个会话');

    fresh = service(daemon);
    fresh.store.loadAll(() => {});
    const loaded = fresh.store.get(room.id)!;
    const relay = await closedRelay(fresh, loaded);
    assert.equal(relay.closed?.outcome, 'completed');
    assert.equal(verifierAgents().length, 1, '没有重复建验收会话');
    assert.equal(loaded.state.executors.find(p => p.participant_id === 'v1')!.agentId, verifierAgents()[0].id);
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});

/** The fake daemon adds one read tool call per turn; the recorder check counts tools. */
function noToolsForRecorder(daemon: FakeDaemon) {
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId, since) => {
    const r = await read(agentId, messageId, since);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r;
  };
}

test('T408 the recorder session was archived and the next summary not queued yet: after a reload summaries go on as usual', async () => {
  for (const cut of ['after_line', 'before_line'] as const) {
    const env = tempHome();
    const daemon = new FakeDaemon();
    daemon.responder = taskResponder();
    noToolsForRecorder(daemon);
    const svc = service(daemon);
    let fresh: ReturnType<typeof service> | undefined;
    try {
      const room = svc.createRoom(spec(env.project, { shortName: `room-test-rec-${cut === 'after_line' ? 'a' : 'b'}` }));
      await open(svc, room);
      // before_line: Paseo archived the session, the worker stopped before sessions_archived.
      if (cut === 'before_line') stopBefore(room, d => d.event === 'sessions_archived' && d.reason === 'recorder_done');
      act(svc, room, 'summary_update');
      const s1 = () => room.state.recorder?.agentId ?? null;
      await drive(svc, room, () => Boolean(s1() && daemon.agents.get(s1()!)?.archivedAt) && (cut === 'before_line' || room.state.sessionArchives.length === 1));
      await svc.stop();
      const first = s1()!;

      fresh = service(daemon);
      fresh.store.loadAll(() => {});
      const loaded = fresh.store.get(room.id)!;
      act(fresh, loaded, 'say', { to: 'all', text: '接着说' });
      await drive(fresh, loaded, () => idle(loaded));
      act(fresh, loaded, 'summary_update');
      await drive(fresh, loaded, () => idle(loaded) && loaded.state.summaries.length === 2 && loaded.state.sessionArchives.filter(a => a.reason === 'recorder_done').length === 2);
      assert.ok(!loaded.state.recorder!.removed, `${cut}：记录员没有被当成移出`);
      assert.notEqual(loaded.state.recorder!.agentId, first, `${cut}：第二次摘要新开会话`);
      assert.equal(loaded.state.sessionArchives.filter(a => a.agentIds.includes(first)).length, 1, `${cut}：第一个会话只记一次归档`);
      assert.ok(!events(loaded).some(e => e.event === 'participant_removed'));
      assert.deepEqual(validateEvents(events(loaded)), []);
    } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
  }
});

test('T408 the brief file was written but brief_written never landed: the reload writes it again as the next version', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  let fresh: ReturnType<typeof service> | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    assert.equal(room.state.briefs.length, 1);
    const file = room.state.briefs[0].path;
    act(svc, room, 'say', { to: 'all', text: '约束：只改 tools 目录 FAULT-BRIEF' });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    stopBefore(room, d => d.event === 'brief_written');
    await drive(svc, room, () => fs.readFileSync(file, 'utf8').includes('FAULT-BRIEF'));
    await svc.stop();
    assert.equal(room.state.briefs.length, 1, '新文件已写，记录行没写');

    fresh = service(daemon);
    fresh.store.loadAll(() => {});
    fresh.start();
    const loaded = fresh.store.get(room.id)!;
    await drive(fresh, loaded, () => loaded.state.briefs.length === 2);
    const last = loaded.state.briefs.at(-1)!;
    assert.equal(last.version, 2);
    assert.equal(last.sha256, sha256(fs.readFileSync(file)), '补写的一行对得上文件');
    assert.ok(fs.readFileSync(file, 'utf8').includes('1. 约束：只改 tools 目录 FAULT-BRIEF'));
    await drive(fresh, loaded, () => idle(loaded));
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});

test('T408 the verifier session was archived but sessions_archived never landed: the reload writes the line, no removal', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  let fresh: ReturnType<typeof service> | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    stopBefore(room, d => d.event === 'sessions_archived' && d.reason === 'relay_done');
    const v1 = () => room.state.executors.find(p => p.participant_id === 'v1');
    await drive(svc, room, () => Boolean(v1()?.agentId && daemon.agents.get(v1()!.agentId!)?.archivedAt));
    await svc.stop();
    assert.ok(!room.state.sessionArchives.length, '归档行没写');

    fresh = service(daemon);
    fresh.store.loadAll(() => {});
    const loaded = fresh.store.get(room.id)!;
    await drive(fresh, loaded, () => loaded.state.sessionArchives.some(a => a.reason === 'relay_done'));
    const v = loaded.state.executors.find(p => p.participant_id === 'v1')!;
    assert.ok(!v.removed, '不当成外部移出');
    assert.ok(v.archived);
    assert.ok(!events(loaded).some(e => e.event === 'participant_removed'));
    assert.deepEqual(validateEvents(events(loaded)), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});
