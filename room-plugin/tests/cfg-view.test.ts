// 0.8 (R207 / T314): the room view carries every config fact the UI needs — expected config
// with labels and resolved provider defaults, expected-vs-applied with the 「下一次提问起生效」
// note, the change guard's reason, a reply's 「模型 · 思考」 tag, config-change system rows,
// the config_apply_failed banner with retry/revert, the merged session list, and the task
// composer's lastConfig. rpc.get prefetches one model list per provider; a failed fetch
// degrades to raw ids, never a broken view.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome, until } from './helpers/fake.ts';
import { act, closedRelay, drive, eventsOf, idle, open, rid, service, spec, taskResponder } from './helpers/task.ts';
import { participant } from '../shared/core/state.ts';
import { RoomRpc } from '../server/rpc.ts';
import type { TalkView, TimelineItem } from '../shared/core/view.ts';
import type { Room } from '../server/store.ts';
import type { RoomService } from '../server/engine.ts';

const rpcView = async (svc: RoomService, room: Room): Promise<TalkView> =>
  (await new RoomRpc(svc, () => 'test').get({ roomId: room.id })).view as unknown as TalkView;
const repliesOf = (view: TalkView, pid: string) =>
  view.timeline.filter((t): t is Extract<TimelineItem, { type: 'reply' }> => t.type === 'reply' && t.reply.participantId === pid);
const configRows = (view: TalkView) =>
  view.timeline.filter((t): t is Extract<TimelineItem, { type: 'event' }> => t.type === 'event' && t.icon === 'Settings2');

