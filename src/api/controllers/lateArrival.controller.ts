/**
 * Late-arrival gate (office staff at head office).
 *
 * Office staff who have not punched in by the cutoff (default 10:00 IST) can still use the app,
 * but can't punch in until they: send a late-arrival request mail to latecomers@ (sent by this
 * server, so delivery is confirmed), use their monthly permission hours, or apply leave. Admins
 * may also skip; management staff are never gated. Punch-in access lasts until the access-end
 * time (default 19:00 IST); after that only punch-out is allowed. "gated" below means punching
 * is locked; the app (components/attendance/LateArrivalGate.tsx) shows the gate on punch screens.
 *
 * Every decision is made here; the app only renders what /status returns. One row per person per
 * day in late_arrival_requests records how they were let in.
 */
import { Request, Response } from 'express';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { sendEmailLogic } from '../../../api/send-email.js';
import {
  resolveLateArrivalGateConfig, classifyLateArrivalRole, nowInIST, istDateTime, hhmmToMinutes,
  minutesToHHmm, formatLateDuration, permissionRequestMinutes, LateArrivalGateConfig,
} from '../../../utils/lateArrivalGate.js';

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

const db = (): SupabaseClient => createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

/** Shown as the approver of requests the system approves by rule (matches the Correction label). */
const AUTO_APPROVER_NAME = 'Paradigm AI';
/** reason on the punches a late-arrival permission adds (also used to find them again). */
const PERMISSION_PUNCH_REASON = 'Auto-inserted from approved Permission Request (late arrival, auto-approved)';

const REVIEWER_ROLES = ['admin', 'super_admin', 'superadmin', 'developer', 'hr', 'hr_ops', 'management'];
const isReviewerRole = (role: string) => REVIEWER_ROLES.includes(role) || role.includes('director');

/** Leave types that mean "not expected at the office now" and so lift the gate. */
const NON_RESOLVING_LEAVE_TYPES = ['permission', 'correction', 'regularization', 'blue leave work', 'holiday work'];
const DEAD_STATUSES = ['rejected', 'withdrawn', 'cancelled'];

/** settings.attendance_settings is saved snake_case (services/api.ts toSnakeCase); read it camelCase. */
const camelize = (v: any): any => {
  if (Array.isArray(v)) return v.map(camelize);
  if (v && typeof v === 'object') {
    const out: Record<string, any> = {};
    for (const k of Object.keys(v)) out[k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase())] = camelize(v[k]);
    return out;
  }
  return v;
};

const escapeHtml = (s: any) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface GateContext {
  cfg: LateArrivalGateConfig;
  attendanceSettings: any;
  user: any;
  roleClass: 'office' | 'admin' | 'exempt';
  today: string;
  nowMins: number;
  cutoffMins: number;
  accessEndMins: number;
}

async function loadContext(supabase: SupabaseClient, userId: string): Promise<GateContext> {
  const [{ data: settingsRow, error: settingsErr }, { data: user, error: userErr }] = await Promise.all([
    supabase.from('settings').select('attendance_settings').eq('id', 'singleton').maybeSingle(),
    supabase.from('users').select('id, name, email, role_id, reporting_manager_id').eq('id', userId).maybeSingle(),
  ]);
  // A failed lookup must not read as "no user" (that silently exempts everyone): surface it.
  if (settingsErr) throw new Error(`Could not load attendance settings: ${settingsErr.message}`);
  if (userErr) throw new Error(`Could not load user: ${userErr.message}`);
  const attendanceSettings = camelize((settingsRow as any)?.attendance_settings || {});
  const cfg = resolveLateArrivalGateConfig(attendanceSettings);
  const { dateStr, minutes } = nowInIST();
  return {
    cfg,
    attendanceSettings,
    user,
    roleClass: user ? classifyLateArrivalRole(user.role_id, attendanceSettings, cfg) : 'exempt',
    today: dateStr,
    nowMins: minutes,
    cutoffMins: hhmmToMinutes(cfg.cutoffTime),
    accessEndMins: hhmmToMinutes(cfg.accessUntilTime),
  };
}

async function isHeadOfficeUser(supabase: SupabaseClient, ctx: GateContext): Promise<boolean> {
  if (!ctx.cfg.headOfficeLocationIds.length) return true;
  const { data } = await supabase
    .from('user_locations')
    .select('location_id')
    .eq('user_id', ctx.user.id)
    .in('location_id', ctx.cfg.headOfficeLocationIds)
    .limit(1);
  return !!data?.length;
}

/**
 * Name of the office the person is arriving late to, for the permission request's Location
 * (normal permission requests copy it from the day's first punch, which doesn't exist yet here).
 * Prefers an assigned head-office location, then any assigned non-home site.
 */
async function getOfficeLocationName(supabase: SupabaseClient, ctx: GateContext): Promise<string | null> {
  const { data } = await supabase
    .from('user_locations')
    .select('location_id, locations(name)')
    .eq('user_id', ctx.user.id);
  const sites = (data || [])
    .map((r: any) => ({ id: r.location_id as string, name: (Array.isArray(r.locations) ? r.locations[0]?.name : r.locations?.name) as string | undefined }))
    .filter(s => s.name && !/home/i.test(s.name));
  const headOffice = sites.find(s => ctx.cfg.headOfficeLocationIds.includes(s.id));
  return (headOffice || sites[0])?.name || null;
}

