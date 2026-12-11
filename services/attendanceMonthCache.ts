/**
 * Stored results of processEmployeeMonth (table attendance_month_cache, see
 * supabase/migrations/20261209130000_attendance_month_cache.sql).
 *
 * The rules stay in utils/monthlyReportCalculations.ts. This module only
 * reads saved results that are still valid and saves fresh ones, so a month
 * is computed once and every later open only recomputes employees whose data
 * changed (database triggers mark those rows stale).
 *
 * Every failure here degrades to "not cached": callers then compute live,
 * exactly as before this table existed.
 */
import { endOfMonth } from 'date-fns';
import { supabase } from './supabase';
import type { EmployeeMonthlyData } from '../utils/monthlyReportCalculations';

/** Bump when processEmployeeMonth's output changes shape or meaning: every old row stops matching. */
const CALC_VERSION = 1;

/** Rows for the current month (or computed before their month had ended) expire after this long. */
const OPEN_MONTH_TTL_MS = 10 * 60 * 1000;

/** Night shifts can end up to 36h after the month: rows computed before that are not final. */
const MONTH_SETTLE_MS = 36 * 60 * 60 * 1000;

// Set when the table is missing (migration not applied): stop trying for this session.
let cacheUnavailable = false;

const isMissingTableError = (error: any) =>
  error?.code === '42P01' || error?.code === 'PGRST205' || error?.code === 'PGRST204';

/** Fast non-cryptographic 53-bit string hash (cyrb53). Only used to detect changed inputs. */
export function hashString(str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** JSON.stringify with sorted object keys, so equal inputs always hash the same. */
function stableStringify(value: any): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/**
 * Key for the inputs shared by every employee of a month: rule version,
 * attendance settings, company / site / recurring holidays, roles. If any of
 * them changes, every saved row of that month stops matching.
 */
export function buildSharedInputKey(inputs: Record<string, unknown>): string {
  return hashString(stableStringify({ v: CALC_VERSION, ...inputs }));
}

// Profile fields that change for reasons unrelated to attendance; leaving them
// out avoids needless recomputation.
const VOLATILE_USER_FIELDS = new Set(['photoUrl', 'isAvailable', 'isNearby', 'isTeamMember', 'passcode', 'managerName', 'manager2Name', 'manager3Name']);
// Also anything that looks like activity / device / sync bookkeeping (updatedAt, lastSeenAt, fcmToken...).
const VOLATILE_USER_FIELD_PATTERN = /^(updated|last)|seen|token|online|battery|heartbeat|presence|synced/i;

/** Key for one employee: shared inputs plus the employee's own profile (role, site, week-offs, exit date...). */
export function buildEmployeeInputKey(sharedKey: string, user: Record<string, any>): string {
  const profile: Record<string, any> = {};
  for (const k of Object.keys(user)) {
    if (!VOLATILE_USER_FIELDS.has(k) && !VOLATILE_USER_FIELD_PATTERN.test(k)) profile[k] = user[k];
  }
  return hashString(`${sharedKey}|${stableStringify(profile)}`);
}

/** NaN / Infinity would come back from JSON as null; such rows are not stored (they are computed live instead). */
function hasNonFiniteNumber(value: any): boolean {
  if (typeof value === 'number') return !Number.isFinite(value);
  if (value && typeof value === 'object') {
    for (const k in value) if (hasNonFiniteNumber(value[k])) return true;
  }
  return false;
}

function isRowFresh(row: { stale: boolean; computed_at: string }, year: number, month: number): boolean {
  if (row.stale) return false;
  const computedAt = new Date(row.computed_at).getTime();
  const monthSettledAt = endOfMonth(new Date(year, month - 1, 1)).getTime() + MONTH_SETTLE_MS;
  // Computed after the month (and its night shifts) ended: final until a trigger marks it stale.
  if (computedAt >= monthSettledAt) return true;
  // Otherwise "today" was still moving when it was computed: short-lived, and never across midnight.
  const now = Date.now();
  return now - computedAt < OPEN_MONTH_TTL_MS && new Date(computedAt).toDateString() === new Date(now).toDateString();
}

/**
 * Saved months that are still valid for these employees, keyed by user id.
 * Employees missing from the result must be computed live.
 */
export async function getCachedEmployeeMonths(
  expectedKeys: Map<string, string>,
  year: number,
  month: number
): Promise<Map<string, EmployeeMonthlyData>> {
  const result = new Map<string, EmployeeMonthlyData>();
  if (cacheUnavailable || expectedKeys.size === 0) return result;

  const userIds = Array.from(expectedKeys.keys());
  const CHUNK = 100;
  const chunks: string[][] = [];
  for (let i = 0; i < userIds.length; i += CHUNK) chunks.push(userIds.slice(i, i + CHUNK));

  try {
    const responses = await Promise.all(chunks.map(ids =>
      supabase
        .from('attendance_month_cache')
        .select('user_id, data, input_key, stale, computed_at')
        .eq('year', year)
        .eq('month', month)
        .in('user_id', ids)
    ));
    for (const { data, error } of responses) {
      if (error) {
        if (isMissingTableError(error)) cacheUnavailable = true;
        else console.warn('[attendanceMonthCache] read failed, computing live:', error.message);
        return new Map();
      }
      for (const row of data || []) {
        const uid = String(row.user_id);
        if (row.input_key === expectedKeys.get(uid) && isRowFresh(row, year, month)) {
          result.set(uid, row.data as EmployeeMonthlyData);
        }
      }
    }
  } catch (err: any) {
    console.warn('[attendanceMonthCache] read failed, computing live:', err?.message || err);
    return new Map();
  }
  return result;
}

/**
 * Save freshly computed months. Fire-and-forget: a failed save only means the next open computes again.
 * @param inputsFetchedAt when fetching the punches/leaves for these rows started. The database keeps a
 *   row stale if it was invalidated after this moment, so a punch that lands mid-computation is not lost.
 */
export async function saveEmployeeMonths(
  rows: Array<{ userId: string; data: EmployeeMonthlyData; inputKey: string }>,
  year: number,
  month: number,
  inputsFetchedAt: Date
): Promise<void> {
  if (cacheUnavailable || rows.length === 0) return;
  const computedAt = inputsFetchedAt.toISOString();
  const payload = rows.filter(r => !hasNonFiniteNumber(r.data)).map(r => ({
    user_id: r.userId,
    year,
    month,
    data: r.data,
    input_key: r.inputKey,
    stale: false,
    computed_at: computedAt,
  }));
  if (payload.length === 0) return;
  // Rows carry a month of per-day data each; keep request bodies modest.
  const CHUNK = 25;
  try {
    for (let i = 0; i < payload.length; i += CHUNK) {
      const { error } = await supabase
        .from('attendance_month_cache')
        .upsert(payload.slice(i, i + CHUNK), { onConflict: 'user_id,year,month' });
      if (error) {
        if (isMissingTableError(error)) cacheUnavailable = true;
        else console.warn('[attendanceMonthCache] save failed:', error.message);
        return;
      }
    }
  } catch (err: any) {
    console.warn('[attendanceMonthCache] save failed:', err?.message || err);
  }
}