test('T314 participant config: labels, defaults, pending note; change row and reply tags', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    await svc.actConfig(room, { participant_id: 'p1', model: 'fable-5.1', thinking: 'low', mode: 'plan', expect: { model: null, thinking: null, mode: 'plan' } }, rid());
    await svc.actConfig(room, { participant_id: 'p2', model: null, thinking: null, mode: 'full-access', expect: { model: null, thinking: null, mode: 'auto' } }, rid());

    const view = await rpcView(svc, room);
    const p1 = view.participants.find(p => p.id === 'p1')!;
    assert.equal(p1.config.model, 'fable-5.1');
    assert.equal(p1.config.modelLabel, 'Fable 5.1');
    assert.equal(p1.config.thinking, 'low');
    assert.equal(p1.config.thinkingLabel, '低');
    assert.equal(p1.config.mode, 'plan');
    assert.equal(p1.config.modeLabel, 'Plan');
    assert.deepEqual(p1.config.defaults, { model: 'fable-5.1', modelLabel: 'Fable 5.1', thinking: 'high', thinkingLabel: '高' });
    assert.equal(p1.config.aligned, false);
    assert.equal(p1.config.pendingNote, '下一次提问起生效');
    assert.equal(p1.config.unchecked, false);
    assert.deepEqual(p1.config.change, { ok: true, reason: null });

    // One system row per change — the new side says 「思考」, the old side resolves to the defaults it ran with.
    const rows = configRows(view);
    assert.equal(rows.length, 2);
    assert.match(rows[0].text, /你把 Claude 改为 Fable 5\.1 · 思考 低（原来是 Fable 5\.1 · 高），下一次提问起生效/);
    assert.match(rows[1].text, /你把 Codex 改为 GPT-6 Astra · 思考 中（原来是 GPT-6 Astra · 中），权限改为 Full Access，下一次提问起生效/);

    // The first reply ran under the creation config — follow-default resolved at display time.
    // (A multi-recipient answer lives inside the question's batch card, not a standalone row.)
    const hostItem = view.timeline.find((t): t is Extract<TimelineItem, { type: 'host' }> => t.type === 'host' && Boolean(t.batch))!;
    const p1Recip = hostItem.batch!.recipients.find(r => r.participantId === 'p1')!;
    assert.equal(p1Recip.reply?.config?.label, 'Fable 5.1 · 高');

    // The next send aligns first, then answers under the new config; p2's change stays pending.
    act(svc, room, 'say', { to: ['p1'], text: '再答一次', mode: 'none' });
    await drive(svc, room, () => idle(room));
    const applied = eventsOf(room, 'participant_config_applied').at(-1)!;
    assert.equal(applied.participant_id, 'p1');
    assert.deepEqual({ model: applied.model, thinking: applied.thinking, mode: applied.mode }, { model: 'fable-5.1', thinking: 'low', mode: 'plan' });
    const view2 = await rpcView(svc, room);
    const p1b = view2.participants.find(p => p.id === 'p1')!;
    assert.equal(p1b.config.aligned, true);
    assert.equal(p1b.config.pendingNote, null);
    assert.deepEqual(p1b.config.applied, { model: 'fable-5.1', thinking: 'low', mode: 'plan' });
    assert.equal(view2.participants.find(p => p.id === 'p2')!.config.pendingNote, '下一次提问起生效');
    assert.equal(repliesOf(view2, 'p1').at(-1)!.reply.config?.label, 'Fable 5.1 · 低');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T314 config.change says why a change is refused', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    // A queued-but-unsent question counts as answering — the guard fires before any send.
    act(svc, room, 'say', { to: ['p1'], text: '先占着', mode: 'none' });
    const busy = await rpcView(svc, room);
    assert.equal(busy.participants.find(p => p.id === 'p1')!.config.change.reason, '它正在回答，答完再改');
    await drive(svc, room, () => idle(room));

    act(svc, room, 'remove_participant', { participantId: 'p2' });
    await until(() => room.state.sessionArchives.length === 1, 5000, 'sessions_archived');
    const removed = await rpcView(svc, room);
    assert.match(removed.participants.find(p => p.id === 'p2')!.config.change.reason ?? '', /已移出/);

    act(svc, room, 'finish', { note: '收工' });
    await drive(svc, room, () => Boolean(room.state.closed));
    await svc.closingOf(room);
    const closed = await rpcView(svc, room);
    assert.equal(closed.participants.find(p => p.id === 'p1')!.config.change.reason, '房间已结束');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T314 an unavailable model list passes unchecked and degrades to raw ids', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.modelLists.claude = { provider: 'claude', models: null, error: '清单服务不可用' };
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    await svc.actConfig(room, { participant_id: 'p1', model: 'fable-9', thinking: 'low', mode: 'plan', expect: { model: null, thinking: null, mode: 'plan' } }, rid());
    assert.equal(eventsOf(room, 'participant_config_changed')[0].unchecked, true);
    const view = await rpcView(svc, room);
    const p1 = view.participants.find(p => p.id === 'p1')!;
    assert.equal(p1.config.unchecked, true);
    assert.equal(p1.config.defaults, null, '清单取不到就没有「实际默认」可显示');
    assert.equal(p1.config.modelLabel, 'fable-9', '清单取不到就显示原始 id');
    assert.equal(p1.config.thinkingLabel, '低');
    // The view itself still builds, and p2's healthy codex list still resolves.
    assert.equal(view.participants.find(p => p.id === 'p2')!.config.defaults?.model, 'gpt-6-astra');
    // The change row falls back to raw ids too — it still lands.
    assert.match(configRows(view)[0].text, /改为 fable-9 · 思考 低/);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T314 a failed alignment is a blocking banner with retry and revert', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const p1Agent = participant(room.state, 'p1')!.agentId!;
    await svc.actConfig(room, { participant_id: 'p1', model: 'fable-5.1', thinking: 'low', mode: 'plan', expect: { model: null, thinking: null, mode: 'plan' } }, rid());
    daemon.applyConfigErrors.set(p1Agent, '配置服务不可用');
    act(svc, room, 'say', { to: ['p1'], text: '再答', mode: 'none' });
    await drive(svc, room, () => room.state.stops.some(s => s.reason === 'config_apply_failed'));
    const view = await rpcView(svc, room);
    const banner = view.banners.find(b => b.title.includes('配置没有改成功'))!;
    assert.equal(banner.tone, 'block');
    assert.equal(banner.participantId, 'p1');
    assert.deepEqual(banner.actions.map(a => a.id), ['config_apply_retry', 'config_apply_revert']);
    assert.match(banner.text, /配置服务不可用/);
    assert.match(view.status.label, /等你处理/);
    // The question is still queued — the failed alignment kept it from leaving.
    assert.equal(view.composer.waitingBatch !== null || Object.values(room.state.dispatches).some(d => d.phase === 'queued'), true);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T314 sessionList merges participants, recorder and executors; lastConfig feeds the composer', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'summary_update', {});
    await svc.actTaskStart(room, { text: '派个活', executor: { provider: 'codex', model: null, mode: 'auto', thinking: 'high' }, writer: null, verifier: 'p1' }, rid());
    await closedRelay(svc, room);
    await drive(svc, room, () => idle(room) && Boolean(room.state.recorder?.agentIds.length));

    const view = await rpcView(svc, room);
    assert.equal(view.sessionList.length, 4, 'p1 + p2 + 记录员 + 执行方');
    const row = (pid: string) => view.sessionList.find(r => r.participantId === pid)!;
    assert.equal(row('p1').role, '参与者');
    assert.equal(row('p1').provider, 'claude');
    assert.equal(row('p1').current, true);
    assert.equal(row('p1').archived, false);
    assert.equal(row('p1').removed, false);
    assert.equal(row('p1').statusLabel, '空闲');
    assert.equal(row('recorder').role, '记录员');
    const ex = row(view.executors[0].id);
    assert.equal(ex.role, '执行方');
    assert.equal(ex.relay, 1);
    assert.equal(ex.provider, 'codex');
    // Executor sessions are configured at dispatch time, not through the room's config action.
    assert.equal(view.executors[0].config.change.reason, '执行方会话的配置不能在这里改');
    // The composer's option for the same provider+mode starts from what it ran last.
    const opt = view.taskStart.executorOptions.find(o => o.provider === 'codex' && o.mode === 'auto')!;
    assert.deepEqual(opt.lastConfig, { model: null, thinking: 'high', mode: 'auto' });

    // Host removal archives that session and the list marks it 移出; the close archives the rest.
    // 0.10 (R404): the recorder's own session is archived after its summary too (recorder_done) — wait by reason.
    act(svc, room, 'remove_participant', { participantId: 'p2' });
    await until(() => room.state.sessionArchives.some(a => a.reason === 'participant_removed'), 5000, 'sessions_archived');
    act(svc, room, 'finish', { note: '收工' });
    await drive(svc, room, () => Boolean(room.state.closed));
    await until(() => room.state.sessionArchives.some(a => a.reason === 'room_closed'), 5000, 'sessions_archived room_closed');
    const closed = await rpcView(svc, room);
    const closedRow = (pid: string) => closed.sessionList.find(r => r.participantId === pid)!;
    assert.equal(closedRow('p2').removed, true);
    assert.equal(closedRow('p2').archived, true);
    assert.equal(closedRow('p2').statusLabel, '移出');
    for (const pid of ['p1', 'recorder', view.executors[0].id]) {
      assert.equal(closedRow(pid).archived, true, `${pid} 已归档`);
      assert.equal(closedRow(pid).statusLabel, '已归档');
    }
  } finally { await svc.stop(); env.cleanup(); }
});
