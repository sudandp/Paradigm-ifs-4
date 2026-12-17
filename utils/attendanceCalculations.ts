// Attendance calculation utilities for hours-based attendance tracking

import { differenceInMinutes, parseISO, isSameDay, format, startOfDay, isAfter, subDays } from 'date-fns';
import type { AttendanceEvent, DailyAttendanceStatus, RoutePoint } from '../types';
import { getFieldStaffStatus, type FieldStatusFinal } from './fieldStaffTracking';
import { calculateFieldHomeDay, gradeHomeDay, isHomeDayActive } from './fieldHomeDay';
import { FIXED_HOLIDAYS } from './constants';
import { evaluateSiteStaffStatus } from './siteStaffCalculations';
import { calculateDistanceMeters } from './locationUtils';
import { useSettingsStore } from '../store/settingsStore';
import { isHeadOfficeOrOfficeStaff } from './date';

/**
 * Robust check for roles that require night-shift/field-style session anchoring.
 * Includes all relievers, technicians, and maintenance staff.
 */
export function isTechnicalRole(role?: string | null): boolean {
  if (!role) return false;
  const normalized = role.toLowerCase();
  const technicalKeywords = [
    'technical',
    'technician',
    'reliever',
    'electrician',
    'plumber',
    'carpenter',
    'hvac',
    'multitech',
    'maintenance'
  ];
  return technicalKeywords.some(keyword => normalized.includes(keyword));
}

/**
 * Check if a role is exempt from daily punch-in/out and attendance tracking.
 * Leadership and governance roles (Director, Management, Superadmin) do not punch.
 */
export function isAttendanceExemptRole(role?: string | null): boolean {
  if (!role) return false;
  const normalized = role.toLowerCase().replace(/[\s_-]+/g, '');
  return (
    normalized.includes('director') ||
    normalized === 'management' ||
    normalized === 'superadmin' ||
    // CXO roles: chief_experience_officer, chief_executive_officer, ceo, coo, cto, cfo, cxo
    normalized.startsWith('chief') ||
    ['ceo', 'coo', 'cto', 'cfo', 'cxo'].includes(normalized)
  );
}

/**
 * Calculate total hours between two timestamps
 */
export function calculateDailyHours(checkIn: string, checkOut: string): number {
  const minutes = differenceInMinutes(parseISO(checkOut), parseISO(checkIn));
  return minutes / 60;
}

/**
 * Calculate working hours with multiple segments and break tracking
 * Chronological state-based accumulator for robust calculation.
 */
export function calculateWorkingHours(
  events: AttendanceEvent[],
  processingDate?: Date
): { 
  totalHours: number; 
  breakHours: number; 
  workingHours: number; 
  firstBreakIn: string | null;
  lastBreakIn: string | null; 
  lastBreakOut: string | null;
  breakIntervals: { start: string; end: string | null; duration: number }[];
} {
  // 1. Sort events chronologically to process intervals accurately
  const sortedEvents = [...events].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  
  let netWorkMinutes = 0;
  let totalBreakMinutes = 0;
  let grossWorkMinutes = 0;
  
  let firstBreakIn: string | null = null;
  let lastBreakIn: string | null = null;
  let lastBreakOut: string | null = null;
  
  // State Trackers
  let isMainPunchedIn = false;
  let isAtSite = false;
  let isOnBreak = false;
  let lastEventTime: Date | null = null;

  const breakIntervals: { start: string; end: string | null; duration: number }[] = [];
  let activeBreakStart: string | null = null;

  // 2. Process intervals between events
  sortedEvents.forEach(event => {
    const eventTime = new Date(event.timestamp);
    
    if (lastEventTime) {
      const elapsed = differenceInMinutes(eventTime, lastEventTime);
      
      // Safely ignore excessively long anomalous intervals (e.g., missed punch outs)
      // 30 hours is the maximum continuous valid interval between events to support 24h technical shifts
      const MAX_INTERVAL_MINUTES = 30 * 60;
      let validElapsed = elapsed;
      if (elapsed > MAX_INTERVAL_MINUTES) {
        validElapsed = 0;
      }
      
      // Accumulate logic based on PREVIOUS state during this interval
      const isCurrentlyPunchedIn = isMainPunchedIn || isAtSite;
      
      if (isCurrentlyPunchedIn && !isOnBreak) {
        netWorkMinutes += validElapsed;
      }
      if (isOnBreak) {
        totalBreakMinutes += validElapsed;
      }
      if (isCurrentlyPunchedIn) {
        grossWorkMinutes += validElapsed;
      }
    }

    // 3. Update state for the NEXT interval
    switch (event.type) {
      case 'punch-in':
      case 'site-in':
        if (event.workType === 'field' || event.workType === 'site' || event.type === 'site-in') {
          isAtSite = true;
        } else {
          isMainPunchedIn = true;
        }
        break;
      case 'punch-out':
      case 'site-out':
        if (isOnBreak && activeBreakStart) {
          const duration = differenceInMinutes(eventTime, new Date(activeBreakStart)) / 60;
          breakIntervals.push({ start: activeBreakStart, end: event.timestamp, duration });
          activeBreakStart = null;
        }
        if (event.workType === 'field' || event.workType === 'site' || event.type === 'site-out') {
          isAtSite = false;
          isOnBreak = false; // Primary logout closes all active sub-sessions
        } else {
          isMainPunchedIn = false;
          isAtSite = false;
          isOnBreak = false;
        }
        break;
      case 'site-ot-in':
        isAtSite = true;
        break;
      case 'site-ot-out':
        if (isOnBreak && activeBreakStart) {
          const duration = differenceInMinutes(eventTime, new Date(activeBreakStart)) / 60;
          breakIntervals.push({ start: activeBreakStart, end: event.timestamp, duration });
          activeBreakStart = null;
        }
        isAtSite = false;
        isOnBreak = false;
        break;
      case 'break-in':
        isOnBreak = true;
        activeBreakStart = event.timestamp;
        if (!firstBreakIn) firstBreakIn = event.timestamp;
        lastBreakIn = event.timestamp;
        lastBreakOut = null;
        break;
      case 'break-out':
        if (isOnBreak && activeBreakStart) {
          const duration = differenceInMinutes(eventTime, new Date(activeBreakStart)) / 60;
          breakIntervals.push({ start: activeBreakStart, end: event.timestamp, duration });
        }
        isOnBreak = false;
        activeBreakStart = null;
        lastBreakOut = event.timestamp;
        break;
    }
    
    lastEventTime = eventTime;
  });

  // 4. Handle ongoing session (from last event to 'now')
  const now = new Date();
  
  // A session is "Active" if it's today's calendar day 
  // OR if it's an open session from yesterday (Night Shift).
  const isCalendarToday = !processingDate || isSameDay(now, processingDate);
  const isOpenNightShift = processingDate && 
                           isSameDay(subDays(now, 1), processingDate) && 
                           (isMainPunchedIn || isAtSite);
                           
  const isLiveAccumulationRequired = isCalendarToday || isOpenNightShift;

  const MAX_SESSION_HOURS = 30;
  const MAX_SESSION_MINUTES = MAX_SESSION_HOURS * 60;
  
  if (lastEventTime && isLiveAccumulationRequired) {
    const elapsed = differenceInMinutes(now, lastEventTime);
    let validElapsed = elapsed;
    if (elapsed > MAX_SESSION_MINUTES) {
      validElapsed = 0; // If they missed a punch, don't accumulate indefinitely into 'now'
    }

    const isCurrentlyPunchedIn = isMainPunchedIn || isAtSite;
    
    if (isCurrentlyPunchedIn && !isOnBreak) {
      netWorkMinutes += validElapsed;
    }
    if (isOnBreak) {
      totalBreakMinutes += validElapsed;
      if (activeBreakStart) {
        const duration = differenceInMinutes(now, new Date(activeBreakStart)) / 60;
        breakIntervals.push({ start: activeBreakStart, end: null, duration });
      }
    }
    if (isCurrentlyPunchedIn) {
      grossWorkMinutes += validElapsed;
    }
  }

  return { 
    totalHours: grossWorkMinutes / 60, 
    breakHours: totalBreakMinutes / 60, 
    workingHours: netWorkMinutes / 60,
    firstBreakIn,
    lastBreakIn,
    lastBreakOut,
    breakIntervals
  };
}


/**
 * Calculate loss of pay hours
 * @param workingHours Actual hours worked (excluding breaks)
 * @param requiredHours Required daily hours (e.g., 8)
 * @returns Hours of loss of pay (0 if no shortfall)
 */
export function calculateLossOfPay(workingHours: number, requiredHours: number): number {
  const shortfall = requiredHours - workingHours;
  return Math.max(0, shortfall);
}

/**
 * Calculate monthly target and shortfall based on working days
 * @param totalHours Actual hours worked in month
 * @param workingDays Number of days employee checked in
 * @param requiredHoursPerDay Required hours per day (default 8)
 * @returns Object with target hours, actual hours, hoursShort, and daysAbsent
 */
export function calculateMonthlyShortfall(
  totalHours: number,
  workingDays: number,
  requiredHoursPerDay: number = 8
): { targetHours: number; totalHours: number; hoursShort: number; daysAbsent: number } {
  // Monthly target is auto-calculated: working days × required hours per day
  const targetHours = workingDays * requiredHoursPerDay;
  const hoursShort = Math.max(0, targetHours - totalHours);
  const daysAbsent = Math.floor(hoursShort / requiredHoursPerDay);
  
  return { targetHours, totalHours, hoursShort, daysAbsent };
}

/**
 * Check if check-in is late
 * @param checkInTime Actual check-in time (HH:mm format or ISO string)
 * @param configuredStartTime Configured start time (HH:mm format)
 * @returns Object with isLate flag and minutesLate
 */
export function isLateCheckIn(
  checkInTime: string,
  configuredStartTime: string
): { isLate: boolean; minutesLate: number } {
  // Extract time portion if ISO string
  const checkInTimeOnly = checkInTime.includes('T') 
    ? checkInTime.split('T')[1].substring(0, 5) 
    : checkInTime;
  
  const [checkInHour, checkInMin] = checkInTimeOnly.split(':').map(Number);
  const [configHour, configMin] = configuredStartTime.split(':').map(Number);
  
  const checkInMinutes = checkInHour * 60 + checkInMin;
  const configMinutes = configHour * 60 + configMin;
  
  const minutesLate = Math.max(0, checkInMinutes - configMinutes);
  
  return {
    isLate: minutesLate > 0,
    minutesLate,
  };
}

/**
 * Check if check-out is early
 * @param checkOutTime Actual check-out time (HH:mm format or ISO string)
 * @param configuredEndTime Configured end time (HH:mm format)
 * @returns Object with isEarly flag and minutesEarly
 */
export function isEarlyCheckOut(
  checkOutTime: string,
  configuredEndTime: string
): { isEarly: boolean; minutesEarly: number } {
  const checkOutTimeOnly = checkOutTime.includes('T')
    ? checkOutTime.split('T')[1].substring(0, 5)
    : checkOutTime;
  
  const [checkOutHour, checkOutMin] = checkOutTimeOnly.split(':').map(Number);
  const [configHour, configMin] = configuredEndTime.split(':').map(Number);
  
  const checkOutMinutes = checkOutHour * 60 + checkOutMin;
  const configMinutes = configHour * 60 + configMin;
  
  const minutesEarly = Math.max(0, configMinutes - checkOutMinutes);
  
  return {
    isEarly: minutesEarly > 0,
    minutesEarly,
  };
}

/**
 * Calculate attendance status based on hours worked
 * @param workingHours Actual hours worked (excluding breaks)
 * @param minHoursFullDay Minimum hours for full day (e.g., 8)
 * @param minHoursHalfDay Minimum hours for half day (e.g., 4)
 * @returns DailyAttendanceStatus
 */
export function calculateHoursBasedStatus(
  workingHours: number,
  minHoursFullDay: number,
  minHoursHalfDay: number
): DailyAttendanceStatus {
  // User Rule: 8hrs above means P. Below 8hrs (and anything above 0) means 1/2p.
  if (workingHours >= minHoursFullDay) {
    return 'Present';
  } else if (workingHours > 0) {
    return 'Half Day';
  } else {
    return 'Absent';
  }
}

/**
 * Process daily attendance events to calculate hours
 * @param events All attendance events for a day
 * @returns Summary of the day's attendance
 */
