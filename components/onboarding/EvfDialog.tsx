import { useDialog } from '../../hooks/useDialog';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import hotToast from 'react-hot-toast';
import { Download, FileText, Loader2, Maximize2, Minus, Paperclip, Plus, Save, Trash2, X } from 'lucide-react';
import type { OnboardingData } from '../../types';
import { useAuthStore } from '../../store/authStore';
import { isSouthWallEmployee } from '../../services/companyScope';
import {
  buildEvfPackage, downloadPdf, emptyEducation, emptyExperience, emptyReference, evfApplicant, evfDefaults, evfDocuments,
  generateEvfPdf, saveEvf, type EvfData,
} from '../../services/evfPdfService';

/**
 * Employment Verification Form (ops/evf.v.04), shown exactly like the paper
 * form: HR types straight into the boxes. Applicant/contact boxes come from
 * the onboarding data; the rest is saved on the submission (evf column).
 */

// Paper look: always light, black borders, small print
const td = 'border border-slate-700 px-1.5 py-[3px] align-top text-[11px] leading-[1.35] text-slate-900';
const th = `${td} font-bold`;
const thc = `${th} text-center align-middle`;
const sec = 'border border-slate-700 bg-slate-200 px-1.5 py-[3px] font-bold text-[11.5px] text-slate-900';
const cellInput = 'w-full bg-transparent outline-none text-[11px] leading-[1.35] text-slate-900 placeholder:text-slate-300 focus:bg-sky-50 rounded-sm px-0.5';

const In: React.FC<{ v: string; on: (v: string) => void; ph?: string; className?: string }> = ({ v, on, ph, className }) => (
  <input className={`${cellInput} ${className || ''}`} value={v} placeholder={ph} onChange={e => on(e.target.value)} />
);

/** A4 at 96 dpi */
const A4_W = 794;
const A4_H = 1123;
type Zoom = 'page' | 'width' | number;

const COMPANY = {
  paradigm: {
    logo: '/paradigm-logo.png',
    lines: ['Paradigm Integrated Facility Services Pvt. Ltd.', 'K S F Building, No.15, Golf View Road,', 'HAL Airport Road, Bangalore - 560 008.', 'info@paradigmfms.com'],
  },
  southwall: {
    logo: '/logo-southwall.jpg',
    lines: ['SouthWall Security LLP', '198, 2nd Floor, CMH Road,', 'Indiranagar, Bangalore - 560 038.', 'Tel: 080 4204 3037'],
  },
};

