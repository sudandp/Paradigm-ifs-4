import { differenceInMinutes, parseISO } from 'date-fns';
import type { AttendanceEvent, StaffAttendanceRules, FieldAttendanceViolation } from '../types';
import { calculateFieldHomeDay, isHomeDayActive, type FieldHomeDayResult } from './fieldHomeDay';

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
export function validateFieldStaffAttendance(
  breakdown: SiteTravelBreakdown,
  rules: {
    minimumSitePercentage: number;
    minimumSiteHours?: number;
    minimumHoursFullDay: number;
    minimumHoursHalfDay: number;
  }
): {
  isValid: boolean;
  violations: string[];
  status: 'P' | '0.75P' | '0.5P' | '0.25P' | 'A';
} {
  const violations: string[] = [];
  const target = rules.minimumSitePercentage;
  
  // Check site percentage
  if (breakdown.sitePercentage < target) {
    violations.push('site_time_low');
  }

  // Check absolute site hours (if rule is set)
  if (rules.minimumSiteHours && breakdown.siteHours < rules.minimumSiteHours) {
    if (!violations.includes('site_time_low')) {
      violations.push('site_time_low');
    }
  }
  
  // Determine graduated status based on tiers
  // 1. Check total hours first (must meet at least half day requirement, default 3h)
  const minHalfDay = (rules.minimumHoursHalfDay && rules.minimumHoursHalfDay <= 3) ? rules.minimumHoursHalfDay : 3;
  if (breakdown.totalHours < minHalfDay) {
    return { isValid: false, violations, status: 'A' };
  }

  // 2. Determine tiered status based on absolute site hours vs target site hours
  const fullDayTargetHours = (rules.minimumHoursFullDay && rules.minimumHoursFullDay <= 6) ? rules.minimumHoursFullDay : 6;
  const targetSiteMinutes = fullDayTargetHours * 60 * (target / 100);
  
  let status: 'P' | '0.75P' | '0.5P' | '0.25P' | 'A' = 'A';
  
  if (targetSiteMinutes > 0) {
    const siteRatio = breakdown.siteMinutes / targetSiteMinutes;
    
    if (siteRatio >= 0.98) { // Small buffer for "P" (e.g. 5h 55m counts as 6h)
      status = 'P';
    } else {
      status = '0.5P';
    }
    
    // Cap the status based on actual total hours worked to ensure a short day doesn't get 'P'
    if (status === 'P' && breakdown.totalHours < fullDayTargetHours - 0.25) {
      status = breakdown.totalHours >= minHalfDay ? '0.5P' : 'A';
    }
  } else {
    // Fallback to total hours if no site target is configured
    if (breakdown.totalHours >= fullDayTargetHours - 0.25) status = 'P';
    else if (breakdown.totalHours >= minHalfDay) status = '0.5P';
    else status = 'A';
  }

  return {
    isValid: violations.length === 0,
    violations,
    status
  };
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
} {
  const day = processingDate ?? (events[0]?.timestamp ? new Date(events[0].timestamp) : new Date());
  if (isHomeDayActive(rules, day)) {
    return getHomeToHomeFieldStatus(events, rules, violation);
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
  });

  // If status is P directly, excellent
  if (validation.status === 'P') {
    return { status: 'P', breakdown, hasViolation: false, grantedByManager: false };
  }

  // Check if hours-based fallback is enabled and we have active hours
  if (!validation.isValid && rules.enableHoursBasedFallback !== false && breakdown.totalHours > 0) {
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
    return { status: 'P', breakdown, hasViolation: true, grantedByManager: true };
  }

  // Use the tiered status from validation
  return { status: validation.status, breakdown, hasViolation: true, grantedByManager: false };
}

/**
 * Home-to-home mode: final worked hours = W1 ± home travel (see utils/fieldHomeDay.ts),
 * graded against the field full-day / half-day hour thresholds.
 */
function getHomeToHomeFieldStatus(
  events: AttendanceEvent[],
  rules: StaffAttendanceRules,
  violation?: FieldAttendanceViolation
): ReturnType<typeof getFieldStaffStatus> {
  const homeDay = calculateFieldHomeDay(events, [], {
    allowanceMinutes: rules.homeTravelAllowanceMinutes ?? 90,
  });
  const worked = homeDay.finalWorkedMinutes;
  const active = homeDay.w1Minutes + homeDay.travelMinutes;
  const breakdown: SiteTravelBreakdown = {
    totalHours: worked / 60,
    siteHours: homeDay.w1Minutes / 60,
    travelHours: homeDay.travelMinutes / 60,
    siteMinutes: homeDay.w1Minutes,
    travelMinutes: homeDay.travelMinutes,
    totalActiveMinutes: active,
    sitePercentage: active > 0 ? (homeDay.w1Minutes / active) * 100 : 0,
    travelPercentage: active > 0 ? (homeDay.travelMinutes / active) * 100 : 0,
    siteVisits: homeDay.siteVisits,
  };

  if (worked === 0) {
    const grantedByManager = !!(violation && violation.attendanceGranted === true && homeDay.siteVisits > 0);
    return { status: grantedByManager ? 'P' : 'A', breakdown, hasViolation: homeDay.siteVisits === 0, grantedByManager, homeDay };
  }

  const fullDay = (rules.minimumHoursFullDay && rules.minimumHoursFullDay <= 6) ? rules.minimumHoursFullDay : 6;
  const halfDay = (rules.minimumHoursHalfDay && rules.minimumHoursHalfDay <= 3) ? rules.minimumHoursHalfDay : 3;
  const hours = worked / 60;
  let status: 'P' | '0.5P' | 'A' = hours >= fullDay - 0.25 ? 'P' : hours >= halfDay ? '0.5P' : 'A';

  const grantedByManager = status !== 'P' && !!(violation && violation.attendanceGranted === true);
  if (grantedByManager) status = 'P';
  return { status, breakdown, hasViolation: status !== 'P' || grantedByManager, grantedByManager, homeDay };
}
