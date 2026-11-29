/* ----------------------------------------------------------------------------
   recolour.ts — paint colours over the artwork (e.g. a black logo that vanishes on the black stage).
   MAIN THREAD (the vector overlay is a canvas). Alpha is always kept, so anti-aliased edges stay smooth.

   Overrides live in a per-pixel map over the 512² pool, NOT per part: part ids change whenever the split is
   re-cut, but the pixels do not, so colours survive split / fit-toggle-free edits.
   ------------------------------------------------------------------------- */
import type { RasterResult } from '../types';

/** 0 = no override, otherwise 0x01000000 | 0xrrggbb */
export type ColorMap = Uint32Array;

export const packColor = (hex: string): number => 0x01000000 | parseInt(hex.slice(1), 16);
export const unpackColor = (v: number): string => '#' + (v & 0xffffff).toString(16).padStart(6, '0');

/** Paint every pixel of part `partId` (labels value partId + 1) with `hex`, or clear it when hex is null. */
export function paintPart(map: ColorMap, labels: Uint16Array, partId: number, hex: string | null): void {
  const v = hex ? packColor(hex) : 0;
  for (let i = 0; i < labels.length; i++) if (labels[i] === partId + 1) map[i] = v;
}

/** Per-part colour: the override covering most of the part's pixels, or null when under half of it is overridden. */
export function partColorsFromMap(map: ColorMap | null, labels: Uint16Array, areas: number[]): (string | null)[] {
  if (!map) return [];
  const counts = areas.map(() => new Map<number, number>());
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i], v = map[i];
    if (l && v) { const m = counts[l - 1]; m.set(v, (m.get(v) ?? 0) + 1); }
  }
  return counts.map((m, p) => {
    let best = 0, n = 0;
    for (const [v, c] of m) if (c > n) { best = v; n = c; }
    return best && n * 2 >= areas[p] ? unpackColor(best) : null;
  });
}

/**
 * Returns a raster whose pool and vector overlay have the overrides painted in. Returns `raster` itself when the map
 * is empty. The input is never mutated.
 */
export function recolourRaster(raster: RasterResult, labels: Uint16Array, map: ColorMap | null): RasterResult {
  if (!map || !map.some(Boolean)) return raster;
  const { size, pool } = raster;

  const data = new Uint8ClampedArray(pool);
  for (let i = 0; i < size * size; i++) {
    const v = map[i];
    if (v) { data[i * 4] = (v >> 16) & 255; data[i * 4 + 1] = (v >> 8) & 255; data[i * 4 + 2] = v & 255; }
  }

  // the vector overlay is larger than the pool: look each pixel up in the pool, and for anti-aliased edge pixels
  // that fall outside every part take the nearest part pixel within 2 pool pixels
  const W = raster.vector.width, H = raster.vector.height;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { ...raster, pool: data };
  ctx.drawImage(raster.vector, 0, 0);
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const sx = size / W, sy = size / H;
  for (let y = 0; y < H; y++) {
    const py = Math.min(size - 1, Math.floor(y * sy));
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      if (d[o + 3] === 0) continue;
      const px = Math.min(size - 1, Math.floor(x * sx));
      let at = py * size + px;
      if (!labels[at]) {
        let found = -1;
        for (let r = 1; found < 0 && r <= 2; r++) {
          for (let dy = -r; dy <= r && found < 0; dy++) {
            for (let dx = -r; dx <= r && found < 0; dx++) {
              const qx = px + dx, qy = py + dy;
              if (qx >= 0 && qy >= 0 && qx < size && qy < size && labels[qy * size + qx]) found = qy * size + qx;
            }
          }
        }
        if (found < 0) continue;
        at = found;
      }
      const v = map[at];
      if (v) { d[o] = (v >> 16) & 255; d[o + 1] = (v >> 8) & 255; d[o + 2] = v & 255; }
    }
  }
  ctx.putImageData(img, 0, 0);
  return { ...raster, pool: data, vector: canvas };
}
