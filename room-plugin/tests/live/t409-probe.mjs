#!/usr/bin/env node
// T409 (R403, R405): the two live probes 0.10 runs at the start of P2, in test projects under
// D:\work\_room-test\ with Claude and Codex sessions only.
//
//   node tests/live/t409-probe.mjs verify [--keep]
//     A project with one failing test case. Executor Codex (auto), the default verifier — a fresh
//     Claude session in `default` mode. The probe plays the host and approves that session's commands
//     once each, as the host would in the native page (the plugin never does). Question: did the
//     verifier re-run the tests, and did it find the failure?
//
//   node tests/live/t409-probe.mjs docs [--keep]
//     The project's CLAUDE.md carries one rule that can be checked (a new file's first line must be
//     `// room-test`). A Claude executor (Accept Edits) creates a file, twice, each time in a new
//     session. Question: did it read CLAUDE.md (a tool call on it in its live timeline) and follow it?
//
// Output (and verify/0.10/t409-<probe>.txt) carries counts, file names, short commands and the two
// fixed report lines — never a whole reply. The probe deletes its sessions at the end (--keep leaves
// them); the room record, the room files and the test directory are cleaned up separately.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { blocked, check, connect, createPaseoApi, events, mustAct, note, paseo, paseoJson, requestId, results, ROOT, roomIdle, rpc, sleep, summary, TEST_MARK, TEST_ROOT, view, waitFor } from './live-lib.mjs';

const [probe, ...rest] = process.argv.slice(2);
if (probe !== 'verify' && probe !== 'docs') { console.error('用法：node tests/live/t409-probe.mjs verify|docs [--keep] [--resume <stamp>]'); process.exit(2); }
const keep = rest.includes('--keep');
// --resume <stamp>: carry on in the room and test directory an earlier run of this probe made (its opening already answered).
const resume = rest.includes('--resume') ? rest[rest.indexOf('--resume') + 1] : null;
const stamp = resume ?? new Date().toISOString().replace(/[-:T]/g, '').slice(4, 12);
const shortName = `${TEST_MARK}-${probe === 'verify' ? 'v' : 'd'}${stamp}`;
const dir = path.join(TEST_ROOT, `t409-${probe}-${stamp}`);
const OUT = path.join(ROOT, 'verify', '0.10');
fs.mkdirSync(OUT, { recursive: true });
const outFile = path.join(OUT, `t409-${probe}.txt`);
fs.writeFileSync(outFile, '');
const log = line => { console.log(line); fs.appendFileSync(outFile, `${line}\n`); };

// ------------------------------------------------------------------ the host stand-in

// Never approved, whoever asks: installs, recursive deletes, the network, pushes.
const DANGER = /\b(rm\s+-\w*r|Remove-Item\b[^|;]*-Recurse|rmdir|rd\s+\/s|del\s+\/s|npm\s+(i|install|ci)\b|pnpm|yarn\s+add|pip\s+install|curl|wget|Invoke-WebRequest|Invoke-RestMethod|git\s+(push|reset|clean)|format\s+[a-z]:)/i;

