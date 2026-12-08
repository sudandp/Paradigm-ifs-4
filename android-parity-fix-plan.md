# Plan: Android App Behaving Differently from Windows/Web

**Date:** 2026-12-07 · **Version:** 29.8.0 (build 209)

## Findings (from the 2026-12-07 build + `npx cap sync android`)

| # | Finding | Evidence | Impact on Android |
|---|---------|----------|-------------------|
| 1 | Old builds never get cleaned | `vite.config.ts` → `build.emptyOutDir: false` (added in `bc33c991`, 2026-11-21) | `dist/` is **904 MB / 9,838 files**: ~90 old copies of `index-*.js`, 36 old copies of `ClientAttendanceDashboard-*.js` and more. `cap sync` copies all of them into `android/app/src/main/assets/public` and the APK. |
| 2 | The PWA service worker also runs inside the Android WebView | `dist/index.html` always loads `/registerSW.js` (vite-plugin-pwa, `registerType: 'autoUpdate'`), with no native-platform check | On the phone the WebView serves pages and JS from the service worker's cache, not the files bundled in the APK, so users can keep seeing old screens after an update. |
| 3 | The service worker tries to cache all 9,904 files (874 MB) | Workbox output: `precache 9904 entries (873786.29 KiB)`, because `globPatterns` matches every old file from #1 | The first launch downloads and caches hundreds of MB. It is slow, uses a lot of storage and data, and can fail partway. Then you get a mix of old and new code: blank screens, missing menu items, features that don't match web. |
| 4 | Cleanup on upgrade gets undone | `services/appUpgradeManager.ts` clears CacheStorage and unregisters service workers on upgrade, but `registerSW.js` registers a new one on the next page load | The fix for stale caches only lasts until the app reloads. |

**Why Windows/web looks fine:** a desktop browser always gets the newest `index.html` and `sw.js` from the server and updates on its own. On Android the bundle is local and the service worker sits between it and the app. That is where the two versions drift apart.

## Fix Plan

### Step 1: Don't register the PWA service worker in the native app (main fix)
- In `vite.config.ts`, set `VitePWA({ injectRegister: null, ... })`.
- Register it manually in `index.tsx`, only on web:
  ```ts
  import { Capacitor } from '@capacitor/core';
  if (!Capacitor.isNativePlatform()) {
    import('virtual:pwa-register').then(({ registerSW }) => registerSW({ immediate: true }));
  }
  ```
- On native, unregister any leftover PWA service worker once at startup and delete its `workbox-*` caches. Keep `firebase-messaging-sw.js` untouched, because push uses native FCM on Android.

### Step 2: Stop shipping old builds in the APK
- Keep `emptyOutDir: false` for web deploys, if it was added so open browser tabs can still load old chunks.
- Add a separate clean build for Android: `scripts/clean-dist.js` (deletes `dist/`), then `vite build`, then `cap sync`. Use it in `build:apk`, `build:aab` and `build:android:sync`.
- Expected result: `dist/` and the APK assets drop from about 905 MB to roughly 80–100 MB.

### Step 3: Narrow what the service worker precaches (web)
- Exclude the large on-demand bundles (`assistStore-*`, `tesseract/**`, `models/**`, `assist/**`) with `globIgnores` and load them through runtime caching instead.

### Step 4: Check the OTA updater (`@capgo/capacitor-updater`)
- `notifyAppReady()` is called, but no update channel or source is configured. Confirm the phone isn't running an old OTA bundle in place of the one inside the APK. On a test device, call `CapacitorUpdater.current()` and check it reports `builtin`.

### Step 5: Rebuild and verify on a device
1. `npm run build:apk` (clean build)
2. `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`
3. Open Chrome at `chrome://inspect`, then Application → Service Workers. On native there should be no PWA service worker.
4. Compare with Windows: sidebar (dual-tier), PreUpload onboarding, verification dashboard, Excel/PDF downloads, Google sign-in.
5. Test upgrading from the Play Store 29.7.0 build to the new one. The old cache should be gone and the new UI should show.

## Risk / Rollback
- Steps 1–2 change only how the app is built and how the service worker registers. No app logic changes. To roll back, revert `vite.config.ts` and `index.tsx`.
- Users already on 29.7.0 still have the old service worker. The new build's unregister-on-native code (Step 1) clears it on first launch.
