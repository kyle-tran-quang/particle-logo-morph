/* ============================================================================
   funnelProfile.ts — pure CPU maths for the funnel radius profile f(a). No DOM, no GL.
   The shader samples the LUT produced here; the UI draws the same curve. Keep them in agreement.

   a ∈ [0,1]: 0 = at the core (neck side), 1 = at the caps (mouth side).
   funnel radius = neck + (mouth − neck) · f(a)      (then multiplied by the cross-section factor, see types.ts)
   ========================================================================== */
import { PROFILE_LUT, PROFILE_POINTS } from './types';
import type { ProfilePreset, ShapeParams } from './types';

export const PROFILE_PRESETS: { id: ProfilePreset; label: string }[] = [
  { id: 'hourglass', label: 'Hourglass' },
  { id: 'cone', label: 'Cone' },
  { id: 'tornado', label: 'Tornado' },
  { id: 'vase', label: 'Vase' },
  { id: 'cylinder', label: 'Cylinder' },
  { id: 'trumpet', label: 'Trumpet' },
  { id: 'custom', label: 'Custom curve' },
];

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** f(a) of a preset. `exponent` is stack.exponent and only affects 'hourglass'. All presets satisfy f(0)=0, f(1)=1. */
export function presetProfile(preset: Exclude<ProfilePreset, 'custom'>, a: number, exponent: number): number {
  const x = clamp01(a);
  switch (preset) {
    case 'hourglass': return Math.pow(Math.max(x, 1e-6), exponent);
    case 'cone': return x;
    case 'tornado': return Math.pow(Math.max(x, 1e-6), 2.6);
    case 'vase': return x + 0.28 * Math.sin(Math.PI * x);
    case 'cylinder': return Math.min(1, x / 0.12);
    case 'trumpet': return 1 - Math.pow(1 - x, 2.5);
  }
}

/** Piecewise-linear f(a) through `points` (PROFILE_POINTS values, point i at a = i/(n-1)). */
export function customProfile(points: number[], a: number): number {
  const n = points.length;
  if (n === 0) return clamp01(a);
  if (n === 1) return points[0];
  const t = clamp01(a) * (n - 1);
  const i = Math.min(n - 2, Math.floor(t));
  const f = t - i;
  return points[i] + (points[i + 1] - points[i]) * f;
}

export function profileAt(shape: ShapeParams, exponent: number, a: number): number {
  return shape.preset === 'custom' ? customProfile(shape.points, a) : presetProfile(shape.preset, a, exponent);
}

/** PROFILE_LUT samples of f at a = i/(PROFILE_LUT-1), clamped to [0, 1.2]. This is what the renderer uploads. */
export function buildProfileLut(shape: ShapeParams, exponent: number): Float32Array {
  const out = new Float32Array(PROFILE_LUT);
  for (let i = 0; i < PROFILE_LUT; i++) {
    const v = profileAt(shape, exponent, i / (PROFILE_LUT - 1));
    out[i] = Math.min(1.2, Math.max(0, Number.isFinite(v) ? v : 0));
  }
  return out;
}

/** Linear LUT lookup — the exact function the shader implements (GLSL: profile(a)). */
export function sampleLut(lut: Float32Array, a: number): number {
  const t = clamp01(a) * (lut.length - 1);
  const i = Math.min(lut.length - 2, Math.floor(t));
  return lut[i] + (lut[i + 1] - lut[i]) * (t - i);
}

/** Sample the points of a preset into a custom curve (used when the user switches a preset to 'custom'). */
export function presetToPoints(preset: Exclude<ProfilePreset, 'custom'>, exponent: number): number[] {
  const pts: number[] = [];
  for (let i = 0; i < PROFILE_POINTS; i++) pts.push(+presetProfile(preset, i / (PROFILE_POINTS - 1), exponent).toFixed(3));
  return pts;
}
