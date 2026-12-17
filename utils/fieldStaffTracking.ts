import { differenceInMinutes, parseISO } from 'date-fns';
import type { AttendanceEvent, StaffAttendanceRules, FieldAttendanceViolation } from '../types';
import { calculateFieldHomeDay, gradeHomeDay, isHomeDayActive, localDayKey, type FieldHomeDayResult } from './fieldHomeDay';

export interface SiteTravelBreakdown {
  totalHours: number;
  siteHours: number;
  travelHours: number;
  sitePercentage: number;
  travelPercentage: number;
  siteVisits: number;
  siteMinutes: number;
  travelMinutes: number;
  totalActiveMinutes: number;
}

export function calculateSiteTravelTime(
  events: AttendanceEvent[], 
  graceMinutes: number = 0, 
  userRole?: string,
  processingDate?: Date
): SiteTravelBreakdown {
  const sortedEvents = [...events].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  let totalSiteMinutes = 0;
  let totalTravelMinutes = 0;
  let totalBreakMinutes = 0;
  let siteVisits = 0;

  // Track intervals for grace period logic
  const intervals: { duration: number; type: 'site' | 'travel' | 'break' }[] = [];

  // State Trackers
  let isDayActive = false;
  let isAtSite = false;
  let isOnBreak = false;
  let lastEventTime: Date | null = null;

  sortedEvents.forEach(event => {
    const eventTime = new Date(event.timestamp);

    if (lastEventTime) {
      const elapsed = differenceInMinutes(eventTime, lastEventTime);
      
      let type: 'site' | 'travel' | 'break' = 'travel';
      if (isOnBreak) {
        totalBreakMinutes += elapsed;
        type = 'break';
      } else if (isAtSite) {
        totalSiteMinutes += elapsed;
        type = 'site';
      } else if (isDayActive) {
        totalTravelMinutes += elapsed;
        type = 'travel';
      }

      if (elapsed > 0) {
        intervals.push({ duration: elapsed, type });
      }
    }

    // Update state for next interval
    switch (event.type) {
      case 'punch-in':
      case 'site-in':
        if (event.workType === 'field' || event.type === 'site-in') {
          isAtSite = true;
          siteVisits++;
        } else {
          isDayActive = true;
        }
        break;
      case 'punch-out':
      case 'site-out':
        if (event.workType === 'field' || event.type === 'site-out') {
          isAtSite = false;
        } else {
          isDayActive = false;
          isAtSite = false;
        }
        break;
      case 'site-ot-in':
        isAtSite = true;
        siteVisits++;
        break;
      case 'site-ot-out':
        isAtSite = false;
        break;
      case 'break-in':
        isOnBreak = true;
        break;
      case 'break-out':
        isOnBreak = false;
        break;
    }

    lastEventTime = eventTime;
  });

  // Handle ongoing session if it's the current day
  const now = new Date();
  const isToday = !processingDate || (
    now.getFullYear() === processingDate.getFullYear() &&
    now.getMonth() === processingDate.getMonth() &&
    now.getDate() === processingDate.getDate()
  );

  if (lastEventTime && isToday) {
    const elapsed = differenceInMinutes(now, lastEventTime);
    if (elapsed > 0) {
      if (isOnBreak) totalBreakMinutes += elapsed;
      else if (isAtSite) totalSiteMinutes += elapsed;
      else if (isDayActive) totalTravelMinutes += elapsed;
    }
  }

  // --- APPLY GRACE PERIOD FOR ALL TRACKED STAFF ---
  // Logic: First interval after login and last interval before logout count as site time if <= graceMinutes.
  if (graceMinutes > 0 && intervals.length > 0) {
    // 1. First interval (Login to 1st Site In)
    const firstTravel = intervals.find(i => i.type === 'travel');
    if (firstTravel && firstTravel.duration <= graceMinutes) {
      totalTravelMinutes -= firstTravel.duration;
      totalSiteMinutes += firstTravel.duration;
      firstTravel.type = 'site'; // Mark as site for consistency if we ever check intervals again
    }

    // 2. Last interval (Last Site Out to Logout)
    const lastTravel = [...intervals].reverse().find(i => i.type === 'travel');
    if (lastTravel && lastTravel.duration <= graceMinutes && lastTravel !== firstTravel) {
      totalTravelMinutes -= lastTravel.duration;
      totalSiteMinutes += lastTravel.duration;
      lastTravel.type = 'site';
    }
  }

  const siteHours = totalSiteMinutes / 60;
  const travelHours = totalTravelMinutes / 60;
  const totalActiveMinutes = totalSiteMinutes + totalTravelMinutes;

  return {
    totalHours: (totalSiteMinutes + totalTravelMinutes + totalBreakMinutes) / 60,
    siteHours,
    travelHours,
    siteMinutes: totalSiteMinutes,
    travelMinutes: totalTravelMinutes,
    totalActiveMinutes,
    sitePercentage: totalActiveMinutes > 0 ? (totalSiteMinutes / totalActiveMinutes) * 100 : 0,
    travelPercentage: totalActiveMinutes > 0 ? (totalTravelMinutes / totalActiveMinutes) * 100 : 0,
    siteVisits,
  };
}

