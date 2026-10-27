// Test helper: call any room.* RPC and print the result as JSON.
//   node tools\room-rpc.mjs room.list
//   node tools\room-rpc.mjs room.get @payload.json   (payload read from file)
//   node tools\room-rpc.mjs room.get {"roomId":"..."}
import fs from 'node:fs';
import { connect, rpc } from './lib.mjs';

const [method, payloadRaw] = process.argv.slice(2);
const payload = !payloadRaw ? {} : payloadRaw.startsWith('@') ? JSON.parse(fs.readFileSync(payloadRaw.slice(1), 'utf8')) : JSON.parse(payloadRaw);
const raw = await connect('room-test-rpc');
try {
  const r = await rpc(raw, method, payload);
  console.log(JSON.stringify(r));
} finally {
  raw.close?.();
}
