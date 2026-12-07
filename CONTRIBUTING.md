# Contributing to PureCut

Thank you for your interest in contributing to **PureCut by D4rk**!

## Prerequisites
* **Node.js** `20+`
* **Rust** (`rustup` stable) + **Microsoft C++ Build Tools** (Desktop development with C++ & Windows SDK)
* **WebView2** (pre-installed on Windows 10/11)

## Local Setup
```bash
git clone https://github.com/TheNihal/PureCut.git
cd PureCut
npm install
npx tauri dev
```

On first launch, PureCut will detect an existing FFmpeg install or offer a one-click SHA-256-verified download from `gyan.dev` into `%LOCALAPPDATA%\VideoTool\ffmpeg\bin`.

## Running Tests
Before opening a pull request, verify both the frontend and Rust test suites pass:
```bash
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

## Project Layout
* `src/components/` — React UI workspaces (`TrimView`, `ConvertView`, `JoinView`, `ToolsView`, `InspectorPanel`, `Sidebar`, `TitleBar`, `SettingsSheet`)
* `src/utils/media.ts` — Filename validation, codec copy rules, join checks, and multi-segment trim math
* `src/utils/tauriBridge.ts` — Typed frontend/backend command bridge
* `src-tauri/src/` — Rust backend (`ffmpeg.rs`, `runner.rs`, `trim.rs`, `join.rs`, `tools.rs`, `settings.rs`)

## Pull Request Guidelines
* Keep commits focused and descriptive.
* Never overwrite user files or bypass Windows filename safety checks.
* Preserve Light/Dark/System theme parity and reduced-motion support.
