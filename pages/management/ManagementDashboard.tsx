import React, { useState, useEffect, useMemo, useRef } from 'react';
import { format } from 'date-fns';
import { useAuthStore } from '../../store/authStore';
import LoadingScreen from '../../components/ui/LoadingScreen';
import Toast from '../../components/ui/Toast';
import { ProfilePlaceholder } from '../../components/ui/ProfilePlaceholder';

// Shared dashboard components
import { useRoleSiteAccess } from '../../hooks/useRoleSiteAccess';
import { useDashboardData } from '../../hooks/useDashboardData';
import DashboardHeader from '../../components/dashboard/DashboardHeader';
import DashboardKpiCards, { type KpiCardKey } from '../../components/dashboard/DashboardKpiCards';
import AttendanceTrendChart from '../../components/dashboard/AttendanceTrendChart';
import DesignationBreakdownChart from '../../components/dashboard/DesignationBreakdownChart';
import BillingSummaryPanel from '../../components/dashboard/BillingSummaryPanel';
import PendingLeavesPanel from '../../components/dashboard/PendingLeavesPanel';
import { BarChart3, Building, Search, MapPin, CheckCircle, XCircle, Compass, Zap, LayoutDashboard, X } from 'lucide-react';
import MobileTopBar from '../../components/navigation/MobileTopBar';
import EnterpriseProductivityDashboard from '../../components/dashboard/EnterpriseProductivityDashboard';

const formatRoleName = (role: string) => {
    if (!role) return 'N/A';
    if (role.toLowerCase() === 'hr') return 'HR';
    if (role.toLowerCase() === 'hr_ops') return 'HR Ops';
    return role.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
};

