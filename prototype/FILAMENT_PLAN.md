# Filament styles — smart suggestions + pictogram picker — plan and work split

Goal: when a user uploads an SVG, the studio recommends how the connector's filaments should look **for that artwork**, shows each
option as a small pictogram, and applies the choice in one click. Builds on CONNECTOR_PLAN.md (modes funnel / tunnel / filaments).

**Hard regression rule:** with `DEFAULT_FILAMENT` (`pairing:'angle', anchors:'mixed', waypoint:false, count:900`) and `funnel.bend = 0`
every buffer of `buildGeometry` is **bit-identical** to before (`node scripts/baseline.mjs check` must print `IDENTICAL`), and the shader
output is unchanged. The main RNG `rand` stream must not be disturbed; every new random number comes from `rand2` / a new separate stream
that is only consumed when the recipe differs from the default.

Shared contract (already written — do not change; ask the integrator): `src/engine/types.ts` (`FilamentRecipe`, `FilamentPairing`,
`FilamentAnchors`, `BuildOptions.filament`, `Params.funnel.bend`, `CapRelation`, `SymmetryInfo`, `ConnectorSuggestion`, `ConnectorAnalysis`,
`PREVIEW_STRANDS`, a2.z waypoint doc), `src/engine/defaults.ts` (`DEFAULT_FILAMENT`), `src/studio-types.ts` + `src/studio.ts`
(`snapshot.connector`, `snapshot.appliedSuggestion`, `applySuggestion`), `src/engine/geometry/connector.ts` (stub of `analyseConnector`).

Test tooling (no new repo deps): `scripts/harness.mjs` (`bundle()`, `loadArtwork(file)`; resvg lives in /tmp/rtest) and `scripts/baseline.mjs check`.
Run everything from `prototype/`. `npx tsc --noEmit` must stay clean. Throwaway scripts go in `/tmp`, not the repo.

## 1. Maths

Unit coords: u,v ∈ [-1,1], +v down; the connector axis passes through `cc = derived.coreCentre`.

**Strand** = (A on capA, B on capB, optional C on the core outline). Particle on a strand at signed axis position `sg ∈ [-1,1]`
(sg = -1 at capA), `t = sm(0.5(sg+1))` (smoothstep, as today):

```
no waypoint or u_bend ≈ 0 :  m = mix(A, B, t)                                   (today)
waypoint C and u_bend > 0 :  mid = 0.5(A+B);  Cb = mix(mid, C, u_bend)          (point the strand passes through at t = ½)
                             P1  = 2·Cb - mid                                    (control point)
                             m   = (1-t)²·A + 2(1-t)t·P1 + t²·B                  (quadratic Bézier; m(½) = Cb)
```
(A, B, C relative to `u_cc`; then × scale(aw) × capScale mix, swirl — exactly as the existing filament branch.) At u_bend = 0: Cb = mid, P1 = mid and
m = (1-t)²A + (1-t)t(A+B) + t²B = (1-t)A + tB — the straight line, algebraically exact. The shader still takes the OLD code path when
`a2.z < 0.5 || u_bend < 0.001`, so default output is unchanged.

### Pairing strategies (build.ts, used only when `recipe.pairing !== 'angle'`)
* `angle` — existing code, untouched.
* `rank` (sliced OT): take capA pixel set PA and capB pixel set PB (sample ≤ 4000 each, evenly). Project onto the direction `d` = principal axis of
  PA ∪ PB (or `atan2` of the centroid difference when the sets are well separated); rank-sort both; strand *i* pairs the *i*-th A (by rank
  fraction) with the capB pixel at the same rank fraction. Do it in 2 passes (project on d, then on d⊥ within rank buckets) so pairing is
  2-D coherent: bucket both sets into ⌈√count⌉ slabs along d, then match by rank along d⊥ inside each slab.
* `congruent`: build.ts computes the map itself with the shared helper `estimateCapMap` (below) — it does NOT receive `ConnectorAnalysis`.
  B = nearest capB pixel (grid lookup) to `map(A)`; if the nearest is farther than 0.05 unit, fall back to the `angle` partner.
* All three must be deterministic for a seed and must never produce NaN; empty pools fall back to `allPool` like today.

