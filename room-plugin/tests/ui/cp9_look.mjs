// 0.9 checkpoint two: T368 (narrow content area ~480px: the new-room participant rows and the
// 「几种结局」 sheet), T369 (dark; and ~390px phone width for the header cells, 补齐条, 附带条, 已读虚线,
// 换会话提醒条 and its progress line). Seeds: tests/ui/seed_09.ts and seed_08.ts, then deploy.
//   node tests/ui/cp9_look.mjs
import { check, click, js, openRoom, resetScreen, roomTitle, shot, sleep, summary, textOf, tid, ui, waitVis } from './h09.mjs';

const width = () => js(`const e = vis('[data-testid="room-screen"]') ?? vis('[data-testid="new-room-page"]') ?? vis('[data-testid="room-list-page"]'); return e ? Math.round(e.getBoundingClientRect().width) : null;`);
/** Inside the plugin page only (a phone layout hides Paseo's sidebar): back to the list, then the row. */
async function switchRoom(name) {
  if (await tid('room-screen')) { await click('room-back'); await sleep(900); }
  for (let i = 0; i < 4; i++) { await click(`room-row-${name}`); if (await waitVis('room-screen', 6000)) break; }
  const title = await roomTitle();
  if (title !== name) { if (await tid('room-screen')) await click('room-back'); throw new Error(`expected ${name}, got another room`); }
  await sleep(1500);
}
/** 0.9.1 (R261): on a phone the swap reminder starts as one line; a tap opens it with its buttons. */
async function openBar() {
  const bar = await js(`const e = [...document.querySelectorAll('[data-testid^="banner-"]')].find(e => !e.dataset.testid.startsWith('banner-action') && e.getBoundingClientRect().height > 0); return e ? e.dataset.testid : null;`);
  if (bar && !(await tid('banner-action-context_swap_now'))) { await click(bar); await sleep(600); }
}
/** Controls that stick out of the page horizontally (a sign of something pushed off the screen). */
const overflow = () => js(`const w = window.innerWidth; return [...document.querySelectorAll('[data-testid]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > w + 1; }).map(e => e.getAttribute('data-testid')).slice(0, 8);`);

