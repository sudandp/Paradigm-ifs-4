import { jsPDF } from 'jspdf';
import { PDFDocument } from 'pdf-lib';
import type { OnboardingData } from '../types';
import { supabase } from './supabase';
import { getFullName } from '../utils/personName';
import { formatDisplayDate } from '../utils/date';
import { isSouthWallEmployee } from './companyScope';
import { saveAsHybrid } from '../utils/fileDownloader';
import { fetchStorageFile } from '../utils/fileUrl';

/**
 * Employment Verification Form (Paradigm template ops/evf.v.04).
 * Applicant / contact / education data come from the onboarding submission;
 * experience, references and the other blanks are filled by HR (stored in
 * onboarding_submissions.evf). Optionally the employee's uploaded documents
 * are appended as annexure pages.
 */

export interface EvfEducation {
  institution: string;
  university: string;
  degree: string;
  year: string;
  registrationNo: string;
  mode: string; // Full Time / Part Time
}
export interface EvfExperience {
  company: string;
  address: string;
  designation: string;
  startDate: string;
  endDate: string;
  employeeId: string;
  ctc: string;
  reportingManager: string;
  reasonForLeaving: string;
}
export interface EvfReference {
  name: string;
  company: string;
  designation: string;
  contact: string;
  email: string;
  years: string;
  howKnown: string;
}
export interface EvfData {
  internalId: string;
  landline: string;
  education: EvfEducation[];
  experience: EvfExperience[];
  references: EvfReference[];
  updatedAt?: string;
  updatedBy?: string;
}

export const emptyExperience = (): EvfExperience => ({
  company: '', address: '', designation: '', startDate: '', endDate: '', employeeId: '', ctc: '', reportingManager: '', reasonForLeaving: '',
});
export const emptyReference = (): EvfReference => ({ name: '', company: '', designation: '', contact: '', email: '', years: '', howKnown: '' });
export const emptyEducation = (): EvfEducation => ({ institution: '', university: '', degree: '', year: '', registrationNo: '', mode: 'Full Time' });

// ------------------------------------------------------------------ data
/** Join address parts, skipping parts already contained in the text (line1 often holds the full address). */
const addr = (a?: any) => {
  if (!a) return '';
  let out = '';
  for (const part of [a.line1, a.line2, a.city, a.state, a.pincode]) {
    const t = String(part || '').trim().replace(/[,\s]+$/, '');
    if (!t) continue;
    const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (out && norm(out).includes(norm(t))) continue;
    out = out ? `${out}, ${t}` : t;
  }
  return out;
};

export const evfApplicant = (d: OnboardingData) => {
  const p: any = d.personal || {};
  const father = (d.family || []).find((f: any) => f?.relation === 'Father')?.name || p.fatherName || '';
  const present = addr(d.address?.present);
  return {
    fullName: getFullName(p),
    dob: p.dob ? formatDisplayDate(p.dob) || p.dob : '',
    gender: p.gender || '',
    father,
    presentAddress: present,
    permanentAddress: d.address?.sameAsPresent ? present : addr(d.address?.permanent),
    email: p.email || '',
    mobile: p.mobile || '',
  };
};

/** Saved EVF extras merged over defaults taken from the onboarding data. */
export const evfDefaults = (d: OnboardingData): EvfData => {
  const saved: Partial<EvfData> = ((d as any).evf || {}) as any;
  const fromOnboarding: EvfEducation[] = (d.education || [])
    .filter((e: any) => e && (e.institution || e.degree))
    .map((e: any) => ({ ...emptyEducation(), institution: e.institution || '', degree: e.degree || '', year: e.endYear || '' }));
  const education = saved.education?.length ? saved.education : fromOnboarding.length ? fromOnboarding : [emptyEducation()];
  return {
    internalId: saved.internalId ?? ((d as any).epfoEmpNo || d.personal?.employeeId || ''),
    landline: saved.landline ?? '',
    education,
    experience: saved.experience?.length ? saved.experience : [emptyExperience(), emptyExperience()],
    references: saved.references?.length ? saved.references : [emptyReference(), emptyReference()],
    updatedAt: saved.updatedAt,
    updatedBy: saved.updatedBy,
  };
};

export const saveEvf = async (submissionId: string, evf: EvfData, by: string) => {
  const payload = { ...evf, updatedAt: new Date().toISOString(), updatedBy: by };
  const { error } = await supabase.from('onboarding_submissions').update({ evf: payload }).eq('id', submissionId);
  if (error) throw new Error(error.message.includes('evf') ? 'Run the EVF migration (20261130180000) first.' : error.message);
  return payload;
};

// ------------------------------------------------------------------ documents
export interface EvfDocument { key: string; label: string; file: any }

