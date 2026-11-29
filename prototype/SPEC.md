# Particle logo prototype — SPEC (shared by all workstreams)

Goal: a browser prototype where the user uploads / edits ANY SVG and a GPU-accelerated particle
"sandwich" loop plays with live controls. Visual reference = `../maximo-icon/maximo-sandwich-square-pan.html`
(CPU version; read it — its `render()` is the behaviour to match). The prototype must match its look
for the bundled Maximo SVG (`src/presets/maximo.svg`), and be much faster.

Files you may NOT edit (owned by the integrator): `src/engine/types.ts`, `defaults.ts`, `timeline.ts`,
`src/studio.ts`, `src/studio-types.ts`. If you need a contract change, say so in your final report.

Stack: Vite 7, React 18, TS strict, `@carbon/react` 1.121, `@carbon/icons-react`, Sass. Run from `prototype/`.
Checks: `npx tsc --noEmit` must pass for your files. No new runtime deps without strong reason (dev-only test tooling is fine).

## 1. Architecture

```
SVG text ──analyse()──► RasterResult (512² RGBA pool + 1024² vector) ─► SegmentResult (labels, parts)
                         + auto Roles                    [main thread, geometry/ workstream]
roles + BuildOptions ──build()──► GeometryResult (GPU-ready typed arrays)   [Web Worker]
GeometryResult ─► Player.setGeometry() ─► WebGL2 renders; Params are UNIFORMS (live, no rebuild)   [gl/ workstream]
UI (Carbon) ─► studio.setParams / setArtwork / setRole …                       [ui/ workstream]
```
Rebuild happens only for: SVG/artwork settings, roles, `params.build.*`. Everything else is a uniform.

## 2. Coordinates

Unit space: the square raster frame spans u,v ∈ [-1,1], origin at frame centre, +v DOWN (screen space).
512² pool pixel (x,y) ↔ u = (x+r)/512*2-1, v = (y+r)/512*2-1 with r∈[0,1) jitter.
Screen px per unit: `S = 238 * (res/1080) * camera.scale` (res = canvas edge in px; centre at res/2).
Stack axis = scene z; it passes through `derived.coreCentre` (call `cc`). "Axis coords" = frame coords − cc.

## 3. Render maths (GPU port of the CPU `render(t)` — keep every constant unless noted)

Per frame (CPU side, uniforms): P = loopDuration(motion); t = loop time mod P; ph = 2πt/P;
pan = panAt(t, motion) (from `timeline.ts`); vec = smooth(clamp((pan-0.85)/0.15)); partAlpha = 1-vec;
theta = spin·sin(ph)·(1-pan); phi = sideElev+(topElev-sideElev)·pan + sway·sin(ph+1)·(1-pan);
G = stack.gap·(1+stack.breathe·sin(ph)); fr = floor(t·30+1e-6); D = camera.distance.
neck = derived.neck·stack.neck; mouth = derived.mouth·stack.mouth;
funnelR(a, θ) = (neck+(mouth-neck)·f(a)) · cross(a, θ). **Auto-fit update** (see AUTOFIT_PLAN.md): f is a 32-sample LUT built by
`funnelProfile.buildProfileLut(params.shape, stack.exponent)` ('hourglass' ⇒ f=a^exponent); cross = mix(1, mix(rhoNeck(θ), rhoMouth(θ), f(a)), shape.crossSection)
with 64-bin tables from `derived.rhoNeck/rhoMouth` (max-normalised silhouette radii). crossSection 0 ⇒ the original circular funnel.
`geometry/fit.ts` (`fitArtwork`) picks shapes vs radial split + a funnel look when `artwork.autoFit`; manual split edits turn autoFit off, "Re-fit to artwork" turns it on.
**Connector modes** (see CONNECTOR_PLAN.md): `params.funnel.mode` ('funnel' | 'tunnel' | 'filaments') is a plain uniform `u_conn`; no rebuild. Type-5 particles carry a landing pixel (a0.zw) and two packed filament anchors (a2.x/a2.y, `anchors.ts`, built from a separate RNG in build.ts). Tunnel = logo pixel scaled by the profile toward the neck; filaments = strand from anchor A (capA) to B (capB), both with a swirl that is 0 at the caps.

