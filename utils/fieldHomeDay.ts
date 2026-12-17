/**
 * Home-to-home field day calculation.
 *
 * A field staffer starts the day at home (punch-in), visits one or more sites
 * (site-in / site-out) and ends the day at home (punch-out).
 *
 *   T1 = home (punch-in)        -> first site-in
 *   T2 = last site-out          -> home (punch-out)
 *   W1 = first site-in          -> last site-out, minus breaks
 *   T  = T1 + T2
 *
 *   X = punch-in -> punch-out;  worked = X - T - breaks + travel credit  (= W1 + credit)
 *   travel credit = T when T <= allowance, otherwise the allowance (default 90 min)
 *
 * Distance is measured home-to-home from GPS route points, split into the
 * three legs. This module is deliberately free of app/store imports so it can
 * be unit-tested and reused on both screens and the persistence path.
 */
import type { AttendanceEvent, RoutePoint } from '../types';

export interface FieldHomeDayRules {
  /** Combined T1 + T2 allowance in minutes (default 90). */
  allowanceMinutes?: number;
  /** % added to straight-line hops that bridge a GPS gap (default 0). */
  distanceBufferPct?: number;
  /** A hop between two GPS fixes longer than this is a "gap" (default 20). */
  gapFillMinutes?: number;
  /** Route points with worse accuracy (m) than this are ignored (default 200). */
  maxPointAccuracyMeters?: number;
}

export type FieldHomeDayFlag =
  | 'no_punch_in'
  | 'day_not_ended'
  | 'no_site_visit'
  | 'day_started_away_from_home'
  | 'day_ended_away_from_home'
  | 'missing_site_out'
  | 'gps_gap_filled';

export interface FieldHomeDayResult {
  homeOutAt: string | null;
  firstSiteIn: string | null;
  lastSiteOut: string | null;
  homeInAt: string | null;
  t1Minutes: number;
  t2Minutes: number;
  travelMinutes: number;
  breakMinutes: number;
  w1Minutes: number;
  allowanceMinutes: number;
  /** Travel minutes credited to worked hours: T, capped at the allowance (default 90). */
  adjustmentMinutes: number;
  finalWorkedMinutes: number;
  /** Time inside sites: every site-in -> site-out added up (travel between sites excluded). */
  onSiteMinutes: number;
  siteVisits: number;
  kmHomeToSite: number;
  kmSiteToSite: number;
  kmSiteToHome: number;
  totalKm: number;
  flags: FieldHomeDayFlag[];
}

/** Local calendar day as yyyy-MM-dd. */
export function localDayKey(d: Date | string): string {
  const x = typeof d === 'string' ? new Date(d) : d;
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

/**
 * Whether the home-to-home rules apply to a given day. Lets admins switch the mode on today
 * with a start date of tomorrow, so sessions already open today keep the old rules.
 */
export function isHomeDayActive(
  rules: { enableHomeToHomeDay?: boolean; homeToHomeStartDate?: string | null } | null | undefined,
  day: Date | string
): boolean {
  if (!rules?.enableHomeToHomeDay) return false;
  const start = rules.homeToHomeStartDate;
  return !start || localDayKey(day) >= start;
}

const EARTH_RADIUS_M = 6371000;

function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

const ms = (iso: string) => new Date(iso).getTime();
const minutesBetween = (from: number, to: number) => Math.max(0, Math.round((to - from) / 60000));
const round2 = (n: number) => Math.round(n * 100) / 100;

function hasCoords(lat?: number | null, lng?: number | null): boolean {
  if (lat == null || lng == null) return false;
  const la = Number(lat);
  const lo = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return false;
  if (la === 0 && lo === 0) return false;
  return Math.abs(la) <= 90 && Math.abs(lo) <= 180;
}

interface Fix {
  t: number;
  lat: number;
  lng: number;
}

/**
 * GPS path length (km) for fixes inside [from, to]. Hops faster than 150 km/h
 * over more than 200 m are treated as GPS jumps and skipped. Hops spanning a
 * gap longer than gapFillMinutes are counted straight-line, plus the buffer.
 */
function legKm(
  fixes: Fix[],
  from: number,
  to: number,
  rules: Required<FieldHomeDayRules>
): { km: number; gapFilled: boolean } {
  if (to <= from) return { km: 0, gapFilled: false };
  const pts = fixes.filter(f => f.t >= from && f.t <= to);
  if (pts.length < 2) return { km: 0, gapFilled: false };

  let meters = 0;
  let gapFilled = false;
  let prev = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const cur = pts[i];
    const d = distanceMeters(prev.lat, prev.lng, cur.lat, cur.lng);
    const dtSec = (cur.t - prev.t) / 1000;
    if (dtSec > 0 && d > 200 && (d / dtSec) * 3.6 > 150) continue; // GPS jump
    if (dtSec > rules.gapFillMinutes * 60 && d > 50) {
      meters += d * (1 + rules.distanceBufferPct / 100);
      gapFilled = true;
    } else {
      meters += d;
    }
    prev = cur;
  }
  return { km: round2(meters / 1000), gapFilled };
}

