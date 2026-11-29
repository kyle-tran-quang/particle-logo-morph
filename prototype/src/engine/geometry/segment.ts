/* ============================================================================
   segment.ts — cut the 512² pool into parts, thumbnails, automatic roles.   MAIN THREAD (thumbnails need DOM).

   labels: Uint16Array(size²), 0 = empty, otherwise partId+1; parts sorted by DESCENDING area (shapes mode).
   ========================================================================== */
import type { ArtworkSettings, PartInfo, RasterResult, Role, SegmentResult, SplitMode } from '../types';
import { ALPHA_SOLID, toHex } from './common';

const MAX_COMPONENTS = 4096;
/** only this many parts get a real thumbnail (the largest ones); the rest get '' — toDataURL is ~0.5 ms each */
const MAX_THUMBS = 96;
const THUMB = 64;

/* ---------------------------------------------------------------------------
   Connected components (two-pass union-find, 8-connected, iterative)
   ------------------------------------------------------------------------- */
interface Comps { id: Int32Array; n: number; area: Int32Array; cx: Float64Array; cy: Float64Array }

function labelComponents(data: Uint8ClampedArray, size: number): Comps {
  const N = size * size;
  const prov = new Int32Array(N);
  // a new provisional label needs no labelled W/N/NW/NE neighbour → at most every 2nd pixel of every 2nd row (≤ N/4)
  const parent = new Int32Array((N >> 2) + size + 8);
  let next = 1;
  const find = (x: number): number => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  const union = (a: number, b: number): void => {
    a = find(a); b = find(b);
    if (a === b) return;
    if (a < b) parent[b] = a; else parent[a] = b;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (data[i * 4 + 3] <= ALPHA_SOLID) continue;
      const w = x > 0 ? prov[i - 1] : 0;
      const n = y > 0 ? prov[i - size] : 0;
      const nw = x > 0 && y > 0 ? prov[i - size - 1] : 0;
      const ne = y > 0 && x < size - 1 ? prov[i - size + 1] : 0;
      let l = w || n || nw || ne;
      if (!l) { l = next; parent[next] = next; next++; } else {
        if (w && w !== l) union(l, w);
        if (n && n !== l) union(l, n);
        if (nw && nw !== l) union(l, nw);
        if (ne && ne !== l) union(l, ne);
      }
      prov[i] = l;
    }
  }
  // compact roots → 1..n and gather stats
  const rootId = new Int32Array(next);
  let n = 0;
  for (let l = 1; l < next; l++) if (find(l) === l) rootId[l] = ++n;
  const area = new Int32Array(n + 1);
  const sx = new Float64Array(n + 1), sy = new Float64Array(n + 1);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const p = prov[i];
      if (!p) continue;
      const id = rootId[find(p)];
      prov[i] = id;
      area[id]++; sx[id] += x + 0.5; sy[id] += y + 0.5;
    }
  }
  const cx = new Float64Array(n + 1), cy = new Float64Array(n + 1);
  for (let c = 1; c <= n; c++) { cx[c] = sx[c] / area[c] / size * 2 - 1; cy[c] = sy[c] / area[c] / size * 2 - 1; }
  return { id: prov, n, area, cx, cy };
}

