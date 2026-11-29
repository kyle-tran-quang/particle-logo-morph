/* ============================================================================
   pairing.ts — shared helpers for filament strands (FILAMENT_PLAN.md §1–§2). Pure, DOM-free, deterministic, never NaN.
   Used by build.ts (strand pairing for non-default recipes) and connector.ts (relation between the cap layers,
   pictogram strands, role pools).

   classifyPools  role pools (band / inner) with the SAME rule as build.ts (EDGE_R = 3, alpha > ALPHA_SOLID)
   estimateCapMap rigid map capA → capB: 24 rotations × {no reflection, reflection about x}, centroid aligned, then 6 ICP
                  iterations on the best candidates (nearest neighbour through a uniform grid, Procrustes update)
   pairStrands    one (A, B, optional C) triple per strand for the 'angle' | 'rank' | 'congruent' pairings
   ========================================================================== */
import type { CapRelation, FilamentRecipe, Role } from '../types';
import { ALPHA_SOLID, clamp, mulberry32 } from './common';

export interface StrandSet {
  n: number;
  ax: Float32Array; ay: Float32Array;
  bx: Float32Array; by: Float32Array;
  cx: Float32Array; cy: Float32Array;
  /** 1 where (cx, cy) is a real waypoint on the core outline, else 0 */
  hasC: Uint8Array;
}

export interface PixelPool { band: Int32Array; inner: Int32Array }

export interface PairInput {
  /** pool raster edge (512) */
  size: number;
  /** pixel indices (y * size + x); band = outline pixels (4-neighbour at distance 3 has another label / is outside), inner = interior */
  capA: PixelPool;
  capB: PixelPool;
  coreBand: Int32Array;
  /** fallback pool when a cap pool is empty */
  all: PixelPool;
  /** core centre, unit coords */
  cc: [number, number];
  /** used by anchors:'mixed' */
  rimRatio: number;
}

export interface ClassifiedPools {
  capA: PixelPool;
  capB: PixelPool;
  core: PixelPool;
  coreBand: Int32Array;
  all: PixelPool;
  hasCaps: boolean;
  hasCore: boolean;
  /** area-weighted centroid of the core pixels, unit coords (whole-art centroid when there is no core) */
  cc: [number, number];
}

const EDGE_R = 3;
const TAU = Math.PI * 2;
const EMPTY_I32 = new Int32Array(0);
const fin = (n: number, d: number): number => (Number.isFinite(n) ? n : d);

/* ---------------------------------------------------------------------------
   classifyPools
   ------------------------------------------------------------------------- */
export function classifyPools(
  size: number, pool: Uint8ClampedArray, labels: Uint16Array, roles: Role[],
): ClassifiedPools {
  const N = size * size;
  const R = EDGE_R;
  const ROLE_G: Record<Role, number> = { capA: 0, capB: 1, core: 2, flat: 3 };
  const grpOfLabel = new Uint8Array(65537).fill(3);
  for (let l = 1; l <= roles.length && l < 65537; l++) grpOfLabel[l] = ROLE_G[roles[l - 1]] ?? 3;

  const kind = new Uint8Array(N); // 0 empty, 1 inner, 2 band
  const cnt = new Int32Array(8);  // [group * 2 + (band ? 1 : 0)]
  let solid = 0, allSx = 0, allSy = 0, coreN = 0, coreSx = 0, coreSy = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const l = labels[i];
      if (!l || pool[i * 4 + 3] <= ALPHA_SOLID) continue;
      const g = grpOfLabel[l];
      const edge = x < R || x >= size - R || y < R || y >= size - R ||
        labels[i - R] !== l || labels[i + R] !== l || labels[i - R * size] !== l || labels[i + R * size] !== l;
      kind[i] = edge ? 2 : 1;
      cnt[g * 2 + (edge ? 1 : 0)]++;
      solid++; allSx += x + 0.5; allSy += y + 0.5;
      if (g === 2) { coreN++; coreSx += x + 0.5; coreSy += y + 0.5; }
    }
  }
  const pools: PixelPool[] = [0, 1, 2, 3].map((g) => ({ inner: new Int32Array(cnt[g * 2]), band: new Int32Array(cnt[g * 2 + 1]) }));
  const fillPos = new Int32Array(8);
  for (let i = 0; i < N; i++) {
    const k = kind[i];
    if (!k) continue;
    const g = grpOfLabel[labels[i]];
    const slot = g * 2 + (k === 2 ? 1 : 0);
    (k === 2 ? pools[g].band : pools[g].inner)[fillPos[slot]++] = i;
  }
  const cat = (a: Int32Array, b: Int32Array): Int32Array => { const o = new Int32Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
  let aBand: Int32Array = EMPTY_I32, aInner: Int32Array = EMPTY_I32;
  for (const p of pools) { aBand = cat(aBand, p.band); aInner = cat(aInner, p.inner); }

  const size_ = (p: PixelPool): number => p.band.length + p.inner.length;
  const hasCore = coreN > 0;
  let cc: [number, number] = [0, 0];
  if (hasCore) cc = [(coreSx / coreN) / size * 2 - 1, (coreSy / coreN) / size * 2 - 1];
  else if (solid > 0) cc = [(allSx / solid) / size * 2 - 1, (allSy / solid) / size * 2 - 1];
  return {
    capA: pools[0], capB: pools[1], core: pools[2], coreBand: pools[2].band,
    all: { band: aBand, inner: aInner },
    hasCaps: size_(pools[0]) > 0 && size_(pools[1]) > 0,
    hasCore, cc,
  };
}

