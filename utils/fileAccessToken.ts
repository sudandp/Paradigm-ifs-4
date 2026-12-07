import { supabase } from '../services/supabase';
import { apiFetch } from './apiClient';

/**
 * File access tokens (docs/private-documents/DESIGN.md §3, §6).
 *
 * `<img>`, `<iframe>`, Leaflet HTML strings and native WebViews cannot send an
 * Authorization header, so private storage files are loaded through
 * `/api/view-file/<bucket>/<path>?ft=<token>`. This module owns that token:
 *
 * - Users: fetched from `GET /api/file-token` (Bearer auth), kept in memory and in
 *   localStorage (`paradigm_file_token`), refreshed at half-life and on auth change,
 *   cleared on sign-out.
 * - Candidates (self-onboarding, no login): set by the candidate page via
 *   `setCandidateFileAccessToken` — memory only, never persisted.
 *
 * `getFileAccessToken()` is synchronous so URL builders (`getProxyUrl`) can stay sync.
 */

export type FileAccessTokenKind = 'user' | 'candidate';

interface StoredFileAccessToken {
  token: string;
  /** ISO timestamp */
  expiresAt: string;
  kind: FileAccessTokenKind;
  /** epoch ms when the token was received (used to compute the half-life refresh point) */
  issuedAt?: number;
  /** token subject (user id / submission id) decoded from the payload */
  sub?: string;
}

const STORAGE_KEY = 'paradigm_file_token';
/** Treat a token as unusable this many ms before its real expiry (clock skew / in-flight requests). */
const EXPIRY_SKEW_MS = 60 * 1000;
/** Retry delay after a failed token fetch while a session exists. */
const RETRY_DELAY_MS = 60 * 1000;
/** Never schedule a refresh sooner than this. */
const MIN_REFRESH_DELAY_MS = 30 * 1000;

let userToken: StoredFileAccessToken | null = null;
let candidateToken: StoredFileAccessToken | null = null;
let storageLoaded = false;
let inflight: Promise<string | null> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let version = 0;
const listeners = new Set<() => void>();

const expiresAtMs = (t: StoredFileAccessToken | null): number => {
  if (!t) return 0;
  const ms = Date.parse(t.expiresAt);
  return Number.isFinite(ms) ? ms : 0;
};

const isUsable = (t: StoredFileAccessToken | null): t is StoredFileAccessToken =>
  !!t && !!t.token && expiresAtMs(t) - EXPIRY_SKEW_MS > Date.now();

/** Decodes the (unverified) payload part of a token to read `sub`. */
const decodeTokenSubject = (token: string): string | undefined => {
  try {
    const payloadPart = token.split('.')[0];
    if (!payloadPart) return undefined;
    const b64 = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const json = JSON.parse(atob(padded));
    return typeof json?.sub === 'string' ? json.sub : undefined;
  } catch {
    return undefined;
  }
};

const readStorage = (): StoredFileAccessToken | null => {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.token !== 'string' || typeof parsed.expiresAt !== 'string') return null;
    if (parsed.kind !== 'user') return null;
    return {
      token: parsed.token,
      expiresAt: parsed.expiresAt,
      kind: 'user',
      issuedAt: typeof parsed.issuedAt === 'number' ? parsed.issuedAt : undefined,
      sub: decodeTokenSubject(parsed.token),
    };
  } catch {
    return null;
  }
};

const writeStorage = (t: StoredFileAccessToken | null) => {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!t) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        token: t.token,
        expiresAt: t.expiresAt,
        kind: t.kind,
        issuedAt: t.issuedAt,
      }));
    }
  } catch {
    /* storage unavailable (private mode / quota) — memory copy still works */
  }
};

const ensureStorageLoaded = () => {
  if (storageLoaded) return;
  storageLoaded = true;
  const stored = readStorage();
  if (isUsable(stored)) {
    userToken = stored;
  } else if (stored) {
    writeStorage(null);
  }
};

const notify = () => {
  version += 1;
  listeners.forEach(cb => {
    try { cb(); } catch (e) { console.warn('[fileAccessToken] listener error:', e); }
  });
};

const clearRefreshTimer = () => {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
};

const scheduleRefresh = (delayMs: number) => {
  clearRefreshTimer();
  if (typeof setTimeout === 'undefined') return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void ensureFileAccessToken({ force: true });
  }, Math.max(MIN_REFRESH_DELAY_MS, delayMs));
};

/** Half-life refresh point for a user token. */
const refreshAtMs = (t: StoredFileAccessToken): number => {
  const exp = expiresAtMs(t);
  const issued = t.issuedAt && t.issuedAt < exp ? t.issuedAt : exp - 12 * 60 * 60 * 1000;
  return issued + (exp - issued) / 2;
};

/**
 * Synchronous accessor used by URL builders. Returns the candidate token when a
 * candidate page set one, otherwise the signed-in user's token; null when none is usable.
 */
