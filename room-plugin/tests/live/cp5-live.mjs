#!/usr/bin/env node
// 0.4 T73/T74: one minimal Claude Plan + Codex room, two close/reopen cycles, then a daemon restart.
// Output is body-free: only counts, booleans and event relationships. Cleanup is a separate listed step.
import fs from 'node:fs';
import path from 'node:path';
import {
  check, connect, createPaseoApi, events, hostStandIn, mustAct, paseoAsync, reconnect, requestId, roomIdle, roomSessions, rpc, runningOthers, sleep, summary, TEST_ROOT, waitFor,
} from './live-lib.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(4, 12);
const name = `room-test-reopen-${stamp.slice(4)}`;
const dir = path.join(TEST_ROOT, `reopen-${stamp}`);
fs.mkdirSync(dir, { recursive: true });
let raw = await connect('room-test-live-reopen');
let api = createPaseoApi(raw);
let roomId = null;
let sessionIds = [];
let stopHost = hostStandIn(api, () => sessionIds);

const reopen = async note => {
  const r = await rpc(raw, 'room.reopen', { requestId: requestId(), roomId, note });
  if (!r.ok) throw new Error(`reopen：${r.error}`);
  return r;
};
const repliesFor = (ev, hostText) => {
  const host = [...ev].reverse().find(e => e.event === 'host_message' && e.kind === 'task' && e.text === hostText);
  const batch = host && ev.find(e => e.event === 'batch_opened' && e.host_message_seq === host.seq);
  const queued = batch ? ev.filter(e => e.event === 'dispatch_queued' && e.kind === 'say' && e.batch_id === batch.batch_id) : [];
  return queued.map(q => ev.find(e => e.event === 'turn_completed' && e.messageId === q.messageId)).filter(Boolean);
};