function isSameDay(date1: Date, date2: Date): boolean {
  return (
    date1.getFullYear() === date2.getFullYear() &&
    date1.getMonth() === date2.getMonth() &&
    date1.getDate() === date2.getDate()
  );
}

/**
 * Validate field staff attendance against site percentage rules
 */
/** Minimum on-site hours (old rule) / worked hours (home-to-home) for a full day. */
export const DEFAULT_MIN_SITE_HOURS = 6;
/** Worked hours needed for a full day in the home-to-home model. */
export const DEFAULT_HOME_DAY_FULL_HOURS = 8;

export interface FieldStatusFinal {
  workedHours: number;
  fullDayHours: number;
  fractional: boolean;
  /** Share of a full day achieved (home-to-home: lower of hours share and on-site share). */
  fraction?: number;
}
/** First day the 6-hour rule applies when settings don't name one. Earlier days keep the old rule. */
export const DEFAULT_SITE_HOURS_RULE_START = '2026-12-18';

/** Whether the on-site-hours minimum applies to this day (else the legacy site-% rule). */
export function isSiteHoursRuleActive(rules: { siteHoursRuleStartDate?: string | null } | null | undefined, day: Date | string): boolean {
  return localDayKey(day) >= (rules?.siteHoursRuleStartDate || DEFAULT_SITE_HOURS_RULE_START);
}

export function validateFieldStaffAttendance(
  breakdown: SiteTravelBreakdown,
  rules: {
    minimumSitePercentage: number;
    minimumSiteHours?: number;
    minimumHoursFullDay: number;
    minimumHoursHalfDay: number;
    siteHoursRuleStartDate?: string | null;
  },
  day: Date | string = new Date()
): {
  isValid: boolean;
  violations: string[];
  status: 'P' | '0.75P' | '0.5P' | '0.25P' | 'A';
} {
  if (!isSiteHoursRuleActive(rules, day)) return validateLegacySitePercentage(breakdown, rules);

  // Full day needs a minimum number of hours ON SITE (default 6 h). The site percentage is
  // shown in reports but no longer decides the status.
  const violations: string[] = [];
  const minSiteMinutes = (rules.minimumSiteHours ?? DEFAULT_MIN_SITE_HOURS) * 60;
  // Small buffer so 5h 53m+ counts as 6h.
  const meetsSiteMinimum = breakdown.siteMinutes >= minSiteMinutes * 0.98;
  if (!meetsSiteMinimum) violations.push('site_time_low');

  const minHalfDay = (rules.minimumHoursHalfDay && rules.minimumHoursHalfDay <= 3) ? rules.minimumHoursHalfDay : 3;
  let status: 'P' | '0.75P' | '0.5P' | '0.25P' | 'A';
  if (meetsSiteMinimum) status = 'P';
  else if (breakdown.totalHours >= minHalfDay) status = '0.5P';
  else status = 'A';

  return {
    isValid: violations.length === 0,
    violations,
    status
  };
}

