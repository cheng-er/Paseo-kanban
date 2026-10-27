// R4 / T14: records of 0.1 and the old 0.2 stay readable — they load, regenerate and validate,
// old events keep their old meaning, and an unclosed old room is shown read only and never dispatched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { loadCatalog } from '../server/config.ts';
import { RoomService } from '../server/engine.ts';
import { roomsDir, writeAtomic } from '../server/store.ts';
import { RoomRpc } from '../server/rpc.ts';
import { decodeLines, type RoomEvent } from '../shared/core/record.ts';
import { foldEvents } from '../shared/core/state.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { buildLegacyView, summarizeRoom } from '../shared/core/view.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { pathInside } from '../shared/core/paths.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ACCEPTANCE = path.resolve(ROOT, '..', '..', 'acceptance', 'room-0.1', 'records');
const read = (file: string) => { const r = decodeLines(fs.readFileSync(file, 'utf8')); assert.deepEqual(r.errors, [], file); return r.events; };

function recordFiles(): string[] {
  const dirs = [path.join(ROOT, 'selftest', 'records'), ACCEPTANCE];
  const files = dirs.filter(d => fs.existsSync(d)).flatMap(d => fs.readdirSync(d).filter(f => f.endsWith('.jsonl')).map(f => path.join(d, f)));
  files.push(path.join(ROOT, 'verify', '0.2', 'room-300.jsonl'));
  return files;
}

test('T14 every old record (0.1 self-test, 0.1 acceptance, old 0.2) folds, validates and regenerates room.md', () => {
  const files = recordFiles();
  assert.ok(files.length >= 15, `${files.length} 份记录`);
  for (const file of files) {
    const events = read(file);
    const state = foldEvents(events);
    assert.equal(state.protocol, null, file);
    assert.ok(['discussion', 'implementation'].includes(state.template), file);
    assert.deepEqual(validateEvents(events), [], file);
    const md = renderRoomMarkdown(events);
    assert.ok(md.startsWith(`# 讨论室 · ${state.shortName}`), file);
    const view = buildLegacyView(state, null, state.lastTs, 4000);
    assert.equal(view.kind, 'legacy');
    assert.deepEqual(view.actions.map(a => a.id), ['export']);
    assert.equal(summarizeRoom(state).legacy, true);
  }
});

test('T14 old events keep their old meaning and are not turned into new ones', () => {
  const old02 = read(path.join(ROOT, 'verify', '0.2', 'room-300.jsonl'));
  const state = foldEvents(old02);
  assert.equal(state.batches.length, 0, '旧派活不映射成批次');
  assert.equal(state.summaries.length, 0, '旧纪要不映射成摘要版本');
  assert.equal(state.limitRaises.length, 0, 'rounds_extended 不映射成 limit_raised');
  const withRounds = old02.find(e => e.event === 'rounds_extended');
  if (withRounds) assert.ok(state.roundsExtendedLog.length > 0);
  assert.ok(state.anonymized || state.template === 'discussion');
});

test('T50 finished 0.2 room-1 records in their projects still load, validate and regenerate without gaining an export event', () => {
  const files = [
    path.join(ROOT, 'verify', '0.2', 'cp1', 'records', '20260914-room-test-l1-1740.jsonl'),
    path.join(ROOT, 'verify', '0.2', 'cp2', 'live', 'r1-2-room.jsonl'),
  ];
  for (const file of files) {
    const events = read(file);
    const state = foldEvents(events);
    assert.equal(state.protocol, 'room-1', file);
    assert.ok(state.closed, file);
    assert.ok(pathInside(state.projectDir, state.recordDir), file);
    assert.equal(events.some(e => e.event === 'conclusion_exported' || e.event === 'conclusion_export_failed'), false, file);
    assert.deepEqual(validateEvents(events), [], file);
    assert.equal(renderRoomMarkdown(events), renderRoomMarkdown(JSON.parse(JSON.stringify(events))), file);
    assert.equal(buildTalkView(state, null, () => 'closed', state.lastTs, 4000).kind, 'room', file);
  }
});

