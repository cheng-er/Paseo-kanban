// Pure argument parsing for tools/room.mjs (0.8, R208) — kept importable so the unit tests
// (T315, tests/cfg-cli.test.ts) exercise the same code the command line runs.

/**
 * `--participant provider:mode[:model[:thinking]]` — mode comes second in this spelling;
 * an empty middle slot means 跟随默认 (`claude:plan::high` = default model, strength high).
 */
export function participantSpec(spec) {
  const parts = String(spec).split(':');
  if (parts.length < 2 || parts.length > 4) throw new Error(`--participant 要 provider:mode[:model[:thinking]]，收到 ${spec}`);
  if (!parts[0]) throw new Error(`--participant 缺 provider：${spec}`);
  return { provider: parts[0], mode: parts[1] || null, model: parts[2] || null, thinking: parts[3] || null };
}

/**
 * `--executor provider[:model[:mode]]` — a second part that names a mode of that provider in the
 * capability table is read as the mode, otherwise as the model; a missing mode falls back to the
 * provider's executor default entry. `thinking` is the --thinking flag (null = 跟随默认).
 */
export function executorSpec(spec, entries, thinking = null) {
  const parts = String(spec).split(':');
  if (!parts[0]) throw new Error(`--executor 缺 provider：${spec}`);
  const provider = parts[0];
  const providerEntries = (entries ?? []).filter(e => e.provider === provider);
  const modes = providerEntries.map(e => e.mode);
  const executor = parts.length >= 3 ? { provider, model: parts[1] || null, mode: parts[2] || null }
    : parts.length === 2 ? (modes.includes(parts[1]) ? { provider, model: null, mode: parts[1] } : { provider, model: parts[1] || null, mode: null })
      : { provider, model: null, mode: null };
  if (executor.mode === null) {
    executor.mode = (providerEntries.find(e => e.defaultFor?.includes('executor')) ?? providerEntries.find(e => e.write === 'direct') ?? providerEntries[0])?.mode ?? null;
  }
  executor.thinking = thinking === 'default' || thinking === '跟随默认' || thinking === true ? null : thinking;
  return executor;
}

/**
 * `config <room> <participant> [--model x] [--thinking y] [--mode z]` — a flag left out keeps the
 * current value (the expect block guards the stale window); `default`/`跟随默认` resets model or
 * thinking to null. mode cannot reset — Paseo has no "default mode" to write.
 */
export function configArgs(args, current) {
  const pick = (value, cur, name) => {
    if (value === undefined) return cur;
    if (value === 'default' || value === '跟随默认') {
      if (name === 'mode') throw new Error('mode 没有「跟随默认」，要给具体的权限模式');
      return null;
    }
    return String(value);
  };
  if (args.model === undefined && args.thinking === undefined && args.mode === undefined) {
    throw new Error('config 至少要给 --model、--thinking 或 --mode 之一');
  }
  return {
    model: pick(args.model, current.model, 'model'),
    thinking: pick(args.thinking, current.thinking, 'thinking'),
    mode: pick(args.mode, current.mode, 'mode'),
    expect: { model: current.model, thinking: current.thinking, mode: current.mode },
  };
}

/**
 * The command line after the command name: `--key value`, `--flag`, repeatable `--participant`,
 * and positional arguments in `_`. 0.9 (R241): flags that never take a value do not swallow the
 * next argument, so `ask <room> --consult p2 --fill "问题"` keeps the question positional.
 */
const FLAGS = new Set(['fill', 'blind', 'none', 'clear', 'unmark', 'update', 'correct', 'write', 'retry', 'skip', 'print', 'no-wait', 'final-summary', 'end-relay', 'new-session']);
export function parseArgs(rest) {
  const args = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = rest[i + 1];
      if (FLAGS.has(key) || next === undefined || next.startsWith('--')) args[key] = true;
      else if (key === 'participant') { (args.participant ??= []).push(next); i++; }
      else { args[key] = next; i++; }
    } else args._.push(a);
  }
  return args;
}

/**
 * 0.9 (R241): a participant named on the command line — its id (p1), its alias (甲 or 参与者甲) or
 * its label (Claude, case-insensitive). `all` / 全部 only where the command allows it. `participants`
 * is the view's discussion participants; the recorder and executors never match.
 */
export function participantRef(participants, ref, { all = false } = {}) {
  const raw = ref === true || ref === undefined || ref === null ? '' : String(ref).trim();
  if (!raw) throw new Error('要指定参与者（p1、参与者甲 或名字）');
  if (raw === 'all' || raw === '全部') {
    if (all) return 'all';
    throw new Error('这里要一位参与者，不能是 all');
  }
  const byId = participants.find(p => p.id === raw);
  if (byId) return byId.id;
  const alias = raw.replace(/^参与者/, '');
  const byAlias = participants.filter(p => p.alias && p.alias === alias);
  if (byAlias.length === 1) return byAlias[0].id;
  const byLabel = participants.filter(p => String(p.label).toLowerCase() === raw.toLowerCase());
  if (byLabel.length === 1) return byLabel[0].id;
  if (byLabel.length > 1) throw new Error(`有 ${byLabel.length} 位参与者叫 ${raw}，请用编号（${byLabel.map(p => p.id).join('、')}）`);
  throw new Error(`没有参与者 ${raw}（可选：${participants.map(p => `${p.id} ${p.label}`).join('、')}）`);
}

const seqList = raw => String(raw).split(',').map(Number).filter(n => Number.isInteger(n) && n > 0);

