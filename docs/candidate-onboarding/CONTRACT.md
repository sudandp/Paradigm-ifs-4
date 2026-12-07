# Candidate Self-Onboarding — Shared Contract

Single source of truth for every agent/PR working on this feature. Do not change names here
without updating every consumer.

Lifecycle:
```
shortlisted → offer issued → offer ACCEPTED → onboarding link sent → candidate fills
→ submitted → HR review ─┬─ changes requested → candidate fixes → resubmitted
                          └─ verified → employee + login created → JOINED
```

## 1. Database (migration: `supabase/migrations/20261207_hrm_candidate_onboarding.sql`)

### `public.hrm_onboarding_invites`
| column | type | notes |
|---|---|---|
| id | uuid pk default gen_random_uuid() | |
| candidate_id | uuid not null fk candidate_referrals(id) on delete cascade | |
| submission_id | uuid null fk onboarding_submissions(id) on delete set null | null for purpose='offer' |
| letter_id | uuid null | offer letter id (purpose='offer') |
| purpose | text not null check in ('offer','onboarding') | |
| token_hash | text unique not null | sha256 hex of raw token |
| email | text not null | |
| mobile | text null | |
| status | text not null default 'pending' check in ('pending','opened','submitted','changes_requested','verified','accepted','declined','expired','revoked') | |
| expires_at | timestamptz not null | |
| sent_by | uuid null | public.users.id |
| sent_at, opened_at, submitted_at, verified_at | timestamptz | |
| resend_count | int default 0 | |
| reopened_count | int default 0 | |
| last_reopened_at | timestamptz | |
| otp_hash | text | sha256 of `${inviteId}:${otp}` |
| otp_expires_at | timestamptz | |
| otp_attempts | int default 0 | reset on new OTP |
| otp_sent_count | int default 0 | |
| otp_window_start | timestamptz | rolling 1h window for otp sends |
| otp_verified_at | timestamptz | |
| session_token_hash | text | sha256 of session token |
| session_expires_at | timestamptz | |
| reminder_sent_at | timestamptz | automation: one pre-expiry / no-response reminder per issued link |
| created_at, updated_at | timestamptz default now() | |

Partial unique index: one active invite per (candidate_id, purpose)
`WHERE status IN ('pending','opened','changes_requested')`.

### `public.hrm_offer_responses`
id, candidate_id (fk), invite_id (fk), letter_id (uuid null), response text check in ('accepted','declined'),
decline_reason text, confirmed_joining_date date, typed_signature_name text, ip text, user_agent text,
responded_at timestamptz default now().

### `public.hrm_onboarding_review_comments`
id, submission_id (fk onboarding_submissions on delete cascade), candidate_id uuid, step_key text not null
(one of: personal, address, organization, family, education, bank, uan, esi, gmc, uniforms, documents, policies),
field_key text null, comment text not null, review_round int not null default 1, created_by uuid,
created_at timestamptz default now(), resolved_at timestamptz null.

### `public.hrm_policy_acknowledgements`
id, submission_id (fk on delete cascade), policy_key text, policy_version text, acknowledged_at timestamptz default now(),
ip text. Unique (submission_id, policy_key, policy_version).

### `public.public_rate_limits`
key text pk, window_start timestamptz not null, count int not null default 0.

### Alter `candidate_referrals`
add `onboarding_submission_id uuid`, `onboarding_status text default 'not_sent'`, `confirmed_joining_date date`,
`employee_user_id uuid`, `offer_responded_at timestamptz`.

`onboarding_status` values:
`not_sent | offer_pending | offer_accepted | offer_declined | invited | opened | in_progress | submitted | changes_requested | verified | joined | expired | revoked`

### Alter `onboarding_submissions`
add `candidate_id uuid`, `source text default 'internal'` (`'internal' | 'candidate_self_service'`),
`review_round int default 0`. `user_id` stays nullable.

The migration also drops `hrm_activity_feed_type_check` (it only allowed the original 8 event types) and adds
check constraints `candidate_referrals_onboarding_status_check` and `onboarding_submissions_source_check`.

### RLS
Enable on all new tables. Policies: authenticated HR/admin roles may select/insert/update (follow the same role
check pattern used by existing hrm tables such as `hrm_activity_feed` / `candidate_referrals`). **No anon policies.**
Candidates reach data only through service-role API endpoints.