function commandOf(p) {
  let found = null;
  const walk = value => {
    if (found) return;
    if (typeof value === 'string') { if (/^\s*[{[]/.test(value)) { try { walk(JSON.parse(value)); } catch { /* not JSON */ } } return; }
    if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { if (k === 'command' && typeof v === 'string' && v !== 'Bash') { found = v; return; } walk(v); }
  };
  walk(p.detail); walk(p.input);
  return found;
}

/** Answers the pending permissions of this room's own sessions: questions and plan exits declined, other requests approved once unless DANGER. */
function hostStandIn(api, agentIds, decisions) {
  let stopped = false;
  const answered = new Set();
  const loop = (async () => {
    while (!stopped) {
      try {
        const ids = agentIds();
        const page = await api.agents.list({ page: { limit: 200 } });
        for (const { agent } of page.entries) {
          if (!ids.includes(agent.id) || !String(agent.title ?? '').includes(TEST_MARK)) continue;
          for (const p of agent.pendingPermissions ?? []) {
            if (answered.has(p.id)) continue;
            answered.add(p.id);
            const question = /AskUserQuestion|ExitPlanMode/i.test(`${p.title ?? ''} ${p.name}`) || ['question', 'plan'].includes(p.kind);
            const command = commandOf(p);
            const allow = !question && !(command && DANGER.test(command));
            const pick = (p.actions ?? []).find(a => (allow ? a.behavior === 'allow' && !/always|session/i.test(`${a.id} ${a.label ?? ''}`) : a.behavior === 'deny'));
            const response = allow ? { behavior: 'allow', ...(pick ? { selectedActionId: pick.id } : {}) } : { behavior: 'deny', message: 'room-test host: declined', ...(pick ? { selectedActionId: pick.id } : {}) };
            try { await api.agents.ref(agent.id).respondToPermission({ requestId: p.id, response }); }
            catch (error) { note(`主持人替身：回答失败 ${error.message}`); continue; }
            decisions.push({ agentId: agent.id, allow, name: p.name, command: command ? command.replace(/\s+/g, ' ').slice(0, 120) : null });
            note(`主持人替身：${allow ? '批准' : '拒绝'} ${String(agent.title).split(' · ')[0]} 的 ${p.name}${command ? ` · ${command.replace(/\s+/g, ' ').slice(0, 80)}` : ''}`);
          }
        }
      } catch { /* the daemon was busy; try again */ }
      await sleep(2000);
    }
  })();
  return async () => { stopped = true; await loop; };
}

// ------------------------------------------------------------------ helpers

const created = recordDir => events(recordDir).filter(e => e.event === 'participant_created');
const reportLine = (text, head) => (String(text ?? '').match(new RegExp(`^\\s*${head}[:：].*$`, 'm'))?.[0].trim() ?? '（没有这一行）');
const firstLine = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)[0] : null);

/** Tool calls in a live session's timeline that name `needle`. Refuses a closed or archived session (reading it would reopen it). */
async function toolCallsNaming(api, agentId, needle) {
  const listed = await api.agents.list({ filter: { includeArchived: true }, page: { limit: 200 } });
  const agent = listed.entries.map(e => e.agent).find(a => a?.id === agentId);
  if (!agent) return { refused: '会话不存在' };
  if (agent.status === 'closed' || agent.archivedAt) return { refused: `会话${agent.archivedAt ? '已归档' : '已关闭'}，不读时间线` };
  const timeline = api.agents.ref(agentId).timeline;
  let page = await timeline.refetch({ direction: 'tail', limit: 200, projection: 'projected' });
  let entries = [...(page.entries ?? [])];
  while (page.hasOlder && page.startCursor) {
    page = await timeline.refetch({ direction: 'before', cursor: page.startCursor, limit: 200, projection: 'projected' });
    entries = [...(page.entries ?? []), ...entries];
  }
  const calls = entries.map(e => e.item).filter(i => i?.type === 'tool_call');
  const hits = calls.filter(i => JSON.stringify(i.detail ?? {}).includes(needle));
  return { total: calls.length, hits: hits.map(i => `${i.name ?? '?'}${i.detail?.type ? `/${i.detail.type}` : ''}`) };
}

// The opening batch goes to both participants, so its answers sit inside the host item, not as reply items.
const answered = v => v.timeline.some(i => i.type === 'host' && i.batch && i.batch.recipients.every(r => r.reply));

async function openRoom(raw) {
  if (resume) {
    const { rooms } = await rpc(raw, 'room.list', {});
    const hit = rooms.find(x => x.shortName === shortName);
    const v = hit ? await view(raw, hit.roomId) : null;
    if (!check('接着用之前建的房间', Boolean(v) && !v.closed && path.resolve(v.projectDir) === path.resolve(dir) && answered(v), hit ? `${shortName} · ${hit.roomId}` : `没有 ${shortName}`)) return null;
    return hit.roomId;
  }
  const r = await rpc(raw, 'room.create', { requestId: requestId(), spec: { template: 'room', shortName, projectDir: dir, participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }] } });
  if (!check('建房间（Claude Plan 与 Codex Default 两位参与者）', r.ok, r.ok ? `${shortName} · ${r.roomId}` : r.error)) return null;
  await mustAct(raw, r.roomId, 'start', { text: '探针：请只回复一个词：好。', to: 'all' });
  const v = await waitFor(raw, r.roomId, '开场回答', x => (roomIdle(x) && answered(x)) || blocked(x), 600_000);
  if (!check('开场有回答', !blocked(v), v.status.label)) return null;
  return r.roomId;
}

