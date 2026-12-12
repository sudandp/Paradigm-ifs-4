import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import {
  FileSpreadsheet, FileText, Gift, ListChecks, UserCheck, Users, Clock, UserX, RefreshCw, CheckCircle2, Undo2,
} from 'lucide-react';
import { hrmApi, HrmReportRow } from '../../../services/hrm.api';
import { useAuthStore } from '../../../store/authStore';
import {
  ReportKey, REPORT_META, buildReport, downloadExcel, downloadPdf, bonusInfo, joiningDateOf, BONUS_STATUS_LABEL, BonusStatus,
} from './hrReportBuilders';

interface Props {
  section: 'reports' | 'bonus';
  startDate: string;
  endDate: string;
  isMobile: boolean;
}

const ICONS: Record<ReportKey, React.ElementType> = {
  bonus: Gift,
  register: ListChecks,
  joiners: UserCheck,
  recruiters: Users,
  followups: Clock,
  rejections: UserX,
};

const ORDER: ReportKey[] = ['bonus', 'register', 'joiners', 'recruiters', 'followups', 'rejections'];

const STATUS_CHIP: Record<BonusStatus, string> = {
  paid: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  due: 'bg-amber-50 text-amber-700 border-amber-200',
  probation: 'bg-sky-50 text-sky-700 border-sky-200',
  no_date: 'bg-slate-50 text-slate-500 border-slate-200',
};

