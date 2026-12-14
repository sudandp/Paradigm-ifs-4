# Google Play Console Release Guide (Option A: Android Studio Wizard)

This document provides the standard operating procedure for preparing, signing, and uploading production release updates of the **Paradigm IFS** mobile app to the Google Play Console.

---

## Overview of the Workflow

```
┌───────────────────────────────────────────────┐
│ 1. Terminal (Antigravity / VS Code)           │
│    Run: npm run build:android:sync            │
│    • Bumps versionCode & versionName          │
│    • Builds production Vite bundle            │
│    • Syncs assets to android/app/...          │
└───────────────────────┬───────────────────────┘
                        │
                        ▼
┌───────────────────────────────────────────────┐
│ 2. Android Studio (Signing Wizard)            │
│    Run: npx cap open android                  │
│    • Build > Generate Signed Bundle / APK...  │
│    • Select Android App Bundle (.aab)         │
│    • Sign with Release Keystore (.jks)        │
└───────────────────────┬───────────────────────┘
                        │
                        ▼
┌───────────────────────────────────────────────┐
│ 3. Google Play Console                        │
│    Upload: android/app/release/app-release.aab│
│    • Publish release to production / testing  │
│    • Client automatically cleans stale cache  │
└───────────────────────────────────────────────┘
```

---

## Before You Build: Checklist

Go through this list on any machine (Windows PC or MacBook) before running a release build.

1. **Pull the latest code** onto `main`, so this machine includes everything pushed from the other one:
   ```bash
   git checkout main
   git pull --ff-only
   ```
   If the work was pushed to a feature branch, merge it into `main` first.
2. **Install dependencies.** Do this whenever `package.json` changed in the pull:
   ```bash
   npm install
   ```
3. **Use Java 21.** The Android project compiles with Java 21 (`android/app/build.gradle`). An older JDK, such as 17, fails the build. Android Studio ships with Java 21:
   - Windows (PowerShell): `$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"`
   - macOS: `export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"`
4. **Have the release keystore** (`paradigm-ifs-release.jks`). It must be the same upload key that Play Console already knows, or the upload is rejected. The keystore is not in git; copy it between machines yourself and never commit it.
   - With the Android Studio wizard (Step 3 below), you choose the file and enter the passwords there.
   - With the command-line build (`npm run build:aab`), set these variables in the same terminal first:
     ```powershell
     $env:KEYSTORE_PATH     = "C:\path\to\paradigm-ifs-release.jks"
     $env:KEYSTORE_PASSWORD = "..."
     $env:KEY_ALIAS         = "paradigm"
     $env:KEY_PASSWORD      = "..."
     ```
     The build then writes the signed bundle to `android/app/build/outputs/bundle/release/app-release.aab`.
5. **Have NDK `28.2.13676358` installed** (Android Studio → SDK Manager → SDK Tools → NDK (Side by side)). The release build uses it to put native debug symbols into the `.aab`, which clears Play Console's "you've not uploaded debug symbols" warning (`ndk { debugSymbolLevel 'FULL' }` in `android/app/build.gradle`). If you change the NDK version, update `ndkVersion` there to match.
6. **Apply new Supabase migrations** (`supabase/migrations/`) to the production database before you publish. The new app version may call tables and functions that only those migrations create.
7. **Commit the version bump after the build.** The build changes `package.json`, `android/app/build.gradle`, `src/config/appVersion.ts`, `src/config/releaseNotes.ts` and `public/version.json`. Commit and push these, or the other machine will reuse the same `versionCode`, and Play Console rejects a duplicate version code.

---

## Step 1: Prepare & Sync the Code (Terminal)

Open your terminal in the project root and execute:

```bash
npm run build:android:sync
```

### What this automatically handles:
1. **Auto-Version Bump**:
   - `android/app/build.gradle`: Increments `versionCode` and `versionName`.
   - `src/config/appVersion.ts`: Updates `APP_VERSION` and `APP_BUILD_NUMBER`.
   - `package.json` & `public/version.json`: Keeps version identifiers unified.
