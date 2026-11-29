import { memo, useId } from 'react';
import type { ConnectorSuggestion } from '../engine/types';
import { bezierPoint } from '../engine/gl/connectorMath';

/**
 * Side-on schematic of the 3D stack with the connector style drawn between the two outer layers.
 * Static SVG (no animation). The card around it carries the text, so it is aria-hidden.
 *
 * Filament styles use `suggestion.strands` (the real strand topology of THIS artwork): x runs along the stack axis, the
 * lateral offset is the strand's position perpendicular to the mean A→B direction, and waypoint strands bend through C.
 * Without data every style falls back to a generic drawing of that style so the card is never blank.
 */

const W = 96;
const H = 72;
const CY = 36;
/** connector runs between the inner faces of the two outer layers */
const X0 = 17;
const X1 = 79;
const XM = (X0 + X1) / 2;
/** largest lateral offset (px) a strand may reach */
const LAT = 17;
const SAMPLES = 28;
const TAU = Math.PI * 2;

interface Lateral { a: number; b: number; c: number }

/** Project the flat [ax,ay,bx,by,cx,cy] strand list onto one lateral axis, centred and scaled to ±LAT. */
function lateralStrands(flat: number[], withC: boolean): Lateral[] | null {
  const n = Math.floor(flat.length / 6);
  if (n < 2) return null;
  for (let i = 0; i < n * 6; i++) if (!Number.isFinite(flat[i])) return null;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) { dx += flat[i * 6 + 2] - flat[i * 6]; dy += flat[i * 6 + 3] - flat[i * 6 + 1]; }
  dx /= n; dy /= n;
  const len = Math.hypot(dx, dy);
  // perpendicular to the mean A→B direction; straight down the page when the strands do not travel sideways
  const nx = len > 0.05 ? -dy / len : 0;
  const ny = len > 0.05 ? dx / len : 1;
  const proj = (x: number, y: number) => x * nx + y * ny;
  let centre = 0;
  for (let i = 0; i < n; i++) centre += proj(flat[i * 6], flat[i * 6 + 1]) + proj(flat[i * 6 + 2], flat[i * 6 + 3]);
  centre /= 2 * n;
  const raw = Array.from({ length: n }, (_, i) => ({
    a: proj(flat[i * 6], flat[i * 6 + 1]) - centre,
    b: proj(flat[i * 6 + 2], flat[i * 6 + 3]) - centre,
    c: withC ? proj(flat[i * 6 + 4], flat[i * 6 + 5]) - centre : 0,
  }));
  const peak = raw.reduce((m, r) => Math.max(m, Math.abs(r.a), Math.abs(r.b), Math.abs(r.c)), 1e-3);
  const k = LAT / peak;
  return raw.map((r) => ({ a: r.a * k, b: r.b * k, c: r.c * k }));
}

/**
 * Schematic ordering: keep the real spread of the artwork's strand ends but match them by rank, so strands keep
 * their order along the stack instead of crossing. A rotated copy (B = -A in unit coords) would otherwise draw as a
 * cross-over and look the same as the "through the centre" style.
 */
function byRank(list: Lateral[]): Lateral[] {
  const asc = (key: keyof Lateral) => list.map((s) => s[key]).sort((x, y) => x - y);
  const a = asc('a');
  const b = asc('b');
  const c = asc('c');
  return a.map((_, i) => ({ a: a[i], b: b[i], c: c[i] }));
}

const fan = (k: number, n: number) => (n === 1 ? 0 : (k / (n - 1)) * 2 - 1);

/** generic stand-ins when the artwork has no strand data */
function genericStrands(id: string): Lateral[] {
  const n = id === 'ribbon' ? 9 : 7;
  return Array.from({ length: n }, (_, k) => {
    const f = fan(k, n);
    if (id === 'ribbon') return { a: f * 7, b: f * LAT, c: 0 };
    if (id === 'through-core') return { a: f * LAT, b: f * LAT, c: 0 };
    return { a: f * 15, b: f * 15, c: 0 };
  });
}