export function calculateFieldHomeDay(
  events: AttendanceEvent[],
  routePoints: RoutePoint[] = [],
  rulesIn: FieldHomeDayRules = {}
): FieldHomeDayResult {
  const rules: Required<FieldHomeDayRules> = {
    allowanceMinutes: rulesIn.allowanceMinutes ?? 90,
    distanceBufferPct: rulesIn.distanceBufferPct ?? 0,
    gapFillMinutes: rulesIn.gapFillMinutes ?? 20,
    maxPointAccuracyMeters: rulesIn.maxPointAccuracyMeters ?? 200,
  };

  const sorted = events
    .filter(e => e.type !== 'live-location')
    .sort((a, b) => ms(a.timestamp) - ms(b.timestamp));

  const flags: FieldHomeDayFlag[] = [];
  const empty: FieldHomeDayResult = {
    homeOutAt: null,
    firstSiteIn: null,
    lastSiteOut: null,
    homeInAt: null,
    t1Minutes: 0,
    t2Minutes: 0,
    travelMinutes: 0,
    breakMinutes: 0,
    w1Minutes: 0,
    allowanceMinutes: rules.allowanceMinutes,
    adjustmentMinutes: 0,
    finalWorkedMinutes: 0,
    onSiteMinutes: 0,
    siteVisits: 0,
    kmHomeToSite: 0,
    kmSiteToSite: 0,
    kmSiteToHome: 0,
    totalKm: 0,
    flags,
  };

  const punchIn = sorted.find(e => e.type === 'punch-in');
  if (!punchIn) {
    flags.push('no_punch_in');
    return empty;
  }
  const punchInT = ms(punchIn.timestamp);
  const punchOut = [...sorted].reverse().find(e => e.type === 'punch-out' && ms(e.timestamp) >= punchInT);
  const punchOutT = punchOut ? ms(punchOut.timestamp) : null;
  if (!punchOut) flags.push('day_not_ended');

  const inDay = (e: AttendanceEvent) =>
    ms(e.timestamp) >= punchInT && (punchOutT === null || ms(e.timestamp) <= punchOutT);
  const siteIns = sorted.filter(e => e.type === 'site-in' && inDay(e));
  const siteOuts = sorted.filter(e => e.type === 'site-out' && inDay(e));

  const startedAtHome = punchIn.locationKind !== 'site' && punchIn.locationKind !== 'other';
  const endedAtHome = !punchOut || (punchOut.locationKind !== 'site' && punchOut.locationKind !== 'other');
  if (!startedAtHome) flags.push('day_started_away_from_home');
  if (punchOut && !endedAtHome) flags.push('day_ended_away_from_home');

  // W1 start: first site-in, or the punch-in itself when the day started at a site.
  let w1Start: number | null = siteIns.length ? ms(siteIns[0].timestamp) : null;
  if (!startedAtHome) w1Start = punchInT;

  // W1 end: last site-out, or the punch-out when the day ended at a site.
  let w1End: number | null = siteOuts.length ? ms(siteOuts[siteOuts.length - 1].timestamp) : null;
  if (punchOut && !endedAtHome) w1End = punchOutT;

  // A site-in after the last site-out means the staffer forgot to check out of that site.
  const lastSiteIn = siteIns.length ? ms(siteIns[siteIns.length - 1].timestamp) : null;
  if (lastSiteIn !== null && (w1End === null || lastSiteIn > w1End)) {
    flags.push('missing_site_out');
    w1End = punchOutT ?? null;
  }

  if (w1Start === null || w1End === null || w1End <= w1Start) {
    if (w1Start === null) flags.push('no_site_visit');
    return {
      ...empty,
      homeOutAt: punchIn.timestamp,
      homeInAt: punchOut?.timestamp ?? null,
      firstSiteIn: w1Start !== null ? new Date(w1Start).toISOString() : null,
      siteVisits: siteIns.length,
    };
  }

  // Breaks that fall inside W1.
  let breakMinutes = 0;
  let breakStart: number | null = null;
  for (const e of sorted) {
    const t = ms(e.timestamp);
    if (e.type === 'break-in') breakStart = t;
    else if (e.type === 'break-out' && breakStart !== null) {
      const s = Math.max(breakStart, w1Start);
      const en = Math.min(t, w1End);
      if (en > s) breakMinutes += minutesBetween(s, en);
      breakStart = null;
    }
  }

  const t1Minutes = startedAtHome ? minutesBetween(punchInT, w1Start) : 0;
  const t2Minutes = punchOutT !== null && endedAtHome ? minutesBetween(w1End, punchOutT) : 0;
  const travelMinutes = t1Minutes + t2Minutes;
  const w1Minutes = Math.max(0, minutesBetween(w1Start, w1End) - breakMinutes);
  const adjustmentMinutes =
    Math.min(travelMinutes, rules.allowanceMinutes);
  const finalWorkedMinutes = Math.max(0, w1Minutes + adjustmentMinutes);

  // Time inside sites: each site-in to its site-out. A day that started at a site opens at the punch-in;
  // a visit left open (no site-out, or the day ended at the site) closes at W1 end.
  let onSiteMinutes = 0;
  let openAt: number | null = startedAtHome ? null : punchInT;
  for (const e of sorted) {
    if (!inDay(e)) continue;
    const t = ms(e.timestamp);
    if (e.type === 'site-in') {
      if (openAt === null) openAt = t;
    } else if (e.type === 'site-out' && openAt !== null) {
      onSiteMinutes += minutesBetween(openAt, Math.min(t, w1End));
      openAt = null;
    }
  }
  if (openAt !== null && w1End > openAt) onSiteMinutes += minutesBetween(openAt, w1End);

  // Distance: punch coordinates anchor each leg; route points fill in the path.
  const fixes: Fix[] = [
    ...sorted
      .filter(e => hasCoords(e.latitude, e.longitude))
      .map(e => ({ t: ms(e.timestamp), lat: Number(e.latitude), lng: Number(e.longitude) })),
    ...routePoints
      .filter(p => hasCoords(p.latitude, p.longitude))
      .filter(p => p.accuracy == null || p.accuracy <= rules.maxPointAccuracyMeters)
      .map(p => ({ t: ms(p.timestamp), lat: Number(p.latitude), lng: Number(p.longitude) })),
  ].sort((a, b) => a.t - b.t);

  const leg1 = startedAtHome ? legKm(fixes, punchInT, w1Start, rules) : { km: 0, gapFilled: false };
  const leg2 = legKm(fixes, w1Start, w1End, rules);
  const leg3 =
    punchOutT !== null && endedAtHome ? legKm(fixes, w1End, punchOutT, rules) : { km: 0, gapFilled: false };
  if (leg1.gapFilled || leg2.gapFilled || leg3.gapFilled) flags.push('gps_gap_filled');

  return {
    homeOutAt: punchIn.timestamp,
    firstSiteIn: new Date(w1Start).toISOString(),
    lastSiteOut: new Date(w1End).toISOString(),
    homeInAt: punchOut?.timestamp ?? null,
    t1Minutes,
    t2Minutes,
    travelMinutes,
    breakMinutes,
    w1Minutes,
    allowanceMinutes: rules.allowanceMinutes,
    adjustmentMinutes,
    finalWorkedMinutes,
    onSiteMinutes,
    siteVisits: siteIns.length || (startedAtHome ? 0 : 1),
    kmHomeToSite: leg1.km,
    kmSiteToSite: leg2.km,
    kmSiteToHome: leg3.km,
    totalKm: round2(leg1.km + leg2.km + leg3.km),
    flags,
  };
}

