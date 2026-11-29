import type { Params, ArtworkSettings, FilamentRecipe } from './types';

/** The original filament behaviour: angle pairing, mixed edge/fill anchors, straight strands, 900 of them. Must stay bit-identical. */
export const DEFAULT_FILAMENT: FilamentRecipe = { pairing: 'angle', anchors: 'mixed', waypoint: false, count: 900 };

export const DEFAULT_PARAMS: Params = {
  motion: { sideHold: 2.5, panIn: 1.5, topHold: 2.5, panOut: 1.5, stagger: 0.25, ease: 'smooth' },
  camera: { sideElev: 1.12, azimuth: 0, roll: 0, topElev: 0, sway: 0.05, spin: 0.5, distance: 8, scale: 1 },
  shape: { preset: 'hourglass', points: [0, 0.03, 0.13, 0.29, 0.5, 0.72, 0.89, 1], crossSection: 0 },
  stack: { gap: 0.4, breathe: 0.05, capScale: 1.04, exponent: 1.3, neck: 1, mouth: 1 },
  funnel: { enabled: true, mode: 'funnel', gain: 1, flow: 1, twist: 2.2, bend: 0 },
  look: { brightness: 1, bloom: 0.55, grain: 1.4, quality: 1, autoQuality: true, resolution: 1080, background: 'dark' },
  colors: { mode: 'artwork', a: '#a56eff', b: '#0043ce', core: '#f4f4f4' },
  build: { count: 300000, seed: 7, rimRatio: 0.42, discs: 3, funnelShare: 0.36, flatExposure: 2, filament: { ...DEFAULT_FILAMENT } },
};

export const DEFAULT_ARTWORK: Omit<ArtworkSettings, 'svgText'> = {
  autoFit: true,
  fit: false,
  splitMode: 'shapes',
  duplicate: false,
  minArea: 0.002,
  coreFrac: 0.35,
  splitAngle: 0.785,
};

export function clone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x));
}

/** Deep-merge `patch` into a copy of `base` (plain objects only). */
export function mergeDeep<T>(base: T, patch: unknown): T {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return (patch === undefined ? base : (patch as T));
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    const b = (base as Record<string, unknown>)[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) ? mergeDeep(b, v) : v;
  }
  return out as T;
}

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };
