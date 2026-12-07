/**
 * Public offer page — `/#/public/offer/:token` (CONTRACT §5, §7).
 * Candidate opens the emailed link, verifies with an email OTP, reads the offer letter and
 * accepts (confirm joining date + typed-name signature) or declines (reason).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { FileText, ExternalLink, Check, X } from 'lucide-react';
import Button from '../../components/ui/Button';
import {
    CandidateAccessScreens,
    CandidateCard,
    CandidatePublicLayout,
    CenteredLoader,
    StatusScreen,
    useCandidateAccess,
} from './candidate/CandidatePublicUI';
import {
    candidateApi,
    clearStoredSession,
    friendlyError,
    hrContactText,
    isLinkError,
    isSessionError,
    type CandidateOffer as CandidateOfferData,
    type LinkErrorCode,
} from './candidate/candidateApi';

const todayIso = () => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const formatDate = (iso?: string | null) => {
    if (!iso) return '';
    const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
    return isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
};

const normaliseName = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** Wrap the stored letter HTML in a minimal document for the sandboxed iframe. */
const letterDocument = (html: string) => `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font-family:Arial,Helvetica,sans-serif;color:#1f2937;line-height:1.55;margin:0;padding:20px;word-wrap:break-word}
img{max-width:100%;height:auto}table{max-width:100%;border-collapse:collapse}</style></head><body>${html}</body></html>`;

type Outcome = { kind: 'accepted'; onboardingLinkSent: boolean; joiningDate?: string } | { kind: 'declined' };

