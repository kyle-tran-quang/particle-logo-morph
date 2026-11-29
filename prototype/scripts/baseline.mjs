// Regression guard: hashes of every GeometryResult buffer for each preset with DEFAULT_PARAMS.build.
//   node scripts/baseline.mjs write   -> store /tmp/rtest/baseline.json (done once, before build.ts changes)
//   node scripts/baseline.mjs check   -> compare; exits 1 on any difference
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { bundle, loadArtwork } from './harness.mjs';

const FILE = '/tmp/rtest/baseline.json';
const m = await bundle();
const out = {};
for (const f of ['maximo', 'cloud-hybrid-link', 'datapower', 'fusion', 'mq']) {
  const a = await loadArtwork(`src/presets/${f}.svg`, m);
  const opts = { ...m.clone(m.DEFAULT_PARAMS.build), count: 60000 };
  const g = m.buildGeometry({ size: a.size, pool: a.pool, labels: a.labels, roles: a.roles, options: opts });
  const h = (arr) => createHash('sha1').update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)).digest('hex').slice(0, 12);
  out[f] = { a0: h(g.a0), a1: h(g.a1), a2: h(g.a2), a3: h(g.a3), derived: h(g.derived.rhoMouth) + h(g.derived.rhoNeck) };
}
if (process.argv[2] === 'write') { writeFileSync(FILE, JSON.stringify(out, null, 1)); console.log('baseline written', Object.keys(out).join(' ')); }
else {
  const base = JSON.parse(readFileSync(FILE, 'utf8'));
  let bad = 0;
  for (const f of Object.keys(base)) {
    if (!out[f]) { console.log('skip', f, '(preset no longer exists)'); continue; }
    for (const k of Object.keys(base[f])) {
    if (base[f][k] !== out[f][k]) { bad++; console.log('DIFF', f, k, base[f][k], '->', out[f][k]); }
  }

  }
  console.log(bad ? `${bad} buffer(s) differ` : 'IDENTICAL to baseline');
  process.exit(bad ? 1 : 0);
}
