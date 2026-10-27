/**
 * When a server-reported elapsed value was first seen on this device. Kept at module level, so a
 * remount (theme switch, list recycling) keeps counting from the first sighting instead of
 * restarting from a cached value that is already seconds old (r3 s2②: clocks fell back ~19 s).
 * The panel and the timeline cards use the same key, so both read the same running time.
 * Local clock only — no server timestamps, so phone clock skew does not matter.
 */
const seen = new Map<string, number>();
const LIMIT = 400;

export function roundClockKey(roomId: string, lineId: string, round: number, elapsedMs: number): string {
  return `${roomId}|${lineId}|${round}|${elapsedMs}`;
}

export function firstSeen(key: string, now: number = Date.now()): number {
  const at = seen.get(key);
  if (at !== undefined) return at;
  seen.set(key, now);
  if (seen.size > LIMIT) {
    const oldest = seen.keys().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return now;
}
