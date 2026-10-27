// T87 seed: a quiet room record written straight to the plugin data home so two real windows
// can edit the same room draft. Every dispatch is answered, so the worker has nothing to do.
// Run after `install-room-plugin.ps1`:  node tests\ui\seed_t87.ts
import fs from 'node:fs';
import path from 'node:path';
import { RoomFixture } from '../helpers/room-fixture.ts';
import { foldEvents } from '../../shared/core/state.ts';
import { roomsDir, writeAtomic } from '../../server/store.ts';
import { dataHome } from '../../server/config.ts';

const recordDir = 'D:\\work\\_room-test\\t87-record\\输出';

const f = new RoomFixture({ participants: [{ provider: 'claude', mode: 'plan' }, { provider: 'codex', mode: 'auto' }], shortName: 'room-test-t87' });
(f.events[0] as { record_dir?: string }).record_dir = recordDir; // point the room_created event at the real record dir
const { batchId } = f.ask(['p1', 'p2'], 'room-test 的占位问题');
f.freeze(batchId);
f.answer(batchId, { p1: '甲的占位回答', p2: '乙的占位回答' });

const jsonl = path.join(recordDir, 'room.jsonl');
fs.mkdirSync(recordDir, { recursive: true });
fs.writeFileSync(jsonl, f.events.map(e => JSON.stringify(e)).join('\n') + '\n');
const state = foldEvents(f.events);
const snapshot = { last_seq: state.lastSeq, room_id: f.roomId, record_dir: recordDir, short_name: state.shortName, template: state.template, updated_at: state.lastTs, state };
writeAtomic(path.join(roomsDir(), `${f.roomId}.json`), JSON.stringify(snapshot));
console.log(`seeded room-test-t87 ${f.roomId} seq=${state.lastSeq} at ${recordDir}`);
console.log(`data home: ${dataHome()}`);
