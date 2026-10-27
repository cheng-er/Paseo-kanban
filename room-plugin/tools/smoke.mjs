#!/usr/bin/env node
// Health check for the discussion room (R28).
//
//   node tools/smoke.mjs quick
//   node tools/smoke.mjs live [--with-restart] [--skip-task] [--dir <test project dir>] [--keep]
//
// quick creates no session: plugin running, RPC contract version, one worker online with
// six event subscriptions, every snapshot consistent with its JSONL, capability table and
// templates loaded. It answers within a minute.
//
// live (0.7 R116, 0.9 R242) creates only Claude and Codex sessions — Claude Plan and Codex Default
// as the participants, the default recorder (Claude Plan) — in a test directory: the topic to
// everyone (not pinned; each first package carries the opening once, rules in the system prompt);
// Claude as the current target and a question naming nobody, whose package must equal the input;
// 问问 Codex with 补齐背景, which must catch it up on that exchange; the next message, which must go
// back to Claude with the consult Q&A attached; a thinking change on Claude (0.8).
// --with-restart adds a daemon restart (run by the acceptor, outside the desktop app's container).
// 0.10: 现在更新 writes a summary with a recorder session of its own, archived once written (R404).
// Then, with a constraint pinned, a dispatch (no writer, executor codex:auto, the default verifier —
// a Claude session of its own in default mode, R403): the executor changes one character of
// relay-test.txt, the task verifies and closes by itself, the verifier's session is archived; the
// record is checked for outcome completed, a readable verdict with 「是否重跑了用例」, the released
// lock, the changed file and the closed node. A second dispatch to the same executor session (a new
// constraint pinned in between) must carry neither the executor requirements nor the unchanged
// constraint — only the new one, once (R402). Finishing with a final summary opens a second recorder
// session. The test sessions are deleted at the end (--keep leaves them).
//
// live plays the host where the host would act in the native session page: it declines plan exits
// and questions of its own sessions, and approves once each the commands its dispatch sessions ask
// for (a Claude verifier in default mode asks before each one) unless they install, delete
// recursively, reach the network or push. The plugin never does this. Output carries counts and
// states, never session text.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { connect, daemonUrl, HERE, PASEO_HOME, PLUGIN_ID, requestId, rpc, sleep } from './lib.mjs';
import { parseModels, resolveModel } from './smoke-models.mjs';
import {controllerSmoke,restartTestDaemon} from './smoke-controller.mjs';
import { createPaseoApi } from '../node_modules/@getpaseo/client/dist/index.js';
import { ATTACH_HEAD, FILL_HEAD } from '../shared/core/context.ts';

const PASEO_CLI = process.env.PASEO_CLI || 'C:\\Program Files\\Paseo\\resources\\bin\\paseo.cmd';
const TEST_MARK = 'room-test';
const EVENTS = 6;

const [mode, ...rest] = process.argv.slice(2);
const has = name => rest.includes(name);
const value = (name, fallback) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : fallback);
const actualHost = new URL(daemonUrl()).host;
console.log(`连接地址：${actualHost}`);
if (value('--expect-host') && value('--expect-host') !== actualHost) { console.error('连接地址与 --expect-host 不符'); process.exit(2); }
const modelPicks = parseModels(value('--models'));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}
function note(line) { console.log(`      ${line}`); }

