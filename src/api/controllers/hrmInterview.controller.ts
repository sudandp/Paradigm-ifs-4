/**
 * HRM Round-2 interview scheduling (table hrm_interviews, migration 20261213).
 *
 * HR schedules an interview once Round 1 (HR call) is Selected. Scheduling, rescheduling and
 * cancelling email the candidate (branded) and the interviewer with an .ics calendar invite
 * (stable UID, SEQUENCE bumped on every change, METHOD:CANCEL on cancel), notify the interviewer
 * in-app, and write to the candidate's activity feed. Completed / no-show only update the status.
 */
import { Request, Response } from 'express';
import { createClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';
import { logHrmActivity } from '../lib/onboardingInviteService.js';
import { escapeHtml, sendHrmOnboardingEmail, type HrmOnboardingEmailKind } from '../lib/hrmOnboardingEmails.js';
import { HRM_COMPANY_NAME } from '../lib/hrmBrand.js';
import { buildIcs, icsAttachment } from '../lib/hrmIcs.js';
import { sendEmailLogic } from '../../../api/send-email.js';
import { requireHrActor } from './hrmOnboarding.controller.js';

dotenv.config();
dotenv.config({ path: '.env.local' });

const supabase = createClient(
  process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || '',
);

// ─── Constants ────────────────────────────────────────────────────────────────

const MODES = ['in_person', 'phone', 'video'] as const;
type Mode = typeof MODES[number];
const MODE_LABEL: Record<Mode, string> = { in_person: 'In person', phone: 'Phone call', video: 'Video call' };
const ACTIONS = ['reschedule', 'cancel', 'complete', 'no_show'] as const;
type Action = typeof ACTIONS[number];

const MIN_DURATION = 10;
const MAX_DURATION = 480;
const MAX_DAYS_AHEAD = 180;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Users offered as interviewers: HR roles plus anyone whose role looks like a manager / head. */
const INTERVIEWER_ROLES = [
  'admin', 'super_admin', 'superadmin', 'management',
  'hr', 'hr_ops', 'hr_manager', 'hr_head', 'hr_recruitment', 'recruiter',
];

const INTERVIEW_COLUMNS =
  'id, candidate_id, round, scheduled_at, duration_mins, mode, location, interviewer_user_id, interviewer_name, notes, status, ics_sequence, created_by, created_at, updated_at';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const fail = (res: Response, status: number, code: string, error: string) =>
  res.status(status).json({ error, code });

const serverError = (res: Response, where: string, err: any) => {
  console.error(`[hrmInterview] ${where}:`, err?.message || err);
  return res.status(500).json({ error: 'Something went wrong. Please try again.', code: 'server_error' });
};

const str = (v: any, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

const formatIst = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true,
  }).format(new Date(iso)) + ' IST';

