// R408: what the 0.10 screens read from the room view — the verifier named 「Claude · 新会话」 or
// 「参与者甲」 on the card and the dispatch line, the report's 「是否重跑了用例」 line, the session
// list's 验收方 row, the composer's 新开会话 option per executor (and whether its commands wait for the
// host), 资料 · 项目简报 (the file as written, or nothing once it no longer matches the record), the
// participant menu's 重给开场信息 state, and the draft keeping the verifier choice.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { RoomRpc } from '../server/rpc.ts';
import { pruneRoomDraft } from '../shared/core/drafts.ts';
import { reportReran, type TalkView, type TimelineItem } from '../shared/core/view.ts';
import type { Room } from '../server/store.ts';
import type { RoomService } from '../server/engine.ts';

const rpcView = async (svc: RoomService, room: Room): Promise<TalkView> =>
  (await new RoomRpc(svc, () => 'test').get({ roomId: room.id })).view as unknown as TalkView;
const implementItem = (view: TalkView) => view.timeline.find((t): t is Extract<TimelineItem, { type: 'host' }> => t.type === 'host' && t.kind === 'implement')!;
const PARTICIPANTS = [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }];

test('T410 data: a fresh verifier on the card and the dispatch line, the re-run line, the 验收方 row, the composer options', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ report: '结论：1 项不符\n是否重跑了用例：否（只读模式）\n## 用例结果\n- 1 加法用例：不符：2+3 得到 -1' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { participants: PARTICIPANTS }));
    await open(svc, room);
    let view = await rpcView(svc, room);
    assert.deepEqual(view.taskStart.freshVerifiers.codex, { provider: 'claude', label: 'Claude', mode: 'default', modeLabel: 'Always Ask', asksToRun: true }, 'Codex 执行 → Claude 新会话，命令要主持人批准');
    assert.deepEqual(view.taskStart.freshVerifiers.claude, { provider: 'codex', label: 'Codex', mode: 'auto', modeLabel: 'Default', asksToRun: false }, 'Claude 执行 → Codex 新会话，能直接跑');

    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await closedRelay(svc, room);
    view = await rpcView(svc, room);
    const task = view.tasks[0];
    assert.equal(task.roles.verifierSession, 'fresh');
    assert.equal(task.roles.verifierLabel, 'Claude · 新会话');
    assert.deepEqual(task.sections.verify.reran, { yes: false, text: '否（只读模式）' });
    assert.equal(task.sections.verify.passed, false);
    assert.match(implementItem(view).implement!.meta, /Claude（新会话） 验收$/);
    const row = view.sessionList.find(r => r.participantId === 'v1')!;
    assert.equal(row.role, '验收方');
    assert.equal(row.relay, 1);
    assert.ok(view.sessionList.filter(r => r.role === '执行方').every(r => r.participantId.startsWith('x')), '执行方行只有执行方');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T410 data: a participant verifier reads 「参与者甲」; an old report without the line shows nothing', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { participants: PARTICIPANTS }));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' }, verifier_session: 'participant', verifier: 'p1' });
    await closedRelay(svc, room);
    const view = await rpcView(svc, room);
    assert.equal(view.tasks[0].roles.verifierSession, 'participant');
    assert.equal(view.tasks[0].roles.verifierLabel, '参与者甲');
    assert.equal(view.tasks[0].sections.verify.reran, null, '0.9 的报告没有这一行');
    assert.match(implementItem(view).implement!.meta, /Claude 验收$/);
    assert.deepEqual(reportReran('结论：通过\n是否重跑了用例：是\n'), { yes: true, text: '是' });
    assert.deepEqual(reportReran('结论：通过\n是否重跑用例: 否 (没有测试)'), { yes: false, text: '否 (没有测试)' });
  } finally { await svc.stop(); env.cleanup(); }
});

test('T410 data: 资料 · 项目简报 shows the file while it matches the record; 重给开场信息 turns the opening due', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { participants: PARTICIPANTS }));
    let view = await rpcView(svc, room);
    assert.equal(view.brief, null, '第一句话之前没有简报');
    await open(svc, room);
    act(svc, room, 'say', { to: 'all', text: '约束：只改 tools 目录 BRIEF-UI' });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    await drive(svc, room, () => idle(room) && room.state.briefs.length >= 2);
    view = await rpcView(svc, room);
    const last = room.state.briefs.at(-1)!;
    assert.equal(view.brief!.version, last.version);
    assert.equal(view.brief!.path, last.path);
    assert.ok(view.brief!.text?.includes('约束：只改 tools 目录 BRIEF-UI'), '显示简报原文');
    fs.appendFileSync(last.path, '\n手改了一行\n');
    view = await rpcView(svc, room);
    assert.equal(view.brief!.text, null, '文件与记录不符：不显示');

    assert.equal(view.participants[0].thread.intro.due, false);
    act(svc, room, 'regive_intro', { participant_id: 'p1' });
    view = await rpcView(svc, room);
    assert.equal(view.participants[0].thread.intro.due, true, '菜单项此时停用：下一条本来就会带');
    assert.equal(view.participants[1].thread.intro.due, false);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T410 data: the composer draft keeps 新开会话 / 由讨论参与者验收', () => {
  const kept = pruneRoomDraft({ composer: { impl: { on: true, verifierSession: 'participant', verifier: 'p2' } } });
  assert.deepEqual(kept.composer?.impl, { on: true, verifierSession: 'participant', verifier: 'p2' });
  const junk = pruneRoomDraft({ composer: { impl: { on: true, verifierSession: 'other' as never } } });
  assert.equal(junk.composer?.impl?.verifierSession, undefined);
});
