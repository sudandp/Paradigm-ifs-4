/**
 * Public candidate self-onboarding page — `/#/public/onboarding/:token` (CONTRACT §5, §7).
 *
 * Flow: resolve link → email OTP → DPDP consent → load draft (hydrate useOnboardingStore) →
 * wizard that renders the existing onboarding step components in candidate mode
 * (OnboardingDataSourceProvider + createCandidateDataSource) plus a Policies step → Review/Submit.
 * See docs/candidate-onboarding/STEP_COMPONENTS_API.md.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ArrowRight, X } from 'lucide-react';
import Button from '../../components/ui/Button';
import Toast from '../../components/ui/Toast';
import ConsentGate from '../../components/onboarding/ConsentGate';
import DraftSaveIndicator, { type DraftSaveStatus } from '../../components/onboarding/DraftSaveIndicator';
import { OnboardingDataSourceProvider, type OnboardingStepHost } from '../../contexts/OnboardingDataSourceContext';
import {
    ALL_STEP_KEYS,
    ONBOARDING_ROUTE_STEPS,
    ROUTE_STEP_COMMENT_KEYS,
    createCandidateDataSource,
    hydrateOnboardingStoreFromDraft,
    OnboardingApiError,
    type OnboardingDataSource,
    type ReviewComment,
    type ReviewStepKey,
    type StepKey,
} from '../../services/onboardingDataSource';
import { useOnboardingStore, setOnboardingBrowserPersistence } from '../../store/onboardingStore';
import { useEnrollmentRulesStore } from '../../store/enrollmentRulesStore';
import type { OnboardingStep } from '../../types';

import PersonalDetails from '../onboarding/PersonalDetails';
import AddressDetails from '../onboarding/AddressDetails';
import OrganizationDetails from '../onboarding/OrganizationDetails';
import FamilyDetails from '../onboarding/FamilyDetails';
import EducationDetails from '../onboarding/EducationDetails';
import BankDetails from '../onboarding/BankDetails';
import UanDetails from '../onboarding/UanDetails';
import EsiDetails from '../onboarding/EsiDetails';
import GmcDetails from '../onboarding/GmcDetails';
import UniformDetails from '../onboarding/UniformDetails';
import Documents from '../onboarding/Documents';
import Review from '../onboarding/Review';

import {
    CandidateAccessScreens,
    CandidatePublicLayout,
    CenteredLoader,
    StatusScreen,
    useCandidateAccess,
} from './candidate/CandidatePublicUI';
import PoliciesStep from './candidate/PoliciesStep';
import {
    candidateApi,
    clearStoredSession,
    friendlyError,
    hrContactText,
    isLinkError,
    isSessionError,
    type CandidateDraft,
    type LinkErrorCode,
} from './candidate/candidateApi';
import { CANDIDATE_POLICIES } from './candidatePolicies';
import { setCandidateFileAccessToken, clearCandidateFileAccessToken } from '../../utils/fileAccessToken';

// ─── Wizard step model ───────────────────────────────────────────────────────

type WizardStep = OnboardingStep | 'policies';

/** Component steps in doc order, with the shell-rendered Policies step just before Review. */
const WIZARD_STEPS: WizardStep[] = [
    ...ONBOARDING_ROUTE_STEPS.filter(s => s !== 'review'),
    'policies',
    'review',
];

const STEP_LABELS: Record<WizardStep, string> = {
    personal: 'Personal',
    address: 'Address',
    organization: 'Joining',
    family: 'Family',
    education: 'Education',
    bank: 'Bank',
    uan: 'PF / UAN',
    esi: 'ESI',
    gmc: 'Insurance',
    uniform: 'Uniform',
    biometrics: 'Biometrics',
    documents: 'Documents',
    policies: 'Policies',
    review: 'Review & Submit',
};