export const evfDocuments = (d: OnboardingData): EvfDocument[] => {
  const p: any = d.personal || {};
  const list: EvfDocument[] = [
    { key: 'photo', label: 'Photograph', file: p.photo },
    { key: 'aadhaar_front', label: 'Aadhaar (Front)', file: p.idProofFront },
    { key: 'aadhaar_back', label: 'Aadhaar (Back)', file: p.idProofBack },
    { key: 'pan', label: 'PAN Card', file: p.panCard },
    { key: 'bank', label: 'Bank Proof (Passbook / Cheque)', file: (d.bank as any)?.bankProof },
    { key: 'uan', label: 'UAN / PF Document', file: (d.uan as any)?.document },
    { key: 'esi', label: 'ESI Document', file: (d.esi as any)?.document },
  ];
  (d.education || []).forEach((e: any, i: number) =>
    list.push({ key: `edu_${i}`, label: `Education — ${e?.degree || e?.institution || `Certificate ${i + 1}`}`, file: e?.document }));
  return list.filter(x => x.file && (x.file.path || x.file.url || x.file.preview));
};

/**
 * Fetch an EVF annexure file. onboarding-documents is private, so stored files are read through
 * the authorized storage proxy (path preferred, then url/preview); local blob:/data: previews are
 * fetched directly.
 */
const fileBlob = async (f: any): Promise<Blob | null> => {
  if (!f) return null;
  if (typeof f.path === 'string' && f.path) {
    try { return await fetchStorageFile({ path: f.path }); } catch { /* fall back to url/preview */ }
  }
  if (!f.url && !f.preview) return null;
  return fetchStorageFile({ url: f.url, preview: f.preview });
};

/** Any image type -> PNG bytes via canvas (pdf-lib only embeds JPG/PNG). */
const toPng = (blob: Blob): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d')!.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      c.toBlob(b => (b ? b.arrayBuffer().then(a => resolve(new Uint8Array(a))) : reject(new Error('convert failed'))), 'image/png');
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Unsupported image')); };
    img.src = url;
  });

// ------------------------------------------------------------------ PDF
const loadDataUrl = async (src: string): Promise<{ data: string; w: number; h: number } | null> => {
  try {
    const blob = await (await fetch(src)).blob();
    const data: string = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.onerror = rej; r.readAsDataURL(blob); });
    const dims: { w: number; h: number } = await new Promise(res => { const i = new Image(); i.onload = () => res({ w: i.naturalWidth, h: i.naturalHeight }); i.onerror = () => res({ w: 1, h: 1 }); i.src = data; });
    return { data, ...dims };
  } catch { return null; }
};

const COMPANY = {
  paradigm: {
    name: 'Paradigm Integrated Facility Services Pvt. Ltd.',
    lines: ['K S F Building, No.15, Golf View Road,', 'HAL Airport Road, Bangalore - 560 008.', 'info@paradigmfms.com'],
    logo: '/paradigm-logo.png',
  },
  southwall: {
    name: 'SouthWall Security LLP',
    lines: ['198, 2nd Floor, CMH Road,', 'Indiranagar, Bangalore - 560 038.', 'Tel: 080 4204 3037'],
    logo: '/logo-southwall.jpg',
  },
};

const M = 12;               // page margin (mm)
const W = 210 - 2 * M;      // content width
const BOTTOM = 297 - 16;    // keep clear of the footer
const GREY = 225;

type Cell = { w: number; text?: string; bold?: boolean; fill?: boolean; size?: number; align?: 'left' | 'center' };

