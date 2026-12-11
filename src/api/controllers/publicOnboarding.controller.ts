/**
 * Public (unauthenticated, token-gated) candidate endpoints for the offer acceptance and
 * candidate self-onboarding flow. See docs/candidate-onboarding/CONTRACT.md §5.
 *
 * Every handler uses the service-role client; access is controlled exclusively by the
 * invite token (+ OTP-backed session header for anything that touches personal data).
 */
import { Request, Response } from 'express';
import crypto from 'crypto';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';
import { sendEmailLogic } from '../../../api/send-email.js';
import {
  resolveInvite,
  issueOtp,
  verifyOtp,
  maskEmail,
  maskMobile,
  rateLimit,
  hashToken,
  APP_URL,
  ACTIVE_INVITE_STATUSES,
  type InviteStatus,
} from '../lib/candidateToken.js';
import { sendHrmOnboardingEmail } from '../lib/hrmOnboardingEmails.js';
import { resolveLetterPdfUrl } from './hrm.controller.js';
import { CANDIDATE_FILE_TOKEN_TTL_SECONDS, signFileAccessToken } from '../../../api/_lib/fileAccessToken.js';
import {
  createDraftAndSendOnboardingInvite,
  logHrmActivity,
  splitCandidateName,
} from '../lib/onboardingInviteService.js';

dotenv.config();
dotenv.config({ path: '.env.local' });

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

export const getPublicSupabase = (): SupabaseClient => supabase;

// ─── Constants ────────────────────────────────────────────────────────────────

export const OFFER_ALLOWED_STATUSES: InviteStatus[] = ['pending', 'opened'];
export const ONBOARDING_ALLOWED_STATUSES: InviteStatus[] = ['pending', 'opened', 'changes_requested'];

const DOCUMENTS_BUCKET = 'onboarding-documents';
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const MAX_STEP_PAYLOAD_BYTES = 512 * 1024;

export const POLICY_VERSION = '2026-12';
export const REQUIRED_POLICY_KEYS = ['code_of_conduct', 'posh', 'employee_handbook', 'data_privacy'];

const STEP_KEYS = [
  'personal', 'address', 'organization', 'family', 'education',
  'bank', 'uan', 'esi', 'gmc', 'uniforms', 'biometrics',
] as const;
type StepKey = typeof STEP_KEYS[number];
const ARRAY_STEPS: StepKey[] = ['family', 'education', 'uniforms'];

// HR-only keys (camelCase). Stripped on read and ignored on write.
// All key checks go through normKey() so snake_case / differently-cased variants
// (e.g. `organization_id`, `employee_id`, `verified_status`) cannot bypass the lists.
const TOP_LEVEL_HR_KEYS = new Set([
  'verificationUsage', 'requiresManualVerification', 'portalSyncStatus', 'salaryChangeRequest',
  'employeeId', 'createdUserId', 'userId', 'status', 'formsGenerated', 'internalNotes',
]);
// Org keys the candidate may SEE (read-only summary + uniform lookup need them) but never write.
const ORGANIZATION_READ_VISIBLE_KEYS = new Set(['organizationId', 'organizationName', 'designation', 'department']);
const PERSONAL_HR_KEYS = new Set(['employeeId', 'salary', 'previousEmployeeId', 'rejoinOfSubmissionId', 'isRejoining']);
// Keys never writable by the candidate in any step (HR verification state).
const STEP_WRITE_PROTECTED_KEYS = new Set([
  'verifiedStatus', 'nameMismatchAcknowledgedBy', 'nameMismatchAcknowledgedAt',
]);

// ─── Helpers ──────────────────────────────────────────────────────────────────

const toCamelKey = (k: string) => k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const toSnakeKey = (k: string) => k.replace(/[A-Z]/g, (l) => `_${l.toLowerCase()}`);

/** Deep snake→camel; also parses JSON strings like services/api.ts toCamelCase does. */
const toCamelCase = (obj: any): any => {
  if (Array.isArray(obj)) return obj.map(toCamelCase);
  if (obj !== null && typeof obj === 'object') {
    return Object.keys(obj).reduce((acc: any, key) => {
      let value = obj[key];
      if (typeof value === 'string' && (value.startsWith('{') || value.startsWith('['))) {
        try {
          const parsed = JSON.parse(value);
          if (parsed && typeof parsed === 'object') value = parsed;
        } catch { /* keep string */ }
      }
      acc[/^\d+$/.test(key) ? key : toCamelKey(key)] = toCamelCase(value);
      return acc;
    }, {});
  }
  return obj;
};

const toSnakeCase = (obj: any): any => {
  if (Array.isArray(obj)) return obj.map(toSnakeCase);
  if (obj !== null && typeof obj === 'object') {
    return Object.keys(obj).reduce((acc: any, key) => {
      acc[/^\d+$/.test(key) ? key : toSnakeKey(key)] = toSnakeCase(obj[key]);
      return acc;
    }, {});
  }
  return obj;
};

const parseJsonColumn = (value: any) => {
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return null; }
  }
  return value;
};

const isPlainObject = (v: any) => v !== null && typeof v === 'object' && !Array.isArray(v);

const fail = (res: Response, status: number, code: string, error: string, extra: Record<string, any> = {}) =>
  res.status(status).json({ error, code, ...extra });

const serverError = (res: Response, where: string, err: any) => {
  console.error(`[PublicOnboarding] ${where}:`, err?.message || err);
  return res.status(500).json({ error: 'Something went wrong. Please try again.', code: 'internal' });
};

export function clientIp(req: Request): string {
  // Prefer the proxy-set real IP (Vercel/nginx overwrite it) over the client-appendable X-Forwarded-For.
  const real = req.headers['x-real-ip'];
  const realIp = (Array.isArray(real) ? real[0] : real || '').trim();
  if (realIp) return realIp;
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd || '').split(',')[0].trim();
  return first || req.socket?.remoteAddress || req.ip || 'unknown';
}

const tokenKey = (token: string) => hashToken(String(token || '')).slice(0, 16);

const RESOLVE_HTTP: Record<string, number> = { invalid: 404, expired: 410, revoked: 410, used: 410 };

