/**
 * Short-lived, stateless file-access tokens for the /api/view-file proxy (DESIGN §3).
 *
 * Format: base64url(JSON{v:1,k,sub,exp}) + '.' + base64url(HMAC_SHA256(secret, payloadPart))
 *   k:'u' → sub = auth user id      (TTL 12h)
 *   k:'c' → sub = onboarding submission id (candidate self-onboarding, TTL 2h)
 *   exp   = unix seconds
 *
 * They let synchronous consumers (<img src>, native WebViews, Leaflet HTML strings, PDF viewers)
 * authenticate with a query parameter (`?ft=`) instead of a header. A token only identifies the
 * viewer; per-file authorization still happens in onboardingDocumentAccess.ts.
 *
 * Secret: FILE_ACCESS_TOKEN_SECRET, else sha256('file-token:' + SUPABASE_SERVICE_ROLE_KEY).
 * Read lazily so callers that load dotenv after importing this module still work.
 */
import crypto from 'crypto';

export type FileAccessTokenKind = 'u' | 'c';

export interface FileAccessTokenPayload {
  v: 1;
  k: FileAccessTokenKind;
  sub: string;
  exp: number;
}

export type VerifyFileAccessTokenResult =
  | { ok: true; payload: FileAccessTokenPayload }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'not_configured' };

export const USER_FILE_TOKEN_TTL_SECONDS = 12 * 60 * 60;
export const CANDIDATE_FILE_TOKEN_TTL_SECONDS = 2 * 60 * 60;
/** Hard ceiling on any token lifetime (defence in depth against a mis-signed far-future exp). */
const MAX_TTL_SECONDS = 24 * 60 * 60;
/** Tokens are ~150 chars; anything much longer is garbage and is rejected before any work. */
export const MAX_FILE_ACCESS_TOKEN_LENGTH = 512;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

let cachedSecret: { source: string; key: Buffer } | null = null;

function getSecret(): Buffer | null {
  const explicit = process.env.FILE_ACCESS_TOKEN_SECRET || '';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  const source = explicit ? `explicit:${explicit}` : serviceKey ? `derived:${serviceKey}` : '';
  if (!source) return null;
  if (cachedSecret && cachedSecret.source === source) return cachedSecret.key;
  const key = explicit
    ? Buffer.from(explicit, 'utf8')
    : crypto.createHash('sha256').update('file-token:' + serviceKey).digest();
  cachedSecret = { source, key };
  return key;
}

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Buffer {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

function hmac(key: Buffer, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

/**
 * Signs a token. Throws if no secret is configured (server misconfiguration).
 * `ttlSeconds` defaults by kind (users 12h, candidates 2h) and is capped at 24h.
 */
export function signFileAccessToken(
  kind: FileAccessTokenKind,
  sub: string,
  opts: { ttlSeconds?: number; now?: number } = {},
): { token: string; exp: number; expiresAt: string } {
  if (kind !== 'u' && kind !== 'c') throw new Error('Invalid file access token kind');
  if (typeof sub !== 'string' || !UUID_RE.test(sub)) throw new Error('Invalid file access token subject');
  const key = getSecret();
  if (!key) throw new Error('File access token secret is not configured');

  const defaultTtl = kind === 'u' ? USER_FILE_TOKEN_TTL_SECONDS : CANDIDATE_FILE_TOKEN_TTL_SECONDS;
  const ttl = Math.max(1, Math.min(Math.floor(opts.ttlSeconds ?? defaultTtl), MAX_TTL_SECONDS));
  const nowSec = Math.floor((opts.now ?? Date.now()) / 1000);
  const exp = nowSec + ttl;

  const payload: FileAccessTokenPayload = { v: 1, k: kind, sub: sub.toLowerCase(), exp };
  const payloadPart = b64url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const sigPart = b64url(hmac(key, payloadPart));
  return { token: `${payloadPart}.${sigPart}`, exp, expiresAt: new Date(exp * 1000).toISOString() };
}

/** Verifies signature (constant time), structure and expiry. Never throws. */
export function verifyFileAccessToken(token: unknown, opts: { now?: number } = {}): VerifyFileAccessTokenResult {
  try {
    if (typeof token !== 'string' || !token || token.length > MAX_FILE_ACCESS_TOKEN_LENGTH) {
      return { ok: false, reason: 'malformed' };
    }
    const parts = token.split('.');
    if (parts.length !== 2) return { ok: false, reason: 'malformed' };
    const [payloadPart, sigPart] = parts;
    if (!B64URL_RE.test(payloadPart) || !B64URL_RE.test(sigPart)) return { ok: false, reason: 'malformed' };

    const key = getSecret();
    if (!key) return { ok: false, reason: 'not_configured' };

    const expected = hmac(key, payloadPart);
    const given = fromB64url(sigPart);
    // Re-encode check rejects non-canonical base64url variants of the same signature bytes.
    if (given.length !== expected.length || b64url(given) !== sigPart) return { ok: false, reason: 'bad_signature' };
    if (!crypto.timingSafeEqual(given, expected)) return { ok: false, reason: 'bad_signature' };

    let parsed: any;
    try {
      parsed = JSON.parse(fromB64url(payloadPart).toString('utf8'));
    } catch {
      return { ok: false, reason: 'malformed' };
    }
    if (
      !parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || Object.keys(parsed).length !== 4
      || parsed.v !== 1
      || (parsed.k !== 'u' && parsed.k !== 'c')
      || typeof parsed.sub !== 'string' || !UUID_RE.test(parsed.sub)
      || typeof parsed.exp !== 'number' || !Number.isInteger(parsed.exp)
    ) {
      return { ok: false, reason: 'malformed' };
    }

    const nowSec = Math.floor((opts.now ?? Date.now()) / 1000);
    if (parsed.exp <= nowSec) return { ok: false, reason: 'expired' };
    if (parsed.exp > nowSec + MAX_TTL_SECONDS + 60) return { ok: false, reason: 'malformed' };

    return { ok: true, payload: { v: 1, k: parsed.k, sub: parsed.sub.toLowerCase(), exp: parsed.exp } };
  } catch {
    return { ok: false, reason: 'malformed' };
  }
}
