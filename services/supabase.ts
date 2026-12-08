import { createClient, type Session } from '@supabase/supabase-js';
import { withSupabaseReadCache } from './supabaseReadCache';
import { Preferences } from '@capacitor/preferences';

// The application was unable to load Supabase credentials from environment variables,
// causing "Failed to fetch" errors. Using the credentials provided for the project.
// Resolve Supabase credentials from Vite environment variables.  In development
// mode the `.env.local` file should define VITE_SUPABASE_URL and
// VITE_SUPABASE_ANON_KEY.  When these are not set (for example when running
// the project offline or without a real Supabase backend) fall back to
// harmless dummy values.  This prevents the application from throwing at
// startup and allows it to boot the UI even when Supabase cannot be
// reached.  If the dummy values are used, network calls to Supabase will
// inevitably fail, but the rest of the app can still render and in many
// cases will work with mock data.
export const supabaseUrl = (typeof import.meta !== 'undefined' && import.meta.env)
  ? import.meta.env.VITE_SUPABASE_URL
  : process.env.VITE_SUPABASE_URL;
export const supabaseAnonKey = (typeof window === 'undefined' && process.env.SUPABASE_SERVICE_ROLE_KEY)
  ? process.env.SUPABASE_SERVICE_ROLE_KEY
  : ((typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_SUPABASE_ANON_KEY)
    ? (import.meta as any).env.VITE_SUPABASE_ANON_KEY
    : (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY));

// When credentials are missing log a warning and use dummy values.  Using
// `http://localhost` as the URL and a placeholder anon key is sufficient to
// instantiate the client; the Supabase client will attempt to connect to
// that URL for API calls and fail gracefully.
const resolvedUrl = supabaseUrl || 'http://localhost';
const resolvedAnonKey = supabaseAnonKey || 'public-anon-key';
if (!supabaseUrl || !supabaseAnonKey) {
    console.warn(
        'Supabase credentials (VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY) are not set. ' +
        'Using dummy credentials; network requests to Supabase will fail.\n' +
        'To enable real authentication and database features, add VITE_SUPABASE_URL and ' +
        'VITE_SUPABASE_ANON_KEY to your .env.local file.'
    );
}

import { Capacitor } from '@capacitor/core';

const isBrowser = typeof window !== 'undefined';
const memStorage: Record<string, string> = {};

/**
 * Hybrid Dual-Layer Storage Adapter:
 * 1. Synchronously reads/writes localStorage for fast, non-blocking UI startup.
 * 2. Asynchronously reads/writes @capacitor/preferences (backed by Android SharedPreferences).
 * 
 * Why this is crucial for Android:
 * Android OS can clear Chromium WebView localStorage when background memory is under pressure
 * or when the app process recycles. Native SharedPreferences (Preferences) are PERMANENT and NEVER cleared
 * by OS memory management.
 * This adapter ensures session tokens are never lost, and if one store is missing tokens, it automatically
 * restores from the other.
 */
const HybridAuthStorage = {
  getItem: async (key: string): Promise<string | null> => {
    if (!isBrowser) return memStorage[key] || null;
    
    // 1. Check Capacitor Preferences (Native Persistent Storage)
    try {
      const { value } = await Preferences.get({ key });
      if (value) {
        // Keep localStorage in sync
        try { window.localStorage.setItem(key, value); } catch {
          // Ignore localStorage sync errors in background
        }
        return value;
      }
    } catch (e) {
      console.warn('[HybridAuthStorage] Preferences read notice:', e);
    }

    // 2. Fallback to localStorage
    try {
      const localVal = window.localStorage.getItem(key);
      if (localVal) {
        // Re-persist to Preferences in background
        Preferences.set({ key, value: localVal }).catch(() => {
          // Ignore background re-persist error
        });
        return localVal;
      }
    } catch {
      // Ignore localStorage read errors in restricted contexts
    }

    return memStorage[key] || null;
  },

  setItem: async (key: string, value: string): Promise<void> => {
    memStorage[key] = value;
    if (!isBrowser) return;

    // Write to localStorage immediately
    try {
      window.localStorage.setItem(key, value);
    } catch (e: any) {
      console.warn('[HybridAuthStorage] localStorage set warning:', e?.message);
    }

    // Write to Capacitor Preferences (Android SharedPreferences)
    try {
      await Preferences.set({ key, value });
      // Keep rememberMe token in sync whenever Supabase client updates or rotates the session
      if (key.includes('-auth-token')) {
        try {
          const parsed = JSON.parse(value);
          if (parsed?.refresh_token) {
            // Clean up any legacy plaintext key and store exclusively via AES-256 secureStorage
            await Preferences.remove({ key: 'supabase.auth.rememberMe' });
            const { secureSet } = await import('../utils/secureStorage');
            await secureSet('supabase.auth.rememberMe', parsed.refresh_token);
          }
        } catch {
          // Non-critical token parse sync
        }
      }
    } catch (e: any) {
      console.warn('[HybridAuthStorage] Preferences set warning:', e?.message);
    }
  },

  removeItem: async (key: string): Promise<void> => {
    delete memStorage[key];
    if (!isBrowser) return;

    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore localStorage removal errors
    }

    try {
      await Preferences.remove({ key });
    } catch {
      // Ignore Preferences removal errors
    }
  },
};

