<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="public/logo-light.png" />
  <img alt="PureCut by D4rk" src="public/logo-light.png" width="420" />
</picture>

### **Cut. Join. Convert. Without compromise.**
*Precision video editing without re-encoding — built for speed, screen recordings, and everyday clips.*

<p>
  <img src="https://img.shields.io/badge/Tauri-2.0-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/Rust-Backend-DEA584?style=flat-square&logo=rust&logoColor=black" alt="Rust" />
  <img src="https://img.shields.io/badge/FFmpeg-Powered-007808?style=flat-square&logo=ffmpeg&logoColor=white" alt="FFmpeg" />
  <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square&logo=windows&logoColor=white" alt="Windows 10/11" />
  <img src="https://img.shields.io/badge/Browser-ffmpeg.wasm-654FF0?style=flat-square&logo=webassembly&logoColor=white" alt="ffmpeg.wasm" />
  <img src="https://img.shields.io/badge/Android-Coming%20Soon-3DDC84?style=flat-square&logo=android&logoColor=black" alt="Android Coming Soon" />
  <a href="https://github.com/TheNihal/PureCut/actions/workflows/release.yml"><img src="https://github.com/TheNihal/PureCut/actions/workflows/release.yml/badge.svg?style=flat-square" alt="Release Windows Build" /></a>
</p>

<p>
  <a href="https://purecut69.pages.dev/">
    <img src="https://img.shields.io/badge/Try%20Live%20Web%20Version-purecut69.pages.dev-654FF0?style=for-the-badge&logo=cloudflarepages&logoColor=white" alt="Try PureCut Web Version at purecut69.pages.dev" />
  </a>
  &nbsp;
  <a href="../../releases/latest">
    <img src="https://img.shields.io/badge/Download%20Windows%20Desktop-Recommended-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Download Windows Desktop" />
  </a>
</p>

<p>
  <a href="https://purecut69.pages.dev/"><strong>Try Web App</strong></a> •
  <a href="#why-purecut">Why PureCut</a> •
  <a href="#screenshots">Screenshots</a> •
  <a href="#four-focused-workspaces">Workspaces</a> •
  <a href="#built-in-safety-guardrails">Safety Guardrails</a> •
  <a href="#download--install">Download</a> •
  <a href="#run-locally">Run Locally</a>
</p>

</div>

