import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '../server/config.ts';
import { RoomService, type CreateSpec } from '../server/engine.ts';
import { RoomRpc } from '../server/rpc.ts';
import { readArchive, setArchived, sha256 } from '../server/store.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { FakeDaemon, tempHome, until } from './helpers/fake.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const rid = () => `req-reopen-${Date.now()}-${++n}`;

function service(daemon: FakeDaemon): RoomService {
  const catalog = loadCatalog(ROOT);
  catalog.defaults.worker.tickMs = 15;
  return new RoomService({ adapter: daemon, log: () => {}, catalog });
}

const spec = (projectDir: string): CreateSpec => ({
  template: 'room', shortName: 'room-test-reopen', projectDir,
  participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
});

test('T70/T71: room.reopen checks all preconditions, is idempotent, unarchives, and touches no session', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = service(daemon);
  const rpc = new RoomRpc(svc, () => 'connected');
  try {
    const room = svc.createRoom(spec(env.project));
    const openLines = room.events.length;
    const refused = await rpc.reopen({ requestId: rid(), roomId: room.id, note: '' });
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? '', /尚未结束/);
    assert.equal(room.events.length, openLines, '前置不满足不写事件');

    await rpc.act({ requestId: rid(), roomId: room.id, action: 'abandon', payload: {}, baseSeq: null });
    setArchived(room.id, true);
    const before = daemon.log.slice();
    const requestId = rid();
    const reopened = await rpc.reopen({ requestId, roomId: room.id, note: '继续确认' });
    assert.equal(reopened.ok, true, reopened.error ?? '');
    assert.equal(room.state.closed, null);
    assert.equal(readArchive()[room.id], undefined);
    assert.deepEqual(daemon.log, before, '续接不创建、不发送、不读取会话');
    assert.equal(room.events.filter(e => e.event === 'room_reopened').length, 1);
    assert.equal(room.events.filter(e => e.event === 'stop' && e.reason === 'reopened_abandoned').length, 1);

    const duplicate = await rpc.reopen({ requestId, roomId: room.id, note: '继续确认' });
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.duplicate, true);
    assert.equal(room.events.filter(e => e.event === 'room_reopened').length, 1);
    const asked = await rpc.act({ requestId: rid(), roomId: room.id, action: 'say', payload: { to: ['p1'], text: '一句话', mode: 'none' }, baseSeq: null });
    assert.equal(asked.ok, true, asked.error ?? '');
    assert.deepEqual(validateEvents(room.events), []);
  } finally {
    setArchived([...svc.store.rooms.keys()][0] ?? '00000000-0000-4000-8000-000000000000', false);
    env.cleanup();
  }
});

test('T69: project conclusion is overwritten only when its last recorded hash still matches', async () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  const rpc = new RoomRpc(svc, () => 'connected');
  try {
    const room = svc.createRoom(spec(env.project));
    room.append({ event: 'stage_entered', stage: 'talk', reason: '测试', stage_run_id: 'talk-1', request_id: rid() });
    const writeConclusion = (version: number, body: string) => {
      const artifact = room.writeRecordFile('结论.md', body);
      room.append({ event: 'artifact_written', kind: 'conclusion', version, artifacts: [artifact], sheet_version: null, missing_sections: [], source_seq: room.state.lastSeq, request_id: rid() });
      room.append({ event: 'stage_entered', stage: 'finish', reason: '测试结束', stage_run_id: `finish-${version}`, request_id: rid() });
      room.append({ event: 'room_closed', outcome: 'finished', request_id: rid() });
      (svc as unknown as { exportConclusion: (target: typeof room, requestId: string) => void }).exportConclusion(room, rid());
      return room.events.filter(e => e.event === 'conclusion_exported').at(-1)!;
    };

    const first = writeConclusion(1, '第一次');
    assert.equal(first.replaced, false);
    assert.ok(fs.existsSync(first.path));
    await rpc.reopen({ requestId: rid(), roomId: room.id, note: '第二次' });

    const second = writeConclusion(2, '第二次');
    assert.equal(second.path, first.path);
    assert.equal(second.replaced, true);
    assert.equal(sha256(fs.readFileSync(second.path)), second.sha256);
    await rpc.reopen({ requestId: rid(), roomId: room.id, note: '第三次' });

    fs.writeFileSync(second.path, '主持人改过');
    const third = writeConclusion(3, '第三次');
    assert.notEqual(third.path, second.path);
    assert.equal(third.replaced, false);
    assert.equal(fs.readFileSync(second.path, 'utf8'), '主持人改过');
    assert.deepEqual(validateEvents(room.events), []);
  } finally { env.cleanup(); }
});

test('T72: reaching the ask limit survives close and reopen; raising it permits the next question', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = () => ({ reply: '好' });
  const svc = service(daemon);
  const rpc = new RoomRpc(svc, () => 'connected');
  try {
    const room = svc.createRoom({ ...spec(env.project), guards: { ask_limit: 1 } });
    svc.start();
    const started = await rpc.act({ requestId: rid(), roomId: room.id, action: 'start', payload: { text: '一句话', to: ['p1'] }, baseSeq: null });
    assert.equal(started.ok, true, started.error ?? '');
    await until(() => room.state.replies.length === 1, 5000, 'first answer');
    await rpc.act({ requestId: rid(), roomId: room.id, action: 'abandon', payload: {}, baseSeq: null });

    await rpc.reopen({ requestId: rid(), roomId: room.id, note: '' });
    assert.equal(room.state.settings.guards.ask_limit, 1);
    assert.equal(room.state.stops.filter(x => x.reason === 'ask_limit' && x.cleared === null).length, 1);
    const blocked = await rpc.act({ requestId: rid(), roomId: room.id, action: 'say', payload: { to: ['p1'], text: '再问一句', mode: 'none' }, baseSeq: null });
    assert.equal(blocked.ok, false);
    assert.match(blocked.error ?? '', /提高上限/);

    const raised = await rpc.act({ requestId: rid(), roomId: room.id, action: 'raise_limit', payload: { guard: 'ask_limit', to: 3, note: '继续确认' }, baseSeq: null });
    assert.equal(raised.ok, true, raised.error ?? '');
    const asked = await rpc.act({ requestId: rid(), roomId: room.id, action: 'say', payload: { to: ['p1'], text: '再问一句', mode: 'none' }, baseSeq: null });
    assert.equal(asked.ok, true, asked.error ?? '');
    assert.equal(room.state.batches.length, 2);
  } finally { await svc.stop(); env.cleanup(); }
});
