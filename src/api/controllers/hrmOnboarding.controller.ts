/**
 * Authenticated HR endpoints for candidate self-onboarding.
 * See docs/candidate-onboarding/CONTRACT.md §4. Mounted in src/api/routes/hrm.routes.ts (after authMiddleware).
 *
 * Lifecycle handled here:
 *   send offer → (candidate accepts publicly) → send onboarding link → (candidate fills + submits)
 *   → request changes ↺ → verify (employee + login created) → mark joined
 */
import { Request, Response } from 'express';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';
import {
  createInvite,
  rotateInviteToken,
  buildPublicLink,
  APP_URL,
} from '../lib/candidateToken.js';
import { createDraftAndSendOnboardingInvite, logHrmActivity } from '../lib/onboardingInviteService.js';
import { sendHrmOnboardingEmail } from '../lib/hrmOnboardingEmails.js';
import type { HrmOnboardingEmailKind, HrmOnboardingEmailVars } from '../lib/hrmOnboardingEmails.js';
import { moveStage, letterPdfAttachment } from './hrm.controller.js';

dotenv.config();
dotenv.config({ path: '.env.local' });

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

let serviceClient: SupabaseClient | null = null;
const getSupabase = (): SupabaseClient => {
  if (!serviceClient) {
    serviceClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }
  return serviceClient;
};

// Helper: Convert snake_case db keys to camelCase API response keys (same as hrm.controller.ts)
const toCamelCase = (obj: any): any => {
  if (Array.isArray(obj)) return obj.map(toCamelCase);
  if (obj !== null && typeof obj === 'object') {
    return Object.keys(obj).reduce((acc: any, key) => {
      const camelKey = key.replace(/_([a-z])/g, (_, char) => char.toUpperCase());
      acc[camelKey] = toCamelCase(obj[key]);
      return acc;
    }, {});
  }
  return obj;
};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Roles permitted to drive the candidate onboarding pipeline (mirrors the hrm RLS role lists). */
const HR_ROLES = [
  'admin', 'super_admin', 'superadmin', 'developer', 'management',
  'hr', 'hr_ops', 'hr_manager', 'hr_head', 'hr_recruitment', 'recruiter',
];

/**
 * Least privilege: verification may only assign basic employee (frontline / site) roles.
 * Elevated roles (HR, admin, management, finance, …) are never granted at onboarding — they go
 * through the normal user-management access process later. Override with a comma-separated
 * HRM_ONBOARDING_ASSIGNABLE_ROLES env var; only ids that also exist in public.roles are offered.
 */
const DEFAULT_ASSIGNABLE_EMPLOYEE_ROLES = [
  'field_staff', 'technician', 'multitech', 'hvac_technician', 'plumber', 'plumber_carpenter',
  'technical_reliever', 'electrician', 'security_guard', 'housekeeping', 'supervisor', 'site_supervisor',
];
/** Never assignable on verify, even if listed in the env override. */
const NEVER_ASSIGNABLE_ROLE_PATTERN = /(admin|developer|management|director|manager|finance|hr|recruit|kiosk|unverified)/i;

const STEP_KEYS = [
  'personal', 'address', 'organization', 'family', 'education', 'bank',
  'uan', 'esi', 'gmc', 'uniforms', 'documents', 'policies',
];

/** Candidate onboarding_status values from which (re)sending an onboarding link is normal. */
const LINK_SENDABLE_STATUSES = ['offer_accepted', 'invited', 'opened', 'in_progress', 'expired', 'revoked'];
/** States after which a fresh onboarding link must never be issued. */
const LINK_BLOCKED_STATUSES = ['verified', 'joined'];
/** onboarding_submissions.status values meaning "submitted, awaiting HR verification". */
const SUBMITTED_STATUSES = ['pending', 'submitted'];

/** Default role for employees created from candidate self-onboarding (same default used by biometric auto-enrolment). */
const DEFAULT_EMPLOYEE_ROLE = 'field_staff';

/** Columns safe to expose for invites — never token/otp/session hashes. */
const INVITE_PUBLIC_COLUMNS =
  'id, purpose, status, email, expires_at, sent_at, opened_at, submitted_at, verified_at, resend_count, reopened_count, last_reopened_at, created_at';

const DAY_MS = 24 * 3600 * 1000;

/** Employee roles HR may assign on verify: allow-list ∩ existing roles, minus anything privileged. */
async function getAssignableEmployeeRoles(): Promise<{ id: string; displayName: string }[]> {
  const configured = (process.env.HRM_ONBOARDING_ASSIGNABLE_ROLES || '')
    .split(',').map((r) => r.trim().toLowerCase()).filter(Boolean);
  const allowList = (configured.length ? configured : DEFAULT_ASSIGNABLE_EMPLOYEE_ROLES)
    .filter((r) => !NEVER_ASSIGNABLE_ROLE_PATTERN.test(r));
  if (!allowList.length) return [];
  const { data, error } = await getSupabase().from('roles').select('id, display_name').in('id', allowList);
  if (error) throw error;
  const rows = (data || []).map((r: any) => ({ id: String(r.id), displayName: String(r.display_name || r.id) }));
  // Keep allow-list order so the default employee role comes first.
  return rows.sort((a, b) => allowList.indexOf(a.id.toLowerCase()) - allowList.indexOf(b.id.toLowerCase()));
}