## 2. Token / OTP / session library — `src/api/lib/candidateToken.ts` (ALREADY WRITTEN)
Import from controllers as `../lib/candidateToken.js`. Exports:
- `generateRawToken(): string` — base64url 32 bytes
- `hashToken(raw: string): string` — sha256 hex
- `createInvite(supabase, {candidateId, purpose, email, mobile?, submissionId?, letterId?, sentBy?, ttlDays?}) → {invite, rawToken}` — revokes prior active invite of same purpose first
- `rotateInviteToken(supabase, inviteId, ttlDays?) → {invite, rawToken}` — new token, resend_count+1, status back to 'pending' unless 'changes_requested'
- `resolveInvite(supabase, rawToken, {allowStatuses?}) → {invite} | {error, code}` codes: `invalid | expired | revoked | used`
- `issueOtp(supabase, invite) → {otp} | {error, code:'rate_limited'}` (caller sends the OTP)
- `verifyOtp(supabase, invite, otp) → {sessionToken, expiresAt} | {error, code:'invalid_otp'|'otp_expired'|'too_many_attempts'}`
- `requireCandidateSession(invite, sessionTokenHeader) → boolean`
- `maskEmail(email)`, `maskMobile(mobile)`, `ACTIVE_INVITE_STATUSES`
- `rateLimit(supabase, key, limit, windowSeconds) → boolean` (true = allowed)
- `buildPublicLink(purpose, rawToken) → string` → `${APP_URL}/#/public/offer/<token>` or `/#/public/onboarding/<token>`
  (`APP_URL` from `process.env.APP_URL || process.env.VITE_APP_URL || 'https://app.paradigmfms.com'`)
- `expressCandidateGuard(getSupabase, purpose, {allowStatuses?})` — express middleware: resolves `req.params.token`, requires header
  `X-Candidate-Session`, attaches `req.candidateInvite`; responds 401 `{code:'session_required'}` / 410 `{code}`.

## 3. Email (`src/api/lib/hrmOnboardingEmails.ts`)
Exports `renderHrmOnboardingEmail(supabase, kind, vars) → {subject, html}` and
`sendHrmOnboardingEmail(supabase, {to, kind, vars})` (throws on failure) where kind ∈
`offer_invite | onboarding_invite | otp | changes_requested | reminder | verified_welcome`.
Loads an override from `email_templates` (by name `hrm_<kind>`) if one exists, else uses built-in branded HTML.
Vars: `candidate_name, candidate_role, link, expires_at, hr_contact, joining_date, comments, otp, purpose?`
(`comments` may be a string or `[{stepKey, fieldKey?, comment}]`).

Shared helper `src/api/lib/onboardingInviteService.ts`:
`createDraftAndSendOnboardingInvite(supabase, {candidateId, email?, sentBy?, ttlDays?, logPayload?})
→ {invite, link, submissionId, emailSent}` — email failure does NOT throw (`emailSent:false`); also exports
`logHrmActivity(supabase, candidateId, type, payload, actorId)` and `splitCandidateName(name)`.

Send via `sendEmailLogic({to, subject, html, reportType})` where reportType is:
- `hrm_offer` for offer_invite
- `hrm_onboarding` for everything else

`sendEmailLogic` (api/send-email.ts) routes by `reportType` through the SMTP pool
(`api/_lib/smtpPool.ts`: `getSmtpForReportType`, `incrementSmtpCounter`, `resetStaleSmtpCounters`)
falling back to `settings.email_config`.

## 4. HR API (authenticated; `src/api/controllers/hrmOnboarding.controller.ts`, mounted in `hrm.routes.ts`)
Base `/api/hrm`. JSON camelCase in/out.