export function processDailyEvents(events: AttendanceEvent[], processingDate?: Date): {
  checkIn: string | null;
  checkOut: string | null;
  firstBreakIn: string | null;
  lastBreakIn: string | null;
  breakOut: string | null;
  totalHours: number;
  breakHours: number;
  workingHours: number;
  dailyPunchCount: number;
  breakIntervals: { start: string; end: string | null; duration: number }[];
} {
  if (events.length === 0) {
    return {
      checkIn: null,
      checkOut: null,
      firstBreakIn: null,
      lastBreakIn: null,
      breakOut: null,
      totalHours: 0,
      breakHours: 0,
      workingHours: 0,
      dailyPunchCount: 0,
      breakIntervals: [],
    };
  }

  // Sort events chronologically
  const sortedEvents = [...events].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  
  // Discard events prior to target day if they belong to a past date and are not part of an ongoing night shift.
  const targetDate = processingDate || new Date();
  const startOfTargetDay = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 0, 0, 0, 0);

  let cutoffIndex = -1;
  let lastPunchInTime: Date | null = null;

  for (let i = 0; i < sortedEvents.length; i++) {
     const e = sortedEvents[i];
     const eventTime = new Date(e.timestamp);
     
     if (e.type === 'punch-in' || e.type === 'site-ot-in' || e.type === 'site-in') {
         lastPunchInTime = eventTime;
     } else if (e.type === 'punch-out' || e.type === 'site-ot-out' || e.type === 'site-out') {
         if ((lastPunchInTime && lastPunchInTime < startOfTargetDay) || (!lastPunchInTime && eventTime < startOfTargetDay)) {
             cutoffIndex = i;
         }
     }
  }
  
  let relevantEvents = cutoffIndex >= 0 ? sortedEvents.slice(cutoffIndex + 1) : sortedEvents;

  // If all remaining events in relevantEvents started before today (i.e., yesterday's session),
  // they should only be treated as relevant if the shift is still active. If it's a past unclosed session,
  // do NOT calculate yesterday's timestamps as today's checkIn/break times!
  const hasTodayEvent = relevantEvents.some(e => new Date(e.timestamp) >= startOfTargetDay);
  if (!hasTodayEvent) {
    relevantEvents = [];
  }

  const firstCheckIn = relevantEvents.find(e => e.type === 'punch-in' || e.type === 'site-in' || e.type === 'site-ot-in');
  const lastCheckOut = [...relevantEvents].reverse().find(e => e.type === 'punch-out' || e.type === 'site-out' || e.type === 'site-ot-out');
  
  const result = calculateWorkingHours(relevantEvents, processingDate);
  
  const endOfTargetDay = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 23, 59, 59, 999);
  const dailyPunchCount = relevantEvents.filter(e => {
    const eventTime = new Date(e.timestamp);
    return eventTime >= startOfTargetDay && eventTime <= endOfTargetDay && e.type === 'punch-in' && (!e.workType || e.workType === 'office');
  }).length;

  return {
    checkIn: firstCheckIn?.timestamp || null,
    checkOut: lastCheckOut?.timestamp || null,
    firstBreakIn: result.firstBreakIn,
    lastBreakIn: result.lastBreakIn,
    breakOut: result.lastBreakOut,
    totalHours: result.totalHours,
    breakHours: result.breakHours,
    workingHours: result.workingHours,
    dailyPunchCount,
    breakIntervals: result.breakIntervals,
  };
}


/**
 * Determine the staff category based on user's role and assigned site
 * utilizing the configurable missedCheckoutConfig.roleMapping
 */
export function getStaffCategory(
  roleId: string,
  societyId?: string | null,
  settings?: any
): 'office' | 'field' | 'site' {
  // PRIMARY: Use saved roleMapping from Admin UI → Attendance Rules → Staff Selections
  // FALLBACK: Use hardcoded defaults only if settings haven't loaded yet
  const rawMapping = settings?.missedCheckoutConfig?.roleMapping || 
                     settings?.missed_checkout_config?.role_mapping || 
                     settings?.missedCheckoutConfig?.role_mapping || 
                     settings?.missed_checkout_config?.roleMapping || 
                     settings?.attendance_settings?.missed_checkout_config?.role_mapping ||
                     settings?.attendance?.missed_checkout_config?.role_mapping ||
                     settings?.attendance?.missedCheckoutConfig?.roleMapping ||
                     settings?.roleMapping || 
                     settings?.role_mapping;

  const mapping = {
    office: rawMapping?.office || ['admin', 'hr', 'finance', 'developer', 'hr_ops', 'management', 'back_office_staff', 'accountant'],
    field: rawMapping?.field || ['field_staff', 'field_officer', 'technical_reliever', 'supervisor', 'site_supervisor', 'operation_manager', 'operations_manager', 'bd', 'business_developer'],
    site: rawMapping?.site || ['site_manager', 'security_guard']
  };

  const roleLower = String(roleId || '').toLowerCase();

  // 1. Explicit mappings from settings ALWAYS take absolute priority
  const explicitOffice = mapping.office?.some((r: string) => r.toLowerCase() === roleLower);
  const explicitField = mapping.field?.some((r: string) => r.toLowerCase() === roleLower);
  const explicitSite = mapping.site?.some((r: string) => r.toLowerCase() === roleLower);

  if (explicitOffice) return 'office';
  if (explicitField) return 'field';
  if (explicitSite) return 'site';

  // 2. Default/Fallback hardcoded rules
  const isFieldDefault = isTechnicalRole(roleId) ||
                         ['field_staff', 'field_officer', 'technical_reliever', 'operations_manager', 'operation_manager', 'bd', 'business_developer'].includes(roleLower) ||
                         roleLower.includes('field_') || roleLower.includes('reliever');
  if (isFieldDefault) return 'field';

  const isSiteDefault = ['site_manager', 'security_guard', 'supervisor', 'lady_guard'].includes(roleLower) ||
                        roleLower.startsWith('site_') || roleLower.includes('guard');
  if (isSiteDefault) return 'site';

  const isOfficeDefault = [
    'admin', 'hr', 'finance', 'developer', 'hr_ops', 'management', 'super_admin', 'iot_architect',
    'accountant', 'senior_accountant', 'accounts_executive', 'accounts_excitative', 'accounts_excitative_invoice',
    'finance_manager', 'hr_onboaring', 'hr_recruitment', 'auditor', 'director', 'facility_executive', 'pantry_boy'
  ].includes(roleLower) ||
  roleLower.includes('account') ||
  roleLower.includes('finance') ||
  roleLower.includes('audit') ||
  roleLower.includes('billing') ||
  roleLower.includes('director') ||
  roleLower.includes('office') ||
  roleLower.includes('admin') ||
  roleLower.includes('management') ||
  roleLower.includes('reception') ||
  roleLower.includes('developer') ||
  roleLower.includes('pantry') ||
  roleLower.includes('hr_') ||
  roleLower === 'hr';

  if (isOfficeDefault) return 'office';

  // 3. Fallback based on Site Assignment (societyId)
  // Corporate companies (e.g. comp_1774006215885) and head office societyIds default to office
  if (societyId && (societyId.startsWith('comp_') || societyId.includes('head_office') || societyId.includes('corporate'))) {
    return 'office';
  }
  if (societyId && !societyId.endsWith('_head_office')) {
    return 'site';
  }

  return 'office';
}


/**
 * Evaluate attendance status for a specific day based on rules and events.
 * Uniformly applies the 3-day presence threshold to all holiday types (H, F/H, W/O).
 */
/**
 * Checks if a user's location is Bangalore (handles common spellings/aliases).
 * BL (Blue Leave) and PL (Pink Leave) are Bangalore-specific benefits for
 * office and field staff only.
 */
export function isBangaloreLocation(location?: string): boolean {
  if (!location) return true; // Default Bangalore if unspecified in Paradigm system
  const loc = location.trim().toLowerCase();
  if (/\b(hyderabad|hydrabath|mumbai|chennai|delhi|kolkata|pune)\b/.test(loc)) return false;
  return /\b(bangalore|bengaluru|blr|bgl|head office|corporate|hq|karnataka)\b/.test(loc) || 
         loc.includes('bangalore') || loc.includes('bengaluru') || loc.includes('head office') ||
         loc.includes('paradigm integrated') || loc.includes('pifs') || loc.includes('southwall') || loc.includes('ap enterprises') || loc.includes('ppfms');
}

/**
 * Evaluates whether an employee is a standard Security Guard who receives NO weekly off.
 * Rule: Standard Security Guards get NO weekly off.
 * Exception:
 *   - General Shift Security (shift or designation is General / GEN) -> WILL get week off
 *   - Security Officers / Supervisors (Officer, SO, Supervisor, Field Officer, ASO, CSO, CCTV) -> WILL get week off
 * Non-security staff (HK, MEP, Admin, etc.) receive normal weekly off eligibility.
 */
export function isSecurityGuardWithoutWeekOff(emp?: {
  designation?: string;
  role?: string;
  shiftName?: string;
  shiftCode?: string;
  department?: string;
  company?: string;
  empCode?: string;
} | null): boolean {
  if (!emp) return false;
  const des = (emp.designation || '').toLowerCase().trim();
  const role = (emp.role || '').toLowerCase().trim();
  const shift = (emp.shiftName || emp.shiftCode || '').toLowerCase().trim();
  const dept = (emp.department || '').toLowerCase().trim();
  const comp = (emp.company || '').toLowerCase().trim();
  const code = (emp.empCode || '').trim();

  // Check if this is a security department/role/company or 32xxx code or security shift
  const isSecurity =
    comp.includes('southwall') ||
    comp.includes('security') ||
    dept.includes('security') ||
    dept.includes('southwall') ||
    des.includes('security') ||
    des.includes('guard') ||
    role.includes('security') ||
    shift.includes('security') ||
    shift.includes('night-12') ||
    shift.includes('day-12') ||
    code.startsWith('32') ||
    des.includes('patrol') ||
    des.includes('gunman') ||
    des.includes('bouncer');
  if (!isSecurity) return false;

  // 1. General shift corporate security WILL get week off
  const isGeneralShift =
    shift.includes('gen') ||
    shift.includes('general') ||
    des.includes('corporate') ||
    role.includes('corporate');
  if (isGeneralShift) return false;

  // 2. Site Security 12h shifts (DAY-12, NIGHT-12, code 32xxx, Southwall Security):
  // Strictly NO week-off for any 12-hour site security staff (guards, supervisors, head guards).
  // If they do not come to work, status is strictly Absent ('A').
  if (shift.includes('12') || code.startsWith('32') || comp.includes('southwall') || shift.includes('day-12') || shift.includes('night-12')) {
    return true;
  }

  // 3. Corporate security officer / field officer (non-site, non-12h) WILL get week off
  const isOfficerOrSupervisor =
    /\b(so|aso|cso)\b/i.test(des) ||
    /\b(so|aso|cso)\b/i.test(role) ||
    des.includes('field officer') ||
    role.includes('field officer');
  if (isOfficerOrSupervisor) return false;

  // 4. Standard Security Guard -> NO WEEK OFF!
  return true;
}

/** Leave type used to request approval for working on a user-selected (pool) holiday. */
export const HOLIDAY_WORK_LEAVE_TYPE = 'Holiday Work';

export const isHolidayWorkLeaveType = (leaveType?: string | null): boolean => {
  const t = String(leaveType || '').toLowerCase().trim();
  return t === 'holiday work' || t.includes('holiday work');
};

/**
 * True if the employee has an APPROVED "Holiday Work" request covering dateStr (yyyy-MM-dd).
 * Only reporting-manager-approved requests count; pending/rejected requests do not.
 */
export function hasApprovedHolidayWork(leaves: any[] | null | undefined, dateStr: string, userId?: string): boolean {
  return (leaves || []).some((l: any) => {
    if (!l) return false;
    if (!isHolidayWorkLeaveType(l.leaveType || l.leave_type)) return false;
    if (String(l.status || '').toLowerCase() !== 'approved') return false;
    const lUser = l.userId || l.user_id;
    if (userId && lUser && String(lUser) !== String(userId)) return false;
    const start = String(l.startDate || l.start_date || '').substring(0, 10);
    const end = String(l.endDate || l.end_date || start).substring(0, 10);
    return !!start && dateStr >= start && dateStr <= end;
  });
}

type EvaluateAttendanceParams = Parameters<typeof evaluateAttendanceStatusCore>[0];

/**
 * Daily attendance status.
 *
 * Selected-holiday rule: working on a holiday the employee SELECTED from the pool only earns
 * H/P (Holiday Present, 2 paydays) when the reporting manager approved a "Holiday Work"
 * request for that date. Without approval the day stays a plain Holiday (H).
 * Government / configured / fixed holidays are unaffected.
 */
export function evaluateAttendanceStatus(params: EvaluateAttendanceParams) {
  const status = evaluateAttendanceStatusCore(params);
  if (!/H\/P/.test(status)) return status;

  const dateStr = format(params.day, 'yyyy-MM-dd');
  if (hasApprovedHolidayWork(params.leaves, dateStr, params.userId)) return status;

  const isSelectedToday = (uh: any) => {
    const raw = String(uh?.holidayDate || uh?.holiday_date || uh?.date || '').replace(/[^0-9]/g, '').substring(0, 8);
    return raw === dateStr.replace(/-/g, '');
  };
  if (!(params.userHolidaysPool || []).some(isSelectedToday)) return status;

  // Re-evaluate as if the day were NOT selected: if it is still H/P, it's also a
  // government / fixed holiday, so the selection rule doesn't apply.
  const withoutSelection = evaluateAttendanceStatusCore({
    ...params,
    userHolidaysPool: (params.userHolidaysPool || []).filter((uh: any) => !isSelectedToday(uh)),
  });
  if (/H\/P/.test(withoutSelection)) return status;

  return 'H';
}

