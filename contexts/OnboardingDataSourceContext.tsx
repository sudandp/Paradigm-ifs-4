/**
 * React context for the onboarding data-source abstraction (CONTRACT §6).
 *
 * - `useOnboardingDataSource()` → the active data source. Defaults to `internalDataSource`,
 *   so the existing `/onboarding/add/*` flow behaves exactly as before when no provider is mounted.
 * - `useOnboardingStepHost()` → the step "host" callbacks (`onValidated`, `onSubmit`, `setToast`,
 *   `goToStep`, ...). Inside AddEmployee they come from the router `<Outlet context>`; a shell that
 *   renders the step components directly (the candidate self-onboarding page) passes `host` to
 *   `<OnboardingDataSourceProvider>` instead.
 *
 * See docs/candidate-onboarding/STEP_COMPONENTS_API.md for the full integration guide.
 */
import React, { createContext, useContext, useMemo } from 'react';
import { useLocation, useNavigate, useOutletContext } from 'react-router-dom';
import type { OnboardingStep } from '../types';
import type { UploadPurpose } from '../utils/fileUrl';
import {
    internalDataSource,
    ROUTE_STEP_COMMENT_KEYS,
    type OnboardingDataSource,
    type OnboardingMode,
    type ReviewComment,
    type ReviewStepKey,
} from '../services/onboardingDataSource';

export type ToastSetter = (toast: { message: string; type: 'success' | 'error' } | null) => void;

/** Callbacks a wizard shell provides to the step components. */
export interface OnboardingStepHost {
    /** Called by a step after its form validated and wrote to useOnboardingStore. Save + advance. */
    onValidated: () => Promise<void>;
    /** Internal mode only: final submit (AddEmployee.handleSubmit). Candidate Review uses dataSource.submit(). */
    onSubmit?: () => Promise<void>;
    isSubmitting?: boolean;
    setToast?: ToastSetter;
    /** Jump to another wizard step (used by in-step links, e.g. "Go to Family Page"). */
    goToStep?: (step: OnboardingStep) => void;
    /** Candidate mode: called by Review after dataSource.submit() succeeded. */
    onSubmitted?: () => void;
}

export interface ResolvedOnboardingStepHost {
    onValidated: () => Promise<void>;
    onSubmit: () => Promise<void>;
    isSubmitting: boolean;
    setToast: ToastSetter;
    goToStep: (step: OnboardingStep) => void;
    onSubmitted?: () => void;
}

const OnboardingDataSourceCtx = createContext<OnboardingDataSource>(internalDataSource);
const OnboardingStepHostCtx = createContext<OnboardingStepHost | null>(null);
/** Explicit upload purpose for everything below a provider (null = not provided). */
const UploadPurposeCtx = createContext<UploadPurpose | null>(null);

export const OnboardingDataSourceProvider: React.FC<{
    value: OnboardingDataSource;
    host?: OnboardingStepHost;
    /** Storage classification for uploads below this provider (DESIGN §5). Defaults to 'identity'. */
    uploadPurpose?: UploadPurpose;
    children?: React.ReactNode;
}> = ({ value, host, uploadPurpose = 'identity', children }) => (
    <OnboardingDataSourceCtx.Provider value={value}>
        <OnboardingStepHostCtx.Provider value={host ?? null}>
            <UploadPurposeCtx.Provider value={uploadPurpose}>{children}</UploadPurposeCtx.Provider>
        </OnboardingStepHostCtx.Provider>
    </OnboardingDataSourceCtx.Provider>
);

/** Overrides the default upload purpose for a subtree (e.g. leave screens → 'leave'). */
export const UploadPurposeProvider: React.FC<{ value: UploadPurpose; children?: React.ReactNode }> = ({ value, children }) => (
    <UploadPurposeCtx.Provider value={value}>{children}</UploadPurposeCtx.Provider>
);

/** Internal ERP onboarding wizard routes (`/onboarding/add/*`, `/onboarding/...`). */
const isOnboardingRoute = (pathname: string): boolean => /^\/onboarding(\/|$)/.test(pathname || '');

/**
 * Default storage classification for uploads (DESIGN §5): an explicit provider value wins;
 * onboarding steps (candidate mode or the internal `/onboarding/*` wizard) → 'identity';
 * everything else → 'ops'.
 */
export const useDefaultUploadPurpose = (): UploadPurpose => {
    const explicit = useContext(UploadPurposeCtx);
    const { mode } = useContext(OnboardingDataSourceCtx);
    const { pathname } = useLocation();
    if (explicit) return explicit;
    if (mode === 'candidate') return 'identity';
    return isOnboardingRoute(pathname) ? 'identity' : 'ops';
};

export const useOnboardingDataSource = (): OnboardingDataSource => useContext(OnboardingDataSourceCtx);

export const useOnboardingMode = (): OnboardingMode => useContext(OnboardingDataSourceCtx).mode;

export const useIsCandidateMode = (): boolean => useOnboardingMode() === 'candidate';

const noopAsync = async () => { /* no host */ };
const noopToast: ToastSetter = () => { /* no host */ };

/**
 * Resolve the step host: explicit provider `host` first, otherwise the AddEmployee
 * `<Outlet context>` (unchanged internal behaviour). `goToStep` defaults to the
 * internal route `/onboarding/add/<step>`.
 */
export const useOnboardingStepHost = (): ResolvedOnboardingStepHost => {
    const host = useContext(OnboardingStepHostCtx);
    const outlet = useOutletContext<Partial<OnboardingStepHost> | undefined>();
    const navigate = useNavigate();
    const src: Partial<OnboardingStepHost> = host ?? outlet ?? {};

    const onValidated = src.onValidated ?? noopAsync;
    const onSubmit = src.onSubmit ?? noopAsync;
    const isSubmitting = !!src.isSubmitting;
    const setToast = src.setToast ?? noopToast;
    const hostGoToStep = host?.goToStep;
    const onSubmitted = host?.onSubmitted;

    return useMemo<ResolvedOnboardingStepHost>(() => ({
        onValidated,
        onSubmit,
        isSubmitting,
        setToast,
        goToStep: hostGoToStep ?? ((step: OnboardingStep) => navigate(`/onboarding/add/${step}`)),
        onSubmitted,
    }), [onValidated, onSubmit, isSubmitting, setToast, hostGoToStep, onSubmitted, navigate]);
};

/** Open HR comments for one or more review step keys (empty in internal mode). */
export const useStepComments = (steps: ReviewStepKey | ReviewStepKey[]): ReviewComment[] => {
    const { openComments } = useOnboardingDataSource();
    const key = Array.isArray(steps) ? steps.join('|') : steps;
    return useMemo(() => {
        const wanted = new Set(key.split('|'));
        return (openComments || []).filter(c => wanted.has(c.stepKey) && !c.resolvedAt);
    }, [openComments, key]);
};

/** Open HR comments for a wizard (route) step, using CONTRACT §1 step-key mapping. */
export const useRouteStepComments = (routeStep: OnboardingStep): ReviewComment[] =>
    useStepComments(ROUTE_STEP_COMMENT_KEYS[routeStep] || []);
