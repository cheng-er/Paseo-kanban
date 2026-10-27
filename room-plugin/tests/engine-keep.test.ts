// R56 / T45: keep skip-user-instructions after a daemon restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeDaemon, tempHome, until } from './helpers/fake.ts';
import { RoomFixture } from './helpers/room-fixture.ts';
import { loadCatalog } from '../server/config.ts';
import { RoomService, type CreateSpec } from '../server/engine.ts';
import { readJsonl, type Room } from '../server/store.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { messageIdFor } from '../shared/core/record.ts';
import { RECORDER_ID } from '../shared/core/state.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const rid = () => `req-keep-${Date.now()}-${++n}`;

function service(daemon: FakeDaemon) {
  const catalog = loadCatalog(ROOT);
  catalog.defaults.worker.tickMs = 15;
  catalog.defaults.worker.waitSliceMs = 50;
  return new RoomService({ adapter: daemon, log: () => {}, catalog });
}

const spec = (project: string, extra: Partial<CreateSpec> = {}): CreateSpec => ({
  template: 'room', shortName: 'room-test-keep', projectDir: project,
  participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
  ...extra,
});

function answers(daemon: FakeDaemon) {
  daemon.responder = (agent, text) => {
    if (text.includes('· 记录员 · 写第')) {
      const seqs = [...text.matchAll(/^（seq (\d+)）/gm)].map(m => Number(m[1]));
      const first = seqs[seqs.length - 1] ?? 1;
      return { reply: `<<<摘要>>>\n## 主持人的决定\n无\n## 各方立场与改变\n- 参与者乙认为 90 天（seq ${first}）\n## 未解决\n无\n## 证据与事实\n无\n## 待办\n无\n<<<摘要结束>>>` };
    }
    if (text.includes('以下是重建的上下文')) return { reply: '已读' };
    return { reply: `${agent.title} 的回答` };
  };
}

function noToolsForRecorder(daemon: FakeDaemon) {
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId) => {
    const r = await read(agentId, messageId);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r;
  };
}

