/**
 * Per-file authorization for the private `onboarding-documents` bucket (DESIGN §1, §2).
 *
 * Shared by the Vercel function (api/view-file.ts) and the Express server (src/server.ts).
 * All lookups use the service-role client and are cached in-memory (LRU + TTL) so a list of
 * thumbnails does not turn into hundreds of round trips.
 *
 * Rules (first match wins):
 *   1. onboarding staff → allow
 *   2. candidate viewer → allow iff path starts with `<submissionId>/`
 *   3. first segment == viewer uid → allow (own uploads)
 *   4. identity document → submission's user_id / created_user_id only (or staff, rule 1)
 *   5. leave certificate → leave owner, their manager, or that manager's manager
 *   6. operational → any active staff user (role not unverified/kiosk, not blocked)
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { signFileAccessToken } from './fileAccessToken.js';
import { authenticateBearer, isSafeStoragePath, type ViewFileViewer } from './viewFileAuth.js';

export const ONBOARDING_DOCUMENTS_BUCKET = 'onboarding-documents';

/** DESIGN §1 — keep in sync with public.is_onboarding_staff() (migration 20261208). */
export const ONBOARDING_STAFF_ROLES = [
  'admin', 'super_admin', 'superadmin', 'developer', 'director', 'admin_manager',
  'hr', 'hr_ops', 'hr_onboarding', 'hr_onboaring', 'hr_recruitment', 'hr_manager', 'hr_head',
];

/** Roles that are logged in but are not staff (never see operational files). */
export const NON_STAFF_ROLES = ['unverified', 'kiosk'];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PATH_LENGTH = 1024;

export type ViewerInput =
  | { kind: 'user'; id: string }
  | { kind: 'candidate'; submissionId: string };

export type DocumentCategory = 'identity' | 'leave' | 'operational' | 'invalid';

export interface DocumentAccessDecision {
  allowed: boolean;
  reason: string;
  category: DocumentCategory;
}

// ─── Cache ───────────────────────────────────────────────────────────────────

const POSITIVE_TTL_MS = 10 * 60 * 1000;
/** "Not found" answers expire sooner so freshly indexed paths are picked up quickly. */
const NEGATIVE_TTL_MS = 60 * 1000;
const CACHE_MAX_ENTRIES = 5000;

class TtlLru<V> {
  private map = new Map<string, { value: V; expiresAt: number }>();
  constructor(private readonly max: number) {}

  get(key: string): { hit: true; value: V } | { hit: false } {
    const entry = this.map.get(key);
    if (!entry) return { hit: false };
    if (entry.expiresAt <= Date.now()) {
      this.map.delete(key);
      return { hit: false };
    }
    // Refresh recency.
    this.map.delete(key);
    this.map.set(key, entry);
    return { hit: true, value: entry.value };
  }

  set(key: string, value: V, ttlMs: number): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value, expiresAt: Date.now() + ttlMs });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  clear(): void {
    this.map.clear();
  }
}

const cache = new TtlLru<any>(CACHE_MAX_ENTRIES);

/** Test/ops hook: drop every cached lookup. */
export function clearOnboardingDocumentAccessCache(): void {
  cache.clear();
}

class LookupError extends Error {}

async function cached<T>(key: string, load: () => Promise<T | null>): Promise<T | null> {
  const hit = cache.get(key);
  if (hit.hit) return hit.value as T | null;
  const value = await load(); // throws LookupError on DB failure → not cached
  cache.set(key, value, value === null ? NEGATIVE_TTL_MS : POSITIVE_TTL_MS);
  return value;
}

// ─── Lookups ─────────────────────────────────────────────────────────────────

export interface ViewerUserRow {
  id: string;
  role_id: string;
  is_blocked: boolean;
  reporting_manager_id: string | null;
  status: string | null;
}

function isMissingColumn(error: any): boolean {
  return error?.code === '42703' || /column .* does not exist/i.test(error?.message || '');
}

function isMissingRelation(error: any): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205' || /relation .* does not exist|Could not find the table/i.test(error?.message || '');
}