const HrReportsPanel: React.FC<Props> = ({ section, startDate, endDate, isMobile }) => {
  const { user } = useAuthStore();
  const isAdmin = ['admin', 'super_admin', 'superadmin'].includes(String(user?.roleId || user?.role || '').toLowerCase());

  const [rows, setRows] = useState<HrmReportRow[]>([]);
  const [includesBank, setIncludesBank] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null); // `${key}:${kind}` or `paid:${id}`

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await hrmApi.getReportDataset();
      setRows(res.rows || []);
      setIncludesBank(!!res.includesBankDetails);
    } catch (e: any) {
      setError(e?.message || 'Failed to load report data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const reports = useMemo(() => {
    const out = {} as Record<ReportKey, ReturnType<typeof buildReport>>;
    ORDER.forEach((k) => { out[k] = buildReport(k, rows, startDate, endDate, includesBank); });
    return out;
  }, [rows, startDate, endDate, includesBank]);

  const handleDownload = async (key: ReportKey, kind: 'xlsx' | 'pdf') => {
    setBusy(`${key}:${kind}`);
    try {
      const report = reports[key];
      if (kind === 'xlsx') await downloadExcel(report);
      else await downloadPdf(report);
      toast.success(`${report.title} downloaded`);
    } catch (e: any) {
      console.error(e);
      toast.error(`Download failed${e?.message ? `: ${e.message}` : ''}`);
    } finally {
      setBusy(null);
    }
  };

  // Bonus tracker: joined referrals in the joining-date range, due first.
  const bonusRows = useMemo(() => {
    const order: Record<BonusStatus, number> = { due: 0, probation: 1, no_date: 2, paid: 3 };
    return rows
      .filter((r) => r.current_stage === 'joined')
      .filter((r) => {
        const d = (joiningDateOf(r) || '').slice(0, 10);
        if (!startDate && !endDate) return true;
        if (!d) return false;
        return (!startDate || d >= startDate) && (!endDate || d <= endDate);
      })
      .map((r) => ({ r, b: bonusInfo(r) }))
      .sort((a, b) => order[a.b.status] - order[b.b.status]);
  }, [rows, startDate, endDate]);

  const togglePaid = async (row: HrmReportRow, paid: boolean) => {
    if (paid && !window.confirm(`Mark the referral bonus for ${row.candidate_name} (referred by ${row.referrer_name}) as paid today?`)) return;
    setBusy(`paid:${row.id}`);
    try {
      await hrmApi.markBonusPaid([row.id], paid);
      setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, bonus_paid_at: paid ? new Date().toISOString() : null } : r)));
      toast.success(paid ? 'Bonus marked as paid' : 'Payment mark removed');
    } catch (e: any) {
      toast.error(e?.message || 'Failed to update bonus');
    } finally {
      setBusy(null);
    }
  };

  const card = isMobile ? 'bg-[#092c19] border border-[#134426]' : 'bg-white border border-border shadow-sm';
  const titleCls = isMobile ? 'text-white' : 'text-primary-text';
  const mutedCls = isMobile ? 'text-[#7D967B]' : 'text-muted';
  const btn = 'inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';

  return (
    <div className="space-y-6">
      {/* Downloadable reports */}
      {section === 'reports' && <div className={`rounded-2xl p-5 md:p-6 ${card}`}>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div>
            <h2 className={`text-base md:text-lg font-bold ${titleCls}`}>Download Reports</h2>
            <p className={`text-xs ${mutedCls}`}>
              Uses the date range above. Excel files have filters on every column; PDFs are print-ready A4 landscape.
            </p>
          </div>
          <button onClick={load} disabled={loading} className={`${btn} ${isMobile ? 'text-white/70 hover:bg-white/10' : 'text-muted hover:bg-page'}`}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Reload data
          </button>
        </div>

        {error ? (
          <div className="rounded-xl border border-red-200 bg-red-50 text-red-700 text-sm p-4">{error}</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {ORDER.map((key) => {
              const Icon = ICONS[key];
              const meta = REPORT_META[key];
              const report = reports[key];
              return (
                <div key={key} className={`flex flex-col rounded-xl p-4 ${isMobile ? 'bg-white/5 border border-[#134426]' : 'bg-page/60 border border-border'}`}>
                  <div className="flex items-start gap-3">
                    <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${key === 'bonus' ? 'bg-amber-500/15 text-amber-600' : 'bg-emerald-500/10 text-emerald-700'}`}>
                      <Icon className="w-4.5 h-4.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className={`text-sm font-bold ${titleCls}`}>{meta.title}</h3>
                        <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${isMobile ? 'bg-white/10 text-white/80' : 'bg-white border border-border text-primary-text'}`}>
                          {loading ? '…' : `${report.rows.length} ${key === 'recruiters' ? 'rows' : 'records'}`}
                        </span>
                      </div>
                      <p className={`text-xs mt-1 leading-relaxed ${mutedCls}`}>{meta.description}</p>
                      <p className={`text-[11px] mt-1.5 font-medium ${isMobile ? 'text-white/40' : 'text-slate-400'}`}>{meta.dateBasis}</p>
                    </div>
                  </div>
                  <div className="flex gap-2 mt-4 pt-3 border-t border-dashed border-border/70">
                    <button
                      onClick={() => handleDownload(key, 'xlsx')}
                      disabled={loading || !!busy}
                      className={`${btn} flex-1 bg-emerald-700 hover:bg-emerald-600 text-white`}
                    >
                      {busy === `${key}:xlsx` ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
                      Excel
                    </button>
                    <button
                      onClick={() => handleDownload(key, 'pdf')}
                      disabled={loading || !!busy}
                      className={`${btn} flex-1 ${isMobile ? 'bg-white/5 text-white border border-[#134426] hover:bg-white/10' : 'bg-white text-red-700 border border-red-200 hover:bg-red-50'}`}
                    >
                      {busy === `${key}:pdf` ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
                      PDF
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>}

      {/* Referral bonus tracker */}
      {section === 'bonus' && <div className={`rounded-2xl p-5 md:p-6 ${card}`}>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className={`text-base md:text-lg font-bold ${titleCls}`}>Referral Bonus Tracker</h2>
            <p className={`text-xs ${mutedCls}`}>
              The bonus is due once a referred candidate completes {90} days after joining.
              {isAdmin ? ' Mark each bonus as paid after the referrer is paid.' : ' Only admins can mark bonuses as paid.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-[11px] font-bold">
            {(['due', 'probation', 'paid'] as BonusStatus[]).map((s) => (
              <span key={s} className={`px-2.5 py-1 rounded-full border ${STATUS_CHIP[s]}`}>
                {BONUS_STATUS_LABEL[s]}: {bonusRows.filter((x) => x.b.status === s).length}
              </span>
            ))}
          </div>
        </div>

        {loading ? (
          <p className={`text-sm ${mutedCls}`}>Loading…</p>
        ) : bonusRows.length === 0 ? (
          <p className={`text-sm ${mutedCls}`}>No joined referrals in this period.</p>
        ) : (
          <div className="overflow-x-auto -mx-2">
            <table className="w-full text-sm min-w-[820px]">
              <thead>
                <tr className={`text-left text-[11px] uppercase tracking-wider ${mutedCls}`}>
                  <th className="px-2 py-2 font-bold">Referrer</th>
                  <th className="px-2 py-2 font-bold">Candidate</th>
                  <th className="px-2 py-2 font-bold">Joined</th>
                  <th className="px-2 py-2 font-bold">Probation ends</th>
                  <th className="px-2 py-2 font-bold">Status</th>
                  {includesBank && <th className="px-2 py-2 font-bold">Pay to</th>}
                  {isAdmin && <th className="px-2 py-2 font-bold text-right">Action</th>}
                </tr>
              </thead>
              <tbody>
                {bonusRows.map(({ r, b }) => (
                  <tr key={r.id} className={`border-t ${isMobile ? 'border-[#134426]' : 'border-border'}`}>
                    <td className="px-2 py-2.5">
                      <div className={`font-semibold ${titleCls}`}>{r.referrer_name || '—'}</div>
                      <div className={`text-xs ${mutedCls}`}>{r.referrer_mobile || ''}{r.employee_id ? ` · ${r.employee_id}` : ''}</div>
                    </td>
                    <td className="px-2 py-2.5">
                      <div className={`font-semibold ${titleCls}`}>{r.candidate_name || '—'}</div>
                      <div className={`text-xs ${mutedCls}`}>{r.candidate_role || ''}{r.site_location ? ` · ${r.site_location}` : ''}</div>
                    </td>
                    <td className={`px-2 py-2.5 whitespace-nowrap ${titleCls}`}>{b.joined ? b.joined.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}</td>
                    <td className={`px-2 py-2.5 whitespace-nowrap ${titleCls}`}>{b.probationEnd ? b.probationEnd.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}</td>
                    <td className="px-2 py-2.5">
                      <span className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full border ${STATUS_CHIP[b.status]}`}>
                        {b.status === 'probation' ? `In probation · ${b.daysLeft}d left` : BONUS_STATUS_LABEL[b.status]}
                      </span>
                      {r.bonus_paid_at && (
                        <div className={`text-[11px] mt-0.5 ${mutedCls}`}>
                          on {new Date(r.bonus_paid_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                        </div>
                      )}
                    </td>
                    {includesBank && (
                      <td className={`px-2 py-2.5 text-xs ${mutedCls}`}>
                        {r.upi_id ? <div>UPI: {r.upi_id}</div> : null}
                        {r.account_number ? <div>{r.bank_name || 'Bank'} · {r.account_number}{r.ifsc_code ? ` · ${r.ifsc_code}` : ''}</div> : null}
                        {!r.upi_id && !r.account_number ? <span className="text-amber-600">No payment details</span> : null}
                      </td>
                    )}
                    {isAdmin && (
                      <td className="px-2 py-2.5 text-right">
                        {b.status === 'paid' ? (
                          <button
                            onClick={() => togglePaid(r, false)}
                            disabled={!!busy}
                            className={`${btn} ${isMobile ? 'text-white/60 hover:bg-white/10' : 'text-muted hover:bg-page'}`}
                            title="Remove the paid mark"
                          >
                            {busy === `paid:${r.id}` ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Undo2 className="w-3.5 h-3.5" />}
                            Undo
                          </button>
                        ) : (
                          <button
                            onClick={() => togglePaid(r, true)}
                            disabled={!!busy || b.status !== 'due'}
                            className={`${btn} bg-emerald-700 hover:bg-emerald-600 text-white`}
                            title={b.status === 'due' ? 'Record that the bonus has been paid' : 'Available once probation is complete'}
                          >
                            {busy === `paid:${r.id}` ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                            Mark paid
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>}
    </div>
  );
};

export default HrReportsPanel;
