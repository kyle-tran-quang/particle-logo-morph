# Connector modes (Funnel / Tunnel / Filaments) — plan and work split

Goal: the connector between the two cap layers can be more than a hollow funnel, and its shape comes from the artwork.
**Hard regression rule:** with `funnel.mode === 'funnel'` (the default) the render must be IDENTICAL to before. The main seeded RNG
stream in build.ts must not be disturbed (new random numbers come from a SEPARATE stream), and the funnel branch of the shader is unchanged.

Shared contract (already written, do not change without telling the integrator):
`src/engine/types.ts` (`ConnectorMode`, `Params.funnel.mode`, FUNNEL particle doc incl. a2.x/a2.y anchors),
`src/engine/anchors.ts` (`packAnchor` / `unpackAnchor`, 12 bits per axis), `src/engine/defaults.ts` (`funnel.mode: 'funnel'`).

No geometry rebuild when the mode changes: every funnel particle carries what all three modes need
(q = a0.zw landing pixel, anchors in a2.xy). `funnel.mode` is a plain uniform.

## Maths (shader, particle type 5)

Common: `pp, qq, aq, aw, sg` exactly as today (flow position, signed distance sg ∈ [-1,1] along the axis; sg<0 = capA side, z = sg·half·G).
`scale(aw) = (u_neck + (u_mouth - u_neck)·profile(aw)) / u_mouth` — 1 at the caps, neck/mouth at the centre; follows the profile LUT, so
the Cylinder preset gives a straight extrusion and Cone/Tornado etc. work for free. Multiply by `mix(1.0, u_capScale, aw)` so the strand lands on the capScaled cap pixel.
`rel(p) = p - u_cc` (unit coords relative to the core centre; same convention as caps/collapse).
Swirl: rotate the 2-D position by `ang = twist-driven`, which MUST be 0 at |sg| = 1 (so ends meet the caps exactly) and periodic in the loop phase.
Recommended: `ang = u_twist * 0.35 * (1.0 - aw) * sin(u_ph + 2.0 * sg)`.

* **tunnel** (`u_conn = 1`): `s = rot(ang) · rel(a0.zw) · scale(aw) · mix(1,u_capScale,aw)`; add a little radial jitter from `a3.w` (it is ±0.035).
* **filaments** (`u_conn = 2`): `A = unpack(a2.x)`, `B = unpack(a2.y)`; `t = sm(0.5*(sg+1.0))`; `m = mix(rel(A), rel(B), t)`;
  `s = rot(ang) · m · scale(aw) · mix(1,u_capScale,aw)`. At sg = -1 the particle sits on pixel A of capA, at sg = +1 on pixel B of capB.
* colour / gain / edge fade / collapse: unchanged from the funnel branch (`col = mix(u_pcore, endc, wc)` etc.), so the connector keeps the palette look.

## Workstreams (disjoint files)

### A — GL (owner: `gl/shaders.ts`, `gl/programs.ts`, `gl/renderer.ts`)
- New uniform `u_conn` (float: 0 funnel, 1 tunnel, 2 filaments), set from `p.funnel.mode` every frame. Register in programs.ts.
- Implement the two branches above inside `if (type == 5)`; funnel branch (`u_conn < 0.5`) byte-for-byte unchanged in behaviour.
- GLSL anchor decode exactly as in anchors.ts header.
- Defensive: unknown mode ⇒ 0 (funnel). Old params without `funnel.mode`: `p.funnel.mode ?? 'funnel'`.
- Do not touch any other file.

### B — Geometry (owner: `geometry/build.ts`)
- Build FILAMENTS = 900 (named constant) anchor pairs BEFORE the particle loop using a SEPARATE RNG `rand2 = mulberry32(seed ^ 0x9e3779b9)`.
  Pair: A = pixel from capsA pool (same band/inner pick logic as `pick` but with rand2), B = pixel from capsB chosen to be at a similar ANGLE about
  `coreCentre` (bin capsB pixels into 64 angular bins like the rho tables; pick bin of angle(A) + (rand2-0.5)*0.6 rad, nearest non-empty bin; random pixel in it).
  If a pool is empty fall back to allPool.
- For each T_FUNNEL particle (inside the existing branch): choose filament `f = floor(rand2()*FILAMENTS)`, take its A/B unit coords, add jitter
  `(rand2()-0.5)*0.008` per axis, store `a2[j] = packAnchor(A)`, `a2[j+1] = packAnchor(B)`, `a2[j+2] = 0` (instead of the pixel colour; a2.rgb is unused for this
  type — verify by grep of the shader and renderer before changing). Do NOT change any call of the main `rand` (count/order must be identical), do NOT change `a2.w` logic.
- Update the layout comment in the file header if one lists a2. Funnel particles only exist when `hasCaps`, so pools exist then.
- Do not touch any other file.

### D — UI (owner: `ui/*`, `studio.ts` only if needed)
- LookPanel.tsx: rename accordion "Funnel" → "Connector". Add at its top a `ParamSelect` `path="funnel.mode"` label "Type" with options Funnel / Tunnel / Filaments
  and helper "Funnel is a hollow shell. Tunnel fills it with shrinking copies of your logo. Filaments draws strands from one layer to the other."
  Toggle label "Show funnel" → "Show connector"; Brightness helper "How bright the connector particles are."; flow helper wording → "connector".
  Twist slider label stays "Twist"; helper "How tightly the connector swirls."
- Rename accordion "Funnel shape" → "Connector shape". Show the "Cross-section" slider only when `funnel.mode === 'funnel'`; for tunnel/filaments show a one-line
  control__helper "Tunnel and filaments already follow your logo's outline." instead. Profile select + curve editor stay (they set how the connector narrows).
- Particles accordion: label "Funnel density" → "Connector density", helper "Share of particles that make up the connector. Rebuilds the particles."
- labels.ts: add `CONNECTOR_HELP` string if that is the convention; update PROFILE_HELP wording from funnel → connector only if it says "funnel".
- Do not touch engine/**.

## Integration (parent agent)
tsc + build; Node test of `packAnchor` round trip and of build.ts anchors on real presets (resvg); regression check that funnel-mode
buffers (a0,a1,a3 and a2.w) are bit-identical to the pre-change build; update SPEC.md.
