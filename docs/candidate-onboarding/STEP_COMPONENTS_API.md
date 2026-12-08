# Onboarding step components: integration API for the candidate shell

This doc is for whoever builds `pages/public/CandidateOnboarding.tsx` (CONTRACT §7). It explains how to
render the existing onboarding step components outside the ERP `/onboarding/add/*` routes, for an
unauthenticated candidate.

The internal flow (`pages/onboarding/AddEmployee.tsx` with `/onboarding/add/<step>` routes and
`<Outlet context>`) still works exactly as before. Without a provider, everything falls back to the
internal behaviour.

---

## 1. Modules

### `services/onboardingDataSource.ts`

| Export | Purpose |
|---|---|
| `type OnboardingMode = 'internal' \| 'candidate'` | |
| `type StepKey` | Keys accepted by `PATCH /draft`: `personal, address, organization, family, education, bank, uan, esi, gmc, uniforms, biometrics` |
| `type ReviewStepKey` | Comment step keys: the StepKeys above (without biometrics) plus `documents` and `policies` |
| `interface ReviewComment` | `{ id, stepKey, fieldKey?, comment, reviewRound?, createdAt?, resolvedAt? … }` (camelCase from `GET /draft` → `openComments`) |
| `interface OnboardingDataSource` | The CONTRACT §6 interface |
| `internalDataSource` | Wraps the existing `api.*` calls. This is the default. |
| `createCandidateDataSource(token, sessionToken, { openComments })` | Public-API implementation. It calls `/api/hrm/public/onboarding/:token/*` with the `X-Candidate-Session` header, through `apiFetch` with no Supabase auth. |
| `class OnboardingApiError` | Thrown for any non-2xx response. Fields: `.status`, `.code`, and `.details` (the parsed JSON body). For example, a 422 gives `.details.missing: string[]`, and a 401 gives `.code === 'session_required'`. Network failures have `status 0, code 'network'`. |
| `ONBOARDING_ROUTE_STEPS` | Wizard order (see §2) |
| `ROUTE_STEP_SAVE_KEYS` | `routeStep → StepKey[]`: the columns a step writes |
| `ROUTE_STEP_COMMENT_KEYS` | `routeStep → ReviewStepKey[]`: the comments shown on that step |
| `saveRouteStep(ds, routeStep, data?)` | Calls `ds.saveStep` for every key in `ROUTE_STEP_SAVE_KEYS[routeStep]`. `data` defaults to the store. |
| `saveAllSteps(ds, data?)` | Saves all 11 StepKeys. Review calls this before submitting. |
| `hydrateOnboardingStoreFromDraft(draftData, submissionId)` | Resets `useOnboardingStore` and loads the draft into it (see §4) |
| `sanitizeStepData(value)` | Drops `File` objects and local blob previews before JSON transport. `saveStep` already applies it. |

### `contexts/OnboardingDataSourceContext.tsx`

| Export | Purpose |
|---|---|
| `<OnboardingDataSourceProvider value={ds} host={host}>` | Mount once around the step being rendered |
| `useOnboardingDataSource()` | Returns the active data source. Defaults to `internalDataSource`. |
| `useOnboardingMode()` / `useIsCandidateMode()` | |
| `useOnboardingStepHost()` | Used by the step components. It reads the provider `host` first, then falls back to the AddEmployee `<Outlet context>`. |
| `useStepComments(stepKeys)` / `useRouteStepComments(routeStep)` | Returns the open comments, filtered by step |
| `interface OnboardingStepHost` | See below |

```ts
interface OnboardingStepHost {
  onValidated: () => Promise<void>;          // REQUIRED. A step calls this after its form validated and wrote to the store.
  setToast?: (t: { message: string; type: 'success' | 'error' } | null) => void;
  goToStep?: (step: OnboardingStep) => void; // In-step links ("Go to Family Page", "Upload Missing Documents"). Default: navigate('/onboarding/add/<step>'). The candidate shell MUST pass this.
  onSubmitted?: () => void;                  // Candidate Review calls this after dataSource.submit() succeeded.
  isSubmitting?: boolean;                    // Optional; Review also tracks its own submitting state.
  onSubmit?: () => Promise<void>;            // Internal only. Candidate Review does not use it.
}
```