### Anchor bias (`recipe.anchors`): `edge` picks only band pixels, `fill` only inner pixels (fall back to the other when empty), `mixed` = today's `rimRatio` logic.

### Waypoint C (`recipe.waypoint` and `hasCore`): for the strand's angle θ = atan2(mid - cc) pick a core **outline** pixel (band pool of the core) in the
angular bin of θ (nearest non-empty bin, 64 bins). Store `packAnchor(C) + 1` in `a2.z` (0 = none). No core ⇒ never emit a waypoint (a2.z = 0).

## 2. Shared helper API — `geometry/pairing.ts` (OWNED BY A; D imports it; both code against exactly these signatures)

```ts
import type { CapRelation, FilamentRecipe } from '../types';

/** point sets are flat [x0,y0,x1,y1,…] in unit coords */
export function estimateCapMap(ptsA: Float32Array, ptsB: Float32Array): CapRelation;   // fills kind/map/residual per §3.2 of this file

/** One strand per entry. All arrays length = n. cx/cy are 0 and hasC = 0 where there is no waypoint. */
export interface StrandSet { n: number; ax: Float32Array; ay: Float32Array; bx: Float32Array; by: Float32Array; cx: Float32Array; cy: Float32Array; hasC: Uint8Array }

export interface PairInput {
  size: number;                // 512
  /** pixel indices (y*size+x) of each pool, band = outline pixels, inner = interior pixels */
  capA: { band: Int32Array; inner: Int32Array };
  capB: { band: Int32Array; inner: Int32Array };
  coreBand: Int32Array;        // core outline pixels (may be empty)
  all: { band: Int32Array; inner: Int32Array }; // fallback pool when a cap pool is empty
  cc: [number, number];        // core centre, unit coords
  rimRatio: number;            // used by anchors:'mixed'
}
/** Non-default recipes only (pairing !== 'angle' || anchors !== 'mixed' || waypoint). Deterministic from `seed`; never NaN. */
export function pairStrands(inp: PairInput, recipe: FilamentRecipe, seed: number): StrandSet;
```
`connector.ts` builds its `PairInput` from the same role pools it already computes (it needs band/inner classification: a pixel is band when a 4-neighbour at
distance 3 has another label or is outside the frame — same rule as build.ts `EDGE_R`; export a small `classifyPools(size, labels, pool, roles)` helper from `pairing.ts` that
returns `{ capA, capB, coreBand, core, all }` and have build.ts keep its own existing code, untouched).

## 3. Suggestions (workstream D, `geometry/connector.ts`)

`analyseConnector(inp): ConnectorAnalysis` — pure and DOM-free, runs on the main thread after analyse and after role edits, must take **< 40 ms**
on a 512² pool (subsample aggressively; it runs on every role change).

1. Role pools: capA, capB, core from `labels` + `roles` (alpha > ALPHA_SOLID). `hasCaps` = both non-empty; `hasCore` = non-empty.
2. `relation` (null without caps): subsample ≤ 1500 points per cap; fit the best similarity/rigid map of capA onto capB among
   {rotation by k·15° (k=0..23), optional reflection about x} using centroid alignment, then 6 ICP refinement iterations (nearest neighbour via a coarse
   grid); `residual` = mean nearest distance after the map ÷ cap diameter, clamped 0..1. Classify: residual < 0.04 ⇒ `congruent` (no reflection) or
   `mirrored` (reflection); area ratio within 0.6..1.67 and residual < 0.15 ⇒ `similar`; else `unrelated`. Maximo's arrows must give `congruent`.
3. `symmetry`: angular autocorrelation of the silhouette radius profile (as RHO) about the whole-art centroid → `order` (1..12, 1 = none), plus `mirror`.
4. Candidate suggestions — build every one that applies, score, sort desc, **always include `funnel`** as a fallback (score ≥ 0.2) and ≤ 5 total:

