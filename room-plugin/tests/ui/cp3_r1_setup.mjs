#!/usr/bin/env node
// Build one local room-test record for the r1 shell checks. It creates two empty Paseo
// sessions (no prompt) so T46 can leave the plugin and return through a real native page.
import fs from 'node:fs';
import path from 'node:path';
import { RoomFixture } from '../helpers/room-fixture.ts';
import { Room, roomsDir } from '../../server/store.ts';
import { draftPath, writeDraft } from '../../server/drafts.ts';
import { connect } from '../../tools/lib.mjs';
import { createPaseoApi } from '../../node_modules/@getpaseo/client/dist/index.js';

const TEST_ROOT = 'D:\\work\\_room-test';
const base = path.join(TEST_ROOT, 'r1-ui');
const projectDir = path.join(base, 'project');
const recordDir = path.join(base, 'record');
const shortName = 'room-test-r1-ui';
const sentinel = 'DRAFT-R1-ROOM';

for (const target of [base, path.join(roomsDir(), '11111111-2222-4333-8444-555555555555.json'), draftPath('11111111-2222-4333-8444-555555555555')]) {
  if (fs.existsSync(target)) throw new Error(`测试材料已存在，请先运行 cleanup-room-tests.mjs：${target}`);
}
fs.mkdirSync(projectDir, { recursive: true });

const raw = await connect('room-test-r1-ui-setup');
let claude;
let codex;
try {
  const api = createPaseoApi(raw);
  claude = await api.agents.create({
    config: { provider: 'claude/claude-sonnet-5', modeId: 'plan' }, cwd: projectDir,
    title: 'room-test-r1-ui-claude', env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' },
  });
  codex = await api.agents.create({
    config: { provider: 'codex/gpt-5.6-luna', modeId: 'auto' }, cwd: projectDir,
    title: 'room-test-r1-ui-codex',
  });
} finally {
  await raw.close();
}

const fx = new RoomFixture({
  participants: [{ provider: 'claude', mode: 'plan', label: 'Claude' }, { provider: 'codex', mode: 'auto', label: 'Codex' }],
  shortName, projectDir,
});
const created = fx.events[0];
if (created.event !== 'room_created') throw new Error('fixture room_created missing');
created.record_dir = recordDir;
created.plugin_version = '0.4.0';
fx.push({
  event: 'participant_created', participant_id: 'p1', agent_id: 'room-test-r1-ui-old-claude', provider: 'claude', model: null, mode: 'plan',
  title: 'room-test-r1-ui-claude-old', role: 'participant', user_config: { skip_user_instructions: true, env: ['CLAUDE_CODE_DISABLE_CLAUDE_MDS'] },
});
fx.push({ event: 'participant_closed', participant_id: 'p1', agent_id: 'room-test-r1-ui-old-claude', observed: 'agents.list' });
fx.push({
  event: 'participant_created', participant_id: 'p1', agent_id: claude.id, provider: 'claude', model: null, mode: 'plan',
  title: 'room-test-r1-ui-claude', role: 'participant', reason: 'keep_user_config', user_config: { skip_user_instructions: true, env: ['CLAUDE_CODE_DISABLE_CLAUDE_MDS'] },
});
fx.push({
  event: 'participant_created', participant_id: 'p2', agent_id: codex.id, provider: 'codex', model: null, mode: 'auto',
  title: 'room-test-r1-ui-codex', role: 'participant',
});
const batch = fx.ask(['p1', 'p2'], '测试问题');
fx.freeze(batch.batchId);
const replies = fx.answer(batch.batchId, { p1: '甲', p2: '乙' });
fx.summary(replies.p2, '当前摘要');
fx.push({ event: 'focus_changed', text: '当前焦点' });
const failure = fx.push({
  event: 'summary_failed', reason: 'missing_block', from_seq: batch.hostSeq, to_seq: replies.p2,
  input_sha256: 'room-test-r1-ui', batch_id: null, purpose: 'manual', detail: 'room-test',
});
fx.push({
  event: 'stop', reason: 'summary_failed', message: '测试摘要失败',
  detail: { blocking: true, failure_seq: failure.seq, batch_id: null, purpose: 'manual' },
});

fs.mkdirSync(recordDir, { recursive: true });
fs.writeFileSync(path.join(recordDir, 'room.jsonl'), fx.events.map(event => JSON.stringify(event)).join('\n') + '\n');
const room = new Room(recordDir, fx.events, () => {});
room.persistDerived();
writeDraft(room.id, { composer: { text: sentinel } });
writeDraft('new-room', {});
writeDraft('screen', { kind: 'list' });

console.log(JSON.stringify({ roomId: room.id, shortName, sentinel, sessions: 2 }));
