/**
 * Branded emails for the candidate self-onboarding flow.
 * See docs/candidate-onboarding/CONTRACT.md §3.
 *
 * HR can override any built-in template by creating an active row in `email_templates`
 * named `hrm_<kind>` (e.g. `hrm_offer_invite`). Overrides use `{{var}}` placeholders in
 * `subject_template` / `body_template`. All values are HTML-escaped except `link`.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendEmailLogic } from '../../../api/send-email.js';
import { HRM_COMPANY_NAME } from './hrmBrand.js';

export type HrmOnboardingEmailKind =
  | 'offer_invite'
  | 'onboarding_invite'
  | 'otp'
  | 'changes_requested'
  | 'reminder'
  | 'verified_welcome'
  // ── Hiring pipeline (ATS feedback + interview scheduling) ──
  | 'interview_shortlisted'
  | 'application_on_hold'
  | 'interview_cleared'
  | 'interview_scheduled'
  | 'interview_rescheduled'
  | 'interview_cancelled';

export interface HrmOnboardingReviewCommentVar {
  stepKey?: string;
  fieldKey?: string | null;
  comment: string;
}

export interface HrmOnboardingEmailVars {
  /** offer_invite: the offer letter PDF is attached to this email */
  letter_attached?: boolean | null;
  candidate_name?: string | null;
  candidate_role?: string | null;
  link?: string | null;
  /** ISO timestamp or preformatted string */
  expires_at?: string | null;
  hr_contact?: string | null;
  /** ISO date or preformatted string */
  joining_date?: string | null;
  /** Free text or list of review comments (changes_requested) */
  comments?: string | HrmOnboardingReviewCommentVar[] | null;
  otp?: string | null;
  /** Optional: which link a reminder is for (defaults to onboarding) */
  purpose?: 'offer' | 'onboarding' | null;
  /** interview_*: ISO timestamp of the interview (rendered in IST) */
  interview_at?: string | null;
  interview_duration_mins?: number | null;
  interview_mode?: 'in_person' | 'phone' | 'video' | null;
  /** Address or meeting link */
  interview_location?: string | null;
  interviewer_name?: string | null;
}

const INTERVIEW_MODE_LABELS: Record<string, string> = {
  in_person: 'In person',
  phone: 'Phone call',
  video: 'Video call',
};

const BRAND_GREEN = '#006B3F';
const BRAND_DARK = '#064e3b';
const COMPANY = HRM_COMPANY_NAME;
const LOGO_URL = 'https://app.paradigmfms.com/paradigm-logo.png';

const STEP_LABELS: Record<string, string> = {
  personal: 'Personal Details',
  address: 'Address',
  organization: 'Organization',
  family: 'Family',
  education: 'Education',
  bank: 'Bank Details',
  uan: 'UAN / PF',
  esi: 'ESI',
  gmc: 'Group Medical Cover',
  uniforms: 'Uniforms',
  documents: 'Documents',
  policies: 'Policies',
  biometrics: 'Biometrics',
};

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Only http(s) links are allowed into href attributes. */
function safeLink(link?: string | null): string {
  const raw = String(link || '').trim();
  if (!/^https?:\/\//i.test(raw)) return '';
  return raw.replace(/"/g, '%22').replace(/</g, '%3C').replace(/>/g, '%3E');
}

function formatDateTime(value?: string | null): string {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return String(value);
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: true,
    }).format(d) + ' IST';
  } catch {
    return d.toISOString();
  }
}

function formatDate(value?: string | null): string {
  if (!value) return '';
  // Plain dates (yyyy-MM-dd) are rendered without timezone shifting
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : new Date(value);
  if (isNaN(d.getTime())) return String(value);
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: m ? 'UTC' : 'Asia/Kolkata', day: '2-digit', month: 'long', year: 'numeric',
    }).format(d);
  } catch {
    return String(value);
  }
}