Palette colours (sRGB 0..1): from `derived.colors` if `colors.mode==='artwork'` else `params.colors`.
Quality q = effective quality (user quality × governor); draw first n=floor(count·q) particles; every gain *= 1/q.
Density compensation: gain *= clamp((res/1080)², 0.6, 2.0). Points are 1×1 px (`gl_PointSize=1`), snapped to
pixel centres (round X,Y — nearest-pixel splat is the dust look).

Vertex shader per particle (attributes a0..a3 vec4, see types.ts GeometryResult; `i = gl_VertexID`):
```
type = int(a1.x); k = a1.y; delay = a1.z; gain0 = a1.w
type < 5 (sandwich layers):
  sandwich pos s (axis coords):
    CAP_A/CAP_B : s = (p - cc) * stack.capScale
    CORE        : s = (p - cc)
    DISC_RIM/FACE: ak=|k|; rk = funnelR(ak/half); ang=p.x
                  RIM : rr = rk + p.y            FACE: rr = rk * p.y
                  s = (cos ang, sin ang)*rr
  z = k*G + 0.03*sin(ph + k*0.9)
  gain = gain0*(1 + 0.30*sin(ph - k*0.8));  col = a2.rgb
  DISC types override col: w = 0.18 + 0.4*(ak-1)/max(1,discs-1);  tint = k<0 ? palette.a : palette.b
                          col = mix(palette.core, tint, w)        (live-recolourable, NOT a2)
  CAP/CORE with colors.mode==='custom': keep pixel colour (custom palette only affects discs + funnel)
type == 5 (funnel; skipped when !funnel.enabled → emit off-screen):
  pp = fract(a0.x + a1.y*funnel.flow * t/P);  qq = 2pp-1;  aq=|qq|;  as = aq^1.5;  sg = qq<0 ? -as : as
  rr = funnelR(as) + a3.w;  psi = a0.y + funnel.twist*sg - ph
  s = (rr cos psi, rr sin psi);  z = sg*half*G           (half = derived.half; CPU had 4 = half for 3 discs)
  edge = smooth(clamp(pp/0.07))*smooth(clamp((1-pp)/0.07));  neckGlow = exp(-sg*sg/0.05)
  gain = (0.55 + 1.5*neckGlow)*edge*funnel.gain
  wc = as^0.8;  end = qq<0 ? palette.a : palette.b;  col = mix(palette.core, end, wc)
collapse:
  ce = smooth(clamp((pan - motion.stagger*delay)/0.6))
  qa = a0.zw - cc            (flat target, axis coords)
  pos = s + (qa - s)*ce;   z *= (1-ce);   gain += (a2.w - gain)*ce;   col = mix(col, a3.rgb, ce)
  pos += cc*ce               (so the flat state lands on frame coords)
camera:
  xr = pos.x*cos(theta) - pos.y*sin(theta);  yr = pos.x*sin(theta) + pos.y*cos(theta)
  sy = yr*cos(phi) + z*sin(phi);  sz = -yr*sin(phi) + z*cos(phi);  f = D/(D+sz)
  X = res/2 + xr*S*f;  Y = res/2 + sy*S*f
  gain *= clamp(1 - sz*0.18, 0.55, 1.35)
grain (30 Hz): hh = hash32(i, fr) (same integer hash as CPU, via uint ops);
  X += (((hh&255)+((hh>>8)&255))/255 - 1) * grain*(res/1080);  Y += ((((hh>>16)&255)+(hh>>24))/255 - 1) * grain*(res/1080)
output: vec4(col * 1.3 * 255 * gain * look.brightness, 1)  → additive blend into an RGBA16F target
        (values are in the CPU's 0..255-ish accumulator units; 16F holds them fine)
```
Resolve pass (full-screen): per pixel `mx = max(r,g,b)`; if mx<=0 → black; `out = rgb * (1 - exp(-mx*0.85/220)) * 255 / mx / 255`
i.e. hue-preserving `LUT_OUT[k]=255(1-exp(-k/220))` with k = 0.85·mx. (Do the maths in the same 0..255 scale.)
Composite order on the output canvas: clear to bg (black) → crisp vector image (premultiplied, alpha `vec`, drawn as a
quad covering `[-S,S]²` around the centre) → particle layer ×`partAlpha` additive → bloom ×`look.bloom` additive.
Bloom: bright-pass = tone-mapped colour squared, half-res, 5-level down/up-sample chain (linear filtering, up-weight 0.9);
the CPU version is in `bloom()`. Any visually equivalent dual-filter blur is fine; must stay cheap (< 1.5 ms at 1080 on integrated GPU).
Required GL: WebGL2 + `EXT_color_buffer_float` (or `EXT_color_buffer_half_float`) with float blending. If unavailable, throw a
descriptive Error from `createPlayer` (UI shows it).

