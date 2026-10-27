// 0.10 in the real shell (T410, R408): 资料 · 项目简报, the participant menu's 重给开场信息, the 派活
// composer's two ways to verify, and the task cards naming the verifier with the report's
// 「是否重跑了用例」 — on the desktop, at 390 px and in dark. Seed: tests/ui/seed_10.ts, then reload the
// plugin; the harness must be running. Screenshots go to $ROOM_SHOTS (verify/0.10/).
//   ROOM_SHOTS=verify/0.10 node tests/ui/cp10_ui.mjs
import { check, click, js, openRoom, resetScreen, shot, sleep, summary, textOf, tid, ui, waitVis } from './h09.mjs';

const ROOM = 'room-test-10-a';
const PHONE = { width: 390, height: 844 };
const rect = id => js(`const e = vis('[data-testid="${id}"]'); if (!e) return null; const r = e.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), h: Math.round(r.height), vw: innerWidth, vh: innerHeight };`);
const onScreen = r => Boolean(r) && r.left >= 0 && r.right <= r.vw && r.top >= 0 && r.bottom <= r.vh;
const scrollTo = id => js(`const e = vis('[data-testid="${id}"]'); if (!e) return false; e.scrollIntoView({ block: 'start' }); return true;`);
/** Controls that stick out of the page horizontally (something pushed off the screen). */
const overflow = () => js(`const w = window.innerWidth; return [...document.querySelectorAll('[data-testid]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > w + 1; }).map(e => e.getAttribute('data-testid')).slice(0, 8);`);
const has = async (id, ...parts) => { const t = (await textOf(id)) ?? ''; return parts.every(x => t.includes(x)); };

/**
 * At phone width the host drops a sidebar route and lands on /open-project when this profile has never
 * entered a workspace; a phone reaches the plugin through the host's menu instead. The screen memory is
 * reset to the room list first (so no other room is ever loaded), then the row, then the title check.
 */
async function openRoomPhone(name) {
  await resetScreen();
  // A reload drops the device emulation, so the phone width comes after it.
  await ui('emulate', PHONE); await sleep(1500);
  const w = await js('return innerWidth;');
  if (w !== PHONE.width) throw new Error(`page is ${w} wide, not ${PHONE.width}`);
  // Switched while the room list shows, the page stays on it; otherwise (a fresh profile, a slow reload)
  // whatever shows is stepped back to the list: a room → back, the host's menu → 讨论室, else open that menu.
  const end = Date.now() + 25_000;
  while (!(await tid('room-list-page'))) {
    if (Date.now() > end) throw new Error('the room list never showed at phone width');
    if (await tid('room-screen')) await click('room-back');
    else if (await tid('plugin-sidebar-discussion-room-rooms')) await click('plugin-sidebar-discussion-room-rooms');
    else await js(`const b = [...document.querySelectorAll('[role="button"]')].find(e => e.getBoundingClientRect().height > 0 && e.getAttribute('aria-label') === '打开菜单'); if (b) b.click(); return Boolean(b);`);
    await sleep(1500);
  }
  if (!(await waitVis('room-list-page', 10000))) throw new Error('room list not found at phone width');
  for (let i = 0; i < 4; i++) { await click(`room-row-${name}`); if (await waitVis('room-screen', 6000)) break; }
  const title = await js(`const h = vis('[data-testid="room-header"]'); const t = h && h.querySelector('[role="heading"]'); return t ? t.innerText.trim() : null;`);
  if (title !== name) { if (await tid('room-screen')) await click('room-back'); throw new Error(`expected ${name}, the page shows another room — left it at once`); }
  await sleep(1500);
}

