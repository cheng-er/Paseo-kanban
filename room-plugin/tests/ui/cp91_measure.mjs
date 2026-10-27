// 0.9.1 (T381): how tall the input area is with the 补齐条 showing — once on 0.9 (before) and once
// on 0.9.1 (after), in the same seed room and the same states. Seeds: tests/ui/seed_09.ts, then deploy.
// The harness must be running.
//   ROOM_SHOTS=verify/0.9.1 node tests/ui/cp91_measure.mjs before|after
import { click, js, openRoom, resetScreen, shot, sleep, ui, waitVis } from './h09.mjs';

const label = process.argv[2] ?? 'after';
/** Heights inside the room page: the header, the conversation, and everything under it (the input area). */
const measure = () => js(`
  const r = id => { const e = vis('[data-testid="' + id + '"]'); return e ? e.getBoundingClientRect() : null; };
  const page = r('room-screen'), flow = r('room-flow'), card = r('composer'), strip = r('fill-strip');
  if (!page || !flow || !card) return { missing: [page ? '' : 'room-screen', flow ? '' : 'room-flow', card ? '' : 'composer'].join(' ') };
  return { page: Math.round(page.height), header: Math.round(flow.top - page.top), flow: Math.round(flow.height), inputArea: Math.round(page.bottom - flow.bottom), card: Math.round(card.height), strip: strip ? Math.round(strip.height) : 0 };
`);

const out = { label };
try {
  await resetScreen();
  await ui('bounds', { width: 1400, height: 1000 });
  await openRoom('room-test-09-b');
  await click('ask-p2'); await sleep(800);
  if (!(await waitVis('fill-strip', 5000))) throw new Error('no 补齐条');
  out.desktop = await measure();
  await shot(`t381-${label}-1400_补齐条`);
  await ui('emulate', { width: 390, height: 844 });
  await sleep(1500);
  out.phone = await measure();
  await shot(`t381-${label}-390_补齐条`);
  // Back to the target (the consult is only a draft; nothing is sent).
  await click('composer-target'); await sleep(400); await click('target-p1'); await sleep(600);
  out.phoneNoStrip = await measure();
} finally {
  await ui('emulate', { width: 0 }).catch(() => {});
  await ui('bounds', { width: 1182, height: 860 }).catch(() => {});
}
console.log(JSON.stringify(out));
