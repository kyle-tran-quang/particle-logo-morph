// Records the 1440x1440, 9 s looping demo videos of the studio UI.
//
//   cd prototype && npx vite --port 5173 --host 127.0.0.1     (in another terminal)
//   node scripts/record-demos.mjs                 -> every scene into ../demo-videos/*.mp4
//   ONLY=02 node scripts/record-demos.mjs         -> scenes whose name contains "02"
//   PREVIEW=1 node scripts/record-demos.mjs       -> 1 frame in 15 as PNGs in /tmp/rec/prev (fast check)
//
// Needs `playwright-core` + a Chromium (set PLAYWRIGHT_FROM to a package.json next to node_modules/playwright-core) and ffmpeg.
//
// How it stays deterministic: the player is paused and driven with studio.seek(t) once per frame, the mouse is moved with
// real Playwright mouse events (so the real Carbon controls react), a drawn cursor is overlaid, CSS transitions are
// disabled, and one PNG is taken per frame. Each scene ends in the same UI state it started in, so the loop is seamless.
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(process.env.PLAYWRIGHT_FROM ?? '/Users/kyletran/career-ops/package.json');
const { chromium } = require('playwright-core');

const APP_URL = process.env.URL ?? 'http://127.0.0.1:5173/';
const FPS = 30, LOOP = 9, N = FPS * LOOP, SIZE = 1440;
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../demo-videos');
const PREVIEW = !!process.env.PREVIEW;
const PREV_DIR = '/tmp/rec/prev';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const smooth = (x) => x * x * (3 - 2 * x);
const clamp01 = (x) => Math.min(1, Math.max(0, x));

/* ------------------------------ scene toolkit ------------------------------ */
const mv = (t0, t1, to) => ({ kind: 'move', t0, t1, to });
const arc = (t0, t1, c, r, a0, a1) => ({ kind: 'arc', t0, t1, c, r, a0, a1 });
const centre = async (loc) => { const b = await loc.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };

async function sliderAt(page, id, min, max) {
  const g = await page.evaluate((i) => {
    const r = document.getElementById(i).closest('.cds--slider').querySelector('.cds--slider__track').getBoundingClientRect();
    return { x: r.x, y: r.y + r.height / 2, w: r.width };
  }, id);
  return (v) => [g.x + ((v - min) / (max - min)) * g.w, g.y];
}

const MOTION_3D = { sideHold: 6.6, panIn: 0.9, topHold: 0.6, panOut: 0.9 }; // 9 s, short flat blip
const OFF_3D = 7.8; // loop time at video time 0 -> the flat blip sits on the seam

const tile = (page, id) => () => centre(page.locator(`label[for="connector-style-${id}"]`));
const rest = [1230, 1330];

async function applyStyle(page, id) {
  await page.evaluate((i) => {
    const s = window.__studio;
    s.applySuggestion(s.getSnapshot().connector.suggestions.find((x) => x.id === i));
  }, id);
}

