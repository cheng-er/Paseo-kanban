// 0.2 checkpoint one: copies the evidence into verify/0.2/cp1/ (committed with DELIVERY.md §11).
//   live/         runner and smoke output from tests/live/out (counts and states; any "text" value replaced by its length)
//   screenshots/  cp1-*.png and t31-*.png from tests/ui/out/screenshots (test rooms, one-sentence prompts)
//   records/      room.jsonl of the checkpoint-one test rooms under D:\work\_room-test, every body replaced by its length
// The runner outputs that print reply excerpts (n1-*.txt) are not copied.
//
//   node tests/live/collect-cp1.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TARGET = path.join(ROOT, 'verify', '0.2', 'cp1');
const TEST_ROOT = 'D:\\work\\_room-test';
const placeholder = s => `<正文 ${s.length} 字，已省略>`;

function scrubRecord(text) {
  return text.split('\n').filter(Boolean).map(line => {
    const e = JSON.parse(line);
    for (const key of ['text', 'note', 'message', 'detail', 'doubt', 'error']) if (typeof e[key] === 'string' && e[key]) e[key] = placeholder(e[key]);
    if (e.parse?.fields) e.parse.fields = '<解析字段已省略>';
    return JSON.stringify(e);
  }).join('\n') + '\n';
}

fs.rmSync(TARGET, { recursive: true, force: true });
const counts = { live: 0, screenshots: 0, records: 0 };
fs.mkdirSync(path.join(TARGET, 'live'), { recursive: true });
for (const name of fs.readdirSync(path.join(ROOT, 'tests', 'live', 'out'))) {
  if (!/^(l[123]-\d|smoke-live-\d)\.txt$/.test(name)) continue;
  const body = fs.readFileSync(path.join(ROOT, 'tests', 'live', 'out', name), 'utf8').replace(/"text":"((?:[^"\\]|\\.)*)"/g, (_, b) => `"text":"${placeholder(b)}"`);
  fs.writeFileSync(path.join(TARGET, 'live', name), body);
  counts.live++;
}
fs.mkdirSync(path.join(TARGET, 'screenshots'), { recursive: true });
for (const name of fs.readdirSync(path.join(ROOT, 'tests', 'ui', 'out', 'screenshots'))) {
  // The two summary shots show a whole recorder reply; they stay local (tests/ui/out/screenshots).
  if (!/^(cp1|t31)-.*\.png$/.test(name) || /-old\.png$|summary-sheet|drawer-summary-n1/.test(name)) continue;
  fs.copyFileSync(path.join(ROOT, 'tests', 'ui', 'out', 'screenshots', name), path.join(TARGET, 'screenshots', name));
  counts.screenshots++;
}
if (fs.existsSync(TEST_ROOT)) {
  fs.mkdirSync(path.join(TARGET, 'records'), { recursive: true });
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'legacy') walk(abs); continue; }
      if (entry.name !== 'room.jsonl') continue;
      const first = JSON.parse(fs.readFileSync(abs, 'utf8').split('\n')[0]);
      if (first.template !== 'room') continue;
      fs.writeFileSync(path.join(TARGET, 'records', `${path.basename(path.dirname(abs))}.jsonl`), scrubRecord(fs.readFileSync(abs, 'utf8')));
      counts.records++;
    }
  };
  walk(TEST_ROOT);
}
console.log(JSON.stringify(counts));
