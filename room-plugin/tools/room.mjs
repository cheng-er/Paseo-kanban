#!/usr/bin/env node
// Command line for the discussion room (R44). It calls the same plugin RPCs as the page,
// through the local daemon, so a room keeps going with the browser closed. A room is named
// by its id or its short name.
//
//   node tools/room.mjs new --project <dir> --name <short> --participant claude:plan[:model[:thinking]] --participant codex:auto
//        [--participants claude:plan,kimi:default]（旧写法） [--recorder grok] [--text 第一句话] [--to all|p1,p2]
//        [--context catchup_chars=300] [--guards ask_limit=3] [--default-mode none] [--record-dir <dir>] [--no-wait]
//   node tools/room.mjs target <room> <participant|all>
//   node tools/room.mjs ask <room> "文本" [--to p1,p2|all] [--fill | --blind | --quote 12,15 | --none] [--no-wait]
//   node tools/room.mjs ask <room> "文本" --consult <participant> --fill|--blind [--no-wait]
//   node tools/room.mjs withhold <room> <participant> <seq...>
//   node tools/room.mjs regive <room> <participant>          （下一包重给这位参与者开场信息：房间信息与全部约束）
//   node tools/room.mjs show <room>
//   node tools/room.mjs say <room> --to p1,p2|all --text … [--quote 12,15 | --none] [--no-wait]
//   node tools/room.mjs cc <room> --to p1|all --text …
//   node tools/room.mjs config <room> <participant|recorder> [--model x|default] [--thinking y|default] [--mode z]
//   node tools/room.mjs pin <room> <seq>
//   node tools/room.mjs unpin <room> <pin-id|seq>
//   node tools/room.mjs replace-pin <room> <seq> --pin <pin-id|seq>
//   node tools/room.mjs focus <room> --text … | --clear
//   node tools/room.mjs final <room> <reply seq> [--unmark]
//   node tools/room.mjs summary <room> [--update | --correct --note … --file <text file> | --write --file … | --retry | --skip]
//   node tools/room.mjs raise <room> --guard ask_limit|token_budget|context_swap_tokens --to N --note …
//   node tools/room.mjs withdraw <room> <batch_id>
//   node tools/room.mjs finish <room> --note … [--final-summary] [--end-relay] [--sessions archive|keep]
//   node tools/room.mjs export-conclusion <room>
//   node tools/room.mjs task <room> --executor provider[:model[:mode]] --text … [--thinking y] [--writer p1] [--verifier p2] [--quote 12,15] [--new-session] [--no-wait]
//   node tools/room.mjs task interrupt <room>
//   node tools/room.mjs task packages <room> [--text]
//   node tools/room.mjs relay packages <room> [--text]   （只读，查看 0.7 之前的旧接力）
//   node tools/room.mjs abandon <room> [--sessions archive|keep]
//   node tools/room.mjs reopen <room> [--note …]
//   node tools/room.mjs status <room>
//   node tools/room.mjs preview <room> --to … --text … [--quote … | --none]
//   node tools/room.mjs packages <room> <batch_id> [--text]
//   node tools/room.mjs act <room> <action> [--payload '{"json":1}']
//   node tools/room.mjs wait <room>
//   node tools/room.mjs export <room>
//   node tools/room.mjs list
//
// --participant（可重复）是 provider:mode[:model[:thinking]]；旧的 --participants 逗号串仍是
// provider[:mode] 或 provider:model:mode，recorder 同此旧写法。The task executor is
// provider[:model[:mode]]; a second part that is a mode of that provider in the capability table is read
// as the mode. It joins the room for the dispatch when no participant has its provider.
// `task` waits until the dispatch closes and prints the result. Commands that send
// something wait until the room is idle again or stops for the host (--no-wait returns at once).
// Output carries short excerpts, never whole replies (packages --text prints one package).
//
// 0.9 (R241): a participant is named by id (p1), alias (甲 / 参与者甲) or label (Claude). `ask`
// without --to goes to the current target (`target` sets it, `show` prints it with how far each
// participant is behind); `say` keeps 0.8's explicit --to, with all as its default.
import fs from 'node:fs';
import { connect, requestId, rpc, sleep } from './lib.mjs';
import { askPayload, configArgs, executorSpec, parseArgs, participantRef, participantSpec, regivePayload, sessionsArg, threadLines, withholdPayload } from './room-args.mjs';

