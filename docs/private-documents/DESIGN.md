# Private `onboarding-documents` — Design & Contract

Goal: the `onboarding-documents` bucket becomes **private**. Every read goes through our
`/api/view-file` proxy, which authenticates the viewer and **authorizes each file** by purpose.
All agents implement against this document.

## 1. Access policy (decided by the product owner)
**Identity documents** (onboarding submission files: Aadhaar/PAN/bank proof/photo/signature/certificates,
candidate self-onboarding uploads, ID-card photos, compliance PDFs): the employee themself, the user who
created that submission (field officer / self-enrolment), and onboarding staff. Nobody else.

**Leave certificates** (`leave_requests.doctor_certificate`): the employee, their reporting manager (direct, and
that manager's manager), and onboarding staff/HR.

**Operational files** (snags, tickets, tasks, company/entity/site docs, assets/tools, odometer, anything else):
any logged-in **staff** user. Never candidates, kiosks or `unverified` users.

**Onboarding staff** roles: `admin, super_admin, superadmin, developer, director, admin_manager, hr, hr_ops,
hr_onboarding, hr_onboaring (legacy typo, keep), hr_recruitment, hr_manager, hr_head`.

**Candidate viewer** (self-onboarding, no login): only paths under `<their submissionId>/`.

## 2. Classifying a path (server, `api/_lib/onboardingDocumentAccess.ts`)
Path = bucket-relative, e.g. `3f2…/identity/1712345/aadhaar.jpg`. First matching rule wins:
1. Viewer is onboarding staff → allow.
2. Candidate viewer → allow iff path starts with `${submissionId}/`.
3. First segment == viewer uid → allow (own uploads).
4. **Identity** if any of:
   - path is in `public.onboarding_document_paths` (index table, §4) → allow iff viewer uid is that submission's
     `user_id` or `created_user_id`;
   - first segment is a UUID that is an `onboarding_submissions.id` (candidate uploads) → same check;
   - path starts with `id-card-photos/<submissionId>/` → same check;
   - path matches `<x>/compliance_sheets/…` → staff only (rule 1);
   - path's 2nd segment is `identity` (new uploads, §5) → owner (rule 3) or staff only.
5. **Leave** if 2nd segment is `leave`, or a `leave_requests` row has `doctor_certificate->>path = path` →
   allow iff viewer is the leave's `user_id`, or that user's `reporting_manager_id`, or that manager's
   `reporting_manager_id`.
6. Otherwise **operational** → allow iff viewer is staff (active user, role not in `unverified, kiosk`,
   not `is_blocked`).
Lookups are cached in-memory (LRU, 10 min, keyed by path / uid). Deny = 403.

## 3. File access tokens (sync-friendly auth for `<img>`, native, Leaflet HTML strings, PDFs)
- Format: `base64url(JSON{v:1,k:'u'|'c',sub,exp})` + `.` + `base64url(HMAC_SHA256(secret, payloadPart))`.
  `k:'u'` → `sub` = user id; `k:'c'` → `sub` = submissionId. `exp` = unix seconds.
- Secret: `FILE_ACCESS_TOKEN_SECRET` env, else `sha256('file-token:' + SUPABASE_SERVICE_ROLE_KEY)`.
- TTL: users 12h, candidates 2h. Verified with `timingSafeEqual`. Module: `api/_lib/fileAccessToken.ts`
  (`signFileAccessToken`, `verifyFileAccessToken`).
- Issue for users: `GET /api/file-token` (Bearer auth; user must be staff per §1 rule 6 *or* any active
  user — any logged-in non-blocked user may get a token; authorization happens per file).
  Vercel: rewrite `/api/file-token` → `/api/view-file?action=token`. Express: route in `src/server.ts`.
  Response `{ token, expiresAt }` (ISO).
- Issue for candidates: `POST /api/hrm/public/onboarding/:token/file-token` (candidate session guard) →
  `{ token, expiresAt }` with `k:'c', sub: submissionId`.
- `/api/view-file/<bucket>/<path>?ft=<token>`: auth order = `ft` → Bearer → session cookie. For
  `onboarding-documents` the §2 authorization runs; other restricted buckets keep "any valid user".
  Restricted responses: `Cache-Control: private, max-age=3600` (browser only, never shared caches).
  Invalid/expired token → 401 `{code:'token_expired'}`.

## 4. Index table (migration `supabase/migrations/20261208_private_onboarding_documents.sql`)
- `public.onboarding_document_paths(path text primary key, submission_id uuid not null references
  onboarding_submissions(id) on delete cascade, created_at timestamptz default now())`, RLS on, no client policies.
- Trigger `AFTER INSERT OR UPDATE` on `onboarding_submissions`: extract every string at JSON key `path`
  (any depth) from the row (`jsonb_path_query(to_jsonb(NEW), 'strict $.**.path')`) **and** any
  `/onboarding-documents/<path>` found inside `url`/`preview` strings; upsert into the index.
- Backfill from all existing rows.
- Storage RLS cleanup on `storage.objects` for this bucket: drop `"Public Access"`,
  `"Authenticated users view onboarding documents"`, legacy listing/select policies; SELECT for authenticated =
  own folder OR `is_onboarding_staff()` (direct client reads are rare; the proxy uses the service role).
  Keep INSERT as today (do not break HR uploads into other folders). Fix `is_onboarding_staff()` to include the
  §1 staff list.
- **Separate** migration `20261208b_flip_onboarding_documents_private.sql`: `update storage.buckets set public=false
  where id='onboarding-documents'`. Applied LAST (see §7).

## 5. Upload purpose (new uploads are classified by path)
`type UploadPurpose = 'identity' | 'leave' | 'ops'`. `api.uploadDocument(file, bucket, submissionId?, customPath?,
purpose?)` builds `${uid}/${purpose}/${ts}/${name}` when `purpose` is given (legacy default stays
`${uid}/documents/…` = unclassified → operational unless indexed). `processFilesForUpload` (onboarding + leave)
uses `identity` / `leave`. `<UploadDocument purpose=…>` prop passes it through; default comes from
`OnboardingDataSourceContext` (onboarding steps → `identity`), else `'ops'`. Leave screens → `'leave'`.
Offline attachments (`saveOfflineAware`) keep their `${uid}/${table}/…` paths; `onboarding_submissions` ones are
indexed by the trigger after sync, leave ones by `leave_requests` lookup.

## 6. Client
- `utils/fileAccessToken.ts`: in-memory + `localStorage('paradigm_file_token')` (`{token, expiresAt, kind}`);
  `ensureFileAccessToken()` (fetch via `apiFetch('/api/file-token')` with Bearer), auto-refresh at half-life and
  on auth change, cleared on logout; `setCandidateFileAccessToken(token, expiresAt)` for candidate pages (memory
  only); `getFileAccessToken()` sync; `subscribeFileAccessToken(cb)`.
- `utils/fileUrl.ts`:
  - `PRIVATE_PROXY_BUCKETS = ['onboarding-documents']`.
  - `getProxyUrl(urlOrPathOrFile)` — **sync**; for a private-bucket object (public URL, `/object/sign/` URL,
    `/api/view-file/…` URL with or without old `ft`, or bare path) returns
    `getApiUrl('/api/view-file/onboarding-documents/<encoded path>') + '?ft=' + token` on **all** platforms
    (web, dev, native). Other buckets keep current behaviour.
  - `toCanonicalStorageUrl(x)` — token-free Supabase public-format URL; this is what gets **stored** in DB/JSON.
  - `fetchStorageFile(x): Promise<Blob>` — for PDF/canvas code; uses the proxy URL.
  - `useFileAccessTokenVersion()` hook so lists re-render when the token rotates.
- Never persist a tokenized URL: writers store `toCanonicalStorageUrl` / path; display code calls `getProxyUrl`.
- App start: `ensureFileAccessToken()` after session restore (App.tsx), before heavy lists render where possible.

## 7. Rollout order
1. Deploy server + client (bucket still public; everything already flows through the proxy + tokens).
2. Apply `20261208_private_onboarding_documents.sql` (index + RLS cleanup).
3. Wait for Android/iOS users to update (old app versions load raw public URLs and will break after the flip).
4. Apply `20261208b_flip_onboarding_documents_private.sql`.
