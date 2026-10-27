// The 0.1 and old 0.2 guarantees that carry over to the one room (R46 and the §6 failure rows):
// guards from the form, what a session was created with, archiving, resend after a reload, delivery
// that cannot be confirmed, permission waiting, reopen failures, a missing project, oversized replies.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTestPaths, FakeDaemon, tempHome, until } from './helpers/fake.ts';
import { loadCatalog } from '../server/config.ts';
import { ActionError, RoomService, type CreateSpec } from '../server/engine.ts';
import { RoomRpc } from '../server/rpc.ts';
import { readArchive, readJsonl, setArchived, type Room } from '../server/store.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { openStops } from '../shared/core/context.ts';
import { currentDispatch } from '../shared/core/state.ts';
import { dateStamp } from '../shared/core/paths.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const rid = () => `req-misc-${Date.now()}-${++n}`;

function service(daemon: FakeDaemon) {
  const catalog = loadCatalog(ROOT);
  catalog.defaults.worker.tickMs = 15;
  catalog.defaults.worker.waitSliceMs = 50;
  return new RoomService({ adapter: daemon, log: () => {}, catalog });
}

const spec = (project: string, extra: Partial<CreateSpec> = {}): CreateSpec => ({
  template: 'room', shortName: 'room-test-m', projectDir: project,
  participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
  ...extra,
});
const act = (svc: RoomService, room: Room, action: string, payload: Record<string, unknown> = {}) => svc.act(room, action, payload, rid(), null);
const idle = (room: Room) => !Object.values(room.state.dispatches).some(d => ['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase));
const view = (svc: RoomService, room: Room) => buildTalkView(room.state, svc.catalog.capabilities, id => svc.liveStatus(id), new Date().toISOString(), 4000);

test('T64 an invalid configured timezone logs once at startup and falls back instead of refusing service', async () => {
  const env = tempHome();
  const catalog = loadCatalog(ROOT);
  catalog.defaults.timezone = 'Not/A_Time_Zone';
  const logs: string[] = [];
  const svc = new RoomService({ adapter: new FakeDaemon(), log: line => logs.push(line), catalog });
  try {
    svc.start();
    assert.equal(logs.filter(line => /invalid timezone Not\/A_Time_Zone; falling back to local time/.test(line)).length, 1);
    const room = svc.createRoom(spec(env.project, { shortName: 'room-test-bad-zone' }));
    assert.ok(room.state.recordDir.includes(dateStamp(new Date())));
  } finally { await svc.stop(); env.cleanup(); }
});

test('R26 guards come from the form or the command line alike; a non-positive-integer guard or budget is refused', () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  try {
    const a = svc.createRoom(spec(env.project, { shortName: 'room-test-g1', guards: { ask_limit: 5, token_budget: 300000, discussion_turn_minutes: 3 }, context: { window_chars: 800 } }));
    const b = svc.createRoom(spec(env.project, { shortName: 'room-test-g2', recordDir: path.join(env.project, 'g2'), guards: { ask_limit: 5, token_budget: 300000, discussion_turn_minutes: 3 }, context: { window_chars: 800 } }));
    assert.deepEqual(a.state.settings.guards, b.state.settings.guards);
    assert.equal(a.state.settings.guards.ask_limit, 5);
    assert.equal(a.state.settings.guards.discussion_turn_ms, 180000);
    assert.equal(a.state.settings.context!.window_chars, 800);
    assert.equal(a.state.settings.guards.discussion_rounds, undefined, 'R2 新房间不写轮数');
    for (const bad of [0, -1, 2.5]) {
      assert.throws(() => svc.createRoom(spec(env.project, { shortName: 'room-test-bad', recordDir: path.join(env.project, `b${bad}`), guards: { ask_limit: bad } })), ActionError, `提问上限 ${bad}`);
      assert.throws(() => svc.createRoom(spec(env.project, { shortName: 'room-test-bad', recordDir: path.join(env.project, `c${bad}`), guards: { token_budget: bad } })), ActionError, `预算 ${bad}`);
    }
    const plain = svc.createRoom(spec(env.project, { shortName: 'room-test-g3', recordDir: path.join(env.project, 'g3') }));
    assert.equal(plain.state.settings.guards.ask_limit, 30);
    assert.equal(plain.state.settings.guards.token_budget, 600000);
    // 0.9 (R232): new defaults — whole package 48000, catch-up before the recorder 40000.
    assert.equal(plain.state.settings.context!.package_chars, 48000);
    assert.equal(plain.state.settings.context!.catchup_chars, 40000);
  } finally { env.cleanup(); }
});

test('R46 the record says how a session was created, names only; a native reopen is flagged in the view', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = () => ({ reply: 'ok' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    act(svc, room, 'start', { text: '题目' });
    await until(() => idle(room) && room.state.replies.length === 2, 5000, 'answered');
    const created = room.events.filter(e => e.event === 'participant_created') as unknown as { participant_id: string; role: string; user_config: { skip_user_instructions: boolean; env: string[] } }[];
    const claude = created.find(e => e.participant_id === 'p1')!;
    assert.equal(claude.user_config.skip_user_instructions, true);
    assert.deepEqual(claude.user_config.env, ['CLAUDE_CODE_DISABLE_CLAUDE_MDS']);
    assert.equal(JSON.stringify(claude.user_config).includes('"1"'), false);
    assert.equal(claude.role, 'participant');
    assert.equal(created.find(e => e.participant_id === 'p2')!.user_config.skip_user_instructions, false);
    const p1 = view(svc, room).participants[0];
    assert.equal(p1.userConfig!.skipUserInstructions, true);
    assert.equal(p1.userConfigNotice, '新会话已关闭用户级说明；守护进程重启后由讨论室重建新会话保持关闭');
    assert.equal(p1.alias, '甲');
  } finally { await svc.stop(); env.cleanup(); }
});

test('R46 archiving hides a room from the default list and keeps every file; an unreadable archive.json shows rooms as not archived', async () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  try {
    const room = svc.createRoom(spec(env.project));
    const rpc = new RoomRpc(svc, () => 'connected');
    const snapshot = path.join(env.home, 'discussion-room', 'rooms', `${room.id}.json`);
    const before = room.events.length;
    assert.equal(rpc.archive({ roomId: room.id, archived: true }).ok, true);
    assert.ok(readArchive()[room.id]);
    assert.equal(room.events.length, before);
    assert.ok(fs.existsSync(room.jsonlPath) && fs.existsSync(snapshot));
    assert.ok(rpc.list().rooms.find(r => r.roomId === room.id)!.archivedAt);
    assert.ok(((await rpc.get({ roomId: room.id })).view as { archivedAt: string | null }).archivedAt);
    assert.equal(rpc.archive({ roomId: room.id, archived: false }).ok, true);
    assert.equal(rpc.list().rooms.find(r => r.roomId === room.id)!.archivedAt, null);
    setArchived(room.id, false);
    fs.writeFileSync(path.join(env.home, 'discussion-room', 'archive.json'), '{ 坏掉的 json');
    const list = rpc.list();
    assert.ok(list.archiveError);
    assert.equal(list.rooms.find(r => r.roomId === room.id)!.archivedAt, null);
  } finally { env.cleanup(); }
});

