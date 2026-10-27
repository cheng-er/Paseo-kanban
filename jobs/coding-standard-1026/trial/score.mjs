// 评分：node score.mjs out-run1.jsonl [out-run2.jsonl ...]
// 指标：开不开新阶段（核心）、是不是记录、记录种类、新阶段的类型与档位、挂对阶段、结论池（只算日常题）。
// 有歧义（amb）的题单独统计，不计入主分。
import fs from 'node:fs';
const gold = JSON.parse(fs.readFileSync(new URL(process.env.GOLD || './gold.json', import.meta.url), 'utf8'));
const has = (set, v) => (Array.isArray(set) ? set : [set]).includes(v);
const pct = (a, b) => b ? `${a}/${b} = ${(100 * a / b).toFixed(0)}%` : '—';
const files = process.argv.slice(2);
const all = [];
for (const f of files) {
  const out = {};
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/\{.*\}/); if (!m) continue;
    try { const o = JSON.parse(m[0]); if (o.id) out[o.id] = o; } catch {}
  }
  const s = { act: [0, 0], newRecall: [0, 0], newPrec: [0, 0], rec: [0, 0], type: [0, 0], kind: [0, 0], tier: [0, 0], stage: [0, 0], pool: [0, 0], ambAct: [0, 0], missing: [], errors: [] };
  for (const [id, g] of Object.entries(gold)) {
    const o = out[id]; if (!o) { s.missing.push(id); continue; }
    const actOk = has(g.act, o.act);
    if (g.amb) { s.ambAct[1]++; if (actOk) s.ambAct[0]++; }
    else {
      s.act[1]++; if (actOk) s.act[0]++; else s.errors.push(`${id} 判为 ${o.act}，应为 ${g.act.join('/')}`);
      const gNew = g.act.includes('new'), oNew = o.act === 'new';
      if (gNew) { s.newRecall[1]++; if (oNew) s.newRecall[0]++; }
      if (oNew) { s.newPrec[1]++; if (gNew) s.newPrec[0]++; }
      const gRec = !g.act.includes('none'), oRec = o.act !== 'none';
      s.rec[1]++; if (gRec === oRec) s.rec[0]++;
    }
    if (actOk && o.act !== 'none' && g.type.length) { s.type[1]++; if (has(g.type, o.type)) s.type[0]++; else s.errors.push(`${id} 种类 ${o.type}，应为 ${g.type.join('/')}`); }
    if (actOk && o.act === 'new' && g.kind) { s.kind[1]++; if (has(g.kind, o.kind)) s.kind[0]++; else s.errors.push(`${id} 类型 ${o.kind}，应为 ${[].concat(g.kind).join('/')}`); }
    if (actOk && o.act === 'new' && g.tier && o.kind === 'coding') { s.tier[1]++; if (has(g.tier, o.tier)) s.tier[0]++; else s.errors.push(`${id} 档位 ${o.tier}，应为 ${[].concat(g.tier).join('/')}`); }
    if (actOk && o.act === 'cont' && g.stage.length) { s.stage[1]++; if (has(g.stage, o.stage)) s.stage[0]++; else s.errors.push(`${id} 挂到 ${o.stage}，应为 ${g.stage.join('/')}`); }
    if (/^[DE]/.test(id)) { s.pool[1]++; if (has(g.pool, !!o.pool)) s.pool[0]++; else s.errors.push(`${id} 结论池 ${!!o.pool}，应为 ${g.pool}`); }
  }
  all.push({ f, s, out });
  console.log(`\n== ${f}`);
  console.log(`开不开新阶段 / 是否记录（主分，不含歧义题）：${pct(...s.act)}`);
  console.log(`  新阶段召回：${pct(...s.newRecall)}   新阶段准确：${pct(...s.newPrec)}   是不是记录：${pct(...s.rec)}`);
  console.log(`记录种类：${pct(...s.type)}   新阶段类型：${pct(...s.kind)}   档位：${pct(...s.tier)}   挂对阶段：${pct(...s.stage)}   结论池（日常）：${pct(...s.pool)}`);
  console.log(`歧义题落在可接受范围：${pct(...s.ambAct)}   缺答：${s.missing.length ? s.missing.join(',') : '无'}`);
  console.log('错误：\n  ' + s.errors.join('\n  '));
}
if (all.length > 1) {
  const ids = Object.keys(gold); let same = 0;
  for (const id of ids) { const acts = all.map(a => a.out[id]?.act); if (acts.every(a => a === acts[0])) same++; }
  console.log(`\n三次结果中「开不开新阶段」完全一致的题：${pct(same, ids.length)}`);
  console.log('新阶段名（第 1 次）：\n  ' + Object.values(all[0].out).filter(o => o.act === 'new').map(o => `${o.id} ${o.name}（${o.kind}${o.tier ? '·' + o.tier : ''}）`).join('\n  '));
}
