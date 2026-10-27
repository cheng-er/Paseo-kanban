// E7 (checkpoint two): test leftovers outside D:\work\_room-test\ — Claude plan files named room-test-*,
// Claude project folders whose name contains room-test, and other providers' session records whose working
// directory is under D:\work\_room-test\. Every item is checked to hold test content only; those are moved to
// the Recycle Bin (never deleted), anything uncertain stays and is listed with the reason.
//
//   node tests/live/e7-leftovers.mjs            list and check only
//   node tests/live/e7-leftovers.mjs --apply    move the checked items to the Recycle Bin, then list again
//
// Output: paths, sizes, modification times, the evidence and the result. No file content is printed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const HOME = os.homedir();
const TEST_ROOT = 'd:\\work\\_room-test';
const APPLY = process.argv.includes('--apply');
// The same directory is written several ways: D:\work\…, /d/work/… (Git Bash), file:///D:/work/… (Codex).
const underTest = p => {
  const n = String(p).replace(/^file:\/\/\//i, '').replace(/^\/([a-z])\//i, '$1:/').replace(/\//g, '\\').toLowerCase();
  return n === TEST_ROOT || n.startsWith(`${TEST_ROOT}\\`);
};

function sizeOf(p) {
  const st = fs.statSync(p);
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(p).reduce((a, name) => a + sizeOf(path.join(p, name)), 0);
}
function filesUnder(p) {
  const st = fs.statSync(p);
  if (!st.isDirectory()) return [p];
  return fs.readdirSync(p).flatMap(name => filesUnder(path.join(p, name)));
}
// Working directories named in a JSONL file: every "cwd" value, plus Codex's session_meta.payload.cwd.
function cwdsIn(file) {
  const out = new Set();
  const text = fs.readFileSync(file, 'utf8');
  for (const m of text.matchAll(/"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) out.add(JSON.parse(`"${m[1]}"`));
  return [...out];
}
// Absolute Windows paths mentioned in a text, outside the test root (a plan that talks about other projects is not test-only).
function foreignPaths(text) {
  return [...new Set([...text.matchAll(/[A-Za-z]:\\\\?[^\s"'`，。、）)]+/g)].map(m => m[0].replace(/\\\\/g, '\\')))].filter(p => !underTest(p) && !/^[A-Za-z]:\\?$/.test(p));
}

const items = [];
function add(kind, p, ok, evidence) {
  const st = fs.statSync(p);
  items.push({ kind, path: p, size: sizeOf(p), mtime: st.mtime.toISOString(), ok, evidence });
}

// 1. %USERPROFILE%\.claude\plans\room-test-*.md
const plans = path.join(HOME, '.claude', 'plans');
for (const name of fs.existsSync(plans) ? fs.readdirSync(plans) : []) {
  if (!/^room-test-.*\.md$/i.test(name)) continue;
  const p = path.join(plans, name);
  const text = fs.readFileSync(p, 'utf8');
  const marks = /room-test|_room-test|relay-test\.txt/i.test(text);
  const foreign = foreignPaths(text);
  add('Claude 计划文件', p, marks && foreign.length === 0,
    `${marks ? '正文提到 room-test / _room-test / relay-test.txt' : '正文没有测试标记'}${foreign.length ? `；提到测试目录之外的路径 ${foreign.length} 处` : ''}`);
}

// 2. %USERPROFILE%\.claude\projects\ folders whose name contains room-test
const projects = path.join(HOME, '.claude', 'projects');
for (const name of fs.existsSync(projects) ? fs.readdirSync(projects) : []) {
  if (!/room-test/i.test(name)) continue;
  const p = path.join(projects, name);
  const files = filesUnder(p);
  const jsonl = files.filter(f => f.endsWith('.jsonl'));
  const cwds = [...new Set(jsonl.flatMap(cwdsIn))];
  const outside = cwds.filter(c => !underTest(c));
  const others = files.filter(f => !f.endsWith('.jsonl'));
  add('Claude 项目目录', p, jsonl.length > 0 && cwds.length > 0 && outside.length === 0,
    `${jsonl.length} 个会话记录，工作目录 ${cwds.length ? cwds.length : 0} 种${outside.length ? `，其中 ${outside.length} 种不在测试目录（${outside.join("、")}）` : '，都在测试目录'}${others.length ? `；另有 ${others.length} 个其他文件` : ''}`);
}

// 3a. Codex: rollout files whose recorded working directories are all under the test root
for (const base of [path.join(HOME, '.codex', 'sessions'), path.join(HOME, '.codex', 'archived_sessions')]) {
  if (!fs.existsSync(base)) continue;
  for (const f of filesUnder(base)) {
    if (!f.endsWith('.jsonl')) continue;
    const head = fs.readFileSync(f, 'utf8').slice(0, 4000);
    if (!/_room-test/i.test(head)) continue;
    const cwds = cwdsIn(f);
    const outside = cwds.filter(c => !underTest(c));
    add('Codex 会话记录', f, cwds.length > 0 && outside.length === 0, `工作目录 ${cwds.length} 种${outside.length ? `，其中 ${outside.length} 种不在测试目录（${outside.join("、")}）` : '，都在测试目录'}`);
  }
}

// 3b. Kimi Code: session folders of workspaces whose root is under the test root (workspaces.json itself is left alone)
const kimi = path.join(HOME, '.kimi-code');
if (fs.existsSync(path.join(kimi, 'workspaces.json'))) {
  const ws = JSON.parse(fs.readFileSync(path.join(kimi, 'workspaces.json'), 'utf8')).workspaces ?? {};
  for (const [id, w] of Object.entries(ws)) {
    const p = path.join(kimi, 'sessions', id);
    if (!underTest(w.root) || !fs.existsSync(p)) continue;
    const cwds = [...new Set(filesUnder(p).filter(f => f.endsWith('.jsonl') || f.endsWith('.json')).flatMap(cwdsIn))];
    const outside = cwds.filter(c => !underTest(c));
    add('Kimi 会话目录', p, outside.length === 0, `workspaces.json 里的根目录在测试目录${cwds.length ? `；记录里的工作目录 ${cwds.length} 种${outside.length ? `，其中 ${outside.length} 种不在测试目录（${outside.join("、")}）` : '，都在测试目录'}` : ''}`);
  }
}

// 3c. Grok: session folders named after the working directory
const grok = path.join(HOME, '.grok', 'sessions');
for (const name of fs.existsSync(grok) ? fs.readdirSync(grok) : []) {
  let decoded;
  try { decoded = decodeURIComponent(name); } catch { continue; }
  if (!underTest(decoded)) continue;
  const p = path.join(grok, name);
  const cwds = [...new Set(filesUnder(p).filter(f => /\.jsonl?$/.test(f)).flatMap(cwdsIn))];
  const outside = cwds.filter(c => !underTest(c));
  add('Grok 会话目录', p, outside.length === 0, `目录名解码为测试目录下的路径${cwds.length ? `；记录里的工作目录 ${cwds.length} 种${outside.length ? `，其中 ${outside.length} 种不在测试目录（${outside.join("、")}）` : '，都在测试目录'}` : ''}`);
}

function recycle(list) {
  if (!list.length) return new Map();
  fs.mkdirSync(TEST_ROOT, { recursive: true });
  const input = path.join(TEST_ROOT, `room-test-e7-${process.pid}.json`);
  fs.writeFileSync(input, JSON.stringify(list.map(x => x.path)), 'utf8');
  const script = [
    'Add-Type -AssemblyName Microsoft.VisualBasic',
    `$paths = Get-Content -LiteralPath '${input}' -Raw -Encoding UTF8 | ConvertFrom-Json`,
    'foreach ($p in $paths) {',
    '  try {',
    "    if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }",
    "    else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }",
    "    Write-Output ('OK`t' + $p)",
    "  } catch { Write-Output ('ERR`t' + $p + '`t' + $_.Exception.Message) }",
    '}',
    "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('" + input.replaceAll("'", "''") + "', 'OnlyErrorDialogs', 'SendToRecycleBin')",
  ].join('\n');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const out = new Map();
  for (const line of (r.stdout ?? '').split(/\r?\n/)) {
    const [status, p, error] = line.split('\t');
    if (p) out.set(p, status === 'OK' ? '已移到回收站' : `移动失败：${error}`);
  }
  return out;
}

const results = APPLY ? recycle(items.filter(x => x.ok)) : new Map();
const kb = n => `${(n / 1024).toFixed(1)} KB`;
console.log(`${APPLY ? '移到回收站' : '只核对'} · ${new Date().toISOString()}`);
for (const x of items) {
  // The PowerShell echo is only a hint (its encoding may not round-trip); what counts is that the item is gone.
  const result = x.ok ? (APPLY ? results.get(x.path) ?? (fs.existsSync(x.path) ? '未处理' : '已移到回收站') : '可以移动（未执行）') : '保留（不确定）';
  const gone = APPLY && x.ok ? !fs.existsSync(x.path) : null;
  console.log(`${x.kind}\t${x.path}\t${kb(x.size)}\t${x.mtime}\t${x.evidence}\t${result}${gone === null ? '' : gone ? '，原位置已不存在' : '，原位置仍在'}`);
}
const counts = {};
for (const x of items) counts[x.kind] = { total: (counts[x.kind]?.total ?? 0) + 1, ok: (counts[x.kind]?.ok ?? 0) + (x.ok ? 1 : 0) };
console.log(Object.entries(counts).map(([k, c]) => `${k} ${c.total} 项（可移动 ${c.ok}，保留 ${c.total - c.ok}）`).join('；'));
