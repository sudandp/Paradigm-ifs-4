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
import { useNavigate, useOutletContext } from 'react-router-dom';
import type { OnboardingStep } from '../types';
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

export const OnboardingDataSourceProvider: React.FC<{
    value: OnboardingDataSource;
    host?: OnboardingStepHost;
    children?: React.ReactNode;
}> = ({ value, host, children }) => (
    <OnboardingDataSourceCtx.Provider value={value}>
        <OnboardingStepHostCtx.Provider value={host ?? null}>{children}</OnboardingStepHostCtx.Provider>
    </OnboardingDataSourceCtx.Provider>
);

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