try {
  await resetScreen();

  // ---------------- T368: narrow content area (window 800 → the plugin gets ~480px)
  await openRoom('room-test-09-a');
  await ui('bounds', { width: 800, height: 860 });
  await sleep(1500);
  await click('room-back'); await sleep(900);
  await click('new-room');
  await click('new-room-kind-discussion');
  check('T368 新建讨论页打开', await waitVis('new-room-page', 8000));
  await sleep(1200);
  const w = await width();
  const rows = await js(`return [0, 1].map(i => { const row = vis('[data-testid="prow-' + i + '"]'); const edit = vis('[data-testid="prow-' + i + '-edit"]'); const page = vis('[data-testid="new-room-page"]').getBoundingClientRect(); return row && edit ? { inside: edit.getBoundingClientRect().right <= page.right + 1, cfgUnder: vis('[data-testid="prow-' + i + '-cfg"]').getBoundingClientRect().top > edit.getBoundingClientRect().bottom - 4 } : null; });`);
  check(`T368 内容区约 ${w}px：参与者行换行，配置在名字下面，「更改」没被挤出去`, w >= 440 && w <= 520 && rows.every(r => r && r.inside && r.cfgUnder), JSON.stringify(rows));
  await shot('t368-1_窄内容区_新建讨论');
  await click('new-cancel'); await sleep(800);
  await openRoom('room-test-08-fail');
  await click('task-ends-1');
  check('T368 「一次派活的几种结局」小窗打开', await waitVis('task-ends-sheet-1', 8000));
  await sleep(600);
  const ends = await js(`return [0, 1, 2].map(i => { const pill = vis('[data-testid="task-ends-pill-1-' + i + '"]'); const row = vis('[data-testid="task-ends-row-1-' + i + '"]'); if (!pill || !row) return null; const p = pill.getBoundingClientRect(); const text = [...row.querySelectorAll('div')].map(d => d.getBoundingClientRect()).filter(r => r.top > p.bottom - 2 && r.height > 0); return { stacked: text.length > 0 }; });`);
  check('T368 结局小窗：胶囊叠到说明上面', ends.every(x => x && x.stacked), JSON.stringify(ends));
  await shot('t368-2_窄内容区_几种结局');
  await click('task-ends-close-1'); await sleep(500);
  await ui('bounds', { width: 1182, height: 860 });
  await sleep(1200);

  // ---------------- T369: dark
  await ui('theme', { theme: 'dark' });
  await openRoom('room-test-09-b');
  await click('ask-p2'); await sleep(600);
  await shot('t369-dark-1_原型06_补齐条');
  await click('composer-target'); await sleep(400); await click('target-p1'); await sleep(600);
  await openRoom('room-test-09-c');
  await shot('t369-dark-2_原型09_附带条与已读虚线');
  await openRoom('room-test-09-e');
  await shot('t369-dark-3_原型15_原生会话回合');
  await click('room-drawer'); await sleep(600); await click('drawer-tab-participants'); await sleep(500);
  await shot('t369-dark-4_原型17_资料参与者');
  await click('drawer-close'); await sleep(400);
  await openRoom('room-test-09-f');
  await shot('t369-dark-5_原型16_换会话提醒');
  await openRoom('room-test-09-a');
  await click('who-p2'); await sleep(600);
  await shot('t369-dark-6_原型12_顶栏小菜单');
  await ui('key', { key: 'Escape' }); await sleep(400);
  check('T369 深色：页面里没有写死的浅色面板（输入框底色跟随主题）', await js(`const c = getComputedStyle(vis('[data-testid="composer"]')).backgroundColor; const m = c.match(/\\d+/g).map(Number); return (m[0] + m[1] + m[2]) / 3 < 80;`));
  await ui('theme', { theme: 'light' });
  await sleep(800);

  // ---------------- T369 / §9.6: ~390px wide
  await openRoom('room-test-09-b');
  const emu = await ui('emulate', { width: 390, height: 844 });
  check('T369 手机宽度约 390', emu.inner.w <= 400, JSON.stringify(emu.inner));
  await sleep(1500);
  check('390：顶栏参与者格在第二行（当前 / 落后 13 轮）', await tid('room-header-who') && (await textOf('who-now-p1')) === '当前' && (await textOf('who-lag-p2')) === '落后 13 轮');
  check('390：没有被挤出屏幕的控件', (await overflow()).length === 0, JSON.stringify(await overflow()));
  await shot('t369-390-1_顶栏当前与落后');
  await click('ask-p2'); await sleep(700);
  check('390：补齐条完整显示', await tid('fill-strip') && (await overflow()).length === 0, JSON.stringify(await overflow()));
  await shot('t369-390-2_补齐条');
  await click('composer-target'); await sleep(400); await click('target-p1'); await sleep(600);
  await switchRoom('room-test-09-c');
  check('390：附带条与已读虚线', await tid('attach-strip') && await tid('readline-p2') && (await overflow()).length === 0, JSON.stringify(await overflow()));
  await shot('t369-390-3_附带条与已读虚线');
  await switchRoom('room-test-09-f');
  await openBar();
  check('390：换会话提醒条（按钮换到下面一行）', await tid('banner-action-context_swap_now') && (await overflow()).length === 0, JSON.stringify(await overflow()));
  await shot('t369-390-4_换会话提醒条');
  await switchRoom('room-test-09-g');
  await openBar();
  await click('banner-action-context_swap_now');
  check('390：换新会话进行中', await waitVis('swap-progress-p1', 8000) && (await overflow()).length === 0);
  await shot('t369-390-5_换新会话进行中');
  await ui('emulate', { width: 0 });
  await sleep(1500);
} finally {
  await ui('emulate', { width: 0 }).catch(() => {});
  await ui('bounds', { width: 1182, height: 860 }).catch(() => {});
  await ui('theme', { theme: 'light' }).catch(() => {});
}
process.exit(summary() ? 1 : 0);