/** Rule in force before the 6-hour minimum (kept unchanged for earlier days). */
function validateLegacySitePercentage(
  breakdown: SiteTravelBreakdown,
  rules: { minimumSitePercentage: number; minimumSiteHours?: number; minimumHoursFullDay: number; minimumHoursHalfDay: number }
): { isValid: boolean; violations: string[]; status: 'P' | '0.75P' | '0.5P' | '0.25P' | 'A' } {
  const violations: string[] = [];
  const target = rules.minimumSitePercentage;
  if (breakdown.sitePercentage < target) violations.push('site_time_low');
  if (rules.minimumSiteHours && breakdown.siteHours < rules.minimumSiteHours && !violations.includes('site_time_low')) {
    violations.push('site_time_low');
  }

  const minHalfDay = (rules.minimumHoursHalfDay && rules.minimumHoursHalfDay <= 3) ? rules.minimumHoursHalfDay : 3;
  if (breakdown.totalHours < minHalfDay) return { isValid: false, violations, status: 'A' };

  const fullDayTargetHours = (rules.minimumHoursFullDay && rules.minimumHoursFullDay <= 6) ? rules.minimumHoursFullDay : 6;
  const targetSiteMinutes = fullDayTargetHours * 60 * (target / 100);
  let status: 'P' | '0.75P' | '0.5P' | '0.25P' | 'A' = 'A';
  if (targetSiteMinutes > 0) {
    status = breakdown.siteMinutes / targetSiteMinutes >= 0.98 ? 'P' : '0.5P';
    if (status === 'P' && breakdown.totalHours < fullDayTargetHours - 0.25) {
      status = breakdown.totalHours >= minHalfDay ? '0.5P' : 'A';
    }
  } else {
    if (breakdown.totalHours >= fullDayTargetHours - 0.25) status = 'P';
    else if (breakdown.totalHours >= minHalfDay) status = '0.5P';
    else status = 'A';
  }
  return { isValid: violations.length === 0, violations, status };
}

/**
 * Consolidated field staff attendance status determination.
 *
 * Uses site-time-percentage logic:
 *  - P  → site % >= minimumSitePercentage (default 75%)
 *  - P  → violation exists but manager acknowledged it (attendanceGranted = true)
 *  - 0.5P → worked but site % below threshold and no acknowledgment
 *  - A  → no activity
 *
 * @param events All attendance events for the day
 * @param rules  Field staff attendance rules from settings
 * @param violation Optional existing field violation record for the day
 */
export function getFieldStaffStatus(
  events: AttendanceEvent[],
  rules: StaffAttendanceRules,
  violation?: FieldAttendanceViolation,
  userRole?: string,
  processingDate?: Date
): {
  status: 'P' | '0.75P' | '0.5P' | '0.25P' | 'A';
  breakdown: SiteTravelBreakdown;
  hasViolation: boolean;
  grantedByManager: boolean;
  homeDay?: FieldHomeDayResult;
  /**
   * Set when this status must not be re-graded on raw punch hours (home-to-home day, 6-hour on-site rule).
   * workedHours / fullDayHours feed the P+RP permission split; fractional = show e.g. 0.98P instead of 0.5P.
   */
  final?: FieldStatusFinal;
} {
  const day = processingDate ?? (events[0]?.timestamp ? new Date(events[0].timestamp) : new Date());
  if (isHomeDayActive(rules, day)) {
    return getHomeToHomeFieldStatus(events, rules, violation, day);
  }

  const graceMinutes = rules.fieldStaffGraceMinutes ?? 15;
  const breakdown = calculateSiteTravelTime(events, graceMinutes, userRole, processingDate);
  const minSite = rules.minimumSitePercentage ?? 75;

  // No activity
  if (breakdown.totalHours === 0) {
    return { status: 'A', breakdown, hasViolation: false, grantedByManager: false };
  }

  const validation = validateFieldStaffAttendance(breakdown, {
    minimumSitePercentage: minSite,
    minimumSiteHours: rules.minimumSiteHours,
    minimumHoursFullDay: rules.minimumHoursFullDay,
    minimumHoursHalfDay: rules.minimumHoursHalfDay,
    siteHoursRuleStartDate: rules.siteHoursRuleStartDate,
  }, day);
  const siteHoursRule = isSiteHoursRuleActive(rules, day);
  // Under the on-site rule a day with site time is graded on site time only. A day with no site visit at all
  // is left to the generic hours fallback, as before.
  const final: FieldStatusFinal | undefined = siteHoursRule && breakdown.siteMinutes > 0
    ? { workedHours: breakdown.siteMinutes / 60, fullDayHours: rules.minimumSiteHours ?? DEFAULT_MIN_SITE_HOURS, fractional: false }
    : undefined;

  // If status is P directly, excellent
  if (validation.status === 'P') {
    return { status: 'P', breakdown, hasViolation: false, grantedByManager: false, final };
  }

  // Hours-based fallback never overrides the on-site minimum.
  if (!validation.isValid && !(siteHoursRule && validation.violations.includes('site_time_low')) && rules.enableHoursBasedFallback !== false && breakdown.totalHours > 0) {
    const fullDayTargetHours = (rules.minimumHoursFullDay && rules.minimumHoursFullDay <= 6) ? rules.minimumHoursFullDay : 6;
    const halfDayHrs = (rules.minimumHoursHalfDay && rules.minimumHoursHalfDay <= 3) ? rules.minimumHoursHalfDay : 3;

    let fallbackStatus: 'P' | '0.75P' | '0.5P' | '0.25P' | 'A' = 'A';
    if (breakdown.totalHours >= fullDayTargetHours - 0.25) {
      fallbackStatus = 'P';
    } else if (breakdown.totalHours >= halfDayHrs) {
      fallbackStatus = '0.5P';
    } else {
      fallbackStatus = 'A';
    }

    if (fallbackStatus !== 'A') {
      return { status: fallbackStatus, breakdown, hasViolation: true, grantedByManager: false };
    }
  }

  // Below threshold — check if manager acknowledged the violation
  const grantedByManager = !!(violation && violation.attendanceGranted === true);
  if (grantedByManager) {
    // If manager grants, it becomes full P
    return { status: 'P', breakdown, hasViolation: true, grantedByManager: true, final };
  }

  // Use the tiered status from validation
  return { status: validation.status, breakdown, hasViolation: true, grantedByManager: false, final };
}