## 4. Player behaviour (gl workstream, `src/engine/gl/player.ts`, export `createPlayer(canvas: HTMLCanvasElement): PlayerApi`)

* rAF loop; renders only when playing, when seeked, when params/geometry change, or on resize. Paused + idle = zero GPU work.
* `canvas.width/height = look.resolution` (square). CSS sizing is the UI's job.
* Time: `t = ((now - start)/1000 * speed) % P` while playing; `seek(t)` sets t; `setParams` may change P → keep phase fraction.
* Upload geometry as 4 static VBOs (`STATIC_DRAW`), VAO; geometry replacement frees old buffers. Vector image → texture (premultiplied, mipmapped, LINEAR).
* Auto-quality governor (when `look.autoQuality`): EMA of CPU frame interval; if the page is playing and measured frame time
  (rAF delta) > 20 ms for ~20 frames lower q by 15 % (floor 0.15); if < 14 ms for ~90 frames raise q by 5 % up to `look.quality`.
  Never active during exports. `getState().quality/drawn/fps` report it.
* Pause when `document.hidden`. Handle `webglcontextlost/restored` (rebuild resources, re-upload cached geometry).
* `exportPng()`: render once at full quality (q=user quality, no governor) then `canvas.toBlob`. Needs `preserveDrawingBuffer` OR render+toBlob in the same task — pick the robust one.
* `exportWebm(opts)`: pause live loop, step t deterministically over one loop, `canvas.captureStream(0)` + `track.requestFrame()` + `MediaRecorder`
  (`video/webm;codecs=vp9` → fall back to vp8 → default). Pace one rendered frame per 1/fps of wall time (MediaRecorder timestamps by wall clock).
  Report progress, honour AbortSignal, restore previous playing state/time/quality in `finally`.
* `setGeometry` before first `setParams` is possible; `setParams` before geometry must not throw.
* No React in this folder. No per-frame allocations (reuse typed arrays/uniform locations).

## 5. Geometry workstream (`src/engine/geometry/*`)

Exports (exact; `studio.ts` imports them):
```ts
// geometry/client.ts
export interface AnalyseResult { raster: RasterResult; seg: SegmentResult; roles: Role[] }
export interface BuildArgs { raster: RasterResult; seg: SegmentResult; roles: Role[]; artwork: ArtworkSettings; options: BuildOptions }
export interface GeometryClient {
  analyse(a: ArtworkSettings): Promise<AnalyseResult>;   // throws Error(userReadableMessage) for invalid/empty/oversized SVG
  build(args: BuildArgs): Promise<GeometryResult>;       // a newer call supersedes an older one: older rejects with DOMException name 'AbortError'
  dispose(): void;
}
export const geometryClient: GeometryClient;
```
**analyse (main thread; needs DOM):**
1. Validate: parses as XML with an `<svg>` root; reject `<script>`/`<foreignObject>`-only/zero-size; text ≤ 2 MB. Strip `<script>`, `on*=` attrs and external `href`/`url()` (non-fragment, non-data:) before rendering. Never inject into DOM — only `Blob`→`<img>` (use `decode()`).
2. Determine intrinsic box from `viewBox` (fall back to width/height, else bbox via a temporary measured render). Normalise: set explicit `width/height/viewBox`, `preserveAspectRatio="xMidYMid meet"`, make it square by centring in a square frame (so non-square art is letter-boxed in the unit square).
   `artwork.fit`: first rasterise at 256², compute alpha bbox, expand 6 %, then use that square as the frame.