/* ---------------------------------------------------------------------------
   uniform-grid nearest neighbour over a flat [x0,y0,x1,y1,…] point array
   ------------------------------------------------------------------------- */
interface Grid {
  pts: Float32Array; n: number;
  x0: number; y0: number; cell: number; gx: number; gy: number;
  start: Int32Array; items: Int32Array;
}
let nnD2 = 0; // squared distance of the last nearest() result

function buildGrid(pts: Float32Array, n: number): Grid {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pts[i * 2], y = pts[i * 2 + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (!(n > 0)) { x0 = y0 = 0; x1 = y1 = 1; }
  const w = x1 - x0, h = y1 - y0, ext = Math.max(w, h, 1e-6);
  const cell = Math.max(Math.sqrt((Math.max(w, 1e-6) * Math.max(h, 1e-6) * 2) / Math.max(1, n)), ext / 200);
  const gx = Math.floor(w / cell) + 1, gy = Math.floor(h / cell) + 1;
  const start = new Int32Array(gx * gy + 1);
  const cellOf = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const cx = Math.min(gx - 1, ((pts[i * 2] - x0) / cell) | 0), cy = Math.min(gy - 1, ((pts[i * 2 + 1] - y0) / cell) | 0);
    cellOf[i] = cy * gx + cx;
    start[cellOf[i] + 1]++;
  }
  for (let c = 0; c < gx * gy; c++) start[c + 1] += start[c];
  const fill = start.slice(0, gx * gy), items = new Int32Array(n);
  for (let i = 0; i < n; i++) items[fill[cellOf[i]]++] = i;
  return { pts, n, x0, y0, cell, gx, gy, start, items };
}

/** index of the nearest grid point to (x, y), or -1 when the grid is empty; sets nnD2 */
function nearest(g: Grid, x: number, y: number): number {
  if (g.n === 0) { nnD2 = Infinity; return -1; }
  const { gx, gy, cell, start, items, pts } = g;
  const cx = Math.max(0, Math.min(gx - 1, Math.floor((x - g.x0) / cell)));
  const cy = Math.max(0, Math.min(gy - 1, Math.floor((y - g.y0) / cell)));
  let best = -1, bd = Infinity;
  const maxR = Math.max(gx, gy);
  for (let r = 0; r <= maxR; r++) {
    for (let yy = cy - r; yy <= cy + r; yy++) {
      if (yy < 0 || yy >= gy) continue;
      const full = yy === cy - r || yy === cy + r;
      const step = full || r === 0 ? 1 : 2 * r;
      for (let xx = cx - r; xx <= cx + r; xx += step) {
        if (xx < 0 || xx >= gx) continue;
        const c = yy * gx + xx;
        for (let s = start[c], e = start[c + 1]; s < e; s++) {
          const i = items[s];
          const dx = pts[i * 2] - x, dy = pts[i * 2 + 1] - y, d = dx * dx + dy * dy;
          if (d < bd) { bd = d; best = i; }
        }
      }
    }
    if (best >= 0 && bd <= r * cell * r * cell) break;
  }
  nnD2 = bd;
  return best;
}

