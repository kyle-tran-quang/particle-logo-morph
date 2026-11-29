// Usage:
//   node render-sandwich.mjs --times 0.5,2.0,3.0 --out frames-sandwich     # stills
//   node render-sandwich.mjs --fps 60 --mp4 maximo-sandwich-1080p.mp4      # full render
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve as res, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const resolve = (...a) => res(here, ...a);
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i > -1 ? argv[i + 1] : d; };
const out = resolve(opt("out", "frames-sandwich"));
const fps = Number(opt("fps", 60));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(resolve("maximo-sandwich.html")).href + "?t=0");
await page.waitForFunction(() => window.__ready === true);
const duration = await page.evaluate(() => window.__duration);
const shot = async () => page.locator("canvas").screenshot({ type: "png" });

if (opt("times")) {
  mkdirSync(out, { recursive: true });
  for (const t of opt("times").split(",").map(Number)) {
    await page.evaluate(t => window.__seek(t), t);
    await page.locator("canvas").screenshot({ path: `${out}/t${t.toFixed(2)}.png` });
    console.log("  ok t=" + t);
  }
} else {
  const mp4 = resolve(opt("mp4", "maximo-sandwich-1080p.mp4"));
  const ff = spawn("ffmpeg", ["-y", "-v", "warning", "-f", "image2pipe", "-framerate", String(fps), "-i", "-",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16", "-preset", "medium", "-movflags", "+faststart", mp4]);
  ff.stderr.on("data", d => process.stderr.write(d));
  const closed = new Promise(r => ff.on("close", r));
  const n = Math.round(duration * fps);
  for (let f = 0; f < n; f++) {
    await page.evaluate(t => window.__seek(t), f / fps);
    ff.stdin.write(await shot());
    if (f % 30 === 0) console.log(`  frame ${f}/${n}`);
  }
  ff.stdin.end();
  console.log("ffmpeg exit", await closed, "->", mp4);
}
await browser.close();