const interviewDto = (r: any) => ({
  id: r.id,
  candidateId: r.candidate_id,
  round: r.round,
  scheduledAt: r.scheduled_at,
  durationMins: r.duration_mins,
  mode: r.mode,
  location: r.location,
  interviewerUserId: r.interviewer_user_id,
  interviewerName: r.interviewer_name,
  notes: r.notes,
  status: r.status,
  sequence: r.ics_sequence ?? 0,
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

interface SlotInput {
  scheduledAt: string;
  durationMins: number;
  mode: Mode;
  location: string | null;
  interviewerUserId: string | null;
  interviewerName: string;
  interviewerEmail: string | null;
  notes: string | null;
}

/** Validates the schedule fields of a schedule / reschedule request. Returns an error message or the parsed slot. */
async function parseSlot(b: any, current?: any): Promise<SlotInput | string> {
  const when = new Date(str(b.scheduledAt, 40) || current?.scheduled_at || '');
  if (isNaN(when.getTime())) return 'Choose the interview date and time';
  const now = Date.now();
  if (when.getTime() <= now + 60_000) return 'The interview time must be in the future';
  if (when.getTime() > now + MAX_DAYS_AHEAD * 86_400_000) return `The interview must be within the next ${MAX_DAYS_AHEAD} days`;

  const durRaw = b.durationMins ?? current?.duration_mins ?? 30;
  const durationMins = Math.round(Number(durRaw));
  if (!Number.isFinite(durationMins) || durationMins < MIN_DURATION || durationMins > MAX_DURATION) {
    return `Duration must be ${MIN_DURATION}–${MAX_DURATION} minutes`;
  }

  const mode = (b.mode ?? current?.mode) as Mode;
  if (!MODES.includes(mode)) return 'Mode must be in_person, phone or video';

  const location = (b.location !== undefined ? str(b.location, 500) : (current?.location || '')) || null;
  if (mode === 'in_person' && !location) return 'Enter the interview address';
  if (mode === 'video' && !(location && /^https:\/\/\S+$/i.test(location))) {
    return 'Enter the video meeting link (starting with https://)';
  }

  const userIdIn = b.interviewerUserId !== undefined ? str(b.interviewerUserId, 36) : (current?.interviewer_user_id || '');
  let interviewerName = b.interviewerName !== undefined ? str(b.interviewerName, 120) : (current?.interviewer_name || '');
  let interviewerUserId: string | null = null;
  let interviewerEmail: string | null = null;
  if (userIdIn) {
    if (!UUID_RE.test(userIdIn)) return 'Invalid interviewer';
    const { data: u, error } = await supabase
      .from('users').select('id, name, email, is_blocked, left_date').eq('id', userIdIn).maybeSingle();
    if (error) throw error;
    if (!u || u.is_blocked || u.left_date) return 'The selected interviewer is not an active user';
    interviewerUserId = u.id;
    interviewerEmail = u.email && isEmail(String(u.email)) ? String(u.email) : null;
    if (!interviewerName) interviewerName = String(u.name || '').slice(0, 120);
  }
  if (interviewerName.length < 2) return 'Enter the interviewer name or choose a user';

  const notes = (b.notes !== undefined ? str(b.notes, 2000) : (current?.notes || '')) || null;
  return { scheduledAt: when.toISOString(), durationMins, mode, location, interviewerUserId, interviewerName, interviewerEmail, notes };
}

async function loadCandidate(id: string) {
  const { data, error } = await supabase
    .from('candidate_referrals')
    .select('id, candidate_name, candidate_email, candidate_role, current_stage, is_test')
    .eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
}

async function interviewerEmailFor(userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const { data } = await supabase.from('users').select('email').eq('id', userId).maybeSingle();
  return data?.email && isEmail(String(data.email)) ? String(data.email) : null;
}

type Change = 'scheduled' | 'rescheduled' | 'cancelled';

function icsFor(row: any, cand: any, method: 'REQUEST' | 'CANCEL', audience: 'candidate' | 'interviewer', attendeeEmail: string) {
  const role = cand.candidate_role ? ` – ${cand.candidate_role}` : '';
  const summary = audience === 'candidate'
    ? `Interview with ${HRM_COMPANY_NAME}${role}`
    : `Interview: ${cand.candidate_name || 'Candidate'}${role}`;
  const description = [
    `${MODE_LABEL[row.mode as Mode] || row.mode} interview (Round ${row.round || 2})`,
    audience === 'candidate' ? `Interviewer: ${row.interviewer_name}` : `Candidate: ${cand.candidate_name || ''}`,
    row.location ? `${row.mode === 'video' ? 'Meeting link' : 'Location'}: ${row.location}` : '',
    `Organised by ${HRM_COMPANY_NAME} HR`,
  ].filter(Boolean).join('\n');
  const organizerEmail = String(process.env.HRM_INTERVIEW_ORGANIZER_EMAIL || '').trim();
  return buildIcs({
    uid: `hrm-interview-${row.id}@paradigmfms.com`,
    sequence: row.ics_sequence ?? 0,
    start: new Date(row.scheduled_at),
    durationMins: row.duration_mins || 30,
    summary,
    description,
    location: row.location || (row.mode === 'phone' ? 'Phone call' : ''),
    url: row.mode === 'video' ? row.location : undefined,
    method,
    organizer: isEmail(organizerEmail) ? { name: `${HRM_COMPANY_NAME} HR`, email: organizerEmail } : null,
    attendees: [{ name: audience === 'candidate' ? cand.candidate_name : row.interviewer_name, email: attendeeEmail }],
  });
}

async function emailCandidate(row: any, cand: any, change: Change): Promise<boolean> {
  const to = String(cand.candidate_email || '').trim();
  if (!isEmail(to)) return false;
  const method = change === 'cancelled' ? 'CANCEL' : 'REQUEST';
  const kind: HrmOnboardingEmailKind = `interview_${change}`;
  try {
    await sendHrmOnboardingEmail(supabase, {
      to,
      kind,
      vars: {
        candidate_name: cand.candidate_name,
        candidate_role: cand.candidate_role,
        interview_at: row.scheduled_at,
        interview_duration_mins: row.duration_mins,
        interview_mode: row.mode,
        interview_location: row.location,
        interviewer_name: row.interviewer_name,
      },
      attachments: [icsAttachment(icsFor(row, cand, method, 'candidate', to), method)],
    });
    return true;
  } catch (err: any) {
    console.warn(`[hrmInterview] candidate email (${change}) failed:`, err?.message || err);
    return false;
  }
}

async function emailInterviewer(row: any, cand: any, change: Change, to: string | null): Promise<boolean> {
  if (!to) return false;
  const method = change === 'cancelled' ? 'CANCEL' : 'REQUEST';
  const heading = { scheduled: 'Interview scheduled', rescheduled: 'Interview rescheduled', cancelled: 'Interview cancelled' }[change];
  const rows = [
    ['Candidate', cand.candidate_name],
    ['Role', cand.candidate_role],
    ['Date & time', formatIst(row.scheduled_at)],
    ['Duration', `${row.duration_mins} minutes`],
    ['Mode', MODE_LABEL[row.mode as Mode] || row.mode],
    [row.mode === 'video' ? 'Meeting link' : 'Location', row.location],
    ['Notes', row.notes],
  ].filter(([, v]) => v)
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#64748b;vertical-align:top;">${escapeHtml(k)}</td><td style="padding:4px 0;font-weight:600;">${escapeHtml(v)}</td></tr>`)
    .join('');
  const link = `${String(process.env.APP_BASE_URL || 'https://app.paradigmfms.com').replace(/\/$/, '')}/hrm/candidate/${row.candidate_id}`;
  const html = `
    <div style="font-family: Arial, sans-serif; padding: 20px; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #e2e8f0; border-radius: 8px;">
      <h2 style="color: ${change === 'cancelled' ? '#64748b' : '#006B3F'}; border-bottom: 2px solid #006B3F; padding-bottom: 10px;">${heading}</h2>
      <p>Dear <strong>${escapeHtml(row.interviewer_name)}</strong>,</p>
      <p>${change === 'cancelled'
        ? 'The following interview has been cancelled. The attached calendar update removes it from your calendar.'
        : `You are the interviewer for the following ${change === 'rescheduled' ? 'rescheduled ' : ''}interview. A calendar invite is attached.`}</p>
      <table style="border-collapse:collapse;font-size:14px;">${rows}</table>
      <p><a href="${escapeHtml(link)}" style="color:#006B3F;">Open the candidate in the HRM app</a></p>
      <br><p>Regards,</p><p><strong>HR Recruitment Team</strong><br>${HRM_COMPANY_NAME}</p>
    </div>`;
  try {
    await sendEmailLogic({
      to,
      subject: `${heading}: ${String(cand.candidate_name || 'Candidate').replace(/[\r\n]+/g, ' ')} – ${formatIst(row.scheduled_at)}`,
      html,
      reportType: 'hrm_onboarding',
      triggerType: 'hrm_onboarding',
      attachments: [icsAttachment(icsFor(row, cand, method, 'interviewer', to), method)],
    });
    return true;
  } catch (err: any) {
    console.warn(`[hrmInterview] interviewer email (${change}) failed:`, err?.message || err);
    return false;
  }
}

async function notifyInterviewer(userId: string | null, row: any, cand: any, change: Change) {
  if (!userId) return;
  const message = `${change === 'cancelled' ? '❌ Interview cancelled' : change === 'rescheduled' ? '🔁 Interview rescheduled' : '📅 Interview scheduled'}: `
    + `${cand.candidate_name || 'Candidate'}${cand.candidate_role ? ` (${cand.candidate_role})` : ''} · ${formatIst(row.scheduled_at)}`;
  const linkTo = `/hrm/candidate/${row.candidate_id}`;
  const { error } = await supabase.from('notifications').insert({
    user_id: userId,
    message,
    type: 'task_assigned',
    severity: 'Medium',
    link_to: linkTo,
    metadata: { category: `interview_${change}`, candidateId: row.candidate_id, interviewId: row.id, isTest: !!cand.is_test },
    is_read: false,
  });
  if (error) console.error('[hrmInterview] in-app notification insert failed:', error.message);
  supabase.functions.invoke('send-notification', {
    body: { userIds: [userId], title: 'Interview', message, data: { type: 'task_assigned', link: linkTo } },
  }).catch((err: any) => console.warn('[hrmInterview] push failed:', err?.message));
}

/** Emails + in-app notification + activity log for a schedule change. */
async function announce(row: any, cand: any, change: Change, actorId: string, extra: Record<string, any> = {}) {
  const interviewerEmail = await interviewerEmailFor(row.interviewer_user_id);
  const [candidateEmailed, interviewerEmailed] = await Promise.all([
    emailCandidate(row, cand, change),
    emailInterviewer(row, cand, change, interviewerEmail),
  ]);
  await notifyInterviewer(row.interviewer_user_id, row, cand, change);
  await logHrmActivity(supabase, row.candidate_id, `interview_${change}`, {
    interview_id: row.id, round: row.round, scheduled_at: row.scheduled_at, duration_mins: row.duration_mins,
    mode: row.mode, interviewer_name: row.interviewer_name, candidate_emailed: candidateEmailed,
    interviewer_emailed: interviewerEmailed, ...extra,
  }, actorId);
  return { candidate: candidateEmailed, interviewer: interviewerEmailed };
}

// ═════════════════════════════════════════════════════════════════════════════
// Handlers (mounted under /api/hrm, behind authMiddleware)
// ═════════════════════════════════════════════════════════════════════════════

// GET /candidates/:id/interviews → { interviews[], interviewers[] }
export const listInterviews = async (req: Request, res: Response) => {
  try {
    if (!(await requireHrActor(req, res))) return;
    const id = str(req.params.id, 36);
    if (!UUID_RE.test(id)) return fail(res, 404, 'not_found', 'Candidate not found');
    const { data, error } = await supabase
      .from('hrm_interviews').select(INTERVIEW_COLUMNS)
      .eq('candidate_id', id).order('scheduled_at', { ascending: false }).limit(50);
    if (error) throw error;

    const { data: users, error: uErr } = await supabase
      .from('users').select('id, name, role_id, is_blocked, left_date')
      .or(`role_id.in.(${INTERVIEWER_ROLES.join(',')}),role_id.ilike.*manager*,role_id.ilike.*head*`)
      .order('name').limit(500);
    if (uErr) throw uErr;

    res.status(200).json({
      interviews: (data || []).map(interviewDto),
      interviewers: (users || [])
        .filter((u: any) => !u.is_blocked && !u.left_date && u.name)
        .map((u: any) => ({ id: u.id, name: u.name, role: u.role_id })),
    });
  } catch (err) {
    return serverError(res, 'listInterviews', err);
  }
};

// POST /candidates/:id/interviews { scheduledAt, durationMins?, mode, location?, interviewerUserId?, interviewerName?, notes? }
export const scheduleInterview = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const id = str(req.params.id, 36);
    if (!UUID_RE.test(id)) return fail(res, 404, 'not_found', 'Candidate not found');
    const cand = await loadCandidate(id);
    if (!cand) return fail(res, 404, 'not_found', 'Candidate not found');
    const stage = cand.current_stage || 'new';
    if (stage === 'rejected' || stage === 'joined') {
      return fail(res, 409, 'closed', `Candidate is already ${stage}; an interview can't be scheduled`);
    }
    const { data: r1, error: r1Err } = await supabase
      .from('hrm_candidate_feedback').select('outcome').eq('candidate_id', id).eq('round', 1).maybeSingle();
    if (r1Err) throw r1Err;
    if (r1?.outcome !== 'selected') {
      return fail(res, 409, 'round1_required', 'Round 1 (HR call) must be Selected before scheduling the interview');
    }
    const { data: open, error: openErr } = await supabase
      .from('hrm_interviews').select('id').eq('candidate_id', id).eq('round', 2).eq('status', 'scheduled').limit(1);
    if (openErr) throw openErr;
    if (open?.length) {
      return fail(res, 409, 'already_scheduled', 'An interview is already scheduled. Reschedule or cancel it instead.');
    }

    const slot = await parseSlot(req.body || {});
    if (typeof slot === 'string') return fail(res, 400, 'validation', slot);

    const { data: row, error } = await supabase.from('hrm_interviews').insert({
      candidate_id: id,
      round: 2,
      scheduled_at: slot.scheduledAt,
      duration_mins: slot.durationMins,
      mode: slot.mode,
      location: slot.location,
      interviewer_user_id: slot.interviewerUserId,
      interviewer_name: slot.interviewerName,
      notes: slot.notes,
      status: 'scheduled',
      ics_sequence: 0,
      created_by: actorId,
    }).select(INTERVIEW_COLUMNS).single();
    if (error) {
      // Partial unique index (one open interview per candidate + round) lost a race.
      if ((error as any).code === '23505') {
        return fail(res, 409, 'already_scheduled', 'An interview is already scheduled. Reschedule or cancel it instead.');
      }
      throw error;
    }

    const emailed = await announce(row, cand, 'scheduled', actorId);
    res.status(201).json({ interview: interviewDto(row), emailed });
  } catch (err) {
    return serverError(res, 'scheduleInterview', err);
  }
};

