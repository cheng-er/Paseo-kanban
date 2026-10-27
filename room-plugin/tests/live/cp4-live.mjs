#!/usr/bin/env node
// 0.3 checkpoint two T57: use a deliberately low room threshold to exercise one Claude Plan rotation.
// Output is body-free: booleans, ids/counts and event ordering only. Cleanup is a separate listed step.
import fs from 'node:fs';
import path from 'node:path';
import {
  check, connect, createPaseoApi, events, hostStandIn, mustAct, requestId, roomIdle, roomSessions, rpc, summary, TEST_ROOT, waitFor,
} from './live-lib.mjs';

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(4, 12);
const name = `room-test-context-${stamp.slice(4)}`;
const dir = path.join(TEST_ROOT, `context-${stamp}`);
fs.mkdirSync(dir, { recursive: true });
const raw = await connect('room-test-live-context-swap');
const api = createPaseoApi(raw);
let roomId = null;
let sessionIds = [];
const stopHost = hostStandIn(api, () => sessionIds);

try {
  const created = await rpc(raw, 'room.create', { requestId: requestId(), spec: {
    template: 'room', shortName: name, projectDir: dir,
    participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
    guards: { context_swap_tokens: 50 },
  } });
  if (!check('T57 建最小房间', created.ok, created.error ?? '')) throw new Error('建房失败');
  roomId = created.roomId;
  await mustAct(raw, roomId, 'start', { text: '记住颜色是蓝，只回答好。', to: ['p1'] });
  let view = await waitFor(raw, roomId, '记录员会话创建', x => Boolean(x.recorder?.agentId), 600_000);
  sessionIds = roomSessions(view);
  view = await waitFor(raw, roomId, '第一次上下文换新', x => x.participants.find(p => p.id === 'p1')?.context?.rotations >= 1 && roomIdle(x), 600_000);
  sessionIds = roomSessions(view);
  let ev = events(view.recordDir);
  const rotation = ev.find(e => e.event === 'participant_rotated' && e.participant_id === 'p1');
  const summaryEvent = ev.find(e => e.event === 'summary_revision' && e.revision === rotation?.summary_version);
  const rebuild = ev.find(e => e.event === 'dispatch_queued' && e.kind === 'rebuild' && e.participant_id === 'p1' && e.agent_id === rotation?.new_agent_id);
  check('T57 摘要后换新并发重建包', Boolean(summaryEvent && rotation && rebuild) && summaryEvent.seq < rebuild.seq && rebuild.seq < rotation.seq && rebuild.text.length <= 32_000,
    `摘要 v${rotation?.summary_version ?? 0}，重建 ${rebuild?.text?.length ?? 0} 字`);

  const listed = await api.agents.list({ filter: { includeArchived: true }, page: { limit: 200 } });
  const old = listed.entries.find(x => x.agent.id === rotation?.old_agent_id)?.agent;
  check('T57 旧 Claude 会话已归档', Boolean(old?.archivedAt));

  await mustAct(raw, roomId, 'say', { to: ['p1'], text: '颜色是什么？只回答一个词。', mode: 'none' });
  view = await waitFor(raw, roomId, '换新后的回答', x => roomIdle(x), 600_000);
  sessionIds = roomSessions(view);
  ev = events(view.recordDir);
  const question = ev.filter(e => e.event === 'dispatch_queued' && e.kind === 'say' && e.participant_id === 'p1').at(-1);
  const answer = ev.find(e => e.event === 'turn_completed' && e.messageId === question?.messageId);
  const accepted = ev.find(e => e.event === 'dispatch_accepted' && e.messageId === question?.messageId);
  check('T57 换新后的派活进入新会话', accepted?.agent_id === rotation?.new_agent_id);
  check('T57 新会话答出摘要内事实', Boolean(answer && /蓝/.test(answer.text)), `回复存在 ${Boolean(answer)}，命中 ${Boolean(answer && /蓝/.test(answer.text))}`);
  console.log(`ROOM ${name} ${roomId}`);
} catch (error) {
  check('T57 流程', false, error instanceof Error ? error.message : String(error));
} finally {
  await stopHost();
  await raw.close();
}

process.exitCode = summary() ? 1 : 0;
