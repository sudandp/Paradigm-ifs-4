/**
 * Shared UI for the public candidate pages (offer + self-onboarding):
 * standalone branded layout, link-error screen, OTP verification screen and the
 * `useCandidateAccess` hook that drives "load link → verify OTP → session".
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Clock, Loader2, Mail, ShieldCheck, Ban, CheckCircle2 } from 'lucide-react';
import Button from '../../../components/ui/Button';
import Logo from '../../../components/ui/Logo';
import {
    candidateApi,
    clearStoredSession,
    friendlyError,
    getStoredSession,
    hrContactText,
    isLinkError,
    storeSession,
    OnboardingApiError,
    type CandidateLinkInfo,
    type LinkErrorCode,
} from './candidateApi';

// ─── Layout ──────────────────────────────────────────────────────────────────

export const CandidatePublicLayout: React.FC<{
    title?: string;
    subtitle?: string;
    wide?: boolean;
    headerRight?: React.ReactNode;
    children: React.ReactNode;
}> = ({ title, subtitle, wide = false, headerRight, children }) => (
    <div className="min-h-screen flex flex-col bg-page text-primary-text">
        <header className="bg-card border-b border-border sticky top-0 z-20">
            <div className={`mx-auto w-full ${wide ? 'max-w-5xl' : 'max-w-xl'} px-4 md:px-6 min-h-[64px] md:min-h-[80px] flex items-center justify-between gap-3`}>
                <Logo className="h-8 md:h-10" companyName="Paradigm" />
                {headerRight}
            </div>
        </header>
        <main className="flex-grow">
            <div className={`mx-auto w-full ${wide ? 'max-w-5xl' : 'max-w-xl'} px-4 md:px-6 py-6 md:py-10`}>
                {(title || subtitle) && (
                    <div className="mb-6 space-y-1">
                        {title && <h1 className="text-xl md:text-2xl font-bold text-primary-text">{title}</h1>}
                        {subtitle && <p className="text-sm text-muted">{subtitle}</p>}
                    </div>
                )}
                {children}
            </div>
        </main>
        <footer className="border-t border-border bg-card text-xs font-bold text-muted">
            <div className={`mx-auto w-full ${wide ? 'max-w-5xl' : 'max-w-xl'} p-4 md:p-6 flex flex-col md:flex-row items-center justify-between gap-3`}>
                <p>&copy; {new Date().getFullYear()} Paradigm Services. All rights reserved.</p>
                <a
                    href="https://sudhan-ops.github.io/paradigm-privacy-policy/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="uppercase tracking-widest text-[10px] hover:text-accent transition-colors"
                >
                    Privacy Policy
                </a>
            </div>
        </footer>
    </div>
);

export const CandidateCard: React.FC<{ className?: string; children: React.ReactNode }> = ({ className = '', children }) => (
    <div className={`bg-card border border-border rounded-2xl shadow-card p-5 md:p-8 ${className}`}>{children}</div>
);

export const CenteredLoader: React.FC<{ message?: string }> = ({ message = 'Loading…' }) => (
    <div className="flex flex-col items-center justify-center py-20 gap-3 text-muted" role="status">
        <Loader2 className="h-8 w-8 animate-spin text-accent" />
        <p className="text-sm">{message}</p>
    </div>
);

export const StatusScreen: React.FC<{
    tone: 'success' | 'info' | 'error' | 'warning';
    title: string;
    children?: React.ReactNode;
}> = ({ tone, title, children }) => {
    const Icon = tone === 'success' ? CheckCircle2 : tone === 'error' ? Ban : tone === 'warning' ? AlertTriangle : Clock;
    const color =
        tone === 'success'
            ? 'bg-emerald-100 text-emerald-700'
            : tone === 'error'
                ? 'bg-rose-100 text-rose-700'
                : tone === 'warning'
                    ? 'bg-amber-100 text-amber-700'
                    : 'bg-sky-100 text-sky-700';
    return (
        <CandidateCard className="text-center">
            <div className={`mx-auto mb-4 w-14 h-14 rounded-full flex items-center justify-center ${color}`}>
                <Icon className="h-7 w-7" />
            </div>
            <h2 className="text-lg md:text-xl font-bold text-primary-text">{title}</h2>
            {children && <div className="mt-3 text-sm text-muted space-y-2">{children}</div>}
        </CandidateCard>
    );
};

// ─── Link error ──────────────────────────────────────────────────────────────

const LINK_ERROR_COPY: Record<LinkErrorCode, { title: string; body: string }> = {
    invalid: {
        title: 'This link is not valid',
        body: 'The link may be incomplete or mistyped. Please open it again from the email you received.',
    },
    expired: {
        title: 'This link has expired',
        body: 'For your security, links are only valid for a limited time. Please ask HR to send you a new link.',
    },
    revoked: {
        title: 'This link is no longer active',
        body: 'HR has withdrawn this link, usually because a newer one was sent. Please use the most recent email from HR.',
    },
    used: {
        title: 'This link has already been used',
        body: 'There is nothing more to do with this link. If you think this is a mistake, please contact HR.',
    },
};

export const LinkErrorScreen: React.FC<{
    code: LinkErrorCode;
    hrContact?: CandidateLinkInfo['hrContact'];
    overrideTitle?: string;
    overrideBody?: string;
}> = ({ code, hrContact, overrideTitle, overrideBody }) => {
    const copy = LINK_ERROR_COPY[code] || LINK_ERROR_COPY.invalid;
    return (
        <StatusScreen tone={code === 'used' ? 'info' : 'error'} title={overrideTitle || copy.title}>
            <p>{overrideBody || copy.body}</p>
            <p>
                Need help? Contact <span className="font-semibold text-primary-text">{hrContactText(hrContact)}</span>.
            </p>
        </StatusScreen>
    );
};

// ─── Access hook ─────────────────────────────────────────────────────────────

export type AccessPhase = 'loading' | 'link_error' | 'load_error' | 'otp' | 'ready';

export interface CandidateAccess {
    phase: AccessPhase;
    info: CandidateLinkInfo | null;
    linkError: LinkErrorCode | null;
    loadError: string | null;
    session: string | null;
    /** Called by the OTP screen after a successful verification. */
    onVerified: (sessionToken: string) => void;
    /** Session rejected by the server (401 session_required) → forget it, back to OTP. */
    expireSession: () => void;
    /** Mark the link unusable (e.g. a 410 from a later call). */
    failLink: (code: LinkErrorCode) => void;
    retry: () => void;
}

