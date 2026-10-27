// Test helper that plays the host in the native session page. The plugin itself never
// answers a permission (R4, §10); in live tests somebody has to, and this script is
// that somebody. Every decision is logged.
//
// Rules, for sessions whose title contains --title (default room-test):
//   - questions and plan exits (AskUserQuestion, ExitPlanMode): declined (Skip / Reject)
//   - with --allow-readonly: shell commands that only read (git status/log/diff/show,
//     type/cat/Get-Content/dir/ls/Test-Path, findstr, echo, xxd/stat/wc…) are approved once;
//     any redirection (< or >) keeps a command pending
//   - with --allow-file <name>: a write or edit tool call on a file with exactly that name is approved once
//     (a shell command that merely names the file is not)
//   - everything else (writes, edits, other commands): declined when --deny-tools,
//     otherwise left pending for the test to handle
//
//   node tests/live/host-answer.mjs [--allow-readonly] [--deny-tools] [--once] [--title room-test] [--log file]
import fs from 'node:fs';
import { connect, sleep } from '../../tools/lib.mjs';
import { createPaseoApi } from '../../node_modules/@getpaseo/client/dist/index.js';

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const titleMatch = value('--title', 'room-test');
const logFile = value('--log', null);
const allowFile = value('--allow-file', null);

const READONLY = /^(git\s+(status|log|diff|show|rev-parse|ls-files)\b|type\s|cat\s|Get-Content\b|dir\b|ls\b|Test-Path\b|findstr\b|Get-ChildItem\b|pwd\b|echo\b|xxd\b|od\b|stat\b|wc\b|head\b|tail\b|file\s|Format-Hex\b|Get-FileHash\b|certutil\s+-hashfile\b)/i;

function commandOf(p) {
  const found = [];
  const walk = value => {
    if (typeof value === 'string') {
      if (/^\s*[{[]/.test(value)) { try { walk(JSON.parse(value)); } catch { /* not JSON */ } }
      return;
    }
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (k === 'command' && typeof v === 'string' && v !== 'Bash') found.push(v);
        walk(v);
      }
    }
  };
  walk(p.detail); walk(p.input);
  return found[0] ?? null;
}

// Path fields of a write request, including those inside JSON-encoded strings (Kimi puts them in detail.unifiedDiff).
function pathsOf(p) {
  const found = [];
  const walk = value => {
    if (typeof value === 'string') {
      if (/^\s*[{[]/.test(value)) { try { walk(JSON.parse(value)); } catch { /* not JSON */ } }
      return;
    }
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (/^(path|filePath|file_path)$/.test(k) && typeof v === 'string') found.push(v);
        walk(v);
      }
    }
  };
  walk(p.detail); walk(p.input);
  return found;
}

function log(line) {
  const text = `${new Date().toISOString()} ${line}`;
  console.log(text);
  if (logFile) fs.appendFileSync(logFile, text + '\n');
}

const raw = await connect('room-test-host-answer');
const api = createPaseoApi(raw);
const answered = new Set();
try {
  for (;;) {
    const page = await api.agents.list({ page: { limit: 200 } });
    for (const { agent } of page.entries) {
      if (!(agent.title ?? '').includes(titleMatch)) continue;
      for (const p of agent.pendingPermissions ?? []) {
        if (answered.has(p.id)) continue;
        const label = `${agent.title} · ${p.title ?? p.name}`;
        const isQuestion = /AskUserQuestion|ExitPlanMode/i.test(`${p.title ?? ''} ${p.name}`) || p.kind === 'question' || p.kind === 'plan';
        const command = commandOf(p);
        let response = null;
        if (isQuestion) {
          const reject = (p.actions ?? []).find(a => a.behavior === 'deny');
          response = { behavior: 'deny', message: 'room-test host: declined', ...(reject ? { selectedActionId: reject.id } : {}) };
        } else if (flag('--allow-readonly') && command && !/[<>]/.test(command) && command.split(/&&|\|\||;|\|/).every(part => READONLY.test(part.trim()))) {
          // No redirection anywhere; every part of a chain or pipe must be a read.
          const once = (p.actions ?? []).find(a => a.behavior === 'allow' && !/always|session/i.test(`${a.id} ${a.label}`));
          response = { behavior: 'allow', ...(once ? { selectedActionId: once.id } : {}) };
        } else if (allowFile && !command && pathsOf(p).some(file => file.split(/[\\/]/).pop() === allowFile)) {
          // Only a write/edit tool call on that file; a shell command naming it (rm, move) stays pending.
          const once = (p.actions ?? []).find(a => a.behavior === 'allow' && !/always|session/i.test(`${a.id} ${a.label}`));
          response = { behavior: 'allow', ...(once ? { selectedActionId: once.id } : {}) };
        } else if (flag('--deny-tools')) {
          const reject = (p.actions ?? []).find(a => a.behavior === 'deny');
          response = { behavior: 'deny', message: 'room-test host: declined', ...(reject ? { selectedActionId: reject.id } : {}) };
        }
        if (!response) continue;
        try {
          await api.agents.ref(agent.id).respondToPermission({ requestId: p.id, response });
          log(`${response.behavior === 'allow' ? 'APPROVED' : 'declined'} ${label}${command ? ` · ${command.slice(0, 120)}` : ''}${pathsOf(p).length ? ` · ${pathsOf(p).join(', ')}` : ''}${response.selectedActionId ? ` (${response.selectedActionId})` : ''}`);
        } catch (error) {
          log(`could not answer ${label}: ${error.message}`);
        }
        answered.add(p.id);
      }
    }
    if (flag('--once')) break;
    await sleep(2500);
  }
} finally {
  await raw.close();
}
