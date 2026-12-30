#!/usr/bin/env node
/**
 * Downloads official @ffmpeg/core and @ffmpeg/core-mt (v0.12.6) assets for
 * self-hosted PureCut Web deployments, verifying pinned SHA-384 digests.
 *
 * Usage:
 *   node scripts/fetch-ffmpeg-wasm.mjs [outDir]
 *
 * Defaults to `public-web/ffmpeg` (kept outside `public/` so Desktop Tauri
 * installers are never bloated by ~62 MB of WebAssembly binaries).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const TARGET_DIR = path.resolve(process.argv[2] || "public-web/ffmpeg");

const ASSETS = [
  {
    rel: "st/ffmpeg-core.js",
    url: "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm/ffmpeg-core.js",
    fallbackUrl: "https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm/ffmpeg-core.js",
    sri: "sha384-H+a0XSA2fcJYIUwy5Jos26+RdN3Flo5q2jQgu1A8XtvG3RxpnEb71F1GOk89G2Qm",
  },
  {
    rel: "st/ffmpeg-core.wasm",
    url: "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm/ffmpeg-core.wasm",
    fallbackUrl: "https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm/ffmpeg-core.wasm",
    sri: "sha384-SnAthyn82idS4YdVo46XOl86g1sUylqtN6BEYmPDFqzVO3Z3O/Xj1tVlyFqgyW4K",
  },
  {
    rel: "mt/ffmpeg-core.js",
    url: "https://cdn.jsdelivr.net/npm/@ffmpeg/core-mt@0.12.6/dist/esm/ffmpeg-core.js",
    fallbackUrl: "https://unpkg.com/@ffmpeg/core-mt@0.12.6/dist/esm/ffmpeg-core.js",
    sri: "sha384-W///EnBaTc/koJ2li+z9tlVIZpfvrFSyePilMXKRK5PVInCGTUgCCX/CLz0XOJMK",
  },
  {
    rel: "mt/ffmpeg-core.wasm",
    url: "https://cdn.jsdelivr.net/npm/@ffmpeg/core-mt@0.12.6/dist/esm/ffmpeg-core.wasm",
    fallbackUrl: "https://unpkg.com/@ffmpeg/core-mt@0.12.6/dist/esm/ffmpeg-core.wasm",
    sri: "sha384-FycsKH8SDTkBt19cTwetE082xjCaWrSu1JpBG7O1+kZRu1xnfgD4rAiCnpRPQQSX",
  },
  {
    rel: "mt/ffmpeg-core.worker.js",
    url: "https://cdn.jsdelivr.net/npm/@ffmpeg/core-mt@0.12.6/dist/esm/ffmpeg-core.worker.js",
    fallbackUrl: "https://unpkg.com/@ffmpeg/core-mt@0.12.6/dist/esm/ffmpeg-core.worker.js",
    sri: "sha384-32plzPULGD7+hN54cJPtCAjBlATPw/00oahYoyI5MlZ6CP5/IZJ/rkeUJ6PW/Ozy",
  },
];

function computeSri(buf) {
  return `sha384-${crypto.createHash("sha384").update(buf).digest("base64")}`;
}

async function downloadVerified(asset) {
  let lastErr;
  for (const url of [asset.url, asset.fallbackUrl]) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const actual = computeSri(buf);
      if (actual !== asset.sri) {
        throw new Error(`SHA-384 mismatch for ${asset.rel}: expected ${asset.sri}, got ${actual}`);
      }
      return buf;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

for (const asset of ASSETS) {
  const dest = path.join(TARGET_DIR, asset.rel);
  if (fs.existsSync(dest)) {
    const existing = fs.readFileSync(dest);
    if (computeSri(existing) === asset.sri) {
      console.log(`OK (cached): ${asset.rel} (${existing.length} bytes)`);
      continue;
    }
  }
  console.log(`Downloading ${asset.rel}...`);
  const buf = await downloadVerified(asset);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  console.log(`OK (verified): ${asset.rel} (${buf.length} bytes)`);
}

console.log(
  `\nNote: ffmpeg-core.wasm is ~31 MiB (> Cloudflare Pages' 25 MiB per-file limit).\nHost ${TARGET_DIR} on Cloudflare R2 / Workers Static Assets / S3 and set VITE_FFMPEG_WASM_BASE_URL.`,
);
