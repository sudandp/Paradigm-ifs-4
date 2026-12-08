import { useDialog } from '../../hooks/useDialog';
import React, { useMemo, useState } from 'react';
import hotToast from 'react-hot-toast';
import { CheckCircle2, FileSpreadsheet, Loader2, Upload, X } from 'lucide-react';
import { idCardService, type EpfoResult, type EpfoRow } from '@/services/idCardService';

/**
 * Import the EPFO "Active Members" list (CSV or Excel downloaded from the EPFO
 * employer portal). Each row is matched to an employee (UAN -> mobile ->
 * name + DOB) and the EPFO employee number is saved; the ID card prints it as
 * "Emp ID".
 *
 * Employee number = digits at the end of the Member ID, e.g.
 *   PYKRP2232326000 0013273  ->  last 4 digits  ->  3273   (SWLLP Bangalore)
 * The number of digits is chosen per establishment in the dialog.
 */

type Raw = { uan: string; memberId: string; empCode: string; name: string; dob: string | null; mobile: string };

/** Known establishments (first 12 characters of the Member ID). */
const KNOWN: Record<string, { label: string; digits: number }> = {
  PYKRP2232326: { label: 'SWLLP Bangalore Compliance', digits: 4 },
};
const estabOf = (memberId: string) => memberId.replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 12);
const accountOf = (memberId: string) => memberId.replace(/[^A-Z0-9]/gi, '').slice(15);

/** digits: 0 = whole account number without leading zeros, N = last N digits */
const empNoFrom = (memberId: string, digits: number) => {
  const acc = accountOf(memberId).replace(/\D/g, '');
  if (!acc) return '';
  return digits > 0 ? acc.slice(-digits) : String(Number(acc));
};

const MONTHS: Record<string, number> = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const iso = (y: number, m: number, d: number) =>
  y > 1900 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;

const parseDob = (v: any): string | null => {
  if (!v) return null;
  if (v instanceof Date && !isNaN(v.getTime())) return iso(v.getFullYear(), v.getMonth() + 1, v.getDate());
  const s = String(v).trim().toUpperCase();
  let m = s.match(/^(\d{1,2})[-/ ]([A-Z]{3})[-/ ](\d{2,4})$/);          // 13-NOV-1986
  if (m) { let y = +m[3]; if (y < 100) y += y > 30 ? 1900 : 2000; return iso(y, MONTHS[m[2]] || 0, +m[1]); }
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);                   // 13-11-1986
  if (m) return iso(+m[3], +m[2], +m[1]);
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);                                 // 1986-11-13
  if (m) return iso(+m[1], +m[2], +m[3]);
  return null;
};

/** Minimal CSV parser (quotes, commas and newlines inside quotes). */
const parseCsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
};

const readTable = async (file: File): Promise<any[][]> => {
  if (/\.csv$/i.test(file.name)) return parseCsv((await file.text()).replace(/^﻿/, ''));
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const ws = wb.worksheets[0];
  const out: any[][] = [];
  ws.eachRow({ includeEmpty: false }, r => {
    const vals = (r.values as any[]).slice(1).map(v => (v && typeof v === 'object' && 'text' in v ? v.text : v instanceof Date ? v : v ?? ''));
    out.push(vals);
  });
  return out;
};

const toRaw = (table: any[][]): Raw[] => {
  const head = (table[0] || []).map(h => String(h).trim().toLowerCase());
  const col = (...names: string[]) => head.findIndex(h => names.some(n => h === n || h.startsWith(n)));
  const cUan = col('uan'), cMid = col('member id', 'memberid'), cName = col('name', 'employee name', 'emp name');
  const cDob = col('dob', 'date of birth'), cMob = col('mobile', 'phone', 'contact');
  // Payroll exports (e.g. Saral): employee code column, matched by UAN / mobile / name + DOB
  const cEmp = col('emp code', 'employee code', 'empcode', 'emp no', 'employee no', 'emp id', 'employee id', 'code');
  if (cMid < 0 && cEmp < 0) throw new Error('No "Member ID" or "Emp Code" column found — use the EPFO Active Members list or a payroll (Saral) export.');
  const cell = (r: any[], c: number) => (c >= 0 ? String(r[c] ?? '').trim() : '');
  return table.slice(1).map(r => ({
    uan: cell(r, cUan).replace(/\D/g, ''),
    memberId: cell(r, cMid),
    empCode: cell(r, cEmp).replace(/^0+(?=\d)/, ''),
    name: cell(r, cName),
    dob: parseDob(cDob >= 0 ? r[cDob] : ''),
    mobile: cell(r, cMob).replace(/\D/g, ''),
  })).filter(r => r.memberId || r.empCode);
};

