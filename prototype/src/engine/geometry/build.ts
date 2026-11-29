/* ============================================================================
   build.ts — pure function: pool + labels + roles + options → GeometryResult.
   No DOM, no globals; runs inside the worker (and, in tests, on the main thread).

   Generalised port of `rasterPool` + `initParticles` from maximo-sandwich-square-pan.html.

   Pipeline
   1. pixels → per-role pools of "band" (edge) and "inner" pixels. A pixel is an edge pixel when any of its
      4 neighbours at distance R=3 px carries a different label (outside the frame counts as different).
   2. derived values (see `derive`)
   3. particle plan: layers {type,k,pool,share}; shares are normalised to sum to 1 and converted to integer
      counts with the largest-remainder method, so Σ counts == options.count exactly.
   4. Fisher–Yates permutation of the particle slots is drawn FIRST, then particles are written straight into
      their final (shuffled) slot ⇒ any prefix of the output is an unbiased subsample, at the cost of one pass.
   5. flat-icon gain gq by density normalisation on a 256² grid (exactly like the CPU file).

   Output layout per particle (a0..a3, see types.ts): a0 = [px,py,qx,qy], a1 = [type,k,delay,gain], a3 = [r,g,b,jitter].
   a2 = [r,g,b,gq] for every type EXCEPT T_FUNNEL, where a2 = [packAnchor(A), packAnchor(B), wp, gq]: A/B are the ends of a
   "filament" (a pixel on capA → a pixel on capB) used by the tunnel/filaments connector modes, and wp = 0 (no waypoint) or
   packAnchor(C) + 1 where C is a waypoint on the core outline (only for recipes with `waypoint`). The default recipe
   (angle pairing, mixed anchors, no waypoint, 900 strands) builds its filaments before the particle loop from a separate
   RNG (`rand2`, seed ^ 0x9e3779b9: B at a similar angle about the core centre). Any other `BuildOptions.filament` recipe
   is delegated to `pairStrands` (pairing.ts, own RNG seed ^ 0x517cc1b7); it fills `recipe.count` strands. Either way
   the main `rand` stream — and so a0, a1, a3 and a2.w — is identical for every recipe; only a2.xyz of funnel particles
   changes. Per funnel particle `rand2` is always drawn in the same order (strand pick, then four anchor jitters).
   Waypoint anchors C get NO jitter (they stay exactly on their core outline pixel).
   ========================================================================== */
import type { BuildOptions, Derived, FilamentRecipe, GeometryResult, Role } from '../types';
import { RHO_BINS, T_CAP_A, T_CAP_B, T_CORE, T_DISC_FACE, T_DISC_RIM, T_FUNNEL } from '../types';
import { packAnchor } from '../anchors';
import { DEFAULT_FILAMENT } from '../defaults';
import { ALPHA_SOLID, clamp, mulberry32, toHex } from './common';
import { pairStrands } from './pairing';

export interface BuildInput {
  size: number;
  /** RGBA non-premultiplied, size*size*4 */
  pool: Uint8ClampedArray;
  /** size*size, 0 = empty else partId+1 */
  labels: Uint16Array;
  roles: Role[];
  options: BuildOptions;
  /** single-layer artwork: every solid pixel is used for both outer layers (no centre layer) */
  duplicate?: boolean;
}

const EDGE_R = 3;
const TAU = Math.PI * 2;
/** CPU reference shares (fraction of all particles) */
const SHARE_CAP = 0.2, SHARE_MID = 0.06, SHARE_DISC = 0.025, DISC_RIM_FRAC = 0.55;
/** gains (a1.w) */
const G_CAP_RIM = 1.35, G_CAP_IN = 0.72, G_MID_RIM = 1.6, G_MID_IN = 1.15, G_DISC_RIM = 1.5, G_DISC_FACE = 0.34;
/** density-normalisation grid + screen pixels per unit at 1080p (S = 238) */
const GN = 256, CELL_PX = Math.pow((2 / GN) * 238, 2);
const ANG_BINS = 360;
/** connector filaments of the DEFAULT recipe: anchor pairs (A on capA → B on capB), angular bins of capB, angle jitter (rad), per-particle anchor jitter (unit) */
const FILAMENTS = 900, FIL_BINS = 64, FIL_ANG_JITTER = 0.6, FIL_JITTER = 0.008;
const FIL_COUNT_MIN = 100, FIL_COUNT_MAX = 3000;

/** validated copy of `BuildOptions.filament` (old saves lack it; fields are clamped / defaulted) */
function sanitiseRecipe(r: Partial<FilamentRecipe> | undefined): FilamentRecipe {
  const d = DEFAULT_FILAMENT;
  const src = r ?? d;
  return {
    pairing: src.pairing === 'rank' || src.pairing === 'congruent' || src.pairing === 'angle' ? src.pairing : d.pairing,
    anchors: src.anchors === 'edge' || src.anchors === 'fill' || src.anchors === 'mixed' ? src.anchors : d.anchors,
    waypoint: src.waypoint === true,
    count: Math.max(FIL_COUNT_MIN, Math.min(FIL_COUNT_MAX, Math.round(fin(src.count as number, d.count)))),
  };
}

