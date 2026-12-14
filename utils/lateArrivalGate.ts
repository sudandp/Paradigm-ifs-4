/**
 * Late-arrival gate: shared config, role classification and time helpers.
 *
 * Pure module (no imports) so it runs both in the browser (settings UI, gate overlay) and on
 * the server (src/api/controllers/lateArrival.controller.ts), which makes every decision.
 * Config lives in settings.attendance_settings.lateArrivalGate.
 */

export interface LateArrivalGateConfig {
  /** Master switch. */
  enabled: boolean;
  /** HH:mm (IST). Office staff who have not punched in by this time are gated. */
  cutoffTime: string;
  /** HH:mm (IST). Late-request mails can be sent from the cutoff until this time; after it the option is locked. */
  requestWindowEnd: string;
  /** HH:mm (IST). Access granted after a late arrival ends here. */
  accessUntilTime: string;
  /** Where late-arrival request mails go. */
  latecomersEmail: string;
  /** Minimum length of the employee's written reason. */
  minReasonChars: number;
  /** Late-request mails one person may send per calendar month (IST). */
  maxRequestsPerMonth: number;
  /**
   * Head-office geofence locations (locations.id). Staff assigned to one of these (user_locations)
   * are gated. Empty = every office-staff member is treated as head office.
   */
  headOfficeLocationIds: string[];
  /** Extra roles that are never gated (management staff are always exempt). */
  exemptRoles: string[];
  /** Roles that are gated but get a Skip button. */
  skipRoles: string[];
}

export const DEFAULT_LATE_ARRIVAL_GATE: LateArrivalGateConfig = {
  enabled: false,
  cutoffTime: '10:00',
  requestWindowEnd: '10:30',
  accessUntilTime: '19:00',
  latecomersEmail: 'latecomers@paradigmfms.com',
  minReasonChars: 20,
  maxRequestsPerMonth: 5,
  headOfficeLocationIds: [],
  exemptRoles: [],
  skipRoles: ['admin'],
};

export function resolveLateArrivalGateConfig(attendanceSettings: any): LateArrivalGateConfig {
  const raw = attendanceSettings?.lateArrivalGate || attendanceSettings?.late_arrival_gate || {};
  const cfg = { ...DEFAULT_LATE_ARRIVAL_GATE, ...raw };
  if (!isHHmm(cfg.cutoffTime)) cfg.cutoffTime = DEFAULT_LATE_ARRIVAL_GATE.cutoffTime;
  if (!isHHmm(cfg.requestWindowEnd)) cfg.requestWindowEnd = DEFAULT_LATE_ARRIVAL_GATE.requestWindowEnd;
  if (!isHHmm(cfg.accessUntilTime)) cfg.accessUntilTime = DEFAULT_LATE_ARRIVAL_GATE.accessUntilTime;
  cfg.minReasonChars = Math.max(1, Math.min(500, Number(cfg.minReasonChars) || DEFAULT_LATE_ARRIVAL_GATE.minReasonChars));
  cfg.maxRequestsPerMonth = Math.max(0, Math.min(31, Math.floor(Number(cfg.maxRequestsPerMonth ?? DEFAULT_LATE_ARRIVAL_GATE.maxRequestsPerMonth))));
  if (!Number.isFinite(cfg.maxRequestsPerMonth)) cfg.maxRequestsPerMonth = DEFAULT_LATE_ARRIVAL_GATE.maxRequestsPerMonth;
  cfg.headOfficeLocationIds = Array.isArray(cfg.headOfficeLocationIds) ? cfg.headOfficeLocationIds.filter(Boolean) : [];
  cfg.exemptRoles = normaliseRoles(cfg.exemptRoles);
  cfg.skipRoles = normaliseRoles(cfg.skipRoles);
  cfg.latecomersEmail = String(cfg.latecomersEmail || DEFAULT_LATE_ARRIVAL_GATE.latecomersEmail).trim();
  return cfg;
}

function normaliseRoles(v: any): string[] {
  return Array.isArray(v) ? v.map((r) => String(r).trim().toLowerCase()).filter(Boolean) : [];
}

export function isHHmm(v: any): v is string {
  return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
}

export function hhmmToMinutes(v: string): number {
  const [h, m] = v.split(':').map(Number);
  return h * 60 + m;
}

