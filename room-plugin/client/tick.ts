import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { firstSeen } from '../shared/core/live-clock.ts';

/**
 * One 1 Hz clock for「已等」counters. The interval only exists while `active` and the page is
 * visible; AppState/document visibility changes pause and resume it, and cleanup always runs
 * on unmount or when `active` flips false. Ticking never issues requests — it only re-renders.
 */
export function useSecondTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const doc = (globalThis as { document?: { visibilityState?: string; addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void } }).document;
    const visible = () => {
      if (AppState?.currentState && AppState.currentState !== 'active') return false;
      if (doc?.visibilityState === 'hidden') return false;
      return true;
    };
    let interval: ReturnType<typeof setInterval> | null = null;
    const stop = () => { if (interval !== null) { clearInterval(interval); interval = null; } };
    const start = () => {
      if (interval !== null || !visible()) return;
      setNow(Date.now());
      interval = setInterval(() => setNow(Date.now()), 1000);
    };
    const onAppState = (state: string) => { if (state === 'active') start(); else stop(); };
    const onVisibility = () => { if (visible()) start(); else stop(); };
    start();
    const sub = AppState?.addEventListener?.('change', onAppState);
    doc?.addEventListener?.('visibilitychange', onVisibility);
    return () => { stop(); sub?.remove?.(); doc?.removeEventListener?.('visibilitychange', onVisibility); };
  }, [active]);
  return now;
}

/**
 * A server-reported elapsed time that keeps counting locally while `running`. The base resets only
 * when the server value changes, so re-renders with the same value don't freeze or rewind the clock.
 * With a `key` (roundClockKey without the value) the base is the value's first sighting on this
 * device, which survives remounts; without one it is this component's first render.
 */
export function useLiveElapsed(elapsedMs: number, running: boolean, key?: string): number {
  const [base, setBase] = useState(() => ({ elapsedMs, at: Date.now() }));
  if (base.elapsedMs !== elapsedMs) setBase({ elapsedMs, at: Date.now() });
  const now = useSecondTick(running);
  const at = key ? firstSeen(`${key}|${elapsedMs}`) : base.at;
  return running ? elapsedMs + Math.max(0, now - at) : elapsedMs;
}
