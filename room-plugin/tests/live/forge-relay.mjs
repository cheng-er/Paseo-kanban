// R32 (checkpoint two): damaged copies of a relay record must fail validation with line numbers —
// a second relay started while the first is open, and a relay line whose relay_id was never started.
//
//   node tests/live/forge-relay.mjs <room.jsonl with a relay>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const source = process.argv[2];
const lines = fs.readFileSync(source, 'utf8').split('\n').filter(Boolean);
const events = lines.map(l => JSON.parse(l));
const started = events.findIndex(e => e.event === 'relay_started');
const confirmed = events.findIndex((e, i) => i > started && e.event === 'relay_node' && e.relay_id === events[started].relay_id);
if (started < 0 || confirmed < 0) throw new Error('记录里没有接力');

function check(label, forged, expect) {
  const file = path.join(os.tmpdir(), `room-test-forged-${process.pid}-${label.length}.jsonl`);
  fs.writeFileSync(file, `${forged.map(e => JSON.stringify(e)).join('\n')}\n`);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'validate-record.mjs'), file], { encoding: 'utf8' });
  fs.rmSync(file, { force: true });
  const out = `${r.stdout}${r.stderr}`.trim().split('\n').filter(l => /行|line/i.test(l) || /FAIL|OK/.test(l)).map(l => l.replace(file, '<副本>'));
  const pass = r.status !== 0 && out.some(l => expect.test(l));
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}：exit ${r.status}`);
  for (const l of out.slice(0, 4)) console.log(`      ${l}`);
  return pass;
}

// 1. A second relay_started right after the first relay's sheet was confirmed (the first is still open).
const second = { ...events[started], relay_id: 'r99', n: 99, executor: { ...events[started].executor, participant_id: 'x99' } };
const forged1 = [...events.slice(0, confirmed + 1), second, ...events.slice(confirmed + 1)].map((e, i) => ({ ...e, seq: i + 1 }));
const ok1 = check('伪造两个并行接力', forged1, new RegExp(`第 ${confirmed + 2} 行.*同一时间最多一个未关闭的接力|同一时间最多一个未关闭的接力.*${confirmed + 2}`));

// 2. A relay line whose relay_id has no relay_started.
const orphan = { ...events[confirmed], relay_id: 'r77' };
const forged2 = [...events.slice(0, confirmed + 1), orphan, ...events.slice(confirmed + 1)].map((e, i) => ({ ...e, seq: i + 1 }));
const ok2 = check('接力事件的 relay_id 没有 relay_started', forged2, /relay_id r77 之前没有 relay_started/);
process.exit(ok1 && ok2 ? 0 : 1);
