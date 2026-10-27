// T14 / R11: every package sent to the executor must not carry the designer's reply
// text outside the <<<任务单>>> block. The sheet itself goes by path, so no line of the
// designer's reply (inside or outside the block) should appear in an executor package.
// Prints counts only, never the text.
//
//   node tests/live/check-boundary.mjs <room.jsonl>
import fs from 'node:fs';

const file = process.argv[2];
const events = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
const created = events.find(e => e.event === 'room_created');
const roleOf = Object.fromEntries((created.participants ?? []).map(p => [p.participant_id, p.role]));
const designer = Object.keys(roleOf).filter(id => roleOf[id] === 'designer');
const executor = Object.keys(roleOf).filter(id => roleOf[id] === 'executor');

const replyLines = new Set();
for (const e of events) {
  if (e.event !== 'turn_completed' || !designer.includes(e.participant_id)) continue;
  for (const line of String(e.text ?? '').split('\n').map(l => l.trim())) {
    // Short lines (headings, list markers) collide with the executor prompt by chance.
    if (line.length >= 16 && !/^<<</.test(line)) replyLines.add(line);
  }
}

let packages = 0;
const leaks = [];
for (const e of events) {
  if (e.event !== 'dispatch_queued' || !executor.includes(e.participant_id)) continue;
  packages++;
  const text = String(e.text ?? '');
  for (const line of replyLines) if (text.includes(line)) leaks.push({ seq: e.seq, chars: line.length });
}
console.log(`执行方消息包 ${packages} 个；设计方回复里可比对的行 ${replyLines.size} 行；出现在执行方消息包里的 ${leaks.length} 行`);
if (leaks.length) { console.log(JSON.stringify(leaks)); process.exitCode = 1; }
else console.log('OK 执行方消息包不含设计方回复文字');
