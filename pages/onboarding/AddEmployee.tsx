import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useNavigate, useLocation, useSearchParams, Outlet } from 'react-router-dom';
import { useOnboardingStore, generateEmployeeId } from '../../store/onboardingStore';
import { useAuthStore } from '../../store/authStore';
import Stepper from '../../components/Stepper';
import Button from '../../components/ui/Button';
import Toast from '../../components/ui/Toast';
import { api } from '../../services/api';
import type { OnboardingStep, ExistingOnboardingMatch } from '../../types';
import type { Step } from '../../types/stepper';
import { Loader2, User, MapPin, Building, Users, GraduationCap, IndianRupee, BadgeCheck, ShieldPlus, HeartPulse, Files, FileCheck, Trash2, CheckCircle, X, ArrowLeft, Shirt, Fingerprint, Home, Save, AlertCircle, XCircle } from 'lucide-react';
import Modal from '../../components/ui/Modal';
import { useEnrollmentRulesStore } from '../../store/enrollmentRulesStore';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import LoadingScreen from '../../components/ui/LoadingScreen';
import DraftSaveIndicator, { type DraftSaveStatus } from '../../components/onboarding/DraftSaveIndicator';
import ConsentGate from '../../components/onboarding/ConsentGate';
import MobileTopBar from '../../components/navigation/MobileTopBar';
import DuplicateEmployeeModal, { type DuplicateResolution } from '../../components/onboarding/DuplicateEmployeeModal';

// Duplicate-check decisions already taken this session, as `${recordId}:${signature}`.
const DUP_RESOLVED_KEY = 'onboarding_duplicate_resolved';
const readResolvedDuplicates = (): Set<string> => {
    try { return new Set(JSON.parse(sessionStorage.getItem(DUP_RESOLVED_KEY) || '[]')); } catch { return new Set(); }
};
const markDuplicateResolved = (recordId: string | undefined, signature: string) => {
    if (!recordId || !signature) return;
    try {
        const set = readResolvedDuplicates();
        set.add(`${recordId}:${signature}`);
        sessionStorage.setItem(DUP_RESOLVED_KEY, JSON.stringify(Array.from(set).slice(-50)));
    } catch { /* ignore */ }
};
const identitySignature = (p: { aadhaarNumber?: string; panNumber?: string; mobile?: string }) => {
    const aadhaar = String(p.aadhaarNumber || '').replace(/\D/g, '');
    const pan = String(p.panNumber || '').trim().toUpperCase();
    const mobile = String(p.mobile || '').replace(/\D/g, '').slice(-10);
    const parts = [
        /^\d{12}$/.test(aadhaar) ? aadhaar : '',
        /^[A-Z]{5}\d{4}[A-Z]$/.test(pan) ? pan : '',
        /^\d{10}$/.test(mobile) ? mobile : '',
    ];
    return parts.some(Boolean) ? parts.join('|') : '';
};


const stepDefinitions: Omit<Step, 'status'>[] = [
  { key: 'personal', label: 'Personal', icon: User },
  { key: 'address', label: 'Address', icon: MapPin },
  { key: 'organization', label: 'Organization', icon: Building },
  { key: 'family', label: 'Family', icon: Users },
  { key: 'education', label: 'Education', icon: GraduationCap },
  { key: 'bank', label: 'Bank', icon: IndianRupee },
  { key: 'uan', label: 'UAN/PF', icon: BadgeCheck },
  { key: 'esi', label: 'ESI', icon: ShieldPlus },
  { key: 'gmc', label: 'GMC', icon: HeartPulse },
  { key: 'uniform', label: 'Uniform', icon: Shirt },
  { key: 'documents', label: 'Documents', icon: Files },
  { key: 'review', label: 'Review', icon: FileCheck },
];

const stepKeys = stepDefinitions.map(s => s.key as OnboardingStep);

interface OutletContext {
  onValidated: () => Promise<void>;
  onSubmit: () => Promise<void>;
  isSubmitting: boolean;
  setToast: (toast: { message: string; type: 'success' | 'error' } | null) => void;
}

