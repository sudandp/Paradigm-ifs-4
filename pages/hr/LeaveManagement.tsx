import { useDialog } from '../../hooks/useDialog';
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../services/api';
import {
    Chart,
    BarController,
    BarElement,
    DoughnutController,
    ArcElement,
    CategoryScale,
    LinearScale,
    Tooltip,
    Legend,
} from 'chart.js';

Chart.register(BarController, BarElement, DoughnutController, ArcElement, CategoryScale, LinearScale, Tooltip, Legend);
import { LeaveRequest, LeaveRequestStatus, ExtraWorkLog, UserHoliday, LeaveType } from '../../types';
import { Loader2, Check, X, Plus, XCircle, User, Calendar, FilterX, ChevronLeft, ChevronRight, Info, Pencil, Download, RotateCcw, PenTool, FileText, FileSpreadsheet, ChevronDown, Trash2, Eye, Undo2, ArrowLeft, Clock, Lock, Mail } from 'lucide-react';
import ManualAttendanceModal from '../../components/attendance/ManualAttendanceModal';
import Button from '../../components/ui/Button';
import Toast from '../../components/ui/Toast';
import { format, startOfDay, endOfDay, subDays, subMonths, startOfMonth, endOfMonth, startOfYear, endOfYear, isWithinInterval } from 'date-fns';
import { useAuthStore } from '../../store/authStore';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import Select from '../../components/ui/Select';
import TableSkeleton from '../../components/skeletons/TableSkeleton';
import AdminPageHeader from '../../components/admin/AdminPageHeader';
import RejectClaimModal from '../../components/hr/RejectClaimModal';
import { isAdmin } from '../../utils/auth';
import { HOLIDAY_SELECTION_POOL } from '../../utils/constants';
import { isLeaveApprovalLocked } from '../../utils/date';
import { calculateEligibleOptionalHolidays, getAnnualOptionalPoolCap } from '../../utils/holidayRules';
import LoadingScreen from '../../components/ui/LoadingScreen';
import EditLeaveTypeModal from '../../components/hr/EditLeaveTypeModal';
import LeaveDetailsModal from '../../components/modals/LeaveDetailsModal';
import { useLeaveApprovalUnlockPrompt } from '../../components/hr/LeaveApprovalUnlockModal';
import { exportGenericReportToExcel, GenericReportColumn } from '../../utils/excelExport';
import { exportLeaveReportToPDF, PDFReportColumn } from '../../utils/pdfExport';