/**
 * Resolves the link (GET /candidate/:token), checks it is for the expected purpose and
 * restores a stored session token if one exists for this tab.
 */
export function useCandidateAccess(token: string | undefined, purpose: 'offer' | 'onboarding'): CandidateAccess {
    const [phase, setPhase] = useState<AccessPhase>('loading');
    const [info, setInfo] = useState<CandidateLinkInfo | null>(null);
    const [linkError, setLinkError] = useState<LinkErrorCode | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [session, setSession] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let cancelled = false;
        if (!token) {
            setLinkError('invalid');
            setPhase('link_error');
            return;
        }
        setPhase('loading');
        setLoadError(null);
        candidateApi
            .getCandidate(token)
            .then(res => {
                if (cancelled) return;
                setInfo(res);
                if (res.purpose !== purpose) {
                    setLinkError('invalid');
                    setPhase('link_error');
                    return;
                }
                const stored = getStoredSession(token);
                setSession(stored);
                setPhase(stored ? 'ready' : 'otp');
            })
            .catch(err => {
                if (cancelled) return;
                if (isLinkError(err)) {
                    clearStoredSession(token);
                    setLinkError(err.code as LinkErrorCode);
                    setPhase('link_error');
                } else {
                    setLoadError(friendlyError(err, 'We could not open this link. Please try again.'));
                    setPhase('load_error');
                }
            });
        return () => {
            cancelled = true;
        };
    }, [token, purpose, attempt]);

    const onVerified = useCallback(
        (sessionToken: string) => {
            if (!token) return;
            storeSession(token, sessionToken);
            setSession(sessionToken);
            setPhase('ready');
        },
        [token]
    );

    const expireSession = useCallback(() => {
        if (token) clearStoredSession(token);
        setSession(null);
        setPhase(p => (p === 'link_error' ? p : 'otp'));
    }, [token]);

    const failLink = useCallback(
        (code: LinkErrorCode) => {
            if (token) clearStoredSession(token);
            setSession(null);
            setLinkError(code);
            setPhase('link_error');
        },
        [token]
    );

    const retry = useCallback(() => setAttempt(a => a + 1), []);

    return { phase, info, linkError, loadError, session, onVerified, expireSession, failLink, retry };
}