### `pages/onboarding/CorrectionsBanner.tsx`

`<CorrectionsBanner step={routeStep} />` is already rendered inside every step form. It shows the open
comments for that step and highlights the input whose `id` or `name` matches `fieldKey`. A `fieldKey`
can be `ifscCode`, `bank.ifscCode` or a dotted path; the last segment is tried as well. Clicking a
comment scrolls to the field. Render it yourself only for custom shell steps, such as a policies step.

---

## 2. Step order, components and keys

All the components are **default exports** in `pages/onboarding/`. None of them take props, except
`AadhaarScannerPage`. Each step renders `<form id="<routeStep>-form">`.

| # | routeStep (`OnboardingStep`) | Component file | Form id | Save keys (`ROUTE_STEP_SAVE_KEYS`) | Comment keys |
|---|---|---|---|---|---|
| 1 | `personal` | `PersonalDetails.tsx` | `personal-form` | personal, family | personal |
| 2 | `address` | `AddressDetails.tsx` | `address-form` | address | address |
| 3 | `organization` | `OrganizationDetails.tsx` | `organization-form` | organization | organization |
| 4 | `family` | `FamilyDetails.tsx` | `family-form` | family, personal | family |
| 5 | `education` | `EducationDetails.tsx` | `education-form` | education | education |
| 6 | `bank` | `BankDetails.tsx` | `bank-form` | bank | bank |
| 7 | `uan` | `UanDetails.tsx` | `uan-form` | uan | uan |
| 8 | `esi` | `EsiDetails.tsx` | `esi-form` | esi | esi |
| 9 | `gmc` | `GmcDetails.tsx` | `gmc-form` | gmc | gmc |
| 10 | `uniform` | `UniformDetails.tsx` | `uniform-form` | uniforms | uniforms |
| 11 | `documents` | `Documents.tsx` | `documents-form` | personal, bank, uan, esi, gmc, family, education | documents |
| 12 | `review` | `Review.tsx` | `review-form` | personal, biometrics (signature) | policies |

The route key is `uniform` but the data/comment key is `uniforms`. Always use the mapping constants
instead of string-munging.

**GMC skip rule** (same as AddEmployee): going forward from `esi`, skip `gmc` unless
`data.personal.salary != null && data.personal.salary > useEnrollmentRulesStore.getState().salaryThreshold`.
Going back from `uniform`, skip `gmc` under the same condition.

**Policies:** the step components do not include the policy acknowledgement step (CONTRACT §7,
`pages/public/candidatePolicies.ts`). The shell renders it, for example between `documents` and
`review`, and calls `POST /acknowledge`. For HR comments on it, use `useStepComments('policies')`.
Review also shows them in its banner.

`AadhaarScannerPage` is optional for the candidate. It takes `{ onComplete?: () => void; onCancel?: () => void }`.
In candidate mode it skips the recruiter GPS and anti-fraud face-match gate, writes the scanned data
into the store, and then calls `onComplete`. The default is `navigate('/onboarding/add/personal')`.

---

## 3. How a step works and how to move between steps

Each step keeps its form in sync with `useOnboardingStore`. Most steps use a debounced `watch` that
calls `update<Step>()`; this is unchanged. When its form is submitted, a step:
1. validates with yup. On failure it shows the field errors and calls `host.setToast(...)`.
2. writes the final values to the store.
3. awaits `host.onValidated()`.

So the shell's **Next** button submits the step's form. It does not call anything directly:

```tsx
<Button type="submit" form={`${currentStep}-form`}>Save & Next</Button>
```

The shell's `onValidated` saves, then advances:

```ts
const onValidated = async () => {
  try {
    await saveRouteStep(ds, currentStep);           // PATCH /draft for each key
    setCurrentStep(nextStepAfter(currentStep));     // apply the GMC skip rule
  } catch (e) {
    if (e instanceof OnboardingApiError && (e.status === 401 || e.code === 'session_required')) {
      // session expired → clear sessionStorage `cand_session_<token.slice(0,8)>` and show the OTP screen
    } else {
      setToast({ message: e.message, type: 'error' });
    }
  }
};
```

