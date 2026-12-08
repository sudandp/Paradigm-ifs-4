
import { useDialog } from '../../hooks/useDialog';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../services/api';
import type { User, OrganizationGroup, Role, UserActivityStatus } from '../../types';
import { ShieldCheck, Plus, Edit, Trash2, Info, UserCheck, MapPin, Search, Filter, FilterX, FileSpreadsheet, X, RotateCw, Copy, Check, Clock, Ban, LogIn, UserMinus, Users } from 'lucide-react';
import { useImpersonationStore } from '../../store/impersonationStore';
import { useAuthStore } from '../../store/authStore';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import Toast from '../../components/ui/Toast';
import AdminPageHeader from '../../components/admin/AdminPageHeader';
import TableSkeleton from '../../components/skeletons/TableSkeleton';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import ApprovalModal from '../../components/admin/ApprovalModal';
import LocationAssignmentModal from '../../components/admin/LocationAssignmentModal';
import BulkUserUpdateModal from '../../components/admin/BulkUserUpdateModal';
import BulkRoleUpdateModal from '../../components/admin/BulkRoleUpdateModal';
import BulkLocationAssignmentModal from '../../components/admin/BulkLocationAssignmentModal';
import BulkPasscodeResetModal from '../../components/admin/BulkPasscodeResetModal';
import BulkMarkAsLeftModal from '../../components/admin/BulkMarkAsLeftModal';
import BulkApprovalModal from '../../components/admin/BulkApprovalModal';
import MarkAsLeftModal from '../../components/admin/MarkAsLeftModal';
import Pagination from '../../components/ui/Pagination';
import LoadingScreen from '../../components/ui/LoadingScreen';
import MobileTopBar from '../../components/navigation/MobileTopBar';
import { CheckSquare, Square } from 'lucide-react';
import { safeCopyToClipboard } from '../../utils/clipboardHelper';


// Helper for role names
const getRoleName = (role: string) => {
    return role ? role.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase()) : 'N/A';
}

const getRoleBadgeClass = (role: string) => {
    const r = (role || '').toLowerCase();
    switch (r) {
        case 'admin': 
            return 'bg-emerald-50 text-emerald-800 border border-emerald-300 dark:bg-[#062413] dark:text-[#44D62C] dark:border-[#1a5532]';
        case 'hr': 
            return 'bg-cyan-50 text-cyan-800 border border-cyan-200 dark:bg-cyan-950/70 dark:text-cyan-300 dark:border-cyan-800';
        case 'management': 
            return 'bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-[#062413] dark:text-emerald-300 dark:border-emerald-800';
        case 'site_manager': 
            return 'bg-orange-50 text-orange-800 border border-orange-200 dark:bg-orange-950/70 dark:text-orange-300 dark:border-orange-800';
        case 'field_staff': 
            return 'bg-sky-50 text-sky-800 border border-sky-200 dark:bg-sky-950/70 dark:text-sky-300 dark:border-sky-800';
        case 'finance': 
            return 'bg-teal-50 text-teal-800 border border-teal-200 dark:bg-teal-950/70 dark:text-teal-300 dark:border-teal-800';
        case 'developer': 
            return 'bg-blue-50 text-blue-800 border border-blue-200 dark:bg-blue-950/70 dark:text-blue-300 dark:border-blue-800';
        case 'operation_manager': 
            return 'bg-rose-50 text-rose-800 border border-rose-200 dark:bg-rose-950/70 dark:text-rose-300 dark:border-rose-800';
        case 'unverified': 
            return 'bg-yellow-50 text-yellow-800 border border-yellow-300 dark:bg-yellow-950/70 dark:text-yellow-300 dark:border-yellow-800';
        case 'kiosk': 
            return 'bg-cyan-50 text-cyan-800 border border-cyan-200 dark:bg-cyan-950/70 dark:text-cyan-300 dark:border-cyan-800';
        case 'gate_only': 
            return 'bg-blue-50 text-blue-800 border border-blue-200 dark:bg-blue-950/70 dark:text-blue-300 dark:border-blue-800';
        default: 
            return 'bg-slate-100 text-slate-800 border border-slate-300 dark:bg-[#062413] dark:text-emerald-200 dark:border-[#1a5532]';
    }
};

const resolveUserLocation = (user: User, orgStructure: OrganizationGroup[]) => {
    if (user.location || user.locationName) return user.location || user.locationName;
    if (!user.societyId || orgStructure.length === 0) return '';

    for (const group of orgStructure) {
        for (const company of group.companies) {
            if (company.id === user.societyId) {
                return company.location || '';
            }
        }
    }
    return '';
};

// Activity status dot (14-day window)
//  green pulse  = attendance staff punched in / on leave
//  green solid  = non-attendance role (director, CXO, admin, HR, finance) logged in to the app
//  red          = attendance staff with no punch or leave (may have left)
//  grey         = non-attendance role with no app login (not an attendance problem)
const ActivityDot = React.memo(({ status }: { status: UserActivityStatus | undefined }) => {
    if (!status || status === 'unknown') return null;
    if (status === 'active') {
        return (
            <span
                title="Active — punched in or on leave in the last 14 days"
                className="relative inline-flex h-2.5 w-2.5 flex-shrink-0"
            >
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60" />
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
            </span>
        );
    }
    if (status === 'app_active') {
        return (
            <span
                title="Active — logged in to the app in the last 14 days (not on attendance)"
                className="inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500 flex-shrink-0"
            />
        );
    }
    if (status === 'app_inactive') {
        return (
            <span
                title="No app login in the last 14 days (not on attendance)"
                className="inline-flex h-2.5 w-2.5 rounded-full bg-slate-300 flex-shrink-0"
            />
        );
    }
    return (
        <span
            title="Inactive — no punch-in or leave for 14+ days"
            className="inline-flex h-2.5 w-2.5 rounded-full bg-red-500 flex-shrink-0"
        />
    );
});

interface UserActionProps {
    user: User;
    isSelected: boolean;
    onSelect: (userId: string) => void;
    handleApprove: (u: User) => void;
    handleEdit: (u: User) => void;
    handleManageLocations: (u: User) => void;
    handleResetPasscode: (u: User) => void;
    handleDelete: (u: User) => void;
    handleToggleBlock: (u: User) => void;
    handleImpersonate: (u: User) => void;
    handleMarkAsLeft: (u: User) => void;
    activityStatus?: UserActivityStatus;
    inactivityTier?: '90d' | '30d' | null;
}

