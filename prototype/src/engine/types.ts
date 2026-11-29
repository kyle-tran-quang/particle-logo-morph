/* ============================================================================
   SHARED CONTRACT — read SPEC.md first.
   Every module in src/engine and src/ui depends on these types. Do not change
   them without telling the integrator (the parent agent).
   ========================================================================== */

/** What a segmented part of the artwork does in the 3D "sandwich". */
export type Role = 'capA' | 'capB' | 'core' | 'flat';

export type SplitMode = 'shapes' | 'radial';

/** Everything that defines the artwork + how it is cut into parts. Changing it re-runs analysis. */
export interface ArtworkSettings {
  svgText: string;
  /**
   * When true, analysis runs `fitArtwork()` and its split settings (splitMode/minArea/coreFrac/splitAngle)
   * replace the four fields below for segmentation. Any manual edit of those four fields turns it off;
   * "Re-fit to artwork" turns it back on.
   */
  autoFit: boolean;
  /** Crop the raster to the artwork's tight bounding box (with a 6% margin) instead of the viewBox. */
  fit: boolean;
  splitMode: SplitMode;
  /**
   * Single-layer artwork only (one part, no split): when true the whole logo is used as both outer layers,
   * so it stacks as two copies with the connector between them. Ignored for artwork with 2+ parts.
   */
  duplicate: boolean;
  /** 'shapes': parts smaller than this fraction of the total art area are merged into the nearest part. 0..0.05 */
  minArea: number;
  /** 'radial': core radius as a fraction of the artwork half-extent. 0.1..0.7 */
  coreFrac: number;
  /** 'radial': angle (radians) of the line that splits the remaining ring into capA / capB. */
  splitAngle: number;
}

/** Square raster frame of the artwork. Unit coords: u,v in [-1,1] across the frame, origin at frame centre. */
export interface RasterResult {
  /** Pool raster edge length in px (512). */
  size: number;
  /** RGBA, NON-premultiplied, length size*size*4 (as returned by getImageData). */
  pool: Uint8ClampedArray;
  /** Same square frame at higher res (1024²) for the crisp vector overlay. Renderer uploads it premultiplied. */
  vector: ImageBitmap | HTMLCanvasElement;
  /** SVG after normalisation (explicit width/height). */
  svgText: string;
}

export interface PartInfo {
  id: number;
  /** pixels in the 512² pool */
  area: number;
  /** unit coords */
  centroid: [number, number];
  /** unit coords [minX, minY, maxX, maxY] */
  bbox: [number, number, number, number];
  /** area-weighted average colour, #rrggbb */
  color: string;
  /** PNG data URL, ~64px, part drawn in its own colour on transparent */
  thumb: string;
}

export interface SegmentResult {
  /** size*size; 0 = empty, otherwise partId + 1 */
  labels: Uint16Array;
  parts: PartInfo[];
}

/* ----------------------------------------------------------------------------
   Filament recipe — see FILAMENT_PLAN.md. Part of BuildOptions, so changing it rebuilds the particles.
   ------------------------------------------------------------------------- */
/**
 * How a pixel A on capA is matched with a pixel B on capB:
 *  angle     — B at a similar ANGLE about the core centre (the original behaviour)
 *  rank      — sliced optimal transport: both caps are projected on their principal axis and matched by rank, so strands
 *              do not cross even when the two caps are different shapes
 *  congruent — estimate the rigid map (rotation / mirror / translation) taking capA onto capB and pair A with the capB pixel
 *              nearest to its image; strands run parallel when the caps are copies of each other
 */
export type FilamentPairing = 'angle' | 'rank' | 'congruent';
/** where strand ends sit on a cap: 'mixed' follows build.rimRatio, 'edge' = outline band only, 'fill' = interior only */
export type FilamentAnchors = 'mixed' | 'edge' | 'fill';

export interface FilamentRecipe {
  pairing: FilamentPairing;
  anchors: FilamentAnchors;
  /** thread every strand through a waypoint C on the core outline (needs a core; the shader bends it with funnel.bend) */
  waypoint: boolean;
  /** number of distinct strands (200..3000) */
  count: number;
}

export interface BuildOptions {
  /** Allocated particle count. Renderer can draw a prefix of it (see quality). 50k..500k */
  count: number;
  seed: number;
  /** probability a sampled particle comes from the part's edge band instead of its interior. 0..1 */
  rimRatio: number;
  /** discs per side of the core (0..8). Caps sit at k = -(discs+1) and +(discs+1). */
  discs: number;
  /** share of all particles that live on the funnel (0..0.7) */
  funnelShare: number;
  /** target flat-icon exposure per pixel used for density normalisation (gq). Default 2 */
  flatExposure: number;
  /** how filament strands are paired / anchored / routed. Optional in old saves: builders must fall back to DEFAULT_FILAMENT */
  filament: FilamentRecipe;
}

