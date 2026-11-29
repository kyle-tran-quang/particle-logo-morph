// Shared Node test harness for the filament work. Usage (from prototype/):
//   node scripts/harness.mjs            -> self-test: prints cap relation + suggestions for every preset
// Import { loadArtwork, bundle } from './harness.mjs' in your own throwaway scripts.
//
//   const { analyseConnector, buildGeometry, raster } = await bundle();   // bundles src TS with esbuild (cached in /tmp)
//   const art = await loadArtwork('src/presets/maximo.svg');              // { size, pool, labels, roles, seg }
//
// Rasterising uses @resvg/resvg-js installed in /tmp/rtest (outside the repo, so no new dependency).
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const require = createRequire('/tmp/rtest/package.json');
const { Resvg } = require('@resvg/resvg-js');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SIZE = 512;

export async function bundle(extra = []) {
  mkdirSync('/tmp/rtest/out', { recursive: true });
  const entry = `
    export { buildGeometry } from '${ROOT}/src/engine/geometry/build';
    export { analyseConnector } from '${ROOT}/src/engine/geometry/connector';
    export { segmentArtwork, autoRoles } from '${ROOT}/src/engine/geometry/segment';
    export { fitArtwork } from '${ROOT}/src/engine/geometry/fit';
    export { DEFAULT_PARAMS, DEFAULT_ARTWORK, DEFAULT_FILAMENT, clone } from '${ROOT}/src/engine/defaults';
    export { packAnchor, unpackAnchor } from '${ROOT}/src/engine/anchors';
    ${extra.join('\n')}
  `;
  const out = `/tmp/rtest/out/bundle-${process.pid}-${Date.now()}.mjs`;
  await build({
    stdin: { contents: entry, resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error',
  });
  // segment.ts touches `document` only to make thumbnails and guards on getContext() — a null context skips them
  globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
  return import(pathToFileURL(out).href);
}

/** rasterise an SVG file into the 512² pool (square, centred, letter-boxed) and segment it like the studio does */
export async function loadArtwork(file, mods) {
  const m = mods ?? (await bundle());
  const svg = readFileSync(path.resolve(ROOT, file), 'utf8');
  const r = new Resvg(svg, { fitTo: { mode: 'width', value: SIZE }, background: 'rgba(0,0,0,0)' });
  const img = r.render();
  const w = img.width, h = img.height, px = img.pixels; // RGBA
  const pool = new Uint8ClampedArray(SIZE * SIZE * 4);
  const ox = ((SIZE - w) / 2) | 0, oy = ((SIZE - h) / 2) | 0;
  for (let y = 0; y < h; y++) pool.set(px.subarray(y * w * 4, (y + 1) * w * 4), ((y + oy) * SIZE + ox) * 4);
  const raster = { size: SIZE, pool, vector: null, svgText: svg };
  const art = { svgText: svg, ...m.DEFAULT_ARTWORK };
  const fit = m.fitArtwork(raster, art);
  const eff = { ...art, splitMode: fit.splitMode, minArea: fit.minArea, coreFrac: fit.coreFrac, splitAngle: fit.splitAngle };
  const seg = m.segmentArtwork(raster, eff);
  const roles = m.autoRoles(seg, eff.splitMode);
  return { size: SIZE, pool, labels: seg.labels, roles, seg, raster, fit };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const m = await bundle();
  for (const f of ['maximo', 'cloud-hybrid-link', 'datapower', 'fusion', 'mq']) {
    const a = await loadArtwork(`src/presets/${f}.svg`, m);
    const c = m.analyseConnector({ size: a.size, pool: a.pool, labels: a.labels, roles: a.roles });
    console.log(f.padEnd(18), a.fit.splitMode.padEnd(7), a.roles.join(','),
      '| relation:', c.relation ? `${c.relation.kind} (${c.relation.residual.toFixed(3)})` : 'none',
      '| sym:', `${c.symmetry.order}${c.symmetry.mirror ? 'm' : ''}`,
      '| suggestions:', c.suggestions.map((s) => `${s.id}:${s.score.toFixed(2)}`).join(' ') || '(none)');
  }
}