**Back** and step-chip clicks: call `saveRouteStep(ds, currentStep)` as best effort, without
re-validating, then change `currentStep`. The internal flow navigates back without validating too.

**Review step:** do not render a Next button. `Review.tsx` renders its own **Submit to HR** button,
which is `type="submit"` inside `review-form`. In candidate mode that button:
- requires the candidate signature and the mandatory documents. It uses the default enrollment rules
  because rules are not fetched without a session.
- calls `saveAllSteps(ds)`, then `ds.submit()`.
- on success: `host.setToast(success)`, then `host.onSubmitted()`. Show your "submitted" screen there,
  and call `useOnboardingStore.getState().reset()`.
- on failure: shows an inline error box listing `details.missing` from the 422, or the 409 message
  (`unresolved_comments`), and calls `host.setToast(error)`. A 401 surfaces as the error message
  "Your session has expired…". You can also check `onSubmitted` versus the toast.

The "Upload Missing Documents" button on Review calls `host.goToStep('documents')`. Documents calls
`goToStep('education' | 'family')`.

---

## 4. Store hydration (must happen before any step renders)

`useOnboardingStore` is a persisted Zustand store (localStorage key `paradigm_onboarding_draft`, the
same one HR uses on this browser). The step forms read their default values **on mount**. To hydrate:

```ts
const draft = await fetch(`/api/hrm/public/onboarding/${token}/draft`, { headers: { 'X-Candidate-Session': s } }).then(r => r.json());
hydrateOnboardingStoreFromDraft(draft.data, draft.submissionId);   // reset() + per-step merge, id = submissionId, status = 'draft'
const ds = createCandidateDataSource(token, s, { openComments: draft.openComments || [] });
// only now render the provider + step components
```

- Create `ds` once per session and comment set, with `useMemo`. Recreate it if you re-fetch the draft
  after a session refresh, because `openComments` is captured at creation.
- On unmount, after submit, and on logout/expiry, call `useOnboardingStore.getState().reset()` so the
  candidate's PII is not left in localStorage (DPDP).
- Do **not** reuse AddEmployee's `api.saveDraft` auto-save. Today the internal draft saving happens in
  `AddEmployee.tsx`: `handleSaveDraft` runs `api.saveDraft(store.data)` with a 2 s debounce on every
  store change, and `onValidated` saves before navigating. The candidate equivalent is
  `saveRouteStep(ds, step)` in `onValidated` and on back/chip navigation. Optionally add a debounced
  `saveRouteStep(ds, currentStep)` (about 3 s) on store changes for crash safety.

---

## 5. Rendering skeleton

```tsx
import PersonalDetails from '../onboarding/PersonalDetails';
// … other steps
import { OnboardingDataSourceProvider } from '../../contexts/OnboardingDataSourceContext';

const STEP_COMPONENTS: Record<OnboardingStep, React.ComponentType> = {
  personal: PersonalDetails, address: AddressDetails, organization: OrganizationDetails,
  family: FamilyDetails, education: EducationDetails, bank: BankDetails, uan: UanDetails,
  esi: EsiDetails, gmc: GmcDetails, uniform: UniformDetails, documents: Documents, review: Review,
} as any;

const host = useMemo(() => ({ onValidated, setToast, goToStep: setCurrentStep, onSubmitted }), [/* stable deps */]);
const Step = STEP_COMPONENTS[currentStep];

<OnboardingDataSourceProvider value={ds} host={host}>
  {/* same container classes as AddEmployee. The mobile (<768px) step layouts are dark-themed and expect bg-card */}
  <div className="bg-card p-6 sm:p-8 rounded-xl shadow-card">
    <Step key={currentStep} />
  </div>
</OnboardingDataSourceProvider>
```

- Keep `host` callbacks stable (`useCallback`/`useMemo`). `setToast` is a dependency of some effects;
  for example, Uniform re-fetches lookups when it changes.
