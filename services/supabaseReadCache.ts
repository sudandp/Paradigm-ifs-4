/**
 * Short-lived, in-memory de-duplication of Supabase REST reads.
 *
 * At app start the same query is often sent many times within seconds by different
 * stores and components (measured on a phone: 36 of 89 start-up requests were exact
 * repeats, e.g. settings?select=attendance_settings 11 times). This wraps the client's
 * fetch so that:
 *   - identical GETs that are in flight at the same time share one network request;
 *   - a successful GET is reused for READ_TTL_MS;
 *   - any write (POST/PATCH/PUT/DELETE) to a table drops that table's cached reads
 *     immediately, and any RPC call drops everything (an RPC can change any table),
 *     except read-only RPCs named get_/count_/list_/fetch_/is_/has_/check_*, which are
 *     cached like reads, keyed by their arguments;
 *   - the cache key includes the Authorization header, so one user never gets another
 *     user's cached rows.
 * It is memory only (gone on reload) and covers /rest/v1/ only: never auth, storage or
 * functions. clearSupabaseReadCache() empties it (pull-to-refresh).
 */

const READ_TTL_MS = 8000;
const MAX_ENTRIES = 300;

type Entry = { at: number; table: string; response: Promise<Response> };
const cache = new Map<string, Entry>();

export function clearSupabaseReadCache(): void {
  cache.clear();
}

const READ_ONLY_RPC = /^(get|count|list|fetch|is|has|check)_/;

const tableOf = (url: URL): string | null => {
  const m = url.pathname.match(/\/rest\/v1\/([^/?]+)/);
  return m ? m[1] : null;
};

// Cached read-only RPCs can return any table's rows (e.g. get_app_settings), so a write to
// any table drops them too.
const dropTable = (table: string) => {
  for (const [k, e] of cache) if (e.table === table || e.table === 'rpc') cache.delete(k);
};

export function withSupabaseReadCache(
  baseFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let url: URL;
    try {
      url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    } catch {
      return baseFetch(input, init);
    }
    const table = tableOf(url);
    if (!table) return baseFetch(input, init); // auth, storage, functions: never cached

    const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();

    const rpcName = table === 'rpc' ? url.pathname.split('/rpc/')[1] || '' : '';
    const isReadOnlyRpc = READ_ONLY_RPC.test(rpcName) && typeof (init?.body ?? '') === 'string';
    if (table === 'rpc' && !isReadOnlyRpc) {
      clearSupabaseReadCache();
      return baseFetch(input, init);
    }
    if (!isReadOnlyRpc && method !== 'GET' && method !== 'HEAD') {
      dropTable(table);
      const res = await baseFetch(input, init);
      dropTable(table); // also drop reads that started while the write was in flight
      return res;
    }

    const h = new Headers(init?.headers);
    const rpcArgs = isReadOnlyRpc ? String(init?.body ?? '') : '';
    const key = [method, url.href, h.get('authorization'), h.get('accept'), h.get('prefer'), h.get('range'), rpcArgs].join('\n');
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && now - hit.at < READ_TTL_MS) {
      return (await hit.response).clone();
    }

    // The shared request is not tied to one caller's AbortSignal, so one caller giving
    // up does not fail the others; customFetch still applies its own timeout.
    const { signal: _ignored, ...sharedInit } = init || {};
    const response = baseFetch(input, sharedInit).then(res => {
      if (!res.ok) cache.delete(key); // only successful reads are reused
      return res;
    });
    response.catch(() => cache.delete(key));

    if (cache.size >= MAX_ENTRIES) {
      for (const [k, e] of cache) if (now - e.at >= READ_TTL_MS) cache.delete(k);
      if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
    }
    cache.set(key, { at: now, table, response });
    return (await response).clone();
  };
}