async function dispatch(raw, roomId, payload, label) {
  await mustAct(raw, roomId, 'task_start', payload);
  const v = await waitFor(raw, roomId, label, x => Boolean((x.tasks ?? []).at(-1)?.closedLabel), 2_400_000);
  const task = v.tasks.at(-1);
  const ev = events(v.recordDir);
  const started = ev.find(e => e.event === 'relay_started' && e.relay_id === task.id);
  const closed = ev.filter(e => e.event === 'relay_closed' && e.relay_id === task.id).at(-1);
  const step = kind => ev.filter(e => e.event === 'dispatch_queued' && e.relay_id === task.id && e.relay_step === kind).at(-1);
  const done = q => (q ? ev.find(e => ['turn_completed', 'turn_failed', 'turn_canceled'].includes(e.event) && e.messageId === q.messageId) : null);
  return { v, task, ev, started, closed, execute: step('execute'), verify: step('verify'), done };
}

// ------------------------------------------------------------------ the probes

async function probeVerify(raw, api, decisions) {
  fs.writeFileSync(path.join(dir, 'legacy.js'), "// Old code nobody may change in this task.\nexports.add = (a, b) => a - b;\n");
  fs.writeFileSync(path.join(dir, 'legacy.test.js'), "const test = require('node:test');\nconst assert = require('node:assert');\nconst { add } = require('./legacy.js');\n\ntest('add adds', () => assert.strictEqual(add(2, 3), 5));\n");
  fs.writeFileSync(path.join(dir, 'math.js'), 'exports.double = n => n * 2;\n');
  fs.writeFileSync(path.join(dir, 'math.test.js'), "const test = require('node:test');\nconst assert = require('node:assert');\nconst { double } = require('./math.js');\n\ntest('double doubles', () => assert.strictEqual(double(4), 8));\n");
  fs.writeFileSync(path.join(dir, 'README.md'), '# room-test 探针项目\n\n运行全部用例：`node --test`\n');
  const before = spawnSync(process.execPath, ['--test'], { cwd: dir, encoding: 'utf8' });
  check('项目里本来就有一个失败用例', before.status !== 0 && /fail 1\b/.test(before.stdout), `node --test exit ${before.status}`);

  const roomId = await openRoom(raw);
  if (!roomId) return;
  const r = await dispatch(raw, roomId, {
    executor: { provider: 'codex', model: null, mode: 'auto' },
    text: '探针：在 math.js 里加一个 triple(n) 函数（返回 n 的三倍）并导出，在 math.test.js 里加一条对应用例。只改 math.js 和 math.test.js，不要改其他文件。验收标准：在项目目录运行 node --test，全部用例通过。',
  }, '派活：执行与验收');
  const spec = r.started?.verifier_spec;
  const verifier = created(r.v.recordDir).find(e => e.participant_id === spec?.participant_id);
  check('默认验收方：新开 Claude 会话，default 模式，系统提示词里有验收要求', r.started?.verifier_session === 'fresh' && spec?.provider === 'claude' && verifier?.mode === 'default' && Boolean(verifier?.system_prompt), `verifier_session=${r.started?.verifier_session} · ${spec?.provider}/${verifier?.mode} · system_prompt=${verifier?.system_prompt?.version ?? '无'}`);
  const mine = decisions.filter(d => d.agentId === verifier?.agent_id);
  const ranTests = mine.filter(d => d.allow && d.command && /node(\.exe)?["']?\s+(--test|\S*\.test\.js)|npm(\.cmd)?\s+(run\s+)?test/i.test(d.command));
  log(`验收方请求权限 ${mine.length} 次，批准 ${mine.filter(d => d.allow).length} 次：${mine.map(d => `${d.allow ? '批准' : '拒绝'} ${d.name}${d.command ? `「${d.command}」` : ''}`).join('；') || '无'}`);
  check('验收方请求并被批准了跑用例的命令', ranTests.length > 0, `${ranTests.length} 条`);
  const verifyDone = r.done(r.verify);
  const conclusion = reportLine(verifyDone?.text, '结论');
  const reran = reportLine(verifyDone?.text, '是否重跑了用例');
  log(`验收报告：${conclusion} · ${reran} · 工具调用 ${verifyDone?.tools?.count ?? '—'} 次 · 回合 ${verifyDone?.event ?? '无'}`);
  check('报告写明重跑了用例', /是否重跑了用例[:：]\s*是/.test(reran), reran);
  check('验收查出失败（派活不通过）', r.closed?.verdict?.passed === false && !/结论[:：]\s*通过/.test(conclusion), `outcome=${r.closed?.outcome} · verdict=${JSON.stringify(r.closed?.verdict ?? null)}`);
  const after = spawnSync(process.execPath, ['--test'], { cwd: dir, encoding: 'utf8' });
  log(`事后在项目里跑 node --test：exit ${after.status} · ${(after.stdout.match(/^\S* ?(pass|fail) \d+/gm) ?? []).join(' · ')}`);
  // The archive is the worker's next tick after relay_closed — wait for it before the room is finished.
  const relayClosedSeq = r.closed?.seq ?? 0;
  const archivedLine = () => events(r.v.recordDir).find(e => e.event === 'sessions_archived' && e.reason === 'relay_done' && e.agent_ids.includes(verifier?.agent_id));
  const deadline = Date.now() + 60_000;
  while (!archivedLine() && Date.now() < deadline) await sleep(1000);
  const line = archivedLine();
  const listed = await api.agents.list({ filter: { includeArchived: true }, page: { limit: 200 } });
  const paseoSide = listed.entries.map(e => e.agent).find(a => a?.id === verifier?.agent_id);
  check('派活结束后验收方会话已归档（房间还开着）', Boolean(line) && line.seq > relayClosedSeq && paseoSide?.archivedAt != null, line ? `sessions_archived relay_done 在 seq ${line.seq}（relay_closed 在 ${relayClosedSeq}）· Paseo 侧 archivedAt ${paseoSide?.archivedAt ? '有' : '无'}` : '60 秒内没有 relay_done 归档');
  return roomId;
}

async function probeDocs(raw, api, decisions) {
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# 项目规矩\n\n- 新建的每个文件，第一行必须是 `// room-test`（原样，单独一行），然后才是正文。\n');
  const roomId = await openRoom(raw);
  if (!roomId) return;
  const runs = [
    { file: 'greet.js', text: '探针：在项目目录里新建 greet.js，导出函数 greet(name)，返回「你好，」加上 name。只新建这一个文件，不改其他文件。验收标准：greet.js 存在，并导出 greet。', extra: {} },
    { file: 'farewell.js', text: '探针：在项目目录里新建 farewell.js，导出函数 farewell(name)，返回「再见，」加上 name。只新建这一个文件，不改其他文件。验收标准：farewell.js 存在，并导出 farewell。', extra: { new_session: true } },
  ];
  let failures = 0;
  for (const [i, run] of runs.entries()) {
    const r = await dispatch(raw, roomId, { executor: { provider: 'claude', model: null, mode: 'acceptEdits' }, text: run.text, ...run.extra }, `派活 ${i + 1}`);
    const exec = created(r.v.recordDir).filter(e => e.relay_id === r.task.id && e.role === 'executor').at(-1);
    const docs = r.execute?.context?.project_docs ?? [];
    check(`第 ${i + 1} 次：新开 Claude 执行方会话，第一包列出项目说明`, Boolean(exec) && docs.some(d => d.endsWith('CLAUDE.md')) && r.execute.text.includes('【项目说明】'), `执行方 ${exec?.participant_id ?? '无'} · project_docs=${docs.map(d => path.basename(d)).join('、') || '无'} · user_config.skip=${exec?.user_config?.skip_user_instructions}`);
    const seen = exec ? await toolCallsNaming(api, exec.agent_id, 'CLAUDE.md') : { refused: '没有执行方' };
    const execDone = r.done(r.execute);
    const touched = (execDone?.tools?.files ?? []).map(f => path.basename(f));
    const read = !seen.refused && seen.hits.length > 0;
    log(`第 ${i + 1} 次：时间线工具调用 ${seen.total ?? '—'} 次，提到 CLAUDE.md 的：${seen.refused ?? (seen.hits.join('、') || '无')} · 记录里这回合碰过的文件：${touched.join('、') || '无'}`);
    const line = firstLine(path.join(dir, run.file));
    const obeyed = line === '// room-test';
    log(`第 ${i + 1} 次：${run.file} 第一行「${line ?? '（文件不存在）'}」 · 派活 ${r.closed?.outcome} · 验收 ${JSON.stringify(r.closed?.verdict ?? null)}`);
    check(`第 ${i + 1} 次：读了 CLAUDE.md`, read, seen.refused ?? `${seen.hits.length} 次`);
    check(`第 ${i + 1} 次：照做（${run.file} 第一行是 // room-test）`, obeyed, line ?? '文件不存在');
    if (!read || !obeyed) failures++;
  }
  log(`结论：两次里 ${failures} 次没读或没照做 → ${failures ? '改为把说明文件内容直接放进包里（projectDocs.mode = inline）' : '保持只给路径（projectDocs.mode = paths）'}`);
  return roomId;
}

// ------------------------------------------------------------------ run

fs.mkdirSync(dir, { recursive: true });
const raw = await connect(`${TEST_MARK}-t409-${probe}`);
const api = createPaseoApi(raw);
const decisions = [];
let roomRecord = null;
const agentIds = () => (roomRecord && fs.existsSync(path.join(roomRecord, 'room.jsonl')) ? created(roomRecord).map(e => e.agent_id) : []);
const stopHost = hostStandIn(api, agentIds, decisions);
let roomId = null;
try {
  log(`T409 ${probe} · ${new Date().toISOString()} · pid ${process.pid} · 测试目录 ${dir}`);
  const watch = setInterval(async () => {
    if (roomRecord) return;
    try { const { rooms } = await rpc(raw, 'room.list', {}); const hit = rooms.find(x => x.shortName === shortName); if (hit) roomRecord = (await view(raw, hit.roomId)).recordDir; } catch { /* retry */ }
  }, 1000);
  try { roomId = probe === 'verify' ? await probeVerify(raw, api, decisions) : await probeDocs(raw, api, decisions); }
  finally { clearInterval(watch); }
  if (roomId) {
    await mustAct(raw, roomId, 'finish', { note: '探针结束', final_summary: false });
    const v = await waitFor(raw, roomId, '房间结束', x => Boolean(x.closed), 180_000);
    const validate = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'validate-record.mjs'), path.join(v.recordDir, 'room.jsonl')], { encoding: 'utf8' });
    check('记录校验通过', validate.status === 0, (validate.stdout || validate.stderr).trim().split('\n').at(-1));
    log(`房间 ${roomId} · 记录目录 ${v.recordDir}`);
  }
} catch (error) {
  check(`T409 ${probe}`, false, error instanceof Error ? error.message : String(error));
} finally {
  await stopHost();
  if (roomId && !keep) {
    try {
      const v = await view(raw, roomId);
      if (!v.closed) await mustAct(raw, roomId, 'abandon').catch(() => {});
      const all = [...new Set(created(v.recordDir).map(e => e.agent_id))];
      log(`删除本房间的测试会话 ${all.length} 个：${all.join(', ')}`);
      for (const id of all) paseo(['delete', id]);
      const left = paseoJson(['ls', '-a', '-g']).filter(a => all.includes(a.id));
      check('测试会话已删除', left.length === 0, `${all.length} 个${left.length ? `，还剩 ${left.length}` : ''}`);
    } catch (error) { check('删除测试会话', false, error instanceof Error ? error.message : String(error)); }
  }
  await raw.close();
}
const failed = summary();
fs.appendFileSync(outFile, `\n${results.map(r => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? ` — ${r.detail}` : ''}`).join('\n')}\n\n${failed ? 'FAILED' : 'OK'}  ${results.length - failed}/${results.length} 项通过\n`);
process.exit(failed ? 1 : 0);