/** Today's punches: whether they punched in at all, and whether they are punched in right now. */
async function getTodayPunchState(supabase: SupabaseClient, userId: string, today: string) {
  const start = istDateTime(today, '00:00');
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  const { data } = await supabase
    .from('attendance_events')
    .select('type, timestamp')
    .eq('user_id', userId)
    .gte('timestamp', start.toISOString())
    .lt('timestamp', end.toISOString())
    .in('type', ['punch-in', 'punch_in', 'punch-out', 'punch_out', 'site-in', 'site_in', 'site-out', 'site_out'])
    .order('timestamp', { ascending: true });
  const events = data || [];
  const isIn = (t: string) => t === 'punch-in' || t === 'punch_in' || t === 'site-in' || t === 'site_in';
  const last = events[events.length - 1];
  return { punchedInToday: events.some((e: any) => isIn(e.type)), checkedIn: !!last && isIn(last.type) };
}

async function getTodayLeave(supabase: SupabaseClient, userId: string, today: string) {
  const { data } = await supabase
    .from('leave_requests')
    .select('id, leave_type, status, day_option')
    .eq('user_id', userId)
    .lte('start_date', today)
    .gte('end_date', today);
  return (data || []).find((r: any) =>
    !DEAD_STATUSES.includes(String(r.status || '').toLowerCase())
    && !NON_RESOLVING_LEAVE_TYPES.includes(String(r.leave_type || '').toLowerCase())) || null;
}

async function getPermissionEligibility(supabase: SupabaseClient, ctx: GateContext, lateMinutes: number) {
  const rules = ctx.attendanceSettings?.office || {};
  const enabled = rules.enablePermission !== false;
  const poolMins = Math.round(((rules.maxPermissionDurationHours && rules.maxPermissionDurationHours >= 3) ? rules.maxPermissionDurationHours : 3) * 60);
  const maxCount = Number(rules.maxPermissionsPerMonth) || 3;

  const monthStart = `${ctx.today.slice(0, 7)}-01`;
  const [y, m] = ctx.today.split('-').map(Number);
  const nextMonthStart = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const { data } = await supabase
    .from('leave_requests')
    .select('id, status, correction_details, start_date')
    .eq('user_id', ctx.user.id)
    .eq('leave_type', 'Permission')
    .gte('start_date', monthStart)
    .lt('start_date', nextMonthStart);
  const live = (data || []).filter((r: any) => !DEAD_STATUSES.includes(String(r.status || '').toLowerCase()));
  const usedMins = live.reduce((sum: number, r: any) => sum + permissionRequestMinutes(r.correction_details), 0);
  const remainingMins = Math.max(0, poolMins - usedMins);

  let reason: string | null = null;
  if (!enabled) reason = 'Permission is turned off by the administrator.';
  else if (live.length >= maxCount) reason = `You have used all ${maxCount} permissions for this month.`;
  else if (lateMinutes > remainingMins) reason = remainingMins > 0
    ? `You are ${formatLateDuration(lateMinutes)} late but only have ${formatLateDuration(remainingMins)} of permission left this month.`
    : 'Your monthly permission hours are used up.';

  return { eligible: !reason, reason, poolMins, usedMins, remainingMins, countUsed: live.length, maxCount };
}

/** This month's late days, and how many of them were unlocked with a request mail. */
async function getMonthLateCounts(supabase: SupabaseClient, userId: string, today: string) {
  const { data, error } = await supabase
    .from('late_arrival_requests')
    .select('method')
    .eq('user_id', userId)
    .gte('request_date', `${today.slice(0, 7)}-01`)
    .lte('request_date', today);
  if (error) throw error;
  const rows = data || [];
  return { total: rows.length, emails: rows.filter((r: any) => r.method === 'email').length };
}

/** Office half-day threshold (Attendance Rules → office.minimumHoursHalfDay), as the attendance engine uses it. */
const halfDayHoursOf = (ctx: GateContext) => Number(ctx.attendanceSettings?.office?.minimumHoursHalfDay) || 4;

const accessUntilIso = (ctx: GateContext) => istDateTime(ctx.today, ctx.cfg.accessUntilTime).toISOString();

/** Inserts today's row; if one already exists (double tap / race) returns that one. */
async function recordUnlock(supabase: SupabaseClient, ctx: GateContext, row: Record<string, any>) {
  const payload = {
    user_id: ctx.user.id,
    request_date: ctx.today,
    late_minutes: Math.max(0, ctx.nowMins - ctx.cutoffMins),
    access_until: accessUntilIso(ctx),
    ...row,
  };
  const { data, error } = await supabase.from('late_arrival_requests').insert(payload).select('*').single();
  if (!error) return data;
  if ((error as any).code === '23505') {
    const { data: existing } = await supabase.from('late_arrival_requests')
      .select('*').eq('user_id', ctx.user.id).eq('request_date', ctx.today).maybeSingle();
    return existing;
  }
  throw error;
}

/**
 * The gate decision for the signed-in user.
 * gated=false → app is open. gated=true → mode 'late' (choose an option) or 'expired' (after the
 * access-end time; only punch-out allowed).
 */
