/**
 * Builds the HR downloadable reports (rows + columns) from the report dataset and
 * writes them as formatted Excel or PDF files.
 */
import { format, differenceInCalendarDays, parseISO, addDays, isValid } from 'date-fns';
import type { HrmReportRow } from '../../../services/hrm.api';

export type ReportKey = 'bonus' | 'register' | 'joiners' | 'recruiters' | 'followups' | 'rejections';

export interface ReportColumn {
  header: string;
  key: string;
  width?: number; // Excel character width
  align?: 'left' | 'right' | 'center';
}

export interface BuiltReport {
  key: ReportKey;
  title: string;
  periodLabel: string;
  columns: ReportColumn[];
  rows: Record<string, string | number>[];
  summary: { label: string; value: string | number }[];
}

export const PROBATION_DAYS = 90;
const SLA_HOURS = 48;
const OPEN_STAGES = ['new', 'contacted', 'screened', 'interview', 'shortlisted', 'offer'];

const STAGE_LABEL: Record<string, string> = {
  new: 'New', contacted: 'Contacted', screened: 'Screened', interview: 'Interview',
  shortlisted: 'Shortlisted', offer: 'Offer', joined: 'Joined', rejected: 'Rejected',
};

const toDate = (v?: string | null): Date | null => {
  if (!v) return null;
  const d = parseISO(v);
  return isValid(d) ? d : null;
};
const fmtDate = (v?: string | null) => { const d = toDate(v); return d ? format(d, 'dd MMM yyyy') : ''; };
const fmtDateTime = (v?: string | null) => { const d = toDate(v); return d ? format(d, 'dd MMM yyyy, HH:mm') : ''; };
const stageLabel = (s?: string | null) => (s ? STAGE_LABEL[s] || s.charAt(0).toUpperCase() + s.slice(1) : '');
const text = (v: unknown) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim());

/** Inclusive YYYY-MM-DD range check; an empty bound is open. */
const inRange = (v: string | null | undefined, from: string, to: string) => {
  if (!from && !to) return true;
  const day = v ? v.slice(0, 10) : '';
  if (!day) return false;
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
};

export const joiningDateOf = (r: HrmReportRow) => r.confirmed_joining_date || r.joining_date || null;

export type BonusStatus = 'paid' | 'due' | 'probation' | 'no_date';

export function bonusInfo(r: HrmReportRow, today = new Date()) {
  const joined = toDate(joiningDateOf(r));
  const probationEnd = toDate(r.probation_end_date) || (joined ? addDays(joined, PROBATION_DAYS) : null);
  const daysServed = joined ? Math.max(0, differenceInCalendarDays(today, joined)) : null;
  let status: BonusStatus;
  if (r.bonus_paid_at) status = 'paid';
  else if (!probationEnd) status = 'no_date';
  else if (differenceInCalendarDays(probationEnd, today) <= 0) status = 'due';
  else status = 'probation';
  const daysLeft = probationEnd ? Math.max(0, differenceInCalendarDays(probationEnd, today)) : null;
  return { joined, probationEnd, daysServed, daysLeft, status };
}

export const BONUS_STATUS_LABEL: Record<BonusStatus, string> = {
  paid: 'Paid',
  due: 'Due for payment',
  probation: 'In probation',
  no_date: 'Joining date missing',
};

const periodLabelOf = (from: string, to: string) => {
  if (!from && !to) return 'All time';
  const f = from ? fmtDate(from) : 'Beginning';
  const t = to ? fmtDate(to) : 'Today';
  return `${f} – ${t}`;
};

