import {
  format,
  getDaysInMonth,
  startOfMonth,
  endOfMonth,
  isAfter,
  isSameDay,
  isWithinInterval,
  endOfDay,
  startOfWeek,
  subDays,
  isBefore,
  addDays,
  startOfToday,
  startOfDay,
} from 'date-fns';
import {
  processDailyEvents,
  evaluateAttendanceStatus,
  getStaffCategory,
  calculateDailyPathTravelKm,
  getEarlyDepartureDeductions,
  hasApprovedHolidayWork,
} from './attendanceCalculations';
import { getFieldStaffStatus, type FieldStatusFinal } from './fieldStaffTracking';
import { FIXED_HOLIDAYS } from './constants';
import { buildAttendanceDayKeyByEventId } from './attendanceDayGrouping';
import { detectShift, detectAllShiftsWorked } from './shiftDetection';
import { resolveShift } from './siteRuleResolver';
import type {
  AttendanceEvent,
  User,
  UserHoliday,
  Holiday,
  RoutePoint,
} from '../types';

export const parsePermissionDurationFromReason = (reason: string): number => {
  if (!reason) return 0;
  const text = reason.toLowerCase();
  
  // Try matching HH:MM format like "0:37", "1:30", "01:15"
  const timeFormatMatch = text.match(/(\d{1,2}):(\d{2})/);
  if (timeFormatMatch) {
    const hrs = parseInt(timeFormatMatch[1], 10);
    const mins = parseInt(timeFormatMatch[2], 10);
    return hrs * 60 + mins;
  }

  // Try matching formats like "1hr 15 mints", "1 hour 15 mins", "1h 15m", "1 hr 15 mins", "1 hour 15 minutes"
  const hrMinRegex = /(\d+)\s*(?:hr|hour|h)s?\s*(\d+)\s*(?:mint|min|m)/;
  const hrMinMatch = text.match(hrMinRegex);
  if (hrMinMatch) {
    const hrs = parseInt(hrMinMatch[1], 10);
    const mins = parseInt(hrMinMatch[2], 10);
    return hrs * 60 + mins;
  }

  // Try matching only hours: "1.5 hours", "2 hours", "1hr", "1 hour", "1h"
  const hrRegex = /(\d+(?:\.\d+)?)\s*(?:hr|hour|h)/;
  const hrMatch = text.match(hrRegex);
  if (hrMatch) {
    return parseFloat(hrMatch[1]) * 60;
  }

  // Try matching only minutes: "15mints", "30 mintes", "37 minutes", "15m"
  const minRegex = /(\d+)\s*(?:mint|min|m)/;
  const minMatch = text.match(minRegex);
  if (minMatch) {
    return parseInt(minMatch[1], 10);
  }

  return 0;
};

export interface DailyData {
  date: number;
  status: string;
  inTime: string;
  outTime: string;
  grossDuration: string;
  breakIn: string;
  breakOut: string;
  breakDuration: string;
  netWorkedHours: string;
  ot: string;
  shortfall: string;
  shift: string;
  permDuration?: string;
  travelDistance?: number;
  travelDuration?: number;
  isAutoCheckout?: boolean;
  totalSteps?: number;
  leaveType?: string;
  dayOption?: string;
}

export interface EmployeeMonthlyData {
  employeeId: string;
  employeeName: string;
  userName?: string;
  role?: string;
  gender?: string;
  email?: string;
  phone?: string;
  statuses: string[];
  totalGrossWorkDuration: number;
  totalNetWorkDuration: number;
  totalBreakDuration: number;
  totalOT: number;
  totalTravelDistance?: number;
  totalTravelDuration?: number;
  totalSteps?: number;
  presentDays: number;
  absentDays: number;
  weekOffs: number;
  holidays: number;
  holidayPresents: number;
  weekendPresents: number;
  halfDays: number;
  threeQuarterDays: number;
  quarterDays: number;
  sickLeaves: number;
  earnedLeaves: number;
  casualLeaves: number;
  floatingHolidays: number;
  blueLeaves?: number;
  pinkLeaves?: number;
  compOffs: number;
  lossOfPays: number;
  workFromHomeDays: number;
  totalPayableDays: number;
  averageWorkingHrs: number;
  totalDurationPlusOT: number;
  shiftCounts: { [key: string]: number };
  dailyData: DailyData[];
  present: number;
  absent: number;
  weeklyOff: number;
  leaves: number;
  lossOfPay: number;
  overtimeDays: number;
}

export function resolveUserRules(
  user: User,
  resolvedRole: string | undefined,
  attendance: any,
  scopedSettings: any[],
  liveAttendance?: any
) {
  const combinedSettings = liveAttendance ? {
    ...liveAttendance,
    ...attendance,
    missedCheckoutConfig: {
      ...liveAttendance?.missedCheckoutConfig,
      ...liveAttendance?.missed_checkout_config,
      ...attendance?.missedCheckoutConfig,
      roleMapping: {
        office: [
          ...(liveAttendance?.missedCheckoutConfig?.roleMapping?.office || []),
          ...(liveAttendance?.missed_checkout_config?.role_mapping?.office || []),
          ...(attendance?.missedCheckoutConfig?.roleMapping?.office || [])
        ],
        field: [
          ...(liveAttendance?.missedCheckoutConfig?.roleMapping?.field || []),
          ...(liveAttendance?.missed_checkout_config?.role_mapping?.field || []),
          ...(attendance?.missedCheckoutConfig?.roleMapping?.field || [])
        ],
        site: [
          ...(liveAttendance?.missedCheckoutConfig?.roleMapping?.site || []),
          ...(liveAttendance?.missed_checkout_config?.role_mapping?.site || []),
          ...(attendance?.missedCheckoutConfig?.roleMapping?.site || [])
        ]
      }
    }
  } : attendance;

  const userCategory = getStaffCategory(resolvedRole || user.role, user.societyId || user.organizationId, combinedSettings);
  
  const entitySetting = (scopedSettings || []).find(s => s.scope_type === 'entity' && s.scope_id === user.organizationId);
  if (entitySetting) return entitySetting.settings[userCategory] || attendance?.[userCategory] || {};

  const companySetting = (scopedSettings || []).find(s => s.scope_type === 'company' && s.scope_id === user.societyId);
  if (companySetting) return companySetting.settings[userCategory] || attendance?.[userCategory] || {};

  return attendance?.[userCategory] || {};
}

