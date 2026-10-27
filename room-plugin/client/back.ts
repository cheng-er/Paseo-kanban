// 0.9.1 (R265): Android Back inside the discussion room.
//
// Android asks its Back listeners last-registered first, and the first one that returns true keeps
// the key. The surface registers once, when it mounts; a menu, a sheet or the 资料 drawer registers
// when it opens — later — so it is asked first and closes itself (7e080b4's rule, kept). Only when
// nothing is open does the surface answer: from a room (or the new-room form) it goes back to the
// room list and keeps the key; on the list it lets the host have it.
//
// The plugin cannot tell whether the host is showing it. After it sends the host to another page
// itself (打开原生会话 and the like) it may still be mounted underneath, so it stops answering until
// the next touch lands inside it again.
import { createContext, useContext, useEffect, useRef } from 'react';
import { BackHandler, Platform } from 'react-native';

/** Where Back goes from this page: the room list, or null — the host's. */
export function backTo(kind: string): 'list' | null {
  return kind === 'list' ? null : 'list';
}

export interface SurfaceBack {
  /** The plugin just sent the host to another page (openAgent / openWorkspace). */
  away(): void;
  /** A touch inside the surface: it is on screen again. */
  touched(): void;
  isAway(): boolean;
}
// 0.17.0: nested layers and sheets must yield after this surface navigates the host away.
export const SurfaceBackContext = createContext<SurfaceBack | null>(null);

export function useSurfaceBack(kind: string, goList: () => void): SurfaceBack {
  const latest = useRef({ kind, goList });
  latest.current = { kind, goList };
  const away = useRef(false);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (away.current || backTo(latest.current.kind) === null) return false;
      latest.current.goList();
      return true;
    });
    return () => subscription.remove();
  }, []);
  const api = useRef<SurfaceBack>({ away: () => { away.current = true; }, touched: () => { away.current = false; }, isAway: () => away.current });
  return api.current;
}

/**
 * While `active`, Android Back calls `onBack` and keeps the key (a menu or panel closing itself).
 * It registers once per opening — a new `onBack` each render must not move it ahead of a menu
 * opened later on top of it.
 */
export function useBackClose(active: boolean, onBack: () => void): void {
  const surface = useContext(SurfaceBackContext);
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    if (!active || Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { if (surface?.isAway()) return false; latest.current(); return true; });
    return () => subscription.remove();
  }, [active, surface]);
}