/**
 * 0.9 (R241): the `say` payload for `ask` and `preview`. The text is the argument after the room
 * or `--text`. Without `--to` the payload has no `to`, so the room sends to its current target.
 * `--consult <参与者>` asks one other participant and needs `--fill` (补齐背景) or `--blind`
 * (只问这一句); `--fill` / `--blind` also answer the 补齐 bar of an ordinary message. `--quote` /
 * `--none` are the explicit modes of 0.8 and do not combine with `--fill` / `--blind`.
 */
export function askPayload(args, participants) {
  const positional = args._.slice(1);
  if (typeof args.text === 'string' && positional.length) throw new Error('问题写在房间后面或用 --text，二选一');
  const text = typeof args.text === 'string' ? args.text : positional.join(' ');
  if (!text.trim()) throw new Error('要问什么：写在房间后面，或用 --text');
  if (args.fill && args.blind) throw new Error('--fill 与 --blind 二选一');
  if (args.quote && args.none) throw new Error('--quote 与 --none 二选一');
  const fill = args.fill ? 'fill' : args.blind ? 'blind' : null;
  if (fill && (args.quote || args.none)) throw new Error(`--${fill} 不能和 --quote、--none 一起用`);
  const mode = args.quote ? 'quote' : args.none ? 'none' : 'auto';
  const base = { text, mode, ...(mode === 'quote' ? { quote_seqs: seqList(args.quote) } : {}), ...(fill ? { fill } : {}) };
  if (args.consult !== undefined) {
    if (args.to !== undefined) throw new Error('--consult 已经说了问谁，不要再给 --to');
    if (!fill) throw new Error('--consult 要选 --fill（补齐背景）或 --blind（只问这一句）');
    return { ...base, to: [participantRef(participants, args.consult)], consult: true };
  }
  if (args.to === undefined) return base;
  if (args.to === true) throw new Error('--to 后面要写参与者或 all');
  const to = String(args.to).split(',').map(s => s.trim()).filter(Boolean);
  if (to.length === 1 && (to[0] === 'all' || to[0] === '全部')) return { ...base, to: 'all' };
  return { ...base, to: to.map(ref => participantRef(participants, ref)) };
}

/** 0.9 (R241): `withhold <room> <参与者> <seq...>` — seqs may be separate arguments or comma lists. */
export function withholdPayload(args, participants) {
  const pid = participantRef(participants, args._[1]);
  const seqs = [...new Set(args._.slice(2).flatMap(seqList))];
  if (!seqs.length) throw new Error('withhold 要给至少一个 seq');
  return { participant_id: pid, seqs };
}

/** 0.10 (R407): `regive <room> <参与者>` — a discussion participant only (the recorder and executors never match). */
export function regivePayload(args, participants) {
  return { participant_id: participantRef(participants, args._[1]) };
}

const wan = n => (n >= 10000 ? `${Math.round(n / 1000) / 10} 万` : String(n));

/** 0.9 (R241): `show` — the current target, where each participant stands, and the bars the composer would show. */
export function threadLines(v) {
  const out = [];
  const name = id => { const p = v.participants.find(x => x.id === id); return p ? `${p.label}（${p.id}）` : id; };
  out.push(`当前对象：${v.target.id === 'all' ? '全部' : name(v.target.id)}`);
  for (const p of v.participants) {
    const head = `  ${p.id}${p.alias ? `（参与者${p.alias}）` : ''} ${p.label}${p.id === v.target.id ? ' ← 当前对象' : ''}`;
    if (p.removed) { out.push(`${head} · 已移出`); continue; }
    const t = p.thread;
    const lag = t.lagRounds || t.lagChars ? `落后 ${t.lagRounds} 轮${t.nativeLagRounds ? `（其中原生会话 ${t.nativeLagRounds} 轮）` : ''} · ${t.lagChars} 字` : '不落后';
    const intro = t.intro.due ? '下一包带开场信息' : t.intro.rules === 'system_prompt' ? '开场信息已给（守则在系统提示词）' : '开场信息已给';
    const c = t.intro.constraints;
    const pins = c.active ? ` · 约束 ${c.held}/${c.active}${c.pending ? `（下一包补 ${c.pending} 条）` : ''}` : '';
    const ctx = t.context.max ? ` · 上下文 ${t.context.estimated ? '≈' : ''}${t.context.percent}%（${wan(t.context.used)} / ${wan(t.context.max)}）`
      : t.context.used ? ` · 上下文 ${t.context.estimated ? '≈' : ''}${wan(t.context.used)} token` : '';
    const attach = p.attach?.entries.length ? ` · 待附带请教问答 ${p.attach.entries.length} 条` : '';
    out.push(`${head} · 看到 seq ${t.seenThrough} · ${lag} · ${intro}${pins}${ctx}${attach}`);
  }
  const bar = b => b.kind === 'attach' ? `附带条 · 请教问答 ${b.attach.entries.length} 条 · ${b.attach.chars} 字`
    : b.kind === 'fill' ? `补齐条 · 落后 ${b.rounds} 轮 · ${b.chars} 字（${b.who.map(w => name(w.participantId)).join('、')}）` : '不用补齐';
  out.push(`发给当前对象：${bar(v.sendBars.main)}`);
  for (const [pid, b] of Object.entries(v.sendBars.consult)) out.push(`问问 ${name(pid)}：${bar(b)}`);
  for (const h of v.swapHints ?? []) out.push(`换会话提醒：${name(h.participantId)} 上下文已用 ${h.percent ?? '?'}%（${wan(h.used)}${h.max ? ` / ${wan(h.max)}` : ''}）· 停点 seq ${h.stopSeq}`);
  return out;
}

/** `--sessions archive|keep` on finish/abandon; undefined leaves the remembered default. */
export function sessionsArg(value) {
  if (value === undefined) return undefined;
  if (value !== 'archive' && value !== 'keep') throw new Error(`--sessions 只取 archive 或 keep，收到 ${value}`);
  return value;
}
