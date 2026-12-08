/**
 * Periodic housekeeping for the candidate self-onboarding flow.
 * Invoked from processSchedules (api/process-email-schedules.ts) on every scheduler tick.
 *
 *  (a) Expire active invites past expires_at (+ candidate onboarding_status -> 'expired').
 *  (b) One reminder ~48h before expiry for onboarding invites still in progress.
 *  (c) One reminder for offer invites still unanswered 48h after being sent.
 *  (d) DPDP purge of self-service drafts for declined / expired / revoked candidates after
 *      HRM_ONBOARDING_RETENTION_DAYS (default 90).
 *
 * Raw tokens are never stored, so reminders rotate the invite token (old link stops working)
 * and email the fresh link. `hrm_onboarding_invites.reminder_sent_at` keeps reminders to one
 * per issued link (a later HR resend bumps sent_at and makes the link eligible again).
 *
 * Every step is independent and best-effort: errors are collected and returned, never thrown.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { ACTIVE_INVITE_STATUSES, buildPublicLink, rotateInviteToken } from './candidateToken.js';
import { sendHrmOnboardingEmail } from './hrmOnboardingEmails.js';

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const REMINDER_WINDOW_MS = 48 * HOUR_MS;
const OFFER_REMINDER_AFTER_MS = 48 * HOUR_MS;
const STORAGE_BUCKET = 'onboarding-documents';

const MAX_REMINDERS_PER_RUN = 10;
const MAX_PURGES_PER_RUN = 20;
const DEFAULT_TIME_BUDGET_MS = 3000;

/** Candidate statuses that mean "an invite of this purpose is in flight" (eligible to become 'expired'). */
const IN_FLIGHT_CANDIDATE_STATUSES: Record<'offer' | 'onboarding', string[]> = {
  offer: ['offer_pending'],
  onboarding: ['invited', 'opened', 'in_progress', 'changes_requested'],
};

const PURGEABLE_CANDIDATE_STATUSES = ['offer_declined', 'expired', 'revoked'];

export interface HrmOnboardingAutomationResult {
  expired: number;
  remindersSent: number;
  purged: number;
  storageObjectsRemoved: number;
  errors: string[];
}

export interface HrmOnboardingAutomationOptions {
  /** Stop starting new reminder/purge work after this many ms (the Vercel handler has ~8.5s). */
  timeBudgetMs?: number;
  now?: Date;
}