/* ----------------------------------------------------------------------------
   Connector suggestions (see FILAMENT_PLAN.md). Produced by geometry/connector.ts from the SEGMENTED artwork,
   so they are recomputed whenever the roles change. Pure data, JSON-serialisable.
   ------------------------------------------------------------------------- */
/** how capB relates to capA: 'congruent' = same shape up to rotation/translation, 'mirrored' = same up to a reflection,
 *  'similar' = comparable size/area but no rigid match, 'unrelated' = nothing useful */
export type CapRelationKind = 'congruent' | 'mirrored' | 'similar' | 'unrelated';

export interface CapRelation {
  kind: CapRelationKind;
  /** unit-coord affine map taking a capA point to its capB counterpart: [x', y'] = [a·x + b·y + tx, c·x + d·y + ty] */
  map: { a: number; b: number; c: number; d: number; tx: number; ty: number };
  /** 0 = perfect overlap of map(capA) on capB … 1 = nothing in common (mean nearest-pixel distance / cap diameter, clamped) */
  residual: number;
}

export interface SymmetryInfo {
  /** n-fold rotational symmetry about the artwork centroid (1 = none), 1..12 */
  order: number;
  /** has a mirror axis through the centroid */
  mirror: boolean;
}

/** `strands` is flat: PREVIEW_STRANDS × [ax, ay, bx, by, cx, cy] in the artwork's unit coords (c = 0,0 and ignored when recipe.waypoint is false) */
export const PREVIEW_STRANDS = 14;

export interface ConnectorSuggestion {
  /** stable within one analysis: 'funnel' | 'tunnel' | 'parallel' | 'braid' | 'through-core' | … */
  id: string;
  /** short card title, sentence case, e.g. "Parallel strands" */
  label: string;
  /** one sentence, plain language, why this fits THIS artwork, e.g. "The two outer layers are copies of each other, so strands can run in parallel." */
  reason: string;
  mode: ConnectorMode;
  recipe: FilamentRecipe;
  /** value for params.funnel.bend (0 straight … 1 fully through the waypoint) */
  bend: number;
  /** value for params.funnel.twist */
  twist: number;
  /** 0..1, higher = better fit; suggestions are sorted by it, descending; [0] is shown as "Recommended" */
  score: number;
  /** pictogram data for the UI, see PREVIEW_STRANDS. Empty for funnel/tunnel. */
  strands: number[];
}

export interface ConnectorAnalysis {
  relation: CapRelation | null; // null when there are no caps
  symmetry: SymmetryInfo;
  hasCore: boolean;
  hasCaps: boolean;
  suggestions: ConnectorSuggestion[];
}

/* ----------------------------------------------------------------------------
   Funnel shape (auto-fit contract) — see AUTOFIT_PLAN.md
   ------------------------------------------------------------------------- */
/** samples of the editable profile curve (custom preset) at a = i/(PROFILE_POINTS-1) */
export const PROFILE_POINTS = 8;
/** samples of the profile LUT uploaded to the shader, a = i/(PROFILE_LUT-1) */
export const PROFILE_LUT = 32;
/** angular bins of the cross-section tables (same bin formula as ANG_BINS in build.ts) */
export const RHO_BINS = 64;

export type ProfilePreset = 'hourglass' | 'cone' | 'tornado' | 'vase' | 'cylinder' | 'trumpet' | 'custom';

/**
 * Funnel radius at normalised distance a = |layer| / half from the core (a=0 neck side, a=1 mouth side):
 *    r(a, θ) = ( neck + (mouth - neck) · f(a) ) · cross(a, θ)
 *    cross   = mix(1, mix(rhoNeck(θ), rhoMouth(θ), f(a)), crossSection)
 * f comes from the preset ('hourglass' = a^stack.exponent) or from `points` when preset === 'custom'.
 * rho tables are normalised to max = 1, so the funnel never leaves the circle of radius `mouth`.
 */
export interface ShapeParams {
  preset: ProfilePreset;
  /** PROFILE_POINTS values of f, used only when preset === 'custom' (0..1.2) */
  points: number[];
  /** 0 = circular funnel, 1 = cross-section follows the artwork silhouette */
  crossSection: number;
}

