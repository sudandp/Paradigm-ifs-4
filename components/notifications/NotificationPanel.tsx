import React, { useMemo } from 'react';
import { getFullName } from '../../utils/personName';
import { useNavigate } from 'react-router-dom';
import { useNotificationStore } from '../../store/notificationStore';
import { 
    Bell, 
    UserPlus, 
    AlertTriangle, 
    ClipboardCheck, 
    Shield, 
    ShieldCheck,
    Info, 
    Sun, 
    Check, 
    Inbox,
    Clock,
    X,
    ChevronLeft,
    ChevronRight,
    ChevronDown,
    ChevronUp,
    UserX,
    Trash2,
    MessageSquare,
    Search
} from 'lucide-react';
import type { OnboardingData } from '../../types/onboarding';
import { format, formatDistanceToNow, isToday, isYesterday, parseISO } from 'date-fns';
import { safeCopyToClipboard } from '../../utils/clipboardHelper';
import type { Notification, NotificationType, AttendanceUnlockRequest, LeaveRequest, ExtraWorkLog, SiteFinanceRecord, SiteInvoiceRecord } from '../../types';
import Button from '../ui/Button';
import { api } from '../../services/api';
import { useAuthStore } from '../../store/authStore';
import { CheckCircle, XCircle, Calendar, FileText, MapPin, IndianRupee, Key, Cake, Sparkles, UserRoundPlus, PhoneCall, UserCheck } from 'lucide-react';
import { hrmApi } from '../../services/hrm.api';

interface ReferralLead {
    id: string;
    candidateName: string;
    candidateMobile?: string;
    candidateRole?: string;
    siteLocation?: string;
    referrerName?: string;
    createdAt: string;
    currentStage?: string;
    assignedHrId?: string | null;
    assignedHrName?: string | null;
    isOverdue: boolean;
    overdueDays: number;
}

const toReferralLead = (c: any): ReferralLead => ({
    id: c.id,
    candidateName: c.candidateName || c.candidate_name || 'Unnamed candidate',
    candidateMobile: c.candidateMobile || c.candidate_mobile,
    candidateRole: c.candidateRole || c.candidate_role || c.referredPersonRole,
    siteLocation: c.siteLocation || c.site_location || c.locationCluster,
    referrerName: c.referrerName || c.referrer_name,
    createdAt: c.createdAt || c.created_at,
    currentStage: c.currentStage || c.current_stage,
    assignedHrId: c.assignedHrId || c.assigned_hr_id || c.assignedHr?.id || null,
    assignedHrName: c.assignedHr?.name || null,
    isOverdue: !!(c.slaDetails?.isOverdue ?? c.isOverdue),
    overdueDays: Number(c.slaDetails?.overdueDays || 0),
});

/** Candidate-referral alerts get their own "New Referrals" section instead of Recent Updates */
const REFERRAL_CATEGORIES = new Set(['new_candidate_referral', 'candidate_re_referral', 'unassigned_referrals_summary']);
const isReferralNotification = (n: { metadata?: any }) => {
    let meta = n.metadata;
    if (typeof meta === 'string') {
        try { meta = JSON.parse(meta); } catch { meta = {}; }
    }
    return REFERRAL_CATEGORIES.has(meta?.category);
};
import { ProfilePlaceholder } from '../ui/ProfilePlaceholder';
import { supabase } from '../../services/supabase';
import { isAdmin } from '../../utils/auth';
import { calculateAllEmployeeScores, type EmployeeScoreWithUser } from '../../services/employeeScoring';
import { DeviceHealthModal } from '../devices/DeviceHealthModal';
import { deviceHealthService } from '../../services/deviceHealthService';
import { isAttendanceExemptRole } from '../../utils/attendanceCalculations';
import { isHrOnboardingRole } from '../../utils/responsibilityAreas';
import { getReportAccessLink } from '../../utils/reportAccess';
import { useLeaveApprovalUnlockPrompt } from '../hr/LeaveApprovalUnlockModal';
import { formatLockMonth, isLeaveUnlockApproverRole, type LeaveApprovalUnlockRequest } from '../../utils/leaveApprovalUnlock';
import { Lock } from 'lucide-react';

const NotificationIcon: React.FC<{ type: NotificationType; size?: string }> = ({ type, size = "h-5 w-5" }) => {
    const iconMap: Record<NotificationType, React.ElementType> = {
        task_assigned: UserPlus,
        task_escalated: AlertTriangle,
        provisional_site_reminder: ClipboardCheck,
        security: Shield,
        info: Info,
        warning: AlertTriangle,
        greeting: Sun,
        approval_request: ClipboardCheck,
        emergency_broadcast: AlertTriangle,
        emergency: AlertTriangle,
        direct_ping: MessageSquare,
        birthday_broadcast: Cake,
        celebration: Sparkles,
    };

    const bgMap: Record<NotificationType, string> = {
        task_assigned: 'bg-indigo-50 text-indigo-600 border-indigo-100',
        task_escalated: 'bg-amber-50 text-amber-600 border-amber-100',
        provisional_site_reminder: 'bg-purple-50 text-purple-600 border-purple-100',
        security: 'bg-rose-50 text-rose-600 border-rose-100',
        info: 'bg-sky-50 text-sky-600 border-sky-100',
        warning: 'bg-amber-50 text-amber-600 border-amber-100',
        greeting: 'bg-emerald-50 text-emerald-600 border-emerald-100',
        approval_request: 'bg-orange-50 text-orange-600 border-orange-100 shadow-[0_0_10px_rgba(249,115,22,0.1)]',
        emergency_broadcast: 'bg-red-50 text-red-600 border-red-100 shadow-[0_0_10px_rgba(239,68,68,0.2)]',
        emergency: 'bg-red-50 text-red-600 border-red-100 shadow-[0_0_10px_rgba(239,68,68,0.2)]',
        direct_ping: 'bg-blue-50 text-blue-600 border-blue-100',
        birthday_broadcast: 'bg-amber-50 text-amber-600 border-amber-100 shadow-[0_0_10px_rgba(245,158,11,0.2)]',
        celebration: 'bg-rose-50 text-rose-600 border-rose-100 shadow-[0_0_10px_rgba(244,63,94,0.2)]',
    };

    const Icon = iconMap[type] || Bell;
    const styleClasses = bgMap[type] || 'bg-gray-50 text-gray-500 border-gray-100';
    
    return (
        <div className={`flex-shrink-0 p-2 rounded-xl border ${styleClasses} transition-colors group-hover:scale-110 duration-300`}>
            <Icon className={size} />
        </div>
    );
};

interface BirthdayCandidate {
    id: string;
    name: string;
    roleId?: string;
    photoUrl?: string;
    dateOfBirth: string;
    locationName?: string;
    isToday: boolean;
    isTomorrow: boolean;
    formattedDate: string;
    daysRemaining: number;
}