- Use `key={currentStep}` so each step mounts fresh and reads the store.
- The steps use `useMediaQuery('(max-width: 767px)')` to choose a compact mobile layout. Those
  layouts use the dark ERP mobile palette (`text-white`, `bg-[#243524]`), so wrap them in a `bg-card`
  container like AddEmployee does. In candidate mode Review always uses its standard layout.
- The step components use `useNavigate`/`useOutletContext` internally, so they must render inside the
  app's Router. The public route in `App.tsx` already does. No `<Outlet>` is needed.
- Optionally reuse AddEmployee's `handleKeyDown` (Enter/arrow key focus navigation) on the container.

---

## 6. What changes in candidate mode (already implemented in the steps)

| Step | Candidate-mode behaviour |
|---|---|
| Personal | Employee ID and Monthly Salary fields are hidden, and the schema no longer requires them |
| Address | Pincode lookup goes through `ds.getPincodeDetails` (`GET /lookups?kind=pincode`, expects `{ city, state }`). ISMW migrant/GPS detection is skipped. |
| Organization | Read-only "Offered Role" summary (company, designation, department, work type). Only the **Joining Date** is editable. No org/structure/manpower/department API calls. Reporting manager, salary/compensation and the OSH fitness checklist are hidden. Submit writes only `joiningDate`. |
| Bank | Penny-drop verify is hidden. On a name mismatch the candidate must give a reason. The Field Officer acknowledgement is hidden and not set; HR records it at review. IFSC autofill still uses the public `ifsc.razorpay.com`. |
| UAN | EPFO OTP verification and "Generate new UAN" are hidden. An info note is shown instead. |
| ESI | "Verify ESI Number" (ESIC registry) is hidden |
| Uniform | Lookups come through `ds.getUniformLookups()` (`GET /lookups?kind=uniforms`). The "Edit Uniform Selection" / "Create Site Uniform Request" buttons are hidden. |
| Documents | In-step links use `host.goToStep` |
| Review | No Perfios/Aadhaar/UAN verification, no forms booklet or e-sign panel, no HR "Verify & Approve", no Employee ID row. Enrollment rules are not fetched. Submit = `saveAllSteps` + `ds.submit()`. |
| Uploads (`components/UploadDocument.tsx`) | `ds.uploadFile(file, docType)`: `POST /upload-url`, then `supabase.storage.from('onboarding-documents').uploadToSignedUrl(path, token, file)`. Delete-from-server on remove is skipped. "View full size" opens a new tab instead of the ERP `/document-viewer`. |
| Files without their own upload (AvatarUpload photo, drawn signature, earlier failed uploads) | `ds.saveStep` uploads any pending `UploadedFile` (one with a `File` or a `data:` preview but no `path`) through the signed-URL flow before the PATCH, so the server only receives storage `path`/`url`. |

Every step shows `<CorrectionsBanner>` when HR has open comments for it.

---

## 7. Backend expectations derived from the real components

These go to the public API agent:
- `GET /lookups?kind=uniforms` must return
  `{ siteUniforms: Record<organizationId, SiteUniformDetailsConfig>, gents: MasterGentsUniforms, ladies: MasterLadiesUniforms }`.
  These are the same shapes as `api.getAllSiteUniformDetails()`, `getMasterGentsUniforms()` and
  `getMasterLadiesUniforms()`; `gents`/`ladies` are `{ pants: [], shirts: [] }` objects, not arrays.
  The candidate's `organization.organizationId`, `department` and `designation` must be present in the
  draft, because they key the uniform config.
- `GET /lookups?kind=pincode&value=…` must return `{ city, state }`.
- `PATCH /draft` receives `UploadedFile` objects in the form `{ name, type, size, preview, url, path, … }`
  with storage paths under `<submissionId>/…`. The server should reject or ignore paths outside that prefix.
- Candidate writes still contain `personal.employeeId`, `personal.salary` and `verifiedStatus` objects
  (set by OCR) as the form state holds them. The server should ignore these on candidate writes, along
  with the CONTRACT §5 list.
- `submit` 422 body `{ code: 'validation', missing: string[] }` is shown verbatim as a list, so use
  human-readable labels.
