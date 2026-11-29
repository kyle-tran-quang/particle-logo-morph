/* ============================================================================
   anchors.ts — pack a unit-coordinate point (u, v ∈ [-1, 1]) into ONE float32 so a vertex attribute can carry two
   anchors in a2.xy. 12 bits per axis (4096 levels, 0.0005 unit ≈ 0.1 px at 1080p): packed = x12 + y12 · 4096 < 2²⁴,
   which float32 represents exactly. The GLSL decode in gl/shaders.ts MUST mirror unpackAnchor:

       float yy = floor(p / 4096.0);          // p / 4096 is exact (power of two)
       float xx = p - yy * 4096.0;
       vec2  uv = vec2(xx, yy) * (2.0 / 4095.0) - 1.0;
   ========================================================================== */
export const ANCHOR_LEVELS = 4096;

export function packAnchor(u: number, v: number): number {
  const q = (t: number): number => {
    const x = Math.round(((Math.min(1, Math.max(-1, t)) + 1) * 0.5) * (ANCHOR_LEVELS - 1));
    return x < 0 ? 0 : x > ANCHOR_LEVELS - 1 ? ANCHOR_LEVELS - 1 : x;
  };
  return q(u) + q(v) * ANCHOR_LEVELS;
}

export function unpackAnchor(p: number): [number, number] {
  const yy = Math.floor(p / ANCHOR_LEVELS);
  const xx = p - yy * ANCHOR_LEVELS;
  const k = 2 / (ANCHOR_LEVELS - 1);
  return [xx * k - 1, yy * k - 1];
}
