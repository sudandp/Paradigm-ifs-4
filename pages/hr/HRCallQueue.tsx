import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { hrmApi } from '../../services/hrm.api';
import { supabase } from '../../services/supabase';
import { useAuthStore } from '../../store/authStore';
import StageBadge from '../../components/hr/StageBadge';
import Button from '../../components/ui/Button';
import {
  Phone, Users, UserPlus, Search, RefreshCw, AlertTriangle, CheckSquare, Square, UserCheck, Calendar, Clock,
  Target, TrendingUp, ChevronRight, Flame, Zap, UserX, Sparkles, MapPin, Send, X, Gauge, Briefcase, Trash2
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import MobileTopBar from '../../components/navigation/MobileTopBar';
import OnboardingStatusBadge, {
  ONBOARDING_STATUS_LABELS, ONBOARDING_STATUS_ORDER, normalizeOnboardingStatus
} from '../../components/hr/onboarding/OnboardingStatusBadge';

// Stages at which HR can send the candidate a self-onboarding link from the queue
const ONBOARDING_SENDABLE_STAGES = ['shortlisted', 'offer'];
// Onboarding statuses where a link is already live / the flow is past link-sending
const ONBOARDING_LINK_ACTIVE_STATUSES = ['invited', 'opened', 'in_progress', 'submitted', 'changes_requested', 'verified', 'joined'];

interface Candidate {
  id: string;
  candidateName: string;
  candidateMobile: string;
  candidateRole: string;
  currentStage: string;
  onboardingStatus?: string | null;
  candidateEmail?: string | null;
  atsScorePct?: number | string | null;
  atsMandatoryMissing?: number | null;
  isTest?: boolean;
  referrerName: string;
  createdAt: string;
  siteLocation?: string;
  locationCluster?: 'Bangalore' | 'Hyderabad';
  assignedHrId?: string;
  assignedHr?: { id?: string; name: string; roleId?: string; role_id?: string; reporting_manager_id?: string };
  assignedAt?: string;
  reportingManager?: { id: string; name: string; role_id?: string; roleId?: string } | null;
  slaDetails?: {
    isOverdue: boolean;
    overdueDays: number;
    overdueHours: number;
    remainingHours: number;
    responsibleName: string;
    responsibleRoleId?: string;
    reportingManagerName?: string;
    reportingManagerId?: string;
    statusText: string;
  };
  latestFollowup?: {
    stage: string;
    changedAt: string;
    changedBy?: string;
    changedByRole?: string;
    reason?: string;
  } | null;
  isOverdue: boolean;
  lastCall?: {
    outcome: string;
    calledAt: string;
    calledBy?: string;
    nextCallAt?: string;
  } | null;
}

interface HRUser {
  id: string;
  name: string;
  role_id: string;
}

const CandidateRow = React.memo<{
  cand: Candidate;
  isSelected: boolean;
  isMobile: boolean;
  currentUserId?: string;
  onSelect: (id: string) => void;
  onNavigate: (id: string) => void;
  onSelfAssign?: (id: string) => void;
  onSendOnboarding?: (cand: Candidate) => void;
  sendingOnboarding?: boolean;
}>(({ cand, isSelected, isMobile, currentUserId, onSelect, onNavigate, onSelfAssign, onSendOnboarding, sendingOnboarding }) => {
  const createdDate = useMemo(() => {
    return cand.createdAt
      ? new Date(cand.createdAt).toLocaleDateString('en-IN', {
          day: '2-digit',
          month: 'short'
        })
      : '';
  }, [cand.createdAt]);

  const assignedDateFormatted = useMemo(() => {
    if (cand.assignedAt) {
      return new Date(cand.assignedAt).toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      });
    }
    if (cand.assignedHr?.name && cand.createdAt) {
      return new Date(cand.createdAt).toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      });
    }
    return null;
  }, [cand.assignedAt, cand.assignedHr?.name, cand.createdAt]);

  const isAssignedToCurrentUser = Boolean(
    (cand.assignedHrId && currentUserId && cand.assignedHrId === currentUserId) ||
    (cand.assignedHr?.id && currentUserId && cand.assignedHr.id === currentUserId)
  );

  return (
    <tr
      onClick={() => onNavigate(cand.id)}
      className={`cursor-pointer transition-colors group ${
        isMobile
          ? (isSelected ? 'bg-[#44D62C]/10' : 'hover:bg-[#041b0f]/60')
          : (isSelected ? 'bg-emerald-50/30' : 'hover:bg-accent/[0.02]')
      }`}
    >
      <td className="py-5 px-4 md:px-5" onClick={(e) => e.stopPropagation()}>
        <button onClick={() => onSelect(cand.id)} className="p-1 rounded-lg">
          {isSelected ? (
            <CheckSquare className={`w-4 h-4 ${isMobile ? 'text-emerald-400' : 'text-emerald-600'}`} />
          ) : (
            <Square className={`w-4 h-4 ${isMobile ? 'text-white/30' : 'text-muted'}`} />
          )}
        </button>
      </td>
      <td className="py-5 px-4 md:px-5">
        <div className={`font-black leading-tight transition-colors ${isMobile ? 'text-white group-hover:text-emerald-400' : 'text-primary-text group-hover:text-accent'}`}>
          {cand.candidateName}
        </div>
        <div className={`text-[11px] font-bold mt-1.5 uppercase tracking-wider ${isMobile ? 'text-white/30' : 'text-muted'}`}>
          {cand.candidateRole} · {cand.candidateMobile}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-black uppercase tracking-wider ${
            cand.locationCluster === 'Hyderabad'
              ? (isMobile ? 'bg-sky-500/15 text-sky-400 border border-sky-500/30' : 'bg-sky-50 text-sky-700 border border-sky-200')
              : (isMobile ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30' : 'bg-emerald-50 text-emerald-700 border border-emerald-200')
          }`}>
            <MapPin className="w-2.5 h-2.5 shrink-0" />
            <span>{cand.locationCluster || 'Bangalore'}</span>
          </span>
          {cand.atsScorePct != null && (
            <span
              title={cand.atsMandatoryMissing ? `${cand.atsMandatoryMissing} mandatory requirement(s) missing` : 'ATS score'}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-black uppercase tracking-wider border ${
                cand.atsMandatoryMissing
                  ? 'bg-red-50 text-red-700 border-red-200'
                  : Number(cand.atsScorePct) >= 60 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'
              }`}>
              <Gauge className="w-2.5 h-2.5 shrink-0" />
              <span>ATS {Number(cand.atsScorePct)}%</span>
            </span>
          )}
          {cand.isTest && (
            <span className="inline-flex px-2 py-0.5 rounded-md text-[11px] font-black uppercase tracking-wider bg-purple-50 text-purple-700 border border-purple-200">Test</span>
          )}
        </div>
        {isMobile && cand.assignedHr?.name ? (
          <div className="mt-1.5 flex items-center gap-1.5 text-[11px] font-bold text-emerald-400">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
            <span>{cand.assignedHr.name}</span>
            {isAssignedToCurrentUser && (
              <span className="px-1.5 py-0.5 text-[11px] bg-blue-500/20 text-blue-300 rounded font-black uppercase">You</span>
            )}
            {assignedDateFormatted && (
              <span className="text-[11px] text-white/40 font-normal">({assignedDateFormatted})</span>
            )}
          </div>
        ) : isMobile && !cand.assignedHr?.name && (
          <div className="mt-2 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => onSelfAssign?.(cand.id)}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white text-[11px] font-black uppercase tracking-wider shadow-sm transition-all cursor-pointer"
            >
              <UserCheck className="w-3 h-3" />
              <span>Assign to Me</span>
            </button>
            <span className="text-[11px] text-amber-400/80 font-bold uppercase tracking-wider">Unassigned</span>
          </div>
        )}
        {isMobile && cand.isOverdue && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] font-bold text-red-400 bg-red-500/10 px-2 py-0.5 rounded-md border border-red-500/20 w-fit">
            <AlertTriangle className="w-3 h-3 text-red-400 shrink-0" />
            <span>SLA Overdue ({cand.slaDetails?.statusText || '48h+'})</span>
            {cand.slaDetails?.reportingManagerName && (
              <span className="text-[11px] text-amber-300/80 font-medium">· Esc: {cand.slaDetails.reportingManagerName}</span>
            )}
          </div>
        )}
      </td>
      <td className="py-5 px-4 md:px-5 hidden md:table-cell">
        <div className={`text-[11px] font-bold ${isMobile ? 'text-white/60' : 'text-primary-text'}`}>{cand.referrerName}</div>
        <div className={`flex items-center gap-1.5 text-[11px] font-semibold mt-1 ${isMobile ? 'text-white/30' : 'text-muted'}`}>
          <Calendar className="w-3 h-3" />
          {createdDate}
        </div>
      </td>
      <td className="py-5 px-4 md:px-5 hidden md:table-cell" onClick={(e) => e.stopPropagation()}>
        {cand.assignedHr?.name ? (
          <div className="space-y-1">
            <div className={`text-[12px] font-black tracking-tight leading-tight flex items-center gap-1.5 ${isMobile ? 'text-white' : 'text-primary-text'}`}>
              <span>{cand.assignedHr.name}</span>
              {isAssignedToCurrentUser && (
                <span className="px-1.5 py-0.5 rounded text-[11px] font-black bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 uppercase tracking-wider">
                  You
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold uppercase tracking-wider ${
                isMobile 
                  ? 'bg-[#44D62C]/15 text-[#44D62C] border border-[#44D62C]/30' 
                  : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
              }`}>
                {(cand.assignedHr.roleId || cand.assignedHr.role_id || 'recruiter').replace(/_/g, ' ')}
              </span>
            </div>
            <div className={`flex items-center gap-1.5 text-[11px] font-medium ${isMobile ? 'text-white/40' : 'text-muted'}`}>
              <Calendar className="w-3 h-3 text-emerald-500/70 shrink-0" />
              <span>{assignedDateFormatted || createdDate}</span>
            </div>
          </div>
        ) : (
          <div className="space-y-1.5 min-w-[125px]">
            <button
              type="button"
              onClick={() => onSelfAssign?.(cand.id)}
              className="whitespace-nowrap inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#006B3F] hover:bg-[#005632] active:scale-95 text-white text-[11px] font-bold shadow-2xs transition-all cursor-pointer"
              title="Assign this candidate to yourself"
            >
              <UserCheck className="w-3.5 h-3.5 shrink-0" />
              <span>Assign to Me</span>
            </button>
            <div className="text-[11px] flex items-center gap-1 text-amber-600 font-medium whitespace-nowrap">
              <UserX className="w-3 h-3 shrink-0" />
              <span>Unassigned</span>
            </div>
          </div>
        )}
      </td>
      <td className="py-5 px-4 md:px-5">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <StageBadge stage={cand.currentStage as any} />
            <OnboardingStatusBadge status={cand.onboardingStatus} isMobile={isMobile} />
          </div>
          {ONBOARDING_SENDABLE_STAGES.includes(cand.currentStage) &&
            !ONBOARDING_LINK_ACTIVE_STATUSES.includes(normalizeOnboardingStatus(cand.onboardingStatus)) && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onSendOnboarding?.(cand); }}
              disabled={sendingOnboarding}
              className={`whitespace-nowrap inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all active:scale-95 cursor-pointer disabled:opacity-50 ${
                isMobile ? 'bg-[#006b3f] text-white shadow-md' : 'bg-emerald-500 hover:bg-emerald-600 text-white shadow-sm'
              }`}
              title="Email the candidate a secure self-onboarding link"
            >
              {sendingOnboarding ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
              <span>Send onboarding link</span>
            </button>
          )}

          {cand.latestFollowup ? (
            <div className="space-y-0.5">
              <div className={`text-[11px] font-bold flex items-center gap-1.5 ${isMobile ? 'text-white' : 'text-slate-900'}`}>
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"></span>
                <span className="truncate">{cand.latestFollowup.changedBy || cand.assignedHr?.name || 'Recruiter'}</span>
              </div>
              {cand.latestFollowup.reason && (
                <div className={`text-[11px] italic line-clamp-1 max-w-[150px] ${isMobile ? 'text-white/50' : 'text-slate-500'}`} title={cand.latestFollowup.reason}>
                  "{cand.latestFollowup.reason}"
                </div>
              )}
              <div className={`text-[11px] font-medium ${isMobile ? 'text-white/30' : 'text-muted'}`}>
                {new Date(cand.latestFollowup.changedAt).toLocaleDateString('en-IN', {
                  day: '2-digit',
                  month: 'short'
                })}
              </div>
            </div>
          ) : cand.assignedHr?.name ? (
            <div className={`text-[11px] flex items-center gap-1 font-medium ${isMobile ? 'text-white/40' : 'text-muted'}`}>
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400 shrink-0"></span>
              <span className="truncate">{cand.assignedHr.name}</span>
            </div>
          ) : (
            <div className={`text-[11px] font-semibold ${isMobile ? 'text-amber-400/70' : 'text-amber-600'}`}>
              Needs assignment
            </div>
          )}
        </div>
      </td>
      <td className="py-5 px-4 md:px-5 hidden lg:table-cell">
        {cand.lastCall ? (
          <div className="space-y-1">
            <span className={`px-2.5 py-1 rounded-lg text-[11px] font-black uppercase tracking-tighter shadow-sm inline-block ${
              isMobile ? 'bg-white/5 text-white/70' : 'bg-slate-100 text-slate-800'
            }`}>
              {cand.lastCall.outcome.replace(/_/g, ' ')}
            </span>
            {cand.lastCall.calledBy && (
              <div className={`text-[11px] font-bold ${isMobile ? 'text-white/60' : 'text-primary-text'}`}>
                by {cand.lastCall.calledBy}
              </div>
            )}
            <div className={`text-[11px] font-medium ${isMobile ? 'text-white/20' : 'text-muted'}`}>
              {new Date(cand.lastCall.calledAt).toLocaleDateString('en-IN', {
                day: '2-digit',
                month: 'short',
                year: 'numeric'
              })}
            </div>
          </div>
        ) : (
          <span className={`text-xs ${isMobile ? 'text-white/20' : 'text-muted'}`}>No contact yet</span>
        )}
      </td>
      <td className="py-5 px-4 md:px-5 hidden lg:table-cell">
        {cand.isOverdue ? (
          <div className="space-y-1.5">
            <span className={`inline-flex items-center gap-1.5 text-[11px] font-black px-2.5 py-1 rounded-xl w-fit ${
              isMobile 
                ? 'bg-red-500/15 text-red-400 border border-red-500/30' 
                : 'bg-red-50 text-red-600 border border-red-200 shadow-sm'
            }`}>
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-500" />
              <span>SLA OVERDUE</span>
            </span>
            <div className="space-y-0.5">
              <div className={`text-[11px] font-black leading-tight flex items-center gap-1 ${isMobile ? 'text-white' : 'text-slate-900'}`}>
                <span className="text-[11px] font-semibold text-red-500">Responsible:</span>
                <span className="truncate">{cand.slaDetails?.responsibleName || cand.assignedHr?.name || 'Unassigned'}</span>
              </div>
              <div className="flex items-center gap-1 text-[11px] font-semibold text-red-500/90">
                <Clock className="w-3 h-3 shrink-0" />
                <span>{cand.slaDetails?.statusText || '48h+ Inactive'}</span>
              </div>
              {(cand.slaDetails?.reportingManagerName || cand.reportingManager?.name) && (
                <div className={`text-[11px] font-medium leading-tight flex items-center gap-1 ${isMobile ? 'text-amber-400/90' : 'text-amber-700'}`}>
                  <span className="font-bold">Escalated:</span>
                  <span className="truncate">{cand.slaDetails?.reportingManagerName || cand.reportingManager?.name}</span>
                </div>
              )}
            </div>
          </div>
        ) : cand.lastCall?.nextCallAt ? (
          <div className="space-y-1">
            <span className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-lg ${
              isMobile ? 'bg-white/10 text-white/80' : 'bg-slate-100 text-slate-700'
            }`}>
              <Calendar className="w-3 h-3 text-emerald-500" />
              <span>Next Call</span>
            </span>
            <div className={`text-[11px] font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>
              {new Date(cand.lastCall.nextCallAt).toLocaleDateString('en-IN', {
                day: '2-digit',
                month: 'short'
              })}
            </div>
            <div className={`text-[11px] ${isMobile ? 'text-white/40' : 'text-muted'}`}>
              {cand.slaDetails?.responsibleName || cand.assignedHr?.name || 'Assigned HR'}
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            <span className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-lg ${
              isMobile ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/20' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
            }`}>
              <Clock className="w-3 h-3 text-emerald-600" />
              <span>{cand.slaDetails?.statusText || 'Within SLA'}</span>
            </span>
            <div className={`text-[11px] font-medium truncate max-w-[140px] ${isMobile ? 'text-white/50' : 'text-muted'}`}>
              {cand.slaDetails?.responsibleName || cand.assignedHr?.name || 'Pending contact'}
            </div>
          </div>
        )}
      </td>
      <td className="py-5 px-4 md:px-5" onClick={(e) => e.stopPropagation()}>
        <div className={`w-8 h-8 rounded-full flex items-center justify-center transition-all ${isMobile ? 'bg-white/5 group-hover:bg-emerald-500 group-hover:text-white text-white/30' : 'bg-page group-hover:bg-accent group-hover:text-white text-muted'}`}>
          <ChevronRight className="w-4 h-4" />
        </div>
      </td>
    </tr>
  );
});
CandidateRow.displayName = 'CandidateRow';