/** Generate the EVF PDF; returns bytes. */
export const generateEvfPdf = async (d: OnboardingData, evf: EvfData): Promise<Uint8Array> => {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const southWall = isSouthWallEmployee(d);
  const co = southWall ? COMPANY.southwall : COMPANY.paradigm;
  const a = evfApplicant(d);
  let y = M;
  let page = 1;

  const footer = () => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(60);
    doc.text('CONFIDENTIAL : This document contains confidential information and must be handled with care', M, 297 - 10);
    doc.text('ops/evf.v.04', M, 297 - 6.5);
    doc.text(`${page}|Page`, 210 - M, 297 - 10, { align: 'right' });
    doc.setTextColor(0);
  };
  const newPage = () => { footer(); doc.addPage(); page++; y = M; };

  /** One table row; height grows with wrapped text. */
  const row = (cells: Cell[], minH = 7) => {
    const pad = 1.6;
    const lines = cells.map(c => {
      doc.setFont('helvetica', c.bold ? 'bold' : 'normal');
      doc.setFontSize(c.size || 8.5);
      return c.text ? doc.splitTextToSize(c.text, c.w - 2 * pad) as string[] : [];
    });
    const h = Math.max(minH, ...lines.map((l, i) => l.length * ((cells[i].size || 8.5) * 0.42) + 2 * pad));
    if (y + h > BOTTOM) newPage();
    let x = M;
    cells.forEach((c, i) => {
      if (c.fill) { doc.setFillColor(GREY, GREY, GREY); doc.rect(x, y, c.w, h, 'F'); }
      doc.setDrawColor(90);
      doc.setLineWidth(0.25);
      doc.rect(x, y, c.w, h, 'S');
      if (lines[i].length) {
        doc.setFont('helvetica', c.bold ? 'bold' : 'normal');
        doc.setFontSize(c.size || 8.5);
        const tx = c.align === 'center' ? x + c.w / 2 : x + pad;
        doc.text(lines[i], tx, y + pad + (c.size || 8.5) * 0.35, { align: c.align === 'center' ? 'center' : 'left' });
      }
      x += c.w;
    });
    const top = y;
    y += h;
    return { top, h };
  };
  const section = (title: string) => { if (y + 16 > BOTTOM) newPage(); y += 2.5; row([{ w: W, text: title, bold: true, fill: true, size: 9.5 }], 6.5); };

  // ---- header
  const logo = await loadDataUrl(co.logo);
  if (logo) {
    const lh = southWall ? 18 : 10.5;
    const lw = Math.min(80, (logo.w / logo.h) * lh);
    doc.addImage(logo.data, southWall ? 'JPEG' : 'PNG', M, y + 2, lw, lh);
    if (southWall) { doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text('SOUTHWALL SECURITY LLP', M + lw + 4, y + 13); }
  }
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  [co.name, ...co.lines].forEach((t, i) => doc.text(t, 210 - M, y + 3 + i * 4, { align: 'right' }));
  y += 22;
  doc.setLineWidth(0.8);
  doc.line(M, y, 210 - M, y);
  y += 8;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12.5);
  doc.text('EMPLOYMENT VERIFICATION FORM', 105, y, { align: 'center' });
  const tw = doc.getTextWidth('EMPLOYMENT VERIFICATION FORM');
  doc.setLineWidth(0.4);
  doc.line(105 - tw / 2, y + 1.2, 105 + tw / 2, y + 1.2);
  y += 4;

  // ---- applicant
  section('Applicant Detail');
  const inline = (r: { top: number }, text: string) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text(text, M + 40 + 80, r.top + 1.6 + 8.5 * 0.35);
  };
  inline(row([{ w: 40, text: 'Full Name *', bold: true }, { w: 146, text: a.fullName }]), `ID (For internal Tracking) : ${evf.internalId || ''}`);
  inline(row([{ w: 40, text: 'Date of Birth *', bold: true }, { w: 146, text: a.dob }]), `Gender : ${a.gender}`);
  row([{ w: 40, text: "Father's Name", bold: true }, { w: 146, text: a.father }]);

  // ---- contact
  section('Contact Details');
  row([{ w: 40, text: 'Present Address *\n(with landmark)', bold: true }, { w: 146, text: a.presentAddress }], 13);
  row([{ w: 40, text: 'Permanent Address *\n(with landmark)', bold: true }, { w: 146, text: a.permanentAddress }], 13);
  row([{ w: 40, text: 'Email Address *', bold: true }, { w: 146, text: a.email }]);
  row([{ w: 40, text: 'Landline number', bold: true }, { w: 146, text: evf.landline }]);

  // ---- education
  section('Education Details');
  const ew = [34, 30, 36, 24, 34, 28];
  row([
    { w: ew[0], text: 'Institution Name *', bold: true },
    { w: ew[1], text: 'Affiliated University', bold: true, align: 'center' },
    { w: ew[2], text: 'Degree, Specialization * (e.g. BE, Mechanical)', bold: true, align: 'center' },
    { w: ew[3], text: 'Year of Graduation *', bold: true, align: 'center' },
    { w: ew[4], text: 'Registration Number *', bold: true, align: 'center' },
    { w: ew[5], text: 'Full / Part Time', bold: true, align: 'center' },
  ], 10);
  const edu = [...evf.education];
  while (edu.length < 2) edu.push(emptyEducation());
  edu.forEach(e => row([
    { w: ew[0], text: e.institution }, { w: ew[1], text: e.university }, { w: ew[2], text: e.degree },
    { w: ew[3], text: e.year }, { w: ew[4], text: e.registrationNo }, { w: ew[5], text: e.institution || e.degree ? e.mode : '' },
  ]));

  // ---- experience
  section('Experience Details');
  const xw = [7, 38, 25, 31, 21, 22, 42];
  row([
    { w: xw[0], text: '' },
    { w: xw[1], text: 'Company Name & Address *', bold: true, align: 'center' },
    { w: xw[2], text: 'Designation *', bold: true, align: 'center' },
    { w: xw[3], text: 'Duration * Start Date - End Date', bold: true, align: 'center' },
    { w: xw[4], text: 'Employee ID *', bold: true, align: 'center' },
    { w: xw[5], text: 'CTC Per Annum *', bold: true, align: 'center' },
    { w: xw[6], text: 'Reporting Manager Name, Designation', bold: true, align: 'center' },
  ], 11);
  const exp = [...evf.experience];
  while (exp.length < 2) exp.push(emptyExperience());
  exp.forEach((e, i) => {
    const dur = e.startDate || e.endDate ? `${e.startDate || '—'} - ${e.endDate || '—'}` : '';
    row([
      { w: xw[0], text: String(i + 1), bold: true },
      { w: xw[1], text: [e.company, e.address].filter(Boolean).join(', ') },
      { w: xw[2], text: e.designation }, { w: xw[3], text: dur }, { w: xw[4], text: e.employeeId },
      { w: xw[5], text: e.ctc }, { w: xw[6], text: e.reportingManager },
    ]);
    row([{ w: xw[0], text: '' }, { w: W - xw[0], text: `Reason for Leaving / Comment : ${e.reasonForLeaving || ''}` }]);
  });

  // ---- references
  section('Reference Details');
  const rw = [7, 33, 33, 28, 26, 33, 26];
  row([
    { w: rw[0], text: '' },
    { w: rw[1], text: 'Reference Name *', bold: true, align: 'center' },
    { w: rw[2], text: 'Company Name *', bold: true, align: 'center' },
    { w: rw[3], text: 'Designation *', bold: true, align: 'center' },
    { w: rw[4], text: 'Contact Number', bold: true, align: 'center' },
    { w: rw[5], text: 'Email Address *', bold: true, align: 'center' },
    { w: rw[6], text: 'Years of association *', bold: true, align: 'center' },
  ], 10);
  const refs = [...evf.references];
  while (refs.length < 2) refs.push(emptyReference());
  refs.forEach(r => {
    row([{ w: rw[0], text: '' }, { w: rw[1], text: r.name }, { w: rw[2], text: r.company }, { w: rw[3], text: r.designation },
         { w: rw[4], text: r.contact }, { w: rw[5], text: r.email }, { w: rw[6], text: r.years }]);
    row([{ w: rw[0], text: '' }, { w: W - rw[0], text: `How do you know the reference : ${r.howKnown || ''}` }]);
  });

  footer();
  return new Uint8Array(doc.output('arraybuffer'));
};