const isNativePlatform = isBrowser && (Capacitor.isNativePlatform() || !!(window as any).Capacitor?.isNativePlatform());

// Custom fetch wrapper with adaptive 30-second timeout to prevent dead socket hangs on mobile
// and cache: 'no-store' to prevent Android WebView from serving stale cached API responses.
// Without 'no-store', the Android Chromium WebView disk cache will serve yesterday's leave balances,
// attendance events, and all other Supabase REST responses — causing wrong data on every page.
const customFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const controller = new AbortController();
  const timeoutDuration = 30000; // 30s timeout for mobile network resilience
  const timer = setTimeout(() => {
    try {
      controller.abort(new DOMException('Supabase request timed out after 30s', 'TimeoutError'));
    } catch {
      controller.abort();
    }
  }, timeoutDuration);

  if (init?.signal) {
    if (init.signal.aborted) {
      try { controller.abort(init.signal.reason); } catch { controller.abort(); }
    } else {
      init.signal.addEventListener('abort', () => {
        try { controller.abort(init.signal?.reason); } catch { controller.abort(); }
      }, { once: true });
    }
  }

  return fetch(input, {
    ...init,
    // Force bypass of Android WebView HTTP disk cache for all Supabase API calls.
    // 'no-store' = never cache the response (stronger than 'no-cache' which still validates).
    // This is the primary fix for stale leave balances, attendance data, and all API-driven pages.
    cache: 'no-store',
    signal: controller.signal,
  }).finally(() => clearTimeout(timer));
};


// Main client for all requests
export const supabase = createClient(resolvedUrl, resolvedAnonKey, {
    auth: {
        // Persist the session across reloads and tabs.
        persistSession: true,
        // Use Hybrid Dual-Layer Storage on both Web and Native Android
        storage: HybridAuthStorage,
        autoRefreshToken: true,
        // [L6-FIXED] detectSessionInUrl is for web browser OAuth redirects only.
        // On Capacitor native, the session comes via deep link — not URL hash.
        // Setting false prevents the WebView from consuming the hash fragment as a session.
        detectSessionInUrl: !isNativePlatform,
        // [C6-FIXED] Switch to PKCE flow — ROOT CAUSE fix for the Play Store 1-day bug.
        // 'implicit' embeds the access token in the URL hash which is logged to Logcat
        // and lost on Play Store strict WebView navigation. PKCE uses a code+verifier
        // exchange that is safe for native mobile apps.
        flowType: 'pkce',
        // [M15-FIXED] Restore navigator.locks semantics to prevent concurrent session corruption.
        // The 5000ms lock warning is acceptable; bypassing locks risks race conditions.
    },
    global: {
        // Identical reads within a few seconds share one request (see supabaseReadCache.ts).
        fetch: withSupabaseReadCache(customFetch),
    },
});

// [C4-FIXED] Removed window.supabase global exposure.
// Attaching the client to window allowed any injected XSS script to call
// window.supabase.auth.signOut(), query tables, or exfiltrate session tokens.
// Use React context or direct imports instead.

/**
 * [M14-FIXED] Subscribe to auth state changes.
 * On TOKEN_REFRESHED with a null session (refresh failure), force re-login
 * so the user is not stuck in a broken authenticated-but-no-session state.
 * Call this once at app startup (e.g., in App.tsx useEffect).
 */