function paseo(args, timeout = 180_000) {
  const line = `/d /s /c ""${PASEO_CLI}" ${args.join(' ')}"`;
  const r = spawnSync('cmd.exe', [line], { encoding: 'utf8', windowsVerbatimArguments: true, timeout, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function paseoJson(args) {
  const r = paseo([...args, '--json']);
  try { return JSON.parse(r.stdout); } catch { throw new Error(`paseo ${args.join(' ')} 没有返回 JSON（exit ${r.code}）`); }
}

function expectedContract() {
  const source = fs.readFileSync(path.join(HERE, '..', 'shared', 'version.ts'), 'utf8');
  const version = Number(source.match(/CONTRACT_VERSION\s*=\s*(\d+)/)?.[1]);
  if (!Number.isSafeInteger(version)) throw Error('共享 RPC 契约号未能读取');
  return version;
}

// Worker instances alive in the plugin process, from its log: started and not stopped.
function workersAlive(pid) {
  const r = paseo(['plugin', 'logs', PLUGIN_ID]);
  const instances = new Map();
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/\[worker (\w+) pid=(\d+)\] (.*)$/);
    if (!m || Number(m[2]) !== pid) continue;
    const entry = instances.get(m[1]) ?? { started: false, stopped: false };
    if (m[3].startsWith('worker started')) entry.started = true;
    if (m[3].startsWith('worker stopped')) entry.stopped = true;
    instances.set(m[1], entry);
  }
  return [...instances].filter(([, e]) => !e.stopped).map(([id]) => id);
}

async function quick() {
  const started = Date.now();
  const plugins = paseoJson(['plugin', 'ls']);
  const entry = plugins.find(p => p.id === PLUGIN_ID);
  check('插件 running', entry?.status === 'running' && entry?.enabled === true, entry ? `${entry.status} · ${entry.path}` : '没有 discussion-room 条目');

  const raw = await connect(`${TEST_MARK}-smoke-quick`);
  try {
    const health = await rpc(raw, 'room.health', {});
    const expected = expectedContract();
    check('RPC 契约版本匹配', health.contractVersion === expected, `插件 ${health.contractVersion} · 工具 ${expected} · 插件版本 ${health.pluginVersion}`);
    check('worker 在线', health.workerStatus === 'connected', `${health.workerStatus} · 实例 ${health.workerInstance} · pid ${health.workerPid} · 启动于 ${health.workerStartedAt}`);
    check('事件订阅数为 6', health.eventSubscriptions === EVENTS, `${health.eventSubscriptions}`);
    const alive = workersAlive(health.workerPid);
    check('只有一个 worker', alive.length === 1 && alive[0] === health.workerInstance, `日志里未停止的实例：${alive.join(', ') || '（日志里没有）'}`);
    const bad = health.snapshotsConsistent.filter(x => !x.ok);
    check('快照与 JSONL 一致', bad.length === 0, `${health.snapshotsConsistent.length} 个房间${bad.length ? `，不一致：${bad.map(x => `${x.roomId.slice(0, 8)} jsonl=${x.jsonlSeq} snapshot=${x.snapshotSeq}`).join('；')}` : ''}`);
    check('房间记录全部可读', health.roomLoadErrors.length === 0, health.roomLoadErrors.map(e => `${e.roomId.slice(0, 8)}：${e.error}`).join('；'));
    check('能力表加载通过', health.capabilitiesError === null, health.capabilitiesError ?? '');
    check('总控恢复完成', health.controller?.ready === true, health.controller?.text ?? '没有总控健康状态');
    const command = path.join(PASEO_HOME, 'discussion-room', 'bin', 'room-line.cmd');
    const launcher = fs.existsSync(command) ? fs.readFileSync(command,'utf8') : '';
    const script = /node "([^"]+room-line\.mjs)" --home "%ROOM_LINE_HOME%"/.exec(launcher)?.[1];
    check('派活命令通道已生成', Boolean(script && fs.existsSync(script) && launcher.includes('%~dp0')), command);
    for (const [id, t] of Object.entries(health.templates)) check(`模板 ${id} 加载通过`, t.ok, t.error ?? '');
  } finally {
    await raw.close();
  }
  const seconds = (Date.now() - started) / 1000;
  check('1 分钟内出结果', seconds < 60, `${seconds.toFixed(1)} 秒`);
}

// ------------------------------------------------------------------ live

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(4, 12);
const shortName = `${TEST_MARK}-sm${stamp}`;

async function view(raw, roomId) {
  const { view: v, error } = await rpc(raw, 'room.get', { roomId });
  if (!v) throw new Error(error ?? '房间不存在');
  return v;
}

async function act(raw, roomId, action, payload = {}) {
  const v = await view(raw, roomId);
  const r = await rpc(raw, 'room.act', { requestId: requestId(), roomId, action, payload, baseSeq: v.controlSeq });
  if (!r.ok) throw new Error(`${action}：${r.error}`);
  return r;
}

async function waitFor(raw, roomId, label, predicate, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await view(raw, roomId);
    if (predicate(v)) return v;
    if (Date.now() > deadline) throw new Error(`等待超时：${label}（${v.status.label}）`);
    await sleep(2000);
  }
}

