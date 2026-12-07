/**
 * Onboarding data-source abstraction (CONTRACT §6).
 *
 * The onboarding step components (pages/onboarding/*) are used in two places:
 *  - inside the ERP by logged-in HR / field staff (`/onboarding/add/*`) — "internal" mode,
 *    which keeps using the existing `api.*` / Supabase calls exactly as before;
 *  - by an unauthenticated candidate on the public self-onboarding page — "candidate" mode,
 *    where every read/write goes through the token-gated public API
 *    (`/api/hrm/public/onboarding/:token/*`, header `X-Candidate-Session`).
 *
 * Step components never call the network for persistence directly in candidate mode; they read
 * the active data source via `useOnboardingDataSource()` (contexts/OnboardingDataSourceContext).
 */
import { api } from './api';
import { supabase } from './supabase';
import { apiFetch } from '../utils/apiClient';
import {
    buildCanonicalStorageUrl,
    getProxyUrl,
    getProxyUrlForPath,
    isPrivateStorageReference,
    toCanonicalStorageUrl,
} from '../utils/fileUrl';
import { ensureFileAccessToken, getFileAccessToken } from '../utils/fileAccessToken';
import { compressImageFile, CLIENT_COMPRESSION_PRESETS } from '../utils/imageCompression';
import { useOnboardingStore } from '../store/onboardingStore';
import { DEFAULT_MASTER_GENTS_UNIFORMS, DEFAULT_MASTER_LADIES_UNIFORMS } from './uniformDefaults';
import type {
    OnboardingData,
    OnboardingStep,
    SiteUniformDetailsConfig,
    MasterGentsUniforms,
    MasterLadiesUniforms,
} from '../types';

export const ONBOARDING_DOCUMENTS_BUCKET = 'onboarding-documents';

export type OnboardingMode = 'internal' | 'candidate';

/** Keys accepted by `PATCH /onboarding/:token/draft` — map 1:1 to onboarding_submissions JSONB columns. */
export type StepKey =
    | 'personal'
    | 'address'
    | 'organization'
    | 'family'
    | 'education'
    | 'bank'
    | 'uan'
    | 'esi'
    | 'gmc'
    | 'uniforms'
    | 'biometrics';

/** Keys used by HR review comments (hrm_onboarding_review_comments.step_key). */
export type ReviewStepKey =
    | 'personal'
    | 'address'
    | 'organization'
    | 'family'
    | 'education'
    | 'bank'
    | 'uan'
    | 'esi'
    | 'gmc'
    | 'uniforms'
    | 'documents'
    | 'policies';

export interface ReviewComment {
    id: string;
    submissionId?: string;
    candidateId?: string | null;
    stepKey: ReviewStepKey;
    fieldKey?: string | null;
    comment: string;
    reviewRound?: number;
    createdBy?: string | null;
    createdAt?: string;
    resolvedAt?: string | null;
}

export interface UniformLookups {
    /** Site uniform configuration keyed by organizationId (same shape as api.getAllSiteUniformDetails()). */
    siteUniforms: Record<string, SiteUniformDetailsConfig>;
    gents: MasterGentsUniforms;
    ladies: MasterLadiesUniforms;
}

export interface OnboardingDataSource {
    mode: OnboardingMode;
    saveStep(step: StepKey, data: any): Promise<void>;
    uploadFile(file: File, docType: string): Promise<{ path: string; url?: string }>;
    getFileUrl(path: string): Promise<string>;
    getPincodeDetails(pincode: string): Promise<any>;
    getUniformLookups(): Promise<UniformLookups>;
    submit(): Promise<void>;
    openComments: ReviewComment[]; // [] in internal mode
}

/**
 * Error thrown by the candidate data source for non-2xx responses.
 * `details` carries the parsed JSON body (e.g. `{ code: 'validation', missing: [...] }`).
 */