| Method & path | Body | Response |
|---|---|---|
| GET `/candidates/:id/onboarding` | — | `{ onboardingStatus, invites: Invite[], submissionId, reviewRound, openComments: Comment[], offerResponse?, confirmedJoiningDate? }` |
| POST `/candidates/:id/send-offer` | `{ letterId?, email?, ttlDays? }` (409 `offer_letter_missing`) | `{ invite, link, emailSent }` |
| POST `/candidates/:id/send-onboarding-link` | `{ email?, ttlDays?, overrideReason? }` (409 `{code:'offer_not_accepted'}` unless overrideReason) | `{ invite, link, submissionId, emailSent }` |
| POST `/candidates/:id/resend-onboarding-link` | `{ ttlDays? }` | `{ invite, link, emailSent }` |
| DELETE `/candidates/:id/onboarding-link` | — | `{ ok: true }` |
| POST `/onboarding/:submissionId/request-changes` | `{ comments: [{stepKey, fieldKey?, comment}] }` | `{ ok, reviewRound }` |
| POST `/onboarding/:submissionId/verify` | `{ roleId? }` (default `field_staff`) | `{ ok, employeeUserId, employeeId }` |
| POST `/candidates/:id/mark-joined` | `{}` | `{ ok }` |
| POST `/candidates/bulk-send-onboarding-links` | `{ candidateIds: string[] }` | `{ sent: string[], skipped: {id, reason}[] }` (reasons: `not_found, offer_not_accepted, no_email, email_failed`, or an error message) |

Submission status "awaiting review" is `onboarding_submissions.status = 'pending'` (same as the internal flow);
the candidate draft is `'draft'`. `api.verifySubmission` (client) delegates candidate self-service submissions
to `POST /onboarding/:submissionId/verify` and refuses to auto-verify them.
`GET /api/hrm/queue?includeOnboarding=1` additionally lists shortlisted / interview / offer stage candidates.

`Invite` (camelCase): `{ id, purpose, status, email, expiresAt, sentAt, openedAt, submittedAt, resendCount, reopenedCount }` — never token hashes.
Every action logs to `hrm_activity_feed` (action types: `offer_link_sent, offer_accepted, offer_declined,
onboarding_link_sent, onboarding_link_resent, onboarding_link_revoked, onboarding_opened, onboarding_submitted,
onboarding_changes_requested, onboarding_verified, candidate_joined`).

## 5. Public API (unauthenticated, token-gated; `src/api/routes/publicOnboarding.routes.ts`)
Mounted at `/api/hrm/public` **before** the auth-protected hrm router in both `api/hrm.ts` (Vercel) and `src/server.ts`.
Session header: `X-Candidate-Session: <sessionToken>`.

| Method & path | Session? | Body | Response |
|---|---|---|---|
| GET `/candidate/:token` | no | — | `{ purpose, status, firstName, candidateRole, maskedEmail, maskedMobile, expiresAt, hrContact: {name, email} }` or 404 `{code:'invalid'}` / 410 `{code}` |
| POST `/candidate/:token/otp/send` | no | — | `{ ok, sentTo: maskedEmail }` / 429 |
| POST `/candidate/:token/otp/verify` | no | `{ otp }` | `{ sessionToken, expiresAt }` / 400 `{code}` |
| GET `/offer/:token` | yes | — | `{ candidateName, candidateRole, letterHtml?, letterPdfUrl?, letterRefNumber?, proposedJoiningDate? }` |
| POST `/offer/:token/respond` | yes | `{ response:'accepted'|'declined', declineReason?, confirmedJoiningDate?, typedSignatureName? }` | `{ ok, onboardingLinkSent: boolean }` |
| GET `/onboarding/:token/draft` | yes | — | `{ submissionId, status, reviewRound, data: OnboardingData (camelCase, HR-only fields stripped), openComments: Comment[], acknowledgements: {policyKey, policyVersion}[] }` |
| PATCH `/onboarding/:token/draft` | yes | `{ step: StepKey, data: object }` | `{ ok, updatedAt }` |
| POST `/onboarding/:token/upload-url` | yes | `{ fileName, contentType, size, docType }` | `{ path, signedUrl, token }` (Supabase `createSignedUploadUrl` on bucket `onboarding-documents`, path `<submissionId>/<docType>/<uuid>-<safeName>`) |
| POST `/onboarding/:token/download-url` | yes | `{ path }` (must start with `<submissionId>/`) | `{ url }` (5 min) |
| GET `/onboarding/:token/lookups` | yes | query `kind=pincode&value=560001` or `kind=uniforms` or `kind=ifsc&value=...` | pincode `{city, state, district, country}`; ifsc `{ifsc, bankName, branchName, city, state, address}`; uniforms `{siteUniforms: Record<orgId, config>, gents: {pants, shirts}\|null, ladies: …\|null}` |
| POST `/onboarding/:token/acknowledge` | yes | `{ policyKey, policyVersion }` | `{ ok }` |
| POST `/onboarding/:token/submit` | yes | — | `{ ok }` / 422 `{ code:'validation', missing: string[] }` (dotted camelCase paths, `policies`) / 409 `{ code:'used' }`. Open comments are resolved by the resubmit. |

