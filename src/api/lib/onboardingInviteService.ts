/**
 * Shared helper used by both the public offer-accept flow and the authenticated HR API
 * to create (or reuse) a candidate self-service onboarding draft and email the candidate
 * their onboarding link. See docs/candidate-onboarding/CONTRACT.md §4/§5.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { createInvite, buildPublicLink } from './candidateToken.js';
import { sendHrmOnboardingEmail } from './hrmOnboardingEmails.js';

export interface CreateDraftAndSendInput {
  candidateId: string;
  email?: string | null;
  sentBy?: string | null;
  ttlDays?: number;
  /** Extra fields merged into the `onboarding_link_sent` activity payload (e.g. HR override reason). */
  logPayload?: Record<string, any>;
}

export function splitCandidateName(fullName?: string | null): { firstName: string; lastName: string } {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: '', lastName: '' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

/** Best-effort insert into hrm_activity_feed (mirrors the insert shape in hrm.controller.ts). */
export async function logHrmActivity(
  supabase: SupabaseClient,
  candidateId: string,
  type: string,
  payload: Record<string, any> = {},
  actorId: string | null = null,
) {
  try {
    const { error } = await supabase.from('hrm_activity_feed').insert({
      candidate_id: candidateId,
      actor_id: actorId,
      type,
      payload,
    });
    if (error) console.warn(`[HRM Activity] Failed to log ${type}:`, error.message);
  } catch (err: any) {
    console.warn(`[HRM Activity] Failed to log ${type}:`, err?.message || err);
  }
}

/**
 * Loads the candidate, reuses or creates the self-service onboarding draft, issues a fresh
 * onboarding invite (revoking any prior active one), emails the link and updates the
 * candidate's onboarding status to 'invited'.
 *
 * Email delivery failures do NOT throw: the invite is already saved, so the caller gets
 * `emailSent: false` plus the link (HR can share it manually or resend). Any other failure throws.
 */
export async function createDraftAndSendOnboardingInvite(
  supabase: SupabaseClient,
  { candidateId, email, sentBy, ttlDays, logPayload }: CreateDraftAndSendInput,
): Promise<{ invite: any; link: string; submissionId: string; emailSent: boolean }> {
  const { data: candidate, error: candErr } = await supabase
    .from('candidate_referrals')
    .select('*')
    .eq('id', candidateId)
    .single();
  if (candErr || !candidate) throw new Error('Candidate not found');

  const targetEmail = String(email || candidate.candidate_email || '').trim();
  if (!targetEmail || !targetEmail.includes('@')) {
    throw new Error('Candidate email address is required to send the onboarding link');
  }

  // 1. Reuse the existing draft if it still exists, otherwise create one.
  let submissionId: string | null = candidate.onboarding_submission_id || null;
  if (submissionId) {
    const { data: existing } = await supabase
      .from('onboarding_submissions')
      .select('id')
      .eq('id', submissionId)
      .maybeSingle();
    if (!existing) submissionId = null;
  }

  if (!submissionId) {
    const { firstName, lastName } = splitCandidateName(candidate.candidate_name);
    const { data: created, error: insertErr } = await supabase
      .from('onboarding_submissions')
      .insert({
        status: 'draft',
        enrollment_date: new Date().toISOString().split('T')[0],
        source: 'candidate_self_service',
        candidate_id: candidateId,
        review_round: 0,
        user_id: null,
        created_user_id: null,
        personal: {
          first_name: firstName,
          last_name: lastName,
          email: targetEmail,
          mobile: candidate.candidate_mobile || '',
        },
        organization: {
          designation: candidate.candidate_role || '',
          joining_date: candidate.confirmed_joining_date || candidate.joining_date || '',
        },
      })
      .select('id')
      .single();
    if (insertErr || !created) {
      throw new Error(`Failed to create onboarding draft: ${insertErr?.message || 'unknown error'}`);
    }
    submissionId = created.id as string;
  }

  // 2. Invite + link.
  const { invite, rawToken } = await createInvite(supabase, {
    candidateId,
    purpose: 'onboarding',
    email: targetEmail,
    mobile: candidate.candidate_mobile || null,
    submissionId,
    sentBy: sentBy || null,
    ttlDays,
  });
  const link = buildPublicLink('onboarding', rawToken);

  // 3. Candidate update (before emailing so a mail failure does not leave stale state).
  await supabase
    .from('candidate_referrals')
    .update({ onboarding_submission_id: submissionId, onboarding_status: 'invited' })
    .eq('id', candidateId);

  // 4. HR contact for the email body.
  let hrContact = process.env.HR_CONTACT_EMAIL || '';
  if (candidate.assigned_hr_id) {
    const { data: hr } = await supabase
      .from('users')
      .select('name, email')
      .eq('id', candidate.assigned_hr_id)
      .maybeSingle();
    if (hr?.email) hrContact = hr.name ? `${hr.name} (${hr.email})` : hr.email;
  }

  let emailSent = false;
  try {
    await sendHrmOnboardingEmail(supabase, {
      to: targetEmail,
      kind: 'onboarding_invite',
      vars: {
        candidate_name: candidate.candidate_name || '',
        candidate_role: candidate.candidate_role || '',
        link,
        expires_at: invite.expires_at,
        hr_contact: hrContact,
        joining_date: candidate.confirmed_joining_date || candidate.joining_date || '',
      },
    });
    emailSent = true;
  } catch (mailErr: any) {
    console.error(`[OnboardingInvite] onboarding_invite email to ${targetEmail} failed:`, mailErr?.message || mailErr);
  }

  await logHrmActivity(
    supabase,
    candidateId,
    'onboarding_link_sent',
    {
      invite_id: invite.id,
      submission_id: submissionId,
      email: targetEmail,
      expires_at: invite.expires_at,
      email_sent: emailSent,
      ...(logPayload || {}),
    },
    sentBy || null,
  );

  return { invite, link, submissionId, emailSent };
}