export function processEmployeeMonth(
  user: User, 
  events: AttendanceEvent[], 
  userLeaves: any[], 
  userHolidays: any[], 
  year: number, 
  month: number, 
  passedOfficeHolidays: any[],
  passedFieldHolidays: any[],
  passedSiteHolidays: any[],
  passedRecurringHolidays: any[],
  allLeaves: any[] = [], 
  resolvedRole: string | undefined,
  routePoints: RoutePoint[] = [],
  versionedUserRules: any | null = null,
  attendance: any = null,
  scopedSettings: any[] = []
): EmployeeMonthlyData {
  const monthStart = new Date(year, month - 1, 1);
  const monthEnd = endOfMonth(monthStart);
  const today = startOfToday();
  const effectiveEnd = isAfter(monthEnd, today) ? today : monthEnd;
  const daysInPeriod = effectiveEnd.getDate();
  const dailyData: DailyData[] = [];
  
  let totalGrossWorkDuration = 0, totalNetWorkDuration = 0, totalBreakDuration = 0, totalOT = 0, totalTravelDistance = 0, totalTravelDuration = 0, totalSteps = 0;
  let presentDays = 0, absentDays = 0, halfDays = 0, threeQuarterDays = 0, quarterDays = 0, holidaysCount = 0;
  let leavesCount = 0, floatingHolidays = 0, blueLeaves = 0, pinkLeaves = 0, lossOfPay = 0, holidayPresents = 0, weekendPresents = 0;
  let sickLeaves = 0, earnedLeaves = 0, casualLeaves = 0, compOffs = 0, workFromHomeDays = 0, weekOffs = 0, totalPayableDays = 0, overtimeDays = 0;
  
  const combinedSettings = attendance ? {
    ...attendance,
    ...versionedUserRules,
    missedCheckoutConfig: {
      ...attendance?.missedCheckoutConfig,
      ...attendance?.missed_checkout_config,
      ...versionedUserRules?.missedCheckoutConfig,
      roleMapping: {
        office: [
          ...(attendance?.missedCheckoutConfig?.roleMapping?.office || []),
          ...(attendance?.missed_checkout_config?.role_mapping?.office || []),
          ...(versionedUserRules?.missedCheckoutConfig?.roleMapping?.office || [])
        ],
        field: [
          ...(attendance?.missedCheckoutConfig?.roleMapping?.field || []),
          ...(attendance?.missed_checkout_config?.role_mapping?.field || []),
          ...(versionedUserRules?.missedCheckoutConfig?.roleMapping?.field || [])
        ],
        site: [
          ...(attendance?.missedCheckoutConfig?.roleMapping?.site || []),
          ...(attendance?.missed_checkout_config?.role_mapping?.site || []),
          ...(versionedUserRules?.missedCheckoutConfig?.roleMapping?.site || [])
        ]
      }
    }
  } : (versionedUserRules || attendance);

  const rules = resolveUserRules(user, resolvedRole, versionedUserRules || attendance, scopedSettings, attendance);
  const category = getStaffCategory(resolvedRole || user.role, user.societyId || user.organizationId, combinedSettings);
  const threshold = (rules as any)?.weekendPresentThreshold ?? 3;

  // Ensure we use the best available holiday lists
  const activeOfficeHolidays = passedOfficeHolidays || [];
  const activeFieldHolidays = passedFieldHolidays || [];
  const activeSiteHolidays = passedSiteHolidays || [];
  const activeRecurringHolidays = passedRecurringHolidays || [];

  const bufferStart = subDays(monthStart, 15);
  
  let daysPresentInCurrentWeek = 0;
  let daysActiveInCurrentWeek = 0;
  let daysPresentInPreviousWeek = 0;

  let checkDate = startOfWeek(subDays(monthStart, 15), { weekStartsOn: 1 });
  while (isBefore(checkDate, monthStart)) {
      if (checkDate.getDay() === 1) {
          daysPresentInPreviousWeek = daysActiveInCurrentWeek;
          daysPresentInCurrentWeek = 0;
          daysActiveInCurrentWeek = 0;
      }

      const dateStrStr = format(checkDate, 'yyyy-MM-dd');
      const checkDayName = format(checkDate, 'EEEE');
      
      const isConfiguredHolidayCheck = (category === 'field' ? (rules?.fieldHolidays || []) : (rules?.officeHolidays || [])).some((h: any) => {
          const hVal = String(h.date).split(' ')[0].split('T')[0];
          return hVal === dateStrStr;
      }) || FIXED_HOLIDAYS.some(fh => dateStrStr.endsWith('-' + fh.date));

      const isPoolHolidayCheck = (userHolidays || []).some((uh: any) => {
          const uhUserId = String(uh.userId || uh.user_id || '').trim().toLowerCase();
          const targetUserId = String(user.id).trim().toLowerCase();
          if (uhUserId !== targetUserId) return false;
          const uhDateRaw = String(uh.holidayDate || uh.holiday_date || '').trim();
          return uhDateRaw.includes(dateStrStr);
      });

      const isRecurringCheck = (activeRecurringHolidays || []).some(rule => {
          const ruleDay = String(rule.day || '').toLowerCase();
          if (!rule || ruleDay !== checkDayName.toLowerCase()) return false;
          const occurrence = Math.ceil(checkDate.getDate() / 7);
          const ruleOccurrence = Number(rule.occurrence || rule.n || 0);
          const ruleType = rule.roleType || rule.type || 'office';
          
          if (ruleDay === 'saturday' && ruleOccurrence === 3) {
              const userRoleLower = (user.role || '').toLowerCase();
              if (userRoleLower !== 'admin' && (user.gender || '').toLowerCase() !== 'male') return false;
          } else {
              if (ruleType !== category) return false;
          }

          const months = rules?.floatingHolidayMonths || (rules as any)?.floating_holiday_months || [];
          if (months.length > 0 && !months.includes(checkDate.getMonth())) return false;
          
          return ruleOccurrence === occurrence;
      });

      const isHolidayCheck = isConfiguredHolidayCheck || isPoolHolidayCheck || isRecurringCheck;
      const hasApprovedLeaveCheck = allLeaves.some(l => {
          if (String(l.userId) !== String(user.id)) return false;
          if (!l.startDate || !l.endDate) return false;
          try {
              return isWithinInterval(checkDate, { start: startOfDay(new Date(l.startDate)), end: endOfDay(new Date(l.endDate)) }) &&
              !['loss of pay', 'loss-of-pay', 'lop'].includes((l.leaveType || '').toLowerCase());
          } catch (e) {
              return false;
          }
      });
      const hasActivityCheck = events.some(e => e.timestamp.startsWith(dateStrStr));

      if (hasActivityCheck || hasApprovedLeaveCheck || isHolidayCheck) {
          daysActiveInCurrentWeek++;
          const isWfh = allLeaves.some(l => {
              if (String(l.userId) !== String(user.id)) return false;
              if (!l.startDate || !l.endDate) return false;
              try {
                  const type = (l.leaveType || '').toLowerCase();
                  return isWithinInterval(checkDate, { start: startOfDay(new Date(l.startDate)), end: endOfDay(new Date(l.endDate)) }) &&
                  (type.includes('work from home') || type === 'wfh' || type === 'w/h');
              } catch (e) {
                  return false;
              }
          });
          if (hasActivityCheck || isWfh) {
              daysPresentInCurrentWeek++;
          }
      }
      checkDate = addDays(checkDate, 1);
  }
  
  const shiftCounts: { [key: string]: number } = {};
  const formatTime = (hrs: number) => {
      const totalMinutes = Math.round(hrs * 60);
      const h = Math.floor(totalMinutes / 60), m = totalMinutes % 60;
      return `${h}:${String(m).padStart(2, '0')}`;
  };

  const resolvePayableValue = (s: string): number => {
    // Special handling for RP combined with half-day leaves (user specifically requested RP+0.5EL = full day pay)
    if ((s.includes('RP+') || s.includes('+RP')) && (s.includes('0.5EL') || s.includes('0.5SL') || s.includes('0.5CL') || s.includes('0.5CO') || s.includes('0.5WH'))) {
        return 1.0;
    }

    if (s.includes('LOP') || s === 'LOP') return 0;
    if (s === '1.00+0.00' || s === '1.00' || s === '1.0' || s === '1') return 1.0;
    if (s.includes('+')) return s.split('+').reduce((acc, part) => acc + resolvePayableValue(part.trim()), 0);
    const isFieldUser = category === 'field' || String(user.role || (user as any).roleId || '').toLowerCase().includes('field');
    if (['W/P', 'WP', 'H/P', 'HP', 'BL/P', 'BLP', 'PL/P', 'PLP', 'B/L/P', 'P/L/P'].includes(s)) {
        if (isFieldUser && (s === 'H/P' || s === 'HP' || s === 'W/P' || s === 'WP')) {
            return 1.0;
        }
        return 2.0; 
    }
    if (['0.5W/P', '0.5H/P', '0.5BL/P', '0.5PL/P', '0.5B/L/P', '0.5P/L/P'].includes(s)) {
        if (isFieldUser && (s.includes('H/P') || s.includes('HP') || s.includes('W/P') || s.includes('WP'))) {
            return 1.0;
        }
        return 1.5;
    }
    if (['P', 'W/O', 'WO', 'WOP', 'H', 'SL', 'S/L', 'EL', 'E/L', 'CL', 'C/L', 'C/O', 'CO', 'W/H', 'WH', 'BL', 'B/L', 'F/H', 'FH', 'PL', 'P/L', 'ML', 'M/L', 'CC', 'C/C', 'CCL'].includes(s)) return 1;
    // Handle half-day leave types (e.g. '0.5SL', '0.5WH', '0.5EL', '0.5CL', '0.5B/L')
    if (s.startsWith('0.5') && (s.includes('SL') || s.includes('S/L') || s.includes('EL') || s.includes('E/L') || s.includes('CL') || s.includes('C/L') || s.includes('WH') || s.includes('W/H') || s.includes('BL') || s.includes('B/L') || s.includes('PL') || s.includes('P/L') || s.includes('ML') || s.includes('CCL') || s.includes('CO') || s.includes('C/O'))) return 0.5;
    if (s.includes('SL') || s.includes('S/L') || s.includes('EL') || s.includes('E/L') || s.includes('CL') || s.includes('C/L') || s.includes('C/O') || s.includes('CO') || s.includes('BL') || s.includes('B/L') || s.includes('F/H') || s.includes('FH') || s.includes('PL') || s.includes('P/L') || s.includes('ML') || s.includes('M/L') || s.includes('CCL') || s.includes('WH') || s.includes('W/H')) {
        return s.startsWith('0.5') ? 0.5 : 1;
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

  const updateCounters = (s: string) => {
    if (s.includes('+')) {
        // Special case: RP combined with a half-day leave. Since RP+0.5EL means they worked 0.5P but we replaced it with RP,
        // we must manually increment halfDays to account for the physical work.
        if ((s.includes('RP+') || s.includes('+RP')) && (s.includes('0.5EL') || s.includes('0.5SL') || s.includes('0.5CL') || s.includes('0.5CO') || s.includes('0.5WH'))) {
            halfDays++;
        } else if (s.includes('RP') && (s.includes('0.75P') || s.includes('0.5P') || s.includes('0.25P') || s.includes('P'))) {
            // Count full present day for composite work + permission day (0.75P+0.25RP, 0.5P+0.5RP, 0.99P+0.01RP)
            presentDays++;
            return;
        } else if (s === '1.00+0.00' || s.startsWith('1.00+0.00') || s.startsWith('1.0+0.0')) {
            presentDays++;
            return;
        }
        s.split('+').forEach(part => updateCounters(part.trim()));
        return;
    }

    const isHalf = s.startsWith('0.5') || s === 'Half Day' || s === '1/2P' || s === '2/4P';
    const inc = isHalf ? 0.5 : 1;

    if (s === 'P') presentDays++;
    else if (s === 'W/P' || s === 'WP' || s === 'BL/P' || s === 'BLP' || s === 'B/L/P' || s === 'PL/P' || s === 'PLP' || s === 'P/L/P') {
        presentDays++;
        if (s === 'W/P' || s === 'WP') {
            weekOffs++;
            weekendPresents++;
        } else {
            floatingHolidays += inc;
            if (s.includes('BL') || s.includes('B/L')) blueLeaves += inc;
            if (s.includes('PL') || s.includes('P/L')) pinkLeaves += inc;
        }
    }
    else if (s === '0.5W/P' || s === '0.5BL/P' || s === '0.5PL/P' || s === '0.5B/L/P' || s === '0.5P/L/P') {
        halfDays += 0.5;
        if (s === '0.5W/P') {
            weekOffs++;
            weekendPresents += 0.5;
        } else {
            floatingHolidays += 0.5;
            if (s.includes('BL') || s.includes('B/L')) blueLeaves += 0.5;
            if (s.includes('PL') || s.includes('P/L')) pinkLeaves += 0.5;
        }
    }
    else if (s === '3/4P' || s === '0.75P') threeQuarterDays++;
    else if (s === 'Half Day' || s === '0.5P' || s === '1/2P' || s === '2/4P') halfDays++;
    else if (s === '1/4P' || s === '0.25P') quarterDays++;
    else if (s.endsWith('P') && !s.includes('LOP') && !s.includes('+') && !s.includes('/')) {
      const val = parseFloat(s.slice(0, -1));
      if (!isNaN(val)) {
        if (val >= 1.0) presentDays++;
        else if (val >= 0.75) threeQuarterDays++;
        else if (val >= 0.5) halfDays++;
        else if (val >= 0.25) quarterDays++;
        else if (val > 0) quarterDays++;
        else absentDays++;
      }
    }
    else if (s === 'A') absentDays++;
    else if (s === 'W/O') weekOffs++;
    else if (s === 'BL' || s === 'B/L' || s === '0.5BL' || s === '0.5B/L') { blueLeaves += inc; floatingHolidays += inc; leavesCount += inc; }
    else if (s === 'PL' || s === 'P/L' || s === '0.5PL' || s === '0.5P/L') { pinkLeaves += inc; floatingHolidays += inc; leavesCount += inc; }
    else if (s === 'FH' || s === '0.5FH' || s === 'F/H' || s === '0.5F/H') { floatingHolidays += inc; leavesCount += inc; }
    else if (s === 'WOP') { weekOffs++; if (statusToCounterActivity) weekendPresents++; }
    else if (s === 'H') holidaysCount++;
    else if (s === 'H/P') { holidaysCount++; presentDays++; holidayPresents++; }
    else if (s === '0.5H/P') { holidaysCount++; halfDays += 0.5; holidayPresents += 0.5; }
    else if (s.includes('SL') || s.includes('S/L')) { sickLeaves += inc; leavesCount += inc; }
    else if (s.includes('EL') || s.includes('E/L')) { earnedLeaves += inc; leavesCount += inc; }
    else if (s.includes('CL') || s.includes('C/L')) { casualLeaves += inc; leavesCount += inc; }
    else if (s.includes('BL') || s.includes('B/L')) { blueLeaves += inc; floatingHolidays += inc; leavesCount += inc; }
    else if (s.includes('PL') || s.includes('P/L')) { pinkLeaves += inc; floatingHolidays += inc; leavesCount += inc; }
    else if (s.includes('F/H') || s.includes('FH')) { floatingHolidays += inc; leavesCount += inc; }
    else if (s.includes('C/O') || s.includes('CO')) { compOffs += inc; leavesCount += inc; }
    else if (s.includes('LOP')) lossOfPay += inc;
    else if (s === 'W/H' || s === 'WH') workFromHomeDays += inc;
    else if (s.includes('WFH')) workFromHomeDays += inc;
  };

  let statusToCounterActivity = false;

  const dayKeyMap = buildAttendanceDayKeyByEventId(events);
  // Bucket route points by local calendar day once, instead of re-scanning (and
  // date-formatting) every point of the month for each day of the month.
  const routePointsByDay = new Map<string, RoutePoint[]>();
  for (const p of routePoints) {
    if (!p.timestamp) continue;
    const key = format(new Date(p.timestamp), 'yyyy-MM-dd');
    const bucket = routePointsByDay.get(key);
    if (bucket) bucket.push(p);
    else routePointsByDay.set(key, [p]);
  }

  const eventsByGroup: Record<string, AttendanceEvent[]> = {};
  events.forEach(e => {
      const key = dayKeyMap[e.id];
      if (!eventsByGroup[key]) eventsByGroup[key] = [];
      eventsByGroup[key].push(e);
  });

  const monthStartStr = format(new Date(year, month - 1, 1), 'yyyy-MM');
  const hasEventsInMonth = events.some(e => (e.timestamp || '').startsWith(monthStartStr));
  const hasLeavesInMonth = allLeaves.some(l => {
    const lStart = l.startDate || l.start_date || l.date || l.leave_date;
    const lEnd = l.endDate || l.end_date || lStart;
    const lStatus = String(l.status || l.leaveStatus || '').toLowerCase();
    const isApproved = ['approved', 'approved_by_reporting', 'approved_by_admin', 'correction_made'].includes(lStatus);
    return isApproved && ((lStart && String(lStart).startsWith(monthStartStr)) || (lEnd && String(lEnd).startsWith(monthStartStr)));
  });
  const isZeroActivityMonth = !hasEventsInMonth && !hasLeavesInMonth;

  const baseLeaves = (allLeaves && allLeaves.length > 0) ? allLeaves : (userLeaves || []);

  // Calculate explicit approved permission minutes already taken in this month
  let explicitPermissionMins = 0;
  baseLeaves.forEach(l => {
    const lStart = l.startDate || l.start_date || l.date || l.leave_date;
    const lType = String(l.leaveType || l.leave_type || (l as any).type || '').toLowerCase();
    const lStatus = String(l.status || l.leaveStatus || '').toLowerCase();
    if (lStart && String(lStart).startsWith(monthStartStr) && lType.includes('permission') && ['approved', 'approved_by_reporting', 'approved_by_admin', 'correction_made'].includes(lStatus)) {
      const pm = parsePermissionDurationFromReason(l.reason || '') || (l.correctionDetails?.permissionMinutes ? Number(l.correctionDetails.permissionMinutes) : 120);
      explicitPermissionMins += pm;
    }
  });

  // Calculate auto-deducted early departures for this month within the monthly permission pool (180 mins)
  const isField = category === 'field';
  const targetShiftMins = (isField ? (rules?.minimumHoursFullDay && rules.minimumHoursFullDay <= 6 ? rules.minimumHoursFullDay : 6) : (rules?.minimumHoursFullDay || rules?.dailyWorkingHours?.min || 8)) * 60;
  const earlyDepartureList = getEarlyDepartureDeductions(events, targetShiftMins, baseLeaves, baseLeaves, monthStartStr, rules);
  const monthlyLimitMins = 180; // 3 hours monthly pool
  const remainingPoolMins = Math.max(0, monthlyLimitMins - explicitPermissionMins);

  const autoEarlyDepartureLeaves: any[] = [];
  for (const ed of earlyDepartureList) {
    if (ed.earlyMins <= 0) continue;
    autoEarlyDepartureLeaves.push({
      id: `early-dep-${ed.dateStr}-${user.id}`,
      userId: user.id,
      user_id: user.id,
      userName: user.name,
      leaveType: 'Request for Permission (RP)',
      startDate: ed.dateStr,
      endDate: ed.dateStr,
      dayOption: 'part',
      status: 'approved',
      isAutoDeducted: true,
      correctionDetails: {
        punchIn: ed.punchOutTime,
        punchOut: ed.permissionEndTime,
        permissionMinutes: ed.earlyMins,
        reason: `Leaving work early (${ed.permissionTimeRange}) automatically deducted from monthly permission pool.`
      }
    });
  }

  const leavesToSearch = [...baseLeaves, ...autoEarlyDepartureLeaves];

  for (let day = 1; day <= daysInPeriod; day++) {
    const currentDate = new Date(year, month - 1, day);
    if (currentDate.getDay() === 1) {
        daysPresentInPreviousWeek = daysActiveInCurrentWeek;
        daysPresentInCurrentWeek = 0;
        daysActiveInCurrentWeek = 0;
    }

    let currentDayInTime = '-', currentDayOutTime = '-', currentDayGrossDuration = '-', currentDayBreakDuration = '-', currentDayNetWorkedHours = '-', currentDayOT = '-', currentDayShortfall = '-', currentDayShift = '-', currentDayBreakIn = '-', currentDayBreakOut = '-', currentDayPermDuration = '-';
    let currentDayTravelKm = 0;
    let currentDayTravelDuration = 0;
    let currentDaySteps = 0;
    let netHours = 0, grossHours = 0, breakHours = 0, physicalWorkHours = 0;
    let fieldResultStatus = '';
    let fieldResultFinal: FieldStatusFinal | undefined;
    let resolvedShift: any = null;
    const dateStr = format(currentDate, 'yyyy-MM-dd');
    
    // Find approved permission for the current day
    const approvedPermissionOnDay = leavesToSearch.find(l => {
      const lStartDate = l.startDate || l.start_date || l.date || l.leave_date;
      const lEndDate = l.endDate || l.end_date || l.date || l.leave_date;
      if (!lStartDate || !lEndDate) return false;
      const lUserId = l.userId || l.user_id;
      if (lUserId && String(lUserId) !== String(user.id)) return false;
      const lStatus = String(l.status || l.leaveStatus || '').toLowerCase();
      if (!['approved', 'approved_by_reporting', 'approved_by_admin', 'correction_made'].includes(lStatus)) return false;

      const normalize = (d: any) => {
          if (!d) return '';
          if (typeof d === 'string') return d.substring(0, 10);
          return format(new Date(d), 'yyyy-MM-dd');
      };

      const startDateStr = normalize(lStartDate);
      const endDateStr = normalize(lEndDate);
      const lType = String(l.leaveType || l.leave_type || (l as any).type || '').toLowerCase();
      return dateStr >= startDateStr && dateStr <= endDateStr && (lType.includes('permission') || lType === 'rp' || lType.includes('rp'));
    });

    // Find approved main leave for the current day (Earned, Sick, Casual, Comp Off, WFH)
    const approvedMainLeaveOnDay = leavesToSearch.find(l => {
      const lStartDate = l.startDate || l.start_date || l.date || l.leave_date;
      const lEndDate = l.endDate || l.end_date || l.date || l.leave_date;
      if (!lStartDate || !lEndDate) return false;
      const lUserId = l.userId || l.user_id || l.employee_id || (l as any).emp_id;
      if (lUserId && String(lUserId) !== String(user.id)) return false;
      const lStatus = String(l.status || l.leaveStatus || '').toLowerCase();
      if (!['approved', 'approved_by_reporting', 'approved_by_admin', 'correction_made'].includes(lStatus)) return false;

      const normalize = (d: any) => {
          if (!d) return '';
          if (typeof d === 'string') return d.substring(0, 10);
          return format(new Date(d), 'yyyy-MM-dd');
      };

      const startDateStr = normalize(lStartDate);
      const endDateStr = normalize(lEndDate);
      const lType = String(l.leaveType || l.leave_type || (l as any).type || '').toLowerCase();
      return dateStr >= startDateStr && dateStr <= endDateStr && !lType.includes('permission') && !lType.includes('rp');
    });

    const getPermMinutesFromReq = (req: any): number => {
      if (!req) return 0;
      let pm = parsePermissionDurationFromReason(req.reason || '');
      if (!pm && req.permission_duration) pm = parsePermissionDurationFromReason(String(req.permission_duration));
      if (!pm && typeof req.duration === 'number') pm = Math.round(req.duration * 60);
      if (!pm && req.correctionDetails?.permissionMinutes) pm = Number(req.correctionDetails.permissionMinutes);
      if (!pm && req.correctionDetails?.punchIn && req.correctionDetails?.punchOut) {
        const toMins = (t: string) => { if (!t) return 0; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
        let diff = toMins(req.correctionDetails.punchOut) - toMins(req.correctionDetails.punchIn);
        if (diff < 0) diff += 24 * 60;
        pm = diff;
      }
      return pm || 120;
    };

    if (approvedPermissionOnDay) {
      const permMinutes = getPermMinutesFromReq(approvedPermissionOnDay);
      currentDayPermDuration = formatTime(permMinutes / 60);
    }

    const dayEvents = eventsByGroup[dateStr] || [];
    const dayRoutePoints = routePointsByDay.get(dateStr) || [];
    const hasActivity = dayEvents.length > 0;
    const isFuture = isAfter(currentDate, startOfDay(new Date()));
    let isAutoCheckout = false;

    if (hasActivity) {
      // Filter out auto-inserted permission events for physical presence calculation
      const actualPunches = dayEvents.filter(e => e.reason !== 'Auto-inserted from approved Permission Request');
      
      const { checkIn: actualIn, checkOut: actualOut, firstBreakIn, breakOut, workingHours: wHours, breakHours: bHrs, totalHours } = processDailyEvents(actualPunches, currentDate);
      
      physicalWorkHours = wHours;
      let baseNetHours = wHours;
      let baseGrossHours = totalHours;
      
      // Do NOT auto-correct physical/net work hours for early departures; actual worked hours must be reflected
      if (approvedPermissionOnDay && !approvedPermissionOnDay.isAutoDeducted) {
        const permMinutes = getPermMinutesFromReq(approvedPermissionOnDay);
        baseNetHours += (permMinutes / 60);
        baseGrossHours += (permMinutes / 60);
      }

      netHours = baseNetHours;
      grossHours = baseGrossHours;
      breakHours = bHrs;

      // Use all events (including auto-inserted ones) for display of inTime and outTime
      const { checkIn, checkOut } = processDailyEvents(dayEvents, currentDate);
      
      currentDayInTime = checkIn ? format(new Date(checkIn), 'HH:mm') : '-';
      currentDayOutTime = checkOut ? format(new Date(checkOut), 'HH:mm') : '-';
      currentDayBreakIn = firstBreakIn ? format(new Date(firstBreakIn), 'HH:mm') : '-';
      currentDayBreakOut = breakOut ? format(new Date(breakOut), 'HH:mm') : '-';
      
      const siteShifts = (rules as any)?.siteShifts || [];
      const firstPunchIn = dayEvents.find((e: any) => e.type === 'punch-in' || e.type === 'site-in' || e.type === 'site-ot-in');
      
      let matchedShifts: any[] = [];
      if (category === 'site' && checkIn) {
        matchedShifts = detectAllShiftsWorked(checkIn, checkOut, siteShifts, netHours);
      }

      if (category === 'site' && matchedShifts.length > 0) {
        currentDayShift = matchedShifts.map(s => s.name).join(', ');
        matchedShifts.forEach(s => {
          shiftCounts[s.name] = (shiftCounts[s.name] || 0) + 1;
        });
        resolvedShift = matchedShifts[0];
      } else {
        let detectedShift = firstPunchIn ? detectShift(firstPunchIn.timestamp, siteShifts) : null;
        if (!detectedShift && siteShifts.length > 0) {
          detectedShift = resolveShift(rules, user.department || '', (user as any).shiftId) || null;
        }
        const firstPunchTime = new Date(dayEvents[0].timestamp);
        const timeVal = firstPunchTime.getHours() + firstPunchTime.getMinutes() / 60;
        currentDayShift = detectedShift?.name || (timeVal >= 4 && timeVal < 11.5 ? 'Shift GS' : timeVal >= 11.5 && timeVal < 20 ? 'Shift B' : 'Shift C');
        shiftCounts[currentDayShift] = (shiftCounts[currentDayShift] || 0) + 1;
        resolvedShift = detectedShift;
      }

      const uCat = category as string;
      if ((uCat === 'field' || uCat === 'site') && rules?.enableSiteTimeTracking) {
          const effectiveRules = {
            ...rules,
            ...(user.weeklyOffDays && user.weeklyOffDays.length > 0 ? { weeklyOffDays: user.weeklyOffDays } : {})
          };
          const fRes = getFieldStaffStatus(dayEvents, effectiveRules, undefined, user.role, currentDate);
          fieldResultStatus = fRes.status;
          fieldResultFinal = fRes.final;
      }

      const travelRes = calculateDailyPathTravelKm(dayEvents, dayRoutePoints);
      currentDayTravelKm = travelRes.distance;
      currentDayTravelDuration = travelRes.duration;

      currentDayGrossDuration = formatTime(grossHours);
      currentDayNetWorkedHours = formatTime(netHours);
      currentDayBreakDuration = formatTime(breakHours);
      const maxDailyHours = (rules as any).dailyWorkingHours?.max || 9;
      const ot = Math.max(0, netHours - maxDailyHours);
      
      currentDayShortfall = netHours > 0 && netHours < (maxDailyHours * 0.75) ? 'YES' : '-';
      currentDayOT = ot > 0 ? formatTime(ot) : '-';
      
      const punchOut = [...dayEvents].reverse().find(e => e.type === 'punch-out' || e.type === 'site-out');
      isAutoCheckout = !!(punchOut && (
          punchOut.locationName === 'Auto Check-out' || 
          (punchOut as any).reason?.includes('Auto-checkout') ||
          punchOut.source === 'auto_system' ||
          (punchOut as any).checkoutNote?.includes('Auto punch-out')
      ));

      // Phone pedometers record cumulative or periodic steps across events.
      // The highest step count recorded on any event during the day is the best representation of daily walking.
      const allStepValues = dayEvents
          .map(e => e.steps ?? 0)
          .filter(s => s > 0);
      // Assign (not redeclare): the outer variable feeds dailyData.totalSteps below.
      currentDaySteps = allStepValues.length > 0 ? Math.max(...allStepValues) : 0;

      // Deduct fake steps generated by phone pedometer during vehicle travel (>12km/h)
      // Standardized across all reports & dashboards: 100 fake steps per km of vehicle movement
      let vDist = (travelRes as any).vehicleDistance;
      if (!vDist && travelRes.distance > 3) {
          vDist = travelRes.distance - 3;
      }
      if (vDist && vDist > 0) {
          const fakeSteps = Math.min(Math.floor(currentDaySteps * 0.20), Math.floor(vDist * 25));
          currentDaySteps = Math.max(0, currentDaySteps - fakeSteps);
      }

      // Find approved permission - Handled at start of loop

      if (!isFuture) { 
          totalNetWorkDuration += netHours; 
          totalGrossWorkDuration += grossHours; 
          totalBreakDuration += breakHours;
          totalOT += ot; 
          totalTravelDistance += currentDayTravelKm;
          totalTravelDuration += currentDayTravelDuration;
          totalSteps += currentDaySteps;
          // OT duty count = extra shifts worked beyond first (smarter than binary +1 per day)
          // e.g. Day with [Shift C, Shift A, Shift B] = 3 shifts = +2 OT duties
          if (category === 'site') {
            if (matchedShifts.length > 1) {
              overtimeDays += matchedShifts.length - 1;
            } else if (netHours >= 12) {
              // Fallback when shift config absent: estimate from hours
              const stdShift = (rules as any).dailyWorkingHours?.max || 8;
              overtimeDays += Math.max(1, Math.floor(netHours / stdShift) - 1);
            }
          }

      }
    } else {
      const siteShifts = (rules as any)?.siteShifts || [];
      if (siteShifts.length > 0) {
        resolvedShift = resolveShift(rules, user.department || '', (user as any).shiftId) || null;
      }
      if (approvedPermissionOnDay) {
        const permMinutes = parsePermissionDurationFromReason(approvedPermissionOnDay.reason);
        netHours = permMinutes / 60;
        grossHours = permMinutes / 60;
      }
    }

    const isActiveInPreviousWeek = daysPresentInPreviousWeek >= threshold;

    const effectiveRules = {
      ...rules,
      ...(user.weeklyOffDays && user.weeklyOffDays.length > 0 ? { weeklyOffDays: user.weeklyOffDays } : {})
    };

    let status = evaluateAttendanceStatus({
        day: currentDate, userId: user.id, userCategory: category, userRole: resolvedRole || user.role, userRules: effectiveRules,
        dayEvents, 
        officeHolidays: activeOfficeHolidays, 
        fieldHolidays: activeFieldHolidays, 
        siteHolidays: activeSiteHolidays, 
        recurringHolidays: activeRecurringHolidays,
        userHolidaysPool: userHolidays, leaves: leavesToSearch, daysPresentInWeek: daysPresentInCurrentWeek,
        isActiveInPreviousWeek,
        workingHours: hasActivity ? physicalWorkHours : netHours,
        fieldStatus: fieldResultStatus,
        fieldFinal: fieldResultFinal,
        floatingHolidayMonths: rules?.floatingHolidayMonths || (rules as any)?.floating_holiday_months,
        userGender: user.gender,
        // BL/PL location rule: only Bangalore office/field staff get Blue/Pink Leave codes
        userLocation: user.location || user.locationName || user.organizationName || user.societyName,
        resolvedShift
    });

    const hasPunchInOnDay = dayEvents.some(e => e.type === 'punch-in' || e.type === 'site-ot-in');
    if (status === 'W/O' && hasPunchInOnDay) {
      const fullThreshold = isField ? 6 : (rules?.minimumHoursFullDay || rules?.dailyWorkingHours?.min || 8);
      const halfThreshold = isField ? 3 : (rules?.minimumHoursHalfDay || 4);
      const hrs = hasActivity ? physicalWorkHours : netHours;
      if (hrs >= fullThreshold) status = 'W/P';
      else if (hrs >= halfThreshold) status = '0.5W/P';
      // Do NOT set status = 'WOP' when worked hours are negligible or below half-day threshold
      // (prevents overnight C-shift morning punch-outs from turning Weekly Offs into WOP)
    }

    const isFixedHoliday = FIXED_HOLIDAYS.some(h => isSameDay(new Date(h.date), currentDate)) ||
                           activeOfficeHolidays.some(h => h.isFixed && isSameDay(new Date(h.date), currentDate)) ||
                           activeFieldHolidays.some(h => h.isFixed && isSameDay(new Date(h.date), currentDate)) ||
                           activeSiteHolidays.some(h => h.isFixed && isSameDay(new Date(h.date), currentDate));

    const isUserSelectedOptionalHoliday = (userHolidays || []).some((uh: any) => {
      const uhUserId = String(uh.userId || uh.user_id || uh.employeeId || uh.employee_id || '').trim().toLowerCase();
      const targetUserId = String(user.id).trim().toLowerCase();
      const uhName = String(uh.userName || uh.name || uh.employeeName || '').trim().toLowerCase();
      const targetName = String(user.name || '').trim().toLowerCase();
      const matchesUser = (uhUserId && targetUserId && uhUserId === targetUserId) || (uhName && targetName && uhName === targetName);
      if (!matchesUser) return false;
      const uhDate = uh.holidayDate || uh.holiday_date || uh.date;
      return uhDate && isSameDay(new Date(uhDate), currentDate);
    });

    const isApplicableHolidayForUser = isFixedHoliday || isUserSelectedOptionalHoliday;
    if (isApplicableHolidayForUser && (hasPunchInOnDay || status === 'P' || status === 'C/O' || status === 'CO' || status === 'H/P')) {
      // Selected (optional) holiday: H/P only with a reporting-manager-approved "Holiday Work" request.
      // Without approval, working on a selected holiday stays a plain Holiday (H).
      const needsHolidayWorkApproval = isUserSelectedOptionalHoliday && !isFixedHoliday && !/H\/P/.test(status);
      if (needsHolidayWorkApproval && !hasApprovedHolidayWork(leavesToSearch, dateStr, user.id)) {
        status = 'H';
      } else {
        status = status.includes('0.5') ? '0.5H/P' : 'H/P';
      }
    }

    // ── Combined P+RP status for AI auto-checkout / auto-approved RP days ─────────
    // When the AI punched a user out early (auto_system) OR an early-departure RP was
    // auto-approved, the day should show as "{pFraction}P+{rpFraction}RP" so the
    // report clearly reflects physical work % + permission % (total still = 1 full day).
    // (Field days graded on field rules already carry their own P+RP split.)
    if (
      !fieldResultFinal &&
      (status === 'P' || status.includes('RP')) &&
      hasActivity &&
      !isFuture &&
      (isAutoCheckout || approvedPermissionOnDay)
    ) {
      // Determine RP minutes for this day
      const rpMins = approvedPermissionOnDay
        ? getPermMinutesFromReq(approvedPermissionOnDay)
        : 0;

      const shiftMins = targetShiftMins || (isField ? 360 : 480);
      const workedMins = Math.round(physicalWorkHours * 60);

      if (rpMins > 0 || (isAutoCheckout && workedMins < shiftMins)) {
        // If employee physically worked, the permission covers the actual shortfall up to rpMins
        const shortfall = Math.max(0, shiftMins - workedMins);
        const effectiveRpMins = (workedMins > 0 && shortfall > 0)
          ? (rpMins > 0 ? Math.min(rpMins, shortfall) : shortfall)
          : (rpMins > 0 ? rpMins : shortfall);

        const rpFrac = Math.max(0.01, Math.round((effectiveRpMins / shiftMins) * 100) / 100);
        const pFrac = Math.max(0, Math.round((1.0 - rpFrac) * 100) / 100);
        status = `${pFrac.toFixed(2)}P+${rpFrac.toFixed(2)}RP`;
      } else if (isAutoCheckout && workedMins >= shiftMins) {
        status = 'P';
      }
    }
    // ─────────────────────────────────────────────────────────────────────────────

    if (isZeroActivityMonth && (status === 'H' || status === 'W/O' || status === 'BL' || status === 'B/L' || status === 'PL' || status === 'P/L' || status === 'FH')) {
      status = 'A';
    }

    // Only actual physical work (or approved WFH work) counts as presence to earn Weekly Off
    const isPhysicalPresence = (
      status === 'P' || 
      status === 'Present' || 
      status === 'Half Day' || 
      status.startsWith('0.5P') || 
      status === '0.5P' ||
      status === 'W/P' || 
      status === 'WP' ||
      status === '0.5W/P' ||
      status === 'H/P' || 
      status === 'HP' || 
      status === '0.5H/P' ||
      status === 'B/L/P' || 
      status === 'BL/P' || 
      status === 'P/L/P' || 
      status === 'PL/P' ||
      status === 'W/H' || 
      status === 'WH' ||
      (status.includes('P') && !status.includes('LOP') && status !== 'PL' && status !== 'P/L' && !status.startsWith('PL') && !status.startsWith('P/L'))
    );
    const isApprovedLeave = (status.includes('L') && !status.includes('LOP')) || status === 'W/H' || status === 'WH' || status.includes('CO') || status.includes('C/O');
    
    if (isPhysicalPresence || isApprovedLeave) {
      const val = status.includes('+') ? resolvePayableValue(status) : ((status.includes('0.5') || status === 'Half Day') ? 0.5 : 1);
      daysActiveInCurrentWeek += val;
      if (isPhysicalPresence) {
        daysPresentInCurrentWeek += val;
      }
    }

    if (!isFuture) {
        statusToCounterActivity = hasActivity;
        updateCounters(status);
        totalPayableDays += resolvePayableValue(status);
    }

    dailyData.push({
      date: day, status, inTime: currentDayInTime, outTime: currentDayOutTime, grossDuration: currentDayGrossDuration,
      breakIn: currentDayBreakIn, breakOut: currentDayBreakOut, breakDuration: currentDayBreakDuration,
      netWorkedHours: currentDayNetWorkedHours, ot: currentDayOT, shortfall: currentDayShortfall, shift: currentDayShift,
      permDuration: (currentDayPermDuration && currentDayPermDuration !== '-') ? currentDayPermDuration : undefined,
      travelDistance: currentDayTravelKm,
      travelDuration: currentDayTravelDuration,
      isAutoCheckout,
      totalSteps: currentDaySteps,
      leaveType: approvedMainLeaveOnDay?.leaveType || (approvedMainLeaveOnDay as any)?.type,
      dayOption: approvedMainLeaveOnDay?.dayOption || (approvedMainLeaveOnDay as any)?.day_option
    });
  }

  totalPayableDays += overtimeDays;

  const cappedPayableDays = isZeroActivityMonth ? 0 : Math.min(getDaysInMonth(monthStart), totalPayableDays);

  return {
    employeeId: user.id, employeeName: user.name, role: user.role, gender: user.gender, email: user.email, phone: user.phone, statuses: dailyData.map(d => d.status),
    totalGrossWorkDuration, totalNetWorkDuration, totalBreakDuration, totalOT, totalTravelDistance, totalTravelDuration, totalSteps,
    presentDays, absentDays, weekOffs, holidays: holidaysCount, holidayPresents, weekendPresents,
    halfDays, threeQuarterDays, quarterDays, sickLeaves, earnedLeaves, casualLeaves, floatingHolidays, blueLeaves, pinkLeaves, compOffs,
    lossOfPays: lossOfPay, workFromHomeDays, totalPayableDays: cappedPayableDays,
    averageWorkingHrs: (presentDays + halfDays) > 0 ? totalNetWorkDuration / (presentDays + halfDays) : 0,
    totalDurationPlusOT: totalNetWorkDuration + totalOT,
    shiftCounts, dailyData, 
    present: cappedPayableDays,
    absent: absentDays, 
    weeklyOff: weekOffs,
    leaves: leavesCount, 
    lossOfPay, 
    overtimeDays
  };
}