const EvfDialog: React.FC<{ data: OnboardingData; onClose: () => void; onSaved?: (evf: EvfData) => void }> = ({ data, onClose, onSaved }) => {
  const dialogRef = useDialog(true, onClose);
  const user = useAuthStore(s => s.user);
  const [evf, setEvf] = useState<EvfData>(() => {
    const e = evfDefaults(data);
    while (e.education.length < 2) e.education.push(emptyEducation());
    return e;
  });
  const [busy, setBusy] = useState<null | 'save' | 'form' | 'package'>(null);
  const [progress, setProgress] = useState('');
  const app = useMemo(() => evfApplicant(data), [data]);
  const docs = useMemo(() => evfDocuments(data), [data]);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(docs.filter(d => d.key !== 'photo').map(d => d.key)));
  const canSave = !!data.id && !String(data.id).startsWith('draft_');
  const southWall = isSouthWallEmployee(data);
  const co = southWall ? COMPANY.southwall : COMPANY.paradigm;

  // Fit the A4 sheet into the dialog like a document viewer
  const viewRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<Zoom>('width');
  const [view, setView] = useState({ w: A4_W, h: A4_H });
  const [paperH, setPaperH] = useState(A4_H);
  useLayoutEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setView({ w: el.clientWidth - 32, h: el.clientHeight - 32 });
      if (paperRef.current) setPaperH(paperRef.current.offsetHeight);
    });
    ro.observe(el);
    if (paperRef.current) ro.observe(paperRef.current);
    return () => ro.disconnect();
  }, []);
  const scale = zoom === 'page' ? Math.min(view.w / A4_W, view.h / A4_H)
    : zoom === 'width' ? Math.min(1.25, view.w / A4_W)
    : zoom;
  const zoomBtn = 'px-2 py-1 rounded-lg text-xs font-semibold border border-slate-200 hover:bg-slate-50 dark:border-[#134426] dark:text-white';

  const up = <K extends 'education' | 'experience' | 'references'>(k: K, i: number, patch: Partial<EvfData[K][number]>) =>
    setEvf(e => ({ ...e, [k]: (e[k] as any[]).map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
  const add = (k: 'education' | 'experience' | 'references') =>
    setEvf(e => ({ ...e, [k]: [...(e[k] as any[]), k === 'education' ? emptyEducation() : k === 'experience' ? emptyExperience() : emptyReference()] }));
  const remove = (k: 'education' | 'experience' | 'references', i: number) =>
    setEvf(e => ({ ...e, [k]: (e[k] as any[]).filter((_, j) => j !== i) }));

  const fileBase = `EVF_${(app.fullName || 'Employee').replace(/\s+/g, '_')}_${evf.internalId || data.personal?.employeeId || ''}`.replace(/_+$/, '');

  const save = async (silent = false) => {
    if (!canSave) return evf;
    const saved = await saveEvf(data.id!, evf, user?.name || 'HR');
    setEvf(saved);
    onSaved?.(saved);
    if (!silent) hotToast.success('Verification form saved');
    return saved;
  };

  const run = async (kind: 'save' | 'form' | 'package') => {
    setBusy(kind);
    try {
      const saved = await save(kind !== 'save');
      if (kind === 'form') {
        downloadPdf(await generateEvfPdf(data, saved), `${fileBase}.pdf`);
      } else if (kind === 'package') {
        const { bytes, skipped } = await buildEvfPackage(data, saved, docs.filter(d => picked.has(d.key)), setProgress);
        downloadPdf(bytes, `${fileBase}_with_documents.pdf`);
        if (skipped.length) hotToast(`Could not attach: ${skipped.join(', ')}`, { icon: '⚠️' });
      }
    } catch (e: any) {
      hotToast.error(e.message || 'Failed');
    } finally {
      setBusy(null);
      setProgress('');
    }
  };

  const addBtn = (k: 'education' | 'experience' | 'references', text: string) => (
    <button onClick={() => add(k)} className="mt-0.5 text-[10px] font-semibold text-emerald-700/70 hover:text-emerald-700 hover:underline flex items-center gap-1">
      <Plus className="w-3 h-3" /> {text}
    </button>
  );
  const delBtn = (k: 'education' | 'experience' | 'references', i: number) => (
    <button onClick={() => remove(k, i)} className="text-slate-300 hover:text-red-600 shrink-0" title="Remove row"><Trash2 className="w-3.5 h-3.5" /></button>
  );
  const missing = <span className="text-slate-300 italic">not in onboarding</span>;

  return (
    <div ref={dialogRef} className="fixed inset-0 z-[1000] bg-black/50 flex items-center justify-center p-3 print:hidden" onClick={onClose}>
      <div className="bg-slate-100 dark:bg-[#041b0f] rounded-2xl shadow-xl w-full max-w-[1000px] h-[94vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200 dark:border-[#134426] bg-white dark:bg-[#041b0f] rounded-t-2xl">
          <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-2"><FileText className="w-4 h-4 text-emerald-600" /> Employment Verification Form — {app.fullName}</h3>
          <div className="flex items-center gap-1.5">
            <button className={zoomBtn} onClick={() => setZoom(Math.max(0.4, +(scale - 0.1).toFixed(2)))} title="Zoom out"><Minus className="w-3.5 h-3.5" /></button>
            <span className="text-xs w-10 text-center text-slate-600 dark:text-slate-300">{Math.round(scale * 100)}%</span>
            <button className={zoomBtn} onClick={() => setZoom(Math.min(2, +(scale + 0.1).toFixed(2)))} title="Zoom in"><Plus className="w-3.5 h-3.5" /></button>
            <button className={`${zoomBtn} ${zoom === 'page' ? 'bg-emerald-50 border-emerald-300' : ''}`} onClick={() => setZoom('page')} title="Show the whole A4 page"><Maximize2 className="w-3.5 h-3.5 inline mr-1" />Fit page</button>
            <button className={`${zoomBtn} ${zoom === 'width' ? 'bg-emerald-50 border-emerald-300' : ''}`} onClick={() => setZoom('width')}>Fit width</button>
            <button className={zoomBtn} onClick={() => setZoom(1)}>100%</button>
            <button onClick={onClose} className="ml-2 p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-[#134426]"><X className="w-4 h-4" /></button>
          </div>
        </div>

        <div ref={viewRef} className="flex-1 overflow-auto p-4 bg-slate-300/70 dark:bg-[#020d07]">
          {/* ---------- the A4 paper (scaled to fit) ---------- */}
          <div className="mx-auto" style={{ width: A4_W * scale, height: paperH * scale }}>
          <div
            ref={paperRef}
            className="bg-white shadow-[0_2px_12px_rgba(0,0,0,0.25)] text-slate-900 relative"
            style={{ width: A4_W, minHeight: A4_H, padding: '42px 46px 70px', transform: `scale(${scale})`, transformOrigin: 'top left' }}
          >
            {/* header */}
            <div className="flex items-start justify-between">
              <img src={co.logo} alt="" className={southWall ? 'h-16 w-16 rounded-full' : 'h-10 mt-2'} />
              <div className="text-right text-[11.5px] leading-snug">
                {co.lines.map((l, i) => <div key={i} className={i === 0 ? 'font-semibold' : ''}>{l}</div>)}
              </div>
            </div>
            <div className="mt-2 border-t-[3px] border-b border-slate-800 h-[5px]" />
            <h2 className="text-center font-bold text-[14px] underline underline-offset-2 mt-4 mb-3">EMPLOYMENT VERIFICATION FORM</h2>

            {/* applicant */}
            <table className="w-full border-collapse mb-2.5">
              <tbody>
                <tr><td colSpan={2} className={sec}>Applicant Detail</td></tr>
                <tr>
                  <td className={`${th} w-[22%]`}>Full Name *</td>
                  <td className={td}>
                    <div className="flex justify-between gap-3">
                      <span>{app.fullName || missing}</span>
                      <span className="flex items-center gap-1 whitespace-nowrap">ID (For internal Tracking) :
                        <In v={evf.internalId} on={v => setEvf({ ...evf, internalId: v })} className="w-32 font-semibold" />
                      </span>
                    </div>
                  </td>
                </tr>
                <tr>
                  <td className={th}>Date of Birth *</td>
                  <td className={td}><div className="flex justify-between gap-3"><span>{app.dob || missing}</span><span className="w-[14.5rem]">Gender : {app.gender}</span></div></td>
                </tr>
                <tr><td className={th}>Father's Name</td><td className={td}>{app.father || missing}</td></tr>
              </tbody>
            </table>

            {/* contact */}
            <table className="w-full border-collapse mb-2.5">
              <tbody>
                <tr><td colSpan={2} className={sec}>Contact Details</td></tr>
                <tr>
                  <td className={`${th} w-[22%]`}>Present Address *<div className="font-normal">(with landmark)</div></td>
                  <td className={`${td} h-[46px]`}>{app.presentAddress || missing}</td>
                </tr>
                <tr>
                  <td className={th}>Permanent Address *<div className="font-normal">(with landmark)</div></td>
                  <td className={`${td} h-[46px]`}>{app.permanentAddress || missing}</td>
                </tr>
                <tr><td className={th}>Email Address *</td><td className={td}>{app.email || missing}</td></tr>
                <tr><td className={th}>Landline number</td><td className={td}><In v={evf.landline} on={v => setEvf({ ...evf, landline: v })} ph="Enter landline" /></td></tr>
              </tbody>
            </table>

            {/* education */}
            <table className="w-full border-collapse">
              <tbody>
                <tr><td colSpan={6} className={sec}>Education Details</td></tr>
                <tr>
                  <td className={`${th} w-[19%]`}>Institution Name *</td>
                  <td className={`${thc} w-[16%]`}>Affiliated University</td>
                  <td className={`${thc} w-[20%]`}>Degree, Specialization *<div className="font-normal">(e.g. BE, Mechanical)</div></td>
                  <td className={`${thc} w-[13%]`}>Year of Graduation *</td>
                  <td className={`${thc} w-[16%]`}>Registration Number*</td>
                  <td className={`${thc} w-[16%]`}>Full / Part Time</td>
                </tr>
                {evf.education.map((e, i) => (
                  <tr key={i}>
                    <td className={td}><In v={e.institution} on={v => up('education', i, { institution: v })} /></td>
                    <td className={td}><In v={e.university} on={v => up('education', i, { university: v })} /></td>
                    <td className={td}><In v={e.degree} on={v => up('education', i, { degree: v })} /></td>
                    <td className={td}><In v={e.year} on={v => up('education', i, { year: v })} className="text-center" /></td>
                    <td className={td}><In v={e.registrationNo} on={v => up('education', i, { registrationNo: v })} /></td>
                    <td className={td}>
                      <div className="flex items-center gap-1">
                        <select className={`${cellInput} cursor-pointer`} value={e.mode} onChange={ev => up('education', i, { mode: ev.target.value })}>
                          <option>Full Time</option><option>Part Time</option>
                        </select>
                        {evf.education.length > 1 && delBtn('education', i)}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {addBtn('education', 'Add education row')}

            {/* experience */}
            <table className="w-full border-collapse mt-2">
              <tbody>
                <tr><td colSpan={7} className={sec}>Experience Details</td></tr>
                <tr>
                  <td className={`${th} w-[3.5%]`} />
                  <td className={`${thc} w-[22%]`}>Company Name &amp; Address *</td>
                  <td className={`${thc} w-[13%]`}>Designation *</td>
                  <td className={`${thc} w-[17%]`}>Duration *<div className="font-normal">Start Date - End Date</div></td>
                  <td className={`${thc} w-[11%]`}>Employee ID *</td>
                  <td className={`${thc} w-[11%]`}>CTC Per Annum *</td>
                  <td className={`${thc} w-[22%]`}>Reporting Manager<div className="font-normal">Name, Designation</div></td>
                </tr>
                {evf.experience.map((x, i) => (
                  <React.Fragment key={i}>
                    <tr>
                      <td className={`${th} text-center`}>{i + 1}</td>
                      <td className={td}>
                        <In v={x.company} on={v => up('experience', i, { company: v })} ph="Company name" />
                        <In v={x.address} on={v => up('experience', i, { address: v })} ph="Address" />
                      </td>
                      <td className={td}><In v={x.designation} on={v => up('experience', i, { designation: v })} /></td>
                      <td className={td}>
                        <div className="flex items-center gap-1">
                          <In v={x.startDate} on={v => up('experience', i, { startDate: v })} ph="Start" className="text-center" />
                          <span>-</span>
                          <In v={x.endDate} on={v => up('experience', i, { endDate: v })} ph="End" className="text-center" />
                        </div>
                      </td>
                      <td className={td}><In v={x.employeeId} on={v => up('experience', i, { employeeId: v })} /></td>
                      <td className={td}><In v={x.ctc} on={v => up('experience', i, { ctc: v })} /></td>
                      <td className={td}>
                        <div className="flex items-start gap-1">
                          <In v={x.reportingManager} on={v => up('experience', i, { reportingManager: v })} />
                          {delBtn('experience', i)}
                        </div>
                      </td>
                    </tr>
                    <tr>
                      <td className={td} />
                      <td colSpan={6} className={td}>
                        <div className="flex items-center gap-1 whitespace-nowrap">Reason for Leaving / Comment :
                          <In v={x.reasonForLeaving} on={v => up('experience', i, { reasonForLeaving: v })} />
                        </div>
                      </td>
                    </tr>
                  </React.Fragment>
                ))}
              </tbody>
            </table>
            {addBtn('experience', 'Add experience')}

            {/* references */}
            <table className="w-full border-collapse mt-2">
              <tbody>
                <tr><td colSpan={7} className={sec}>Reference Details</td></tr>
                <tr>
                  <td className={`${th} w-[3.5%]`} />
                  <td className={`${thc} w-[17%]`}>Reference Name *</td>
                  <td className={`${thc} w-[17%]`}>Company Name *</td>
                  <td className={`${thc} w-[14%]`}>Designation *</td>
                  <td className={`${thc} w-[14%]`}>Contact Number</td>
                  <td className={`${thc} w-[18%]`}>Email Address *</td>
                  <td className={`${thc} w-[16.5%]`}>Years of association *</td>
                </tr>
                {evf.references.map((r, i) => (
                  <React.Fragment key={i}>
                    <tr>
                      <td className={`${td} text-center text-slate-500`}>{i + 1}</td>
                      <td className={td}><In v={r.name} on={v => up('references', i, { name: v })} /></td>
                      <td className={td}><In v={r.company} on={v => up('references', i, { company: v })} /></td>
                      <td className={td}><In v={r.designation} on={v => up('references', i, { designation: v })} /></td>
                      <td className={td}><In v={r.contact} on={v => up('references', i, { contact: v })} /></td>
                      <td className={td}><In v={r.email} on={v => up('references', i, { email: v })} /></td>
                      <td className={td}>
                        <div className="flex items-center gap-1">
                          <In v={r.years} on={v => up('references', i, { years: v })} className="text-center" />
                          {delBtn('references', i)}
                        </div>
                      </td>
                    </tr>
                    <tr>
                      <td className={td} />
                      <td colSpan={6} className={td}>
                        <div className="flex items-center gap-1 whitespace-nowrap">How do you know the reference :
                          <In v={r.howKnown} on={v => up('references', i, { howKnown: v })} />
                        </div>
                      </td>
                    </tr>
                  </React.Fragment>
                ))}
              </tbody>
            </table>
            {addBtn('references', 'Add reference')}

            {/* footer, pinned to the bottom of the page */}
            <div className="absolute left-[46px] right-[46px] bottom-[26px] flex justify-between text-[10px]">
              <div>CONFIDENTIAL : This document contains confidential information and must be handled with care<br />ops/evf.v.04</div>
              <div>1|Page</div>
            </div>
          </div>
          </div>
          <p className="text-center text-[11px] text-slate-600 dark:text-slate-400 mt-3">
            Name, DOB, gender, father's name, addresses and email come from the onboarding application — edit the application to change them.
          </p>

          {/* documents to attach */}
          <div className="bg-white dark:bg-[#041b0f] rounded-xl border border-slate-200 dark:border-[#134426] p-3 mt-3 mx-auto" style={{ maxWidth: Math.max(480, A4_W * scale) }}>
            <div className="text-sm font-bold text-slate-800 dark:text-white mb-2">Documents to attach (Download with documents)</div>
            {docs.length === 0 ? <p className="text-sm text-slate-500">No documents uploaded for this employee.</p> : (
              <div className="grid sm:grid-cols-3 gap-1.5">
                {docs.map(d => (
                  <label key={d.key} className="flex items-center gap-2 text-sm cursor-pointer text-slate-700 dark:text-slate-200">
                    <input type="checkbox" className="w-4 h-4 accent-emerald-600" checked={picked.has(d.key)}
                      onChange={() => setPicked(p => { const n = new Set(p); n.has(d.key) ? n.delete(d.key) : n.add(d.key); return n; })} />
                    {d.label}
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-3 border-t border-slate-200 dark:border-[#134426] bg-white dark:bg-[#041b0f] rounded-b-2xl">
          {progress && <span className="text-xs text-slate-500 mr-auto">{progress}</span>}
          {!canSave && <span className="text-xs text-amber-600 mr-auto">Draft not synced yet — details can be downloaded but not saved.</span>}
          {evf.updatedAt && !progress && canSave && <span className="text-xs text-slate-500 mr-auto">Saved {new Date(evf.updatedAt).toLocaleString('en-IN')}{evf.updatedBy ? ` by ${evf.updatedBy}` : ''}</span>}
          <button onClick={() => run('save')} disabled={!!busy || !canSave} className="px-3.5 py-2 rounded-xl border border-slate-200 text-sm font-bold flex items-center gap-1.5 disabled:opacity-50 dark:border-[#134426] dark:text-white">
            {busy === 'save' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save
          </button>
          <button onClick={() => run('form')} disabled={!!busy} className="px-3.5 py-2 rounded-xl border border-emerald-300 text-emerald-800 text-sm font-bold flex items-center gap-1.5 disabled:opacity-50 dark:text-emerald-300">
            {busy === 'form' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />} Download form
          </button>
          <button onClick={() => run('package')} disabled={!!busy || picked.size === 0} className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold flex items-center gap-1.5 disabled:opacity-50">
            {busy === 'package' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Paperclip className="w-4 h-4" />} Download with documents ({picked.size})
          </button>
        </div>
      </div>
    </div>
  );
};

export default EvfDialog;