test('R46 a package queued before a reload is sent with the same id and lands once; a repeated requestId runs once across processes', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = () => ({ reply: 'ok' });
  const first = service(daemon);
  first.store.loadAll(() => {});
  const room = first.createRoom(spec(env.project));
  const rpc = new RoomRpc(first, () => 'connected');
  const requestId = rid();
  const a = await rpc.act({ requestId, roomId: room.id, action: 'start', payload: { text: '题目' }, baseSeq: null });
  const b = await rpc.act({ requestId, roomId: room.id, action: 'start', payload: { text: '题目' }, baseSeq: null });
  assert.equal(a.ok, true);
  assert.equal(b.duplicate, true);
  const queued = room.events.filter(e => e.event === 'dispatch_queued') as unknown as { messageId: string; text: string }[];
  const agentId = await daemon.createAgent({ provider: 'claude', model: null, thinking: null, mode: 'plan', cwd: env.project, title: 't', env: {}, idempotencyKey: `dr-${room.id}-create-p1-0` });
  room.append({ event: 'participant_created', participant_id: 'p1', agent_id: agentId, provider: 'claude', model: null, mode: 'plan', title: 't' });
  await daemon.send(agentId, queued[0].text, queued[0].messageId);
  await first.stop();
  const second = service(daemon);
  second.start();
  try {
    const reloaded = second.store.get(room.id)!;
    await until(() => idle(reloaded) && reloaded.state.replies.length === 2, 5000, 'answered after reload');
    assert.equal(daemon.userMessages(agentId, queued[0].messageId), 1);
    const c = await new RoomRpc(second, () => 'connected').act({ requestId, roomId: room.id, action: 'start', payload: { text: '题目' }, baseSeq: null });
    assert.equal(c.duplicate, true);
  } finally { await second.stop(); env.cleanup(); }
});

