/**
 * Shared auth + cache policy for the /api/view-file storage proxy, used by both the Vercel
 * function (api/view-file.ts) and the Express server (src/server.ts) so they cannot drift.
 *
 * - Buckets in PUBLIC_VIEW_BUCKETS are served without auth and may be CDN-cached.
 * - Every other bucket requires a valid Supabase session (Bearer header or the
 *   sb-*-auth-token cookie set by App.tsx) and is served with `private, no-store`
 *   so shared caches (Vercel CDN, proxies) never keep a copy of a restricted file.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export const PUBLIC_VIEW_BUCKETS = ['avatars', 'logo', 'background', 'public'];

export function isPublicViewBucket(bucket: string): boolean {
  return PUBLIC_VIEW_BUCKETS.includes(bucket);
}

type HeaderBag = Record<string, string | string[] | undefined>;

function headerValue(headers: HeaderBag, name: string): string {
  const v = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] || '' : v || '';
}

/** Validates the caller's Supabase JWT from the Authorization header or the session cookie. */
export async function authenticateViewFileRequest(
  supabase: SupabaseClient,
  headers: HeaderBag,
): Promise<{ id: string } | null> {
  const authHeader = headerValue(headers, 'authorization');
  if (authHeader.startsWith('Bearer ')) {
    try {
      const { data, error } = await supabase.auth.getUser(authHeader.slice(7));
      if (!error && data?.user) return { id: data.user.id };
    } catch { /* fall through */ }
  }

  const cookies = headerValue(headers, 'cookie');
  const tokenMatch = cookies.match(/sb-[^=]+-auth-token=([^;]+)/);
  if (tokenMatch) {
    try {
      const decoded = JSON.parse(decodeURIComponent(tokenMatch[1]));
      const accessToken = Array.isArray(decoded) ? decoded[0] : decoded?.access_token;
      if (accessToken) {
        const { data, error } = await supabase.auth.getUser(accessToken);
        if (!error && data?.user) return { id: data.user.id };
      }
    } catch { /* fall through */ }
  }
  return null;
}

/** Cache-Control for a served file: shared caching only for public buckets. */
export function viewFileCacheControl(bucket: string): string {
  return isPublicViewBucket(bucket) ? 'public, max-age=3600, s-maxage=86400' : 'private, no-store';
}

/** Rejects traversal / backslashes / empty segments in a decoded bucket-relative path. */
export function isSafeStoragePath(decodedPath: string): boolean {
  return !!decodedPath && !decodedPath.includes('..') && !decodedPath.includes('\\') && !decodedPath.includes('\0');
}
