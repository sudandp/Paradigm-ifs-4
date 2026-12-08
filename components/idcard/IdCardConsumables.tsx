import { useDialog } from '../../hooks/useDialog';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import hotToast from 'react-hot-toast';
import { AlertTriangle, CreditCard, Film, Loader2, PackagePlus, Printer, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { idCardService, type IdCardConsumables, type IdCardJob, type IdCardSettings } from '@/services/idCardService';
import { buildIdCardData, DEFAULT_ADJUST, renderIdCard, type PrintAdjustments, type SideAdjust } from '@/utils/idCardRenderer';

const card = 'rounded-2xl border border-slate-200 dark:border-[#134426] bg-white dark:bg-[#041b0f] p-5';
const inputCls = 'w-full px-3 py-2 rounded-xl border border-slate-200 text-sm dark:bg-[#092c19] dark:border-[#134426] dark:text-white';

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const money = (n: number) => `₹${(Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fmtDate = (d?: string | null) =>
  d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

type Period = 'this_month' | 'last_month' | 'last_90' | 'custom';

const periodRange = (p: Period, custom: { from: string; to: string }) => {
  const now = new Date();
  if (p === 'this_month') return { from: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), to: ymd(now) };
  if (p === 'last_month') return {
    from: ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
    to: ymd(new Date(now.getFullYear(), now.getMonth(), 0)),
  };
  if (p === 'last_90') return { from: ymd(new Date(now.getTime() - 89 * 86400000)), to: ymd(now) };
  return custom;
};

// ------------------------------------------------------------------ report
export const ConsumablesPanel: React.FC<{ settings: IdCardSettings | null }> = ({ settings }) => {
  const [period, setPeriod] = useState<Period>('this_month');
  const [custom, setCustom] = useState(() => periodRange('this_month', { from: '', to: '' }));
  const [data, setData] = useState<IdCardConsumables | null>(null);
  const [printerUsage, setPrinterUsage] = useState<Awaited<ReturnType<typeof idCardService.getPrinterUsage>>>(null);
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState<null | 'ribbon_replaced' | 'cards_loaded'>(null);
  const dialogDialogRef = useDialog(!!dialog, () => setDialog(null));
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const range = useMemo(() => periodRange(period, custom), [period, custom]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [d, pu] = await Promise.all([idCardService.getConsumables(range.from, range.to), idCardService.getPrinterUsage(range.from, range.to)]);
      setData(d);
      setPrinterUsage(pu);
    }
    catch (e: any) { hotToast.error(`Could not load report: ${e.message}`); }
    finally { setLoading(false); }
  }, [range]);

  useEffect(() => { load(); }, [load]);

  const openDialog = (kind: 'ribbon_replaced' | 'cards_loaded') => {
    setDialog(kind);
    setQty(kind === 'ribbon_replaced' ? String(settings?.ribbonCapacity || 250) : '100');
    setCost(kind === 'ribbon_replaced' && settings?.ribbonCost ? String(settings.ribbonCost) : '');
    setNote('');
  };

  const saveEvent = async () => {
    if (!dialog || !(Number(qty) > 0)) return;
    setSaving(true);
    try {
      await idCardService.recordConsumable(dialog, Math.round(Number(qty)), Number(cost) || 0, note.trim() || undefined);
      hotToast.success(dialog === 'ribbon_replaced' ? 'New ribbon recorded' : 'Cards loaded recorded');
      setDialog(null);
      load();
    } catch (e: any) {
      hotToast.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = () => {
    if (!data) return;
    const rows = [['Date', 'Cards', 'Sides'], ...data.byDay.map(d => [d.day, String(d.cards), String(d.sides)]),
      [], ['Total cards', String(data.cards)], ['Total sides', String(data.sides)], ['Reprints', String(data.reprints)],
      ['Estimated cost (INR)', String(data.estimatedCost)]];
    const blob = new Blob([rows.map(r => r.join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `id-card-consumables_${range.from}_${range.to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const st0 = data?.status;
  // Prefer the printer's real ribbon level (print agent, < 15 min old) over the estimate
  const liveRibbon = settings?.printerState?.web?.ribbon?.percent;
  const liveFresh = liveRibbon != null && !!settings?.printerState?.web?.at
    && Date.now() - new Date(settings.printerState.web.at).getTime() < 15 * 60_000;
  const st = st0 && liveFresh ? {
    ...st0,
    ribbonPercent: liveRibbon as number,
    ribbonRemaining: Math.floor(((settings?.ribbonCapacity || st0.ribbonCapacity) * (liveRibbon as number)) / 100),
  } : st0;
  const low = st ? st.ribbonPercent <= st.lowPercent : false;
  const maxDay = Math.max(1, ...(data?.byDay || []).map(d => d.cards));

  const web = settings?.printerState?.web;
  const webAge = web?.at ? Math.round((Date.now() - new Date(web.at).getTime()) / 60000) : null;

  return (
    <div className="space-y-5">
      {/* Live data from the printer's own web API (via the print agent) */}
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="font-bold text-slate-900 dark:text-white flex items-center gap-2"><Printer className="w-4 h-4" /> From the printer (live)</h2>
          <span className="text-xs text-slate-500">
            {web?.at ? `Updated ${webAge === 0 ? 'just now' : `${webAge} min ago`}` : 'Not connected'}
            {web?.state ? ` · ${web.state}` : ''}{web?.queue ? ` · ${String(web.queue).replace('DPCL2:', '')}` : ''}
          </span>
        </div>
        {!web ? (
          <p className="text-sm text-slate-500">
            The print agent is not reading the printer yet. On the server, fill <code>printerWeb</code> (printer dashboard user and password) in
            <code> C:\print-agent\config.json</code> and restart the agent.
          </p>
        ) : web.error ? (
          <p className="text-sm text-red-600 flex items-center gap-1"><AlertTriangle className="w-4 h-4" /> Could not read the printer: {web.error}</p>
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              {[
                ['Cards printed (printer counter)', web.counters?.goodCards],
                ['Cards fed', web.counters?.cardsPicked],
                ['Failed / lost', web.counters ? `${web.counters.jobsFailed ?? 0} / ${web.counters.lostCards ?? 0}` : null],
                ['Cards since cleaning', web.counters?.sinceCleaning],
                ['Ribbon (printer)', web.ribbon?.percent != null ? `${web.ribbon.percent}%` : '—'],
              ].map(([label, value]) => (
                <div key={String(label)} className="rounded-xl bg-slate-50 dark:bg-[#092c19] p-3">
                  <div className="text-xs text-slate-500">{label}</div>
                  <div className="text-xl font-black text-slate-900 dark:text-white mt-1">{value ?? '—'}</div>
                </div>
              ))}
            </div>
            {web.ribbon?.percent != null && (
              <div className="text-xs text-slate-500 mt-3">
                Ribbon {web.ribbon.percent}% ≈ {Math.floor(((settings?.ribbonCapacity || 250) * web.ribbon.percent) / 100)} prints left
                ≈ {Math.floor(((settings?.ribbonCapacity || 250) * web.ribbon.percent) / 200)} two-sided cards
                <span className="text-slate-500"> (ribbon capacity {settings?.ribbonCapacity || 250} — set in Settings)</span>
                {web.ribbon.partNumber ? ` · Part ${web.ribbon.partNumber}` : ''}{web.ribbon.lotCode ? ` · Lot ${web.ribbon.lotCode}` : ''}
              </div>
            )}
            {web.ribbon?.installed === false && <p className="text-sm text-red-600 mt-3">No ribbon installed.</p>}
            {web.ribbon?.percent != null && (
              <div className="h-2.5 rounded-full bg-slate-100 dark:bg-[#134426] mt-1.5 overflow-hidden">
                <div className={`h-full rounded-full ${web.ribbon.percent <= (st?.lowPercent ?? 15) ? 'bg-red-500' : web.ribbon.percent < 40 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                  style={{ width: `${Math.max(2, web.ribbon.percent)}%` }} />
              </div>
            )}
            {(web.active?.length || 0) > 0 && (
              <div className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                {web.active!.map((e, i) => (
                  <div key={i} className="flex items-center gap-1"><AlertTriangle className="w-4 h-4" /> Error <b className="font-mono">{e.hex}</b> ({e.severity}{e.module ? `, ${e.module}` : ''}) — look it up on the printer dashboard: Troubleshooting &gt; Error code lookup</div>
                ))}
              </div>
            )}
            {(web.counters?.sinceCleaning ?? 0) >= 1000 && (
              <p className="text-xs text-amber-600 mt-2">{web.counters!.sinceCleaning} cards since the last cleaning card — run a cleaning card soon.</p>
            )}
            <p className="text-xs text-slate-500 mt-2">
              Exact numbers from the printer: includes every card it ever printed (tests, other software). The report below counts only cards printed from this app.
            </p>
          </>
        )}
      </div>

      {/* Status */}
      <div className="grid md:grid-cols-2 gap-5">
        <div className={card}>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-bold text-slate-900 dark:text-white flex items-center gap-2"><Film className="w-4 h-4" /> Ribbon</h2>
            <button onClick={() => openDialog('ribbon_replaced')} className="px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 hover:bg-slate-50 dark:border-[#134426] dark:text-white flex items-center gap-1">
              <RotateCcw className="w-3.5 h-3.5" /> Ribbon replaced
            </button>
          </div>
          {st ? (
            <>
              <div className="flex items-end gap-2">
                <span className={`text-3xl font-black ${low ? 'text-red-600' : 'text-slate-900 dark:text-white'}`}>{st.ribbonPercent}%</span>
                <span className="text-sm text-slate-500 mb-1">left · about {st.ribbonRemaining} sides ≈ {Math.floor(st.ribbonRemaining / 2)} two-sided cards</span>
              </div>
              <div className="h-3 rounded-full bg-slate-100 dark:bg-[#134426] mt-2 overflow-hidden">
                <div className={`h-full rounded-full ${low ? 'bg-red-500' : st.ribbonPercent < 40 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${Math.max(2, st.ribbonPercent)}%` }} />
              </div>
              <p className="text-xs text-slate-500 mt-2">
                {liveFresh
                  ? 'Level reported by the printer (exact).'
                  : `Estimated: used ${st.ribbonUsed} of ${st.ribbonCapacity} sides${st.ribbonSince ? ` since ${fmtDate(st.ribbonSince)}` : ' (no ribbon change recorded yet)'}.`}
              </p>
              {low && <p className="text-xs text-red-600 mt-1 flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> Ribbon low — keep a new one ready.</p>}
            </>
          ) : <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />}
        </div>

        <div className={card}>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-bold text-slate-900 dark:text-white flex items-center gap-2"><CreditCard className="w-4 h-4" /> Blank cards</h2>
            <button onClick={() => openDialog('cards_loaded')} className="px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 hover:bg-slate-50 dark:border-[#134426] dark:text-white flex items-center gap-1">
              <PackagePlus className="w-3.5 h-3.5" /> Cards loaded
            </button>
          </div>
          {st ? (st.cardsLoaded ? (
            <>
              <div className="flex items-end gap-2">
                <span className={`text-3xl font-black ${(st.cardsRemaining ?? 0) <= 20 ? 'text-red-600' : 'text-slate-900 dark:text-white'}`}>{st.cardsRemaining}</span>
                <span className="text-sm text-slate-500 mb-1">cards left of {st.cardsLoaded} loaded</span>
              </div>
              <p className="text-xs text-slate-500 mt-2">Used {st.cardsUsed} since {fmtDate(st.cardsSince)}.</p>
            </>
          ) : (
            <p className="text-sm text-slate-500">Click <b>Cards loaded</b> when you fill the hopper to track cards left.</p>
          )) : <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />}
        </div>
      </div>

      {/* Period report */}
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <h2 className="font-bold text-slate-900 dark:text-white">Usage report</h2>
          <div className="flex flex-wrap items-center gap-2">
            <select value={period} onChange={e => setPeriod(e.target.value as Period)} className="px-3 py-2 rounded-xl border border-slate-200 text-sm dark:bg-[#092c19] dark:border-[#134426] dark:text-white">
              <option value="this_month">This month</option>
              <option value="last_month">Last month</option>
              <option value="last_90">Last 90 days</option>
              <option value="custom">Custom</option>
            </select>
            {period === 'custom' && (
              <>
                <input type="date" value={custom.from} onChange={e => setCustom({ ...custom, from: e.target.value })} className="px-3 py-2 rounded-xl border border-slate-200 text-sm dark:bg-[#092c19] dark:border-[#134426] dark:text-white" />
                <input type="date" value={custom.to} onChange={e => setCustom({ ...custom, to: e.target.value })} className="px-3 py-2 rounded-xl border border-slate-200 text-sm dark:bg-[#092c19] dark:border-[#134426] dark:text-white" />
              </>
            )}
            <button onClick={exportCsv} disabled={!data} className="px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 hover:bg-slate-50 dark:border-[#134426] dark:text-white">Export CSV</button>
          </div>
        </div>

        {loading || !data ? (
          <div className="py-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-emerald-600" /></div>
        ) : (
          <>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 dark:bg-[#092c19] dark:border-[#134426] p-3 mb-3 flex flex-wrap items-center gap-x-6 gap-y-1">
              <span className="text-xs font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-1"><Printer className="w-3.5 h-3.5" /> Printer counter (all cards, any source)</span>
              <span className="text-sm text-slate-800 dark:text-white">
                {printerUsage?.cards != null
                  ? <><b className="text-lg">{printerUsage.cards}</b> cards in this period</>
                  : printerUsage
                    ? <span className="text-slate-500">Tracking started{printerUsage.trackedFrom ? ` ${fmtDate(printerUsage.trackedFrom)}` : ''} — period totals appear from the next printed card.</span>
                    : <span className="text-slate-500">Run migration 20261201150000 to track printer usage.</span>}
              </span>
              {printerUsage?.counterEnd != null && <span className="text-xs text-slate-500">Lifetime counter: {printerUsage.counterEnd}</span>}
            </div>
            <div className="text-xs font-semibold text-slate-600 dark:text-slate-300 mb-2">Printed from this app</div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
              {[
                ['Cards printed', String(data.cards)],
                ['Sides printed', String(data.sides)],
                ['Reprints', String(data.reprints)],
                ['Estimated cost', money(data.estimatedCost)],
              ].map(([label, value]) => (
                <div key={label} className="rounded-xl bg-slate-50 dark:bg-[#092c19] p-3">
                  <div className="text-xs text-slate-500">{label}</div>
                  <div className="text-xl font-black text-slate-900 dark:text-white mt-1">{value}</div>
                </div>
              ))}
            </div>
            {data.costPerSide === 0 && data.cardCost === 0 && (
              <p className="text-xs text-amber-600 mb-4">Set ribbon and card prices in Settings → Print quality & consumables to see costs.</p>
            )}

            <div className="grid md:grid-cols-3 gap-5">
              <div className="md:col-span-2">
                <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">Cards per day</h3>
                {data.byDay.length === 0 ? <p className="text-sm text-slate-500">No prints in this period.</p> : (
                  <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                    {data.byDay.map(d => (
                      <div key={d.day} className="flex items-center gap-2 text-xs">
                        <span className="w-20 shrink-0 text-slate-500">{fmtDate(d.day)}</span>
                        <div className="flex-1 h-4 bg-slate-100 dark:bg-[#134426] rounded">
                          <div className="h-full bg-emerald-500 rounded" style={{ width: `${(d.cards / maxDay) * 100}%` }} />
                        </div>
                        <span className="w-8 text-right font-semibold text-slate-800 dark:text-white">{d.cards}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">By company</h3>
                {data.byCompany.length === 0 ? <p className="text-sm text-slate-500">—</p> : data.byCompany.map(c => (
                  <div key={c.company} className="flex justify-between text-sm py-1.5 border-b last:border-b-0 border-slate-100 dark:border-[#134426]">
                    <span className="text-slate-700 dark:text-slate-200">{c.company}</span>
                    <span className="font-semibold text-slate-900 dark:text-white">{c.cards}{c.reprints ? <span className="text-xs text-slate-500"> ({c.reprints} reprints)</span> : null}</span>
                  </div>
                ))}
                <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-200 mt-5 mb-2">Recent stock changes</h3>
                {data.events.length === 0 ? <p className="text-sm text-slate-500">None recorded.</p> : data.events.slice(0, 6).map((e, i) => (
                  <div key={i} className="text-xs py-1.5 border-b last:border-b-0 border-slate-100 dark:border-[#134426]">
                    <span className="font-semibold text-slate-800 dark:text-white">{e.kind === 'ribbon_replaced' ? 'Ribbon replaced' : 'Cards loaded'}</span>
                    <span className="text-slate-500"> · {e.quantity}{e.cost ? ` · ${money(e.cost)}` : ''} · {fmtDate(e.at)}{e.by ? ` · ${e.by}` : ''}</span>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>

      <p className="text-xs text-slate-500">
        {settings?.printerState?.web?.ribbon?.percent != null
          ? 'Ribbon level and printer counter come from the printer itself (read by the print agent every minute). "Printed from this app" counts only cards sent from this page.'
          : 'Ribbon level is estimated from prints made through this app (1 printed side = 1 ribbon image) until the print agent reads the printer.'}
      </p>

      {dialog && (
        <div ref={dialogDialogRef} className="fixed inset-0 z-[1000] bg-black/50 flex items-center justify-center p-4" onClick={() => setDialog(null)}>
          <div className="bg-white dark:bg-[#041b0f] rounded-2xl shadow-xl w-full max-w-sm p-5 space-y-3" onClick={e => e.stopPropagation()}>
            <h3 className="font-bold text-slate-900 dark:text-white">{dialog === 'ribbon_replaced' ? 'New ribbon loaded' : 'Blank cards loaded'}</h3>
            <label className="block text-sm">{dialog === 'ribbon_replaced' ? 'Ribbon capacity (prints / images on the box)' : 'Number of cards loaded'}
              <input type="number" min={1} value={qty} onChange={e => setQty(e.target.value)} className={`${inputCls} mt-1`} />
            </label>
            <label className="block text-sm">Cost (₹, optional)
              <input type="number" min={0} value={cost} onChange={e => setCost(e.target.value)} className={`${inputCls} mt-1`} />
            </label>
            <label className="block text-sm">Note (optional)
              <input value={note} onChange={e => setNote(e.target.value)} placeholder="Ribbon type / invoice no." className={`${inputCls} mt-1`} />
            </label>
            <button onClick={saveEvent} disabled={saving || !(Number(qty) > 0)} className="w-full py-2 rounded-xl bg-emerald-600 disabled:opacity-50 text-white font-bold text-sm flex justify-center items-center gap-2">
              {saving && <Loader2 className="w-4 h-4 animate-spin" />} Save
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

// ------------------------------------------------------------------ print quality (admin)
const SAMPLE_JOB = (company: 'paradigm' | 'southwall'): Pick<IdCardJob, 'employeeId' | 'epfoEmpNo' | 'enrollmentDate' | 'personal' | 'organization' | 'organizationName'> => ({
  employeeId: company === 'southwall' ? 'SW-0001' : 'PARA-0001',
  epfoEmpNo: company === 'southwall' ? '3826' : '26319',
  enrollmentDate: new Date().toISOString().slice(0, 10),
  personal: { firstName: 'Sample', lastName: 'Employee', bloodGroup: 'O+', mobile: '9876543210', emergencyContactNumber: '9876543210' },
  organization: company === 'southwall' ? { designation: 'Security Guard', companyName: 'SouthWall Security LLP' } : { designation: 'Technician' },
  organizationName: 'Sample Site',
});

const Slider: React.FC<{ label: string; value: number; min: number; max: number; onChange: (v: number) => void }> = ({ label, value, min, max, onChange }) => (
  <label className="block text-xs text-slate-600 dark:text-slate-300">
    <span className="flex justify-between"><span>{label}</span><span className="font-semibold">{value}%</span></span>
    <input type="range" min={min} max={max} step={5} value={value} onChange={e => onChange(Number(e.target.value))} className="w-full accent-emerald-600" />
  </label>
);

export const PrintQualityPanel: React.FC<{ settings: IdCardSettings | null; jobs: IdCardJob[]; onSaved: () => void }> = ({ settings, jobs, onSaved }) => {
  const [adj, setAdj] = useState<PrintAdjustments>(settings?.printAdjustments || DEFAULT_ADJUST);
  const [cons, setCons] = useState({
    ribbonCapacity: settings?.ribbonCapacity ?? 250,
    lowRibbonPercent: settings?.lowRibbonPercent ?? 15,
    ribbonCost: settings?.ribbonCost ?? 0,
    cardCost: settings?.cardCost ?? 0,
  });
  const [sample, setSample] = useState<string>('paradigm');
  const [preview, setPreview] = useState<{ front: string; back: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!settings) return;
    setAdj(settings.printAdjustments || DEFAULT_ADJUST);
    setCons({ ribbonCapacity: settings.ribbonCapacity, lowRibbonPercent: settings.lowRibbonPercent, ribbonCost: settings.ribbonCost, cardCost: settings.cardCost });
  }, [settings]);

  // Live preview (debounced): a real employee from the list, or a sample card
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const job = sample === 'paradigm' || sample === 'southwall' ? SAMPLE_JOB(sample) : jobs.find(j => j.id === sample);
        if (!job) return;
        const r = await renderIdCard(await buildIdCardData(job as any), adj);
        if (!cancelled) setPreview(r);
      } catch { /* preview only */ }
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [adj, sample, jobs]);

  const setSide = (side: 'front' | 'back', k: keyof SideAdjust, v: number) =>
    setAdj(a => ({ ...a, [side]: { ...a[side], [k]: v } }));

  const save = async () => {
    setSaving(true);
    try {
      await idCardService.savePrintSettings({ ...cons, printAdjustments: adj });
      hotToast.success('Print settings saved — new prints use them');
      onSaved();
    } catch (e: any) {
      hotToast.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const num = (k: keyof typeof cons, label: string, step = 1) => (
    <label className="text-sm">{label}
      <input type="number" step={step} min={0} value={cons[k]} onChange={e => setCons({ ...cons, [k]: Number(e.target.value) })} className={`${inputCls} mt-1`} />
    </label>
  );

  return (
    <div className={`${card} space-y-5 mb-5`}>
      <h2 className="font-bold text-slate-900 dark:text-white flex items-center gap-2"><SlidersHorizontal className="w-4 h-4" /> Print quality & consumables</h2>

      <div className="grid lg:grid-cols-[1fr_auto] gap-6">
        <div className="space-y-5">
          {(['front', 'back'] as const).map(side => (
            <div key={side} className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-800 dark:text-white capitalize">{side} side</h3>
                <button onClick={() => setAdj(a => ({ ...a, [side]: DEFAULT_ADJUST[side] }))} className="text-xs text-emerald-700 hover:underline">Reset</button>
              </div>
              <Slider label="Brightness" value={adj[side].brightness} min={60} max={140} onChange={v => setSide(side, 'brightness', v)} />
              <Slider label="Contrast" value={adj[side].contrast} min={60} max={150} onChange={v => setSide(side, 'contrast', v)} />
              <Slider label="Colour (saturation)" value={adj[side].saturation} min={0} max={160} onChange={v => setSide(side, 'saturation', v)} />
            </div>
          ))}
          <p className="text-xs text-slate-500">
            Tip: if dark areas (navy, photos) print too dark, raise Brightness to 105–115%. If colours look washed out, raise Contrast.
            Make small changes and print one test card.
          </p>

          <div className="grid sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-[#134426]">
            {num('ribbonCapacity', 'Ribbon capacity (prints per ribbon)')}
            {num('lowRibbonPercent', 'Low-ribbon alert at (%)')}
            {num('ribbonCost', 'Ribbon price (₹)', 0.01)}
            {num('cardCost', 'Blank card price (₹ each)', 0.01)}
          </div>
        </div>

        <div className="space-y-2">
          <select value={sample} onChange={e => setSample(e.target.value)} className={inputCls}>
            <option value="paradigm">Sample — Paradigm</option>
            <option value="southwall">Sample — SouthWall</option>
            {jobs.slice(0, 30).map(j => (
              <option key={j.id} value={j.id}>
                {[j.personal?.firstName, j.personal?.lastName].filter(Boolean).join(' ') || 'Employee'} ({j.employeeId || '—'})
              </option>
            ))}
          </select>
          <div className="grid grid-cols-2 gap-3">
            {(['front', 'back'] as const).map(side => (
              <figure key={side} className="m-0 text-center">
                {preview ? (
                  <img src={preview[side]} alt={side} className="block w-[150px] h-auto rounded-lg shadow border border-slate-200" style={{ aspectRatio: '638 / 1011' }} />
                ) : (
                  <div className="w-[150px] rounded-lg bg-slate-100 flex items-center justify-center" style={{ aspectRatio: '638 / 1011' }}>
                    <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
                  </div>
                )}
                <figcaption className="text-xs text-slate-500 mt-1 capitalize">{side}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      </div>

      <div className="flex justify-end">
        <button onClick={save} disabled={saving} className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm flex items-center gap-2">
          {saving && <Loader2 className="w-4 h-4 animate-spin" />} Save print settings
        </button>
      </div>
    </div>
  );
};