| id | mode | recipe | bend | twist | when / score idea |
|----|------|--------|------|-------|-------------------|
| `funnel` | funnel | default | 0 | 2.2 | always; higher for solid/compact artwork with no useful caps relation |
| `tunnel` | tunnel | default | 0 | 2.2 | caps exist; higher when the logo is solid (copies of it read well) |
| `parallel` | filaments | `congruent`, `edge`, no waypoint, 1200 | 0 | 0.6 | relation congruent/mirrored; score 0.95 − residual |
| `through-core` | filaments | `congruent`/`rank`, `mixed`, **waypoint**, 1000 | 0.85 | 1.4 | hasCore and hasCaps; higher when the core is ring-like/large |
| `ribbon` | filaments | `rank`, `fill`, no waypoint, 1600 | 0 | 1.0 | caps `similar`/`unrelated` or elongated art (relation not congruent) |
| `helix` | filaments | `angle`, `edge`, no waypoint, 900 | 0 | `2π·1/order` clamped 1..5 | symmetry.order ≥ 2 and no congruent relation |
| `sparse` | filaments | `angle`, `edge`, 450 | 0 | 2.2 | fragmented/low-solidity art (parts > 6 or relation unrelated) |

   `reason` is one plain sentence specific to the measured fact ("The two outer layers are copies of each other, so strands can run side by side.").
   Sentence case, no jargon, no exclamation marks (Carbon content rules).
5. `strands` (pictogram data): `PREVIEW_STRANDS` (14) strands `[ax,ay,bx,by,cx,cy]` generated with the **same pairing function** as build.ts
   (call the shared pure helpers exported by `pairing.ts`), on a deterministic 14-point subsample of the cap outline pixels. For waypoint recipes C is a real
   core-outline pixel. Empty array for `funnel` / `tunnel`.

## 4. Workstreams (disjoint files)

### A — Pairing + build (owner: `geometry/pairing.ts` NEW, `geometry/build.ts`)
- Create `geometry/pairing.ts` **first and fast** (D depends on its signatures, §2): `estimateCapMap`, `pairStrands`, `classifyPools`, `StrandSet`, `PairInput`. A owns the
  ICP / pairing algorithms; nobody else re-implements them. Pure, DOM-free, deterministic, never NaN.
- `build.ts`: read `o.filament ?? DEFAULT_FILAMENT` (old saves lack it), clamp `count` 100..3000. When the recipe equals the default
  (`pairing==='angle' && anchors==='mixed' && !waypoint && count===900`) → run today's code path byte for byte (it is what the baseline hashes).
  Otherwise call `pairStrands` (NEW RNG `mulberry32(seed ^ 0x517cc1b7)` inside; build.ts passes its own band/inner pools and `rimRatio`), fill `filA/filB/filC` (size = recipe.count);
  per funnel particle keep today's draw order from `rand2` (`f = (rand2()*count)|0`, then the four jitter draws) so the `rand2` stream stays aligned, and write
  `a2.z = hasC ? packAnchor(C)+1 : 0`. Never touch the main `rand` stream. Update the header comment.
- Verify: `node scripts/baseline.mjs check` IDENTICAL; for each preset and each pairing, strands have finite coords, A lies on capA pixels, B on capB pixels, C on the core band;
  `congruent` on Maximo yields near-parallel strands (std-dev of angle(B-A) < 8°); `rank` pairs cross in < 5 % of random strand pairs; `estimateCapMap` on Maximo → kind `congruent`.

### B — GL (owner: `gl/shaders.ts`, `gl/programs.ts`, `gl/renderer.ts`, `gl/connectorMath.ts` NEW)
- New uniform `u_bend` (float) from `p.funnel.bend ?? 0`, registered in programs.ts.
- In the filaments branch (u_conn ≥ 1.5): if `a2.z > 0.5 && u_bend > 0.001` use the quadratic Bézier of §1 with `C = unpackAnchor(a2.z - 1.0) - u_cc`; else the existing straight `mix`.
  `unpackAnchor` already exists. Everything else (scale, swirl, colour, gain, collapse) unchanged. The funnel and tunnel branches must be untouched.
- Validate GLSL by careful reading (no GPU here): ES 3.00, no precision issue; a2.z ≤ 2²⁴ is exact in float32.
- `gl/connectorMath.ts`: exported pure `bezierPoint(ax, ay, bx, by, cx, cy, t, bend): [number, number]` mirroring the GLSL (used by the UI pictogram so the preview and shader agree) and
  `smooth01(x)`. Add a Node check (throwaway in /tmp) that `bend = 0` equals the straight lerp and `bend = 1` passes through C at t = ½.