function escapeHtml(value: any): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function isValidIsoDate(value: any): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().startsWith(value);
}

/** Case/underscore-insensitive key form used for every HR-only key comparison. */
const normKey = (k: string) => String(k).replace(/[_\s-]/g, '').toLowerCase();
const norm = (keys: Iterable<string>) => new Set(Array.from(keys, normKey));
// Organization HR-only keys: site / pay assignment (OrganizationDetails in types/user.ts) and the
// offered role (designation/department are set by HR; the candidate only confirms the joining date).
const ORG_HR_EXACT = norm([
  'siteId', 'siteName', 'hubId', 'organizationId', 'organizationName', 'defaultSalary', 'compensationPackage',
  'entityId', 'groupId', 'companyId', 'companyName', 'designation', 'department',
]);
const ORG_HR_PREFIXES = ['reportingmanager', 'salary', 'wage', 'ctc'];
const ORG_READ_VISIBLE = norm(ORGANIZATION_READ_VISIBLE_KEYS);
const PERSONAL_HR = norm(PERSONAL_HR_KEYS);
const WRITE_PROTECTED = norm(STEP_WRITE_PROTECTED_KEYS);
const INTERNAL_NOTES = normKey('internalNotes');
/** Keys that must never be copied into objects (prototype pollution). */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isOrgHrKey = (key: string) => {
  const n = normKey(key);
  return ORG_HR_EXACT.has(n) || ORG_HR_PREFIXES.some((p) => n.startsWith(p));
};

/** Remove HR-only keys from a camelCase step object. */
function stripHrFields(step: StepKey, data: any, forWrite: boolean): any {
  if (data === null || data === undefined) return data;
  if (Array.isArray(data)) {
    return data.map((item) => (isPlainObject(item) ? stripHrFields(step, item, forWrite) : item));
  }
  if (!isPlainObject(data)) return data;

  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(data)) {
    if (UNSAFE_KEYS.has(key)) continue;
    const n = normKey(key);
    if (n === INTERNAL_NOTES) continue;
    if (step === 'organization' && isOrgHrKey(key) && (forWrite || !ORG_READ_VISIBLE.has(n))) continue;
    if (step === 'personal' && PERSONAL_HR.has(n)) continue;
    if (forWrite && WRITE_PROTECTED.has(n)) continue;
    out[key] = isPlainObject(value) || Array.isArray(value) ? stripNested(value) : value;
  }
  return out;
}

function stripNested(obj: any): any {
  if (Array.isArray(obj)) return obj.map(stripNested);
  if (!isPlainObject(obj)) return obj;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (UNSAFE_KEYS.has(k) || normKey(k) === INTERNAL_NOTES) continue;
    out[k] = stripNested(v);
  }
  return out;
}

/** Collect every storage path already referenced in a (snake_case) JSON value. */
function collectPaths(value: any, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => collectPaths(v, into));
  else if (isPlainObject(value)) {
    if (typeof value.path === 'string' && value.path) into.add(value.path);
    Object.values(value).forEach((v) => collectPaths(v, into));
  }
  return into;
}

/** Leading bytes of the file types candidates may upload (content sniffing, not the declared type). */
function sniffMagicType(bytes: Uint8Array): string | null {
  const b = (i: number) => bytes[i];
  if (bytes.length >= 3 && b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47
    && b(4) === 0x0d && b(5) === 0x0a && b(6) === 0x1a && b(7) === 0x0a) return 'image/png';
  if (bytes.length >= 12 && b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46
    && b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50) return 'image/webp';
  if (bytes.length >= 5 && b(0) === 0x25 && b(1) === 0x50 && b(2) === 0x44 && b(3) === 0x46 && b(4) === 0x2d) return 'application/pdf';
  return null;
}

/**
 * Signed upload URLs do not enforce type/size, so every newly referenced file is checked after
 * upload: it must exist, be ≤ MAX_UPLOAD_BYTES and its content must really be JPEG/PNG/WebP/PDF.
 * Files that fail are deleted from storage. Returns the paths that were rejected.
 */
async function verifyNewUploads(paths: string[]): Promise<{ path: string; reason: string }[]> {
  const rejected: { path: string; reason: string }[] = [];
  for (const path of paths.slice(0, 20)) {
    let reason: string | null = null;
    try {
      const { data: info, error: infoErr } = await supabase.storage.from(DOCUMENTS_BUCKET).info(path);
      if (infoErr || !info) {
        reason = 'File not found. Please upload it again.';
      } else if (!Number.isFinite(Number(info.size)) || Number(info.size) <= 0 || Number(info.size) > MAX_UPLOAD_BYTES) {
        reason = 'File is larger than 10 MB.';
      } else {
        const { data: blob, error: dlErr } = await supabase.storage.from(DOCUMENTS_BUCKET).download(path);
        if (dlErr || !blob) {
          reason = 'File could not be read. Please upload it again.';
        } else {
          const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
          const actual = sniffMagicType(head);
          if (!actual || !ALLOWED_UPLOAD_TYPES.includes(actual)) reason = 'Only JPG, PNG, WebP or PDF files are allowed.';
        }
      }
    } catch (err) {
      console.error('[public-onboarding] upload verification failed:', err);
      reason = 'File could not be verified. Please upload it again.';
    }
    if (reason) {
      rejected.push({ path, reason });
      await supabase.storage.from(DOCUMENTS_BUCKET).remove([path]).then(() => undefined, () => undefined);
    }
  }
  return rejected;
}

function isAllowedPath(p: string, submissionId: string, knownPaths: Set<string>): boolean {
  if (knownPaths.has(p)) return true;
  return p.startsWith(`${submissionId}/`) && !p.includes('..') && /^[A-Za-z0-9_.\/-]+$/.test(p) && p.length <= 512;
}

/**
 * Sanitises candidate-supplied step data before persisting:
 * - drops inline data: URLs (files must go through upload-url)
 * - file objects are reduced to {name,type,size,path} and the path must belong to this
 *   submission (or already be referenced by the stored record), otherwise the file is dropped
 * - drops transient keys (file, preview, url, progress, blurhash)
 */
