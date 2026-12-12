/**
 * HRM ATS: open positions with a points-based requirement checklist, public job applications
 * (resume + self-declared requirements), server-computed ATS score, HR verification of the
 * checklist, and two-round HR feedback (round 1 = HR call, round 2 = interview).
 *
 * Public handlers are unauthenticated and use the service-role client; nothing the browser sends
 * is trusted for the score, the test flag or the assignee. A position flagged is_test makes every
 * application to it a test record whose alerts go only to HRM_TEST_ALERT_EMAILS.
 */
import { Request, Response } from 'express';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';
import { rateLimit, APP_URL } from '../lib/candidateToken.js';
import { logHrmActivity } from '../lib/onboardingInviteService.js';
import { escapeHtml, sendHrmOnboardingEmail, type HrmOnboardingEmailKind } from '../lib/hrmOnboardingEmails.js';
import { HRM_COMPANY_NAME } from '../lib/hrmBrand.js';
import { sendEmailLogic } from '../../../api/send-email.js';
import { clientIp } from './publicOnboarding.controller.js';
import { requireHrActor, invokeMoveStage } from './hrmOnboarding.controller.js';
import { LEGAL_TRANSITIONS } from './hrm.controller.js';
import { resolveReferrer, firstName, type ReferrerUser } from '../lib/referralLink.js';
import { checkApplyAltcha, createApplyChallenge, ALTCHA_MESSAGES } from '../lib/applyAltcha.js';

dotenv.config();
dotenv.config({ path: '.env.local' });

const supabase = createClient(
  process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || '',
);

// ─── Constants ────────────────────────────────────────────────────────────────

const RESUME_BUCKET = 'candidate-resumes';
const RESUME_PREFIX = 'applications/';
const MAX_RESUME_BYTES = 5 * 1024 * 1024;
const RESUME_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];
const RESUME_PATH_RE = /^applications\/[0-9a-f-]{36}\/[A-Za-z0-9_.-]{1,100}$/;

const HR_ALERT_ROLES = ['hr_recruitment', 'hr', 'hr_admin', 'hr_manager', 'hr_head', 'recruiter'];
const ADMIN_ALERT_ROLES = ['admin', 'super_admin', 'superadmin'];

const ROUND_TYPE: Record<number, 'hr_call' | 'interview'> = { 1: 'hr_call', 2: 'interview' };
const OUTCOMES = ['selected', 'hold', 'not_selected'] as const;
type Outcome = typeof OUTCOMES[number];

// ─── Helpers ──────────────────────────────────────────────────────────────────

const fail = (res: Response, status: number, code: string, error: string) =>
  res.status(status).json({ error, code });

const serverError = (res: Response, where: string, err: any) => {
  console.error(`[hrmAts] ${where}:`, err?.message || err);
  return res.status(500).json({ error: 'Something went wrong. Please try again.', code: 'server_error' });
};

const str = (v: any, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const last10 = (mobile: string) => mobile.replace(/\D/g, '').slice(-10);
const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

interface Requirement { id: string; label: string; points: number; is_mandatory: boolean; sort_order: number }

export interface AtsResult {
  points: number;
  total: number;
  pct: number;
  mandatoryMissing: number;
  detail: { id: string; label: string; points: number; mandatory: boolean; claimed: boolean; met: boolean }[];
}

/** Score = points of met requirements / total points. Mandatory requirements that are not met are counted separately. */
export function computeAts(reqs: Requirement[], metIds: Set<string>, claimedIds: Set<string>): AtsResult {
  let points = 0;
  let total = 0;
  let mandatoryMissing = 0;
  const detail = reqs.map((r) => {
    const met = metIds.has(r.id);
    total += r.points;
    if (met) points += r.points;
    if (r.is_mandatory && !met) mandatoryMissing++;
    return { id: r.id, label: r.label, points: r.points, mandatory: r.is_mandatory, claimed: claimedIds.has(r.id), met };
  });
  const pct = total > 0 ? Math.round((points / total) * 1000) / 10 : 0;
  return { points, total, pct, mandatoryMissing, detail };
}

async function loadPosition(id: string) {
  const { data: position, error } = await supabase
    .from('hrm_positions').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!position) return null;
  const { data: reqs, error: reqErr } = await supabase
    .from('hrm_position_requirements')
    .select('id, label, points, is_mandatory, sort_order')
    .eq('position_id', id)
    .order('sort_order', { ascending: true });
  if (reqErr) throw reqErr;
  return { ...position, requirements: (reqs || []) as Requirement[] };
}

/** Real HR + admin users, or — for test records — only the users listed in HRM_TEST_ALERT_EMAILS. */
async function alertRecipients(isTest: boolean): Promise<string[]> {
  if (isTest) {
    const emails = String(process.env.HRM_TEST_ALERT_EMAILS || '')
      .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
    if (!emails.length) {
      console.warn('[hrmAts] Test application: HRM_TEST_ALERT_EMAILS is empty, no alert sent');
      return [];
    }
    const { data } = await supabase.from('users').select('id, email').in('email', emails);
    return (data || []).map((u: any) => u.id);
  }
  const { data } = await supabase
    .from('users')
    .select('id, is_blocked, left_date')
    .in('role_id', [...HR_ALERT_ROLES, ...ADMIN_ALERT_ROLES]);
  return (data || []).filter((u: any) => !u.is_blocked && !u.left_date).map((u: any) => u.id);
}

async function pickAssignee(isTest: boolean, recipients: string[]): Promise<string | null> {
  if (isTest) return recipients[0] || null;
  const { data } = await supabase
    .from('users').select('id, is_blocked, left_date').eq('role_id', 'hr_recruitment');
  const active = (data || []).filter((u: any) => !u.is_blocked && !u.left_date);
  return active.length ? active[Math.floor(Math.random() * active.length)].id : null;
}

async function notifyUsers(userIds: string[], message: string, linkTo: string, metadata: Record<string, any>, title = 'New Job Application') {
  if (!userIds.length) return;
  const { error } = await supabase.from('notifications').insert(userIds.map((uid) => ({
    user_id: uid,
    message,
    type: 'task_assigned',
    severity: 'Medium',
    link_to: linkTo,
    metadata,
    is_read: false,
  })));
  if (error) console.error('[hrmAts] in-app notification insert failed:', error.message);
  // Awaited: on Vercel, work left running after the response is sent can be cut off.
  await supabase.functions.invoke('send-notification', {
    body: { userIds, title, message, data: { type: 'task_assigned', link: linkTo } },
  }).catch((err: any) => console.warn('[hrmAts] push failed:', err?.message));
}

