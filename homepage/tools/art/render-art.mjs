// Renders the looping suite illustrations: node tools/art/render-art.mjs <devServerUrl> <outDir> [kind...]
// Needs the dev server running (npm run dev) and Playwright's Chromium + bundled ffmpeg (already used for the project's tests).
// Each loop is one 12 s cycle played forward then backward (a ping-pong), so the join is seamless by construction.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
// playwright-core: resolved from this project, or from the package.json given in PLAYWRIGHT_CORE_DIR
const { chromium } = createRequire(process.env.PLAYWRIGHT_CORE_DIR ?? path.join(process.cwd(), "package.json"))("playwright-core");

const [url, outDir, ...only] = process.argv.slice(2);
const FFMPEG = process.env.FFMPEG ?? path.join(os.homedir(), "Library/Caches/ms-playwright/ffmpeg-1013/ffmpeg-mac");
const ART = [["hub", 1], ["photovault", 0], ["second-brain", 2], ["prompt-library", 3], ["geofusion", 4]];
const FPS = 18, CYCLE = 12, N = FPS * CYCLE;
const browser = await chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const page = await browser.newPage(); await page.goto(`${url}/art-render.html`); await page.waitForFunction(() => typeof window.renderFrame === "function");
for (const [name, kind] of ART) {
  if (only.length && !only.includes(name)) continue;
  const frames = [];
  for (let i = 0; i < N; i++) {
    const d = await page.evaluate(([k, t]) => window.renderFrame(k, t), [kind, 1 + i / FPS]);
    frames.push(Buffer.from(d.split(",")[1], "base64"));
    if (i === Math.round(2.2 * FPS)) fs.writeFileSync(path.join(outDir, `${name}.jpg`), frames[i]); // the still / poster
  }
  const all = [...frames, ...frames.slice().reverse()]; // ping-pong: forward, then backward
  // Playwright's bundled ffmpeg is a minimal build: it reads a stream of JPEGs (image2pipe) and writes VP9 WebM, which is all that is needed
  execFileSync(FFMPEG, ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "pipe:0", "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "33", "-pix_fmt", "yuv420p", "-row-mt", "1", "-an", path.join(outDir, `${name}.webm`)], { input: Buffer.concat(all), maxBuffer: 1 << 28 });
  console.log(name, "->", fs.statSync(path.join(outDir, `${name}.webm`)).size, "bytes");
}
await browser.close();