/** lateral offset (px, +down) of one strand at u ∈ [0,1] along the axis; same maths as the shader (smoothstep + Bézier through C) */
const strandAt = (s: Lateral, u: number, bend: number) => bezierPoint(0, s.a, 0, s.b, 0, s.c, u, bend)[1];

const path = (pts: [number, number][], close = false) =>
  pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('') + (close ? 'Z' : '');

const alongX = (u: number) => X0 + (X1 - X0) * u;

function sampleStrand(s: Lateral, bend: number, wobble?: { amp: number; phase: number }): [number, number][] {
  return Array.from({ length: SAMPLES + 1 }, (_, i) => {
    const u = i / SAMPLES;
    const w = wobble ? wobble.amp * Math.sin(TAU * (1.25 * u) + wobble.phase) * Math.sin(Math.PI * u) : 0;
    return [alongX(u), CY + strandAt(s, u, bend) + w];
  });
}

/** funnel half-height at u: narrow at the centre layer, wide at the outer layers */
const hourglass = (u: number) => 6 + 13 * Math.abs(2 * u - 1) ** 1.6;

interface Drawn { grad: string }

function Funnel({ grad }: Drawn) {
  const top: [number, number][] = [];
  const bot: [number, number][] = [];
  for (let i = 0; i <= SAMPLES; i++) {
    const u = i / SAMPLES;
    top.push([alongX(u), CY - hourglass(u)]);
    bot.push([alongX(u), CY + hourglass(u)]);
  }
  const outline = path(top) + path(bot.slice().reverse()).replace('M', 'L') + 'Z';
  return <path d={outline} fill={`url(#${grad})`} fillOpacity={0.16} stroke={`url(#${grad})`} strokeWidth={1.5} strokeLinejoin="round" />;
}

function Tunnel({ grad }: Drawn) {
  const rings = 7;
  return (
    <>
      {Array.from({ length: rings }, (_, k) => {
        const u = k / (rings - 1);
        return <ellipse key={k} cx={alongX(u)} cy={CY} rx={2.4} ry={hourglass(u) * 0.95} fill="none" stroke={`url(#${grad})`} strokeWidth={1.3} />;
      })}
    </>
  );
}

function Strands({ strands, grad, bend, fill }: Drawn & { strands: Lateral[]; bend: number; fill?: boolean }) {
  let sheet: string | null = null;
  if (fill) {
    const hi: [number, number][] = [];
    const lo: [number, number][] = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const u = i / SAMPLES;
      const ys = strands.map((s) => strandAt(s, u, bend));
      hi.push([alongX(u), CY + Math.min(...ys)]);
      lo.push([alongX(u), CY + Math.max(...ys)]);
    }
    sheet = path(hi) + path(lo.slice().reverse()).replace('M', 'L') + 'Z';
  }
  return (
    <>
      {sheet ? <path d={sheet} fill={`url(#${grad})`} fillOpacity={0.22} stroke="none" /> : null}
      {strands.map((s, i) => (
        <path key={i} d={path(sampleStrand(s, bend))} fill="none" stroke={`url(#${grad})`} strokeWidth={1.1} strokeLinecap="round" strokeOpacity={0.92} />
      ))}
    </>
  );
}

function Sparse({ strands, grad }: Drawn & { strands: Lateral[] }) {
  // ~5 loose, wandering curves
  const pick = Array.from({ length: 5 }, (_, k) => strands[Math.round((k * (strands.length - 1)) / 4)]);
  return (
    <>
      {pick.map((s, i) => (
        <g key={i}>
          <path d={path(sampleStrand(s, 0, { amp: 5, phase: i * 1.7 }))} fill="none" stroke={`url(#${grad})`} strokeWidth={1.2} strokeLinecap="round" />
          <circle cx={X0} cy={CY + s.a} r={1.4} fill={`url(#${grad})`} />
          <circle cx={X1} cy={CY + s.b} r={1.4} fill={`url(#${grad})`} />
        </g>
      ))}
    </>
  );
}