test('R46 an unconfirmed send stops that participant with the three answers; a key conflict stops it with a program error', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = () => ({ reply: 'ok' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    daemon.injected.set('*', 'agent_request_outcome_unknown');
    act(svc, room, 'start', { text: '题目' });
    await until(() => openStops(room.state).some(s => s.reason === 'outcome_unknown'), 5000, 'outcome unknown');
    const banner = view(svc, room).banners.find(b => b.title.includes('待核对'))!;
    assert.deepEqual(banner.actions.map(x => x.id), ['open_agent', 'resend_same', 'confirm_received']);
    daemon.injected.clear();
    const stop = openStops(room.state).find(s => s.reason === 'outcome_unknown')!;
    act(svc, room, 'resend_same', { stop_seq: stop.seq });
    await until(() => room.events.some(e => e.event === 'dispatch_resent'), 5000, 'resent');
    const room2 = svc.createRoom(spec(env.project, { shortName: 'room-test-k', recordDir: path.join(env.project, 'k') }));
    daemon.injected.set('*', 'agent_request_key_conflict');
    act(svc, room2, 'start', { text: '题目' });
    await until(() => openStops(room2.state).some(s => s.reason === 'key_conflict'), 5000, 'key conflict');
    assert.match(openStops(room2.state).find(s => s.reason === 'key_conflict')!.message, /程序错误：派活编号冲突/);
    daemon.injected.clear();
  } finally { await svc.stop(); env.cleanup(); }
});

test('R46 permission waiting pauses the run clock, shows a banner that points to the native page, and the plugin answers nothing', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = agent => (agent.provider === 'codex' ? { reply: '不写了', permission: { name: 'Write', title: 'Write x.txt' }, delayMs: 5 } : { reply: 'ok' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    act(svc, room, 'start', { text: '在当前目录新建文件 x.txt' });
    await until(() => currentDispatch(room.state, 'p2')?.phase === 'waiting', 5000, 'waiting');
    const banner = view(svc, room).banners.find(b => b.key === 'perm-p2')!;
    assert.match(banner.text, /讨论室不代答权限/);
    assert.deepEqual(banner.actions.map(x => x.id), ['open_agent']);
    await new Promise(r => setTimeout(r, 400));
    daemon.resolvePermission(room.state.participants[1].agentId!);
    await until(() => currentDispatch(room.state, 'p2')?.phase === 'completed', 5000, 'completed');
    const done = room.events.find(e => e.event === 'turn_completed' && e.participant_id === 'p2') as { run_ms: number; wait_ms: number };
    assert.ok(done.wait_ms >= 350 && done.run_ms < done.wait_ms, JSON.stringify(done));
  } finally { await svc.stop(); env.cleanup(); }
});

