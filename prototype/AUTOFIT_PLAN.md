# Auto-fit funnel — plan and work split

Goal: any uploaded SVG gets a funnel that fits its silhouette, with sensible defaults and manual override.
**Hard regression rule:** the Maximo preset with default params must look identical to before
(hourglass, `crossSection: 0`, `exponent: 1.3`, shapes split). Everything new is opt-in or gated by `autoFit`.

Shared contract (already written, do not change without telling the integrator):
`src/engine/types.ts` (ShapeParams, FitResult, Derived.rhoNeck/rhoMouth, Params.shape, ArtworkSettings.autoFit,
PROFILE_POINTS=8, PROFILE_LUT=32, RHO_BINS=64), `src/engine/funnelProfile.ts` (profile maths + LUT),
`src/engine/defaults.ts`, `src/engine/geometry/fit.ts` (stub of `fitArtwork`).

## Funnel maths

```
f(a)      = profile (preset or custom points), a = |layer|/half ∈ [0,1], f(0)=0, f(1)=1
base(a)   = neck + (mouth - neck) · f(a)
cross(a,θ)= mix(1, mix(rhoNeck(θ), rhoMouth(θ), f(a)), crossSection)
r(a,θ)    = base(a) · cross(a,θ)
```
θ = angle around `u_cc` in the screen-plane ψ-space used by the shader (atan2(y, x) of the point relative to the core centre).
rho tables: RHO_BINS entries, bin = floor((θ+π)/2π · RHO_BINS), normalised so max = 1.
With `crossSection = 0` or all-ones rho the result must equal the old `funnelR(a)` when preset = 'hourglass'.

## Workstreams (disjoint files)

### A — GL (owner of: `gl/shaders.ts`, `gl/programs.ts`, `gl/renderer.ts`)
- Replace `funnelR(float a)` with `funnelR(float a, float ang)` using `uniform float u_prof[32]`, `uniform float u_rhoN[64]`,
  `uniform float u_rhoM[64]`, `uniform float u_cross`. Linear interpolation in the LUT; rho lookup with linear interpolation
  between bins and wrap-around.
- Replace `u_exp` usage. Keep `u_neck/u_mouth`.
- Every call site passes the angle of the particle's FINAL position in the artwork plane, so the funnel surface is static in the
  artwork frame while particles circulate on it: funnel particles (type 5) use the full `psi` (it does not depend on `rr`, so compute
  `psi` first, then `rr = funnelR(aw, psi) + a3.w`); disc particles use `ang = a0.x`.
- Renderer: compute the LUT each frame only when `params.shape`/`stack.exponent` changed (cache by JSON key), upload with
  `gl.uniform1fv`. Upload rho tables from `derived` when geometry is set (cache Float32Array). `u_cross = params.shape.crossSection`.
- programs.ts: register new uniform names. Array uniforms need the `[0]` location name — verify it works with `getUniformLocation`.
- Import `buildProfileLut` from `../funnelProfile`.

### B — Geometry (owner of: `geometry/build.ts`, `geometry/common.ts` if needed)
- Compute `derived.rhoNeck` (from core pixels, around `coreCentre`) and `derived.rhoMouth` (from cap pixels; all pixels when no caps)
  as RHO_BINS tables: per bin take the p95 distance, fill empty bins from the nearest filled bin (circular), smooth with a
  3-tap circular blur, normalise to max = 1. No core → all ones for rhoNeck. Unmeasurable → all ones.
  Update `emptyResult()` to include the tables.
- Relax the Maximo-tuned clamps: keep `MOUTH_MIN/MAX`, `NECK_RATIO_MIN/MAX` behaviour **for artworks whose measured values already
  fall inside the bands** (Maximo must be bit-identical), but for outliers fit instead of clamping blindly:
  mouth = clamp to [0.55, 0.95] (frame fit), neck ratio clamp [0.2, 0.55]. Explain the new constants in the header comment.
- Re-centre: when there is no core, `coreCentre` is already the whole-art centroid — keep. Nothing else.
- Make sure disc rim/face particles and funnel particles are unaffected by the rho work (rho is only consumed in the shader).
- No-caps safety: leave behaviour (no funnel when no caps) — the fit step guarantees caps by choosing radial mode.

