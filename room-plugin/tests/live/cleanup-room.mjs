// Ends a test room left behind by an interrupted live run: abandons it (an open relay ends with it) and
// deletes every session it used. Only rooms named room-test-….
//
//   node tests/live/cleanup-room.mjs <room id>
import { check, cleanupRoom, connect, summary, view } from './live-lib.mjs';

const roomId = process.argv[2];
const raw = await connect('room-test-live-cleanup');
try {
  const v = await view(raw, roomId);
  if (!v.shortName.startsWith('room-test')) throw new Error(`不是测试房间：${v.shortName}`);
  await cleanupRoom(raw, roomId);
} catch (error) {
  check('清理', false, error.message);
} finally {
  await raw.close();
}
process.exit(summary() ? 1 : 0);