const ManagementDashboard: React.FC = () => {
    const { user } = useAuthStore();
    const [masterView, setMasterView] = useState<'productivity' | 'ho_locator'>('productivity');

    // ── Role-Based Site Access ──────────────────────────────────────────
    const { allowedSites, isLoading: sitesLoading } = useRoleSiteAccess();

    // Lock selectedSiteId to 'all' to show all head offices
    const selectedSiteId = 'all';

    // ── Office Location State ───────────────────────────────────────────
    const [officeLocation, setOfficeLocation] = useState<'all' | 'Hyderabad' | 'Bangalore'>('all');

    // ── Dashboard Data (scoped to head office staff and selected location) ────
    const dashboard = useDashboardData(allowedSites, selectedSiteId, { 
        isOfficeOnly: true,
        officeLocation 
    });

    const activeSiteName = useMemo(() => {
        if (officeLocation === 'all') return 'All Head Offices';
        return `${officeLocation} Head Office`;
    }, [officeLocation]);

    // ── Staff Location Lookup State ─────────────────────────────────────
    const [searchTerm, setSearchTerm] = useState('');
    const [statusFilter, setStatusFilter] = useState<'all' | 'present' | 'absent'>('all');
    const [showInactive90d, setShowInactive90d] = useState(false);
    const locatorRef = useRef<HTMLDivElement>(null);

    const todayStr = useMemo(() => format(new Date(), 'yyyy-MM-dd'), []);

    // Process staff users and compute their today's location and active status
    const staffWithLocations = useMemo(() => {
        const formatEventTime = (ts?: string) => {
            if (!ts) return 'N/A';
            const d = new Date(ts);
            if (isNaN(d.getTime())) return 'N/A';
            return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        };

        return dashboard.siteUsers.map((u: any) => {
            const allUserEvents = (dashboard.attendanceEvents || [])
                .filter((e: any) => e.userId === u.id)
                .sort((a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

            // Match todayMetrics date logic (yyyy-MM-dd)
            const todayEvents = allUserEvents.filter((e: any) => (e.timestamp ? e.timestamp.substring(0, 10) : '') === todayStr);

            const todayCheckIns = todayEvents
                .filter((e: any) => e.type === 'punch-in' || e.type === 'site-in' || (e.type?.toLowerCase().includes('in') && !e.type?.toLowerCase().includes('out')))
                .sort((a: any, b: any) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

            const todayCheckOuts = todayEvents
                .filter((e: any) => e.type === 'punch-out' || e.type === 'site-out' || e.type?.toLowerCase().includes('out'))
                .sort((a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

            const firstInToday = todayCheckIns[0];
            const lastOutToday = todayCheckOuts[0];
            const latestTodayEvent = todayEvents[0];
            const latestAnyEvent = allUserEvents[0];

            const isPresentToday = Boolean(firstInToday);
            const isCurrentlyCheckedIn = Boolean(
                latestTodayEvent &&
                !latestTodayEvent.type?.toLowerCase().includes('out') &&
                (latestTodayEvent.type === 'punch-in' || latestTodayEvent.type === 'site-in' || latestTodayEvent.type?.toLowerCase().includes('in') || latestTodayEvent.type?.toLowerCase().includes('punch'))
            );

            const location =
                latestTodayEvent?.locationName ||
                latestTodayEvent?.location_name ||
                firstInToday?.locationName ||
                firstInToday?.location_name ||
                (latestAnyEvent?.locationName || latestAnyEvent?.location_name ? `Last: ${latestAnyEvent.locationName || latestAnyEvent.location_name}` : 'No Punch Recorded');

            let time = 'N/A';
            if (firstInToday?.timestamp) {
                const inTime = formatEventTime(firstInToday.timestamp);
                if (lastOutToday?.timestamp && new Date(lastOutToday.timestamp).getTime() > new Date(firstInToday.timestamp).getTime()) {
                    time = `${inTime} – ${formatEventTime(lastOutToday.timestamp)}`;
                } else {
                    time = inTime;
                }
            } else if (latestTodayEvent?.timestamp) {
                time = formatEventTime(latestTodayEvent.timestamp);
            } else if (latestAnyEvent?.timestamp) {
                const d = new Date(latestAnyEvent.timestamp);
                if (!isNaN(d.getTime())) {
                    time = `${format(d, 'dd MMM')}, ${formatEventTime(latestAnyEvent.timestamp)}`;
                }
            }

            const status = isPresentToday ? 'present' : 'absent';

            return {
                ...u,
                location,
                time,
                status,
                isCurrentlyCheckedIn,
                latestEvent: latestTodayEvent || latestAnyEvent
            };
        });
    }, [dashboard.siteUsers, dashboard.attendanceEvents, todayStr]);

    const filteredStaff = useMemo(() => {
        return staffWithLocations
            .filter(staff => {
                const matchesSearch =
                    (staff.name || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
                    (staff.role || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
                    (staff.email || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
                    (staff.location || '').toLowerCase().includes(searchTerm.toLowerCase());

                const matchesStatus =
                    statusFilter === 'all' ||
                    staff.status === statusFilter;

                return matchesSearch && matchesStatus;
            })
            .sort((a, b) => {
                if (a.status !== b.status) return a.status === 'present' ? -1 : 1;
                return (a.name || '').localeCompare(b.name || '');
            });
    }, [staffWithLocations, searchTerm, statusFilter]);

    const presentStaffCount = useMemo(() => staffWithLocations.filter(s => s.status === 'present').length, [staffWithLocations]);
    const absentStaffCount = useMemo(() => staffWithLocations.length - presentStaffCount, [staffWithLocations, presentStaffCount]);

    // ── Loading State (only block when viewing classic HO locator) ─────
    if (masterView === 'ho_locator' && (sitesLoading || (dashboard.isLoading && !selectedSiteId))) {
        return <LoadingScreen message="Loading management dashboard..." />;
    }

    return (
        <div className="p-4 md:p-6 bg-slate-50 min-h-screen space-y-6">
      <MobileTopBar title="MANAGEMENT DASHBOARD" parentPath="/mobile-home" />
            {dashboard.toast && (
                <Toast
                    message={dashboard.toast.message}
                    type={dashboard.toast.type === 'error' ? 'error' : 'success'}
                    onDismiss={() => dashboard.setToast(null)}
                />
            )}

            {/* ── Top Level Master View Mode Switcher ──────────────── */}
            <div className="flex flex-wrap items-center gap-2 bg-white p-1.5 rounded-2xl border border-slate-200 shadow-2xs w-full sm:w-fit">
                <button
                    onClick={() => setMasterView('productivity')}
                    className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
                        masterView === 'productivity'
                            ? 'bg-[#006B3F] text-white shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                >
                    <LayoutDashboard className="w-4 h-4" />
                    <span>Enterprise FMS Command Center</span>
                    <span className={`text-[11px] px-1.5 py-0.5 rounded-full font-extrabold ${
                        masterView === 'productivity' ? 'bg-emerald-800 text-emerald-100' : 'bg-emerald-100 text-emerald-800'
                    }`}>
                        50-Point Standard
                    </span>
                </button>
                <button
                    onClick={() => setMasterView('ho_locator')}
                    className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
                        masterView === 'ho_locator'
                            ? 'bg-[#006B3F] text-white shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                >
                    <Compass className="w-4 h-4" />
                    <span>Head Office Staff Locator</span>
                </button>
            </div>

            {masterView === 'productivity' ? (
                <EnterpriseProductivityDashboard />
            ) : (
                <>
            {/* ── Dashboard Header ─────────────────────────────────────── */}
            <DashboardHeader
                title="Head Office Management Control"
                activeSiteName={activeSiteName}
                sites={allowedSites}
                selectedSiteId={selectedSiteId}
                onSiteChange={() => {}}
                canSelectSite={false} // Explicitly disable site selector
                startDate={dashboard.startDate}
                endDate={dashboard.endDate}
                onStartDateChange={dashboard.setStartDate}
                onEndDateChange={dashboard.setEndDate}
                onRefresh={dashboard.fetchDashboardData}
                isLoading={dashboard.isLoading}
                showDateRange={false}
                extraControls={
                    <div className="w-44">
                        <select
                            id="office-location-selector"
                            value={officeLocation}
                            onChange={e => setOfficeLocation(e.target.value as any)}
                            className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-1.5 text-sm text-slate-700 font-semibold focus:outline-none focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500 shadow-sm transition-all cursor-pointer"
                        >
                            <option value="all">All Locations</option>
                            <option value="Hyderabad">Hyderabad</option>
                            <option value="Bangalore">Bangalore</option>
                        </select>
                    </div>
                }
            />

            {/* ── Info Bar ─────────────────────────────────────────────── */}
            <div className="bg-cyan-50/70 border border-cyan-200/80 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5">
                    <Building className="h-4 w-4 text-cyan-700 flex-shrink-0" />
                    <span className="text-xs text-cyan-900 font-medium">
                        This dashboard displays statistics exclusively for active head office and back office staff. Directors &amp; 90d+ inactive staff are excluded.
                    </span>
                </div>
                {dashboard.inactive90dUsers.length > 0 && (
                    <button
                        type="button"
                        onClick={() => setShowInactive90d(prev => !prev)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-amber-100/90 text-amber-900 border border-amber-300/80 hover:bg-amber-200/70 transition-colors cursor-pointer whitespace-nowrap"
                    >
                        <span>{showInactive90d ? 'Hide' : 'View'} Left / Inactive 90d+ ({dashboard.inactive90dUsers.length})</span>
                    </button>
                )}
            </div>

            {showInactive90d && dashboard.inactive90dUsers.length > 0 && (
                <div className="bg-white rounded-2xl border border-amber-200/90 p-4 shadow-2xs space-y-3">
                    <div className="flex items-center justify-between border-b border-amber-100 pb-2.5">
                        <div>
                            <h4 className="text-xs font-bold uppercase tracking-wider text-amber-900">
                                Auto-Excluded: No Attendance in Past 3 Months ({dashboard.inactive90dUsers.length})
                            </h4>
                            <p className="text-[11px] text-slate-500">
                                Treated as Left / Resigned / Inactive and excluded from active headcount KPIs.
                            </p>
                        </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-60 overflow-y-auto pr-1">
                        {dashboard.inactive90dUsers.map((u: any) => (
                            <div key={u.id} className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-amber-50/50 border border-amber-200/60">
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <ProfilePlaceholder
                                        photoUrl={u.photoUrl || u.avatarUrl || u.photo_url}
                                        seed={u.id || u.name}
                                        className="h-8 w-8 rounded-lg border border-amber-200 shrink-0"
                                    />
                                    <div className="min-w-0">
                                        <p className="text-xs font-semibold text-slate-800 truncate">{u.name}</p>
                                        <p className="text-[11px] text-slate-500 truncate">{formatRoleName(u.role)}</p>
                                    </div>
                                </div>
                                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300 whitespace-nowrap shrink-0">
                                    Left / Inactive
                                </span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* ── KPI Cards ────────────────────────────────────────────── */}
            <DashboardKpiCards
                todayMetrics={dashboard.todayMetrics}
                pendingLeaves={dashboard.leaveRequests.length}
                approvedLeaves={dashboard.approvedLeavesCount}
                activeCard={statusFilter === 'all' ? 'total' : statusFilter}
                onCardClick={(card: KpiCardKey) => {
                    if (card === 'total') setStatusFilter('all');
                    else if (card === 'present') setStatusFilter('present');
                    else if (card === 'absent') setStatusFilter('absent');
                    locatorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }}
            />

            {/* ── Real-time Staff Locator Panel ───────────────────────── */}
            <div ref={locatorRef} className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200/90 shadow-2xs space-y-5">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-4">
                    <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-xl bg-cyan-50 border border-cyan-200/70 flex items-center justify-center shrink-0">
                            <Compass className="h-4 w-4 text-cyan-700" />
                        </div>
                        <div>
                            <h3 className="text-base font-bold text-slate-900">
                                Staff Location Lookup
                            </h3>
                            <p className="text-xs text-slate-500">
                                Find and track active head office staff check-in locations and punch status.
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                        {/* Search Input */}
                        <div className="relative">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-500 pointer-events-none" />
                            <input
                                type="text"
                                placeholder="Search by name, role, location..."
                                value={searchTerm}
                                onChange={e => setSearchTerm(e.target.value)}
                                className="pl-8 pr-8 h-9 w-full sm:w-64 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 focus:bg-white transition-all text-slate-700 placeholder:text-slate-400"
                            />
                            {searchTerm && (
                                <button
                                    type="button"
                                    onClick={() => setSearchTerm('')}
                                    aria-label="Clear search"
                                    className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-slate-500 hover:text-slate-600 hover:bg-slate-200/60"
                                >
                                    <X className="h-3.5 w-3.5" />
                                </button>
                            )}
                        </div>

                        {/* Status Filters */}
                        <div className="flex items-center bg-slate-100/80 border border-slate-200/80 rounded-xl p-1 gap-0.5">
                            <button
                                onClick={() => setStatusFilter('all')}
                                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all whitespace-nowrap ${
                                    statusFilter === 'all'
                                        ? 'bg-white text-slate-900 shadow-2xs'
                                        : 'text-slate-500 hover:text-slate-800'
                                }`}
                            >
                                All <span className="text-[11px] text-slate-500 ml-0.5 tabular-nums">({staffWithLocations.length})</span>
                            </button>
                            <button
                                onClick={() => setStatusFilter('present')}
                                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all whitespace-nowrap ${
                                    statusFilter === 'present'
                                        ? 'bg-white text-emerald-700 shadow-2xs'
                                        : 'text-slate-500 hover:text-emerald-700'
                                }`}
                            >
                                Present <span className="text-[11px] text-emerald-600/70 ml-0.5 tabular-nums">({presentStaffCount})</span>
                            </button>
                            <button
                                onClick={() => setStatusFilter('absent')}
                                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all whitespace-nowrap ${
                                    statusFilter === 'absent'
                                        ? 'bg-white text-rose-700 shadow-2xs'
                                        : 'text-slate-500 hover:text-rose-700'
                                }`}
                            >
                                Absent <span className="text-[11px] text-rose-500/70 ml-0.5 tabular-nums">({absentStaffCount})</span>
                            </button>
                        </div>
                    </div>
                </div>

                {/* Locator Table */}
                <div className="overflow-x-auto rounded-xl border border-slate-200/80">
                    <table className="w-full text-left border-collapse">
                        <thead>
                            <tr className="bg-slate-50/90 border-b border-slate-200/80 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                                <th className="px-5 py-3.5">Staff Member</th>
                                <th className="px-5 py-3.5">Role</th>
                                <th className="px-5 py-3.5 text-center whitespace-nowrap">Status</th>
                                <th className="px-5 py-3.5">Today's Punch Location</th>
                                <th className="px-5 py-3.5 text-right whitespace-nowrap">Punch Time</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                            {filteredStaff.length > 0 ? (
                                filteredStaff.map((staff: any) => (
                                    <tr key={staff.id} className="hover:bg-slate-50/70 transition-colors group">
                                        {/* Profile */}
                                        <td className="px-5 py-3.5">
                                            <div className="flex items-center gap-3">
                                                <ProfilePlaceholder
                                                    photoUrl={staff.photoUrl || staff.avatarUrl || staff.photo_url}
                                                    seed={staff.id || staff.name}
                                                    className="h-9 w-9 rounded-xl border border-slate-200/80 shrink-0"
                                                />
                                                <div className="min-w-0">
                                                    <h4 className="text-sm font-semibold text-slate-800 group-hover:text-[#006B3F] transition-colors truncate">
                                                        {staff.name}
                                                    </h4>
                                                    <p className="text-xs text-slate-500 truncate">{staff.email}</p>
                                                </div>
                                            </div>
                                        </td>

                                        {/* Designation */}
                                        <td className="px-5 py-3.5">
                                            <span className="text-sm text-slate-600 font-medium">{formatRoleName(staff.role)}</span>
                                        </td>

                                        {/* Status */}
                                        <td className="px-5 py-3.5 text-center whitespace-nowrap">
                                            {staff.status === 'present' ? (
                                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/80 whitespace-nowrap">
                                                    <CheckCircle className="h-3 w-3 shrink-0" /> Checked In
                                                </span>
                                            ) : (
                                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100/80 text-slate-600 border border-slate-200/90 whitespace-nowrap">
                                                    <XCircle className="h-3 w-3 shrink-0 text-slate-500" /> Checked Out
                                                </span>
                                            )}
                                        </td>

                                        {/* Location */}
                                        <td className="px-5 py-3.5">
                                            <div className="flex items-center gap-2">
                                                <MapPin className={`h-4 w-4 shrink-0 ${staff.status === 'present' ? 'text-emerald-600' : 'text-slate-300'}`} />
                                                <span className={`text-sm ${staff.status === 'present' ? 'text-slate-700 font-semibold' : 'text-slate-500 font-normal'}`}>
                                                    {staff.location}
                                                </span>
                                            </div>
                                        </td>

                                        {/* Time */}
                                        <td className="px-5 py-3.5 text-right whitespace-nowrap">
                                            <span className="text-sm text-slate-500 font-mono tabular-nums">{staff.time}</span>
                                        </td>
                                    </tr>
                                ))
                            ) : (
                                <tr>
                                    <td colSpan={5} className="px-5 py-12 text-center text-slate-500 text-sm">
                                        No head office staff found matching the filter criteria.
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* ── Charts Row ───────────────────────────────────────────── */}
            <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
                {/* Attendance Trend (3/5) */}
                <div className="lg:col-span-3 bg-white p-6 rounded-2xl border border-slate-200/80 shadow-sm">
                    <div className="flex items-center gap-2 border-b border-slate-100 pb-3 mb-4">
                        <BarChart3 className="h-5 w-5 text-[#006B3F]" />
                        <h3 className="text-sm font-bold uppercase tracking-wider text-slate-900">
                            Attendance Trend
                        </h3>
                    </div>
                    <AttendanceTrendChart data={dashboard.weeklyData} />
                </div>

                {/* Designation Breakdown (2/5) */}
                <div className="lg:col-span-2 bg-white p-6 rounded-2xl border border-slate-200/80 shadow-sm">
                    <h3 className="text-[15px] font-bold text-slate-800 pb-4 mb-4">
                        Staff by Designation
                    </h3>
                    <div className="flex items-center justify-center min-h-[140px]">
                        <DesignationBreakdownChart data={dashboard.designationBreakdown} />
                    </div>
                </div>
            </div>

            {/* ── Billing Summary ──────────────────────────────────────── */}
            <BillingSummaryPanel
                billing={dashboard.billingSummary}
                siteUsersCount={dashboard.siteUsers.length}
            />

            {/* ── Pending Leaves ───────────────────────────────────────── */}
            <PendingLeavesPanel
                leaves={dashboard.leaveRequests}
                siteUsers={dashboard.siteUsers}
            />
            </>
            )}
        </div>
    );
};

export default ManagementDashboard;
