# PureCut — Microsoft Store Technical & Policy Audit

## 1. Existing Repository Architecture Summary
- **Stack**: Tauri v2 (`tauri 2.13`, `tauri-plugin-dialog`, `tauri-plugin-opener`, Rust edition 2021) + React 19 + TypeScript + Vite 8 + Tailwind CSS v4.
- **Entry & Binary**: Single Rust desktop binary (`purecut.exe`) compiling from `src-tauri/src/lib.rs` with frontend assets embedded via `tauri::generate_context!()` (`frontendDist: "../dist"`).
- **External Tools**: PureCut does **not** bundle FFmpeg or ExifTool. On demand, it downloads SHA-256-verified archives over HTTPS (`reqwest` with `rustls-tls`) into `%LOCALAPPDATA%\PureCut\`:
  - FFmpeg (`gyan.dev` essentials zip + `.sha256`)
  - ExifTool 13.68 (`sourceforge.net/projects/exiftool/...` verified against hardcoded `exiftool.org/checksums-13.68.txt` SHA-256)
- **Existing Icon Assets (`src-tauri/icons/`)**: `StoreLogo.png` (50×50), `Square44x44Logo.png` (44×44), `Square150x150Logo.png` (150×150), `Square310x310Logo.png` (310×310), `Square71x71Logo.png`, `Square89x89Logo.png`, `Square107x107Logo.png`, `Square142x142Logo.png`, `Square284x284Logo.png`, `Square30x30Logo.png`, and `public/logo-mark.png` (512×512). `Wide310x150Logo.png` (310×150) is currently absent and must be generated.
- **Existing CI (`.github/workflows/release.yml`)**: Runs `npm test`, `cargo test`, `tauri-apps/tauri-action@v0`, and uploads `setup.exe`, `.msi`, `_portable.exe`, and `SHA256SUMS.txt` to GitHub Releases.

---

## 2. Microsoft Store Packaging Audit

### Tauri v2 Windows Packaging Options
1. **Default `tauri build` (`nsis` / `msi`) → Partner Center `EXE or MSI app`**:
   - Tauri v2 natively builds NSIS (`-setup.exe`) and WiX (`.msi`).
   - **Blocker for Store**: Microsoft Store's `EXE or MSI app` route strictly requires **every PE binary and installer to be Authenticode-signed by a CA in the Microsoft Trusted Root Program** (costing ~\$100–\$300+/yr), self-hosted immutable versioned HTTPS download URLs, and documented silent install exit codes.
2. **MSIX Packaging (`MakeAppx.exe`) → Partner Center `MSIX or PWA app` (Recommended)**:
   - **Free Signing & Hosting**: Microsoft re-signs the MSIX with its own trusted certificate upon certification (**\$0 developer certificate cost**, zero SmartScreen warnings) and hosts the package on Store CDN.
   - **Tauri v2 Compatibility**: `purecut.exe` embeds the entire Vite `dist/` frontend and uses WebView2 (pre-installed on Windows 10/11). Packaging `purecut.exe` + `AppxManifest.xml` + `Assets/` with Windows SDK `MakeAppx.exe` (`x64`) produces a valid `.msix` without changing Tauri's core runtime.
   - **MSIX Runtime Behavior**:
     - `rescap:runFullTrust` capability is required because PureCut is a Win32 Rust desktop app that spawns `ffmpeg.exe`, `ffprobe.exe`, and `exiftool.exe` child processes and writes user-selected exports via `tauri-plugin-dialog`.
     - `%LOCALAPPDATA%\PureCut` automatically redirects into the MSIX package's isolated local cache (`%LOCALAPPDATA%\Packages\<PFN>\LocalCache\Local\PureCut`), so FFmpeg/ExifTool downloads and `settings.json` persist cleanly without admin rights or polluting the host OS.
   - **Manifest Requirements**:
     - `Identity`: `Name`, `Publisher`, `Version="M.m.p.0"` (4-part ending in `.0`), `ProcessorArchitecture="x64"`.
     - `TargetDeviceFamily`: `Windows.Desktop` (`MinVersion="10.0.19041.0"`, `MaxVersionTested="10.0.26100.0"`).
     - `uap:VisualElements`: `Square150x150Logo`, `Square44x44Logo`, `Wide310x150Logo`, `Square310x310Logo` + `Properties/Logo` (`StoreLogo.png`).
     - `Capabilities`: `internetClient` (for optional SHA-256 FFmpeg/ExifTool downloads) + `rescap:runFullTrust`.

---

## 3. Microsoft Store Monetization & Trial Licensing Audit

- **Pricing Model**: **\$3.99 paid app with 7-day free trial** configured in Partner Center (**Pricing and availability**), while GitHub stays 100% free & open-source.
- **Why Win32/Tauri Needs Explicit Store Licensing Integration**:
  - Unlike pure UWP store apps, a `runFullTrust` Win32/Tauri MSIX app is **not** automatically blocked by Windows when a Partner Center 7-day trial expires unless the app queries `Windows.Services.Store.StoreContext`.
  - Under **MSIX Desktop Bridge**, the Rust backend must use `windows::Services::Store::StoreContext`:
    1. Call `StoreContext::GetDefault()`.
    2. Associate the main window `HWND` via `IInitializeWithWindow::Initialize(hwnd)` (needed for `RequestPurchaseAsync` modal Store UI).
    3. Call `GetAppLicenseAsync()` → inspect `StoreAppLicense`:
       - `IsActive() == true && !IsTrial()` → **Full license purchased**.
       - `IsActive() == true && IsTrial()` → **Trial active** (compute remaining days/expiration from `ExpirationDate()`).
       - `IsActive() == false` → **Trial expired / unlicensed** (show non-dismissible Store upgrade prompt calling `GetStoreProductForCurrentAppAsync()` + `RequestPurchaseAsync(&store_id)`).
       - WinRT call fails (e.g., sideloaded without Store association, or temporary Store service/offline error) → **Unavailable** (report clearly without falsely granting a full license and without falsely claiming an expired trial).
  - **Cargo Integration**: `windows = "0.62.2"` is already present in `src-tauri/Cargo.lock` (transitively used by Tauri/wry). Adding it behind an optional Cargo feature `msstore` keeps the GitHub build 100% unaffected and avoids bloating non-Store binaries.

---

## 4. Microsoft Store Policy Compliance Audit (Section 10.8 & Privacy)

- **Policy 10.8 (Financial Transactions)**:
  - External donation/tip links (Buy Me a Coffee, Ko-fi, PayPal, Stripe) inside a Store-distributed binary risk **certification failure** as an external payment bypass.
  - **Solution**: Compile-time `DIST_CHANNEL` (`github` vs `msstore`).
    - `github` build: displays non-intrusive **SupportCard** + subtle Sidebar `"♡ Tip / Support PureCut"` item linking to GitHub Sponsors / Buy Me a Coffee.
    - `msstore` build: omits **all** external donation/tip links and hides the Sidebar tip item. Shows a clean *"Thank you for supporting PureCut!"* card (plus optional Store review button only when `msStoreReview` URI is configured).
- **GitHub Link**: Purely informational open-source repository links (`github.com/TheNihal/PureCut`) are permitted as long as they do not redirect Store users to an external checkout. Keeping the MS Store card focused on Store appreciation/review (and keeping donation links strictly out of the `msstore` build) is the safest posture.
- **Privacy Policy (Policy 10.5)**: Required even for local-first apps. `PRIVACY.md` must accurately state that media/metadata processing is 100% local, zero telemetry/ads/accounts exist, and the only outbound network calls are user-initiated HTTPS + SHA-256-verified downloads of FFmpeg and ExifTool (plus Store licensing checks in the Store build).

---

## 5. Potential Blockers & Partner Center Dependencies
1. **Partner Center Reservation Required**: `AppxManifest.xml` needs your exact `Identity Name` (`<ReservedAppIdentity>`), `Publisher` (`CN=...`), and `PublisherDisplayName` from Microsoft Partner Center before Store submission.
2. **Store Package Testing**: `StoreContext::GetDefault()` / `GetAppLicenseAsync()` only returns live trial/purchase licenses when installed from a Store-associated MSIX (Partner Center sandbox or Store flight). Sideloaded unsigned/unassociated builds return `unavailable` by design.
3. **Local Shell Linker Note**: If building Rust locally without Visual Studio Build Tools in `PATH`, `cargo test` requires Developer PowerShell; CI on `windows-latest` has full MSVC + Windows SDK (`MakeAppx.exe`).

---

## 6. Exact Implementation Sequence
1. Create `src/config/support.ts` (`DIST_CHANNEL` & `SUPPORT_LINKS`).
2. Create `src/components/SupportCard.tsx` and `openExternalUrl()` helper in `src/utils/tauriBridge.ts`.
3. Integrate `SupportCard` into `src/components/SettingsSheet.tsx` and add the `github`-only Sidebar support item in `src/components/Sidebar.tsx` + `src/App.tsx`.
4. Generate missing MSIX assets (`src-tauri/msix/Assets/` including `Wide310x150Logo.png`) from PureCut's icon and author `src-tauri/msix/AppxManifest.xml`.
5. Create `PRIVACY.md` and update `README.md`.
6. Update `.github/workflows/release.yml` to preserve GitHub releases and add an independent `build-msix` job (`VITE_DIST_CHANNEL=msstore`, `--features msstore`, `MakeAppx.exe` → `PureCut_<version>_x64.msix` artifact).
7. Implement Store licensing (`src-tauri/src/store_license.rs` gated by `#[cfg(all(target_os = "windows", feature = "msstore"))]` + frontend license banner/overlay for `msstore` builds).
8. Build & test both `github` and `msstore` channels, verify manifest & PNG dimensions, and write `docs/IMPLEMENTATION_REPORT.md`.
