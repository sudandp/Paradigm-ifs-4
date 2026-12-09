/**
 * Client for the public job-application endpoints (src/api/controllers/hrmAts.controller.ts).
 * No auth is attached; the server computes the ATS score and decides the test flag.
 */
import { apiFetch } from '../../../utils/apiClient';
import { supabase } from '../../../services/supabase';

const PUBLIC_BASE = '/api/hrm/public';
const RESUME_BUCKET = 'candidate-resumes';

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
}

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
    listPositions: () => request<{ positions: PublicPosition[] }>('/positions'),
    getPosition: (id: string) => request<{ position: PublicPosition }>(`/positions/${encodeURIComponent(id)}`),

    uploadResume: async (file: File): Promise<string> => {
        const contentType = file.type || 'application/octet-stream';
        const { path, token } = await request<{ path: string; token: string }>('/apply/resume-upload-url', {
            method: 'POST',
            body: { fileName: file.name, contentType, size: file.size },
        });
        const { error } = await supabase.storage.from(RESUME_BUCKET).uploadToSignedUrl(path, token, file, { contentType });
        if (error) throw new Error(error.message || 'Resume upload failed');
        return path;
    },

    submit: (input: ApplicationInput) =>
        request<{ ok: boolean; duplicate: boolean }>('/apply', { method: 'POST', body: input }),
};
