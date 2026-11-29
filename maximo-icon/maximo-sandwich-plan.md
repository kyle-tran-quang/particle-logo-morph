# Maximo Application Suite — "Sandwich Expansion" particle morph

Source: `maximo-icon/IBM Maximo Application Suite.svg`
Output: `maximo-sandwich.html` (seekable, `window.__seek(t)`), `maximo-sandwich-1080p.mp4` via `render-sandwich.mjs`
Length: **8.0 s** (+0.5 s rest before loop), 1920×1080, 60 fps, black `#000` background.

## Colours (taken only from the SVG)

| Element | Colour |
|---|---|
| Hexagon arrows | diagonal gradient `#A56EFF` (bottom-left) → `#0043CE` (top-right), including the soft fade-out ends of each arrow |
| Centre ring | `#F4F4F4` |
| Discs | `#F4F4F4` blended toward `#A56EFF` (front stack) or `#0043CE` (back stack), further from the ring = more tinted |
| Funnel particles | `#A56EFF` at front mouth → `#F4F4F4` at the neck → `#0043CE` at rear mouth |

No new hues are introduced. Brightness is raised with additive accumulation and bloom.

## Layer stack (act 2)

The logo is split into its real components by rasterising the SVG separately per piece:

| z-order (front → back) | Layer | Source |
|---|---|---|
| 1 | **Arrow A** — the left/lower-arrow half of the hexagon | path with bottom-left arrowhead + fade rect |
| 2–4 | **Three discs** (front) | annulus copies of the ring, radius grows toward the front |
| 5 | **Centre ring** | the ring, stays at z = 0 |
| 6–8 | **Three discs** (back) | mirror of the front discs |
| 9 | **Arrow B** — the right/upper-arrow half of the hexagon | path with top-right arrowhead + fade rect |

Layer spacing at full expansion is 0.4 logo-units, so Arrow A / Arrow B sit at z = ∓1.6 and
look like the two slices of bread in a sandwich.

## Funnel

A double cone (hourglass) joins the two ends:

- radius profile `r(s) = 0.312 + (0.86 − 0.312)·|s|^1.3`, `s ∈ [−1, 1]` from Arrow A to Arrow B
- the neck radius equals the ring's outer radius, the mouth radius equals the hexagon radius, so the discs sit exactly on the funnel wall (each disc radius is read from the same profile)
- ~36 % of all particles live on the funnel shell and **flow A → B** with a slight spiral twist, fading in/out at the two mouths so the wrap is invisible; they are brightest and densest at the neck, which gives a natural hot core
- the flow is a pure function of `t`, so any frame can be seeked

## Timeline (8.0 s)

| t (s) | Beat | Notes |
|---|---|---|
| 0.00 – 1.00 | **Act 1 · Hero hold** | crisp vector, unchanged |
| 1.00 – 1.90 | **Act 1 · Dissolve** | identical to the previous piece: vector cross-fades 1.0–1.5, particles stagger out into grain |
| 1.50 – 3.70 | **Act 2 · Sandwich expansion** | ease-out quart. Camera yaws from face-on to ~40°. Discs peel off the ring and scale outward, ends separate along z, inner layers move first, outer last. Funnel streams fade in |
| 3.70 – 4.80 | **Act 2 · Drift** | calm: slow camera orbit, funnel keeps pouring A → B, 30 Hz grain |
| 4.80 – 5.80 | **Act 2 · Collapse** | faster than expand, ease-in-out; outer layers start first, everything meets at z = 0 |
| 5.80 – 6.10 | Dust hold | perceptual reset |
| 6.10 – 7.00 | **Act 3 · Reassemble** | edge-first, centre-last (same rule as before) |
| 6.90 – 7.50 | Solidify | grain tightens, vector cross-fades in (`vecAlpha + partAlpha = 1`) |
| 7.50 – 8.00 | Final hold | crisp logo, matches frame 0 for a seamless loop |

## Rendering

- 320 k nearest-pixel particles, triple-channel float accumulation, `1 − exp(−k)` tone-map (as before)
- Bright rim, sparse interior on the arrows and discs; discs also get a faint dust "face"
- Depth shading `clamp(1 − z·0.18, 0.55, 1.35)` and 30 Hz hash-based shimmer (deterministic)
- **Bloom**: after compositing, the frame is high-passed and blurred through a 4-level half-resolution chain (1/2, 1/4, 1/8, 1/16) and added back with `lighter`. The same bloom is applied on the holds so first and last frame stay identical
- Reduced motion: renders the final frame

## Verification

1. Stills at t = 0.5, 1.4, 2.0, 2.8, 4.2, 5.4, 6.5, 7.2, 7.9 via `render-sandwich.mjs --times …`
2. Check: layer order reads A → 3 discs → ring → 3 discs → B; funnel visible between ends; colours match; no double-brightness at the hold cross-fades
3. Full 60 fps render to MP4
