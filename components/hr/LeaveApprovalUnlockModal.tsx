import React, { useCallback, useEffect, useState } from 'react';
import { Lock, Clock, CheckCircle2, XCircle } from 'lucide-react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import { api } from '../../services/api';
import { useAuthStore } from '../../store/authStore';
import {
  LEAVE_APPROVAL_UNLOCK_HOURS,
  formatLockMonth,
  isLeaveApprovalLockedError,
  type LeaveApprovalUnlockRequest,
} from '../../utils/leaveApprovalUnlock';

interface LeaveApprovalUnlockModalProps {
  isOpen: boolean;
  onClose: () => void;
  lockMonth: string;           // YYYY-MM-01
  leaveRequestId?: string | null;
  lockMessage?: string;
}

const formatDateTime = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
};

const LeaveApprovalUnlockModal: React.FC<LeaveApprovalUnlockModalProps> = ({ isOpen, onClose, lockMonth, leaveRequestId, lockMessage }) => {
  const user = useAuthStore(s => s.user);
  const [existing, setExisting] = useState<LeaveApprovalUnlockRequest | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [justSent, setJustSent] = useState(false);

  useEffect(() => {
    if (!isOpen || !user?.id || !lockMonth) return;
    setReason('');
    setError('');
    setJustSent(false);
    setLoading(true);
    api.getMyLeaveApprovalUnlockRequest(user.id, lockMonth)
      .then(setExisting)
      .catch(() => setExisting(null))
      .finally(() => setLoading(false));
  }, [isOpen, user?.id, lockMonth]);

  const monthLabel = formatLockMonth(lockMonth);
  const isPending = existing?.status === 'pending';
  const isActive = existing?.status === 'approved' && !!existing.unlockedUntil && new Date(existing.unlockedUntil).getTime() > Date.now();
  const canRequest = !loading && !isPending && !isActive;

  const handleSubmit = async () => {
    const text = reason.trim();
    if (!text) { setError('Please enter a reason.'); return; }
    setSubmitting(true);
    setError('');
    try {
      const { request } = await api.requestLeaveApprovalUnlock(lockMonth, text, leaveRequestId);
      setExisting(request);
      setJustSent(true);
    } catch (e: any) {
      setError(e?.message || 'Failed to send the unlock request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Approval locked"
      isLoading={submitting}
      confirmButtonVariant="primary"
      confirmButtonText="Request unlock"
      onConfirm={canRequest ? handleSubmit : undefined}
    >
      <div className="space-y-4">
        <div className="flex gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
          <Lock className="h-5 w-5 flex-shrink-0 mt-0.5" />
          <p className="text-sm leading-relaxed">
            {lockMessage || `Leave approvals for ${monthLabel} are locked.`}
          </p>
        </div>

        {loading && <p className="text-sm text-muted">Checking for an existing request…</p>}

        {!loading && isPending && (
          <div className="flex gap-3 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300">
            <Clock className="h-5 w-5 flex-shrink-0 mt-0.5" />
            <div className="text-sm leading-relaxed">
              <p className="font-semibold">{justSent ? 'Unlock request sent.' : 'Your unlock request is waiting for a response.'}</p>
              <p>
                Sent {formatDateTime(existing!.createdAt)} to admins and directors. When one of them approves it, you can
                approve {monthLabel} requests for {LEAVE_APPROVAL_UNLOCK_HOURS} hours. You'll get a notification.
              </p>
            </div>
          </div>
        )}

        {!loading && isActive && (
          <div className="flex gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
            <CheckCircle2 className="h-5 w-5 flex-shrink-0 mt-0.5" />
            <p className="text-sm leading-relaxed">
              {monthLabel} is unlocked for you until {formatDateTime(existing!.unlockedUntil)}. Close this and try the approval again.
            </p>
          </div>
        )}

        {!loading && canRequest && (
          <>
            {existing?.status === 'rejected' && (
              <div className="flex gap-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                <XCircle className="h-5 w-5 flex-shrink-0 mt-0.5" />
                <p className="text-sm leading-relaxed">
                  Your last request was rejected{existing.rejectionReason ? `: ${existing.rejectionReason}` : '.'} You can send a new one.
                </p>
              </div>
            )}
            {existing?.status === 'approved' && !isActive && (
              <p className="text-sm text-muted">Your previous {LEAVE_APPROVAL_UNLOCK_HOURS}-hour unlock for {monthLabel} has ended.</p>
            )}
            <p className="text-sm text-primary-text">
              Ask admins and directors to unlock {monthLabel}. If any one of them approves, you can approve this month's
              requests for {LEAVE_APPROVAL_UNLOCK_HOURS} hours. After that it locks again.
            </p>
            <div>
              <label htmlFor="leave-unlock-reason" className="block text-sm font-medium text-primary-text mb-1">Reason</label>
              <textarea
                id="leave-unlock-reason"
                value={reason}
                onChange={e => { setReason(e.target.value); if (error) setError(''); }}
                rows={3}
                maxLength={500}
                placeholder="Why do these requests need to be approved late?"
                className="w-full rounded-lg border border-border bg-card p-2.5 text-sm text-primary-text focus:outline-none focus:ring-2 focus:ring-accent"
              />
            </div>
          </>
        )}

        {error && <p className="text-sm text-rose-600" role="alert">{error}</p>}
      </div>
    </Modal>
  );
};

export default LeaveApprovalUnlockModal;

/**
 * Hook: call `handleLockError(err)` in an approve/confirm catch block. Returns true (and opens
 * the unlock modal) when the error is the month lock, false otherwise. Render `unlockModal`.
 */
export const useLeaveApprovalUnlockPrompt = () => {
  const [state, setState] = useState<{ lockMonth: string; leaveRequestId?: string | null; message?: string } | null>(null);

  const openUnlockPrompt = useCallback((lockMonth: string, leaveRequestId?: string | null, message?: string) => {
    setState({ lockMonth, leaveRequestId, message });
  }, []);

  const handleLockError = useCallback((err: unknown): boolean => {
    if (!isLeaveApprovalLockedError(err)) return false;
    setState({ lockMonth: err.lockMonth, leaveRequestId: err.leaveRequestId, message: err.message });
    return true;
  }, []);

  const unlockModal = (
    <LeaveApprovalUnlockModal
      isOpen={!!state}
      onClose={() => setState(null)}
      lockMonth={state?.lockMonth || ''}
      leaveRequestId={state?.leaveRequestId}
      lockMessage={state?.message}
    />
  );

  return { handleLockError, openUnlockPrompt, unlockModal };
};