function evaluateAttendanceStatusCore(params: {
  day: Date;
  userId: string;
  userCategory: 'office' | 'field' | 'site';
  userRole?: string;
  userRules: any;
  dayEvents: AttendanceEvent[];
  officeHolidays: any[];
  fieldHolidays: any[];
  siteHolidays: any[];
  recurringHolidays: any[];
  userHolidaysPool: any[];
  leaves: any[];
  daysPresentInWeek: number;
  isActiveInPreviousWeek: boolean;
  workingHours?: number;
  fieldStatus?: string;
  /**
   * From getFieldStaffStatus().final: fieldStatus is authoritative (home-to-home day, 6-hour on-site rule),
   * so it is not re-graded on raw punch hours; workedHours / fullDayHours size the P+RP split.
   */
  fieldFinal?: FieldStatusFinal;
  floatingHolidayMonths?: number[];
  userGender?: string;
  /** User's work location (city/branch). BL and PL apply only to Bangalore field/office staff. */
  userLocation?: string;
  resolvedShift?: any;
}) {
  const { 
    day, userId, userCategory, userRole, userRules, dayEvents, 
    officeHolidays, fieldHolidays, siteHolidays, 
    recurringHolidays, userHolidaysPool, leaves, 
    daysPresentInWeek,
    isActiveInPreviousWeek,
    workingHours,
    fieldStatus,
    fieldFinal,
    floatingHolidayMonths,
    userGender,
    userLocation,
    resolvedShift
  } = params;

  // ── LOCATION-BASED RULE ENGINE ─────────────────────────────────────────────
  // BL (Blue Leave) and PL (Pink Leave) are Bangalore-specific recurring holidays
  // now applicable to all Bangalore staff, including technical relievers/site staff.
  const isBangaloreStaff = isBangaloreLocation(userLocation) || 
                           userCategory === 'office' || 
                           isHeadOfficeOrOfficeStaff({ 
                             role: userRole, 
                             category: userCategory, 
                             location: userLocation, 
                             societyName: userLocation 
                           }) || 
                           !userLocation;
  // ──────────────────────────────────────────────────────────────────────────

  const dateStr = format(day, 'yyyy-MM-dd');
  const dayName = format(day, 'EEEE');
  const dayOfMonth = day.getDate();
  const dayOfWeek = day.getDay();
  const threshold = (userRules as any)?.weekendPresentThreshold ?? 3;

  // 1. Initial State
  let status: string = 'A';
  let isHoliday = false;

  let isRecurringHoliday = false;
  let recurringHolidayType: 'B/L' | 'BL' | 'P/L' | 'PL' | 'W/O' = 'W/O'; // B/L = Blue Leave (males), P/L = Pink Leave (females)
  let isWeekend = false;

  // 2. Resolve Holiday Statuses
  const weeklyOffDays = userRules?.weeklyOffDays || [0]; // Default Sunday
  isWeekend = weeklyOffDays.includes(dayOfWeek);

  // Floating/Recurring Holiday — also track whether it is a Blue Leave or Pink Leave
  let matchedRecurringRule: any = null;
  isRecurringHoliday = (recurringHolidays || []).some(rule => {
      const ruleDay = String(rule.day || '').toLowerCase();
      if (!rule || ruleDay !== dayName.toLowerCase()) return false;
      const occurrence = Math.ceil(dayOfMonth / 7);
      const ruleOccurrence = Number(rule.occurrence || rule.n || 0);
      const ruleType = rule.roleType || rule.type || 'office';

      // 3rd Saturday Blue Leave applies to gents/male employees (defaulting empty/null gender to gents/male as well)
      if (ruleDay === 'saturday' && ruleOccurrence === 3) {
          if (!isBangaloreStaff) return false;
          if ((userRole || '').toLowerCase() !== 'admin') {
              const gender = (params as any).userGender || '';
              const isFemale = ['female', 'ladies', 'f'].includes(gender.toLowerCase());
              if (isFemale) return false;
          }
      }
      // PRIORITY 1: If floatingHolidayMonths array is configured, it is the SOLE gate.
      const configuredMonths = (floatingHolidayMonths && floatingHolidayMonths.length > 0)
          ? floatingHolidayMonths
          : ((userRules?.floatingHolidayMonths && userRules.floatingHolidayMonths.length > 0)
              ? userRules.floatingHolidayMonths
              : ((userRules?.floating_holiday_months && userRules.floating_holiday_months.length > 0)
                  ? userRules.floating_holiday_months
                  : null));

      if (configuredMonths && configuredMonths.length > 0) {
          if (!configuredMonths.includes(day.getMonth())) return false;
      } else {
          // PRIORITY 2 (fallback): No month array configured — use validFrom/validTill dates.
          const vFrom = userRules?.floatingLeavesValidFrom || userRules?.floating_leaves_valid_from;
          if (vFrom) {
              try {
                  const validFrom = new Date(String(vFrom).replace(/-/g, '/'));
                  if (day < validFrom) return false;
              } catch (e) { /* ignore invalid dates */ }
          }
          const vTill = userRules?.floatingLeavesExpiryDate || userRules?.floating_leaves_expiry_date;
          if (vTill) {
              try {
                  const expiryDate = new Date(String(vTill).replace(/-/g, '/'));
                  if (isAfter(day, expiryDate)) return false;
              } catch (e) { /* ignore invalid dates */ }
          }
      }

      let categoryMatches = ruleOccurrence === occurrence && ruleType === userCategory;
      
      // Override: 3rd Saturday Blue Leave for Bangalore applies across all categories (including site staff)
      if (isBangaloreStaff && ruleDay === 'saturday' && ruleOccurrence === 3) {
          categoryMatches = ruleOccurrence === occurrence;
      }

      if (!categoryMatches) return false;

      // ROLE WHITELIST: If the rule specifies eligibleRoles, only those roles qualify.
      // An empty or absent eligibleRoles means all roles in the category are eligible.
      const eligibleRoles: string[] = rule.eligibleRoles || rule.eligible_roles || [];
      if (eligibleRoles.length > 0) {
          const userRoleLower = (userRole || '').toLowerCase();
          const isRoleEligible = eligibleRoles.some(r => r.toLowerCase() === userRoleLower);
          if (!isRoleEligible) return false;
      }

      matchedRecurringRule = rule;
      return true;
  });

  // Determine whether this is a Blue Leave (B/L - male 3rd Saturday) or Pink Leave (P/L - female)
  // LOCATION RULE: B/L / P/L are Bangalore-only benefits for office & field staff.
  // For non-Bangalore or site staff, recurring holidays fall back to plain W/O.
  if (isRecurringHoliday && matchedRecurringRule) {
      if (isBangaloreStaff) {
          const gender = (params as any).userGender || '';
          const isFemale = ['female', 'ladies', 'f'].includes(gender.toLowerCase());
          const ruleLabel = String(matchedRecurringRule.name || matchedRecurringRule.label || '').toLowerCase();
          if (ruleLabel.includes('pink') || isFemale) {
              recurringHolidayType = 'P/L';
          } else {
              recurringHolidayType = 'B/L'; // Blue Leave for Bangalore male/gents staff
          }
      } else {
          // Non-Bangalore staff: recurring holiday is just a standard weekly-off day
          recurringHolidayType = 'W/O';
      }
  }

  if (userCategory === 'site') {
    return evaluateSiteStaffStatus({
      ...params,
      isRecurringHoliday,
      recurringHolidayType
    });
  }

  // Configured Holidays (Manual additions)
  // Permissive check: Check the user's specific category list first, but fallback to ALL lists
  // to ensure global holidays (like Good Friday) are caught even if not explicitly in every list.
  const categoryHolidays = userCategory === 'field' ? fieldHolidays : officeHolidays;
  
  const hasHolidayMatch = (list: any) => {
      if (!Array.isArray(list)) return false;
      return list.some(h => {
          if (!h || !h.date) return false;
          const hDateStr = String(h.date);
          // Handle annual recurrence (e.g. "-04-03")
          if (hDateStr.startsWith('-')) {
              const compareMMDD = format(day, '-MM-dd');
              return dateStr.endsWith(hDateStr) || hDateStr.endsWith(compareMMDD);
          }
          // Handle ISO strings or YYYY-MM-DD
          return hDateStr.includes(dateStr);
      });
  };

  const isConfiguredHoliday = hasHolidayMatch(categoryHolidays) || 
                            hasHolidayMatch(officeHolidays) || 
                            hasHolidayMatch(fieldHolidays) || 
                            hasHolidayMatch(siteHolidays);

  // Fixed Holidays
  const isFixedHoliday = FIXED_HOLIDAYS.some(fh => dateStr.endsWith('-' + fh.date));

  // Pool Holidays (User-selected holidays)
  let isPoolHoliday = false;
  if (Array.isArray(userHolidaysPool)) {
      isPoolHoliday = userHolidaysPool.some(uh => {
          try {
          const uhUserId = String(uh.userId || (uh as any).user_id || '').trim().toLowerCase();
          const targetUserId = String(userId).trim().toLowerCase();
          if (uhUserId !== targetUserId) return false;

          const uhDateRaw = String(uh.holidayDate || (uh as any).holiday_date || (uh as any).date || '').trim();
          const targetDateRaw = String(dateStr).trim();
          if (!uhDateRaw || !targetDateRaw) return false;
          
          // Match if normalized numbers match (YYYYMMDD)
          const d1 = uhDateRaw.replace(/[^0-9]/g, '');
          const d2 = targetDateRaw.replace(/[^0-9]/g, '');
          
          // Match first 8 digits (YYYYMMDD)
          if (d1.length >= 8 && d2.length >= 8 && d1.substring(0, 8) === d2.substring(0, 8)) return true;
          
          // Fallback to substring check
          return uhDateRaw.includes(targetDateRaw) || targetDateRaw.includes(uhDateRaw);
      } catch (e) { return false; }
      });
  }

  isHoliday = isConfiguredHoliday || isPoolHoliday || isRecurringHoliday || isFixedHoliday;



  // 3. Resolve Leaves
  const approvedLeavesList = leaves?.filter(l => {
      const lStartDate = l.startDate || l.start_date || l.date || l.leave_date;
      const lEndDate = l.endDate || l.end_date || l.date || l.leave_date;
      if (!lStartDate || !lEndDate) return false;
      const lUserId = l.userId || l.user_id || l.employee_id || (l as any).emp_id;
      if (lUserId && String(lUserId) !== String(userId) && (!l.userName || l.userName.toLowerCase() !== String((params as any).userName || '').toLowerCase())) return false;
      const lStatus = String(l.status || l.leaveStatus || '').toLowerCase();
      if (!['approved', 'approved_by_reporting', 'approved_by_admin', 'correction_made'].includes(lStatus)) return false;

      // Normalize dates to YYYY-MM-DD string format to avoid timezone shifts
      const normalize = (d: any) => {
          if (!d) return '';
          if (typeof d === 'string') return d.substring(0, 10);
          return format(new Date(d), 'yyyy-MM-dd');
      };

      const startDateStr = normalize(lStartDate);
      const endDateStr = normalize(lEndDate);
      return dateStr >= startDateStr && dateStr <= endDateStr;
  });

  const approvedLeave = approvedLeavesList && approvedLeavesList.length > 0 ? approvedLeavesList[0] : undefined;
  
  const approvedPermission = approvedLeavesList?.find(l => {
      const lType = String(l.leaveType || l.leave_type || (l as any).type || '').toLowerCase();
      return lType.includes('permission') || lType === 'rp' || lType.includes('rp');
  });
  const approvedCorrection = approvedLeavesList?.find(l => String(l.leaveType || (l as any).type || '').toLowerCase().includes('correction') || String(l.status || (l as any).leaveStatus || '').toLowerCase() === 'correction_made');
  
  // Find a main leave that is not permission/correction (e.g. 0.5EL, SL, etc.)
  const approvedMainLeave = approvedLeavesList?.find(l => {
      const lType = String(l.leaveType || l.leave_type || (l as any).type || '').toLowerCase();
      return !lType.includes('permission') && !lType.includes('rp') && !lType.includes('correction') && String(l.status || (l as any).leaveStatus || '').toLowerCase() !== 'correction_made';
  });

  // Helper to determine leave code (EL, SL, etc.)
  const getLeaveCode = (l: any) => {
      const isHalf = l.dayOption === 'half' || (l as any).day_option === 'half';
      const prefix = isHalf ? '0.5' : '';
      const lType = String(l.leaveType || l.type || '').toLowerCase();
      
      // Handle Correction Status mapping
      if (lType.includes('correction')) {
          const lStatus = String(l.status || l.leaveStatus || '').toLowerCase();
          const isPending = ['pending_manager_approval', 'pending_hr_confirmation', 'pending_admin_correction'].includes(lStatus);
          
          const cStatus = l.correctionStatus || (l.correctionDetails?.status) || '';
          if (cStatus === 'W/H') return 'WH';
          
          if (isPending) return 'RC';
          
          if (isHalf) {
              const parseLeaveTypeFromReason = (reason: string): string | null => {
                if (!reason) return null;
                const text = reason.toLowerCase();
                if (text.includes('e/l') || text.includes('el') || text.includes('earned')) return 'EL';
                if (text.includes('s/l') || text.includes('sl') || text.includes('sick')) return 'SL';
                if (text.includes('c/l') || text.includes('cl') || text.includes('casual')) return 'CL';
                if (text.includes('c/o') || text.includes('co') || text.includes('comp')) return 'CO';
                if (text.includes('lop') || text.includes('loss')) return 'LOP';
                return null;
              };
              const parsedLeave = parseLeaveTypeFromReason(l.reason);
              return parsedLeave ? `0.5P+0.5${parsedLeave}` : '0.5P';
          }
          return 'P';
      }

      if (lType.includes('work from home') || lType === 'wfh' || lType === 'w/h') return prefix + 'WH';
      if (lType.includes('sick') || lType === 's/l' || lType === 'sl') return prefix + 'SL';
      if (lType.includes('comp' ) || lType === 'c/o' || lType === 'co') return prefix + 'CO';
      if (lType.includes('casual') || lType === 'c/l' || lType === 'cl') return prefix + 'CL';
      if (lType.includes('floating') || lType.includes('blue leave') || lType === 'blue' || lType === 'bl' || lType === 'f/h' || lType === 'fh') return prefix + 'CO';
      if (lType.includes('maternity')) return prefix + 'ML';
      if (lType.includes('child care')) return prefix + 'CCL';
      if (lType.includes('pink')) return prefix + 'PL'; // Pink Leave
      if (lType.includes('blue leave work')) return prefix + 'BLW'; // Blue Leave Work
      if (lType.includes('permission')) return prefix + 'RP'; // Updated from 'P/M' to 'RP'
      if (lType.includes('loss') || lType.includes('lop')) return prefix + 'LOP';
      return prefix + 'EL';
  };

  // 4. Status Determination logic
  const hasAutoInsertedPermEvents = dayEvents.some(e => 
      e.reason === 'Auto-inserted from approved Permission Request' || 
      (e.reason && String(e.reason).toLowerCase().includes('permission'))
  );
  const isApprovedPermission = Boolean(approvedPermission || hasAutoInsertedPermEvents);
  const isApprovedCorrection = !!approvedCorrection;
  let effectiveWorkingHours = workingHours || 0;

  // Calculate permission hours from approvedPermission or auto-inserted events
  let permHours = 0;
  if (approvedPermission) {
      const permDetails = approvedPermission?.correctionDetails || (approvedPermission as any)?.correction_details;
      if (permDetails) {
          const getMinutes = (timeStr: string) => {
              if (!timeStr) return 0;
              const [h, m] = timeStr.split(':').map(Number);
              return h * 60 + m;
          };
          const punchInVal = permDetails.punchIn || permDetails.punch_in;
          const punchOutVal = permDetails.punchOut || permDetails.punch_out;
          if (punchInVal && punchOutVal) {
              const inMins = getMinutes(punchInVal);
              const outMins = getMinutes(punchOutVal);
              let diffMins = outMins - inMins;
              if (diffMins < 0) diffMins += 24 * 60; // wrap around
              
              const includeBreakVal = permDetails.includeBreak !== undefined ? permDetails.includeBreak : permDetails.include_break;
              const breakInVal = permDetails.breakIn || permDetails.break_in;
              const breakOutVal = permDetails.breakOut || permDetails.break_out;
              if (includeBreakVal && breakInVal && breakOutVal) {
                  const bIn = getMinutes(breakInVal);
                  const bOut = getMinutes(breakOutVal);
                  let bDiff = bOut - bIn;
                  if (bDiff < 0) bDiff += 24 * 60;
                  diffMins -= bDiff;
              }
              permHours = diffMins / 60;
          } else if (permDetails.permissionMinutes || permDetails.permission_minutes) {
              permHours = Number(permDetails.permissionMinutes || permDetails.permission_minutes) / 60;
          }
      }
      if (!permHours && approvedPermission.permission_duration) {
          permHours = parseFloat(String(approvedPermission.permission_duration)) || 0;
      }
      if (!permHours && typeof approvedPermission.duration === 'number') {
          permHours = approvedPermission.duration <= 1 ? approvedPermission.duration * (userRules?.minimumHoursFullDay || 8) : approvedPermission.duration;
      }
      if (!permHours && approvedPermission.reason) {
          const hrMatch = String(approvedPermission.reason).match(/(\d+(?:\.\d+)?)\s*(?:hr|hour|h)/i);
          if (hrMatch) permHours = parseFloat(hrMatch[1]);
          const minMatch = String(approvedPermission.reason).match(/(\d+)\s*(?:mint|min|m)/i);
          if (minMatch) permHours += parseInt(minMatch[1], 10) / 60;
      }
      if (!permHours) {
          permHours = 2; // standard 2 hour default permission
      }
  } else if (hasAutoInsertedPermEvents) {
      const permPunches = dayEvents.filter(e => e.reason === 'Auto-inserted from approved Permission Request' || (e.reason && String(e.reason).toLowerCase().includes('permission')));
      const pIn = permPunches.find(e => e.type === 'punch-in');
      const pOut = permPunches.find(e => e.type === 'punch-out');
      if (pIn && pOut) {
          const d1 = new Date(pIn.timestamp).getTime();
          const d2 = new Date(pOut.timestamp).getTime();
          if (d2 > d1) {
              permHours = (d2 - d1) / (1000 * 60 * 60);
          }
      }
      if (!permHours) permHours = 2;
  }

  if (isApprovedPermission && permHours > 0) {
      effectiveWorkingHours = Math.max(0, (workingHours || 0) + permHours);
  }
  
  const corrDetails = approvedCorrection?.correctionDetails || (approvedCorrection as any)?.correction_details;
  // A correction of only the punch-in or only the punch-out has no full pair to derive hours from,
  // so it doesn't override the hours worked.
  const corrHasPair = !!(corrDetails?.punchIn || corrDetails?.punch_in) && !!(corrDetails?.punchOut || corrDetails?.punch_out);
  if (isApprovedCorrection && corrDetails && corrHasPair) {
      const getMinutes = (timeStr: string) => {
          if (!timeStr) return 0;
          const [h, m] = timeStr.split(':').map(Number);
          return h * 60 + m;
      };
      const punchInVal = corrDetails.punchIn || corrDetails.punch_in;
      const punchOutVal = corrDetails.punchOut || corrDetails.punch_out;
      const punchIn2Val = corrDetails.punchIn2 || corrDetails.punch_in2;
      const punchOut2Val = corrDetails.punchOut2 || corrDetails.punch_out2;
      const includeBreakVal = corrDetails.includeBreak !== undefined ? corrDetails.includeBreak : corrDetails.include_break;
      const breakInVal = corrDetails.breakIn || corrDetails.break_in;
      const breakOutVal = corrDetails.breakOut || corrDetails.break_out;

      const inMins = getMinutes(punchInVal);
      const outMins = getMinutes(punchOutVal);
      let diffMins = outMins - inMins;
      if (diffMins < 0) diffMins += 24 * 60; // wrap around
      
      if (punchIn2Val && punchOut2Val) {
          const inMins2 = getMinutes(punchIn2Val);
          const outMins2 = getMinutes(punchOut2Val);
          let diffMins2 = outMins2 - inMins2;
          if (diffMins2 < 0) diffMins2 += 24 * 60;
          diffMins += diffMins2;
      }

      if (includeBreakVal && breakInVal && breakOutVal) {
          const bIn = getMinutes(breakInVal);
          const bOut = getMinutes(breakOutVal);
          let bDiff = bOut - bIn;
          if (bDiff < 0) bDiff += 24 * 60;
          diffMins -= bDiff;
      }
      effectiveWorkingHours = Math.max(0, diffMins / 60);
  }

  const isToday = isSameDay(day, new Date());
  const hasPunchIn = dayEvents.some(e => e.type === 'punch-in');
  const hasPunchOut = dayEvents.some(e => e.type === 'punch-out');
  const hasActivity = hasPunchIn || dayEvents.length > 0;

  const meetsThreshold = (daysPresentInWeek ?? 0) >= threshold && (daysPresentInWeek ?? 0) > 0;
  // Weekend Off (Sunday) is earned by actual worked presence in the Mon-Sat period of the current week.
  // If an employee worked 0 days in the week (e.g. only took leaves like CO, EL, BL, SL, etc.), week off is NOT earned: status is 'A'.
  const isEligible = isWeekend ? ((daysPresentInWeek ?? 0) > 0 && meetsThreshold) : isActiveInPreviousWeek;

  // A. Determine Base Work Status based on Hours/Field Logic
  // All thresholds are now configurable from Admin UI → Attendance Rules → Calculation Rules
  const graceHours = (userRules?.gracePeriodMinutes ?? 15) / 60;
  let full = userRules?.minimumHoursFullDay || userRules?.dailyWorkingHours?.min || (userCategory === 'field' ? 6 : 8);
  if (userCategory === 'field' && (!userRules?.minimumHoursFullDay || userRules?.minimumHoursFullDay > 6)) {
      full = 6;
  }
  let halfDayHrs = userRules?.minimumHoursHalfDay ?? (userCategory === 'field' ? 3 : 4);
  if (userCategory === 'field' && (!userRules?.minimumHoursHalfDay || userRules?.minimumHoursHalfDay > 3)) {
      halfDayHrs = 3;
  }
  const threeQuarterHrs = userRules?.threeQuarterDayHours ?? (full * 0.75);
  full = Math.max(0, full - graceHours);
  const quarterDayHrs = userCategory === 'field' ? 1.5 : (userRules?.quarterDayHours ?? 2);
  const hoursBasedFallback = userRules?.enableHoursBasedFallback !== false; // default true

  const resolveHoursStatus = (hrs: number): string => {
      if (hrs >= full) return 'P';
      if (hrs >= halfDayHrs) return '0.5P';
      return 'A';
  };

  let workStatus = '';
  if (hasActivity || (effectiveWorkingHours !== undefined && effectiveWorkingHours > 0)) {
      if (userCategory === 'office') {
          workStatus = resolveHoursStatus(workingHours || 0);
      } else if (fieldFinal && fieldStatus) {
          // Graded on field rules only (no hours-based upgrade). Home-to-home part days show the
          // worked fraction of a full day, e.g. 7h50 of 8h = 0.98P.
          workStatus = fieldStatus;
          if (fieldFinal.fractional && fieldStatus === '0.5P' && fieldFinal.fullDayHours > 0) {
              const share = fieldFinal.fraction ?? fieldFinal.workedHours / fieldFinal.fullDayHours;
              const frac = Math.min(0.99, Math.max(0.01, Math.round(share * 100) / 100));
              workStatus = `${frac.toFixed(2)}P`;
          }
      } else {
          // Field/Site: trust real presence statuses from site tracking.
          // If site tracking returns 'A' but employee has real hours AND
          // hours-based fallback is enabled, evaluate on hours instead.
          if (fieldStatus && fieldStatus !== 'A' && (!hoursBasedFallback || fieldStatus === 'P' || (workingHours || 0) < halfDayHrs)) {
              workStatus = (workingHours || 0) < halfDayHrs ? 'A' : fieldStatus;
          } else if (hoursBasedFallback && workingHours !== undefined && workingHours > 0) {
              const hStatus = resolveHoursStatus(workingHours);
              workStatus = hStatus !== 'A' ? hStatus : (fieldStatus || 'A');
          } else if (fieldStatus && fieldStatus !== 'A') {
              workStatus = (workingHours || 0) < halfDayHrs ? 'A' : fieldStatus;
          } else {
              const hrs = workingHours || 0;
              workStatus = hrs >= full ? 'P' : (hrs >= halfDayHrs ? '0.5P' : (hasPunchIn && (isToday || isWeekend || isHoliday) ? 'P' : 'A'));
          }
      }
  }

  if (isApprovedPermission) {
      const pCode = approvedPermission ? getLeaveCode(approvedPermission) : 'RP';
      const leaveCode = approvedMainLeave ? getLeaveCode(approvedMainLeave) : '';
      const baseHrs = fieldFinal?.fullDayHours || userRules?.minimumHoursFullDay || userRules?.dailyWorkingHours?.min || (userCategory === 'field' ? 6 : 8);
      const permFull = fieldFinal ? fieldFinal.fullDayHours : full;
      
      // If there is an approved main leave (e.g. 0.5EL, 0.5SL)
      if (approvedMainLeave && leaveCode) {
          if (workStatus && workStatus !== 'A' && workStatus !== 'P') {
              return `${workStatus}+${leaveCode}`;
          }
          return `${pCode}+${leaveCode}`;
      }

      if (isConfiguredHoliday || isPoolHoliday || isFixedHoliday) {
          const hrs = workingHours || 0;
          if (hrs >= full) return 'H/P';
          if (hrs >= halfDayHrs) return '0.5H/P';
          return 'H';
      }
      if (isWeekend || isRecurringHoliday) {
          const hrs = workingHours || 0;
          if (isRecurringHoliday) {
              const baseType = recurringHolidayType;
              if (hrs >= full) return `${baseType}/P`;
              if (hrs >= halfDayHrs) return `0.5${baseType}/P`;
              return baseType;
          }
          const isSecGuardNoWO = isSecurityGuardWithoutWeekOff({
              role: userRole,
              designation: userRole,
              shiftName: resolvedShift?.name || resolvedShift?.code
          });
          if (isSecGuardNoWO) {
              if (hrs >= full) return 'P';
              if (hrs >= halfDayHrs) return '0.5P';
              return 'A'; // Security Guard gets NO week off!
          }
          if (hrs >= full) return 'W/P';
          if (hrs >= halfDayHrs) return '0.5W/P';
          return isEligible ? 'W/O' : 'A';
      }

      const workedHrs = fieldFinal ? fieldFinal.workedHours : (workingHours || 0);

      // Home-to-home day: the share achieved (hours and on-site time) plus permission for the rest.
      if (fieldFinal?.fraction !== undefined && workedHrs > 0) {
          if (fieldFinal.fraction >= 1) return 'P';
          const f = Math.min(0.99, Math.max(0.01, Math.round(fieldFinal.fraction * 100) / 100));
          return `${f.toFixed(2)}P+${(Math.round((1 - f) * 100) / 100).toFixed(2)}RP`;
      }

      // If employee physically worked partial day (calculate exact fractions matching calendar view, e.g. 0.87P+0.13RP)
      if (workedHrs > 0 && workedHrs < permFull) {
          const rawWorkedFraction = workedHrs / baseHrs;
          const workedFraction = Math.min(0.99, Math.max(0.01, Math.round(rawWorkedFraction * 100) / 100));
          let permFraction = permHours > 0 
              ? Math.round((permHours / baseHrs) * 100) / 100 
              : Math.max(0, Math.round((1 - workedFraction) * 100) / 100);

          if (workedFraction + permFraction > 1.0) {
              permFraction = Math.max(0.01, Math.round((1 - workedFraction) * 100) / 100);
          }

          const workedStr = `${workedFraction.toFixed(2)}P`;
          const permStr = `${permFraction.toFixed(2)}RP`;

          return `${workedStr}+${permStr}`;
      } else if (workedHrs >= permFull) {
          return 'P';
      } else {
          return pCode;
      }
  }

  if (isApprovedCorrection) {
      const isHalf = approvedCorrection.dayOption === 'half' || (approvedCorrection as any).day_option === 'half';
      if (isHalf) {
          return getLeaveCode(approvedCorrection);
      }

      if (effectiveWorkingHours >= full) {
          if (isConfiguredHoliday || isPoolHoliday || isFixedHoliday) return 'H/P';
          if (isWeekend || isRecurringHoliday) {
              if (isRecurringHoliday) {
                  return (recurringHolidayType === 'B/L' || (recurringHolidayType as string) === 'BL') ? 'B/L/P' : ((recurringHolidayType === 'P/L' || (recurringHolidayType as string) === 'PL') ? 'P/L/P' : 'W/P');
              }
              return 'W/P';
          }
          return 'P';
      } else if (effectiveWorkingHours >= halfDayHrs) {
          if (isConfiguredHoliday || isPoolHoliday || isFixedHoliday) return '0.5H/P';
          if (isWeekend || isRecurringHoliday) {
              if (isRecurringHoliday) {
                  return (recurringHolidayType === 'B/L' || (recurringHolidayType as string) === 'BL') ? '0.5B/L/P' : ((recurringHolidayType === 'P/L' || (recurringHolidayType as string) === 'PL') ? '0.5P/L/P' : '0.5W/P');
              }
              return '0.5W/P';
          }
          return '0.5P';
      } else {
          return getLeaveCode(approvedCorrection);
      }
  }

  const targetLeave = approvedMainLeave || approvedLeave;

  const isCorrection = targetLeave && (
      String(targetLeave.leaveType || (targetLeave as any).type || '').toLowerCase().includes('correction') ||
      String(targetLeave.status || (targetLeave as any).leaveStatus || '').toLowerCase() === 'correction_made'
  );

  const isFullDayLeave = targetLeave && targetLeave.dayOption !== 'half' && (targetLeave as any).day_option !== 'half';
  const isCorrectionOrPermission = targetLeave && (
      String(targetLeave.leaveType || '').toLowerCase().includes('correction') ||
      String(targetLeave.leaveType || '').toLowerCase().includes('permission') ||
      String(targetLeave.leaveType || '').toLowerCase().includes('blue leave work') ||
      String(targetLeave.status || '').toLowerCase() === 'correction_made'
  );

  // B. Handle Combinations or pure status
  if (targetLeave && isFullDayLeave && !isCorrectionOrPermission) {
      status = getLeaveCode(targetLeave);
  } else if (workStatus && workStatus !== 'A') {
      const lType = String(targetLeave?.leaveType || (targetLeave as any)?.type || '').toLowerCase();
      const isWFH = lType.includes('work from home') || lType === 'wfh' || lType === 'w/h';

      if (isCorrection) {
          const code = getLeaveCode(targetLeave);
          if (code === 'P' || code === 'Present') {
              if (isWFH) status = 'WH';
              else if (isConfiguredHoliday || isPoolHoliday || isFixedHoliday) {
                  status = effectiveWorkingHours >= full ? 'H/P' : (effectiveWorkingHours >= halfDayHrs ? '0.5H/P' : 'H');
              }
              else if (isWeekend || isRecurringHoliday) {
                  if (isRecurringHoliday) {
                      const baseType = recurringHolidayType;
                      status = effectiveWorkingHours >= full ? `${baseType}/P` : (effectiveWorkingHours >= halfDayHrs ? `0.5${baseType}/P` : baseType);
                  } else {
                      status = effectiveWorkingHours >= full ? 'W/P' : (effectiveWorkingHours >= halfDayHrs ? '0.5W/P' : (isEligible ? 'W/O' : 'A'));
                  }
              }
              else status = effectiveWorkingHours >= full ? 'P' : (effectiveWorkingHours >= halfDayHrs ? '0.5P' : 'A');
          } else {
              status = code;
          }
      } else {
          // If work is partial and there's a 1/2 day leave, combine them
          const isPartialWork = workStatus !== 'P';
          const isHalfDayLeave = targetLeave && (targetLeave.dayOption === 'half' || (targetLeave as any).day_option === 'half');
          
          if (isPartialWork && isHalfDayLeave) {
              const code = getLeaveCode(targetLeave).replace('1/2', '').replace('0.5', '').trim(); 
              if (workStatus === 'A') {
                  status = `0.5${code}`;
              } else {
                  status = code === 'WH' ? '0.5P+0.5P WH' : (code === 'CO' || code === 'C/O' ? '0.5P+0.5 CO' : `0.5P+0.5${code}`);
              }
          } else {
              if (isWFH) status = isHalfDayLeave ? '0.5P+0.5P WH' : 'WH';
              else if (isConfiguredHoliday || isPoolHoliday || isFixedHoliday) {
                  const hrs = workingHours || 0;
                  status = hrs >= full ? 'H/P' : (hrs >= halfDayHrs ? '0.5H/P' : 'H');
              }
              else if (isWeekend || isRecurringHoliday) {
                  const hrs = workingHours || 0;
                  if (isRecurringHoliday) {
                      const baseType = recurringHolidayType;
                      status = hrs >= full ? `${baseType}/P` : (hrs >= halfDayHrs ? `0.5${baseType}/P` : baseType);
                  } else {
                      const isSecGuardNoWO = isSecurityGuardWithoutWeekOff({
                          role: userRole,
                          designation: userRole,
                          shiftName: resolvedShift?.name || resolvedShift?.code
                      });
                      if (isSecGuardNoWO) {
                          status = hrs >= full ? 'P' : (hrs >= halfDayHrs ? '0.5P' : 'A');
                      } else {
                          status = hrs >= full ? 'W/P' : (hrs >= halfDayHrs ? '0.5W/P' : (isEligible ? 'W/O' : 'A'));
                      }
                  }
              }
              else status = workStatus;
          }
      }
  } else if (targetLeave) {
      status = getLeaveCode(targetLeave);
  } else {
      if (isConfiguredHoliday || isPoolHoliday || isFixedHoliday) {
          status = 'H';
      } else if (isRecurringHoliday) {
          status = recurringHolidayType;
      } else if (isWeekend && isEligible) {
          const isSecGuardNoWO = isSecurityGuardWithoutWeekOff({
              role: userRole,
              designation: userRole,
              shiftName: resolvedShift?.name || resolvedShift?.code
          });
          if (isSecGuardNoWO) {
              status = 'A';
          } else {
              status = 'W/O';
          }
      } else {
          status = 'A';
      }
  }



  return status;
}

