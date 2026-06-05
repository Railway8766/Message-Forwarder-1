---
name: Playwright Chromium on NixOS
description: Bundled Playwright headless shell is missing system libs on NixOS/Replit; fix is to use system chromium via executablePath.
---

## Problem
`chrome-headless-shell: error while loading shared libraries: libglib-2.0.so.0: cannot open shared object file: No such file or directory`

20 missing libraries: libglib, libX11, libXcomposite, libnspr, libnss, libatk, libdbus, libgbm, libxkbcommon, libasound, etc.

## Fix
1. Install system chromium via nix: `installSystemDependencies({ packages: ["chromium"] })`
2. Resolve path: `execSync("which chromium").trim()` → `/nix/store/.../bin/chromium`
3. Pass to Playwright: `chromium.launch({ executablePath: CHROMIUM_PATH, ... })`

**Why:** NixOS doesn't expose system libs to the bundled Playwright binary. The Nix `chromium` package has all deps resolved via Nix closures.

**How to apply:** Any time Playwright fails with shared library errors on Replit/NixOS, install system `chromium` and use `executablePath`.