// Memoized Row for performance
const UserRow = React.memo(({ 
    user, isSelected, onSelect, handleApprove, handleEdit, handleManageLocations, handleResetPasscode, handleDelete, handleToggleBlock, handleImpersonate, handleMarkAsLeft, activityStatus, inactivityTier, orgStructure 
}: UserActionProps & { orgStructure: OrganizationGroup[] }) => {
    return (
        <tr className={`hover:bg-slate-50/80 transition-colors border-b border-border ${isSelected ? 'bg-emerald-50/50' : ''}`}>
            <td className="px-2.5 py-2.5 align-middle">
                <button 
                    onClick={() => onSelect(user.id)}
                    className={`transition-colors ${isSelected ? 'text-emerald-500' : 'text-slate-300 hover:text-slate-400'}`}
                >
                    {isSelected ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
                </button>
            </td>
            <td data-label="User" className="px-2.5 py-2.5 align-middle">
                <div className="min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                        <ActivityDot status={activityStatus} />
                        <div className="font-semibold text-primary-text text-xs sm:text-sm truncate" title={user.name}>{user.name}</div>
                        {user.status === 'left' || user.leftDate ? (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300 uppercase tracking-wider whitespace-nowrap shrink-0" title={`Exit: ${user.leftDate || ''} (${user.exitReason || 'Relieved'})`}>
                                Left {user.leftDate ? `(${user.leftDate})` : ''}
                            </span>
                        ) : user.isBlocked ? (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-800 uppercase tracking-wider shrink-0">
                                Blocked
                            </span>
                        ) : inactivityTier === '90d' ? (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200 uppercase tracking-wider whitespace-nowrap shrink-0" title="No attendance punch in past 3 months — treated as Left / Inactive">
                                Left / 90d+
                            </span>
                        ) : inactivityTier === '30d' ? (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200 uppercase tracking-wider whitespace-nowrap shrink-0" title="No attendance punch in past 30 days">
                                30d+
                            </span>
                        ) : null}
                    </div>
                    <div className="text-[11px] text-muted truncate pl-3.5" title={user.email}>{user.email}</div>
                </div>
            </td>
            <td data-label="Role" className="px-2.5 py-2.5 align-middle">
                <div className="flex flex-wrap items-center gap-1 min-w-0">
                    <span className={`text-[11px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider truncate max-w-full ${getRoleBadgeClass(user.role)}`} title={getRoleName(user.role)}>
                        {getRoleName(user.role)}
                    </span>
                    {user.role === 'unverified' && (
                        <span className="text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-yellow-100 text-yellow-800 uppercase tracking-tight whitespace-nowrap">Pending</span>
                    )}
                    {user.role === 'gate_only' && (
                        <span className="text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-800 uppercase tracking-tight whitespace-nowrap">Gate</span>
                    )}
                </div>
            </td>
            <td data-label="Company" className="px-2.5 py-2.5 align-middle">
                <div className="text-xs text-primary-text truncate" title={user.societyName || ''}>
                    {user.societyName || '-'}
                </div>
            </td>
            <td data-label="Location" className="px-2.5 py-2.5 align-middle">
                <div className="text-xs text-primary-text truncate" title={resolveUserLocation(user, orgStructure) || ''}>
                    {resolveUserLocation(user, orgStructure) || '-'}
                </div>
            </td>
            <td data-label="Biometric ID" className="px-2.5 py-2.5 align-middle">
                <div className="text-xs font-mono text-muted/80 truncate" title={user.biometricId || ''}>
                    {user.biometricId || '-'}
                </div>
            </td>
            <td data-label="Actions" className="px-2.5 py-2.5 align-middle">
                <div className="flex items-center gap-0.5 justify-end">
                    {(user.role === 'unverified' || user.role === 'gate_only') && (
                        <button 
                            onClick={() => handleApprove(user)} 
                            aria-label={`Approve ${user.name}`} 
                            title={`Approve ${user.name}`} 
                            className="p-1 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 rounded transition-all flex items-center"
                        >
                            <UserCheck className="h-3.5 w-3.5" />
                        </button>
                    )}
                    <button 
                        onClick={() => handleEdit(user)} 
                        aria-label={`Edit ${user.name}`} 
                        title={`Edit ${user.name}`} 
                        className="p-1 text-blue-500 hover:text-blue-700 hover:bg-blue-50 rounded transition-all"
                    >
                        <Edit className="h-3.5 w-3.5" />
                    </button>
                    <button 
                        onClick={() => handleManageLocations(user)} 
                        aria-label={`Geofencing ${user.name}`} 
                        title={`Geofencing ${user.name}`} 
                        className="p-1 text-emerald-500 hover:text-emerald-700 hover:bg-emerald-50 rounded transition-all"
                    >
                        <MapPin className="h-3.5 w-3.5" />
                    </button>
                    <button 
                        onClick={() => handleResetPasscode(user)} 
                        aria-label={`Reset ${user.name}`} 
                        title={`Reset ${user.name}`} 
                        className="p-1 text-amber-500 hover:text-amber-700 hover:bg-amber-50 rounded transition-all"
                    >
                        <RotateCw className="h-3.5 w-3.5" />
                    </button>
                    <button 
                        onClick={() => handleImpersonate(user)} 
                        aria-label={`Login as ${user.name}`} 
                        title={`Login as ${user.name} (Impersonate)`} 
                        className="p-1 text-indigo-500 hover:text-indigo-700 hover:bg-indigo-50 rounded transition-all"
                    >
                        <LogIn className="h-3.5 w-3.5" />
                    </button>
                    <button 
                        onClick={() => handleMarkAsLeft(user)} 
                        aria-label={`Mark ${user.name} as Left`} 
                        title={user.status === 'left' || user.leftDate ? `Exit Recorded: ${user.leftDate || ''}` : `Mark ${user.name} as Left / Relieved`} 
                        className={`p-1 rounded transition-all ${user.status === 'left' || user.leftDate ? 'text-amber-700 bg-amber-100' : 'text-amber-500 hover:text-amber-700 hover:bg-amber-50'}`}
                    >
                        <UserMinus className="h-3.5 w-3.5" />
                    </button>
                    <button 
                        onClick={() => handleToggleBlock(user)} 
                        aria-label={`${user.isBlocked ? 'Unblock' : 'Block'} ${user.name}`} 
                        title={`${user.isBlocked ? 'Unblock' : 'Block'} ${user.name}`} 
                        className={`p-1 rounded transition-all ${user.isBlocked ? 'text-red-600 hover:text-red-700 hover:bg-red-100' : 'text-slate-500 hover:text-red-600 hover:bg-red-50'}`}
                    >
                        <Ban className="h-3.5 w-3.5" />
                    </button>
                    <button 
                        onClick={() => handleDelete(user)} 
                        aria-label={`Delete ${user.name}`} 
                        title={`Delete ${user.name}`} 
                        className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded transition-all"
                    >
                        <Trash2 className="h-3.5 w-3.5" />
                    </button>
                </div>
            </td>
        </tr>
    );
});

// Memoized Card for Mobile view performance
const UserCard = React.memo(({ 
    user, isSelected, onSelect, handleApprove, handleEdit, handleManageLocations, handleResetPasscode, handleDelete, handleToggleBlock, handleImpersonate, handleMarkAsLeft, activityStatus, orgStructure 
}: UserActionProps & { orgStructure: OrganizationGroup[] }) => {
    return (
        <div className={`bg-card p-4 rounded-xl border shadow-sm flex flex-col gap-3 h-full transition-all ${isSelected ? 'border-emerald-500 bg-emerald-50/5 ring-1 ring-emerald-500' : 'border-border'}`}>
            <div className="flex justify-between items-start">
                <div className="flex items-start gap-3">
                    <button 
                        onClick={() => onSelect(user.id)}
                        className={`mt-1 transition-colors ${isSelected ? 'text-emerald-500' : 'text-slate-300 hover:text-slate-400'}`}
                    >
                        {isSelected ? <CheckSquare className="h-5 w-5" /> : <Square className="h-5 w-5" />}
                    </button>
                    <div>
                        <div className="flex items-center gap-2">
                            <ActivityDot status={activityStatus} />
                            <h3 className="font-semibold text-primary-text">{user.name}</h3>
                            {user.status === 'left' || user.leftDate ? (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300 uppercase tracking-wider">
                                    Left {user.leftDate ? `(${user.leftDate})` : ''}
                                </span>
                            ) : user.isBlocked ? (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-800 uppercase tracking-wider">
                                    Blocked
                                </span>
                            ) : null}
                        </div>
                        <p className="text-sm text-muted">{user.email}</p>
                    </div>
                </div>
                <span className={`text-[11px] px-2.5 py-0.5 rounded-full font-semibold uppercase tracking-wider whitespace-nowrap shadow-sm ${getRoleBadgeClass(user.role)}`}>
                    {getRoleName(user.role)}
                </span>
            </div>
            
            <div className="grid grid-cols-2 gap-2 text-sm mt-1 flex-grow">
                <div>
                    <span className="text-xs text-muted block">Company</span>
                    <span className="font-medium text-primary-text truncate block">{user.societyName || '-'}</span>
                </div>
                <div>
                    <span className="text-xs text-muted block">Location</span>
                    <span className="font-medium text-primary-text truncate block">{resolveUserLocation(user, orgStructure) || '-'}</span>
                </div>
                <div>
                    <span className="text-xs text-muted block">Biometric ID</span>
                    <span className="font-mono text-primary-text truncate block">{user.biometricId || '-'}</span>
                </div>
            </div>

            <div className="user-card-actions pt-4 mt-auto border-t border-white/5 flex items-center gap-3 px-2">
                <button 
                    onClick={() => handleEdit(user)} 
                    className="p-2.5 rounded-xl !bg-white/5 !border !border-white/10 text-slate-500 hover:text-white hover:bg-white/10 transition-all active:scale-90 flex-shrink-0"
                    aria-label="Edit"
                >
                    <Edit className="h-4 w-4" />
                </button>
                <button 
                    onClick={() => handleManageLocations(user)} 
                    className="p-2.5 rounded-xl !bg-emerald-500/10 !border !border-emerald-500/20 text-emerald-500 hover:text-emerald-400 hover:bg-emerald-500/20 transition-all active:scale-90 flex-shrink-0"
                    aria-label="Geofencing"
                >
                    <MapPin className="h-4 w-4" />
                </button>
                <button 
                    onClick={() => handleResetPasscode(user)} 
                    className="p-2.5 rounded-xl !bg-amber-500/10 !border !border-amber-500/20 text-amber-500 hover:text-amber-400 hover:bg-amber-500/20 transition-all active:scale-90 flex-shrink-0"
                    aria-label="Reset"
                >
                    <RotateCw className="h-4 w-4" />
                </button>
                <button 
                    onClick={() => handleImpersonate(user)} 
                    className="p-2.5 rounded-xl !bg-indigo-500/10 !border !border-indigo-500/20 text-indigo-500 hover:text-indigo-400 hover:bg-indigo-500/20 transition-all active:scale-90 flex-shrink-0"
                    aria-label="Login As"
                    title="Login As (Impersonate)"
                >
                    <LogIn className="h-4 w-4" />
                </button>
                
                {(user.role === 'unverified' || user.role === 'gate_only') && (
                    <button 
                        onClick={() => handleApprove(user)} 
                        className="px-4 py-2.5 rounded-xl !bg-emerald-500 text-white font-black text-[11px] uppercase tracking-widest hover:bg-emerald-600 transition-all active:scale-95 flex items-center gap-2 flex-shrink-0"
                    >
                        <UserCheck className="h-3 w-3" />
                        <span>Approve</span>
                    </button>
                )}
                
                <div className="flex-1" />

                <button 
                    onClick={() => handleMarkAsLeft(user)} 
                    className="p-2.5 rounded-xl !bg-amber-500/10 !border !border-amber-500/20 text-amber-500 hover:text-amber-400 hover:bg-amber-500/20 transition-all active:scale-90 flex-shrink-0"
                    aria-label="Mark as Left"
                    title="Mark Employee as Left / Relieved"
                >
                    <UserMinus className="h-4 w-4" />
                </button>

                <button 
                    onClick={() => handleToggleBlock(user)} 
                    className={`p-2.5 rounded-xl !border transition-all active:scale-90 flex-shrink-0 ${
                        user.isBlocked 
                            ? '!bg-red-500/20 !border-red-500/40 text-red-500 hover:text-red-400 hover:bg-red-500/30' 
                            : '!bg-white/5 !border-white/10 text-slate-500 hover:text-red-400 hover:bg-white/10 hover:border-red-500/20'
                    }`}
                    aria-label={user.isBlocked ? 'Unblock' : 'Block'}
                    title={user.isBlocked ? 'Unblock' : 'Block'}
                >
                    <Ban className="h-4 w-4" />
                </button>

                <button 
                    onClick={() => handleDelete(user)} 
                    className="p-2.5 rounded-xl !bg-red-500/10 !border !border-red-500/20 text-red-500 hover:text-red-400 hover:bg-red-500/20 transition-all active:scale-90 flex-shrink-0"
                    aria-label="Delete"
                >
                    <Trash2 className="h-4 w-4" />
                </button>
            </div>
        </div>
    );
});

const UserManagement: React.FC = () => {
    const navigate = useNavigate();
    const [users, setUsers] = useState<User[]>([]);
    const [dbUsers, setDbUsers] = useState<User[]>([]);
    const [totalUsers, setTotalUsers] = useState(0);
    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [isLoading, setIsLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);

    // Impersonation state
    const adminUser = useAuthStore(s => s.user);
    const { startImpersonation } = useImpersonationStore();
    const [impersonateTarget, setImpersonateTarget] = useState<User | null>(null);
    const [impersonateReason, setImpersonateReason] = useState('');
    const [isImpersonateModalOpen, setIsImpersonateModalOpen] = useState(false);
    const impersonateDialogRef = useDialog(!!(isImpersonateModalOpen && impersonateTarget), () => setIsImpersonateModalOpen(false));
    const [isStartingImpersonation, setIsStartingImpersonation] = useState(false);

    // Activity status map: userId -> 'active' | 'inactive' | 'unknown'
    const [activityMap, setActivityMap] = useState<Record<string, UserActivityStatus>>({});
    const [lastPunch90dMap, setLastPunch90dMap] = useState<Record<string, string>>({});
    const [isPunchMapLoaded, setIsPunchMapLoaded] = useState(false);
    // Activity filter for the filter bar: 'all' | 'active' | 'inactive'
    const [activityFilter, setActivityFilter] = useState<'all' | 'active' | 'inactive' | 'app_inactive'>('all');

    // Column filters as a single state object
    const [pendingFilters, setPendingFilters] = useState({
        company: 'all',
        site: 'all',
        role: 'all',
        location: '',
        status: 'all',
        employee: ''
    });

    const [activeFilters, setActiveFilters] = useState({
        company: 'all',
        site: 'all',
        role: 'all',
        location: '',
        status: 'all',
        employee: ''
    });

    const isFiltersDirty = useMemo(() => {
        return pendingFilters.company !== activeFilters.company ||
               pendingFilters.site !== activeFilters.site ||
               pendingFilters.role !== activeFilters.role ||
               pendingFilters.location !== activeFilters.location ||
               pendingFilters.status !== activeFilters.status ||
               pendingFilters.employee !== activeFilters.employee;
    }, [pendingFilters, activeFilters]);

    const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
    const selectedUsers = useMemo(() => {
        return users.filter(u => selectedUserIds.includes(u.id));
    }, [users, selectedUserIds]);

    const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
    const [isBlockModalOpen, setIsBlockModalOpen] = useState(false);
    const [isMarkAsLeftModalOpen, setIsMarkAsLeftModalOpen] = useState(false);
    const [userForExit, setUserForExit] = useState<User | null>(null);
    const [isApprovalModalOpen, setIsApprovalModalOpen] = useState(false);
    const [isLocationModalOpen, setIsLocationModalOpen] = useState(false);
    const [isResetModalOpen, setIsResetModalOpen] = useState(false);
    const [isRecoveryModalOpen, setIsRecoveryModalOpen] = useState(false);
    const [recoveryPasscode, setRecoveryPasscode] = useState('');
    const [recoveryCountdown, setRecoveryCountdown] = useState(0);
    const [isCopied, setIsCopied] = useState(false);

    const [currentUser, setCurrentUser] = useState<User | null>(null);
    const [currentUserForLocation, setCurrentUserForLocation] = useState<User | null>(null);
    const [orgStructure, setOrgStructure] = useState<OrganizationGroup[]>([]);
    const [allRoles, setAllRoles] = useState<Role[]>([]);

    // Bulk action modal states
    const [isBulkUpdateOpen, setIsBulkUpdateOpen] = useState(false);
    const [isBulkRoleUpdateOpen, setIsBulkRoleUpdateOpen] = useState(false);
    const [isBulkLocationModalOpen, setIsBulkLocationModalOpen] = useState(false);
    const [isBulkResetModalOpen, setIsBulkResetModalOpen] = useState(false);
    const [isBulkMarkAsLeftModalOpen, setIsBulkMarkAsLeftModalOpen] = useState(false);
    const [isBulkApprovalModalOpen, setIsBulkApprovalModalOpen] = useState(false);
    const [isBulkBlockModalOpen, setIsBulkBlockModalOpen] = useState(false);
    const [bulkBlockTargetState, setBulkBlockTargetState] = useState<boolean>(true);
    const [isBulkDeleteModalOpen, setIsBulkDeleteModalOpen] = useState(false);

    const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

    // Global click listener to close context menu
    useEffect(() => {
        const handleClick = () => setContextMenu(null);
        window.addEventListener('click', handleClick);
        return () => window.removeEventListener('click', handleClick);
    }, []);

    const handleContextMenu = (e: React.MouseEvent) => {
        if (selectedUserIds.length > 0) {
            e.preventDefault();
            // Ensure menu stays within viewport
            const menuWidth = 270;
            const menuHeight = 440;
            const x = Math.min(e.clientX, window.innerWidth - menuWidth - 20);
            const y = Math.min(e.clientY, window.innerHeight - menuHeight - 20);
            setContextMenu({ x: Math.max(10, x), y: Math.max(10, y) });
        }
    };

    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
    const isMobile = useMediaQuery('(max-width: 767px)');

    const hasActiveFilters = useMemo(() => 
        activeFilters.company !== 'all' || 
        activeFilters.site !== 'all' || 
        activeFilters.role !== 'all' || 
        activeFilters.location !== '' || 
        activeFilters.status !== 'all' ||
        activeFilters.employee !== '',
        [activeFilters]
    );

    const allCompanies = useMemo(() => {
        const companies: any[] = [];
        orgStructure.forEach(group => {
            if (group.companies) {
                companies.push(...group.companies);
            }
        });
        return companies;
    }, [orgStructure]);

    const allLocations = useMemo(() => {
        const locations = new Set<string>();
        allCompanies.forEach(c => {
            if (c.location) locations.add(c.location);
        });
        dbUsers.forEach(u => {
            const loc = resolveUserLocation(u, orgStructure);
            if (loc) locations.add(loc);
        });
        return Array.from(locations).sort();
    }, [allCompanies, dbUsers, orgStructure]);

    const allSites = useMemo(() => {
        const sites: any[] = [];
        allCompanies.forEach(company => {
            if (company.entities) {
                sites.push(...company.entities);
            }
        });
        return sites;
    }, [allCompanies]);

    // Cascading filter: Company options based on Location
    const filteredCompanies = useMemo(() => {
        if (!pendingFilters.location) return allCompanies;
        return allCompanies.filter(company => 
            company.location === pendingFilters.location ||
            dbUsers.some(u => u.societyId === company.id && resolveUserLocation(u, orgStructure) === pendingFilters.location)
        );
    }, [allCompanies, pendingFilters.location, dbUsers, orgStructure]);

    // Cascading filter: Site options based on Location and Company
    const filteredSites = useMemo(() => {
        let sites = allSites;
        if (pendingFilters.company !== 'all') {
            sites = sites.filter(site => site.companyId === pendingFilters.company);
        } else if (pendingFilters.location) {
            const validCompanyIds = new Set(filteredCompanies.map(c => c.id));
            sites = sites.filter(site => validCompanyIds.has(site.companyId));
        }
        return sites;
    }, [allSites, pendingFilters.company, pendingFilters.location, filteredCompanies]);

    // Load background metadata (orgStructure, allRoles, dbUsers for filter options) once on mount
    useEffect(() => {
        let isMounted = true;
        const loadMetadata = async () => {
            try {
                const [structureRes, rolesRes, allUsersRes] = await Promise.allSettled([
                    api.getOrganizationStructure(),
                    api.getRoles(),
                    api.getUsers()
                ]);

                if (!isMounted) return;

                if (structureRes.status === 'fulfilled' && Array.isArray(structureRes.value)) {
                    setOrgStructure(structureRes.value);
                }
                if (rolesRes.status === 'fulfilled' && Array.isArray(rolesRes.value)) {
                    setAllRoles(rolesRes.value);
                }
                if (allUsersRes.status === 'fulfilled') {
                    const data = Array.isArray(allUsersRes.value) ? allUsersRes.value : (allUsersRes.value?.data || []);
                    setDbUsers(data);
                }
            } catch (err) {
                console.warn('[UserManagement] metadata load non-critical warning:', err);
            }
        };

        loadMetadata();
        return () => { isMounted = false; };
    }, []);

    const fetchUsers = useCallback(async () => {
        setIsLoading(true);
        try {
            if (hasActiveFilters) {
                // When filtering is active, use full user dataset
                const allUsers = await api.getUsers();
                const userList = Array.isArray(allUsers) ? allUsers : (allUsers?.data || []);
                setDbUsers(userList);
                setUsers(userList);
                setTotalUsers(userList.length);
            } else {
                const res = await api.getUsers({ 
                    page: currentPage, 
                    pageSize,
                    sortBy: 'name',
                    sortAscending: true
                });
                const userList = Array.isArray(res) ? res : (res?.data || []);
                const total = Array.isArray(res) ? res.length : (res?.total ?? userList.length);
                setUsers(userList);
                setTotalUsers(total);
                if (currentPage > 1 && userList.length === 0) {
                    setCurrentPage(p => Math.max(1, p - 1));
                }
            }
        } catch (error) {
            console.error('[UserManagement] fetchUsers error:', error);
            setToast({ message: 'Failed to fetch users.', type: 'error' });
        } finally {
            setIsLoading(false);
        }
    }, [currentPage, pageSize, hasActiveFilters]);

    useEffect(() => {
        setCurrentPage(1);
    }, [pageSize, activeFilters]);

    useEffect(() => {
        fetchUsers();
    }, [fetchUsers]);

    // Batch-fetch activity status after users load (2 queries, chunked per 30 users)
    useEffect(() => {
        if (users.length === 0) return;
        api.getUsersActivityStatus(users.map(u => ({ id: u.id, role: u.role })))
            .then(newMap => {
                setActivityMap(prev => ({ ...prev, ...newMap }));
            })
            .catch(() => {}); // fail silently — dots just won't show
        api.getUsersLastPunchMap(90)
            .then(map => {
                setLastPunch90dMap(map);
                setIsPunchMapLoaded(true);
            })
            .catch(() => {});
    }, [users]);

    // Recovery Modal Countdown Logic
    useEffect(() => {
        let timer: NodeJS.Timeout;
        if (isRecoveryModalOpen && recoveryCountdown > 0) {
            timer = setTimeout(() => {
                setRecoveryCountdown(prev => prev - 1);
            }, 1000);
        } else if (recoveryCountdown === 0 && isRecoveryModalOpen) {
            setIsRecoveryModalOpen(false);
            setRecoveryPasscode('');
        }
        return () => clearTimeout(timer);
    }, [isRecoveryModalOpen, recoveryCountdown]);

    const handleAdd = () => {
        navigate('/admin/users/add');
    };

    const handleEdit = useCallback((user: User) => {
        navigate(`/admin/users/edit/${user.id}`);
    }, [navigate]);

    const handleApprove = useCallback((user: User) => {
        setCurrentUser(user);
        setIsApprovalModalOpen(true);
    }, []);

    const handleDelete = useCallback((user: User) => {
        setCurrentUser(user);
        setIsDeleteModalOpen(true);
    }, []);

    const handleToggleBlock = useCallback((user: User) => {
        setCurrentUser(user);
        setIsBlockModalOpen(true);
    }, []);

    const handleMarkAsLeft = useCallback((user: User) => {
        setUserForExit(user);
        setIsMarkAsLeftModalOpen(true);
    }, []);

    const handleConfirmMarkAsLeft = async (data: {
        exitDate: string;
        exitReason: string;
        releaseEmail: boolean;
        notes?: string;
    }) => {
        if (!userForExit) return;
        setIsSaving(true);
        try {
            const res = await api.markUserAsLeft({
                userId: userForExit.id,
                exitDate: data.exitDate,
                exitReason: data.exitReason,
                releaseEmail: data.releaseEmail,
                notes: data.notes
            });
            
            setToast({
                message: `Employee ${userForExit.name} marked as Left (${data.exitDate}).${data.releaseEmail ? ' Email released.' : ''}`,
                type: 'success'
            });
            setIsMarkAsLeftModalOpen(false);
            setUserForExit(null);
            
            // Instant state update
            setUsers(prev => prev.map(u => u.id === userForExit.id ? {
                ...u,
                status: 'left',
                isBlocked: true,
                leftDate: data.exitDate,
                exitReason: data.exitReason,
                email: res.archivedEmail || u.email
            } : u));

            fetchUsers();
        } catch (err: any) {
            console.error('Failed to mark user as left:', err);
            setToast({ message: 'Failed to mark employee as left: ' + (err.message || 'Unknown error'), type: 'error' });
        } finally {
            setIsSaving(false);
        }
    };

    const handleManageLocations = useCallback((user: User) => {
        setCurrentUserForLocation(user);
        setIsLocationModalOpen(true);
    }, []);

    const handleResetPasscode = useCallback((user: User) => {
        setCurrentUser(user);
        setIsResetModalOpen(true);
    }, []);

    const handleImpersonate = useCallback((user: User) => {
        if (adminUser && user.id === adminUser.id) {
            setToast({ message: 'You are already logged in as yourself.', type: 'error' });
            return;
        }
        setImpersonateTarget(user);
        setImpersonateReason('');
        setIsImpersonateModalOpen(true);
    }, [adminUser]);

    const handleConfirmImpersonation = async () => {
        if (!adminUser || !impersonateTarget) return;
        if (!impersonateReason.trim()) {
            setToast({ message: 'Please enter a reason for impersonation.', type: 'error' });
            return;
        }
        setIsStartingImpersonation(true);
        try {
            await startImpersonation(adminUser, impersonateTarget, impersonateReason.trim());
            setIsImpersonateModalOpen(false);
            navigate('/profile');
        } catch (err) {
            setToast({ message: 'Failed to start impersonation. Please try again.', type: 'error' });
        } finally {
            setIsStartingImpersonation(false);
        }
    };

    const handleConfirmApproval = async (userId: string, newRole: string) => {
        setIsSaving(true);
        try {
            await api.approveUser(userId, newRole);
            
            // Auto-populate joining date and leave opening dates on approval if empty
            const userObj = users.find(u => u.id === userId);
            if (userObj && !userObj.joiningDate) {
                const todayStr = new Date().toISOString().split('T')[0];
                await api.updateUser(userId, {
                    joiningDate: todayStr,
                    earnedLeaveOpeningDate: userObj.earnedLeaveOpeningDate || todayStr,
                    sickLeaveOpeningDate: userObj.sickLeaveOpeningDate || todayStr,
                    compOffOpeningDate: userObj.compOffOpeningDate || todayStr,
                    floatingLeaveOpeningDate: userObj.floatingLeaveOpeningDate || todayStr,
                    childCareLeaveOpeningDate: userObj.childCareLeaveOpeningDate || todayStr,
                });
            }
            
            setToast({ message: 'User approved and email confirmed successfully!', type: 'success' });
            setIsApprovalModalOpen(false);
            
            // Instant UI Update: Update the user in local state
            setUsers(prevUsers => 
                prevUsers.map(u => u.id === userId ? { ...u, role: newRole } : u)
            );
            
            // Still background fetch to be safe/sync with server specialized fields if any
            fetchUsers();
        } catch (error) {
            setToast({ message: 'Failed to approve user.', type: 'error' });
        } finally {
            setIsSaving(false);
        }
    };

    const handleConfirmReset = async () => {
        if (currentUser) {
            setIsSaving(true);
            try {
                const newCode = await api.resetUserPasscode(currentUser.id);
                setRecoveryPasscode(newCode);
                setRecoveryCountdown(30);
                setIsRecoveryModalOpen(true);
                setIsResetModalOpen(false);
                
                // Still background fetch to be safe
                fetchUsers();
            } catch (error) {
                setToast({ message: 'Failed to reset passcode.', type: 'error' });
            } finally {
                setIsSaving(false);
            }
        }
    };

    const handleConfirmDelete = async () => {
        if (currentUser) {
            const userIdToDelete = currentUser.id;
            setIsSaving(true);
            try {
                await api.deleteUser(userIdToDelete);
                setToast({ message: `User "${currentUser.name}" has been permanently deleted.`, type: 'success' });
                setIsDeleteModalOpen(false);
                
                // If the user was selected in Employee filter, clear the filter immediately so the table doesn't show 0 results!
                if (activeFilters.employee === userIdToDelete) {
                    setActiveFilters(prev => ({ ...prev, employee: '' }));
                }
                if (pendingFilters.employee === userIdToDelete) {
                    setPendingFilters(prev => ({ ...prev, employee: '' }));
                }

                // Instant UI Update: Remove from local state
                setUsers(prevUsers => prevUsers.filter(u => u.id !== userIdToDelete));
                setDbUsers(prevUsers => prevUsers.filter(u => u.id !== userIdToDelete));
                
                // Background fetch to sync
                fetchUsers();
            } catch (error: any) {
                console.error('Delete error:', error); setToast({ message: 'Failed to delete user: ' + (error.message || 'Unknown error'), type: 'error' });
            } finally {
                setIsSaving(false);
            }
        }
    };

    const handleConfirmBlock = async () => {
        if (currentUser) {
            const targetStatus = !currentUser.isBlocked;
            setIsSaving(true);
            try {
                await api.blockUser(currentUser.id, targetStatus);
                setToast({ 
                    message: `User "${currentUser.name}" has been successfully ${targetStatus ? 'blocked' : 'unblocked'}.`, 
                    type: 'success' 
                });
                setIsBlockModalOpen(false);
                
                // Instant UI Update: Update isBlocked locally in state
                setUsers(prevUsers => 
                    prevUsers.map(u => u.id === currentUser.id ? { ...u, isBlocked: targetStatus } : u)
                );
                
                // Background fetch to sync
                fetchUsers();
            } catch (error) {
                setToast({ message: `Failed to ${targetStatus ? 'block' : 'unblock'} user.`, type: 'error' });
            } finally {
                setIsSaving(false);
            }
        }
    };

    const handleBulkBlockConfirm = async () => {
        setIsSaving(true);
        try {
            const results = await Promise.allSettled(
                selectedUserIds.map(id => api.blockUser(id, bulkBlockTargetState))
            );
            const successCount = results.filter(r => r.status === 'fulfilled').length;
            setToast({
                message: `Successfully ${bulkBlockTargetState ? 'blocked' : 'unblocked'} ${successCount} users.`,
                type: 'success'
            });
            setIsBulkBlockModalOpen(false);
            setUsers(prev => prev.map(u => selectedUserIds.includes(u.id) ? { ...u, isBlocked: bulkBlockTargetState } : u));
            fetchUsers();
        } catch (err: any) {
            console.error('Bulk block error:', err);
            setToast({ message: 'Failed to update block status.', type: 'error' });
        } finally {
            setIsSaving(false);
        }
    };

    const handleBulkDeleteConfirm = async () => {
        setIsSaving(true);
        try {
            const results = await Promise.allSettled(
                selectedUserIds.map(id => api.deleteUser(id))
            );
            const successCount = results.filter(r => r.status === 'fulfilled').length;
            setToast({
                message: `Permanently deleted ${successCount} users.`,
                type: 'success'
            });
            setIsBulkDeleteModalOpen(false);

            // If any deleted user was selected in Employee filter, clear the filter immediately!
            if (selectedUserIds.includes(activeFilters.employee)) {
                setActiveFilters(prev => ({ ...prev, employee: '' }));
            }
            if (selectedUserIds.includes(pendingFilters.employee)) {
                setPendingFilters(prev => ({ ...prev, employee: '' }));
            }

            setUsers(prev => prev.filter(u => !selectedUserIds.includes(u.id)));
            setDbUsers(prev => prev.filter(u => !selectedUserIds.includes(u.id)));
            setSelectedUserIds([]);
            fetchUsers();
        } catch (err: any) {
            console.error('Bulk delete error:', err);
            setToast({ message: 'Failed to delete users: ' + (err.message || 'Unknown error'), type: 'error' });
        } finally {
            setIsSaving(false);
        }
    };

    const handleApplyFilters = () => {
        setActiveFilters(pendingFilters);
    };

    const clearAllFilters = () => {
        const defaultFilters = {
            company: 'all',
            site: 'all',
            role: 'all',
            location: '',
            status: 'all',
            employee: ''
        };
        setPendingFilters(defaultFilters);
        setActiveFilters(defaultFilters);
    };

    const handleFilterChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value } = e.target;
        setPendingFilters(prev => {
            const next = { ...prev, [name]: value };
            
            // Strict downward reset propagation when selecting "All" options
            if (name === 'location' && value === '') {
                next.company = 'all';
                next.site = 'all';
                next.role = 'all';
                next.status = 'all';
                next.employee = '';
            } else if (name === 'company' && value === 'all') {
                next.site = 'all';
                next.role = 'all';
                next.status = 'all';
                next.employee = '';
            } else if (name === 'site' && value === 'all') {
                next.role = 'all';
                next.status = 'all';
                next.employee = '';
            } else if (name === 'role' && value === 'all') {
                next.status = 'all';
                next.employee = '';
            } else if (name === 'status' && value === 'all') {
                next.employee = '';
            } else if (name === 'company') {
                // Default fallback: reset site when company changes to a specific value
                next.site = 'all';
            }
            
            return next;
        });
    };

    const toggleUserSelection = (userId: string) => {
        setSelectedUserIds(prev => 
            prev.includes(userId) 
                ? prev.filter(id => id !== userId) 
                : [...prev, userId]
        );
    };

    const toggleAllSelection = () => {
        if (selectedUserIds.length === filteredUsers.length) {
            setSelectedUserIds([]);
        } else {
            setSelectedUserIds(filteredUsers.map(u => u.id));
        }
    };

    // Derive unique roles from the fetched global roles list
    const sortedRoles = useMemo(() => {
        return [...allRoles].sort((a, b) => 
            (a.displayName || a.id).localeCompare(b.displayName || b.id)
        );
    }, [allRoles]);

    const uniqueRoles = useMemo(() => {
        if (allRoles.length > 0) {
            return allRoles.map(r => r.displayName || r.id).sort();
        }
        // Fallback to current dbUsers if roles list is empty for some reason
        return Array.from(new Set(dbUsers.map(u => u.role).filter(Boolean))).sort();
    }, [allRoles, dbUsers]);

    // Cascading filter: Role options based on Location, Company, and Site
    const filteredRolesCascade = useMemo(() => {
        const matchingUsers = dbUsers.filter(u => {
            if (pendingFilters.location && resolveUserLocation(u, orgStructure).toLowerCase() !== pendingFilters.location.toLowerCase()) return false;
            if (pendingFilters.company !== 'all' && u.societyId !== pendingFilters.company) return false;
            if (pendingFilters.site !== 'all' && (!u.organizationId || !u.organizationId.split(',').map(s => s.trim()).includes(pendingFilters.site))) return false;
            return true;
        });
        const rolesInUse = new Set(matchingUsers.map(u => u.role).filter(Boolean));
        return sortedRoles.filter(role => rolesInUse.has(role.id));
    }, [dbUsers, sortedRoles, pendingFilters.location, pendingFilters.company, pendingFilters.site, orgStructure]);

    // Cascading filter: Status options based on Location, Company, Site, and Role
    const filteredStatusesCascade = useMemo(() => {
        const matchingUsers = dbUsers.filter(u => {
            if (pendingFilters.location && resolveUserLocation(u, orgStructure).toLowerCase() !== pendingFilters.location.toLowerCase()) return false;
            if (pendingFilters.company !== 'all' && u.societyId !== pendingFilters.company) return false;
            if (pendingFilters.site !== 'all' && (!u.organizationId || !u.organizationId.split(',').map(s => s.trim()).includes(pendingFilters.site))) return false;
            if (pendingFilters.role !== 'all' && u.roleId !== pendingFilters.role && u.role !== pendingFilters.role) return false;
            return true;
        });
        const statusesInUse = new Set<string>();
        matchingUsers.forEach(u => {
            if (u.status === 'left' || u.leftDate) statusesInUse.add('left');
            else if (u.isBlocked) statusesInUse.add('blocked');
            else if (u.role === 'unverified') statusesInUse.add('pending');
            else if (u.role === 'gate_only') statusesInUse.add('gate');
            else statusesInUse.add('active');
        });
        return {
            active: statusesInUse.has('active'),
            pending: statusesInUse.has('pending'),
            gate: statusesInUse.has('gate'),
            blocked: statusesInUse.has('blocked'),
            left: statusesInUse.has('left')
        };
    }, [dbUsers, pendingFilters.location, pendingFilters.company, pendingFilters.site, pendingFilters.role, orgStructure]);

    // Cascading filter: Employee options based on Location, Company, Site, Role, and Status
    const filteredEmployeesCascade = useMemo(() => {
        return dbUsers.filter(u => {
            if (pendingFilters.location && resolveUserLocation(u, orgStructure).toLowerCase() !== pendingFilters.location.toLowerCase()) return false;
            if (pendingFilters.company !== 'all' && u.societyId !== pendingFilters.company) return false;
            if (pendingFilters.site !== 'all' && (!u.organizationId || !u.organizationId.split(',').map(s => s.trim()).includes(pendingFilters.site))) return false;
            if (pendingFilters.role !== 'all' && u.roleId !== pendingFilters.role && u.role !== pendingFilters.role) return false;
            if (pendingFilters.status !== 'all') {
                if (pendingFilters.status === 'pending' && u.role !== 'unverified') return false;
                if (pendingFilters.status === 'gate' && u.role !== 'gate_only') return false;
                if (pendingFilters.status === 'active' && (u.role === 'unverified' || u.isBlocked)) return false;
                if (pendingFilters.status === 'blocked' && !u.isBlocked) return false;
            }
            return true;
        }).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    }, [dbUsers, pendingFilters.location, pendingFilters.company, pendingFilters.site, pendingFilters.role, pendingFilters.status, orgStructure]);

    // Auto-reset dependent cascading filters when a parent filter changes and makes the selection invalid
    useEffect(() => {
        setPendingFilters(prev => {
            let updated = false;
            const next = { ...prev };

            // 1. Validate Company
            if (next.company !== 'all') {
                const isValidCompany = filteredCompanies.some(c => c.id === next.company);
                if (!isValidCompany) {
                    next.company = 'all';
                    next.site = 'all';
                    next.role = 'all';
                    next.status = 'all';
                    next.employee = '';
                    updated = true;
                }
            }

            // 2. Validate Site
            if (next.site !== 'all') {
                const isValidSite = filteredSites.some(s => s.id === next.site);
                if (!isValidSite) {
                    next.site = 'all';
                    next.role = 'all';
                    next.status = 'all';
                    next.employee = '';
                    updated = true;
                }
            }

            // 3. Validate Role
            if (next.role !== 'all') {
                const isValidRole = filteredRolesCascade.some(r => r.id === next.role);
                if (!isValidRole) {
                    next.role = 'all';
                    next.status = 'all';
                    next.employee = '';
                    updated = true;
                }
            }

            // 4. Validate Status
            if (next.status !== 'all') {
                const isValidStatus = 
                    (next.status === 'active' && filteredStatusesCascade.active) ||
                    (next.status === 'pending' && filteredStatusesCascade.pending) ||
                    (next.status === 'gate' && filteredStatusesCascade.gate) ||
                    (next.status === 'blocked' && filteredStatusesCascade.blocked);
                if (!isValidStatus) {
                    next.status = 'all';
                    next.employee = '';
                    updated = true;
                }
            }

            // 5. Validate Employee
            if (next.employee !== '') {
                const isValidEmployee = filteredEmployeesCascade.some(e => e.id === next.employee);
                if (!isValidEmployee) {
                    next.employee = '';
                    updated = true;
                }
            }

            return updated ? next : prev;
        });
    }, [filteredCompanies, filteredSites, filteredRolesCascade, filteredStatusesCascade, filteredEmployeesCascade]);

    // Auto-clean activeFilters if the selected employee filter no longer exists in users dataset
    useEffect(() => {
        if (activeFilters.employee && dbUsers.length > 0) {
            const exists = dbUsers.some(u => u.id === activeFilters.employee);
            if (!exists) {
                setActiveFilters(prev => ({ ...prev, employee: '' }));
                setPendingFilters(prev => ({ ...prev, employee: '' }));
            }
        }
    }, [dbUsers, activeFilters.employee]);

    const filteredUsers = useMemo(() => {
        return users.filter(user => {
            // Hide kiosk service accounts from normal admin view unless searching/filtering
            if (user.role === 'kiosk' && !hasActiveFilters) return false;
            
            if (activeFilters.company !== 'all' && user.societyId !== activeFilters.company) return false;
            if (activeFilters.site !== 'all' && (!user.organizationId || !user.organizationId.split(',').map(s => s.trim()).includes(activeFilters.site))) return false;
            if (activeFilters.role !== 'all' && user.roleId !== activeFilters.role && user.role !== activeFilters.role) return false;
            if (activeFilters.location && resolveUserLocation(user, orgStructure).toLowerCase() !== activeFilters.location.toLowerCase()) return false;
            
            if (activeFilters.status !== 'all') {
                if (activeFilters.status === 'left') {
                    if (user.status !== 'left' && !user.leftDate) return false;
                } else if (activeFilters.status === 'pending') {
                    if (user.role !== 'unverified') return false;
                } else if (activeFilters.status === 'gate') {
                    if (user.role !== 'gate_only') return false;
                } else if (activeFilters.status === 'active') {
                    if (user.role === 'unverified' || user.isBlocked || user.status === 'left' || user.leftDate) return false;
                } else if (activeFilters.status === 'blocked') {
                    if (!user.isBlocked || user.status === 'left') return false;
                }
            }

            if (activeFilters.employee && user.id !== activeFilters.employee) return false;

            // Activity filter (client-side — uses already-loaded activityMap)
            if (activityFilter !== 'all') {
                const userActivity = activityMap[user.id];
                if (activityFilter === 'active' && userActivity !== 'active' && userActivity !== 'app_active') return false;
                if (activityFilter === 'inactive' && userActivity !== 'inactive') return false;
                if (activityFilter === 'app_inactive' && userActivity !== 'app_inactive') return false;
            }
            
            return true;
        }).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    }, [users, activeFilters, hasActiveFilters, orgStructure, activityFilter, activityMap]);

    if (isLoading) {
        return <LoadingScreen message="Loading page data..." />;
    }

    return (
        <div className="p-4 border-0 shadow-none lg:bg-card lg:p-6 lg:rounded-xl lg:shadow-card flex-1 flex flex-col">
            <MobileTopBar title="USER MANAGEMENT" parentPath="/mobile-home" />
            {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}

            <ApprovalModal
                isOpen={isApprovalModalOpen}
                onClose={() => setIsApprovalModalOpen(false)}
                onApprove={handleConfirmApproval}
                user={currentUser}
                isConfirming={isSaving}
            />

            <Modal
                isOpen={isDeleteModalOpen}
                onClose={() => setIsDeleteModalOpen(false)}
                onConfirm={handleConfirmDelete}
                title="Confirm Deletion"
                isConfirming={isSaving}
            >
                Are you sure you want to permanently delete <strong>{currentUser?.name}</strong>? This will remove their profile <em>and</em> revoke their login access. This action cannot be undone.
            </Modal>

            <Modal
                isOpen={isBlockModalOpen}
                onClose={() => setIsBlockModalOpen(false)}
                onConfirm={handleConfirmBlock}
                title={currentUser?.isBlocked ? "Confirm Unblock" : "Confirm Block"}
                isConfirming={isSaving}
                confirmButtonVariant={currentUser?.isBlocked ? "primary" : "danger"}
                confirmButtonText={currentUser?.isBlocked ? "Unblock User" : "Block User"}
            >
                {currentUser?.isBlocked ? (
                    <>Are you sure you want to unblock <strong>{currentUser?.name}</strong>? This will restore their login access.</>
                ) : (
                    <>Are you sure you want to block <strong>{currentUser?.name}</strong>? This will prevent them from signing in, but all of their user data and records will be kept.</>
                )}
            </Modal>

            <Modal
                isOpen={isResetModalOpen}
                onClose={() => setIsResetModalOpen(false)}
                onConfirm={handleConfirmReset}
                title="Reset Passcode"
                isConfirming={isSaving}
                confirmButtonText="Reset to Default"
                confirmButtonVariant="primary"
            >
                Are you sure you want to reset the passcode for "{currentUser?.name}"? It will be set back to the default system passcode.
            </Modal>

            <LocationAssignmentModal
                isOpen={isLocationModalOpen}
                onClose={() => setIsLocationModalOpen(false)}
                userId={currentUserForLocation?.id || ''}
                userName={currentUserForLocation?.name || ''}
            />

            <MarkAsLeftModal
                isOpen={isMarkAsLeftModalOpen}
                onClose={() => {
                    setIsMarkAsLeftModalOpen(false);
                    setUserForExit(null);
                }}
                user={userForExit}
                onConfirm={handleConfirmMarkAsLeft}
                isSaving={isSaving}
            />

            <Modal
                isOpen={isRecoveryModalOpen}
                onClose={() => setIsRecoveryModalOpen(false)}
                title="Passcode Recovery"
                footer={
                    <div className="flex justify-center w-full">
                        <Button
                            onClick={() => setIsRecoveryModalOpen(false)}
                            variant="primary"
                            className="!px-12"
                        >
                            Done
                        </Button>
                    </div>
                }
            >
                <div className="text-center py-4">
                    <p className="text-sm text-muted mb-4 uppercase tracking-widest font-bold">New Passcode Generated</p>
                    
                    <div className="relative group max-w-[200px] mx-auto">
                        <div className="text-4xl font-black text-primary tracking-[0.5em] pl-[0.5em] bg-primary/5 py-4 rounded-xl border-2 border-primary/20 animate-in zoom-in duration-300">
                            {recoveryPasscode}
                        </div>
                        <button 
                            onClick={() => {
                                safeCopyToClipboard(recoveryPasscode);
                                setIsCopied(true);
                                setTimeout(() => setIsCopied(false), 2000);
                            }}
                            className="absolute -top-2 -right-2 bg-white shadow-md border border-border p-2 rounded-lg hover:scale-110 active:scale-95 transition-all text-primary"
                            title="Copy to clipboard"
                        >
                            {isCopied ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
                        </button>
                    </div>

                    <div className="mt-8 space-y-3">
                        <div className="flex items-center justify-center gap-2 text-amber-600 bg-amber-50 py-2 px-4 rounded-full w-fit mx-auto border border-amber-100">
                            <Clock className="h-4 w-4 animate-pulse" />
                            <span className="text-sm font-bold">Expires in {recoveryCountdown}s</span>
                        </div>
                        <p className="text-[11px] text-muted italic">
                            For security, this code will be hidden once the timer reaches zero.
                        </p>
                    </div>
                </div>
            </Modal>

            <AdminPageHeader title="User Management">
                <div className="flex gap-2 items-center">
                    {selectedUserIds.length > 0 && (
                        <div className="flex items-center gap-2 mr-4 bg-emerald-500/10 px-3 py-1.5 rounded-lg border border-emerald-500/20">
                            <span className="text-xs font-bold text-emerald-600 uppercase tracking-wider">{selectedUserIds.length} Selected</span>
                            <Button 
                                size="sm"
                                className="!bg-emerald-600 !text-white !py-1 !px-3 !text-[11px] !rounded-md flex items-center gap-1 shadow-xs"
                                onClick={(e) => {
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    const menuWidth = 270;
                                    const menuHeight = 440;
                                    const x = Math.min(rect.left, window.innerWidth - menuWidth - 20);
                                    const y = Math.min(rect.bottom + 8, window.innerHeight - menuHeight - 20);
                                    setContextMenu({ x: Math.max(10, x), y: Math.max(10, y) });
                                }}
                            >
                                Selection Options ▾
                            </Button>
                        </div>
                    )}
                    <Button variant="outline" onClick={() => navigate('/admin/users/bulk-update-leaves')}>
                        <FileSpreadsheet className="h-4 w-4 mr-2" />
                        Bulk Update Leaves
                    </Button>
                    <Button onClick={handleAdd}><Plus className="mr-2 h-4 w-4" /> Add User</Button>
                </div>
            </AdminPageHeader>

            <div className="mb-6 bg-blue-50 border border-blue-200 text-blue-800 p-4 rounded-lg text-sm">
                <div className="flex items-start">
                    <Info className="h-5 w-5 mr-3 flex-shrink-0 mt-0.5" />
                    <div>
                        <h4 className="font-semibold">Adding New Users</h4>
                        <p className="mt-1">
                            Use the <strong>Add User</strong> button below to create a new user. Provide their name, email, role and a temporary password. The system will automatically provision their login, send them a verification email and create their profile.
                        </p>
                    </div>
                </div>
            </div>

            {/* Premium Filters Section - Matching Attendance Dashboard */}
            <div className="bg-transparent md:bg-white p-0 md:p-4 rounded-xl shadow-none md:shadow-sm border-none md:border md:border-gray-100 mb-6 flex flex-col gap-6">
                <div className="grid grid-cols-2 md:grid-cols-4 items-end gap-x-3 gap-y-3.5">
                    <div className="col-span-1">
                        <label className="block text-xs font-medium text-gray-500 md:text-gray-500 mb-1">Location</label>
                        <div className="relative">
                            <select
                                name="location"
                                className="w-full border border-[#1a3d2c] md:border-gray-200 rounded-lg pl-3 pr-10 py-2 text-sm bg-[#041b0f] md:bg-white text-white md:text-gray-900 focus:ring-2 focus:ring-emerald-500 outline-none appearance-none shadow-sm transition-all"
                                value={pendingFilters.location}
                                onChange={handleFilterChange}
                            >
                                <option value="">All Locations</option>
                                {allLocations.map(loc => (
                                    <option key={loc} value={loc}>{loc}</option>
                                ))}
                            </select>
                            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-gray-500">
                                <Filter className="h-3.5 w-3.5 opacity-50" />
                            </div>
                        </div>
                    </div>

                    <div className="col-span-1">
                        <label className="block text-xs font-medium text-gray-500 md:text-gray-500 mb-1">Company</label>
                        <div className="relative">
                            <select
                                name="company"
                                className="w-full border border-[#1a3d2c] md:border-gray-200 rounded-lg pl-3 pr-10 py-2 text-sm bg-[#041b0f] md:bg-white text-white md:text-gray-900 focus:ring-2 focus:ring-emerald-500 outline-none appearance-none shadow-sm transition-all"
                                value={pendingFilters.company}
                                onChange={handleFilterChange}
                            >
                                <option value="all">All Companies</option>
                                {filteredCompanies.map(org => (
                                    <option key={org.id} value={org.id}>{org.name}</option>
                                ))}
                            </select>
                            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-gray-500">
                                <Filter className="h-3.5 w-3.5 opacity-50" />
                            </div>
                        </div>
                    </div>

                    <div className="col-span-1">
                        <label className="block text-xs font-medium text-gray-500 md:text-gray-500 mb-1">Site</label>
                        <div className="relative">
                            <select
                                name="site"
                                className="w-full border border-[#1a3d2c] md:border-gray-200 rounded-lg pl-3 pr-10 py-2 text-sm bg-[#041b0f] md:bg-white text-white md:text-gray-900 focus:ring-2 focus:ring-emerald-500 outline-none appearance-none shadow-sm transition-all"
                                value={pendingFilters.site}
                                onChange={handleFilterChange}
                            >
                                <option value="all">All Sites</option>
                                {filteredSites.map(soc => (
                                    <option key={soc.id} value={soc.id}>{soc.name}</option>
                                ))}
                            </select>
                            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-gray-500">
                                <Filter className="h-3.5 w-3.5 opacity-50" />
                            </div>
                        </div>
                    </div>

                    <div className="col-span-1">
                        <label className="block text-xs font-medium text-gray-500 md:text-gray-500 mb-1">Role</label>
                        <div className="relative">
                            <select
                                name="role"
                                className="w-full border border-[#1a3d2c] md:border-gray-200 rounded-lg pl-3 pr-10 py-2 text-sm bg-[#041b0f] md:bg-white text-white md:text-gray-900 focus:ring-2 focus:ring-emerald-500 outline-none appearance-none shadow-sm transition-all"
                                value={pendingFilters.role}
                                onChange={handleFilterChange}
                            >
                                <option value="all">All Roles</option>
                                {filteredRolesCascade.map(role => (
                                    <option key={role.id} value={role.id}>{role.displayName || role.id}</option>
                                ))}
                            </select>
                            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-gray-500">
                                <Filter className="h-3.5 w-3.5 opacity-50" />
                            </div>
                        </div>
                    </div>

                    <div className="col-span-1">
                        <label className="block text-xs font-medium text-gray-500 md:text-gray-500 mb-1">Approval Status</label>
                        <div className="relative">
                            <select
                                name="status"
                                className="w-full border border-[#1a3d2c] md:border-gray-200 rounded-lg pl-3 pr-10 py-2 text-sm bg-[#041b0f] md:bg-white text-white md:text-gray-900 focus:ring-2 focus:ring-emerald-500 outline-none appearance-none shadow-sm transition-all"
                                value={pendingFilters.status}
                                onChange={handleFilterChange}
                            >
                                <option value="all">All Status</option>
                                {filteredStatusesCascade.active && <option value="active">Active</option>}
                                {filteredStatusesCascade.pending && <option value="pending">Pending Approval</option>}
                                {filteredStatusesCascade.gate && <option value="gate">Gate Only</option>}
                                {filteredStatusesCascade.blocked && <option value="blocked">Blocked</option>}
                                <option value="left">Left / Relieved</option>
                            </select>
                            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-gray-500">
                                <Filter className="h-3.5 w-3.5 opacity-50" />
                            </div>
                        </div>
                    </div>

                    <div className="col-span-2 md:col-span-1">
                        <label className="block text-xs font-medium text-gray-500 md:text-gray-500 mb-1">Employee</label>
                        <div className="relative">
                            <select
                                name="employee"
                                className="w-full border border-[#1a3d2c] md:border-gray-200 rounded-lg pl-3 pr-10 py-2 text-sm bg-[#041b0f] md:bg-white text-white md:text-gray-900 focus:ring-2 focus:ring-emerald-500 outline-none appearance-none shadow-sm transition-all"
                                value={pendingFilters.employee}
                                onChange={handleFilterChange}
                            >
                                <option value="">All Employees</option>
                                {filteredEmployeesCascade.map(u => (
                                    <option key={u.id} value={u.id}>{u.name} ({u.email})</option>
                                ))}
                            </select>
                            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-gray-500">
                                <Filter className="h-3.5 w-3.5 opacity-50" />
                            </div>
                        </div>
                    </div>

                    {/* Activity Status Filter — client-side, instant, no Apply needed */}
                    <div className="col-span-1">
                        <label className="block text-xs font-medium text-gray-500 md:text-gray-500 mb-1">Activity</label>
                        <div className="relative">
                            <select
                                className="w-full border border-[#1a3d2c] md:border-gray-200 rounded-lg pl-3 pr-10 py-2 text-sm bg-[#041b0f] md:bg-white text-white md:text-gray-900 focus:ring-2 focus:ring-emerald-500 outline-none appearance-none shadow-sm transition-all"
                                value={activityFilter}
                                onChange={e => setActivityFilter(e.target.value as 'all' | 'active' | 'inactive' | 'app_inactive')}
                            >
                                <option value="all">All Activity</option>
                                <option value="active">🟢 Active (14d)</option>
                                <option value="inactive">🔴 Inactive — no punch (14d+)</option>
                                <option value="app_inactive">⚪ Leadership/office — no app login (14d+)</option>
                            </select>
                            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-gray-500">
                                <Filter className="h-3.5 w-3.5 opacity-50" />
                            </div>
                        </div>
                    </div>

                    <div className="col-span-2 md:col-span-1">
                        <button
                            onClick={handleApplyFilters}
                            className={`w-full text-white shadow-sm flex items-center justify-center gap-2 py-2.5 md:py-0 md:h-[38px] px-4 rounded-xl md:rounded-lg font-bold text-sm transition-all duration-300 border border-transparent cursor-pointer ${
                                isFiltersDirty 
                                    ? "bg-rose-600 hover:bg-rose-700 animate-pulse" 
                                    : "bg-emerald-600 hover:bg-emerald-700"
                            }`}
                        >
                            <Filter className="w-4 h-4" />
                            Apply
                        </button>
                    </div>
                </div>
            </div>

            {/* Content Area */}
            {isLoading && users.length === 0 ? (
                <div className="w-full">
                    {/* Desktop Skeleton */}
                    <div className="hidden lg:block bg-card rounded-2xl border border-border overflow-hidden">
                        <table className="min-w-full border-collapse text-sm table-fixed">
                            <tbody className="divide-y divide-border">
                                <TableSkeleton rows={5} cols={6} />
                            </tbody>
                        </table>
                    </div>
                    {/* Mobile/Tablet Skeleton */}
                    <div className="lg:hidden grid grid-cols-1 md:grid-cols-2 gap-4">
                       {[1, 2, 3, 4].map(i => (
                           <div key={i} className="bg-card p-4 rounded-xl border border-border h-40 animate-pulse"></div>
                       ))}
                    </div>
                </div>
            ) : (
                <>
                    {/* Mobile/Tablet View - Cards Grid */}
                    <div className="lg:hidden">
                        {/* Mobile view now uses the same top filters, so we can remove these local ones */}


                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            {filteredUsers.map((user) => (
                                <UserCard 
                                    key={user.id} 
                                    user={user} 
                                    isSelected={selectedUserIds.includes(user.id)}
                                    onSelect={toggleUserSelection}
                                    orgStructure={orgStructure}
                                    handleApprove={handleApprove}
                                    handleEdit={handleEdit}
                                    handleManageLocations={handleManageLocations}
                                    handleResetPasscode={handleResetPasscode}
                                    handleDelete={handleDelete}
                                    handleToggleBlock={handleToggleBlock}
                                    handleImpersonate={handleImpersonate}
                                    handleMarkAsLeft={handleMarkAsLeft}
                                    activityStatus={activityMap[user.id]}
                                />
                            ))}
                            {filteredUsers.length === 0 && (
                                <div className="col-span-full text-center py-8 text-muted">
                                    No users found{hasActiveFilters ? ' matching the current filters' : ''}.
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Desktop View - Table */}
                <div className="hidden lg:block overflow-x-auto border border-border rounded-lg bg-page shadow-sm relative">
                        {/* Subtle loading indicator that doesn't block interactions */}
                        {isLoading && (
                            <div className="absolute top-0 right-0 p-1">
                                <span className="animate-pulse text-[11px] font-bold text-primary bg-primary/10 px-2 py-0.5 rounded">AUTO-REFRESHING...</span>
                            </div>
                        )}
                        <table className="w-full border-collapse text-sm table-fixed">
                            <thead className="bg-muted/10 text-primary-text">
                                <tr>
                                    <th scope="col" className="px-2.5 py-3 text-left w-[3.5%] border-b border-border">
                                        <button 
                                            onClick={toggleAllSelection}
                                            className={`transition-colors ${selectedUserIds.length === filteredUsers.length && filteredUsers.length > 0 ? 'text-emerald-500' : 'text-slate-500 hover:text-slate-600'}`}
                                            title="Select All Visible"
                                        >
                                            {selectedUserIds.length === filteredUsers.length && filteredUsers.length > 0 ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
                                        </button>
                                    </th>
                                    <th scope="col" className="px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider w-[28.5%] border-b border-border">User</th>
                                    <th scope="col" className="px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider w-[15%] border-b border-border">Role</th>
                                    <th scope="col" className="px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider w-[17%] border-b border-border">Company</th>
                                    <th scope="col" className="px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider w-[11%] border-b border-border">Location</th>
                                    <th scope="col" className="px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider w-[9%] border-b border-border">Biometric</th>
                                    <th scope="col" className="px-2.5 py-3 text-right text-[11px] font-semibold uppercase tracking-wider w-[16%] border-b border-border">
                                        <div className="flex items-center gap-1.5 justify-end">
                                            Actions
                                            {hasActiveFilters && (
                                                <button onClick={clearAllFilters} className="text-red-500 hover:text-red-700 transition-colors" title="Clear all filters">
                                                    <FilterX className="h-3.5 w-3.5" />
                                                </button>
                                            )}
                                        </div>
                                    </th>
                                </tr>
                            </thead>
                            <tbody 
                                className="divide-y divide-border md:bg-card md:divide-y-0"
                                onContextMenu={handleContextMenu}
                            >
                                {filteredUsers.map((user) => {
                                    let inactivityTier: '90d' | '30d' | null = null;
                                    const roleLower = (user.role || '').toLowerCase();
                                    const isExempt = ['kiosk', 'client_panel', 'gate_only', 'unverified', 'director', 'admin', 'super_admin', 'developer'].includes(roleLower) || roleLower.includes('director');
                                    if (isPunchMapLoaded && !isExempt && user.status !== 'left' && !user.leftDate && !user.isBlocked) {
                                        const lastTs = lastPunch90dMap[user.id];
                                        const createdRef = (user as any).joiningDate || (user as any).createdAt;
                                        const createdMs = createdRef ? new Date(createdRef).getTime() : 0;
                                        const ageDays = createdMs ? (Date.now() - createdMs) / (1000 * 60 * 60 * 24) : 999;
                                        if (!lastTs) {
                                            if (ageDays > 90) inactivityTier = '90d';
                                            else if (ageDays > 30) inactivityTier = '30d';
                                        } else {
                                            const punchAgeDays = (Date.now() - new Date(lastTs).getTime()) / (1000 * 60 * 60 * 24);
                                            if (punchAgeDays > 30) inactivityTier = '30d';
                                        }
                                    }
                                    return (
                                    <UserRow 
                                        key={user.id} 
                                        user={user} 
                                        isSelected={selectedUserIds.includes(user.id)}
                                        onSelect={toggleUserSelection}
                                        orgStructure={orgStructure}
                                        handleApprove={handleApprove}
                                        handleEdit={handleEdit}
                                        handleManageLocations={handleManageLocations}
                                        handleResetPasscode={handleResetPasscode}
                                        handleDelete={handleDelete}
                                        handleToggleBlock={handleToggleBlock}
                                        handleImpersonate={handleImpersonate}
                                        handleMarkAsLeft={handleMarkAsLeft}
                                        activityStatus={activityMap[user.id]}
                                        inactivityTier={inactivityTier}
                                    />
                                    );
                                })}
                                {filteredUsers.length === 0 && (
                                    <tr>
                                        <td colSpan={8} className="p-8 text-center text-muted">
                                            <div className="flex flex-col items-center justify-center py-8 gap-3">
                                                <Users className="w-10 h-10 text-gray-300 stroke-[1.5]" />
                                                <p className="font-medium text-gray-600 dark:text-gray-300">
                                                    No users found{hasActiveFilters ? ' matching the current filters' : ''}.
                                                </p>
                                                {hasActiveFilters && (
                                                    <button 
                                                        onClick={clearAllFilters}
                                                        className="mt-2 text-xs font-semibold text-emerald-600 hover:text-emerald-700 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-400 px-3.5 py-2 rounded-lg transition-colors inline-flex items-center gap-1.5 shadow-sm"
                                                    >
                                                        <FilterX className="w-3.5 h-3.5" />
                                                        Clear all filters
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </>
            )}

            {!hasActiveFilters && (
                <Pagination 
                    currentPage={currentPage}
                    totalItems={totalUsers}
                    pageSize={pageSize}
                    onPageChange={setCurrentPage}
                    onPageSizeChange={setPageSize}
                    className="mt-6"
                />
            )}
            {hasActiveFilters && filteredUsers.length > 0 && (
                <div className="mt-4 text-sm text-muted text-center">
                    Showing {filteredUsers.length} of {users.length} total users
                </div>
            )}
            {/* Bulk Modals */}
            <BulkUserUpdateModal
                isOpen={isBulkUpdateOpen}
                onClose={() => setIsBulkUpdateOpen(false)}
                selectedUsers={selectedUsers}
                onSuccess={() => {
                    fetchUsers();
                    setSelectedUserIds([]);
                }}
            />

            <BulkRoleUpdateModal 
                isOpen={isBulkRoleUpdateOpen}
                onClose={() => setIsBulkRoleUpdateOpen(false)}
                selectedUsers={selectedUsers}
                onSuccess={() => {
                    fetchUsers();
                    setSelectedUserIds([]);
                }}
            />

            <BulkLocationAssignmentModal
                isOpen={isBulkLocationModalOpen}
                onClose={() => setIsBulkLocationModalOpen(false)}
                selectedUsers={selectedUsers}
                onSuccess={() => {
                    fetchUsers();
                    setSelectedUserIds([]);
                }}
            />

            <BulkPasscodeResetModal
                isOpen={isBulkResetModalOpen}
                onClose={() => setIsBulkResetModalOpen(false)}
                selectedUsers={selectedUsers}
                onSuccess={() => {
                    fetchUsers();
                }}
            />

            <BulkApprovalModal
                isOpen={isBulkApprovalModalOpen}
                onClose={() => setIsBulkApprovalModalOpen(false)}
                selectedUsers={selectedUsers}
                onSuccess={() => {
                    fetchUsers();
                    setSelectedUserIds([]);
                }}
            />

            <BulkMarkAsLeftModal
                isOpen={isBulkMarkAsLeftModalOpen}
                onClose={() => setIsBulkMarkAsLeftModalOpen(false)}
                selectedUsers={selectedUsers}
                onSuccess={() => {
                    fetchUsers();
                    setSelectedUserIds([]);
                }}
            />

            <Modal
                isOpen={isBulkBlockModalOpen}
                onClose={() => setIsBulkBlockModalOpen(false)}
                onConfirm={handleBulkBlockConfirm}
                title={bulkBlockTargetState ? `Confirm Bulk Block (${selectedUserIds.length} Users)` : `Confirm Bulk Unblock (${selectedUserIds.length} Users)`}
                isConfirming={isSaving}
                confirmButtonVariant={bulkBlockTargetState ? "danger" : "primary"}
                confirmButtonText={bulkBlockTargetState ? `Block ${selectedUserIds.length} Users` : `Unblock ${selectedUserIds.length} Users`}
            >
                {bulkBlockTargetState ? (
                    <p className="text-xs text-slate-600">
                        Are you sure you want to block all <strong>{selectedUserIds.length}</strong> selected users? This will immediately prevent them from logging in, but all historical attendance and company records will be preserved.
                    </p>
                ) : (
                    <p className="text-xs text-slate-600">
                        Are you sure you want to unblock all <strong>{selectedUserIds.length}</strong> selected users? This will restore their system login access.
                    </p>
                )}
            </Modal>

            <Modal
                isOpen={isBulkDeleteModalOpen}
                onClose={() => setIsBulkDeleteModalOpen(false)}
                onConfirm={handleBulkDeleteConfirm}
                title={`Confirm Permanent Deletion (${selectedUserIds.length} Users)`}
                isConfirming={isSaving}
                confirmButtonVariant="danger"
                confirmButtonText={`Permanently Delete ${selectedUserIds.length} Users`}
            >
                <div className="space-y-3 py-1">
                    <p className="text-xs text-slate-600">
                        ⚠️ Are you sure you want to permanently delete all <strong>{selectedUserIds.length}</strong> selected employees? This will remove their accounts, login credentials, and personal data.
                    </p>
                    <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800">
                        <strong>Warning:</strong> This action cannot be undone. Please ensure you have backed up any necessary reports before proceeding.
                    </div>
                </div>
            </Modal>

            {/* Selection Options (Small Red Box) Context Menu */}
            {contextMenu && (
                <div 
                    className="fixed z-[9999] bg-white border border-slate-200 shadow-2xl rounded-2xl py-2 min-w-[260px] animate-in zoom-in-95 duration-100 ring-1 ring-black/10 backdrop-blur-md"
                    style={{ top: contextMenu.y, left: contextMenu.x }}
                    onClick={(e) => e.stopPropagation()}
                >
                    <div className="px-4 py-2 border-b border-slate-100 flex items-center justify-between">
                        <span className="text-[11px] font-extrabold text-slate-500 uppercase tracking-widest">
                            Selection Options ({selectedUserIds.length})
                        </span>
                        <button
                            onClick={() => setContextMenu(null)}
                            className="text-slate-500 hover:text-slate-600 p-0.5 rounded transition-colors"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>

                    <div className="py-1">
                        {/* 1. Bulk Update Organization */}
                        <button 
                            onClick={() => {
                                setIsBulkUpdateOpen(true);
                                setContextMenu(null);
                            }}
                            className="w-full flex items-center gap-3 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-700 transition-colors text-left"
                        >
                            <CheckSquare className="h-4 w-4 text-emerald-600 flex-shrink-0" />
                            <span>Bulk Update (Organization)</span>
                        </button>

                        {/* 2. Update Role */}
                        <button 
                            onClick={() => {
                                setIsBulkRoleUpdateOpen(true);
                                setContextMenu(null);
                            }}
                            className="w-full flex items-center gap-3 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 transition-colors text-left"
                        >
                            <ShieldCheck className="h-4 w-4 text-indigo-500 flex-shrink-0" />
                            <span>Update Role</span>
                        </button>

                        <div className="my-1 border-t border-slate-100" />

                        {/* 3. Assign Location / Site (MapPin - big red box item) */}
                        <button 
                            onClick={() => {
                                setIsBulkLocationModalOpen(true);
                                setContextMenu(null);
                            }}
                            className="w-full flex items-center gap-3 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-700 transition-colors text-left"
                        >
                            <MapPin className="h-4 w-4 text-emerald-500 flex-shrink-0" />
                            <span>Assign Location / Site</span>
                        </button>

                        {/* 4. Reset Passcodes (RotateCw - big red box item) */}
                        <button 
                            onClick={() => {
                                setIsBulkResetModalOpen(true);
                                setContextMenu(null);
                            }}
                            className="w-full flex items-center gap-3 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-amber-50 hover:text-amber-700 transition-colors text-left"
                        >
                            <RotateCw className="h-4 w-4 text-amber-500 flex-shrink-0" />
                            <span>Reset Passcodes</span>
                        </button>

                        {/* 5. Approve Selected (UserCheck - big red box item) */}
                        <button 
                            onClick={() => {
                                setIsBulkApprovalModalOpen(true);
                                setContextMenu(null);
                            }}
                            className="w-full flex items-center gap-3 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-700 transition-colors text-left"
                        >
                            <UserCheck className="h-4 w-4 text-emerald-600 flex-shrink-0" />
                            <span>Approve Selected Users</span>
                        </button>

                        {/* 6. Mark as Left / Relieved (UserMinus - big red box item) */}
                        <button 
                            onClick={() => {
                                setIsBulkMarkAsLeftModalOpen(true);
                                setContextMenu(null);
                            }}
                            className="w-full flex items-center gap-3 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-amber-50 hover:text-amber-700 transition-colors text-left"
                        >
                            <UserMinus className="h-4 w-4 text-amber-600 flex-shrink-0" />
                            <span>Mark as Left / Relieved</span>
                        </button>

                        <div className="my-1 border-t border-slate-100" />

                        {/* 7. Block Selected (Ban - big red box item) */}
                        <button 
                            onClick={() => {
                                setBulkBlockTargetState(true);
                                setIsBulkBlockModalOpen(true);
                                setContextMenu(null);
                            }}
                            className="w-full flex items-center gap-3 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-red-50 hover:text-red-700 transition-colors text-left"
                        >
                            <Ban className="h-4 w-4 text-red-500 flex-shrink-0" />
                            <span>Block Selected</span>
                        </button>

                        {/* 8. Unblock Selected */}
                        <button 
                            onClick={() => {
                                setBulkBlockTargetState(false);
                                setIsBulkBlockModalOpen(true);
                                setContextMenu(null);
                            }}
                            className="w-full flex items-center gap-3 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors text-left"
                        >
                            <Ban className="h-4 w-4 text-slate-500 flex-shrink-0" />
                            <span>Unblock Selected</span>
                        </button>

                        {/* 9. Delete Selected (Trash2 - big red box item) */}
                        <button 
                            onClick={() => {
                                setIsBulkDeleteModalOpen(true);
                                setContextMenu(null);
                            }}
                            className="w-full flex items-center gap-3 px-4 py-2 text-xs font-semibold text-red-600 hover:bg-red-50 transition-colors text-left"
                        >
                            <Trash2 className="h-4 w-4 text-red-600 flex-shrink-0" />
                            <span>Delete Selected</span>
                        </button>
                    </div>

                    <div className="my-1 border-t border-slate-100" />
                    <button 
                        onClick={() => {
                            setSelectedUserIds([]);
                            setContextMenu(null);
                        }}
                        className="w-full flex items-center gap-3 px-4 py-2 text-xs font-medium text-slate-500 hover:bg-slate-50 transition-colors text-left"
                    >
                        <X className="h-4 w-4 text-slate-500 flex-shrink-0" />
                        <span>Clear Selection</span>
                    </button>
                </div>
            )}
            {/* ── Impersonation Confirmation Modal ── */}
            {isImpersonateModalOpen && impersonateTarget && (
                <div ref={impersonateDialogRef} className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
                    <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-md p-6 flex flex-col gap-5 border border-slate-200 dark:border-slate-700">
                        {/* Header */}
                        <div className="flex items-start gap-3">
                            <div className="p-2.5 rounded-xl bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 flex-shrink-0">
                                <LogIn className="h-5 w-5" />
                            </div>
                            <div>
                                <h2 className="font-black text-slate-900 dark:text-white text-base">Login As User</h2>
                                <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                                    You will view the app as <strong className="text-slate-700 dark:text-slate-200">{impersonateTarget.name}</strong>. This session will be fully audit-logged.
                                </p>
                            </div>
                        </div>

                        {/* Warning badge */}
                        <div className="flex items-center gap-2 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 rounded-xl px-3 py-2.5">
                            <span className="text-amber-600 text-lg">⚠️</span>
                            <p className="text-xs text-amber-800 dark:text-amber-300 font-medium">
                                All support actions will be recorded under <strong>{adminUser?.name}</strong>'s admin account.
                            </p>
                        </div>

                        {/* Reason input */}
                        <div className="flex flex-col gap-1.5">
                            <label className="text-xs font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider">
                                Reason for Impersonation <span className="text-red-500">*</span>
                            </label>
                            <textarea
                                rows={3}
                                value={impersonateReason}
                                onChange={e => setImpersonateReason(e.target.value)}
                                placeholder="e.g. User reported leave balance mismatch. Investigating on their behalf."
                                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-800 dark:text-slate-200 px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
                            />
                        </div>

                        {/* Actions */}
                        <div className="flex items-center gap-3 pt-1">
                            <button
                                onClick={() => setIsImpersonateModalOpen(false)}
                                className="flex-1 py-2.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 transition-all"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleConfirmImpersonation}
                                disabled={isStartingImpersonation || !impersonateReason.trim()}
                                className="flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-bold transition-all flex items-center justify-center gap-2"
                            >
                                {isStartingImpersonation ? (
                                    <><span className="animate-spin border-2 border-white border-t-transparent rounded-full w-4 h-4" />Starting...</>
                                ) : (
                                    <><LogIn className="h-4 w-4" />Login As {impersonateTarget.name.split(' ')[0]}</>
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default UserManagement;
