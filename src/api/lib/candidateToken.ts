/**
 * Candidate token / OTP / session helpers for the public candidate self-onboarding flow.
 * See docs/candidate-onboarding/CONTRACT.md §2.
 *
 * Raw tokens, OTPs and session tokens are never stored — only their SHA-256 hashes.
 */
import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Request, Response, NextFunction } from 'express';

export type InvitePurpose = 'offer' | 'onboarding';
export type InviteStatus =
  | 'pending' | 'opened' | 'submitted' | 'changes_requested' | 'verified'
  | 'accepted' | 'declined' | 'expired' | 'revoked';

export const ACTIVE_INVITE_STATUSES: InviteStatus[] = ['pending', 'opened', 'changes_requested'];

const DEFAULT_TTL_DAYS = 7;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_SENDS_PER_HOUR = 3;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

export const APP_URL = (process.env.APP_URL || process.env.VITE_APP_URL || 'https://app.paradigmfms.com').replace(/\/+$/, '');

export function generateRawToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function buildPublicLink(purpose: InvitePurpose, rawToken: string): string {
  return `${APP_URL}/#/public/${purpose === 'offer' ? 'offer' : 'onboarding'}/${rawToken}`;
}

function addDays(days: number): string {
  return new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();
}

export interface CreateInviteInput {
  candidateId: string;
  purpose: InvitePurpose;
  email: string;
  mobile?: string | null;
  submissionId?: string | null;
  letterId?: string | null;
  sentBy?: string | null;
  ttlDays?: number;
}

/** Revokes any active invite of the same purpose for the candidate, then creates a fresh one. */
export async function createInvite(supabase: SupabaseClient, input: CreateInviteInput) {
  await supabase
    .from('hrm_onboarding_invites')
    .update({ status: 'revoked', session_token_hash: null, updated_at: new Date().toISOString() })
    .eq('candidate_id', input.candidateId)
    .eq('purpose', input.purpose)
    .in('status', ACTIVE_INVITE_STATUSES);

  const rawToken = generateRawToken();
  const now = new Date().toISOString();
  const { data: invite, error } = await supabase
    .from('hrm_onboarding_invites')
    .insert({
      candidate_id: input.candidateId,
      purpose: input.purpose,
      email: input.email,
      mobile: input.mobile || null,
      submission_id: input.submissionId || null,
      letter_id: input.letterId || null,
      sent_by: input.sentBy || null,
      token_hash: hashToken(rawToken),
      status: 'pending',
      expires_at: addDays(input.ttlDays || DEFAULT_TTL_DAYS),
      sent_at: now,
    })
    .select('*')
    .single();
  if (error) throw new Error(`Failed to create invite: ${error.message}`);
  return { invite, rawToken };
}

/** Issues a new token for an existing invite (old link stops working). Keeps 'changes_requested'. */
export async function rotateInviteToken(supabase: SupabaseClient, inviteId: string, ttlDays?: number) {
  const { data: current, error: readErr } = await supabase
    .from('hrm_onboarding_invites').select('*').eq('id', inviteId).single();
  if (readErr || !current) throw new Error('Invite not found');

  const rawToken = generateRawToken();
  const nextStatus: InviteStatus = current.status === 'changes_requested' ? 'changes_requested' : 'pending';
  const { data: invite, error } = await supabase
    .from('hrm_onboarding_invites')
    .update({
      token_hash: hashToken(rawToken),
      status: nextStatus,
      expires_at: addDays(ttlDays || DEFAULT_TTL_DAYS),
      resend_count: (current.resend_count || 0) + 1,
      sent_at: new Date().toISOString(),
      session_token_hash: null,
      session_expires_at: null,
      otp_hash: null,
      otp_expires_at: null,
      otp_attempts: 0,
      updated_at: new Date().toISOString(),
    })
    .eq('id', inviteId)
    .select('*')
    .single();
  if (error) throw new Error(`Failed to rotate invite: ${error.message}`);
  return { invite, rawToken };
}

export type ResolveErrorCode = 'invalid' | 'expired' | 'revoked' | 'used';