const StatusChip: React.FC<{ status: LeaveRequestStatus; approverName?: string | null; approverPhotoUrl?: string | null; approvalHistory?: any[] }> = ({ status, approverName, approverPhotoUrl, approvalHistory }) => {
    const styles: Record<LeaveRequestStatus, string> = {
        pending_manager_approval: 'bg-yellow-100 text-yellow-800',
        pending_rm2_approval: 'bg-yellow-100 text-yellow-800',
        pending_hr_confirmation: 'bg-blue-100 text-blue-800',
        approved: 'bg-green-100 text-green-800',
        rejected: 'bg-red-100 text-red-800',
        cancelled: 'bg-gray-100 text-gray-800',
        withdrawn: 'bg-gray-100 text-gray-600',
        pending_admin_correction: 'bg-indigo-100 text-indigo-800',
        correction_made: 'bg-emerald-100 text-emerald-800',
    };
    
    let displayText = (status || '').replace(/_/g, ' ');
    const isPending = status === 'pending_manager_approval' || status === 'pending_hr_confirmation';
    
    let activeApproverName: string | null = null;
    let activeApproverPhotoUrl: string | null = null;
    
    // Show approver name for pending statuses
    if (isPending && approverName) {
        displayText = `Pending from ${approverName}`;
        activeApproverName = typeof approverName === 'string' ? approverName : (approverName as any)?.name || null;
        activeApproverPhotoUrl = approverPhotoUrl || null;
    }
    // Show who approved for approved status
    else if (status === 'approved' && approvalHistory && approvalHistory.length > 0) {
        const lastApprover = approvalHistory[approvalHistory.length - 1];
        const name = lastApprover?.approverName || lastApprover?.approver_name;
        if (name) {
            displayText = `Approved by ${name}`;
            activeApproverName = typeof name === 'string' ? name : (name as any)?.name || null;
            activeApproverPhotoUrl = lastApprover?.approverPhotoUrl || null;
        }
    }
    // Show who rejected for rejected status
    else if (status === 'rejected' && approvalHistory && approvalHistory.length > 0) {
        const lastApprover = approvalHistory[approvalHistory.length - 1];
        const name = lastApprover?.approverName || lastApprover?.approver_name;
        if (name) {
            displayText = `Rejected by ${name}`;
            activeApproverName = typeof name === 'string' ? name : (name as any)?.name || null;
            activeApproverPhotoUrl = lastApprover?.approverPhotoUrl || null;
        }
    }
    
    const showAvatar = !!activeApproverName;
    
    return (
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-full capitalize ${styles[status] || 'bg-gray-100 text-gray-800'}`}>
            {showAvatar && activeApproverName && (
                activeApproverPhotoUrl ? (
                    <img src={activeApproverPhotoUrl} alt={activeApproverName} className="h-4 w-4 rounded-full object-cover shrink-0" />
                ) : (
                    <span className="h-4 w-4 rounded-full bg-white/50 flex items-center justify-center text-[10px] font-bold text-current shrink-0">
                        {(activeApproverName || 'A').charAt(0).toUpperCase()}
                    </span>
                )
            )}
            <span>{displayText}</span>
        </span>
    );
};

const ClaimStatusChip: React.FC<{ status: ExtraWorkLog['status'] }> = ({ status }) => {
    const styles = {
        Pending: 'bg-yellow-100 text-yellow-800',
        Approved: 'bg-green-100 text-green-800',
        Rejected: 'bg-red-100 text-red-800',
    };
    return <span className={`px-2 py-0.5 text-xs font-medium rounded-full capitalize ${styles[status]}`}>{status}</span>;
};


const LeaveManagement: React.FC = () => {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const urlEmployeeId = searchParams.get('employeeId') || searchParams.get('userId');
    const { user } = useAuthStore();
    const [requests, setRequests] = useState<LeaveRequest[]>([]);
    const [claims, setClaims] = useState<ExtraWorkLog[]>([]);
    const [otClaims, setOtClaims] = useState<ExtraWorkLog[]>([]);
    const [otStatusFilter, setOtStatusFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
    const [totalItems, setTotalItems] = useState(0);
    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [isLoading, setIsLoading] = useState(true);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [isSendingReminder, setIsSendingReminder] = useState(false);
    const [isInitialLoading, setIsInitialLoading] = useState(true);
    const [filter, setFilter] = useState<LeaveRequestStatus | 'all' | 'claims' | 'ot_approvals' | 'holiday_selection' | 'corrections' | 'sick_leave' | 'earned_leave' | 'lop_leave' | 'comp_off_leave' | 'permission' | 'child_care_leave' | 'blue_leave_work'>(urlEmployeeId ? 'all' : 'pending_manager_approval');
    const [allUsers, setAllUsers] = useState<any[]>([]);
    const [chartRequests, setChartRequests] = useState<LeaveRequest[]>([]);
    const [isManualEntryModalOpen, setIsManualEntryModalOpen] = useState(false);
    const [correctionRequestId, setCorrectionRequestId] = useState<string | null>(null);
    const [userHolidays, setUserHolidays] = useState<(UserHoliday & { userName?: string })[]>([]);
    const [poolHolidays, setPoolHolidays] = useState<any[]>([]);
    const [selectedUserId, setSelectedUserId] = useState<string>(urlEmployeeId || 'all');
    const [startDate, setStartDate] = useState<string>('');
    const [endDate, setEndDate] = useState<string>('');

    const [activePreset, setActivePreset] = useState<string>('This Month');

    const handleSendPendingReminders = async () => {
        if (isSendingReminder) return;
        setIsSendingReminder(true);
        try {
            const res = await api.triggerPendingLeaveReminders('sudhan@paradigmfms.com');
            if (res.sentCount === 0) {
                setToast({ message: res.message || 'No pending manager leave approvals found.', type: 'info' as any });
            } else {
                setToast({
                    message: `Reminder sent to ${res.managersCount} manager(s) (${res.sentCount} email(s), CC: sudhan@paradigmfms.com). Logged in Delivery Logs.`,
                    type: 'success',
                });
            }
        } catch (err: any) {
            console.error('Failed to send pending leave reminders:', err);
            setToast({ message: err?.message || 'Failed to send pending leave reminders.', type: 'error' });
        } finally {
            setIsSendingReminder(false);
        }
    };

    const handleApplyPreset = useCallback((preset: string) => {
        setActivePreset(preset);
        const today = new Date();
        let start: Date | null = startOfDay(today);
        let end: Date | null = endOfDay(today);

        switch (preset) {
            case 'Today':
                start = startOfDay(today);
                end = endOfDay(today);
                break;
            case 'Yesterday':
                start = startOfDay(subDays(today, 1));
                end = endOfDay(subDays(today, 1));
                break;
            case 'This Month':
                start = startOfMonth(today);
                end = endOfDay(today);
                break;
            case 'Last Month':
                start = startOfMonth(subMonths(today, 1));
                end = endOfMonth(subMonths(today, 1));
                break;
            case 'This Year':
                start = startOfYear(today);
                end = endOfDay(today);
                break;
            case 'All Time':
                start = null;
                end = null;
                break;
            default:
                return;
        }

        setStartDate(start ? format(start, 'yyyy-MM-dd') : '');
        setEndDate(end ? format(end, 'yyyy-MM-dd') : '');
    }, []);

    // Sync URL search parameters if they change (e.g. clicking Direct from notification panel)
    useEffect(() => {
        const urlEmployeeId = searchParams.get('employeeId') || searchParams.get('userId');
        if (urlEmployeeId) {
            setSelectedUserId(urlEmployeeId);
            setFilter('all');
            handleApplyPreset('This Year');
        }
    }, [searchParams, handleApplyPreset]);

    // Helper for safe date parsing and formatting
    const parseSafeDate = (d: any): Date | null => {
        if (!d) return null;
        if (d instanceof Date) return isNaN(d.getTime()) ? null : d;
        try {
            const date = typeof d === 'string' && d.includes('T') ? new Date(d) : new Date(String(d).replace(/-/g, '/'));
            return isNaN(date.getTime()) ? null : date;
        } catch {
            return null;
        }
    };

    const formatSafeDate = (date: any, formatStr: string, fallback = 'N/A') => {
        const d = parseSafeDate(date);
        if (!d) return fallback;
        try {
            return format(d, formatStr);
        } catch {
            return fallback;
        }
    };
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
    // Months this approver has a 48h unlock for (approved by an admin/director)
    const [unlockedMonths, setUnlockedMonths] = useState<Set<string>>(new Set());
    const { handleLockError, openUnlockPrompt, unlockModal } = useLeaveApprovalUnlockPrompt();
    const [actioningId, setActioningId] = useState<string | null>(null);
    const [teamIds, setTeamIds] = useState<string[]>([]);
    const isMobile = useMediaQuery('(max-width: 767px)');
    const [isCompOffFeatureEnabled, setIsCompOffFeatureEnabled] = useState(true);
    const [isRejectModalOpen, setIsRejectModalOpen] = useState(false);
    const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
    const [claimToReject, setClaimToReject] = useState<ExtraWorkLog | null>(null);
    const [requestToCancel, setRequestToCancel] = useState<LeaveRequest | null>(null);
    const [finalConfirmationRole, setFinalConfirmationRole] = useState<string>('hr');
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [requestToEdit, setRequestToEdit] = useState<LeaveRequest | null>(null);
    const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
    const [isExporting, setIsExporting] = useState(false);
    const [auditLogs, setAuditLogs] = useState<any[]>([]);
    const [correctionView, setCorrectionView] = useState<'pending' | 'corrected' | 'logs'>('pending');
    const [editHolidayUser, setEditHolidayUser] = useState<any | null>(null);
    const [editHolidaySelections, setEditHolidaySelections] = useState<{holidayName: string; holidayDate: string}[]>([]);
    const [isSavingHolidays, setIsSavingHolidays] = useState(false);
    const [holidayStatusFilter, setHolidayStatusFilter] = useState<'all' | 'completed' | 'partial' | 'pending' | 'over'>('all');
    const [selectedLeaveRequest, setSelectedLeaveRequest] = useState<LeaveRequest | null>(null);
    const [isDetailsModalOpen, setIsDetailsModalOpen] = useState(false);
    const exportMenuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        handleApplyPreset('This Month');
    }, []);

    useEffect(() => {
        const checkFeature = async () => {
            try {
                await api.checkCompOffTableExists();
                setIsCompOffFeatureEnabled(true);
            } catch (e) {
                setIsCompOffFeatureEnabled(false);
            }
        };
        const fetchSettings = async () => {
            try {
                const settings = await api.getApprovalWorkflowSettings();
                setFinalConfirmationRole(settings.finalConfirmationRole);
            } catch (e) {
                console.error('Failed to fetch approval settings:', e);
            }
        };
        const fetchUsers = async () => {
            try {
                const isFullAccess = ['admin', 'super_admin', 'hr', 'management'].includes(user?.role || '');
                let users;
                if (isFullAccess) {
                    users = await api.getUsers({ fetchAll: true });
                    setTeamIds([]); // No restriction for full access
                } else {
                    users = await api.getTeamMembers(user?.id || '');
                    setTeamIds(users.map((u: any) => u.id));
                }
                setAllUsers(users.sort((a: any, b: any) => a.name.localeCompare(b.name)));
            } catch (e) {
                console.error('Failed to fetch users:', e);
            }
        };
        checkFeature();
        fetchSettings();
        fetchUsers();
    }, []);

    const fetchData = useCallback(async (options?: { silent?: boolean }) => {
        if (!user) return;
        const silent = options?.silent ?? false;
        if (!silent) {
            setIsLoading(true);
        }
        setIsRefreshing(true);
        try {
            const isApprover = ['admin', 'super_admin', 'hr', 'hr_ops', 'operation_manager', 'site_manager', 'reporting_manager', 'chief_experience_officer', 'management', 'director'].includes(user.role) 
                || user.role?.includes('manager') 
                || (user as any)?.permissions?.includes('manage_leave_requests')
                || (teamIds && teamIds.length > 0);
            
            // Determine filter based on role and current filter tab
            const leaveFilter: any = { 
                status: (filter !== 'all' && filter !== 'claims' && filter !== 'ot_approvals' && filter !== 'holiday_selection' && filter !== 'corrections' && filter !== 'sick_leave' && filter !== 'earned_leave' && filter !== 'lop_leave' && filter !== 'comp_off_leave' && filter !== 'permission' && filter !== 'child_care_leave' && filter !== 'blue_leave_work') ? filter : undefined,
                userId: selectedUserId !== 'all' ? selectedUserId : undefined,
                startDate: startDate || undefined,
                endDate: endDate || undefined,
                page: currentPage,
                pageSize: pageSize
            };

            if (filter === 'sick_leave') {
                leaveFilter.leaveType = 'Sick';
            } else if (filter === 'earned_leave') {
                leaveFilter.leaveType = 'Earned';
            } else if (filter === 'lop_leave') {
                leaveFilter.leaveType = 'Loss of Pay';
            } else if (filter === 'comp_off_leave') {
                leaveFilter.leaveType = 'Comp Off';
            } else if (filter === 'permission') {
                leaveFilter.leaveType = 'Permission';
            } else if (filter === 'child_care_leave') {
                leaveFilter.leaveType = 'Child Care';
            } else if (filter === 'blue_leave_work') {
                leaveFilter.leaveType = 'Blue Leave Work';
            }

            // Admin / SuperAdmin / HR / Management see all requests.
            if (!['admin', 'super_admin', 'hr', 'management'].includes(user.role)) {
                // For managers, get their team's requests
                const teamMembers = await api.getTeamMembers(user.id);
                const teamIds = teamMembers.map(m => m.id);
                
                // If a specific user is selected, ensure they are in the team
                if (selectedUserId !== 'all') {
                    leaveFilter.userId = teamIds.includes(selectedUserId) ? selectedUserId : 'none';
                } else {
                    leaveFilter.userIds = teamIds;
                }
            }

            const claimsFilter = {
                status: isApprover ? 'Pending' : undefined,
                userId: selectedUserId !== 'all' ? selectedUserId : undefined,
                startDate: startDate || undefined,
                endDate: endDate || undefined,
                page: currentPage,
                pageSize: pageSize
            };

            const otClaimsFilter = {
                claimType: 'OT',
                status: otStatusFilter === 'all' ? undefined : otStatusFilter === 'pending' ? 'Pending' : otStatusFilter === 'approved' ? 'Approved' : 'Rejected',
                userId: selectedUserId !== 'all' ? selectedUserId : undefined,
                startDate: startDate || undefined,
                endDate: endDate || undefined,
                page: currentPage,
                pageSize: pageSize
            };

            // Stats filter (fetches all leaves for the selected range/employee without pagination)
            const statsFilter: any = {
                userId: selectedUserId !== 'all' ? selectedUserId : undefined,
                startDate: startDate || undefined,
                endDate: endDate || undefined,
            };
            if (!['admin', 'super_admin', 'hr', 'management'].includes(user.role)) {
                const teamMembers = await api.getTeamMembers(user.id);
                const teamIds = teamMembers.map(m => m.id);
                if (selectedUserId !== 'all') {
                    statsFilter.userId = teamIds.includes(selectedUserId) ? selectedUserId : 'none';
                } else {
                    statsFilter.userIds = teamIds;
                }
            }

            const [leaveRes, claimsRes, otRes, allUserHolidaysRes, settingsRes, auditLogsRes, statsRes] = await Promise.all([
                filter === 'corrections' 
                    ? api.getLeaveRequests({ 
                        ...leaveFilter, 
                        status: correctionView === 'pending' ? 'pending_admin_correction' : 
                                correctionView === 'corrected' ? 'correction_made' : 
                                ['pending_admin_correction', 'correction_made']
                      })
                    : api.getLeaveRequests(leaveFilter),
                filter === 'claims' && isApprover ? api.getExtraWorkLogs(claimsFilter) : Promise.resolve({ data: [], total: 0 }),
                filter === 'ot_approvals' && isApprover ? api.getExtraWorkLogs(otClaimsFilter) : Promise.resolve({ data: [], total: 0 }),
                filter === 'holiday_selection' ? api.getAllUserHolidays() : Promise.resolve([]),
                filter === 'holiday_selection' ? api.getInitialAppData() : Promise.resolve(null),
                filter === 'corrections' ? api.getAttendanceAuditLogs(startDate || startOfMonth(new Date()).toISOString(), endDate || endOfMonth(new Date()).toISOString()) : Promise.resolve([]),
                api.getLeaveRequests(statsFilter)
            ]);

            let finalRequests = leaveRes.data;
            if (filter === 'corrections') {
                // For corrections, we use the API filtered status, so just ensure it's mapped correctly
                finalRequests = leaveRes.data;
            }

            // Map names for audit logs
            const userMap = new Map((allUsers.length > 0 ? allUsers : []).map(u => [u.id, u.name]));
            const mappedAuditLogs = auditLogsRes.map((log: any) => ({
                ...log,
                performerName: userMap.get(log.performedBy) || 'Unknown',
                targetName: userMap.get(log.targetUserId) || 'Unknown'
            }));

            setRequests(finalRequests);
            setChartRequests(statsRes.data || []);
            setClaims(claimsRes.data);
            setOtClaims(otRes.data);
            setUserHolidays(allUserHolidaysRes);
            setAuditLogs(mappedAuditLogs);
            if (settingsRes) {
                // Pool holidays are in attendance settings, NOT in the holidays table
                const attendanceRules = settingsRes.settings?.attendanceSettings || settingsRes.settings?.attendance_settings;
                const pool = attendanceRules?.office?.holidayPool || attendanceRules?.office?.holiday_pool || HOLIDAY_SELECTION_POOL;
                setPoolHolidays(pool);
            }
            setTotalItems(
                filter === 'claims' ? claimsRes.total : 
                filter === 'ot_approvals' ? otRes.total :
                filter === 'holiday_selection' ? allUserHolidaysRes.length : 
                leaveRes.total
            );
        } catch (error) {
            console.error('Failed to load approval data:', error);
            if (!silent) {
                setToast({ message: 'Failed to load approval data.', type: 'error' });
            }
        } finally {
            setIsLoading(false);
            setIsRefreshing(false);
            setIsInitialLoading(false);
        }
    }, [user, filter, currentPage, pageSize, selectedUserId, startDate, endDate, correctionView, otStatusFilter]);

    useEffect(() => {
        setCurrentPage(1); // Reset to page 1 when filter changes
    }, [filter, selectedUserId, startDate, endDate, correctionView, otStatusFilter]);

    useEffect(() => {
        fetchData();
    }, [fetchData]);

    useEffect(() => {
        if (!user?.id) return;
        api.getActiveLeaveApprovalUnlockMonths(user.id).then(setUnlockedMonths).catch(() => {});
    }, [user?.id, requests]);

    const handleAction = async (id: string, action: 'approve' | 'reject' | 'confirm') => {
        if (!user) return;
        if (action === 'approve' || action === 'confirm') {
            const targetReq = requests.find(r => r.id === id);
            const lockStatus = isLeaveApprovalLocked(targetReq?.startDate, undefined, unlockedMonths);
            if (lockStatus.locked && lockStatus.lockMonth) {
                openUnlockPrompt(lockStatus.lockMonth, id, lockStatus.reason);
                return;
            }
        }
        setActioningId(id);

        // Capture previous state for potential rollback
        const prevRequests = [...requests];
        const prevChartRequests = [...chartRequests];
        const prevTotalItems = totalItems;

        // 1. Optimistic Update:
        if (filter === 'pending_manager_approval' || filter === 'pending_hr_confirmation') {
            setRequests(prev => prev.filter(r => r.id !== id));
            setTotalItems(prev => Math.max(0, prev - 1));
        } else {
            const nextStatus: LeaveRequestStatus = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'approved';
            setRequests(prev => prev.map(r => r.id === id ? {
                ...r,
                status: nextStatus,
                currentApproverName: null,
                currentApproverId: null
            } : r));
        }

        // Also update chartRequests optimistically
        setChartRequests(prev => prev.map(r => r.id === id ? {
            ...r,
            status: (action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'approved') as LeaveRequestStatus
        } : r));

        try {
            switch (action) {
                case 'approve':
                    await api.approveLeaveRequest(id, user.id);
                    break;
                case 'reject':
                    await api.rejectLeaveRequest(id, user.id);
                    break;
                case 'confirm':
                    await api.confirmLeaveByHR(id, user.id);
                    break;
            }
            setToast({ message: `Request actioned successfully.`, type: 'success' });
            // Background silent sync so the UI doesn't flash or unmount
            await fetchData({ silent: true });
        } catch (error) {
            console.error('Failed to action request:', error);
            setRequests(prevRequests);
            setChartRequests(prevChartRequests);
            setTotalItems(prevTotalItems);
            if (handleLockError(error)) return;
            setToast({ message: error instanceof Error && error.message ? error.message : 'Failed to update request.', type: 'error' });
        } finally {
            setActioningId(null);
        }
    };

    const handleApproveClaim = async (claimId: string) => {
        if (!user) return;
        setActioningId(claimId);
        const prevClaims = [...claims];
        const prevOtClaims = [...otClaims];
        const prevTotalItems = totalItems;
        setClaims(prev => prev.filter(c => c.id !== claimId));
        setOtClaims(prev => prev.filter(c => c.id !== claimId));
        setTotalItems(prev => Math.max(0, prev - 1));
        try {
            await api.approveExtraWorkClaim(claimId, user.id);
            setToast({ message: 'Claim approved successfully.', type: 'success' });
            await fetchData({ silent: true });
        } catch (error) {
            console.error('Failed to approve claim:', error);
            setClaims(prevClaims);
            setOtClaims(prevOtClaims);
            setTotalItems(prevTotalItems);
            setToast({ message: 'Failed to approve claim.', type: 'error' });
        } finally {
            setActioningId(null);
        }
    };

    const handleRejectClaim = async (reason: string) => {
        if (!user || !claimToReject) return;
        setActioningId(claimToReject.id);
        const prevClaims = [...claims];
        const prevOtClaims = [...otClaims];
        const prevTotalItems = totalItems;
        setClaims(prev => prev.filter(c => c.id !== claimToReject.id));
        setOtClaims(prev => prev.filter(c => c.id !== claimToReject.id));
        setTotalItems(prev => Math.max(0, prev - 1));
        try {
            await api.rejectExtraWorkClaim(claimToReject.id, user.id, reason);
            setToast({ message: 'Claim rejected successfully.', type: 'success' });
            await fetchData({ silent: true });
        } catch (error) {
            console.error('Failed to reject claim:', error);
            setClaims(prevClaims);
            setOtClaims(prevOtClaims);
            setTotalItems(prevTotalItems);
            setToast({ message: 'Failed to reject claim.', type: 'error' });
        } finally {
            setActioningId(null);
            setIsRejectModalOpen(false);
            setClaimToReject(null);
        }
    };


    const handleUpdateLeaveRequest = async (updates: Partial<LeaveRequest>) => {
        if (!user || !requestToEdit) return;
        setActioningId(requestToEdit.id);
        const prevRequests = [...requests];
        setRequests(prev => prev.map(r => r.id === requestToEdit.id ? { ...r, ...updates } : r));
        try {
            // 1. If leaveType changed, update it first via updateLeaveType to trigger comp off logs adjustments
            if (updates.leaveType && updates.leaveType !== requestToEdit.leaveType) {
                await api.updateLeaveType(requestToEdit.id, updates.leaveType);
            }
            
            // 2. Update all other parameters (dates, dayOption, reason, correctionDetails)
            await api.updateLeaveRequest(requestToEdit.id, updates);
            
            // If it was a correction request, mark it as made so it moves out of pending
            if (requestToEdit.status === 'pending_admin_correction') {
                await api.markCorrectionAsMade(requestToEdit.id, user.id);
            }

            setToast({ message: 'Leave request updated successfully.', type: 'success' });
            await fetchData({ silent: true });
        } catch (error) {
            console.error('Failed to update leave request:', error);
            setRequests(prevRequests);
            setToast({ message: 'Failed to update leave request.', type: 'error' });
        } finally {
            setActioningId(null);
            setIsEditModalOpen(false);
            setRequestToEdit(null);
        }
    };


    const handleCancelLeave = async (reason: string) => {
        if (!user || !requestToCancel) return;
        setActioningId(requestToCancel.id);
        const prevRequests = [...requests];
        const prevChartRequests = [...chartRequests];
        const prevTotalItems = totalItems;
        if (filter === 'approved') {
            setRequests(prev => prev.filter(r => r.id !== requestToCancel.id));
            setTotalItems(prev => Math.max(0, prev - 1));
        } else {
            setRequests(prev => prev.map(r => r.id === requestToCancel.id ? { ...r, status: 'cancelled' } : r));
        }
        setChartRequests(prev => prev.map(r => r.id === requestToCancel.id ? { ...r, status: 'cancelled' } : r));

        try {
            await api.cancelApprovedLeave(requestToCancel.id, user.id, reason);
            setToast({ message: 'Leave cancelled successfully.', type: 'success' });
            await fetchData({ silent: true });
        } catch (error) {
            console.error('Failed to cancel leave:', error);
            setRequests(prevRequests);
            setChartRequests(prevChartRequests);
            setTotalItems(prevTotalItems);
            setToast({ message: 'Failed to cancel leave.', type: 'error' });
        } finally {
            setActioningId(null);
            setIsCancelModalOpen(false);
            setRequestToCancel(null);
        }
    };

    const handleSaveHolidays = async () => {
        if (!editHolidayUser) return;
        setIsSavingHolidays(true);
        try {
            const year = new Date().getFullYear();
            await api.saveUserHolidays(editHolidayUser.id, editHolidaySelections.map(h => ({
                holidayName: h.holidayName,
                holidayDate: h.holidayDate,
                year
            })));
            setToast({ message: `Holidays updated for ${editHolidayUser.name}`, type: 'success' });
            setEditHolidayUser(null);
            await fetchData({ silent: true });
        } catch (err) {
            setToast({ message: 'Failed to save holiday selection.', type: 'error' });
        } finally {
            setIsSavingHolidays(false);
        }
    };

    const handleReconsiderLeave = async (request: LeaveRequest) => {
        if (!user) return;
        if (!window.confirm('Are you sure you want to reconsider this rejected request? It will be reset to Pending Manager Approval.')) return;
        
        setActioningId(request.id);
        const prevRequests = [...requests];
        const prevTotalItems = totalItems;
        if (filter === 'rejected') {
            setRequests(prev => prev.filter(r => r.id !== request.id));
            setTotalItems(prev => Math.max(0, prev - 1));
        }
        try {
            await api.reconsiderLeaveRequest(request.id, user.id);
            setToast({ message: 'Request reset for reconsideration.', type: 'success' });
            await fetchData({ silent: true });
        } catch (error) {
            console.error('Failed to reconsider leave:', error);
            setRequests(prevRequests);
            setTotalItems(prevTotalItems);
            setToast({ message: 'Failed to reconsider leave.', type: 'error' });
        } finally {
            setActioningId(null);
        }
    };

    // Close export menu on outside click
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
                setIsExportMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const fetchAllForExport = async (statusFilter: any): Promise<LeaveRequest[]> => {
        if (!user) return [];

        let actualStatus: any = statusFilter !== 'all' ? statusFilter : undefined;
        let exportLeaveType: string | undefined = undefined;

        if (statusFilter === 'sick_leave') {
            actualStatus = undefined;
            exportLeaveType = 'Sick';
        } else if (statusFilter === 'earned_leave') {
            actualStatus = undefined;
            exportLeaveType = 'Earned';
        } else if (statusFilter === 'lop_leave') {
            actualStatus = undefined;
            exportLeaveType = 'Loss of Pay';
        } else if (statusFilter === 'comp_off_leave') {
            actualStatus = undefined;
            exportLeaveType = 'Comp Off';
        } else if (statusFilter === 'permission') {
            actualStatus = undefined;
            exportLeaveType = 'Permission';
        } else if (statusFilter === 'child_care_leave') {
            actualStatus = undefined;
            exportLeaveType = 'Child Care';
        } else if (statusFilter === 'blue_leave_work') {
            actualStatus = undefined;
            exportLeaveType = 'Blue Leave Work';
        } else {
            // Inherit from active filter if the current tab is category-specific
            if (filter === 'sick_leave') {
                exportLeaveType = 'Sick';
            } else if (filter === 'earned_leave') {
                exportLeaveType = 'Earned';
            } else if (filter === 'lop_leave') {
                exportLeaveType = 'Loss of Pay';
            } else if (filter === 'comp_off_leave') {
                exportLeaveType = 'Comp Off';
            } else if (filter === 'permission') {
                exportLeaveType = 'Permission';
            } else if (filter === 'child_care_leave') {
                exportLeaveType = 'Child Care';
            } else if (filter === 'blue_leave_work') {
                exportLeaveType = 'Blue Leave Work';
            }
        }

        const leaveFilter: any = {
            status: actualStatus,
            leaveType: exportLeaveType,
            userId: selectedUserId !== 'all' ? selectedUserId : undefined,
            startDate: startDate || undefined,
            endDate: endDate || undefined,
            page: 1,
            pageSize: 10000, 
        };

        if (!['admin', 'super_admin', 'hr', 'management'].includes(user.role)) {
            const teamMembers = await api.getTeamMembers(user.id);
            const teamIds = teamMembers.map(m => m.id);
            if (selectedUserId !== 'all') {
                leaveFilter.userId = teamIds.includes(selectedUserId) ? selectedUserId : 'none';
            } else {
                leaveFilter.userIds = teamIds;
            }
        }

        const res = await api.getLeaveRequests(leaveFilter);
        return res.data;
    };

    const prepareReportData = (data: LeaveRequest[]) => {
        return data.map(req => ({
            ...req,
            startDate: formatSafeDate(req.startDate, 'dd MMM yyyy'),
            endDate: formatSafeDate(req.endDate, 'dd MMM yyyy'),
            createdAt: formatSafeDate((req as any).createdAt, 'dd MMM yyyy HH:mm'),
            status: req.status.replace(/_/g, ' ').toUpperCase(),
            dayOption: req.dayOption || 'N/A'
        }));
    };

    const REPORT_COLUMNS_EXCEL: GenericReportColumn[] = [
        { header: 'Employee', key: 'userName', width: 25 },
        { header: 'Leave Type', key: 'leaveType', width: 15 },
        { header: 'Start Date', key: 'startDate', width: 15 },
        { header: 'End Date', key: 'endDate', width: 15 },
        { header: 'Option', key: 'dayOption', width: 10 },
        { header: 'Reason', key: 'reason', width: 40 },
        { header: 'Status', key: 'status', width: 20 },
        { header: 'Applied On', key: 'createdAt', width: 20 },
    ];

    const REPORT_COLUMNS_PDF: PDFReportColumn[] = [
        { header: 'Employee', key: 'userName', width: 35 },
        { header: 'Leave Type', key: 'leaveType', width: 25 },
        { header: 'Start Date', key: 'startDate', width: 28 },
        { header: 'End Date', key: 'endDate', width: 28 },
        { header: 'Option', key: 'dayOption', width: 18 },
        { header: 'Reason', key: 'reason', width: 65 },
        { header: 'Status', key: 'status', width: 40 },
        { header: 'Applied On', key: 'createdAt', width: 30 },
    ];

    const getStatusLabel = (status: any) => {
        const labels: Record<string, string> = {
            approved: 'Approved',
            rejected: 'Rejected',
            pending_manager_approval: 'Pending',
            pending_hr_confirmation: 'Pending HR',
            sick_leave: 'Sick Leave',
            earned_leave: 'Earned Leave',
            lop_leave: 'LOP',
            comp_off_leave: 'Comp Off',
            child_care_leave: 'Child Care Leave',
            blue_leave_work: 'Blue Leaves',
            all: 'All',
        };
        return labels[status] || status.replace(/_/g, ' ');
    };

    const handleExportExcel = async (statusFilter: any) => {
        setIsExporting(true);
        setIsExportMenuOpen(false);
        try {
            const data = await fetchAllForExport(statusFilter);
            if (data.length === 0) {
                setToast({ message: `No ${getStatusLabel(statusFilter).toLowerCase()} leave records found.`, type: 'error' });
                return;
            }
            const reportData = prepareReportData(data);
            
            let docTitle = `Leave Requests — ${getStatusLabel(statusFilter)}`;
            let filePrefix = `Leave_${getStatusLabel(statusFilter).replace(/\s/g, '_')}`;
            if (filter === 'sick_leave' || filter === 'earned_leave' || filter === 'lop_leave' || filter === 'comp_off_leave' || filter === 'child_care_leave' || filter === 'blue_leave_work') {
                const categoryLabel = getStatusLabel(filter);
                if (statusFilter === 'all' || statusFilter === filter) {
                    docTitle = `${categoryLabel} Requests`;
                    filePrefix = `${categoryLabel.replace(/\s/g, '_')}_Requests`;
                } else {
                    docTitle = `${categoryLabel} Requests — ${getStatusLabel(statusFilter)}`;
                    filePrefix = `${categoryLabel.replace(/\s/g, '_')}_Requests_${getStatusLabel(statusFilter).replace(/\s/g, '_')}`;
                }
            }

            await exportGenericReportToExcel(
                reportData,
                REPORT_COLUMNS_EXCEL,
                docTitle,
                {
                    startDate: parseSafeDate(startDate) || new Date(new Date().getFullYear(), 0, 1),
                    endDate: parseSafeDate(endDate) || new Date(),
                },
                `${filePrefix}_${getFileSuffix()}`,
                undefined,
                user?.name
            );
            setToast({ message: `${getStatusLabel(statusFilter)} leave report exported to Excel.`, type: 'success' });
        } catch (error) {
            console.error('Excel export failed:', error);
            setToast({ message: 'Failed to export Excel report.', type: 'error' });
        } finally {
            setIsExporting(false);
        }
    };

    const handleExportPDF = async (statusFilter: any) => {
        setIsExporting(true);
        setIsExportMenuOpen(false);
        try {
            const data = await fetchAllForExport(statusFilter);
            if (data.length === 0) {
                setToast({ message: `No ${getStatusLabel(statusFilter).toLowerCase()} leave records found.`, type: 'error' });
                return;
            }
            const reportData = prepareReportData(data);
            
            let docTitle = `Leave Requests — ${getStatusLabel(statusFilter)}`;
            let filePrefix = `Leave_${getStatusLabel(statusFilter).replace(/\s/g, '_')}_Report`;
            if (filter === 'sick_leave' || filter === 'earned_leave' || filter === 'lop_leave' || filter === 'comp_off_leave' || filter === 'child_care_leave' || filter === 'blue_leave_work') {
                const categoryLabel = getStatusLabel(filter);
                if (statusFilter === 'all' || statusFilter === filter) {
                    docTitle = `${categoryLabel} Requests`;
                    filePrefix = `${categoryLabel.replace(/\s/g, '_')}_Requests_Report`;
                } else {
                    docTitle = `${categoryLabel} Requests — ${getStatusLabel(statusFilter)}`;
                    filePrefix = `${categoryLabel.replace(/\s/g, '_')}_Requests_${getStatusLabel(statusFilter).replace(/\s/g, '_')}_Report`;
                }
            }

            exportLeaveReportToPDF({
                title: docTitle,
                subtitle: getReportSubtitle(),
                columns: REPORT_COLUMNS_PDF,
                data: reportData,
                fileName: `${filePrefix}_${getFileSuffix()}`,
                generatedBy: user?.name,
            });
            setToast({ message: `${getStatusLabel(statusFilter)} leave report exported to PDF.`, type: 'success' });
        } catch (error) {
            console.error('PDF export failed:', error);
            setToast({ message: 'Failed to export PDF report.', type: 'error' });
        } finally {
            setIsExporting(false);
        }
    };

    const getReportSubtitle = () => {
        if (!startDate && !endDate) return 'All Records';
        if (startDate && endDate) {
            if (startDate === endDate) return `Date: ${formatSafeDate(startDate, 'dd MMM yyyy')}`;
            return `Period: ${formatSafeDate(startDate, 'dd MMM yyyy')} - ${formatSafeDate(endDate, 'dd MMM yyyy')}`;
        }
        if (startDate) return `Since: ${formatSafeDate(startDate, 'dd MMM yyyy')}`;
        return `Until: ${formatSafeDate(endDate, 'dd MMM yyyy')}`;
    };

    const getFileSuffix = () => {
        if (!startDate && !endDate) return 'All_Time';
        
        const sDate = parseSafeDate(startDate);
        const eDate = parseSafeDate(endDate);

        if (sDate && eDate && formatSafeDate(sDate, 'yyyyMMdd') === formatSafeDate(eDate, 'yyyyMMdd')) {
            return formatSafeDate(sDate, 'yyyyMMdd');
        }

        const s = sDate ? formatSafeDate(sDate, 'yyyyMMdd') : 'Start';
        const e = eDate ? formatSafeDate(eDate, 'yyyyMMdd') : 'End';
        return `${s}_to_${e}`;
    };

    type ExportStatusOption = { label: string; value: LeaveRequestStatus | 'all'; color: string; icon: string };
    const EXPORT_STATUS_OPTIONS: ExportStatusOption[] = [
        { label: 'Approved Leaves', value: 'approved', color: '#16a34a', icon: '✓' },
        { label: 'Rejected Leaves', value: 'rejected', color: '#dc2626', icon: '✗' },
        { label: 'Pending Leaves', value: 'pending_manager_approval', color: '#d97706', icon: '⏳' },
        { label: 'Corrections Applied', value: 'correction_made', color: '#10b981', icon: '🛠️' },
        { label: 'All Leaves', value: 'all', color: '#475569', icon: '📋' },
    ];

    const filterTabs: Array<LeaveRequestStatus | 'all' | 'claims' | 'ot_approvals' | 'holiday_selection' | 'corrections' | 'sick_leave' | 'earned_leave' | 'lop_leave' | 'comp_off_leave' | 'permission' | 'child_care_leave' | 'blue_leave_work'> = [
        'pending_manager_approval', 
        'ot_approvals',
        'claims', 
        'pending_hr_confirmation', 
        'holiday_selection', 
        'corrections', 
        'child_care_leave',
        'comp_off_leave',
        'blue_leave_work',
        'earned_leave',
        'lop_leave',
        'permission',
        'sick_leave',
        'approved', 
        'rejected', 
        'all'
    ]
        .filter(tab => {
            // Hide 'pending_hr_confirmation' tab if finalConfirmationRole is 'reporting_manager'
            if (tab === 'pending_hr_confirmation' && finalConfirmationRole === 'reporting_manager') {
                return false;
            }
            return true;
        }) as any;

    const handleDeleteLeave = async (id: string) => {
        if (!window.confirm('Are you sure you want to permanently delete this leave record? This action cannot be undone.')) return;
        
        setActioningId(id);
        const prevRequests = [...requests];
        const prevChartRequests = [...chartRequests];
        const prevTotalItems = totalItems;
        setRequests(prev => prev.filter(r => r.id !== id));
        setChartRequests(prev => prev.filter(r => r.id !== id));
        setTotalItems(prev => Math.max(0, prev - 1));
        try {
            await api.deleteLeaveRequest(id);
            setToast({ message: 'Leave record deleted successfully', type: 'success' });
            // Refresh data silently
            await fetchData({ silent: true });
        } catch (err: any) {
            setRequests(prevRequests);
            setChartRequests(prevChartRequests);
            setTotalItems(prevTotalItems);
            setToast({ message: err.message || 'Failed to delete record', type: 'error' });
        } finally {
            setActioningId(null);
        }
    };

    /** HR/admin withdraws a pending request for the employee (e.g. a leave that unlocked the late-arrival gate). */
    const handleWithdrawOnBehalf = async (request: LeaveRequest) => {
        if (!user) return;
        const who = (request as any).userName || 'the employee';
        if (!window.confirm(`Withdraw this leave request on behalf of ${who}?`)) return;
        setActioningId(request.id);
        try {
            await api.withdrawLeaveRequestOnBehalf(request.id, user.id);
            setToast({ message: 'Leave request withdrawn on behalf of the employee.', type: 'success' });
            await fetchData({ silent: true });
        } catch (err: any) {
            setToast({ message: err.message || 'Failed to withdraw the request', type: 'error' });
        } finally {
            setActioningId(null);
        }
    };

    const ActionButtons: React.FC<{ request: LeaveRequest }> = ({ request }) => {
        if (!user) return null;

        // HR/Admin can edit leave type for any request that is not rejected/withdrawn/cancelled
        const isSuperAdmin = ['admin', 'super_admin'].includes(user.role);
        const isGlobalHR = ['admin', 'super_admin', 'hr'].includes(user.role);
        
        // A manager has "full control" if the request belongs to their team member
        const isTeamMember = teamIds.includes(request.userId);
        const isManagerWithControl = (
            ['operation_manager', 'site_manager', 'chief_experience_officer', 'management', 'director'].includes(user.role) ||
            user.role?.includes('manager') ||
            (user as any)?.permissions?.includes('manage_leave_requests')
        ) && isTeamMember;
        
        const isAuthorizedToManage = isGlobalHR || isManagerWithControl;
        const isMyTurn = request.currentApproverId === user.id || isSuperAdmin || (isManagerWithControl && (request.status === 'pending_manager_approval' || request.status === 'pending_hr_confirmation'));

        const approvalLock = isLeaveApprovalLocked(request.startDate, undefined, unlockedMonths);

        if (isSuperAdmin || isAuthorizedToManage || isMyTurn) {
            return (
                <div className="flex gap-2 items-center">
                    {/* Approval Actions */}
                    {(isMyTurn || isAuthorizedToManage) && (
                        <>
                            {request.status === 'pending_manager_approval' && (
                                <div className="flex gap-2 items-center">
                                    {approvalLock.locked ? (
                                        <Button size="sm" variant="icon" onClick={() => approvalLock.lockMonth && openUnlockPrompt(approvalLock.lockMonth, request.id, approvalLock.reason)} title={`${approvalLock.reason || 'Locked after 30th of the month'} Click to request an unlock.`} aria-label="Approval locked. Request unlock">
                                            <Lock className="h-4 w-4 text-amber-600" />
                                        </Button>
                                    ) : (
                                        <Button size="sm" variant="icon" onClick={() => handleAction(request.id, 'approve')} disabled={actioningId === request.id} title="Approve" aria-label="Approve request"><Check className="h-4 w-4 text-green-600" /></Button>
                                    )}
                                    <Button size="sm" variant="icon" onClick={() => handleAction(request.id, 'reject')} disabled={actioningId === request.id} title="Reject" aria-label="Reject request"><X className="h-4 w-4 text-red-600" /></Button>
                                </div>
                            )}
                            {request.status === 'pending_hr_confirmation' && (
                                <div className="flex gap-2 items-center">
                                    {approvalLock.locked ? (
                                        <Button size="sm" variant="icon" onClick={() => approvalLock.lockMonth && openUnlockPrompt(approvalLock.lockMonth, request.id, approvalLock.reason)} title={`${approvalLock.reason || 'Locked after 30th of the month'} Click to request an unlock.`} aria-label="Approval locked. Request unlock">
                                            <Lock className="h-4 w-4 text-amber-600" />
                                        </Button>
                                    ) : (
                                        <Button size="sm" variant="icon" onClick={() => handleAction(request.id, 'confirm')} disabled={actioningId === request.id} title="Confirm & Finalize" aria-label="Confirm and finalize request"><Check className="h-4 w-4 text-blue-600" /></Button>
                                    )}
                                    <Button size="sm" variant="icon" onClick={() => handleAction(request.id, 'reject')} disabled={actioningId === request.id} title="Reject" aria-label="Reject request"><X className="h-4 w-4 text-red-600" /></Button>
                                </div>
                            )}
                        </>
                    )}

                    {/* Edit Action */}
                    {isAuthorizedToManage && !['rejected', 'cancelled', 'withdrawn'].includes(request.status) && (
                        <Button 
                            size="sm" 
                            variant="icon" 
                            onClick={() => { setRequestToEdit(request); setIsEditModalOpen(true); }} 
                            disabled={actioningId === request.id}
                            title="Edit Leave Type"
                            aria-label="Edit leave type"
                        >
                            <Pencil className="h-4 w-4 text-primary" />
                        </Button>
                    )}

                    {/* Withdraw on behalf (pending requests; employees can't withdraw late-arrival leaves themselves) */}
                    {isGlobalHR && ['pending_manager_approval', 'pending_hr_confirmation'].includes(request.status) && (
                        <Button 
                            size="sm" 
                            variant="icon" 
                            onClick={() => handleWithdrawOnBehalf(request)} 
                            disabled={actioningId === request.id} 
                            title="Withdraw on behalf of employee" 
                            aria-label="Withdraw on behalf of employee"
                        >
                            <Undo2 className="h-4 w-4 text-slate-600" />
                        </Button>
                    )}

                    {/* Cancel Action */}
                    {request.status === 'approved' && isAuthorizedToManage && (
                        <Button 
                            size="sm" 
                            variant="icon" 
                            onClick={() => { setRequestToCancel(request); setIsCancelModalOpen(true); }} 
                            disabled={actioningId === request.id} 
                            title="Cancel Approved Leave" 
                            aria-label="Cancel approved leave"
                        >
                            <XCircle className="h-4 w-4 text-orange-600" />
                        </Button>
                    )}

                    {/* Reconsider Action (Rejected) */}
                    {request.status === 'rejected' && isSuperAdmin && (
                        <Button 
                            size="sm" 
                            variant="icon" 
                            onClick={() => handleReconsiderLeave(request)} 
                            disabled={actioningId === request.id} 
                            title="Reconsider Request" 
                            aria-label="Reconsider rejected request"
                        >
                            <RotateCcw className="h-4 w-4 text-primary" />
                        </Button>
                    )}

                    {/* Correct Action (Admin Correction Required) */}
                    {request.status === 'pending_admin_correction' && isAuthorizedToManage && (
                        <Button 
                            size="sm" 
                            variant="icon" 
                            onClick={() => { setCorrectionRequestId(request.id); setIsManualEntryModalOpen(true); }} 
                            disabled={actioningId === request.id} 
                            title="Manually Correct Attendance" 
                            aria-label="Perform manual correction"
                        >
                            <PenTool className="h-4 w-4 text-indigo-600" />
                        </Button>
                    )}
                    {/* Revoke / Undo Action (Corrected / Pending Correction) */}
                    {(request.status === 'correction_made' || request.status === 'pending_admin_correction') && isAuthorizedToManage && (
                        <Button 
                            size="sm" 
                            variant="icon" 
                            onClick={() => handleReconsiderLeave(request)} 
                            disabled={actioningId === request.id} 
                            title="Revoke / Undo Correction" 
                            aria-label="Revoke or undo correction request"
                        >
                            <Undo2 className="h-4 w-4 text-amber-600" />
                        </Button>
                    )}

                    {/* Delete Action (Admin Only for Cleanup) */}
                    {isSuperAdmin && ['rejected', 'cancelled', 'withdrawn'].includes(request.status) && (
                        <Button 
                            size="sm" 
                            variant="icon" 
                            onClick={() => handleDeleteLeave(request.id)} 
                            disabled={actioningId === request.id} 
                            title="Delete Record" 
                            aria-label="Delete rejected/cancelled record"
                        >
                            <Trash2 className="h-4 w-4 text-rose-600" />
                        </Button>
                    )}
                </div>
            );
        }

        return null;
    };

    const formatTabName = (tab: string) => {
        if (tab === 'ot_approvals') return 'OT Approvals';
        if (tab === 'lop_leave') return 'LOP';
        if (tab === 'comp_off_leave') return 'Comp Off';
        if (tab === 'sick_leave') return 'Sick Leave';
        if (tab === 'earned_leave') return 'Earned Leave';
        if (tab === 'permission') return 'Permissions';
        if (tab === 'child_care_leave') return 'Child Care Leave';
        if (tab === 'blue_leave_work') return 'Blue Leaves';
        return tab.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
    };

    const chartData = useMemo(() => {
        const leaveTypeCounts: Record<string, number> = {};
        const dateCounts: Record<string, number> = {};
        const roleCounts: Record<string, number> = {};

        const userRoleMap = new Map<string, string>();
        allUsers.forEach(u => {
            if (u.id && u.role) {
                userRoleMap.set(u.id, u.role);
            }
        });

        chartRequests.forEach(req => {
            if (req.status === 'rejected' || req.status === 'cancelled' || req.status === 'withdrawn') {
                return;
            }

            const type = req.leaveType || 'Other';
            leaveTypeCounts[type] = (leaveTypeCounts[type] || 0) + 1;

            if (req.startDate) {
                const formattedDate = formatSafeDate(req.startDate, 'dd MMM');
                dateCounts[formattedDate] = (dateCounts[formattedDate] || 0) + 1;
            }

            const rawRole = userRoleMap.get(req.userId) || 'Unknown';
            const role = rawRole.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
            roleCounts[role] = (roleCounts[role] || 0) + 1;
        });

        const types = Object.keys(leaveTypeCounts);
        const typeValues = Object.values(leaveTypeCounts);

        const dates = Object.keys(dateCounts).sort((a, b) => {
            return new Date(a + ' ' + new Date().getFullYear()).getTime() - new Date(b + ' ' + new Date().getFullYear()).getTime();
        });
        const dateValues = dates.map(d => dateCounts[d]);

        const roles = Object.keys(roleCounts).sort((a, b) => roleCounts[b] - roleCounts[a]);
        const roleValues = roles.map(r => roleCounts[r]);

        return {
            types,
            typeValues,
            dates,
            dateValues,
            roles,
            roleValues
        };
    }, [chartRequests, allUsers]);

    const currentCalendarYear = useMemo(() => new Date().getFullYear(), []);
    const holidayPoolInfo = useMemo(() => getAnnualOptionalPoolCap(currentCalendarYear), [currentCalendarYear]);

    const holidaySelectionRows = useMemo(() => {
        return allUsers
            .filter(u => selectedUserId === 'all' || u.id === selectedUserId)
            .map(userItem => {
                const selections = userHolidays.filter(h => h.userId === userItem.id);
                const allotment = calculateEligibleOptionalHolidays(userItem, currentCalendarYear);
                const maxHolidays = allotment.eligibleHolidays;
                const isOver = selections.length > maxHolidays;
                const isComplete = maxHolidays > 0 && selections.length === maxHolidays;
                const isPartial = selections.length > 0 && selections.length < maxHolidays;
                return {
                    userItem,
                    selections,
                    allotment,
                    maxHolidays,
                    isOver,
                    isComplete,
                    isPartial,
                };
            });
    }, [allUsers, selectedUserId, userHolidays, currentCalendarYear]);

    const holidaySelectionStats = useMemo(() => {
        let completed = 0;
        let partial = 0;
        let notSelected = 0;
        let over = 0;
        holidaySelectionRows.forEach(row => {
            if (row.isOver) over++;
            else if (row.isComplete) completed++;
            else if (row.isPartial) partial++;
            else notSelected++;
        });
        return {
            total: holidaySelectionRows.length,
            completed,
            partial,
            notSelected,
            over,
        };
    }, [holidaySelectionRows]);

    const filteredHolidaySelectionRows = useMemo(() => {
        if (holidayStatusFilter === 'all') return holidaySelectionRows;
        if (holidayStatusFilter === 'completed') return holidaySelectionRows.filter(r => r.isComplete);
        if (holidayStatusFilter === 'partial') return holidaySelectionRows.filter(r => r.isPartial);
        if (holidayStatusFilter === 'pending') return holidaySelectionRows.filter(r => !r.isComplete && !r.isPartial && !r.isOver);
        if (holidayStatusFilter === 'over') return holidaySelectionRows.filter(r => r.isOver);
        return holidaySelectionRows;
    }, [holidaySelectionRows, holidayStatusFilter]);

    const editUserAllotment = useMemo(() => {
        if (!editHolidayUser) return null;
        return calculateEligibleOptionalHolidays(editHolidayUser, currentCalendarYear);
    }, [editHolidayUser, currentCalendarYear]);
    const editHolidayDialogRef = useDialog(!!(editHolidayUser && editUserAllotment), () => setEditHolidayUser(null));

    if (isInitialLoading && requests.length === 0 && claims.length === 0 && otClaims.length === 0 && userHolidays.length === 0) {
        return <LoadingScreen message="Loading approval data..." />;
    }

    return (
        <div className="p-4 border-0 shadow-none md:bg-card md:p-6 md:rounded-xl md:shadow-card">
            {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
            {unlockModal}
            <RejectClaimModal
                isOpen={isRejectModalOpen}
                onClose={() => { setIsRejectModalOpen(false); setClaimToReject(null); }}
                onConfirm={handleRejectClaim}
                isConfirming={!!actioningId}
            />
            
            <RejectClaimModal
                isOpen={isCancelModalOpen}
                onClose={() => { setIsCancelModalOpen(false); setRequestToCancel(null); }}
                onConfirm={handleCancelLeave}
                isConfirming={!!actioningId}
                title="Cancel Approved Leave"
                label="Reason for cancellation"
            />

            {requestToEdit && (
                <EditLeaveTypeModal
                    isOpen={isEditModalOpen}
                    onClose={() => { setIsEditModalOpen(false); setRequestToEdit(null); }}
                    onConfirm={handleUpdateLeaveRequest}
                    request={requestToEdit}
                    isUpdating={actioningId === requestToEdit.id}
                />
            )}

            <ManualAttendanceModal
                isOpen={isManualEntryModalOpen}
                onClose={() => { setIsManualEntryModalOpen(false); setCorrectionRequestId(null); }}
                onSuccess={() => { fetchData({ silent: true }); setIsManualEntryModalOpen(false); setCorrectionRequestId(null); }}
                users={allUsers}
                currentUserRole={user?.role || ''}
                currentUserId={user?.id || ''}
                correctionRequestId={correctionRequestId || undefined}
            />

            <LeaveDetailsModal
                isOpen={isDetailsModalOpen}
                onClose={() => {
                    setIsDetailsModalOpen(false);
                    setSelectedLeaveRequest(null);
                }}
                request={selectedLeaveRequest}
                onStatusChanged={() => fetchData({ silent: true })}
            />

            {/* Mobile Back Bar */}
            {isMobile && (
                <div className="flex items-center gap-3 mb-5">
                    <button
                        type="button"
                        onClick={() => {
                            if (window.history.state && window.history.state.idx > 0) {
                                navigate(-1);
                            } else {
                                navigate('/mobile-home');
                            }
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#065f46] hover:bg-[#044e3b] text-white border border-emerald-500/40 font-bold text-xs shadow-[0_2px_8px_rgba(6,95,70,0.4)] active:scale-95 transition-all cursor-pointer"
                    >
                        <ArrowLeft className="w-3.5 h-3.5 stroke-[2.5]" />
                        <span>Back</span>
                    </button>
                    <div className="h-[1px] flex-1 bg-[#134426]" />
                    <span className="text-[11px] font-black uppercase tracking-[0.16em] text-[#44D62C] bg-[#092c19] px-2.5 py-1 rounded-lg border border-[#134426]">
                        Leave Management
                    </span>
                </div>
            )}

            <div className="flex flex-wrap justify-between items-center gap-3 mb-6">
                <h2 className="text-2xl font-bold text-primary-text">Leave Approval Inbox</h2>
                <div className="flex flex-wrap items-center gap-2.5">
                    {['admin', 'super_admin', 'hr', 'hr_ops'].includes(user?.role || '') && (
                        <Button
                            variant="secondary"
                            onClick={handleSendPendingReminders}
                            disabled={isSendingReminder}
                            title="Send pending leave reminder emails to managers (CC: sudhan@paradigmfms.com)"
                            className="h-10 px-4 rounded-xl font-semibold border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 transition-all whitespace-nowrap"
                        >
                            {isSendingReminder ? (
                                <Loader2 className="h-4 w-4 mr-2 animate-spin shrink-0" />
                            ) : (
                                <Mail className="h-4 w-4 mr-2 shrink-0" />
                            )}
                            <span>{isSendingReminder ? 'Sending...' : 'Send Reminder'}</span>
                        </Button>
                    )}
                    {/* Export Dropdown */}
                    <div className="relative" ref={exportMenuRef}>
                        <Button
                            variant="secondary"
                            onClick={() => setIsExportMenuOpen(!isExportMenuOpen)}
                            className="h-10 px-4 rounded-xl font-semibold border border-border bg-page hover:bg-page/80 transition-all whitespace-nowrap"
                            disabled={isExporting}
                        >
                            {isExporting ? (
                                <Loader2 className="h-4 w-4 mr-2 animate-spin shrink-0" />
                            ) : (
                                <Download className="h-4 w-4 mr-2 shrink-0" />
                            )}
                            <span>Export Report</span>
                            <ChevronDown className={`h-4 w-4 ml-2 shrink-0 transition-transform duration-200 ${isExportMenuOpen ? 'rotate-180' : ''}`} />
                        </Button>

                        {isExportMenuOpen && (
                            <div className="absolute right-0 top-full mt-2 w-72 bg-card rounded-xl border border-border shadow-2xl z-50 overflow-hidden animate-in fade-in slide-in-from-top-2 duration-200">
                                <div className="px-4 py-3 border-b border-border bg-page/50">
                                    <p className="text-xs font-bold text-muted uppercase tracking-wider">Export Leave Report</p>
                                </div>
                                <div className="p-2">
                                    {EXPORT_STATUS_OPTIONS.map(opt => (
                                        <div key={opt.value} className="mb-1 last:mb-0">
                                            <div className="flex items-center gap-2 px-3 py-2">
                                                <span className="text-sm" style={{ color: opt.color }}>{opt.icon}</span>
                                                <span className="text-sm font-medium text-primary-text flex-1">{opt.label}</span>
                                                <button
                                                    onClick={() => handleExportPDF(opt.value)}
                                                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-red-50 text-red-700 hover:bg-red-100 transition-colors"
                                                    title={`Export ${opt.label} as PDF`}
                                                >
                                                    <FileText className="h-3.5 w-3.5" />
                                                    PDF
                                                </button>
                                                <button
                                                    onClick={() => handleExportExcel(opt.value)}
                                                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 transition-colors"
                                                    title={`Export ${opt.label} as Excel`}
                                                >
                                                    <FileSpreadsheet className="h-3.5 w-3.5" />
                                                    Excel
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                                <div className="px-4 py-2 border-t border-border bg-page/30">
                                    <p className="text-[11px] text-muted">Exports all matching records, not just the current page.</p>
                                </div>
                            </div>
                        )}
                    </div>
                    {!isMobile && (
                        <Button
                            onClick={() => navigate('/hr/leave-management/grant-comp-off')}
                            disabled={!isCompOffFeatureEnabled}
                            title={!isCompOffFeatureEnabled ? "Feature disabled: 'comp_off_logs' table missing in database." : "Grant a compensatory off day"}
                            style={{ backgroundColor: '#006B3F', color: '#FFFFFF', borderColor: '#005632' }}
                            className="h-10 px-4 rounded-xl border hover:opacity-90 text-white shadow-lg hover:shadow-xl transition-all duration-300 whitespace-nowrap"
                        >
                            <Plus className="mr-2 h-4 w-4 shrink-0" /> Grant Comp Off
                        </Button>
                    )}
                </div>
            </div>

            {isMobile && (
                <div className="mb-6">
                    <Button
                        onClick={() => navigate('/hr/leave-management/grant-comp-off')}
                        disabled={!isCompOffFeatureEnabled}
                        title={!isCompOffFeatureEnabled ? "Feature disabled: 'comp_off_logs' table missing in database." : "Grant a compensatory off day"}
                        style={{ backgroundColor: '#006B3F', color: '#FFFFFF', borderColor: '#005632' }}
                        className="w-full justify-center border hover:opacity-90 text-white shadow-lg hover:shadow-xl transition-all duration-300"
                    >
                        <Plus className="mr-2 h-4 w-4" /> Grant Comp Off
                    </Button>
                </div>
            )}

            {/* Filter Bar */}
            <div className="bg-card p-5 rounded-xl border border-border shadow-sm mb-8">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-row gap-4 lg:items-end">
                    <div className="w-full lg:flex-1 lg:min-w-[200px]">
                        <label htmlFor="filter-employee" className="block text-xs font-bold text-muted uppercase mb-2 ml-1 tracking-wider">Filter by Employee</label>
                        <div className="relative">
                            <User className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted pointer-events-none" />
                            <select 
                                id="filter-employee"
                                value={selectedUserId}
                                onChange={(e) => setSelectedUserId(e.target.value)}
                                className="w-full !pl-10 pr-10 h-11 rounded-xl bg-page border border-border text-primary-text focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all appearance-none text-sm font-medium"
                            >
                                <option value="all">All Employees</option>
                                {allUsers.map(u => (
                                    <option key={u.id} value={u.id}>{u.name}</option>
                                ))}
                            </select>
                            <div className="absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none">
                                <ChevronDown className="h-4 w-4 text-muted" />
                            </div>
                        </div>
                    </div>

                    <div className="w-full lg:w-44 shrink-0">
                        <label className="block text-xs font-bold text-muted uppercase mb-2 ml-1 tracking-wider">Quick Filters</label>
                        <div className="relative">
                            <FilterX className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted pointer-events-none" />
                            <select 
                                value={activePreset}
                                onChange={(e) => handleApplyPreset(e.target.value)}
                                className="w-full !pl-10 pr-10 h-11 rounded-xl bg-page border border-border text-primary-text focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all appearance-none text-sm font-medium"
                            >
                                {['All Time', 'Today', 'Yesterday', 'This Month', 'Last Month', 'This Year'].map(p => (
                                    <option key={p} value={p}>{p}</option>
                                ))}
                            </select>
                            <div className="absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none">
                                <ChevronDown className="h-4 w-4 text-muted" />
                            </div>
                        </div>
                    </div>

                    <div className="w-full lg:w-44 shrink-0">
                        <label htmlFor="filter-start-date" className="block text-xs font-bold text-muted uppercase mb-2 ml-1 tracking-wider">Start Date</label>
                        <div className="relative">
                            <Calendar className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted pointer-events-none" />
                            <input 
                                id="filter-start-date"
                                type="date"
                                value={startDate}
                                onChange={(e) => { setStartDate(e.target.value); setActivePreset('Custom'); }}
                                className="w-full !pl-10 pr-4 h-11 rounded-xl bg-page border border-border text-primary-text focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all text-sm font-medium"
                            />
                        </div>
                    </div>

                    <div className="w-full lg:w-44 shrink-0">
                        <label htmlFor="filter-end-date" className="block text-xs font-bold text-muted uppercase mb-2 ml-1 tracking-wider">End Date</label>
                        <div className="relative">
                            <Calendar className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted pointer-events-none" />
                            <input 
                                id="filter-end-date"
                                type="date"
                                value={endDate}
                                onChange={(e) => { setEndDate(e.target.value); setActivePreset('Custom'); }}
                                className="w-full !pl-10 pr-4 h-11 rounded-xl bg-page border border-border text-primary-text focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all text-sm font-medium"
                            />
                        </div>
                    </div>

                    <div className="flex gap-3 w-full sm:col-span-2 lg:w-auto shrink-0">
                        <Button 
                            variant="secondary" 
                            onClick={() => { setSelectedUserId('all'); setStartDate(''); setEndDate(''); setActivePreset('All Time'); }}
                            className="h-11 px-5 rounded-xl flex-1 lg:flex-none font-semibold border-border bg-page hover:bg-page/80 whitespace-nowrap"
                            disabled={selectedUserId === 'all' && !startDate && !endDate}
                        >
                            <FilterX className="h-4 w-4 mr-2 shrink-0" /> Clear
                        </Button>
                        <Button 
                            onClick={() => fetchData()}
                            className="h-11 px-6 rounded-xl flex-1 lg:flex-none font-semibold text-white shadow-lg shadow-emerald-600/20 transition-all hover:scale-[1.02] active:scale-[0.98] whitespace-nowrap"
                            style={{ backgroundColor: '#10b981' }} // Emerald 500
                        >
                            <Loader2 className={`h-4 w-4 mr-2 shrink-0 ${isRefreshing ? 'animate-spin' : 'hidden'}`} />
                            Refresh
                        </Button>
                    </div>
                </div>
            </div>

            {/* Analytics Dashboard Section */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
                {/* Leave Types Card */}
                <div className="bg-card p-5 rounded-2xl border border-border shadow-sm flex flex-col justify-between">
                    <div>
                        <h3 className="text-xs font-bold text-muted uppercase tracking-wider mb-2 ml-1">Leave Type Distribution</h3>
                        <p className="text-2xl font-black text-primary-text mb-4 ml-1">
                            {chartRequests.filter(r => r.status !== 'rejected' && r.status !== 'cancelled' && r.status !== 'withdrawn').length} <span className="text-xs font-normal text-muted">Active Requests</span>
                        </p>
                    </div>
                    <LeaveTypeChart labels={chartData.types} values={chartData.typeValues} />
                </div>

                {/* Daily Leave Trend Card */}
                <div className="bg-card p-5 rounded-2xl border border-border shadow-sm flex flex-col justify-between">
                    <div>
                        <h3 className="text-xs font-bold text-muted uppercase tracking-wider mb-2 ml-1">Daily Leave Trend</h3>
                        <p className="text-2xl font-black text-primary-text mb-4 ml-1">
                            {chartData.dates.length} <span className="text-xs font-normal text-muted">Unique Days</span>
                        </p>
                    </div>
                    <LeaveTrendChart labels={chartData.dates} values={chartData.dateValues} />
                </div>

                {/* Leaves by Employee Role Card */}
                <div className="bg-card p-5 rounded-2xl border border-border shadow-sm flex flex-col justify-between">
                    <div>
                        <h3 className="text-xs font-bold text-muted uppercase tracking-wider mb-2 ml-1">Leaves by Employee Category</h3>
                        <p className="text-2xl font-black text-primary-text mb-4 ml-1">
                            {chartData.roles.length} <span className="text-xs font-normal text-muted">Categories Active</span>
                        </p>
                    </div>
                    <EmployeeRoleChart labels={chartData.roles} values={chartData.roleValues} />
                </div>
            </div>

            <div className="mb-6">
                <div className="w-full sm:w-auto md:border-b border-border">
                    <nav className="flex flex-col md:flex-row md:space-x-6 md:overflow-x-auto space-y-1 md:space-y-0" aria-label="Tabs">
                        {filterTabs.map(tab => (
                            <button
                                key={tab}
                                onClick={() => setFilter(tab)}
                                className={`whitespace-nowrap font-medium text-sm rounded-lg md:rounded-none w-full md:w-auto text-left md:text-center px-4 py-3 md:px-1 md:py-3 md:bg-transparent md:border-b-2 transition-colors duration-200
                                ${filter === tab
                                        ? 'bg-emerald-50 text-emerald-700 md:border-emerald-500 md:bg-transparent'
                                        : 'text-muted hover:bg-emerald-50 hover:text-emerald-700 md:border-transparent md:hover:border-emerald-500'
                                    }`}
                            >
                                {formatTabName(tab)}
                            </button>
                        ))}
                    </nav>
                </div>
            </div>

            {filter === 'corrections' ? (
                <div className="space-y-6">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
                        <div className="flex p-1 bg-page border border-border rounded-xl w-fit">
                            <button
                                onClick={() => setCorrectionView('pending')}
                                className={`px-4 py-2 text-sm font-semibold rounded-lg transition-all ${correctionView === 'pending' ? 'bg-white text-emerald-700 shadow-sm' : 'text-muted hover:text-primary-text'}`}
                            >
                                Pending Corrections
                            </button>
                            <button
                                onClick={() => setCorrectionView('corrected')}
                                className={`px-4 py-2 text-sm font-semibold rounded-lg transition-all ${correctionView === 'corrected' ? 'bg-white text-emerald-700 shadow-sm' : 'text-muted hover:text-primary-text'}`}
                            >
                                Corrected History
                            </button>
                            <button
                                onClick={() => setCorrectionView('logs')}
                                className={`px-4 py-2 text-sm font-semibold rounded-lg transition-all ${correctionView === 'logs' ? 'bg-white text-emerald-700 shadow-sm' : 'text-muted hover:text-primary-text'}`}
                            >
                                Audit Logs
                            </button>
                        </div>
                        <div className="text-xs text-muted font-medium bg-page px-3 py-1.5 rounded-lg border border-border">
                            {correctionView === 'pending' ? `${requests.length} pending corrections` : 
                             correctionView === 'corrected' ? `${requests.length} corrected requests` : 
                             `${auditLogs.length} historical logs`}
                        </div>
                    </div>

                    {correctionView !== 'logs' ? (
                        <div className="overflow-x-auto">
                            <table className="min-w-full responsive-table">
                                <thead>
                                    <tr>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Employee</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Type</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Dates</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Reason</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Status</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border md:bg-card md:divide-y-0">
                                    {isLoading && requests.length === 0 ? (
                                        isMobile ? (
                                            <tr><td colSpan={6}><div className="p-4"><TableSkeleton rows={4} cols={3} isMobile={true} /></div></td></tr>
                                        ) : (
                                            <TableSkeleton rows={4} cols={6} />
                                        )
                                    ) : requests.length === 0 ? (
                                        <tr><td colSpan={6} className="text-center py-10 text-muted">No pending correction requests found.</td></tr>
                                    ) : (
                                        requests.map(req => (
                                            <tr key={req.id}>
                                                <td data-label="Employee" className="px-4 py-3 font-medium">
                                                    <div className="flex items-center gap-3">
                                                        {req.userPhotoUrl ? (
                                                            <img src={req.userPhotoUrl} alt={req.userName || 'Employee'} className="h-8 w-8 rounded-full object-cover" />
                                                        ) : (
                                                            <div className="h-8 w-8 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 font-bold text-xs shrink-0">
                                                                {(req.userName || 'U').charAt(0).toUpperCase()}
                                                            </div>
                                                        )}
                                                        <span className="truncate max-w-[120px]" title={req.userName || 'Unknown'}>{req.userName || 'Unknown'}</span>
                                                    </div>
                                                </td>
                                                <td data-label="Type" className="px-4 py-3 text-muted">
                                                    <div className="font-semibold text-primary-text">{req.leaveType} {req.dayOption && `(${req.dayOption})`}</div>
                                                    {req.correctionDetails && (
                                                        <div className="mt-1.5 text-[11px] space-y-0.5 bg-emerald-500/5 p-2 rounded-lg border border-emerald-500/10 text-emerald-600 font-medium">
                                                            <div className="flex items-center gap-1.5">
                                                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                                                                <strong>Requested:</strong> {req.correctionDetails.punchIn || '--'} - {req.correctionDetails.punchOut || '--'}
                                                            </div>
                                                            {req.correctionDetails.punchIn2 && req.correctionDetails.punchOut2 && (
                                                                <div className="flex items-center gap-1.5">
                                                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                                                                    <strong>Requested 2:</strong> {req.correctionDetails.punchIn2} - {req.correctionDetails.punchOut2}
                                                                </div>
                                                            )}
                                                            {req.correctionDetails.originalLogs && (
                                                                <div className="flex items-center gap-1.5 text-muted/80">
                                                                    <span className="w-1.5 h-1.5 rounded-full bg-gray-400"></span>
                                                                    <strong>Original:</strong> {req.correctionDetails.originalLogs.punchIn || '--'} - {req.correctionDetails.originalLogs.punchOut || '--'}
                                                                </div>
                                                            )}
                                                        </div>
                                                    )}
                                                </td>
                                                <td data-label="Dates" className="px-4 py-3 text-muted">{formatSafeDate(req.startDate, 'dd MMM')} - {formatSafeDate(req.endDate, 'dd MMM')}</td>
                                                <td data-label="Reason" className="px-4 py-3 text-muted whitespace-normal break-words max-w-sm">{req.reason}</td>
                                                <td data-label="Status" className="px-4 py-3"><StatusChip status={req.status} approverName={req.currentApproverName} approverPhotoUrl={req.currentApproverPhotoUrl} approvalHistory={req.approvalHistory} /></td>
                                                <td data-label="Actions" className="px-4 py-3">
                                                    <div className="flex md:justify-start justify-end gap-2 items-center">
                                                        <Button
                                                            size="sm"
                                                            variant="icon"
                                                            onClick={() => { setSelectedLeaveRequest(req); setIsDetailsModalOpen(true); }}
                                                            title="View Details"
                                                            aria-label="View request details"
                                                        >
                                                            <Eye className="h-4 w-4 text-emerald-600" />
                                                        </Button>
                                                        {actioningId === req.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <ActionButtons request={req} />}
                                                    </div>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="min-w-full responsive-table">
                                <thead>
                                    <tr>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Date & Time</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Performed By</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Target Employee</th>
                                        <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Details</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border md:bg-card md:divide-y-0 text-sm">
                                    {auditLogs.length === 0 ? (
                                        <tr><td colSpan={4} className="text-center py-10 text-muted">No correction logs found for this period.</td></tr>
                                    ) : (
                                        auditLogs.map((log) => (
                                            <tr key={log.id}>
                                                <td data-label="Date & Time" className="px-4 py-3 text-muted whitespace-nowrap">
                                                    {formatSafeDate(log.createdAt, 'dd MMM yyyy, HH:mm')}
                                                </td>
                                                <td data-label="Performed By" className="px-4 py-3 font-medium">
                                                    <div className="flex items-center gap-2">
                                                        <div className="h-6 w-6 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-700 text-[11px] shrink-0 font-bold uppercase">
                                                            {log.performerName?.charAt(0) || 'A'}
                                                        </div>
                                                        <span className="truncate max-w-[120px]">{log.performerName || 'Admin'}</span>
                                                    </div>
                                                </td>
                                                <td data-label="Target Employee" className="px-4 py-3 font-medium">
                                                    <div className="flex items-center gap-2">
                                                        <div className="h-6 w-6 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 text-[11px] shrink-0 font-bold uppercase">
                                                            {log.targetName?.charAt(0) || 'U'}
                                                        </div>
                                                        <span className="truncate max-w-[120px]">{log.targetName || 'User'}</span>
                                                    </div>
                                                </td>
                                                <td data-label="Details" className="px-4 py-3">
                                                    <div className="flex flex-col gap-1 text-[11px]">
                                                        {log.details?.date && (
                                                            <span className="font-semibold text-primary-text flex items-center gap-1">
                                                                <Calendar className="h-3 w-3 text-emerald-600" /> {log.details.date}
                                                            </span>
                                                        )}
                                                        <div className="flex flex-wrap gap-1 mt-0.5">
                                                            {log.details?.status && (
                                                                <span className="px-1.5 py-0.5 bg-gray-100 text-gray-700 rounded text-[11px] font-bold border border-gray-200 uppercase">
                                                                    {log.details.status}
                                                                </span>
                                                            )}
                                                            <div className="text-muted leading-tight">
                                                                {log.details?.checkIn && log.details?.checkIn !== 'N/A' && `In: ${log.details.checkIn} `}
                                                                {log.details?.checkOut && log.details?.checkOut !== 'N/A' && `Out: ${log.details.checkOut}`}
                                                            </div>
                                                        </div>
                                                        {log.details?.reason && (
                                                            <span className="italic text-muted line-clamp-1" title={log.details.reason}>
                                                                "{log.details.reason}"
                                                            </span>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            ) : filter === 'ot_approvals' ? (
                <div className="space-y-4">
                    {/* Sub-status Filter Buttons */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-2">
                        <div className="flex p-1 bg-page border border-border rounded-xl w-fit">
                            <button
                                type="button"
                                onClick={() => setOtStatusFilter('pending')}
                                className={`px-3.5 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 ${
                                    otStatusFilter === 'pending'
                                        ? 'bg-amber-500 text-white shadow-sm'
                                        : 'text-muted hover:text-primary-text'
                                }`}
                            >
                                <span className={`h-2 w-2 rounded-full ${otStatusFilter === 'pending' ? 'bg-white' : 'bg-amber-500'}`} />
                                Pending OT
                            </button>
                            <button
                                type="button"
                                onClick={() => setOtStatusFilter('approved')}
                                className={`px-3.5 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 ${
                                    otStatusFilter === 'approved'
                                        ? 'bg-emerald-600 text-white shadow-sm'
                                        : 'text-muted hover:text-primary-text'
                                }`}
                            >
                                <span className={`h-2 w-2 rounded-full ${otStatusFilter === 'approved' ? 'bg-white' : 'bg-emerald-500'}`} />
                                Approved OT
                            </button>
                            <button
                                type="button"
                                onClick={() => setOtStatusFilter('rejected')}
                                className={`px-3.5 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 ${
                                    otStatusFilter === 'rejected'
                                        ? 'bg-rose-600 text-white shadow-sm'
                                        : 'text-muted hover:text-primary-text'
                                }`}
                            >
                                <span className={`h-2 w-2 rounded-full ${otStatusFilter === 'rejected' ? 'bg-white' : 'bg-rose-500'}`} />
                                Rejected OT
                            </button>
                            <button
                                type="button"
                                onClick={() => setOtStatusFilter('all')}
                                className={`px-3.5 py-1.5 text-xs font-bold rounded-lg transition-all ${
                                    otStatusFilter === 'all'
                                        ? 'bg-slate-700 text-white shadow-sm'
                                        : 'text-muted hover:text-primary-text'
                                }`}
                            >
                                All OT
                            </button>
                        </div>

                        <div className="text-xs text-muted font-medium bg-page px-3 py-1.5 rounded-lg border border-border w-fit">
                            <span className="font-bold text-primary-text">{otClaims.length}</span> {otStatusFilter === 'all' ? 'total' : otStatusFilter} OT records
                        </div>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="min-w-full responsive-table">
                            <thead>
                                <tr>
                                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Employee</th>
                                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Duty Date & Shift</th>
                                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">OT Hours</th>
                                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Reason / Justification</th>
                                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Status</th>
                                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border md:bg-card md:divide-y-0">
                                {isLoading && otClaims.length === 0 ? (
                                    isMobile ? (
                                        <tr><td colSpan={6}><div className="p-4"><TableSkeleton rows={4} cols={3} isMobile={true} /></div></td></tr>
                                    ) : (
                                        <TableSkeleton rows={4} cols={6} />
                                    )
                                ) : otClaims.length === 0 ? (
                                    <tr>
                                        <td colSpan={6} className="text-center py-12 text-muted">
                                            <div className="flex flex-col items-center justify-center gap-2">
                                                <Clock className="h-8 w-8 text-muted/40" />
                                                <p className="text-sm font-medium">No {otStatusFilter === 'all' ? '' : otStatusFilter} Overtime requests found.</p>
                                            </div>
                                        </td>
                                    </tr>
                                ) : (
                                    otClaims.map(claim => (
                                        <tr key={claim.id} className="hover:bg-page/40 transition-colors">
                                            <td data-label="Employee" className="px-4 py-3 font-medium">
                                                <div className="flex items-center gap-3">
                                                    {claim.userPhotoUrl ? (
                                                        <img src={claim.userPhotoUrl} alt={claim.userName || 'Employee'} className="h-8 w-8 rounded-full object-cover" />
                                                    ) : (
                                                        <div className="h-8 w-8 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 font-bold text-xs shrink-0">
                                                            {(claim.userName || 'U').charAt(0).toUpperCase()}
                                                        </div>
                                                    )}
                                                    <div>
                                                        <span className="font-semibold text-primary-text block truncate max-w-[140px]" title={claim.userName || 'Unknown'}>
                                                            {claim.userName || 'Unknown'}
                                                        </span>
                                                    </div>
                                                </div>
                                            </td>
                                            <td data-label="Duty Date & Shift" className="px-4 py-3 text-muted">
                                                <div className="font-medium text-primary-text text-sm">
                                                    {formatSafeDate(claim.workDate, 'dd MMM, yyyy')}
                                                </div>
                                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-700 mt-0.5">
                                                    {claim.workType}
                                                </span>
                                            </td>
                                            <td data-label="OT Hours" className="px-4 py-3">
                                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                                    <Clock className="h-3 w-3" />
                                                    {claim.hoursWorked ? `${claim.hoursWorked} hrs` : 'OT Duty'}
                                                </span>
                                            </td>
                                            <td data-label="Reason" className="px-4 py-3 text-muted whitespace-normal break-words max-w-sm text-sm">
                                                {claim.reason || <span className="italic text-muted/60">No remarks provided</span>}
                                                {claim.rejectionReason && (
                                                    <div className="text-xs text-rose-600 mt-1 font-medium">
                                                        Reject note: {claim.rejectionReason}
                                                    </div>
                                                )}
                                            </td>
                                            <td data-label="Status" className="px-4 py-3">
                                                <div className="flex flex-col gap-0.5">
                                                    <ClaimStatusChip status={claim.status} />
                                                    {claim.approverName && (
                                                        <span className="text-[11px] text-muted">
                                                            by {claim.approverName}
                                                        </span>
                                                    )}
                                                </div>
                                            </td>
                                            <td data-label="Actions" className="px-4 py-3">
                                                {claim.status === 'Pending' ? (
                                                    <div className="flex md:justify-start justify-end gap-2">
                                                        <Button 
                                                            size="sm" 
                                                            variant="icon" 
                                                            onClick={() => handleApproveClaim(claim.id)} 
                                                            disabled={actioningId === claim.id} 
                                                            title="Approve Overtime Claim"
                                                            className="hover:bg-emerald-50 text-emerald-600 hover:text-emerald-700"
                                                        >
                                                            <Check className="h-4 w-4" />
                                                        </Button>
                                                        <Button 
                                                            size="sm" 
                                                            variant="icon" 
                                                            onClick={() => { setClaimToReject(claim); setIsRejectModalOpen(true); }} 
                                                            disabled={actioningId === claim.id} 
                                                            title="Reject Overtime Claim"
                                                            className="hover:bg-rose-50 text-rose-600 hover:text-rose-700"
                                                        >
                                                            <X className="h-4 w-4" />
                                                        </Button>
                                                    </div>
                                                ) : claim.status === 'Approved' ? (
                                                    <span className="text-xs font-semibold text-emerald-600 flex items-center gap-1">
                                                        <Check className="h-3.5 w-3.5" /> Approved
                                                    </span>
                                                ) : (
                                                    <span className="text-xs font-semibold text-rose-600 flex items-center gap-1">
                                                        <X className="h-3.5 w-3.5" /> Rejected
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            ) : filter === 'claims' ? (
                <div className="overflow-x-auto">
                    <table className="min-w-full responsive-table">
                        <thead>
                            <tr>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Employee</th>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Date & Type</th>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Claim</th>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Reason</th>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Status</th>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border md:bg-card md:divide-y-0">
                            {isLoading && claims.length === 0 ? (
                                isMobile ? (
                                    <tr><td colSpan={6}><div className="p-4"><TableSkeleton rows={4} cols={3} isMobile={true} /></div></td></tr>
                                ) : (
                                    <TableSkeleton rows={4} cols={6} />
                                )
                            ) : claims.length === 0 ? (
                                <tr><td colSpan={6} className="text-center py-10 text-muted">No pending claims found.</td></tr>
                            ) : (
                                claims.map(claim => (
                                    <tr key={claim.id}>
                                        <td data-label="Employee" className="px-4 py-3 font-medium">
                                            <div className="flex items-center gap-3">
                                                {claim.userPhotoUrl ? (
                                                    <img src={claim.userPhotoUrl} alt={claim.userName || 'Employee'} className="h-8 w-8 rounded-full object-cover" />
                                                ) : (
                                                    <div className="h-8 w-8 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 font-bold text-xs shrink-0">
                                                        {(claim.userName || 'U').charAt(0).toUpperCase()}
                                                    </div>
                                                )}
                                                <span className="truncate max-w-[120px]" title={claim.userName || 'Unknown'}>{claim.userName || 'Unknown'}</span>
                                            </div>
                                        </td>
                                        <td data-label="Date & Type" className="px-4 py-3 text-muted">{formatSafeDate(claim.workDate, 'dd MMM, yyyy')} ({claim.workType})</td>
                                        <td data-label="Claim" className="px-4 py-3 text-muted">{claim.claimType}{claim.claimType === 'OT' ? ` (${claim.hoursWorked} hrs)` : ''}</td>
                                        <td data-label="Reason" className="px-4 py-3 text-muted whitespace-normal break-words max-w-sm">{claim.reason}</td>
                                        <td data-label="Status" className="px-4 py-3"><ClaimStatusChip status={claim.status} /></td>
                                        <td data-label="Actions" className="px-4 py-3">
                                            <div className="flex md:justify-start justify-end gap-2">
                                                <Button size="sm" variant="icon" onClick={() => handleApproveClaim(claim.id)} disabled={actioningId === claim.id} title="Approve Claim"><Check className="h-4 w-4 text-green-600" /></Button>
                                                <Button size="sm" variant="icon" onClick={() => { setClaimToReject(claim); setIsRejectModalOpen(true); }} disabled={actioningId === claim.id} title="Reject Claim"><X className="h-4 w-4 text-red-600" /></Button>
                                            </div>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            ) : filter === 'holiday_selection' ? (
                <div className="space-y-4">
                    {/* Policy & Rule Breakup Overview Card */}
                    <div className="bg-gradient-to-r from-emerald-50/90 via-emerald-50/40 to-transparent dark:from-emerald-950/30 dark:to-transparent p-4 rounded-2xl border border-emerald-200/80 dark:border-emerald-800/50 shadow-xs">
                        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                            <div className="space-y-1.5">
                                <div className="flex items-center gap-2.5 flex-wrap">
                                    <div className="p-2 bg-emerald-600 text-white rounded-xl shadow-xs shrink-0">
                                        <Calendar className="h-4 w-4" />
                                    </div>
                                    <h4 className="text-sm font-bold text-primary-text">
                                        Optional Holiday Allotment Policy — {currentCalendarYear}
                                    </h4>
                                    <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 dark:bg-emerald-900/40 dark:text-emerald-300">
                                        {holidayPoolInfo.poolCap >= 6 ? '6/12 Policy (1 per 2 Months)' : '5/12 Policy (Pro-Rata)'}
                                    </span>
                                    {holidayPoolInfo.sundayFixedHolidays.length > 0 && (
                                        <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-900/30 dark:text-amber-300">
                                            +1 Fixed on Sunday: {holidayPoolInfo.sundayFixedHolidays.map(s => `${s.name} (${formatSafeDate(s.dateStr, 'dd MMM')})`).join(', ')}
                                        </span>
                                    )}
                                </div>
                                <div className="text-xs text-muted flex flex-wrap items-center gap-x-2 gap-y-1 pl-1">
                                    <span className="font-semibold text-primary-text">Tenure Breakup Scale:</span>
                                    {holidayPoolInfo.poolCap >= 6 ? (
                                        <>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">≥12m: 6</span>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">≥10m: 5</span>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">≥8m: 4</span>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">≥6m: 3</span>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">≥4m: 2</span>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">≥2m: 1</span>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">&lt;2m: 0</span>
                                        </>
                                    ) : (
                                        <>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">≥11m: 5</span>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">≥10m: 4</span>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">≥8m: 3</span>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">≥6m: 2</span>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">≥4m: 1</span>
                                            <span className="bg-white/80 dark:bg-card px-1.5 py-0.5 rounded border border-border">&lt;4m: 0</span>
                                        </>
                                    )}
                                </div>
                            </div>
                            {/* KPI Stat Badges / Quick Filters */}
                            <div className="flex items-center gap-2 flex-wrap shrink-0">
                                <button
                                    type="button"
                                    onClick={() => setHolidayStatusFilter('all')}
                                    className={`px-3 py-1.5 rounded-xl border text-xs flex items-center gap-1.5 transition-all cursor-pointer select-none ${
                                        holidayStatusFilter === 'all'
                                            ? 'bg-page border-emerald-600 text-primary-text font-bold shadow-xs ring-2 ring-emerald-500/25'
                                            : 'bg-card border-border text-muted hover:bg-page hover:text-primary-text shadow-2xs'
                                    }`}
                                    title="Show all employees"
                                >
                                    <span>Staff:</span>
                                    <span className="font-bold text-primary-text">{holidaySelectionStats.total}</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setHolidayStatusFilter(prev => prev === 'completed' ? 'all' : 'completed')}
                                    className={`px-3 py-1.5 rounded-xl border text-xs flex items-center gap-1.5 transition-all cursor-pointer select-none ${
                                        holidayStatusFilter === 'completed'
                                            ? 'bg-emerald-600 text-white border-emerald-600 font-bold shadow-sm ring-2 ring-emerald-500/30'
                                            : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100/80 font-medium'
                                    }`}
                                    title="Click to show only completed selections (quota met)"
                                >
                                    <Check className={`h-3.5 w-3.5 ${holidayStatusFilter === 'completed' ? 'text-white' : 'text-emerald-600'}`} />
                                    <span>Completed:</span>
                                    <span className="font-bold">{holidaySelectionStats.completed}</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setHolidayStatusFilter(prev => prev === 'partial' ? 'all' : 'partial')}
                                    className={`px-3 py-1.5 rounded-xl border text-xs flex items-center gap-1.5 transition-all cursor-pointer select-none ${
                                        holidayStatusFilter === 'partial'
                                            ? 'bg-amber-600 text-white border-amber-600 font-bold shadow-sm ring-2 ring-amber-500/30'
                                            : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100/80 font-medium'
                                    }`}
                                    title="Click to show only employees with partial selections"
                                >
                                    <Clock className={`h-3.5 w-3.5 ${holidayStatusFilter === 'partial' ? 'text-white' : 'text-amber-600'}`} />
                                    <span>Partial:</span>
                                    <span className="font-bold">{holidaySelectionStats.partial}</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setHolidayStatusFilter(prev => prev === 'pending' ? 'all' : 'pending')}
                                    className={`px-3 py-1.5 rounded-xl border text-xs flex items-center gap-1.5 transition-all cursor-pointer select-none ${
                                        holidayStatusFilter === 'pending'
                                            ? 'bg-gray-800 text-white border-gray-800 font-bold shadow-sm ring-2 ring-gray-600/30'
                                            : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100/80 font-medium'
                                    }`}
                                    title="Click to show only pending employees (no selection yet)"
                                >
                                    <span>Pending:</span>
                                    <span className="font-bold">{holidaySelectionStats.notSelected}</span>
                                </button>
                                {holidaySelectionStats.over > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => setHolidayStatusFilter(prev => prev === 'over' ? 'all' : 'over')}
                                        className={`px-3 py-1.5 rounded-xl border text-xs flex items-center gap-1.5 transition-all cursor-pointer select-none ${
                                            holidayStatusFilter === 'over'
                                                ? 'bg-rose-600 text-white border-rose-600 font-bold shadow-sm ring-2 ring-rose-500/30'
                                                : 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100/80 font-bold animate-pulse'
                                        }`}
                                        title="Click to show only employees over their quota"
                                    >
                                        <XCircle className={`h-3.5 w-3.5 ${holidayStatusFilter === 'over' ? 'text-white' : 'text-rose-600'}`} />
                                        <span>Over Quota:</span>
                                        <span>{holidaySelectionStats.over}</span>
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Active Filter Bar & Counter Notice */}
                    {holidayStatusFilter !== 'all' && (
                        <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-page border border-border text-xs">
                            <div className="flex items-center gap-2">
                                <span className="text-muted">Filtered View:</span>
                                <span className={`px-2 py-0.5 rounded-md font-bold text-[11px] uppercase ${
                                    holidayStatusFilter === 'completed'
                                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                        : holidayStatusFilter === 'partial'
                                            ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                            : holidayStatusFilter === 'pending'
                                                ? 'bg-gray-200 text-gray-800 border border-gray-300'
                                                : 'bg-rose-100 text-rose-800 border border-rose-200'
                                }`}>
                                    {holidayStatusFilter} ({filteredHolidaySelectionRows.length})
                                </span>
                                <span className="text-muted">
                                    Showing {filteredHolidaySelectionRows.length} of {holidaySelectionStats.total} total staff
                                </span>
                            </div>
                            <button
                                type="button"
                                onClick={() => setHolidayStatusFilter('all')}
                                className="text-emerald-700 hover:text-emerald-900 font-semibold hover:underline flex items-center gap-1 cursor-pointer transition-colors"
                            >
                                <X className="h-3.5 w-3.5" /> Show All Staff ({holidaySelectionStats.total})
                            </button>
                        </div>
                    )}

                    <div className="overflow-x-auto">
                        <table className="min-w-full responsive-table">
                            <thead>
                                <tr>
                                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Employee</th>
                                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Tenure & Break Up</th>
                                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Selection Progress</th>
                                    <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Selected Holidays</th>
                                    {isAdmin(user?.role) && <th className="px-4 py-3 text-right text-xs font-medium text-muted uppercase">Actions</th>}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border md:bg-card md:divide-y-0">
                                {filteredHolidaySelectionRows.length === 0 ? (
                                    <tr>
                                        <td colSpan={isAdmin(user?.role) ? 5 : 4} className="text-center py-10 text-muted">
                                            No employees found for filter "{holidayStatusFilter}".{' '}
                                            <button
                                                type="button"
                                                onClick={() => setHolidayStatusFilter('all')}
                                                className="text-emerald-700 hover:underline font-semibold ml-1 cursor-pointer"
                                            >
                                                Show All Staff
                                            </button>
                                        </td>
                                    </tr>
                                ) : (
                                    filteredHolidaySelectionRows.map(({ userItem, selections, allotment, maxHolidays, isOver, isComplete, isPartial }) => {
                                    const progressPercent = maxHolidays > 0 ? Math.min(100, (selections.length / maxHolidays) * 100) : (selections.length > 0 ? 100 : 0);
                                    
                                    return (
                                        <tr key={userItem.id}>
                                            <td data-label="Employee" className="px-4 py-3 font-medium">
                                                <div className="flex items-center gap-3">
                                                    {userItem.photoUrl ? (
                                                        <img src={userItem.photoUrl} alt={userItem.name || 'User'} className="h-9 w-9 rounded-full object-cover shrink-0 ring-1 ring-border" />
                                                    ) : (
                                                        <div className="h-9 w-9 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-800 font-bold text-xs shrink-0 ring-1 ring-emerald-200">
                                                            {(userItem.name || 'U').charAt(0).toUpperCase()}
                                                        </div>
                                                    )}
                                                    <div className="min-w-0">
                                                        <span className="truncate block font-semibold text-primary-text text-sm" title={userItem.name || 'Unknown'}>
                                                            {userItem.name || 'Unknown'}
                                                        </span>
                                                        <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                                            {userItem.role?.display_name || userItem.role ? (
                                                                <span className="text-[11px] text-muted">
                                                                    {typeof userItem.role === 'object' ? userItem.role.display_name : userItem.role}
                                                                </span>
                                                            ) : null}
                                                            {(userItem.joining_date || userItem.joiningDate) ? (
                                                                <span className="text-[11px] bg-page px-1.5 py-0.5 rounded text-muted border border-border">
                                                                    Joined: {formatSafeDate(userItem.joining_date || userItem.joiningDate, 'dd MMM yyyy')}
                                                                </span>
                                                            ) : allotment.isExistingStaff ? (
                                                                <span className="text-[11px] bg-emerald-50 text-emerald-700 px-1.5 py-0.5 rounded border border-emerald-100">
                                                                    Existing Staff
                                                                </span>
                                                            ) : allotment.joiningDateStr ? (
                                                                <span className="text-[11px] bg-page px-1.5 py-0.5 rounded text-muted border border-border">
                                                                    Enrolled: {formatSafeDate(allotment.joiningDateStr, 'dd MMM yyyy')}
                                                                </span>
                                                            ) : null}
                                                            {allotment.leftDateStr && (
                                                                <span className="text-[11px] bg-rose-50 text-rose-700 px-1.5 py-0.5 rounded border border-rose-200">
                                                                    Exited: {formatSafeDate(allotment.leftDateStr, 'dd MMM yyyy')}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>
                                            </td>

                                            <td data-label="Tenure & Break Up" className="px-4 py-3">
                                                <div className="space-y-1 text-right md:text-left">
                                                    <div className="flex items-center justify-end md:justify-start gap-1.5 flex-wrap">
                                                        <span className="text-xs font-bold text-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-2 py-0.5 rounded border border-emerald-200">
                                                            {allotment.activeMonths} Mos Active
                                                        </span>
                                                        <span className="text-xs font-semibold text-primary-text">
                                                            → {allotment.bracketText || `${allotment.eligibleHolidays} Quota`}
                                                        </span>
                                                    </div>
                                                    <p className="text-[11px] text-muted line-clamp-1" title={allotment.reason}>
                                                        Allocated {allotment.eligibleHolidays} of {allotment.poolCap} holidays
                                                    </p>
                                                </div>
                                            </td>

                                            <td data-label="Selection Progress" className="px-4 py-3">
                                                <div className="space-y-1.5 flex flex-col items-end md:items-start">
                                                    <div className="flex items-center gap-2">
                                                        <div className="relative w-24 h-2 rounded-full bg-gray-100 overflow-hidden shrink-0">
                                                            <div
                                                                className={`absolute left-0 top-0 h-full rounded-full transition-all duration-300 ${
                                                                    isOver 
                                                                        ? 'bg-rose-500' 
                                                                        : isComplete 
                                                                            ? 'bg-emerald-500' 
                                                                            : isPartial 
                                                                                ? 'bg-amber-400' 
                                                                                : 'bg-gray-300'
                                                                }`}
                                                                style={{ width: `${progressPercent}%` }}
                                                            />
                                                        </div>
                                                        <span className={`text-xs font-bold tabular-nums ${
                                                            isOver ? 'text-rose-600' : isComplete ? 'text-emerald-700' : isPartial ? 'text-amber-600' : 'text-gray-500'
                                                        }`}>
                                                            {selections.length}<span className="font-normal text-muted">/{maxHolidays}</span>
                                                        </span>
                                                    </div>
                                                    <div className="flex items-center gap-1">
                                                        {isOver ? (
                                                            <span className="text-[11px] font-bold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded-full border border-rose-200 flex items-center gap-1">
                                                                <XCircle className="h-2.5 w-2.5" /> Over by {selections.length - maxHolidays}
                                                            </span>
                                                        ) : isComplete ? (
                                                            <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded-full border border-emerald-200 flex items-center gap-1">
                                                                <Check className="h-2.5 w-2.5" /> Quota Met
                                                            </span>
                                                        ) : isPartial ? (
                                                            <span className="text-[11px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded-full border border-amber-200">
                                                                {maxHolidays - selections.length} Remaining
                                                            </span>
                                                        ) : maxHolidays === 0 ? (
                                                            <span className="text-[11px] font-medium text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded-full">
                                                                Not Eligible
                                                            </span>
                                                        ) : (
                                                            <span className="text-[11px] font-medium text-gray-500">
                                                                Pending Selection
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            </td>

                                            <td data-label="Selected Holidays" className="px-4 py-3 text-sm text-muted">
                                                {selections.length > 0 ? (
                                                    <div className="flex flex-wrap justify-end md:justify-start gap-1 max-w-md">
                                                        {selections.map((h, i) => (
                                                            <span key={i} className="bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded text-[11px] whitespace-nowrap border border-emerald-100">
                                                                {h.holidayName} ({formatSafeDate(h.holidayDate, 'dd MMM')})
                                                            </span>
                                                        ))}
                                                    </div>
                                                ) : (
                                                    <span className="italic text-gray-500 text-xs">No holidays selected</span>
                                                )}
                                            </td>

                                            {isAdmin(user?.role) && (
                                                <td data-label="Actions" className="px-4 py-3 text-right">
                                                    <button
                                                        onClick={() => {
                                                            setEditHolidaySelections(selections.map(h => ({ holidayName: h.holidayName, holidayDate: h.holidayDate })));
                                                            setEditHolidayUser(userItem);
                                                        }}
                                                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 hover:text-emerald-900 hover:bg-emerald-50 px-2.5 py-1.5 rounded-lg transition-all border border-emerald-200 hover:border-emerald-300"
                                                    >
                                                        <Pencil className="h-3 w-3" /> Edit
                                                    </button>
                                                </td>
                                            )}
                                        </tr>
                                    );
                                }))}
                            </tbody>
                        </table>
                    </div>

                    {/* Admin Edit Holiday Modal */}
                    {editHolidayUser && editUserAllotment && (
                        <div ref={editHolidayDialogRef} className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
                            <div className="bg-card rounded-2xl shadow-2xl border border-border w-full max-w-md max-h-[90vh] flex flex-col">
                                {/* Modal Header */}
                                <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-border shrink-0">
                                    <div className="flex-1 min-w-0">
                                        <h3 className="text-base font-bold text-primary-text">Edit Holiday Selection</h3>
                                        <div className="flex items-center gap-2 mt-1 flex-wrap">
                                            <span className="text-xs font-semibold bg-emerald-50 text-emerald-800 px-2 py-0.5 rounded-full border border-emerald-100">
                                                {editHolidayUser.name}
                                            </span>
                                            <span className="text-xs text-muted">
                                                • {editUserAllotment.activeMonths} mos tenure in {currentCalendarYear}
                                            </span>
                                        </div>
                                        <p className="text-[11px] text-muted mt-1">
                                            {editUserAllotment.reason}
                                        </p>
                                    </div>
                                    <div className="flex items-center gap-2.5 shrink-0 ml-3">
                                        {/* Live counter badge */}
                                        <span className={`text-xs font-bold px-2.5 py-1 rounded-full border ${
                                            editHolidaySelections.length > editUserAllotment.eligibleHolidays
                                                ? 'bg-rose-50 text-rose-700 border-rose-200' 
                                                : editHolidaySelections.length === editUserAllotment.eligibleHolidays
                                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                                    : editHolidaySelections.length > 0
                                                        ? 'bg-amber-50 text-amber-700 border-amber-200'
                                                        : 'bg-gray-50 text-gray-500 border-gray-200'
                                        }`}>
                                            {editHolidaySelections.length} / {editUserAllotment.eligibleHolidays}
                                        </span>
                                        <button onClick={() => setEditHolidayUser(null)} className="p-1.5 rounded-full hover:bg-page transition-colors text-muted hover:text-primary-text">
                                            <X className="h-4 w-4" />
                                        </button>
                                    </div>
                                </div>

                                {editHolidaySelections.length > editUserAllotment.eligibleHolidays && (
                                    <div className="px-4 py-2 bg-rose-50 dark:bg-rose-950/30 border-b border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
                                        <XCircle className="h-4 w-4 shrink-0 text-rose-600" />
                                        <span>
                                            Selected count ({editHolidaySelections.length}) exceeds tenure quota of {editUserAllotment.eligibleHolidays}.
                                        </span>
                                    </div>
                                )}

                                {/* Holiday List */}
                                <div className="flex-1 overflow-y-auto px-4 py-3 space-y-1.5">
                                    {poolHolidays.map((h, i) => {
                                        const dateStr = h.date.startsWith('-') ? `${currentCalendarYear}${h.date}` : h.date;
                                        const displayDate = new Date(dateStr.replace(/-/g, '/')).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
                                        const isChecked = editHolidaySelections.some(s => s.holidayName === h.name);
                                        return (
                                            <label key={i} className={`flex items-center gap-3 px-3 py-2.5 rounded-xl border cursor-pointer transition-all select-none ${
                                                isChecked 
                                                    ? 'bg-emerald-50 border-emerald-200 shadow-sm dark:bg-emerald-500/10 dark:border-emerald-500/30' 
                                                    : 'border-border hover:bg-page hover:border-gray-300'
                                            }`}>
                                                <div className={`h-4 w-4 rounded border-2 flex items-center justify-center shrink-0 transition-all ${
                                                    isChecked ? 'bg-emerald-600 border-emerald-600' : 'border-gray-300 bg-white'
                                                }`}>
                                                    {isChecked && <Check className="h-2.5 w-2.5 text-white" />}
                                                </div>
                                                <input
                                                    type="checkbox"
                                                    checked={isChecked}
                                                    onChange={() => {
                                                        if (isChecked) {
                                                            setEditHolidaySelections(prev => prev.filter(s => s.holidayName !== h.name));
                                                        } else {
                                                            setEditHolidaySelections(prev => [...prev, { holidayName: h.name, holidayDate: dateStr }]);
                                                        }
                                                    }}
                                                    className="sr-only"
                                                />
                                                <div className="flex-1 flex items-center justify-between min-w-0">
                                                    <span className="text-sm font-medium text-primary-text truncate">{h.name}</span>
                                                    <span className="text-[11px] text-muted ml-2 shrink-0">{displayDate}</span>
                                                </div>
                                            </label>
                                        );
                                    })}
                                </div>
                                {/* Footer Buttons */}
                                <div className="px-4 py-3.5 border-t border-border flex gap-2.5 shrink-0">
                                    <button 
                                        onClick={() => setEditHolidayUser(null)}
                                        className="flex-1 px-4 py-2 text-sm font-semibold rounded-xl border border-border text-primary-text hover:bg-page transition-all"
                                    >
                                        Cancel
                                    </button>
                                    <button 
                                        onClick={handleSaveHolidays} 
                                        disabled={isSavingHolidays}
                                        className="flex-1 px-4 py-2 text-sm font-semibold rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white transition-all flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
                                    >
                                        {isSavingHolidays 
                                            ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving…</>
                                            : <><Check className="h-3.5 w-3.5" /> Save Changes</>
                                        }
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            ) : (
                <div className="overflow-x-auto">
                    <table className="min-w-full responsive-table">
                        <thead>
                            <tr>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Employee</th>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Type</th>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Dates</th>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Raised On</th>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Reason</th>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Status</th>
                                <th className="px-4 py-3 text-left text-xs font-medium text-muted uppercase">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border md:bg-card md:divide-y-0">
                            {isLoading && requests.length === 0 ? (
                                isMobile ? (
                                    <tr><td colSpan={7}><div className="p-4"><TableSkeleton rows={5} cols={3} isMobile={true} /></div></td></tr>
                                ) : (
                                    <TableSkeleton rows={5} cols={7} />
                                )
                            ) : requests.length === 0 ? (
                                <tr><td colSpan={7} className="text-center py-10 text-muted">No requests found for this filter.</td></tr>
                            ) : (
                                requests.map(req => (
                                    <tr key={req.id}>
                                        <td data-label="Employee" className="px-4 py-3 font-medium">
                                            <div className="flex items-center gap-3">
                                                {req.userPhotoUrl ? (
                                                    <img src={req.userPhotoUrl} alt={req.userName || 'Employee'} className="h-8 w-8 rounded-full object-cover" />
                                                ) : (
                                                    <div className="h-8 w-8 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 font-bold text-xs shrink-0">
                                                        {(req.userName || 'U').charAt(0).toUpperCase()}
                                                    </div>
                                                )}
                                                <span className="truncate max-w-[120px]" title={req.userName || 'Unknown'}>{req.userName || 'Unknown'}</span>
                                            </div>
                                        </td>
                                        <td data-label="Type" className="px-4 py-3 text-muted">
                                            <div className="font-semibold text-primary-text">{req.leaveType} {req.dayOption && `(${req.dayOption})`}</div>
                                            {req.correctionDetails && (
                                                <div className="mt-1.5 text-[11px] space-y-0.5 bg-emerald-500/5 p-2 rounded-lg border border-emerald-500/10 text-emerald-600 font-medium">
                                                    <div className="flex items-center gap-1.5">
                                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                                                        <strong>Requested:</strong> {req.correctionDetails.punchIn || '--'} - {req.correctionDetails.punchOut || '--'}
                                                    </div>
                                                    {req.correctionDetails.punchIn2 && req.correctionDetails.punchOut2 && (
                                                        <div className="flex items-center gap-1.5">
                                                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                                                            <strong>Requested 2:</strong> {req.correctionDetails.punchIn2} - {req.correctionDetails.punchOut2}
                                                        </div>
                                                    )}
                                                    {req.correctionDetails.originalLogs && (
                                                        <div className="flex items-center gap-1.5 text-muted/80">
                                                            <span className="w-1.5 h-1.5 rounded-full bg-gray-400"></span>
                                                            <strong>Original:</strong> {req.correctionDetails.originalLogs.punchIn || '--'} - {req.correctionDetails.originalLogs.punchOut || '--'}
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </td>
                                        <td data-label="Dates" className="px-4 py-3 text-muted">{formatSafeDate(req.startDate, 'dd MMM')} - {formatSafeDate(req.endDate, 'dd MMM')}</td>
                                        <td data-label="Raised On" className="px-4 py-3 text-muted">{formatSafeDate((req as any).createdAt, 'dd MMM, hh:mm a')}</td>
                                        <td data-label="Reason" className="px-4 py-3 text-muted whitespace-normal break-words max-w-sm">{req.reason}</td>
                                        <td data-label="Status" className="px-4 py-3"><StatusChip status={req.status} approverName={req.currentApproverName} approverPhotoUrl={req.currentApproverPhotoUrl} approvalHistory={req.approvalHistory} /></td>
                                        <td data-label="Actions" className="px-4 py-3">
                                            <div className="flex md:justify-start justify-end gap-2 items-center">
                                                <Button
                                                    size="sm"
                                                    variant="icon"
                                                    onClick={() => { setSelectedLeaveRequest(req); setIsDetailsModalOpen(true); }}
                                                    title="View Details"
                                                    aria-label="View request details"
                                                >
                                                    <Eye className="h-4 w-4 text-emerald-600" />
                                                </Button>
                                                {actioningId === req.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <ActionButtons request={req} />}
                                            </div>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            )}

            {/* Pagination Controls */}
            {totalItems > 0 && (
                <div className="mt-8 flex flex-col md:flex-row justify-between items-center bg-card p-4 rounded-xl border border-border gap-4">
                    <div className="flex items-center gap-3">
                        <span className="text-sm text-muted">Show</span>
                        <select 
                            id="pageSize"
                            name="pageSize"
                            aria-label="Rows per page"
                            value={pageSize}
                            onChange={(e) => {
                                setPageSize(Number(e.target.value));
                                setCurrentPage(1);
                            }}
                            className="bg-page border border-border text-primary-text text-sm rounded-lg focus:ring-emerald-500 focus:border-emerald-500 block p-1.5 transition-all outline-none"
                        >
                            <option value={10}>10</option>
                            <option value={20}>20</option>
                            <option value={50}>50</option>
                            <option value={100}>100</option>
                        </select>
                        <span className="text-sm text-muted">per page</span>
                    </div>

                    <div className="flex items-center gap-2">
                        <Button 
                            variant="secondary" 
                            size="sm" 
                            onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                            disabled={currentPage === 1}
                            className="p-2 h-9 w-9 rounded-lg"
                        >
                            <ChevronLeft className="h-4 w-4" />
                        </Button>
                        
                        <div className="flex items-center gap-1 mx-2">
                            <span className="text-sm font-semibold text-primary-text">Page {currentPage}</span>
                            <span className="text-sm text-muted">of {Math.ceil(totalItems / pageSize)}</span>
                        </div>

                        <Button 
                            variant="secondary" 
                            size="sm" 
                            onClick={() => setCurrentPage(prev => Math.min(Math.ceil(totalItems / pageSize), prev + 1))}
                            disabled={currentPage >= Math.ceil(totalItems / pageSize)}
                            className="p-2 h-9 w-9 rounded-lg"
                        >
                            <ChevronRight className="h-4 w-4" />
                        </Button>
                    </div>

                    <div className="text-sm text-muted">
                        Total {totalItems} entries
                    </div>
                </div>
            )}
        </div>
    );
};

const LeaveTypeChart: React.FC<{ labels: string[]; values: number[] }> = ({ labels, values }) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const instanceRef = useRef<Chart | null>(null);

    useEffect(() => {
        if (!canvasRef.current) return;
        if (instanceRef.current) instanceRef.current.destroy();

        const ctx = canvasRef.current.getContext('2d');
        if (!ctx) return;

        if (labels.length === 0) {
            instanceRef.current = new Chart(ctx, {
                type: 'doughnut',
                data: {
                    labels: ['No Data'],
                    datasets: [{ data: [1], backgroundColor: ['#e2e8f0'], borderWidth: 0 }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    cutout: '70%',
                    plugins: { legend: { display: false }, tooltip: { enabled: false } }
                }
            });
            return;
        }

        instanceRef.current = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels,
                datasets: [{
                    data: values,
                    backgroundColor: [
                        '#10B981', '#3B82F6', '#F59E0B', '#EF4444',
                        '#EC4899', '#06B6D4', '#8B5CF6', '#6B7280'
                    ],
                    borderWidth: 1,
                    borderColor: '#ffffff'
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                cutout: '60%',
                plugins: {
                    legend: {
                        display: true,
                        position: 'right',
                        labels: {
                            boxWidth: 10,
                            padding: 10,
                            font: { family: "'Inter', sans-serif", size: 10 }
                        }
                    },
                    tooltip: {
                        backgroundColor: '#1e293b',
                        padding: 8,
                        cornerRadius: 6
                    }
                }
            }
        });

        return () => { instanceRef.current?.destroy(); };
    }, [labels, values]);

    return (
        <div className="h-40 relative w-full flex items-center justify-center">
            <canvas ref={canvasRef}></canvas>
        </div>
    );
};

const LeaveTrendChart: React.FC<{ labels: string[]; values: number[] }> = ({ labels, values }) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const instanceRef = useRef<Chart | null>(null);

    useEffect(() => {
        if (!canvasRef.current) return;
        if (instanceRef.current) instanceRef.current.destroy();

        const ctx = canvasRef.current.getContext('2d');
        if (!ctx) return;

        if (labels.length === 0) {
            instanceRef.current = new Chart(ctx, {
                type: 'bar',
                data: {
                    labels: ['No Data'],
                    datasets: [{ data: [0], backgroundColor: ['#e2e8f0'] }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: { y: { display: false }, x: { display: false } },
                    plugins: { legend: { display: false }, tooltip: { enabled: false } }
                }
            });
            return;
        }

        instanceRef.current = new Chart(ctx, {
            type: 'bar',
            data: {
                labels,
                datasets: [{
                    label: 'Leaves Taken',
                    data: values,
                    backgroundColor: '#10B981',
                    borderRadius: 4,
                    maxBarThickness: 30
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    y: {
                        beginAtZero: true,
                        grid: { color: 'rgba(128,128,128,0.08)' },
                        ticks: { precision: 0 }
                    },
                    x: {
                        grid: { display: false },
                        ticks: { font: { size: 9 }, maxTicksLimit: 7 }
                    }
                },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: '#1e293b',
                        padding: 8,
                        cornerRadius: 6
                    }
                }
            }
        });

        return () => { instanceRef.current?.destroy(); };
    }, [labels, values]);

    return (
        <div className="h-40 relative w-full">
            <canvas ref={canvasRef}></canvas>
        </div>
    );
};

const EmployeeRoleChart: React.FC<{ labels: string[]; values: number[] }> = ({ labels, values }) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const instanceRef = useRef<Chart | null>(null);

    useEffect(() => {
        if (!canvasRef.current) return;
        if (instanceRef.current) instanceRef.current.destroy();

        const ctx = canvasRef.current.getContext('2d');
        if (!ctx) return;

        if (labels.length === 0) {
            instanceRef.current = new Chart(ctx, {
                type: 'bar',
                data: {
                    labels: ['No Data'],
                    datasets: [{ data: [0], backgroundColor: ['#e2e8f0'] }]
                },
                options: {
                    indexAxis: 'y',
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: { y: { display: false }, x: { display: false } },
                    plugins: { legend: { display: false }, tooltip: { enabled: false } }
                }
            });
            return;
        }

        instanceRef.current = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: labels.slice(0, 5),
                datasets: [{
                    label: 'Leaves by Role',
                    data: values.slice(0, 5),
                    backgroundColor: '#3B82F6',
                    borderRadius: 4,
                    maxBarThickness: 12
                }]
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    x: {
                        beginAtZero: true,
                        grid: { color: 'rgba(128,128,128,0.08)' },
                        ticks: { precision: 0 }
                    },
                    y: {
                        grid: { display: false },
                        ticks: { font: { size: 9 } }
                    }
                },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: '#1e293b',
                        padding: 8,
                        cornerRadius: 6
                    }
                }
            }
        });

        return () => { instanceRef.current?.destroy(); };
    }, [labels, values]);

    return (
        <div className="h-40 relative w-full">
            <canvas ref={canvasRef}></canvas>
        </div>
    );
};

export default LeaveManagement;