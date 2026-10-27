// 0.9.1 phone patch in the real shell: T380 (R260 menus stay on screen), T381 (R261 the input area
// on a phone), T384 (R264 the reason line). Seeds: tests/ui/seed_09.ts, then deploy; the harness must
// be running. Screenshots go to $ROOM_SHOTS (verify/0.9.1/).
//   ROOM_SHOTS=verify/0.9.1 node tests/ui/cp91_ui.mjs
import { check, click, js, openRoom, resetScreen, shot, sleep, summary, textOf, tid, ui, waitVis } from './h09.mjs';

const PHONE = { width: 390, height: 844 };
const rect = id => js(`const e = vis('[data-testid="${id}"]'); if (!e) return null; const r = e.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), h: Math.round(r.height), vw: innerWidth, vh: innerHeight };`);
const onScreen = r => Boolean(r) && r.left >= 8 && r.right <= r.vw - 8 && r.top >= 0 && r.bottom <= r.vh;
const inputArea = () => js(`const r = id => { const e = vis('[data-testid="' + id + '"]'); return e ? e.getBoundingClientRect() : null; }; const page = r('room-screen'), flow = r('room-flow'); return page && flow ? Math.round(page.bottom - flow.bottom) : null;`);
/** The collapsed one-line bar above the input (its test id is the banner's own). */
const barId = () => js(`const e = [...document.querySelectorAll('[data-testid^="banner-"]')].find(e => !e.dataset.testid.startsWith('banner-action') && e.getBoundingClientRect().height > 0); return e ? e.dataset.testid : null;`);
async function switchRoom(name) {
  if (await tid('room-screen')) { await click('room-back'); await sleep(900); }
  for (let i = 0; i < 4; i++) { await click(`room-row-${name}`); if (await waitVis('room-screen', 6000)) break; }
  const title = await js(`const h = vis('[data-testid="room-header"]'); const t = h && h.querySelector('[role="heading"]'); return t ? t.innerText.trim() : null;`);
  if (title !== name) { if (await tid('room-screen')) await click('room-back'); throw new Error(`expected ${name}, got another room`); }
  await sleep(1500);
}