export async function resolveInvite(
  supabase: SupabaseClient,
  rawToken: string,
  opts: { allowStatuses?: InviteStatus[]; purpose?: InvitePurpose } = {},
): Promise<{ invite: any; error?: undefined; code?: undefined } | { invite?: undefined; error: string; code: ResolveErrorCode }> {
  if (!rawToken || rawToken.length < 20 || rawToken.length > 200) {
    return { error: 'Invalid link', code: 'invalid' };
  }
  const { data: invite } = await supabase
    .from('hrm_onboarding_invites')
    .select('*')
    .eq('token_hash', hashToken(rawToken))
    .maybeSingle();

  if (!invite) return { error: 'Invalid link', code: 'invalid' };
  if (opts.purpose && invite.purpose !== opts.purpose) return { error: 'Invalid link', code: 'invalid' };
  if (invite.status === 'revoked') return { error: 'This link has been revoked', code: 'revoked' };

  const allowed = opts.allowStatuses || ACTIVE_INVITE_STATUSES;
  if (!allowed.includes(invite.status)) {
    if (invite.status === 'expired') return { error: 'This link has expired', code: 'expired' };
    return { error: 'This link has already been used', code: 'used' };
  }
  if (new Date(invite.expires_at).getTime() <= Date.now()) {
    if (ACTIVE_INVITE_STATUSES.includes(invite.status)) {
      await supabase.from('hrm_onboarding_invites')
        .update({ status: 'expired', updated_at: new Date().toISOString() }).eq('id', invite.id);
    }
    return { error: 'This link has expired', code: 'expired' };
  }
  return { invite };
}

/** Generic fixed-window rate limiter backed by public.public_rate_limits. Returns true if allowed. */
export async function rateLimit(supabase: SupabaseClient, key: string, limit: number, windowSeconds: number): Promise<boolean> {
  try {
    const now = Date.now();
    const { data: row } = await supabase.from('public_rate_limits').select('*').eq('key', key).maybeSingle();
    if (!row || now - new Date(row.window_start).getTime() > windowSeconds * 1000) {
      await supabase.from('public_rate_limits')
        .upsert({ key, window_start: new Date(now).toISOString(), count: 1 }, { onConflict: 'key' });
      return true;
    }
    if (row.count >= limit) return false;
    await supabase.from('public_rate_limits').update({ count: row.count + 1 }).eq('key', key);
    return true;
  } catch (err) {
    // Fail open on limiter storage errors: token + OTP checks still protect the data.
    console.error('[rateLimit] storage error:', err);
    return true;
  }
}

export async function issueOtp(supabase: SupabaseClient, invite: any): Promise<{ otp: string } | { error: string; code: 'rate_limited' }> {
  const now = Date.now();
  const windowStart = invite.otp_window_start ? new Date(invite.otp_window_start).getTime() : 0;
  const inWindow = now - windowStart < 3600 * 1000;
  const sentCount = inWindow ? (invite.otp_sent_count || 0) : 0;
  if (sentCount >= OTP_MAX_SENDS_PER_HOUR) {
    return { error: 'Too many codes requested. Try again later.', code: 'rate_limited' };
  }
  const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  // Compare-and-set on the stored send counter so parallel requests cannot exceed the hourly cap
  // (each new OTP also resets otp_attempts, so uncapped sends would multiply the guess budget).
  let upd = supabase.from('hrm_onboarding_invites').update({
    otp_hash: hashToken(`${invite.id}:${otp}`),
    otp_expires_at: new Date(now + OTP_TTL_MS).toISOString(),
    otp_attempts: 0,
    otp_sent_count: sentCount + 1,
    otp_window_start: inWindow ? invite.otp_window_start : new Date(now).toISOString(),
    updated_at: new Date().toISOString(),
  }).eq('id', invite.id);
  upd = invite.otp_sent_count == null ? upd.is('otp_sent_count', null) : upd.eq('otp_sent_count', invite.otp_sent_count);
  const { data: stored, error } = await upd.select('id');
  if (error) throw new Error(`Failed to store OTP: ${error.message}`);
  if (!stored || stored.length === 0) {
    return { error: 'Too many codes requested. Try again later.', code: 'rate_limited' };
  }
  return { otp };
}

