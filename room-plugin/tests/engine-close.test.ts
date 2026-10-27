// Finishing or abandoning a room with turns still open (返工 W1): every open turn goes the way 「中断」 does
// before the room closes — a delivered turn is stopped through Paseo, a queued one is dropped.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeDaemon, tempHome, until, type Turn } from './helpers/fake.ts';
import { loadCatalog } from '../server/config.ts';
import { RoomService, type CreateSpec } from '../server/engine.ts';
import { RoomRpc } from '../server/rpc.ts';
import { readJsonl, type Room } from '../server/store.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { openStops } from '../shared/core/context.ts';
import type { RoomEvent } from '../shared/core/record.ts';
import type { DispatchState } from '../shared/core/state.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const rid = () => `req-close-${Date.now()}-${++n}`;
const SECTIONS = ['目标', '约束', '已选方案', '关键选择理由', '被排除的方案及原因', '验收标准', '需要重新请示的条件'];
const LONG = 1500;

function service(daemon: FakeDaemon) {
  const catalog = loadCatalog(ROOT);
  catalog.defaults.worker.tickMs = 15;
  catalog.defaults.worker.waitSliceMs = 50;
  return new RoomService({ adapter: daemon, log: () => {}, catalog });
}

const spec = (project: string): CreateSpec => ({
  template: 'room', shortName: 'room-test-close', projectDir: project,
  participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
});

type Slow = 'say' | 'recorder' | 'execute' | 'permission' | null;

/** Everyone answers at once, except the one kind of turn under test, which takes LONG and writes a file when it ends. */
function answers(daemon: FakeDaemon, slow: { kind: Slow }) {
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId) => {
    const r = await read(agentId, messageId);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r;
  };
  const late = (turn: Turn, file: string): Turn => ({ ...turn, delayMs: LONG, writeFile: file });
  daemon.responder = (agent, text) => {
    if (text.includes('· 记录员 · 写第')) {
      const seq = [...text.matchAll(/^（seq (\d+)）/gm)].map(m => Number(m[1])).at(-1) ?? 1;
      const turn = { reply: `<<<摘要>>>\n## 主持人的决定\n无\n## 各方立场与改变\n- 甲的看法（seq ${seq}）\n## 未解决\n无\n## 证据与事实\n无\n## 待办\n无\n<<<摘要结束>>>` };
      return slow.kind === 'recorder' ? late(turn, 'late-recorder.txt') : turn;
    }
    if (/派活 \d+ · 写任务说明】/.test(text)) return { reply: `<<<任务说明>>>\n${SECTIONS.map(x => `## ${x}\n内容`).join('\n')}\n<<<任务说明结束>>>` };
    if (/派活 \d+ · 执行/.test(text)) {
      const turn: Turn = { reply: '<<<交付说明>>>\n改完了\n<<<交付说明结束>>>' };
      if (slow.kind === 'permission') return { ...late(turn, 'late-execute.txt'), permission: { name: 'Edit', title: 'Edit relay-test.txt' } };
      return slow.kind === 'execute' ? late(turn, 'late-execute.txt') : turn;
    }
    if (/派活 \d+ · 验收/.test(text)) return { reply: '<<<验收报告>>>\n结论：通过\n<<<验收报告结束>>>' };
    const turn = { reply: `${agent.title} 的回答` };
    return slow.kind === 'say' && text.includes('乙再说一句') ? late(turn, 'late-say.txt') : turn;
  };
}