function sendApplicationReceivedEmail(to: string, name: string, positionTitle: string) {
  const html = `
    <div style="font-family: Arial, sans-serif; padding: 20px; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #e2e8f0; border-radius: 8px;">
      <h2 style="color: #006B3F; border-bottom: 2px solid #006B3F; padding-bottom: 10px;">Application received</h2>
      <p>Dear <strong>${escapeHtml(name)}</strong>,</p>
      <p>Thank you for applying for the <strong>${escapeHtml(positionTitle)}</strong> position at <strong>${HRM_COMPANY_NAME}</strong>.</p>
      <p>Our HR team will review your application and call you on the mobile number you provided.</p>
      <p style="font-size: 12px; color: #64748b;">We use your details and resume only to evaluate this application and contact you. If you are not selected, they are deleted after 180 days. To have them deleted sooner, reply to this email.</p>
      <br><p>Best regards,</p><p><strong>HR Recruitment Team</strong><br>${HRM_COMPANY_NAME}</p>
    </div>`;
  sendEmailLogic({
    to,
    subject: `Application received – ${positionTitle}`,
    html,
    reportType: 'hrm_onboarding',
    triggerType: 'hrm_onboarding',
  }).catch((err: any) => console.warn('[hrmAts] application email failed:', err?.message));
}

/** Shortest legal stage path from `from` to `target` (excluding `from`), or null if unreachable. */
export function stagePath(from: string, target: string): string[] | null {
  if (from === target) return [];
  const queue: string[][] = [[from]];
  const seen = new Set([from]);
  while (queue.length) {
    const path = queue.shift()!;
    for (const next of LEGAL_TRANSITIONS[path[path.length - 1]] || []) {
      if (seen.has(next)) continue;
      const nextPath = [...path, next];
      if (next === target) return nextPath.slice(1);
      seen.add(next);
      queue.push(nextPath);
    }
  }
  return null;
}

const positionDto = (p: any, includePoints: boolean) => ({
  id: p.id,
  title: p.title,
  location: p.location,
  description: p.description,
  ...(includePoints ? {
    minScorePct: p.min_score_pct, isActive: p.is_active, isTest: p.is_test, createdAt: p.created_at,
    department: p.department ?? null, reportingManager: p.reporting_manager ?? null,
  } : {}),
  requirements: (p.requirements || []).map((r: Requirement) => ({
    id: r.id,
    label: r.label,
    mandatory: r.is_mandatory,
    ...(includePoints ? { points: r.points } : {}),
  })),
});

// ═════════════════════════════════════════════════════════════════════════════
// Public (unauthenticated) — mounted under /api/hrm/public
// ═════════════════════════════════════════════════════════════════════════════

// GET /referrer?ref=<employee referral code> — prefill for the public Employee Referral form.
// The employee chose to share this link, so their referral details (name, official mobile,
// designation, employee id, location) are shown pre-filled to whoever opens it. The id is already
// inside the signed code; it lets the form attribute the referral to the employee.
/** Display / record details of a verified referrer: designation, employee ID and assigned site. */
async function referrerDetails(referrer: ReferrerUser) {
  const [{ data: user }, { data: role }] = await Promise.all([
    supabase.from('users').select('*').eq('id', referrer.id).maybeSingle(),
    supabase.from('roles').select('display_name').eq('id', referrer.role).maybeSingle(),
  ]);
  const u: any = user || {};
  const pick = (...vals: any[]) => String(vals.find(v => typeof v === 'string' && v.trim()) || '').trim();
  return {
    name: referrer.name.slice(0, 120),
    mobile: referrer.phone.replace(/\D/g, '').slice(-10),
    designation: pick(role?.display_name, referrer.role).slice(0, 80),
    employeeId: pick(u.employee_id, u.employee_code, u.emp_code, u.biometric_id).slice(0, 40),
    location: pick(u.organization_name, u.location_name, u.city, u.location).slice(0, 80), // assigned site first
  };
}

export const getPublicReferrer = async (req: Request, res: Response) => {
  try {
    if (!(await rateLimit(supabase, `pub:referrer:${clientIp(req)}`, 60, 60))) {
      return fail(res, 429, 'rate_limited', 'Too many requests. Please wait a minute.');
    }
    const referrer = await resolveReferrer(supabase, req.query.ref);
    if (!referrer) return fail(res, 404, 'invalid_referral', 'This referral link is no longer valid.');
    const details = await referrerDetails(referrer);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ referrer: { id: referrer.id, ...details } });
  } catch (err) {
    return serverError(res, 'getPublicReferrer', err);
  }
};

// GET /positions — active, non-test positions (points are not exposed to applicants)
export const listPublicPositions = async (req: Request, res: Response) => {
  try {
    if (!(await rateLimit(supabase, `pub:positions:${clientIp(req)}`, 60, 60))) {
      return fail(res, 429, 'rate_limited', 'Too many requests. Please wait a minute.');
    }
    const { data: positions, error } = await supabase
      .from('hrm_positions').select('*').eq('is_active', true).eq('is_test', false)
      .order('created_at', { ascending: false });
    if (error) throw error;
    // ?ref=<employee referral code>: the referrer chose to share this link, so show who referred the
    // candidate (name + designation). Phone / email / id stay server-side; the server attaches them
    // to the application on submit.
    const referrer = typeof req.query.ref === 'string' && req.query.ref
      ? await resolveReferrer(supabase, req.query.ref) : null;
    let referrerDesignation = '';
    if (referrer) {
      const { data: role } = await supabase.from('roles').select('display_name').eq('id', referrer.role).maybeSingle();
      referrerDesignation = String(role?.display_name || '').trim();
    }
    const ids = (positions || []).map((p: any) => p.id);
    const { data: reqs } = ids.length
      ? await supabase.from('hrm_position_requirements')
        .select('id, position_id, label, points, is_mandatory, sort_order').in('position_id', ids).order('sort_order')
      : { data: [] as any[] };
    res.status(200).json({
      positions: (positions || []).map((p: any) => positionDto(
        { ...p, requirements: (reqs || []).filter((r: any) => r.position_id === p.id) }, false)),
      ...(referrer ? {
        referrer: {
          firstName: firstName(referrer.name) || 'a colleague',
          name: referrer.name.slice(0, 120) || 'a colleague',
          designation: referrerDesignation.slice(0, 80),
        },
      } : {}),
    });
  } catch (err) {
    return serverError(res, 'listPublicPositions', err);
  }
};

// GET /positions/:id — a single active position (test positions are reachable only by direct link)
export const getPublicPosition = async (req: Request, res: Response) => {
  try {
    if (!(await rateLimit(supabase, `pub:positions:${clientIp(req)}`, 60, 60))) {
      return fail(res, 429, 'rate_limited', 'Too many requests. Please wait a minute.');
    }
    const id = str(req.params.id, 36);
    if (!/^[0-9a-f-]{36}$/i.test(id)) return fail(res, 404, 'not_found', 'Position not found');
    const position = await loadPosition(id);
    if (!position || !position.is_active) return fail(res, 404, 'not_found', 'This position is no longer open');
    res.status(200).json({ position: positionDto(position, false) });
  } catch (err) {
    return serverError(res, 'getPublicPosition', err);
  }
};