/** Picks the assignable role matching the designation (by id or display name), else the default employee role. */
function suggestEmployeeRole(designation: string | null | undefined, roles: { id: string; displayName: string }[]): string | null {
  if (!roles.length) return null;
  const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const d = norm(String(designation || ''));
  if (d) {
    const match = roles.find((r) => norm(r.id) === d || norm(r.displayName) === d)
      || roles.find((r) => d.includes(norm(r.displayName)) || d.includes(norm(r.id)));
    if (match) return match.id;
  }
  return roles.find((r) => r.id === DEFAULT_EMPLOYEE_ROLE)?.id || roles[0].id;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Verifies the caller has an HR/admin role. Returns the actor's public.users id (== auth user id) or null after responding 403. */
export async function requireHrActor(req: Request, res: Response): Promise<string | null> {
  const actorId: string | undefined = (req as any).user?.id;
  if (!actorId) {
    res.status(401).json({ error: 'Not authenticated' });
    return null;
  }
  const { data: user } = await getSupabase().from('users').select('role_id').eq('id', actorId).maybeSingle();
  if (!user || !HR_ROLES.includes(String(user.role_id || '').toLowerCase())) {
    res.status(403).json({ error: 'Only HR / admin users can manage candidate onboarding', code: 'forbidden' });
    return null;
  }
  return actorId;
}

const toInviteDto = (invite: any) => invite && ({
  id: invite.id,
  purpose: invite.purpose,
  status: invite.status,
  email: invite.email,
  expiresAt: invite.expires_at,
  sentAt: invite.sent_at,
  openedAt: invite.opened_at,
  submittedAt: invite.submitted_at,
  resendCount: invite.resend_count || 0,
  reopenedCount: invite.reopened_count || 0,
});

const parseTtl = (value: any): number | undefined => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n <= 60 ? Math.round(n) : undefined;
};

const isEmail = (value: any): boolean => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

/** Reads a field from a JSONB step object that may be stored snake_case or camelCase. */
const pick = (obj: any, snake: string, camel: string): any => {
  if (!obj || typeof obj !== 'object') return undefined;
  const v = obj[snake] ?? obj[camel];
  return v === '' ? undefined : v;
};

async function getCandidate(id: string) {
  const { data, error } = await getSupabase().from('candidate_referrals').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
}

async function getHrContact(candidate: any): Promise<string> {
  let hrContact = process.env.HR_CONTACT_EMAIL || '';
  if (candidate?.assigned_hr_id) {
    const { data: hr } = await getSupabase()
      .from('users').select('name, email').eq('id', candidate.assigned_hr_id).maybeSingle();
    if (hr?.email) hrContact = hr.name ? `${hr.name} (${hr.email})` : hr.email;
  }
  return hrContact;
}

/** Sends a templated candidate email; failures are logged but do not fail the HR action (the link is returned to HR). */
async function trySendEmail(to: string, kind: HrmOnboardingEmailKind, vars: HrmOnboardingEmailVars, attachments?: any[]): Promise<boolean> {
  try {
    await sendHrmOnboardingEmail(getSupabase(), { to, kind, vars, attachments });
    return true;
  } catch (err: any) {
    console.error(`[HRM Onboarding] Failed to send ${kind} email to ${to}:`, err?.message || err);
    return false;
  }
}

/** Mirrors isSouthWallCompany + generateEmployeeId in store/onboardingStore.ts (client-only module, not importable server-side). */
function isSouthWallCompany(companyOrSiteName?: string | null): boolean {
  if (!companyOrSiteName) return false;
  const lower = companyOrSiteName.toLowerCase();
  const isFacilityOrTechnical =
    lower.includes('plumber') || lower.includes('electrician') || lower.includes('technician') ||
    lower.includes('carpenter') || lower.includes('painter') || lower.includes('stp') || lower.includes('wtp') ||
    lower.includes('facility');
  if (isFacilityOrTechnical && !lower.includes('south wall') && !lower.includes('southwall') && !lower.includes('swllp') && !lower.includes('comp_1774527590821')) {
    return false;
  }
  const keywords = [
    'south wall', 'southwall', 'south-wall', 'swllp', 'comp_1774527590821', 'akshaya patra', 'uber verdant',
    'gk_ispat', 'gk ispat', 'iskcon', 'habitat_aura', 'habitat aura', 'keshav_setlur', 'keshav setlur',
    'nikoo_homes', 'nikoo homes', 'brigade_jacaranda', 'brigade jacaranda', 'brigade_laburnum', 'brigade laburnum',
    'dsr_eden_greens', 'dsr eden greens', 'global_edifice_infra', 'global edifice', 'habitat_eden_heights', 'eden heights',
    'icon_sanctury', 'icon sanctuary', 'nadathur_fame_india', 'nadathur', 'paliwal_ttn', 'paliwal', 'purva_sunshine',
    'purva sunshine', 'raja_ritz_avenue', 'raja ritz', 'serene_brigade', 'shriram_smrithi', 'shriram smrithi',
    'shriram_spurthi', 'shriram spurthi', 'sjr_spencer', 'sjr spencer', 'snn_spiritua', 'snn spiritua',
    'birla alokya', 'birla_alokya', 'birla', 'brigade cornerstone utopia', 'brigade_cornerstone_utopia', 'cornerstone utopia', 'utopia', 'bcu serene', 'bcu',
  ];
  return keywords.some(kw => lower.includes(kw)) || lower.startsWith('sw-') || lower === 'sw';
}

async function generateUniqueEmployeeId(companyOrSiteName?: string | null): Promise<string> {
  const prefix = isSouthWallCompany(companyOrSiteName) ? 'SW' : 'PARA';
  for (let attempt = 0; attempt < 10; attempt++) {
    const candidateId = `${prefix}-${Math.floor(1000 + Math.random() * 9000)}`;
    const { count } = await getSupabase()
      .from('onboarding_submissions')
      .select('id', { count: 'exact', head: true })
      .eq('employee_id', candidateId);
    if (!count) return candidateId;
  }
  return `${prefix}-${Date.now().toString().slice(-6)}`;
}