Draft `GET` returns `status` = the invite status (`pending|opened|changes_requested`). Stored files are returned as
`{name, type, size, path}`; on `PATCH` a file is kept only if its path is under `<submissionId>/` or was already stored.
`organization.organizationId|organizationName|designation|department` are readable but never writable by the candidate.

HR-only fields that must be stripped on read and ignored on write (candidate mode):
`organization.siteId, organization.siteName, organization.hubId, organization.reportingManager*, organization.salary*,
organization.wage*, organization.ctc*, verification_usage, requires_manual_verification, portal_sync_status,
salary_change_request, employee_id, created_user_id, user_id, status, forms_generated, internalNotes`.

Step keys map to submission JSONB columns: personal, address, organization, family, education, bank, uan, esi, gmc,
uniforms, biometrics(documents live inside the step objects as today).

## 6. Frontend data-source abstraction (`services/onboardingDataSource.ts` + `contexts/OnboardingDataSourceContext.tsx`)
```ts
export type OnboardingMode = 'internal' | 'candidate';
export interface OnboardingDataSource {
  mode: OnboardingMode;
  saveStep(step: StepKey, data: any): Promise<void>;
  uploadFile(file: File, docType: string): Promise<{ path: string; url?: string }>;
  getFileUrl(path: string): Promise<string>;
  getPincodeDetails(pincode: string): Promise<any>;
  getUniformLookups(): Promise<{ siteUniforms: Record<string, SiteUniformDetailsConfig>; gents: MasterGentsUniforms; ladies: MasterLadiesUniforms }>;
  submit(): Promise<void>;
  openComments: ReviewComment[]; // [] in internal mode
}
export const internalDataSource: OnboardingDataSource;       // wraps existing api.* calls
export function createCandidateDataSource(token: string, sessionToken: string, init: {openComments: ReviewComment[]}): OnboardingDataSource;
```
`useOnboardingDataSource()` returns the context value; default = `internalDataSource` so the existing
`/onboarding/add/*` flow is unchanged when no provider is mounted.
`<OnboardingDataSourceProvider value={...} host?={...}>` (`host` replaces the AddEmployee `<Outlet context>` callbacks).
See `STEP_COMPONENTS_API.md`.

Candidate-mode rules inside step components: hide HR-only fields, skip any `useAuthStore` role checks,
skip paid verification calls (Perfios/Aadhaar/UAN lookups) — those happen on HR review.
Components read `openComments` to show a corrections banner and highlight fields for their step.

## 7. Frontend public routes (in `App.tsx`, outside ProtectedRoute, next to `/public/forms`)
- `/public/offer/:token` → `pages/public/CandidateOffer.tsx`
- `/public/onboarding/:token` → `pages/public/CandidateOnboarding.tsx`
Session token kept in `sessionStorage` key `cand_session_<first 8 chars of token>`.
Policies to acknowledge (constant in `pages/public/candidatePolicies.ts`): code_of_conduct, posh, employee_handbook, data_privacy — version `'2026-12'`.

## 8. Frontend HR client (`services/hrm.api.ts`)
Add to the exported hrm api object: `getCandidateOnboarding, sendOffer, sendOnboardingLink, resendOnboardingLink,
revokeOnboardingLink, requestOnboardingChanges, verifyOnboarding, markCandidateJoined, bulkSendOnboardingLinks`
— each calling the endpoints in §4 via the same fetch/auth pattern already used in that file.

## 9. Joining & role policy (least privilege)
- `GET /api/hrm/onboarding/assignable-roles?candidateId=` → `{ roles: {id, displayName}[], suggestedRoleId }`.
  Roles = `HRM_ONBOARDING_ASSIGNABLE_ROLES` allow-list ∩ `public.roles`, never admin/HR/management/finance/manager/kiosk.
- `POST /onboarding/:submissionId/verify { roleId? }` → 403 `forbidden_role` unless `roleId` is assignable; when omitted the
  role is suggested from the designation, else `field_staff`.
- `mark-joined` calls `moveStage` with server-internal options (never from the HTTP body): no generic candidate
  welcome email/SMS (already sent at verify), no offer-letter auto-draft when passing through `offer`, a single
  appointment-letter draft (HR issues it), probation counted from `confirmed_joining_date`.