/** For each small component, the nearest kept component by centroid distance (32×32 bucket grid, expanding rings). */
function nearestKept(keptIds: number[], smallIds: number[], c: Comps): Int32Array {
  const G = 32, cs = 2 / G;
  const cell = (v: number) => Math.min(G - 1, Math.max(0, Math.floor((v + 1) / cs)));
  const buckets: number[][] = Array.from({ length: G * G }, () => []);
  for (const k of keptIds) buckets[cell(c.cy[k]) * G + cell(c.cx[k])].push(k);
  const out = new Int32Array(c.n + 1);
  for (const s of smallIds) {
    const gx = cell(c.cx[s]), gy = cell(c.cy[s]);
    let best = keptIds[0], bd = Infinity;
    for (let r = 0; r <= G; r++) {
      if (bd <= (r - 1) * cs) break; // nothing in ring r can beat the current best
      for (let yy = Math.max(0, gy - r); yy <= Math.min(G - 1, gy + r); yy++) {
        const fullRow = r === 0 || yy === gy - r || yy === gy + r;
        for (let xx = Math.max(0, gx - r); xx <= Math.min(G - 1, gx + r); xx += fullRow ? 1 : 2 * r) {
          for (const k of buckets[yy * G + xx]) {
            const d = Math.hypot(c.cx[k] - c.cx[s], c.cy[k] - c.cy[s]);
            if (d < bd) { bd = d; best = k; }
          }
        }
      }
    }
    out[s] = best;
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Part statistics + thumbnails
   ------------------------------------------------------------------------- */
function summarise(data: Uint8ClampedArray, size: number, labels: Uint16Array, n: number, withThumbs = true): PartInfo[] {
  const area = new Float64Array(n), sx = new Float64Array(n), sy = new Float64Array(n);
  const x0 = new Int32Array(n).fill(size), y0 = new Int32Array(n).fill(size);
  const x1 = new Int32Array(n).fill(-1), y1 = new Int32Array(n).fill(-1);
  const sa = new Float64Array(n), sr = new Float64Array(n), sg = new Float64Array(n), sb = new Float64Array(n);
  const nt = withThumbs ? Math.min(n, MAX_THUMBS) : 0;
  const f = size / THUMB;
  const acc = new Float32Array(nt * THUMB * THUMB * 4);
  for (let y = 0; y < size; y++) {
    const ty = Math.min(THUMB - 1, Math.floor(y / f));
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const l = labels[i];
      if (!l) continue;
      const p = l - 1;
      area[p]++; sx[p] += x + 0.5; sy[p] += y + 0.5;
      if (x < x0[p]) x0[p] = x;
      if (x > x1[p]) x1[p] = x;
      if (y < y0[p]) y0[p] = y;
      if (y > y1[p]) y1[p] = y;
      const a = data[i * 4 + 3];
      sa[p] += a; sr[p] += data[i * 4] * a; sg[p] += data[i * 4 + 1] * a; sb[p] += data[i * 4 + 2] * a;
      if (p < nt) {
        const o = ((p * THUMB + ty) * THUMB + Math.min(THUMB - 1, Math.floor(x / f))) * 4;
        acc[o] += data[i * 4] * a; acc[o + 1] += data[i * 4 + 1] * a; acc[o + 2] += data[i * 4 + 2] * a; acc[o + 3] += a;
      }
    }
  }

  const thumbs: string[] = new Array<string>(n).fill('');
  if (nt > 0) {
    const c = document.createElement('canvas');
    c.width = c.height = THUMB;
    const ctx = c.getContext('2d');
    if (ctx) {
      const img = ctx.createImageData(THUMB, THUMB);
      const norm = 1 / (f * f); // sum of alpha over f² pixels → mean alpha (0..255)
      for (let p = 0; p < nt; p++) {
        const d = img.data;
        for (let q = 0; q < THUMB * THUMB; q++) {
          const o = (p * THUMB * THUMB + q) * 4;
          const s = acc[o + 3];
          if (s > 0) {
            d[q * 4] = acc[o] / s; d[q * 4 + 1] = acc[o + 1] / s; d[q * 4 + 2] = acc[o + 2] / s;
            d[q * 4 + 3] = Math.min(255, s * norm);
          } else { d[q * 4] = d[q * 4 + 1] = d[q * 4 + 2] = d[q * 4 + 3] = 0; }
        }
        ctx.putImageData(img, 0, 0);
        thumbs[p] = c.toDataURL('image/png');
      }
    }
  }

  const parts: PartInfo[] = [];
  for (let p = 0; p < n; p++) {
    const ar = area[p];
    parts.push({
      id: p,
      area: ar,
      centroid: ar > 0 ? [sx[p] / ar / size * 2 - 1, sy[p] / ar / size * 2 - 1] : [0, 0],
      bbox: ar > 0
        ? [x0[p] / size * 2 - 1, y0[p] / size * 2 - 1, (x1[p] + 1) / size * 2 - 1, (y1[p] + 1) / size * 2 - 1]
        : [0, 0, 0, 0],
      color: sa[p] > 0 ? toHex(sr[p] / sa[p], sg[p] / sa[p], sb[p] / sa[p]) : '#ffffff',
      thumb: thumbs[p],
    });
  }
  return parts;
}

/* ---------------------------------------------------------------------------
   Modes
   ------------------------------------------------------------------------- */
function segmentShapes(data: Uint8ClampedArray, size: number, minArea: number): { labels: Uint16Array; n: number } {
  const c = labelComponents(data, size);
  const labels = new Uint16Array(size * size);
  if (c.n === 0) return { labels, n: 0 };

  let total = 0;
  for (let k = 1; k <= c.n; k++) total += c.area[k];
  const thr = Math.max(0, minArea) * total;

  const order: number[] = Array.from({ length: c.n }, (_, i) => i + 1).sort((a, b) => c.area[b] - c.area[a] || a - b);
  const kept: number[] = [], small: number[] = [];
  for (let r = 0; r < order.length; r++) {
    const k = order[r];
    if (r === 0 || (r < MAX_COMPONENTS && c.area[k] >= thr)) kept.push(k); else small.push(k);
  }
  const target = new Int32Array(c.n + 1);
  for (const k of kept) target[k] = k;
  if (small.length) {
    const near = nearestKept(kept, small, c);
    for (const s of small) target[s] = near[s];
  }
  const finalArea = new Float64Array(c.n + 1);
  for (let k = 1; k <= c.n; k++) finalArea[target[k]] += c.area[k];
  const ranked = kept.slice().sort((a, b) => finalArea[b] - finalArea[a] || a - b);
  const newId = new Int32Array(c.n + 1);
  ranked.forEach((k, i) => { newId[k] = i + 1; });
  for (let i = 0; i < labels.length; i++) {
    const id = c.id[i];
    if (id) labels[i] = newId[target[id]];
  }
  return { labels, n: ranked.length };
}

/** Roles proposed by the segmenter itself (radial mode: part numbering shifts if a region is empty). */
const radialRoles = new WeakMap<SegmentResult, Role[]>();

function segmentRadial(
  data: Uint8ClampedArray, size: number, coreFrac: number, splitAngle: number,
): { labels: Uint16Array; n: number; roles: Role[] } {
  const N = size * size;
  let cnt = 0, sx = 0, sy = 0, x0 = size, y0 = size, x1 = -1, y1 = -1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[(y * size + x) * 4 + 3] <= ALPHA_SOLID) continue;
      cnt++; sx += x + 0.5; sy += y + 0.5;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  const labels = new Uint16Array(N);
  if (!cnt) return { labels, n: 0, roles: [] };
  const cx = sx / cnt, cy = sy / cnt; // pixel units
  const half = Math.max(x1 + 1 - x0, y1 + 1 - y0) / 2; // art half-extent in px
  const R = Math.min(0.9, Math.max(0.02, coreFrac)) * half;
  const sa = Math.sin(splitAngle), ca = Math.cos(splitAngle);
  // temp codes: 1 core, 2 side>=0, 3 side<0
  const code = new Uint8Array(N);
  const area = [0, 0, 0, 0], ay = [0, 0, 0, 0], ax = [0, 0, 0, 0];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (data[i * 4 + 3] <= ALPHA_SOLID) continue;
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      const c = dx * dx + dy * dy < R * R ? 1 : dx * sa - dy * ca >= 0 ? 2 : 3;
      code[i] = c; area[c]++; ax[c] += x; ay[c] += y;
    }
  }
  // order the two halves: smaller centroid y (then x) first → capA
  let hA = 2, hB = 3;
  if (area[2] && area[3]) {
    const dy = ay[2] / area[2] - ay[3] / area[3], dx = ax[2] / area[2] - ax[3] / area[3];
    if (dy > 1e-3 * size || (Math.abs(dy) <= 1e-3 * size && dx > 0)) { hA = 3; hB = 2; }
  }
  const map = [0, 0, 0, 0];
  const roles: Role[] = [];
  let n = 0;
  if (area[1]) { map[1] = ++n; roles.push('core'); }
  if (area[hA]) { map[hA] = ++n; roles.push(area[hB] ? 'capA' : 'flat'); }
  if (area[hB]) { map[hB] = ++n; roles.push(area[hA] ? 'capB' : 'flat'); }
  for (let i = 0; i < N; i++) if (code[i]) labels[i] = map[code[i]];
  return { labels, n, roles };
}

