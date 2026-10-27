// 0.9 checkpoint two: a small driver for the real-shell harness (tests/ui/harness.cjs must be
// running). Every lookup takes the laid-out element — the host keeps older plugin surfaces mounted
// but hidden after a reload (环境备忘 §1, §10).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = fs.readFileSync(process.env.ROOM_HARNESS_PORT_FILE ?? path.join(HERE, 'out', 'harness-port.txt'), 'utf8').trim();
// ROOM_SHOTS points a run elsewhere (0.9.1 reruns the 0.9 scripts into verify/0.9.1/).
export const SHOTS = process.env.ROOM_SHOTS ? path.resolve(process.env.ROOM_SHOTS) : path.resolve(HERE, '..', '..', 'verify', '0.9', 'cp2');
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function ui(op, args = {}) {
  const res = await fetch(`http://127.0.0.1:${PORT}/`, { method: 'POST', body: JSON.stringify({ op, ...args }) });
  const out = await res.json();
  if (!out.ok) throw new Error(`${op}: ${out.error}`);
  if(op==='emulate'&&!out.result.inner) out.result.inner=await ui('eval',{js:'({w:innerWidth,h:innerHeight})'});
  return out.result;
}

const results = [];
export function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  return Boolean(ok);
}
export function summary() {
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${failed ? 'FAILED' : 'OK'}  ${results.length - failed}/${results.length}`);
  return failed;
}

const VISIBLE = `(sel, win) => { const all = [...document.querySelectorAll(sel)]; return all.find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }) ?? null; }`;
export const js = (body, win) => ui('eval', { js: `(() => { const vis = ${VISIBLE}; ${body} })()`, ...(win ? { win } : {}) });
export const tid = (id, win) => js(`return Boolean(vis('[data-testid="${id}"]'));`, win);
export const textOf = (id, win) => js(`const el = vis('[data-testid="${id}"]'); return el ? el.innerText : null;`, win);
export const attr = (id, name, win) => js(`const el = vis('[data-testid="${id}"]'); return el ? el.getAttribute(${JSON.stringify(name)}) : null;`, win);
export async function waitVis(id, timeout = 10000, win) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await tid(id, win)) return true; await sleep(300); }
  return false;
}
export async function waitGone(id, timeout = 10000, win) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (!(await tid(id, win))) return true; await sleep(300); }
  return false;
}
export async function waitText(id, re, timeout = 10000, win) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const t = await textOf(id, win); if (t && re.test(t)) return t; await sleep(300); }
  return (await textOf(id, win)) ?? '';
}
export const click = (testID, win) => ui('click', { testID, ...(win ? { win } : {}) });
export const clickText = (text, win, index) => ui('clickText', { text, ...(win ? { win } : {}), ...(index !== undefined ? { index } : {}) });
export const fill = (testID, text, win) => ui('fill', { testID, text, ...(win ? { win } : {}) });
export async function shot(name, win) {
  fs.mkdirSync(SHOTS, { recursive: true });
  return ui('screenshot', { name, dir: SHOTS, ...(win ? { win } : {}) });
}

/**
 * The page remembers the last room it showed (the global `screen` draft) and reopens it with the
 * plugin — which may be a room that is not ours. Before the plugin page opens, that memory is set
 * back to the room list and the page reloaded, so no other room is ever loaded.
 */
export async function resetScreen(win) {
  const { connect, rpc } = await import('../../tools/lib.mjs');
  const raw = await connect('room-test-ui-screen');
  try { await rpc(raw, 'room.draft.put', { name: 'screen', data: { kind: 'list' } }); } finally { await raw.close(); }
  await ui('reload', win ? { win } : {});
  await sleep(1500);
}

export const roomTitle = win => js(`const h = vis('[data-testid="room-header"]'); const t = h && h.querySelector('[role="heading"]'); return t ? t.innerText.trim() : null;`, win);

/** The room list, then one room by short name (retries: a row click sometimes misses, 环境备忘 §9). Only room-test rooms. */
export async function openRoom(name, win) {
  if (!name.startsWith('room-test')) throw new Error(`not a test room: ${name}`);
  if (!(await waitVis('plugin-sidebar-discussion-room-rooms', 20000, win))) {
    await ui('reload', win ? { win } : {});
    if (!(await waitVis('plugin-sidebar-discussion-room-rooms', 25000, win))) throw new Error('plugin sidebar never appeared');
  }
  if (await tid('room-screen', win)) { await click('room-back', win); await sleep(800); }
  if (!(await tid('room-list-page', win))) { await click('plugin-sidebar-discussion-room-rooms', win); await sleep(1500); }
  if (await tid('room-screen', win)) { await click('room-back', win); await sleep(800); }
  if (await tid('new-room-page', win)) { await click('new-cancel', win); await sleep(800); }
  if (!(await waitVis('room-list-page', 10000, win))) throw new Error('room list not found');
  for (let i = 0; i < 4; i++) {
    await click(`room-row-${name}`, win);
    if (await waitVis('room-screen', 6000, win)) break;
  }
  const title = await roomTitle(win);
  if (title !== name) {
    if (await tid('room-screen', win)) await click('room-back', win);
    throw new Error(`expected ${name}, the page shows another room — left it at once`);
  }
  if (!(await waitVis('composer-input', 15000, win)) && !(await tid('closed-line', win))) throw new Error(`${name}: room not open`);
  await sleep(1200);
}

/** The room's view as the page sees it, over the plugin RPC from inside the page is not exposed —
 *  read the record instead (tests run on the same machine). */
export function recordOf(dir) {
  return fs.readFileSync(path.join(dir, 'room.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}
