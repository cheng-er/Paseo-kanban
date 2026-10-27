// Test helper: clear one host draft (default new-room) so UI runs start from a clean form.
//   node tools\draft-clear.mjs [draft-name]
import { connect, rpc } from './lib.mjs';

const name = process.argv[2] ?? 'new-room';
const raw = await connect('room-test-draftclear');
try {
  const cur = await rpc(raw, 'room.draft.get', { name });
  const r = await rpc(raw, 'room.draft.clear', { name, baseVersion: cur.version });
  console.log(JSON.stringify(r));
  if (!r.ok) process.exitCode = 1;
} finally {
  raw.close?.();
}
