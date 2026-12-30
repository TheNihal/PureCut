<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="public/logo-light.png" />
  <img alt="PureCut: Lossless Video & Image Editor" src="public/logo-light.png" width="420" />
</picture>

# **PureCut: Lossless Video & Image Editor**
*Fast, offline video & image editor — lossless trimming, joining, converting, perspective crop, passport/print sheets & metadata removal.*

<p>
  <img src="https://img.shields.io/badge/Version-0.3.1-0078D4?style=flat-square" alt="Version 0.3.1" />
  <img src="https://img.shields.io/badge/Tauri-2.0-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/Rust-Backend-DEA584?style=flat-square&logo=rust&logoColor=black" alt="Rust" />
  <img src="https://img.shields.io/badge/FFmpeg-Powered-007808?style=flat-square&logo=ffmpeg&logoColor=white" alt="FFmpeg" />
  <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square&logo=windows&logoColor=white" alt="Windows 10/11" />
  <a href="https://apps.microsoft.com/store/detail/9NTMS5G47HLQ?cid=DevShareMCLPCS"><img src="https://img.shields.io/badge/Microsoft%20Store-Live%20Now-0078D4?style=flat-square&logo=windows11&logoColor=white" alt="Live on Microsoft Store" /></a>
  <img src="https://img.shields.io/badge/Browser-ffmpeg.wasm-654FF0?style=flat-square&logo=webassembly&logoColor=white" alt="ffmpeg.wasm" />
  <img src="https://img.shields.io/badge/Android-Coming%20Soon-3DDC84?style=flat-square&logo=android&logoColor=black" alt="Android Coming Soon" />
  <a href="https://github.com/TheNihal/PureCut/actions/workflows/release.yml"><img src="https://github.com/TheNihal/PureCut/actions/workflows/release.yml/badge.svg?style=flat-square" alt="Release Windows Build" /></a>
</p>

<br />

<p>
  <a href="https://apps.microsoft.com/store/detail/9NTMS5G47HLQ?cid=DevShareMCLPCS">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://get.microsoft.com/images/en-us%20light.svg" />
      <source media="(prefers-color-scheme: light)" srcset="https://get.microsoft.com/images/en-us%20dark.svg" />
      <img src="https://get.microsoft.com/images/en-us%20dark.svg" alt="Get PureCut from Microsoft Store" width="240" />
    </picture>
  </a>
  <br />
  <sub><strong>New Year Sale: $0.99</strong> <s>$3.99</s> (Dec 30, 2026 – Jan 31, 2027) · <strong>7-day free trial</strong> — Microsoft-signed, zero SmartScreen warning &amp; automatic Store updates</sub>
</p>

<p>
  <a href="https://purecut69.pages.dev/">
    <img src="https://img.shields.io/badge/Try%20Live%20Web%20Version-purecut69.pages.dev-654FF0?style=for-the-badge&logo=cloudflarepages&logoColor=white" alt="Try PureCut Web Version at purecut69.pages.dev" />
  </a>
  &nbsp;
  <a href="../../releases/latest">
    <img src="https://img.shields.io/badge/Free%20Open--Source%20Build-GitHub%20Releases-181717?style=for-the-badge&logo=github&logoColor=white" alt="Download Free Open-Source Windows Build" />
  </a>
</p>

<p>
  <a href="https://apps.microsoft.com/store/detail/9NTMS5G47HLQ?cid=DevShareMCLPCS"><strong>Microsoft Store</strong></a> •
  <a href="https://purecut69.pages.dev/"><strong>Try Web App</strong></a> •
  <a href="#why-purecut">Why PureCut</a> •
  <a href="#focused-workspaces">Workspaces</a> •
  <a href="#whats-new-in-v031">What's New</a> •
  <a href="#screenshots">Screenshots</a> •
  <a href="#download--install">Download</a> •
  <a href="#run-locally">Run Locally</a>
</p>

</div>