const SCENES = [
  {
    name: '01-general-demo',
    motion: { sideHold: 4, panIn: 1.25, topHold: 2.5, panOut: 1.25 },
    off: 0,
    vis: [[0, 0], [0.4, 0], [0.9, 1], [8.1, 1], [8.6, 0]],
    async setup(page) {
      await page.getByRole('tab', { name: 'Look' }).click();
      await applyStyle(page, 'funnel');
    },
    script(page) {
      return {
        moves: [
          mv(0.3, 1.2, tile(page, 'parallel')),
          mv(1.5, 2.6, tile(page, 'tunnel')),
          mv(5.2, 6.1, tile(page, 'funnel')),
          mv(6.5, 7.8, rest),
        ],
        clicks: [1.25, 2.7, 6.2],
      };
    },
  },
  {
    name: '02-connector-style',
    motion: MOTION_3D,
    off: OFF_3D,
    vis: [[0, 0], [0.8, 0], [1.2, 1], [7.6, 1], [8.1, 0]],
    async setup(page) {
      await page.getByRole('tab', { name: 'Look' }).click();
      await applyStyle(page, 'funnel');
    },
    script(page) {
      return {
        moves: [
          mv(1.0, 1.8, tile(page, 'parallel')),
          mv(2.2, 3.3, tile(page, 'through-core')),
          mv(3.7, 4.8, tile(page, 'tunnel')),
          mv(5.2, 6.3, tile(page, 'funnel')),
          mv(6.6, 7.6, rest),
        ],
        clicks: [1.9, 3.4, 4.9, 6.4],
      };
    },
  },
  {
    name: '03-adding-a-logo',
    motion: { sideHold: 4.5, panIn: 1, topHold: 2.5, panOut: 1 },
    off: 0,
    vis: [[0, 0], [0.3, 0], [0.7, 1], [8.2, 1], [8.7, 0]],
    dips: [{ c: 1.7, out: 0.1, inn: 0.3 }, { c: 6.1, out: 0.1, inn: 0.3 }],
    async setup(page) {
      await page.getByRole('tab', { name: 'Artwork' }).click();
    },
    script(page) {
      return {
        moves: [
          mv(0.3, 1.2, () => centre(page.locator('.cds--file__drop-container'))),
          mv(2.0, 3.0, () => centre(page.getByRole('button', { name: 'Apply', exact: true }))),
          mv(3.7, 5.9, () => centre(page.getByRole('button', { name: /Remove file/ }))),
          mv(6.4, 7.8, [1180, 1250]),
        ],
        clicks: [1.3, 3.1, 6.1],
        // the file dialog cannot be shown, so the chosen file arrives 0.4 s after the click on the drop zone
        actions: [{
          t: 1.7,
          fn: async () => {
            await page.evaluate(async () => {
              const svg = (await import('/src/presets/datapower.svg?raw')).default;
              await window.__studio.loadFile(new File([svg], 'datapower.svg', { type: 'image/svg+xml' }));
            });
          },
        }],
      };
    },
  },
  {
    name: '04-fine-tune-look',
    motion: MOTION_3D,
    off: OFF_3D,
    vis: [[0, 0], [0.9, 0], [1.3, 1], [7.7, 1], [8.2, 0]],
    async setup(page) {
      await page.getByRole('tab', { name: 'Look' }).click();
      await applyStyle(page, 'funnel');
    },
    async script(page) {
      const twist = await sliderAt(page, 'p-funnel-twist', 0, 6);
      const gain = await sliderAt(page, 'p-funnel-gain', 0, 3);
      return {
        moves: [
          mv(1.2, 1.9, twist(2.2)),
          mv(1.95, 2.9, twist(5.2)),
          mv(3.4, 4.4, twist(2.2)),
          mv(4.5, 5.1, gain(1)),
          mv(5.15, 6.0, gain(2.2)),
          mv(6.5, 7.4, gain(1)),
          mv(7.5, 8.0, rest),
        ],
        holds: [[1.95, 4.45], [5.15, 7.45]],
        finish: { funnel: { twist: 2.2, gain: 1 } },
      };
    },
  },
  {
    name: '05-rotate-camera',
    motion: MOTION_3D,
    off: OFF_3D,
    vis: [[0, 0], [0.9, 0], [1.3, 1], [8.0, 1], [8.5, 0]],
    async setup(page) {
      await page.getByRole('button', { name: 'Hide panel' }).click();
      
    },
    async script(page) {
      const camBtn = () => centre(page.getByRole('button', { name: 'Camera', exact: true }));
      // the popover is opened once up front, only to measure; it is closed again before recording
      await page.getByRole('button', { name: 'Camera', exact: true }).click();
      const vp = await page.locator('.camera-frame__viewport').boundingBox();
      const handle = await centre(page.locator('.camera-frame__roll'));
      await page.getByRole('button', { name: 'Camera', exact: true }).click();
      const c = [vp.x + vp.width / 2, vp.y + vp.height / 2];
      const r = Math.hypot(handle[0] - c[0], handle[1] - c[1]);
      return {
        moves: [
          mv(1.2, 1.8, camBtn),
          mv(2.1, 2.6, c),
          mv(2.65, 3.4, [c[0] + 100, c[1] - 35]),
          mv(3.6, 4.7, [c[0] - 110, c[1] + 60]),
          mv(4.9, 5.5, c),
          mv(5.6, 5.9, handle),
          arc(5.95, 6.6, c, r, 0, 1.0),
          arc(6.7, 7.3, c, r, 1.0, 0),
          mv(7.4, 7.8, camBtn),
          mv(8.0, 8.4, [1200, 1000]),
        ],
        clicks: [1.9, 7.9],
        holds: [[2.65, 5.55], [5.95, 7.35]],
        finish: { camera: { azimuth: 0, sideElev: 1.12, roll: 0 } },
      };
    },
  },
];

