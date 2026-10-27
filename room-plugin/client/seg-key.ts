// Keyboard behaviour of the Seg single-choice chips (R81), kept pure so a node test can cover it:
// one tab stop per group (the selected option), arrows cycle through the enabled options and wrap,
// space or enter confirms the focused option. Mouse handling stays in the component's onPress.

/** The option that sits in the tab order: the selected one, else the first enabled one. */
export function segTabStop<T extends string>(options: { value: T; disabled?: boolean }[], value: T): T | null {
  if (options.some(o => o.value === value && !o.disabled)) return value;
  return options.find(o => !o.disabled)?.value ?? null;
}

/**
 * What a keypress on option `from` does. Returns the option to select; `focus` marks an arrow move
 * (selection follows the arrow, focus goes with it). Returns null for keys Seg does not handle.
 */
export function segKey<T extends string>(options: { value: T; disabled?: boolean }[], from: T, key: string): { value: T; focus: boolean } | null {
  if (key === ' ' || key === 'Enter') {
    const o = options.find(x => x.value === from);
    return o && !o.disabled ? { value: o.value, focus: false } : null;
  }
  const dir = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : key === 'ArrowRight' || key === 'ArrowDown' ? 1 : 0;
  if (!dir) return null;
  const enabled = options.filter(o => !o.disabled);
  if (!enabled.length) return null;
  const at = enabled.findIndex(o => o.value === from);
  const next = enabled[at < 0 ? (dir > 0 ? 0 : enabled.length - 1) : (at + dir + enabled.length) % enabled.length];
  return { value: next.value, focus: true };
}