function Helix({ strands, grad }: Drawn & { strands: Lateral[] }) {
  const mean = strands.reduce((m, s) => m + (Math.abs(s.a) + Math.abs(s.b)) / 2, 0) / strands.length;
  const amp = Math.min(15, Math.max(9, mean));
  const turns = 1.5;
  const wave = (phase: number): [number, number][] => Array.from({ length: SAMPLES * 2 + 1 }, (_, i) => {
    const u = i / (SAMPLES * 2);
    return [alongX(u), CY + amp * Math.sin(TAU * turns * u + phase)];
  });
  const rungs = Array.from({ length: 11 }, (_, k) => k / 10);
  return (
    <>
      {rungs.map((u, k) => {
        const y = amp * Math.sin(TAU * turns * u);
        return <line key={k} x1={alongX(u)} x2={alongX(u)} y1={CY + y} y2={CY - y} stroke={`url(#${grad})`} strokeWidth={0.8} strokeOpacity={0.4} />;
      })}
      <path d={path(wave(0))} fill="none" stroke={`url(#${grad})`} strokeWidth={1.6} strokeLinecap="round" />
      <path d={path(wave(Math.PI))} fill="none" stroke={`url(#${grad})`} strokeWidth={1.6} strokeLinecap="round" />
    </>
  );
}

const layerPoints = (cx: number, outerSign: 1 | -1) => {
  const outer = cx + outerSign * 4;
  const inner = cx - outerSign * 4;
  return `${outer},${CY - 27} ${inner},${CY - 21} ${inner},${CY + 21} ${outer},${CY + 27}`;
};

interface Props {
  suggestion: ConnectorSuggestion;
  /** artwork colour of outer layer 1 (left) */
  colorA: string;
  /** artwork colour of outer layer 2 (right) */
  colorB: string;
  /** rendered width in px (height follows the 4:3 box); omit to fill the container */
  size?: number;
}

export const ConnectorPictogram = memo(function ConnectorPictogram({ suggestion, colorA, colorB, size }: Props) {
  const grad = `cp-grad-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const { id, mode, bend, recipe } = suggestion;
  const isFilament = mode === 'filaments';
  const raw = isFilament ? lateralStrands(suggestion.strands, recipe.waypoint) : null;
  let measured = raw && (id === 'parallel' || id === 'ribbon' || id === 'through-core') ? byRank(raw) : raw;
  // a ribbon is a sheet that fans out: narrow at outer layer 1, wide at outer layer 2
  if (measured && id === 'ribbon') measured = measured.map((s) => ({ ...s, a: s.a * 0.35 }));

  let body: React.ReactNode;
  if (!isFilament) {
    body = id === 'tunnel' || mode === 'tunnel' ? <Tunnel grad={grad} /> : <Funnel grad={grad} />;
  } else if (id === 'sparse') {
    body = <Sparse strands={measured ?? genericStrands('sparse')} grad={grad} />;
  } else if (id === 'helix') {
    body = <Helix strands={measured ?? genericStrands('helix')} grad={grad} />;
  } else if (id === 'ribbon') {
    body = <Strands strands={measured ?? genericStrands('ribbon')} grad={grad} bend={0} fill />;
  } else if (id === 'through-core') {
    body = <Strands strands={measured ?? genericStrands('through-core')} grad={grad} bend={bend > 0 ? bend : 0.85} />;
  } else {
    // parallel, and any other filament style: the strands as measured
    body = <Strands strands={measured ?? genericStrands(id)} grad={grad} bend={recipe.waypoint ? bend : 0} />;
  }

  return (
    <svg
      className="connector-pictogram"
      viewBox={`0 0 ${W} ${H}`}
      width={size}
      height={size ? (size * H) / W : undefined}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={grad} gradientUnits="userSpaceOnUse" x1={X0} y1={0} x2={X1} y2={0}>
          <stop offset="0" style={{ stopColor: colorA }} />
          <stop offset="1" style={{ stopColor: colorB }} />
        </linearGradient>
      </defs>
      {/* centre ring, behind the connector */}
      <ellipse className="connector-pictogram__ring" cx={XM} cy={CY} rx={4.5} ry={16} />
      {body}
      {/* the two tilted outer layers */}
      <polygon className="connector-pictogram__layer" points={layerPoints(X0 - 5, -1)} />
      <polygon className="connector-pictogram__layer" points={layerPoints(X1 + 5, 1)} />
    </svg>
  );
});