async function computeStatus(supabase: SupabaseClient, ctx: GateContext) {
  const base = {
    cutoffTime: ctx.cfg.cutoffTime,
    accessUntilTime: ctx.cfg.accessUntilTime,
    today: ctx.today,
  };
  if (!ctx.cfg.enabled || !ctx.user || ctx.roleClass === 'exempt') return { ...base, gated: false, reason: 'not_applicable' };
  if (!(await isHeadOfficeUser(supabase, ctx))) return { ...base, gated: false, reason: 'not_head_office' };

  const { data: existing } = await supabase.from('late_arrival_requests')
    .select('*').eq('user_id', ctx.user.id).eq('request_date', ctx.today).maybeSingle();

  if (existing) {
    if (Date.now() < new Date(existing.access_until).getTime()) {
      return { ...base, gated: false, reason: 'unlocked', request: existing };
    }
    // Access window over: lock, but let them punch out.
    const { checkedIn } = await getTodayPunchState(supabase, ctx.user.id, ctx.today);
    return { ...base, gated: true, mode: 'expired', checkedIn, request: existing };
  }

  if (ctx.nowMins < ctx.cutoffMins) return { ...base, gated: false, reason: 'before_cutoff' };

  const { punchedInToday } = await getTodayPunchState(supabase, ctx.user.id, ctx.today);
  if (punchedInToday) return { ...base, gated: false, reason: 'punched_in' };

  // Leave / WFH applied for today (via the "Apply leave" option or earlier): record it and open up.
  const leave = await getTodayLeave(supabase, ctx.user.id, ctx.today);
  if (leave) {
    const request = await recordUnlock(supabase, ctx, { method: 'leave', leave_request_id: leave.id, status: 'pending' });
    return { ...base, gated: false, reason: 'leave', request };
  }

  const lateMinutes = ctx.nowMins - ctx.cutoffMins;
  const afterHours = ctx.nowMins >= ctx.accessEndMins;
  const [permission, counts] = await Promise.all([
    getPermissionEligibility(supabase, ctx, lateMinutes),
    getMonthLateCounts(supabase, ctx.user.id, ctx.today),
  ]);
  const requestsLimit = ctx.cfg.maxRequestsPerMonth;
  // Request mails only between the cutoff and requestWindowEnd (default 10:00–10:30 IST).
  const requestWindowOpen = ctx.nowMins < hhmmToMinutes(ctx.cfg.requestWindowEnd);
  return {
    ...base,
    gated: true,
    mode: 'late',
    lateMinutes,
    afterHours,
    canSkip: ctx.roleClass === 'admin',
    latecomersEmail: ctx.cfg.latecomersEmail,
    minReasonChars: ctx.cfg.minReasonChars,
    permission: afterHours ? { ...permission, eligible: false, reason: `Access ends at ${ctx.cfg.accessUntilTime}.` } : permission,
    monthLateCount: counts.total,
    requestsUsed: counts.emails,
    requestsLimit,
    requestsLeft: Math.max(0, requestsLimit - counts.emails),
    halfDayHours: halfDayHoursOf(ctx),
    requestWindowEnd: ctx.cfg.requestWindowEnd,
    requestWindowOpen,
  };
}

const userIdOf = (req: Request) => (req as any).user?.id as string | undefined;

/** Roles allowed to act as the user they are impersonating in the app ("Viewing as …"). */
const IMPERSONATOR_ROLES = ['admin', 'super_admin', 'superadmin', 'developer'];

/**
 * The user the gate is evaluated for. App impersonation is client-side only (the session token
 * stays the admin's), so the app sends X-Act-As-User; it is honoured only for admins/developers.
 */
async function gateUserId(req: Request, supabase: SupabaseClient): Promise<string | undefined> {
  const realId = userIdOf(req);
  const actAs = String(req.headers['x-act-as-user'] || '').trim();
  if (!realId || !actAs || actAs === realId) return realId;
  const { data } = await supabase.from('users').select('role_id').eq('id', realId).maybeSingle();
  if (!IMPERSONATOR_ROLES.includes(String((data as any)?.role_id || '').toLowerCase())) return realId;
  return actAs;
}

export async function getLateArrivalStatus(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const supabase = db();
    const userId = await gateUserId(req, supabase);
    if (!userId) return res.status(401).json({ error: 'Not signed in' });
    const ctx = await loadContext(supabase, userId);
    return res.json(await computeStatus(supabase, ctx));
  } catch (err: any) {
    console.error('[lateArrival] status failed:', err);
    return res.status(500).json({ error: err.message || 'Failed to check late-arrival status' });
  }
}

/** Common precondition for the unlock options: user must currently be gated in 'late' mode. */
async function requireLateGate(supabase: SupabaseClient, userId: string) {
  const ctx = await loadContext(supabase, userId);
  const status: any = await computeStatus(supabase, ctx);
  if (!status.gated || status.mode !== 'late') {
    return { ctx, status, error: status.gated ? 'Your access for today has ended.' : 'You are not blocked right now.' };
  }
  return { ctx, status, error: null as string | null };
}