/* ---------------------------------------------------------------------------
   derived-value tuning (documented constants)
   - MOUTH_FACTOR: funnel mouth = factor × 95th-percentile distance of the cap pixels from the core centre.
     Maximo's p95 is 0.910; 0.945 lands the mouth on the CPU file's 0.86. A guard keeps mouth ≥ 1.25·neck.
   - NECK_FALLBACK / MID_FALLBACK: with no core, neck = 0.3·mouth, coreMidRadius = 0.8·neck.
   - COLOUR_TAIL: cap end colours = mean colour of the most extreme 1 % of cap pixels along the principal
     colour axis (a gradient's mean is a muddy mid-tone; its ends are the brand colours).
   ------------------------------------------------------------------------- */
const MOUTH_FACTOR = 0.945;
/* Funnel envelope guard: whatever the artwork measures, the funnel must read as an hourglass that fits the frame
   (unit frame spans ±1). Measured mouth and neck are clamped into these bounds:
   - MOUTH_MIN/MAX: mouth radius ∈ [0.55, 0.95] (frame fit).
   - NECK_RATIO_MIN/MAX: neck ∈ [0.2, 0.55] × mouth.
   These were Maximo-tuned as [0.7, 0.92] and [0.3, 0.42]; the bands are now wider so that outlier artworks (small or
   oversized marks, fat or thin cores) are fitted rather than blindly pulled to the old band. Values that already lay
   inside the old bands (Maximo: neck 0.312, mouth 0.86, ratio 0.365) are not touched by either clamp, so they are
   unchanged. The per-angle silhouette (rhoNeck/rhoMouth, see `buildRhoTable`) is independent of these radii. */
const MOUTH_MIN = 0.55, MOUTH_MAX = 0.95;
const NECK_RATIO_MIN = 0.2, NECK_RATIO_MAX = 0.55;
/* rho tables: per-angle p95 distance, p95 of a bin's pixels; no entry may fall below RHO_MIN so the funnel never collapses */
const RHO_MIN = 0.15, RHO_HB = 1024, RHO_HW = 0.003;
const COLOUR_TAIL = 0.01;
const NECK_FALLBACK = 0.3;
const MID_FALLBACK = 0.8;

interface Pool { band: Int32Array; inner: Int32Array }
const EMPTY_I32 = new Int32Array(0);
const emptyPool = (): Pool => ({ band: EMPTY_I32, inner: EMPTY_I32 });
const poolSize = (p: Pool): number => p.band.length + p.inner.length;
const concat = (a: Int32Array, b: Int32Array): Int32Array => {
  const o = new Int32Array(a.length + b.length);
  o.set(a); o.set(b, a.length);
  return o;
};
const mergePools = (ps: Pool[]): Pool => {
  let band: Int32Array = EMPTY_I32, inner: Int32Array = EMPTY_I32;
  for (const p of ps) { band = concat(band, p.band); inner = concat(inner, p.inner); }
  return { band, inner };
};

const GRP_CAPA = 0, GRP_CAPB = 1, GRP_CORE = 2, GRP_FLAT = 3;
const ROLE_GROUP: Record<Role, number> = { capA: GRP_CAPA, capB: GRP_CAPB, core: GRP_CORE, flat: GRP_FLAT };

function fin(n: number, d: number): number { return Number.isFinite(n) ? n : d; }

/* ---------------------------------------------------------------------------
   Angular radius table (RHO_BINS entries) of the pixels in `pools` around (ccx, ccy), unit coords.
   Bin index uses the same convention as the shader / `binOf`: floor(((atan2(dy,dx)+π)/2π)·N).
   Per bin: p95 of pixel distances (per-bin histogram, O(pixels)); empty bins take the nearest filled bin on the
   circle; 3-tap circular blur [¼,½,¼]; normalised to max = 1; floored at RHO_MIN. All ones when nothing measurable.
   ------------------------------------------------------------------------- */