try {
  await resetScreen();
  await ui('bounds', { width: 1400, height: 1000 });

  // ---------------- desktop first: the same menus open where they did (below their buttons)
  await openRoom('room-test-09-b');
  await click('composer-target'); await sleep(600);
  const dTarget = await rect('popover'), dButton = await rect('composer-target');
  check('T380 桌面：发给菜单三项都在屏内（按钮下方放不下就向上），菜单头不加灰字', onScreen(dTarget) && await tid('target-p2') && !(await tid('target-menu-note')), JSON.stringify({ menu: dTarget, button: dButton }));
  await ui('key', { key: 'Escape' }); await sleep(400);
  await click('who-p2'); await sleep(600);
  const dWho = await rect('popover');
  check('T380 桌面：顶栏小菜单在格子下方展开', onScreen(dWho) && dWho.top >= (await rect('who-p2')).bottom, JSON.stringify(dWho));
  await ui('key', { key: 'Escape' }); await sleep(400);

  // ---------------- 390 wide
  await ui('emulate', PHONE);
  await sleep(1500);
  await shot('t381-1_390_输入区');
  // T380: 发给 on a phone — all three inside, Codex can be picked
  await click('composer-target'); await sleep(700);
  const menu = await rect('popover');
  const items = await Promise.all(['target-all', 'target-p1', 'target-p2'].map(rect));
  check('T380 390：发给菜单三项都在可见区域内', onScreen(menu) && items.every(onScreen), JSON.stringify({ menu, items }));
  check('T380 390：菜单头写全灰字说明', (await textOf('target-menu-note')) === '不点名就发给 Claude');
  await shot('t380-1_390_发给菜单');
  await click('target-p2'); await sleep(1200);
  check('T380 390：能点中 Codex（当前对象换成 Codex）', await waitVis('who-now-p2', 8000));
  await click('composer-target'); await sleep(600); await click('target-p1'); await sleep(1200);
  check('T380 390：再换回 Claude', await waitVis('who-now-p1', 8000));
  // T380: the header cell's menu — its head line whole
  await click('who-p2'); await sleep(700);
  const who = await rect('popover');
  const head = await js(`const m = vis('[data-testid="who-menu-p2"]'); const h = m && m.firstElementChild; if (!h) return null; const r = h.getBoundingClientRect(); return { right: Math.round(r.right), vw: innerWidth, clipped: [...h.querySelectorAll('div')].some(d => d.scrollWidth > d.clientWidth + 1) };`);
  check('T380 390：顶栏 Codex 格的菜单头整行可见', onScreen(who) && head && head.right <= head.vw - 8 && !head.clipped, JSON.stringify({ who, head }));
  await shot('t380-2_390_顶栏小菜单');
  await ui('key', { key: 'Escape' }); await sleep(400);

  // T381: 问问 Codex → the 补齐条 is one line; its choice opens both options
  const before = await inputArea();
  await click('ask-p2'); await sleep(700);
  const strip = await rect('fill-strip');
  const withStrip = await inputArea();
  check('T381 390：补齐条一行（「Codex 还没看过 13 轮 · 约 2.0 万字」＋补齐背景 ▾）', strip && strip.h <= 34 && (await textOf('fill-strip-text')) === 'Codex 还没看过 13 轮 · 约 2.0 万字' && /补齐背景/.test((await textOf('fill-choice')) ?? ''), JSON.stringify(strip));
  check('T381 390：有补齐条时输入区比 0.9 小（0.9 是 340 px）', withStrip !== null && withStrip < 340, `无补齐条 ${before} px · 有补齐条 ${withStrip} px`);
  await shot('t381-2_390_补齐条一行');
  await click('fill-choice'); await sleep(700);
  check('T381 390：点开能看到两种做法和说明', onScreen(await rect('popover')) && /补给它/.test((await textOf('fill-seg-fill')) ?? '') && /独立意见/.test((await textOf('fill-seg-blind')) ?? ''));
  await shot('t381-3_390_补齐条点开');
  await click('fill-seg-blind'); await sleep(700);
  check('T381 390：切到「只问这一句」', /只问这一句/.test((await textOf('fill-choice')) ?? '') && !(await tid('popover')));
  await click('composer-target'); await sleep(500); await click('target-p1'); await sleep(700);

  // T381: the 附带条 is one line and its × still works (seed c: Claude has not seen the consult's Q&A)
  await switchRoom('room-test-09-c');
  const attach = await rect('attach-strip'), drop = await rect('attach-drop');
  check('T381 390：附带条一行，× 在屏内', attach && attach.h <= 34 && onScreen(drop), JSON.stringify({ attach, drop }));
  await shot('t381-4_390_附带条');
  await click('attach-drop'); await sleep(1500);
  check('T381 390：附带条 × 仍可点（点后附带条消失）', !(await tid('attach-strip')));

  // T381 / R261: the swap reminder is one line and opens on a tap (seed f)
  await switchRoom('room-test-09-f');
  const bar = await barId();
  check('T381 390：换会话提醒收成一行', bar && (await rect(bar)).h <= 40 && !(await tid('banner-action-context_swap_now')), JSON.stringify(bar && await rect(bar)));
  await shot('t381-5_390_提醒条一行');
  // T384: the reason line under the input — one line, room below it
  const hint = await rect('composer-hint'), page = await rect('room-screen');
  check('T384 390：输入框下的原因一行', hint && hint.h <= 20, JSON.stringify(hint));
  check('T384 390：原因行下面留出底部空白（≥ 24 px）', hint && page && page.bottom - hint.bottom >= 24, `${page && hint ? page.bottom - hint.bottom : '?'} px`);
  check('T384 原因句是「谁 + 原因」一句', (await textOf('composer-hint')) === 'Claude 的换会话提醒还没回答：先继续聊，或换新会话');
  await shot('t384-1_390_原因行');
  await click(bar); await sleep(600);
  check('T381 390：点开提醒条看到全文和两个按钮', await tid('banner-action-context_swap_now') && await tid('banner-action-context_swap_defer'));
  await shot('t381-6_390_提醒条点开');

  // ---------------- back to the desktop: the input area as it was in 0.9
  await ui('emulate', { width: 0 });
  await sleep(1500);
  await switchRoom('room-test-09-b');
  await click('ask-p2'); await sleep(800);
  check('T381 桌面：补齐条仍是两行带说明的样子', await tid('fill-seg-fill') && await tid('fill-strip-ex') && !(await tid('fill-choice')));
  await click('composer-target'); await sleep(500); await click('target-p1'); await sleep(700);
} finally {
  await ui('emulate', { width: 0 }).catch(() => {});
  await ui('bounds', { width: 1182, height: 860 }).catch(() => {});
}
process.exit(summary() ? 1 : 0);