/** One pass over the four screens; `tag` names the screenshots (桌面 / 390 / 390深色). */
async function pass(tag, first) {
  const width = await js('return innerWidth;');
  check(`T410 ${tag}：页面宽 ${width}`, first ? width > 1000 : width === PHONE.width);
  // 1. The task cards and the dispatch lines.
  await scrollTo('task-1'); await sleep(700);
  check(`T410 ${tag}：派活 1 卡片写「验收 · Claude · 新会话」`, await has('task-1', '验收 · Claude · 新会话'));
  check(`T410 ${tag}：派活 1 报告醒目写「重跑了用例」`, await has('task-reran-1', '重跑了用例') && !(await has('task-reran-1', '没有')));
  if (first) check(`T410 ${tag}：派活行写「Claude（新会话） 验收」`, await js(`return document.body.innerText.includes('Claude（新会话） 验收');`));
  await shot(`t410-1_${tag}_派活卡片-新会话验收`);
  await scrollTo('task-2'); await sleep(700);
  check(`T410 ${tag}：派活 2 卡片写「验收 · 参与者乙」`, await has('task-2', '验收 · 参与者乙'));
  check(`T410 ${tag}：派活 2 报告写「没有重跑用例」和原因`, await has('task-reran-2', '没有重跑用例', '项目里没有针对 greet.js 的用例'));
  await shot(`t410-2_${tag}_派活卡片-参与者验收`);
  const cards = await rect('task-2');
  check(`T410 ${tag}：卡片不超出屏宽`, cards && cards.right <= cards.vw && (await overflow()).length === 0, JSON.stringify(await overflow()));

  // T424 (r1 U1): section titles stay on one line; neither the title nor its line touches 「单独查看」.
  const meet = (a, b) => Boolean(a && b) && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  for (const n of [1, 2]) {
    await scrollTo(`task-${n}`); await sleep(500);
    for (const [sec, label] of [['task-delivery', '交付说明'], ['task-report', '验收报告']]) {
      const title = await rect(`${sec}-${n}-title`), sub = await rect(`${sec}-${n}-sub`), btn = await rect(`${sec}-open-${n}`);
      check(`T424 ${tag}：派活 ${n}「${label}」标题一行，说明不压「单独查看」`, title && btn && title.h <= 24 && !meet(title, btn) && !meet(sub, btn) && btn.right <= btn.vw,
        JSON.stringify({ title: title && { h: title.h, right: title.right }, sub: sub && { left: sub.left, right: sub.right }, btn: btn && { left: btn.left, right: btn.right } }));
    }
  }
  await scrollTo('task-report-1'); await sleep(500);
  await shot(`t424-1_${tag}_节标题与单独查看`);

  // 2. The participant menu: 重给开场信息 with its line.
  await click('who-p1'); await sleep(700);
  check(`T410 ${tag}：参与者菜单有「重给开场信息」和说明行`, await has('menu-regive', '重给开场信息', '下一条消息重新附上房间信息和约束'));
  check(`T410 ${tag}：菜单整个在屏内`, onScreen(await rect('popover')), JSON.stringify(await rect('popover')));
  await shot(`t410-3_${tag}_顶栏菜单-重给开场信息`);
  await ui('key', { key: 'Escape' }); await sleep(400);

  // 3. 资料 · 项目简报 (and the session list's 验收方 row on the first pass).
  await click('room-drawer'); await sleep(700);
  await click('drawer-tab-brief'); await sleep(900);
  check(`T410 ${tag}：资料里有「项目简报」页，写版本与生成时间`, /第 \d+ 版/.test((await textOf('brief-version')) ?? '') && /生成于/.test((await textOf('brief-time')) ?? ''));
  check(`T410 ${tag}：简报页有那句说明`, await has('drawer-brief', '在讨论室里改约束或更正摘要，简报会跟着更新'));
  check(`T410 ${tag}：简报内容是约束、开场问题与摘要`, await has('brief-text', '只改 tools\\relay 目录', 'A 端要拿到 B 端的执行结果', '结果回传走 SFTP'));
  // T425 (r1 U2): the note, the version and the time appear once on the page.
  const page = (await textOf('drawer-brief')) ?? '';
  const count = s => page.split(s).length - 1;
  check(`T425 ${tag}：说明、版本、生成时间各只出现一次`, count('生成于') === 1 && count('简报会跟着更新') === 1 && count('版本：') === 0 && count('生成时间：') === 0 && count('这是讨论室根据记录生成的') === 0 && /这版改了什么：/.test(page),
    JSON.stringify({ 生成于: count('生成于'), 说明: count('简报会跟着更新'), 版本: count('版本：') }));
  await shot(`t410-4_${tag}_资料-项目简报`);
  if (first) {
    await click('drawer-tab-participants'); await sleep(700);
    check(`T410 ${tag}：参与者页有「验收方」一行（派活 1 的验收会话，已归档）`, await js(`return [...document.querySelectorAll('[data-testid^="drawer-session-"]')].some(e => e.getBoundingClientRect().height > 0 && e.innerText.includes('验收方') && e.innerText.includes('派活 1 的验收会话'));`));
    await shot(`t410-5_${tag}_资料-参与者`);
  }
  await click('drawer-close'); await sleep(600);

  // 4. The 派活 composer: 验收方 is 新开会话 by default, 由讨论参与者验收 on the same cell.
  await click('composer-flow-impl'); await sleep(900);
  check(`T410 ${tag}：派活时验收方默认「Claude · 新会话」`, await has('impl-verifier', 'Claude · 新会话'));
  const exec = await rect('impl-executor'), ver = await rect('impl-verifier');
  check(`T410 ${tag}：派活行的执行方、验收方两格都在屏内`, exec && ver && exec.right <= exec.vw && ver.right <= ver.vw, JSON.stringify({ exec: exec?.right, ver: ver?.right, vw: exec?.vw }));
  check(`T410 ${tag}：选了 Claude 新会话时提示「跑测试的命令要你批准」`, await has('composer-hint', '跑测试的命令要你批准'));
  await click('impl-verifier'); await sleep(700);
  check(`T410 ${tag}：验收方一格两种：新开会话 / 由讨论参与者验收`, await has('menu-fresh', '新开会话 · Claude', '它跑测试的命令要你批准') && await has('menu-cand-p2', '由 Codex', '验收') && await has('menu-cand-p1', '由 Claude'));
  check(`T410 ${tag}：验收方菜单在屏内`, onScreen(await rect('popover')), JSON.stringify(await rect('popover')));
  await shot(`t410-6_${tag}_派活弹层-验收方`);
  await click('menu-cand-p2'); await sleep(800);
  check(`T410 ${tag}：改选「由参与者乙验收」`, await has('impl-verifier', 'Codex', '参与者乙') && !(await has('composer-hint', '要你批准')));
  await shot(`t410-7_${tag}_派活弹层-由参与者验收`);
  await click('impl-verifier'); await sleep(600); await click('menu-fresh'); await sleep(600);
  await click('composer-flow-ask'); await sleep(700);
}

