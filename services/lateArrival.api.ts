/** Client for the late-arrival gate (server: src/api/controllers/lateArrival.controller.ts). */
import { supabase } from './supabase';
import { apiFetch } from '../utils/apiClient';

export interface LateArrivalRequestRow {
  id: string;
  user_id: string;
  request_date: string;
  late_minutes: number;
  method: 'email' | 'permission' | 'leave' | 'skip' | 'offline';
  reason: string | null;
  leave_request_id: string | null;
  email_message_id: string | null;
  email_sent_at: string | null;
  access_until: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  created_at: string;
  // list endpoint extras
  user_name?: string;
  user_email?: string;
  user_role?: string;
  reviewer_name?: string;
  month_count?: number;
}

export interface LateArrivalPermissionInfo {
  eligible: boolean;
  reason: string | null;
  poolMins: number;
  usedMins: number;
  remainingMins: number;
  countUsed: number;
  maxCount: number;
}

export interface LateArrivalStatus {
  gated: boolean;
  mode?: 'late' | 'expired';
  reason?: string;
  cutoffTime: string;
  accessUntilTime: string;
  today: string;
  lateMinutes?: number;
  afterHours?: boolean;
  canSkip?: boolean;
  latecomersEmail?: string;
  minReasonChars?: number;
  permission?: LateArrivalPermissionInfo;
  monthLateCount?: number;
  /** Late-request mails sent this month / allowed per month / still allowed. */
  requestsUsed?: number;
  requestsLimit?: number;
  requestsLeft?: number;
  /** Request mails can be sent only until this time (HH:mm IST); requestWindowOpen = still possible now. */
  requestWindowEnd?: string;
  requestWindowOpen?: boolean;
  /** Hours to work on a half-day leave day for the worked half to be paid. */
  halfDayHours?: number;
  checkedIn?: boolean;
  request?: LateArrivalRequestRow;
}

/** While an admin is impersonating ("Viewing as …"), evaluate the gate for that user. */
function actAsHeader(): Record<string, string> {
  try {
    const raw = localStorage.getItem('paradigm_impersonation_session');
    const parsed = raw ? JSON.parse(raw) : null;
    const id = parsed?.isImpersonating ? parsed?.targetUser?.id : null;
    return id ? { 'X-Act-As-User': String(id) } : {};
  } catch {
    return {};
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await apiFetch(`/api/hrm/late-arrival${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session?.access_token || ''}`,
      ...actAsHeader(),
      ...(init?.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(body?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return body as T;
}

export const lateArrivalApi = {
  getStatus: () => call<LateArrivalStatus>('/status'),
  sendRequest: (reason: string) => call<{ success: true; request: LateArrivalRequestRow }>('/request', { method: 'POST', body: JSON.stringify({ reason }) }),
  usePermission: () => call<{ success: true; request: LateArrivalRequestRow }>('/permission', { method: 'POST', body: '{}' }),
  skip: () => call<{ success: true; request: LateArrivalRequestRow }>('/skip', { method: 'POST', body: '{}' }),
  list: (month: string) => call<{ month: string; requests: LateArrivalRequestRow[] }>(`?month=${encodeURIComponent(month)}`),
  review: (id: string, status: 'approved' | 'rejected', note?: string) =>
    call<{ success: true; request: LateArrivalRequestRow }>(`/${id}/review`, { method: 'PATCH', body: JSON.stringify({ status, note }) }),
  /** Management: edit status / late minutes / reason / review note. */
  edit: (id: string, patch: { status?: 'pending' | 'approved' | 'rejected'; late_minutes?: number; reason?: string | null; review_note?: string | null }) =>
    call<{ success: true; request: LateArrivalRequestRow }>(`/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  /** Management: delete the record (a permission also withdraws its request and removes its punches). */
  remove: (id: string) =>
    call<{ success: true; withdrawnLeave: boolean; removedPunches: number }>(`/${id}`, { method: 'DELETE' }),
  /** Management: add a record for a late day the gate never saw. */
  create: (row: { user_id: string; request_date: string; method: 'email' | 'leave' | 'skip' | 'offline'; status: 'pending' | 'approved' | 'rejected'; late_minutes: number; reason?: string | null; review_note?: string | null }) =>
    call<{ success: true; request: LateArrivalRequestRow }>('/manage', { method: 'POST', body: JSON.stringify(row) }),
  /** Management: apply the rule later (auto-approved permission if the monthly hours cover it). */
  applyRule: (user_id: string, request_date: string) =>
    call<{ success: true; request: LateArrivalRequestRow; lateMinutes: number; from: string; to: string; punchError?: string | null }>('/apply-rule', { method: 'POST', body: JSON.stringify({ user_id, request_date }) }),
  /** Management: re-run the Paradigm AI auto-approval on a late-arrival permission. */
  retrigger: (id: string) =>
    call<{ success: true; request: LateArrivalRequestRow; alreadyApproved: boolean; addedPunches: number; punchError?: string | null }>(`/${id}/retrigger`, { method: 'POST', body: '{}' }),
};
