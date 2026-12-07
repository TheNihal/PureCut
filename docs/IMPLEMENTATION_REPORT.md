# PureCut — Implementation & Verification Report

## 1. Files Created
- [src-tauri/src/store_license.rs](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src-tauri/src/store_license.rs) — Async WinRT `StoreContext` (`GetDefault`, `IInitializeWithWindow`, `RoInitialize`, `GetAppLicenseAsync`, `RequestPurchaseAsync` for `9NTMS5G47HLQ`) with UI-thread dispatch (`run_on_main_thread`), safe `"unverified"` offline fallback, and unit tests.
- [src/components/FloatingSupportWidget.tsx](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src/components/FloatingSupportWidget.tsx) — Persistent `#FFDD00` **Support PureCut** pill docked above `Tip / Support PureCut` in expanded Sidebar (or round icon-only button when collapsed/hidden) for GitHub Desktop & Web builds; opens SupportKori's `350×550` `<iframe>` widget (`https://supportkori.com/widget/d4rk`) directly with `Close ×` + `Browser ↗` fallback and 360° birthday-cracker burst; excluded from Microsoft Store builds.
- [src/utils/updater.ts](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src/utils/updater.ts) — 24-hour GitHub Desktop auto-update scheduler, Minisign-verified `check()` / `download()` / `install()` + `relaunch()` flow, and portable fallback checker.
- [src/utils/updater.test.ts](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src/utils/updater.test.ts) — Unit tests for semantic version comparison and 24-hour update interval logic.
- [src-tauri/tauri.msstore.conf.json](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src-tauri/tauri.msstore.conf.json) — Config overlay ensuring MSIX Store builds exclude updater capabilities, updater config, and updater artifacts.
- `src-tauri/msix/AppxManifest.xml` & `src-tauri/msix/Assets/` — Store MSIX manifest bound to Partner Center identity `D4rkki113r.551085D87CED1` (`PureCut by D4rk`, Store ID `9NTMS5G47HLQ`).
- [PRIVACY.md](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/PRIVACY.md) — Updated privacy policy documenting optional daily GitHub release checks and external browser support links.

## 2. Store Trial & Licensing Behavior
- **Paid Store Edition with 7-Day Free Trial:** `msstore` builds check `StoreContext` asynchronously on startup. Active 7-day trials display a **`Trial (Xd left) · Buy`** pill in `TitleBar` and Settings; `expired` trials show a clean **`Your Free Trial Has Ended`** upgrade screen with **Buy Full Version** and **Check License Again**; temporary offline/API failures resolve as `unverified` (`isActive: true`) so paying owners are never falsely locked out.

## 3. Files Modified
- [src/config/support.ts](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src/config/support.ts) & [src/config/support.test.ts](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src/config/support.test.ts) — Centralized SupportKori (`https://www.supportkori.com/d4rk`), GitHub Sponsors, disabled `CRYPTO_WALLETS` placeholder, and `msstore` review URI.
- [src/components/SupportCard.tsx](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src/components/SupportCard.tsx) — Updated Settings support card with SupportKori, GitHub Sponsors, voluntary disclosure, and MS Store review button.
- [src/components/TitleBar.tsx](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src/components/TitleBar.tsx) — Added compact top-bar update pill (GitHub) and Store trial/purchase pill (Microsoft Store).
- [src/components/SettingsSheet.tsx](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src/components/SettingsSheet.tsx) — Added **App Updates** section (`Check Now`, 24-hour daily auto-check toggle ON by default, background auto-download toggle OFF by default, last-checked display, portable vs installed status) and passed Store trial props to `SupportCard`.
- [src/components/MetadataRemoverView.tsx](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src/components/MetadataRemoverView.tsx) — Added `onBusyChange` callback so updater installation/relaunch defers during active metadata inspection/cleaning or ExifTool installation.
- [src/types/video.ts](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src/types/video.ts), [src/utils/tauriBridge.ts](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src/utils/tauriBridge.ts), & [src/App.tsx](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src/App.tsx) — Wired updater state & FFmpeg-safe deferred install, Store trial license state & expired lock screen, and `<FloatingSupportWidget />`.
- [src-tauri/Cargo.toml](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src-tauri/Cargo.toml), [src-tauri/src/settings.rs](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src-tauri/src/settings.rs), [src-tauri/src/lib.rs](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src-tauri/src/lib.rs), [src-tauri/tauri.conf.json](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src-tauri/tauri.conf.json), & [src-tauri/capabilities/default.json](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src-tauri/capabilities/default.json) — Added feature-gated `updater` & `msstore` Cargo features, async Store license commands, `ms-windows-store://pdp/*` & `review/*` URL permissions, Minisign pubkey, and `currentUser` NSIS + `passive` updater settings.
- [.github/workflows/release.yml](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/.github/workflows/release.yml) & [README.md](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/README.md) — Configured signed `latest.json` CI hook (`TAURI_SIGNING_PRIVATE_KEY`), isolated `build-msix` with `--no-default-features --features msstore`, and updated Store pricing/support notes.

## 4. Microsoft Store Distribution & Policy Separation
- **Paid Store Edition (\$2.99–\$3.99 + 7-Day Free Trial):** `msstore` builds disable the floating SupportKori widget, omit `GitHub Sponsors` / `SupportKori` links, keep strict no-iframe CSP, and use Microsoft Store ownership/trial + automatic Store updates. Settings displays *"Thank you for supporting PureCut!"* + **Rate on Microsoft Store** (and **Buy Full Version** when trial is active/expired).
- **GitHub Desktop & Web Security:** No remote executable `<script src="https://www.supportkori.com/widget.js">` is injected; GitHub builds allow only `frame-src https://supportkori.com https://www.supportkori.com` in [tauri.conf.json](file:///C:/Users/boka420/Desktop/Projects/Other_Projects/PureCut/src-tauri/tauri.conf.json) while keeping `default-src 'self'` strict, and host GitHub Sponsors + future Crypto in Settings `SupportCard`.

## 5. Recommended Microsoft Store Listing Snippet
> Prefer the free open-source edition of PureCut? Download it directly from our official GitHub repository:
>
> https://github.com/TheNihal/PureCut
>
> The GitHub edition is independently distributed through GitHub Releases.

## 6. Remaining Manual Setup
1. **Partner Center Configuration:** Set base price (**\$2.99–\$3.99**), set **Free trial → 7 days**, set Privacy Policy URL to `https://github.com/TheNihal/PureCut/blob/main/PRIVACY.md`, upload `PureCut_0.2.0_x64.msix`, verify trial/purchase in a Store flight, and submit.
