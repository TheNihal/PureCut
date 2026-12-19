#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgPath = path.join(root, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));

const cliVer = process.argv[2]?.trim().replace(/^v/i, "");
const version = cliVer || pkg.version;

if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`Invalid semver version "${version}". Expected M.m.p (e.g. 0.2.2).`);
  process.exit(1);
}

let changed = [];

function writeIfChanged(relPath, nextContent) {
  const full = path.join(root, relPath);
  const prev = fs.existsSync(full) ? fs.readFileSync(full, "utf8") : "";
  if (prev !== nextContent) {
    fs.writeFileSync(full, nextContent, "utf8");
    changed.push(relPath);
  }
}

// 1. package.json (single source of truth)
if (pkg.version !== version) {
  pkg.version = version;
  writeIfChanged("package.json", JSON.stringify(pkg, null, 4) + "\n");
}

// 2. package-lock.json
const lockPath = path.join(root, "package-lock.json");
if (fs.existsSync(lockPath)) {
  const rawLock = fs.readFileSync(lockPath, "utf8");
  const lock = JSON.parse(rawLock);
  let lockUpdated = false;
  if (lock.version !== version) {
    lock.version = version;
    lockUpdated = true;
  }
  if (lock.packages?.[""] && lock.packages[""].version !== version) {
    lock.packages[""].version = version;
    lockUpdated = true;
  }
  if (lockUpdated) {
    writeIfChanged("package-lock.json", JSON.stringify(lock, null, 4) + "\n");
  }
}

// 3. src-tauri/tauri.conf.json
const tauriConfPath = path.join(root, "src-tauri/tauri.conf.json");
const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf8"));
if (tauriConf.version !== version) {
  tauriConf.version = version;
  writeIfChanged("src-tauri/tauri.conf.json", JSON.stringify(tauriConf, null, 2) + "\n");
}

// 4. src-tauri/Cargo.toml
const cargoTomlPath = path.join(root, "src-tauri/Cargo.toml");
const cargoToml = fs.readFileSync(cargoTomlPath, "utf8");
const nextCargoToml = cargoToml.replace(
  /^(version\s*=\s*")[^"]+(")/m,
  `$1${version}$2`,
);
writeIfChanged("src-tauri/Cargo.toml", nextCargoToml);

// 5. src-tauri/Cargo.lock (purecut package entry)
const cargoLockPath = path.join(root, "src-tauri/Cargo.lock");
if (fs.existsSync(cargoLockPath)) {
  const cargoLock = fs.readFileSync(cargoLockPath, "utf8");
  const nextCargoLock = cargoLock.replace(
    /(\[\[package\]\]\r?\nname = "purecut"\r?\nversion = ")[^"]+(")/,
    `$1${version}$2`,
  );
  writeIfChanged("src-tauri/Cargo.lock", nextCargoLock);
}

// 6. src-tauri/msix/AppxManifest.xml (4-part M.m.p.0)
const manifestPath = path.join(root, "src-tauri/msix/AppxManifest.xml");
const manifest = fs.readFileSync(manifestPath, "utf8");
const nextManifest = manifest.replace(
  /(<Identity\b[^>]*?\bVersion=")[^"]+(")/,
  `$1${version}.0$2`,
);
writeIfChanged("src-tauri/msix/AppxManifest.xml", nextManifest);

// 7. src/config/version.ts
writeIfChanged(
  "src/config/version.ts",
  `// Auto-synced from package.json by scripts/sync-version.mjs\nexport const APP_VERSION = "${version}";\n`,
);

if (changed.length > 0) {
  console.log(`Synced version ${version} -> ${changed.join(", ")}`);
} else {
  console.log(`Version ${version} already synced.`);
}