// ─── OTP screen ──────────────────────────────────────────────────────────────

const RESEND_COOLDOWN_SECONDS = 60;

export const OtpScreen: React.FC<{
    token: string;
    info: CandidateLinkInfo;
    intro: string;
    sessionExpired?: boolean;
    onVerified: (sessionToken: string) => void;
    onLinkError: (code: LinkErrorCode) => void;
}> = ({ token, info, intro, sessionExpired = false, onVerified, onLinkError }) => {
    const [sentTo, setSentTo] = useState<string | null>(null);
    const [otp, setOtp] = useState('');
    const [sending, setSending] = useState(false);
    const [verifying, setVerifying] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [cooldown, setCooldown] = useState(0);
    const [needsNewCode, setNeedsNewCode] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (cooldown <= 0) return;
        const t = setTimeout(() => setCooldown(c => c - 1), 1000);
        return () => clearTimeout(t);
    }, [cooldown]);

    const handleLinkError = (err: unknown): boolean => {
        if (isLinkError(err)) {
            onLinkError((err as OnboardingApiError).code as LinkErrorCode);
            return true;
        }
        return false;
    };

    const sendCode = async () => {
        if (sending || cooldown > 0) return;
        setSending(true);
        setError(null);
        try {
            const res = await candidateApi.sendOtp(token);
            setSentTo(res.sentTo || info.maskedEmail);
            setOtp('');
            setNeedsNewCode(false);
            setCooldown(RESEND_COOLDOWN_SECONDS);
            setTimeout(() => inputRef.current?.focus(), 50);
        } catch (err) {
            if (handleLinkError(err)) return;
            const e = err as OnboardingApiError;
            if (e?.code === 'rate_limited' || e?.status === 429) {
                setError('You have requested too many codes. Please wait a while (up to an hour) and try again.');
            } else {
                setError(friendlyError(err, 'We could not send the code. Please try again.'));
            }
        } finally {
            setSending(false);
        }
    };

    const verify = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (verifying) return;
        if (!/^\d{6}$/.test(otp)) {
            setError('Enter the 6-digit code from your email.');
            return;
        }
        setVerifying(true);
        setError(null);
        try {
            const res = await candidateApi.verifyOtp(token, otp);
            onVerified(res.sessionToken);
        } catch (err) {
            if (handleLinkError(err)) return;
            const apiErr = err as OnboardingApiError;
            switch (apiErr?.code) {
                case 'invalid_otp':
                    setError('That code is incorrect. Please check the latest email and try again.');
                    break;
                case 'otp_expired':
                    setError('That code has expired. Please request a new code.');
                    setNeedsNewCode(true);
                    break;
                case 'too_many_attempts':
                    setError('Too many incorrect attempts. Please request a new code.');
                    setNeedsNewCode(true);
                    setOtp('');
                    break;
                case 'rate_limited':
                    setError('Too many attempts from this device. Please wait a few minutes and try again.');
                    break;
                default:
                    setError(friendlyError(err, 'Could not verify the code. Please try again.'));
            }
        } finally {
            setVerifying(false);
        }
    };

    return (
        <CandidateCard>
            <div className="flex items-start gap-3 mb-5">
                <div className="w-11 h-11 rounded-full bg-accent-light text-accent flex items-center justify-center shrink-0">
                    <ShieldCheck className="h-6 w-6" />
                </div>
                <div>
                    <h2 className="text-lg font-bold text-primary-text">
                        {info.firstName ? `Hi ${info.firstName},` : 'Welcome,'} let's verify it's you
                    </h2>
                    <p className="text-sm text-muted mt-1">{intro}</p>
                </div>
            </div>

            {sessionExpired && (
                <div className="mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-sm">
                    Your session has expired. Please verify again to continue — your saved progress is kept.
                </div>
            )}

            {!sentTo ? (
                <div className="space-y-4">
                    <p className="text-sm text-primary-text">
                        We will email a 6-digit verification code to{' '}
                        <span className="font-semibold">{info.maskedEmail}</span>.
                    </p>
                    {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
                    <Button type="button" className="w-full" onClick={sendCode} isLoading={sending}>
                        <Mail className="h-4 w-4 mr-2" />
                        Send verification code
                    </Button>
                </div>
            ) : (
                <form onSubmit={verify} className="space-y-4" noValidate>
                    <p className="text-sm text-primary-text">
                        Enter the 6-digit code we sent to <span className="font-semibold">{sentTo}</span>. It is valid for a few minutes.
                    </p>
                    <div>
                        <label htmlFor="candidate-otp" className="block text-sm font-medium text-primary-text mb-1">
                            Verification code
                        </label>
                        <input
                            id="candidate-otp"
                            ref={inputRef}
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            pattern="\d{6}"
                            maxLength={6}
                            value={otp}
                            disabled={needsNewCode}
                            onChange={e => {
                                setOtp(e.target.value.replace(/\D/g, '').slice(0, 6));
                                if (error && !needsNewCode) setError(null);
                            }}
                            className="form-input w-full text-center text-2xl tracking-[0.5em] font-semibold py-3 rounded-xl border border-border bg-card text-primary-text focus:ring-accent focus:border-accent disabled:opacity-50"
                            placeholder="••••••"
                            aria-invalid={!!error}
                        />
                    </div>
                    {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
                    <Button type="submit" className="w-full" isLoading={verifying} disabled={otp.length !== 6 || needsNewCode}>
                        Verify
                    </Button>
                    <div className="text-center text-sm text-muted">
                        Didn't get it? Check your spam folder or{' '}
                        {cooldown > 0 ? (
                            <span>resend in {cooldown}s</span>
                        ) : (
                            <button
                                type="button"
                                onClick={sendCode}
                                disabled={sending}
                                className="font-semibold text-accent hover:underline disabled:opacity-50"
                            >
                                {sending ? 'sending…' : 'resend the code'}
                            </button>
                        )}
                        .
                    </div>
                </form>
            )}
            <p className="mt-6 text-xs text-muted">
                Trouble signing in? Contact {hrContactText(info.hrContact)}.
            </p>
        </CandidateCard>
    );
};

/** Renders the non-ready states of `useCandidateAccess` (loading / errors / OTP). Returns null when ready. */
export const CandidateAccessScreens: React.FC<{
    token: string;
    access: CandidateAccess;
    otpIntro: string;
    sessionExpired?: boolean;
    usedTitle?: string;
    usedBody?: string;
}> = ({ token, access, otpIntro, sessionExpired, usedTitle, usedBody }) => {
    switch (access.phase) {
        case 'loading':
            return <CenteredLoader message="Opening your secure link…" />;
        case 'link_error':
            return (
                <LinkErrorScreen
                    code={access.linkError || 'invalid'}
                    hrContact={access.info?.hrContact}
                    overrideTitle={access.linkError === 'used' ? usedTitle : undefined}
                    overrideBody={access.linkError === 'used' ? usedBody : undefined}
                />
            );
        case 'load_error':
            return (
                <StatusScreen tone="warning" title="We couldn't load this page">
                    <p>{access.loadError}</p>
                    <div className="pt-2">
                        <Button type="button" onClick={access.retry}>Try again</Button>
                    </div>
                </StatusScreen>
            );
        case 'otp':
            return access.info ? (
                <OtpScreen
                    token={token}
                    info={access.info}
                    intro={otpIntro}
                    sessionExpired={sessionExpired}
                    onVerified={access.onVerified}
                    onLinkError={access.failLink}
                />
            ) : null;
        default:
            return null;
    }
};