// GET /apply/challenge — a signed, single-use ALTCHA proof-of-work challenge (see lib/applyAltcha.ts)
export const getApplyChallenge = async (req: Request, res: Response) => {
  try {
    if (!(await rateLimit(supabase, `pub:altcha:${clientIp(req)}`, 60, 600))) {
      return fail(res, 429, 'rate_limited', 'Too many requests. Please wait a few minutes.');
    }
    res.status(200).json(await createApplyChallenge());
  } catch (err) {
    return serverError(res, 'getApplyChallenge', err);
  }
};

/** 400 + message unless the request carries a valid, unused ALTCHA payload (or the internal API key header). */
async function requireAltcha(req: Request, res: Response): Promise<boolean> {
  const check = await checkApplyAltcha(supabase, req);
  if (check === 'ok') return true;
  console.warn(`[hrmAts] ALTCHA ${check} from ${clientIp(req)}`);
  fail(res, 400, `altcha_${check}`, ALTCHA_MESSAGES[check]);
  return false;
}

// POST /apply/resume-upload-url { fileName, contentType, size, altcha }
export const createResumeUploadUrl = async (req: Request, res: Response) => {
  try {
    if (!(await rateLimit(supabase, `pub:resume-upload:${clientIp(req)}`, 20, 3600))) {
      return fail(res, 429, 'rate_limited', 'Too many uploads. Please try again later.');
    }
    const { fileName, contentType, size } = req.body || {};
    if (!RESUME_TYPES.includes(contentType)) {
      return fail(res, 400, 'validation', 'Resume must be a PDF or Word document');
    }
    const n = Number(size);
    if (!Number.isFinite(n) || n <= 0 || n > MAX_RESUME_BYTES) {
      return fail(res, 400, 'validation', 'Resume must be smaller than 5 MB');
    }
    if (!(await requireAltcha(req, res))) return;
    const safeName = String(fileName || 'resume')
      .split(/[\\/]/).pop()!
      .replace(/[^a-zA-Z0-9_.-]/g, '_')
      .replace(/\.{2,}/g, '.')
      .replace(/^[.]+/, '')
      .slice(-100) || 'resume';
    const path = `${RESUME_PREFIX}${crypto.randomUUID()}/${safeName}`;
    const { data, error } = await supabase.storage.from(RESUME_BUCKET).createSignedUploadUrl(path);
    if (error || !data) throw error || new Error('No signed upload URL returned');
    res.status(200).json({ path: data.path || path, token: data.token, signedUrl: data.signedUrl });
  } catch (err) {
    return serverError(res, 'createResumeUploadUrl', err);
  }
};

// Where an application came from (?src= on the apply link). Unknown values → 'other', none → 'direct';
// 'employee_referral' is set only by the server when a valid referral code is present.
const SOURCE_CHANNELS = ['naukri', 'indeed', 'linkedin', 'whatsapp', 'facebook', 'instagram', 'website', 'walk_in', 'other'] as const;
const SOURCE_LABELS: Record<string, string> = {
  naukri: 'Naukri', indeed: 'Indeed', linkedin: 'LinkedIn', whatsapp: 'WhatsApp', facebook: 'Facebook',
  instagram: 'Instagram', website: 'Website', walk_in: 'Walk-in', other: 'Other', direct: 'Direct link',
  employee_referral: 'Employee referral',
};
/** Version of the privacy notice shown on the apply page (pages/public/JobApply.tsx). Bump when it changes. */
const APPLY_CONSENT_VERSION = 'apply-privacy-v1-2026-12';

function normalizeSourceChannel(v: any): string {
  const raw = str(v, 40).toLowerCase().replace(/[\s-]+/g, '_');
  if (!raw) return 'direct';
  return (SOURCE_CHANNELS as readonly string[]).includes(raw) ? raw : 'other';
}

/** Earliest candidate with the same email (case-insensitive), logged like the mobile-duplicate RPC does. */
async function findDuplicateByEmail(email: string, referrerName: string): Promise<string | null> {
  const pattern = email.replace(/[\\%_]/g, (c) => `\\${c}`);
  const { data, error } = await supabase
    .from('candidate_referrals').select('id').ilike('candidate_email', pattern)
    .order('created_at', { ascending: true, nullsFirst: false }).limit(1);
  if (error) throw error;
  const id = data?.[0]?.id || null;
  if (id) {
    const { error: feedErr } = await supabase.from('hrm_activity_feed').insert({
      candidate_id: id, actor_id: null, type: 'note_added',
      payload: { reason: 'Duplicate application (same email)', referrer_name: referrerName.slice(0, 120) },
    });
    if (feedErr) console.warn('[hrmAts] duplicate-email note failed:', feedErr.message);
  }
  return id;
}

/** Tell the referring employee their link was used (in-app + push). */
async function notifyReferrer(referrer: ReferrerUser, candidateName: string, positionTitle: string, candidateId: string) {
  const message = `🎯 ${candidateName} applied for ${positionTitle} through your referral link`;
  const { error } = await supabase.from('notifications').insert({
    user_id: referrer.id,
    message,
    type: 'info',
    severity: 'Low',
    link_to: '/hrm/my-referrals',
    metadata: { category: 'referral_link_application', candidateId },
    is_read: false,
  });
  if (error) console.error('[hrmAts] referrer notification insert failed:', error.message);
  await supabase.functions.invoke('send-notification', {
    body: { userIds: [referrer.id], title: 'Your Referral Applied', message, data: { type: 'info', link: '/hrm/my-referrals' } },
  }).catch((err: any) => console.warn('[hrmAts] referrer push failed:', err?.message));
}

