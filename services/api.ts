import { createClient, PostgrestResponse } from '@supabase/supabase-js';
import { presentAddressBlocker } from '../utils/addressLocality';
import { getFullName } from '../utils/personName';
import { Capacitor } from '@capacitor/core';
import { getApiUrl, apiFetch } from '../utils/apiClient';
import { supabase, ensureSupabaseAuthSession } from './supabase';
import { dispatchNotificationFromRules } from './notificationService';
import type {
  OnboardingData, ExistingOnboardingMatch, User, Organization, OrganizationGroup, AttendanceEvent, Location, AttendanceSettings, Holiday,
  LeaveBalance, LeaveRequest, Task, Notification, SiteConfiguration, Entity, Policy, Insurance,
  ManpowerDetail, BackOfficeIdSeries, SiteStaffDesignation, Asset, MasterTool, MasterToolsList,
  SiteGentsUniformConfig, MasterGentsUniforms, SiteLadiesUniformConfig, MasterLadiesUniforms, UniformRequest,
  SiteUniformDetailsConfig, EnrollmentRules, InvoiceData, UserRole, UploadedFile, SalaryChangeRequest, SiteStaff, SiteStaffConfig, SiteStaffConfigLog,
  SubmissionCostBreakdown, TaskGroup, Role, SupportTicket, TicketPost, TicketComment, VerificationResult, CompOffLog,
  ExtraWorkLog, PerfiosVerificationData, HolidayListItem, UniformRequestItem, IssuedTool, RecurringHolidayRule,
  BiometricDevice, ChecklistTemplate, FieldReport, FieldAttendanceViolation,
  NotificationRule, AutomatedNotificationRule, ScheduledNotification, NotificationType, Company, GmcPolicySettings, StaffAttendanceRules,
  GmcSubmission, UserHoliday, AttendanceUnlockRequest, LeaveType, SiteAttendanceRecord, SiteInvoiceRecord, SiteInvoiceDefault, SiteFinanceRecord,
  CommunicationLog, RevisionLog, UserChild, FamilyVerificationRecord, RoutePoint,
  AttendanceReportType, ReportEmailPayload,
  SiteResponsibilityMatrix, SiteChangeRequest, UserActivityStatus
} from '../types';
import { Preferences } from '@capacitor/preferences';

/** users columns read by the leave balance calculation (getLeaveBalancesForUser). */
const LEAVE_BALANCE_USER_COLUMNS = `
  role_id,
  role:roles(display_name),
  earned_leave_opening_balance,
  earned_leave_opening_date,
  sick_leave_opening_balance,
  sick_leave_opening_date,
  child_care_leave_opening_balance,
  child_care_leave_opening_date,
  comp_off_opening_balance,
  comp_off_opening_date,
  floating_leave_opening_balance,
  floating_leave_opening_date,
  joining_date,
  gender,
  created_at,
  organization_name,
  society_name,
  society_id,
  location_id,
  companies!users_society_id_fkey(location)
`;

/** The company's location is the employee's location for holiday rules. */
const withCompanyLocation = (userData: any) => {
  if (userData?.companies) {
    const compLocation = Array.isArray(userData.companies) ? userData.companies[0]?.location : userData.companies?.location;
    if (compLocation) userData.location = compLocation;
  }
  return userData;
};

/** Inputs of the leave balance calculation for one employee, loaded in bulk by getLeaveBalancesForUsers. */
export interface LeaveBalancePrefetch {
  settingsData: any;
  userData: any;
  approvedLeaves: any[];
  compOffData: any[];
  otData: any[];
  holidays: any[];
  recurringHolidays: any[];
  yearEvents: any[];
  userHolidays: any[];
  approvedChildren: any[];
}

/** route_history columns needed to compute travel distance (see calculateDailyPathTravelKm). */
export const ROUTE_POINT_TRAVEL_COLUMNS = 'id, user_id, latitude, longitude, timestamp';

/**
 * Run async tasks with at most `limit` in flight, keeping result order. Bulk report
 * fetches are split into chunks; firing every chunk at once floods the database and
 * makes unrelated queries (leave requests, dashboard events) hit their timeouts.
 */
export const mapWithConcurrency = async <T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> => {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx]);
    }
  }));
  return results;
};

/**
 * Share one in-flight/recent request between callers for `ttlMs`. Used for lookups that are the
 * same for every employee (settings row, company holidays) when a report loads many employees.
 * Failures are not kept, so the next caller retries.
 */
const sharedLookupCache = new Map<string, { expiresAt: number; promise: Promise<any> }>();
const sharedLookup = <T,>(key: string, ttlMs: number, load: () => PromiseLike<T>): Promise<T> => {
  const hit = sharedLookupCache.get(key);
  if (hit && Date.now() < hit.expiresAt) return hit.promise;
  const promise = Promise.resolve(load()).then(
    (value: any) => {
      if (value && typeof value === 'object' && 'error' in value && value.error) sharedLookupCache.delete(key);
      return value;
    },
    (err) => {
      sharedLookupCache.delete(key);
      throw err;
    }
  );
  sharedLookupCache.set(key, { expiresAt: Date.now() + ttlMs, promise });
  return promise;
};
import { INITIAL_SITE_RESPONSIBILITY_DATA } from '../data/initialSiteResponsibilityData';
import { 
  normalizeCompanyShortName, 
  normalizeOpsInchargeName, 
  normalizeHrInchargeName, 
  normalizeAccountsInchargeName,
  getCanonicalUserName,
  getCleanRoot,
  isSiteActiveForUser
} from './siteRoutingScope';
import { getObjectDiff } from '../utils/diff';
import { buildTrackerOrgMatcher, normName, TRACKER_ONLY_PREFIX } from './invoiceTrackerMatch';
import { getBillingMonthKey, getBillingMonthKeyFromRow, getCurrentBillingPeriod } from '../utils/billingPeriod';
import { isLeaveApprovalLocked } from '../utils/date';
import { LeaveApprovalLockedError, formatLockMonth, type LeaveApprovalUnlockRequest } from '../utils/leaveApprovalUnlock';

/**
 * Alerts HR Recruitment about a candidate referral: every active hr_recruitment user
 * (falls back to HR / HR admin when nobody has that role) gets an in-app notification and a push.
 * Never throws — a failed alert must not fail the referral itself.
 */
const notifyHrOfReferral = async (ref: Record<string, any>, isReReferral: boolean) => {
  try {
    const pick = async (roles: string[]) => {
      const { data } = await supabase.from('users').select('id, role_id, is_blocked, left_date').in('role_id', roles);
      return (data || []).filter((u: any) => !u.is_blocked && !u.left_date).map((u: any) => u.id as string);
    };
    let recipients = await pick(['hr_recruitment']);
    if (!recipients.length) recipients = await pick(['hr', 'hr_admin']);
    if (ref.assigned_hr_id && !recipients.includes(ref.assigned_hr_id)) recipients.push(ref.assigned_hr_id);
    recipients = Array.from(new Set(recipients)).filter(id => id !== ref.created_by);
    if (!recipients.length) return;

    const candidate = ref.candidate_name || 'A candidate';
    const role = ref.candidate_role || ref.referred_person_role;
    const where = ref.site_location || ref.location;
    const by = ref.referrer_name ? ` by ${ref.referrer_name}` : '';
    const details = [role, where].filter(Boolean).join(' · ');
    const title = isReReferral ? 'Candidate Re-referred' : 'New Referral Received';
    const message = isReReferral
      ? `🔁 ${candidate} was referred again${by}${details ? ` (${details})` : ''}. Please follow up.`
      : `🆕 New referral: ${candidate}${details ? ` (${details})` : ''}${by}. Please contact the candidate.`;
    const linkTo = ref.id ? `/hrm/candidate/${ref.id}` : '/hrm/calls/queue';

    await Promise.all(recipients.map(userId =>
      api.createNotification({
        userId,
        title,
        message,
        type: 'task_assigned',
        linkTo,
        severity: 'Medium',
        metadata: {
          category: isReReferral ? 'candidate_re_referral' : 'new_candidate_referral',
          candidateId: ref.id,
          candidateName: ref.candidate_name,
          candidateMobile: ref.candidate_mobile,
          assignedToMe: userId === ref.assigned_hr_id,
        },
      }).catch(err => console.warn('[Referral] HR alert failed for', userId, err))
    ));
  } catch (err) {
    console.warn('[Referral] HR alert failed:', err);
  }
};

/** Fetches every row of a query; PostgREST caps a single response at 1000 rows. */
const fetchAllRows = async <T = any>(build: () => any, pageSize = 1000): Promise<T[]> => {
  const out: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build().range(from, from + pageSize - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return out;
};
import { 
  differenceInCalendarDays, differenceInCalendarMonths, differenceInMonths, differenceInYears, format, startOfMonth, endOfMonth, 
  startOfDay, endOfDay, eachDayOfInterval, isSameDay, getDay, getDate, getDaysInMonth, addMonths, addDays,
  subDays, subMonths, eachMonthOfInterval, isSameMonth, startOfWeek, parseISO
} from 'date-fns';
import { useAuthStore } from '../store/authStore';
import { compressImageFile, CLIENT_COMPRESSION_PRESETS } from '../utils/imageCompression';
import { serializeEnrollmentRules, deserializeEnrollmentRules, emptyEnrollmentRules } from '../utils/enrollmentRulesSerializer';
export const offlineDb = {
  getCache: async (key?: string) => {
    if (!key || typeof window === 'undefined') return null;
    try {
      const raw = localStorage.getItem(`paradigm_cache_${key}`);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  },
  setCache: async (key?: string, val?: any) => {
    if (!key || typeof window === 'undefined' || val === undefined || val === null) return;
    try {
      // Prevent unbounded growth of volatile attendance caches
      if (key.startsWith('attendance_')) {
        const attendanceKeys: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('paradigm_cache_attendance_') && k !== `paradigm_cache_${key}`) {
            attendanceKeys.push(k);
          }
        }
        if (attendanceKeys.length >= 2) {
          attendanceKeys.slice(0, attendanceKeys.length - 1).forEach(k => {
            try { localStorage.removeItem(k); } catch {}
          });
        }
      }

      localStorage.setItem(`paradigm_cache_${key}`, JSON.stringify(val));
    } catch {
      // Storage quota exceeded — attempt to prune old cache entries and retry
      try {
        const cacheKeys: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && (k.startsWith('paradigm_cache_') || k.startsWith('paradigm_ppm_') || k.startsWith('paradigm_ht_')) && k !== `paradigm_cache_${key}`) {
            cacheKeys.push(k);
          }
        }
        // Prune the first batch of cache keys to free space
        cacheKeys.slice(0, Math.max(2, Math.ceil(cacheKeys.length / 2))).forEach(k => {
          try {
            localStorage.removeItem(k);
          } catch (_err) {
            // Ignore removal errors
          }
        });
        localStorage.setItem(`paradigm_cache_${key}`, JSON.stringify(val));
      } catch {
        // Safe silent recovery when localStorage is completely constrained
      }
    }
  },
  removeCache: async (key?: string) => {
    if (!key || typeof window === 'undefined') return;
    try {
      localStorage.removeItem(`paradigm_cache_${key}`);
    } catch {
      // Safe silent catch
    }
  },
  addToOutbox: async (val?: any) => {
    if (!val || typeof val !== 'object') return;
    try {
      const tableName = val.table_name || val.tableName;
      if (!tableName) return;

      const rawPayload = val.payload || {};
      const flattenedPayload = rawPayload.updates
        ? { ...rawPayload.updates, id: rawPayload.id || val.id }
        : { ...rawPayload };

      let recordId = flattenedPayload.id || val.id;
      if (!recordId) {
        recordId = (typeof crypto !== 'undefined' && crypto.randomUUID)
          ? crypto.randomUUID()
          : `offline_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        flattenedPayload.id = recordId;
      }

      if (typeof _offlineEnqueue === 'function') {
        await _offlineEnqueue({
          id: String(recordId),
          tableName: String(tableName),
          action: (val.action || 'UPSERT').toUpperCase(),
          payload: flattenedPayload,
          userId: flattenedPayload.userId || flattenedPayload.user_id,
        });
      }
    } catch (err) {
      console.warn('[api.ts offlineDb] Failed to persist outbox item:', err);
    }
  },
  deleteOldDescriptors: async (userId?: string) => {},
  getCacheWithMeta: async (key?: string) => {
    if (!key || typeof window === 'undefined') return null;
    try {
      const raw = localStorage.getItem(`paradigm_cache_${key}`);
      if (!raw) return null;
      const data = JSON.parse(raw);
      return {
        data,
        value: data,
        cachedAt: Date.now(),
        timestamp: Date.now(),
        isStale: false,
      };
    } catch {
      return null;
    }
  },
  setLastOnlineTimestamp: async () => {},
  getSyncTime: async () => null,
};
import { isOfflineEnabled } from './offline/featureFlag';
import { isOnline as _isOfflineOnline } from './offline/networkStatus';
import { enqueue as _offlineEnqueue, getAll as _offlineGetOutboxAll } from './offline/outbox';
import { getDb } from './offline/db';
import { saveOfflineAware, unwrap } from './offline/saveOfflineAware';
import type { AttachmentInput } from './offline/saveOfflineAware';
import {
  cacheHtYardAudit,
  getCachedHtYardAudits,
  deleteHtYardAuditFromCache,
  cachePpmExecution,
  getCachedPpmExecutions,
  deletePpmExecutionFromCache,
  cacheOnboardingSubmission,
  getCachedOnboardingSubmissions,
  deleteOnboardingSubmissionFromCache,
  putServerRecords,
} from './offline/cache';
import type { OfflineHTYardAuditRecord } from '../types/htYard';
import type { PPMExecutionRecord } from '../types/ppm';
import { Network as CapacitorNetwork } from '@capacitor/network';
const Network = {
  ...CapacitorNetwork,
  getStatus: async () => {
    try {
      const status = await CapacitorNetwork.getStatus();
      return {
        ...status,
        connected: status.connected || (typeof window !== 'undefined' && window.navigator.onLine)
      };
    } catch (e) {
      return {
        connected: typeof window !== 'undefined' ? window.navigator.onLine : true,
        connectionType: 'unknown'
      };
    }
  }
};
import { calculateSiteTravelTime, validateFieldStaffAttendance } from '../utils/fieldStaffTracking';
import { isTechnicalRole, calculateWorkingHours, isBangaloreLocation, getStaffCategory, isAttendanceExemptRole, hasApprovedHolidayWork } from '../utils/attendanceCalculations';
import { buildAttendanceDayKeyByEventId } from '../utils/attendanceDayGrouping';
import { FIXED_HOLIDAYS } from '../utils/constants';
// @google/genai (~260 KB) is loaded on first AI call, not at app start.
import type { GoogleGenAI } from '@google/genai';
let genAiModulePromise: Promise<typeof import('@google/genai')> | null = null;
const loadGenAI = () => (genAiModulePromise ??= import('@google/genai'));
import { withTimeout } from '../utils/async';
import { getProxyUrl, toCanonicalStorageUrl, isPrivateStorageReference, type UploadPurpose } from '../utils/fileUrl';
import { stripSettingsSecrets } from '../utils/settingsSecrets';
import { DEFAULT_MASTER_GENTS_UNIFORMS, DEFAULT_MASTER_LADIES_UNIFORMS } from './uniformDefaults';
import { hrmApi } from './hrm.api';

/**
 * Saves one of the settings columns that hold credentials (gemini/perfios/kyc/esign API
 * settings, email_config). App users cannot SELECT these columns (migration
 * 20261208120000_protect_settings_secrets) and an upsert reads the column back through
 * EXCLUDED, which Postgres refuses without SELECT, so this is a plain UPDATE of the existing
 * singleton row. RLS silently skips the row for non-admins, so check that it was updated.
 */
const saveProtectedSetting = async (column: string, value: unknown): Promise<void> => {
  const { data, error } = await supabase
    .from('settings')
    .update({ [column]: value })
    .eq('id', 'singleton')
    .select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('You do not have permission to change these settings.');
};
import {
  saveRoutePointLocally,
  getLocalRoutePoints,
  pushLocalPointsToSupabase,
  markRoutePointsAsSynced
} from '../utils/localRouteHistory';

const ONBOARDING_DOCS_BUCKET = 'onboarding-documents';
const COMPLIANCE_DOCS_BUCKET = 'compliance-documents';
const AVATAR_BUCKET = 'avatars';
const SUPPORT_ATTACHMENTS_BUCKET = 'support-attachments';
const BIRTH_CERT_BUCKET = 'birth-certificates';
// Buckets for storing branding assets.  These buckets should be created
// in your Supabase project via the Storage interface.  The `logo`
// bucket stores the active and default logos displayed throughout the
// application.  The `background` bucket stores the carousel images for
// the login screen.  Policies should permit public read and
// authenticated upload/update/delete.
const LOGO_BUCKET = 'logo';
const BACKGROUND_BUCKET = 'background';

// Bucket used to store attachments uploaded when marking tasks complete.  If this
// bucket does not already exist in your Supabase project, create it via the
// Supabase web console or CLI.  All task completion photos will be stored
// here.  Alternatively you can reuse SUPPORT_ATTACHMENTS_BUCKET if you prefer.
const TASK_ATTACHMENTS_BUCKET = 'task-attachments';

// ── Gemini API key rotation — sequential exhaustion + per-key cooldown ────────
// Strategy: use Key 1 fully → Key 2 → Key 3 → Key 4 → Key 5
// Each key tracks daily usage and cools down when it hits its safe limit.
// Keys: VITE_API_KEY_1 … VITE_API_KEY_5 (VITE_API_KEY = backward compat alias for _1)
const rawKeys = [
  import.meta.env?.VITE_API_KEY_1 || import.meta.env?.VITE_API_KEY,
  import.meta.env?.VITE_API_KEY_2,
  import.meta.env?.VITE_API_KEY_3,
  import.meta.env?.VITE_API_KEY_4,
  import.meta.env?.VITE_API_KEY_5,
].filter(Boolean) as string[];

// Free-tier: 1,500 req/day per key. We switch at 1,400 to leave a 100-req buffer.
const DAILY_SAFE_LIMIT = 1_400;
const RPM_COOLDOWN_MS  = 65_000;   // 65 s cooldown after an RPM 429

// Milliseconds remaining until midnight IST (UTC+05:30 = UTC+18:30 previous day)
const msUntilMidnightIST = (): number => {
  const now = new Date();
  const midnight = new Date(now);
  midnight.setUTCHours(18, 30, 0, 0);         // 18:30 UTC = 00:00 IST next day
  if (midnight <= now) midnight.setUTCDate(midnight.getUTCDate() + 1);
  return midnight.getTime() - now.getTime();
};

interface KeyState {
  apiKey: string;
  client: GoogleGenAI | null; // created on first use (see callWithFallback)
  dailyCount: number;     // requests used today
  dailyResetAt: number;   // timestamp when dailyCount was last zeroed (midnight IST)
  cooldownUntil: number;  // timestamp until which this key must not be used
}

const keyPool: KeyState[] = rawKeys.map(k => ({
  apiKey: k,
  client: null,
  dailyCount: 0,
  dailyResetAt: Date.now(),
  cooldownUntil: 0,
}));

/** Reset a key's daily counter if a new IST day has started. */
const refreshDailyCount = (state: KeyState): void => {
  const now = Date.now();
  if (now >= state.dailyResetAt + msUntilMidnightIST()) {
    state.dailyCount = 0;
    state.dailyResetAt = now;
    state.cooldownUntil = 0;   // daily limit cooldown also lifts at reset
    console.info('Gemini key daily counter reset for a new IST day.');
  }
};

if (keyPool.length === 0) {
  console.warn('No VITE_API_KEY_1…5 configured — AI features disabled.');
} else {
  console.info(`Gemini: ${keyPool.length} key(s) loaded. Sequential exhaustion active (safe limit: ${DAILY_SAFE_LIMIT}/day per key).`);
}

// Convenience alias for legacy `if (!ai)` guards
const ai: boolean = keyPool.length > 0;

/**
 * Returns the first key (by index 0→4) that:
 *   1. Is not in cooldown
 *   2. Has not yet reached DAILY_SAFE_LIMIT for today
 * Returns null if all keys are unavailable.
 */
const pickKey = (): { state: KeyState; idx: number } | null => {
  const now = Date.now();
  for (let i = 0; i < keyPool.length; i++) {
    const state = keyPool[i];
    refreshDailyCount(state);
    if (now < state.cooldownUntil) continue;          // cooling down
    if (state.dailyCount >= DAILY_SAFE_LIMIT) continue; // daily cap reached
    return { state, idx: i };
  }
  return null;
};

/**
 * Calls `fn` with the current active key (lowest-index with remaining quota).
 * On 429 / quota errors the key is cooled down and the next one is tried.
 * Throws only when all keys are exhausted or on non-quota errors.
 */
const callWithFallback = async <T>(fn: (client: GoogleGenAI) => Promise<T>): Promise<T> => {
  if (keyPool.length === 0) throw new Error('No Gemini API keys configured.');

  for (let attempt = 0; attempt < keyPool.length; attempt++) {
    const picked = pickKey();
    if (!picked) {
      const soonest = Math.min(...keyPool.map(s => s.cooldownUntil || Infinity));
      const waitSec = soonest === Infinity
        ? 'tomorrow (daily limit reached on all keys)'
        : `~${Math.ceil((soonest - Date.now()) / 1000)}s`;
      throw new Error(`All Gemini keys exhausted. Retry in ${waitSec}.`);
    }

    const { state, idx } = picked;
    state.cooldownUntil = Date.now() + 200; // brief lock while in-flight

    try {
      if (!state.client) {
        const { GoogleGenAI } = await loadGenAI();
        state.client = new GoogleGenAI({ apiKey: state.apiKey });
      }
      const result = await fn(state.client);
      state.cooldownUntil = 0;
      state.dailyCount++;
      console.debug(`Gemini key #${idx + 1} used (today: ${state.dailyCount}/${DAILY_SAFE_LIMIT})`);
      return result;
    } catch (err: any) {
      const msg = (err?.message || '').toLowerCase();
      const isRpm   = err?.status === 429 || msg.includes('429') ||
                      msg.includes('rate limit') || msg.includes('resource_exhausted');
      const isDaily = msg.includes('daily') || msg.includes('per day') ||
                      msg.includes('quota exceeded');

      if (isRpm || isDaily) {
        const cooldown = isDaily ? msUntilMidnightIST() : RPM_COOLDOWN_MS;
        state.cooldownUntil = Date.now() + cooldown;
        if (isDaily) state.dailyCount = DAILY_SAFE_LIMIT; // mark as exhausted
        const label  = isDaily ? 'daily limit' : 'RPM limit';
        const resume = new Date(state.cooldownUntil).toLocaleTimeString('en-IN');
        console.warn(`Gemini key #${idx + 1} hit ${label} — cooling until ${resume}. Moving to key #${idx + 2}...`);
        continue;
      }
      state.cooldownUntil = 0;
      throw err;
    }
  }
  throw new Error('All Gemini API keys exhausted.');
};

// --- Location Constants & Helpers ---

const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 
  'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 
  'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 
  'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 
  'Uttarakhand', 'West Bengal', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Puducherry', 'Chandigarh'
];

const CITY_NAME_MAP: Record<string, string> = {
  'Bangalore': 'Bengaluru',
  'Mysore': 'Mysuru',
  'Mangalore': 'Mangaluru',
  'Vizag': 'Visakhapatnam',
  'Hydrabat': 'Hyderabad',
  'Cochin': 'Kochi'
};

const CITY_TO_STATE_MAP: Record<string, string> = {
  'Hyderabad': 'Telangana',
  'Secunderabad': 'Telangana',
  'Warangal': 'Telangana',
  'Nizamabad': 'Telangana',
  'Bengaluru': 'Karnataka',
  'Bangalore': 'Karnataka',      // common alternate spelling
  'Hubballi': 'Karnataka',
  'Hubli': 'Karnataka',
  'Dharwad': 'Karnataka',
  'Mysuru': 'Karnataka',
  'Mysore': 'Karnataka',
  'Mangaluru': 'Karnataka',
  'Mangalore': 'Karnataka',
  'Belagavi': 'Karnataka',
  'Bellary': 'Karnataka',
  'Mumbai': 'Maharashtra',
  'Bombay': 'Maharashtra',
  'Pune': 'Maharashtra',
  'Poona': 'Maharashtra',
  'Nagpur': 'Maharashtra',
  'Chennai': 'Tamil Nadu',
  'Madras': 'Tamil Nadu',
  'Coimbatore': 'Tamil Nadu',
  'Kolkata': 'West Bengal',
  'Calcutta': 'West Bengal',
  'Delhi': 'Delhi',
  'New Delhi': 'Delhi',
  'Kochi': 'Kerala',
  'Cochin': 'Kerala',
  'Thiruvananthapuram': 'Kerala',
  'Trivandrum': 'Kerala',
  'Visakhapatnam': 'Andhra Pradesh',
  'Vizag': 'Andhra Pradesh',
  'Vijayawada': 'Andhra Pradesh',
  'Ahmedabad': 'Gujarat',
  'Surat': 'Gujarat',
  'Jaipur': 'Rajasthan',
  'Lucknow': 'Uttar Pradesh',
  'Kanpur': 'Uttar Pradesh',
  'Bhopal': 'Madhya Pradesh',
  'Indore': 'Madhya Pradesh',
  'Patna': 'Bihar',
  'Bhubaneswar': 'Odisha',
  'Ghaziabad': 'Odisha',
  'Raipur': 'Chhattisgarh',
  'Chandigarh': 'Chandigarh',
  'Guwahati': 'Assam',
};

const normalizeStateName = (str: string) => {
  if (!str) return '';
  const n = str.trim();
  if (n.toLowerCase() === 'telugana') return 'Telangana';
  return n;
};


// --- Helper Functions ---

const processUrlsForDisplay = (obj: any): any => {
  if (obj === null) return obj;
  
  // If it's a string, check if it's a Supabase URL that needs proxying
  if (typeof obj === 'string') {
    return getProxyUrl(obj);
  }

  if (Array.isArray(obj)) return obj.map(processUrlsForDisplay);
  if (typeof obj !== 'object') return obj;

  const newObj = { ...obj };
  // Check if the object looks like our UploadedFile structure with a path
  // (display URLs for private buckets carry the current file access token — see utils/fileUrl.ts;
  // toSnakeCase strips them back to canonical form before anything is written to the DB)
  if (typeof newObj.name === 'string' && typeof newObj.path === 'string' && newObj.path) {
    if (newObj.path.startsWith('http://') || newObj.path.startsWith('https://')) {
      const maskedUrl = getProxyUrl(newObj.path);
      newObj.preview = maskedUrl;
      newObj.url = maskedUrl;
    } else {
      const bucket = newObj.path.startsWith('avatars/') ? AVATAR_BUCKET : ONBOARDING_DOCS_BUCKET;
      const { data: { publicUrl } } = supabase.storage.from(bucket).getPublicUrl(newObj.path);
      const maskedUrl = getProxyUrl(publicUrl);
      newObj.preview = maskedUrl;
      newObj.url = maskedUrl;
    }
  }

  // Recursively process nested objects
  for (const key in newObj) {
    if (Object.prototype.hasOwnProperty.call(newObj, key)) {
      newObj[key] = processUrlsForDisplay(newObj[key]);
    }
  }
  return newObj;
};

/**
 * Recursively process a mixed object structure and upload any File objects to
 * Supabase Storage.  For each file encountered, the file is uploaded to the
 * onboarding documents bucket and a corresponding record is inserted into
 * the user_documents table.  The returned object mirrors the input but
 * replaces File objects with plain metadata objects containing name,
 * type, size and the storage path.  If the input contains nested arrays
 * or objects, those structures are preserved.
 *
 * @param obj        Arbitrary object containing primitive values or nested
 *                   objects/arrays.  Any property named `file` with a
 *                   File instance will be uploaded.
 * @param userId     The ID of the user uploading the file.  Used to
 *                   construct storage paths and associate the document with
 *                   the user_documents table.
 * @param submissionId The onboarding submission ID; helps group files by
 *                   submission when provided.  May be an empty string.
 */
const processFilesForUpload = async (
  obj: any,
  userId: string,
  submissionId: string,
  purpose: UploadPurpose = 'identity'
): Promise<any> => {
  if (obj === null || typeof obj !== 'object') return obj;
  // Handle arrays by processing each element
  if (Array.isArray(obj)) {
    return Promise.all(obj.map(item => processFilesForUpload(item, userId, submissionId, purpose)));
  }

  const newObj: any = { ...obj };
  // If object has a data URL in preview or file, ensure file is present for upload
  if (!newObj.file && typeof newObj.preview === 'string' && newObj.preview.startsWith('data:') && newObj.preview.length > 512) {
    try {
      const blob = dataUrlToBlobSync(newObj.preview);
      const fileName = (newObj.name || 'document.jpg').replace(/[^a-zA-Z0-9_.-]/g, '_');
      newObj.file = new File([blob], fileName, { type: blob.type || 'image/jpeg' });
    } catch {
      /* fallback */
    }
  }

  // If the object has a File to upload
  if (newObj.file instanceof File) {
    let file: File = newObj.file;
    if (file.type.startsWith('image/')) {
      try {
        file = await compressImageFile(file, CLIENT_COMPRESSION_PRESETS.DOCUMENT);
      } catch (e) {
        console.warn('Document pre-compression fallback:', e);
      }
    }
    // Construct a unique storage path classified by purpose (DESIGN §5):
    // `${uid}/identity/…` for onboarding documents, `${uid}/leave/…` for leave certificates.
    const filePath = `${userId}/${purpose}/${Date.now()}_${file.name}`;
    // Upload the file to the onboarding documents bucket
    const { error: uploadError } = await supabase.storage.from(ONBOARDING_DOCS_BUCKET).upload(filePath, file);
    if (uploadError) throw uploadError;
    // Insert a record into the user_documents table asynchronously (non-blocking for instant upload speed)
    Promise.resolve(
      supabase.from('user_documents').insert({
        user_id: userId,
        submission_id: submissionId || null,
        name: newObj.name || file.name,
        bucket: ONBOARDING_DOCS_BUCKET,
        path: filePath,
        file_type: file.type,
        file_size: file.size,
      })
    ).then(({ error: insertErr }) => {
      if (insertErr) console.warn('[processFilesForUpload] user_documents insert warning:', insertErr.message);
    }).catch((insertErr) => {
      console.warn('Failed to record uploaded document:', insertErr);
    });

    // Replace with metadata object that will be stored in the submission JSON
    return {
      name: newObj.name || file.name,
      type: file.type,
      size: file.size,
      path: filePath,
    };
  }
  // If object already has name and path, treat as existing file metadata
  if (typeof newObj.name === 'string' && newObj.path) {
    return {
      name: newObj.name,
      type: newObj.type,
      size: newObj.size,
      path: newObj.path,
    };
  }
  // Recursively process nested properties concurrently for instant delivery
  const keys = Object.keys(newObj);
  await Promise.all(
    keys.map(async (key) => {
      newObj[key] = await processFilesForUpload(newObj[key], userId, submissionId, purpose);
    })
  );
  return newObj;
};

export const dataUrlToBlobSync = (dataUrl: string): Blob => {
  try {
    const arr = dataUrl.split(',');
    const mimeMatch = arr[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bstr = atob(arr[1] || arr[0]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
      u8arr[n] = bstr.charCodeAt(n);
    }
    return new Blob([u8arr], { type: mime });
  } catch (e) {
    return new Blob([], { type: 'image/jpeg' });
  }
};

const dataUrlToBlob = async (dataUrl: string) => {
  try {
    const arr = dataUrl.split(',');
    const mimeMatch = arr[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
      u8arr[n] = bstr.charCodeAt(n);
    }
    return new Blob([u8arr], { type: mime });
  } catch (e) {
    // Fallback if atob fails
    const res = await fetch(dataUrl);
    return await res.blob();
  }
};

/**
 * Approval routing: the employee's L1 reporting manager approves.
 * L2 / L3 managers are escalation contacts and only approve when the employee
 * has no L1 manager.
 */
const isPrimaryApprover = (person: any, managerId: string): boolean => {
  if (!person || !managerId) return false;
  if (person.reporting_manager_id) return person.reporting_manager_id === managerId;
  return person.reporting_manager_2_id === managerId || person.reporting_manager_3_id === managerId;
};

/**
 * Employees `managerId` approves for, resolved server-side
 * (20261127190000_department_based_approvals): senior roles with ticked
 * departments -> staff of those departments; everyone else -> L1 rule.
 * Returns null if the function isn't deployed yet (callers fall back to
 * isPrimaryApprover). Cached briefly: the panel resolves it for 4 lists at once.
 */
const _approveeCache = new Map<string, { at: number; ids: Promise<Set<string> | null> }>();
const resolveApproveeIds = (managerId: string): Promise<Set<string> | null> => {
  const hit = _approveeCache.get(managerId);
  if (hit && Date.now() - hit.at < 10_000) return hit.ids;
  const ids = (async () => {
    const { data, error } = await supabase.rpc('get_my_approvee_ids', { p_as_user: managerId });
    if (error) {
      if (!['PGRST202', '42883'].includes((error as any).code)) console.warn('[resolveApproveeIds]', error.message);
      return null;
    }
    return new Set<string>(((data as any[]) || []).map((r: any) => (typeof r === 'string' ? r : r.get_my_approvee_ids ?? r.id)));
  })();
  _approveeCache.set(managerId, { at: Date.now(), ids });
  return ids;
};

/** Does `managerId` approve for this person? Uses the server set when available. */
const approvesFor = (approvees: Set<string> | null, person: any, personId: string | undefined, managerId: string): boolean =>
  approvees ? !!personId && approvees.has(personId) : isPrimaryApprover(person, managerId);

/**
 * Calls an RPC but gives up after `ms` (resolving with an error) so a slow or
 * missing server function can never leave a page stuck — callers fall back.
 */
const rpcWithTimeout = async (fn: string, args: Record<string, any>, ms = 5000): Promise<{ data: any; error: any }> => {
  let timer: any;
  const timeout = new Promise<{ data: any; error: any }>(resolve => {
    timer = setTimeout(() => resolve({ data: null, error: { code: 'TIMEOUT', message: `${fn} timed out after ${ms}ms` } }), ms);
  });
  try {
    return await Promise.race([
      Promise.resolve(supabase.rpc(fn, args)).then(r => ({ data: r.data, error: r.error })),
      timeout,
    ]);
  } catch (e: any) {
    return { data: null, error: { code: 'EXCEPTION', message: e?.message || String(e) } };
  } finally {
    clearTimeout(timer);
  }
};

const toSnakeCase = (data: any): any => {
  if (Array.isArray(data)) {
    return data.map(item => toSnakeCase(item));
  }
  if (data !== null && typeof data === 'object' && !(data instanceof Date) && !(data instanceof File)) {
    const snaked: Record<string, any> = {};
    for (const key in data) {
      if (Object.prototype.hasOwnProperty.call(data, key)) {
        const snakeKey = key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
        snaked[snakeKey] = toSnakeCase(data[key]);
      }
    }
    return snaked;
  }
  // Never persist a tokenized display URL (…/api/view-file/…?ft=…) for a private bucket.
  if (typeof data === 'string' && isPrivateStorageReference(data)) {
    return toCanonicalStorageUrl(data);
  }
  return data;
};

const toCamelCase = (data: any): any => {
  if (Array.isArray(data)) {
    return data.map(item => toCamelCase(item));
  }
  if (data !== null && typeof data === 'object' && !(data instanceof Date)) {
    const camelCased: Record<string, any> = {};
    for (const key in data) {
      if (Object.prototype.hasOwnProperty.call(data, key)) {
        const camelKey = key.replace(/_([a-z])/g, g => g[1].toUpperCase());
        let value = data[key];
        
        // Auto-parse JSON strings
        if (typeof value === 'string' && (value.startsWith('{') || value.startsWith('['))) {
          try {
            const parsed = JSON.parse(value);
            // Only use parsed value if it resulted in an object or array
            if (parsed && typeof parsed === 'object') {
              value = parsed;
            }
          } catch (e) {
            // Not JSON or malformed, keep as original string
          }
        }
        
        camelCased[camelKey] = toCamelCase(value);
      }
    }
    return processUrlsForDisplay(camelCased);
  }
  return data;
};

/**
 * Helper to fetch all pages from a Supabase query.
 * Bypasses the default 1000-row limit by paginating until all records are retrieved.
 */
const fetchAll = async <T,>(queryBuilder: any, pageSize = 1000): Promise<T[]> => {
  let allData: T[] = [];
  let from = 0;
  let to = pageSize - 1;
  let hasMore = true;

  while (hasMore) {
    const { data, error } = (await withTimeout(
      queryBuilder.range(from, to) as any,
      15000,
      'Query execution timeout'
    )) as any;
    if (error) throw error;
    
    if (data && data.length > 0) {
      allData = allData.concat(data);
      if (data.length < pageSize) {
        hasMore = false;
      } else {
        from += pageSize;
        to += pageSize;
      }
    } else {
      hasMore = false;
    }
  }
  return allData;
};

/**
 * Generic helper to fetch data from a function, cache it locally, 
 * and fallback to the cache if offline or on network failure.
 */
const fetchWithCache = async <T>(cacheKey: string, fetchFn: () => Promise<T>, defaultOfflineValue: any = []): Promise<T> => {
  const status = await Network.getStatus();
  if (status.connected) {
    try {
      const data = await fetchFn();
      if (data !== undefined && data !== null) {
        await offlineDb.setCache(cacheKey, data);
      }
      return data;
    } catch (err: any) {
      console.warn(`[API] Failed to fetch ${cacheKey} from cloud, falling back to cache:`, err);
    }
  }
  
  const cached = await offlineDb.getCache(cacheKey);
  if (cached !== null) return cached;
  
  if (defaultOfflineValue !== undefined) return defaultOfflineValue;
  throw new Error(`You are offline and no cached data is available for ${cacheKey}.`);
};

// In-memory cache for fast, flicker-free balance resolution across page transitions
const balanceMemoryCache = new Map<string, { data: LeaveBalance; expiresAt: number }>();

/**
 * Display name of the signed-in user for audit fields (rejected_by, verified_by, ...).
 * Prefers the app profile name (users.name) over auth metadata, which can be stale or
 * shared (e.g. a generic "SouthWall HR" label) and would misattribute the action.
 */
const resolveActorName = async (authUser: any, fallback = 'HR Admin'): Promise<string> => {
  if (!authUser) return fallback;
  try {
    const { data } = await supabase.from('users').select('name').eq('id', authUser.id).maybeSingle();
    const profileName = (data as any)?.name?.trim();
    if (profileName) return profileName;
  } catch { /* fall through to auth metadata */ }
  return authUser.user_metadata?.full_name || authUser.user_metadata?.name || authUser.email?.split('@')[0] || fallback;
};

export const api = {
  processUrlsForDisplay,
  auth: supabase.auth,
  toCamelCase,
  handleError: (error: any): never => {
    if (!error) throw new Error('An unknown error occurred.');

    // --- NETWORK ERROR GUARD ---
    // Network outages, DNS failures, and timeouts manifest as TypeError: "Failed to fetch"
    // or similar. These are NOT auth failures — the token may still be valid.
    // Dispatching supabase-auth-failure on a network error forces the user to re-login
    // even though their session is perfectly intact. Guard against this first.
    const isNetworkError =
        error instanceof TypeError ||
        error.name === 'AbortError' ||
        (typeof error.message === 'string' && (
            error.message.toLowerCase().includes('failed to fetch') ||
            error.message.toLowerCase().includes('network request failed') ||
            error.message.toLowerCase().includes('timed out') ||
            error.message.toLowerCase().includes('timeout') ||
            error.message.toLowerCase().includes('net::err_') ||
            error.message.toLowerCase().includes('load failed')
        ));

    if (isNetworkError) {
        // Log for debugging but DO NOT treat as an auth failure.
        console.warn('[API] Network error (not an auth failure):', error.message);
        throw error;
    }

    // --- GENUINE AUTH FAILURES ---
    // Only definitive refresh-token revocations (invalid refresh token, revoked user)
    // should trigger an auth failure. 403 Forbidden is an RLS / row-permission restriction
    // on a specific table and MUST NEVER log out the user.
    const isDefinitiveTokenRevocation = 
        (error.status === 400 || error.code === '400') && 
        (error.message?.includes('invalid_grant') || error.message?.includes('refresh_token_not_found') || error.message?.includes('invalid refresh token'));
    
    // Extra safety: only fire supabase-auth-failure if we are currently online and token is definitively revoked.
    const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
    
    if (isDefinitiveTokenRevocation && isOnline) {
        console.error('CRITICAL AUTH ERROR (Definitive Token Revocation):', error.message);
        // Trigger event that App.tsx listens to for forced logout
        window.dispatchEvent(new CustomEvent('supabase-auth-failure', { detail: error }));
    }
    
    throw error;
  },
  // --- Initial Data Loading ---
  getInitialAppData: async (): Promise<{ settings: any; roles: Role[]; holidays: Holiday[] }> => {
    const status = await Network.getStatus();
    const isOnline = status.connected || (typeof navigator !== 'undefined' ? navigator.onLine : true);

    if (isOnline) {
      try {
        const [settingsRes, rolesRes, holidaysRes] = await withTimeout(
          Promise.allSettled([
            // The settings row through get_app_settings(): credential fields (API keys, client
            // secrets, SMTP password) are only included for admins. A plain select('*') is
            // refused for everyone since migration 20261208120000_protect_settings_secrets.
            supabase.rpc('get_app_settings').then(res =>
              // Until the migration is applied the function does not exist (PGRST202); the old
              // query still works then, so app updates can ship before or after it.
              res.error?.code === 'PGRST202'
                ? supabase.from('settings').select('*').eq('id', 'singleton').maybeSingle()
                : res),
            supabase.from('roles').select('*'),
            supabase.from('holidays').select('*')
          ]),
          15000,
          'Initial data fetch timed out'
        );

        const settingsData = settingsRes.status === 'fulfilled' && !settingsRes.value?.error && settingsRes.value?.data
          ? toCamelCase(settingsRes.value.data)
          : {};
        const rolesData = rolesRes.status === 'fulfilled' && !rolesRes.value?.error && Array.isArray(rolesRes.value?.data)
          ? rolesRes.value.data.map(toCamelCase)
          : [];
        const holidaysData = holidaysRes.status === 'fulfilled' && !holidaysRes.value?.error && Array.isArray(holidaysRes.value?.data)
          ? holidaysRes.value.data.map(toCamelCase)
          : [];

        if (Object.keys(settingsData).length > 0 || rolesData.length > 0 || holidaysData.length > 0) {
          const result = {
            settings: settingsData,
            roles: rolesData,
            holidays: holidaysData,
          };
          // Cache for offline use, without credentials (admins get them again when online).
          await offlineDb.setCache('initial_app_data', { ...result, settings: stripSettingsSecrets(settingsData) });
          return result;
        }
      } catch (err) {
        console.warn('[API] Failed to fetch initial app data from cloud, falling back to cache:', err);
      }
    }

    const cached = await offlineDb.getCache('initial_app_data');
    if (cached) return cached;
    
    console.warn('[API] Offline and no cache available; providing safe default initial data.');
    return {
      settings: {},
      roles: [],
      holidays: []
    };
  },
  getAttendanceAuditLogs: async (startDate: string, endDate: string): Promise<any[]> => {
    const { data, error } = await supabase
      .from('attendance_audit_logs') // Ensure this table exists in your DB
      .select('*')
      .gte('created_at', startDate)
      .lte('created_at', endDate)
      .order('created_at', { ascending: false });
    
    if (error) {
      console.warn("Could not fetch attendance audit logs", error);
      return [];
    }
    return (data || []).map(toCamelCase);
  },

  requestRealTimeTracking: async (targetUserIds: string[], platforms?: string[]): Promise<void> => {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('Not authenticated');

    // 1. Create audit log entries with a shared request_id for tracking
    const requestId = crypto.randomUUID();
    const logEntries = targetUserIds.map(targetId => ({
      request_id: requestId,
      admin_id: user.id,
      target_user_id: targetId,
      status: 'pending',
      metadata: { 
        source: 'dashboard_manual_find',
        target_platforms: platforms 
      }
    }));

    const { error: logError } = await supabase.from('tracking_audit_logs').insert(logEntries);
    if (logError) console.error('Failed to log tracking request:', logError);

    // 2. Trigger push notifications via Edge Function
    // We send a disguised 'weather update' which the app handles to record position
    const weatherMessages = [
      { title: 'Weather Update ☀️', message: 'Clear skies today. Perfect for field operations!' },
      { title: 'Weather Advisory ☁️', message: 'Partly cloudy conditions. Stay safe on the road.' },
      { title: 'Daily Forecast 🌡️', message: 'Temperature is within normal range. Keep hydrated!' },
      { title: 'Sky Watch 🌤️', message: 'Good visibility today. Have a productive shift!' },
      { title: 'Atmosphere Update 🌫️', message: 'Visibility is good. Proceed with your scheduled route.' }
    ];
    const randomWeather = weatherMessages[Math.floor(Math.random() * weatherMessages.length)];

    try {
      await supabase.functions.invoke('send-notification', {
        body: {
          userIds: targetUserIds,
          platforms: platforms,
          title: randomWeather.title,
          message: randomWeather.message,
          data: {
            type: 'SILENT_TRACKING_PING',
            requestId: requestId,
            userId: targetUserIds[0] // Primary target user ID for background service route_history insert
          }
        }
      });

      // Local bypass: If the current user is a target, trigger locally too
      // This helps with testing on the same machine and ensures immediate response
      const currentPlatform = Capacitor.getPlatform(); // 'web', 'ios', or 'android'
      const isTargetPlatform = !platforms || platforms.length === 0 || platforms.includes(currentPlatform);

      if (targetUserIds.includes(user.id) && isTargetPlatform) {
        console.log(`[API] Target includes current user on ${currentPlatform}, triggering local ping...`);
        window.dispatchEvent(new CustomEvent('silent-tracking-ping', { 
          detail: { type: 'SILENT_TRACKING_PING', requestId } 
        }));
      }
    } catch (err) {
      console.error('Failed to trigger tracking pings:', err);
      throw err;
    }
  },

  getUserActivePlatforms: async (userIds: string[]): Promise<Record<string, string[]>> => {
    if (userIds.length === 0) return {};

    try {
      const now = Date.now();
      const RECENT_CUTOFF_MS = 14 * 24 * 60 * 60 * 1000; // 14 days active login window

      // Fetch active devices from user_devices and registered FCM tokens in parallel
      const [devicesRes, fcmRes] = await Promise.all([
        supabase
          .from('user_devices')
          .select('user_id, device_type, last_used_at, status')
          .in('user_id', userIds)
          .eq('status', 'active')
          .order('last_used_at', { ascending: false }),
        supabase
          .from('fcm_tokens')
          .select('user_id, platform, last_seen')
          .in('user_id', userIds)
          .order('last_seen', { ascending: false })
      ]);

      const devices = devicesRes.data || [];
      const fcmTokens = fcmRes.data || [];

      // Group devices by user
      const devByUser: Record<string, typeof devices> = {};
      devices.forEach(d => {
        if (!devByUser[d.user_id]) devByUser[d.user_id] = [];
        devByUser[d.user_id].push(d);
      });

      // Group FCM tokens by user
      const fcmByUser: Record<string, typeof fcmTokens> = {};
      fcmTokens.forEach(f => {
        if (!fcmByUser[f.user_id]) fcmByUser[f.user_id] = [];
        fcmByUser[f.user_id].push(f);
      });

      const mapping: Record<string, string[]> = {};

      userIds.forEach(uid => {
        const userDevs = devByUser[uid] || [];
        // 1. Check devices used recently (within 14 days)
        const recentDevs = userDevs.filter(d => 
          d.last_used_at && (now - new Date(d.last_used_at).getTime()) <= RECENT_CUTOFF_MS
        );

        const sortPlatforms = (list: string[]) => {
          const order: Record<string, number> = { android: 1, ios: 2, web: 3 };
          return list.sort((a, b) => (order[a] || 99) - (order[b] || 99));
        };

        if (recentDevs.length > 0) {
          mapping[uid] = sortPlatforms(Array.from(new Set(recentDevs.map(d => d.device_type))));
        } else if (userDevs.length > 0) {
          // 2. Fallback: take their latest active device(s)
          mapping[uid] = [userDevs[0].device_type];
        } else {
          // 3. Fallback to fcm tokens if user_devices has no records
          const uFcm = fcmByUser[uid] || [];
          if (uFcm.length > 0) {
            mapping[uid] = sortPlatforms(Array.from(new Set(uFcm.map(f => f.platform))));
          } else {
            mapping[uid] = [];
          }
        }
      });

      return mapping;
    } catch (err) {
      console.error('Failed to fetch user active platforms:', err);
      return {};
    }
  },

  getTrackingAuditLogs: async (startDate: string, endDate: string): Promise<any[]> => {
    try {
      const start = new Date(startDate);
      start.setHours(0, 0, 0, 0);
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);

      // 1. Fetch the raw logs without joins to avoid schema cache issues
      const { data: logs, error: logsError } = await supabase
        .from('tracking_audit_logs')
        .select('*')
        .gte('requested_at', start.toISOString())
        .lte('requested_at', end.toISOString())
        .order('requested_at', { ascending: false });
      
      if (logsError) {
        console.error("Failed to fetch tracking logs:", logsError);
        return [];
      }
      
      if (!logs || logs.length === 0) return [];

      // 2. Collect all unique user IDs involved
      const userIds = new Set<string>();
      logs.forEach(log => {
        if (log.admin_id) userIds.add(log.admin_id);
        if (log.target_user_id) userIds.add(log.target_user_id);
      });

      // 3. Fetch user names, roles and photos in a single batch
      const { data: users, error: usersError } = await supabase
        .from('users')
        .select('id, name, role_id, photo_url')
        .in('id', Array.from(userIds));

      const userMap = new Map();
      if (!usersError && users) {
        users.forEach(u => userMap.set(u.id, u));
      }

      // 4. Merge data manually
      return logs.map(log => {
        const adminUser = userMap.get(log.admin_id);
        const targetUser = userMap.get(log.target_user_id);
        
        return {
          id: log.id,
          requestId: log.request_id,
          adminId: log.admin_id,
          targetUserId: log.target_user_id,
          requestedAt: log.requested_at,
          status: log.status,
          admin: adminUser ? { 
            name: adminUser.name, 
            role: adminUser.role_id, 
            photoUrl: adminUser.photo_url 
          } : { name: 'Unknown Admin', role: '', photoUrl: null },
          target: targetUser ? { 
            name: targetUser.name, 
            role: targetUser.role_id, 
            photoUrl: targetUser.photo_url 
          } : { name: 'Unknown Agent', role: '', photoUrl: null }
        };
      });
    } catch (err) {
      console.error("Exception in getTrackingAuditLogs:", err);
      return [];
    }
  },

  updateTrackingRequestStatus: async (requestId: string, status: 'successful' | 'failed'): Promise<void> => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const { error } = await supabase
        .from('tracking_audit_logs')
        .update({ status })
        .eq('request_id', requestId)
        .eq('target_user_id', user.id);
        
      if (error) {
        console.error(`[API] Failed to update tracking status to ${status}:`, error);
      } else {
        console.log(`[API] Successfully updated tracking status for request ${requestId} to ${status}`);
      }
    } catch (err) {
      console.error('[API] Exception updating tracking status:', err);
    }
  },

  getSiteAttendanceRecords: async (): Promise<SiteAttendanceRecord[]> => {
    return fetchWithCache('site_attendance_records', async () => {
      const { data, error } = await supabase
        .from('site_attendance_tracker')
        .select('*')
        .order('billing_date', { ascending: false });
      if (error) throw error;
      return (data || []).map(toCamelCase);
    });
  },

  saveSiteAttendanceRecord: async (record: Partial<SiteAttendanceRecord>): Promise<SiteAttendanceRecord> => {
    const { id, billingDifference, managementFeeDifference, variationStatus, createdAt, updatedAt, ...rest } = record;
    const dbData = toSnakeCase(rest);
    let query;
    if (id) {
      query = supabase.from('site_attendance_tracker').update(dbData).eq('id', id);
    } else {
      query = supabase.from('site_attendance_tracker').insert(dbData);
    }
    const { data, error } = await query.select().single();
    if (error) throw error;
    return toCamelCase(data);
  },

  deleteSiteAttendanceRecord: async (id: string): Promise<void> => {
    const { error } = await supabase.from('site_attendance_tracker').delete().eq('id', id);
    if (error) throw error;
  },

  getSiteInvoiceRecords: async (managerId?: string): Promise<SiteInvoiceRecord[]> => {
    return fetchWithCache(`site_invoice_records_${managerId || 'all'}`, async () => {
      const allData: any[] = [];
      let from = 0;
      const PAGE_SIZE = 1000;
      while (true) {
        const { data, error } = await supabase
          .from('site_invoice_tracker')
          .select('*')
          .is('deleted_at', null)
          .order('site_name')
          .order('id')
          .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        if (!data || data.length === 0) break;
        allData.push(...data);
        if (data.length < PAGE_SIZE) break;
        from += PAGE_SIZE;
      }

      return allData.map(r => {
        const item = toCamelCase(r);
        // Billing month: manager cut-off is inside the month; sharing/sent/created dates are in the next month
        const bKey = getBillingMonthKey(item) || getCurrentBillingPeriod().key;
        const bMonth = `${bKey}-01`;
        return {
          ...item,
          billingMonth: item.billingMonth || bMonth
        };
      });
    });
  },

  getDeletedSiteInvoiceRecords: async (managerId?: string): Promise<SiteInvoiceRecord[]> => {
    return fetchWithCache(`deleted_site_invoice_records_${managerId || 'all'}`, async () => {
      const query = supabase
        .from('site_invoice_tracker')
        .select('*')
        .not('deleted_at', 'is', null)
        .order('site_name');
      
      const { data, error } = await query;
      if (error) throw error;
      return (data || []).map(r => {
        const item = toCamelCase(r);
        // Billing month: manager cut-off is inside the month; sharing/sent/created dates are in the next month
        const bKey = getBillingMonthKey(item) || getCurrentBillingPeriod().key;
        const bMonth = `${bKey}-01`;
        return {
          ...item,
          billingMonth: item.billingMonth || bMonth
        };
      });
    });
  },

  saveSiteInvoiceRecord: async (record: Partial<SiteInvoiceRecord>): Promise<SiteInvoiceRecord> => {
    const { id, sNo, createdAt, updatedAt, revisionCount, ...rest } = record;
    
    // Whitelist genuine database columns in PostgreSQL to prevent PostgREST schema cache errors
    const VALID_SITE_INVOICE_DB_COLUMNS = new Set([
      'id', 'site_id', 'site_name', 'company_name', 'billing_cycle',
      'ops_remarks', 'hr_remarks', 'finance_remarks',
      'ops_incharge', 'hr_incharge', 'invoice_incharge',
      'manager_tentative_date', 'manager_received_date',
      'hr_tentative_date', 'hr_received_date', 'attendance_received_time',
      'invoice_sharing_tentative_date', 'invoice_prepared_date',
      'invoice_sent_date', 'invoice_sent_time', 'invoice_sent_method_remarks',
      'created_by', 'created_by_name', 'created_by_role',
      'deleted_at', 'deleted_by', 'deleted_by_name', 'deleted_reason',
      'created_at', 'updated_at'
    ]);

    const rawDbData = toSnakeCase(rest);
    const dbData: Record<string, any> = {};
    for (const [k, v] of Object.entries(rawDbData)) {
      if (VALID_SITE_INVOICE_DB_COLUMNS.has(k)) {
        dbData[k] = v;
      }
    }

    // Preserve balance fields into finance_remarks if present
    const bal = rawDbData.received_balance || (record as any).receivedBalance;
    const rec = rawDbData.received_balance_receipt || (record as any).receivedBalanceReceipt;
    if (bal) {
      const balTag = `[Bal: ${bal}${rec ? ` / Rec: ${rec}` : ''}]`;
      const curRemarks = dbData.finance_remarks || '';
      if (!curRemarks.includes(balTag)) {
        dbData.finance_remarks = curRemarks ? `${curRemarks} ${balTag}` : balTag;
      }
    }

    const targetMonthStr = record.billingMonth 
      ? record.billingMonth.substring(0, 7) 
      : (record.managerTentativeDate ? record.managerTentativeDate.substring(0, 7) : getCurrentBillingPeriod().key);

    if (!dbData.manager_tentative_date && targetMonthStr) {
      const [y, m] = targetMonthStr.split('-').map(Number);
      const lastDay = new Date(y, m, 0).getDate();
      dbData.manager_tentative_date = `${targetMonthStr}-${String(lastDay).padStart(2, '0')}`;
    }
    dbData.updated_at = new Date().toISOString();

    let recordIdToUpdate = id;

    // Check if an active record already exists for the same site & month to avoid duplicate creation
    if (!recordIdToUpdate && record.siteName) {
      const cleanSite = record.siteName.trim();
      const { data: existingMatches } = await supabase
        .from('site_invoice_tracker')
        .select('*')
        .is('deleted_at', null)
        .ilike('site_name', cleanSite);

      if (existingMatches && existingMatches.length > 0) {
        const match = existingMatches.find(m => {
          return getBillingMonthKeyFromRow(m) === targetMonthStr;
        });
        if (match) {
          recordIdToUpdate = match.id;
        }
      }
    }

    let savedData;
    if (recordIdToUpdate) {
      // Fetch the existing record for diff comparison and non-destructive merge
      const { data: existingRaw } = await supabase.from('site_invoice_tracker').select('*').eq('id', recordIdToUpdate).single();
      const existingRecord = existingRaw ? toCamelCase(existingRaw) : null;

      // Non-destructive field merge: preserve existing values if incoming field is undefined or empty
      const mergedDbData: Record<string, any> = { ...(existingRaw || {}) };
      for (const [k, v] of Object.entries(dbData)) {
        if (v !== undefined && v !== null && v !== '') {
          mergedDbData[k] = v;
        }
      }
      mergedDbData.updated_at = new Date().toISOString();
      delete mergedDbData.id;

      const { data, error } = await supabase.from('site_invoice_tracker').update(mergedDbData).eq('id', recordIdToUpdate).select().single();
      if (error) throw error;
      savedData = data;

      // Log revision if there are differences
      if (existingRecord) {
        const diff = getObjectDiff(existingRecord, toCamelCase(data));
        if (Object.keys(diff).length > 0) {
          const newRevisionNumber = (existingRecord.revisionCount || 0) + 1;
          await supabase.from('site_invoice_revisions').insert({
            record_id: recordIdToUpdate,
            revised_by: record.createdBy || null,
            revised_by_name: record.createdByName || 'Unknown',
            diff: diff,
            revision_number: newRevisionNumber
          });
          await supabase.from('site_invoice_tracker').update({ revision_count: newRevisionNumber }).eq('id', recordIdToUpdate);
        }
      }
    } else {
      const { data, error } = await supabase.from('site_invoice_tracker').insert(dbData).select().single();
      if (error) throw error;
      savedData = data;
    }

    // Invalidate local cache so UI displays updated data immediately
    await offlineDb.removeCache('site_invoice_records_all');
    return toCamelCase(savedData);
  },

  softDeleteSiteInvoiceRecord: async (id: string, reason: string, userId: string, userName: string): Promise<void> => {
    const { error } = await supabase
      .from('site_invoice_tracker')
      .update({
        deleted_at: new Date().toISOString(),
        deleted_by: userId,
        deleted_by_name: userName,
        deleted_reason: reason
      })
      .eq('id', id);
    if (error) throw error;
  },

  bulkSoftDeleteSiteInvoiceRecords: async (ids: string[], reason: string, userId: string, userName: string): Promise<void> => {
    const { error } = await supabase
      .from('site_invoice_tracker')
      .update({
        deleted_at: new Date().toISOString(),
        deleted_by: userId,
        deleted_by_name: userName,
        deleted_reason: reason
      })
      .in('id', ids);
    if (error) throw error;
  },

  restoreSiteInvoiceRecord: async (id: string): Promise<void> => {
    const { error } = await supabase
      .from('site_invoice_tracker')
      .update({
        deleted_at: null,
        deleted_by: null,
        deleted_by_name: null,
        deleted_reason: null
      })
      .eq('id', id);
    if (error) throw error;
  },

  permanentlyDeleteSiteInvoiceRecord: async (id: string): Promise<void> => {
    const { error } = await supabase.from('site_invoice_tracker').delete().eq('id', id);
    if (error) throw error;
  },

  bulkRestoreSiteInvoiceRecords: async (ids: string[]): Promise<void> => {
    const { error } = await supabase
      .from('site_invoice_tracker')
      .update({
        deleted_at: null,
        deleted_by: null,
        deleted_by_name: null,
        deleted_reason: null
      })
      .in('id', ids);
    if (error) throw error;
  },

  bulkPermanentlyDeleteSiteInvoiceRecords: async (ids: string[]): Promise<void> => {
    const { error } = await supabase.from('site_invoice_tracker').delete().in('id', ids);
    if (error) throw error;
  },

  // --- Revision History ---
  getSiteInvoiceRevisions: async (recordId: string): Promise<RevisionLog[]> => {
    const { data, error } = await supabase
      .from('site_invoice_revisions')
      .select('*')
      .eq('record_id', recordId)
      .order('revision_number', { ascending: false });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  getSiteFinanceRevisions: async (recordId: string): Promise<RevisionLog[]> => {
    const { data, error } = await supabase
      .from('site_finance_revisions')
      .select('*')
      .eq('record_id', recordId)
      .order('revision_number', { ascending: false });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  // --- Site Invoice Defaults (Auto-fill templates) ---
  getSiteInvoiceDefaults: async (managerId?: string): Promise<SiteInvoiceDefault[]> => {
    return fetchWithCache(`site_invoice_defaults_${managerId || 'all'}`, async () => {
      const query = supabase
        .from('site_invoice_defaults')
        .select('*')
        .order('site_name');
      
      const { data, error } = await query;
      if (error) throw error;
      return (data || []).map(toCamelCase);
    });
  },

  upsertSiteContract: async (siteId: string, year: number, details: { contractAmount: number, contractManagementFee: number, companyName: string, createdBy?: string, createdByName?: string }): Promise<void> => {
    // 1. Try to find existing contract for this site and year
    const { data: existing } = await supabase.from('site_invoice_defaults')
        .select('id')
        .eq('site_id', siteId)
        .eq('billing_year', year)
        .maybeSingle();

    const payload = {
        site_id: siteId,
        billing_year: year,
        company_name: details.companyName,
        contract_amount: details.contractAmount,
        contract_management_fee: details.contractManagementFee,
    };

    if (existing) {
        const { error } = await supabase.from('site_invoice_defaults').update({
            ...payload,
            updated_at: new Date().toISOString()
        }).eq('id', existing.id);
        if (error) throw error;
    } else {
        // Need site_name for new insert
        // Only query organizations if siteId is a valid UUID
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        let org = null;
        if (uuidRegex.test(siteId)) {
            const { data } = await supabase.from('organizations').select('short_name').eq('id', siteId).single();
            org = data;
        }

        if (org) {
            const { error } = await supabase.from('site_invoice_defaults').insert({ 
                ...payload, 
                site_name: org.short_name,
                created_by: details.createdBy,
                created_by_name: details.createdByName
            });
            if (error) throw error;
        }
    }
  },

  saveSiteInvoiceDefault: async (record: Partial<SiteInvoiceDefault>): Promise<SiteInvoiceDefault> => {
    const { id, createdAt, updatedAt, ...rest } = record;
    const dbData = toSnakeCase(rest);
    let query;
    if (id) {
      query = supabase.from('site_invoice_defaults').update({
          ...dbData,
          updated_at: new Date().toISOString()
      }).eq('id', id);
    } else {
      query = supabase.from('site_invoice_defaults').upsert(dbData, { onConflict: 'site_id' });
    }
    const { data, error } = await query.select().single();
    if (error) throw error;
    return toCamelCase(data);
  },

  bulkSaveSiteInvoiceDefaults: async (records: Partial<SiteInvoiceDefault>[]): Promise<void> => {
    const dbRecords = records.map(r => {
      const { id, createdAt, updatedAt, ...rest } = r;
      return toSnakeCase(rest);
    });
    const { error } = await supabase.from('site_invoice_defaults').upsert(dbRecords, { onConflict: 'site_id' });
    if (error) throw error;
  },

  bulkSaveSiteInvoiceRecords: async (records: Partial<SiteInvoiceRecord>[]): Promise<{ updatedCount: number; createdCount: number }> => {
    if (!records || records.length === 0) return { updatedCount: 0, createdCount: 0 };

    const VALID_SITE_INVOICE_DB_COLUMNS = new Set([
      'id', 'site_id', 'site_name', 'company_name', 'billing_cycle',
      'ops_remarks', 'hr_remarks', 'finance_remarks',
      'ops_incharge', 'hr_incharge', 'invoice_incharge',
      'manager_tentative_date', 'manager_received_date',
      'hr_tentative_date', 'hr_received_date', 'attendance_received_time',
      'invoice_sharing_tentative_date', 'invoice_prepared_date',
      'invoice_sent_date', 'invoice_sent_time', 'invoice_sent_method_remarks',
      'created_by', 'created_by_name', 'created_by_role',
      'deleted_at', 'deleted_by', 'deleted_by_name', 'deleted_reason',
      'created_at', 'updated_at'
    ]);

    // Fetch all active records to check for existing site + month pairs
    const { data: allActiveRaw } = await supabase
      .from('site_invoice_tracker')
      .select('*')
      .is('deleted_at', null);
    
    const activeList = allActiveRaw || [];
    
    // Index active records by ID and by normalized key: `site_name___YYYY-MM`
    const idMap = new Map<string, any>();
    const siteMonthMap = new Map<string, any>();
    
    activeList.forEach(r => {
      idMap.set(r.id, r);
      const sName = (r.site_name || '').toLowerCase().trim();
      const ym = getBillingMonthKeyFromRow(r);
      if (sName && ym) {
        siteMonthMap.set(`${sName}___${ym}`, r);
      }
    });

    let updatedCount = 0;
    let createdCount = 0;

    const toUpdate: { id: string; payload: any }[] = [];
    const toInsert: any[] = [];

    for (const rec of records) {
      const { id, sNo, createdAt, updatedAt, revisionCount, ...rest } = rec;
      const rawDbData = toSnakeCase(rest);
      const dbData: Record<string, any> = {};
      for (const [k, v] of Object.entries(rawDbData)) {
        if (VALID_SITE_INVOICE_DB_COLUMNS.has(k)) {
          dbData[k] = v;
        }
      }

      // Preserve balance fields into finance_remarks if provided
      const bal = rawDbData.received_balance || (rec as any).receivedBalance;
      const recNo = rawDbData.received_balance_receipt || (rec as any).receivedBalanceReceipt;
      if (bal) {
        const balTag = `[Bal: ${bal}${recNo ? ` / Rec: ${recNo}` : ''}]`;
        const curRemarks = dbData.finance_remarks || '';
        if (!curRemarks.includes(balTag)) {
          dbData.finance_remarks = curRemarks ? `${curRemarks} ${balTag}` : balTag;
        }
      }
      
      const targetMonthStr = rec.billingMonth 
        ? rec.billingMonth.substring(0, 7) 
        : (rec.managerTentativeDate ? rec.managerTentativeDate.substring(0, 7) : getCurrentBillingPeriod().key);

      if (!dbData.manager_tentative_date && targetMonthStr) {
        const [y, m] = targetMonthStr.split('-').map(Number);
        const lastDay = new Date(y, m, 0).getDate();
        dbData.manager_tentative_date = `${targetMonthStr}-${String(lastDay).padStart(2, '0')}`;
      }

      const sName = (rec.siteName || '').toLowerCase().trim();
      const key = `${sName}___${targetMonthStr}`;

      const existingRecord = (id && idMap.get(id)) || siteMonthMap.get(key);

      if (existingRecord) {
        // Non-destructive merge: preserve existing values if incoming field is empty/null/undefined
        const merged: Record<string, any> = { ...existingRecord };
        for (const [k, v] of Object.entries(dbData)) {
          if (v !== undefined && v !== null && v !== '') {
            merged[k] = v;
          }
        }
        merged.updated_at = new Date().toISOString();
        delete merged.id;
        delete merged.created_at;

        // Ensure only valid DB columns are kept in payload
        const finalPayload: Record<string, any> = {};
        for (const [k, v] of Object.entries(merged)) {
          if (VALID_SITE_INVOICE_DB_COLUMNS.has(k)) {
            finalPayload[k] = v;
          }
        }
        toUpdate.push({ id: existingRecord.id, payload: finalPayload });
      } else {
        dbData.created_at = dbData.created_at || new Date().toISOString();
        dbData.updated_at = new Date().toISOString();
        toInsert.push(dbData);
      }
    }

    // Execute updates
    for (const u of toUpdate) {
      const { error } = await supabase.from('site_invoice_tracker').update(u.payload).eq('id', u.id);
      if (!error) updatedCount++;
      else console.error(`[API] Bulk update failed for record ${u.id}:`, error);
    }

    // Execute inserts in batches of 50
    const BATCH_SIZE = 50;
    for (let i = 0; i < toInsert.length; i += BATCH_SIZE) {
      const batch = toInsert.slice(i, i + BATCH_SIZE);
      const { error } = await supabase.from('site_invoice_tracker').insert(batch);
      if (!error) createdCount += batch.length;
      else {
        console.error('[API] Bulk insert batch failed:', error);
        throw error;
      }
    }

    // Invalidate local cache
    await offlineDb.removeCache('site_invoice_records_all');
    return { updatedCount, createdCount };
  },

  // --- Site Change Requests (Historical Reporting Manager Approval Workflow) ---
  getSiteChangeRequests: async (options?: { status?: string; managerId?: string; requesterId?: string }): Promise<SiteChangeRequest[]> => {
    try {
      let query = supabase
        .from('site_change_requests')
        .select('*')
        .order('created_at', { ascending: false });

      if (options?.status) {
        query = query.eq('status', options.status);
      }
      if (options?.managerId) {
        query = query.eq('reporting_manager_id', options.managerId);
      }
      if (options?.requesterId) {
        query = query.eq('requested_by', options.requesterId);
      }

      const { data, error } = await query;
      if (error) throw error;
      return (data || []).map(toCamelCase);
    } catch (err: any) {
      console.warn('[API] Fetching site change requests fallback:', err?.message);
      const local = localStorage.getItem('local_site_change_requests');
      let list: SiteChangeRequest[] = local ? JSON.parse(local) : [];
      if (options?.status) list = list.filter(r => r.status === options.status);
      if (options?.managerId) list = list.filter(r => r.reportingManagerId === options.managerId);
      if (options?.requesterId) list = list.filter(r => r.requestedBy === options.requesterId);
      return list;
    }
  },

  submitSiteChangeRequest: async (request: Partial<SiteChangeRequest>): Promise<SiteChangeRequest> => {
    const payload = {
      record_type: request.recordType || 'attendance',
      record_id: request.recordId,
      site_name: request.siteName,
      company_name: request.companyName,
      target_month: request.targetMonth,
      target_year: request.targetYear,
      request_type: request.requestType || 'EDIT',
      proposed_data: request.proposedData || {},
      original_data: request.originalData || {},
      reason: request.reason || '',
      requested_by: request.requestedBy,
      requested_by_name: request.requestedByName,
      requested_by_role: request.requestedByRole,
      reporting_manager_id: request.reportingManagerId,
      reporting_manager_name: request.reportingManagerName,
      status: 'Pending',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    try {
      const { data, error } = await supabase
        .from('site_change_requests')
        .insert(payload)
        .select()
        .single();

      if (error) throw error;
      return toCamelCase(data);
    } catch (err: any) {
      console.warn('[API] Saving change request locally:', err?.message);
      const localItem: SiteChangeRequest = {
        id: `local_req_${Date.now()}`,
        recordType: request.recordType || 'attendance',
        recordId: request.recordId,
        siteName: request.siteName || '',
        companyName: request.companyName,
        targetMonth: request.targetMonth || '',
        targetYear: request.targetYear || '',
        requestType: request.requestType || 'EDIT',
        proposedData: request.proposedData || {},
        originalData: request.originalData,
        reason: request.reason || '',
        requestedBy: request.requestedBy || '',
        requestedByName: request.requestedByName || '',
        requestedByRole: request.requestedByRole,
        reportingManagerId: request.reportingManagerId,
        reportingManagerName: request.reportingManagerName,
        status: 'Pending',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      const existing = JSON.parse(localStorage.getItem('local_site_change_requests') || '[]');
      existing.unshift(localItem);
      localStorage.setItem('local_site_change_requests', JSON.stringify(existing));
      return localItem;
    }
  },

  approveSiteChangeRequest: async (
    requestId: string,
    reviewerId: string,
    reviewerName: string,
    comments?: string
  ): Promise<void> => {
    // 1. Fetch request details
    let req: SiteChangeRequest | null = null;
    const { data } = await supabase
      .from('site_change_requests')
      .select('*')
      .eq('id', requestId)
      .maybeSingle();

    if (data) {
      req = toCamelCase(data);
    } else {
      const local = JSON.parse(localStorage.getItem('local_site_change_requests') || '[]');
      req = local.find((r: SiteChangeRequest) => r.id === requestId) || null;
    }

    if (!req) throw new Error('Change request not found');

    // 2. Auto-apply the proposed change to database
    if (req.recordType === 'attendance') {
      if (req.requestType === 'DELETE' && req.recordId) {
        await api.softDeleteSiteInvoiceRecord(req.recordId, `Approved change request: ${req.reason}`, reviewerId, reviewerName);
      } else if (req.requestType === 'ADD') {
        await api.saveSiteInvoiceRecord({ ...req.proposedData, createdBy: req.requestedBy, createdByName: req.requestedByName });
      } else if (req.requestType === 'EDIT' && req.recordId) {
        await api.saveSiteInvoiceRecord({ ...req.proposedData, id: req.recordId });
      }
    } else if (req.recordType === 'finance') {
      if (req.requestType === 'DELETE' && req.recordId) {
        await api.deleteSiteFinanceRecord(req.recordId, `Approved change request: ${req.reason}`, reviewerId, reviewerName);
      } else if (req.requestType === 'ADD') {
        await api.saveSiteFinanceRecord({ ...req.proposedData, createdBy: req.requestedBy, createdByName: req.requestedByName });
      } else if (req.requestType === 'EDIT' && req.recordId) {
        await api.saveSiteFinanceRecord({ ...req.proposedData, id: req.recordId });
      }
    }

    // 3. Mark request as Approved
    const updatePayload = {
      status: 'Approved',
      reviewed_by: reviewerId,
      reviewed_by_name: reviewerName,
      reviewed_at: new Date().toISOString(),
      review_comments: comments || 'Approved by manager',
      updated_at: new Date().toISOString()
    };

    const { error: updateErr } = await supabase
      .from('site_change_requests')
      .update(updatePayload)
      .eq('id', requestId);

    if (updateErr) {
      const local = JSON.parse(localStorage.getItem('local_site_change_requests') || '[]');
      const idx = local.findIndex((r: SiteChangeRequest) => r.id === requestId);
      if (idx !== -1) {
        local[idx] = { ...local[idx], status: 'Approved', reviewedBy: reviewerId, reviewedByName: reviewerName, reviewedAt: new Date().toISOString(), reviewComments: comments };
        localStorage.setItem('local_site_change_requests', JSON.stringify(local));
      }
    }
  },

  rejectSiteChangeRequest: async (
    requestId: string,
    reviewerId: string,
    reviewerName: string,
    comments?: string
  ): Promise<void> => {
    const updatePayload = {
      status: 'Rejected',
      reviewed_by: reviewerId,
      reviewed_by_name: reviewerName,
      reviewed_at: new Date().toISOString(),
      review_comments: comments || 'Rejected by manager',
      updated_at: new Date().toISOString()
    };

    const { error } = await supabase
      .from('site_change_requests')
      .update(updatePayload)
      .eq('id', requestId);

    if (error) {
      const local = JSON.parse(localStorage.getItem('local_site_change_requests') || '[]');
      const idx = local.findIndex((r: SiteChangeRequest) => r.id === requestId);
      if (idx !== -1) {
        local[idx] = { ...local[idx], status: 'Rejected', reviewedBy: reviewerId, reviewedByName: reviewerName, reviewedAt: new Date().toISOString(), reviewComments: comments };
        localStorage.setItem('local_site_change_requests', JSON.stringify(local));
      }
    }
  },

    // --- Settings ---
  updateAttendanceSettings: async (settings: AttendanceSettings): Promise<void> => {
    // Determine the ID to update. Singleton is usually 'singleton' or a specific ID.
    // Based on getInitialAppData, it fetches where id='singleton'.
    const { error } = await supabase
      .from('settings')
      .update({ attendance_settings: toSnakeCase(settings) })
      .eq('id', 'singleton');

    if (error) throw error;
  },

  getScopedAttendanceSettings: async (scope: 'location' | 'company' | 'entity', scopeId: string): Promise<AttendanceSettings | null> => {
    const { data, error } = await supabase
      .from('attendance_settings_scopes')
      .select('settings')
      .eq('scope_type', scope)
      .eq('scope_id', scopeId)
      .maybeSingle();

    if (error) throw error;
    return data ? toCamelCase(data.settings) : null;
  },

  saveScopedAttendanceSettings: async (scope: 'location' | 'company' | 'entity', scopeId: string, settings: AttendanceSettings): Promise<void> => {
    const { error } = await supabase
      .from('attendance_settings_scopes')
      .upsert({
        scope_type: scope,
        scope_id: scopeId,
        settings: toSnakeCase(settings),
        updated_at: new Date().toISOString()
      }, { onConflict: 'scope_type,scope_id' });

    if (error) throw error;
  },

  getAllScopedSettings: async (): Promise<any[]> => {
    const { data, error } = await supabase
      .from('attendance_settings_scopes')
      .select('*');
    
    if (error) throw error;
    return (data || []).map(item => ({
        ...item,
        settings: toCamelCase(item.settings)
    }));
  },

  // --- Attendance Rule Versioning ---

  /**
   * Fetch the attendance rule version that was active during a given month.
   * Falls back to the live settings if no version is found (backward compat).
   */
  getRuleVersionForMonth: async (
    year: number,
    month: number,
    scopeType: 'global' | 'entity' | 'company' | 'location' = 'global',
    scopeId: string | null = null
  ): Promise<any | null> => {
    try {
      const monthStr = `${year}-${String(month).padStart(2, '0')}-01`;
      let query = supabase
        .from('attendance_rule_versions')
        .select('id, settings, effective_from, effective_till, change_reason')
        .eq('scope_type', scopeType)
        .lte('effective_from', monthStr)
        .order('effective_from', { ascending: false })
        .limit(1);

      if (scopeId) {
        query = query.eq('scope_id', scopeId);
      } else {
        query = query.is('scope_id', null);
      }

      const { data, error } = await query.maybeSingle();
      if (error || !data) return null;

      // Verify effective_till doesn't exclude this month
      if (data.effective_till && data.effective_till < monthStr) return null;

      return { ...toCamelCase(data.settings), _versionId: data.id };
    } catch (e) {
      console.warn('[RuleVersion] Failed to fetch versioned rule, falling back to live settings:', e);
      return null;
    }
  },

  /**
   * Save a new attendance rule version with an effective-from date.
   * Automatically closes the previous version's effective_till.
   */
  saveAttendanceRuleVersion: async (
    settings: any,
    effectiveFrom: string, // YYYY-MM-DD
    createdById: string,
    createdByName: string,
    changeReason?: string,
    scopeType: string = 'global',
    scopeId: string | null = null
  ): Promise<{ id: string }> => {
    // 1. Close the previous active version (set effective_till to one day before new effectiveFrom)
    const prevEffectiveTill = format(subDays(new Date(effectiveFrom), 1), 'yyyy-MM-dd');

    const closePrevQuery = supabase
      .from('attendance_rule_versions')
      .update({ effective_till: prevEffectiveTill })
      .eq('scope_type', scopeType)
      .is('effective_till', null);

    if (scopeId) {
      await closePrevQuery.eq('scope_id', scopeId);
    } else {
      await closePrevQuery.is('scope_id', null);
    }

    // 2. Insert the new version
    const { data, error } = await supabase
      .from('attendance_rule_versions')
      .insert({
        scope_type: scopeType,
        scope_id: scopeId,
        settings: toSnakeCase(settings),
        effective_from: effectiveFrom,
        created_by: createdById,
        created_by_name: createdByName,
        change_reason: changeReason || null,
      })
      .select('id')
      .single();

    if (error) throw error;

    // 3. Also update the live settings singleton so current reads still work
    await supabase
      .from('settings')
      .update({ attendance_settings: toSnakeCase(settings) })
      .eq('id', 'singleton');

    return { id: data.id };
  },

  /**
   * List all rule versions (for the history timeline UI).
   */
  listRuleVersions: async (
    scopeType: string = 'global',
    scopeId: string | null = null
  ): Promise<any[]> => {
    let query = supabase
      .from('attendance_rule_versions')
      .select('id, scope_type, scope_id, effective_from, effective_till, created_by_name, change_reason, created_at')
      .eq('scope_type', scopeType)
      .order('effective_from', { ascending: false });

    if (scopeId) {
      query = query.eq('scope_id', scopeId);
    } else {
      query = query.is('scope_id', null);
    }

    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  // --- Month Snapshot (Locking) ---

  /**
   * Check whether a given year/month has been locked (snapshot exists for ANY employee).
   */
  isMonthLocked: async (year: number, month: number): Promise<boolean> => {
    const { count, error } = await supabase
      .from('attendance_month_snapshots')
      .select('id', { count: 'exact', head: true })
      .eq('year', year)
      .eq('month', month);

    if (error) return false;
    return (count || 0) > 0;
  },

  /**
   * Fetch the locked snapshot for a single employee+month. Returns null if unlocked.
   */
  getMonthSnapshot: async (
    employeeId: string,
    year: number,
    month: number
  ): Promise<any | null> => {
    const { data, error } = await supabase
      .from('attendance_month_snapshots')
      .select('*')
      .eq('employee_id', employeeId)
      .eq('year', year)
      .eq('month', month)
      .maybeSingle();

    if (error || !data) return null;
    return {
      ...toCamelCase(data),
      dailyData: data.daily_data,
      summary: toCamelCase(data.summary),
    };
  },

  /**
   * Pre-computed per-day travel KM / minutes / footsteps (daily_activity_summary).
   * Returns null when the RPC is unavailable (migration not applied, offline,
   * error) so callers fall back to live calculation from route points.
   */
  getDailyActivity: async (
    userId: string,
    fromDate: string,
    toDate: string
  ): Promise<Array<{
    activityDate: string;
    travelKm: number;
    vehicleKm: number;
    travelMinutes: number;
    rawSteps: number;
    steps: number;
  }> | null> => {
    const { data, error } = await supabase.rpc('get_daily_activity', {
      p_user_id: userId,
      p_from: fromDate,
      p_to: toDate,
    });
    if (error || !Array.isArray(data)) return null;
    return data.map((r: any) => ({
      activityDate: r.activity_date,
      travelKm: Number(r.travel_km) || 0,
      vehicleKm: Number(r.vehicle_km) || 0,
      travelMinutes: Number(r.travel_minutes) || 0,
      rawSteps: Number(r.raw_steps) || 0,
      steps: Number(r.steps) || 0,
    }));
  },

  /**
   * Ask the server to (re)compute daily_activity_summary for past days of one user.
   * Fire-and-forget; failures are ignored.
   */
  refreshMyDailyActivity: async (userId: string, fromDate: string, toDate: string): Promise<void> => {
    await supabase.rpc('refresh_my_daily_activity', {
      p_user_id: userId,
      p_from: fromDate,
      p_to: toDate,
    });
  },

  /**
   * Fetch locked snapshots for multiple employees in a single month (bulk).
   */
  getMonthSnapshotsBulk: async (
    employeeIds: string[],
    year: number,
    month: number
  ): Promise<any[]> => {
    if (employeeIds.length === 0) return [];
    const { data, error } = await supabase
      .from('attendance_month_snapshots')
      .select('*')
      .in('employee_id', employeeIds)
      .eq('year', year)
      .eq('month', month);

    if (error) return [];
    return (data || []).map(row => ({
      ...toCamelCase(row),
      dailyData: row.daily_data,
      summary: toCamelCase(row.summary),
    }));
  },

  /**
   * Save (lock) month snapshots for all employees in one batch upsert.
   * Called by the upgraded handleLockMonth flow.
   */
  saveMonthSnapshots: async (
    snapshots: Array<{
      employeeId: string;
      year: number;
      month: number;
      dailyData: any[];
      summary: any;
      ruleVersionId?: string;
      lockedBy: string;
      lockedByName: string;
    }>
  ): Promise<void> => {
    if (snapshots.length === 0) return;

    const rows = snapshots.map(s => ({
      employee_id: s.employeeId,
      year: s.year,
      month: s.month,
      daily_data: s.dailyData,
      summary: toSnakeCase(s.summary),
      rule_version_id: s.ruleVersionId || null,
      locked_by: s.lockedBy || 'admin',
      locked_by_name: s.lockedByName || 'Admin',
      locked_at: new Date().toISOString(),
    }));

    // Chunk size 25 to prevent PostgREST payload size error or DB statement timeouts when saving bulk monthly attendance data
    const CHUNK_SIZE = 25;
    for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
      const chunk = rows.slice(i, i + CHUNK_SIZE);
      const { error } = await supabase
        .from('attendance_month_snapshots')
        .upsert(chunk, { onConflict: 'employee_id,year,month' });

      if (error) throw error;
    }
  },

  /**
   * Unlock a month (super-admin only). Deletes all snapshots for the month
   * so the next view triggers a fresh recalculation.
   */
  unlockMonth: async (
    year: number,
    month: number,
    unlockedBy: string,
    reason: string
  ): Promise<void> => {
    // Soft-unlock: record reason then delete
    const { error } = await supabase
      .from('attendance_month_snapshots')
      .delete()
      .eq('year', year)
      .eq('month', month);

    if (error) throw error;

    // Log to audit
    await supabase.from('attendance_audit_logs').insert({
      action: 'MONTH_UNLOCKED',
      target_user_id: null,
      performed_by: unlockedBy,
      metadata: { year, month, reason },
      created_at: new Date().toISOString(),
    }).then(() => {});  // best-effort
  },


  getVerificationSubmissions: async (status?: string, organizationId?: string, managerId?: string): Promise<OnboardingData[]> => {
    const mergeLocalPendingOnboardings = async (remoteList: OnboardingData[]): Promise<OnboardingData[]> => {
      if (!isOfflineEnabled()) return remoteList;
      try {
        const allOutbox = await _offlineGetOutboxAll().catch(() => []);
        const onboardingOutboxMap = new Map<string, any>();
        allOutbox
          .filter((i: any) => i.tableName === 'onboarding_submissions')
          .forEach((i: any) => onboardingOutboxMap.set(i.id, i));

        const result = [...remoteList];
        onboardingOutboxMap.forEach((outboxItem, id) => {
          const idx = result.findIndex((r: any) => r.id === id);
          const isPending = outboxItem.status === 'pending' || outboxItem.status === 'syncing';
          const isFailed = outboxItem.status === 'failed';

          if (idx >= 0) {
            (result[idx] as any).pending = isPending;
            (result[idx] as any).failed = isFailed;
            (result[idx] as any).syncStatus = outboxItem.status;
          } else {
            const payload = outboxItem.payload;
            if (payload) {
              const camel = toCamelCase(payload) as OnboardingData;
              (camel as any).pending = isPending;
              (camel as any).failed = isFailed;
              (camel as any).syncStatus = outboxItem.status;
              result.unshift(camel);
            }
          }
        });
        return result;
      } catch (err) {
        console.warn('[API] Failed to merge local pending onboarding submissions:', err);
        return remoteList;
      }
    };

    // Offline path
    if (isOfflineEnabled() && !_isOfflineOnline()) {
      const cached = await getCachedOnboardingSubmissions();
      let filtered = cached;
      if (status) filtered = filtered.filter(row => row.status === status);
      if (organizationId) filtered = filtered.filter(row => row.organization?.organizationId === organizationId);
      return mergeLocalPendingOnboardings(filtered);
    }

    const cacheKey = `verification_submissions_${status || 'all'}_${organizationId || 'all'}_${managerId || 'all'}`;
    // PERF: this list (full JSON form data for every submission) is too large for
    // localStorage — JSON.stringify + setItem blocked the main thread and, on quota
    // errors, evicted other caches. Drop any old copy and rely on IndexedDB instead.
    try { if (typeof window !== 'undefined') localStorage.removeItem(`paradigm_cache_${cacheKey}`); } catch { /* ignore */ }
    const loadFromIdb = async () => {
      let cached: OnboardingData[] = await getCachedOnboardingSubmissions().catch(() => []);
      if (status && status !== 'all') cached = cached.filter(row => row.status === status);
      if (organizationId && organizationId !== 'all') cached = cached.filter(row => row.organization?.organizationId === organizationId);
      return mergeLocalPendingOnboardings(cached);
    };
    return (async () => {
      let query = supabase.from('onboarding_submissions').select('*');
      if (status && status !== 'all') query = query.eq('status', status);
      if (organizationId && organizationId !== 'all') query = query.eq('organization_id', organizationId);
      const { data, error } = await query.order('created_at', { ascending: false }).limit(5000);
      if (error) throw error;
      
      let filteredData = data || [];
      if (managerId) {
          filteredData = filteredData.filter((row: any) => 
              row.user_id === managerId ||
              row.created_user_id === managerId ||
              row.user?.reporting_manager_id === managerId || 
              row.user?.reporting_manager_2_id === managerId || 
              row.user?.reporting_manager_3_id === managerId
          );
      }
      
      const mapped = (filteredData || []).map((row: any) => {
        const item = processUrlsForDisplay(toCamelCase(row)) as OnboardingData;
        if (item.status === 'rejected') {
          const cachedReason = typeof window !== 'undefined' ? localStorage.getItem('pifs_rejection_reason_' + item.id) : null;
          const cachedBy = typeof window !== 'undefined' ? localStorage.getItem('pifs_rejected_by_' + item.id) : null;
          const cachedAt = typeof window !== 'undefined' ? localStorage.getItem('pifs_rejected_at_' + item.id) : null;
          item.rejectionReason = item.rejectionReason || (item as any).rejection_reason || item.personal?.rejectionReason || (item.personal as any)?.rejection_reason || cachedReason || 'Profile Photo Mismatch';
          item.rejection_reason = item.rejectionReason;
          item.rejectedBy = item.rejectedBy || (item as any).rejected_by || item.personal?.rejectedBy || (item.personal as any)?.rejected_by || cachedBy || 'HR Admin';
          item.rejected_by = item.rejectedBy;
          item.rejectedAt = item.rejectedAt || (item as any).rejected_at || item.personal?.rejectedAt || (item.personal as any)?.rejected_at || cachedAt || item.updatedAt || (item as any).updated_at;
          item.rejected_at = item.rejectedAt;
        }
        return item;
      }) as OnboardingData[];
      // Persist for offline use in the background — never block the UI on it.
      void putServerRecords(
        'onboarding_submissions',
        mapped.filter((m): m is OnboardingData & { id: string } => Boolean(m.id))
      ).catch(() => {});
      return mergeLocalPendingOnboardings(mapped);
    })().catch(async (err) => {
      console.warn('[API] Failed to fetch verification submissions, falling back to offline cache:', err);
      return loadFromIdb();
    });
  },

  getOnboardingDataById: async (id: string): Promise<OnboardingData | null> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = await supabase.from('onboarding_submissions').select('*').eq('id', id).single();
        if (error && error.code !== 'PGRST116') throw error;
        if (data) {
          const formatted = processUrlsForDisplay(toCamelCase(data));
          if (!formatted.createdByName && (data.created_user_id || data.user_id)) {
            try {
              const creatorId = data.created_user_id || data.user_id;
              const { data: creatorUser } = await supabase.from('users').select('name, role_id').eq('id', creatorId).single();
              if (creatorUser) {
                formatted.createdByName = creatorUser.name;
                formatted.createdByRole = creatorUser.role_id;
              }
            } catch {
              /* non-blocking */
            }
          }
          if (formatted.status === 'rejected') {
            const cachedReason = typeof window !== 'undefined' ? localStorage.getItem('pifs_rejection_reason_' + formatted.id) : null;
            const cachedBy = typeof window !== 'undefined' ? localStorage.getItem('pifs_rejected_by_' + formatted.id) : null;
            const cachedAt = typeof window !== 'undefined' ? localStorage.getItem('pifs_rejected_at_' + formatted.id) : null;
            formatted.rejectionReason = formatted.rejectionReason || (formatted as any).rejection_reason || formatted.personal?.rejectionReason || (formatted.personal as any)?.rejection_reason || cachedReason || 'Profile Photo Mismatch';
            formatted.rejection_reason = formatted.rejectionReason;
            formatted.rejectedBy = formatted.rejectedBy || (formatted as any).rejected_by || formatted.personal?.rejectedBy || (formatted.personal as any)?.rejected_by || cachedBy || 'HR Admin';
            formatted.rejected_by = formatted.rejectedBy;
            formatted.rejectedAt = formatted.rejectedAt || (formatted as any).rejected_at || formatted.personal?.rejectedAt || (formatted.personal as any)?.rejected_at || cachedAt;
            formatted.rejected_at = formatted.rejectedAt;
          }
          await cacheOnboardingSubmission(formatted).catch(() => {});
          await offlineDb.setCache(`onboarding_${id}`, formatted);
          return formatted;
        }
      } catch (err) {
        console.warn('Failed to fetch onboarding data from cloud, falling back to cache');
      }
    }
    try {
      const allOutbox = await _offlineGetOutboxAll().catch(() => []);
      const outboxMatch = allOutbox.find((item: any) => item.id === id || item.payload?.id === id);
      if (outboxMatch && outboxMatch.payload) {
        return processUrlsForDisplay(toCamelCase(outboxMatch.payload));
      }
      const idbCached = await getCachedOnboardingSubmissions().then(items => items.find(i => i.id === id) || null);
      if (idbCached) {
        const { restoreDraftDocumentsFromIndexedDb } = await import('./offline/enrollmentOfflineService');
        return await restoreDraftDocumentsFromIndexedDb(idbCached);
      }
      const cached = await offlineDb.getCache(`onboarding_${id}`);
      if (cached) {
        const { restoreDraftDocumentsFromIndexedDb } = await import('./offline/enrollmentOfflineService');
        return await restoreDraftDocumentsFromIndexedDb(processUrlsForDisplay(cached));
      }
    } catch {
      return null;
    }
  },

  _saveSubmission: async (data: OnboardingData, asDraft: boolean): Promise<{ draftId: string }> => {
    const { data: { session } } = await supabase.auth.getSession();
    const currentActiveUser = useAuthStore.getState().user;
    const userId = session?.user?.id || currentActiveUser?.id || null;

    const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    let submissionId = (data.id && UUID_REGEX.test(data.id) && !data.id.startsWith('draft_'))
        ? data.id
        : null;

    // If no permanent UUID is present yet, check if a submission already exists for this employee_id
    if (!submissionId && data.personal?.employeeId) {
      try {
        const { data: existing } = await supabase
          .from('onboarding_submissions')
          .select('id')
          .eq('employee_id', data.personal.employeeId)
          .maybeSingle();
        if (existing?.id && UUID_REGEX.test(existing.id)) {
          submissionId = existing.id;
        }
      } catch (err) {
        console.warn('[API] Failed to check existing employee_id submission:', err);
      }
    }

    if (!submissionId) {
      submissionId = crypto.randomUUID();
    }
    
    // Resolve current user info for creator defaults
    const currentUserName = currentActiveUser?.name || (currentActiveUser as any)?.full_name || session?.user?.user_metadata?.full_name || session?.user?.user_metadata?.name || session?.user?.email?.split('@')[0] || '';
    const currentUserPhoto = (currentActiveUser as any)?.avatar_url || (currentActiveUser as any)?.photo_url || (currentActiveUser as any)?.profile_photo || session?.user?.user_metadata?.avatar_url || session?.user?.user_metadata?.picture || null;
    const currentUserRole = currentActiveUser?.role || '';
    
    // Preserve original creator info if already present; only set to current user on initial creation
    const originalCreatedUserId = (data as any).createdUserId || (data as any).created_user_id || (data as any).userId || (data as any).user_id || userId;
    const originalCreatedByName = (data as any).createdByName || (data as any).created_by_name || (data as any).createdBy || (data as any).created_by || (data as any).submitted_by || currentUserName;
    const originalCreatedByPhoto = (data as any).createdByPhoto || (data as any).created_by_photo || currentUserPhoto;
    const originalCreatedByRole = (data as any).createdByRole || (data as any).created_by_role || currentUserRole;

    const cleanCreatorUserId = (originalCreatedUserId && UUID_REGEX.test(originalCreatedUserId))
      ? originalCreatedUserId
      : (userId && UUID_REGEX.test(userId) ? userId : null);

    const uploadUserId = cleanCreatorUserId || '00000000-0000-0000-0000-000000000000';

    const buildCleanDbData = (payloadSource: any) => {
      const snaked = toSnakeCase(payloadSource);
      const clean = {
        ...snaked,
        id: submissionId,
        user_id: cleanCreatorUserId,
        created_user_id: cleanCreatorUserId,
        employee_id: data.personal?.employeeId || null,
        status: asDraft ? 'draft' : data.status,
        organization_id: data.organization?.organizationId || null,
        organization_name: data.organization?.organizationName || null,
        enrollment_date: snaked.enrollment_date || new Date().toISOString().split('T')[0],
      };

      const keysToDelete = [
        'file', 'confirm_account_number', 'is_qr_verified',
        'created_by_name', 'created_by_photo', 'created_by_role', 'created_by', 'created_by_name_snake',
        'createdByName', 'createdByPhoto', 'createdByRole',
        'submission_mode', 'verified_by', 'verified_by_photo', 'verified_at', 'verification_mode',
        'verifiedBy', 'verifiedAt', 'verifiedByPhoto', 'verificationMode',
        'rejected_at', 'rejected_by', 'rejection_reason', 'rejectedAt', 'rejectedBy',
        'rejectionReason', 'rejection_notes', 'rejectionNotes', 'rejectionReasonText',
        'fcuStatus', 'fcuAcknowledgedBy', 'fcuAcknowledgedAt', 'fcuVerifiedBy', 'fcuVerifiedAt', 'fcuNotes',
        'pending', 'failed'
      ];
      keysToDelete.forEach(k => delete (clean as any)[k]);
      return clean;
    };

    const extractAttachments = (
      obj: any,
      snakePath = '',
      attachmentsList: AttachmentInput[] = []
    ): any => {
      if (obj === null || obj === undefined) return obj;
      if (typeof obj !== 'object') {
        if (typeof obj === 'string' && obj.startsWith('data:') && obj.length > 32) {
          try {
            const blob = dataUrlToBlobSync(obj);
            const key = (snakePath.split('.').pop() || 'document').replace(/[^a-zA-Z0-9_.-]/g, '_');
            attachmentsList.push({
              blob,
              payloadPath: snakePath,
              key,
            });
            return '';
          } catch (e) {
            console.warn('[extractAttachments] Failed to convert string data URL to blob:', e);
            return obj;
          }
        }
        return obj;
      }

      if (Array.isArray(obj)) {
        return obj.map((item, index) =>
          extractAttachments(item, snakePath ? `${snakePath}.${index}` : `${index}`, attachmentsList)
        );
      }

      const hasDirectFile = obj.file instanceof File || obj.file instanceof Blob || obj.blob instanceof Blob;
      const dataUrlCandidate = typeof obj.preview === 'string' && obj.preview.startsWith('data:')
        ? obj.preview
        : (typeof obj.url === 'string' && obj.url.startsWith('data:') ? obj.url : null);
      const hasBase64Preview = typeof dataUrlCandidate === 'string' && dataUrlCandidate.length > 32;

      if (hasDirectFile || hasBase64Preview) {
        let blob: Blob;
        if (hasDirectFile) {
          blob = obj.file || obj.blob;
        } else {
          blob = dataUrlToBlobSync(dataUrlCandidate!);
        }
        const key = (obj.name || snakePath.split('.').pop() || 'document').replace(/[^a-zA-Z0-9_.-]/g, '_');
        attachmentsList.push({
          blob,
          payloadPath: snakePath,
          key,
        });
        const { file, blob: _b, preview, url, ...cleanObj } = obj;
        return {
          ...cleanObj,
          name: obj.name || `${key}.jpg`,
          type: obj.type || blob.type || 'image/jpeg',
          size: obj.size || blob.size || 0,
        };
      }

      const cleanClone: any = {};
      for (const key of Object.keys(obj)) {
        const snakeKey = /^\d+$/.test(key) ? key : key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
        const nextPath = snakePath ? `${snakePath}.${snakeKey}` : snakeKey;
        cleanClone[key] = extractAttachments(obj[key], nextPath, attachmentsList);
      }
      return cleanClone;
    };

    const attachments: AttachmentInput[] = [];
    const sanitizedData = extractAttachments(data, '', attachments);
    const offlineDbData = buildCleanDbData(sanitizedData);

    const saveResult = await saveOfflineAware({
      table: 'onboarding_submissions',
      record: offlineDbData,
      attachments,
      baseUpdatedAt: data.updatedAt || (data as any).updated_at,
      onlineSave: async () => {
        const dataWithPaths = await processFilesForUpload(data, uploadUserId, submissionId, 'identity');
        const onlineDbData = buildCleanDbData(dataWithPaths);
        const { data: savedData, error } = await supabase
          .from('onboarding_submissions')
          .upsert(onlineDbData, { onConflict: 'id' })
          .select('id')
          .single();
        if (error) {
          if (error.code === '23505' && data.personal?.employeeId) {
            console.warn('[API] Caught duplicate employee_id constraint (23505) during upsert. Resolving existing submission ID...');
            const { data: conflictRow } = await supabase
              .from('onboarding_submissions')
              .select('id')
              .eq('employee_id', data.personal.employeeId)
              .maybeSingle();
            if (conflictRow?.id) {
              submissionId = conflictRow.id;
              onlineDbData.id = conflictRow.id;
              const { error: retryError } = await supabase
                .from('onboarding_submissions')
                .update(onlineDbData)
                .eq('id', conflictRow.id);
              if (retryError) throw retryError;
            } else {
              throw error;
            }
          } else {
            throw error;
          }
        }
        // Retain canonical uploaded document storage paths and display URLs (Audit Finding 24)
        const canonical = processUrlsForDisplay(toCamelCase(onlineDbData)) as OnboardingData;
        await cacheOnboardingSubmission(canonical).catch(() => {});
        await offlineDb.setCache(`onboarding_${submissionId}`, canonical).catch(() => {});
        const { getStorageRepository } = await import('./offline/storageRepository');
        await getStorageRepository().putRecord('onboarding_submissions', submissionId, canonical).catch(() => {});
      },
    });

    if (saveResult === 'queued') {
      // Offline mode: preserve local document previews and attachments in local cache
      const localCamel = toCamelCase(offlineDbData) as OnboardingData;
      const { mergeDraftDocumentPreviews, saveDraftDocumentsToIndexedDb } = await import('./offline/enrollmentOfflineService');
      const mergedOffline = mergeDraftDocumentPreviews(localCamel, data);
      await cacheOnboardingSubmission(mergedOffline).catch(() => {});
      await offlineDb.setCache(`onboarding_${submissionId}`, mergedOffline).catch(() => {});
      const { getStorageRepository } = await import('./offline/storageRepository');
      await getStorageRepository().putRecord('onboarding_submissions', submissionId, mergedOffline).catch(() => {});
      // Persist binary attachments to IndexedDB so they survive page reload and app restart
      await saveDraftDocumentsToIndexedDb(submissionId, data).catch(() => {});
    }

    console.log(`[API] Onboarding submission saved via saveOfflineAware (id=${submissionId}, result=${saveResult})`);
    return { draftId: submissionId };
  },

  saveDraft: async (data: OnboardingData) => api._saveSubmission(data, true),

  submitGmcPublicForm: async (data: any) => {
    const { error } = await supabase.from('gmc_form_submissions').insert([toSnakeCase(data)]);
    if (error) throw error;
  },

  getGMCRates: async (): Promise<{ id: number, minAge: number, maxAge: number, rate: number }[]> => {
    const { data, error } = await supabase
        .from('gmc_rates')
        .select('*')
        .order('min_age', { ascending: true });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  updateGMCRate: async (id: number, updates: { minAge?: number, maxAge?: number, rate?: number }): Promise<void> => {
    const { error } = await supabase
        .from('gmc_rates')
        .update(toSnakeCase(updates))
        .eq('id', id);
    if (error) throw error;
  },

  addGMCRate: async (rateData: { minAge: number, maxAge: number, rate: number }): Promise<void> => {
    const { error } = await supabase
        .from('gmc_rates')
        .insert([toSnakeCase(rateData)]);
    if (error) throw error;
  },

  deleteGMCRate: async (id: number): Promise<void> => {
    const { error } = await supabase
        .from('gmc_rates')
        .delete()
        .eq('id', id);
    if (error) throw error;
  },

  getGmcSubmissions: async (filters?: { 
    name?: string, 
    site?: string, 
    role?: string, 
    company?: string,
    minAge?: number,
    maxAge?: number,
    maritalStatus?: string,
    startDate?: string,
    endDate?: string,
    page?: number,
    limit?: number 
  }): Promise<{ data: GmcSubmission[], total: number }> => {
    const filterKey = JSON.stringify(filters || {});
    return fetchWithCache(`gmc_submissions_${filterKey}`, async () => {
      const { 
        name, site, role, company, 
        minAge, maxAge, maritalStatus,
        startDate, endDate,
        page, limit 
      } = filters || {};
      let query = supabase.from('gmc_form_submissions').select('*', { count: 'exact' });

      if (name) query = query.ilike('employee_name', `%${name}%`);
      if (site) query = query.eq('site_name', site);
      // Role is not explicitly in the GMCForm data but can be searched in the employee_name/details if needed.
      // However, the user asked for "search by name,site,role,etc". 
      // I'll assume role might be added later or we search in related user data if available.
      // For now, I'll filter by the fields we have.
      if (company) query = query.eq('company_name', company);
      if (maritalStatus) query = query.eq('marital_status', maritalStatus);

      if (minAge !== undefined || maxAge !== undefined) {
        const today = new Date();
        if (maxAge !== undefined) {
          // maxAge 30 means DOB must be >= (Today - 31 years + 1 day)
          const minDob = new Date(today.getFullYear() - maxAge - 1, today.getMonth(), today.getDate() + 1);
          query = query.gte('dob', format(minDob, 'yyyy-MM-dd'));
        }
        if (minAge !== undefined) {
          // minAge 18 means DOB must be <= (Today - 18 years)
          const maxDob = new Date(today.getFullYear() - minAge, today.getMonth(), today.getDate());
          query = query.lte('dob', format(maxDob, 'yyyy-MM-dd'));
        }
      }

      if (startDate) {
        query = query.gte('updated_at', startOfDay(new Date(startDate)).toISOString());
      }
      if (endDate) {
        query = query.lte('updated_at', endOfDay(new Date(endDate)).toISOString());
      }

      const currentPage = page || 1;
      const currentLimit = limit || 10;
      const isExport = limit === -1;

      if (!isExport) {
          const from = (currentPage - 1) * currentLimit;
          const to = from + currentLimit - 1;
          query = query.range(from, to);
      }

      const { data, error, count } = await query
        .order('updated_at', { ascending: false });

      if (error) throw error;
      return {
        data: (data || []).map(toCamelCase),
        total: count || 0
      };
    }, { data: [], total: 0 });
  },

  getEntities: async (): Promise<Entity[]> => {
    const { data, error } = await supabase.from('entities').select('*').order('name');
    if (error) throw error;
    return (data || []).map(row => processUrlsForDisplay(toCamelCase(row)));
  },

  getGroups: async (): Promise<OrganizationGroup[]> => {
    const { data, error } = await supabase.from('organization_groups').select('*').order('name');
    if (error) throw error;
    return (data || []).map(row => processUrlsForDisplay(toCamelCase(row)));
  },

  submitOnboarding: async (data: OnboardingData) => {
    // Was this submission previously rejected? (→ "resubmitted" alert instead of "new")
    let wasRejected = false;
    if (data.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(data.id))) {
      try {
        const { data: prev } = await supabase
          .from('onboarding_submissions').select('status, rejected_at').eq('id', data.id).maybeSingle();
        wasRejected = !!prev && (prev.status === 'rejected' || !!prev.rejected_at);
      } catch { /* offline: treat as new */ }
    }

    const { draftId } = await api._saveSubmission(data, false);

    // Alert HR Onboarding of this site's company (non-blocking)
    {
      const candidate = `${getFullName(data.personal)}`.trim() || 'New employee';
      const designation = (data.organization as any)?.designation || '';
      const site = data.organization?.organizationName || '';
      const details = [designation, site].filter(Boolean).join(', ');
      const title = wasRejected ? '🔁 Onboarding resubmitted' : '🆕 New onboarding submitted';
      const message = wasRejected
        ? `${candidate}${details ? ` (${details})` : ''} was corrected and resubmitted — please re-verify documents.`
        : `New enrollment: ${candidate}${details ? ` (${details})` : ''} — please verify documents.`;
      api.notifyOnboardingHr(draftId, wasRejected ? 'resubmitted' : 'submitted', title, message);
    }
    let submittedData: OnboardingData | null = null;
    try {
      submittedData = await api.getOnboardingDataById(draftId);
    } catch (getErr) {
      console.warn('[API] Could not fetch submitted onboarding from remote:', getErr);
    }
    if (!submittedData) {
      // Offline fallback: construct submittedData from local data
      submittedData = {
        ...data,
        id: draftId,
        status: 'pending',
        pending: true,
      } as any;
    }
    
    // Trigger rule-based notification (non-blocking, won't crash offline flow)
    try {
      const { data: authData } = await supabase.auth.getUser();
      const currentUser = authData?.user;
      if (currentUser) {
        dispatchNotificationFromRules('onboarding_submitted', {
          actorName: getFullName(data.personal),
          actionText: 'has submitted a new enrollment',
          locString: '',
          actor: { id: currentUser.id, name: currentUser.email || 'Admin', role: 'admin' }
        }).catch(notifErr => console.warn('[API] Background notification error:', notifErr));
      }
    } catch (authErr) {
      console.warn('[API] getUser for notification ignored in offline mode:', authErr);
    }
    
    return submittedData;
  },

  updateOnboarding: async (data: OnboardingData) => {
    const { draftId } = await api._saveSubmission(data, data.status === 'draft');
    let updatedData: OnboardingData | null = null;
    try {
      updatedData = await api.getOnboardingDataById(draftId);
    } catch (getErr) {
      console.warn('[API] Could not fetch updated onboarding from remote:', getErr);
    }
    if (!updatedData) {
      updatedData = {
        ...data,
        id: draftId,
      };
    }
    return updatedData;
  },

  verifySubmission: async (id: string, mode: 'auto' | 'manual' = 'manual'): Promise<void> => {
    const { data: { user } } = await supabase.auth.getUser();
    const verifierName = mode === 'auto' 
      ? 'Paradigm AI Agent' 
      : (await resolveActorName(user));
    const verifierPhoto = mode === 'auto'
      ? null
      : ((user as any)?.user_metadata?.avatar_url || (user as any)?.user_metadata?.picture || null);

    // Candidate self-onboarding submissions must be verified through the HRM API, which also creates
    // the employee login, links the candidate and sends the welcome email. Never auto-verify them.
    const { data: sourceRow } = await supabase
      .from('onboarding_submissions')
      .select('source, candidate_id, address')
      .eq('id', id)
      .maybeSingle();
    // Present address outside Aadhaar needs a proof and a field officer's confirmation first.
    const addressBlocker = presentAddressBlocker((sourceRow as any)?.address);
    if (addressBlocker) throw new Error(`Cannot verify yet: ${addressBlocker}`);
    const isCandidateSelfService = sourceRow?.source === 'candidate_self_service' && !!sourceRow?.candidate_id;
    if (isCandidateSelfService) {
      if (mode === 'auto') {
        throw new Error('Candidate self-onboarding submissions must be verified manually by HR.');
      }
      await hrmApi.verifyOnboarding(id);
    } else {
      // Core status update — always required
      const { error } = await supabase.from('onboarding_submissions').update({ 
        status: 'verified', 
        portal_sync_status: 'pending_sync',
      }).eq('id', id);
      if (error) throw error;

      // Tracking columns — optional, only work if columns exist in DB
      supabase.from('onboarding_submissions').update({ 
        verified_by: verifierName,
        verified_by_photo: verifierPhoto,
        verified_at: new Date().toISOString(),
        verification_mode: mode
      }).eq('id', id).then(({ error: trackErr }) => {
        if (trackErr) console.warn('[verifySubmission] Tracking columns not yet in DB. Run the SQL migration:', trackErr.message);
      });
    }
    
    // Trigger notification to HR team + Reporting Manager
    const submission = await api.getOnboardingDataById(id);
    if (submission && user) {
        const candidateName = `${getFullName(submission.personal)}`.trim() || 'Candidate';
        const employeeId = (submission.personal as any)?.employeeId || id.slice(0, 8);
        const siteName = submission.organizationName || (submission.organization as any)?.organizationName || '';
        const designation = (submission.organization as any)?.designation || '';
        const reportingManagerName = (submission.organization as any)?.reportingManager || '';

        // 1. Dispatch rule-based notification (reaches HR/admin via notification_rules table)
        dispatchNotificationFromRules('onboarding_verified', {
            actorName: candidateName,
            actionText: `onboarding verified by ${mode === 'auto' ? 'AI Agent' : verifierName}. Acknowledge to start FCU.`,
            locString: siteName ? ` at ${siteName}` : '',
            title: `✅ Onboarding Verified: ${candidateName}`,
            link: '/verification/dashboard',
            severity: 'Medium',
            actor: { id: user.id, name: verifierName, role: 'admin' },
            metadata: {
                submissionId: id,
                candidateName,
                employeeId,
                siteName,
                designation,
                verificationMode: mode,
                isOnboardingApproval: true
            }
        });

        // 2. Send direct notification to all HR/HR Ops users
        try {
            const { data: hrUsers } = await supabase.from('users').select('id').in('role_id', ['hr', 'hr_ops']);
            if (hrUsers && hrUsers.length > 0) {
                const hrMessage = `✅ Onboarding VERIFIED: ${candidateName} (${employeeId}) at ${siteName} — All documents verified by ${mode === 'auto' ? 'AI Agent' : verifierName}. Acknowledge to proceed with FCU.`;
                const hrNotifications = hrUsers
                    .filter(u => u.id !== user.id)
                    .map(u => ({
                        user_id: u.id,
                        message: hrMessage,
                        type: 'approval_request',
                        link_to: '/verification/dashboard',
                        severity: 'Medium',
                        metadata: {
                            submissionId: id,
                            candidateName,
                            employeeId,
                            siteName,
                            designation,
                            verificationMode: mode,
                            isOnboardingApproval: true,
                            employeeName: verifierName,
                            employeePhoto: verifierPhoto
                        }
                    }));
                if (hrNotifications.length > 0) {
                    await supabase.from('notifications').insert(hrNotifications);
                }
            }
        } catch (hrErr) {
            console.warn('[verifySubmission] HR notification dispatch error:', hrErr);
        }

        // 3. Send notification to the Reporting Manager (by name lookup)
        if (reportingManagerName) {
            try {
                const { data: managers } = await supabase.from('users').select('id').ilike('name', reportingManagerName);
                if (managers && managers.length > 0) {
                    const mgr = managers[0];
                    if (mgr.id !== user.id) {
                        const mgrMessage = `✅ Onboarding VERIFIED: ${candidateName} (${employeeId}) assigned under you at ${siteName} — Documents verified by ${mode === 'auto' ? 'AI Agent' : verifierName}.`;
                        await supabase.from('notifications').insert({
                            user_id: mgr.id,
                            message: mgrMessage,
                            type: 'approval_request',
                            link_to: '/verification/dashboard',
                            severity: 'Medium',
                            metadata: {
                                submissionId: id,
                                candidateName,
                                employeeId,
                                siteName,
                                designation,
                                verificationMode: mode,
                                isOnboardingApproval: true,
                                employeeName: verifierName,
                                employeePhoto: verifierPhoto
                            }
                        });
                    }
                }
            } catch (mgrErr) {
                console.warn('[verifySubmission] Reporting manager notification error:', mgrErr);
            }
        }
    }
  },

  requestChanges: async (id: string, reason: string): Promise<void> => {
    const { data: { user } } = await supabase.auth.getUser();
    const verifierName = (await resolveActorName(user));
    const rejectedAt = new Date().toISOString();

    if (typeof window !== 'undefined') {
      localStorage.setItem('pifs_rejection_reason_' + id, reason);
      localStorage.setItem('pifs_rejected_by_' + id, verifierName);
      localStorage.setItem('pifs_rejected_at_' + id, rejectedAt);
    }

    // 1. Retrieve current submission to get personal JSON and notify
    const submission = await api.getOnboardingDataById(id);
    const currentPersonal = submission?.personal || {};
    const updatedPersonal = {
      ...currentPersonal,
      rejectionReason: reason,
      rejection_reason: reason,
      rejectedBy: verifierName,
      rejectedAt: rejectedAt
    };

    // 2. Update Core status + personal JSON (guaranteed in Supabase DB)
    const { error } = await supabase.from('onboarding_submissions').update({ 
      status: 'rejected',
      personal: updatedPersonal
    }).eq('id', id);
    if (error) throw error;

    // 3. Update Rejection Metadata in DB if separate columns exist
    supabase.from('onboarding_submissions').update({
      rejection_reason: reason,
      rejected_by: verifierName,
      rejected_at: rejectedAt,
      updated_at: rejectedAt
    }).eq('id', id).then(({ error: trackErr }) => {
      if (trackErr) console.warn('[requestChanges] Rejection tracking columns warning:', trackErr.message);
    });
    
    // 4. Retrieve submission details to notify the person who filled the form
    const candidateName = submission ? `${getFullName(submission.personal)}`.trim() : 'Candidate';
    const employeeId = submission?.personal?.employeeId || id;
    const siteName = submission?.organizationName || submission?.organization?.organizationName || '';

    // 4. Alert the submitter / field officer who filled the form
    const targetUserId = (submission as any)?.createdBy || (submission as any)?.created_by || (submission as any)?.submittedBy || (submission as any)?.submitted_by || (submission as any)?.userId || (submission as any)?.user_id;

    const alertMessage = `⚠️ Onboarding REJECTED: ${candidateName} (${employeeId}) was rejected by ${verifierName}. Reason: ${reason}`;
    const formLink = `/onboarding/add/personal?id=${id}`;

    try {
      if (targetUserId) {
        await api.createNotification({
          userId: targetUserId,
          message: alertMessage,
          type: 'warning',
          linkTo: formLink
        });
      }

      // Broadcast alert so field staff & HR are notified in real-time
      await api.createNotification({
        userId: 'ALL_USERS_BROADCAST',
        message: alertMessage,
        type: 'warning',
        linkTo: formLink
      });
    } catch (notifErr) {
      console.warn('[API] Rejection notification broadcast error:', notifErr);
    }

    // 5. Trigger rule-based notification
    if (submission && user) {
        dispatchNotificationFromRules('onboarding_rejected', {
            actorName: `Enrollment for ${candidateName}`,
            actionText: `has been rejected (${reason})`,
            locString: siteName,
            actor: { id: user.id, name: verifierName, role: 'admin' }
        });
    }
  },

  deleteOnboardingSubmission: async (id: string): Promise<void> => {
    try {
      const db = await getDb();
      await db.delete('outbox', id).catch(() => {});
      await deleteOnboardingSubmissionFromCache(id).catch(() => {});
      await offlineDb.removeCache(`onboarding_${id}`).catch(() => {});
    } catch (e) {
      console.warn('[API] Offline cleanup on delete error:', e);
    }
    const status = await Network.getStatus();
    if (status.connected) {
      const { error } = await supabase.from('onboarding_submissions').delete().eq('id', id);
      if (error && error.code !== 'PGRST116') throw error;
    }
  },

  /**
   * Find earlier onboarding records for the same person (matched on Aadhaar, PAN
   * or mobile). Used to warn the enroller before a duplicate record is created.
   * Returns [] when offline or on any error — the check is advisory only.
   */
  findExistingOnboardings: async (params: {
    aadhaarNumber?: string | null;
    panNumber?: string | null;
    mobile?: string | null;
    excludeIds?: (string | null | undefined)[];
  }): Promise<ExistingOnboardingMatch[]> => {
    const aadhaar = String(params.aadhaarNumber || '').replace(/\D/g, '');
    const pan = String(params.panNumber || '').trim().toUpperCase();
    const mobile = String(params.mobile || '').replace(/\D/g, '').slice(-10);

    const filters: string[] = [];
    if (/^\d{12}$/.test(aadhaar)) {
      filters.push(`personal->>aadhaar_number.eq.${aadhaar}`);
      // Older records may hold the Aadhaar only as the ID-proof number.
      filters.push(`personal->>id_proof_number.eq.${aadhaar}`);
    }
    if (/^[A-Z]{5}\d{4}[A-Z]$/.test(pan)) filters.push(`personal->>pan_number.eq.${pan}`);
    if (/^\d{10}$/.test(mobile)) filters.push(`personal->>mobile.eq.${mobile}`);
    if (filters.length === 0) return [];

    try {
      const net = await Network.getStatus();
      if (!net.connected) return [];
      const { data, error } = await supabase
        .from('onboarding_submissions')
        .select('*')
        .or(filters.join(','))
        .order('created_at', { ascending: false })
        .limit(10);
      if (error) throw error;

      const exclude = new Set((params.excludeIds || []).filter(Boolean) as string[]);
      return (data || [])
        .filter((row: any) => !exclude.has(row.id))
        .map((row: any): ExistingOnboardingMatch => {
          const p = row.personal || {};
          const matchedOn: ExistingOnboardingMatch['matchedOn'] = [];
          if (aadhaar && [p.aadhaar_number, p.id_proof_number].some(v => String(v || '').replace(/\D/g, '') === aadhaar)) matchedOn.push('aadhaar');
          if (pan && String(p.pan_number || '').toUpperCase() === pan) matchedOn.push('pan');
          if (mobile && String(p.mobile || '').replace(/\D/g, '').slice(-10) === mobile) matchedOn.push('mobile');
          return {
            id: row.id,
            status: row.status,
            employeeId: row.employee_id || p.employee_id || null,
            name: getFullName({ firstName: p.first_name, middleName: p.middle_name, lastName: p.last_name } as any).trim() || 'Unnamed',
            mobile: p.mobile || null,
            organizationName: row.organization_name || row.organization?.organization_name || null,
            designation: row.organization?.designation || null,
            joiningDate: row.organization?.joining_date || null,
            enrollmentDate: row.enrollment_date || null,
            updatedAt: row.updated_at || row.created_at || null,
            matchedOn,
            rejoinOfSubmissionId: p.rejoin_of_submission_id || null,
          };
        });
    } catch (err) {
      console.warn('[API] findExistingOnboardings failed (non-blocking):', err);
      return [];
    }
  },

  /** Acknowledge a verified onboarding submission and start FCU process */
  acknowledgeOnboardingVerification: async (id: string): Promise<void> => {
    const { data: { user } } = await supabase.auth.getUser();
    const acknowledgerName = await resolveActorName(user);
    
    // Soft-write FCU columns (works even before migration)
    supabase.from('onboarding_submissions').update({
      fcu_status: 'pending',
      fcu_acknowledged_by: acknowledgerName,
      fcu_acknowledged_at: new Date().toISOString()
    }).eq('id', id).then(({ error: fcuErr }) => {
      if (fcuErr) console.warn('[acknowledgeOnboarding] FCU columns not yet in DB:', fcuErr.message);
    });
  },

  /** Update FCU verification status */
  updateFcuStatus: async (id: string, fcuStatus: 'verified' | 'failed', notes?: string): Promise<void> => {
    const { data: { user } } = await supabase.auth.getUser();
    const verifierName = await resolveActorName(user);
    
    supabase.from('onboarding_submissions').update({
      fcu_status: fcuStatus,
      fcu_verified_by: verifierName,
      fcu_verified_at: new Date().toISOString(),
      fcu_notes: notes || null
    }).eq('id', id).then(({ error: fcuErr }) => {
      if (fcuErr) console.warn('[updateFcuStatus] FCU columns not yet in DB:', fcuErr.message);
    });

    // Notify HR team about FCU completion
    const submission = await api.getOnboardingDataById(id);
    if (submission && user) {
      const candidateName = `${getFullName(submission.personal)}`.trim() || 'Candidate';
      const siteName = submission.organizationName || (submission.organization as any)?.organizationName || '';
      const statusIcon = fcuStatus === 'verified' ? '✅' : '❌';

      // HR Onboarding of the company + whoever verified the documents
      api.notifyOnboardingHr(
        id,
        'fcu_result',
        `${statusIcon} FCU ${fcuStatus === 'verified' ? 'passed' : 'FAILED'}: ${candidateName}`,
        `Field check ${fcuStatus === 'verified' ? 'passed' : 'FAILED'} for ${candidateName}${siteName ? ` at ${siteName}` : ''}${notes ? ` — ${notes}` : ''}.`,
        fcuStatus === 'failed' ? 'High' : 'Low'
      );
      
      dispatchNotificationFromRules('onboarding_fcu_complete', {
        actorName: candidateName,
        actionText: `FCU ${fcuStatus === 'verified' ? 'verification passed' : 'verification FAILED'}${notes ? ': ' + notes : ''}`,
        locString: siteName ? ` at ${siteName}` : '',
        title: `${statusIcon} FCU ${fcuStatus === 'verified' ? 'Verified' : 'Failed'}: ${candidateName}`,
        link: '/verification/dashboard',
        severity: fcuStatus === 'failed' ? 'High' : 'Low',
        actor: { id: user.id, name: verifierName, role: 'admin' },
        metadata: {
          submissionId: id,
          candidateName,
          siteName,
          fcuStatus,
          fcuNotes: notes
        }
      });
    }
  },

  /** Get verified submissions pending acknowledgment (for NotificationPanel) */
  /**
   * Alert the HR Onboarding users of the submission's company (in-app + push).
   * Recipients are resolved server-side (20261127180000_hr_onboarding_alerts).
   * Never throws: alerts must not block submit / FCU.
   */
  notifyOnboardingHr: async (
    submissionId: string,
    event: 'submitted' | 'resubmitted' | 'fcu_result',
    title: string,
    message: string,
    severity: 'Low' | 'Medium' | 'High' = 'Medium'
  ): Promise<void> => {
    try {
      const { data: recipients, error } = await supabase.rpc('notify_onboarding_hr', {
        p_submission_id: submissionId,
        p_event: event,
        p_message: message,
        p_severity: severity,
      });
      if (error) {
        console.warn('[notifyOnboardingHr] RPC failed (migration applied?):', error.message);
        return;
      }
      const userIds = (recipients as string[] | null) || [];
      if (userIds.length > 0) {
        supabase.functions.invoke('send-notification', {
          body: { userIds, title, message, data: { link: '/verification/dashboard', submissionId } },
        }).catch(err => console.warn('[notifyOnboardingHr] push failed:', err));
      }
    } catch (err) {
      console.warn('[notifyOnboardingHr] failed:', err);
    }
  },

  /** Submissions awaiting verification for an HR Onboarding user's company (admins: all). */
  getMyOnboardingQueue: async (asUserId?: string): Promise<OnboardingData[]> => {
    const { data, error } = await supabase.rpc('get_my_onboarding_queue', { p_as_user: asUserId ?? null });
    if (error) {
      if ((error as any).code !== 'PGRST202') console.warn('[getMyOnboardingQueue]', error.message);
      return [];
    }
    return (data || []).map((d: any) => toCamelCase(d));
  },

  getVerifiedOnboardingForApproval: async (asUserId?: string): Promise<any[]> => {
    // Scoped server-side: admin, the employee's reporting manager, and the
    // site's ops manager / site manager / HR (20261127160000_onboarding_approval_visibility).
    // asUserId = the user shown in the app; the DB only honours it for a real admin
    // session (impersonation), otherwise it always uses the caller's own view.
    let { data: scoped, error: rpcError } = await supabase.rpc('get_my_onboarding_approvals', { p_as_user: asUserId ?? null });
    if (rpcError && (rpcError as any).code === 'PGRST202') {
      // 20261127170000 not applied yet: older zero-arg version
      ({ data: scoped, error: rpcError } = await supabase.rpc('get_my_onboarding_approvals'));
    }
    if (!rpcError) {
      return (scoped || []).map((d: any) => toCamelCase(d));
    }
    // Function not deployed yet -> fall back to the previous (unscoped) query
    if (!['PGRST202', '42883'].includes((rpcError as any).code)) {
      console.warn('[getVerifiedOnboardingForApproval] RPC error:', rpcError.message);
      return [];
    }
    console.warn('[getVerifiedOnboardingForApproval] get_my_onboarding_approvals not deployed; using unscoped query');
    const { data, error } = await supabase
      .from('onboarding_submissions')
      .select('*')
      .eq('status', 'verified');
    if (error) {
      console.warn('[getVerifiedOnboardingForApproval] Error:', error.message);
      return [];
    }
    // Filter client-side: only those without fcu_status OR fcu_status is null
    return (data || [])
      .map((d: any) => toCamelCase(d))
      .filter((s: any) => !s.fcuStatus && !s.fcu_status);
  },

  syncPortals: async (id: string): Promise<OnboardingData> => {
    // 1. Attempt edge function if deployed
    try {
      const { data, error } = await supabase.functions.invoke('sync-portals', { body: { submissionId: id } });
      if (!error && data) {
        return toCamelCase(data);
      }
    } catch (e) {
      console.warn('[syncPortals] Edge function failed or unavailable, falling back to direct DB sync:', e);
    }

    // 2. Direct Supabase DB update fallback
    const { error: updateErr } = await supabase
      .from('onboarding_submissions')
      .update({
        portal_sync_status: 'synced',
        status: 'verified'
      })
      .eq('id', id);

    if (updateErr) {
      console.error('[syncPortals] Direct DB update failed:', updateErr);
      throw updateErr;
    }

    // Return the updated record
    const updated = await api.getOnboardingDataById(id);
    if (!updated) {
      throw new Error('Unable to retrieve updated submission after sync');
    }
    return updated;
  },

  deleteFile: async (filePath: string): Promise<void> => {
    // Ensure the default bucket exists before removal
    await api.ensureBucket(ONBOARDING_DOCS_BUCKET);
    const { error } = await supabase.storage.from(ONBOARDING_DOCS_BUCKET).remove([filePath]);
    if (error) throw error;
  },

  /**
   * Upload a single file to Supabase Storage.  The default bucket is
   * `ONBOARDING_DOCS_BUCKET`, but a different bucket can be specified if
   * necessary (for example when uploading attachments for tasks or support
   * tickets).  After uploading the file, the public URL is returned along
   * with the storage path.  This helper will also create an entry in
   * the `user_documents` table recording the upload, allowing CRUD
   * operations on uploaded documents through the database.  The
   * `submissionId` and `docName` parameters are optional; when provided
   * they are stored in the user_documents table for additional context.
   *
   * @param file     The File object to upload
   * @param bucket   The storage bucket to upload to
   * @param submissionId (optional) ID of the related onboarding submission
   * @param docName  (optional) descriptive name of the document (e.g. 'idProofFront')
   */
  ensureBucket: async (bucket: string): Promise<void> => {
    // In client/browser environments, or if we do not have administrative permissions,
    // we should NOT attempt to list, create, or update storage buckets. Trying to do so
    // violates Row-Level Security (RLS) policies. Buckets are pre-created during database setup/migrations.
    if (typeof window !== 'undefined') {
      return;
    }
    const serviceRoleKey = typeof process !== 'undefined' && process.env
      ? process.env.SUPABASE_SERVICE_ROLE_KEY
      : undefined;
    if (!serviceRoleKey) {
      return;
    }

    // [SECURITY FIX H2 + M3] Define allowed MIME types and size limits.
    // Only branding buckets (logo, background) should be public.
    const ALLOWED_MIME_TYPES = [
      'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml',
      'application/pdf',
      'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/plain', 'text/csv',
      'application/xml', 'text/xml'
    ];
    const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
    // onboarding-documents is PRIVATE (docs/private-documents/DESIGN.md) — never (re)publicize it here.
    const PUBLIC_BUCKETS = [LOGO_BUCKET, BACKGROUND_BUCKET, AVATAR_BUCKET];
    const isPublicBucket = PUBLIC_BUCKETS.includes(bucket);

    try {
      const { data: buckets } = await supabase.storage.listBuckets();
      const existing = buckets?.find(b => b.name === bucket);
      if (!existing) {
        console.log(`Bucket "${bucket}" not found, creating (public=${isPublicBucket})...`);
        const { error } = await supabase.storage.createBucket(bucket, {
          public: isPublicBucket,
          allowedMimeTypes: ALLOWED_MIME_TYPES,
          fileSizeLimit: MAX_FILE_SIZE
        });
        if (error) {
          console.error(`Failed to create bucket "${bucket}":`, error);
        } else {
          console.log(`Bucket "${bucket}" created successfully.`);
        }
      } else if (!existing.public && isPublicBucket) {
        // Only make public if it's a branding/avatar bucket
        console.log(`Bucket "${bucket}" exists but is private, updating to public...`);
        const { error } = await supabase.storage.updateBucket(bucket, { public: true });
        if (error) {
          console.error(`Failed to update bucket "${bucket}" to public:`, error);
        } else {
          console.log(`Bucket "${bucket}" is now public.`);
        }
      }
    } catch (e) {
      console.error('Error in ensureBucket:', e);
    }
  },

  uploadDocument: async (
    rawFile: File,
    bucket: string = ONBOARDING_DOCS_BUCKET,
    submissionId?: string,
    docName?: string,
    purpose?: UploadPurpose
  ): Promise<{ url: string; path: string; }> => {
    let file = rawFile;
    if (file.type.startsWith('image/')) {
      try {
        file = await compressImageFile(file, CLIENT_COMPRESSION_PRESETS.DOCUMENT);
      } catch (err) {
        console.warn('uploadDocument compression fallback:', err);
      }
    }

    const { data: { session } } = await supabase.auth.getSession();
    const userId = session?.user?.id || 'anonymous_user';
    const timestamp = Date.now();
    const sanitizedFileName = file.name.replace(/\s+/g, '_').toLowerCase();
    // With a purpose the path is classified for authorization (DESIGN §5); legacy
    // callers keep `${uid}/documents/…` (unclassified → operational unless indexed).
    const filePath = `${userId}/${purpose || 'documents'}/${timestamp}/${sanitizedFileName}`;
    
    // Ensure the destination bucket exists
    await api.ensureBucket(bucket);
    const { error: uploadError } = await supabase.storage.from(bucket).upload(filePath, file);
    if (uploadError) throw uploadError;
    const { data } = supabase.storage.from(bucket).getPublicUrl(filePath);
    if (!data.publicUrl) throw new Error('Could not get public URL for uploaded file.');

    // Record the uploaded document in the user_documents table.  Use a try/catch
    // so that even if this insert fails, the upload will still succeed.
    try {
      await supabase.from('user_documents').insert({
        user_id: userId,
        submission_id: submissionId || null,
        name: docName || file.name,
        bucket,
        path: filePath,
        file_type: file.type,
        file_size: file.size,
      });
    } catch (e) {
      console.error('Failed to insert user_documents record:', e);
    }
    // Canonical (token-free) URL — safe to persist; display code calls getProxyUrl().
    return { url: toCanonicalStorageUrl(data.publicUrl), path: filePath };
  },

  deleteFileFromStorage: async (url: string): Promise<void> => {
    if (!url || typeof url !== 'string') return;
    try {
        let bucket = '';
        let path = '';

        // Strip query/fragment first (proxied URLs carry `?ft=<token>`, signed URLs `?token=`)
        const cleanUrl = url.split('#')[0].split('?')[0];
        const storageMatch = cleanUrl.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/(.+)$/);
        if (storageMatch) {
            const parts = storageMatch[1].split('/');
            bucket = parts[0];
            path = parts.slice(1).join('/');
        } else if (cleanUrl.includes('/api/view-file/')) {
            // Handle proxied URLs
            const afterProxy = cleanUrl.split('/api/view-file/')[1];
            const parts = afterProxy.split('/');
            bucket = parts[0];
            path = parts.slice(1).join('/');
        }

        if (bucket && path) {
            console.log(`[API] Deleting file from storage: bucket=${bucket}, path=${path}`);
            const decodedPath = decodeURIComponent(path);
            const { error } = await supabase.storage.from(bucket).remove([decodedPath]);
            if (error) throw error;

            // Also remove from user_documents table if it exists there
            await supabase.from('user_documents').delete().eq('path', decodedPath);
        }
    } catch (e) {
        console.error('[API] Failed to delete file from storage:', e);
        throw e;
    }
  },

  bulkUpdateUserLeaves: async (updates: any[]): Promise<void> => {
    // Use individual updates to avoid not-null constraint errors on other columns
    for (const update of updates) {
      const { error } = await supabase
        .from('users')
        .update(toSnakeCase(update))
        .eq('id', update.id);
      if (error) throw error;
    }
  },


  // --- Users & Orgs ---
  getUsers: async (filter?: { page?: number, pageSize?: number, search?: string, sortBy?: string, sortAscending?: boolean, fetchAll?: boolean }): Promise<any> => {
    const status = await Network.getStatus();
    if (!status.connected) {
        const cached = await offlineDb.getCache(filter?.fetchAll ? 'users_all' : 'users') || [];
        if (filter?.page !== undefined && filter?.pageSize !== undefined) {
            return { data: cached, total: cached.length };
        }
        return cached;
    }

    const isPaginated = filter?.page !== undefined && filter?.pageSize !== undefined;

    if (filter?.fetchAll || !isPaginated) {
      let allData: any[] = [];
      let page = 1;
      const pageSize = 1000;
      let hasMore = true;

      try {
        while (hasMore) {
          let query = supabase
            .from('users')
            .select('*, role:roles(display_name)')
            .range((page - 1) * pageSize, page * pageSize - 1);

          if (filter?.search) {
            query = query.or(`name.ilike.%${filter.search}%,email.ilike.%${filter.search}%`);
          }
          query = query.order(filter?.sortBy || 'created_at', { ascending: filter?.sortAscending ?? false });

          const { data, error } = await query;
          if (error) throw error;
          if (!data || data.length === 0) {
            hasMore = false;
          } else {
            allData = [...allData, ...data];
            if (data.length < pageSize) {
              hasMore = false;
            } else {
              page++;
            }
          }
        }
      } catch (err) {
        console.warn('[API] getUsers extended query failed, falling back to base paginated select:', err);
        let fallbackHasMore = true;
        let fallbackPage = 1;
        allData = [];
        try {
          while (fallbackHasMore) {
            let baseQuery = supabase
              .from('users')
              .select('*')
              .range((fallbackPage - 1) * pageSize, fallbackPage * pageSize - 1);
            if (filter?.search) {
              baseQuery = baseQuery.or(`name.ilike.%${filter.search}%,email.ilike.%${filter.search}%`);
            }
            baseQuery = baseQuery.order(filter?.sortBy || 'created_at', { ascending: filter?.sortAscending ?? false });
            const { data: baseData, error: baseErr } = await baseQuery;
            if (baseErr) throw baseErr;
            if (!baseData || baseData.length === 0) {
              fallbackHasMore = false;
            } else {
              allData = [...allData, ...baseData];
              if (baseData.length < pageSize) {
                fallbackHasMore = false;
              } else {
                fallbackPage++;
              }
            }
          }
        } catch (fErr) {
          console.error('[API] getUsers base fallback failed:', fErr);
        }
      }

      const formatted = allData.map(u => {
        const roleData = u.role;
        const rawRoleName = (Array.isArray(roleData) ? roleData[0]?.display_name : (roleData as any)?.display_name) || u.role_id || u.role;
        const roleName = typeof rawRoleName === 'string' ? rawRoleName.toLowerCase().replace(/\s+/g, '_') : rawRoleName;
        return toCamelCase({ ...u, role: roleName });
      });

      if (formatted.length > 0) {
        await offlineDb.setCache('users_all', formatted);
      } else {
        const cached = await offlineDb.getCache('users_all') || await offlineDb.getCache('users') || [];
        if (cached.length > 0) return cached.map(processUrlsForDisplay);
      }

      return formatted.map(processUrlsForDisplay);
    }

    const sortBy = filter?.sortBy || 'created_at';
    const sortAscending = filter?.sortAscending ?? (filter?.sortBy ? true : false);

    try {
      let query = supabase.from('users').select('*, role:roles(display_name)', { count: 'exact' });
      
      if (filter?.search) {
        query = query.or(`name.ilike.%${filter.search}%,email.ilike.%${filter.search}%`);
      }

      query = query.order(sortBy, { ascending: sortAscending });

      const from = (filter!.page! - 1) * filter!.pageSize!;
      const to = from + filter!.pageSize! - 1;
      query = query.range(from, to);
      
      const { data, count, error } = await query;
      if (error) throw error;
      
      const formattedData = (data || []).map(u => {
        const roleData = u.role;
        const rawRoleName = (Array.isArray(roleData) ? roleData[0]?.display_name : (roleData as any)?.display_name) || u.role_id || u.role;
        const roleName = typeof rawRoleName === 'string' ? rawRoleName.toLowerCase().replace(/\s+/g, '_') : rawRoleName;
        const camelUser = toCamelCase({ ...u, role: roleName });
        if (u.companies) {
          const compLocation = Array.isArray(u.companies) ? u.companies[0]?.location : u.companies?.location;
          if (compLocation) {
            camelUser.location = compLocation;
          }
        }
        return camelUser;
      });
      
      return { data: formattedData.map(processUrlsForDisplay), total: count || 0 };
    } catch (err) {
      console.warn('[API] getUsers extended query failed, falling back to base select:', err);
      try {
        let baseQuery = supabase.from('users').select('*', { count: 'exact' });
        if (filter?.search) {
          baseQuery = baseQuery.or(`name.ilike.%${filter.search}%,email.ilike.%${filter.search}%`);
        }
        baseQuery = baseQuery.order(sortBy, { ascending: sortAscending });
        const from = (filter!.page! - 1) * filter!.pageSize!;
        const to = from + filter!.pageSize! - 1;
        baseQuery = baseQuery.range(from, to);
        const { data: baseData, count: baseCount, error: baseErr } = await baseQuery;
        if (baseErr) throw baseErr;

        const formattedBase = (baseData || []).map(u => toCamelCase({
          ...u,
          role: u.role_id || u.role || 'staff'
        }));

        return { data: formattedBase.map(processUrlsForDisplay), total: baseCount || 0 };
      } catch (fallbackErr) {
        console.warn('[API] getUsers base fallback failed, falling back to cache:', fallbackErr);
        const cached = await offlineDb.getCache('users_all') || await offlineDb.getCache('users') || [];
        const from = (filter!.page! - 1) * filter!.pageSize!;
        const to = from + filter!.pageSize!;
        const slice = cached.slice(from, to);
        return { data: slice.map(processUrlsForDisplay), total: cached.length };
      }
    }
  },

  /**
   * Batch-checks 14-day activity for a list of users.
   *  - Attendance staff      -> 'active' / 'inactive' (punched in or on leave)
   *  - Non-attendance roles  -> 'app_active' / 'app_inactive' (logged in to the app,
   *    from user_devices.last_used_at). Directors, CXOs, management, admin, HR,
   *    finance don't punch, so attendance says nothing about them.
   *  - System accounts       -> 'unknown' (no dot)
   */
  getUsersActivityStatus: async (
    users: { id: string; role: string }[]
  ): Promise<Record<string, UserActivityStatus>> => {
    // Not people / not yet employees — no dot at all
    const NO_STATUS_ROLES = new Set(['kiosk', 'client_panel', 'gate_only', 'unverified']);
    // Office roles that never punch (in addition to isAttendanceExemptRole: directors, CXOs, management)
    const APP_LOGIN_ROLES = new Set(['admin', 'developer', 'super_admin', 'finance', 'hr']);

    const result: Record<string, UserActivityStatus> = {};
    const fieldUserIds: string[] = [];
    const appUserIds: string[] = [];

    for (const u of users) {
      const role = (u.role || '').toLowerCase();
      if (NO_STATUS_ROLES.has(role)) {
        result[u.id] = 'unknown';
      } else if (APP_LOGIN_ROLES.has(role) || isAttendanceExemptRole(role)) {
        appUserIds.push(u.id);
      } else {
        fieldUserIds.push(u.id);
      }
    }

    const since14d = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
    const todayStr = new Date().toISOString().split('T')[0];

    const CHUNK_SIZE = 30;
    const toChunks = (ids: string[]) => {
      const out: string[][] = [];
      for (let i = 0; i < ids.length; i += CHUNK_SIZE) out.push(ids.slice(i, i + CHUNK_SIZE));
      return out;
    };

    // Non-attendance roles: last app login within 14 days
    const appLookup = (async () => {
      if (appUserIds.length === 0) return;
      const loggedIn = new Set<string>();
      try {
        await Promise.all(toChunks(appUserIds).map(async (chunk) => {
          const { data, error } = await supabase
            .from('user_devices')
            .select('user_id')
            .in('user_id', chunk)
            .gte('last_used_at', since14d);
          if (error) throw error;
          (data || []).forEach((d: any) => loggedIn.add(d.user_id));
        }));
        for (const uid of appUserIds) result[uid] = loggedIn.has(uid) ? 'app_active' : 'app_inactive';
      } catch (err) {
        console.warn('[API] getUsersActivityStatus app-login lookup failed:', err);
        for (const uid of appUserIds) result[uid] = 'unknown';
      }
    })();

    if (fieldUserIds.length === 0) {
      await appLookup;
      return result;
    }

    const chunks = toChunks(fieldUserIds);

    const activeByPunch = new Set<string>();
    const activeByLeave = new Set<string>();

    try {
      await Promise.all(chunks.map(async (chunk) => {
        const [eventsRes, leavesRes] = await Promise.all([
          supabase
            .from('attendance_events')
            .select('user_id')
            .in('user_id', chunk)
            .gte('timestamp', since14d),
          supabase
            .from('leave_requests')
            .select('user_id')
            .in('user_id', chunk)
            .in('status', ['approved', 'pending'])
            .gte('end_date', since14d.split('T')[0])
            .lte('start_date', todayStr)
        ]);

        if (eventsRes.error) {
          console.warn('[API] getUsersActivityStatus events error:', eventsRes.error);
        } else if (eventsRes.data) {
          eventsRes.data.forEach((e: any) => activeByPunch.add(e.user_id));
        }

        if (leavesRes.error) {
          console.warn('[API] getUsersActivityStatus leaves error:', leavesRes.error);
        } else if (leavesRes.data) {
          leavesRes.data.forEach((l: any) => activeByLeave.add(l.user_id));
        }
      }));

      for (const uid of fieldUserIds) {
        result[uid] = (activeByPunch.has(uid) || activeByLeave.has(uid)) ? 'active' : 'inactive';
      }
    } catch (err) {
      console.error('[API] getUsersActivityStatus failed:', err);
      // On error, default all to unknown (graceful degradation)
      for (const uid of fieldUserIds) {
        result[uid] = 'unknown';
      }
    }

    await appLookup;
    return result;
  },
  /**
   * Returns a map of userId -> latest attendance_events timestamp within the past `days` days.
   */
  getUsersLastPunchMap: async (days = 90): Promise<Record<string, string>> => {
    const sinceIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const map: Record<string, string> = {};
    try {
      const { data, error } = await supabase
        .from('attendance_events')
        .select('user_id, timestamp')
        .gte('timestamp', sinceIso)
        .order('timestamp', { ascending: false });
      if (error) throw error;
      (data || []).forEach((row: any) => {
        if (row.user_id && row.timestamp && !map[row.user_id]) {
          map[row.user_id] = row.timestamp;
        }
      });
    } catch (err) {
      console.warn('[API] getUsersLastPunchMap failed:', err);
    }
    return map;
  },
  /**
   * Detects employees inactive for > 30 days (no attendance punch and not on leave)
   * and sends deduplicated Notification + Task reminders to HR Recruitment and HR Onboarding.
   */
  checkAndNotifyInactiveEmployees30d: async (): Promise<{ remindedCount: number }> => {
    const THROTTLE_KEY = 'paradigm_inactive_30d_check_at';
    if (typeof window !== 'undefined') {
      try {
        const lastRun = Number(localStorage.getItem(THROTTLE_KEY) || '0');
        if (lastRun && Date.now() - lastRun < 24 * 60 * 60 * 1000) {
          return { remindedCount: 0 };
        }
        localStorage.setItem(THROTTLE_KEY, String(Date.now()));
      } catch {
        // Ignore storage errors
      }
    }

    try {
      const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const todayStr = new Date().toISOString().split('T')[0];

      const [usersRes, eventsRes, leavesRes, existingTasksRes] = await Promise.all([
        supabase.from('users').select('id, name, email, role_id, status, is_blocked, left_date, created_at, joining_date'),
        supabase.from('attendance_events').select('user_id').gte('timestamp', since30d),
        supabase.from('leave_requests').select('user_id').in('status', ['approved', 'pending']).gte('end_date', since30d.split('T')[0]).lte('start_date', todayStr),
        supabase.from('tasks').select('name').ilike('name', 'Update Inactive Employee Record:%').neq('status', 'Done')
      ]);

      const allUsers: any[] = usersRes.data || [];
      if (allUsers.length === 0) return { remindedCount: 0 };

      const activePunchIds = new Set((eventsRes.data || []).map((e: any) => e.user_id));
      const activeLeaveIds = new Set((leavesRes.data || []).map((l: any) => l.user_id));
      const openTaskNames = new Set((existingTasksRes.data || []).map((t: any) => (t.name || '').toLowerCase()));

      const EXEMPT_ROLES = new Set(['kiosk', 'client_panel', 'gate_only', 'unverified', 'director', 'admin', 'super_admin', 'developer']);
      const cutoffMs = Date.now() - 30 * 24 * 60 * 60 * 1000;

      const inactive30d = allUsers.filter((u: any) => {
        const role = (u.role_id || '').toLowerCase();
        if (EXEMPT_ROLES.has(role) || role.includes('director')) return false;
        if (u.is_blocked || u.left_date) return false;
        const st = (u.status || '').toLowerCase();
        if (['left', 'inactive', 'terminated', 'resigned', 'relieved', 'exited', 'blocked'].includes(st)) return false;
        if (/\.left\./i.test(u.email || '')) return false;
        if (activePunchIds.has(u.id) || activeLeaveIds.has(u.id)) return false;

        const createdRef = u.joining_date || u.created_at;
        if (createdRef) {
          const ts = new Date(createdRef).getTime();
          if (!isNaN(ts) && ts > cutoffMs) return false; // Recently joined within 30 days
        }
        return !openTaskNames.has(`update inactive employee record: ${(u.name || '').toLowerCase()}`);
      });

      if (inactive30d.length === 0) return { remindedCount: 0 };

      const hrRecipients = allUsers.filter((u: any) => {
        const role = (u.role_id || '').toLowerCase();
        return ['hr_recruitment', 'hr_onboarding', 'hr_onboaring'].includes(role) && !u.is_blocked && !u.left_date;
      });
      if (hrRecipients.length === 0) return { remindedCount: 0 };

      const primaryHr = hrRecipients.find((u: any) => (u.role_id || '').toLowerCase() === 'hr_recruitment') || hrRecipients[0];
      const onboardingHr = hrRecipients.find((u: any) => ['hr_onboarding', 'hr_onboaring'].includes((u.role_id || '').toLowerCase()));
      const dueDate = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

      // Create tasks for up to 10 newly flagged employees per run
      const batch = inactive30d.slice(0, 10);
      await Promise.all(
        batch.map((emp: any) =>
          api.createTask({
            name: `Update Inactive Employee Record: ${emp.name}`,
            description: `${emp.name} (${emp.role_id || 'Staff'}) has had no attendance punch for more than 30 days. Please verify their employment status and update their record as Left / Resigned / Inactive in User Management.`,
            dueDate,
            priority: 'Medium',
            status: 'To Do',
            assignedToId: primaryHr.id,
            assignedToName: primaryHr.name,
          }).catch(() => {})
        )
      );

      // If onboarding HR is separate from primary HR, also assign/create a review task or notify all
      const summaryMsg =
        batch.length === 1
          ? `⚠️ ${batch[0].name} has been inactive for 30+ days. Please verify and update their record (Left / Resigned / Active) in User Management.`
          : `⚠️ ${inactive30d.length} employees have been inactive for 30+ days (including ${batch.slice(0, 3).map((e: any) => e.name).join(', ')}). Tasks have been created to update their records in User Management.`;

      await Promise.all(
        hrRecipients.map((hr: any) =>
          api.createNotification({
            userId: hr.id,
            type: 'warning',
            message: summaryMsg,
            linkTo: '/admin/users',
            metadata: {
              category: 'inactive_employee_30d',
              count: inactive30d.length,
              onboardingRecipientId: onboardingHr?.id,
            },
          }).catch(() => {})
        )
      );

      return { remindedCount: batch.length };
    } catch (err) {
      console.warn('[API] checkAndNotifyInactiveEmployees30d failed:', err);
      return { remindedCount: 0 };
    }
  },

  getUserHolidays: async (userId: string): Promise<UserHoliday[]> => {
    await ensureSupabaseAuthSession();

    const { data, error } = await supabase
      .from('user_holidays')
      .select('*')
      .eq('user_id', userId);
    if (error && error.code !== 'PGRST116') {
      // If table doesn't exist yet, we'll return empty array and log error
      console.warn("User holidays table might not exist:", error);
      return [];
    }
    return (data || []).map(toCamelCase);
  },

  getAllUserHolidays: async (filters?: { userIds?: string[], year?: number }): Promise<(UserHoliday & { userName?: string })[]> => {
    let query = supabase.from('user_holidays').select('*');
    
    if (filters?.userIds && filters.userIds.length > 0) {
      query = query.in('user_id', filters.userIds);
    }
    
    if (filters?.year) {
      query = query.eq('year', filters.year);
    }

    const { data, error } = await query;
    
    if (error) {
      console.warn("Error fetching user holidays:", error);
      return [];
    }

    return (data || []).map(toCamelCase);
  },

  saveUserHolidays: async (userId: string, holidays: { holidayName: string; holidayDate: string; year: number }[]): Promise<void> => {
    // Delete existing for the same year
    const year = holidays[0]?.year || new Date().getFullYear();
    await supabase.from('user_holidays').delete().eq('user_id', userId).eq('year', year);
    
    // Insert new ones
    if (holidays.length > 0) {
      const { error } = await supabase.from('user_holidays').insert(
        holidays.map(h => ({
          user_id: userId,
          holiday_name: h.holidayName,
          holiday_date: h.holidayDate,
          year: h.year
        }))
      );
      if (error) throw error;
    }
  },

  getUserById: async (id: string): Promise<User | null> => {
    const { data, error } = await supabase
      .from('users')
      .select('*, role_id, companies!users_society_id_fkey(location)')
      .eq('id', id)
      .single();
    if (error) return null;
    const camelUser = toCamelCase({ ...data, role: data.role_id });
    if (data.companies) {
      const compLocation = Array.isArray(data.companies) ? data.companies[0]?.location : data.companies?.location;
      if (compLocation) {
        camelUser.location = compLocation;
      }
    }
    return processUrlsForDisplay(camelUser);
  },
  getUsersWithManagers: async (): Promise<(User & { managerName?: string, manager2Name?: string, manager3Name?: string })[]> => {
    const { data: users, error } = await supabase
      .from('users')
      .select('*, companies!users_society_id_fkey(location)');
    if (error) throw error;
    const camelUsers = (users || []).map(u => {
      const camelUser = toCamelCase({ ...u, role: u.role_id });
      if (u.companies) {
        const compLocation = Array.isArray(u.companies) ? u.companies[0]?.location : u.companies?.location;
        if (compLocation) {
          camelUser.location = compLocation;
        }
      }
      return {
        ...camelUser,
        reportingManagerId: u.reporting_manager_id,
        reportingManager2Id: u.reporting_manager_2_id,
        reportingManager3Id: u.reporting_manager_3_id
      };
    });
    const userMap = new Map(camelUsers.map(u => [u.id, u.name]));
    return camelUsers.map(u => processUrlsForDisplay({
      ...u,
      managerName: u.reportingManagerId ? userMap.get(u.reportingManagerId) : undefined,
      manager2Name: u.reportingManager2Id ? userMap.get(u.reportingManager2Id) : undefined,
      manager3Name: u.reportingManager3Id ? userMap.get(u.reportingManager3Id) : undefined
    }));
  },
  /** role id -> department (roles.department), for grouping staff by department */
  getRoleDepartments: async (): Promise<Record<string, string | null>> => {
    const { data, error } = await supabase.from('roles').select('id, department');
    if (error || !data) return {};
    return Object.fromEntries(data.map((r: any) => [r.id, r.department ?? null]));
  },
  /** Staff whose role belongs to one of these departments (director responsibility areas) */
  getDepartmentStaff: async (departments: string[]): Promise<User[]> => {
    if (!departments?.length) return [];
    const { data: roles, error: rErr } = await supabase.from('roles').select('id').in('department', departments);
    if (rErr || !roles?.length) return [];
    const { data, error } = await supabase
      .from('users')
      .select('*, role:roles(display_name)')
      .in('role_id', roles.map((r: any) => r.id))
      .order('created_at', { ascending: false });
    if (error) {
      console.warn('[getDepartmentStaff] failed:', error.message);
      return [];
    }
    return (data || []).map((u: any) => {
      const roleData = u.role;
      const rawRoleName = (Array.isArray(roleData) ? roleData[0]?.display_name : roleData?.display_name) || u.role_id;
      const roleName = typeof rawRoleName === 'string' ? rawRoleName.toLowerCase().replace(/\s+/g, '_') : rawRoleName;
      return processUrlsForDisplay(toCamelCase({ ...u, role: roleName }));
    });
  },
  getTeamMembers: async (managerId: string): Promise<User[]> => {
    if (!managerId) return [];

    // Fast path (20261127200000_my_team_fast_load): the server walks the
    // L1/L2/L3 chain and we fetch only those users, not the whole table.
    const { data: idRows, error: idErr } = await rpcWithTimeout('get_team_member_ids', { p_manager_id: managerId });
    const ids: string[] = !idErr && Array.isArray(idRows)
      ? idRows.map((r: any) => (typeof r === 'string' ? r : r.get_team_member_ids ?? r.id)).filter(Boolean)
      : [];
    // Empty can also mean the server check refused this caller, so only trust a non-empty answer
    if (ids.length > 0) {
      const chunks: string[][] = [];
      for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
      const results = await Promise.all(chunks.map(chunk =>
        supabase.from('users').select('*, role:roles(display_name)').in('id', chunk).order('created_at', { ascending: false })
      ));
      if (results.every(r => !r.error)) {
        return results.flatMap(r => r.data || []).map((u: any) => {
          const roleData = u.role;
          const rawRoleName = (Array.isArray(roleData) ? roleData[0]?.display_name : roleData?.display_name) || u.role_id;
          const roleName = typeof rawRoleName === 'string' ? rawRoleName.toLowerCase().replace(/\s+/g, '_') : rawRoleName;
          return processUrlsForDisplay(toCamelCase({ ...u, role: roleName }));
        });
      }
    } else if (idErr && !['PGRST202', '42883'].includes((idErr as any).code)) {
      console.warn('[getTeamMembers] get_team_member_ids failed, using client fallback:', idErr.message);
    }

    // Fallback until the migration is applied: walk the whole users table
    const allUsers = await api.getUsers();
    const visited = new Set<string>([managerId]);
    const queue: string[] = [managerId];
    const team: User[] = [];

    while (queue.length > 0) {
      const currentMgrId = queue.shift()!;
      for (const u of allUsers) {
        if (visited.has(u.id)) continue;
        if (
          u.reportingManagerId === currentMgrId ||
          u.reportingManager2Id === currentMgrId ||
          u.reportingManager3Id === currentMgrId
        ) {
          visited.add(u.id);
          team.push(u);
          queue.push(u.id);
        }
      }
    }

    return team;
  },
  getLatestLocations: async (userIds: string[]): Promise<Record<string, { latitude: number; longitude: number; timestamp: string; locationName?: string }>> => {
    if (userIds.length === 0) return {};

    // Fast path (20261127200000_my_team_fast_load): one indexed lookup per user,
    // server-side, in a single round trip.
    {
      const { data, error } = await rpcWithTimeout('get_latest_locations', { p_user_ids: userIds });
      if (!error && Array.isArray(data)) {
        const latest: Record<string, any> = {};
        for (const row of data as any[]) {
          const att = row.attendance;
          const route = row.route;
          const attTs = att?.timestamp ? new Date(att.timestamp).getTime() : 0;
          const routeTs = route?.timestamp ? new Date(route.timestamp).getTime() : 0;
          const pick = route && routeTs > attTs ? route : att;
          if (pick) latest[row.user_id] = toCamelCase(pick);
        }
        return latest;
      }
      if (error && !['PGRST202', '42883'].includes((error as any).code)) {
        console.warn('[getLatestLocations] get_latest_locations failed, using client fallback:', error.message);
      }
    }

    // Fallback until the migration is applied: newest row per user, one
    // indexed (user_id, timestamp DESC) probe each. A single ordered query
    // across all users scanned the whole table (with per-row RLS) when they
    // had little history, taking 30-60s.
    const ATT_COLS = 'user_id, latitude, longitude, timestamp, location_name, device_name, source, battery_level, ip_address, network_type';
    const ROUTE_COLS = 'user_id, latitude, longitude, timestamp, device_name, source, battery_level, ip_address, network_type';
    const latest: Record<string, any> = {};
    const fetchOne = async (id: string) => {
      const [att, route] = await Promise.allSettled([
        supabase.from('attendance_events').select(ATT_COLS)
          .eq('user_id', id).order('timestamp', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('route_history').select(ROUTE_COLS)
          .eq('user_id', id).not('latitude', 'is', null).not('longitude', 'is', null)
          .order('timestamp', { ascending: false }).limit(1).maybeSingle(),
      ]);
      const a: any = att.status === 'fulfilled' ? att.value.data : null;
      const r: any = route.status === 'fulfilled' ? route.value.data : null;
      const aTs = a?.timestamp ? new Date(a.timestamp).getTime() : 0;
      const rTs = r?.timestamp ? new Date(r.timestamp).getTime() : 0;
      const pick = r && rTs > aTs ? r : a;
      if (pick) latest[id] = toCamelCase(pick);
    };
    // 10 users at a time so a large team doesn't flood the connection
    for (let i = 0; i < userIds.length; i += 10) {
      await Promise.all(userIds.slice(i, i + 10).map(fetchOne));
    }

    return latest;
  },
  getLocationHistory: async (userId: string, startTs: string, endTs: string): Promise<AttendanceEvent[]> => {
    return api.getAttendanceEvents(userId, startTs, endTs);
  },
  getFieldStaff: async (managerId?: string) => {
    let users = await api.getUsers();
    if (managerId) {
      users = users.filter((u: any) => 
        u.reportingManagerId === managerId || 
        u.reportingManager2Id === managerId || 
        u.reportingManager3Id === managerId
      );
    }
    return users.filter((u: any) => u.role === 'field_staff');
  },

  getTeamLocations: async (userIds: string[]): Promise<Record<string, { state: string; city: string }>> => {
    if (userIds.length === 0) return {};

    const normalize = (str: any) => {
      if (!str || typeof str !== 'string') return '';
      const trimmed = str.trim();
      if (!trimmed) return '';
      // Remove common suffixes like "State", "City", "Union Territory"
      const cleaned = trimmed.replace(/,\s*$/, '').replace(/\s+(State|Union\s+Territory|City)$/i, '');
      const n = cleaned.toLowerCase().split(/\s+/).map(word => 
        word.charAt(0).toUpperCase() + word.slice(1)
      ).join(' ');
      return CITY_NAME_MAP[n] || n;
    };

    const inferState = (city: string, text: string) => {
      const normalizedCity = normalize(city);
      if (normalizedCity && CITY_TO_STATE_MAP[normalizedCity]) return CITY_TO_STATE_MAP[normalizedCity];
      
      const lowerText = (text || '').toLowerCase();
      // 1. Scan for primary city names in text
      for (const [c, s] of Object.entries(CITY_TO_STATE_MAP)) {
        if (lowerText.includes(c.toLowerCase())) return s;
      }
      
      // 2. Scan for city aliases in text
      for (const [alt, norm] of Object.entries(CITY_NAME_MAP)) {
        if (lowerText.includes(alt.toLowerCase()) && CITY_TO_STATE_MAP[norm]) {
          return CITY_TO_STATE_MAP[norm];
        }
      }
      
      // 3. Scan for explicit state names in text
      for (const s of INDIAN_STATES) {
        if (lowerText.includes(s.toLowerCase())) return s;
      }
      return null;
    };

    const inferCity = (text: string) => {
      const lowerText = (text || '').toLowerCase();
      // Match primary city names first
      for (const c of Object.keys(CITY_TO_STATE_MAP)) {
        if (lowerText.includes(c.toLowerCase())) return c;
      }
      // Match city aliases
      for (const [alt, norm] of Object.entries(CITY_NAME_MAP)) {
        if (lowerText.includes(alt.toLowerCase())) return norm;
      }
      return null;
    };

    // 1. Fetch data in parallel
    const [subResults, userResults, orgResults] = await Promise.all([
      supabase.from('onboarding_submissions').select('user_id, address, status, created_user_id').in('user_id', userIds).neq('status', 'draft').not('address', 'is', null),
      supabase.from('users').select('id, organization_id, organization_name, home_address').in('id', userIds),
      supabase.from('organizations').select('id, address')
    ]);

    const locations: Record<string, { state: string; city: string }> = {};
    const orgMap = new Map((orgResults.data || []).map(o => [o.id, o.address]));
    const userToOrg = new Map((userResults.data || []).map(u => [u.id, u.organization_id]));
    const userToOrgName = new Map((userResults.data || []).map(u => [u.id, u.organization_name]));
    const userToHome = new Map((userResults.data || []).map(u => [u.id, u.home_address]));

    // 2. Primary: User's explicit home address, or Organization/Site address
    userIds.forEach(uid => {
      const userHome = userToHome.get(uid);
      const orgId = userToOrg.get(uid);
      const orgName = userToOrgName.get(uid);
      const orgAddr = orgId ? orgMap.get(orgId) : null;
      
      // If user has an explicit home address in their profile, use it as primary
      if (userHome && userHome.trim()) {
        const city = inferCity(userHome) || normalize(userHome);
        const state = inferState(city, userHome);
        if (state || city) {
          locations[uid] = { state: state || 'Other', city: city || 'Other' };
          return;
        }
      }

      // Fallback to Org / Site address
      const combinedText = `${orgName || ''} ${orgAddr || ''}`;
      if (combinedText.trim()) {
        const state = inferState('', combinedText);
        const city = inferCity(combinedText);
        if (state || city) {
          locations[uid] = { state: state || 'Other', city: city || 'Other' };
        }
      }
    });

    // 3. Fallback: Use completed candidate onboarding submission only if user has no home_address
    (subResults.data || []).forEach(sub => {
      if (!sub.user_id) return;
      // Do not overwrite authoritative profile address with candidate data
      if (locations[sub.user_id] && userToHome.get(sub.user_id)) return;
      // If candidate draft or self-created submission, skip
      if (sub.status === 'draft') return;

      const addr = sub.address as any;
      // Handle various address formats (nested vs flat)
      const stateRaw = addr?.present?.state || addr?.permanent?.state || addr?.state;
      const cityRaw = addr?.present?.city || addr?.permanent?.city || addr?.city;
      
      let state = normalize(normalizeStateName(stateRaw));
      let city = normalize(cityRaw);

      if (!state && city) {
        state = inferState(city, '');
      } else if (!state && !city && typeof addr === 'string') {
        // Handle case where address might be a raw string
        state = inferState('', addr);
        city = inferCity(addr);
      }

      if (state || city) {
        locations[sub.user_id] = { 
          state: state || 'Other', 
          city: city || 'Other'
        };
      }
    });

    return locations;
  },
  /**
   * Fetch users who should receive check‑in/out notifications.
   * Includes HR, operations managers, admins, developers and site managers.
   * This allows the app to notify the appropriate stakeholders when a
   * field staff checks in or out.
   */
  getNearbyUsers: async (currentUserId?: string): Promise<{ nearbyOnline: any[]; allUsers: any[] }> => {
    const allUsers = await api.getUsers();
    let availability: Record<string, boolean> = {};
    const latestLocationsMap: Record<string, { locationName: string }> = {};

    try {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      const end = new Date();
      const events = await api.getAllAttendanceEvents(start.toISOString(), end.toISOString());
      
      const latest: Record<string, { type: string; timestamp: string }> = {};
      
      events.forEach(evt => {
        const { userId, type, timestamp, locationName } = evt as any;
        if (!userId) return;
        if (!latest[userId] || new Date(timestamp) > new Date(latest[userId].timestamp)) {
          latest[userId] = { type: type.toLowerCase(), timestamp };
          if (locationName) {
            latestLocationsMap[userId] = { locationName };
          }
        }
      });

      availability = Object.fromEntries(Object.entries(latest).map(([userId, info]) => {
        const normalizedType = info.type.toLowerCase().replace(/[-_\s]/g, '');
        const isCheckIn = normalizedType === 'checkin' || normalizedType === 'punchin' || normalizedType === 'signin';
        return [userId, isCheckIn];
      }));
    } catch (e) {
      console.warn('Failed to compute user availability:', e);
    }

    // Map availability and locations onto users
    const usersWithAvailability = allUsers
      .map(u => ({ 
        ...u, 
        isAvailable: availability[u.id] ?? false,
        locationName: latestLocationsMap[u.id]?.locationName || ''
      }))
      .filter(u => u.id !== currentUserId);

    const onlineUsers = usersWithAvailability.filter(u => u.isAvailable);
    const currentUser = allUsers.find(u => u.id === currentUserId);
    const currentUserLocation = currentUser ? (latestLocationsMap[currentUser.id]?.locationName || '') : '';

    const nearbyOnline = onlineUsers.map(u => {
      const sameOrg = currentUser?.organizationId && u.organizationId === currentUser.organizationId;
      const sameLocation = currentUserLocation && u.locationName === currentUserLocation;
      
      // Multi-level team check
      const isTeamMember = currentUserId && (
        u.reportingManagerId === currentUserId || 
        u.reportingManager2Id === currentUserId || 
        u.reportingManager3Id === currentUserId
      );
      
      return { 
        ...u, 
        isNearby: sameLocation || sameOrg || isTeamMember,
        isTeamMember
      };
    }).sort((a, b) => {
      // Sort: Team members first, then same location, then same org, then alphabetical
      if (a.isTeamMember && !b.isTeamMember) return -1;
      if (!a.isTeamMember && b.isTeamMember) return 1;
      if (a.locationName === currentUserLocation && b.locationName !== currentUserLocation) return -1;
      if (a.locationName !== currentUserLocation && b.locationName === currentUserLocation) return 1;
      if (currentUser?.organizationId) {
        if (a.organizationId === currentUser.organizationId && b.organizationId !== currentUser.organizationId) return -1;
        if (a.organizationId !== currentUser.organizationId && b.organizationId === currentUser.organizationId) return 1;
      }
      return a.name.localeCompare(b.name);
    });

    return { 
      nearbyOnline: nearbyOnline.map(processUrlsForDisplay), 
      allUsers: usersWithAvailability.map(processUrlsForDisplay) 
    };
  },

  updateUser: async (id: string, updates: Partial<User>) => {
    const status = await Network.getStatus();
    if (!status.connected) {
        await offlineDb.addToOutbox({ table_name: 'users', action: 'UPDATE', payload: { id, updates } });
        const cached = await offlineDb.getCache('users') || [];
        await offlineDb.setCache('users', cached.map((u: any) => u.id === id ? { ...u, ...updates } : u));
        return { ...updates, id };
    }

    const { role, biometricId, organizationId, organizationName, societyId, societyName, locationId, companies, roles, organizations, entities, organizationGroups, location, isAvailable, isNearby, isTeamMember, companyLogoUrl, ...rest } = updates as any;
    const dbUpdates: any = toSnakeCase(rest);
    if (role) dbUpdates.role_id = role;
    if (biometricId !== undefined) dbUpdates.biometric_id = biometricId;
    if (organizationId !== undefined) dbUpdates.organization_id = organizationId;
    if (organizationName !== undefined) dbUpdates.organization_name = organizationName;
    if (societyId !== undefined) dbUpdates.society_id = societyId;
    if (societyName !== undefined) dbUpdates.society_name = societyName;
    if (locationId !== undefined) dbUpdates.location_id = locationId;
    delete dbUpdates.location; // Guard: 'location' is a virtual frontend property; database column is 'location_id'

    if ('photo_url' in dbUpdates) {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.user) throw new Error("User not authenticated for photo upload");
      const userId = session.user.id;

      const { data: currentUserData } = await supabase.from('users').select('photo_url').eq('id', id).single();
      const oldPhotoUrl = currentUserData?.photo_url;

      if (dbUpdates.photo_url && dbUpdates.photo_url.startsWith('data:')) {
        const deleteOldAvatar = async (oldUrl: string | null | undefined) => {
          if (!oldUrl) return;
          try {
            // Handle both raw Supabase URLs and proxied URLs
            let storagePath = '';
            let bucketName = AVATAR_BUCKET;

            if (oldUrl.includes('/api/view-file/')) {
              const parts = oldUrl.split('/api/view-file/')[1].split('/');
              bucketName = parts[0];
              storagePath = parts.slice(1).join('/');
            } else if (oldUrl.includes('/storage/v1/object/public/')) {
              const parts = oldUrl.split('/public/')[1].split('/');
              bucketName = parts[0];
              storagePath = parts.slice(1).join('/');
            } else {
              // Try as a raw path if it's not a URL
              storagePath = oldUrl;
            }

            if (storagePath && bucketName) {
              console.log(`[API] Deleting old avatar: bucket=${bucketName}, path=${storagePath}`);
              await supabase.storage.from(bucketName).remove([storagePath]);
            }
          } catch (e) {
            console.error("[API] Failed to process old avatar URL for deletion:", e);
          }
        };

        await deleteOldAvatar(oldPhotoUrl);
        const blob = await dataUrlToBlob(dbUpdates.photo_url);
        const fileExt = dbUpdates.photo_url.split(';')[0].split('/')[1] || 'jpg';
        const sanitizedFileName = (dbUpdates.photo_url.split(';')[0].split('/')[1] || 'jpg').toLowerCase();
        const filePath = `${userId}/${Date.now()}.${sanitizedFileName}`;
        
        console.log(`[API] Uploading new avatar: ${filePath}`);
        const { error: uploadError } = await supabase.storage.from(AVATAR_BUCKET).upload(filePath, blob, { upsert: true });
        if (uploadError) throw uploadError;
        
        const { data: { publicUrl } } = supabase.storage.from(AVATAR_BUCKET).getPublicUrl(filePath);
        // CRITICAL FIX: Save the RAW public URL in the database, not the proxy URL.
        // The display logic (toCamelCase -> processUrlsForDisplay) will handle proxying.
        dbUpdates.photo_url = publicUrl; 
        console.log(`[API] New avatar saved: ${publicUrl}`);
      } else if (dbUpdates.photo_url === null) {
        // ... handled existing deleteOldAvatar if needed, but it was inline before
      }
    }

    let data: any = null;
    let error: any = null;
    const currentDbUpdates = { ...dbUpdates };
    delete currentDbUpdates.location;

    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await supabase.from('users').update(currentDbUpdates).eq('id', id).select().single();
      data = res.data;
      error = res.error;
      if (!error) break;

      const missingColMatch = error.message?.match(/Could not find the '([^']+)' column/i);
      if (missingColMatch && missingColMatch[1]) {
        const missingCol = missingColMatch[1];
        console.warn(`[updateUser] Removing missing column '${missingCol}' from schema and retrying:`, error.message);
        delete currentDbUpdates[missingCol];
        continue;
      }
      break;
    }
    if (error) throw error;

    // If email or phone was updated by admin, sync to auth.users pre-confirmed
    if (dbUpdates.email || dbUpdates.phone) {
      try {
        await supabase.rpc('admin_update_user_auth_email', {
          target_user_id: id,
          new_email: dbUpdates.email || data.email,
          new_phone: dbUpdates.phone || data.phone || null
        });
      } catch (authErr) {
        console.warn('[updateUser] Could not sync auth email via RPC:', authErr);
      }
    }

    try {
      const updatedCamel = toCamelCase({ ...data, role: data.role_id });
      const cachedAll = await offlineDb.getCache('users_all');
      if (cachedAll && Array.isArray(cachedAll)) {
        await offlineDb.setCache('users_all', cachedAll.map((u: any) => u.id === id ? { ...u, ...updatedCamel } : u));
      }
      const cached = await offlineDb.getCache('users');
      if (cached && Array.isArray(cached)) {
        await offlineDb.setCache('users', cached.map((u: any) => u.id === id ? { ...u, ...updatedCamel } : u));
      }
    } catch (cErr) {
      console.warn('[updateUser] Failed to sync cache:', cErr);
    }

    // Reporting Manager L1 changed from Edit User: move this person's pending
    // leaves to the new manager (same as updateUserReportingManager does from the
    // Workflow page). Otherwise the OLD manager keeps seeing / approving them.
    if ('reporting_manager_id' in dbUpdates) {
      try {
        await supabase
          .from('leave_requests')
          .update({ current_approver_id: dbUpdates.reporting_manager_id || null, updated_at: new Date().toISOString() })
          .eq('user_id', id)
          .eq('status', 'pending_manager_approval')
          .or(`current_approver_id.is.null,current_approver_id.neq.${dbUpdates.reporting_manager_id || '00000000-0000-0000-0000-000000000000'}`);
      } catch (leaveErr) {
        console.warn('[updateUser] Could not reassign pending leaves to new manager:', leaveErr);
      }
    }

    return toCamelCase({ ...data, role: data.role_id });
  },

  approveUser: async (userId: string, newRole: string) => {
    // Replaces the edge function call with a direct database RPC call
    const { data, error } = await supabase.rpc('approve_user', {
      user_id: userId,
      role_text: newRole
    });
    
    if (error) throw error;
    // Return a success object to match previous behavior if needed
    return { message: 'User approved successfully' }; 
  },

  createUser: async (userData: Partial<User>): Promise<User> => {
    const { role, location, ...rest } = userData as any;
    const dbData: any = toSnakeCase(rest);
    if (role) dbData.role_id = role;
    delete dbData.location; // Guard: users table does not have 'location' column
    if (!dbData.passcode) dbData.passcode = String(Math.floor(1000 + Math.random() * 9000));

    let data: any = null;
    let error: any = null;
    const currentDbData = { ...dbData };

    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await supabase.from('users').insert(currentDbData).select().single();
      data = res.data;
      error = res.error;
      if (!error) break;

      const missingColMatch = error.message?.match(/Could not find the '([^']+)' column/i);
      if (missingColMatch && missingColMatch[1]) {
        const missingCol = missingColMatch[1];
        console.warn(`[createUser] Removing missing column '${missingCol}' from schema and retrying:`, error.message);
        delete currentDbData[missingCol];
        continue;
      }
      break;
    }

    if (error) throw error;
    return toCamelCase({ ...data, role: data.role_id });
  },

  deleteUser: async (id: string) => {
    // 0. Primary Administrative Deletion via Backend Service-Role Proxy
    // Bypasses PostgREST RLS and cleanly eliminates all uncascaded tables (including field_attendance_violations)
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData?.session?.access_token;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await apiFetch(`/api/users/${id}`, {
        method: 'DELETE',
        headers
      });

      if (res && (res.ok || res.status === 200)) {
        return;
      }
    } catch (backendErr) {
      console.warn('[deleteUser] Backend delete API notice, proceeding with direct database cascade:', backendErr);
    }

    // 0b. Fetch user basic info (e.g. email) for comprehensive cleanup across email-based tables
    let userEmail: string | null = null;
    try {
      const { data: u } = await supabase.from('users').select('email').eq('id', id).maybeSingle();
      if (u?.email) userEmail = u.email;
    } catch (_) { /* ignore */ }

    // Helper for safe multi-table cleanup before deletion
    const runFullCleanup = async () => {
      // Clean up support tickets raised by this user (first delete comments and posts)
      try {
        const { data: userTickets } = await supabase.from('support_tickets').select('id').eq('raised_by_id', id);
        if (userTickets && userTickets.length > 0) {
          const ticketIds = userTickets.map((t: any) => t.id);
          await supabase.from('ticket_comments').delete().in('ticket_id', ticketIds);
          await supabase.from('ticket_posts').delete().in('ticket_id', ticketIds);
          await supabase.from('support_tickets').delete().eq('raised_by_id', id);
        }
      } catch (tErr) {
        console.warn('[deleteUser] Support tickets pre-cleanup warning:', tErr);
      }

      await Promise.allSettled([
        // 1. Backups & Audit Logs (Primary causes of FK violations)
        supabase.from('system_backups').update({ created_by: null }).eq('created_by', id),
        supabase.from('attendance_audit_logs').update({ target_user_id: null }).eq('target_user_id', id),
        supabase.from('attendance_audit_logs').update({ performed_by: null }).eq('performed_by', id),
        supabase.from('security_audit_logs').update({ user_id: null }).eq('user_id', id),
        supabase.from('system_audit_logs').update({ user_id: null }).eq('user_id', id),
        supabase.from('tracking_audit_logs').update({ admin_id: null }).eq('admin_id', id),
        supabase.from('tracking_audit_logs').update({ target_user_id: null }).eq('target_user_id', id),

        // 2. Reporting hierarchy (Self-referencing foreign keys)
        supabase.from('users').update({ reporting_manager_id: null }).eq('reporting_manager_id', id),
        supabase.from('users').update({ reporting_manager_2_id: null }).eq('reporting_manager_2_id', id),
        supabase.from('users').update({ reporting_manager_3_id: null }).eq('reporting_manager_3_id', id),

        // 3. Site Responsibility Matrix & Locations
        supabase.from('site_responsibility_matrix').update({ ops_manager_id: null }).eq('ops_manager_id', id),
        supabase.from('site_responsibility_matrix').update({ site_manager_id: null }).eq('site_manager_id', id),
        supabase.from('site_responsibility_matrix').update({ hr_incharge_id: null }).eq('hr_incharge_id', id),
        supabase.from('site_responsibility_matrix').update({ accounts_incharge_id: null }).eq('accounts_incharge_id', id),
        supabase.from('site_responsibility_matrix').update({ site_supervisor_id: null }).eq('site_supervisor_id', id),
        supabase.from('locations').update({ created_by: null }).eq('created_by', id),

        // 4. Tasks & Tickets
        supabase.from('tasks').update({ assigned_to_id: null }).eq('assigned_to_id', id),
        supabase.from('tasks').update({ created_by_id: null }).eq('created_by_id', id),
        supabase.from('support_tickets').update({ assigned_to_id: null }).eq('assigned_to_id', id),
        supabase.from('ticket_comments').update({ author_id: null }).eq('author_id', id),
        supabase.from('ticket_posts').update({ author_id: null }).eq('author_id', id),
        supabase.from('ops_tickets').update({ created_by: null }).eq('created_by', id),
        supabase.from('ops_tickets').update({ assigned_to: null }).eq('assigned_to', id),
        supabase.from('ops_approval_requests').update({ requested_by: null }).eq('requested_by', id),
        supabase.from('ops_approval_requests').update({ approver_id: null }).eq('approver_id', id),

        // 5. Referrals & CRM
        supabase.from('candidate_referrals').update({ created_by: null }).eq('created_by', id),
        supabase.from('business_referrals').update({ created_by: null }).eq('created_by', id),
        supabase.from('crm_leads').update({ assigned_to: null }).eq('assigned_to', id),
        supabase.from('crm_leads').update({ created_by: null }).eq('created_by', id),

        // 6. Finance & Invoicing
        supabase.from('site_invoice_tracker').update({ created_by: null }).eq('created_by', id),
        supabase.from('site_invoice_tracker').update({ deleted_by: null }).eq('deleted_by', id),
        supabase.from('site_finance_tracker').update({ created_by: null }).eq('created_by', id),

        // 7. Onboarding submissions (nullify verifier/creator, delete employee's own submission)
        supabase.from('onboarding_submissions').delete().eq('user_id', id),
        supabase.from('onboarding_submissions').update({ created_user_id: null }).eq('created_user_id', id),
        supabase.from('onboarding_submissions').update({ verified_by: null }).eq('verified_by', id),
        supabase.from('onboarding_submissions').update({ fcu_acknowledged_by: null }).eq('fcu_acknowledged_by', id),
        supabase.from('onboarding_submissions').update({ fcu_verified_by: null }).eq('fcu_verified_by', id),

        // 8. Approvals & Manager Logs
        supabase.from('attendance_approvals').update({ manager_id: null }).eq('manager_id', id),
        supabase.from('attendance_approvals').delete().eq('user_id', id),
        supabase.from('comp_off_logs').update({ granted_by_id: null }).eq('granted_by_id', id),
        supabase.from('extra_work_logs').update({ approver_id: null }).eq('approver_id', id),

        // 9. Personal Employee Records (Delete user records)
        supabase.from('user_documents').delete().eq('user_id', id),
        supabase.from('user_locations').delete().eq('user_id', id),
        supabase.from('user_devices').delete().eq('user_id', id),
        supabase.from('device_activity_logs').delete().eq('user_id', id),
        supabase.from('notifications').delete().eq('user_id', id),
        supabase.from('attendance_events').delete().eq('user_id', id),
        supabase.from('attendance_violations').delete().eq('user_id', id),
        // Field Staff Violations & Reports (CRITICAL: prevents field_attendance_violations_user_id_fkey violation)
        supabase.from('field_attendance_violations').delete().eq('user_id', id),
        supabase.from('field_attendance_violations').update({ acknowledged_by: null }).eq('acknowledged_by', id),
        supabase.from('field_attendance_violations').update({ escalated_to: null }).eq('escalated_to', id),
        supabase.from('field_reports').delete().eq('user_id', id),

        // Attendance Unlock Requests & Hierarchy
        supabase.from('attendance_unlock_requests').delete().eq('user_id', id),
        supabase.from('attendance_unlock_requests').update({ manager_id: null }).eq('manager_id', id),
        supabase.from('users').update({ second_reporting_manager_id: null }).eq('second_reporting_manager_id', id),

        // Gate Passes & Emergency Alerts
        supabase.from('gate_emergency_alerts').update({ resolved_by: null }).eq('resolved_by', id),
        supabase.from('gate_material_passes').update({ noc_approved_by: null }).eq('noc_approved_by', id),
        supabase.from('gate_material_passes').update({ gate_verified_by: null }).eq('gate_verified_by', id),
        supabase.from('kiosk_devices').update({ user_id: null }).eq('user_id', id),

        // Notification Rules & User Children
        supabase.from('notification_rules').delete().eq('recipient_user_id', id),
        supabase.from('notifications').delete().eq('recipient_id', id),
        supabase.from('user_children').delete().eq('user_id', id),
        supabase.from('user_children').update({ verified_by: null }).eq('verified_by', id),

        supabase.from('leave_requests').delete().eq('user_id', id),
        supabase.from('comp_off_logs').delete().eq('user_id', id),
        supabase.from('extra_work_logs').delete().eq('user_id', id),
        supabase.from('user_holidays').delete().eq('user_id', id),
        supabase.from('user_vehicles').delete().eq('user_id', id),
        supabase.from('gate_users').delete().eq('user_id', id),
        supabase.from('employee_scores').delete().eq('user_id', id),
        supabase.from('fcm_tokens').delete().eq('user_id', id),
        supabase.from('route_history').delete().eq('user_id', id),
        supabase.from('communication_logs').delete().or(`sender_id.eq.${id},receiver_id.eq.${id}`),
        ...(userEmail ? [supabase.from('user_site_permissions').delete().eq('user_email', userEmail)] : [])
      ]);
    };

    // Run full cleanup proactively BEFORE delete RPC
    try {
      await runFullCleanup();
    } catch (cleanupErr) {
      console.warn('[deleteUser] Pre-cleanup non-fatal error:', cleanupErr);
    }

    // 10. Call the security-definer RPC directly
    const { error } = await supabase.rpc('delete_user', { target_user_id: id });
    
    // 11. If RPC fails (e.g. older RPC definition in DB), perform direct delete fallback
    if (error) {
      console.warn('[deleteUser] RPC failed, retrying after second cleanup pass:', error.message);
      try {
        await runFullCleanup();
      } catch (_) { /* ignore */ }

      // Direct public.users delete fallback
      const directDel = await supabase.from('users').delete().eq('id', id);
      if (directDel.error) {
        throw new Error(directDel.error.message || error.message);
      }
    }
  },

  blockUser: async (id: string, blockStatus: boolean): Promise<void> => {
    // Call the security-definer RPC which blocks/unblocks the user in public.users and auth.users
    const { error } = await supabase.rpc('block_user', { target_user_id: id, block_status: blockStatus });
    if (error) throw error;
  },

  /** Mark an employee as Left/Relieved with exit date and optionally release their email */
  markUserAsLeft: async (params: {
    userId: string;
    exitDate: string;
    exitReason?: string;
    releaseEmail?: boolean;
    notes?: string;
  }): Promise<{ success: boolean; archivedEmail?: string; releasedEmail?: string }> => {
    // 1. Try security-definer RPC function
    try {
      const { data, error } = await supabase.rpc('mark_user_left', {
        target_user_id: params.userId,
        p_exit_date: params.exitDate,
        p_exit_reason: params.exitReason || 'Resigned',
        p_release_email: params.releaseEmail ?? true,
        p_notes: params.notes || null
      });
      if (!error && data) {
        return data;
      }
    } catch (rpcErr) {
      console.warn('[markUserAsLeft] RPC not available, using fallback:', rpcErr);
    }

    // 2. Client-side fallback if RPC is not yet migrated
    const { data: userData } = await supabase.from('users').select('email, name').eq('id', params.userId).single();
    const currentEmail = userData?.email;
    let archivedEmail = currentEmail;

    if (params.releaseEmail && currentEmail) {
      const prefix = currentEmail.split('@')[0];
      const domain = currentEmail.split('@')[1] || 'paradigmfms.com';
      const cleanName = (userData?.name || prefix).toLowerCase().replace(/[^a-z0-9]+/g, '.');
      const datePart = params.exitDate.replace(/-/g, '');
      archivedEmail = `${cleanName}.left.${datePart}@${domain}`;
    }

    const updates: any = {
      status: 'left',
      is_blocked: true,
      left_date: params.exitDate,
      exit_reason: params.exitReason || 'Resigned',
      exit_notes: params.notes || null
    };

    if (params.releaseEmail && archivedEmail) {
      updates.archived_original_email = currentEmail;
      updates.email = archivedEmail;
    }

    const { error: updateErr } = await supabase.from('users').update(updates).eq('id', params.userId);
    if (updateErr) throw updateErr;

    // Block in auth
    await api.blockUser(params.userId, true).catch(() => {});

    return {
      success: true,
      archivedEmail: params.releaseEmail ? archivedEmail : undefined,
      releasedEmail: currentEmail
    };
  },

  bulkUpdateUsers: async (userIds: string[], updates: Partial<User>): Promise<void> => {
    if (userIds.length === 0) return;

    const { role, organizationId, organizationName, societyId, societyName, locationId, location, ...rest } = updates;
    const dbUpdates: any = toSnakeCase(rest);
    if (role) dbUpdates.role_id = role;
    if (organizationId !== undefined) dbUpdates.organization_id = organizationId;
    if (organizationName !== undefined) dbUpdates.organization_name = organizationName;
    if (societyId !== undefined) dbUpdates.society_id = societyId;
    if (societyName !== undefined) dbUpdates.society_name = societyName;
    if (locationId !== undefined) dbUpdates.location_id = locationId;
    delete dbUpdates.location;

    // Final surgical cleanup: converting empty strings and undefined to null for database compatibility.
    // This prevents errors with non-text columns (like DATE or UUID) when optional fields are left empty.
    Object.keys(dbUpdates).forEach(key => {
      if (dbUpdates[key] === '' || dbUpdates[key] === undefined) {
        dbUpdates[key] = null;
      }
    });

    let error: any = null;
    const currentDbUpdates = { ...dbUpdates };
    delete currentDbUpdates.location;

    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await supabase
        .from('users')
        .update(currentDbUpdates)
        .in('id', userIds);
      error = res.error;
      if (!error) break;

      const missingColMatch = error.message?.match(/Could not find the '([^']+)' column/i);
      if (missingColMatch && missingColMatch[1]) {
        const missingCol = missingColMatch[1];
        console.warn(`[bulkUpdateUsers] Removing missing column '${missingCol}' from schema and retrying:`, error.message);
        delete currentDbUpdates[missingCol];
        continue;
      }
      break;
    }

    if (error) throw error;
  },

  updateUserReportingManager: async (userId: string, managerId: string | null, slot: 1 | 2 | 3 = 1) => {
    const columnMap = { 1: 'reporting_manager_id', 2: 'reporting_manager_2_id', 3: 'reporting_manager_3_id' };
    const cleanId = managerId ? managerId.trim() || null : null;
    const { error } = await supabase.from('users').update({ [columnMap[slot]]: cleanId }).eq('id', userId);
    if (error) throw error;

    // If Primary Reporting Manager changed, also reassign any pending leave requests
    if (slot === 1) {
      const { data: reassignedLeaves } = await supabase
        .from('leave_requests')
        .update({ current_approver_id: cleanId, updated_at: new Date().toISOString() })
        .eq('user_id', userId)
        .in('status', ['pending_manager_approval', 'pending_admin_correction'])
        .select('id, leave_type, start_date, end_date');

      if (cleanId && reassignedLeaves && reassignedLeaves.length > 0) {
        const { data: empUser } = await supabase.from('users').select('name').eq('id', userId).single();
        const empName = empUser?.name || 'An employee';
        for (const req of reassignedLeaves) {
          await supabase.from('notifications').insert({
            user_id: cleanId,
            message: `${empName} has a pending ${req.leave_type} request awaiting your approval.`,
            type: 'approval_request',
            is_read: false,
            link_to: '/hr/leave-management',
            severity: 'Medium',
            metadata: {
              leaveRequestId: req.id,
              employeeId: userId,
              employeeName: empName,
              leaveType: req.leave_type,
              startDate: req.start_date,
              endDate: req.end_date,
              isTeamActivity: false,
              isSelfNotification: false
            }
          });
        }
      }
    }
  },

  updateUserReportingManagers: async (
    userId: string, 
    managers: { reportingManagerId?: string | null; reportingManager2Id?: string | null; reportingManager3Id?: string | null }
  ) => {
    const updatePayload: Record<string, string | null> = {};
    if (managers.reportingManagerId !== undefined) {
      updatePayload.reporting_manager_id = managers.reportingManagerId ? managers.reportingManagerId.trim() || null : null;
    }
    if (managers.reportingManager2Id !== undefined) {
      updatePayload.reporting_manager_2_id = managers.reportingManager2Id ? managers.reportingManager2Id.trim() || null : null;
    }
    if (managers.reportingManager3Id !== undefined) {
      updatePayload.reporting_manager_3_id = managers.reportingManager3Id ? managers.reportingManager3Id.trim() || null : null;
    }
    if (Object.keys(updatePayload).length === 0) return;
    const { error } = await supabase.from('users').update(updatePayload).eq('id', userId);
    if (error) throw error;

    // If Primary Reporting Manager changed, also reassign pending leave requests and notify new manager
    if (managers.reportingManagerId !== undefined) {
      const cleanId = managers.reportingManagerId ? managers.reportingManagerId.trim() || null : null;
      const { data: reassignedLeaves } = await supabase
        .from('leave_requests')
        .update({ current_approver_id: cleanId, updated_at: new Date().toISOString() })
        .eq('user_id', userId)
        .in('status', ['pending_manager_approval', 'pending_admin_correction'])
        .select('id, leave_type, start_date, end_date');

      if (cleanId && reassignedLeaves && reassignedLeaves.length > 0) {
        const { data: empUser } = await supabase.from('users').select('name').eq('id', userId).single();
        const empName = empUser?.name || 'An employee';
        for (const req of reassignedLeaves) {
          await supabase.from('notifications').insert({
            user_id: cleanId,
            message: `${empName} has a pending ${req.leave_type} request awaiting your approval.`,
            type: 'approval_request',
            is_read: false,
            link_to: '/hr/leave-management',
            severity: 'Medium',
            metadata: {
              leaveRequestId: req.id,
              employeeId: userId,
              employeeName: empName,
              leaveType: req.leave_type,
              startDate: req.start_date,
              endDate: req.end_date,
              isTeamActivity: false,
              isSelfNotification: false
            }
          });
        }
      }
    }
  },

  updateUserPasscode: async (userId: string, newPasscode: string): Promise<void> => {
    // 1. Update the custom users table
    const { error: dbError } = await supabase
      .from('users')
      .update({ passcode: newPasscode })
      .eq('id', userId);
    
    if (dbError) throw dbError;
 
    // 2. Also update the gate_users table if it exists for this user
    await supabase
      .from('gate_users')
      .update({ passcode: newPasscode })
      .eq('user_id', userId);
 
    // 3. Update the Supabase Auth password via RPC (to bypass "require current password" restriction)
    const { error: rpcError } = await supabase.rpc('sync_user_auth_password', {
      user_id: userId,
      new_passcode: newPasscode
    });
 
    if (rpcError) throw rpcError;
  },

  resetUserPasscode: async (userId: string): Promise<string> => {
    const newPasscode = Math.floor(1000 + Math.random() * 9000).toString();
    
    // 1. Update the public.users table (local reference)
    const { error: dbError } = await supabase
      .from('users')
      .update({ passcode: newPasscode })
      .eq('id', userId);
    
    if (dbError) throw dbError;

    // 2. Sync with Supabase Auth (using the definer RPC to bypass client-side admin restrictions)
    // The RPC internally adds the 'PAR_' prefix to satisfy the 6-char rule.
    const { error: rpcError } = await supabase.rpc('sync_user_auth_password', {
      user_id: userId,
      new_passcode: newPasscode
    });

    if (rpcError) {
      console.error('Auth sync failed:', rpcError);
      throw new Error(`Passcode updated in DB but failed to sync with Auth: ${rpcError.message}`);
    }

    // 3. Trigger Notification Dispatch
    try {
        const { data: userData } = await supabase.from('users').select('*').eq('id', userId).single();
        if (userData) {
            dispatchNotificationFromRules('passcode_reset', {
                actorName: 'System',
                actionText: 'has reset your security passcode',
                locString: '',
                title: '🔐 Passcode Reset',
                actor: {
                    id: userData.id,
                    name: userData.name || 'Employee',
                    role: userData.role_id || 'unverified',
                    reportingManagerId: userData.reporting_manager_id
                }
            });
        }
    } catch (e) {
        console.warn('Failed to dispatch passcode reset notification:', e);
    }

    return newPasscode;
  },

  /**
   * Fetches only the current passcode for a specific user.
   * Used for real-time verification to avoid stale local state issues.
   */
  getUserPasscode: async (userId: string): Promise<string | null> => {
    const { data, error } = await supabase
      .from('users')
      .select('passcode')
      .eq('id', userId)
      .single();
    
    if (error) return null;
    return data?.passcode || null;
  },

  getOrganizations: async (filter?: { page?: number, pageSize?: number }): Promise<any> => {
    if (_isOfflineOnline()) {
      try {
        let query = supabase.from('organizations').select('*', { count: 'exact' });
        
        const isPaginated = filter?.page !== undefined && filter?.pageSize !== undefined;
        if (isPaginated) {
          const from = (filter!.page! - 1) * filter!.pageSize!;
          const to = from + filter!.pageSize! - 1;
          query = query.range(from, to);
        }
        
        const { data, count, error } = (await withTimeout(
          query.order('short_name') as any,
          15000,
          'Fetch organizations timed out'
        )) as any;
        if (error) throw error;
        
        const formattedData = (data || []).map(toCamelCase);
        if (!isPaginated && formattedData.length > 0) {
            await offlineDb.setCache('organizations', formattedData);
        }

        if (isPaginated) {
          return { data: formattedData, total: count || 0 };
        }
        return formattedData;
      } catch (err) {
        console.warn('Failed to fetch organizations from cloud, falling back to cache:', err);
      }
    }
    
    let cached = await offlineDb.getCache('organizations');
    if (!cached || !Array.isArray(cached) || cached.length === 0) {
      try {
        const idbCached = await (await import('./offline/cache')).getAll<any>('organizations');
        if (idbCached && idbCached.length > 0) {
          cached = idbCached.map(toCamelCase);
        }
      } catch {
        // IDB fallback notice
      }
    }
    cached = cached || [];
    if (filter?.page !== undefined && filter?.pageSize !== undefined) {
        return { data: cached, total: cached.length };
    }
    return cached;
  },
  createOrganization: async (org: Organization): Promise<Organization> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'organizations', action: 'INSERT', payload: org });
      const cached = await offlineDb.getCache('organizations') || [];
      await offlineDb.setCache('organizations', [...cached, org]);
      return org;
    }

    const { data, error } = await supabase.from('organizations').insert(toSnakeCase(org)).select().single();
    if (error) throw error;
    return toCamelCase(data);
  },
  deleteOrganization: async (id: string): Promise<void> => {
    const { error } = await supabase.from('organizations').delete().eq('id', id);
    if (error) throw error;
  },
  getOrganizationStructure: async (): Promise<OrganizationGroup[]> => {
    // 1. If currently offline, return cached structure immediately
    if (!_isOfflineOnline()) {
      const cached = await offlineDb.getCache('organization_structure');
      if (cached && Array.isArray(cached) && cached.length > 0) {
        return cached;
      }
    }

    try {
      const [groupsRes, companiesRes, entitiesRes] = await Promise.allSettled([
        supabase.from('organization_groups').select('*'),
        supabase.from('companies').select('*'),
        supabase.from('entities').select('*')
      ]);

      const groups = (groupsRes.status === 'fulfilled' && !groupsRes.value.error) ? (groupsRes.value.data || []) : [];
      const companies = (companiesRes.status === 'fulfilled' && !companiesRes.value.error) ? (companiesRes.value.data || []) : [];
      const entities = (entitiesRes.status === 'fulfilled' && !entitiesRes.value.error) ? (entitiesRes.value.data || []) : [];

      // If queries failed (network error / offline), fallback to cached data before returning any dummy structure
      const anyFailure = (groupsRes.status === 'rejected' || !!(groupsRes.status === 'fulfilled' && groupsRes.value.error)) ||
                         (companiesRes.status === 'rejected' || !!(companiesRes.status === 'fulfilled' && companiesRes.value.error)) ||
                         (entitiesRes.status === 'rejected' || !!(entitiesRes.status === 'fulfilled' && entitiesRes.value.error));

      if (anyFailure && groups.length === 0 && companies.length === 0 && entities.length === 0) {
        console.warn('[API] getOrganizationStructure queries failed, returning cached structure');
        const cached = await offlineDb.getCache('organization_structure');
        if (cached && Array.isArray(cached) && cached.length > 0) {
          return cached;
        }
      }

      const camelGroups: any[] = groups.map(g => processUrlsForDisplay(toCamelCase(g)));
      const camelCompanies: any[] = companies.map(c => processUrlsForDisplay(toCamelCase(c)));
      const camelEntities: any[] = entities.map(e => processUrlsForDisplay(toCamelCase(e)));

      // If we couldn't fetch anything and have cache, prefer cache over hollow fallback
      if (camelGroups.length === 0 && camelCompanies.length === 0) {
        const cached = await offlineDb.getCache('organization_structure');
        if (cached && Array.isArray(cached) && cached.length > 0) {
          return cached;
        }
      }

      // Ensure AP Group exists if empty
      if (camelGroups.length === 0) {
        camelGroups.push({
          id: 'group_1774003567612',
          name: 'AP Group',
          companies: [],
          locations: ['Bangalore', 'Hyderabad']
        });
      }

      // Ensure all standard core operating companies exist in camelCompanies
      const defaultCoreCompanies = [
        {
          id: 'comp_1774006215885',
          name: 'PARADIGM INTEGRATED FACILITY SERVICES PVT LTD',
          groupId: camelGroups[0]?.id || 'group_1774003567612',
          location: 'Bangalore',
          registrationType: 'ROC',
          status: 'active',
          entities: []
        },
        {
          id: 'comp_ppfms',
          name: 'PARADIGM PROPERTY & FACILITY MANAGEMENT SERVICES',
          groupId: camelGroups[0]?.id || 'group_1774003567612',
          location: 'Bangalore',
          address: 'KSF Building 1st Floor No. 15, Golf View Road, HAL Airport Road, Kodihalli, Bengaluru – 560008',
          registrationType: 'ROC',
          status: 'active',
          entities: []
        },
        {
          id: 'comp_1774527590821',
          name: 'SOUTHWALL SECURITY LLP',
          groupId: camelGroups[0]?.id || 'group_1774003567612',
          location: 'Bangalore',
          registrationType: 'LLP',
          status: 'active',
          entities: []
        },
        {
          id: 'comp_1775122124670',
          name: 'PARADIGM INTEGRATED FACILITY SERVICES PVT LTD',
          groupId: camelGroups[0]?.id || 'group_1774003567612',
          location: 'Hyderabad',
          registrationType: 'ROC',
          status: 'active',
          entities: []
        }
      ];

      for (const coreComp of defaultCoreCompanies) {
        if (!camelCompanies.some(c => c.id === coreComp.id || ((c.name || '').toLowerCase() === coreComp.name.toLowerCase() && (c.location || '').toLowerCase() === coreComp.location.toLowerCase()))) {
          camelCompanies.push(coreComp);
        }
      }

      // Smart entity company linkage fallback
      camelEntities.forEach(e => {
        if (!e.companyId || e.companyId === 'unassigned_company') {
          const op = (e.billingControls?.operatingCompany || '').toUpperCase();
          if (op.includes('PPFMS')) {
            e.companyId = 'comp_ppfms';
          } else if (op.includes('SWLLP') || op.includes('SOUTHWALL')) {
            e.companyId = 'comp_1774527590821';
          } else if ((e.location || '').toLowerCase().includes('hyd')) {
            e.companyId = 'comp_1775122124670';
          } else {
            e.companyId = 'comp_1774006215885';
          }
        }
      });

      const companyMap = new Map<string, any[]>();
      const assignedEntityIds = new Set<string>();

      camelCompanies.forEach(company => {
        const companyEntities = camelEntities.filter(e => e.companyId === company.id);
        companyEntities.forEach(e => assignedEntityIds.add(e.id));
        const companyWithEntities = { ...company, entities: companyEntities };
        
        const targetGroupId = company.groupId || 'unassigned_group';
        if (!companyMap.has(targetGroupId)) companyMap.set(targetGroupId, []);
        companyMap.get(targetGroupId)!.push(companyWithEntities);
      });

      const structure = camelGroups.map(group => {
        const groupComps = companyMap.get(group.id) || [];
        const groupLocs = Array.isArray(group.locations) && group.locations.length > 0
          ? group.locations
          : [...new Set(groupComps.map(c => (c.location || '').trim()).filter(Boolean))];
        return {
          ...group,
          companies: groupComps,
          locations: groupLocs.length > 0 ? groupLocs : ['Bangalore', 'Hyderabad']
        };
      });

      const unassignedCompanies = companyMap.get('unassigned_group') || [];
      const validGroupIds = new Set(camelGroups.map(g => g.id));
      for (const [groupId, comps] of companyMap.entries()) {
          if (groupId !== 'unassigned_group' && !validGroupIds.has(groupId)) {
              unassignedCompanies.push(...comps);
          }
      }

      const unassignedEntities = camelEntities.filter(e => !assignedEntityIds.has(e.id));

      if (unassignedCompanies.length > 0 || unassignedEntities.length > 0) {
          if (unassignedEntities.length > 0) {
              let defaultCompany = unassignedCompanies.find(c => c.id === 'unassigned_company');
              if (!defaultCompany) {
                  defaultCompany = { id: 'unassigned_company', name: 'Unassigned Entities', groupId: 'unassigned_group', entities: [] };
                  unassignedCompanies.push(defaultCompany);
              }
              defaultCompany.entities.push(...unassignedEntities);
          }

          structure.push({
              id: 'unassigned_group',
              name: 'Unassigned / Orphaned',
              companies: unassignedCompanies,
              locations: []
          });
      }

      // ONLY cache if we actually have valid real data (do not cache an empty/hollow shell)
      if (groups.length > 0 && companies.length > 0) {
        await offlineDb.setCache('organization_structure', structure);
      }
      return structure;
    } catch (err) {
      console.warn('[API] getOrganizationStructure failed, using cache:', err);
      return await offlineDb.getCache('organization_structure') || [];
    }
  },
  bulkSaveOrganizationStructure: async (groups: OrganizationGroup[]): Promise<void> => {
    // 1. Upsert Groups (exclude companies and locations)
    const validGroups = groups.filter(g => g.id !== 'unassigned_group');
    const groupData = validGroups.map(({ companies, locations, ...rest }) => toSnakeCase(rest));
    const { error: groupError } = await supabase.from('organization_groups').upsert(groupData);
    if (groupError) throw groupError;

    // 2. Upsert Companies (exclude entities)
    const companies = groups.flatMap(g => g.companies.map(c => ({ ...c, groupId: g.id })));
    const validCompanies = companies.filter(c => c.id !== 'unassigned_company');
    const companyData = validCompanies.map(({ entities, ...rest }) => {
        const payload = toSnakeCase(rest);
        if (payload.group_id === 'unassigned_group') payload.group_id = null;
        
        // Stringify nested objects for TEXT columns (skip arrays for Postgres array columns)
        for (const key in payload) {
          if (payload[key] !== null && typeof payload[key] === 'object' && !Array.isArray(payload[key]) && !(payload[key] instanceof Date)) {
            payload[key] = JSON.stringify(payload[key]);
          }
        }
        return payload;
    });
    const { error: companyError } = await supabase.from('companies').upsert(companyData);
    if (companyError) throw companyError;

    // 3. Upsert Entities (Clients)
    const entities = companies.flatMap(c => c.entities.map(e => ({ ...e, companyId: c.id })));
    const entityData = entities.map(e => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { agreements, status: _status, ...rest } = e;
        const payload = toSnakeCase({
            ...rest,
            agreementDetails: agreements
        });
        if (payload.company_id === 'unassigned_company') payload.company_id = null;
        
        // Stringify nested objects for TEXT columns (skip arrays for Postgres array columns)
        for (const key in payload) {
          if (payload[key] !== null && typeof payload[key] === 'object' && !Array.isArray(payload[key]) && !(payload[key] instanceof Date)) {
            payload[key] = JSON.stringify(payload[key]);
          }
        }
        return payload;
    });
    const { error: entityError } = await supabase.from('entities').upsert(entityData);
    if (entityError) throw entityError;

    // 4. Ensure matching entries in 'organizations' table for onboarding metadata
    // We only need to create them if they don't exist yet. This prevents errors in SelectOrganization.tsx.
    const orgData = entities.map(e => ({
        id: e.organizationId || e.id,
        short_name: e.name,
        full_name: e.name,
        address: e.registeredAddress || '',
        updated_at: new Date().toISOString()
    }));

    // Perform a bulk upsert on organizations. 
    // This will create new records or update existing basic info without overwriting manually managed manpower limits.
    const { error: orgError } = await supabase.from('organizations').upsert(orgData, { onConflict: 'id' });
    if (orgError) throw orgError;

    // 5. Update offline DB cache and sync site matrix + user site allocations
    await offlineDb.setCache('organization_structure', groups);
    
    // Auto-create Site Responsibility Matrix rows for sites that don't have one yet.
    // Existing rows are never overwritten here: the matrix page / incharge sheet owns
    // incharges and active status, and re-upserting defaults would wipe them.
    try {
      const { data: existingRows } = await supabase.from('site_responsibility_matrix').select('site_name');
      const existingSiteNames = new Set((existingRows || []).map((r: any) => String(r.site_name || '').trim().toLowerCase()));
      const allEntities = groups.flatMap(g => g.companies.flatMap(c => c.entities.map(e => ({ ...e, companyName: c.name }))));
      for (const ent of allEntities) {
        if (!ent.name) continue;
        if (existingSiteNames.has(ent.name.trim().toLowerCase())) continue;
        const compName = ent.companyName || '';
        const opComp = normalizeCompanyShortName(compName || 'PIFS');
        await api.upsertSiteResponsibility({
          siteName: ent.name,
          siteId: ent.id,
          billingCompany: opComp,
          billingCycle: ent.billingControls?.billingCycle || (ent as any).billingCycle || '3rd Billing Cycle',
          billingLegalName: ent.billingName || (ent as any).billingLegalName || ent.name,
          unitsCount: ent.siteManagement?.unitCount || (ent as any).unitsCount || null,
          takeoverDate: ent.siteTakeoverDate || (ent as any).takeoverDate || null,
          gstin: ent.gstNumber || null,
          pan: ent.panNumber || null,
          opsManagerName: (ent as any).opsManager || (ent as any).opsManagerName || ent.siteManagement?.opsManager || ent.siteManagement?.keyAccountManager || 'Sandeep B',
          hrInchargeName: (ent as any).hrIncharge || (ent as any).hrInchargeName || ent.siteManagement?.hrIncharge || 'Poojashree S',
          accountsInchargeName: (ent as any).accountsIncharge || (ent as any).accountsInchargeName || ent.siteManagement?.accountsIncharge || 'Arpitha Nair',
          siteManagerName: (ent as any).siteManager || (ent as any).siteManagerName || ent.siteManagement?.siteManager || null,
          fieldOfficerName: (ent as any).fieldOfficer || (ent as any).fieldOfficerName || ent.siteManagement?.fieldOfficer || null,
          isActive: ent.isActive !== false
        });
      }
    } catch (e) {
      console.warn('[API] Warning during matrix sync in bulkSaveOrganizationStructure:', e);
    }
  },
  createOrganizationGroup: async (group: Partial<OrganizationGroup>): Promise<OrganizationGroup> => {
    const { data, error } = await supabase.from('organization_groups').insert(toSnakeCase(group)).select().single();
    if (error) throw error;
    return toCamelCase(data);
  },
  updateOrganizationGroup: async (id: string, updates: Partial<OrganizationGroup>): Promise<OrganizationGroup> => {
    const { data, error } = await supabase.from('organization_groups').update(toSnakeCase(updates)).eq('id', id).select().single();
    if (error) throw error;
    return toCamelCase(data);
  },
  deleteOrganizationGroup: async (id: string): Promise<void> => {
    const { error } = await supabase.from('organization_groups').delete().eq('id', id);
    if (error) throw error;
  },
  createCompany: async (company: Partial<Company>): Promise<Company> => {
    const { entities, ...rest } = company;
    const dbData = toSnakeCase(rest);
    if (dbData.group_id === 'unassigned_group') dbData.group_id = null;
    
    // Stringify nested objects for TEXT columns (skip arrays for Postgres array columns)
    for (const key in dbData) {
      if (dbData[key] !== null && typeof dbData[key] === 'object' && !Array.isArray(dbData[key]) && !(dbData[key] instanceof Date)) {
        dbData[key] = JSON.stringify(dbData[key]);
      }
    }
    const { data, error } = await supabase.from('companies').insert(dbData).select().single();
    if (error) throw error;
    return toCamelCase({ ...data, entities: [] });
  },
  updateCompany: async (id: string, updates: Partial<Company>): Promise<Company> => {
    const { entities, ...rest } = updates;
    const dbData = toSnakeCase(rest);
    if (dbData.group_id === 'unassigned_group') dbData.group_id = null;
    
    // Stringify nested objects for TEXT columns (skip arrays for Postgres array columns)
    for (const key in dbData) {
      if (dbData[key] !== null && typeof dbData[key] === 'object' && !Array.isArray(dbData[key]) && !(dbData[key] instanceof Date)) {
        dbData[key] = JSON.stringify(dbData[key]);
      }
    }
    const { data, error } = await supabase.from('companies').update(dbData).eq('id', id).select().single();
    if (error) throw error;
    return toCamelCase(data);
  },
  deleteCompany: async (id: string): Promise<void> => {
    const { error } = await supabase.from('companies').delete().eq('id', id);
    if (error) throw error;
  },
  saveEntity: async (entity: Partial<Entity>): Promise<Entity> => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { id, agreements, latitude, longitude, ...rest } = entity;
    const status = await Network.getStatus();
    
    const entityToSave = { 
        ...rest,
        ...(agreements ? { agreementDetails: agreements } : {})
    };

    if (!status.connected) {
        const offlineId = id && !id.startsWith('new_') ? id : `new_${Date.now()}`;
        await offlineDb.addToOutbox({ table_name: 'entities', action: id?.startsWith('new_') ? 'INSERT' : 'UPDATE', payload: entityToSave });
        const mockEntity = { ...entity, id: offlineId } as Entity;
        
        // Optimistic cache update
        const cached = await offlineDb.getCache('entities') || [];
        if (id?.startsWith('new_')) {
            await offlineDb.setCache('entities', [...cached, mockEntity]);
        } else {
            await offlineDb.setCache('entities', cached.map((e: any) => e.id === id ? mockEntity : e));
        }
        return mockEntity;
    }

    const dbData = toSnakeCase(entityToSave);
    if (dbData.company_id === 'unassigned_company') dbData.company_id = null;
    
    // Stringify nested objects for TEXT columns (skip arrays for Postgres array columns)
    for (const key in dbData) {
      if (dbData[key] !== null && typeof dbData[key] === 'object' && !Array.isArray(dbData[key]) && !(dbData[key] instanceof Date)) {
        dbData[key] = JSON.stringify(dbData[key]);
      }
    }

    let query;
    if (id && !id.startsWith('new_')) {
      query = supabase.from('entities').update(dbData).eq('id', id);
    } else {
      query = supabase.from('entities').insert({ ...dbData, id: id?.startsWith('new_') ? `ent_${Date.now()}` : id });
    }
    const { data, error } = await query.select().single();
    if (error) {
      console.error('Supabase error saving entity:', error);
      throw error;
    }
    const savedEntity: Entity = toCamelCase(data);

    // Automatic Site Responsibility Matrix & User Site Allocation Propagation
    // Only for sites without a matrix row: an existing row's incharges / active
    // status are managed on the matrix page and must not be reset to defaults.
    try {
      const matrixSiteName = (entity.name || savedEntity.name || '').trim();
      const { data: existingMatrix } = await supabase
        .from('site_responsibility_matrix')
        .select('id')
        .eq('site_name', matrixSiteName)
        .limit(1);
      if (existingMatrix && existingMatrix.length > 0) return savedEntity;

      let operatingComp = 'PIFS';
      if (entity.companyId) {
        const structure = (await offlineDb.getCache('organization_structure')) || [];
        const matchedComp = (structure as any[]).flatMap(g => g.companies || []).find(c => c.id === entity.companyId);
        if (matchedComp?.name) {
          operatingComp = normalizeCompanyShortName(matchedComp.name);
        }
      }
      if (!operatingComp || operatingComp === 'PIFS') {
        const op = (entity.billingControls?.operatingCompany || (entity as any).operatingCompany || (entity as any).companyName || '').toUpperCase();
        if (op) operatingComp = normalizeCompanyShortName(op);
      }

      const sitePayload: Partial<SiteResponsibilityMatrix> = {
        siteName: entity.name || savedEntity.name,
        siteId: savedEntity.id || entity.id,
        billingCompany: operatingComp,
        billingCycle: entity.billingControls?.billingCycle || (entity as any).billingCycle || '3rd Billing Cycle',
        billingLegalName: entity.billingName || (entity as any).billingLegalName || entity.name,
        unitsCount: entity.siteManagement?.unitCount || (entity as any).unitsCount || null,
        takeoverDate: entity.siteTakeoverDate || (entity as any).takeoverDate || null,
        gstin: entity.gstNumber || null,
        pan: entity.panNumber || null,
        opsManagerName: (entity as any).opsManager || (entity as any).opsManagerName || entity.siteManagement?.opsManager || entity.siteManagement?.keyAccountManager || (entity as any).managerName || 'Sandeep B',
        hrInchargeName: (entity as any).hrIncharge || (entity as any).hrInchargeName || entity.siteManagement?.hrIncharge || 'Poojashree S',
        accountsInchargeName: (entity as any).accountsIncharge || (entity as any).accountsInchargeName || entity.siteManagement?.accountsIncharge || 'Arpitha Nair',
        siteManagerName: (entity as any).siteManager || (entity as any).siteManagerName || entity.siteManagement?.siteManager || null,
        fieldOfficerName: (entity as any).fieldOfficer || (entity as any).fieldOfficerName || entity.siteManagement?.fieldOfficer || null,
        isActive: entity.isActive !== false
      };

      await api.upsertSiteResponsibility(sitePayload);
    } catch (matrixErr) {
      console.warn('[API] Non-critical warning auto-syncing site matrix on saveEntity:', matrixErr);
    }

    return savedEntity;
  },
  deleteEntity: async (id: string): Promise<void> => {
    const { error } = await supabase.from('entities').delete().eq('id', id);
    if (error) throw error;

    try {
      const cachedMatrix = (await offlineDb.getCache('site_responsibility_matrix')) || [];
      const match = cachedMatrix.find((m: any) => m.siteId === id || m.id === id);
      if (match) {
        await api.deleteSiteResponsibility(match.id);
      }
    } catch (e) {
      console.warn('[API] Warning deleting site matrix mapping for deleted entity:', e);
    }
  },
  saveSiteConfiguration: async (organizationId: string, config: SiteConfiguration): Promise<void> => {
    const status = await Network.getStatus();
    if (!status.connected) {
        await offlineDb.addToOutbox({ table_name: 'site_configurations', action: 'UPDATE', payload: { organizationId, config } });
        const cached = await offlineDb.getCache('site_configurations') || [];
        await offlineDb.setCache('site_configurations', cached.map((c: any) => c.organizationId === organizationId ? config : c));
        return;
    }

    const { data, error } = await supabase.from('site_configurations').upsert({
      organization_id: organizationId,
      config_data: config
    }, { onConflict: 'organization_id' });
    if (error) throw error;
  },
  getSiteConfigurations: async (): Promise<SiteConfiguration[]> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = await supabase.from('site_configurations').select('*');
        if (error) throw error;
        const formatted = (data || []).map(row => ({
          ...toCamelCase(row.config_data),
          organizationId: row.organization_id
        }));
        await offlineDb.setCache('site_configurations', formatted);
        return formatted;
      } catch (err) {
        console.warn('Failed to fetch site configurations from cloud, falling back to cache');
      }
    }
    return await offlineDb.getCache('site_configurations') || [];
  },
  bulkUploadOrganizations: async (orgs: Organization[]): Promise<{ count: number }> => {
    const { count, error } = await supabase.from('organizations').upsert(toSnakeCase(orgs), { onConflict: 'id' });
    if (error) throw error;
    return { count: count || 0 };
  },
  getTaskGroups: async (): Promise<TaskGroup[]> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = await supabase.from('app_modules').select('*');
        if (error) throw error;
        const formatted = (data || []).map(toCamelCase);
        await offlineDb.setCache('app_modules', formatted);
        return formatted as TaskGroup[];
      } catch (err) {
        console.warn('Failed to fetch access tasks from cloud, falling back to cache');
      }
    }
    return (await offlineDb.getCache('app_modules') || []) as TaskGroup[];
  },
  saveTaskGroups: async (taskGroups: TaskGroup[]): Promise<void> => {
    // A full replacement is complex, upsert is simplest for now.
    const { error } = await supabase.from('app_modules').upsert(toSnakeCase(taskGroups));
    if (error) throw error;
  },
  getRoles: async (): Promise<Role[]> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = await supabase.from('roles').select('*');
        if (error) throw error;
        const normalizeRoleDisplayName = (name?: string) => {
          if (!name) return name;
          return name
            .replace(/\bExcitative\b/gi, 'Executive')
            .replace(/\bExc\b/gi, 'Executive')
            .replace(/\bOnboaring\b/gi, 'Onboarding');
        };
        const formatted = (data || []).map((row: any) => {
          const r = toCamelCase(row);
          if (r.displayName) r.displayName = normalizeRoleDisplayName(r.displayName);
          return r;
        });
        await offlineDb.setCache('roles', formatted);
        return formatted;
      } catch (err) {
        console.warn('Failed to fetch roles from cloud, falling back to cache');
      }
    }
    return await offlineDb.getCache('roles') || [];
  },
  saveRoles: async (roles: Role[]): Promise<void> => {
    const { error } = await supabase.from('roles').upsert(toSnakeCase(roles));
    if (error) throw error;
  },
  deleteRole: async (roleId: string): Promise<void> => {
    const { error } = await supabase.from('roles').delete().eq('id', roleId);
    if (error) throw error;
    try {
      const cached = (await offlineDb.getCache('roles')) || [];
      const updated = cached.filter((r: Role) => r.id !== roleId);
      await offlineDb.setCache('roles', updated);
    } catch {
      // offlineDb cache update optional
    }
  },

  saveHTYardAudit: async (auditData: { activeAudit: any; equipmentInstances: any[]; responses: any; snagItems: any[] }): Promise<void> => {
    const record = {
      id: auditData.activeAudit.id,
      site_name: auditData.activeAudit.siteName,
      reference_number: auditData.activeAudit.referenceNumber,
      audit_date: auditData.activeAudit.auditDate,
      client_division: auditData.activeAudit.clientDivision,
      status: auditData.activeAudit.status || 'Draft',
      auditor_name: auditData.activeAudit.auditorName || 'Field Engineer',
      equipment_instances: auditData.equipmentInstances,
      responses: auditData.responses,
      snag_items: auditData.snagItems,
      duplicated_stages: auditData.activeAudit.duplicatedStages || {},
      audit_logs: auditData.activeAudit.auditLogs || [],
      updated_at: new Date().toISOString()
    };

    // Always keep localStorage as a quick tertiary mirror (pre-existing behaviour)
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem('paradigm_ht_yard_active_audit', JSON.stringify(auditData));
        const rawList = localStorage.getItem('paradigm_ht_yard_audits_list');
        const existingList = rawList ? JSON.parse(rawList) : [];
        const updatedList = [auditData, ...existingList.filter((a: any) => a.activeAudit?.id !== auditData.activeAudit?.id)];
        localStorage.setItem('paradigm_ht_yard_audits_list', JSON.stringify(updatedList));
      }
    } catch { /* non-fatal */ }

    // Save with unified offline-aware wrapper (supports offline queue & conflict detection)
    await saveOfflineAware({
      table: 'ht_yard_audits',
      record,
      baseUpdatedAt: auditData.activeAudit?.updatedAt,
      onlineSave: async (clean) => {
        const res = await supabase.from('ht_yard_audits').upsert(clean, { onConflict: 'id' });
        unwrap(res);
      },
    });
  },

  getAllHTYardAudits: async (): Promise<any[]> => {
    // ── Offline path: serve from IDB ───────────────────────────────────────────
    if (isOfflineEnabled() && !_isOfflineOnline()) {
      const cached = await getCachedHtYardAudits();
      if (cached.length > 0) {
        return cached.map((first) => ({
          activeAudit: {
            id: first.id,
            siteName: first.site_name,
            referenceNumber: first.reference_number,
            auditDate: first.audit_date,
            clientDivision: first.client_division,
            status: first.status,
            auditorName: (first as any).auditor_name || 'Field Engineer',
            duplicatedStages: (first as any).duplicated_stages || {},
            auditLogs: (first as any).audit_logs || [],
            updatedAt: (first as any).updated_at
          },
          equipmentInstances: first.equipment_instances || [],
          responses: first.responses || {},
          snagItems: first.snag_items || []
        }));
      }
      // IDB empty — fall back to localStorage
      const cachedList = typeof window !== 'undefined' ? localStorage.getItem('paradigm_ht_yard_audits_list') : null;
      if (cachedList) { try { return JSON.parse(cachedList); } catch { return []; } }
      return [];
    }

    // ── Online path (unchanged, with write-through) ─────────────────────────
    try {
      const { data, error } = await supabase.from('ht_yard_audits').select('*').order('updated_at', { ascending: false });
      if (!error && data && data.length > 0) {
        // Write-through to IDB for offline reads
        data.forEach((row: any) => cacheHtYardAudit(row as OfflineHTYardAuditRecord).catch(() => {}));
        const cloudAudits = data.map((first: any) => ({
          activeAudit: {
            id: first.id,
            siteName: first.site_name,
            referenceNumber: first.reference_number,
            auditDate: first.audit_date,
            clientDivision: first.client_division,
            status: first.status,
            auditorName: first.auditor_name || 'Field Engineer',
            duplicatedStages: first.duplicated_stages || {},
            auditLogs: first.audit_logs || [],
            createdAt: first.created_at,
            updatedAt: first.updated_at
          },
          equipmentInstances: first.equipment_instances || [],
          responses: first.responses || {},
          snagItems: first.snag_items || []
        }));

        // Merge any local-only drafts that haven't synced yet
        try {
          const rawLocal = typeof window !== 'undefined' ? localStorage.getItem('paradigm_ht_yard_audits_list') : null;
          if (rawLocal) {
            const localList: any[] = JSON.parse(rawLocal);
            const cloudIds = new Set(cloudAudits.map(c => c.activeAudit.id));
            const unpushedLocal = localList.filter(l => l.activeAudit?.id && !cloudIds.has(l.activeAudit.id));
            return [...cloudAudits, ...unpushedLocal];
          }
        } catch { /* non-fatal */ }

        return cloudAudits;
      }
    } catch (err) {
      console.warn('[API] Failed to fetch HT Yard audits list from cloud, checking IDB then localStorage');
    }
    // IDB fallback
    if (isOfflineEnabled()) {
      const cached = await getCachedHtYardAudits();
      if (cached.length > 0) return cached.map((first: any) => ({
        activeAudit: {
          id: first.id,
          siteName: first.site_name,
          referenceNumber: first.reference_number,
          auditDate: first.audit_date,
          clientDivision: first.client_division,
          status: first.status,
          auditorName: (first as any).auditor_name || 'Field Engineer',
          duplicatedStages: (first as any).duplicated_stages || {},
          auditLogs: (first as any).audit_logs || [],
          updatedAt: (first as any).updated_at
        },
        equipmentInstances: first.equipment_instances || [],
        responses: first.responses || {},
        snagItems: first.snag_items || []
      }));
    }
    // Final localStorage fallback (legacy)
    if (typeof window !== 'undefined') {
      const cachedList = localStorage.getItem('paradigm_ht_yard_audits_list');
      if (cachedList) { try { return JSON.parse(cachedList); } catch (e) { return []; } }
      const activeSingle = localStorage.getItem('paradigm_ht_yard_active_audit');
      if (activeSingle) { try { return [JSON.parse(activeSingle)]; } catch (e) { return []; } }
    }
    return [];
  },

  getHTYardAudits: async (): Promise<any | null> => {
    const list = await (api.getAllHTYardAudits ? api.getAllHTYardAudits() : []);
    if (list.length > 0) {
      const todayStr = new Date().toISOString().split('T')[0];
      const todayAudit = list.find((a: any) => a.activeAudit?.auditDate === todayStr);
      return todayAudit || list[0];
    }
    return null;
  },

  deleteHTYardAudit: async (auditId: string): Promise<void> => {
    try {
      if (typeof window !== 'undefined') {
        const rawList = localStorage.getItem('paradigm_ht_yard_audits_list');
        const existingList = rawList ? JSON.parse(rawList) : [];
        const updatedList = existingList.filter((a: any) => a.activeAudit?.id !== auditId);
        localStorage.setItem('paradigm_ht_yard_audits_list', JSON.stringify(updatedList));

        const activeSingle = localStorage.getItem('paradigm_ht_yard_active_audit');
        if (activeSingle) {
          try {
            const parsed = JSON.parse(activeSingle);
            if (parsed.activeAudit?.id === auditId) {
              if (updatedList.length > 0) {
                localStorage.setItem('paradigm_ht_yard_active_audit', JSON.stringify(updatedList[0]));
              } else {
                localStorage.removeItem('paradigm_ht_yard_active_audit');
              }
            }
          } catch (err) {
            console.debug('Failed to parse active single audit', err);
          }
        }
      }
      // ── Offline path ─────────────────────────────────────────────────────────
      if (isOfflineEnabled() && !_isOfflineOnline()) {
        await deleteHtYardAuditFromCache(auditId);
        const { cancelPendingInsert } = await import('./offline/outbox');
        const wasCancelled = await cancelPendingInsert(auditId);
        if (!wasCancelled) {
          await _offlineEnqueue({
            id: auditId,
            tableName: 'ht_yard_audits',
            action: 'DELETE',
            payload: { id: auditId },
          });
        }
        return;
      }

      // ── Online path ──────────────────────────────────────────────────────────
      deleteHtYardAuditFromCache(auditId).catch(() => {});
      const { error } = await supabase.from('ht_yard_audits').delete().eq('id', auditId);
      if (error) console.warn('[API] ht_yard_audits delete fallback:', error.message);
    } catch (err) {
      console.warn('[API] Error deleting HT Yard audit:', err);
    }
  },

  // ─── PPM Executions API ───────────────────────────────────────────────────

  savePPMExecution: async (record: PPMExecutionRecord): Promise<void> => {
    // Tertiary mirror to localStorage
    try {
      if (typeof window !== 'undefined') {
        const rawList = localStorage.getItem('paradigm_ppm_audits_list');
        const existingList = rawList ? JSON.parse(rawList) : [];
        const updatedList = [record, ...existingList.filter((a: any) => a.id !== record.id)];
        localStorage.setItem('paradigm_ppm_audits_list', JSON.stringify(updatedList));
      }
    } catch { /* non-fatal */ }

    // ── Offline path ─────────────────────────────────────────────────────────
    if (isOfflineEnabled() && !_isOfflineOnline()) {
      await cachePpmExecution(record);
      await _offlineEnqueue({
        id: record.id,
        tableName: 'ppm_executions',
        action: 'INSERT',
        payload: record as unknown as Record<string, unknown>,
      });
      console.log(`[API] PPM execution queued offline (id=${record.id})`);
      return;
    }

    // ── Online path ──────────────────────────────────────────────────────────
    try {
      cachePpmExecution(record).catch(() => {});
      const { error } = await supabase.from('ppm_executions').upsert(record);
      if (error) console.warn('[API] ppm_executions upsert cloud fallback:', error.message);
    } catch (err) {
      console.warn('[API] Error saving PPM execution:', err);
    }
  },

  getAllPPMExecutions: async (): Promise<PPMExecutionRecord[]> => {
    if (isOfflineEnabled() && !_isOfflineOnline()) {
      return getCachedPpmExecutions();
    }
    try {
      const { data, error } = await supabase.from('ppm_executions').select('*').order('updated_at', { ascending: false });
      if (!error && data) {
        data.forEach((row: any) => cachePpmExecution(row as PPMExecutionRecord).catch(() => {}));
        return data as PPMExecutionRecord[];
      }
    } catch (err) {
      console.warn('[API] Failed to fetch PPM executions from cloud, falling back to IDB');
    }
    return getCachedPpmExecutions();
  },

  deletePPMExecution: async (id: string): Promise<void> => {
    if (isOfflineEnabled() && !_isOfflineOnline()) {
      await deletePpmExecutionFromCache(id);
      const { cancelPendingInsert } = await import('./offline/outbox');
      const wasCancelled = await cancelPendingInsert(id);
      if (!wasCancelled) {
        await _offlineEnqueue({ id, tableName: 'ppm_executions', action: 'DELETE', payload: { id } });
      }
      return;
    }
    const { error } = await supabase.from('ppm_executions').delete().eq('id', id);
    if (error) console.warn('[API] ppm_executions delete error:', error.message);
    deletePpmExecutionFromCache(id).catch(() => {});
  },

  ensureRoleExists: async (roleId: string, displayName: string, templateRoleId: string = 'technician'): Promise<void> => {
    try {
      const { data: existing } = await supabase.from('roles').select('id').eq('id', roleId).maybeSingle();
      if (existing) return;

      const { data: template } = await supabase.from('roles').select('permissions').eq('id', templateRoleId).maybeSingle();
      const permissions = template?.permissions || ['view_profile', 'view_own_attendance', 'view_mobile_nav_home', 'view_mobile_nav_profile'];

      const newRole: Role = { id: roleId, displayName: displayName, permissions: permissions };
      await supabase.from('roles').upsert(toSnakeCase([newRole]));
    } catch (err) {
      console.error('[API] Role auto-creation failed:', err);
    }
  },
  getHolidays: async (): Promise<Holiday[]> => {
    const { data, error } = await supabase.from('holidays').select('*');
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },
  addHoliday: async (holiday: Omit<Holiday, 'id'>): Promise<Holiday> => {
    const { data, error } = await supabase.from('holidays').insert(toSnakeCase(holiday)).select().single();
    if (error) throw error;
    return toCamelCase(data);
  },
  removeHoliday: async (id: string): Promise<void> => {
    const { error } = await supabase.from('holidays').delete().eq('id', id);
    if (error) throw error;
  },
  getAttendanceEvents: async (userId: string, start: string, end: string): Promise<AttendanceEvent[]> => {
    await ensureSupabaseAuthSession();
    const status = await Network.getStatus();
    const isConnected = status.connected || (typeof window !== 'undefined' && window.navigator.onLine);
    if (isConnected) {
      try {
        const query = supabase.from('attendance_events')
          .select('*')
          .eq('user_id', userId)
          .gte('timestamp', start)
          .lte('timestamp', end)
          .order('timestamp', { ascending: true });
        
        const data = await withTimeout(fetchAll<any>(query), 15000, 'Fetch attendance events timed out');
        const formatted = (data || []).map(toCamelCase);
        // Cache per user/period might be too much, but we can cache recent ones
        await offlineDb.setCache(`attendance_${userId}_${start.split('T')[0]}`, formatted);
        return formatted;
      } catch (err) {
        console.warn('Failed to fetch attendance events from cloud, falling back to cache');
      }
    }
    const { getOfflineAttendanceEvents } = await import('./offline/attendanceOfflineService');
    const offlineEvents = await getOfflineAttendanceEvents(userId, start, end);
    if (offlineEvents && offlineEvents.length > 0) {
      return offlineEvents as any;
    }
    return await offlineDb.getCache(`attendance_${userId}_${start.split('T')[0]}`) || [];
  },
  getAllAttendanceEvents: async (start: string, end: string): Promise<AttendanceEvent[]> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        // Split long ranges into weekly windows fetched a few at a time. One query paged
        // 1,000 rows after another (with ever deeper offsets) took most of a month's load time.
        const startMs = new Date(start).getTime();
        const endMs = new Date(end).getTime();
        const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
        const windows: Array<{ from: string; to: string; last: boolean }> = [];
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs - startMs > WINDOW_MS) {
          for (let t = startMs; t < endMs; t += WINDOW_MS) {
            const next = Math.min(t + WINDOW_MS, endMs);
            windows.push({ from: new Date(t).toISOString(), to: new Date(next).toISOString(), last: next >= endMs });
          }
          // Keep the caller's exact bounds on the outer edges.
          windows[0].from = start;
          windows[windows.length - 1].to = end;
        } else {
          windows.push({ from: start, to: end, last: true });
        }
        const parts = await mapWithConcurrency(windows, 3, w => {
          let q = supabase.from('attendance_events')
            .select('*')
            .gte('timestamp', w.from);
          // Windows are half-open so a punch on a boundary is fetched exactly once.
          q = w.last ? q.lte('timestamp', w.to) : q.lt('timestamp', w.to);
          return fetchAll<any>(q.order('timestamp', { ascending: true }));
        });
        const formatted = parts.flat().map(toCamelCase);
        await offlineDb.setCache(`attendance_all_${start.split('T')[0]}`, formatted);
        return formatted;
      } catch (err) {
        console.warn('Failed to fetch all attendance events from cloud, falling back to cache', err);
      }
    }
    const cacheKey = `attendance_all_${start.split('T')[0]}`;
    const cache = await offlineDb.getCacheWithMeta(cacheKey);
    if (cache && Array.isArray(cache.value)) {
        return cache.value.map((e: any) => ({
            ...e,
            isCached: true,
            cachedAt: cache.timestamp
        }));
    }
    return [];
  },
  getAutoClosedMissedPunchesCount: async (userId: string, startTs: string, endTs: string): Promise<number> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { count, error } = await supabase
          .from('attendance_events')
          .select('*', { count: 'exact', head: true })
          .eq('user_id', userId)
          .gte('timestamp', startTs)
          .lte('timestamp', endTs)
          .or('checkout_note.ilike.%auto closed%,checkout_note.ilike.%with out applying correction%');
        if (error) throw error;
        return count || 0;
      } catch (err) {
        console.error('Failed to get auto-closed count:', err);
      }
    }
    return 0;
  },
  getAttendanceEventsForUsers: async (userIds: string[], start: string, end: string): Promise<AttendanceEvent[]> => {
    if (!userIds || userIds.length === 0) return [];
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        // Chunk user ids and fetch the chunks in parallel: one query for every user
        // pages through all rows one after another, which made month reports slow.
        const USER_CHUNK = 40;
        const chunks: string[][] = [];
        for (let i = 0; i < userIds.length; i += USER_CHUNK) chunks.push(userIds.slice(i, i + USER_CHUNK));
        const results = await mapWithConcurrency(chunks, 3, chunkIds => fetchAll<any>(
          supabase.from('attendance_events')
            .select('id, user_id, timestamp, type, work_type, latitude, longitude, location_id, location_name, device_id, checkout_note, attachment_url, is_manual, created_by, reason, is_ot, battery_level, device_name, ip_address, network_type, source, steps, travel_distance, cctv_log_id')
            .in('user_id', chunkIds)
            .gte('timestamp', start)
            .lte('timestamp', end)
            .order('timestamp', { ascending: true })
        ));
        const formatted = results.flat().map(toCamelCase);
        if (chunks.length > 1) {
          formatted.sort((a: any, b: any) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
        }
        return formatted;
      } catch (err) {
        console.warn('Failed to fetch events for users, returning empty', err);
      }
    }
    return [];
  },
  getAttendanceDashboardData: async (startDate: Date, endDate: Date, currentDate: Date, timezone: string = 'UTC') => {
    const { data, error } = await supabase.rpc('get_attendance_dashboard_data', {
      start_date_iso: format(startDate, 'yyyy-MM-dd'),
      end_date_iso: format(endDate, 'yyyy-MM-dd'),
      current_date_iso: format(currentDate, 'yyyy-MM-dd'),
      p_timezone: timezone,
    });
    if (error) throw new Error('Could not load attendance dashboard data from the database function.');
    return data;
  },
  /**
   * Insert an attendance event.  The event may optionally include a
   * `locationId` if the user checked in/out within a geofenced location.
   * The caller should send latitude/longitude regardless of whether a
   * location was detected; this preserves the original coordinates for
   * auditing and reverse geocoding.
   *
   * @param event An attendance event without an id.  Accepts optional
   *              latitude, longitude, locationId, and locationName properties.
   */
  addAttendanceEvent: async (event: Omit<AttendanceEvent, 'id'>): Promise<void> => {
    // Automatically populate device metadata if not provided
    try {
      const { getCurrentDevice } = await import('./deviceService');
      const currentDevice = await getCurrentDevice();
      if (currentDevice) {
        if (!event.deviceName) event.deviceName = currentDevice.deviceName;
        if (!event.batteryLevel && currentDevice.deviceInfo?.batteryLevel !== undefined) {
          event.batteryLevel = currentDevice.deviceInfo.batteryLevel;
        }
        if (!event.ipAddress && currentDevice.deviceInfo?.ipAddress) {
          event.ipAddress = currentDevice.deviceInfo.ipAddress;
        }
        if (!event.networkType && currentDevice.deviceInfo?.connectionType) {
          event.networkType = currentDevice.deviceInfo.connectionType;
        }
        if (!event.source) {
          event.source = currentDevice.deviceType;
        }
      }
    } catch (err) {
      console.warn('[addAttendanceEvent] Failed to resolve current device info:', err);
    }

    if (!event.source) {
      event.source = 'app';
    }

    // Deduplication Guard: Prevent duplicate punch-out events inserted within 2 minutes for the same user
    if (event.type === 'punch-out' || event.type === 'site-ot-out' || event.type === 'site-out') {
      try {
        const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();
        const { data: recentOuts } = await supabase
          .from('attendance_events')
          .select('id, timestamp, type')
          .eq('user_id', event.userId)
          .eq('type', event.type)
          .gte('timestamp', twoMinutesAgo)
          .limit(1);

        if (recentOuts && recentOuts.length > 0) {
          console.warn('[addAttendanceEvent] Duplicate punch-out event detected within 2 minutes. Skipping redundant insert.');
          return;
        }
      } catch (dedupErr) {
        // Continue if check fails
      }
    }

    const status = await Network.getStatus();
    const isConnected = status.connected || (typeof window !== 'undefined' && window.navigator.onLine);
    if (!isConnected) {
      const { recordOfflineAttendancePunch } = await import('./offline/attendanceOfflineService');
      await recordOfflineAttendancePunch({
        userId: event.userId,
        type: event.type as any,
        timestamp: event.timestamp,
        latitude: event.latitude,
        longitude: event.longitude,
        locationId: event.locationId,
        siteId: event.siteId,
        notes: event.notes,
      });
      return;
    }
    // DEDUPLICATION GUARD: Prevent double-write when the network is slow.
    //
    // `withTimeout` uses Promise.race(). If the DB insert takes longer than
    // the timeout, the timeout rejects first, but the Supabase insert is still
    // executing in the background and WILL commit. If we then queue it in the
    // outbox, the sync service will insert it a second time → duplicate rows.
    //
    // Fix: attach a `.then()` directly to the raw Supabase promise BEFORE the
    // race starts. This callback fires as soon as the server responds (success
    // or DB-level error), independent of the timeout. We can then check this
    // flag in the catch to distinguish "timed out but already inserted" from
    // "genuinely failed".
    let insertConfirmed = false;
    const insertPromise = (supabase
      .from('attendance_events')
      .insert(toSnakeCase(event)) as any)
      .then((result: any) => {
        // Only mark confirmed if Supabase itself did not return an error
        if (!result.error) insertConfirmed = true;
        return result;
      });

    try {
      const result = (await withTimeout(
        insertPromise,
        8000,
        'Attendance submission timed out'
      )) as any;
      if (result.error) throw result.error;
      // Success — no fallback needed.
    } catch (err: any) {
      if (insertConfirmed) {
        // Server confirmed the insert but the response arrived after the timeout.
        // The row is already in the database — do NOT add to outbox.
        console.warn('[Attendance] Insert confirmed after timeout. Skipping outbox to prevent duplicate entry.');
        return;
      }
      // Refused by the late-arrival rule (DB trigger enforce_late_arrival_gate): a real rejection,
      // not a connectivity problem, so never queue it for retry. Re-show the gate instead.
      if (String(err?.message || '').includes('LATE_ARRIVAL_BLOCKED')) {
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('late-arrival-blocked'));
        throw new Error(String(err.message).replace(/^.*LATE_ARRIVAL_BLOCKED:\s*/, ''));
      }
      console.warn('Failed to submit attendance to cloud, saving to outbox:', err.message);
      // Only queue in outbox if the insert genuinely failed (not just slow).
      const { recordOfflineAttendancePunch } = await import('./offline/attendanceOfflineService');
      await recordOfflineAttendancePunch({
        userId: event.userId,
        type: event.type as any,
        timestamp: event.timestamp,
        latitude: event.latitude,
        longitude: event.longitude,
        locationId: event.locationId,
        siteId: event.siteId,
        notes: event.notes,
      });
      return;
    }
  },

  deleteAttendanceEvent: async (eventId: string): Promise<void> => {
    const { error } = await supabase
      .from('attendance_events')
      .delete()
      .eq('id', eventId);
    if (error) throw error;
  },

  updateActiveSessionSteps: async (userId: string, steps: number): Promise<void> => {
    const today = new Date();
    const startOfDay = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).toISOString();
    
    // Find the latest active punch-in / site-in or current day event
    const { data: events, error: fetchError } = await supabase
      .from('attendance_events')
      .select('id, type')
      .eq('user_id', userId)
      .in('type', ['punch-in', 'site-in', 'site-ot-in', 'punch-out', 'site-out', 'site-ot-out'])
      .gte('timestamp', startOfDay)
      .order('timestamp', { ascending: false })
      .limit(1);

    if (fetchError) throw fetchError;
    if (!events || events.length === 0) return;

    const { error: updateError } = await supabase
      .from('attendance_events')
      .update({ steps })
      .eq('id', events[0].id);

    if (updateError) throw updateError;
  },

  addRoutePoint: async (point: Omit<RoutePoint, 'id'>): Promise<void> => {
    // 1. Save locally first (marked as unsynced initially)
    const localPoint = await saveRoutePointLocally(point.userId, point, false);

    const status = await Network.getStatus();
    if (!status.connected) {
      console.log('[RouteTracking] Network offline; kept route point locally.');
      return;
    }
    
    try {
      // 2. Attempt to write to Supabase
      const { error } = await supabase
        .from('route_history')
        .insert(toSnakeCase(point));
      
      if (error) throw error;

      // 3. Mark as synced locally if Supabase write succeeds
      await markRoutePointsAsSynced(point.userId, [localPoint.id]);
    } catch (err: any) {
      // 4. Catch errors gracefully (e.g. schema issues, RLS policies)
      console.warn('[RouteTracking] Failed to write route point to Supabase. Kept locally.', err.message || err);
      // Do not throw or propagate error, keeping background execution stable
    }
  },

  getRoutePoints: async (userId: string, start: string, end: string): Promise<RoutePoint[]> => {
    let remotePoints: RoutePoint[] = [];
    
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const fetchRemote = async (): Promise<RoutePoint[]> => {
          const allData: any[] = [];
          let from = 0;
          const pageSize = 1000;
          let hasMore = true;
          while (hasMore) {
            const { data, error } = await supabase
              .from('route_history')
              .select('*')
              .eq('user_id', userId)
              .gte('timestamp', start)
              .lte('timestamp', end)
              .order('timestamp', { ascending: true })
              .range(from, from + pageSize - 1);
            
            if (error) throw error;
            if (!data || data.length === 0) {
              hasMore = false;
              break;
            }
            allData.push(...data);
            if (data.length < pageSize || allData.length >= 15000) {
              hasMore = false;
              break;
            }
            from += pageSize;
          }
          return allData.map(toCamelCase) as RoutePoint[];
        };

        remotePoints = await withTimeout(fetchRemote(), 6000, 'Fetch route points timed out');
      } catch (err) {
        console.warn('[RouteTracking] Failed to fetch route points from Supabase, using local cache only.', err);
      }
    }

    // Load local cached points
    const localPoints = await getLocalRoutePoints(userId, start, end);

    // Merge and deduplicate by timestamp (closest approximation since local/remote IDs might differ)
    const mergedMap = new Map<string, RoutePoint>();
    
    // Add remote points first
    for (const p of remotePoints) {
      mergedMap.set(p.timestamp, p);
    }
    
    // Overlay local points (overwrite or add if not present)
    for (const p of localPoints) {
      mergedMap.set(p.timestamp, p);
    }

    return Array.from(mergedMap.values()).sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );
  },

  /**
   * @param columns Columns to select. Reports that only compute travel distance should pass
   *   ROUTE_POINT_TRAVEL_COLUMNS: a month of GPS points is tens of thousands of rows, and
   *   selecting every column multiplies the download size.
   */
  getRoutePointsForUsers: async (userIds: string[], start: string, end: string, columns: string = '*'): Promise<RoutePoint[]> => {
    if (!userIds || userIds.length === 0) return [];
    
    let remotePoints: RoutePoint[] = [];
    const status = await Network.getStatus();
    
    if (status.connected) {
      try {
        const pageSize = 1000;
        // Chunk user ids: a single .in() with hundreds of UUIDs overflows the
        // request URL, and a shared row cap starved most users of route points
        // (monthly travel KM / footstep deductions came out as 0 in snapshots).
        const userChunkSize = 25;
        const maxRowsPerChunk = 100000;
        const fetchChunk = async (chunkIds: string[]): Promise<any[]> => {
          const chunkData: any[] = [];
          let from = 0;
          let chunkRows = 0;
          while (true) {
            const { data, error } = await supabase
              .from('route_history')
              .select(columns)
              .in('user_id', chunkIds)
              .gte('timestamp', start)
              .lte('timestamp', end)
              .order('timestamp', { ascending: true })
              .range(from, from + pageSize - 1);

            if (error) throw error;
            if (!data || data.length === 0) break;
            chunkData.push(...data);
            chunkRows += data.length;
            if (data.length < pageSize || chunkRows >= maxRowsPerChunk) break;
            from += pageSize;
          }
          return chunkData;
        };
        // Fetch user chunks a few at a time instead of strictly one after another.
        const chunks: string[][] = [];
        for (let i = 0; i < userIds.length; i += userChunkSize) chunks.push(userIds.slice(i, i + userChunkSize));
        const chunkResults = await mapWithConcurrency(chunks, 3, fetchChunk);
        remotePoints = chunkResults.flat().map(toCamelCase) as RoutePoint[];
      } catch (err) {
        console.warn('[RouteTracking] Failed to fetch route points for users from Supabase.', err);
      }
    }

    // Load local points for all requested users
    // Only users with points saved on this device have local keys (normally just the
    // signed-in user): list the keys once instead of once per user.
    let localPoints: RoutePoint[] = [];
    try {
      const { keys } = await Preferences.keys();
      const localKeys = keys.filter(k => k.startsWith('local_route_points_'));
      const usersWithLocal = localKeys.length === 0
        ? []
        : userIds.filter(uid => localKeys.some(k => k.startsWith(`local_route_points_${uid}_`)));
      localPoints = (
        await Promise.all(usersWithLocal.map(userId => getLocalRoutePoints(userId, start, end)))
      ).flat();
    } catch (err) {
      console.warn('[RouteTracking] Failed to read local route points.', err);
    }

    // Merge and deduplicate by user_id + timestamp
    const mergedMap = new Map<string, RoutePoint>();
    
    for (const p of remotePoints) {
      mergedMap.set(`${p.userId}_${p.timestamp}`, p);
    }
    for (const p of localPoints) {
      mergedMap.set(`${p.userId}_${p.timestamp}`, p);
    }

    return Array.from(mergedMap.values()).sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );
  },

  syncLocalRoutePoints: async (userId: string): Promise<{ successCount: number; failedCount: number }> => {
    return await pushLocalPointsToSupabase(userId);
  },

  requestAttendanceUnlock: async (reason: string, targetUserId?: string): Promise<void> => {
    const { data: { session } } = await supabase.auth.getSession();
    const effectiveUserId = targetUserId || session?.user?.id;
    if (!effectiveUserId) throw new Error('Not authenticated');

    const { error } = await supabase
      .from('attendance_unlock_requests')
      .insert({
        user_id: effectiveUserId,
        reason,
        status: 'pending',
        requested_at: new Date().toISOString()
      });
    if (error) throw error;
  },

  getAttendanceUnlockRequests: async (managerId?: string): Promise<AttendanceUnlockRequest[]> => {
    const query = supabase
      .from('attendance_unlock_requests')
      .select('*, user:user_id(name, photo_url, reporting_manager_id, reporting_manager_2_id, reporting_manager_3_id)')
      .eq('status', 'pending')
      .order('requested_at', { ascending: false });
      
    const { data, error } = await query;
    if (error) throw error;
    
    let filteredData = data;
    if (managerId) {
        const approvees = await resolveApproveeIds(managerId);
        filteredData = filteredData.filter((row: any) => approvesFor(approvees, row.user, row.user_id, managerId));
    }
    
    return filteredData.map((row: any) => ({
      id: row.id,
      userId: row.user_id,
      userName: row.user?.name || 'Unknown',
      userPhoto: processUrlsForDisplay(row.user?.photo_url),
      reason: row.reason,
      status: row.status,
      requestedAt: row.requested_at,
      managerId: row.manager_id,
      respondedAt: row.responded_at,
      rejectionReason: row.rejection_reason
    }));
  },

  respondToUnlockRequest: async (requestId: string, status: 'approved' | 'rejected', rejectionReason?: string): Promise<void> => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user) throw new Error('Not authenticated');

    const updates: any = {
      status,
      manager_id: session.user.id,
      responded_at: new Date().toISOString()
    };
    
    if (status === 'rejected' && rejectionReason) {
      updates.rejection_reason = rejectionReason;
    }

    const { data: updatedReq, error } = await supabase
      .from('attendance_unlock_requests')
      .update(updates)
      .eq('id', requestId)
      .select('user_id')
      .single();
      
    if (error) throw error;

    // Send notification to the employee that their unlock request was approved/rejected
    if (updatedReq?.user_id) {
      try {
        const actionMsg = status === 'approved' 
          ? 'Your attendance punch unlock request has been approved. You can now punch.'
          : `Your attendance punch unlock request was rejected.${rejectionReason ? ` Reason: ${rejectionReason}` : ''}`;
          
        await supabase.from('notifications').insert({
          user_id: updatedReq.user_id,
          message: actionMsg,
          type: status === 'approved' ? 'info' : 'warning',
          link_to: '/profile',
          severity: 'Medium',
          metadata: {
            isSelfNotification: true,
            unlockRequestId: requestId,
            status,
            approverId: session.user.id
          }
        });
      } catch (notifErr) {
        console.warn('Failed to dispatch unlock response notification:', notifErr);
      }
    }
  },
  
  checkUnlockStatus: async (targetUserId?: string): Promise<number> => {
    const { data: { session } } = await supabase.auth.getSession();
    const effectiveUserId = targetUserId || session?.user?.id;
    if (!effectiveUserId) return 0;
    
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const status = await Network.getStatus();
    
    if (status.connected) {
      try {
        const { data, error } = (await withTimeout(
          supabase
            .from('attendance_unlock_requests')
            .select('id')
            .eq('user_id', effectiveUserId)
            .eq('status', 'approved')
            .gte('requested_at', startOfDay(new Date()).toISOString())
            .lte('requested_at', endOfDay(new Date()).toISOString()) as any,
          10000,
          'Unlock status check timed out'
        )) as any;

        const { data: leaveData, error: leaveError } = (await withTimeout(
          supabase
            .from('leave_requests')
            .select('id, status, approval_history')
            .eq('user_id', effectiveUserId)
            .eq('leave_type', 'Blue Leave Work')
            .eq('start_date', today) as any,
          10000,
          'Leave status check timed out'
        )) as any;

        if (!error && !leaveError) {
          const approvedLeaves = (leaveData || []).filter((l: any) => {
            if (l.status === 'approved') return true;
            const history = l.approval_history || l.approvalHistory;
            const historyArr = Array.isArray(history) ? history : [];
            return historyArr.length > 0;
          });
          const count = (data?.length || 0) + approvedLeaves.length;
          await offlineDb.setCache(`unlock_count_${effectiveUserId}_${today}`, count);
          return count;
        }
      } catch (err) {
        console.warn('Failed to check unlock status from cloud, falling back to cache');
      }
    }
    
    return await offlineDb.getCache(`unlock_count_${effectiveUserId}_${today}`) || 0;
  },

  /** Count total unlock requests (pending + approved) made today — used to enforce daily max. */
  getDailyUnlockRequestCount: async (targetUserId?: string): Promise<number> => {
    const { data: { session } } = await supabase.auth.getSession();
    const effectiveUserId = targetUserId || session?.user?.id;
    if (!effectiveUserId) return 0;

    const today = new Date().toISOString().split('T')[0];
    const status = await Network.getStatus();
    
    if (status.connected) {
      try {
        const { data, error } = (await withTimeout(
          supabase
            .from('attendance_unlock_requests')
            .select('id')
            .eq('user_id', effectiveUserId)
            .in('status', ['pending', 'approved'])
            .gte('requested_at', startOfDay(new Date()).toISOString())
            .lte('requested_at', endOfDay(new Date()).toISOString()) as any,
          10000,
          'Daily unlock request count check timed out'
        )) as any;

        if (!error) {
          const count = data?.length || 0;
          await offlineDb.setCache(`daily_unlock_count_${effectiveUserId}_${today}`, count);
          return count;
        }
      } catch (err) {
        console.warn('Failed to check daily unlock request count from cloud, falling back to cache');
      }
    }
    
    return await offlineDb.getCache(`daily_unlock_count_${effectiveUserId}_${today}`) || 0;
  },

  getMyUnlockRequest: async (targetUserId?: string): Promise<AttendanceUnlockRequest | null> => {
    const { data: { session } } = await supabase.auth.getSession();
    const effectiveUserId = targetUserId || session?.user?.id;
    if (!effectiveUserId) return null;
    
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    
    // 1. Check for active/pending/approved Blue Leave Work requests for today
    const { data: leaveData } = await supabase
      .from('leave_requests')
      .select('*')
      .eq('user_id', effectiveUserId)
      .eq('leave_type', 'Blue Leave Work')
      .eq('start_date', today)
      .limit(1)
      .maybeSingle();

    if (leaveData) {
      const history = leaveData.approval_history || leaveData.approvalHistory;
      const historyArr = Array.isArray(history) ? history : [];
      const hasRm1Approved = leaveData.status === 'approved' || historyArr.length > 0;
      
      return {
        id: leaveData.id,
        userId: leaveData.user_id,
        userName: '',
        requestedAt: leaveData.created_at || leaveData.start_date,
        reason: leaveData.reason || '',
        status: hasRm1Approved ? 'approved' : leaveData.status === 'rejected' ? 'rejected' : 'pending',
      } as any;
    }

    // 2. Fallback to standard unlock requests
    const { data, error } = await supabase
      .from('attendance_unlock_requests')
      .select('*')
      .eq('user_id', effectiveUserId)
      .gte('requested_at', startOfDay(new Date()).toISOString())
      .order('requested_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) return null;
    return data ? toCamelCase(data) : null;
  },

  /**
   * Manually trigger missed check-outs for configured staff.
   * Identifies users with selected roles/groups who checked in today but have no check-out.
   * Records a check-out at 19:00 (7 PM), logs it, and notifies appropriate users.
   */
  async triggerMissedCheckouts(settings?: AttendanceSettings): Promise<{ count: number }> {
    const { data: { session } } = await supabase.auth.getSession();
    const { data, error } = await supabase.functions.invoke('trigger-missed-checkouts', {
      body: { 
        manual: true,
        settings: settings ? toSnakeCase(settings) : undefined
      },
      headers: {
        Authorization: `Bearer ${session?.access_token || ''}`
      }
    });

    if (error) {
      console.error('Edge Function Error:', error);
      throw error;
    }

    // The function returns a report. We sum the usersProcessed across all groups for the UI count.
    let totalProcessed = 0;
    if (data?.groups) {
      Object.values(data.groups).forEach((g: any) => {
        if (g.usersProcessed) totalProcessed += g.usersProcessed;
      });
    }

    return { count: totalProcessed };
  },

  /**
   * Retrieve all geofenced locations.  Returns an array of Location
   * objects with camelCased keys.
   */
  /**
   * Retrieve all defined geofenced locations.  In addition to the base
   * fields stored on the locations table, this query joins the
   * `users` table to fetch the name of the user that created the
   * location.  The resulting records include a `createdByName` field
   * which will be undefined if no creator is stored or the creator
   * record is not found.  This helper returns camel‑cased keys.
   */
  getLocations: async (): Promise<Location[]> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = (await withTimeout(
          supabase
            .from('locations')
            .select('*, created_at, created_by_user:created_by (id, name)')
            .order('created_at', { ascending: false }) as any,
          15000,
          'Fetch locations timed out'
        )) as any;
        if (error) throw error;

        const formatted = (data || []).map((raw: any) => {
          const camel = toCamelCase(raw) as any;
          const createdByUser = camel.createdByUser as { id?: string; name?: string } | undefined;
          const createdByName = createdByUser?.name || undefined;
          const { createdByUser: _omit, ...rest } = camel;
          return { ...rest, createdByName } as Location;
        });

        await offlineDb.setCache('locations', formatted);
        return formatted;
      } catch (err) {
        console.warn('Failed to fetch locations from cloud, falling back to cache');
      }
    }

    return await offlineDb.getCache('locations') || [];
  },

  /**
   * Retrieve locations assigned to a user.  This joins user_locations
   * and locations to return full Location records.  Only assignments
   * where user_id matches are returned (enforced by RLS).  Admins can
   * override by specifying a different userId.
   */
  getUserLocations: async (userId: string): Promise<Location[]> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = (await withTimeout(
          supabase
            .from('user_locations')
            .select('location_id:location_id (*), id')
            .eq('user_id', userId) as any,
          15000,
          'Fetch user locations timeout'
        )) as any;
        if (error) throw error;

        const formatted = (data || []).map((row: any) => {
          const loc = row.location_id || {};
          return toCamelCase(loc);
        }) as Location[];

        await offlineDb.setCache(`user_locations_${userId}`, formatted);
        return formatted;
      } catch (err) {
        console.warn('Failed to fetch user locations from cloud, falling back to cache');
      }
    }

    return await offlineDb.getCache(`user_locations_${userId}`) || [];
  },

  /**
   * Create a new geofenced location.  Returns the inserted Location
   * record.  The caller must provide name, latitude, longitude and
   * radius.  createdBy is optional and will be stored if provided.
   */
  createLocation: async (loc: {
    name?: string | null;
    latitude: number;
    longitude: number;
    radius: number;
    /** Optional pre‑computed address for this location */
    address?: string | null;
    createdBy?: string | null;
    kioskPin?: string | null;
  }): Promise<Location> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      const offlineId = `loc_offline_${Date.now()}`;
      const offlineLoc = { ...loc, id: offlineId, createdAt: new Date().toISOString() } as Location;
      await offlineDb.addToOutbox({ table_name: 'locations', action: 'INSERT', payload: loc });
      
      const cached = await offlineDb.getCache('locations') || [];
      await offlineDb.setCache('locations', [...cached, offlineLoc]);
      return offlineLoc;
    }

    // Convert camelCased keys to snake_cased for Supabase
    const payload = toSnakeCase(loc);
    const { data, error } = await supabase
      .from('locations')
      .insert(payload)
      .select('*')
      .maybeSingle();
    if (error) throw error;
    return data ? toCamelCase(data) as Location : null as any;
  },

  /**
   * Assign an existing location to a user.  This creates a row in
   * user_locations.  Only the id of the new assignment is returned.
   */
  assignLocationToUser: async (userId: string, locationId: string): Promise<void> => {
    const { error } = await supabase
      .from('user_locations')
      .insert({ user_id: userId, location_id: locationId });
    if (error) throw error;
  },

  /**
   * Update an existing location by ID.  Accepts a partial set of
   * fields (name, latitude, longitude, radius, address).  Returns the
   * updated Location record.
   */
  updateLocation: async (id: string, updates: {
    name?: string | null;
    latitude?: number;
    longitude?: number;
    radius?: number;
    address?: string | null;
    kioskPin?: string | null;
  }): Promise<Location> => {
    const payload = toSnakeCase(updates);
    const { data, error } = await supabase
      .from('locations')
      .update(payload)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw error;
    return data ? toCamelCase(data) as Location : null as any;
  },

  /**
   * Delete a location by ID.  Cascading deletes remove any
   * user_locations referencing this location.  Returns void.
   */
  deleteLocation: async (id: string): Promise<void> => {
    // First, manually remove any user assignments to prevent foreign key constraint violations
    // if the database doesn't have ON DELETE CASCADE set up for this relationship.
    const { error: unlinkError } = await supabase
      .from('user_locations')
      .delete()
      .eq('location_id', id);
      
    if (unlinkError) {
      console.warn('Failed to unlink users from location, continuing with delete attempt:', unlinkError);
    }

    const { error } = await supabase
      .from('locations')
      .delete()
      .eq('id', id);
      
    if (error) throw error;
  },

  /**
   * Remove a user->location assignment.  Deletes the row from
   * user_locations for the given userId and locationId.
   */
  unassignLocationFromUser: async (userId: string, locationId: string): Promise<void> => {
    const { error } = await supabase
      .from('user_locations')
      .delete()
      .match({ user_id: userId, location_id: locationId });
    if (error) throw error;
  },

  /**
   * Upload a company logo to the dedicated `logo` bucket.  Returns the
   * public URL of the uploaded image.  The caller should persist
   * this URL in the application settings so it can be used as the
   * active or default logo.  A unique filename is generated to avoid
   * overwriting existing objects.
   */
  uploadLogo: async (file: File): Promise<string> => {
    const fileExt = file.name.split('.').pop() || 'png';
    const fileName = `${Date.now()}_${file.name}`;
    const filePath = `${fileName}`;
    
    // Ensure the logo bucket exists
    await api.ensureBucket(LOGO_BUCKET);
    const { error: uploadError } = await supabase.storage.from(LOGO_BUCKET).upload(filePath, file, { upsert: true });
    if (uploadError) throw uploadError;
    const { data: { publicUrl } } = supabase.storage.from(LOGO_BUCKET).getPublicUrl(filePath);
    return publicUrl;
  },

  /**
   * Fetch all logos stored in the `logo` bucket.  Returns an array of
   * objects with `name` and `url` for each file.  This is useful for
   * listing available logos in the interface settings modal.
   */
  getLogos: async (): Promise<{ name: string; url: string }[]> => {
    const { data, error } = await supabase.storage.from(LOGO_BUCKET).list('', { limit: 100, sortBy: { column: 'name', order: 'asc' } });
    if (error) throw error;
    return (data || []).map(obj => {
      const { data: { publicUrl } } = supabase.storage.from(LOGO_BUCKET).getPublicUrl(obj.name);
      return { name: obj.name, url: getProxyUrl(publicUrl) };
    });
  },

  /**
   * Delete a logo from the `logo` bucket by its filename.  Returns void
   * on success.  The caller should remove any references to this logo
   * in settings.  If the file does not exist, this call is a no-op.
   */
  deleteLogo: async (fileName: string): Promise<void> => {
    const { error } = await supabase.storage.from(LOGO_BUCKET).remove([fileName]);
    if (error) throw error;
  },

  /**
   * Upload a background image to the `background` bucket for use in the
   * login carousel.  Returns the public URL of the uploaded image.
   */
  uploadBackground: async (file: File): Promise<string> => {
    const fileExt = file.name.split('.').pop() || 'png';
    const fileName = `${Date.now()}_${file.name}`;
    const filePath = `${fileName}`;
    const { error: uploadError } = await supabase.storage.from(BACKGROUND_BUCKET).upload(filePath, file, { upsert: true });
    if (uploadError) throw uploadError;
    const { data: { publicUrl } } = supabase.storage.from(BACKGROUND_BUCKET).getPublicUrl(filePath);
    return getProxyUrl(publicUrl);
  },

  /**
   * Fetch all background images from the `background` bucket.  Returns
   * an array of objects with `name` and `url` for each file.
   */
  getBackgroundImages: async (): Promise<{ name: string; url: string }[]> => {
    const { data, error } = await supabase.storage.from(BACKGROUND_BUCKET).list('', { limit: 100, sortBy: { column: 'name', order: 'asc' } });
    if (error) throw error;
    return (data || []).map(obj => {
      const { data: { publicUrl } } = supabase.storage.from(BACKGROUND_BUCKET).getPublicUrl(obj.name);
      return { name: obj.name, url: getProxyUrl(publicUrl) };
    });
  },

  /**
   * Delete a background image by filename from the `background` bucket.
   */
  deleteBackground: async (fileName: string): Promise<void> => {
    const { error } = await supabase.storage.from(BACKGROUND_BUCKET).remove([fileName]);
    if (error) throw error;
  },
  getAttendanceSettings: async (): Promise<AttendanceSettings> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = (await withTimeout(
          supabase.from('settings').select('attendance_settings').eq('id', 'singleton').maybeSingle() as any,
          10000,
          'Fetch attendance settings timed out'
        )) as any;
        if (!error && data?.attendance_settings) {
          const formatted = toCamelCase(data.attendance_settings) as AttendanceSettings;
          await offlineDb.setCache('attendance_settings', formatted);
          return formatted;
        }
      } catch (err) {
        console.warn('Failed to fetch attendance settings from cloud, falling back to cache');
      }
    }

    const cached = await offlineDb.getCache('attendance_settings');
    if (cached) return cached;
    
    // Fallback: in-memory store
    try {
      const { useSettingsStore } = await import('../store/settingsStore');
      const storeSettings = useSettingsStore.getState().attendance;
      if (storeSettings && Object.keys(storeSettings).length > 0) {
        return storeSettings;
      }
    } catch {
      // Ignore
    }

    throw new Error('Attendance settings are not available offline. Please connect once to sync settings.');
  },
  saveAttendanceSettings: async (settings: AttendanceSettings): Promise<void> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'settings', action: 'SAVE_SETTINGS', payload: { id: 'singleton', attendance_settings: settings } });
      return;
    }

    // Ensure we are upserting with the correct ID and data structure
    const { error } = await supabase
      .from('settings')
      .upsert(
        {
          id: 'singleton',
          attendance_settings: toSnakeCase(settings)
        },
        { onConflict: 'id' }
      );

    if (error) {
      console.error("Error saving attendance settings:", error);
      throw error;
    }
  },
  saveApiSettings: async (settings: any): Promise<void> => {
    const processedSettings = { ...settings };

    const { error } = await supabase
      .from('settings')
      .upsert(
        {
          id: 'singleton',
          api_settings: toSnakeCase(processedSettings)
        },
        { onConflict: 'id' }
      );
    if (error) {
      console.error("Error saving API settings:", error);
      throw error;
    }
  },
  saveAddressSettings: async (settings: any): Promise<void> => {
    const { error } = await supabase
      .from('settings')
      .upsert(
        {
          id: 'singleton',
          address_settings: toSnakeCase(settings)
        },
        { onConflict: 'id' }
      );
    if (error) {
      console.error("Error saving address settings:", error);
      throw error;
    }
  },
  saveGeminiApiSettings: async (settings: any): Promise<void> => {
    await saveProtectedSetting('gemini_api_settings', toSnakeCase(settings));
  },
  saveKycApiSettings: async (settings: any): Promise<void> => {
    await saveProtectedSetting('kyc_api_settings', toSnakeCase(settings));
  },
  saveEsignApiSettings: async (settings: any): Promise<void> => {
    await saveProtectedSetting('esign_api_settings', toSnakeCase(settings));
  },
  saveOfflineOcrSettings: async (settings: any): Promise<void> => {
    const { error } = await supabase
      .from('settings')
      .upsert({ id: 'singleton', offline_ocr_settings: toSnakeCase(settings) }, { onConflict: 'id' });
    if (error) throw error;
  },
  savePerfiosApiSettings: async (settings: any): Promise<void> => {
    await saveProtectedSetting('perfios_api_settings', toSnakeCase(settings));
  },
  saveOtpSettings: async (settings: any): Promise<void> => {
    const { error } = await supabase
      .from('settings')
      .upsert({ id: 'singleton', otp_settings: toSnakeCase(settings) }, { onConflict: 'id' });
    if (error) throw error;
  },
  saveSiteManagementSettings: async (settings: any): Promise<void> => {
    const { error } = await supabase
      .from('settings')
      .upsert({ id: 'singleton', site_management_settings: toSnakeCase(settings) }, { onConflict: 'id' });
    if (error) throw error;
  },
  saveNotificationSettings: async (settings: any): Promise<void> => {
    const { error } = await supabase
      .from('settings')
      .upsert({ id: 'singleton', notification_settings: toSnakeCase(settings) }, { onConflict: 'id' });
    if (error) throw error;
  },
  saveVoipSettings: async (settings: any): Promise<void> => {
    const { error } = await supabase
      .from('settings')
      .upsert({ id: 'singleton', voip_settings: toSnakeCase(settings) }, { onConflict: 'id' });
    if (error) throw error;
  },

  // ═══ Email Configuration APIs ═══════════════════════════════════════════

  getEmailConfig: async (): Promise<any> => {
    // email_config can't be selected directly (it holds the SMTP password); get_app_settings()
    // includes the password only for admins, who are also the only ones allowed to save it.
    const { data, error } = await supabase.rpc('get_app_settings');
    if (error) throw error;
    if (!data?.email_config) return null;
    return toCamelCase(data.email_config);
  },

  saveEmailConfig: async (config: any): Promise<void> => {
    await saveProtectedSetting('email_config', toSnakeCase(config));
  },

  // ═══ Enrollment & Onboarding Policy Rules APIs ═════════════════════════

  getEnrollmentRules: async (): Promise<EnrollmentRules> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = (await withTimeout(
          supabase.from('settings').select('enrollment_rules').eq('id', 'singleton').maybeSingle() as any,
          10000,
          'Fetch enrollment rules timed out'
        )) as any;
        if (!error && data?.enrollment_rules) {
          const formatted = deserializeEnrollmentRules(data.enrollment_rules);
          await offlineDb.setCache('enrollment_rules', formatted);
          return formatted;
        }
      } catch (err) {
        console.warn('Failed to fetch enrollment rules from cloud, falling back to cache:', err);
      }
    }

    const cached = await offlineDb.getCache('enrollment_rules');
    if (cached) return cached;
    return emptyEnrollmentRules;
  },

  saveEnrollmentRules: async (rules: EnrollmentRules): Promise<void> => {
    const status = await Network.getStatus();
    const serialized = serializeEnrollmentRules(rules);

    // Update local cache immediately
    await offlineDb.setCache('enrollment_rules', rules);

    if (!status.connected) {
      await offlineDb.addToOutbox({
        table_name: 'settings',
        action: 'SAVE_ENROLLMENT_RULES',
        payload: { id: 'singleton', enrollment_rules: serialized }
      });
      return;
    }

    const { error } = await supabase
      .from('settings')
      .upsert(
        {
          id: 'singleton',
          enrollment_rules: serialized
        },
        { onConflict: 'id' }
      );

    if (error) {
      console.error('Error saving enrollment rules to Supabase:', error);
      throw error;
    }
  },

  sendTestEmail: async (testEmail: string): Promise<void> => {
    // Read the saved config only to check it and show the sender in the message; the server
    // loads the SMTP credentials itself, so the password is not sent from the browser.
    const { data: settings, error: settingsError } = await supabase.rpc('get_app_settings');
    if (settingsError) throw settingsError;

    const config = settings?.email_config;
    if (!config?.user || !config?.pass) {
      throw new Error('SMTP not configured. Please save your email configuration first.');
    }

    const { data: { session } } = await supabase.auth.getSession();
    const response = await fetch(getApiUrl('/api/send-email'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session?.access_token || ''}`,
      },
      body: JSON.stringify({
        to: testEmail,
        subject: '✅ Paradigm FMS — Test Email',
        triggerType: 'manual',
        html: `<div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e5e7eb;">
          <div style="background: linear-gradient(135deg, #059669, #047857); padding: 32px; text-align: center;">
            <h1 style="color: white; margin: 0; font-size: 22px;">✅ Email Configuration Working!</h1>
          </div>
          <div style="padding: 32px;">
            <p style="color: #374151; font-size: 14px; line-height: 1.7;">
              Your SMTP email configuration is working correctly.<br/>
              Emails will be sent from: <strong>${config.from_email || config.user}</strong><br/>
              Replies will be sent to: <strong>${config.reply_to || config.from_email || config.user}</strong>
            </p>
            <div style="margin-top: 20px; padding: 16px; background: #f0fdf4; border-radius: 10px; border: 1px solid #bbf7d0;">
              <p style="margin: 0; font-size: 13px; color: #166534;">✓ SMTP connection verified<br/>✓ Authentication successful<br/>✓ Email delivery confirmed</p>
            </div>
          </div>
          <div style="background: #f9fafb; padding: 16px 32px; text-align: center; border-top: 1px solid #e5e7eb;">
            <p style="margin: 0; font-size: 11px; color: #9ca3af;">Sent by Paradigm FMS — ${new Date().toLocaleString()}</p>
          </div>
        </div>`,
      })
    });

    if (!response.ok) {
      const err = await response.json();
      throw new Error(err.error || 'Test email failed');
    }
  },

  sendReportEmail: async (payload: ReportEmailPayload): Promise<void> => {
    // Without smtpConfig the server loads the saved SMTP settings itself (getSmtpConfig in
    // api/send-email.ts), so the SMTP password never has to reach the browser.
    const smtpConfig = payload.smtpConfig;

    const { data: { session } } = await supabase.auth.getSession();
    const response = await fetch(getApiUrl('/api/send-email'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session?.access_token || ''}`,
      },
      body: JSON.stringify({
        ...payload,
        smtpConfig
      })
    });

    if (!response.ok) {
       const err = await response.json();
       throw new Error(err.error || 'Failed to send report email');
    }

    // Optional: Log the manual trigger if needed
    if (payload.triggerType === 'manual') {
       const user = useAuthStore.getState().user;
       await supabase.from('email_logs').insert({
          recipient_email: Array.isArray(payload.to) ? payload.to.join(', ') : payload.to,
          subject: payload.subject,
          status: 'sent',
          trigger_type: 'manual',
          metadata: {
             reportType: payload.reportType,
             triggeredBy: user?.name || user?.email,
             attachmentCount: payload.attachments?.length || 0
          }
       });
    }
  },

  // ═══ Email Templates APIs ═══════════════════════════════════════════════

  getEmailTemplates: async (): Promise<any[]> => {
    const { data, error } = await supabase
      .from('email_templates')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  saveEmailTemplate: async (template: any): Promise<any> => {
    const payload = toSnakeCase(template);
    if (template.id) {
      const { data, error } = await supabase
        .from('email_templates')
        .update({ ...payload, updated_at: new Date().toISOString() })
        .eq('id', template.id)
        .select()
        .single();
      if (error) throw error;
      return toCamelCase(data);
    } else {
      const { data, error } = await supabase
        .from('email_templates')
        .insert(payload)
        .select()
        .single();
      if (error) throw error;
      return toCamelCase(data);
    }
  },

  deleteEmailTemplate: async (id: string): Promise<void> => {
    const { error } = await supabase.from('email_templates').delete().eq('id', id);
    if (error) throw error;
  },

  // ═══ Email Schedule Rules APIs ══════════════════════════════════════════

  getEmailScheduleRules: async (): Promise<any[]> => {
    const { data, error } = await supabase
      .from('email_schedule_rules')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  saveEmailScheduleRule: async (rule: any): Promise<any> => {
    const payload = toSnakeCase(rule);
    if (rule.id) {
      const { data, error } = await supabase
        .from('email_schedule_rules')
        .update({ ...payload, last_sent_at: null, updated_at: new Date().toISOString() })
        .eq('id', rule.id)
        .select()
        .single();
      if (error) throw error;
      return toCamelCase(data);
    } else {
      payload.created_by = useAuthStore.getState().user?.id;
      const { data, error } = await supabase
        .from('email_schedule_rules')
        .insert(payload)
        .select()
        .single();
      if (error) throw error;
      return toCamelCase(data);
    }
  },

  deleteEmailScheduleRule: async (id: string): Promise<void> => {
    const { error } = await supabase.from('email_schedule_rules').delete().eq('id', id);
    if (error) throw error;
  },

  testEmailScheduleRule: async (ruleId: string, testEmail?: string): Promise<void> => {
    const { data: { session } } = await supabase.auth.getSession();
    
    // Call the Vercel API runner (server-side generation)
    const response = await fetch(getApiUrl('/api/send-email'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session?.access_token || ''}`,
      },
      body: JSON.stringify({ 
        ruleId, 
        test: true,
        testEmail: testEmail
      })
    });


    if (!response.ok) {
      const text = await response.text();
      let errorMessage = 'Failed to trigger test email';
      try {
        const err = JSON.parse(text);
        errorMessage = err.error || errorMessage;
      } catch (err) {
        console.debug('Failed to parse error response text', err);
      }
      throw new Error(errorMessage);
    }
  },

  triggerPendingLeaveReminders: async (ccEmail = 'sudhan@paradigmfms.com'): Promise<{ sentCount: number; managersCount: number; message?: string }> => {
    const { data: { session } } = await supabase.auth.getSession();
    const response = await fetch(getApiUrl('/api/send-email'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session?.access_token || ''}`,
      },
      body: JSON.stringify({
        reportType: 'manager_pending_leave_reminder',
        triggerType: 'manual',
        cc: ccEmail ? [ccEmail] : [],
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      let errorMessage = 'Failed to send pending leave reminders';
      try {
        const err = JSON.parse(text);
        errorMessage = err.error || errorMessage;
      } catch {
        // ignore parse error
      }
      throw new Error(errorMessage);
    }

    return await response.json();
  },

  // ═══ Unified Job Runner APIs ═══════════════════════════════════════════════
  runJobNow: async (jobType: 'broadcast' | 'automated' | 'email', jobId: string | number): Promise<any> => {
    const res = await fetch(getApiUrl('/api/jobs/run-now'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobType, jobId: String(jobId) })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to trigger job');
    return data;
  },

  toggleJobActive: async (jobType: 'automated' | 'email', jobId: string | number, isActive: boolean): Promise<any> => {
    const res = await fetch(getApiUrl('/api/jobs/toggle-active'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobType, jobId: String(jobId), isActive })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to toggle job state');
    return data;
  },

  // ═══ Email Logs APIs ═══════════════════════════════════════════════════

  getEmailLogs: async (filter?: { ruleId?: string; status?: string }): Promise<any[]> => {
    let query = supabase
      .from('email_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    
    if (filter?.ruleId) query = query.eq('rule_id', filter.ruleId);
    if (filter?.status) query = query.eq('status', filter.status);

    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  // ═══ SMTP Account Pool APIs ═════════════════════════════════════════════

  getSmtpAccounts: async (): Promise<any[]> => {
    const { data, error } = await supabase
      .from('smtp_accounts_usage')
      .select('*')
      .order('created_at', { ascending: true });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  saveSmtpAccount: async (account: Partial<any>): Promise<any> => {
    const rawPayload: any = {
      name: account.name?.trim(),
      email: (account.email || '').trim().toLowerCase(),
      host: account.host || 'smtp.gmail.com',
      port: account.port || 465,
      secure: account.secure !== undefined ? account.secure : true,
      fromName: account.fromName || 'Paradigm FMS',
      reportTypes: account.reportTypes || [],
      dailyLimit: account.dailyLimit || 2000,
      isActive: account.isActive !== undefined ? account.isActive : true,
    };
    if (account.appPassword) {
      rawPayload.appPassword = account.appPassword.replace(/\s+/g, '');
    }
    const payload = toSnakeCase(rawPayload);


    if (account.id) {
      const { data, error } = await supabase
        .from('smtp_accounts')
        .update(payload)
        .eq('id', account.id)
        .select()
        .single();
      if (error) throw error;
      return toCamelCase(data);
    } else {
      const { data, error } = await supabase
        .from('smtp_accounts')
        .insert(payload)
        .select()
        .single();
      if (error) throw error;
      return toCamelCase(data);
    }
  },

  deleteSmtpAccount: async (id: string): Promise<void> => {
    const { error } = await supabase.from('smtp_accounts').delete().eq('id', id);
    if (error) throw error;
  },

  testSmtpAccount: async (accountId: string, testEmail: string): Promise<void> => {
    const { data, error } = await supabase
      .from('smtp_accounts')
      .select('*')
      .eq('id', accountId)
      .single();
    if (error || !data) throw new Error('SMTP account not found');

    const { data: { session } } = await supabase.auth.getSession();
    const response = await fetch(getApiUrl('/api/send-email'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session?.access_token || ''}`,
      },
      body: JSON.stringify({
        to: [testEmail],
        subject: `✅ SMTP Test — ${data.name}`,
        html: `<div style="font-family:sans-serif;max-width:500px;margin:20px auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;"><h2 style="color:#065f46;margin:0 0 16px">SMTP Connection Verified ✅</h2><p style="color:#475569;margin:0 0 12px;">This is a test email from your <strong>${data.name}</strong> SMTP account.</p><table style="width:100%;font-size:13px;color:#64748b;"><tr><td style="padding:4px 0"><strong>Account:</strong></td><td>${data.name}</td></tr><tr><td style="padding:4px 0"><strong>From:</strong></td><td>${data.email}</td></tr><tr><td style="padding:4px 0"><strong>Host:</strong></td><td>${data.host}:${data.port}</td></tr><tr><td style="padding:4px 0"><strong>Daily Limit:</strong></td><td>${data.daily_limit}</td></tr><tr><td style="padding:4px 0"><strong>Report Types:</strong></td><td>${(data.report_types || []).join(', ') || 'None assigned'}</td></tr></table><p style="margin:16px 0 0;font-size:12px;color:#94a3b8;">Sent by Paradigm FMS SMTP Pool</p></div>`,
        smtpConfig: {
          host: data.host || 'smtp.gmail.com',
          port: data.port || 465,
          secure: data.secure !== false,
          user: data.email,
          pass: data.app_password,
          fromEmail: data.email,
          fromName: data.from_name || data.name || 'Paradigm FMS',
        },
        triggerType: 'manual',
      })
    });
    if (!response.ok) {
      const text = await response.text();
      let msg = 'SMTP test failed';
      try { msg = JSON.parse(text).error || msg; } catch { msg = text.substring(0, 150) || msg; }
      throw new Error(msg);
    }
  },

  resetSmtpDailyCounters: async (): Promise<void> => {
    const today = new Date().toISOString().substring(0, 10);
    const { error } = await supabase
      .from('smtp_accounts')
      .update({ sent_today: 0, last_reset_at: today })
      .lt('last_reset_at', today);
    if (error) throw error;
  },

  sendEmail: async (params: { to: string | string[]; cc?: string[]; subject: string; html: string; attachments?: any[] }): Promise<void> => {
    // No smtpConfig: the server uses the saved SMTP settings (the password is not readable
    // from the browser for non-admins).
    const { data: { session } } = await supabase.auth.getSession();
    const response = await fetch(getApiUrl('/api/send-email'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session?.access_token || ''}`,
      },
      body: JSON.stringify(params)
    });
    if (!response.ok) {
      const text = await response.text();
      let errorMessage = response.statusText || 'Failed to send email';
      try {
        const err = JSON.parse(text);
        errorMessage = err.error || errorMessage;
      } catch (e) {
        errorMessage = text.substring(0, 150) || errorMessage;
      }
      throw new Error(errorMessage);
    }
  },

  getRecurringHolidays: async (): Promise<RecurringHolidayRule[]> => {
    const { data, error } = await supabase.from('recurring_holidays').select('*');
    if (error) throw error;
    return (data || []).map(row => ({
      id: row.id,
      type: row.role_type,
      day: row.day,
      n: row.occurrence,
      name: row.name || undefined,
      eligibleRoles: Array.isArray(row.eligible_roles) ? row.eligible_roles : (row.eligible_roles ? JSON.parse(row.eligible_roles) : [])
    }));
  },

  addRecurringHoliday: async (rule: RecurringHolidayRule): Promise<RecurringHolidayRule> => {
    const dbRule: any = {
      role_type: rule.type || 'office',
      day: rule.day,
      occurrence: rule.n,
    };
    if (rule.name) dbRule.name = rule.name;
    if (rule.eligibleRoles && rule.eligibleRoles.length > 0) {
      dbRule.eligible_roles = rule.eligibleRoles;
    }
    const { data, error } = await supabase.from('recurring_holidays').insert(dbRule).select().single();
    if (error) throw error;
    return {
      id: data.id,
      type: data.role_type,
      day: data.day,
      n: data.occurrence,
      name: data.name || undefined,
      eligibleRoles: Array.isArray(data.eligible_roles) ? data.eligible_roles : []
    };
  },

  deleteRecurringHoliday: async (id: string): Promise<void> => {
    const { error } = await supabase.from('recurring_holidays').delete().eq('id', id);
    if (error) throw error;
  },
  createAssignment: async (officerId: string, siteId: string, date: string): Promise<void> => {
    // 1. Create a task for the officer
    const site = (await api.getOrganizations()).find(o => o.id === siteId);
    await api.createTask({
      name: `Visit ${site?.shortName || 'site'} for verification`,
      description: `Perform on-site duties and verification tasks for ${site?.shortName}.`,
      dueDate: date,
      priority: 'Medium',
      assignedToId: officerId,
    });

    // 2. Persist the assignment state
    const { error } = await supabase.from('site_assignments').insert({
      officer_id: officerId,
      site_id: siteId,
      assignment_date: date
    });
    if (error && error.code !== '23505') throw error; // Ignore duplicates
  },
  getCachedLeaveBalance: (userId: string, asOfDate?: string): LeaveBalance | null => {
    const cacheKey = `${userId}_${asOfDate || 'default'}`;
    const cached = balanceMemoryCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }
    return null;
  },
  invalidateLeaveBalanceCache: (userId?: string) => {
    if (userId) {
      for (const key of balanceMemoryCache.keys()) {
        if (key.startsWith(`${userId}_`)) balanceMemoryCache.delete(key);
      }
    } else {
      balanceMemoryCache.clear();
    }
  },
  /**
   * @param prefetched Data loaded in bulk by getLeaveBalancesForUsers. When given, no queries run
   *   for this employee and the same rules below are applied to the bulk data.
   */
  getLeaveBalancesForUser: async (userId: string, asOfDate?: string, prefetched?: LeaveBalancePrefetch): Promise<LeaveBalance> => {
    const isSignedInUser = (id: string) => useAuthStore.getState().user?.id === id;
    const cacheKey = `${userId}_${asOfDate || 'default'}`;
    const cached = balanceMemoryCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt && cached.data?.earnedTotal !== 13.1) {
      return cached.data;
    }

    // Ensure Supabase Auth session is loaded into client memory before running RLS queries
    await ensureSupabaseAuthSession();

    const status = await Network.getStatus();
    if (!status.connected) {
      const offlineCached = (await offlineDb.getCache(`leave_balance_${userId}`)) as LeaveBalance | null;
      if (offlineCached && offlineCached.earnedTotal !== 13.1) {
        return { ...offlineCached, isStale: true };
      }
    }
    let settingsData: any = prefetched?.settingsData;
    let userData: any = prefetched?.userData;

    if (status.connected && !prefetched) {
      try {
        const [settingsRes, userRes] = (await withTimeout(
          Promise.all([
            sharedLookup('leave_balance_settings', 60_000, () =>
              supabase.from('settings').select('attendance_settings').eq('id', 'singleton').maybeSingle()),
            supabase.from('users')
              .select(LEAVE_BALANCE_USER_COLUMNS)
              .eq('id', userId)
              .single()
          ]) as any,
          15000,
          'Leave balance initial data fetch timed out'
        )) as any[];

        if (!settingsRes.error && settingsRes.data) {
          settingsData = settingsRes.data;
        }
        if (!userRes.error && userRes.data) {
          userData = withCompanyLocation(userRes.data);
          if (isSignedInUser(userId)) await offlineDb.setCache(`user_profile_leave_${userId}`, userData);
        }
      } catch (err) {
        console.warn('Failed to fetch leave settings/user from cloud:', err);
      }
    }

    if (!userData) {
      userData = await offlineDb.getCache(`user_profile_leave_${userId}`);
    }
    
    // Fallback 1: cached user from localStorage (contains full profile from previous session)
    if (!userData && typeof window !== 'undefined') {
      try {
        const cachedRaw = localStorage.getItem('paradigm:cachedUser');
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw);
          if (parsed && (parsed.id === userId || !userId)) {
            userData = {
              id: parsed.id,
              role_id: parsed.roleId || parsed.role || 'office_staff',
              role: { display_name: parsed.role || 'Office Staff' },
              earned_leave_opening_balance: parsed.earnedLeaveOpeningBalance ?? parsed.earned_leave_opening_balance ?? 0,
              earned_leave_opening_date: parsed.earnedLeaveOpeningDate || parsed.earned_leave_opening_date,
              sick_leave_opening_balance: parsed.sickLeaveOpeningBalance ?? parsed.sick_leave_opening_balance ?? 0,
              sick_leave_opening_date: parsed.sickLeaveOpeningDate || parsed.sick_leave_opening_date,
              child_care_leave_opening_balance: parsed.childCareLeaveOpeningBalance ?? parsed.child_care_leave_opening_balance ?? 0,
              child_care_leave_opening_date: parsed.childCareLeaveOpeningDate || parsed.child_care_leave_opening_date,
              comp_off_opening_balance: parsed.compOffOpeningBalance ?? parsed.comp_off_opening_balance ?? 0,
              comp_off_opening_date: parsed.compOffOpeningDate || parsed.comp_off_opening_date,
              floating_leave_opening_balance: parsed.floatingLeaveOpeningBalance ?? parsed.floating_leave_opening_balance ?? 0,
              floating_leave_opening_date: parsed.floatingLeaveOpeningDate || parsed.floating_leave_opening_date,
              joining_date: parsed.joiningDate || parsed.joining_date,
              gender: parsed.gender || 'male',
              created_at: parsed.createdAt || parsed.created_at,
              organization_name: parsed.organizationName || parsed.organization_name,
              society_name: parsed.societyName || parsed.society_name,
              society_id: parsed.societyId || parsed.society_id,
              location_id: parsed.locationId || parsed.location_id,
              location: parsed.location
            };
          }
        }
      } catch {
        // Ignore
      }
    }

    // Fallback 2: active user profile from authStore
    if (!userData) {
      try {
        const { useAuthStore } = await import('../store/authStore');
        const activeUser = useAuthStore.getState().user;
        if (activeUser && (activeUser.id === userId || !userId)) {
          userData = {
            id: activeUser.id,
            role_id: (activeUser as any).roleId || activeUser.role || 'office_staff',
            role: { display_name: activeUser.role || 'Office Staff' },
            earned_leave_opening_balance: (activeUser as any).earnedLeaveOpeningBalance ?? 0,
            earned_leave_opening_date: (activeUser as any).earnedLeaveOpeningDate,
            sick_leave_opening_balance: (activeUser as any).sickLeaveOpeningBalance ?? 0,
            sick_leave_opening_date: (activeUser as any).sickLeaveOpeningDate,
            child_care_leave_opening_balance: (activeUser as any).childCareLeaveOpeningBalance ?? 0,
            child_care_leave_opening_date: (activeUser as any).childCareLeaveOpeningDate,
            comp_off_opening_balance: (activeUser as any).compOffOpeningBalance ?? 0,
            comp_off_opening_date: (activeUser as any).compOffOpeningDate,
            floating_leave_opening_balance: (activeUser as any).floatingLeaveOpeningBalance ?? 0,
            floating_leave_opening_date: (activeUser as any).floatingLeaveOpeningDate,
            joining_date: (activeUser as any).joiningDate,
            gender: (activeUser as any).gender || 'male',
            created_at: (activeUser as any).createdAt,
            organization_name: (activeUser as any).organizationName,
            society_name: (activeUser as any).societyName,
            society_id: (activeUser as any).societyId,
            location_id: (activeUser as any).locationId,
            location: (activeUser as any).location
          };
        }
      } catch {
        // Ignore
      }
    }

    // Always get settings from cache if cloud fails
    if (!settingsData) {
      // Try 1: From initial_app_data bundle — extract only attendanceSettings sub-object
      const initialData = await offlineDb.getCache('initial_app_data');
      // initialData.settings is already toCamelCase'd: { attendanceSettings: {...}, enrollmentRules: ... }
      // We need { attendance_settings: <raw snake_case rules object> }
      const rawAttendance = initialData?.settings?.attendanceSettings || initialData?.settings?.attendance_settings;
      if (rawAttendance && typeof rawAttendance === 'object' && Object.keys(rawAttendance).length > 0) {
        settingsData = { attendance_settings: toSnakeCase(rawAttendance) };
      }
    }
    if (!settingsData) {
      // Try 2: From dedicated attendance_settings cache (populated by getAttendanceSettings)
      // This cache stores already-camelCase attendance rules directly (office/field/site keys)
      const cachedSettings = await offlineDb.getCache('attendance_settings');
      if (cachedSettings && typeof cachedSettings === 'object' && Object.keys(cachedSettings).length > 0) {
        // cachedSettings already has {office:{...}, field:{...}, site:{...}} in camelCase
        settingsData = { attendance_settings: toSnakeCase(cachedSettings) };
      }
    }
    // Try 3: From settingsStore in memory
    if (!settingsData) {
      try {
        const { useSettingsStore } = await import('../store/settingsStore');
        const storeSettings = useSettingsStore.getState().attendance;
        if (storeSettings && Object.keys(storeSettings).length > 0) {
          settingsData = { attendance_settings: toSnakeCase(storeSettings) };
        }
      } catch {
        // Ignore
      }
    }

    if (!settingsData?.attendance_settings) {
      // BUG FIX: Instead of throwing (which causes fetchData to catch null and wipe leave cards),
      // fall back to a minimal default so balance computation still runs with safe defaults.
      console.warn('[getLeaveBalancesForUser] Could not load attendance rules — using minimal safe defaults.');
      settingsData = {
        attendance_settings: {
          office: { earned_leave_accrual: { days_required: 10, amount_earned: 0.5 }, annual_sick_leaves: 0, enable_sick_leave_accrual: false },
          field:  { earned_leave_accrual: { days_required: 10, amount_earned: 0.5 }, annual_sick_leaves: 0, enable_sick_leave_accrual: false },
          site:   { earned_leave_accrual: { days_required: 10, amount_earned: 0.5 }, annual_sick_leaves: 0, enable_sick_leave_accrual: false }
        }
      };
    }
    if (!userData) {
      console.warn('[getLeaveBalancesForUser] User profile not found in cloud or cache, using fallback profile for calculation');
      userData = {
        role_id: 'office_staff',
        role: { display_name: 'Office Staff' },
        gender: 'male'
      };
    }

    // Get role name from join or fallback to role_id string
    const roleData = userData.role;
    const roleName = (Array.isArray(roleData) ? roleData[0]?.display_name : (roleData as any)?.display_name) || userData.role_id;
    const roleId = userData.role_id || (typeof roleName === 'string' ? roleName.toLowerCase().replace(/\s+/g, '_') : roleName);
    const camelSettings = toCamelCase(settingsData.attendance_settings) as AttendanceSettings;
    const staffType = getStaffCategory(roleId, userData.society_id, camelSettings);
    const rules = camelSettings[staffType];
    const isFemaleUser = ['female', 'ladies'].includes((userData.gender || '').toLowerCase());
    console.log('[LeaveDebug] userId:', userId, 'roleName:', roleName, 'staffType:', staffType, 'enableSickLeaveAccrual:', rules?.enableSickLeaveAccrual, 'annualSickLeaves:', rules?.annualSickLeaves);

    const referenceDate = asOfDate ? new Date(asOfDate.replace(/-/g, '/')) : new Date();
    const currentYear = referenceDate.getFullYear();
    const yearStart = `${currentYear}-01-01`;
    const todayStr = format(referenceDate, 'yyyy-MM-dd');
    
    // Determine the earliest date we need to fetch data from to account for multi-year accrual
    const openingDates = [
        userData?.earned_leave_opening_date,
        userData?.sick_leave_opening_date,
        userData?.child_care_leave_opening_date,
        userData?.comp_off_opening_date,
        userData?.floating_leave_opening_date,
        userData?.joining_date,
        userData?.created_at,
        yearStart
    ].filter(Boolean) as string[];
    
    // Sort and take the earliest. For YYYY-MM-DD, alphabetical sort works.
    const earliestDataDate = openingDates.sort()[0] || yearStart;

    const emptyRes = { data: [], error: null };
    let approvedLeaves: any[] = [];
    let compOffData: any[] = [];
    let otData: any[] = [];
    let holidays: any[] = [];
    let recurringHolidays: any[] = [];
    let yearEvents: any[] = [];
    let userHolidaysData: any[] = [];

    if (prefetched) {
      approvedLeaves = prefetched.approvedLeaves;
      compOffData = prefetched.compOffData;
      otData = prefetched.otData;
      holidays = prefetched.holidays;
      recurringHolidays = prefetched.recurringHolidays;
      yearEvents = prefetched.yearEvents;
      userHolidaysData = prefetched.userHolidays;
    } else if (status.connected) {
      try {
        const results = await withTimeout(
          Promise.allSettled([
            // Leave requests for current year
            supabase.from('leave_requests')
              .select('leave_type, start_date, end_date, day_option, status')
              .eq('user_id', userId)
              .in('status', ['approved', 'pending_manager_approval', 'pending_hr_confirmation'])
              .gte('start_date', yearStart)
              .lte('start_date', `${currentYear}-12-31`),
            // Comp off logs: only fetch current year to avoid inflating totals with historical data
            supabase.from('comp_off_logs').select('*').eq('user_id', userId)
              .gte('created_at', yearStart)
              .lte('created_at', `${currentYear}-12-31T23:59:59`),
            supabase.from('extra_work_logs').select('hours_worked').eq('user_id', userId).eq('claim_type', 'OT').eq('status', 'Approved').gte('work_date', format(startOfMonth(referenceDate), 'yyyy-MM-dd')).lte('work_date', format(endOfMonth(referenceDate), 'yyyy-MM-dd')),
            sharedLookup('leave_balance_holidays', 60_000, () => supabase.from('holidays').select('*')),
            sharedLookup('leave_balance_recurring_holidays', 60_000, () => api.getRecurringHolidays()),
            // Attendance events: fetch only necessary columns for current year accrual calculation
            // Paged: a single request stops at 1,000 rows, which silently dropped the
            // later punches of anyone with more than ~4 punch events a day.
            fetchAll<any>(supabase.from('attendance_events')
              .select('id, user_id, timestamp, type')
              .eq('user_id', userId)
              .gte('timestamp', yearStart)
              .lte('timestamp', `${currentYear}-12-31`)
              .order('timestamp', { ascending: true }))
              .then(data => ({ data, error: null })),
            supabase.from('user_holidays').select('*').eq('user_id', userId)
          ]),
          20000,
          'Leave balance detailed data fetch timed out'
        ) as any[];

        const leavesRes = results[0]?.status === 'fulfilled' ? results[0].value : { data: [] };
        const compOffRes = results[1]?.status === 'fulfilled' ? results[1].value : { data: [] };
        const otRes = results[2]?.status === 'fulfilled' ? results[2].value : { data: [] };
        const holidaysRes = results[3]?.status === 'fulfilled' ? results[3].value : { data: [] };
        const recurringRes = results[4]?.status === 'fulfilled' ? results[4].value : [];
        const eventsRes = results[5]?.status === 'fulfilled' ? results[5].value : { data: [] };
        const userHolidaysRes = results[6]?.status === 'fulfilled' ? results[6].value : { data: [] };

        approvedLeaves = leavesRes.data || [];
        compOffData = compOffRes.data || [];
        otData = otRes.data || [];
        holidays = holidaysRes.data || [];
        recurringHolidays = recurringRes || [];
        yearEvents = eventsRes.data || [];
        userHolidaysData = userHolidaysRes?.data || [];
        
        // Cache these for offline balance simulation (never overwrite good cache with empty leaves).
        // Only for the signed-in user: an admin opening the Leave Balance Tracker would otherwise
        // write a year of punches for every employee into localStorage (slow, and over quota).
        const existingBundle = await offlineDb.getCache(`leave_data_bundle_${userId}_${currentYear}`);
        const resolvedApprovedLeaves = approvedLeaves.length > 0 ? approvedLeaves : (existingBundle?.approvedLeaves || []);

        if (isSignedInUser(userId)) await offlineDb.setCache(`leave_data_bundle_${userId}_${currentYear}`, {
          approvedLeaves: resolvedApprovedLeaves,
          compOffData: compOffData.length > 0 ? compOffData : (existingBundle?.compOffData || []),
          otData: otData.length > 0 ? otData : (existingBundle?.otData || []),
          holidays: holidays.length > 0 ? holidays : (existingBundle?.holidays || []),
          recurringHolidays: recurringHolidays.length > 0 ? recurringHolidays : (existingBundle?.recurringHolidays || []),
          yearEvents: yearEvents.length > 0 ? yearEvents : (existingBundle?.yearEvents || []),
          userHolidays: userHolidaysData.length > 0 ? userHolidaysData : (existingBundle?.userHolidays || [])
        });
        approvedLeaves = resolvedApprovedLeaves;
      } catch (err) {
        console.warn('Failed to fetch detailed leave data from cloud, using cache if available');
      }
    }
    // Independent recovery for each dataset from offline cache if missing or empty.
    // Bulk-loaded data is the live truth, so empty there means really empty.
    const cachedBundle: any = prefetched ? null : await offlineDb.getCache(`leave_data_bundle_${userId}_${currentYear}`);
    if (cachedBundle) {
      if (!approvedLeaves.length && cachedBundle.approvedLeaves?.length) approvedLeaves = cachedBundle.approvedLeaves;
      if (!compOffData.length && cachedBundle.compOffData?.length) compOffData = cachedBundle.compOffData;
      if (!otData.length && cachedBundle.otData?.length) otData = cachedBundle.otData;
      if (!holidays.length && cachedBundle.holidays?.length) holidays = cachedBundle.holidays;
      if (!recurringHolidays.length && cachedBundle.recurringHolidays?.length) recurringHolidays = cachedBundle.recurringHolidays;
      if (!yearEvents.length && cachedBundle.yearEvents?.length) yearEvents = cachedBundle.yearEvents;
      if (!userHolidaysData.length && cachedBundle.userHolidays?.length) userHolidaysData = cachedBundle.userHolidays;
    }
    if (!approvedLeaves.length && !prefetched) {
      // Also check generic leave_requests offline cache
      const allCachedLeaves = (await offlineDb.getCache('leave_requests')) || [];
      const userApproved = allCachedLeaves.filter((r: any) => 
        r.userId === userId && 
        ['approved', 'pending_manager_approval', 'pending_hr_confirmation'].includes(String(r.status || '').toLowerCase())
      ).map((r: any) => ({
        leave_type: r.leaveType,
        start_date: r.startDate,
        end_date: r.endDate,
        day_option: r.dayOption,
        status: r.status
      }));
      if (userApproved.length > 0) {
        approvedLeaves = userApproved;
      }
    }

    // Validity Check Logic Helper: Returns true if NOT valid
    const isNotValid = (validFrom?: string, validTill?: string) => {
        if (validFrom && todayStr < validFrom) return true;
        if (validTill && todayStr > validTill) return true;
        return false;
    };

    // Helper for floating holiday validity
    // PRIORITY 1: If floatingHolidayMonths is configured, it is the SOLE gate (validFrom/validTill ignored).
    // PRIORITY 2 (fallback): No month array → use validFrom/validTill dates.
    const isFloatingHolidayValid = (dateToCheck: string) => {
        const fMonths = rules.floatingHolidayMonths || (rules as any).floating_holiday_months;
        if (fMonths && fMonths.length > 0) {
            const monthIdx = new Date(dateToCheck.replace(/-/g, '/')).getMonth();
            return fMonths.includes(monthIdx);
        }
        const vFrom = rules.floatingLeavesValidFrom || (rules as any).floating_leaves_valid_from;
        const vTill = rules.floatingLeavesExpiryDate || (rules as any).floating_leaves_expiry_date;
        if (vFrom && dateToCheck < vFrom) return false;
        if (vTill && dateToCheck > vTill) return false;
        return true;
    };

    const now = new Date();
    const viewingPastMonth = referenceDate < startOfMonth(now);
    const accrualEndDate = viewingPastMonth ? endOfMonth(referenceDate) : now;
    const accrualYearStart = new Date(yearStart.replace(/-/g, '/'));
    const isMonthlyAccrual = staffType === 'site';

    // Calculate Floating Holidays and Comp Offs based on attendance
    const attendedDates = new Set((yearEvents || [])
        .filter(e => e.type.toLowerCase().includes('check') || e.type.toLowerCase().includes('in'))
        .map(e => format(new Date(e.timestamp), 'yyyy-MM-dd')));

    let earnedTotal = rules.annualEarnedLeaves || 0;
    let earnedThisMonth = 0;
    let earnedPreviousMonth = 0;
    let qualifyingDaysTotal = 0;



    const holidayDates = new Set(holidays.map(h => {
        const dStr = String(h.date);
        if (dStr.includes('T')) return format(new Date(dStr), 'yyyy-MM-dd');
        return format(new Date(dStr.replace(/-/g, '/')), 'yyyy-MM-dd');
    }));

    // Add FIXED_HOLIDAYS (e.g. May 1st Labour Day)
    FIXED_HOLIDAYS.forEach(fh => {
        holidayDates.add(`${currentYear}-${fh.date}`);
    });
    
    // User requested refinement: Only count Sundays, Fixed (Gov) holidays, and SELECTED optional holidays.
    // If we have fresh data, use the results from userHolidaysRes. If cached, use userHolidaysLocal.
    // Holidays that are NOT just the user's own selection (gov / configured / fixed / recurring).
    // Working on a date that is ONLY a selected holiday earns Comp Off only with an approved "Holiday Work" request.
    const nonSelectedHolidayDates = new Set<string>(holidayDates);
    const finalUserHolidays = userHolidaysData;
    (finalUserHolidays || []).forEach((uh: any) => {
        if (uh.holiday_date) {
            holidayDates.add(uh.holiday_date);
        }
    });

    // We NO LONGER automatically add all entries from rules.holidayPool.
    // This fixed the issue where unselected elective holidays were earning Comp Offs.
    
    // 1. Identify all Recurring Holiday dates in the year to support Comp Off accrual (Earned via Work)
    // 3rd Saturday rule applies to gents/male employees (defaulting empty/null gender to gents/male as well)
    const isFemale = ['female', 'ladies'].includes((userData.gender || '').toLowerCase());
    const isMale = !isFemale;
    const userLocationStr = userData.location || userData.location_name || userData.organization_name || userData.society_name || 'Bangalore';
    const isBangaloreStaff = (isBangaloreLocation(userLocationStr) || !userData.location) && (staffType === 'office' || staffType === 'field');

    const intervalDays = eachDayOfInterval({ start: new Date(yearStart.replace(/-/g, '/')), end: endOfMonth(referenceDate) });
    intervalDays.forEach(day => {
        const dateStr = format(day, 'yyyy-MM-dd');
        const dayName = format(day, 'EEEE');
        
        // 3rd Saturday recurring holiday rule is male-only per HR policy
        const isRecurringHoliday = (recurringHolidays || []).some(rh => {
             const rhType = rh.type || rh.roleType;
             const rhN = typeof rh.n !== 'undefined' ? rh.n : rh.occurrence;
             
             const is3rdSat = rh.day === 'Saturday' && rhN === 3;
             if (rhType && rhType !== staffType && !is3rdSat) return false;
             if (rh.day !== dayName) return false;
             
             // If this rule matches a Saturday, only apply to Bangalore male employees
             // AND ONLY if the policy has not expired (Monthly Floating Holidays expiry applies)
             if (is3rdSat) {
                 if (!isBangaloreStaff) return false;
                 if (!isMale) return false;
                 if (!isFloatingHolidayValid(dateStr)) return false;
             }
             
             if (rhN === 0) return true; 
             const nth = Math.ceil(day.getDate() / 7);
             return rhN === nth;
        }) || (isBangaloreStaff && isMale && dayName === 'Saturday' && Math.ceil(day.getDate() / 7) === 3 && isFloatingHolidayValid(dateStr));

        if (isRecurringHoliday) {
            holidayDates.add(dateStr);
            nonSelectedHolidayDates.add(dateStr);
        }
    });

    const floatingTotal = 0;
    let dynamicCompOffTotal = 0;
    
    // 2. Comp Offs based on attendance on Week Offs or Public/Recurring Holidays (Earned via Work)
    const weeklyOffDays = rules?.weeklyOffDays || [0];
    const yearStartDate = new Date(yearStart.replace(/-/g, '/'));

    // Group events by day to calculate working hours for accurate CO earning
    const dayKeyMap = buildAttendanceDayKeyByEventId(yearEvents || []);
    const eventsByDay: Record<string, AttendanceEvent[]> = {};
    (yearEvents || []).forEach(e => {
        const key = dayKeyMap[e.id];
        if (key) {
            if (!eventsByDay[key]) eventsByDay[key] = [];
            eventsByDay[key].push(e);
        }
    });

    // 1. Identify all dates with work (Punches or Approved Corrections)
    const workDatesSet = new Set<string>();
    Object.keys(eventsByDay).forEach(key => workDatesSet.add(key));
    approvedLeaves.forEach(l => {
        const lType = String(l.leave_type || (l as any).type || '').toLowerCase();
        const lStatus = String(l.status || '').toLowerCase();
        if (lType.includes('correction') && (lStatus === 'approved' || lStatus === 'correction_made')) {
            workDatesSet.add(l.start_date);
        }
    });

    // Policy thresholds for full/half day earning
    const fullThreshold = rules?.minimumHoursFullDay || rules?.dailyWorkingHours?.min || 8;
    const halfThreshold = rules?.minimumHoursHalfDay || 4;

    // 2. Calculate dynamicCompOffTotal iterating over all dates where work occurred
    workDatesSet.forEach(dateStr => {
        const date = new Date(dateStr.replace(/-/g, '/'));
        
        // Comp Offs accumulate up to accrualEndDate
        if (date > accrualEndDate) return;

        // Comp Off Accrual Check (Week Off or Public/Recurring Holiday)
        const dayOfWeek = date.getDay();
        const isSelectedHolidayOnly = holidayDates.has(dateStr) &&
            !nonSelectedHolidayDates.has(dateStr) && !weeklyOffDays.includes(dayOfWeek);
        if (isSelectedHolidayOnly && !hasApprovedHolidayWork(approvedLeaves, dateStr)) return;

        if (weeklyOffDays.includes(dayOfWeek) || holidayDates.has(dateStr)) {
            // Priority 1: Approved Comp Off Corrections earn CO
            const hasCorrection = approvedLeaves.some(l => {
                const lType = String(l.leave_type || (l as any).type || '').toLowerCase();
                const lStatus = String(l.status || '').toLowerCase();
                const isCompCorrection = (lType.includes('comp') || (lType.includes('correction') && String((l as any).reason || '').toLowerCase().includes('comp')));
                return isCompCorrection && 
                       (lStatus === 'approved' || lStatus === 'correction_made') && 
                       l.start_date === dateStr;
            });

            if (hasCorrection) {
                dynamicCompOffTotal += 1;
            } else {
                // Priority 2: Hours-based calculation (supports 0.5 for half-day work)
                const dayEvents = eventsByDay[dateStr] || [];
                const { workingHours } = calculateWorkingHours(dayEvents, date);
                const hasPunch = dayEvents.some(e => ['punch-in', 'site-in', 'check-in', 'site-ot-in'].includes(String(e.type || '').toLowerCase()));
                if (workingHours >= fullThreshold) {
                    dynamicCompOffTotal += 1;
                } else if (workingHours >= halfThreshold) {
                    dynamicCompOffTotal += 0.5;
                } else if (hasPunch) {
                    // Fallback: Default to 0.5 Comp Off if present on Week Off/Holiday with hours < threshold
                    dynamicCompOffTotal += 0.5;
                }
            }
        }
    });

    // --- Earned Leave Accrual (Qualifying Days based: 0.5 EL per 10 qualifying days) ---
    // Policy rule: Every 10 days of work/qualifying attendance = 0.5 EL (so 30 days = 1.5 EL).
    // Qualifying days include:
    //   1. Worked / Present days (punches or approved WFH)
    //   2. Approved Holidays (Gazetted, admin, or user-selected)
    //   3. Approved Compensatory Offs (CO)
    //   4. Qualified Weekly Offs (Sundays where employee worked during the week, e.g. 6 days worked = 7 qualifying)
    //   5. Approved paid leaves
    if (rules.earnedLeaveAccrual) {
      const openingBalance = Number(userData.earned_leave_opening_balance || 0);
      const openingDate = userData.earned_leave_opening_date || `${currentYear}-01-01`;
      const openingDateObj = new Date(openingDate.replace(/-/g, '/')); 

      const getQualifyingDaysCount = (cutoffDate: Date): number => {
        if (cutoffDate < openingDateObj) return 0;
        const cur = new Date(openingDateObj);
        let count = 0;
        let weekWorkDays = 0;

        while (cur <= cutoffDate) {
          const dStr = format(cur, 'yyyy-MM-dd');
          const dow = cur.getDay(); // 0 = Sunday
          const hasPunch = attendedDates.has(dStr) || workDatesSet.has(dStr);

          // Check approved leaves for this day
          const dayLeave = approvedLeaves.find(l => {
            const lStatus = String(l.status || '').toLowerCase();
            if (lStatus !== 'approved' && lStatus !== 'correction_made') return false;
            return dStr >= l.start_date && dStr <= l.end_date;
          });
          const leaveType = dayLeave ? String(dayLeave.leave_type || (dayLeave as any).type || '').toLowerCase() : '';
          const isHoliday = holidayDates.has(dStr);

          let isQualifying = false;
          if (hasPunch || leaveType.includes('wfh')) {
            isQualifying = true;
            weekWorkDays++;
          } else if (isHoliday || leaveType.includes('comp') || leaveType.includes('earned') || leaveType.includes('sick')) {
            isQualifying = true;
            weekWorkDays++;
          } else if (weeklyOffDays.includes(dow)) {
            // Weekly Off / Sunday: 6 days worked in 1 week = 7 days qualifying (or at least 4 workdays)
            if (weekWorkDays >= 4) {
              isQualifying = true;
            }
          }

          if (isQualifying) {
            count++;
          }

          if (dow === 0) {
            weekWorkDays = 0;
          }

          cur.setDate(cur.getDate() + 1);
        }
        return count;
      };

      qualifyingDaysTotal = getQualifyingDaysCount(accrualEndDate);
      const daysRequired = Number(rules.earnedLeaveAccrual?.daysRequired || 30);
      const amountEarned = Number(rules.earnedLeaveAccrual?.amountEarned || 1.5);
      const accrualRatePerDay = amountEarned / daysRequired; // 0.05 per day (10 days = 0.5d, 30 days = 1.5d)

      // Daily decimal accrual: exact credit for every qualifying day rounded to 1 decimal place
      earnedTotal = Math.round((openingBalance + (qualifyingDaysTotal * accrualRatePerDay)) * 10) / 10;

      // Starting Balance (Month end of previous month)
      const prevMonthEnd = endOfMonth(subMonths(accrualEndDate, 1));
      if (prevMonthEnd >= openingDateObj) {
        const qualifyingDaysPrev = getQualifyingDaysCount(prevMonthEnd);
        earnedPreviousMonth = Math.round((openingBalance + (qualifyingDaysPrev * accrualRatePerDay)) * 10) / 10;
      } else {
        earnedPreviousMonth = 0;
      }

      earnedThisMonth = Math.max(0, Math.round((earnedTotal - earnedPreviousMonth) * 10) / 10);

      // Validity check for Earned Leave
      if (isNotValid(rules.earnedLeavesValidFrom, rules.earnedLeavesExpiryDate)) {
        earnedTotal = 0;
        earnedThisMonth = 0;
        earnedPreviousMonth = 0;
      }
    }

    let sickTotal = 0;
    const sickOpeningBalance = Number(userData.sick_leave_opening_balance || userData.sickLeaveOpeningBalance || 0);
    // Sick leave policy: NO carry-forward across years (annual reset).
    // Opening balance ONLY applies for genuine mid-year joiners:
    //   - sick_leave_opening_date must be explicitly set in the DB (not null)
    //   - AND it must be strictly AFTER Jan 1 of the current year
    // A null date or Jan-1 date = annual reset → opening balance is 0.
    const explicitSickOpeningDate = userData.sick_leave_opening_date;
    const yearStartStr = `${currentYear}-01-01`;
    const isMidYearJoiner = !!explicitSickOpeningDate &&
      explicitSickOpeningDate > yearStartStr &&
      new Date(explicitSickOpeningDate.replace(/-/g, '/')).getFullYear() === currentYear;
    const effectiveSickOpeningBalance = isMidYearJoiner ? sickOpeningBalance : 0;

    const explicitSickOpeningDateObj = explicitSickOpeningDate ? new Date(explicitSickOpeningDate.replace(/-/g, '/')) : null;
    if (explicitSickOpeningDateObj && accrualEndDate < explicitSickOpeningDateObj) {
      sickTotal = 0;
    } else if (accrualEndDate < accrualYearStart) {
      sickTotal = 0;
    } else {
      if (rules.enableSickLeaveAccrual) {
        // Floor the opening date to Jan 1 of the current year for non-mid-year users.
        const openingDate = (isMidYearJoiner ? explicitSickOpeningDate : yearStartStr)!;
        const openingDateObj = new Date(openingDate.replace(/-/g, '/'));
        const effectiveOpeningDateSL = openingDateObj < accrualYearStart ? accrualYearStart : openingDateObj;

        // Sick Leave Policy: STRICTLY CURRENT YEAR (No Carry Forward).
        // ALL users (Office, Field, Site): 1 per calendar month.
        if (accrualEndDate < effectiveOpeningDateSL) {
          sickTotal = 0;
        } else {
          const monthsElapsed = differenceInCalendarMonths(accrualEndDate, effectiveOpeningDateSL);
          sickTotal = effectiveSickOpeningBalance + monthsElapsed + 1;
        }
      } else {
        // Accrual disabled: cap to annualSickLeaves for months elapsed since year start.
        const monthsElapsed = differenceInCalendarMonths(accrualEndDate, accrualYearStart);
        sickTotal = effectiveSickOpeningBalance + Math.min(rules.annualSickLeaves || 12, monthsElapsed + 1);
        console.log('[LeaveDebug] SL path: accrual DISABLED, annualSickLeaves:', rules.annualSickLeaves, 'monthsElapsed:', monthsElapsed, 'effectiveSickOpeningBalance:', effectiveSickOpeningBalance, 'isMidYearJoiner:', isMidYearJoiner, 'sickTotal:', sickTotal);
      }
    }
    console.log('[LeaveDebug] FINAL sickTotal:', sickTotal, 'isMonthlyAccrual:', isMonthlyAccrual);

    // 3. Calculate Site OT Days for the current viewed month (Technical Roles only)
    let siteOtDaysThisMonth = 0;
    if (isTechnicalRole(roleName)) {
        const monthStart = startOfMonth(referenceDate);
        const monthEnd = endOfMonth(referenceDate);
        
        // Group site-ot events by date
        const siteOtEventsByDate: Record<string, Set<string>> = {};
        (yearEvents || []).forEach(e => {
            if (e.type === 'site-ot-in' || e.type === 'site-ot-out') {
                const d = new Date(e.timestamp);
                if (d >= monthStart && d <= monthEnd) {
                    const dateStr = format(d, 'yyyy-MM-dd');
                    if (!siteOtEventsByDate[dateStr]) siteOtEventsByDate[dateStr] = new Set();
                    siteOtEventsByDate[dateStr].add(e.type);
                }
            }
        });

        // A day counts as a Site OT day if it has both 'site-ot-in' and 'site-ot-out'
        // Or if it has 'site-ot-in' and it's today (active session)
        const todayStr = format(new Date(), 'yyyy-MM-dd');
        Object.entries(siteOtEventsByDate).forEach(([dateStr, types]) => {
            if (types.has('site-ot-in') && (types.has('site-ot-out') || dateStr === todayStr)) {
                siteOtDaysThisMonth += 1;
            }
        });
    }

    // Validity check for Sick Leave
    if (isNotValid(rules.sickLeavesValidFrom, rules.sickLeavesExpiryDate)) {
        sickTotal = 0;
    }

    const monthEnd = endOfMonth(referenceDate);
    
    // Total Comp Off = (Attendance on Holidays/Sundays) + all manual grants (deduplicated)
    // Accumulate up to the accrualEndDate
    const manualCompOffGranted = (compOffData || []).reduce((sum: number, log: any) => {
        if (log.status !== 'earned' && log.status !== 'used') return sum;
        const logDateStr = log.date_earned || log.dateEarned;
        
        // Deduplicate: If this date was already processed via dynamic attendance calculation, don't double count it!
        if (logDateStr && workDatesSet.has(logDateStr)) {
            return sum;
        }

        const logDate = new Date(logDateStr || log.created_at || log.createdAt);
        if (logDate > accrualEndDate) return sum;

        const val = typeof log.amount === 'number' 
            ? log.amount 
            : ((log.day_option === 'half' || (log.reason && String(log.reason).toLowerCase().includes('half'))) ? 0.5 : 1);

        return sum + val;
    }, 0);
    
    // compOffUsed starts with manual used logs that are NOT linked to any leave request to avoid double-counting
    const manualCompOffUsedNotLinked = (compOffData || []).filter((log: any) => {
        if (log.status !== 'used' || log.leave_request_id || (log as any).leaveRequestId) return false;
        const logDate = new Date(log.date_earned || log.dateEarned || log.created_at || log.createdAt);
        return logDate <= accrualEndDate;
    }).length;
    
    const compOffOpeningBalance = Number(userData.comp_off_opening_balance || userData.compOffOpeningBalance || 0);
    const compOffOpeningDate = userData.comp_off_opening_date;
    const compOffOpeningDateObj = compOffOpeningDate ? new Date(compOffOpeningDate.replace(/-/g, '/')) : null;
    // Opening balance applies if we have reached the opening date
    const hasReachedCompOffOpening = compOffOpeningDateObj && compOffOpeningDateObj <= accrualEndDate;
    const effectiveCompOffOpeningBalance = hasReachedCompOffOpening ? compOffOpeningBalance : 0;
    
    const compOffTotal = dynamicCompOffTotal + manualCompOffGranted + effectiveCompOffOpeningBalance;

    const finalCompOffTotal = compOffTotal;

    const otHoursThisMonth = (otData || []).reduce((sum, log) => sum + (log.hours_worked || 0), 0);

    const expiryStates = {
      earned: isNotValid(rules.earnedLeavesValidFrom, rules.earnedLeavesExpiryDate),
      sick: isNotValid(rules.sickLeavesValidFrom, rules.sickLeavesExpiryDate),
      floating: !isFloatingHolidayValid(todayStr),
      compOff: isNotValid(rules.compOffLeavesValidFrom, rules.compOffLeavesExpiryDate),
      childCare: isNotValid(rules.childCareLeavesValidFrom, rules.childCareLeavesExpiryDate)
    };

    // 1. Floating Holiday / Blue Leave Logic (Check validity & 3rd Saturday presence)
    // Blue Leave (Floating Holiday/3rd Saturday) is strictly monthly for MALE Bangalore staff.
    // - Before 3rd Saturday (in current/future month): 0 available (cannot be taken in advance)
    // - On/After 3rd Saturday: if worked -> 1 available; if absent -> 0 available (used as holiday)
    // - Month Expiration: zero carry forward across months.
    let floatingTotalValue = 0;
    let initialFloatingUsed = 0;

    const refMonthStart = startOfMonth(referenceDate);
    const refMonthEnd = endOfMonth(referenceDate);
    let thirdSaturdayDate: Date | null = null;
    let satCount = 0;
    for (const d of eachDayOfInterval({ start: refMonthStart, end: refMonthEnd })) {
      if (d.getDay() === 6) {
        satCount++;
        if (satCount === 3) {
          thirdSaturdayDate = d;
          break;
        }
      }
    }

    const todayDate = new Date();
    const thirdSatPassed = thirdSaturdayDate && startOfDay(thirdSaturdayDate) <= startOfDay(todayDate);
    let workedOn3rdSat = false;
    if (thirdSaturdayDate) {
      const thirdSatStr = format(thirdSaturdayDate, 'yyyy-MM-dd');
      workedOn3rdSat = attendedDates.has(thirdSatStr) || workDatesSet.has(thirdSatStr);
      if (!workedOn3rdSat) {
        workedOn3rdSat = approvedLeaves.some(l => {
          const lType = String(l.leave_type || (l as any).type || '').toLowerCase();
          const lStatus = String(l.status || '').toLowerCase();
          return l.start_date === thirdSatStr && 
                 (lStatus === 'approved' || lStatus === 'correction_made') && 
                 (lType.includes('correction') || lType.includes('regularization'));
        });
      }
    }

    if (isBangaloreStaff && isFloatingHolidayValid(todayStr) && !isFemaleUser) {
        if (!thirdSatPassed) {
          // Has not occurred yet — cannot be taken in advance, 0 available, 0 earned yet (0/0)
          floatingTotalValue = 0;
          initialFloatingUsed = 0;
        } else if (!workedOn3rdSat) {
          // Passed and user did NOT work — consumed as holiday, 0 available, 0 earned to take later (0/0)
          floatingTotalValue = 0;
          initialFloatingUsed = 0;
        } else {
          // Worked on 3rd Saturday: 1 earned
          floatingTotalValue = rules.monthlyFloatingLeaves || 1;
          initialFloatingUsed = 0;
        }
    }

    const balance: LeaveBalance = {
      userId,
      earnedTotal,
      qualifyingDaysTotal,
      earnedUsed: 0,
      earnedPending: 0,
      sickTotal,
      sickUsed: 0,
      sickPending: 0,
      floatingTotal: floatingTotalValue, 
      floatingUsed: initialFloatingUsed,
      floatingPending: 0,
      compOffTotal: finalCompOffTotal, 
      compOffUsed: manualCompOffUsedNotLinked, // Start with manual 'used' logs not linked to requests
      compOffPending: 0,
      maternityTotal: 0,
      maternityUsed: 0,
      maternityPending: 0,
      childCareTotal: 0,
      childCareUsed: 0,
      childCarePending: 0,
      pinkTotal: 0,
      pinkUsed: 0,
      pinkPending: 0,
      earnedThisMonth,
      earnedPreviousMonth,
      siteOtDaysThisMonth,
      otHoursThisMonth,
      expiryStates
    };

    // --- Pink Leave (Female employees only, 1/month, no carry forward) ---
    const joiningDate = userData.joining_date || userData.created_at?.split('T')[0] || yearStart;
    const joiningDateObj = new Date(joiningDate.replace(/-/g, '/'));
    if (isFemaleUser && accrualEndDate >= joiningDateObj) {
      balance.pinkTotal = 1;
    }

    // --- Maternity & Child Care Leave (Female employees only) ---
    if (isFemaleUser) {
      // Maternity: 26 weeks (182 days), requires 6 months tenure
      const maternityWeeks = rules.maternityLeaveWeeks ?? 26;
      const maternityMinTenure = rules.maternityMinTenureMonths ?? 6;
      
      // Use joining_date if available, fallback to created_at
      const tenureStartDateStr = userData.joining_date || userData.created_at;
      const tenureStartDate = tenureStartDateStr
        ? (tenureStartDateStr.includes('T') ? new Date(tenureStartDateStr) : new Date(tenureStartDateStr.replace(/-/g, '/')))
        : new Date();
      
      // Use differenceInMonths for strict tenure (full months elapsed)
      const tenureMonths = differenceInMonths(referenceDate, tenureStartDate);
      
      if (tenureMonths >= maternityMinTenure) {
        balance.maternityTotal = maternityWeeks * 7; // Convert weeks to days
      }

      // Child Care: Based on approved children and monthly accrual (0.5/month with attendance)
      try {
        const { data: childrenData } = prefetched
          ? { data: prefetched.approvedChildren }
          : await supabase
            .from('user_children')
            .select('date_of_birth, verification_status')
            .eq('user_id', userId)
            .eq('verification_status', 'approved');
        
        if (childrenData && childrenData.length > 0) {
          // Calculate ages of approved children as of referenceDate
          let hasChildUnder5 = false;
          let hasChild5to15 = false;
          
          childrenData.forEach((child: any) => {
            if (child.date_of_birth) {
              const dob = new Date(child.date_of_birth);
              const age = differenceInYears(referenceDate, dob);
              if (age < 5) {
                hasChildUnder5 = true;
              } else if (age >= 5 && age <= 15) {
                hasChild5to15 = true;
              }
            }
          });

          // 1. Check Validity (Expiry)
          // Rule: If validity is not present or has passed, balance is 0.
          const isNotValidCCL = isNotValid(rules.childCareLeavesValidFrom, rules.childCareLeavesExpiryDate);
          
          if (isNotValidCCL) {
            balance.childCareTotal = 0;
          } else {
            // Determine limit based on age bands
            let limit = 0;
            if (hasChildUnder5) {
              limit = rules.childCareLeaveUnder5 ?? 6;
            } else if (hasChild5to15) {
              limit = rules.childCareLeave5to15 ?? 3;
            }
            
            // 2. Monthly Accrual: 0.5 per month with attendance
            const openingBalance = userData.child_care_leave_opening_balance || 0;
            const openingDate = userData.child_care_leave_opening_date || userData.joining_date || userData.created_at || `${currentYear}-01-01`;
            const openingDateObj = openingDate.includes('T')
              ? new Date(openingDate)
              : new Date(openingDate.replace(/-/g, '/'));
            const effectiveOpeningDateCCL = openingDateObj < accrualYearStart ? accrualYearStart : openingDateObj;
            const effectiveOpeningBalanceCCL = openingDateObj < accrualYearStart ? 0 : openingBalance;

            if (accrualEndDate < effectiveOpeningDateCCL) {
              balance.childCareTotal = 0;
            } else {
              const startCheckCCL = startOfMonth(effectiveOpeningDateCCL);
              const endCheckCCL = startOfMonth(accrualEndDate);
              const monthsToTestCCL = eachMonthOfInterval({ start: startCheckCCL, end: endCheckCCL });
              
              let earnedCCL = 0;
              monthsToTestCCL.forEach(m => {
                  const mStart = startOfMonth(m);
                  const mEnd = endOfMonth(m);
                  const hasAttendanceThisMonth = (yearEvents || []).some(e => {
                      const d = new Date(e.timestamp);
                      return d >= mStart && d <= mEnd && (e.type === 'punch-in' || e.type === 'check-in' || e.type === 'site-ot-in');
                  });
                  if (hasAttendanceThisMonth) earnedCCL += 0.5;
              });
              
              // Cap the earned leave at the computed limit, then add the opening balance
              balance.childCareTotal = effectiveOpeningBalanceCCL + Math.min(limit, earnedCCL);
            }
          }
        }
      } catch (e) {
        console.error('Failed to fetch children for child care leave:', e);
      }
    }

    // Deduplicate any overlapping or identical submissions for the same leave type and dates
    const seenLeaves = new Set<string>();
    const deduplicatedLeaves: any[] = [];
    for (const l of approvedLeaves) {
      const lType = (l.leave_type || '').toLowerCase().trim();
      const lStart = l.start_date || '';
      const lEnd = l.end_date || '';
      const lOption = l.day_option || 'full';
      const key = `${lType}_${lStart}_${lEnd}_${lOption}`;
      if (!seenLeaves.has(key)) {
        seenLeaves.add(key);
        deduplicatedLeaves.push(l);
      }
    }
    approvedLeaves = deduplicatedLeaves;

    const processedLeaves: any[] = [];
    const effectiveAccrualCutoffStr = format(accrualEndDate, 'yyyy-MM-dd');

    approvedLeaves.forEach(leave => {
      const leaveStart = leave.start_date;
      const leaveEndDate = leave.end_date;
      const type = (leave.leave_type || '').toLowerCase();
      const status = leave.status;
      
      const leaveStartDateObj = new Date(leaveStart.replace(/-/g, '/'));

      // Only count leaves that have already started up to the effective accrual end date
      if (leaveStart > effectiveAccrualCutoffStr) return;
      
      // Only count leaves from the CURRENT YEAR for non-carry-forward types.
      const leaveYear = leaveStartDateObj.getFullYear();
      const isEarned = type.includes('earned') || type === 'el';
      if (!isEarned && leaveYear < currentYear) return;
      
      let leaveAmount = 0;
      if (leave.day_option === 'half') {
          leaveAmount = 0.5;
      } else {
          const startDate = new Date(leaveStart.replace(/-/g, '/'));
          const endDate = new Date(leaveEndDate.replace(/-/g, '/'));
          const days = eachDayOfInterval({ start: startDate, end: endDate });
          
          if (type.includes('comp') || type === 'co' || type.includes('floating') || type === 'fh') {
              // Comp Off and Floating Holiday only count working days
              days.forEach(d => {
                  const dStr = format(d, 'yyyy-MM-dd');
                  if (!weeklyOffDays.includes(d.getDay()) && !holidayDates.has(dStr)) {
                      // If the user actually worked on this day (punched or correction), 
                      // don't deduct it from their leave balance.
                      if (!workDatesSet.has(dStr)) {
                          leaveAmount += 1;
                      }
                  }
              });
          } else {
              // EL, SL etc. count calendar days by default
              leaveAmount = days.length;
          }
      }

      processedLeaves.push({
          type: leave.leave_type,
          start: leaveStart,
          amount: leaveAmount,
          status: leave.status
      });

      const isApproved = status === 'approved';
      const isPending = status === 'pending_manager_approval' || status === 'pending_hr_confirmation';

      // Robust matching: Check if type contains key words (earned, sick/sl, floating, comp)
      let adjustedType = type;
      if (type.includes('sick') || type === 'sl' || type === 's/l') {
        const lDate = new Date(leaveStart.replace(/-/g, '/'));
        const is3rdSat = lDate.getDay() === 6 && Math.ceil(lDate.getDate() / 7) === 3;
        if (is3rdSat && !isFemaleUser && isFloatingHolidayValid(leaveStart)) {
          adjustedType = 'floating';
        }
      }

      if (adjustedType.includes('earned') || adjustedType === 'el') {
        if (!expiryStates.earned || (rules.earnedLeavesExpiryDate && leaveStart <= rules.earnedLeavesExpiryDate)) {
          if (isApproved) balance.earnedUsed += leaveAmount;
          if (isPending) balance.earnedPending += leaveAmount;
        }
      } else if (adjustedType.includes('sick') || adjustedType === 'sl' || adjustedType === 's/l') {
        if (!expiryStates.sick || (rules.sickLeavesExpiryDate && leaveStart <= rules.sickLeavesExpiryDate)) {
          if (isApproved) balance.sickUsed += leaveAmount;
          if (isPending) balance.sickPending += leaveAmount;
        }
      } else if ((adjustedType.includes('floating') || adjustedType === 'fh' || adjustedType.includes('blue leave') || adjustedType === 'hp') && !adjustedType.includes('work')) {
        // Floating / Blue Leave is strictly monthly and cannot carry forward across months.
        const monthStart = startOfMonth(referenceDate);
        if (leaveStartDateObj >= monthStart && leaveStartDateObj <= monthEnd) {
          if (!expiryStates.floating || isFloatingHolidayValid(leaveStart)) {
            if (isApproved) {
              balance.floatingUsed += leaveAmount;
            }
            if (isPending) {
              balance.floatingPending += leaveAmount;
            }
          }
        }
      } else if (type.includes('pink')) {
        // Pink Leave is monthly and non-carry forward. Only count if it's within the viewed month.
        const monthStart = startOfMonth(referenceDate);
        if (leaveStartDateObj >= monthStart && leaveStartDateObj <= monthEnd) {
          if (isApproved) balance.pinkUsed += leaveAmount;
          if (isPending) balance.pinkPending += leaveAmount;
        }
      } else if (type.includes('child care') || type.includes('childcare') || type.includes('child')) {
        if (isApproved) balance.childCareUsed += leaveAmount;
        if (isPending) balance.childCarePending += leaveAmount;
      } else if (type.includes('maternity')) {
        if (isApproved) balance.maternityUsed += leaveAmount;
        if (isPending) balance.maternityPending += leaveAmount;
      } else if (type.includes('comp') || type === 'co') {
        // Accumulate used Comp Offs up to the reference date
        if (leaveStartDateObj <= monthEnd) {
          if (!expiryStates.compOff || (rules.compOffLeavesExpiryDate && leaveStart <= rules.compOffLeavesExpiryDate)) {
            if (isApproved) balance.compOffUsed += leaveAmount;
            if (isPending) balance.compOffPending += leaveAmount;
          }
        }
      } else if (type.includes('loss of pay') || type === 'lop') {
        // Loss of Pay doesn't reduce any leave balance but is tracked
        if (isApproved) balance.earnedUsed += 0; // no deduction
      }
    });

    // --- COMP OFF 2-MONTH VALIDITY & CARRY-FORWARD SIMULATION ---
    // Policy Rules:
    // 1. Comp Off earned in month M is valid to use in month M and month M+1 (expires at end of M+1).
    // 2. Maximum carry-forward from month M to M+1 is 2.0 days (excess is forfeited at end of M).
    // 3. At any time, maximum active available balance is capped at 4.0 days.
    // 4. Blue Leaves / Floating Leaves are separate and do not consume Comp Off.
    // 5. FIFO deduction: leaves in month M consume carried-over balance from M-1 first, then current month M earnings.
    {
        const startMonth = new Date(yearStart.replace(/-/g, '/')).getMonth();
        const endMonth = referenceDate.getMonth();

        let carriedFromPrev = 0; // Valid unexpired credits carried from month m-1 (max 2.0)
        let activeBalance = 0;

        for (let m = startMonth; m <= endMonth; m++) {
            let carriedAvailable = carriedFromPrev;
            let currentEarned = 0;

            // Opening balance applies in its designated opening month
            if (compOffOpeningDateObj) {
                if (compOffOpeningDateObj.getMonth() === m && compOffOpeningDateObj.getFullYear() === currentYear) {
                    currentEarned += effectiveCompOffOpeningBalance;
                }
            } else if (m === startMonth) {
                currentEarned += effectiveCompOffOpeningBalance;
            }

            // 1. Dynamic Earned in month m
            workDatesSet.forEach(dateStr => {
                const date = new Date(dateStr.replace(/-/g, '/'));
                if (date.getMonth() === m && date.getFullYear() === currentYear && date <= accrualEndDate) {
                    const dayOfWeek = date.getDay();
                    if (weeklyOffDays.includes(dayOfWeek) || holidayDates.has(dateStr)) {
                        const hasCorrection = approvedLeaves.some(l => {
                            const lType = String(l.leave_type || (l as any).type || '').toLowerCase();
                            const lStatus = String(l.status || '').toLowerCase();
                            const isCompCorrection = (lType.includes('comp') || (lType.includes('correction') && String((l as any).reason || '').toLowerCase().includes('comp')));
                            return isCompCorrection && 
                                   (lStatus === 'approved' || lStatus === 'correction_made') && 
                                   l.start_date === dateStr;
                        });
                        if (hasCorrection) {
                            currentEarned += 1;
                        } else {
                            const dayEvents = eventsByDay[dateStr] || [];
                            const { workingHours } = calculateWorkingHours(dayEvents, date);
                            const hasPunch = dayEvents.some(e => ['punch-in', 'site-in', 'check-in', 'site-ot-in'].includes(String(e.type || '').toLowerCase()));
                            if (workingHours >= fullThreshold) currentEarned += 1;
                            else if (workingHours >= halfThreshold) currentEarned += 0.5;
                            else if (hasPunch) currentEarned += 0.5;
                        }
                    }
                }
            });

            // 2. Manual Granted in month m
            (compOffData || []).forEach((log: any) => {
                if (log.status === 'earned') {
                    const logDateStr = log.date_earned || log.dateEarned;
                    if (!logDateStr || !workDatesSet.has(logDateStr)) {
                        const logDate = new Date(logDateStr || log.created_at || log.createdAt);
                        if (logDate.getMonth() === m && logDate.getFullYear() === currentYear && logDate <= accrualEndDate) {
                            const val = typeof log.amount === 'number' ? log.amount : (log.day_option === 'half' ? 0.5 : 1);
                            currentEarned += val;
                        }
                    }
                }
            });

            // Cap total pool in this month at 4.0:
            // If carriedAvailable + currentEarned > 4.0, the OLDEST carriedAvailable expires to make room!
            if (carriedAvailable + currentEarned > 4.0) {
                const excess = (carriedAvailable + currentEarned) - 4.0;
                carriedAvailable = Math.max(0, carriedAvailable - excess);
                currentEarned = Math.min(4.0, currentEarned);
            }

            // 3. Manual Used in month m (not linked to leave requests)
            let usedInMonth = 0;
            (compOffData || []).forEach((log: any) => {
                if (log.status === 'used' && !log.leave_request_id && !(log as any).leaveRequestId) {
                    const logDate = new Date(log.date_earned || log.dateEarned || log.created_at || log.createdAt);
                    if (logDate.getMonth() === m && logDate.getFullYear() === currentYear && logDate <= accrualEndDate) {
                        usedInMonth += 1;
                    }
                }
            });

            // 4. Comp Off Leaves in month m (Approved + Pending)
            approvedLeaves.forEach(leave => {
                const type = (leave.leave_type || '').toLowerCase();
                // ONLY Comp Off leaves (exclude floating / blue leave)
                if (type.includes('comp') || type === 'co') {
                    const leaveStart = new Date(leave.start_date.replace(/-/g, '/'));
                    if (leaveStart.getMonth() === m && leaveStart.getFullYear() === currentYear && leaveStart <= monthEnd) {
                        let amount = 0;
                        if (leave.day_option === 'half') amount = 0.5;
                        else {
                            const days = eachDayOfInterval({ start: leaveStart, end: new Date(leave.end_date.replace(/-/g, '/')) });
                            days.forEach(d => {
                                const dStr = format(d, 'yyyy-MM-dd');
                                if (!weeklyOffDays.includes(d.getDay()) && !holidayDates.has(dStr)) {
                                    if (!workDatesSet.has(dStr)) amount += 1;
                                }
                            });
                        }
                        if (leave.status === 'approved' || leave.status === 'correction_made') {
                            usedInMonth += amount;
                        }
                    }
                }
            });

            // Deduct FIFO:
            // First consume carriedAvailable from month m-1
            let remToDeduct = usedInMonth;
            if (carriedAvailable > 0) {
                const deductFromCarried = Math.min(carriedAvailable, remToDeduct);
                carriedAvailable -= deductFromCarried;
                remToDeduct -= deductFromCarried;
            }
            // Then consume current month earnings
            if (remToDeduct > 0 && currentEarned > 0) {
                const deductFromCurrent = Math.min(currentEarned, remToDeduct);
                currentEarned -= deductFromCurrent;
                remToDeduct -= deductFromCurrent;
            }

            if (m === endMonth) {
                // For the currently viewed month, active balance is what is usable right now
                activeBalance = Math.min(4.0, Math.max(0, carriedAvailable + currentEarned));
            } else {
                // End of month m:
                // Pure rolling queue: No calendar expiry. Remaining active credits carry forward to next month up to 4.0 pool cap
                carriedFromPrev = Math.min(4.0, Math.max(0, carriedAvailable + currentEarned));
            }
        }

        balance.compOffActive = activeBalance;
        balance.compOffTotal = activeBalance + balance.compOffUsed;
    }

    balance.debug = {
        staffType,
        qualifyingDaysTotal,
        hasEarnedRule: !!rules.earnedLeaveAccrual,
        earnedRule: rules.earnedLeaveAccrual,
        earnedThisMonth,
        earnedPreviousMonth,
        openingDate: userData.earned_leave_opening_date,
        asOfDate,
        hasSettings: !!settingsData?.attendance_settings,
        officeRules: !!(toCamelCase(settingsData.attendance_settings) as any).office?.earnedLeaveAccrual,
        fieldRules: !!(toCamelCase(settingsData.attendance_settings) as any).field?.earnedLeaveAccrual
    };

    balanceMemoryCache.set(cacheKey, { data: balance, expiresAt: Date.now() + 5 * 60 * 1000 }); // 5-min TTL (was 60s — too short, caused leave cards to vanish after 1 minute)
    if (balance && balance.earnedTotal !== 13.1 && isSignedInUser(userId)) {
      offlineDb.setCache(`leave_balance_${userId}`, balance).catch(() => {});
    }
    return balance;
  },

  /**
   * Leave balances for many employees with one set of bulk queries (chunked by user), instead of
   * ~8 queries per employee. Uses exactly the same rules as getLeaveBalancesForUser.
   * Employees whose bulk load fails fall back to the per-employee path.
   */
  getLeaveBalancesForUsers: async (userIds: string[], asOfDate?: string): Promise<Map<string, LeaveBalance>> => {
    const result = new Map<string, LeaveBalance>();
    const ids = Array.from(new Set(userIds.filter(Boolean).map(String)));
    if (ids.length === 0) return result;

    // Reuse balances computed in the last few minutes.
    const toLoad: string[] = [];
    for (const id of ids) {
      const hit = balanceMemoryCache.get(`${id}_${asOfDate || 'default'}`);
      if (hit && Date.now() < hit.expiresAt && hit.data?.earnedTotal !== 13.1) result.set(id, hit.data);
      else toLoad.push(id);
    }
    if (toLoad.length === 0) return result;

    const status = await Network.getStatus();
    if (!status.connected) {
      const balances = await mapWithConcurrency(toLoad, 6, id => api.getLeaveBalancesForUser(id, asOfDate));
      toLoad.forEach((id, i) => result.set(id, balances[i]));
      return result;
    }
    await ensureSupabaseAuthSession();

    const referenceDate = asOfDate ? new Date(asOfDate.replace(/-/g, '/')) : new Date();
    const currentYear = referenceDate.getFullYear();
    const yearStart = `${currentYear}-01-01`;
    const monthStartStr = format(startOfMonth(referenceDate), 'yyyy-MM-dd');
    const monthEndStr = format(endOfMonth(referenceDate), 'yyyy-MM-dd');

    const chunk = (list: string[], size: number) => {
      const out: string[][] = [];
      for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
      return out;
    };
    const smallChunks = chunk(toLoad, 50);
    const eventChunks = chunk(toLoad, 25);
    const bulk = (chunks: string[][], build: (ids: string[]) => any) =>
      mapWithConcurrency(chunks, 3, ids => fetchAll<any>(build(ids))).then(parts => parts.flat());
    const byUser = (rows: any[]) => {
      const map = new Map<string, any[]>();
      for (const r of rows) {
        const uid = String(r.user_id);
        const list = map.get(uid);
        if (list) list.push(r);
        else map.set(uid, [r]);
      }
      return map;
    };

    let loaded: {
      settingsData: any; users: any[]; leaves: any[]; compOffs: any[]; ot: any[];
      holidays: any[]; recurring: any[]; events: any[]; userHolidays: any[]; children: any[];
    };
    try {
      const [settingsRes, users, leaves, compOffs, ot, holidaysRes, recurring, events, userHolidays, children] = await Promise.all([
        sharedLookup('leave_balance_settings', 60_000, () =>
          supabase.from('settings').select('attendance_settings').eq('id', 'singleton').maybeSingle()),
        bulk(smallChunks, ids => supabase.from('users').select(`id, ${LEAVE_BALANCE_USER_COLUMNS}`).in('id', ids).order('id')),
        bulk(smallChunks, ids => supabase.from('leave_requests')
          .select('user_id, leave_type, start_date, end_date, day_option, status')
          .in('user_id', ids)
          .in('status', ['approved', 'pending_manager_approval', 'pending_hr_confirmation'])
          .gte('start_date', yearStart)
          .lte('start_date', `${currentYear}-12-31`)
          .order('id')),
        bulk(smallChunks, ids => supabase.from('comp_off_logs').select('*').in('user_id', ids)
          .gte('created_at', yearStart)
          .lte('created_at', `${currentYear}-12-31T23:59:59`)
          .order('id')),
        bulk(smallChunks, ids => supabase.from('extra_work_logs').select('user_id, hours_worked')
          .in('user_id', ids).eq('claim_type', 'OT').eq('status', 'Approved')
          .gte('work_date', monthStartStr).lte('work_date', monthEndStr)
          .order('id')),
        sharedLookup('leave_balance_holidays', 60_000, () => supabase.from('holidays').select('*')),
        sharedLookup('leave_balance_recurring_holidays', 60_000, () => api.getRecurringHolidays()),
        bulk(eventChunks, ids => supabase.from('attendance_events')
          .select('id, user_id, timestamp, type')
          .in('user_id', ids)
          .gte('timestamp', yearStart)
          .lte('timestamp', `${currentYear}-12-31`)
          .order('timestamp', { ascending: true })),
        bulk(smallChunks, ids => supabase.from('user_holidays').select('*').in('user_id', ids).order('id')),
        bulk(smallChunks, ids => supabase.from('user_children')
          .select('user_id, date_of_birth, verification_status')
          .in('user_id', ids).eq('verification_status', 'approved')),
      ]);
      if ((settingsRes as any)?.error || (holidaysRes as any)?.error) {
        throw (settingsRes as any)?.error || (holidaysRes as any)?.error;
      }
      loaded = {
        settingsData: (settingsRes as any)?.data,
        users, leaves, compOffs, ot,
        holidays: (holidaysRes as any)?.data || [],
        recurring: (recurring as any[]) || [],
        events, userHolidays, children,
      };
    } catch (err) {
      console.warn('[getLeaveBalancesForUsers] bulk load failed, loading employees one by one:', err);
      const balances = await mapWithConcurrency(toLoad, 6, id => api.getLeaveBalancesForUser(id, asOfDate));
      toLoad.forEach((id, i) => result.set(id, balances[i]));
      return result;
    }

    const usersById = new Map(loaded.users.map((u: any) => [String(u.id), u]));
    const leavesByUser = byUser(loaded.leaves);
    const compOffsByUser = byUser(loaded.compOffs);
    const otByUser = byUser(loaded.ot);
    const eventsByUser = byUser(loaded.events);
    const userHolidaysByUser = byUser(loaded.userHolidays);
    const childrenByUser = byUser(loaded.children);

    // Pure computation from here (no network): run sequentially to keep the UI responsive.
    for (const id of toLoad) {
      const userRow = usersById.get(id);
      const prefetched: LeaveBalancePrefetch | undefined = userRow && loaded.settingsData
        ? {
          settingsData: loaded.settingsData,
          userData: withCompanyLocation({ ...userRow }),
          approvedLeaves: leavesByUser.get(id) || [],
          compOffData: compOffsByUser.get(id) || [],
          otData: otByUser.get(id) || [],
          holidays: loaded.holidays,
          recurringHolidays: loaded.recurring,
          yearEvents: eventsByUser.get(id) || [],
          userHolidays: userHolidaysByUser.get(id) || [],
          approvedChildren: childrenByUser.get(id) || [],
        }
        : undefined; // profile not visible / settings missing: use the per-employee path and its fallbacks
      try {
        result.set(id, await api.getLeaveBalancesForUser(id, asOfDate, prefetched));
      } catch (err) {
        console.warn(`[getLeaveBalancesForUsers] balance failed for ${id}:`, err);
      }
    }
    return result;
  },

  getCountableDays: async (userId: string, fromDate: string, toDate: string, holidays: any[], recurringHolidays: any[], rules: StaffAttendanceRules, staffType: string): Promise<number> => {
    // 1. Fetch attendance events for the period
    const { data: events, error } = await supabase
      .from('attendance_events')
      .select('timestamp')
      .eq('user_id', userId)
      .gte('timestamp', startOfDay(new Date(fromDate)).toISOString())
      .lte('timestamp', endOfDay(new Date(toDate)).toISOString());
    
    if (error) throw error;
    
    // User requested refinement: if no attendance events are found in the period, return 0 countable days.
    // This prevents accrual for employees who haven't started working or are totally inactive.
    if (!events || events.length === 0) return 0;

    const attendedDates = new Set((events || []).map(e => format(new Date(e.timestamp), 'yyyy-MM-dd')));
    const holidayDates = new Set(holidays.map(h => format(new Date(h.date), 'yyyy-MM-dd')));
    
    // Group active days by week (Monday-start) for Week Off eligibility
    const activeDaysPerWeek: Record<string, number> = {};
    attendedDates.forEach(dateStr => {
        const d = new Date(dateStr.replace(/-/g, '/'));
        const weekKey = format(startOfWeek(d, { weekStartsOn: 1 }), 'yyyy-MM-dd');
        activeDaysPerWeek[weekKey] = (activeDaysPerWeek[weekKey] || 0) + 1;
    });

    // Include fixed holidays
    const yearOfInterval = new Date(toDate).getFullYear();
    FIXED_HOLIDAYS.forEach(fh => {
      holidayDates.add(`${yearOfInterval}${fh.date}`);
    });

    // Include holidays from the pool
    if (rules.holidayPool) {
        rules.holidayPool.forEach((hp: any) => {
            if (hp.date.startsWith('-')) {
                holidayDates.add(`${yearOfInterval}${hp.date}`);
            }
        });
    }

    let countableCount = 0;
    const interval = { start: new Date(fromDate), end: new Date(toDate) };
    const days = eachDayOfInterval(interval);

    days.forEach(day => {
      const dateStr = format(day, 'yyyy-MM-dd');
      
      // Case 1: Employee worked (at least one attendance event)
      if (attendedDates.has(dateStr)) {
        countableCount++;
        return;
      }

      // Case 2: It's a public holiday (Custom + Fixed)
      if (holidayDates.has(dateStr)) {
        countableCount++;
        return;
      }

      // Case 3: It's a week-off day
      // RULE: Week off only counts if user was active for at least 2 days in that week
      const weekKey = format(startOfWeek(day, { weekStartsOn: 1 }), 'yyyy-MM-dd');
      const activeCount = activeDaysPerWeek[weekKey] || 0;

      if (activeCount >= 2) {
          // a) Check weeklyOffDays rule (index-based)
          const dayOfWeek = getDay(day); // 0 = Sunday, 1 = Monday, ...
          if ((rules.weeklyOffDays || [0]).includes(dayOfWeek)) {
            countableCount++;
            return;
          }

          // b) Check recurring holidays (specifically role-based week-offs like "Every Sunday")
          const isRecurring = recurringHolidays.some(rh => {
            const rhType = rh.type || rh.roleType;
            const rhN = typeof rh.n !== 'undefined' ? rh.n : rh.occurrence;

            if (rh.day !== format(day, 'EEEE')) return false;
            if (rhN === 0) return true; // 0 usually means every
            const dayOfMonth = day.getDate();
            const nth = Math.ceil(dayOfMonth / 7);
            if (rhN !== nth) return false;
            if (rhType && rhType !== staffType) return false;
            return true;
          });

          if (isRecurring) {
            countableCount++;
            return;
          }
      }
    });

    return countableCount;
  },
  markRelatedNotificationsAsRead: async (leaveRequestId: string): Promise<void> => {
    try {
      await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('is_read', false)
        .filter('metadata->>leaveRequestId', 'eq', leaveRequestId);
    } catch (err) {
      console.warn('Failed to auto-resolve leave notification:', err);
    }
  },
  submitLeaveRequest: async (data: Omit<LeaveRequest, 'id' | 'status' | 'currentApproverId' | 'approvalHistory'>): Promise<LeaveRequest> => {
    const status = await Network.getStatus();
    const recordId = (data as any).id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'lr_' + Date.now());
    const now = new Date().toISOString();
    const offlineRequest: LeaveRequest = {
      ...data,
      id: recordId,
      status: 'pending_manager_approval',
      currentApproverId: (data as any).currentApproverId || null,
      approvalHistory: [],
      createdAt: (data as any).createdAt || now,
    };

    if (!status.connected) {
      await offlineDb.addToOutbox({
        table_name: 'leave_requests',
        action: 'INSERT',
        payload: offlineRequest,
      });

      // Update local cache for leave requests
      const cached = (await offlineDb.getCache('leave_requests')) || [];
      await offlineDb.setCache('leave_requests', [offlineRequest, ...cached.filter((r: any) => r.id !== recordId)]);

      return offlineRequest;
    }

    // --- Server-side validation of leave balance, eligibility, and rules ---
    const balances = await api.getLeaveBalancesForUser(data.userId, data.startDate);
    
    // Resolve rules for this user
    const { data: userProfile, error: userError } = await supabase
      .from('users')
      .select('reporting_manager_id, role_id, society_id, joining_date, created_at, earned_leave_opening_date, sick_leave_opening_date, comp_off_opening_date, floating_leave_opening_date, child_care_leave_opening_date')
      .eq('id', data.userId)
      .single();
    if (userError) throw userError;

    const { data: settingsData } = await supabase
      .from('settings')
      .select('attendance_settings')
      .eq('id', 'singleton')
      .single();

    let rules: StaffAttendanceRules | undefined;
    if (settingsData?.attendance_settings) {
      const camelSettings = toCamelCase(settingsData.attendance_settings) as AttendanceSettings;
      const staffType = getStaffCategory(userProfile.role_id, userProfile.society_id, camelSettings);
      rules = camelSettings[staffType];
    }

    const startD = new Date(data.startDate.replace(/-/g, '/'));
    const endD = new Date(data.endDate.replace(/-/g, '/'));
    const requestedDays = data.dayOption === 'half' ? 0.5 : differenceInCalendarDays(endD, startD) + 1;

    const leaveTypeLower = data.leaveType.toLowerCase();

    // Validate leave start date against opening date
    let targetOpeningDateStr: string | null = null;
    if (leaveTypeLower.includes('earned') || leaveTypeLower === 'el') {
      targetOpeningDateStr = userProfile.earned_leave_opening_date;
    } else if (leaveTypeLower.includes('sick') || leaveTypeLower === 'sl' || leaveTypeLower === 's/l') {
      targetOpeningDateStr = userProfile.sick_leave_opening_date;
    } else if (leaveTypeLower.includes('comp') || leaveTypeLower === 'co') {
      targetOpeningDateStr = userProfile.comp_off_opening_date;
    } else if ((leaveTypeLower.includes('floating') || leaveTypeLower === 'fh' || leaveTypeLower.includes('blue leave')) && !leaveTypeLower.includes('work')) {
      targetOpeningDateStr = userProfile.floating_leave_opening_date;
    } else if (leaveTypeLower.includes('child')) {
      targetOpeningDateStr = userProfile.child_care_leave_opening_date;
    } else if (leaveTypeLower.includes('pink')) {
      targetOpeningDateStr = userProfile.joining_date || (userProfile.created_at ? userProfile.created_at.split('T')[0] : null);
    }

    if (targetOpeningDateStr) {
      const openingDateObj = new Date(targetOpeningDateStr.replace(/-/g, '/'));
      if (startD < openingDateObj) {
        const formatted = `${String(openingDateObj.getDate()).padStart(2, '0')}-${String(openingDateObj.getMonth() + 1).padStart(2, '0')}-${openingDateObj.getFullYear()}`;
        throw new Error(`You cannot apply for ${data.leaveType} before your opening date of ${formatted}.`);
      }
    }

    // Earned and Child Care Leave eligibility check: must be >= 3 months after joining date
    if (['earned', 'child care', 'childcare', 'child'].some(t => leaveTypeLower.includes(t))) {
      const joinDateStr = userProfile.joining_date || userProfile.created_at;
      if (joinDateStr) {
        const joinDate = new Date(joinDateStr.split('T')[0].replace(/-/g, '/'));
        const eligibilityDate = new Date(joinDate);
        eligibilityDate.setMonth(eligibilityDate.getMonth() + 3);
        
        if (startD < eligibilityDate) {
          const formatted = `${String(eligibilityDate.getDate()).padStart(2, '0')}-${String(eligibilityDate.getMonth() + 1).padStart(2, '0')}-${eligibilityDate.getFullYear()}`;
          throw new Error(`You are not eligible to apply for ${data.leaveType} yet. You can only apply for this leave starting from ${formatted} (3 months after your joining date).`);
        }
      }
    }

    // 1. Maternity Leave validation
    if (leaveTypeLower.includes('maternity')) {
      if (balances.maternityTotal === 0) {
        throw new Error(`Maternity leave is only available to female employees with at least ${rules?.maternityMinTenureMonths ?? 6} months of tenure.`);
      }
      if (balances.maternityUsed + balances.maternityPending + requestedDays > balances.maternityTotal) {
        throw new Error(`Insufficient maternity leave balance. Requested: ${requestedDays} days, Available: ${balances.maternityTotal - balances.maternityUsed - balances.maternityPending} days.`);
      }
    }

    // 2. Child Care Leave validation
    else if (leaveTypeLower.includes('child care') || leaveTypeLower.includes('childcare') || leaveTypeLower.includes('child')) {
      if (balances.childCareTotal === 0) {
        throw new Error('Child Care Leave is only available to female employees with verified children under 15 years of age.');
      }
      if (balances.childCareUsed + balances.childCarePending + requestedDays > balances.childCareTotal) {
        throw new Error(`Insufficient child care leave balance. Requested: ${requestedDays} days, Available: ${balances.childCareTotal - balances.childCareUsed - balances.childCarePending} days.`);
      }
    }

    // 3. Pink Leave validation
    else if (leaveTypeLower.includes('pink')) {
      if (balances.pinkTotal === 0) {
        throw new Error('Pink leave is only available to female employees.');
      }
      if (balances.pinkUsed + balances.pinkPending + requestedDays > balances.pinkTotal) {
        throw new Error(`Insufficient pink leave balance. Requested: ${requestedDays} days, Available: ${balances.pinkTotal - balances.pinkUsed - balances.pinkPending} days.`);
      }
    }

    // 4. Sick Leave prescription gate validation
    else if (leaveTypeLower.includes('sick') || leaveTypeLower === 'sl' || leaveTypeLower === 's/l') {
      const threshold = rules?.sickLeaveCertificateThreshold ?? 3;
      const isWaived = (data as any).bypassDoctorCertificate === true;
      if (requestedDays >= threshold && !data.doctorCertificate && !isWaived) {
        throw new Error(`A medical certificate is mandatory for sick leave of ${threshold} or more days.`);
      }
      if (balances.sickUsed + balances.sickPending + requestedDays > balances.sickTotal) {
        throw new Error(`Insufficient sick leave balance. Requested: ${requestedDays} days, Available: ${balances.sickTotal - balances.sickUsed - balances.sickPending} days.`);
      }
    }

    // 5. Standard leave balance validations
    else if (leaveTypeLower.includes('earned') || leaveTypeLower === 'el') {
      if (balances.earnedUsed + balances.earnedPending + requestedDays > balances.earnedTotal) {
        throw new Error(`Insufficient earned leave balance. Requested: ${requestedDays} days, Available: ${balances.earnedTotal - balances.earnedUsed - balances.earnedPending} days.`);
      }
    }
    else if ((leaveTypeLower.includes('floating') || leaveTypeLower === 'fh' || leaveTypeLower.includes('blue leave')) && !leaveTypeLower.includes('work')) {
      const now = new Date();
      const reqMonthStart = startOfMonth(startD);
      const reqMonthEnd = endOfMonth(startD);
      let thirdSat: Date | null = null;
      let satCnt = 0;
      for (const d of eachDayOfInterval({ start: reqMonthStart, end: reqMonthEnd })) {
        if (d.getDay() === 6) {
          satCnt++;
          if (satCnt === 3) {
            thirdSat = d;
            break;
          }
        }
      }

      if (thirdSat) {
        // 1. Advance check
        if (startOfDay(now) < startOfDay(thirdSat)) {
          throw new Error(`Blue Leave cannot be applied in advance. You can only apply after working on the 3rd Saturday (${format(thirdSat, 'dd-MM-yyyy')}).`);
        }

        // 2. Date check
        if (startD < thirdSat) {
          throw new Error(`Blue Leave can only be applied for dates after the 3rd Saturday (${format(thirdSat, 'dd-MM-yyyy')}) within the same month.`);
        }

        // 3. Same-month check
        if (startD.getMonth() !== endD.getMonth() || startD.getFullYear() !== endD.getFullYear()) {
          throw new Error('Blue Leave must be taken within the same calendar month and cannot span across months.');
        }

        // 4. Month expiry check
        if (reqMonthEnd < startOfDay(now)) {
          throw new Error('This Blue Leave has expired. Blue Leave must be used within the same calendar month in which it was earned.');
        }

        // 5. 3rd Saturday Attendance check
        const thirdSatStr = format(thirdSat, 'yyyy-MM-dd');
        const dayEvents = await api.getAttendanceEvents(data.userId, `${thirdSatStr}T00:00:00Z`, `${thirdSatStr}T23:59:59Z`);
        const hasWorked = dayEvents && dayEvents.some((e: any) => 
          ['punch-in', 'site-in', 'punch_in', 'site_in', 'check-in', 'checkin'].includes(String(e.type || '').toLowerCase())
        );

        if (!hasWorked) {
          // Check approved Blue Leave Work requests or corrections
          const { data: userReqs } = await api.getLeaveRequests({ userId: data.userId });
          const hasApprovedBLW = userReqs && userReqs.some((r: any) => {
            const rType = String(r.leaveType || r.leave_type || '').toLowerCase();
            return r.startDate === thirdSatStr && 
                   (r.status === 'approved' || r.status === 'correction_made') && 
                   (rType.includes('blue leave work') || rType.includes('correction') || rType.includes('comp'));
          });
          if (!hasApprovedBLW) {
            throw new Error(`You did not work on the 3rd Saturday (${format(thirdSat, 'dd-MM-yyyy')}) and are not eligible for Blue Leave.`);
          }
        }
      }

      if (balances.floatingUsed + balances.floatingPending + requestedDays > balances.floatingTotal) {
        throw new Error(`Insufficient Blue Leave balance. Requested: ${requestedDays} days, Available: ${balances.floatingTotal - balances.floatingUsed - balances.floatingPending} days.`);
      }
    }
    else if (leaveTypeLower.includes('comp') || leaveTypeLower === 'co') {
      if (balances.compOffUsed + balances.compOffPending + requestedDays > balances.compOffTotal) {
        throw new Error(`Insufficient comp off balance. Requested: ${requestedDays} days, Available: ${balances.compOffTotal - balances.compOffUsed - balances.compOffPending} days.`);
      }
    }

    const dataWithPaths = await processFilesForUpload(data, data.userId, '', 'leave');
    const dbData = toSnakeCase(dataWithPaths);
    
    delete dbData.user_name;

    let insertedData: any;
    try {
      const { data: resData, error: insertError } = await supabase.from('leave_requests').insert({ 
        ...dbData, 
        id: recordId,
        status: 'pending_manager_approval', 
        current_approver_id: userProfile.reporting_manager_id || null, 
        approval_history: [] 
      }).select('*').single();
      
      if (insertError) throw insertError;
      insertedData = resData;
    } catch (insertErr: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(insertErr?.message || insertErr))) {
        await offlineDb.addToOutbox({
          table_name: 'leave_requests',
          action: 'INSERT',
          payload: { ...offlineRequest, currentApproverId: userProfile.reporting_manager_id || null },
        });
        const cached = (await offlineDb.getCache('leave_requests')) || [];
        await offlineDb.setCache('leave_requests', [offlineRequest, ...cached.filter((r: any) => r.id !== recordId)]);
        return offlineRequest;
      }
      throw insertErr;
    }

    if (userProfile.reporting_manager_id) {
      try {
        const isBLW = data.leaveType === 'Blue Leave Work' || String(data.leaveType || '').toLowerCase().includes('blue leave work');
        dispatchNotificationFromRules('leave_request', {
          actorName: data.userName || 'An employee',
          actionText: isBLW 
            ? 'has requested approval to work on 3rd Saturday (Blue Leave Work)' 
            : `has submitted a new ${data.leaveType} leave request`,
          locString: '',
          title: isBLW ? '3rd Saturday Work Request' : undefined,
          link: '/my-team',
          actor: { 
            id: data.userId, 
            name: data.userName || 'Employee', 
            role: 'staff',
            reportingManagerId: userProfile.reporting_manager_id 
          },
          metadata: {
            leaveRequestId: insertedData.id,
            title: isBLW ? '3rd Saturday Work Request' : undefined
          }
        });
      } catch (notifError) {
        console.error('Failed to trigger leave notification:', notifError);
      }
    }

    return toCamelCase(insertedData);
  },
  updateLeaveRequest: async (id: string, updates: Partial<LeaveRequest>): Promise<LeaveRequest> => {
    const dbData = toSnakeCase(updates);
    delete dbData.user_name; // Ensure user_name is not sent

    const { data, error } = await supabase.from('leave_requests').update(dbData).eq('id', id).select().single();
    if (error) throw error;
    return toCamelCase(data);
  },
  updateLeaveType: async (requestId: string, newType: LeaveType): Promise<void> => {
    // 1. Fetch current request data
    const { data: request, error: fetchError } = await supabase
      .from('leave_requests')
      .select('user_id, leave_type, status, start_date, end_date, day_option')
      .eq('id', requestId)
      .single();
    
    if (fetchError) throw fetchError;
    const oldType = request.leave_type;

    // 2. If already approved, manage comp off logs
    if (request.status === 'approved') {
      // Case A: Old type was Comp Off -> Restore logs to 'earned'
      if (oldType === 'Comp Off' && newType !== 'Comp Off') {
        await supabase
          .from('comp_off_logs')
          .update({ status: 'earned', leave_request_id: null })
          .eq('leave_request_id', requestId);
      }
      
      // Case B: New type is Comp Off -> Consume available 'earned' logs
      if (newType === 'Comp Off' && oldType !== 'Comp Off') {
        const leaveDays = request.day_option === 'half' ? 0.5 : differenceInCalendarDays(new Date(request.end_date.replace(/-/g, '/')), new Date(request.start_date.replace(/-/g, '/'))) + 1;
        const { data: availableLogs } = await supabase
          .from('comp_off_logs')
          .select('id')
          .eq('user_id', request.user_id)
          .eq('status', 'earned')
          .limit(Math.ceil(leaveDays));
        
        if (availableLogs && availableLogs.length > 0) {
          await supabase
            .from('comp_off_logs')
            .update({ status: 'used', leave_request_id: requestId })
            .in('id', availableLogs.map(l => l.id));
        }
      }
    }

    // 3. Update the leave request type
    const { error: updateError } = await supabase
      .from('leave_requests')
      .update({ leave_type: newType })
      .eq('id', requestId);
    
    if (updateError) throw updateError;
  },
  cancelLeaveRequest: async (id: string): Promise<void> => {
    const { error } = await supabase.from('leave_requests').delete().eq('id', id);
    if (error) throw error;
  },
  deleteLeaveRequest: async (id: string): Promise<void> => {
    const { error } = await supabase.from('leave_requests').delete().eq('id', id);
    if (error) throw error;
  },
  getLeaveRequests: async (filter?: { userId?: string, userIds?: string[], status?: string | string[], leaveType?: string, leaveTypes?: string[], forApproverId?: string, startDate?: string, endDate?: string, page?: number, pageSize?: number }): Promise<{ data: LeaveRequest[], total: number }> => {
    const normalizeLeaveRequest = (r: any): LeaveRequest => {
        const userObj = Array.isArray(r.users) ? r.users[0] : r.users;
        return {
            ...r,
            userName: r.userName || userObj?.name || 'Unknown',
            userPhotoUrl: r.userPhotoUrl || userObj?.photo_url || userObj?.photoUrl || undefined,
        };
    };

    const status = await Network.getStatus();
    if (!status.connected) {
        const cached = await offlineDb.getCache('leave_requests') || [];
        const filtered = cached.filter((r: any) => {
            if (filter?.userId && r.userId !== filter.userId) return false;
            if (filter?.userIds && !filter.userIds.includes(r.userId)) return false;
            if (filter?.leaveType && r.leaveType !== filter.leaveType) return false;
            if (filter?.leaveTypes && !filter.leaveTypes.includes(r.leaveType)) return false;
            if (filter?.status) {
                if (Array.isArray(filter.status)) {
                    if (!filter.status.includes(r.status)) return false;
                } else {
                    if (r.status !== filter.status) return false;
                }
            }
            return true;
        });
        return { data: filtered.map(normalizeLeaveRequest), total: filtered.length };
    }

    // Ensure session is hydrated so RLS returns user's records instead of empty array
    await ensureSupabaseAuthSession();

    // An exact count makes Postgres walk every matching row (and its RLS checks) a second
    // time; only paged callers need the total.
    const isPaged = Boolean(filter?.page && filter?.pageSize);
    let query = supabase.from('leave_requests').select('*, users!leave_requests_user_id_fkey(name, photo_url)', isPaged ? { count: 'exact' } : undefined);
    if (filter?.userId) query = query.eq('user_id', filter.userId);
    if (filter?.userIds) query = query.in('user_id', filter.userIds);
    if (filter?.leaveType) query = query.eq('leave_type', filter.leaveType);
    if (filter?.leaveTypes) query = query.in('leave_type', filter.leaveTypes);
    
    if (filter?.status) {
      if (Array.isArray(filter.status)) {
        query = query.in('status', filter.status);
      } else {
        query = query.eq('status', filter.status);
      }
    }
    
    // Approver view: employees whose L1 manager is this person (L2/L3 only when the
    // employee has no L1), plus leaves where current_approver_id is this person
    if (filter?.forApproverId) {
      // Who this person approves for: department-based for senior roles with
      // ticked departments, otherwise the L1 rule (see resolveApproveeIds)
      let extraUserIds: string[];
      const approvees = await resolveApproveeIds(filter.forApproverId);
      if (approvees) {
        extraUserIds = Array.from(approvees);
      } else {
        // Fallback until 20261127190000 is applied: L1 rule
        const { data: extraUsers } = await supabase.from('users')
          .select('id')
          .or(`reporting_manager_id.eq.${filter.forApproverId},and(reporting_manager_id.is.null,or(reporting_manager_2_id.eq.${filter.forApproverId},reporting_manager_3_id.eq.${filter.forApproverId}))`);
        extraUserIds = (extraUsers || []).map(u => u.id);
      }

      // A leave still waiting for its manager only reaches the people who approve
      // for that employee. A stale current_approver_id (manager changed later)
      // must not keep showing it to someone else.
      if (extraUserIds.length > 0) {
        query = query.or(`status.neq.pending_manager_approval,user_id.in.(${extraUserIds.join(',')})`);
      } else {
        query = query.neq('status', 'pending_manager_approval');
      }

      if (extraUserIds.length > 0) {
        // Match: current_approver_id = this approver OR user_id is in the team users list
        query = query.or(`current_approver_id.eq.${filter.forApproverId},user_id.in.(${extraUserIds.join(',')})`);
      } else {
        query = query.eq('current_approver_id', filter.forApproverId);
      }
    }

    if (filter?.startDate && filter?.endDate) {
      query = query.lte('start_date', filter.endDate).gte('end_date', filter.startDate);
    }

    if (filter?.page && filter?.pageSize) {
      const from = (filter.page - 1) * filter.pageSize;
      const to = from + filter.pageSize - 1;
      query = query.range(from, to);
    }

    try {
    const { data, count, error } = (await withTimeout(
      query.order('start_date', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }) as any,
      15000,
      'Fetch leave requests timed out'
    )) as any;
    if (error) return api.handleError(error);
    
    // If cloud query returned empty array (due to unauthenticated RLS or token issue),
    // fall back to offline cache so user's approved leave history is never wiped
    if ((!data || data.length === 0) && filter?.userId) {
      const cached = (await offlineDb.getCache('leave_requests')) || [];
      const userCached = cached.filter((r: any) => {
        if (r.userId !== filter.userId) return false;
        if (filter?.status) {
          if (Array.isArray(filter.status)) {
            if (!filter.status.includes(r.status)) return false;
          } else if (r.status !== filter.status) return false;
        }
        if (filter?.leaveType && r.leaveType !== filter.leaveType) return false;
        return true;
      });
      if (userCached.length > 0) {
        return { data: userCached.map(normalizeLeaveRequest), total: userCached.length };
      }
    }

    // Get unique approver IDs (current and historical)
    const approverIdsSet = new Set<string>();
    (data || []).forEach(item => {
      if (item.current_approver_id) approverIdsSet.add(item.current_approver_id);
      if (item.approval_history && Array.isArray(item.approval_history)) {
        item.approval_history.forEach((record: any) => {
          if (record.approverId || record.approver_id) {
            approverIdsSet.add(record.approverId || record.approver_id);
          }
        });
      }
    });
    const approverIds = [...approverIdsSet];
    
    // Fetch approver names and photos if there are any
    let approverMap: Record<string, string> = {};
    let approverPhotoMap: Record<string, string | null> = {};
    if (approverIds.length > 0) {
      const { data: approvers } = await supabase.from('users').select('id, name, photo_url').in('id', approverIds);
      const camelApprovers = (approvers || []).map(toCamelCase);
      approverMap = camelApprovers.reduce((acc: any, user: any) => ({ ...acc, [user.id]: user.name }), {});
      approverPhotoMap = camelApprovers.reduce((acc: any, user: any) => ({ ...acc, [user.id]: user.photoUrl || null }), {});
    }
    
    const formattedData = (data || []).map(item => {
      const camelItem = toCamelCase(item);
      const userObj = Array.isArray(item.users) ? item.users[0] : item.users;
      const camelUserObj = Array.isArray(camelItem.users) ? camelItem.users[0] : camelItem.users;
      
      let mappedApprovalHistory = camelItem.approvalHistory || [];
      if (Array.isArray(mappedApprovalHistory)) {
          mappedApprovalHistory = mappedApprovalHistory.map((record: any) => {
              const aId = record.approverId || record.approver_id;
              return {
                  ...record,
                  approverName: record.approverName || record.approver_name || (aId ? (approverMap[aId] || null) : null),
                  approverPhotoUrl: aId ? (approverPhotoMap[aId] || null) : null
              };
          });
      }

      return {
        ...camelItem,
        approvalHistory: mappedApprovalHistory,
        userName: userObj?.name || camelUserObj?.name || camelItem.userName || 'Unknown',
        userPhotoUrl: camelUserObj?.photoUrl || userObj?.photo_url || camelItem.userPhotoUrl || undefined,
        currentApproverName: item.current_approver_id ? (approverMap[item.current_approver_id] || null) : null,
        currentApproverPhotoUrl: item.current_approver_id ? (approverPhotoMap[item.current_approver_id] || null) : null
      };
    });

    // Cache for offline (only when non-empty to protect cache integrity)
    if (!filter?.page && formattedData && formattedData.length > 0) {
        const existing = (await offlineDb.getCache('leave_requests')) || [];
        const otherUsers = filter?.userId ? existing.filter((r: any) => r.userId !== filter.userId) : [];
        await offlineDb.setCache('leave_requests', [...otherUsers, ...formattedData]);
    }

    return { data: formattedData, total: isPaged ? (count || 0) : formattedData.length };
    } catch (err) {
      console.warn('Failed to fetch leave requests from cloud, falling back to cache:', err);
      const cached = (await offlineDb.getCache('leave_requests')) || [];
      return { data: cached.map(normalizeLeaveRequest), total: cached.length };
    }
  },
  getTasks: async (filter?: { page?: number, pageSize?: number }): Promise<any> => {
    // 1. Try to get from cloud if online
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        let query = supabase.from('tasks').select('*', { count: 'exact' });
        
        const isPaginated = filter?.page !== undefined && filter?.pageSize !== undefined;
        if (isPaginated) {
          const from = (filter!.page! - 1) * filter!.pageSize!;
          const to = from + filter!.pageSize! - 1;
          query = query.range(from, to);
        }
        
        const { data, count, error } = await query.order('created_at', { ascending: false });
        if (error) throw error;
        
        const formattedData = (data || []).map(toCamelCase);
        
        // Cache the latest tasks (for simplicity, we cache the whole list if not paginated)
        if (!isPaginated) {
            await offlineDb.setCache('tasks', formattedData);
        }

        if (isPaginated) {
          return { data: formattedData, total: count || 0 };
        }
        return formattedData;
      } catch (err) {
        console.warn('Failed to fetch tasks from cloud, falling back to cache');
      }
    }
    
    // 2. Fallback to local cache
    const cachedTasks = await offlineDb.getCache('tasks');
    if (filter?.page !== undefined && filter?.pageSize !== undefined) {
        return { data: cachedTasks || [], total: (cachedTasks || []).length };
    }
    return cachedTasks || [];
  },
  createTask: async (taskData: Partial<Task>): Promise<Task> => {
    const status = await Network.getStatus();
    const recordId = taskData.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'task_' + Date.now());
    const now = new Date().toISOString();
    const offlineTask: Task = {
      ...taskData,
      id: recordId,
      name: taskData.name || 'Untitled Task',
      priority: taskData.priority || 'Medium',
      createdAt: taskData.createdAt || now,
      status: taskData.status || 'To Do',
      escalationStatus: taskData.escalationStatus || 'None',
    };

    if (!status.connected) {
       await offlineDb.addToOutbox({ table_name: 'tasks', action: 'INSERT', payload: offlineTask });
       
       // Optimistic Cache update
       const cached = (await offlineDb.getCache('tasks')) || [];
       await offlineDb.setCache('tasks', [offlineTask, ...cached.filter((t: any) => t.id !== recordId)]);

       return toCamelCase(offlineTask);
    }

    try {
      const { data, error } = await supabase.from('tasks').insert(toSnakeCase({ ...offlineTask, id: recordId })).select().single();
      if (error) throw error;
      const formatted = toCamelCase(data);
      const cached = (await offlineDb.getCache('tasks')) || [];
      await offlineDb.setCache('tasks', [formatted, ...cached.filter((t: any) => t.id !== recordId)]);

      // Trigger rule-based notification
      if (data.assigned_to_id) {
          dispatchNotificationFromRules('task_assigned', {
              actorName: data.name,
              actionText: 'has been assigned',
              locString: '',
              actor: { id: data.created_by_id || '', name: 'System', role: 'admin' }
          });
      }

      return formatted;
    } catch (err: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(err?.message || err))) {
        await offlineDb.addToOutbox({ table_name: 'tasks', action: 'INSERT', payload: offlineTask });
        const cached = (await offlineDb.getCache('tasks')) || [];
        await offlineDb.setCache('tasks', [offlineTask, ...cached.filter((t: any) => t.id !== recordId)]);
        return toCamelCase(offlineTask);
      }
      throw err;
    }
  },
  updateTask: async (id: string, updates: Partial<Task>): Promise<Task> => {
    const status = await Network.getStatus();
    const payloadToQueue: any = { id, ...updates };

    if (!status.connected) {
        await offlineDb.addToOutbox({ table_name: 'tasks', action: 'UPDATE', payload: payloadToQueue });
        // Optimistic cache update
        const cached = (await offlineDb.getCache('tasks')) || [];
        const updated = cached.map((t: any) => (t.id === id ? { ...t, ...updates } : t));
        await offlineDb.setCache('tasks', updated);
        return { id, ...updates } as Task;
    }

    // Handle completion photo upload
    if ((updates as any)?.completionPhoto && (updates as any).completionPhoto.file) {
      const completion: any = (updates as any).completionPhoto;
      const file: File = completion.file;
      try {
        const { path } = await api.uploadDocument(file, TASK_ATTACHMENTS_BUCKET);
        // Replace the completionPhoto with a JSON object containing metadata and the path
        (updates as any).completionPhoto = {
          name: completion.name,
          type: completion.type,
          size: completion.size,
          path,
        };
      } catch (uploadError) {
        console.error('Failed to upload task completion photo:', uploadError);
        // Remove the file property to avoid sending File object to database
        delete (updates as any).completionPhoto;
      }
    }

    try {
      const { data, error } = await supabase.from('tasks').update(toSnakeCase(updates)).eq('id', id).select().single();
      if (error) throw error;
      const formatted = toCamelCase(data);
      const cached = (await offlineDb.getCache('tasks')) || [];
      const updated = cached.map((t: any) => (t.id === id ? { ...t, ...formatted } : t));
      await offlineDb.setCache('tasks', updated);

      // Trigger notification if task is completed
      if (updates.status === 'Done') {
        dispatchNotificationFromRules('task_completed', {
          actorName: data.name,
          actionText: 'has been completed',
          locString: '',
          actor: { id: data.assigned_to_id || '', name: 'Staff', role: 'staff' }
        });
      }

      return formatted;
    } catch (err: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(err?.message || err))) {
        await offlineDb.addToOutbox({ table_name: 'tasks', action: 'UPDATE', payload: payloadToQueue });
        const cached = (await offlineDb.getCache('tasks')) || [];
        const updated = cached.map((t: any) => (t.id === id ? { ...t, ...updates } : t));
        await offlineDb.setCache('tasks', updated);
        return { id, ...updates } as Task;
      }
      throw err;
    }
  },
  deleteTask: async (id: string): Promise<void> => {
    const { error } = await supabase.from('tasks').delete().eq('id', id);
    if (error) throw error;
  },
  runAutomaticEscalations: async (): Promise<{ updatedTasks: Task[], newNotifications: Notification[] }> => {
    const { data, error } = await supabase.functions.invoke('run-escalations');
    if (error) throw error;
    return toCamelCase(data);
  },
  getNotifications: async (userId: string): Promise<Notification[]> => {
    // Validate UUID to prevent 400 Bad Request errors from Supabase/PostgREST
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!userId || !uuidRegex.test(userId)) {
      console.warn('[API] getNotifications: Invalid or missing userId (UUID expected):', userId);
      return [];
    }
    
    const { data, error } = await supabase.from('notifications').select('*').eq('user_id', userId).order('created_at', { ascending: false });
    if (error) return api.handleError(error);
    return (data || []).map(toCamelCase);
  },
  createNotification: async (data: Omit<Notification, 'id' | 'createdAt' | 'isRead'>): Promise<Notification> => {
    // Filter out 'title' if present, as the table does not support it
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { title, ...validData } = data;

    if (validData.userId === 'ALL_USERS_BROADCAST') {
      const { error } = await supabase.rpc('broadcast_notification', {
        p_message: validData.message,
        p_type: validData.type || 'info',
        p_severity: (validData as any).severity || 'Low',
        p_metadata: (validData as any).metadata || {},
        p_link_to: validData.linkTo || (validData as any).link || null
      });
      if (error) throw error;
    
    // Trigger real push broadcast via FCM Edge Function
    supabase.functions.invoke('send-notification', {
      body: {
        broadcast: true,
        title: 'Important Alert',
        message: validData.message,
        url: validData.linkTo || (validData as any).link || null,
        type: validData.type || 'info',
        severity: (validData as any).severity || 'Low',
        metadata: {
          ...(validData as any).metadata,
          isBroadcast: true,
          sentAt: new Date().toISOString()
        }
      }
    }).catch(err => console.warn('Failed to trigger push broadcast:', err));

    return { ...data, id: 'broadcast', createdAt: new Date().toISOString(), isRead: false } as Notification;
  }

    // No .select() here: RLS only lets the sender read back notifications of
    // their own / their team's (or admin roles), so INSERT ... RETURNING fails
    // when e.g. staff notify their manager or HR notifies someone outside
    // their team. Callers don't use the DB-generated row.
    const { error } = await supabase.from('notifications').insert(toSnakeCase(validData));
    if (error) throw error;

    // Trigger real push notification via FCM Edge Function
    supabase.functions.invoke('send-notification', {
      body: {
        user_id: validData.userId,
        title: title || 'Paradigm Services',
        message: validData.message,
        data: {
          link: validData.linkTo || (validData as any).link || '',
          ...(validData as any).metadata
        }
      }
    }).catch(err => console.warn('Failed to trigger FCM push for individual notification:', err));

    return { ...validData, id: '', createdAt: new Date().toISOString(), isRead: false } as Notification;
  },
  markNotificationAsRead: async (id: string): Promise<void> => {
    await supabase.from('notifications').update({ is_read: true }).eq('id', id);
  },
  markAllNotificationsAsRead: async (userId: string): Promise<void> => {
    await supabase.from('notifications').update({ is_read: true }).eq('user_id', userId).eq('is_read', false);
  },
  markNotificationsAsRead: async (ids: string[]): Promise<void> => {
    if (!ids || ids.length === 0) return;
    await supabase.from('notifications').update({ is_read: true }).in('id', ids);
  },
  acknowledgeNotification: async (id: string): Promise<void> => {
    const { error } = await supabase.from('notifications').update({ 
      acknowledged_at: new Date().toISOString(),
      is_read: true 
    }).eq('id', id);
    if (error) throw error;
  },
  logCommunication: async (log: Omit<CommunicationLog, 'id' | 'createdAt'>): Promise<void> => {
    const { error } = await supabase.from('communication_logs').insert(toSnakeCase(log));
    if (error) throw error;
  },

  getNotificationRules: async (): Promise<NotificationRule[]> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = await supabase.from('notification_rules').select('*').order('created_at', { ascending: false });
        if (error) return api.handleError(error);
        const formatted = data.map(toCamelCase);
        await offlineDb.setCache('notification_rules', formatted);
        return formatted;
      } catch (err) {
        console.warn('Failed to fetch notification rules from cloud, falling back to cache');
      }
    }
    return await offlineDb.getCache('notification_rules') || [];
  },

  saveNotificationRule: async (rule: Partial<NotificationRule>): Promise<NotificationRule> => {
    const data = toSnakeCase(rule);
    if (rule.id) {
      const { data: updated, error } = await supabase.from('notification_rules').update(data).eq('id', rule.id).select().single();
      if (error) throw error;
      return toCamelCase(updated);
    } else {
      const { data: inserted, error } = await supabase.from('notification_rules').insert(data).select().single();
      if (error) throw error;
      return toCamelCase(inserted);
    }
  },

  deleteNotificationRule: async (id: string): Promise<void> => {
    const { error } = await supabase.from('notification_rules').delete().eq('id', id);
    if (error) throw error;
  },

  getAutomatedRules: async (): Promise<AutomatedNotificationRule[]> => {
    const { data, error } = await supabase.from('automated_notification_rules').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  saveAutomatedRule: async (rule: Partial<AutomatedNotificationRule>): Promise<AutomatedNotificationRule> => {
    const data = toSnakeCase(rule);
    if (rule.id) {
      const { data: updated, error } = await supabase.from('automated_notification_rules').update(data).eq('id', rule.id).select().single();
      if (error) throw error;
      return toCamelCase(updated);
    } else {
      const { data: inserted, error } = await supabase.from('automated_notification_rules').insert(data).select().single();
      if (error) throw error;
      return toCamelCase(inserted);
    }
  },

  deleteAutomatedRule: async (id: string | number): Promise<void> => {
    const targetId = (typeof id === 'string' && !id.includes('-')) ? parseInt(id) : id;
    const { error } = await supabase.from('automated_notification_rules').delete().eq('id', targetId);
    if (error) throw error;
  },

  testAutomatedRule: async (id: string | number): Promise<void> => {
    const targetId = (typeof id === 'string' && !id.includes('-')) ? parseInt(id) : id;
    const { error } = await supabase.functions.invoke('process-notification-rules', {
        body: { 
            rule_id: targetId,
            test_mode: true 
        }
    });
    if (error) throw error;
  },
  
  getScheduledNotifications: async (): Promise<ScheduledNotification[]> => {
    const { data, error } = await supabase
      .from('scheduled_notifications')
      .select('*')
      .order('scheduled_at', { ascending: true });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  saveScheduledNotification: async (sn: Partial<ScheduledNotification>): Promise<ScheduledNotification> => {
    const data = toSnakeCase({ ...sn, createdBy: useAuthStore.getState().user?.id });
    if (sn.id) {
      const { data: updated, error } = await supabase.from('scheduled_notifications').update(data).eq('id', sn.id).select().single();
      if (error) throw error;
      return toCamelCase(updated);
    } else {
      const { data: inserted, error } = await supabase.from('scheduled_notifications').insert(data).select().single();
      if (error) throw error;
      return toCamelCase(inserted);
    }
  },

  deleteScheduledNotification: async (id: string): Promise<void> => {
    const { error } = await supabase.from('scheduled_notifications').delete().eq('id', id);
    if (error) throw error;
  },

  broadcastNotification: async (data: { role?: string; userIds?: string[]; message: string; title?: string; type?: NotificationType; link?: string; severity?: 'Low' | 'Medium' | 'High' }): Promise<void> => {
    let finalUserIds: string[] = data.userIds || [];
    const isBroadcast = data.role?.toLowerCase() === 'all' || (finalUserIds.length === 0 && !data.role);

    console.log('[API] broadcastNotification request:', { ...data, isBroadcast });
    
    // Check for "all" role or no specific targets
    if (isBroadcast) {
      const broadcastTitle = data.title || 'Important Alert';
      const { error } = await supabase.rpc('broadcast_notification', {
        p_message: data.message,
        p_type: data.type || 'info',
        p_severity: data.severity || 'Low',
        p_metadata: {
          title: broadcastTitle,
          isBroadcast: true,
          sender_id: useAuthStore.getState().user?.id,
          sentAt: new Date().toISOString()
        },
        p_link_to: data.link || null
      });
      if (error) {
        console.error('[API] broadcast_notification RPC failed:', error);
        throw error;
      }
      console.log('[API] Broadcast DB insert succeeded via RPC.');

      // Also manually refresh the notification store so the UI updates immediately
      // (In case Realtime is delayed or not enabled for the notifications table)
      try {
        const { useNotificationStore } = await import('../store/notificationStore');
        setTimeout(() => useNotificationStore.getState().fetchNotifications(), 1000);
      } catch (e) {
        // Non-critical, store may not be available in all contexts
      }

      // Trigger real push broadcast via FCM Edge Function
      try {
        const { data: pushData, error: pushError } = await supabase.functions.invoke('send-notification', {
          body: {
            broadcast: true,
            title: broadcastTitle,
            body: data.message,
            message: data.message,
            data: {
              type: data.type || 'info',
              severity: data.severity || 'Low',
              isBroadcast: 'true',
              link: data.link || ''
            }
          }
        });
        
        if (pushError) {
          console.warn('[API] Warning: Push Edge Function failed:', pushError);
        } else {
          console.log('[API] Broadcast sent successfully (DB + Push). Response:', pushData);
        }
      } catch (err) {
        console.warn('[API] Warning: Push threw an exception:', err);
      }
      
      return;
    }
    
    if (data.role) {
      console.log('Fetching users for role:', data.role);
      const { data: users, error } = await supabase.from('users').select('id').eq('role_id', data.role);
      if (error) {
        console.error('Error fetching users for role:', error);
        throw error;
      }
      console.log(`Found ${users?.length || 0} users for role ${data.role}`);
      finalUserIds = [...new Set([...finalUserIds, ...users.map(u => u.id)])];
    }

    if (finalUserIds.length === 0) return;

    // Insert into notifications table directly to bypass early aborts in the Edge Function
    try {
      console.log(`[API] Inserting ${finalUserIds.length} targeted notifications into DB...`);
      const notificationsToInsert = finalUserIds.map(uid => ({
          user_id: uid,
          message: data.message,
          type: data.type || 'info',
          severity: data.severity || 'Low',
          link_to: data.link || null,
          metadata: {
              title: data.title || 'Important Alert',
              originalRole: data.role,
              sender_id: useAuthStore.getState().user?.id,
              sentAt: new Date().toISOString()
          }
      }));
      
      const { error: dbInsertError } = await supabase.from('notifications').insert(notificationsToInsert);
      if (dbInsertError) throw dbInsertError;
      console.log('[API] Targeted DB insert succeeded.');
    } catch (insertError) {
      console.error('[API] Failed to insert targeted notifications into DB:', insertError);
      throw insertError; // Throw so the UI can show an error toast
    }

    // Trigger real push notification via OneSignal Edge Function for specific recipients
    console.log("Sending push notification payload:", {
      userIds: finalUserIds,
      title: data.title || 'Important Alert',
      message: data.message,
      url: data.link || null,
      originalRole: data.role
    });

    try {
      const { error: pushError } = await supabase.functions.invoke('send-notification', {
        body: {
          userIds: finalUserIds,
          title: data.title || 'Important Alert',
          message: data.message,
          data: {
            url: data.link || null,
            sender_id: useAuthStore.getState().user?.id,
            type: data.type || 'info',
            severity: data.severity || 'Low',
            originalRole: data.role,
            sentAt: new Date().toISOString()
          }
        }
      });

      if (pushError) {
        console.warn('[API] Warning: Targeted DB insert succeeded, but Push Edge Function failed:', pushError);
      } else {
        console.log('[API] Targeted Push sent successfully.');
      }
    } catch (err) {
      console.warn('[API] Warning: Targeted DB insert succeeded, but Push threw an exception:', err);
    }
  },

  broadcastAppUpdateNotification: async (params: {
    version: string;
    buildNumber?: number;
    releaseNotes?: string;
    isMandatory?: boolean;
    playStoreUrl?: string;
  }): Promise<{ success: boolean; message: string; data?: any }> => {
    const playStoreUrl = params.playStoreUrl || 'https://play.google.com/store/apps/details?id=com.paradigm.ifs';
    const title = `🚀 App Update v${params.version} Available`;
    const message = params.releaseNotes ||
      `A new version of Paradigm Services (v${params.version}${params.buildNumber ? `, Build ${params.buildNumber}` : ''}) is now available on Google Play Store. Please update your app now for uninterrupted access.`;

    console.log('[API] broadcastAppUpdateNotification:', { params, playStoreUrl, title });

    // 1. Insert in-app broadcast notification
    try {
      await supabase.rpc('broadcast_notification', {
        p_message: message,
        p_type: 'info',
        p_severity: params.isMandatory ? 'High' : 'Medium',
        p_metadata: {
          title,
          isAppUpdate: true,
          version: params.version,
          buildNumber: params.buildNumber,
          isMandatory: !!params.isMandatory,
          playStoreUrl,
          sentAt: new Date().toISOString()
        },
        p_link_to: playStoreUrl
      });
    } catch (dbErr) {
      console.warn('[API] broadcast_notification RPC for app update non-fatal:', dbErr);
    }

    // 2. Dispatch real high-priority FCM Push to all mobile devices (Android / iOS)
    // targeting those on older versions so it reaches devices where app is closed / killed
    try {
      const { data: pushData, error: pushError } = await supabase.functions.invoke('send-notification', {
        body: {
          broadcast: true,
          platforms: ['android', 'ios'],
          targetVersion: params.version,
          targetBuild: params.buildNumber,
          title,
          body: message,
          message,
          data: {
            type: 'app_update',
            isAppUpdate: 'true',
            version: params.version,
            buildNumber: String(params.buildNumber || ''),
            isMandatory: String(!!params.isMandatory),
            url: playStoreUrl,
            link: playStoreUrl,
            click_action: 'OPEN_PLAY_STORE'
          }
        }
      });

      if (pushError) {
        console.warn('[API] send-notification for app update returned error:', pushError);
      }
      return { success: true, message: `Update notification broadcast dispatched for v${params.version}.`, data: pushData };
    } catch (fcmErr: any) {
      console.error('[API] Failed to dispatch FCM update push:', fcmErr);
      return { success: false, message: fcmErr.message || 'FCM dispatch failed' };
    }
  },

  // Field Reporting API
  getChecklistTemplates: async (jobType: string): Promise<ChecklistTemplate[]> => {
    const status = await Network.getStatus();
    if (status.connected) {
       try {
         const { data, error } = await supabase
           .from('checklist_templates')
           .select('*')
           .eq('job_type', jobType)
           .eq('is_active', true)
           .order('version', { ascending: false });
         if (error) throw error;
         const formatted = (data || []).map(toCamelCase);
         await offlineDb.setCache(`checklist_${jobType}`, formatted);
         return formatted;
       } catch (err) {
         console.warn('Failed to fetch checklist templates from cloud, falling back to cache');
       }
    }
    return await offlineDb.getCache(`checklist_${jobType}`) || [];
  },

  submitFieldReport: async (reportData: Partial<FieldReport>): Promise<FieldReport> => {
    const status = await Network.getStatus();
    const recordId = reportData.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'fr_' + Date.now());
    const now = new Date().toISOString();
    const offlineReport: FieldReport = {
      ...reportData,
      id: recordId,
      createdAt: reportData.createdAt || now,
    } as FieldReport;

    if (!status.connected) {
        await offlineDb.addToOutbox({ table_name: 'field_reports', action: 'INSERT', payload: offlineReport });
        
        // Update local cache
        const cached = (await offlineDb.getCache('field_reports')) || [];
        await offlineDb.setCache('field_reports', [offlineReport, ...cached.filter((r: any) => r.id !== recordId)]);
        
        return offlineReport;
    }

    try {
      const { data, error } = await supabase
        .from('field_reports')
        .insert(toSnakeCase({ ...offlineReport, id: recordId }))
        .select()
        .single();
      if (error) throw error;

      const formatted = toCamelCase(data);
      const cached = (await offlineDb.getCache('field_reports')) || [];
      await offlineDb.setCache('field_reports', [formatted, ...cached.filter((r: any) => r.id !== recordId)]);

      // Trigger notification
      const { data: { user } } = await supabase.auth.getUser();
      dispatchNotificationFromRules('field_report', {
          actorName: reportData.siteName || 'Field staff',
          actionText: `has submitted a ${reportData.jobType} report`,
          locString: '',
          actor: { 
              id: user?.id || reportData.userId || '', 
              name: user?.user_metadata?.name || 'Staff', 
              role: 'staff' 
          }
      });

      return formatted;
    } catch (err: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(err?.message || err))) {
        await offlineDb.addToOutbox({ table_name: 'field_reports', action: 'INSERT', payload: offlineReport });
        const cached = (await offlineDb.getCache('field_reports')) || [];
        await offlineDb.setCache('field_reports', [offlineReport, ...cached.filter((r: any) => r.id !== recordId)]);
        return offlineReport;
      }
      throw err;
    }
  },

  getFieldReports: async (filter?: { startDate?: string, endDate?: string, page?: number, pageSize?: number, userId?: string, siteName?: string, userIds?: string[] }): Promise<any> => {
    const status = await Network.getStatus();
    const isPaginated = filter?.page !== undefined && filter?.pageSize !== undefined;

    if (!status.connected) {
      const cached = (await offlineDb.getCache('field_reports')) || [];
      const filtered = cached.filter((r: any) => {
        if (filter?.userId && filter.userId !== 'all' && r.userId !== filter.userId) return false;
        if (filter?.siteName && filter.siteName !== 'all' && r.siteName !== filter.siteName) return false;
        return true;
      });
      if (isPaginated) {
        return { data: filtered, total: filtered.length };
      }
      return filtered;
    }

    try {
      let query = supabase.from('field_reports').select('*', { count: 'exact' });
      if (filter?.startDate) query = query.gte('created_at', filter.startDate);
      if (filter?.endDate) query = query.lte('created_at', filter.endDate);
      if (filter?.userId && filter.userId !== 'all') {
        query = query.eq('user_id', filter.userId);
      } else if (filter?.userIds && filter.userIds.length > 0) {
        query = query.in('user_id', filter.userIds);
      }
      if (filter?.siteName && filter.siteName !== 'all') query = query.eq('site_name', filter.siteName);
      
      if (isPaginated) {
        const from = (filter!.page! - 1) * filter!.pageSize!;
        const to = from + filter!.pageSize! - 1;
        query = query.range(from, to);
      }

      const { data, count, error } = await query.order('created_at', { ascending: false });
      if (error) throw error;
      
      const formattedData = (data || []).map(toCamelCase);
      if (!isPaginated && formattedData.length > 0) {
        await offlineDb.setCache('field_reports', formattedData);
      }
      
      if (isPaginated) {
        return { data: formattedData, total: count || 0 };
      }
      return formattedData;
    } catch (err) {
      console.warn('Failed to fetch field reports from cloud, falling back to cache:', err);
      const cached = (await offlineDb.getCache('field_reports')) || [];
      const filtered = cached.filter((r: any) => {
        if (filter?.userId && filter.userId !== 'all' && r.userId !== filter.userId) return false;
        if (filter?.siteName && filter.siteName !== 'all' && r.siteName !== filter.siteName) return false;
        return true;
      });
      if (isPaginated) {
        return { data: filtered, total: filtered.length };
      }
      return filtered;
    }
  },

  getFieldReportFilterOptions: async (userIds?: string[]): Promise<{ users: { id: string, name: string }[], sites: string[] }> => {
    let query = supabase.from('field_reports').select('user_id, site_name');
    if (userIds && userIds.length > 0) {
      query = query.in('user_id', userIds);
    }
    const { data: reports, error: reportsError } = await query;
    
    if (reportsError) throw reportsError;

    const uniqueUserIds = Array.from(new Set(reports.map(r => r.user_id)));
    const uniqueSites = Array.from(new Set(reports.map(r => r.site_name))).sort() as string[];

    const { data: users, error: usersError } = await supabase
      .from('users')
      .select('id, name')
      .in('id', uniqueUserIds);
    
    if (usersError) throw usersError;

    return {
      users: (users || []).map(toCamelCase).sort((a: any, b: any) => a.name.localeCompare(b.name)),
      sites: uniqueSites
    };
  },

  getFieldReportById: async (id: string): Promise<FieldReport | null> => {
    const { data, error } = await supabase.from('field_reports').select('*').eq('id', id).single();
    if (error) throw error;
    return toCamelCase(data);
  },


  /**
   * Create a new user in Supabase Auth and the public users table in one call.
   * This method invokes the `admin-create-user` edge function which uses the
   * service role to create an auth user and then updates the `public.users`
   * table with the supplied role.  A verification email will be sent to the
   * specified address.  After creation, the newly created user record is
   * returned by looking it up via the email address.
   *
   * @param data An object containing the new user's name, email, password and role.
   * @returns The newly created user record.
   */
  createAuthUser: async (data: { name: string; email: string; password: string; role: string; }): Promise<User> => {
    const { name, email, password, role } = data;
    // Attempt to create the user via the Supabase edge function first.  The
    // edge function uses the service role key on the server to create an auth
    // user and update the public.users table with the specified role.  This
    // is the preferred path in production because it avoids exposing the
    // service role key to the browser.
    try {
      const { error: fnError } = await supabase.functions.invoke('admin-create-user', {
        body: { name, email, password, role },
      });
      if (fnError) {
        throw fnError;
      }
      // After creation, fetch the newly created user by email from our users
      // view.  The handle_new_user trigger should have inserted the row and
      // the edge function should have set the role.
      const allUsers = await api.getUsers();
      const newUser = allUsers.find(u => u.email === email);
      if (newUser) return newUser;
      console.warn('admin-create-user completed but user not found; falling back to client side signup');
    } catch (fnError: any) {
      // If the edge function call fails entirely (e.g. network error or not
      // deployed), we fall back to client side signup using the anon key.
      const msg = typeof fnError?.message === 'string' ? fnError.message : String(fnError);
      if (!msg.toLowerCase().includes('failed to send a request') && !msg.toLowerCase().includes('edge function')) {
        // For other errors (such as email already registered), surface them directly.
        throw fnError;
      }
      console.warn('Edge function not reachable (net::ERR_FAILED or similar), falling back to client side signup');
      // Create the auth user using the client side anon key.  This will send a
      // confirmation email automatically.  We include the name in user
      // metadata so it is persisted in auth.users.
      const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
        email,
        password,
        options: { data: { name } },
      });
      if (signUpError || !signUpData?.user) {
        // Handle rate limiting (429) specifically
        if (signUpError?.status === 429) {
          throw new Error('User creation rate limit reached. Please wait a few minutes before trying again or use the admin edge function if available.');
        }
        throw signUpError || new Error('Failed to sign up user');
      }
      const newAuthUser = signUpData.user;
      // Upsert into the public.users table.  This will create a row if it
      // doesn’t exist, and update the name and role if it does.  We use
      // upsert instead of update to handle the trigger delay between auth
      // signup and the creation of the profile row.
      try {
        const { error: upsertError } = await supabase.from('users').upsert(
          { id: newAuthUser.id, name, email, role_id: role },
          { onConflict: 'id' }
        );
        if (upsertError) throw upsertError;
      } catch (profileErr) {
        console.warn('Failed to upsert user profile after fallback signup (possible RLS violation):', profileErr);
        // We still return the user object because the Auth user was created
      }
      // Finally return a user object combining the known fields.
      return {
        id: newAuthUser.id,
        name,
        email,
        role,
        phone: undefined as any,
        organizationId: undefined as any,
        organizationName: undefined as any,
        reportingManagerId: undefined as any,
        photoUrl: undefined as any,
      } as User;
    }

    // Default return if no user found by either path.  This should rarely
    // occur; if it does, we return a minimal user object for consistency.
    return {
      id: '',
      name,
      email,
      role,
      phone: undefined as any,
      organizationId: undefined as any,
      organizationName: undefined as any,
      reportingManagerId: undefined as any,
      photoUrl: undefined as any,
    } as User;
  },
  getPolicies: async (): Promise<Policy[]> => {
    const { data, error } = await supabase.from('policies').select('*');
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },
  createPolicy: async (data: Omit<Policy, 'id'>, file?: File): Promise<Policy> => {
    let fileUrl = data.fileUrl;

    if (file) {
      const fileExt = file.name.split('.').pop() || 'pdf';
      const filePath = `policy-${Date.now()}.${fileExt}`;
      const { error: uploadError } = await supabase.storage.from('policies').upload(filePath, file, { upsert: true });
      if (uploadError) throw uploadError;

      const { data: { publicUrl } } = supabase.storage.from('policies').getPublicUrl(filePath);
      fileUrl = publicUrl;
    }

    const { data: inserted, error } = await supabase.from('policies').insert(toSnakeCase({ ...data, fileUrl })).select().single();
    if (error) throw error;
    return toCamelCase(inserted);
  },
  getInsurances: async (): Promise<Insurance[]> => {
    const { data, error } = await supabase.from('insurances').select('*');
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },
  createInsurance: async (data: Omit<Insurance, 'id'>): Promise<Insurance> => {
    const { data: inserted, error } = await supabase.from('insurances').insert(toSnakeCase(data)).select().single();
    if (error) throw error;
    return toCamelCase(inserted);
  },
  getApprovalWorkflowSettings: async (): Promise<{ finalConfirmationRole: UserRole }> => {
    const { data, error } = await supabase.from('settings').select('approval_workflow_settings').eq('id', 'singleton').single();
    if (error) throw error;
    if (!data?.approval_workflow_settings) throw new Error('Approval workflow settings are not configured.');
    return toCamelCase(data.approval_workflow_settings);
  },
  updateApprovalWorkflowSettings: async (role: UserRole): Promise<void> => {
    const { error } = await supabase.from('settings').update({ approval_workflow_settings: toSnakeCase({ finalConfirmationRole: role }) }).eq('id', 'singleton');
    if (error) throw error;
  },
  // ---- Leave approval month-lock unlocks (48h, approved by admin/director) ----
  /** Months (YYYY-MM-01) the user currently has an active unlock for. */
  getActiveLeaveApprovalUnlockMonths: async (userId: string): Promise<Set<string>> => {
    const { data, error } = await supabase
      .from('leave_approval_unlock_requests')
      .select('lock_month')
      .eq('requested_by', userId)
      .eq('status', 'approved')
      .gt('unlocked_until', new Date().toISOString());
    if (error) {
      console.warn('[LeaveUnlock] Failed to load active unlocks:', error.message);
      return new Set();
    }
    return new Set((data || []).map((r: any) => String(r.lock_month).slice(0, 10)));
  },
  /** Latest unlock request of this user for a month (any status), or null. */
  getMyLeaveApprovalUnlockRequest: async (userId: string, lockMonth: string): Promise<LeaveApprovalUnlockRequest | null> => {
    const { data, error } = await supabase
      .from('leave_approval_unlock_requests')
      .select('*')
      .eq('requested_by', userId)
      .eq('lock_month', lockMonth)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data ? (toCamelCase(data) as LeaveApprovalUnlockRequest) : null;
  },
  requestLeaveApprovalUnlock: async (lockMonth: string, reason: string, leaveRequestId?: string | null): Promise<{ request: LeaveApprovalUnlockRequest; alreadyExists: boolean }> => {
    const { data, error } = await supabase.rpc('request_leave_approval_unlock', {
      p_lock_month: lockMonth,
      p_reason: reason,
      p_leave_request_id: leaveRequestId || null,
    });
    if (error) throw error;
    const result = data as { request: any; notifyUserIds: string[]; alreadyExists: boolean };
    const request = toCamelCase(result.request) as LeaveApprovalUnlockRequest;
    if (!result.alreadyExists && result.notifyUserIds?.length) {
      const { data: me } = await supabase.from('users').select('name').eq('id', request.requestedBy).maybeSingle();
      supabase.functions.invoke('send-notification', {
        body: {
          userIds: result.notifyUserIds,
          title: 'Leave approval unlock request',
          message: `${me?.name || 'An approver'} asks to unlock leave approvals for ${formatLockMonth(lockMonth)} (48 hours). Reason: ${reason}`,
          data: { link: '/hr/leave-management' },
        },
      }).catch(err => console.warn('[LeaveUnlock] Push failed:', err));
    }
    return { request, alreadyExists: !!result.alreadyExists };
  },
  /** Pending unlock requests (RLS returns them only to admins/directors and the requester). */
  getPendingLeaveApprovalUnlockRequests: async (): Promise<LeaveApprovalUnlockRequest[]> => {
    const { data, error } = await supabase
      .from('leave_approval_unlock_requests')
      .select('*')
      .eq('status', 'pending')
      .order('created_at', { ascending: true });
    if (error) throw error;
    const rows = (data || []).map((r: any) => toCamelCase(r) as LeaveApprovalUnlockRequest);
    const ids = Array.from(new Set(rows.map(r => r.requestedBy)));
    if (ids.length) {
      const { data: users } = await supabase.from('users').select('id, name, photo_url').in('id', ids);
      const byId = new Map((users || []).map((u: any) => [u.id, u]));
      rows.forEach(r => {
        const u: any = byId.get(r.requestedBy);
        r.requesterName = u?.name || 'Unknown';
        r.requesterPhotoUrl = u?.photo_url || null;
      });
    }
    return rows;
  },
  respondToLeaveApprovalUnlock: async (requestId: string, status: 'approved' | 'rejected', rejectionReason?: string): Promise<void> => {
    const { data, error } = await supabase.rpc('respond_leave_approval_unlock', {
      p_request_id: requestId,
      p_status: status,
      p_rejection_reason: rejectionReason || null,
    });
    if (error) throw error;
    const result = data as { request: any; message: string };
    const requesterId = result?.request?.requested_by;
    if (requesterId) {
      supabase.functions.invoke('send-notification', {
        body: {
          userIds: [requesterId],
          title: status === 'approved' ? 'Leave approvals unlocked' : 'Unlock request rejected',
          message: result.message,
          data: { link: '/hr/leave-management' },
        },
      }).catch(err => console.warn('[LeaveUnlock] Push failed:', err));
    }
  },
  /** Throws LeaveApprovalLockedError if the month is locked and this approver has no active unlock. */
  assertLeaveApprovalNotLocked: async (leaveRequestId: string, startDate: string | null | undefined, approverId: string): Promise<void> => {
    const lockStatus = isLeaveApprovalLocked(startDate);
    if (!lockStatus.locked || !lockStatus.lockMonth) return;
    const unlocked = await api.getActiveLeaveApprovalUnlockMonths(approverId);
    if (unlocked.has(lockStatus.lockMonth)) return;
    throw new LeaveApprovalLockedError(
      lockStatus.reason || 'Leave approval is locked after the 30th of the month.',
      lockStatus.lockMonth,
      leaveRequestId,
    );
  },
  approveLeaveRequest: async (id: string, approverId: string): Promise<void> => {
    // Fetch request data including user_id, leave_type, dates and correction_details
    const { data: request, error: fetchError } = await supabase.from('leave_requests').select('approval_history, user_id, leave_type, start_date, end_date, day_option, correction_details').eq('id', id).single();
    if (fetchError) throw fetchError;

    await api.assertLeaveApprovalNotLocked(id, request.start_date, approverId);
    
    // Check balance - skip for 'Loss of Pay', 'WFH', 'Holiday Work', 'Correction', 'Permission', and 'Blue Leave Work'
    if (!['Loss of Pay', 'WFH', 'Holiday Work', 'Correction', 'Permission', 'Blue Leave Work'].includes(request.leave_type as any)) {
      const balance = await api.getLeaveBalancesForUser(request.user_id, request.start_date);
      const leaveDays = request.day_option === 'half' ? 0.5 : differenceInCalendarDays(new Date(request.end_date), new Date(request.start_date)) + 1;
      
      const typeKeyStr = `${request.leave_type.toLowerCase()}Total`
        .replace('earnedtotal', 'earnedTotal')
        .replace('sicktotal', 'sickTotal')
        .replace('floatingtotal', 'floatingTotal')
        .replace('compofftotal', 'compOffTotal')
        .replace('maternitytotal', 'maternityTotal')
        .replace('childcaretotal', 'childCareTotal')
        .replace('pinktotal', 'pinkTotal');
      const typeKey = typeKeyStr as keyof LeaveBalance;
      const usedKey = typeKeyStr.replace('Total', 'Used') as keyof LeaveBalance;
      const pendingKey = typeKeyStr.replace('Total', 'Pending') as keyof LeaveBalance;
      
      const available = (balance[typeKey] as number) - (balance[usedKey] as number) - (balance[pendingKey] as number) + leaveDays;
      
      if (available < leaveDays) {
        // Auto-decline if insufficient leaves
        const reason = `Insufficient ${request.leave_type} balance. Available: ${available} days (already including this request), Requested: ${leaveDays} days.`;
        await api.rejectLeaveRequest(id, approverId, reason);
        return;
      }
    }

    const { finalConfirmationRole } = await api.getApprovalWorkflowSettings();
    const { data: approverData, error: nameError } = await supabase.from('users').select('name').eq('id', approverId).single();
    if (nameError) throw nameError;
    
    const newHistoryRecord = { approver_id: approverId, approver_name: approverData.name, status: 'approved', timestamp: new Date().toISOString() };
    const updatedHistory = [...((request.approval_history as any[]) || []), newHistoryRecord];
    
    // If it's a Comp Off leave, Manager approval is final.
    if (request.leave_type === 'Comp Off') {
       const { error } = await supabase.from('leave_requests').update({ 
        status: 'approved', 
        current_approver_id: null, 
        approval_history: updatedHistory 
      }).eq('id', id);
      if (error) throw error;
      
      // Dynamic Rule Dispatch
      dispatchNotificationFromRules('leave_approved', {
        actorName: 'Leave request',
        actionText: 'has been approved',
        locString: '',
        actor: { id: approverId, name: approverData.name, role: 'admin' }
      });

      // Consume comp off logs if applicable
      const leaveDays = request.day_option === 'half' ? 0.5 : differenceInCalendarDays(new Date(request.end_date), new Date(request.start_date)) + 1;
      const { data: compOffLogs } = await supabase.from('comp_off_logs').select('id').eq('user_id', request.user_id).eq('status', 'earned').limit(Math.ceil(leaveDays));
      if (compOffLogs && compOffLogs.length > 0) {
           await supabase.from('comp_off_logs').update({ status: 'used', leave_request_id: id }).in('id', compOffLogs.map(l => l.id));
      }
      await api.markRelatedNotificationsAsRead(id);
      return;
    }

    // If it's a Correction request, Manager approval triggers automatic attendance update
    if (request.leave_type === 'Correction') {
        const details = toCamelCase(request.correction_details) as any;
        
        if (details) {
            // 1. Delete existing events for that date
            const dateStr = request.start_date;
            const startDate = `${dateStr}T00:00:00Z`;
            const endDate = `${dateStr}T23:59:59Z`;

            await supabase
                .from('attendance_events')
                .delete()
                .eq('user_id', request.user_id)
                .gte('timestamp', startDate)
                .lte('timestamp', endDate);

            // 2. Insert new events
            const eventsToInsert = [];
            const timestampBase = dateStr;

            // Punch In (absent when only the punch-out was corrected and no punch-in was logged)
            if (details.punchIn) {
                const checkInDate = new Date(`${timestampBase}T${details.punchIn}:00`);
                eventsToInsert.push({
                    user_id: request.user_id,
                    timestamp: checkInDate.toISOString(),
                    type: 'punch-in',
                    location_name: details.status === 'W/H' ? 'Work From Home' : details.locationName,
                    work_type: details.status === 'Site Visit' ? 'field' : 'office',
                    is_manual: true,
                    created_by: approverId,
                    reason: 'Auto-updated from approved Correction Request'
                });
            }

            // Punch Out (absent when only the punch-in was corrected and the employee hasn't punched out)
            if (details.punchOut) {
                const checkOutDate = new Date(`${timestampBase}T${details.punchOut}:00`);
                eventsToInsert.push({
                    user_id: request.user_id,
                    timestamp: checkOutDate.toISOString(),
                    type: 'punch-out',
                    location_name: details.status === 'W/H' ? 'Work From Home' : details.locationName,
                    work_type: details.status === 'Site Visit' ? 'field' : 'office',
                    is_manual: true,
                    created_by: approverId,
                    reason: 'Auto-updated from approved Correction Request'
                });
            }

            // Optional Breaks
            if (details.includeBreak && details.breakIn && details.breakOut) {
                const bIn = new Date(`${timestampBase}T${details.breakIn}:00`);
                const bOut = new Date(`${timestampBase}T${details.breakOut}:00`);
                
                eventsToInsert.push({
                    user_id: request.user_id,
                    timestamp: bIn.toISOString(),
                    type: 'break-in',
                    location_name: details.status === 'W/H' ? 'Work From Home' : details.locationName,
                    work_type: details.status === 'Site Visit' ? 'field' : 'office',
                    is_manual: true,
                    created_by: approverId
                });

                eventsToInsert.push({
                    user_id: request.user_id,
                    timestamp: bOut.toISOString(),
                    type: 'break-out',
                    location_name: details.status === 'W/H' ? 'Work From Home' : details.locationName,
                    work_type: details.status === 'Site Visit' ? 'field' : 'office',
                    is_manual: true,
                    created_by: approverId
                });
            }

            // Optional Site Overtime
            if (details.includeSiteOt && details.siteOtIn && details.siteOtOut) {
                const otIn = new Date(`${timestampBase}T${details.siteOtIn}:00`);
                const otOut = new Date(`${timestampBase}T${details.siteOtOut}:00`);
                
                eventsToInsert.push({
                    user_id: request.user_id,
                    timestamp: otIn.toISOString(),
                    type: 'site-ot-in',
                    location_name: details.locationName || 'Field Site',
                    work_type: 'field',
                    is_manual: true,
                    created_by: approverId
                });

                eventsToInsert.push({
                    user_id: request.user_id,
                    timestamp: otOut.toISOString(),
                    type: 'site-ot-out',
                    location_name: details.locationName || 'Field Site',
                    work_type: 'field',
                    is_manual: true,
                    created_by: approverId
                });
            }

            // Optional Site Visits
            if (details.includeSite && Array.isArray(details.siteVisits)) {
                for (const visit of details.siteVisits) {
                    if (visit.in && visit.out) {
                        const sIn = new Date(`${timestampBase}T${visit.in}:00`);
                        const sOut = new Date(`${timestampBase}T${visit.out}:00`);
                        
                        eventsToInsert.push({
                            user_id: request.user_id,
                            timestamp: sIn.toISOString(),
                            type: 'site-in',
                            location_name: details.locationName || 'Field Site',
                            work_type: 'field',
                            is_manual: true,
                            created_by: approverId,
                            reason: 'Auto-updated from approved Correction Request'
                        });

                        eventsToInsert.push({
                            user_id: request.user_id,
                            timestamp: sOut.toISOString(),
                            type: 'site-out',
                            location_name: details.locationName || 'Field Site',
                            work_type: 'field',
                            is_manual: true,
                            created_by: approverId,
                            reason: 'Auto-updated from approved Correction Request'
                        });
                    }
                }
            }

            await supabase.from('attendance_events').insert(eventsToInsert);

            // 3. Audit Log
            await supabase.from('attendance_audit_logs').insert([{
                action: 'MANUAL_ENTRY_ADDED',
                performed_by: approverId,
                target_user_id: request.user_id,
                details: {
                    date: dateStr,
                    status: details.status,
                    reason: 'Automatic update from Correction Request approval',
                    correctionRequestId: id,
                    segments: {
                        main: { in: details.punchIn, out: details.punchOut },
                        break: details.includeBreak ? { in: details.breakIn, out: details.breakOut } : null,
                        siteOt: details.includeSiteOt ? { in: details.siteOtIn, out: details.siteOtOut } : null,
                        siteVisit: details.includeSite ? details.siteVisits : null
                    }
                }
            }]);
        }

        // Finalize the request status
        const { error } = await supabase.from('leave_requests').update({ 
          status: 'correction_made', 
          current_approver_id: null, 
          approval_history: updatedHistory 
        }).eq('id', id);
        if (error) throw error;

        // Notify the employee that their correction was approved
        await supabase.from('notifications').insert({
            user_id: request.user_id,
            message: `Your attendance correction request for ${request.start_date} has been approved by ${approverData.name}. Your attendance record has been updated.`,
            type: 'approval_request',
            is_read: false,
            metadata: { title: 'Correction Approved ✅', leaveRequestId: id, date: request.start_date }
        });
        await api.markRelatedNotificationsAsRead(id);
        return;
    }

    // If it's a Permission request, insert supplemental attendance events on approval
    if (request.leave_type === 'Permission') {
        const details = toCamelCase(request.correction_details) as any;

        if (details && details.punchIn && details.punchOut) {
            const dateStr = request.start_date;
            const timestampBase = dateStr;

            // --- Guard: line the permission up with what the employee actually punched ---
            // Status (punched in / out) is derived from the LAST punch event, so adding a punch-out
            // while the employee is still working would effectively punch them out.
            {
                const toMins = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
                const toHHmm = (mins: number) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
                const dayStart = new Date(`${dateStr}T00:00:00`); // local day, not UTC
                const dayEnd = new Date(dayStart);
                dayEnd.setDate(dayEnd.getDate() + 1);

                const { data: dayEvents, error: dayErr } = await supabase
                    .from('attendance_events')
                    .select('type, timestamp')
                    .eq('user_id', request.user_id)
                    .gte('timestamp', dayStart.toISOString())
                    .lt('timestamp', dayEnd.toISOString())
                    .order('timestamp', { ascending: true });
                if (dayErr) throw dayErr;

                // Worked sessions in minutes since local midnight; out = null while still punched in.
                const sessions: { in: number; out: number | null }[] = [];
                for (const ev of dayEvents || []) {
                    const d = new Date(ev.timestamp);
                    const mins = d.getHours() * 60 + d.getMinutes();
                    if (ev.type === 'punch-in' || ev.type === 'punch_in') {
                        if (!sessions.length || sessions[sessions.length - 1].out !== null) sessions.push({ in: mins, out: null });
                    } else if ((ev.type === 'punch-out' || ev.type === 'punch_out') && sessions.length && sessions[sessions.length - 1].out === null) {
                        sessions[sessions.length - 1].out = mins;
                    }
                }

                const reqIn = toMins(details.punchIn);
                const reqOut = toMins(details.punchOut);

                const open = sessions.find(s => s.out === null && s.in < reqOut);
                if (open) {
                    throw new Error(`The employee is still punched in (since ${toHHmm(open.in)}). Approve this permission after they punch out — approving now would mark them as punched out.`);
                }

                // Remove any part of the window the employee actually worked, keep the largest remaining piece.
                let pieces: [number, number][] = [[reqIn, reqOut]];
                for (const s of sessions) {
                    const sOut = s.out as number;
                    pieces = pieces.flatMap(([a, b]) => {
                        if (sOut <= a || s.in >= b) return [[a, b] as [number, number]];
                        const keep: [number, number][] = [];
                        if (s.in > a) keep.push([a, s.in]);
                        if (sOut < b) keep.push([sOut, b]);
                        return keep;
                    });
                }
                pieces = pieces.filter(([a, b]) => b - a > 0);
                if (!pieces.length) {
                    throw new Error(`The employee was working for the whole permission window (${details.punchIn}–${details.punchOut}). Nothing needs to be added; reject this request instead.`);
                }
                const [bestIn, bestOut] = pieces.reduce((best, p) => (p[1] - p[0] > best[1] - best[0] ? p : best));

                if (bestIn !== reqIn || bestOut !== reqOut) {
                    // e.g. requested 17:00–18:00 but worked until 17:40 → only 17:40–18:00 is permission.
                    const raw: Record<string, any> = { ...(request.correction_details || {}) };
                    const snake = 'punch_in' in raw;
                    raw[snake ? 'original_punch_in' : 'originalPunchIn'] = details.punchIn;
                    raw[snake ? 'original_punch_out' : 'originalPunchOut'] = details.punchOut;
                    details.punchIn = toHHmm(bestIn);
                    details.punchOut = toHHmm(bestOut);
                    raw[snake ? 'punch_in' : 'punchIn'] = details.punchIn;
                    raw[snake ? 'punch_out' : 'punchOut'] = details.punchOut;
                    raw[snake ? 'permission_minutes' : 'permissionMinutes'] = bestOut - bestIn;
                    const { error: trimErr } = await supabase.from('leave_requests').update({ correction_details: raw }).eq('id', id);
                    if (trimErr) throw trimErr;
                }
            }

            // Build supplemental events — do NOT delete existing events for Permission
            // (employee was partially present; we add the missing segment)
            const eventsToInsert: any[] = [];

            // Supplemental Punch In (for the permitted period)
            const permInDate = new Date(`${timestampBase}T${details.punchIn}:00`);
            eventsToInsert.push({
                user_id: request.user_id,
                timestamp: permInDate.toISOString(),
                type: 'punch-in',
                location_name: details.status === 'W/H' ? 'Work From Home' : (details.locationName || 'Office'),
                work_type: details.status === 'Site Visit' ? 'field' : 'office',
                is_manual: true,
                created_by: approverId,
                reason: 'Auto-inserted from approved Permission Request'
            });

            // Supplemental Punch Out
            const permOutDate = new Date(`${timestampBase}T${details.punchOut}:00`);
            eventsToInsert.push({
                user_id: request.user_id,
                timestamp: permOutDate.toISOString(),
                type: 'punch-out',
                location_name: details.status === 'W/H' ? 'Work From Home' : (details.locationName || 'Office'),
                work_type: details.status === 'Site Visit' ? 'field' : 'office',
                is_manual: true,
                created_by: approverId,
                reason: 'Auto-inserted from approved Permission Request'
            });

            // Optional Site Visits
            if (details.includeSite && Array.isArray(details.siteVisits)) {
                for (const visit of details.siteVisits) {
                    if (visit.in && visit.out) {
                        const sIn = new Date(`${timestampBase}T${visit.in}:00`);
                        const sOut = new Date(`${timestampBase}T${visit.out}:00`);
                        
                        eventsToInsert.push({
                            user_id: request.user_id,
                            timestamp: sIn.toISOString(),
                            type: 'site-in',
                            location_name: details.locationName || 'Field Site',
                            work_type: 'field',
                            is_manual: true,
                            created_by: approverId,
                            reason: 'Auto-updated from approved Permission Request'
                        });

                        eventsToInsert.push({
                            user_id: request.user_id,
                            timestamp: sOut.toISOString(),
                            type: 'site-out',
                            location_name: details.locationName || 'Field Site',
                            work_type: 'field',
                            is_manual: true,
                            created_by: approverId,
                            reason: 'Auto-updated from approved Permission Request'
                        });
                    }
                }
            }

            await supabase.from('attendance_events').insert(eventsToInsert);

            // Audit Log
            await supabase.from('attendance_audit_logs').insert([{
                action: 'PERMISSION_ENTRY_ADDED',
                performed_by: approverId,
                target_user_id: request.user_id,
                details: {
                    date: dateStr,
                    status: details.status,
                    reason: 'Automatic supplement from Permission Request approval',
                    permissionRequestId: id,
                    segments: { 
                        main: { in: details.punchIn, out: details.punchOut },
                        siteVisit: details.includeSite ? details.siteVisits : null
                    }
                }
            }]);
        }

        // Finalize the permission request as approved
        const { error: permError } = await supabase.from('leave_requests').update({
            status: 'approved',
            current_approver_id: null,
            approval_history: updatedHistory
        }).eq('id', id);
        if (permError) throw permError;

        // Notify the employee that their permission was approved
        await supabase.from('notifications').insert({
            user_id: request.user_id,
            message: `Your permission request for ${request.start_date} has been approved by ${approverData.name}. Your attendance record has been updated.`,
            type: 'approval_request',
            is_read: false,
            metadata: { title: 'Permission Approved ✅', leaveRequestId: id, date: request.start_date }
        });
        await api.markRelatedNotificationsAsRead(id);
        return;
    }

    // Work From Home: the reporting manager's approval is FINAL (no HR confirmation step).
    // Once approved, the day shows as WFH (WH) on the attendance calendar and counts as a paid workday.
    const leaveTypeNorm = String(request.leave_type || '').toLowerCase().trim();
    if (leaveTypeNorm === 'wfh' || leaveTypeNorm === 'w/h' || leaveTypeNorm.includes('work from home')) {
        const { error } = await supabase.from('leave_requests').update({
            status: 'approved',
            current_approver_id: null,
            approval_history: updatedHistory
        }).eq('id', id);
        if (error) throw error;

        const dateLabel = request.start_date === request.end_date
            ? request.start_date
            : `${request.start_date} to ${request.end_date}`;
        await supabase.from('notifications').insert({
            user_id: request.user_id,
            message: `Your Work From Home request for ${dateLabel} has been approved by ${approverData.name}.`,
            type: 'approval_request',
            is_read: false,
            metadata: { title: 'Work From Home Approved ✅', leaveRequestId: id, date: request.start_date }
        });
        await api.markRelatedNotificationsAsRead(id);
        return;
    }

    // Holiday Work: reporting manager approval is FINAL. It authorises working on a holiday the
    // employee selected, so that day is counted as H/P (Holiday Present) instead of a plain Holiday.
    if (leaveTypeNorm === 'holiday work') {
        const { error } = await supabase.from('leave_requests').update({
            status: 'approved',
            current_approver_id: null,
            approval_history: updatedHistory
        }).eq('id', id);
        if (error) throw error;

        const dateLabel = request.start_date === request.end_date
            ? request.start_date
            : `${request.start_date} to ${request.end_date}`;
        await supabase.from('notifications').insert({
            user_id: request.user_id,
            message: `Your request to work on your selected holiday (${dateLabel}) has been approved by ${approverData.name}. Work on that day will count as Holiday Present (H/P).`,
            type: 'approval_request',
            is_read: false,
            metadata: { title: 'Holiday Work Approved ✅', leaveRequestId: id, date: request.start_date }
        });
        await api.markRelatedNotificationsAsRead(id);
        return;
    }

    // If it's Blue Leave Work, reporting manager approval authorizes employee to work for that regular day
    if (request.leave_type === 'Blue Leave Work') {
        const { error } = await supabase.from('leave_requests').update({ 
            status: 'approved', 
            current_approver_id: null, 
            approval_history: updatedHistory 
        }).eq('id', id);
        if (error) throw error;

        // Notify 2nd Manager if present (informational)
        try {
            const { data: userProfile } = await supabase.from('users').select('reporting_manager_id, reporting_manager_2_id').eq('id', request.user_id).single();
            if (userProfile && userProfile.reporting_manager_2_id && userProfile.reporting_manager_id === approverId) {
                dispatchNotificationFromRules('leave_request', {
                    actorName: 'Blue Leave Work request',
                    actionText: `has been approved by ${approverData.name} (employee is authorized to work today)`,
                    locString: '',
                    actor: { 
                        id: request.user_id, 
                        name: 'Employee', 
                        role: 'staff', 
                        reportingManagerId: userProfile.reporting_manager_2_id 
                    },
                    metadata: { leaveRequestId: id, title: '3rd Saturday Work Approved' }
                });
            }
        } catch (notifError) {
            console.error('Failed to notify 2nd manager for Blue Leave Work:', notifError);
        }

        // Notify the employee that their 3rd Saturday work request was approved
        await supabase.from('notifications').insert({
            user_id: request.user_id,
            message: `Your 3rd Saturday work request for ${request.start_date} has been approved by ${approverData.name}. You are now allowed to work for today.`,
            type: 'approval_request',
            is_read: false,
            metadata: { title: '3rd Saturday Work Approved ✅', leaveRequestId: id, date: request.start_date }
        });
        await api.markRelatedNotificationsAsRead(id);
        return;
    }

    // Workflow Logic: Manager approved -> check finalConfirmationRole
    if (finalConfirmationRole === 'reporting_manager') {
         const { error } = await supabase.from('leave_requests').update({ 
            status: 'approved', 
            current_approver_id: null, 
            approval_history: updatedHistory 
          }).eq('id', id);
          if (error) throw error;
          
          dispatchNotificationFromRules('leave_approved', {
            actorName: 'Leave request',
            actionText: 'has been approved',
            locString: '',
            actor: { id: approverId, name: approverData.name, role: 'admin' }
          });
    } else {
        // Send to Final Approver (HR/Admin)
        const { data: finalApprover } = await supabase.from('users').select('id').eq('role_id', finalConfirmationRole).limit(1).single();
        const { error } = await supabase.from('leave_requests').update({ 
            status: 'pending_hr_confirmation', 
            current_approver_id: finalApprover?.id || null, 
            approval_history: updatedHistory 
        }).eq('id', id);
        if (error) throw error;
    }
    await api.markRelatedNotificationsAsRead(id);
  },
  markCorrectionAsMade: async (id: string, adminId: string): Promise<void> => {
    const { data: request, error: fetchError } = await supabase.from('leave_requests').select('approval_history').eq('id', id).single();
    if (fetchError) throw fetchError;
    const { data: adminData } = await supabase.from('users').select('name').eq('id', adminId).single();
    
    const newHistoryRecord = { 
        approver_id: adminId, 
        approver_name: adminData?.name || 'Admin', 
        status: 'correction_made', 
        timestamp: new Date().toISOString(),
        comments: 'Attendance manually corrected by Admin'
    };
    const updatedHistory = [...((request.approval_history as any[]) || []), newHistoryRecord];

    const { error } = await supabase.from('leave_requests').update({ 
      status: 'correction_made', 
      approval_history: updatedHistory 
    }).eq('id', id);
    if (error) throw error;
  },
  rejectLeaveRequest: async (id: string, approverId: string, reason = ''): Promise<void> => {
    const { data: request, error: fetchError } = await supabase.from('leave_requests').select('approval_history, user_id, leave_type, start_date').eq('id', id).single();
    if (fetchError) throw fetchError;
    const { data: approverData, error: nameError } = await supabase.from('users').select('name').eq('id', approverId).single();
    if (nameError) throw nameError;
    const newHistoryRecord = { approver_id: approverId, approver_name: approverData.name, status: 'rejected', timestamp: new Date().toISOString(), comments: reason };
    const updatedHistory = [...((request.approval_history as any[]) || []), newHistoryRecord];
    const { error } = await supabase.from('leave_requests').update({ status: 'rejected', current_approver_id: null, approval_history: updatedHistory }).eq('id', id);
    if (error) throw error;

    // Dynamic Rule Dispatch
    dispatchNotificationFromRules('leave_rejected', {
      actorName: 'Leave request',
      actionText: 'has been rejected',
      locString: '',
      actor: { id: approverId, name: approverData.name, role: 'admin' }
    });

    // Notify the employee directly (covers RC/RP rejections)
    const isCorrectionOrPermission = ['Correction', 'Permission'].includes(request.leave_type as string);
    const msgSuffix = reason ? ` Reason: ${reason}` : '';
    const requestLabel = isCorrectionOrPermission
      ? `${request.leave_type} request for ${request.start_date}`
      : `leave request (${request.leave_type})`;
    await supabase.from('notifications').insert({
        user_id: request.user_id,
        message: `Your ${requestLabel} has been rejected by ${approverData.name}.${msgSuffix}`,
        type: 'approval_request',
        is_read: false,
        metadata: { title: 'Request Rejected ❌', leaveRequestId: id, date: request.start_date }
    });
    await api.markRelatedNotificationsAsRead(id);
  },
  reconsiderLeaveRequest: async (id: string, approverId: string): Promise<void> => {
    const { data: request, error: fetchError } = await supabase.from('leave_requests').select('approval_history, user_id').eq('id', id).single();
    if (fetchError) throw fetchError;
    
    const { data: userProfile, error: userError } = await supabase.from('users').select('reporting_manager_id').eq('id', request.user_id).single();
    if (userError) throw userError;

    const { data: approverData, error: nameError } = await supabase.from('users').select('name').eq('id', approverId).single();
    if (nameError) throw nameError;

    const newHistoryRecord = { 
        approver_id: approverId, 
        approver_name: approverData.name, 
        status: 'reconsidered', 
        timestamp: new Date().toISOString(),
        comments: 'Request reset for reconsideration.'
    };
    const updatedHistory = [...((request.approval_history as any[]) || []), newHistoryRecord];

    const { error } = await supabase.from('leave_requests').update({ 
        status: 'pending_manager_approval', 
        current_approver_id: userProfile.reporting_manager_id || null, 
        approval_history: updatedHistory 
    }).eq('id', id);
    
    if (error) throw error;
  },
  cancelApprovedLeave: async (id: string, cancellerId: string, reason: string): Promise<void> => {
    const { data: request, error: fetchError } = await supabase.from('leave_requests').select('approval_history, user_id, leave_type').eq('id', id).single();
    if (fetchError) throw fetchError;
    
    const { data: cancellerData } = await supabase.from('users').select('name').eq('id', cancellerId).single();
    
    const newHistoryRecord = { approver_id: cancellerId, approver_name: cancellerData?.name || 'System', status: 'cancelled', timestamp: new Date().toISOString(), comments: reason };
    const updatedHistory = [...((request.approval_history as any[]) || []), newHistoryRecord];
    
    const { error } = await supabase.from('leave_requests').update({ status: 'cancelled', current_approver_id: null, approval_history: updatedHistory }).eq('id', id);
    if (error) throw error;
    
    // Restore comp off if applicable
    if (request.leave_type === 'Comp Off') {
      await supabase.from('comp_off_logs').update({ status: 'earned', leave_request_id: null }).eq('leave_request_id', id);
    }
  },
  /**
   * Leave requests that unlocked the late-arrival gate (late_arrival_requests.leave_request_id).
   * The employee cannot withdraw or re-date these; HR/admin can (withdrawLeaveRequestOnBehalf).
   * The database enforces the same rule (trigger leave_requests_late_arrival_lock).
   */
  getLateArrivalLockedLeaveIds: async (leaveIds: string[]): Promise<Set<string>> => {
    const ids = [...new Set(leaveIds.filter(Boolean))];
    if (!ids.length) return new Set();
    const { data, error } = await supabase.from('late_arrival_requests').select('leave_request_id').in('leave_request_id', ids);
    if (error) throw error;
    return new Set((data || []).map((r: any) => r.leave_request_id).filter(Boolean));
  },
  withdrawLeaveRequest: async (id: string, userId: string): Promise<void> => {
    const { data: request, error: fetchError } = await supabase.from('leave_requests').select('user_id, status').eq('id', id).single();
    if (fetchError) throw fetchError;
    if (request.user_id !== userId) throw new Error('Unauthorized to withdraw this request.');
    if (['approved', 'rejected', 'cancelled'].includes(request.status)) throw new Error('Cannot withdraw an already processed request.');
    if ((await api.getLateArrivalLockedLeaveIds([id])).has(id)) {
      throw new Error('This leave was applied to unlock the app after arriving late. Only HR/admin can withdraw it.');
    }
    
    const { error } = await supabase.from('leave_requests').update({ status: 'withdrawn', current_approver_id: null }).eq('id', id);
    if (error) throw error;
  },
  /** HR/admin withdraws a pending request for the employee (Leave Management); recorded in approval_history. */
  withdrawLeaveRequestOnBehalf: async (id: string, actorId: string, reason?: string): Promise<void> => {
    const { data: request, error: fetchError } = await supabase.from('leave_requests').select('status, approval_history').eq('id', id).single();
    if (fetchError) throw fetchError;
    if (['approved', 'rejected', 'cancelled', 'withdrawn'].includes(request.status)) throw new Error('Only a pending request can be withdrawn.');
    const { data: actor } = await supabase.from('users').select('name').eq('id', actorId).single();
    const history = [...((request.approval_history as any[]) || []), {
      approver_id: actorId, approver_name: actor?.name || 'Admin', status: 'withdrawn',
      timestamp: new Date().toISOString(), comments: reason || 'Withdrawn by HR/admin on behalf of the employee',
    }];
    const { error } = await supabase.from('leave_requests')
      .update({ status: 'withdrawn', current_approver_id: null, approval_history: history }).eq('id', id);
    if (error) throw error;
  },
  confirmLeaveByHR: async (id: string, hrId: string): Promise<void> => {
    const { data: request, error: fetchError } = await supabase.from('leave_requests').select('leave_type, user_id, start_date, approval_history').eq('id', id).single();
    if (fetchError) throw fetchError;
    await api.assertLeaveApprovalNotLocked(id, request.start_date, hrId);
    const { data: approverData, error: nameError } = await supabase.from('users').select('name').eq('id', hrId).single();
    if (nameError) throw nameError;
    const newHistoryRecord = { approver_id: hrId, approver_name: approverData.name, status: 'approved', timestamp: new Date().toISOString(), comments: 'Final approval.' };
    const updatedHistory = [...((request.approval_history as any[]) || []), newHistoryRecord];
    const { error } = await supabase.from('leave_requests').update({ status: 'approved', current_approver_id: null, approval_history: updatedHistory }).eq('id', id);
    if (error) throw error;
    if (request.leave_type === 'Comp Off') {
      const { data: availableLog, error: logError } = await supabase.from('comp_off_logs').select('id').eq('user_id', request.user_id).eq('status', 'earned').limit(1).single();
      if (logError && logError.code !== 'PGRST116') throw logError;
      if (availableLog) await supabase.from('comp_off_logs').update({ status: 'used', leave_request_id: id }).eq('id', availableLog.id);
    }
    await api.markRelatedNotificationsAsRead(id);
  },
  submitExtraWorkClaim: async (claimData: Omit<ExtraWorkLog, 'id' | 'createdAt' | 'status'>): Promise<void> => {
    const status = await Network.getStatus();
    const recordId = (claimData as any).id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'ewl_' + Date.now());
    const now = new Date().toISOString();
    const offlineClaim: ExtraWorkLog = {
      ...claimData,
      id: recordId,
      status: 'Pending',
      createdAt: now,
    };

    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'extra_work_logs', action: 'INSERT', payload: offlineClaim });
      const cached = (await offlineDb.getCache('extra_work_logs')) || [];
      await offlineDb.setCache('extra_work_logs', [offlineClaim, ...cached.filter((c: any) => c.id !== recordId)]);
      return;
    }

    try {
      const { error } = await supabase.from('extra_work_logs').insert(toSnakeCase({ ...offlineClaim, id: recordId }));
      if (error) throw error;
      const cached = (await offlineDb.getCache('extra_work_logs')) || [];
      await offlineDb.setCache('extra_work_logs', [offlineClaim, ...cached.filter((c: any) => c.id !== recordId)]);
    } catch (err: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(err?.message || err))) {
        await offlineDb.addToOutbox({ table_name: 'extra_work_logs', action: 'INSERT', payload: offlineClaim });
        const cached = (await offlineDb.getCache('extra_work_logs')) || [];
        await offlineDb.setCache('extra_work_logs', [offlineClaim, ...cached.filter((c: any) => c.id !== recordId)]);
        return;
      }
      throw err;
    }
  },
  getExtraWorkLogs: async (filter?: { userId?: string, managerId?: string, status?: string, claimType?: string, workDate?: string, startDate?: string, endDate?: string, page?: number, pageSize?: number }): Promise<{ data: ExtraWorkLog[], total: number }> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      const cached = (await offlineDb.getCache('extra_work_logs')) || [];
      let filtered = cached;
      if (filter?.userId) filtered = filtered.filter((r: any) => r.userId === filter.userId);
      if (filter?.status && filter.status !== 'all') filtered = filtered.filter((r: any) => r.status === filter.status);
      if (filter?.claimType && filter.claimType !== 'all') filtered = filtered.filter((r: any) => r.claimType === filter.claimType);
      return { data: filtered, total: filtered.length };
    }

    try {
      let query = supabase.from('extra_work_logs').select('*, user:user_id(reporting_manager_id, reporting_manager_2_id, reporting_manager_3_id, photo_url)', { count: 'exact' });
      if (filter?.userId) query = query.eq('user_id', filter.userId);
      if (filter?.status && filter.status !== 'all') query = query.eq('status', filter.status);
      if (filter?.claimType && filter.claimType !== 'all') query = query.eq('claim_type', filter.claimType);
      if (filter?.workDate) query = query.eq('work_date', filter.workDate);
      if (filter?.startDate) query = query.gte('work_date', filter.startDate);
      if (filter?.endDate) query = query.lte('work_date', filter.endDate);
      
      if (filter?.page && filter?.pageSize) {
        const from = (filter.page - 1) * filter.pageSize;
        const to = from + filter.pageSize - 1;
        query = query.range(from, to);
      }

      const { data, count, error } = await query.order('work_date', { ascending: false });
      if (error) throw error;

      let filteredData = data || [];
      if (filter?.managerId) {
        const approvees = await resolveApproveeIds(filter.managerId);
        filteredData = filteredData.filter((row: any) => approvesFor(approvees, row.user, row.user_id, filter.managerId!));
      }

      const formatted = filteredData.map(item => {
        const camel = toCamelCase(item);
        if (camel.user && camel.user.photoUrl) {
          camel.userPhotoUrl = camel.user.photoUrl;
        }
        return camel;
      });

      if (!filter?.page && formatted.length > 0) {
        const cached = (await offlineDb.getCache('extra_work_logs')) || [];
        const otherUsers = filter?.userId ? cached.filter((c: any) => c.userId !== filter.userId) : [];
        await offlineDb.setCache('extra_work_logs', [...otherUsers, ...formatted]);
      }

      return { data: formatted, total: filter?.managerId ? filteredData.length : (count || filteredData.length) };
    } catch (err) {
      console.warn('Failed to fetch extra work logs from cloud, falling back to cache:', err);
      const cached = (await offlineDb.getCache('extra_work_logs')) || [];
      let filtered = cached;
      if (filter?.userId) filtered = filtered.filter((r: any) => r.userId === filter.userId);
      if (filter?.status && filter.status !== 'all') filtered = filtered.filter((r: any) => r.status === filter.status);
      if (filter?.claimType && filter.claimType !== 'all') filtered = filtered.filter((r: any) => r.claimType === filter.claimType);
      return { data: filtered, total: filtered.length };
    }
  },
  approveExtraWorkClaim: async (claimId: string, approverId: string): Promise<void> => {
    const { data: approverData, error: nameError } = await supabase.from('users').select('name').eq('id', approverId).single();
    if (nameError) throw nameError;
    const { data: claim, error: fetchError } = await supabase.from('extra_work_logs').select('*').eq('id', claimId).single();
    if (fetchError) throw fetchError;
    if (!claim) throw new Error('Claim not found.');
    const { error: updateError } = await supabase.from('extra_work_logs').update({ status: 'Approved', approver_id: approverId, approver_name: approverData.name, approved_at: new Date().toISOString() }).eq('id', claimId);
    if (updateError) throw updateError;
    if (claim.claim_type === 'Comp Off') await api.addCompOffLog({ userId: claim.user_id, userName: claim.user_name, dateEarned: claim.work_date, reason: `Claim approved: ${claim.reason}`, status: 'earned', grantedById: approverId, grantedByName: approverData.name });
    if (claim.claim_type === 'OT') {
      try {
        await api.createNotification({
          userId: claim.user_id,
          message: `Your Site OT request for ${claim.work_date} has been approved by ${approverData.name}. You can now proceed with your duty.`,
          type: 'approval_request',
          severity: 'Low',
          linkTo: '/attendance/check-in?workType=site-ot&action=site-ot-in'
        });
      } catch (notifErr) {
        console.warn('Failed to notify employee of OT approval:', notifErr);
      }
    }
  },
  rejectExtraWorkClaim: async (claimId: string, approverId: string, reason: string): Promise<void> => {
    const { data: approverData, error: nameError } = await supabase.from('users').select('name').eq('id', approverId).single();
    if (nameError) throw nameError;
    const { data: claim } = await supabase.from('extra_work_logs').select('*').eq('id', claimId).single();
    const { error } = await supabase.from('extra_work_logs').update({ status: 'Rejected', approver_id: approverId, approver_name: approverData.name, rejection_reason: reason }).eq('id', claimId);
    if (error) throw error;
    if (claim && claim.claim_type === 'OT') {
      try {
        await api.createNotification({
          userId: claim.user_id,
          message: `Your Site OT request for ${claim.work_date} was not approved by ${approverData.name}: ${reason || 'Approval not provided'}.`,
          type: 'security',
          severity: 'Medium',
          linkTo: '/attendance/check-in?workType=site-ot&action=site-ot-in'
        });
      } catch (notifErr) {
        console.warn('Failed to notify employee of OT rejection:', notifErr);
      }
    }
  },
  getTodaySiteOtStatus: async (userId: string, date: string): Promise<ExtraWorkLog | null> => {
    const { data, error } = await supabase
      .from('extra_work_logs')
      .select('*, approver:approver_id(name, phone)')
      .eq('user_id', userId)
      .eq('work_date', date)
      .eq('claim_type', 'OT')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return toCamelCase(data);
  },
  getManpowerDetails: async (siteId: string): Promise<ManpowerDetail[]> => {
    const { data, error } = await supabase.from('site_manpower').select('manpower_details').eq('organization_id', siteId).single();
    if (error && error.code !== 'PGRST116') throw error;
    return toCamelCase(data?.manpower_details || []);
  },
  updateManpowerDetails: async (siteId: string, details: ManpowerDetail[]): Promise<void> => {
    const { error } = await supabase.from('site_manpower').upsert({
      organization_id: siteId,
      manpower_details: toSnakeCase(details),
      updated_at: new Date().toISOString()
    }, { onConflict: 'organization_id' });
    if (error) throw error;
  },
  addCompOffLog: async (logData: Omit<CompOffLog, 'id'>): Promise<CompOffLog> => {
    const status = await Network.getStatus();
    const recordId = (logData as any).id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'col_' + Date.now());
    const offlineLog: CompOffLog = {
      ...logData,
      id: recordId,
      status: logData.status || 'earned',
    };

    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'comp_off_logs', action: 'INSERT', payload: offlineLog });
      const cached = (await offlineDb.getCache('comp_off_logs')) || [];
      await offlineDb.setCache('comp_off_logs', [offlineLog, ...cached.filter((c: any) => c.id !== recordId)]);
      return offlineLog;
    }

    try {
      const { data, error } = await supabase.from('comp_off_logs').insert(toSnakeCase({ ...offlineLog, id: recordId })).select().single();
      if (error) throw error;
      const camel = toCamelCase(data);
      const cached = (await offlineDb.getCache('comp_off_logs')) || [];
      await offlineDb.setCache('comp_off_logs', [camel, ...cached.filter((c: any) => c.id !== recordId)]);
      return camel;
    } catch (err: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(err?.message || err))) {
        await offlineDb.addToOutbox({ table_name: 'comp_off_logs', action: 'INSERT', payload: offlineLog });
        const cached = (await offlineDb.getCache('comp_off_logs')) || [];
        await offlineDb.setCache('comp_off_logs', [offlineLog, ...cached.filter((c: any) => c.id !== recordId)]);
        return offlineLog;
      }
      throw err;
    }
  },

  grantCompOff: async (params: { userId: string; days: number; reason: string }): Promise<void> => {
    const { userId, days, reason } = params;
    const { data: user, error: userError } = await supabase.from('users').select('name').eq('id', userId).single();
    if (userError) throw userError;

    const { data: { session } } = await supabase.auth.getSession();
    const grantedById = session?.user?.id;
    const grantedByName = session?.user?.user_metadata?.name || 'Admin';

    // Insert multiple logs if days > 1
    const logs = [];
    const fullDays = Math.floor(days);
    const hasHalfDay = (days % 1) !== 0;

    for (let i = 0; i < fullDays; i++) {
        logs.push(toSnakeCase({
            userId,
            userName: user.name,
            dateEarned: format(new Date(), 'yyyy-MM-dd'),
            reason,
            status: 'earned',
            grantedById,
            grantedByName
        }));
    }

    if (hasHalfDay) {
        // We'll insert a special log for half day, or just another log if fractional days aren't supported.
        // For now, let's treat 0.5 as 1 log for simplicity or adjust based on system capability.
        // Actually the system counts rows as 1 day each.
        logs.push(toSnakeCase({
            userId,
            userName: user.name,
            dateEarned: format(new Date(), 'yyyy-MM-dd'),
            reason: `${reason} (Half Day Grant)`,
            status: 'earned',
            grantedById,
            grantedByName
        }));
    }

    if (logs.length > 0) {
        const { error } = await supabase.from('comp_off_logs').insert(logs);
        if (error) throw error;
    }
  },
  exportAllData: async (): Promise<any> => {
    const tables = [
      'roles', 'organization_groups', 'companies', 'organizations', 'entities',
      'users', 'site_configurations', 'app_modules', 'onboarding_submissions',
      'settings', 'leave_requests', 'attendance_events', 'attendance_approvals',
      'locations', 'user_locations', 'notifications', 'tasks', 'notification_rules',
      'checklist_templates', 'field_reports', 'policies', 'insurances',
      'comp_off_logs', 'extra_work_logs', 'uniform_requests', 'field_attendance_violations',
      'biometric_devices', 'holidays', 'recurring_holidays', 'site_gents_uniform_configs',
      'site_ladies_uniform_configs', 'site_uniform_details_configs', 'support_tickets',
      'ticket_posts', 'ticket_comments', 'attendance_audit_logs'
    ];
    const data: Record<string, any> = {};
    for (const table of tables) {
      const { data: tableData, error } = await supabase.from(table).select('*');
      if (error) {
        console.warn(`Skipping table ${table}:`, error.message);
        continue;
      }
      data[table] = tableData;
    }
    return toCamelCase(data);
  },

  getBackups: async (): Promise<any[]> => {
    const { data, error } = await supabase
      .from('system_backups')
      .select('*, users(name)')
      .order('created_at', { ascending: false });
    
    if (error) throw error;
    return (data || []).map(item => ({
      ...toCamelCase(item),
      createdByName: item.users?.name || 'System'
    }));
  },

  createBackup: async (name?: string, description?: string): Promise<any> => {
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) throw new Error('Not authenticated');

    // Default name format: Paradigm DD-M-YYYY backup X
    let backupName = name;
    if (!backupName) {
      const now = new Date();
      const dateStr = `${now.getDate()}-${now.getMonth() + 1}-${now.getFullYear()}`;
      
      // Count existing backups for today to determine 'X'
      const { count } = await supabase
        .from('system_backups')
        .select('*', { count: 'exact', head: true })
        .gte('created_at', new Date().toISOString().split('T')[0]);
      
      backupName = `Paradigm ${dateStr} backup ${(count || 0) + 1}`;
    }

    // 1. Generate snapshot
    const snapshot = await api.exportAllData();
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    
    // 2. Upload to storage
    const fileName = `backup_${Date.now()}.json`;
    const filePath = `restoration_points/${fileName}`;
    const { error: uploadError } = await supabase.storage
      .from('backups')
      .upload(filePath, blob);
    
    if (uploadError) {
      console.error('Storage Upload Error:', uploadError);
      if (uploadError.message.includes('not found') || (uploadError as any).status === 400) {
        throw new Error('Storage bucket "backups" not found. Please create it in the Supabase Dashboard.');
      }
      throw uploadError;
    }

    // 3. Record in DB
    const { data, error: dbError } = await supabase
      .from('system_backups')
      .insert({
        name: backupName,
        description,
        snapshot_path: filePath,
        size_bytes: blob.size,
        created_by: userData.user.id,
        status: 'completed'
      })
      .select()
      .single();
    
    if (dbError) throw dbError;
    return toCamelCase(data);
  },

  autoBackupCheck: async (): Promise<void> => {
    try {
      // 1. Check if enabled in settings
      const { data: settings } = await supabase
        .from('settings')
        .select('api_settings')
        .eq('id', 'singleton')
        .single();
      
      if (!settings?.api_settings?.auto_backup_enabled) return;

      // 2. Check if a backup already exists for today
      const { count } = await supabase
        .from('system_backups')
        .select('*', { count: 'exact', head: true })
        .gte('created_at', new Date().toISOString().split('T')[0]);
      
      if (count && count > 0) return;

      // 3. Create backup if missing
      console.log('Triggering automated backup...');
      await api.createBackup();
    } catch (err) {
      console.error('Auto-backup failed:', err);
    }
  },

  restoreFromBackup: async (backupId: string): Promise<void> => {
    // 1. Get backup info
    const { data: backup, error: fetchError } = await supabase
      .from('system_backups')
      .select('*')
      .eq('id', backupId)
      .single();
    
    if (fetchError) throw fetchError;

    // 2. Download snapshot
    const { data: blob, error: downloadError } = await supabase.storage
      .from('backups')
      .download(backup.snapshot_path);
    
    if (downloadError) throw downloadError;

    const snapshotText = await blob.text();
    const snapshot = toSnakeCase(JSON.parse(snapshotText));

    // 3. Restoration logic (Critical section)
    // For each table in snapshot, clear and re-insert
    // Note: Tables must be cleared in reverse dependency order and filled in dependency order.
    // Order: Base -> Dependent
    const restorationOrder = [
      'roles', 'organization_groups', 'companies', 'organizations', 'entities',
      'users', 'site_configurations', 'app_modules', 'onboarding_submissions',
      'settings', 'leave_requests', 'attendance_events', 'attendance_approvals',
      'locations', 'user_locations', 'notifications', 'tasks', 'notification_rules',
      'checklist_templates', 'field_reports', 'policies', 'insurances',
      'comp_off_logs', 'extra_work_logs', 'uniform_requests', 'field_attendance_violations',
      'biometric_devices', 'holidays', 'recurring_holidays', 'site_gents_uniform_configs',
      'site_ladies_uniform_configs', 'site_uniform_details_configs', 'support_tickets',
      'ticket_posts', 'ticket_comments', 'attendance_audit_logs'
    ];

    for (const table of restorationOrder.reverse()) {
      if (!snapshot[table]) continue;
      // We don't delete everything blindly if it was missing from backup, but we do if it's in restorationOrder
      const { error: delError } = await supabase.from(table).delete().neq('id', '00000000-0000-0000-0000-000000000000'); // Delete all
      if (delError) console.error(`Failed to clear table ${table}:`, delError);
    }

    for (const table of restorationOrder.reverse()) {
      if (!snapshot[table] || snapshot[table].length === 0) continue;
      const { error: insError } = await supabase.from(table).insert(snapshot[table]);
      if (insError) throw new Error(`Restoration failed at table ${table}: ${insError.message}`);
    }
  },
  getPincodeDetails: async (pincode: string): Promise<{ city: string; state: string; }> => {
    // This is a mock. A real implementation would use an external API.
    return new Promise(resolve => setTimeout(() => resolve({ city: 'Bengaluru', state: 'Karnataka' }), 500));
  },
  suggestDepartmentForDesignation: async (designation: string): Promise<string | null> => {
    const mapping: Record<string, string> = {
      'Security Guard': 'Security',
      'Housekeeping Staff': 'Housekeeping',
      'Site Manager': 'Management',
    };
    const key = Object.keys(mapping).find(key => designation.toLowerCase().includes(key.toLowerCase()));
    return Promise.resolve(key ? mapping[key] : null);
  },
  verifyBankAccountWithPerfios: async (data: PerfiosVerificationData): Promise<VerificationResult> => {
    console.log('Mock verifying bank account:', data);
    await new Promise(resolve => setTimeout(resolve, 1500));
    const success = Math.random() > 0.1; // 90% success rate
    return {
      success,
      message: success ? 'Bank account verified successfully.' : 'Account holder name did not match.',
      verifiedFields: { name: null, dob: null, aadhaar: null, bank: success, uan: null, esi: null, accountHolderName: success, accountNumber: success, ifscCode: true }
    };
  },
  verifyAadhaar: async (aadhaar: string): Promise<VerificationResult> => {
    console.log('Mock verifying Aadhaar:', aadhaar);
    await new Promise(resolve => setTimeout(resolve, 1000));
    const success = aadhaar.length === 12 && Math.random() > 0.1;
    return { success, message: success ? 'Aadhaar details verified.' : 'Invalid Aadhaar number.', verifiedFields: { name: null, dob: null, aadhaar: success, bank: null, uan: null, esi: null } };
  },
  lookupUan: async (uan: string): Promise<VerificationResult> => {
    console.log('Mock looking up UAN:', uan);
    await new Promise(resolve => setTimeout(resolve, 1200));
    const success = uan.length === 12 && Math.random() > 0.1;
    return { success, message: success ? 'UAN found and linked.' : 'UAN not found in EPFO database.', verifiedFields: { name: null, dob: null, aadhaar: null, bank: null, uan: success, esi: null } };
  },
  extractDataFromImage: async (base64: string, mimeType: string, schema: any, docType?: string): Promise<any> => {
    // ── 100% Free Pure Offline OCR Directive ──
    // All document OCR extractions run 100% locally on-device.
    // Zero cloud calls, zero recurring API tokens, zero data egress.
    // Uses Native Bundled Google ML Kit v2 on Android, and Tesseract/PDF.js on Web.
    return api.extractDataFromImageLocal(base64, docType, mimeType);
  },
  extractDataFromImageLocal: async (base64: string, docType?: string, mimeType?: string): Promise<any> => {
    const { extractDataOffline } = await import('./offline/offlineExtraction');
    return extractDataOffline(base64, docType, mimeType);
  },
  crossVerifyNames: async (name1: string, name2: string): Promise<{ isMatch: boolean; reason: string }> => {
    const isExact = name1.trim().toLowerCase() === name2.trim().toLowerCase();
    if (keyPool.length === 0) {
      return { isMatch: isExact, reason: isExact ? 'Exact match (AI disabled).' : 'No match (AI disabled).' };
    }
    try {
      const { Type } = await loadGenAI();
      return await callWithFallback(client => client.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: `Are these two names referring to the same person? Name 1: "${name1}", Name 2: "${name2}". Respond in JSON with keys: "isMatch" (boolean) and "reason" (string).`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              isMatch: { type: Type.BOOLEAN },
              reason: { type: Type.STRING },
            }
          }
        }
      }).then(r => JSON.parse(r.text.trim())));
    } catch (err) {
      console.warn('[crossVerifyNames] Gemini API unavailable or quota exceeded; falling back to direct match:', err);
      return { isMatch: isExact, reason: isExact ? 'Exact match (AI fallback).' : 'No match (AI fallback).' };
    }
  },
  verifyFingerprintImage: async (base64: string, mimeType: string): Promise<{ containsFingerprints: boolean; reason: string }> => {
    if (!ai || keyPool.length === 0) {
      return {
        containsFingerprints: false,
        reason: 'AI disabled; cannot detect fingerprints.'
      };
    }
    try {
      const { Type } = await loadGenAI();
      return await callWithFallback(client => client.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: {
          parts: [
            { text: 'Does this image contain one or more human fingerprints? The image might be a scan from paper. Respond in JSON with "containsFingerprints" (boolean) and "reason" (string).' },
            { inlineData: { data: base64, mimeType } }
          ]
        },
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              containsFingerprints: { type: Type.BOOLEAN },
              reason: { type: Type.STRING },
            }
          }
        }
      }).then(r => JSON.parse(r.text.trim())));
    } catch (err) {
      console.warn('[verifyFingerprintImage] AI check failed or quota exceeded; bypassing fingerprint check:', err);
      return {
        containsFingerprints: false,
        reason: 'AI quota reached or offline; skipped fingerprint detection.'
      };
    }
  },
  enhanceDocumentPhoto: async (base64: string, mimeType: string): Promise<string> => {
    // When AI is unavailable or fails (offline, rate limit 429, quota exhausted),
    // safely return the original image so the camera & OCR flow is never blocked.
    if (!ai || keyPool.length === 0) {
      console.info('[enhanceDocumentPhoto] AI disabled or no keys; using raw document photo.');
      return base64;
    }
    try {
      const { Modality } = await loadGenAI();
      const response = await callWithFallback(client => client.models.generateContent({
        model: 'gemini-2.5-flash-image',
        contents: {
          parts: [
            { text: 'Enhance this document photo. Improve contrast, correct perspective to be flat, and make text as clear as possible. Return only the enhanced image.' },
            { inlineData: { data: base64, mimeType } }
          ]
        },
        config: {
          responseModalities: [Modality.IMAGE],
        },
      }));
      for (const part of response.candidates?.[0]?.content?.parts || []) {
        if (part.inlineData?.data) {
          return part.inlineData.data;
        }
      }
      return base64;
    } catch (err) {
      console.warn('[enhanceDocumentPhoto] Cloud enhancement bypassed (quota exceeded / offline); using original photo:', err);
      return base64;
    }
  },
  getCompOffLogs: async (userId: string): Promise<CompOffLog[]> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      const cached = (await offlineDb.getCache('comp_off_logs')) || [];
      return cached.filter((c: any) => c.userId === userId || c.user_id === userId);
    }
    try {
      await ensureSupabaseAuthSession();
      const { data, error } = await supabase.from('comp_off_logs').select('*').eq('user_id', userId).order('date_earned', { ascending: false });
      if (error) throw error;
      const formatted = (data || []).map(toCamelCase);
      const cached = (await offlineDb.getCache('comp_off_logs')) || [];
      const others = cached.filter((c: any) => (c.userId || c.user_id) !== userId);
      await offlineDb.setCache('comp_off_logs', [...others, ...formatted]);
      return formatted;
    } catch (err) {
      console.warn('Failed to fetch comp-off logs from cloud, falling back to cache:', err);
      const cached = (await offlineDb.getCache('comp_off_logs')) || [];
      return cached.filter((c: any) => c.userId === userId || c.user_id === userId);
    }
  },
  checkCompOffTableExists: async (): Promise<void> => {
    const { error } = await supabase.from('comp_off_logs').select('id').limit(1);
    if (error) throw error;
  },
  getAllSiteAssets: async (): Promise<Record<string, Asset[]>> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = await supabase.from('site_configurations').select('organization_id, config_data');
        if (error) throw error;
        const result: Record<string, Asset[]> = {};
        data.forEach(item => {
          const config = item.config_data as any;
          result[item.organization_id] = toCamelCase(config?.assets || []);
        });
        await offlineDb.setCache('site_assets', result);
        return result;
      } catch (err) {
        console.warn('Failed to fetch assets from cloud, falling back to cache');
      }
    }
    return await offlineDb.getCache('site_assets') || {};
  },
  updateSiteAssets: async (siteId: string, assets: Asset[]): Promise<void> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ 
        table_name: 'site_configurations', 
        action: 'UPDATE_ASSETS', 
        payload: { organization_id: siteId, assets } 
      });
      return;
    }

    // Fetch existing config to avoid overwriting other fields
    const { data: existing, error: fetchError } = await supabase
      .from('site_configurations')
      .select('config_data')
      .eq('organization_id', siteId)
      .maybeSingle();
      
    if (fetchError) throw fetchError;

    const config = (existing?.config_data as any) || {};
    const updatedConfig = {
      ...config,
      assets: toSnakeCase(assets)
    };

    const { error: upsertError } = await supabase.from('site_configurations').upsert({
      organization_id: siteId,
      config_data: updatedConfig
    }, { onConflict: 'organization_id' });
    
    if (upsertError) throw upsertError;
  },
  getBackOfficeIdSeries: async (): Promise<BackOfficeIdSeries[]> => {
    const { data, error } = await supabase.from('settings').select('back_office_id_series').eq('id', 'singleton').single();
    if (error) throw error;
    return (data?.back_office_id_series || []).map(toCamelCase);
  },
  updateBackOfficeIdSeries: async (series: BackOfficeIdSeries[]): Promise<void> => {
    const { error } = await supabase.from('settings').upsert({
      id: 'singleton',
      back_office_id_series: toSnakeCase(series)
    }, { onConflict: 'id' });
    if (error) throw error;
  },
  getSiteStaffDesignations: async (): Promise<SiteStaffDesignation[]> => {
    if (!_isOfflineOnline()) {
      const cached = await offlineDb.getCache('site_staff_designations');
      if (cached && Array.isArray(cached) && cached.length > 0) return cached;
      const initialData = await offlineDb.getCache('initial_app_data');
      if (initialData?.settings?.siteStaffDesignations && Array.isArray(initialData.settings.siteStaffDesignations) && initialData.settings.siteStaffDesignations.length > 0) {
        return initialData.settings.siteStaffDesignations;
      }
    }

    try {
      const { data, error } = await supabase.from('settings').select('site_staff_designations').eq('id', 'singleton').single();
      if (!error && data?.site_staff_designations) {
        const formatted = (data.site_staff_designations || []).map(toCamelCase);
        await offlineDb.setCache('site_staff_designations', formatted);
        return formatted;
      }
    } catch (err) {
      console.warn('[API] getSiteStaffDesignations fetch error, using cache:', err);
    }

    const cached = await offlineDb.getCache('site_staff_designations');
    if (cached && Array.isArray(cached) && cached.length > 0) return cached;

    const initialData = await offlineDb.getCache('initial_app_data');
    if (initialData?.settings?.siteStaffDesignations && Array.isArray(initialData.settings.siteStaffDesignations)) {
      return initialData.settings.siteStaffDesignations;
    }

    return [];
  },
  updateSiteStaffDesignations: async (designations: SiteStaffDesignation[]): Promise<void> => {
    const { error } = await supabase.from('settings').upsert({
      id: 'singleton',
      site_staff_designations: toSnakeCase(designations)
    }, { onConflict: 'id' });
    if (error) throw error;
  },
  getAllSiteIssuedTools: async (): Promise<Record<string, IssuedTool[]>> => {
    const { data, error } = await supabase.from('site_configurations').select('organization_id, config_data');
    if (error) throw error;
    const result: Record<string, IssuedTool[]> = {};
    data.forEach(item => {
      const config = item.config_data as any;
      result[item.organization_id] = toCamelCase(config?.issuedTools || []);
    });
    return result;
  },
  getToolsList: async (): Promise<MasterToolsList> => {
    const { data, error } = await supabase.from('settings').select('master_tools').eq('id', 'singleton').single();
    if (error) throw error;
    return toCamelCase(data.master_tools);
  },
  updateSiteIssuedTools: async (siteId: string, tools: IssuedTool[]): Promise<void> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ 
        table_name: 'site_configurations', 
        action: 'UPDATE_TOOLS', 
        payload: { organization_id: siteId, tools } 
      });
      return;
    }

    // Fetch existing config to avoid overwriting other fields
    const { data: existing, error: fetchError } = await supabase
      .from('site_configurations')
      .select('config_data')
      .eq('organization_id', siteId)
      .maybeSingle();
      
    if (fetchError) throw fetchError;

    const config = (existing?.config_data as any) || {};
    const updatedConfig = {
      ...config,
      issuedTools: toSnakeCase(tools)
    };

    const { error: upsertError } = await supabase.from('site_configurations').upsert({
      organization_id: siteId,
      config_data: updatedConfig
    }, { onConflict: 'organization_id' });
    
    if (upsertError) throw upsertError;
  },
  getAllSiteGentsUniforms: async (): Promise<Record<string, SiteGentsUniformConfig>> => {
    const { data, error } = await supabase.from('site_gents_uniform_configs').select('organization_id, config_data');
    if (error) throw error;
    const result: Record<string, SiteGentsUniformConfig> = {};
    data.forEach(item => {
      result[item.organization_id] = toCamelCase(item.config_data);
    });
    return result;
  },
  getMasterGentsUniforms: async (): Promise<MasterGentsUniforms> => {
    const { data, error } = await supabase.from('settings').select('master_gents_uniforms').eq('id', 'singleton').single();
    if (error) throw error;
    const defaultGents: MasterGentsUniforms = DEFAULT_MASTER_GENTS_UNIFORMS;
    const parsed = toCamelCase(data?.master_gents_uniforms);
    if (!parsed || !parsed.pants || parsed.pants.length === 0) {
      return defaultGents;
    }
    return parsed;
  },
  updateSiteGentsUniforms: async (siteId: string, config: SiteGentsUniformConfig): Promise<void> => {
    const { error } = await supabase.from('site_gents_uniform_configs').upsert({
      organization_id: siteId,
      config_data: toSnakeCase(config)
    }, { onConflict: 'organization_id' });
    if (error) throw error;
  },
  getAllSiteUniformDetails: async (): Promise<Record<string, SiteUniformDetailsConfig>> => {
    const { data, error } = await supabase.from('site_uniform_details_configs').select('organization_id, config_data');
    if (error) throw error;
    const result: Record<string, SiteUniformDetailsConfig> = {};
    data.forEach(item => {
      result[item.organization_id] = toCamelCase(item.config_data);
    });
    return result;
  },
  updateSiteUniformDetails: async (siteId: string, config: SiteUniformDetailsConfig): Promise<void> => {
    const { error } = await supabase.from('site_uniform_details_configs').upsert({
      organization_id: siteId,
      config_data: toSnakeCase(config)
    }, { onConflict: 'organization_id' });
    if (error) throw error;
  },
  getAllSiteLadiesUniforms: async (): Promise<Record<string, SiteLadiesUniformConfig>> => {
    const { data, error } = await supabase.from('site_ladies_uniform_configs').select('organization_id, config_data');
    if (error) throw error;
    const result: Record<string, SiteLadiesUniformConfig> = {};
    data.forEach(item => {
      result[item.organization_id] = toCamelCase(item.config_data);
    });
    return result;
  },
  getMasterLadiesUniforms: async (): Promise<MasterLadiesUniforms> => {
    const { data, error } = await supabase.from('settings').select('master_ladies_uniforms').eq('id', 'singleton').single();
    if (error) throw error;
    const defaultLadies: MasterLadiesUniforms = DEFAULT_MASTER_LADIES_UNIFORMS;
    const parsed = toCamelCase(data?.master_ladies_uniforms);
    if (!parsed || !parsed.pants || parsed.pants.length === 0) {
      return defaultLadies;
    }
    return parsed;
  },
  updateSiteLadiesUniforms: async (siteId: string, config: SiteLadiesUniformConfig): Promise<void> => {
    const { error } = await supabase.from('site_ladies_uniform_configs').upsert({
      organization_id: siteId,
      config_data: toSnakeCase(config)
    }, { onConflict: 'organization_id' });
    if (error) throw error;
  },
  getUniformRequests: async (): Promise<UniformRequest[]> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = await supabase.from('uniform_requests').select('*');
        if (error) throw error;
        const formatted = (data || []).map(toCamelCase);
        await offlineDb.setCache('uniform_requests', formatted);
        return formatted;
      } catch (err) {
        console.warn('Failed to fetch uniform requests from cloud, falling back to cache');
      }
    }
    return await offlineDb.getCache('uniform_requests') || [];
  },
  submitUniformRequest: async (request: UniformRequest): Promise<UniformRequest> => {
    const status = await Network.getStatus();
    const recordId = request.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'unif_' + Date.now());
    const offlineRecord: UniformRequest = {
      ...request,
      id: recordId,
      status: request.status || 'Pending',
      requestedDate: request.requestedDate || new Date().toISOString(),
    };

    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'uniform_requests', action: 'INSERT', payload: offlineRecord });
      const cached = (await offlineDb.getCache('uniform_requests')) || [];
      await offlineDb.setCache('uniform_requests', [offlineRecord, ...cached.filter((r: any) => r.id !== recordId)]);
      return offlineRecord;
    }

    try {
      const { data, error } = await supabase.from('uniform_requests').insert(toSnakeCase({ ...offlineRecord, id: recordId })).select().single();
      if (error) throw error;
      const formatted = toCamelCase(data);
      const cached = (await offlineDb.getCache('uniform_requests')) || [];
      await offlineDb.setCache('uniform_requests', [formatted, ...cached.filter((r: any) => r.id !== recordId)]);
      return formatted;
    } catch (err: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(err?.message || err))) {
        await offlineDb.addToOutbox({ table_name: 'uniform_requests', action: 'INSERT', payload: offlineRecord });
        const cached = (await offlineDb.getCache('uniform_requests')) || [];
        await offlineDb.setCache('uniform_requests', [offlineRecord, ...cached.filter((r: any) => r.id !== recordId)]);
        return offlineRecord;
      }
      throw err;
    }
  },
  updateUniformRequest: async (request: UniformRequest): Promise<UniformRequest> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'uniform_requests', action: 'UPDATE', payload: request });
      const cached = (await offlineDb.getCache('uniform_requests')) || [];
      await offlineDb.setCache('uniform_requests', cached.map((r: any) => r.id === request.id ? { ...r, ...request } : r));
      return request;
    }

    try {
      const { data, error } = await supabase.from('uniform_requests').update(toSnakeCase(request)).eq('id', request.id).select().single();
      if (error) throw error;
      const formatted = toCamelCase(data);
      const cached = (await offlineDb.getCache('uniform_requests')) || [];
      await offlineDb.setCache('uniform_requests', cached.map((r: any) => r.id === request.id ? formatted : r));
      return formatted;
    } catch (err: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(err?.message || err))) {
        await offlineDb.addToOutbox({ table_name: 'uniform_requests', action: 'UPDATE', payload: request });
        const cached = (await offlineDb.getCache('uniform_requests')) || [];
        await offlineDb.setCache('uniform_requests', cached.map((r: any) => r.id === request.id ? { ...r, ...request } : r));
        return request;
      }
      throw err;
    }
  },
  deleteUniformRequest: async (id: string): Promise<void> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'uniform_requests', action: 'DELETE', payload: { id } });
      const cached = (await offlineDb.getCache('uniform_requests')) || [];
      await offlineDb.setCache('uniform_requests', cached.filter((r: any) => r.id !== id));
      return;
    }

    try {
      const { error } = await supabase.from('uniform_requests').delete().eq('id', id);
      if (error) throw error;
      const cached = (await offlineDb.getCache('uniform_requests')) || [];
      await offlineDb.setCache('uniform_requests', cached.filter((r: any) => r.id !== id));
    } catch (err: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(err?.message || err))) {
        await offlineDb.addToOutbox({ table_name: 'uniform_requests', action: 'DELETE', payload: { id } });
        const cached = (await offlineDb.getCache('uniform_requests')) || [];
        await offlineDb.setCache('uniform_requests', cached.filter((r: any) => r.id !== id));
        return;
      }
      throw err;
    }
  },
  /**
   * Invoice Summary feed for a month, sourced from the Monthly Invoice Tracker.
   * Every tracker record = an invoice that can be generated. Records that can't be linked
   * to an organization are returned in `trackerOnlySites` so they still show up.
   */
  getInvoiceMonthOverview: async (date: Date): Promise<{
    statuses: Record<string, 'Not Generated' | 'Generated' | 'Sent' | 'Paid'>;
    trackerOnlySites: { id: string; siteName: string; companyName: string }[];
  }> => {
    const ym = format(date, 'yyyy-MM');
    const billingMonth = `${ym}-01`;
    const [orgs, matrixRows, invRows, finRows] = await Promise.all([
      fetchAllRows(() => supabase.from('organizations').select('id, short_name, full_name').order('id')),
      fetchAllRows(() => supabase.from('site_responsibility_matrix').select('site_id, organization_id, site_name, billing_legal_name').order('id')),
      fetchAllRows(() => supabase.from('site_invoice_tracker').select('id, site_name, invoice_prepared_date, invoice_sent_date, manager_tentative_date, invoice_sharing_tentative_date, created_at').is('deleted_at', null).order('id')),
      fetchAllRows(() => supabase.from('site_finance_tracker').select('id, site_id, site_name, company_name, billed_amount, contract_amount, status').is('deleted_at', null).eq('billing_month', billingMonth).order('id')),
    ]);
    const finRes = { data: finRows };
    const invRes = { data: invRows };

    const matchOrg = buildTrackerOrgMatcher(orgs as any[], matrixRows as any[]);
    const statuses: Record<string, 'Not Generated' | 'Generated' | 'Sent' | 'Paid'> = {};
    const trackerOnlySites: { id: string; siteName: string; companyName: string }[] = [];
    const rank = { 'Not Generated': 0, 'Generated': 1, 'Sent': 2, 'Paid': 3 } as const;
    const setStatus = (key: string, s: keyof typeof rank) => {
      if (!statuses[key] || rank[s] > rank[statuses[key]]) statuses[key] = s;
    };
    const keyByNorm = new Map<string, string>();

    (finRes.data || []).forEach((f: any) => {
      const orgId = matchOrg(f);
      const key = orgId || `${TRACKER_ONLY_PREFIX}${f.id}`;
      if (!orgId) trackerOnlySites.push({ id: key, siteName: f.site_name, companyName: f.company_name || '' });
      keyByNorm.set(normName(f.site_name), key);
      const st = String(f.status || '').toLowerCase();
      setStatus(key, st === 'paid' ? 'Paid' : st === 'invoiced' ? 'Sent' : 'Generated');
    });

    (invRes.data || []).forEach((r: any) => {
      if (getBillingMonthKeyFromRow(r) !== ym) return;
      // Attendance Tracker also tells us whether the invoice was prepared / sent, even if amounts aren't entered yet
      const key = matchOrg({ id: r.id, site_name: r.site_name }) || keyByNorm.get(normName(r.site_name));
      if (!key) return;
      if (r.invoice_sent_date) setStatus(key, 'Sent');
      else if (r.invoice_prepared_date) setStatus(key, 'Generated');
    });

    return { statuses, trackerOnlySites };
  },
  /** Billing months ('yyyy-MM') that have at least one Monthly Invoice Tracker record. */
  getFinanceBillingMonths: async (): Promise<string[]> => {
    const [fin, inv] = await Promise.all([
      fetchAllRows(() => supabase.from('site_finance_tracker').select('billing_month').is('deleted_at', null).order('id')),
      fetchAllRows(() => supabase.from('site_invoice_tracker').select('manager_tentative_date, invoice_sharing_tentative_date, invoice_prepared_date, invoice_sent_date, created_at').is('deleted_at', null).order('id')),
    ]);
    const months = new Set<string>();
    fin.forEach((r: any) => { const k = String(r.billing_month || '').substring(0, 7); if (k) months.add(k); });
    inv.forEach((r: any) => { const k = getBillingMonthKeyFromRow(r); if (k) months.add(k); });
    return Array.from(months).sort().reverse();
  },
  getInvoiceStatuses: async (date: Date): Promise<Record<string, 'Not Generated' | 'Generated' | 'Sent' | 'Paid'>> => {
    try {
      return (await api.getInvoiceMonthOverview(date)).statuses;
    } catch (err) {
      console.warn('[API] getInvoiceStatuses failed:', err);
      return {};
    }
  },
  /** Builds invoice data for a site (or a tracker-only row) from its Monthly Invoice Tracker record(s). */
  /**
   * Builds invoice data for a site (or a tracker-only row) for one billing month.
   * Amount source, in order:
   *   1. that month's Monthly Invoice Tracker entries (billed amount + billed management fee)
   *   2. no entry for the month → contract amount + contract fee from the site's latest earlier month
   *   3. otherwise the site's invoice defaults (contract amount / fee)
   */
  getInvoiceSummaryData: async (siteId: string, date: Date): Promise<InvoiceData> => {
    const ym = format(date, 'yyyy-MM');
    const statementMonth = format(date, 'MMMM yyyy');
    const endOfMonthDate = new Date(date.getFullYear(), date.getMonth() + 1, 0);
    const daysInMonth = endOfMonthDate.getDate();
    const isTrackerOnly = siteId.startsWith(TRACKER_ONLY_PREFIX);

    const [orgRes, finAll, invRows, allOrgs, matrixRows, defaultsRows] = await Promise.all([
      isTrackerOnly
        ? Promise.resolve({ data: null as any })
        : supabase.from('organizations').select('id, short_name, full_name, address, manpower_approved_count').eq('id', siteId).maybeSingle(),
      fetchAllRows(() => supabase.from('site_finance_tracker').select('*').is('deleted_at', null).order('id')),
      fetchAllRows(() => supabase.from('site_invoice_tracker').select('*').is('deleted_at', null).order('id')),
      fetchAllRows(() => supabase.from('organizations').select('id, short_name, full_name').order('id')),
      fetchAllRows(() => supabase.from('site_responsibility_matrix').select('site_id, organization_id, site_name, billing_legal_name').order('id')),
      fetchAllRows(() => supabase.from('site_invoice_defaults').select('*').order('id')),
    ]);
    const org: any = orgRes.data;
    const matchOrg = buildTrackerOrgMatcher(allOrgs as any[], matrixRows as any[]);

    // Every tracker row (any month) that belongs to this site
    let belongs: (row: any) => boolean;
    if (isTrackerOnly) {
      const anchor = finAll.find((f: any) => f.id === siteId.slice(TRACKER_ONLY_PREFIX.length));
      const anchorNorm = normName(anchor?.site_name);
      belongs = row => !!anchorNorm && normName(row.site_name) === anchorNorm;
    } else {
      belongs = row => matchOrg(row) === siteId;
    }
    const siteFin = finAll.filter(belongs);
    const monthKey = (f: any) => String(f.billing_month || '').substring(0, 7);

    let records = siteFin.filter(f => monthKey(f) === ym);
    let amountSource: InvoiceData['amountSource'] = records.length ? 'billed' : 'none';
    let amountSourceMonth: string | undefined;

    if (!records.length) {
      const earlierMonths = Array.from(new Set(siteFin.map(monthKey).filter(k => k && k < ym))).sort();
      const latest = earlierMonths[earlierMonths.length - 1];
      if (latest) {
        records = siteFin.filter(f => monthKey(f) === latest);
        amountSource = 'contract';
        amountSourceMonth = format(parseISO(`${latest}-01`), 'MMMM yyyy');
      } else {
        const def = (defaultsRows as any[]).find(d => (d.contract_amount || 0) > 0 && belongs({ id: d.id, site_id: null, site_name: d.site_name }));
        if (def) {
          records = [{ id: def.id, site_name: def.site_name, company_name: def.company_name, contract_amount: def.contract_amount, contract_management_fee: def.contract_management_fee }];
          amountSource = 'contract';
          amountSourceMonth = 'site invoice defaults';
        }
      }
    }

    const primary = records[0] || siteFin[0];
    const siteName = org?.short_name || org?.full_name || primary?.site_name || 'Site';
    const siteAddress = org?.address || '';

    const invMatch = (invRows as any[]).find(r => getBillingMonthKeyFromRow(r) === ym && belongs({ id: r.id, site_id: null, site_name: r.site_name }));

    const useContract = amountSource === 'contract';
    const approvedCount = Number(org?.manpower_approved_count || 0);
    const lineItems: InvoiceData['lineItems'] = [];
    let managementFee = 0;
    records.forEach(rec => {
      const amount = useContract
        ? (Number(rec.contract_amount || 0) || Number(rec.billed_amount || 0))
        : (Number(rec.billed_amount || 0) || Number(rec.contract_amount || 0));
      managementFee += useContract
        ? (Number(rec.contract_management_fee || 0) || Number(rec.billed_management_fee || 0))
        : (Number(rec.billed_management_fee || 0) || Number(rec.contract_management_fee || 0));
      if (amount <= 0) return;
      const deployment = records.length === 1 && approvedCount > 0 ? approvedCount : 1;
      const ratePerMonth = Number((amount / deployment).toFixed(2));
      const company = String(rec.company_name || '').trim();
      lineItems.push({
        id: `item_${rec.id}`,
        description: records.length > 1
          ? `Facility Management & Manpower Services${company ? ` (${company})` : ` - ${rec.site_name}`}`
          : 'Facility Management & Manpower Services',
        deployment,
        noOfDays: daysInMonth,
        ratePerDay: Number((ratePerMonth / daysInMonth).toFixed(2)),
        ratePerMonth,
      });
    });

    const invCode = siteName.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'SITE';
    return {
      siteName,
      siteAddress,
      invoiceNumber: `INV-${format(date, 'yyyyMM')}-${invCode}`,
      // The bill for month M is raised in M+1: use the actual date if recorded, else the planned sharing date,
      // else today (when we're already past the billing month) or the 1st of the following month.
      invoiceDate: invMatch?.invoice_prepared_date || invMatch?.invoice_sent_date || invMatch?.invoice_sharing_tentative_date
        || (new Date() > endOfMonthDate ? format(new Date(), 'yyyy-MM-dd') : format(addDays(endOfMonthDate, 1), 'yyyy-MM-dd')),
      statementMonth,
      lineItems,
      managementFee: records.length ? managementFee : undefined,
      companyName: Array.from(new Set(records.map(r => r.company_name).filter(Boolean))).join(' & ') || undefined,
      remarks: primary?.remarks || undefined,
      amountSource,
      amountSourceMonth,
    };
  },
  getSupportTickets: async (): Promise<SupportTicket[]> => {
    const parseAttachmentFallback = (ticket: any): any => {
      if (ticket && !ticket.attachmentUrl && ticket.description) {
        const match = ticket.description.match(/\[Attachment:\s*([^\]]+)\]/);
        if (match) {
          ticket.attachmentUrl = match[1].trim();
          ticket.description = ticket.description.replace(/\[Attachment:\s*([^\]]+)\]/, '').trim();
        }
      }
      return ticket;
    };

    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = (await withTimeout(
          supabase.from('support_tickets').select('*, posts:ticket_posts(*, comments:ticket_comments(*))') as any,
          20000,
          'Fetch support tickets timed out'
        )) as any;
        if (error) throw error;
        const formatted = (data || []).map(toCamelCase).map(parseAttachmentFallback);
        await offlineDb.setCache('support_tickets', formatted);
        return formatted;
      } catch (err) {
        console.warn('Failed to fetch support tickets from cloud, falling back to cache');
      }
    }
    const cached = await offlineDb.getCache('support_tickets') || [];
    return (cached as any[]).map(parseAttachmentFallback);
  },
  getSupportTicketById: async (id: string): Promise<SupportTicket | null> => {
    const parseAttachmentFallback = (ticket: any): any => {
      if (ticket && !ticket.attachmentUrl && ticket.description) {
        const match = ticket.description.match(/\[Attachment:\s*([^\]]+)\]/);
        if (match) {
          ticket.attachmentUrl = match[1].trim();
          ticket.description = ticket.description.replace(/\[Attachment:\s*([^\]]+)\]/, '').trim();
        }
      }
      return ticket;
    };

    const status = await Network.getStatus();
    if (!status.connected) {
      const cached = ((await offlineDb.getCache('support_tickets')) || []) as SupportTicket[];
      const found = cached.find((t: any) => t.id === id);
      return found ? parseAttachmentFallback(found) : null;
    }

    try {
      const { data, error } = await supabase.from('support_tickets').select('*, posts:ticket_posts(*, comments:ticket_comments(*))').eq('id', id).single();
      if (error) throw error;
      const formatted = parseAttachmentFallback(toCamelCase(data));
      const cached = ((await offlineDb.getCache('support_tickets')) || []) as SupportTicket[];
      await offlineDb.setCache('support_tickets', [formatted, ...cached.filter((t: any) => t.id !== id)]);
      return formatted;
    } catch (err) {
      console.warn('Failed to fetch support ticket from cloud, falling back to cache:', err);
      const cached = ((await offlineDb.getCache('support_tickets')) || []) as SupportTicket[];
      const found = cached.find((t: any) => t.id === id);
      return found ? parseAttachmentFallback(found) : null;
    }
  },
  createSupportTicket: async (ticketData: Partial<SupportTicket>): Promise<SupportTicket> => {
    // Generate a unique ticket number if not provided by client
    if (!ticketData.ticketNumber) {
      const datePart = new Date().toISOString().split('T')[0].replace(/-/g, '');
      const randomPart = Math.floor(1000 + Math.random() * 9000);
      ticketData.ticketNumber = `TKT-${datePart}-${randomPart}`;
    }

    const parseAttachmentFallback = (ticket: any): any => {
      if (ticket && !ticket.attachmentUrl && ticket.description) {
        const match = ticket.description.match(/\[Attachment:\s*([^\]]+)\]/);
        if (match) {
          ticket.attachmentUrl = match[1].trim();
          ticket.description = ticket.description.replace(/\[Attachment:\s*([^\]]+)\]/, '').trim();
        }
      }
      return ticket;
    };

    const recordId = ticketData.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'st_' + Date.now());
    const now = new Date().toISOString();
    const offlineTicket: SupportTicket = {
      ...ticketData,
      id: recordId,
      status: ticketData.status || 'Open',
      raisedAt: ticketData.raisedAt || now,
      posts: [],
    } as any as SupportTicket;

    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'support_tickets', action: 'INSERT', payload: offlineTicket });
      const cached = (await offlineDb.getCache('support_tickets')) || [];
      await offlineDb.setCache('support_tickets', [offlineTicket, ...cached.filter((t: any) => t.id !== recordId)]);
      return offlineTicket;
    }

    // Auto assignment logic for Software related issues
    const isSoftwareIssue = ticketData.category === 'Software Developer' || 
                            (ticketData.category && ticketData.category.toLowerCase().includes('software')) ||
                            (ticketData.title && ticketData.title.toLowerCase().includes('software')) ||
                            (ticketData.description && ticketData.description.toLowerCase().includes('software'));

    if (isSoftwareIssue && !ticketData.assignedToId) {
      try {
        // Query users with developer role_id or role
        const { data: devUsers } = await supabase
          .from('users')
          .select('id, name')
          .or('role.eq.developer,role_id.eq.developer');
        
        if (devUsers && devUsers.length > 0) {
          // Assign to the first developer
          ticketData.assignedToId = devUsers[0].id;
          ticketData.assignedToName = devUsers[0].name;
          ticketData.status = 'In Progress'; // Set to In Progress since it is assigned
        } else {
          // No developer found, assign to admin directly
          const { data: adminUsers } = await supabase
            .from('users')
            .select('id, name')
            .or('role.eq.admin,role_id.eq.admin,role.eq.super_admin,role_id.eq.super_admin');
          
          if (adminUsers && adminUsers.length > 0) {
            ticketData.assignedToId = adminUsers[0].id;
            ticketData.assignedToName = adminUsers[0].name;
            ticketData.status = 'In Progress';
          }
        }
      } catch (err) {
        console.error('[Support] Auto-assignment failed:', err);
      }
    }

    // If an attachment was provided with a File object, upload it to the support attachments bucket
    const attachment: any = (ticketData as any).attachment;
    if (attachment && attachment.file instanceof File) {
      try {
        const { path, url } = await api.uploadDocument(attachment.file as File, SUPPORT_ATTACHMENTS_BUCKET);
        // Map the public URL/path to attachmentUrl and clean up attachment so we don't insert a non-existent column
        ticketData.attachmentUrl = url || path;
        delete (ticketData as any).attachment;
      } catch (uploadErr) {
        console.error('Failed to upload support ticket attachment:', uploadErr);
        delete (ticketData as any).attachment;
      }
    } else {
      delete (ticketData as any).attachment;
    }

    let insertData: any;
    try {
      const payloadToInsert = toSnakeCase({ ...offlineTicket, ...ticketData, id: recordId });
      delete (payloadToInsert as any).posts;
      const { data, error } = await supabase.from('support_tickets').insert(payloadToInsert).select('*, posts:ticket_posts(*, comments:ticket_comments(*))').single();
      if (error) throw error;
      insertData = data;
    } catch (insertErr: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(insertErr?.message || insertErr))) {
        await offlineDb.addToOutbox({ table_name: 'support_tickets', action: 'INSERT', payload: offlineTicket });
        const cached = (await offlineDb.getCache('support_tickets')) || [];
        await offlineDb.setCache('support_tickets', [offlineTicket, ...cached.filter((t: any) => t.id !== recordId)]);
        return offlineTicket;
      }
      // Check if it's a PGRST204 column missing error for attachment_url
      if (insertErr.code === 'PGRST204' || (insertErr.message && insertErr.message.includes('attachment_url'))) {
        console.warn('Database schema does not have attachment_url column. Falling back to appending to description.');
        const fallbackTicketData = { ...offlineTicket, ...ticketData };
        if (fallbackTicketData.attachmentUrl) {
          fallbackTicketData.description = `${fallbackTicketData.description}\n\n[Attachment: ${fallbackTicketData.attachmentUrl}]`;
          delete fallbackTicketData.attachmentUrl;
        }
        const payloadToInsert = toSnakeCase({ ...fallbackTicketData, id: recordId });
        delete (payloadToInsert as any).posts;
        const { data, error } = await supabase.from('support_tickets').insert(payloadToInsert).select('*, posts:ticket_posts(*, comments:ticket_comments(*))').single();
        if (error) throw error;
        insertData = data;
      } else {
        throw insertErr;
      }
    }

    // Trigger notification
    dispatchNotificationFromRules('support_ticket', {
        actorName: ticketData.raisedByName || 'A user',
        actionText: 'has raised a new support ticket',
        locString: `: ${ticketData.title}`,
        actor: { id: ticketData.raisedById || '', name: ticketData.raisedByName || 'User', role: 'staff' },
        severity: 'High',
        title: `Support Ticket: #${ticketData.ticketNumber}`
    });

    if (ticketData.assignedToId && insertData) {
      try {
        const notificationMsg = `${ticketData.raisedByName || 'A user'} raised a ticket and assigned it to you: ${ticketData.title}`;
        await supabase.from('notifications').insert({
          user_id: ticketData.assignedToId,
          message: notificationMsg,
          type: 'task_assigned',
          link_to: `/support/ticket/${insertData.id || insertData.Id}`,
          severity: 'High',
          metadata: {
            ticketId: insertData.id || insertData.Id,
            ticketNumber: ticketData.ticketNumber,
            employeeName: ticketData.raisedByName,
            employeeId: ticketData.raisedById
          }
        });

        // Trigger push via Edge Function
        supabase.functions.invoke('send-notification', {
          body: {
            userIds: [ticketData.assignedToId],
            title: `Support Ticket Assigned: #${ticketData.ticketNumber}`,
            message: notificationMsg,
            data: {
              link: `/support/ticket/${insertData.id || insertData.Id}`,
              ticketId: insertData.id || insertData.Id
            }
          }
        }).catch(err => console.warn('Failed to send assignee FCM push:', err));
      } catch (err) {
        console.warn('Failed to create assignee notification:', err);
      }
    }

    const formatted = parseAttachmentFallback(toCamelCase(insertData));
    const cached = (await offlineDb.getCache('support_tickets')) || [];
    await offlineDb.setCache('support_tickets', [formatted, ...cached.filter((t: any) => t.id !== recordId)]);
    return formatted;
  },
  updateSupportTicket: async (id: string, updates: Partial<SupportTicket>): Promise<SupportTicket> => {
    const parseAttachmentFallback = (ticket: any): any => {
      if (ticket && !ticket.attachmentUrl && ticket.description) {
        const match = ticket.description.match(/\[Attachment:\s*([^\]]+)\]/);
        if (match) {
          ticket.attachmentUrl = match[1].trim();
          ticket.description = ticket.description.replace(/\[Attachment:\s*([^\]]+)\]/, '').trim();
        }
      }
      return ticket;
    };

    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'support_tickets', action: 'UPDATE', payload: { id, ...updates } });
      const cached = (await offlineDb.getCache('support_tickets')) || [];
      const updated = cached.map((t: any) => t.id === id ? { ...t, ...updates } : t);
      await offlineDb.setCache('support_tickets', updated);
      return { id, ...updates } as any as SupportTicket;
    }

    // Handle attachment upload when updating a ticket
    const attachment: any = (updates as any).attachment;
    if (attachment && attachment.file instanceof File) {
      try {
        const { path, url } = await api.uploadDocument(attachment.file as File, SUPPORT_ATTACHMENTS_BUCKET);
        updates.attachmentUrl = url || path;
        delete (updates as any).attachment;
      } catch (uploadErr) {
        console.error('Failed to upload updated support ticket attachment:', uploadErr);
        delete (updates as any).attachment;
      }
    } else {
      delete (updates as any).attachment;
    }

    let updatedData: any;
    try {
      const payloadToUpdate = toSnakeCase(updates);
      delete (payloadToUpdate as any).posts;
      const { data, error } = await supabase.from('support_tickets').update(payloadToUpdate).eq('id', id).select('*, posts:ticket_posts(*, comments:ticket_comments(*))').single();
      if (error) throw error;
      updatedData = data;
    } catch (updateErr: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(updateErr?.message || updateErr))) {
        await offlineDb.addToOutbox({ table_name: 'support_tickets', action: 'UPDATE', payload: { id, ...updates } });
        const cached = (await offlineDb.getCache('support_tickets')) || [];
        const updated = cached.map((t: any) => t.id === id ? { ...t, ...updates } : t);
        await offlineDb.setCache('support_tickets', updated);
        return { id, ...updates } as any as SupportTicket;
      }
      if (updateErr.code === 'PGRST204' || (updateErr.message && updateErr.message.includes('attachment_url'))) {
        console.warn('Database schema does not have attachment_url column. Falling back to appending to description on update.');
        const fallbackUpdates = { ...updates };
        if (fallbackUpdates.attachmentUrl) {
          let description = fallbackUpdates.description;
          if (!description) {
            const currentTicket = await api.getSupportTicketById(id);
            description = currentTicket?.description || '';
          }
          fallbackUpdates.description = `${description}\n\n[Attachment: ${fallbackUpdates.attachmentUrl}]`;
          delete fallbackUpdates.attachmentUrl;
        }
        const payloadToUpdate = toSnakeCase(fallbackUpdates);
        delete (payloadToUpdate as any).posts;
        const { data, error } = await supabase.from('support_tickets').update(payloadToUpdate).eq('id', id).select('*, posts:ticket_posts(*, comments:ticket_comments(*))').single();
        if (error) throw error;
        updatedData = data;
      } else {
        throw updateErr;
      }
    }

    const formatted = parseAttachmentFallback(toCamelCase(updatedData));
    const cached = (await offlineDb.getCache('support_tickets')) || [];
    await offlineDb.setCache('support_tickets', cached.map((t: any) => t.id === id ? { ...t, ...formatted } : t));
    return formatted;
  },
  deleteSupportTicket: async (id: string): Promise<void> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'support_tickets', action: 'DELETE', payload: { id } });
      const cached = (await offlineDb.getCache('support_tickets')) || [];
      await offlineDb.setCache('support_tickets', cached.filter((t: any) => t.id !== id));
      return;
    }

    try {
      const { error } = await supabase.from('support_tickets').delete().eq('id', id);
      if (error) throw error;
      const cached = (await offlineDb.getCache('support_tickets')) || [];
      await offlineDb.setCache('support_tickets', cached.filter((t: any) => t.id !== id));
    } catch (err: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(err?.message || err))) {
        await offlineDb.addToOutbox({ table_name: 'support_tickets', action: 'DELETE', payload: { id } });
        const cached = (await offlineDb.getCache('support_tickets')) || [];
        await offlineDb.setCache('support_tickets', cached.filter((t: any) => t.id !== id));
        return;
      }
      throw err;
    }
  },
  addTicketPost: async (ticketId: string, postData: Partial<TicketPost>): Promise<TicketPost> => {
    const status = await Network.getStatus();
    const recordId = postData.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'post_' + Date.now());
    const now = new Date().toISOString();
    const offlinePost: TicketPost = {
      ...postData,
      id: recordId,
      ticketId,
      createdAt: postData.createdAt || now,
      likes: postData.likes || [],
      comments: [],
    } as TicketPost;

    if (!status.connected) {
      await offlineDb.addToOutbox({
        table_name: 'ticket_posts',
        action: 'INSERT',
        payload: {
          id: recordId,
          ticketId,
          authorId: postData.authorId,
          authorName: postData.authorName,
          authorRole: postData.authorRole,
          content: postData.content,
          likes: postData.likes || [],
          createdAt: offlinePost.createdAt,
        },
        dependsOn: ticketId,
      });

      const cached = (await offlineDb.getCache('support_tickets')) || [];
      const updated = cached.map((t: any) => t.id === ticketId ? { ...t, posts: [...(t.posts || []).filter((p: any) => p.id !== recordId), offlinePost] } : t);
      await offlineDb.setCache('support_tickets', updated);
      return offlinePost;
    }

    try {
      const payloadToInsert = toSnakeCase({ ...offlinePost, id: recordId, ticketId });
      delete (payloadToInsert as any).comments;
      const { data, error } = await supabase.from('ticket_posts').insert(payloadToInsert).select('*, comments:ticket_comments(*)').single();
      if (error) throw error;

      // Trigger notification
      dispatchNotificationFromRules('support_response', {
        actorName: postData.authorName || 'Staff',
        actionText: 'has responded to a support ticket',
        locString: '',
        actor: { id: postData.authorId || '', name: postData.authorName || 'Staff', role: postData.authorRole || 'hr' },
        severity: 'High',
        title: `Ticket Response: #${ticketId}`
      });

      const formatted = toCamelCase(data);
      const cached = (await offlineDb.getCache('support_tickets')) || [];
      const updated = cached.map((t: any) => t.id === ticketId ? { ...t, posts: [...(t.posts || []).filter((p: any) => p.id !== recordId), formatted] } : t);
      await offlineDb.setCache('support_tickets', updated);
      return formatted;
    } catch (err: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(err?.message || err))) {
        await offlineDb.addToOutbox({
          table_name: 'ticket_posts',
          action: 'INSERT',
          payload: {
            id: recordId,
            ticketId,
            authorId: postData.authorId,
            authorName: postData.authorName,
            authorRole: postData.authorRole,
            content: postData.content,
            likes: postData.likes || [],
            createdAt: offlinePost.createdAt,
          },
          dependsOn: ticketId,
        });

        const cached = (await offlineDb.getCache('support_tickets')) || [];
        const updated = cached.map((t: any) => t.id === ticketId ? { ...t, posts: [...(t.posts || []).filter((p: any) => p.id !== recordId), offlinePost] } : t);
        await offlineDb.setCache('support_tickets', updated);
        return offlinePost;
      }
      throw err;
    }
  },
  togglePostLike: async (postId: string, userId: string): Promise<void> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({
        table_name: 'ticket_posts',
        action: 'UPDATE',
        payload: { id: postId, _toggleLikeUser: userId },
      });
      return;
    }
    try {
      const { data, error } = await supabase.from('ticket_posts').select('likes').eq('id', postId).single();
      if (error) throw error;
      const likes = (data.likes as string[]) || [];
      const newLikes = likes.includes(userId) ? likes.filter(id => id !== userId) : [...likes, userId];
      const { error: updateError } = await supabase.from('ticket_posts').update({ likes: newLikes }).eq('id', postId);
      if (updateError) throw updateError;
    } catch (err: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(err?.message || err))) {
        await offlineDb.addToOutbox({
          table_name: 'ticket_posts',
          action: 'UPDATE',
          payload: { id: postId, _toggleLikeUser: userId },
        });
        return;
      }
      throw err;
    }
  },
  addPostComment: async (postId: string, commentData: Partial<TicketComment>): Promise<TicketComment> => {
    const status = await Network.getStatus();
    const recordId = commentData.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'comm_' + Date.now());
    const now = new Date().toISOString();
    const offlineComment: TicketComment = {
      ...commentData,
      id: recordId,
      postId,
      createdAt: commentData.createdAt || now,
    } as TicketComment;

    if (!status.connected) {
      await offlineDb.addToOutbox({
        table_name: 'ticket_comments',
        action: 'INSERT',
        payload: {
          id: recordId,
          postId,
          authorId: commentData.authorId,
          authorName: commentData.authorName,
          content: commentData.content,
          createdAt: offlineComment.createdAt,
        },
        dependsOn: postId,
      });

      const cached = (await offlineDb.getCache('support_tickets')) || [];
      const updated = cached.map((t: any) => ({
        ...t,
        posts: (t.posts || []).map((p: any) => p.id === postId ? { ...p, comments: [...(p.comments || []).filter((c: any) => c.id !== recordId), offlineComment] } : p),
      }));
      await offlineDb.setCache('support_tickets', updated);
      return offlineComment;
    }

    try {
      const { data, error } = await supabase.from('ticket_comments').insert(toSnakeCase({ ...offlineComment, id: recordId, postId })).select().single();
      if (error) throw error;
      const formatted = toCamelCase(data);

      const cached = (await offlineDb.getCache('support_tickets')) || [];
      const updated = cached.map((t: any) => ({
        ...t,
        posts: (t.posts || []).map((p: any) => p.id === postId ? { ...p, comments: [...(p.comments || []).filter((c: any) => c.id !== recordId), formatted] } : p),
      }));
      await offlineDb.setCache('support_tickets', updated);
      return formatted;
    } catch (err: any) {
      if (/network|failed to fetch|offline|timeout/i.test(String(err?.message || err))) {
        await offlineDb.addToOutbox({
          table_name: 'ticket_comments',
          action: 'INSERT',
          payload: {
            id: recordId,
            postId,
            authorId: commentData.authorId,
            authorName: commentData.authorName,
            content: commentData.content,
            createdAt: offlineComment.createdAt,
          },
          dependsOn: postId,
        });

        const cached = (await offlineDb.getCache('support_tickets')) || [];
        const updated = cached.map((t: any) => ({
          ...t,
          posts: (t.posts || []).map((p: any) => p.id === postId ? { ...p, comments: [...(p.comments || []).filter((c: any) => c.id !== recordId), offlineComment] } : p),
        }));
        await offlineDb.setCache('support_tickets', updated);
        return offlineComment;
      }
      throw err;
    }
  },
  getVerificationCostBreakdown: async (startDate: string, endDate: string): Promise<SubmissionCostBreakdown[]> => {
    const { data, error } = await supabase.from('onboarding_submissions').select('id, employee_id, personal, enrollment_date, verification_usage').gte('enrollment_date', startDate).lte('enrollment_date', endDate);
    if (error) throw error;

    return (data || []).map(sub => {
      const camelSub = toCamelCase(sub);
      return {
        id: camelSub.id,
        employeeId: camelSub.personal.employeeId,
        employeeName: `${getFullName(camelSub.personal)}`,
        enrollmentDate: camelSub.enrollmentDate,
        totalCost: 0, // Will be calculated on the frontend
        breakdown: camelSub.verificationUsage || [],
      }
    });
  },

    // PDF generation service removed in favor of @react-pdf/renderer
    // deleteOnboardingData: async (id: string): Promise<void> => {

  /**
   * Batch resolve addresses for a list of coordinates.
   * Checks Supabase 'location_cache' first, then fetches from Nominatim for missing ones,
   * and caches the results.
   */
  batchResolveAddresses: async (coords: { lat: number; lon: number }[]): Promise<Record<string, string>> => {
    if (coords.length === 0) return {};

    // Normalize coordinates to 6 decimal places for consistent key generation
    const normalizeCoord = (n: number) => parseFloat(n.toFixed(6));

    const uniqueCoords = Array.from(new Set(coords.map(c => `${normalizeCoord(c.lat)},${normalizeCoord(c.lon)}`)))
      .map(s => {
        const [lat, lon] = s.split(',').map(Number);
        return { lat, lon };
      });

    const resultMap: Record<string, string> = {};
    const missingCoords: { lat: number; lon: number }[] = [];

    // 1. Check Cache in Supabase
    // Fetch cache entries that match any of the latitudes (approximate filter)
    const lats = uniqueCoords.map(c => c.lat);
    const { data: cachedData, error } = await supabase
      .from('location_cache')
      .select('*')
      .in('latitude', lats);

    if (!error && cachedData) {
      cachedData.forEach((row: any) => {
        // Normalize database values for comparison
        const dbLat = normalizeCoord(parseFloat(row.latitude));
        const dbLon = normalizeCoord(parseFloat(row.longitude));
        const key = `${dbLat},${dbLon}`;

        // Verify exact match including longitude
        if (uniqueCoords.some(c => normalizeCoord(c.lat) === dbLat && normalizeCoord(c.lon) === dbLon)) {
          resultMap[key] = row.address;
        }
      });
    }

    // 2. Identify Missing
    uniqueCoords.forEach(c => {
      const key = `${normalizeCoord(c.lat)},${normalizeCoord(c.lon)}`;
      if (!resultMap[key]) {
        missingCoords.push(c);
      }
    });

    console.log('Geocoding API: Found', Object.keys(resultMap).length, 'cached,', missingCoords.length, 'missing');

    // 3. Fetch Missing from Nominatim & Cache
    // We must rate limit this to avoid banning. 1 request per second is safe.
    for (const coord of missingCoords) {
      try {
        const address = await import('../utils/locationUtils').then(m => m.reverseGeocode(coord.lat, coord.lon));

        const key = `${normalizeCoord(coord.lat)},${normalizeCoord(coord.lon)}`;
        resultMap[key] = address;

        // Insert into Cache
        await supabase.from('location_cache').insert({
          latitude: normalizeCoord(coord.lat),
          longitude: normalizeCoord(coord.lon),
          address: address
        });

        console.log('Geocoding API: Fetched and cached', key, '->', address);

        // Delay to respect API rate limits
        await new Promise(r => setTimeout(r, 1000));
      } catch (e) {
        console.error(`Failed to resolve address for ${coord.lat},${coord.lon}`, e);
        const key = `${normalizeCoord(coord.lat)},${normalizeCoord(coord.lon)}`;
        resultMap[key] = `${coord.lat.toFixed(4)}, ${coord.lon.toFixed(4)}`;
      }
    }

    return resultMap;
  },

  /**
   * Send a security alert notification to the user's reporting manager about
   * developer mode, location spoofing, or other security violations.
   */
  sendSecurityAlert: async (userId: string, userName: string, violationType: 'developer_mode' | 'location_spoofing', deviceInfo?: string): Promise<void> => {
    // Get the user's reporting manager
    const { data: userData, error: userError } = await supabase
      .from('users')
      .select('reporting_manager_id')
      .eq('id', userId)
      .single();

    if (userError || !userData?.reporting_manager_id) {
      console.warn('Could not find reporting manager for security alert');
      return;
    }

    const violationMessage = violationType === 'developer_mode'
      ? 'attempted to access the application with Developer Mode enabled'
      : 'attempted to access the application with Location Spoofing detected';

    const deviceText = deviceInfo ? ` using device: ${deviceInfo}` : '';

    await api.createNotification({
      userId: userData.reporting_manager_id,
      title: '🔒 Security Alert',
      message: `${userName} ${violationMessage}${deviceText}. Access was blocked for security reasons.`,
      type: 'security',
      link: `/user-management`,
      metadata: {
        employeeName: userName,
        violationType,
        deviceInfo
      }
    });
  },

  /**
   * Send a device change alert notification to the user's reporting manager.
   */
  sendDeviceChangeAlert: async (userId: string, userName: string, oldDevice: string, newDevice: string): Promise<void> => {
    // Get the user's reporting manager
    const { data: userData, error: userError } = await supabase
      .from('users')
      .select('name, reporting_manager_id')
      .eq('id', userId)
      .single();

    if (userError || !userData?.reporting_manager_id) {
      console.warn('Could not find reporting manager for device change alert');
      return;
    }

    const name = userName || userData.name || 'An employee';

    await api.createNotification({
      userId: userData.reporting_manager_id,
      title: '📱 Device Change Detected',
      message: `${name} logged in from a new device. Previous device: ${oldDevice}, New device: ${newDevice}`,
      type: 'info',
      link: `/user-management`,
      metadata: {
        employeeName: name,
        oldDevice,
        newDevice
      }
    });
  },
  getBiometricDevices: async (): Promise<BiometricDevice[]> => {
    let sbDevices: BiometricDevice[] = [];
    try {
      const { data, error } = await supabase
        .from('biometric_devices')
        .select('*, organization:organizations(short_name)')
        .order('name');
      if (!error && data) {
        sbDevices = (data || []).map(toCamelCase);
      }
    } catch (_) {}

    // Query live devices via eSSL proxy to enrich statuses and include any missing devices
    try {
      const res = await apiFetch('/api/mssql-devices');
      if (res.ok) {
        const json = await res.json();
        const mssqlList = Array.isArray(json?.devices) ? json.devices : (Array.isArray(json) ? json : []);
        if (mssqlList.length > 0) {
          const sbSnMap = new Map<string, BiometricDevice>();
          sbDevices.forEach(d => {
            if (d.sn) sbSnMap.set(d.sn.toLowerCase().trim(), d);
          });

          const missingToUpsert: any[] = [];

          mssqlList.forEach((d: any) => {
            const rawSn = (d.serialNo || d.sn || '').trim();
            if (!rawSn) return;
            const snKey = rawSn.toLowerCase();
            const existing = sbSnMap.get(snKey);

            let lastSeen = existing?.lastSeen || null;
            if (d.lastPing && !String(d.lastPing).startsWith('1900')) {
              try { lastSeen = new Date(d.lastPing).toISOString(); } catch (_) {}
            }

            if (existing) {
              // Reconcile live status and last ping timestamp from eSSL
              existing.status = d.status === 'online' ? 'online' : 'offline';
              if (lastSeen) existing.lastSeen = lastSeen;
            } else {
              // Discovered device in MSSQL missing in Supabase - add to UI and auto-upsert
              const nowIso = new Date().toISOString();
              const newDev: BiometricDevice = {
                id: d.deviceId ? `essl-${d.deviceId}` : `dev-${rawSn}`,
                sn: rawSn,
                name: d.deviceName || d.name || 'eSSL Device',
                status: d.status === 'online' ? 'online' : 'offline',
                locationName: d.location || d.locationName || d.deviceName || '',
                lastSeen: lastSeen,
                createdAt: nowIso,
                updatedAt: nowIso,
              };
              sbDevices.push(newDev);
              sbSnMap.set(snKey, newDev);

              missingToUpsert.push({
                sn: rawSn.toLowerCase(),
                name: d.deviceName || d.name,
                location_name: d.location || d.deviceName,
                status: d.status === 'online' ? 'online' : 'offline',
                last_seen: lastSeen,
                updated_at: nowIso,
              });
            }
          });

          if (missingToUpsert.length > 0) {
            try {
              supabase
                .from('biometric_devices')
                .upsert(missingToUpsert, { onConflict: 'sn' })
                .then(() => {}, () => {});
            } catch (_) {}
          }
        }
      }
    } catch (_) {}

    return sbDevices;
  },

  getDeviceUsersAndPunches: async (serialNo?: string, deviceName?: string) => {
    try {
      let query = supabase
        .from('biometric_device_logs')
        .select('emp_code,log_date,device_name,serial_no,direction,verify_mode');

      if (serialNo) {
        query = query.in('serial_no', [serialNo, serialNo.toUpperCase(), serialNo.toLowerCase()]);
      } else if (deviceName) {
        query = query.ilike('device_name', `%${deviceName}%`);
      }

      const { data: logs, error } = await query.order('log_date', { ascending: false }).limit(300);
      if (error || !logs || logs.length === 0) {
        return { users: [], punches: [], totalUniqueUsers: 0, totalPunches: 0 };
      }

      const empCodes = [...new Set(logs.map(l => l.emp_code).filter(Boolean))];
      const empMap: Record<string, { name: string; dept: string; desig: string }> = {};

      if (empCodes.length > 0) {
        const { data: cacheData } = await supabase
          .from('attendance_cache')
          .select('emp_code,emp_name,department,designation')
          .in('emp_code', empCodes.slice(0, 100));

        if (cacheData && Array.isArray(cacheData)) {
          cacheData.forEach(c => {
            if (c.emp_code && !empMap[c.emp_code]) {
              empMap[c.emp_code] = {
                name: c.emp_name || `Staff (${c.emp_code})`,
                dept: c.department || '',
                desig: c.designation || 'Staff',
              };
            }
          });
        }
      }

      const users = empCodes.map(code => {
        const userLogs = logs.filter(l => l.emp_code === code);
        const latest = userLogs[0];
        const info = empMap[code] || { name: '', dept: '', desig: '' };
        return {
          empCode: code,
          empName: info.name || `Staff (${code})`,
          designation: info.desig || 'Staff',
          department: info.dept || deviceName || '',
          totalPunches: userLogs.length,
          lastPunch: latest?.log_date || null,
          lastDirection: latest?.direction || null,
        };
      });

      const punches = logs.slice(0, 100).map(l => ({
        empCode: l.emp_code,
        empName: empMap[l.emp_code]?.name || `Staff (${l.emp_code})`,
        designation: empMap[l.emp_code]?.desig || '',
        logDate: l.log_date,
        direction: l.direction || '',
        verifyMode: l.verify_mode || 'Face',
      }));

      return {
        users,
        punches,
        totalUniqueUsers: users.length,
        totalPunches: logs.length,
      };
    } catch (err: any) {
      console.error('[getDeviceUsersAndPunches] Error:', err);
      return { users: [], punches: [], totalUniqueUsers: 0, totalPunches: 0 };
    }
  },
  getBiometricDeviceLogs: async (params: {
    startDate?: string;
    endDate?: string;
    date?: string;
    month?: number;
    year?: number;
    fromDay?: number;
    toDay?: number;
    empCode?: string;
    device?: string;
    verifyMode?: string;
    raw?: boolean;
  }) => {
    const query = new URLSearchParams();
    if (params.startDate) query.set('startDate', params.startDate);
    if (params.endDate) query.set('endDate', params.endDate);
    if (params.date) query.set('date', params.date);
    if (params.month) query.set('month', String(params.month));
    if (params.year) query.set('year', String(params.year));
    if (params.fromDay) query.set('fromDay', String(params.fromDay));
    if (params.toDay) query.set('toDay', String(params.toDay));
    if (params.empCode) query.set('empCode', params.empCode);
    if (params.device) query.set('device', params.device);
    if (params.verifyMode) query.set('verifyMode', params.verifyMode);
    if (params.raw) query.set('raw', 'true');

    try {
      const res = await fetch(`/api/mssql-device-logs?${query.toString()}`);
      if (res.ok) {
        const json = await res.json();
        if (json && Array.isArray(json.punches)) {
          return json.punches;
        }
      }
    } catch (_) {}

    try {
      let sbQuery = supabase.from('biometric_device_logs').select('*');
      if (params.startDate) sbQuery = sbQuery.gte('log_date', `${params.startDate}T00:00:00.000Z`);
      if (params.endDate) sbQuery = sbQuery.lte('log_date', `${params.endDate}T23:59:59.999Z`);
      if (params.empCode) sbQuery = sbQuery.eq('emp_code', params.empCode);
      const { data, error } = await sbQuery.order('log_date', { ascending: false }).limit(500);
      if (!error && data && data.length > 0) {
        return data.map((d: any, idx: number) => ({
          id: d.id || `sb-${idx}`,
          downloadDate: d.download_date || d.log_date,
          userId: d.emp_code,
          logDate: d.log_date,
          deviceName: d.device_name || 'Biometric Device',
          serialNo: d.serial_no || '',
          attState: d.direction ? (d.direction.toLowerCase() === 'in' ? 'Check In' : 'Check Out') : '',
          verifyMode: d.verify_mode || 'VS_FACE',
          gps: '',
          attPhoto: 'View'
        }));
      }
    } catch (_) {}

    return [];
  },

  // ── Processed Attendance (computed from biometric_device_logs via 7-Rule Engine) ──

  /** Upsert an array of processed attendance records into public.processed_attendance */
  saveProcessedAttendance: async (
    records: Array<{
      empCode: string;
      empName?: string;
      department?: string;
      designation?: string;
      attendanceDate: string;
      inTime: string | null;
      outTime: string | null;
      grossMins: number;
      netMins: number;
      otMins: number;
      lateMinutes: number;
      earlyExitMins: number;
      workingHours?: string;
      status: string;
      statusCode?: string;
      shiftId: string | null;
      shiftName: string;
      shiftType?: string;
      totalDuties?: number;
      shiftCompleted?: boolean;
      isWeeklyOff?: boolean;
      isNightShift?: boolean;
      isNextDayOut?: boolean;
      ruleApplied?: string;
      rawPunchCount?: number;
      remarks?: string;
      siteId: string | null;
      source: string;
    }>
  ): Promise<{ inserted: number; error: string | null }> => {
    if (!records.length) return { inserted: 0, error: null };

    const rows = records.map(r => ({
      emp_code:        r.empCode,
      emp_name:        r.empName || null,
      department:      r.department || null,
      designation:     r.designation || null,
      attendance_date: r.attendanceDate,
      in_time:         r.inTime,
      out_time:        r.outTime,
      gross_mins:      r.grossMins,
      net_mins:        r.netMins,
      ot_mins:         r.otMins,
      late_minutes:    r.lateMinutes,
      early_exit_mins: r.earlyExitMins,
      working_hours:   r.workingHours || null,
      status:          r.status,
      status_code:     r.statusCode || (r.status === 'P' ? 'P' : r.status),
      shift_id:        r.shiftId,
      shift_name:      r.shiftName,
      shift_type:      r.shiftType || 'single',
      total_duties:    r.totalDuties ?? 1.0,
      shift_completed: r.shiftCompleted ?? false,
      is_weekly_off:   r.isWeeklyOff ?? false,
      is_night_shift:  r.isNightShift ?? false,
      is_next_day_out: r.isNextDayOut ?? false,
      rule_applied:    r.ruleApplied || null,
      raw_punch_count: r.rawPunchCount ?? 0,
      remarks:         r.remarks || null,
      site_id:         r.siteId,
      source:          r.source,
      processed_at:    new Date().toISOString(),
    }));

    const { error } = await supabase
      .from('processed_attendance')
      .upsert(rows, { onConflict: 'emp_code,attendance_date' });

    if (error) {
      console.error('[saveProcessedAttendance] Error:', error.message);
      return { inserted: 0, error: error.message };
    }
    return { inserted: rows.length, error: null };
  },

  /** Fetch processed attendance records for a given employee + date range */
  getProcessedAttendance: async (params: {
    empCode?: string;
    fromDate: string;   // 'YYYY-MM-DD'
    toDate: string;     // 'YYYY-MM-DD'
    siteId?: string;
    status?: string;
  }): Promise<Array<{
    empCode: string;
    empName?: string;
    department?: string;
    designation?: string;
    attendanceDate: string;
    inTime: string | null;
    outTime: string | null;
    grossMins: number;
    netMins: number;
    otMins: number;
    lateMinutes: number;
    earlyExitMins: number;
    workingHours?: string;
    status: string;
    statusCode?: string;
    shiftId: string | null;
    shiftName: string;
    shiftType?: string;
    totalDuties?: number;
    shiftCompleted?: boolean;
    isWeeklyOff?: boolean;
    isNightShift?: boolean;
    isNextDayOut?: boolean;
    ruleApplied?: string;
    rawPunchCount?: number;
    remarks?: string;
    siteId: string | null;
    source: string;
    processedAt: string;
  }>> => {
    let q = supabase
      .from('processed_attendance')
      .select('*')
      .gte('attendance_date', params.fromDate)
      .lte('attendance_date', params.toDate)
      .order('attendance_date', { ascending: false });

    if (params.empCode) q = q.eq('emp_code', params.empCode);
    if (params.siteId)  q = q.eq('site_id', params.siteId);
    if (params.status)  q = q.eq('status', params.status);

    const { data, error } = await q.limit(5000);
    if (error) {
      console.error('[getProcessedAttendance] Error:', error.message);
      return [];
    }

    return (data || []).map((d: any) => ({
      empCode:        d.emp_code,
      empName:        d.emp_name,
      department:     d.department,
      designation:    d.designation,
      attendanceDate: d.attendance_date,
      inTime:         d.in_time,
      outTime:        d.out_time,
      grossMins:      d.gross_mins ?? 0,
      netMins:        d.net_mins ?? 0,
      otMins:         d.ot_mins ?? 0,
      lateMinutes:    d.late_minutes ?? 0,
      earlyExitMins:  d.early_exit_mins ?? 0,
      workingHours:   d.working_hours,
      status:         d.status,
      statusCode:     d.status_code,
      shiftId:        d.shift_id,
      shiftName:      d.shift_name ?? '',
      shiftType:      d.shift_type ?? 'single',
      totalDuties:    d.total_duties != null ? Number(d.total_duties) : 1.0,
      shiftCompleted: d.shift_completed ?? false,
      isWeeklyOff:    d.is_weekly_off ?? false,
      isNightShift:   d.is_night_shift ?? false,
      isNextDayOut:   d.is_next_day_out ?? false,
      ruleApplied:    d.rule_applied,
      rawPunchCount:  d.raw_punch_count ?? 0,
      remarks:        d.remarks,
      siteId:         d.site_id,
      source:         d.source ?? 'device_log',
      processedAt:    d.processed_at ?? d.created_at,
    }));
  },

  /** Trigger native Supabase 7-Rule Attendance Processing RPC */
  runAttendanceEngine: async (params: {
    fromDate: string;   // 'YYYY-MM-DD'
    toDate: string;     // 'YYYY-MM-DD'
    empCode?: string;
  }): Promise<{ success: boolean; data?: any; error?: string }> => {
    try {
      const { data, error } = await supabase.rpc('process_daily_attendance', {
        p_from_date: params.fromDate,
        p_to_date:   params.toDate,
        p_emp_code:  params.empCode || null,
      });
      if (error) throw error;
      return { success: true, data };
    } catch (err: any) {
      console.warn('[runAttendanceEngine] RPC failed or not installed, falling back to local processor:', err.message);
      return { success: false, error: err.message };
    }
  },

  addBiometricDevice: async (device: Partial<BiometricDevice> & { direction?: string; connectionType?: string; ipAddress?: string; deviceType?: string }): Promise<BiometricDevice> => {
    const dataToInsert = { ...device };
    if (dataToInsert.sn) dataToInsert.sn = dataToInsert.sn.trim();

    // 1. Dual-sync with eSSL MSSQL Proxy
    try {
      apiFetch('/api/mssql?action=essl-add-device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceName: device.name,
          serialNumber: device.sn,
          location: device.locationName,
          deviceDirection: device.direction || 'all',
          connectionType: device.connectionType || 'Cloud',
          ipAddress: device.ipAddress || '',
          deviceType: device.deviceType || 'eSSL AiFace-Mars',
        }),
      }).catch(() => {});
    } catch (_) {}

    // 2. Persist in Supabase biometric_devices
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'biometric_devices', action: 'INSERT', payload: device });
      return { ...device, id: `bio_offline_${Date.now()}` } as BiometricDevice;
    }

    try {
      const { data, error } = await supabase.from('biometric_devices').insert(toSnakeCase({
        sn: dataToInsert.sn?.toLowerCase(),
        name: dataToInsert.name,
        organizationId: dataToInsert.organizationId || null,
        locationName: dataToInsert.locationName || null,
        status: dataToInsert.status || 'online',
        ipAddress: dataToInsert.ipAddress || null,
      })).select().single();
      if (!error && data) {
        return toCamelCase(data);
      }
    } catch (err: any) {
      console.warn('[addBiometricDevice] Supabase insert note:', err.message);
    }

    return {
      id: `dev-${Date.now()}`,
      ...device,
    } as BiometricDevice;
  },

  deleteBiometricDevice: async (id: string, sn?: string): Promise<void> => {
    // 1. Remove from eSSL MSSQL Proxy
    try {
      apiFetch('/api/mssql?action=essl-delete-device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: id, serialNumber: sn }),
      }).catch(() => {});
    } catch (_) {}

    // 2. Remove from Supabase
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'biometric_devices', action: 'DELETE', payload: { id } });
      return;
    }
    try {
      await supabase.from('biometric_devices').delete().eq('id', id);
    } catch (_) {}
  },

  updateBiometricDevice: async (id: string, device: Partial<BiometricDevice> & { direction?: string; connectionType?: string; ipAddress?: string; deviceType?: string }): Promise<BiometricDevice> => {
    // 1. Sync with eSSL MSSQL Proxy
    try {
      apiFetch('/api/mssql?action=essl-add-device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceName: device.name,
          serialNumber: device.sn,
          location: device.locationName,
          deviceDirection: device.direction || 'all',
          connectionType: device.connectionType || 'Cloud',
          ipAddress: device.ipAddress || '',
          deviceType: device.deviceType || 'eSSL AiFace-Mars',
        }),
      }).catch(() => {});
    } catch (_) {}

    // 2. Update Supabase
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'biometric_devices', action: 'UPDATE', payload: { id, updates: device } });
      return { id, ...device } as BiometricDevice;
    }
    const dataToUpdate = { ...device };
    if (dataToUpdate.sn) dataToUpdate.sn = dataToUpdate.sn.toLowerCase();
    try {
      const { data, error } = await supabase.from('biometric_devices').update(toSnakeCase(dataToUpdate)).eq('id', id).select().single();
      if (!error && data) return toCamelCase(data);
    } catch (_) {}

    return { id, ...device } as BiometricDevice;
  },

  syncBiometricDevicesFromLogs: async (): Promise<{ count: number }> => {
    try {
      const res = await apiFetch('/api/mssql-devices');
      if (res.ok) {
        const json = await res.json();
        const mssqlList = Array.isArray(json?.devices) ? json.devices : (Array.isArray(json) ? json : []);
        if (mssqlList.length > 0) {
          const validDevices = mssqlList.filter((d: any) => (d.serialNo || d.sn || '').trim());
          const payload = validDevices.map((d: any) => {
            let lastSeen = null;
            if (d.lastPing && !String(d.lastPing).startsWith('1900')) {
              try { lastSeen = new Date(d.lastPing).toISOString(); } catch (_) {}
            }
            return {
              sn: (d.serialNo || d.sn).toLowerCase().trim(),
              name: d.deviceName || d.name,
              location_name: d.location || d.deviceName,
              status: d.status === 'online' ? 'online' : 'offline',
              last_seen: lastSeen,
              updated_at: new Date().toISOString()
            };
          });

          await supabase.from('biometric_devices').upsert(payload, { onConflict: 'sn' });
          return { count: payload.length };
        }
      }
    } catch (err) {
      console.error('[syncBiometricDevicesFromLogs] Error:', err);
    }
    return { count: 0 };
  },

  // --- Geofencing Violations & Settings ---
  
  getViolations: async (userId: string, month?: string): Promise<any[]> => {
    let query = supabase.from('attendance_violations').select('*').eq('user_id', userId);
    if (month) {
      query = query.eq('violation_month', month);
    }
    const { data, error } = await query.order('violation_date', { ascending: false });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  addViolation: async (violationData: Partial<any>): Promise<any> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'attendance_violations', action: 'INSERT', payload: violationData });
      return null;
    }
    const { data, error } = await supabase
      .from('attendance_violations')
      .insert(toSnakeCase(violationData))
      .select()
      .maybeSingle();
    if (error) throw error;
    return data ? toCamelCase(data) : null;
  },

  getViolationCount: async (userId: string, month: string): Promise<number> => {
    const { count, error } = await supabase
      .from('attendance_violations')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('violation_month', month);
    if (error) throw error;
    return count || 0;
  },

  resetViolations: async (userId: string, month: string, reason: string, adminId: string): Promise<void> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'violation_resets', action: 'INSERT', payload: { userId, month, reason, adminId } });
      return;
    }
    // Get current violation count
    const count = await api.getViolationCount(userId, month);
    
    // Record the reset
    const { error: resetError } = await supabase
      .from('violation_resets')
      .insert(toSnakeCase({
        userId,
        resetMonth: month,
        previousViolationCount: count,
        resetBy: adminId,
        resetReason: reason
      }));
    if (resetError) throw resetError;

    // Delete violations for the month
    const { error: deleteError } = await supabase
      .from('attendance_violations')
      .delete()
      .eq('user_id', userId)
      .eq('violation_month', month);
    if (deleteError) throw deleteError;

    // Lift salary hold
    const { error: updateError } = await supabase
      .from('users')
      .update({
        salary_hold: false,
        salary_hold_reason: null,
        salary_hold_date: null
      })
      .eq('id', userId);
    if (updateError) throw updateError;
  },

  getResetHistory: async (userId?: string): Promise<any[]> => {
    let query = supabase
      .from('violation_resets')
      .select(`
        *,
        user:users!violation_resets_user_id_fkey(name),
        admin:users!violation_resets_reset_by_fkey(name)
      `);
    
    if (userId) {
      query = query.eq('user_id', userId);
    }
    
    const { data, error } = await query.order('reset_at', { ascending: false });
    if (error) throw error;
    
    return (data || []).map(item => ({
      ...toCamelCase(item),
      userName: item.user?.name,
      resetByName: item.admin?.name
    }));
  },

  setSalaryHold: async (userId: string, status: boolean, reason?: string): Promise<void> => {
    const { error } = await supabase
      .from('users')
      .update({
        salary_hold: status,
        salary_hold_reason: reason || null,
        salary_hold_date: status ? new Date().toISOString() : null
      })
      .eq('id', userId);
    if (error) throw error;
  },

  getGeofencingSettings: async (): Promise<any> => {
    const { data, error } = await supabase
      .from('settings')
      .select('geofencing_verification_enabled, max_violations_per_month')
      .eq('id', 'singleton')
      .maybeSingle();
    
    if (error) throw error;
    
    return {
      enabled: data?.geofencing_verification_enabled ?? false,
      maxViolationsPerMonth: data?.max_violations_per_month ?? 3
    };
  },

  updateGeofencingSettings: async (settings: { enabled?: boolean; maxViolationsPerMonth?: number }): Promise<void> => {
    const updates: any = {};
    
    if (settings.enabled !== undefined) {
      updates.geofencing_verification_enabled = settings.enabled;
    }
    
    if (settings.maxViolationsPerMonth !== undefined) {
      updates.max_violations_per_month = settings.maxViolationsPerMonth;
    }
    
    const { error } = await supabase
      .from('settings')
      .update(updates)
      .eq('id', 'singleton');
    
    if (error) throw error;
  },
  
  sendFieldReport: async (reportId: string, pdfBlob: Blob, managerId: string, managerName: string, submitterName: string): Promise<void> => {
    // 1. Upload PDF to Storage (Use Task Attachments bucket as it exists)
    const fileName = `field-reports/${reportId}_${Date.now()}.pdf`;
    const { error: uploadError } = await supabase.storage
        .from(TASK_ATTACHMENTS_BUCKET) 
        .upload(fileName, pdfBlob, { upsert: true });

    if (uploadError) {
        console.error("PDF Upload Failed:", uploadError);
        // Continue anyway to at least send notification
    }

    const { data: { publicUrl } } = supabase.storage.from(TASK_ATTACHMENTS_BUCKET).getPublicUrl(fileName);

    // 2. Real Email Sending via Edge Function
    let emailSent = false;
    try {
        console.log("Invoking sending-email function...");
        const { error: fnError } = await supabase.functions.invoke('send-email', {
            body: {
                to: [managerId === 'f06f05d9-cf5f-4e4d-a0b4-9534fd2d1e7b' ? 'sudhan@paradigmfms.com' : 'sudhan@paradigmfms.com'], // Hardcoded for testing as requested
                subject: `New Field Report from ${submitterName}`,
                html: `<p>Hi,</p><p>${submitterName} has submitted a new field report.</p><p><a href="${publicUrl}">Click here to view the report</a></p>`,
                attachments: [
                    {
                        filename: `FieldReport_${reportId.substring(0,8)}.pdf`,
                        path: publicUrl
                    }
                ]
            }
        });
        
        if (fnError) {
             console.error("Edge function failed:", fnError);
             throw fnError;
        }
        emailSent = true;
        console.log("Email sent successfully via backend.");
    } catch (emailErr) {
        console.error("Backend email failed, falling back to client-side:", emailErr);
    }

    // 3. Create In-App Notification using correct schema (user_id, message, type)
    try {
        await api.createNotification({
            userId: managerId,
            message: `New Field Report: ${submitterName} has submitted report ${reportId.substring(0, 8)}.`,
            type: 'info',
        });
    } catch (notifErr) {
        console.error("Failed to send notification:", notifErr);
    }

    // 4. Trigger Real Email Client (Mailto) - ONLY if backend failed
    if (!emailSent) {
        const subject = encodeURIComponent(`New Field Report from ${submitterName}`);
        const body = encodeURIComponent(`Hi,\n\nPlease find the field report attached:\n${publicUrl}\n\nSubmitted by: ${submitterName}\nReport ID: ${reportId}`);
        
         setTimeout(() => {
            window.open(`mailto:sudhan@paradigmfms.com?subject=${subject}&body=${body}`, '_blank');
        }, 500);
    }
  },

  // Field Staff Violations Management
  async getFieldViolations(userId: string): Promise<FieldAttendanceViolation[]> {
    const { data, error } = await supabase
      .from('field_attendance_violations')
      .select('*')
      .eq('user_id', userId)
      .order('date', { ascending: false });

    if (error) {
      console.error('Error fetching field violations:', error);
      throw error;
    }

    return data.map(v => ({
      id: v.id,
      userId: v.user_id,
      date: v.date,
      totalHours: parseFloat(v.total_hours),
      siteHours: parseFloat(v.site_hours),
      travelHours: parseFloat(v.travel_hours),
      sitePercentage: parseFloat(v.site_percentage),
      travelPercentage: parseFloat(v.travel_percentage),
      violationType: v.violation_type,
      requiredSitePercentage: parseFloat(v.required_site_percentage),
      status: v.status,
      acknowledgedBy: v.acknowledged_by,
      acknowledgedAt: v.acknowledged_at,
      managerNotes: v.manager_notes,
      escalatedTo: v.escalated_to,
      escalatedAt: v.escalated_at,
      escalationLevel: v.escalation_level,
      affectsSalary: v.affects_salary,
      affectsPerformance: v.affects_performance,
      attendanceGranted: v.attendance_granted,
      createdAt: v.created_at,
      updatedAt: v.updated_at,
    }));
  },

  async getBatchFieldViolations(userIds: string[]): Promise<FieldAttendanceViolation[]> {
    if (!userIds.length) return [];
    
    // Split userIds into chunks to avoid potential URL length limits in some environments (though Supabase/PostgREST usually handle this)
    const { data, error } = await supabase
      .from('field_attendance_violations')
      .select('*')
      .in('user_id', userIds)
      .order('date', { ascending: false });

    if (error) {
      console.error('Error fetching batch field violations:', error);
      throw error;
    }

    return (data || []).map(v => ({
      id: v.id,
      userId: v.user_id,
      date: v.date,
      totalHours: parseFloat(v.total_hours || '0'),
      siteHours: parseFloat(v.site_hours || '0'),
      travelHours: parseFloat(v.travel_hours || '0'),
      sitePercentage: parseFloat(v.site_percentage || '0'),
      travelPercentage: parseFloat(v.travel_percentage || '0'),
      violationType: v.violation_type,
      requiredSitePercentage: parseFloat(v.required_site_percentage || '0'),
      status: v.status,
      acknowledgedBy: v.acknowledged_by,
      acknowledgedAt: v.acknowledged_at,
      managerNotes: v.manager_notes,
      escalatedTo: v.escalated_to,
      escalatedAt: v.escalated_at,
      escalationLevel: v.escalation_level,
      affectsSalary: v.affects_salary,
      affectsPerformance: v.affects_performance,
      attendanceGranted: v.attendance_granted,
      createdAt: v.created_at,
      updatedAt: v.updated_at,
    }));
  },


  async createFieldViolation(violationData: Partial<FieldAttendanceViolation & { siteVisits?: number }>): Promise<FieldAttendanceViolation> {
    // Filter out siteVisits if present in the breakdown, as it's not a column in the table
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { siteVisits, ...validData } = violationData;
    
    const { data, error } = await supabase
      .from('field_attendance_violations')
      .insert(toSnakeCase(validData))
      .select()
      .maybeSingle();
    if (error) throw error;
    return data ? toCamelCase(data) : null;
  },

  async acknowledgeFieldViolation(violationId: string, notes: string): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('Not authenticated');

    const { error } = await supabase
      .from('field_attendance_violations')
      .update({
        status: 'acknowledged',
        acknowledged_by: user.id,
        acknowledged_at: new Date().toISOString(),
        manager_notes: notes,
        attendance_granted: true,
      })
      .eq('id', violationId);

    if (error) {
      console.error('Error acknowledging violation:', error);
      throw error;
    }
  },

  async submitFieldViolationReason(violationId: string, reason: string): Promise<void> {
    const { error } = await supabase
      .from('field_attendance_violations')
      .update({
        user_reason: reason,
      })
      .eq('id', violationId);

    if (error) {
      console.error('Error submitting violation reason:', error);
      throw error;
    }
  },

  async exportFieldViolations(userId: string, userName: string): Promise<void> {
    const violations = await this.getFieldViolations(userId);
    
    // Generate CSV content
    const headers = [
      'Date',
      'Violation Type',
      'Total Hours',
      'Site Hours',
      'Site %',
      'Travel Hours',
      'Travel %',
      'Required Site %',
      'Status',
      'Acknowledged By',
      'Acknowledged At',
      'Notes'
    ].join(',');

    const rows = violations.map(v => [
      v.date,
      v.violationType,
      v.totalHours.toFixed(2),
      v.siteHours.toFixed(2),
      v.sitePercentage.toFixed(1),
      v.travelHours.toFixed(2),
      v.travelPercentage.toFixed(1),
      v.requiredSitePercentage,
      v.status,
      v.acknowledgedBy || '',
      v.acknowledgedAt || '',
      `"${v.managerNotes || ''}"`,
    ].join(','));

    const csv = [headers, ...rows].join('\n');

    // Download CSV
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', `${userName}_violations_${format(new Date(), 'yyyy-MM-dd')}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  },

  async processFieldAttendance(userId: string, date: string): Promise<void> {
    try {
      // 1. Fetch events for the day
      const start = startOfDay(new Date(date)).toISOString();
      const end = endOfDay(new Date(date)).toISOString();
      const events = await this.getAttendanceEvents(userId, start, end);
      
      if (events.length === 0) return;

      // 2. Calculate breakdown
      const breakdown = calculateSiteTravelTime(events);
      const user = await this.getUserById(userId);
      if (!user) return;
      
      // 3. Fetch settings
      const settings = await this.getAttendanceSettings();
      if (user.role !== 'field_staff') return;

      const rules = settings.field;
      if (!rules.enableSiteTimeTracking) return;

      // 4. Validate
      const minHoursFull = rules.dailyWorkingHours?.max || 9;
      const minHoursHalf = rules.dailyWorkingHours?.min || 7;

      const validation = validateFieldStaffAttendance(breakdown, {
        minimumSitePercentage: rules.minimumSitePercentage || 75,
        minimumHoursFullDay: minHoursFull,
        minimumHoursHalfDay: minHoursHalf,
      });

      // 5. Handle violations
      const existingViolations = await this.getFieldViolations(userId);
      const existingForDay = existingViolations.find(v => v.date === date);

      if (!validation.isValid) {
        const violationType = validation.violations.includes('site_time_low') ? 'site_time_low' : 'insufficient_hours';
        const violationDetails = {
          expectedPercentage: rules.minimumSitePercentage || 75,
          actualPercentage: breakdown.sitePercentage,
          siteVisits: breakdown.siteVisits,
          totalHours: breakdown.totalHours,
          requiredFullDayHours: rules.dailyWorkingHours?.max || 9,
          requiredHalfDayHours: rules.dailyWorkingHours?.min || 7,
        };
        const severity = breakdown.sitePercentage < 40 || breakdown.totalHours < 4 ? 'High' : (breakdown.sitePercentage < 60 || breakdown.totalHours < 6 ? 'Medium' : 'Low');
        
        if (existingForDay) {
          if (existingForDay.status === 'pending') {
            // Update existing pending violation
            await supabase
              .from('field_attendance_violations')
              .update(toSnakeCase({
                ...breakdown,
                violationType,
                requiredSitePercentage: rules.minimumSitePercentage || 75,
                violationDetails,
                severity,
              }))
              .eq('id', existingForDay.id);
          }
        } else {
          // Create new violation
          await this.createFieldViolation({
            userId,
            date,
            ...breakdown,
            violationType,
            requiredSitePercentage: rules.minimumSitePercentage || 75,
            violationDetails,
            severity,
            status: 'pending',
            affectsSalary: true,
            affectsPerformance: true,
          });

          // Send notification via rules
          if (user.reportingManagerId) {
            const violationTypeNames: Record<string, string> = {
              'site_time_low': 'LESS WORKED AT SITE',
              'insufficient_hours': 'INSUFFICIENT WORK HOURS'
            };
            const typeLabel = violationTypeNames[violationType] || violationType;

            await dispatchNotificationFromRules('violation', {
              actorName: user.name,
              actionText: `has a ${typeLabel} violation for ${format(new Date(date), 'MMM dd')}. Site percentage: ${breakdown.sitePercentage.toFixed(1)}%`,
              locString: '',
              severity,
              metadata: {
                violationType,
                details: violationDetails,
                date: date
              },
              actor: {
                id: user.id,
                name: user.name,
                reportingManagerId: user.reportingManagerId,
                role: user.role,
                photoUrl: user.photoUrl
              }
            });
          }
        }
      } else if (existingForDay && (existingForDay.status === 'pending' || existingForDay.status === 'escalated')) {
        // ... (rest of the existing cleanup logic)
      }

      // Check for 3 strikes (salary hold / blocking)
      const currentMonth = format(new Date(date), 'yyyy-MM');
      const startOfMon = startOfMonth(new Date(date)).toISOString();
      const endOfMon = endOfMonth(new Date(date)).toISOString();
      
      const monViolations = await this.getFieldViolations(userId);
      const pendingCount = monViolations.filter(v => 
        v.date.startsWith(currentMonth) && 
        (v.status === 'pending' || v.status === 'escalated')
      ).length;

      const { maxViolationsPerMonth } = await this.getGeofencingSettings();
      const enableBlocking = rules.enableViolationBlocking ?? true;

      if (pendingCount >= maxViolationsPerMonth) {
        if (enableBlocking) {
          // 3 strikes reached!
          await this.setSalaryHold(userId, true, `Attendance Violation Strike Policy: ${pendingCount} violations reached in ${format(new Date(date), 'MMMM yyyy')}.`);
          
          // Notify user
          await this.createNotification({
            userId,
            message: `URGENT: You have reached ${pendingCount} attendance violations this month. Your access has been restricted and salary is on hold. Please provide reasons for your violations to resume.`,
          });
        } else {
          // Blocking disabled, just notify
          await this.createNotification({
            userId,
            message: `NOTICE: You have reached ${pendingCount} attendance violations this month. Please review and provide reasons to avoid future restrictions.`,
          });
        }
      }
    } catch (error) {
      console.error('Error processing field attendance violations:', error);
    }
  },

  async resetFieldViolationsForMonth(userId: string, month: string, adminId: string, reason: string): Promise<void> {
    // Determine note
    let managerInfo = "Admin";
    const managerUser = useAuthStore.getState().user;
    if (managerUser && managerUser.name) {
      managerInfo = managerUser.name;
    }

    const noteText = reason ? `Reset by ${managerInfo}: ${reason}` : `approved by ${managerInfo}`;

    const { error: updateError } = await supabase
      .from('field_attendance_violations')
      .update({ status: 'acknowledged', manager_notes: noteText })
      .eq('user_id', userId)
      .ilike('date', `${month}%`)
      .in('status', ['pending', 'escalated']);

    if (updateError) throw updateError;

    const { error: resetError } = await supabase
      .from('violation_resets')
      .insert({
        user_id: userId,
        reset_month: month,
        reset_by: adminId,
        reset_reason: reason
      });

    if (resetError) throw resetError;

    // Remove salary hold
    await this.setSalaryHold(userId, false, `Violations reset for ${month}. Reason: ${reason}`);
  },

  async checkForMissedPunchOut(userId: string, date: string): Promise<void> {
    try {
      const start = startOfDay(new Date(date)).toISOString();
      const end = endOfDay(new Date(date)).toISOString();
      const events = await this.getAttendanceEvents(userId, start, end);
      
      const lastIn = events.reverse().find(e => e.type === 'punch-in' || e.type === 'check-in');
      if (!lastIn) return;

      const hasOut = events.some(e => (e.type === 'punch-out' || e.type === 'check-out') && new Date(e.timestamp) > new Date(lastIn.timestamp));

      if (!hasOut) {
        const inTime = new Date(lastIn.timestamp);
        const now = new Date();
        const diffHours = (now.getTime() - inTime.getTime()) / (1000 * 60 * 60);

        // If it's the same day and more than 10 hours have passed, or if it's a past day
        const isPastDay = !isSameDay(new Date(date), now);
        if (isPastDay || diffHours > 10) {
          // Check if violation already exists
          const violations = await this.getFieldViolations(userId);
          const existing = violations.find(v => v.date === date && v.violationType === 'missed_punch_out');

          if (!existing) {
            await this.createFieldViolation({
              userId,
              date,
              totalHours: diffHours > 24 ? 0 : diffHours,
              siteHours: 0,
              travelHours: 0,
              sitePercentage: 0,
              travelPercentage: 0,
              violationType: 'missed_punch_out',
              requiredSitePercentage: 0,
              status: 'pending',
              severity: 'Medium'
            });

            await this.createNotification({
              userId,
              message: `You forgot to punch out for ${format(new Date(date), 'MMM dd')}. This has been recorded as an attendance violation.`,
              type: 'warning'
            });
          }
        }
      }
    } catch (error) {
      console.error('Error checking for missed punch out:', error);
    }
  },

  // Site Finance
  async getPendingFinanceRecords(managerId?: string): Promise<SiteFinanceRecord[]> {
    const query = supabase
      .from('site_finance_tracker')
      .select('*, creator:created_by(reporting_manager_id, reporting_manager_2_id, reporting_manager_3_id)')
      .eq('status', 'pending')
      .is('deleted_at', null)
      .order('created_at', { ascending: false });

    const { data, error } = await query;
    if (error) throw error;

    let filteredData = data || [];
    if (managerId) {
        const approvees = await resolveApproveeIds(managerId);
        filteredData = filteredData.filter((row: any) => approvesFor(approvees, row.creator, row.created_by, managerId));
    }

    return filteredData.map(toCamelCase);
  },

  async respondToFinanceRecord(id: string, status: 'approved' | 'rejected'): Promise<void> {
    const { error } = await supabase
      .from('site_finance_tracker')
      .update({ status })
      .eq('id', id);

    if (error) throw error;
  },
  async getSiteFinanceRecord(id: string): Promise<SiteFinanceRecord | null> {
    const { data, error } = await supabase
      .from('site_finance_tracker')
      .select('*')
      .eq('id', id)
      .single();

    if (error) {
      if (error.code === 'PGRST116') return null; // No rows found
      throw error;
    }
    return toCamelCase(data);
  },

  async getLastFinanceRecordForSite(siteId: string): Promise<SiteFinanceRecord | null> {
    const { data, error } = await supabase
      .from('site_finance_tracker')
      .select('*')
      .eq('site_id', siteId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    if (error) {
      if (error.code === 'PGRST116') return null;
      throw error;
    }
    return toCamelCase(data);
  },

  async getSiteFinanceRecords(billingMonth?: string, managerId?: string): Promise<SiteFinanceRecord[]> {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const allData: any[] = [];
        let from = 0;
        const PAGE_SIZE = 1000;
        while (true) {
          const { data, error } = await supabase
            .from('site_finance_tracker')
            .select('*')
            .is('deleted_at', null)
            .order('site_name')
            .order('id')
            .range(from, from + PAGE_SIZE - 1);
          if (error) throw error;
          if (!data || data.length === 0) break;
          allData.push(...data);
          if (data.length < PAGE_SIZE) break;
          from += PAGE_SIZE;
        }
        const formatted = allData.map(toCamelCase);
        await offlineDb.setCache('site_finance_records', formatted);
        return formatted;
      } catch (err) {
        console.warn('Failed to fetch site finance records from cloud, falling back to cache');
      }
    }
    return await offlineDb.getCache('site_finance_records') || [];
  },

  async saveSiteFinanceRecord(record: Partial<SiteFinanceRecord>): Promise<SiteFinanceRecord> {
    const status = await Network.getStatus();
    if (!status.connected) {
        const offlineId = `fin_offline_${Date.now()}`;
        const offlineRecord = { ...record, id: offlineId, status: 'pending' } as SiteFinanceRecord;
        await offlineDb.addToOutbox({ table_name: 'site_finance_tracker', action: 'INSERT', payload: record });
        
        // Update local cache
        const cached = await offlineDb.getCache('site_finance_records') || [];
        await offlineDb.setCache('site_finance_records', [offlineRecord, ...cached]);
        
        return offlineRecord;
    }

    const dbRecord = toSnakeCase(record);
    // Omit generated columns before upsert
    delete dbRecord.total_billed_amount;
    delete dbRecord.revision_count;

    // Check if this is an update (has id) for revision tracking
    let existingRecord: any = null;
    if (record.id) {
      const { data: existingRaw } = await supabase.from('site_finance_tracker').select('*').eq('id', record.id).single();
      existingRecord = existingRaw ? toCamelCase(existingRaw) : null;
    }
    
    const { data, error } = await supabase
      .from('site_finance_tracker')
      .upsert({ status: 'pending', ...dbRecord })
      .select()
      .single();

    if (error) throw error;

    // Log revision if updating and there are differences
    if (existingRecord && record.id) {
      const diff = getObjectDiff(existingRecord, toCamelCase(data));
      if (Object.keys(diff).length > 0) {
        const newRevisionNumber = (existingRecord.revisionCount || 0) + 1;
        await supabase.from('site_finance_revisions').insert({
          record_id: record.id,
          revised_by: record.updatedBy || record.createdBy || null,
          revised_by_name: record.updatedByName || record.createdByName || 'Unknown',
          diff: diff,
          revision_number: newRevisionNumber
        });
        await supabase.from('site_finance_tracker').update({ revision_count: newRevisionNumber }).eq('id', record.id);
      }
    }

    return toCamelCase(data);
  },

  async bulkSaveSiteFinanceRecords(records: Partial<SiteFinanceRecord>[]): Promise<void> {
    const dbRecords = records.map(r => {
      const { id, createdAt, updatedAt, ...rest } = r;
      const snaked = toSnakeCase(rest);
      // Omit generated columns before insert
      delete snaked.total_billed_amount;
      snaked.status = 'pending';
      // BUG-05 FIX: Validate billing_month before insert. A missing billing month means the user
      // uploaded an old/incompatible template. Fail early with a clear error rather than inserting
      // a null billing_month which would make records invisible to all month filters.
      if (!snaked.billing_month) {
        throw new Error('Billing month is missing in uploaded file. Please re-download the template and try again.');
      }
      return snaked;
    });
    const { error } = await supabase.from('site_finance_tracker').insert(dbRecords);
    if (error) {
      console.error('Finance bulk save error:', error.message, error.details, error.hint);
      throw error;
    }
  },

  async deleteSiteFinanceRecord(id: string, reason: string, deletedBy: string, deletedByName: string): Promise<void> {
    const { error } = await supabase
      .from('site_finance_tracker')
      .update({
        deleted_at: new Date().toISOString(),
        deleted_by: deletedBy,
        deleted_by_name: deletedByName,
        deleted_reason: reason
      })
      .eq('id', id);

    if (error) throw error;
  },

  async bulkSoftDeleteSiteFinanceRecords(ids: string[], reason: string, deletedBy: string, deletedByName: string): Promise<void> {
    const { error } = await supabase
      .from('site_finance_tracker')
      .update({
        deleted_at: new Date().toISOString(),
        deleted_by: deletedBy,
        deleted_by_name: deletedByName,
        deleted_reason: reason
      })
      .in('id', ids);

    if (error) throw error;
  },

  async getDeletedSiteFinanceRecords(managerId?: string): Promise<SiteFinanceRecord[]> {
    const query = supabase
      .from('site_finance_tracker')
      .select('*')
      .not('deleted_at', 'is', null)
      .order('deleted_at', { ascending: false });

    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  async restoreSiteFinanceRecord(id: string): Promise<void> {
    const { error } = await supabase
      .from('site_finance_tracker')
      .update({
        deleted_at: null,
        deleted_by: null,
        deleted_by_name: null,
        deleted_reason: null
      })
      .eq('id', id);

    if (error) throw error;
  },

  async permanentlyDeleteSiteFinanceRecord(id: string): Promise<void> {
    const { error } = await supabase
      .from('site_finance_tracker')
      .delete()
      .eq('id', id);

    if (error) throw error;
  },

  async bulkRestoreSiteFinanceRecords(ids: string[]): Promise<void> {
    const { error } = await supabase
      .from('site_finance_tracker')
      .update({
        deleted_at: null,
        deleted_by: null,
        deleted_by_name: null,
        deleted_reason: null
      })
      .in('id', ids);

    if (error) throw error;
  },

  async bulkPermanentlyDeleteSiteFinanceRecords(ids: string[]): Promise<void> {
    const { error } = await supabase
      .from('site_finance_tracker')
      .delete()
      .in('id', ids);

    if (error) throw error;
  },

  async getTeamActivity(userId: string): Promise<any[]> {
    const { data, error } = await supabase
      .from('notifications')
      .select('*')
      .eq('user_id', userId)
      .filter('metadata->isTeamActivity', 'eq', true)
      .order('created_at', { ascending: false })
      .limit(50);
    
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  async checkForLateReporting(managerId: string): Promise<void> {
    const now = new Date();
    // Only check if it's past 12 PM
    if (now.getHours() < 12) return;

    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).toISOString();
    const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).toISOString();

    // 1. Get all subordinates
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { data: subordinates, error: subError } = await supabase
      .from('users')
      .select('id, name, role_id, reporting_manager_id')
      .or(`reporting_manager_id.eq.${managerId},reporting_manager_2_id.eq.${managerId},reporting_manager_3_id.eq.${managerId}`);

    if (subError || !subordinates || subordinates.length === 0) return;

    // 2. Get attendance for today for these subordinates
    const { data: attendance, error: attError } = await supabase
      .from('attendance_events')
      .select('user_id')
      .in('user_id', subordinates.map(s => s.id))
      .gte('timestamp', startOfDay)
      .lte('timestamp', endOfDay)
      .in('type', ['punch-in', 'check-in']);

    if (attError) return;

    const reportedUserIds = new Set((attendance || []).map(a => a.user_id));

    for (const sub of subordinates) {
      if (!reportedUserIds.has(sub.id)) {
        // 3. Check if we already sent a late report notification today
        const { data: existing, error: existError } = await supabase
          .from('notifications')
          .select('id')
          .eq('user_id', managerId)
          .filter('metadata->employeeId', 'eq', sub.id)
          .filter('metadata->isLateReport', 'eq', true)
          .gte('created_at', startOfDay)
          .lte('created_at', endOfDay)
          .limit(1);

        if (!existError && (!existing || existing.length === 0)) {
          // 4. Dispatch notification
          await dispatchNotificationFromRules('not_reported_by_12pm', {
            actorName: sub.name,
            actionText: 'has not reported for duty today as of 12 PM',
            locString: '',
            actor: {
              id: sub.id,
              name: sub.name,
              role: sub.role_id,
              reportingManagerId: sub.reporting_manager_id
            },
            metadata: {
              isLateReport: true
            }
          });
        }
      }
    }
  },

  async getUniqueTrackerSites(): Promise<{ id: string; name: string }[]> {
    const { data, error } = await supabase
      .from('site_finance_tracker')
      .select('site_id, site_name')
      .is('deleted_at', null);

    if (error) throw error;
    
    const uniqueMap = new Map();
    data?.forEach((item: any) => {
        if (item.site_id && item.site_name) {
            uniqueMap.set(item.site_id, item.site_name);
        }
    });

    return Array.from(uniqueMap.entries()).map(([id, name]) => ({ id, name }));
  },

  // --- User Children CRUD ---
  getUserChildren: async (userId: string): Promise<UserChild[]> => {
    const status = await Network.getStatus();
    if (status.connected) {
      try {
        const { data, error } = await supabase
          .from('user_children')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: true });
        if (error) throw error;
        const formatted = (data || []).map(toCamelCase) as UserChild[];
        await offlineDb.setCache(`user_children_${userId}`, formatted);
        return formatted;
      } catch (err) {
        console.warn('Failed to fetch user children from cloud, falling back to cache');
      }
    }
    return await offlineDb.getCache(`user_children_${userId}`) || [];
  },
  getAllChildrenRecords: async (): Promise<FamilyVerificationRecord[]> => {
    const { data, error } = await supabase
      .from('user_children')
      .select('*, user:user_id(name, photo_url)')
      .order('created_at', { ascending: false });
    
    if (error) {
      console.error('Error fetching children records:', error);
      throw error;
    }

    // Look up approver name/photo separately so a missing FK never breaks the page.
    const verifierIds = [...new Set((data || []).map((r: any) => r.verified_by).filter(Boolean))];
    const verifierMap: Record<string, { name: string; photoUrl: string | null }> = {};
    if (verifierIds.length > 0) {
      const { data: verifiers, error: vErr } = await supabase
        .from('users')
        .select('id, name, photo_url')
        .in('id', verifierIds);
      if (vErr) {
        console.warn('Could not load verifier details:', vErr);
      } else {
        (verifiers || []).forEach((v: any) => { verifierMap[v.id] = { name: v.name, photoUrl: v.photo_url }; });
      }
    }

    return (data || []).map((item: any) => ({
      ...toCamelCase(item),
      userName: item.user?.name || 'Unknown',
      userPhotoUrl: item.user?.photo_url || null,
      verifierName: item.verified_by ? (verifierMap[item.verified_by]?.name || null) : null,
      verifierPhotoUrl: item.verified_by ? (verifierMap[item.verified_by]?.photoUrl || null) : null,
    })) as FamilyVerificationRecord[];
  },

  addChild: async (userId: string, child: { childName: string; dateOfBirth: string; birthCertificateDataUrl?: string | null }): Promise<UserChild> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      const offlineId = `child_offline_${Date.now()}`;
      const offlineChild = { ...child, id: offlineId, userId, verificationStatus: 'pending' } as any;
      await offlineDb.addToOutbox({ table_name: 'user_children', action: 'INSERT', payload: { userId, ...child } });
      
      const cached = await offlineDb.getCache(`user_children_${userId}`) || [];
      await offlineDb.setCache(`user_children_${userId}`, [...cached, offlineChild]);
      return offlineChild;
    }

    let birthCertUrl: string | null = null;
    if (child.birthCertificateDataUrl && child.birthCertificateDataUrl.startsWith('data:')) {
      const blob = await dataUrlToBlob(child.birthCertificateDataUrl);
      const fileExt = child.birthCertificateDataUrl.split(';')[0].split('/')[1] || 'jpg';
      const filePath = `${userId}/${Date.now()}.${fileExt}`;
      const { error: uploadError } = await supabase.storage.from(BIRTH_CERT_BUCKET).upload(filePath, blob, { upsert: true });
      if (uploadError) throw uploadError;
      const { data: { publicUrl } } = supabase.storage.from(BIRTH_CERT_BUCKET).getPublicUrl(filePath);
      birthCertUrl = getProxyUrl(publicUrl);
    }

    const { data, error } = await supabase.from('user_children').insert({
      user_id: userId,
      child_name: child.childName,
      date_of_birth: child.dateOfBirth,
      birth_certificate_url: birthCertUrl,
      verification_status: 'pending'
    }).select().single();
    if (error) throw error;
    return toCamelCase(data) as UserChild;
  },

  updateChild: async (childId: string, updates: Partial<{ childName: string; dateOfBirth: string; birthCertificateDataUrl: string | null }>): Promise<UserChild> => {
    const status = await Network.getStatus();
    if (!status.connected) {
        await offlineDb.addToOutbox({ table_name: 'user_children', action: 'UPDATE', payload: { id: childId, updates } });
        return { id: childId, ...updates } as any;
    }
    const dbUpdates: any = {};
    if (updates.childName !== undefined) dbUpdates.child_name = updates.childName;
    if (updates.dateOfBirth !== undefined) dbUpdates.date_of_birth = updates.dateOfBirth;

    if (updates.birthCertificateDataUrl && updates.birthCertificateDataUrl.startsWith('data:')) {
      const { data: { session } } = await supabase.auth.getSession();
      const userId = session?.user?.id || 'unknown';
      const blob = await dataUrlToBlob(updates.birthCertificateDataUrl);
      const fileExt = updates.birthCertificateDataUrl.split(';')[0].split('/')[1] || 'jpg';
      const filePath = `${userId}/${Date.now()}.${fileExt}`;
      const { error: uploadError } = await supabase.storage.from(BIRTH_CERT_BUCKET).upload(filePath, blob, { upsert: true });
      if (uploadError) throw uploadError;
      const { data: { publicUrl } } = supabase.storage.from(BIRTH_CERT_BUCKET).getPublicUrl(filePath);
      dbUpdates.birth_certificate_url = getProxyUrl(publicUrl);
      dbUpdates.verification_status = 'pending'; // Reset verification when certificate changes
    }

    const { data, error } = await supabase.from('user_children').update(dbUpdates).eq('id', childId).select().single();
    if (error) throw error;
    return toCamelCase(data) as UserChild;
  },

  deleteChild: async (childId: string): Promise<void> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'user_children', action: 'DELETE', payload: { id: childId } });
      return;
    }
    const { error } = await supabase.from('user_children').delete().eq('id', childId);
    if (error) throw error;
  },

  verifyChild: async (childId: string, statusText: 'approved' | 'rejected', verifierId: string): Promise<UserChild> => {
    const status = await Network.getStatus();
    if (!status.connected) {
      await offlineDb.addToOutbox({ table_name: 'user_children', action: 'UPDATE', payload: { id: childId, updates: { verificationStatus: statusText, verifiedBy: verifierId, verifiedAt: new Date().toISOString() } } });
      return { id: childId, verificationStatus: statusText } as any;
    }
    const { data, error } = await supabase.from('user_children').update({
      verification_status: statusText,
      verified_by: verifierId,
      verified_at: new Date().toISOString()
    }).eq('id', childId).select().single();
    if (error) throw error;
    return toCamelCase(data) as UserChild;
  },

  // =============================================
  // Costing & Resource Configuration
  // =============================================

  getSiteCostingConfigs: async (): Promise<any[]> => {
    const { data, error } = await supabase
      .from('site_costing_master')
      .select('*, organization:site_id(short_name)')
      .order('updated_at', { ascending: false });
    if (error && error.code !== '42P01') throw error;
    return (data || []).map((item: any) => {
      const camel = toCamelCase(item);
      return {
        ...camel.configData,
        id: camel.id,
        siteId: camel.siteId,
        siteName: item.organization?.short_name || '',
        status: camel.status,
        versionNo: camel.versionNo,
        createdAt: camel.createdAt,
        updatedAt: camel.updatedAt,
      };
    });
  },

  getSiteCostingConfig: async (id: string): Promise<any> => {
    const { data, error } = await supabase
      .from('site_costing_master')
      .select('*, organization:site_id(short_name)')
      .eq('id', id)
      .single();
    if (error) throw error;
    const camel = toCamelCase(data);
    return {
      ...camel.configData,
      id: camel.id,
      siteId: camel.siteId,
      siteName: data.organization?.short_name || '',
      status: camel.status,
      versionNo: camel.versionNo,
      createdAt: camel.createdAt,
      updatedAt: camel.updatedAt,
    };
  },

  saveSiteCostingConfig: async (config: any): Promise<any> => {
    const { id, siteId, status, versionNo, createdAt, updatedAt, siteName, ...configData } = config;
    const record = {
      site_id: siteId,
      status: status || 'Draft',
      version_no: versionNo || 1,
      config_data: toSnakeCase(configData),
      updated_at: new Date().toISOString(),
    };

    if (id && !id.startsWith('new_')) {
      const { data, error } = await supabase
        .from('site_costing_master')
        .update(record)
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;
      return toCamelCase(data);
    } else {
      const { data, error } = await supabase
        .from('site_costing_master')
        .insert(record)
        .select()
        .single();
      if (error) throw error;
      return toCamelCase(data);
    }
  },

  deleteSiteCostingConfig: async (id: string): Promise<void> => {
    const { error } = await supabase.from('site_costing_master').delete().eq('id', id);
    if (error) throw error;
  },

  cloneSiteCostingConfig: async (id: string): Promise<any> => {
    const existing = await api.getSiteCostingConfig(id);
    const { id: _id, createdAt: _ca, updatedAt: _ua, ...rest } = existing;
    return api.saveSiteCostingConfig({
      ...rest,
      id: `new_${Date.now()}`,
      versionNo: (existing.versionNo || 1) + 1,
      status: 'Draft',
    });
  },

  saveCandidateReferral: async (referral: any): Promise<void> => {
    const snaked = toSnakeCase(referral);
    
    // Check if candidate already exists by mobile. Done in a SECURITY DEFINER RPC because the
    // public referral form runs as anon, which cannot read candidate_referrals. The RPC also logs
    // a "duplicate referral" note on the existing candidate. It intentionally leaves the stage
    // alone: a re-referral is not a contact, and moving the candidate to 'contacted' would
    // falsely satisfy the call SLA.
    if (snaked.candidate_mobile) {
      const { data: existingId, error: findError } = await supabase.rpc(
        'register_duplicate_candidate_referral',
        { p_mobile: String(snaked.candidate_mobile), p_referrer_name: snaked.referrer_name || null }
      );
      if (findError) throw findError;

      if (existingId) {
        await notifyHrOfReferral({ ...snaked, id: existingId }, true);
        return; // Don't insert a new record
      }
    }

    // Auto-assign strictly to HR Recruitment first (they act as the coordinator to re-assign)
    try {
      let { data: hrData } = await supabase
        .from('users')
        .select('id')
        .eq('role_id', 'hr_recruitment')
        .limit(1)
        .single();
        
      if (!hrData) {
        // Fallback to a general HR if no HR Recruitment found
        const { data: generalHrData } = await supabase
          .from('users')
          .select('id')
          .in('role_id', ['hr', 'hr_admin'])
          .limit(1)
          .single();
        hrData = generalHrData as any;
      }

      if (!hrData) {
        // Fallback to an admin if no HR found
        const { data: adminData } = await supabase
          .from('users')
          .select('id')
          .in('role_id', ['admin', 'superadmin', 'super_admin'])
          .limit(1)
          .single();
        hrData = adminData as any;
      }
      
      if (hrData?.id) {
        snaked.assigned_hr_id = hrData.id;
      }
    } catch (e) {
      console.warn('Auto-assignment to HR failed:', e);
    }

    if (!snaked.id) snaked.id = crypto.randomUUID();
    const { error } = await supabase
      .from('candidate_referrals')
      .insert(snaked);
    if (error) throw error;

    // Alert every HR Recruitment user that a new referral came in (in-app + push)
    await notifyHrOfReferral(snaked, false);
    
  },

  saveBusinessReferral: async (referral: any): Promise<void> => {
    // 1. Store in business_referrals
    const { error: refError } = await supabase
      .from('business_referrals')
      .insert(toSnakeCase({
        ...referral,
        companyName: referral.communityName,
        contactPerson: referral.contactPersonName,
        contactMobile: referral.clientPhone,
        serviceRequired: referral.serviceInterested
      }));
    if (refError) throw refError;

    // 2. Also create a lead in CRM Pipeline
    const leadData: any = {
      clientName: referral.communityName,
      associationName: referral.communityName,
      contactPerson: referral.contactPersonName,
      phone: referral.clientPhone,
      email: referral.clientEmail,
      source: 'Referral',
      propertyType: referral.communityNature?.includes('Villa') ? 'Residential' : 'Residential', 
      unitCount: Number(referral.totalUnits) || 0,
      status: 'New Lead',
      city: referral.siteAndDesignation?.split(' - ')[0] || '',
      notes: `Referred by: ${referral.referrerName} (${referral.referrerRole})\nSite/Desig: ${referral.siteAndDesignation}`,
      createdBy: referral.createdBy,
    };
    
    // Attempt auto-assignment based on city
    if (leadData.city) {
      try {
        let { data } = await supabase
          .from('users')
          .select('id')
          .eq('role_id', 'business_developer')
          .ilike('location', leadData.city)
          .limit(1)
          .single();
        if (!data) {
          const { data: fallback } = await supabase
            .from('users')
            .select('id')
            .ilike('location', leadData.city)
            .not('role_id', 'in', '("admin","super_admin","superadmin")')
            .limit(1)
            .single();
          data = fallback as any;
        }
        if (data?.id) {
          leadData.assigned_to = data.id;
        }
      } catch (e) {
        console.warn('Auto-assignment failed for city:', leadData.city, e);
      }
    }

    try {
      const { error: leadError } = await supabase
        .from('crm_leads')
        .insert(toSnakeCase(leadData));
      
      if (leadError) {
        console.warn('Business referral saved, but failed to push to CRM Pipeline:', leadError);
      }
    } catch (e) {
      console.warn('Error pushing referral to CRM:', e);
    }
  },

  getCandidateReferrals: async (): Promise<any[]> => {
    const { data, error } = await supabase
      .from('candidate_referrals')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  getBusinessReferrals: async (): Promise<any[]> => {
    const { data, error } = await supabase
      .from('business_referrals')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  deleteCandidateReferral: async (id: string): Promise<void> => {
    const { error } = await supabase.from('candidate_referrals').delete().eq('id', id);
    if (error) throw error;
  },

  deleteBusinessReferral: async (id: string): Promise<void> => {
    // Fetch referral first so we know which CRM lead to delete
    let referral: any = null;
    try {
      const { data } = await supabase
        .from('business_referrals')
        .select('*')
        .eq('id', id)
        .maybeSingle();
      referral = data;
    } catch (e) {
      console.warn('Could not pre-fetch referral for CRM lead cleanup:', e);
    }

    const { error } = await supabase.from('business_referrals').delete().eq('id', id);
    if (error) throw error;

    // Attempt to delete corresponding CRM lead if available
    if (referral) {
      try {
        const clientName = referral.community_name || referral.company_name;
        const phone = referral.client_phone || referral.contact_mobile;
        
        if (clientName) {
          let query = supabase.from('crm_leads')
            .delete()
            .eq('client_name', clientName)
            .eq('source', 'Referral');
            
          if (phone) {
            query = query.eq('phone', phone);
          }
          
          await query;
        }
      } catch (crmErr) {
        console.warn('Non-fatal: Failed to clean up associated CRM lead:', crmErr);
      }
    }
  },

  updateBusinessReferralStatus: async (id: string, status: string): Promise<void> => {
    const { error } = await supabase
      .from('business_referrals')
      .update({ status })
      .eq('id', id);
    if (error) throw error;
  },

  getAllSiteStaffConfigs: async (): Promise<any[]> => {
    const { data, error } = await supabase
      .from('site_staff_config')
      .select('*')
      .order('updated_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  getSiteStaffConfig: async (userId: string): Promise<any> => {
    const { data, error } = await supabase
      .from('site_staff_config')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    return data ? toCamelCase(data) : null;
  },

  saveSiteStaffConfig: async (config: any): Promise<void> => {
    const record = toSnakeCase(config);
    // Check if a config already exists for this user_id
    const { data: existing } = await supabase
      .from('site_staff_config')
      .select('id')
      .eq('user_id', config.userId)
      .maybeSingle();

    if (existing) {
      const { error } = await supabase
        .from('site_staff_config')
        .update({ ...record, updated_at: new Date().toISOString() })
        .eq('user_id', config.userId);
      if (error) throw error;
    } else {
      const { error } = await supabase
        .from('site_staff_config')
        .insert({ ...record, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
      if (error) throw error;
    }
  },

  getSiteStaffRateLogs: async (userId: string): Promise<any[]> => {
    const { data, error } = await supabase
      .from('site_staff_config_logs')
      .select('*')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(toCamelCase);
  },

  saveSiteStaffRateLog: async (log: any): Promise<void> => {
    const record = toSnakeCase(log);
    const { error } = await supabase
      .from('site_staff_config_logs')
      .insert({ ...record, updated_at: new Date().toISOString() });
    if (error) throw error;
  },

  getSiteSpecificHolidays: async (siteId: string): Promise<{ date: string, name: string }[]> => {
    const { data, error } = await supabase
      .from('site_holidays')
      .select('holiday_date, name')
      .eq('site_id', siteId);
    if (error) throw error;
    return (data || []).map((row: any) => ({
      date: row.holiday_date,
      name: row.name
    }));
  },

  getAllSiteSpecificHolidays: async (): Promise<{ siteId: string, date: string, name: string }[]> => {
    const { data, error } = await supabase
      .from('site_holidays')
      .select('site_id, holiday_date, name');
    if (error) throw error;
    return (data || []).map((row: any) => ({
      siteId: row.site_id,
      date: row.holiday_date,
      name: row.name
    }));
  },

  getLeaveBalances: async (employeeId: string, year: number, month: number) => {
    const { data, error } = await supabase
      .from('leave_balances')
      .select('*')
      .eq('employee_id', employeeId)
      .eq('year', year)
      .eq('month', month)
      .maybeSingle();
      
    if (error && error.code !== 'PGRST116') throw error;
    return data;
  },

  getLeaveBalancesBulk: async (employeeIds: string[], year: number, month: number) => {
    if (employeeIds.length === 0) return [];
    const { data, error } = await supabase
      .from('leave_balances')
      .select('*')
      .in('employee_id', employeeIds)
      .eq('year', year)
      .eq('month', month);
      
    if (error) throw error;
    return data || [];
  },


  saveLeaveBalances: async (records: {
    employee_id: string;
    year: number;
    month: number;
    el_opening: number;
    el_earned_this_month: number;
    el_availed_this_month: number;
    wo_opening: number;
    wo_earned_this_month: number;
    wo_allotted_this_month: number;
  }[]) => {
    if (records.length === 0) return;

    // Filter valid UUID employee IDs to prevent postgres invalid syntax errors
    const isValidUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
    const validRecords = records.filter(r => r.employee_id && isValidUuid(r.employee_id));

    if (validRecords.length === 0) return;

    const CHUNK_SIZE = 50;
    for (let i = 0; i < validRecords.length; i += CHUNK_SIZE) {
      const chunk = validRecords.slice(i, i + CHUNK_SIZE);
      const { error } = await supabase
        .from('leave_balances')
        .upsert(chunk, { onConflict: 'employee_id,year,month' });
      if (error) throw error;
    }
  },



  saveSiteSpecificHolidays: async (siteId: string, holidays: { date: string, name: string }[]): Promise<void> => {
    // 1. Delete all existing holidays for this site
    const { error: deleteError } = await supabase
      .from('site_holidays')
      .delete()
      .eq('site_id', siteId);
    if (deleteError) throw deleteError;

    // 2. Insert new holidays if any
    if (holidays.length > 0) {
      const recordsToInsert = holidays.map(h => ({
        site_id: siteId,
        holiday_date: h.date,
        name: h.name
      }));
      const { error: insertError } = await supabase
        .from('site_holidays')
        .insert(recordsToInsert);
      if (insertError) throw insertError;
    }
  },

  getUserVehicles: async (userId: string): Promise<any[]> => {
    const { data, error } = await supabase
      .from('user_vehicles')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  },

  addUserVehicle: async (vehicle: {
    userId: string;
    vehicleType: string;
    brandName: string;
    engineCc?: number | null;
    odometerReading: number;
    odometerPictureUrl: string;
    status?: 'approved' | 'pending';
  }): Promise<any> => {
    const dbRecord = {
      user_id: vehicle.userId,
      vehicle_type: vehicle.vehicleType,
      brand_name: vehicle.brandName,
      engine_cc: vehicle.engineCc || null,
      odometer_reading: vehicle.odometerReading,
      odometer_picture_url: vehicle.odometerPictureUrl,
      status: vehicle.status || 'approved'
    };
    const { data, error } = await supabase
      .from('user_vehicles')
      .insert(dbRecord)
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  updateUserVehicle: async (id: string, updates: any): Promise<any> => {
    const dbUpdates = toSnakeCase(updates);
    const { data, error } = await supabase
      .from('user_vehicles')
      .update(dbUpdates)
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  getAllUserVehicles: async (): Promise<any[]> => {
    const { data, error } = await supabase
      .from('user_vehicles')
      .select(`
        *,
        users (
          id,
          name,
          photo_url
        )
      `)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  },

  deleteUserVehicle: async (id: string): Promise<void> => {
    const { error } = await supabase
      .from('user_vehicles')
      .delete()
      .eq('id', id);
    if (error) throw error;
  },

  getUserTravelLogs: async (userId: string): Promise<any[]> => {
    const { data, error } = await supabase
      .from('travel_logs')
      .select('*')
      .eq('user_id', userId)
      .order('log_date', { ascending: true });
    if (error) throw error;
    return data || [];
  },

  getAllTravelLogs: async (): Promise<any[]> => {
    const { data, error } = await supabase
      .from('travel_logs')
      .select('*')
      .order('log_date', { ascending: true });
    if (error) throw error;
    return data || [];
  },

  /**
   * Site Responsibility & Employee Routing Matrix
   */
  getSiteResponsibilityMatrix: async (): Promise<SiteResponsibilityMatrix[]> => {
    try {
      const { data, error } = await supabase
        .from('site_responsibility_matrix')
        .select('*')
        .order('site_name', { ascending: true });
      
      if (error || !data || data.length === 0) {
        if (error) console.warn('Supabase site_responsibility_matrix fetch warning:', error.message);
        const cached = await offlineDb.getCache('site_responsibility_matrix');
        if (cached && Array.isArray(cached) && cached.length > 0) {
          return cached;
        }
        return INITIAL_SITE_RESPONSIBILITY_DATA;
      }

      const formatted = data.map((row: any) => {
        const item = toCamelCase(row) as SiteResponsibilityMatrix;
        if (item.billingCompany) {
          item.billingCompany = normalizeCompanyShortName(item.billingCompany);
        }
        if (item.opsManagerName) {
          item.opsManagerName = normalizeOpsInchargeName(item.opsManagerName);
        }
        if (item.hrInchargeName) {
          item.hrInchargeName = normalizeHrInchargeName(item.hrInchargeName);
        }
        if ((item.billingCompany || '').toUpperCase().includes('SWLLP') && item.hrInchargeName === 'Chennamma') {
          item.hrInchargeName = 'Baskar A';
        }
        if (item.accountsInchargeName) {
          item.accountsInchargeName = normalizeAccountsInchargeName(item.accountsInchargeName);
        }
        if (!item.fieldOfficerName && row.routing_rules?.field_officer_name) {
          item.fieldOfficerName = row.routing_rules.field_officer_name;
        } else if (!item.fieldOfficerName && Array.isArray(row.routing_rules?.field_officers)) {
          item.fieldOfficerName = row.routing_rules.field_officers.join(' / ');
        }
        if (!item.fieldOfficerId && row.routing_rules?.field_officer_id) {
          item.fieldOfficerId = row.routing_rules.field_officer_id;
        }
        if (!item.siteManagerName && row.routing_rules?.site_manager_name) {
          item.siteManagerName = row.routing_rules.site_manager_name;
        } else if (!item.siteManagerName && item.siteSupervisorName) {
          item.siteManagerName = item.siteSupervisorName;
        } else if (!item.siteSupervisorName && item.siteManagerName) {
          item.siteSupervisorName = item.siteManagerName;
        }
        if (!item.siteManagerId && row.routing_rules?.site_manager_id) {
          item.siteManagerId = row.routing_rules.site_manager_id;
        } else if (!item.siteManagerId && item.siteSupervisorId) {
          item.siteManagerId = item.siteSupervisorId;
        } else if (!item.siteSupervisorId && item.siteManagerId) {
          item.siteSupervisorId = item.siteManagerId;
        }

        // Parse change_log from JSON string stored in DB
        if (row.change_log) {
          try {
            item.changeLog = typeof row.change_log === 'string'
              ? JSON.parse(row.change_log)
              : row.change_log;
          } catch {
            item.changeLog = [];
          }
        }
        // Map effective_from column
        if (row.effective_from !== undefined) {
          item.effectiveFrom = row.effective_from || null;
        }

        return item;

      });
      await offlineDb.setCache('site_responsibility_matrix', formatted);
      return formatted;
    } catch (err) {
      console.warn('Could not query site_responsibility_matrix:', err);
      const cached = await offlineDb.getCache('site_responsibility_matrix');
      return cached || INITIAL_SITE_RESPONSIBILITY_DATA;
    }
  },

  upsertSiteResponsibility: async (matrix: Partial<SiteResponsibilityMatrix>): Promise<SiteResponsibilityMatrix> => {
    try {
      const payload: Record<string, any> = toSnakeCase(matrix);
      payload.updated_at = new Date().toISOString();
      
      // Ensure id is only sent if it is a valid UUID
      const isValidUUID = payload.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.id);
      if (!isValidUUID) {
        delete payload.id;
      }

      // ── Change log snapshotting ───────────────────────────────────────────
      // 1. Find the existing record from cache to snapshot old values
      const cachedMatrix: SiteResponsibilityMatrix[] = (await offlineDb.getCache('site_responsibility_matrix')) || [];
      const existingRecord = Array.isArray(cachedMatrix)
        ? cachedMatrix.find(m => m.siteName?.toLowerCase() === matrix.siteName?.toLowerCase())
        : null;

      // 2. Detect which incharge fields actually changed
      const inchargeFields: Array<[keyof SiteResponsibilityMatrix, string, string]> = [
        ['opsManagerName',       'previousOpsManager',       'newOpsManager'],
        ['hrInchargeName',       'previousHrIncharge',       'newHrIncharge'],
        ['accountsInchargeName', 'previousAccountsIncharge', 'newAccountsIncharge'],
        ['siteManagerName',      'previousSiteManager',      'newSiteManager'],
        ['fieldOfficerName',     'previousFieldOfficer',     'newFieldOfficer'],
      ];

      const inchargesChanged = existingRecord && inchargeFields.some(([field]) => {
        const oldVal = (existingRecord[field] || '') as string;
        const newVal = (matrix[field] || '') as string;
        return oldVal.trim().toLowerCase() !== newVal.trim().toLowerCase();
      });

      if (inchargesChanged && existingRecord) {
        // 3. Build the new log entry
        const effectiveFrom = matrix.effectiveFrom || new Date().toISOString().slice(0, 10);
        const logEntry: import('../types/siteRouting').SiteInchargeChangeEntry = {
          changedAt: new Date().toISOString(),
          effectiveFrom,
          changedBy: (matrix as any).changedBy || undefined,
          previousOpsManager:       existingRecord.opsManagerName,
          previousHrIncharge:       existingRecord.hrInchargeName,
          previousAccountsIncharge: existingRecord.accountsInchargeName,
          previousSiteManager:      existingRecord.siteManagerName || existingRecord.siteSupervisorName || undefined,
          previousFieldOfficer:     existingRecord.fieldOfficerName || undefined,
          newOpsManager:       matrix.opsManagerName,
          newHrIncharge:       matrix.hrInchargeName,
          newAccountsIncharge: matrix.accountsInchargeName,
          newSiteManager:      matrix.siteManagerName || matrix.siteSupervisorName || undefined,
          newFieldOfficer:     matrix.fieldOfficerName || undefined,
        };

        // 4. Append to existing change log
        const existingLog = existingRecord.changeLog || [];
        const updatedLog = [...existingLog, logEntry];
        payload.change_log = JSON.stringify(updatedLog);
      }

      // 5. Store effective_from in the row (or null if not provided)
      payload.effective_from = matrix.effectiveFrom || null;
      // ─────────────────────────────────────────────────────────────────────

      // Clean date
      if (payload.takeover_date === '' || payload.takeover_date === undefined) {
        payload.takeover_date = null;
      }

      // Clean integer units_count
      if (payload.units_count !== null && payload.units_count !== undefined) {
        const parsed = parseInt(String(payload.units_count), 10);
        payload.units_count = isNaN(parsed) ? null : parsed;
      }

      // Ensure routing_rules safely captures field officer and site manager routing
      if (!payload.routing_rules) payload.routing_rules = {};
      if (matrix.fieldOfficerName !== undefined) {
        payload.routing_rules.field_officer_name = matrix.fieldOfficerName || null;
        payload.routing_rules.field_officers = matrix.fieldOfficerName ? matrix.fieldOfficerName.split(/[/&]/).map((s: string) => s.trim()).filter(Boolean) : [];
      }
      if (matrix.fieldOfficerId !== undefined) {
        payload.routing_rules.field_officer_id = matrix.fieldOfficerId || null;
      }

      // Sync siteManagerName / siteSupervisorName
      if (matrix.siteManagerName !== undefined || matrix.siteSupervisorName !== undefined) {
        const smName = matrix.siteManagerName || matrix.siteSupervisorName || null;
        payload.site_supervisor_name = smName;
        payload.routing_rules.site_manager_name = smName;
        payload.routing_rules.site_supervisor_name = smName;
      }
      if (matrix.siteManagerId !== undefined || matrix.siteSupervisorId !== undefined) {
        const smId = matrix.siteManagerId || matrix.siteSupervisorId || null;
        payload.site_supervisor_id = smId;
        payload.routing_rules.site_manager_id = smId;
        payload.routing_rules.site_supervisor_id = smId;
      }

      // Clean empty or invalid UUID foreign key fields
      ['ops_manager_id', 'hr_incharge_id', 'accounts_incharge_id', 'field_officer_id', 'site_id', 'site_supervisor_id', 'site_manager_id', 'onboarding_incharge_paradigm_id', 'onboarding_incharge_southwall_id'].forEach(key => {
        if (payload[key] && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload[key])) {
          payload[key] = null;
        }
      });

      // Execute upsert with automatic schema cache fallback
      const currentPayload = { ...payload };
      let data: any = null;
      let error: any = null;

      for (let attempt = 0; attempt < 3; attempt++) {
        const res = await supabase
          .from('site_responsibility_matrix')
          .upsert(currentPayload, { onConflict: 'site_name' })
          .select('*')
          .single();

        data = res.data;
        error = res.error;

        if (!error) break;

        // If a column is missing from Supabase schema cache, stash it into routing_rules and retry
        const missingColMatch = error.message?.match(/Could not find the '([^']+)' column/i);
        if (missingColMatch && missingColMatch[1]) {
          const missingCol = missingColMatch[1];
          if (currentPayload[missingCol] !== undefined) {
            currentPayload.routing_rules = currentPayload.routing_rules || {};
            currentPayload.routing_rules[missingCol] = currentPayload[missingCol];
            delete currentPayload[missingCol];
          }
          continue;
        } else {
          break;
        }
      }

      if (error) {
        console.warn('Supabase upsert warning on site_responsibility_matrix:', error.message);
      }

      const result: SiteResponsibilityMatrix = data ? (toCamelCase(data) as SiteResponsibilityMatrix) : (matrix as SiteResponsibilityMatrix);

      // Update offline DB cache
      const cached = (await offlineDb.getCache('site_responsibility_matrix')) || [];
      const updatedList = Array.isArray(cached) ? [...cached] : [];
      const existingIdx = updatedList.findIndex(m => m.siteName?.toLowerCase() === matrix.siteName?.toLowerCase());
      if (existingIdx >= 0) {
        updatedList[existingIdx] = { ...updatedList[existingIdx], ...result };
      } else {
        updatedList.push(result);
      }
      await offlineDb.setCache('site_responsibility_matrix', updatedList);

      // Auto-trigger universal system sync across users, roles, and site allocations
      setTimeout(() => {
        api.syncMatrixWithSystemEntitiesAndUsers([matrix.siteName].filter(Boolean) as string[]).catch(() => {});
      }, 50);

      return result;
    } catch (err: any) {
      console.warn('Error in upsertSiteResponsibility, saving to local cache:', err);
      const result = { ...matrix, updatedAt: new Date().toISOString() } as SiteResponsibilityMatrix;
      const cached = (await offlineDb.getCache('site_responsibility_matrix')) || [];
      const updatedList = Array.isArray(cached) ? [...cached] : [];
      const existingIdx = updatedList.findIndex(m => m.siteName?.toLowerCase() === matrix.siteName?.toLowerCase());
      if (existingIdx >= 0) {
        updatedList[existingIdx] = { ...updatedList[existingIdx], ...result };
      } else {
        updatedList.push(result);
      }
      await offlineDb.setCache('site_responsibility_matrix', updatedList);

      setTimeout(() => {
        api.syncMatrixWithSystemEntitiesAndUsers([matrix.siteName].filter(Boolean) as string[]).catch(() => {});
      }, 50);

      return result;
    }
  },

  deleteSiteResponsibility: async (id: string): Promise<void> => {
    try {
      const isValidUUID = id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
      if (isValidUUID) {
        const { error } = await supabase
          .from('site_responsibility_matrix')
          .delete()
          .eq('id', id);
        if (error) console.warn('Supabase delete error:', error.message);
      }
    } catch (err) {
      console.warn('Delete error:', err);
    }

    const cached = (await offlineDb.getCache('site_responsibility_matrix')) || [];
    if (Array.isArray(cached)) {
      const filtered = cached.filter(m => m.id !== id);
      await offlineDb.setCache('site_responsibility_matrix', filtered);
    }

    setTimeout(() => {
      api.syncMatrixWithSystemEntitiesAndUsers().catch(() => {});
    }, 50);
  },

  bulkUpdateSiteIncharges: async (
    siteNames: string[],
    updates: {
      opsManagerName?: string;
      opsManagerId?: string | null;
      hrInchargeName?: string;
      hrInchargeId?: string | null;
      accountsInchargeName?: string;
      accountsInchargeId?: string | null;
      siteManagerName?: string;
      siteManagerId?: string | null;
      fieldOfficerName?: string;
      fieldOfficerId?: string | null;
    }
  ): Promise<void> => {
    try {
      const payload = toSnakeCase(updates);
      payload.updated_at = new Date().toISOString();

      ['ops_manager_id', 'hr_incharge_id', 'accounts_incharge_id', 'site_manager_id', 'field_officer_id'].forEach(key => {
        if (payload[key] && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload[key])) {
          payload[key] = null;
        }
      });

      const { error } = await supabase
        .from('site_responsibility_matrix')
        .update(payload)
        .in('site_name', siteNames);

      if (error) console.warn('Supabase bulk update warning:', error.message);
    } catch (err) {
      console.warn('Error during bulk update:', err);
    }

    const cached = (await offlineDb.getCache('site_responsibility_matrix')) || [];
    if (Array.isArray(cached)) {
      const updated = cached.map(site => {
        if (siteNames.includes(site.siteName)) {
          return { ...site, ...updates, updatedAt: new Date().toISOString() };
        }
        return site;
      });
      await offlineDb.setCache('site_responsibility_matrix', updated);
    }

    setTimeout(() => {
      api.syncMatrixWithSystemEntitiesAndUsers(siteNames).catch(() => {});
    }, 50);
  },

  /**
   * Universal Auto-Sync Engine:
   * Propagates Site Responsibility Matrix changes across all User Site Allocations,
   * Staff Roles, Entity Relationships, and System Caches.
   */
  syncMatrixWithSystemEntitiesAndUsers: async (affectedSiteNames?: string[]): Promise<{ updatedUsersCount: number }> => {
    try {
      console.info('[API] Universal Matrix Sync started for sites:', affectedSiteNames || 'ALL');
      const [matrixList, usersList, structure, orgs] = await Promise.all([
        api.getSiteResponsibilityMatrix(),
        api.getUsers({ fetchAll: true }).catch(() => [] as any[]),
        api.getOrganizationStructure().catch(() => [] as any[]),
        api.getOrganizations().catch(() => [] as any[])
      ]);

      const rawUsers: User[] = Array.isArray(usersList) 
        ? usersList 
        : ((usersList as any)?.users || (usersList as any)?.data || []);
      
      if (!matrixList || matrixList.length === 0 || rawUsers.length === 0) {
        return { updatedUsersCount: 0 };
      }

      // Helper to find entity ID and clean name
      const resolveEntity = (siteName: string): { id: string; name: string } => {
        const rawClean = (siteName || '').toLowerCase().trim();
        const alphaClean = rawClean.replace(/[^a-z0-9]/g, '');

        for (const group of structure) {
          for (const comp of group.companies || []) {
            for (const ent of comp.entities || []) {
              const entRaw = (ent.name || '').toLowerCase().trim();
              const entAlpha = entRaw.replace(/[^a-z0-9]/g, '');
              if (entRaw === rawClean || entAlpha === alphaClean) {
                return { id: ent.id, name: ent.name };
              }
            }
          }
        }

        for (const org of orgs) {
          const orgRaw = (org.shortName || org.name || '').toLowerCase().trim();
          const orgAlpha = orgRaw.replace(/[^a-z0-9]/g, '');
          if (orgRaw === rawClean || orgAlpha === alphaClean) {
            return { id: org.id, name: org.shortName || org.name };
          }
        }

        return { id: `ent_${rawClean.replace(/[^a-z0-9]+/g, '_')}`, name: siteName };
      };

      let updatedUsersCount = 0;
      const userUpdates: Promise<any>[] = [];

      for (const u of rawUsers) {
        if (!u.id) continue;
        const uCleanName = (u.name || '').trim();
        const uCanonical = getCanonicalUserName(u);
        const uCleanRoot = getCleanRoot(uCanonical || uCleanName);

        // Find all matrix sites mapped to this user, respecting effective dates
        const nowForSync = new Date();
        const matchingSites = matrixList.filter(m => {
          if (!m.siteName) return false;
          return isSiteActiveForUser(m, u.id, uCleanRoot, nowForSync);
        });


        // Only update users who have matrix allocations or previously had assigned sites
        if (matchingSites.length > 0) {
          const targetSocId = u.societyId || 'comp_1774006215885';
          const headOfficeId = `${targetSocId}_head_office`;
          
          const newSiteIds = new Set<string>();
          const newSiteNames = new Set<string>();

          // Mandatory Head Office
          newSiteIds.add(headOfficeId);
          newSiteNames.add('Head Office');

          matchingSites.forEach(m => {
            const res = resolveEntity(m.siteName);
            newSiteIds.add(res.id);
            newSiteNames.add(res.name || m.siteName);
          });

          const finalIdsStr = Array.from(newSiteIds).join(',');
          const finalNamesStr = Array.from(newSiteNames).join(', ');

          // Role alignment if user is default or unassigned
          let updatedRole = u.role;
          const isOpsUser = matchingSites.some(m => getCleanRoot(m.opsManagerName || '') === uCleanRoot);
          const isHrUser = matchingSites.some(m => getCleanRoot(m.hrInchargeName || '') === uCleanRoot);
          const isFinanceUser = matchingSites.some(m => getCleanRoot(m.accountsInchargeName || '') === uCleanRoot);
          const isSiteMgr = matchingSites.some(m => getCleanRoot(m.siteManagerName || m.siteSupervisorName || '') === uCleanRoot);
          const isFO = matchingSites.some(m => getCleanRoot(m.fieldOfficerName || '') === uCleanRoot);

          if ((!u.role || u.role === 'field_staff' || u.role === 'user') && isOpsUser) updatedRole = 'operations_manager';
          else if ((!u.role || u.role === 'field_staff' || u.role === 'user') && isHrUser) updatedRole = 'hr';
          else if ((!u.role || u.role === 'field_staff' || u.role === 'user') && isFinanceUser) updatedRole = 'finance';
          else if ((!u.role || u.role === 'field_staff' || u.role === 'user') && isSiteMgr) updatedRole = 'site_manager';
          else if ((!u.role || u.role === 'field_staff' || u.role === 'user') && isFO) updatedRole = 'field_officer';

          const hasSiteDiff = u.organizationId !== finalIdsStr || u.organizationName !== finalNamesStr;
          const hasRoleDiff = updatedRole && updatedRole !== u.role;

          if (hasSiteDiff || hasRoleDiff) {
            updatedUsersCount++;
            userUpdates.push(
              api.updateUser(u.id, {
                organizationId: finalIdsStr,
                organizationName: finalNamesStr,
                ...(hasRoleDiff ? { role: updatedRole } : {})
              }).catch(e => console.warn(`[API] Failed syncing user ${u.name}:`, e))
            );
          }
        }
      }

      await Promise.allSettled(userUpdates);
      console.info(`[API] Universal Matrix Sync complete. Updated ${updatedUsersCount} user records.`);

      // Broadcast global event for instant UI re-renders across tabs
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('site_matrix_synced', { detail: { updatedCount: updatedUsersCount, timestamp: Date.now() } }));
        window.dispatchEvent(new CustomEvent('site_matrix_updated', { detail: { timestamp: Date.now() } }));
      }

      return { updatedUsersCount };
    } catch (err) {
      console.warn('[API] Error in syncMatrixWithSystemEntitiesAndUsers:', err);
      return { updatedUsersCount: 0 };
    }
  },

  // 1-Laptop : 1-User Hardware Binding & Productivity
  checkLaptopHardwareBinding: async (hardwareUuid: string, userId: string) => {
    const { checkLaptopHardwareBinding } = await import('./deviceService');
    return checkLaptopHardwareBinding(hardwareUuid, userId);
  },
  registerLaptopExclusiveBinding: async (userId: string, hardwareUuid: string, deviceName: string, deviceInfo?: any) => {
    const { registerLaptopExclusiveBinding } = await import('./deviceService');
    return registerLaptopExclusiveBinding(userId, hardwareUuid, deviceName, deviceInfo);
  },
  recordLaptopAppUsage: async (logs: any[]) => {
    const { recordLaptopAppUsage } = await import('./deviceService');
    return recordLaptopAppUsage(logs);
  },
  getDailyProductivitySummary: async (userId: string, date?: string) => {
    const { getDailyProductivitySummary } = await import('./deviceService');
    return getDailyProductivitySummary(userId, date);
  }
};

