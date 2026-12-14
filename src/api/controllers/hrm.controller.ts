import { Request, Response } from 'express';
import { createClient } from '@supabase/supabase-js';
import { launchPdfBrowser } from '../lib/pdfBrowser.js';
import nodemailer from 'nodemailer';
import { sendEmailLogic } from '../../../api/send-email.js';
import {
  HRM_COMPANY_NAME, HRM_COMPANY_ADDRESS, LETTERS_BUCKET, formatLetterDate,
  letterPdfStoragePath, isPrivateLetterPdf, letterPdfObjectPath,
} from '../lib/hrmBrand.js';
import * as dotenv from 'dotenv';

dotenv.config();
dotenv.config({ path: '.env.local' });

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

// Helper to send emails asynchronously in the background (non-blocking)
// Untagged HRM mail routes through the SMTP pool as `hrm_onboarding` (Notification Management →
// Email → SMTP Pool); callers can pass their own reportType (e.g. `hrm_letters`).
async function sendHrmEmailAsync(payload: any) {
  payload = { reportType: 'hrm_onboarding', ...payload };
  try {
    console.log(`[HRM Email Async] Triggering background email to ${payload.to}...`);
    sendEmailLogic(payload, SUPABASE_URL, SUPABASE_SERVICE_KEY)
      .then((res) => {
        console.log(`[HRM Email Async] Successful dispatch to ${payload.to}:`, res);
      })
      .catch((err) => {
        console.error(`[HRM Email Async] Failed to send email to ${payload.to}:`, err.message);
      });
  } catch (error: any) {
    console.error('[HRM Email Async] Trigger error:', error.message);
  }
}

// Helper to simulate SMS/WhatsApp dispatch
async function triggerHrmSmsAsync(mobile: string, message: string) {
  try {
    console.log(`[HRM SMS Async] Mock dispatch to ${mobile}: "${message}"`);
  } catch (error: any) {
    console.error('[HRM SMS Async] SMS trigger error:', error.message);
  }
}

// Helper: Convert snake_case db keys to camelCase API response keys
const toCamelCase = (obj: any): any => {
  if (Array.isArray(obj)) return obj.map(toCamelCase);
  if (obj !== null && typeof obj === 'object') {
    return Object.keys(obj).reduce((acc: any, key) => {
      const camelKey = key.replace(/_([a-z])/g, (_, char) => char.toUpperCase());
      acc[camelKey] = toCamelCase(obj[key]);
      return acc;
    }, {});
  }
  return obj;
};

// Helper: Convert camelCase request keys to snake_case db keys
const toSnakeCase = (obj: any): any => {
  if (Array.isArray(obj)) return obj.map(toSnakeCase);
  if (obj !== null && typeof obj === 'object') {
    return Object.keys(obj).reduce((acc: any, key) => {
      const snakeKey = key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
      acc[snakeKey] = toSnakeCase(obj[key]);
      return acc;
    }, {});
  }
  return obj;
};

// Allowed stage transition map
export const LEGAL_TRANSITIONS: Record<string, string[]> = {
  'new': ['contacted'],
  'contacted': ['screened', 'rejected'],
  'screened': ['interview', 'rejected'],
  'interview': ['shortlisted', 'offer', 'rejected'],
  'shortlisted': ['offer', 'rejected'],
  'offer': ['joined', 'rejected'],
  'joined': [],
  'rejected': []
};

// Validates whether the stage change is permitted
function isValidTransition(fromStage: string, toStage: string): boolean {
  const allowed = LEGAL_TRANSITIONS[fromStage] || [];
  return allowed.includes(toStage);
}

/**
 * Recorded feedback a manual stage move needs: 'interview' needs round 1 (HR call) = selected;
 * 'shortlisted' and 'offer' need round 2 (interview) = selected. See hrm_candidate_feedback.
 */
const FEEDBACK_GUARD: Record<string, { round: 1 | 2; label: string }> = {
  interview: { round: 1, label: 'Round 1 (HR call)' },
  shortlisted: { round: 2, label: 'Round 2 (interview)' },
  offer: { round: 2, label: 'Round 2 (interview)' },
};
/** Roles that may override the feedback requirement (with a reason). */
const FEEDBACK_OVERRIDE_ROLES = ['admin', 'super_admin', 'superadmin', 'hr_head', 'hr_manager'];

// Letter Type codes for ref number formatting
const TYPE_CODES: Record<string, string> = {
  offer: 'OL',
  appointment: 'AL',
  confirmation: 'CL',
  promotion: 'PR',
  increment: 'IN',
  transfer: 'TR',
  warning: 'WL',
  show_cause: 'SC',
  experience: 'EL',
  termination: 'TL'
};

// Resolves template variables within HTML string
function resolveTemplate(html: string, vars: Record<string, string>): string {
  let resolved = html;
  Object.entries(vars).forEach(([key, val]) => {
    resolved = resolved.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), val || '');
  });
  return resolved;
}

// Render HTML content to PDF using Puppeteer
/**
 * Renders the letter HTML to an A4 PDF in memory (local Chrome, or serverless Chromium on Vercel —
 * see lib/pdfBrowser.ts). Returns null if the browser cannot start so issuing still works.
 */
async function generatePdf(htmlContent: string): Promise<Buffer | null> {
  let browser: Awaited<ReturnType<typeof launchPdfBrowser>> | null = null;
  try {
    browser = await launchPdfBrowser();
    const page = await browser.newPage();
    const completeHtml = `
      <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; margin: 40px; color: #333; line-height: 1.6; }
            .letter-container { padding: 20px; }
          </style>
        </head>
        <body>
          <div class="letter-container">
            ${htmlContent}
          </div>
        </body>
      </html>
    `;
    await page.setContent(completeHtml, { waitUntil: 'domcontentloaded' });
    const pdf = await page.pdf({
      format: 'A4',
      margin: { top: '20mm', right: '20mm', bottom: '20mm', left: '20mm' },
      printBackground: true
    });
    return Buffer.from(pdf);
  } catch (err: any) {
    console.error('[hrm] PDF generation unavailable, issuing without PDF:', err?.message || err);
    return null;
  } finally {
    if (browser) await browser.close().catch(() => undefined);
  }
}

/** Short-lived signed URL for a PDF in the private letters bucket; legacy paths are returned unchanged. */
export async function resolveLetterPdfUrl(pdfPath: string | null | undefined, expiresInSeconds = 3600): Promise<string | null> {
  if (!pdfPath) return null;
  if (!isPrivateLetterPdf(pdfPath)) return pdfPath;
  const { data } = await supabase.storage.from(LETTERS_BUCKET).createSignedUrl(letterPdfObjectPath(pdfPath), expiresInSeconds);
  return data?.signedUrl || null;
}