/** Option: send the late-arrival request mail. Unlocks only once the SMTP server accepts it. */
export async function sendLateArrivalRequest(req: Request, res: Response) {
  try {
    const supabase = db();
    const userId = await gateUserId(req, supabase);
    if (!userId) return res.status(401).json({ error: 'Not signed in' });
    const { ctx, status, error } = await requireLateGate(supabase, userId);
    if (error) return res.status(409).json({ error, status });
    if (status.afterHours) return res.status(409).json({ error: `Requests can't be sent after ${ctx.cfg.accessUntilTime}. Please apply leave.` });
    if (!status.requestWindowOpen) {
      return res.status(409).json({ error: `Late requests can only be sent between ${ctx.cfg.cutoffTime} and ${ctx.cfg.requestWindowEnd}. Please use permission hours or apply leave.`, status });
    }
    if (!status.requestsLeft) {
      return res.status(409).json({ error: `You have already sent ${status.requestsUsed} of ${status.requestsLimit} late requests this month. Please use permission hours or apply leave.`, status });
    }

    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    if (reason.length < ctx.cfg.minReasonChars) {
      return res.status(400).json({ error: `Please describe why you are late (at least ${ctx.cfg.minReasonChars} characters).` });
    }

    const u = ctx.user;
    let managerName = '';
    if (u.reporting_manager_id) {
      const { data: mgr } = await supabase.from('users').select('name').eq('id', u.reporting_manager_id).maybeSingle();
      managerName = (mgr as any)?.name || '';
    }
    const nowLabel = minutesToHHmm(ctx.nowMins);
    const dateLabel = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date());
    const subject = `Late Arrival Request – ${String(u.name || 'Employee').replace(/[\r\n]+/g, ' ')} – ${dateLabel}, ${nowLabel}`;
    const row = (k: string, v: string) => `<tr><td style="padding:6px 12px;color:#64748b;font-size:13px;white-space:nowrap">${k}</td><td style="padding:6px 12px;color:#0f172a;font-size:13px;font-weight:600">${escapeHtml(v)}</td></tr>`;
    const html = `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden">
        <div style="background:#006B3F;color:#fff;padding:16px 20px;font-size:16px;font-weight:700">Late Arrival Request</div>
        <div style="padding:20px">
          <p style="margin:0 0 8px;color:#334155;font-size:14px"><strong>${escapeHtml(u.name)}</strong> wrote:</p>
          <div style="white-space:pre-wrap;background:#f8fafc;border-left:4px solid #006B3F;padding:12px 14px;border-radius:4px;color:#0f172a;font-size:14px;line-height:1.5">${escapeHtml(reason)}</div>
          <table style="border-collapse:collapse;margin-top:16px;width:100%">
            ${row('Employee', u.name || '')}
            ${row('Email', u.email || '')}
            ${managerName ? row('Reporting manager', managerName) : ''}
            ${row('Date', dateLabel)}
            ${row('Request time', `${nowLabel} (cutoff ${ctx.cfg.cutoffTime})`)}
            ${row('Late by', formatLateDuration(status.lateMinutes))}
            ${row('Late days this month', String((status.monthLateCount || 0) + 1))}
            ${row('Request mails this month', `${(status.requestsUsed || 0) + 1} of ${status.requestsLimit}`)}
          </table>
          <p style="margin:16px 0 0;color:#64748b;font-size:12px">The employee has been given app access until ${ctx.cfg.accessUntilTime} today. Reply to this email to reach them directly.</p>
        </div>
      </div>`;

    let info: any;
    try {
      info = await sendEmailLogic({
        to: ctx.cfg.latecomersEmail,
        cc: u.email || undefined,
        replyTo: u.email || undefined,
        subject,
        html,
        reportType: 'late_arrival_request',
        triggerType: 'late_arrival',
      }, SUPABASE_URL, SUPABASE_SERVICE_KEY);
    } catch (mailErr: any) {
      console.error('[lateArrival] mail failed:', mailErr);
      await supabase.from('email_logs').insert({
        recipient_email: ctx.cfg.latecomersEmail, subject, status: 'failed', error_message: String(mailErr?.message || mailErr),
        rule_id: null, metadata: { trigger_type: 'late_arrival', user_id: u.id }, created_at: new Date().toISOString(),
      });
      return res.status(502).json({ error: 'The email could not be sent. Please check your connection and try again.' });
    }
    const accepted = Array.isArray(info?.accepted) ? info.accepted.map((a: any) => String(a?.address || a).toLowerCase()) : [];
    if (!info?.messageId || !accepted.includes(ctx.cfg.latecomersEmail.toLowerCase())) {
      return res.status(502).json({ error: 'The mail server did not accept the email. Please try again.' });
    }

    const request = await recordUnlock(supabase, ctx, {
      method: 'email',
      reason,
      email_message_id: info.messageId,
      email_sent_at: new Date().toISOString(),
      email_to: ctx.cfg.latecomersEmail,
      status: 'pending',
    });
    return res.json({ success: true, request });
  } catch (err: any) {
    console.error('[lateArrival] request failed:', err);
    return res.status(500).json({ error: err.message || 'Failed to send the request' });
  }
}

/** Option: use monthly permission hours for cutoff → now. Creates a Permission request for the manager. */
export async function useLateArrivalPermission(req: Request, res: Response) {
  try {
    const supabase = db();
    const userId = await gateUserId(req, supabase);
    if (!userId) return res.status(401).json({ error: 'Not signed in' });
    const { ctx, status, error } = await requireLateGate(supabase, userId);
    if (error) return res.status(409).json({ error, status });
    if (!status.permission?.eligible) return res.status(409).json({ error: status.permission?.reason || 'Permission is not available.' });

    const from = ctx.cfg.cutoffTime;
    const to = minutesToHHmm(ctx.nowMins);
    const locationName = await getOfficeLocationName(supabase, ctx).catch(() => null);
    const { data: leave, error: leaveErr } = await supabase.from('leave_requests').insert({
      user_id: ctx.user.id,
      leave_type: 'Permission',
      start_date: ctx.today,
      end_date: ctx.today,
      day_option: 'full',
      reason: `Late arrival – permission ${from}–${to}`,
      // Auto-approved: the gate only offers this when the person's remaining monthly permission
      // hours cover the late time (status.permission.eligible), the same rule a manager applies.
      status: 'approved',
      current_approver_id: null,
      approval_history: [{
        approver_id: null,
        approver_name: AUTO_APPROVER_NAME,
        status: 'approved',
        timestamp: new Date().toISOString(),
        note: 'Late arrival within the monthly permission hours',
      }],
      // snake_case like every other leave request (client saves via toSnakeCase)
      correction_details: {
        punch_in: from,
        punch_out: to,
        permission_minutes: status.lateMinutes,
        permission_session: 'morning',
        late_arrival: true,
        auto_approved: true,
        ...(locationName ? { location_name: locationName } : {}),
      },
    }).select('id').single();
    if (leaveErr) throw leaveErr;

    // Same effect as a manager approving a Permission (services/api.ts approveLeaveRequest): the
    // permission window becomes a manual punch-in/punch-out pair. The person hasn't punched in yet
    // today (otherwise the gate wouldn't be shown), so nothing overlaps.
    const { error: eventsErr } = await supabase.from('attendance_events').insert(['punch-in', 'punch-out'].map((type) => ({
      user_id: ctx.user.id,
      timestamp: istDateTime(ctx.today, type === 'punch-in' ? from : to).toISOString(),
      type,
      location_name: locationName || 'Office',
      work_type: 'office',
      is_manual: true,
      created_by: null,
      reason: PERMISSION_PUNCH_REASON,
    })));
    if (eventsErr) console.error('[lateArrival] permission punches not added:', eventsErr);

    if (ctx.user.reporting_manager_id) {
      await supabase.from('notifications').insert({
        user_id: ctx.user.reporting_manager_id,
        message: `${ctx.user.name} arrived late today and used ${formatLateDuration(status.lateMinutes)} of permission (${from}–${to}). Auto-approved by ${AUTO_APPROVER_NAME}: within their monthly permission hours.`,
        type: 'info',
        is_read: false,
      });
    }

    const request = await recordUnlock(supabase, ctx, {
      method: 'permission',
      leave_request_id: leave.id,
      status: 'approved',
      reviewed_at: new Date().toISOString(),
      review_note: `Auto-approved by ${AUTO_APPROVER_NAME}: within monthly permission hours`,
    });
    return res.json({ success: true, request });
  } catch (err: any) {
    console.error('[lateArrival] permission failed:', err);
    return res.status(500).json({ error: err.message || 'Failed to use permission' });
  }
}