### C — UI (owner: `ui/*` incl. NEW files, `ui/labels.ts`; NEW `ui/connector-picker.scss` imported from `styles.scss` — the only edit allowed in styles.scss is that one `@use` line)
- `ui/ConnectorPictogram.tsx`: pure SVG component `{ suggestion, colorA, colorB, size? }` drawing a **side-on schematic** (viewBox 0 0 96 72): two tilted outer
  planes (left = outer layer 1, right = outer layer 2) with a centre ring between them, then the connector per style. For filament styles use `suggestion.strands`
  (14 × [ax,ay,bx,by,cx,cy] in unit coords) as the real strand topology of THIS artwork: x = position along the stack axis, y = the strand's lateral offset (use a
  and b's component perpendicular to the A→B-centre axis; a waypoint strand passes the ring at its C offset when `bend > 0`, via `bezierPoint` from `gl/connectorMath`).
  Style fallbacks when `strands` is empty: funnel = hourglass outline; tunnel = nested shrinking outlines. Distinct looks: parallel = parallel lines; through-core = lines pinched
  through the ring; ribbon = fanned sheet; helix = two intertwined sine strands; sparse = 5 loose curves. Colours: a→b gradient from `derived.colors`.
  Static (no animation, reduced-motion safe); `aria-hidden` (the card carries the text).
- `ui/ConnectorPicker.tsx`: Carbon `TileGroup` + `RadioTile` (2-column grid) cards: pictogram, label, a "Recommended" `Tag` on suggestion [0], the one-line `reason`;
  a collapsed `<details>` "Why these suggestions" listing the measured facts from `snapshot.connector` (layers: copies / mirrored copies / similar / unrelated; symmetry order; has centre layer).
  Selected tile = `snapshot.appliedSuggestion`; selecting → `studio.applySuggestion(s)`. Null or empty → helper text "Connector suggestions appear once your artwork has been analysed."
  Sentence case, plain language, no jargon in user-facing text (follow `carbon-content-writer`). Fully keyboard accessible (RadioTile handles arrows).
- Placement: "Connector style" block at the top of the Look tab's **Connector** accordion item (above Type); in the Artwork tab under `FitSummary` a compact line
  "Suggested connector: <label>" with an "Apply" ghost button and helper "See all styles in Look → Connector." (no tab-switching API exists; text only).
- Look → Connector also gets `ParamSlider funnel.bend` (0..1, "Bend through centre", helper "How strongly strands are pulled through the centre layer. Only styles that pass through the centre use it.")
  and an "Advanced" `<details>`: `build.filament.pairing` / `anchors` `ParamSelect`s, `build.filament.waypoint` `ParamToggle`, `build.filament.count` `ParamSlider` (200..3000, step 100, "Rebuilds the particles.").
  User-facing option names via `labels.ts` (e.g. pairing: "By angle" / "Side by side" (rank) / "Copy of layer 1" (congruent)).
- SCSS in `ui/connector-picker.scss`: Carbon tokens only; cards fit the 22 rem panel; selected state uses the Carbon tile selected style.

### D — Suggestions (owner: `geometry/connector.ts` only — replace the stub body, keep the exported signature of `analyseConnector`)
- Implement §3 on top of `./pairing` (§2 signatures). `pairing.ts` already exists as a typed STUB owned by A (A is replacing the bodies in parallel): import from it, do NOT edit it.
  Until A lands, `estimateCapMap` returns kind 'unrelated' and `pairStrands` / `classifyPools` return empty data — write your code to tolerate that, and re-run your verification
  at the end (A may have landed by then; if the stub is still in place, say so in your report and list what you could not verify).
  `classifyPools(size, pool, labels, roles)` is the only way connector.ts gets role pools.
- Verify with `node scripts/harness.mjs`: Maximo → `congruent`, suggestions include `parallel` and `through-core`; every preset yields ≥ 1 suggestion, sorted by score desc,
  scores in 0..1, `strands` length 84 or 0, all finite; runtime < 40 ms per call (measure; report the number).

## 5. Integration (parent agent)
`npx tsc --noEmit`, `npm run build`, `node scripts/baseline.mjs check`, visual check of the picker in the browser (Brave headless if available),
review each diff for contract drift, update SPEC.md §3.
