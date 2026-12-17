import { describe, it, expect } from 'vitest';
import { getFieldStaffStatus } from './fieldStaffTracking';
import type { AttendanceEvent } from '../types';

const D = '2026-12-20';
const at = new Date(`${D}T12:00:00+05:30`);
const ev = (type: AttendanceEvent['type'], hhmm: string, extra: Partial<AttendanceEvent> = {}): AttendanceEvent => ({
  id: `${type}-${hhmm}`,
  userId: 'u1',
  type,
  timestamp: new Date(`${D}T${hhmm}:00+05:30`).toISOString(),
  ...extra,
});

/** Punch in 09:00, two site visits, punch out 17:00 (8 h day). */
const day = (siteA: [string, string], siteB: [string, string]) => [
  ev('punch-in', '09:00', { workType: 'office' }),
  ev('site-in', siteA[0]), ev('site-out', siteA[1]),
  ev('site-in', siteB[0]), ev('site-out', siteB[1]),
  ev('punch-out', '17:00', { workType: 'office' }),
];

// Live settings: full day 4 h, half day 2 h, hours-based fallback on.
const rules: any = { minimumHoursFullDay: 4, minimumHoursHalfDay: 2, enableSiteTimeTracking: true };

describe('field staff: 6 hours on site for a full day', () => {
  it('6h on site + 2h travel = P', () => {
    const r = getFieldStaffStatus(day(['10:00', '13:00'], ['14:00', '17:00']), rules, undefined, 'field_staff', at);
    expect(r.breakdown.siteMinutes).toBe(360);
    expect(r.status).toBe('P');
    expect(r.hasViolation).toBe(false);
  });

  it('5h on site + 3h travel = 0.5P with a violation (fallback does not upgrade it)', () => {
    const r = getFieldStaffStatus(day(['10:30', '13:00'], ['14:30', '17:00']), rules, undefined, 'field_staff', at);
    expect(r.breakdown.siteMinutes).toBe(300);
    expect(r.status).toBe('0.5P');
    expect(r.hasViolation).toBe(true);
  });

  it('manager grant turns a short day into P', () => {
    const r = getFieldStaffStatus(day(['10:30', '13:00'], ['14:30', '17:00']), rules, { attendanceGranted: true } as any, 'field_staff', at);
    expect(r.status).toBe('P');
    expect(r.grantedByManager).toBe(true);
  });

  it('honours a custom minimum', () => {
    const r = getFieldStaffStatus(day(['10:30', '13:00'], ['14:30', '17:00']), { ...rules, minimumSiteHours: 5 }, undefined, 'field_staff', at);
    expect(r.status).toBe('P');
  });

  it('home-to-home: needs 6 worked hours', () => {
    const homeRules = { ...rules, enableHomeToHomeDay: true };
    const short = [
      ev('punch-in', '09:00', { locationKind: 'home' }),
      ev('site-in', '09:30', { locationKind: 'site' }),
      ev('site-out', '14:00', { locationKind: 'site' }),
      ev('punch-out', '14:30', { locationKind: 'home' }),
    ]; // W1 4h30 + T 60 = 5h30
    expect(getFieldStaffStatus(short, homeRules, undefined, 'field_staff', at).status).toBe('0.5P');
    const full = [
      ev('punch-in', '09:00', { locationKind: 'home' }),
      ev('site-in', '09:30', { locationKind: 'site' }),
      ev('site-out', '15:00', { locationKind: 'site' }),
      ev('punch-out', '15:30', { locationKind: 'home' }),
    ]; // W1 5h30 + T 60 = 6h30
    expect(getFieldStaffStatus(full, homeRules, undefined, 'field_staff', at).status).toBe('P');
  });
});

describe('6-hour rule start date', () => {
  const before = '2026-12-17';
  const atB = new Date(`${before}T12:00:00+05:30`);
  const evB = (type: AttendanceEvent['type'], hhmm: string, extra: Partial<AttendanceEvent> = {}): AttendanceEvent => ({
    id: `${type}-${hhmm}`, userId: 'u1', type, timestamp: new Date(`${before}T${hhmm}:00+05:30`).toISOString(), ...extra,
  });
  const fiveHourDay = [
    evB('punch-in', '09:00', { workType: 'office' }),
    evB('site-in', '10:30'), evB('site-out', '13:00'),
    evB('site-in', '14:30'), evB('site-out', '17:00'),
    evB('punch-out', '17:00', { workType: 'office' }),
  ];
  it('days before 18 Dec keep the old rule (5h on site = P)', () => {
    expect(getFieldStaffStatus(fiveHourDay, rules, undefined, 'field_staff', atB).status).toBe('P');
  });
  it('a custom start date is honoured', () => {
    expect(getFieldStaffStatus(fiveHourDay, { ...rules, siteHoursRuleStartDate: '2026-12-01' }, undefined, 'field_staff', atB).status).toBe('0.5P');
  });
});