/**
 * Helper to check if a coordinate is a known simulator/mock or corrupt coordinate.
 * e.g., Android Studio Emulator default at Googleplex CA: (37.422, -122.084),
 * Apple Simulator default at Cupertino CA: (37.331, -122.030), Null Island: (0, 0).
 */
function isMockOrCorruptCoordinate(lat: number, lng: number): boolean {
  if (isNaN(lat) || isNaN(lng)) return true;
  if (lat === 0 && lng === 0) return true;
  if (Math.abs(lat - 37.422) < 0.1 && Math.abs(lng - (-122.084)) < 0.1) return true;
  if (Math.abs(lat - 37.331) < 0.1 && Math.abs(lng - (-122.030)) < 0.1) return true;
  return false;
}

/**
 * Calculate the total travel distance in kilometers for a given set of daily events.
 * It first sums the `travelDistance` database field if present, and falls back to dynamic geodetic calculation.
 */
export function calculateDailyTravelKm(events: AttendanceEvent[]): number {
  if (!events || events.length === 0) return 0;

  // 1. Sum up saved travelDistance fields if available and positive (rejecting corrupt/outlier values > 500 km)
  let savedDistance = 0;
  let hasNonZeroSavedDistance = false;
  events.forEach(e => {
    if (e.travelDistance !== undefined && e.travelDistance !== null && e.travelDistance > 0 && e.travelDistance <= 500) {
      savedDistance += e.travelDistance;
      hasNonZeroSavedDistance = true;
    }
  });

  if (hasNonZeroSavedDistance && savedDistance <= 1000) {
    return Number(savedDistance.toFixed(2));
  }

  // 2. Fallback: calculate travel dynamically from consecutive punch coordinates (both within and between sites)
  const sorted = [...events]
      .filter(e => e.type === 'punch-in' || e.type === 'punch-out')
      .filter(e => e.latitude && e.longitude && !isMockOrCorruptCoordinate(Number(e.latitude), Number(e.longitude)))
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  let totalDist = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
      const current = sorted[i];
      const next = sorted[i + 1];
      if (current.latitude && current.longitude && next.latitude && next.longitude) {
          const dist = calculateDistanceMeters(
              Number(current.latitude),
              Number(current.longitude),
              Number(next.latitude),
              Number(next.longitude)
          ) / 1000;
          if (dist <= 500) {
              totalDist += dist;
          }
      }
  }

  return Number(totalDist.toFixed(2));
}