export const REPORT_META: Record<ReportKey, { title: string; description: string; dateBasis: string }> = {
  bonus: {
    title: 'Referral Bonus Payout',
    description: 'Joined referrals with probation status, bonus due / paid and referrer payment details.',
    dateBasis: 'Filtered by joining date',
  },
  register: {
    title: 'Referral Register',
    description: 'Every referral received, with referrer, candidate, stage and assigned recruiter.',
    dateBasis: 'Filtered by referral date',
  },
  joiners: {
    title: 'New Joiners',
    description: 'Candidates who joined, with site, recruiter, referrer and days taken to hire.',
    dateBasis: 'Filtered by joining date',
  },
  recruiters: {
    title: 'Recruiter Performance',
    description: 'Per recruiter: candidates handled, stage progress, joins, rejections and SLA misses.',
    dateBasis: 'Filtered by referral date',
  },
  followups: {
    title: 'Pending Follow-ups (SLA)',
    description: 'Open candidates not yet joined or rejected, with age, last contact and 48h SLA status.',
    dateBasis: 'Current snapshot (ignores dates)',
  },
  rejections: {
    title: 'Rejections & Drop-outs',
    description: 'Rejected candidates with the date, stage reason, recruiter and referrer.',
    dateBasis: 'Filtered by rejection date',
  },
};