export async function verifyOtp(
  supabase: SupabaseClient, invite: any, otp: string,
): Promise<{ sessionToken: string; expiresAt: string } | { error: string; code: 'invalid_otp' | 'otp_expired' | 'too_many_attempts' }> {
  if (!invite.otp_hash || !invite.otp_expires_at) return { error: 'Request a new code', code: 'otp_expired' };
  if ((invite.otp_attempts || 0) >= OTP_MAX_ATTEMPTS) return { error: 'Too many attempts. Request a new code.', code: 'too_many_attempts' };
  if (new Date(invite.otp_expires_at).getTime() <= Date.now()) return { error: 'Code expired. Request a new code.', code: 'otp_expired' };

  // Atomically claim one attempt BEFORE comparing (compare-and-set on the attempt counter and the
  // current OTP hash) so parallel guesses cannot all read the same counter and bypass the limit.
  const attempts = invite.otp_attempts || 0;
  let claim = supabase.from('hrm_onboarding_invites')
    .update({ otp_attempts: attempts + 1 })
    .eq('id', invite.id)
    .eq('otp_hash', invite.otp_hash);
  claim = invite.otp_attempts == null ? claim.is('otp_attempts', null) : claim.eq('otp_attempts', attempts);
  const { data: claimed, error: claimErr } = await claim.select('id');
  if (claimErr) throw new Error(`Failed to record OTP attempt: ${claimErr.message}`);
  if (!claimed || claimed.length === 0) {
    // Lost a race with another attempt (or the code was re-issued): make the caller retry.
    return { error: 'Incorrect code', code: 'invalid_otp' };
  }

  const ok = safeEqualHex(hashToken(`${invite.id}:${String(otp || '').trim()}`), invite.otp_hash);
  if (!ok) {
    return { error: 'Incorrect code', code: 'invalid_otp' };
  }

  const sessionToken = generateRawToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  const now = new Date().toISOString();
  const patch: Record<string, any> = {
    session_token_hash: hashToken(sessionToken),
    session_expires_at: expiresAt,
    otp_hash: null,
    otp_expires_at: null,
    otp_attempts: 0,
    otp_verified_at: now,
    updated_at: now,
  };
  if (invite.status === 'pending') {
    patch.status = 'opened';
    patch.opened_at = now;
  }
  const { error } = await supabase.from('hrm_onboarding_invites').update(patch).eq('id', invite.id);
  if (error) throw new Error(`Failed to start session: ${error.message}`);
  return { sessionToken, expiresAt };
}

export function requireCandidateSession(invite: any, sessionTokenHeader: string | undefined | null): boolean {
  if (!sessionTokenHeader || !invite?.session_token_hash || !invite?.session_expires_at) return false;
  if (new Date(invite.session_expires_at).getTime() <= Date.now()) return false;
  return safeEqualHex(hashToken(sessionTokenHeader), invite.session_token_hash);
}

const RESOLVE_HTTP: Record<ResolveErrorCode, number> = { invalid: 404, expired: 410, revoked: 410, used: 410 };

/**
 * Express middleware factory for session-protected public endpoints.
 * Attaches the resolved invite as `req.candidateInvite`.
 */
export function expressCandidateGuard(
  getSupabase: () => SupabaseClient,
  purpose: InvitePurpose,
  opts: { allowStatuses?: InviteStatus[] } = {},
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const supabase = getSupabase();
      const result = await resolveInvite(supabase, req.params.token, { purpose, allowStatuses: opts.allowStatuses });
      if (!result.invite) {
        return res.status(RESOLVE_HTTP[result.code]).json({ error: result.error, code: result.code });
      }
      const header = req.headers['x-candidate-session'];
      const sessionToken = Array.isArray(header) ? header[0] : header;
      if (!requireCandidateSession(result.invite, sessionToken)) {
        return res.status(401).json({ error: 'Verification required', code: 'session_required' });
      }
      (req as any).candidateInvite = result.invite;
      next();
    } catch (err: any) {
      console.error('[candidateGuard]', err);
      res.status(500).json({ error: 'Internal error' });
    }
  };
}

export function maskEmail(email?: string | null): string {
  if (!email || !email.includes('@')) return '';
  const [user, domain] = email.split('@');
  const visible = user.slice(0, Math.min(2, user.length));
  return `${visible}${'*'.repeat(Math.max(1, user.length - visible.length))}@${domain}`;
}

export function maskMobile(mobile?: string | null): string {
  if (!mobile) return '';
  const digits = String(mobile).replace(/\D/g, '');
  if (digits.length < 4) return '';
  return `${'*'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
}