// PUT /interviews/:interviewId { action: reschedule|cancel|complete|no_show, ...slot fields for reschedule, reason? }
export const updateInterview = async (req: Request, res: Response) => {
  try {
    const actorId = await requireHrActor(req, res);
    if (!actorId) return;
    const interviewId = str(req.params.interviewId, 36);
    if (!UUID_RE.test(interviewId)) return fail(res, 404, 'not_found', 'Interview not found');
    const b = req.body || {};
    const action = String(b.action || '') as Action;
    if (!ACTIONS.includes(action)) return fail(res, 400, 'validation', 'Action must be reschedule, cancel, complete or no_show');

    const { data: current, error: curErr } = await supabase
      .from('hrm_interviews').select(INTERVIEW_COLUMNS).eq('id', interviewId).maybeSingle();
    if (curErr) throw curErr;
    if (!current) return fail(res, 404, 'not_found', 'Interview not found');
    if (current.status !== 'scheduled') {
      return fail(res, 409, 'not_scheduled', `This interview is already ${current.status.replace('_', ' ')}`);
    }
    const cand = await loadCandidate(current.candidate_id);
    if (!cand) return fail(res, 404, 'not_found', 'Candidate not found');
    const now = new Date().toISOString();

    if (action === 'complete' || action === 'no_show') {
      const status = action === 'complete' ? 'completed' : 'no_show';
      const { data: row, error } = await supabase.from('hrm_interviews')
        .update({ status, updated_at: now })
        .eq('id', interviewId).eq('status', 'scheduled')
        .select(INTERVIEW_COLUMNS).maybeSingle();
      if (error) throw error;
      if (!row) return fail(res, 409, 'not_scheduled', 'This interview was changed by someone else. Reload and try again.');
      await logHrmActivity(supabase, row.candidate_id, `interview_${status}`, {
        interview_id: row.id, round: row.round, scheduled_at: row.scheduled_at, interviewer_name: row.interviewer_name,
      }, actorId);
      return res.status(200).json({ interview: interviewDto(row), emailed: { candidate: false, interviewer: false } });
    }

    if (action === 'cancel') {
      const reason = str(b.reason, 500) || null;
      const { data: row, error } = await supabase.from('hrm_interviews')
        .update({ status: 'cancelled', ics_sequence: (current.ics_sequence ?? 0) + 1, updated_at: now })
        .eq('id', interviewId).eq('status', 'scheduled')
        .select(INTERVIEW_COLUMNS).maybeSingle();
      if (error) throw error;
      if (!row) return fail(res, 409, 'not_scheduled', 'This interview was changed by someone else. Reload and try again.');
      // Only future interviews are announced; cancelling a past slot is just bookkeeping.
      if (new Date(row.scheduled_at).getTime() > Date.now()) {
        const emailed = await announce(row, cand, 'cancelled', actorId, reason ? { reason } : {});
        return res.status(200).json({ interview: interviewDto(row), emailed });
      }
      await logHrmActivity(supabase, row.candidate_id, 'interview_cancelled', {
        interview_id: row.id, round: row.round, scheduled_at: row.scheduled_at, ...(reason ? { reason } : {}),
      }, actorId);
      const emailed = { candidate: false, interviewer: false };
      return res.status(200).json({ interview: interviewDto(row), emailed });
    }

    // reschedule
    const stage = cand.current_stage || 'new';
    if (stage === 'rejected' || stage === 'joined') {
      return fail(res, 409, 'closed', `Candidate is already ${stage}; cancel the interview instead`);
    }
    const slot = await parseSlot(b, current);
    if (typeof slot === 'string') return fail(res, 400, 'validation', slot);
    const { data: row, error } = await supabase.from('hrm_interviews')
      .update({
        scheduled_at: slot.scheduledAt,
        duration_mins: slot.durationMins,
        mode: slot.mode,
        location: slot.location,
        interviewer_user_id: slot.interviewerUserId,
        interviewer_name: slot.interviewerName,
        notes: slot.notes,
        ics_sequence: (current.ics_sequence ?? 0) + 1,
        updated_at: now,
      })
      .eq('id', interviewId).eq('status', 'scheduled').eq('ics_sequence', current.ics_sequence ?? 0)
      .select(INTERVIEW_COLUMNS).maybeSingle();
    if (error) throw error;
    if (!row) return fail(res, 409, 'not_scheduled', 'This interview was changed by someone else. Reload and try again.');

    // A replaced interviewer gets a cancellation for the old slot (same UID, so their calendar drops it).
    if (current.interviewer_user_id && current.interviewer_user_id !== row.interviewer_user_id) {
      const oldRow = { ...current, ics_sequence: row.ics_sequence };
      const oldEmail = await interviewerEmailFor(current.interviewer_user_id);
      await emailInterviewer(oldRow, cand, 'cancelled', oldEmail);
      await notifyInterviewer(current.interviewer_user_id, oldRow, cand, 'cancelled');
    }
    const emailed = await announce(row, cand, 'rescheduled', actorId, {
      previous_scheduled_at: current.scheduled_at,
      ...(current.interviewer_name !== row.interviewer_name ? { previous_interviewer_name: current.interviewer_name } : {}),
    });
    res.status(200).json({ interview: interviewDto(row), emailed });
  } catch (err) {
    return serverError(res, 'updateInterview', err);
  }
};