/* ---------------------------------------------------------------------------
   Public
   ------------------------------------------------------------------------- */
export function segmentArtwork(raster: RasterResult, art: ArtworkSettings): SegmentResult {
  const { pool, size } = raster;
  if (art.splitMode === 'radial') {
    const r = segmentRadial(pool, size, art.coreFrac, art.splitAngle);
    const seg: SegmentResult = { labels: r.labels, parts: summarise(pool, size, r.labels, r.n) };
    radialRoles.set(seg, r.roles);
    return seg;
  }
  const r = segmentShapes(pool, size, art.minArea);
  return { labels: r.labels, parts: summarise(pool, size, r.labels, r.n) };
}

/**
 * Number of parts the 'shapes' segmenter yields for `minArea` (connected components after merging the small ones).
 * Pure / DOM-free: used by fitArtwork.
 */
export function countParts(data: Uint8ClampedArray, size: number, minArea: number): number {
  return segmentShapes(data, size, minArea).n;
}

/**
 * Each cap must be at least this share of the largest part. Guards against art where one big connected blob swallows
 * the logo and the "caps" are stray dots (e.g. the watsonx icon: caps ≈ 5 % of the blob). Maximo's caps are ≥ 100 % of it.
 */
const CAP_MIN_REL_AREA = 0.15;

