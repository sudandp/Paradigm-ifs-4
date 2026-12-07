/**
 * Candidate wizard step: read and acknowledge the company policies (CONTRACT §7).
 * Each tick is recorded immediately via `POST /onboarding/:token/acknowledge`; once recorded
 * it cannot be un-ticked (the acknowledgement is an audit record).
 */
import React, { useState } from 'react';
import { BookOpen, CheckCircle2, ChevronDown, ChevronUp, Loader2 } from 'lucide-react';
import CorrectionsBanner from '../../onboarding/CorrectionsBanner';
import { CANDIDATE_POLICIES, type CandidatePolicy } from '../candidatePolicies';
import { candidateApi, friendlyError } from './candidateApi';

interface PoliciesStepProps {
    token: string;
    session: string;
    acknowledged: Set<string>;
    onAcknowledged: (policyKey: string) => void;
    /** Shared error handler (session expiry / dead link). Returns true if it handled the error. */
    onApiError: (err: unknown) => boolean;
    showIncomplete: boolean;
}

const PolicyCard: React.FC<{
    policy: CandidatePolicy;
    done: boolean;
    saving: boolean;
    error?: string;
    onAgree: () => void;
}> = ({ policy, done, saving, error, onAgree }) => {
    const [open, setOpen] = useState(!done);
    const inputId = `policy-${policy.key}`;
    return (
        <div className={`rounded-xl border p-4 md:p-5 transition-colors ${done ? 'border-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/20' : 'border-border bg-card'}`}>
            <div className="flex items-start gap-3">
                <div className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${done ? 'bg-emerald-100 text-emerald-700' : 'bg-accent-light text-accent'}`}>
                    {done ? <CheckCircle2 className="h-5 w-5" /> : <BookOpen className="h-5 w-5" />}
                </div>
                <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                        <h3 className="font-bold text-primary-text">{policy.title}</h3>
                        <button
                            type="button"
                            onClick={() => setOpen(o => !o)}
                            className="text-xs font-semibold text-accent inline-flex items-center gap-1 shrink-0"
                            aria-expanded={open}
                        >
                            {open ? 'Hide' : 'Read'} {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                        </button>
                    </div>
                    <p className="text-sm text-muted mt-1">{policy.summary}</p>
                    {open && (
                        <ul className="mt-3 text-sm text-primary-text list-disc pl-5 space-y-1">
                            {policy.points.map(p => <li key={p}>{p}</li>)}
                        </ul>
                    )}
                    <label htmlFor={inputId} className={`mt-4 flex items-center gap-3 ${done ? 'cursor-default' : 'cursor-pointer'}`}>
                        <input
                            id={inputId}
                            name={policy.key}
                            type="checkbox"
                            checked={done}
                            disabled={done || saving}
                            onChange={e => e.target.checked && onAgree()}
                            className="h-5 w-5 rounded border-gray-300 text-accent focus:ring-accent"
                        />
                        <span className="text-sm font-medium text-primary-text">
                            {done ? 'Acknowledged — I have read and agree' : 'I have read and agree'}
                        </span>
                        {saving && <Loader2 className="h-4 w-4 animate-spin text-muted" />}
                    </label>
                    {error && <p role="alert" className="mt-2 text-sm text-rose-600">{error}</p>}
                </div>
            </div>
        </div>
    );
};

const PoliciesStep: React.FC<PoliciesStepProps> = ({ token, session, acknowledged, onAcknowledged, onApiError, showIncomplete }) => {
    const [saving, setSaving] = useState<Record<string, boolean>>({});
    const [errors, setErrors] = useState<Record<string, string>>({});

    const agree = async (policy: CandidatePolicy) => {
        setSaving(s => ({ ...s, [policy.key]: true }));
        setErrors(e => ({ ...e, [policy.key]: '' }));
        try {
            await candidateApi.acknowledgePolicy(token, session, policy.key, policy.version);
            onAcknowledged(policy.key);
        } catch (err) {
            if (onApiError(err)) return;
            setErrors(e => ({ ...e, [policy.key]: friendlyError(err, 'Could not record your acknowledgement. Please try again.') }));
        } finally {
            setSaving(s => ({ ...s, [policy.key]: false }));
        }
    };

    const remaining = CANDIDATE_POLICIES.filter(p => !acknowledged.has(p.key)).length;

    return (
        <div id="policies-form">
            <div className="mb-6">
                <h2 className="text-xl font-bold text-primary-text">Company Policies</h2>
                <p className="text-sm text-muted mt-1">
                    Please read each policy and confirm that you agree. These acknowledgements become part of your employee record.
                </p>
            </div>
            {/* Comments HR raised against the "policies" section (route step "review" maps to it). */}
            <CorrectionsBanner step="review" />
            <div className="space-y-4">
                {CANDIDATE_POLICIES.map(policy => (
                    <PolicyCard
                        key={policy.key}
                        policy={policy}
                        done={acknowledged.has(policy.key)}
                        saving={!!saving[policy.key]}
                        error={errors[policy.key]}
                        onAgree={() => agree(policy)}
                    />
                ))}
            </div>
            {remaining > 0 && showIncomplete && (
                <p role="alert" className="mt-4 text-sm text-rose-600">
                    Please acknowledge all {CANDIDATE_POLICIES.length} policies to continue ({remaining} remaining).
                </p>
            )}
        </div>
    );
};

export default PoliciesStep;
