/**
 * Client for the public job-application endpoints (src/api/controllers/hrmAts.controller.ts).
 * No auth is attached; the server computes the ATS score and decides the test flag.
 */
import { apiFetch, getApiUrl } from '../../../utils/apiClient';
import { supabase } from '../../../services/supabase';

const PUBLIC_BASE = '/api/hrm/public';
const RESUME_BUCKET = 'candidate-resumes';
const EXT_TYPES: Record<string, string> = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/** Who shared the referral link (shown on the apply page; contact details stay server-side). */
/** Full referral details of the employee who shared a referral link. */
export interface LinkReferrer { id: string; name: string; mobile: string; designation: string; employeeId: string; location: string }

export interface PublicReferrer { firstName: string; name?: string; designation?: string }

export interface PublicRequirement { id: string; label: string; mandatory: boolean }
export interface PublicPosition {
    id: string;
    title: string;
    location: string | null;
    description: string | null;
    requirements: PublicRequirement[];
}

export interface ApplicationInput {
    positionId: string;
    name: string;
    mobile: string;
    email: string;
    location?: string;
    currentRole?: string;
    resumePath: string;
    claimedRequirementIds: string[];
    /** Always true: the server records consent_at / consent_version. */
    consent: true;
    /** Channel from the apply link (?src=); the server whitelists it. */
    src?: string;
    /** Employee referral code from the apply link (?ref=); the server verifies it. */
    ref?: string;
    /** Solved ALTCHA payload (single use). */
    altcha: string;
    /** Honeypot: hidden from people, must stay empty. */
    homepage?: string;
}

/** URL the ALTCHA widget fetches a fresh proof-of-work challenge from. */
export const ALTCHA_CHALLENGE_URL = getApiUrl(`${PUBLIC_BASE}/apply/challenge`);

async function request<T>(path: string, init: { method?: string; body?: any } = {}): Promise<T> {
    let res: Response;
    try {
        res = await apiFetch(`${PUBLIC_BASE}${path}`, {
            method: init.method || 'GET',
            headers: { Accept: 'application/json', ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
            body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
            credentials: 'omit',
        });
    } catch {
        throw new Error('Network error — please check your internet connection and try again.');
    }
    const payload = (res.headers.get('content-type') || '').includes('application/json')
        ? await res.json().catch(() => null) : null;
    if (!res.ok) throw new Error(payload?.error || `Request failed (${res.status})`);
    return payload as T;
}

export const applyApi = {
    listPositions: (ref?: string | null) => request<{ positions: PublicPosition[]; referrer?: PublicReferrer }>(
        `/positions${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`),
    /** Referrer behind a signed employee referral code (prefills the public Employee Referral form). */
    getReferrer: (ref: string) => request<{ referrer: LinkReferrer }>(`/referrer?ref=${encodeURIComponent(ref)}`),
    /** Candidate submits the Employee Referral form from a shared link; the server credits the referrer. */
    submitReferral: (body: { ref: string; name: string; mobile: string; email: string; role: string; positionId?: string; currentRole?: string; src?: string;
        resumePath: string; claimedRequirementIds: string[]; consent: true; altcha: string; homepage?: string }) =>
        request<{ ok: true; duplicate: boolean }>('/referral', { method: 'POST', body }),
    getPosition: (id: string) => request<{ position: PublicPosition }>(`/positions/${encodeURIComponent(id)}`),

    uploadResume: async (file: File, altcha: string): Promise<string> => {
        // Some phones report no MIME type for .doc/.docx; infer it from the extension.
        const ext = (file.name.split('.').pop() || '').toLowerCase();
        const contentType = file.type || EXT_TYPES[ext] || 'application/octet-stream';
        const { path, token } = await request<{ path: string; token: string }>('/apply/resume-upload-url', {
            method: 'POST',
            body: { fileName: file.name, contentType, size: file.size, altcha },
        });
        const { error } = await supabase.storage.from(RESUME_BUCKET).uploadToSignedUrl(path, token, file, { contentType });
        if (error) throw new Error(error.message || 'Resume upload failed');
        return path;
    },

    submit: (input: ApplicationInput) =>
        request<{ ok: boolean; duplicate: boolean }>('/apply', { method: 'POST', body: input }),
};