const [command, ...rest] = process.argv.slice(2);
const args = parseArgs(rest);

const excerpt = (text, n = 60) => { const one = String(text ?? '').replace(/\s+/g, ' ').trim(); return one.length > n ? `${one.slice(0, n)}…` : one; };
const fmt = ms => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const list = raw => (raw === 'all' || raw === undefined ? 'all' : String(raw).split(',').map(s => s.trim()).filter(Boolean));
const seqs = raw => String(raw).split(',').map(Number).filter(n => Number.isInteger(n) && n > 0);

function entry(spec) {
  const parts = String(spec).split(':');
  if (parts.length === 1) return { provider: parts[0], model: null, mode: null };
  if (parts.length === 2) return { provider: parts[0], model: null, mode: parts[1] || null };
  return { provider: parts[0], model: parts[1] || null, mode: parts[2] || null };
}

function numbers(raw) {
  const out = {};
  for (const pair of String(raw ?? '').split(',').filter(Boolean)) {
    const [k, v] = pair.split('=');
    out[k.trim()] = v === 'true' ? true : v === 'false' ? false : Number(v);
  }
  return out;
}

const RELOADING = /plugin is not available|plugin .* not found|daemon client closed|not connected/i;

async function call(raw, method, input) {
  let last = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    try { return await rpc(raw, method, input); }
    catch (error) {
      last = error;
      if (!RELOADING.test(String(error?.message ?? error))) throw error;
      console.error(`插件暂时不可用，5 秒后重试（第 ${attempt + 1} 次）`);
      await sleep(5000);
    }
  }
  throw last;
}

async function resolve(raw, ref) {
  if (!ref) throw new Error('要指定房间（编号或短名）');
  if (/^[0-9a-f-]{36}$/i.test(ref)) { if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ref)) throw Error('房间编号不是有效 UUID，请复制房间记录中的编号'); return ref; }
  const { rooms } = await call(raw, 'room.list', {});
  const hits = rooms.filter(r => r.shortName === ref);
  if (hits.length !== 1) throw new Error(hits.length ? `短名 ${ref} 对应 ${hits.length} 个房间，请用编号` : `没有短名为 ${ref} 的房间`);
  return hits[0].roomId;
}

async function view(raw, roomId) {
  const { view: v, error } = await call(raw, 'room.get', { roomId });
  if (!v) throw new Error(error ?? '房间不存在');
  return v;
}

async function act(raw, roomId, action, payload = {}) {
  const r = await call(raw, 'room.act', { requestId: requestId(), roomId, action, payload, baseSeq: null });
  if (!r.ok) throw new Error(`${action}：${r.error}`);
  return r;
}

const busy = v => v.participants.some(p => ['running', 'permission', 'queued', 'unknown_delivery'].includes(p.status))
  || (v.executors ?? []).some(p => ['running', 'permission', 'queued', 'unknown_delivery'].includes(p.status))
  || (v.tasks ?? []).some(t => !t.closedLabel)
  || (v.recorder && ['running', 'permission', 'queued', 'unknown_delivery'].includes(v.recorder.status))
  || Boolean(v.summary?.compacting) || Boolean(v.composer?.waitingBatch);
const blocked = v => (v.banners ?? []).some(b => b.tone === 'block');

