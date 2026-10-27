// T7 / R5: how many user messages carry one messageId in a session's timeline.
// Refuses closed sessions: reading their timeline would reopen them (F4).
//
//   node tests/live/count-user-messages.mjs <agentId> <messageId>
import { connect } from '../../tools/lib.mjs';
import { createPaseoApi } from '../../node_modules/@getpaseo/client/dist/index.js';

const [agentId, messageId] = process.argv.slice(2);
const raw = await connect('room-test-count-messages');
try {
  const api = createPaseoApi(raw);
  const page = await api.agents.list({ page: { limit: 200 } });
  const agent = page.entries.map(e => e.agent).find(a => a.id === agentId);
  if (!agent) throw new Error('会话不存在');
  if (agent.status === 'closed') throw new Error('会话已关闭，读时间线会重开它，不读');
  const timeline = api.agents.ref(agentId).timeline;
  let result = await timeline.refetch({ direction: 'tail', limit: 200, projection: 'projected' });
  let entries = [...(result.entries ?? [])];
  while (result.hasOlder && result.startCursor) {
    result = await timeline.refetch({ direction: 'before', cursor: result.startCursor, limit: 200, projection: 'projected' });
    entries = [...(result.entries ?? []), ...entries];
  }
  const users = entries.map(e => e.item).filter(i => i?.type === 'user_message');
  const matching = users.filter(i => i.messageId === messageId || i.clientMessageId === messageId);
  console.log(`${agent.title} · 状态 ${agent.status} · 用户消息共 ${users.length} 条 · messageId ${messageId} 的 ${matching.length} 条`);
} finally {
  await raw.close();
}
