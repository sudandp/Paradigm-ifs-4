/**
 * HRM scheduled jobs, called by Vercel Cron (vercel.json "crons") with
 * `Authorization: Bearer ${CRON_SECRET}`. Mounted at /api/hrm/cron BEFORE the per-user
 * authenticated hrm router (see src/server.ts and api/hrm.ts).
 *
 * Data retention (India DPDP Act 2023): the public apply page promises that the resume and
 * personal details of unsuccessful applicants are deleted after HRM_RETENTION_DAYS (default 180).
 * Rejected candidates whose last stage change is older than that have their resume file deleted
 * and their personal fields anonymised; the row itself stays for aggregate (funnel) reports.
 */
import { Request, Response } from 'express';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';

dotenv.config();
dotenv.config({ path: '.env.local' });

const supabase = createClient(
  process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || '',
);

const RESUME_BUCKET = 'candidate-resumes';
export const DEFAULT_RETENTION_DAYS = 180;
/** Safety floor so a typo in the env var can't wipe recent applicants. */
export const MIN_RETENTION_DAYS = 30;
const BATCH_SIZE = 100;
const MAX_BATCHES = 50;
/** Stay well inside the function's 60 s maxDuration. */
const TIME_BUDGET_MS = 45_000;

export const ANONYMISED_NAME = 'Deleted applicant';

// ─── Pure helpers (unit-testable without a database) ─────────────────────────

export function retentionDays(raw: string | undefined): number {
  const n = Math.floor(Number(raw));
  if (!raw || !Number.isFinite(n)) return DEFAULT_RETENTION_DAYS;
  return Math.max(MIN_RETENTION_DAYS, n);
}

export function retentionCutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 86_400_000);
}

/**
 * Last stage change = latest hrm_candidate_stages.changed_at, falling back to created_at when the
 * candidate has no stage history. Eligible only when rejected, not yet purged and older than the cutoff.
 */
export function lastStageChange(createdAt: string | null, stageTimes: (string | null)[]): Date | null {
  const times = stageTimes.map((t) => (t ? new Date(t).getTime() : NaN)).filter((t) => Number.isFinite(t));
  if (times.length) return new Date(Math.max(...times));
  const c = createdAt ? new Date(createdAt).getTime() : NaN;
  return Number.isFinite(c) ? new Date(c) : null;
}

export function isPurgeEligible(
  cand: { current_stage: string | null; personal_data_purged_at: string | null; created_at: string | null },
  stageTimes: (string | null)[],
  cutoff: Date,
): boolean {
  if (cand.current_stage !== 'rejected' || cand.personal_data_purged_at) return false;
  const last = lastStageChange(cand.created_at, stageTimes);
  // Unknown age → never purge.
  return !!last && last.getTime() < cutoff.getTime();
}

/** Constant-time check of `Authorization: Bearer <CRON_SECRET>`. Refuses when the secret is unset. */
export function isAuthorizedCron(header: string | undefined, secret: string | undefined): boolean {
  if (!secret || secret.length < 16) return false;
  const expected = crypto.createHash('sha256').update(`Bearer ${secret}`).digest();
  const given = crypto.createHash('sha256').update(String(header || '')).digest();
  return crypto.timingSafeEqual(expected, given);
}

const safeResumePath = (p: unknown): p is string =>
  typeof p === 'string' && p.length > 0 && p.length <= 300 && !p.includes('..') && !p.startsWith('/');

// ─── Handler ─────────────────────────────────────────────────────────────────