/** Option (admins only): skip the gate for today. */
export async function skipLateArrival(req: Request, res: Response) {
  try {
    const supabase = db();
    const userId = await gateUserId(req, supabase);
    if (!userId) return res.status(401).json({ error: 'Not signed in' });
    const { ctx, error, status } = await requireLateGate(supabase, userId);
    if (error) return res.status(409).json({ error, status });
    if (ctx.roleClass !== 'admin') return res.status(403).json({ error: 'Only admins can skip.' });
    const request = await recordUnlock(supabase, ctx, { method: 'skip', status: 'approved', reviewed_by: userId, reviewed_at: new Date().toISOString() });
    return res.json({ success: true, request });
  } catch (err: any) {
    console.error('[lateArrival] skip failed:', err);
    return res.status(500).json({ error: err.message || 'Failed to skip' });
  }
}

async function requireReviewer(supabase: SupabaseClient, userId: string) {
  const { data } = await supabase.from('users').select('role_id').eq('id', userId).maybeSingle();
  return isReviewerRole(String((data as any)?.role_id || '').toLowerCase());
}

/** Management list: ?month=YYYY-MM. Rows with employee names plus each person's count for the month. */
export async function listLateArrivals(req: Request, res: Response) {
  try {
    const userId = userIdOf(req);
    if (!userId) return res.status(401).json({ error: 'Not signed in' });
    const supabase = db();
    if (!(await requireReviewer(supabase, userId))) return res.status(403).json({ error: 'Not allowed' });

    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : nowInIST().dateStr.slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const { data: rows, error } = await supabase.from('late_arrival_requests')
      .select('*')
      .gte('request_date', `${month}-01`)
      .lte('request_date', `${month}-${String(lastDay).padStart(2, '0')}`)
      .order('request_date', { ascending: false })
      .order('created_at', { ascending: false });
    if (error) throw error;

    const ids = [...new Set((rows || []).flatMap((r: any) => [r.user_id, r.reviewed_by]).filter(Boolean))];
    const { data: users } = ids.length
      ? await supabase.from('users').select('id, name, email, role_id').in('id', ids)
      : { data: [] as any[] };
    const byId = new Map((users || []).map((u: any) => [u.id, u]));
    const counts: Record<string, number> = {};
    (rows || []).forEach((r: any) => { counts[r.user_id] = (counts[r.user_id] || 0) + 1; });

    return res.json({
      month,
      requests: (rows || []).map((r: any) => ({
        ...r,
        user_name: byId.get(r.user_id)?.name || '',
        user_email: byId.get(r.user_id)?.email || '',
        user_role: byId.get(r.user_id)?.role_id || '',
        reviewer_name: r.reviewed_by ? byId.get(r.reviewed_by)?.name || '' : '',
        month_count: counts[r.user_id] || 0,
      })),
    });
  } catch (err: any) {
    console.error('[lateArrival] list failed:', err);
    return res.status(500).json({ error: err.message || 'Failed to load late arrivals' });
  }
}

/** Management: approve or reject a late request (does not re-block the employee). */
export async function reviewLateArrival(req: Request, res: Response) {
  try {
    const userId = userIdOf(req);
    if (!userId) return res.status(401).json({ error: 'Not signed in' });
    const supabase = db();
    if (!(await requireReviewer(supabase, userId))) return res.status(403).json({ error: 'Not allowed' });
    const status = String(req.body?.status || '');
    if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'status must be approved or rejected' });
    const note = req.body?.note ? String(req.body.note).slice(0, 500) : null;

    const { data, error } = await supabase.from('late_arrival_requests')
      .update({ status, review_note: note, reviewed_by: userId, reviewed_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .select('*')
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Request not found' });

    await supabase.from('notifications').insert({
      user_id: data.user_id,
      message: `Your late arrival request for ${data.request_date} was ${status}${note ? `: ${note}` : '.'}`,
      type: status === 'approved' ? 'info' : 'warning',
      is_read: false,
    });
    return res.json({ success: true, request: data });
  } catch (err: any) {
    console.error('[lateArrival] review failed:', err);
    return res.status(500).json({ error: err.message || 'Failed to update the request' });
  }
}

const LATE_STATUSES = ['pending', 'approved', 'rejected'];

async function loadGateRow(supabase: SupabaseClient, id: string) {
  const { data, error } = await supabase.from('late_arrival_requests').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data as any;
}

