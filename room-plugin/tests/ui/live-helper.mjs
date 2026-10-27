// 0.7 checkpoint two live driver helper (T151/T152/T148-positive/R121-live + two-window stale
// interrupt). Three jobs the UI harness cannot do itself:
//
//   node tests\ui\live-helper.mjs run <projectDir> <infoFile>
//       Create a real room (Claude Plan + Codex Auto) in <projectDir>, send the opening question
//       while the permission stand-in is already up (it declines plan-exit / question prompts so
//       Claude Plan and Codex Auto turns never stall — same contract as tools\smoke.mjs). When
//       both participants answered, write <infoFile> JSON and keep standing in until killed:
//       { roomId, shortName, projectDir, recordDir, participants: [{id,label,provider}] }
//
//   node tests\ui\live-helper.mjs cleanup <infoFile>
//       Abandon the room if still open and delete every Paseo session the record created.
//
// Nothing here runs in the product; it is test tooling next to harness.cjs.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connect, requestId, rpc, sleep } from '../../tools/lib.mjs';
import { createPaseoApi } from '../../node_modules/@getpaseo/client/dist/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PASEO_CLI = process.env.PASEO_CLI || 'C:\\Program Files\\Paseo\\resources\\bin\\paseo.cmd';
const SHORT = 'room-test-cp2-live';
const BUSY = ['running', 'permission', 'queued', 'unknown_delivery'];
const note = line => console.log(`[live-helper] ${line}`);

function paseo(args, timeout = 120_000) {
  const line = `/d /s /c ""${PASEO_CLI}" ${args.join(' ')}"`;
  const r = spawnSync('cmd.exe', [line], { encoding: 'utf8', windowsVerbatimArguments: true, timeout, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

async function view(raw, roomId) {
  const { view: v, error } = await rpc(raw, 'room.get', { roomId });
  if (!v) throw new Error(error ?? '房间不存在');
  return v;
}

const idle = v => !v.participants.some(p => BUSY.includes(p.status)) && !(v.recorder && BUSY.includes(v.recorder.status)) && !v.summary.compacting && !v.composer.waitingBatch;
const blocked = v => v.banners.some(b => b.tone === 'block');

async function waitFor(raw, roomId, label, predicate, timeoutMs = 600_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await view(raw, roomId);
    if (predicate(v)) return v;
    if (Date.now() > deadline) throw new Error(`等待超时：${label}（${v.status.label}）`);
    await sleep(2500);
  }
}

const roomAgentIds = v => [...new Set([...v.participants.map(p => p.agentId), v.recorder?.agentId, ...(v.executors ?? []).map(p => p.agentId)].filter(Boolean))];

// Declines AskUserQuestion/ExitPlanMode style permissions on this room's sessions only.
async function standin(raw, api, roomId) {
  const answered = new Set();
  for (;;) {
    try {
      const v = await view(raw, roomId);
      const ids = roomAgentIds(v);
      const page = await api.agents.list({ page: { limit: 200 } });
      for (const { agent } of page.entries) {
        if (!ids.includes(agent.id)) continue;
        for (const p of agent.pendingPermissions ?? []) {
          if (answered.has(p.id) || !(/AskUserQuestion|ExitPlanMode/i.test(`${p.title ?? ''} ${p.name}`) || ['question', 'plan'].includes(p.kind))) continue;
          const reject = (p.actions ?? []).find(a => a.behavior === 'deny');
          await api.agents.ref(agent.id).respondToPermission({ requestId: p.id, response: { behavior: 'deny', message: 'live-test host: declined', ...(reject ? { selectedActionId: reject.id } : {}) } });
          answered.add(p.id);
          note(`拒绝了 ${agent.title} 的 ${p.name}`);
        }
      }
    } catch (error) {
      note(`standin 循环异常（继续）：${error.message}`);
    }
    await sleep(2500);
  }
}

// run: create the room and drive the opening round while the permission stand-in is already
// active (Claude Plan can stall on ExitPlanMode even for the first answer). When <infoFile>
// lands the room is ready; the process keeps running as the stand-in until killed.
async function run(projectDir, infoFile) {
  if (!/[\\/]_room-test([\\/]|$)/i.test(projectDir)) throw new Error('测试房间只在 D:\\work\\_room-test\\ 下建');
  fs.mkdirSync(projectDir, { recursive: true });
  const raw = await connect(`room-test-live-helper-${process.pid}`);
  const api = createPaseoApi(raw);
  const created = await rpc(raw, 'room.create', { requestId: requestId(), spec: {
    template: 'room', shortName: SHORT, projectDir,
    participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
    context: { window_chars: 300 },
  } });
  if (!created.ok) throw new Error(`建房间失败：${created.error}`);
  const roomId = created.roomId;
  note(`房间建好 ${roomId}，权限替身上线`);
  const ready = (async () => {
    await rpc(raw, 'room.act', { requestId: requestId(), roomId, action: 'start', payload: { text: '界面测试：请只用一句话回答，2+2 等于几。', to: 'all' }, baseSeq: null });
    const v = await waitFor(raw, roomId, '开场两家回答', x => idle(x) || blocked(x));
    if (blocked(v)) throw new Error(`房间停下：${v.banners.find(b => b.tone === 'block').title}`);
    const info = {
      roomId, shortName: SHORT, projectDir, recordDir: v.recordDir,
      participants: v.participants.map(p => ({ id: p.id, label: p.label, provider: p.provider })),
    };
    fs.writeFileSync(infoFile, JSON.stringify(info, null, 2));
    note(`开场完成，写入 ${infoFile}`);
  })();
  await Promise.all([ready, standin(raw, api, roomId)]);
}

async function cleanup(infoFile) {
  const info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
  const raw = await connect(`room-test-live-helper-${process.pid}`);
  try {
    const v = await view(raw, info.roomId);
    if (!v.closed) await rpc(raw, 'room.act', { requestId: requestId(), roomId: info.roomId, action: 'abandon', payload: {}, baseSeq: v.controlSeq }).catch(e => note(`abandon：${e.message}`));
    const evs = fs.existsSync(path.join(v.recordDir, 'room.jsonl')) ? fs.readFileSync(path.join(v.recordDir, 'room.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
    const all = new Set([...roomAgentIds(v), ...evs.filter(e => e.event === 'participant_created' || e.event === 'participant_rebuilt').flatMap(e => [e.agent_id, e.old_agent_id])].filter(Boolean));
    for (const id of all) paseo(['delete', id]);
    note(`清理完成：${all.size} 个会话`);
  } finally {
    await raw.close();
  }
}

const [mode, a, b] = process.argv.slice(2);
try {
  if (mode === 'run') await run(a, b);
  else if (mode === 'cleanup') await cleanup(a);
  else {
    console.error('用法：node tests\\ui\\live-helper.mjs run <projectDir> <infoFile> | cleanup <infoFile>');
    process.exit(2);
  }
} catch (error) {
  console.error(`[live-helper] ${mode} 失败：${error.message}`);
  process.exit(1);
}
