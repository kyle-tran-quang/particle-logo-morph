/* ============================================================================
   connector.ts — connector suggestions (FILAMENT_PLAN.md §3, workstream D).
   Pure, DOM-free (main thread + Node tests). NEVER throws: any internal failure yields a safe analysis that still
   contains the 'funnel' suggestion. Budget: < 40 ms on a 512² pool (it runs on every role change).

   Measured facts
     pools      classifyPools() -> capA / capB / core / coreBand / all (the only source of role pools)
     relation   estimateCapMap() on ≤ 1500 evenly-strided points per cap (null without caps)
     symmetry   circular autocorrelation of the p90 silhouette radius profile (120 angular bins, whole artwork,
                alpha-weighted centroid). Order n = round(bins / s) for the smallest strong peak s; order 1 when unsure.
                Mirror = best correlation of the profile with its reversal ≥ 0.9.
     art        solidity (area / convex-hull area), principal-axis aspect, part count (= roles.length)
     touch      capA and capB pixels are 4-neighbours. That happens when ONE shape was cut in half (radial split) and never
                for separate shapes. A "congruent" relation between two touching halves is an artefact of the cut, not a
                real pair of copies, so it must not make 'parallel' the winner: the relation is treated as unreliable.

   Scoring (each in 0..1, rounded to 3 decimals; ties keep the table order below)
     compact  = clamp((solidity - 0.55) / 0.4)        1 = solid silhouette, 0 = lacy / hollow
     frag     = parts > 6 ? 0.4 + 0.6·clamp((parts-7)/12) : 0   (solidity is deliberately NOT used: a hollow ring of arrows
                has a low convex-hull ratio but is not fragmented)
     useful   = caps exist, do not touch, and relation is congruent or mirrored
     funnel         0.2 + 0.25·compact·(useful ? 0.3 : 1) + (no caps ? 0.25 : 0) - 0.1·frag      (floor 0.2, always present)
     tunnel         caps: 0.3 + 0.35·compact·(useful ? 0.5 : 1) + (touching halves ? 0.2 : 0)   (copies of ONE solid shape read well)
     parallel       useful: 0.95 - residual
     through-core   core + caps: 0.45 + 0.2·ringness + 0.15·coreBig + (useful ? 0.1 : 0), ×0.7 when the caps touch
                    (ringness = core has a hole, coreBig = core area / art area relative to 15 %)
     ribbon         caps and not useful: 0.3 + (similar 0.25 | unrelated 0.2 | touching halves 0.1) + 0.25·elong - 0.15·frag,
                ×0.7 for touching halves
                    (elong = clamp((aspect - 1.3) / 1.7))
     helix          caps, order ≥ 2, not useful: 0.2 + 0.35·strength + 0.1·clamp((order - 2) / 3), ×0.6 for touching halves
                    (strength = peak correlation mapped 0.85..1 -> 0..1)
     sparse         caps and (parts > 6 or unrelated untouching caps): 0.3 + 0.45·frag + (unrelated ? 0.2 : 0)
   Top 5 by score are kept; 'funnel' is forced in when it would fall off.
   ========================================================================== */
import { DEFAULT_FILAMENT, DEFAULT_PARAMS } from '../defaults';
import type {
  CapRelation, ConnectorAnalysis, ConnectorMode, ConnectorSuggestion, FilamentRecipe, Role, SymmetryInfo,
} from '../types';
import { PREVIEW_STRANDS } from '../types';
import { ALPHA_SOLID, clamp } from './common';
import type { PairInput } from './pairing';
import { classifyPools, estimateCapMap, pairStrands } from './pairing';

const EMPTY_I32 = new Int32Array(0);

export interface ConnectorInput {
  /** pool raster edge (512) */
  size: number;
  /** RGBA non-premultiplied, size*size*4 */
  pool: Uint8ClampedArray;
  /** size*size, 0 = empty, otherwise partId + 1 */
  labels: Uint16Array;
  roles: Role[];
  /** single-layer artwork: the whole logo is both outer layers (see BuildInput.duplicate) */
  duplicate?: boolean;
}

type Pool = ReturnType<typeof classifyPools>['capA'];