/** Escaped, display-ready values for every var. `link` stays raw (but must be http/https). */
function prepareVars(vars: HrmOnboardingEmailVars) {
  const comments = vars.comments;
  let commentsHtml = '';
  let commentsText = '';
  if (Array.isArray(comments)) {
    const items = comments.filter(c => c && c.comment);
    commentsHtml = items.length
      ? `<ul style="margin:0;padding-left:18px;">${items.map(c => {
          const step = c.stepKey ? (STEP_LABELS[c.stepKey] || c.stepKey) : '';
          const label = [step, c.fieldKey].filter(Boolean).join(' › ');
          return `<li style="margin:0 0 8px 0;">${label ? `<strong>${escapeHtml(label)}:</strong> ` : ''}${escapeHtml(c.comment)}</li>`;
        }).join('')}</ul>`
      : '';
    commentsText = items.map(c => `${c.stepKey ? `${STEP_LABELS[c.stepKey] || c.stepKey}: ` : ''}${c.comment}`).join('; ');
  } else if (comments) {
    commentsHtml = escapeHtml(comments).replace(/\r?\n/g, '<br>');
    commentsText = String(comments);
  }

  return {
    candidate_name: escapeHtml(vars.candidate_name || 'Candidate'),
    candidate_role: escapeHtml(vars.candidate_role || ''),
    link: safeLink(vars.link),
    expires_at: escapeHtml(formatDateTime(vars.expires_at)),
    hr_contact: escapeHtml(vars.hr_contact || ''),
    joining_date: escapeHtml(formatDate(vars.joining_date)),
    comments: commentsHtml,
    comments_text: escapeHtml(commentsText),
    otp: escapeHtml(String(vars.otp || '').replace(/\D/g, '').slice(0, 6)),
    interview_at: escapeHtml(formatDateTime(vars.interview_at)),
    interview_duration: vars.interview_duration_mins ? `${Math.round(Number(vars.interview_duration_mins)) || ''} minutes` : '',
    interview_mode: escapeHtml(INTERVIEW_MODE_LABELS[String(vars.interview_mode || '')] || ''),
    interview_location: interviewLocationHtml(vars.interview_location),
    interviewer_name: escapeHtml(vars.interviewer_name || ''),
  };
}

/** Meeting links become clickable (http/https only); addresses are escaped with line breaks kept. */
function interviewLocationHtml(location?: string | null): string {
  const raw = String(location || '').trim();
  if (!raw) return '';
  const href = safeLink(raw);
  if (href) return `<a href="${href}" target="_blank" rel="noopener" style="color:${BRAND_GREEN};word-break:break-all;">${escapeHtml(raw)}</a>`;
  return escapeHtml(raw).replace(/\r?\n/g, '<br>');
}

type Prepared = ReturnType<typeof prepareVars>;

// ─── Layout ──────────────────────────────────────────────────────────────────

function ctaButton(label: string, href: string): string {
  if (!href) return '';
  return `
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:28px auto;">
    <tr>
      <td align="center" bgcolor="${BRAND_GREEN}" style="border-radius:10px;">
        <a href="${href}" target="_blank" rel="noopener"
           style="display:inline-block;padding:14px 32px;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;background:${BRAND_GREEN};">
          ${escapeHtml(label)}
        </a>
      </td>
    </tr>
  </table>
  <p style="margin:0 0 4px 0;font-size:12px;color:#64748b;">If the button doesn't work, copy and paste this link into your browser:</p>
  <p style="margin:0 0 8px 0;font-size:12px;word-break:break-all;"><a href="${href}" style="color:${BRAND_GREEN};">${escapeHtml(href)}</a></p>`;
}

function infoRow(label: string, value: string): string {
  if (!value) return '';
  return `<tr>
    <td style="padding:6px 0;font-size:13px;color:#64748b;width:40%;vertical-align:top;">${escapeHtml(label)}</td>
    <td style="padding:6px 0;font-size:14px;color:#0f172a;font-weight:600;vertical-align:top;">${value}</td>
  </tr>`;
}

