/**
 * Late-arrival punch gate for office staff (see src/api/controllers/lateArrival.controller.ts).
 *
 * Only punching is locked; the rest of the app stays usable. The gate appears when a gated user
 * opens a punch screen (/attendance/check-in, /attendance/check-out), or when a punch is refused
 * by the database rule (enforce_late_arrival_gate, event 'late-arrival-blocked').
 *
 * The server decides whether the signed-in user is gated; this component only renders the
 * decision and the unlock options:
 *   1. Send a late-arrival request mail to latecomers@ (written reason, sent by the server)
 *   2. Use monthly permission hours (only when the balance covers the late time)
 *   3. Apply leave (opens Apply Leave; the gate lifts once a leave for today exists)
 *   4. Skip (admins only)
 * After the access-end time (default 19:00) punching in is locked again; someone still punched
 * in can still punch out.
 *
 * Fails open: if the status can't be fetched (offline, server down) punching is not blocked here
 * (the database rule still applies).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AlarmClock, CalendarMinus, Clock, Hourglass, LogOut, Mail, X } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { lateArrivalApi, LateArrivalStatus } from '../../services/lateArrival.api';
import { formatLateDuration } from '../../utils/lateArrivalGate';

const POLL_MS = 60_000;
const LEAVE_PATH = '/leaves/apply';
const PUNCH_PATH = '/attendance/check-in';
/** The punch screens: the only routes the gate covers. */
const PUNCH_PATHS = ['/attendance/check-in', '/attendance/check-out'];