/* ---------------------------------------------------------------------------
   estimateCapMap
   transform T(s, θ, t): [x', y'] = [cosθ·x − sinθ·s·y + tx, sinθ·x + cosθ·s·y + ty]   (s = +1 plain, −1 reflection about x)
   ------------------------------------------------------------------------- */
interface Cand { s: number; th: number; tx: number; ty: number; score: number }

function meanNN(a: Float32Array, stride: number, c: Cand, g: Grid): number {
  const co = Math.cos(c.th), si = Math.sin(c.th), s = c.s;
  let sum = 0, k = 0;
  for (let i = 0, n = a.length >> 1; i < n; i += stride) {
    const x = a[i * 2], y = a[i * 2 + 1];
    nearest(g, co * x - si * s * y + c.tx, si * x + co * s * y + c.ty);
    sum += Math.sqrt(nnD2); k++;
  }
  return k ? sum / k : Infinity;
}

/** mean distance of B's points, brought back into A's frame, to A (via gridA) */
function meanNNBack(b: Float32Array, c: Cand, gA: Grid): number {
  const co = Math.cos(c.th), si = Math.sin(c.th), s = c.s;
  let sum = 0, k = 0;
  for (let i = 0, n = b.length >> 1; i < n; i++) {
    const dx = b[i * 2] - c.tx, dy = b[i * 2 + 1] - c.ty;
    // inverse rotation, then undo the reflection
    const ax = co * dx + si * dy, ay = (-si * dx + co * dy) * s;
    nearest(gA, ax, ay);
    sum += Math.sqrt(nnD2); k++;
  }
  return k ? sum / k : Infinity;
}

function occupiedArea(p: Float32Array, cellSz: number): number {
  const seen = new Set<number>();
  for (let i = 0, n = p.length >> 1; i < n; i++) seen.add((Math.floor(p[i * 2] / cellSz) + 4096) * 8192 + Math.floor(p[i * 2 + 1] / cellSz) + 4096);
  return seen.size * cellSz * cellSz;
}