/**
 * Home-to-home mode: final worked hours = W1 ± home travel (see utils/fieldHomeDay.ts),
 * graded against the field full-day / half-day hour thresholds.
 */
function getHomeToHomeFieldStatus(
  events: AttendanceEvent[],
  rules: StaffAttendanceRules,
  violation?: FieldAttendanceViolation,
  _day: Date = new Date()
): ReturnType<typeof getFieldStaffStatus> {
  const homeDay = calculateFieldHomeDay(events, [], {
    allowanceMinutes: rules.homeTravelAllowanceMinutes ?? 90,
  });
  const worked = homeDay.finalWorkedMinutes;
  const active = homeDay.w1Minutes + homeDay.travelMinutes;
  const breakdown: SiteTravelBreakdown = {
    totalHours: worked / 60,
    siteHours: homeDay.onSiteMinutes / 60,
    travelHours: homeDay.travelMinutes / 60,
    siteMinutes: homeDay.onSiteMinutes,
    travelMinutes: homeDay.travelMinutes,
    totalActiveMinutes: active,
    // On-site share of X - T - breaks (the 70% check).
    sitePercentage: homeDay.w1Minutes > 0 ? (homeDay.onSiteMinutes / homeDay.w1Minutes) * 100 : 0,
    travelPercentage: active > 0 ? (homeDay.travelMinutes / active) * 100 : 0,
    siteVisits: homeDay.siteVisits,
  };

  if (worked === 0) {
    const grantedByManager = !!(violation && violation.attendanceGranted === true && homeDay.siteVisits > 0);
    return {
      status: grantedByManager ? 'P' : 'A', breakdown, hasViolation: homeDay.siteVisits === 0, grantedByManager, homeDay,
      final: { workedHours: 0, fullDayHours: (rules.homeDayFullDayHours ?? DEFAULT_HOME_DAY_FULL_HOURS), fractional: true },
    };
  }

  const halfDay = (rules.minimumHoursHalfDay && rules.minimumHoursHalfDay <= 3) ? rules.minimumHoursHalfDay : 3;
  // Full day: worked (X - T - breaks + travel credit) >= 8 h AND time inside sites >= 70% of X - T - breaks
  // (or >= 6 h). Short of that, the day is worth the share achieved (e.g. 0.85P); see gradeHomeDay.
  const grade = gradeHomeDay(homeDay, rules);
  const status: 'P' | '0.5P' | 'A' = grade.meetsFullDay ? 'P' : worked / 60 >= halfDay ? '0.5P' : 'A';

  const grantedByManager = status !== 'P' && !!(violation && violation.attendanceGranted === true);
  return {
    status: grantedByManager ? 'P' : status, breakdown, hasViolation: status !== 'P', grantedByManager, homeDay,
    final: { workedHours: worked / 60, fullDayHours: grade.fullDayMinutes / 60, fractional: true, fraction: grade.fraction },
  };
}