function retentionDays(): number {
  const raw = parseInt(process.env.HRM_ONBOARDING_RETENTION_DAYS || '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 90;
}

async function logActivity(
  supabase: SupabaseClient,
  candidateId: string,
  type: string,
  payload: Record<string, any>,
) {
  try {
    const { error } = await supabase.from('hrm_activity_feed').insert({
      candidate_id: candidateId,
      actor_id: null,
      type,
      payload: { ...payload, automated: true },
      visible_to_referrer: false,
    });
    if (error) console.warn(`[HRM Onboarding Automation] Failed to log ${type}:`, error.message);
  } catch (err: any) {
    console.warn(`[HRM Onboarding Automation] Failed to log ${type}:`, err?.message || err);
  }
}

async function getHrContact(supabase: SupabaseClient, assignedHrId?: string | null): Promise<string> {
  let hrContact = process.env.HR_CONTACT_EMAIL || '';
  if (assignedHrId) {
    const { data: hr } = await supabase.from('users').select('name, email').eq('id', assignedHrId).maybeSingle();
    if (hr?.email) hrContact = hr.name ? `${hr.name} (${hr.email})` : hr.email;
  }
  return hrContact;
}

// ─── (a) Expiry ──────────────────────────────────────────────────────────────

async function expireInvites(supabase: SupabaseClient, now: Date, result: HrmOnboardingAutomationResult) {
  const nowIso = now.toISOString();
  const { data: expired, error } = await supabase
    .from('hrm_onboarding_invites')
    .update({ status: 'expired', session_token_hash: null, session_expires_at: null, updated_at: nowIso })
    .in('status', ACTIVE_INVITE_STATUSES)
    .lt('expires_at', nowIso)
    .select('id, candidate_id, purpose');
  if (error) {
    result.errors.push(`expire: ${error.message}`);
    return;
  }
  if (!expired || expired.length === 0) return;
  result.expired += expired.length;

  for (const inv of expired) {
    try {
      const inFlight = IN_FLIGHT_CANDIDATE_STATUSES[inv.purpose as 'offer' | 'onboarding'] || [];
      // Only downgrade the candidate if no newer active invite of the same purpose exists.
      const { data: stillActive } = await supabase
        .from('hrm_onboarding_invites')
        .select('id')
        .eq('candidate_id', inv.candidate_id)
        .eq('purpose', inv.purpose)
        .in('status', ACTIVE_INVITE_STATUSES)
        .limit(1);
      if (stillActive && stillActive.length > 0) continue;

      const { error: candErr } = await supabase
        .from('candidate_referrals')
        .update({ onboarding_status: 'expired' })
        .eq('id', inv.candidate_id)
        .in('onboarding_status', inFlight);
      if (candErr) result.errors.push(`expire candidate ${inv.candidate_id}: ${candErr.message}`);

      await logActivity(supabase, inv.candidate_id, 'onboarding_link_expired', {
        invite_id: inv.id,
        purpose: inv.purpose,
      });
    } catch (err: any) {
      result.errors.push(`expire candidate ${inv.candidate_id}: ${err?.message || err}`);
    }
  }
}

// ─── (b)/(c) Reminders ───────────────────────────────────────────────────────

function reminderAlreadySent(invite: any): boolean {
  if (!invite.reminder_sent_at) return false;
  if (!invite.sent_at) return true;
  // A newer send (HR resend) after the last reminder makes the link eligible again.
  return new Date(invite.reminder_sent_at).getTime() >= new Date(invite.sent_at).getTime();
}

async function sendReminder(
  supabase: SupabaseClient,
  invite: any,
  now: Date,
  result: HrmOnboardingAutomationResult,
) {
  // Claim the reminder atomically so concurrent scheduler ticks cannot double-send.
  const claimAt = now.toISOString();
  let claim = supabase
    .from('hrm_onboarding_invites')
    .update({ reminder_sent_at: claimAt })
    .eq('id', invite.id)
    .eq('status', invite.status);
  claim = invite.reminder_sent_at
    ? claim.eq('reminder_sent_at', invite.reminder_sent_at)
    : claim.is('reminder_sent_at', null);
  const { data: claimed, error: claimErr } = await claim.select('id');
  if (claimErr) {
    result.errors.push(`reminder claim ${invite.id}: ${claimErr.message}`);
    return;
  }
  if (!claimed || claimed.length === 0) return; // another run got it

  const { data: candidate } = await supabase
    .from('candidate_referrals')
    .select('id, candidate_name, candidate_role, candidate_email, assigned_hr_id, joining_date, confirmed_joining_date')
    .eq('id', invite.candidate_id)
    .maybeSingle();
  if (!candidate) {
    result.errors.push(`reminder ${invite.id}: candidate not found`);
    return;
  }

  // Keep roughly the original deadline: the fresh link lives for the remaining time (min 1 day).
  const remainingMs = new Date(invite.expires_at).getTime() - now.getTime();
  const ttlDays = Math.max(1, Math.ceil(remainingMs / DAY_MS));

  let rotated: { invite: any; rawToken: string };
  try {
    rotated = await rotateInviteToken(supabase, invite.id, ttlDays);
  } catch (err: any) {
    await supabase.from('hrm_onboarding_invites').update({ reminder_sent_at: invite.reminder_sent_at || null }).eq('id', invite.id);
    result.errors.push(`reminder rotate ${invite.id}: ${err?.message || err}`);
    return;
  }

  // rotateInviteToken bumps sent_at; stamp the reminder after it so the link is not re-reminded.
  const stampAt = new Date(Math.max(Date.now(), new Date(rotated.invite.sent_at || 0).getTime() + 1)).toISOString();
  await supabase.from('hrm_onboarding_invites').update({ reminder_sent_at: stampAt }).eq('id', invite.id);

  const link = buildPublicLink(invite.purpose, rotated.rawToken);
  try {
    await sendHrmOnboardingEmail(supabase, {
      to: rotated.invite.email || invite.email,
      kind: 'reminder',
      vars: {
        candidate_name: candidate.candidate_name || '',
        candidate_role: candidate.candidate_role || '',
        link,
        expires_at: rotated.invite.expires_at,
        hr_contact: await getHrContact(supabase, candidate.assigned_hr_id),
        joining_date: candidate.confirmed_joining_date || candidate.joining_date || '',
        purpose: invite.purpose,
      },
    });
  } catch (err: any) {
    // The old link is already dead — clear the stamp so the next tick retries with another fresh link.
    await supabase.from('hrm_onboarding_invites').update({ reminder_sent_at: null }).eq('id', invite.id);
    result.errors.push(`reminder send ${invite.id}: ${err?.message || err}`);
    return;
  }

  result.remindersSent += 1;
  await logActivity(supabase, invite.candidate_id, 'onboarding_reminder_sent', {
    invite_id: invite.id,
    purpose: invite.purpose,
    expires_at: rotated.invite.expires_at,
  });
}

async function sendReminders(
  supabase: SupabaseClient,
  now: Date,
  deadline: number,
  result: HrmOnboardingAutomationResult,
) {
  const nowIso = now.toISOString();
  const cols = 'id, candidate_id, purpose, status, email, expires_at, sent_at, reminder_sent_at';

  // (b) Onboarding invites expiring within 48h
  const { data: onboarding, error: onbErr } = await supabase
    .from('hrm_onboarding_invites')
    .select(cols)
    .eq('purpose', 'onboarding')
    .in('status', ['pending', 'opened', 'changes_requested'])
    .gt('expires_at', nowIso)
    .lte('expires_at', new Date(now.getTime() + REMINDER_WINDOW_MS).toISOString())
    .order('expires_at', { ascending: true })
    .limit(50);
  if (onbErr) result.errors.push(`reminder query (onboarding): ${onbErr.message}`);

  // (c) Offer invites still unanswered 48h after sending
  const { data: offers, error: offerErr } = await supabase
    .from('hrm_onboarding_invites')
    .select(cols)
    .eq('purpose', 'offer')
    .in('status', ['pending', 'opened'])
    .gt('expires_at', nowIso)
    .lte('sent_at', new Date(now.getTime() - OFFER_REMINDER_AFTER_MS).toISOString())
    .order('sent_at', { ascending: true })
    .limit(50);
  if (offerErr) result.errors.push(`reminder query (offer): ${offerErr.message}`);

  const due = [...(onboarding || []), ...(offers || [])].filter(inv => !reminderAlreadySent(inv));
  let attempted = 0;
  for (const invite of due) {
    if (attempted >= MAX_REMINDERS_PER_RUN || Date.now() > deadline) break;
    attempted++;
    try {
      await sendReminder(supabase, invite, now, result);
    } catch (err: any) {
      result.errors.push(`reminder ${invite.id}: ${err?.message || err}`);
    }
  }
}

// ─── (d) DPDP purge ──────────────────────────────────────────────────────────

/** Recursively lists every object path under `prefix` (no trailing slash) in the bucket. */
async function listStoragePaths(supabase: SupabaseClient, prefix: string, depth = 0): Promise<string[]> {
  if (depth > 5) return [];
  const paths: string[] = [];
  const pageSize = 100;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.storage.from(STORAGE_BUCKET).list(prefix, { limit: pageSize, offset });
    if (error) throw new Error(`storage list ${prefix}: ${error.message}`);
    if (!data || data.length === 0) break;
    for (const entry of data) {
      const full = `${prefix}/${entry.name}`;
      // Folders come back without an id / metadata
      if (!entry.id && !entry.metadata) {
        paths.push(...(await listStoragePaths(supabase, full, depth + 1)));
      } else {
        paths.push(full);
      }
    }
    if (data.length < pageSize) break;
  }
  return paths;
}

