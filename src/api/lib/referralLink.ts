/**
 * Employee referral links for the public job-application page.
 *
 * A logged-in employee shares `#/public/apply?ref=<code>`; when a candidate applies through it the
 * application is recorded as that employee's referral. The code is
 *   <base64url(userId)>.<first 16 base64url chars of HMAC-SHA256(key, userId)>
 * with key = HMAC-SHA256(SUPABASE_SERVICE_ROLE_KEY, 'hrm-referral-link-v1'), so a candidate cannot
 * swap in another employee's id, and no extra secret has to be configured. Rotating the service-role
 * key invalidates every shared link (applications through an old link become normal applications).
 */
import { Request, Response } from 'express';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';
import { APP_URL } from './candidateToken.js';

dotenv.config();
dotenv.config({ path: '.env.local' });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAC_LEN = 16;

/** HMAC-SHA256(SUPABASE_SERVICE_ROLE_KEY, label): a per-purpose secret derived from the service key. */
export function deriveServerSecret(label: string): Buffer {
  const master = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!master) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  return crypto.createHmac('sha256', master).update(label).digest();
}

const mac = (userId: string) =>
  crypto.createHmac('sha256', deriveServerSecret('hrm-referral-link-v1'))
    .update(userId).digest('base64url').slice(0, MAC_LEN);

export function signReferralCode(userId: string): string {
  return `${Buffer.from(userId, 'utf8').toString('base64url')}.${mac(userId)}`;
}

/** Returns the referring user's id if `code` is a genuine referral code, else null. Never throws. */
export function verifyReferralCode(code: unknown): string | null {
  try {
    if (typeof code !== 'string' || code.length > 100) return null;
    const [idPart, macPart, extra] = code.trim().split('.');
    if (!idPart || !macPart || extra !== undefined || macPart.length !== MAC_LEN) return null;
    if (!/^[A-Za-z0-9_-]+$/.test(idPart) || !/^[A-Za-z0-9_-]+$/.test(macPart)) return null;
    const userId = Buffer.from(idPart, 'base64url').toString('utf8');
    if (!UUID_RE.test(userId)) return null;
    const expected = Buffer.from(mac(userId));
    const given = Buffer.from(macPart);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
    return userId.toLowerCase();
  } catch {
    return null;
  }
}

export interface ReferrerUser { id: string; name: string; phone: string; role: string }

/** Active (not blocked, not left, verified) user behind a referral code, or null. */
export async function resolveReferrer(supabase: any, code: unknown): Promise<ReferrerUser | null> {
  if (code === undefined || code === null || code === '') return null;
  const userId = verifyReferralCode(code);
  if (!userId) {
    console.warn('[referralLink] ignoring invalid referral code');
    return null;
  }
  const { data: user, error } = await supabase
    .from('users').select('id, name, phone, role_id, is_blocked, left_date').eq('id', userId).maybeSingle();
  if (error) {
    console.error('[referralLink] referrer lookup failed:', error.message);
    return null;
  }
  if (!user || user.is_blocked || user.left_date || !user.role_id || user.role_id === 'unverified') {
    console.warn('[referralLink] referral code for an inactive or unknown user ignored');
    return null;
  }
  return { id: user.id, name: String(user.name || '').trim(), phone: String(user.phone || ''), role: String(user.role_id) };
}

export const firstName = (name: string) => (name.trim().split(/\s+/)[0] || '').slice(0, 40);

// ─── GET /api/hrm/referral-link (any authenticated, active user) ─────────────

let adminClient: any = null;
const getAdmin = () => {
  if (!adminClient) {
    adminClient = createClient(
      process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '',
      process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    );
  }
  return adminClient;
};

export const getReferralLink = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.id;
    if (!userId) return res.status(401).json({ error: 'Not authenticated', code: 'unauthorized' });
    const { data: user, error } = await getAdmin()
      .from('users').select('id, role_id, is_blocked, left_date').eq('id', userId).maybeSingle();
    if (error) throw error;
    if (!user || user.is_blocked || user.left_date || !user.role_id || user.role_id === 'unverified') {
      return res.status(403).json({ error: 'Only active employees can share referral links', code: 'forbidden' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ ref: signReferralCode(user.id), applyUrlBase: `${APP_URL}/#/public/apply` });
  } catch (err: any) {
    console.error('[referralLink] getReferralLink:', err?.message || err);
    res.status(500).json({ error: 'Something went wrong. Please try again.', code: 'server_error' });
  }
};