/** Insert/update on public.users, dropping columns that do not exist (same retry approach as api.createUser). */
async function writeUserRow(mode: 'upsert' | 'update', row: Record<string, any>, userId: string) {
  const supabase = getSupabase();
  let current = { ...row };
  let lastError: any = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = mode === 'upsert'
      ? await supabase.from('users').upsert({ id: userId, ...current }, { onConflict: 'id' })
      : await supabase.from('users').update(current).eq('id', userId);
    lastError = res.error;
    if (!lastError) return;
    const missing = lastError.message?.match(/Could not find the '([^']+)' column/i)?.[1];
    if (missing && missing in current) {
      console.warn(`[HRM Onboarding] users.${missing} column missing; retrying without it.`);
      delete current[missing];
      continue;
    }
    break;
  }
  if (lastError) throw new Error(`Failed to write employee profile: ${lastError.message}`);
}

/** "jo***@example.com" — enough for HR to recognise the account without exposing the full address. */
function maskEmail(email: string): string {
  const [local, domain] = String(email || '').split('@');
  if (!domain) return '***';
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

/** Thrown when the login email already belongs to an account HR has not explicitly confirmed linking to. */
class ExistingAccountError extends Error {
  constructor(public existingAccount: { id: string; name: string | null; maskedEmail: string; roleId: string | null }) {
    super('An account already exists for this email address');
  }
}

/**
 * Finds or creates the auth user + public.users row for the employee.
 * Server-side equivalent of the admin-create-user edge function (auth.admin.createUser with email_confirm=true,
 * then profile row) plus approve_user RPC's joining/leave-opening-date defaults.
 *
 * An account that already exists for the email is only reused when its id is in `confirmedUserIds`
 * (HR explicitly confirmed the link, or it is already this candidate's linked account); otherwise
 * ExistingAccountError is thrown — a candidate must never be silently attached to someone else's account.
 */
async function ensureEmployeeUser(params: {
  email: string; name: string; phone?: string | null; gender?: string | null; dob?: string | null;
  organizationId?: string | null; organizationName?: string | null; joiningDate: string; roleId: string;
  confirmedUserIds: string[];
}): Promise<{ userId: string; created: boolean; linkedExisting: boolean }> {
  const supabase = getSupabase();
  const email = params.email.trim().toLowerCase();
  const isConfirmed = (userId: string) => params.confirmedUserIds.includes(userId);

  // 1. Existing profile by email → reuse only when confirmed (never downgrade/change an existing role except 'unverified').
  //    Escape LIKE wildcards and compare exactly, so "a_b@x.com" can never match "axb@x.com".
  const emailPattern = email.replace(/[\\%_]/g, (c) => `\\${c}`);
  const { data: matches, error: existingErr } = await supabase
    .from('users').select('id, name, email, role_id, joining_date').ilike('email', emailPattern).limit(10);
  if (existingErr) throw existingErr;
  const existing = (matches || []).find((u: any) => String(u.email || '').trim().toLowerCase() === email);
  if (existing?.id) {
    if (!isConfirmed(existing.id)) {
      throw new ExistingAccountError({
        id: existing.id, name: existing.name || null, maskedEmail: maskEmail(existing.email || email), roleId: existing.role_id || null,
      });
    }
    const patch: Record<string, any> = { updated_at: new Date().toISOString() };
    if (!existing.role_id || existing.role_id === 'unverified') patch.role_id = params.roleId;
    if (!existing.joining_date) patch.joining_date = params.joiningDate;
    await writeUserRow('update', patch, existing.id);
    return { userId: existing.id, created: false, linkedExisting: true };
  }

  // 2. Auth user (or recover the id of an auth user that exists without a profile row).
  let userId: string | null = null;
  let created = false;
  const { data: authData, error: authError } = await supabase.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { name: params.name },
  });
  if (authData?.user?.id) {
    userId = authData.user.id;
    created = true;
  } else if (authError && /already|registered|exists/i.test(authError.message || '')) {
    const { data: linkData, error: linkErr } = await supabase.auth.admin.generateLink({ type: 'magiclink', email });
    if (linkErr || !linkData?.user?.id) throw new Error(`Auth user exists but could not be resolved: ${linkErr?.message || 'unknown'}`);
    if (!isConfirmed(linkData.user.id)) {
      const meta: any = linkData.user.user_metadata || {};
      throw new ExistingAccountError({
        id: linkData.user.id, name: meta.name || meta.full_name || null, maskedEmail: maskEmail(email), roleId: null,
      });
    }
    userId = linkData.user.id;
  } else {
    throw new Error(`Failed to create login: ${authError?.message || 'unknown error'}`);
  }

  // 3. Profile row (handle_new_user trigger may already have inserted it as 'unverified').
  const jd = params.joiningDate;
  await writeUserRow('upsert', {
    name: params.name,
    email,
    phone: params.phone || null,
    gender: params.gender || null,
    date_of_birth: params.dob || null,
    role_id: params.roleId,
    organization_id: params.organizationId || null,
    organization_name: params.organizationName || null,
    joining_date: jd,
    earned_leave_opening_date: jd,
    sick_leave_opening_date: jd,
    comp_off_opening_date: jd,
    floating_leave_opening_date: jd,
    child_care_leave_opening_date: jd,
    passcode: String(Math.floor(1000 + Math.random() * 9000)),
    updated_at: new Date().toISOString(),
  }, userId as string);

  return { userId: userId as string, created, linkedExisting: !created };
}

/** Invokes the existing moveStage express handler with a synthetic req/res so all its side effects run. */
export function invokeMoveStage(
  user: any, candidateId: string, stage: string, reason: string,
  internalOptions: {
    suppressCandidateWelcome?: boolean; skipOfferDraft?: boolean; joiningDate?: string; skipFeedbackGuard?: boolean;
  } = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    let statusCode = 200;
    const fakeRes: any = {
      status(code: number) { statusCode = code; return fakeRes; },
      json(body: any) { resolve({ status: statusCode, body }); return fakeRes; },
    };
    const fakeReq: any = { params: { id: candidateId }, body: { stage, reason }, user, internalOptions };
    Promise.resolve(moveStage(fakeReq, fakeRes)).catch((err: any) => resolve({ status: 500, body: { error: err?.message } }));
  });
}

