import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { AttendanceEvent } from '../types';
import { evaluateAttendanceStatus, homeDayAutoPermissionLeaves } from './attendanceCalculations';
import { getFieldStaffStatus } from './fieldStaffTracking';

// Monday 21 Dec 2026. Auto deductions only apply to completed days, so "today" is set later.
const D = '2026-12-21';
const ev = (type: AttendanceEvent['type'], hhmm: string, extra: Partial<AttendanceEvent> = {}): AttendanceEvent => ({
  id: `${type}-${hhmm}`, userId: 'u1', type, timestamp: new Date(`${D}T${hhmm}:00+05:30`).toISOString(), ...extra,
});
const rules: any = {
  minimumHoursFullDay: 4, minimumHoursHalfDay: 2, enableSiteTimeTracking: true,
  enableHomeToHomeDay: true, homeToHomeStartDate: '2026-12-18',
};
// X 8h20, T 30 + 30 = 60, W1 6h50 + credit 60 = 7h50 -> 10 min short of 8h.
const shortDay = [
  ev('punch-in', '08:30', { locationKind: 'home' }),
  ev('site-in', '09:00', { locationKind: 'site' }),
  ev('site-out', '15:50', { locationKind: 'site' }),
  ev('punch-out', '16:20', { locationKind: 'home' }),
];
const permission = (mins: number, date = '2026-12-02') => ({
  userId: 'u1', leaveType: 'Request for Permission (RP)', startDate: date, endDate: date, status: 'approved',
  dayOption: 'part', correctionDetails: { permissionMinutes: mins },
});

const statusFor = (events: AttendanceEvent[], leaves: any[], r = rules) => {
  const f = getFieldStaffStatus(events, r, undefined, 'field_staff', new Date(`${D}T12:00:00`));
  return evaluateAttendanceStatus({
    day: new Date(`${D}T12:00:00`), userId: 'u1', userCategory: 'field', userRole: 'field_staff', userRules: r,
    dayEvents: events, officeHolidays: [], fieldHolidays: [], siteHolidays: [], recurringHolidays: [],
    userHolidaysPool: [], leaves, daysPresentInWeek: 1, isActiveInPreviousWeek: true,
    workingHours: 7.83, fieldStatus: f.status, fieldFinal: f.final,
  });
};

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2027-01-05T10:00:00+05:30')); });
afterAll(() => { vi.useRealTimers(); });

describe('home-to-home shortfall and the 3h permission pool', () => {
  it('pool available: 10 min deducted, day shows 0.98P+0.02RP (full day)', () => {
    const auto = homeDayAutoPermissionLeaves(shortDay, [], rules, 'u1');
    expect(auto).toHaveLength(1);
    expect(auto[0].correctionDetails.permissionMinutes).toBe(10);
    expect(statusFor(shortDay, auto)).toBe('0.98P+0.02RP');
  });

  it('pool used up (175 of 180 min taken): no deduction, day shows 0.98P', () => {
    const leaves = [permission(175)];
    const auto = homeDayAutoPermissionLeaves(shortDay, leaves, rules, 'u1');
    expect(auto).toHaveLength(0);
    expect(statusFor(shortDay, [...leaves, ...auto])).toBe('0.98P');
  });

  it('8h or more: plain P, nothing deducted', () => {
    const full = [...shortDay.slice(0, 2), ev('site-out', '16:00', { locationKind: 'site' }), ev('punch-out', '16:30', { locationKind: 'home' })];
    expect(homeDayAutoPermissionLeaves(full, [], rules, 'u1')).toHaveLength(0);
    expect(statusFor(full, [])).toBe('P');
  });
});

describe('6-hour on-site rule is not undone by the hours fallback', () => {
  it('5h on site, 8h punched: stays 0.5P', () => {
    const siteRules: any = { minimumHoursFullDay: 4, minimumHoursHalfDay: 2, enableSiteTimeTracking: true };
    const day = [
      ev('punch-in', '09:00'), ev('site-in', '10:00'), ev('site-out', '15:00'), ev('punch-out', '17:00'),
    ];
    expect(statusFor(day, [], siteRules)).toBe('0.5P');
  });
});
