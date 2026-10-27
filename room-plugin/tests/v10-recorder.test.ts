// T404 (R404): every summary is written in a new recorder session (the requirements in its system
// prompt), which is archived once it wrote — or failed. A resident recorder session of an older room
// is archived at its next summary.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { legacyBuild } from './helpers/legacy-builds.ts';
import { act, drive, events, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { Room } from '../server/store.ts';

const RULE = '不要调用任何工具，不要读写文件，不要执行命令';

/** The fake daemon adds one read tool call per turn; the recorder check counts tools. */
function noToolsForRecorder(daemon: { readReply: FakeDaemon['readReply']; agents: FakeDaemon['agents'] }) {
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId, since) => {
    const r = await read(agentId, messageId, since);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r;
  };
}

const compacts = (room: Room) => Object.values(room.state.dispatches).filter(d => d.kind === 'compact');
const recorderDone = (room: Room) => room.state.sessionArchives.filter(a => a.reason === 'recorder_done');

test('T404 two summaries, two recorder sessions, each archived after it wrote; a failed one is archived too', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const base = taskResponder();
  let fail = false;
  daemon.responder = (agent, text, id) => (fail && text.includes('· 记录员 · 写第') ? { reply: '没有按格式写' } : base(agent, text, id));
  noToolsForRecorder(daemon);
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'summary_update');
    await drive(svc, room, () => idle(room) && recorderDone(room).length === 1);
    const s1 = room.state.recorder!.agentId!;
    assert.equal(room.state.summaries.length, 1);
    const agent1 = daemon.agents.get(s1)!;
    assert.ok(agent1.systemPrompt?.includes(RULE), '记录员要求进系统提示词');
    const pkg1 = compacts(room)[0].text;
    assert.ok(!pkg1.includes(RULE), '包里没有记录员要求正文');
    for (const part of ['【上一版摘要】', '【房间约束 · 供理解', '【本次范围内的对话']) assert.ok(pkg1.includes(part), `包里有：${part}`);
    assert.deepEqual(recorderDone(room)[0].agentIds, [s1]);
    assert.ok(agent1.archivedAt, '写完就归档');
    assert.ok(!room.state.recorder!.removed);

    act(svc, room, 'say', { to: 'all', text: '第二问' });
    await drive(svc, room, () => idle(room));
    act(svc, room, 'summary_update');
    await drive(svc, room, () => idle(room) && recorderDone(room).length === 2);
    const s2 = room.state.recorder!.agentId!;
    assert.notEqual(s2, s1, '第二次摘要新开会话');
    assert.ok(compacts(room)[1].text.includes('【上一版摘要 · 第 1 版'), '包里带上一版摘要');
    assert.deepEqual(recorderDone(room)[1].agentIds, [s2]);
    assert.equal(daemon.agents.get(s1)!.sends.length, 1, '旧会话不再收东西');

    // A failed summary: its session is archived as well; the same input is not re-run by itself.
    fail = true;
    act(svc, room, 'say', { to: 'all', text: '第三问' });
    await drive(svc, room, () => idle(room));
    act(svc, room, 'summary_update');
    await drive(svc, room, () => room.state.summaryFailures.length === 1 && recorderDone(room).length === 3);
    const s3 = room.state.recorder!.agentId!;
    assert.ok(![s1, s2].includes(s3));
    assert.deepEqual(recorderDone(room)[2].agentIds, [s3], '写失败也归档');
    for (let i = 0; i < 5; i++) await svc.tick();
    assert.equal(compacts(room).length, 3, '同样的输入不自动重跑');
    assert.equal(recorderDone(room).length, 3, '只归档一次');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T404 an older room\'s resident recorder session is archived at its next summary', async () => {
  const { task: old, FakeDaemon: OldFakeDaemon } = await legacyBuild('0.9.0');
  const env = tempHome();
  const daemon = new OldFakeDaemon();
  daemon.responder = old.taskResponder();
  noToolsForRecorder(daemon);
  const legacy = old.service(daemon);
  let fresh: ReturnType<typeof service> | undefined;
  try {
    const room0 = legacy.createRoom(old.spec(env.project, { shortName: 'room-test-v10-rec' }));
    await old.open(legacy, room0);
    old.act(legacy, room0, 'summary_update');
    await old.drive(legacy, room0, () => old.idle(room0) && room0.state.summaries.length === 1);
    await legacy.stop();
    const resident = room0.state.recorder!.agentId!;

    fresh = service(daemon as unknown as FakeDaemon);
    fresh.store.loadAll(() => {});
    const room = fresh.store.get(room0.id)!;
    for (let i = 0; i < 5; i++) await fresh.tick();
    assert.equal(recorderDone(room).length, 0, '下一次摘要之前不动常驻会话');
    assert.ok(!daemon.agents.get(resident)!.archivedAt);

    daemon.responder = taskResponder() as never;
    act(fresh, room, 'say', { to: 'all', text: '接着说' });
    await drive(fresh, room, () => idle(room));
    act(fresh, room, 'summary_update');
    await drive(fresh, room, () => idle(room) && room.state.summaries.length === 2 && recorderDone(room).length >= 1 && !recorderDone(room).every(a => !a.agentIds.includes(room.state.recorder!.agentId!)));
    const now = room.state.recorder!.agentId!;
    assert.notEqual(now, resident, '按新方式新开会话');
    const archived = recorderDone(room).flatMap(a => a.agentIds);
    assert.ok(archived.includes(resident) && archived.includes(now), '常驻会话与这次的会话都归档');
    assert.ok(daemon.agents.get(resident)!.archivedAt);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await legacy.stop(); await fresh?.stop(); env.cleanup(); }
});
