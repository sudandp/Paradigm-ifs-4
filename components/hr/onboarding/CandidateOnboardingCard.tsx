import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  ClipboardCheck, Send, RefreshCw, Copy, Ban, Eye, MessageSquareWarning, UserCheck, BadgeCheck,
  CheckCircle2, Circle, XCircle, Mail, AlertTriangle, CalendarCheck, Link2, MinusCircle
} from 'lucide-react';
import { hrmApi } from '../../../services/hrm.api';
import Modal from '../../ui/Modal';
import OnboardingStatusBadge, { CandidateOnboardingStatus, normalizeOnboardingStatus } from './OnboardingStatusBadge';
import RequestChangesModal, { ChangeRequestRow, ONBOARDING_STEP_LABELS, OnboardingStepKey } from './RequestChangesModal';

// ── Types (camelCase, CONTRACT §4) ──
export interface OnboardingInvite {
  id: string;
  purpose: 'offer' | 'onboarding';
  status: string;
  email: string;
  expiresAt?: string | null;
  sentAt?: string | null;
  openedAt?: string | null;
  submittedAt?: string | null;
  resendCount?: number;
  reopenedCount?: number;
}

export interface OnboardingReviewComment {
  id?: string;
  stepKey: string;
  fieldKey?: string | null;
  comment: string;
  reviewRound?: number;
  createdAt?: string;
}

export interface OfferResponse {
  response: 'accepted' | 'declined';
  declineReason?: string | null;
  confirmedJoiningDate?: string | null;
  typedSignatureName?: string | null;
  respondedAt?: string | null;
}

export interface CandidateOnboardingState {
  onboardingStatus: string;
  invites: OnboardingInvite[];
  submissionId: string | null;
  reviewRound: number;
  openComments: OnboardingReviewComment[];
  offerResponse?: OfferResponse | null;
  confirmedJoiningDate?: string | null;
}

interface CandidateOnboardingCardProps {
  candidateId: string;
  candidateName?: string;
  candidateEmail?: string | null;
  isMobile?: boolean;
  /** Called after any mutating action so the parent can refresh stage / feed. */
  onChanged?: () => void;
  refreshTrigger?: number;
}

const ACTIVE_INVITE_STATUSES = ['pending', 'opened', 'changes_requested'];

// Rank of each onboarding status along the happy path; used to decide which timeline steps are complete.
const STATUS_RANK: Record<CandidateOnboardingStatus, number> = {
  not_sent: 0,
  offer_pending: 1,
  offer_accepted: 2,
  offer_declined: 1,
  invited: 3,
  expired: 3,
  revoked: 3,
  opened: 4,
  in_progress: 4,
  submitted: 5,
  changes_requested: 6,
  verified: 7,
  joined: 8,
};

const formatDateTime = (iso?: string | null) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  return `${d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}`;
};

const formatDate = (iso?: string | null) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

const latestBy = (invites: OnboardingInvite[], purpose: 'offer' | 'onboarding') =>
  invites
    .filter(i => i.purpose === purpose)
    .sort((a, b) => new Date(b.sentAt || 0).getTime() - new Date(a.sentAt || 0).getTime())[0];

const isValidEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

type EmailPromptFor = 'offer' | 'onboarding' | null;

