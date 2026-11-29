#!/usr/bin/env node
// render-frames.mjs — render a seekable particle-logo HTML to PNG frames (or an MP4) with Playwright.
//
//   node render-frames.mjs <file.html> --times 0.2,0.8,1.5,2.2,3.2,5.0 --out frames   # stills
//   node render-frames.mjs <file.html> --fps 60 --out frames --mp4 out.mp4             # full render
//   options: --scale 0.5 (device scale factor for fast previews)  --size 1600x1200
//
// The page must expose window.__seek(t) and window.__duration (examples/particle-logo.html does).
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const argv = process.argv.slice(2);
const file = argv[0];
if (!file) { console.error("usage: render-frames.mjs <file.html> [--times a,b,c | --fps N] [--out dir] [--mp4 file]"); process.exit(1); }
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i > -1 ? argv[i + 1] : d; };
const [W, H] = opt("size", "1600x1200").split("x").map(Number);
const out = resolve(opt("out", "frames")); mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(resolve(file)).href + "?t=0");
await page.waitForFunction(() => typeof window.__seek === "function");
const duration = await page.evaluate(() => window.__duration);

const shoot = async (t, name) => {
  await page.evaluate(t => window.__seek(t), t);
  await page.locator("canvas").screenshot({ path: `${out}/${name}.png` });
};

if (opt("times")) {
  for (const t of opt("times").split(",").map(Number)) { await shoot(t, `t${t.toFixed(2)}`); console.log("  ✓ t=" + t); }
} else {
  const fps = Number(opt("fps", 60)), n = Math.round(duration * fps);
  for (let f = 0; f < n; f++) {
    await shoot(f / fps, `f${String(f).padStart(4, "0")}`);
    if (f % 30 === 0) console.log(`  frame ${f}/${n}`);
  }
  if (opt("mp4")) {
    const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-framerate", String(fps), "-i", `${out}/f%04d.png`,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "14", "-preset", "slow", "-movflags", "+faststart", opt("mp4")], { stdio: "inherit" });
    if (r.status === 0) console.log("  ✓ " + opt("mp4"));
  }
}
await browser.close();
