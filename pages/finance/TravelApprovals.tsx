import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import { CheckCircle2, XCircle, RotateCw, Pencil } from 'lucide-react';
import AdminPageHeader from '../../components/admin/AdminPageHeader';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import Toast from '../../components/ui/Toast';
import FieldDayTable from '../../components/attendance/FieldDayTable';
import { useSettingsStore } from '../../store/settingsStore';
import {
  getFieldDays,
  reviewFieldDays,
  rollupApprovedMonth,
  computeAndSaveFieldDay,
  type FieldDaySummary,
  type FieldDayStatus,
} from '../../services/fieldDayService';

const monthRange = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return { from: `${month}-01`, to: `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` };
};

type ToastState = { message: string; type: 'success' | 'error' | 'info' } | null;

/**
 * Finance / managers: review home-to-home field days, override km with a reason,
 * approve or reject, then roll the approved days up into the monthly reimbursement claim
 * that payroll reads.
 */
const TravelApprovals: React.FC = () => {
  const fieldRules = useSettingsStore(s => (s.attendance as any)?.field);
  const [month, setMonth] = useState(format(new Date(), 'yyyy-MM'));
  const [status, setStatus] = useState<FieldDayStatus | ''>('draft');
  const [days, setDays] = useState<FieldDaySummary[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastState>(null);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [editing, setEditing] = useState<FieldDaySummary | null>(null);
  const [kmInput, setKmInput] = useState('');
  const [kmReason, setKmReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDays(await getFieldDays({ ...monthRange(month), status: status || undefined }));
      setSelected(new Set());
    } catch (e: any) {
      setToast({ message: e.message || 'Could not load field days', type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [month, status]);

  useEffect(() => { load(); }, [load]);

  const chosen = useMemo(() => days.filter(d => selected.has(d.id)), [days, selected]);
  const toggle = (id: string) =>
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () =>
    setSelected(prev => (days.every(d => prev.has(d.id)) ? new Set() : new Set(days.map(d => d.id))));

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try {
      setToast({ message: await fn(), type: 'success' });
      await load();
    } catch (e: any) {
      setToast({ message: e.message || 'Action failed', type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const approve = () =>
    run(async () => {
      await reviewFieldDays(chosen, 'approved');
      return `Approved ${chosen.length} day(s)`;
    });

  const reject = () =>
    run(async () => {
      await reviewFieldDays(chosen, 'rejected', { note: note.trim() || undefined });
      setRejecting(false);
      setNote('');
      return `Rejected ${chosen.length} day(s)`;
    });

  const saveKm = () => {
    if (!editing) return;
    const km = Number(kmInput);
    if (!Number.isFinite(km) || km < 0) {
      setToast({ message: 'Enter a valid distance', type: 'error' });
      return;
    }
    if (!kmReason.trim()) {
      setToast({ message: 'A reason is required to change the distance', type: 'error' });
      return;
    }
    run(async () => {
      await reviewFieldDays([editing], 'approved', { approvedKm: km, overrideReason: kmReason.trim(), note: kmReason.trim() });
      setEditing(null);
      return `Approved at ${km} km`;
    });
  };

  const recompute = (d: FieldDaySummary) =>
    run(async () => {
      const { resolveEffectiveRules } = await import('../../services/ruleEngine');
      const { travelRules } = await resolveEffectiveRules({ userId: d.userId, staffCategory: 'field' });
      await computeAndSaveFieldDay({
        userId: d.userId,
        workDate: d.workDate,
        allowanceMinutes: Number(fieldRules?.homeTravelAllowanceMinutes ?? 90),
        travelRules,
      });
      return `Recomputed ${d.workDate}`;
    });

  const rollup = () =>
    run(async () => {
      const approvedDays = await getFieldDays({ ...monthRange(month), status: 'approved' });
      const userIds = [...new Set(approvedDays.map(d => d.userId))];
      let total = 0;
      for (const id of userIds) total += await rollupApprovedMonth(id, month);
      return `Monthly claims updated for ${userIds.length} employee(s): ₹${total.toFixed(2)}`;
    });

  return (
    <div className="p-4 md:p-6">
      <AdminPageHeader title="Travel Approvals">
        <input
          type="month"
          value={month}
          onChange={e => setMonth(e.target.value)}
          className="rounded-lg border border-border bg-card px-3 py-1.5 text-sm"
          aria-label="Month"
        />
        <select
          value={status}
          onChange={e => setStatus(e.target.value as FieldDayStatus | '')}
          className="rounded-lg border border-border bg-card px-3 py-1.5 text-sm"
          aria-label="Status"
        >
          <option value="draft">Awaiting approval</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
          <option value="paid">Paid</option>
          <option value="">All</option>
        </select>
        <Button variant="outline" onClick={rollup} disabled={busy}>Update monthly claims</Button>
      </AdminPageHeader>

      {chosen.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3">
          <span className="text-sm text-primary-text">{chosen.length} selected</span>
          <Button onClick={approve} disabled={busy}><CheckCircle2 className="mr-1 h-4 w-4" />Approve</Button>
          <Button variant="danger" onClick={() => setRejecting(true)} disabled={busy}><XCircle className="mr-1 h-4 w-4" />Reject</Button>
        </div>
      )}

      {loading ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <FieldDayTable
          days={days}
          showUser
          selected={selected}
          onToggle={toggle}
          onToggleAll={toggleAll}
          rowActions={d => (
            <div className="flex gap-1">
              <button
                type="button"
                className="rounded p-1 text-muted hover:text-primary-text disabled:opacity-40"
                title="Change distance and approve"
                disabled={busy || d.status === 'paid'}
                onClick={() => { setEditing(d); setKmInput(String(d.approvedKm ?? d.totalKm)); setKmReason(d.kmOverrideReason ?? ''); }}
              >
                <Pencil className="h-4 w-4" />
              </button>
              <button
                type="button"
                className="rounded p-1 text-muted hover:text-primary-text disabled:opacity-40"
                title="Recompute from punches and GPS"
                disabled={busy || d.status !== 'draft'}
                onClick={() => recompute(d)}
              >
                <RotateCw className="h-4 w-4" />
              </button>
            </div>
          )}
        />
      )}

      <Modal isOpen={rejecting} onClose={() => setRejecting(false)} title={`Reject ${chosen.length} day(s)`} hideFooter>
        <textarea
          value={note}
          onChange={e => setNote(e.target.value)}
          placeholder="Reason (shown to the employee)"
          className="w-full rounded-lg border border-border bg-card p-2 text-sm"
          rows={3}
        />
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setRejecting(false)}>Cancel</Button>
          <Button variant="danger" onClick={reject} disabled={busy}>Reject</Button>
        </div>
      </Modal>

      <Modal isOpen={!!editing} onClose={() => setEditing(null)} title="Change distance" hideFooter>
        {editing && (
          <div className="space-y-3">
            <p className="text-sm text-muted">
              {editing.userName} · {editing.workDate} · GPS {editing.totalKm.toFixed(2)} km
              {editing.ratePerKm != null && ` · ₹${editing.ratePerKm}/km`}
            </p>
            <input
              type="number"
              min="0"
              step="0.1"
              value={kmInput}
              onChange={e => setKmInput(e.target.value)}
              className="w-full rounded-lg border border-border bg-card p-2 text-sm"
              aria-label="Approved km"
            />
            <textarea
              value={kmReason}
              onChange={e => setKmReason(e.target.value)}
              placeholder="Reason for the change (required)"
              className="w-full rounded-lg border border-border bg-card p-2 text-sm"
              rows={2}
            />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
              <Button onClick={saveKm} disabled={busy}>Approve with this distance</Button>
            </div>
          </div>
        )}
      </Modal>

      {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
    </div>
  );
};

export default TravelApprovals;
