/**
 * Shared auth + cache policy for the /api/view-file storage proxy, used by both the Vercel
 * function (api/view-file.ts) and the Express server (src/server.ts) so they cannot drift.
 *
 * - Buckets in PUBLIC_VIEW_BUCKETS are served without auth and may be CDN-cached.
 * - Every other bucket requires a viewer, resolved in this order (DESIGN §3):
 *     1. `?ft=` file-access token (users and self-onboarding candidates),
 *     2. `Authorization: Bearer <supabase jwt>`,
 *     3. the sb-*-auth-token cookie set by App.tsx.
 *   Restricted files are served with `private, max-age=3600` so only the viewer's own browser
 *   may keep a copy — shared caches (Vercel CDN, proxies) never do.
 * - Per-file authorization for `onboarding-documents` lives in onboardingDocumentAccess.ts.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { verifyFileAccessToken } from './fileAccessToken.js';

export const PUBLIC_VIEW_BUCKETS = ['avatars', 'logo', 'background', 'public'];

export function isPublicViewBucket(bucket: string): boolean {
  return PUBLIC_VIEW_BUCKETS.includes(bucket);
}

/** Who is asking for a file. Candidates (no login) only ever reach `onboarding-documents`. */
export type ViewFileViewer =
  | { kind: 'user'; id: string; via: 'token' | 'bearer' | 'cookie' }
  | { kind: 'candidate'; submissionId: string; via: 'token' };

type HeaderBag = Record<string, string | string[] | undefined>;
type QueryBag = Record<string, unknown> | undefined | null;

function headerValue(headers: HeaderBag, name: string): string {
  const v = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] || '' : v || '';
}

/** Returns the raw `ft` query parameter (first value) or '' if absent. */
export function getFileAccessTokenParam(query: QueryBag): string {
  const v = query ? (query as any).ft : undefined;
  if (Array.isArray(v)) return typeof v[0] === 'string' ? v[0] : '';
  return typeof v === 'string' ? v : '';
}

async function userFromJwt(supabase: SupabaseClient, jwt: string): Promise<string | null> {
  if (!jwt) return null;
  try {
    const { data, error } = await supabase.auth.getUser(jwt);
    if (!error && data?.user) return data.user.id;
  } catch { /* fall through */ }
  return null;
}

/** Validates the caller's Supabase JWT from the Bearer header only. */
export async function authenticateBearer(supabase: SupabaseClient, headers: HeaderBag): Promise<{ id: string } | null> {
  const authHeader = headerValue(headers, 'authorization');
  if (!authHeader.startsWith('Bearer ')) return null;
  const id = await userFromJwt(supabase, authHeader.slice(7).trim());
  return id ? { id } : null;
}

/** Validates the caller's Supabase JWT from the Authorization header or the session cookie. */
export async function authenticateViewFileRequest(
  supabase: SupabaseClient,
  headers: HeaderBag,
): Promise<{ id: string } | null> {
  const viewer = await resolveSessionViewer(supabase, headers);
  return viewer ? { id: viewer.id } : null;
}

async function resolveSessionViewer(
  supabase: SupabaseClient,
  headers: HeaderBag,
): Promise<Extract<ViewFileViewer, { kind: 'user' }> | null> {
  const bearer = await authenticateBearer(supabase, headers);
  if (bearer) return { kind: 'user', id: bearer.id, via: 'bearer' };

  const cookies = headerValue(headers, 'cookie');
  const tokenMatch = cookies.match(/sb-[^=]+-auth-token=([^;]+)/);
  if (tokenMatch) {
    try {
      const decoded = JSON.parse(decodeURIComponent(tokenMatch[1]));
      const accessToken = Array.isArray(decoded) ? decoded[0] : decoded?.access_token;
      if (typeof accessToken === 'string') {
        const id = await userFromJwt(supabase, accessToken);
        if (id) return { kind: 'user', id, via: 'cookie' };
      }
    } catch { /* fall through */ }
  }
  return null;
}

/**
 * Resolves the viewer of a /api/view-file request: `ft` token → Bearer → cookie.
 * An invalid/expired `ft` does not short-circuit: a valid Bearer/cookie still wins. Callers that
 * get `null` while `getFileAccessTokenParam(req.query)` is non-empty should answer
 * 401 `{ code: 'token_expired' }` so clients know to refresh the token.
 */
export async function resolveViewer(
  supabase: SupabaseClient,
  req: { headers: HeaderBag; query?: QueryBag },
): Promise<ViewFileViewer | null> {
  const ft = getFileAccessTokenParam(req.query);
  if (ft) {
    const result = verifyFileAccessToken(ft);
    if (result.ok) {
      return result.payload.k === 'u'
        ? { kind: 'user', id: result.payload.sub, via: 'token' }
        : { kind: 'candidate', submissionId: result.payload.sub, via: 'token' };
    }
  }
  return resolveSessionViewer(supabase, req.headers || {});
}

/** Cache-Control for a served file: shared caching only for public buckets; browser-only otherwise. */
export function viewFileCacheControl(bucket: string): string {
  return isPublicViewBucket(bucket) ? 'public, max-age=3600, s-maxage=86400' : 'private, max-age=3600';
}

/** Rejects traversal / backslashes / NUL in a decoded bucket-relative path. */
export function isSafeStoragePath(decodedPath: string): boolean {
  return !!decodedPath && !decodedPath.includes('..') && !decodedPath.includes('\\') && !decodedPath.includes('\0');
}

/** Decodes a percent-encoded storage path exactly once; returns null on malformed escapes. */
export function decodeStoragePathOnce(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/**
 * Origins allowed to read proxy responses cross-origin (web app + Capacitor WebViews).
 * Android's WebView runs at https://localhost (capacitor.config androidScheme: 'https');
 * iOS runs at capacitor://localhost. Without the Android origin the app can't fetch
 * /api/file-token, so every private image loads without a token and fails.
 */
export const VIEW_FILE_ALLOWED_ORIGINS = [
  'https://app.paradigmfms.com',
  'https://localhost',
  'capacitor://localhost',
  'http://localhost',
];

/** CORS headers for the Vercel function (Express uses its global cors middleware instead). */
export function viewFileCorsHeaders(origin: string | undefined | null): Record<string, string> {
  const allowed = origin && VIEW_FILE_ALLOWED_ORIGINS.includes(origin) ? origin : VIEW_FILE_ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}