export interface HomeDayGradeRules {
  /** Worked hours for a full day (default 8). */
  homeDayFullDayHours?: number;
  /** Time inside sites as a % of X - T - breaks (default 70). */
  homeDayMinSitePercent?: number;
  /** ...or at least this many hours inside sites (default 6). */
  homeDayMinSiteHours?: number;
}

export interface HomeDayGrade {
  fullDayMinutes: number;
  /** Site time needed: the lower of 70% of X - T - breaks and 6 h. */
  requiredSiteMinutes: number;
  hoursShortfallMinutes: number;
  siteShortfallMinutes: number;
  /** Minutes of permission needed to make the day full: the larger of the two shortfalls. */
  shortfallMinutes: number;
  /** Share of a full day achieved, 0..1: the lower of worked / full day and site time / site time needed. */
  fraction: number;
  meetsFullDay: boolean;
}

/**
 * Full day (P) needs both:
 *   worked (X - T - breaks + travel credit) >= 8 h, and
 *   time inside sites >= 70% of X - T - breaks, or >= 6 h.
 */
export function gradeHomeDay(day: FieldHomeDayResult, rules: HomeDayGradeRules = {}): HomeDayGrade {
  const fullDayMinutes = (rules.homeDayFullDayHours ?? 8) * 60;
  const pct = rules.homeDayMinSitePercent ?? 70;
  const siteHours = rules.homeDayMinSiteHours ?? 6;
  const requiredSiteMinutes = Math.min((pct / 100) * day.w1Minutes, siteHours * 60);
  const hoursShortfallMinutes = Math.max(0, Math.ceil(fullDayMinutes - day.finalWorkedMinutes));
  const siteShortfallMinutes = Math.max(0, Math.ceil(requiredSiteMinutes - day.onSiteMinutes));
  const hoursShare = fullDayMinutes > 0 ? day.finalWorkedMinutes / fullDayMinutes : 1;
  const siteShare = requiredSiteMinutes > 0 ? day.onSiteMinutes / requiredSiteMinutes : (day.w1Minutes > 0 ? 1 : 0);
  return {
    fullDayMinutes,
    requiredSiteMinutes,
    hoursShortfallMinutes,
    siteShortfallMinutes,
    shortfallMinutes: Math.max(hoursShortfallMinutes, siteShortfallMinutes),
    fraction: Math.max(0, Math.min(1, hoursShare, siteShare)),
    meetsFullDay: hoursShortfallMinutes === 0 && siteShortfallMinutes === 0,
  };
}