const AddEmployee: React.FC = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const { data, reset, setData } = useOnboardingStore();
    const { user } = useAuthStore();
    const { salaryThreshold } = useEnrollmentRulesStore();
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isLoadingData, setIsLoadingData] = useState(true);
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
    const [searchParams] = useSearchParams();
    const [isClearModalOpen, setIsClearModalOpen] = useState(false);
    
    const [saveStatus, setSaveStatus] = useState<DraftSaveStatus>('idle');
    const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
    const debounceTimeoutRef = useRef<number | null>(null);
    
    const isMobile = useMediaQuery('(max-width: 767px)');

    // ── Duplicate employee detection ──
    const [duplicateMatches, setDuplicateMatches] = useState<ExistingOnboardingMatch[]>([]);
    const [isDuplicateOpen, setIsDuplicateOpen] = useState(false);
    const [isCheckingDuplicate, setIsCheckingDuplicate] = useState(false);
    const [isResolvingDuplicate, setIsResolvingDuplicate] = useState(false);
    const duplicateSignatureRef = useRef<string>('');
    
    // DPDP Consent Gate State - Persisted so user only accepts once per application/session
    const [hasConsented, setHasConsented] = useState(() => {
        if (searchParams.get('id')) return true;
        if (data.personal?.firstName || data.personal?.mobile) return true;
        const sessionConsent = sessionStorage.getItem('dpdp_consent') || (data.id ? localStorage.getItem(`dpdp_consent_${data.id}`) : null);
        return sessionConsent === 'true';
    });

    const handleAcceptConsent = useCallback(() => {
        sessionStorage.setItem('dpdp_consent', 'true');
        if (data.id) {
            localStorage.setItem(`dpdp_consent_${data.id}`, 'true');
        }
        setHasConsented(true);
    }, [data.id]);

    const navigationTargetRef = useRef<OnboardingStep | null>(null);
    const currentStepKey = location.pathname.split('/').pop() as OnboardingStep;
    const currentStepIndex = useMemo(() => stepKeys.indexOf(currentStepKey), [currentStepKey]);
    const [highestStepReached, setHighestStepReached] = useState(0);

    useEffect(() => {
        // If the loaded data is a submitted form (not a draft), unlock all steps for review.
        // Also unlock for the pre-filled "Ravi Kumar" demo data for seamless demoing.
        const isPreFilledDemo = data.personal.firstName === 'Ravi' && data.status === 'draft';
        if (data.status !== 'draft' || isPreFilledDemo) {
            setHighestStepReached(stepKeys.length - 1);
            return; // Exit early, don't use session storage logic.
        }
        
        // For new, empty drafts, track progress as before.
        const saved = sessionStorage.getItem(`onboarding_progress_${data.id}`);
        const savedStep = saved ? parseInt(saved, 10) : 0;
        const highest = Math.max(savedStep, currentStepIndex);
        setHighestStepReached(highest);

        if (currentStepIndex > savedStep) {
            sessionStorage.setItem(`onboarding_progress_${data.id}`, String(currentStepIndex));
        }
    }, [data, currentStepIndex]);

    // ── All hooks must be declared before any conditional return ──

    const steps = useMemo((): Step[] => {
      return stepDefinitions.map((step, index) => ({
          ...step,
          status: index < currentStepIndex ? 'complete' : index === currentStepIndex ? 'current' : 'upcoming',
      }));
    }, [currentStepIndex]);

    useEffect(() => {
        const submissionId = searchParams.get('id');
        const fetchAndSetData = async (id: string) => {
            // If store already has this exact ID loaded, don't overwrite with empty
            if (data.id === id && data.personal?.firstName) {
                setIsLoadingData(false);
                return;
            }

            setIsLoadingData(true);
            try {
                const submissionData = await api.getOnboardingDataById(id);
                if (submissionData) {
                    setData(submissionData);
                    lastSavedDataRef.current = JSON.stringify(submissionData);
                    setSaveStatus('saved'); // Data is loaded and saved
                } else {
                    if (data.id !== id) {
                        setToast({ message: "Could not find requested submission data.", type: 'error' });
                    }
                }
            } catch (error) {
                console.error("Failed to fetch submission data", error);
                if (data.id !== id) {
                    setToast({ message: "Failed to load submission data.", type: 'error' });
                }
            } finally {
                setIsLoadingData(false);
            }
        };

        if (submissionId) {
            fetchAndSetData(submissionId);
        } else {
            setIsLoadingData(false);
        }
    }, [searchParams, data.id, data.personal?.firstName, setData]);

    const lastSavedDataRef = useRef<string>('');

    // Synchronize lastSavedDataRef when initial data is loaded
    useEffect(() => {
        if (!isLoadingData && data) {
            if (!lastSavedDataRef.current) {
                lastSavedDataRef.current = JSON.stringify(data);
            }
        }
    }, [isLoadingData, data]);

    // Check for an earlier onboarding of the same person (Aadhaar / PAN / mobile)
    // while this is a new enrollment. Auto-save is paused until it is resolved.
    const dupSignature = identitySignature(data.personal || {} as any);
    // Once re-onboarding is chosen the enrollment proceeds like a brand-new one.
    const shouldCheckDuplicates = !isLoadingData && data.status === 'draft' && !!dupSignature && !data.personal?.isRejoining;
    useEffect(() => {
        if (!shouldCheckDuplicates) {
            setIsCheckingDuplicate(false);
            return;
        }
        const { id, personal } = useOnboardingStore.getState().data;
        if (readResolvedDuplicates().has(`${id}:${dupSignature}`)) {
            setIsCheckingDuplicate(false);
            return;
        }
        let cancelled = false;
        setIsCheckingDuplicate(true);
        const timer = window.setTimeout(async () => {
            const matches = await api.findExistingOnboardings({
                aadhaarNumber: personal.aadhaarNumber,
                panNumber: personal.panNumber,
                mobile: personal.mobile,
                excludeIds: [id, personal.rejoinOfSubmissionId],
            });
            if (cancelled) return;
            if (matches.length > 0) {
                duplicateSignatureRef.current = dupSignature;
                setDuplicateMatches(matches);
                setIsDuplicateOpen(true);
            } else {
                markDuplicateResolved(id, dupSignature);
            }
            setIsCheckingDuplicate(false);
        }, 500);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [shouldCheckDuplicates, dupSignature, data.id]);

    const handleSaveDraft = useCallback(async () => {
        setSaveStatus('saving');
        try {
            const currentData = useOnboardingStore.getState().data;
            const { draftId } = await api.saveDraft(currentData);
            const updatedData = draftId !== currentData.id ? { ...currentData, id: draftId } : currentData;
            if (draftId !== currentData.id) {
                setData(updatedData);
            }
            lastSavedDataRef.current = JSON.stringify(updatedData);
            setSaveStatus('saved');
            setLastSavedAt(new Date());
        } catch (error: any) {
            const isAuthError = error?.message?.includes('not authenticated') || error?.message?.includes('session');
            if (isAuthError) {
                setToast({ message: 'Session expired. Please refresh and log in again.', type: 'error' });
            }
            setSaveStatus('dirty');
        }
    }, [setData]);
    
    useEffect(() => {
        const isDraft = !data.id || data.id.startsWith('draft_') || data.status === 'draft';
        if (!isDraft || isLoadingData) return;
        // Hold auto-save while a possible duplicate employee is being checked / decided.
        if (isCheckingDuplicate || isDuplicateOpen) return;

        const currentDataStr = JSON.stringify(data);

        // Only trigger auto-save if data has actually changed from what was saved/loaded
        if (lastSavedDataRef.current && currentDataStr !== lastSavedDataRef.current) {
            if (saveStatus !== 'saving' && saveStatus !== 'dirty') {
                setSaveStatus('dirty');
            }

            if (debounceTimeoutRef.current) {
                clearTimeout(debounceTimeoutRef.current);
            }
            debounceTimeoutRef.current = window.setTimeout(() => {
                handleSaveDraft();
            }, 2000); // 2 second debounce
        }

        return () => {
            if (debounceTimeoutRef.current) {
                clearTimeout(debounceTimeoutRef.current);
            }
        };
    }, [data, isLoadingData, handleSaveDraft, saveStatus, isCheckingDuplicate, isDuplicateOpen]);

    /** Drop the in-progress draft (local + server) so nothing is left behind. */
    const discardCurrentDraft = async () => {
        if (debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);
        const current = useOnboardingStore.getState().data;
        sessionStorage.removeItem(`onboarding_progress_${current.id}`);
        if (current.id && current.status === 'draft') {
            await api.deleteOnboardingSubmission(current.id).catch(err =>
                console.warn('[AddEmployee] Could not delete discarded draft:', err)
            );
        }
        lastSavedDataRef.current = '';
        reset();
    };

    const handleDuplicateResolution = async (resolution: DuplicateResolution) => {
        const current = useOnboardingStore.getState().data;
        const signature = duplicateSignatureRef.current;
        setIsResolvingDuplicate(true);
        try {
            switch (resolution.action) {
                case 'cancel': {
                    await discardCurrentDraft();
                    setIsDuplicateOpen(false);
                    setToast({ message: 'Enrollment cancelled. No draft was saved.', type: 'success' });
                    navigate(user?.role === 'site_manager' ? '/site/dashboard' : '/onboarding', { replace: true });
                    break;
                }
                case 'update': {
                    const targetId = resolution.match.id;
                    if (current.id !== targetId) await discardCurrentDraft();
                    // Don't prompt again about the same person once the existing record is open.
                    markDuplicateResolved(targetId, signature);
                    setIsDuplicateOpen(false);
                    navigate(`/onboarding/add/personal?id=${targetId}`, { replace: true });
                    break;
                }
                case 'rejoin': {
                    const { match } = resolution;
                    const keepId = current.personal.employeeId && current.personal.employeeId !== match.employeeId;
                    setData({
                        ...current,
                        personal: {
                            ...current.personal,
                            employeeId: keepId ? current.personal.employeeId : generateEmployeeId(current.organization?.organizationName),
                            isRejoining: true,
                            rejoinOfSubmissionId: match.id,
                            previousEmployeeId: match.employeeId,
                        },
                    });
                    markDuplicateResolved(current.id, signature);
                    setIsDuplicateOpen(false);
                    setToast({ message: `Re-onboarding ${match.name}${match.employeeId ? ` (previously ${match.employeeId})` : ''}. Continue as a new enrollment.`, type: 'success' });
                    break;
                }
                case 'different_person': {
                    markDuplicateResolved(current.id, signature);
                    setIsDuplicateOpen(false);
                    break;
                }
            }
        } finally {
            setIsResolvingDuplicate(false);
        }
    };

    const duplicateModal = (
        <DuplicateEmployeeModal
            isOpen={isDuplicateOpen}
            matches={duplicateMatches}
            isBusy={isResolvingDuplicate}
            onResolve={handleDuplicateResolution}
        />
    );

    const rejoinBanner = data.personal?.isRejoining ? (
        <div className="mb-4 p-3 rounded-xl bg-sky-50 border border-sky-200 text-sky-900 flex items-start gap-2.5 text-xs">
            <AlertCircle className="w-4 h-4 text-sky-600 shrink-0 mt-0.5" />
            <span>
                <strong>Re-joining employee.</strong> Previously onboarded
                {data.personal.previousEmployeeId ? <> as <strong>{data.personal.previousEmployeeId}</strong></> : null}.
                This enrollment creates a new record linked to the earlier one.
            </span>
        </div>
    ) : null;

    // ── Conditional renders (after all hooks) ──

    if (!hasConsented) {
        return (
            <ConsentGate 
                onAccept={handleAcceptConsent} 
                onDecline={() => navigate('/onboarding')} 
            />
        );
    }


    const onValidated = async () => {
        if (debounceTimeoutRef.current) {
            clearTimeout(debounceTimeoutRef.current);
        }
        await handleSaveDraft();

        const targetStep = navigationTargetRef.current;
        navigationTargetRef.current = null; // Reset after use

        if (targetStep) {
            navigate(`/onboarding/add/${targetStep}`);
        } else {
            if (currentStepIndex < stepKeys.length - 1) {
                let nextStepIndex = currentStepIndex + 1;
                
                if (currentStepKey === 'esi' && stepKeys[nextStepIndex] === 'gmc') {
                    const isGmcApplicable = data.personal.salary != null && data.personal.salary > salaryThreshold;
                    if (!isGmcApplicable) {
                        // User is eligible for ESI, so GMC is not applicable. Skip it.
                        nextStepIndex++;
                    }
                }

                if (nextStepIndex < stepKeys.length) {
                    navigate(`/onboarding/add/${stepKeys[nextStepIndex]}`);
                }
            }
        }
    };

    const handleStepClick = (targetIndex: number) => {
        if (targetIndex <= highestStepReached) {
            navigate(`/onboarding/add/${stepKeys[targetIndex]}`);
        }
    };

    const handleBack = () => {
        if (currentStepIndex > 0) {
            let prevStepIndex = currentStepIndex - 1;

            if (currentStepKey === 'uniform' && stepKeys[prevStepIndex] === 'gmc') {
                const isGmcApplicable = data.personal.salary != null && data.personal.salary > salaryThreshold;
                if (!isGmcApplicable) {
                    // User was not eligible for GMC, so skip it when going back.
                    prevStepIndex--;
                }
            }

            if (prevStepIndex >= 0) {
                navigate(`/onboarding/add/${stepKeys[prevStepIndex]}`);
            } else {
                navigate('/onboarding/pre-upload');
            }

        } else {
            // First step → go back to document upload page
            navigate('/onboarding/pre-upload');
        }
    };
    
    const handleSubmit = async () => {
        setIsSubmitting(true);
        const currentData = useOnboardingStore.getState().data;
        const submissionData = { ...currentData, status: 'pending' as const };
        const isAppOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;

        // Final guard: the main employee's Aadhaar may exist only once. (Family members'
        // Aadhaar is never compared, so the same person can appear as someone's family.)
        // A re-onboarding (re-joining) enrollment is allowed to share Aadhaar.
        if (currentData.personal?.aadhaarNumber && !currentData.personal.isRejoining) {
            const matches = await api.findExistingOnboardings({
                aadhaarNumber: currentData.personal.aadhaarNumber,
                excludeIds: [currentData.id, currentData.personal.rejoinOfSubmissionId],
            });
            const aadhaarClashes = matches.filter(m =>
                m.matchedOn.includes('aadhaar') &&
                // A later re-joining record that links back to this one is the same person.
                m.rejoinOfSubmissionId !== currentData.id
            );
            if (aadhaarClashes.length > 0) {
                duplicateSignatureRef.current = identitySignature(currentData.personal);
                setDuplicateMatches(aadhaarClashes);
                setIsDuplicateOpen(true);
                setToast({ message: 'Employee data already exists with this Aadhaar number. Update the existing record or re-join instead.', type: 'error' });
                setIsSubmitting(false);
                return;
            }
        }

        try {
            const isExistingRecord = !!currentData.id && !currentData.id.startsWith('draft_');
            if (isExistingRecord) {
                await api.updateOnboarding(submissionData);
                setToast({ 
                    message: isAppOnline 
                        ? 'Application updated successfully!' 
                        : 'Application saved offline! It will sync to cloud automatically when network is available.', 
                    type: 'success' 
                });
            } else {
                await api.submitOnboarding(submissionData);
                setToast({ 
                    message: isAppOnline 
                        ? 'Application submitted successfully!' 
                        : 'Application saved offline! It will sync to cloud automatically when network is available.', 
                    type: 'success' 
                });
            }
            
            setTimeout(() => {
                reset();
                if (user?.role === 'site_manager') {
                    navigate('/site/dashboard');
                } else {
                    navigate('/onboarding');
                }
            }, 800);
        } catch (error) {
            console.error('[AddEmployee] Submit error:', error);
            setToast({ message: 'Failed to submit application. Please check details.', type: 'error' });
            setIsSubmitting(false);
        }
    };

    const handleClearForm = () => {
        setIsClearModalOpen(true);
    };

    const handleConfirmClear = () => {
        sessionStorage.removeItem(`onboarding_progress_${data.id}`);
        sessionStorage.removeItem('dpdp_consent');
        if (data.id) localStorage.removeItem(`dpdp_consent_${data.id}`);
        reset();
        setIsClearModalOpen(false);
        navigate('/onboarding/add/personal', { replace: true });
        setToast({ message: 'Form has been cleared.', type: 'success' });
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'Enter') return;

        const target = e.target as HTMLElement;
        if (e.key === 'Enter' && target.tagName !== 'TEXTAREA' && target.tagName !== 'BUTTON') {
            e.preventDefault();
        }
        
        if (e.key === 'Enter' && target.tagName === 'BUTTON') {
            return;
        }

        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && (target.tagName === 'TEXTAREA' || (target as HTMLInputElement).type === 'number')) {
            return;
        }
        
        const form = e.currentTarget;
        const focusable = Array.from(
            form.querySelectorAll('input:not([type="hidden"]):not([readonly]), select, textarea, button')
        ).filter(
            (el: Element) =>
                !(el as HTMLElement).hasAttribute('disabled') &&
                (el as HTMLElement).offsetParent !== null
        ) as HTMLElement[];

        const index = focusable.indexOf(document.activeElement as HTMLElement);
        if (index === -1) return;

        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
        }

        let nextIndex = index;
        if (e.key === 'ArrowUp') {
            nextIndex = index - 1;
        } else { // ArrowDown or Enter
            nextIndex = index + 1;
        }

        if (nextIndex >= 0 && nextIndex < focusable.length) {
            focusable[nextIndex].focus();
        } else if (e.key === 'Enter' && nextIndex >= focusable.length) {
            const nextButton = document.getElementById('save-and-next-button');
            if (nextButton) {
                nextButton.click();
            }
        }
    };

    if (isLoadingData) {
        return (
            <div className="flex justify-center items-center h-full text-muted">
      <MobileTopBar title="ADD EMPLOYEE" parentPath="/onboarding" />
                <Loader2 className="h-8 w-8 animate-spin mr-4" />
                <p>Loading application data...</p>
            </div>
        );
    }
    
    const isReviewStep = stepKeys[currentStepIndex] === 'review';
    
    if (isMobile) {
        return (
            <div className="h-full flex flex-col">
                {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
                {duplicateModal}
                
                <Stepper steps={steps} currentStepIndex={currentStepIndex} onStepClick={handleStepClick} highestStepReached={highestStepReached} isMobileOptimized={true} />
                
                <main className="flex-1 overflow-y-auto p-4" style={{ paddingBottom: "calc(10rem + max(var(--safe-area-inset-bottom, 0px), env(safe-area-inset-bottom, 0px)))" }} onKeyDown={handleKeyDown}>
                    {data.status === 'rejected' && (
                        <div className="mb-4 p-3.5 rounded-xl bg-rose-950/80 border border-rose-500/50 text-rose-200 shadow-md">
                            <div className="flex items-start gap-2.5">
                                <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                                <div>
                                    <h4 className="text-xs font-black text-rose-100 uppercase tracking-wider">
                                        Application Rejected & Changes Requested
                                    </h4>
                                    <p className="text-xs text-rose-200 mt-1 font-medium">
                                        Reason: <strong className="text-white font-bold">{data.rejectionReason || (data as any).rejection_reason || 'Please correct details and re-submit.'}</strong>
                                    </p>
                                    {data.rejectedBy && (
                                        <p className="text-[10px] text-rose-300/80 mt-0.5">
                                            Rejected by {data.rejectedBy}
                                        </p>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}
                    {rejoinBanner}
                     <div className="bg-card p-6 rounded-2xl">
                        <Outlet context={{ onValidated, onSubmit: handleSubmit, isSubmitting, setToast } satisfies OutletContext} />
                    </div>
                </main>

                <footer 
                    className="fixed bottom-0 left-0 right-0 bg-card border-t border-[#123820] z-10 shadow-[0_-4px_20px_rgba(0,0,0,0.5)]"
                    style={{ paddingBottom: 'calc(max(3.25rem, max(var(--safe-area-inset-bottom, 0px), env(safe-area-inset-bottom, 0px))) + 0.5rem)' }}
                >
                    {/* Save status bar */}
                    <div className="flex items-center justify-between px-4 pt-2 pb-1">
                        <DraftSaveIndicator
                            status={saveStatus}
                            lastSavedAt={lastSavedAt}
                            onManualSave={handleSaveDraft}
                        />
                        {saveStatus === 'dirty' && (
                            <button
                                type="button"
                                onClick={handleSaveDraft}
                                className="flex items-center gap-1 text-xs text-accent font-medium"
                            >
                                <Save className="h-3 w-3" />
                                Save draft
                            </button>
                        )}
                        {saveStatus === 'saved' && (
                            <DraftSaveIndicator status="saved" lastSavedAt={lastSavedAt} compact />
                        )}
                    </div>
                    <div className="px-4 pt-1.5 pb-1 flex items-center justify-between gap-2">
                        <Button type="button" onClick={handleBack} variant="secondary">Back</Button>
                        <Button
                            type="button"
                            onClick={() => navigate('/onboarding')}
                            variant="secondary"
                            className="!p-3 !rounded-full"
                            aria-label="Go to Home"
                        >
                            <Home className="h-5 w-5" />
                        </Button>
                        <Button 
                            id="save-and-next-button" 
                            type="submit" 
                            form={`${stepKeys[currentStepIndex]}-form`}
                            isLoading={isReviewStep ? isSubmitting : false}
                            disabled={isReviewStep ? isSubmitting : false}
                        >
                            {isReviewStep ? 'Submit' : 'Next'}
                        </Button>
                    </div>
                </footer>
            </div>
        )
    }

    if (isLoadingData) {
        return <LoadingScreen message="Loading page data..." />;
    }

    return (
        <div className="p-4 md:p-0">
            <div className={`transition-opacity duration-300 ${isSubmitting ? 'opacity-50 pointer-events-none' : ''}`}>
                 {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
                 {duplicateModal}
                 <Modal
                    isOpen={isClearModalOpen}
                    onClose={() => setIsClearModalOpen(false)}
                    onConfirm={handleConfirmClear}
                    title="Confirm Clear Form"
                >
                    Are you sure you want to clear all data entered in this form? This action cannot be undone.
                </Modal>
                <Stepper steps={steps} currentStepIndex={currentStepIndex} onStepClick={handleStepClick} highestStepReached={highestStepReached} isMobileOptimized={isMobile} />
                
                {data.status === 'rejected' && (
                    <div className="mt-6 p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 shadow-sm flex items-start gap-3.5">
                        <div className="p-2 bg-rose-100 rounded-xl text-rose-700 shrink-0">
                            <AlertCircle className="w-5 h-5" />
                        </div>
                        <div className="flex-1">
                            <h4 className="text-sm font-extrabold text-rose-950 flex items-center gap-2">
                                <span>Application Rejected & Changes Requested</span>
                                {data.rejectedBy && (
                                    <span className="text-xs font-normal text-rose-700 bg-rose-100/80 px-2 py-0.5 rounded-md">
                                        by {data.rejectedBy}
                                    </span>
                                )}
                            </h4>
                            <p className="text-xs text-rose-900 mt-1 font-semibold">
                                Rejection Reason: <span className="font-bold text-rose-700">{data.rejectionReason || (data as any).rejection_reason || 'Please correct the highlighted documents and re-submit.'}</span>
                            </p>
                            <p className="text-[11px] text-rose-600 mt-0.5">
                                Please review and update the required section(s), then proceed to the Review step to re-submit.
                            </p>
                        </div>
                    </div>
                )}

                {rejoinBanner && <div className="mt-6">{rejoinBanner}</div>}

                <div className="mt-8 bg-card p-6 sm:p-8 rounded-xl shadow-card" onKeyDown={handleKeyDown}>
                     <Outlet context={{ onValidated, onSubmit: handleSubmit, isSubmitting, setToast } satisfies OutletContext} />
                </div>

                <div className="mt-8 flex justify-between items-center">
                    <Button onClick={handleBack} variant="secondary">
                        Back
                    </Button>
                    <div className="flex flex-wrap gap-4 justify-end items-center">
                        <DraftSaveIndicator
                            status={saveStatus}
                            lastSavedAt={lastSavedAt}
                            onManualSave={handleSaveDraft}
                        />
                        {!isReviewStep && (
                            <Button id="save-and-next-button" type="submit" form={`${stepKeys[currentStepIndex]}-form`}>
                                Save & Next
                            </Button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default AddEmployee;