3. Raster the pool at 512² (`willReadFrequently`) → `pool` (non-premultiplied RGBA from getImageData). Raster `vector` at 1024² (ImageBitmap via createImageBitmap(canvas) or the canvas itself).
4. Segment `pool` (alpha > 25 = solid): `shapes` = 8-connected component labelling (two-pass union-find, Uint16 labels, ≤ 4096 comps, iterative — NO recursion), then merge components whose area < `minArea`·totalArea into the nearest larger component (centroid distance), renumber by descending area. `radial` = 3 parts: core (r < coreFrac·halfExtent from the art centroid), remainder split by the line through the centroid at `splitAngle` into two halves. Each `PartInfo` incl. average colour (alpha-weighted) and a 64px thumbnail data-URL (the part pixels on transparent).
5. `autoRoles(seg, mode)`: radial → [core, capA, capB]. shapes: n=1 → [flat]; n=2 → [capA, capB]; n≥3 → core = part whose centroid is nearest the union centroid *and* whose bbox is roughly centred (prefer compact/round); caps = the two remaining parts with the largest area (capA = the one with smaller centroid y, tie → smaller x); everything else 'flat'. For Maximo this must give: ring=core, the two arrows=caps.
**build (Web Worker, `worker.ts`, Vite `new Worker(new URL('./worker.ts', import.meta.url), {type:'module'})`):**
* Receives pool + labels (+ roles, options). Posts back the 4 Float32Arrays as transferables. Typical 300k build < 150 ms.
* `derived`: `half = discs+1`; core = union of 'core' parts (axis `coreCentre` = area-weighted centroid of core pixels; if no core, centroid of everything); `neck` = max radial distance of core pixels from coreCentre (Maximo ≈ 0.312; if no core: 0.3·mouth); `coreMidRadius` = mean radial distance of core pixels (Maximo ≈ 0.25); `mouth` = 0.92 × 95th-percentile radial distance of cap pixels (Maximo ≈ 0.86 — tune the factor so Maximo lands within ±0.04); `hasCore`, `hasCaps`; `colors.a/b/core` = average colours of capA / capB / core parts (fallbacks: capA↔capB, then white/`#a56eff`/`#0043ce`).
* Sampling (seeded `mulberry32(options.seed)`, deterministic): per-part pools of "band" pixels (edge within R=3px, via 4-neighbour test at distance 3) and "inner" pixels; `rimRatio` chooses band vs inner. Particle shares at defaults must reproduce the CPU file: each cap 0.20, core/flat 0.06 (split between multiple parts by area), each disc layer 0.025 (rim:face = 55:45), funnel = `funnelShare` (rest of the budget is scaled proportionally if the sum exceeds 1). Missing caps ⇒ no funnel/discs, remaining shares scale up (flat icon only). Missing core ⇒ no discs.
* Gains (a1.w): cap rim 1.35 / interior 0.72; core 1.6 / 1.15; disc rim 1.5; disc face 0.34. Colours ×alpha (0..1, not ×1.3). Pixel colour comes from the pool (non-premultiplied → multiply by alpha).
* Disc rim: pick a core pixel; ang = atan2(v-ccv, u-ccu); rho = distance; p = (ang, (rho - coreMidRadius)*0.28). Disc face: p = (random angle, sqrt(rand)*0.97). Both: `q` = a random core pixel from the angular bin (360 bins, nearest non-empty) matching `ang`, with a3.rgb = that pixel's colour, a2.w (gq) computed by density normalisation like the CPU file (256² grid, `clamp(flatExposure*cellPx/count, 0.05, 1.6)`; `cellPx=(2/256·238)²`). a2.rgb unused for discs (shader recolours) but fill with core colour.
* Funnel: p = (rand, rand·2π), a1.y = (rand<0.6 ? 2 : 3), a3.w = (rand-0.5)·0.07, q = landing pixel drawn from ALL parts weighted by area (a3.rgb its colour).
* delay (a1.z): types<5 → `clamp((1 - |k|/half)·0.9 + rand·0.1)`; funnel → rand. (k=0 ⇒ ~0.9, outer ⇒ ~0.1: the CPU's coherent per-layer ordering.)
* **Shuffle** the final particle order (Fisher–Yates with the same PRNG) so a prefix is an unbiased subsample.
* Never produce NaN; guard empty pools (return a valid GeometryResult with `count` ≥ 1 and an explanatory failure only when the whole SVG is empty — then `analyse` should already have thrown).
Test with the bundled presets + a handful of synthetic SVGs (single path, 2 shapes, text-only, huge viewBox, non-square, gradient+mask, hairline strokes). Provide `scripts`-free verification: a Playwright/Node check or a small dev page; delete throwaway files afterwards.

## 6. Studio (integrator) — `src/studio.ts` / `src/studio-types.ts`

UI talks only to `studio` (see `studio-types.ts`). Hook: `src/ui/useStudio.ts` is the UI workstream's (`useSyncExternalStore`).

## 7. UI workstream (`src/main.tsx`, `src/App.tsx`, `src/styles.scss`, `src/ui/*`)

Carbon **g100** theme, minimal. IBM Plex via `@carbon/react` Sass defaults. SCSS: `@use '@carbon/react';` (no `.cds--` class overrides; use tokens: `@use '@carbon/react/scss/spacing' as *; @use '@carbon/react/scss/theme' as *;`). Wrap the app in `<Theme theme="g100">`; set `data-carbon-theme="g100"` on `<html>`.
Layout: full-viewport black stage with the square `<canvas>` centred (CSS `aspect-ratio:1`, `max-*` to fit, `image-rendering:auto`); right-hand panel (width 22rem, `Layer`/`$layer-01`) with `Tabs`: **Artwork · Motion · Look · Export**; bottom-centre transport bar overlaying the stage (translucent, hides after 2.5 s idle while playing, shows on pointer move/focus).
Use ONLY components that exist in `@carbon/react` (verify exports with `node -e "console.log(Object.keys(require('@carbon/react')))"` in `prototype/` and read `node_modules/@carbon/react/lib/components/<X>/<X>.d.ts` for props — the MCP docs tools are unavailable here). Icons from `@carbon/icons-react` — verify each export name exists before importing.
Components: `Tabs/TabList/Tab/TabPanels/TabPanel`, `Slider` (with `hideTextInput={false}` so numbers are typeable), `NumberInput`, `Toggle`, `Select/SelectItem`, `TextInput`, `TextArea`, `Button`, `IconButton` (needs `label`), `FileUploaderDropContainer` + `FileUploaderItem`, `InlineNotification`, `Accordion/AccordionItem`, `Tag`, `InlineLoading`, `ProgressBar`, `ContentSwitcher/Switch`.
Controls (each wired to `studio.setParams({...})` with a dotted-path helper; label + helper text where useful):
* **Artwork**: preset Select (`PRESETS`), file drop (`.svg`, 2 MB) → `studio.loadFile`, "Download SVG" button, SVG source `TextArea` (monospace, rows≥10; edits → `studio.setArtwork({svgText})`, applied by studio on a debounce), `InlineNotification` for `snap.error` / `snap.notice` / `snap.gpuError`, split section: `ContentSwitcher` shapes/radial, fit Toggle, minArea Slider (shapes) / coreFrac + splitAngle Sliders (radial), **parts list**: per part thumbnail (img), colour swatch, area %, role `Select` (Cap A / Cap B / Core / Flat) → `studio.setRole`, "Reset roles" button.
* **Motion**: sideHold, panIn, topHold, panOut (s, 0–8), stagger (0–0.6), easing Select, loop length read-out. Speed Select lives in the transport.
* **Look** (`Accordion`, first two open): Particles — count (50k–500k step 10k, slow-rebuild hint), seed (NumberInput), rimRatio, discs 0–8, funnelShare, brightness, grain, bloom, quality + autoQuality Toggle; Stack — gap, breathe, capScale, exponent, neck×, mouth×; Funnel — enabled, gain, flow (1/2/3 Select), twist; Colour — mode Select (Artwork/Custom) + three colour fields (native `<input type="color">` next to a `TextInput` hex field; validate `#rrggbb`); Output — resolution Select. Section "Reset" buttons call `studio.resetParams(group)`.
* **Export**: Video first (MP4/WebM `ContentSwitcher`, disabled when `MediaRecorder` can't record that container; fps 30/60; `ProgressBar` + Cancel; the recorder falls back to the other container and the file extension follows what was produced). PNG is a tertiary "Save frame as PNG". "Save your look" explains the settings JSON in plain language, with Copy/Download, Import (file/paste) and Reset everything.
* **Camera** (`ui/CameraControl.tsx` + `ui/CameraFrame.tsx`): a button under the panel toggle opens a popover holding ALL camera controls (the Look tab has no Camera section): the draggable frame, then Sway, Spin, Distance, Zoom and a reset-all. It works from every tab. Frame axes: vertical drag → `camera.sideElev` tilt (0..1.57), horizontal drag → `camera.azimuth` turn (−π..π, about the stack axis), and a handle on a ring → `camera.roll` (−π..π, around the line of sight; shader `u_roll`). Azimuth and roll fade out as the stack flattens. Arrow keys nudge (the roll handle has its own slider semantics), Home resets. `camera.topElev` stays in params but has no UI.
* **Welcome interstitial** (`ui/Welcome.tsx`): g100 full-screen dialog on first open; dismissal stored in `localStorage` key `particle-logo-studio.welcome.v1`; reopened from the "About this tool" button.
* **Wording**: user-facing names for roles live in `ui/labels.ts` (Outer layer 1 / Outer layer 2 / Centre layer / Flat, no stack). Engine ids (`capA`, `capB`, `core`, `flat`) are unchanged.
* **Transport**: play/pause IconButton, restart, scrub `Slider` (0..duration, step 0.01; dragging seeks; follows playback), time read-out `1.25 / 8.00 s`, speed Select (0.25/0.5/1/2), fps/drawn/quality readout (small, muted), fullscreen IconButton. Keyboard: Space play/pause, F fullscreen, ←/→ ±0.1 s (ignore when focus is in an input/textarea/select).
* Performance: the canvas/player never re-renders through React. Throttle player-state UI updates to ≈10 Hz. Memoise panels; dragging a Slider must not re-render other panels (select the narrowest slice from the snapshot). Inputs commit on every change but studio coalesces.
* a11y: every control labelled; icon buttons have `label`; visible focus (Carbon default); `prefers-reduced-motion` → studio pauses at the final frame (already in studio); no `outline:none`.
Do not implement engine code. Until the engines exist `studio.attachCanvas` will report `gpuError`/stub behaviour — build/verify the UI shell against that (run `npx vite --port 5173` in the background and screenshot with Playwright).

## Filament styles and connector suggestions

Full design and maths: `FILAMENT_PLAN.md`. Summary of the contract:

- `Params.build.filament` (`FilamentRecipe`: `pairing`, `anchors`, `waypoint`, `count`) controls how filament strands are paired and anchored. It is part of `build`, so changing it rebuilds the particles. `DEFAULT_FILAMENT` reproduces the original behaviour bit for bit (checked by `scripts/baseline.mjs`).
- `Params.funnel.bend` (0..1) is a plain uniform. Strands with a waypoint are bent through a point on the core outline: a2.z = `packAnchor(C) + 1`, 0 = no waypoint.
- `geometry/pairing.ts` holds the pairing strategies (`angle`, `rank`, `congruent`), the cap-to-cap map estimate and the role-pool helper.
- `geometry/connector.ts` (`analyseConnector`) measures how the two outer layers relate (copies, mirrored, similar, unrelated) and the artwork's symmetry, then returns ranked `ConnectorSuggestion`s with pictogram strand data. The studio recomputes it after analysis and after role edits (`snapshot.connector`). `studio.applySuggestion` applies one in a single `setParams` call.
- The Look tab's Connector section shows the suggestions as cards with pictograms (`ui/ConnectorPicker.tsx`, `ui/ConnectorPictogram.tsx`). `gl/connectorMath.ts` mirrors the shader's strand maths so the pictograms match the render.

## Panel structure and navigation

- Tabs are controlled by `src/ui/nav.ts`. `nav.goTo(tab, sectionId?)` switches tab and opens, scrolls to and focuses a section. Use it for any cross-link.
- `SectionAccordion` holds open state per section and finds sections by the class `section-<id>`.
- Tab order follows the workflow: Artwork, Look, Motion, Export. Each tab ends with a `NextStep` button to the next one.
- Look is organised by task: Connector (open by default), Colour, Stack layout, Connector width, Brightness and glow, Particles, Performance and output. Each section has its own reset, scoped by `resetKeys`.
- Motion shows a to-scale loop timeline. Stage names: Show 3D stack, Collapse to flat logo, Show flat logo, Expand to 3D stack.
- "Reset everything" in Export needs a second click to confirm.