export function getFileAccessToken(): string | null {
  if (isUsable(candidateToken)) return candidateToken.token;
  ensureStorageLoaded();
  if (isUsable(userToken)) return userToken.token;
  return null;
}

/** Monotonic counter bumped whenever the effective token changes (for re-rendering). */
export function getFileAccessTokenVersion(): number {
  return version;
}

/** Subscribe to token changes. Returns an unsubscribe function. */
export function subscribeFileAccessToken(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/**
 * Ensures a valid user file token exists (fetching `/api/file-token` when missing,
 * past its half-life, issued for another user, or when `force` is set).
 * Resolves to the effective token (candidate token wins when set) or null.
 * Never throws.
 */
export async function ensureFileAccessToken(options: { force?: boolean } = {}): Promise<string | null> {
  ensureStorageLoaded();
  if (inflight) return inflight;

  inflight = (async (): Promise<string | null> => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        if (userToken) {
          userToken = null;
          writeStorage(null);
          clearRefreshTimer();
          notify();
        }
        return getFileAccessToken();
      }

      const sessionUserId = session.user?.id;
      const sameUser = !!userToken && (!userToken.sub || !sessionUserId || userToken.sub === sessionUserId);
      if (!options.force && sameUser && isUsable(userToken) && Date.now() < refreshAtMs(userToken)) {
        scheduleRefresh(refreshAtMs(userToken) - Date.now());
        return getFileAccessToken();
      }

      const res = await apiFetch('/api/file-token', {
        method: 'GET',
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: 'no-store',
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          // Session no longer accepted for tokens — drop any stale one.
          if (userToken && !sameUser) {
            userToken = null;
            writeStorage(null);
            notify();
          }
        }
        throw new Error(`file-token request failed (${res.status})`);
      }
      const body = await res.json();
      if (!body || typeof body.token !== 'string' || typeof body.expiresAt !== 'string') {
        throw new Error('file-token response malformed');
      }

      const next: StoredFileAccessToken = {
        token: body.token,
        expiresAt: body.expiresAt,
        kind: 'user',
        issuedAt: Date.now(),
        sub: decodeTokenSubject(body.token) || sessionUserId,
      };
      const changed = !userToken || userToken.token !== next.token;
      userToken = next;
      writeStorage(next);
      scheduleRefresh(refreshAtMs(next) - Date.now());
      if (changed) notify();
      return getFileAccessToken();
    } catch (e) {
      console.warn('[fileAccessToken] Could not obtain file access token:', (e as any)?.message || e);
      scheduleRefresh(RETRY_DELAY_MS);
      return getFileAccessToken();
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}

/**
 * Candidate pages (no login) call this after OTP verification with the token from
 * `POST /api/hrm/public/onboarding/:token/file-token`. Memory only. Pass null to clear.
 */
export function setCandidateFileAccessToken(token: string | null, expiresAt?: string | null): void {
  const prev = candidateToken?.token || null;
  if (!token || !expiresAt) {
    candidateToken = null;
  } else {
    candidateToken = {
      token,
      expiresAt,
      kind: 'candidate',
      issuedAt: Date.now(),
      sub: decodeTokenSubject(token),
    };
  }
  if ((candidateToken?.token || null) !== prev) notify();
}

/** Clears the candidate token (candidate page unmount). */
export function clearCandidateFileAccessToken(): void {
  setCandidateFileAccessToken(null);
}

/** Clears every token (sign-out). */
export function clearFileAccessToken(): void {
  const had = !!userToken || !!candidateToken;
  userToken = null;
  candidateToken = null;
  storageLoaded = true;
  clearRefreshTimer();
  writeStorage(null);
  if (had) notify();
}

let authSyncInitialized = false;

/**
 * Keeps the user token in step with the Supabase session: fetched on session
 * restore / sign-in / token refresh, cleared on sign-out, re-checked when the app
 * returns to the foreground (timers are paused while backgrounded on mobile).
 * Returns a cleanup function. Safe to call more than once.
 */
export function initFileAccessTokenAuthSync(): () => void {
  if (authSyncInitialized) return () => {};
  authSyncInitialized = true;

  const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' || !session) {
      if (userToken) {
        userToken = null;
        clearRefreshTimer();
        writeStorage(null);
        notify();
      }
      return;
    }
    const userChanged = !!userToken?.sub && !!session.user?.id && userToken.sub !== session.user.id;
    // Defer so we never call back into supabase.auth inside its own callback (avoids lock deadlocks).
    setTimeout(() => { void ensureFileAccessToken({ force: userChanged }); }, 0);
  });

  const onForeground = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    void ensureFileAccessToken();
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onForeground);
  if (typeof window !== 'undefined') window.addEventListener('focus', onForeground);

  void ensureFileAccessToken();

  return () => {
    authSyncInitialized = false;
    subscription.unsubscribe();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onForeground);
    if (typeof window !== 'undefined') window.removeEventListener('focus', onForeground);
  };
}
