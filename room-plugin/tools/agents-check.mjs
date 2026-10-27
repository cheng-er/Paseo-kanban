// Test helper: report daemon-side agent state for the given agent ids.
// Prints one JSON line per agent: id, title, archivedAt, model, thinkingOptionId, modeId.
//   node tools\agents-check.mjs ["id1","id2"]
import { connect } from './lib.mjs';
import { createPaseoApi } from '../node_modules/@getpaseo/client/dist/index.js';

const ids = JSON.parse(process.argv[2] ?? '[]');
const raw = await connect('room-test-agents');
const api = createPaseoApi(raw);
try {
  const page = await api.agents.list({ filter: { includeArchived: true }, page: { limit: 200 } });
  for (const { agent } of page.entries) {
    if (!agent || !ids.includes(agent.id)) continue;
    const rt = agent.runtimeInfo ?? {};
    console.log(JSON.stringify({
      id: agent.id,
      title: agent.title ?? null,
      archivedAt: agent.archivedAt ?? null,
      provider: agent.provider ?? rt.provider ?? null,
      model: rt.model ?? agent.model ?? null,
      thinkingOptionId: rt.thinkingOptionId ?? agent.thinkingOptionId ?? null,
      modeId: rt.modeId ?? agent.modeId ?? null,
    }));
  }
} finally {
  raw.close?.();
}
