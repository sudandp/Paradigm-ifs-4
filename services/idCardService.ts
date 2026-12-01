import { supabase } from './supabase';
import type { PrintAdjustments } from '../utils/idCardRenderer';

/**
 * Employee ID card printing (see supabase/migrations/20261130120000_id_card_printing.sql).
 * All reads/writes go through SECURITY DEFINER RPCs that check the caller's role.
 */

export type IdCardJobStatus = 'due' | 'queued' | 'printing' | 'printed' | 'failed' | 'confirmed' | 'removed';

export interface IdCardJob {
  id: string;
  submissionId: string;
  status: IdCardJobStatus;
  dueDate: string;
  companyId: string | null;
  copies: number;
  hasImages: boolean;
  queuedAt: string | null;
  printingStartedAt: string | null;
  printedAt: string | null;
  printedBy: string | null;
  agentMessage: string | null;
  confirmedAt: string | null;
  confirmedByName: string | null;
  confirmNote: string | null;
  reprintCount: number;
  reprintReason: string | null;
  history: { at: string; event: string; by?: string; note?: string }[];
  createdAt: string;
  employeeId: string | null;
  enrollmentDate: string | null;
  personal: Record<string, any>;
  organization: Record<string, any>;
  organizationName: string | null;
  enrolledById: string | null;
  enrolledByName: string | null;
  epfoEmpNo: string | null;
  epfoMemberId: string | null;
  cardOverrides?: { site?: string } | null;
  isManual?: boolean; // card created by hand for staff not onboarded in the app
}

export interface IdCardEdit {
  firstName: string;
  middleName: string;
  lastName: string;
  designation: string;
  bloodGroup: string;
  mobile: string;
  emergencyContactName: string;
  emergencyContactNumber: string;
  joiningDate: string; // yyyy-mm-dd
  empId: string;
  site: string;
  photoPath?: string | null; // new photo uploaded to storage
  company?: 'paradigm' | 'southwall'; // manual cards only
}

export const COMPANY_IDS = {
  paradigm: { id: 'comp_1774006215885', name: 'Paradigm Integrated Facility Services' },
  southwall: { id: 'comp_1774527590821', name: 'SouthWall Security LLP' },
} as const;

export interface EpfoRow {
  uan: string;
  memberId: string;
  empNo: string;
  name: string;
  dob: string | null; // yyyy-mm-dd
  mobile: string;
}

export interface EpfoResult {
  rowNo: number;
  memberId: string | null;
  empNo: string | null;
  csvName: string | null;
  submissionId: string | null;
  employeeName: string | null;
  currentEmpNo: string | null;
  matchedBy: string | null;
  result: string;
}

export interface PrinterWebData {
  at?: string;
  error?: string;
  state?: string | null;
  queue?: string | null;
  counters?: {
    goodCards: number | null; cardsPicked: number | null; jobsFailed: number | null; lostCards: number | null;
    sinceCleaning: number | null; cleaningRuns: number | null;
  };
  active?: { code: number; hex: string; severity: string; module?: string }[];
  ribbon?: { installed?: boolean; percent: number | null; partNumber?: string | null; lotCode?: string | null; serialNumber?: string | null } | null;
}

export interface PrinterState {
  ok: boolean;
  code: string;
  message: string;
  raw?: Record<string, any>;
  web?: PrinterWebData; // read by the print agent from the printer's own web API
}

export interface IdCardCandidate {
  submissionId: string;
  employeeName: string;
  employeeId: string | null;
  designation: string | null;
  site: string | null;
  enrollmentDate: string | null;
  fcuStatus: string | null;
}

export interface IdCardSettings {
  dueDays: number;
  dueMode?: 'days' | 'monthly';
  monthlyCutoffDay?: number;
  monthlyDueDay?: number;
  reminderDays: number;
  requireFcu: boolean;
  applyFrom: string;
  notifyRoleIds: string[];
  notifyEnrollerOnDue: boolean;
  notifyEnrollerOnConfirm: boolean;
  notifyManagerOnConfirm: boolean;
  agentConfigured: boolean;
  agentLastSeenAt: string | null;
  agentInfo: Record<string, any> | null;
  ribbonCapacity: number;
  lowRibbonPercent: number;
  ribbonCost: number;
  cardCost: number;
  printAdjustments: PrintAdjustments;
  printerState: PrinterState | null;
  printerStateAt: string | null;
}