/** public.users row for a viewer/leave owner/manager (cached). Null if no such user. */
export async function getUserRow(supabase: SupabaseClient, userId: string): Promise<ViewerUserRow | null> {
  if (!userId || !UUID_RE.test(userId)) return null;
  return cached<ViewerUserRow>(`user:${userId.toLowerCase()}`, async () => {
    let { data, error } = await supabase
      .from('users')
      .select('id, role_id, is_blocked, reporting_manager_id, status')
      .eq('id', userId)
      .maybeSingle();
    if (error && isMissingColumn(error)) {
      // Older schemas without is_blocked/status: fall back to whatever columns exist.
      ({ data, error } = await supabase.from('users').select('*').eq('id', userId).maybeSingle());
    }
    if (error) throw new LookupError(`users lookup failed: ${error.message}`);
    if (!data) return null;
    const row: any = data;
    return {
      id: String(row.id),
      role_id: String(row.role_id || '').trim().toLowerCase(),
      is_blocked: row.is_blocked === true,
      reporting_manager_id: row.reporting_manager_id || null,
      status: row.status ? String(row.status).toLowerCase() : null,
    };
  });
}

interface SubmissionOwners {
  id: string;
  user_id: string | null;
  created_user_id: string | null;
}

async function getSubmissionOwners(supabase: SupabaseClient, submissionId: string): Promise<SubmissionOwners | null> {
  if (!UUID_RE.test(submissionId)) return null;
  return cached<SubmissionOwners>(`sub:${submissionId.toLowerCase()}`, async () => {
    const { data, error } = await supabase
      .from('onboarding_submissions')
      .select('id, user_id, created_user_id')
      .eq('id', submissionId)
      .maybeSingle();
    if (error) throw new LookupError(`onboarding_submissions lookup failed: ${error.message}`);
    return data ? { id: data.id, user_id: data.user_id || null, created_user_id: data.created_user_id || null } : null;
  });
}