export function minutesToHHmm(mins: number): string {
  const m = Math.max(0, Math.min(24 * 60 - 1, Math.round(mins)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** "1h 25m" / "40m" */
export function formatLateDuration(mins: number): string {
  const m = Math.max(0, Math.round(mins));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

/** Current IST date (YYYY-MM-DD) and minutes since IST midnight. */
export function nowInIST(date: Date = new Date()): { dateStr: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  return {
    dateStr: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

/** UTC instant for an IST wall-clock time on an IST date. */
export function istDateTime(dateStr: string, hhmm: string): Date {
  return new Date(`${dateStr}T${hhmm}:00+05:30`);
}

export type LateArrivalRoleClass = 'office' | 'admin' | 'exempt';

const MANAGEMENT_EXEMPT = (role: string) => {
  const n = role.replace(/[\s_-]+/g, '');
  return n === 'management' || n.includes('director') || n === 'superadmin' || n.startsWith('chief')
    || ['ceo', 'coo', 'cto', 'cfo', 'cxo'].includes(n);
};

const DEFAULT_OFFICE_ROLES = [
  'hr', 'finance', 'developer', 'hr_ops', 'back_office_staff', 'accountant', 'senior_accountant',
  'accounts_executive', 'accounts_excitative', 'accounts_excitative_invoice', 'finance_manager',
  'hr_onboarding', 'hr_recruitment', 'auditor', 'facility_executive', 'pantry_boy', 'iot_architect',
];

/**
 * Who the gate applies to: 'office' (gated), 'admin' (gated, may skip) or 'exempt' (never gated).
 * Management staff (roleMapping.management, management/director/CXO roles) are always exempt.
 * Office staff come from Attendance Rules → Staff Selections (roleMapping.office), with the same
 * built-in defaults the attendance engine uses when that mapping is missing.
 */
export function classifyLateArrivalRole(roleId: string, attendanceSettings: any, cfg: LateArrivalGateConfig): LateArrivalRoleClass {
  const role = String(roleId || '').trim().toLowerCase();
  if (!role || role === 'unverified') return 'exempt';

  const mapping = attendanceSettings?.missedCheckoutConfig?.roleMapping
    || attendanceSettings?.missed_checkout_config?.role_mapping
    || attendanceSettings?.missedCheckoutConfig?.role_mapping
    || attendanceSettings?.missed_checkout_config?.roleMapping
    || attendanceSettings?.roleMapping
    || {};
  const inList = (list: any) => Array.isArray(list) && list.some((r: any) => String(r).toLowerCase() === role);

  if (inList(mapping.management) || MANAGEMENT_EXEMPT(role) || cfg.exemptRoles.includes(role)) return 'exempt';
  if (cfg.skipRoles.includes(role) || inList(mapping.admin)) return 'admin';
  if (inList(mapping.office)) return 'office';
  if (inList(mapping.field) || inList(mapping.site)) return 'exempt';
  if (Array.isArray(mapping.office) && mapping.office.length) return 'exempt'; // mapping is saved and role isn't office
  if (DEFAULT_OFFICE_ROLES.includes(role)
    || /account|finance|audit|billing|office|reception|pantry|developer/.test(role)
    || role.startsWith('hr_')) return 'office';
  return 'exempt';
}

/** Minutes a Permission leave request uses (same rule as ApplyLeave's monthly pool). */
export function permissionRequestMinutes(details: any): number {
  if (!details) return 0;
  const d = details;
  const pick = (a: string, b: string) => d[a] ?? d[b];
  const toMins = (t: any) => { if (!t || typeof t !== 'string' || !t.includes(':')) return 0; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const span = (a: any, b: any) => { if (!a || !b) return 0; let v = toMins(b) - toMins(a); if (v < 0) v += 24 * 60; return v; };
  const p1 = span(pick('punchIn', 'punch_in'), pick('punchOut', 'punch_out'));
  const p2 = span(pick('punchIn2', 'punch_in2'), pick('punchOut2', 'punch_out2'));
  const brk = pick('includeBreak', 'include_break') ? span(pick('breakIn', 'break_in'), pick('breakOut', 'break_out')) : 0;
  const computed = Math.max(0, p1 + p2 - brk);
  if (computed > 0) return computed;
  return Number(pick('permissionMinutes', 'permission_minutes')) || 0;
}