try {
  const created = await rpc(raw, 'room.create', { requestId: requestId(), spec: {
    template: 'room', shortName: name, projectDir: dir,
    participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
  } });
  if (!check('T73 建最小房间', created.ok, created.error ?? '')) throw new Error('建房失败');
  roomId = created.roomId;
  const firstQuestion = '代号是蓝鲸。';
  await mustAct(raw, roomId, 'start', { text: firstQuestion, to: ['p1', 'p2'] });
  let view = await waitFor(raw, roomId, '第一轮回答', x => roomIdle(x) && x.timeline.some(i => i.type === 'host' && i.batch?.recipients.every(r => r.reply)), 600_000);
  sessionIds = roomSessions(view);
  const original = Object.fromEntries(view.participants.map(p => [p.id, p.agentId]));
  await mustAct(raw, roomId, 'finish', { note: '第一次结束' });
  view = await waitFor(raw, roomId, '第一次结束', x => Boolean(x.closed), 600_000);
  let ev = events(view.recordDir);
  const export1 = ev.filter(e => e.event === 'conclusion_exported').at(-1);
  check('T73 第一次结束并导出', Boolean(export1 && export1.replaced === false && fs.existsSync(export1.path)), `导出 ${Boolean(export1)}`);

  const providerEventsBefore = ev.filter(e => ['participant_created', 'participant_rebuilt', 'dispatch_queued'].includes(e.event)).length;
  const reopened1 = await reopen('核对代号');
  await sleep(3000);
  view = await waitFor(raw, roomId, '第一次续接', x => !x.closed, 60_000);
  sessionIds = roomSessions(view);
  ev = events(view.recordDir);
  const providerEventsAfter = ev.filter(e => ['participant_created', 'participant_rebuilt', 'dispatch_queued'].includes(e.event) && e.seq > reopened1.seq).length;
  check('T73 续接本身不唤醒会话', providerEventsAfter === 0 && providerEventsBefore > 0, `新增 ${providerEventsAfter}`);

  const secondQuestion = '代号是什么？只回答一个词。';
  await mustAct(raw, roomId, 'say', { to: ['p1', 'p2'], text: secondQuestion, mode: 'none' });
  view = await waitFor(raw, roomId, '续接后回答', x => roomIdle(x), 600_000);
  sessionIds = roomSessions(view);
  ev = events(view.recordDir);
  const secondReplies = repliesFor(ev, secondQuestion);
  check('T73 两家都答出上一轮事实', secondReplies.length === 2 && secondReplies.every(r => /蓝鲸/.test(r.text)), `回复 ${secondReplies.length}，命中 ${secondReplies.filter(r => /蓝鲸/.test(r.text)).length}`);

  await mustAct(raw, roomId, 'finish', { note: '第二次结束' });
  view = await waitFor(raw, roomId, '第二次结束', x => Boolean(x.closed), 600_000);
  ev = events(view.recordDir);
  const artifact2 = ev.filter(e => e.event === 'artifact_written' && e.kind === 'conclusion').at(-1);
  const export2 = ev.filter(e => e.event === 'conclusion_exported').at(-1);
  const recordConclusion = fs.readFileSync(path.join(view.recordDir, '结论.md'), 'utf8');
  const projectConclusion = export2 && fs.readFileSync(export2.path, 'utf8');
  check('T73 再次结束原地覆盖两份结论', artifact2?.version === 2 && export2?.replaced === true && export2.path === export1?.path
    && /本房间结束过 2 次/.test(recordConclusion) && /本房间结束过 2 次/.test(projectConclusion ?? ''), `版本 ${artifact2?.version ?? 0}，覆盖 ${String(export2?.replaced)}`);

  await stopHost();
  await raw.close();
  const others = runningOthers();
  check('T74 restart 前没有非 room-test running 会话', others.length === 0, `${others.length} 个`);
  if (others.length) throw new Error('存在非测试 running 会话，按硬规则不重启');
  const restarted = await paseoAsync(['restart']);
  check('T74 paseo restart 成功', restarted.code === 0, `exit ${restarted.code}`);
  raw = await reconnect('room-test-live-reopen-after-restart');
  api = createPaseoApi(raw);
  stopHost = hostStandIn(api, () => sessionIds);

  const reopened2 = await reopen('重启后续接');
  await sleep(3000);
  view = await waitFor(raw, roomId, '重启后续接', x => !x.closed, 60_000);
  sessionIds = roomSessions(view);
  ev = events(view.recordDir);
  const wakeEvents = ev.filter(e => e.seq > reopened2.seq && ['participant_created', 'participant_rebuilt', 'dispatch_queued'].includes(e.event));
  check('T74 重启后续接本身不唤醒会话', wakeEvents.length === 0, `新增 ${wakeEvents.length}`);

  const thirdQuestion = '上轮代号是什么？只回答一个词。';
  await mustAct(raw, roomId, 'say', { to: ['p1', 'p2'], text: thirdQuestion, mode: 'none' });
  view = await waitFor(raw, roomId, '重启后回答', x => roomIdle(x), 600_000);
  sessionIds = roomSessions(view);
  ev = events(view.recordDir);
  const claudeCreated = ev.filter(e => e.event === 'participant_created' && e.participant_id === 'p1' && e.seq > reopened2.seq).at(-1);
  const codexAccepted = ev.filter(e => e.event === 'dispatch_accepted' && e.participant_id === 'p2' && e.seq > reopened2.seq).at(-1);
  const thirdReplies = repliesFor(ev, thirdQuestion);
  check('T74 Claude 新会话保持关闭用户级说明', Boolean(claudeCreated && claudeCreated.agent_id !== original.p1 && claudeCreated.reason === 'keep_user_config' && claudeCreated.user_config?.skip_user_instructions === true));
  check('T74 Codex 原样续接', codexAccepted?.agent_id === original.p2);
  check('T74 重启后两家仍答出事实', thirdReplies.length === 2 && thirdReplies.every(r => /蓝鲸/.test(r.text)), `回复 ${thirdReplies.length}，命中 ${thirdReplies.filter(r => /蓝鲸/.test(r.text)).length}`);
  console.log(`ROOM ${name} ${roomId}`);
} catch (error) {
  check('T73/T74 流程', false, error instanceof Error ? error.message : String(error));
} finally {
  await stopHost();
  await raw.close();
}

process.exitCode = summary() ? 1 : 0;
