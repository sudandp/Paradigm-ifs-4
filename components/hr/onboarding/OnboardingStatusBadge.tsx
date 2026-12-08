import React from 'react';

/** Values of candidate_referrals.onboarding_status (CONTRACT §1). */
export type CandidateOnboardingStatus =
  | 'not_sent'
  | 'offer_pending'
  | 'offer_accepted'
  | 'offer_declined'
  | 'invited'
  | 'opened'
  | 'in_progress'
  | 'submitted'
  | 'changes_requested'
  | 'verified'
  | 'joined'
  | 'expired'
  | 'revoked';

export const ONBOARDING_STATUS_LABELS: Record<CandidateOnboardingStatus, string> = {
  not_sent: 'Not Sent',
  offer_pending: 'Offer Pending',
  offer_accepted: 'Offer Accepted',
  offer_declined: 'Offer Declined',
  invited: 'Link Sent',
  opened: 'Link Opened',
  in_progress: 'In Progress',
  submitted: 'Submitted',
  changes_requested: 'Changes Requested',
  verified: 'Verified',
  joined: 'Joined',
  expired: 'Link Expired',
  revoked: 'Link Revoked',
};

export const ONBOARDING_STATUS_ORDER: CandidateOnboardingStatus[] = [
  'not_sent',
  'offer_pending',
  'offer_accepted',
  'offer_declined',
  'invited',
  'opened',
  'in_progress',
  'submitted',
  'changes_requested',
  'verified',
  'joined',
  'expired',
  'revoked',
];

type Tone = 'slate' | 'blue' | 'indigo' | 'amber' | 'emerald' | 'red' | 'purple' | 'orange';

const STATUS_TONE: Record<CandidateOnboardingStatus, Tone> = {
  not_sent: 'slate',
  offer_pending: 'indigo',
  offer_accepted: 'blue',
  offer_declined: 'red',
  invited: 'blue',
  opened: 'blue',
  in_progress: 'amber',
  submitted: 'purple',
  changes_requested: 'orange',
  verified: 'emerald',
  joined: 'emerald',
  expired: 'slate',
  revoked: 'red',
};

const TONE_CLASSES: Record<Tone, { light: string; dark: string }> = {
  slate: { light: 'bg-slate-50 text-slate-700 border-slate-200', dark: 'bg-slate-500/10 text-slate-300 border-slate-500/20' },
  blue: { light: 'bg-blue-50 text-blue-700 border-blue-200', dark: 'bg-blue-500/10 text-blue-400 border-blue-500/20' },
  indigo: { light: 'bg-indigo-50 text-indigo-700 border-indigo-200', dark: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' },
  amber: { light: 'bg-amber-50 text-amber-700 border-amber-200', dark: 'bg-amber-500/10 text-amber-400 border-amber-500/20' },
  emerald: { light: 'bg-emerald-50 text-emerald-700 border-emerald-200', dark: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' },
  red: { light: 'bg-red-50 text-red-600 border-red-200', dark: 'bg-red-500/10 text-red-400 border-red-500/20' },
  purple: { light: 'bg-purple-50 text-purple-700 border-purple-200', dark: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  orange: { light: 'bg-orange-50 text-orange-700 border-orange-200', dark: 'bg-orange-500/10 text-orange-400 border-orange-500/20' },
};

export const normalizeOnboardingStatus = (status?: string | null): CandidateOnboardingStatus => {
  if (status && (ONBOARDING_STATUS_LABELS as Record<string, string>)[status]) {
    return status as CandidateOnboardingStatus;
  }
  return 'not_sent';
};

interface OnboardingStatusBadgeProps {
  status?: string | null;
  isMobile?: boolean;
  className?: string;
  /** Optional suffix, e.g. review round */
  suffix?: string;
}

const OnboardingStatusBadge: React.FC<OnboardingStatusBadgeProps> = ({ status, isMobile, className = '', suffix }) => {
  const normalized = normalizeOnboardingStatus(status);
  const tone = TONE_CLASSES[STATUS_TONE[normalized]];
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider border whitespace-nowrap ${isMobile ? tone.dark : tone.light} ${className}`}
      title={`Onboarding: ${ONBOARDING_STATUS_LABELS[normalized]}`}
    >
      {ONBOARDING_STATUS_LABELS[normalized]}
      {suffix && <span className="opacity-70">{suffix}</span>}
    </span>
  );
};

export default OnboardingStatusBadge;
