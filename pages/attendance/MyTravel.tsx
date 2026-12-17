import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import AdminPageHeader from '../../components/admin/AdminPageHeader';
import Toast from '../../components/ui/Toast';
import FieldDayTable, { fmtMinutes } from '../../components/attendance/FieldDayTable';
import { useAuthStore } from '../../store/authStore';
import { getFieldDays, type FieldDaySummary } from '../../services/fieldDayService';

const monthRange = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return { from: `${month}-01`, to: `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` };
};

/** Field staff: own home-to-home days — travel, worked hours, km and reimbursement. */
const MyTravel: React.FC = () => {
  const user = useAuthStore(s => s.user);
  const [month, setMonth] = useState(format(new Date(), 'yyyy-MM'));
  const [days, setDays] = useState<FieldDaySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ message: string; type: 'error' } | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      setDays(await getFieldDays({ userId: user.id, ...monthRange(month) }));
    } catch (e: any) {
      setToast({ message: e.message || 'Could not load travel days', type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [user, month]);

  useEffect(() => { load(); }, [load]);

  const totals = useMemo(() => {
    const counted = days.filter(d => d.status !== 'rejected');
    return {
      worked: counted.reduce((s, d) => s + d.finalWorkedMinutes, 0),
      km: counted.reduce((s, d) => s + (d.approvedKm ?? d.totalKm), 0),
      approved: days.filter(d => d.status === 'approved' || d.status === 'paid').reduce((s, d) => s + d.amount, 0),
      pending: days.filter(d => d.status === 'draft').reduce((s, d) => s + d.amount, 0),
    };
  }, [days]);

  return (
    <div className="p-4 md:p-6">
      <AdminPageHeader title="My Travel">
        <input
          type="month"
          value={month}
          onChange={e => setMonth(e.target.value)}
          className="rounded-lg border border-border bg-card px-3 py-1.5 text-sm"
          aria-label="Month"
        />
      </AdminPageHeader>

      <div className="mb-4 grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          ['Worked hours', fmtMinutes(totals.worked)],
          ['Distance', `${totals.km.toFixed(1)} km`],
          ['Approved', `₹${totals.approved.toFixed(2)}`],
          ['Awaiting approval', `₹${totals.pending.toFixed(2)}`],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl border border-border bg-card p-3">
            <p className="text-xs text-muted">{label}</p>
            <p className="text-lg font-semibold text-primary-text tabular-nums">{value}</p>
          </div>
        ))}
      </div>

      {loading ? <p className="text-sm text-muted">Loading…</p> : <FieldDayTable days={days} />}

      <p className="mt-3 text-xs text-muted">
        T1 = home → first site, T2 = last site → home. Worked = Punch In → Punch Out − (T1 + T2) − breaks, plus your
        travel up to the daily allowance (90 min). A full day needs 8 worked hours, and your time inside sites must be at least 70% of first Site In → last Site Out minus breaks (or at least 6 hours). Days are saved when you end your day at home.
      </p>
      {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
    </div>
  );
};

export default MyTravel;
