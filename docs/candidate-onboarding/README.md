# Candidate Self-Onboarding

A shortlisted candidate receives an offer link, accepts it online (OTP-verified), fills the onboarding
form themselves on a public page (no ERP login), and HR reviews it: request changes ↺, verify (employee +
login created), mark joined.

```
shortlisted → offer issued → offer ACCEPTED → onboarding link sent → candidate fills
→ submitted → HR review ─┬─ changes requested → candidate fixes → resubmitted
                          └─ verified → employee + login created → JOINED
```

Related docs:
- `CONTRACT.md`: tables, endpoints, shapes and statuses (the single source of truth).
- `STEP_COMPONENTS_API.md`: how the onboarding step components run in internal mode and in candidate mode.

## 1. Setup

### 1.1 Apply the migration
`supabase/migrations/20261207_hrm_candidate_onboarding.sql` (idempotent; review it, then run it on staging first):
- creates `hrm_onboarding_invites`, `hrm_offer_responses`, `hrm_onboarding_review_comments`,
  `hrm_policy_acknowledgements` and `public_rate_limits` (RLS on, HR/admin only, **no anon access**);
- adds `onboarding_submission_id, onboarding_status, confirmed_joining_date, employee_user_id,
  offer_responded_at` to `candidate_referrals`;
- adds `candidate_id, source, review_round` to `onboarding_submissions` and makes `user_id` nullable;
- drops `hrm_activity_feed_type_check`, because the original check rejects every new activity type.

### 1.2 Storage
The bucket `onboarding-documents` must exist (the internal flow already uses it). Candidate uploads go through
service-role `createSignedUploadUrl` and `createSignedUrl` under `<submissionId>/<docType>/…`. Previews use the
bucket's public URL, the same as the internal flow.

**Known risk (tracked for a separate PR):** `onboarding-documents` is a public bucket and is used across the
whole app (ID cards, compliance/EVF PDFs, team map, vehicles, leave certificates, offline sync — ~30 call sites).
The standard is a private bucket with short-lived signed URLs and bucket-level size/type limits; that switch is
app-wide and will ship as its own PR with a full regression test.

Until then, candidate uploads are verified server-side: when a draft save first references a file, the API
checks it exists, is ≤ 10 MB and that its content (magic bytes, not the declared type) is JPEG, PNG, WebP or
PDF. Failing files are deleted and the save returns 422 `invalid_file`.

**Browser storage:** in candidate mode the onboarding store is never written to `localStorage` (server autosave
is the only copy); the in-memory store is cleared on submit, link errors, page hide and leaving the page.

### 1.3 Environment variables (API server: `src/server.ts` and the Vercel `api/hrm.ts`)
| Variable | Default | Purpose |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL` / `SUPABASE_URL` | — | Required. Public endpoints use the service role. |
| `APP_URL` (or `VITE_APP_URL`) | `https://app.paradigmfms.com` | Base for candidate links (`<APP_URL>/#/public/offer/<token>`, `/#/public/onboarding/<token>`), for the HR review link and for the password-setup redirect. |
| `HRM_AUTO_SEND_ONBOARDING_ON_ACCEPT` | on | Set to `false` to stop the onboarding link going out automatically when an offer is accepted. |
| `HRM_ONBOARDING_RETENTION_DAYS` | `90` | DPDP purge of declined, expired or revoked self-service drafts and their files. Use a small value to test. |
| `HRM_ONBOARDING_ASSIGNABLE_ROLES` | `field_staff, technician, multitech, hvac_technician, plumber, plumber_carpenter, technical_reliever, electrician, security_guard, housekeeping, supervisor, site_supervisor` | Comma-separated employee roles HR may assign on Verify (only ids that exist in `roles` are offered). Admin / HR / management / finance / manager / kiosk roles are always refused — grant elevated access later from User Management. |
| `HR_CONTACT_EMAIL` | `settings.email_config` reply-to / from | HR contact shown to candidates when no HR user is assigned. |

### 1.4 SMTP pool routing
Go to HR → Email Config → SMTP pool. On the account(s) that should send these emails, tick the report types:
- `hrm_offer`: offer link emails;
- `hrm_onboarding`: onboarding invites, OTP codes, change requests, reminders, the welcome email and HR/referrer notifications;
- `hrm_letters`: reserved for HR letters.

If no pool account has a type, sending falls back to the global `settings.email_config`, as before.
Each email can be overridden with an active `email_templates` row named `hrm_<kind>` (`hrm_offer_invite`,
`hrm_onboarding_invite`, `hrm_otp`, `hrm_changes_requested`, `hrm_reminder`, `hrm_verified_welcome`) using
`{{candidate_name}}`, `{{link}}`, `{{expires_at}}` and the other vars listed in CONTRACT §3.

