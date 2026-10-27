// R4 (checkpoint two): an old implementation record still opens read only after the implementation template
// was removed. Registers a copy of selftest/records/20260913-room-test-i2.jsonl (0.1, accepted) under
// D:\work\_room-test\legacy\, reloads the plugin, screenshots the list card and the read-only page in both themes
// through tests/ui/harness.cjs, then removes the copy and its snapshot and reloads again.
//
//   node tests/live/legacy-shot.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { check, ROOT, sleep, summary, TEST_ROOT } from './live-lib.mjs';
import { dataHome } from '../../server/config.ts';

const source = path.join(ROOT, 'selftest', 'records', '20260913-room-test-i2.jsonl');
const events = fs.readFileSync(source, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const created = events[0];
const dir = path.join(TEST_ROOT, 'legacy', 'i2');
const snapshot = path.join(dataHome(), 'rooms', `${created.room_id}.json`);

async function ui(op, extra = {}) {
  const port = fs.readFileSync(path.join(ROOT, 'tests', 'ui', 'out', 'harness-port.txt'), 'utf8').trim();
  const body = JSON.stringify({ op, ...extra }).replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const out = await (await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body })).json();
  if (!out.ok) throw new Error(`ui ${op}: ${out.error}`);
  return out.result;
}
const reload = () => spawnSync('powershell.exe', ['-ExecutionPolicy', 'Bypass', '-File', path.resolve(ROOT, '..', 'tools', 'install-room-plugin.ps1'), '-Source', ROOT], { encoding: 'utf8', timeout: 600_000 }).status === 0;

try {
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(source, path.join(dir, 'room.jsonl'));
  fs.writeFileSync(snapshot, JSON.stringify({ last_seq: 0, room_id: created.room_id, record_dir: dir, short_name: created.short_name, template: created.template, updated_at: created.ts }));
  check('插件重载（登记旧实施记录）', reload());
  await ui('reload');
  await ui('waitFor', { testID: 'plugin-sidebar-discussion-room-rooms', timeoutMs: 60000 });
  await ui('click', { testID: 'plugin-sidebar-discussion-room-rooms' });
  await ui('waitFor', { testID: 'room-list-page', timeoutMs: 30000 });
  await ui('click', { testID: 'room-tabs-closed' }).catch(() => {});
  const card = await ui('waitFor', { testID: `room-row-${created.short_name}`, timeoutMs: 20000 });
  check('列表里有旧版房间卡片与这一行', card.found);
  for (const theme of ['light', 'dark']) {
    await ui('theme', { theme });
    await sleep(1500);
    await ui('click', { testID: `room-row-${created.short_name}` });
    const page = await ui('waitFor', { testID: 'legacy-room', timeoutMs: 20000 });
    await sleep(1500);
    const text = String(await ui('text', { testID: 'legacy-room' }) ?? '');
    check(`旧实施记录只读页（${theme}）`, page.found && text.includes('旧版实施') && text.includes('只读') && text.includes('重新生成 room.md') && !text.includes('发起实施接力') && !text.includes('发送'), page.found ? '只读页打开' : '没有打开');
    await ui('screenshot', { name: `cp2-legacy-implementation-${theme}` });
    await ui('click', { testID: 'room-back' });
    await ui('waitFor', { testID: 'room-list-page', timeoutMs: 20000 });
  }
  await ui('theme', { theme: 'light' });
} catch (error) {
  check('旧实施记录只读页', false, error.message);
} finally {
  fs.rmSync(snapshot, { force: true });
  fs.rmSync(path.join(TEST_ROOT, 'legacy'), { recursive: true, force: true });
  check('移除旧记录副本并重载插件', reload() && !fs.existsSync(snapshot));
}
process.exit(summary() ? 1 : 0);