// POST /apply { positionId, name, mobile, email, location, currentRole, resumePath, claimedRequirementIds[],
//               consent: true, src?, ref?, altcha, homepage (honeypot — must be empty) }
export const submitApplication = async (req: Request, res: Response) => {
  try {
    if (!(await rateLimit(supabase, `pub:apply:${clientIp(req)}`, 10, 3600))) {
      return fail(res, 429, 'rate_limited', 'Too many applications from this network. Please try again later.');
    }
    const b = req.body || {};
    // Honeypot: a hidden field people never see. Bots that fill it get a fake success and nothing is stored.
    if (typeof b.homepage === 'string' && b.homepage.trim()) {
      console.warn(`[hrmAts] honeypot tripped from ${clientIp(req)}`);
      return res.status(201).json({ ok: true, duplicate: false });
    }
    const positionId = str(b.positionId, 36);
    const name = str(b.name, 120);
    const mobileRaw = str(b.mobile, 20);
    const email = str(b.email, 200).toLowerCase();
    const location = str(b.location, 120);
    const currentRole = str(b.currentRole, 200);
    const resumePath = str(b.resumePath, 200);
    const claimed: string[] = Array.isArray(b.claimedRequirementIds)
      ? b.claimedRequirementIds.filter((x: any) => typeof x === 'string').slice(0, 100) : [];

    const mobile = last10(mobileRaw);
    if (name.length < 2) return fail(res, 400, 'validation', 'Please enter your full name');
    if (!/^[6-9]\d{9}$/.test(mobile)) return fail(res, 400, 'validation', 'Please enter a valid 10-digit mobile number');
    if (!isEmail(email)) return fail(res, 400, 'validation', 'Please enter a valid email address');
    if (!RESUME_PATH_RE.test(resumePath)) return fail(res, 400, 'validation', 'Please upload your resume');
    if (b.consent !== true) return fail(res, 400, 'validation', 'Please read the privacy notice and give your consent');
    if (!(await requireAltcha(req, res))) return;

    const position = await loadPosition(positionId);
    if (!position || !position.is_active) return fail(res, 404, 'not_found', 'This position is no longer open');

    // The resume must actually have been uploaded, and not already be attached to someone else.
    const folder = resumePath.slice(0, resumePath.lastIndexOf('/'));
    const fileName = resumePath.slice(resumePath.lastIndexOf('/') + 1);
    const { data: listed } = await supabase.storage.from(RESUME_BUCKET).list(folder, { search: fileName });
    if (!(listed || []).some((f: any) => f.name === fileName)) {
      return fail(res, 400, 'validation', 'Resume upload not found. Please upload it again.');
    }
    const { data: reused } = await supabase
      .from('candidate_referrals').select('id').eq('resume_path', resumePath).limit(1);
    if (reused?.length) return fail(res, 409, 'resume_in_use', 'Please upload your resume again.');

    const isTest = !!position.is_test;
    const validIds = new Set(position.requirements.map((r: Requirement) => r.id));
    const claimedIds = new Set(claimed.filter((id) => validIds.has(id)));
    // At application time the score is based on what the candidate declares; HR verifies later.
    const ats = computeAts(position.requirements, claimedIds, claimedIds);

    // A valid employee referral code makes this that employee's referral; a forged/stale one is ignored.
    const referrer = await resolveReferrer(supabase, b.ref);
    const sourceChannel = referrer ? 'employee_referral' : normalizeSourceChannel(b.src);
    const referrerName = referrer ? (referrer.name || 'Employee') : 'Self-applied';
    const viaText = referrer
      ? `via referral by ${referrerName}`
      : `via ${SOURCE_LABELS[sourceChannel] || 'Other'}`;

    const recipients = await alertRecipients(isTest);
    const scoreText = `ATS ${ats.pct}% (${ats.points}/${ats.total} pts)`
      + (ats.mandatoryMissing ? ` · ${ats.mandatoryMissing} mandatory missing` : '');

    // Duplicate (same last-10 mobile digits, or same email): keep the original record, log + alert,
    // don't change its stage and don't re-attribute it to a new referrer.
    const { data: dupMobileId, error: dupErr } = await supabase.rpc('register_duplicate_candidate_referral', {
      p_mobile: mobile, p_referrer_name: referrerName,
    });
    if (dupErr) throw dupErr;
    const dupId = (dupMobileId as string | null) || await findDuplicateByEmail(email, referrerName);
    if (dupId) {
      await logHrmActivity(supabase, dupId, 'application_received', {
        duplicate: true, matched_on: dupMobileId ? 'mobile' : 'email', position_id: position.id,
        position_title: position.title, ats_pct: ats.pct, source_channel: sourceChannel,
        ...(referrer ? { referrer_id: referrer.id, referrer_name: referrerName } : {}),
      });
      await notifyUsers(recipients,
        `🔁 ${name} applied again for ${position.title} ${viaText} · ${scoreText}`,
        `/hrm/candidate/${dupId}`, { category: 'job_application_duplicate', candidateId: dupId, isTest, sourceChannel });
      return res.status(200).json({ ok: true, duplicate: true });
    }

    const assignee = await pickAssignee(isTest, recipients);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const { error: insErr } = await supabase.from('candidate_referrals').insert({
      id,
      candidate_name: name,
      candidate_mobile: mobile,
      candidate_email: email,
      candidate_role: position.title,
      referred_person_role: currentRole || null,
      site_location: location || position.location || null,
      // NOT NULL in the live schema; a self-applicant has no referrer (and so no referral bonus).
      // Through a verified employee referral link the row looks like an employee-form referral:
      // created_by drives the referrer notifications and the referral-bonus flow.
      referrer_name: referrerName,
      referrer_mobile: referrer ? referrer.phone : '',
      ...(referrer ? { referrer_role: referrer.role, created_by: referrer.id } : {}),
      is_paradigm_employee: !!referrer,
      status: referrer ? 'yes' : 'pending',
      source_channel: sourceChannel,
      consent_at: now,
      consent_version: APPLY_CONSENT_VERSION,
      current_stage: 'new',
      position_id: position.id,
      application_source: 'public_apply',
      resume_path: resumePath,
      ats_score_pct: ats.pct,
      ats_points: ats.points,
      ats_total_points: ats.total,
      ats_mandatory_missing: ats.mandatoryMissing,
      ats_detail: ats.detail,
      ats_scored_at: now,
      is_test: isTest,
      assigned_hr_id: assignee,
      assigned_at: assignee ? now : null,
    });
    if (insErr) throw insErr;

    await supabase.from('hrm_candidate_stages').insert({
      candidate_id: id, stage: 'new', reason: `Applied online for ${position.title}`,
    });
    await logHrmActivity(supabase, id, 'application_received', {
      position_id: position.id, position_title: position.title,
      ats_pct: ats.pct, ats_points: ats.points, ats_total: ats.total, mandatory_missing: ats.mandatoryMissing,
      source_channel: sourceChannel, ...(referrer ? { referrer_id: referrer.id, referrer_name: referrerName } : {}),
    });

    await notifyUsers(recipients,
      `🆕 ${isTest ? '[TEST] ' : ''}${name} applied for ${position.title} ${viaText} · ${scoreText}`,
      `/hrm/candidate/${id}`,
      { category: 'job_application', candidateId: id, positionId: position.id, atsPct: ats.pct, isTest, sourceChannel });
    // Test applications alert only the test recipients, so the referrer hears about it only if they are one.
    if (referrer && (!isTest || recipients.includes(referrer.id))) {
      await notifyReferrer(referrer, name, position.title, id);
    }

    sendApplicationReceivedEmail(email, name, position.title);

    res.status(201).json({ ok: true, duplicate: false });
  } catch (err) {
    return serverError(res, 'submitApplication', err);
  }
};


// ── Referral-link alerts: only the HR Recruitment team and the referring employee ──────────────
const REFERRALS_LIST_PATH = '/referral/management';
const MY_REFERRALS_PATH = '/hrm/my-referrals';

