import { useDialog } from '../../hooks/useDialog';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import hotToast from 'react-hot-toast';
import {
  AlertTriangle, ArrowLeft, BadgeCheck, Pencil, Trash2, Undo2, CheckCircle2, Clock, CreditCard, Eye, FileSpreadsheet, KeyRound, Loader2, Printer, RefreshCw,
  RotateCcw, Search, Send, Server, Settings, UserPlus, X, XCircle,
} from 'lucide-react';
import { api } from '@/services/api';
import { idCardService, type IdCardCandidate, type IdCardJob, type IdCardJobStatus, type IdCardSettings } from '@/services/idCardService';
import { buildIdCardData, printCardsInBrowser, renderIdCard, type PrintAdjustments } from '@/utils/idCardRenderer';
import { ConsumablesPanel, PrintQualityPanel } from '@/components/idcard/IdCardConsumables';
import EpfoImportDialog from '@/components/idcard/EpfoImportDialog';
import EditCardDialog from '@/components/idcard/EditCardDialog';
import { getFullName } from '@/utils/personName';
import { useAuthStore } from '@/store/authStore';
import { isAdmin } from '@/utils/auth';
import type { Role } from '@/types';

type Tab = 'due' | 'queue' | 'printed' | 'confirmed' | 'removed' | 'consumables' | 'settings';
type ListTab = Exclude<Tab, 'settings' | 'consumables'>;

const TAB_STATUSES: Record<ListTab, IdCardJobStatus[]> = {
  due: ['due', 'failed'],
  queue: ['queued', 'printing'],
  printed: ['printed'],
  confirmed: ['confirmed'],
  removed: ['removed'],
};

const STATUS_STYLE: Record<IdCardJobStatus, string> = {
  due: 'bg-amber-50 text-amber-700 border-amber-200',
  failed: 'bg-red-50 text-red-700 border-red-200',
  queued: 'bg-sky-50 text-sky-700 border-sky-200',
  printing: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  printed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  confirmed: 'bg-slate-100 text-slate-700 border-slate-200',
  removed: 'bg-slate-50 text-slate-500 border-slate-200 line-through',
};

const fmtDateTime = (d?: string | null) =>
  d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
const fmtDate = (d?: string | null) =>
  d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

const jobName = (j: IdCardJob) => getFullName(j.personal) || 'Employee';

const renderJob = async (j: IdCardJob, adjust?: PrintAdjustments | null) => renderIdCard(await buildIdCardData(j), adjust);

// Agent seen in the last 2 minutes = online (it polls every 10 s)
const agentOnline = (s: IdCardSettings | null) =>
  !!s?.agentLastSeenAt && Date.now() - new Date(s.agentLastSeenAt).getTime() < 2 * 60 * 1000;