export function buildReport(key: ReportKey, data: HrmReportRow[], from: string, to: string, includesBank: boolean): BuiltReport {
  const today = new Date();
  const base = { key, title: REPORT_META[key].title, periodLabel: key === 'followups' ? `As of ${format(today, 'dd MMM yyyy')}` : periodLabelOf(from, to) };

  if (key === 'bonus') {
    const rows = data
      .filter((r) => r.current_stage === 'joined' && inRange(joiningDateOf(r), from, to))
      .map((r) => ({ r, b: bonusInfo(r, today) }))
      .sort((a, b) => (a.b.joined?.getTime() || 0) - (b.b.joined?.getTime() || 0));
    const columns: ReportColumn[] = [
      { header: '#', key: 'sno', width: 5, align: 'center' },
      { header: 'Referrer', key: 'referrer', width: 24 },
      { header: 'Referrer Mobile', key: 'referrerMobile', width: 15 },
      { header: 'Emp ID', key: 'empId', width: 12 },
      { header: 'Candidate', key: 'candidate', width: 24 },
      { header: 'Role', key: 'role', width: 22 },
      { header: 'Site', key: 'site', width: 14 },
      { header: 'Joined On', key: 'joined', width: 14 },
      { header: 'Probation Ends', key: 'probationEnd', width: 15 },
      { header: 'Days Served', key: 'daysServed', width: 12, align: 'right' },
      { header: 'Bonus Status', key: 'status', width: 20 },
      { header: 'Paid On', key: 'paidOn', width: 14 },
      ...(includesBank ? [
        { header: 'Bank', key: 'bank', width: 20 },
        { header: 'Account No.', key: 'account', width: 20 },
        { header: 'IFSC', key: 'ifsc', width: 14 },
        { header: 'UPI', key: 'upi', width: 22 },
      ] as ReportColumn[] : []),
    ];
    const out = rows.map(({ r, b }, i) => ({
      sno: i + 1,
      referrer: text(r.referrer_name),
      referrerMobile: text(r.referrer_mobile),
      empId: text(r.employee_id),
      candidate: text(r.candidate_name),
      role: text(r.candidate_role),
      site: text(r.site_location),
      joined: b.joined ? format(b.joined, 'dd MMM yyyy') : '',
      probationEnd: b.probationEnd ? format(b.probationEnd, 'dd MMM yyyy') : '',
      daysServed: b.daysServed ?? '',
      status: b.status === 'probation' ? `In probation (${b.daysLeft}d left)` : BONUS_STATUS_LABEL[b.status],
      paidOn: fmtDate(r.bonus_paid_at),
      ...(includesBank ? { bank: text(r.bank_name), account: text(r.account_number), ifsc: text(r.ifsc_code), upi: text(r.upi_id) } : {}),
    }));
    const count = (s: BonusStatus) => rows.filter((x) => x.b.status === s).length;
    return {
      ...base, columns, rows: out,
      summary: [
        { label: 'Joined referrals', value: rows.length },
        { label: 'Due for payment', value: count('due') },
        { label: 'In probation', value: count('probation') },
        { label: 'Paid', value: count('paid') },
      ],
    };
  }

  if (key === 'register') {
    const rows = data.filter((r) => inRange(r.created_at, from, to));
    const columns: ReportColumn[] = [
      { header: '#', key: 'sno', width: 5, align: 'center' },
      { header: 'Referred On', key: 'created', width: 14 },
      { header: 'Referrer', key: 'referrer', width: 22 },
      { header: 'Referrer Mobile', key: 'referrerMobile', width: 15 },
      { header: 'Candidate', key: 'candidate', width: 22 },
      { header: 'Candidate Mobile', key: 'candidateMobile', width: 15 },
      { header: 'Role', key: 'role', width: 22 },
      { header: 'Site', key: 'site', width: 13 },
      { header: 'Source', key: 'source', width: 14 },
      { header: 'Stage', key: 'stage', width: 12 },
      { header: 'Recruiter', key: 'recruiter', width: 22 },
      { header: 'Calls', key: 'calls', width: 7, align: 'right' },
      { header: 'ATS %', key: 'ats', width: 8, align: 'right' },
    ];
    const out = rows.map((r, i) => ({
      sno: i + 1,
      created: fmtDate(r.created_at),
      referrer: text(r.referrer_name),
      referrerMobile: text(r.referrer_mobile),
      candidate: text(r.candidate_name),
      candidateMobile: text(r.candidate_mobile),
      role: text(r.candidate_role),
      site: text(r.site_location),
      source: text(r.source_channel || r.application_source || 'Referral'),
      stage: stageLabel(r.current_stage),
      recruiter: text(r.assigned_hr_name || 'Unassigned'),
      calls: r.call_count,
      ats: r.ats_score_pct !== null && r.ats_score_pct !== undefined && r.ats_score_pct !== '' ? Math.round(Number(r.ats_score_pct)) : '',
    }));
    return {
      ...base, columns, rows: out,
      summary: [
        { label: 'Referrals', value: rows.length },
        { label: 'Joined', value: rows.filter((r) => r.current_stage === 'joined').length },
        { label: 'Rejected', value: rows.filter((r) => r.current_stage === 'rejected').length },
        { label: 'Unassigned', value: rows.filter((r) => !r.assigned_hr_id).length },
      ],
    };
  }

  if (key === 'joiners') {
    const rows = data
      .filter((r) => r.current_stage === 'joined' && inRange(joiningDateOf(r), from, to))
      .sort((a, b) => text(joiningDateOf(a)).localeCompare(text(joiningDateOf(b))));
    const columns: ReportColumn[] = [
      { header: '#', key: 'sno', width: 5, align: 'center' },
      { header: 'Candidate', key: 'candidate', width: 24 },
      { header: 'Mobile', key: 'mobile', width: 15 },
      { header: 'Role', key: 'role', width: 24 },
      { header: 'Site', key: 'site', width: 14 },
      { header: 'Joined On', key: 'joined', width: 14 },
      { header: 'Referred On', key: 'created', width: 14 },
      { header: 'Days to Hire', key: 'daysToHire', width: 12, align: 'right' },
      { header: 'Referrer', key: 'referrer', width: 22 },
      { header: 'Recruiter', key: 'recruiter', width: 22 },
    ];
    const hireDays: number[] = [];
    const out = rows.map((r, i) => {
      const j = toDate(joiningDateOf(r));
      const c = toDate(r.created_at);
      const d = j && c ? Math.max(0, differenceInCalendarDays(j, c)) : null;
      if (d !== null) hireDays.push(d);
      return {
        sno: i + 1,
        candidate: text(r.candidate_name),
        mobile: text(r.candidate_mobile),
        role: text(r.candidate_role),
        site: text(r.site_location),
        joined: j ? format(j, 'dd MMM yyyy') : '',
        created: fmtDate(r.created_at),
        daysToHire: d ?? '',
        referrer: text(r.referrer_name),
        recruiter: text(r.assigned_hr_name || 'Unassigned'),
      };
    });
    const avg = hireDays.length ? Math.round(hireDays.reduce((a, b) => a + b, 0) / hireDays.length) : 0;
    return {
      ...base, columns, rows: out,
      summary: [
        { label: 'Joined', value: rows.length },
        { label: 'Avg days to hire', value: avg },
      ],
    };
  }

  if (key === 'recruiters') {
    const rows = data.filter((r) => inRange(r.created_at, from, to));
    const groups = new Map<string, HrmReportRow[]>();
    for (const r of rows) {
      const name = r.assigned_hr_name || 'Unassigned';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name)!.push(r);
    }
    const progressed = (r: HrmReportRow) => r.current_stage && r.current_stage !== 'new';
    const reached = (r: HrmReportRow, stages: string[]) => stages.includes(String(r.current_stage));
    const slaMiss = (r: HrmReportRow) => {
      const start = toDate(r.assigned_at || r.created_at);
      if (!start) return false;
      const first = toDate(r.first_call_at);
      const end = first || today;
      return (end.getTime() - start.getTime()) / 36e5 > SLA_HOURS;
    };
    const columns: ReportColumn[] = [
      { header: '#', key: 'sno', width: 5, align: 'center' },
      { header: 'Recruiter', key: 'recruiter', width: 26 },
      { header: 'Candidates', key: 'total', width: 11, align: 'right' },
      { header: 'Contacted+', key: 'contacted', width: 11, align: 'right' },
      { header: 'Interview+', key: 'interview', width: 11, align: 'right' },
      { header: 'Offer', key: 'offer', width: 8, align: 'right' },
      { header: 'Joined', key: 'joined', width: 8, align: 'right' },
      { header: 'Rejected', key: 'rejected', width: 9, align: 'right' },
      { header: 'Open', key: 'open', width: 8, align: 'right' },
      { header: 'Calls Logged', key: 'calls', width: 12, align: 'right' },
      { header: '48h SLA Missed', key: 'sla', width: 14, align: 'right' },
      { header: 'Conversion %', key: 'conversion', width: 13, align: 'right' },
    ];
    const out = Array.from(groups.entries())
      .map(([name, list]) => {
        const joined = list.filter((r) => r.current_stage === 'joined').length;
        return {
          recruiter: name,
          total: list.length,
          contacted: list.filter(progressed).length,
          interview: list.filter((r) => reached(r, ['interview', 'shortlisted', 'offer', 'joined'])).length,
          offer: list.filter((r) => reached(r, ['offer', 'joined'])).length,
          joined,
          rejected: list.filter((r) => r.current_stage === 'rejected').length,
          open: list.filter((r) => OPEN_STAGES.includes(String(r.current_stage))).length,
          calls: list.reduce((a, r) => a + (r.call_count || 0), 0),
          sla: name === 'Unassigned' ? '' : list.filter(slaMiss).length,
          conversion: list.length ? Number(((joined / list.length) * 100).toFixed(1)) : 0,
        };
      })
      .sort((a, b) => (a.recruiter === 'Unassigned' ? 1 : b.recruiter === 'Unassigned' ? -1 : b.total - a.total))
      .map((r, i) => ({ sno: i + 1, ...r }));
    return {
      ...base, columns, rows: out,
      summary: [
        { label: 'Recruiters', value: out.filter((r) => r.recruiter !== 'Unassigned').length },
        { label: 'Candidates', value: rows.length },
        { label: 'Joined', value: rows.filter((r) => r.current_stage === 'joined').length },
      ],
    };
  }

  if (key === 'followups') {
    const rows = data
      .filter((r) => OPEN_STAGES.includes(String(r.current_stage)))
      .map((r) => {
        const start = toDate(r.assigned_at || r.created_at);
        const ageHours = start ? (today.getTime() - start.getTime()) / 36e5 : 0;
        const overdue = !r.first_call_at && ageHours > SLA_HOURS;
        return { r, ageHours, overdue };
      })
      .sort((a, b) => Number(b.overdue) - Number(a.overdue) || b.ageHours - a.ageHours);
    const columns: ReportColumn[] = [
      { header: '#', key: 'sno', width: 5, align: 'center' },
      { header: 'Candidate', key: 'candidate', width: 22 },
      { header: 'Mobile', key: 'mobile', width: 15 },
      { header: 'Role', key: 'role', width: 22 },
      { header: 'Site', key: 'site', width: 13 },
      { header: 'Stage', key: 'stage', width: 12 },
      { header: 'Recruiter', key: 'recruiter', width: 22 },
      { header: 'Referred On', key: 'created', width: 14 },
      { header: 'Age (days)', key: 'age', width: 10, align: 'right' },
      { header: 'Last Contact', key: 'lastCall', width: 18 },
      { header: 'SLA', key: 'sla', width: 16 },
    ];
    const out = rows.map(({ r, ageHours, overdue }, i) => ({
      sno: i + 1,
      candidate: text(r.candidate_name),
      mobile: text(r.candidate_mobile),
      role: text(r.candidate_role),
      site: text(r.site_location),
      stage: stageLabel(r.current_stage),
      recruiter: text(r.assigned_hr_name || 'Unassigned'),
      created: fmtDate(r.created_at),
      age: Math.floor(ageHours / 24),
      lastCall: r.last_call_at ? fmtDateTime(r.last_call_at) : 'No contact yet',
      sla: overdue ? 'Overdue (no contact)' : r.first_call_at ? 'Contacted' : 'Within 48h',
    }));
    return {
      ...base, columns, rows: out,
      summary: [
        { label: 'Open candidates', value: rows.length },
        { label: 'SLA overdue', value: rows.filter((x) => x.overdue).length },
        { label: 'Unassigned', value: rows.filter((x) => !x.r.assigned_hr_id).length },
      ],
    };
  }

  // rejections
  const rows = data
    .filter((r) => r.current_stage === 'rejected' && inRange(r.last_stage_at || r.created_at, from, to))
    .sort((a, b) => text(b.last_stage_at).localeCompare(text(a.last_stage_at)));
  const columns: ReportColumn[] = [
    { header: '#', key: 'sno', width: 5, align: 'center' },
    { header: 'Candidate', key: 'candidate', width: 22 },
    { header: 'Mobile', key: 'mobile', width: 15 },
    { header: 'Role', key: 'role', width: 22 },
    { header: 'Site', key: 'site', width: 13 },
    { header: 'Referred On', key: 'created', width: 14 },
    { header: 'Rejected On', key: 'rejected', width: 14 },
    { header: 'Reason', key: 'reason', width: 40 },
    { header: 'Recruiter', key: 'recruiter', width: 22 },
    { header: 'Referrer', key: 'referrer', width: 22 },
  ];
  const out = rows.map((r, i) => ({
    sno: i + 1,
    candidate: text(r.candidate_name),
    mobile: text(r.candidate_mobile),
    role: text(r.candidate_role),
    site: text(r.site_location),
    created: fmtDate(r.created_at),
    rejected: fmtDate(r.last_stage_at),
    reason: text(r.last_stage_reason || '—'),
    recruiter: text(r.assigned_hr_name || 'Unassigned'),
    referrer: text(r.referrer_name),
  }));
  return { ...base, columns, rows: out, summary: [{ label: 'Rejected', value: rows.length }] };
}

