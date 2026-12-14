/** Management view of late-arrival requests: month filter, per-person monthly count, approve / reject. */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlarmClock, Check, X } from 'lucide-react';
import { lateArrivalApi, LateArrivalRequestRow } from '../../services/lateArrival.api';
import { formatLateDuration, nowInIST } from '../../utils/lateArrivalGate';

const METHOD_LABEL: Record<string, string> = {
  email: 'Request mail',
  permission: 'Permission',
  leave: 'Leave',
  skip: 'Skipped (admin)',
  offline: 'Offline punch (flagged)',
};

const STATUS_CLS: Record<string, string> = {
  pending: 'bg-amber-50 text-amber-700 border-amber-200',
  approved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  rejected: 'bg-rose-50 text-rose-700 border-rose-200',
};

const LateArrivalRequestsPage: React.FC = () => {
  const [month, setMonth] = useState(nowInIST().dateStr.slice(0, 7));
  const [rows, setRows] = useState<LateArrivalRequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows((await lateArrivalApi.list(month)).requests);
    } catch (e: any) {
      setError(e?.message || 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? rows.filter((r) => `${r.user_name} ${r.user_email}`.toLowerCase().includes(q)) : rows;
  }, [rows, search]);

  const perPerson = useMemo(() => {
    const m = new Map<string, { name: string; count: number }>();
    rows.forEach((r) => {
      const cur = m.get(r.user_id) || { name: r.user_name || r.user_email || r.user_id, count: 0 };
      cur.count += 1;
      m.set(r.user_id, cur);
    });
    return [...m.values()].sort((a, b) => b.count - a.count);
  }, [rows]);

  const review = async (row: LateArrivalRequestRow, status: 'approved' | 'rejected') => {
    let note: string | undefined;
    if (status === 'rejected') {
      const n = window.prompt('Reason for rejecting (optional):');
      if (n === null) return;
      note = n || undefined;
    }
    setBusyId(row.id);
    try {
      const { request } = await lateArrivalApi.review(row.id, status, note);
      setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, ...request } : r)));
    } catch (e: any) {
      setError(e?.message || 'Failed to update');
    } finally {
      setBusyId(null);
    }
  };

  const fmtTime = (iso: string | null) => iso
    ? new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date(iso))
    : '—';

  return (
    <div className="p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-primary-text flex items-center gap-2"><AlarmClock className="w-6 h-6" />Late Arrival Requests</h1>
          <p className="text-sm text-muted">Office staff who unlocked the app after the cutoff, and how.</p>
        </div>
        <div className="flex gap-2">
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="rounded-lg border border-border bg-card px-3 py-2 text-sm" />
          <input placeholder="Search employee" value={search} onChange={(e) => setSearch(e.target.value)} className="rounded-lg border border-border bg-card px-3 py-2 text-sm" />
        </div>
      </div>

      {error && <p className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2">{error}</p>}

      {perPerson.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {perPerson.slice(0, 12).map((p) => (
            <span key={p.name} className={`text-xs rounded-full border px-3 py-1 ${p.count >= 3 ? 'border-rose-300 text-rose-700 bg-rose-50' : 'border-border text-primary-text'}`}>
              {p.name}: <strong>{p.count}</strong>
            </span>
          ))}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full text-sm">
          <thead className="bg-page text-muted text-xs uppercase">
            <tr>
              <th className="text-left px-3 py-2">Date</th>
              <th className="text-left px-3 py-2">Employee</th>
              <th className="text-left px-3 py-2">Late by</th>
              <th className="text-left px-3 py-2">Unlocked via</th>
              <th className="text-left px-3 py-2">Reason</th>
              <th className="text-left px-3 py-2">This month</th>
              <th className="text-left px-3 py-2">Status</th>
              <th className="text-left px-3 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={8} className="px-3 py-6 text-center text-muted">Loading…</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={8} className="px-3 py-6 text-center text-muted">No late arrival requests for this month.</td></tr>
            ) : filtered.map((r) => (
              <tr key={r.id} className="border-t border-border align-top">
                <td className="px-3 py-2 whitespace-nowrap">{r.request_date}<div className="text-xs text-muted">{fmtTime(r.created_at)}</div></td>
                <td className="px-3 py-2"><div className="font-medium text-primary-text">{r.user_name}</div><div className="text-xs text-muted">{r.user_email}</div></td>
                <td className="px-3 py-2 whitespace-nowrap">{formatLateDuration(r.late_minutes)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{METHOD_LABEL[r.method] || r.method}</td>
                <td className="px-3 py-2 max-w-xs"><div className="whitespace-pre-wrap break-words text-primary-text">{r.reason || '—'}</div>
                  {r.review_note && <div className="text-xs text-muted mt-1">Note: {r.review_note}</div>}</td>
                <td className="px-3 py-2">{r.month_count}</td>
                <td className="px-3 py-2">
                  <span className={`inline-flex px-2 py-0.5 rounded-full border text-xs font-semibold capitalize ${STATUS_CLS[r.status] || ''}`}>{r.status}</span>
                  {r.reviewer_name && <div className="text-xs text-muted mt-1">by {r.reviewer_name}</div>}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {r.status === 'pending' && (
                    <div className="flex gap-1">
                      <button type="button" disabled={busyId === r.id} onClick={() => review(r, 'approved')} title="Approve"
                        className="p-1.5 rounded-lg border border-emerald-200 text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"><Check className="w-4 h-4" /></button>
                      <button type="button" disabled={busyId === r.id} onClick={() => review(r, 'rejected')} title="Reject"
                        className="p-1.5 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 disabled:opacity-50"><X className="w-4 h-4" /></button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default LateArrivalRequestsPage;
