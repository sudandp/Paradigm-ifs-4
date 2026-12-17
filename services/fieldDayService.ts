/**
 * Home-to-home field day: compute, save, review and roll up.
 *
 *   End Day (punch-out)  -> computeAndSaveFieldDay()  -> field_day_summary (status 'draft')
 *   Travel Approvals     -> reviewFieldDays()         -> 'approved' / 'rejected'
 *                        -> rollupApprovedMonth()      -> reimbursement_claims (read by payroll)
 *
 * The calculation itself is utils/fieldHomeDay.ts.
 */
import { format } from 'date-fns';
import { supabase } from './supabase';
import { api } from './api';
import { calculateFieldHomeDay, type FieldHomeDayResult } from '../utils/fieldHomeDay';
import { resolveRatePaise, type VehicleType } from './travelEngine';
import type { TravelRulesConfig } from './ruleEngine';

export type FieldDayStatus = 'draft' | 'approved' | 'rejected' | 'paid';

// onSiteMinutes is used for grading only and isn't stored in field_day_summary.
export interface FieldDaySummary extends Omit<FieldHomeDayResult, 'onSiteMinutes'> {
  id: string;
  userId: string;
  userName?: string;
  workDate: string; // yyyy-MM-dd
  approvedKm: number | null;
  kmOverrideReason: string | null;
  vehicleType: string | null;
  ratePerKm: number | null;
  amount: number;
  status: FieldDayStatus;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  computedAt: string;
}

/** Local-day bounds for yyyy-MM-dd (the app runs in IST). */
function dayBounds(workDate: string): { start: string; end: string } {
  const [y, m, d] = workDate.split('-').map(Number);
  return {
    start: new Date(y, m - 1, d, 0, 0, 0, 0).toISOString(),
    end: new Date(y, m - 1, d, 23, 59, 59, 999).toISOString(),
  };
}

const num = (v: unknown): number => (v == null ? 0 : Number(v));

function fromRow(r: any): FieldDaySummary {
  return {
    id: r.id,
    userId: r.user_id,
    userName: r.users?.name ?? undefined,
    workDate: r.work_date,
    homeOutAt: r.home_out_at,
    firstSiteIn: r.first_site_in,
    lastSiteOut: r.last_site_out,
    homeInAt: r.home_in_at,
    t1Minutes: r.t1_minutes,
    t2Minutes: r.t2_minutes,
    travelMinutes: r.travel_minutes,
    breakMinutes: r.break_minutes,
    w1Minutes: r.w1_minutes,
    allowanceMinutes: r.allowance_minutes,
    adjustmentMinutes: r.adjustment_minutes,
    finalWorkedMinutes: r.final_worked_minutes,
    siteVisits: r.site_visits,
    kmHomeToSite: num(r.km_home_to_site),
    kmSiteToSite: num(r.km_site_to_site),
    kmSiteToHome: num(r.km_site_to_home),
    totalKm: num(r.total_km),
    flags: r.flags ?? [],
    approvedKm: r.approved_km == null ? null : Number(r.approved_km),
    kmOverrideReason: r.km_override_reason,
    vehicleType: r.vehicle_type,
    ratePerKm: r.rate_per_km == null ? null : Number(r.rate_per_km),
    amount: num(r.amount),
    status: r.status,
    reviewedBy: r.reviewed_by,
    reviewedAt: r.reviewed_at,
    reviewNote: r.review_note,
    computedAt: r.computed_at,
  };
}

/** ₹/km for a vehicle type from the resolved travel rules; null when the user has no vehicle set. */
export function ratePerKmFor(vehicleType: string | null | undefined, travelRules: TravelRulesConfig): number | null {
  if (!vehicleType) return null;
  return resolveRatePaise(vehicleType as VehicleType, travelRules) / 100;
}

/**
 * Recompute one day for one user from attendance events + GPS route and save it as a draft.
 * Called from the staffer's phone on End Day, and by reviewers via "Recompute".
 */