/** Active HR Recruitment users (ids + emails): the only HR who hear about referral-link submissions. */
async function hrRecruitmentRecipients(): Promise<{ id: string; email: string }[]> {
  const { data } = await supabase
    .from('users').select('id, email, is_blocked, left_date').eq('role_id', 'hr_recruitment');
  return (data || [])
    .filter((u: any) => !u.is_blocked && !u.left_date)
    .map((u: any) => ({ id: u.id, email: String(u.email || '').trim() }));
}

function referralEmailHtml(heading: string, intro: string, rows: [string, string][], buttonText: string, path: string) {
  const link = `${APP_URL}/#${path}`;
  const rowHtml = rows.filter(([, v]) => v).map(([k, v]) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#64748b;white-space:nowrap;">${escapeHtml(k)}</td><td style="padding:6px 0;font-weight:600;">${escapeHtml(v)}</td></tr>`).join('');
  return `
    <div style="font-family: Arial, sans-serif; padding: 20px; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #e2e8f0; border-radius: 8px;">
      <h2 style="color: #006B3F; border-bottom: 2px solid #006B3F; padding-bottom: 10px;">${escapeHtml(heading)}</h2>
      <p>${intro}</p>
      <table style="border-collapse:collapse;font-size:14px;margin:12px 0;">${rowHtml}</table>
      ${buttonText ? `<p style="margin:24px 0;"><a href="${link}" style="background:#006B3F;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold;">${escapeHtml(buttonText)}</a></p>` : ''}
      <p style="font-size:12px;color:#64748b;">${HRM_COMPANY_NAME}</p>
    </div>`;
}

/** Sends one email per valid address and resolves when all are done (failures are logged). */
async function sendReferralEmails(to: string[], subject: string, html: string): Promise<void> {
  const addrs = [...new Set(to.filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)))];
  if (!addrs.length) console.warn(`[hrmAts] referral email "${subject}": no valid recipient address`);
  // No reportType / smtpConfig: sendEmailLogic then uses the SMTP Configuration saved under
  // Notification Management → Email → Configuration (settings.email_config), the noreply account.
  // triggerType 'hrm_referral' labels these as "Referral" in Email → Delivery Logs.
  const results = await Promise.allSettled(addrs.map((addr) =>
    sendEmailLogic({ to: addr, subject, html, triggerType: 'hrm_referral' })));
  // sendEmailLogic logs successful sends to email_logs; record failures there too.
  await Promise.all(results.map(async (r, i) => {
    if (r.status !== 'rejected') return;
    const message = String((r.reason as any)?.message || r.reason || 'Unknown error').slice(0, 500);
    console.warn(`[hrmAts] referral email to ${addrs[i]} failed:`, message);
    const { error } = await supabase.from('email_logs').insert({
      recipient_email: addrs[i], subject, status: 'failed', error_message: message, rule_id: null,
      metadata: { trigger_type: 'hrm_referral', vercel_env: process.env.VERCEL_ENV || 'development' },
    });
    if (error) console.warn('[hrmAts] could not log failed referral email:', error.message);
  }));
}