/** Management: edit a late-arrival record (status, late minutes, reason, review note). */
export async function editLateArrival(req: Request, res: Response) {
  try {
    const userId = userIdOf(req);
    if (!userId) return res.status(401).json({ error: 'Not signed in' });
    const supabase = db();
    if (!(await requireReviewer(supabase, userId))) return res.status(403).json({ error: 'Not allowed' });
    const body = req.body || {};
    const patch: Record<string, any> = {};
    if (body.status !== undefined) {
      if (!LATE_STATUSES.includes(String(body.status))) return res.status(400).json({ error: 'status must be pending, approved or rejected' });
      patch.status = String(body.status);
      patch.reviewed_by = userId;
      patch.reviewed_at = new Date().toISOString();
    }
    if (body.late_minutes !== undefined) {
      const n = Number(body.late_minutes);
      if (!Number.isFinite(n) || n < 0 || n > 24 * 60) return res.status(400).json({ error: 'late_minutes must be 0–1440' });
      patch.late_minutes = Math.round(n);
    }
    if (body.reason !== undefined) patch.reason = body.reason ? String(body.reason).slice(0, 2000) : null;
    if (body.review_note !== undefined) patch.review_note = body.review_note ? String(body.review_note).slice(0, 500) : null;
    if (!Object.keys(patch).length) return res.status(400).json({ error: 'Nothing to change' });

    const { data, error } = await supabase.from('late_arrival_requests').update(patch).eq('id', req.params.id).select('*').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Record not found' });
    return res.json({ success: true, request: data });
  } catch (err: any) {
    console.error('[lateArrival] edit failed:', err);
    return res.status(500).json({ error: err.message || 'Failed to edit the record' });
  }
}

/**
 * Management: delete a late-arrival record. A permission record also withdraws its Permission
 * request and removes the punches the auto-approval added, so attendance doesn't keep them.
 * If it is today's record and the person hasn't punched in, the gate shows for them again.
 */
export async function deleteLateArrival(req: Request, res: Response) {
  try {
    const userId = userIdOf(req);
    if (!userId) return res.status(401).json({ error: 'Not signed in' });
    const supabase = db();
    if (!(await requireReviewer(supabase, userId))) return res.status(403).json({ error: 'Not allowed' });
    const row = await loadGateRow(supabase, req.params.id);
    if (!row) return res.status(404).json({ error: 'Record not found' });

    let withdrawnLeave = false;
    let removedPunches = 0;
    if (row.method === 'permission' && row.leave_request_id) {
      const { data: leave } = await supabase.from('leave_requests').select('id, status, approval_history').eq('id', row.leave_request_id).maybeSingle();
      if (leave && !DEAD_STATUSES.includes(String((leave as any).status || '').toLowerCase())) {
        const history = Array.isArray((leave as any).approval_history) ? (leave as any).approval_history : [];
        const { error: wErr } = await supabase.from('leave_requests').update({
          status: 'withdrawn',
          current_approver_id: null,
          approval_history: [...history, { approver_id: userId, status: 'withdrawn', timestamp: new Date().toISOString(), note: 'Late-arrival record deleted' }],
        }).eq('id', (leave as any).id);
        if (wErr) throw wErr;
        withdrawnLeave = true;
      }
      const start = istDateTime(row.request_date, '00:00');
      const { data: removed, error: pErr } = await supabase.from('attendance_events').delete()
        .eq('user_id', row.user_id).eq('is_manual', true).eq('reason', PERMISSION_PUNCH_REASON)
        .gte('timestamp', start.toISOString())
        .lt('timestamp', new Date(start.getTime() + 24 * 60 * 60 * 1000).toISOString())
        .select('id');
      if (pErr) throw pErr;
      removedPunches = removed?.length || 0;
    }

    const { error } = await supabase.from('late_arrival_requests').delete().eq('id', row.id);
    if (error) throw error;
    return res.json({ success: true, withdrawnLeave, removedPunches });
  } catch (err: any) {
    console.error('[lateArrival] delete failed:', err);
    return res.status(500).json({ error: err.message || 'Failed to delete the record' });
  }
}

/**
 * Management: re-run the Paradigm AI auto-approval on a permission record (e.g. one created
 * before auto-approval existed). Approves the Permission request, adds the permission punches
 * (unless already there), marks the record approved and notifies the person and their manager.
 * The gate only offered the permission when the monthly hours covered it, so no re-check.
 */