function buildRhoTable(size: number, ccx: number, ccy: number, pools: Pool[]): Float32Array {
  const out = new Float32Array(RHO_BINS).fill(1);
  const hist = new Int32Array(RHO_BINS * (RHO_HB + 1));
  const total = new Int32Array(RHO_BINS);
  let any = 0;
  for (const p of pools) {
    for (const arr of [p.band, p.inner]) {
      for (let j = 0; j < arr.length; j++) {
        const idx = arr[j];
        const dx = ((idx % size) + 0.5) / size * 2 - 1 - ccx, dy = (((idx / size) | 0) + 0.5) / size * 2 - 1 - ccy;
        const b = Math.max(0, Math.min(RHO_BINS - 1, Math.floor(((Math.atan2(dy, dx) + Math.PI) / TAU) * RHO_BINS)));
        hist[b * (RHO_HB + 1) + Math.min(RHO_HB, (Math.hypot(dx, dy) / RHO_HW) | 0)]++;
        total[b]++; any++;
      }
    }
  }
  if (any === 0) return out;
  const r = new Float32Array(RHO_BINS);
  const filled = new Uint8Array(RHO_BINS);
  for (let b = 0; b < RHO_BINS; b++) {
    if (!total[b]) continue;
    const base = b * (RHO_HB + 1), need = 0.95 * total[b];
    let acc = 0;
    for (let k = 0; k <= RHO_HB; k++) { acc += hist[base + k]; if (acc >= need) { r[b] = (k + 0.5) * RHO_HW; break; } }
    filled[b] = 1;
  }
  const src = new Float32Array(RHO_BINS);
  for (let b = 0; b < RHO_BINS; b++) {
    if (filled[b]) { src[b] = r[b]; continue; }
    for (let d = 1; d <= RHO_BINS / 2; d++) {
      const lo = (b - d + RHO_BINS) % RHO_BINS, hi = (b + d) % RHO_BINS;
      if (filled[lo]) { src[b] = r[lo]; break; }
      if (filled[hi]) { src[b] = r[hi]; break; }
    }
  }
  let mx = 0;
  for (let b = 0; b < RHO_BINS; b++) {
    out[b] = 0.25 * src[(b - 1 + RHO_BINS) % RHO_BINS] + 0.5 * src[b] + 0.25 * src[(b + 1) % RHO_BINS];
    if (out[b] > mx) mx = out[b];
  }
  if (!(mx > 0)) return out.fill(1);
  for (let b = 0; b < RHO_BINS; b++) out[b] = Math.max(RHO_MIN, out[b] / mx);
  return out;
}

/* ---------------------------------------------------------------------------
   Result for an artwork with nothing in it (analyse() rejects those; this is just a safety net)
   ------------------------------------------------------------------------- */
function emptyResult(): GeometryResult {
  const a1 = new Float32Array(4);
  a1[0] = T_CORE;
  return {
    count: 1, a0: new Float32Array(4), a1, a2: new Float32Array(4), a3: new Float32Array(4),
    derived: {
      half: 4, neck: 0.312, mouth: 0.86, coreMidRadius: 0.25, coreCentre: [0, 0], hasCore: false, hasCaps: false,
      colors: { a: '#a56eff', b: '#0043ce', core: '#ffffff' },
      rhoNeck: new Float32Array(RHO_BINS).fill(1), rhoMouth: new Float32Array(RHO_BINS).fill(1),
    },
  };
}