// POST /referral — a candidate submits the Employee Referral form opened from an employee's shared
// link (?ref=). Runs server-side so the anonymous visitor never writes to candidate_referrals and
// the referrer comes only from the signed code (a visitor cannot credit someone else).
export const submitReferralLink = async (req: Request, res: Response) => {
  try {
    if (!(await rateLimit(supabase, `pub:referral:${clientIp(req)}`, 10, 3600))) {
      return fail(res, 429, 'rate_limited', 'Too many submissions from this network. Please try again later.');
    }
    const b = req.body || {};
    if (typeof b.homepage === 'string' && b.homepage.trim()) {
      console.warn(`[hrmAts] referral honeypot tripped from ${clientIp(req)}`);
      return res.status(201).json({ ok: true, duplicate: false });
    }
    const referrer = await resolveReferrer(supabase, b.ref);
    if (!referrer) return fail(res, 404, 'invalid_referral', 'This referral link is no longer valid.');

    const name = str(b.name, 120);
    const mobile = last10(str(b.mobile, 20));
    const email = str(b.email, 200).toLowerCase();
    const role = str(b.role, 120);
    const currentRole = str(b.currentRole, 200);
    // Where the candidate saw the shared link (WhatsApp, Instagram, ...). Credit still goes to the
    // referrer through created_by; without an answer the channel is the referral link itself.
    const heardFrom = str(b.src, 40) ? normalizeSourceChannel(b.src) : 'employee_referral';
    if (name.length < 2) return fail(res, 400, 'validation', 'Please enter your full name');
    if (!/^[6-9]\d{9}$/.test(mobile)) return fail(res, 400, 'validation', 'Please enter a valid 10-digit mobile number');
    if (!isEmail(email)) return fail(res, 400, 'validation', 'Please enter a valid email address');
    if (role.length < 2) return fail(res, 400, 'validation', 'Please enter the job you are applying for');

    // Resume (required) → ATS score when the candidate picked one of HR's open positions.
    const positionId = str(b.positionId, 36);
    const resumePath = str(b.resumePath, 200);
    const claimed: string[] = Array.isArray(b.claimedRequirementIds)
      ? b.claimedRequirementIds.filter((x: any) => typeof x === 'string').slice(0, 100) : [];
    if (!RESUME_PATH_RE.test(resumePath)) return fail(res, 400, 'validation', 'Please upload your resume');
    if (b.consent !== true) return fail(res, 400, 'validation', 'Please read the privacy note and give your consent');
    if (!(await requireAltcha(req, res))) return;

    let position: any = null;
    if (positionId) {
      position = await loadPosition(positionId);
      if (!position || !position.is_active) return fail(res, 404, 'not_found', 'This job is no longer open. Please choose another.');
    }
    const jobTitle = position ? String(position.title) : role;

    const folder = resumePath.slice(0, resumePath.lastIndexOf('/'));
    const fileName = resumePath.slice(resumePath.lastIndexOf('/') + 1);
    const { data: listed } = await supabase.storage.from(RESUME_BUCKET).list(folder, { search: fileName });
    if (!(listed || []).some((f: any) => f.name === fileName)) {
      return fail(res, 400, 'validation', 'Resume upload not found. Please upload it again.');
    }
    const { data: reused } = await supabase
      .from('candidate_referrals').select('id').eq('resume_path', resumePath).limit(1);
    if (reused?.length) return fail(res, 409, 'resume_in_use', 'Please upload your resume again.');

    const ats = position ? (() => {
      const validIds = new Set(position.requirements.map((r: Requirement) => r.id));
      const claimedIds = new Set(claimed.filter((x) => validIds.has(x)));
      return computeAts(position.requirements, claimedIds, claimedIds);
    })() : null;
    const atsText = ats
      ? `ATS ${ats.pct}% (${ats.points}/${ats.total} pts)` + (ats.mandatoryMissing ? ` · ${ats.mandatoryMissing} mandatory missing` : '')
      : '';

    const details = await referrerDetails(referrer);
    const hrTeam = await hrRecruitmentRecipients();
    const recipients = hrTeam.map((u) => u.id);
    const sourceLabel = heardFrom !== 'employee_referral' ? (SOURCE_LABELS[heardFrom] || 'Other') : '';
    const emailRows: [string, string][] = [
      ['Candidate', name], ['Mobile', mobile], ['Email', email], ['Job', jobTitle],
      ['ATS score', atsText], ['Resume', 'Uploaded (open the candidate in the app)'], ['Experience', currentRole], ['Referred by', `${details.name}${details.designation ? ` (${details.designation})` : ''}`],
      ['Saw the link on', sourceLabel],
    ];

    const { data: dupMobileId, error: dupErr } = await supabase.rpc('register_duplicate_candidate_referral', {
      p_mobile: mobile, p_referrer_name: details.name,
    });
    if (dupErr) throw dupErr;
    const dupId = (dupMobileId as string | null) || await findDuplicateByEmail(email, details.name);
    if (dupId) {
      await notifyUsers(recipients,
        `🔁 ${name} was referred again for ${jobTitle} by ${details.name}`,
        REFERRALS_LIST_PATH, { category: 'candidate_referral_duplicate', candidateId: dupId }, 'Repeat Referral');
      await sendReferralEmails(hrTeam.map((u) => u.email), `Repeat referral: ${name} (${jobTitle})`,
        referralEmailHtml('Repeat referral', `<strong>${escapeHtml(name)}</strong> is already in the system and was referred again through an employee referral link.`,
          emailRows, 'Open referrals', REFERRALS_LIST_PATH));
      return res.status(200).json({ ok: true, duplicate: true });
    }

    const assignee = await pickAssignee(false, recipients);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const { error: insErr } = await supabase.from('candidate_referrals').insert({
      id,
      candidate_name: name,
      candidate_mobile: mobile,
      candidate_email: email,
      candidate_role: jobTitle,
      referred_person_role: currentRole || null,
      referrer_name: details.name,
      referrer_mobile: details.mobile || referrer.phone,
      referrer_role: details.designation || referrer.role,
      employee_id: details.employeeId || null,
      site_location: details.location || null,
      created_by: referrer.id,
      is_paradigm_employee: true,
      status: 'yes',
      source_channel: heardFrom,
      consent_at: now,
      consent_version: APPLY_CONSENT_VERSION,
      current_stage: 'new',
      application_source: 'public_apply',
      resume_path: resumePath,
      ...(position ? {
        position_id: position.id,
        ats_score_pct: ats!.pct,
        ats_points: ats!.points,
        ats_total_points: ats!.total,
        ats_mandatory_missing: ats!.mandatoryMissing,
        ats_detail: ats!.detail,
        ats_scored_at: now,
        is_test: !!position.is_test,
      } : {}),
      assigned_hr_id: assignee,
      assigned_at: assignee ? now : null,
    });
    if (insErr) throw insErr;

    await supabase.from('hrm_candidate_stages').insert({
      candidate_id: id, stage: 'new', reason: `Applied for ${jobTitle} through ${details.name}'s referral link`,
    });
    await logHrmActivity(supabase, id, 'application_received', {
      source_channel: heardFrom, referrer_id: referrer.id, referrer_name: details.name, role: jobTitle,
      ...(position ? { position_id: position.id, position_title: jobTitle, ats_pct: ats!.pct, ats_points: ats!.points, ats_total: ats!.total, mandatory_missing: ats!.mandatoryMissing } : {}),
    });
    // HR Recruitment: in-app + push, opening the referrals list; plus email.
    await notifyUsers(recipients,
      `🆕 New referral: ${name} for ${jobTitle} · referred by ${details.name}`
        + (atsText ? ` · ${atsText}` : '')
        + (sourceLabel ? ` (saw the link on ${sourceLabel})` : ''),
      REFERRALS_LIST_PATH, { category: 'candidate_referral', candidateId: id, sourceChannel: heardFrom }, 'New Referral');
    const hrMail = sendReferralEmails(hrTeam.map((u) => u.email), `New referral: ${name} for ${jobTitle}${ats ? ` · ATS ${ats.pct}%` : ''}`,
      referralEmailHtml('New candidate referral', `A candidate applied with their resume through <strong>${escapeHtml(details.name)}</strong>'s employee referral link. Review the resume and ATS score, and if they are suitable, send the onboarding link from the candidate's page.`,
        emailRows, 'Open referrals', REFERRALS_LIST_PATH));

    // Referring employee: in-app + push (opens My Referrals); plus email.
    await notifyReferrer(referrer, name, jobTitle, id);
    const { data: refUser } = await supabase.from('users').select('email').eq('id', referrer.id).maybeSingle();
    const referrerMail = sendReferralEmails([String(refUser?.email || '').trim()], `${name} applied through your referral link`,
      referralEmailHtml('Your referral applied', `Hi ${escapeHtml(details.name)}, <strong>${escapeHtml(name)}</strong> applied for <strong>${escapeHtml(jobTitle)}</strong> through your referral link. The HR team will contact them; you can track the status in My Referrals.`,
        [['Candidate', name], ['Job', jobTitle]], 'View my referrals', MY_REFERRALS_PATH));

    // Candidate: welcome email with what happens next.
    const candidateMail = sendReferralEmails([email], `Welcome to Paradigm – your application for ${jobTitle}`,
      referralEmailHtml(`Welcome to Paradigm, ${name}!`,
        `Thank you for applying for <strong>${escapeHtml(jobTitle)}</strong> at ${HRM_COMPANY_NAME} through <strong>${escapeHtml(details.name)}</strong>'s referral. We have received your details and resume.<br><br>`
        + `<strong>What happens next</strong><br>`
        + `1. Our HR team reviews your resume.<br>`
        + `2. If your profile suits the role, HR will call you on ${escapeHtml(mobile)} for a quick interview.<br>`
        + `3. If you are selected, you will receive an onboarding link by email to complete your joining details.`,
        [['Job', jobTitle], ['Referred by', details.name]], '', '/'));
    await Promise.all([hrMail, referrerMail, candidateMail]);

    res.status(201).json({ ok: true, duplicate: false });
  } catch (err) {
    return serverError(res, 'submitReferralLink', err);
  }
};

// ═════════════════════════════════════════════════════════════════════════════
// HR (authenticated) — mounted under /api/hrm
// ═════════════════════════════════════════════════════════════════════════════

// GET /positions
export const listPositions = async (req: Request, res: Response) => {
  try {
    if (!(await requireHrActor(req, res))) return;
    const { data: positions, error } = await supabase
      .from('hrm_positions').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    const ids = (positions || []).map((p: any) => p.id);
    const { data: reqs } = ids.length
      ? await supabase.from('hrm_position_requirements').select('*').in('position_id', ids).order('sort_order')
      : { data: [] as any[] };
    res.status(200).json({
      positions: (positions || []).map((p: any) => positionDto(
        { ...p, requirements: (reqs || []).filter((r: any) => r.position_id === p.id) }, true)),
    });
  } catch (err) {
    return serverError(res, 'listPositions', err);
  }
};

