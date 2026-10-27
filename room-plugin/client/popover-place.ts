// 0.9.1 (R260): where a dropdown goes. Under its button when it fits, above it when it does not;
// always inside the visible area, at least EDGE from each side. A menu taller than both sides takes
// the roomier one with its height capped (the host scrolls it). No React Native here, so the unit
// tests load it as it is.

export const EDGE = 8;
export const GAP = 4;

export interface Rect { x: number; y: number; w: number; h: number }
export interface Placement { left: number; top: number; width: number; maxHeight: number | null; side: 'below' | 'above' }

/**
 * anchor: the button, in the host's coordinates; menu: the menu's natural size; area: the visible part
 * of the host (its height ends at the keyboard when one is up). `align: 'right'` lines the menu's
 * right edge up with the button's, `'left'` its left edge.
 */
export function placePopover(anchor: Rect, menu: { w: number; h: number }, area: { w: number; h: number }, align: 'left' | 'right'): Placement {
  const width = Math.min(menu.w, Math.max(0, area.w - 2 * EDGE));
  const wanted = align === 'right' ? anchor.x + anchor.w - width : anchor.x;
  const left = Math.min(Math.max(EDGE, wanted), Math.max(EDGE, area.w - EDGE - width));
  const below = area.h - EDGE - (anchor.y + anchor.h + GAP);
  const above = anchor.y - GAP - EDGE;
  if (menu.h <= below) return { left, top: anchor.y + anchor.h + GAP, width, maxHeight: null, side: 'below' };
  if (menu.h <= above) return { left, top: anchor.y - GAP - menu.h, width, maxHeight: null, side: 'above' };
  if (below >= above) return { left, top: anchor.y + anchor.h + GAP, width, maxHeight: Math.max(0, below), side: 'below' };
  return { left, top: EDGE, width, maxHeight: Math.max(0, above), side: 'above' };
}