/**
 * Runs the 'shapes' segmenter once with thumbnail-free part statistics (DOM-free, safe in a worker / Node) and reports
 * the part count plus whether autoRoles() would find a core and both caps that are substantial parts of the artwork.
 * One labelling pass for both answers.
 */
export function shapesSplitInfo(raster: RasterResult, minArea: number): { parts: number; coreAndCaps: boolean } {
  const { pool, size } = raster;
  const r = segmentShapes(pool, size, minArea);
  if (r.n === 0) return { parts: 0, coreAndCaps: false };
  const seg: SegmentResult = { labels: r.labels, parts: summarise(pool, size, r.labels, r.n, false) };
  const roles = autoRoles(seg, 'shapes');
  const a = roles.indexOf('capA'), b = roles.indexOf('capB');
  if (!roles.includes('core') || a < 0 || b < 0) return { parts: r.n, coreAndCaps: false };
  const maxArea = Math.max(...seg.parts.map((p) => p.area));
  const capsBigEnough = Math.min(seg.parts[a].area, seg.parts[b].area) >= CAP_MIN_REL_AREA * maxArea;
  return { parts: r.n, coreAndCaps: capsBigEnough };
}

/** True iff the 'shapes' split with `minArea` would give autoRoles() a core plus both caps. DOM-free. */
export function shapesHaveCoreAndCaps(raster: RasterResult, minArea: number): boolean {
  return shapesSplitInfo(raster, minArea).coreAndCaps;
}

/**
 * Default role of every part.
 *  radial : [core, capA, capB]
 *  shapes : n=1 → flat; n=2 → capA/capB; n≥3 → core = the compact, centred part nearest the union centroid;
 *           caps = the two largest remaining parts (capA = smaller centroid y, tie → smaller x); rest flat.
 */
export function autoRoles(seg: SegmentResult, mode: SplitMode): Role[] {
  const parts = seg.parts, n = parts.length;
  if (n === 0) return [];
  if (mode === 'radial') {
    const r = radialRoles.get(seg);
    if (r && r.length === n) return r.slice();
    return n >= 3 ? ['core', 'capA', 'capB', ...new Array<Role>(n - 3).fill('flat')] : n === 2 ? ['capA', 'capB'] : ['flat'];
  }
  if (n === 1) return ['flat'];
  const byY = (a: number, b: number): [number, number] => {
    const pa = parts[a].centroid, pb = parts[b].centroid;
    return Math.abs(pa[1] - pb[1]) > 1e-4 ? (pa[1] < pb[1] ? [a, b] : [b, a]) : pa[0] <= pb[0] ? [a, b] : [b, a];
  };
  if (n === 2) {
    const [a, b] = byY(0, 1);
    const r: Role[] = ['flat', 'flat'];
    r[a] = 'capA'; r[b] = 'capB';
    return r;
  }
  let tot = 0, ux = 0, uy = 0, maxArea = 0;
  for (const p of parts) { tot += p.area; ux += p.centroid[0] * p.area; uy += p.centroid[1] * p.area; maxArea = Math.max(maxArea, p.area); }
  ux /= tot; uy /= tot;
  // core: closest to the union centroid, bbox centred on it and compact/round; ignore specks (< 5 % of the largest part)
  let core = -1, best = Infinity;
  parts.forEach((p, i) => {
    if (p.area < 0.05 * maxArea) return;
    const dc = Math.hypot(p.centroid[0] - ux, p.centroid[1] - uy);
    const db = Math.hypot((p.bbox[0] + p.bbox[2]) / 2 - ux, (p.bbox[1] + p.bbox[3]) / 2 - uy);
    const w = Math.max(1e-3, p.bbox[2] - p.bbox[0]), h = Math.max(1e-3, p.bbox[3] - p.bbox[1]);
    const score = dc + db + 0.15 * Math.abs(Math.log(w / h));
    if (score < best) { best = score; core = i; }
  });
  const rest = parts.map((_, i) => i).filter((i) => i !== core).sort((a, b) => parts[b].area - parts[a].area || a - b);
  const roles: Role[] = new Array<Role>(n).fill('flat');
  if (core >= 0) roles[core] = 'core';
  const [a, b] = byY(rest[0], rest[1]);
  roles[a] = 'capA'; roles[b] = 'capB';
  return roles;
}
