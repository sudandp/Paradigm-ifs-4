import { describe, it, expect } from 'vitest';
import { calculateFieldHomeDay, isHomeDayActive } from './fieldHomeDay';
import type { AttendanceEvent, RoutePoint } from '../types';

const D = '2026-12-17';
let n = 0;
const ev = (
  type: AttendanceEvent['type'],
  hhmm: string,
  extra: Partial<AttendanceEvent> = {}
): AttendanceEvent => ({
  id: `e${n++}`,
  userId: 'u1',
  type,
  timestamp: new Date(`${D}T${hhmm}:00+05:30`).toISOString(),
  workType: 'field',
  ...extra,
});
const home = { locationKind: 'home' as const };
const site = { locationKind: 'site' as const };

describe('calculateFieldHomeDay – 90 minute rule', () => {
  it('adds travel when T1+T2 <= 90 (W1 8h, T 70m -> 9h10m)', () => {
    const r = calculateFieldHomeDay([
      ev('punch-in', '08:30', home),
      ev('site-in', '09:00', site),
      ev('site-out', '17:00', site),
      ev('punch-out', '17:40', home),
    ]);
    expect(r.t1Minutes).toBe(30);
    expect(r.t2Minutes).toBe(40);
    expect(r.w1Minutes).toBe(480);
    expect(r.adjustmentMinutes).toBe(70);
    expect(r.finalWorkedMinutes).toBe(550);
    expect(r.flags).toEqual([]);
  });

  it('credits at most 90 when T1+T2 > 90 (W1 8h, T 140m -> 9h30m)', () => {
    const r = calculateFieldHomeDay([
      ev('punch-in', '08:00', home),
      ev('site-in', '09:00', site),
      ev('site-out', '17:00', site),
      ev('punch-out', '18:20', home),
    ]);
    expect(r.travelMinutes).toBe(140);
    expect(r.adjustmentMinutes).toBe(90);
    expect(r.finalWorkedMinutes).toBe(570);
  });

  it('adds all of T when under 90 (W1 8h, T 60m -> 9h)', () => {
    const r = calculateFieldHomeDay([
      ev('punch-in', '08:30', home),
      ev('site-in', '09:00', site),
      ev('site-out', '17:00', site),
      ev('punch-out', '17:30', home),
    ]);
    expect(r.adjustmentMinutes).toBe(60);
    expect(r.finalWorkedMinutes).toBe(540);
  });

  it('adds travel when exactly 90', () => {
    const r = calculateFieldHomeDay([
      ev('punch-in', '08:15', home),
      ev('site-in', '09:00', site),
      ev('site-out', '17:00', site),
      ev('punch-out', '17:45', home),
    ]);
    expect(r.adjustmentMinutes).toBe(90);
    expect(r.finalWorkedMinutes).toBe(570);
  });

  it('honours a custom allowance', () => {
    const r = calculateFieldHomeDay(
      [
        ev('punch-in', '08:00', home),
        ev('site-in', '09:00', site),
        ev('site-out', '17:00', site),
        ev('punch-out', '18:00', home),
      ],
      [],
      { allowanceMinutes: 60 }
    );
    expect(r.adjustmentMinutes).toBe(60); // capped at the 60-minute allowance
    expect(r.finalWorkedMinutes).toBe(540);
  });
});

