# Privacy Policy — PureCut

**Effective Date:** December 17, 2026  
**Developer:** D4rk ([GitHub Repository](https://github.com/TheNihal/PureCut))

PureCut is designed with a local-first architecture. Your media files and documents stay on your computer.

---

## 1. Local On-Device Processing
- All video trimming, converting, remuxing, joining, rotating/cropping, compression, thumbnail creation, image editing (crop & resize, polygon cutout, perspective straighten, passport/ID, print sheets, batch processing), and metadata inspection/removal happen **100% locally** on your device using FFmpeg, ExifTool, and local browser/WebView workers.
- PureCut **never uploads, transmits, or shares** your videos, audio, images, PDFs, documents, or filenames to any developer server or third-party cloud service.

## 2. No Telemetry, Analytics, Advertising, or Accounts
- PureCut contains **no telemetry**, **no usage analytics**, **no crash reporting**, **no advertising SDKs**, and **no user accounts**.
- Preferences (theme, window size/position, default output folder, recent local file paths, and local tool paths) are stored strictly on your device in `%LOCALAPPDATA%\PureCut\settings.json`.

## 3. Outbound Network Connections
PureCut only makes network requests in the following explicit, limited situations:

1. **Optional One-Click FFmpeg Download (User-Initiated):**  
   If FFmpeg is not already installed on your system, you may choose to download the official Windows build over HTTPS from `gyan.dev` (`https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip`) along with its `.sha256` checksum, verified locally via SHA-256 before extraction.
2. **Optional One-Click ExifTool Download (User-Initiated):**  
   In Metadata Remover or Settings, you may choose to download ExifTool `13.68` over HTTPS (`https://sourceforge.net/projects/exiftool/files/exiftool-13.68_64.zip/download`), verified locally against the pinned official `exiftool.org` SHA-256 checksum before extraction.
3. **Optional Daily App Update Check (GitHub Desktop Edition Only):**  
   In the GitHub desktop edition, PureCut checks GitHub Releases (`https://github.com/TheNihal/PureCut/releases/latest/download/latest.json` or `https://api.github.com/repos/TheNihal/PureCut/releases/latest`) once every 24 hours (unless disabled in Settings) to see if a newer release is available. Signed updates are verified locally with a cryptographic Minisign public key before installation. No user files, analytics, or personal identifiers are sent. The Microsoft Store edition does not include this updater and receives updates solely through Microsoft Store.
4. **Microsoft Store Edition Licensing & Store Links (Store Builds Only):**  
   When distributed through the Microsoft Store, PureCut checks `Windows.Services.Store.StoreContext` on your device solely to verify your Store trial or purchase entitlement, and omits external third-party donation widgets. Store review or product links open via Windows Store protocol handlers (`ms-windows-store://`).
5. **Support Links & Embedded SupportKori Widget (GitHub & Web Editions Only):**  
   Clicking **Support PureCut** in the GitHub Desktop or Web editions opens the SupportKori widget frame (`https://supportkori.com/widget/d4rk`) only when explicitly opened by you. No third-party tracking scripts are loaded at startup. Other documentation or release links open in your system web browser.

## 4. Children's Privacy
PureCut does not collect personal information from anyone, including children under the age of 13.

## 5. Contact & Source Code
PureCut is open-source. You can inspect the complete source code or report privacy questions via GitHub Issues:  
https://github.com/TheNihal/PureCut