export async function retriggerLateArrival(req: Request, res: Response) {
  try {
    const userId = userIdOf(req);
    if (!userId) return res.status(401).json({ error: 'Not signed in' });
    const supabase = db();
    if (!(await requireReviewer(supabase, userId))) return res.status(403).json({ error: 'Not allowed' });
    const row = await loadGateRow(supabase, req.params.id);
    if (!row) return res.status(404).json({ error: 'Record not found' });
    if (row.method !== 'permission' || !row.leave_request_id) {
      return res.status(409).json({ error: 'Auto-approval only applies to late-arrival permissions.' });
    }

    const { data: leave, error: leaveErr } = await supabase.from('leave_requests')
      .select('id, user_id, status, start_date, approval_history, correction_details')
      .eq('id', row.leave_request_id).maybeSingle();
    if (leaveErr) throw leaveErr;
    if (!leave) return res.status(404).json({ error: 'The linked permission request no longer exists.' });
    const leaveStatus = String((leave as any).status || '').toLowerCase();
    if (DEAD_STATUSES.includes(leaveStatus)) return res.status(409).json({ error: `The permission request was ${leaveStatus}.` });

    const details = (leave as any).correction_details || {};
    const from = String(details.punch_in || '').slice(0, 5);
    const to = String(details.punch_out || '').slice(0, 5);
    const now = new Date().toISOString();
    const note = `Auto-approved by ${AUTO_APPROVER_NAME}: within monthly permission hours`;

    const alreadyApproved = leaveStatus === 'approved';
    if (!alreadyApproved) {
      const history = Array.isArray((leave as any).approval_history) ? (leave as any).approval_history : [];
      const { error: uErr } = await supabase.from('leave_requests').update({
        status: 'approved',
        current_approver_id: null,
        approval_history: [...history, { approver_id: null, approver_name: AUTO_APPROVER_NAME, status: 'approved', timestamp: now, note: 'Late arrival within the monthly permission hours (re-run)' }],
        correction_details: { ...details, auto_approved: true },
      }).eq('id', (leave as any).id);
      if (uErr) throw uErr;
    }

    // Permission punches, once.
    let addedPunches = 0;
    let punchError: string | null = null;
    if (/^\d{2}:\d{2}$/.test(from) && /^\d{2}:\d{2}$/.test(to)) {
      const start = istDateTime(row.request_date, '00:00');
      const { data: existing } = await supabase.from('attendance_events').select('id')
        .eq('user_id', row.user_id).eq('is_manual', true)
        .in('reason', [PERMISSION_PUNCH_REASON, 'Auto-inserted from approved Permission Request'])
        .gte('timestamp', start.toISOString())
        .lt('timestamp', new Date(start.getTime() + 24 * 60 * 60 * 1000).toISOString());
      if (!existing?.length) {
        const { error: eErr } = await supabase.from('attendance_events').insert(['punch-in', 'punch-out'].map((type) => ({
          user_id: row.user_id,
          timestamp: istDateTime(row.request_date, type === 'punch-in' ? from : to).toISOString(),
          type,
          location_name: details.location_name || 'Office',
          work_type: 'office',
          is_manual: true,
          created_by: null,
          reason: PERMISSION_PUNCH_REASON,
        })));
        if (eErr) { console.error('[lateArrival] re-run: permission punches not added:', eErr); punchError = (eErr as any).message || 'unknown error'; }
        else addedPunches = 2;
      }
    }

    const { data: updated, error: gErr } = await supabase.from('late_arrival_requests')
      .update({ status: 'approved', reviewed_by: null, reviewed_at: now, review_note: note })
      .eq('id', row.id).select('*').maybeSingle();
    if (gErr) throw gErr;

    if (!alreadyApproved) {
      const { data: person } = await supabase.from('users').select('name, reporting_manager_id').eq('id', row.user_id).maybeSingle();
      const win = from && to ? ` (${from}–${to})` : '';
      const notes: any[] = [{
        user_id: row.user_id,
        message: `Your late-arrival permission for ${row.request_date}${win} was auto-approved by ${AUTO_APPROVER_NAME}.`,
        type: 'info',
        is_read: false,
      }];
      if ((person as any)?.reporting_manager_id) {
        notes.push({
          user_id: (person as any).reporting_manager_id,
          message: `${(person as any).name}'s late-arrival permission for ${row.request_date}${win} was auto-approved by ${AUTO_APPROVER_NAME}: within their monthly permission hours.`,
          type: 'info',
          is_read: false,
        });
      }
      await supabase.from('notifications').insert(notes);
    }
    return res.json({ success: true, request: updated, alreadyApproved, addedPunches, punchError });
  } catch (err: any) {
    console.error('[lateArrival] re-run failed:', err);
    return res.status(500).json({ error: err.message || 'Failed to re-run auto-approval' });
  }
}

const isDateStr = (v: any) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** The person's first own (non-manual) punch-in of an IST day, as minutes after midnight. */
async function firstRealPunchInMins(supabase: SupabaseClient, userId: string, date: string): Promise<number | null> {
  const start = istDateTime(date, '00:00');
  const { data } = await supabase.from('attendance_events').select('timestamp')
    .eq('user_id', userId).eq('is_manual', false)
    .in('type', ['punch-in', 'punch_in', 'site-in', 'site_in'])
    .gte('timestamp', start.toISOString())
    .lt('timestamp', new Date(start.getTime() + 24 * 60 * 60 * 1000).toISOString())
    .order('timestamp', { ascending: true }).limit(1);
  return data?.[0] ? nowInIST(new Date((data[0] as any).timestamp)).minutes : null;
}

/**
 * Management: add a late-arrival record for a late day the gate never saw (old app, gate not
 * live yet…). Body: user_id, request_date, method (email | leave | skip | offline), status,
 * late_minutes, reason, review_note.
 */
export async function createLateArrival(req: Request, res: Response) {
  try {
    const userId = userIdOf(req);
    if (!userId) return res.status(401).json({ error: 'Not signed in' });
    const supabase = db();
    if (!(await requireReviewer(supabase, userId))) return res.status(403).json({ error: 'Not allowed' });
    const b = req.body || {};
    if (!b.user_id || !isDateStr(b.request_date)) return res.status(400).json({ error: 'user_id and request_date are required' });
    if (!['email', 'leave', 'skip', 'offline'].includes(String(b.method))) return res.status(400).json({ error: 'method must be email, leave, skip or offline' });
    const status = String(b.status || 'approved');
    if (!LATE_STATUSES.includes(status)) return res.status(400).json({ error: 'status must be pending, approved or rejected' });
    const ctx = await loadContext(supabase, String(b.user_id));
    const lateMinutes = Number.isFinite(Number(b.late_minutes)) ? Math.max(0, Math.round(Number(b.late_minutes))) : 0;

    const { data, error } = await supabase.from('late_arrival_requests').insert({
      user_id: b.user_id,
      request_date: b.request_date,
      late_minutes: lateMinutes,
      method: b.method,
      reason: b.reason ? String(b.reason).slice(0, 2000) : null,
      review_note: b.review_note ? String(b.review_note).slice(0, 500) : 'Added by management',
      access_until: istDateTime(b.request_date, ctx.cfg.accessUntilTime).toISOString(),
      status,
      reviewed_by: userId,
      reviewed_at: new Date().toISOString(),
    }).select('*').single();
    if (error) {
      if ((error as any).code === '23505') return res.status(409).json({ error: 'There is already a late-arrival record for that day.' });
      throw error;
    }
    return res.json({ success: true, request: data });
  } catch (err: any) {
    console.error('[lateArrival] create failed:', err);
    return res.status(500).json({ error: err.message || 'Failed to add the record' });
  }
}

