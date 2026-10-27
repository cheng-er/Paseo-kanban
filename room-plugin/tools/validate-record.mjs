#!/usr/bin/env node
// Checks a room.jsonl: required fields per event, continuous seq, legal event order (R20).
//   node tools/validate-record.mjs <room.jsonl> [more.jsonl ...]
// Exit code 0 when every file passes.
import fs from 'node:fs';
import { decodeLines } from '../shared/core/record.ts';
import { validateEvents } from '../shared/core/validate.ts';

const files = process.argv.slice(2);
if (!files.length) { console.error('用法：validate-record.mjs <room.jsonl> ...'); process.exit(2); }
let failed = 0;
for (const file of files) {
  const { events, errors } = decodeLines(fs.readFileSync(file, 'utf8'));
  const issues = [...errors.map(message => ({ line: 0, seq: null, message })), ...validateEvents(events)];
  if (issues.length) {
    failed++;
    console.log(`FAIL ${file}（${events.length} 行，${issues.length} 个问题）`);
    for (const i of issues.slice(0, 50)) console.log(`  第 ${i.line} 行${i.seq !== null ? `（seq ${i.seq}）` : ''}：${i.message}`);
  } else {
    console.log(`OK   ${file}（${events.length} 行）`);
  }
}
process.exitCode = failed ? 1 : 0;