/**
 * Calculate both travel distance (KM) and travel duration (minutes) for a daily path
 * by merging attendance events and telemetry route points, sorting chronologically,
 * and deduplicating coordinates within a 5-meter threshold (except events).
 * 
 * Returns: { distance: number (in KM), duration: number (in minutes) }
 */
export function calculateDailyPathTravelKm(
  events: AttendanceEvent[],
  routePoints: RoutePoint[]
): { distance: number; duration: number; vehicleDistance?: number } {
  // If telemetry routePoints is empty, fallback to the standard site-to-site check-in/out travel calculation
  if (!routePoints || routePoints.length === 0) {
    const dist = calculateDailyTravelKm(events);
    // Since we don't have telemetry, duration is not accurately measurable between events, default to 0
    return { distance: dist, duration: 0 };
  }

  // 1. Map events that have coordinate data, filtering out corrupt/mock coordinates
  const eventCoords = events
    .filter(e => e.latitude && e.longitude)
    .map(e => ({
      latitude: Number(e.latitude),
      longitude: Number(e.longitude),
      timestamp: e.timestamp,
      isEvent: true
    }))
    .filter(p => !isMockOrCorruptCoordinate(p.latitude, p.longitude));

  // 2. Map routePoints that have coordinate data, filtering out corrupt/mock coordinates
  const routeCoords = routePoints
    .filter(p => p.latitude && p.longitude)
    .map(p => ({
      latitude: Number(p.latitude),
      longitude: Number(p.longitude),
      timestamp: p.timestamp,
      isEvent: false
    }))
    .filter(p => !isMockOrCorruptCoordinate(p.latitude, p.longitude));

  // 3. Combine and sort chronologically by timestamp
  const combined = [...eventCoords, ...routeCoords].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );

  if (combined.length < 2) {
    return { distance: 0, duration: 0 };
  }

  // 4. Deduplicate points: skip consecutive coordinates within 5 meters of each other (unless they are events)
  const deduped: typeof combined = [];
  for (const pt of combined) {
    if (deduped.length === 0) {
      deduped.push(pt);
    } else {
      const prev = deduped[deduped.length - 1];
      const dist = calculateDistanceMeters(prev.latitude, prev.longitude, pt.latitude, pt.longitude);
      if (dist > 5 || pt.isEvent || prev.isEvent) {
        deduped.push(pt);
      }
    }
  }

  if (deduped.length < 2) {
    return { distance: 0, duration: 0 };
  }

  // 5. GPS Outlier Gate 1: Radius filter from median centroid (drop points > 150 km away)
  const sortedLats = deduped.map(p => p.latitude).sort((a, b) => a - b);
  const sortedLngs = deduped.map(p => p.longitude).sort((a, b) => a - b);
  const medianLat = sortedLats[Math.floor(sortedLats.length / 2)];
  const medianLng = sortedLngs[Math.floor(sortedLngs.length / 2)];

  const radiusFiltered = deduped.filter(p => {
    const distMeters = calculateDistanceMeters(medianLat, medianLng, p.latitude, p.longitude);
    return distMeters <= 150 * 1000;
  });

  if (radiusFiltered.length < 2) {
    return { distance: 0, duration: 0 };
  }

  // 6. GPS Outlier Gate 2: Speed filter (drop hops that imply speed > 150 km/h over distances > 200m)
  const cleanPoints: typeof radiusFiltered = [radiusFiltered[0]];
  for (let i = 1; i < radiusFiltered.length; i++) {
    const prev = cleanPoints[cleanPoints.length - 1];
    const curr = radiusFiltered[i];
    const distMeters = calculateDistanceMeters(prev.latitude, prev.longitude, curr.latitude, curr.longitude);
    const timeDiffSecs = (new Date(curr.timestamp).getTime() - new Date(prev.timestamp).getTime()) / 1000;

    if (timeDiffSecs <= 0) continue;

    const speedKmh = (distMeters / timeDiffSecs) * 3.6;
    if (distMeters > 200 && speedKmh > 150) {
      continue;
    }
    cleanPoints.push(curr);
  }

  if (cleanPoints.length < 2) {
    return { distance: 0, duration: 0 };
  }

  // 7. Calculate cumulative distance & duration from cleaned points
  let totalDist = 0;
  let vehicleDist = 0; // Distance covered at > 12 km/h
  for (let i = 0; i < cleanPoints.length - 1; i++) {
    const distMeters = calculateDistanceMeters(
      cleanPoints[i].latitude, cleanPoints[i].longitude,
      cleanPoints[i + 1].latitude, cleanPoints[i + 1].longitude
    );
    
    const timeDiffSecs = (new Date(cleanPoints[i + 1].timestamp).getTime() - new Date(cleanPoints[i].timestamp).getTime()) / 1000;
    
    totalDist += distMeters;
    
    if (timeDiffSecs > 0) {
      const speedKmh = (distMeters / timeDiffSecs) * 3.6;
      if (speedKmh > 12) {
        vehicleDist += distMeters;
      }
    }
  }

  const startTime = new Date(cleanPoints[0].timestamp).getTime();
  const endTime = new Date(cleanPoints[cleanPoints.length - 1].timestamp).getTime();
  const totalDurationMs = endTime - startTime;
  const durationMins = Math.max(0, Math.floor(totalDurationMs / (1000 * 60)));

  return {
    distance: Number((totalDist / 1000).toFixed(2)),
    duration: durationMins,
    vehicleDistance: Number((vehicleDist / 1000).toFixed(2))
  };
}