const MAX_CAP_POINTS = 1500;
const BINS = 120;
const PEAK_MIN = 0.85;
const MIRROR_MIN = 0.9;
const PREVIEW_SEED = DEFAULT_PARAMS.build.seed;
const MAX_SUGGESTIONS = 5;
/** pixels kept per cap pool (band / inner) for the pictogram strands: 'congruent' pairing re-estimates the cap map inside
 *  pairStrands, which costs ~11 ms on full pools; a few hundred evenly strided pixels per pool is plenty for 14 strands */
const PREVIEW_BAND = 360;
const PREVIEW_INNER = 160;

const round3 = (x: number): number => Math.round(clamp(Number.isFinite(x) ? x : 0) * 1000) / 1000;
const defaultRecipe = (): FilamentRecipe => ({ ...DEFAULT_FILAMENT });

/* ---------------------------------------------------------------------------------------------------------------------
   Whole-artwork metrics
   ------------------------------------------------------------------------------------------------------------------ */
interface ArtStats { area: number; cx: number; cy: number; aspect: number; solidity: number }

/** Andrew's monotone chain hull area of flat [x,y,…] points. */
function hullArea(pts: number[]): number {
  const n = pts.length >> 1;
  if (n < 3) return 0;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => pts[2 * a] - pts[2 * b] || pts[2 * a + 1] - pts[2 * b + 1]);
  const cross = (o: number, a: number, b: number): number =>
    (pts[2 * a] - pts[2 * o]) * (pts[2 * b + 1] - pts[2 * o + 1]) - (pts[2 * a + 1] - pts[2 * o + 1]) * (pts[2 * b] - pts[2 * o]);
  const hull: number[] = [];
  for (let i = 0; i < n; i++) {
    while (hull.length >= 2 && cross(hull[hull.length - 2], hull[hull.length - 1], idx[i]) <= 0) hull.pop();
    hull.push(idx[i]);
  }
  const lower = hull.length + 1;
  for (let i = n - 2; i >= 0; i--) {
    while (hull.length >= lower && cross(hull[hull.length - 2], hull[hull.length - 1], idx[i]) <= 0) hull.pop();
    hull.push(idx[i]);
  }
  hull.pop();
  let a = 0;
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i], q = hull[(i + 1) % hull.length];
    a += pts[2 * p] * pts[2 * q + 1] - pts[2 * q] * pts[2 * p + 1];
  }
  return Math.abs(a) / 2;
}

function artStats(size: number, data: Uint8ClampedArray): ArtStats | null {
  let area = 0, w = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  const hullPts: number[] = [];
  for (let y = 0; y < size; y++) {
    let left = -1, right = -1;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const a = data[(row + x) * 4 + 3];
      if (a <= ALPHA_SOLID) continue;
      const wt = a / 255, px = x + 0.5, py = y + 0.5;
      area++; w += wt; sx += wt * px; sy += wt * py; sxx += wt * px * px; syy += wt * py * py; sxy += wt * px * py;
      if (left < 0) left = x;
      right = x;
    }
    if (left >= 0) hullPts.push(left, y, left, y + 1, right + 1, y, right + 1, y + 1);
  }
  if (area === 0 || w <= 0) return null;
  const cx = sx / w, cy = sy / w;
  const m20 = sxx / w - cx * cx + 1 / 12, m02 = syy / w - cy * cy + 1 / 12, m11 = sxy / w - cx * cy;
  const mean = (m20 + m02) / 2, diff = Math.hypot((m20 - m02) / 2, m11);
  const aspect = Math.min(20, Math.max(1, Math.sqrt((mean + diff) / Math.max(1e-9, mean - diff))));
  const hull = hullArea(hullPts);
  return { area, cx, cy, aspect, solidity: hull > 0 ? clamp(area / hull) : 1 };
}

/* ---------------------------------------------------------------------------------------------------------------------
   Symmetry
   ------------------------------------------------------------------------------------------------------------------ */
interface Sym extends SymmetryInfo { strength: number }
const NO_SYM: Sym = { order: 1, mirror: false, strength: 0 };