function sanitizeCandidateValue(value: any, submissionId: string, knownPaths: Set<string>): any {
  if (typeof value === 'string') {
    if (value.startsWith('data:')) return '';
    return value.length > 5000 ? value.slice(0, 5000) : value;
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitizeCandidateValue(v, submissionId, knownPaths));
  if (!isPlainObject(value)) return value;

  const looksLikeFile = typeof value.name === 'string'
    && ('path' in value || 'preview' in value || 'url' in value || 'file' in value);
  if (looksLikeFile) {
    const p = typeof value.path === 'string' ? value.path : '';
    if (!p || !isAllowedPath(p, submissionId, knownPaths)) return null;
    const file: Record<string, any> = {
      name: String(value.name).slice(0, 200),
      type: typeof value.type === 'string' ? value.type : '',
      size: typeof value.size === 'number' ? value.size : 0,
      path: p,
    };
    // extractedData is sanitised like any other value so it cannot smuggle foreign storage paths.
    if (isPlainObject(value.extractedData)) {
      file.extractedData = sanitizeCandidateValue(value.extractedData, submissionId, knownPaths);
    }
    return file;
  }

  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(k)) continue;
    if (['file', 'preview', 'url', 'progress', 'blurhash'].includes(k)) continue;
    // A bare `path` (not inside a file object) must also belong to this submission; otherwise it
    // would be trusted as a "known path" on the next PATCH and let a foreign file be attached.
    if (k === 'path' && typeof v === 'string' && !isAllowedPath(v, submissionId, knownPaths)) continue;
    out[k] = sanitizeCandidateValue(v, submissionId, knownPaths);
  }
  return out;
}

/** Re-applies write-protected keys from the existing stored object (snake_case) onto the merged value. */
function preserveProtected(step: StepKey, existing: any, incomingSnake: any): any {
  if (!isPlainObject(existing)) return incomingSnake;
  const merged: Record<string, any> = { ...existing, ...incomingSnake };
  for (const key of Object.keys(existing)) {
    const n = normKey(key);
    const protectedKey =
      WRITE_PROTECTED.has(n)
      || (step === 'organization' && isOrgHrKey(key))
      || (step === 'personal' && PERSONAL_HR.has(n))
      || n === INTERNAL_NOTES;
    if (protectedKey) merged[key] = existing[key];
  }
  return merged;
}

/** Mirrors services/api.ts getOnboardingDataById mapping (db row → OnboardingData), minus HR-only fields. */
function submissionToCandidateData(row: any) {
  const data: Record<string, any> = {
    id: row.id,
    enrollmentDate: row.enrollment_date,
    updatedAt: row.updated_at,
  };
  for (const step of STEP_KEYS) {
    const raw = parseJsonColumn(row[step]);
    const camel = toCamelCase(raw);
    const fallback = ARRAY_STEPS.includes(step) ? [] : {};
    data[step] = stripHrFields(step, camel ?? fallback, false) ?? fallback;
  }
  for (const key of TOP_LEVEL_HR_KEYS) delete data[key];
  return data;
}

async function loadCandidate(candidateId: string) {
  const { data } = await supabase.from('candidate_referrals').select('*').eq('id', candidateId).maybeSingle();
  return data;
}

async function loadUser(userId?: string | null) {
  if (!userId) return null;
  const { data } = await supabase.from('users').select('id, name, email').eq('id', userId).maybeSingle();
  return data;
}

async function genericHrEmail(): Promise<string> {
  if (process.env.HR_CONTACT_EMAIL) return process.env.HR_CONTACT_EMAIL;
  try {
    const { data } = await supabase.from('settings').select('email_config').eq('id', 'singleton').maybeSingle();
    const cfg: any = data?.email_config || {};
    return cfg.reply_to || cfg.from_email || '';
  } catch {
    return '';
  }
}

async function hrContactFor(candidate: any): Promise<{ name: string; email: string }> {
  const hr = await loadUser(candidate?.assigned_hr_id);
  if (hr?.email) return { name: hr.name || 'HR Team', email: hr.email };
  return { name: 'HR Team', email: await genericHrEmail() };
}

function hrContactString(c: { name: string; email: string }) {
  return c.email ? `${c.name} (${c.email})` : c.name;
}

/**
 * Internal staff notification (not candidate-facing): plain branded HTML via sendEmailLogic.
 * Never rejects. Callers await it before responding — serverless functions may be frozen once the
 * response is sent, which would silently drop a fire-and-forget email.
 */
function notifyStaff(to: string | null | undefined, subject: string, heading: string, bodyHtml: string): Promise<void> {
  if (!to) return Promise.resolve();
  const html = `
    <div style="font-family: Arial, sans-serif; padding: 20px; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #e2e8f0; border-radius: 8px;">
      <h2 style="color: #006B3F; border-bottom: 2px solid #006B3F; padding-bottom: 10px;">${escapeHtml(heading)}</h2>
      ${bodyHtml}
      <br>
      <p>Regards,<br><strong>Paradigm FMS</strong></p>
    </div>`;
  return sendEmailLogic({ to, subject, html, reportType: 'hrm_onboarding' }, SUPABASE_URL, SUPABASE_SERVICE_KEY)
    .then(() => undefined)
    .catch((err: any) => console.error(`[PublicOnboarding] Staff email to ${to} failed:`, err?.message || err));
}

