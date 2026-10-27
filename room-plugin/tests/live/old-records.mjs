// R4 regression: every old record still loads (folds), validates and regenerates room.md.
//   0.1 and old 0.2 records: selftest/records/ and ../acceptance/room-0.1/records/ (and verify/0.2/t1/*.md as the
//   reference rendering of selftest/records: byte for byte, apart from the template line that says 旧版)
//   checkpoint one records: verify/0.2/cp1/records/ (bodies already replaced by their length)
//   checkpoint two records: verify/0.2/cp2/live/*-room.jsonl
//
//   node tests/live/old-records.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { foldEvents } from '../../shared/core/state.ts';
import { validateEvents } from '../../shared/core/validate.ts';
import { renderRoomMarkdown } from '../../shared/core/render.ts';
import { buildLegacyView, buildTalkView } from '../../shared/core/view.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sets = [
  ['0.1 / 旧版 0.2 自测记录', path.join(ROOT, 'selftest', 'records'), path.join(ROOT, 'verify', '0.2', 't1')],
  ['0.1 验收记录', path.resolve(ROOT, '..', '..', 'acceptance', 'room-0.1', 'records'), null],
  ['检查点一记录', path.join(ROOT, 'verify', '0.2', 'cp1', 'records'), null],
  ['检查点二记录', path.join(ROOT, 'verify', '0.2', 'cp2', 'live'), null],
];
let failed = 0;
for (const [label, dir, reference] of sets) {
  if (!fs.existsSync(dir)) { console.log(`SKIP  ${label}：没有 ${dir}`); continue; }
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl'));
  const rows = [];
  for (const f of files) {
    const events = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
    const problems = [];
    let state;
    try { state = foldEvents(events); } catch (error) { problems.push(`加载失败：${error.message}`); }
    const issues = validateEvents(events);
    if (issues.length) problems.push(`校验 ${issues.length} 条：${issues[0].message}`);
    let md = '';
    try { md = renderRoomMarkdown(events); if (renderRoomMarkdown(JSON.parse(JSON.stringify(events))) !== md) problems.push('再生不确定'); } catch (error) { problems.push(`再生失败：${error.message}`); }
    if (state) {
      try {
        if (state.protocol) buildTalkView(state, null, () => undefined, state.lastTs, 4000);
        else if (!buildLegacyView(state, null, state.lastTs, 4000).notice.includes('只读')) problems.push('旧版视图没有写只读');
      } catch (error) { problems.push(`视图失败：${error.message}`); }
    }
    if (reference) {
      const ref = path.join(reference, f.replace(/\.jsonl$/, '.md'));
      if (fs.existsSync(ref)) {
        // Git may check the historical Markdown references out as CRLF on Windows;
        // line-ending style is not part of the renderer compatibility contract.
        const a = fs.readFileSync(ref, 'utf8').replace(/\r\n/g, '\n').split('\n');
        const b = md.replace(/\r\n/g, '\n').split('\n');
        const diff = b.map((line, i) => (line === a[i] ? null : i)).filter(i => i !== null);
        const onlyTemplate = a.length === b.length && diff.every(i => b[i].startsWith('- 模板：') && b[i].replace('（旧版）', '') === a[i]);
        if (!onlyTemplate) problems.push(`与 ${path.basename(ref)} 不同 ${diff.length} 行`);
      }
    }
    rows.push({ f, problems, template: state?.template ?? '?', protocol: state?.protocol ?? null });
    if (problems.length) failed++;
  }
  const bad = rows.filter(r => r.problems.length);
  console.log(`${bad.length ? 'FAIL' : 'PASS'}  ${label}：${rows.length} 份（${[...new Set(rows.map(r => `${r.template}${r.protocol ? `/${r.protocol}` : ''}`))].join('、')}）加载、校验、再生${reference ? '、与参照渲染逐行对照' : ''}${bad.length ? ` — ${bad.map(r => `${r.f}：${r.problems.join('；')}`).join(' | ')}` : ''}`);
}
process.exit(failed ? 1 : 0);