function symmetry(size: number, data: Uint8ClampedArray, cx: number, cy: number): Sym {
  const RB = Math.ceil(size * 1.5) + 2;
  const hist = new Uint16Array(BINS * RB);
  const tot = new Int32Array(BINS);
  const k = BINS / (2 * Math.PI);
  for (let y = 0; y < size; y += 2) {
    for (let x = 0; x < size; x += 2) {
      if (data[(y * size + x) * 4 + 3] <= ALPHA_SOLID) continue;
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      let b = Math.floor((Math.atan2(dy, dx) + Math.PI) * k);
      if (b >= BINS) b = BINS - 1; else if (b < 0) b = 0;
      const r = Math.min(RB - 1, Math.round(Math.hypot(dx, dy)));
      hist[b * RB + r]++; tot[b]++;
    }
  }
  const raw = new Float64Array(BINS);
  for (let b = 0; b < BINS; b++) {
    if (tot[b] < 3) continue;
    const target = tot[b] * 0.9;
    let cum = 0;
    for (let r = 0; r < RB; r++) { cum += hist[b * RB + r]; if (cum >= target) { raw[b] = r; break; } }
  }
  // [1 2 1] smoothing, then zero-mean
  const p = new Float64Array(BINS);
  let mean = 0;
  for (let i = 0; i < BINS; i++) { p[i] = (raw[(i + BINS - 1) % BINS] + 2 * raw[i] + raw[(i + 1) % BINS]) / 4; mean += p[i]; }
  mean /= BINS;
  let ss = 0;
  for (let i = 0; i < BINS; i++) { p[i] -= mean; ss += p[i] * p[i]; }
  if (mean <= 0 || Math.sqrt(ss / BINS) / mean < 0.04) return NO_SYM; // (nearly) a disc: nothing to measure

  const half = BINS >> 1;
  const r = new Float64Array(half + 2);
  for (let s = 0; s <= half + 1; s++) {
    let acc = 0;
    for (let i = 0; i < BINS; i++) acc += p[i] * p[(i + s) % BINS];
    r[s] = acc / ss;
  }
  let order = 1, strength = 0;
  const minShift = Math.ceil(BINS / 12);
  let dip = Infinity;
  for (let s = 1; s <= half; s++) {
    dip = Math.min(dip, r[s - 1 === 0 ? 1 : s - 1]);
    if (s < minShift) continue;
    if (r[s] >= PEAK_MIN && r[s] >= r[s - 1] && r[s] >= r[s + 1] && dip < r[s] - 0.1) {
      order = Math.min(12, Math.max(1, Math.round(BINS / s)));
      strength = clamp((r[s] - PEAK_MIN) / (1 - PEAK_MIN));
      break;
    }
  }
  // mirror: best circular correlation of the profile with its reversal
  let best = -1;
  for (let c = 0; c < BINS; c++) {
    let acc = 0;
    for (let i = 0; i < BINS; i++) acc += p[i] * p[(c - i + BINS) % BINS];
    if (acc / ss > best) best = acc / ss;
  }
  return { order, mirror: best >= MIRROR_MIN, strength };
}

/* ---------------------------------------------------------------------------------------------------------------------
   Pools / cap helpers
   ------------------------------------------------------------------------------------------------------------------ */
/** ≤ max points (unit coords, flat) taken at an even stride over band then inner pixels */
function samplePoints(pool: Pool, size: number, max: number): Float32Array {
  const nb = pool.band.length, n = nb + pool.inner.length;
  const m = Math.min(n, max);
  const out = new Float32Array(m * 2);
  const step = n / Math.max(1, m);
  const inv = 2 / size;
  for (let i = 0; i < m; i++) {
    const j = Math.min(n - 1, Math.floor(i * step));
    const idx = j < nb ? pool.band[j] : pool.inner[j - nb];
    out[2 * i] = ((idx % size) + 0.5) * inv - 1;
    out[2 * i + 1] = (Math.floor(idx / size) + 0.5) * inv - 1;
  }
  return out;
}

/** deterministic even-stride subsample of a pixel list */
function stride(a: Int32Array, max: number): Int32Array {
  if (a.length <= max) return a;
  const o = new Int32Array(max);
  for (let i = 0; i < max; i++) o[i] = a[Math.floor((i * a.length) / max)];
  return o;
}
const thin = (p: Pool): Pool => ({ band: stride(p.band, PREVIEW_BAND), inner: stride(p.inner, PREVIEW_INNER) });

