/**
 * Minimal client for the public, token-gated candidate endpoints (CONTRACT §5).
 * No Supabase auth is ever attached — the candidate is identified only by the link token
 * plus the OTP-issued session token (`X-Candidate-Session`).
 */
import { apiFetch } from '../../../utils/apiClient';
import { OnboardingApiError, type ReviewComment } from '../../../services/onboardingDataSource';
import type { OnboardingData } from '../../../types';

export { OnboardingApiError };

const PUBLIC_BASE = '/api/hrm/public';

export type LinkErrorCode = 'invalid' | 'expired' | 'revoked' | 'used';

export interface CandidateLinkInfo {
    purpose: 'offer' | 'onboarding';
    status: string;
    firstName: string;
    candidateRole: string;
    maskedEmail: string;
    maskedMobile: string | null;
    expiresAt: string;
    hrContact: { name: string; email: string } | string | null;
}

export interface CandidateOffer {
    candidateName: string;
    candidateRole: string;
    letterHtml?: string | null;
    letterPdfUrl?: string | null;
    letterRefNumber?: string | null;
    proposedJoiningDate?: string | null;
}

export interface CandidateDraft {
    submissionId: string;
    status: string;
    reviewRound: number;
    data: Partial<OnboardingData>;
    openComments: ReviewComment[];
    acknowledgements: { policyKey: string; policyVersion: string }[];
}

// ─── Session storage (CONTRACT §7) ───────────────────────────────────────────

export const sessionKeyFor = (token: string) => `cand_session_${token.slice(0, 8)}`;

export const getStoredSession = (token: string): string | null => {
    try {
        return sessionStorage.getItem(sessionKeyFor(token));
    } catch {
        return null;
    }
};

export const storeSession = (token: string, sessionToken: string) => {
    try {
        sessionStorage.setItem(sessionKeyFor(token), sessionToken);
    } catch { /* private mode — session lives in memory only */ }
};

export const clearStoredSession = (token: string) => {
    try {
        sessionStorage.removeItem(sessionKeyFor(token));
    } catch { /* ignore */ }
};

export const isSessionError = (e: unknown): boolean =>
    e instanceof OnboardingApiError && (e.status === 401 || e.code === 'session_required');

export const isLinkError = (e: unknown): e is OnboardingApiError =>
    e instanceof OnboardingApiError &&
    (e.status === 404 || e.status === 410) &&
    ['invalid', 'expired', 'revoked', 'used'].includes(e.code || '');

export const hrContactText = (c: CandidateLinkInfo['hrContact'] | undefined): string => {
    if (!c) return 'your HR contact';
    if (typeof c === 'string') return c;
    return c.email ? `${c.name || 'HR Team'} (${c.email})` : c.name || 'your HR contact';
};

// ─── Request helper ──────────────────────────────────────────────────────────

const FRIENDLY: Record<string, string> = {
    invalid: 'This link is not valid.',
    expired: 'This link has expired.',
    revoked: 'This link has been withdrawn.',
    used: 'This link has already been used.',
    invalid_otp: 'That code is incorrect. Please check it and try again.',
    otp_expired: 'That code has expired. Please request a new one.',
    too_many_attempts: 'Too many incorrect attempts. Please request a new code.',
    rate_limited: 'Too many requests. Please wait a while and try again.',
    session_required: 'Your session has expired. Please verify with a new code.',
    send_failed: 'We could not send the code. Please try again shortly.',
};

export const friendlyError = (e: unknown, fallback = 'Something went wrong. Please try again.'): string => {
    if (e instanceof OnboardingApiError) {
        if (e.code === 'network') return e.message;
        if (e.code === 'validation') return e.message || fallback;
        if (e.code && FRIENDLY[e.code]) return FRIENDLY[e.code];
        if (e.status === 429) return FRIENDLY.rate_limited;
        return e.message || fallback;
    }
    return (e as any)?.message || fallback;
};

async function request<T>(
    path: string,
    opts: { method?: string; body?: any; session?: string | null } = {}
): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.session) headers['X-Candidate-Session'] = opts.session;

    let res: Response;
    try {
        res = await apiFetch(`${PUBLIC_BASE}${path}`, {
            method: opts.method || 'GET',
            headers,
            body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
            credentials: 'omit',
        });
    } catch (err: any) {
        throw new OnboardingApiError(
            'Network error — please check your internet connection and try again.',
            0,
            'network',
            { cause: err?.message }
        );
    }

    const text = await res.text();
    let body: any = {};
    if (text) {
        try {
            body = JSON.parse(text);
        } catch {
            body = { error: text };
        }
    }
    if (!res.ok) {
        const message = body?.error || body?.message || `Request failed (${res.status})`;
        throw new OnboardingApiError(message, res.status, body?.code, body);
    }
    return body as T;
}

const enc = encodeURIComponent;

// ─── Endpoints ───────────────────────────────────────────────────────────────

export const candidateApi = {
    getCandidate: (token: string) => request<CandidateLinkInfo>(`/candidate/${enc(token)}`),

    sendOtp: (token: string) =>
        request<{ ok: boolean; sentTo: string }>(`/candidate/${enc(token)}/otp/send`, { method: 'POST' }),

    verifyOtp: (token: string, otp: string) =>
        request<{ sessionToken: string; expiresAt: string }>(`/candidate/${enc(token)}/otp/verify`, {
            method: 'POST',
            body: { otp },
        }),

    getOffer: (token: string, session: string) => request<CandidateOffer>(`/offer/${enc(token)}`, { session }),

    respondToOffer: (
        token: string,
        session: string,
        body: {
            response: 'accepted' | 'declined';
            declineReason?: string;
            confirmedJoiningDate?: string;
            typedSignatureName?: string;
        }
    ) =>
        request<{ ok: boolean; onboardingLinkSent: boolean }>(`/offer/${enc(token)}/respond`, {
            method: 'POST',
            session,
            body,
        }),

    getDraft: (token: string, session: string) =>
        request<CandidateDraft>(`/onboarding/${enc(token)}/draft`, { session }),

    /**
     * File access token (k:'c', sub = submissionId) for viewing this candidate's own uploads through
     * the private-bucket proxy (`/api/view-file/onboarding-documents/<path>?ft=…`). TTL ~2h.
     */
    getFileToken: (token: string, session: string) =>
        request<{ token: string; expiresAt: string }>(`/onboarding/${enc(token)}/file-token`, {
            method: 'POST',
            session,
        }),

    acknowledgePolicy: (token: string, session: string, policyKey: string, policyVersion: string) =>
        request<{ ok: boolean }>(`/onboarding/${enc(token)}/acknowledge`, {
            method: 'POST',
            session,
            body: { policyKey, policyVersion },
        }),
};
