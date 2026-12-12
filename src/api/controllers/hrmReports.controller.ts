/**
 * HRM downloadable reports: one dataset endpoint the Reports Dashboard turns into
 * Excel / PDF files (referral bonus payout, referral register, new joiners,
 * recruiter performance, pending follow-ups, rejections), plus marking a
 * referral bonus as paid.
 *
 * Access: HR and admin roles only. Referrer bank / UPI details are returned
 * only to admins, since they are needed solely to pay the bonus.
 */
import { Request, Response } from 'express';
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

const ADMIN_ROLES = ['admin', 'super_admin', 'superadmin'];
const REPORT_ROLES = [
  ...ADMIN_ROLES, 'management', 'hr', 'hr_ops', 'hr_recruitment', 'hr_admin', 'hr_head', 'hr_manager',
];

const PAGE = 1000;

/** Loads every row of a query, a page at a time (PostgREST caps a response at 1000 rows). */
async function loadAll<T>(build: (from: number, to: number) => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...((data || []) as T[]));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

async function actorRole(req: Request): Promise<string> {
  const actorId = (req as any).user?.id;
  if (!actorId) return '';
  const { data } = await supabase.from('users').select('role_id').eq('id', actorId).maybeSingle();
  return String(data?.role_id || '').toLowerCase();
}

const chunk = <T,>(arr: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

// GET /hrm/reports/dataset?from=YYYY-MM-DD&to=YYYY-MM-DD
// Returns every non-test referral (the client filters per report: by created date for
// the register, by joining date for joiners and bonus), with recruiter names, first and
// last call, and the latest stage change (date + reason).
export const getReportDataset = async (req: Request, res: Response) => {
  try {
    const role = await actorRole(req);
    if (!REPORT_ROLES.includes(role)) {
      return res.status(403).json({ error: 'You do not have access to HR reports' });
    }
    const isAdmin = ADMIN_ROLES.includes(role);

    const baseCols = [
      'id', 'created_at', 'referrer_name', 'referrer_mobile', 'referrer_role', 'employee_id',
      'candidate_name', 'candidate_mobile', 'candidate_email', 'candidate_role', 'site_location',
      'current_stage', 'status', 'assigned_hr_id', 'assigned_at', 'joining_date', 'confirmed_joining_date',
      'probation_end_date', 'bonus_eligible', 'bonus_paid_at', 'source_channel', 'application_source',
      'ats_score_pct', 'onboarding_status', 'is_test',
    ];
    const bankCols = ['bank_name', 'account_number', 'ifsc_code', 'upi_id'];
    const cols = (isAdmin ? [...baseCols, ...bankCols] : baseCols).join(', ');

    const referrals = await loadAll<any>((from, to) =>
      supabase.from('candidate_referrals').select(cols)
        .or('is_test.is.null,is_test.eq.false')
        .order('created_at', { ascending: false })
        .range(from, to));

    const ids = referrals.map((r) => r.id);

    // Recruiter names
    const hrIds = Array.from(new Set(referrals.map((r) => r.assigned_hr_id).filter(Boolean)));
    const hrNames: Record<string, string> = {};
    for (const part of chunk(hrIds, 200)) {
      const { data } = await supabase.from('users').select('id, name').in('id', part);
      (data || []).forEach((u: any) => { hrNames[u.id] = u.name; });
    }

    // First / last call and call count per candidate
    const calls: Record<string, { first: string; last: string; count: number }> = {};
    for (const part of chunk(ids, 200)) {
      const rows = await loadAll<any>((from, to) =>
        supabase.from('hrm_call_logs').select('candidate_id, called_at')
          .in('candidate_id', part).order('called_at', { ascending: true }).range(from, to));
      for (const c of rows) {
        const cur = calls[c.candidate_id];
        if (!cur) calls[c.candidate_id] = { first: c.called_at, last: c.called_at, count: 1 };
        else { cur.last = c.called_at; cur.count += 1; }
      }
    }

    // Latest stage change per candidate (for rejected-on date and reason)
    const lastStage: Record<string, { stage: string; changed_at: string; reason: string | null }> = {};
    for (const part of chunk(ids, 200)) {
      const rows = await loadAll<any>((from, to) =>
        supabase.from('hrm_candidate_stages').select('candidate_id, stage, changed_at, reason')
          .in('candidate_id', part).order('changed_at', { ascending: true }).range(from, to));
      for (const s of rows) lastStage[s.candidate_id] = { stage: s.stage, changed_at: s.changed_at, reason: s.reason };
    }

    const rows = referrals.map((r) => ({
      ...r,
      assigned_hr_name: r.assigned_hr_id ? (hrNames[r.assigned_hr_id] || null) : null,
      first_call_at: calls[r.id]?.first || null,
      last_call_at: calls[r.id]?.last || null,
      call_count: calls[r.id]?.count || 0,
      last_stage_at: lastStage[r.id]?.changed_at || null,
      last_stage_reason: lastStage[r.id]?.reason || null,
    }));

    return res.json({ rows, includesBankDetails: isAdmin, generatedAt: new Date().toISOString() });
  } catch (error: any) {
    console.error('Error building HR report dataset:', error);
    return res.status(500).json({ error: error.message || 'Failed to build report data' });
  }
};

// POST /hrm/reports/bonus/mark-paid  { candidateIds: string[], paid: boolean }
// Admin only. Records (or clears) the referral bonus payment date for joined candidates.
export const markBonusPaid = async (req: Request, res: Response) => {
  try {
    const role = await actorRole(req);
    if (!ADMIN_ROLES.includes(role)) {
      return res.status(403).json({ error: 'Only admins can mark referral bonuses as paid' });
    }
    const raw = req.body?.candidateIds;
    const candidateIds: string[] = Array.isArray(raw)
      ? Array.from(new Set(raw.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)))
      : [];
    if (candidateIds.length === 0 || candidateIds.length > 500) {
      return res.status(400).json({ error: 'candidateIds must list 1 to 500 candidates' });
    }
    const paid = req.body?.paid !== false;

    const { data, error } = await supabase
      .from('candidate_referrals')
      .update({ bonus_paid_at: paid ? new Date().toISOString() : null })
      .in('id', candidateIds)
      .eq('current_stage', 'joined')
      .select('id');
    if (error) throw error;

    console.info(`[hrm] ${(req as any).user?.id} marked bonus ${paid ? 'paid' : 'unpaid'} for ${data?.length || 0} candidate(s)`);
    return res.json({ updated: (data || []).map((d: any) => d.id) });
  } catch (error: any) {
    console.error('Error marking referral bonus paid:', error);
    return res.status(500).json({ error: error.message || 'Failed to update bonus status' });
  }
};