export async function computeAndSaveFieldDay(opts: {
  userId: string;
  workDate?: string; // default today
  allowanceMinutes: number;
  travelRules: TravelRulesConfig;
}): Promise<FieldDaySummary | null> {
  const workDate = opts.workDate ?? format(new Date(), 'yyyy-MM-dd');
  const { start, end } = dayBounds(workDate);

  const [events, routePoints, userRow] = await Promise.all([
    api.getAttendanceEvents(opts.userId, start, end),
    api.getRoutePoints(opts.userId, start, end).catch(() => []),
    supabase.from('users').select('vehicle_type').eq('id', opts.userId).maybeSingle(),
  ]);
  if (!events?.length) return null;

  const day = calculateFieldHomeDay(events, routePoints, {
    allowanceMinutes: opts.allowanceMinutes,
    distanceBufferPct: opts.travelRules.distanceBufferPct ?? 0,
  });
  if (day.flags.includes('no_punch_in')) return null;

  const vehicleType: string | null = (userRow.data as any)?.vehicle_type ?? null;
  const reimbursementOn = opts.travelRules.enableTravelReimbursement !== false;
  const rate = reimbursementOn ? ratePerKmFor(vehicleType, opts.travelRules) : null;
  const flags = [...day.flags] as string[];
  if (reimbursementOn && rate == null) flags.push('no_vehicle_type');

  const row = {
    user_id: opts.userId,
    work_date: workDate,
    home_out_at: day.homeOutAt,
    first_site_in: day.firstSiteIn,
    last_site_out: day.lastSiteOut,
    home_in_at: day.homeInAt,
    t1_minutes: day.t1Minutes,
    t2_minutes: day.t2Minutes,
    travel_minutes: day.travelMinutes,
    break_minutes: day.breakMinutes,
    w1_minutes: day.w1Minutes,
    allowance_minutes: day.allowanceMinutes,
    adjustment_minutes: day.adjustmentMinutes,
    final_worked_minutes: day.finalWorkedMinutes,
    site_visits: day.siteVisits,
    km_home_to_site: day.kmHomeToSite,
    km_site_to_site: day.kmSiteToSite,
    km_site_to_home: day.kmSiteToHome,
    total_km: day.totalKm,
    vehicle_type: vehicleType,
    rate_per_km: rate,
    amount: rate == null ? 0 : Math.round(day.totalKm * rate * 100) / 100,
    flags,
    computed_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('field_day_summary')
    .upsert(row, { onConflict: 'user_id,work_date' })
    .select('*')
    .single();
  if (error) throw new Error(`field_day_summary upsert: ${error.message}`);
  return fromRow(data);
}

export async function getFieldDays(filter: {
  userId?: string;
  from: string; // yyyy-MM-dd
  to: string;
  status?: FieldDayStatus;
}): Promise<FieldDaySummary[]> {
  let q = supabase
    .from('field_day_summary')
    .select('*, users:user_id(name)')
    .gte('work_date', filter.from)
    .lte('work_date', filter.to)
    .order('work_date', { ascending: false });
  if (filter.userId) q = q.eq('user_id', filter.userId);
  if (filter.status) q = q.eq('status', filter.status);
  const { data, error } = await q;
  if (error) throw new Error(`field_day_summary fetch: ${error.message}`);
  return (data ?? []).map(fromRow);
}

/**
 * Approve or reject days. An approved km override recomputes the amount at the saved rate.
 */
export async function reviewFieldDays(
  days: Pick<FieldDaySummary, 'id' | 'totalKm' | 'ratePerKm'>[],
  decision: 'approved' | 'rejected',
  opts: { note?: string; approvedKm?: number | null; overrideReason?: string } = {}
): Promise<void> {
  for (const d of days) {
    const km = opts.approvedKm ?? d.totalKm;
    const patch: Record<string, unknown> = {
      status: decision,
      review_note: opts.note ?? null,
    };
    if (opts.approvedKm != null) {
      patch.approved_km = opts.approvedKm;
      patch.km_override_reason = opts.overrideReason ?? null;
    }
    if (d.ratePerKm != null) patch.amount = Math.round(km * d.ratePerKm * 100) / 100;
    const { error } = await supabase.from('field_day_summary').update(patch).eq('id', d.id);
    if (error) throw new Error(`field_day_summary review: ${error.message}`);
  }
}

/**
 * Sum a user's approved days for a month into reimbursement_claims (claim_month = yyyy-MM-01).
 * Payroll reads net_amount from approved / paid claims.
 */
export async function rollupApprovedMonth(userId: string, month: string /* yyyy-MM */): Promise<number> {
  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  const days = await getFieldDays({
    userId,
    from: `${month}-01`,
    to: `${month}-${String(lastDay).padStart(2, '0')}`,
    status: 'approved',
  });

  let totalKm = 0;
  let amountPaise = 0;
  const byVehicle: Record<string, { days: number; km: number; amountInr: string }> = {};
  const paise: Record<string, number> = {};
  for (const d of days) {
    const km = d.approvedKm ?? d.totalKm;
    const vt = d.vehicleType ?? 'unknown';
    totalKm += km;
    amountPaise += Math.round(d.amount * 100);
    byVehicle[vt] = byVehicle[vt] ?? { days: 0, km: 0, amountInr: '0.00' };
    byVehicle[vt].days++;
    byVehicle[vt].km = Math.round((byVehicle[vt].km + km) * 1000) / 1000;
    paise[vt] = (paise[vt] ?? 0) + Math.round(d.amount * 100);
    byVehicle[vt].amountInr = (paise[vt] / 100).toFixed(2);
  }

  const amountInr = amountPaise / 100;
  const { error } = await supabase.from('reimbursement_claims').upsert(
    {
      user_id: userId,
      year: y,
      month: m,
      claim_month: `${month}-01`,
      total_days_tracked: days.length,
      total_trips: days.length,
      total_km: totalKm,
      total_distance_km: totalKm,
      reimbursable_km: totalKm,
      total_reimbursable_km: totalKm,
      gross_amount: amountInr,
      net_amount: amountInr,
      total_amount: amountInr,
      vehicle_breakdown: byVehicle,
      computation_log: days.map(d => `${d.workDate}: ${d.approvedKm ?? d.totalKm} km x ${d.ratePerKm ?? 0} = ${d.amount}`),
      status: 'approved',
      approved_at: new Date().toISOString(),
      computed_at: new Date().toISOString(),
    },
    { onConflict: 'user_id,year,month' }
  );
  if (error) throw new Error(`reimbursement_claims upsert: ${error.message}`);
  return amountInr;
}