function infoTable(rows: string[]): string {
  const body = rows.filter(Boolean).join('');
  if (!body) return '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
    style="margin:20px 0;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 16px;">${body}</table>`;
}

function layout(opts: { preheader: string; heading: string; body: string; v: Prepared }): string {
  const { preheader, heading, body, v } = opts;
  const contact = v.hr_contact
    ? `<p style="margin:16px 0 0 0;font-size:13px;color:#475569;">Questions? Reach HR at <strong>${v.hr_contact}</strong>.</p>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<title>${escapeHtml(heading)}</title>
<style>
  @media only screen and (max-width: 620px) {
    .container { width: 100% !important; border-radius: 0 !important; }
    .content { padding: 24px 18px !important; }
    .otp { font-size: 30px !important; letter-spacing: 8px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f1f5f9;">
  <tr>
    <td align="center" style="padding:24px 12px;">
      <table role="presentation" class="container" width="600" cellpadding="0" cellspacing="0" border="0"
        style="width:600px;max-width:600px;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
        <tr>
          <td style="background:${BRAND_DARK};background:linear-gradient(135deg, ${BRAND_DARK} 0%, ${BRAND_GREEN} 100%);padding:24px 32px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#ffffff;">
                  <img src="${LOGO_URL}" alt="Paradigm" height="36" style="height:36px;display:inline-block;vertical-align:middle;border:0;">
                  <span style="font-size:20px;font-weight:800;letter-spacing:-0.3px;vertical-align:middle;margin-left:6px;">PARADIGM</span>
                </td>
                <td align="right" style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#d1fae5;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1px;">
                  HR Onboarding
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td class="content" style="padding:32px;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#334155;font-size:15px;line-height:1.6;">
            <h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;color:#0f172a;">${escapeHtml(heading)}</h1>
            ${body}
            ${contact}
            <p style="margin:24px 0 0 0;">Best regards,<br><strong>HR Operations Team</strong><br>${COMPANY}</p>
          </td>
        </tr>
        <tr>
          <td style="padding:16px 32px;background:#f8fafc;border-top:1px solid #e2e8f0;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:11px;color:#94a3b8;line-height:1.5;">
            This link is personal to you. Do not forward this email. ${COMPANY} will never ask for your password or OTP over phone or email.
            Your information is processed in accordance with India's Digital Personal Data Protection Act, 2023.
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

// ─── Built-in templates ──────────────────────────────────────────────────────

function builtIn(kind: HrmOnboardingEmailKind, v: Prepared, rawVars: HrmOnboardingEmailVars): { subject: string; html: string } {
  // Subjects are plain text (not HTML) — use raw values without HTML escaping, but strip line breaks.
  const plain = (s?: string | null) => String(s || '').replace(/[\r\n]+/g, ' ').trim();
  const name = plain(rawVars.candidate_name) || 'Candidate';
  const role = plain(rawVars.candidate_role);
  const roleHtml = v.candidate_role ? ` for the role of <strong>${v.candidate_role}</strong>` : '';
  const expiryRow = infoRow('Link valid until', v.expires_at);

  switch (kind) {
    case 'offer_invite':
      return {
        subject: `Your offer from ${COMPANY}${role ? ` — ${role}` : ''}`,
        html: layout({
          v,
          preheader: `Review and respond to your offer from ${COMPANY}.`,
          heading: 'Congratulations — you have an offer!',
          body: `
            <p style="margin:0 0 12px 0;">Dear <strong>${v.candidate_name}</strong>,</p>
            <p style="margin:0 0 12px 0;">We are delighted to offer you a position at <strong>${COMPANY}</strong>${roleHtml}.
              Please review your offer letter${rawVars.letter_attached ? ' (attached to this email as a PDF)' : ''} and let us know your decision using the secure link below.</p>
            ${infoTable([infoRow('Role', v.candidate_role), infoRow('Proposed joining date', v.joining_date), expiryRow])}
            <p style="margin:0;">For your security, we'll send a one-time verification code to this email address when you open the link.</p>
            ${ctaButton('Review & Accept Offer', v.link)}`,
        }),
      };

    case 'onboarding_invite':
      return {
        subject: `Complete your onboarding with ${COMPANY}`,
        html: layout({
          v,
          preheader: 'Fill in your joining details and upload your documents online.',
          heading: 'Welcome aboard — let’s get you onboarded',
          body: `
            <p style="margin:0 0 12px 0;">Dear <strong>${v.candidate_name}</strong>,</p>
            <p style="margin:0 0 12px 0;">Thank you for accepting our offer${roleHtml}. Please complete your onboarding form online —
              personal details, address, family, education, bank details and documents. Your progress is saved as you go.</p>
            ${infoTable([infoRow('Role', v.candidate_role), infoRow('Joining date', v.joining_date), expiryRow])}
            <p style="margin:0 0 4px 0;font-weight:600;color:#0f172a;">Keep these ready:</p>
            <ul style="margin:0 0 8px 0;padding-left:18px;color:#475569;">
              <li>Aadhaar and PAN card</li>
              <li>Bank passbook or cancelled cheque</li>
              <li>Educational certificates</li>
              <li>A recent passport-size photograph</li>
            </ul>
            ${ctaButton('Complete Your Onboarding', v.link)}`,
        }),
      };

    case 'otp':
      return {
        subject: `${v.otp ? `${plain(rawVars.otp).replace(/\D/g, '').slice(0, 6)} is your` : 'Your'} ${COMPANY} verification code`,
        html: layout({
          v,
          preheader: 'Your one-time verification code. It expires in 10 minutes.',
          heading: 'Your verification code',
          body: `
            <p style="margin:0 0 12px 0;">Dear <strong>${v.candidate_name}</strong>,</p>
            <p style="margin:0 0 12px 0;">Use the code below to verify your identity and continue.</p>
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:24px auto;">
              <tr>
                <td align="center" style="background:#ecfdf5;border:2px dashed ${BRAND_GREEN};border-radius:12px;padding:18px 28px;">
                  <span class="otp" style="font-family:'Courier New',Courier,monospace;font-size:38px;font-weight:800;letter-spacing:12px;color:${BRAND_DARK};">${v.otp}</span>
                </td>
              </tr>
            </table>
            <p style="margin:0 0 12px 0;text-align:center;font-size:14px;color:#475569;">This code expires in <strong>10 minutes</strong>.</p>
            <p style="margin:0;font-size:13px;color:#64748b;">If you didn't request this code, you can safely ignore this email. Never share this code with anyone, including ${COMPANY} staff.</p>`,
        }),
      };

    case 'changes_requested':
      return {
        subject: `Action needed: please update your onboarding details`,
        html: layout({
          v,
          preheader: 'HR has reviewed your onboarding form and requested a few changes.',
          heading: 'A few changes are needed',
          body: `
            <p style="margin:0 0 12px 0;">Dear <strong>${v.candidate_name}</strong>,</p>
            <p style="margin:0 0 12px 0;">Thank you for submitting your onboarding details. Our HR team has reviewed them and needs you to update the following:</p>
            ${v.comments ? `<div style="margin:16px 0;padding:16px;background:#fffbeb;border:1px solid #fde68a;border-left:4px solid #f59e0b;border-radius:8px;color:#78350f;font-size:14px;">${v.comments}</div>` : ''}
            ${infoTable([expiryRow])}
            <p style="margin:0;">Open the link below, fix the highlighted items and resubmit. Everything else you entered has been saved.</p>
            ${ctaButton('Fix & Resubmit', v.link)}`,
        }),
      };

    case 'reminder': {
      const isOffer = rawVars.purpose === 'offer';
      return {
        subject: isOffer
          ? `Reminder: your offer from ${COMPANY} is awaiting your response`
          : `Reminder: complete your onboarding with ${COMPANY}`,
        html: layout({
          v,
          preheader: isOffer ? 'Your offer is awaiting your response.' : 'Your onboarding form is not complete yet.',
          heading: isOffer ? 'Your offer is waiting for you' : 'Your onboarding is not complete yet',
          body: `
            <p style="margin:0 0 12px 0;">Dear <strong>${v.candidate_name}</strong>,</p>
            <p style="margin:0 0 12px 0;">${isOffer
              ? `This is a friendly reminder that your offer from <strong>${COMPANY}</strong>${roleHtml} is still awaiting your response.`
              : `This is a friendly reminder to complete your onboarding form with <strong>${COMPANY}</strong>${roleHtml}. Anything you've already entered has been saved.`}</p>
            ${infoTable([expiryRow])}
            <p style="margin:0;">We've issued a fresh secure link for you — earlier links no longer work.</p>
            ${ctaButton(isOffer ? 'Review & Accept Offer' : 'Continue Your Onboarding', v.link)}`,
        }),
      };
    }

    case 'verified_welcome':
      return {
        subject: `Welcome to ${COMPANY}, ${name}!`,
        html: layout({
          v,
          preheader: 'Your onboarding has been verified. Welcome to the team!',
          heading: 'Welcome to the team!',
          body: `
            <p style="margin:0 0 12px 0;">Dear <strong>${v.candidate_name}</strong>,</p>
            <p style="margin:0 0 12px 0;">Great news — HR has verified your onboarding details and your employee profile has been created${roleHtml}.</p>
            ${infoTable([infoRow('Role', v.candidate_role), infoRow('Joining date', v.joining_date)])}
            <p style="margin:0 0 12px 0;">Your login credentials will be shared with you separately. Please report on your joining date with your original documents for verification.</p>
            ${ctaButton('Open Paradigm App', v.link)}
            <p style="margin:0;">We look forward to working with you.</p>`,
        }),
      };

    case 'interview_shortlisted':
      return {
        subject: `You've been shortlisted for an interview — ${COMPANY}`,
        html: layout({
          v,
          preheader: 'Good news — you have been shortlisted for an interview.',
          heading: 'You’ve been shortlisted for an interview',
          body: `
            <p style="margin:0 0 12px 0;">Dear <strong>${v.candidate_name}</strong>,</p>
            <p style="margin:0 0 12px 0;">Thank you for speaking with our HR team. We are pleased to let you know that you have been shortlisted for an interview${roleHtml} at <strong>${COMPANY}</strong>.</p>
            <p style="margin:0;">We will send you the interview schedule — date, time and venue or meeting link — shortly. Please keep an eye on your email and phone.</p>`,
        }),
      };

    case 'application_on_hold':
      return {
        subject: `Your application with ${COMPANY} is under review`,
        html: layout({
          v,
          preheader: 'Your application is under review. We will update you soon.',
          heading: 'Your application is under review',
          body: `
            <p style="margin:0 0 12px 0;">Dear <strong>${v.candidate_name}</strong>,</p>
            <p style="margin:0 0 12px 0;">Thank you for your interest in <strong>${COMPANY}</strong>${roleHtml}. Your application is currently under review.</p>
            <p style="margin:0;">We will update you as soon as there is a decision. You don't need to do anything right now.</p>`,
        }),
      };

    case 'interview_cleared':
      return {
        subject: `Congratulations — you've cleared the interview at ${COMPANY}`,
        html: layout({
          v,
          preheader: 'You have cleared the interview. Next steps inside.',
          heading: 'You’ve cleared the interview!',
          body: `
            <p style="margin:0 0 12px 0;">Dear <strong>${v.candidate_name}</strong>,</p>
            <p style="margin:0 0 12px 0;">Congratulations! We are happy to let you know that you have cleared the interview${roleHtml} at <strong>${COMPANY}</strong>.</p>
            <p style="margin:0 0 4px 0;font-weight:600;color:#0f172a;">Next steps:</p>
            <ul style="margin:0 0 8px 0;padding-left:18px;color:#475569;">
              <li>Our HR team is preparing your offer — you will receive it by email.</li>
              <li>The offer email will have a secure link to review and accept it.</li>
              <li>Keep your Aadhaar, PAN, bank details and educational certificates handy for onboarding.</li>
            </ul>`,
        }),
      };

    case 'interview_scheduled':
    case 'interview_rescheduled': {
      const resched = kind === 'interview_rescheduled';
      const when = plain(formatDateTime(rawVars.interview_at));
      return {
        subject: `${resched ? 'Interview rescheduled' : 'Interview scheduled'}${when ? `: ${when}` : ''} — ${COMPANY}`,
        html: layout({
          v,
          preheader: resched ? 'Your interview has a new date and time.' : 'Your interview details are inside.',
          heading: resched ? 'Your interview has been rescheduled' : 'Your interview is scheduled',
          body: `
            <p style="margin:0 0 12px 0;">Dear <strong>${v.candidate_name}</strong>,</p>
            <p style="margin:0 0 12px 0;">${resched
              ? `Your interview${roleHtml} at <strong>${COMPANY}</strong> has been moved. The new details are below — please disregard the earlier time.`
              : `Your interview${roleHtml} at <strong>${COMPANY}</strong> has been scheduled. Here are the details:`}</p>
            ${infoTable([
              infoRow('Date & time', v.interview_at),
              infoRow('Duration', escapeHtml(v.interview_duration)),
              infoRow('Mode', v.interview_mode),
              infoRow(rawVars.interview_mode === 'video' ? 'Meeting link' : 'Venue', v.interview_location),
              infoRow('Interviewer', v.interviewer_name),
            ])}
            <p style="margin:0 0 12px 0;">A calendar invite is attached — open it to add the interview to your calendar.</p>
            <p style="margin:0;">Please ${rawVars.interview_mode === 'in_person' ? 'arrive 10 minutes early and carry a copy of your resume and a photo ID' : 'be available on time'}. If you cannot make it, reply to this email so we can find another slot.</p>`,
        }),
      };
    }

    case 'interview_cancelled':
      return {
        subject: `Interview cancelled — ${COMPANY}`,
        html: layout({
          v,
          preheader: 'Your scheduled interview has been cancelled.',
          heading: 'Your interview has been cancelled',
          body: `
            <p style="margin:0 0 12px 0;">Dear <strong>${v.candidate_name}</strong>,</p>
            <p style="margin:0 0 12px 0;">Your interview${roleHtml} at <strong>${COMPANY}</strong> scheduled for <strong>${v.interview_at || 'the earlier slot'}</strong> has been cancelled.
              The attached calendar update removes it from your calendar.</p>
            <p style="margin:0;">Our HR team will contact you if a new slot is arranged.</p>`,
        }),
      };

    default: {
      const neverKind: never = kind;
      throw new Error(`Unknown HRM onboarding email kind: ${neverKind}`);
    }
  }
}

// ─── Override templates ──────────────────────────────────────────────────────

function substitute(template: string, values: Record<string, string>): string {
  return String(template || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) => {
    const k = String(key).toLowerCase();
    return Object.prototype.hasOwnProperty.call(values, k) ? values[k] : '';
  });
}

async function loadOverride(supabase: SupabaseClient | null | undefined, kind: HrmOnboardingEmailKind) {
  if (!supabase) return null;
  try {
    const { data } = await supabase
      .from('email_templates')
      .select('id, name, subject_template, body_template, is_active, updated_at')
      .eq('name', `hrm_${kind}`)
      .eq('is_active', true)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data && data.body_template && String(data.body_template).trim()) return data;
  } catch (err: any) {
    console.warn(`[hrmOnboardingEmails] Template override lookup failed for hrm_${kind}:`, err?.message || err);
  }
  return null;
}

/**
 * Renders an onboarding email. Uses `email_templates` row named `hrm_<kind>` when present
 * (with `{{var}}` placeholders), otherwise the built-in branded template.
 */
export async function renderHrmOnboardingEmail(
  supabase: SupabaseClient | null | undefined,
  kind: HrmOnboardingEmailKind,
  vars: HrmOnboardingEmailVars = {},
): Promise<{ subject: string; html: string }> {
  const v = prepareVars(vars);
  const fallback = builtIn(kind, v, vars);

  const override = await loadOverride(supabase, kind);
  if (!override) return fallback;

  const htmlValues: Record<string, string> = { ...v };
  // Subject lines are plain text: unescaped (but single-line) values.
  const plainValues: Record<string, string> = {
    candidate_name: String(vars.candidate_name || 'Candidate'),
    candidate_role: String(vars.candidate_role || ''),
    link: v.link,
    expires_at: formatDateTime(vars.expires_at),
    hr_contact: String(vars.hr_contact || ''),
    joining_date: formatDate(vars.joining_date),
    comments: Array.isArray(vars.comments) ? vars.comments.map(c => c.comment).join('; ') : String(vars.comments || ''),
    comments_text: Array.isArray(vars.comments) ? vars.comments.map(c => c.comment).join('; ') : String(vars.comments || ''),
    otp: v.otp,
    interview_at: formatDateTime(vars.interview_at),
    interview_duration: v.interview_duration,
    interview_mode: INTERVIEW_MODE_LABELS[String(vars.interview_mode || '')] || '',
    interview_location: String(vars.interview_location || ''),
    interviewer_name: String(vars.interviewer_name || ''),
  };
  for (const k of Object.keys(plainValues)) plainValues[k] = plainValues[k].replace(/[\r\n]+/g, ' ');

  const subject = override.subject_template ? substitute(override.subject_template, plainValues).trim() : '';
  const html = substitute(override.body_template, htmlValues);
  return { subject: subject || fallback.subject, html };
}

/**
 * Renders and sends an onboarding email through `sendEmailLogic`, routed via the SMTP pool:
 * `hrm_offer` for offer invites, `hrm_onboarding` for everything else. Throws on failure.
 */
export async function sendHrmOnboardingEmail(
  supabase: SupabaseClient | null | undefined,
  params: { to: string; kind: HrmOnboardingEmailKind; vars: HrmOnboardingEmailVars; attachments?: any[] },
): Promise<any> {
  const { to, kind, vars, attachments } = params;
  if (!to || !String(to).includes('@')) throw new Error('A valid recipient email is required');
  const { subject, html } = await renderHrmOnboardingEmail(supabase, kind, vars);
  return sendEmailLogic({
    to,
    subject,
    html,
    reportType: kind === 'offer_invite' ? 'hrm_offer' : 'hrm_onboarding',
    triggerType: 'hrm_onboarding',
    ...(attachments?.length ? { attachments } : {}),
  });
}
