// R99/T118: every historical record in selftest/ and verify/ must still decode, fold,
// validate, re-render, build a view, and summarize under the current code. Run this before
// and after any rework — a drop below 100% means a new check breaks old records.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { reduce, type RoomState } from '../shared/core/state.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { buildLegacyView, buildTalkView, summarizeRoom } from '../shared/core/view.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const files: string[] = [];
for (const dir of ['selftest', 'verify']) {
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.jsonl')) files.push(p);
    }
  };
  const start = path.join(ROOT, dir);
  if (fs.existsSync(start)) walk(start);
}
files.sort();

test('T118: all historical records still load, fold, validate, render, view, and summarize', () => {
  assert.ok(files.length >= 39, `expected at least 39 records, found ${files.length}`);
  const problems: string[] = [];
  const byVersion = new Map<string, number>();
  for (const f of files) {
    const rel = path.relative(ROOT, f);
    let events;
    try {
      events = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    } catch (e) { problems.push(`${rel}: 读不动 — ${(e as Error).message}`); continue; }
    const version = (events[0] as { plugin_version?: string })?.plugin_version ?? '（无）';
    byVersion.set(version, (byVersion.get(version) ?? 0) + 1);

    let state: RoomState | null = null;
    try { for (const e of events) state = reduce(state, e); }
    catch (e) { problems.push(`${rel}: 归约失败 — ${(e as Error).message}`); continue; }

    try {
      const issues = validateEvents(events);
      if (issues.length) problems.push(`${rel}: 校验报 ${issues.length} 条 — ${JSON.stringify(issues[0]).slice(0, 160)}`);
    } catch (e) { problems.push(`${rel}: 校验抛错 — ${(e as Error).message}`); }

    try { const md = renderRoomMarkdown(events); if (!md || md.length < 10) problems.push(`${rel}: 再生出来是空的`); }
    catch (e) { problems.push(`${rel}: 再生抛错 — ${(e as Error).message}`); }

    try {
      if (state!.protocol) buildTalkView(state!, null, () => undefined, state!.lastTs, 4000);
      else buildLegacyView(state!, null, state!.lastTs, 4000);
    } catch (e) { problems.push(`${rel}: 建视图抛错 — ${(e as Error).message}`); }

    try { summarizeRoom(state!, null); }
    catch (e) { problems.push(`${rel}: 列表摘要抛错 — ${(e as Error).message}`); }
  }
  console.log(`历史记录 ${files.length} 份，版本分布：${[...byVersion].sort().map(([v, n]) => `${v}×${n}`).join(' ')}`);
  assert.deepEqual(problems, []);
});