async function waitIdle(raw, roomId, timeoutMs = Number(args.timeout ?? 1800) * 1000) {
  const deadline = Date.now() + timeoutMs;
  await sleep(1500);
  for (;;) {
    const v = await view(raw, roomId);
    if (v.kind === 'legacy' || v.closed || blocked(v) || !busy(v)) return v;
    if (Date.now() > deadline) { console.error('等待超时，当前状态：'); return v; }
    await sleep(2000);
  }
}

function printStatus(v) {
  const out = [];
  if (v.kind === 'legacy') {
    out.push(`房间 ${v.shortName}（${v.templateName}，只读）${v.roomId}`, v.notice, `记录目录：${v.recordDir}`);
    console.log(out.join('\n'));
    return;
  }
  out.push(`房间 ${v.shortName} · ${v.projectName} · ${v.status.label}${v.closed ? `（${v.closed}）` : ''}`, `编号 ${v.roomId} · 记录目录 ${v.recordDir}`);
  if (v.conclusionExport?.ok) out.push(`结论已导出到 ${v.conclusionExport.path}`);
  else if (v.conclusionExport?.error) out.push(`结论没能导出到项目：${v.conclusionExport.error}`);
  if (v.focus) out.push(`当前焦点：${v.focus}`);
  if (v.target) out.push(`当前对象：${v.target.label}${v.target.id === 'all' ? '' : `（${v.target.id}）`}`);
  for (const p of [...v.participants, ...(v.recorder ? [v.recorder] : []), ...(v.executors ?? [])]) {
    // 0.8 (R208): the session's config rides the same line — 跟随默认 resolves through the view's
    // labels; a pending change and an unchecked one say so in place.
    const c = p.config;
    const cfgText = c ? ` · ${c.modelLabel === '跟随默认' && c.thinkingLabel === '跟随默认' ? '配置 跟随默认' : `配置 ${c.modelLabel} · 思考 ${c.thinkingLabel}`}${c.pendingNote ? `（${c.pendingNote}）` : ''}${c.unchecked ? ' · 未核对' : ''}` : '';
    out.push(`  ${p.id}${p.alias ? `（参与者${p.alias}）` : ''} ${p.label} · ${p.provider}/${p.modeLabel} · ${p.statusLabel}${cfgText} · 会话 ${p.agentId ?? '—'}${['running', 'permission'].includes(p.status) ? ` · 本轮 ${fmt(p.runMs)}` : ''}${p.blocker ? ` · ${p.blocker}` : ''}${p.id !== 'recorder' ? ` · ${v.participants.includes(p) && p.thread ? `落后 ${p.thread.lagRounds} 轮` : `未见 ${p.unseen.total} 条`}${p.summaryRevisionHeld ? ` · 持有摘要第 ${p.summaryRevisionHeld} 版` : ''}` : ''}`);
  }
  const s = v.summary;
  out.push(`摘要：${s.current ? `第 ${s.current.revision} 版 · 覆盖到 seq ${s.current.throughSeq} · ${s.current.author === 'host' ? '主持人' : '记录员'}${s.current.reason === 'correct' ? '更正' : ''}` : '无'}${s.compacting ? ` · 记录员更新中（到 seq ${s.compacting.toSeq}）` : ''}${s.holdersOld.length ? ` · 持有旧版：${s.holdersOld.join('、')}` : ''}`);
  const pins = v.pins.filter(x => x.status === 'active');
  out.push(`约束：${pins.length ? pins.map(x => `${x.id}(seq ${x.sourceSeq}) ${excerpt(x.text, 30)}`).join('；') : '无'}`);
  for (const t of v.tasks ?? []) {
    out.push(`${t.line}（${t.id}）· ${t.roles.writer ? `写说明 ${t.roles.writer} · ` : ''}执行 ${t.roles.executor}（${t.roles.executorSession}）· 验收 ${t.roles.verifier}${t.closedReason ? ` · ${t.closedReason}` : ''}`);
    if (t.sections.execute.lockHolder) out.push(`  等项目空闲：${t.sections.execute.lockHolder}`);
    if (t.sections.files.changes.length) out.push(`  改动：${t.sections.files.changes.map(c => `${c.change} ${c.path}`).join('、')}`);
    if (t.sections.verify.headline) out.push(`  验收：${t.sections.verify.headline}${t.sections.verify.duringText ? ` · ${t.sections.verify.duringText}` : ''}`);
  }
  for (const r of v.relays ?? []) out.push(`旧版接力 ${r.n}（${r.id}，只读）· ${r.line}`);
  const u = v.usage;
  out.push(`用量：提问 ${u.asks.used}/${u.asks.limit} · token ${u.tokens.reliable ? '' : '≈'}${u.tokens.total}/${u.tokens.limit} · 调用 参与者 ${u.calls.participants} / 记录员 ${u.calls.recorder} / 派活 ${u.calls.relay ?? 0}`);
  if (v.sessionNotice) out.push(`【提示】${v.sessionNotice}`);
  for (const b of v.banners) out.push(`${b.tone === 'block' ? '【待处理】' : '【提示】'}${b.title}：${b.text}${b.actions.length ? `（可做：${b.actions.map(a => a.id).join('、')}）` : ''}`);
  const recent = v.timeline.slice(-8);
  for (const item of recent) {
    if (item.type === 'host') out.push(`  #${item.seq} 主持人${item.kind === 'cc' ? '抄送' : ''} → ${item.to.join(',')}${item.tag ? `（${item.tag}）` : ''}${item.batch ? ` [${item.batch.id} ${item.batch.status} ${item.batch.mode}]` : ''}：${excerpt(item.text)}`);
    else if (item.type === 'reply') out.push(`  #${item.seq} ${item.reply.participantId}${item.reply.tag ? `（${item.reply.tag}）` : ''}${item.reply.final ? ` [最终版本 v${item.reply.final.version}]` : ''}：${excerpt(item.reply.text)}`);
    else if (item.type === 'native') out.push(`  #${item.seq} ${item.participantId}（${item.tag}）主持人：${excerpt(item.hostText, 30)} · 回答：${excerpt(item.replyText, 30)}`);
    else if (item.type === 'relay') { const t = (v.tasks ?? []).find(r => r.id === item.relayId); out.push(`  #${item.seq} · ${t ? `派活 ${t.n}` : `实施接力 ${(v.relays ?? []).find(r => r.id === item.relayId)?.n ?? item.relayId}`}`); }
    else out.push(`  #${item.seq} · ${item.text}`);
    if (item.type === 'host' && (item.batch?.recipients.length ?? 0) > 1) for (const r of item.batch.recipients) if (r.reply) out.push(`  #${r.reply.seq} ${r.participantId}${r.reply.final ? ` [最终版本 v${r.reply.final.version}]` : ''}：${excerpt(r.reply.text)}`);
  }
  console.log(out.join('\n'));
}