export function buildGeometry(inp: BuildInput): GeometryResult {
  const { size, pool: data, labels, roles } = inp;
  const duplicate = !!inp.duplicate;
  const o = inp.options;
  const count = Math.max(1, Math.min(4_000_000, Math.round(fin(o.count, 300000))));
  const rimRatio = clamp(fin(o.rimRatio, 0.42));
  const discs = Math.max(0, Math.min(8, Math.round(fin(o.discs, 3))));
  const funnelShare = clamp(fin(o.funnelShare, 0.36), 0, 0.7);
  const flatExposure = Math.max(0.01, fin(o.flatExposure, 2));
  const half = discs + 1;
  const recipe = sanitiseRecipe(o.filament);
  const isDefaultRecipe = recipe.pairing === 'angle' && recipe.anchors === 'mixed' && !recipe.waypoint && recipe.count === FILAMENTS;
  const rand = mulberry32(Math.round(fin(o.seed, 7)));
  const N = size * size;

  /* ---- 1. role statistics ------------------------------------------------------------------ */
  const roleOfLabel = new Uint8Array(65537).fill(GRP_FLAT);
  for (let l = 1; l <= roles.length && l < 65537; l++) roleOfLabel[l] = ROLE_GROUP[roles[l - 1]] ?? GRP_FLAT;

  const roleCount = [0, 0, 0, 0];
  const colSum = [0, 0, 0, 0], colR = [0, 0, 0, 0], colG = [0, 0, 0, 0], colB = [0, 0, 0, 0]; // alpha-weighted
  let solidTotal = 0, allSx = 0, allSy = 0;
  let coreSx = 0, coreSy = 0;
  for (let i = 0, y = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i++) {
      const l = labels[i];
      if (!l || data[i * 4 + 3] <= ALPHA_SOLID) continue;
      const g = roleOfLabel[l];
      const a = data[i * 4 + 3];
      roleCount[g]++;
      colSum[g] += a; colR[g] += data[i * 4] * a; colG[g] += data[i * 4 + 1] * a; colB[g] += data[i * 4 + 2] * a;
      solidTotal++; allSx += x + 0.5; allSy += y + 0.5;
      if (g === GRP_CORE) { coreSx += x + 0.5; coreSy += y + 0.5; }
    }
  }
  if (solidTotal === 0) return emptyResult();

  const hasCore = roleCount[GRP_CORE] > 0 && !duplicate;
  const hasCaps = duplicate || (roleCount[GRP_CAPA] > 0 && roleCount[GRP_CAPB] > 0);
  // coreCentre: area-weighted centroid of core pixels, or of everything when there is no core
  const ccx = hasCore ? (coreSx / roleCount[GRP_CORE]) / size * 2 - 1 : (allSx / solidTotal) / size * 2 - 1;
  const ccy = hasCore ? (coreSy / roleCount[GRP_CORE]) / size * 2 - 1 : (allSy / solidTotal) / size * 2 - 1;

  /* ---- 2. pools (band / inner) per role group ---------------------------------------------- */
  // kind: 0 empty, 1 inner, 2 band.  A pixel is "band" when a 4-neighbour at distance R has another label.
  const kind = new Uint8Array(N);
  const cnt = new Int32Array(8); // [group*2 + (kind-1)]
  const R = EDGE_R;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const l = labels[i];
      if (!l || data[i * 4 + 3] <= ALPHA_SOLID) continue;
      const edge = x < R || x >= size - R || y < R || y >= size - R ||
        labels[i - R] !== l || labels[i + R] !== l || labels[i - R * size] !== l || labels[i + R * size] !== l;
      kind[i] = edge ? 2 : 1;
      cnt[roleOfLabel[l] * 2 + (edge ? 1 : 0)]++;
    }
  }
  const rolePools: Pool[] = [0, 1, 2, 3].map((g) => ({ inner: new Int32Array(cnt[g * 2]), band: new Int32Array(cnt[g * 2 + 1]) }));
  const fillPos = new Int32Array(8);
  for (let i = 0; i < N; i++) {
    const k = kind[i];
    if (!k) continue;
    const g = roleOfLabel[labels[i]];
    const slot = g * 2 + (k === 2 ? 1 : 0);
    (k === 2 ? rolePools[g].band : rolePools[g].inner)[fillPos[slot]++] = i;
  }
  const allPool = mergePools(rolePools);
  // with no complete cap pair, any cap pixels are treated as flat artwork
  // duplicate: the whole logo is both outer layers, so both caps sample the same pixels and there is no centre layer
  const capsA = duplicate ? allPool : hasCaps ? rolePools[GRP_CAPA] : emptyPool();
  const capsB = duplicate ? allPool : hasCaps ? rolePools[GRP_CAPB] : emptyPool();
  const corePool = duplicate ? emptyPool() : rolePools[GRP_CORE];
  const midPool = duplicate ? emptyPool() : mergePools(hasCaps ? [corePool, rolePools[GRP_FLAT]] : rolePools);

  /* ---- 3. derived values ------------------------------------------------------------------- */
  const avgHex = (g: number, fallback: string): string =>
    colSum[g] > 0 ? toHex(colR[g] / colSum[g], colG[g] / colSum[g], colB[g] / colSum[g]) : fallback;
  let hexA0 = colSum[GRP_CAPA] > 0 ? avgHex(GRP_CAPA, '') : '';
  let hexB0 = colSum[GRP_CAPB] > 0 ? avgHex(GRP_CAPB, '') : '';
  if (duplicate) {
    // the logo is both outer layers: its own average colour is the colour of both ends
    hexA0 = hexB0 = avgHex(GRP_FLAT, '');
  } else if (hasCaps) {
    const ends = capEndColours();
    if (ends) { hexA0 = ends[0]; hexB0 = ends[1]; }
  }
  const colors = {
    a: hexA0 || hexB0 || '#a56eff',
    b: hexB0 || hexA0 || '#0043ce',
    core: avgHex(GRP_CORE, '#ffffff'),
  };
  // The funnel and discs blend from `core` to the cap colours additively on black, so a dark core
  // (e.g. IBM navy #001d6c) would make the neck vanish. Lift it to a bright tint of the cap gradient.
  {
    const rgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const [cr, cg, cb] = rgb(colors.core);
    if ((0.2126 * cr + 0.7152 * cg + 0.0722 * cb) / 255 < 0.35) {
      const ca = rgb(colors.a), cbb = rgb(colors.b);
      const t = [0, 1, 2].map((i) => (ca[i] + cbb[i]) / 2 + (255 - (ca[i] + cbb[i]) / 2) * 0.6);
      colors.core = toHex(t[0], t[1], t[2]);
    }
  }

  /** Principal colour axis of all opaque cap pixels; returns [capA end, capB end] or null when the caps are ~flat colour. */
  function capEndColours(): [string, string] | null {
    const px: number[] = [];
    for (const p of [capsA, capsB]) for (const arr of [p.band, p.inner]) for (let j = 0; j < arr.length; j++) if (data[arr[j] * 4 + 3] >= 200) px.push(arr[j]);
    const n = px.length;
    if (n < 32) return null;
    let mr = 0, mg = 0, mb = 0;
    for (let j = 0; j < n; j++) { const b = px[j] * 4; mr += data[b]; mg += data[b + 1]; mb += data[b + 2]; }
    mr /= n; mg /= n; mb /= n;
    let crr = 0, crg = 0, crb = 0, cgg = 0, cgb = 0, cbb = 0;
    for (let j = 0; j < n; j++) {
      const b = px[j] * 4, r = data[b] - mr, g = data[b + 1] - mg, bl = data[b + 2] - mb;
      crr += r * r; crg += r * g; crb += r * bl; cgg += g * g; cgb += g * bl; cbb += bl * bl;
    }
    // power iteration (covariance is symmetric PSD)
    let vr = 0.577, vg = 0.577, vb = 0.577, lam = 0;
    for (let it = 0; it < 24; it++) {
      const r = crr * vr + crg * vg + crb * vb, g = crg * vr + cgg * vg + cgb * vb, b = crb * vr + cgb * vg + cbb * vb;
      lam = Math.hypot(r, g, b);
      if (lam < 1e-9) return null;
      vr = r / lam; vg = g / lam; vb = b / lam;
    }
    if (Math.sqrt(lam / n) < 14) return null; // std-dev along the axis < 14/255 → effectively one colour
    const t = new Float32Array(n);
    let tmin = Infinity, tmax = -Infinity, tA = 0, nA = 0, tB = 0, nB = 0;
    for (let j = 0; j < n; j++) {
      const b = px[j] * 4;
      const v = (data[b] - mr) * vr + (data[b + 1] - mg) * vg + (data[b + 2] - mb) * vb;
      t[j] = v;
      if (v < tmin) tmin = v;
      if (v > tmax) tmax = v;
      const g = roleOfLabel[labels[px[j]]];
      if (g === GRP_CAPA) { tA += v; nA++; } else { tB += v; nB++; }
    }
    if (!(tmax > tmin)) return null;
    const flip = nA > 0 && nB > 0 && tA / nA > tB / nB; // capA's side of the axis becomes the low end
    const HBn = 256, hs = new Int32Array(HBn), k = (HBn - 1) / (tmax - tmin);
    for (let j = 0; j < n; j++) hs[((t[j] - tmin) * k) | 0]++;
    const lim = Math.max(1, Math.floor(COLOUR_TAIL * n));
    let lo = 0, accL = 0; while (lo < HBn - 1 && accL + hs[lo] < lim) accL += hs[lo++];
    let hi = HBn - 1, accH = 0; while (hi > 0 && accH + hs[hi] < lim) accH += hs[hi--];
    const lr = [0, 0, 0], hr = [0, 0, 0]; let ln = 0, hn2 = 0;
    for (let j = 0; j < n; j++) {
      const bin = ((t[j] - tmin) * k) | 0, b = px[j] * 4;
      if (bin <= lo) { lr[0] += data[b]; lr[1] += data[b + 1]; lr[2] += data[b + 2]; ln++; }
      else if (bin >= hi) { hr[0] += data[b]; hr[1] += data[b + 1]; hr[2] += data[b + 2]; hn2++; }
    }
    if (!ln || !hn2) return null;
    const L = toHex(lr[0] / ln, lr[1] / ln, lr[2] / ln), Hh = toHex(hr[0] / hn2, hr[1] / hn2, hr[2] / hn2);
    return flip ? [Hh, L] : [L, Hh];
  }

  const distOf = (idx: number): number => {
    const x = ((idx % size) + 0.5) / size * 2 - 1, y = (((idx / size) | 0) + 0.5) / size * 2 - 1;
    return Math.hypot(x - ccx, y - ccy);
  };
  // mouth: 0.92 × p95 of cap-pixel distances from the core centre (all pixels when no caps), via 0.002-wide histogram
  const HB = 1500, HW = 0.002;
  const hist = new Int32Array(HB + 1);
  let hn = 0;
  const addHist = (p: Pool) => {
    for (const arr of [p.band, p.inner]) for (let j = 0; j < arr.length; j++) { hist[Math.min(HB, (distOf(arr[j]) / HW) | 0)]++; hn++; }
  };
  if (hasCaps) { addHist(capsA); addHist(capsB); } else addHist(allPool);
  let acc = 0, p95 = 0;
  for (let b = 0; b <= HB; b++) { acc += hist[b]; if (acc >= 0.95 * hn) { p95 = (b + 1) * HW; break; } }
  let mouth = p95 > 0 ? MOUTH_FACTOR * p95 : 0.86;

  let neck = NECK_FALLBACK * mouth, coreMid = MID_FALLBACK * neck;
  if (hasCore) {
    let mx = 0, sum = 0, n = 0;
    for (const arr of [corePool.band, corePool.inner]) {
      for (let j = 0; j < arr.length; j++) { const d = distOf(arr[j]); if (d > mx) mx = d; sum += d; n++; }
    }
    neck = mx;
    coreMid = sum / n;
    mouth = Math.max(mouth, 1.25 * neck);
  }
  mouth = clamp(mouth, MOUTH_MIN, MOUTH_MAX);
  neck = clamp(neck, NECK_RATIO_MIN * mouth, NECK_RATIO_MAX * mouth);
  coreMid = Math.min(coreMid, neck);
  const derived: Derived = {
    half, neck: fin(neck, 0.312), mouth: fin(mouth, 0.86), coreMidRadius: fin(coreMid, 0.25),
    coreCentre: [ccx, ccy], hasCore, hasCaps, colors,
    rhoNeck: hasCore ? buildRhoTable(size, ccx, ccy, [corePool]) : new Float32Array(RHO_BINS).fill(1),
    rhoMouth: buildRhoTable(size, ccx, ccy, hasCaps ? [capsA, capsB] : [allPool]),
  };

  /* ---- 4. angular bins of the core (disc flat targets) ------------------------------------- */
  const doDiscs = hasCaps && hasCore && discs > 0;
  let binStart = new Int32Array(0), binPix = EMPTY_I32, nearestBin = new Int32Array(0);
  if (doDiscs) {
    binStart = new Int32Array(ANG_BINS + 1);
    binPix = new Int32Array(poolSize(corePool));
    const binOf = (idx: number): number => {
      const x = ((idx % size) + 0.5) / size * 2 - 1, y = (((idx / size) | 0) + 0.5) / size * 2 - 1;
      return Math.min(ANG_BINS - 1, Math.floor(((Math.atan2(y - ccy, x - ccx) + Math.PI) / TAU) * ANG_BINS));
    };
    const arrs = [corePool.band, corePool.inner];
    for (const arr of arrs) for (let j = 0; j < arr.length; j++) binStart[binOf(arr[j]) + 1]++;
    for (let b = 0; b < ANG_BINS; b++) binStart[b + 1] += binStart[b];
    const fp = binStart.slice(0, ANG_BINS);
    for (const arr of arrs) for (let j = 0; j < arr.length; j++) binPix[fp[binOf(arr[j])]++] = arr[j];
    nearestBin = new Int32Array(ANG_BINS);
    for (let b = 0; b < ANG_BINS; b++) {
      for (let d = 0; d <= ANG_BINS / 2; d++) {
        const lo = (b - d + ANG_BINS) % ANG_BINS, hi = (b + d) % ANG_BINS;
        if (binStart[lo + 1] > binStart[lo]) { nearestBin[b] = lo; break; }
        if (binStart[hi + 1] > binStart[hi]) { nearestBin[b] = hi; break; }
      }
    }
  }

  /* ---- 5. particle plan --------------------------------------------------------------------- */
  interface Layer { type: number; k: number; pool: Pool; share: number; n: number }
  const layers: Layer[] = [];
  if (hasCaps) {
    layers.push({ type: T_CAP_A, k: -half, pool: capsA, share: SHARE_CAP, n: 0 });
    layers.push({ type: T_CAP_B, k: half, pool: capsB, share: SHARE_CAP, n: 0 });
  }
  if (poolSize(midPool) > 0) layers.push({ type: T_CORE, k: 0, pool: midPool, share: SHARE_MID, n: 0 });
  if (doDiscs) {
    for (let k = -discs; k <= discs; k++) {
      if (k === 0) continue;
      layers.push({ type: T_DISC_RIM, k, pool: corePool, share: SHARE_DISC * DISC_RIM_FRAC, n: 0 });
      layers.push({ type: T_DISC_FACE, k, pool: corePool, share: SHARE_DISC * (1 - DISC_RIM_FRAC), n: 0 });
    }
  }
  if (hasCaps && funnelShare > 0) layers.push({ type: T_FUNNEL, k: 0, pool: allPool, share: funnelShare, n: 0 });

  // shares → integer counts (largest remainder) — Σ == count.
  // All nominal shares (caps 0.20, core/flat 0.06, discs 0.025, funnel = funnelShare) are normalised by their sum:
  // proportional shrink when Σ > 1, proportional growth when Σ < 1 (defaults: Σ = 0.97) or when layers are missing
  // (no caps ⇒ no funnel/discs ⇒ the flat icon gets everything).
  let shareSum = 0;
  for (const L of layers) shareSum += L.share;
  const rem: number[] = [];
  let given = 0;
  for (let i = 0; i < layers.length; i++) {
    const L = layers[i];
    const frac = L.share / shareSum;
    const ex = frac * count;
    L.n = Math.floor(ex);
    rem.push(ex - L.n);
    given += L.n;
  }
  const order = layers.map((_, i) => i).sort((a, b) => rem[b] - rem[a] || a - b);
  for (let r = 0; given < count; r++, given++) layers[order[r % order.length]].n++;

  /* ---- 6. sample ---------------------------------------------------------------------------- */
  // slot permutation first (Fisher–Yates) so the arrays come out shuffled
  const perm = new Uint32Array(count);
  for (let i = 0; i < count; i++) perm[i] = i;
  for (let i = count - 1; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    const t = perm[i]; perm[i] = perm[j]; perm[j] = t;
  }

  const a0 = new Float32Array(count * 4), a1 = new Float32Array(count * 4);
  const a2 = new Float32Array(count * 4), a3 = new Float32Array(count * 4);
  const inv255 = 1 / 255;
  const invSize2 = 2 / size;

  /* ---- 6a. filament anchor pairs (connector modes) ----------------------------------------------
     Built BEFORE the particle loop from a SEPARATE RNG so the main `rand` stream (and therefore a0, a1, a3 and a2.w)
     is untouched. Pair = (A on capA, B on capB at a similar angle about the core centre). Only when a funnel layer exists
     (⇒ hasCaps ⇒ both cap pools are non-empty; allPool is the defensive fallback). */
  const filN = isDefaultRecipe ? FILAMENTS : recipe.count;
  const filA = new Float32Array(filN * 2), filB = new Float32Array(filN * 2);
  const filC = new Float32Array(filN * 2), hasC = new Uint8Array(filN); // waypoints: only non-default recipes with `waypoint` and a core
  const rand2 = mulberry32((Math.round(fin(o.seed, 7)) ^ 0x9e3779b9) | 0);
  const hasFunnel = layers.some((L) => L.type === T_FUNNEL);
  if (hasFunnel && !isDefaultRecipe) {
    // non-default recipe: strands come from pairStrands (own RNG, seed ^ 0x517cc1b7); `rand` is untouched
    const ss = pairStrands({
      size, capA: capsA, capB: capsB, coreBand: corePool.band, all: allPool, cc: [ccx, ccy], rimRatio,
    }, recipe, Math.round(fin(o.seed, 7)));
    const m = Math.min(filN, ss.n);
    for (let f = 0; f < m; f++) {
      filA[f * 2] = ss.ax[f]; filA[f * 2 + 1] = ss.ay[f];
      filB[f * 2] = ss.bx[f]; filB[f * 2 + 1] = ss.by[f];
      filC[f * 2] = ss.cx[f]; filC[f * 2 + 1] = ss.cy[f];
      hasC[f] = ss.hasC[f];
    }
  }
  if (hasFunnel && isDefaultRecipe) {
    const poolA = poolSize(capsA) > 0 ? capsA : allPool;
    const poolB = poolSize(capsB) > 0 ? capsB : allPool;
    const pick2 = (p: Pool): number => {
      const useBand = rand2() < rimRatio;
      const arr = (useBand ? p.band.length > 0 : p.inner.length === 0) ? p.band : p.inner;
      return arr[(rand2() * arr.length) | 0];
    };
    // capB pixels (band + inner) binned by angle about (ccx, ccy): bin = floor(((atan2+π)/2π)·FIL_BINS), counting sort
    const fBin = (u: number, v: number): number =>
      Math.max(0, Math.min(FIL_BINS - 1, Math.floor(((Math.atan2(v - ccy, u - ccx) + Math.PI) / TAU) * FIL_BINS)));
    const fStart = new Int32Array(FIL_BINS + 1);
    const fPix = new Int32Array(poolSize(poolB));
    const bArrs = [poolB.band, poolB.inner];
    const binOfIdx = (idx: number): number => fBin(((idx % size) + 0.5) * invSize2 - 1, (((idx / size) | 0) + 0.5) * invSize2 - 1);
    for (const arr of bArrs) for (let j = 0; j < arr.length; j++) fStart[binOfIdx(arr[j]) + 1]++;
    for (let b = 0; b < FIL_BINS; b++) fStart[b + 1] += fStart[b];
    const fFill = fStart.slice(0, FIL_BINS);
    for (const arr of bArrs) for (let j = 0; j < arr.length; j++) fPix[fFill[binOfIdx(arr[j])]++] = arr[j];
    for (let f = 0; f < FILAMENTS; f++) {
      const ia = pick2(poolA);
      const ax = ((ia % size) + rand2()) * invSize2 - 1, ay = (((ia / size) | 0) + rand2()) * invSize2 - 1;
      // target angle = angle(A) ± 0.3 rad, wrapped onto the circle; nearest non-empty bin (both directions)
      let t = (Math.atan2(ay - ccy, ax - ccx) + (rand2() - 0.5) * FIL_ANG_JITTER + Math.PI) / TAU;
      t -= Math.floor(t);
      const b0 = Math.min(FIL_BINS - 1, Math.floor(t * FIL_BINS));
      let bb = b0;
      for (let d = 0; d <= FIL_BINS / 2; d++) {
        const lo = (b0 - d + FIL_BINS) % FIL_BINS, hi = (b0 + d) % FIL_BINS;
        if (fStart[lo + 1] > fStart[lo]) { bb = lo; break; }
        if (fStart[hi + 1] > fStart[hi]) { bb = hi; break; }
      }
      const len = fStart[bb + 1] - fStart[bb];
      const ib = len > 0 ? fPix[fStart[bb] + ((rand2() * len) | 0)] : ia;
      filA[f * 2] = ax; filA[f * 2 + 1] = ay;
      filB[f * 2] = ((ib % size) + rand2()) * invSize2 - 1; filB[f * 2 + 1] = (((ib / size) | 0) + rand2()) * invSize2 - 1;
    }
  }

  const pick = (p: Pool): number => {
    const useBand = rand() < rimRatio;
    const arr = (useBand ? p.band.length > 0 : p.inner.length === 0) ? p.band : p.inner;
    return arr[(rand() * arr.length) | 0];
  };
  const isBand = (p: Pool, idx: number): boolean => kind[idx] === 2 && p.band.length > 0;

  let slot = 0;
  for (const L of layers) {
    const ak = Math.abs(L.k);
    const type = L.type;
    for (let c = 0; c < L.n; c++, slot++) {
      const j = perm[slot] * 4;
      let px = 0, py = 0, qx = 0, qy = 0, gain = 1, ptype = type, kk = L.k;

      if (type === T_DISC_RIM || type === T_DISC_FACE) {
        let ang: number, p1: number;
        if (type === T_DISC_RIM) {
          const idx = pick(L.pool);
          const u = ((idx % size) + rand()) * invSize2 - 1, v = (((idx / size) | 0) + rand()) * invSize2 - 1;
          ang = Math.atan2(v - ccy, u - ccx);
          p1 = (Math.hypot(u - ccx, v - ccy) - derived.coreMidRadius) * 0.28;
          gain = G_DISC_RIM;
        } else {
          ang = rand() * TAU - Math.PI;
          p1 = Math.sqrt(rand()) * 0.97;
          gain = G_DISC_FACE;
        }
        const b0 = nearestBin[Math.min(ANG_BINS - 1, Math.max(0, Math.floor(((ang + Math.PI) / TAU) * ANG_BINS)))];
        const s0 = binStart[b0], len = binStart[b0 + 1] - s0;
        const qi = binPix[s0 + ((rand() * len) | 0)];
        qx = ((qi % size) + rand()) * invSize2 - 1; qy = (((qi / size) | 0) + rand()) * invSize2 - 1;
        px = ang; py = p1;
        const qb = qi * 4, qa = data[qb + 3] * inv255 * inv255;
        const r = data[qb] * qa, g = data[qb + 1] * qa, b = data[qb + 2] * qa;
        a2[j] = r; a2[j + 1] = g; a2[j + 2] = b;
        a3[j] = r; a3[j + 1] = g; a3[j + 2] = b;
      } else if (type === T_FUNNEL) {
        px = rand(); py = rand() * TAU;
        kk = rand() < 0.6 ? 2 : 3;
        a3[j + 3] = (rand() - 0.5) * 0.07;
        const qi = pick(L.pool);
        qx = ((qi % size) + rand()) * invSize2 - 1; qy = (((qi / size) | 0) + rand()) * invSize2 - 1;
        const qb = qi * 4, qa = data[qb + 3] * inv255 * inv255;
        const r = data[qb] * qa, g = data[qb + 1] * qa, b = data[qb + 2] * qa;
        a3[j] = r; a3[j + 1] = g; a3[j + 2] = b;
        gain = 1;
        // a2.xyz is NOT the pixel colour for funnel particles (the shader reads a2.rgb only for non-funnel types):
        // a2.x / a2.y = packed filament anchors A (capA) and B (capB), a2.z = 0. a2.w is set by the density pass.
        const f = (rand2() * filN) | 0;
        a2[j] = packAnchor(filA[f * 2] + (rand2() - 0.5) * FIL_JITTER, filA[f * 2 + 1] + (rand2() - 0.5) * FIL_JITTER);
        a2[j + 1] = packAnchor(filB[f * 2] + (rand2() - 0.5) * FIL_JITTER, filB[f * 2 + 1] + (rand2() - 0.5) * FIL_JITTER);
        // a2.z = packed waypoint + 1 (0 = none); C is not jittered so it stays on its core outline pixel
        a2[j + 2] = hasC[f] ? packAnchor(filC[f * 2], filC[f * 2 + 1]) + 1 : 0;
      } else {
        // CAP_A / CAP_B / CORE(+flat): the sandwich position IS the sampled pixel
        const idx = pick(L.pool);
        const band = isBand(L.pool, idx);
        qx = ((idx % size) + rand()) * invSize2 - 1; qy = (((idx / size) | 0) + rand()) * invSize2 - 1;
        px = qx; py = qy;
        gain = type === T_CORE ? (band ? G_MID_RIM : G_MID_IN) : (band ? G_CAP_RIM : G_CAP_IN);
        const qb = idx * 4, qa = data[qb + 3] * inv255 * inv255;
        const r = data[qb] * qa, g = data[qb + 1] * qa, b = data[qb + 2] * qa;
        a2[j] = r; a2[j + 1] = g; a2[j + 2] = b;
        a3[j] = r; a3[j + 1] = g; a3[j + 2] = b;
      }

      a0[j] = px; a0[j + 1] = py; a0[j + 2] = qx; a0[j + 3] = qy;
      a1[j] = ptype; a1[j + 1] = kk; a1[j + 3] = gain;
      // collapse delay: coherent per layer (outer layers last), funnel dust random
      a1[j + 2] = type === T_FUNNEL ? rand() : clamp((1 - ak / half) * 0.9 + rand() * 0.1);
    }
  }

  /* ---- 7. density-normalised flat gain gq ---------------------------------------------------- */
  const grid = new Uint32Array(GN * GN);
  const cell = new Int32Array(count);
  for (let n = 0; n < count; n++) {
    const cx = Math.min(GN - 1, Math.max(0, ((a0[n * 4 + 2] + 1) * 0.5 * GN) | 0));
    const cy = Math.min(GN - 1, Math.max(0, ((a0[n * 4 + 3] + 1) * 0.5 * GN) | 0));
    cell[n] = cy * GN + cx;
    grid[cell[n]]++;
  }
  for (let n = 0; n < count; n++) a2[n * 4 + 3] = clamp((flatExposure * CELL_PX) / grid[cell[n]], 0.05, 1.6);

  return { count, a0, a1, a2, a3, derived };
}
