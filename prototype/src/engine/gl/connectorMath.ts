/* ============================================================================
   connectorMath.ts — CPU mirror of the filament strand maths in gl/shaders.ts
   (VS_PARTICLE, particle type 5 with u_conn = 2). The UI pictograms use these so
   the preview draws the same curve as the shader. Keep them in lock-step with the GLSL:

     smooth01(x)       <->  sm(x)
     bezierPoint(...)  <->  the filaments block (pA, pB, pC, mid, cb, p1, tt, m)

   Maths: FILAMENT_PLAN.md §1.
   ========================================================================== */

/** Smoothstep on [0, 1], identical to `sm()` in the shader. The input is clamped. */
export function smooth01(x: number): number {
  const c = x < 0 ? 0 : x > 1 ? 1 : x;
  return c * c * (3 - 2 * c);
}

/**
 * Position of one filament strand at parameter `t`, as the shader computes it.
 *
 * A, B and C are relative to the core centre (the shader's pA, pB, pC). C is the
 * waypoint on the core outline; pass null/undefined when the strand has none (the
 * shader's a2.z == 0 case). A numeric C of 0,0 is a real point and is used as such.
 *
 * `t` is UNSMOOTHED, in 0..1 (i.e. 0.5 * (sg + 1)); smooth01 is applied here, as in the shader.
 *
 * With bend <= 0.001 (or no C) this is the straight line mix(A, B, smooth01(t)).
 * Otherwise it is the quadratic Bezier with mid = (A + B) / 2, Cb = mix(mid, C, bend),
 * control point P1 = 2·Cb - mid. It passes through Cb at smooth01(t) = 1/2.
 */
export function bezierPoint(
  ax: number, ay: number,
  bx: number, by: number,
  cx: number | null | undefined, cy: number | null | undefined,
  t: number, bend: number,
): [number, number] {
  const s = smooth01(t);
  // !(bend > 0.001) also catches NaN, matching the GLSL `u_bend > 0.001` test
  if (!(bend > 0.001) || cx == null || cy == null) {
    return [ax * (1 - s) + bx * s, ay * (1 - s) + by * s];
  }
  const mx = 0.5 * (ax + bx), my = 0.5 * (ay + by);
  const qx = mx * (1 - bend) + cx * bend, qy = my * (1 - bend) + cy * bend; // Cb = mix(mid, C, bend)
  const p1x = 2 * qx - mx, p1y = 2 * qy - my;                               // control point P1
  const u = 1 - s;
  return [
    u * u * ax + 2 * u * s * p1x + s * s * bx,
    u * u * ay + 2 * u * s * p1y + s * s * by,
  ];
}