2. **Production Bundle**:
   - Compiles optimized JavaScript, CSS, and assets via Vite.
3. **Capacitor Sync**:
   - Copies the compiled web bundle to `android/app/src/main/assets/public`.

---

## Step 2: Open Android Studio

From your terminal, run:

```bash
npx cap open android
```

*(Alternatively, open Android Studio manually and open the `android` folder in this repository).*

---

## Step 3: Generate the Signed App Bundle (.aab)

Inside Android Studio:

1. In the top application menu bar, go to:
   **Build** $\rightarrow$ **Generate Signed Bundle / APK...**
2. Choose **Android App Bundle** and click **Next**.
3. Fill in your release keystore credentials:
   - **Key store path**: Click *Choose existing...* and select your `.jks` file.
   - **Key store password**: Enter your keystore password.
   - **Key alias**: Select your key alias (e.g., `paradigm`).
   - **Key password**: Enter your key password.
   - Check ☑ **Remember passwords** (recommended for future releases).
4. Click **Next**.
5. Select destination build variant: **release**.
6. Ensure **V1 (Jar Signature)** and/or **V2 (Full APK Signature)** are checked if prompted.
7. Click **Create** (or **Finish**).

---

## Step 4: Upload to Google Play Console

1. When the build completes, Android Studio displays a notification:
   > *"App bundle(s) generated successfully for module 'app' with 1 build variant: [release]"*
2. Click **locate** in the notification to reveal `app-release.aab` in File Explorer:
   ```
   android/app/release/app-release.aab
   ```
3. Open [Google Play Console](https://play.google.com/console).
4. Navigate to your app: **Paradigm IFS**.
5. In the left navigation, choose your release track:
   - **Production** (for live users), or
   - **Testing** $\rightarrow$ **Internal testing** (for internal QA).
6. Click **Create new release**.
7. Drag and drop the `app-release.aab` file into the upload zone.
8. Enter release notes (these were auto-generated in `src/config/releaseNotes.ts`).
9. Click **Next** $\rightarrow$ **Save and publish**.

---

## Dependency Notes

### `@capacitor/assets` removed (2026-12-14)

`npm install` reported 4 moderate vulnerabilities, all from one chain: `@capacitor/assets` → `node-html-parser` → `css-select` → `css-what`. The fix is in `css-what` 8.1.0, but even the newest `@capacitor/assets` (4.0.0) still uses the old version, so upgrading would not help.

`@capacitor/assets` is a development tool that generates app icons and splash screens. No build script and no app code uses it, and it was never part of the AAB. It has been removed from `devDependencies`, and `npm audit` now reports 0 vulnerabilities.

The generated icons and splash screens are already in `android/` and `ios/`. To regenerate them after a logo change, run the tool on demand without reinstalling it:

```bash
npx @capacitor/assets generate
```

Do not run `npm audit fix --force` for this kind of warning. When no proper fix exists, it can downgrade or break packages.

---

## Why This Eliminates Stale Cache Issues on User Devices

1. **Automatic Version Detection**:
   When users download the update from the Google Play Store, the native app detects that the installed `versionCode` is greater than the previously recorded version code.
2. **Selective Auto-Purge (`services/appUpgradeManager.ts`)**:
   On the very first launch after the update, the app executes `executeSafeCacheClearance()`:
   - Purges stale `paradigm_cache_*` keys (`organizations`, `users`, `site_responsibility_matrix`, etc.).
   - Unregisters old Service Workers and wipes `CacheStorage` (`supabase-api-cache`).
   - Resets outdated punch states while **preserving login credentials, session tokens, and offline mutation queues**.
3. **Instant Fresh Data**:
   The app immediately connects with clean memory, so users never see blank screens or stale data.

