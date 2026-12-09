/**
 * ALTCHA (MIT, self-hosted proof-of-work, no third-party service) for the public job-application
 * endpoints. The browser widget fetches a signed challenge from GET /api/hrm/public/apply/challenge,
 * solves it, and sends the base64 payload as `altcha` in the JSON body of the protected POSTs.
 *
 * Each payload is single use: the challenge signature is recorded in hrm_altcha_used (service-role
 * only) and a second use is rejected. HMAC secrets are derived from SUPABASE_SERVICE_ROLE_KEY with the
 * label 'hrm-altcha-v1', so nothing new has to be configured.
 *
 * Server-to-server callers (the e2e script) may skip the check ONLY by sending the header
 * `x-internal-api-key` equal to INTERNAL_API_KEY (constant-time compare). No body field can skip it.
 */
import { Request } from 'express';
import crypto from 'crypto';
import { createChallenge, verifySolution, randomInt, type Challenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import { deriveServerSecret } from './referralLink.js';

const ALGORITHM = 'PBKDF2/SHA-256';
// Each attempt is one 1000-iteration PBKDF2; ~2k–6k attempts → roughly 1–3 s in a phone browser.
const COST = 1000;
const COUNTER_MIN = 2000;
const COUNTER_MAX = 6000;
const TTL_SECONDS = 30 * 60;
const MAX_PAYLOAD_CHARS = 8000;

const secrets = () => ({
  hmacSignatureSecret: deriveServerSecret('hrm-altcha-v1').toString('hex'),
  hmacKeySignatureSecret: deriveServerSecret('hrm-altcha-v1:key').toString('hex'),
});

export async function createApplyChallenge(): Promise<Challenge> {
  return createChallenge({
    algorithm: ALGORITHM,
    cost: COST,
    counter: randomInt(COUNTER_MAX, COUNTER_MIN),
    deriveKey,
    expiresAt: Math.floor(Date.now() / 1000) + TTL_SECONDS,
    ...secrets(),
  });
}

/** True only when the x-internal-api-key header matches INTERNAL_API_KEY (constant time). */
export function isInternalCaller(req: Request): boolean {
  const expected = process.env.INTERNAL_API_KEY || '';
  const given = req.headers['x-internal-api-key'];
  if (!expected || typeof given !== 'string' || !given) return false;
  const a = crypto.createHash('sha256').update(expected).digest();
  const b = crypto.createHash('sha256').update(given).digest();
  return crypto.timingSafeEqual(a, b);
}

export type AltchaCheck = 'ok' | 'missing' | 'invalid' | 'expired' | 'replayed';

/**
 * Verifies the `altcha` payload in the request body and burns it. Throws only on storage errors
 * (callers return a generic 500 — fail closed).
 */
export async function checkApplyAltcha(supabase: any, req: Request): Promise<AltchaCheck> {
  if (isInternalCaller(req)) return 'ok';
  const raw = (req.body || {}).altcha;
  if (typeof raw !== 'string' || !raw) return 'missing';
  if (raw.length > MAX_PAYLOAD_CHARS) return 'invalid';

  let payload: any;
  try {
    payload = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
  } catch {
    return 'invalid';
  }
  const challenge = payload?.challenge;
  const solution = payload?.solution;
  if (!challenge || typeof challenge !== 'object' || !challenge.parameters || typeof challenge.signature !== 'string'
    || !solution || typeof solution !== 'object') {
    return 'invalid';
  }
  if (challenge.parameters.algorithm !== ALGORITHM || !Number.isFinite(challenge.parameters.expiresAt)) return 'invalid';

  let result;
  try {
    result = await verifySolution({
      challenge: { parameters: challenge.parameters, signature: challenge.signature },
      solution: { counter: solution.counter, derivedKey: solution.derivedKey },
      deriveKey,
      ...secrets(),
    });
  } catch {
    return 'invalid';
  }
  if (result.expired) return 'expired';
  if (!result.verified) return 'invalid';

  // Single use: the primary key rejects a second insert of the same signature.
  const { error } = await supabase.from('hrm_altcha_used').insert({
    signature: challenge.signature.slice(0, 200),
    expires_at: new Date(challenge.parameters.expiresAt * 1000).toISOString(),
  });
  if (error) {
    if (error.code === '23505') return 'replayed';
    throw new Error(`hrm_altcha_used insert failed: ${error.message}`);
  }
  // Opportunistic cleanup of burned challenges that have expired anyway.
  if (Math.random() < 0.05) {
    supabase.from('hrm_altcha_used').delete().lt('expires_at', new Date().toISOString())
      .then(({ error: delErr }: any) => delErr && console.warn('[altcha] cleanup failed:', delErr.message));
  }
  return 'ok';
}

export const ALTCHA_MESSAGES: Record<Exclude<AltchaCheck, 'ok'>, string> = {
  missing: 'Please complete the "I\'m not a robot" check.',
  invalid: 'The "I\'m not a robot" check failed. Please try again.',
  expired: 'The "I\'m not a robot" check expired. Please try again.',
  replayed: 'The "I\'m not a robot" check was already used. Please try again.',
};