const BUSY = ['running', 'permission', 'queued', 'unknown_delivery'];
const roomIdle = v => !v.participants.some(p => BUSY.includes(p.status)) && !(v.recorder && BUSY.includes(v.recorder.status)) && !v.summary.compacting && !v.composer.waitingBatch;
const blocked = v => v.banners.some(b => b.tone === 'block');
const events = v => fs.readFileSync(path.join(v.recordDir, 'room.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));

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

// Declines plan exits and questions of this room's own sessions, as the host would in the native page;
// approves once the other requests of its dispatch sessions (titles 「派活 N · 执行 / 验收」) unless DANGER.
const approvals = [];
function startHostStandIn(api, agentIds) {
  let stopped = false;
  const answered = new Set();
  const loop = (async () => {
    while (!stopped) {
      try {
        const page = await api.agents.list({ page: { limit: 200 } });
        for (const { agent } of page.entries) {
          if (!agentIds().includes(agent.id) || !String(agent.title ?? '').includes(TEST_MARK)) continue;
          for (const p of agent.pendingPermissions ?? []) {
            if (answered.has(p.id)) continue;
            const question = /AskUserQuestion|ExitPlanMode/i.test(`${p.title ?? ''} ${p.name}`) || ['question', 'plan'].includes(p.kind);
            const dispatchSession = /派活 \d+ · (执行|验收)/.test(String(agent.title));
            if (!question && !dispatchSession) continue;
            const command = commandOf(p);
            const allow = !question && !(command && DANGER.test(command));
            const pick = (p.actions ?? []).find(a => (allow ? a.behavior === 'allow' && !/always|session/i.test(`${a.id} ${a.label ?? ''}`) : a.behavior === 'deny'));
            await api.agents.ref(agent.id).respondToPermission({ requestId: p.id, response: allow ? { behavior: 'allow', ...(pick ? { selectedActionId: pick.id } : {}) } : { behavior: 'deny', message: 'smoke host: declined', ...(pick ? { selectedActionId: pick.id } : {}) } });
            answered.add(p.id);
            if (allow) approvals.push({ agentId: agent.id, title: String(agent.title), command });
            note(`主持人替身：${allow ? '批准' : '拒绝'}了 ${String(agent.title).split(' · [')[0]} 的 ${p.name}${command ? `（${command.replace(/\s+/g, ' ').slice(0, 60)}）` : ''}`);
          }
        }
      } catch { /* daemon restarting */ }
      await sleep(2500);
    }
  })();
  return async () => { stopped = true; await loop; };
}

function runningOthers() {
  return paseoJson(['ls', '-a', '-g']).filter(a => a.status === 'running' && !String(a.name ?? '').includes(TEST_MARK));
}

async function reconnect(clientId, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try { return await connect(clientId); }
    catch { if (Date.now() > deadline) throw new Error('守护进程重启后连不上'); await sleep(3000); }
  }
}

function daemonLogOffset() { return fs.statSync(path.join(PASEO_HOME, 'daemon.log')).size; }
function daemonLogSince(offset) {
  const file = path.join(PASEO_HOME, 'daemon.log');
  const size = fs.statSync(file).size;
  const start = size < offset ? 0 : offset;
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(size - start);
  fs.readSync(fd, buffer, 0, buffer.length, start);
  fs.closeSync(fd);
  return buffer.toString('utf8').split('\n').filter(l => l.startsWith('{')).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

async function live() {
  const dir = value('--dir', `D:\\work\\_room-test\\smoke-${stamp}`);
  // Accept either slash (L6); the test root itself stays fixed.
  const ownedWork = process.env.ROOM_TEST_WORK && path.resolve(process.env.ROOM_TEST_WORK);
  const underOwned = ownedWork && path.resolve(dir).startsWith(ownedWork + path.sep) && path.resolve(PASEO_HOME).includes(`${path.sep}room-0.11-test${path.sep}`);
  if (!/[\\/]_room-test([\\/]|$)/i.test(dir) && !underOwned) throw new Error('live 只在测试工作目录下建测试目录');
  fs.mkdirSync(dir, { recursive: true });
  let raw = await connect(`${TEST_MARK}-smoke-live`);
  let api = createPaseoApi(raw);
  let roomId = null;
  let agentIds = [];
  const ledger = underOwned ? {kind:'live',dir,roomId:null,agentIds:[],workspaceIds:[],models:modelPicks,cleaned:false} : null;
  const saveLedger = () => { if(ledger&&roomId)fs.writeFileSync(path.join(path.dirname(PASEO_HOME),'evidence',`live-${roomId}.json`),JSON.stringify(ledger,null,2)+'\n'); };
  const ids = () => agentIds;
  let stopHost = startHostStandIn(api, ids);
  const remember = v => {
    agentIds = [...new Set([...agentIds, ...v.participants.map(p => p.agentId), v.recorder?.agentId, ...(v.executors ?? []).map(p => p.agentId), ...events(v).filter(e=>e.event==='participant_created').map(e=>e.agent_id)].filter(Boolean))];
    if(ledger){ledger.roomId=roomId;ledger.agentIds=agentIds;saveLedger();}
  };
  const say = async (to, text, extra = {}) => {
    // 0.9 (R233): `to` null names nobody — the room sends to its current target.
    const r = await act(raw, roomId, 'say', { ...(to ? { to } : {}), text, mode: 'auto', ...extra });
    const v = await waitFor(raw, roomId, `回答 seq ${r.seq}`, x => roomIdle(x) || blocked(x), 600_000);
    remember(v);
    if (blocked(v)) throw new Error(`房间停下：${v.banners.find(b => b.tone === 'block').title}`);
    const host = v.timeline.filter(i => i.type === 'host' && i.seq <= r.seq).at(-1);
    return { seq: host.seq, batchId: host.batch.id, to: host.to, v };
  };
  const packageFor = (v, batchId, pid) => events(v).filter(e => e.event === 'dispatch_queued' && e.batch_id === batchId && e.participant_id === pid && e.kind === 'say').at(-1);
  try {
    // 1. Room (0.7 R116): Claude Plan and Codex Default only; the recorder defaults to Claude Plan.
    //    0.8 (R209): the Codex participant is created with an explicit thinking strength taken
    //    from its live model list — exercising room.models + the creation-time list check.
    const codexModels = await rpc(raw, 'room.models', { provider: 'codex' });
    const codexModel = codexModels.models.find(m => m.id === codexModels.defaultModel) ?? codexModels.models[0] ?? null;
    const codexThinking = codexModel?.defaultThinking ?? codexModel?.thinking[0]?.id ?? null;
    const overrides = modelPicks ? {claude:resolveModel(await rpc(raw,'room.models',{provider:'claude'}),modelPicks.claude),codex:resolveModel(codexModels,modelPicks.codex)} : null;
    const selectedThinking = overrides?.codex.thinking ?? codexThinking;
    if (!check('取到 Codex 模型清单', Boolean(codexModel && codexThinking), `${codexModels.models.length} 个模型${codexModels.error ? ` · ${codexModels.error}` : ''}`)) return;
    const created = await rpc(raw, 'room.create', { requestId: requestId(), spec: {
      template: 'room', shortName, projectDir: dir,
      participants: [{ provider: 'claude', model: null, mode: 'plan', ...(overrides?.claude ?? {}) }, { provider: 'codex', model: null, mode: 'auto', thinking: codexThinking, ...(overrides?.codex ?? {}) }],
      ...(overrides ? {recorder:{provider:'claude',mode:'plan',...overrides.claude}} : {}),
    } });
    if (!check('建房间（Codex 指定思考强度）', created.ok, created.ok ? `${shortName} · ${created.roomId} · codex 思考 ${selectedThinking}` : created.error)) return;
    roomId = created.roomId;
    if(ledger){ledger.roomId=roomId;saveLedger();}
    // 0.9: the topic goes to everyone and is no longer pinned (R237); each session's first package
    // carries the opening once (R231), with the rules in the system prompt for Claude and Codex (R239).
    const TOPIC = '体检：请只用一句话回答，给一个测试文件起名字。';
    await act(raw, roomId, 'start', { text: TOPIC, to: 'all' });
    let v = await waitFor(raw, roomId, '出题收齐', x => roomIdle(x) || blocked(x), 600_000);
    remember(v);
    const [claude, codex] = v.participants;
    const topic = v.timeline.find(i => i.type === 'host');
    check('出题：两家都回答，题目不再自动钉住', topic.batch.recipients.every(r => r.reply) && !topic.pinned && v.pins.length === 0, topic.batch.recipients.map(r => `${r.participantId} ${r.phase}`).join(' · '));
    const codexCreated = events(v).find(e => e.event === 'participant_created' && e.participant_id === codex.id);
    check('Codex 会话按指定强度创建', codexCreated?.thinking === selectedThinking, `participant_created.thinking=${codexCreated?.thinking ?? '无'}`);
    const openings = [claude, codex].map(p => ({ p, pkg: packageFor(v, topic.batch.id, p.id), made: events(v).find(e => e.event === 'participant_created' && e.participant_id === p.id) }));
    check('第一包带开场信息，守则在系统提示词里', openings.every(o => o.pkg?.context?.intro?.rules === false && Boolean(o.made?.system_prompt?.version) && o.pkg.text.endsWith(`【主持人】${TOPIC}`) && !o.pkg.text.includes('【讨论室守则】')),
      openings.map(o => `${o.p.id} intro=${JSON.stringify(o.pkg?.context?.intro ?? null)} system_prompt=${o.made?.system_prompt?.version ?? '无'}`).join(' · '));

    // 2. Claude becomes the current target; a message that names nobody goes to it, and the package
    //    is exactly what the host typed.
    await act(raw, roomId, 'set_target', { target: claude.id });
    const ASK = '体检：请只用一句话说说这个名字的缺点。';
    let asked = await say(null, ASK);
    const toClaude = packageFor(asked.v, asked.batchId, claude.id);
    check('设 Claude 为当前对象后发一句：只发给它，包逐字等于输入', asked.v.target.id === claude.id && JSON.stringify(asked.to) === JSON.stringify([claude.id]) && toClaude?.text === ASK && !packageFor(asked.v, asked.batchId, codex.id),
      `收件人 ${asked.to.join(',')} · 包 ${toClaude?.text.length ?? '无'} 字 / 输入 ${ASK.length} 字`);
    const codexLag = asked.v.participants.find(p => p.id === codex.id).thread;
    check('看到哪了：Codex 落后 1 轮', codexLag.lagRounds === 1 && asked.v.sendBars.consult[codex.id]?.kind === 'fill', `落后 ${codexLag.lagRounds} 轮 ${codexLag.lagChars} 字 · 问问 Codex 的条：${asked.v.sendBars.consult[codex.id]?.kind ?? '无'}`);
    const claudeReply = asked.v.timeline.find(i => i.type === 'reply' && i.seq > asked.seq && i.reply.participantId === claude.id)?.seq;

    // 3. Ask Codex (问问另一家 · 补齐背景): it catches up on the exchange with Claude, whole; the target stays Claude.
    const CONSULT = '体检：请只用一句话评价参与者甲的说法。';
    asked = await say([codex.id], CONSULT, { consult: true, fill: 'fill' });
    const toCodex = packageFor(asked.v, asked.batchId, codex.id);
    const consultItem = asked.v.timeline.find(i => i.type === 'host' && i.seq === asked.seq);
    check('问问 Codex（补齐背景）：补齐了与 Claude 的一问一答，当前对象不变', Boolean(toCodex) && toCodex.text.startsWith(FILL_HEAD) && toCodex.text.endsWith(`【主持人】${CONSULT}`) && toCodex.context.raw.some(x => x.seq === claudeReply) && asked.v.target.id === claude.id && consultItem?.tag === '请教 · 补齐了 1 轮',
      `原文 seq ${toCodex?.context.raw.map(x => x.seq).join('、') ?? '无'} · 标签 ${consultItem?.tag ?? '无'} · 当前对象 ${asked.v.target.id}`);
    const consultReply = asked.v.timeline.find(i => i.type === 'reply' && i.seq > asked.seq && i.reply.participantId === codex.id)?.seq;
    const consultSeq = asked.seq;

    // 4. The next message goes back to Claude by itself and brings the consult Q&A along.
    const BACK = '体检：请只用一句话回应参与者乙的意见。';
    check('发送前出附带条', asked.v.sendBars.main.kind === 'attach', `条：${asked.v.sendBars.main.kind ?? '无'}`);
    asked = await say(null, BACK);
    const back = packageFor(asked.v, asked.batchId, claude.id);
    check('下一条回到 Claude，附带请教的问答', JSON.stringify(asked.to) === JSON.stringify([claude.id]) && Boolean(back) && back.text.startsWith(ATTACH_HEAD) && back.text.endsWith(`【主持人】${BACK}`) && [consultSeq, consultReply].every(s => back.context.raw.some(x => x.seq === s)),
      `收件人 ${asked.to.join(',')} · 原文 seq ${back?.context.raw.map(x => x.seq).join('、') ?? '无'}`);

    // 4b (0.8 R203): change Claude's thinking mid-discussion — intent lands as
    // participant_config_changed, the next question aligns first (participant_config_applied
    // before its dispatch), and the answer still arrives.
    {
      v = await view(raw, roomId);
      const claudeCfg = v.participants.find(p => p.id === claude.id).config;
      const claudeModels = await rpc(raw, 'room.models', { provider: 'claude' });
      const claudeModel = claudeModels.models.find(m => m.id === (claudeCfg.model ?? claudeModels.defaultModel)) ?? claudeModels.models[0];
      const nextThinking = overrides ? claudeCfg.thinking : claudeModel?.thinking.find(t => t.id !== (claudeCfg.thinking ?? claudeModel.defaultThinking))?.id ?? claudeModel?.defaultThinking ?? null;
      const nextMode = overrides ? 'acceptEdits' : claudeCfg.mode;
      if (overrides) console.log('思考强度切换：离线覆盖（模型覆盖模式）');
      if (!check(overrides ? '取到 Haiku，改权限配置' : '取到 Claude 模型清单，有可换的强度', overrides ? Boolean(claudeModel && nextMode !== claudeCfg.mode) : Boolean(claudeModel && nextThinking && nextThinking !== claudeCfg.thinking), `${claudeModels.models.length} 个模型${claudeModels.error ? ` · ${claudeModels.error}` : ''}`)) return;
      await act(raw, roomId, 'participant_config', { participant_id: claude.id, model: claudeCfg.model, thinking: nextThinking, mode: nextMode, expect: { model: claudeCfg.model, thinking: claudeCfg.thinking, mode: claudeCfg.mode } });
      asked = await say([claude.id], '体检：请只回复一个词：收到。');
      const applied = events(asked.v).filter(e => e.event === 'participant_config_applied' && e.participant_id === claude.id).at(-1);
      check(overrides ? '改 Haiku 权限：下一问前应用 applied' : '改思考强度：下一问前应用 applied', applied?.thinking === nextThinking && applied?.mode === nextMode, `applied.thinking=${applied?.thinking ?? '无'} · mode=${applied?.mode ?? '无'}`);
      check('改配置后照常回答', asked.v.timeline.some(i => i.type === 'reply' && i.seq > asked.seq && i.reply.participantId === claude.id), '');
    }

    // 5. Daemon restart and a question after it.
    if (has('--with-restart')) {
      let others = runningOthers();
      const waitUntil = Date.now() + 15 * 60_000;
      while (others.length && Date.now() < waitUntil) { note(`有 ${others.length} 个非测试会话在运行，等它们结束再重启`); await sleep(30_000); others = runningOthers(); }
      if (!check('重启前没有非测试会话在运行', others.length === 0, others.map(o => o.name).join('、'))) return;
      const health = await rpc(raw, 'room.health', {});
      await stopHost();
      await raw.close();
      await restartTestDaemon();
      check('隔离测试守护进程已重启', true);
      raw = await reconnect(`${TEST_MARK}-smoke-live`);
      api = createPaseoApi(raw);
      stopHost = startHostStandIn(api, ids);
      const deadline = Date.now() + 180_000;
      let h = null;
      while (Date.now() < deadline) {
        try { h = await rpc(raw, 'room.health', {}); if (h.workerStatus === 'connected' && h.workerInstance !== health.workerInstance) break; } catch { /* plugin loading */ }
        await sleep(3000);
      }
      check('重启后 worker 恢复', h?.workerStatus === 'connected' && h?.workerInstance !== health.workerInstance, `实例 ${health.workerInstance} → ${h?.workerInstance}`);
      asked = await say([claude.id], '体检：重启后请只回复一个词：好。');
      check('重启后提问得到回答', asked.v.timeline.some(i => i.type === 'reply' && i.seq > asked.seq && i.reply.participantId === claude.id));
    }

    // 5b. 0.10 (R404): 现在更新 — a summary written by a recorder session of its own, archived once written;
    //     the requirements are its system prompt, not in the package.
    const RECORDER_RULE = '你是这个讨论室的记录员';
    const recorderSessions = () => events(v).filter(e => e.event === 'participant_created' && e.participant_id === 'recorder');
    const archivedBy = (reason, agentId) => events(v).find(e => e.event === 'sessions_archived' && e.reason === reason && e.agent_ids.includes(agentId));
    {
      await act(raw, roomId, 'summary_update');
      v = await waitFor(raw, roomId, '记录员写摘要', x => (Boolean(x.summary.current) && !x.summary.compacting) || blocked(x), 900_000);
      remember(v);
      const made = recorderSessions().at(-1);
      const pkg = events(v).filter(e => e.event === 'dispatch_queued' && e.participant_id === 'recorder').at(-1);
      check('现在更新：记录员新开一个会话写摘要，要求在系统提示词里', Boolean(v.summary.current) && made?.reason === 'one_shot' && Boolean(made?.system_prompt?.version) && Boolean(pkg) && !pkg.text.includes(RECORDER_RULE),
        `摘要第 ${v.summary.current?.revision ?? '无'} 版 · reason=${made?.reason ?? '无'} · system_prompt=${made?.system_prompt?.version ?? '无'} · 包 ${pkg?.text.length ?? '无'} 字`);
      const deadline = Date.now() + 60_000;
      while (!archivedBy('recorder_done', made?.agent_id) && Date.now() < deadline) { await sleep(2000); v = await view(raw, roomId); }
      check('写完就归档这个记录员会话', Boolean(archivedBy('recorder_done', made?.agent_id)), made?.agent_id ?? '没有记录员会话');
    }

    // 6. Task dispatch (0.10): a constraint pinned, no writer, executor codex:auto, the default verifier —
    //    a Claude session of its own in default mode (the stand-in approves its commands). The executor
    //    changes one character of relay-test.txt; verification runs and closes the task by itself; the
    //    verifier's session is archived. Then the same executor session again, with a new constraint.
    if (!has('--skip-task')) {
      const testFile = path.join(dir, 'relay-test.txt');
      fs.writeFileSync(testFile, 'a');
      const EXEC_RULE = '唯一需求来源';
      const VERIFY_RULE = '独立重跑能验证交付的用例';
      const CONS = '体检约束：只改 relay-test.txt 这一个文件。';
      const CONS2 = '体检约束：不要新建任何文件。';
      const pinCc = async text => {
        const r = await act(raw, roomId, 'cc', { to: [claude.id], text });
        await act(raw, roomId, 'pin', { seq: r.seq });
        return waitFor(raw, roomId, '抄送送达', x => roomIdle(x) || blocked(x), 600_000);
      };
      v = await pinCc(CONS);
      const taskOf = x => (x.tasks ?? []).at(-1);
      const runTask = async text => {
        await act(raw, roomId, 'task_start', { executor: { provider: 'codex', model: null, mode: 'auto', ...(overrides?.codex ?? {}) }, text });
        v = await waitFor(raw, roomId, '派活：执行与验收', x => {
          // In override mode the stand-in learns each newly created session before
          // deciding whether the flow stopped. An ordinary permission request is
          // handled by this test host, not by the product or a closed-session read.
          if(overrides)remember(x);
          return Boolean(taskOf(x)?.closedLabel) || (blocked(x) && (!overrides || x.banners.some(b=>b.tone==='block'&&!b.key.startsWith('perm-'))));
        }, 1_800_000);
        remember(v);
        const task = taskOf(v);
        const evs = events(v);
        const step = kind => evs.filter(e => e.event === 'dispatch_queued' && e.relay_id === task.id && e.relay_step === kind).at(-1);
        const started = evs.find(e => e.event === 'relay_started' && e.relay_id === task.id);
        const verifierMade = evs.find(e => e.event === 'participant_created' && e.participant_id === started?.verifier);
        const verifyDone = step('verify') ? evs.find(e => e.event === 'turn_completed' && e.messageId === step('verify').messageId) : null;
        // The archive is the worker's next tick after relay_closed.
        const deadline = Date.now() + 60_000;
        while (!archivedBy('relay_done', verifierMade?.agent_id) && Date.now() < deadline) { await sleep(2000); v = await view(raw, roomId); }
        return { task, evs, started, verifierMade, execute: step('execute'), verify: step('verify'), verifyDone, closed: evs.filter(e => e.event === 'relay_closed' && e.relay_id === task.id).at(-1) };
      };
      const content = () => (fs.existsSync(testFile) ? fs.readFileSync(testFile, 'utf8').trim() : '（文件不见了）');

      const t1 = await runTask('体检：把项目目录里 relay-test.txt 的内容从 a 改成 b（只改这一个字符，不做其他改动）。验收标准只有一条：文件内容是 b。');
      check('派活 1：flow:task，没有写单人，验收方新开 Claude 会话（default 模式，要求在系统提示词里）',
        t1.started?.flow === 'task' && t1.started.writer === null && t1.started.verifier_session === 'fresh' && t1.started.verifier_spec?.provider === 'claude' && t1.verifierMade?.mode === 'default' && Boolean(t1.verifierMade?.system_prompt?.version),
        `${t1.task.line} · 验收方 ${t1.started?.verifier ?? '无'} ${t1.verifierMade?.provider ?? ''}/${t1.verifierMade?.mode ?? ''}`);
      const approved = approvals.filter(x => x.agentId === t1.verifierMade?.agent_id).length;
      note(`验收方的命令由主持人替身批准了 ${approved} 次`);
      check('派活 1 执行包：约束一次、没有讨论内容、没有开场题目、执行要求不在包里', Boolean(t1.execute) && t1.execute.text.split(CONS).length === 2 && !t1.execute.text.includes('参与者乙') && !t1.execute.text.includes('体检：请只用一句话') && !t1.execute.text.includes('给一个测试文件起名字') && !t1.execute.text.includes(EXEC_RULE),
        t1.execute ? `${t1.execute.text.length} 字` : '没有执行派活');
      check('派活 1 验收包：约束在、开场题目不在、验收要求不在包里', Boolean(t1.verify) && t1.verify.text.includes(CONS) && !t1.verify.text.includes('给一个测试文件起名字') && !t1.verify.text.includes(VERIFY_RULE), t1.verify ? `${t1.verify.text.length} 字` : '没有验收派发');
      check('派活 1：执行方只改了一个字符', content() === 'b', `relay-test.txt 现在是「${content().slice(0, 10)}」`);
      check('派活 1 自动关闭：completed，验收读得出，报告写了是否重跑用例', t1.closed?.outcome === 'completed' && t1.closed?.verdict?.passed === true && Boolean(t1.task.sections.verify.headline) && Boolean(t1.task.sections.verify.reran),
        `${t1.task.line} · ${JSON.stringify(t1.closed?.verdict ?? null)} · 重跑：${t1.task.sections.verify.reran?.text ?? '没写'}`);
      check('派活 1：锁已释放，改动含测试文件，closed 节点在', t1.evs.some(e => e.event === 'lock_released' && e.relay_id === t1.task.id) && (t1.task.sections.files.changes ?? []).some(c => c.path.endsWith('relay-test.txt')) && t1.evs.some(e => e.event === 'relay_node' && e.node === 'closed' && e.relay_id === t1.task.id),
        (t1.task.sections.files.changes ?? []).map(c => `${c.change} ${c.path}`).join('、'));
      check('派活 1 结束后验收方会话已归档（relay_done）', Boolean(archivedBy('relay_done', t1.verifierMade?.agent_id)), t1.verifierMade?.agent_id ?? '没有验收方会话');

      v = await pinCc(CONS2);
      const t2 = await runTask('体检：把项目目录里 relay-test.txt 的内容从 b 改成 c（只改这一个字符，不做其他改动）。验收标准只有一条：文件内容是 c。');
      check('派活 2 沿用派活 1 的执行方会话', t2.started?.executor?.reused_from === t1.task.id && t2.execute?.participant_id === t1.execute?.participant_id, `reused_from=${t2.started?.executor?.reused_from ?? '无'}`);
      check('派活 2 执行包：没有执行要求、没有没变的约束，新约束只出现一次', Boolean(t2.execute) && !t2.execute.text.includes(EXEC_RULE) && !t2.execute.context?.role_rules && !t2.execute.text.includes(CONS) && t2.execute.text.split(CONS2).length === 2,
        t2.execute ? `${t2.execute.text.length} 字（派活 1 是 ${t1.execute?.text.length ?? '—'} 字）` : '没有执行派活');
      check('派活 2：又新开一个验收会话，结束后归档', t2.verifierMade && t2.verifierMade.agent_id !== t1.verifierMade?.agent_id && Boolean(archivedBy('relay_done', t2.verifierMade.agent_id)), `${t2.started?.verifier ?? '无'} · ${t2.verifierMade?.agent_id ?? '无'}`);
      check('派活 2：completed，文件是 c', t2.closed?.outcome === 'completed' && t2.closed?.verdict?.passed === true && content() === 'c', `${t2.task.line} · relay-test.txt 现在是「${content().slice(0, 10)}」`);
    }

    // 7. Finish with a final summary: a second recorder session writes it (R404); the conclusion is written.
    const recordersBefore = recorderSessions().length;
    await act(raw, roomId, 'finish', { note: '体检结束', final_summary: true });
    v = await waitFor(raw, roomId, '房间结束', x => Boolean(x.closed), 900_000);
    remember(v);
    const recs = recorderSessions();
    check('结束时的最后摘要又新开一个记录员会话', recs.length === recordersBefore + 1 && new Set(recs.map(e => e.agent_id)).size === recs.length && recs.every(e => e.reason === 'one_shot'),
      `记录员会话 ${recs.length} 个：${recs.map(e => e.agent_id.slice(0, 8)).join('、')}`);
    const conclusion = path.join(v.recordDir, '结论.md');
    const md = fs.existsSync(conclusion) ? fs.readFileSync(conclusion, 'utf8') : '';
    check('结束：写出结论文件', ['## 结语', '## 参与者', '## 早先对话摘要', ...(has('--skip-task') ? [] : ['## 实施', '### 派活 1 · 已完成', '### 派活 2 · 已完成'])].every(h => md.includes(h)), conclusion);

    // 0.8 (R206): the default close archives every session the room drove; 0.10 (R403/R404): a recorder
    // or verifier session already archived when its job ended stays archived — together they cover all.
    // cleanup deletes them below (先归档、校验，再由脚本删除).
    await sleep(3000);
    v = await view(raw, roomId);
    const archivedEvents = events(v).filter(e => e.event === 'sessions_archived');
    const wanted = new Set([...agentIds, ...recs.map(e => e.agent_id)]);
    const covered = new Set(archivedEvents.flatMap(e => e.agent_ids));
    check('结束默认归档：sessions_archived 落定，连同用完就归档的会话覆盖全部', archivedEvents.some(e => e.reason === 'room_closed') && [...wanted].every(id => covered.has(id)), `${[...wanted].filter(id => covered.has(id)).length}/${wanted.size} 个会话 · ${archivedEvents.map(e => e.reason).join('、')}`);
    const listed = await api.agents.list({ filter: { includeArchived: true }, page: { limit: 200 } });
    const ours = listed.entries.filter(({ agent }) => agent && wanted.has(agent.id));
    check('结束默认归档：Paseo 侧全部已归档', ours.length === wanted.size && ours.every(({ agent }) => agent.archivedAt != null), `${ours.filter(({ agent }) => agent.archivedAt != null).length}/${wanted.size}`);

    const validate = spawnSync(process.execPath, [path.join(HERE, 'validate-record.mjs'), path.join(v.recordDir, 'room.jsonl')], { encoding: 'utf8' });
    check('记录校验通过', validate.status === 0, (validate.stdout || validate.stderr).trim().split('\n').at(-1));
    if(overrides) {
      const made=events(v).filter(e=>e.event==='participant_created');
      check('模型覆盖显式用于全部会话（含记录员、执行与验收）',made.every(e=>overrides[e.provider]&&e.model===overrides[e.provider].model&&(e.thinking??null)===overrides[e.provider].thinking),`${made.length} 个会话`);
    }
  } catch (error) {
    check('live 流程', false, error instanceof Error ? error.message : String(error));
  } finally {
    await stopHost();
    if (roomId && !has('--keep')) {
      try {
        const v = await view(raw, roomId);
        if (!v.closed) await act(raw, roomId, 'abandon').catch(() => {});
        const all = new Set([...agentIds, ...v.participants.map(p => p.agentId), v.recorder?.agentId, ...(v.executors ?? []).flatMap(p => [p.agentId]), ...events(v).filter(e => e.event === 'participant_created' || e.event === 'participant_rebuilt').map(e => e.agent_id ?? e.old_agent_id)].filter(Boolean));
        const page = ledger ? await api.agents.list({filter:{includeArchived:true},page:{limit:200}}) : null;
        if(ledger){ledger.agentIds=[...all];ledger.workspaceIds=[...new Set(page.entries.filter(e=>all.has(e.agent.id)).map(e=>e.agent.workspaceId).filter(Boolean))];saveLedger();}
        for (const id of all) paseo(['delete', id]);
        const left = paseoJson(['ls', '-a', '-g']).filter(a => all.has(a.id));
        check('测试会话已删除', left.length === 0, `${all.size} 个会话${left.length ? `，还剩 ${left.length}` : ''}`);
        if(ledger) {
          for(const workspaceId of ledger.workspaceIds) {
            if(page.entries.some(e=>e.agent.workspaceId===workspaceId&&!all.has(e.agent.id)))throw Error('测试工作区含非本次会话，未归档');
            const workspace=await api.workspaces.ref(workspaceId).refresh();
            if(!workspace||fs.realpathSync(workspace.workspaceDirectory)!==fs.realpathSync(dir))throw Error('测试工作区目录不符，未归档');
            await api.workspaces.ref(workspaceId).archive();
          }
          ledger.cleaned=left.length===0;ledger.checks=results.map(r=>({name:r.name,passed:r.ok}));saveLedger();
          check('本次创建的工作区已归档',true,`${ledger.workspaceIds.length} 个工作区`);
        }
      } catch (error) {
        check('清理测试会话', false, error instanceof Error ? error.message : String(error));
      }
    }
    await raw.close();
  }
}

try {
  if (mode === 'quick') await quick();
  else if (mode === 'live') await live();
  else if (mode === 'controller') await controllerSmoke({check,withRestart:has('--with-restart'),root:value('--root'),port:value('--port')});
  else { console.error('用法：node tools/smoke.mjs quick | live | controller [--expect-host host:port] [--root <test-root>] [--port <daemon-port>] [--models claude=haiku,codex=gpt-6.1-sol:low] [--with-restart] [--skip-task] [--dir <dir>] [--keep]'); process.exit(2); }
} catch (error) {
  check(mode, false, error instanceof Error ? error.message : String(error));
}
const failed = results.filter(r => !r.ok).length;
console.log(`\n${failed ? 'FAILED' : 'OK'}  ${results.length - failed}/${results.length} 项通过`);
process.exit(failed ? 1 : 0);
