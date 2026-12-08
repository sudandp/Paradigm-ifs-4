#!/usr/bin/env node

/**
 * clean-dist.js
 *
 * Empties dist/ before a native (Capacitor) build.
 * vite.config.ts keeps `emptyOutDir: false` so web deploys retain old chunks
 * for open tabs, but the APK/AAB must only contain the current build;
 * otherwise every previous build is shipped and precached on device.
 *
 * If files can't be deleted (e.g. created by another Windows account such as a
 * sandbox user, so this account lacks delete rights), dist/ is renamed to
 * dist_stale_<timestamp> instead so the build still starts from empty.
 */

import { rmSync, renameSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = resolve(ROOT, 'dist');

if (!existsSync(DIST)) {
  console.log('🧹 [Clean Dist] dist/ not present, nothing to clean.');
  process.exit(0);
}

try {
  // Retries: on Windows, antivirus/IDE indexers briefly lock files (EBUSY).
  rmSync(DIST, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  console.log('🧹 [Clean Dist] Removed dist/ for a clean native build.');
} catch (err) {
  const stale = resolve(ROOT, `dist_stale_${Date.now()}`);
  renameSync(DIST, stale);
  console.warn(`⚠️ [Clean Dist] Could not delete dist/ (${err.code}). Moved it to ${stale}.`);
  console.warn('   Delete that folder later from an elevated (admin) terminal.');
}