### 1.5 Automation
`runHrmOnboardingAutomation` handles link expiry, one reminder before an onboarding link expires (48 h), one
offer reminder (48 h without a response) and the DPDP purge. It runs:
- every 15 minutes from the Express server's unified scheduler (`src/services/unifiedJobScheduler.ts`);
- at the start of every `processSchedules` run (email rules).

On a Vercel-only deployment without the Express server, it runs only when an email rule fires. Add a cron
that triggers an email rule, or add a dedicated cron, if that is not frequent enough.

## 2. The flow

| Who | Where | What happens |
|---|---|---|
| HR | Candidate detail → *Candidate Onboarding* card | **Send offer link**: uses the latest issued offer letter. Status → `offer_pending`. |
| Candidate | `#/public/offer/<token>` | Email OTP → reads the letter → **Accept** (joining date + typed signature) or **Decline** (reason). Status → `offer_accepted` / `offer_declined`. On accept, the onboarding link is emailed automatically. |
| HR (optional) | Card, or Call Queue bulk action | **Send onboarding link** (an override reason is needed if the offer was not accepted online), **Resend**, **Copy link**, **Revoke**. |
| Candidate | `#/public/onboarding/<token>` | OTP → DPDP consent → wizard (personal … documents, policies, review). Autosaves; **Submit to HR**. Status: `invited → opened → in_progress → submitted`. |
| HR | Card → *Review submission* / *Request changes* | Comments per step and field. The candidate gets a new link, sees the comments in a banner, fixes them and resubmits (round N+1). |
| HR | Card → *Verify & create employee* (or the Verification dashboard) | Creates or links the login (`field_staff` by default), employee code PARA-/SW-xxxx, and sends the welcome email with a password-setup link. Status → `verified`. |
| HR | Card → *Mark joined* | Moves the pipeline stage to `joined` (referral bonus, appointment letter draft, probation date). Status → `joined`. |

Links are valid for 7 days. Only token hashes are stored. Every personal-data endpoint needs the OTP session
(`X-Candidate-Session`, valid for 2 hours). An OTP is valid for 10 minutes, allows 5 attempts and at most 3 sends per hour.

## 3. Manual test checklist

### 3.1 Links and security (each of these must be rejected)
- [ ] an expired token (410 `expired`)
- [ ] a revoked token (410 `revoked`)
- [ ] the old token after a **Resend** (404 `invalid`)
- [ ] a token after verification (410 `used`)
- [ ] the 6th wrong OTP (400 `too_many_attempts`)
- [ ] personal data requested before the OTP (`/draft`, `/offer`: 401 `session_required`)
- [ ] an upload or download path belonging to another submission (403 `forbidden_path`; on `PATCH` the file is dropped)
- [ ] HR-only fields in a `PATCH` (`employeeId`, `salary`, `organizationId`, `designation`, `verifiedStatus`…): stripped, stored values kept

### 3.2 Happy path
- [ ] Send the offer, then open it in an incognito window and accept it with the OTP.
- [ ] Check that the onboarding link arrives automatically.
- [ ] Fill every step with uploads, acknowledge the 4 policies and submit.
- [ ] HR requests changes on Bank details. The candidate sees the comment, fixes it and resubmits (round 2).
- [ ] HR verifies. The Verify dialog shows only basic employee roles, pre-selected from the designation. Check that the employee and login are created with that role and the welcome email arrives.
- [ ] Verify with `roleId: 'admin'` (or any HR/manager role) via the API → 403 `forbidden_role`.
- [ ] Mark joined. Check that the candidate shows as `joined`, the referral bonus processing starts, the probation date is counted from the confirmed joining date, exactly one appointment letter **draft** exists, no second offer letter was drafted, and the candidate did **not** get a second welcome email.
- [ ] Upload a renamed `.exe`/`.txt` as `photo.jpg` → the next save returns `invalid_file` and the object is deleted from storage.
- [ ] After submitting (and after closing the tab), `localStorage['paradigm_onboarding_draft']` holds no candidate data.

### 3.3 Decline path
- [ ] The candidate declines and the status becomes `offer_declined`.
- [ ] With `HRM_ONBOARDING_RETENTION_DAYS` set to 0 or 1, check that the automation purges the self-service draft and its files.

### 3.4 Regression
- [ ] The internal `/onboarding/add/*` flow works exactly as before: autosave, uploads, pincode, uniforms, Perfios/e-sign and HR approve.
- [ ] Approving an internal submission from the Verification dashboard is unchanged.
- [ ] The HR Call Queue with the onboarding filter set to "All" shows the same candidates as before.