test('R46 an unexpected reopen failure stops that participant with rebuild and remove; rebuilding answers the question', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = (agent, text) => ({ reply: text.includes('以下是重建的上下文') ? '已读' : 'ok' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    act(svc, room, 'start', { text: '题目' });
    await until(() => idle(room) && room.state.replies.length === 2, 5000, 'answered');
    const oldCodex = room.state.participants[1].agentId!;
    daemon.reopenFails.add('codex');
    daemon.restart();
    await until(() => room.state.participants.every(p => p.closedObserved), 5000, 'closed');
    act(svc, room, 'say', { to: ['p2'], text: '乙：重启后', mode: 'none' });
    await until(() => openStops(room.state).some(s => s.reason === 'reopen_failed'), 5000, 'reopen failed');
    assert.deepEqual(view(svc, room).banners.find(b => b.title.includes('重开失败'))!.actions.map(x => x.id), ['remove_participant', 'rebuild_participant']);
    act(svc, room, 'rebuild_participant', { participantId: 'p2' });
    await until(() => room.events.some(e => e.event === 'participant_rebuilt') && idle(room) && room.state.replies.filter(r => r.participantId === 'p2' && r.kind === 'say').length === 2, 5000, 'rebuilt and answered');
    assert.notEqual(room.state.participants[1].agentId, oldCodex);
    assert.deepEqual(validateEvents(readJsonl(room.jsonlPath).events), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('§6 a missing project directory holds every send and refuses questions until it is back', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = () => ({ reply: 'ok' });
  const svc = service(daemon);
  const moved = `${env.project}-moved`;
  const records = fs.mkdtempSync(path.join(path.dirname(env.project), 'room-test-records-'));
  try {
    const room = svc.createRoom(spec(env.project, { recordDir: path.join(records, 'r') }));
    svc.start();
    act(svc, room, 'start', { text: '题目' });
    await until(() => idle(room) && room.state.replies.length === 2, 5000, 'answered');
    fs.renameSync(env.project, moved);
    await until(() => openStops(room.state).some(s => s.reason === 'project_missing'), 5000, 'missing');
    assert.throws(() => act(svc, room, 'say', { to: ['p1'], text: '追问', mode: 'none' }), /项目目录不存在/);
    fs.renameSync(moved, env.project);
    await until(() => !openStops(room.state).some(s => s.reason === 'project_missing'), 5000, 'back');
    act(svc, room, 'say', { to: ['p1'], text: '追问', mode: 'none' });
    await until(() => idle(room) && room.state.replies.length === 3, 5000, 'answered after');
  } finally {
    await svc.stop();
    if (fs.existsSync(moved)) fs.renameSync(moved, env.project);
    cleanupTestPaths(records);
    env.cleanup();
  }
});

test('§6 a project directory that takes the record with it holds the room and says why; nothing is written meanwhile', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = () => ({ reply: 'ok' });
  const svc = service(daemon);
  const rpc = new RoomRpc(svc, () => 'connected');
  const moved = `${env.project}-moved`;
  try {
    const room = svc.createRoom(spec(env.project, { recordDir: path.join(env.project, 'records') }));
    svc.start();
    act(svc, room, 'start', { text: '题目' });
    await until(() => idle(room) && room.state.replies.length === 2, 5000, 'answered');
    const lines = room.events.length;
    fs.renameSync(env.project, moved);
    await until(() => svc.faults.has(room.id), 5000, 'held');
    const got = (await rpc.get({ roomId: room.id })).view as { banners: { title: string; text: string }[]; composer: { enabled: boolean } };
    assert.match(got.banners[0].text, /房间记录也随之不在了/);
    assert.equal(got.composer.enabled, false);
    assert.equal(rpc.list().rooms.find(r => r.roomId === room.id)!.waitingFor, '项目目录缺失');
    assert.throws(() => act(svc, room, 'say', { to: ['p1'], text: 'x', mode: 'none' }), /项目目录不存在/);
    fs.renameSync(moved, env.project);
    await until(() => !svc.faults.has(room.id), 5000, 'released');
    assert.equal(readJsonl(room.jsonlPath).events.length, lines);
  } finally {
    await svc.stop();
    if (fs.existsSync(moved)) fs.renameSync(moved, env.project);
    env.cleanup();
  }
});

test('§6 an unwritable record directory refuses the room with the path and the reason', () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  try {
    const blocker = path.join(env.project, 'a-file');
    fs.writeFileSync(blocker, 'x');
    assert.throws(() => svc.createRoom(spec(env.project, { recordDir: path.join(blocker, 'records') })), (error: Error) => /记录目录不可用/.test(error.message) && error.message.includes(blocker));
    assert.equal(svc.store.rooms.size, 0);
  } finally { env.cleanup(); }
});

test('§6 a reply over 200 KB is stored whole and shown clipped', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const huge = '很长的内容。'.repeat(40_000);
  daemon.responder = () => ({ reply: huge });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    act(svc, room, 'start', { text: '题目' });
    await until(() => idle(room) && room.state.replies.length === 2, 5000, 'answered');
    const stored = room.events.filter(e => e.event === 'turn_completed').map(e => (e as { text: string }).text);
    assert.ok(stored.every(t => t === huge) && Buffer.byteLength(huge) > 200_000);
    const host = view(svc, room).timeline.find(i => i.type === 'host') as { batch: { recipients: { reply: { text: string; truncated: boolean } }[] } };
    const reply = host.batch.recipients[0].reply;
    assert.ok(reply.truncated && reply.text.length <= 4000);
  } finally { await svc.stop(); env.cleanup(); }
});
