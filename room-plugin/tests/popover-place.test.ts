// 0.9.1 T380 (R260): a dropdown stays inside the visible area — under its button when it fits,
// above it when not, pulled in from the right edge, capped and scrolled when taller than both sides.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EDGE, GAP, placePopover } from '../client/popover-place.ts';

const phone = { w: 390, h: 780 };
const inside = (pl: ReturnType<typeof placePopover>, menuH: number, area: { w: number; h: number }) => {
  const h = pl.maxHeight ?? menuH;
  return pl.left >= EDGE && pl.left + pl.width <= area.w - EDGE && pl.top >= EDGE && pl.top + h <= area.h - EDGE;
};

test('T380 room below: the menu opens under its button, where it always did', () => {
  const pl = placePopover({ x: 60, y: 100, w: 120, h: 30 }, { w: 230, h: 120 }, phone, 'left');
  assert.deepEqual(pl, { left: 60, top: 100 + 30 + GAP, width: 230, maxHeight: null, side: 'below' });
});

test('T380 the 发给 button near the bottom (Android A-1): the menu opens above it, all three items inside', () => {
  // 0.9 on the emulator: the button sat about 60 px above the bottom; 全部 / Claude / Codex need ~120.
  const anchor = { x: 90, y: 700, w: 120, h: 30 };
  const pl = placePopover(anchor, { w: 230, h: 124 }, phone, 'left');
  assert.equal(pl.side, 'above');
  assert.equal(pl.top + 124, anchor.y - GAP, 'its bottom edge sits just above the button');
  assert.equal(pl.maxHeight, null);
  assert.ok(inside(pl, 124, phone));
});

test('T380 a right-aligned menu that would run off the right edge (A-2) moves left; a left-aligned one too', () => {
  // The header cell's menu is 300 wide and opens from a cell at the right of a 390 screen.
  const cell = { x: 200, y: 150, w: 170, h: 32 };
  const right = placePopover(cell, { w: 300, h: 200 }, phone, 'left');
  assert.equal(right.left, phone.w - EDGE - 300);
  assert.ok(inside(right, 200, phone));
  const wide = placePopover({ x: 20, y: 150, w: 40, h: 32 }, { w: 300, h: 200 }, phone, 'right');
  assert.equal(wide.left, EDGE, 'a right-aligned menu whose button is near the left edge stops at the edge');
});

test('T380 a menu wider than the screen is narrowed to it; one taller than both sides is capped on the roomier side', () => {
  const narrow = placePopover({ x: 10, y: 100, w: 40, h: 30 }, { w: 600, h: 100 }, phone, 'left');
  assert.equal(narrow.width, phone.w - 2 * EDGE);
  assert.equal(narrow.left, EDGE);
  const tallLow = placePopover({ x: 10, y: 500, w: 40, h: 30 }, { w: 200, h: 900 }, phone, 'left');
  assert.equal(tallLow.side, 'above');
  assert.equal(tallLow.top, EDGE);
  assert.equal(tallLow.maxHeight, 500 - GAP - EDGE);
  const tallHigh = placePopover({ x: 10, y: 100, w: 40, h: 30 }, { w: 200, h: 900 }, phone, 'left');
  assert.equal(tallHigh.side, 'below');
  assert.equal(tallHigh.maxHeight, phone.h - EDGE - (100 + 30 + GAP));
  assert.ok(inside(tallLow, 900, phone) && inside(tallHigh, 900, phone));
});

test('T380 with the keyboard up the area ends at the keyboard: a menu that fitted now opens upwards', () => {
  const anchor = { x: 90, y: 330, w: 120, h: 30 };
  const menu = { w: 230, h: 124 };
  assert.equal(placePopover(anchor, menu, phone, 'left').side, 'below');
  const keyboardUp = { w: 390, h: 420 };
  const pl = placePopover(anchor, menu, keyboardUp, 'left');
  assert.equal(pl.side, 'above');
  assert.ok(inside(pl, menu.h, keyboardUp));
});
