// Usage (run from anywhere):
//   node render-sandwich-square-pan.mjs --times 0,2,4,6 --out frames-pan      # stills
//   node render-sandwich-square-pan.mjs --seam                                    # loop-seam check (t=0 vs t=period)
//   node render-sandwich-square-pan.mjs --fps 60 --mp4 maximo-sandwich-square-pan-1080.mp4
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve as res, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const resolve = (...a) => res(here, ...a);
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i > -1 ? argv[i + 1] : d; };
const fps = Number(opt("fps", 60));
const SIZE = Number(opt("size", 1080));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(resolve("maximo-sandwich-square-pan.html")).href + "?t=0");
await page.waitForFunction(() => window.__ready === true);
const duration = await page.evaluate(() => window.__duration);
const shot = () => page.locator("canvas").screenshot({ type: "png" });

if (argv.includes("--seam")) {
  const grab = async t => { await page.evaluate(t => window.__seek(t), t); return page.evaluate(() => {
    const c = document.getElementById("c"); return Array.from(c.getContext("2d").getImageData(0, 0, c.width, c.height).data); }); };
  const a = await grab(0), b = await grab(duration);
  let diff = 0; for (let i = 0; i < a.length; i++) diff = Math.max(diff, Math.abs(a[i] - b[i]));
  console.log("max channel diff between t=0 and t=" + duration + ":", diff);
} else if (opt("times")) {
  const out = resolve(opt("out", "frames-pan")); mkdirSync(out, { recursive: true });
  for (const t of opt("times").split(",").map(Number)) {
    await page.evaluate(t => window.__seek(t), t);
    await page.locator("canvas").screenshot({ path: `${out}/t${t.toFixed(2)}.png` });
    console.log("  ok t=" + t);
  }
} else {
  const mp4 = resolve(opt("mp4", "maximo-sandwich-square-pan-1080.mp4"));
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