const STEP_COMPONENTS: Partial<Record<OnboardingStep, React.ComponentType>> = {
    personal: PersonalDetails,
    address: AddressDetails,
    organization: OrganizationDetails,
    family: FamilyDetails,
    education: EducationDetails,
    bank: BankDetails,
    uan: UanDetails,
    esi: EsiDetails,
    gmc: GmcDetails,
    uniform: UniformDetails,
    documents: Documents,
    review: Review,
};

const commentKeysFor = (step: WizardStep): ReviewStepKey[] =>
    step === 'policies' ? ['policies'] : ROUTE_STEP_COMMENT_KEYS[step] || [];

/** Map a server `missing` entry (e.g. "personal.firstName", "address.present.pincode", "policies") to a wizard step. */
const stepForMissing = (entry: string): WizardStep => {
    const [head, second] = entry.split('.');
    if (head === 'policies') return 'policies';
    if (head === 'personal' && second && /photoOrIdProof|idProof|panCard/i.test(second)) return 'documents';
    if (head === 'uniforms') return 'uniform';
    if (head === 'biometrics') return 'review';
    if ((WIZARD_STEPS as string[]).includes(head)) return head as WizardStep;
    return 'review';
};

const humanizeMissing = (entry: string): string => {
    if (entry === 'policies') return 'Company policies — acknowledge all policies';
    if (entry === 'personal.photoOrIdProof') return 'Documents — your photo or ID proof';
    const parts = entry.split('.');
    const step = stepForMissing(entry);
    const field = parts
        .slice(1)
        .filter(p => !/^\d+$/.test(p))
        .map(p => p.replace(/([A-Z])/g, ' $1').replace(/[_-]+/g, ' ').trim())
        .join(' ')
        .replace(/^./, s => s.toUpperCase());
    return field ? `${STEP_LABELS[step]} — ${field}` : entry.includes(' ') ? entry : STEP_LABELS[step];
};

const progressKeyFor = (token: string) => `cand_progress_${token.slice(0, 8)}`;
const consentKeyFor = (token: string) => `cand_consent_${token.slice(0, 8)}`;

const readProgress = (token: string): { current?: WizardStep; highest?: number } => {
    try {
        return JSON.parse(localStorage.getItem(progressKeyFor(token)) || '{}') || {};
    } catch {
        return {};
    }
};

const AUTOSAVE_INTERVAL_MS = 20_000;

// ─── Wizard ──────────────────────────────────────────────────────────────────

interface WizardProps {
    token: string;
    session: string;
    draft: CandidateDraft;
    /** Local store holds edits newer than the server copy (restored after a session refresh). */
    initiallyDirty: boolean;
    onSessionExpired: () => void;
    onLinkError: (code: LinkErrorCode) => void;
    onSubmitted: () => void;
}