const CandidateOffer: React.FC = () => {
    const { token = '' } = useParams<{ token: string }>();
    const access = useCandidateAccess(token, 'offer');
    const [sessionExpired, setSessionExpired] = useState(false);

    const [offer, setOffer] = useState<CandidateOfferData | null>(null);
    const [offerError, setOfferError] = useState<string | null>(null);
    const [mode, setMode] = useState<'view' | 'accept' | 'decline'>('view');
    const [outcome, setOutcome] = useState<Outcome | null>(null);

    // Accept form
    const [joiningDate, setJoiningDate] = useState('');
    const [signature, setSignature] = useState('');
    const [agreed, setAgreed] = useState(false);
    // Decline form
    const [declineReason, setDeclineReason] = useState('');

    const [formError, setFormError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);

    const { phase, session, expireSession, failLink } = access;

    const handleApiError = useCallback(
        (err: unknown): boolean => {
            if (isSessionError(err)) {
                setSessionExpired(true);
                expireSession();
                return true;
            }
            if (isLinkError(err)) {
                failLink(err.code as LinkErrorCode);
                return true;
            }
            return false;
        },
        [expireSession, failLink]
    );

    useEffect(() => {
        if (phase !== 'ready' || !session || offer) return;
        let cancelled = false;
        setOfferError(null);
        candidateApi
            .getOffer(token, session)
            .then(res => {
                if (cancelled) return;
                setOffer(res);
                const proposed = res.proposedJoiningDate ? res.proposedJoiningDate.slice(0, 10) : '';
                setJoiningDate(proposed && proposed >= todayIso() ? proposed : '');
            })
            .catch(err => {
                if (cancelled || handleApiError(err)) return;
                setOfferError(friendlyError(err, 'We could not load your offer letter.'));
            });
        return () => {
            cancelled = true;
        };
    }, [phase, session, token, offer, handleApiError]);

    const submitResponse = async (response: 'accepted' | 'declined') => {
        if (!session || submitting) return;
        setFormError(null);

        if (response === 'accepted') {
            if (!joiningDate) return setFormError('Please confirm your joining date.');
            if (joiningDate < todayIso()) return setFormError('The joining date cannot be in the past.');
            if (normaliseName(signature).length < 2) return setFormError('Please type your full name as your signature.');
            if (offer?.candidateName && normaliseName(signature) !== normaliseName(offer.candidateName)) {
                return setFormError(`Please type your full name exactly as shown on the offer: "${offer.candidateName}".`);
            }
            if (!agreed) return setFormError('Please confirm that you accept the terms of the offer.');
        }

        setSubmitting(true);
        try {
            const res = await candidateApi.respondToOffer(token, session, {
                response,
                ...(response === 'accepted'
                    ? { confirmedJoiningDate: joiningDate, typedSignatureName: signature.trim().replace(/\s+/g, ' ') }
                    : { declineReason: declineReason.trim() || undefined }),
            });
            // The server ends the session once the offer is answered.
            clearStoredSession(token);
            setOutcome(
                response === 'accepted'
                    ? { kind: 'accepted', onboardingLinkSent: !!res.onboardingLinkSent, joiningDate }
                    : { kind: 'declined' }
            );
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch (err) {
            if ((err as any)?.status === 409) {
                failLink('used');
                return;
            }
            if (handleApiError(err)) return;
            setFormError(friendlyError(err, 'We could not record your response. Please try again.'));
        } finally {
            setSubmitting(false);
        }
    };

    const hrContact = hrContactText(access.info?.hrContact);

    const renderBody = () => {
        if (phase !== 'ready') {
            return (
                <CandidateAccessScreens
                    token={token}
                    access={access}
                    sessionExpired={sessionExpired}
                    otpIntro="To keep your offer private, please confirm your email address before viewing it."
                    usedTitle="You have already responded to this offer"
                    usedBody="Your response has been recorded. If you accepted, look out for an email with your onboarding link."
                />
            );
        }

        if (outcome?.kind === 'accepted') {
            return (
                <StatusScreen tone="success" title="Welcome aboard! Your acceptance is recorded.">
                    {outcome.joiningDate && (
                        <p>
                            Confirmed joining date: <span className="font-semibold text-primary-text">{formatDate(outcome.joiningDate)}</span>
                        </p>
                    )}
                    {outcome.onboardingLinkSent ? (
                        <p className="font-semibold text-primary-text">
                            Check your email for the onboarding link — it lets you fill in your joining details and upload documents online.
                        </p>
                    ) : (
                        <p>HR will send you the onboarding link shortly to complete your joining formalities.</p>
                    )}
                    <p>Questions? Contact {hrContact}.</p>
                </StatusScreen>
            );
        }

        if (outcome?.kind === 'declined') {
            return (
                <StatusScreen tone="info" title="Your response has been recorded">
                    <p>We're sorry it didn't work out this time. Thank you for letting us know, and we wish you the very best.</p>
                    <p>If you declined by mistake, please contact {hrContact} as soon as possible.</p>
                </StatusScreen>
            );
        }

        if (offerError) {
            return (
                <StatusScreen tone="warning" title="We couldn't load your offer">
                    <p>{offerError}</p>
                    <div className="pt-2">
                        <Button type="button" onClick={() => { setOfferError(null); setOffer(null); access.retry(); }}>
                            Try again
                        </Button>
                    </div>
                </StatusScreen>
            );
        }

        if (!offer) return <CenteredLoader message="Loading your offer letter…" />;

        return (
            <div className="space-y-6">
                <CandidateCard className="!p-0 overflow-hidden">
                    <div className="p-5 md:p-6 border-b border-border flex items-start gap-3">
                        <div className="w-11 h-11 rounded-xl bg-accent-light text-accent flex items-center justify-center shrink-0">
                            <FileText className="h-6 w-6" />
                        </div>
                        <div className="min-w-0">
                            <h2 className="text-lg font-bold text-primary-text">Offer of employment</h2>
                            <p className="text-sm text-muted">
                                {offer.candidateName}
                                {offer.candidateRole ? ` · ${offer.candidateRole}` : ''}
                                {offer.letterRefNumber ? ` · Ref ${offer.letterRefNumber}` : ''}
                            </p>
                            {offer.proposedJoiningDate && (
                                <p className="text-sm text-muted">Proposed joining date: {formatDate(offer.proposedJoiningDate)}</p>
                            )}
                        </div>
                    </div>
                    {offer.letterHtml ? (
                        <iframe
                            title="Offer letter"
                            sandbox=""
                            referrerPolicy="no-referrer"
                            srcDoc={letterDocument(offer.letterHtml)}
                            className="w-full h-[60vh] min-h-[360px] bg-white border-0"
                        />
                    ) : !offer.letterPdfUrl ? (
                        <p className="p-6 text-sm text-muted">
                            Your offer letter will be shared by HR separately. You can still confirm your response below.
                        </p>
                    ) : null}
                    {offer.letterPdfUrl && (
                        <div className="p-4 border-t border-border">
                            <a
                                href={offer.letterPdfUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-2 text-sm font-semibold text-accent hover:underline"
                            >
                                <ExternalLink className="h-4 w-4" /> Open / download offer letter (PDF)
                            </a>
                        </div>
                    )}
                </CandidateCard>

                {mode === 'view' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <Button type="button" size="lg" onClick={() => { setFormError(null); setMode('accept'); }}>
                            <Check className="h-5 w-5 mr-2" /> Accept offer
                        </Button>
                        <Button type="button" size="lg" variant="secondary" onClick={() => { setFormError(null); setMode('decline'); }}>
                            <X className="h-5 w-5 mr-2" /> Decline
                        </Button>
                    </div>
                )}

                {mode === 'accept' && (
                    <CandidateCard>
                        <form
                            noValidate
                            onSubmit={e => {
                                e.preventDefault();
                                submitResponse('accepted');
                            }}
                            className="space-y-5"
                        >
                            <h3 className="text-base font-bold text-primary-text">Accept the offer</h3>
                            <div>
                                <label htmlFor="offer-joining-date" className="block text-sm font-medium text-primary-text mb-1">
                                    Confirm your joining date
                                </label>
                                <input
                                    id="offer-joining-date"
                                    type="date"
                                    min={todayIso()}
                                    value={joiningDate}
                                    onChange={e => setJoiningDate(e.target.value)}
                                    className="form-input w-full rounded-xl border border-border bg-card text-primary-text px-3 py-2.5"
                                    required
                                />
                            </div>
                            <div>
                                <label htmlFor="offer-signature" className="block text-sm font-medium text-primary-text mb-1">
                                    Type your full name as your signature
                                </label>
                                <input
                                    id="offer-signature"
                                    type="text"
                                    autoComplete="name"
                                    value={signature}
                                    onChange={e => setSignature(e.target.value)}
                                    placeholder={offer.candidateName || 'Full name'}
                                    className="form-input w-full rounded-xl border border-border bg-card text-primary-text px-3 py-2.5 italic text-lg"
                                    required
                                />
                                <p className="mt-1 text-xs text-muted">
                                    Typing your name here is your electronic signature on this acceptance.
                                </p>
                            </div>
                            <label className="flex items-start gap-3 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={agreed}
                                    onChange={e => setAgreed(e.target.checked)}
                                    className="mt-0.5 h-5 w-5 rounded border-gray-300 text-accent focus:ring-accent"
                                />
                                <span className="text-sm text-primary-text">
                                    I have read the offer letter and I accept the terms and conditions of this offer.
                                </span>
                            </label>
                            {formError && <p role="alert" className="text-sm text-rose-600">{formError}</p>}
                            <div className="flex flex-col-reverse sm:flex-row gap-3 sm:justify-end">
                                <Button type="button" variant="secondary" onClick={() => setMode('view')} disabled={submitting}>
                                    Back
                                </Button>
                                <Button type="submit" isLoading={submitting}>
                                    Accept & sign
                                </Button>
                            </div>
                        </form>
                    </CandidateCard>
                )}

                {mode === 'decline' && (
                    <CandidateCard>
                        <form
                            noValidate
                            onSubmit={e => {
                                e.preventDefault();
                                submitResponse('declined');
                            }}
                            className="space-y-5"
                        >
                            <h3 className="text-base font-bold text-primary-text">Decline the offer</h3>
                            <div>
                                <label htmlFor="offer-decline-reason" className="block text-sm font-medium text-primary-text mb-1">
                                    Reason (optional, helps us improve)
                                </label>
                                <textarea
                                    id="offer-decline-reason"
                                    rows={4}
                                    maxLength={1000}
                                    value={declineReason}
                                    onChange={e => setDeclineReason(e.target.value)}
                                    className="form-textarea w-full rounded-xl border border-border bg-card text-primary-text px-3 py-2.5"
                                    placeholder="e.g. accepted another offer, location, compensation…"
                                />
                            </div>
                            <p className="text-sm text-muted">Declining cannot be undone from this page.</p>
                            {formError && <p role="alert" className="text-sm text-rose-600">{formError}</p>}
                            <div className="flex flex-col-reverse sm:flex-row gap-3 sm:justify-end">
                                <Button type="button" variant="secondary" onClick={() => setMode('view')} disabled={submitting}>
                                    Back
                                </Button>
                                <Button type="submit" variant="danger" isLoading={submitting}>
                                    Confirm decline
                                </Button>
                            </div>
                        </form>
                    </CandidateCard>
                )}
            </div>
        );
    };

    return (
        <CandidatePublicLayout
            wide={phase === 'ready' && !outcome}
            title={phase === 'ready' && !outcome ? 'Your offer letter' : undefined}
            subtitle={phase === 'ready' && !outcome ? 'Please read your offer carefully, then accept or decline below.' : undefined}
        >
            {renderBody()}
        </CandidatePublicLayout>
    );
};

export default CandidateOffer;