const HRCallQueue: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const isMobile = useMediaQuery('(max-width: 767px)');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [hrUsers, setHrUsers] = useState<HRUser[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [filterType, setFilterType] = useState<'all' | 'mine' | 'unassigned' | 'overdue' | 'today'>('all');
  const [locationFilter, setLocationFilter] = useState<'all' | 'Bangalore' | 'Hyderabad'>('all');
  const [onboardingFilter, setOnboardingFilter] = useState<string>('all');

  // Onboarding link sending
  const [sendingOnboardingId, setSendingOnboardingId] = useState<string | null>(null);
  const [bulkSending, setBulkSending] = useState<boolean>(false);
  const [bulkResult, setBulkResult] = useState<{ sent: string[]; skipped: { id: string; reason: string }[] } | null>(null);
  
  // Bulk selection state
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [assigneeId, setAssigneeId] = useState<string>('');
  const [assigning, setAssigning] = useState<boolean>(false);
  const [autoAssigning, setAutoAssigning] = useState<boolean>(false);
  const [deleting, setDeleting] = useState<boolean>(false);
  const isAdmin = ['admin', 'super_admin', 'superadmin'].includes(String(user?.roleId || user?.role || '').toLowerCase());

  const handleBulkDelete = async () => {
    if (!isAdmin || selectedIds.length === 0) return;
    const names = candidates.filter((c) => selectedIds.includes(c.id)).map((c) => c.candidateName).slice(0, 5);
    const more = selectedIds.length > names.length ? ` and ${selectedIds.length - names.length} more` : '';
    if (!window.confirm(
      `Permanently delete ${selectedIds.length} candidate record${selectedIds.length === 1 ? '' : 's'}?\n\n` +
      `${names.join(', ')}${more}\n\n` +
      'Call logs, stage history, screening, onboarding and interview data for these candidates will also be deleted. This cannot be undone.'
    )) return;
    setDeleting(true);
    try {
      const { deleted } = await hrmApi.deleteCandidates(selectedIds);
      toast.success(`Deleted ${deleted.length} candidate record${deleted.length === 1 ? '' : 's'}`);
      setSelectedIds([]);
      await fetchQueue();
    } catch (error: any) {
      console.error(error);
      toast.error(error.message || 'Failed to delete candidates');
    } finally {
      setDeleting(false);
    }
  };

  const handleSelfAssign = async (candidateId: string) => {
    if (!user?.id) {
      toast.error('You must be logged in to assign candidates');
      return;
    }
    setAssigning(true);
    try {
      await hrmApi.assignHr([candidateId], user.id);
      toast.success('Candidate successfully assigned to you!');
      await fetchQueue();
    } catch (error: any) {
      console.error(error);
      toast.error(error.message || 'Failed to assign candidate');
    } finally {
      setAssigning(false);
    }
  };

  const handleAssignToMe = async () => {
    if (selectedIds.length === 0) {
      toast.error('Please select at least one candidate');
      return;
    }
    if (!user?.id) {
      toast.error('You must be logged in to assign candidates');
      return;
    }
    setAssigning(true);
    try {
      await hrmApi.assignHr(selectedIds, user.id);
      toast.success(`Assigned ${selectedIds.length} candidate(s) to you!`);
      setSelectedIds([]);
      await fetchQueue();
    } catch (error: any) {
      console.error(error);
      toast.error(error.message || 'Failed to assign candidates');
    } finally {
      setAssigning(false);
    }
  };

  const fetchHRUsers = async () => {
    try {
      const { data, error } = await supabase
        .from('users')
        .select('id, name, role_id')
        .eq('role_id', 'hr_recruitment')
        .order('name');
      if (error) throw error;
      setHrUsers(data as any[] || []);
    } catch (error) {
      console.error('Failed to fetch HR users:', error);
    }
  };

  const fetchQueue = async () => {
    setLoading(true);
    try {
      const data = await hrmApi.getQueue({
        status: filterType,
        // With an onboarding filter active, also load shortlisted/interview/offer candidates.
        ...(onboardingFilter !== 'all' ? { includeOnboarding: 1 } : {}),
      });
      setCandidates(data || []);
      setSelectedIds([]);
    } catch (error: any) {
      console.error('Failed to fetch queue:', error);
      toast.error('Failed to load candidate queue');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchHRUsers();
    // Scan and send daily SLA reminders & manager escalations (once per day)
    hrmApi.checkAndSendSlaDailyReminders().catch((err: any) => {
      console.warn('Daily SLA reminder check notice:', err);
    });
  }, []);

  const onboardingFilterActive = onboardingFilter !== 'all';
  useEffect(() => {
    fetchQueue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterType, onboardingFilterActive]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await Promise.all([fetchQueue(), fetchHRUsers()]);
    setRefreshing(false);
  };

  const handleBulkAssign = async () => {
    if (selectedIds.length === 0) {
      toast.error('Please select at least one candidate');
      return;
    }
    if (!assigneeId) {
      toast.error('Please select an HR manager to assign to');
      return;
    }

    setAssigning(true);
    try {
      await hrmApi.assignHr(selectedIds, assigneeId);
      toast.success(`Assigned ${selectedIds.length} candidate(s) successfully`);
      setSelectedIds([]);
      fetchQueue();
    } catch (error: any) {
      console.error(error);
      toast.error(error.message || 'Failed bulk assignment');
    } finally {
      setAssigning(false);
    }
  };

  const handleAutoAssign = async (targetCandidateIds?: string[]) => {
    const idsToAssign = targetCandidateIds && targetCandidateIds.length > 0
      ? targetCandidateIds
      : (selectedIds.length > 0 ? selectedIds : candidates.filter(c => !c.assignedHrId && !c.assignedHr?.name).map(c => c.id));

    if (idsToAssign.length === 0) {
      toast.error('No unassigned candidates found to auto-assign. Please select candidates.');
      return;
    }

    setAutoAssigning(true);
    try {
      const res = await hrmApi.autoAssignCandidates(idsToAssign);
      const blrItems = (res.distribution || []).filter((d: any) => d.hub === 'Bangalore');
      const hydItems = (res.distribution || []).filter((d: any) => d.hub === 'Hyderabad');

      const parts: string[] = [];
      if (blrItems.length > 0) {
        parts.push(`📍 Bangalore (${res.bangaloreCount || blrItems.reduce((s: number, i: any) => s + i.count, 0)}): ` + blrItems.map((d: any) => `${d.count} to ${d.hrName}`).join(', '));
      }
      if (hydItems.length > 0) {
        parts.push(`📍 Hyderabad (${res.hyderabadCount || hydItems.reduce((s: number, i: any) => s + i.count, 0)}): ` + hydItems.map((d: any) => `${d.count} to ${d.hrName}`).join(', '));
      }

      toast.success(
        `⚡ Location Auto-Assign (${res.totalAssigned} leads):\n` + parts.join('\n'),
        { duration: 6000 }
      );
      setSelectedIds([]);
      await fetchQueue();
    } catch (error: any) {
      console.error(error);
      toast.error(error.message || 'Failed to auto-assign candidates');
    } finally {
      setAutoAssigning(false);
    }
  };

  const handleSendOnboarding = useCallback(async (cand: Candidate) => {
    if (!cand.candidateEmail) {
      toast.error(`${cand.candidateName} has no email on file. Open the candidate to enter one and send the link.`);
      navigate(`/hrm/candidate/${cand.id}`);
      return;
    }
    setSendingOnboardingId(cand.id);
    const t = toast.loading(`Sending onboarding link to ${cand.candidateName}...`);
    try {
      const res = await hrmApi.sendOnboardingLink(cand.id, {});
      toast.success(`Onboarding link sent${res?.invite?.email ? ` to ${res.invite.email}` : ''}`, { id: t });
      setCandidates(prev => prev.map(c => (c.id === cand.id ? { ...c, onboardingStatus: 'invited' } : c)));
    } catch (error: any) {
      if (error?.status === 409 && error?.code === 'offer_not_accepted') {
        toast.error('Offer not accepted yet. Open the candidate to send with an override reason.', { id: t, duration: 5000 });
      } else {
        toast.error(error?.message || 'Failed to send onboarding link', { id: t });
      }
    } finally {
      setSendingOnboardingId(null);
    }
  }, [navigate]);

  const handleBulkSendOnboarding = async () => {
    if (selectedIds.length === 0) {
      toast.error('Please select at least one candidate');
      return;
    }
    setBulkSending(true);
    setBulkResult(null);
    const t = toast.loading(`Sending onboarding links to ${selectedIds.length} candidate(s)...`);
    try {
      const res = await hrmApi.bulkSendOnboardingLinks(selectedIds);
      const sent = res?.sent || [];
      const skipped = res?.skipped || [];
      setBulkResult({ sent, skipped });
      if (sent.length > 0) {
        toast.success(`Sent ${sent.length} link(s)${skipped.length ? `, skipped ${skipped.length}` : ''}`, { id: t });
      } else {
        toast.error(`No links sent; ${skipped.length} skipped`, { id: t });
      }
      const sentSet = new Set(sent);
      setCandidates(prev => prev.map(c => (sentSet.has(c.id) ? { ...c, onboardingStatus: 'invited' } : c)));
      setSelectedIds([]);
    } catch (error: any) {
      toast.error(error?.message || 'Failed to send onboarding links', { id: t });
    } finally {
      setBulkSending(false);
    }
  };

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }, []);

  const handleNavigateCandidate = useCallback((id: string) => {
    navigate(`/hrm/candidate/${id}`);
  }, [navigate]);

  const filteredCandidates = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return candidates.filter((c) => {
      if (filterType === 'unassigned' && (c.assignedHrId || c.assignedHr?.name)) {
        return false;
      }
      if (filterType === 'mine' && user?.id && c.assignedHrId !== user.id && c.assignedHr?.id !== user.id) {
        return false;
      }
      if (filterType === 'overdue' && !c.isOverdue) {
        return false;
      }
      if (filterType === 'today') {
        const todayStr = new Date().toISOString().split('T')[0];
        const nextCallStr = c.lastCall?.nextCallAt ? new Date(c.lastCall.nextCallAt).toISOString().split('T')[0] : '';
        const createdTodayStr = c.createdAt ? new Date(c.createdAt).toISOString().split('T')[0] : '';
        if (nextCallStr !== todayStr && createdTodayStr !== todayStr) return false;
      }

      const matchesSearch = !term || (
        c.candidateName?.toLowerCase().includes(term) ||
        c.candidateRole?.toLowerCase().includes(term) ||
        c.referrerName?.toLowerCase().includes(term) ||
        c.candidateMobile?.includes(term) ||
        c.siteLocation?.toLowerCase().includes(term)
      );
      const matchesLocation = locationFilter === 'all' || (c.locationCluster || 'Bangalore') === locationFilter;
      const matchesOnboarding = onboardingFilter === 'all' || normalizeOnboardingStatus(c.onboardingStatus) === onboardingFilter;
      return matchesSearch && matchesLocation && matchesOnboarding;
    });
  }, [candidates, searchTerm, locationFilter, onboardingFilter, filterType, user?.id]);

  const toggleSelectAll = useCallback(() => {
    setSelectedIds((prev) =>
      prev.length === filteredCandidates.length ? [] : filteredCandidates.map((c) => c.id)
    );
  }, [filteredCandidates]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const { overdueCount, unassignedCandidates, todayCount, reminders } = useMemo(() => {
    const todayStr = new Date().toISOString().split('T')[0];
    const now = new Date();
    let overdue = 0;
    const unassigned: Candidate[] = [];
    let today = 0;
    const rem: Candidate[] = [];

    for (const c of candidates) {
      if (c.isOverdue) overdue++;
      if (!c.assignedHrId && !c.assignedHr?.name) unassigned.push(c);
      if (c.createdAt && new Date(c.createdAt).toISOString().split('T')[0] === todayStr) today++;
      if (c.lastCall?.nextCallAt && new Date(c.lastCall.nextCallAt) <= now && c.currentStage !== 'joined' && c.currentStage !== 'rejected') {
        rem.push(c);
      }
    }

    return {
      overdueCount: overdue,
      unassignedCandidates: unassigned,
      todayCount: today,
      reminders: rem
    };
  }, [candidates]);

  const totalCount = candidates.length;

  return (
    <div className={`animate-fade-in min-w-0 overflow-x-hidden min-h-screen ${isMobile ? 'bg-[#041b0f] text-white p-4 pt-3 space-y-6 pb-24' : 'space-y-8 pb-32 md:pb-8'}`}>
      <MobileTopBar title="HR CALL QUEUE" parentPath="/mobile-home" />

      {/* Header */}
      <div className={`flex justify-between items-start sm:items-center ${isMobile ? 'flex-col gap-4' : 'flex-col sm:flex-row gap-6'}`}>
        <div className="w-full sm:w-auto">
          <h1 className={`font-bold tracking-tight ${isMobile ? 'text-xl text-white' : 'text-xl md:text-2xl text-primary-text'}`}>HR Call Queue</h1>
          <p className={`mt-1 text-xs md:text-sm leading-relaxed ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>Manage recruitment pipeline & SLA follow-ups</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
        <button
          onClick={() => navigate('/hrm/positions')}
          className={isMobile ? 'flex items-center gap-2 text-white px-5 py-2.5 rounded-full font-bold border border-white/20' : 'btn btn-secondary btn-md flex items-center gap-2'}
        >
          <Briefcase className="w-4 h-4" />
          <span>Positions & ATS</span>
        </button>
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className={`flex items-center gap-2 transition-all active:scale-95 ${isMobile ? 'bg-[#065f46] text-white px-6 py-2.5 rounded-full font-bold shadow-lg shadow-[#065f46]/30 hover:bg-[#044e39] border border-white/10 self-start' : 'btn btn-primary btn-md shadow-xl shadow-accent/20 hover:shadow-accent/40'}`}
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          <span>Refresh Queue</span>
        </button>
        </div>
      </div>

      {/* Stats Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-6">
        <StatCard isMobile={isMobile} icon={<Users className="w-5 h-5 md:w-6 md:h-6" />} label="Total Queue" value={totalCount} color="#3b82f6" trend="Active Pipeline" />
        <StatCard isMobile={isMobile} icon={<Flame className="w-5 h-5 md:w-6 md:h-6" />} label="Overdue" value={overdueCount} color="#ef4444" trend=">48h SLA" />
        <StatCard isMobile={isMobile} icon={<Target className="w-5 h-5 md:w-6 md:h-6" />} label="Today" value={todayCount} color="#f59e0b" trend="Scheduled" />
        <StatCard isMobile={isMobile} icon={<TrendingUp className="w-5 h-5 md:w-6 md:h-6" />} label="Selected" value={selectedIds.length} color="#44D62C" trend="For Assign" />
      </div>

      {/* Reminders Alert Banner */}
      {reminders.length > 0 && (
        <div className={`p-5 rounded-[24px] border transition-all ${isMobile ? 'bg-[#092c19] border-[#134426] shadow-[0_4px_16px_rgba(0,0,0,0.35)] space-y-4 relative overflow-hidden' : 'bg-amber-50 border-amber-200 shadow-sm space-y-4'}`}>
          {isMobile && <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-[#44D62C]/25 to-transparent pointer-events-none" />}
          <div className="flex items-center gap-3">
            <div className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${isMobile ? 'bg-amber-500/20' : 'bg-amber-500/10'}`}>
              <Clock className={`w-5 h-5 ${isMobile ? 'text-amber-400' : 'text-amber-600'}`} />
            </div>
            <div>
              <h4 className={`text-sm font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>Pending Callback Reminders</h4>
              <p className={`text-xs ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>Scheduled recruiter call follow-ups that require immediate action.</p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {reminders.map((cand) => (
              <div
                key={cand.id}
                onClick={() => navigate(`/hrm/candidate/${cand.id}`)}
                className={`p-3.5 rounded-2xl cursor-pointer border transition-all flex justify-between items-center group ${isMobile ? 'bg-[#041b0f] border-[#134426] hover:bg-[#072414]' : 'bg-white border-border hover:shadow-md hover:border-amber-300'}`}
              >
                <div className="min-w-0">
                  <p className={`text-xs font-bold truncate group-hover:text-[#44D62C] transition-colors ${isMobile ? 'text-white' : 'text-primary-text'}`}>{cand.candidateName}</p>
                  <p className={`text-[11px] uppercase font-bold tracking-widest mt-0.5 ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>{cand.candidateRole}</p>
                  <p className={`text-[11px] font-mono mt-1 ${isMobile ? 'text-amber-400/80' : 'text-amber-600 font-bold'}`}>
                    Due: {new Date(cand.lastCall!.nextCallAt!).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
                <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 transition-colors ${isMobile ? 'bg-white/5 group-hover:bg-[#065f46] text-white/40 group-hover:text-white' : 'bg-slate-50 group-hover:bg-emerald-500 text-slate-400 group-hover:text-white'}`}>
                  <ChevronRight className="w-4 h-4" />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Controls */}
      <div className={`flex flex-col lg:flex-row gap-4 items-stretch lg:items-center ${isMobile ? 'bg-[#092c19] rounded-[24px] border border-[#134426] p-4 shadow-[0_4px_16px_rgba(0,0,0,0.35)] relative overflow-hidden' : 'bg-white md:bg-white backdrop-blur-xl md:backdrop-blur-none p-3 md:p-5 rounded-3xl border border-border md:border-border shadow-sm md:shadow-sm max-md:bg-[#0d2c18]/40 max-md:border-white/5 max-md:shadow-2xl'}`}>
        {isMobile && <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-[#44D62C]/25 to-transparent pointer-events-none" />}
        <div className="relative flex-1 group">
          <Search className={`absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 md:w-5 md:h-5 transition-colors ${isMobile ? 'text-[#7D967B]' : 'text-muted group-focus-within:text-emerald-500 max-md:text-white/20'}`} />
          <input
            type="text"
            placeholder="Search candidates..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className={`w-full h-11 md:h-12 rounded-2xl pl-11 md:pl-12 pr-4 text-sm md:text-base outline-none transition-all ${isMobile ? 'bg-[#041b0f] border border-[#134426] text-white placeholder:text-[#7D967B] focus:border-[#44D62C] focus:bg-[#072414]' : 'bg-white md:bg-white border border-border md:border-border text-primary-text md:text-primary-text placeholder:text-muted md:placeholder:text-muted focus:ring-2 focus:ring-emerald-500/20 max-md:bg-white/[0.05] max-md:border-transparent max-md:text-white max-md:placeholder:text-white/20 max-md:focus:bg-white/[0.08]'}`}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {/* Queue Stage Tabs */}
          <div className={`flex p-1 rounded-2xl border ${isMobile ? 'bg-[#041b0f] border-[#134426]' : 'bg-page border-border md:bg-page md:border-border max-md:bg-white/[0.05] max-md:border-white/5'}`}>
            {[
              { id: 'all', label: 'All' },
              { id: 'mine', label: 'My Queue' },
              { id: 'unassigned', label: `Unassigned (${unassignedCandidates.length})` },
              { id: 'overdue', label: `Overdue (${overdueCount})` },
              { id: 'today', label: "Today" }
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setFilterType(tab.id as any)}
                className={`whitespace-nowrap px-4 py-2.5 rounded-xl text-[11px] md:text-[11px] font-black uppercase tracking-widest transition-all ${
                  filterType === tab.id
                    ? (isMobile ? 'bg-[#065f46] text-white font-bold shadow-md shadow-[#065f46]/30 border border-white/10' : 'bg-emerald-500 text-white md:bg-accent md:text-white shadow-lg shadow-emerald-500/20')
                    : (isMobile ? 'text-[#7D967B] hover:text-white' : 'text-muted md:text-muted hover:text-primary-text md:hover:text-primary-text max-md:text-white/40')
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Regional Hub Location Filter */}
          <div className={`flex p-1 rounded-2xl border ${isMobile ? 'bg-[#041b0f] border-[#134426]' : 'bg-page border-border md:bg-page md:border-border max-md:bg-white/[0.05] max-md:border-white/5'}`}>
            {[
              { id: 'all', label: 'All Hubs' },
              { id: 'Bangalore', label: '📍 Bangalore' },
              { id: 'Hyderabad', label: '📍 Hyderabad' }
            ].map((locTab) => (
              <button
                key={locTab.id}
                onClick={() => setLocationFilter(locTab.id as any)}
                className={`whitespace-nowrap px-3 py-2 rounded-xl text-[11px] md:text-[11px] font-bold uppercase tracking-wider transition-all ${
                  locationFilter === locTab.id
                    ? (isMobile ? 'bg-[#44D62C]/20 text-[#44D62C] border border-[#44D62C]/40 font-black' : 'bg-white text-emerald-700 border border-emerald-300 shadow-sm font-black')
                    : (isMobile ? 'text-white/40 hover:text-white' : 'text-muted hover:text-primary-text')
                }`}
              >
                {locTab.label}
              </button>
            ))}
          </div>

          {/* Onboarding Status Filter */}
          <select
            value={onboardingFilter}
            onChange={(e) => setOnboardingFilter(e.target.value)}
            aria-label="Filter by onboarding status"
            className={`h-10 px-3 rounded-2xl text-[10px] md:text-xs font-bold uppercase tracking-wider outline-none ${isMobile ? 'bg-[#041b0f] border border-[#134426] text-white' : 'bg-page border border-border text-primary-text'}`}
          >
            <option value="all">All Onboarding</option>
            {ONBOARDING_STATUS_ORDER.map((st) => (
              <option key={st} value={st}>{ONBOARDING_STATUS_LABELS[st]}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Bulk onboarding-link result summary */}
      {bulkResult && (
        <div className={`p-4 rounded-2xl flex items-start gap-3 ${isMobile ? 'bg-[#092c19] border border-[#134426]' : 'bg-white border border-border shadow-sm'}`}>
          <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${isMobile ? 'bg-[#44D62C]/20' : 'bg-emerald-500/10'}`}>
            <Send className={`w-4 h-4 ${isMobile ? 'text-[#44D62C]' : 'text-emerald-600'}`} />
          </div>
          <div className="min-w-0 flex-1">
            <p className={`text-sm font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>
              Onboarding links: {bulkResult.sent.length} sent, {bulkResult.skipped.length} skipped
            </p>
            {bulkResult.skipped.length > 0 && (
              <ul className={`mt-1.5 space-y-0.5 text-xs ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>
                {bulkResult.skipped.map((s) => {
                  const c = candidates.find((x) => x.id === s.id);
                  return (
                    <li key={s.id}>
                      <span className={`font-bold ${isMobile ? 'text-white/80' : 'text-primary-text'}`}>{c?.candidateName || s.id}</span>
                      {' — '}{s.reason.replace(/_/g, ' ')}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <button
            type="button"
            onClick={() => setBulkResult(null)}
            className={`p-1.5 rounded-lg transition-colors ${isMobile ? 'hover:bg-white/5 text-white/40' : 'hover:bg-page text-muted'}`}
            aria-label="Dismiss"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Bulk Assignment panel (Highlighted Action Bar) */}
      {selectedIds.length > 0 && (() => {
        const busy = assigning || autoAssigning || bulkSending || deleting;
        const btnBase = 'inline-flex items-center justify-center gap-2 h-10 px-4 rounded-xl text-sm font-semibold whitespace-nowrap transition-all active:scale-[0.97] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
        return (
          <div className={`flex flex-col xl:flex-row xl:items-center gap-4 px-5 py-4 rounded-2xl transition-all animate-fade-in ${isMobile ? 'bg-[#092c19] border border-[#134426] shadow-[0_4px_16px_rgba(0,0,0,0.35)]' : 'bg-emerald-50/80 border border-emerald-200/80 shadow-sm'}`}>
            {/* Selection summary */}
            <div className="flex items-center gap-3 min-w-0 xl:flex-1">
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${isMobile ? 'bg-[#44D62C]/20' : 'bg-emerald-500/15'}`}>
                <UserCheck className={`w-5 h-5 ${isMobile ? 'text-[#44D62C]' : 'text-emerald-700'}`} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className={`text-sm font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>
                    {selectedIds.length} candidate{selectedIds.length === 1 ? '' : 's'} selected
                  </p>
                  <button
                    onClick={() => setSelectedIds([])}
                    className={`inline-flex items-center gap-1 text-xs font-semibold rounded-md px-1.5 py-0.5 transition-colors cursor-pointer ${isMobile ? 'text-white/50 hover:text-white hover:bg-white/10' : 'text-muted hover:text-primary-text hover:bg-emerald-100'}`}
                    title="Clear selection"
                  >
                    <X className="w-3 h-3" /> Clear
                  </button>
                </div>
                <p className={`text-xs truncate ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>Assign, auto-distribute or send onboarding links</p>
              </div>
            </div>

            {/* Actions */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={handleAssignToMe}
                disabled={busy}
                className={`${btnBase} bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm`}
                title="Assign all selected candidates to yourself"
              >
                {assigning ? <RefreshCw className="w-4 h-4 animate-spin" /> : <UserCheck className="w-4 h-4" />}
                Assign to Me
              </button>

              <button
                onClick={() => handleAutoAssign()}
                disabled={busy}
                className={`${btnBase} bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-sm`}
                title="Automatically distribute selected candidates equally across active recruiters"
              >
                {autoAssigning ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4 fill-slate-950" />}
                Auto Assign
              </button>

              <button
                onClick={handleBulkSendOnboarding}
                disabled={busy}
                className={`${btnBase} ${isMobile ? 'bg-white/5 text-white border border-[#134426] hover:bg-white/10' : 'bg-white text-emerald-800 border border-emerald-300 hover:bg-emerald-50 shadow-sm'}`}
                title="Email secure self-onboarding links to the selected candidates (ineligible ones are skipped)"
              >
                {bulkSending ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                Send Onboarding Links
              </button>

              <span className={`hidden sm:block w-px h-6 mx-1 ${isMobile ? 'bg-white/15' : 'bg-emerald-200'}`} aria-hidden />

              {/* Recruiter picker + Assign, joined into one control */}
              <div className={`flex items-stretch h-10 rounded-xl overflow-hidden flex-1 sm:flex-none min-w-[260px] ${isMobile ? 'border border-[#134426]' : 'border border-emerald-300 shadow-sm'}`}>
                <select
                  value={assigneeId}
                  onChange={(e) => setAssigneeId(e.target.value)}
                  className={`flex-1 min-w-0 sm:w-56 px-3 text-sm outline-none border-0 ${isMobile ? 'bg-[#041b0f] text-white' : 'bg-white text-primary-text'}`}
                  aria-label="Select recruiter"
                >
                  <option value="">Select recruiter…</option>
                  {hrUsers.map((hr) => (
                    <option key={hr.id} value={hr.id}>
                      {hr.name}
                    </option>
                  ))}
                </select>
                <button
                  onClick={handleBulkAssign}
                  disabled={busy || !assigneeId}
                  className="inline-flex items-center gap-2 px-4 text-sm font-semibold whitespace-nowrap bg-emerald-800 hover:bg-emerald-700 text-white transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {assigning ? <RefreshCw className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
                  Assign
                </button>
              </div>

              {isAdmin && (
                <>
                  <span className={`hidden sm:block w-px h-6 mx-1 ${isMobile ? 'bg-white/15' : 'bg-emerald-200'}`} aria-hidden />
                  <button
                    onClick={handleBulkDelete}
                    disabled={busy}
                    className={`${btnBase} ${isMobile ? 'bg-red-500/10 text-red-300 border border-red-500/30 hover:bg-red-500/20' : 'bg-white text-red-600 border border-red-200 hover:bg-red-50 hover:border-red-300 shadow-sm'}`}
                    title="Permanently delete the selected candidate records (admin only)"
                  >
                    {deleting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                    Delete
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })()}

      {/* Unassigned Helper Banner */}
      {unassignedCandidates.length > 0 && selectedIds.length === 0 && (
        <div className={`flex flex-col sm:flex-row justify-between items-start sm:items-center p-4 rounded-2xl gap-3 transition-all ${
          isMobile 
            ? 'bg-[#092c19] border border-[#134426]' 
            : 'bg-gradient-to-r from-amber-50/80 via-emerald-50/60 to-white border border-amber-200/70 shadow-xs'
        }`}>
          <div className="flex items-center gap-3">
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${isMobile ? 'bg-amber-500/20' : 'bg-amber-500/15'}`}>
              <Sparkles className="w-4 h-4 text-amber-500" />
            </div>
            <div>
              <p className={`text-xs sm:text-sm font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>
                {unassignedCandidates.length} unassigned candidate(s) awaiting allocation
              </p>
              <p className={`text-[11px] ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>
                Select and assign candidates to yourself or distribute across the team
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap self-stretch sm:self-auto">
            <button
              type="button"
              onClick={() => {
                setSelectedIds(unassignedCandidates.map(c => c.id));
              }}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-white text-emerald-800 border border-emerald-300 hover:bg-emerald-50 active:scale-95 transition-all shadow-xs cursor-pointer"
              title="Select all unassigned candidates"
            >
              <CheckSquare className="w-3.5 h-3.5 text-emerald-600" />
              <span>Select All ({unassignedCandidates.length})</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                if (!user?.id) return;
                setAssigning(true);
                try {
                  await hrmApi.assignHr(unassignedCandidates.map(c => c.id), user.id);
                  toast.success(`Assigned all ${unassignedCandidates.length} candidate(s) to you!`);
                  await fetchQueue();
                } catch (err: any) {
                  toast.error(err.message || 'Failed to claim all unassigned');
                } finally {
                  setAssigning(false);
                }
              }}
              disabled={assigning}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white active:scale-95 transition-all shadow-sm cursor-pointer"
              title="Assign all unassigned candidates to yourself"
            >
              <UserCheck className="w-3.5 h-3.5" />
              <span>Assign All to Me</span>
            </button>

            <button
              onClick={() => handleAutoAssign(unassignedCandidates.map(c => c.id))}
              disabled={autoAssigning}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-sm active:scale-95 transition-all whitespace-nowrap cursor-pointer"
            >
              {autoAssigning ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5 fill-slate-950 text-slate-950" />}
              <span>Auto-Assign All</span>
            </button>
          </div>
        </div>
      )}

      {/* Loading */}
      {loading && (
        <div className="flex flex-col items-center justify-center py-32 space-y-4">
          <div className="relative">
            <div className="w-12 h-12 border-4 border-accent/20 border-t-accent rounded-full animate-spin" />
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="w-2 h-2 bg-accent rounded-full animate-pulse" />
            </div>
          </div>
          <p className="text-sm font-medium text-muted animate-pulse">Loading call queue...</p>
        </div>
      )}

      {/* Empty State */}
      {!loading && filteredCandidates.length === 0 && (
        <div className={`text-center py-20 rounded-[24px] border ${isMobile ? 'border-[#134426] bg-[#092c19] shadow-[0_4px_16px_rgba(0,0,0,0.35)] relative overflow-hidden' : 'border-dashed border-border bg-white'}`}>
          {isMobile && <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-[#44D62C]/25 to-transparent pointer-events-none" />}
          <div className={`w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4 border ${isMobile ? 'bg-[#041b0f] border-[#134426]' : 'bg-page border-border border-dashed'}`}>
            <Search className={`w-8 h-8 ${isMobile ? 'text-[#7D967B]/60' : 'text-muted/30'}`} />
          </div>
          <p className={`text-lg font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>No candidates in queue</p>
          <p className={`text-sm mt-1 ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>All follow-ups completed or queue matches filters</p>
        </div>
      )}

      {/* Table View */}
      {!loading && filteredCandidates.length > 0 && (
        <div className={`overflow-hidden ${isMobile ? 'bg-[#092c19] rounded-[24px] border border-[#134426] shadow-[0_4px_16px_rgba(0,0,0,0.35)]' : 'bg-white rounded-3xl border border-border shadow-sm'} pb-4`}>
          <div className="overflow-x-auto no-scrollbar">
            <table className="w-full text-sm">
              <thead>
                <tr className={`border-b ${isMobile ? 'bg-[#041b0f] border-[#134426]' : 'bg-page border-border'}`}>
                  <th className="text-left px-4 md:px-5 py-5 w-12">
                    <button onClick={toggleSelectAll} className={`p-1 rounded-lg transition-colors ${isMobile ? 'hover:bg-white/5' : 'hover:bg-slate-100'}`}>
                      {selectedIds.length === filteredCandidates.length ? (
                        <CheckSquare className={`w-4 h-4 ${isMobile ? 'text-[#44D62C]' : 'text-emerald-600'}`} />
                      ) : (
                        <Square className={`w-4 h-4 ${isMobile ? 'text-white/30' : 'text-muted'}`} />
                      )}
                    </button>
                  </th>
                  <th className={`text-left px-4 md:px-5 py-5 font-black uppercase tracking-widest text-[11px] ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>Candidate / Role</th>
                  <th className={`text-left px-4 md:px-5 py-5 font-black uppercase tracking-widest text-[11px] hidden md:table-cell ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>Referrer</th>
                  <th className={`text-left px-4 md:px-5 py-5 font-black uppercase tracking-widest text-[11px] hidden md:table-cell ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>Assigned To & Role</th>
                  <th className={`text-left px-4 md:px-5 py-5 font-black uppercase tracking-widest text-[11px] ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>Stage & Follow-Up</th>
                  <th className={`text-left px-4 md:px-5 py-5 font-black uppercase tracking-widest text-[11px] hidden lg:table-cell ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>Last Contact</th>
                  <th className={`text-left px-4 md:px-5 py-5 font-black uppercase tracking-widest text-[11px] hidden lg:table-cell ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>Timeline</th>
                  <th className={`text-left px-4 md:px-5 py-5 font-black uppercase tracking-widest text-[11px] ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}></th>
                </tr>
              </thead>
              <tbody className={`divide-y ${isMobile ? 'divide-[#134426]' : 'divide-border'}`}>
                {filteredCandidates.map((cand) => (
                  <CandidateRow
                    key={cand.id}
                    cand={cand}
                    isSelected={selectedIdSet.has(cand.id)}
                    isMobile={isMobile}
                    currentUserId={user?.id}
                    onSelect={toggleSelect}
                    onNavigate={handleNavigateCandidate}
                    onSelfAssign={handleSelfAssign}
                    onSendOnboarding={handleSendOnboarding}
                    sendingOnboarding={sendingOnboardingId === cand.id}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

// Stat Card - Matches CRM design language with rich emerald forest theme
const StatCard: React.FC<{ icon: React.ReactNode; label: string; value: number; color: string; trend?: string; isMobile?: boolean }> = ({ icon, label, value, color, trend, isMobile }) => (
  <div className={`relative overflow-hidden group hover:shadow-lg transition-all duration-300 ${isMobile ? 'bg-[#092c19] rounded-[24px] border border-[#134426] shadow-[0_4px_16px_rgba(0,0,0,0.35)] p-4 relative' : 'bg-white rounded-3xl border border-border p-4 md:p-5 shadow-sm'}`}>
    {isMobile && <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-[#44D62C]/25 to-transparent pointer-events-none" />}
    <div className={`absolute top-0 right-0 p-3 transition-opacity ${isMobile ? 'opacity-5 group-hover:opacity-10' : 'opacity-[0.05] group-hover:opacity-[0.08]'}`}>
      {React.cloneElement(icon as React.ReactElement, { className: 'w-16 h-16 md:w-20 md:h-20' } as any)}
    </div>
    <div className="flex items-center gap-3 md:gap-4 mb-3 md:mb-4 relative z-10">
      <div className="w-10 h-10 md:w-12 md:h-12 rounded-2xl flex items-center justify-center shadow-inner" style={{ backgroundColor: isMobile ? '#041b0f' : `${color}15`, border: isMobile ? '1px solid #134426' : 'none' }}>
        <div style={{ color }}>{icon}</div>
      </div>
      <div className="min-w-0">
        <p className={`text-[11px] md:text-xs font-black uppercase tracking-widest truncate ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>{label}</p>
        <p className={`text-lg md:text-2xl font-black mt-0.5 ${isMobile ? 'text-white' : 'text-primary-text'}`}>{value}</p>
      </div>
    </div>
    {trend && (
      <div className="flex items-center gap-1.5 relative z-10">
        <div className="w-1 h-1 rounded-full animate-pulse" style={{ backgroundColor: color }} />
        <p className={`text-[11px] md:text-[11px] font-black uppercase tracking-tighter ${isMobile ? 'text-[#7D967B]' : 'text-muted'}`}>{trend}</p>
      </div>
    )}
  </div>
);

export default HRCallQueue;