export class OnboardingApiError extends Error {
    status: number;
    code?: string;
    details?: any;
    constructor(message: string, status: number, code?: string, details?: any) {
        super(message);
        this.name = 'OnboardingApiError';
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Step key mappings (route step ↔ data/comment keys)
// ─────────────────────────────────────────────────────────────────────────────

/** Wizard step order — identical to AddEmployee's stepper. */
export const ONBOARDING_ROUTE_STEPS: OnboardingStep[] = [
    'personal', 'address', 'organization', 'family', 'education', 'bank',
    'uan', 'esi', 'gmc', 'uniform', 'documents', 'review',
];

/** Which review-comment step_key(s) belong to a wizard (route) step. */
export const ROUTE_STEP_COMMENT_KEYS: Record<OnboardingStep, ReviewStepKey[]> = {
    personal: ['personal'],
    address: ['address'],
    organization: ['organization'],
    family: ['family'],
    education: ['education'],
    bank: ['bank'],
    uan: ['uan'],
    esi: ['esi'],
    gmc: ['gmc'],
    uniform: ['uniforms'],
    biometrics: [],
    documents: ['documents'],
    review: ['policies'],
};

/**
 * Which submission columns a wizard step writes into the onboarding store, i.e. which
 * `saveStep` calls must be made when the candidate leaves that step.
 * (Documents writes into several step objects; Personal also syncs the emergency
 * contact into `family`; Review stores the signature in `personal` + `biometrics`.)
 */
export const ROUTE_STEP_SAVE_KEYS: Record<OnboardingStep, StepKey[]> = {
    personal: ['personal', 'family'],
    address: ['address'],
    organization: ['organization'],
    family: ['family', 'personal'],
    education: ['education'],
    bank: ['bank'],
    uan: ['uan'],
    esi: ['esi'],
    gmc: ['gmc'],
    uniform: ['uniforms'],
    biometrics: ['biometrics'],
    documents: ['personal', 'bank', 'uan', 'esi', 'gmc', 'family', 'education'],
    review: ['personal', 'biometrics'],
};

export const ALL_STEP_KEYS: StepKey[] = [
    'personal', 'address', 'organization', 'family', 'education', 'bank',
    'uan', 'esi', 'gmc', 'uniforms', 'biometrics',
];

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

const isUploadedFileLike = (v: any): boolean =>
    !!v && typeof v === 'object' && !Array.isArray(v) &&
    typeof v.name === 'string' && 'preview' in v && ('size' in v || 'type' in v);

/**
 * Prepare step data for JSON transport: drops in-memory `File` objects and heavy local
 * previews (data:/blob: URLs) once a stored copy (url/path) exists.
 */
export const sanitizeStepData = (value: any): any => {
    if (value === null || value === undefined) return value;
    if (typeof File !== 'undefined' && value instanceof File) return undefined;
    if (typeof Blob !== 'undefined' && value instanceof Blob) return undefined;
    if (Array.isArray(value)) return value.map(sanitizeStepData);
    // Never send a tokenized display URL (…/api/view-file/…?ft=…) to the server.
    if (typeof value === 'string' && isPrivateStorageReference(value)) return toCanonicalStorageUrl(value);
    if (typeof value !== 'object') return value;

    if (isUploadedFileLike(value)) {
        const { file: _file, progress: _progress, ...rest } = value;
        const preview: string = typeof rest.preview === 'string' ? rest.preview : '';
        const isLocalPreview = preview.startsWith('data:') || preview.startsWith('blob:');
        if (isLocalPreview && (rest.url || rest.path)) {
            rest.preview = rest.url || '';
        } else if (preview.startsWith('blob:')) {
            // A blob URL is meaningless outside this tab.
            rest.preview = '';
        }
        // Persist only canonical (token-free) storage URLs.
        if (typeof rest.url === 'string' && isPrivateStorageReference(rest.url)) rest.url = toCanonicalStorageUrl(rest.url);
        if (typeof rest.preview === 'string' && isPrivateStorageReference(rest.preview)) rest.preview = toCanonicalStorageUrl(rest.preview);
        return rest;
    }

    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
        const cleaned = sanitizeStepData(v);
        if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
};

const dataUrlToFile = (dataUrl: string, name?: string, type?: string): File | null => {
    try {
        const [header, base64 = ''] = dataUrl.split(',');
        const mime = type || header.match(/^data:([^;]+)/)?.[1] || 'application/octet-stream';
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new File([bytes], name || `upload_${Date.now()}`, { type: mime });
    } catch {
        return null;
    }
};

/**
 * Canonical (token-free, Supabase public-format) URL for a stored path — what gets persisted.
 * The bucket is private: display code must pass it through `getProxyUrl()`.
 */
const publicUrlFor = (path: string): string => {
    if (!path) return '';
    return buildCanonicalStorageUrl(ONBOARDING_DOCUMENTS_BUCKET, path);
};

const readJson = async (res: Response): Promise<any> => {
    const text = await res.text();
    if (!text) return {};
    try {
        return JSON.parse(text);
    } catch {
        return { message: text };
    }
};

/**
 * Readable label for a server `missing` entry from `POST /submit` 422
 * (e.g. "address.present.pincode" → "Address › Present › Pincode").
 */
export const humanizeMissingField = (entry: string): string => {
    if (entry === 'policies') return 'Company policies (acknowledge all)';
    if (entry === 'personal.photoOrIdProof') return 'Documents › Photo or ID proof';
    return entry
        .split('.')
        .filter(p => !/^\d+$/.test(p))
        .map(p => p.replace(/([A-Z])/g, ' $1').replace(/[_-]+/g, ' ').trim())
        .map(p => p.charAt(0).toUpperCase() + p.slice(1))
        .join(' › ');
};

const describeError = (status: number, body: any): string => {
    if (body?.code === 'validation' && Array.isArray(body?.missing) && body.missing.length) {
        return `Please complete the following before submitting: ${body.missing.map(humanizeMissingField).join(', ')}`;
    }
    if (body?.code === 'unresolved_comments') {
        return 'Please address all the corrections requested by HR before resubmitting.';
    }
    if (status === 401 || body?.code === 'session_required') {
        return 'Your session has expired. Please verify the OTP again to continue.';
    }
    if (status === 410) {
        return 'This onboarding link is no longer valid. Please contact HR for a new link.';
    }
    if (status === 429) {
        return 'Too many requests. Please wait a moment and try again.';
    }
    return body?.error || body?.message || `Request failed (${status})`;
};

// ─────────────────────────────────────────────────────────────────────────────
// Internal (logged-in ERP) data source — wraps the existing calls unchanged
// ─────────────────────────────────────────────────────────────────────────────

export const internalDataSource: OnboardingDataSource = {
    mode: 'internal',
    openComments: [],

    /**
     * The internal API has no per-step endpoint — it persists the whole draft
     * (the same call AddEmployee's auto-save makes). `step`/`data` are accepted for
     * interface parity; the authoritative data is the onboarding store.
     */
    async saveStep(_step, _data) {
        const store = useOnboardingStore.getState();
        const current = store.data;
        const { draftId } = await api.saveDraft(current);
        if (draftId && draftId !== current.id) {
            store.setData({ ...useOnboardingStore.getState().data, id: draftId });
        }
    },

    async uploadFile(file, _docType) {
        // Onboarding uploads are identity documents (DESIGN §5) → `${uid}/identity/…`.
        const { url, path } = await api.uploadDocument(file, ONBOARDING_DOCUMENTS_BUCKET, undefined, undefined, 'identity');
        return { url, path };
    },

    /** Display URL (authenticated proxy + file access token) for a stored path. */
    async getFileUrl(path) {
        if (!getFileAccessToken()) await ensureFileAccessToken();
        return getProxyUrlForPath(path, ONBOARDING_DOCUMENTS_BUCKET);
    },

    async getPincodeDetails(pincode) {
        return api.getPincodeDetails(pincode);
    },

    async getUniformLookups() {
        const [siteUniforms, gents, ladies] = await Promise.all([
            api.getAllSiteUniformDetails(),
            api.getMasterGentsUniforms(),
            api.getMasterLadiesUniforms(),
        ]);
        return { siteUniforms, gents, ladies };
    },

    /** Same persistence AddEmployee.handleSubmit performs (without its UI / duplicate guard). */
    async submit() {
        const current = useOnboardingStore.getState().data;
        const submissionData: OnboardingData = { ...current, status: 'pending' };
        const isExistingRecord = !!current.id && !current.id.startsWith('draft_');
        if (isExistingRecord) {
            await api.updateOnboarding(submissionData);
        } else {
            await api.submitOnboarding(submissionData);
        }
    },
};

// ─────────────────────────────────────────────────────────────────────────────
// Candidate (public, token-gated) data source
// ─────────────────────────────────────────────────────────────────────────────

export function createCandidateDataSource(
    token: string,
    sessionToken: string,
    init: { openComments: ReviewComment[] }
): OnboardingDataSource {
    const base = `/api/hrm/public/onboarding/${encodeURIComponent(token)}`;
    // Files already uploaded by this data source (avoids re-uploading on every step save).
    const uploadedByFile = new WeakMap<File, { path: string; url?: string }>();
    const uploadedByDataUrl = new Map<string, { path: string; url?: string }>();

    const request = async <T = any>(path: string, options: { method?: string; body?: any } = {}): Promise<T> => {
        const headers: Record<string, string> = {
            'X-Candidate-Session': sessionToken,
            Accept: 'application/json',
        };
        if (options.body !== undefined) headers['Content-Type'] = 'application/json';

        let res: Response;
        try {
            res = await apiFetch(`${base}${path}`, {
                method: options.method || 'GET',
                headers,
                body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
                credentials: 'omit',
            });
        } catch (networkErr: any) {
            throw new OnboardingApiError(
                'Network error — please check your internet connection and try again.',
                0,
                'network',
                { cause: networkErr?.message }
            );
        }

        const body = await readJson(res);
        if (!res.ok) {
            throw new OnboardingApiError(describeError(res.status, body), res.status, body?.code, body);
        }
        return body as T;
    };

    const uploadFile = async (rawFile: File, docType: string): Promise<{ path: string; url?: string }> => {
        let file = rawFile;
        if (file.type.startsWith('image/')) {
            try {
                file = await compressImageFile(file, CLIENT_COMPRESSION_PRESETS.DOCUMENT);
            } catch (err) {
                console.warn('[candidateDataSource] compression fallback:', err);
            }
        }
        const contentType = file.type || 'application/octet-stream';
        const { path, token: uploadToken } = await request<{ path: string; signedUrl: string; token: string }>(
            '/upload-url',
            {
                method: 'POST',
                body: { fileName: file.name, contentType, size: file.size, docType: docType || 'other' },
            }
        );
        const { error } = await supabase.storage
            .from(ONBOARDING_DOCUMENTS_BUCKET)
            .uploadToSignedUrl(path, uploadToken, file, { contentType });
        if (error) {
            throw new OnboardingApiError(error.message || 'Upload failed', 0, 'upload_failed', error);
        }
        return { path, url: publicUrlFor(path) || undefined };
    };

    /**
     * Files picked by components that do not upload themselves (AvatarUpload photo, drawn signature,
     * uploads that failed earlier) are still local (`file` / data: preview, no `path`). Upload them via
     * signed URLs before the step is PATCHed, so the server only ever receives storage paths.
     */
    const persistPendingFiles = async (value: any, docType: string): Promise<any> => {
        if (value === null || value === undefined || typeof value !== 'object') return value;
        if (Array.isArray(value)) {
            const out = [];
            for (const item of value) out.push(await persistPendingFiles(item, docType));
            return out;
        }
        if (isUploadedFileLike(value)) {
            if (value.path) return value;
            const preview: string = typeof value.preview === 'string' ? value.preview : '';
            let stored: { path: string; url?: string } | undefined;
            let file: File | null = null;
            if (typeof File !== 'undefined' && value.file instanceof File) {
                file = value.file;
                stored = uploadedByFile.get(value.file);
            } else if (preview.startsWith('data:')) {
                stored = uploadedByDataUrl.get(preview);
                if (!stored) file = dataUrlToFile(preview, value.name, value.type);
            }
            if (!stored && file) {
                stored = await uploadFile(file, docType);
                if (value.file instanceof File) uploadedByFile.set(value.file, stored);
                else if (preview.startsWith('data:')) uploadedByDataUrl.set(preview, stored);
            }
            if (!stored) return value;
            return { ...value, path: stored.path, url: stored.url || value.url, preview: stored.url || preview };
        }
        const out: Record<string, any> = {};
        for (const [k, v] of Object.entries(value)) out[k] = await persistPendingFiles(v, docType);
        return out;
    };

    return {
        mode: 'candidate',
        openComments: init.openComments || [],

        async saveStep(step, data) {
            const prepared = await persistPendingFiles(data, step);
            await request('/draft', { method: 'PATCH', body: { step, data: sanitizeStepData(prepared) ?? null } });
        },

        uploadFile,

        async getFileUrl(path) {
            const { url } = await request<{ url: string }>('/download-url', { method: 'POST', body: { path } });
            return url;
        },

        async getPincodeDetails(pincode) {
            return request(`/lookups?kind=pincode&value=${encodeURIComponent(pincode)}`);
        },

        async getUniformLookups() {
            const res = await request<Partial<UniformLookups>>('/lookups?kind=uniforms');
            return {
                siteUniforms: (res?.siteUniforms || {}) as Record<string, SiteUniformDetailsConfig>,
                // Server returns null when settings has no masters — same fallback as api.getMaster*Uniforms.
                gents: (res?.gents?.pants?.length ? res.gents : DEFAULT_MASTER_GENTS_UNIFORMS) as MasterGentsUniforms,
                ladies: (res?.ladies?.pants?.length ? res.ladies : DEFAULT_MASTER_LADIES_UNIFORMS) as MasterLadiesUniforms,
            };
        },

        async submit() {
            await request('/submit', { method: 'POST' });
        },
    };
}

// ─────────────────────────────────────────────────────────────────────────────
// Convenience helpers for the candidate shell
// ─────────────────────────────────────────────────────────────────────────────

/** Persist every column a wizard step writes (see ROUTE_STEP_SAVE_KEYS). */
export async function saveRouteStep(
    ds: OnboardingDataSource,
    routeStep: OnboardingStep,
    data: OnboardingData = useOnboardingStore.getState().data
): Promise<void> {
    const keys = ROUTE_STEP_SAVE_KEYS[routeStep] || [];
    for (const key of keys) {
        await ds.saveStep(key, (data as any)[key]);
    }
}

/** Persist all step columns (used before submit so the server sees the latest data). */
export async function saveAllSteps(
    ds: OnboardingDataSource,
    data: OnboardingData = useOnboardingStore.getState().data
): Promise<void> {
    for (const key of ALL_STEP_KEYS) {
        await ds.saveStep(key, (data as any)[key]);
    }
}

/**
 * Load a candidate draft (`GET /onboarding/:token/draft` → `data`) into useOnboardingStore.
 * Resets the store first (it is persisted to localStorage and may hold another draft), then merges
 * each step object over the store's initial shape so every nested field the step forms expect exists.
 * Call this BEFORE rendering any step component — the forms read their default values on mount.
 */
/**
 * The public draft endpoint returns stored files as `{name, type, size, path}` only. Give them the
 * `preview`/`url` the step components render, so previews survive a reload and
 * `isUploadedFileLike` recognises them on the next save. `url` is the canonical (token-free) URL;
 * `preview` is the display URL through the authenticated proxy (carries the candidate's file token
 * — set via setCandidateFileAccessToken before hydrating). sanitizeStepData strips the token again
 * before anything is sent back to the server.
 */
const withFilePreviews = (value: any): any => {
    if (value === null || value === undefined || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(withFilePreviews);
    if (typeof value.name === 'string' && typeof value.path === 'string' && value.path) {
        const url = value.url ? toCanonicalStorageUrl(value.url) : publicUrlFor(value.path);
        const localPreview = typeof value.preview === 'string' && (value.preview.startsWith('data:') || value.preview.startsWith('blob:'))
            ? value.preview
            : '';
        return { ...value, url, preview: localPreview || getProxyUrl(url) };
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) out[k] = withFilePreviews(v);
    return out;
};

export function hydrateOnboardingStoreFromDraft(
    draftData: Partial<OnboardingData> | null | undefined,
    submissionId: string
): OnboardingData {
    const store = useOnboardingStore.getState();
    store.reset();
    const initial = useOnboardingStore.getState().data as any;
    const incoming = withFilePreviews(draftData || {}) as any;
    const merged: any = { ...initial };
    for (const [key, value] of Object.entries(incoming)) {
        if (value === undefined || value === null) continue;
        const base = initial[key];
        if (base && typeof base === 'object' && !Array.isArray(base) && typeof value === 'object' && !Array.isArray(value)) {
            merged[key] = { ...base, ...(value as object) };
        } else {
            merged[key] = value;
        }
    }
    merged.id = submissionId;
    // The candidate always edits a draft; HR status fields are stripped server-side.
    merged.status = 'draft';
    useOnboardingStore.getState().setData(merged as OnboardingData);
    return useOnboardingStore.getState().data;
}