export const initAuthStateMonitor = () => {
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'TOKEN_REFRESHED' && !session) {
      const isMobile = isNativePlatform || (typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent));
      if (!isMobile) {
        console.warn('[SupabaseAuth] Token refresh returned null session — forcing sign-out on web.');
        supabase.auth.signOut().catch(() => {});
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('supabase:session-lost'));
        }
      } else {
        console.warn('[SupabaseAuth] Token refresh returned null session on mobile — attempting automatic session hydration.');
        ensureSupabaseAuthSession().catch(() => {});
      }
    }
    if (event === 'SIGNED_OUT') {
      console.log('[SupabaseAuth] Session signed out — terminating native background workers.');
      // Stop Android native tracking service
      if (isNativePlatform) {
        import('@capacitor/core').then(({ registerPlugin }) => {
          try {
            const Tracking = registerPlugin<any>('Tracking');
            Tracking.stopForegroundService().catch(() => {});
          } catch (_) {}
        });
      }
      // Stop iOS native tracking service
      if (typeof (window as any)?.webkit?.messageHandlers?.iosBridge !== 'undefined') {
        try {
          (window as any)?.webkit?.messageHandlers?.iosBridge?.postMessage({ action: 'stopTracking' });
        } catch (_) {}
      }
    } else if (session && (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED')) {
      // Sync token change to iOS bridge for background GPS
      if (typeof (window as any)?.webkit?.messageHandlers?.iosBridge !== 'undefined') {
        try {
          (window as any)?.webkit?.messageHandlers?.iosBridge?.postMessage({
            action: 'sessionChanged',
            accessToken: session.access_token,
            refreshToken: session.refresh_token,
          });
        } catch (_) {}
      }
    }
  });
};

/**
 * Reconnects the Supabase Realtime client.
 * Essential when returning from 20+ minute background pause to purge dead TCP sockets.
 */
export const reconnectSupabaseRealtime = () => {
  try {
    if (supabase && (supabase as any).realtime) {
      console.log('[SupabaseRealtime] Purging zombie sockets and reconnecting realtime...');
      (supabase as any).realtime.disconnect();
      setTimeout(() => {
        try {
          (supabase as any).realtime.connect();
          console.log('[SupabaseRealtime] ✅ Realtime client reconnected successfully.');
        } catch (connErr) {
          console.warn('[SupabaseRealtime] Reconnection notice:', connErr);
        }
      }, 150);
    }
  } catch (e) {
    console.warn('[SupabaseRealtime] Realtime disconnect/reconnect notice:', e);
  }
};

/**
 * Ensures a valid Supabase auth session is loaded in memory before querying RLS-protected tables.
 * If session is missing or expired, it automatically restores from:
 * 1. Supabase refresh token (via rememberMe in secureStorage)
 * 2. Secure remembered passcode & email
 */
export const ensureSupabaseAuthSession = async (): Promise<Session | null> => {
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.access_token && sessionData.session.expires_at && sessionData.session.expires_at * 1000 > Date.now() + 60000) {
      return sessionData.session;
    }

    // 1. Try refreshSession with rememberMe refresh token
    const { secureGet, secureSet } = await import('../utils/secureStorage');
    
    let refreshToken = (await secureGet('supabase.auth.rememberMe'))
      ?? (await Preferences.get({ key: 'supabase.auth.rememberMe' })).value;
      
    if (refreshToken) {
      try {
        const { data: refreshRes } = await supabase.auth.refreshSession({ refresh_token: refreshToken });
        if (refreshRes?.session) {
          await secureSet('supabase.auth.rememberMe', refreshRes.session.refresh_token).catch(() => {});
          return refreshRes.session;
        }
      } catch (err) {
        console.warn('[ensureSupabaseAuthSession] Refresh token error:', err);
      }
    }

    // 2. Try seamless re-auth with securely saved credentials
    const savedPasscode = (await secureGet('rememberedPasscode'))
      ?? (await Preferences.get({ key: 'rememberedPassword' })).value;
    const savedEmail = (await secureGet('rememberedEmail'))
      ?? (await Preferences.get({ key: 'rememberedEmail' })).value
      ?? (typeof window !== 'undefined' ? window.localStorage?.getItem('rememberedEmail') : null);

    if (savedEmail && savedPasscode) {
      const isFourDigit = savedPasscode.length === 4 && /^\d+$/.test(savedPasscode);
      let loginRes = await supabase.auth.signInWithPassword({
        email: savedEmail,
        password: isFourDigit ? `PAR_${savedPasscode}` : savedPasscode
      });
      if (loginRes.error && isFourDigit) {
        loginRes = await supabase.auth.signInWithPassword({
          email: savedEmail,
          password: savedPasscode
        });
      }
      if (loginRes.data?.session) {
        await secureSet('supabase.auth.rememberMe', loginRes.data.session.refresh_token).catch(() => {});
        return loginRes.data.session;
      }
    }
  } catch (err) {
    console.warn('[ensureSupabaseAuthSession] Hydration error:', err);
  }
  return null;
};

