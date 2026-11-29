/* ============================================================================
   fit.ts — auto-fit: measure the rasterised silhouette and decide split + funnel look.
   PURE (no DOM): runs on the 512² RGBA pool, O(N). See AUTOFIT_PLAN.md, workstream C.

   Decision
     shapes branch : 3..SHAPES_MAX_PARTS parts (after merging parts < DEFAULT_ARTWORK.minArea) AND autoRoles() finds
                     core + capA + capB  → splitMode 'shapes', default funnel untouched (Maximo regression rule).
     radial branch : everything else. The split line is PERPENDICULAR to the principal axis (see splitAngle below),
                     coreFrac from the radial coverage profile, funnel shape from solidity / aspect / fragmentation.
   ========================================================================== */
import { DEFAULT_ARTWORK, DEFAULT_PARAMS } from '../defaults';
import type { ArtworkSettings, FitResult, ProfilePreset, RasterResult, ShapeParams } from '../types';
import { ALPHA_SOLID, clamp } from './common';
import { shapesSplitInfo } from './segment';

/* ---- thresholds (named so they can be tuned in one place) ---------------------------------------------------------- */
/** the shapes segmenter is trusted for this many parts; more means fragmented art (dots, text, noise) */
const SHAPES_MIN_PARTS = 3; // autoRoles() needs n ≥ 3 for a core
const SHAPES_MAX_PARTS = 6;
/** principal-axis aspect cap (a 1-px-wide line would otherwise give ∞) */
const ASPECT_MAX = 20;
/** aspect from which the silhouette counts as elongated: vase preset + "elliptical" wording */
const ELONGATED_ASPECT = 1.6;
const ELLIPTICAL_ASPECT = 1.25;
/** crossSection (0 = circular funnel, 1 = follow silhouette) by solidity band */
const SOLIDITY_HIGH = 0.9; // > : compact, solid silhouette → cross-section follows it strongly
const SOLIDITY_LOW = 0.6; // < : concave / spiky → keep the funnel mostly circular, and use the cone
const SOLIDITY_VASE = 0.8; // elongated shapes need at least this to get the vase
const CROSS_HIGH = 0.9;
const CROSS_MID = 0.6;
const CROSS_LOW = 0.3; // also used for fragmented art (parts > SHAPES_MAX_PARTS)
/** radial core search: fractions of the art half-extent (same unit as segmentRadial's coreFrac) */
const CORE_FRAC_MIN = 0.2;
const CORE_FRAC_MAX = 0.5;
const CORE_FRAC_DEFAULT = 0.35;
const CORE_FRAC_STEP = 0.01;
const RING_SOLID_FRACTION = 0.85;
const RING_SAMPLES = 72;
const EXPONENT_DEFAULT = DEFAULT_PARAMS.stack.exponent;

const defaultShape = (): ShapeParams => ({ ...DEFAULT_PARAMS.shape, points: DEFAULT_PARAMS.shape.points.slice() });

/** Andrew's monotone chain; returns the hull area (shoelace). `pts` = flat [x0,y0,x1,y1,…]. */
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

/**
 * Largest radius fraction in [CORE_FRAC_MIN, CORE_FRAC_MAX] such that ≥ 85 % of the ring at that radius (around the
 * centroid, radius = frac · half-extent, exactly the frame segmentRadial uses) is solid. The scan walks outwards from
 * CORE_FRAC_MIN and stops at the first ring that fails, so a hole further out cannot extend the core. Undeterminable
 * (even the innermost ring is under 85 %, e.g. a thin line) → CORE_FRAC_DEFAULT.
 */
function fitCoreFrac(data: Uint8ClampedArray, size: number, cx: number, cy: number, half: number): number {
  const solidAt = (x: number, y: number): boolean => {
    const xi = Math.floor(x), yi = Math.floor(y);
    return xi >= 0 && yi >= 0 && xi < size && yi < size && data[(yi * size + xi) * 4 + 3] > ALPHA_SOLID;
  };
  let best = -1;
  for (let f = CORE_FRAC_MIN; f <= CORE_FRAC_MAX + 1e-9; f += CORE_FRAC_STEP) {
    const r = f * half;
    let hit = 0;
    for (let k = 0; k < RING_SAMPLES; k++) {
      const a = (k / RING_SAMPLES) * Math.PI * 2;
      if (solidAt(cx + Math.cos(a) * r, cy + Math.sin(a) * r)) hit++;
    }
    if (hit / RING_SAMPLES >= RING_SOLID_FRACTION) best = f; else break;
  }
  return best < 0 ? CORE_FRAC_DEFAULT : clamp(best, CORE_FRAC_MIN, CORE_FRAC_MAX);
}