function parseRequirements(input: any): { label: string; points: number; is_mandatory: boolean; sort_order: number }[] | string {
  if (!Array.isArray(input) || input.length === 0) return 'Add at least one requirement';
  if (input.length > 50) return 'A position can have at most 50 requirements';
  const out = [];
  for (let i = 0; i < input.length; i++) {
    const label = str(input[i]?.label, 200);
    const points = Math.round(Number(input[i]?.points));
    if (label.length < 2) return `Requirement ${i + 1}: label is required`;
    if (!Number.isFinite(points) || points < 1 || points > 100) return `Requirement ${i + 1}: points must be 1–100`;
    out.push({ label, points, is_mandatory: !!input[i]?.mandatory, sort_order: i });
  }
  return out;
}

// POST /positions  and  PUT /positions/:id  { title, location, description, minScorePct, isActive, isTest, requirements[] }
export const savePosition = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const b = req.body || {};
    const title = str(b.title, 120);
    if (title.length < 2) return fail(res, 400, 'validation', 'Title is required');
    const reqs = parseRequirements(b.requirements);
    if (typeof reqs === 'string') return fail(res, 400, 'validation', reqs);
    const minScore = Math.round(Number(b.minScorePct ?? 60));
    const row = {
      title,
      location: str(b.location, 120) || null,
      department: str(b.department, 120) || null,
      reporting_manager: str(b.reportingManager, 120) || null,
      description: str(b.description, 4000) || null,
      min_score_pct: Number.isFinite(minScore) ? Math.min(100, Math.max(0, minScore)) : 60,
      is_active: b.isActive !== false,
      is_test: !!b.isTest,
      updated_at: new Date().toISOString(),
    };

    let positionId = req.params.id;
    if (positionId) {
      const { data: existing } = await supabase.from('hrm_positions').select('id').eq('id', positionId).maybeSingle();
      if (!existing) return fail(res, 404, 'not_found', 'Position not found');
      const { error } = await supabase.from('hrm_positions').update(row).eq('id', positionId);
      if (error) throw error;
      // Replacing requirements changes their ids; scores already stored on candidates keep their own snapshot.
      const { error: delErr } = await supabase.from('hrm_position_requirements').delete().eq('position_id', positionId);
      if (delErr) throw delErr;
    } else {
      const { data, error } = await supabase
        .from('hrm_positions').insert({ ...row, created_by: actorId }).select('id').single();
      if (error) throw error;
      positionId = data.id;
    }
    const { error: reqErr } = await supabase
      .from('hrm_position_requirements').insert(reqs.map((r) => ({ ...r, position_id: positionId })));
    if (reqErr) throw reqErr;

    const position = await loadPosition(positionId);
    res.status(req.params.id ? 200 : 201).json({ position: positionDto(position, true) });
  } catch (err) {
    return serverError(res, 'savePosition', err);
  }
};

// GET /candidates/:id/ats — score, checklist, resume link, feedback rounds
export const getCandidateAts = async (req: Request, res: Response) => {
  try {
    if (!(await requireHrActor(req, res))) return;
    const { id } = req.params;
    const { data: cand, error } = await supabase
      .from('candidate_referrals')
      .select('id, candidate_name, current_stage, position_id, application_source, resume_path, ats_score_pct, ats_points, ats_total_points, ats_mandatory_missing, ats_detail, ats_scored_at, ats_verified_at, ats_verified_by, is_test')
      .eq('id', id).maybeSingle();
    if (error) throw error;
    if (!cand) return fail(res, 404, 'not_found', 'Candidate not found');

    const position = cand.position_id ? await loadPosition(cand.position_id) : null;
    let resumeUrl: string | null = null;
    if (cand.resume_path) {
      const { data } = await supabase.storage.from(RESUME_BUCKET).createSignedUrl(cand.resume_path, 300);
      resumeUrl = data?.signedUrl || null;
    }
    const { data: feedback } = await supabase
      .from('hrm_candidate_feedback')
      .select('round, round_type, outcome, rating, notes, created_at, updated_at, recorded_by_user:users!hrm_candidate_feedback_recorded_by_fkey(name)')
      .eq('candidate_id', id).order('round');
    let verifiedByName: string | null = null;
    if (cand.ats_verified_by) {
      const { data: u } = await supabase.from('users').select('name').eq('id', cand.ats_verified_by).maybeSingle();
      verifiedByName = u?.name || null;
    }

    res.status(200).json({
      candidateId: cand.id,
      stage: cand.current_stage,
      isTest: cand.is_test,
      applicationSource: cand.application_source,
      position: position ? positionDto(position, true) : null,
      resumeUrl,
      score: cand.ats_score_pct == null ? null : {
        pct: Number(cand.ats_score_pct),
        points: cand.ats_points,
        total: cand.ats_total_points,
        mandatoryMissing: cand.ats_mandatory_missing,
        detail: cand.ats_detail || [],
        scoredAt: cand.ats_scored_at,
        verifiedAt: cand.ats_verified_at,
        verifiedBy: verifiedByName,
      },
      feedback: (feedback || []).map((f: any) => ({
        round: f.round, roundType: f.round_type, outcome: f.outcome, rating: f.rating, notes: f.notes,
        recordedBy: f.recorded_by_user?.name || null, createdAt: f.created_at, updatedAt: f.updated_at,
      })),
    });
  } catch (err) {
    return serverError(res, 'getCandidateAts', err);
  }
};

// PUT /candidates/:id/ats { positionId?, metRequirementIds[] } — HR verifies the checklist and the score is recomputed
export const verifyCandidateAts = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const { id } = req.params;
    const { data: cand } = await supabase
      .from('candidate_referrals').select('id, position_id, ats_detail').eq('id', id).maybeSingle();
    if (!cand) return fail(res, 404, 'not_found', 'Candidate not found');

    const positionId = str(req.body?.positionId, 36) || cand.position_id;
    if (!positionId) return fail(res, 400, 'validation', 'Choose the position this candidate is being scored for');
    const position = await loadPosition(positionId);
    if (!position) return fail(res, 404, 'not_found', 'Position not found');

    const met: string[] = Array.isArray(req.body?.metRequirementIds) ? req.body.metRequirementIds : [];
    const validIds = new Set(position.requirements.map((r: Requirement) => r.id));
    const metIds = new Set(met.filter((x) => typeof x === 'string' && validIds.has(x)));
    const claimedIds = new Set<string>(
      (cand.position_id === positionId ? (cand.ats_detail || []) : [])
        .filter((d: any) => d.claimed).map((d: any) => d.id));
    const ats = computeAts(position.requirements, metIds, claimedIds);
    const now = new Date().toISOString();

    const { error } = await supabase.from('candidate_referrals').update({
      position_id: positionId,
      ats_score_pct: ats.pct,
      ats_points: ats.points,
      ats_total_points: ats.total,
      ats_mandatory_missing: ats.mandatoryMissing,
      ats_detail: ats.detail,
      ats_scored_at: now,
      ats_verified_by: actorId,
      ats_verified_at: now,
    }).eq('id', id);
    if (error) throw error;

    await logHrmActivity(supabase, id, 'ats_verified', {
      position_title: position.title, ats_pct: ats.pct, ats_points: ats.points, ats_total: ats.total,
      mandatory_missing: ats.mandatoryMissing,
    }, actorId);

    res.status(200).json({ ok: true, score: { pct: ats.pct, points: ats.points, total: ats.total, mandatoryMissing: ats.mandatoryMissing, detail: ats.detail } });
  } catch (err) {
    return serverError(res, 'verifyCandidateAts', err);
  }
};