### C — Fit (owner of: `geometry/fit.ts`, `geometry/segment.ts`, `geometry/client.ts`)
- Implement `fitArtwork(raster, art): FitResult` — PURE, on the 512² pool (alpha > ALPHA_SOLID from `common.ts`):
  1. centroid, principal axis (2nd moments) → `aspect` ≥ 1 and axis angle.
  2. `solidity` = area / convex hull area (Andrew's monotone chain on boundary pixels, subsampled), `circularity` from
     perimeter (count boundary pixels) — keep it O(N).
  3. `parts`: run the connected-component labeller used by `segmentShapes` with the default `minArea` (export a small helper
     from segment.ts; do not duplicate the union-find).
  4. Decision:
     - 2–6 parts after merge AND `autoRoles(shapes)` yields a core + two caps → `shapes`, keep `minArea` 0.002.
       **Maximo must pick this branch and produce `shape = DEFAULT_PARAMS.shape`, `exponent 1.3`, crossSection 0.**
     - otherwise → `radial`; `splitAngle` = principal-axis angle + π/2 (so the two caps are the two long halves), normalised
       to 0..π; `coreFrac` from the radial coverage profile (largest radius where ≥ 85 % of the ring is solid, clamped 0.2..0.5).
  5. Shape: crossSection = high (0.9) for solid compact shapes (solidity > 0.9), 0.6 mid, 0.3 for low solidity (< 0.6) or
     fragmented art; preset 'hourglass' with exponent 1.3 for compact, 'cone'/'vase' for elongated (aspect > 1.6) — pick sensibly
     and write the thresholds as named constants with comments.
  6. `summary` string e.g. "Radial split · elliptical cross-section".
- `client.ts` `analyse()`: after rasterising, call `fitArtwork` when `art.autoFit`; segment with the fit's split settings;
  return `fit` in `AnalyseResult` (`AnalyseResult.fit: FitResult | null`). Do NOT mutate `art`.
- Export `labelComponents` summary helper from segment.ts only as needed.

### D — Studio + UI (owner of: `studio.ts`, `studio-types.ts`, `ui/*`)
- `studio.ts`: on analyse result with `fit`, store `lastFit`; when artwork was newly loaded (preset/file/svgText change) AND
  `artwork.autoFit`, apply `fit.shape` and `fit.exponent` to `params.shape` / `params.stack.exponent` via mergeDeep (do not
  touch other params). Re-analyse on `fit`-only changes must NOT overwrite params the user changed.
  New API: `refit()` — sets `autoFit: true`, re-runs analyse and re-applies the fit's shape/exponent.
  Any manual edit of splitMode/minArea/coreFrac/splitAngle via `setArtwork` sets `autoFit: false`.
  Expose `fit: FitResult | null` in `StudioSnapshot`; `ParamGroup` already includes 'shape' (keyof Params).
  Persisted-state merge must tolerate old saves without `shape`/`autoFit` (mergeDeep already does).
- `ArtworkPanel.tsx`: show the fit summary line (from `snapshot.fit`) and a "Re-fit to artwork" ghost button. Use Carbon
  components already in the file; follow the existing `control` classes; no new SCSS unless essential.
- `LookPanel.tsx`: new accordion "Funnel shape" (before "Funnel"): Select "Profile" (PROFILE_PRESETS), Slider "Cross-section"
  (`shape.crossSection`, 0..1), and — only when preset === 'custom' — a compact SVG curve editor (8 draggable points,
  keyboard accessible: arrow keys nudge a focused point, `aria-label`s) writing `shape.points`. Switching a preset to 'custom'
  starts from `presetToPoints(current, exponent)`. Keep "Funnel curve" (exponent) visible only for 'hourglass'. Reset button for group 'shape'.
- Add helper text per `labels.ts` conventions. Carbon a11y: labels, focus rings, reduced motion not relevant.

## Integration (parent agent)
`npx tsc --noEmit` and `npm run build` in `prototype/`; review each diff for contract drift; check Maximo regression by
reasoning on the maths (crossSection 0 ⇒ identical); update SPEC.md.
