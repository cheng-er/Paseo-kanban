// T107 seed: a complete new-room draft at version 1 in the real plugin data home, so two
// real windows both hydrate it, one saves first, the other's save conflicts.
// Run:  node tests\ui\seed_t107.ts   (the drafts dir is read live — no reload needed)
import fs from 'node:fs';
import path from 'node:path';
import { putDraft, draftVersion } from '../../server/drafts.ts';

const project = 'D:\\work\\_room-test\\t107-project';
fs.mkdirSync(project, { recursive: true });
// A leftover draft may already sit at some version — write over whatever is current.
const r = putDraft('new-room', {
  projectDir: project,
  shortName: 'room-test-t107',
  picked: ['claude:plan', 'codex:auto'],
  text: 'room-test-t107 的种子题目，只需回复一个词。',
}, draftVersion('new-room'), () => {});
if (!r.ok) throw new Error(`seed put failed: ${JSON.stringify(r)}`);
console.log(`seeded new-room draft at version ${draftVersion('new-room')} for ${project}`);