// ── File writers ─────────────────────────────────────────────────────────────

const BRAND = 'Paradigm Services';
const BRAND_GREEN = '006B3F';
const fileStem = (r: BuiltReport) =>
  `${r.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${format(new Date(), 'yyyy-MM-dd')}`;

export async function downloadExcel(report: BuiltReport) {
  const [ExcelJSModule, { saveAs }] = await Promise.all([
    import('exceljs'),
    import('../../../utils/fileDownloader'),
  ]);
  const ExcelJS: any = (ExcelJSModule as any).default || ExcelJSModule;
  const wb = new ExcelJS.Workbook();
  wb.creator = BRAND;
  wb.created = new Date();
  const ws = wb.addWorksheet(report.title.slice(0, 31), {
    views: [{ state: 'frozen', ySplit: 5 }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
  });
  const n = report.columns.length;

  ws.mergeCells(1, 1, 1, n);
  ws.getCell(1, 1).value = `${BRAND} — ${report.title}`;
  ws.getCell(1, 1).font = { bold: true, size: 14, color: { argb: 'FF' + BRAND_GREEN } };

  ws.mergeCells(2, 1, 2, n);
  ws.getCell(2, 1).value = `Period: ${report.periodLabel}   ·   Generated: ${format(new Date(), 'dd MMM yyyy, HH:mm')}`;
  ws.getCell(2, 1).font = { size: 10, color: { argb: 'FF64748B' } };

  ws.mergeCells(3, 1, 3, n);
  ws.getCell(3, 1).value = report.summary.map((s) => `${s.label}: ${s.value}`).join('   ·   ');
  ws.getCell(3, 1).font = { bold: true, size: 10 };

  const header = ws.getRow(5);
  report.columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + BRAND_GREEN } };
    cell.alignment = { vertical: 'middle', horizontal: c.align || 'left', wrapText: true };
    ws.getColumn(i + 1).width = c.width || 16;
  });
  header.height = 22;

  report.rows.forEach((row, ri) => {
    const r = ws.getRow(6 + ri);
    report.columns.forEach((c, ci) => {
      const cell = r.getCell(ci + 1);
      cell.value = row[c.key] as any;
      cell.alignment = { vertical: 'top', horizontal: c.align || 'left', wrapText: c.key === 'reason' };
      cell.border = { bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } } };
      if (ri % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
    });
  });

  if (report.rows.length) {
    ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5 + report.rows.length, column: n } };
  } else {
    ws.mergeCells(6, 1, 6, n);
    ws.getCell(6, 1).value = 'No records for this period.';
    ws.getCell(6, 1).font = { italic: true, color: { argb: 'FF94A3B8' } };
  }

  const buf = await wb.xlsx.writeBuffer();
  saveAs(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${fileStem(report)}.xlsx`);
}

export async function downloadPdf(report: BuiltReport) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();

  doc.setFillColor(0, 107, 63);
  doc.rect(0, 0, pageW, 4, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(0, 107, 63);
  doc.text(report.title, 14, 15);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(BRAND, pageW - 14, 15, { align: 'right' });
  doc.text(`Period: ${report.periodLabel}   ·   Generated: ${format(new Date(), 'dd MMM yyyy, HH:mm')}`, 14, 21);
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.text(report.summary.map((s) => `${s.label}: ${s.value}`).join('     '), 14, 27);

  const totalWidth = report.columns.reduce((a, c) => a + (c.width || 16), 0);
  const usable = pageW - 20;
  const columnStyles: Record<number, any> = {};
  report.columns.forEach((c, i) => {
    columnStyles[i] = { cellWidth: ((c.width || 16) / totalWidth) * usable, halign: c.align || 'left' };
  });

  autoTable(doc, {
    startY: 31,
    margin: { left: 10, right: 10 },
    head: [report.columns.map((c) => c.header)],
    body: report.rows.length
      ? report.rows.map((row) => report.columns.map((c) => text(row[c.key])))
      : [[{ content: 'No records for this period.', colSpan: report.columns.length, styles: { halign: 'center', textColor: [148, 163, 184], fontStyle: 'italic' } } as any]],
    styles: { fontSize: report.columns.length > 13 ? 6.5 : 7.5, cellPadding: 1.6, overflow: 'linebreak', valign: 'top' },
    headStyles: { fillColor: [0, 107, 63], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles,
    didDrawPage: () => {
      const pageH = doc.internal.pageSize.getHeight();
      doc.setFontSize(8);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(148, 163, 184);
      doc.text(`${BRAND} · ${report.title}`, 10, pageH - 6);
      doc.text(`Page ${doc.getCurrentPageInfo().pageNumber}`, pageW - 10, pageH - 6, { align: 'right' });
    },
  });

  doc.save(`${fileStem(report)}.pdf`);
}
