---
name: svg-particle-logo-morph
description: Use when the user wants to animate a flat single-colour or multi-colour SVG logomark so it dissolves into particle dust on black, morphs through a 3D spatial form (semantic sub-components or floating spatial panels), collapses, and reassembles into the crisp logo. Matches the "geometric logo anim.mp4" reference (5.65s–10s, 1600x1200 or 1080p, 60fps). Trigger phrases - particle logo, logo dissolve, logo dust, logo reveal from particles, geometric logo animation, logo morph to 3D and back, "same feel as the reference video".
---

# SVG → particle-dust logo morph

A recipe for animated logo reveals and backdrops: **a flat logomark dissolves into film-grain dust, blooms into a 3D form, folds back flat, and re-solidifies.** The look is *grainy light on black*, not glossy 3D. Everything below was measured from the reference video and extended for brand marks; the working implementations are [`examples/particle-logo.html`](examples/particle-logo.html) and [`maximomobile-backdrop.html`](maximomobile-backdrop.html).

---

## 1. What the reference does (measured choreography)

Black `#000` background, pure artwork on black, no text, no shadows. Centred logo (~35% of canvas).

| t (% of cycle) | Beat | What you see | Motion character |
|---|---|---|---|
| 0%–10% | **Hero Hold** | Crisp vector logo, perfectly still | Nothing moves. Pristine vector rendering, no pre-roll wobble. |
| 10%–18% | **Dissolve** | Edges turn to grain; sub-components or inner artwork detach | ease-in-out, particles leave in a stagger (≈0.15s spread) |
| 15%–42% | **3D Expand** | Forms burst into 3D perspective space (Panel A left, Panel B right) | **ease-out quart**: fast start, long settle. Per-particle delay ≈0.25s |
| 42%–58% | **Spatial Drift** | 3D form nearly still, slow yaw & 30 Hz particle shimmer | The calm beat. Keep it serene. |
| 58%–73% | **Collapse** | 3D forms fold flat and sandwich back together | **Faster than expand**, ease-in-out |
| 73%–77% | **Dust Hold** | Brief perceptual reset hold in soft dust state | Eye resets before reassembly |
| 77%–89% | **Reassemble** | Artwork regrows from the perimeter inward to central details | Edge-first, centre-last |
| 88%–96% | **Solidify** | Grain tightens, vector logo cross-fades in on top | Last beat is a smooth cross-fade, never a pop |
| 96%–100% | **Final Hold** | Crisp logo, still | Rest hold before seamless loop restart |

**Timing Rule:** The asymmetry is the feel — **leaving is quick, returning is slow**.

---

## 2. Rendering look (the part that makes it read as "dust")

- **Many tiny 1px specks, not soft blobs.** Use ~**250k–350k** particles. Under ~150k it collapses into flat grey.
- **Nearest-pixel splat, additive**, tone-mapped with `1 - exp(-k)` so overlaps saturate toward white/bright hot light rather than clipping.
- **Bright rim, sparse interior.** In 3D space, sample particles with boosted density near the perimeter/silhouette contours (`gain = 1.6`). This gives glowing wireframe edge lines with a transparent crystalline dusty face.
- **Film-grain shimmer.** Every particle jitters a few px at 30 Hz (hash of particle index + frame number, so renders are deterministic). Amplitude ramps from 0 → ~3px at the dissolve, holds through the 3D drift and reassemble, and returns to 0 at the solidify beat.
- **Seamless Blending Mode:** Vector alpha and particle alpha must cross-fade cleanly ($\alpha_{\text{vector}} + \alpha_{\text{particle}} = 1.0$) during dissolve and solidify. Never draw 100% additive particles directly over a 100% opaque vector logo during the hold states (avoids double-brightness or exposure blowout).
- **Depth shading.** Particles nearer the camera are slightly brighter (`gain = clamp(1 - z*0.18, 0.55, 1.35)`).
- **Crisp endpoints are a real vector.** Draw the SVG path/vector image directly at the initial hold and final hold, and cross-fade to/from particles.

---

## 3. Act 2: Sub-Component Shapes vs Generic Squares

When morphing in Act 2, **do NOT force arbitrary square panels** unless the source mark is literally a square. 