/** EVF + selected documents as annexure pages, in one PDF. */
export const buildEvfPackage = async (
  d: OnboardingData, evf: EvfData, docs: EvfDocument[], onProgress?: (msg: string) => void,
): Promise<{ bytes: Uint8Array; skipped: string[] }> => {
  const out = await PDFDocument.load(await generateEvfPdf(d, evf));
  const skipped: string[] = [];
  const name = evfApplicant(d).fullName;

  for (const item of docs) {
    onProgress?.(`Adding ${item.label}…`);
    try {
      const blob = await fileBlob(item.file);
      if (!blob) throw new Error('no file');
      const type = blob.type || item.file?.type || '';
      if (type.includes('pdf')) {
        const src = await PDFDocument.load(await blob.arrayBuffer(), { ignoreEncryption: true });
        const pages = await out.copyPages(src, src.getPageIndices());
        pages.forEach(p => out.addPage(p));
        continue;
      }
      const bytes = type.includes('png') ? new Uint8Array(await blob.arrayBuffer())
        : type.includes('jpeg') || type.includes('jpg') ? new Uint8Array(await blob.arrayBuffer())
        : await toPng(blob);
      const img = type.includes('jpeg') || type.includes('jpg') ? await out.embedJpg(bytes) : await out.embedPng(bytes);
      const page = out.addPage([595.28, 841.89]); // A4 pt
      const font = await out.embedFont('Helvetica-Bold');
      page.drawText(`Annexure: ${item.label}`, { x: 34, y: 800, size: 13, font });
      page.drawText(name, { x: 34, y: 782, size: 10, font });
      const maxW = 527, maxH = 720;
      const s = Math.min(maxW / img.width, maxH / img.height, 1.6);
      const w = img.width * s, h = img.height * s;
      page.drawImage(img, { x: (595.28 - w) / 2, y: 770 - h, width: w, height: h });
    } catch {
      skipped.push(item.label);
    }
  }
  return { bytes: await out.save(), skipped };
};

export const downloadPdf = (bytes: Uint8Array, fileName: string) => {
  // saveAsHybrid: browser download on web, native save/share in the Android app
  saveAsHybrid(new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' }), fileName);
};
