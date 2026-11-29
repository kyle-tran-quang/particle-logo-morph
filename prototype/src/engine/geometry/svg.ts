/* ============================================================================
   svg.ts — validate / sanitise / normalise / rasterise an untrusted SVG.   MAIN THREAD (needs DOM).

   The SVG text is NEVER inserted into the document. It is parsed with DOMParser (inert XML document),
   scrubbed, re-serialised and handed to the browser only as Blob → <img>, which is a sandboxed context
   (no scripts, no external loads). The scrubbing is defence in depth.
   ========================================================================== */
import type { ArtworkSettings, RasterResult } from '../types';
import { ALPHA_SOLID } from './common';

export const MAX_SVG_BYTES = 2 * 1024 * 1024;
export const POOL_SIZE = 512;
export const VECTOR_SIZE = 1024;

const SVG_NS = 'http://www.w3.org/2000/svg';

/** elements removed outright */
const FORBIDDEN = new Set([
  'script', 'foreignobject', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'portal',
  'audio', 'video', 'canvas', 'link', 'meta', 'base', 'form', 'input', 'button', 'textarea', 'select',
]);
const DRAWABLE = 'path,rect,circle,ellipse,line,polyline,polygon,text,image,use';

interface Box { x: number; y: number; w: number; h: number }

const fail = (msg: string): never => { throw new Error(msg); };

/* ---------------------------------------------------------------------------
   Parse + sanitise
   ------------------------------------------------------------------------- */
const isSafeRef = (v: string): boolean => {
  const t = v.trim();
  return t.startsWith('#') || /^data:image\//i.test(t);
};