/** `_art` is unused: the fit is derived from the pixels only (kept in the signature for the contract). */
export function fitArtwork(raster: RasterResult, _art: ArtworkSettings): FitResult {
  const { pool: data, size } = raster;

  /* ---- one pass: area, raw moments, row extremes, perimeter, bbox -------------------------------------------------- */
  let area = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, perimeter = 0;
  let bx0 = size, by0 = size, bx1 = -1, by1 = -1;
  const hullPts: number[] = []; // pixel CORNERS of the left/right-most solid pixel of every row (exact hull of the set)
  for (let y = 0; y < size; y++) {
    let left = -1, right = -1;
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (data[i * 4 + 3] <= ALPHA_SOLID) continue;
      area++;
      const px = x + 0.5, py = y + 0.5;
      sx += px; sy += py; sxx += px * px; syy += py * py; sxy += px * py;
      if (left < 0) left = x;
      right = x;
      // boundary = solid pixel with a non-solid (or out-of-frame) 4-neighbour
      const edge =
        x === 0 || y === 0 || x === size - 1 || y === size - 1 ||
        data[(i - 1) * 4 + 3] <= ALPHA_SOLID || data[(i + 1) * 4 + 3] <= ALPHA_SOLID ||
        data[(i - size) * 4 + 3] <= ALPHA_SOLID || data[(i + size) * 4 + 3] <= ALPHA_SOLID;
      if (edge) perimeter++;
    }
    if (left >= 0) {
      hullPts.push(left, y, left, y + 1, right + 1, y, right + 1, y + 1);
      if (left < bx0) bx0 = left;
      if (right > bx1) bx1 = right;
      if (y < by0) by0 = y;
      by1 = y;
    }
  }
  if (area === 0) {
    return {
      splitMode: DEFAULT_ARTWORK.splitMode, minArea: DEFAULT_ARTWORK.minArea,
      coreFrac: DEFAULT_ARTWORK.coreFrac, splitAngle: DEFAULT_ARTWORK.splitAngle,
      shape: defaultShape(), exponent: EXPONENT_DEFAULT, summary: 'No visible artwork',
      metrics: { aspect: 1, solidity: 1, circularity: 1, parts: 0 },
    };
  }

  /* ---- centroid, principal axis ------------------------------------------------------------------------------------ */
  const cx = sx / area, cy = sy / area;
  // central second moments (+1/12 = variance of a unit pixel, keeps 1-px lines finite)
  const m20 = sxx / area - cx * cx + 1 / 12;
  const m02 = syy / area - cy * cy + 1 / 12;
  const m11 = sxy / area - cx * cy;
  const mean = (m20 + m02) / 2, diff = Math.hypot((m20 - m02) / 2, m11);
  const l1 = mean + diff, l2 = Math.max(1e-9, mean - diff);
  const aspect = Math.min(ASPECT_MAX, Math.max(1, Math.sqrt(l1 / l2)));
  // direction of the major axis in pixel coords (x right, y down), same frame as segmentRadial's (dx, dy)
  const axisAngle = 0.5 * Math.atan2(2 * m11, m20 - m02);

  /* ---- solidity, circularity --------------------------------------------------------------------------------------- */
  const hull = hullArea(hullPts);
  const solidity = hull > 0 ? clamp(area / hull) : 1;
  const circularity = perimeter > 0 ? clamp((4 * Math.PI * area) / (perimeter * perimeter)) : 1;

  /* ---- parts + shapes feasibility ---------------------------------------------------------------------------------- */
  const minArea = DEFAULT_ARTWORK.minArea;
  const info = shapesSplitInfo(raster, minArea);
  const parts = info.parts;
  const metrics = { aspect, solidity, circularity, parts };
  const silhouette = aspect >= ELLIPTICAL_ASPECT ? 'elliptical' : 'circular';

  if (parts >= SHAPES_MIN_PARTS && parts <= SHAPES_MAX_PARTS && info.coreAndCaps) {
    // Shapes branch: the artwork already is core + two caps (Maximo). The default funnel is left untouched
    // (hourglass, exponent 1.3, crossSection 0) so the Maximo preset renders exactly as before.
    return {
      splitMode: 'shapes', minArea,
      coreFrac: DEFAULT_ARTWORK.coreFrac, splitAngle: DEFAULT_ARTWORK.splitAngle,
      shape: defaultShape(), exponent: EXPONENT_DEFAULT,
      summary: `Shapes split · ${silhouette} hourglass`,
      metrics,
    };
  }

  /* ---- radial branch ----------------------------------------------------------------------------------------------- */
  // segmentRadial assigns a pixel to side 2 when dx*sin(a) - dy*cos(a) >= 0, i.e. the sign of the 2-D cross product
  // (dx,dy) × (cos a, sin a): the two halves are separated by the LINE through the centroid with direction
  // (cos a, sin a). For an elongated shape the two caps must be its two long ends (left/right of the core along the
  // major axis), so the separating line has to cut the major axis at a right angle → direction = axis + π/2.
  // Normalised to [0, π): a and a+π describe the same line (they only swap which half is "side 2"; capA/capB are
  // re-ordered by centroid y anyway).
  const splitAngle = (((axisAngle + Math.PI / 2) % Math.PI) + Math.PI) % Math.PI;
  const half = Math.max(bx1 + 1 - bx0, by1 + 1 - by0) / 2; // identical to segmentRadial's half-extent
  const coreFrac = fitCoreFrac(data, size, cx, cy, half);

  const fragmented = parts > SHAPES_MAX_PARTS;
  const crossSection = fragmented || solidity < SOLIDITY_LOW ? CROSS_LOW : solidity > SOLIDITY_HIGH ? CROSS_HIGH : CROSS_MID;
  const preset: ProfilePreset =
    solidity < SOLIDITY_LOW ? 'cone' : aspect > ELONGATED_ASPECT && solidity > SOLIDITY_VASE ? 'vase' : 'hourglass';
  const shape: ShapeParams = { ...defaultShape(), preset, crossSection };

  const aspectNote = aspect >= ELLIPTICAL_ASPECT ? ` (aspect ${aspect.toFixed(1)})` : '';
  return {
    splitMode: 'radial', minArea, coreFrac, splitAngle,
    shape, exponent: EXPONENT_DEFAULT,
    summary: `Radial split · ${silhouette} cross-section${aspectNote}`,
    metrics,
  };
}