export interface RangeStats {
  presentDays: number;
  halfDays: number;
  workedWeekOffDays: number;
  overtimeDays: number;
  compOffs: number;
  earnedLeaves: number;
  sickLeaves: number;
  casualLeaves: number;
  pinkLeaves?: number;
  blueLeaves?: number;
  workFromHomeDays: number;
  absentDays: number;
  weekOffs: number;
  holidays: number;
  floatingHolidays: number;
  totalPayableDays: number;
}

export function calculateStatsForDateRange(statuses: string[], days: Date[]): RangeStats {
  let presentDays = 0;
  let halfDays = 0;
  let workedWeekOffDays = 0;
  let overtimeDays = 0;
  let compOffs = 0;
  let earnedLeaves = 0;
  let sickLeaves = 0;
  let casualLeaves = 0;
  let pinkLeaves = 0;
  let blueLeaves = 0;
  let workFromHomeDays = 0;
  let absentDays = 0;
  let weekOffs = 0;
  let holidays = 0;
  let floatingHolidays = 0;
  let totalPayableDays = 0;

  const resolvePayableValue = (s: string): number => {
    if ((s.includes('RP+') || s.includes('+RP')) && (s.includes('0.5EL') || s.includes('0.5SL') || s.includes('0.5CL') || s.includes('0.5CO') || s.includes('0.5WH') || s.includes('0.5 EL') || s.includes('0.5 CL') || s.includes('0.5 SL'))) {
        return 1.0;
    }
    if (s.includes('LOP') || s === 'LOP') return 0;
    if (s === '1.00+0.00' || s === '1.00' || s === '1.0' || s === '1') return 1.0;
    if (s.includes('+')) return s.split('+').reduce((acc, part) => acc + resolvePayableValue(part.trim()), 0);
    // Working on a Weekly Off (W/P), Holiday (H/P), Blue Leave (B/L/P), or Pink Leave (P/L/P) awards 2.0 payable days
    if (['W/P', 'WP', 'H/P', 'HP', 'BL/P', 'BLP', 'PL/P', 'PLP', 'B/L/P', 'P/L/P'].includes(s)) return 2.0; 
    if (['0.5W/P', '0.5H/P', '0.5BL/P', '0.5PL/P', '0.5B/L/P', '0.5P/L/P'].includes(s)) return 1.5;
    if (['P', 'W/O', 'WO', 'WOP', 'H', 'SL', 'S/L', 'EL', 'E/L', 'CL', 'C/L', 'C/O', 'CO', 'W/H', 'WH', 'BL', 'B/L', 'F/H', 'FH', 'PL', 'P/L', 'ML', 'M/L', 'CC', 'C/C', 'CCL'].includes(s)) return 1.0;
    // Handle half-day leave types explicitly (e.g. '0.5SL', '0.5WH', '0.5EL', '0.5CL', '0.5B/L')
    if (s.startsWith('0.5') && (s.includes('SL') || s.includes('S/L') || s.includes('EL') || s.includes('E/L') || s.includes('CL') || s.includes('C/L') || s.includes('WH') || s.includes('W/H') || s.includes('BL') || s.includes('B/L') || s.includes('PL') || s.includes('P/L') || s.includes('ML') || s.includes('CCL') || s.includes('CO') || s.includes('C/O'))) return 0.5;
    if (s.includes('SL') || s.includes('S/L') || s.includes('EL') || s.includes('E/L') || s.includes('CL') || s.includes('C/L') || s.includes('C/O') || s.includes('CO') || s.includes('BL') || s.includes('B/L') || s.includes('F/H') || s.includes('FH') || s.includes('PL') || s.includes('P/L') || s.includes('ML') || s.includes('M/L') || s.includes('CCL') || s.includes('WH') || s.includes('W/H')) {
        return s.startsWith('0.5') ? 0.5 : 1.0;
    }
    if (['Half Day', '0.5P', '1/2P', '2/4P'].includes(s)) return 0.5;
    if (s === '3/4P' || s === '0.75P') return 0.75;
    if (s === '1/4P' || s === '0.25P') return 0.25;
    if (s.endsWith('P') && !s.includes('LOP')) {
      const numericVal = parseFloat(s.slice(0, -1));
      if (!isNaN(numericVal)) return numericVal;
    }
    if (s.endsWith('RP')) {
      if (s === 'RP') return 0;
      const numericVal = parseFloat(s.slice(0, -2));
      if (!isNaN(numericVal)) return numericVal;
    }
    return 0;
  };

  days.forEach((day) => {
    const s = statuses[day.getDate() - 1] || '-';
    
    // Special handling for RP composite (e.g. 0.75P+0.25RP, 0.5P+0.5RP, 0.99P+0.01RP)
    if (s.includes('+') && s.includes('RP') && (s.includes('0.75P') || s.includes('0.5P') || s.includes('0.25P') || s.includes('P'))) {
      presentDays += 1;
      totalPayableDays += 1;
      return;
    }

    if (s === '1.00+0.00' || s.startsWith('1.00+0.00') || s.startsWith('1.0+0.0')) {
      presentDays += 1;
      totalPayableDays += 1;
      return;
    }

    // Split complex statuses to evaluate parts
    const parts = s.includes('+') ? s.split('+').map(p => p.trim()) : [s];
    
    parts.forEach(part => {
      const isHalf = part.startsWith('0.5') || part === 'Half Day' || part === '1/2P' || part === '2/4P';
      const inc = isHalf ? 0.5 : 1;

      if (part === 'P') presentDays++;
      else if (part === 'W/P' || part === 'WP') {
          presentDays++;
          workedWeekOffDays++;
      }
      else if (part === 'BL/P' || part === 'BLP' || part === 'B/L/P' || part === 'PL/P' || part === 'PLP' || part === 'P/L/P') {
          presentDays++;
          floatingHolidays += inc;
          if (part.includes('PL') || part.includes('P/L')) pinkLeaves += inc;
          if (part.includes('BL') || part.includes('B/L')) blueLeaves += inc;
      }
      else if (part === '0.5BL/P' || part === '0.5B/L/P' || part === '0.5PL/P' || part === '0.5P/L/P') {
          halfDays += 0.5;
          floatingHolidays += 0.5;
          if (part.includes('PL') || part.includes('P/L')) pinkLeaves += 0.5;
          if (part.includes('BL') || part.includes('B/L')) blueLeaves += 0.5;
      }
      else if (part.endsWith('RP') && part !== 'RP') {
          const val = parseFloat(part.slice(0, -2));
          if (!isNaN(val)) presentDays += val;
      }
      else if (part === '3/4P' || part === '0.75P') presentDays += 0.75;
      else if (part === 'Half Day' || part === '0.5P' || part === '1/2P' || part === '2/4P') {
          if (parts.length > 1 && parts.some(p => p.endsWith('RP'))) {
              presentDays += 0.5;
          } else {
              halfDays++;
          }
      }
      else if (part === '1/4P' || part === '0.25P') presentDays += 0.25;
      else if (part.endsWith('P') && !part.includes('LOP') && !part.includes('+') && !part.includes('/')) {
        const val = parseFloat(part.slice(0, -1));
        if (!isNaN(val)) {
          if (val === 0.5 && !parts.some(p => p.endsWith('RP'))) {
            halfDays++;
          } else {
            presentDays += val;
          }
        }
      }
      else if (part === 'A') absentDays++;
      else if (part === 'W/O') weekOffs++;
      else if (part === 'BL' || part === 'B/L' || part === '0.5BL' || part === '0.5B/L' || part.includes('B/L') || (part.includes('BL') && !part.includes('BLW') && !part.includes('BL/P') && !part.includes('BLP'))) {
          blueLeaves += inc;
          floatingHolidays += inc;
      }
      else if (part === 'PL' || part === 'P/L' || part === '0.5PL' || part === '0.5P/L' || part.includes('P/L') || (part.includes('PL') && !part.includes('PL/P') && !part.includes('PLP'))) {
          pinkLeaves += inc;
          floatingHolidays += inc;
      }
      else if (part === 'FH' || part === 'F/H' || part === '0.5FH' || part === '0.5F/H') {
          floatingHolidays += inc;
      }
      else if (part === 'WOP') { weekOffs++; }
      else if (part === 'H') holidays++;
      else if (part === 'H/P' || part === 'HP') { holidays++; presentDays++; }
      else if (part.includes('SL') || part.includes('S/L')) { sickLeaves += inc; }
      else if (part.includes('EL') || part.includes('E/L')) { earnedLeaves += inc; }
      else if (part.includes('CL') || part.includes('C/L')) { casualLeaves += inc; }
      else if (part.includes('C/O') || part.includes('CO')) { compOffs += inc; }
      else if (part.includes('LOP')) absentDays += inc;
      // WFH counts as a paid workday tracked in its own bucket
      else if (part === 'W/H' || part === 'WH' || part.includes('WFH')) { workFromHomeDays += inc; }
    });

    // Payable Days
    totalPayableDays += resolvePayableValue(s);
  });

  // Calculate Overtime Days
  days.forEach((day) => {
    const s = statuses[day.getDate() - 1] || '-';
    if (s.includes('OT')) {
      overtimeDays++;
    }
  });

  return {
    presentDays,
    halfDays,
    workedWeekOffDays,
    overtimeDays,
    compOffs,
    earnedLeaves,
    sickLeaves,
    casualLeaves,
    pinkLeaves,
    blueLeaves,
    workFromHomeDays,
    absentDays,
    weekOffs,
    holidays,
    floatingHolidays,
    totalPayableDays: Number(totalPayableDays.toFixed(2))
  };
}

export interface EarlyDepartureDeduction {
  dateStr: string;
  workedMins: number;
  targetMins: number;
  shortfallMins: number;
  earlyMins: number;
  formattedEarlyDeduction?: string;
  formattedWorked: string;
  correctedWorkedMins: number;
  formattedCorrectedWorked: string;
  punchOutTime: string;
  permissionEndTime: string;
  permissionTimeRange: string;
  poolExhausted?: boolean;
}

/**
 * Formats minutes into human-readable duration:
 * Shows in minutes up to 60 minutes (e.g. 45m, 60m),
 * and in hours/hours+mins after 60 minutes (e.g. 1h 15m, 2h, 2h 20m).
 */