/** What `fitArtwork()` decided. Pure data; the studio applies it. */
export interface FitResult {
  /** split settings used for segmentation (overrides ArtworkSettings when autoFit) */
  splitMode: SplitMode;
  minArea: number;
  coreFrac: number;
  splitAngle: number;
  /** suggested funnel look; applied by the studio on load / re-fit only */
  shape: ShapeParams;
  /** suggested stack.exponent (used when shape.preset === 'hourglass') */
  exponent: number;
  /** one-line human-readable explanation, e.g. "Radial split · elliptical cross-section" */
  summary: string;
  metrics: {
    /** principal-axis aspect ratio ≥ 1 */
    aspect: number;
    /** area / convex-hull area, 0..1 */
    solidity: number;
    /** 4π·area / perimeter² style circularity, 0..1 */
    circularity: number;
    /** connected components found by the shapes segmenter (after minArea merge) */
    parts: number;
  };
}

/** Values computed from the artwork that the renderer / UI need. All lengths in unit coords. */
export interface Derived {
  /** discs + 1; layer index of the caps is ±half */
  half: number;
  /** core outer radius (Maximo ≈ 0.312). 0.0 when there is no core. */
  neck: number;
  /** funnel radius at the caps (Maximo ≈ 0.86) */
  mouth: number;
  /** mean core radius used as the disc rim reference (Maximo ≈ 0.25) */
  coreMidRadius: number;
  /** centre of the core in unit coords; the disc axis (Maximo ≈ [0,0]) */
  coreCentre: [number, number];
  hasCore: boolean;
  hasCaps: boolean;
  /** artwork-derived colours, #rrggbb. a = capA end, b = capB end, core = neck/ring colour */
  colors: { a: string; b: string; core: string };
  /** RHO_BINS radius multipliers (max = 1) of the core silhouette around coreCentre; all 1 when there is no core */
  rhoNeck: Float32Array;
  /** RHO_BINS radius multipliers (max = 1) of the cap silhouettes (all pixels when no caps); circle (all 1) if unmeasurable */
  rhoMouth: Float32Array;
}

/* Particle types — a1.x */
export const T_CAP_A = 0;
export const T_CAP_B = 1;
export const T_CORE = 2; // core AND flat parts (k = 0)
export const T_DISC_RIM = 3;
export const T_DISC_FACE = 4;
export const T_FUNNEL = 5;

/**
 * What the connector between the two cap layers is made of (all use particle type T_FUNNEL):
 *  funnel    — hollow shell of revolution (the original); honours shape.crossSection
 *  tunnel    — filled: each particle keeps its logo pixel `q` and is scaled toward the neck, so every slice is a
 *              shrunken copy of the logo
 *  filaments — strands: each particle sits on one of FILAMENTS streamlines running from a pixel on capA to a pixel on capB
 */
export type ConnectorMode = 'funnel' | 'tunnel' | 'filaments';

/**
 * GPU-ready, SHUFFLED particle data: drawing the first n particles gives a statistically
 * uniform subsample of the whole, which is how `quality` works. All arrays are vec4 per particle.
 *
 *  a0 = [px, py, qx, qy]
 *  a1 = [type, k, delay, gain]
 *  a2 = [r, g, b, gq]          sandwich colour (0..1, colour*alpha, NOT multiplied by 1.3), gq = flat-icon gain
 *  a3 = [fr, fg, fb, extra]    flat-icon colour (0..1, colour*alpha), extra = funnel radial thickness
 *
 * Per type (see SPEC.md §3 for how the vertex shader uses them):
 *  CAP_A / CAP_B / CORE : p = (u,v) unit coords of the sampled pixel, q = same, k = layer index
 *                         (capA = -half, capB = +half, core/flat = 0), gain = rim/interior gain,
 *                         a2.rgb = fa3.rgb = pixel colour
 *  DISC_RIM             : p = (angle, radialOffset)  radialOffset = (rho - coreMidRadius) * 0.28
 *                         q = a core pixel at (about) the same angle, k = ±1..±discs, a3.rgb = that pixel's colour
 *  DISC_FACE            : p = (angle, radialScale in 0..0.97), otherwise as DISC_RIM
 *  FUNNEL               : p = (flowPhase 0..1, spiralPhase 0..2π), a1.y = integer flow cycles (2 or 3),
 *                         a3.w = radial thickness, q = landing pixel on the logo, a3.rgb = that pixel's colour,
 *                         a2.x = packAnchor(filament start on capA), a2.y = packAnchor(filament end on capB)
 *                         a2.z = 0 (no waypoint) or packAnchor(waypoint C on the core outline) + 1 (so 0 can mean "none";
 *                         the +1 is exact in float32: max 2²⁴). Anchors are unit coords (see anchors.ts).
 *                         (a2.rgb is otherwise unused for this type.)
 */