> **🎉 New Year Sale on Microsoft Store:** **[Get PureCut for $0.99 (reg. $3.99 · Dec 30, 2026 – Jan 31, 2027)](https://apps.microsoft.com/store/detail/9NTMS5G47HLQ?cid=DevShareMCLPCS)** — includes a **7-day free trial**, one-click install, Microsoft code-signing, and automatic Store updates. The same app is also **free & open-source on GitHub**.
>
> **🌐 Try PureCut directly in your browser:** **[https://purecut69.pages.dev/](https://purecut69.pages.dev/)**
> Zero install & zero file uploads — runs locally in your browser via `ffmpeg.wasm` so you can test the interface and edit clips right away.
>
> ⚡ **Performance Note:** The **Windows Desktop version** is recommended for maximum speed and large files (`1 GB–5 GB+`), as native 64-bit FFmpeg avoids browser WebAssembly memory limits.
>
> 📱 **Android version is coming soon!**

<div align="center">

<br />

<img alt="PureCut Trim Workspace (Light Mode)" src="docs/screenshots/trim-hero.jpg" width="900" />

<p>
  <a href="docs/screenshots/demo.gif">▶ View Animated Demo (<code>demo.gif</code>)</a> •
  <a href="docs/screenshots/demo.mp4">Watch Full HD (<code>demo.mp4</code>)</a>
</p>

</div>

---

## Why PureCut?

Most video and image editors force you to create heavy projects, upload files, or **re-encode every pixel** just to trim 20 seconds off a screen recording, add a thumbnail, straighten a document photo, or print passport photos.

**PureCut** keeps everything fast, local, and calm:

* **Lossless by default:** Copies raw video and audio streams directly in seconds—**zero quality loss**, **zero generation decay**.
* **Smart Mode thumbnail & join:** Prepends an opening thumbnail frame by encoding **only the single image frame** and stream-copying the entire main video untouched.
* **All-in-one Video + Image + Privacy suite:** Trim, Join, Convert, Compress, Rotate & Crop, GIF, Audio, Document Straighten, Polygon Cutout, Passport & ID, Print Sheets, and Metadata Remover in one lightweight desktop app.
* **100% local & private:** No uploads, no accounts, no telemetry, no ads. Your files never leave your PC. See [PRIVACY.md](PRIVACY.md).
* **Calm, macOS-inspired Windows UI:** Translucent Windows **Mica** sidebar, Light / Dark / System themes, collapsible panes (`Ctrl+B`, `Ctrl+I`), and **Focus Mode** for distraction-free editing.
* **Zero-config tool setup:** Detects existing FFmpeg/ExifTool installs (`winget`, Scoop, Chocolatey, `PATH`, `C:\ffmpeg\bin`) or offers a one-click, SHA-256-verified HTTPS download into `%LOCALAPPDATA%`—no admin rights, no `PATH` edits.

---

## What's New in v0.3.1

* **Image Utility Suite:**
  * **Crop & Resize** — Unified pixel, mm, and aspect-ratio crop/resize with **Freeform** mode and **Auto-Detect Subject**.
  * **Polygon Crop (`Cutout | Straighten`)** — Draggable corner points after selection; **Cutout** exports transparent PNG/WebP, while **Straighten** applies 4-corner perspective flattening with Auto-Detect, Bicubic / Lanczos-3 resampling, and up to **2× non-AI upscale** running off the main thread in a Web Worker.
  * **Passport & ID** presets, **Print Sheet** (300 / 600 DPI grids), **Batch Process**, and **Focus Mode** (auto-hide sidebars with zoom & pan).
* **Video Utility Upgrades:**
  * **Rotate & Crop** with a live frame preview and full-aspect preview layout.
  * **Smart Mode 1st-Frame Thumbnail** — Encodes only the thumbnail frame and joins losslessly (dramatically faster with minimal CPU usage, including MKV `start_time` offset handling).
  * **Cached GPU Auto-Probe** — Prefers hardware encoders when supported by your GPU/driver and cleanly falls back to CPU `libx264` everywhere else.
* **Reliability & Polish:**
  * Fixed **Show in folder** on Windows paths with spaces or commas using native Shell reveal (`SHOpenFolderAndSelectItems`).
  * Tightened CSP, updater TLS handling, memory cleanup, and missing-queue-source re-attachment.
  * Batch ZIP downloads in the browser/image workflows.

---

## Screenshots

<table>
  <tr>
    <td align="center" width="50%">
      <strong>Trim & Timeline (Light)</strong><br />
      <img src="docs/screenshots/trim-hero.jpg" alt="PureCut Trim Light Mode" />
    </td>
    <td align="center" width="50%">
      <strong>Trim & Timeline (Dark)</strong><br />
      <img src="docs/screenshots/trim-dark.png" alt="PureCut Trim Dark Mode" />
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <strong>Convert & Batch Rename (Light)</strong><br />
      <img src="docs/screenshots/convert-light.png" alt="PureCut Convert Light Mode" />
    </td>
    <td align="center" width="50%">
      <strong>Convert & Batch Rename (Dark)</strong><br />
      <img src="docs/screenshots/convert-dark.png" alt="PureCut Convert Dark Mode" />
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <strong>Join & Stream Check (Light)</strong><br />
      <img src="docs/screenshots/join-light.png" alt="PureCut Join Light Mode" />
    </td>
    <td align="center" width="50%">
      <strong>Join & Stream Check (Dark)</strong><br />
      <img src="docs/screenshots/join-dark.png" alt="PureCut Join Dark Mode" />
    </td>
  </tr>
</table>

<sub><em>More screenshots covering Image Utility and Video Utility Rotate &amp; Crop are coming soon.</em></sub>

---

## Focused Workspaces

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>✂️ Trim & Multi-Cut</h3>
      <ul>
        <li><strong>Single & multi-segment cuts:</strong> Remove unwanted middle sections with green/red timeline segments and automatic gap skipping during playback.</li>
        <li><strong>Keyframe-aware lossless cutting:</strong> Displays keyframe ticks and shows the exact keyframe where a lossless cut starts—or switch to frame-accurate re-encode.</li>
        <li><strong>Precision controls:</strong> Audio waveform overlay, cursor wheel zoom, frame stepping, playback speed, undo/redo, and <strong>Save Current Frame</strong>.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🔗 Join Clips</h3>
      <ul>
        <li><strong>Drag-to-reorder cards:</strong> Arrange clips visually top-to-bottom.</li>
        <li><strong>Stream compatibility matrix:</strong> Checks video codec, profile, resolution, pixel format, sample rate, channels, and track layout.</li>
        <li><strong>Lossless concat or guided re-encode:</strong> Joins instantly when clips match, or highlights exact mismatches before re-encoding.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔄 Convert (Video & Image)</h3>
      <ul>
        <li><strong>Multi-file batch queue:</strong> Drop multiple videos or images (JPG, PNG, WebP, BMP, TIFF, AVIF) with auto-probed codecs via <code>ffprobe</code>.</li>
        <li><strong>Smart container checks:</strong> Warns upfront when a codec cannot be stream-copied into MP4, MOV, WebM, or MP3.</li>
        <li><strong>Batch pattern renaming:</strong> Edit filenames individually or apply patterns like <code>{name}_{n}</code> with live path previews.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🛠️ Video Utility</h3>
      <ul>
        <li><strong>Compress Video:</strong> Simple presets (<em>High</em>, <em>Balanced</em>, <em>Small</em>) or <strong>Target File Size (MB)</strong> with cached GPU auto-probe &amp; CPU fallback.</li>
        <li><strong>Rotate & Crop:</strong> Rotate 90°/180°, flip H/V, and crop with aspect presets against a live frame preview.</li>
        <li><strong>Cover / Opening Thumbnail (Smart Mode):</strong> Lossless cover art or 1st-frame/intro prepend without re-encoding the main video.</li>
        <li><strong>GIF & Audio:</strong> Palette-optimized GIF export and extract/mute audio (MP3, M4A).</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🖼️ Image Utility</h3>
      <ul>
        <li><strong>Crop & Resize:</strong> Pixel, mm, and ratio presets, <strong>Freeform</strong> crop, and <strong>Auto-Detect Subject</strong>.</li>
        <li><strong>Polygon Crop (Cutout | Straighten):</strong> Draggable points after selection; <strong>Cutout</strong> outputs transparent PNG/WebP, <strong>Straighten</strong> performs 4-corner perspective flatten (Bicubic / Lanczos-3, up to 2× non-AI upscale) in a Web Worker.</li>
        <li><strong>Passport & ID + Print Sheet:</strong> Standard ID photo presets and 300 / 600 DPI printable sheet grids.</li>
        <li><strong>Batch Process & Focus Mode:</strong> Process folders of images consistently or expand the canvas for fine zoom &amp; pan inspection.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ Metadata Remover</h3>
      <ul>
        <li><strong>Light or Deep clean:</strong> Inspect and strip GPS coordinates, author, camera, and device metadata from photos, videos, and documents.</li>
        <li><strong>Safe copies only:</strong> Originals are never modified; shows a clear before/after metadata report.</li>
        <li><strong>Batch cleaning:</strong> Clean multiple files in one pass using SHA-256-verified ExifTool.</li>
      </ul>
    </td>
  </tr>
</table>

### 🗂️ Persistent Job Queue & Session Restore
* **Queue multiple exports (`+Q`):** Stack trim, convert, join, and tool jobs in the bottom drawer while keeping workspaces open for prep—with pause, cancel, live progress, and per-item retry.
* **Survives restarts safely:** Restores loaded clips, trim segments, active workspace, and pending jobs (pending jobs stay paused until you click **Start Queue**—never auto-run on launch). Missing moved/deleted files show an inline warning with **Re-attach / Retry Check**.

---

## Built-In Safety Guardrails

| Problem | How PureCut Handles It |
| :--- | :--- |
| **Accidental overwrites** | Never overwrites files. Auto-appends `_2`, `_3` to suggested or typed names—including post-export renames. |
| **Invalid Windows filenames** | Blocks `< > : " / \ | ? *`, trailing dots/spaces, and reserved names (`CON`, `NUL`, `COM1`, etc.) before export. |
| **Durationless WebM recordings** | Automatically remuxes WebM and missing-duration captures to a temporary MKV before trimming or joining. |
| **Unplayable MKV / HEVC previews** | Creates a temporary preview remux or proxy—**always exports from the original or lossless remux**. |
| **Show in folder reliability** | Uses native Windows Shell reveal (`SHOpenFolderAndSelectItems`) so paths with spaces or commas open the exact file location. |
| **Cancelled or failed exports** | Kills FFmpeg cleanly, deletes half-written output files, and cleans up temp directories on exit. |

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `I` / `O` | Set Trim Start / End |
| `←` / `→` | Seek `-5s` / `+5s` (`Shift` for fine seek) |
| `Ctrl + B` | Toggle Left Sidebar |
| `Ctrl + I` | Toggle Right Inspector |

---

## Download & Install

### 🪟 Microsoft Store (Recommended — Official Signed Build)
Get PureCut directly from the **[Microsoft Store](https://apps.microsoft.com/store/detail/9NTMS5G47HLQ?cid=DevShareMCLPCS)** (**New Year Sale: $0.99**, reg. $3.99, Dec 30, 2026 – Jan 31, 2027 · **7-day free trial**) for one-click installation, Microsoft code-signing (no SmartScreen prompt), and automatic Store updates.

<p>
  <a href="https://apps.microsoft.com/store/detail/9NTMS5G47HLQ?cid=DevShareMCLPCS">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://get.microsoft.com/images/en-us%20light.svg" />
      <source media="(prefers-color-scheme: light)" srcset="https://get.microsoft.com/images/en-us%20dark.svg" />
      <img src="https://get.microsoft.com/images/en-us%20dark.svg" alt="Get PureCut from Microsoft Store" width="220" />
    </picture>
  </a>
</p>

### 🖥️ Windows 10 / 11 Desktop (Free & Open-Source — GitHub Releases)
Same app, completely free and open-source. Grab the latest Windows build from **[GitHub Releases](../../releases/latest)** (includes Minisign-verified auto-update checks for installed builds):

* **`PureCut_0.3.1_x64-setup.exe`** — Standard Windows installer
* **`PureCut_0.3.1_x64_en-US.msi`** — MSI installer
* **`PureCut_0.3.1_x64_portable.exe`** — Standalone single executable (no installation needed)

> **Windows SmartScreen Note:** Unsigned open-source GitHub releases may prompt *"Windows protected your PC"*. Click **More info → Run anyway** to launch — or install the Microsoft-signed **[Microsoft Store edition](https://apps.microsoft.com/store/detail/9NTMS5G47HLQ?cid=DevShareMCLPCS)**.
>
> **FFmpeg & ExifTool Setup:** PureCut does **not** bundle GPLv3 FFmpeg binaries. On first launch, it detects your existing FFmpeg install or offers a one-click, HTTPS + SHA-256 verified download from `gyan.dev` into `%LOCALAPPDATA%\PureCut\tools`. ExifTool (`13.68`) can likewise be auto-detected or installed with SHA-256 verification.

### 🌐 Try Online — Web Version
Open **[https://purecut69.pages.dev/](https://purecut69.pages.dev/)** to try PureCut directly in your browser (Chrome / Edge recommended):
* No installation required — processes clips and images locally on your device (`ffmpeg.wasm` + Web Workers; files are never uploaded).
* **Recommended for quick edits & trying the UI.** For maximum performance and large videos (`1 GB–5 GB+`), use the **Windows Desktop version** above.

### 📱 Android
* **Coming soon!** Native Android support is in development.

---

## Privacy & Support

PureCut runs **100% locally** with zero telemetry, analytics, ads, or accounts. Read the full **[Privacy Policy](PRIVACY.md)**.

PureCut on GitHub and the web is **100% free and open-source**. If it saves you time, you can optionally support development:

* **[SupportKori (@d4rk)](https://www.supportkori.com/d4rk)**
* **[GitHub Sponsors](https://github.com/sponsors/TheNihal)**

---

## Tech Stack & Architecture

* **Desktop App (`Tauri 2`):** Rust backend (`tokio`, `reqwest` + `rustls`, `sha2`, `zip`) managing hidden `ffmpeg`/`ffprobe`/`exiftool` child processes, live `-progress pipe:1` parsing, native Windows Shell reveal, and Windows Mica window effects.
* **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, bundled `Inter` font, `lucide-react` icons, and Web Worker perspective warp (Bicubic / Lanczos-3).
* **Browser Mode (`ffmpeg.wasm`):** Includes a WebAssembly bridge (`@ffmpeg/core-mt`) deployable to static hosts like Cloudflare Pages (`public/_headers` for `COOP`/`COEP`).

---

## Run Locally

### Prerequisites
* **Node.js** `20+`
* **Rust** (`rustup` stable) + **Microsoft C++ Build Tools** (Desktop development with C++ & Windows SDK)
* **WebView2** (pre-installed on Windows 10/11)

### Commands

```bash
# 1. Install dependencies
npm install

# 2. Run the native Windows desktop app (hot-reloads React UI)
npx tauri dev

# 3. Build Windows installer & portable .exe
npx tauri build

# 4. Run frontend unit tests & production build
npm test
npm run build
```

---

<div align="center">

Made by **D4rk** · Released under the **MIT License** *(FFmpeg binaries remain licensed under GPLv3 via [gyan.dev](https://www.gyan.dev/ffmpeg/builds/))*

</div>