export function formatMinutesToHoursOrMins(mins: number): string {
  const mVal = Math.round(mins);
  if (mVal <= 60) return `${mVal}m`;
  const h = Math.floor(mVal / 60);
  const remM = mVal % 60;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

/**
 * Calculates early departure permission deductions for a list of attendance events.
 * Policy enforces a strict maximum 3-hour (180 mins) monthly pool limit.
 * Early departure duration is deducted from the remaining monthly permission pool up to 3h max.
 * Does NOT artificially inflate or auto-correct physical work hours to 8h: actual worked hours are reflected.
 */
export function getEarlyDepartureDeductions(
  events: AttendanceEvent[],
  targetShiftMins: number = 480,
  approvedPermissionRequests: any[] = [],
  fullLeaveRequests: any[] = [],
  monthPrefix?: string,
  /** Staff-category rules. Home-to-home field days use their own worked hours and full-day target. */
  rules?: any
): EarlyDepartureDeduction[] {
  const earlyDeductions: EarlyDepartureDeduction[] = [];

  // 1. Group events by date (yyyy-MM-dd)
  const eventsByDate: Record<string, AttendanceEvent[]> = {};
  events.forEach(e => {
    try {
      const d = format(parseISO(e.timestamp), 'yyyy-MM-dd');
      if (monthPrefix && !d.startsWith(monthPrefix)) return;
      if (!eventsByDate[d]) eventsByDate[d] = [];
      eventsByDate[d].push(e);
    } catch (err) {
      // ignore invalid timestamps
    }
  });

  // 2. Calculate explicit approved permission minutes already used in this month
  let explicitApprovedMins = 0;
  approvedPermissionRequests.forEach(r => {
    if (monthPrefix && r.startDate && !r.startDate.startsWith(monthPrefix)) return;
    const lType = String(r.leaveType || (r as any).leave_type || '').toLowerCase();
    const isPerm = lType.includes('permission') || lType === 'rp';
    if (!isPerm) return; // Strict policy: Only actual permission requests consume the monthly permission pool

    const status = String(r.status || '').toLowerCase();
    if (status === 'approved' || status === 'correction_made' || status.includes('approved')) {
      const toMins = (t: string) => { if (!t) return 0; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
      if (r.correctionDetails?.punchIn && r.correctionDetails?.punchOut) {
        let p1 = toMins(r.correctionDetails.punchOut) - toMins(r.correctionDetails.punchIn);
        if (p1 < 0) p1 += 24 * 60;
        explicitApprovedMins += Math.max(0, p1);
      } else if (r.correctionDetails?.permissionMinutes) {
        explicitApprovedMins += Number(r.correctionDetails.permissionMinutes);
      }
    }
  });

  // 3. Monthly pool limit is strictly 3 hours (180 minutes)
  const monthlyPoolLimitMins = 180;
  let remainingPoolMins = Math.max(0, monthlyPoolLimitMins - explicitApprovedMins);

  // 4. Sort dates chronologically so deductions apply in true calendar sequence
  const sortedDates = Object.keys(eventsByDate).sort();

  const todayStr = format(new Date(), 'yyyy-MM-dd');

  sortedDates.forEach(dateStr => {
    // POLICY RULE: Early departure shortage strictly evaluates ONLY after midnight (past completed calendar days).
    // Today's active sessions must NEVER trigger early departure auto-deductions during the day.
    if (dateStr >= todayStr) return;

    const dayEvents = eventsByDate[dateStr];
    // Check if there is a punch-out / check-out event for this day
    const hasPunchOut = dayEvents.some(e => {
      const t = (e.type || '').toLowerCase();
      return t.includes('punch-out') || t.includes('punch_out') || t.includes('site-out') || t.includes('site_out') || t.includes('check-out') || t.includes('checkout');
    });
    if (!hasPunchOut) return;

    // Skip if employee has an approved Full Day leave on this date
    const hasFullLeave = fullLeaveRequests.some(r => {
      const status = String(r.status || '').toLowerCase();
      if (status !== 'approved' && status !== 'correction_made' && !status.includes('approved')) return false;
      const lType = String(r.leaveType || (r as any).leave_type || '').toLowerCase();
      if (lType.includes('permission') || lType === 'rp') return false;
      return dateStr >= r.startDate && dateStr <= r.endDate;
    });
    if (hasFullLeave) return;

    // Calculate worked minutes for the day
    let workedMins: number;
    let dayTargetMins = targetShiftMins;
    // Home-to-home field day: worked = X - T - breaks + travel credit, against the home-day full day (8h).
    // The shortfall is covered only if the pool can cover all of it; otherwise the day stays e.g. 0.98P.
    const homeDay = !!rules && isHomeDayActive(rules, new Date(`${dateStr}T12:00:00`));
    if (homeDay) {
      // Shortfall = the larger of: hours short of 8 h, and site time short of 70% of X - T - breaks (or 6 h).
      const hd = calculateFieldHomeDay(dayEvents, [], { allowanceMinutes: rules.homeTravelAllowanceMinutes ?? 90 });
      workedMins = hd.finalWorkedMinutes;
      dayTargetMins = workedMins + gradeHomeDay(hd, rules).shortfallMinutes;
    } else {
      workedMins = Math.round(calculateWorkingHours(dayEvents).workingHours * 60);
    }

    // If worked time is less than target shift (and at least 60 mins worked, and shortage <= 180 mins)
    if (workedMins > 0 && workedMins < dayTargetMins) {
      const grossShortage = dayTargetMins - workedMins;
      if (grossShortage > 0 && grossShortage <= 180) {
        // Calculate approved permission minutes on this date if any
        let approvedMinsOnDate = 0;
        approvedPermissionRequests.forEach(r => {
          if (r.startDate === dateStr) {
            const lType = String(r.leaveType || (r as any).leave_type || '').toLowerCase();
            const isPerm = lType.includes('permission') || lType === 'rp';
            if (!isPerm) return;

            const status = String(r.status || '').toLowerCase();
            if (status === 'approved' || status === 'correction_made' || status.includes('approved')) {
              const toMins = (t: string) => { if (!t) return 0; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
              if (r.correctionDetails?.punchIn && r.correctionDetails?.punchOut) {
                let p1 = toMins(r.correctionDetails.punchOut) - toMins(r.correctionDetails.punchIn);
                if (p1 < 0) p1 += 24 * 60;
                approvedMinsOnDate += Math.max(0, p1);
              } else if (r.correctionDetails?.permissionMinutes) {
                approvedMinsOnDate += Number(r.correctionDetails.permissionMinutes);
              }
            }
          }
        });

        // Net early departure shortfall not covered by an explicit permission request
        const netShortfall = Math.max(0, grossShortage - approvedMinsOnDate);
        if (netShortfall > 0) {
          // Find latest punch-out event timestamp to get exact departure time
          const punchOutEvents = dayEvents.filter(e => {
            const t = (e.type || '').toLowerCase();
            return t.includes('punch-out') || t.includes('punch_out') || t.includes('site-out') || t.includes('site_out') || t.includes('check-out') || t.includes('checkout');
          });

          let punchOutStr = '--:--';
          let endStr = '--:--';
          let timeRangeStr = 'Permission';

          if (punchOutEvents.length > 0) {
            const latestOut = punchOutEvents.reduce((prev, curr) =>
              new Date(curr.timestamp) > new Date(prev.timestamp) ? curr : prev
            );
            const outDate = new Date(latestOut.timestamp);
            punchOutStr = format(outDate, 'HH:mm');

            const endDateObj = new Date(outDate.getTime() + netShortfall * 60 * 1000);
            endStr = format(endDateObj, 'HH:mm');
            timeRangeStr = `${punchOutStr} – ${endStr}`;
          }

          // STRICT 3H (180m) LIMIT ENFORCEMENT:
          // Only deduct what remains of the 3h pool. Once 180m is used, do NOT deduct or auto-correct!
          if (homeDay && remainingPoolMins < netShortfall) return;
          const deductibleMins = Math.min(netShortfall, remainingPoolMins);
          const poolExhausted = remainingPoolMins <= 0;
          remainingPoolMins -= deductibleMins;

          const wH = Math.floor(workedMins / 60);
          const wM = workedMins % 60;

          earlyDeductions.push({
            dateStr,
            workedMins,
            targetMins: dayTargetMins,
            shortfallMins: netShortfall,
            earlyMins: deductibleMins,
            formattedEarlyDeduction: formatMinutesToHoursOrMins(deductibleMins),
            formattedWorked: `${wH}h ${wM}m`,
            correctedWorkedMins: workedMins, // Reflect actual worked hours without auto-correction to 8h
            formattedCorrectedWorked: `${wH}h ${wM}m`,
            punchOutTime: punchOutStr,
            permissionEndTime: endStr,
            permissionTimeRange: timeRangeStr,
            poolExhausted
          });
        }
      }
    }
  });

  return earlyDeductions;
}

export interface ResolvedDayHeader {
  dayNumber: number;
  dayOfWeek: string;
  dayName: string;
  isSunday: boolean;
  isSaturday: boolean;
  isHoliday: boolean;
  isFixed: boolean;
  isRecurring?: boolean;
  holidayName: string;
  dateObj: Date;
}

export function resolveMonthlyDayHeaders(
  monthDays: Date[],
  userHolidaysPool?: any[],
  allConfiguredHolidays?: any[],
  recurringHolidays?: any[],
  holidayPool?: any[]
): ResolvedDayHeader[] {
  let configured = allConfiguredHolidays;
  let recurring = recurringHolidays;
  let pool = holidayPool;

  try {
    const store = useSettingsStore.getState();
    if (!configured || configured.length === 0) {
      configured = [
        ...(store.officeHolidays || []),
        ...(store.fieldHolidays || []),
        ...(store.siteHolidays || []),
      ];
    }
    if (!recurring || recurring.length === 0) {
      recurring = store.recurringHolidays || [];
    }
    if (!pool || pool.length === 0) {
      pool = store.attendance?.office?.holidayPool || [];
    }
  } catch (err) {
    console.warn('[resolveMonthlyDayHeaders] Error accessing settingsStore:', err);
  }

  const activeUserHolidays = userHolidaysPool || [];

  return monthDays.map((d) => {
    const dayNumber = d.getDate();
    const dayOfWeek = format(d, 'EEE');
    const dayName = format(d, 'EEEE');
    const isSunday = d.getDay() === 0;
    const isSaturday = d.getDay() === 6;
    const dateStr = format(d, 'yyyy-MM-dd');
    const mmdd = format(d, 'MM-dd');
    const occurrence = Math.ceil(dayNumber / 7);

    // 1. Fixed statutory public holidays (e.g. 08-15 Independence Day)
    const fixedMatch = FIXED_HOLIDAYS.find(fh => fh.date === mmdd || dateStr.endsWith('-' + fh.date));
    const isFixed = Boolean(fixedMatch);

    // 2. Recurring holiday rules from database (e.g. 3rd Saturday Off)
    const isRecurringOff = (recurring || []).some(rule => {
      const ruleDay = String(rule.day || '').toLowerCase();
      const ruleOcc = Number(rule.occurrence || (rule as any).n || 0);
      return ruleDay === dayName.toLowerCase() && ruleOcc === occurrence;
    });

    // 3. Company configured holidays from admin settings
    const configuredMatch = (configured || []).find(h => {
      const hDate = String(h.date || '').split(' ')[0].split('T')[0];
      return hDate === dateStr || hDate.endsWith('-' + mmdd);
    });
    const isConfigured = Boolean(configuredMatch);

    // 4. User selected floating holidays & company holiday pool
    const matchingUserHolidays = (activeUserHolidays || []).filter(uh => {
      const uhDate = String(uh.holidayDate || uh.holiday_date || uh.date || '').split('T')[0].split(' ')[0];
      return uhDate === dateStr || uhDate.endsWith('-' + mmdd);
    });

    const poolMatch = (pool || []).find((p: any) => {
      const pDate = String(p.date || '').replace(/^-/, '');
      return pDate === mmdd || dateStr.endsWith('-' + pDate);
    });

    const isPoolOrUserHoliday = matchingUserHolidays.length > 0 || Boolean(poolMatch);
    const isHoliday = isFixed || isRecurringOff || isConfigured || isPoolOrUserHoliday;

    let holidayName = '';
    if (fixedMatch && isRecurringOff) {
      holidayName = `${fixedMatch.name} / ${occurrence === 3 ? '3rd' : occurrence + 'th'} ${dayName} Recurring Off`;
    } else if (fixedMatch?.name) {
      holidayName = fixedMatch.name;
    } else if (isRecurringOff) {
      holidayName = `${occurrence === 3 ? '3rd' : occurrence + 'th'} ${dayName} Recurring Off`;
    } else if (matchingUserHolidays.length > 0) {
      const countsByName = new Map<string, number>();
      matchingUserHolidays.forEach(uh => {
        const name = (uh.holidayName || uh.holiday_name || uh.name || '').trim();
        if (name) {
          countsByName.set(name, (countsByName.get(name) || 0) + 1);
        }
      });
      if (countsByName.size > 0) {
        const parts: string[] = [];
        countsByName.forEach((count, name) => {
          parts.push(`${name} (selected by ${count} employee${count > 1 ? 's' : ''})`);
        });
        holidayName = parts.join(' / ');
      } else if (poolMatch?.name) {
        holidayName = poolMatch.name;
      }
    } else if (configuredMatch?.name) {
      holidayName = configuredMatch.name;
    } else if (poolMatch?.name) {
      holidayName = poolMatch.name;
    } else if (isHoliday) {
      holidayName = 'Company Provided Holiday';
    }

    return {
      dayNumber,
      dayOfWeek,
      dayName,
      isSunday,
      isSaturday,
      isHoliday,
      isFixed,
      isRecurring: isRecurringOff,
      holidayName,
      dateObj: d,
    };
  });
}

/**
 * Parse duration string (HH:mm or decimal hours) into total minutes
 */
export const parseDurationToMins = (dStr?: string): number => {
  if (!dStr || dStr === '-' || dStr === '00:00') return 0;
  const parts = dStr.split(':').map(Number);
  if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
    return parts[0] * 60 + parts[1];
  }
  const num = parseFloat(dStr);
  return isNaN(num) ? 0 : Math.round(num * 60);
};

/**
 * Parse daily attendance status into clean primary code and sub-row detail lines.
 * Replicated across HTML preview, Excel matrix export, and CSV download.
 */
export const parseStatusDetails = (rawStatus: string, dayData?: any): { primary: string; detailLines: string[] } => {
  if (!rawStatus || rawStatus === '-') return { primary: '-', detailLines: [] };
  const s = rawStatus.trim();
  
  // 0. Explicit Holiday Present (H/P) or Weekend Present (W/P) — Always show code in first row only, no sub-row text
  if (s === 'H/P' || s === 'HP' || s === '0.5H/P' || s === '0.5HP' || s === '1/2H/P' || s === '0.5 H/P') {
    return { primary: s.includes('0.5') || s.includes('1/2') ? '0.5H/P' : 'H/P', detailLines: [] };
  }
  if (s === 'W/P' || s === 'WP' || s === '0.5W/P' || s === '0.5WP' || s === '1/2W/P' || s === '0.5 W/P') {
    return { primary: s.includes('0.5') || s.includes('1/2') ? '0.5W/P' : 'W/P', detailLines: [] };
  }

  // 1. Pure leave codes & full-day statuses (e.g. WH, C/O, E/L, S/L, C/L, LOP, BL, PL, FH)
  // Must show code in FIRST ROW ONLY. Sub-row (detailLines) is strictly empty.
  if (s === 'WH' || s === 'W/H' || s === '1.00+0.00 WH' || s === '1.00+0.00 W/H' || s === '1.00+0.00WH') {
    return { primary: 'WH', detailLines: [] };
  }
  if (s === 'CO' || s === 'C/O' || s === '1.00+0.00 CO' || s === '1.00+0.00 C/O' || s === '1.00+0.00CO' || s === '1.00+0.00C/O') {
    return { primary: 'C/O', detailLines: [] };
  }
  if (s === 'EL' || s === 'E/L' || s === '1.00+0.00 EL' || s === '1.00+0.00 E/L' || s === '1.00+0.00EL' || s === '1.00+0.00E/L') {
    return { primary: 'E/L', detailLines: [] };
  }
  if (s === 'SL' || s === 'S/L' || s === '1.00+0.00 SL' || s === '1.00+0.00 S/L' || s === '1.00+0.00SL' || s === '1.00+0.00S/L') {
    return { primary: 'S/L', detailLines: [] };
  }
  if (s === 'CL' || s === 'C/L' || s === '1.00+0.00 CL' || s === '1.00+0.00 C/L' || s === '1.00+0.00CL' || s === '1.00+0.00C/L') {
    return { primary: 'C/L', detailLines: [] };
  }
  if (s === 'LOP' || s === '1.00+0.00 LOP' || s === '1.00+0.00LOP') {
    return { primary: 'LOP', detailLines: [] };
  }
  if (s === 'BL' || s === 'B/L' || s === '1.00+0.00 BL' || s === '1.00+0.00 B/L' || s === '1.00+0.00BL' || s === '1.00+0.00B/L') {
    return { primary: 'B/L', detailLines: [] };
  }
  if (s === 'BL/P' || s === 'B/L/P') {
    return { primary: 'B/L/P', detailLines: [] };
  }
  if (s === 'PL' || s === 'P/L' || s === '1.00+0.00 PL' || s === '1.00+0.00 P/L' || s === '1.00+0.00PL' || s === '1.00+0.00P/L') {
    return { primary: 'P/L', detailLines: [] };
  }
  if (s === 'PL/P' || s === 'P/L/P') {
    return { primary: 'P/L/P', detailLines: [] };
  }
  if (s === 'FH' || s === 'F/H' || s === '1.00+0.00 FH' || s === '1.00+0.00 F/H' || s === '1.00+0.00FH') {
    return { primary: 'C/O', detailLines: [] };
  }

  // 2. Check if dayData indicates an approved leave or WFH (takes priority over raw punch statuses)
  if (dayData) {
    const lType = String(dayData.leaveType || dayData.leave_type || dayData.type || '').toLowerCase();
    const isHalf = dayData.dayOption === 'half' || dayData.day_option === 'half';
    if (lType.includes('work from home') || lType === 'wfh' || lType === 'w/h') {
      return isHalf ? { primary: '0.5P', detailLines: ['0.5P+0.5WH'] } : { primary: 'WH', detailLines: [] };
    }
    if (lType.includes('comp') || lType === 'c/o' || lType === 'co') {
      return isHalf ? { primary: '0.5P', detailLines: ['0.5P+0.5CO'] } : { primary: 'C/O', detailLines: [] };
    }
    if (lType.includes('earned') || lType === 'e/l' || lType === 'el') {
      return isHalf ? { primary: '0.5P', detailLines: ['0.5P+0.5EL'] } : { primary: 'E/L', detailLines: [] };
    }
    if (lType.includes('sick') || lType === 's/l' || lType === 'sl') {
      return isHalf ? { primary: '0.5P', detailLines: ['0.5P+0.5SL'] } : { primary: 'S/L', detailLines: [] };
    }
    if (lType.includes('casual') || lType === 'c/l' || lType === 'cl') {
      return isHalf ? { primary: '0.5P', detailLines: ['0.5P+0.5CL'] } : { primary: 'C/L', detailLines: [] };
    }
    if (lType.includes('loss of pay') || lType.includes('lop')) {
      return isHalf ? { primary: '0.5P', detailLines: ['0.5P+0.5LOP'] } : { primary: 'LOP', detailLines: [] };
    }
    if (lType.includes('floating') || lType.includes('f/h') || lType === 'fh') {
      return isHalf ? { primary: '0.5P', detailLines: ['0.5P+0.5FH'] } : { primary: 'C/O', detailLines: [] };
    }
    if (lType.includes('blue leave') || lType === 'blue' || lType === 'bl' || lType === 'b/l') {
      return isHalf ? { primary: '0.5P', detailLines: ['0.5P+0.5B/L'] } : { primary: 'B/L', detailLines: [] };
    }
    if (lType.includes('pink leave') || lType === 'pink' || lType === 'pl' || lType === 'p/l') {
      return isHalf ? { primary: '0.5P', detailLines: ['0.5P+0.5P/L'] } : { primary: 'P/L', detailLines: [] };
    }
  }

  // 3. Combined status formats (e.g. 0.75P+0.25RP, 0.99P+0.01RP, 0.5P+0.5EL, 1.00+0.00)
  if (s.includes('+')) {
    const parts = s.split('+').map(p => p.trim());
    const left = parts[0];
    const right = parts[1] || '';
    
    // Full day 1.00+0.00 variants show notation in first row, blank below
    if (left === '1.00' || left === '1.00P' || left === '1.0') {
      if (right.includes('WH') || right.includes('W/H')) return { primary: 'WH', detailLines: [] };
      if (right.includes('CO') || right.includes('C/O')) return { primary: 'C/O', detailLines: [] };
      if (right.includes('EL') || right.includes('E/L')) return { primary: 'E/L', detailLines: [] };
      if (right.includes('SL') || right.includes('S/L')) return { primary: 'S/L', detailLines: [] };
      if (right.includes('CL') || right.includes('C/L')) return { primary: 'C/L', detailLines: [] };
      if (right.includes('LOP')) return { primary: 'LOP', detailLines: [] };
      if (right.includes('BL') || right.includes('B/L')) return { primary: 'B/L', detailLines: [] };
      if (right.includes('PL') || right.includes('P/L')) return { primary: 'P/L', detailLines: [] };
      if (right.includes('FH') || right.includes('F/H')) return { primary: 'C/O', detailLines: [] };
      if (right === '0.00' || right === '0' || right === '') return { primary: 'P', detailLines: [] };
    }

    // Actual Break-up cases:
    // (A) Auto-checkout / Permission: 0.99P+0.01RP, 0.75P+0.25RP
    if (right.includes('RP')) {
      return { primary: 'P', detailLines: [s] };
    }
    // (B) Correction: 0.85P+0.15RC
    if (right.includes('RC')) {
      return { primary: 'P', detailLines: [s] };
    }
    // (C) Half day work + half day leave: 0.5P+0.5EL, 0.5P+0.5WH, etc.
    if (left.startsWith('0.5') || left.includes('0.5')) {
      let cleanRight = right;
      if (right.includes('EL') || right.includes('E/L')) cleanRight = '0.5EL';
      else if (right.includes('SL') || right.includes('S/L')) cleanRight = '0.5SL';
      else if (right.includes('CL') || right.includes('C/L')) cleanRight = '0.5CL';
      else if (right.includes('CO') || right.includes('C/O')) cleanRight = '0.5CO';
      else if (right.includes('WH') || right.includes('W/H')) cleanRight = '0.5WH';
      else if (right.includes('LOP')) cleanRight = '0.5LOP';
      return { primary: '0.5P', detailLines: [`0.5P+${cleanRight}`] };
    }

    return { primary: 'P', detailLines: [s] };
  }

  // 4. Half day leave shortcuts
  if (s === '0.5EL' || s === '0.5E/L' || s === '0.5P+0.5EL' || s === '0.5P+0.5E/L' || s === '0.5P+0.5P EL' || s === '0.5P+0.5P E/L') {
    return { primary: '0.5P', detailLines: ['0.5P+0.5EL'] };
  }
  if (s === '0.5SL' || s === '0.5S/L' || s === '0.5P+0.5SL' || s === '0.5P+0.5S/L' || s === '0.5P+0.5P SL' || s === '0.5P+0.5P S/L') {
    return { primary: '0.5P', detailLines: ['0.5P+0.5SL'] };
  }
  if (s === '0.5CL' || s === '0.5C/L' || s === '0.5P+0.5CL' || s === '0.5P+0.5C/L' || s === '0.5P+0.5P CL' || s === '0.5P+0.5P C/L') {
    return { primary: '0.5P', detailLines: ['0.5P+0.5CL'] };
  }
  if (s === '0.5CO' || s === '0.5C/O' || s === '0.5P+0.5CO' || s === '0.5P+0.5C/O' || s === '0.5P+0.5P CO' || s === '0.5P+0.5P C/O') {
    return { primary: '0.5P', detailLines: ['0.5P+0.5CO'] };
  }
  if (s === '0.5WH' || s === '0.5W/H' || s === '0.5P+0.5WH' || s === '0.5P+0.5P WH' || s === '0.5P+0.5PWH') {
    return { primary: '0.5P', detailLines: ['0.5P+0.5WH'] };
  }
  if (s === '0.5LOP' || s === '0.5 LOP' || s === '0.5P+0.5LOP' || s === '0.5P+0.5 LOP' || s === '0.5P+0.5P LOP') {
    return { primary: '0.5P', detailLines: ['0.5P+0.5LOP'] };
  }
  if (s === '0.5FH' || s === '0.5F/H' || s === '0.5BL' || s === '0.5P+0.5FH' || s === '0.5P+0.5F/H' || s === '0.5P+0.5P FH' || s === '0.5P+0.5P F/H') {
    return { primary: '0.5P', detailLines: ['0.5P+0.5FH'] };
  }

  // 5. Check if day had AI auto checkout — calculate exact physical duration fraction
  if (dayData?.isAutoCheckout) {
    const workedMins = parseDurationToMins(dayData.netWorkedHours || dayData.grossDuration);
    const shiftMins = 480;
    if (workedMins >= shiftMins) {
      return {
        primary: 'P',
        detailLines: []
      };
    }
    const pFrac = Math.max(0, Math.round((workedMins / shiftMins) * 100) / 100);
    const rpFrac = Math.max(0.01, Math.round((1.0 - pFrac) * 100) / 100);
    return {
      primary: 'P',
      detailLines: [`${pFrac.toFixed(2)}P+${rpFrac.toFixed(2)}RP`]
    };
  }

  // 6. Check if day had punch correction (RC)
  if (dayData?.isManual || dayData?.hasCorrection) {
    const workedMins = parseDurationToMins(dayData.netWorkedHours || dayData.grossDuration);
    const shiftMins = 480;
    const pFrac = Math.min(0.99, Math.round((workedMins / shiftMins) * 100) / 100);
    const corrFrac = Math.max(0.01, Math.round((1.0 - pFrac) * 100) / 100);
    return {
      primary: 'P',
      detailLines: [`${pFrac.toFixed(2)}P+${corrFrac.toFixed(2)}RC`]
    };
  }

  if (s === '0.5P' || s === '1/2P' || s === '0.5' || s === 'Half Day') {
    return { primary: '0.5P', detailLines: [] };
  }
  if (s === '0.75P' || s === '3/4P') {
    return { primary: '0.75P', detailLines: [] };
  }
  if (s === '0.25P' || s === '1/4P') {
    return { primary: '0.25P', detailLines: [] };
  }
  if (s === 'RP') {
    const workedMins = parseDurationToMins(dayData?.netWorkedHours || dayData?.grossDuration);
    const shiftMins = 480;
    if (workedMins > 0 && workedMins < shiftMins) {
      const pFrac = Math.max(0.01, Math.round((workedMins / shiftMins) * 100) / 100);
      const rpFrac = Math.max(0.01, Math.round((1.0 - pFrac) * 100) / 100);
      return { primary: 'P', detailLines: [`${pFrac.toFixed(2)}P+${rpFrac.toFixed(2)}RP`] };
    }
    return { primary: 'P', detailLines: ['RP'] };
  }
  if (s === 'RC') {
    const workedMins = parseDurationToMins(dayData?.netWorkedHours || dayData?.grossDuration);
    const shiftMins = 480;
    if (workedMins > 0 && workedMins < shiftMins) {
      const pFrac = Math.max(0.01, Math.round((workedMins / shiftMins) * 100) / 100);
      const rcFrac = Math.max(0.01, Math.round((1.0 - pFrac) * 100) / 100);
      return { primary: 'P', detailLines: [`${pFrac.toFixed(2)}P+${rcFrac.toFixed(2)}RC`] };
    }
    return { primary: 'P', detailLines: ['RC'] };
  }
  
  // Standard regular full day 'P', 'W/O', 'H', 'A', etc. remain clean without sub-row detail text
  return { primary: s, detailLines: [] };
};

// Force Vite HMR

/**
 * Formats department/role string for display (e.g. 'field_officer' -> 'Field Officer', 'operation_manager' -> 'Operation Manager')
 */
export function formatDepartment(dept?: string): string {
  if (!dept || dept === '-' || dept.trim() === '') return 'Staff';
  return dept
    .replace(/[_-]+/g, ' ')
    .trim()
    .split(' ')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

/**
 * Home-to-home field days short of the full day (8h) whose shortfall the monthly 3h permission pool can
 * cover in full, as auto-approved permission (RP) entries, so the day shows e.g. 0.98P+0.02RP (a full day).
 * Uses the same pool sequence as the monthly report (getEarlyDepartureDeductions).
 */
export function homeDayAutoPermissionLeaves(
  events: AttendanceEvent[],
  leaves: any[],
  rules: any,
  userId: string
): any[] {
  if (!rules?.enableHomeToHomeDay || !events.length) return [];
  const months = new Set<string>();
  events.forEach(e => { try { months.add(format(parseISO(e.timestamp), 'yyyy-MM')); } catch { /* skip */ } });
  const target = ((rules.minimumHoursFullDay && rules.minimumHoursFullDay <= 6) ? rules.minimumHoursFullDay : 6) * 60;
  const out: any[] = [];
  months.forEach(m => {
    for (const ed of getEarlyDepartureDeductions(events, target, leaves, leaves, m, rules)) {
      if (ed.earlyMins <= 0 || !isHomeDayActive(rules, new Date(`${ed.dateStr}T12:00:00`))) continue;
      out.push({
        id: `early-dep-${ed.dateStr}-${userId}`,
        userId, user_id: userId,
        leaveType: 'Request for Permission (RP)',
        startDate: ed.dateStr, endDate: ed.dateStr,
        dayOption: 'part', status: 'approved', isAutoDeducted: true,
        correctionDetails: {
          punchIn: ed.punchOutTime, punchOut: ed.permissionEndTime, permissionMinutes: ed.earlyMins,
          reason: `Short of the full day by ${ed.formattedEarlyDeduction}, deducted from the monthly permission pool.`,
        },
      });
    }
  });
  return out;
}