export interface GeometryResult {
  count: number;
  a0: Float32Array;
  a1: Float32Array;
  a2: Float32Array;
  a3: Float32Array;
  derived: Derived;
}

/* ----------------------------------------------------------------------------
   Params — every user-tweakable value. Nested object, JSON-serialisable.
   ------------------------------------------------------------------------- */
export interface Params {
  motion: {
    sideHold: number; // s, sandwich visible
    panIn: number; // s, collapse to flat icon
    topHold: number; // s, flat icon visible
    panOut: number; // s, re-expand
    stagger: number; // 0..0.6, per-particle collapse delay spread
    ease: 'smooth' | 'cubic' | 'quint';
  };
  camera: {
    sideElev: number; // rad, side view elevation
    azimuth: number; // rad, turntable rotation of the stack around its axis; fades to 0 as the stack flattens
    roll: number; // rad, rotation around the line of sight (screen plane); fades to 0 as the stack flattens
    topElev: number; // rad, flat view elevation (0 = straight down the axis)
    sway: number; // rad
    spin: number; // rad
    distance: number; // perspective distance D
    scale: number; // logo size multiplier
  };
  shape: ShapeParams;
  stack: {
    gap: number; // distance between layers (unit)
    breathe: number; // 0..0.3 gap breathing amplitude
    capScale: number; // plane scale of the two caps
    exponent: number; // funnel profile exponent (used by the 'hourglass' preset)
    neck: number; // multiplier on derived.neck
    mouth: number; // multiplier on derived.mouth
  };
  funnel: {
    enabled: boolean;
    mode: ConnectorMode; // what the connector is made of (no geometry rebuild: all modes share the same particles)
    gain: number; // 0..3
    flow: 1 | 2 | 3; // integer multiplier of flow cycles (keeps the loop seamless)
    twist: number; // spiral twist
    /** filaments only, 0..1: 0 = straight A→B (the original), 1 = every strand with a waypoint is routed through it. Plain uniform, no rebuild. */
    bend: number;
  };
  look: {
    brightness: number; // 0.3..2.5
    bloom: number; // 0..1.5
    grain: number; // px of film grain at 1080
    quality: number; // 0.1..1 fraction of allocated particles drawn
    autoQuality: boolean; // governor lowers quality when frames are slow (never raises above `quality`)
    resolution: 540 | 720 | 1080 | 1440;
    /** preview backdrop. 'light' renders with alpha over a light stage (as a transparent export would sit on a light page); exports are unaffected */
    background: 'dark' | 'light';
  };
  colors: {
    mode: 'artwork' | 'custom';
    a: string;
    b: string;
    core: string;
  };
  build: BuildOptions;
}

/* ----------------------------------------------------------------------------
   Player / Renderer facade (implemented by engine/player.ts, consumed by studio.ts)
   ------------------------------------------------------------------------- */
export interface PlayerState {
  /** current loop time in seconds */
  t: number;
  duration: number;
  playing: boolean;
  speed: number;
  /** measured presentation fps (smoothed) */
  fps: number;
  /** particles drawn last frame */
  drawn: number;
  /** quality actually in use (after the governor) */
  quality: number;
}

export type VideoFormat = 'mp4' | 'webm';

export interface VideoOptions {
  fps: number;
  format: VideoFormat;
  /** bits per second */
  bitrate?: number;
  /** seconds to record; default one full loop */
  seconds?: number;
  /** square output size in pixels; default the canvas size from params.look.resolution */
  size?: number;
  /** record with an alpha channel (WebM only) */
  transparent?: boolean;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export interface PlayerApi {
  play(): void;
  pause(): void;
  toggle(): void;
  /** seek and render immediately (pauses nothing; playback continues from here if playing) */
  seek(t: number): void;
  setSpeed(s: number): void;
  setParams(p: Params): void;
  setGeometry(g: GeometryResult, vector: ImageBitmap | HTMLCanvasElement): void;
  getState(): PlayerState;
  /** called after every rendered frame; implementations may coalesce; handler must be cheap */
  subscribe(cb: (s: PlayerState) => void): () => void;
  /** renders the current frame at full requested quality and encodes a PNG */
  exportPng(): Promise<Blob>;
  /** deterministic frame-stepped capture of one loop (or opts.seconds). Restores playback state after. */
  exportVideo(opts: VideoOptions): Promise<Blob>;
  dispose(): void;
}

export type StudioStatus = 'idle' | 'analysing' | 'building' | 'ready' | 'error';
