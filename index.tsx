import { Buffer } from 'buffer';

// Polyfill Buffer & Node globals for browser PDF generation (@react-pdf/renderer)
if (typeof window !== 'undefined') {
  (window as any).Buffer = (window as any).Buffer || Buffer;
  (window as any).global = (window as any).global || window;
  (window as any).process = (window as any).process || { env: {} };
}
if (typeof globalThis !== 'undefined') {
  (globalThis as any).Buffer = (globalThis as any).Buffer || Buffer;
  (globalThis as any).global = (globalThis as any).global || globalThis;
}

import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './index.css';
import App from './App';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

import { SpeedInsights } from "@vercel/speed-insights/react";
import { defineCustomElements } from '@ionic/pwa-elements/loader';
import { syncEngine } from './services/offline/syncEngine';
import { checkAndHandleAppUpgrade } from './services/appUpgradeManager';
import { Capacitor } from '@capacitor/core';

/**
 * Native app look & feel. Marks <html> so CSS can target the Android/iOS apps only
 * (see "NATIVE APP FEEL" in index.css), and turns off page pinch-zoom there: native
 * screens don't zoom, and iOS otherwise zooms in when a small input is focused.
 * The website is unchanged.
 */
if (Capacitor.isNativePlatform()) {
  document.documentElement.classList.add('native-app', `platform-${Capacitor.getPlatform()}`);
  const viewport = document.querySelector('meta[name="viewport"]');
  if (viewport) {
    viewport.setAttribute('content', 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover');
  }
}

/**
 * PWA service worker: web only.
 * In the native app the bundle is already local; the Workbox SW would intercept
 * requests and serve stale cached chunks, so Android drifts from web/Windows.
 * On native we also remove any Workbox SW + caches left by older builds.
 * firebase-messaging-sw.js is left untouched.
 */
async function setupServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  if (!Capacitor.isNativePlatform()) {
    const { registerSW } = await import('virtual:pwa-register');
    registerSW({ immediate: true });
    return;
  }

  const registrations = await navigator.serviceWorker.getRegistrations();
  await Promise.all(
    registrations
      .filter((r) => {
        const url = (r.active || r.waiting || r.installing)?.scriptURL || '';
        return !url.includes('firebase-messaging-sw');
      })
      .map((r) => r.unregister())
  );
  if ('caches' in window) {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith('workbox-') || k === 'supabase-api-cache')
        .map((k) => caches.delete(k))
    );
  }
}

// Initialize PWA elements for camera support in web browser
defineCustomElements(window);

// Initialize Android safe area insets fallback to prevent system 3-button nav overlap
if (typeof window !== 'undefined') {
  const isAndroid = /android/i.test(navigator.userAgent);
  if (isAndroid) {
    const rootStyle = document.documentElement.style;
    if (!rootStyle.getPropertyValue('--safe-area-inset-bottom')) {
      rootStyle.setProperty('--safe-area-inset-bottom', '48px');
    }
    if (!rootStyle.getPropertyValue('--safe-area-inset-top')) {
      rootStyle.setProperty('--safe-area-inset-top', '24px');
    }
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      staleTime: 2 * 60 * 1000, // 2 minutes fresh cache for instantaneous cross-module navigation
      gcTime: 15 * 60 * 1000,    // 15 minutes garbage collection persistence in memory
      refetchOnReconnect: true,
    },
  },
});

async function bootstrap() {
  // 1. Mount React IMMEDIATELY so the user NEVER experiences a blank white screen.
  const root = ReactDOM.createRoot(rootElement!);
  root.render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <HashRouter {...{ future: { v7_startTransition: true, v7_relativeSplatPath: true } } as any}>
          <App />
          {/* Vercel analytics only exist on the hosted site; in the app the script 404s. */}
          {!Capacitor.isNativePlatform() && <SpeedInsights />}
        </HashRouter>
      </QueryClientProvider>
    </React.StrictMode>
  );

  // 2. Run app upgrade detection & cache maintenance concurrently in the background without blocking the view
  try {
    checkAndHandleAppUpgrade().catch((err) => {
      console.warn('[Bootstrap] Upgrade check background warning:', err);
    });
  } catch (err) {
    console.warn('[Bootstrap] Upgrade check synchronous warning:', err);
  }

  // 2b. Register (web) or clean up (native) the PWA service worker.
  setupServiceWorker().catch((err) => {
    console.warn('[Bootstrap] Service worker setup warning:', err);
  });

  // 3. Start the offline sync engine — listens for reconnect and drains the outbox.
  // No-op when VITE_OFFLINE_ENABLED !== 'true'.
  syncEngine.start();

  // 4. Pre-warm master data caches in background if online (sites, structure, designations)
  import('./services/offline/prefetch')
    .then(({ prefetchMasterData }) => prefetchMasterData().catch(() => {}))
    .catch(() => {});
}

bootstrap();