/** Submission id that references `path` (index table, DESIGN §4). Null if not indexed. */
async function getIndexedSubmissionId(supabase: SupabaseClient, path: string): Promise<string | null> {
  // Before migration 20261208 is applied the table does not exist yet (rollout step 1):
  // treat that as "not indexed" rather than failing every request.
  const missing = cache.get('idx-table-missing');
  if (missing.hit) return null;
  return cached<string>(`idx:${path}`, async () => {
    const { data, error } = await supabase
      .from('onboarding_document_paths')
      .select('submission_id')
      .eq('path', path)
      .maybeSingle();
    if (error) {
      if (isMissingRelation(error)) {
        cache.set('idx-table-missing', true, NEGATIVE_TTL_MS);
        return null;
      }
      throw new LookupError(`onboarding_document_paths lookup failed: ${error.message}`);
    }
    return data?.submission_id || null;
  });
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Owner (user_id) of the leave request whose doctor_certificate points at `path`. */
async function getLeaveOwnerByPath(supabase: SupabaseClient, path: string): Promise<string | null> {
  return cached<string>(`leave:${path}`, async () => {
    const byPath = await supabase
      .from('leave_requests')
      .select('user_id')
      .eq('doctor_certificate->>path', path)
      .limit(1);
    if (byPath.error) throw new LookupError(`leave_requests lookup failed: ${byPath.error.message}`);
    if (byPath.data && byPath.data.length > 0) return byPath.data[0].user_id || null;

    // Older rows only carry the public URL. LIKE narrows, then we confirm the exact path.
    const fileName = path.split('/').pop() || path;
    const byUrl = await supabase
      .from('leave_requests')
      .select('user_id, doctor_certificate')
      .like('doctor_certificate->>url', `%${escapeLike(fileName)}%`)
      .limit(25);
    if (byUrl.error) throw new LookupError(`leave_requests url lookup failed: ${byUrl.error.message}`);
    const needle = `/${ONBOARDING_DOCUMENTS_BUCKET}/${path}`;
    for (const row of byUrl.data || []) {
      const url = String((row as any).doctor_certificate?.url || '');
      const urlPath = safeDecode(url.split('?')[0]);
      if (urlPath.endsWith(needle)) return (row as any).user_id || null;
    }
    return null;
  });
}

// ─── Policy ──────────────────────────────────────────────────────────────────

export function isOnboardingStaffRole(roleId: string | null | undefined): boolean {
  return !!roleId && ONBOARDING_STAFF_ROLES.includes(roleId.trim().toLowerCase());
}

/** DESIGN §2 rule 6: active, non-blocked user whose role is not unverified/kiosk. */
export function isActiveStaffUser(user: ViewerUserRow | null): boolean {
  if (!user || user.is_blocked) return false;
  if (user.status === 'left') return false;
  return !!user.role_id && !NON_STAFF_ROLES.includes(user.role_id);
}

const deny = (reason: string, category: DocumentCategory): DocumentAccessDecision => ({ allowed: false, reason, category });
const allow = (reason: string, category: DocumentCategory): DocumentAccessDecision => ({ allowed: true, reason, category });

async function isSubmissionOwner(supabase: SupabaseClient, submissionId: string, uid: string): Promise<boolean> {
  const owners = await getSubmissionOwners(supabase, submissionId);
  if (!owners) return false;
  return owners.user_id === uid || owners.created_user_id === uid;
}

/**
 * DESIGN §2. `path` is the bucket-relative path, already decoded exactly once by the caller.
 * Never throws: lookup failures deny with reason `lookup_failed`.
 */
export async function authorizeOnboardingDocument(
  supabase: SupabaseClient,
  viewer: ViewerInput,
  path: string,
): Promise<DocumentAccessDecision> {
  if (
    typeof path !== 'string'
    || path.length > MAX_PATH_LENGTH
    || !isSafeStoragePath(path)
    || path.startsWith('/')
    || path.split('/').some((s) => s === '')
  ) {
    return deny('invalid_path', 'invalid');
  }
  const segs = path.split('/');
  const first = segs[0];
  const second = segs[1] || '';

  try {
    // Rule 2 — candidates (no login) are confined to their own submission folder.
    if (viewer.kind === 'candidate') {
      const sid = (viewer.submissionId || '').toLowerCase();
      if (UUID_RE.test(sid) && first.toLowerCase() === sid) return allow('candidate_own_submission', 'identity');
      return deny('candidate_outside_submission', 'identity');
    }

    const uid = (viewer.id || '').toLowerCase();
    if (!UUID_RE.test(uid)) return deny('invalid_viewer', 'invalid');
    const user = await getUserRow(supabase, uid);
    if (!user) return deny('unknown_user', 'invalid');
    if (user.is_blocked) return deny('blocked_user', 'invalid');

    // Rule 1 — onboarding staff see everything in this bucket.
    if (isOnboardingStaffRole(user.role_id)) return allow('onboarding_staff', 'identity');

    // Rule 3 — own uploads.
    if (first.toLowerCase() === uid) return allow('own_upload', second === 'leave' ? 'leave' : second === 'identity' ? 'identity' : 'operational');

    // Rule 4 — identity documents.
    const indexedSubmission = await getIndexedSubmissionId(supabase, path);
    if (indexedSubmission) {
      return (await isSubmissionOwner(supabase, indexedSubmission, uid))
        ? allow('submission_owner', 'identity')
        : deny('identity_not_owner', 'identity');
    }
    if (UUID_RE.test(first)) {
      const owners = await getSubmissionOwners(supabase, first);
      if (owners) {
        return owners.user_id === uid || owners.created_user_id === uid
          ? allow('submission_owner', 'identity')
          : deny('identity_not_owner', 'identity');
      }
    }
    if (first === 'id-card-photos') {
      return UUID_RE.test(second) && (await isSubmissionOwner(supabase, second, uid))
        ? allow('submission_owner', 'identity')
        : deny('identity_not_owner', 'identity');
    }
    if (second === 'compliance_sheets') return deny('compliance_staff_only', 'identity');
    if (second === 'identity') return deny('identity_not_owner', 'identity');

    // Rule 5 — leave certificates.
    let leaveOwner = await getLeaveOwnerByPath(supabase, path);
    if (!leaveOwner && second === 'leave' && UUID_RE.test(first)) leaveOwner = first;
    if (leaveOwner) {
      const ownerId = leaveOwner.toLowerCase();
      if (ownerId === uid) return allow('leave_owner', 'leave');
      const owner = await getUserRow(supabase, ownerId);
      const manager = owner?.reporting_manager_id ? owner.reporting_manager_id.toLowerCase() : null;
      if (manager && manager === uid) return allow('leave_manager', 'leave');
      if (manager) {
        const managerRow = await getUserRow(supabase, manager);
        const skip = managerRow?.reporting_manager_id ? managerRow.reporting_manager_id.toLowerCase() : null;
        if (skip && skip === uid) return allow('leave_skip_manager', 'leave');
      }
      return deny('leave_not_in_chain', 'leave');
    }
    if (second === 'leave') return deny('leave_not_in_chain', 'leave');

    // Rule 6 — operational files: any active staff user.
    return isActiveStaffUser(user) ? allow('staff', 'operational') : deny('not_staff', 'operational');
  } catch (err: any) {
    console.error('[onboardingDocumentAccess] lookup failed:', err?.message || err);
    return deny('lookup_failed', 'invalid');
  }
}

// ─── Proxy-level helpers (shared by api/view-file.ts and src/server.ts) ──────

export interface ViewFileAccessDecision {
  allowed: boolean;
  status: 200 | 403 | 503;
  reason: string;
}

/**
 * Authorizes a resolved viewer for `<bucket>/<path>` on a restricted bucket.
 * - onboarding-documents: DESIGN §2.
 * - any other restricted bucket: any valid, non-blocked logged-in user; never candidates.
 */
export async function authorizeViewFileAccess(
  supabase: SupabaseClient,
  viewer: ViewFileViewer,
  bucket: string,
  path: string,
): Promise<ViewFileAccessDecision> {
  if (bucket === ONBOARDING_DOCUMENTS_BUCKET) {
    const input: ViewerInput = viewer.kind === 'candidate'
      ? { kind: 'candidate', submissionId: viewer.submissionId }
      : { kind: 'user', id: viewer.id };
    const decision = await authorizeOnboardingDocument(supabase, input, path);
    if (decision.allowed) return { allowed: true, status: 200, reason: decision.reason };
    return { allowed: false, status: decision.reason === 'lookup_failed' ? 503 : 403, reason: decision.reason };
  }

  if (viewer.kind !== 'user') return { allowed: false, status: 403, reason: 'candidate_bucket_forbidden' };
  try {
    const user = await getUserRow(supabase, viewer.id);
    // Users without a public.users row keep today's "any valid session" behaviour; blocked users do not.
    if (user?.is_blocked) return { allowed: false, status: 403, reason: 'blocked_user' };
  } catch (err: any) {
    console.error('[onboardingDocumentAccess] user lookup failed:', err?.message || err);
    return { allowed: false, status: 503, reason: 'lookup_failed' };
  }
  return { allowed: true, status: 200, reason: 'authenticated' };
}

/**
 * GET /api/file-token — Bearer auth required; any existing, non-blocked user gets a 12h token
 * (authorization still happens per file). Returns an HTTP status + JSON body.
 */
export async function issueUserFileAccessToken(
  supabase: SupabaseClient,
  headers: Record<string, string | string[] | undefined>,
): Promise<{ status: number; body: Record<string, any> }> {
  const authed = await authenticateBearer(supabase, headers);
  if (!authed) return { status: 401, body: { error: 'Missing or invalid Authorization header', code: 'auth_required' } };
  let user: ViewerUserRow | null;
  try {
    user = await getUserRow(supabase, authed.id);
  } catch (err: any) {
    console.error('[file-token] user lookup failed:', err?.message || err);
    return { status: 503, body: { error: 'Could not verify user', code: 'lookup_failed' } };
  }
  if (!user) return { status: 403, body: { error: 'User profile not found', code: 'unknown_user' } };
  if (user.is_blocked) return { status: 403, body: { error: 'User is blocked', code: 'blocked_user' } };
  try {
    const { token, expiresAt } = signFileAccessToken('u', authed.id);
    return { status: 200, body: { token, expiresAt } };
  } catch (err: any) {
    console.error('[file-token] signing failed:', err?.message || err);
    return { status: 500, body: { error: 'File access tokens are not configured', code: 'not_configured' } };
  }
}