const EpfoImportDialog: React.FC<{ onClose: () => void; onDone: () => void }> = ({ onClose, onDone }) => {
  const dialogRef = useDialog(true, onClose);
  const [fileName, setFileName] = useState('');
  const [raw, setRaw] = useState<Raw[]>([]);
  const [digits, setDigits] = useState<Record<string, number>>({});
  const [results, setResults] = useState<EpfoResult[] | null>(null);
  const [applied, setApplied] = useState(false);
  const [busy, setBusy] = useState(false);

  // Establishment rules only apply to rows without an explicit Emp Code
  const estabs = useMemo(() => {
    const m = new Map<string, number>();
    raw.filter(r => !r.empCode && r.memberId).forEach(r => m.set(estabOf(r.memberId), (m.get(estabOf(r.memberId)) || 0) + 1));
    return [...m.entries()];
  }, [raw]);
  const payrollRows = raw.filter(r => r.empCode).length;

  const rows: EpfoRow[] = useMemo(() => raw.map(r => {
    const e = estabOf(r.memberId);
    const empNo = r.empCode || empNoFrom(r.memberId, digits[e] ?? KNOWN[e]?.digits ?? 0);
    return { uan: r.uan, memberId: r.memberId, empNo, name: r.name, dob: r.dob, mobile: r.mobile };
  }), [raw, digits]);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setResults(null);
    setApplied(false);
    try {
      const r = toRaw(await readTable(f));
      if (r.length === 0) throw new Error('No member rows found in the file');
      setRaw(r);
      setFileName(f.name);
    } catch (e: any) {
      hotToast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const run = async (apply: boolean) => {
    setBusy(true);
    try {
      const res = await idCardService.importEpfo(rows, apply);
      setResults(res);
      if (apply) {
        setApplied(true);
        hotToast.success(`${res.filter(r => r.result === 'Updated').length} employees updated`);
        onDone();
      }
    } catch (e: any) {
      hotToast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const toUpdate = results?.filter(r => r.result === 'Will update').length || 0;
  const unmatched = results?.filter(r => !r.submissionId).length || 0;

  return (
    <div ref={dialogRef} className="fixed inset-0 z-[1000] bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white dark:bg-[#041b0f] rounded-2xl shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 dark:border-[#134426]">
          <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-2"><FileSpreadsheet className="w-4 h-4" /> Import EPFO member list</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-[#134426]"><X className="w-4 h-4" /></button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Upload the <b>Active Members</b> list from the EPFO employer portal, or a <b>payroll (Saral) export</b> with an Emp Code column
            (CSV or Excel). Employees are matched by UAN, then mobile, then name + date of birth. The employee number is saved and printed on
            the ID card as <b>Emp ID</b>.
          </p>

          <label className="flex items-center justify-center gap-2 border-2 border-dashed border-slate-200 dark:border-[#134426] rounded-xl p-5 cursor-pointer hover:bg-slate-50 dark:hover:bg-[#092c19] text-sm">
            {busy && !raw.length ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            {fileName ? <span><b>{fileName}</b> — {raw.length} members · choose another file</span> : 'Choose CSV / Excel file'}
            <input type="file" accept=".csv,.xlsx" className="hidden" onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          </label>

          {payrollRows > 0 && (
            <div className="rounded-xl bg-sky-50 dark:bg-[#092c19] p-3 text-sm text-sky-800 dark:text-sky-300">
              {payrollRows} rows have an <b>Emp Code</b> column (payroll / Saral export) — that code is used as the Emp ID as-is.
            </div>
          )}

          {estabs.length > 0 && (
            <div className="rounded-xl bg-slate-50 dark:bg-[#092c19] p-3 space-y-2">
              <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">Employee number from Member ID</div>
              {estabs.map(([e, n]) => {
                const sample = raw.find(r => estabOf(r.memberId) === e)!.memberId;
                const d = digits[e] ?? KNOWN[e]?.digits ?? 0;
                return (
                  <div key={e} className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-mono text-xs">{e}…</span>
                    <span className="text-slate-500">{KNOWN[e]?.label || 'Establishment'} · {n} members</span>
                    <select value={d} onChange={ev => { setDigits({ ...digits, [e]: Number(ev.target.value) }); setResults(null); }}
                      className="ml-auto px-2 py-1 rounded-lg border border-slate-200 text-xs dark:bg-[#041b0f] dark:border-[#134426] dark:text-white">
                      <option value={0}>Full number</option>
                      <option value={4}>Last 4 digits</option>
                      <option value={5}>Last 5 digits</option>
                      <option value={6}>Last 6 digits</option>
                    </select>
                    <span className="text-xs text-slate-500">e.g. {sample} → <b className="text-slate-800 dark:text-white">{empNoFrom(sample, d)}</b></span>
                  </div>
                );
              })}
            </div>
          )}

          {results && (
            <>
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="px-2 py-1 rounded-lg bg-emerald-50 text-emerald-700">{results.filter(r => r.submissionId).length} matched</span>
                {!applied && <span className="px-2 py-1 rounded-lg bg-sky-50 text-sky-700">{toUpdate} will update</span>}
                {unmatched > 0 && <span className="px-2 py-1 rounded-lg bg-amber-50 text-amber-700">{unmatched} not in the app</span>}
              </div>
              {unmatched > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-900 p-3 text-xs text-amber-800 dark:text-amber-300 space-y-1">
                  <p className="font-semibold">{unmatched} EPFO member{unmatched > 1 ? 's are' : ' is'} not in this software.</p>
                  <p>
                    They were most likely onboarded outside the app (manually filled data sheets / paper forms). Employees who were not
                    enrolled through this software have no record here, so their details, Emp ID and ID card cannot be shown or printed.
                  </p>
                  <p>To include them, enrol them through <b>Employee Onboarding → New Enrollment</b>, verify the submission, then import this
                    EPFO list again — they will be matched by UAN automatically.</p>
                </div>
              )}
              <div className="border border-slate-200 dark:border-[#134426] rounded-xl overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-[#092c19] text-slate-500">
                    <tr>
                      <th className="text-left px-3 py-2">EPFO name</th>
                      <th className="text-left px-3 py-2">Matched employee</th>
                      <th className="text-left px-3 py-2">By</th>
                      <th className="text-left px-3 py-2">Emp ID</th>
                      <th className="text-left px-3 py-2">Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.map(r => (
                      <tr key={r.rowNo} className="border-t border-slate-100 dark:border-[#134426]">
                        <td className="px-3 py-1.5 text-slate-800 dark:text-white">{r.csvName}</td>
                        <td className="px-3 py-1.5">{r.employeeName || <span className="text-slate-500">—</span>}</td>
                        <td className="px-3 py-1.5 text-slate-500" title={r.matchedBy?.includes('records') ? 'Same person has more than one onboarding record — all of them get this Emp ID' : undefined}>{r.matchedBy || '—'}</td>
                        <td className="px-3 py-1.5">
                          {r.currentEmpNo && r.currentEmpNo !== r.empNo ? <span className="text-slate-500 line-through mr-1">{r.currentEmpNo}</span> : null}
                          <b>{r.empNo}</b>
                        </td>
                        <td className={`px-3 py-1.5 ${!r.submissionId ? 'text-amber-600' : r.result === 'Updated' ? 'text-emerald-700' : 'text-slate-600'}`}
                          title={!r.submissionId && r.matchedBy !== 'ambiguous' ? 'Not onboarded through this software (manual data sheet) — enrol them in the app first' : undefined}>
                          {!r.submissionId && r.matchedBy !== 'ambiguous' ? 'Not in app — onboarded manually' : r.result}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 px-5 py-3 border-t border-slate-100 dark:border-[#134426]">
          {applied ? (
            <button onClick={onClose} className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold flex items-center gap-1.5"><CheckCircle2 className="w-4 h-4" /> Done</button>
          ) : (
            <>
              <button disabled={!raw.length || busy} onClick={() => run(false)} className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-bold disabled:opacity-50 dark:border-[#134426] dark:text-white">
                {busy && raw.length ? <Loader2 className="w-4 h-4 animate-spin inline" /> : null} Check matches
              </button>
              <button disabled={!results || toUpdate === 0 || busy} onClick={() => run(true)} className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold disabled:opacity-50">
                Update {toUpdate} employees
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default EpfoImportDialog;