async function pinId(raw, roomId, ref) {
  if (String(ref).startsWith('pin-')) return String(ref);
  const v = await view(raw, roomId);
  const pin = v.pins.find(x => x.status === 'active' && x.sourceSeq === Number(ref));
  if (!pin) throw new Error(`seq ${ref} 没有有效的钉住`);
  return pin.id;
}

function sayPayload() {
  if (typeof args.text !== 'string') throw new Error('要 --text');
  const mode = args.quote ? 'quote' : args.none ? 'none' : 'auto';
  return { to: list(args.to), text: args.text, mode, ...(mode === 'quote' ? { quote_seqs: seqs(args.quote) } : {}) };
}

const raw = await connect();
try {
  const roomArg = () => resolve(raw, args._[0]);
  switch (command) {
    case 'new': {
      if (args.participant && args.participants) throw new Error('--participant 与 --participants 二选一');
      const participants = args.participant ? args.participant.map(participantSpec)
        : args.participants ? String(args.participants).split(',').map(entry) : null;
      if (!args.project || !args.name || !participants?.length) throw new Error('new 需要 --project、--name、--participant（可重复）或 --participants');
      const spec = {
        template: 'room', shortName: args.name, projectDir: args.project, recordDir: typeof args['record-dir'] === 'string' ? args['record-dir'] : null,
        participants,
        recorder: args.recorder ? entry(args.recorder) : null,
        ...(args.context ? { context: numbers(args.context) } : {}),
        ...(args.guards ? { guards: numbers(args.guards) } : {}),
        ...(args['default-mode'] ? { defaultMode: args['default-mode'] } : {}),
      };
      const created = await call(raw, 'room.create', { requestId: requestId(), spec });
      if (!created.ok) throw new Error(created.error);
      console.log(`已建房：${created.roomId}\n记录目录：${created.recordDir}`);
      if (typeof args.text === 'string') {
        await act(raw, created.roomId, 'start', { text: args.text, to: list(args.to) });
        printStatus(args['no-wait'] ? await view(raw, created.roomId) : await waitIdle(raw, created.roomId));
      }
      break;
    }
    case 'target': {
      const roomId = await roomArg();
      const v = await view(raw, roomId);
      await act(raw, roomId, 'set_target', { target: participantRef(v.participants, args._[1], { all: true }) });
      console.log(threadLines(await view(raw, roomId)).join('\n'));
      break;
    }
    case 'ask': {
      // 0.9 (R241): no --to → the current target; --consult asks one other participant.
      const roomId = await roomArg();
      const payload = askPayload(args, (await view(raw, roomId)).participants);
      const r = await act(raw, roomId, 'say', payload);
      console.log(`已写入 seq ${r.seq}`);
      printStatus(args['no-wait'] ? await view(raw, roomId) : await waitIdle(raw, roomId));
      break;
    }
    case 'withhold': {
      const roomId = await roomArg();
      await act(raw, roomId, 'withhold', withholdPayload(args, (await view(raw, roomId)).participants));
      console.log(threadLines(await view(raw, roomId)).join('\n'));
      break;
    }
    case 'regive': {
      // 0.10 (R407): the next package gives this participant its opening again.
      const roomId = await roomArg();
      await act(raw, roomId, 'regive_intro', regivePayload(args, (await view(raw, roomId)).participants));
      console.log(threadLines(await view(raw, roomId)).join('\n'));
      break;
    }
    case 'show': {
      const v = await view(raw, await roomArg());
      if (v.kind === 'legacy') { printStatus(v); break; }
      console.log(threadLines(v).join('\n'));
      break;
    }
    case 'say': {
      const roomId = await roomArg();
      const r = await act(raw, roomId, 'say', sayPayload());
      console.log(`已写入 seq ${r.seq}`);
      printStatus(args['no-wait'] ? await view(raw, roomId) : await waitIdle(raw, roomId));
      break;
    }
    case 'cc': {
      const roomId = await roomArg();
      if (typeof args.text !== 'string') throw new Error('要 --text');
      await act(raw, roomId, 'cc', { to: list(args.to), text: args.text });
      printStatus(await view(raw, roomId));
      break;
    }
    case 'config': {
      // 0.8 (R203/R208): intent only — the room aligns the session right before its next message.
      const roomId = await roomArg();
      const pid = args._[1];
      if (!pid) throw new Error('config 需要参与者编号（p1、p2… 或 recorder）');
      const v = await view(raw, roomId);
      const p = [...v.participants, ...(v.recorder ? [v.recorder] : []), ...(v.executors ?? [])].find(x => x.id === pid);
      if (!p) throw new Error(`没有参与者 ${pid}`);
      if (p.config?.change && !p.config.change.ok) throw new Error(`现在不能改：${p.config.change.reason}`);
      const payload = configArgs(args, p.config ?? { model: p.model, thinking: null, mode: p.mode });
      await act(raw, roomId, 'participant_config', { participant_id: pid, ...payload });
      printStatus(await view(raw, roomId));
      break;
    }
    case 'pin': {
      const roomId = await roomArg();
      await act(raw, roomId, 'pin', { seq: Number(args._[1]) });
      printStatus(await view(raw, roomId));
      break;
    }
    case 'unpin': {
      const roomId = await roomArg();
      await act(raw, roomId, 'unpin', { pin_id: await pinId(raw, roomId, args._[1]) });
      printStatus(await view(raw, roomId));
      break;
    }
    case 'replace-pin': {
      const roomId = await roomArg();
      if (!args.pin) throw new Error('replace-pin 需要 --pin <被替代的 pin-id 或 seq>');
      await act(raw, roomId, 'replace_pin', { seq: Number(args._[1]), pin_id: await pinId(raw, roomId, args.pin) });
      printStatus(await view(raw, roomId));
      break;
    }
    case 'focus': {
      const roomId = await roomArg();
      await act(raw, roomId, 'focus', { text: args.clear ? '' : String(args.text ?? '') });
      printStatus(await view(raw, roomId));
      break;
    }
    case 'final': {
      const roomId = await roomArg();
      await act(raw, roomId, args.unmark ? 'unmark_final' : 'mark_final', { reply_seq: Number(args._[1]) });
      printStatus(await view(raw, roomId));
      break;
    }
    case 'summary': {
      const roomId = await roomArg();
      const v = await view(raw, roomId);
      const fileText = () => { if (!args.file) throw new Error('要 --file <摘要文本文件>'); return fs.readFileSync(String(args.file), 'utf8'); };
      const failed = () => { const b = v.banners.find(x => x.title === '摘要更新失败'); if (!b) throw new Error('没有待处理的摘要失败'); return b.seq; };
      if (args.update) await act(raw, roomId, 'summary_update');
      else if (args.correct) { if (typeof args.note !== 'string') throw new Error('更正要 --note'); await act(raw, roomId, 'summary_correct', { text: fileText(), note: args.note }); }
      else if (args.write) await act(raw, roomId, 'summary_write', { stop_seq: failed(), text: fileText() });
      else if (args.retry) await act(raw, roomId, 'summary_retry', { stop_seq: failed() });
      else if (args.skip) await act(raw, roomId, 'summary_skip', { stop_seq: failed() });
      else {
        const s = v.summary.current;
        if (!s) console.log('还没有摘要');
        else if (args.print) console.log(s.text);
        else console.log(`第 ${s.revision} 版 · 覆盖到 seq ${s.throughSeq} · ${s.author === 'host' ? '主持人' : '记录员'}${s.reason === 'correct' ? `更正：${s.note}` : ''} · ${s.text.length} 字（--print 打印全文）`);
        for (const r of v.summary.revisions) console.log(`  第 ${r.revision} 版 · 到 seq ${r.throughSeq} · ${r.author} · ${r.reason}${r.note ? ` · ${r.note}` : ''}`);
        break;
      }
      printStatus(args.update || args.retry ? await waitIdle(raw, roomId) : await view(raw, roomId));
      break;
    }
    case 'raise': {
      const roomId = await roomArg();
      if (typeof args.note !== 'string') throw new Error('提高上限要 --note');
      await act(raw, roomId, 'raise_limit', { guard: args.guard, to: Number(args.to), note: args.note });
      printStatus(await view(raw, roomId));
      break;
    }
    case 'withdraw': {
      const roomId = await roomArg();
      await act(raw, roomId, 'withdraw', { batch_id: args._[1] });
      printStatus(await view(raw, roomId));
      break;
    }
    case 'finish': {
      const roomId = await roomArg();
      if (typeof args.note !== 'string') throw new Error('结束要 --note（结语）');
      const sessions = sessionsArg(args.sessions);
      await act(raw, roomId, 'finish', { note: args.note, final_summary: Boolean(args['final-summary']), ...(args['end-relay'] ? { end_relay: true } : {}), ...(sessions ? { sessions } : {}) });
      printStatus(await waitIdle(raw, roomId));
      break;
    }
    case 'task': {
      const sub = args._[0];
      if (sub === 'interrupt') {
        const roomId = await resolve(raw, args._[1]);
        const v = await view(raw, roomId);
        const task = (v.tasks ?? []).at(-1);
        if (!task || task.closedLabel) throw new Error('这个房间没有进行中的派活');
        await act(raw, roomId, 'task_interrupt', { expect: { relay_id: task.id } });
        printStatus(await view(raw, roomId));
        break;
      }
      if (sub === 'packages') {
        const roomId = await resolve(raw, args._[1]);
        const v = await view(raw, roomId);
        const task = (v.tasks ?? []).at(-1);
        if (!task) throw new Error('这个房间还没有派活');
        const r = await call(raw, 'room.packages', { roomId, batchId: task.id });
        if (!r.ok) throw new Error(r.error);
        for (const pkg of r.packages) {
          console.log(`${pkg.label} ${pkg.kind} ${pkg.messageId} ${pkg.phase} · ${pkg.text.length} 字${pkg.context ? ` · 约束 ${pkg.context.pins.length} 条 · 原文 ${pkg.context.raw.length} 条` : ''}`);
          if (args.text) console.log(pkg.text);
        }
        break;
      }
      // task <room> --executor … --text …：派一次活，等它自己关闭，打印结果。
      const roomId = await resolve(raw, sub);
      if (!args.executor) throw new Error('task 需要 --executor provider[:model[:mode]]');
      if (typeof args.text !== 'string') throw new Error('task 需要 --text（派活内容）');
      const catalog = await call(raw, 'room.catalog', {});
      const executor = executorSpec(args.executor, catalog.capabilities?.entries ?? [], args.thinking === true ? null : args.thinking ?? null);
      const provider = executor.provider;
      await act(raw, roomId, 'task_start', {
        text: args.text, executor,
        ...(args.writer ? { writer: String(args.writer) } : {}),
        ...(args.verifier ? { verifier: String(args.verifier) } : {}),
        ...(args.quote ? { quote_seqs: seqs(args.quote) } : {}),
        ...(args['new-session'] ? { new_session: true } : {}),
      });
      console.log(`已派活：执行方 ${provider}/${executor.model ?? '默认'}/${executor.mode ?? '无模式'}${executor.thinking ? ` · 思考 ${executor.thinking}` : ''}`);
      const deadline = Date.now() + Number(args.timeout ?? 1800) * 1000;
      for (;;) {
        const v = await view(raw, roomId);
        const task = (v.tasks ?? []).at(-1);
        if (!task || task.closedLabel) { printStatus(v); break; }
        if (args['no-wait']) { printStatus(v); break; }
        if (Date.now() > deadline) { console.error('等待派活结束超时'); printStatus(v); break; }
        await sleep(2000);
      }
      break;
    }
    case 'relay': {
      // 0.7: only `relay packages` remains, for inspecting pre-0.7 relays.
      if (args._[0] !== 'packages') throw new Error('0.7 起实施改为派活，请用 task 子命令；relay 只留 packages 查看旧接力');
      const roomId = await resolve(raw, args._[1]);
      const v = await view(raw, roomId);
      const relay = (v.relays ?? []).at(-1);
      if (!relay) throw new Error('这个房间没有旧版接力');
      const r = await call(raw, 'room.packages', { roomId, batchId: relay.id });
      if (!r.ok) throw new Error(r.error);
      for (const pkg of r.packages) {
        console.log(`${pkg.label} ${pkg.kind} ${pkg.messageId} ${pkg.phase} · ${pkg.text.length} 字${pkg.context ? ` · 约束 ${pkg.context.pins.length} 条 · 原文 ${pkg.context.raw.length} 条` : ''}`);
        if (args.text) console.log(pkg.text);
      }
      break;
    }
    case 'abandon': {
      const roomId = await roomArg();
      const sessions = sessionsArg(args.sessions);
      await act(raw, roomId, 'abandon', sessions ? { sessions } : {});
      printStatus(await view(raw, roomId));
      break;
    }
    case 'reopen': {
      const roomId = await roomArg();
      const r = await call(raw, 'room.reopen', { requestId: requestId(), roomId, note: typeof args.note === 'string' ? args.note : '' });
      if (!r.ok) throw new Error(r.error);
      printStatus(await view(raw, roomId));
      break;
    }
    case 'status': printStatus(await view(raw, await roomArg())); break;
    case 'wait': printStatus(await waitIdle(raw, await roomArg())); break;
    case 'preview': {
      // 0.9 (R241): the same payload as `ask` — no --to previews the send to the current target.
      const roomId = await roomArg();
      const p = askPayload(args, (await view(raw, roomId)).participants);
      const r = await call(raw, 'room.preview', { roomId, ...p, quote_seqs: p.quote_seqs ?? [] });
      if (!r.ok) throw new Error(r.error);
      for (const pkg of r.packages) {
        if (pkg.kind !== 'package') { console.log(`${pkg.label}：${pkg.kind === 'needs_summary' ? `先要更新摘要（到 seq ${pkg.boundary}）` : `超过整包上限（${pkg.chars}/${pkg.limit}）`}`); continue; }
        console.log(`${pkg.label} 会收到约 ${pkg.chars} 字：`);
        for (const g of pkg.groups) console.log(`  ${g.title} · ${g.count} 条 · ${g.chars} 字${g.items.length ? ` · seq ${g.items.map(x => x.seq).join('、')}` : ''}`);
        if (args.text === true) console.log(pkg.text);
      }
      break;
    }
    case 'packages': {
      const roomId = await roomArg();
      const r = await call(raw, 'room.packages', { roomId, batchId: args._[1] });
      if (!r.ok) throw new Error(r.error);
      for (const pkg of r.packages) {
        const c = pkg.context;
        console.log(`${pkg.label} ${pkg.kind} ${pkg.messageId} ${pkg.phase}${c ? ` · ${c.mode} · 原文 seq ${c.raw.map(x => x.seq).join('、') || '无'} · 引用 ${c.quote.map(x => x.seq).join('、') || '无'} · 摘要 ${c.summary ? `第 ${c.summary.revision} 版${c.summary_correction_from ? `（更正自第 ${c.summary_correction_from} 版）` : ''}` : '无'} · 约束变更 ${c.pin_changes.length} · 省略 ${c.omitted.join('、') || '无'} · ${c.chars} 字` : ''}`);
        if (args.text) console.log(pkg.text);
      }
      break;
    }
    case 'act': {
      const roomId = await roomArg();
      await act(raw, roomId, args._[1], args.payload ? JSON.parse(String(args.payload)) : {});
      printStatus(await view(raw, roomId));
      break;
    }
    case 'export': {
      const r = await call(raw, 'room.export', { roomId: await roomArg() });
      if (!r.ok) throw new Error(r.error);
      console.log(`已重新生成：${r.roomMd}`);
      break;
    }
    case 'export-conclusion': {
      const roomId = await roomArg();
      await act(raw, roomId, 'export_conclusion');
      printStatus(await view(raw, roomId));
      break;
    }
    case 'list': {
      const { rooms } = await call(raw, 'room.list', {});
      for (const r of rooms) console.log(`${r.roomId} ${r.shortName} · ${r.legacy ? '旧版只读' : r.status.label}${r.closed ? `（${r.closed}）` : ''}${r.archivedAt ? ' · 已归档' : ''} · ${r.projectDir}`);
      break;
    }
    default:
      console.log('用法见 tools/room.mjs 文件头注释');
      process.exitCode = 2;
  }
} catch (error) {
  console.error(`失败：${error.message}`);
  process.exitCode = 1;
} finally {
  await raw.close();
}