const IdCardPrinting: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const admin = isAdmin((user as any)?.roleId || (user as any)?.role);

  const [tab, setTab] = useState<Tab>('due');
  const [jobs, setJobs] = useState<IdCardJob[]>([]);
  const [settings, setSettings] = useState<IdCardSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);

  const [preview, setPreview] = useState<{ job: IdCardJob; front: string; back: string } | null>(null);
  const [reasonFor, setReasonFor] = useState<{ job: IdCardJob; mode: 'agent' | 'browser' } | null>(null);
  const [confirmFor, setConfirmFor] = useState<IdCardJob | null>(null);
  const [textInput, setTextInput] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [showEpfo, setShowEpfo] = useState(false);
  const [editFor, setEditFor] = useState<IdCardJob | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      const [j, s] = await Promise.all([idCardService.getJobs(), idCardService.getSettings()]);
      setJobs(j);
      setSettings(s);
    } catch (e: any) {
      hotToast.error(`Could not load ID cards: ${e.message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Consumables shows live printer data — refresh it every minute while open
  useEffect(() => {
    if (tab !== 'consumables') return;
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [tab, load]);

  // Refresh while something is printing so the status updates live
  useEffect(() => {
    if (!jobs.some(j => j.status === 'queued' || j.status === 'printing')) return;
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, [jobs, load]);

  const counts = useMemo(() => {
    const c = { due: 0, queue: 0, printed: 0, confirmed: 0, removed: 0 } as Record<ListTab, number>;
    for (const j of jobs) for (const [k, sts] of Object.entries(TAB_STATUSES)) if (sts.includes(j.status)) c[k as keyof typeof c]++;
    return c;
  }, [jobs]);

  const visible = useMemo(() => {
    if (tab === 'settings' || tab === 'consumables') return [];
    const listTab: ListTab = tab;
    const q = search.trim().toLowerCase();
    return jobs
      .filter(j => TAB_STATUSES[listTab].includes(j.status))
      .filter(j => !q || [jobName(j), j.employeeId, j.organizationName, j.organization?.designation]
        .some(v => String(v || '').toLowerCase().includes(q)));
  }, [jobs, tab, search]);

  useEffect(() => { setSelected(new Set()); }, [tab]);
  // Removed tab disappears when empty (e.g. after restoring everything)
  useEffect(() => { if (tab === 'removed' && !loading && counts.removed === 0) setTab('due'); }, [tab, loading, counts.removed]);

  // ---------------------------------------------------------------- actions
  const restore = async (ids: string[], quiet = false) => {
    try {
      const n = await idCardService.restoreJobs(ids);
      if (!quiet) hotToast.success(`${n} card${n === 1 ? '' : 's'} back in Due to print`);
      setSelected(new Set());
      load();
    } catch (e: any) {
      hotToast.error(e.message);
    }
  };

  const removeCards = async (list: IdCardJob[]) => {
    const ids = list.filter(j => j.status === 'due' || j.status === 'failed').map(j => j.id);
    if (ids.length === 0) return;
    setBusy('bulk');
    try {
      const n = await idCardService.removeJobs(ids);
      setSelected(new Set());
      load();
      hotToast(t => (
        <span className="flex items-center gap-3 text-sm">
          {n} card{n === 1 ? '' : 's'} removed from Due to print
          <button
            onClick={() => { hotToast.dismiss(t.id); restore(ids); }}
            className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-bold flex items-center gap-1"
          >
            <Undo2 className="w-3.5 h-3.5" /> Undo
          </button>
        </span>
      ), { duration: 8000 });
    } catch (e: any) {
      hotToast.error(e.message);
    } finally {
      setBusy(null);
    }
  };

  const confirmPending = (list: IdCardJob[]) => {
    const pending = list.filter(j => !j.epfoEmpNo);
    if (pending.length === 0) return true;
    return window.confirm(
      `${pending.length === 1 ? `${jobName(pending[0])} has` : `${pending.length} cards have`} no EPFO Emp ID yet ` +
      `(not in the EPFO / Saral list). The card will show "Ref No" with the app reference instead.\n\nPrint anyway?`);
  };

  const sendToPrinter = async (list: IdCardJob[], reprintReason?: string) => {
    if (list.length === 0) return;
    if (!confirmPending(list)) return;
    if (!agentOnline(settings)) {
      hotToast('Print agent looks offline — cards will print when it reconnects.', { icon: '⚠️' });
    }
    setBusy('bulk');
    let ok = 0;
    for (const j of list) {
      try {
        const { front, back } = await renderJob(j, settings?.printAdjustments);
        await idCardService.queuePrint(j.id, front, back, 1, reprintReason);
        ok++;
      } catch (e: any) {
        hotToast.error(`${jobName(j)}: ${e.message}`);
      }
    }
    setBusy(null);
    setSelected(new Set());
    if (ok) hotToast.success(`${ok} card${ok > 1 ? 's' : ''} sent to the printer`);
    load();
  };

  const printInBrowser = async (list: IdCardJob[], reprintReason?: string) => {
    if (list.length === 0) return;
    if (!confirmPending(list)) return;
    setBusy('bulk');
    try {
      const cards = await Promise.all(list.map(j => renderJob(j, settings?.printAdjustments)));
      printCardsInBrowser(cards);
      // Ask before marking: the dialog may have been cancelled
      setTimeout(async () => {
        if (!window.confirm(`Did ${list.length > 1 ? `all ${list.length} cards` : 'the card'} print correctly?`)) return;
        for (const j of list) {
          try { await idCardService.markPrinted(j.id, reprintReason); } catch (e: any) { hotToast.error(`${jobName(j)}: ${e.message}`); }
        }
        hotToast.success('Marked as printed');
        load();
      }, 1500);
    } catch (e: any) {
      hotToast.error(e.message);
    } finally {
      setBusy(null);
    }
  };

  const openPreview = async (j: IdCardJob) => {
    setBusy(j.id);
    try {
      const { front, back } = await renderJob(j, settings?.printAdjustments);
      setPreview({ job: j, front, back });
    } catch (e: any) {
      hotToast.error(`Preview failed: ${e.message}`);
    } finally {
      setBusy(null);
    }
  };

  const cancel = async (j: IdCardJob) => {
    try { await idCardService.cancelPrint(j.id); hotToast.success('Cancelled'); load(); }
    catch (e: any) { hotToast.error(e.message); }
  };

  const doConfirm = async () => {
    if (!confirmFor) return;
    setBusy(confirmFor.id);
    try {
      const n = await idCardService.confirm(confirmFor.id, textInput.trim() || undefined, jobName(confirmFor));
      hotToast.success(`Confirmed${n ? ` — ${n} people notified (field officer / manager)` : ''}`);
      setConfirmFor(null);
      setTextInput('');
      load();
    } catch (e: any) {
      hotToast.error(e.message);
    } finally {
      setBusy(null);
    }
  };

  const doReprint = async () => {
    if (!reasonFor || !textInput.trim()) return;
    const { job, mode } = reasonFor;
    setReasonFor(null);
    const reason = textInput.trim();
    setTextInput('');
    if (mode === 'agent') await sendToPrinter([job], reason);
    else await printInBrowser([job], reason);
  };

  const runCheck = async () => {
    setBusy('check');
    try {
      const r = await idCardService.runDueCheckNow();
      hotToast.success(`Check done: ${r.new} new due, ${r.reminded} reminders sent`);
      load();
    } catch (e: any) {
      hotToast.error(e.message);
    } finally {
      setBusy(null);
    }
  };

  const selectedJobs = visible.filter(j => selected.has(j.id));
  const toggle = (id: string) => setSelected(prev => {
    const n = new Set(prev);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  // ---------------------------------------------------------------- render
  return (
    <div className="w-full p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <button onClick={() => navigate('/verification/dashboard')} className="mt-1 p-2 rounded-xl border border-slate-200 hover:bg-slate-50 dark:border-[#134426] dark:hover:bg-[#134426]" title="Back to verification">
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <CreditCard className="w-6 h-6 text-emerald-600" /> ID Card Printing
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {settings?.dueMode === 'monthly'
                ? `Monthly batch: enrolled up to the ${ordinal(settings.monthlyCutoffDay ?? 14)} → due on the ${ordinal(settings.monthlyDueDay ?? 15)}`
                : `Cards become due ${settings?.dueDays ?? 15} days after enrolment`}{settings?.requireFcu ? ', once FCU has passed' : ''}.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-3 py-2 rounded-xl text-xs font-bold border flex items-center gap-1.5 ${agentOnline(settings) ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-50 text-slate-500 border-slate-200'}`}
            title={settings?.agentLastSeenAt ? `Last seen ${fmtDateTime(settings.agentLastSeenAt)}` : 'Print agent never connected'}
          >
            <Server className="w-3.5 h-3.5" />
            Printer {agentOnline(settings) ? 'online' : 'offline'}
            {settings?.agentInfo?.printer ? ` · ${settings.agentInfo.printer}` : ''}
          </span>
          {agentOnline(settings) && settings?.printerState && !settings.printerState.ok && (
            <span className="px-3 py-2 rounded-xl text-xs font-bold border bg-red-50 text-red-700 border-red-200 flex items-center gap-1.5"
              title={settings.printerStateAt ? `Reported ${fmtDateTime(settings.printerStateAt)}` : ''}>
              <AlertTriangle className="w-3.5 h-3.5" /> {settings.printerState.message}
            </span>
          )}
          <button onClick={() => setShowEpfo(true)} className="px-3.5 py-2 rounded-xl text-xs font-bold border border-slate-200 bg-white hover:bg-slate-50 dark:bg-[#092c19] dark:border-[#134426] dark:text-white flex items-center gap-1.5"
            title="Upload EPFO Active Members list to set Emp IDs">
            <FileSpreadsheet className="w-3.5 h-3.5" /> Import EPFO
          </button>
          <button onClick={() => setCreating(true)} className="px-3.5 py-2 rounded-xl text-xs font-bold border border-emerald-300 text-emerald-800 bg-white hover:bg-emerald-50 dark:bg-[#092c19] dark:text-emerald-300 flex items-center gap-1.5"
            title="For staff onboarded on paper (not in the app): type the details and print">
            <CreditCard className="w-3.5 h-3.5" /> Create ID card
          </button>
          <button onClick={() => setShowAdd(true)} className="px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5">
            <UserPlus className="w-3.5 h-3.5" /> Add employee
          </button>
          <button onClick={runCheck} disabled={busy === 'check'} className="px-3.5 py-2 rounded-xl text-xs font-bold border border-slate-200 bg-white hover:bg-slate-50 dark:bg-[#092c19] dark:border-[#134426] dark:text-white flex items-center gap-1.5">
            {busy === 'check' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Clock className="w-3.5 h-3.5" />} Check due now
          </button>
          <button onClick={() => { setLoading(true); load(); }} className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 dark:bg-[#092c19] dark:border-[#134426] dark:text-white" title="Refresh">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {jobs.length > 0 && !('epfoEmpNo' in jobs[0]) && (
        <div className="rounded-xl border border-red-200 bg-red-50 text-red-800 text-sm p-3 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            The database is missing the EPFO Emp ID update, so cards still print the app ID (e.g. SW-xxxx).
            Run <b>20261130170000_id_card_epfo_and_printer_state.sql</b> and <b>20261201090000_id_card_emp_no_override.sql</b> in the
            Supabase SQL editor, then refresh.
          </span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-1 overflow-x-auto border-b border-slate-200 dark:border-[#134426]">
        {([
          ['due', 'Due to print', counts.due],
          ['queue', 'In printer queue', counts.queue],
          ['printed', 'Printed — confirm', counts.printed],
          ['confirmed', 'Confirmed', counts.confirmed],
          ...(counts.removed ? [['removed', 'Removed', counts.removed]] : []),
          ['consumables', 'Consumables', null],
          ...(admin ? [['settings', 'Settings', null]] : []),
        ] as [Tab, string, number | null][]).map(([id, label, n]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`whitespace-nowrap px-4 py-2 text-sm font-semibold border-b-2 flex items-center gap-2 ${tab === id ? 'border-emerald-600 text-emerald-700 dark:text-[#44D62C]' : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-white'}`}
          >
            {id === 'settings' && <Settings className="w-4 h-4" />}
            {label}
            {n !== null && <span className="px-2 py-0.5 rounded-full text-xs bg-slate-100 dark:bg-[#134426]">{n}</span>}
          </button>
        ))}
      </div>

      {tab === 'settings' ? (
        <>
          <PrintQualityPanel settings={settings} jobs={jobs} onSaved={load} />
          <SettingsPanel settings={settings} onSaved={load} />
        </>
      ) : tab === 'consumables' ? (
        <ConsumablesPanel settings={settings} />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full sm:w-80">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search name, ID, site..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 bg-white text-sm dark:bg-[#092c19] dark:border-[#134426] dark:text-white"
              />
            </div>
            {(tab === 'due' || tab === 'removed') && visible.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-1.5 font-semibold text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    className="w-4 h-4 accent-emerald-600"
                    checked={selectedJobs.length > 0 && selectedJobs.length === visible.length}
                    ref={el => { if (el) el.indeterminate = selectedJobs.length > 0 && selectedJobs.length < visible.length; }}
                    onChange={e => setSelected(e.target.checked ? new Set(visible.map(j => j.id)) : new Set())}
                  />
                  Select all ({visible.length})
                </label>
                {selectedJobs.length > 0 && (
                  <button onClick={() => setSelected(new Set())} className="font-semibold text-slate-500 hover:text-slate-800 hover:underline">
                    Clear selection
                  </button>
                )}
              </div>
            )}
            {tab === 'removed' && selectedJobs.length > 0 && (
              <button disabled={!!busy} onClick={() => restore(selectedJobs.map(j => j.id))} className="px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5">
                <Undo2 className="w-3.5 h-3.5" /> Restore {selectedJobs.length} to Due
              </button>
            )}
            {tab === 'due' && selectedJobs.length > 0 && (
              <div className="flex gap-2">
                <button disabled={!!busy} onClick={() => removeCards(selectedJobs)} className="px-4 py-2 rounded-xl text-xs font-bold border border-red-200 text-red-700 bg-white hover:bg-red-50 flex items-center gap-1.5">
                  <Trash2 className="w-3.5 h-3.5" /> Remove {selectedJobs.length}
                </button>
                <button disabled={!!busy} onClick={() => sendToPrinter(selectedJobs)} className="px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5">
                  {busy === 'bulk' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  Send {selectedJobs.length} to printer
                </button>
                <button disabled={!!busy} onClick={() => printInBrowser(selectedJobs)} className="px-4 py-2 rounded-xl text-xs font-bold border border-slate-200 bg-white hover:bg-slate-50 flex items-center gap-1.5">
                  <Printer className="w-3.5 h-3.5" /> Print in browser
                </button>
              </div>
            )}
          </div>

          {loading ? (
            <div className="py-20 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-emerald-600" /></div>
          ) : visible.length === 0 ? (
            <div className="py-16 text-center text-slate-500 border border-dashed border-slate-200 rounded-2xl dark:border-[#134426]">
              <CreditCard className="w-10 h-10 mx-auto mb-2 opacity-40" />
              Nothing here.
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-200 dark:border-[#134426] overflow-hidden bg-white dark:bg-[#041b0f]">
              {visible.map(j => (
                <div key={j.id} className="flex flex-wrap items-center gap-3 px-4 py-3 border-b last:border-b-0 border-slate-100 dark:border-[#134426]">
                  {(tab === 'due' || tab === 'removed') && (
                    <input type="checkbox" checked={selected.has(j.id)} onChange={() => toggle(j.id)} className="w-4 h-4 accent-emerald-600" />
                  )}
                  <div className="flex-1 min-w-[200px]">
                    <div className="font-semibold text-slate-900 dark:text-white">{jobName(j)}</div>
                    <div className="text-xs text-slate-500">
                      {j.epfoEmpNo
                        ? <span className="font-semibold text-emerald-700">Emp ID {j.epfoEmpNo}</span>
                        : <span className="font-semibold text-amber-600" title="Not in the EPFO / Saral list yet — import a newer list or click the pencil">Emp ID pending (not in EPFO yet)</span>}
                      {' · '}{j.isManual
                        ? <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 font-semibold">Manual entry</span>
                        : <>Ref {j.employeeId || j.personal?.employeeId || '—'}</>} · {j.organization?.designation || '—'} · {j.organizationName || '—'}
                    </div>
                  </div>
                  <div className="text-xs text-slate-500 min-w-[170px]">
                    <div>Enrolled {fmtDate(j.enrollmentDate)}{j.enrolledByName ? ` by ${j.enrolledByName}` : ''}</div>
                    <div>Due {fmtDate(j.dueDate)}{j.reprintCount ? ` · Reprints ${j.reprintCount}` : ''}</div>
                  </div>
                  <div className="text-xs min-w-[180px]">
                    <span className={`inline-block px-2 py-0.5 rounded-lg border font-bold uppercase ${STATUS_STYLE[j.status]}`}>{j.status}</span>
                    {j.status === 'failed' && j.agentMessage && <div className="text-red-600 mt-1">{j.agentMessage}</div>}
                    {j.status === 'printed' && <div className="text-slate-500 mt-1">{fmtDateTime(j.printedAt)} · {j.printedBy}</div>}
                    {j.status === 'confirmed' && <div className="text-slate-500 mt-1">{fmtDateTime(j.confirmedAt)} · {j.confirmedByName}</div>}
                    {(j.status === 'queued' || j.status === 'printing') && <div className="text-slate-500 mt-1">Queued {fmtDateTime(j.queuedAt)}</div>}
                  </div>
                  <div className="flex gap-1.5 ml-auto">
                    <IconBtn title="Edit card details (name, designation, blood group, phone, DOJ, Emp ID, site, photo)" onClick={() => setEditFor(j)}><Pencil className="w-4 h-4" /></IconBtn>
                    <IconBtn title="Preview card" onClick={() => openPreview(j)} busy={busy === j.id}><Eye className="w-4 h-4" /></IconBtn>
                    {(j.status === 'due' || j.status === 'failed') && (
                      <>
                        <IconBtn title="Send to printer" onClick={() => sendToPrinter([j])} primary><Send className="w-4 h-4" /></IconBtn>
                        <IconBtn title="Print in browser" onClick={() => printInBrowser([j])}><Printer className="w-4 h-4" /></IconBtn>
                      </>
                    )}
                    {(j.status === 'queued' || j.status === 'printing' || j.status === 'failed') && (
                      <IconBtn title="Cancel print" onClick={() => cancel(j)}><X className="w-4 h-4" /></IconBtn>
                    )}
                    {(j.status === 'due' || j.status === 'failed') && (
                      <IconBtn title="Remove from Due to print (can be restored)" onClick={() => removeCards([j])}><Trash2 className="w-4 h-4 text-red-600" /></IconBtn>
                    )}
                    {j.status === 'removed' && (
                      <button onClick={() => restore([j.id])} className="px-3 py-1.5 rounded-lg text-xs font-bold border border-emerald-300 text-emerald-700 hover:bg-emerald-50 flex items-center gap-1">
                        <Undo2 className="w-4 h-4" /> Restore
                      </button>
                    )}
                    {j.status === 'printed' && (
                      <button onClick={() => { setTextInput(''); setConfirmFor(j); }} className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1">
                        <BadgeCheck className="w-4 h-4" /> Confirm
                      </button>
                    )}
                    {(j.status === 'printed' || j.status === 'confirmed') && (
                      <IconBtn title="Reprint (reason required)" onClick={() => { setTextInput(''); setReasonFor({ job: j, mode: 'agent' }); }}>
                        <RotateCcw className="w-4 h-4" />
                      </IconBtn>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {showEpfo && <EpfoImportDialog onClose={() => setShowEpfo(false)} onDone={load} />}

      {editFor && (
        <EditCardDialog job={editFor} adjust={settings?.printAdjustments} onClose={() => setEditFor(null)} onSaved={load} />
      )}
      {creating && (
        <EditCardDialog job={null} adjust={settings?.printAdjustments} onClose={() => setCreating(false)} onSaved={() => { setTab('due'); load(); }} />
      )}

      {showAdd && (
        <AddEmployeeDialog
          onClose={() => setShowAdd(false)}
          onAdded={() => { setTab('due'); load(); }}
        />
      )}

      {/* Preview */}
      {preview && (
        <Overlay onClose={() => setPreview(null)} title={`ID card — ${jobName(preview.job)}`} wide>
          <div className="grid grid-cols-2 gap-3 sm:gap-5">
            {[['Front', preview.front], ['Back', preview.back]].map(([label, src]) => (
              <figure key={label} className="m-0 flex flex-col items-center">
                <img
                  src={src}
                  alt={label}
                  className="block w-full max-w-[240px] h-auto rounded-xl shadow-md border border-slate-200"
                  style={{ aspectRatio: '638 / 1011', maxHeight: 'calc(85vh - 120px)', objectFit: 'contain' }}
                />
                <figcaption className="text-xs text-slate-500 mt-1.5">{label}</figcaption>
              </figure>
            ))}
          </div>
          {!preview.job.personal?.photo && (
            <p className="text-xs text-amber-600 mt-3 text-center">No photo on file — initials are printed instead.</p>
          )}
        </Overlay>
      )}

      {/* Reprint reason */}
      {reasonFor && (
        <Overlay onClose={() => setReasonFor(null)} title={`Reprint — ${jobName(reasonFor.job)}`}>
          <label className="text-sm font-medium">Reason</label>
          <select value={textInput} onChange={e => setTextInput(e.target.value)} className="w-full mt-1 mb-3 px-3 py-2 rounded-xl border border-slate-200 text-sm dark:bg-[#092c19] dark:border-[#134426]">
            <option value="">Select…</option>
            <option>Card lost</option>
            <option>Card damaged</option>
            <option>Details changed (designation / site)</option>
            <option>Print quality issue</option>
          </select>
          <div className="flex gap-2 mb-3 text-sm">
            <label className="flex items-center gap-1.5"><input type="radio" checked={reasonFor.mode === 'agent'} onChange={() => setReasonFor({ ...reasonFor, mode: 'agent' })} /> Send to printer</label>
            <label className="flex items-center gap-1.5"><input type="radio" checked={reasonFor.mode === 'browser'} onChange={() => setReasonFor({ ...reasonFor, mode: 'browser' })} /> Print in browser</label>
          </div>
          <button disabled={!textInput} onClick={doReprint} className="w-full py-2 rounded-xl bg-emerald-600 disabled:opacity-50 text-white font-bold text-sm">Reprint</button>
        </Overlay>
      )}

      {/* Confirm hand-over */}
      {confirmFor && (
        <Overlay onClose={() => setConfirmFor(null)} title={`Confirm card — ${jobName(confirmFor)}`}>
          <p className="text-sm text-slate-600 dark:text-slate-300 mb-3">
            Confirm the card is printed correctly and handed over / dispatched. The enrolling field officer
            {confirmFor.enrolledByName ? ` (${confirmFor.enrolledByName})` : ''} and the reporting manager
            {confirmFor.organization?.reportingManager ? ` (${confirmFor.organization.reportingManager})` : ''} will be notified.
          </p>
          <textarea
            value={textInput}
            onChange={e => setTextInput(e.target.value)}
            placeholder="Note (optional) — e.g. sent with courier to site, collect from HR desk"
            rows={3}
            className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm mb-3 dark:bg-[#092c19] dark:border-[#134426]"
          />
          <button onClick={doConfirm} disabled={busy === confirmFor.id} className="w-full py-2 rounded-xl bg-emerald-600 text-white font-bold text-sm flex justify-center items-center gap-2">
            {busy === confirmFor.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Confirm & notify
          </button>
        </Overlay>
      )}
    </div>
  );
};

// ------------------------------------------------------------------ settings
const SettingsPanel: React.FC<{ settings: IdCardSettings | null; onSaved: () => void }> = ({ settings, onSaved }) => {
  const [form, setForm] = useState<IdCardSettings | null>(settings);
  const [roles, setRoles] = useState<Role[]>([]);
  const [saving, setSaving] = useState(false);
  const [token, setToken] = useState<string | null>(null);

  useEffect(() => { setForm(settings); }, [settings]);
  useEffect(() => { api.getRoles().then(r => setRoles((r || []).sort((a, b) => a.displayName.localeCompare(b.displayName)))).catch(() => {}); }, []);

  if (!form) return <div className="py-10 text-center text-slate-500">Settings unavailable — has the migration been applied?</div>;

  const set = <K extends keyof IdCardSettings>(k: K, v: IdCardSettings[K]) => setForm({ ...form, [k]: v });
  const toggleRole = (id: string) =>
    set('notifyRoleIds', form.notifyRoleIds.includes(id) ? form.notifyRoleIds.filter(r => r !== id) : [...form.notifyRoleIds, id]);

  const save = async () => {
    setSaving(true);
    try { await idCardService.saveSettings(form); hotToast.success('Settings saved'); onSaved(); }
    catch (e: any) { hotToast.error(e.message); }
    finally { setSaving(false); }
  };

  const newToken = async () => {
    if (form.agentConfigured && !window.confirm('Generate a new token? The print agent will stop until you update its config with the new token.')) return;
    try { setToken(await idCardService.rotateAgentToken()); onSaved(); }
    catch (e: any) { hotToast.error(e.message); }
  };

  const card = 'rounded-2xl border border-slate-200 dark:border-[#134426] bg-white dark:bg-[#041b0f] p-5 space-y-4';
  const input = 'w-28 px-3 py-2 rounded-xl border border-slate-200 text-sm dark:bg-[#092c19] dark:border-[#134426] dark:text-white';
  const check = (label: string, value: boolean, onChange: (v: boolean) => void, hint?: string) => (
    <label className="flex items-start gap-2 text-sm cursor-pointer">
      <input type="checkbox" checked={value} onChange={e => onChange(e.target.checked)} className="mt-0.5 w-4 h-4 accent-emerald-600" />
      <span>{label}{hint && <span className="block text-xs text-slate-500">{hint}</span>}</span>
    </label>
  );

  return (
    <div className="grid lg:grid-cols-2 gap-5">
      <div className={card}>
        <h2 className="font-bold text-slate-900 dark:text-white">When a card is due</h2>
        <div className="space-y-2">
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="radio" className="mt-1 accent-emerald-600" checked={(form.dueMode || 'days') === 'monthly'} onChange={() => set('dueMode', 'monthly')} />
            <span>
              <b>Monthly batch</b> — employees enrolled up to day
              <input type="number" min={1} max={31} value={form.monthlyCutoffDay ?? 14} onChange={e => set('monthlyCutoffDay', Number(e.target.value))}
                className="mx-1.5 w-16 px-2 py-1 rounded-lg border border-slate-200 text-sm dark:bg-[#092c19] dark:border-[#134426] dark:text-white" />
              of the month are due on day
              <input type="number" min={1} max={31} value={form.monthlyDueDay ?? 15} onChange={e => set('monthlyDueDay', Number(e.target.value))}
                className="mx-1.5 w-16 px-2 py-1 rounded-lg border border-slate-200 text-sm dark:bg-[#092c19] dark:border-[#134426] dark:text-white" />
              <span className="block text-xs text-slate-500 mt-0.5">
                e.g. enrolled 1–{form.monthlyCutoffDay ?? 14} Dec → due {ordinal(form.monthlyDueDay ?? 15)} Dec; enrolled after the {ordinal(form.monthlyCutoffDay ?? 14)} → next month's batch.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="radio" className="mt-1 accent-emerald-600" checked={(form.dueMode || 'days') === 'days'} onChange={() => set('dueMode', 'days')} />
            <span><b>Days after enrolment</b> — each employee becomes due on their own date.</span>
          </label>
        </div>
        <div className="flex flex-wrap gap-4">
          {(form.dueMode || 'days') === 'days' && (
            <label className="text-sm">Days after enrolment<br />
              <input type="number" min={0} max={365} value={form.dueDays} onChange={e => set('dueDays', Number(e.target.value))} className={input} />
            </label>
          )}
          <label className="text-sm">Remind every (days)<br />
            <input type="number" min={1} max={60} value={form.reminderDays} onChange={e => set('reminderDays', Number(e.target.value))} className={input} />
          </label>
          <label className="text-sm">Only enrolments from<br />
            <input type="date" value={form.applyFrom} onChange={e => set('applyFrom', e.target.value)} className="px-3 py-2 rounded-xl border border-slate-200 text-sm dark:bg-[#092c19] dark:border-[#134426] dark:text-white" />
          </label>
        </div>
        {check('Require FCU (field check) to have passed', form.requireFcu, v => set('requireFcu', v))}
        <p className="text-xs text-slate-500">The check runs every day at 9:00 AM IST.</p>
      </div>

      <div className={card}>
        <h2 className="font-bold text-slate-900 dark:text-white">Who is notified when cards are due</h2>
        <p className="text-xs text-slate-500">In-app alert + push notification. Users with a company only get their company's cards.</p>
        <div className="grid sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-1">
          {roles.map(r => (
            <label key={r.id} className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={form.notifyRoleIds.includes(r.id)} onChange={() => toggleRole(r.id)} className="w-4 h-4 accent-emerald-600" />
              {r.displayName}
            </label>
          ))}
        </div>
        {check('Also the field officer who enrolled the employee', form.notifyEnrollerOnDue, v => set('notifyEnrollerOnDue', v),
          'Only that field officer, not every field officer')}
      </div>

      <div className={card}>
        <h2 className="font-bold text-slate-900 dark:text-white">After HR confirms the printed card</h2>
        {check('Notify the field officer who enrolled the employee', form.notifyEnrollerOnConfirm, v => set('notifyEnrollerOnConfirm', v))}
        {check('Notify the reporting / operations manager', form.notifyManagerOnConfirm, v => set('notifyManagerOnConfirm', v))}
      </div>

      <div className={card}>
        <h2 className="font-bold text-slate-900 dark:text-white flex items-center gap-2"><Server className="w-4 h-4" /> Print agent (Windows Server)</h2>
        <div className="text-sm">
          {agentOnline(form)
            ? <span className="text-emerald-700 flex items-center gap-1"><CheckCircle2 className="w-4 h-4" /> Online — {form.agentInfo?.machine} · {form.agentInfo?.printer}</span>
            : <span className="text-slate-500 flex items-center gap-1"><XCircle className="w-4 h-4" /> Offline{form.agentLastSeenAt ? ` — last seen ${fmtDateTime(form.agentLastSeenAt)}` : form.agentConfigured ? ' — token set, agent not connected yet' : ' — not set up'}</span>}
        </div>
        <button onClick={newToken} className="px-3.5 py-2 rounded-xl text-xs font-bold border border-slate-200 hover:bg-slate-50 flex items-center gap-1.5">
          <KeyRound className="w-3.5 h-3.5" /> {form.agentConfigured ? 'Generate new agent token' : 'Generate agent token'}
        </button>
        {token && (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs space-y-1">
            <div className="font-bold text-amber-800">Copy this token now — it is shown only once.</div>
            <code className="block break-all select-all bg-white p-2 rounded border">{token}</code>
            <div className="text-amber-800">Put it in <code>print-agent\config.json</code> on the server as <code>agentToken</code>, then restart the agent.</div>
          </div>
        )}
      </div>

      <div className="lg:col-span-2 flex justify-end">
        <button onClick={save} disabled={saving} className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm flex items-center gap-2">
          {saving && <Loader2 className="w-4 h-4 animate-spin" />} Save settings
        </button>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------ add employee
const AddEmployeeDialog: React.FC<{ onClose: () => void; onAdded: () => void }> = ({ onClose, onAdded }) => {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<IdCardCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [reason, setReason] = useState('New joinee');
  const [siteFilter, setSiteFilter] = useState('all');
  const [roleFilter, setRoleFilter] = useState('all');
  const [fcuFilter, setFcuFilter] = useState<'all' | 'verified' | 'pending'>('all');
  const [sortBy, setSortBy] = useState<'newest' | 'name' | 'site'>('newest');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState<string | null>(null);
  const [bulkAdding, setBulkAdding] = useState(false);

  useEffect(() => {
    setLoading(true);
    const t = setTimeout(() => {
      idCardService.getCandidates(q)
        .then(setRows)
        .catch(e => hotToast.error(e.message))
        .finally(() => setLoading(false));
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const siteOptions = React.useMemo(
    () => Array.from(new Set(rows.map(r => r.site).filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b)),
    [rows]
  );

  const roleOptions = React.useMemo(
    () => Array.from(new Set(rows.map(r => r.designation).filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b)),
    [rows]
  );

  const filteredRows = React.useMemo(() => {
    const list = rows.filter(c => {
      if (siteFilter !== 'all' && (c.site || '') !== siteFilter) return false;
      if (roleFilter !== 'all' && (c.designation || '') !== roleFilter) return false;
      if (fcuFilter === 'verified' && c.fcuStatus !== 'verified') return false;
      if (fcuFilter === 'pending' && c.fcuStatus === 'verified') return false;
      return true;
    });
    if (sortBy === 'name') {
      return [...list].sort((a, b) => a.employeeName.localeCompare(b.employeeName));
    }
    if (sortBy === 'site') {
      return [...list].sort((a, b) => (a.site || '').localeCompare(b.site || '') || a.employeeName.localeCompare(b.employeeName));
    }
    return list;
  }, [rows, siteFilter, roleFilter, fcuFilter, sortBy]);

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allVisibleSelected = filteredRows.length > 0 && filteredRows.every(c => selectedIds.has(c.submissionId));

  const toggleSelectAll = () => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        filteredRows.forEach(c => next.delete(c.submissionId));
      } else {
        filteredRows.forEach(c => next.add(c.submissionId));
      }
      return next;
    });
  };

  const add = async (c: IdCardCandidate) => {
    setAdding(c.submissionId);
    try {
      await idCardService.addJob(c.submissionId, reason);
      hotToast.success(`${c.employeeName} added to Due to print`);
      setRows(r => r.filter(x => x.submissionId !== c.submissionId));
      setSelectedIds(prev => {
        const next = new Set(prev);
        next.delete(c.submissionId);
        return next;
      });
      onAdded();
    } catch (e: any) {
      hotToast.error(e.message);
    } finally {
      setAdding(null);
    }
  };

  const addSelected = async () => {
    const targets = filteredRows.filter(c => selectedIds.has(c.submissionId));
    if (targets.length === 0) return;
    setBulkAdding(true);
    let okCount = 0;
    const addedSet = new Set<string>();
    try {
      const results = await Promise.allSettled(
        targets.map(c => idCardService.addJob(c.submissionId, reason).then(() => c.submissionId))
      );
      results.forEach(res => {
        if (res.status === 'fulfilled') {
          okCount += 1;
          addedSet.add(res.value);
        }
      });
      if (addedSet.size > 0) {
        setRows(r => r.filter(x => !addedSet.has(x.submissionId)));
        setSelectedIds(prev => {
          const next = new Set(prev);
          addedSet.forEach(id => next.delete(id));
          return next;
        });
        onAdded();
      }
      const failCount = targets.length - okCount;
      if (okCount > 0 && failCount === 0) {
        hotToast.success(`Added ${okCount} employee${okCount > 1 ? 's' : ''} to Due to print`);
      } else if (okCount > 0) {
        hotToast.error(`Added ${okCount}, ${failCount} failed`);
      } else {
        hotToast.error('Failed to add selected employees');
      }
    } finally {
      setBulkAdding(false);
    }
  };

  const selectedVisibleCount = filteredRows.filter(c => selectedIds.has(c.submissionId)).length;

  return (
    <Overlay onClose={onClose} title="Add employee to print list" wide>
      <p className="text-xs text-slate-500 mb-3">Verified employees who don't have a card yet. Select one or multiple employees to add to Due to print.</p>

      {/* Search + Reason */}
      <div className="flex flex-wrap gap-2 mb-2.5">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search name, ID, site..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-sm dark:bg-[#092c19] dark:border-[#134426] dark:text-white" />
        </div>
        <select value={reason} onChange={e => setReason(e.target.value)} title="Print reason"
          className="px-2.5 py-2 rounded-xl border border-slate-200 text-sm dark:bg-[#092c19] dark:border-[#134426] dark:text-white">
          <option>New joinee</option>
          <option>Existing staff</option>
          <option>Card lost</option>
          <option>Damaged / Re-print</option>
          <option>Site / Role change</option>
          <option>Test print</option>
        </select>
      </div>

      {/* Filters: Site, Designation, FCU, Sort */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
        <select value={siteFilter} onChange={e => setSiteFilter(e.target.value)} title="Filter by site"
          className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-slate-50 dark:bg-[#092c19] dark:border-[#134426] dark:text-white">
          <option value="all">All sites ({rows.length})</option>
          {siteOptions.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={roleFilter} onChange={e => setRoleFilter(e.target.value)} title="Filter by designation"
          className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-slate-50 dark:bg-[#092c19] dark:border-[#134426] dark:text-white">
          <option value="all">All designations</option>
          {roleOptions.map(r => <option key={r} value={r}>{r}</option>)}
        </select>
        <select value={fcuFilter} onChange={e => setFcuFilter(e.target.value as any)} title="Filter by FCU status"
          className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-slate-50 dark:bg-[#092c19] dark:border-[#134426] dark:text-white">
          <option value="all">All FCU status</option>
          <option value="verified">FCU verified only</option>
          <option value="pending">FCU pending / not done</option>
        </select>
        <select value={sortBy} onChange={e => setSortBy(e.target.value as any)} title="Sort employees"
          className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-slate-50 dark:bg-[#092c19] dark:border-[#134426] dark:text-white">
          <option value="newest">Sort: Newest enrolled</option>
          <option value="name">Sort: Name A–Z</option>
          <option value="site">Sort: Site A–Z</option>
        </select>
      </div>

      {/* Multi-select action bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-2 mb-2 rounded-xl bg-slate-50 dark:bg-[#092c19] border border-slate-200/80 dark:border-[#134426]">
        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={allVisibleSelected}
            onChange={toggleSelectAll}
            disabled={filteredRows.length === 0 || bulkAdding}
            className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
          />
          <span>Select all ({filteredRows.length})</span>
        </label>
        <div className="flex items-center gap-2">
          {selectedVisibleCount > 0 && (
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              disabled={bulkAdding}
              className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-white px-2 py-1"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={addSelected}
            disabled={selectedVisibleCount === 0 || bulkAdding}
            className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white flex items-center gap-1.5 cursor-pointer"
          >
            {bulkAdding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
            <span>Add selected ({selectedVisibleCount})</span>
          </button>
        </div>
      </div>

      <div className="max-h-72 overflow-y-auto -mx-1">
        {loading ? (
          <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-emerald-600" /></div>
        ) : filteredRows.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500">No verified employees match these filters.</div>
        ) : filteredRows.map(c => {
          const isChecked = selectedIds.has(c.submissionId);
          return (
            <div
              key={c.submissionId}
              onClick={() => toggleSelect(c.submissionId)}
              className={`flex items-center gap-3 px-2 py-2 border-b last:border-b-0 border-slate-100 dark:border-[#134426] cursor-pointer transition-colors ${
                isChecked ? 'bg-emerald-50/70 dark:bg-emerald-950/30' : 'hover:bg-slate-50 dark:hover:bg-[#092c19]/60'
              }`}
            >
              <input
                type="checkbox"
                checked={isChecked}
                onChange={() => toggleSelect(c.submissionId)}
                onClick={e => e.stopPropagation()}
                className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer shrink-0"
              />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold truncate text-slate-900 dark:text-white">{c.employeeName}</div>
                <div className="text-xs text-slate-500 truncate">
                  {c.employeeId || '—'} · {c.designation || '—'} · {c.site || '—'} · enrolled {fmtDate(c.enrollmentDate)}
                  {c.fcuStatus !== 'verified' && <span className="text-amber-600"> · FCU {c.fcuStatus || 'not done'}</span>}
                </div>
              </div>
              <button
                onClick={e => { e.stopPropagation(); add(c); }}
                disabled={adding === c.submissionId || bulkAdding}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white flex items-center gap-1 shrink-0 cursor-pointer"
              >
                {adding === c.submissionId ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />} Add
              </button>
            </div>
          );
        })}
      </div>
    </Overlay>
  );
};

// ------------------------------------------------------------------ bits
const IconBtn: React.FC<{ title: string; onClick: () => void; busy?: boolean; primary?: boolean; children: React.ReactNode }> = ({ title, onClick, busy, primary, children }) => (
  <button
    title={title}
    onClick={onClick}
    disabled={busy}
    className={`p-2 rounded-lg border text-xs ${primary ? 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700' : 'border-slate-200 bg-white hover:bg-slate-50 dark:bg-[#092c19] dark:border-[#134426] dark:text-white'}`}
  >
    {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : children}
  </button>
);

const Overlay: React.FC<{ title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }> = ({ title, onClose, children, wide }) => {
  const dialogRef = useDialog(true, onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div ref={dialogRef} className="fixed inset-0 z-[1000] bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className={`bg-white dark:bg-[#041b0f] rounded-2xl shadow-xl w-full ${wide ? 'max-w-xl' : 'max-w-lg'} max-h-[90vh] flex flex-col`}
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 dark:border-[#134426] shrink-0">
          <h3 className="font-bold text-slate-900 dark:text-white truncate pr-2">{title}</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-[#134426]" title="Close"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
};

export default IdCardPrinting;
