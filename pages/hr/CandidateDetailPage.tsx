import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { hrmApi } from '../../services/hrm.api';
import { supabase } from '../../services/supabase';
import StageBadge from '../../components/hr/StageBadge';
import LogCallModal from '../../components/hr/LogCallModal';
import { useAuthStore } from '../../store/authStore';
import LogCallPanel from '../../components/hr/LogCallPanel';
import CallHistoryTimeline from '../../components/hr/CallHistoryTimeline';
import ScreeningFormPanel from '../../components/hr/ScreeningFormPanel';
import LettersTab from '../../components/hr/LettersTab';
import ActivityFeed from '../../components/hr/ActivityFeed';
import AtsFeedbackTab from '../../components/hr/AtsFeedbackTab';
import Button from '../../components/ui/Button';
import {
  Phone, User, ArrowLeft, RefreshCw, Briefcase, Calendar, Info, Clock, AlertTriangle, ShieldCheck, Mail,
  FileText, MessageSquare, Activity, ChevronRight, CheckCircle2, Circle, UserCheck, Gauge
} from 'lucide-react';
import toast from 'react-hot-toast';
import { CandidateStage } from '../../types';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import MobileTopBar from '../../components/navigation/MobileTopBar';
import CandidateOnboardingCard from '../../components/hr/onboarding/CandidateOnboardingCard';

// Legal transition states mapping
const LEGAL_TRANSITIONS: Record<CandidateStage, CandidateStage[]> = {
  new: ['contacted'],
  contacted: ['screened', 'rejected'],
  screened: ['interview', 'rejected'],
  interview: ['shortlisted', 'offer', 'rejected'],
  shortlisted: ['offer', 'rejected'],
  offer: ['joined', 'rejected'],
  joined: [],
  rejected: []
};

/** One readable date format for this page, e.g. "09 Dec 2026". */
const formatDisplayDate = (value?: string | null): string => {
  if (!value) return '—';
  const d = new Date(value);
  return isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

const SOURCE_CHANNEL_LABELS: Record<string, string> = {
  naukri: 'Naukri',
  indeed: 'Indeed',
  linkedin: 'LinkedIn',
  whatsapp: 'WhatsApp',
  facebook: 'Facebook',
  instagram: 'Instagram',
  website: 'Website',
  walk_in: 'Walk-in',
  employee_referral: 'Employee referral',
  other: 'Other',
};
const sourceChannelLabel = (channel?: string | null): string =>
  channel ? (SOURCE_CHANNEL_LABELS[channel] || channel.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())) : '';

/** Referrer line: online applicants are not "Employee" referrals unless they came via an employee's link. */
const referrerLabel = (c: any): string => {
  if (c.application_source === 'public_apply') {
    if (c.created_by) return `${c.referrer_name || 'Employee'} (employee referral link)`;
    const channel = sourceChannelLabel(c.source_channel);
    return channel ? `Applied online · via ${channel}` : 'Applied online';
  }
  const role = typeof c.referrer_role === 'string' ? c.referrer_role.trim() : '';
  return `${c.referrer_name || '—'}${role ? ` (${role})` : ''}`;
};

/** Source row: channel when known, else how the record was created. */
const sourceLabel = (c: any): string => {
  const channel = sourceChannelLabel(c.source_channel);
  if (channel) return channel;
  return c.application_source === 'public_apply' ? 'Online application' : 'Employee referral';
};

/** Roles that may override the feedback requirement on manual stage moves (mirrors the server). */
const FEEDBACK_OVERRIDE_ROLES = ['admin', 'super_admin', 'superadmin', 'hr_head', 'hr_manager'];

const CandidateDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isMobile = useMediaQuery('(max-width: 767px)');
  const { user } = useAuthStore();
  const isHrRecruitment = user && ['hr_recruitment', 'developer', 'admin', 'super_admin'].includes(user.role);
  
  const [candidate, setCandidate] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'overview' | 'ats' | 'calls' | 'screening' | 'letters' | 'feed'>('overview');
  
  // Modals / change states
  const [showCallModal, setShowCallModal] = useState<boolean>(false);
  const [targetStage, setTargetStage] = useState<string>('');
  const [stageReason, setStageReason] = useState<string>('');
  const [submittingStage, setSubmittingStage] = useState<boolean>(false);
  const [stageError, setStageError] = useState<string>('');
  const [overrideFeedback, setOverrideFeedback] = useState<boolean>(false);
  const canOverrideFeedback = !!user && FEEDBACK_OVERRIDE_ROLES.includes(String(user.role || '').toLowerCase());
  const [assigningSelf, setAssigningSelf] = useState<boolean>(false);
  const [refreshKey, setRefreshKey] = useState<number>(0);

  const handleSelfAssignCandidate = async () => {
    if (!candidate?.id || !user?.id) return;
    setAssigningSelf(true);
    try {
      await hrmApi.assignHr([candidate.id], user.id);
      toast.success('Candidate successfully assigned to you!');
      setRefreshKey(prev => prev + 1);
    } catch (err: any) {
      console.error(err);
      toast.error(err.message || 'Failed to assign candidate');
    } finally {
      setAssigningSelf(false);
    }
  };

  const fetchCandidate = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const { data, error } = await supabase
        .from('candidate_referrals')
        .select('*')
        .eq('id', id)
        .single();
      
      if (error) throw error;
      setCandidate(data);
    } catch (err: any) {
      console.error(err);
      toast.error('Failed to load candidate details');
      if (!silent) navigate('/hrm/calls/queue');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  // Onboarding actions can change stage / joining date; refresh silently so the
  // onboarding card (which holds the last generated link in state) stays mounted.
  const [onboardingFeedKey, setOnboardingFeedKey] = useState<number>(0);
  const handleOnboardingChanged = () => {
    fetchCandidate(true);
    setOnboardingFeedKey(prev => prev + 1);
  };

  useEffect(() => {
    fetchCandidate();
  }, [id, refreshKey]);

  useEffect(() => {
    const handleCallProcessed = () => {
      console.log('[CandidateDetailPage] Call processed, reloading data...');
      setRefreshKey(prev => prev + 1);
    };
    window.addEventListener('voip:call-processed', handleCallProcessed);
    return () => window.removeEventListener('voip:call-processed', handleCallProcessed);
  }, []);

  const handleStageChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetStage) return;

    if (overrideFeedback && !stageReason.trim()) {
      setStageError('A reason is required to override the feedback requirement.');
      return;
    }

    setSubmittingStage(true);
    setStageError('');
    try {
      await hrmApi.moveStage(id!, targetStage, stageReason, overrideFeedback ? { overrideFeedback: true } : undefined);
      toast.success(`Candidate stage moved to ${targetStage}`);
      setTargetStage('');
      setStageReason('');
      setOverrideFeedback(false);
      setRefreshKey(prev => prev + 1);
    } catch (err: any) {
      console.error(err);
      if (err?.code === 'feedback_required' || err?.code === 'server_required') {
        setStageError(err.message);
      } else {
        toast.error(err.message || 'Failed to update stage');
      }
    } finally {
      setSubmittingStage(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-32 space-y-4">
        <div className="relative">
          <div className="w-12 h-12 border-4 border-accent/20 border-t-accent rounded-full animate-spin" />
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="w-2 h-2 bg-accent rounded-full animate-pulse" />
          </div>
        </div>
        <p className="text-sm font-medium text-muted animate-pulse">Loading candidate profile...</p>
      </div>
    );
  }

  if (!candidate) return null;

  const currentStage: CandidateStage = (candidate.current_stage || 'new') as CandidateStage;
  const allowedNextStages = LEGAL_TRANSITIONS[currentStage] || [];
  const hasNoTransitions = allowedNextStages.length === 0;

  const tabs = [
    { id: 'overview', label: 'Overview', icon: Info },
    { id: 'ats', label: 'ATS & Feedback', icon: Gauge },
    { id: 'calls', label: 'Call Logs', icon: Phone },
    { id: 'screening', label: 'Screening', icon: FileText },
    { id: 'letters', label: 'Letters', icon: Mail },
    { id: 'feed', label: 'Activity', icon: Activity }
  ];

  return (
    <div className={`w-full animate-fade-in min-w-0 ${isMobile ? 'bg-[#041b0f] text-white p-4 pt-3 space-y-6 pb-24 min-h-screen' : 'space-y-8 pb-32'}`}>
      <MobileTopBar title="CANDIDATE DETAIL" parentPath="/hrm/calls/queue" />
      {/* Modern Header - Sticky on Mobile */}
      <div className={`flex flex-col md:flex-row justify-between items-start md:items-center gap-4 md:gap-6 ${isMobile ? '' : ''}`}>
        <div className="flex flex-col gap-1 w-full">
          {/* Back Nav (Desktop Only) */}
          {!isMobile && (
            <button
              onClick={() => navigate('/hrm/calls/queue')}
              className="flex items-center gap-1.5 text-xs hover:text-emerald-400 transition-colors mb-1.5 w-fit group text-muted hover:text-accent"
            >
              <ArrowLeft className="w-3.5 h-3.5 transition-transform group-hover:-translate-x-0.5" />
              <span>Back to Queue</span>
            </button>
          )}

          <div className="min-w-0">
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className={`text-xl md:text-2xl font-bold tracking-tight truncate ${isMobile ? 'text-white' : 'text-primary-text'}`}>
                {candidate.candidate_name}
              </h1>
              <StageBadge stage={currentStage} />
              {candidate.ats_score_pct != null && (
                <span
                  title={Number(candidate.ats_mandatory_missing) > 0 ? `${candidate.ats_mandatory_missing} mandatory requirement(s) missing` : 'ATS score'}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-black uppercase tracking-wider border ${
                    Number(candidate.ats_mandatory_missing) > 0
                      ? (isMobile ? 'bg-red-500/15 text-red-400 border-red-500/30' : 'bg-red-50 text-red-700 border-red-200')
                      : Number(candidate.ats_score_pct) >= 60
                        ? (isMobile ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' : 'bg-emerald-50 text-emerald-700 border-emerald-200')
                        : (isMobile ? 'bg-amber-500/15 text-amber-400 border-amber-500/30' : 'bg-amber-50 text-amber-700 border-amber-200')
                  }`}>
                  <Gauge className="w-3 h-3 shrink-0" />
                  <span>ATS {Number(candidate.ats_score_pct)}%</span>
                </span>
              )}
              {candidate.is_test && (
                <span className={`inline-flex px-2 py-0.5 rounded-md text-[11px] font-black uppercase tracking-wider border ${isMobile ? 'bg-purple-500/15 text-purple-300 border-purple-500/30' : 'bg-purple-50 text-purple-700 border-purple-200'}`}>
                  Test
                </span>
              )}
            </div>
            <p className={`text-sm mt-1 ${isMobile ? 'text-white/50' : 'text-muted'}`}>
              Manage candidate details, calls & pipeline
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 w-full md:w-auto shrink-0">
          {!candidate?.assigned_hr_id && (
            <button
              onClick={handleSelfAssignCandidate}
              disabled={assigningSelf}
              className="btn bg-emerald-600 hover:bg-emerald-500 text-white btn-md gap-2 flex-1 md:flex-none active:scale-95 transition-all shadow-xl shadow-emerald-600/20 cursor-pointer"
              title="Assign this candidate to yourself"
            >
              <UserCheck className="w-4 h-4" />
              <span className="font-semibold text-sm">Assign to Me</span>
            </button>
          )}
          {isHrRecruitment && (
            <button
              onClick={() => {
                window.dispatchEvent(new CustomEvent('voip:dial', {
                  detail: {
                    number: candidate.candidate_mobile,
                    name: candidate.candidate_name
                  }
                }));
              }}
              className={`btn bg-emerald-600 hover:bg-emerald-700 text-white btn-md gap-2 flex-1 md:flex-none active:scale-95 transition-all shadow-xl shadow-emerald-600/20`}
            >
              <Phone className="w-4 h-4" />
              <span className="font-semibold text-sm">Call Candidate</span>
            </button>
          )}
          
          <button
            onClick={() => {
              if (!isMobile) {
                setActiveTab('calls');
                setShowCallModal(prev => !prev);
              } else {
                setShowCallModal(true);
              }
            }}
            className={`btn btn-primary btn-md gap-2 flex-1 md:flex-none active:scale-95 transition-all shadow-xl shadow-accent/20 hover:shadow-accent/40`}
          >
            <Phone className="w-4 h-4" />
            <span className="font-semibold text-sm">Log Call</span>
          </button>
        </div>
      </div>

      {/* Summary + Stage Transition */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Info card */}
        <div className={`lg:col-span-2 ${isMobile ? 'bg-[#182a20] rounded-[24px] border border-[#2a4536] p-5' : 'bg-white rounded-3xl border border-border p-6 md:p-8 shadow-sm'}`}>
          <div className="flex items-center gap-3 mb-6">
            <div className={`w-10 h-10 rounded-2xl flex items-center justify-center ${isMobile ? 'bg-emerald-500/20' : 'bg-accent/5'}`}>
              <User className={`w-5 h-5 ${isMobile ? 'text-emerald-400' : 'text-accent'}`} />
            </div>
            <h2 className={`text-lg font-black uppercase tracking-wider ${isMobile ? 'text-white' : 'text-primary-text'}`}>Candidate Profile</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <InfoRow icon={<Briefcase />} label="Target Role" value={candidate.candidate_role} isMobile={isMobile} />
            <InfoRow icon={<Phone />} label="Mobile" value={candidate.candidate_mobile} isMobile={isMobile} />
            <InfoRow icon={<User />} label="Referrer" value={referrerLabel(candidate)} isMobile={isMobile} />
            <InfoRow icon={<Info />} label="Source" value={sourceLabel(candidate)} isMobile={isMobile} />
            <InfoRow icon={<Calendar />} label="Submitted" value={formatDisplayDate(candidate.created_at)} isMobile={isMobile} />
            <InfoRow
              icon={<UserCheck />}
              label="Assigned HR"
              value={candidate.assigned_hr_id ? (candidate.assigned_hr_id === user?.id ? `${user.name || 'You'} (You)` : 'Assigned') : 'Unassigned'}
              isMobile={isMobile}
              accent={candidate.assigned_hr_id === user?.id}
            />
            {candidate.candidate_email && (
              <InfoRow icon={<Mail />} label="Email" value={candidate.candidate_email} isMobile={isMobile} />
            )}
            {candidate.joining_date && (
              <InfoRow icon={<Calendar />} label="Joining Date" value={formatDisplayDate(candidate.joining_date)} isMobile={isMobile} accent />
            )}
          </div>
        </div>

        {/* Stage Transition Panel */}
        <div className={`${isMobile ? 'bg-[#182a20] rounded-[24px] border border-[#2a4536] p-5' : 'bg-white rounded-3xl border border-border p-6 shadow-sm'}`}>
          <div className="flex items-center gap-3 mb-6">
            <div className={`w-10 h-10 rounded-2xl flex items-center justify-center ${isMobile ? 'bg-blue-500/20' : 'bg-blue-500/10'}`}>
              <Activity className={`w-5 h-5 ${isMobile ? 'text-blue-400' : 'text-blue-600'}`} />
            </div>
            <h3 className={`text-sm font-black uppercase tracking-wider ${isMobile ? 'text-white' : 'text-primary-text'}`}>Stage Transition</h3>
          </div>

          {hasNoTransitions ? (
            <div className={`p-5 rounded-2xl text-center ${isMobile ? 'bg-white/[0.03] border border-[#2a4536]' : 'bg-page border border-border'}`}>
              <ShieldCheck className={`w-8 h-8 mx-auto mb-2 ${isMobile ? 'text-emerald-400' : 'text-emerald-600'}`} />
              <p className={`text-xs font-bold ${isMobile ? 'text-white/50' : 'text-muted'}`}>Terminal stage: {currentStage.toUpperCase()}</p>
            </div>
          ) : (
            <form onSubmit={handleStageChange} className="space-y-4">
              <div>
                <label className={`block text-[11px] font-black uppercase tracking-widest mb-2 ${isMobile ? 'text-white/40' : 'text-muted'}`}>
                  Next Stage
                </label>
                <select
                  value={targetStage}
                  onChange={(e) => { setTargetStage(e.target.value); setStageError(''); setOverrideFeedback(false); }}
                  className={`w-full h-11 px-3 rounded-2xl text-sm outline-none ${isMobile ? 'bg-[#121f17] border border-[#2a4536] text-white' : 'bg-page border border-border text-primary-text'}`}
                  required
                >
                  <option value="">Select next stage...</option>
                  {allowedNextStages.map((stg) => (
                    <option key={stg} value={stg}>
                      {stg.charAt(0).toUpperCase() + stg.slice(1)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={`block text-[11px] font-black uppercase tracking-widest mb-2 ${isMobile ? 'text-white/40' : 'text-muted'}`}>
                  Reason
                </label>
                <textarea
                  value={stageReason}
                  onChange={(e) => { setStageReason(e.target.value); if (stageError && overrideFeedback) setStageError(''); }}
                  rows={2}
                  placeholder="Notes or evaluation results..."
                  className={`w-full p-3 rounded-2xl text-sm outline-none resize-none ${isMobile ? 'bg-[#121f17] border border-[#2a4536] text-white placeholder:text-white/20' : 'bg-page border border-border text-primary-text placeholder:text-muted'}`}
                  required
                />
              </div>

              {stageError && (
                <div className={`flex items-start gap-2 p-3 rounded-2xl text-xs font-semibold ${isMobile ? 'bg-red-500/10 border border-red-500/30 text-red-300' : 'bg-red-50 border border-red-200 text-red-700'}`}>
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{stageError}</span>
                </div>
              )}

              {canOverrideFeedback && ['interview', 'shortlisted', 'offer'].includes(targetStage) && (
                <label className={`flex items-start gap-2 text-xs cursor-pointer ${isMobile ? 'text-white/70' : 'text-muted'}`}>
                  <input
                    type="checkbox"
                    checked={overrideFeedback}
                    onChange={(e) => { setOverrideFeedback(e.target.checked); setStageError(''); }}
                    className="mt-0.5 accent-amber-500"
                  />
                  <span>
                    <span className={`font-bold ${isMobile ? 'text-amber-300' : 'text-amber-700'}`}>Override feedback requirement</span>
                    {' '}— only if the required HR feedback is not recorded as Selected. The reason above is required and is logged.
                  </span>
                </label>
              )}

              <button
                type="submit"
                disabled={submittingStage}
                className="btn btn-primary w-full gap-2 active:scale-95 transition-all"
              >
                {submittingStage ? <RefreshCw className="w-4 h-4 animate-spin" /> : <ArrowLeft className="w-4 h-4 rotate-180" />}
                Transition Stage
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Stage Pipeline Timeline */}
      <StageTimeline candidateId={id!} createdAt={candidate.created_at} currentStage={currentStage} isMobile={isMobile} refreshTrigger={refreshKey + onboardingFeedKey} />

      {/* Offer acceptance & candidate self-onboarding */}
      <CandidateOnboardingCard
        candidateId={id!}
        candidateName={candidate.candidate_name}
        candidateEmail={candidate.candidate_email}
        isMobile={isMobile}
        onChanged={handleOnboardingChanged}
      />

      {/* Tabs */}
      <div className={`p-2 rounded-3xl border ${isMobile ? 'bg-[#182a20] border-[#2a4536]' : 'bg-white border-border shadow-sm'}`}>
        <nav className="flex space-x-2 overflow-x-auto no-scrollbar scroll-smooth snap-x">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                className={`flex items-center gap-1.5 whitespace-nowrap px-4 py-2.5 rounded-2xl text-[11px] font-black uppercase tracking-widest transition-all snap-start ${
                  activeTab === tab.id
                    ? (isMobile ? 'bg-[#00a859] text-white shadow-lg' : 'bg-emerald-500 text-white shadow-lg shadow-emerald-500/20')
                    : (isMobile ? 'text-white/40 hover:text-white' : 'text-muted hover:text-primary-text')
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Tab Content */}
      <div className={`min-h-[300px] ${isMobile ? 'bg-[#182a20] rounded-[24px] border border-[#2a4536] p-5' : 'bg-white rounded-3xl border border-border p-6 md:p-8 shadow-sm'}`}>
        {activeTab === 'overview' && (
          <div className="space-y-8 animate-fade-in">
            {currentStage === 'shortlisted' && (
              <div className={`flex flex-col sm:flex-row justify-between items-start sm:items-center p-5 gap-4 rounded-2xl border transition-all ${isMobile ? 'bg-emerald-500/10 border-emerald-500/20' : 'bg-emerald-50 border-emerald-200 shadow-sm'}`}>
                <div className="flex items-center gap-3">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${isMobile ? 'bg-emerald-500/20' : 'bg-emerald-500/10'}`}>
                    <Mail className={`w-5 h-5 ${isMobile ? 'text-emerald-400' : 'text-emerald-600'}`} />
                  </div>
                  <div>
                    <h4 className={`text-sm font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>Candidate Shortlisted!</h4>
                    <p className={`text-xs mt-0.5 ${isMobile ? 'text-white/60' : 'text-muted'}`}>An Offer Letter draft has been automatically generated. Review and issue it to send to the candidate.</p>
                  </div>
                </div>
                <button
                  onClick={() => setActiveTab('letters')}
                  className={`flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all active:scale-95 whitespace-nowrap ${isMobile ? 'bg-[#006b3f] text-white shadow-md' : 'bg-emerald-500 text-white shadow-lg shadow-emerald-500/15 hover:bg-emerald-600'}`}
                >
                  <span>Open Letters Workspace</span>
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Referral Info */}
            <div>
              <div className="flex items-center gap-3 mb-6">
                <div className={`w-8 h-8 rounded-xl flex items-center justify-center ${isMobile ? 'bg-amber-500/20' : 'bg-amber-50'}`}>
                  <Info className={`w-4 h-4 ${isMobile ? 'text-amber-400' : 'text-amber-600'}`} />
                </div>
                <h3 className={`text-sm font-black uppercase tracking-wider ${isMobile ? 'text-white' : 'text-primary-text'}`}>Referral Information</h3>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-3">
                  <h4 className={`text-xs font-bold uppercase tracking-wider ${isMobile ? 'text-white/60' : 'text-muted'}`}>Referral Origin</h4>
                  <div className={`grid grid-cols-2 gap-2 text-xs ${isMobile ? 'text-white/40' : 'text-muted'}`}>
                    <span className="font-bold">Is Employee?</span>
                    <span className={`font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>{candidate.is_paradigm_employee ? 'Yes' : 'No'}</span>
                    {candidate.employee_id && (
                      <>
                        <span className="font-bold">Employee ID:</span>
                        <span className={`font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>{candidate.employee_id}</span>
                      </>
                    )}
                    {candidate.site_location && (
                      <>
                        <span className="font-bold">Location:</span>
                        <span className={`font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>{candidate.site_location}</span>
                      </>
                    )}
                  </div>
                </div>

                {!candidate.is_paradigm_employee && (
                  <div className="space-y-3">
                    <h4 className={`text-xs font-bold uppercase tracking-wider ${isMobile ? 'text-white/60' : 'text-muted'}`}>Bank / Payment</h4>
                    <div className={`grid grid-cols-2 gap-2 text-xs ${isMobile ? 'text-white/40' : 'text-muted'}`}>
                      <span className="font-bold">Bank:</span>
                      <span className={`font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>{candidate.bank_name || 'N/A'}</span>
                      <span className="font-bold">Account:</span>
                      <span className={`font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>{candidate.account_number || 'N/A'}</span>
                      <span className="font-bold">IFSC:</span>
                      <span className={`font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>{candidate.ifsc_code || 'N/A'}</span>
                      <span className="font-bold">UPI:</span>
                      <span className={`font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>{candidate.upi_id || 'N/A'}</span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Probation details */}
            {(candidate.joining_date || candidate.probation_end_date) && (
              <div className={`pt-6 border-t ${isMobile ? 'border-[#2a4536]' : 'border-border/50'}`}>
                <h4 className={`text-xs font-bold uppercase tracking-wider mb-4 ${isMobile ? 'text-white/60' : 'text-muted'}`}>Recruitment & Probation</h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <MiniCard label="Joining Date" value={formatDisplayDate(candidate.joining_date)} isMobile={isMobile} />
                  <MiniCard label="Probation End" value={formatDisplayDate(candidate.probation_end_date)} isMobile={isMobile} />
                  <MiniCard
                    label="Bonus"
                    value={candidate.bonus_eligible ? 'ELIGIBLE' : 'INELIGIBLE'}
                    isMobile={isMobile}
                    accent={candidate.bonus_eligible}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'calls' && (
          <div className="space-y-4 animate-fade-in">
            {/* Inline Log Call Panel — Web Only */}
            {!isMobile && showCallModal && (
              <LogCallPanel
                candidateId={id!}
                candidateName={candidate.candidate_name}
                onCallLogged={() => setRefreshKey(prev => prev + 1)}
                onClose={() => setShowCallModal(false)}
              />
            )}

            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className={`w-8 h-8 rounded-xl flex items-center justify-center ${isMobile ? 'bg-emerald-500/20' : 'bg-accent/5'}`}>
                  <Phone className={`w-4 h-4 ${isMobile ? 'text-emerald-400' : 'text-accent'}`} />
                </div>
                <h3 className={`text-sm font-black uppercase tracking-wider ${isMobile ? 'text-white' : 'text-primary-text'}`}>Call History</h3>
              </div>
              <button
                onClick={() => {
                  if (!isMobile) {
                    setShowCallModal(prev => !prev);
                  } else {
                    setShowCallModal(true);
                  }
                }}
                className="btn btn-secondary btn-sm gap-2"
              >
                <Phone className="w-3.5 h-3.5" />
                Log Call
              </button>
            </div>
            <CallHistoryTimeline candidateId={id!} refreshTrigger={refreshKey} />
          </div>
        )}

        {activeTab === 'ats' && (
          <AtsFeedbackTab
            candidateId={id!}
            refreshTrigger={refreshKey}
            onChanged={() => fetchCandidate(true)}
          />
        )}

        {activeTab === 'screening' && (
          <ScreeningFormPanel
            candidateId={id!}
            onScreeningSaved={() => setRefreshKey(prev => prev + 1)}
          />
        )}

        {activeTab === 'letters' && (
          <LettersTab
            candidateId={id!}
            candidateName={candidate.candidate_name}
            onLetterActivity={() => setRefreshKey(prev => prev + 1)}
          />
        )}

        {activeTab === 'feed' && (
          <div className="space-y-4 animate-fade-in">
            <div className="flex items-center gap-3 mb-4">
              <div className={`w-8 h-8 rounded-xl flex items-center justify-center ${isMobile ? 'bg-blue-500/20' : 'bg-blue-500/10'}`}>
                <MessageSquare className={`w-4 h-4 ${isMobile ? 'text-blue-400' : 'text-blue-600'}`} />
              </div>
              <h3 className={`text-sm font-black uppercase tracking-wider ${isMobile ? 'text-white' : 'text-primary-text'}`}>Activity Logs</h3>
            </div>
            <ActivityFeed candidateId={id!} refreshTrigger={refreshKey + onboardingFeedKey} />
          </div>
        )}
      </div>

      {/* Log Call Modal — Mobile Only */}
      {isMobile && (
        <LogCallModal
          isOpen={showCallModal}
          onClose={() => setShowCallModal(false)}
          candidateId={id!}
          candidateName={candidate.candidate_name}
          onCallLogged={() => setRefreshKey(prev => prev + 1)}
        />
      )}
    </div>
  );
};

// Info Row helper
const InfoRow: React.FC<{ icon: React.ReactNode; label: string; value: string; isMobile?: boolean; accent?: boolean }> = ({ icon, label, value, isMobile, accent }) => (
  <div className={`flex items-center gap-3 p-3 rounded-2xl transition-all ${isMobile ? 'bg-white/[0.02]' : 'bg-page/40'}`}>
    <div className={`w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0 ${
      accent
        ? (isMobile ? 'bg-emerald-500/20' : 'bg-emerald-50')
        : (isMobile ? 'bg-white/5' : 'bg-slate-50')
    }`}>
      {React.cloneElement(icon as React.ReactElement, {
        className: `w-4 h-4 ${accent ? (isMobile ? 'text-emerald-400' : 'text-emerald-600') : (isMobile ? 'text-white/30' : 'text-muted')}`
      } as any)}
    </div>
    <div className="min-w-0">
      <p className={`text-[11px] font-black uppercase tracking-widest ${isMobile ? 'text-white/40' : 'text-muted'}`}>{label}</p>
      <p className={`text-sm font-bold truncate mt-0.5 ${accent ? (isMobile ? 'text-emerald-400' : 'text-emerald-600') : (isMobile ? 'text-white' : 'text-primary-text')}`}>{value}</p>
    </div>
  </div>
);

// Mini Card helper
const MiniCard: React.FC<{ label: string; value: string; isMobile?: boolean; accent?: boolean }> = ({ label, value, isMobile, accent }) => (
  <div className={`p-4 rounded-2xl border ${isMobile ? 'bg-white/[0.02] border-[#2a4536]' : 'bg-page/40 border-border/50'}`}>
    <p className={`text-[11px] font-black uppercase tracking-widest ${isMobile ? 'text-white/40' : 'text-muted'}`}>{label}</p>
    <p className={`text-sm font-bold mt-1 ${accent ? (isMobile ? 'text-emerald-400' : 'text-emerald-600') : (isMobile ? 'text-white' : 'text-primary-text')}`}>{value}</p>
  </div>
);

// Stage Pipeline Timeline component
const PIPELINE_STAGES = [
  { key: 'new', label: 'New Lead' },
  { key: 'contacted', label: 'Contacted' },
  { key: 'screened', label: 'Screened' },
  { key: 'interview', label: 'Interview' },
  { key: 'shortlisted', label: 'Shortlisted' },
  { key: 'offer', label: 'Offer' },
  { key: 'joined', label: 'Joined' },
];

interface StageHistoryEntry {
  stage: string;
  changed_at: string;
  changed_by: string | null;
  changerName?: string;
  reason?: string;
}

const StageTimeline: React.FC<{
  candidateId: string;
  createdAt: string;
  currentStage: string;
  isMobile?: boolean;
  refreshTrigger: number;
}> = ({ candidateId, createdAt, currentStage, isMobile, refreshTrigger }) => {
  const [history, setHistory] = useState<StageHistoryEntry[]>([]);

  useEffect(() => {
    const fetchHistory = async () => {
      try {
        const { data, error } = await supabase
          .from('hrm_candidate_stages')
          .select('stage, changed_at, changed_by, reason, changer:changed_by(name)')
          .eq('candidate_id', candidateId)
          .order('changed_at', { ascending: true });

        if (error) throw error;

        const mapped = (data || []).map((d: any) => ({
          stage: d.stage,
          changed_at: d.changed_at,
          changed_by: d.changed_by,
          changerName: d.changer?.name || null,
          reason: d.reason,
        }));

        setHistory(mapped);
      } catch (err) {
        console.error('Failed to fetch stage history:', err);
      }
    };
    fetchHistory();
  }, [candidateId, refreshTrigger]);

  // Build a map of stage -> timestamp/changerName from history
  const stageMap: Record<string, { at: string; by: string | null }> = {};
  // 'new' stage always uses the referral creation timestamp
  stageMap['new'] = { at: createdAt, by: null };
  history.forEach((h) => {
    stageMap[h.stage] = { at: h.changed_at, by: h.changerName || null };
  });

  // Find index of current stage in pipeline
  const currentIdx = PIPELINE_STAGES.findIndex((s) => s.key === currentStage);
  // If rejected, mark separately
  const isRejected = currentStage === 'rejected';

  const formatDate = formatDisplayDate;
  const formatTime = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
  };

  return (
    <div className={`overflow-hidden ${isMobile ? 'bg-[#182a20] rounded-[24px] border border-[#2a4536] p-5' : 'bg-white rounded-3xl border border-border p-6 md:p-8 shadow-sm'}`}>
      <div className="flex items-center gap-3 mb-6">
        <div className={`w-10 h-10 rounded-2xl flex items-center justify-center ${isMobile ? 'bg-blue-500/20' : 'bg-blue-500/10'}`}>
          <Clock className={`w-5 h-5 ${isMobile ? 'text-blue-400' : 'text-blue-600'}`} />
        </div>
        <div>
          <h3 className={`text-sm font-black uppercase tracking-wider ${isMobile ? 'text-white' : 'text-primary-text'}`}>Pipeline Timeline</h3>
          <p className={`text-[11px] mt-0.5 ${isMobile ? 'text-white/40' : 'text-muted'}`}>Track when each stage was reached</p>
        </div>
        {isRejected && (
          <span className={`ml-auto px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wider ${isMobile ? 'bg-red-500/15 text-red-400 border border-red-500/20' : 'bg-red-50 text-red-600 border border-red-100'}`}>
            Rejected
          </span>
        )}
      </div>

      {/* Horizontal scrollable pipeline */}
      <div className="overflow-x-auto no-scrollbar pb-2">
        <div className="flex items-start gap-0 min-w-max">
          {PIPELINE_STAGES.map((stage, idx) => {
            const info = stageMap[stage.key];
            const isCompleted = idx < currentIdx || (idx === currentIdx && stage.key === currentStage);
            const isCurrent = idx === currentIdx;
            const isFuture = idx > currentIdx;

            return (
              <React.Fragment key={stage.key}>
                {/* Stage node */}
                <div className="flex flex-col items-center" style={{ minWidth: isMobile ? 90 : 110 }}>
                  {/* Icon */}
                  <div className={`w-9 h-9 rounded-full flex items-center justify-center transition-all ${
                    isCurrent
                      ? (isMobile ? 'bg-emerald-500 text-white shadow-lg shadow-emerald-500/30 ring-4 ring-emerald-500/20' : 'bg-emerald-500 text-white shadow-lg shadow-emerald-500/30 ring-4 ring-emerald-500/10')
                      : isCompleted
                        ? (isMobile ? 'bg-emerald-500/20 text-emerald-400' : 'bg-emerald-50 text-emerald-600')
                        : (isMobile ? 'bg-white/5 text-white/20' : 'bg-slate-50 text-slate-300')
                  }`}>
                    {isCompleted ? (
                      <CheckCircle2 className="w-4.5 h-4.5" />
                    ) : (
                      <Circle className="w-4.5 h-4.5" />
                    )}
                  </div>

                  {/* Stage label */}
                  <p className={`text-[11px] font-black uppercase tracking-widest mt-2 text-center leading-tight ${
                    isCurrent
                      ? (isMobile ? 'text-emerald-400' : 'text-emerald-600')
                      : isCompleted
                        ? (isMobile ? 'text-white/70' : 'text-primary-text')
                        : (isMobile ? 'text-white/20' : 'text-slate-300')
                  }`}>
                    {stage.label}
                  </p>

                  {/* Timestamp + who */}
                  {info ? (
                    <div className="mt-1.5 text-center">
                      <p className={`text-[11px] font-bold ${isMobile ? 'text-white/50' : 'text-muted'}`}>
                        {formatDate(info.at)}
                      </p>
                      <p className={`text-[11px] ${isMobile ? 'text-white/30' : 'text-muted/60'}`}>
                        {formatTime(info.at)}
                      </p>
                      {info.by && (
                        <p className={`text-[11px] font-bold mt-0.5 ${isMobile ? 'text-emerald-400/60' : 'text-emerald-600/60'}`}>
                          by {info.by}
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="mt-1.5">
                      <p className={`text-[11px] ${isMobile ? 'text-white/15' : 'text-slate-200'}`}>—</p>
                    </div>
                  )}
                </div>

                {/* Connector line */}
                {idx < PIPELINE_STAGES.length - 1 && (
                  <div className="flex items-center pt-4 px-0">
                    <div className={`h-[2px] w-6 md:w-10 rounded-full ${
                      idx < currentIdx
                        ? (isMobile ? 'bg-emerald-500/40' : 'bg-emerald-400')
                        : (isMobile ? 'bg-white/10' : 'bg-slate-100')
                    }`} />
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default CandidateDetailPage;