/**
 * Stage each feedback outcome leads to. 'hold' never moves the candidate.
 * Round 1 (HR call): selected → screened, not selected → rejected.
 * Round 2 (interview): selected → shortlisted (auto-drafts the offer letter), not selected → rejected.
 */
const TARGET_STAGE: Record<number, Partial<Record<Outcome, string>>> = {
  1: { selected: 'screened', not_selected: 'rejected' },
  2: { selected: 'shortlisted', not_selected: 'rejected' },
};
const STAGE_ORDER = ['new', 'contacted', 'screened', 'interview', 'shortlisted', 'offer', 'joined'];

/**
 * Candidate email for a feedback outcome. not_selected has none here: moveStage → rejected
 * already sends the rejection email.
 */
function feedbackEmailKind(round: number, outcome: Outcome): HrmOnboardingEmailKind | null {
  if (outcome === 'hold') return 'application_on_hold';
  if (outcome === 'selected') return round === 1 ? 'interview_shortlisted' : 'interview_cleared';
  return null;
}

/** Awaited (so it completes on serverless) but never fails the request. */
async function sendFeedbackEmail(cand: any, kind: HrmOnboardingEmailKind): Promise<boolean> {
  const to = String(cand?.candidate_email || '').trim();
  if (!isEmail(to)) return false;
  try {
    await sendHrmOnboardingEmail(supabase, {
      to, kind, vars: { candidate_name: cand.candidate_name, candidate_role: cand.candidate_role },
    });
    return true;
  } catch (err: any) {
    console.warn(`[hrmAts] feedback email (${kind}) failed:`, err?.message || err);
    return false;
  }
}

// PUT /candidates/:id/feedback/:round { outcome, rating?, notes? }
export const saveFeedback = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const { id } = req.params;
    const round = Number(req.params.round);
    if (round !== 1 && round !== 2) return fail(res, 400, 'validation', 'Round must be 1 or 2');
    const outcome = String(req.body?.outcome || '') as Outcome;
    if (!OUTCOMES.includes(outcome)) return fail(res, 400, 'validation', 'Outcome must be selected, hold or not_selected');
    const ratingRaw = req.body?.rating;
    const rating = ratingRaw == null || ratingRaw === '' ? null : Math.round(Number(ratingRaw));
    if (rating != null && (!Number.isFinite(rating) || rating < 1 || rating > 5)) {
      return fail(res, 400, 'validation', 'Rating must be 1–5');
    }
    const notes = str(req.body?.notes, 4000) || null;
    if (outcome !== 'selected' && !notes) return fail(res, 400, 'validation', 'Please add notes for Hold / Not Selected');

    const { data: cand } = await supabase
      .from('candidate_referrals')
      .select('id, current_stage, candidate_name, candidate_email, candidate_role')
      .eq('id', id).maybeSingle();
    if (!cand) return fail(res, 404, 'not_found', 'Candidate not found');
    const stage = cand.current_stage || 'new';
    if (stage === 'rejected' || stage === 'joined') {
      return fail(res, 409, 'closed', `Candidate is already ${stage}; feedback can no longer change the pipeline`);
    }

    if (round === 2) {
      const { data: r1 } = await supabase
        .from('hrm_candidate_feedback').select('outcome').eq('candidate_id', id).eq('round', 1).maybeSingle();
      if (r1?.outcome !== 'selected') {
        return fail(res, 409, 'round1_required', 'Round 1 (HR call) must be Selected before recording the interview');
      }
    }

    // Previous outcome for this round: the candidate is emailed only when the outcome changes.
    const { data: prevRow, error: prevErr } = await supabase
      .from('hrm_candidate_feedback').select('outcome').eq('candidate_id', id).eq('round', round).maybeSingle();
    if (prevErr) throw prevErr;
    const outcomeChanged = prevRow?.outcome !== outcome;

    const now = new Date().toISOString();
    const { error: upErr } = await supabase.from('hrm_candidate_feedback').upsert({
      candidate_id: id, round, round_type: ROUND_TYPE[round], outcome, rating, notes,
      recorded_by: actorId, updated_at: now,
    }, { onConflict: 'candidate_id,round' });
    if (upErr) throw upErr;

    const emailKind = outcomeChanged ? feedbackEmailKind(round, outcome) : null;
    const candidateEmailed = emailKind ? await sendFeedbackEmail(cand, emailKind) : false;
    // Lets the UI warn HR when the candidate email could not be sent.
    const emailInfo = emailKind ? { emailKind, candidateEmailed } : {};

    await logHrmActivity(supabase, id, 'feedback_recorded', {
      round, round_type: ROUND_TYPE[round], outcome, rating,
      ...(emailKind ? { email_kind: emailKind, candidate_emailed: candidateEmailed } : {}),
    }, actorId);

    // Move the pipeline forward (never backwards) along legal transitions.
    const target = TARGET_STAGE[round][outcome];
    const moved: string[] = [];
    if (target) {
      const alreadyPast = target !== 'rejected' && STAGE_ORDER.indexOf(stage) >= STAGE_ORDER.indexOf(target);
      if (!alreadyPast) {
        const path = stagePath(stage, target);
        if (!path) {
          return res.status(200).json({ ok: true, ...emailInfo, moved, warning: `Saved, but cannot move from "${stage}" to "${target}"` });
        }
        const label = round === 1 ? 'HR call' : 'Interview';
        const reason = `${label} feedback: ${outcome.replace('_', ' ')}${notes ? ` – ${notes.slice(0, 200)}` : ''}`;
        for (const next of path) {
          const result = await invokeMoveStage((req as any).user, id, next, reason);
          if (result.status >= 400) {
            return res.status(200).json({ ok: true, ...emailInfo, moved, warning: result.body?.error || `Could not move to ${next}` });
          }
          moved.push(next);
        }
      }
    }

    res.status(200).json({ ok: true, ...emailInfo, moved });
  } catch (err) {
    return serverError(res, 'saveFeedback', err);
  }
};