/* ------------------------------ page plumbing ------------------------------ */
const OVERLAY = () => {
  const css = document.createElement('style');
  css.textContent = `*,*::before,*::after{transition:none!important;animation:none!important}
    .transport,.stage__status{display:none!important}`;
  document.head.append(css);
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;opacity:0';
  el.innerHTML = `<div id="__ring" style="position:absolute;left:-24px;top:-24px;width:48px;height:48px;box-sizing:border-box;border-radius:50%;border:3px solid #fff;opacity:0"></div>
    <svg id="__arrow" width="30" height="36" viewBox="0 0 30 36" style="position:absolute;left:-3px;top:-2px;transform-origin:3px 2px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.65))">
    <path d="M3 2 L3 27 L9.5 21.5 L14 32 L18.5 30 L14 19.5 L23 19.5 Z" fill="#fff" stroke="#000" stroke-width="2" stroke-linejoin="round"/></svg>`;
  document.body.append(el);
  window.__cur = (x, y, vis, pressed, ring) => {
    el.style.transform = `translate(${x}px,${y}px)`;
    el.style.opacity = vis;
    el.querySelector('#__arrow').style.transform = `scale(${pressed ? 0.86 : 1})`;
    const r = el.querySelector('#__ring');
    r.style.opacity = ring >= 0 && ring < 1 ? 0.85 * (1 - ring) : 0;
    r.style.transform = `scale(${0.35 + 0.9 * (ring < 0 ? 0 : Math.min(ring, 1))})`;
  };
};

const interp = (pts, t) => {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (t <= pts[i][0]) { const [t0, v0] = pts[i - 1], [t1, v1] = pts[i]; return v0 + (v1 - v0) * ((t - t0) / (t1 - t0)); }
  }
  return pts[pts.length - 1][1];
};

async function waitReady(page) {
  await page.waitForFunction(() => window.__studio.getSnapshot().status === 'ready', null, { timeout: 30000 });
}