function forge(home: string, source: string, cut: (e: RoomEvent) => boolean) {
  const events = read(source);
  const keep: RoomEvent[] = [];
  for (const e of events) { if (cut(e)) break; keep.push(e); }
  const created = keep[0] as Extract<RoomEvent, { event: 'room_created' }>;
  const recordDir = path.join(home, 'records', created.short_name);
  fs.mkdirSync(recordDir, { recursive: true });
  fs.writeFileSync(path.join(recordDir, 'room.jsonl'), keep.map(e => JSON.stringify(e)).join('\n') + '\n');
  writeAtomic(path.join(roomsDir(), `${created.room_id}.json`), JSON.stringify({ last_seq: keep.length, room_id: created.room_id, record_dir: recordDir, short_name: created.short_name, template: created.template, updated_at: created.ts, state: {} }));
  return { roomId: created.room_id, lines: keep.length, recordDir };
}

test('R4 an unclosed old discussion and an unclosed old implementation load read only: no dispatch, only export, a notice in the view', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const catalog = loadCatalog(ROOT);
  catalog.defaults.worker.tickMs = 15;
  const svc = new RoomService({ adapter: daemon, log: () => {}, catalog });
  try {
    const selftest = path.join(ROOT, 'selftest', 'records');
    const discussion = fs.readdirSync(selftest).map(f => path.join(selftest, f)).find(f => (read(f)[0] as Extract<RoomEvent, { event: 'room_created' }>).template === 'discussion')!;
    const implementation = fs.readdirSync(selftest).map(f => path.join(selftest, f)).find(f => (read(f)[0] as Extract<RoomEvent, { event: 'room_created' }>).template === 'implementation')!;
    // Cut each record right before its first reply, leaving dispatches queued as if the plugin had stopped there.
    const d = forge(env.home, discussion, e => e.event === 'dispatch_accepted');
    const i = forge(env.home, implementation, e => e.event === 'dispatch_accepted');
    svc.start();
    await new Promise(r => setTimeout(r, 300));
    for (const forged of [d, i]) {
      const room = svc.store.get(forged.roomId)!;
      assert.ok(room, '旧房间能加载');
      assert.equal(room.state.closed, null);
      assert.equal(room.events.length, forged.lines, '没有写入任何新事件');
      assert.throws(() => svc.act(room, room.state.template === 'discussion' ? 'dispatch' : 'start', { text: 'x' }, 'req-legacy-0001', null), /旧版房间已停用，只读，不迁移/);
      assert.deepEqual(svc.act(room, 'export', {}, 'req-legacy-0002', null), { seq: forged.lines });
      const rpc = new RoomRpc(svc, () => 'connected');
      const beforeReopen = room.events.length;
      const reopened = await rpc.reopen({ requestId: `req-legacy-reopen-${room.id}`, roomId: room.id, note: '' });
      assert.equal(reopened.ok, false);
      assert.equal(reopened.code, 'read_only');
      assert.equal(room.events.length, beforeReopen, '只读旧版续接被拒绝且不写事件');
      const view = (await rpc.get({ roomId: forged.roomId })).view as { kind: string; notice: string };
      assert.equal(view.kind, 'legacy');
      assert.match(view.notice, /旧版房间已停用，只读，不迁移/);
      const listed = rpc.list().rooms.find(r => r.roomId === forged.roomId)!;
      assert.equal(listed.legacy, true);
      assert.equal(fs.readFileSync(path.join(forged.recordDir, 'room.jsonl'), 'utf8').split('\n').filter(Boolean).length, forged.lines);
    }
    assert.deepEqual(daemon.log, [], '没有创建会话、没有派活');
  } finally { await svc.stop(); env.cleanup(); }
});