try {
  await ui('emulate', { width: 0 });
  await resetScreen();
  await ui('theme', { theme: 'light' });
  await ui('bounds', { width: 1400, height: 1000 });
  await openRoom(ROOM);
  await pass('桌面', true);

  // 重给开场信息: the line lands, the item turns off until the next message carries the opening.
  await click('who-p1'); await sleep(600);
  await click('menu-regive'); await sleep(2500);
  await click('who-p1'); await sleep(700);
  const off = await js(`const e = vis('[data-testid="menu-regive"]'); return e ? (e.getAttribute('aria-disabled') === 'true' || e.innerText.includes('本来就会带上开场信息')) : null;`);
  check('T410 桌面：点了「重给开场信息」后菜单项停用（下一条本来就会带）', off === true);
  await shot('t410-8_桌面_重给之后菜单');
  await ui('key', { key: 'Escape' }); await sleep(400);
  await click('room-drawer'); await sleep(600); await click('drawer-tab-participants'); await sleep(700);
  check('T410 桌面：资料 · 参与者写「开场信息：下一条消息时给」', await has('drawer-intro-p1', '开场信息：下一条消息时给'));
  await click('drawer-close'); await sleep(500);

  await openRoomPhone(ROOM);
  await pass('390', false);
  await ui('theme', { theme: 'dark' }); await sleep(1200);
  check('T410 深色：页面按深色绘制', await js(`const e = vis('[data-testid="room-screen"]'); if (!e) return false; const c = getComputedStyle(e).backgroundColor.match(/\\d+/g).map(Number); return c[0] + c[1] + c[2] < 200;`));
  await pass('390深色', false);
} finally {
  await ui('emulate', { width: 0 }).catch(() => {});
  await ui('theme', { theme: 'system' }).catch(() => {});
  await ui('bounds', { width: 1182, height: 860 }).catch(() => {});
}
process.exit(summary() ? 1 : 0);