/**
 * Management: apply the late-arrival rule after the fact to a late day without a record. If the
 * person's monthly permission hours (that month) cover cutoff → first punch-in, a Permission is
 * created and auto-approved by Paradigm AI, exactly as if they had used it at the gate. Otherwise
 * nothing is changed and the reason is returned. Body: user_id, request_date.
 */
export async function applyLateArrivalRule(req: Request, res: Response) {
  try {
    const userId = userIdOf(req);
    if (!userId) return res.status(401).json({ error: 'Not signed in' });
    const supabase = db();
    if (!(await requireReviewer(supabase, userId))) return res.status(403).json({ error: 'Not allowed' });
    const targetId = String(req.body?.user_id || '');
    const date = req.body?.request_date;
    if (!targetId || !isDateStr(date)) return res.status(400).json({ error: 'user_id and request_date are required' });

    const ctx = await loadContext(supabase, targetId);
    if (!ctx.user) return res.status(404).json({ error: 'User not found' });
    if (ctx.roleClass === 'exempt') return res.status(409).json({ error: 'The late-arrival rule does not apply to this role.' });
    const { data: existing } = await supabase.from('late_arrival_requests').select('id').eq('user_id', targetId).eq('request_date', date).maybeSingle();
    if (existing) return res.status(409).json({ error: 'There is already a late-arrival record for that day: use Re-trigger or Edit on it.' });

    const inMins = await firstRealPunchInMins(supabase, targetId, date);
    if (inMins === null) return res.status(409).json({ error: 'No punch-in that day.' });
    const lateMinutes = inMins - ctx.cutoffMins;
    if (lateMinutes <= 0) return res.status(409).json({ error: 'They were not late that day.' });

    // Judge the permission pool for that day's month.
    const dayCtx: GateContext = { ...ctx, today: date, nowMins: inMins };
    const permission = await getPermissionEligibility(supabase, dayCtx, lateMinutes);
    if (!permission.eligible) {
      return res.status(409).json({ error: `Not auto-approved: ${permission.reason} Use Edit to record it another way.`, permission });
    }

    const from = ctx.cfg.cutoffTime;
    const to = minutesToHHmm(inMins);
    const locationName = await getOfficeLocationName(supabase, ctx).catch(() => null);
    const now = new Date().toISOString();
    const { data: leave, error: leaveErr } = await supabase.from('leave_requests').insert({
      user_id: targetId,
      leave_type: 'Permission',
      start_date: date,
      end_date: date,
      day_option: 'full',
      reason: `Late arrival – permission ${from}–${to}`,
      status: 'approved',
      current_approver_id: null,
      approval_history: [{ approver_id: null, approver_name: AUTO_APPROVER_NAME, status: 'approved', timestamp: now, note: 'Late arrival within the monthly permission hours (rule applied by management)' }],
      correction_details: {
        punch_in: from,
        punch_out: to,
        permission_minutes: lateMinutes,
        permission_session: 'morning',
        late_arrival: true,
        auto_approved: true,
        ...(locationName ? { location_name: locationName } : {}),
      },
    }).select('id').single();
    if (leaveErr) throw leaveErr;

    const { error: eventsErr } = await supabase.from('attendance_events').insert(['punch-in', 'punch-out'].map((type) => ({
      user_id: targetId,
      timestamp: istDateTime(date, type === 'punch-in' ? from : to).toISOString(),
      type,
      location_name: locationName || 'Office',
      work_type: 'office',
      is_manual: true,
      created_by: null,
      reason: PERMISSION_PUNCH_REASON,
    })));
    if (eventsErr) console.error('[lateArrival] apply rule: permission punches not added:', eventsErr);
    const punchError = eventsErr ? (eventsErr as any).message || 'unknown error' : null;

    const { data: request, error: gErr } = await supabase.from('late_arrival_requests').insert({
      user_id: targetId,
      request_date: date,
      late_minutes: lateMinutes,
      method: 'permission',
      leave_request_id: (leave as any).id,
      access_until: istDateTime(date, ctx.cfg.accessUntilTime).toISOString(),
      status: 'approved',
      reviewed_by: userId,
      reviewed_at: now,
      review_note: `Auto-approved by ${AUTO_APPROVER_NAME}: within monthly permission hours (rule applied later)`,
    }).select('*').single();
    if (gErr) throw gErr;

    const notes: any[] = [{
      user_id: targetId,
      message: `You arrived late on ${date}: ${formatLateDuration(lateMinutes)} of permission (${from}–${to}) was used and auto-approved by ${AUTO_APPROVER_NAME}.`,
      type: 'info',
      is_read: false,
    }];
    if (ctx.user.reporting_manager_id) {
      notes.push({
        user_id: ctx.user.reporting_manager_id,
        message: `${ctx.user.name} arrived late on ${date}: ${formatLateDuration(lateMinutes)} of permission (${from}–${to}) auto-approved by ${AUTO_APPROVER_NAME}.`,
        type: 'info',
        is_read: false,
      });
    }
    await supabase.from('notifications').insert(notes);
    return res.json({ success: true, request, lateMinutes, from, to, punchError });
  } catch (err: any) {
    console.error('[lateArrival] apply rule failed:', err);
    return res.status(500).json({ error: err.message || 'Failed to apply the rule' });
  }
}