const CandidateWizard: React.FC<WizardProps> = ({
    token,
    session,
    draft,
    initiallyDirty,
    onSessionExpired,
    onLinkError,
    onSubmitted,
}) => {
    const openComments: ReviewComment[] = draft.openComments || [];
    const salary = useOnboardingStore(s => s.data.personal?.salary);
    const salaryThreshold = useEnrollmentRulesStore(s => s.salaryThreshold);
    const isGmcApplicable = salary != null && salary > salaryThreshold;

    const visibleSteps = useMemo(
        () => WIZARD_STEPS.filter(s => s !== 'gmc' || isGmcApplicable),
        [isGmcApplicable]
    );

    const hasCorrections = openComments.length > 0 || draft.reviewRound > 0 || draft.status === 'changes_requested';

    const [currentStep, setCurrentStep] = useState<WizardStep>(() => {
        if (openComments.length > 0) {
            const first = WIZARD_STEPS.find(s => commentKeysFor(s).some(k => openComments.some(c => c.stepKey === k)));
            if (first) return first;
        }
        const saved = readProgress(token).current;
        return saved && WIZARD_STEPS.includes(saved) ? saved : 'personal';
    });
    const [highestReached, setHighestReached] = useState<number>(() =>
        hasCorrections ? WIZARD_STEPS.length - 1 : Math.max(0, Number(readProgress(token).highest) || 0)
    );

    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
    const [saveStatus, setSaveStatus] = useState<DraftSaveStatus>(initiallyDirty ? 'dirty' : 'idle');
    const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [missing, setMissing] = useState<string[]>([]);
    const [policiesAttempted, setPoliciesAttempted] = useState(false);
    const [acknowledged, setAcknowledged] = useState<Set<string>>(() => {
        const versions = new Map(CANDIDATE_POLICIES.map(p => [p.key, p.version]));
        return new Set(
            (draft.acknowledgements || [])
                .filter(a => versions.get(a.policyKey as any) === a.policyVersion)
                .map(a => a.policyKey)
        );
    });

    // If the GMC step disappears while it is current (salary changed), move on.
    useEffect(() => {
        if (!visibleSteps.includes(currentStep)) setCurrentStep('uniform');
    }, [visibleSteps, currentStep]);

    // Track progress (non-PII) so a returning candidate resumes where they left off.
    useEffect(() => {
        const idx = WIZARD_STEPS.indexOf(currentStep);
        setHighestReached(h => Math.max(h, idx));
    }, [currentStep]);
    useEffect(() => {
        try {
            localStorage.setItem(progressKeyFor(token), JSON.stringify({ current: currentStep, highest: highestReached }));
        } catch { /* ignore */ }
    }, [token, currentStep, highestReached]);

    useEffect(() => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }, [currentStep]);

    // ── Error routing shared by the data source, policies and saves ──
    const goToRef = useRef<(step: WizardStep) => void>(() => undefined);
    const handlersRef = useRef({ onSessionExpired, onLinkError });
    handlersRef.current = { onSessionExpired, onLinkError };

    const handleApiError = useCallback((err: unknown): boolean => {
        if (isSessionError(err)) {
            handlersRef.current.onSessionExpired();
            return true;
        }
        if (isLinkError(err)) {
            handlersRef.current.onLinkError(err.code as LinkErrorCode);
            return true;
        }
        return false;
    }, []);

    /** Candidate data source with session/link/422 interception (stable for this session + comment set). */
    const ds = useMemo<OnboardingDataSource>(() => {
        const base = createCandidateDataSource(token, session, { openComments });
        const guard = <T,>(p: Promise<T>, isSubmit = false): Promise<T> =>
            p.catch(err => {
                if (!handleApiError(err) && isSubmit && err instanceof OnboardingApiError) {
                    if (err.status === 422 && Array.isArray(err.details?.missing) && err.details.missing.length) {
                        const list: string[] = err.details.missing;
                        setMissing(list);
                        goToRef.current(stepForMissing(list[0]));
                    }
                }
                throw err;
            });
        return {
            ...base,
            saveStep: (step, data) => guard(base.saveStep(step, data)),
            uploadFile: (file, docType) => guard(base.uploadFile(file, docType)),
            getFileUrl: path => guard(base.getFileUrl(path)),
            getPincodeDetails: pin => guard(base.getPincodeDetails(pin)),
            getUniformLookups: () => guard(base.getUniformLookups()),
            submit: () => guard(base.submit(), true),
        };
        // openComments is captured once per loaded draft (the wizard remounts when it changes).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token, session, handleApiError]);

    // ── Autosave: only columns that changed since the last successful save ──
    const lastSavedRef = useRef<Partial<Record<StepKey, any>>>(
        initiallyDirty ? {} : (() => {
            const d = useOnboardingStore.getState().data as any;
            return Object.fromEntries(ALL_STEP_KEYS.map(k => [k, d[k]]));
        })()
    );
    const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
    const savingRef = useRef(false);

    const changedKeys = useCallback((): StepKey[] => {
        const d = useOnboardingStore.getState().data as any;
        return ALL_STEP_KEYS.filter(k => d[k] !== lastSavedRef.current[k]);
    }, []);

    const flush = useCallback((): Promise<void> => {
        const run = async () => {
            const keys = changedKeys();
            if (keys.length === 0) return;
            savingRef.current = true;
            setSaveStatus('saving');
            setSaveError(null);
            try {
                for (const key of keys) {
                    const value = (useOnboardingStore.getState().data as any)[key];
                    await ds.saveStep(key, value);
                    lastSavedRef.current[key] = value;
                }
                setLastSavedAt(new Date());
                setSaveStatus(changedKeys().length > 0 ? 'dirty' : 'saved');
            } catch (err) {
                setSaveStatus('dirty');
                if (!isSessionError(err) && !isLinkError(err)) {
                    setSaveError(friendlyError(err, 'Could not save your progress.'));
                }
                throw err;
            } finally {
                savingRef.current = false;
            }
        };
        const next = saveQueueRef.current.catch(() => undefined).then(run);
        saveQueueRef.current = next;
        return next;
    }, [changedKeys, ds]);

    // Mark dirty on any store change.
    useEffect(() => {
        const unsub = useOnboardingStore.subscribe(() => {
            if (!savingRef.current && changedKeys().length > 0) setSaveStatus('dirty');
        });
        return unsub;
    }, [changedKeys]);

    // Every 20 s, save if there are unsaved changes.
    useEffect(() => {
        const id = window.setInterval(() => {
            if (!savingRef.current && changedKeys().length > 0) flush().catch(() => undefined);
        }, AUTOSAVE_INTERVAL_MS);
        return () => window.clearInterval(id);
    }, [changedKeys, flush]);

    // Restored local edits after a session refresh → push them right away.
    useEffect(() => {
        if (initiallyDirty) flush().catch(() => undefined);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // ── Navigation ──
    const stepIndex = visibleSteps.indexOf(currentStep);
    const prevStep = stepIndex > 0 ? visibleSteps[stepIndex - 1] : null;
    const nextStep = stepIndex >= 0 && stepIndex < visibleSteps.length - 1 ? visibleSteps[stepIndex + 1] : null;

    /** Best-effort save of the current data, then switch step (no re-validation, like the internal flow). */
    const goToStep = useCallback(
        (step: WizardStep) => {
            flush().catch(err => {
                if (!isSessionError(err) && !isLinkError(err)) {
                    setToast({ message: friendlyError(err, 'Could not save your progress.'), type: 'error' });
                }
            });
            setCurrentStep(step);
        },
        [flush]
    );
    goToRef.current = goToStep;

    /** Step form validated and wrote to the store → save, then advance. */
    const onValidated = useCallback(async () => {
        try {
            await flush();
            if (nextStep) setCurrentStep(nextStep);
        } catch (err) {
            if (isSessionError(err) || isLinkError(err)) return;
            setToast({ message: friendlyError(err, 'Could not save this step. Please try again.'), type: 'error' });
        }
    }, [flush, nextStep]);

    const handleSubmitted = useCallback(() => {
        setMissing([]);
        onSubmitted();
    }, [onSubmitted]);

    const host = useMemo<OnboardingStepHost>(
        () => ({
            onValidated,
            setToast,
            goToStep: (step: OnboardingStep) => goToStep(step),
            onSubmitted: handleSubmitted,
        }),
        [onValidated, goToStep, handleSubmitted]
    );

    const allPoliciesAcknowledged = CANDIDATE_POLICIES.every(p => acknowledged.has(p.key));

    const handlePoliciesNext = () => {
        setPoliciesAttempted(true);
        if (!allPoliciesAcknowledged) {
            setToast({ message: 'Please acknowledge all the policies to continue.', type: 'error' });
            return;
        }
        if (nextStep) setCurrentStep(nextStep);
    };

    const StepComponent = currentStep !== 'policies' ? STEP_COMPONENTS[currentStep] : undefined;
    const commentSteps = useMemo(
        () => visibleSteps.filter(s => commentKeysFor(s).some(k => openComments.some(c => c.stepKey === k && !c.resolvedAt))),
        [visibleSteps, openComments]
    );
    const progressPct = Math.round(((stepIndex + 1) / visibleSteps.length) * 100);

    return (
        <OnboardingDataSourceProvider value={ds} host={host}>
            {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}

            {/* Progress */}
            <div className="mb-5">
                <div className="flex items-center justify-between text-sm mb-2">
                    <span className="font-semibold text-primary-text">
                        Step {stepIndex + 1} of {visibleSteps.length}: {STEP_LABELS[currentStep]}
                    </span>
                    <span className="text-muted">{progressPct}%</span>
                </div>
                <div className="h-2 rounded-full bg-border overflow-hidden" aria-hidden="true">
                    <div className="h-full bg-accent transition-all duration-300" style={{ width: `${progressPct}%` }} />
                </div>
                <nav aria-label="Onboarding steps" className="mt-3 -mx-1 overflow-x-auto">
                    <ol className="flex gap-2 px-1 pb-1 min-w-max">
                        {visibleSteps.map((s, i) => {
                            const reachable = WIZARD_STEPS.indexOf(s) <= highestReached;
                            const isCurrent = s === currentStep;
                            const flagged = commentSteps.includes(s);
                            return (
                                <li key={s}>
                                    <button
                                        type="button"
                                        disabled={!reachable || isCurrent}
                                        onClick={() => goToStep(s)}
                                        aria-current={isCurrent ? 'step' : undefined}
                                        className={`px-3 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap transition-colors ${
                                            isCurrent
                                                ? 'bg-accent text-white border-accent'
                                                : reachable
                                                    ? 'bg-card text-primary-text border-border hover:border-accent'
                                                    : 'bg-card text-muted border-border opacity-60 cursor-not-allowed'
                                        } ${flagged && !isCurrent ? '!border-amber-400 !text-amber-700' : ''}`}
                                    >
                                        {i + 1}. {STEP_LABELS[s]}
                                        {flagged && <span className="ml-1" aria-label="needs correction">•</span>}
                                    </button>
                                </li>
                            );
                        })}
                    </ol>
                </nav>
            </div>

            {/* Corrections requested by HR (summary; each step shows its own detailed banner) */}
            {commentSteps.length > 0 && (
                <div role="status" className="mb-5 p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-900">
                    <div className="flex items-start gap-3">
                        <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
                        <div className="text-sm">
                            <p className="font-bold">
                                HR has asked you to correct {openComments.length} item{openComments.length === 1 ? '' : 's'}
                                {draft.reviewRound > 0 ? ` (review round ${draft.reviewRound})` : ''}.
                            </p>
                            <p className="mt-1">Update these sections, then submit again from the Review step:</p>
                            <div className="mt-2 flex flex-wrap gap-2">
                                {commentSteps.map(s => (
                                    <button
                                        key={s}
                                        type="button"
                                        onClick={() => goToStep(s)}
                                        className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-xs font-semibold hover:bg-amber-100"
                                    >
                                        {STEP_LABELS[s]}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Missing items returned by the server on submit (422) */}
            {missing.length > 0 && (
                <div role="alert" className="mb-5 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-900">
                    <div className="flex items-start gap-3">
                        <AlertTriangle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
                        <div className="flex-1 text-sm">
                            <p className="font-bold">Please complete these details before submitting:</p>
                            <ul className="mt-2 space-y-1">
                                {missing.map(m => (
                                    <li key={m}>
                                        <button
                                            type="button"
                                            onClick={() => goToStep(stepForMissing(m))}
                                            className="underline decoration-dotted underline-offset-2 hover:text-rose-700 text-left"
                                        >
                                            {humanizeMissing(m)}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </div>
                        <button type="button" onClick={() => setMissing([])} aria-label="Dismiss" className="text-rose-500 hover:text-rose-700">
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                </div>
            )}

            <div className="bg-card p-4 sm:p-8 rounded-xl shadow-card border border-border">
                {currentStep === 'policies' ? (
                    <PoliciesStep
                        token={token}
                        session={session}
                        acknowledged={acknowledged}
                        onAcknowledged={key => setAcknowledged(prev => new Set(prev).add(key))}
                        onApiError={handleApiError}
                        showIncomplete={policiesAttempted}
                    />
                ) : StepComponent ? (
                    <StepComponent key={currentStep} />
                ) : null}
            </div>

            {/* Navigation */}
            <div className="sticky bottom-0 z-10 mt-6 -mx-4 md:mx-0 px-4 md:px-0 py-3 bg-page/95 backdrop-blur border-t border-border md:border-0 md:bg-transparent md:backdrop-blur-0">
                <div className="flex items-center justify-between gap-3">
                    <Button
                        type="button"
                        variant="secondary"
                        onClick={() => prevStep && goToStep(prevStep)}
                        disabled={!prevStep}
                    >
                        <ArrowLeft className="h-4 w-4 mr-1" /> Back
                    </Button>
                    <div className="flex flex-col items-center min-w-0 text-xs">
                        <DraftSaveIndicator
                            status={saveStatus}
                            lastSavedAt={lastSavedAt}
                            onManualSave={() => flush().catch(() => undefined)}
                            compact
                        />
                        {saveStatus === 'saved' && <span className="text-emerald-600 font-medium">Saved</span>}
                        {saveStatus === 'saving' && <span className="text-muted">Saving…</span>}
                        {saveError && saveStatus === 'dirty' && (
                            <button type="button" onClick={() => flush().catch(() => undefined)} className="text-rose-600 font-medium hover:underline">
                                Not saved — retry
                            </button>
                        )}
                    </div>
                    {currentStep === 'review' ? (
                        <span className="w-[88px]" aria-hidden="true" />
                    ) : currentStep === 'policies' ? (
                        <Button type="button" onClick={handlePoliciesNext}>
                            Next <ArrowRight className="h-4 w-4 ml-1" />
                        </Button>
                    ) : (
                        <Button id="save-and-next-button" type="submit" form={`${currentStep}-form`}>
                            Save & Next <ArrowRight className="h-4 w-4 ml-1" />
                        </Button>
                    )}
                </div>
            </div>
        </OnboardingDataSourceProvider>
    );
};

// ─── Candidate file access token ─────────────────────────────────────────────

/** Retry delay after a failed file-token request. */
const FILE_TOKEN_RETRY_MS = 60 * 1000;

/**
 * The onboarding-documents bucket is private: the candidate views their own uploads through
 * `/api/view-file/…?ft=<token>`. After OTP verification, fetch a candidate file token
 * (k:'c', sub = submissionId), refresh it at half-life, and clear it when leaving.
 * Returns true once the first attempt has finished (success or failure) for this session,
 * so the draft is hydrated with tokenized preview URLs where possible.
 */
function useCandidateFileToken(
    token: string,
    session: string | null,
    enabled: boolean,
    onSessionError: () => void
): boolean {
    const [readyFor, setReadyFor] = useState<string | null>(null);
    const onSessionErrorRef = useRef(onSessionError);
    onSessionErrorRef.current = onSessionError;

    useEffect(() => {
        if (!enabled || !session) return;
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const load = async () => {
            try {
                const res = await candidateApi.getFileToken(token, session);
                if (cancelled) return;
                setCandidateFileAccessToken(res.token, res.expiresAt);
                const ttl = Date.parse(res.expiresAt) - Date.now();
                const delay = Number.isFinite(ttl) ? ttl / 2 : FILE_TOKEN_RETRY_MS;
                timer = setTimeout(load, Math.max(FILE_TOKEN_RETRY_MS, delay));
            } catch (err) {
                if (cancelled) return;
                if (isSessionError(err)) {
                    clearCandidateFileAccessToken();
                    onSessionErrorRef.current();
                    return;
                }
                if (isLinkError(err)) {
                    // The draft request surfaces link errors to the user.
                    clearCandidateFileAccessToken();
                    return;
                }
                console.warn('[CandidateOnboarding] file token request failed:', (err as any)?.message || err);
                timer = setTimeout(load, FILE_TOKEN_RETRY_MS);
            } finally {
                if (!cancelled) setReadyFor(session);
            }
        };
        void load();

        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
            clearCandidateFileAccessToken();
        };
    }, [token, session, enabled]);

    return !!session && readyFor === session;
}

// ─── Page ────────────────────────────────────────────────────────────────────

type DraftPhase = 'idle' | 'loading' | 'loaded' | 'error';

const CandidateOnboarding: React.FC = () => {
    const { token = '' } = useParams<{ token: string }>();
    const access = useCandidateAccess(token, 'onboarding');
    const { phase, session, expireSession, failLink } = access;

    const [sessionExpired, setSessionExpired] = useState(false);
    const [consented, setConsented] = useState<boolean>(() => {
        try {
            return !!sessionStorage.getItem(consentKeyFor(token));
        } catch {
            return false;
        }
    });
    const [consentDeclined, setConsentDeclined] = useState(false);

    const [draftPhase, setDraftPhase] = useState<DraftPhase>('idle');
    const [draft, setDraft] = useState<CandidateDraft | null>(null);
    const [draftError, setDraftError] = useState<string | null>(null);
    const [initiallyDirty, setInitiallyDirty] = useState(false);
    const [submitted, setSubmitted] = useState(false);
    const [draftAttempt, setDraftAttempt] = useState(0);
    /** Set when the session expired mid-edit: keep the in-memory store instead of re-hydrating from the server. */
    const preserveLocalRef = useRef(false);

    // DPDP: never write the candidate's data to this browser's long-term storage. Persistence is
    // switched off for the whole visit (nothing read or written); the in-memory store is
    // cleared on leave, and the server autosave is the only copy.
    useEffect(() => {
        setOnboardingBrowserPersistence(false);
        const wipe = () => {
            setOnboardingBrowserPersistence(false);
            useOnboardingStore.getState().reset();
            clearCandidateFileAccessToken();
        };
        window.addEventListener('pagehide', wipe);
        return () => {
            window.removeEventListener('pagehide', wipe);
            useOnboardingStore.getState().reset();
            setOnboardingBrowserPersistence(true);
            // Restore any internal ERP draft on this device into memory, so it is not overwritten.
            void useOnboardingStore.persist?.rehydrate();
        };
    }, []);

    const handleSessionExpired = useCallback(() => {
        preserveLocalRef.current = true;
        setSessionExpired(true);
        setDraft(null);
        setDraftPhase('idle');
        expireSession();
    }, [expireSession]);

    const handleLinkError = useCallback(
        (code: LinkErrorCode) => {
            preserveLocalRef.current = false;
            useOnboardingStore.getState().reset();
            setDraft(null);
            setDraftPhase('idle');
            failLink(code);
        },
        [failLink]
    );

    const fileTokenReady = useCandidateFileToken(
        token,
        session,
        phase === 'ready' && !!session && !submitted,
        handleSessionExpired
    );

    // Load + hydrate the draft once verified and consented (after the file token attempt, so
    // document previews are built with it).
    useEffect(() => {
        if (phase !== 'ready' || !session || !consented || submitted || draftPhase !== 'idle' || !fileTokenReady) return;
        let cancelled = false;
        setDraftPhase('loading');
        setDraftError(null);
        candidateApi
            .getDraft(token, session)
            .then(res => {
                if (cancelled) return;
                const local = useOnboardingStore.getState().data;
                const keepLocal = preserveLocalRef.current && local?.id === res.submissionId;
                if (!keepLocal) hydrateOnboardingStoreFromDraft(res.data, res.submissionId);
                setInitiallyDirty(keepLocal);
                preserveLocalRef.current = false;
                setSessionExpired(false);
                setDraft(res);
                setDraftPhase('loaded');
            })
            .catch(err => {
                if (cancelled) return;
                if (isSessionError(err)) {
                    setDraftPhase('idle');
                    handleSessionExpired();
                    return;
                }
                if (isLinkError(err)) {
                    setDraftPhase('idle');
                    handleLinkError(err.code as LinkErrorCode);
                    return;
                }
                const apiErr = err as OnboardingApiError;
                setDraftError(
                    apiErr?.code === 'no_submission'
                        ? 'Your onboarding form is not ready yet. Please contact HR.'
                        : friendlyError(err, 'We could not load your onboarding form.')
                );
                setDraftPhase('error');
            });
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [phase, session, consented, submitted, token, draftAttempt, fileTokenReady]);

    const handleSubmitted = useCallback(() => {
        useOnboardingStore.getState().reset();
        clearStoredSession(token);
        try {
            localStorage.removeItem(progressKeyFor(token));
        } catch { /* ignore */ }
        setSubmitted(true);
        setDraft(null);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }, [token]);

    const acceptConsent = () => {
        try {
            sessionStorage.setItem(consentKeyFor(token), new Date().toISOString());
        } catch { /* ignore */ }
        setConsentDeclined(false);
        setConsented(true);
    };

    const hrContact = hrContactText(access.info?.hrContact);
    const firstName = access.info?.firstName;

    const renderBody = () => {
        if (submitted) {
            return (
                <StatusScreen tone="success" title="Submitted — thank you!">
                    <p>Your onboarding details have been sent to HR for review.</p>
                    <p>
                        If anything needs correcting, we will email you a link to update it. Otherwise HR will confirm your
                        joining and share your login details.
                    </p>
                    <p>Questions? Contact {hrContact}.</p>
                </StatusScreen>
            );
        }

        if (phase !== 'ready' || !session) {
            return (
                <CandidateAccessScreens
                    token={token}
                    access={access}
                    sessionExpired={sessionExpired}
                    otpIntro="Your onboarding form contains personal information, so we need to confirm your email address first."
                    usedTitle="Submitted — under review"
                    usedBody="You have already submitted your onboarding details and HR is reviewing them. If HR needs any changes, you will receive a new email."
                />
            );
        }

        if (!consented) {
            if (consentDeclined) {
                return (
                    <StatusScreen tone="warning" title="Consent is required to continue">
                        <p>
                            We can only collect your onboarding details with your consent under the DPDP Act, 2023. If you
                            have questions about how your data is used, contact {hrContact}.
                        </p>
                        <div className="pt-2">
                            <Button type="button" onClick={() => setConsentDeclined(false)}>Review consent again</Button>
                        </div>
                    </StatusScreen>
                );
            }
            return (
                <>
                    <CenteredLoader message="Waiting for your consent…" />
                    <ConsentGate onAccept={acceptConsent} onDecline={() => setConsentDeclined(true)} />
                </>
            );
        }

        if (draftPhase === 'error') {
            return (
                <StatusScreen tone="warning" title="We couldn't load your form">
                    <p>{draftError}</p>
                    <div className="pt-2">
                        <Button
                            type="button"
                            onClick={() => {
                                setDraftPhase('idle');
                                setDraftAttempt(a => a + 1);
                            }}
                        >
                            Try again
                        </Button>
                    </div>
                </StatusScreen>
            );
        }

        if (draftPhase !== 'loaded' || !draft) return <CenteredLoader message="Loading your onboarding form…" />;

        return (
            <CandidateWizard
                key={`${draft.submissionId}:${session}`}
                token={token}
                session={session}
                draft={draft}
                initiallyDirty={initiallyDirty}
                onSessionExpired={handleSessionExpired}
                onLinkError={handleLinkError}
                onSubmitted={handleSubmitted}
            />
        );
    };

    const showWizard = !submitted && phase === 'ready' && consented && draftPhase === 'loaded';

    return (
        <CandidatePublicLayout
            wide={showWizard}
            title={showWizard ? `Welcome${firstName ? `, ${firstName}` : ''}` : undefined}
            subtitle={
                showWizard
                    ? `Complete your joining details${access.info?.candidateRole ? ` for ${access.info.candidateRole}` : ''}. Your progress is saved automatically.`
                    : undefined
            }
        >
            {renderBody()}
        </CandidatePublicLayout>
    );
};

export default CandidateOnboarding;