async function removeSubmissionFiles(supabase: SupabaseClient, submissionId: string): Promise<number> {
  const paths = await listStoragePaths(supabase, submissionId);
  let removed = 0;
  for (let i = 0; i < paths.length; i += 100) {
    const chunk = paths.slice(i, i + 100);
    const { error } = await supabase.storage.from(STORAGE_BUCKET).remove(chunk);
    if (error) throw new Error(`storage remove ${submissionId}: ${error.message}`);
    removed += chunk.length;
  }
  return removed;
}

async function purgeExpiredCandidateData(
  supabase: SupabaseClient,
  now: Date,
  deadline: number,
  result: HrmOnboardingAutomationResult,
) {
  const days = retentionDays();
  const cutoff = now.getTime() - days * DAY_MS;

  const { data: candidates, error } = await supabase
    .from('candidate_referrals')
    .select('id, onboarding_status, onboarding_submission_id, employee_user_id')
    .in('onboarding_status', PURGEABLE_CANDIDATE_STATUSES)
    .is('employee_user_id', null)
    .limit(500);
  if (error) {
    result.errors.push(`purge query: ${error.message}`);
    return;
  }

  let processed = 0;
  for (const cand of candidates || []) {
    if (processed >= MAX_PURGES_PER_RUN || Date.now() > deadline) break;
    try {
      // Self-service drafts only — never internal submissions or anything already verified/converted.
      const orFilter = cand.onboarding_submission_id
        ? `candidate_id.eq.${cand.id},id.eq.${cand.onboarding_submission_id}`
        : `candidate_id.eq.${cand.id}`;
      const { data: subs, error: subErr } = await supabase
        .from('onboarding_submissions')
        .select('id, status, source, updated_at, user_id, created_user_id')
        .eq('source', 'candidate_self_service')
        .or(orFilter);
      if (subErr) {
        result.errors.push(`purge submissions ${cand.id}: ${subErr.message}`);
        continue;
      }
      const purgeable = (subs || []).filter(s =>
        s.source === 'candidate_self_service'
        && s.status !== 'verified'
        && !s.user_id
        && !s.created_user_id,
      );
      if (purgeable.length === 0) continue;

      // Retention clock: most recent invite activity for this candidate (fallback: draft's own updated_at).
      const { data: lastInvite } = await supabase
        .from('hrm_onboarding_invites')
        .select('updated_at, status')
        .eq('candidate_id', cand.id)
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (lastInvite && ['verified', ...ACTIVE_INVITE_STATUSES].includes(lastInvite.status)) continue;
      const lastActivityMs = lastInvite?.updated_at
        ? new Date(lastInvite.updated_at).getTime()
        : Math.max(...purgeable.map(s => new Date(s.updated_at || 0).getTime()));
      if (!Number.isFinite(lastActivityMs) || lastActivityMs > cutoff) continue;

      processed++;
      for (const sub of purgeable) {
        const objectsRemoved = await removeSubmissionFiles(supabase, sub.id);

        const { error: delErr } = await supabase
          .from('onboarding_submissions')
          .delete()
          .eq('id', sub.id)
          .eq('source', 'candidate_self_service');
        if (delErr) {
          result.errors.push(`purge delete ${sub.id}: ${delErr.message}`);
          continue;
        }

        if (cand.onboarding_submission_id === sub.id) {
          await supabase.from('candidate_referrals').update({ onboarding_submission_id: null }).eq('id', cand.id);
        }
        // Drop any lingering OTP/session material on this candidate's invites.
        await supabase
          .from('hrm_onboarding_invites')
          .update({ otp_hash: null, otp_expires_at: null, session_token_hash: null, session_expires_at: null })
          .eq('candidate_id', cand.id);

        result.purged += 1;
        result.storageObjectsRemoved += objectsRemoved;
        await logActivity(supabase, cand.id, 'onboarding_data_purged', {
          submission_id: sub.id,
          candidate_status: cand.onboarding_status,
          retention_days: days,
          storage_objects_removed: objectsRemoved,
          reason: 'DPDP retention period elapsed',
        });
      }
    } catch (err: any) {
      result.errors.push(`purge ${cand.id}: ${err?.message || err}`);
    }
  }
}

// ─── Entry point ─────────────────────────────────────────────────────────────

export async function runHrmOnboardingAutomation(
  supabase: SupabaseClient,
  options: HrmOnboardingAutomationOptions = {},
): Promise<HrmOnboardingAutomationResult> {
  const now = options.now || new Date();
  const deadline = Date.now() + (options.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS);
  const result: HrmOnboardingAutomationResult = {
    expired: 0,
    remindersSent: 0,
    purged: 0,
    storageObjectsRemoved: 0,
    errors: [],
  };

  const steps: Array<[string, () => Promise<void>]> = [
    ['expire', () => expireInvites(supabase, now, result)],
    ['reminders', () => sendReminders(supabase, now, deadline, result)],
    ['purge', () => purgeExpiredCandidateData(supabase, now, deadline, result)],
  ];
  for (const [name, step] of steps) {
    if (name !== 'expire' && Date.now() > deadline) break;
    try {
      await step();
    } catch (err: any) {
      result.errors.push(`${name}: ${err?.message || err}`);
    }
  }

  if (result.errors.length) {
    console.warn('[HRM Onboarding Automation] Completed with errors:', result.errors);
  }
  return result;
}
