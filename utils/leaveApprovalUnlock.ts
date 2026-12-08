/**
 * Leave approval month-lock unlock requests.
 *
 * Approvals for a month lock after the 30th. An approver can ask admins/directors to unlock
 * the month; the first approval opens it for that approver for 48 hours.
 */

export const LEAVE_APPROVAL_UNLOCK_HOURS = 48;

/** Thrown by the approve/confirm APIs when the month is locked for this approver. */
export class LeaveApprovalLockedError extends Error {
  readonly lockMonth: string;
  readonly leaveRequestId: string;
  constructor(message: string, lockMonth: string, leaveRequestId: string) {
    super(message);
    this.name = 'LeaveApprovalLockedError';
    this.lockMonth = lockMonth;
    this.leaveRequestId = leaveRequestId;
  }
}

export const isLeaveApprovalLockedError = (err: unknown): err is LeaveApprovalLockedError =>
  err instanceof LeaveApprovalLockedError ||
  (!!err && typeof err === 'object' && (err as any).name === 'LeaveApprovalLockedError' && !!(err as any).lockMonth);

export interface LeaveApprovalUnlockRequest {
  id: string;
  requestedBy: string;
  requesterName?: string;
  requesterPhotoUrl?: string | null;
  lockMonth: string; // YYYY-MM-01
  leaveRequestId?: string | null;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  respondedBy?: string | null;
  respondedAt?: string | null;
  rejectionReason?: string | null;
  unlockedUntil?: string | null;
  createdAt: string;
}

/** "2026-11-01" -> "November 2026" */
export const formatLockMonth = (lockMonth: string): string => {
  const m = String(lockMonth || '').match(/^(\d{4})-(\d{2})/);
  if (!m) return lockMonth;
  const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return `${names[Number(m[2]) - 1] || m[2]} ${m[1]}`;
};

export const isLeaveUnlockApproverRole = (role?: string | null): boolean => {
  const r = String(role || '').toLowerCase();
  return ['admin', 'super_admin', 'superadmin', 'developer'].includes(r) || r.includes('director');
};