const LateArrivalGate: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => (s as any).logout);
  const location = useLocation();
  const navigate = useNavigate();

  const [status, setStatus] = useState<LateArrivalStatus | null>(null);
  const [view, setView] = useState<'options' | 'email'>('options');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<null | 'email' | 'permission' | 'skip'>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  /** Opened because a punch was refused somewhere other than a punch screen. */
  const [forcedOpen, setForcedOpen] = useState(false);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    if (!user?.id || inFlight.current) return;
    inFlight.current = true;
    try {
      setStatus(await lateArrivalApi.getStatus());
    } catch {
      // Fail open: never lock people out because the check itself failed.
      setStatus(null);
    } finally {
      inFlight.current = false;
    }
  }, [user?.id]);

  // On sign-in, on every route change, on focus, and every minute (to catch the cutoff / end time).
  useEffect(() => { refresh(); }, [refresh, location.pathname]);
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', refresh);
    // A punch-in refused by the database rule (services/api.ts addAttendanceEvent): show the options.
    const onBlocked = () => { setForcedOpen(true); refresh(); };
    window.addEventListener('late-arrival-blocked', onBlocked);
    const t = setInterval(refresh, POLL_MS);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('late-arrival-blocked', onBlocked);
      clearInterval(t);
    };
  }, [refresh]);

  useEffect(() => {
    if (!status?.gated) { setView('options'); setError(null); setForcedOpen(false); }
  }, [status?.gated]);

  // Leaving for another screen (e.g. Apply leave) closes a gate that was opened by a refused punch.
  useEffect(() => { setForcedOpen(false); }, [location.pathname]);

  useEffect(() => {
    if (!success) return;
    const t = setTimeout(() => setSuccess(null), 6000);
    return () => clearTimeout(t);
  }, [success]);

  if (!user || !status?.gated) {
    return success ? (
      <div className="fixed bottom-6 inset-x-0 z-[9999] flex justify-center px-4 pointer-events-none">
        <div className="bg-emerald-700 text-white text-sm rounded-xl shadow-lg px-4 py-3 max-w-md">{success}</div>
      </div>
    ) : null;
  }
  const onPunchScreen = PUNCH_PATHS.some((p) => location.pathname.startsWith(p));
  // Only punching is locked: every other screen stays usable.
  if (!onPunchScreen && !forcedOpen) return null;
  // Access window over but still punched in: allow the punch-out screen.
  if (status.mode === 'expired' && status.checkedIn && onPunchScreen) return null;

  /** Close the gate and go back to the app (off the punch screen it would just reopen). */
  const close = () => {
    setView('options');
    setError(null);
    if (onPunchScreen) {
      // 'default' = the punch screen was the first page opened (no in-app page to go back to).
      if (location.key !== 'default') navigate(-1);
      else navigate('/profile', { replace: true });
    } else {
      setForcedOpen(false);
    }
  };

  const run = async (kind: 'email' | 'permission' | 'skip') => {
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'email') await lateArrivalApi.sendRequest(reason.trim());
      else if (kind === 'permission') await lateArrivalApi.usePermission();
      else await lateArrivalApi.skip();
      setSuccess(kind === 'email'
        ? `Request sent to ${status.latecomersEmail}. You can punch in until ${status.accessUntilTime}.`
        : kind === 'permission'
          ? `Permission applied. You can punch in until ${status.accessUntilTime}.`
          : 'Skipped for today. You can punch in now.');
      setReason('');
      await refresh();
    } catch (e: any) {
      setError(e?.message || 'Something went wrong. Please try again.');
      if (e?.status === 409) await refresh();
    } finally {
      setBusy(null);
    }
  };

  const minChars = status.minReasonChars || 20;
  const reasonLen = reason.trim().length;
  const perm = status.permission;
  const requestsLimit = status.requestsLimit ?? 5;
  const requestsLeft = status.requestsLeft ?? requestsLimit;
  const windowOpen = status.requestWindowOpen !== false;
  const canRequest = requestsLeft > 0 && windowOpen;
  const halfDayHours = status.halfDayHours || 4;

  return (
    <div className="fixed inset-0 z-[9999] bg-slate-900/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto" role="dialog" aria-modal="true" aria-labelledby="late-gate-title">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl overflow-hidden my-auto">
        <div className="bg-rose-600 text-white px-5 py-4 flex items-start gap-3">
          <AlarmClock className="w-7 h-7 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <h2 id="late-gate-title" className="text-lg font-bold leading-tight">
              {status.mode === 'expired' ? 'Your access for today has ended' : 'You are late to the office'}
            </h2>
            {status.mode === 'late' && (
              <p className="text-rose-50 text-sm mt-1">
                Late by <strong>{formatLateDuration(status.lateMinutes || 0)}</strong> (cutoff {status.cutoffTime})
                {status.monthLateCount ? ` · ${status.monthLateCount} late request${status.monthLateCount > 1 ? 's' : ''} this month` : ''}
              </p>
            )}
          </div>
          <button type="button" onClick={close} disabled={!!busy}
            title="Close and keep using the app (punching stays locked)"
            aria-label="Close"
            className="shrink-0 -mr-1 -mt-1 rounded-full p-1.5 text-white/90 hover:text-white hover:bg-white/15 disabled:opacity-50">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {status.mode === 'expired' ? (
            <>
              <p className="text-sm text-slate-700">
                Late-arrival punch-in is allowed until <strong>{status.accessUntilTime}</strong>. You can punch in again tomorrow.
                The rest of the app is still available.
              </p>
              {status.checkedIn && (
                <button type="button" onClick={() => navigate(PUNCH_PATH)}
                  className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold py-3">
                  <Clock className="w-5 h-5" /> Punch out
                </button>
              )}
            </>
          ) : view === 'email' ? (
            <>
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-slate-800">Late arrival request</h3>
                <button type="button" onClick={() => { setView('options'); setError(null); }} className="text-slate-400 hover:text-slate-600" aria-label="Back">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <p className="text-xs text-slate-500">To: <strong>{status.latecomersEmail}</strong> · a copy goes to your email</p>
              <label className="block">
                <span className="text-sm font-semibold text-slate-700">Reason for coming late <span className="text-rose-600">*</span></span>
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value.slice(0, 500))}
                  rows={5}
                  autoFocus
                  placeholder="Describe why you are late today…"
                  className="mt-1 w-full rounded-xl border border-slate-300 focus:border-emerald-600 focus:ring-emerald-600 text-sm p-3 text-slate-800"
                />
              </label>
              <div className="flex justify-between text-xs">
                <span className={reasonLen < minChars ? 'text-rose-600' : 'text-emerald-700'}>Minimum {minChars} characters</span>
                <span className="text-slate-400">{reason.length}/500</span>
              </div>
              <p className="text-xs text-slate-500">Request {(status.requestsUsed || 0) + 1} of {requestsLimit} this month.</p>
              <button type="button" disabled={reasonLen < minChars || !canRequest || !!busy} onClick={() => run('email')}
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white font-semibold py-3">
                <Mail className="w-5 h-5" /> {busy === 'email' ? 'Sending…' : 'Send request'}
              </button>
            </>
          ) : (
            <>
              <p className="text-sm text-slate-700">
                You need to seek permission from the management before you can punch in.
                Choose one of the options below; once it is done you can punch in. The rest of the app is still available.
              </p>
              {status.afterHours && (
                <p className="text-xs rounded-lg bg-amber-50 border border-amber-200 text-amber-800 p-2">
                  It is past {status.accessUntilTime}. You can't punch in today; only leave can be applied.
                </p>
              )}

              <div className="space-y-2">
                {!status.afterHours && (
                  <OptionButton icon={<Mail className="w-5 h-5" />} title="Send request to management"
                    subtitle={!windowOpen
                      ? `Requests can only be sent between ${status.cutoffTime} and ${status.requestWindowEnd}. Use permission hours or apply leave.`
                      : requestsLeft > 0
                        ? `Write your reason; it is emailed to ${status.latecomersEmail} · ${requestsLeft} of ${requestsLimit} requests left this month`
                        : `You have used all ${requestsLimit} requests this month. Use permission hours or apply leave.`}
                    onClick={() => { setView('email'); setError(null); }} disabled={!canRequest || !!busy} />
                )}
                {!status.afterHours && (
                  <OptionButton icon={<Hourglass className="w-5 h-5" />} title="Use my permission hours"
                    subtitle={perm?.eligible
                      ? `Uses ${formatLateDuration(status.lateMinutes || 0)} · ${formatLateDuration(perm.remainingMins)} left this month`
                      : perm?.reason || 'Not available'}
                    onClick={() => run('permission')} disabled={!perm?.eligible || !!busy} busy={busy === 'permission'} />
                )}
                <OptionButton icon={<CalendarMinus className="w-5 h-5" />} title="Apply leave"
                  subtitle={`Half day: work at least ${halfDayHours} hours today to be paid for the worked half. A leave applied here can't be withdrawn by you; only HR/admin can.`}
                  onClick={() => navigate(`${LEAVE_PATH}?startDate=${status.today}`)} disabled={!!busy} />
                {status.canSkip && (
                  <OptionButton icon={<X className="w-5 h-5" />} title="Skip (admin)"
                    subtitle="Allow punch-in without a request; this is still recorded"
                    onClick={() => run('skip')} disabled={!!busy} busy={busy === 'skip'} />
                )}
              </div>
            </>
          )}

          {error && <p className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2">{error}</p>}

          {typeof logout === 'function' && (
            <button type="button" onClick={() => logout()} className="w-full flex items-center justify-center gap-2 text-xs text-slate-500 hover:text-slate-700 pt-1">
              <LogOut className="w-4 h-4" /> Log out
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

const OptionButton: React.FC<{ icon: React.ReactNode; title: string; subtitle: string; onClick: () => void; disabled?: boolean; busy?: boolean }> =
  ({ icon, title, subtitle, onClick, disabled, busy }) => (
    <button type="button" onClick={onClick} disabled={disabled}
      className="w-full text-left flex items-start gap-3 rounded-xl border border-slate-200 hover:border-emerald-600 hover:bg-emerald-50 disabled:opacity-50 disabled:hover:bg-white disabled:hover:border-slate-200 disabled:cursor-not-allowed p-3 transition-colors">
      <span className="text-emerald-700 mt-0.5">{icon}</span>
      <span>
        <span className="block font-semibold text-slate-800 text-sm">{busy ? 'Please wait…' : title}</span>
        <span className="block text-xs text-slate-500 mt-0.5">{subtitle}</span>
      </span>
    </button>
  );

export default LateArrivalGate;