> **🌐 Try PureCut directly in your browser:** **[https://purecut69.pages.dev/](https://purecut69.pages.dev/)**
> Zero install & zero file uploads — everything runs locally in your browser via `ffmpeg.wasm` so you can test the interface and edit clips right away.
>
> ⚡ **Performance Note:** The **Windows Desktop version** is recommended for maximum speed and huge files (`1 GB–5 GB+`), as native 64-bit FFmpeg avoids browser WebAssembly memory limits.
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

Most video editors make you create a project, wait for timelines to render, and **re-encode every pixel** just to trim 20 seconds off a screen recording or stitch two clips together.

**PureCut** flips that workflow:

* **Lossless by default:** Copies raw video and audio streams directly in seconds—**zero quality loss**, **zero generation decay**.
* **Calm, macOS-inspired Windows UI:** Translucent Windows **Mica** sidebar, left traffic-light controls, Light / Dark / System themes, and collapsible panes (`Ctrl+B`, `Ctrl+I`).
* **Smart guardrails built in:** Automatically rescues durationless WebM screen recordings, fixes odd dimensions on H.264 exports, checks stream compatibility before joining, and **never overwrites** an existing file.
* **Zero-config FFmpeg setup:** Detects existing installs (`winget`, Scoop, Chocolatey, `PATH`, `C:\ffmpeg\bin`) or safely downloads SHA-256-verified FFmpeg into `%LOCALAPPDATA%`—no admin rights, no `PATH` edits.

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

---

## Four Focused Workspaces

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>✂️ Trim & Multi-Cut</h3>
      <ul>
        <li><strong>Single & multi-segment cuts:</strong> Cut out unwanted middle sections with clear green/red timeline segments and automatic gap skipping during playback.</li>
        <li><strong>Keyframe-aware lossless cutting:</strong> Displays keyframe ticks and shows the exact keyframe where a lossless cut starts—or switch to frame-accurate re-encode.</li>
        <li><strong>Precision tools:</strong> Audio waveform overlay, cursor wheel zoom, frame-by-frame stepping, playback speed, undo/redo, and <strong>Save Current Frame</strong>.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🔄 Convert & Remux</h3>
      <ul>
        <li><strong>Multi-file batch queue:</strong> Drop multiple videos and auto-probe codecs with <code>ffprobe</code>.</li>
        <li><strong>Smart container checks:</strong> Warns upfront when a codec can't be stream-copied into MP4, MOV, WebM, or MP3.</li>
        <li><strong>Batch pattern renaming:</strong> Edit individual filenames or apply patterns like <code>{name}_{n}</code> with live path previews.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔗 Join Clips</h3>
      <ul>
        <li><strong>Drag-to-reorder cards:</strong> Arrange clips visually top-to-bottom.</li>
        <li><strong>Stream compatibility matrix:</strong> Inspects video codec, profile, resolution, pixel format, sample rate, channels, and track layout.</li>
        <li><strong>Lossless concat or guided re-encode:</strong> Joins instantly when clips match, or shows exact mismatches and asks before re-encoding.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🧰 Tools</h3>
      <ul>
        <li><strong>Compress:</strong> Simple presets (<em>High</em>, <em>Balanced</em>, <em>Small</em>) and <strong>Target File Size</strong>.</li>
        <li><strong>Cover & Opening Image:</strong> Attach a lossless cover thumbnail or prepend an opening image frame.</li>
        <li><strong>Everyday utilities:</strong> Extract/remove audio, export clips as <strong>GIF</strong>, speed up / slow down, and one-click <strong>metadata privacy strip</strong>.</li>
      </ul>
    </td>
  </tr>
</table>

---

## Built-In Safety Guardrails

| Problem | How PureCut Handles It |
| :--- | :--- |
| **Accidental overwrites** | Never overwrites files. Auto-appends `_2`, `_3` to suggested or typed names—including post-export renames. |
| **Invalid Windows filenames** | Blocks `< > : " / \ | ? *`, trailing dots/spaces, and reserved names (`CON`, `NUL`, `COM1`, etc.) before export. |
| **Durationless WebM recordings** | Automatically remuxes WebM and missing-duration captures to a temporary MKV before trimming or joining. |
| **Unplayable MKV / HEVC previews** | Creates a temporary preview remux or low-res proxy—**always exports from the original or lossless remux**. |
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

### 🌐 Try Online — Web Version
Open **[https://purecut69.pages.dev/](https://purecut69.pages.dev/)** (`web-wasm` branch) to try the full PureCut interface directly in your browser (Chrome / Edge recommended):
* No installation required — processes clips locally on your device using `ffmpeg.wasm` (files are never uploaded to a server).
* **Recommended for quick edits & trying the UI.** For maximum performance and huge videos (`1 GB–5 GB+`), use the **Windows Desktop version** below.

### 🖥️ Windows 10 / 11 Desktop (Recommended for Max Performance & Huge Files)
Grab the latest Windows build from **[GitHub Releases](../../releases/latest)**:

* **`PureCut_<version>_x64-setup.exe`** — Standard Windows installer
* **`PureCut_<version>_x64_en-US.msi`** — MSI installer
* **`PureCut_<version>_x64_portable.exe`** — Standalone single executable (no installation needed)

> **Windows SmartScreen Note:** Early unsigned open-source releases may prompt *"Windows protected your PC"*. Click **More info → Run anyway** to launch.
>
> **FFmpeg & ExifTool Setup:** PureCut does **not** bundle GPLv3 FFmpeg binaries. On first launch, it either detects your existing FFmpeg install or offers a one-click, HTTPS + SHA-256 verified download from `gyan.dev` into `%LOCALAPPDATA%\PureCut\tools`. ExifTool (`13.68`) can likewise be auto-detected or installed with SHA-256 verification.

### 🪟 Microsoft Store (Planned)
An independently packaged **Microsoft Store edition** (\$2.99–\$3.99 with a **7-day free trial**) is currently in preparation to offer one-click Store installation, Microsoft code-signing (no SmartScreen prompt), and automatic Store updates. The GitHub releases above will always remain free and open-source.

### 📱 Android
* **Coming soon!** Native Android support is in development.

---

## Support PureCut

PureCut on GitHub and the web is **100% free and open-source**. If it saves you time, you can optionally support its development:

* **[SupportKori (@d4rk)](https://www.supportkori.com/d4rk)**
* **[GitHub Sponsors](https://github.com/sponsors/TheNihal)**

---

## Tech Stack & Architecture

* **Desktop App (`Tauri 2`):** Rust backend (`tokio`, `reqwest` + `rustls`, `sha2`, `zip`) managing hidden `ffmpeg`/`ffprobe` child processes, live `-progress pipe:1` parsing, and Windows Mica window effects.
* **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, bundled `Inter` font, and `lucide-react` icons.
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