describe('calculateFieldHomeDay – day shapes', () => {
  it('counts site-to-site travel inside W1 and subtracts breaks', () => {
    const r = calculateFieldHomeDay([
      ev('punch-in', '08:30', home),
      ev('site-in', '09:00', site),
      ev('site-out', '12:00', site),
      ev('break-in', '12:00'),
      ev('break-out', '12:30'),
      ev('site-in', '13:00', site),
      ev('site-out', '17:00', site),
      ev('punch-out', '17:30', home),
    ]);
    expect(r.siteVisits).toBe(2);
    expect(r.breakMinutes).toBe(30);
    expect(r.w1Minutes).toBe(450);
    expect(r.finalWorkedMinutes).toBe(510);
  });

  it('gives no hours when no site was visited', () => {
    const r = calculateFieldHomeDay([ev('punch-in', '08:30', home), ev('punch-out', '17:30', home)]);
    expect(r.flags).toContain('no_site_visit');
    expect(r.finalWorkedMinutes).toBe(0);
  });

  it('treats a punch-out at a site as T2 = 0', () => {
    const r = calculateFieldHomeDay([
      ev('punch-in', '08:30', home),
      ev('site-in', '09:00', site),
      ev('site-out', '17:00', site),
      ev('punch-out', '17:05', site),
    ]);
    expect(r.t2Minutes).toBe(0);
    expect(r.w1Minutes).toBe(485);
    expect(r.flags).toContain('day_ended_away_from_home');
  });

  it('flags a forgotten site-out and closes W1 at punch-out', () => {
    const r = calculateFieldHomeDay([
      ev('punch-in', '08:30', home),
      ev('site-in', '09:00', site),
      ev('punch-out', '17:30', home),
    ]);
    expect(r.flags).toContain('missing_site_out');
    expect(r.t2Minutes).toBe(0);
    expect(r.w1Minutes).toBe(510);
  });

  it('reports an open day without T2', () => {
    const r = calculateFieldHomeDay([
      ev('punch-in', '08:30', home),
      ev('site-in', '09:00', site),
      ev('site-out', '12:00', site),
    ]);
    expect(r.flags).toContain('day_not_ended');
    expect(r.t1Minutes).toBe(30);
    expect(r.t2Minutes).toBe(0);
  });
});

describe('calculateFieldHomeDay – distance', () => {
  it('splits km into home->site, site->site and site->home legs', () => {
    // ~1.11 km per 0.01 deg of latitude
    const r = calculateFieldHomeDay([
      ev('punch-in', '08:30', { ...home, latitude: 12.90, longitude: 77.6 }),
      ev('site-in', '09:00', { ...site, latitude: 12.95, longitude: 77.6 }),
      ev('site-out', '17:00', { ...site, latitude: 12.95, longitude: 77.6 }),
      ev('punch-out', '17:30', { ...home, latitude: 12.90, longitude: 77.6 }),
    ], [
      { id: 'p1', userId: 'u1', latitude: 12.92, longitude: 77.6, timestamp: new Date(`${D}T08:40:00+05:30`).toISOString() } as RoutePoint,
    ]);
    expect(r.kmHomeToSite).toBeCloseTo(5.56, 1);
    expect(r.kmSiteToSite).toBe(0);
    expect(r.kmSiteToHome).toBeCloseTo(5.56, 1);
    expect(r.totalKm).toBeCloseTo(11.12, 1);
  });

  it('skips GPS jumps', () => {
    const r = calculateFieldHomeDay([
      ev('punch-in', '08:30', { ...home, latitude: 12.90, longitude: 77.6 }),
      ev('site-in', '09:00', { ...site, latitude: 12.95, longitude: 77.6 }),
      ev('site-out', '17:00', site),
      ev('punch-out', '17:30', home),
    ], [
      { id: 'j', userId: 'u1', latitude: 13.9, longitude: 77.6, timestamp: new Date(`${D}T08:31:00+05:30`).toISOString() } as RoutePoint,
    ]);
    expect(r.kmHomeToSite).toBeCloseTo(5.56, 1);
  });
});

describe('isHomeDayActive – start date', () => {
  it('is off when the mode is disabled', () => {
    expect(isHomeDayActive({ enableHomeToHomeDay: false, homeToHomeStartDate: '2026-12-01' }, new Date(2026, 11, 20))).toBe(false);
  });
  it('applies immediately without a start date', () => {
    expect(isHomeDayActive({ enableHomeToHomeDay: true }, new Date(2026, 11, 17))).toBe(true);
  });
  it('does not apply before the start date (today stays on old rules)', () => {
    expect(isHomeDayActive({ enableHomeToHomeDay: true, homeToHomeStartDate: '2026-12-18' }, new Date(2026, 11, 17, 23, 59))).toBe(false);
  });
  it('applies from the start date', () => {
    expect(isHomeDayActive({ enableHomeToHomeDay: true, homeToHomeStartDate: '2026-12-18' }, new Date(2026, 11, 18, 0, 1))).toBe(true);
  });
});