/** Neutralise external url(...) references and @import inside CSS / presentation attributes. */
function scrubCss(css: string): string {
  return css
    .replace(/@import[^;{]*;?/gi, '')
    .replace(/expression\s*\(/gi, 'none(')
    .replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (m, _q: string, target: string) => (isSafeRef(target) ? m : 'none'));
}

function parseAndSanitise(text: string): Element {
  if (typeof text !== 'string' || text.trim() === '') fail('The SVG is empty. Paste SVG markup or upload an .svg file.');
  if (new Blob([text]).size > MAX_SVG_BYTES) fail('The SVG is larger than 2 MB. Simplify the artwork or export a smaller file.');
  if (/<!ENTITY/i.test(text)) fail('SVGs that define custom XML entities are not supported.');

  // Add the SVG namespace when the author forgot it (otherwise the browser will not draw the file).
  const tag = /<svg(?=[\s>/])[^>]*>/i.exec(text);
  if (tag && !/\sxmlns\s*=/.test(tag[0])) {
    text = text.slice(0, tag.index) + tag[0].replace(/<svg/i, `<svg xmlns="${SVG_NS}"`) + text.slice(tag.index + tag[0].length);
  }

  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const perr = doc.getElementsByTagName('parsererror')[0];
  if (perr) {
    const m = /error on line \d+ at column \d+: [^\n]*/i.exec(perr.textContent ?? '');
    fail(`This is not valid SVG/XML${m ? ` — ${m[0]}` : '.'}`);
  }
  const root = doc.documentElement;
  if (!root || root.localName.toLowerCase() !== 'svg' || root.namespaceURI !== SVG_NS) {
    fail('The root element must be <svg> in the SVG namespace.');
  }

  // processing instructions / doctype (xml-stylesheet etc.)
  for (const n of Array.from(doc.childNodes)) if (n.nodeType === 7 || n.nodeType === 10) doc.removeChild(n);

  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    const name = el.localName.toLowerCase();
    if (el !== root && FORBIDDEN.has(name)) { el.remove(); continue; }
    if (name === 'style') el.textContent = scrubCss(el.textContent ?? '');
    if (name === 'set' || name === 'animate' || name === 'animatetransform' || name === 'animatemotion') {
      const target = (el.getAttribute('attributeName') ?? '').toLowerCase();
      if (/^on|href/.test(target)) { el.remove(); continue; }
    }
    for (const a of Array.from(el.attributes)) {
      const an = a.name.toLowerCase();
      if (an.startsWith('on')) { el.removeAttributeNode(a); continue; }
      if (a.localName.toLowerCase() === 'href' || an === 'src') {
        if (!isSafeRef(a.value)) el.removeAttributeNode(a);
        continue;
      }
      if (/url\(|@import|expression\(/i.test(a.value)) a.value = scrubCss(a.value);
    }
  }

  if (!root.querySelector(DRAWABLE)) fail('The SVG has no drawable shapes (paths, rects, circles, text …).');
  return root;
}

/* ---------------------------------------------------------------------------
   Geometry of the frame
   ------------------------------------------------------------------------- */
const UNIT: Record<string, number> = { '': 1, px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };
function parseLen(v: string | null): number | null {
  if (!v) return null;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|pt|pc|mm|cm|in)?\s*$/i.exec(v);
  if (!m) return null;
  const n = parseFloat(m[1]) * UNIT[(m[2] ?? '').toLowerCase()];
  return Number.isFinite(n) ? n : null;
}

/** viewBox, else width/height, else null (caller measures). Throws for zero-size art. */
function intrinsicBox(root: Element): Box | null {
  const vb = root.getAttribute('viewBox');
  if (vb) {
    const n = vb.trim().split(/[\s,]+/).map(Number);
    if (n.length === 4 && n.every(Number.isFinite)) {
      if (n[2] <= 0 || n[3] <= 0) fail('The SVG has a zero-size viewBox.');
      return { x: n[0], y: n[1], w: n[2], h: n[3] };
    }
  }
  const w = parseLen(root.getAttribute('width')), h = parseLen(root.getAttribute('height'));
  if (w !== null && h !== null) {
    if (w <= 0 || h <= 0) fail('The SVG has zero width or height.');
    return { x: 0, y: 0, w, h };
  }
  return null;
}

/** Smallest square containing `b`, same centre. */
const squareOf = (b: Box): Box => {
  const s = Math.max(b.w, b.h);
  return { x: b.x + b.w / 2 - s / 2, y: b.y + b.h / 2 - s / 2, w: s, h: s };
};

const fmt = (n: number) => String(+n.toPrecision(12));

/** Set the normalised square frame on the root and return the serialised text. */
function frameSvg(root: Element, f: Box, px: number): string {
  root.setAttribute('width', String(px));
  root.setAttribute('height', String(px));
  root.setAttribute('viewBox', `${fmt(f.x)} ${fmt(f.y)} ${fmt(f.w)} ${fmt(f.w)}`);
  root.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  root.removeAttribute('x');
  root.removeAttribute('y');
  return new XMLSerializer().serializeToString(root);
}

/* ---------------------------------------------------------------------------
   Rendering helpers
   ------------------------------------------------------------------------- */
async function loadSvgImage(svg: string): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new Error('Your browser could not render this SVG. Check for unsupported features or malformed values.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function makeCanvas(size: number, readback: boolean): { c: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d', readback ? { willReadFrequently: true } : undefined);
  if (!ctx) fail('Could not create a 2D canvas.');
  return { c, ctx: ctx as CanvasRenderingContext2D };
}

/** Render the framed SVG at `size`² into a read-back canvas and return its pixels. */
async function renderPixels(root: Element, frame: Box, size: number): Promise<Uint8ClampedArray> {
  const img = await loadSvgImage(frameSvg(root, frame, size));
  const { ctx } = makeCanvas(size, true);
  ctx.drawImage(img, 0, 0, size, size);
  return ctx.getImageData(0, 0, size, size).data;
}