const act = (svc: RoomService, room: Room, action: string, payload: Record<string, unknown> = {}) => svc.act(room, action, payload, rid(), null);
const idle = (room: Room) => !Object.values(room.state.dispatches).some(d => ['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase));
const events = (room: Room) => readJsonl(room.jsonlPath).events;
const lastCreated = (room: Room, pid: string) => room.events.filter(e => e.event === 'participant_created' && e.participant_id === pid).at(-1) as { agent_id: string; reason?: string; user_config?: { skip_user_instructions: boolean } };
const lastRebuilt = (room: Room, pid: string) => room.events.filter(e => e.event === 'participant_rebuilt' && e.participant_id === pid).at(-1) as { reason?: string; new_agent_id: string } | undefined;
const viewOf = (svc: RoomService, room: Room) => buildTalkView(room.state, svc.catalog.capabilities, id => svc.liveStatus(id), new Date().toISOString(), 4000);

async function started(svc: RoomService, room: Room) {
  act(svc, room, 'start', { text: '题目：日志保留多久？' });
  await until(() => idle(room) && room.state.replies.length >= 2, 5000, 'topic answered');
}

test('T45 a discussion participant is rebuilt with keep_user_config after participant_closed', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    const old = room.state.participants[0].agentId!;
    daemon.restart();
    await until(() => room.state.participants[0].closedObserved, 5000, 'closed');
    act(svc, room, 'say', { to: ['p1'], text: '甲：重启后', mode: 'none' });
    await until(() => idle(room) && room.state.participants[0].rebuilt.length === 1, 5000, 'rebuilt');
    const created = lastCreated(room, 'p1');
    const rebuilt = lastRebuilt(room, 'p1')!;
    assert.equal(rebuilt.reason, 'keep_user_config');
    assert.equal(lastCreated(room, 'p1').reason, 'keep_user_config');
    assert.equal(created.user_config?.skip_user_instructions, true);
    assert.notEqual(created.agent_id, old);
    assert.equal(daemon.agents.get(created.agent_id)!.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
    const row = viewOf(svc, room).participants[0];
    assert.equal(row.keptUserConfig, true);
    assert.equal(row.keepSkipOnResume, true);
    assert.equal(row.userConfigNotice, '新会话已关闭用户级说明；守护进程重启后由讨论室重建新会话保持关闭');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T45 (0.10 R404) every summary gets a new recorder session, created with the switch — also after a restart', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  noToolsForRecorder(daemon);
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    act(svc, room, 'summary_update');
    await until(() => Boolean(room.state.recorder?.agentId) && idle(room), 5000, 'recorder created');
    const old = room.state.recorder!.agentId!;
    // The 0.3 path (a closed recorder session replaced to keep the switch) is gone: each summary
    // makes its own session anyway, always created with the switch.
    daemon.restart();
    const p2Before = room.state.replies.filter(r => r.participantId === 'p2').length;
    act(svc, room, 'say', { to: ['p2'], text: '乙：重启后', mode: 'auto' });
    await until(() => room.state.replies.filter(r => r.participantId === 'p2').length > p2Before, 5000, 'p2 answered');
    try { act(svc, room, 'summary_update'); } catch { /* a batch freeze may already have queued compact */ }
    await until(() => lastCreated(room, RECORDER_ID).agent_id !== old, 5000, 'new recorder');
    const created = lastCreated(room, RECORDER_ID);
    assert.equal(created.reason, 'one_shot');
    assert.equal(created.user_config?.skip_user_instructions, true);
    assert.equal(daemon.agents.get(created.agent_id)!.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
    assert.ok(!room.state.recorder!.removed, '重启后记录员照常');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T45 loadUserConfig still resumes the same session natively', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { participants: [{ provider: 'claude', model: null, mode: 'plan', loadUserConfig: true }, { provider: 'codex', model: null, mode: 'auto' }] }));
    svc.start();
    await started(svc, room);
    assert.equal(lastCreated(room, 'p1').user_config?.skip_user_instructions, false);
    const old = room.state.participants[0].agentId!;
    daemon.restart();
    await until(() => room.state.participants[0].closedObserved, 5000, 'closed');
    act(svc, room, 'say', { to: ['p1'], text: '甲：加载用户级说明', mode: 'none' });
    await until(() => idle(room) && room.state.replies.filter(r => r.participantId === 'p1').length === 2, 5000, 'answered');
    assert.equal(room.state.participants[0].agentId, old);
    assert.equal(lastRebuilt(room, 'p1'), undefined);
    assert.ok(!room.events.some(e => 'reason' in e && (e as { reason?: string }).reason === 'keep_user_config'));
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T45 a reopenedNatively leak is followed by a keep_user_config session', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  answers(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    await started(svc, room);
    const old = room.state.participants[0].agentId!;
    daemon.restart();
    await until(() => room.state.participants[0].closedObserved, 5000, 'closed');
    const s = room.state;
    const seq = s.lastSeq + 1;
    const messageId = messageIdFor(s.roomId, seq);
    room.append({
      event: 'dispatch_queued', participant_id: 'p1', agent_id: old, messageId, kind: 'rebuild', delivery: 'default', round: null, counts_round: false,
      text: '漏网', cc_seqs: [], provider: 'claude', model: null, mode: 'plan', template_version: s.templateVersion, prompt_version: s.promptVersion,
      stage_run_id: s.stageRunId, context: { mode: 'rebuild', pins: [], pin_changes: [], summary: null, summary_correction_from: null, raw: [], quote: [], omitted: [], chars: 0 },
    });
    room.append({ event: 'dispatch_accepted', participant_id: 'p1', agent_id: old, messageId, delivery_state: 'accepted' });
    room.append({
      event: 'turn_completed', participant_id: 'p1', agent_id: old, messageId, text: '漏网答', tools: { count: 0, files: [] },
      parse: { ok: true, fields: {} }, usage: { tokens: 1, source: 'reported' }, run_ms: 1, wait_ms: 0,
    });
    assert.equal(room.state.participants[0].reopenedNatively, true);
    const leaked = viewOf(svc, room).participants[0];
    assert.equal(leaked.reopenedNatively, true);
    act(svc, room, 'say', { to: ['p1'], text: '甲：漏网之后', mode: 'none' });
    await until(() => idle(room) && room.state.participants[0].rebuilt.length === 1, 5000, 'keep after leak');
    assert.equal(lastRebuilt(room, 'p1')!.reason, 'keep_user_config');
    assert.equal(lastCreated(room, 'p1').reason, 'keep_user_config');
    assert.notEqual(room.state.participants[0].agentId, old);
    assert.equal(room.state.participants[0].reopenedNatively, false);
    assert.equal(viewOf(svc, room).participants[0].keptUserConfig, true);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T45 a participant_rebuilt line without reason still loads', () => {
  const f = new RoomFixture({ participants: [{ provider: 'kimi', mode: 'plan' }] });
  const { batchId } = f.ask(['p1'], '问');
  f.freeze(batchId);
  f.push({ event: 'participant_created', participant_id: 'p1', agent_id: 'agent-p1', provider: 'kimi', model: null, mode: 'plan', title: 't' });
  f.rebuild('p1', batchId);
  assert.equal(f.state.participants[0].sessionChangeReason, null);
  assert.equal(f.state.participants[0].rebuilt.length, 1);
  assert.deepEqual(validateEvents(f.events), []);
});