export function estimateCapMap(ptsA: Float32Array, ptsB: Float32Array): CapRelation {
  const fail: CapRelation = { kind: 'unrelated', map: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, residual: 1 };
  const nA = ptsA.length >> 1, nB = ptsB.length >> 1;
  if (nA < 3 || nB < 3) return fail;
  let cAx = 0, cAy = 0, cBx = 0, cBy = 0;
  let ax0 = Infinity, ay0 = Infinity, ax1 = -Infinity, ay1 = -Infinity, bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (let i = 0; i < nA; i++) {
    const x = ptsA[i * 2], y = ptsA[i * 2 + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return fail;
    cAx += x; cAy += y;
    if (x < ax0) ax0 = x; if (x > ax1) ax1 = x; if (y < ay0) ay0 = y; if (y > ay1) ay1 = y;
  }
  for (let i = 0; i < nB; i++) {
    const x = ptsB[i * 2], y = ptsB[i * 2 + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return fail;
    cBx += x; cBy += y;
    if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
  }
  cAx /= nA; cAy /= nA; cBx /= nB; cBy /= nB;
  const diagA = Math.hypot(ax1 - ax0, ay1 - ay0), diagB = Math.hypot(bx1 - bx0, by1 - by0);
  const diam = Math.max(diagB, 1e-6);
  if (!(diagA > 1e-6) || !(diagB > 1e-6)) return fail;

  const gB = buildGrid(ptsB, nB), gA = buildGrid(ptsA, nA);
  const withCentroids = (s: number, th: number): Cand => {
    const co = Math.cos(th), si = Math.sin(th);
    return { s, th, tx: cBx - (co * cAx - si * s * cAy), ty: cBy - (si * cAx + co * s * cAy), score: 0 };
  };

  // 1. coarse search: 24 rotations × {plain, reflected}; score with a strided subset of A
  const coarseStride = Math.max(1, Math.floor(nA / 250));
  const plain: Cand[] = [], refl: Cand[] = [];
  for (const s of [1, -1]) {
    for (let k = 0; k < 24; k++) {
      const c = withCentroids(s, (k * TAU) / 24);
      c.score = meanNN(ptsA, coarseStride, c, gB);
      (s > 0 ? plain : refl).push(c);
    }
  }
  const byScore = (p: Cand, q: Cand): number => p.score - q.score;
  plain.sort(byScore); refl.sort(byScore);
  const starts = [...plain.slice(0, 2), ...refl.slice(0, 2)];

  // 2. ICP refinement (reflection fixed), then symmetric residual on the full sets
  const icpStride = Math.max(1, Math.floor(nA / 500));
  let bestC: Cand | null = null, bestScore = Infinity, bestRes = 1;
  for (const c of starts) {
    for (let it = 0; it < 6; it++) {
      const co = Math.cos(c.th), si = Math.sin(c.th), s = c.s;
      let mx = 0, my = 0, qx = 0, qy = 0, k = 0;
      const pa: number[] = [], pq: number[] = [];
      for (let i = 0; i < nA; i += icpStride) {
        const x = ptsA[i * 2], y = s * ptsA[i * 2 + 1];
        const j = nearest(gB, co * x - si * y + c.tx, si * x + co * y + c.ty);
        if (j < 0) continue;
        pa.push(x, y); pq.push(ptsB[j * 2], ptsB[j * 2 + 1]);
        mx += x; my += y; qx += ptsB[j * 2]; qy += ptsB[j * 2 + 1]; k++;
      }
      if (k < 3) break;
      mx /= k; my /= k; qx /= k; qy /= k;
      let sc = 0, ss = 0;
      for (let i = 0; i < k; i++) {
        const ux = pa[i * 2] - mx, uy = pa[i * 2 + 1] - my, vx = pq[i * 2] - qx, vy = pq[i * 2 + 1] - qy;
        sc += ux * vx + uy * vy; ss += ux * vy - uy * vx;
      }
      if (!(Math.abs(sc) + Math.abs(ss) > 1e-12)) break;
      c.th = Math.atan2(ss, sc);
      const c2 = Math.cos(c.th), s2 = Math.sin(c.th);
      c.tx = qx - (c2 * mx - s2 * my); c.ty = qy - (s2 * mx + c2 * my);
    }
    const dAB = meanNN(ptsA, 1, c, gB), dBA = meanNNBack(ptsB, c, gA);
    const res = clamp(0.5 * (dAB + dBA) / diam, 0, 1);
    const sc = res * (c.s < 0 ? 1.05 : 1); // prefer the plain map when a reflection fits no better
    if (sc < bestScore) { bestScore = sc; bestRes = res; bestC = c; }
  }
  if (!bestC || !Number.isFinite(bestRes)) return fail;

  const co = Math.cos(bestC.th), si = Math.sin(bestC.th), s = bestC.s;
  const map = { a: co, b: -si * s, c: si, d: co * s, tx: bestC.tx, ty: bestC.ty };
  if (![map.a, map.b, map.c, map.d, map.tx, map.ty].every(Number.isFinite)) return fail;

  // area ratio on a shared occupancy grid (each set should be a roughly even subsample of its cap)
  const cellSz = Math.max(diagA, diagB) / 24;
  const areaA = occupiedArea(ptsA, cellSz), areaB = occupiedArea(ptsB, cellSz);
  const ratio = areaA > 0 ? areaB / areaA : 0;

  let kind: CapRelation['kind'];
  if (bestRes < 0.04) kind = s < 0 ? 'mirrored' : 'congruent';
  else if (ratio >= 0.6 && ratio <= 1.67 && bestRes < 0.15) kind = 'similar';
  else kind = 'unrelated';
  return { kind, map, residual: bestRes };
}

/* ---------------------------------------------------------------------------
   pairStrands
   ------------------------------------------------------------------------- */
const PAIR_BINS = 64, PAIR_ANG_JITTER = 0.6, CONGRUENT_MAX_D = 0.05;

const hasPixels = (p: PixelPool): boolean => p.band.length + p.inner.length > 0;

/** Non-default recipes only. Deterministic from `seed`; never NaN. */
export function pairStrands(inp: PairInput, recipe: FilamentRecipe, seed: number): StrandSet {
  const size = Math.max(1, Math.round(fin(inp.size, 512)));
  const n = clamp(Math.round(fin(recipe.count, 900)), 100, 3000);
  const rng = mulberry32((Math.round(fin(seed, 7)) ^ 0x517cc1b7) | 0);
  const rimRatio = clamp(fin(inp.rimRatio, 0.42));
  const isz = 2 / size;
  const ccx = fin(inp.cc[0], 0), ccy = fin(inp.cc[1], 0);
  const anchors = recipe.anchors === 'edge' || recipe.anchors === 'fill' ? recipe.anchors : 'mixed';
  const pairing = recipe.pairing === 'rank' || recipe.pairing === 'congruent' ? recipe.pairing : 'angle';

  const out: StrandSet = {
    n, ax: new Float32Array(n), ay: new Float32Array(n), bx: new Float32Array(n), by: new Float32Array(n),
    cx: new Float32Array(n), cy: new Float32Array(n), hasC: new Uint8Array(n),
  };
  const poolA = hasPixels(inp.capA) ? inp.capA : inp.all;
  const poolB = hasPixels(inp.capB) ? inp.capB : inp.all;
  if (!hasPixels(poolA) || !hasPixels(poolB)) {
    for (let i = 0; i < n; i++) { out.ax[i] = out.bx[i] = ccx; out.ay[i] = out.by[i] = ccy; }
    return out;
  }

  /** the pixel arrays an anchor pick may come from (mixed = both, handled by pick) */
  const filtered = (p: PixelPool): Int32Array =>
    anchors === 'edge' ? (p.band.length ? p.band : p.inner)
      : anchors === 'fill' ? (p.inner.length ? p.inner : p.band)
        : EMPTY_I32;
  const pick = (p: PixelPool): number => {
    let arr: Int32Array;
    if (anchors === 'mixed') {
      const useBand = rng() < rimRatio;
      arr = (useBand ? p.band.length > 0 : p.inner.length === 0) ? p.band : p.inner;
    } else arr = filtered(p);
    return arr[(rng() * arr.length) | 0];
  };
  const px = (idx: number): number => ((idx % size) + rng()) * isz - 1;
  const py = (idx: number): number => (((idx / size) | 0) + rng()) * isz - 1;
  const cenX = (idx: number): number => ((idx % size) + 0.5) * isz - 1;
  const cenY = (idx: number): number => (((idx / size) | 0) + 0.5) * isz - 1;
  const pixelLists = (p: PixelPool): Int32Array[] => (anchors === 'mixed' ? [p.band, p.inner] : [filtered(p)]);

  /* ---- pairing --------------------------------------------------------------------------------- */
  if (pairing === 'rank') {
    const ia = new Int32Array(n), ib = new Int32Array(n);
    const ax = new Float64Array(n), ay = new Float64Array(n), bx = new Float64Array(n), by = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      ia[i] = pick(poolA); ax[i] = px(ia[i]); ay[i] = py(ia[i]);
    }
    for (let i = 0; i < n; i++) {
      ib[i] = pick(poolB); bx[i] = px(ib[i]); by[i] = py(ib[i]);
    }
    let cAx = 0, cAy = 0, cBx = 0, cBy = 0;
    for (let i = 0; i < n; i++) { cAx += ax[i]; cAy += ay[i]; cBx += bx[i]; cBy += by[i]; }
    cAx /= n; cAy /= n; cBx /= n; cBy /= n;
    const mx = 0.5 * (cAx + cBx), my = 0.5 * (cAy + cBy);
    let sxx = 0, sxy = 0, syy = 0;
    for (let i = 0; i < n; i++) {
      let dx = ax[i] - mx, dy = ay[i] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
      dx = bx[i] - mx; dy = by[i] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
    }
    // slab axis d: principal axis of A ∪ B about their joint centre. When the two caps are well separated the strands run
    // along the line between their centroids; slicing ACROSS that line (slab axis ⟂ strand axis) keeps strands from crossing.
    const rms2 = (sxx + syy) / (2 * n);
    const ddx = cBx - cAx, ddy = cBy - cAy, dl = Math.hypot(ddx, ddy);
    let dX: number, dY: number;
    if (dl * dl > 0.25 * rms2 && dl > 1e-9) { dX = -ddy / dl; dY = ddx / dl; }
    else { const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); dX = Math.cos(th); dY = Math.sin(th); }
    const qX = -dY, qY = dX;
    const sortBy = (key: Float64Array, idx: number[]): void => { idx.sort((p, q) => key[p] - key[q] || p - q); };
    const pa = new Float64Array(n), pb = new Float64Array(n), qa = new Float64Array(n), qb = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      pa[i] = ax[i] * dX + ay[i] * dY; pb[i] = bx[i] * dX + by[i] * dY;
      qa[i] = ax[i] * qX + ay[i] * qY; qb[i] = bx[i] * qX + by[i] * qY;
    }
    const oa = Array.from({ length: n }, (_, i) => i), ob = oa.slice();
    sortBy(pa, oa); sortBy(pb, ob);
    const slabs = Math.max(1, Math.ceil(Math.sqrt(n)));
    let w = 0;
    for (let s = 0; s < slabs; s++) {
      const lo = Math.floor((s * n) / slabs), hi = Math.floor(((s + 1) * n) / slabs);
      const sa = oa.slice(lo, hi), sb = ob.slice(lo, hi);
      sortBy(qa, sa); sortBy(qb, sb);
      for (let k = 0; k < sa.length; k++, w++) {
        out.ax[w] = ax[sa[k]]; out.ay[w] = ay[sa[k]]; out.bx[w] = bx[sb[k]]; out.by[w] = by[sb[k]];
      }
    }
  } else {
    // 'angle' partner machinery (also the fallback of 'congruent'): capB pixels binned by angle about the core centre
    let bStart: Int32Array | null = null, bPix: Int32Array = EMPTY_I32;
    const angleBin = (u: number, v: number): number =>
      Math.max(0, Math.min(PAIR_BINS - 1, Math.floor(((Math.atan2(v - ccy, u - ccx) + Math.PI) / TAU) * PAIR_BINS)));
    const ensureBins = (): Int32Array => {
      if (bStart) return bStart;
      const lists = pixelLists(poolB);
      const st = new Int32Array(PAIR_BINS + 1);
      let total = 0;
      for (const arr of lists) total += arr.length;
      bPix = new Int32Array(total);
      const binOf = (idx: number): number => angleBin(cenX(idx), cenY(idx));
      for (const arr of lists) for (let j = 0; j < arr.length; j++) st[binOf(arr[j]) + 1]++;
      for (let b = 0; b < PAIR_BINS; b++) st[b + 1] += st[b];
      const fp = st.slice(0, PAIR_BINS);
      for (const arr of lists) for (let j = 0; j < arr.length; j++) bPix[fp[binOf(arr[j])]++] = arr[j];
      bStart = st;
      return st;
    };
    /** capB pixel index at about the same angle as A (same logic as build.ts 6a) */
    const anglePartner = (ax: number, ay: number, ia: number): number => {
      const st = ensureBins();
      let t = (Math.atan2(ay - ccy, ax - ccx) + (rng() - 0.5) * PAIR_ANG_JITTER + Math.PI) / TAU;
      t -= Math.floor(t);
      const b0 = Math.min(PAIR_BINS - 1, Math.floor(t * PAIR_BINS));
      let bb = b0;
      for (let d = 0; d <= PAIR_BINS / 2; d++) {
        const lo = (b0 - d + PAIR_BINS) % PAIR_BINS, hi = (b0 + d) % PAIR_BINS;
        if (st[lo + 1] > st[lo]) { bb = lo; break; }
        if (st[hi + 1] > st[hi]) { bb = hi; break; }
      }
      const len = st[bb + 1] - st[bb];
      return len > 0 ? bPix[st[bb] + ((rng() * len) | 0)] : ia;
    };

    // 'congruent': rigid map capA → capB, then the capB pixel nearest to map(A)
    let gB: Grid | null = null, gIdx: Int32Array = EMPTY_I32;
    let m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    if (pairing === 'congruent') {
      const samp = (p: PixelPool, cap: number): Float32Array => {
        const step = Math.max(1, Math.ceil((p.band.length + p.inner.length) / cap));
        const o: number[] = [];
        let k = 0;
        for (const arr of [p.band, p.inner]) for (let j = 0; j < arr.length; j++, k++) if (k % step === 0) o.push(cenX(arr[j]), cenY(arr[j]));
        return Float32Array.from(o);
      };
      m = estimateCapMap(samp(poolA, 1500), samp(poolB, 1500)).map;
      // grid over (a subsample of) the anchor-eligible capB pixels
      const lists = pixelLists(poolB);
      let total = 0;
      for (const arr of lists) total += arr.length;
      const step = Math.max(1, Math.ceil(total / 40000));
      const pts: number[] = [], idxs: number[] = [];
      let k = 0;
      for (const arr of lists) for (let j = 0; j < arr.length; j++, k++) if (k % step === 0) { pts.push(cenX(arr[j]), cenY(arr[j])); idxs.push(arr[j]); }
      gB = buildGrid(Float32Array.from(pts), idxs.length);
      gIdx = Int32Array.from(idxs);
    }

    for (let f = 0; f < n; f++) {
      const ia = pick(poolA);
      const ax = px(ia), ay = py(ia);
      let ib = -1;
      if (gB) {
        const j = nearest(gB, m.a * ax + m.b * ay + m.tx, m.c * ax + m.d * ay + m.ty);
        if (j >= 0 && nnD2 <= CONGRUENT_MAX_D * CONGRUENT_MAX_D) ib = gIdx[j];
      }
      if (ib < 0) ib = anglePartner(ax, ay, ia);
      out.ax[f] = ax; out.ay[f] = ay; out.bx[f] = px(ib); out.by[f] = py(ib);
    }
  }

  /* ---- waypoint C on the core outline ----------------------------------------------------------- */
  if (recipe.waypoint === true && inp.coreBand.length > 0) {
    const cb = inp.coreBand;
    const st = new Int32Array(PAIR_BINS + 1);
    const binOf = (idx: number): number =>
      Math.max(0, Math.min(PAIR_BINS - 1, Math.floor(((Math.atan2(cenY(idx) - ccy, cenX(idx) - ccx) + Math.PI) / TAU) * PAIR_BINS)));
    for (let j = 0; j < cb.length; j++) st[binOf(cb[j]) + 1]++;
    for (let b = 0; b < PAIR_BINS; b++) st[b + 1] += st[b];
    const fp = st.slice(0, PAIR_BINS), pix = new Int32Array(cb.length);
    for (let j = 0; j < cb.length; j++) pix[fp[binOf(cb[j])]++] = cb[j];
    for (let f = 0; f < n; f++) {
      const mx = 0.5 * (out.ax[f] + out.bx[f]), my = 0.5 * (out.ay[f] + out.by[f]);
      let t = (Math.atan2(my - ccy, mx - ccx) + Math.PI) / TAU;
      t -= Math.floor(t);
      const b0 = Math.min(PAIR_BINS - 1, Math.floor(t * PAIR_BINS));
      let bb = b0;
      for (let d = 0; d <= PAIR_BINS / 2; d++) {
        const lo = (b0 - d + PAIR_BINS) % PAIR_BINS, hi = (b0 + d) % PAIR_BINS;
        if (st[lo + 1] > st[lo]) { bb = lo; break; }
        if (st[hi + 1] > st[hi]) { bb = hi; break; }
      }
      const len = st[bb + 1] - st[bb];
      if (len <= 0) continue;
      const idx = pix[st[bb] + ((rng() * len) | 0)];
      // inside the pixel but away from its border, so the 12-bit anchor quantisation keeps C on the same pixel
      out.cx[f] = ((idx % size) + 0.1 + 0.8 * rng()) * isz - 1;
      out.cy[f] = (((idx / size) | 0) + 0.1 + 0.8 * rng()) * isz - 1;
      out.hasC[f] = 1;
    }
  }

  // never NaN
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(out.ax[i])) out.ax[i] = ccx;
    if (!Number.isFinite(out.ay[i])) out.ay[i] = ccy;
    if (!Number.isFinite(out.bx[i])) out.bx[i] = ccx;
    if (!Number.isFinite(out.by[i])) out.by[i] = ccy;
    if (!Number.isFinite(out.cx[i]) || !Number.isFinite(out.cy[i])) { out.cx[i] = 0; out.cy[i] = 0; out.hasC[i] = 0; }
  }
  return out;
}
