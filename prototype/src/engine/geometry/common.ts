/* Shared, DOM-free helpers for the geometry pipeline (safe to import from the worker). */

/** pixels with alpha above this (0..255) count as solid art — same threshold as the CPU reference */
export const ALPHA_SOLID = 25;

export const clamp = (x: number, a = 0, b = 1): number => (x < a ? a : x > b ? b : x);

/** Seeded PRNG (identical to the CPU reference). */
export function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const H = '0123456789abcdef';
const h2 = (n: number): string => {
  const v = Math.max(0, Math.min(255, Math.round(n)));
  return H[v >> 4] + H[v & 15];
};
/** r,g,b in 0..255 → #rrggbb */
export const toHex = (r: number, g: number, b: number): string => `#${h2(r)}${h2(g)}${h2(b)}`;