/** Email attachment for an issued letter's PDF, or null if it has none / cannot be read. */
export async function letterPdfAttachment(letter: { pdf_path?: string | null; letter_type: string; ref_number: string }) {
  if (!isPrivateLetterPdf(letter.pdf_path)) return null;
  const { data, error } = await supabase.storage.from(LETTERS_BUCKET).download(letterPdfObjectPath(letter.pdf_path));
  if (error || !data) {
    console.error('[hrm] could not read letter PDF for attachment:', error?.message);
    return null;
  }
  return {
    filename: `${letter.letter_type.toUpperCase()}_LETTER_${letter.ref_number.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`,
    content: Buffer.from(await data.arrayBuffer()).toString('base64'),
    encoding: 'base64',
    contentType: 'application/pdf',
  };
}

/** API responses expose a signed URL in pdf_path, never the raw storage path. */
async function withPdfUrl<T extends { pdf_path?: string | null }>(letter: T): Promise<T> {
  return letter && letter.pdf_path ? { ...letter, pdf_path: await resolveLetterPdfUrl(letter.pdf_path) } : letter;
}

// ─── ENDPOINTS IMPLEMENTATION ───────────────────────────────────────────────

// 1. POST /hrm/calls - Log candidate call
export const logCall = async (req: Request, res: Response) => {
  try {
    const dbPayload = toSnakeCase(req.body);
    const actorId = (req as any).user.id;
    
    dbPayload.called_by = actorId;

    // Log the call
    const { data: callLog, error: callError } = await supabase
      .from('hrm_call_logs')
      .insert(dbPayload)
      .select()
      .single();

    if (callError) throw callError;

    // Query candidate details
    const { data: candidate, error: candidateError } = await supabase
      .from('candidate_referrals')
      .select('current_stage, candidate_name')
      .eq('id', dbPayload.candidate_id)
      .single();

    if (candidateError) throw candidateError;

    // Auto stage transition logic
    if (dbPayload.outcome === 'reached' && candidate.current_stage === 'new') {
      // Move to contacted
      await supabase
        .from('candidate_referrals')
        .update({ current_stage: 'contacted' })
        .eq('id', dbPayload.candidate_id);

      // Insert stage history
      await supabase.from('hrm_candidate_stages').insert({
        candidate_id: dbPayload.candidate_id,
        stage: 'contacted',
        changed_by: actorId,
        reason: 'Auto transitioned: Outcome was reached'
      });

      // Insert stage changed activity
      await supabase.from('hrm_activity_feed').insert({
        candidate_id: dbPayload.candidate_id,
        actor_id: actorId,
        type: 'stage_changed',
        payload: { from_stage: 'new', to_stage: 'contacted', reason: 'Reached via call' }
      });
    }

    // Insert call activity feed entry
    await supabase.from('hrm_activity_feed').insert({
      candidate_id: dbPayload.candidate_id,
      actor_id: actorId,
      type: 'call_logged',
      payload: { outcome: dbPayload.outcome, duration_mins: dbPayload.duration_mins, notes: dbPayload.notes }
    });

    res.status(201).json(toCamelCase(callLog));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 2. GET /hrm/calls - Retrieve call history paginated
export const getCalls = async (req: Request, res: Response) => {
  try {
    const { candidateId, page = 1, limit = 10 } = req.query;
    const fromIndex = (Number(page) - 1) * Number(limit);
    const toIndex = fromIndex + Number(limit) - 1;

    let query = supabase
      .from('hrm_call_logs')
      .select('*, caller:called_by(name)')
      .order('called_at', { ascending: false })
      .range(fromIndex, toIndex);

    if (candidateId) {
      query = query.eq('candidate_id', candidateId);
    }

    const { data: calls, error } = await query;
    if (error) throw error;

    res.status(200).json(toCamelCase(calls));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 3. PATCH /hrm/candidates/:id/stage - Transition candidate stage
export const moveStage = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { stage, reason, overrideFeedback } = req.body;
    const actorId = (req as any).user.id;
    // Server-internal options (set only by in-process callers such as the self-onboarding
    // mark-joined flow; never read from the HTTP body, so clients cannot set them).
    const internal: {
      suppressCandidateWelcome?: boolean;
      skipOfferDraft?: boolean;
      joiningDate?: string;
      skipFeedbackGuard?: boolean;
    } = (req as any).internalOptions || {};

    // Get current stage
    const { data: candidate, error: candError } = await supabase
      .from('candidate_referrals')
      .select('current_stage, candidate_name, candidate_mobile, candidate_email, candidate_role, created_by')
      .eq('id', id)
      .single();

    if (candError) throw candError;

    const fromStage = candidate.current_stage || 'new';

    if (!isValidTransition(fromStage, stage)) {
      return res.status(400).json({
        error: `Invalid stage transition from "${fromStage}" to "${stage}"`
      });
    }

    // Feedback guard for manual moves (system callers pass internalOptions.skipFeedbackGuard).
    let feedbackOverride: { round: number; outcome: string | null } | null = null;
    const guard = FEEDBACK_GUARD[stage];
    if (guard && internal.skipFeedbackGuard !== true) {
      const { data: fb, error: fbError } = await supabase
        .from('hrm_candidate_feedback')
        .select('outcome')
        .eq('candidate_id', id)
        .eq('round', guard.round)
        .maybeSingle();
      if (fbError) throw fbError;
      if (fb?.outcome !== 'selected') {
        const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
        let canOverride = false;
        if (overrideFeedback === true && trimmedReason) {
          const { data: actor } = await supabase.from('users').select('role_id').eq('id', actorId).maybeSingle();
          canOverride = FEEDBACK_OVERRIDE_ROLES.includes(String(actor?.role_id || '').toLowerCase());
        }
        if (!canOverride) {
          const current = fb?.outcome ? `currently "${String(fb.outcome).replace('_', ' ')}"` : 'not recorded yet';
          const hint = overrideFeedback !== true
            ? 'Record the feedback first, or have an admin / HR head / HR manager override it with a reason.'
            : !trimmedReason
              ? 'A reason is required to override the feedback requirement.'
              : 'Your role is not permitted to override the feedback requirement.';
          return res.status(409).json({
            code: 'feedback_required',
            error: `${guard.label} feedback must be Selected before moving to "${stage}" (${current}). ${hint}`,
            requiredRound: guard.round,
            currentOutcome: fb?.outcome || null,
          });
        }
        feedbackOverride = { round: guard.round, outcome: fb?.outcome || null };
      }
    }

    // Perform update
    const { error: updateError } = await supabase
      .from('candidate_referrals')
      .update({ current_stage: stage })
      .eq('id', id);

    if (updateError) throw updateError;

    // Write stage history (don't fail the transition, but never drop the row silently)
    const { error: historyError } = await supabase.from('hrm_candidate_stages').insert({
      candidate_id: id,
      stage,
      changed_by: actorId,
      reason
    });
    if (historyError) {
      console.error(`[hrm] stage history insert failed for ${id} (${fromStage} -> ${stage}):`, historyError.message);
    }

    // Write activity log
    await supabase.from('hrm_activity_feed').insert({
      candidate_id: id,
      actor_id: actorId,
      type: 'stage_changed',
      payload: {
        from_stage: fromStage, to_stage: stage, reason,
        ...(feedbackOverride ? {
          feedback_override: true,
          feedback_override_round: feedbackOverride.round,
          feedback_outcome_at_override: feedbackOverride.outcome,
        } : {}),
      }
    });

    // Trigger Notification for the referrer
    if (candidate.created_by) {
      const isJoined = stage === 'joined';
      const notificationMsg = isJoined
        ? `${candidate.candidate_name} has joined. Bonus processing started.`
        : `Your referral ${candidate.candidate_name} moved to ${stage}`;

      await supabase.from('notifications').insert({
        user_id: candidate.created_by,
        message: notificationMsg,
        type: isJoined ? 'info' : 'task_assigned',
        is_read: false
      });
    }

    // Phase 5: Communication triggers
    const candEmail = candidate.candidate_email;
    const candMobile = candidate.candidate_mobile;
    const candRole = candidate.candidate_role || 'Position';
    
    if (stage === 'joined') {
      // 1. Email to Candidate (skipped when the candidate already received the
      //    self-onboarding welcome + password-setup email at verification)
      if (candEmail && !internal.suppressCandidateWelcome) {
        sendHrmEmailAsync({
          to: candEmail,
          subject: `Welcome to ${HRM_COMPANY_NAME}! - Enrollment Confirmed`,
          html: `
            <div style="font-family: Arial, sans-serif; padding: 20px; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #e2e8f0; border-radius: 8px;">
              <h2 style="color: #006B3F; border-bottom: 2px solid #006B3F; padding-bottom: 10px;">Welcome to the Team!</h2>
              <p>Dear <strong>${candidate.candidate_name}</strong>,</p>
              <p>Congratulations! We are delighted to officially welcome you to <strong>${HRM_COMPANY_NAME}</strong> as a <strong>${candRole}</strong>.</p>
              <p>Your onboarding process has completed successfully. We are excited to have you join our team and look forward to your contributions.</p>
              <br>
              <p>Best regards,</p>
              <p><strong>HR Operations Team</strong><br>${HRM_COMPANY_NAME}</p>
            </div>
          `
        });
      }

      // 2. SMS to Candidate
      if (candMobile && !internal.suppressCandidateWelcome) {
        triggerHrmSmsAsync(candMobile, `Dear ${candidate.candidate_name}, welcome to ${HRM_COMPANY_NAME}! Your onboarding is complete and your joining is confirmed.`);
      }

      // 3. Email to Referrer
      if (candidate.created_by) {
        const { data: referrer } = await supabase
          .from('users')
          .select('name, email')
          .eq('id', candidate.created_by)
          .single();

        if (referrer && referrer.email) {
          sendHrmEmailAsync({
            to: referrer.email,
            subject: `Referral Milestone: ${candidate.candidate_name} has Hired & Joined!`,
            html: `
              <div style="font-family: Arial, sans-serif; padding: 20px; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #e2e8f0; border-radius: 8px;">
                <h2 style="color: #006B3F; border-bottom: 2px solid #006B3F; padding-bottom: 10px;">Referral Hired & Joined!</h2>
                <p>Dear <strong>${referrer.name || 'Referrer'}</strong>,</p>
                <p>Great news! Your referred candidate, <strong>${candidate.candidate_name}</strong>, has officially completed onboarding and joined <strong>${HRM_COMPANY_NAME}</strong> as a <strong>${candRole}</strong>.</p>
                <p>As per our policy, your referral bonus processing has been officially initiated and will be credited to your account upon completion of their initial probation period.</p>
                <p>Thank you for helping us bring great talent to ${HRM_COMPANY_NAME}!</p>
                <br>
                <p>Best regards,</p>
                <p><strong>HR Operations Team</strong><br>${HRM_COMPANY_NAME}</p>
              </div>
            `
          });
        }
      }
    } else if (stage === 'rejected') {
      // 1. Email to Candidate
      if (candEmail) {
        sendHrmEmailAsync({
          to: candEmail,
          subject: `${HRM_COMPANY_NAME} - Application Status Update`,
          html: `
            <div style="font-family: Arial, sans-serif; padding: 20px; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #e2e8f0; border-radius: 8px;">
              <h2 style="color: #64748b; border-bottom: 2px solid #64748b; padding-bottom: 10px;">Application Status Update</h2>
              <p>Dear <strong>${candidate.candidate_name}</strong>,</p>
              <p>Thank you for your interest in employment opportunities with <strong>${HRM_COMPANY_NAME}</strong> and for taking the time to participate in our recruitment process for the <strong>${candRole}</strong> position.</p>
              <p>We appreciate the opportunity to review your qualifications. While we were impressed by your background, we have decided to proceed with other candidates whose profiles more closely match our current requirements.</p>
              <p>We will keep your details in our database for future opportunities that align with your skillset. We wish you the absolute best in your professional endeavors.</p>
              <br>
              <p>Best regards,</p>
              <p><strong>HR Operations Team</strong><br>${HRM_COMPANY_NAME}</p>
            </div>
          `
        });
      }

      // 2. SMS to Candidate
      if (candMobile) {
        triggerHrmSmsAsync(candMobile, `Dear ${candidate.candidate_name}, thank you for participating in Paradigm's recruitment process. We have updated your application status. Check your email for details.`);
      }
    }

    // Auto-drafting letters
    if ((stage === 'shortlisted' || stage === 'offer') && !internal.skipOfferDraft) {
      // Check if an offer letter already exists for this candidate to prevent duplicates
      const { count: existingOfferCount } = await supabase
        .from('hrm_letters')
        .select('*', { count: 'exact', head: true })
        .eq('candidate_id', id)
        .eq('letter_type', 'offer');

      if (existingOfferCount === 0) {
        // Create Offer Letter Draft (placeholders filled, same as a manual "Create Draft")
        try {
          await createLetterDraft('offer', id, null, actorId);
        } catch (draftErr: any) {
          console.error(`[hrm] auto offer letter draft failed for ${id}:`, draftErr?.message);
        }
      }
    } else if (stage === 'joined') {
      // Create Appointment Letter Draft (once — HR reviews and issues it; never auto-sent)
      const { count: existingAppointmentCount } = await supabase
        .from('hrm_letters')
        .select('*', { count: 'exact', head: true })
        .eq('candidate_id', id)
        .eq('letter_type', 'appointment');

      // Update probation end date (from the candidate-confirmed joining date when provided)
      const joiningDate = internal.joiningDate && !isNaN(new Date(internal.joiningDate).getTime())
        ? new Date(internal.joiningDate)
        : new Date();
      const probationEnd = new Date(joiningDate);
      probationEnd.setDate(joiningDate.getDate() + 90);

      await supabase
        .from('candidate_referrals')
        .update({
          joining_date: joiningDate.toISOString().split('T')[0],
          probation_end_date: probationEnd.toISOString().split('T')[0]
        })
        .eq('id', id);

      // Drafted after the joining date is saved so the letter carries the real date of joining.
      if (!existingAppointmentCount) {
        try {
          await createLetterDraft('appointment', id, null, actorId);
        } catch (draftErr: any) {
          console.error(`[hrm] auto appointment letter draft failed for ${id}:`, draftErr?.message);
        }
      }
    }

    res.status(200).json({ success: true, from_stage: fromStage, to_stage: stage });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 4. POST /hrm/screening/:candidateId - Upsert Screening form
export const saveScreening = async (req: Request, res: Response) => {
  try {
    const { candidateId } = req.params;
    const formFields = toSnakeCase(req.body);
    const actorId = (req as any).user.id;

    formFields.candidate_id = candidateId;
    formFields.screened_by = actorId;
    formFields.screened_at = new Date().toISOString();

    const { data: form, error } = await supabase
      .from('hrm_screening_forms')
      .upsert(formFields, { onConflict: 'candidate_id' })
      .select()
      .single();

    if (error) throw error;

    // Get current stage of candidate
    const { data: candidate } = await supabase
      .from('candidate_referrals')
      .select('current_stage')
      .eq('id', candidateId)
      .single();

    if (candidate && (candidate.current_stage === 'new' || candidate.current_stage === 'contacted')) {
      // Auto move stage to screened
      await supabase
        .from('candidate_referrals')
        .update({ current_stage: 'screened' })
        .eq('id', candidateId);

      await supabase.from('hrm_candidate_stages').insert({
        candidate_id: candidateId,
        stage: 'screened',
        changed_by: actorId,
        reason: 'Auto transitioned: Screening form submitted'
      });

      await supabase.from('hrm_activity_feed').insert({
        candidate_id: candidateId,
        actor_id: actorId,
        type: 'stage_changed',
        payload: { from_stage: candidate.current_stage, to_stage: 'screened', reason: 'Screening Completed' }
      });
    }

    res.status(200).json(toCamelCase(form));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 5. GET /hrm/screening/:candidateId - Retrieve Screening details
export const getScreening = async (req: Request, res: Response) => {
  try {
    const { candidateId } = req.params;
    const { data: form, error } = await supabase
      .from('hrm_screening_forms')
      .select('*')
      .eq('candidate_id', candidateId)
      .maybeSingle();

    if (error) throw error;
    if (!form) return res.status(404).json({ error: 'Screening form not found' });

    res.status(200).json(toCamelCase(form));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 6. GET /hrm/feed/:candidateId - Candidate activity feed history
export const getFeed = async (req: Request, res: Response) => {
  try {
    const { candidateId } = req.params;
    const { referrerView = 'false' } = req.query;

    let query = supabase
      .from('hrm_activity_feed')
      .select('*, actor:actor_id(name)')
      .eq('candidate_id', candidateId)
      .order('created_at', { ascending: false });

    if (referrerView === 'true') {
      query = query.eq('visible_to_referrer', true);
    }

    const { data: feed, error } = await query;
    if (error) throw error;

    res.status(200).json(toCamelCase(feed));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 7. GET /hrm/queue - Call Queue & Overdue items list
// Only shows candidates that need HR action (excludes joined/rejected)
export const getQueue = async (req: Request, res: Response) => {
  try {
    const { assignedTo, status = 'all', page = 1, includeOnboarding } = req.query;
    const limit = 20;
    const fromIndex = (Number(page) - 1) * limit;
    const toIndex = fromIndex + limit - 1;

    // Call Queue = candidates needing HR follow-up (new + contacted stages).
    // includeOnboarding=1 (onboarding filter active) also lists later pipeline stages so HR can
    // send / track candidate self-onboarding links from the queue.
    const queueStages = String(includeOnboarding || '') === '1'
      ? ['new', 'contacted', 'shortlisted', 'interview', 'offer']
      : ['new', 'contacted'];
    let query = supabase
      .from('candidate_referrals')
      .select('*, assigned_hr:users!candidate_referrals_assigned_hr_id_fkey(id, name, role_id, reporting_manager_id)')
      .in('current_stage', queueStages);

    // Filter by assigned HR
    if (status === 'mine' && (req as any).user.id) {
      query = query.eq('assigned_hr_id', (req as any).user.id);
    } else if (assignedTo) {
      query = query.eq('assigned_hr_id', assignedTo);
    }

    const { data: candidates, error } = await query;
    if (error) throw error;

    // Batch fetch reporting managers for assigned recruiters
    const managerIds = Array.from(
      new Set(
        (candidates || [])
          .map((c: any) => c.assigned_hr?.reporting_manager_id)
          .filter(Boolean)
      )
    );

    const managersMap: Record<string, { id: string; name: string; role_id?: string }> = {};
    if (managerIds.length > 0) {
      try {
        const { data: managers } = await supabase
          .from('users')
          .select('id, name, role_id')
          .in('id', managerIds);
        if (managers) {
          managers.forEach((m: any) => {
            managersMap[m.id] = m;
          });
        }
      } catch (mErr) {
        console.warn('[hrmController] Failed to load reporting managers:', mErr);
      }
    }

    const candidateIds = (candidates || []).map((c: any) => c.id);

    // Parallel batch fetch for calls and stages (eliminating N+1 waterfall)
    let allCalls: any[] = [];
    let allStages: any[] = [];
    if (candidateIds.length > 0) {
      const [callsRes, stagesRes] = await Promise.all([
        supabase
          .from('hrm_call_logs')
          .select('*, called_by_user:users!hrm_call_logs_called_by_fkey(name, role_id)')
          .in('candidate_id', candidateIds)
          .order('called_at', { ascending: false }),
        supabase
          .from('hrm_candidate_stages')
          .select('candidate_id, stage, changed_at, reason, changed_by_user:users!hrm_candidate_stages_changed_by_fkey(name, role_id)')
          .in('candidate_id', candidateIds)
          .order('changed_at', { ascending: false }),
      ]);
      allCalls = callsRes.data || [];
      allStages = stagesRes.data || [];
    }

    // Index latest call and latest stage by candidate_id in memory
    const latestCallMap: Record<string, any> = {};
    for (const call of allCalls) {
      if (!latestCallMap[call.candidate_id]) {
        latestCallMap[call.candidate_id] = call;
      }
    }

    const latestStageMap: Record<string, any> = {};
    for (const stage of allStages) {
      if (!latestStageMap[stage.candidate_id]) {
        latestStageMap[stage.candidate_id] = stage;
      }
    }

    const enrichedRows: any[] = [];
    const now = new Date();
    const fortyEightHrsAgo = new Date();
    fortyEightHrsAgo.setHours(fortyEightHrsAgo.getHours() - 48);

    for (const cand of candidates || []) {
      const lastCall = latestCallMap[cand.id] || null;
      const lastStage = latestStageMap[cand.id] || null;

      const latestFollowup = lastStage ? {
        stage: lastStage.stage,
        changedAt: lastStage.changed_at,
        changedBy: lastStage.changed_by_user?.name || cand.assigned_hr?.name,
        changedByRole: lastStage.changed_by_user?.role_id || cand.assigned_hr?.role_id,
        reason: lastStage.reason
      } : (cand.assigned_hr ? {
        stage: cand.current_stage || 'new',
        changedAt: cand.assigned_at || cand.created_at,
        changedBy: cand.assigned_hr.name,
        changedByRole: cand.assigned_hr.role_id,
        reason: null
      } : null);

      let contactSummary: any = null;
      if (lastCall) {
        contactSummary = {
          outcome: lastCall.outcome,
          calledAt: lastCall.called_at,
          calledBy: lastCall.called_by_user?.name || cand.assigned_hr?.name,
          nextCallAt: lastCall.next_call_at
        };
      } else if (lastStage && lastStage.stage !== 'new') {
        contactSummary = {
          outcome: lastStage.reason || lastStage.stage,
          calledAt: lastStage.changed_at,
          calledBy: lastStage.changed_by_user?.name || cand.assigned_hr?.name,
          nextCallAt: null
        };
      }

      // SLA & Overdue calculation (48 hours threshold)
      let isOverdue = false;
      let overdueHours = 0;
      let overdueDays = 0;
      let remainingHours = 0;

      const refDate = contactSummary?.calledAt
        ? new Date(contactSummary.calledAt)
        : (cand.assigned_at ? new Date(cand.assigned_at) : new Date(cand.created_at));

      const elapsedMs = now.getTime() - refDate.getTime();
      const slaLimitMs = 48 * 60 * 60 * 1000;

      if (contactSummary?.nextCallAt && new Date(contactSummary.nextCallAt) < now) {
        isOverdue = true;
        const diffMs = now.getTime() - new Date(contactSummary.nextCallAt).getTime();
        overdueHours = Math.max(1, Math.round(diffMs / (1000 * 60 * 60)));
        overdueDays = Math.floor(overdueHours / 24);
      } else if (elapsedMs > slaLimitMs) {
        isOverdue = true;
        const overdueMs = elapsedMs - slaLimitMs;
        overdueHours = Math.max(1, Math.round(overdueMs / (1000 * 60 * 60)));
        overdueDays = Math.floor(overdueHours / 24);
      } else {
        isOverdue = false;
        const remainingMs = Math.max(0, slaLimitMs - elapsedMs);
        remainingHours = Math.round(remainingMs / (1000 * 60 * 60));
      }

      const reportingMgrId = cand.assigned_hr?.reporting_manager_id;
      const reportingManager = reportingMgrId ? (managersMap[reportingMgrId] || null) : null;
      const responsibleName = cand.assigned_hr?.name || 'Unassigned';
      const responsibleRoleId = cand.assigned_hr?.role_id;
      const reportingManagerName = reportingManager?.name;

      const statusText = isOverdue
        ? (overdueDays >= 1 ? `Overdue by ${overdueDays}d` : `Overdue by ${overdueHours}h`)
        : `${remainingHours}h remaining`;

      const slaDetails = {
        isOverdue,
        overdueDays,
        overdueHours,
        remainingHours,
        responsibleName,
        responsibleRoleId,
        reportingManagerName,
        reportingManagerId: reportingMgrId,
        statusText
      };

      const locationCluster = ((loc?: string | null) => {
        if (!loc) return 'Bangalore';
        const l = loc.toLowerCase().trim();
        if (l.includes('hyd') || l.includes('secunderabad') || l.includes('telangana')) return 'Hyderabad';
        return 'Bangalore';
      })(cand.site_location);

      const row = {
        ...toCamelCase(cand),
        siteLocation: cand.site_location || 'Bangalore',
        locationCluster,
        assignedAt: cand.assigned_at || (cand.assigned_hr_id ? cand.created_at : null),
        lastCall: contactSummary ? toCamelCase(contactSummary) : null,
        latestFollowup: latestFollowup ? toCamelCase(latestFollowup) : null,
        reportingManager: reportingManager ? toCamelCase(reportingManager) : null,
        slaDetails,
        isOverdue
      };

      if (status === 'overdue' && !isOverdue) continue;
      if (status === 'today') {
        const todayStr = now.toISOString().split('T')[0];
        const nextCallStr = contactSummary?.nextCallAt ? new Date(contactSummary.nextCallAt).toISOString().split('T')[0] : '';
        const createdTodayStr = new Date(cand.created_at).toISOString().split('T')[0];
        if (nextCallStr !== todayStr && createdTodayStr !== todayStr) continue;
      }

      enrichedRows.push(row);
    }

    // Handle pagination locally on matched list
    const paginated = enrichedRows.slice(fromIndex, toIndex + 1);

    res.status(200).json(paginated);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 8. PATCH /hrm/candidates/assign - Bulk HR task assignment
// POST /hrm/candidates/bulk-delete - Permanently delete candidate records (admin only).
// Call logs, stages, screening, onboarding, ATS and interview rows cascade with the candidate.
const CANDIDATE_DELETE_ROLES = ['admin', 'super_admin', 'superadmin'];
export const deleteCandidates = async (req: Request, res: Response) => {
  try {
    const actorId = (req as any).user?.id;
    const { data: actor } = await supabase.from('users').select('role_id').eq('id', actorId).maybeSingle();
    if (!actor || !CANDIDATE_DELETE_ROLES.includes(String(actor.role_id || '').toLowerCase())) {
      return res.status(403).json({ error: 'Only admins can delete candidate records' });
    }

    const raw = req.body?.candidateIds;
    const candidateIds: string[] = Array.isArray(raw)
      ? Array.from(new Set(raw.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)))
      : [];
    if (candidateIds.length === 0) {
      return res.status(400).json({ error: 'candidateIds must be a non-empty array' });
    }
    if (candidateIds.length > 200) {
      return res.status(400).json({ error: 'Delete at most 200 candidates at a time' });
    }

    const { data: deleted, error } = await supabase
      .from('candidate_referrals')
      .delete()
      .in('id', candidateIds)
      .select('id, candidate_name');
    if (error) throw error;

    console.info(`[hrm] ${actorId} deleted ${deleted?.length || 0} candidate(s):`,
      (deleted || []).map((d: any) => `${d.id} (${d.candidate_name})`).join(', '));

    return res.json({ deleted: (deleted || []).map((d: any) => d.id) });
  } catch (error: any) {
    console.error('Error deleting candidates:', error);
    return res.status(500).json({ error: error.message || 'Failed to delete candidates' });
  }
};

export const assignHr = async (req: Request, res: Response) => {
  try {
    const { candidateIds, hrUserId } = req.body;
    const nowIso = new Date().toISOString();
    
    const { error } = await supabase
      .from('candidate_referrals')
      .update({ assigned_hr_id: hrUserId, assigned_at: nowIso })
      .in('id', candidateIds);

    if (error) {
      const fallback = await supabase
        .from('candidate_referrals')
        .update({ assigned_hr_id: hrUserId })
        .in('id', candidateIds);
      if (fallback.error) throw fallback.error;
    }

    if (error) throw error;

    // Trigger in-app notification and FCM push for the newly assigned recruiter and reporting manager
    if (hrUserId && candidateIds && candidateIds.length > 0) {
      try {
        const { data: hrUser } = await supabase
          .from('users')
          .select('id, name, reporting_manager_id')
          .eq('id', hrUserId)
          .single();

        const title = 'New Candidates Assigned';
        const candidateCount = candidateIds.length;
        const msg = `You have been assigned ${candidateCount} new candidate(s) to follow up on (48h SLA).`;

        // In-app Notification to recruiter
        await supabase.from('notifications').insert({
          user_id: hrUserId,
          message: msg,
          type: 'task_assigned',
          severity: 'Medium',
          link_to: '/hrm/calls/queue',
          is_read: false
        });

        // In-app Notification to reporting manager
        if (hrUser?.reporting_manager_id) {
          const mgrMsg = `Lead Allocation: ${hrUser.name || 'Recruiter'} has been assigned ${candidateCount} candidate(s) (48h SLA).`;
          await supabase.from('notifications').insert({
            user_id: hrUser.reporting_manager_id,
            message: mgrMsg,
            type: 'task_assigned',
            severity: 'Medium',
            link_to: '/hrm/calls/queue',
            is_read: false
          });
        }

        // FCM Push Notification
        await supabase.functions.invoke('send-notification', {
          body: {
            userIds: [hrUserId, hrUser?.reporting_manager_id].filter(Boolean),
            title: title,
            message: msg,
            data: { type: 'task_assigned' }
          }
        });
      } catch (e) {
        console.warn('Failed to send assignment notification:', e);
      }
    }

    res.status(200).json({ success: true });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 9. POST /hrm/letters - Create letter draft with auto-fill logic
export const createLetter = async (req: Request, res: Response) => {
  try {
    const { letter_type, candidate_id, employee_id } = req.body;
    const letter = await createLetterDraft(letter_type, candidate_id, employee_id, (req as any).user.id);
    res.status(201).json(toCamelCase(letter));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Creates a draft letter from the type's template with every placeholder filled from the
 * candidate / screening / employee data. Used by POST /hrm/letters and by the automatic
 * offer (shortlisted/offer) and appointment (joined) drafts in moveStage.
 */
/** "HR Manager" for role id "hr_manager"; admin-type roles read as "Human Resources" on letters. */
async function roleDisplayName(roleId: string | null | undefined): Promise<string> {
  if (!roleId) return '';
  if (/^(admin|super_?admin|developer)$/i.test(roleId)) return 'Human Resources';
  const { data } = await supabase.from('roles').select('display_name').eq('id', roleId).maybeSingle();
  return data?.display_name || roleId.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export async function createLetterDraft(
  letter_type: string,
  candidate_id: string | null | undefined,
  employee_id: string | null | undefined,
  actorId: string | null | undefined,
) {
    // 1. Fetch template
    const { data: template, error: tempErr } = await supabase
      .from('hrm_letter_templates')
      .select('*')
      .eq('letter_type', letter_type)
      .single();

    if (tempErr) throw tempErr;

    // 2. Fetch templates mapping data
    const today = formatLetterDate(new Date());
    let name = '';
    let designation = '';
    let department = 'Operations';
    let ctcAnnual = '0.00';
    let ctcMonthly = '0.00';
    // Never default to "today": an offer saying "join on or before <today>" is wrong.
    let joiningDate = 'the date mutually agreed with HR';
    const probationDays = '90';
    let reportingManager = 'HR Department';
    let location = 'Head Office';

    if (candidate_id) {
      const { data: cand } = await supabase
        .from('candidate_referrals')
        .select('*')
        .eq('id', candidate_id)
        .single();

      const { data: screening } = await supabase
        .from('hrm_screening_forms')
        .select('*')
        .eq('candidate_id', candidate_id)
        .maybeSingle();

      if (cand) {
        name = cand.candidate_name;
        designation = cand.candidate_role;

        // Position the candidate applied for supplies location / department / reporting manager.
        const { data: position } = cand.position_id
          ? await supabase.from('hrm_positions').select('location, department, reporting_manager').eq('id', cand.position_id).maybeSingle()
          : { data: null as any };
        location = position?.location || cand.site_location || location;
        department = position?.department || department;
        reportingManager = position?.reporting_manager || reportingManager;

        // Joining date: confirmed date > recorded joining date > screening availability > today + notice period.
        const noticeDays = Number(screening?.notice_period_days);
        const known = cand.confirmed_joining_date || cand.joining_date || screening?.availability_date;
        if (known) {
          joiningDate = formatLetterDate(known) || joiningDate;
        } else if (screening && Number.isFinite(noticeDays) && noticeDays >= 0) {
          joiningDate = formatLetterDate(new Date(Date.now() + noticeDays * 24 * 3600 * 1000));
        }
      }

      if (screening) {
        // expected_ctc is captured as a MONTHLY figure (ScreeningFormPanel: "Expected Monthly CTC").
        // Probation is company policy (default above), not the candidate's notice period.
        const monthly = Number(screening.expected_ctc);
        if (Number.isFinite(monthly) && monthly > 0) {
          ctcMonthly = monthly.toFixed(2);
          ctcAnnual = (monthly * 12).toFixed(2);
        }
      }
    } else if (employee_id) {
      const { data: emp } = await supabase
        .from('users')
        .select('*, reporting_manager:reporting_manager_id(name)')
        .eq('id', employee_id)
        .single();
      if (emp) {
        name = emp.name;
        designation = await roleDisplayName(emp.role_id) || '';
        reportingManager = (emp as any).reporting_manager?.name || reportingManager;
        if (emp.joining_date) joiningDate = formatLetterDate(emp.joining_date) || joiningDate;
      }
    }

    // 3. Generate Ref Number
    const typeCode = TYPE_CODES[letter_type] || 'LT';
    const year = new Date().getFullYear();
    
    // Atomic per-type/year counter: never repeats after deletes or under concurrent drafting.
    const { data: refNumber, error: refErr } = await supabase.rpc('next_hrm_letter_ref', {
      p_type_code: typeCode, p_year: year,
    });
    if (refErr || !refNumber) throw refErr || new Error('Could not allocate a letter reference number');

    // HR Actor details
    const { data: hr } = await supabase
      .from('users')
      .select('name, role_id')
      .eq('id', actorId)
      .single();

    // Map all placeholders
    const placeholderVars = {
      candidate_name: name,
      designation: designation,
      department,
      joining_date: joiningDate,
      ctc_annual: ctcAnnual,
      ctc_monthly: ctcMonthly,
      probation_days: probationDays,
      reporting_manager: reportingManager,
      location: location,
      company_name: HRM_COMPANY_NAME,
      company_address: HRM_COMPANY_ADDRESS,
      hr_name: hr?.name || 'HR Team',
      // Role display name ("HR Manager"), never the raw role id ("admin").
      hr_designation: (await roleDisplayName(hr?.role_id)) || 'HR Department',
      issue_date: today,
      ref_number: refNumber,
      last_working_day: today,
      old_designation: designation,
      new_designation: designation,
      old_ctc: ctcMonthly,
      new_ctc: ctcMonthly,
      hike_percent: '0',
      incident_date: today,
      warning_level: 'First Warning',
      tenure_years: '0',
      tenure_months: '0'
    };

    // Pre-fill HTML body
    const resolvedBody = resolveTemplate(template.body_html, placeholderVars);

    // Save Draft
    const { data: letter, error: insertErr } = await supabase
      .from('hrm_letters')
      .insert({
        candidate_id: candidate_id || null,
        employee_id: employee_id || null,
        letter_type,
        template_snapshot: resolvedBody,
        variables_used: placeholderVars,
        ref_number: refNumber,
        status: 'draft',
        version: 1
      })
      .select()
      .single();

    if (insertErr) throw insertErr;

    return letter;
}

// 10. GET /hrm/letters/:id - Get resolved letter draft
export const getLetter = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { data: letter, error } = await supabase
      .from('hrm_letters')
      .select('*, candidate:candidate_id(candidate_name), employee:employee_id(name)')
      .eq('id', id)
      .single();

    if (error) throw error;
    res.status(200).json(toCamelCase(await withPdfUrl(letter)));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 11. GET /hrm/letters - Letters search logs
export const getLetters = async (req: Request, res: Response) => {
  try {
    const { candidateId, type, status, page = 1 } = req.query;
    const limit = 15;
    const fromIndex = (Number(page) - 1) * limit;
    const toIndex = fromIndex + limit - 1;

    let query = supabase
      .from('hrm_letters')
      .select('*, candidate:candidate_id(candidate_name), employee:employee_id(name)')
      .order('issued_at', { ascending: false, nullsFirst: true })
      .range(fromIndex, toIndex);

    if (candidateId) query = query.eq('candidate_id', candidateId);
    if (type) query = query.eq('letter_type', type);
    if (status) query = query.eq('status', status);

    const { data: letters, error } = await query;
    if (error) throw error;

    res.status(200).json(toCamelCase(await Promise.all((letters || []).map(withPdfUrl))));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 12. PATCH /hrm/letters/:id/issue - Generate PDF and email to candidate
export const issueLetter = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const actorId = (req as any).user.id;

    // Fetch draft details
    const { data: letter, error: fetchErr } = await supabase
      .from('hrm_letters')
      .select('*')
      .eq('id', id)
      .single();

    if (fetchErr) throw fetchErr;

    if (letter.status === 'revoked') {
      return res.status(400).json({ error: 'Cannot issue a revoked letter' });
    }

    // Verification check for terminations
    if (letter.letter_type === 'termination' && letter.status !== 'pending_approval' && (req as any).user.role !== 'admin') {
      return res.status(403).json({ error: 'Termination letters require admin approval before issuing' });
    }

    // Generate the PDF in memory and keep it in the private bucket (never in a public folder).
    let pdfStoragePath: string | null = null;
    const pdf = await generatePdf(letter.template_snapshot);
    if (pdf) {
      const target = letterPdfStoragePath(letter.letter_type, letter.ref_number);
      const { error: upErr } = await supabase.storage
        .from(LETTERS_BUCKET)
        .upload(letterPdfObjectPath(target), pdf, { contentType: 'application/pdf', upsert: true });
      if (upErr) console.error(`[hrm] letter PDF upload failed for ${letter.ref_number}:`, upErr.message);
      else pdfStoragePath = target;
    }

    // Update status to issued
    const { data: updated, error: updateErr } = await supabase
      .from('hrm_letters')
      .update({
        status: 'issued',
        pdf_path: pdfStoragePath,
        issued_by: actorId,
        issued_at: new Date().toISOString()
      })
      .eq('id', id)
      .select()
      .single();

    if (updateErr) throw updateErr;

    // Fetch candidate details for email delivery.
    // Offer letters are not emailed here: "Send offer" emails the candidate one message with the
    // accept link AND this PDF attached, instead of two separate emails for one offer.
    if (letter.candidate_id && letter.letter_type !== 'offer') {
      const { data: cand } = await supabase
        .from('candidate_referrals')
        .select('candidate_name, candidate_email, candidate_mobile')
        .eq('id', letter.candidate_id)
        .single();

      if (cand && cand.candidate_email) {
        const attachment = await letterPdfAttachment({ ...letter, pdf_path: pdfStoragePath });
        const letterTypeFormatted = letter.letter_type.charAt(0).toUpperCase() + letter.letter_type.slice(1);
        
        const emailHtml = `
          <div style="font-family: Arial, sans-serif; padding: 20px; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #e2e8f0; border-radius: 8px;">
            <h2 style="color: #006B3F; border-bottom: 2px solid #006B3F; padding-bottom: 10px;">Official Letter Issued</h2>
            <p>Dear <strong>${cand.candidate_name}</strong>,</p>
            <p>We are pleased to inform you that your official <strong>${letterTypeFormatted} Letter</strong> (Reference: <strong>${letter.ref_number}</strong>) has been issued by the HR Department of <strong>${HRM_COMPANY_NAME}</strong>.</p>
            ${attachment
              ? '<p>Please find the document attached to this email for your review.</p>'
              : `<p>Your letter is reproduced below for your review.</p><div style="border-top: 1px solid #e2e8f0; margin-top: 16px; padding-top: 16px;">${letter.template_snapshot}</div>`}
            <p>Should you have any questions or require further clarification, please feel free to reach out to your HR coordinator.</p>
            <br>
            <p>Best regards,</p>
            <p><strong>HR Operations Team</strong><br>${HRM_COMPANY_NAME}</p>
          </div>
        `;

        sendHrmEmailAsync({
          to: cand.candidate_email,
          subject: `${HRM_COMPANY_NAME}: Issued ${letterTypeFormatted} Letter - ${letter.ref_number}`,
          html: emailHtml,
          reportType: 'hrm_letters',
          ...(attachment ? { attachments: [attachment] } : {}),
        });

        if (cand.candidate_mobile) {
          triggerHrmSmsAsync(cand.candidate_mobile, `Dear ${cand.candidate_name}, your ${letterTypeFormatted} Letter (${letter.ref_number}) has been issued. Please check your email for the PDF.`);
        }
      }
    }

    // Insert feed entry
    if (letter.candidate_id) {
      await supabase.from('hrm_activity_feed').insert({
        candidate_id: letter.candidate_id,
        actor_id: actorId,
        type: 'letter_issued',
        payload: { letter_id: id, ref_number: letter.ref_number, letter_type: letter.letter_type }
      });
    }

    res.status(200).json(toCamelCase(await withPdfUrl(updated)));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 13. PATCH /hrm/letters/:id/approve - Approve template (admin only)
export const approveLetter = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { approved, note } = req.body;
    const actorId = (req as any).user.id;

    // Verify admin role
    const { data: user } = await supabase
      .from('users')
      .select('role_id')
      .eq('id', actorId)
      .single();

    if (!user || !['admin', 'super_admin', 'management'].includes(user.role_id)) {
      return res.status(403).json({ error: 'Only admins can approve letters' });
    }

    const nextStatus = approved ? 'issued' : 'draft';

    const { data: updated, error } = await supabase
      .from('hrm_letters')
      .update({
        status: nextStatus,
        approved_by: actorId,
        approval_note: note
      })
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;

    res.status(200).json(toCamelCase(updated));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 14. PATCH /hrm/letters/:id/revoke - Revoke issued letters
export const revokeLetter = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { data: updated, error } = await supabase
      .from('hrm_letters')
      .update({ status: 'revoked' })
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;
    res.status(200).json(toCamelCase(updated));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 14b. PUT /hrm/letters/:id - Update draft letter snapshot
export const updateLetterDraft = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { template_snapshot } = req.body;
    const { data: updated, error } = await supabase
      .from('hrm_letters')
      .update({ template_snapshot })
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;
    res.status(200).json(toCamelCase(updated));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 15. GET /hrm/letters/templates - Retrieve all seeded templates
export const getTemplates = async (req: Request, res: Response) => {
  try {
    const { data: templates, error } = await supabase
      .from('hrm_letter_templates')
      .select('*')
      .order('name');
    if (error) throw error;
    res.status(200).json(toCamelCase(templates));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 16. PUT /hrm/letters/templates/:type - Update template body (admin only)
export const updateTemplate = async (req: Request, res: Response) => {
  try {
    const { type } = req.params;
    const { body_html } = req.body;
    const actorId = (req as any).user.id;

    // Check admin
    const { data: user } = await supabase
      .from('users')
      .select('role_id')
      .eq('id', actorId)
      .single();

    if (!user || !['admin', 'super_admin'].includes(user.role_id)) {
      return res.status(403).json({ error: 'Unauthorized: Template manager restricted to Admin' });
    }

    const { data: updated, error } = await supabase
      .from('hrm_letter_templates')
      .update({ body_html, updated_by: actorId, updated_at: new Date().toISOString() })
      .eq('letter_type', type)
      .select()
      .single();

    if (error) throw error;

    res.status(200).json(toCamelCase(updated));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 17. GET /hrm/reports/funnel - Funnel conversions count
export const getFunnelReport = async (req: Request, res: Response) => {
  try {
    const { from, to } = req.query;

    let query = supabase.from('hrm_candidate_stages').select('*');
    if (from) query = query.gte('changed_at', from);
    if (to) query = query.lte('changed_at', to);

    const { data: history, error } = await query;
    if (error) throw error;

    const stages = ['new', 'contacted', 'screened', 'interview', 'offer', 'joined', 'rejected'];
    const funnelCounts: Record<string, number> = {};
    stages.forEach(s => { funnelCounts[s] = 0; });

    // Deduplicate to current active stages
    const { data: candidates } = await supabase.from('candidate_referrals').select('current_stage, created_at');
    (candidates || []).forEach(cand => {
      const stage = cand.current_stage || 'new';
      if (funnelCounts[stage] !== undefined) {
        funnelCounts[stage]++;
      }
    });

    res.status(200).json(funnelCounts);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 18. GET /hrm/reports/leaderboard - Top referrers count
export const getLeaderboardReport = async (req: Request, res: Response) => {
  try {
    const { from, to, metric = 'count' } = req.query;

    let query = supabase.from('candidate_referrals').select('referrer_name, current_stage');
    if (from) query = query.gte('created_at', from);
    if (to) query = query.lte('created_at', to);

    const { data: referrals, error } = await query;
    if (error) throw error;

    const board: Record<string, { name: string; count: number; joined: number }> = {};
    (referrals as any[])?.forEach((r: any) => {
      const key = r.referrer_name || 'Anonymous';
      if (!board[key]) {
        board[key] = { name: key, count: 0, joined: 0 };
      }
      board[key].count++;
      if (r.current_stage === 'joined') {
        board[key].joined++;
      }
    });

    const list = Object.values(board).sort((a, b) => {
      if (metric === 'joined') return b.joined - a.joined;
      return b.count - a.count;
    });

    res.status(200).json(list);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

// 19. GET /hrm/reports/kpis - Key performance stats
export const getKpisReport = async (req: Request, res: Response) => {
  try {
    const { from, to } = req.query;

    let query = supabase.from('candidate_referrals').select('id, current_stage, created_at, joining_date');
    if (from) query = query.gte('created_at', from);
    if (to) query = query.lte('created_at', to);

    const { data: referrals, error } = await query;
    if (error) throw error;

    const total = referrals?.length || 0;
    const joined = referrals?.filter(r => r.current_stage === 'joined').length || 0;
    const conversionPct = total > 0 ? Number(((joined / total) * 100).toFixed(1)) : 0;

    // Avg days to hire calculation
    let totalDays = 0;
    let hireCount = 0;
    referrals?.forEach(r => {
      if (r.current_stage === 'joined' && r.joining_date) {
        const created = new Date(r.created_at);
        const joinedDate = new Date(r.joining_date);
        const diffTime = Math.abs(joinedDate.getTime() - created.getTime());
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        totalDays += diffDays;
        hireCount++;
      }
    });
    const avgDaysToHire = hireCount > 0 ? Math.round(totalDays / hireCount) : 0;

    // Call SLA check (contacted within 48 hours)
    let callSlaCount = 0;
    let SLAEligibleCount = 0;

    const referralIds = (referrals || []).map((r: any) => r.id);
    let allFirstCalls: any[] = [];
    if (referralIds.length > 0) {
      const { data: calls } = await supabase
        .from('hrm_call_logs')
        .select('candidate_id, called_at')
        .in('candidate_id', referralIds)
        .order('called_at', { ascending: true });
      allFirstCalls = calls || [];
    }

    // Map earliest call date per candidate in memory
    const firstCallMap: Record<string, string> = {};
    for (const call of allFirstCalls) {
      if (!firstCallMap[call.candidate_id]) {
        firstCallMap[call.candidate_id] = call.called_at;
      }
    }

    for (const r of (referrals || [])) {
      const created = new Date(r.created_at);
      const firstCallDateStr = firstCallMap[r.id];

      if (firstCallDateStr) {
        SLAEligibleCount++;
        const firstCall = new Date(firstCallDateStr);
        const diffMins = (firstCall.getTime() - created.getTime()) / (1000 * 60);
        if (diffMins <= 48 * 60) {
          callSlaCount++;
        }
      }
    }

    const callSlaPct = SLAEligibleCount > 0 ? Number(((callSlaCount / SLAEligibleCount) * 100).toFixed(1)) : 0;

    res.status(200).json({
      total,
      joined,
      conversionPct,
      avgDaysToHire,
      callSlaPct
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};
