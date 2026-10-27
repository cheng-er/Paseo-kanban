// Copies self-test evidence into selftest/ (committed with DELIVERY.md):
//   live/         text output from tests/live/out
//   screenshots/  from tests/ui/out/screenshots
//   records/      every test room's room.jsonl under D:\work\_room-test (only while it exists)
// Reply, package and host-message bodies are replaced by their length, so no session text
// is delivered. A scrubbed room.jsonl still passes validate-record.mjs; it no longer renders
// the same room.md.
//
//   node tests/live/collect-evidence.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TARGET = path.join(ROOT, 'selftest');
const TEST_ROOT = 'D:\\work\\_room-test';
const SKIP = /\.stdout\.txt$|daemon-log-offset|log-offset|reopen-offset/;

const placeholder = s => `<正文 ${s.length} 字，已省略>`;

// Text output: "text":"…" values, and the "fields":{…} object that holds what was parsed out of a reply.
function scrub(text) {
  let out = text.replace(/"text":"((?:[^"\\]|\\.)*)"/g, (_, body) => `"text":"${placeholder(body.replace(/\\./g, 'x'))}"`);
  let at = 0;
  for (;;) {
    const start = out.indexOf('"fields":{', at);
    if (start < 0) break;
    let depth = 0, i = start + 9, inString = false;
    for (; i < out.length; i++) {
      const ch = out[i];
      if (inString) { if (ch === '\\') i++; else if (ch === '"') inString = false; continue; }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) break;
    }
    const end = i < out.length ? i + 1 : out.length;
    out = `${out.slice(0, start)}"fields":"<解析字段已省略>"${out.slice(end)}`;
    at = start + 1;
  }
  return out;
}

// room.jsonl: every string a participant or the host wrote becomes its length.
function scrubRecord(text) {
  const deep = v => typeof v === 'string' ? placeholder(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v;
  return text.split('\n').map(line => {
    if (!line.trim()) return line;
    const e = JSON.parse(line);
    if (typeof e.text === 'string') e.text = placeholder(e.text);
    if (e.parse?.fields) e.parse.fields = deep(e.parse.fields);
    if (typeof e.note === 'string' && e.note) e.note = placeholder(e.note);
    return JSON.stringify(e);
  }).join('\n');
}

function copyTree(from, to, accept, transform) {
  let n = 0;
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(abs); continue; }
      if (SKIP.test(entry.name) || !accept(entry.name)) continue;
      const dest = path.join(to, path.relative(from, abs));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (transform) fs.writeFileSync(dest, transform(fs.readFileSync(abs, 'utf8'))); else fs.copyFileSync(abs, dest);
      n++;
    }
  };
  if (fs.existsSync(from)) walk(from);
  return n;
}

const counts = {};
for (const sub of ['live', 'screenshots']) fs.rmSync(path.join(TARGET, sub), { recursive: true, force: true });
counts.live = copyTree(path.join(ROOT, 'tests', 'live', 'out'), path.join(TARGET, 'live'), name => /\.(txt|log|json)$/.test(name), scrub);
counts.screenshots = copyTree(path.join(ROOT, 'tests', 'ui', 'out', 'screenshots'), path.join(TARGET, 'screenshots'), name => name.endsWith('.png'), null);
if (fs.existsSync(TEST_ROOT)) {
  fs.rmSync(path.join(TARGET, 'records'), { recursive: true, force: true });
  counts.records = 0;
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.name === 'room.jsonl') {
        const dest = path.join(TARGET, 'records', `${path.basename(path.dirname(abs))}.jsonl`);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, scrubRecord(fs.readFileSync(abs, 'utf8')));
        counts.records++;
      }
    }
  };
  walk(TEST_ROOT);
}
console.log(`selftest/：${JSON.stringify(counts)}`);
