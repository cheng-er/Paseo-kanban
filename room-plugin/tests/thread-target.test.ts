// 0.9 R233 (T343): the current target. A message without recipients goes to it; 「问问另一家」
// names one other participant and leaves the target alone; removing the target hands it back to
// everyone; the target lives in the record, so a reload keeps it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { RoomService } from '../server/engine.ts';

test('T343 target: default recipient, consult keeps it, refusals, removal falls back to all, reload keeps it', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, 'A 端要拿到 B 端的执行结果，走 SFTP 回传还是走中继推送？');
    assert.equal(room.state.target, 'all', '默认是全部');

    act(svc, room, 'set_target', { target: 'p1' });
    assert.equal(room.state.target, 'p1');
    assert.equal(eventsOf(room, 'target_changed').at(-1)!.target, 'p1');
    act(svc, room, 'set_target', { target: 'p1' });
    assert.equal(eventsOf(room, 'target_changed').length, 1, '重复设同一对象不再写一行');

    act(svc, room, 'say', { text: '那 SFTP 断线了怎么重传？' });
    assert.deepEqual(room.state.hostMessages.at(-1)!.to, ['p1'], '不点名发给当前对象');
    await drive(svc, room, () => idle(room));

    // 问问另一家: one other participant, target unchanged; the next plain message goes back to it.
    act(svc, room, 'say', { text: '你觉得这套方案最大的漏洞在哪？', to: ['p2'], consult: true, fill: 'fill' });
    const consult = eventsOf(room, 'host_message').at(-1)!;
    assert.equal(consult.consult, true);
    assert.equal(consult.fill, 'fill');
    assert.deepEqual(consult.to, ['p2']);
    assert.equal(room.state.batches.at(-1)!.mode, 'auto', '补齐背景 = auto');
    assert.equal(room.state.target, 'p1', '请教不改变当前对象');
    await drive(svc, room, () => idle(room));
    act(svc, room, 'say', { text: '改名那步会被占用卡住，你怎么看？' });
    assert.deepEqual(room.state.hostMessages.at(-1)!.to, ['p1'], '下一条自动回到当前对象');
    await drive(svc, room, () => idle(room));
    act(svc, room, 'say', { text: '只问这一句', to: ['p2'], consult: true, fill: 'blind' });
    assert.equal(room.state.batches.at(-1)!.mode, 'none', '只问这一句 = none');
    await drive(svc, room, () => idle(room));

    // Refusals.
    assert.throws(() => act(svc, room, 'say', { text: '问当前对象', to: ['p1'], consult: true }), /已经是当前对象/);
    assert.throws(() => act(svc, room, 'say', { text: '问两位', to: ['p1', 'p2'], consult: true }), /只能问一位/);
    assert.throws(() => act(svc, room, 'say', { text: '没选人', consult: true }), /要选一位参与者/);
    assert.throws(() => act(svc, room, 'set_target', { target: 'recorder' }), /记录员不能设为当前对象/);
    assert.throws(() => act(svc, room, 'set_target', { target: 'p9' }), /请选择参与者/);
    act(svc, room, 'task_start', { text: '把 relay-test.txt 改成 b', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    const executor = room.state.executors[0].participant_id;
    assert.throws(() => act(svc, room, 'set_target', { target: executor }), /执行方不能设为当前对象/);

    // Removing the target hands the default back to everyone; a message without recipients reaches whoever is left.
    act(svc, room, 'remove_participant', { participantId: 'p1' });
    assert.equal(room.state.target, 'all');
    assert.equal(room.state.targetChanges.at(-1)!.reason, 'removed');
    assert.throws(() => act(svc, room, 'set_target', { target: 'p1' }), /已移出/);
    await drive(svc, room, () => idle(room));
    act(svc, room, 'say', { text: '现在只剩你了' });
    assert.deepEqual(room.state.hostMessages.at(-1)!.to, ['p2']);
    await drive(svc, room, () => idle(room));

    // The target is in the record: a restarted worker reads it back.
    act(svc, room, 'set_target', { target: 'p2' });
    await svc.stop();
    fresh = service(daemon);
    fresh.store.loadAll(() => {});
    const loaded = fresh.store.get(room.id)!;
    assert.equal(loaded.state.target, 'p2', '重新加载后当前对象不丢');
    assert.deepEqual(validateEvents(events(loaded)), []);

    // A closed room refuses.
    act(fresh, loaded, 'abandon');
    await drive(fresh, loaded, () => Boolean(loaded.state.closed));
    assert.throws(() => act(fresh!, loaded, 'set_target', { target: 'all' }), /现在不能/);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});