async function runScene(browser, scene) {
  const ctx = await browser.newContext({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => localStorage.setItem('particle-logo-studio.welcome.v1', 'true'));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  pageerror:', e.message));
  await page.goto(APP_URL);
  await page.evaluate(async () => { window.__studio = (await import('/src/studio.ts')).studio; });
  await sleep(1500);
  await waitReady(page);
  await page.evaluate(({ motion, look }) => {
    const s = window.__studio;
    s.pause();
    s.setParams({ look: { autoQuality: false, quality: 1, resolution: 1440, ...look }, motion });
  }, { motion: scene.motion, look: scene.look ?? {} });
  await page.evaluate(OVERLAY);
  await scene.setup(page);
  await page.evaluate(() => document.activeElement?.blur());
  await page.mouse.move(rest[0], rest[1]);
  await sleep(300);
  await waitReady(page);

  const spec = await scene.script(page);
  const moves = spec.moves.map((m) => ({ ...m }));
  const clicks = (spec.clicks ?? []).map((t) => ({ t, done: false }));
  const actions = (spec.actions ?? []).map((a) => ({ ...a, done: false }));
  const holds = (spec.holds ?? []).map(([a, b]) => ({ a, b, down: false, up: false }));
  const dips = scene.dips ?? [];
  const st = { x: rest[0], y: rest[1], ringAt: -9, pressUntil: -9, held: false };

  const P = scene.motion.sideHold + scene.motion.panIn + scene.motion.topHold + scene.motion.panOut;
  if (Math.abs(P - LOOP) > 1e-9) throw new Error(`${scene.name}: loop is ${P}s, not ${LOOP}s`);

  // resetAll() (the logo's remove button) also resets motion + look, so they are re-applied after every UI action
  const base = { look: { autoQuality: false, quality: 1, resolution: 1440, ...(scene.look ?? {}) }, motion: scene.motion };
  const settle = async () => {
    await sleep(220); await waitReady(page);
    await page.evaluate((b) => window.__studio.setParams(b), base);
  };
  const resolve = async (to) => (typeof to === 'function' ? await to() : to);

  const cursorAt = async (tau) => {
    let pos = [rest[0], rest[1]];
    let prevEnd = pos;
    for (const m of moves) {
      if (tau < m.t0 - 1e-9) break;
      if (m.kind === 'move') {
        if (!m.end) m.end = await resolve(m.to);
        const u = smooth(clamp01((tau - m.t0) / (m.t1 - m.t0)));
        pos = [prevEnd[0] + (m.end[0] - prevEnd[0]) * u, prevEnd[1] + (m.end[1] - prevEnd[1]) * u];
        prevEnd = tau >= m.t1 ? m.end : prevEnd;
      } else {
        const u = smooth(clamp01((tau - m.t0) / (m.t1 - m.t0)));
        const a = m.a0 + (m.a1 - m.a0) * u;
        pos = [m.c[0] + m.r * Math.sin(a), m.c[1] - m.r * Math.cos(a)];
        m.end = [m.c[0] + m.r * Math.sin(m.a1), m.c[1] - m.r * Math.cos(m.a1)];
        prevEnd = tau >= m.t1 ? m.end : prevEnd;
      }
    }
    return pos;
  };

  const ff = PREVIEW ? null : spawn('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-vcodec', 'png', '-i', '-',
    '-vf', 'scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '12',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-movflags', '+faststart', path.join(OUT, `${scene.name}.mp4`),
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const ffDone = ff ? new Promise((res, rej) => { ff.on('close', (c) => (c === 0 ? res() : rej(new Error('ffmpeg ' + c)))); }) : null;

  let first = null, last = null;
  for (let i = 0; i <= N; i++) {
    const tau = i / FPS;
    // 1. cursor
    const [x, y] = await cursorAt(tau);
    await page.mouse.move(x, y);
    st.x = x; st.y = y;
    // 2. press / release for drags, clicks, one-off actions
    for (const h of holds) {
      if (!h.down && tau >= h.a - 1e-9) { h.down = true; await page.mouse.down(); st.held = true; st.ringAt = tau; }
      if (!h.up && tau >= h.b - 1e-9) {
        h.up = true; await page.mouse.up(); st.held = false;
        await page.evaluate(() => document.activeElement?.blur());
        if (spec.finish && holds.every((q) => q.up)) await page.evaluate((p) => window.__studio.setParams(p), spec.finish);
      }
    }
    for (const c of clicks) {
      if (!c.done && tau >= c.t - 1e-9) {
        c.done = true; st.ringAt = tau; st.pressUntil = tau + 0.1;
        await page.mouse.down(); await page.mouse.up();
        await page.evaluate(() => document.activeElement?.blur());
        await settle();
      }
    }
    for (const a of actions) {
      if (!a.done && tau >= a.t - 1e-9) { a.done = true; await a.fn(); await settle(); }
    }
    // 3. time, fade, cursor overlay
    let opacity = 1;
    for (const d of dips) {
      if (tau >= d.c - d.out - 1e-9 && tau < d.c) opacity = Math.min(opacity, 1 - smooth((tau - (d.c - d.out)) / d.out));
      else if (tau >= d.c && tau < d.c + d.inn) opacity = Math.min(opacity, smooth((tau - d.c) / d.inn));
    }
    const t = (tau + scene.off) % LOOP;
    await page.evaluate(([t, opacity, x, y, vis, pressed, ring]) => {
      window.__studio.seek(t);
      document.querySelector('canvas').style.opacity = opacity;
      window.__cur(x, y, vis, pressed, ring);
    }, [t, opacity, x, y, interp(scene.vis, tau), st.held || tau < st.pressUntil, st.ringAt < 0 ? -1 : (tau - st.ringAt) / 0.4]);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    // 4. frame
    const wanted = PREVIEW ? i % 15 === 0 : true;
    if (wanted || i === N) {
      const png = await page.screenshot({ type: 'png' });
      if (i === 0) first = png;
      if (i === N) last = png;
      else if (PREVIEW) {
        const f = path.join(PREV_DIR, `${scene.name}-${String(i / 15).padStart(2, '0')}.png`);
        writeFileSync(f, png);
      } else {
        await new Promise((r) => ff.stdin.write(png, r));
      }
    }
    if (i % 45 === 0) console.log(`  ${scene.name}: frame ${i}/${N}`);
  }
  if (ff) { ff.stdin.end(); await ffDone; }

  // loop check: frame N (video time 9.0 s) must equal frame 0
  writeFileSync('/tmp/rec/loop-a.png', first);
  writeFileSync('/tmp/rec/loop-b.png', last);
  const r = spawnSync('ffmpeg', ['-hide_banner', '-i', '/tmp/rec/loop-a.png', '-i', '/tmp/rec/loop-b.png', '-lavfi', 'psnr', '-f', 'null', '-'], { encoding: 'utf8' });
  console.log('  loop seam PSNR:', (r.stderr.match(/average:(\S+)/) ?? [])[1]);
  await ctx.close();
}

mkdirSync(OUT, { recursive: true });
mkdirSync('/tmp/rec', { recursive: true });
mkdirSync(PREV_DIR, { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] });
for (const scene of SCENES) {
  if (process.env.ONLY && !scene.name.includes(process.env.ONLY)) continue;
  console.log('recording', scene.name);
  await runScene(browser, scene);
}
await browser.close();
console.log('done ->', OUT);