// ---------------------------------------------------------------------------
// GET /candidates/:id/onboarding
// ---------------------------------------------------------------------------
export const getCandidateOnboarding = async (req: Request, res: Response) => {
  try {
    if (!(await requireHrActor(req, res))) return;
    const supabase = getSupabase();
    const { id } = req.params;

    const candidate = await getCandidate(id);
    if (!candidate) return res.status(404).json({ error: 'Candidate not found' });

    const { data: invites, error: invErr } = await supabase
      .from('hrm_onboarding_invites')
      .select(INVITE_PUBLIC_COLUMNS)
      .eq('candidate_id', id)
      .order('created_at', { ascending: false });
    if (invErr) throw invErr;

    const submissionId: string | null = candidate.onboarding_submission_id || null;
    let reviewRound = 0;
    let openComments: any[] = [];
    if (submissionId) {
      const { data: submission } = await supabase
        .from('onboarding_submissions').select('id, review_round').eq('id', submissionId).maybeSingle();
      reviewRound = submission?.review_round || 0;
      const { data: comments } = await supabase
        .from('hrm_onboarding_review_comments')
        .select('*')
        .eq('submission_id', submissionId)
        .is('resolved_at', null)
        .order('created_at', { ascending: true });
      openComments = comments || [];
    }

    const { data: offerResponse } = await supabase
      .from('hrm_offer_responses')
      .select('id, invite_id, letter_id, response, decline_reason, confirmed_joining_date, typed_signature_name, responded_at')
      .eq('candidate_id', id)
      .order('responded_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    res.status(200).json({
      onboardingStatus: candidate.onboarding_status || 'not_sent',
      invites: (invites || []).map(toInviteDto),
      submissionId,
      reviewRound,
      openComments: toCamelCase(openComments),
      offerResponse: offerResponse ? toCamelCase(offerResponse) : undefined,
      confirmedJoiningDate: candidate.confirmed_joining_date || undefined,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// ---------------------------------------------------------------------------
// POST /candidates/:id/send-offer
// ---------------------------------------------------------------------------
export const sendOffer = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const supabase = getSupabase();
    const { id } = req.params;
    const { letterId, email, ttlDays } = req.body || {};

    const candidate = await getCandidate(id);
    if (!candidate) return res.status(404).json({ error: 'Candidate not found' });
    if (LINK_BLOCKED_STATUSES.includes(candidate.onboarding_status)) {
      return res.status(409).json({ error: 'Candidate is already verified/joined', code: 'invalid_state' });
    }

    if (email !== undefined && email !== null && email !== '' && !isEmail(email)) {
      return res.status(400).json({ error: 'Invalid email address', code: 'invalid_email' });
    }
    const targetEmail = String(email || candidate.candidate_email || '').trim();
    if (!isEmail(targetEmail)) {
      return res.status(400).json({ error: 'Candidate email address is required', code: 'email_required' });
    }

    // Offer letter: explicit id, else latest non-revoked offer letter for the candidate.
    let letterQuery = supabase
      .from('hrm_letters')
      .select('id, ref_number, status, letter_type, pdf_path')
      .eq('candidate_id', id)
      .eq('letter_type', 'offer')
      .neq('status', 'revoked');
    letterQuery = letterId ? letterQuery.eq('id', letterId) : letterQuery.order('issued_at', { ascending: false, nullsFirst: false });
    const { data: letters, error: letterErr } = await letterQuery.limit(5);
    if (letterErr) throw letterErr;
    // Prefer an issued (approved) letter over drafts — same rule the public offer page uses.
    const letter = letters?.find((l: any) => l.status === 'issued') || letters?.[0];
    if (!letter) {
      return res.status(409).json({ error: 'No offer letter found for this candidate. Create the offer letter first.', code: 'offer_letter_missing' });
    }

    if (email && targetEmail !== candidate.candidate_email) {
      await supabase.from('candidate_referrals').update({ candidate_email: targetEmail }).eq('id', id);
    }

    const { invite, rawToken } = await createInvite(supabase, {
      candidateId: id,
      purpose: 'offer',
      email: targetEmail,
      mobile: candidate.candidate_mobile || null,
      letterId: letter.id,
      sentBy: actorId,
      ttlDays: parseTtl(ttlDays),
    });
    const link = buildPublicLink('offer', rawToken);

    await supabase.from('candidate_referrals').update({ onboarding_status: 'offer_pending' }).eq('id', id);

    // Sending the offer puts the candidate in the 'offer' stage (timeline + offer reports). The offer
    // letter already exists, so no second draft; HR chose to send it, so the feedback guard is bypassed.
    let stageWarning: string | undefined;
    const stage = candidate.current_stage || 'new';
    if (stage === 'interview' || stage === 'shortlisted') {
      const result = await invokeMoveStage((req as any).user, id, 'offer', 'Offer sent to candidate', {
        skipOfferDraft: true,
        skipFeedbackGuard: true,
      });
      if (result.status >= 400) {
        stageWarning = result.body?.error || 'Could not move the candidate to the offer stage';
        console.error(`[HRM Onboarding] sendOffer: stage move to offer failed for ${id}:`, stageWarning);
      }
    }

    // One email per offer: the accept link with the issued offer letter PDF attached.
    const attachment = letter.status === 'issued' ? await letterPdfAttachment(letter) : null;
    const emailSent = await trySendEmail(targetEmail, 'offer_invite', {
      candidate_name: candidate.candidate_name || '',
      candidate_role: candidate.candidate_role || '',
      link,
      expires_at: invite.expires_at,
      hr_contact: await getHrContact(candidate),
      joining_date: candidate.confirmed_joining_date || candidate.joining_date || '',
      letter_attached: !!attachment,
    }, attachment ? [attachment] : undefined);

    await logHrmActivity(supabase, id, 'offer_link_sent', {
      invite_id: invite.id, letter_id: letter.id, ref_number: letter.ref_number, email: targetEmail,
      expires_at: invite.expires_at, email_sent: emailSent,
    }, actorId);

    res.status(200).json({ invite: toInviteDto(invite), link, emailSent, ...(stageWarning ? { stageWarning } : {}) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// ---------------------------------------------------------------------------
// POST /candidates/:id/send-onboarding-link
// ---------------------------------------------------------------------------
export const sendOnboardingLink = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const supabase = getSupabase();
    const { id } = req.params;
    const { email, ttlDays, overrideReason } = req.body || {};

    const candidate = await getCandidate(id);
    if (!candidate) return res.status(404).json({ error: 'Candidate not found' });

    const status = candidate.onboarding_status || 'not_sent';
    if (LINK_BLOCKED_STATUSES.includes(status)) {
      return res.status(409).json({ error: 'Candidate onboarding is already verified', code: 'invalid_state' });
    }
    const override = typeof overrideReason === 'string' ? overrideReason.trim() : '';
    if (!LINK_SENDABLE_STATUSES.includes(status) && !override) {
      return res.status(409).json({ error: 'The candidate has not accepted the offer yet', code: 'offer_not_accepted' });
    }

    if (email !== undefined && email !== null && email !== '' && !isEmail(email)) {
      return res.status(400).json({ error: 'Invalid email address', code: 'invalid_email' });
    }
    const targetEmail = String(email || candidate.candidate_email || '').trim();
    if (!isEmail(targetEmail)) {
      return res.status(400).json({ error: 'Candidate email address is required', code: 'email_required' });
    }
    if (email && targetEmail !== candidate.candidate_email) {
      await supabase.from('candidate_referrals').update({ candidate_email: targetEmail }).eq('id', id);
    }

    const overridden = !LINK_SENDABLE_STATUSES.includes(status) && !!override;

    // Logs onboarding_link_sent (once, incl. any override reason) and sets onboarding_status='invited'.
    const { invite, link, submissionId, emailSent } = await createDraftAndSendOnboardingInvite(supabase, {
      candidateId: id,
      email: targetEmail,
      sentBy: actorId,
      ttlDays: parseTtl(ttlDays),
      logPayload: overridden ? { override: true, override_reason: override, previous_status: status } : undefined,
    });

    res.status(200).json({ invite: toInviteDto(invite), link, submissionId, emailSent });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// ---------------------------------------------------------------------------
// POST /candidates/:id/resend-onboarding-link
// ---------------------------------------------------------------------------
export const resendOnboardingLink = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const supabase = getSupabase();
    const { id } = req.params;
    const ttl = parseTtl(req.body?.ttlDays);

    const candidate = await getCandidate(id);
    if (!candidate) return res.status(404).json({ error: 'Candidate not found' });

    const { data: invites, error } = await supabase
      .from('hrm_onboarding_invites')
      .select('id, status, email, submission_id')
      .eq('candidate_id', id)
      .eq('purpose', 'onboarding')
      .in('status', ['pending', 'opened', 'changes_requested', 'expired'])
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) throw error;
    const current = invites?.[0];
    if (!current) {
      return res.status(404).json({ error: 'No active onboarding link to resend. Send a new link instead.', code: 'no_active_invite' });
    }

    const { invite, rawToken } = await rotateInviteToken(supabase, current.id, ttl);
    const link = buildPublicLink('onboarding', rawToken);

    if (current.status === 'expired' || candidate.onboarding_status === 'expired') {
      await supabase.from('candidate_referrals').update({ onboarding_status: 'invited' }).eq('id', id);
    }

    const emailSent = await trySendEmail(invite.email, 'onboarding_invite', {
      candidate_name: candidate.candidate_name || '',
      candidate_role: candidate.candidate_role || '',
      link,
      expires_at: invite.expires_at,
      hr_contact: await getHrContact(candidate),
      joining_date: candidate.confirmed_joining_date || candidate.joining_date || '',
    });

    await logHrmActivity(supabase, id, 'onboarding_link_resent', {
      invite_id: invite.id, email: invite.email, expires_at: invite.expires_at,
      resend_count: invite.resend_count, email_sent: emailSent,
    }, actorId);

    res.status(200).json({ invite: toInviteDto(invite), link, emailSent });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// ---------------------------------------------------------------------------
// DELETE /candidates/:id/onboarding-link
// ---------------------------------------------------------------------------
export const revokeOnboardingLink = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const supabase = getSupabase();
    const { id } = req.params;

    const candidate = await getCandidate(id);
    if (!candidate) return res.status(404).json({ error: 'Candidate not found' });
    if (LINK_BLOCKED_STATUSES.includes(candidate.onboarding_status)) {
      return res.status(409).json({ error: 'Candidate onboarding is already verified', code: 'invalid_state' });
    }

    const { data: revoked, error } = await supabase
      .from('hrm_onboarding_invites')
      .update({
        status: 'revoked',
        session_token_hash: null,
        session_expires_at: null,
        otp_hash: null,
        otp_expires_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('candidate_id', id)
      .in('status', ['pending', 'opened', 'changes_requested'])
      .select('id');
    if (error) throw error;

    await supabase.from('candidate_referrals').update({ onboarding_status: 'revoked' }).eq('id', id);

    await logHrmActivity(supabase, id, 'onboarding_link_revoked', {
      invite_ids: (revoked || []).map((r: any) => r.id),
    }, actorId);

    res.status(200).json({ ok: true });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// ---------------------------------------------------------------------------
// POST /onboarding/:submissionId/request-changes
// ---------------------------------------------------------------------------
export const requestOnboardingChanges = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const supabase = getSupabase();
    const { submissionId } = req.params;
    const rawComments = Array.isArray(req.body?.comments) ? req.body.comments : [];

    const comments = rawComments
      .map((c: any) => ({
        stepKey: String(c?.stepKey || '').trim(),
        fieldKey: c?.fieldKey ? String(c.fieldKey).trim() : null,
        comment: String(c?.comment || '').trim(),
      }))
      .filter((c: any) => c.comment);
    if (comments.length === 0) {
      return res.status(400).json({ error: 'At least one comment is required', code: 'comments_required' });
    }
    const badStep = comments.find((c: any) => !STEP_KEYS.includes(c.stepKey));
    if (badStep) {
      return res.status(400).json({ error: `Invalid stepKey "${badStep.stepKey}"`, code: 'invalid_step' });
    }

    const { data: submission, error: subErr } = await supabase
      .from('onboarding_submissions')
      .select('id, status, review_round, candidate_id, source')
      .eq('id', submissionId)
      .maybeSingle();
    if (subErr) throw subErr;
    if (!submission) return res.status(404).json({ error: 'Submission not found' });
    if (!submission.candidate_id) {
      return res.status(400).json({ error: 'Not a candidate self-onboarding submission', code: 'not_candidate_submission' });
    }
    if (!SUBMITTED_STATUSES.includes(submission.status)) {
      return res.status(409).json({ error: `Submission is not awaiting review (status: ${submission.status})`, code: 'invalid_state' });
    }

    const { data: invites, error: invErr } = await supabase
      .from('hrm_onboarding_invites')
      .select('*')
      .eq('submission_id', submissionId)
      .eq('purpose', 'onboarding')
      .neq('status', 'revoked')
      .order('created_at', { ascending: false })
      .limit(1);
    if (invErr) throw invErr;
    const invite = invites?.[0];
    if (!invite) return res.status(404).json({ error: 'No onboarding invite found for this submission', code: 'no_invite' });

    const reviewRound = Math.max(1, submission.review_round || 0);
    const { error: insErr } = await supabase.from('hrm_onboarding_review_comments').insert(
      comments.map((c: any) => ({
        submission_id: submissionId,
        candidate_id: submission.candidate_id,
        step_key: c.stepKey,
        field_key: c.fieldKey,
        comment: c.comment,
        review_round: reviewRound,
        created_by: actorId,
      })),
    );
    if (insErr) throw insErr;

    // Reopen the invite; expiry = max(current expiry, now + 7 days).
    const now = Date.now();
    const currentExpiry = new Date(invite.expires_at).getTime() || 0;
    const ttlDays = Math.max(7, Math.ceil((currentExpiry - now) / DAY_MS));
    const { error: reopenErr } = await supabase
      .from('hrm_onboarding_invites')
      .update({
        status: 'changes_requested',
        reopened_count: (invite.reopened_count || 0) + 1,
        last_reopened_at: new Date(now).toISOString(),
        updated_at: new Date(now).toISOString(),
      })
      .eq('id', invite.id);
    if (reopenErr) throw reopenErr;

    // Raw tokens are never stored, so a fresh link is issued (status stays 'changes_requested').
    const { invite: rotated, rawToken } = await rotateInviteToken(supabase, invite.id, ttlDays);
    const link = buildPublicLink('onboarding', rawToken);

    await supabase.from('onboarding_submissions').update({ status: 'draft' }).eq('id', submissionId);
    await supabase.from('candidate_referrals').update({ onboarding_status: 'changes_requested' }).eq('id', submission.candidate_id);

    const candidate = await getCandidate(submission.candidate_id);
    const emailSent = await trySendEmail(rotated.email, 'changes_requested', {
      candidate_name: candidate?.candidate_name || '',
      candidate_role: candidate?.candidate_role || '',
      link,
      expires_at: rotated.expires_at,
      hr_contact: await getHrContact(candidate),
      joining_date: candidate?.confirmed_joining_date || candidate?.joining_date || '',
      comments: comments.map((c: any) => ({ stepKey: c.stepKey, fieldKey: c.fieldKey, comment: c.comment })),
    });

    await logHrmActivity(supabase, submission.candidate_id, 'onboarding_changes_requested', {
      submission_id: submissionId, invite_id: invite.id, review_round: reviewRound,
      comment_count: comments.length, steps: Array.from(new Set(comments.map((c: any) => c.stepKey))),
      email_sent: emailSent,
    }, actorId);

    res.status(200).json({ ok: true, reviewRound });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// ---------------------------------------------------------------------------
// POST /onboarding/:submissionId/verify
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// GET /onboarding/assignable-roles?candidateId=
// ---------------------------------------------------------------------------
export const getAssignableRoles = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const roles = await getAssignableEmployeeRoles();
    let designation: string | null = null;
    const candidateId = typeof req.query.candidateId === 'string' ? req.query.candidateId : '';
    if (candidateId) {
      const candidate = await getCandidate(candidateId);
      designation = candidate?.candidate_role || null;
    }
    res.status(200).json({ roles, suggestedRoleId: suggestEmployeeRole(designation, roles) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const verifyOnboarding = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const supabase = getSupabase();
    const { submissionId } = req.params;

    const { data: submission, error: subErr } = await supabase
      .from('onboarding_submissions')
      .select('*')
      .eq('id', submissionId)
      .maybeSingle();
    if (subErr) throw subErr;
    if (!submission) return res.status(404).json({ error: 'Submission not found' });
    if (!submission.candidate_id) {
      return res.status(400).json({ error: 'Not a candidate self-onboarding submission', code: 'not_candidate_submission' });
    }

    const candidate = await getCandidate(submission.candidate_id);
    if (!candidate) return res.status(404).json({ error: 'Candidate not found' });

    // Idempotent: already verified and linked → return the existing result.
    if (submission.status === 'verified' && (candidate.employee_user_id || submission.user_id)) {
      return res.status(200).json({
        ok: true,
        employeeUserId: candidate.employee_user_id || submission.user_id,
        employeeId: submission.employee_id || pick(submission.personal, 'employee_id', 'employeeId') || null,
      });
    }
    if (submission.status !== 'verified' && !SUBMITTED_STATUSES.includes(submission.status)) {
      return res.status(409).json({ error: `Submission is not awaiting verification (status: ${submission.status})`, code: 'invalid_state' });
    }

    const { count: openCount, error: cErr } = await supabase
      .from('hrm_onboarding_review_comments')
      .select('id', { count: 'exact', head: true })
      .eq('submission_id', submissionId)
      .is('resolved_at', null);
    if (cErr) throw cErr;
    if ((openCount || 0) > 0) {
      return res.status(409).json({ error: 'Resolve all review comments before verifying', code: 'unresolved_comments' });
    }

    const personal = submission.personal || {};
    const organization = submission.organization || {};
    const { data: latestInvites } = await supabase
      .from('hrm_onboarding_invites')
      .select('id, email, status')
      .eq('submission_id', submissionId)
      .eq('purpose', 'onboarding')
      .order('created_at', { ascending: false })
      .limit(1);
    const invite = latestInvites?.[0];

    // Login identity comes from the HR-set address the candidate proved via OTP (invite email), never
    // from the candidate-editable personal.email — otherwise a candidate could type an existing staff
    // member's email and have this submission linked to (and their record reused for) that account.
    const email = String(invite?.email || candidate.candidate_email || pick(personal, 'email', 'email') || '').trim();
    if (!isEmail(email)) {
      return res.status(422).json({ error: 'A valid candidate email is required to create the login', code: 'email_required' });
    }
    const name = [pick(personal, 'first_name', 'firstName'), pick(personal, 'middle_name', 'middleName'), pick(personal, 'last_name', 'lastName')]
      .filter((s) => typeof s === 'string' && s.trim()).join(' ').replace(/\s+/g, ' ').trim()
      || candidate.candidate_name || email.split('@')[0];
    const organizationId = submission.organization_id || pick(organization, 'organization_id', 'organizationId') || null;
    const organizationName = submission.organization_name || pick(organization, 'organization_name', 'organizationName') || null;
    const joiningDate = String(
      candidate.confirmed_joining_date || pick(organization, 'joining_date', 'joiningDate') || new Date().toISOString(),
    ).slice(0, 10);

    // Employee code: keep existing, else generate the same way the internal flow does (PARA-xxxx / SW-xxxx).
    const employeeId: string = submission.employee_id
      || pick(personal, 'employee_id', 'employeeId')
      || await generateUniqueEmployeeId(organizationName);

    // Least privilege: only basic employee roles from the allow-list can be assigned here.
    const assignableRoles = await getAssignableEmployeeRoles();
    const requestedRole = typeof req.body?.roleId === 'string' ? req.body.roleId.trim() : '';
    const roleId = requestedRole
      || suggestEmployeeRole(candidate.candidate_role || pick(organization, 'designation', 'designation'), assignableRoles)
      || DEFAULT_EMPLOYEE_ROLE;
    if (!assignableRoles.some((r) => r.id === roleId)) {
      return res.status(403).json({
        error: 'This role cannot be assigned during onboarding. Assign elevated access later from User Management.',
        code: 'forbidden_role',
      });
    }
    // An existing account for this email is linked only when HR explicitly confirmed it
    // (body.linkExistingUserId) or it is already this candidate's linked account (retry).
    const linkExistingUserId = typeof req.body?.linkExistingUserId === 'string' ? req.body.linkExistingUserId.trim() : '';
    const confirmedUserIds = [linkExistingUserId, candidate.employee_user_id, submission.user_id]
      .filter((v): v is string => typeof v === 'string' && !!v);
    let ensured: Awaited<ReturnType<typeof ensureEmployeeUser>>;
    try {
      ensured = await ensureEmployeeUser({
        email,
        name,
        phone: pick(personal, 'mobile', 'mobile') || candidate.candidate_mobile || null,
        gender: pick(personal, 'gender', 'gender') || null,
        dob: pick(personal, 'dob', 'dob') || null,
        organizationId,
        organizationName,
        joiningDate,
        roleId,
        confirmedUserIds,
      });
    } catch (err) {
      if (err instanceof ExistingAccountError) {
        return res.status(409).json({
          error: 'An account already exists for this email address. Confirm linking this candidate to it, or correct the candidate email.',
          code: 'existing_account',
          existingAccount: err.existingAccount,
        });
      }
      throw err;
    }
    const { userId: employeeUserId, created, linkedExisting } = ensured;

    // Same core update as api.verifySubmission (status + portal sync), plus employee linkage.
    const { error: verifyErr } = await supabase.from('onboarding_submissions').update({
      status: 'verified',
      portal_sync_status: 'pending_sync',
      user_id: employeeUserId,
      employee_id: employeeId,
      personal: { ...personal, employee_id: employeeId },
    }).eq('id', submissionId);
    if (verifyErr) throw verifyErr;

    // Tracking columns — optional, mirrors api.verifySubmission (may not exist in every DB).
    const { data: actor } = await supabase.from('users').select('name, photo_url').eq('id', actorId).maybeSingle();
    const { error: trackErr } = await supabase.from('onboarding_submissions').update({
      verified_by: actor?.name || 'HR Admin',
      verified_by_photo: actor?.photo_url || null,
      verified_at: new Date().toISOString(),
      verification_mode: 'manual',
    }).eq('id', submissionId);
    if (trackErr) console.warn('[HRM Onboarding] verification tracking columns not updated:', trackErr.message);

    const nowIso = new Date().toISOString();
    await supabase.from('hrm_onboarding_invites')
      .update({ status: 'verified', verified_at: nowIso, session_token_hash: null, session_expires_at: null, updated_at: nowIso })
      .eq('submission_id', submissionId)
      .eq('purpose', 'onboarding')
      .in('status', ['submitted', 'pending', 'opened', 'changes_requested']);

    const { error: candErr } = await supabase.from('candidate_referrals')
      .update({ onboarding_status: 'verified', employee_user_id: employeeUserId })
      .eq('id', candidate.id);
    if (candErr) throw candErr;

    // Welcome email with a password-setup (recovery) link.
    let setupLink = APP_URL;
    try {
      const { data: linkData, error: linkErr } = await supabase.auth.admin.generateLink({
        type: 'recovery',
        email: email.toLowerCase(),
        options: { redirectTo: APP_URL },
      });
      if (linkErr) throw linkErr;
      setupLink = linkData?.properties?.action_link || APP_URL;
    } catch (err: any) {
      console.error('[HRM Onboarding] Failed to generate password setup link:', err?.message || err);
    }
    const emailSent = await trySendEmail(email, 'verified_welcome', {
      candidate_name: name,
      candidate_role: candidate.candidate_role || pick(organization, 'designation', 'designation') || '',
      link: setupLink,
      hr_contact: await getHrContact(candidate),
      joining_date: joiningDate,
    });

    await logHrmActivity(supabase, candidate.id, 'onboarding_verified', {
      submission_id: submissionId, employee_user_id: employeeUserId, employee_id: employeeId,
      login_created: created, email_sent: emailSent,
      ...(linkedExisting ? { linked_existing_account: true, link_confirmed_by_hr: !!linkExistingUserId && linkExistingUserId === employeeUserId } : {}),
    }, actorId);

    res.status(200).json({ ok: true, employeeUserId, employeeId });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// ---------------------------------------------------------------------------
// POST /candidates/:id/mark-joined
// ---------------------------------------------------------------------------
export const markCandidateJoined = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const supabase = getSupabase();
    const { id } = req.params;

    const candidate = await getCandidate(id);
    if (!candidate) return res.status(404).json({ error: 'Candidate not found' });
    if (candidate.onboarding_status === 'joined' && candidate.current_stage === 'joined') {
      return res.status(200).json({ ok: true });
    }
    if (candidate.onboarding_status !== 'verified' && candidate.onboarding_status !== 'joined') {
      return res.status(409).json({ error: 'Onboarding must be verified before marking the candidate as joined', code: 'not_verified' });
    }

    // Reuse moveStage (stage history, referrer notification + bonus email, appointment letter draft,
    // joining/probation dates) by walking the legal transition path to 'joined'.
    // Standard joining sequence: the candidate already got the welcome + password-setup email at
    // verification, so moveStage's generic welcome email/SMS is suppressed; passing through 'offer'
    // must not auto-draft a second offer letter; the appointment letter stays an HR-approved draft.
    const stage = candidate.current_stage || 'new';
    const reason = 'Candidate self-onboarding verified';
    if (stage !== 'joined') {
      let path: string[];
      if (stage === 'offer') path = ['joined'];
      else if (stage === 'interview' || stage === 'shortlisted') path = ['offer', 'joined'];
      else {
        return res.status(409).json({
          error: `Cannot move candidate from stage "${stage}" to joined`, code: 'invalid_stage',
        });
      }
      for (const next of path) {
        const result = await invokeMoveStage((req as any).user, id, next, reason, {
          suppressCandidateWelcome: true,
          skipOfferDraft: true,
          skipFeedbackGuard: true,
          joiningDate: candidate.confirmed_joining_date || undefined,
        });
        if (result.status >= 400) {
          return res.status(result.status).json(result.body);
        }
      }
    }

    await supabase.from('candidate_referrals').update({ onboarding_status: 'joined' }).eq('id', id);

    await logHrmActivity(supabase, id, 'candidate_joined', {
      employee_user_id: candidate.employee_user_id || null, from_stage: stage,
    }, actorId);

    res.status(200).json({ ok: true });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// ---------------------------------------------------------------------------
// POST /candidates/bulk-send-onboarding-links
// ---------------------------------------------------------------------------
export const bulkSendOnboardingLinks = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const supabase = getSupabase();
    const ids: string[] = Array.isArray(req.body?.candidateIds)
      ? Array.from(new Set(req.body.candidateIds.filter((x: any) => typeof x === 'string' && x)))
      : [];
    if (ids.length === 0) return res.status(400).json({ error: 'candidateIds is required', code: 'candidate_ids_required' });
    if (ids.length > 200) return res.status(400).json({ error: 'At most 200 candidates per request', code: 'too_many' });

    const { data: candidates, error } = await supabase
      .from('candidate_referrals')
      .select('id, onboarding_status, candidate_email')
      .in('id', ids);
    if (error) throw error;
    const byId = new Map((candidates || []).map((c: any) => [c.id, c]));

    const sent: string[] = [];
    const skipped: { id: string; reason: string }[] = [];
    for (const id of ids) {
      const cand: any = byId.get(id);
      if (!cand) { skipped.push({ id, reason: 'not_found' }); continue; }
      if (cand.onboarding_status !== 'offer_accepted') { skipped.push({ id, reason: 'offer_not_accepted' }); continue; }
      if (!isEmail(cand.candidate_email)) { skipped.push({ id, reason: 'no_email' }); continue; }
      try {
        const { emailSent } = await createDraftAndSendOnboardingInvite(supabase, { candidateId: id, email: cand.candidate_email, sentBy: actorId });
        // The link exists either way; report delivery failures so HR can resend / share manually.
        if (emailSent) sent.push(id);
        else skipped.push({ id, reason: 'email_failed' });
      } catch (err: any) {
        skipped.push({ id, reason: err?.message || 'send_failed' });
      }
    }

    res.status(200).json({ sent, skipped });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};