const CandidateOnboardingCard: React.FC<CandidateOnboardingCardProps> = ({
  candidateId, candidateName, candidateEmail, isMobile, onChanged, refreshTrigger = 0,
}) => {
  const navigate = useNavigate();
  const [state, setState] = useState<CandidateOnboardingState | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string>('');
  const [busy, setBusy] = useState<string | null>(null);
  const [lastLink, setLastLink] = useState<{ link: string; purpose: 'offer' | 'onboarding'; at: string } | null>(null);

  // Modals
  const [emailPromptFor, setEmailPromptFor] = useState<EmailPromptFor>(null);
  const [emailInput, setEmailInput] = useState<string>('');
  const [overrideOpen, setOverrideOpen] = useState<boolean>(false);
  const [overrideReason, setOverrideReason] = useState<string>('');
  const [overrideEmail, setOverrideEmail] = useState<string | undefined>(undefined);
  const [changesOpen, setChangesOpen] = useState<boolean>(false);
  const [confirmAction, setConfirmAction] = useState<'revoke' | 'verify' | 'joined' | null>(null);
  const [verifyResult, setVerifyResult] = useState<{ employeeUserId: string; employeeId: string } | null>(null);
  const [assignableRoles, setAssignableRoles] = useState<{ id: string; displayName: string }[]>([]);
  const [verifyRoleId, setVerifyRoleId] = useState<string>('');
  const [rolesLoading, setRolesLoading] = useState<boolean>(false);
  // Verify found an existing account for the candidate's email: HR must confirm before it is linked.
  const [existingAccount, setExistingAccount] = useState<{ id: string; name: string | null; maskedEmail: string; roleId: string | null } | null>(null);

  // Load the least-privilege employee role options when the Verify dialog opens.
  useEffect(() => {
    if (confirmAction !== 'verify') return;
    let cancelled = false;
    setRolesLoading(true);
    hrmApi.getAssignableOnboardingRoles(candidateId)
      .then((res) => {
        if (cancelled) return;
        setAssignableRoles(res.roles || []);
        setVerifyRoleId(res.suggestedRoleId || res.roles?.[0]?.id || '');
      })
      .catch((err: any) => {
        if (!cancelled) toast.error(err?.message || 'Could not load employee roles');
      })
      .finally(() => { if (!cancelled) setRolesLoading(false); });
    return () => { cancelled = true; };
  }, [confirmAction, candidateId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await hrmApi.getCandidateOnboarding(candidateId);
      setState({
        onboardingStatus: data?.onboardingStatus || 'not_sent',
        invites: data?.invites || [],
        submissionId: data?.submissionId || null,
        reviewRound: Number(data?.reviewRound || 0),
        openComments: data?.openComments || [],
        offerResponse: data?.offerResponse || null,
        confirmedJoiningDate: data?.confirmedJoiningDate || null,
      });
      setLoadError('');
    } catch (err: any) {
      console.error('[CandidateOnboardingCard] load failed', err);
      setLoadError(err?.message || 'Failed to load onboarding status');
    } finally {
      setLoading(false);
    }
  }, [candidateId]);

  useEffect(() => {
    load();
  }, [load, refreshTrigger]);

  const afterAction = async () => {
    await load();
    onChanged?.();
  };

  const status = normalizeOnboardingStatus(state?.onboardingStatus);
  const rank = STATUS_RANK[status];
  const invites = state?.invites || [];
  const offerInvite = latestBy(invites, 'offer');
  const onboardingInvite = latestBy(invites, 'onboarding');
  const hasActiveOnboardingInvite = !!onboardingInvite && ACTIVE_INVITE_STATUSES.includes(onboardingInvite.status);
  const hasActiveOfferInvite = !!offerInvite && ACTIVE_INVITE_STATUSES.includes(offerInvite.status);
  const reviewRound = Math.max(state?.reviewRound || 0, 1);
  const offerResponse = state?.offerResponse || null;
  const isDeclined = status === 'offer_declined' || offerResponse?.response === 'declined';
  const submissionId = state?.submissionId || null;
  const hasEmail = !!(candidateEmail && candidateEmail.trim());

  // ── Actions ──

  const findIssuedOfferLetterId = async (): Promise<string | undefined> => {
    try {
      const letters = await hrmApi.getLetters({ candidateId });
      const offer = (letters || [])
        .filter((l: any) => (l.letterType || l.letter_type) === 'offer' && l.status === 'issued')
        .sort((a: any, b: any) => new Date(b.issuedAt || b.createdAt || 0).getTime() - new Date(a.issuedAt || a.createdAt || 0).getTime())[0];
      return offer?.id;
    } catch {
      return undefined;
    }
  };

  const doSendOffer = async (email?: string) => {
    setBusy('offer');
    const t = toast.loading('Sending offer link...');
    try {
      const letterId = await findIssuedOfferLetterId();
      const res = await hrmApi.sendOffer(candidateId, { letterId, email });
      if (res?.link) setLastLink({ link: res.link, purpose: 'offer', at: new Date().toISOString() });
      if (res?.emailSent === false) toast.error(`Offer link created, but the email could not be sent. Use Copy link to share it with the candidate.`, { id: t, duration: 7000 });
      else toast.success(`Offer link sent${res?.invite?.email ? ` to ${res.invite.email}` : ''}`, { id: t });
      setEmailPromptFor(null);
      await afterAction();
    } catch (err: any) {
      if (err?.code === 'email_required' || err?.code === 'invalid_email') {
        toast.error(err.message, { id: t });
        setEmailPromptFor('offer');
        return;
      }
      toast.error(err?.message || 'Failed to send offer link', { id: t });
    } finally {
      setBusy(null);
    }
  };

  const doSendOnboarding = async (email?: string, reason?: string) => {
    setBusy('onboarding');
    const t = toast.loading('Sending onboarding link...');
    try {
      const res = await hrmApi.sendOnboardingLink(candidateId, { email, overrideReason: reason });
      if (res?.link) setLastLink({ link: res.link, purpose: 'onboarding', at: new Date().toISOString() });
      if (res?.emailSent === false) toast.error(`Onboarding link created, but the email could not be sent. Use Copy link to share it with the candidate.`, { id: t, duration: 7000 });
      else toast.success(`Onboarding link sent${res?.invite?.email ? ` to ${res.invite.email}` : ''}`, { id: t });
      setEmailPromptFor(null);
      setOverrideOpen(false);
      setOverrideReason('');
      await afterAction();
    } catch (err: any) {
      if (err?.status === 409 && err?.code === 'offer_not_accepted') {
        toast.dismiss(t);
        setEmailPromptFor(null);
        setOverrideEmail(email);
        setOverrideOpen(true);
      } else if (err?.code === 'email_required' || err?.code === 'invalid_email') {
        toast.error(err.message, { id: t });
        setOverrideOpen(false);
        setEmailPromptFor('onboarding');
      } else {
        toast.error(err?.message || 'Failed to send onboarding link', { id: t });
      }
    } finally {
      setBusy(null);
    }
  };

  const handleSendOffer = () => {
    if (!hasEmail) {
      setEmailInput('');
      setEmailPromptFor('offer');
      return;
    }
    doSendOffer();
  };

  const handleSendOnboarding = () => {
    if (!hasEmail) {
      setEmailInput('');
      setEmailPromptFor('onboarding');
      return;
    }
    doSendOnboarding();
  };

  const handleEmailPromptConfirm = () => {
    const email = emailInput.trim();
    if (!isValidEmail(email)) {
      toast.error('Enter a valid email address');
      return;
    }
    if (emailPromptFor === 'offer') doSendOffer(email);
    else if (emailPromptFor === 'onboarding') doSendOnboarding(email);
  };

  const handleOverrideConfirm = () => {
    if (overrideReason.trim().length < 5) {
      toast.error('Please give a reason (at least 5 characters) for skipping offer acceptance');
      return;
    }
    doSendOnboarding(overrideEmail, overrideReason.trim());
  };

  const handleResend = async () => {
    setBusy('resend');
    const t = toast.loading('Resending onboarding link...');
    try {
      const res = await hrmApi.resendOnboardingLink(candidateId, {});
      if (res?.link) setLastLink({ link: res.link, purpose: 'onboarding', at: new Date().toISOString() });
      if (res?.emailSent === false) toast.error('New link created, but the email could not be sent. Use Copy link to share it with the candidate. The previous link no longer works.', { id: t, duration: 7000 });
      else toast.success('A new onboarding link was sent. The previous link no longer works.', { id: t });
      await afterAction();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to resend link', { id: t });
    } finally {
      setBusy(null);
    }
  };

  const handleCopy = async () => {
    if (!lastLink) return;
    try {
      await navigator.clipboard.writeText(lastLink.link);
      toast.success('Link copied to clipboard');
    } catch {
      window.prompt('Copy this link:', lastLink.link);
    }
  };

  const runConfirmedAction = async () => {
    const action = confirmAction;
    if (!action) return;
    setBusy(action);
    const t = toast.loading(
      action === 'revoke' ? 'Revoking link...' : action === 'verify' ? 'Verifying and creating employee...' : 'Marking as joined...'
    );
    try {
      if (action === 'revoke') {
        await hrmApi.revokeOnboardingLink(candidateId);
        setLastLink(null);
        toast.success('Onboarding link revoked', { id: t });
      } else if (action === 'verify') {
        if (!submissionId) throw new Error('No submission to verify');
        if (!verifyRoleId) throw new Error('Select the employee role first');
        let res;
        try {
          res = await hrmApi.verifyOnboarding(submissionId, verifyRoleId);
        } catch (err: any) {
          if (err?.code === 'existing_account' && err?.data?.existingAccount?.id) {
            toast.dismiss(t);
            setConfirmAction(null);
            setExistingAccount(err.data.existingAccount);
            return;
          }
          throw err;
        }
        setVerifyResult({ employeeUserId: res.employeeUserId, employeeId: res.employeeId });
        toast.success(`Verified. Employee ${res.employeeId || ''} created and welcome email sent.`, { id: t, duration: 6000 });
      } else if (action === 'joined') {
        await hrmApi.markCandidateJoined(candidateId);
        toast.success('Candidate marked as joined', { id: t });
      }
      setConfirmAction(null);
      await afterAction();
    } catch (err: any) {
      toast.error(err?.message || 'Action failed', { id: t });
    } finally {
      setBusy(null);
    }
  };

  /** HR confirmed: link the candidate to the existing account found for this email. */
  const handleLinkExistingAccount = async () => {
    if (!existingAccount || !submissionId) return;
    setBusy('link');
    const t = toast.loading('Verifying and linking to the existing account...');
    try {
      const res = await hrmApi.verifyOnboarding(submissionId, verifyRoleId || undefined, existingAccount.id);
      setVerifyResult({ employeeUserId: res.employeeUserId, employeeId: res.employeeId });
      toast.success(`Verified and linked to the existing account. Employee ${res.employeeId || ''}.`, { id: t, duration: 6000 });
      setExistingAccount(null);
      await afterAction();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to link the existing account', { id: t });
    } finally {
      setBusy(null);
    }
  };

  const handleRequestChanges = async (comments: ChangeRequestRow[]) => {
    if (!submissionId) return;
    setBusy('changes');
    const t = toast.loading('Sending change request...');
    try {
      const res = await hrmApi.requestOnboardingChanges(submissionId, comments);
      toast.success(`Change request sent to candidate (round ${res?.reviewRound ?? reviewRound + 1})`, { id: t });
      setChangesOpen(false);
      await afterAction();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to request changes', { id: t });
    } finally {
      setBusy(null);
    }
  };

  // ── Timeline ──

  type StepState = 'done' | 'current' | 'pending' | 'failed' | 'skipped';
  const timeline = useMemo(() => {
    const steps: { key: string; label: string; state: StepState; at?: string | null; note?: string }[] = [];
    const stepState = (stepRank: number): StepState => {
      if (rank > stepRank) return 'done';
      if (rank === stepRank) return 'current';
      return 'pending';
    };

    // Offer sent
    const offerSentState: StepState = offerInvite || rank >= 1 ? (rank === 1 && !isDeclined ? 'current' : 'done') : 'pending';
    steps.push({
      key: 'offer_sent', label: 'Offer Sent',
      state: !offerInvite && rank >= 3 ? 'skipped' : offerSentState,
      at: offerInvite?.sentAt,
      note: !offerInvite && rank >= 3 ? 'Skipped (override)' : undefined,
    });

    // Accepted / declined
    if (isDeclined) {
      steps.push({ key: 'accepted', label: 'Declined', state: 'failed', at: offerResponse?.respondedAt });
    } else {
      const acceptedByResponse = offerResponse?.response === 'accepted';
      steps.push({
        key: 'accepted', label: 'Accepted',
        state: acceptedByResponse ? (rank === 2 ? 'current' : 'done') : (!offerInvite && rank >= 3 ? 'skipped' : stepState(2)),
        at: offerResponse?.respondedAt,
      });
    }

    steps.push({ key: 'link_sent', label: 'Link Sent', state: onboardingInvite ? (rank === 3 ? 'current' : 'done') : 'pending', at: onboardingInvite?.sentAt,
      note: status === 'expired' ? 'Expired' : status === 'revoked' ? 'Revoked' : undefined });
    steps.push({ key: 'opened', label: 'Opened', state: onboardingInvite?.openedAt ? (rank === 4 ? 'current' : 'done') : stepState(4), at: onboardingInvite?.openedAt,
      note: status === 'in_progress' ? 'In progress' : undefined });
    steps.push({ key: 'submitted', label: `Submitted (R${reviewRound})`, state: stepState(5), at: onboardingInvite?.submittedAt });

    const changesState: StepState =
      status === 'changes_requested' ? 'current'
        : (state?.reviewRound || 0) > 1 ? 'done'
          : rank > 6 ? 'skipped' : 'pending';
    steps.push({ key: 'changes', label: 'Changes Requested', state: changesState, note: changesState === 'skipped' ? 'None' : undefined });

    steps.push({ key: 'verified', label: 'Verified', state: rank > 7 ? 'done' : rank === 7 ? 'current' : 'pending' });
    steps.push({ key: 'joined', label: 'Joined', state: rank === 8 ? 'done' : 'pending', at: rank === 8 ? state?.confirmedJoiningDate : undefined });
    return steps;
  }, [rank, status, offerInvite, onboardingInvite, offerResponse, isDeclined, reviewRound, state?.reviewRound, state?.confirmedJoiningDate]);

  // ── Action visibility ──
  const canSendOffer = !isDeclined && ['not_sent', 'offer_pending', 'expired', 'revoked'].includes(status) && !hasActiveOnboardingInvite;
  const canSendOnboarding = !hasActiveOnboardingInvite && ['not_sent', 'offer_pending', 'offer_accepted', 'offer_declined', 'expired', 'revoked'].includes(status);
  const canResend = hasActiveOnboardingInvite || (!!onboardingInvite && status === 'expired');
  const canRevoke = hasActiveOnboardingInvite;
  const canReview = !!submissionId && ['submitted', 'changes_requested', 'verified', 'joined'].includes(status);
  const canRequestChanges = !!submissionId && status === 'submitted';
  const canVerify = !!submissionId && status === 'submitted';
  const canMarkJoined = status === 'verified';

  // ── Styles (mirror CandidateDetailPage card language) ──
  const cardCls = isMobile
    ? 'bg-[#182a20] rounded-[24px] border border-[#2a4536] p-5'
    : 'bg-white rounded-3xl border border-border p-6 md:p-8 shadow-sm';
  const titleCls = `text-sm font-black uppercase tracking-wider ${isMobile ? 'text-white' : 'text-primary-text'}`;
  const mutedCls = isMobile ? 'text-white/50' : 'text-muted';
  const subPanelCls = isMobile ? 'bg-white/[0.03] border border-[#2a4536]' : 'bg-page/40 border border-border/50';
  const btnPrimary = `flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all active:scale-95 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed ${isMobile ? 'bg-[#006b3f] text-white shadow-md' : 'bg-emerald-500 text-white shadow-lg shadow-emerald-500/15 hover:bg-emerald-600'}`;
  const btnSecondary = `flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all active:scale-95 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed ${isMobile ? 'bg-white/5 text-white border border-[#2a4536] hover:bg-white/10' : 'bg-white text-primary-text border border-border hover:bg-page'}`;
  const btnWarn = `flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all active:scale-95 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed ${isMobile ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30' : 'bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100'}`;
  const btnDanger = `flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all active:scale-95 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed ${isMobile ? 'bg-red-500/15 text-red-400 border border-red-500/30' : 'bg-red-50 text-red-600 border border-red-200 hover:bg-red-100'}`;

  const spin = (key: string) => busy === key;

  return (
    <div className={cardCls}>
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3 mb-6">
        <div className={`w-10 h-10 rounded-2xl flex items-center justify-center ${isMobile ? 'bg-emerald-500/20' : 'bg-emerald-500/10'}`}>
          <ClipboardCheck className={`w-5 h-5 ${isMobile ? 'text-emerald-400' : 'text-emerald-600'}`} />
        </div>
        <div className="min-w-0">
          <h3 className={titleCls}>Offer & Onboarding</h3>
          <p className={`text-[10px] mt-0.5 ${isMobile ? 'text-white/40' : 'text-muted'}`}>Candidate self-service offer acceptance and onboarding</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {state && <OnboardingStatusBadge status={status} isMobile={isMobile} suffix={['submitted', 'changes_requested'].includes(status) ? `R${reviewRound}` : undefined} />}
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className={`p-2 rounded-xl transition-colors ${isMobile ? 'hover:bg-white/5 text-white/50' : 'hover:bg-page text-muted'}`}
            aria-label="Refresh onboarding status"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {loading && !state ? (
        <div className="flex items-center justify-center py-10">
          <div className="w-8 h-8 border-4 border-accent/20 border-t-accent rounded-full animate-spin" />
        </div>
      ) : loadError && !state ? (
        <div className={`p-4 rounded-2xl flex items-start gap-3 ${isMobile ? 'bg-red-500/10 border border-red-500/20' : 'bg-red-50 border border-red-100'}`}>
          <AlertTriangle className={`w-4 h-4 mt-0.5 shrink-0 ${isMobile ? 'text-red-400' : 'text-red-600'}`} />
          <div className="min-w-0">
            <p className={`text-xs font-bold ${isMobile ? 'text-red-300' : 'text-red-700'}`}>{loadError}</p>
            <button type="button" onClick={load} className={`mt-2 text-xs font-bold underline ${isMobile ? 'text-red-300' : 'text-red-700'}`}>Retry</button>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Timeline */}
          <div className="overflow-x-auto no-scrollbar pb-2">
            <div className="flex items-start gap-0 min-w-max">
              {timeline.map((step, idx) => {
                const iconCls =
                  step.state === 'current'
                    ? 'bg-emerald-500 text-white shadow-lg shadow-emerald-500/30 ring-4 ' + (isMobile ? 'ring-emerald-500/20' : 'ring-emerald-500/10')
                    : step.state === 'done'
                      ? (isMobile ? 'bg-emerald-500/20 text-emerald-400' : 'bg-emerald-50 text-emerald-600')
                      : step.state === 'failed'
                        ? (isMobile ? 'bg-red-500/20 text-red-400' : 'bg-red-50 text-red-600')
                        : (isMobile ? 'bg-white/5 text-white/20' : 'bg-slate-50 text-slate-300');
                const labelCls =
                  step.state === 'current'
                    ? (isMobile ? 'text-emerald-400' : 'text-emerald-600')
                    : step.state === 'done'
                      ? (isMobile ? 'text-white/70' : 'text-primary-text')
                      : step.state === 'failed'
                        ? (isMobile ? 'text-red-400' : 'text-red-600')
                        : (isMobile ? 'text-white/20' : 'text-slate-300');
                const Icon = step.state === 'failed' ? XCircle : step.state === 'skipped' ? MinusCircle : step.state === 'pending' ? Circle : CheckCircle2;
                const at = step.key === 'joined' ? formatDate(step.at) : formatDateTime(step.at);
                return (
                  <React.Fragment key={step.key}>
                    <div className="flex flex-col items-center" style={{ minWidth: isMobile ? 84 : 100 }}>
                      <div className={`w-9 h-9 rounded-full flex items-center justify-center transition-all ${iconCls}`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <p className={`text-[9px] font-black uppercase tracking-widest mt-2 text-center leading-tight ${labelCls}`}>{step.label}</p>
                      {at ? (
                        <p className={`text-[9px] font-bold mt-1 text-center max-w-[96px] ${mutedCls}`}>{at}</p>
                      ) : step.note ? (
                        <p className={`text-[9px] mt-1 ${isMobile ? 'text-white/30' : 'text-muted/70'}`}>{step.note}</p>
                      ) : (
                        <p className={`text-[9px] mt-1 ${isMobile ? 'text-white/15' : 'text-slate-200'}`}>—</p>
                      )}
                    </div>
                    {idx < timeline.length - 1 && (
                      <div className="flex items-center pt-4">
                        <div className={`h-[2px] w-5 md:w-8 rounded-full ${step.state === 'done' ? (isMobile ? 'bg-emerald-500/40' : 'bg-emerald-400') : (isMobile ? 'bg-white/10' : 'bg-slate-100')}`} />
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          </div>

          {/* Offer response */}
          {offerResponse && (
            <div className={`p-4 rounded-2xl ${isDeclined ? (isMobile ? 'bg-red-500/10 border border-red-500/20' : 'bg-red-50 border border-red-100') : (isMobile ? 'bg-emerald-500/10 border border-emerald-500/20' : 'bg-emerald-50 border border-emerald-200')}`}>
              <div className="flex items-center gap-2">
                {isDeclined
                  ? <XCircle className={`w-4 h-4 ${isMobile ? 'text-red-400' : 'text-red-600'}`} />
                  : <BadgeCheck className={`w-4 h-4 ${isMobile ? 'text-emerald-400' : 'text-emerald-600'}`} />}
                <p className={`text-sm font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>
                  Offer {isDeclined ? 'declined' : 'accepted'}
                  {offerResponse.respondedAt && <span className={`font-medium text-xs ml-1.5 ${mutedCls}`}>on {formatDateTime(offerResponse.respondedAt)}</span>}
                </p>
              </div>
              <div className={`grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3 text-xs ${mutedCls}`}>
                {isDeclined && (
                  <div className="sm:col-span-2">
                    <span className="font-bold">Reason: </span>
                    <span className={isMobile ? 'text-white' : 'text-primary-text'}>{offerResponse.declineReason || 'Not specified'}</span>
                  </div>
                )}
                {!isDeclined && (offerResponse.confirmedJoiningDate || state?.confirmedJoiningDate) && (
                  <div className="flex items-center gap-1.5">
                    <CalendarCheck className="w-3.5 h-3.5" />
                    <span className="font-bold">Confirmed joining: </span>
                    <span className={`font-bold ${isMobile ? 'text-emerald-400' : 'text-emerald-700'}`}>{formatDate(offerResponse.confirmedJoiningDate || state?.confirmedJoiningDate)}</span>
                  </div>
                )}
                {offerResponse.typedSignatureName && (
                  <div>
                    <span className="font-bold">Signed as: </span>
                    <span className={`italic ${isMobile ? 'text-white' : 'text-primary-text'}`}>{offerResponse.typedSignatureName}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Invite details */}
          {(onboardingInvite || offerInvite) && (
            <div className={`grid grid-cols-1 md:grid-cols-2 gap-3`}>
              {[offerInvite, onboardingInvite].filter(Boolean).map((inv) => (
                <div key={inv!.id} className={`p-4 rounded-2xl ${subPanelCls}`}>
                  <div className="flex items-center justify-between gap-2">
                    <p className={`text-[10px] font-black uppercase tracking-widest ${mutedCls}`}>{inv!.purpose === 'offer' ? 'Offer Link' : 'Onboarding Link'}</p>
                    <span className={`px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider ${ACTIVE_INVITE_STATUSES.includes(inv!.status) ? (isMobile ? 'bg-emerald-500/15 text-emerald-400' : 'bg-emerald-50 text-emerald-700') : (isMobile ? 'bg-white/5 text-white/50' : 'bg-slate-100 text-slate-600')}`}>
                      {inv!.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <div className={`mt-2 space-y-1 text-xs ${mutedCls}`}>
                    <div className="flex items-center gap-1.5 min-w-0"><Mail className="w-3.5 h-3.5 shrink-0" /><span className={`truncate font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>{inv!.email}</span></div>
                    {inv!.expiresAt && <div>Expires: <span className="font-bold">{formatDateTime(inv!.expiresAt)}</span></div>}
                    {(inv!.resendCount || 0) > 0 && <div>Resent {inv!.resendCount} time(s)</div>}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Open review comments */}
          {(state?.openComments?.length || 0) > 0 && (
            <div className={`p-4 rounded-2xl ${isMobile ? 'bg-orange-500/10 border border-orange-500/20' : 'bg-orange-50 border border-orange-200'}`}>
              <div className="flex items-center gap-2 mb-2">
                <MessageSquareWarning className={`w-4 h-4 ${isMobile ? 'text-orange-400' : 'text-orange-600'}`} />
                <p className={`text-xs font-black uppercase tracking-wider ${isMobile ? 'text-orange-300' : 'text-orange-700'}`}>Open change requests (round {reviewRound})</p>
              </div>
              <ul className="space-y-1.5">
                {state!.openComments.map((c, i) => (
                  <li key={c.id || i} className={`text-xs ${isMobile ? 'text-white/80' : 'text-primary-text'}`}>
                    <span className="font-bold">{ONBOARDING_STEP_LABELS[c.stepKey as OnboardingStepKey] || c.stepKey}{c.fieldKey ? ` › ${c.fieldKey}` : ''}:</span> {c.comment}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Verify result */}
          {verifyResult && (
            <div className={`p-4 rounded-2xl flex items-start gap-3 ${isMobile ? 'bg-emerald-500/10 border border-emerald-500/20' : 'bg-emerald-50 border border-emerald-200'}`}>
              <UserCheck className={`w-5 h-5 shrink-0 ${isMobile ? 'text-emerald-400' : 'text-emerald-600'}`} />
              <div>
                <p className={`text-sm font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>Employee created</p>
                <p className={`text-xs mt-0.5 ${mutedCls}`}>
                  Employee ID <span className="font-bold">{verifyResult.employeeId || '—'}</span>. Login created and welcome email sent to the candidate.
                </p>
              </div>
            </div>
          )}

          {/* Last link */}
          <div className={`p-4 rounded-2xl flex flex-col sm:flex-row sm:items-center gap-3 ${subPanelCls}`}>
            <Link2 className={`w-4 h-4 shrink-0 hidden sm:block ${mutedCls}`} />
            <div className="min-w-0 flex-1">
              {lastLink ? (
                <>
                  <p className={`text-[10px] font-black uppercase tracking-widest ${mutedCls}`}>Latest {lastLink.purpose} link</p>
                  <p className={`text-xs font-mono truncate mt-0.5 ${isMobile ? 'text-white' : 'text-primary-text'}`} title={lastLink.link}>{lastLink.link}</p>
                </>
              ) : (
                <p className={`text-xs ${mutedCls}`}>
                  Links are only shown once, when they are sent. Use <span className="font-bold">Resend</span> to get a new link to copy (the old link stops working).
                </p>
              )}
            </div>
            <button type="button" onClick={handleCopy} disabled={!lastLink} className={btnSecondary}>
              <Copy className="w-3.5 h-3.5" />
              Copy link
            </button>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap gap-2">
            {canSendOffer && (
              <button type="button" onClick={handleSendOffer} disabled={!!busy} className={hasActiveOfferInvite ? btnSecondary : btnPrimary}>
                {spin('offer') ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                {hasActiveOfferInvite ? 'Re-send offer link' : 'Send offer link'}
              </button>
            )}
            {canSendOnboarding && (
              <button type="button" onClick={handleSendOnboarding} disabled={!!busy} className={status === 'offer_accepted' ? btnPrimary : btnSecondary}>
                {spin('onboarding') ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Send onboarding link
              </button>
            )}
            {canResend && (
              <button type="button" onClick={handleResend} disabled={!!busy} className={btnSecondary}>
                {spin('resend') ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                Resend
              </button>
            )}
            {canReview && (
              <button type="button" onClick={() => navigate(`/onboarding/add/review?id=${submissionId}`)} disabled={!!busy} className={btnSecondary}>
                <Eye className="w-3.5 h-3.5" />
                Review submission
              </button>
            )}
            {canRequestChanges && (
              <button type="button" onClick={() => setChangesOpen(true)} disabled={!!busy} className={btnWarn}>
                <MessageSquareWarning className="w-3.5 h-3.5" />
                Request changes
              </button>
            )}
            {canVerify && (
              <button type="button" onClick={() => setConfirmAction('verify')} disabled={!!busy} className={btnPrimary}>
                {spin('verify') ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <BadgeCheck className="w-3.5 h-3.5" />}
                Verify & create employee
              </button>
            )}
            {canMarkJoined && (
              <button type="button" onClick={() => setConfirmAction('joined')} disabled={!!busy} className={btnPrimary}>
                {spin('joined') ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <UserCheck className="w-3.5 h-3.5" />}
                Mark joined
              </button>
            )}
            {canRevoke && (
              <button type="button" onClick={() => setConfirmAction('revoke')} disabled={!!busy} className={btnDanger}>
                <Ban className="w-3.5 h-3.5" />
                Revoke
              </button>
            )}
          </div>
        </div>
      )}

      {/* Email prompt */}
      <Modal
        isOpen={emailPromptFor !== null}
        onClose={() => setEmailPromptFor(null)}
        onConfirm={handleEmailPromptConfirm}
        title={emailPromptFor === 'offer' ? 'Send Offer Link' : 'Send Onboarding Link'}
        confirmButtonVariant="primary"
        confirmButtonText="Send"
        isConfirming={busy === 'offer' || busy === 'onboarding'}
      >
        <div className="space-y-3">
          <p className="text-xs text-muted">
            {candidateName || 'This candidate'} has no email on file. Enter the email address the secure link and one-time
            code should be sent to.
          </p>
          <input
            type="email"
            autoFocus
            value={emailInput}
            onChange={e => setEmailInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleEmailPromptConfirm(); }}
            placeholder="candidate@example.com"
            className="w-full h-11 px-3 rounded-2xl text-sm outline-none bg-page border border-border text-primary-text placeholder:text-muted"
          />
        </div>
      </Modal>

      {/* Offer-not-accepted override */}
      <Modal
        isOpen={overrideOpen}
        onClose={() => { setOverrideOpen(false); setOverrideReason(''); }}
        onConfirm={handleOverrideConfirm}
        title="Offer Not Accepted Yet"
        confirmButtonVariant="primary"
        confirmButtonText="Override & Send"
        isConfirming={busy === 'onboarding'}
      >
        <div className="space-y-3">
          <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 border border-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-xs text-amber-800">
              The candidate has not accepted the offer online. You can still send the onboarding link, but the reason is
              recorded in the activity log.
            </p>
          </div>
          <label className="block text-[10px] font-black uppercase tracking-widest text-muted">Override reason</label>
          <textarea
            value={overrideReason}
            onChange={e => setOverrideReason(e.target.value)}
            rows={3}
            placeholder="e.g. Candidate accepted the offer in person on the call"
            className="w-full p-3 rounded-2xl text-sm outline-none resize-none bg-page border border-border text-primary-text placeholder:text-muted"
          />
        </div>
      </Modal>

      {/* Confirmations */}
      <Modal
        isOpen={confirmAction !== null}
        onClose={() => setConfirmAction(null)}
        onConfirm={runConfirmedAction}
        title={confirmAction === 'revoke' ? 'Revoke Onboarding Link?' : confirmAction === 'verify' ? 'Verify & Create Employee?' : 'Mark Candidate as Joined?'}
        confirmButtonVariant={confirmAction === 'revoke' ? 'danger' : 'primary'}
        confirmButtonText={confirmAction === 'revoke' ? 'Revoke' : confirmAction === 'verify' ? 'Verify & Create' : 'Mark Joined'}
        isConfirming={!!busy && busy === confirmAction}
      >
        <p className="text-sm text-muted">
          {confirmAction === 'revoke' && 'The candidate will no longer be able to open the current link. Any data already saved is kept. You can send a new link later.'}
          {confirmAction === 'verify' && 'This approves the submission, creates the employee record and login, and emails the candidate a welcome message. This cannot be undone from here.'}
          {confirmAction === 'joined' && 'This marks the candidate as joined and starts the referral bonus / probation clock. The appointment letter is created as a draft for you to review and issue; no extra welcome email is sent.'}
        </p>
        {confirmAction === 'verify' && (
          <div className="mt-4">
            <label className="block text-[10px] font-black uppercase tracking-widest mb-1.5 text-muted">Employee role</label>
            <select
              value={verifyRoleId}
              onChange={e => setVerifyRoleId(e.target.value)}
              disabled={rolesLoading || assignableRoles.length === 0}
              className="w-full h-10 px-3 rounded-xl text-sm outline-none bg-white border border-border text-primary-text"
            >
              {rolesLoading && <option value="">Loading roles...</option>}
              {!rolesLoading && assignableRoles.length === 0 && <option value="">No employee roles configured</option>}
              {assignableRoles.map(r => (
                <option key={r.id} value={r.id}>{r.displayName}</option>
              ))}
            </select>
            <p className="mt-1.5 text-xs text-muted">
              Only basic employee roles can be assigned here. Grant any higher access later from User Management.
            </p>
          </div>
        )}
      </Modal>

      {/* Existing account for the candidate's email — linking needs explicit HR confirmation */}
      <Modal
        isOpen={existingAccount !== null}
        onClose={() => setExistingAccount(null)}
        onConfirm={handleLinkExistingAccount}
        title="Existing Account Found"
        confirmButtonVariant="primary"
        confirmButtonText="Link"
        isConfirming={busy === 'link'}
      >
        {existingAccount && (
          <div className="space-y-3">
            <p className="text-sm text-primary-text">
              An account already exists for this email: <strong>{existingAccount.name || existingAccount.maskedEmail}</strong>
              {' '}({existingAccount.roleId || 'no role'}). Link this candidate to that account?
            </p>
            <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 border border-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <p className="text-xs text-amber-800">
                Account email: {existingAccount.maskedEmail}. Only link if this account belongs to the candidate. If not,
                cancel and correct the candidate's email instead. An existing role is only changed if it is "unverified".
              </p>
            </div>
          </div>
        )}
      </Modal>

      <RequestChangesModal
        isOpen={changesOpen}
        onClose={() => setChangesOpen(false)}
        onSubmit={handleRequestChanges}
        submitting={busy === 'changes'}
      />
    </div>
  );
};

export default CandidateOnboardingCard;