export interface IdCardConsumables {
  cards: number;
  sides: number;
  reprints: number;
  byDay: { day: string; cards: number; sides: number }[];
  byCompany: { company: string; cards: number; reprints: number | null }[];
  costPerSide: number;
  cardCost: number;
  estimatedCost: number;
  events: { kind: 'ribbon_replaced' | 'cards_loaded'; quantity: number; cost: number; note: string | null; at: string; by: string | null }[];
  status: {
    ribbonCapacity: number;
    ribbonUsed: number;
    ribbonRemaining: number;
    ribbonPercent: number;
    ribbonSince: string | null;
    lowPercent: number;
    cardsLoaded: number | null;
    cardsUsed: number;
    cardsRemaining: number | null;
    cardsSince: string | null;
  };
}

const snakeToCamel = (k: string) => k.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const camelRow = (row: Record<string, any>) =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [snakeToCamel(k), v]));

/** Submissions store personal/organization JSON in snake_case (first_name, blood_group...). */
const deepCamel = (v: any): any => {
  if (Array.isArray(v)) return v.map(deepCamel);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [snakeToCamel(k), deepCamel(x)]));
  }
  return v;
};

const fail = (error: any): never => {
  throw new Error(error?.message || 'Request failed');
};

export const idCardService = {
  async getJobs(): Promise<IdCardJob[]> {
    const { data, error } = await supabase.rpc('get_id_card_jobs');
    if (error) fail(error);
    return (data || []).map((r: any) => {
      const row = camelRow(r) as IdCardJob;
      row.personal = deepCamel(row.personal || {});
      row.organization = deepCamel(row.organization || {});
      return row;
    });
  },

  async getSettings(): Promise<IdCardSettings | null> {
    const { data, error } = await supabase.rpc('get_id_card_settings');
    if (error) fail(error);
    if (!data) return null;
    const s = camelRow(data) as IdCardSettings;
    s.ribbonCost = Number(s.ribbonCost || 0);
    s.cardCost = Number(s.cardCost || 0);
    return s;
  },

  async saveSettings(s: IdCardSettings): Promise<void> {
    const { error } = await supabase.rpc('save_id_card_settings', {
      p_due_days: s.dueDays,
      p_reminder_days: s.reminderDays,
      p_require_fcu: s.requireFcu,
      p_apply_from: s.applyFrom,
      p_notify_role_ids: s.notifyRoleIds,
      p_notify_enroller_on_due: s.notifyEnrollerOnDue,
      p_notify_enroller_on_confirm: s.notifyEnrollerOnConfirm,
      p_notify_manager_on_confirm: s.notifyManagerOnConfirm,
    });
    if (error) fail(error);
    const { error: e2 } = await supabase.rpc('save_id_card_due_rule', {
      p_mode: s.dueMode || 'days', p_cutoff_day: s.monthlyCutoffDay ?? 14, p_due_day: s.monthlyDueDay ?? 15,
    });
    if (e2 && !/save_id_card_due_rule/.test(e2.message)) fail(e2);
    if (e2 && s.dueMode === 'monthly') throw new Error('Run migration 20261201160000_id_card_monthly_due.sql to use the monthly rule');
  },

  async runDueCheckNow(): Promise<{ new: number; reminded: number }> {
    const { data, error } = await supabase.rpc('run_id_card_due_check_now');
    if (error) fail(error);
    return data as any;
  },

  /** Send the rendered card (PNG data URLs) to the print agent on the Windows server. */
  async queuePrint(jobId: string, frontPng: string, backPng: string | null, copies = 1, reprintReason?: string): Promise<void> {
    const { error } = await supabase.rpc('queue_id_card_print', {
      p_job_id: jobId,
      p_front_png: frontPng,
      p_back_png: backPng,
      p_copies: copies,
      p_reprint_reason: reprintReason || null,
    });
    if (error) fail(error);
  },

  async cancelPrint(jobId: string): Promise<void> {
    const { error } = await supabase.rpc('cancel_id_card_print', { p_job_id: jobId });
    if (error) fail(error);
  },

  /** Printed from the browser print dialog instead of the agent. */
  async markPrinted(jobId: string, reprintReason?: string): Promise<void> {
    const { error } = await supabase.rpc('mark_id_card_printed', { p_job_id: jobId, p_reprint_reason: reprintReason || null });
    if (error) fail(error);
  },

  /** HR confirms hand-over; alerts the enrolling field officer + reporting manager (in-app + push). */
  async confirm(jobId: string, note: string | undefined, employeeName: string): Promise<number> {
    const { data, error } = await supabase.rpc('confirm_id_card', { p_job_id: jobId, p_note: note || null });
    if (error) fail(error);
    const userIds = (data as string[] | null) || [];
    if (userIds.length > 0) {
      supabase.functions
        .invoke('send-notification', {
          body: {
            userIds,
            title: '🪪 ID card ready',
            message: `ID card for ${employeeName} has been printed and confirmed by HR.${note ? ` Note: ${note}` : ''}`,
            data: { link: '/verification/id-cards', jobId },
          },
        })
        .catch(err => console.warn('[idCardService.confirm] push failed:', err));
    }
    return userIds.length;
  },

  /** Consumables report for a date range (yyyy-mm-dd, IST). */
  async getConsumables(from: string, to: string): Promise<IdCardConsumables> {
    const { data, error } = await supabase.rpc('get_id_card_consumables', { p_from: from, p_to: to });
    if (error) fail(error);
    return data as IdCardConsumables;
  },

  /** Real printer usage for a period, from the daily printer counter history (null cards = not enough history yet). */
  async getPrinterUsage(from: string, to: string): Promise<{ cards: number | null; counterEnd: number | null; trackedFrom: string | null; byDay: { day: string; cards: number; ribbon: number | null }[] } | null> {
    const { data, error } = await supabase.rpc('get_id_card_printer_usage', { p_from: from, p_to: to });
    if (error) return null; // migration not applied yet
    return data as any;
  },

  async recordConsumable(kind: 'ribbon_replaced' | 'cards_loaded', quantity: number, cost?: number, note?: string): Promise<void> {
    const { error } = await supabase.rpc('record_id_card_consumable', {
      p_kind: kind, p_quantity: quantity, p_cost: cost || 0, p_note: note || null,
    });
    if (error) fail(error);
  },

  async savePrintSettings(s: Pick<IdCardSettings, 'ribbonCapacity' | 'lowRibbonPercent' | 'ribbonCost' | 'cardCost' | 'printAdjustments'>): Promise<void> {
    const { error } = await supabase.rpc('save_id_card_print_settings', {
      p_ribbon_capacity: s.ribbonCapacity,
      p_low_ribbon_percent: s.lowRibbonPercent,
      p_ribbon_cost: s.ribbonCost,
      p_card_cost: s.cardCost,
      p_adjustments: s.printAdjustments,
    });
    if (error) fail(error);
  },

  /** EPFO Active Members import: preview (apply=false) or write (apply=true). */
  async importEpfo(rows: EpfoRow[], apply: boolean): Promise<EpfoResult[]> {
    const { data, error } = await supabase.rpc('import_epfo_members', { p_rows: rows, p_apply: apply });
    if (error) fail(error);
    return (data || []).map((r: any) => camelRow(r) as EpfoResult);
  },

  /** Set the Emp ID printed on the card (EPFO / payroll number); empty clears it. */
  async setEmpNo(submissionId: string, empNo: string): Promise<void> {
    const { error } = await supabase.rpc('set_id_card_emp_no', { p_submission_id: submissionId, p_emp_no: empNo || null });
    if (error) fail(error);
  },

  /** Upload a replacement photo (resized JPEG) and return its storage path. */
  async uploadPhoto(submissionId: string, file: File): Promise<{ path: string; size: number }> {
    const blob: Blob = await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const max = 900;
        const s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * s);
        c.height = Math.round(img.height * s);
        c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(b => (b ? resolve(b) : reject(new Error('Could not read the photo'))), 'image/jpeg', 0.9);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Not a valid image')); };
      img.src = url;
    });
    const path = `id-card-photos/${submissionId}/${Date.now()}.jpg`;
    const { error } = await supabase.storage.from('onboarding-documents').upload(path, blob, { contentType: 'image/jpeg', upsert: true });
    if (error) fail(error);
    return { path, size: blob.size };
  },

  /** Save card details: personal / organization fields on the onboarding record, site on the card only. */
  async updateDetails(job: IdCardJob, e: IdCardEdit, photo?: { path: string; size: number } | null): Promise<void> {
    const personal: Record<string, any> = {
      first_name: e.firstName.trim(),
      middle_name: e.middleName.trim(),
      last_name: e.lastName.trim(),
      blood_group: e.bloodGroup,
      mobile: e.mobile.trim(),
      emergency_contact_name: e.emergencyContactName.trim(),
      emergency_contact_number: e.emergencyContactNumber.trim(),
    };
    if (photo) personal.photo = { name: 'id-card-photo.jpg', type: 'image/jpeg', size: photo.size, preview: '', path: photo.path };
    const organization: Record<string, any> = { designation: e.designation.trim() };
    if (e.joiningDate) organization.joining_date = e.joiningDate;
    const siteDefault = job.organizationName || job.organization?.organizationName || '';
    const { error } = await supabase.rpc('update_id_card_details', {
      p_job_id: job.id,
      p_personal: personal,
      p_organization: organization,
      p_emp_no: e.empId.trim() === (job.epfoEmpNo || '') ? null : e.empId.trim(),
      p_site: e.site.trim() === siteDefault ? '' : e.site.trim(),
    });
    if (error) fail(error);
  },

  /** Create a card for staff not onboarded in the app (paper data sheet); goes to Due to print. */
  async createManual(e: IdCardEdit, photo?: { path: string; size: number } | null): Promise<string> {
    const co = COMPANY_IDS[e.company || 'paradigm'];
    const data = {
      personal: {
        first_name: e.firstName.trim(), middle_name: e.middleName.trim(), last_name: e.lastName.trim(),
        blood_group: e.bloodGroup, mobile: e.mobile.trim(),
        emergency_contact_name: e.emergencyContactName.trim(), emergency_contact_number: e.emergencyContactNumber.trim(),
        ...(photo ? { photo: { name: 'id-card-photo.jpg', type: 'image/jpeg', size: photo.size, preview: '', path: photo.path } } : {}),
      },
      organization: { designation: e.designation.trim(), joining_date: e.joiningDate || null, company_id: co.id, company_name: co.name },
      organization_name: e.site.trim(),
      emp_no: e.empId.trim(),
    };
    const { data: id, error } = await supabase.rpc('create_manual_id_card', { p_data: data });
    if (error) fail(error);
    return id as string;
  },

  /** Take cards off "Due to print" (kept as Removed so the daily check skips them). */
  async removeJobs(jobIds: string[], reason?: string): Promise<number> {
    const { data, error } = await supabase.rpc('remove_id_card_jobs', { p_job_ids: jobIds, p_reason: reason || null });
    if (error) fail(error);
    return (data as number) || 0;
  },

  /** Put removed cards back into "Due to print" (also Undo). */
  async restoreJobs(jobIds: string[]): Promise<number> {
    const { data, error } = await supabase.rpc('restore_id_card_jobs', { p_job_ids: jobIds });
    if (error) fail(error);
    return (data as number) || 0;
  },

  /** Verified employees not yet in the ID card list (max 50). */
  async getCandidates(search?: string): Promise<IdCardCandidate[]> {
    const { data, error } = await supabase.rpc('get_id_card_candidates', { p_search: search || null });
    if (error) fail(error);
    return (data || []).map((r: any) => camelRow(r) as IdCardCandidate);
  },

  /** Add an employee to "Due to print" now (testing, lost card, existing staff). */
  async addJob(submissionId: string, reason?: string): Promise<string> {
    const { data, error } = await supabase.rpc('add_id_card_job', { p_submission_id: submissionId, p_reason: reason || null });
    if (error) fail(error);
    return data as string;
  },

  /** Create a new agent token: returns the plain token (show once); only its sha256 is stored. */
  async rotateAgentToken(): Promise<string> {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const token = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    const { error } = await supabase.rpc('set_id_card_agent_token', { p_token_hash: hash });
    if (error) fail(error);
    return token;
  },
};
