// Shared by the checkpoint-one live cases: daemon connection, room RPCs, waiting, the record,
// the host stand-in, restarts and cleanup. Output carries counts and states, never session text.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connect, PASEO_HOME, requestId, rpc, sleep } from '../../tools/lib.mjs';
import { createPaseoApi } from '../../node_modules/@getpaseo/client/dist/index.js';

export { connect, PASEO_HOME, requestId, rpc, sleep, createPaseoApi };
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REMOTE_ROOT = path.resolve(ROOT, '..', '..');
export const PASEO_CLI = process.env.PASEO_CLI || 'C:\\Program Files\\Paseo\\resources\\bin\\paseo.cmd';
export const TEST_MARK = 'room-test';
export const TEST_ROOT = 'D:\\work\\_room-test';

export const results = [];
export function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  return Boolean(ok);
}
export function note(line) { console.log(`      ${line}`); }
export function summary() {
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${failed ? 'FAILED' : 'OK'}  ${results.length - failed}/${results.length} 项通过`);
  return failed;
}

export function paseo(args, timeout = 180_000) {
  const line = `/d /s /c ""${PASEO_CLI}" ${args.join(' ')}"`;
  const r = spawnSync('cmd.exe', [line], { encoding: 'utf8', windowsVerbatimArguments: true, timeout, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** Long-lived test clients must release their socket and restart asynchronously from RemoteAgent. */
export function paseoAsync(args) {
  return new Promise(resolve => {
    const line = `/d /s /c ""${PASEO_CLI}" ${args.join(' ')}"`;
    const child = spawn('cmd.exe', [line], { cwd: REMOTE_ROOT, windowsHide: true, windowsVerbatimArguments: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
}
export function paseoJson(args) {
  const r = paseo([...args, '--json']);
  try { return JSON.parse(r.stdout); } catch { throw new Error(`paseo ${args.join(' ')} 没有返回 JSON（exit ${r.code}）`); }
}

/** The room command line (R44), as a user would run it. Returns exit code and output. */
export function cli(...args) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'room.mjs'), ...args], { encoding: 'utf8', timeout: 1_900_000, maxBuffer: 16 * 1024 * 1024 });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** The same, without blocking this process: a blocked event loop misses the daemon's heartbeats and loses the connection. */
export function cliAsync(...args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'tools', 'room.mjs'), ...args], { windowsHide: true });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('close', code => resolve({ code, out }));
  });
}

export async function view(raw, roomId) {
  const { view: v, error } = await rpc(raw, 'room.get', { roomId });
  if (!v) throw new Error(error ?? '房间不存在');
  return v;
}

export async function act(raw, roomId, action, payload = {}, id = requestId()) {
  return rpc(raw, 'room.act', { requestId: id, roomId, action, payload, baseSeq: null });
}

export async function mustAct(raw, roomId, action, payload = {}) {
  const r = await act(raw, roomId, action, payload);
  if (!r.ok) throw new Error(`${action}：${r.error}`);
  return r;
}

export const BUSY = ['running', 'permission', 'queued', 'unknown_delivery'];
export const roomIdle = v => !v.participants.some(p => BUSY.includes(p.status)) && !(v.recorder && BUSY.includes(v.recorder.status)) && !v.summary.compacting && !v.composer.waitingBatch;
export const blocked = v => v.banners.some(b => b.tone === 'block');

export async function waitFor(raw, roomId, label, predicate, timeoutMs = 600_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let v = null;
    try { v = await view(raw, roomId); } catch (error) { if (!/not available|not connected|closed/i.test(String(error.message))) throw error; }
    if (v && predicate(v)) return v;
    if (Date.now() > deadline) throw new Error(`等待超时：${label}${v ? `（${v.status.label}）` : ''}`);
    await sleep(2000);
  }
}

export function events(recordDir) {
  return fs.readFileSync(path.join(recordDir, 'room.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}

export const lastHost = (v, maxSeq = Infinity) => v.timeline.filter(i => i.type === 'host' && i.seq <= maxSeq).at(-1);
export const says = (ev, batchId) => ev.filter(e => e.event === 'dispatch_queued' && e.kind === 'say' && e.batch_id === batchId);

/** Declines plan exits and questions of the room's own sessions, as the host would in the native page. */
export function hostStandIn(api, agentIds) {
  let stopped = false;
  const answered = new Set();
  const loop = (async () => {
    while (!stopped) {
      try {
        const page = await api.agents.list({ page: { limit: 200 } });
        for (const { agent } of page.entries) {
          if (!agentIds().includes(agent.id)) continue;
          for (const p of agent.pendingPermissions ?? []) {
            if (answered.has(p.id) || !(/AskUserQuestion|ExitPlanMode/i.test(`${p.title ?? ''} ${p.name}`) || ['question', 'plan'].includes(p.kind))) continue;
            const reject = (p.actions ?? []).find(a => a.behavior === 'deny');
            await api.agents.ref(agent.id).respondToPermission({ requestId: p.id, response: { behavior: 'deny', message: 'room-test host: declined', ...(reject ? { selectedActionId: reject.id } : {}) } });
            answered.add(p.id);
            note(`主持人替身：拒绝了 ${agent.title} 的 ${p.name}`);
          }
        }
      } catch { /* daemon restarting */ }
      await sleep(2500);
    }
  })();
  return async () => { stopped = true; await loop; };
}

export function runningOthers() {
  return paseoJson(['ls', '-a', '-g']).filter(a => a.status === 'running' && !String(a.name ?? '').includes(TEST_MARK));
}

export async function reconnect(clientId, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try { return await connect(clientId); }
    catch { if (Date.now() > deadline) throw new Error('守护进程重启后连不上'); await sleep(3000); }
  }
}

/** Every session a room ever used: participants, the recorder and the sessions rebuilds replaced. */
export function roomSessions(v) {
  const ev = events(v.recordDir);
  return [...new Set([
    ...v.participants.map(p => p.agentId), v.recorder?.agentId,
    ...ev.filter(e => e.event === 'participant_created' || e.event === 'participant_rebuilt' || e.event === 'participant_rotated').flatMap(e => [e.agent_id, e.old_agent_id, e.new_agent_id]),
  ].filter(Boolean))];
}

export async function cleanupRoom(raw, roomId) {
  const v = await view(raw, roomId);
  if (!v.closed) await act(raw, roomId, 'abandon').catch(() => {});
  const all = roomSessions(v);
  for (const id of all) paseo(['delete', id]);
  const left = paseoJson(['ls', '-a', '-g']).filter(a => all.includes(a.id));
  check(`清理 ${v.shortName} 的测试会话`, left.length === 0, `${all.length} 个会话${left.length ? `，还剩 ${left.length}` : ''}`);
}