async function updateCandidateStatusIf(candidateId: string, fromStatuses: string[], toStatus: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('candidate_referrals')
    .update({ onboarding_status: toStatus })
    .eq('id', candidateId)
    .in('onboarding_status', fromStatuses)
    .select('id');
  if (error) {
    console.warn('[PublicOnboarding] candidate status update failed:', error.message);
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

const inviteOf = (req: Request) => (req as any).candidateInvite as any;

// ─── Token info / OTP ────────────────────────────────────────────────────────

// GET /candidate/:token
export const getCandidateInfo = async (req: Request, res: Response) => {
  try {
    const { token } = req.params;
    const allowed = await rateLimit(supabase, `pub:info:${clientIp(req)}:${tokenKey(token)}`, 30, 60);
    if (!allowed) return fail(res, 429, 'rate_limited', 'Too many requests. Please wait a minute.');

    const result = await resolveInvite(supabase, token, {
      allowStatuses: Array.from(new Set([...OFFER_ALLOWED_STATUSES, ...ONBOARDING_ALLOWED_STATUSES])),
    });
    if (!result.invite) return fail(res, RESOLVE_HTTP[result.code] || 410, result.code, result.error);
    const invite = result.invite;

    const allowedForPurpose = invite.purpose === 'offer' ? OFFER_ALLOWED_STATUSES : ONBOARDING_ALLOWED_STATUSES;
    if (!allowedForPurpose.includes(invite.status)) {
      return fail(res, 410, 'used', 'This link has already been used');
    }

    const candidate = await loadCandidate(invite.candidate_id);
    if (!candidate) return fail(res, 404, 'invalid', 'Invalid link');
    const hrContact = await hrContactFor(candidate);

    res.status(200).json({
      purpose: invite.purpose,
      status: invite.status,
      firstName: splitCandidateName(candidate.candidate_name).firstName,
      candidateRole: candidate.candidate_role || '',
      maskedEmail: maskEmail(invite.email),
      maskedMobile: maskMobile(invite.mobile || candidate.candidate_mobile),
      expiresAt: invite.expires_at,
      hrContact,
    });
  } catch (err) {
    return serverError(res, 'getCandidateInfo', err);
  }
};

// POST /candidate/:token/otp/send
export const sendCandidateOtp = async (req: Request, res: Response) => {
  try {
    const { token } = req.params;
    const ip = clientIp(req);
    const ipAllowed = await rateLimit(supabase, `pub:otp-send:${ip}`, 10, 3600);
    if (!ipAllowed) return fail(res, 429, 'rate_limited', 'Too many codes requested. Try again later.');

    const result = await resolveInvite(supabase, token, {
      allowStatuses: Array.from(new Set([...OFFER_ALLOWED_STATUSES, ...ONBOARDING_ALLOWED_STATUSES])),
    });
    if (!result.invite) return fail(res, RESOLVE_HTTP[result.code] || 410, result.code, result.error);
    const invite = result.invite;
    const allowedForPurpose = invite.purpose === 'offer' ? OFFER_ALLOWED_STATUSES : ONBOARDING_ALLOWED_STATUSES;
    if (!allowedForPurpose.includes(invite.status)) return fail(res, 410, 'used', 'This link has already been used');

    const issued = await issueOtp(supabase, invite);
    if ('error' in issued) return fail(res, 429, issued.code, issued.error);

    const candidate = await loadCandidate(invite.candidate_id);
    try {
      await sendHrmOnboardingEmail(supabase, {
        to: invite.email,
        kind: 'otp',
        vars: { candidate_name: candidate?.candidate_name || '', otp: issued.otp },
      });
    } catch (mailErr: any) {
      console.error('[PublicOnboarding] OTP email failed:', mailErr?.message || mailErr);
      return fail(res, 502, 'send_failed', 'We could not send the code. Please try again shortly.');
    }

    res.status(200).json({ ok: true, sentTo: maskEmail(invite.email) });
  } catch (err) {
    return serverError(res, 'sendCandidateOtp', err);
  }
};

// POST /candidate/:token/otp/verify
export const verifyCandidateOtp = async (req: Request, res: Response) => {
  try {
    const { token } = req.params;
    const allowed = await rateLimit(supabase, `pub:otp-verify:${clientIp(req)}`, 30, 600);
    if (!allowed) return fail(res, 429, 'rate_limited', 'Too many attempts. Please wait and try again.');

    const otp = String(req.body?.otp ?? '').trim();
    if (!/^\d{6}$/.test(otp)) return fail(res, 400, 'invalid_otp', 'Enter the 6-digit code');

    const result = await resolveInvite(supabase, token, {
      allowStatuses: Array.from(new Set([...OFFER_ALLOWED_STATUSES, ...ONBOARDING_ALLOWED_STATUSES])),
    });
    if (!result.invite) return fail(res, RESOLVE_HTTP[result.code] || 410, result.code, result.error);
    const invite = result.invite;
    const allowedForPurpose = invite.purpose === 'offer' ? OFFER_ALLOWED_STATUSES : ONBOARDING_ALLOWED_STATUSES;
    if (!allowedForPurpose.includes(invite.status)) return fail(res, 410, 'used', 'This link has already been used');

    const verified = await verifyOtp(supabase, invite, otp);
    if ('error' in verified) return fail(res, 400, verified.code, verified.error);

    res.status(200).json({ sessionToken: verified.sessionToken, expiresAt: verified.expiresAt });
  } catch (err) {
    return serverError(res, 'verifyCandidateOtp', err);
  }
};

// ─── Offer ───────────────────────────────────────────────────────────────────

async function loadOfferLetter(invite: any) {
  if (invite.letter_id) {
    const { data } = await supabase.from('hrm_letters').select('*').eq('id', invite.letter_id).maybeSingle();
    if (data && data.status !== 'revoked') return data;
  }
  const { data: letters } = await supabase
    .from('hrm_letters')
    .select('*')
    .eq('candidate_id', invite.candidate_id)
    .eq('letter_type', 'offer')
    .neq('status', 'revoked')
    .order('issued_at', { ascending: false, nullsFirst: false })
    .limit(5);
  if (!letters || letters.length === 0) return null;
  return letters.find((l: any) => l.status === 'issued') || letters[0];
}

// GET /offer/:token
export const getOffer = async (req: Request, res: Response) => {
  try {
    const invite = inviteOf(req);
    const candidate = await loadCandidate(invite.candidate_id);
    if (!candidate) return fail(res, 404, 'invalid', 'Invalid link');

    const letter = await loadOfferLetter(invite);
    // Private-bucket PDFs get a short-lived signed URL; legacy absolute URLs pass through.
    const pdfPath: string = (await resolveLetterPdfUrl(letter?.pdf_path, 900)) || '';

    res.status(200).json({
      candidateName: candidate.candidate_name || '',
      candidateRole: candidate.candidate_role || '',
      letterHtml: letter?.template_snapshot || null,
      letterPdfUrl: /^https?:\/\//i.test(pdfPath) ? pdfPath : null,
      letterRefNumber: letter?.ref_number || null,
      proposedJoiningDate: candidate.joining_date || null,
    });
  } catch (err) {
    return serverError(res, 'getOffer', err);
  }
};

// POST /offer/:token/respond
export const respondToOffer = async (req: Request, res: Response) => {
  try {
    const invite = inviteOf(req);
    const body = req.body || {};
    const response = body.response;
    if (response !== 'accepted' && response !== 'declined') {
      return fail(res, 400, 'validation', "response must be 'accepted' or 'declined'");
    }
    const declineReason = response === 'declined' && body.declineReason
      ? String(body.declineReason).trim().slice(0, 1000) : null;
    const typedSignatureName = body.typedSignatureName ? String(body.typedSignatureName).trim().slice(0, 120) : null;

    let confirmedJoiningDate: string | null = null;
    if (response === 'accepted' && body.confirmedJoiningDate) {
      if (!isValidIsoDate(body.confirmedJoiningDate)) {
        return fail(res, 400, 'validation', 'confirmedJoiningDate must be YYYY-MM-DD');
      }
      const today = new Date().toISOString().split('T')[0];
      if (body.confirmedJoiningDate < today) {
        return fail(res, 400, 'validation', 'Joining date cannot be in the past');
      }
      confirmedJoiningDate = body.confirmedJoiningDate;
    }

    const now = new Date().toISOString();
    // Claim the invite atomically so a double-submit cannot record two responses.
    const { data: claimed, error: claimErr } = await supabase
      .from('hrm_onboarding_invites')
      .update({ status: response, session_token_hash: null, session_expires_at: null, updated_at: now })
      .eq('id', invite.id)
      .in('status', OFFER_ALLOWED_STATUSES)
      .select('id');
    if (claimErr) throw claimErr;
    if (!claimed || claimed.length === 0) return fail(res, 409, 'used', 'This offer has already been responded to');

    const ua = String(req.headers['user-agent'] || '').slice(0, 500);
    const { error: respErr } = await supabase.from('hrm_offer_responses').insert({
      candidate_id: invite.candidate_id,
      invite_id: invite.id,
      letter_id: invite.letter_id || null,
      response,
      decline_reason: declineReason,
      confirmed_joining_date: confirmedJoiningDate,
      typed_signature_name: typedSignatureName,
      ip: clientIp(req),
      user_agent: ua,
    });
    if (respErr) console.error('[PublicOnboarding] offer response insert failed:', respErr.message);

    const candidateUpdate: Record<string, any> = {
      onboarding_status: response === 'accepted' ? 'offer_accepted' : 'offer_declined',
      offer_responded_at: now,
    };
    if (confirmedJoiningDate) candidateUpdate.confirmed_joining_date = confirmedJoiningDate;
    await supabase.from('candidate_referrals').update(candidateUpdate).eq('id', invite.candidate_id);

    await logHrmActivity(supabase, invite.candidate_id, response === 'accepted' ? 'offer_accepted' : 'offer_declined', {
      invite_id: invite.id,
      letter_id: invite.letter_id || null,
      confirmed_joining_date: confirmedJoiningDate,
      decline_reason: declineReason,
      typed_signature_name: typedSignatureName,
    });

    const candidate = await loadCandidate(invite.candidate_id);
    const hr = await loadUser(candidate?.assigned_hr_id);
    const hrEmail = hr?.email || (await genericHrEmail());
    const name = escapeHtml(candidate?.candidate_name || 'The candidate');
    const role = escapeHtml(candidate?.candidate_role || '');
    let staffMail: Promise<void>;
    if (response === 'accepted') {
      staffMail = notifyStaff(
        hrEmail,
        `Offer accepted: ${candidate?.candidate_name || 'Candidate'}`,
        'Offer Accepted',
        `<p><strong>${name}</strong> has accepted the offer${role ? ` for <strong>${role}</strong>` : ''}.</p>
         ${confirmedJoiningDate ? `<p>Confirmed joining date: <strong>${escapeHtml(confirmedJoiningDate)}</strong></p>` : ''}
         ${typedSignatureName ? `<p>Signed as: ${escapeHtml(typedSignatureName)}</p>` : ''}`,
      );
    } else {
      staffMail = notifyStaff(
        hrEmail,
        `Offer declined: ${candidate?.candidate_name || 'Candidate'}`,
        'Offer Declined',
        `<p><strong>${name}</strong> has declined the offer${role ? ` for <strong>${role}</strong>` : ''}.</p>
         ${declineReason ? `<p>Reason: ${escapeHtml(declineReason)}</p>` : ''}`,
      );
    }

    let onboardingLinkSent = false;
    if (response === 'accepted' && process.env.HRM_AUTO_SEND_ONBOARDING_ON_ACCEPT !== 'false') {
      try {
        const result = await createDraftAndSendOnboardingInvite(supabase, {
          candidateId: invite.candidate_id,
          email: invite.email,
          sentBy: invite.sent_by || null,
          logPayload: { auto_sent_on_offer_accept: true },
        });
        onboardingLinkSent = result.emailSent;
      } catch (sendErr: any) {
        console.error('[PublicOnboarding] auto-send onboarding link failed:', sendErr?.message || sendErr);
      }
    }

    await staffMail;
    res.status(200).json({ ok: true, onboardingLinkSent });
  } catch (err) {
    return serverError(res, 'respondToOffer', err);
  }
};

// ─── Onboarding draft ────────────────────────────────────────────────────────

async function loadSubmissionForInvite(invite: any) {
  if (!invite.submission_id) return null;
  const { data } = await supabase.from('onboarding_submissions').select('*').eq('id', invite.submission_id).maybeSingle();
  if (!data) return null;
  if (data.candidate_id && data.candidate_id !== invite.candidate_id) return null;
  return data;
}

async function loadOpenComments(submissionId: string) {
  const { data } = await supabase
    .from('hrm_onboarding_review_comments')
    .select('id, step_key, field_key, comment, review_round, created_at')
    .eq('submission_id', submissionId)
    .is('resolved_at', null)
    .order('created_at', { ascending: true });
  return toCamelCase(data || []);
}

async function loadAcknowledgements(submissionId: string) {
  const { data } = await supabase
    .from('hrm_policy_acknowledgements')
    .select('policy_key, policy_version')
    .eq('submission_id', submissionId);
  return (data || []).map((a: any) => ({ policyKey: a.policy_key, policyVersion: a.policy_version }));
}

// GET /onboarding/:token/draft
export const getDraft = async (req: Request, res: Response) => {
  try {
    const invite = inviteOf(req);
    const submission = await loadSubmissionForInvite(invite);
    if (!submission) return fail(res, 409, 'no_submission', 'Your onboarding form is not ready yet. Please contact HR.');

    // First open → mark candidate opened (idempotent) and log it once.
    const flipped = await updateCandidateStatusIf(invite.candidate_id, ['invited'], 'opened');
    if (flipped) {
      await logHrmActivity(supabase, invite.candidate_id, 'onboarding_opened', {
        invite_id: invite.id,
        submission_id: submission.id,
      });
    }

    const [openComments, acknowledgements] = await Promise.all([
      loadOpenComments(submission.id),
      loadAcknowledgements(submission.id),
    ]);

    res.status(200).json({
      submissionId: submission.id,
      status: invite.status,
      reviewRound: submission.review_round || 0,
      data: submissionToCandidateData(submission),
      openComments,
      acknowledgements,
    });
  } catch (err) {
    return serverError(res, 'getDraft', err);
  }
};

// PATCH /onboarding/:token/draft
export const patchDraft = async (req: Request, res: Response) => {
  try {
    const invite = inviteOf(req);
    const allowed = await rateLimit(supabase, `pub:draft:${invite.id}`, 120, 600);
    if (!allowed) return fail(res, 429, 'rate_limited', 'Too many saves. Please wait a few minutes.');

    const step = req.body?.step as StepKey;
    const data = req.body?.data;
    if (!STEP_KEYS.includes(step)) return fail(res, 400, 'validation', 'Unknown step');
    const isArrayStep = ARRAY_STEPS.includes(step);
    if (isArrayStep ? !Array.isArray(data) : !isPlainObject(data)) {
      return fail(res, 400, 'validation', isArrayStep ? 'data must be an array' : 'data must be an object');
    }
    if (Buffer.byteLength(JSON.stringify(data), 'utf8') > MAX_STEP_PAYLOAD_BYTES) {
      return fail(res, 413, 'payload_too_large', 'This step is too large. Upload files instead of embedding them.');
    }

    const submission = await loadSubmissionForInvite(invite);
    if (!submission) return fail(res, 409, 'no_submission', 'Your onboarding form is not ready yet. Please contact HR.');

    const existing = parseJsonColumn(submission[step]);
    const knownPaths = collectPaths(existing);
    const stripped = stripHrFields(step, data, true);
    const sanitized = sanitizeCandidateValue(stripped, submission.id, knownPaths);
    const incomingSnake = toSnakeCase(sanitized);
    const nextValue = isArrayStep ? incomingSnake : preserveProtected(step, existing, incomingSnake);

    // Verify files referenced for the first time (already-stored paths were checked when added).
    const newPaths = Array.from(collectPaths(nextValue)).filter((p) => !knownPaths.has(p));
    if (newPaths.length > 0) {
      const rejected = await verifyNewUploads(newPaths);
      if (rejected.length > 0) {
        return res.status(422).json({
          error: `A file was rejected: ${rejected[0].reason}`,
          code: 'invalid_file',
          rejected: rejected.map((r) => ({ name: r.path.split('/').pop(), reason: r.reason })),
        });
      }
    }

    const updatedAt = new Date().toISOString();
    const { error } = await supabase
      .from('onboarding_submissions')
      .update({ [step]: nextValue, updated_at: updatedAt })
      .eq('id', submission.id);
    if (error) throw error;

    await updateCandidateStatusIf(invite.candidate_id, ['invited', 'opened'], 'in_progress');

    res.status(200).json({ ok: true, updatedAt });
  } catch (err) {
    return serverError(res, 'patchDraft', err);
  }
};

// ─── Documents ───────────────────────────────────────────────────────────────

// POST /onboarding/:token/upload-url
export const createUploadUrl = async (req: Request, res: Response) => {
  try {
    const invite = inviteOf(req);
    const allowed = await rateLimit(supabase, `pub:upload:${invite.id}`, 60, 600);
    if (!allowed) return fail(res, 429, 'rate_limited', 'Too many uploads. Please wait a few minutes.');

    const { fileName, contentType, size, docType } = req.body || {};
    if (!ALLOWED_UPLOAD_TYPES.includes(contentType)) {
      return fail(res, 400, 'validation', 'Only JPEG, PNG, WEBP images or PDF files are allowed');
    }
    const numericSize = Number(size);
    if (!Number.isFinite(numericSize) || numericSize <= 0 || numericSize > MAX_UPLOAD_BYTES) {
      return fail(res, 400, 'validation', 'File must be smaller than 10 MB');
    }
    const safeDocType = String(docType || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
    if (!safeDocType) return fail(res, 400, 'validation', 'docType is required');
    const safeName = String(fileName || 'document')
      .split(/[\\/]/).pop()!
      .replace(/[^a-zA-Z0-9_.-]/g, '_')
      .replace(/\.{2,}/g, '.')
      .replace(/^[.]+/, '')
      .slice(-100) || 'document';

    if (!invite.submission_id) return fail(res, 409, 'no_submission', 'Your onboarding form is not ready yet.');
    const path = `${invite.submission_id}/${safeDocType}/${crypto.randomUUID()}-${safeName}`;

    const { data, error } = await supabase.storage.from(DOCUMENTS_BUCKET).createSignedUploadUrl(path);
    if (error || !data) throw error || new Error('No signed upload URL returned');

    res.status(200).json({ path: data.path || path, signedUrl: data.signedUrl, token: data.token });
  } catch (err) {
    return serverError(res, 'createUploadUrl', err);
  }
};

// POST /onboarding/:token/download-url
export const createDownloadUrl = async (req: Request, res: Response) => {
  try {
    const invite = inviteOf(req);
    const path = req.body?.path;
    if (
      !invite.submission_id
      || typeof path !== 'string'
      || path.length > 512
      || !path.startsWith(`${invite.submission_id}/`)
      || path.includes('..')
      || path.includes('\\')
      // Paths issued by upload-url only contain these characters; rejecting the rest (notably `%`)
      // blocks encoded traversal such as `<id>/%2e%2e/<other>`.
      || !/^[A-Za-z0-9_.\/-]+$/.test(path)
    ) {
      return fail(res, 403, 'forbidden_path', 'You cannot access this file');
    }
    const { data, error } = await supabase.storage.from(DOCUMENTS_BUCKET).createSignedUrl(path, 300);
    if (error || !data?.signedUrl) return fail(res, 404, 'not_found', 'File not found');
    res.status(200).json({ url: data.signedUrl });
  } catch (err) {
    return serverError(res, 'createDownloadUrl', err);
  }
};

// POST /onboarding/:token/file-token
// Short-lived (2h) file access token so the candidate's own uploads can be shown via
// /api/view-file/onboarding-documents/<submissionId>/...?ft= (DESIGN §3). Scoped to the submission.
export const createFileAccessToken = async (req: Request, res: Response) => {
  try {
    const invite = inviteOf(req);
    if (!invite.submission_id) return fail(res, 409, 'no_submission', 'Your onboarding form is not ready yet.');
    const allowed = await rateLimit(supabase, `pub:filetoken:${invite.id}`, 60, 600);
    if (!allowed) return fail(res, 429, 'rate_limited', 'Too many requests. Please wait a few minutes.');
    const { token, expiresAt } = signFileAccessToken('c', String(invite.submission_id), {
      ttlSeconds: CANDIDATE_FILE_TOKEN_TTL_SECONDS,
    });
    res.status(200).json({ token, expiresAt });
  } catch (err) {
    return serverError(res, 'createFileAccessToken', err);
  }
};

// ─── Lookups ─────────────────────────────────────────────────────────────────

async function fetchJson(url: string, timeoutMs = 5000): Promise<any | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

// GET /onboarding/:token/lookups?kind=pincode|uniforms|ifsc&value=...
export const getLookups = async (req: Request, res: Response) => {
  try {
    const invite = inviteOf(req);
    const allowed = await rateLimit(supabase, `pub:lookup:${invite.id}`, 120, 600);
    if (!allowed) return fail(res, 429, 'rate_limited', 'Too many lookups. Please wait a few minutes.');

    const kind = String(req.query.kind || '');
    const value = String(req.query.value || '').trim();

    if (kind === 'pincode') {
      const pin = value.replace(/\D/g, '');
      if (pin.length !== 6) return fail(res, 400, 'validation', 'Pincode must be 6 digits');
      const data = await fetchJson(`https://api.postalpincode.in/pincode/${pin}`);
      const office = Array.isArray(data) && data[0]?.Status === 'Success' ? data[0]?.PostOffice?.[0] : null;
      if (!office) return fail(res, 404, 'not_found', 'Pincode not found');
      return res.status(200).json({
        city: office.District || office.Block || office.Name || '',
        state: office.State || '',
        district: office.District || '',
        country: office.Country || 'India',
      });
    }

    if (kind === 'ifsc') {
      const ifsc = value.toUpperCase();
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) return fail(res, 400, 'validation', 'Invalid IFSC code');
      const data = await fetchJson(`https://ifsc.razorpay.com/${ifsc}`);
      if (!data || !data.IFSC) return fail(res, 404, 'not_found', 'IFSC code not found');
      return res.status(200).json({
        ifsc: data.IFSC,
        bankName: data.BANK || '',
        branchName: data.BRANCH || '',
        city: data.CITY || '',
        state: data.STATE || '',
        address: data.ADDRESS || '',
      });
    }

    if (kind === 'uniforms') {
      let siteFilter: string | null = null;
      if (invite.submission_id) {
        const { data: sub } = await supabase
          .from('onboarding_submissions')
          .select('organization_id, organization')
          .eq('id', invite.submission_id)
          .maybeSingle();
        const org = parseJsonColumn(sub?.organization) || {};
        siteFilter = sub?.organization_id || org.organization_id || org.organizationId || null;
      }
      // Only the candidate's own site config: never enumerate every client site's configuration.
      const sitesPromise = siteFilter
        ? supabase.from('site_uniform_details_configs').select('organization_id, config_data').eq('organization_id', siteFilter)
        : Promise.resolve({ data: [] as any[] });
      const [{ data: sites }, { data: settings }] = await Promise.all([
        sitesPromise,
        supabase.from('settings').select('master_gents_uniforms, master_ladies_uniforms').eq('id', 'singleton').maybeSingle(),
      ]);
      // Same shapes as services/api.ts getAllSiteUniformDetails / getMasterGents|LadiesUniforms:
      // siteUniforms keyed by organizationId; masters are {pants, shirts} or null (client falls back to defaults).
      const siteUniforms: Record<string, any> = {};
      for (const s of sites || []) {
        siteUniforms[s.organization_id] = toCamelCase(parseJsonColumn(s.config_data)) || {};
      }
      const master = (raw: any) => {
        const parsed = toCamelCase(parseJsonColumn(raw));
        return parsed && Array.isArray(parsed.pants) && parsed.pants.length > 0 ? parsed : null;
      };
      return res.status(200).json({
        siteUniforms,
        gents: master(settings?.master_gents_uniforms),
        ladies: master(settings?.master_ladies_uniforms),
      });
    }

    return fail(res, 400, 'validation', 'Unknown lookup kind');
  } catch (err) {
    return serverError(res, 'getLookups', err);
  }
};

// ─── Policies / submit ───────────────────────────────────────────────────────

// POST /onboarding/:token/acknowledge
export const acknowledgePolicy = async (req: Request, res: Response) => {
  try {
    const invite = inviteOf(req);
    const { policyKey, policyVersion } = req.body || {};
    if (!REQUIRED_POLICY_KEYS.includes(policyKey)) return fail(res, 400, 'validation', 'Unknown policy');
    if (typeof policyVersion !== 'string' || !policyVersion || policyVersion.length > 40) {
      return fail(res, 400, 'validation', 'policyVersion is required');
    }
    if (!invite.submission_id) return fail(res, 409, 'no_submission', 'Your onboarding form is not ready yet.');

    const { error } = await supabase.from('hrm_policy_acknowledgements').upsert(
      {
        submission_id: invite.submission_id,
        policy_key: policyKey,
        policy_version: policyVersion,
        acknowledged_at: new Date().toISOString(),
        ip: clientIp(req),
      },
      { onConflict: 'submission_id,policy_key,policy_version' },
    );
    if (error) throw error;
    res.status(200).json({ ok: true });
  } catch (err) {
    return serverError(res, 'acknowledgePolicy', err);
  }
};

const isBlank = (v: any) => v === undefined || v === null || String(v).trim() === '';
const hasFile = (f: any) => isPlainObject(f) && typeof f.path === 'string' && f.path.length > 0;

function validateSubmission(row: any): string[] {
  const missing: string[] = [];
  const personal = toCamelCase(parseJsonColumn(row.personal)) || {};
  const address = toCamelCase(parseJsonColumn(row.address)) || {};
  const bank = toCamelCase(parseJsonColumn(row.bank)) || {};

  for (const f of ['firstName', 'lastName', 'dob', 'mobile', 'email']) {
    if (isBlank(personal[f])) missing.push(`personal.${f}`);
  }
  const present = address.present || {};
  for (const f of ['line1', 'city', 'state', 'pincode']) {
    if (isBlank(present[f])) missing.push(`address.present.${f}`);
  }
  if (isBlank(bank.accountNumber)) missing.push('bank.accountNumber');
  if (isBlank(bank.ifscCode)) missing.push('bank.ifscCode');
  if (!hasFile(personal.photo) && !hasFile(personal.idProofFront)) missing.push('personal.photoOrIdProof');
  return missing;
}

// POST /onboarding/:token/submit
export const submitOnboarding = async (req: Request, res: Response) => {
  try {
    const invite = inviteOf(req);
    const submission = await loadSubmissionForInvite(invite);
    if (!submission) return fail(res, 409, 'no_submission', 'Your onboarding form is not ready yet. Please contact HR.');

    const missing = validateSubmission(submission);
    const acks = await loadAcknowledgements(submission.id);
    const ackedKeys = new Set(acks.filter((a) => a.policyVersion === POLICY_VERSION).map((a) => a.policyKey));
    if (REQUIRED_POLICY_KEYS.some((k) => !ackedKeys.has(k))) missing.push('policies');
    if (missing.length > 0) {
      return res.status(422).json({ error: 'Some required details are missing', code: 'validation', missing });
    }

    const now = new Date().toISOString();

    // Claim the invite first so concurrent submits cannot double-process.
    const { data: claimed, error: claimErr } = await supabase
      .from('hrm_onboarding_invites')
      .update({ status: 'submitted', submitted_at: now, session_token_hash: null, session_expires_at: null, updated_at: now })
      .eq('id', invite.id)
      .in('status', ACTIVE_INVITE_STATUSES)
      .select('id');
    if (claimErr) throw claimErr;
    if (!claimed || claimed.length === 0) return fail(res, 409, 'used', 'This form has already been submitted');

    const isResubmission = invite.status === 'changes_requested';
    const reviewRound = (submission.review_round || 0) + 1;

    // Candidate has addressed all outstanding comments by resubmitting.
    await supabase
      .from('hrm_onboarding_review_comments')
      .update({ resolved_at: now })
      .eq('submission_id', submission.id)
      .is('resolved_at', null);

    const { error: subErr } = await supabase
      .from('onboarding_submissions')
      .update({ status: 'pending', review_round: reviewRound, updated_at: now })
      .eq('id', submission.id);
    if (subErr) {
      // Roll the invite back so the candidate can retry.
      await supabase.from('hrm_onboarding_invites')
        .update({ status: invite.status, submitted_at: invite.submitted_at || null, updated_at: new Date().toISOString() })
        .eq('id', invite.id);
      throw subErr;
    }

    await supabase
      .from('candidate_referrals')
      .update({ onboarding_status: 'submitted' })
      .eq('id', invite.candidate_id);

    await logHrmActivity(supabase, invite.candidate_id, 'onboarding_submitted', {
      invite_id: invite.id,
      submission_id: submission.id,
      review_round: reviewRound,
      resubmission: isResubmission,
    });

    // Notify assigned HR + referrer.
    const candidate = await loadCandidate(invite.candidate_id);
    const reviewLink = `${APP_URL}/#/onboarding/add/review?id=${submission.id}`;
    const name = escapeHtml(candidate?.candidate_name || 'A candidate');
    const role = escapeHtml(candidate?.candidate_role || '');
    const subject = `${isResubmission ? 'Onboarding resubmitted' : 'Onboarding submitted'}: ${candidate?.candidate_name || 'Candidate'}`;
    const body = `
      <p><strong>${name}</strong>${role ? ` (${role})` : ''} has ${isResubmission ? 'corrected and resubmitted' : 'submitted'} their onboarding form (review round ${reviewRound}).</p>
      <p><a href="${escapeHtml(reviewLink)}" style="display:inline-block;background:#006B3F;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;">Review submission</a></p>`;

    const hr = await loadUser(candidate?.assigned_hr_id);
    const hrEmail = hr?.email || (await genericHrEmail());
    const staffMails: Promise<void>[] = [
      notifyStaff(hrEmail, subject, isResubmission ? 'Onboarding Resubmitted' : 'Onboarding Submitted', body),
    ];

    const referrer = await loadUser(candidate?.created_by);
    if (referrer?.email && referrer.email !== hrEmail) {
      staffMails.push(notifyStaff(
        referrer.email,
        `Referral update: ${candidate?.candidate_name || 'Candidate'} submitted onboarding`,
        'Referral Update',
        `<p>Your referral <strong>${name}</strong> has ${isResubmission ? 'resubmitted' : 'submitted'} their onboarding details. HR will now verify them.</p>`,
      ));
    }

    await Promise.all(staffMails);
    res.status(200).json({ ok: true });
  } catch (err) {
    return serverError(res, 'submitOnboarding', err);
  }
};