export const NotificationPanel: React.FC<{ isOpen: boolean; onClose: () => void; isMobile?: boolean }> = ({ isOpen, onClose, isMobile = false }) => {
    const { user, isCheckedIn, isFieldCheckedIn, isSiteOtCheckedIn } = useAuthStore();
    const { notifications, unreadCount, markAsRead, markNotificationsAsRead, markAllAsRead, activeSection } = useNotificationStore();
    const navigate = useNavigate();
    const [currentPage, setCurrentPage] = React.useState(1);
    const [pageSize, setPageSize] = React.useState(20);
        const [unlockRequests, setUnlockRequests] = React.useState<AttendanceUnlockRequest[]>([]);
    const [isHealthModalOpen, setIsHealthModalOpen] = React.useState(false);
    const [isDeviceRestricted, setIsDeviceRestricted] = React.useState(false);

    React.useEffect(() => {
        if (isOpen) {
            deviceHealthService.auditDevice().then(res => {
                setIsDeviceRestricted(res.needsAction);
            }).catch(() => {});
        }
    }, [isOpen]);
    const [leaveRequests, setLeaveRequests] = React.useState<LeaveRequest[]>([]);
    const [extraWorkClaims, setExtraWorkClaims] = React.useState<ExtraWorkLog[]>([]);
    const [financeRequests, setFinanceRequests] = React.useState<SiteFinanceRecord[]>([]);
    const [invoiceAlerts, setInvoiceAlerts] = React.useState<SiteInvoiceRecord[]>([]);
    const [reportAccessRequests, setReportAccessRequests] = React.useState<any[]>([]);
    // Month-lock unlock requests waiting for an admin/director
    const [leaveUnlockRequests, setLeaveUnlockRequests] = React.useState<LeaveApprovalUnlockRequest[]>([]);
    const { handleLockError, unlockModal } = useLeaveApprovalUnlockPrompt();
    const [onboardingApprovals, setOnboardingApprovals] = React.useState<OnboardingData[]>([]);
    // HR Onboarding: submissions of their company awaiting document verification
    const [onboardingQueue, setOnboardingQueue] = React.useState<OnboardingData[]>([]);
    // Referred candidates still waiting at the "new" stage (shown in the New Referrals section)
    // Same data as the HR Call Queue page (hrmApi.getQueue) so both screens always show the same numbers
    const [newLeads, setNewLeads] = React.useState<ReferralLead[]>([]);
    const [canSeeReferralQueue, setCanSeeReferralQueue] = React.useState(false);
    const [referralsShowAll, setReferralsShowAll] = React.useState(false);
    const [assigningLeadId, setAssigningLeadId] = React.useState<string | null>(null);

    // Let the floating call bubble step aside while the panel is open (it overlapped the footer)
    React.useEffect(() => {
        window.dispatchEvent(new CustomEvent('notification-panel:toggle', { detail: { open: isOpen } }));
        return () => { window.dispatchEvent(new CustomEvent('notification-panel:toggle', { detail: { open: false } })); };
    }, [isOpen]);
    
    const [expandedSections, setExpandedSections] = React.useState({
        unlocks: false,
        leaves: false,
        otRequests: false,
        claims: false,
        finance: false,
        invoices: false,
        general: !isMobile,
        violations: false,
        inactive: false,
        team: false,
        reportAccess: false,
        leaveUnlocks: true,
        onboarding: false,
        onboardingQueue: true,
        birthdays: false,
        referrals: true
    });
    const [webTab, setWebTab] = React.useState<'all' | 'approvals' | 'referrals' | 'alerts' | 'updates'>('all');
    const [searchQuery, setSearchQuery] = React.useState('');

    // Close drawer on Escape key (web only)
    React.useEffect(() => {
        if (isMobile || !isOpen) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isMobile, isOpen, onClose]);
    const [birthdayCandidates, setBirthdayCandidates] = React.useState<BirthdayCandidate[]>([]);

    // Auto-expand target section when opened from a push/local notification tap
    React.useEffect(() => {
        if (isOpen && activeSection) {
            if (activeSection === 'approvals') {
                setExpandedSections(prev => ({
                    ...prev,
                    leaves: true,
                    unlocks: true,
                    claims: true,
                    finance: true,
                    invoices: true,
                    onboarding: true
                }));
            } else if (activeSection in expandedSections) {
                setExpandedSections(prev => ({
                    ...prev,
                    [activeSection]: true
                }));
            }
        }
    }, [isOpen, activeSection]);

    const [expandedDetails, setExpandedDetails] = React.useState<Record<string, boolean>>({});

    const [inactiveEmployees, setInactiveEmployees] = React.useState<EmployeeScoreWithUser[]>([]);
    const [snoozedPunchOutIds, setSnoozedPunchOutIds] = React.useState<Set<string>>(new Set());

    // Scoped team members for managers and directors
    const [teamMemberIds, setTeamMemberIds] = React.useState<Set<string>>(new Set());
    const [teamMemberNames, setTeamMemberNames] = React.useState<string[]>([]);
    const [isTeamLoaded, setIsTeamLoaded] = React.useState(false);

    React.useEffect(() => {
        if (!user) return;
        const role = (user.role || '').toLowerCase();
        const isSuperAdmin = ['admin', 'super_admin', 'developer'].includes(role);
        if (isSuperAdmin) {
            setTeamMemberIds(new Set());
            setTeamMemberNames([]);
            setIsTeamLoaded(true);
            return;
        }

        api.getTeamMembers(user.id).then(members => {
            const ids = new Set((members || []).map(m => m.id));
            const names = (members || []).map(m => (m.name || '').toLowerCase().trim()).filter(Boolean);
            setTeamMemberIds(ids);
            setTeamMemberNames(names);
            setIsTeamLoaded(true);
        }).catch(err => {
            console.error('[NotificationPanel] Error fetching team members:', err);
            setIsTeamLoaded(true);
        });
    }, [user]);

    const isTeamMemberNotification = React.useCallback((notif: Notification) => {
        const role = (user?.role || '').toLowerCase();
        const isSuperAdmin = ['admin', 'super_admin', 'developer'].includes(role);
        if (isSuperAdmin) return true;
        if (!isTeamLoaded) return false;
        if (teamMemberIds.size === 0 && teamMemberNames.length === 0) return false;

        let meta = notif.metadata as any || {};
        if (typeof meta === 'string') {
            try { meta = JSON.parse(meta); } catch (e) { meta = {}; }
        }

        // 1. Direct employee ID match
        const empId = meta.employeeId || meta.employee_id || meta.userId || meta.user_id;
        if (empId && teamMemberIds.has(empId)) return true;

        // 2. Metadata employee name match
        const empName = (meta.employeeName || meta.employee_name || '').toLowerCase().trim();
        if (empName && teamMemberNames.some(name => empName.includes(name) || name.includes(empName))) return true;

        // 3. Notification message text match
        const msgLower = (notif.message || '').toLowerCase();
        if (teamMemberNames.some(name => msgLower.includes(name))) return true;

        return false;
    }, [user, isTeamLoaded, teamMemberIds, teamMemberNames]);

    const isManagerRole = useMemo(() => {
        if (!user) return false;
        const role = (user.role || '').toLowerCase();
        const managerRoles = [
            'admin', 'super_admin', 'developer', 'management', 
            'hr', 'hr_ops', 'finance_manager', 'operation_manager', 
            'site_manager', 'director', 'business_developer',
            'chief_experience_officer', 'cxo', 'ceo', 'coo', 'cto', 'general_manager'
        ];
        const hasManagerPermission = (user as any)?.permissions?.some((p: string) => 
            ['manage_leave_requests', 'view_my_team', 'manage_users', 'manage_approval_workflow'].includes(p)
        );
        const hasTeam = teamMemberIds.size > 0;
        return managerRoles.includes(role) || role.includes('manager') || role.includes('officer') || role.includes('director') || hasManagerPermission || hasTeam;
    }, [user, teamMemberIds]);

    const isHRRole = useMemo(() => {
        if (!user) return false;
        const role = (user.role || '').toLowerCase();
        return ['hr', 'hr_ops'].includes(role);
    }, [user]);

    const otRequests = useMemo(() => extraWorkClaims.filter(c => c.claimType === 'OT'), [extraWorkClaims]);
    const otherClaims = useMemo(() => extraWorkClaims.filter(c => c.claimType !== 'OT'), [extraWorkClaims]);

    const toggleSection = (section: 'unlocks' | 'leaves' | 'otRequests' | 'claims' | 'finance' | 'invoices' | 'general' | 'violations' | 'inactive' | 'team' | 'reportAccess' | 'leaveUnlocks' | 'onboarding' | 'onboardingQueue' | 'birthdays' | 'referrals') => {
        setExpandedSections(prev => ({ ...prev, [section]: !prev[section] }));
    };

    const toggleDetails = (id: string, e: React.MouseEvent) => {
        e.stopPropagation();
        setExpandedDetails(prev => ({ ...prev, [id]: !prev[id] }));
    };

    const getSeverityStyles = (severity?: string) => {
        switch (severity) {
            case 'High': return {
                bg: isMobile ? 'bg-red-950/40' : 'bg-red-50',
                border: isMobile ? 'border-red-500/40' : 'border-red-100',
                text: isMobile ? 'text-red-400' : 'text-red-700',
                badge: isMobile ? 'bg-red-500 text-white' : 'bg-red-100 text-red-700'
            };
            case 'Medium': return {
                bg: isMobile ? 'bg-orange-950/40' : 'bg-orange-50',
                border: isMobile ? 'border-orange-500/40' : 'border-orange-100',
                text: isMobile ? 'text-orange-400' : 'text-orange-700',
                badge: isMobile ? 'bg-orange-500 text-white' : 'bg-orange-100 text-orange-700'
            };
            case 'Low': return {
                bg: isMobile ? 'bg-yellow-950/40' : 'bg-yellow-50',
                border: isMobile ? 'border-yellow-500/40' : 'border-yellow-100',
                text: isMobile ? 'text-yellow-400' : 'text-yellow-700',
                badge: isMobile ? 'bg-yellow-500 text-white' : 'bg-yellow-100 text-yellow-700'
            };
            default: return {
                bg: isMobile ? 'bg-gray-900/40' : 'bg-gray-50',
                border: isMobile ? 'border-gray-500/40' : 'border-gray-100',
                text: isMobile ? 'text-gray-500' : 'text-gray-700',
                badge: isMobile ? 'bg-gray-500 text-white' : 'bg-gray-100 text-gray-700'
            };
        }
    };

    const extractEmployeeName = (message: string) => {
        const uuidRegex = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}/i;
        const userMatch = message.match(/(?:URGENT:\s*)?.*?for user\s+(.*?)\s+on/i);
        if (userMatch) {
            const nameCandidate = userMatch[1].trim();
            if (!uuidRegex.test(nameCandidate)) return nameCandidate;
        }
        if (message.includes('has')) {
            const part = message.split('has')[0].trim();
            const nameCandidate = part.replace(/^URGENT:\s*/i, '').trim();
            const isViolationType = ['LESS WORKED AT SITE', 'INSUFFICIENT WORK HOURS', 'ATTENDANCE VIOLATION'].some(t => nameCandidate.toUpperCase().includes(t));
            if (nameCandidate.length < 50 && !uuidRegex.test(nameCandidate) && !isViolationType) return nameCandidate;
        }
        const words = message.replace(/^URGENT:\s*/i, '').split(' ');
        const firstWord = words[0];
        const blacklistedNames = ['FIELD', 'ATTENDANCE', 'VIOLATION', 'SYSTEM', 'SECURITY', 'URGENT', 'NEW', 'TASK', 'DEVICE', 'LESS', 'INSUFFICIENT'];
        if (uuidRegex.test(firstWord) || blacklistedNames.includes(firstWord.toUpperCase().replace(':', ''))) return 'Employee';
        return firstWord;
    };

    const cleanMessage = (message: string) => {
        const cleaned = message.replace(/^URGENT:\s*/i, '');
        if (cleaned.toLowerCase().includes('for user') && cleaned.toLowerCase().includes('escalated')) {
            const typePart = cleaned.split(/for user/i)[0].trim();
            return `${typePart} escalated to HR Operation & Admin`;
        }
        if (cleaned.toLowerCase().includes('for user') && cleaned.toLowerCase().includes('on')) {
            return cleaned.split(/for user/i)[0].trim();
        }
        if (cleaned.includes('has')) {
            const parts = cleaned.split('has');
            const namePart = parts[0].trim();
            if (namePart.length < 50) return `has ${parts.slice(1).join('has').trim()}`;
        }
        return cleaned;
    };

    const [isActionLoading, setIsActionLoading] = React.useState<string | null>(null);
    const { totalUnreadCount } = useNotificationStore();
    const scrollContainerRef = React.useRef<HTMLDivElement>(null);

    const fetchPendingApprovals = React.useCallback(async () => {
        if (!user || user.role === 'field_staff' || user.role === 'unverified') return;
        try {
            const role = (user.role || '').toLowerCase();
            const isSuperAdmin = isAdmin(user.role) || isAdmin(user.roleId) || ['admin', 'super_admin', 'developer', 'management'].includes(role);
            const isDirector = role === 'director' || role.includes('director');
            const isHR = ['hr', 'hr_ops'].includes(role);
            const isFinanceRole = ['finance', 'finance_manager'].includes(role);

            console.log('[Approvals] Fetching for role:', role, '| isSuperAdmin:', isSuperAdmin, '| isDirector:', isDirector, '| isHR:', isHR, '| userId:', user.id);

            let leavesPromise;
            if (isSuperAdmin) {
                leavesPromise = api.getLeaveRequests({ status: ['pending_manager_approval', 'pending_admin_correction'] });
            } else {
                leavesPromise = api.getLeaveRequests({ 
                    status: ['pending_manager_approval', 'pending_admin_correction'],
                    forApproverId: user.id 
                });
            }

            const financeManagerId = user.id;

            let reportAccessPromise: Promise<any[]> = Promise.resolve([]);
            if (role === 'admin' || role === 'super_admin' || role === 'developer') {
                reportAccessPromise = (async () => {
                    const { data } = await supabase
                        .from('ops_approval_requests')
                        .select('*')
                        .eq('module_name', 'ReportAccess')
                        .eq('status', 'Pending');
                    return data || [];
                })();
            }

            const fetchInvoices = !isDirector && (isSuperAdmin || isFinanceRole);
            const shouldFetchOnboarding = !isDirector && (isSuperAdmin || isHR || isManagerRole);

            const [unlocksResult, leavesResult, claimsResult, financeResult, invoicesResult, reportAccessResult, onboardingResult] = await Promise.allSettled([
                api.getAttendanceUnlockRequests(isSuperAdmin ? undefined : user.id),
                leavesPromise,
                api.getExtraWorkLogs({ 
                    status: 'Pending', 
                    managerId: isSuperAdmin ? undefined : user.id 
                }),
                api.getPendingFinanceRecords(financeManagerId),
                fetchInvoices ? api.getSiteInvoiceRecords(financeManagerId) : Promise.resolve([]),
                reportAccessPromise,
                shouldFetchOnboarding ? api.getVerifiedOnboardingForApproval(user.id) : Promise.resolve([])
            ]);

            if (unlocksResult.status === 'fulfilled') setUnlockRequests(unlocksResult.value.filter(r => r.userId !== user.id));
            if (leavesResult.status === 'fulfilled') {
                const filtered = (leavesResult.value.data || []).filter((r: any) => {
                    const isSelf = r.userId === user.id;
                    const hasActioned = r.approvalHistory?.some((h: any) => h.approverId === user.id || h.approver_id === user.id);
                    return !isSelf && !hasActioned;
                });
                setLeaveRequests(filtered);
            }
            if (claimsResult.status === 'fulfilled') setExtraWorkClaims(claimsResult.value.data.filter((c: any) => c.userId !== user.id));
            if (financeResult.status === 'fulfilled') setFinanceRequests(financeResult.value.filter(f => f.createdBy !== user.id));
            if (invoicesResult.status === 'fulfilled') {
                const today = new Date().toISOString().split('T')[0];
                setInvoiceAlerts((invoicesResult.value || []).filter(inv => 
                    !inv.invoiceSentDate && inv.invoiceSharingTentativeDate && inv.invoiceSharingTentativeDate <= today
                ));
            } else {
                setInvoiceAlerts([]);
            }
            if (reportAccessResult.status === 'fulfilled') {
                setReportAccessRequests(reportAccessResult.value as any[]);
            }
            if (isLeaveUnlockApproverRole(user.role) || isLeaveUnlockApproverRole((user as any).roleId)) {
                api.getPendingLeaveApprovalUnlockRequests()
                    .then(rows => setLeaveUnlockRequests(rows.filter(r => r.requestedBy !== user.id)))
                    .catch(() => setLeaveUnlockRequests([]));
            } else {
                setLeaveUnlockRequests([]);
            }
            if (onboardingResult.status === 'fulfilled') {
                setOnboardingApprovals(onboardingResult.value || []);
            } else {
                setOnboardingApprovals([]);
            }

            // New candidate referrals for recruitment / HR / admin roles
            const leadRole = String((user as any).roleId || user.role || '').toLowerCase();
            if (['hr_recruitment', 'hr', 'hr_admin', 'hr_ops', 'admin', 'super_admin', 'superadmin'].includes(leadRole)) {
                setCanSeeReferralQueue(true);
                hrmApi.getQueue({ status: 'all' })
                    .then((rows: any[]) => setNewLeads((rows || []).map(toReferralLead)))
                    .catch(() => setNewLeads([]));
            } else {
                setCanSeeReferralQueue(false);
                setNewLeads([]);
            }

            // HR Onboarding queue (company-scoped server-side; honours "Viewing as")
            if (isHrOnboardingRole(user.role) || isHrOnboardingRole((user as any).roleId)) {
                api.getMyOnboardingQueue(user.id)
                    .then(q => setOnboardingQueue(q))
                    .catch(() => setOnboardingQueue([]));
            } else {
                setOnboardingQueue([]);
            }

            // Calculate inactive employee scores in background without blocking approval lists
            if (!isDirector && (isSuperAdmin || isHR)) {
                calculateAllEmployeeScores().then(allScores => {
                    setInactiveEmployees(allScores.filter(e => !isAttendanceExemptRole(e.userRole) && e.scores.performanceScore === 0 && e.scores.attendanceScore === 0 && e.scores.responseScore === 0));
                }).catch(scoreErr => {
                    console.warn('[Approvals] Failed to calculate inactive scores:', scoreErr);
                    setInactiveEmployees([]);
                });
            } else {
                setInactiveEmployees([]);
            }
        } catch (err) {
            console.error('Error fetching pending approvals:', err);
        }
    }, [user]);

    const [isLateCheckDone, setIsLateCheckDone] = React.useState(false);

    React.useEffect(() => {
        if (isOpen && user && isManagerRole && !isLateCheckDone) {
            api.checkForLateReporting(user.id).then(() => {
                setIsLateCheckDone(true);
            });
        }
    }, [isOpen, user, isManagerRole, isLateCheckDone]);

    React.useEffect(() => {
        if (isOpen) {
            fetchPendingApprovals();
        }
    }, [isOpen, fetchPendingApprovals, totalUnreadCount]);

    const fetchBirthdays = React.useCallback(async () => {
        try {
            const { data, error } = await supabase
                .from('users')
                .select('id, name, role_id, photo_url, date_of_birth, location_name, location')
                .eq('status', 'active')
                .not('date_of_birth', 'is', null);

            if (error || !data) return;

            const now = new Date();
            const currentYear = now.getFullYear();
            const candidates: BirthdayCandidate[] = [];

            for (const u of data) {
                if (!u.date_of_birth) continue;
                const parts = u.date_of_birth.split('-');
                if (parts.length < 3) continue;
                const bMonth = parseInt(parts[1], 10) - 1;
                const bDay = parseInt(parts[2], 10);

                const bDateThisYear = new Date(currentYear, bMonth, bDay);
                let diffTime = bDateThisYear.getTime() - now.getTime();
                let diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

                const isToday = now.getMonth() === bMonth && now.getDate() === bDay;
                const isTomorrow = diffDays === 1;

                if (isToday || (diffDays > 0 && diffDays <= 30)) {
                    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                    candidates.push({
                        id: u.id,
                        name: u.name,
                        roleId: u.role_id ? u.role_id.replace(/_/g, ' ').toUpperCase() : 'TEAM MEMBER',
                        photoUrl: u.photo_url,
                        dateOfBirth: u.date_of_birth,
                        locationName: u.location_name || u.location || 'Paradigm Services',
                        isToday,
                        isTomorrow,
                        formattedDate: isToday ? 'Today! 🎂' : isTomorrow ? 'Tomorrow 🎈' : `${bDay} ${months[bMonth]}`,
                        daysRemaining: isToday ? 0 : diffDays
                    });
                }
            }

            candidates.sort((a, b) => a.daysRemaining - b.daysRemaining);
            setBirthdayCandidates(candidates);
        } catch (err) {
            console.warn('[NotificationPanel] Failed to fetch birthdays:', err);
        }
    }, []);

    React.useEffect(() => {
        if (isOpen) {
            fetchBirthdays();
        }
    }, [isOpen, fetchBirthdays]);


    const handleRespondToUnlock = async (requestId: string, status: 'approved' | 'rejected') => {
        setIsActionLoading(requestId);
        try {
            await api.respondToUnlockRequest(requestId, status);
            setUnlockRequests(prev => prev.filter(r => r.id !== requestId));
        } catch (err) {
            console.error('Error responding to request:', err);
        } finally {
            setIsActionLoading(null);
            // Refresh counts to update badge
            useNotificationStore.getState().fetchNotifications();
        }
    };

    const handleRespondToLeaveUnlock = async (requestId: string, status: 'approved' | 'rejected') => {
        let rejectionReason: string | undefined;
        if (status === 'rejected') {
            const r = window.prompt('Reason for rejecting this unlock request (optional):');
            if (r === null) return;
            rejectionReason = r.trim() || undefined;
        }
        setIsActionLoading(requestId);
        try {
            await api.respondToLeaveApprovalUnlock(requestId, status, rejectionReason);
            setLeaveUnlockRequests(prev => prev.filter(r => r.id !== requestId));
        } catch (err) {
            console.error('Error responding to leave unlock request:', err);
            alert(err instanceof Error && err.message ? err.message : 'Failed to update the unlock request.');
            // Someone else may have handled it first: refresh the list
            api.getPendingLeaveApprovalUnlockRequests()
                .then(rows => setLeaveUnlockRequests(rows.filter(r => r.requestedBy !== user?.id)))
                .catch(() => {});
        } finally {
            setIsActionLoading(null);
            useNotificationStore.getState().fetchNotifications();
        }
    };

    const handleAcknowledgeOnboarding = async (submissionId: string) => {
        setIsActionLoading(submissionId);
        try {
            await api.acknowledgeOnboardingVerification(submissionId);
            setOnboardingApprovals(prev => prev.filter(s => s.id !== submissionId));
        } catch (err) {
            console.error('Error acknowledging onboarding:', err);
        } finally {
            setIsActionLoading(null);
            useNotificationStore.getState().fetchNotifications();
        }
    };

    const handleRespondToLeave = async (requestId: string, action: 'approve' | 'reject' | 'confirm') => {
        setIsActionLoading(requestId);
        try {
            if (action === 'approve') await api.approveLeaveRequest(requestId, user!.id);
            else if (action === 'reject') await api.rejectLeaveRequest(requestId, user!.id);
            else if (action === 'confirm') await api.confirmLeaveByHR(requestId, user!.id);
            setLeaveRequests(prev => prev.filter(r => r.id !== requestId));
        } catch (err) {
            if (handleLockError(err)) return;
            console.error('Error responding to leave request:', err);
            alert(err instanceof Error && err.message ? err.message : 'Failed to update the request.');
        } finally {
            setIsActionLoading(null);
            // Refresh counts to update badge
            useNotificationStore.getState().fetchNotifications();
        }
    };

    const generateDeterministicPasscode = (id: string): string => {
        let hash = 0;
        for (let i = 0; i < id.length; i++) {
            const char = id.charCodeAt(i);
            hash = (hash << 5) - hash + char;
            hash |= 0;
        }
        const code = Math.abs(hash) % 1000000;
        return code.toString().padStart(6, '0');
    };

    const extractPasscode = (comments?: string): string => {
        if (!comments) return '';
        const match = comments.match(/Passcode:\s*(\d{6})/i);
        return match ? match[1] : '';
    };

    const extractReason = (comments?: string): string => {
        if (!comments) return '';
        const match = comments.match(/Reason:\s*([^|]+)/i);
        if (match) return match[1].trim();
        if (comments.includes('|')) {
            const parts = comments.split('|');
            return parts[1].replace(/Reason:\s*/i, '').trim();
        }
        if (comments.startsWith('Passcode:')) return '';
        return comments.trim();
    };

    const handleRespondToReportAccess = async (reqId: string, status: 'Approved' | 'Rejected', rejectReason?: string) => {
        if (!user) return;
        setIsActionLoading(reqId);
        try {
            const request = reportAccessRequests.find(r => r.id === reqId);
            if (!request) return;

            let comments = '';
            let passcode = '';
            if (status === 'Approved') {
                passcode = Math.floor(100000 + Math.random() * 900000).toString();
                comments = `Passcode: ${passcode}${request.comments ? ` | Reason: ${request.comments}` : ''}`;
            } else {
                comments = `${rejectReason || 'Rejected via Notification Panel'}${request.comments ? ` | Reason: ${request.comments}` : ''}`;
            }

            const { error } = await supabase
                .from('ops_approval_requests')
                .update({
                    status,
                    approver_id: user.id,
                    comments,
                    updated_at: new Date().toISOString()
                })
                .eq('id', reqId)
                .select()
                .single();

            if (error) throw error;

            const passcodeToUse = passcode || (status === 'Approved' ? generateDeterministicPasscode(reqId) : '');
            const message = status === 'Approved' 
              ? `Your access request for ${request.title.replace('Access Request: ', '')} has been approved. Use passcode ${passcodeToUse} to unlock.`
              : `Your access request for ${request.title.replace('Access Request: ', '')} was rejected. ${rejectReason ? `Reason: ${rejectReason}` : ''}`;
            
            const link = getReportAccessLink(request.record_id || request.recordId);
            
            await supabase
              .from('notifications')
              .insert({
                user_id: request.requested_by || request.requestedBy,
                message,
                type: 'info',
                link_to: link,
                severity: status === 'Approved' ? 'Medium' : 'High',
                metadata: {
                  requestId: reqId,
                  status,
                  link
                }
              });

            await supabase.functions.invoke('send-notification', {
              body: {
                userIds: [request.requested_by || request.requestedBy],
                title: status === 'Approved' ? 'Access Request Approved' : 'Access Request Rejected',
                message,
                data: {
                  link,
                  requestId: reqId
                }
              }
            });

            const { data: userData, error: userErr } = await supabase
              .from('users')
              .select('reporting_manager_id')
              .eq('id', request.requested_by || request.requestedBy)
              .maybeSingle();

            if (!userErr && userData?.reporting_manager_id) {
              const managerMessage = status === 'Approved'
                ? `Access request by ${request.requestedByName || 'Employee'} for ${request.title.replace('Access Request: ', '')} has been approved. Passcode: ${passcodeToUse}`
                : `Access request by ${request.requestedByName || 'Employee'} for ${request.title.replace('Access Request: ', '')} was rejected. ${rejectReason ? `Reason: ${rejectReason}` : ''}`;

              await supabase
                .from('notifications')
                .insert({
                  user_id: userData.reporting_manager_id,
                  message: managerMessage,
                  type: 'info',
                  link_to: link,
                  severity: status === 'Approved' ? 'Medium' : 'High',
                  metadata: {
                    requestId: reqId,
                    status,
                    link
                  }
                });

              await supabase.functions.invoke('send-notification', {
                body: {
                  userIds: [userData.reporting_manager_id],
                  title: status === 'Approved' ? 'Team Access Request Approved' : 'Team Access Request Rejected',
                  message: managerMessage,
                  data: {
                    link,
                    requestId: reqId
                  }
                }
              });
            }

            if (status === 'Approved') {
                setReportAccessRequests(prev => prev.map(r => r.id === reqId ? { ...r, status, comments, approverId: user.id, approver_id: user.id } : r));
            } else {
                setReportAccessRequests(prev => prev.filter(r => r.id !== reqId));
            }

        } catch (err) {
            console.error('Failed to respond to report access request:', err);
        } finally {
            setIsActionLoading(null);
            useNotificationStore.getState().fetchNotifications();
        }
    };

    const handleRejectClick = (reqId: string) => {
        const reason = prompt("Enter rejection reason:");
        if (reason === null) return;
        if (!reason.trim()) {
            alert("Rejection reason is required!");
            return;
        }
        handleRespondToReportAccess(reqId, 'Rejected', reason);
    };

    const handleSharePasscode = async (req: any) => {
        const passcode = extractPasscode(req.comments) || generateDeterministicPasscode(req.id);
        const message = `Your access passcode for report is: ${passcode}`;
        try {
            await safeCopyToClipboard(passcode);
        } catch (clipErr) {
            console.warn('Failed to copy to clipboard:', clipErr);
        }
        try {
            await supabase.functions.invoke('send-notification', {
              body: {
                userIds: [req.requested_by || req.requestedBy],
                title: '🔑 Report Passcode',
                message,
                data: {
                  link: '/attendance/dashboard',
                  requestId: req.id
                }
              }
            });
            alert(`Passcode ${passcode} copied to clipboard and sent to user!`);
            setReportAccessRequests(prev => prev.filter(r => r.id !== req.id));
        } catch (fnErr) {
            console.error('Failed to invoke notification for share:', fnErr);
            alert(`Passcode ${passcode} copied to clipboard! (Notification delivery failed)`);
            setReportAccessRequests(prev => prev.filter(r => r.id !== req.id));
        }
    };

    const handleRespondToClaim = async (claimId: string, action: 'approve' | 'reject') => {
        setIsActionLoading(claimId);
        try {
            if (action === 'approve') await api.approveExtraWorkClaim(claimId, user!.id);
            else if (action === 'reject') await api.rejectExtraWorkClaim(claimId, user!.id, 'Rejected from notifications');
            setExtraWorkClaims(prev => prev.filter(c => c.id !== claimId));
        } catch (err) {
            console.error('Error responding to claim:', err);
        } finally {
            setIsActionLoading(null);
            // Refresh counts to update badge
            useNotificationStore.getState().fetchNotifications();
        }
    };

    const handleRespondToFinance = async (recordId: string, action: 'approved' | 'rejected') => {
        setIsActionLoading(recordId);
        try {
            await api.respondToFinanceRecord(recordId, action);
            setFinanceRequests(prev => prev.filter(r => r.id !== recordId));
        } catch (err) {
            console.error('Error responding to finance record:', err);
        } finally {
            setIsActionLoading(null);
            // Refresh counts to update badge
            useNotificationStore.getState().fetchNotifications();
        }
    };

    const handleRemoveInactiveEmployee = async (emp: EmployeeScoreWithUser) => {
        if (!confirm(`Are you sure you want to remove ${emp.userName} from the system? This action cannot be undone.`)) return;
        setIsActionLoading(emp.userId);
        try {
            await api.deleteUser(emp.userId);
            setInactiveEmployees(prev => prev.filter(e => e.userId !== emp.userId));
        } catch (err) {
            console.error('Error removing user:', err);
        } finally {
            setIsActionLoading(null);
        }
    };

    const handleDenyInactive = (emp: EmployeeScoreWithUser) => {
        setInactiveEmployees(prev => prev.filter(e => e.userId !== emp.userId));
    };

    React.useEffect(() => {
        if (scrollContainerRef.current) {
            scrollContainerRef.current.scrollTo({ top: 0, behavior: 'smooth' });
        }
    }, [currentPage]);

    const handlePunchOutClick = (notif: Notification, e: React.MouseEvent) => {
        e.stopPropagation();
        const { isOnBreak, isSiteOtCheckedIn, isFieldCheckedIn } = useAuthStore.getState();
        
        if (isOnBreak) {
            alert('⚠️ You are currently on a break. Please end your break first.');
            navigate('/attendance/check-out?workType=office&forcedType=break-out');
            onClose();
            return;
        }
        if (isSiteOtCheckedIn) {
            alert('⚠️ You have an active OT session. Please complete OT check-out first.');
            navigate('/attendance/check-out?workType=office&forcedType=site-ot-out');
            onClose();
            return;
        }
        if (isFieldCheckedIn) {
            alert('⚠️ You are checked in at a site. Please complete site check-out first.');
            navigate('/attendance/check-out?workType=field');
            onClose();
            return;
        }
        
        markAsRead(notif.id);
        navigate('/attendance/check-out?workType=office');
        onClose();
    };

    const handleContinueClick = (notif: Notification, e: React.MouseEvent) => {
        e.stopPropagation();
        markAsRead(notif.id);
        setSnoozedPunchOutIds(prev => {
            const next = new Set(prev);
            next.add(notif.id);
            return next;
        });
        
        // Store snooze data for global timer in authStore
        const { user } = useAuthStore.getState();
        if (user) {
            useAuthStore.getState().setPendingAutoPunchOut({
                userId: user.id,
                executeAt: Date.now() + 5 * 60 * 1000, // 5 minutes
                notificationId: notif.id
            });
        }
    };

    const handleNotificationClick = (notification: Notification) => {
        markAsRead(notification.id);
        let meta = notification.metadata as any;
        if (typeof meta === 'string') {
            try { meta = JSON.parse(meta); } catch(e) { meta = {}; }
        }
        if (
            meta?.action === 'open_send_birthday_wish' ||
            notification.type === 'birthday_broadcast' ||
            meta?.bday_type === 'company_broadcast' ||
            (notification.message && notification.message.toLowerCase().includes('birthday'))
        ) {
            const celebrantId = meta?.celebrant_user_id || meta?.celebrant_id || (notification.linkTo?.split('/birthday/wish/')?.[1]) || 'f06f05d9-cf5f-4e4d-a0b4-9534fd2d1e7b';
            const celebrantName = meta?.celebrant_name || (notification.message?.match(/Today is (.+?)'s Birthday/i)?.[1]) || 'Pradeepp Gangaiah';

            window.dispatchEvent(new CustomEvent('open_send_birthday_wish', {
                detail: {
                    celebrantId,
                    celebrantName,
                }
            }));
            if (window.innerWidth < 768) onClose();
            return;
        }
        if (notification.linkTo) navigate(notification.linkTo);
        if (window.innerWidth < 768) onClose();
    };

    const groupedNotifications = useMemo(() => {
        const groups: { title: string; items: Notification[] }[] = [
            { title: 'Today', items: [] },
            { title: 'Yesterday', items: [] },
            { title: 'Earlier', items: [] }
        ];

        const startIndex = (currentPage - 1) * pageSize;
        const normalizedQuery = !isMobile ? searchQuery.trim().toLowerCase() : '';
        const filteredNotifs = notifications.filter(notif => {
            if (notif.isRead) return false;
            if (isReferralNotification(notif)) return false; // shown in "New Referrals"
            if (normalizedQuery && !(notif.message || '').toLowerCase().includes(normalizedQuery)) {
                return false;
            }
            
            // For managers, we filter out items that have their own dedicated sections
            if (isManagerRole) {
                if (notif.type === 'security') return false;
                if (notif.message.includes('Field attendance violation')) return false;
                
                let meta = notif.metadata as any;
                if (typeof meta === 'string') {
                    try { meta = JSON.parse(meta); } catch(e) { meta = {}; }
                }
                const isTeamEvent = meta?.isTeamActivity || meta?.is_team_activity || 
                                    (notif.type !== 'direct_ping' && notif.type !== 'approval_request' && (
                                    notif.message.includes('punched in') || 
                                    notif.message.includes('punched out') || 
                                    notif.message.includes('checked in') || 
                                    notif.message.includes('checked out') || 
                                    notif.message.toLowerCase().includes('break')));
                return !isTeamEvent;
            }
            
            // For non-managers, show all unread notifications in Recent Updates
            return true;
        });
        const pagedNotifs = filteredNotifs.slice(startIndex, startIndex + pageSize);

        pagedNotifs.forEach(notif => {
            const date = parseISO(notif.createdAt);
            if (isToday(date)) groups[0].items.push(notif);
            else if (isYesterday(date)) groups[1].items.push(notif);
            else groups[2].items.push(notif);
        });

        return groups.filter(g => g.items.length > 0);
    }, [notifications, currentPage, pageSize, isMobile, searchQuery, isManagerRole]);

    const securityViolations = useMemo(() => {
        if (isHRRole) return [];
        return notifications.filter(n => {
            if (n.isRead) return false;
            const isSec = n.type === 'security' || n.message.includes('Field attendance violation');
            if (!isSec) return false;
            return isTeamMemberNotification(n);
        });
    }, [notifications, isHRRole, isTeamMemberNotification]);

    const teamActivityNotifications = useMemo(() => {
        return notifications.filter(n => {
            if (n.isRead) return false;
            let meta = n.metadata as any;
            if (typeof meta === 'string') {
                try { meta = JSON.parse(meta); } catch(e) { meta = {}; }
            }
            const isTeamEvent = meta?.isTeamActivity || meta?.is_team_activity || 
                   n.message.includes('punched in') || 
                   n.message.includes('punched out') || 
                   n.message.includes('checked in') || 
                   n.message.includes('checked out') || 
                   n.message.toLowerCase().includes('break');
            if (!isTeamEvent) return false;
            if (!isTeamMemberNotification(n)) return false;

            // Only show recent team activity (last 7 days) to avoid months-old punch logs flooding executive drawer
            if (n.createdAt) {
                const ageInDays = (Date.now() - new Date(n.createdAt).getTime()) / (1000 * 60 * 60 * 24);
                if (ageInDays > 7) return false;
            }
            return true;
        });
    }, [notifications, isTeamMemberNotification]);

    // Unread referral alerts (new referral / re-referral / unassigned summary), newest first
    const referralAlerts = useMemo(() =>
        notifications
            .filter(n => !n.isRead && isReferralNotification(n))
            .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [notifications]);

    // Candidates that have an unread referral alert → tagged "New" in the list
    const unreadReferralCandidateIds = useMemo(() => {
        const ids = new Set<string>();
        referralAlerts.forEach(n => {
            let m = n.metadata as any || {};
            if (typeof m === 'string') { try { m = JSON.parse(m); } catch { m = {}; } }
            if (m.candidateId) ids.add(m.candidateId);
            (m.candidateIds || []).forEach((id: string) => ids.add(id));
        });
        return ids;
    }, [referralAlerts]);
    const reReferralAlerts = referralAlerts.filter(n => {
        let m = n.metadata as any || {};
        if (typeof m === 'string') { try { m = JSON.parse(m); } catch { m = {}; } }
        return m.category === 'candidate_re_referral';
    });
    // Referrals count = the HR Call Queue's total (same source) for recruitment roles, else unread referral alerts
    const referralCount = canSeeReferralQueue ? newLeads.length : referralAlerts.length;
    const referralUnassigned = newLeads.filter(l => !l.assignedHrId).length;
    const referralOverdue = newLeads.filter(l => l.isOverdue).length;
    const showReferralSection = referralCount > 0 || reReferralAlerts.length > 0;

    // Quick actions on a referral row
    const assignLeadToMe = async (lead: ReferralLead, e: React.MouseEvent) => {
        e.stopPropagation();
        if (!user) return;
        setAssigningLeadId(lead.id);
        try {
            await hrmApi.assignHr([lead.id], user.id);
            setNewLeads(prev => prev.map(l => l.id === lead.id ? { ...l, assignedHrId: user.id, assignedHrName: user.name } : l));
        } catch (err) {
            console.warn('[Referrals] Assign to me failed:', err);
        } finally {
            setAssigningLeadId(null);
        }
    };
    const callLead = (lead: ReferralLead, e: React.MouseEvent) => {
        e.stopPropagation();
        if (!lead.candidateMobile) return;
        if ((window as any).__voipDialerReady) {
            window.dispatchEvent(new CustomEvent('voip:dial', { detail: { number: lead.candidateMobile, name: lead.candidateName } }));
        } else {
            window.location.href = `tel:${lead.candidateMobile}`;
        }
    };

    // Open a referred candidate and clear the alerts that pointed at them
    const openReferralLead = (candidateId: string) => {
        const related = referralAlerts.filter(n => {
            let m = n.metadata as any || {};
            if (typeof m === 'string') { try { m = JSON.parse(m); } catch { m = {}; } }
            return m.candidateId === candidateId;
        });
        if (related.length) markNotificationsAsRead(related.map(n => n.id));
        navigate(`/hrm/candidate/${candidateId}`);
        if (window.innerWidth < 768) onClose();
    };

    const filteredNotifCount = notifications.filter(notif => {
        if (notif.isRead) return false;
        if (isReferralNotification(notif)) return false; // shown in "New Referrals"
        const normalizedQuery = !isMobile ? searchQuery.trim().toLowerCase() : '';
        if (normalizedQuery && !(notif.message || '').toLowerCase().includes(normalizedQuery)) {
            return false;
        }
        if (isManagerRole) {
            if (notif.type === 'security') return false;
            if (notif.message.includes('Field attendance violation')) return false;
            
            let meta = notif.metadata as any;
            if (typeof meta === 'string') {
                try { meta = JSON.parse(meta); } catch(e) { meta = {}; }
            }
            const isTeamEvent = meta?.isTeamActivity || meta?.is_team_activity || 
                                (notif.type !== 'direct_ping' && notif.type !== 'approval_request' && (
                                notif.message.includes('punched in') || 
                                notif.message.includes('punched out') || 
                                notif.message.includes('checked in') || 
                                notif.message.includes('checked out') || 
                                notif.message.toLowerCase().includes('break')));
            return !isTeamEvent;
        }
        return true;
    }).length;
    const totalPages = Math.ceil(filteredNotifCount / pageSize);
    const securityTeamCount = securityViolations.length + teamActivityNotifications.length;
    const alertsCount = securityTeamCount;

    const isUserAdmin = user && isAdmin(user.role);
    const pendingCount = (isManagerRole 
        ? (unlockRequests.length + leaveRequests.length + extraWorkClaims.length + financeRequests.length + onboardingApprovals.length + inactiveEmployees.length + invoiceAlerts.length + (isUserAdmin ? reportAccessRequests.length : 0) + birthdayCandidates.length) 
        : invoiceAlerts.length) + onboardingQueue.length + leaveUnlockRequests.length;

    const visibleUnreadCount = useMemo(() => {
        if (isManagerRole) {
            // Exactly the sum of the tab counts, so the header and tabs always agree
            return pendingCount + referralCount + securityViolations.length + teamActivityNotifications.length + filteredNotifCount;
        }
        return Math.max(0, unreadCount - referralAlerts.length) + pendingCount + referralCount;
    }, [isManagerRole, pendingCount, referralCount, securityViolations.length, teamActivityNotifications.length, filteredNotifCount, unreadCount, referralAlerts.length]);

    if (!isOpen) return null;

    return (
        <div className={`notification-panel h-full w-full flex flex-col animate-slide-in-right ${isMobile ? 'bg-[#0A3D2E] pt-5' : 'bg-white'}`}>
            {/* Header */}
            <div className={`flex items-center justify-between px-5 py-4 border-b gap-3 ${isMobile ? 'bg-[#0A3D2E] border-white/10' : 'bg-white border-gray-100'}`}>
                <div className="flex items-center gap-2.5 min-w-0">
                    <h4 className={`font-bold text-lg leading-tight tracking-tight shrink-0 ${isMobile ? 'text-white' : 'text-gray-900'}`}>Notifications</h4>
                    {visibleUnreadCount > 0 && (
                        <span className={`px-2 py-0.5 text-[11px] rounded-full font-bold whitespace-nowrap shrink-0 ${
                            isMobile 
                            ? 'bg-accent text-[#041b0f] shadow-[0_0_10px_rgba(34,197,94,0.2)]' 
                            : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        }`}>
                            {visibleUnreadCount} to review
                        </span>
                    )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                    {/* Shield Health Check: Only required on mobile for background worker & battery whitelist */}
                    {isMobile && (
                        <button
                            onClick={() => setIsHealthModalOpen(true)}
                            className={`p-1.5 rounded-lg transition-colors shrink-0 ${
                                isDeviceRestricted 
                                    ? 'text-amber-400 bg-amber-400/10 hover:bg-amber-400/20' 
                                    : 'text-white/70 hover:text-white hover:bg-white/10'
                            }`}
                            title="Background Whitelist & Device Health Check"
                        >
                            <ShieldCheck className="h-4 w-4" />
                        </button>
                    )}
                    {visibleUnreadCount > 0 && (
                        <button
                            onClick={() => markAllAsRead()}
                            title="Marks notifications as read. Pending approvals and the referral queue stay until they are actioned."
                            className={`text-xs font-semibold px-2.5 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 ${
                                isMobile 
                                    ? 'text-accent hover:bg-white/10' 
                                    : 'text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 border border-emerald-200/80 shadow-2xs'
                            }`}
                        >
                            Mark all read
                        </button>
                    )}
                    <button
                        onClick={onClose}
                        aria-label="Close notifications"
                        className={`p-1.5 rounded-lg transition-colors shrink-0 ${isMobile ? 'text-white/70 hover:text-white hover:bg-white/10' : 'text-gray-400 hover:text-gray-600 hover:bg-gray-100'}`}
                    >
                        <X className="h-5 w-5" />
                    </button>
                </div>
            </div>

            {/* Background Whitelist Warning Banner if Restricted (Mobile Only) */}
            {isMobile && isDeviceRestricted && (
                <div 
                    onClick={() => setIsHealthModalOpen(true)}
                    className="px-5 py-2.5 bg-amber-500/10 border-b border-amber-500/20 text-amber-200 text-xs flex items-center justify-between cursor-pointer hover:bg-amber-500/20 transition-colors"
                >
                    <span className="flex items-center gap-2 font-medium">
                        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                        <span>Background Whitelist is <strong>OFF</strong> — Tap for 1-Tap Allow & Battery Usage</span>
                    </span>
                    <ChevronRight className="w-4 h-4 text-amber-400 shrink-0" />
                </div>
            )}

            {/* Web Triage Toolbar: Segmented Tabs + Search (Desktop/Web Only) */}
            {!isMobile && (
                <div className="px-4 pt-2.5 pb-3 border-b border-gray-100 bg-gray-50/60 space-y-2.5 shrink-0">
                    {/* Segmented Filter Tabs */}
                    <div className={`grid ${showReferralSection ? 'grid-cols-5' : 'grid-cols-4'} gap-1 p-1 rounded-xl bg-gray-200/70`} role="tablist">
                        {([
                            { id: 'all' as const, label: 'All', count: visibleUnreadCount },
                            { id: 'approvals' as const, label: 'Approvals', count: pendingCount },
                            ...(showReferralSection ? [{ id: 'referrals' as const, label: 'Referrals', count: referralCount }] : []),
                            { id: 'alerts' as const, label: 'Alerts', count: alertsCount },
                            { id: 'updates' as const, label: 'Updates', count: filteredNotifCount },
                        ]).map(tab => {
                            const isActive = webTab === tab.id;
                            return (
                                <button
                                    key={tab.id}
                                    type="button"
                                    role="tab"
                                    aria-selected={isActive}
                                    onClick={() => {
                                        setWebTab(tab.id);
                                        if (tab.id === 'updates') {
                                            setExpandedSections(prev => ({ ...prev, general: true }));
                                        }
                                    }}
                                    className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-[11px] font-semibold transition-all duration-150 ${
                                        isActive
                                            ? 'bg-white text-gray-900 shadow-xs'
                                            : 'text-gray-600 hover:text-gray-900'
                                    }`}
                                >
                                    <span className="truncate">{tab.label}</span>
                                    {tab.count > 0 && (
                                        <span className={`px-1.5 py-0.5 rounded-full text-[11px] font-bold tabular-nums ${
                                            isActive
                                                ? 'bg-emerald-50 text-emerald-700'
                                                : 'bg-gray-300/70 text-gray-700'
                                        }`}>
                                            {tab.count}
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>

                    {/* Compact Search */}
                    <div className="relative">
                        <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => {
                                setSearchQuery(e.target.value);
                                setCurrentPage(1);
                                if (e.target.value.trim() && !expandedSections.general) {
                                    setExpandedSections(prev => ({ ...prev, general: true }));
                                }
                            }}
                            placeholder="Search notifications, employees, sites..."
                            className="w-full h-8 pl-8 pr-8 text-xs bg-white border border-gray-200 rounded-lg text-gray-800 placeholder:text-gray-400 focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 transition-all"
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                onClick={() => {
                                    setSearchQuery('');
                                    setCurrentPage(1);
                                }}
                                aria-label="Clear search"
                                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-gray-400 hover:text-gray-600 hover:bg-gray-100"
                            >
                                <X className="w-3.5 h-3.5" />
                            </button>
                        )}
                    </div>
                </div>
            )}

            {/* Content */}
            <div 
                ref={scrollContainerRef}
                className={`flex-1 overflow-y-auto custom-scrollbar ${isMobile ? 'bg-[#0A3D2E]' : 'bg-white'}`}
            >
                {/* Pending Approvals Section */}
                {((isMobile && (pendingCount > 0 || securityViolations.length > 0 || teamActivityNotifications.length > 0 || showReferralSection)) || (!isMobile && ((webTab === 'all' && (pendingCount > 0 || alertsCount > 0 || showReferralSection)) || (webTab === 'approvals' && pendingCount > 0) || (webTab === 'referrals' && showReferralSection) || (webTab === 'alerts' && alertsCount > 0)))) && (
                    <div className={`border-b ${isMobile ? 'border-white/10 bg-gradient-to-b from-white/5 to-transparent' : 'border-gray-100 bg-white'}`}>
                        {(isMobile || ((webTab === 'all' || webTab === 'approvals') && pendingCount > 0)) && (
                        <div className={`${isMobile ? 'px-6 py-4' : 'px-5 pt-3.5 pb-2.5'} flex items-center justify-between`}>
                            <div className="flex items-center gap-2">
                                <div className={`p-1.5 rounded-lg ${isMobile ? 'bg-white/10 text-white/80' : 'bg-gray-100 text-gray-700'}`}>
                                    <Clock className="w-3.5 h-3.5" />
                                </div>
                                <h5 className={`text-[13px] font-bold tracking-tight ${isMobile ? 'text-white' : 'text-gray-900'}`}>
                                    {isManagerRole ? 'Pending approvals' : 'Important alerts'}
                                </h5>
                            </div>
                            <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full tabular-nums ${isMobile ? 'bg-amber-500 text-[#041b0f]' : 'bg-amber-50 text-amber-800 border border-amber-200'}`}>
                                {pendingCount}
                            </span>
                        </div>
                        )}

                        <div className={`${isMobile ? 'px-4 pb-4 space-y-3' : 'px-4 pb-3 space-y-2'}`}>
                            {(isMobile || webTab === 'all' || webTab === 'approvals') && (
                                <>
                            {/* Birthdays & Celebrations Dedicated Card */}
                            {birthdayCandidates.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${
                                    isMobile ? 'border-amber-500/30 bg-amber-500/5' : 'border-amber-200/90 bg-gradient-to-br from-amber-50/70 via-rose-50/30 to-amber-50/50 hover:shadow-md'
                                }`}>
                                    <button 
                                        onClick={() => toggleSection('birthdays')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent cursor-pointer"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${
                                                isMobile ? 'bg-amber-500/20 text-amber-400 shadow-[0_0_10px_rgba(245,158,11,0.2)]' : 'bg-gradient-to-r from-amber-500 to-rose-500 text-white shadow-sm'
                                            }`}>
                                                <Cake className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-black ${isMobile ? 'text-white' : 'text-gray-900'} flex items-center gap-1.5`}>
                                                    Birthdays & Celebrations
                                                    {birthdayCandidates.some(b => b.isToday) && (
                                                        <span className="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[11px] font-black uppercase tracking-wider animate-pulse">
                                                            TODAY 🎂
                                                        </span>
                                                    )}
                                                </p>
                                                <p className={`text-[11px] font-semibold ${isMobile ? 'text-amber-400' : 'text-amber-800/80'}`}>
                                                    {birthdayCandidates.filter(b => b.isToday).length > 0 
                                                        ? `${birthdayCandidates.filter(b => b.isToday).length} today • ${birthdayCandidates.filter(b => !b.isToday).length} upcoming`
                                                        : `${birthdayCandidates.length} upcoming this month`}
                                                </p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${
                                                isMobile ? 'bg-amber-500 text-black shadow-[0_0_10px_rgba(245,158,11,0.4)]' : 'bg-amber-100 text-amber-800 border border-amber-300'
                                            }`}>
                                                {birthdayCandidates.length}
                                            </span>
                                            {expandedSections.birthdays ? (
                                                <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-400'}`} />
                                            ) : (
                                                <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-400'}`} />
                                            )}
                                        </div>
                                    </button>

                                    {expandedSections.birthdays && (
                                        <div className={`p-3 space-y-2.5 border-t ${isMobile ? 'border-amber-500/10' : 'border-amber-200/50'}`}>
                                            {birthdayCandidates.map(candidate => (
                                                <div 
                                                    key={candidate.id}
                                                    className={`rounded-xl p-3 border transition-all ${
                                                        candidate.isToday
                                                            ? isMobile ? 'bg-amber-500/15 border-amber-500/40' : 'bg-white border-amber-300 shadow-sm'
                                                            : isMobile ? 'bg-black/20 border-white/5' : 'bg-white/80 border-amber-100'
                                                    }`}
                                                >
                                                    <div className="flex items-center gap-3 mb-2.5">
                                                        <div className="overflow-hidden rounded-full flex-shrink-0 w-9 h-9 border border-amber-300 shadow-2xs">
                                                            <ProfilePlaceholder 
                                                                className="w-9 h-9"
                                                                photoUrl={candidate.photoUrl}
                                                                seed={candidate.id}
                                                            />
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <div className="flex items-center justify-between">
                                                                <p className={`text-xs font-black truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>
                                                                    {candidate.name}
                                                                </p>
                                                                <span className={`text-[11px] font-black uppercase px-2 py-0.5 rounded-full ${
                                                                    candidate.isToday
                                                                        ? 'bg-rose-500 text-white shadow-2xs animate-bounce'
                                                                        : candidate.isTomorrow
                                                                            ? 'bg-amber-500/20 text-amber-700 border border-amber-400/40'
                                                                            : 'bg-gray-100 text-gray-600'
                                                                }`}>
                                                                    {candidate.formattedDate}
                                                                </span>
                                                            </div>
                                                            <p className={`text-[11px] truncate ${isMobile ? 'text-white/60' : 'text-gray-500'}`}>
                                                                {candidate.roleId} • {candidate.locationName}
                                                            </p>
                                                        </div>
                                                    </div>

                                                    {/* 1-Tap Wish Button */}
                                                    <div className="flex gap-2">
                                                        <button
                                                            type="button"
                                                            className="flex-1 h-7 rounded-lg text-[11px] font-black uppercase tracking-wider text-white bg-gradient-to-r from-amber-500 via-orange-500 to-rose-500 hover:from-amber-600 hover:to-rose-600 shadow-xs flex items-center justify-center gap-1.5 transition active:scale-95 cursor-pointer"
                                                            onClick={() => {
                                                                window.dispatchEvent(new CustomEvent('open_send_birthday_wish', {
                                                                    detail: {
                                                                        celebrantId: candidate.id,
                                                                        celebrantName: candidate.name,
                                                                        celebrantPhoto: candidate.photoUrl,
                                                                        celebrantRole: candidate.roleId
                                                                    }
                                                                }));
                                                                if (window.innerWidth < 768) onClose();
                                                            }}
                                                        >
                                                            <Cake className="w-3.5 h-3.5" />
                                                            {candidate.isToday ? 'Wish Happy Birthday 🎂' : 'Send Advance Wish 🎈'}
                                                        </button>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Leave Requests */}
                            {leaveRequests.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-white/10 bg-transparent' : 'border-orange-100 bg-white hover:shadow-md'}`}>
                                    <button 
                                        onClick={() => toggleSection('leaves')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-orange-500/20 text-orange-400' : 'bg-orange-100 text-orange-600'}`}>
                                                <Calendar className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>Leave Requests</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-gray-500'}`}>Approvals needed</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-orange-500 text-black shadow-[0_0_10px_rgba(249,115,22,0.4)]' : 'bg-orange-100 text-orange-700'}`}>
                                                {leaveRequests.length}
                                            </span>
                                            {expandedSections.leaves ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-400'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-400'}`} />}
                                        </div>
                                    </button>
                                    
                                    {expandedSections.leaves && (
                                        <div className={`p-3 space-y-3 border-t ${isMobile ? 'border-white/5' : 'border-orange-100/50'}`}>
                                            <div className="flex items-center gap-2 px-1 py-1">
                                                <AlertTriangle className="w-3.5 h-3.5 text-amber-500 animate-pulse" />
                                                <span className={`text-[11px] font-black uppercase tracking-wider ${isMobile ? 'text-amber-400' : 'text-amber-700'}`}>
                                                    Attention: Leave Verification
                                                </span>
                                            </div>
                                            {leaveRequests.map(req => (
                                                <div key={req.id} className={`rounded-xl p-3 border ${isMobile ? 'bg-black/20 border-white/5' : 'bg-orange-50/30 border-orange-100'}`}>
                                                    <div className="flex items-center gap-3 mb-3">
                                                        <div className={`overflow-hidden rounded-lg flex-shrink-0 w-8 h-8 ${isMobile ? 'bg-white/10' : 'bg-gray-100'}`}>
                                                            <ProfilePlaceholder 
                                                                className="w-8 h-8"
                                                                photoUrl={req.userPhotoUrl}
                                                                seed={req.userId}
                                                            />
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <div className="flex items-center justify-between">
                                                                <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>{req.userName}</p>
                                                                <span className={`text-[11px] font-black uppercase px-1.5 py-0.5 rounded bg-orange-500/10 text-orange-500 border border-orange-500/20`}>{req.leaveType}</span>
                                                            </div>
                                                            <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-orange-700/60'}`}>
                                                                {format(parseISO(req.startDate), 'dd MMM')} - {format(parseISO(req.endDate), 'dd MMM')}
                                                            </p>
                                                        </div>
                                                    </div>
                                                    <div className={`rounded-lg p-2.5 border mb-3 ${isMobile ? 'bg-black/20 border-white/5' : 'bg-white border-orange-100/50'}`}>
                                                        <p className={`text-[11px] italic leading-relaxed ${isMobile ? 'text-white/70' : 'text-gray-700'}`}>"{req.reason}"</p>
                                                    </div>
                                                    <div className="flex gap-2">
                                                        <Button 
                                                            size="sm" 
                                                            variant="outline"
                                                            className={`flex-1 text-[11px] uppercase font-bold h-8 ${isMobile ? 'border-white/10 text-white hover:bg-white/5' : 'border-orange-200 text-orange-700 hover:bg-orange-50'}`}
                                                            onClick={() => {
                                                                onClose();
                                                                navigate(`/hr/leave-management?employeeId=${req.userId}`);
                                                            }}
                                                        >
                                                            <FileText className="w-3 h-3 mr-1" /> Direct
                                                        </Button>
                                                        <Button 
                                                            size="sm" 
                                                            disabled={isActionLoading === req.id}
                                                            className="flex-1 bg-orange-600 hover:bg-orange-700 border-none text-[11px] uppercase font-bold h-8 shadow-lg shadow-orange-900/20"
                                                            onClick={() => handleRespondToLeave(req.id, req.status === 'pending_hr_confirmation' ? 'confirm' : 'approve')}
                                                        >
                                                            <CheckCircle className="w-3 h-3 mr-1" /> {req.status === 'pending_hr_confirmation' ? 'Confirm' : 'Approve'}
                                                        </Button>
                                                        <Button 
                                                            size="sm" 
                                                            variant="outline"
                                                            disabled={isActionLoading === req.id}
                                                            className={`flex-1 text-[11px] uppercase font-bold h-8 ${isMobile ? 'border-white/10 text-white hover:bg-white/5' : 'border-orange-200 text-orange-700 hover:bg-orange-50'}`}
                                                            onClick={() => handleRespondToLeave(req.id, 'reject')}
                                                        >
                                                            <XCircle className="w-3 h-3 mr-1" /> Reject
                                                        </Button>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* OT Requests (Dedicated Overtime Approval Flow) */}
                            {otRequests.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-white/10 bg-transparent' : 'border-indigo-100 bg-white hover:shadow-md'}`}>
                                    <button 
                                        onClick={() => toggleSection('otRequests')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-indigo-500/20 text-indigo-400' : 'bg-indigo-100 text-indigo-600'}`}>
                                                <Clock className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>OT Requests</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-gray-500'}`}>Approvals needed</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-indigo-500 text-white shadow-[0_0_10px_rgba(99,102,241,0.4)]' : 'bg-indigo-100 text-indigo-700'}`}>
                                                {otRequests.length}
                                            </span>
                                            {expandedSections.otRequests ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>
                                    
                                    {expandedSections.otRequests && (
                                        <div className={`p-3 space-y-3 border-t ${isMobile ? 'border-white/5' : 'border-indigo-100/50'}`}>
                                            <div className="flex items-center gap-2 px-1 py-1">
                                                <AlertTriangle className="w-3.5 h-3.5 text-amber-500 animate-pulse" />
                                                <span className={`text-[11px] font-black uppercase tracking-wider ${isMobile ? 'text-amber-400' : 'text-amber-700'}`}>
                                                    Attention: Overtime Approval Required
                                                </span>
                                            </div>
                                            {otRequests.map(claim => (
                                                <div key={claim.id} className={`rounded-xl p-3 border ${isMobile ? 'bg-black/20 border-white/5' : 'bg-indigo-50/30 border-indigo-100'}`}>
                                                    <div className="flex items-center gap-3 mb-3">
                                                        <div className={`overflow-hidden rounded-lg flex-shrink-0 w-8 h-8 ${isMobile ? 'bg-white/10' : 'bg-gray-100'}`}>
                                                            <ProfilePlaceholder 
                                                                className="w-8 h-8"
                                                                photoUrl={claim.userPhotoUrl}
                                                                seed={claim.userId}
                                                            />
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <div className="flex items-center justify-between">
                                                                <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>{claim.userName}</p>
                                                                <span className={`text-[11px] font-black uppercase px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-500 border border-indigo-500/20`}>SITE OT</span>
                                                            </div>
                                                            <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-indigo-700/60'}`}>
                                                                {format(parseISO(claim.workDate), 'dd MMM yyyy')} {claim.hoursWorked ? `· ${claim.hoursWorked} hrs` : ''}
                                                            </p>
                                                        </div>
                                                    </div>
                                                    <div className={`rounded-lg p-2.5 border mb-3 ${isMobile ? 'bg-black/20 border-white/5' : 'bg-white border-indigo-100/50'}`}>
                                                        <p className={`text-[11px] italic leading-relaxed ${isMobile ? 'text-white/70' : 'text-gray-700'}`}>"{claim.reason}"</p>
                                                    </div>
                                                    <div className="flex gap-2">
                                                        <Button 
                                                            size="sm" 
                                                            disabled={isActionLoading === claim.id}
                                                            className="flex-1 bg-indigo-600 hover:bg-indigo-700 border-none text-[11px] uppercase font-bold h-8 shadow-lg shadow-indigo-900/20"
                                                            onClick={() => handleRespondToClaim(claim.id, 'approve')}
                                                        >
                                                            <CheckCircle className="w-3 h-3 mr-1" /> Approve
                                                        </Button>
                                                        <Button 
                                                            size="sm" 
                                                            variant="outline"
                                                            disabled={isActionLoading === claim.id}
                                                            className={`flex-1 text-[11px] uppercase font-bold h-8 ${isMobile ? 'border-white/10 text-white hover:bg-white/5' : 'border-indigo-200 text-indigo-700 hover:bg-indigo-50'}`}
                                                            onClick={() => handleRespondToClaim(claim.id, 'reject')}
                                                        >
                                                            <XCircle className="w-3 h-3 mr-1" /> Reject
                                                        </Button>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Leave approval month-lock unlock requests (admins & directors) */}
                            {leaveUnlockRequests.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-white/10 bg-transparent' : 'border-amber-100 bg-white hover:shadow-md'}`}>
                                    <button 
                                        onClick={() => toggleSection('leaveUnlocks')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-amber-500/20 text-amber-400' : 'bg-amber-100 text-amber-600'}`}>
                                                <Lock className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>Leave Approval Unlocks</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-gray-500'}`}>Unlock a locked month for 48 hours</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-amber-500 text-black' : 'bg-amber-100 text-amber-700'}`}>
                                                {leaveUnlockRequests.length}
                                            </span>
                                            {expandedSections.leaveUnlocks ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>

                                    {expandedSections.leaveUnlocks && (
                                        <div className={`p-3 space-y-3 border-t ${isMobile ? 'border-white/5' : 'border-amber-100/50'}`}>
                                            {leaveUnlockRequests.map(req => (
                                                <div key={req.id} className={`rounded-xl p-3 border ${isMobile ? 'bg-black/20 border-white/5' : 'bg-amber-50/30 border-amber-100'}`}>
                                                    <div className="flex items-center gap-3 mb-3">
                                                        <div className={`overflow-hidden rounded-lg flex-shrink-0 w-8 h-8 ${isMobile ? 'bg-white/10' : 'bg-gray-100'}`}>
                                                            <ProfilePlaceholder className="w-8 h-8" photoUrl={req.requesterPhotoUrl || undefined} seed={req.requestedBy} />
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <div className="flex items-center justify-between gap-2">
                                                                <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>{req.requesterName}</p>
                                                                <span className="text-[11px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 border border-amber-500/20 whitespace-nowrap">{formatLockMonth(req.lockMonth)}</span>
                                                            </div>
                                                            <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-amber-700/60'}`}>{formatDistanceToNow(parseISO(req.createdAt), { addSuffix: true })}</p>
                                                        </div>
                                                    </div>
                                                    <div className={`rounded-lg p-2.5 border mb-3 ${isMobile ? 'bg-black/20 border-white/5' : 'bg-white border-amber-100/50'}`}>
                                                        <p className={`text-[11px] italic leading-relaxed ${isMobile ? 'text-white/70' : 'text-gray-700'}`}>"{req.reason}"</p>
                                                    </div>
                                                    <div className="flex gap-2">
                                                        <Button 
                                                            size="sm" 
                                                            disabled={isActionLoading === req.id}
                                                            className="flex-1 bg-emerald-600 hover:bg-emerald-700 border-none text-[11px] uppercase font-bold h-8"
                                                            onClick={() => handleRespondToLeaveUnlock(req.id, 'approved')}
                                                        >
                                                            <CheckCircle className="w-3 h-3 mr-1" /> Unlock 48h
                                                        </Button>
                                                        <Button 
                                                            size="sm" 
                                                            variant="outline"
                                                            disabled={isActionLoading === req.id}
                                                            className={`flex-1 text-[11px] uppercase font-bold h-8 ${isMobile ? 'border-white/10 text-white hover:bg-white/5' : 'border-amber-200 text-amber-700 hover:bg-amber-50'}`}
                                                            onClick={() => handleRespondToLeaveUnlock(req.id, 'rejected')}
                                                        >
                                                            <XCircle className="w-3 h-3 mr-1" /> Reject
                                                        </Button>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Attendance Unlock Requests */}
                            {unlockRequests.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-white/10 bg-transparent' : 'border-emerald-100 bg-white hover:shadow-md'}`}>
                                    <button 
                                        onClick={() => toggleSection('unlocks')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-emerald-500/20 text-emerald-400' : 'bg-emerald-100 text-emerald-600'}`}>
                                                <MapPin className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>Punch In Requests</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-gray-500'}`}>Approvals needed</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-emerald-500 text-black shadow-[0_0_10px_rgba(16,185,129,0.4)]' : 'bg-emerald-100 text-emerald-700'}`}>
                                                {unlockRequests.length}
                                            </span>
                                            {expandedSections.unlocks ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>
                                    
                                    {expandedSections.unlocks && (
                                        <div className={`p-3 space-y-3 border-t ${isMobile ? 'border-white/5' : 'border-emerald-100/50'}`}>
                                            <div className="flex items-center gap-2 px-1 py-1">
                                                <AlertTriangle className="w-3.5 h-3.5 text-amber-500 animate-pulse" />
                                                <span className={`text-[11px] font-black uppercase tracking-wider ${isMobile ? 'text-amber-400' : 'text-amber-700'}`}>
                                                    Attention: Approval Required
                                                </span>
                                            </div>
                                            {unlockRequests.map(req => (
                                                <div key={req.id} className={`rounded-xl p-3 border ${isMobile ? 'bg-black/20 border-white/5' : 'bg-emerald-50/30 border-emerald-100'}`}>
                                                    <div className="flex items-center gap-3 mb-3">
                                                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${isMobile ? 'bg-emerald-500/20 text-emerald-400' : 'bg-emerald-100 text-emerald-600'}`}>
                                                            <UserPlus className="w-4 h-4" />
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <div className="flex items-center justify-between">
                                                                <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>{req.userName}</p>
                                                                <span className={`text-[11px] font-black uppercase px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-500 border border-emerald-500/20`}>Unlock</span>
                                                            </div>
                                                            <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-emerald-700/60'}`}>{formatDistanceToNow(parseISO(req.requestedAt), { addSuffix: true })}</p>
                                                        </div>
                                                    </div>
                                                    <div className={`rounded-lg p-2.5 border mb-3 ${isMobile ? 'bg-black/20 border-white/5' : 'bg-white border-emerald-100/50'}`}>
                                                        <p className={`text-[11px] italic leading-relaxed ${isMobile ? 'text-white/70' : 'text-gray-700'}`}>"{req.reason}"</p>
                                                    </div>
                                                    <div className="flex gap-2">
                                                        <Button 
                                                            size="sm" 
                                                            disabled={isActionLoading === req.id}
                                                            className="flex-1 bg-emerald-600 hover:bg-emerald-700 border-none text-[11px] uppercase font-bold h-8 shadow-lg shadow-emerald-900/20"
                                                            onClick={() => handleRespondToUnlock(req.id, 'approved')}
                                                        >
                                                            <CheckCircle className="w-3 h-3 mr-1" /> Approve
                                                        </Button>
                                                        <Button 
                                                            size="sm" 
                                                            variant="outline"
                                                            disabled={isActionLoading === req.id}
                                                            className={`flex-1 text-[11px] uppercase font-bold h-8 ${isMobile ? 'border-white/10 text-white hover:bg-white/5' : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'}`}
                                                            onClick={() => handleRespondToUnlock(req.id, 'rejected')}
                                                        >
                                                            <XCircle className="w-3 h-3 mr-1" /> Reject
                                                        </Button>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Extra Work Claims (Comp Off / Non-OT Claims) */}
                            {otherClaims.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-white/10 bg-transparent' : 'border-blue-100 bg-white hover:shadow-md'}`}>
                                    <button 
                                        onClick={() => toggleSection('claims')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-blue-500/20 text-blue-400' : 'bg-blue-100 text-blue-600'}`}>
                                                <FileText className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>Extra Work Claims</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-gray-500'}`}>Review claims</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-blue-500 text-black shadow-[0_0_10px_rgba(59,130,246,0.4)]' : 'bg-blue-100 text-blue-700'}`}>
                                                {otherClaims.length}
                                            </span>
                                            {expandedSections.claims ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>
                                    
                                    {expandedSections.claims && (
                                        <div className={`p-3 space-y-3 border-t ${isMobile ? 'border-white/5' : 'border-blue-100/50'}`}>
                                            <div className="flex items-center gap-2 px-1 py-1">
                                                <AlertTriangle className="w-3.5 h-3.5 text-amber-500 animate-pulse" />
                                                <span className={`text-[11px] font-black uppercase tracking-wider ${isMobile ? 'text-amber-400' : 'text-amber-700'}`}>
                                                    Attention: Extra Work Review
                                                </span>
                                            </div>
                                            {otherClaims.map(claim => (
                                                <div key={claim.id} className={`rounded-xl p-3 border ${isMobile ? 'bg-black/20 border-white/5' : 'bg-blue-50/30 border-blue-100'}`}>
                                                    <div className="flex items-center gap-3 mb-3">
                                                        <div className={`overflow-hidden rounded-lg flex-shrink-0 w-8 h-8 ${isMobile ? 'bg-white/10' : 'bg-gray-100'}`}>
                                                            <ProfilePlaceholder 
                                                                className="w-8 h-8"
                                                                photoUrl={claim.userPhotoUrl}
                                                                seed={claim.userId}
                                                            />
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <div className="flex items-center justify-between">
                                                                <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>{claim.userName}</p>
                                                                <span className={`text-[11px] font-black uppercase px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-500 border border-blue-500/20`}>{claim.claimType}</span>
                                                            </div>
                                                            <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-blue-700/60'}`}>{format(parseISO(claim.workDate), 'dd MMM yyyy')}</p>
                                                        </div>
                                                    </div>
                                                    <div className={`rounded-lg p-2.5 border mb-3 ${isMobile ? 'bg-black/20 border-white/5' : 'bg-white border-blue-100/50'}`}>
                                                        <p className={`text-[11px] italic leading-relaxed ${isMobile ? 'text-white/70' : 'text-gray-700'}`}>"{claim.reason}"</p>
                                                    </div>
                                                    <div className="flex gap-2">
                                                        <Button 
                                                            size="sm" 
                                                            disabled={isActionLoading === claim.id}
                                                            className="flex-1 bg-blue-600 hover:bg-blue-700 border-none text-[11px] uppercase font-bold h-8 shadow-lg shadow-blue-900/20"
                                                            onClick={() => handleRespondToClaim(claim.id, 'approve')}
                                                        >
                                                            <CheckCircle className="w-3 h-3 mr-1" /> Approve
                                                        </Button>
                                                        <Button 
                                                            size="sm" 
                                                            variant="outline"
                                                            disabled={isActionLoading === claim.id}
                                                            className={`flex-1 text-[11px] uppercase font-bold h-8 ${isMobile ? 'border-white/10 text-white hover:bg-white/5' : 'border-blue-200 text-blue-700 hover:bg-blue-50'}`}
                                                            onClick={() => handleRespondToClaim(claim.id, 'reject')}
                                                        >
                                                            <XCircle className="w-3 h-3 mr-1" /> Reject
                                                        </Button>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Finance Requests */}
                            {financeRequests.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-white/10 bg-transparent' : 'border-rose-100 bg-white hover:shadow-md'}`}>
                                    <button 
                                        onClick={() => toggleSection('finance')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-rose-500/20 text-rose-400' : 'bg-rose-100 text-rose-600'}`}>
                                                <IndianRupee className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>Tracker Updates</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-gray-500'}`}>Review updates</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-rose-500 text-black shadow-[0_0_10px_rgba(244,63,94,0.4)]' : 'bg-rose-100 text-rose-700'}`}>
                                                {financeRequests.length}
                                            </span>
                                            {expandedSections.finance ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>
                                    
                                    {expandedSections.finance && (
                                        <div className={`p-3 space-y-3 border-t ${isMobile ? 'border-white/5' : 'border-rose-100/50'}`}>
                                            <div className="flex items-center gap-2 px-1 py-1">
                                                <AlertTriangle className="w-3.5 h-3.5 text-amber-500 animate-pulse" />
                                                <span className={`text-[11px] font-black uppercase tracking-wider ${isMobile ? 'text-amber-400' : 'text-amber-700'}`}>
                                                    Attention: Tracker Approval Required
                                                </span>
                                            </div>
                                            {financeRequests.map(req => (
                                                <div key={req.id} className={`rounded-xl p-3 border ${isMobile ? 'bg-black/20 border-white/5' : 'bg-rose-50/30 border-rose-100'}`}>
                                                    <div className="flex items-center gap-3 mb-3">
                                                        <div className={`overflow-hidden rounded-lg flex-shrink-0 w-8 h-8 ${isMobile ? 'bg-white/10' : 'bg-gray-100'}`}>
                                                            <ProfilePlaceholder 
                                                                className="w-8 h-8"
                                                                seed={req.createdBy}
                                                            />
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <div className="flex items-center justify-between">
                                                                <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>{req.createdByName}</p>
                                                                <span className={`text-[11px] font-black uppercase px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-500 border border-rose-500/20`}>Tracker</span>
                                                            </div>
                                                            <div className="flex items-center justify-between mt-0.5">
                                                                <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-rose-700/60'}`}>
                                                                    {req.createdByRole ? (
                                                                        <span className="uppercase tracking-tighter mr-2">{req.createdByRole.replace('_', ' ')}</span>
                                                                    ) : null}
                                                                    {req.createdAt && format(parseISO(req.createdAt), 'dd MMM, hh:mm a')}
                                                                </p>
                                                                <span className="text-[11px] font-bold text-gray-900">
                                                                    ₹{(req.totalBilledAmount || (req.billedAmount + req.billedManagementFee)).toLocaleString()}
                                                                </span>
                                                            </div>
                                                        </div>
                                                    </div>
                                                    <div className={`rounded-lg p-2.5 border mb-3 ${isMobile ? 'bg-black/20 border-white/5' : 'bg-white border-rose-100/50'}`}>
                                                      <p className={`text-[11px] font-bold ${isMobile ? 'text-white/90' : 'text-gray-900'}`}>{req.siteName}</p>
                                                      <p className={`text-[11px] italic leading-relaxed ${isMobile ? 'text-white/70' : 'text-gray-600'}`}>{req.remarks || 'No remarks provided'}</p>
                                                    </div>
                                                    <div className="flex gap-2">
                                                        <Button 
                                                            size="sm" 
                                                            disabled={isActionLoading === req.id}
                                                            className="flex-1 bg-rose-600 hover:bg-rose-700 border-none text-[11px] uppercase font-bold h-8 shadow-lg shadow-rose-900/20"
                                                            onClick={() => handleRespondToFinance(req.id, 'approved')}
                                                        >
                                                            <CheckCircle className="w-3 h-3 mr-1" /> Approve
                                                        </Button>
                                                        <Button 
                                                            size="sm" 
                                                            variant="outline"
                                                            disabled={isActionLoading === req.id}
                                                            className={`flex-1 text-[11px] uppercase font-bold h-8 ${isMobile ? 'border-white/10 text-white hover:bg-white/5' : 'border-rose-200 text-rose-700 hover:bg-rose-50'}`}
                                                            onClick={() => handleRespondToFinance(req.id, 'rejected')}
                                                        >
                                                            <XCircle className="w-3 h-3 mr-1" /> Reject
                                                        </Button>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Report Access Requests */}
                            {isUserAdmin && reportAccessRequests.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-white/10 bg-transparent' : 'border-emerald-100 bg-white hover:shadow-md'}`}>
                                    <button 
                                        onClick={() => toggleSection('reportAccess')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-emerald-500/20 text-emerald-400' : 'bg-emerald-100 text-emerald-600'}`}>
                                                <Key className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>Report Access Requests</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-gray-500'}`}>Approvals needed</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-emerald-500 text-black shadow-[0_0_10px_rgba(16,185,129,0.4)]' : 'bg-emerald-100 text-emerald-700'}`}>
                                                {reportAccessRequests.filter(r => r.status === 'Pending').length}
                                            </span>
                                            {expandedSections.reportAccess ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>
                                    
                                    {expandedSections.reportAccess && (
                                        <div className={`p-3 space-y-3 border-t ${isMobile ? 'border-white/5' : 'border-emerald-100/50'}`}>
                                            <div className="flex items-center gap-2 px-1 py-1">
                                                <AlertTriangle className="w-3.5 h-3.5 text-amber-500 animate-pulse" />
                                                <span className={`text-[11px] font-black uppercase tracking-wider ${isMobile ? 'text-amber-400' : 'text-amber-700'}`}>
                                                    Attention: Report Unlock Required
                                                </span>
                                            </div>
                                            {reportAccessRequests.map(req => (
                                                <div key={req.id} className={`rounded-xl p-3 border ${isMobile ? 'bg-black/20 border-white/5' : 'bg-emerald-50/30 border-emerald-100'}`}>
                                                    <div className="flex items-center gap-3 mb-3">
                                                        <div className="flex-1 min-w-0">
                                                            <div className="flex items-center justify-between">
                                                                <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>{req.requestedByName || 'Employee'}</p>
                                                                <span className={`text-[11px] font-black uppercase px-1.5 py-0.5 rounded ${req.status === 'Approved' ? 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20' : req.status === 'Rejected' ? 'bg-rose-500/10 text-rose-500 border border-rose-500/20' : 'bg-amber-500/10 text-amber-500 border border-amber-500/20'}`}>
                                                                    {req.status}
                                                                </span>
                                                            </div>
                                                            <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-emerald-700/60'}`}>{req.title}</p>
                                                        </div>
                                                    </div>

                                                    {/* Reason/Comments for Request */}
                                                    <div className={`rounded-lg p-2.5 border mb-3 ${isMobile ? 'bg-black/20 border-white/5' : 'bg-white border-emerald-100/50'}`}>
                                                        <p className={`text-[11px] italic leading-relaxed ${isMobile ? 'text-white/70' : 'text-gray-700'}`}>
                                                            "{(req.status === 'Pending' ? req.comments : extractReason(req.comments)) || 'No reason provided'}"
                                                        </p>
                                                    </div>

                                                    {req.status === 'Pending' ? (
                                                        <div className="flex gap-2">
                                                            <Button 
                                                                size="sm" 
                                                                disabled={isActionLoading === req.id}
                                                                className="flex-1 bg-emerald-600 hover:bg-emerald-700 border-none text-[11px] uppercase font-bold h-8 shadow-lg shadow-emerald-900/20"
                                                                onClick={() => handleRespondToReportAccess(req.id, 'Approved')}
                                                            >
                                                                Approve
                                                            </Button>
                                                            <Button 
                                                                size="sm" 
                                                                variant="outline"
                                                                disabled={isActionLoading === req.id}
                                                                className={`flex-1 text-[11px] uppercase font-bold h-8 ${isMobile ? 'border-white/10 text-white hover:bg-white/5' : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'}`}
                                                                onClick={() => handleRejectClick(req.id)}
                                                            >
                                                                Reject
                                                            </Button>
                                                        </div>
                                                    ) : req.status === 'Approved' ? (
                                                        <div className="space-y-3">
                                                            <div className="p-2.5 bg-emerald-500/5 border border-emerald-500/10 rounded-xl flex items-center justify-between">
                                                                <div className="text-left">
                                                                    <p className="text-[11px] uppercase font-bold tracking-wider text-emerald-500/70">Passcode</p>
                                                                    <p className="text-sm font-black text-emerald-500 font-mono tracking-widest">
                                                                        {extractPasscode(req.comments) || generateDeterministicPasscode(req.id)}
                                                                    </p>
                                                                </div>
                                                                <Button 
                                                                    size="sm"
                                                                    className="bg-emerald-600 hover:bg-emerald-700 text-[11px] uppercase font-bold h-7 py-0 px-3 border-none text-white"
                                                                    onClick={() => handleSharePasscode(req)}
                                                                >
                                                                    Share / Send
                                                                </Button>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <div className="p-2 bg-rose-500/5 border border-rose-500/10 rounded-xl">
                                                            <p className="text-[11px] uppercase font-bold tracking-wider text-rose-500/70">Rejection Reason</p>
                                                            <p className="text-xs text-rose-500 font-medium italic">
                                                                {req.comments?.split('|')[0] || 'Rejected'}
                                                            </p>
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* HR Onboarding queue - submitted, awaiting document verification */}
                            {onboardingQueue.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-indigo-500/30 bg-indigo-500/5' : 'border-indigo-100 bg-white hover:shadow-md'}`}>
                                    <button
                                        onClick={() => toggleSection('onboardingQueue')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-indigo-500/20 text-indigo-300' : 'bg-indigo-100 text-indigo-600'}`}>
                                                <FileText className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>Awaiting Verification</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-indigo-300' : 'text-indigo-500'}`}>New enrollments — verify documents</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-indigo-500 text-white' : 'bg-indigo-100 text-indigo-700'}`}>
                                                {onboardingQueue.length}
                                            </span>
                                            {expandedSections.onboardingQueue ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>

                                    {expandedSections.onboardingQueue && (
                                        <div className={`p-3 space-y-2 border-t ${isMobile ? 'border-indigo-500/10' : 'border-indigo-100/50'}`}>
                                            {onboardingQueue.map(sub => {
                                                const candidateName = `${getFullName(sub.personal)}`.trim() || 'Candidate';
                                                const siteName = sub.organizationName || (sub.organization as any)?.organizationName || '';
                                                const designation = (sub.organization as any)?.designation || '';
                                                const submittedAt = sub.createdAt || (sub as any)?.created_at;
                                                const wasRejected = !!(sub.rejectedAt || (sub as any)?.rejected_at);
                                                return (
                                                    <div key={sub.id} className={`rounded-xl p-3 border ${isMobile ? 'bg-black/20 border-white/5' : 'bg-indigo-50/30 border-indigo-100'}`}>
                                                        <div className="flex items-start justify-between gap-2 mb-2">
                                                            <div className="min-w-0">
                                                                <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>{candidateName}</p>
                                                                <p className={`text-[11px] truncate ${isMobile ? 'text-white/50' : 'text-indigo-700/60'}`}>
                                                                    {designation}{siteName ? ` · ${siteName}` : ''}
                                                                </p>
                                                            </div>
                                                            {wasRejected && (
                                                                <span className="shrink-0 text-[11px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 border border-amber-500/20">
                                                                    Resubmitted
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="flex items-center justify-between gap-2">
                                                            <span className={`text-[11px] ${isMobile ? 'text-white/40' : 'text-gray-500'}`}>
                                                                {submittedAt ? `Submitted ${formatDistanceToNow(parseISO(submittedAt), { addSuffix: true })}` : ''}
                                                            </span>
                                                            <Button
                                                                size="sm"
                                                                className="bg-indigo-600 hover:bg-indigo-700 border-none text-[11px] uppercase font-bold h-7 px-3"
                                                                onClick={() => {
                                                                    onClose();
                                                                    navigate(`/onboarding/add/review?id=${sub.id}`);
                                                                }}
                                                            >
                                                                <CheckCircle className="w-3 h-3 mr-1" /> Verify
                                                            </Button>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Onboarding Approvals - AI Verified, pending FCU acknowledgment */}
                            {onboardingApprovals.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-teal-500/30 bg-teal-500/5' : 'border-teal-100 bg-white hover:shadow-md'}`}>
                                    <button 
                                        onClick={() => toggleSection('onboarding')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-teal-500/20 text-teal-400 shadow-[0_0_10px_rgba(20,184,166,0.2)]' : 'bg-teal-100 text-teal-600'}`}>
                                                <UserPlus className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>Onboarding Approvals</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-teal-400' : 'text-teal-500'}`}>AI Verified — Acknowledge for FCU</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-teal-500 text-white shadow-[0_0_10px_rgba(20,184,166,0.4)]' : 'bg-teal-100 text-teal-700'}`}>
                                                {onboardingApprovals.length}
                                            </span>
                                            {expandedSections.onboarding ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>
                                    
                                    {expandedSections.onboarding && (
                                        <div className={`p-3 space-y-3 border-t ${isMobile ? 'border-teal-500/10' : 'border-teal-100/50'}`}>
                                            <div className="flex items-center gap-2 px-1 py-1">
                                                <CheckCircle className="w-3.5 h-3.5 text-teal-500" />
                                                <span className={`text-[11px] font-black uppercase tracking-wider ${isMobile ? 'text-teal-400' : 'text-teal-700'}`}>
                                                    Documents Verified — Start Field Check
                                                </span>
                                            </div>
                                            {onboardingApprovals.map(sub => {
                                                const candidateName = `${getFullName(sub.personal)}`.trim() || 'Candidate';
                                                const empId = (sub.personal as any)?.employeeId || sub.id?.slice(0, 8) || '';
                                                const siteName = sub.organizationName || (sub.organization as any)?.organizationName || '';
                                                const designation = (sub.organization as any)?.designation || '';
                                                const verifiedAt = sub.verifiedAt || (sub as any)?.verified_at;
                                                const verifiedBy = sub.verifiedBy || (sub as any)?.verified_by || 'AI Agent';
                                                
                                                return (
                                                    <div key={sub.id} className={`rounded-xl p-3 border ${isMobile ? 'bg-black/20 border-white/5' : 'bg-teal-50/30 border-teal-100'}`}>
                                                        <div className="flex items-center gap-3 mb-3">
                                                            <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${isMobile ? 'bg-teal-500/20 text-teal-400' : 'bg-teal-100 text-teal-600'}`}>
                                                                <UserPlus className="w-4 h-4" />
                                                            </div>
                                                            <div className="flex-1 min-w-0">
                                                                <div className="flex items-center justify-between">
                                                                    <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>{candidateName}</p>
                                                                    <span className="text-[11px] font-black uppercase px-1.5 py-0.5 rounded bg-teal-500/10 text-teal-500 border border-teal-500/20">
                                                                        {empId}
                                                                    </span>
                                                                </div>
                                                                <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-teal-700/60'}`}>
                                                                    {designation}{siteName ? ` · ${siteName}` : ''}
                                                                </p>
                                                            </div>
                                                        </div>
                                                        <div className={`grid grid-cols-2 gap-2 mb-3`}>
                                                            <div className={`rounded-lg p-2 ${isMobile ? 'bg-black/20' : 'bg-white/50 border border-teal-100/50'}`}>
                                                                <p className={`text-[11px] uppercase font-bold mb-0.5 ${isMobile ? 'text-white/40' : 'text-gray-500'}`}>Verified By</p>
                                                                <p className={`text-[11px] font-bold ${isMobile ? 'text-white/80' : 'text-gray-700'}`}>
                                                                    {verifiedBy === 'Paradigm AI Agent' ? '🤖 AI Agent' : verifiedBy}
                                                                </p>
                                                            </div>
                                                            <div className={`rounded-lg p-2 ${isMobile ? 'bg-black/20' : 'bg-white/50 border border-teal-100/50'}`}>
                                                                <p className={`text-[11px] uppercase font-bold mb-0.5 ${isMobile ? 'text-white/40' : 'text-gray-500'}`}>Verified On</p>
                                                                <p className={`text-[11px] font-bold ${isMobile ? 'text-white/80' : 'text-gray-700'}`}>
                                                                    {verifiedAt ? format(parseISO(verifiedAt), 'dd MMM yyyy, hh:mm a') : '—'}
                                                                </p>
                                                            </div>
                                                        </div>
                                                        <div className="flex gap-2">
                                                            <Button 
                                                                size="sm" 
                                                                disabled={isActionLoading === sub.id}
                                                                className="flex-1 bg-teal-600 hover:bg-teal-700 border-none text-[11px] uppercase font-bold h-8 shadow-lg shadow-teal-900/20"
                                                                onClick={() => sub.id && handleAcknowledgeOnboarding(sub.id)}
                                                            >
                                                                <CheckCircle className="w-3 h-3 mr-1" /> Acknowledge & Start FCU
                                                            </Button>
                                                            <Button 
                                                                size="sm" 
                                                                variant="outline"
                                                                className={`flex-1 text-[11px] uppercase font-bold h-8 ${isMobile ? 'border-white/10 text-white hover:bg-white/5' : 'border-teal-200 text-teal-700 hover:bg-teal-50'}`}
                                                                onClick={() => {
                                                                    onClose();
                                                                    navigate(`/onboarding/add/review?id=${sub.id}`);
                                                                }}
                                                            >
                                                                <FileText className="w-3 h-3 mr-1" /> View Details
                                                            </Button>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Invoice Alerts */}
                            {invoiceAlerts.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-white/10 bg-transparent' : 'border-amber-100 bg-white hover:shadow-md'}`}>
                                    <button 
                                        onClick={() => toggleSection('invoices')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-amber-500/20 text-amber-400' : 'bg-amber-100 text-amber-600'}`}>
                                                <IndianRupee className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>Invoice Alerts</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-gray-500'}`}>Due for sharing</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-amber-500 text-black shadow-[0_0_10px_rgba(245,158,11,0.4)]' : 'bg-amber-100 text-amber-700'}`}>
                                                {invoiceAlerts.length}
                                            </span>
                                            {expandedSections.invoices ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>
                                    
                                    {expandedSections.invoices && (
                                        <div className={`p-3 space-y-3 border-t ${isMobile ? 'border-white/5' : 'border-amber-100/50'}`}>
                                            <div className="flex items-center gap-2 px-1 py-1">
                                                <AlertTriangle className="w-3.5 h-3.5 text-amber-500 animate-pulse" />
                                                <span className={`text-[11px] font-black uppercase tracking-wider ${isMobile ? 'text-amber-400' : 'text-amber-700'}`}>
                                                    Warning: Invoices Due for Sharing
                                                </span>
                                            </div>
                                            {invoiceAlerts.map(inv => (
                                                <div key={inv.id} className={`rounded-xl p-3 border ${isMobile ? 'bg-black/20 border-white/5' : 'bg-amber-50/30 border-amber-100'}`}>
                                                    <div className="flex items-center gap-3 mb-3">
                                                        <div className="w-8 h-8 rounded-lg bg-amber-100 flex items-center justify-center font-bold text-amber-700 overflow-hidden relative text-xs">
                                                            {inv.siteName.charAt(0)}
                                                            <IndianRupee className="w-4 h-4" />
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <div className="flex items-center justify-between">
                                                                <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>{inv.siteName}</p>
                                                                <span className={`text-[11px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-500 border border-amber-500/20`}>Due</span>
                                                            </div>
                                                            <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-amber-700/60'}`}>
                                                                Tentative: {inv.invoiceSharingTentativeDate ? format(parseISO(inv.invoiceSharingTentativeDate), 'dd MMM yyyy') : 'N/A'}
                                                            </p>
                                                        </div>
                                                    </div>
                                                    <Button 
                                                        size="sm" 
                                                        className="w-full bg-amber-600 hover:bg-amber-700 border-none text-[11px] uppercase font-bold h-8 shadow-lg shadow-amber-900/20"
                                                        onClick={() => {
                                                            navigate('/finance?tab=attendance');
                                                            onClose();
                                                        }}
                                                    >
                                                        View Tracker
                                                    </Button>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Inactive Employees */}
                            {inactiveEmployees.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-red-500/30 bg-red-500/5' : 'border-red-200 bg-white hover:shadow-md'}`}>
                                    <button 
                                        onClick={() => toggleSection('inactive')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-red-500/20 text-red-400 shadow-[0_0_10px_rgba(239,68,68,0.2)]' : 'bg-red-100 text-red-600'}`}>
                                                <UserX className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>Inactive Employees</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-red-400' : 'text-red-500'}`}>Zero activity - may have left</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-red-500 text-white shadow-[0_0_10px_rgba(239,68,68,0.4)]' : 'bg-red-100 text-red-700'}`}>
                                                {inactiveEmployees.length}
                                            </span>
                                            {expandedSections.inactive ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>

                                    {expandedSections.inactive && (
                                        <div className={`p-3 space-y-3 border-t ${isMobile ? 'border-red-500/10' : 'border-red-100'}`}>
                                            <div className="flex items-center gap-2 px-1 py-1">
                                                <AlertTriangle className="w-3.5 h-3.5 text-red-500 animate-pulse" />
                                                <span className={`text-[11px] font-black uppercase tracking-wider ${isMobile ? 'text-red-400' : 'text-red-700'}`}>
                                                    All scores are zero — review for removal
                                                </span>
                                            </div>
                                            {inactiveEmployees.map(emp => (
                                                <div key={emp.userId} className={`rounded-xl p-3 border ${isMobile ? 'bg-black/20 border-white/5' : 'bg-red-50/30 border-red-100'}`}>
                                                    <div className="flex items-center gap-3 mb-3">
                                                        <ProfilePlaceholder photoUrl={emp.userPhotoUrl} seed={emp.userId} className="w-8 h-8 rounded-lg" />
                                                        <div className="flex-1 min-w-0">
                                                            <div className="flex items-center justify-between">
                                                                <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>{emp.userName}</p>
                                                                <span className={`text-[11px] font-black uppercase px-1.5 py-0.5 rounded bg-red-500/10 text-red-500 border border-red-500/20`}>Inactive</span>
                                                            </div>
                                                            <p className={`text-[11px] ${isMobile ? 'text-white/50' : 'text-red-700/60'}`}>
                                                                {emp.userRole.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())}
                                                            </p>
                                                        </div>
                                                    </div>
                                                    <div className={`rounded-lg p-2.5 border mb-3 ${isMobile ? 'bg-black/20 border-white/5' : 'bg-white border-red-100/50'}`}>
                                                        <p className={`text-[11px] leading-relaxed ${isMobile ? 'text-white/70' : 'text-gray-600'}`}>
                                                            Performance: <strong>0</strong> · Attendance: <strong>0</strong> · Response: <strong>0</strong>
                                                        </p>
                                                    </div>
                                                    <div className="flex gap-2">
                                                        <Button 
                                                            size="sm" 
                                                            disabled={isActionLoading === emp.userId}
                                                            className="flex-1 bg-red-600 hover:bg-red-700 border-none text-[11px] uppercase font-bold h-8 shadow-lg shadow-red-900/20"
                                                            onClick={() => handleRemoveInactiveEmployee(emp)}
                                                        >
                                                            <Trash2 className="w-3 h-3 mr-1" /> Approve Removal
                                                        </Button>
                                                        <Button 
                                                            size="sm" 
                                                            variant="outline"
                                                            className={`flex-1 text-[11px] uppercase font-bold h-8 ${isMobile ? 'border-white/10 text-white hover:bg-white/5' : 'border-red-200 text-red-700 hover:bg-red-50'}`}
                                                            onClick={() => handleDenyInactive(emp)}
                                                        >
                                                            <XCircle className="w-3 h-3 mr-1" /> Deny
                                                        </Button>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}

                                </>
                            )}

                            {/* Web-only Security & Team Alerts Section Header */}
                            {(isMobile || webTab === 'all' || webTab === 'referrals') && showReferralSection && (() => {
                                const visibleLeads = referralsShowAll || webTab === 'referrals' ? newLeads : newLeads.slice(0, 3);
                                const urgentBadge = referralOverdue > 0;
                                return (
                                <section aria-label="New referrals" className={`${!isMobile && webTab === 'all' && pendingCount > 0 ? 'pt-3 mt-1 border-t border-gray-100' : 'pt-2'} space-y-2`}>
                                    <button
                                        type="button"
                                        onClick={() => toggleSection('referrals')}
                                        aria-expanded={expandedSections.referrals}
                                        className="w-full pb-1 flex items-center justify-between px-1 text-left"
                                    >
                                        <div className="flex items-center gap-2 min-w-0">
                                            <div className={`p-1.5 rounded-lg ${isMobile ? 'bg-white/10 text-white/80' : 'bg-gray-100 text-gray-700'}`}>
                                                <UserRoundPlus className="w-3.5 h-3.5" />
                                            </div>
                                            <div className="min-w-0">
                                                <h5 className={`text-[13px] font-bold tracking-tight ${isMobile ? 'text-white' : 'text-gray-900'}`}>New referrals</h5>
                                                {canSeeReferralQueue && newLeads.length > 0 && (
                                                    <p className={`text-[11px] ${isMobile ? 'text-white/60' : 'text-gray-600'}`}>
                                                        {referralUnassigned} unassigned{referralOverdue ? ` · ${referralOverdue} past 48h SLA` : ''}
                                                    </p>
                                                )}
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-2 shrink-0">
                                            <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full tabular-nums ${urgentBadge
                                                ? (isMobile ? 'bg-red-500 text-white' : 'bg-red-50 text-red-700 border border-red-200')
                                                : (isMobile ? 'bg-amber-500 text-[#041b0f]' : 'bg-amber-50 text-amber-800 border border-amber-200')}`}>
                                                {referralCount}
                                            </span>
                                            {expandedSections.referrals ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>

                                    {expandedSections.referrals && (
                                        <div className="space-y-1.5">
                                            {reReferralAlerts.map(notif => (
                                                <div key={notif.id} role="button" tabIndex={0} onClick={() => handleNotificationClick(notif)}
                                                    onKeyDown={(e) => { if (e.key === 'Enter') handleNotificationClick(notif); }}
                                                    className={`rounded-xl px-3 py-2.5 border cursor-pointer ${isMobile ? 'bg-white/5 border-white/10' : 'bg-white border-gray-200 hover:border-gray-300'}`}>
                                                    <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${isMobile ? 'text-sky-300' : 'text-sky-800'}`}>🔁 Re-referred</span>
                                                    <p className={`text-xs mt-0.5 leading-snug ${isMobile ? 'text-white/80' : 'text-gray-700'}`}>{notif.message}</p>
                                                </div>
                                            ))}

                                            {visibleLeads.map(lead => {
                                                const isFresh = unreadReferralCandidateIds.has(lead.id)
                                                    || (Date.now() - new Date(lead.createdAt).getTime()) < 24 * 60 * 60 * 1000;
                                                const details = [lead.candidateRole, lead.siteLocation].filter(Boolean).join(' · ');
                                                return (
                                                    <div
                                                        key={lead.id}
                                                        role="button"
                                                        tabIndex={0}
                                                        onClick={() => openReferralLead(lead.id)}
                                                        onKeyDown={(e) => { if (e.key === 'Enter') openReferralLead(lead.id); }}
                                                        className={`rounded-xl px-3 py-2.5 border cursor-pointer transition-colors ${isMobile ? 'bg-white/5 border-white/10 hover:bg-white/10' : 'bg-white border-gray-200 hover:border-gray-300 hover:bg-gray-50/60'}`}
                                                    >
                                                        <div className="flex items-start justify-between gap-3">
                                                            <div className="min-w-0">
                                                                <p className={`text-[13px] font-semibold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>
                                                                    {lead.candidateName}
                                                                    {isFresh && <span className={`ml-1.5 align-middle text-[11px] font-semibold ${isMobile ? 'text-emerald-300' : 'text-emerald-700'}`}>• New</span>}
                                                                </p>
                                                                {details && <p className={`text-xs truncate ${isMobile ? 'text-white/60' : 'text-gray-600'}`}>{details}</p>}
                                                                <p className={`text-[11px] truncate mt-0.5 ${isMobile ? 'text-white/50' : 'text-gray-500'}`}>
                                                                    {lead.referrerName ? `Referred by ${lead.referrerName} · ` : ''}{lead.createdAt ? formatDistanceToNow(parseISO(lead.createdAt), { addSuffix: true }) : ''}
                                                                </p>
                                                            </div>
                                                            <div className="flex flex-col items-end gap-1 shrink-0">
                                                                {lead.isOverdue && (
                                                                    <span className={`text-[11px] font-semibold ${isMobile ? 'text-red-300' : 'text-red-700'}`}>⚠ Overdue{lead.overdueDays ? ` ${lead.overdueDays}d` : ''}</span>
                                                                )}
                                                                <span className={`text-[11px] font-medium ${lead.assignedHrId ? (isMobile ? 'text-white/60' : 'text-gray-600') : (isMobile ? 'text-amber-300' : 'text-amber-800')}`}>
                                                                    {lead.assignedHrId ? `→ ${lead.assignedHrName?.split(' ')[0] || 'Assigned'}` : 'Unassigned'}
                                                                </span>
                                                            </div>
                                                        </div>
                                                        {(!lead.assignedHrId || lead.candidateMobile) && (
                                                            <div className={isMobile
                                                                ? `grid gap-2 mt-2.5 ${!lead.assignedHrId && lead.candidateMobile ? 'grid-cols-2' : 'grid-cols-1'}`
                                                                : 'flex items-center gap-2 mt-2'}>
                                                                {!lead.assignedHrId && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={(e) => assignLeadToMe(lead, e)}
                                                                        disabled={assigningLeadId === lead.id}
                                                                        className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold transition-colors disabled:opacity-60 ${isMobile
                                                                            ? 'h-9 px-3 text-xs bg-emerald-500 text-[#041b0f] hover:bg-emerald-400 active:bg-emerald-600 shadow-sm'
                                                                            : 'h-7 px-2.5 text-[11px] bg-emerald-700 text-white hover:bg-emerald-800'}`}
                                                                    >
                                                                        <UserCheck className="w-4 h-4 shrink-0" />
                                                                        <span className="truncate">{assigningLeadId === lead.id ? 'Assigning…' : 'Assign to me'}</span>
                                                                    </button>
                                                                )}
                                                                {lead.candidateMobile && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={(e) => callLead(lead, e)}
                                                                        aria-label={`Call ${lead.candidateName}`}
                                                                        className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold border transition-colors min-w-0 ${isMobile
                                                                            ? 'h-9 px-3 text-xs bg-white/10 border-emerald-400/40 text-emerald-100 hover:bg-white/15 active:bg-white/20'
                                                                            : 'h-7 px-2.5 text-[11px] border-gray-300 text-gray-800 hover:bg-gray-100'}`}
                                                                    >
                                                                        <PhoneCall className="w-4 h-4 shrink-0" />
                                                                        <span className="truncate tabular-nums">Call {lead.candidateMobile}</span>
                                                                    </button>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}

                                            {!canSeeReferralQueue && referralAlerts.filter(n => !reReferralAlerts.includes(n)).map(notif => (
                                                <div key={notif.id} role="button" tabIndex={0} onClick={() => handleNotificationClick(notif)}
                                                    onKeyDown={(e) => { if (e.key === 'Enter') handleNotificationClick(notif); }}
                                                    className={`rounded-xl px-3 py-2.5 border cursor-pointer ${isMobile ? 'bg-white/5 border-white/10' : 'bg-white border-gray-200 hover:border-gray-300'}`}>
                                                    <p className={`text-xs leading-snug ${isMobile ? 'text-white/80' : 'text-gray-700'}`}>{notif.message}</p>
                                                </div>
                                            ))}

                                            <div className="flex items-center justify-between gap-2 pt-1 px-1">
                                                {webTab !== 'referrals' && newLeads.length > 3 ? (
                                                    <button type="button" onClick={() => setReferralsShowAll(v => !v)}
                                                        className={`text-xs font-semibold ${isMobile ? 'text-emerald-300' : 'text-emerald-800 hover:underline'}`}>
                                                        {referralsShowAll ? 'Show less' : `Show all ${newLeads.length}`}
                                                    </button>
                                                ) : <span />}
                                                <div className="flex items-center gap-3">
                                                    {referralAlerts.length > 0 && (
                                                        <button type="button" onClick={() => markNotificationsAsRead(referralAlerts.map(n => n.id))}
                                                            className={`text-xs font-semibold ${isMobile ? 'text-white/70' : 'text-gray-600 hover:text-gray-900'}`}>
                                                            Mark alerts read
                                                        </button>
                                                    )}
                                                    <button type="button" onClick={() => { navigate('/hrm/calls/queue'); if (window.innerWidth < 768) onClose(); }}
                                                        className={`text-xs font-semibold ${isMobile ? 'text-emerald-300' : 'text-emerald-800 hover:underline'}`}>
                                                        Open HR Call Queue →
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </section>
                                );
                            })()}

                            {!isMobile && (webTab === 'all' || webTab === 'alerts') && securityTeamCount > 0 && (
                                <div className={`${webTab === 'all' && (pendingCount > 0 || showReferralSection) ? 'pt-3 mt-1 border-t border-gray-100' : 'pt-2'} pb-1 flex items-center justify-between px-1`}>
                                    <div className="flex items-center gap-2">
                                        <div className="p-1.5 rounded-lg bg-gray-100 text-gray-700">
                                            <Shield className="w-3.5 h-3.5" />
                                        </div>
                                        <h5 className="text-[13px] font-bold tracking-tight text-gray-900">
                                            Security &amp; team alerts
                                        </h5>
                                    </div>
                                    <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full tabular-nums bg-red-50 text-red-700 border border-red-200">
                                        {securityTeamCount}
                                    </span>
                                </div>
                            )}

                            {(isMobile || webTab === 'all' || webTab === 'alerts') && (
                                <>
                            {/* Security Violations (Violations found in Notification table) */}
                            {securityViolations.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-red-500/30 bg-red-500/5' : 'border-red-100 bg-red-50/10 hover:shadow-md'}`}>
                                    <button 
                                        onClick={() => toggleSection('violations')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-red-500/20 text-red-500 shadow-[0_0_10px_rgba(239,68,68,0.2)]' : 'bg-red-100 text-red-600'}`}>
                                                <Shield className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>Security Violations</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-red-400' : 'text-red-500'}`}>Urgent Attention Needed</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-red-500 text-white shadow-[0_0_10px_rgba(239,68,68,0.4)]' : 'bg-red-100 text-red-700'}`}>
                                                {securityViolations.length}
                                            </span>
                                            {expandedSections.violations ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>

                                    {expandedSections.violations && (
                                        <div className={`p-3 space-y-3 border-t ${isMobile ? 'border-red-500/10' : 'border-red-100'}`}>
                                            <div className="flex items-center justify-between px-1 py-1">
                                                <div className="flex items-center gap-2">
                                                    <AlertTriangle className="w-3.5 h-3.5 text-red-500 animate-pulse" />
                                                    <span className={`text-[11px] font-black uppercase tracking-wider ${isMobile ? 'text-red-400' : 'text-red-700'}`}>
                                                        Priority Warning: Attendance Violations
                                                    </span>
                                                </div>
                                                <button
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        markNotificationsAsRead(securityViolations.map(n => n.id));
                                                    }}
                                                    className={`text-[11px] font-bold px-2 py-1 rounded-lg transition-colors ${isMobile ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30' : 'bg-red-100 text-red-700 hover:bg-red-200'}`}
                                                >
                                                    Mark All Read
                                                </button>
                                            </div>
                                            {securityViolations.map(notif => {
                                                const sevStyles = getSeverityStyles(notif.severity);
                                                let metadata = notif.metadata || {};
                                                if (typeof metadata === 'string') {
                                                    try { metadata = JSON.parse(metadata); } catch(e) { metadata = {}; }
                                                }
                                                const isExpanded = expandedDetails[notif.id];
                                                
                                                return (
                                                    <div 
                                                        key={notif.id} 
                                                        onClick={() => handleNotificationClick(notif)}
                                                        className={`rounded-xl overflow-hidden border cursor-pointer transition-all hover:scale-[1.01] ${sevStyles.bg} ${sevStyles.border} shadow-sm group/card`}
                                                    >
                                                        <div className="p-3">
                                                            <div className="flex items-start gap-3">
                                                                <div className={`p-2 rounded-lg ${sevStyles.badge}`}>
                                                                    <Shield className="w-4 h-4" />
                                                                </div>
                                                                <div className="flex-1 min-w-0">
                                                                    <div className="flex items-center justify-between mb-1">
                                                                        <span className={`text-[11px] font-black uppercase tracking-tight ${sevStyles.text}`}>
                                                                            {metadata.violationType?.replace(/_/g, ' ') || 'Attendance Violation'}
                                                                        </span>
                                                                        <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded-full ${sevStyles.badge}`}>
                                                                            {notif.severity || 'Medium'}
                                                                        </span>
                                                                    </div>
                                                                    
                                                                    <div className="flex items-center gap-2 mb-2">
                                                                        <div className={`overflow-hidden rounded-lg flex-shrink-0 w-8 h-8 ${isMobile ? 'bg-white/10' : 'bg-gray-100'}`}>
                                                                            <ProfilePlaceholder 
                                                                                className="w-8 h-8"
                                                                                photoUrl={metadata.employeePhoto}
                                                                                seed={metadata.employeeId}
                                                                            />
                                                                        </div>
                                                                        <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>
                                                                            {metadata.employeeName && !/[0-9a-f]{8}-[0-9a-f]{4}/i.test(metadata.employeeName) ? metadata.employeeName : extractEmployeeName(notif.message)}
                                                                        </p>
                                                                    </div>
                                                                    
                                                                    <p className={`text-[11px] leading-relaxed mb-3 ${isMobile ? 'text-white/70' : 'text-gray-600'}`}>
                                                                        {cleanMessage(notif.message)}
                                                                    </p>
                                                                    
                                                                    <div className="grid grid-cols-2 gap-2 mb-3">
                                                                        <div className={`rounded-lg p-2 ${isMobile ? 'bg-black/20' : 'bg-white/50 border border-white/20'}`}>
                                                                            <p className={`text-[11px] uppercase font-bold mb-0.5 ${isMobile ? 'text-white/40' : 'text-gray-500'}`}>Violation Date</p>
                                                                            <p className={`text-[11px] font-bold ${isMobile ? 'text-white/80' : 'text-gray-700'}`}>
                                                                                {metadata.date ? format(parseISO(metadata.date), 'dd MMM yyyy') : format(parseISO(notif.createdAt), 'dd MMM yyyy')}
                                                                            </p>
                                                                        </div>
                                                                        <div className={`rounded-lg p-2 ${isMobile ? 'bg-black/20' : 'bg-white/50 border border-white/20'}`}>
                                                                            <p className={`text-[11px] uppercase font-bold mb-0.5 ${isMobile ? 'text-white/40' : 'text-gray-500'}`}>Escalated To</p>
                                                                            <p className={`text-[11px] font-bold ${isMobile ? 'text-white/80' : 'text-gray-700'}`}>
                                                                                HR Operation & Admin
                                                                            </p>
                                                                        </div>
                                                                    </div>

                                                                    <div className="flex items-center gap-2 mb-3">
                                                                        <Button 
                                                                            size="sm" 
                                                                            variant="outline"
                                                                            className={`flex-1 h-7 text-[11px] uppercase font-bold py-0 ${isMobile ? 'border-white/20 text-white hover:bg-white/5' : 'border-gray-200 text-gray-600'}`}
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                markAsRead(notif.id);
                                                                            }}
                                                                        >
                                                                            <Check className="w-3 h-3 mr-1" /> Mark Resolved
                                                                        </Button>
                                                                        {metadata.details && (
                                                                            <button 
                                                                                onClick={(e) => toggleDetails(notif.id, e)}
                                                                                className={`text-[11px] font-bold h-7 px-2 flex items-center gap-1 transition-colors ${sevStyles.text} hover:underline`}
                                                                            >
                                                                                {isExpanded ? 'Hide Details' : 'View Details'}
                                                                                {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                                                                            </button>
                                                                        )}
                                                                    </div>

                                                                    {isExpanded && metadata.details && (
                                                                        <div className="mb-3">
                                                                            <div className={`p-2 rounded-lg text-[11px] font-mono whitespace-pre overflow-x-auto ${isMobile ? 'bg-black/40 text-green-400/80' : 'bg-gray-900 text-green-400'}`}>
                                                                                {JSON.stringify(metadata.details, null, 2)}
                                                                            </div>
                                                                        </div>
                                                                    )}

                                                                    <div className="flex items-center justify-between mt-1 pt-2 border-t border-white/5">
                                                                        <span className={`text-[11px] flex items-center gap-1 ${isMobile ? 'text-white/40' : 'text-gray-500'}`}>
                                                                            <Clock className="h-2.5 w-2.5" />
                                                                            {formatDistanceToNow(parseISO(notif.createdAt), { addSuffix: true })}
                                                                        </span>
                                                                        <div className="flex items-center gap-2">
                                                                            {notif.isRead && <span className="text-[11px] font-bold text-green-500 flex items-center gap-0.5"><Check className="w-2 h-2" /> Resolved</span>}
                                                                            {!notif.isRead && <span className={`w-1.5 h-1.5 rounded-full shadow-[0_0_8px_rgba(239,68,68,0.5)] ${
                                                                                notif.severity === 'High' ? 'bg-red-500 animate-pulse' : 
                                                                                notif.severity === 'Medium' ? 'bg-orange-500' : 'bg-yellow-500'
                                                                            }`} />}
                                                                        </div>
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Team Activity Section */}
                            {teamActivityNotifications.length > 0 && (
                                <div className={`group rounded-2xl overflow-hidden transition-all duration-300 border ${isMobile ? 'border-sky-500/30 bg-sky-500/5' : 'border-sky-100 bg-sky-50/10 hover:shadow-md'}`}>
                                    <button 
                                        onClick={() => toggleSection('team')}
                                        className="w-full p-3 flex items-center justify-between bg-transparent"
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className={`p-2 rounded-xl flex items-center justify-center ${isMobile ? 'bg-sky-500/20 text-sky-500 shadow-[0_0_10px_rgba(14,165,233,0.2)]' : 'bg-sky-100 text-sky-700'}`}>
                                                <UserPlus className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className={`text-xs font-bold ${isMobile ? 'text-white' : 'text-gray-900'}`}>Team Activity</p>
                                                <p className={`text-[11px] ${isMobile ? 'text-sky-400' : 'text-sky-700'}`}>Track member status</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className={`flex h-5 min-w-[20px] px-1.5 items-center justify-center rounded-full text-[11px] font-bold ${isMobile ? 'bg-sky-500 text-white shadow-[0_0_10px_rgba(14,165,233,0.4)]' : 'bg-sky-100 text-sky-700'}`}>
                                                {teamActivityNotifications.length}
                                            </span>
                                            {expandedSections.team ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                                        </div>
                                    </button>

                                    {expandedSections.team && (
                                        <div className={`p-3 space-y-2 border-t ${isMobile ? 'border-sky-500/10' : 'border-sky-100'}`}>
                                            <div className="flex items-center justify-between px-1 py-1">
                                                <span className={`text-[11px] font-black uppercase tracking-wider ${isMobile ? 'text-sky-400' : 'text-sky-700'}`}>
                                                    Routine Activity Logs
                                                </span>
                                                <button
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        markNotificationsAsRead(teamActivityNotifications.map(n => n.id));
                                                    }}
                                                    className={`text-[11px] font-bold px-2 py-1 rounded-lg transition-colors ${isMobile ? 'bg-sky-500/20 text-sky-400 hover:bg-sky-500/30' : 'bg-sky-100 text-sky-700 hover:bg-sky-200'}`}
                                                >
                                                    Mark All Read
                                                </button>
                                            </div>
                                            {teamActivityNotifications.map(notif => {
                                                let metadata = notif.metadata as any || {};
                                                if (typeof metadata === 'string') {
                                                    try { metadata = JSON.parse(metadata); } catch(e) { metadata = {}; }
                                                }
                                                const isLateReport = metadata.isLateReport;
                                                
                                                // Determine if this is a notification directed at the user themselves
                                                const msgLower = notif.message.toLowerCase();
                                                const isSelfNotification = msgLower.includes('punch out') || 
                                                                           msgLower.includes("haven't punched out") ||
                                                                           notif.message.includes('Hi ' + (user?.name?.split(' ')[0] || '___none___'));

                                                const displayPhoto = metadata.employeePhoto || (isSelfNotification ? user?.photoUrl : undefined);
                                                const displaySeed = metadata.employeeId || (isSelfNotification ? user?.id : undefined);
                                                const displayName = metadata.employeeName || (isSelfNotification ? user?.name : 'Team Member');
                                                
                                                return (
                                                    <div 
                                                        key={notif.id} 
                                                        onClick={() => handleNotificationClick(notif)}
                                                        className={`rounded-xl p-3 border cursor-pointer transition-all hover:scale-[1.01] ${
                                                            isLateReport 
                                                            ? isMobile ? 'bg-red-500/10 border-red-500/20' : 'bg-red-50 border-red-100'
                                                            : isMobile ? 'bg-white/5 border-white/5' : 'bg-white border-sky-100'
                                                        }`}
                                                    >
                                                        <div className="flex items-center gap-3">
                                                            <ProfilePlaceholder 
                                                                className="w-8 h-8 rounded-lg flex-shrink-0"
                                                                photoUrl={displayPhoto}
                                                                seed={displaySeed}
                                                            />
                                                            <div className="flex-1 min-w-0">
                                                                <div className="flex items-center justify-between mb-0.5">
                                                                    <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-gray-900'}`}>
                                                                        {displayName}
                                                                    </p>
                                                                    <span className={`text-[11px] ${isMobile ? 'text-white/40' : 'text-gray-500'}`}>
                                                                        {formatDistanceToNow(parseISO(notif.createdAt), { addSuffix: true })}
                                                                    </span>
                                                                </div>
                                                                <p className={`text-[11px] ${
                                                                    isLateReport 
                                                                    ? isMobile ? 'text-red-400 font-bold' : 'text-red-600 font-bold'
                                                                    : isMobile ? 'text-white/70' : 'text-gray-600'
                                                                }`}>
                                                                    {notif.message}
                                                                </p>
                                                                {(() => {
                                                                    const msgLower = notif.message.toLowerCase();
                                                                    const isPunchOutReminder = msgLower.includes('punch out') || 
                                                                                               msgLower.includes("haven't punched out") ||
                                                                                               msgLower.includes('punch out requested');
                                                                    const isNotificationFromToday = isToday(parseISO(notif.createdAt));
                                                                    const isUserCheckedInAtAll = isCheckedIn || isFieldCheckedIn || isSiteOtCheckedIn;
                                                                    
                                                                    return isPunchOutReminder && isNotificationFromToday && isUserCheckedInAtAll && !snoozedPunchOutIds.has(notif.id) ? (
                                                                        <div className="flex items-center gap-2 mt-2" onClick={(e) => e.stopPropagation()}>
                                                                            <Button
                                                                                size="sm"
                                                                                className="flex-1 h-7 text-[11px] uppercase font-black tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition-all"
                                                                                onClick={(e) => handlePunchOutClick(notif, e)}
                                                                            >
                                                                                Punch Out
                                                                            </Button>
                                                                            <Button
                                                                                size="sm"
                                                                                variant="outline"
                                                                                className={`flex-1 h-7 text-[11px] uppercase font-black tracking-wider rounded-lg transition-all ${
                                                                                    isMobile 
                                                                                        ? 'border-white/20 text-white hover:bg-white/5' 
                                                                                        : 'border-gray-200 text-gray-600 hover:bg-gray-50'
                                                                                }`}
                                                                                onClick={(e) => handleContinueClick(notif, e)}
                                                                            >
                                                                                Continue (5 min)
                                                                            </Button>
                                                                        </div>
                                                                    ) : null;
                                                                })()}
                                                            </div>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            )}

                                </>
                            )}
                            </div>
                    </div>
                )}

                {/* General Notifications Toggle Header */}
                {(isMobile || webTab === 'all' || webTab === 'updates') && (
                <>
                <div className={`border-b border-t ${isMobile ? 'mt-4 px-6 py-4 border-white/10 bg-white/5' : 'px-5 py-3 border-gray-100 bg-gray-50/80'} flex items-center justify-between cursor-pointer`}
                    onClick={() => toggleSection('general')}
                >
                    <div className="flex items-center gap-2">
                        <div className={`p-1.5 rounded-lg ${isMobile ? 'bg-white/10 text-white/80' : 'bg-gray-100 text-gray-700'}`}>
                            <Bell className="w-3.5 h-3.5" />
                        </div>
                        <h5 className={`text-[13px] font-bold tracking-tight ${isMobile ? 'text-white' : 'text-gray-900'}`}>
                            Recent updates
                        </h5>
                    </div>
                    <div className="flex items-center gap-3">
                        <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full tabular-nums ${isMobile ? 'bg-white/10 text-white' : 'bg-gray-100 text-gray-700 border border-gray-200'}`}>
                            {filteredNotifCount}
                        </span>
                        {expandedSections.general ? <ChevronUp className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} /> : <ChevronDown className={`w-4 h-4 ${isMobile ? 'text-white/50' : 'text-gray-500'}`} />}
                    </div>
                </div>

                {expandedSections.general && (
                    <>
                        {groupedNotifications.length > 0 ? (
                            <div className={`divide-y pt-2 ${isMobile ? 'divide-white/5' : 'divide-gray-50'}`}>
                                {groupedNotifications.map((group) => (
                                    <div key={group.title} className="pb-4">
                                        <div className={`px-6 py-3 ${isMobile ? 'bg-white/5' : 'bg-gray-50/50'}`}>
                                            <h5 className={`text-[11px] font-black uppercase tracking-[0.15em] flex items-center gap-2 ${isMobile ? 'text-white/50' : 'text-muted/60'}`}>
                                                <div className="w-1 h-3 bg-accent/40 rounded-full" />
                                                {group.title}
                                            </h5>
                                        </div>
                                        
                                        <div className={`divide-y ${isMobile ? 'divide-white/5' : 'divide-gray-50'}`}>
                                            {group.items.map((notif) => (
                                                <div
                                                    key={notif.id}
                                                    onClick={() => handleNotificationClick(notif)}
                                                    className={`group relative flex items-start gap-4 px-6 py-4 cursor-pointer transition-all duration-300 ${
                                                        !notif.isRead
                                                        ? isMobile ? 'bg-white/5 hover:bg-white/10' : 'bg-accent/5 hover:bg-accent/10'
                                                        : isMobile ? 'hover:bg-white/5' : 'hover:bg-gray-50'
                                                    }`}
                                                >
                                                    {!notif.isRead && (
                                                        <div className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-10 bg-accent rounded-r-full" />
                                                    )}
                                                    
                                                    <NotificationIcon type={notif.type} size="h-4 w-4" />
                                                    
                                                    <div className="flex-1 min-w-0">
                                                        <p className={`text-sm leading-relaxed mb-1.5 ${
                                                            !notif.isRead 
                                                            ? isMobile ? 'text-white font-semibold' : 'text-gray-900 font-semibold' 
                                                            : isMobile ? 'text-white/70 font-normal' : 'text-gray-600 font-normal'
                                                        }`}>
                                                            {notif.message}
                                                        </p>
                                                        <span className={`text-[11px] flex items-center gap-1 ${isMobile ? 'text-white/50' : 'text-muted'}`}>
                                                            <Clock className="h-3 w-3" />
                                                            {formatDistanceToNow(parseISO(notif.createdAt), { addSuffix: true })}
                                                        </span>
                                                        {((notif.type === 'birthday_broadcast') || (notif.metadata as any)?.action === 'open_send_birthday_wish' || (notif.metadata as any)?.bday_type === 'company_broadcast') && (
                                                            <div className="mt-2.5">
                                                                <button
                                                                    type="button"
                                                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-gradient-to-r from-amber-500 via-orange-500 to-rose-500 hover:from-amber-600 hover:to-rose-600 shadow-sm transition-all transform hover:scale-[1.02] active:scale-[0.98]"
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        handleNotificationClick(notif);
                                                                    }}
                                                                >
                                                                    <Cake className="w-3.5 h-3.5" />
                                                                    Wish Happy Birthday 🎂
                                                                </button>
                                                            </div>
                                                        )}
                                                    </div>
                                                    
                                                    <button 
                                                        className={`opacity-0 group-hover:opacity-100 p-1.5 rounded-lg transition-all ${isMobile ? 'text-white/50 hover:text-white' : 'text-muted hover:text-accent'}`}
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            markAsRead(notif.id);
                                                        }}
                                                    >
                                                        <Check className="h-4 w-4" />
                                                    </button>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div className="flex flex-col items-center justify-center py-24 text-center px-10">
                                <div className="relative mb-6">
                                    <div className={`w-20 h-20 rounded-3xl flex items-center justify-center rotate-6 ${isMobile ? 'bg-white/5' : 'bg-gray-50'}`}>
                                        <Inbox className={`h-10 w-10 ${isMobile ? 'text-white/10' : 'text-gray-200'}`} />
                                    </div>
                                    <div className={`absolute -bottom-2 -right-2 w-10 h-10 rounded-2xl shadow-lg border flex items-center justify-center -rotate-6 ${isMobile ? 'bg-[#0A3D2E] border-white/10' : 'bg-white border-gray-100'}`}>
                                        <Check className="h-5 w-5 text-accent" />
                                    </div>
                                </div>
                                <h5 className={`font-bold text-lg mb-2 ${isMobile ? 'text-white' : 'text-gray-900'}`}>No notifications</h5>
                                <p className={`text-sm ${isMobile ? 'text-white/40' : 'text-gray-500'}`}>You're all caught up!</p>
                            </div>
                        )}
                    </>
                )}
                </>
                )}
            </div>
            
            {/* Footer */}
            {notifications.length > 0 && (
                isMobile ? (
                <div className="px-6 py-6 border-t bg-[#0A3D2E] border-white/10">
                    <div className="flex flex-col gap-6">
                        {/* Redesigned Centered Layout */}
                        <div className="flex flex-col items-center gap-8">
                            
                            {/* Page Size Selector */}
                            <div className="flex flex-col items-center gap-3 w-full">
                                <span className="text-[11px] font-black uppercase tracking-[0.2em] text-white/40">
                                    Items per page
                                </span>
                                <div className="flex items-center justify-center gap-2 flex-wrap">
                                    {[5, 10, 15, 20, 50].map(size => (
                                        <button
                                            key={size}
                                            onClick={() => {
                                                setPageSize(size);
                                                setCurrentPage(1);
                                            }}
                                            className={`min-w-[48px] h-10 px-3 rounded-2xl text-xs font-bold transition-all duration-300 border ${
                                                pageSize === size
                                                ? 'bg-accent text-white border-accent shadow-[0_4px_12px_rgba(34,197,94,0.3)]' 
                                                : 'bg-white/5 text-white/50 border-white/10 hover:bg-white/10 hover:text-white'
                                            }`}
                                        >
                                            {size}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* Navigation Controls */}
                            {totalPages > 1 && (
                                <div className="flex flex-col items-center gap-3 w-full">
                                    <span className="text-[11px] font-black uppercase tracking-[0.2em] text-white/40">
                                        Navigation
                                    </span>
                                    <div className="flex items-center justify-center gap-6">
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                            disabled={currentPage === 1}
                                            className="!p-2 h-10 w-10 !rounded-xl bg-white/5 text-white border-white/10 hover:bg-white/10 disabled:opacity-20"
                                        >
                                            <ChevronLeft className="h-5 w-5" />
                                        </Button>
                                        
                                        <div className="flex items-baseline gap-2 text-white">
                                            <span className="text-lg font-black tracking-wider">{currentPage}</span>
                                            <span className="text-[11px] font-bold text-muted/40 uppercase">of</span>
                                            <span className="text-lg font-black tracking-wider">{totalPages}</span>
                                        </div>
                                        
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                            disabled={currentPage === totalPages}
                                            className="!p-2 h-10 w-10 !rounded-xl bg-white/5 text-white border-white/10 hover:bg-white/10 disabled:opacity-20"
                                        >
                                            <ChevronRight className="h-5 w-5" />
                                        </Button>
                                    </div>
                                </div>
                            )}

                            {/* Action Button */}
                            <div className="w-full pt-2">
                                <Button 
                                    onClick={() => {
                                        onClose();
                                        navigate('/notifications');
                                    }}
                                    className="w-full py-3.5 rounded-xl text-xs font-bold uppercase tracking-wider shadow-md transition-all duration-300 active:scale-[0.98] bg-accent text-[#041b0f] hover:bg-accent/90 shadow-accent/20"
                                >
                                    All Notifications
                                </Button>
                            </div>
                        </div>
                    </div>
                </div>
                ) : (
                <div className="px-4 py-3 border-t border-gray-100 bg-white/95 backdrop-blur-sm flex items-center justify-between gap-3 shrink-0">
                    {totalPages > 1 && expandedSections.general && (webTab === 'all' || webTab === 'updates') ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                            <button
                                type="button"
                                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                disabled={currentPage === 1}
                                aria-label="Previous page"
                                className="h-8 w-8 rounded-lg border border-gray-200 bg-white flex items-center justify-center text-gray-600 hover:bg-gray-50 disabled:opacity-35 disabled:pointer-events-none transition-colors"
                            >
                                <ChevronLeft className="h-4 w-4" />
                            </button>
                            <span className="text-xs font-semibold text-gray-600 tabular-nums px-1.5">
                                {currentPage} / {totalPages}
                            </span>
                            <button
                                type="button"
                                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                disabled={currentPage === totalPages}
                                aria-label="Next page"
                                className="h-8 w-8 rounded-lg border border-gray-200 bg-white flex items-center justify-center text-gray-600 hover:bg-gray-50 disabled:opacity-35 disabled:pointer-events-none transition-colors"
                            >
                                <ChevronRight className="h-4 w-4" />
                            </button>
                        </div>
                    ) : null}

                    <Button 
                        onClick={() => {
                            onClose();
                            navigate('/notifications');
                        }}
                        className="flex-1 h-9 rounded-lg text-xs font-semibold uppercase tracking-wider shadow-xs transition-all duration-200 active:scale-[0.99] bg-emerald-600 text-white hover:bg-emerald-700"
                    >
                        All Notifications
                    </Button>
                </div>
                )
            )}

            {/* Month-lock: request unlock from admins/directors */}
            {unlockModal}

            {/* Device Health & Background Whitelist Modal */}
            <DeviceHealthModal 
                isOpen={isHealthModalOpen} 
                onClose={() => {
                    setIsHealthModalOpen(false);
                    deviceHealthService.auditDevice().then(res => setIsDeviceRestricted(res.needsAction)).catch(() => {});
                }} 
            />
        </div>
    );
};