/** Inclusive pixel bbox of pixels with alpha > thr, or null. */
function alphaBBox(d: Uint8ClampedArray, size: number, thr: number): [number, number, number, number] | null {
  let x0 = size, y0 = size, x1 = -1, y1 = -1;
  for (let y = 0; y < size; y++) {
    const row = y * size * 4 + 3;
    for (let x = 0; x < size; x++) {
      if (d[row + x * 4] > thr) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : [x0, y0, x1, y1];
}

/** Box (user units) covered by the pixel bbox of a render of `frame` at `size`². */
function bboxToBox(bb: [number, number, number, number], frame: Box, size: number): Box {
  const k = frame.w / size;
  return { x: frame.x + bb[0] * k, y: frame.y + bb[1] * k, w: (bb[2] + 1 - bb[0]) * k, h: (bb[3] + 1 - bb[1]) * k };
}

/** No viewBox / width / height: find the artwork by rendering a huge window, then a refined one. */
async function measureBox(root: Element): Promise<Box> {
  const S = 512;
  for (const E of [512, 16384]) {
    const coarse: Box = { x: -E, y: -E, w: 2 * E, h: 2 * E };
    const bb = alphaBBox(await renderPixels(root, coarse, S), S, 8);
    if (!bb) continue;
    const c = bboxToBox(bb, coarse, S);
    const pad = Math.max(c.w, c.h) * 0.02 + (coarse.w / S) * 2;
    const win = squareOf({ x: c.x - pad, y: c.y - pad, w: c.w + 2 * pad, h: c.h + 2 * pad });
    const bb2 = alphaBBox(await renderPixels(root, win, S), S, 8);
    const t = bb2 ? bboxToBox(bb2, win, S) : c;
    const m = Math.max(t.w, t.h) * 0.04; // breathing room
    return { x: t.x - m, y: t.y - m, w: t.w + 2 * m, h: t.h + 2 * m };
  }
  return fail('The SVG has no width, height or viewBox and nothing visible could be found in it.');
}

/* ---------------------------------------------------------------------------
   Public: validate + normalise + rasterise
   ------------------------------------------------------------------------- */
export async function rasteriseSvg(art: Pick<ArtworkSettings, 'svgText' | 'fit'>): Promise<RasterResult> {
  const root = parseAndSanitise(art.svgText);

  const box = intrinsicBox(root) ?? (await measureBox(root));
  let frame = squareOf(box);

  if (art.fit) {
    // tight alpha bbox from a 256² render, expanded by 6 % on every side
    const FS = 256;
    const bb = alphaBBox(await renderPixels(root, frame, FS), FS, ALPHA_SOLID);
    if (bb) {
      const t = bboxToBox(bb, frame, FS);
      const s = Math.max(t.w, t.h) * 1.12;
      frame = { x: t.x + t.w / 2 - s / 2, y: t.y + t.h / 2 - s / 2, w: s, h: s };
    }
  }

  const svgText = frameSvg(root, frame, VECTOR_SIZE);
  const img = await loadSvgImage(svgText);

  const pool = makeCanvas(POOL_SIZE, true);
  pool.ctx.drawImage(img, 0, 0, POOL_SIZE, POOL_SIZE);
  const data = pool.ctx.getImageData(0, 0, POOL_SIZE, POOL_SIZE).data;

  let solid = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > ALPHA_SOLID) solid++;
  if (solid < 16) {
    fail(art.fit
      ? 'The artwork has no visible pixels. It may be fully transparent or too faint to see.'
      : 'The artwork has no visible pixels inside its frame. It may be empty, too small for a huge viewBox, or fully transparent — try “Fit to artwork”.');
  }

  const vec = makeCanvas(VECTOR_SIZE, false);
  vec.ctx.drawImage(img, 0, 0, VECTOR_SIZE, VECTOR_SIZE);
  let vector: ImageBitmap | HTMLCanvasElement = vec.c;
  try { vector = await createImageBitmap(vec.c); } catch { /* keep the canvas */ }

  return { size: POOL_SIZE, pool: data, vector, svgText };
}