### **A. Semantic Sub-Component 3D Shapes**
If the logo has distinct components (e.g. Helmet + Goggles, Top Shield + Base, Dual Wings, or Petals + Frame):
1. **Direct Sub-Shape Morphing**:
   - **Panel A (Left / Upper Tilted Plane)**: Maps to Sub-component 1 (e.g., Helmet / Top Crest), centered around its own centroid $(Pu, Pv)$.
   - **Panel B (Right / Lower Tilted Plane)**: Maps to Sub-component 2 (e.g., Goggles / Base Cradle), centered around its own centroid $(Pu, Pv)$.
2. **Authentic Silhouette in 3D**:
   - The particles retain the recognizable iconic shape of the sub-components in 3D perspective space rather than collapsing into generic geometry.
3. **No Intermediate Artificial Shapes**:
   - Expand directly from the 2D logo into the 3D sub-components without passing through unmotivated intermediate square rings.

### **B. Volumetric Inter-Panel Bridge ("Sandwich & Expand")**
- **Volumetric Containment**: Connect the two separating 3D planes with an expansive volumetric cloud/ribbon of glowing particles spanning the full vertical profile:
  - **Top of Panel A $\longleftrightarrow$ Top of Panel B**
  - **Mid of Panel A $\longleftrightarrow$ Mid of Panel B**
  - **Bottom of Panel A $\longleftrightarrow$ Bottom of Panel B**
- **Sandwich Collapse**: As Act 2 concludes, the volumetric bridge compresses smoothly back into the interface seam between the two components as the logo is sandwiched shut.

---

## 4. Implementation architecture

`render(t)` is a **pure function of time**: no accumulated state, so any frame can be seeked and the same input always gives the same pixels.

1. **Setup (once, seeded RNG):**
   - Rasterise the SVG to a 512² offscreen canvas.
   - Categorize pixels into semantic sub-components and perimeter edge maps.
   - Extract exact RGB color channels for each particle $(Cr_i, Cg_i, Cb_i)$.
   - Precompute 3D targets centered on local origins $(Pu_i, Pv_i)$, bridge interpolation coordinates, and delay factors.
2. **Per frame, per particle blends:**
   - `Flat Logo ⇄ 3D Space` by `expand` (ease-out quart) and `collapse` (ease-in-out).
   - Rotate each sub-shape about **its own center**, then offset it (`ox, oy`), then global yaw/tilt, then perspective (`f = D / (D + z)`).
   - Add volumetric bridge arcs and film-grain shimmer.
3. **Splat & Tone-Map:**
   - Splat into triple-channel float accumulator (`accR`, `accG`, `accB`).
   - Tone-map with exponential LUT ($C_{\text{out}} = 255 \cdot (1 - e^{-k \cdot C_{\text{acc}}})$).
   - Composite `lighter` particle layer with smooth `partAlpha` crossfade over the vector logo.
4. **Harness & Controls:**
   - Expose `window.__seek(t)` and `window.__duration`.
   - Support `?t=N` URL parameter, `postMessage` bridge for Figma/iframes, and `Space`/`F` keyboard shortcuts.

---

## 5. Guidelines & Best Practices

- **Quick out, slow in.** Dissolve is fast, expand is dramatic, collapse is brisk, reassembly is deliberate.
- **Ease-out on expand, ease-in-out on everything else.** Never linear.
- **Preserve authentic SVG colors.** Triple-channel accumulation preserves native gradients and brand palettes; ensure high contrast against `#000000` for dark themes.
- **Maintain sub-component identity.** Give floating 3D elements their own center of rotation so they read as floating spatial sculptures, not a sheared box.
- **Clean Alpha Transition.** Ensure `vecAlpha + partAlpha = 1.0` during cross-fades so initial and final holds have zero double-brightness.
- **Loop-safe.** First and last frame match perfectly for seamless looping.
- **Reduced motion:** render the final frame (`__seek(duration - 0.05)`) when `prefers-reduced-motion` is detected.

---

## 6. Verification & Video Export

```bash
# 1. Stills at key beats
node scripts/render-frames.mjs maximomobile-backdrop.html \
  --times 0.5,1.5,3.0,5.0,6.5,8.0,9.5 --out frames

# 2. Render Full 1080p 60fps MP4
node render-video.mjs
```