const act = (svc: RoomService, room: Room, action: string, payload: Record<string, unknown> = {}) => svc.act(room, action, payload, rid(), null);
const idle = (room: Room) => !Object.values(room.state.dispatches).some(d => ['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase));
const events = (room: Room) => readJsonl(room.jsonlPath).events;
const seqOf = (all: RoomEvent[], pick: (e: RoomEvent) => boolean) => all.find(pick)?.seq ?? -1;
const running = (room: Room, pick: (d: DispatchState) => boolean, phase: DispatchState['phase'] = 'accepted') =>
  Object.values(room.state.dispatches).find(d => pick(d) && d.phase === phase) ?? null;

async function found<T>(get: () => T | null, label: string): Promise<T> {
  let value: T | null = null;
  await until(() => (value = get()) !== null, 5000, label);
  return value!;
}

async function open(svc: RoomService, room: Room) {
  act(svc, room, 'start', { text: '题目：只改一个字符' });
  await until(() => idle(room) && room.state.replies.length === 2, 5000, 'topic answered');
}

/** Brings the room to the situation under test; returns the open turn and its session. */
async function situation(svc: RoomService, room: Room, daemon: FakeDaemon, kind: Exclude<Slow, null>): Promise<{ d: DispatchState; agentId: string; file: string }> {
  if (kind === 'say') {
    act(svc, room, 'say', { to: ['p2'], text: '乙再说一句', mode: 'none' });
    const d = await found(() => running(room, x => x.kind === 'say' && x.participantId === 'p2'), 'codex answering');
    return { d, agentId: room.state.participants[1].agentId!, file: 'late-say.txt' };
  }
  if (kind === 'recorder') {
    act(svc, room, 'summary_update');
    const d = await found(() => running(room, x => x.kind === 'compact'), 'recorder writing');
    return { d, agentId: room.state.recorder!.agentId!, file: 'late-recorder.txt' };
  }
  act(svc, room, 'task_start', { text: '把 relay-test.txt 改一个字符', executor: { provider: 'codex', mode: 'auto' } });
  const d = await found(() => running(room, x => x.relayStep === 'execute', kind === 'permission' ? 'waiting' : 'accepted'), kind === 'permission' ? 'executor waits for permission' : 'executor running');
  void daemon;
  return { d, agentId: room.state.executors.find(p => p.participant_id === d.participantId)!.agentId!, file: 'late-execute.txt' };
}

for (const kind of ['say', 'recorder', 'execute', 'permission'] as const) {
  for (const how of ['finish', 'abandon'] as const) {
    test(`W1 ${how} while ${kind === 'say' ? 'a participant answers' : kind === 'recorder' ? 'the recorder writes' : kind === 'execute' ? 'the executor runs' : 'the executor waits for permission'}: interrupt first, then cancel, end the relay and close`, async () => {
      const env = tempHome();
      const daemon = new FakeDaemon();
      answers(daemon, { kind });
      const svc = service(daemon);
      try {
        const room = svc.createRoom(spec(env.project));
        svc.start();
        await open(svc, room);
        const { d, agentId, file } = await situation(svc, room, daemon, kind);
        if (kind === 'permission') {
          // Paseo pushes "permission resolved" while the stop call is still out, as it did in the live run.
          const cancel = daemon.cancel.bind(daemon);
          daemon.cancel = async id => { svc.onPermission(id, null, `perm-${d.messageId}`); await new Promise(r => setTimeout(r, 30)); await cancel(id); };
        }
        const rpc = new RoomRpc(svc, () => 'connected');
        const reply = await rpc.act({ requestId: rid(), roomId: room.id, action: how, payload: how === 'finish' ? { note: '收工', ...(d.relayId ? { end_relay: true } : {}) } : {}, baseSeq: null });
        assert.equal(reply.ok, true, reply.error ?? '');
        assert.ok(room.state.closed, '回复时房间已经关闭');
        // 0.8 (R206): the reply waits out the whole closing lifecycle — room_closed plus the
        // sessions_archived line that may follow it — so its seq is the record's last seq.
        assert.equal(reply.seq, room.state.lastSeq, '回复带回关闭收尾的最后一行');
        assert.equal(room.state.closed!.outcome, how === 'finish' ? 'finished' : 'abandoned');

        assert.deepEqual(daemon.log.filter(l => l.startsWith('cancel')), [`cancel ${agentId}`], '只中断进行中的那个会话，且只一次');
        const reason = how === 'finish' ? '房间结束' : '房间放弃';
        const all = events(room);
        const interrupt = seqOf(all, e => e.event === 'interrupt_requested' && e.messageId === d.messageId);
        const canceled = all.find(e => e.event === 'turn_canceled' && e.messageId === d.messageId) as Extract<RoomEvent, { event: 'turn_canceled' }> | undefined;
        assert.ok(interrupt > 0, 'interrupt_requested 已写');
        assert.equal((all.find(e => e.seq === interrupt) as Extract<RoomEvent, { event: 'interrupt_requested' }>).reason, reason);
        assert.equal((all.find(e => e.seq === interrupt) as Extract<RoomEvent, { event: 'interrupt_requested' }>).error, null);
        assert.equal(canceled?.reason, `${reason}，已请求中断`);
        assert.ok(interrupt < canceled!.seq, '先请求中断，再写取消');
        assert.ok(!all.some(e => (e.event === 'turn_completed' && e.messageId === d.messageId) || (e.event === 'permission_resolved' && e.participant_id === d.participantId)), '中断的回合不记入回复，也没有人答复权限');
        if (d.relayId) {
          const relay = room.state.relays.at(-1)!;
          assert.equal(relay.closed?.outcome, 'ended');
          assert.equal(relay.lock.state, 'released');
          assert.ok(canceled!.seq < seqOf(all, e => e.event === 'relay_closed'), '取消之后才结束接力');
        }
        assert.ok(canceled!.seq < room.state.closed!.seq);
        if (kind === 'recorder') assert.equal(room.state.summaryFailures.length, 0, '关闭时不再记摘要失败');
        if (how === 'finish') assert.ok(fs.existsSync(path.join(room.recordDir, '结论.md')));

        await new Promise(r => setTimeout(r, LONG + 300));
        assert.ok(!fs.existsSync(path.join(env.project, file)), '会话被中断，房间关闭之后没有再写文件');
        assert.deepEqual(validateEvents(events(room)), []);
        // 0.13 adds an RPC result receipt after the action, without another business transition.
        // The close remains the last business event; its reply includes the final receipt seq.
        assert.equal(events(room).filter(e => e.event !== 'sessions_archived' && e.event !== 'rpc_completed').at(-1)!.event, 'room_closed');
        const receipt=events(room).at(-1)!;
        assert.equal(receipt.event,'rpc_completed');
        if(receipt.event==='rpc_completed'){assert.equal(receipt.action,how);assert.equal(receipt.reply.seq,reply.seq);assert.equal(receipt.reply.ok,true);}
      } finally { await svc.stop(); env.cleanup(); }
    });
  }
}

test('W1 a turn still queued when the room closes was never sent: it is dropped without a stop call', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon, { kind: null });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await open(svc, room);
    act(svc, room, 'say', { to: ['p1', 'p2'], text: '再各说一句', mode: 'none' });
    const queued = Object.values(room.state.dispatches).filter(d => d.kind === 'say' && d.phase === 'queued');
    assert.equal(queued.length, 2);
    act(svc, room, 'abandon');
    assert.throws(() => act(svc, room, 'say', { to: ['p1'], text: '还想问', mode: 'none' }), /房间正在结束/);
    await until(() => room.state.closed !== null, 5000, 'closed');
    await new Promise(r => setTimeout(r, 200));
    assert.deepEqual(daemon.log.filter(l => l.startsWith('cancel')), []);
    for (const d of queued) {
      assert.ok(!daemon.log.includes(`send ${room.state.participants.find(p => p.participant_id === d.participantId)!.agentId} ${d.messageId}`), '没有发出');
      assert.equal(room.state.dispatches[d.seq].error, '房间放弃，排队未发');
    }
    const all = events(room);
    assert.ok(!all.some(e => e.event === 'interrupt_requested'));
    assert.deepEqual(validateEvents(all), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('W1 a turn the host already asked to stop is not stopped again — the close confirms it instead', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon, { kind: 'say' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await open(svc, room);
    const { d, agentId } = await situation(svc, room, daemon, 'say');
    // The stop call does not end the turn (a background command keeps running); the host then
    // finishes the room. R142: the close must wait for the confirmed end — no early room_closed.
    const realCancel = daemon.cancel.bind(daemon);
    let reallyCancel = false;
    daemon.cancel = async id => { daemon.log.push(`cancel ${id}`); if (reallyCancel) await realCancel(id); };
    act(svc, room, 'interrupt', { participantId: 'p2' });
    await until(() => room.state.dispatches[d.seq].interruptRequested, 5000, 'interrupt requested');
    act(svc, room, 'finish', { note: '收工' });
    await new Promise(r => setTimeout(r, 400));
    assert.equal(room.state.closed, null, '停止未确认：房间不能关');
    assert.ok(openStops(room.state).some(x => x.reason === 'stop_unconfirmed'), 'stop_unconfirmed 停点在');
    assert.deepEqual(daemon.log.filter(l => l.startsWith('cancel')), [`cancel ${agentId}`], '已请求过的停止不重发');
    assert.equal(events(room).filter(e => e.event === 'interrupt_requested').length, 1, '中断意图只写一次');

    reallyCancel = true;
    await until(() => room.state.closed !== null, 8000, 'closed after the turn is confirmed ended');
    assert.equal(room.state.closed!.outcome, 'finished');
    assert.deepEqual(daemon.log.filter(l => l.startsWith('cancel')), [`cancel ${agentId}`], '全程只停了一次');
    const all = events(room);
    assert.equal((all.find(e => e.event === 'turn_canceled' && e.messageId === d.messageId) as Extract<RoomEvent, { event: 'turn_canceled' }>).reason, '房间结束，已请求中断');
    assert.equal(all.filter(e => e.event !== 'sessions_archived').at(-1)!.event, 'room_closed');
    assert.deepEqual(validateEvents(all), []);
  } finally { await svc.stop(); env.cleanup(); }
});