/** true when some capA pixel is a 4-neighbour of a capB pixel (= one shape cut in two) */
function capsTouch(size: number, labels: Uint16Array, roles: Role[]): boolean {
  const kind = new Uint8Array(roles.length + 1);
  for (let i = 0; i < roles.length; i++) kind[i + 1] = roles[i] === 'capA' ? 1 : roles[i] === 'capB' ? 2 : 0;
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const l = labels[row + x];
      if (!l) continue;
      const a = kind[l];
      if (!a) continue;
      if (x + 1 < size) { const b = kind[labels[row + x + 1]]; if (b && b !== a) return true; }
      if (y + 1 < size) { const b = kind[labels[row + size + x]]; if (b && b !== a) return true; }
    }
  }
  return false;
}

/** 0 = solid core, 1 = clear hole (ring); plus core area */
function coreShape(core: Pool, size: number): { ringness: number; area: number } {
  const nb = core.band.length, n = nb + core.inner.length;
  if (n === 0) return { ringness: 0, area: 0 };
  let x0 = size, y0 = size, x1 = -1, y1 = -1;
  for (let j = 0; j < n; j++) {
    const idx = j < nb ? core.band[j] : core.inner[j - nb];
    const x = idx % size, y = (idx - x) / size;
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const r0 = (x1 - x0 + 1 + (y1 - y0 + 1)) / 4;
  const fill = n / (Math.PI * r0 * r0);
  return { ringness: clamp((0.9 - fill) / 0.4), area: n };
}

/* ---------------------------------------------------------------------------------------------------------------------
   Preview strands
   ------------------------------------------------------------------------------------------------------------------ */
function previewStrands(pi: PairInput, recipe: FilamentRecipe): number[] {
  const set = pairStrands(pi, recipe, PREVIEW_SEED);
  const n = Math.min(set.n, set.ax.length, set.ay.length, set.bx.length, set.by.length, set.cx.length, set.cy.length, set.hasC.length);
  const ok: number[] = [];
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) {
    const { ax, ay, bx, by } = { ax: set.ax[i], ay: set.ay[i], bx: set.bx[i], by: set.by[i] };
    if (!Number.isFinite(ax + ay + bx + by) || (ax === 0 && ay === 0 && bx === 0 && by === 0)) continue; // stub / empty data
    ok.push(i); mx += ax; my += ay;
  }
  if (ok.length < PREVIEW_STRANDS) return [];
  mx /= ok.length; my /= ok.length;
  // spread around the cap outline: order by angle of A about the centroid of all A's, then take 14 evenly spaced
  const ang = new Map<number, number>();
  for (const i of ok) ang.set(i, Math.atan2(set.ay[i] - my, set.ax[i] - mx));
  ok.sort((p, q) => (ang.get(p) as number) - (ang.get(q) as number) || p - q);
  const out: number[] = [];
  for (let j = 0; j < PREVIEW_STRANDS; j++) {
    const i = ok[Math.min(ok.length - 1, Math.floor(((j + 0.5) * ok.length) / PREVIEW_STRANDS))];
    const c = recipe.waypoint && set.hasC[i] === 1 && Number.isFinite(set.cx[i] + set.cy[i]);
    out.push(set.ax[i], set.ay[i], set.bx[i], set.by[i], c ? set.cx[i] : 0, c ? set.cy[i] : 0);
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------------------------------
   Suggestions
   ------------------------------------------------------------------------------------------------------------------ */
const pct = (x: number): number => Math.round(clamp(x) * 100);

function make(
  id: string, label: string, reason: string, mode: ConnectorMode, recipe: FilamentRecipe, bend: number, twist: number, score: number,
): ConnectorSuggestion {
  return { id, label, reason, mode, recipe, bend, twist, score: round3(score), strands: [] };
}

function funnelOnly(reason: string): ConnectorSuggestion {
  return make('funnel', 'Smooth funnel', reason, 'funnel', defaultRecipe(), 0, 2.2, 0.2);
}

function safeAnalysis(): ConnectorAnalysis {
  return {
    relation: null, symmetry: { order: 1, mirror: false }, hasCore: false, hasCaps: false,
    suggestions: [funnelOnly('A smooth funnel works with any artwork and keeps the connector simple.')],
  };
}

interface Facts {
  hasCaps: boolean; hasCore: boolean; touch: boolean;
  relation: CapRelation | null; sym: Sym; art: ArtStats | null; parts: number;
  ringness: number; coreArea: number;
}

function buildCandidates(f: Facts): ConnectorSuggestion[] {
  const solidity = f.art ? f.art.solidity : 0.7;
  const aspect = f.art ? f.art.aspect : 1;
  const compact = clamp((solidity - 0.55) / 0.4);
  const frag = f.parts > 6 ? 0.4 + 0.6 * clamp((f.parts - 7) / 12) : 0;
  const kind = f.relation ? f.relation.kind : 'unrelated';
  const residual = f.relation ? f.relation.residual : 1;
  const useful = f.hasCaps && !f.touch && (kind === 'congruent' || kind === 'mirrored');
  // 'congruent' pairing sends A to map(A). For a point reflection (Maximo's 180° arrows) that makes every strand cross at one point,
  // which is not "side by side"; 'rank' pairing keeps the strands in order and uncrossed. Use 'congruent' only for a near-translation.
  const m = f.relation ? f.relation.map : null;
  const translationLike = !!m && m.a * m.d - m.b * m.c > 0 && Math.abs(Math.atan2(m.c, m.a)) < 0.4;
  const sideBy: FilamentRecipe['pairing'] = translationLike ? 'congruent' : 'rank';
  const elong = clamp((aspect - 1.3) / 1.7);
  const out: ConnectorSuggestion[] = [];

  // funnel — always
  const funnelScore = Math.max(0.2, 0.2 + 0.25 * compact * (useful ? 0.3 : 1) + (f.hasCaps ? 0 : 0.25) - 0.1 * frag);
  out.push(make(
    'funnel', 'Smooth funnel',
    !f.hasCaps ? 'The artwork has no two outer layers to join, so a smooth funnel is the safest connector.'
      : compact > 0.5 ? `The artwork is ${pct(solidity)}% solid, so a smooth funnel keeps its outline clean.`
        : 'A smooth funnel works with any artwork and keeps the connector simple.',
    'funnel', defaultRecipe(), 0, 2.2, funnelScore,
  ));
  if (!f.hasCaps) return out;

  // tunnel
  out.push(make(
    'tunnel', 'Shrinking tunnel',
    compact > 0.5 ? `The artwork is ${pct(solidity)}% solid, so shrinking copies of it read clearly as a tunnel.`
      : 'Shrinking copies of the artwork fill the space between the two outer layers.',
    'tunnel', defaultRecipe(), 0, 2.2, 0.3 + 0.35 * compact * (useful ? 0.5 : 1) + (f.touch ? 0.2 : 0),
  ));

  // parallel
  if (useful) {
    out.push(make(
      'parallel', 'Parallel strands',
      kind === 'congruent' ? 'The two outer layers are copies of each other, so strands can run side by side.'
        : 'The two outer layers are mirror images of each other, so strands can run side by side.',
      'filaments', { pairing: sideBy, anchors: 'edge', waypoint: false, count: 1200 }, 0, 0.6, 0.95 - residual,
    ));
  }

  // through-core
  if (f.hasCore) {
    const big = clamp(f.art && f.art.area > 0 ? f.coreArea / f.art.area / 0.15 : 0);
    const raw = 0.45 + 0.2 * f.ringness + 0.15 * big + (useful ? 0.1 : 0);
    out.push(make(
      'through-core', 'Strands through the centre',
      f.ringness > 0.5 ? 'The centre layer is a ring, so strands can be threaded through it on their way across.'
        : 'The artwork has a centre layer between the two outer layers, so strands can pass through it.',
      'filaments', { pairing: sideBy, anchors: 'mixed', waypoint: true, count: 1000 }, 0.85, 1.4,
      f.touch ? raw * 0.7 : raw,
    ));
  }

  // ribbon
  if (!useful) {
    const relBonus = f.touch ? 0.1 : kind === 'similar' ? 0.25 : 0.2;
    out.push(make(
      'ribbon', 'Flowing ribbon',
      elong > 0.3 ? `The artwork is long and narrow, about ${(Math.round(aspect * 10) / 10).toFixed(1)} times longer than wide, so strands can spread along it like a ribbon.`
        : f.touch ? 'The two outer layers are halves of one shape, so strands can fan out between them as a sheet.'
          : kind === 'similar' ? 'The two outer layers are similar in size but not copies, so strands can fan out as a sheet.'
            : 'The two outer layers are different shapes, so strands can fan out as a sheet without crossing.',
      'filaments', { pairing: 'rank', anchors: 'fill', waypoint: false, count: 1600 }, 0, 1.0,
      (0.3 + relBonus + 0.25 * elong - 0.15 * frag) * (f.touch ? 0.7 : 1),
    ));
  }

  // helix
  if (f.sym.order >= 2 && !useful) {
    out.push(make(
      'helix', 'Twisting strands',
      `The artwork repeats ${f.sym.order} times around its centre, so strands can wind around the stack.`,
      'filaments', { pairing: 'angle', anchors: 'edge', waypoint: false, count: 900 }, 0,
      clamp((2 * Math.PI) / f.sym.order, 1, 5),
      (0.2 + 0.35 * f.sym.strength + 0.1 * clamp((f.sym.order - 2) / 3)) * (f.touch ? 0.6 : 1),
    ));
  }

  // sparse
  const unrelated = !f.touch && kind === 'unrelated';
  if (f.parts > 6 || unrelated) {
    out.push(make(
      'sparse', 'Loose strands',
      f.parts > 6 ? `The artwork has ${f.parts} separate parts, so a few loose strands keep it light.`
          : 'The two outer layers look quite different, so a few loose strands keep the link light.',
      'filaments', { pairing: 'angle', anchors: 'edge', waypoint: false, count: 450 }, 0, 2.2,
      0.3 + 0.45 * frag + (unrelated ? 0.2 : 0),
    ));
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------------------------------
   Public
   ------------------------------------------------------------------------------------------------------------------ */
export function analyseConnector(inp: ConnectorInput): ConnectorAnalysis {
  try {
    const { size, pool, labels, roles } = inp;
    const pools = classifyPools(size, pool, labels, roles);
    // duplicate: both outer layers are the whole logo, so the two cap pools are identical and there is no centre layer
    if (inp.duplicate) {
      pools.capA = pools.all; pools.capB = pools.all; pools.hasCaps = true;
      pools.hasCore = false; pools.coreBand = EMPTY_I32;
    }
    const hasCaps = !!pools.hasCaps, hasCore = !!pools.hasCore;

    let relation: CapRelation | null = null;
    if (hasCaps) {
      try {
        const r = estimateCapMap(samplePoints(pools.capA, size, MAX_CAP_POINTS), samplePoints(pools.capB, size, MAX_CAP_POINTS));
        relation = Number.isFinite(r.residual) ? { ...r, residual: clamp(r.residual) } : { ...r, kind: 'unrelated', residual: 1 };
      } catch {
        relation = { kind: 'unrelated', map: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, residual: 1 };
      }
    }

    const art = artStats(size, pool);
    let sym: Sym = NO_SYM;
    if (art) { try { sym = symmetry(size, pool, art.cx, art.cy); } catch { sym = NO_SYM; } }

    // duplicate: the two outer layers are the same pixels, not two halves of one cut, so they do not touch
    const touch = hasCaps && !inp.duplicate ? capsTouch(size, labels, roles) : false;
    const cs = hasCore ? coreShape(pools.core, size) : { ringness: 0, area: 0 };

    const all = buildCandidates({
      hasCaps, hasCore, touch, relation, sym, art, parts: roles.length, ringness: cs.ringness, coreArea: cs.area,
    });
    all.sort((a, b) => b.score - a.score);
    let top = all.slice(0, MAX_SUGGESTIONS);
    if (!top.some((s) => s.id === 'funnel')) {
      top = top.slice(0, MAX_SUGGESTIONS - 1);
      top.push(all.find((s) => s.id === 'funnel') as ConnectorSuggestion);
      top.sort((a, b) => b.score - a.score);
    }

    if (hasCaps) {
      const pi: PairInput = {
        size, capA: thin(pools.capA), capB: thin(pools.capB), coreBand: stride(pools.coreBand, 400), all: thin(pools.all),
        cc: pools.cc, rimRatio: DEFAULT_PARAMS.build.rimRatio,
      };
      for (const s of top) {
        if (s.mode !== 'filaments') continue;
        try { s.strands = previewStrands(pi, s.recipe); } catch { s.strands = []; }
      }
    }

    return { relation, symmetry: { order: sym.order, mirror: sym.mirror }, hasCore, hasCaps, suggestions: top };
  } catch {
    return safeAnalysis();
  }
}
