import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { studio } from '../studio';
import type { StudioSnapshot } from '../studio-types';
import type { Params, PlayerState } from '../engine/types';
import type { DeepPartial } from '../engine/defaults';

export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * Subscribe to a slice of the studio snapshot. The component re-renders only when the selected
 * value changes (Object.is, or `isEqual` when the selector builds a fresh object).
 */
export function useStudio<T>(selector: (s: StudioSnapshot) => T, isEqual: (a: T, b: T) => boolean = Object.is): T {
  const last = useRef<{ v: T } | null>(null);
  const eq = useRef(isEqual);
  eq.current = isEqual;
  const getSnapshot = useCallback(() => {
    const next = selector(studio.getSnapshot());
    if (last.current && eq.current(last.current.v, next)) return last.current.v;
    last.current = { v: next };
    return next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selector]);
  return useSyncExternalStore(studio.subscribe, getSnapshot, getSnapshot);
}

/* ---- dotted-path helpers for params ---- */
type Leaf<T> = { [K in keyof T & string]: T[K] extends object ? `${K}.${keyof T[K] & string}` : never }[keyof T & string];
export type ParamPath = Leaf<Params>;

export function getParam(p: Params, path: string): unknown {
  let cur: unknown = p;
  for (const k of path.split('.')) cur = (cur as Record<string, unknown>)?.[k];
  return cur;
}

export function setParam(path: string, value: unknown): void {
  const keys = path.split('.');
  const patch: Record<string, unknown> = {};
  let cur = patch;
  keys.forEach((k, i) => {
    if (i === keys.length - 1) cur[k] = value;
    else { const n: Record<string, unknown> = {}; cur[k] = n; cur = n; }
  });
  studio.setParams(patch as DeepPartial<Params>);
}

/** Player readout, throttled to ~10 Hz. Never use for anything per-frame. */
export function usePlayerState(): PlayerState {
  const [state, setState] = useState<PlayerState>(() => studio.getPlayerState());
  useEffect(() => {
    const id = window.setInterval(() => {
      const next = studio.getPlayerState();
      setState((prev) => (
        prev.playing === next.playing && prev.speed === next.speed && prev.duration === next.duration
        && Math.abs(prev.t - next.t) < 0.005 && Math.round(prev.fps) === Math.round(next.fps)
        && prev.drawn === next.drawn && Math.abs(prev.quality - next.quality) < 0.005
          ? prev : next
      ));
    }, 100);
    return () => window.clearInterval(id);
  }, []);
  return state;
}