// GET /api/hrm/cron/retention[?dryRun=1]
export const runRetention = async (req: Request, res: Response) => {
  if (!process.env.CRON_SECRET) {
    console.error('[hrmCron] CRON_SECRET is not set; refusing to run the retention job');
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (!isAuthorizedCron(req.headers.authorization, process.env.CRON_SECRET)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const dryRun = ['1', 'true', 'yes'].includes(String(req.query.dryRun || '').toLowerCase());
  const days = retentionDays(process.env.HRM_RETENTION_DAYS);
  const startedAt = Date.now();
  const cutoff = retentionCutoff(new Date(startedAt), days);
  const cutoffIso = cutoff.toISOString();

  const summary = {
    dryRun,
    retentionDays: days,
    cutoff: cutoffIso,
    scanned: 0,
    eligible: 0,
    purged: 0,
    resumesDeleted: 0,
    errors: 0,
    complete: true,
    // ids only — never echo personal data
    candidates: [] as { id: string; isTest: boolean; createdAt: string; hasResume: boolean }[],
  };
  const purgedIds: string[] = [];

  try {
    let lastId: string | null = null;
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      if (Date.now() - startedAt > TIME_BUDGET_MS) { summary.complete = false; break; }

      // created_at < cutoff is a safe pre-filter: no stage change can predate the row itself.
      let q = supabase
        .from('candidate_referrals')
        .select('id, current_stage, personal_data_purged_at, created_at, resume_path, is_test')
        .eq('current_stage', 'rejected')
        .is('personal_data_purged_at', null)
        .lt('created_at', cutoffIso)
        .order('id', { ascending: true })
        .limit(BATCH_SIZE);
      if (lastId) q = q.gt('id', lastId);
      const { data: rows, error } = await q;
      if (error) throw error;
      if (!rows?.length) break;
      lastId = rows[rows.length - 1].id;
      summary.scanned += rows.length;

      const ids = rows.map((r: any) => r.id);
      // Only stage changes at/after the cutoff matter: any such row makes the candidate too recent.
      // (Fetching just these keeps the result small, so a PostgREST row cap can never hide one.)
      const { data: stages, error: stErr } = await supabase
        .from('hrm_candidate_stages').select('candidate_id, changed_at')
        .in('candidate_id', ids).gte('changed_at', cutoffIso).limit(1000);
      if (stErr) throw stErr;
      const byCand = new Map<string, string[]>();
      for (const s of stages || []) {
        const list = byCand.get((s as any).candidate_id) || [];
        list.push((s as any).changed_at);
        byCand.set((s as any).candidate_id, list);
      }

      const eligible = rows.filter((r: any) => isPurgeEligible(r, byCand.get(r.id) || [], cutoff));
      summary.eligible += eligible.length;
      for (const r of eligible as any[]) {
        summary.candidates.push({ id: r.id, isTest: !!r.is_test, createdAt: r.created_at, hasResume: !!r.resume_path });
      }
      if (dryRun || !eligible.length) {
        if (rows.length < BATCH_SIZE) break;
        continue;
      }

      // 1. Resume files. If storage fails, skip this batch so tomorrow's run retries it.
      const paths = (eligible as any[]).map((r) => r.resume_path).filter(safeResumePath);
      if (paths.length) {
        const { data: removed, error: rmErr } = await supabase.storage.from(RESUME_BUCKET).remove(paths);
        if (rmErr) {
          console.error('[hrmCron] resume delete failed:', rmErr.message);
          summary.errors += eligible.length;
          if (rows.length < BATCH_SIZE) break;
          continue;
        }
        summary.resumesDeleted += removed?.length || 0;
      }

      // 2. Anonymise. Re-check the filters in the UPDATE so a row that changed meanwhile is left alone.
      const eligibleIds = (eligible as any[]).map((r) => r.id);
      const { data: updated, error: upErr } = await supabase
        .from('candidate_referrals')
        .update({
          candidate_name: ANONYMISED_NAME,
          // NOT NULL-safe blank (the mobile column's nullability differs between environments)
          candidate_mobile: '',
          candidate_email: null,
          referred_person_role: null,
          resume_path: null,
          personal_data_purged_at: new Date().toISOString(),
        })
        .in('id', eligibleIds)
        .eq('current_stage', 'rejected')
        .is('personal_data_purged_at', null)
        .lt('created_at', cutoffIso)
        .select('id');
      if (upErr) {
        console.error('[hrmCron] anonymise failed:', upErr.message);
        summary.errors += eligibleIds.length;
      } else {
        const batchIds = (updated || []).map((u: any) => u.id);
        purgedIds.push(...batchIds);
        summary.purged += batchIds.length;
        // Free-text HR notes about the applicant are personal data too.
        if (batchIds.length) {
          const { error: fbErr } = await supabase
            .from('hrm_candidate_feedback').update({ notes: null }).in('candidate_id', batchIds);
          if (fbErr) console.warn('[hrmCron] feedback notes purge failed:', fbErr.message);
        }
      }
      if (rows.length < BATCH_SIZE) break;
    }
    if (summary.scanned >= MAX_BATCHES * BATCH_SIZE) summary.complete = false;

    console.log(`[hrmCron] retention ${dryRun ? '(dry run) ' : ''}cutoff=${cutoffIso} scanned=${summary.scanned} eligible=${summary.eligible} purged=${summary.purged} resumes=${summary.resumesDeleted} errors=${summary.errors}`);
    return res.status(200).json(dryRun ? summary : { ...summary, candidates: undefined, purgedIds });
  } catch (err: any) {
    console.error('[hrmCron] retention failed:', err?.message || err);
    return res.status(500).json({ error: 'Retention job failed', code: 'server_error', partial: { ...summary, candidates: undefined } });
  }
};
