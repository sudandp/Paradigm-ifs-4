import React, { useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { getStaffCategory, isTechnicalRole, calculateWorkingHours, getEarlyDepartureDeductions, formatMinutesToHoursOrMins } from '../../utils/attendanceCalculations';

import { useAuthStore } from '../../store/authStore';
import { useImpersonationStore } from '../../store/impersonationStore';
import { api } from '../../services/api';
import type { LeaveType, UploadedFile, LeaveBalance, UserChild, StaffAttendanceRules, LeaveRequestStatus, AttendanceEvent } from '../../types';
import { ArrowLeft, ArrowRight, Clock, CloudOff, X, AlertTriangle, CalendarCheck, History, Timer, CalendarRange, Wallet, LogIn, LogOut, CheckCircle2 } from 'lucide-react';
import Button from '../../components/ui/Button';
import Toast from '../../components/ui/Toast';
import Select from '../../components/ui/Select';
import { useForm, Controller, SubmitHandler, Resolver, useFieldArray } from 'react-hook-form';
import { yupResolver } from '@hookform/resolvers/yup';
import * as yup from 'yup';
import { format, differenceInCalendarDays, isSameDay, differenceInMinutes, startOfMonth, endOfMonth, eachDayOfInterval, startOfDay } from 'date-fns';
import DatePicker from '../../components/ui/DatePicker';
import NativeDatePicker from '../../components/ui/NativeDatePicker';
import DateRangePicker from '../../components/ui/DateRangePicker';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useSettingsStore } from '../../store/settingsStore';
import UploadDocument from '../../components/UploadDocument';
import MobileTopBar from '../../components/navigation/MobileTopBar';

type LeaveRequestFormData = {
    leaveType: LeaveType;
    startDate: string;
    endDate: string;
    reason: string;
    dayOption?: 'full' | 'half';
    doctorCertificate?: UploadedFile | null;
    // Correction fields
    correctionStatus?: 'Present' | 'Site Visit' | 'W/H';
    punchIn?: string;
    punchOut?: string;
    punchIn2?: string;
    punchOut2?: string;
    correctionScope?: 'in' | 'out' | 'both';
    includeBreak?: boolean;
    breakIn?: string;
    breakOut?: string;
    locationName?: string;
    includeSiteOt?: boolean;
    siteOtIn?: string;
    siteOtOut?: string;
    includeSite?: boolean;
    siteVisits?: { in: string; out: string }[];
    compOffAgreement?: boolean;
};

const getLeaveValidationSchema = (threshold: number, isAdminUser: boolean = false) => yup.object({
    leaveType: yup.string<LeaveType>().oneOf(['Earned', 'Sick', 'Floating', 'Comp Off', 'Loss of Pay', 'Maternity', 'Child Care', 'Pink Leave', 'Blue Leave Work', 'Holiday Work', 'WFH', 'Correction', 'Permission', 'Regularization']).required('Leave type is required'),
    startDate: yup.string().required('Start date is required')
        .test('is-valid-correction-date', 'Correction can only be raised for the same day (today) or within the last 48 hours', function (value) {
            if (isAdminUser) return true;
            const { leaveType } = this.parent as { leaveType?: string };
            if (leaveType !== 'Correction' || !value) return true;
            
            const now = new Date();
            const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            const targetDate = new Date(value.replace(/-/g, '/'));
            const diffDays = differenceInCalendarDays(todayMidnight, targetDate);
            
            return diffDays >= 0 && diffDays <= 2;
        }),
    endDate: yup.string().required('End date is required')
        .test('is-after-start', 'End date must be on or after start date', function (value) {
            const { startDate } = this.parent as { startDate?: string };
            if (!startDate || !value) return true;
            return new Date(value.replace(/-/g, '/')) >= new Date(startDate.replace(/-/g, '/'));
        }),
    reason: yup.string().when('leaveType', {
        is: (val: string) => val === 'Pink Leave',
        then: schema => schema.nullable().optional(),
        otherwise: schema => schema.required('A reason for the leave is required').min(10, 'Please provide a more detailed reason.')
    }),
    dayOption: yup.string().oneOf(['full', 'half']).optional(),
    // Doctor certificate is MANDATORY for Sick Leave — must be submitted with the request.
    doctorCertificate: yup.mixed<UploadedFile | null>().when('leaveType', {
        is: (val: string) => val === 'Sick',
        then: schema => schema.required("A doctor's certificate or prescription is required for Sick Leave."),
        otherwise: schema => schema.nullable().optional(),
    }),
    // Correction validation
    correctionStatus: yup.string().when('leaveType', {
        is: (val: string) => ['Correction', 'Permission'].includes(val),
        then: schema => schema.required('Status is required for corrections or permissions'),
        otherwise: schema => schema.optional()
    }),
    punchIn: yup.string().when('leaveType', {
        is: (val: string) => ['Correction', 'Permission'].includes(val),
        then: schema => schema.test(
            'is-punchIn-required',
            function(value) {
                // Correcting only the punch-out: punch-in is not part of the request
                if (this.parent.leaveType === 'Correction' && this.parent.correctionScope === 'out') return true;
                if (!value) {
                    return this.createError({ message: this.parent.leaveType === 'Permission' ? 'Permission Start time is required' : 'Punch In time is required' });
                }
                return true;
            }
        ),
        otherwise: schema => schema.optional()
    }),
    punchOut: yup.string().when('leaveType', {
        is: (val: string) => ['Correction', 'Permission'].includes(val),
        then: schema => schema.test(
            'is-punchOut-required',
            function(value) {
                // Correcting only the punch-in: punch-out is not part of the request
                if (this.parent.leaveType === 'Correction' && this.parent.correctionScope === 'in') return true;
                if (!value) {
                    return this.createError({ message: this.parent.leaveType === 'Permission' ? 'Permission End time is required' : 'Punch Out time is required' });
                }
                return true;
            }
        ),
        otherwise: schema => schema.optional()
    }),
    locationName: yup.string().optional(),
    breakIn: yup.string().when(['leaveType', 'includeBreak'], {
        is: (lt: string, ib: boolean) => ['Correction', 'Permission'].includes(lt) && ib === true,
        then: schema => schema.required('Break in time is required'),
        otherwise: schema => schema.optional()
    }),
    breakOut: yup.string().when(['leaveType', 'includeBreak'], {
        is: (lt: string, ib: boolean) => ['Correction', 'Permission'].includes(lt) && ib === true,
        then: schema => schema.required('Break out time is required'),
        otherwise: schema => schema.optional()
    }),
    siteOtIn: yup.string().when(['leaveType', 'includeSiteOt'], {
        is: (lt: string, ot: boolean) => ['Correction', 'Permission'].includes(lt) && ot === true,
        then: schema => schema.required('Site OT in time is required'),
        otherwise: schema => schema.optional()
    }),
    siteOtOut: yup.string().when(['leaveType', 'includeSiteOt'], {
        is: (lt: string, ot: boolean) => ['Correction', 'Permission'].includes(lt) && ot === true,
        then: schema => schema.required('Site OT out time is required'),
        otherwise: schema => schema.optional()
    }),
    siteVisits: yup.array().when(['leaveType', 'includeSite'], {
        is: (lt: string, inc: boolean) => ['Correction', 'Permission'].includes(lt) && inc === true,
        then: schema => schema.of(
            yup.object().shape({
                in: yup.string().required('Site in time is required'),
                out: yup.string().required('Site out time is required')
            })
        ).min(1, 'At least one site visit is required'),
        otherwise: schema => schema.optional()
    }),
    compOffAgreement: yup.boolean().when('leaveType', {
        is: (val: string) => ['Blue Leave Work'].includes(val),
        then: schema => schema.oneOf([true], 'You must agree to the Comp Off expiry terms.'),
        otherwise: schema => schema.optional()
    })
});

const ApplyLeave: React.FC = () => {
    const { user, isCheckedIn, isOffline } = useAuthStore();
    const { isImpersonating, impersonator } = useImpersonationStore();
    const navigate = useNavigate();
    const isMobile = useMediaQuery('(max-width: 767px)');
    const [toast, setToast] = React.useState<{ message: string; type: 'success' | 'error' } | null>(null);
    const { attendance } = useSettingsStore();
    const sickLeaveCertificateThreshold = attendance.office.sickLeaveCertificateThreshold;

    // Detect if current submitter has admin privileges or is impersonating
    const isAdminUser = useMemo(() => {
        if (isImpersonating) return true;
        const adminRoles = ['admin', 'super_admin', 'management', 'hr', 'director', 'manager'];
        const currentRole = (user?.role || '').toLowerCase();
        const impersonatorRole = (impersonator?.role || '').toLowerCase();
        if (adminRoles.includes(currentRole) || adminRoles.includes(impersonatorRole)) return true;
        if ((user as any)?.permissions?.some((p: string) => ['manage_users', 'manage_all_attendance', 'manage_leave_requests', 'manage_attendance_rules'].includes(p))) {
            return true;
        }
        if ((impersonator as any)?.permissions?.some((p: string) => ['manage_users', 'manage_all_attendance', 'manage_leave_requests', 'manage_attendance_rules'].includes(p))) {
            return true;
        }
        return false;
    }, [isImpersonating, impersonator, user]);

    const validationSchema = useMemo(() => getLeaveValidationSchema(sickLeaveCertificateThreshold, isAdminUser), [sickLeaveCertificateThreshold, isAdminUser]);
    const userCategory = useMemo(() => getStaffCategory(user?.role, user?.societyId, attendance), [user?.role, user?.societyId, attendance]);
    const rules = useMemo(() => {
        if (!attendance || !userCategory) return null;
        return (attendance as any)[userCategory] as StaffAttendanceRules;
    }, [attendance, userCategory]);

    const [searchParams] = useSearchParams();
    const editId = searchParams.get('edit');
    const isEditMode = !!editId;
    const isFemale = ['female', 'ladies'].includes((user?.gender || '').toLowerCase());

    const isProbation = React.useMemo(() => {
        if (!user) return false;
        const joinDateStr = user.joiningDate || user.createdAt;
        if (!joinDateStr) return false;
        
        const joinDate = new Date(joinDateStr.split('T')[0].replace(/-/g, '/'));
        const probationEnd = new Date(joinDate);
        probationEnd.setMonth(probationEnd.getMonth() + 3);
        
        const now = new Date();
        const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        
        return todayMidnight < probationEnd;
    }, [user]);

    const initialStartDate = searchParams.get('startDate') || format(new Date(), 'yyyy-MM-dd');
    const initialLeaveType = (searchParams.get('leaveType') as LeaveType) || (isProbation ? 'Loss of Pay' : 'Earned');

    const computeBalanceForType = React.useCallback((bal: LeaveBalance | null, lType: string) => {
        if (!bal) return 0;
        const baseType = lType.toLowerCase().replace(/\s/g, '');
        let balanceKeyBase = baseType;
        if (baseType === 'compoff') balanceKeyBase = 'compOff';
        else if (baseType === 'childcare') balanceKeyBase = 'childCare';
        else if (baseType === 'pinkleave') balanceKeyBase = 'pink';
        else if (baseType === 'maternity') balanceKeyBase = 'maternity';
        else if (baseType === 'blueleave' || baseType === 'floating') balanceKeyBase = 'floating';
        
        const typeKeyStr = `${balanceKeyBase}Total`;
        const usedKeyStr = `${balanceKeyBase}Used`;
        const pendingKeyStr = `${balanceKeyBase}Pending`;

        const total = (bal[typeKeyStr as keyof LeaveBalance] as number) || 0;
        const used = (bal[usedKeyStr as keyof LeaveBalance] as number) || 0;
        const pending = (bal[pendingKeyStr as keyof LeaveBalance] as number) || 0;
        return Math.max(0, total - used - pending);
    }, []);

    const initialCachedBal = user ? api.getCachedLeaveBalance(user.id, initialStartDate) : null;
    const [isBalanceLoading, setIsBalanceLoading] = React.useState<boolean>(!initialCachedBal);
    const [leaveBalance, setLeaveBalance] = React.useState<number>(() => computeBalanceForType(initialCachedBal, initialLeaveType));
    const [fullBalance, setFullBalance] = React.useState<LeaveBalance | null>(initialCachedBal);
    const [isInitialLoading, setIsInitialLoading] = React.useState(isEditMode);
    const [isFetchingLogs, setIsFetchingLogs] = React.useState(false);
    const [userChildren, setUserChildren] = React.useState<UserChild[]>([]);
    const [correctionUsage, setCorrectionUsage] = React.useState({ used: 0, limit: 3, enabled: false });
    const [permissionUsage, setPermissionUsage] = React.useState<{ used: number; usedMins: number; limitHrs: number; limit: number; enabled: boolean; requests: any[]; earlyDeductions?: any[] }>({ used: 0, usedMins: 0, limitHrs: 3, limit: 3, enabled: false, requests: [], earlyDeductions: [] });
    const [allLeaveRequests, setAllLeaveRequests] = React.useState<any[]>([]);
    const [dayEvents, setDayEvents] = React.useState<AttendanceEvent[]>([]);

    const [isSubmitting, setIsSubmitting] = React.useState(false);
    const [permissionMinutes, setPermissionMinutes] = React.useState<number>(120); // default to 2 hours
    const [permissionSession, setPermissionSession] = React.useState<'morning' | 'evening' | 'both'>('evening');
    // Correction scope: which punch the user is correcting. The other one stays locked to the existing log.
    const [correctionScope, setCorrectionScope] = React.useState<'in' | 'out' | 'both'>('both');
    const [hasPunchInLog, setHasPunchInLog] = React.useState<boolean>(true);
    const [basePunchInTime, setBasePunchInTime] = React.useState<string>('09:00');
    
    const getAdjustedPunchIn = (baseTime: string, permissionMins: number) => {
        if (!baseTime) return '09:00';
        const [hours, minutes] = baseTime.split(':').map(Number);
        const date = new Date();
        date.setHours(hours, minutes, 0, 0);
        date.setMinutes(date.getMinutes() - permissionMins);
        return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    };

    const getAdjustedPunchOut = (baseTime: string, permissionMins: number) => {
        if (!baseTime) return '19:30';
        const [hours, minutes] = baseTime.split(':').map(Number);
        const date = new Date();
        date.setHours(hours, minutes, 0, 0);
        date.setMinutes(date.getMinutes() + permissionMins);
        return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    };
    
    const [basePunchOutTime, setBasePunchOutTime] = React.useState<string>('19:30');
    const [currentTime, setCurrentTime] = React.useState<string>(() => {
        const now = new Date();
        return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    });

    // Live clock for permission - updates every minute
    React.useEffect(() => {
        const updateTime = () => {
            const now = new Date();
            setCurrentTime(`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`);
        };
        updateTime();
        const interval = setInterval(updateTime, 60000);
        return () => clearInterval(interval);
    }, []);


    const { register, control, handleSubmit, watch, setValue, clearErrors, formState: { errors } } = useForm<LeaveRequestFormData>({
        resolver: yupResolver(validationSchema) as Resolver<LeaveRequestFormData>,
        defaultValues: { 
            leaveType: initialLeaveType, 
            startDate: initialStartDate, 
            endDate: initialStartDate, 
            dayOption: 'full',
            correctionStatus: 'Present',
            punchIn: '09:00',
            punchOut: isSameDay(new Date(initialStartDate.replace(/-/g, '/')), new Date()) ? format(new Date(), 'HH:mm') : '19:30',
            punchIn2: '',
            punchOut2: '',
            includeBreak: false,
            breakIn: '13:00',
            breakOut: '14:00',
            locationName: 'Office',
            includeSiteOt: false,
            siteOtIn: '20:00',
            siteOtOut: '22:00',
            includeSite: false,
            siteVisits: [],
            compOffAgreement: false
        }
    });

    const { fields: siteVisitFields, append: appendSiteVisit, remove: removeSiteVisit } = useFieldArray({
        control,
        name: 'siteVisits'
    });

    const watchStartDate = watch('startDate');
    const watchEndDate = watch('endDate');
    const watchDayOption = watch('dayOption');
    const watchReason = watch('reason') || '';
    const watchLeaveType = watch('leaveType');

    // Fetch leave balance and holidays
    React.useEffect(() => {
        let isMounted = true;
        const fetchData = async () => {
            if (!user) return;
            try {
                // Check in-memory fast cache first to avoid flashing un-deducted intermediate numbers
                const fastCached = api.getCachedLeaveBalance(user.id, watchStartDate);
                if (fastCached) {
                    if (isMounted) {
                        setFullBalance(fastCached);
                        setLeaveBalance(computeBalanceForType(fastCached, watchLeaveType));
                        setIsBalanceLoading(false);
                    }
                } else if (!fullBalance) {
                    if (isMounted) setIsBalanceLoading(true);
                }

                // Fetch Balances
                const balance = await api.getLeaveBalancesForUser(user.id, watchStartDate);
                if (!isMounted) return;
                setFullBalance(balance);
                setLeaveBalance(computeBalanceForType(balance, watchLeaveType));
                setIsBalanceLoading(false);
                
                // Fetch Children
                const children = await api.getUserChildren(user.id).catch(() => []);
                if (!isMounted) return;
                setUserChildren(children as UserChild[]);

                // Fetch All Leave Requests Once
                try {
                    const { data: allReqs } = await api.getLeaveRequests({ userId: user.id });
                    if (isMounted) setAllLeaveRequests(allReqs || []);
                } catch (e) {
                    console.error('Failed to fetch requests for usage tracking:', e);
                }
            } catch (err) {
                console.error('Failed to fetch initial data:', err);
                if (isMounted) setIsBalanceLoading(false);
            }
        };
        fetchData();
        return () => { isMounted = false; };
    }, [user, watchLeaveType, watchStartDate, computeBalanceForType]);

    React.useEffect(() => {
        if (rules) {
            setCorrectionUsage(prev => ({ ...prev, limit: rules.maxCorrectionsPerMonth || 3, enabled: !!rules.enableCorrectionLimits }));
            const monthlyLimitHrs = (rules.maxPermissionDurationHours && rules.maxPermissionDurationHours >= 3) ? rules.maxPermissionDurationHours : 3;
            setPermissionUsage(prev => ({ ...prev, limitHrs: monthlyLimitHrs, limit: rules.maxPermissionsPerMonth || 3, enabled: rules.enablePermission !== false }));
        }
    }, [rules]);

    // Recalculate usage based on the selected date's month
    React.useEffect(() => {
        const fetchUsage = async () => {
            const monthPrefix = watchStartDate ? watchStartDate.substring(0, 7) : new Date().toISOString().substring(0, 7);
            const monthCorrections = allLeaveRequests.filter((r: any) => 
                r.leaveType === 'Correction' && 
                r.status !== 'rejected' &&
                r.status !== 'withdrawn' &&
                r.status !== 'cancelled' &&
                r.startDate.startsWith(monthPrefix) &&
                r.id !== editId
            );
            const monthPerms = allLeaveRequests.filter((r: any) => {
                const lType = String(r.leaveType || r.leave_type || '').toLowerCase();
                const isPerm = lType.includes('permission') || lType === 'rp';
                return isPerm && 
                    r.status !== 'rejected' &&
                    r.status !== 'withdrawn' &&
                    r.status !== 'cancelled' &&
                    r.startDate.startsWith(monthPrefix) &&
                    r.id !== editId;
            });
            // Fetch auto-closed missed punches count
            let autoClosedCount = 0;
            if (user?.id) {
                const startDate = `${monthPrefix}-01T00:00:00Z`;
                const endDate = new Date(new Date(startDate).getFullYear(), new Date(startDate).getMonth() + 1, 0, 23, 59, 59).toISOString();
                autoClosedCount = await api.getAutoClosedMissedPunchesCount(user.id, startDate, endDate);
            }
            
            // Calculate total minutes used by existing permission requests this month
            const calcPermMins = (reqs: any[]) => {
                let total = 0;
                reqs.forEach(r => {
                    const toMins = (t: string) => { if (!t) return 0; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
                    if (r.correctionDetails?.punchIn && r.correctionDetails?.punchOut) {
                        let p1 = toMins(r.correctionDetails.punchOut) - toMins(r.correctionDetails.punchIn);
                        if (p1 < 0) p1 += 24 * 60;
                        let p2 = 0;
                        if (r.correctionDetails?.punchIn2 && r.correctionDetails?.punchOut2) {
                            p2 = toMins(r.correctionDetails.punchOut2) - toMins(r.correctionDetails.punchIn2);
                            if (p2 < 0) p2 += 24 * 60;
                        }
                        let bMins = 0;
                        if (r.correctionDetails?.includeBreak && r.correctionDetails?.breakIn && r.correctionDetails?.breakOut) {
                            bMins = toMins(r.correctionDetails.breakOut) - toMins(r.correctionDetails.breakIn);
                            if (bMins < 0) bMins += 24 * 60;
                        }
                        const computed = Math.max(0, p1 + p2 - bMins);
                        if (computed > 0) {
                            total += computed;
                            return;
                        }
                    }
                    if (r.correctionDetails?.permissionMinutes) {
                        total += Number(r.correctionDetails.permissionMinutes);
                    }
                });
                return total;
            };

            // Fetch month's attendance events to calculate automatic early departure deductions
            let earlyDepartureList: any[] = [];
            let totalEarlyDepartureMins = 0;
            if (user?.id) {
                const startDateTs = `${monthPrefix}-01T00:00:00Z`;
                const endDateTs = new Date(new Date(startDateTs).getFullYear(), new Date(startDateTs).getMonth() + 1, 0, 23, 59, 59).toISOString();
                const monthEvents = await api.getAttendanceEvents(user.id, startDateTs, endDateTs).catch(() => []);
                const targetShiftMins = (rules?.minimumHoursFullDay || 8) * 60;
                earlyDepartureList = getEarlyDepartureDeductions(monthEvents, targetShiftMins, monthPerms, allLeaveRequests, monthPrefix, rules);
                totalEarlyDepartureMins = earlyDepartureList.reduce((sum, ed) => sum + ed.earlyMins, 0);
            }

            const usedExplicitMins = calcPermMins(monthPerms);
            const totalUsedPermMins = Math.min(180, usedExplicitMins + totalEarlyDepartureMins);

            const combinedRequests = [
                ...monthPerms,
                ...earlyDepartureList.map(ed => ({
                    id: `early-${ed.dateStr}`,
                    isEarlyDeparture: true,
                    startDate: ed.dateStr,
                    endDate: ed.dateStr,
                    status: 'auto_deducted',
                    earlyMins: ed.earlyMins,
                    formattedWorked: ed.formattedWorked,
                    targetMins: ed.targetMins,
                    correctedWorkedMins: ed.correctedWorkedMins,
                    formattedCorrectedWorked: ed.formattedCorrectedWorked,
                    punchOutTime: ed.punchOutTime,
                    permissionEndTime: ed.permissionEndTime,
                    permissionTimeRange: ed.permissionTimeRange,
                    correctionDetails: {
                        permissionMinutes: ed.earlyMins,
                        punchIn: ed.punchOutTime,
                        punchOut: ed.permissionEndTime
                    }
                }))
            ].sort((a, b) => b.startDate.localeCompare(a.startDate));

            setCorrectionUsage(prev => ({ ...prev, used: monthCorrections.length + autoClosedCount }));
            setPermissionUsage(prev => ({ 
                ...prev, 
                used: monthPerms.length + earlyDepartureList.length, 
                usedMins: totalUsedPermMins, 
                requests: combinedRequests,
                earlyDeductions: earlyDepartureList 
            }));
        };
        fetchUsage();
    }, [watchStartDate, allLeaveRequests, editId, user?.id]);

    // Sync endDate with startDate for corrections/permissions
    React.useEffect(() => {
        if (['Correction', 'Permission'].includes(watchLeaveType)) {
            setValue('endDate', watchStartDate);
        }
    }, [watchStartDate, watchLeaveType, setValue]);
 
     // If working (Checked In) and applying for Sick leave today, default to Half Day
     React.useEffect(() => {
         if (!watchStartDate) return;
         const isToday = isSameDay(new Date(watchStartDate.replace(/-/g, '/')), new Date());
         if (watchLeaveType === 'Sick' && isToday && isCheckedIn) {
             setValue('dayOption', 'half');
         }
     }, [watchLeaveType, watchStartDate, isCheckedIn, setValue]);



     const watchPunchIn = watch('punchIn') || '09:00';
     const watchPunchOut = watch('punchOut') || '19:30';
     const watchPunchIn2 = watch('punchIn2') || '';
     const watchPunchOut2 = watch('punchOut2') || '';
     const watchIncludeBreak = watch('includeBreak') || false;
     const watchBreakIn = watch('breakIn') || '13:00';
     const watchBreakOut = watch('breakOut') || '14:00';

     const workedHours = useMemo(() => {
             if (!watchPunchIn || !watchPunchOut) return { hours: 0, minutes: 0, text: '0h 0m' };

             const getMins = (timeStr: string) => {
                 if (!timeStr) return 0;
                 const [h, m] = timeStr.split(':').map(Number);
                 return h * 60 + m;
             };

             const startMins = getMins(watchPunchIn);
             const endMins = getMins(watchPunchOut);
             let elapsedMins = endMins - startMins;
             if (elapsedMins < 0) elapsedMins += 24 * 60; // wrap around

             let breakMins = 0;
             if (watchIncludeBreak && watchBreakIn && watchBreakOut) {
                 const bIn = getMins(watchBreakIn);
                 const bOut = getMins(watchBreakOut);
                 let diff = bOut - bIn;
                 if (diff < 0) diff += 24 * 60;
                 breakMins = diff;
             }

             let workedMins = elapsedMins - breakMins;
             if (workedMins < 0) workedMins = 0;

             if (watchLeaveType === 'Permission' && permissionSession === 'both' && watchPunchIn2 && watchPunchOut2) {
                 const start2 = getMins(watchPunchIn2);
                 const end2 = getMins(watchPunchOut2);
                 let diff2 = end2 - start2;
                 if (diff2 < 0) diff2 += 24 * 60;
                 workedMins += diff2;
             }

             const wHours = Math.floor(workedMins / 60);
             const wMins = workedMins % 60;

             return {
                 hours: wHours,
                 minutes: wMins,
                 totalMinutes: workedMins,
                 text: `${wHours}h ${wMins}m`
             };
     }, [watchPunchIn, watchPunchOut, watchIncludeBreak, watchBreakIn, watchBreakOut, watchPunchIn2, watchPunchOut2, watchLeaveType, permissionSession]);

    const isSingleDay = useMemo(() => {
        if (!watchStartDate || !watchEndDate) return false;
        return isSameDay(new Date(watchStartDate.replace(/-/g, '/')), new Date(watchEndDate.replace(/-/g, '/')));
    }, [watchStartDate, watchEndDate]);

    const originalLogs = useMemo(() => {
        if (!['Correction', 'Permission'].includes(watchLeaveType) || dayEvents.length === 0) return null;
        
        const origPunchIn = dayEvents.filter(e => e.type === 'punch-in' || (e as any).type === 'punch_in');
        const origPunchOut = dayEvents.filter(e => e.type === 'punch-out' || (e as any).type === 'punch_out');
        const origBreakIn = dayEvents.filter(e => e.type === 'break-in' || (e as any).type === 'break_in');
        const origBreakOut = dayEvents.filter(e => e.type === 'break-out' || (e as any).type === 'break_out');
        
        if (origPunchIn.length === 0 && origPunchOut.length === 0) return null;
        
        const getEarliestTime = (eventsList: any[]) => {
            if (eventsList.length === 0) return null;
            const earliest = eventsList.reduce((prev, curr) => 
                new Date(curr.timestamp) < new Date(prev.timestamp) ? curr : prev
            );
            return format(new Date(earliest.timestamp), 'HH:mm');
        };
        
        const getLatestTime = (eventsList: any[]) => {
            if (eventsList.length === 0) return null;
            const latest = eventsList.reduce((prev, curr) => 
                new Date(curr.timestamp) > new Date(prev.timestamp) ? curr : prev
            );
            return format(new Date(latest.timestamp), 'HH:mm');
        };

        const getEarliestEvent = (eventsList: any[]) => {
            if (eventsList.length === 0) return null;
            return eventsList.reduce((prev, curr) => new Date(curr.timestamp) < new Date(prev.timestamp) ? curr : prev);
        };
        const getLatestEvent = (eventsList: any[]) => {
            if (eventsList.length === 0) return null;
            return eventsList.reduce((prev, curr) => new Date(curr.timestamp) > new Date(prev.timestamp) ? curr : prev);
        };

        let workedMinutes = 0;
        let formattedWorked = '';

        if (origPunchIn.length > 0 && origPunchOut.length > 0) {
            const earliestIn = getEarliestEvent(origPunchIn);
            const latestOut = getLatestEvent(origPunchOut);
            
            const totalMins = Math.max(0, differenceInMinutes(new Date(latestOut.timestamp), new Date(earliestIn.timestamp)));
            
            let breakMins = 0;
            if (origBreakIn.length > 0 && origBreakOut.length > 0) {
                 const firstBreakIn = getEarliestEvent(origBreakIn);
                 const firstBreakOut = getLatestEvent(origBreakOut);
                 const bMins = differenceInMinutes(new Date(firstBreakOut.timestamp), new Date(firstBreakIn.timestamp));
                 if (bMins > 0) {
                     breakMins = bMins;
                 }
            }
            workedMinutes = Math.max(0, totalMins - breakMins);
            const h = Math.floor(workedMinutes / 60);
            const m = workedMinutes % 60;
            formattedWorked = `${h}h ${m}m`;
        }

        return {
            punchIn: getEarliestTime(origPunchIn) || '--:--',
            punchOut: getLatestTime(origPunchOut) || '--:--',
            workedMinutes,
            formattedWorked
        };
    }, [dayEvents, watchLeaveType]);

    const showHalfDayOption = isSingleDay && !['Correction', 'Permission'].includes(watchLeaveType);
    const showDoctorCertUpload = useMemo(() => {
        if (watchLeaveType !== 'Sick' || !watchStartDate || !watchEndDate) return false;
        const duration = differenceInCalendarDays(new Date(watchEndDate.replace(/-/g, '/')), new Date(watchStartDate.replace(/-/g, '/'))) + 1;
        return duration > sickLeaveCertificateThreshold;
    }, [watchLeaveType, watchStartDate, watchEndDate, sickLeaveCertificateThreshold]);

    // Track time fields the user edited by hand so auto-filled log values never overwrite them
    // (e.g. editing only Punch In must not reset Punch Out to "now" when logs are re-fetched).
    const userEditedTimesRef = React.useRef<Set<string>>(new Set());
    React.useEffect(() => {
        userEditedTimesRef.current.clear();
    }, [watchStartDate, watchLeaveType]);
    // Correction scope ref so the async log fetch never fills a punch that is not being corrected
    const hiddenPunchRef = React.useRef<{ punchIn: boolean; punchOut: boolean }>({ punchIn: false, punchOut: false });
    const setAutoTime = (name: 'punchIn' | 'punchOut', value: string, opts?: { shouldValidate?: boolean }) => {
        if (userEditedTimesRef.current.has(name) || hiddenPunchRef.current[name]) return;
        setValue(name, value, opts);
    };

    const isCorrectionScoped = watchLeaveType === 'Correction';
    const loggedPunchIn = originalLogs && originalLogs.punchIn !== '--:--' ? originalLogs.punchIn : null;
    const loggedPunchOut = originalLogs && originalLogs.punchOut !== '--:--' ? originalLogs.punchOut : null;
    // Correction scope decides which punch fields are shown and submitted.
    const showPunchIn = !(isCorrectionScoped && correctionScope === 'out');
    const showPunchOut = !(isCorrectionScoped && correctionScope === 'in');
    hiddenPunchRef.current = { punchIn: !showPunchIn, punchOut: !showPunchOut };
    // Two punch pairs (2nd half) only apply to Permission requests.
    const isTwoPairSession = watchLeaveType === 'Permission' && permissionSession === 'both';

    // The punch that is not being corrected keeps its logged value (or stays empty) and is never edited.
    React.useEffect(() => {
        setValue('correctionScope', isCorrectionScoped ? correctionScope : undefined);
        if (!showPunchIn) {
            userEditedTimesRef.current.delete('punchIn');
            setValue('punchIn', loggedPunchIn || '');
            clearErrors('punchIn');
        }
        if (!showPunchOut) {
            userEditedTimesRef.current.delete('punchOut');
            setValue('punchOut', loggedPunchOut || '');
            clearErrors('punchOut');
        }
    }, [isCorrectionScoped, correctionScope, showPunchIn, showPunchOut, loggedPunchIn, loggedPunchOut, setValue, clearErrors]);

    // Auto-fetch attendance logs for Correction type and Loss of Pay today
    React.useEffect(() => {
        const fetchLogs = async () => {
            const isToday = watchStartDate ? isSameDay(new Date(watchStartDate.replace(/-/g, '/')), new Date()) : false;
            const shouldFetch = ['Correction', 'Permission'].includes(watchLeaveType) || (watchLeaveType === 'Loss of Pay' && isToday);
            
            if (!shouldFetch) {
                setDayEvents([]);
                return;
            }
            if (!watchStartDate || !user || isInitialLoading) return;
            
            setIsFetchingLogs(true);
            try {
                // Use UTC boundaries to match common API patterns for specific day queries
                const startDate = `${watchStartDate}T00:00:00Z`;
                const endDate = `${watchStartDate}T23:59:59Z`;
                const events = await api.getAttendanceEvents(user.id, startDate, endDate);
                
                if (events && events.length > 0) {
                    setDayEvents(events);
                    
                    if (['Correction', 'Permission'].includes(watchLeaveType)) {
                        const punchInEvents = events.filter(e => e.type === 'punch-in' || (e as any).type === 'punch_in');
                        const punchOutEvents = events.filter(e => e.type === 'punch-out' || (e as any).type === 'punch_out');
                        const breakInEvents = events.filter(e => e.type === 'break-in' || (e as any).type === 'break_in');
                        const breakOutEvents = events.filter(e => e.type === 'break-out' || (e as any).type === 'break_out');
                        const siteOtInEvents = events.filter(e => e.type === 'site-ot-in' || (e as any).type === 'site_ot_in');
                        const siteOtOutEvents = events.filter(e => e.type === 'site-ot-out' || (e as any).type === 'site_ot_out');
                        const siteInEvents = events.filter(e => e.type === 'site-in' || (e as any).type === 'site_in');
                        const siteOutEvents = events.filter(e => e.type === 'site-out' || (e as any).type === 'site_out');

                        // Punch In: Earliest
                        if (punchInEvents.length > 0) {
                            const earliestIn = punchInEvents.reduce((prev, curr) => 
                                new Date(curr.timestamp) < new Date(prev.timestamp) ? curr : prev
                            );
                            const formattedIn = format(new Date(earliestIn.timestamp), 'HH:mm');
                            if (watchLeaveType !== 'Permission') {
                                setAutoTime('punchIn', formattedIn, { shouldValidate: true });
                            } else {
                                setAutoTime('punchIn', '');
                            }
                            setBasePunchInTime(formattedIn);
                            setHasPunchInLog(true);
                            if (earliestIn.locationName) setValue('locationName', earliestIn.locationName);
                        } else {
                            setHasPunchInLog(false);
                        }

                        // Punch Out: Latest
                        if (punchOutEvents.length > 0) {
                            const latestOut = punchOutEvents.reduce((prev, curr) => 
                                new Date(curr.timestamp) > new Date(prev.timestamp) ? curr : prev
                            );
                            const formattedOut = format(new Date(latestOut.timestamp), 'HH:mm');
                            if (watchLeaveType !== 'Permission') {
                                setAutoTime('punchOut', formattedOut, { shouldValidate: true });
                            } else {
                                setAutoTime('punchOut', '');
                            }
                            setBasePunchOutTime(formattedOut);
                            // If no punch-in location, try punch-out location
                            if (!punchInEvents[0]?.locationName && latestOut.locationName) {
                                setValue('locationName', latestOut.locationName);
                            }
                        } else {
                            const isToday = isSameDay(new Date(watchStartDate.replace(/-/g, '/')), new Date());
                            if (isToday) {
                                const nowTime = format(new Date(), 'HH:mm');
                                if (watchLeaveType !== 'Permission') {
                                    setAutoTime('punchOut', nowTime, { shouldValidate: true });
                                } else {
                                    setAutoTime('punchOut', '');
                                }
                                setBasePunchOutTime(nowTime);
                            }
                        }

                        // Breaks: Earliest Break-in and Latest Break-out
                        if (breakInEvents.length > 0 || breakOutEvents.length > 0) {
                            setValue('includeBreak', true);
                            if (breakInEvents.length > 0) {
                                const earliestBIn = breakInEvents.reduce((prev, curr) => 
                                    new Date(curr.timestamp) < new Date(prev.timestamp) ? curr : prev
                                );
                                setValue('breakIn', format(new Date(earliestBIn.timestamp), 'HH:mm'), { shouldValidate: true });
                            }

                            if (breakOutEvents.length > 0) {
                                const latestBOut = breakOutEvents.reduce((prev, curr) => 
                                    new Date(curr.timestamp) > new Date(prev.timestamp) ? curr : prev
                                );
                                setValue('breakOut', format(new Date(latestBOut.timestamp), 'HH:mm'), { shouldValidate: true });
                            }
                        }

                        // Site OT: Earliest OT-in and Latest OT-out
                        if (siteOtInEvents.length > 0 || siteOtOutEvents.length > 0) {
                            setValue('includeSiteOt', true);
                            if (siteOtInEvents.length > 0) {
                                const earliestOTIn = siteOtInEvents.reduce((prev, curr) => 
                                    new Date(curr.timestamp) < new Date(prev.timestamp) ? curr : prev
                                );
                                setValue('siteOtIn', format(new Date(earliestOTIn.timestamp), 'HH:mm'), { shouldValidate: true });
                            }

                            if (siteOtOutEvents.length > 0) {
                                const latestOTOut = siteOtOutEvents.reduce((prev, curr) => 
                                    new Date(curr.timestamp) > new Date(prev.timestamp) ? curr : prev
                                );
                                setValue('siteOtOut', format(new Date(latestOTOut.timestamp), 'HH:mm'), { shouldValidate: true });
                            }
                        }

                        // Site In/Out: Map into pairs
                        if (siteInEvents.length > 0 || siteOutEvents.length > 0) {
                            setValue('includeSite', true);
                            const visits = [];
                            // Sort events by timestamp
                            const sortedIn = [...siteInEvents].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
                            const sortedOut = [...siteOutEvents].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
                            
                            const maxLen = Math.max(sortedIn.length, sortedOut.length, 1);
                            for (let i = 0; i < maxLen; i++) {
                                visits.push({
                                    in: sortedIn[i] ? format(new Date(sortedIn[i].timestamp), 'HH:mm') : '10:00',
                                    out: sortedOut[i] ? format(new Date(sortedOut[i].timestamp), 'HH:mm') : '17:00'
                                });
                            }
                            setValue('siteVisits', visits, { shouldValidate: true });
                        }
                    }
                } else {
                    setDayEvents([]);
                    if (['Correction', 'Permission'].includes(watchLeaveType)) {
                        // FALLBACK: If no events found, pre-fill with configured office hours from rules
                        if (rules?.fixedOfficeHours) {
                            if (watchLeaveType !== 'Permission') {
                                setAutoTime('punchIn', rules.fixedOfficeHours.checkInTime, { shouldValidate: true });
                            } else {
                                setAutoTime('punchIn', '');
                            }
                            const isToday = isSameDay(new Date(watchStartDate.replace(/-/g, '/')), new Date());
                            if (isToday) {
                                const nowTime = format(new Date(), 'HH:mm');
                                if (watchLeaveType !== 'Permission') {
                                    setAutoTime('punchOut', nowTime, { shouldValidate: true });
                                } else {
                                    setAutoTime('punchOut', '');
                                }
                                setBasePunchOutTime(nowTime);
                            } else {
                                if (watchLeaveType !== 'Permission') {
                                    setAutoTime('punchOut', rules.fixedOfficeHours.checkOutTime, { shouldValidate: true });
                                } else {
                                    setAutoTime('punchOut', '');
                                }
                                setBasePunchOutTime(rules.fixedOfficeHours.checkOutTime);
                            }
                            
                            // Fill Breaks if configured
                            if (rules.fixedOfficeHours.breakInTime) {
                                setValue('includeBreak', true);
                                setValue('breakIn', rules.fixedOfficeHours.breakInTime, { shouldValidate: true });
                            }
                            if (rules.fixedOfficeHours.breakOutTime) {
                                setValue('includeBreak', true);
                                setValue('breakOut', rules.fixedOfficeHours.breakOutTime, { shouldValidate: true });
                            }

                            // Fill OT if configured
                            if (rules.fixedOfficeHours.siteOtInTime) {
                                setValue('includeSiteOt', true);
                                setValue('siteOtIn', rules.fixedOfficeHours.siteOtInTime, { shouldValidate: true });
                            }
                            if (rules.fixedOfficeHours.siteOtOutTime) {
                                setValue('includeSiteOt', true);
                                setValue('siteOtOut', rules.fixedOfficeHours.siteOtOutTime, { shouldValidate: true });
                            }
                        }
                    }
                }
            } catch (err) {
                console.error('Failed to fetch attendance logs:', err);
                setDayEvents([]);
                // Non-blocking error, just keep as is or log it
            } finally {
                setIsFetchingLogs(false);
            }
        };

        fetchLogs();
    }, [watchStartDate, watchLeaveType, user, setValue, isInitialLoading, rules]);

    React.useEffect(() => {
        const fetchRequest = async () => {
            if (!editId || !user) return;
            try {
                // We need to find the specific request. getLeaveRequests can filter by userId.
                const response = await api.getLeaveRequests({ userId: user.id });
                const userRequests = response.data || [];
                const requestToEdit = userRequests.find(r => r.id === editId);
                
                if (requestToEdit) {
                    const editableStatuses: LeaveRequestStatus[] = ['pending_manager_approval', 'rejected', 'cancelled', 'withdrawn'];
                    if (!editableStatuses.includes(requestToEdit.status)) {
                        setToast({ message: 'This request cannot be edited in its current state.', type: 'error' });
                        setTimeout(() => navigate('/leaves/dashboard'), 1500);
                        return;
                    }
                    const lateLocked = await api.getLateArrivalLockedLeaveIds([requestToEdit.id]).catch(() => new Set<string>());
                    if (lateLocked.has(requestToEdit.id)) {
                        setToast({ message: 'This leave was applied to unlock the app after arriving late. Only HR/admin can change or withdraw it.', type: 'error' });
                        setTimeout(() => navigate('/leaves/dashboard'), 2000);
                        return;
                    }
                    setValue('leaveType', requestToEdit.leaveType);
                    setValue('startDate', requestToEdit.startDate);
                    setValue('endDate', requestToEdit.endDate);
                    setValue('reason', requestToEdit.reason);
                    setValue('dayOption', requestToEdit.dayOption);

                    if (requestToEdit.correctionDetails) {
                        const details = requestToEdit.correctionDetails;
                        if (details.status) setValue('correctionStatus', details.status);
                        if (details.punchIn) setValue('punchIn', details.punchIn);
                        if (details.punchOut) {
                            setValue('punchOut', details.punchOut);
                            if (requestToEdit.leaveType === 'Permission') {
                                const baseOut = '19:30';
                                const getMinutes = (timeStr: string) => {
                                    if (!timeStr) return 0;
                                    const [h, m] = timeStr.split(':').map(Number);
                                    return h * 60 + m;
                                };
                                const baseMins = getMinutes(baseOut);
                                const actualMins = getMinutes(details.punchOut);
                                let diffMins = baseMins - actualMins;
                                if (diffMins < 0) diffMins = 0;
                                if (diffMins > 180) diffMins = 180;
                                setPermissionMinutes(diffMins);
                            }
                        }
                        if (requestToEdit.leaveType === 'Correction') {
                            setCorrectionScope(details.correctionScope || 'both');
                        }
                        if (details.punchIn2 && details.punchOut2) {
                            setPermissionSession('both');
                            setValue('punchIn2', details.punchIn2);
                            setValue('punchOut2', details.punchOut2);
                        } else if (details.punchIn) {
                            const [h] = details.punchIn.split(':').map(Number);
                            if (h < 13) {
                                setPermissionSession('morning');
                            } else {
                                setPermissionSession('evening');
                            }
                        }
                        if (details.locationName) setValue('locationName', details.locationName);
                        if (details.includeBreak) {
                            setValue('includeBreak', true);
                            if (details.breakIn) setValue('breakIn', details.breakIn);
                            if (details.breakOut) setValue('breakOut', details.breakOut);
                        }
                        if (details.includeSiteOt) {
                            setValue('includeSiteOt', true);
                            if (details.siteOtIn) setValue('siteOtIn', details.siteOtIn);
                            if (details.siteOtOut) setValue('siteOtOut', details.siteOtOut);
                        }
                    }
                } else {
                    setToast({ message: 'Request not found.', type: 'error' });
                    navigate('/leaves/dashboard');
                }
            } catch (err) {
                setToast({ message: 'Failed to load request details.', type: 'error' });
            } finally {
                setIsInitialLoading(false);
            }
        };
        fetchRequest();
    }, [editId, user, setValue, navigate]);

    const onSubmit: SubmitHandler<LeaveRequestFormData> = async (formData) => {
        if (!user || isSubmitting) return;
        setIsSubmitting(true);
        try {
            if (isProbation && ['Earned', 'Sick', 'Child Care'].includes(formData.leaveType) && !isAdminUser) {
                setToast({ message: `You cannot apply for ${formData.leaveType} during your 3-month probation period.`, type: 'error' });
                setIsSubmitting(false);
                return;
            }

            if (formData.leaveType === 'Permission' && permissionSession === 'both') {
                if (!formData.punchIn2) {
                    setToast({ message: '2nd Half Punch In time is required for Both Halves.', type: 'error' });
                    setIsSubmitting(false);
                    return;
                }
                if (!formData.punchOut2) {
                    setToast({ message: '2nd Half Punch Out time is required for Both Halves.', type: 'error' });
                    setIsSubmitting(false);
                    return;
                }
            }

            // --- DUPLICATE CHECK ---
            // Fetch existing requests of the SAME leave type that overlap with selected dates only
            const newStart = formData.startDate;
            const newEnd = formData.leaveType === 'Correction' ? formData.startDate : formData.endDate;

            const { data: existingRequests } = await api.getLeaveRequests({ 
                userId: user.id,
                leaveType: formData.leaveType,
                startDate: newStart,
                endDate: newEnd
            });

            // Filter: exclude rejected/cancelled/withdrawn, exclude current request in edit mode,
            // and verify actual date overlap (guards against DB records with bad end_date values)
            const conflictingRequests = existingRequests.filter(req => {
                if (req.status === 'rejected' || req.status === 'cancelled' || req.status === 'withdrawn') return false;
                if (isEditMode && req.id === editId) return false;
                // True overlap: existing.start <= newEnd AND existing.end >= newStart
                const existingStart = req.startDate;
                const existingEnd = req.endDate || req.startDate;
                return existingStart <= newEnd && existingEnd >= newStart;
            });

            if (conflictingRequests.length > 0) {
                const conflict = conflictingRequests[0];
                const typeName = getLeaveTypeDisplay(conflict.leaveType);
                const conflictDates = conflict.startDate === conflict.endDate
                    ? conflict.startDate
                    : `${conflict.startDate} to ${conflict.endDate}`;
                setToast({ 
                    message: `Conflict Detected: You already have a ${typeName} request (${conflict.status.replace(/_/g, ' ')}) for ${conflictDates}. Please withdraw or cancel it first.`, 
                    type: 'error' 
                });
                setIsSubmitting(false);
                return;
            }

            // --- PERMISSION SHORTAGE VALIDATION ---
            if (formData.leaveType === 'Permission' && originalLogs && originalLogs.workedMinutes > 0) {
                const requiredMinutes = (rules?.minimumHoursFullDay || 9) * 60;
                const shortageMinutes = Math.max(0, requiredMinutes - originalLogs.workedMinutes);
                
                if (shortageMinutes > 0) {
                    const getMins = (t: string) => { if(!t) return 0; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
                    let requestedMins = getMins(formData.punchOut || '00:00') - getMins(formData.punchIn || '00:00');
                    if (requestedMins < 0) requestedMins += 24 * 60;
                    
                    if (formData.punchIn2 && formData.punchOut2) {
                        let requestedMins2 = getMins(formData.punchOut2) - getMins(formData.punchIn2);
                        if (requestedMins2 < 0) requestedMins2 += 24 * 60;
                        requestedMins += requestedMins2;
                    }

                    if (requestedMins > shortageMinutes) {
                        setToast({ message: `You only have a shortage of ${Math.floor(shortageMinutes/60)}h ${shortageMinutes%60}m. Please correct your permission time to not exceed the shortage.`, type: 'error' });
                        setIsSubmitting(false);
                        return;
                    }
                } else {
                    setToast({ message: `You have already completed the required work hours for the day. You don't need to apply for a Permission.`, type: 'error' });
                    setIsSubmitting(false);
                    return;
                }
            }

            const startDateObj = new Date(formData.startDate.replace(/-/g, '/'));
            const endDateObj = new Date(formData.endDate.replace(/-/g, '/'));
            const duration = formData.dayOption === 'half' ? 0.5 : differenceInCalendarDays(endDateObj, startDateObj) + 1;

            // Strict time check: 
            // 1. Sick Leave, Comp Off, Correction, Permission, Pink Leave, WFH, Floating (Blue Leave), and Loss of Pay can be applied for any date (past/present/future) with their own specific rules.
            // 2. Earned Leave can be applied for the same day IF applied before 9:00 AM. Otherwise, at least 1 day in advance.
            // 3. All other leaves must be applied at least one day in advance (no past or present days).
            if (!['Correction', 'Permission', 'Sick', 'Comp Off', 'Pink Leave', 'WFH', 'Holiday Work', 'Loss of Pay', 'Floating'].includes(formData.leaveType)) {
                const now = new Date();
                const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());

                // Comp Off restriction: Cannot be applied in advance
                if (formData.leaveType === 'Comp Off') {
                    if (startDateObj > todayMidnight) {
                        setToast({ message: 'Comp Off cannot be applied in advance. You must have already worked to earn it.', type: 'error' });
                        setIsSubmitting(false);
                        return;
                    }
                }

                if (formData.leaveType === 'Earned') {
                    const isPastDate = startDateObj < todayMidnight;

                    if (isPastDate) {
                        setToast({ message: 'Earned Leave cannot be applied for past dates.', type: 'error' });
                        setIsSubmitting(false);
                        return;
                    }
                } else {
                    // All other leave types: strict 1-day advance rule
                    if (startDateObj <= todayMidnight) {
                        setToast({ message: 'This type of leave must be applied at least one day in advance. Past and present days are not allowed.', type: 'error' });
                        setIsSubmitting(false);
                        return;
                    }
                }
            }

            // Blue Leave (Floating Holiday) validation:
            // 1. Cannot be applied in advance of the 3rd Saturday.
            // 2. Can only be applied for dates on/after 3rd Saturday in the same month.
            // 3. Must be used within the same calendar month (expires at month end).
            if (formData.leaveType === 'Floating' || (formData.leaveType as string) === 'Blue Leave') {
                const now = new Date();
                const reqMonthStart = startOfMonth(startDateObj);
                const reqMonthEnd = endOfMonth(startDateObj);
                let thirdSat: Date | null = null;
                let count = 0;
                for (const d of eachDayOfInterval({ start: reqMonthStart, end: reqMonthEnd })) {
                    if (d.getDay() === 6) {
                        count++;
                        if (count === 3) {
                            thirdSat = d;
                            break;
                        }
                    }
                }

                if (thirdSat) {
                    if (startOfDay(now) < startOfDay(thirdSat)) {
                        setToast({ 
                            message: `Blue Leave cannot be applied in advance. You can only apply after working on the 3rd Saturday (${format(thirdSat, 'dd-MM-yyyy')}).`, 
                            type: 'error' 
                        });
                        setIsSubmitting(false);
                        return;
                    }

                    if (startDateObj < thirdSat) {
                        setToast({ 
                            message: `Blue Leave can only be applied for dates after the 3rd Saturday (${format(thirdSat, 'dd-MM-yyyy')}) within the same month.`, 
                            type: 'error' 
                        });
                        setIsSubmitting(false);
                        return;
                    }

                    if (startDateObj.getMonth() !== endDateObj.getMonth() || startDateObj.getFullYear() !== endDateObj.getFullYear()) {
                        setToast({ 
                            message: 'Blue Leave must be taken within the same calendar month and cannot span across months.', 
                            type: 'error' 
                        });
                        setIsSubmitting(false);
                        return;
                    }

                    // Check if month has already expired (past month)
                    if (reqMonthEnd < startOfDay(now)) {
                        setToast({ 
                            message: 'This Blue Leave has expired. Blue Leave must be used within the same calendar month in which it was earned.', 
                            type: 'error' 
                        });
                        setIsSubmitting(false);
                        return;
                    }
                }
            }

            // Earned Leave restriction: Cannot be 7 or more continuous days
            if (formData.leaveType === 'Earned' && duration >= 7) {
                setToast({ message: 'You cannot apply for Earned Leave for 7 or more continuous days.', type: 'error' });
                setIsSubmitting(false);
                return;
            }

            // Correction restriction: Same day or within 48 hours. If today is selected, check logs & duration.
            // Bypassed for admin / impersonation submission to allow feeding historical data
            if (formData.leaveType === 'Correction' && !isAdminUser) {
                const now = new Date();
                const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
                const targetDate = new Date(formData.startDate.replace(/-/g, '/'));
                
                const diffDays = differenceInCalendarDays(todayMidnight, targetDate);
                
                // 1. Same day or last 48 hours restriction (diffDays: 0 = today, 1 = yesterday, 2 = day before)
                if (diffDays < 0 || diffDays > 2) {
                    setToast({ message: 'Corrections can only be raised for the same day (today) or within the last 48 hours.', type: 'error' });
                    setIsSubmitting(false);
                    return;
                }

                // 2. If present day (today) is selected
                if (diffDays === 0) {
                    // Check if there are any events/logs at all
                    if (dayEvents.length === 0) {
                        setToast({ message: 'No attendance logs found for today. You cannot raise a correction for today if there are no logs.', type: 'error' });
                        setIsSubmitting(false);
                        return;
                    }
                    
                    // Count punch-in and punch-out events
                    const punchIns = dayEvents.filter(e => e.type === 'punch-in' || (e as any).type === 'punch_in');
                    const punchOuts = dayEvents.filter(e => e.type === 'punch-out' || (e as any).type === 'punch_out');
                    const hasPunchIn = punchIns.length > 0;
                    const hasPunchOut = punchOuts.length > 0;
                    const forgotPunchOut = hasPunchIn && !hasPunchOut;
                    
                    // Check if user has not filled punch out timing in the form
                    const isPunchOutTimingEmpty = !formData.punchOut || formData.punchOut.trim() === '';
                    
                    // Calculate working hours
                    const hoursData = calculateWorkingHours(dayEvents);
                    const hoursWorked = hoursData.workingHours;
                    
                    // Validate: must have worked >= 4 hours OR active session without filled/logged punch-out
                    if (hoursWorked < 4 && !forgotPunchOut && !isPunchOutTimingEmpty) {
                        setToast({ 
                            message: `You can only raise a correction for today if you have worked more than 4 hours (currently ${hoursWorked.toFixed(2)} hours), if you have incomplete punch logs (forgot to punch out), or if punch out timing is not filled.`, 
                            type: 'error' 
                        });
                        setIsSubmitting(false);
                        return;
                    }
                }
            }

            // Earned Leave and Child Care Leave eligibility check: must be >= 3 months after joining date
            if (['Earned', 'Child Care'].includes(formData.leaveType)) {
                if (user) {
                    const joinDateStr = user.joiningDate || user.createdAt;
                    if (joinDateStr) {
                        const joinDate = new Date(joinDateStr.split('T')[0].replace(/-/g, '/'));
                        const eligibilityDate = new Date(joinDate);
                        eligibilityDate.setMonth(eligibilityDate.getMonth() + 3);
                        
                        const requestedStartDate = new Date(formData.startDate.replace(/-/g, '/'));
                        if (requestedStartDate < eligibilityDate) {
                            const formattedDate = format(eligibilityDate, 'dd-MM-yyyy');
                            setToast({ 
                                message: `You are not eligible to apply for ${formData.leaveType} yet. You can only apply for this leave starting from ${formattedDate} (3 months after your joining date).`, 
                                type: 'error' 
                            });
                            setIsSubmitting(false);
                            return;
                        }
                    }
                }
            }

            // Holiday Work: every date must be a holiday the employee SELECTED from the holiday pool
            if (formData.leaveType === 'Holiday Work') {
                const selected = await api.getUserHolidays(user.id).catch(() => [] as any[]);
                const selectedDates = new Set((selected || []).map((h: any) =>
                    String(h.holidayDate || h.holiday_date || '').substring(0, 10)));
                const notSelected = eachDayOfInterval({ start: startDateObj, end: endDateObj })
                    .map(d => format(d, 'yyyy-MM-dd'))
                    .filter(d => !selectedDates.has(d));
                if (notSelected.length > 0) {
                    setToast({ message: `Holiday Work can only be requested for your selected holidays. Not selected: ${notSelected.join(', ')}`, type: 'error' });
                    setIsSubmitting(false);
                    return;
                }
            }

            // Check balance before submitting
            // Skip balance check for 'Loss of Pay', 'WFH', 'Holiday Work', 'Correction', 'Permission', and 'Regularization'
            if (!['Loss of Pay', 'WFH', 'Holiday Work', 'Correction', 'Permission', 'Regularization'].includes(formData.leaveType)) {
                const balance = await api.getLeaveBalancesForUser(user.id, formData.startDate);
                
                const baseType = formData.leaveType.toLowerCase().replace(/\s/g, '');
                let balanceKeyBase = baseType;
                
                if (baseType === 'compoff') balanceKeyBase = 'compOff';
                else if (baseType === 'childcare') balanceKeyBase = 'childCare';
                else if (baseType === 'pinkleave') balanceKeyBase = 'pink';
                else if (baseType === 'maternity') balanceKeyBase = 'maternity';
                else if (baseType === 'blueleave' || baseType === 'floating') balanceKeyBase = 'floating';
                
                const typeKeyStr = `${balanceKeyBase}Total`;
                const usedKeyStr = `${balanceKeyBase}Used`;
                const pendingKeyStr = `${balanceKeyBase}Pending`;
                
                // Expiry Check
                const leaveTypeLower = formData.leaveType.toLowerCase().replace(/\s/g, '');
                let leaveTypeMapped = leaveTypeLower;
                if (leaveTypeLower === 'compoff') leaveTypeMapped = 'compOff';
                else if (leaveTypeLower === 'pinkleave') leaveTypeMapped = 'pink';
                else if (leaveTypeLower === 'childcare') leaveTypeMapped = 'childCare';
                else if (leaveTypeLower === 'maternity') leaveTypeMapped = 'maternity';
                else if (leaveTypeLower === 'blueleave' || leaveTypeLower === 'floating') leaveTypeMapped = 'floating';
                
                const isExpired = balance.expiryStates && (balance.expiryStates as any)[leaveTypeMapped];
                
                if (isExpired) {
                    setToast({ message: `The ${formData.leaveType} allocation has expired and is no longer available for use.`, type: 'error' });
                    setIsSubmitting(false);
                    return;
                }

                const total = (balance[typeKeyStr as keyof LeaveBalance] as number) || 0;
                const used = (balance[usedKeyStr as keyof LeaveBalance] as number) || 0;
                const pending = (balance[pendingKeyStr as keyof LeaveBalance] as number) || 0;
                let available = Math.max(0, total - used - pending);

                // Add back the old duration if we are editing the same leave type
                if (isEditMode && editId) {
                    const { data: allUserRequests } = await api.getLeaveRequests({ userId: user.id });
                    const requestToEdit = allUserRequests.find((r: any) => r.id === editId);
                    if (requestToEdit && requestToEdit.leaveType === formData.leaveType) {
                        const oldStartDate = new Date(requestToEdit.startDate.replace(/-/g, '/'));
                        const oldEndDate = new Date(requestToEdit.endDate.replace(/-/g, '/'));
                        const oldDuration = requestToEdit.dayOption === 'half' ? 0.5 : differenceInCalendarDays(oldEndDate, oldStartDate) + 1;
                        available += oldDuration;
                    }
                }
                
                if (available < duration) {
                    setToast({ message: `Insufficient ${formData.leaveType} balance. You have ${available.toFixed(1)} days available, but requested ${duration} days.`, type: 'error' });
                    setIsSubmitting(false);
                    return;
                }
            }
            
            // Check Limits for Permission
            if (formData.leaveType === 'Permission') {
                if (!rules?.enablePermission) {
                    setToast({ message: 'Permissions are currently disabled by the administrator.', type: 'error' });
                    setIsSubmitting(false);
                    return;
                }

                // Verify the user has worked on the permission date
                const targetDate = new Date(formData.startDate.replace(/-/g, '/'));
                const now = new Date();
                const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());

                // We only check for attendance records on past or current days.
                if (targetDate <= todayMidnight) {
                    const checkDateStart = `${formData.startDate}T00:00:00Z`;
                    const checkDateEnd = `${formData.startDate}T23:59:59Z`;
                    const dayEvents = await api.getAttendanceEvents(user.id, checkDateStart, checkDateEnd);
                    
                    const hasPunchedIn = dayEvents && dayEvents.some((e: any) => 
                        ['punch-in', 'site-in', 'punch_in', 'site_in', 'site-ot-in', 'site_ot_in'].includes(e.type)
                    );
                    
                    if (!hasPunchedIn) {
                        setToast({ message: 'Permission can only be applied for days where you have an active attendance record (you must check in to work first).', type: 'error' });
                        setIsSubmitting(false);
                        return;
                    }
                }

                const currentMonthStart = formData.startDate.substring(0, 7);
                const { data: allReqs } = await api.getLeaveRequests({ userId: user.id });
                const monthPerms = allReqs.filter(r => 
                    r.leaveType === 'Permission' && 
                    r.status !== 'rejected' &&
                    r.status !== 'withdrawn' &&
                    r.status !== 'cancelled' &&
                    r.startDate.startsWith(currentMonthStart) &&
                    r.id !== editId
                );

                const maxPerms = rules.maxPermissionsPerMonth || 3;
                if (monthPerms.length >= maxPerms) {
                    setToast({ message: `You have reached the maximum allowed permissions (${maxPerms}) for this month.`, type: 'error' });
                    setIsSubmitting(false);
                    return;
                }

                // Calculate existing permission minutes for this month
                let totalExistingPermMins = 0;
                monthPerms.forEach(r => {
                    const getMinutes = (timeStr: string) => {
                        if (!timeStr) return 0;
                        const [h, m] = timeStr.split(':').map(Number);
                        return h * 60 + m;
                    };
                    if (r.correctionDetails?.punchIn && r.correctionDetails?.punchOut) {
                        let p1 = getMinutes(r.correctionDetails.punchOut) - getMinutes(r.correctionDetails.punchIn);
                        if (p1 < 0) p1 += 24 * 60;
                        let p2 = 0;
                        if (r.correctionDetails?.punchIn2 && r.correctionDetails?.punchOut2) {
                            p2 = getMinutes(r.correctionDetails.punchOut2) - getMinutes(r.correctionDetails.punchIn2);
                            if (p2 < 0) p2 += 24 * 60;
                        }
                        let bMins = 0;
                        if (r.correctionDetails?.includeBreak && r.correctionDetails?.breakIn && r.correctionDetails?.breakOut) {
                            bMins = getMinutes(r.correctionDetails.breakOut) - getMinutes(r.correctionDetails.breakIn);
                            if (bMins < 0) bMins += 24 * 60;
                        }
                        const computed = Math.max(0, p1 + p2 - bMins);
                        if (computed > 0) {
                            totalExistingPermMins += computed;
                            return;
                        }
                    }
                    if (r.correctionDetails?.permissionMinutes) {
                        totalExistingPermMins += Number(r.correctionDetails.permissionMinutes);
                    }
                });

                // Verify cumulative monthly permission hours pool (3 hours monthly pool)
                const currentRequestedMins = workedHours.totalMinutes || permissionMinutes;
                const monthlyPoolHours = (rules?.maxPermissionDurationHours && rules.maxPermissionDurationHours >= 3) ? rules.maxPermissionDurationHours : 3;
                const durationHours = currentRequestedMins / 60;
                const totalUsedAfterThis = (totalExistingPermMins + currentRequestedMins) / 60;
                const remainingHours = monthlyPoolHours - (totalExistingPermMins / 60);

                if (totalUsedAfterThis > monthlyPoolHours) {
                    const usedH = Math.floor(totalExistingPermMins / 60);
                    const usedM = totalExistingPermMins % 60;
                    const remMins = Math.max(0, Math.round(monthlyPoolHours * 60 - totalExistingPermMins));
                    const remH = Math.floor(remMins / 60);
                    const remM = remMins % 60;
                    
                    if (remMins <= 0) {
                        setToast({ 
                            message: `Monthly permission pool exhausted. You have used your full ${monthlyPoolHours}h pool for this month.`, 
                            type: 'error' 
                        });
                    } else {
                        setToast({ 
                            message: `Requested permission (${durationHours.toFixed(1)}h) exceeds remaining pool. You have ${remH > 0 ? `${remH}h ` : ''}${remM}m remaining (Used: ${usedH}h ${usedM}m of ${monthlyPoolHours}h limit). Please reduce your request to ${remH > 0 ? `${remH}h ` : ''}${remM}m or less.`, 
                            type: 'error' 
                        });
                    }
                    setIsSubmitting(false);
                    return;
                }
            }
            
            // Check Limits for Correction (bypassed for admin)
            if (formData.leaveType === 'Correction' && !isAdminUser) {
                if (rules?.enableCorrectionLimits) {
                    // Verify duration
                    const getMinutes = (timeStr: string) => {
                        if (!timeStr) return 0;
                        const [h, m] = timeStr.split(':').map(Number);
                        return h * 60 + m;
                    };

                    const startMins = getMinutes(formData.punchIn || '00:00');
                    const endMins = getMinutes(formData.punchOut || '00:00');
                    let durationHours = (endMins - startMins) / 60;
                    if (durationHours < 0) durationHours += 24;

                    const maxHours = rules.maxCorrectionDurationHours || 2;
                    if (formData.punchIn && formData.punchOut && durationHours > maxHours) {
                        setToast({ message: `Correction requests cannot exceed ${maxHours} hours. You requested ${durationHours.toFixed(1)} hours.`, type: 'error' });
                        setIsSubmitting(false);
                        return;
                    }

                    const currentMonthStart = formData.startDate.substring(0, 7);
                    const { data: allReqs } = await api.getLeaveRequests({ userId: user.id });
                    const monthCorrections = allReqs.filter(r => 
                        r.leaveType === 'Correction' && 
                        r.status !== 'rejected' &&
                        r.status !== 'withdrawn' &&
                        r.status !== 'cancelled' &&
                        r.startDate.startsWith(currentMonthStart) &&
                        r.id !== editId
                    );

                    const maxCorrections = rules.maxCorrectionsPerMonth || 3;
                    if (monthCorrections.length >= maxCorrections) {
                        setToast({ message: `You have reached the maximum allowed corrections (${maxCorrections}) for this month.`, type: 'error' });
                        setIsSubmitting(false);
                        return;
                    }
                }
            }

            // Sanitize payload to exclude internal UI-only fields from top-level DB columns
            const { 
                leaveType, startDate, endDate, dayOption, reason, doctorCertificate,
                correctionStatus, punchIn, punchOut, punchIn2, punchOut2, includeBreak, breakIn, breakOut, 
                locationName, includeSiteOt, siteOtIn, siteOtOut
            } = formData;

            const basePayload: any = {
                leaveType: leaveType === 'Floating' ? 'Comp Off' : leaveType,
                startDate,
                endDate: ['Correction', 'Permission', 'Regularization'].includes(leaveType) ? startDate : endDate,
                dayOption,
                reason: leaveType === 'Pink Leave' ? 'Pink Leave Request (Menstrual Leave)' : reason,
                doctorCertificate,
                userId: user.id,
                userName: user.name
            };

            // Add correction details only for Correction and Permission types
            if (['Correction', 'Permission'].includes(leaveType)) {
                // Extract original times from dayEvents
                const origPunchIn = dayEvents.filter(e => e.type === 'punch-in' || (e as any).type === 'punch_in');
                const origPunchOut = dayEvents.filter(e => e.type === 'punch-out' || (e as any).type === 'punch_out');
                const origBreakIn = dayEvents.filter(e => e.type === 'break-in' || (e as any).type === 'break_in');
                const origBreakOut = dayEvents.filter(e => e.type === 'break-out' || (e as any).type === 'break_out');
                
                const getEarliestTime = (eventsList: any[]) => {
                    if (eventsList.length === 0) return null;
                    const earliest = eventsList.reduce((prev, curr) => 
                        new Date(curr.timestamp) < new Date(prev.timestamp) ? curr : prev
                    );
                    return format(new Date(earliest.timestamp), 'HH:mm');
                };
                
                const getLatestTime = (eventsList: any[]) => {
                    if (eventsList.length === 0) return null;
                    const latest = eventsList.reduce((prev, curr) => 
                        new Date(curr.timestamp) > new Date(prev.timestamp) ? curr : prev
                    );
                    return format(new Date(latest.timestamp), 'HH:mm');
                };

                const originalPunchInTime = getEarliestTime(origPunchIn);
                const originalPunchOutTime = getLatestTime(origPunchOut);

                const isTwoPair = leaveType === 'Permission' && permissionSession === 'both';
                basePayload.correctionDetails = {
                    status: correctionStatus,
                    punchIn: punchIn || undefined,
                    punchOut: punchOut || undefined,
                    punchIn2: isTwoPair ? punchIn2 : undefined,
                    punchOut2: isTwoPair ? punchOut2 : undefined,
                    ...(leaveType === 'Correction' ? { correctionScope } : {}),
                    breakIn,
                    breakOut,
                    permissionMinutes: workedHours.totalMinutes || permissionMinutes,
                    locationName,
                    includeSiteOt,
                    siteOtIn,
                    siteOtOut,
                    originalLogs: {
                        punchIn: originalPunchInTime,
                        punchOut: originalPunchOutTime,
                        breakIn: getEarliestTime(origBreakIn),
                        breakOut: getLatestTime(origBreakOut),
                        locationName: (origPunchIn[0]?.locationName || origPunchOut[0]?.locationName) || null,
                        rawEvents: dayEvents.map(e => ({
                            type: e.type,
                            timestamp: e.timestamp,
                            locationName: e.locationName
                        }))
                    }
                };
            }

            // Regularization: store actual worked hours + required hours for manager review
            if (leaveType === 'Regularization') {
                const getMins = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
                const foh = rules?.fixedOfficeHours;
                const requiredMins = foh
                    ? Math.max(getMins(foh.checkOutTime) - getMins(foh.checkInTime), 0)
                    : 8 * 60;
                const actualMins = getMins(watchPunchIn) && getMins(watchPunchOut)
                    ? Math.max(getMins(watchPunchOut) - getMins(watchPunchIn), 0) : 0;
                const shortfallMins = Math.max(requiredMins - actualMins, 0);
                basePayload.correctionDetails = {
                    status: correctionStatus || 'Present',
                    punchIn,
                    punchOut,
                    locationName,
                    regularizationMeta: {
                        actualWorkedMins: actualMins,
                        requiredMins,
                        shortfallMins,
                        requiredHours: (requiredMins / 60).toFixed(1),
                        actualHours: (actualMins / 60).toFixed(1),
                        shortfallHours: (shortfallMins / 60).toFixed(1)
                    }
                };
            }

            let submittedId: string | null = null;
            if (isEditMode && editId) {
                // When editing a request that was previously rejected or cancelled, 
                // reset its status to start the approval flow again.
                await api.updateLeaveRequest(editId, {
                    ...basePayload,
                    status: 'pending_manager_approval'
                });
                submittedId = editId;
                setToast({ message: 'Leave request updated successfully!', type: 'success' });
            } else {
                const newReq = await api.submitLeaveRequest(basePayload);
                submittedId = newReq.id;
                setToast({ 
                    message: isOffline ? 'You are offline. Request saved and will sync later!' : 'Leave request submitted successfully!', 
                    type: 'success' 
                });
            }

            // AUTO-APPROVE CORRECTION
            if (leaveType === 'Correction' && submittedId && !isOffline) {
                try {
                    await api.approveLeaveRequest(submittedId, user.id);
                    setToast({ message: 'Correction auto-approved and attendance updated.', type: 'success' });
                } catch (approveErr) {
                    console.error('Failed to auto-approve correction:', approveErr);
                    setToast({ message: 'Correction submitted but failed to auto-approve.', type: 'error' });
                }
            }
            
            // Asynchronously sync/refresh check-in status immediately
            try {
                await useAuthStore.getState().checkAttendanceStatus();
            } catch (syncErr) {
                console.warn("Failed to check attendance status after submission:", syncErr);
            }

            setTimeout(() => navigate('/leaves/dashboard'), 1500);
        } catch (err) {
            const errMsg = err instanceof Error ? err.message : (isEditMode ? 'Failed to update leave request.' : 'Failed to submit leave request.');
            setToast({ message: errMsg, type: 'error' });
            setIsSubmitting(false);
        }
    };

    const getLeaveTypeDisplay = (type: string) => {
        switch (type) {
            case 'Earned': return 'Earned Leave';
            case 'Sick': return 'Sick Leave';
            case 'Floating': return 'Blue Leave';
            case 'Pink Leave': return 'Pink Leave';
            case 'Comp Off': return 'Comp Off';
            case 'Loss of Pay': return 'Loss of Pay';
            case 'Maternity': return 'Maternity Leave';
            case 'Child Care': return 'Child Care Leave';
            case 'WFH': return 'Work From Home (WFH)';
            case 'Holiday Work': return 'Work on Selected Holiday';
            case 'Correction': return 'Request for Correction (RC)';
            case 'Permission': return 'Request for Permission (RP)';
            case 'Regularization': return 'Attendance Regularization (RG)';
            default: return type;
        }
    };

    // ---- Permission planner: suggest windows that complete the required hours ----
    const hmToMins = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
    const toHHmm = (mins: number) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
    const fmt12 = (mins: number) => format(new Date(2000, 0, 1, Math.floor(mins / 60), mins % 60), 'h:mm a');

    const permissionPlan = (() => {
        if (watchLeaveType !== 'Permission' || !originalLogs || originalLogs.punchIn === '--:--' || permissionSession === 'morning') return null;
        const requiredHrs = rules?.minimumHoursFullDay || 9;
        const inM = hmToMins(originalLogs.punchIn);
        const completeAt = Math.min(inM + requiredHrs * 60, 23 * 60 + 59);
        const punchedOut = originalLogs.punchOut !== '--:--';
        const isToday = !!watchStartDate && isSameDay(new Date(watchStartDate.replace(/-/g, '/')), new Date());
        const now = new Date();
        const nowM = now.getHours() * 60 + now.getMinutes();
        const leaveAt = punchedOut ? hmToMins(originalLogs.punchOut) : isToday ? Math.max(nowM, inM) : null;
        const poolLeft = Math.max(0, Math.round((permissionUsage.limitHrs || 3) * 60 - permissionUsage.usedMins));
        const shortage = leaveAt !== null ? Math.max(0, completeAt - leaveAt) : 0;

        // Default window: from now (or punch-out) up to the most permission they can use,
        // i.e. until the required hours are complete, capped by what's left of the monthly pool.
        const defaultWindow = leaveAt !== null && shortage > 0 && poolLeft > 0
            ? { from: leaveAt, to: Math.min(completeAt, leaveAt + poolLeft) }
            : null;

        // Inline check of what's typed: must be after punch-in, and no later than when the day is complete.
        const typedIn = watch('punchIn');
        const typedOut = watch('punchOut');
        let warning: string | null = null;
        if (typedIn && hmToMins(typedIn) < inM) {
            warning = `Permission must start after you punched in (${fmt12(inM)}).`;
        } else if (punchedOut && typedIn && leaveAt !== null && hmToMins(typedIn) < leaveAt) {
            warning = `You were still working until ${fmt12(leaveAt)}. Start the permission from then.`;
        } else if (typedOut && hmToMins(typedOut) > completeAt) {
            warning = `Your ${requiredHrs}h is complete at ${fmt12(completeAt)}. The permission doesn't need to go past that.`;
        }

        return { requiredHrs, inM, completeAt, punchedOut, leaveAt, poolLeft, shortage, defaultWindow, warning };
    })();

    const defaultPermFrom = permissionPlan?.defaultWindow?.from;
    const defaultPermTo = permissionPlan?.defaultWindow?.to;
    React.useEffect(() => {
        if (defaultPermFrom === undefined || defaultPermTo === undefined) return;
        if (watch('punchIn') || watch('punchOut')) return; // never overwrite what the user typed
        setValue('punchIn', toHHmm(defaultPermFrom), { shouldValidate: true });
        setValue('punchOut', toHHmm(defaultPermTo), { shouldValidate: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [defaultPermFrom, defaultPermTo]);

    // ---- Presentation helpers (desktop layout) ----
    const desktopLabel = 'flex items-center text-sm font-semibold text-gray-700 mb-1.5';
    const desktopSelectLabel = 'flex items-center text-sm font-semibold text-gray-700 mb-0.5';
    const isCorrectionType = watchLeaveType === 'Correction';
    const isPermissionType = watchLeaveType === 'Permission';
    const HeaderIcon = isCorrectionType ? History : isPermissionType ? Timer : CalendarCheck;
    const pageTitle = isEditMode
        ? 'Edit Request'
        : isCorrectionType ? 'Attendance Correction' : isPermissionType ? 'Request Permission' : 'Apply for Leave';
    const pageSubtitle = isCorrectionType
        ? 'Fix a missed or wrong punch for a day'
        : isPermissionType
            ? 'Cover a short time away: late arrival, early leave or a break'
            : 'Choose the type and dates, then tell your manager why';
    const submitText = isCorrectionType ? 'Submit Correction' : isPermissionType ? 'Submit Permission' : 'Submit Request';
    const reasonLength = watchReason.trim().length;
    const reasonPlaceholder = isCorrectionType
        ? 'e.g. Forgot to punch out at 6:30 PM; was in the office until then.'
        : isPermissionType
            ? 'e.g. Doctor appointment from 5:00 PM to 6:00 PM.'
            : 'e.g. Attending a family function out of town.';

    const requestSummary = (() => {
        if (isCorrectionType || isPermissionType || watchLeaveType === 'Regularization' || !watchStartDate || !watchEndDate) return null;
        const s = new Date(watchStartDate.replace(/-/g, '/'));
        const e = new Date(watchEndDate.replace(/-/g, '/'));
        if (isNaN(s.getTime()) || isNaN(e.getTime()) || e < s) return null;
        const days = showHalfDayOption && watchDayOption === 'half' ? 0.5 : differenceInCalendarDays(e, s) + 1;
        const usesBalance = !['Sick', 'Loss of Pay', 'WFH', 'Holiday Work', 'Blue Leave Work'].includes(watchLeaveType) && !isEditMode;
        const balance = usesBalance ? leaveBalance : null;
        const after = balance !== null ? balance - days : 0;
        return { days, balance, after, short: balance !== null && !isBalanceLoading && after < 0 };
    })();

    if (!user) return null;

    return (
        <div className={`min-h-screen bg-page ${isMobile ? 'bg-[#041b0f]' : 'p-6'}`}>
            {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
            
            {/* Standardized Mobile Top Navigation Bar */}
            <MobileTopBar 
                className="px-4 pt-2"
                title={
                    watchLeaveType === 'Correction' 
                        ? 'CORRECTION' 
                        : watchLeaveType === 'Permission' 
                            ? 'PERMISSION' 
                            : 'LEAVE APPLICATION'
                } 
                parentPath="/leaves/dashboard" 
            />

            <div className={`w-full ${isMobile ? '' : 'md:max-w-3xl md:mx-auto md:bg-card md:p-8 md:rounded-2xl md:shadow-card md:border md:border-border'}`}>
                {/* Desktop Header */}
                {!isMobile ? (
                    <header className="mb-8 flex items-center justify-between gap-4">
                        <div className="flex items-center gap-4 min-w-0">
                            <div className="w-11 h-11 shrink-0 rounded-xl bg-accent-light text-accent flex items-center justify-center">
                                <HeaderIcon className="w-5 h-5" />
                            </div>
                            <div className="min-w-0">
                                <h1 className="text-xl font-bold text-primary-text tracking-tight flex items-center gap-2">
                                    {pageTitle}
                                    {isOffline && (
                                        <span className="bg-orange-500/10 border border-orange-500/20 text-orange-500 px-2 py-0.5 rounded-full text-[11px] font-black flex items-center gap-1 shrink-0">
                                            <CloudOff className="w-3 h-3" />
                                            OFFLINE
                                        </span>
                                    )}
                                </h1>
                                <p className="text-sm text-muted mt-0.5">{pageSubtitle}</p>
                            </div>
                        </div>
                        
                        {watchLeaveType === 'Permission' && (
                            <div className="flex bg-emerald-500/10 p-1 rounded-lg shrink-0">
                                <button
                                    type="button"
                                    onClick={() => setPermissionSession('morning')}
                                    className={`px-4 py-1.5 text-xs font-bold uppercase tracking-wider rounded-md transition-all ${
                                        permissionSession === 'morning' ? 'bg-emerald-500 text-white shadow-sm' : 'text-emerald-600 hover:bg-emerald-500/20'
                                    }`}
                                >
                                    1st Half
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setPermissionSession('evening')}
                                    className={`px-4 py-1.5 text-xs font-bold uppercase tracking-wider rounded-md transition-all ${
                                        permissionSession === 'evening' ? 'bg-emerald-500 text-white shadow-sm' : 'text-emerald-600 hover:bg-emerald-500/20'
                                    }`}
                                >
                                    2nd Half
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setPermissionSession('both')}
                                    className={`px-4 py-1.5 text-xs font-bold uppercase tracking-wider rounded-md transition-all ${
                                        permissionSession === 'both' ? 'bg-emerald-500 text-white shadow-sm' : 'text-emerald-600 hover:bg-emerald-500/20'
                                    }`}
                                >
                                    Both Halves
                                </button>
                            </div>
                        )}
                    </header>
                ) : (
                    /* Mobile Sub-Header */
                    <div className="px-4 pt-3 pb-2 flex items-center justify-between gap-2">
                        <div>
                            <h1 className="text-base font-black text-white tracking-tight uppercase flex items-center gap-2">
                                {isEditMode ? 'Edit Request' : 'Apply Leave'}
                                {isOffline && (
                                    <span className="bg-orange-500/10 border border-orange-500/20 text-orange-400 px-2 py-0.5 rounded-full text-[11px] font-black flex items-center gap-1 shrink-0">
                                        <CloudOff className="w-3 h-3" />
                                        OFFLINE
                                    </span>
                                )}
                            </h1>
                            {!isEditMode && !['Sick', 'Correction', 'Permission', 'Regularization'].includes(watchLeaveType) && (
                                <p className="text-xs font-bold text-white/50 uppercase tracking-widest mt-0.5 flex items-center gap-1.5">
                                    Balance: {isBalanceLoading ? (
                                        <span className="inline-block w-12 h-3.5 bg-white/20 animate-pulse rounded" />
                                    ) : (
                                        <span className="text-[#44D62C]">{leaveBalance.toFixed(1)} days</span>
                                    )}
                                </p>
                            )}
                        </div>
                        {watchLeaveType === 'Permission' && (
                            <div className="flex bg-[#092c19] border border-[#134426] p-1 rounded-lg shrink-0">
                                <button
                                    type="button"
                                    onClick={() => setPermissionSession('morning')}
                                    className={`px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider rounded transition-all ${
                                        permissionSession === 'morning' ? 'bg-[#065f46] text-white shadow-sm border border-white/10' : 'text-emerald-400 hover:bg-[#065f46]/20'
                                    }`}
                                >
                                    1st Half
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setPermissionSession('evening')}
                                    className={`px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider rounded transition-all ${
                                        permissionSession === 'evening' ? 'bg-[#065f46] text-white shadow-sm border border-white/10' : 'text-emerald-400 hover:bg-[#065f46]/20'
                                    }`}
                                >
                                    2nd Half
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setPermissionSession('both')}
                                    className={`px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider rounded transition-all ${
                                        permissionSession === 'both' ? 'bg-[#065f46] text-white shadow-sm border border-white/10' : 'text-emerald-400 hover:bg-[#065f46]/20'
                                    }`}
                                >
                                    Both
                                </button>
                            </div>
                        )}
                    </div>
                )}

                <div className={`${isMobile ? 'px-4 pt-2' : ''}`}>
                    <form 
                        id="leave-form" 
                        onSubmit={handleSubmit(onSubmit)} 
                        className={`space-y-8 ${isMobile ? 'bg-[#092c19] rounded-[2rem] p-6 border border-[#134426] shadow-2xl' : ''}`}
                    >
                        <div className="space-y-6">
                            <div className={`grid gap-4 ${showHalfDayOption && isMobile ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'}`}>
                                <Controller 
                                    name="leaveType" 
                                    control={control} 
                                    render={({ field }) => (
                                        <Select 
                                            label={isMobile ? 'Leave Type' : 'Request Type'} 
                                            {...field} 
                                            error={errors.leaveType?.message} 
                                            className={isMobile ? 'pro-select pro-select-arrow' : 'h-12'}
                                            chevron={!isMobile}
                                            requiredIndicator={!isMobile}
                                            labelClassName={isMobile ? undefined : desktopSelectLabel}
                                        >
                                            {!isProbation && <option value="Earned">Earned</option>}
                                            {!isProbation && <option value="Sick">Sick</option>}
                                            <option value={isFemale ? "Pink Leave" : "Floating"}>{isFemale ? "Pink Leave" : "Blue Leave"}</option>
                                            {user?.role !== 'technical_reliever' && !isFemale && <option value="Blue Leave Work">Work on Blue Leave</option>}
                                            {user?.role !== 'technical_reliever' && <option value="Comp Off">Comp Off</option>}
                                            <option value="Loss of Pay">Loss of Pay</option>
                                            {(!isProbation && isFemale && (userChildren.length > 0 || (fullBalance && fullBalance.childCareTotal > 0))) && <option value="Child Care">Child Care</option>}
                                            {/* Maternity Leave is temporarily hidden for all users */}
                                            {!isProbation && userCategory === 'office' && <option value="WFH">Work From Home (WFH)</option>}
                                            <option value="Holiday Work">Work on Selected Holiday</option>
                                            <option value="Correction">Request for Correction (RC)</option>
                                            {(rules?.enablePermission || rules?.enablePermission === undefined) && (
                                                <option value="Permission">Request for Permission (RP)</option>
                                            )}
                                        </Select>
                                    )} 
                                />

                                {showHalfDayOption && isMobile && (
                                    <Controller 
                                        name="dayOption" 
                                        control={control} 
                                        render={({ field }) => (
                                            <Select 
                                                label="Day Option" 
                                                {...field} 
                                                className={isMobile ? 'pro-select pro-select-arrow' : ''}
                                            >
                                                <option value="full">Full Day</option>
                                                <option value="half">Half Day</option>
                                            </Select>
                                        )} 
                                    />
                                )}
                            </div>

                            {watchLeaveType === 'Correction' && correctionUsage.enabled && !isAdminUser && (
                                <div className={`p-4 rounded-xl border ${
                                    isAdminUser 
                                        ? 'bg-blue-500/10 border-blue-500/20 text-blue-500' 
                                        : correctionUsage.used >= correctionUsage.limit 
                                            ? 'bg-rose-500/10 border-rose-500/20 text-rose-500' 
                                            : 'bg-amber-500/10 border-amber-500/20 text-amber-500'
                                }`}>
                                    <div className="flex items-center gap-2 mb-1">
                                        <Clock className="w-5 h-5" />
                                        <h4 className="font-bold text-sm">Monthly Correction Limit</h4>
                                        {isAdminUser && (
                                            <span className="ml-auto text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-blue-500/20 text-blue-500 border border-blue-500/30">
                                                Admin Bypass Active
                                            </span>
                                        )}
                                    </div>
                                    <p className="text-xs opacity-90 leading-relaxed mb-2">
                                        You have used <strong>{correctionUsage.used}</strong> out of <strong>{correctionUsage.limit}</strong> allowed corrections this month.
                                        {isAdminUser && <span className="ml-1.5 font-semibold text-blue-500">(Admins can submit corrections beyond limit)</span>}
                                    </p>
                                    {correctionUsage.used >= correctionUsage.limit && !isAdminUser && (
                                        <div className="text-[11px] font-black uppercase tracking-widest bg-rose-500/20 p-2 rounded-lg mt-2">
                                            Limit Exceeded. Please contact admin for manual corrections.
                                        </div>
                                    )}
                                </div>
                            )}

                            {watchLeaveType === 'Correction' && !isAdminUser && (
                                <div className={`p-4 rounded-xl border ${
                                    isAdminUser
                                        ? 'bg-blue-500/5 border-blue-500/20 text-blue-500'
                                        : 'bg-emerald-500/5 border-emerald-500/10 text-emerald-500'
                                } space-y-2`}>
                                    <div className="flex items-center gap-2 mb-1">
                                        <Clock className={`w-5 h-5 ${isAdminUser ? 'text-blue-500' : 'text-emerald-500'}`} />
                                        <h4 className="font-bold text-sm">Correction Request Guidelines</h4>
                                        {isAdminUser && (
                                            <span className="ml-auto text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-blue-500/20 text-blue-500 border border-blue-500/30">
                                                Admin Entry Mode
                                            </span>
                                        )}
                                    </div>
                                    <div className="text-xs opacity-95 leading-relaxed space-y-1.5">
                                        {isAdminUser ? (
                                            <p>
                                                • <strong>Admin Override Active:</strong> You can feed correction and attendance data for <strong>any date</strong> without the 48-hour limit, attendance log requirement, or monthly quota restrictions.
                                            </p>
                                        ) : (
                                            <>
                                                <p>
                                                    • Corrections can only be raised for the <strong>same day (today)</strong> or within the last <strong>48 hours</strong>.
                                                </p>
                                                <p>
                                                    • For the <strong>present day (today)</strong>, corrections are only allowed if you have existing attendance logs (e.g., you forgot to punch out) or if you have worked for <strong>4 hours or more</strong>.
                                                </p>
                                            </>
                                        )}
                                    </div>
                                </div>
                            )}

                            {watchLeaveType === 'Loss of Pay' && (() => {
                                const isToday = watchStartDate ? isSameDay(new Date(watchStartDate.replace(/-/g, '/')), new Date()) : false;
                                if (!isToday || dayEvents.length === 0) return null;

                                const hoursData = calculateWorkingHours(dayEvents);
                                const workedHoursVal = hoursData.workingHours;
                                const formattedWorkedVal = `${Math.floor(workedHoursVal)}h ${Math.round((workedHoursVal % 1) * 60)}m`;

                                // Check punch out status
                                const punchOutEvents = dayEvents.filter(e => e.type === 'punch-out' || (e as any).type === 'punch_out');
                                const hasPunchedOut = punchOutEvents.length > 0;
                                const dayOptionVal = watch('dayOption');

                                return (
                                    <div className="p-4 rounded-xl border bg-amber-500/5 border-amber-500/20 text-amber-600 space-y-2">
                                        <div className="flex items-center gap-2 mb-1">
                                            <Clock className="w-5 h-5 text-amber-500" />
                                            <h4 className="font-bold text-sm">Loss of Pay Today Guidelines</h4>
                                        </div>
                                        <div className="text-xs opacity-95 leading-relaxed space-y-1.5">
                                            <p>
                                                • You have worked <strong>{formattedWorkedVal}</strong> today.
                                            </p>
                                            {!hasPunchedOut && (
                                                <p className="text-rose-500 font-semibold">
                                                    ⚠️ You have not punched out yet today. Please punch out first to ensure your worked hours are accurately counted.
                                                </p>
                                            )}
                                            {workedHoursVal >= 4 ? (
                                                <p className="text-emerald-600">
                                                    ✓ You have worked {formattedWorkedVal} (4 hours or more), so you can apply for a <strong>Half Day</strong> leave.
                                                </p>
                                            ) : (
                                                <p className="text-rose-500 font-semibold">
                                                    ⚠️ You have worked {formattedWorkedVal} (less than 4 hours). You need to apply for a <strong>Full Day</strong> leave.
                                                </p>
                                            )}
                                            {workedHoursVal < 4 && dayOptionVal === 'half' && (
                                                <p className="text-rose-600 font-bold bg-rose-500/10 p-2 rounded-lg">
                                                    Warning: You have selected "Half Day", but your worked hours today are less than 4 hours. You should apply for a Full Day instead.
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                );
                            })()}

                            {watchLeaveType === 'Permission' && permissionUsage.enabled && (() => {
                                const usedH = Math.floor(permissionUsage.usedMins / 60);
                                const usedM = permissionUsage.usedMins % 60;
                                const limitHrs = permissionUsage.limitHrs || 3;
                                const remainingMins = Math.max(0, limitHrs * 60 - permissionUsage.usedMins);
                                const remH = Math.floor(remainingMins / 60);
                                const remM = remainingMins % 60;
                                const isExhausted = permissionUsage.usedMins >= limitHrs * 60;
                                const pct = Math.min(100, Math.round((permissionUsage.usedMins / (limitHrs * 60)) * 100));

                                // Helper: compute display duration for a single request
                                const getReqDuration = (r: any) => {
                                    const toMins = (t: string) => { if (!t) return 0; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
                                    if (r.correctionDetails?.punchIn && r.correctionDetails?.punchOut) {
                                        let p1 = toMins(r.correctionDetails.punchOut) - toMins(r.correctionDetails.punchIn);
                                        if (p1 < 0) p1 += 24 * 60;
                                        let p2 = 0;
                                        if (r.correctionDetails?.punchIn2 && r.correctionDetails?.punchOut2) {
                                            p2 = toMins(r.correctionDetails.punchOut2) - toMins(r.correctionDetails.punchIn2);
                                            if (p2 < 0) p2 += 24 * 60;
                                        }
                                        let bMins = 0;
                                        if (r.correctionDetails?.includeBreak && r.correctionDetails?.breakIn && r.correctionDetails?.breakOut) {
                                            bMins = toMins(r.correctionDetails.breakOut) - toMins(r.correctionDetails.breakIn);
                                            if (bMins > 0) bMins += 24 * 60;
                                        }
                                        const computed = Math.max(0, p1 + p2 - bMins);
                                        if (computed > 0) return computed;
                                    }
                                    if (r.correctionDetails?.permissionMinutes) {
                                        return Number(r.correctionDetails.permissionMinutes);
                                    }
                                    return 0;
                                };

                                return (
                                    <div className={`p-4 rounded-xl border ${
                                        isExhausted
                                            ? (isMobile ? 'bg-rose-500/10 border-rose-500/20 text-rose-400' : 'bg-rose-50 border-rose-200 text-rose-800')
                                            : (isMobile ? 'bg-amber-500/10 border-amber-500/20 text-amber-400' : 'bg-amber-50 border-amber-200 text-amber-900')
                                    }`}>
                                        <div className="flex items-center gap-2 mb-2">
                                            <Clock className="w-5 h-5" />
                                            <h4 className="font-bold text-sm">Monthly Permission Hours Pool</h4>
                                        </div>
                                        <div className="flex items-center justify-between text-xs font-semibold mb-1">
                                            <span>Used: {usedH}h {usedM}m</span>
                                            <span>Limit: {limitHrs}h</span>
                                        </div>
                                        <div className={`w-full rounded-full h-2 mb-3 ${isMobile ? 'bg-white/10' : 'bg-amber-200'}`}>
                                            <div
                                                className={`h-2 rounded-full transition-all ${isExhausted ? 'bg-rose-500' : pct > 75 ? 'bg-orange-500' : 'bg-emerald-500'}`}
                                                style={{ width: `${pct}%` }}
                                            />
                                        </div>

                                        {/* Early Departure Notification Alert */}
                                        {permissionUsage.earlyDeductions && permissionUsage.earlyDeductions.length > 0 && (
                                            <div className={`p-3 mb-3 rounded-lg border text-xs flex items-start gap-2 ${
                                                isMobile ? 'bg-amber-500/10 border-amber-500/20 text-amber-300' : 'bg-amber-100/70 border-amber-300 text-amber-900'
                                            }`}>
                                                <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                                                <div>
                                                    <span className="font-bold">Early Departure Auto-Deductions Active</span>
                                                    <p className="mt-0.5 text-[11px] opacity-90">
                                                        Punches out before completing your required daily shift hours are automatically deducted from your monthly 3h permission pool.
                                                    </p>
                                                </div>
                                            </div>
                                        )}

                                        {/* Per-request usage history */}
                                        {permissionUsage.requests.length > 0 && (
                                            <div className={`mb-3 rounded-lg border overflow-hidden ${
                                                isMobile ? 'border-white/10' : 'border-amber-200'
                                            }`}>
                                                <div className={`px-3 py-1.5 text-[11px] font-black uppercase tracking-widest ${
                                                    isMobile ? 'bg-white/5 text-white/50' : 'bg-amber-100 text-amber-700'
                                                }`}>
                                                    Usage History This Month
                                                </div>
                                                {permissionUsage.requests.map((r: any, idx: number) => {
                                                    const isEarlyDep = r.isEarlyDeparture;
                                                    const durMins = isEarlyDep ? r.earlyMins : getReqDuration(r);
                                                    const dH = Math.floor(durMins / 60);
                                                    const dM = durMins % 60;
                                                    const dateStr = r.startDate
                                                        ? format(new Date(r.startDate.replace(/-/g, '/')), 'dd MMM yyyy')
                                                        : '—';
                                                    const timeRange = isEarlyDep
                                                        ? `${r.permissionTimeRange || 'Permission'} • Left early at ${r.punchOutTime || 'punch-out'} (${r.formattedWorked} worked • ${durMins > 0 ? `-${formatMinutesToHoursOrMins(durMins)} deducted` : '0m (3h Limit Reached)'})`
                                                        : (r.correctionDetails?.punchIn && r.correctionDetails?.punchOut
                                                            ? `${r.correctionDetails.punchIn} – ${r.correctionDetails.punchOut}${
                                                                r.correctionDetails.punchIn2 && r.correctionDetails.punchOut2
                                                                    ? ` & ${r.correctionDetails.punchIn2} – ${r.correctionDetails.punchOut2}`
                                                                    : ''
                                                              }`
                                                            : 'Time not recorded');
                                                    const statusText = isEarlyDep ? (durMins > 0 ? 'Auto-Deducted' : 'Limit Reached') : r.status?.replace(/_/g, ' ');
                                                    const statusColor = isEarlyDep
                                                        ? 'text-amber-600 font-bold'
                                                        : (r.status === 'approved'
                                                            ? 'text-emerald-600'
                                                            : r.status === 'rejected' || r.status === 'cancelled'
                                                            ? 'text-rose-500'
                                                            : 'text-amber-600');
                                                    return (
                                                        <div key={r.id || idx} className={`flex items-center justify-between px-3 py-2 text-xs ${
                                                            idx % 2 === 0
                                                                ? (isMobile ? 'bg-white/3' : 'bg-white')
                                                                : (isMobile ? 'bg-white/5' : 'bg-amber-50/60')
                                                        } ${idx > 0 ? (isMobile ? 'border-t border-white/5' : 'border-t border-amber-100') : ''}`}>
                                                            <div className="flex flex-col gap-0.5">
                                                                <span className="font-bold">{dateStr}</span>
                                                                <span className={`opacity-70 ${isMobile ? '' : 'text-amber-700'}`}>{timeRange}</span>
                                                            </div>
                                                            <div className="flex flex-col items-end gap-0.5">
                                                                <span className="font-black">{dH > 0 ? `${dH}h ` : ''}{dM}m</span>
                                                                <span className={`text-[11px] font-semibold capitalize ${statusColor}`}>
                                                                    {statusText}
                                                                </span>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}

                                        <div className={`text-xs leading-relaxed space-y-2 ${isMobile ? 'opacity-90' : 'text-amber-800'}`}>
                                            {!isExhausted ? (
                                                <p>You have <strong>{remH}h {remM}m remaining</strong> this month. Split it however you like — 1 request or multiple smaller ones.</p>
                                            ) : (
                                                <p className="font-semibold">Your monthly permission pool of <strong>{limitHrs}h</strong> is fully used. No more permissions can be requested this month.</p>
                                            )}
                                            <p className={`p-2.5 rounded-lg border ${isMobile ? 'bg-amber-500/15 border-amber-500/30' : 'bg-amber-100/50 border-amber-200'}`}>
                                                <strong>💡 Note:</strong> The {limitHrs}h pool resets every month. Permissions are a <strong>permitted absence</strong>, not granted leave.
                                            </p>
                                        </div>
                                        {isExhausted && (
                                            <div className="text-[11px] font-black uppercase tracking-widest bg-rose-500/20 p-2 rounded-lg mt-2">
                                                Pool Exhausted. Contact admin for manual permission.
                                            </div>
                                        )}
                                    </div>
                                );
                            })()}

                            {isMobile ? (
                                <div className="space-y-6">
                                    <div className={`grid gap-4 ${['Correction', 'Permission'].includes(watchLeaveType) ? 'grid-cols-1' : 'grid-cols-2'}`}>
                                        <Controller
                                            name="startDate"
                                            control={control}
                                            render={({ field }) => (
                                                <NativeDatePicker
                                                    label={['Correction', 'Permission'].includes(watchLeaveType) ? "Target Date" : "From"}
                                                    value={field.value}
                                                    onChange={(e) => field.onChange(e.target.value)}
                                                    error={errors.startDate?.message}
                                                />
                                            )}
                                        />
                                        {!['Correction', 'Permission'].includes(watchLeaveType) && (
                                            <Controller
                                                name="endDate"
                                                control={control}
                                                render={({ field }) => (
                                                    <NativeDatePicker
                                                        label="To"
                                                        value={field.value}
                                                        onChange={(e) => field.onChange(e.target.value)}
                                                        min={watchStartDate}
                                                        error={errors.endDate?.message}
                                                    />
                                                )}
                                            />
                                        )}
                                    </div>
                                </div>
                            ) : (
                                <div className={`grid gap-4 ${['Correction', 'Permission'].includes(watchLeaveType) ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'}`}>
                                    <Controller 
                                        name="startDate" 
                                        control={control} 
                                        render={({ field }) => (
                                            <DatePicker 
                                                label={['Correction', 'Permission'].includes(watchLeaveType) ? "Date" : "Start Date"} 
                                                id="startDate" 
                                                className="h-12" labelClassName={desktopLabel} requiredIndicator 
                                                value={field.value} 
                                                onChange={field.onChange} 
                                                error={errors.startDate?.message} 
                                            />
                                        )} 
                                    />
                                    {!['Correction', 'Permission'].includes(watchLeaveType) && (
                                        <Controller 
                                            name="endDate" 
                                            control={control} 
                                            render={({ field }) => (
                                                <DatePicker 
                                                    label="End Date" 
                                                    id="endDate" 
                                                className="h-12" labelClassName={desktopLabel} requiredIndicator 
                                                    value={field.value} 
                                                    onChange={field.onChange} 
                                                    error={errors.endDate?.message} 
                                                />
                                            )} 
                                        />
                                    )}
                                </div>
                            )}

                            {/* Desktop: Day option as a segmented toggle, right after the dates it depends on */}
                            {!isMobile && showHalfDayOption && (
                                <div>
                                    <span className={desktopLabel}>Duration</span>
                                    <div role="radiogroup" aria-label="Day option" className="inline-flex p-1 rounded-xl bg-gray-100 border border-gray-200">
                                        {([['full', 'Full Day'], ['half', 'Half Day']] as const).map(([val, text]) => (
                                            <button
                                                key={val}
                                                type="button"
                                                role="radio"
                                                aria-checked={watchDayOption === val}
                                                onClick={() => setValue('dayOption', val, { shouldValidate: true })}
                                                className={`px-5 py-2 text-sm font-semibold rounded-lg transition-all ${watchDayOption === val
                                                    ? 'bg-white text-accent shadow-sm'
                                                    : 'text-gray-500 hover:text-gray-700'}`}
                                            >
                                                {text}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Desktop: request summary (days requested vs balance) */}
                            {!isMobile && requestSummary && (
                                <div className={`flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border px-4 py-3 text-sm ${requestSummary.short
                                    ? 'bg-red-50 border-red-200'
                                    : 'bg-emerald-50/60 border-emerald-100'}`}>
                                    <span className="flex items-center gap-2 text-gray-700">
                                        <CalendarRange className="w-4 h-4 text-accent" />
                                        Requesting <b>{requestSummary.days} day{requestSummary.days === 1 ? '' : 's'}</b>
                                    </span>
                                    {requestSummary.balance !== null && (
                                        <>
                                            <span className="flex items-center gap-2 text-gray-700">
                                                <Wallet className="w-4 h-4 text-accent" />
                                                Balance {isBalanceLoading
                                                    ? <span className="inline-block w-10 h-3.5 bg-emerald-500/20 animate-pulse rounded" />
                                                    : <b>{requestSummary.balance.toFixed(1)}</b>}
                                            </span>
                                            {!isBalanceLoading && (
                                                <span className={`ml-auto font-semibold ${requestSummary.short ? 'text-red-600' : 'text-accent'}`}>
                                                    {requestSummary.short
                                                        ? `Short by ${Math.abs(requestSummary.after).toFixed(1)} day${Math.abs(requestSummary.after) === 1 ? '' : 's'}`
                                                        : `${requestSummary.after.toFixed(1)} left after this`}
                                                </span>
                                            )}
                                        </>
                                    )}
                                </div>
                            )}

                            {['Correction', 'Permission'].includes(watchLeaveType) && (
                                <div className="space-y-5 pt-5 border-t border-emerald-500/10">
                                    {isCorrectionScoped && (
                                        <div>
                                            <p className={isMobile ? 'text-sm font-medium text-muted mb-2' : `${desktopLabel} !mb-2`}>
                                                What needs correcting?<span className="text-red-500 ml-1 font-bold">*</span>
                                            </p>
                                            <div role="radiogroup" aria-label="What needs correcting" className={`grid grid-cols-3 gap-1 p-1 rounded-xl border ${isMobile ? 'bg-[#041b0f] border-emerald-500/15' : 'bg-gray-50 border-gray-200'}`}>
                                                {([
                                                    ['in', 'Punch In', LogIn],
                                                    ['out', 'Punch Out', LogOut],
                                                    ['both', 'Both', Clock],
                                                ] as const).map(([value, label, Icon]) => {
                                                    const active = correctionScope === value;
                                                    return (
                                                        <button
                                                            key={value}
                                                            type="button"
                                                            role="radio"
                                                            aria-checked={active}
                                                            onClick={() => setCorrectionScope(value)}
                                                            className={`flex items-center justify-center gap-2 h-10 rounded-lg text-sm font-semibold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                                                                active
                                                                    ? (isMobile ? 'bg-[#065f46] text-white shadow-sm' : 'bg-white text-emerald-700 shadow-sm ring-1 ring-emerald-500/30')
                                                                    : (isMobile ? 'text-emerald-300/70 hover:text-emerald-200' : 'text-gray-500 hover:text-gray-800')
                                                            }`}
                                                        >
                                                            <Icon className="w-4 h-4" />
                                                            {label}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        <Controller 
                                            name="correctionStatus" 
                                            control={control} 
                                            render={({ field }) => (
                                                <Select
                                                    label="Status"
                                                    {...field}
                                                    error={errors.correctionStatus?.message}
                                                    className={isMobile ? 'pro-select pro-select-arrow' : 'h-12'}
                                                    chevron={!isMobile}
                                                    labelClassName={isMobile ? undefined : desktopSelectLabel}
                                                >
                                                    <option value="Present">Present (Office)</option>
                                                    <option value="Site Visit">Site Visit (Field)</option>
                                                    <option value="W/H">Work From Home</option>
                                                </Select>
                                            )} 
                                        />
                                        {(watch('correctionStatus') === 'Present' || watch('correctionStatus') === 'Site Visit') && (
                                            <div>
                                                <label htmlFor="locationName" className={isMobile ? 'block text-sm font-medium text-muted mb-1' : desktopLabel}>Location / Site Name</label>
                                                <Controller
                                                    name="locationName"
                                                    control={control}
                                                    render={({ field }) => (
                                                        <input 
                                                            {...field} 
                                                            id="locationName"
                                                            placeholder={watch('correctionStatus') === 'Site Visit' ? "e.g. Client Site" : "e.g. Office"}
                                                            className={`w-full h-12 px-4 rounded-xl border focus:ring-2 focus:ring-accent outline-none transition-all ${isMobile ? 'bg-emerald-500/5 border-emerald-500/10 text-primary-text placeholder:text-white/10' : 'bg-white border-gray-200 text-gray-900 placeholder:text-gray-400'}`}
                                                        />
                                                    )}
                                                />
                                            </div>
                                        )}
                                    </div>

                                    {watchLeaveType === 'Permission' && originalLogs && (
                                        <div className="space-y-2 mb-4">
                                            <div className={`p-3 rounded-xl border text-sm flex flex-col md:flex-row md:items-center justify-between gap-2 ${isMobile ? 'bg-amber-500/10 border-amber-500/20 text-amber-100' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
                                                <div>
                                                    <strong>Existing Logs Found:</strong> Punch In: {originalLogs.punchIn} | Punch Out: {originalLogs.punchOut}
                                                    {originalLogs.formattedWorked && (
                                                        <span className="ml-2 font-medium">| Worked: {originalLogs.formattedWorked}</span>
                                                    )}
                                                </div>
                                                <div className="flex flex-col md:flex-row gap-2 items-start md:items-center">
                                                    <div className="font-semibold px-2 py-0.5 rounded-lg bg-amber-500/20 text-amber-700 dark:text-amber-400 text-xs whitespace-nowrap self-start md:self-auto">
                                                        Required: {rules?.minimumHoursFullDay || 9} hrs
                                                    </div>
                                                    {originalLogs.workedMinutes > 0 && originalLogs.workedMinutes < (rules?.minimumHoursFullDay || 9) * 60 && (
                                                        <div className="font-bold px-2 py-0.5 rounded-lg bg-red-500/10 text-red-600 dark:text-red-500 text-xs whitespace-nowrap border border-red-500/20 self-start md:self-auto">
                                                            Shortage: {Math.floor(((rules?.minimumHoursFullDay || 9) * 60 - originalLogs.workedMinutes) / 60)}h {((rules?.minimumHoursFullDay || 9) * 60 - originalLogs.workedMinutes) % 60}m
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                            {(originalLogs.workedMinutes >= (rules?.minimumHoursFullDay || 9) * 60) && (
                                                <div className="p-3 rounded-xl bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-500/20 text-xs font-semibold flex items-center gap-2">
                                                    <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                                    You have already completed the required work hours for the day. You don't need to apply for a Permission or Correction.
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {isCorrectionScoped ? (
                                        <div className={`rounded-2xl border relative overflow-hidden transition-all ${isFetchingLogs ? 'opacity-50 pointer-events-none' : ''} ${isMobile ? 'bg-emerald-500/5 border-emerald-500/15' : 'bg-white border-gray-200'}`}>
                                            {isFetchingLogs && (
                                                <div className="absolute inset-0 flex items-center justify-center z-10">
                                                    <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-accent"></div>
                                                </div>
                                            )}
                                            <div className={`hidden md:grid grid-cols-[140px_1fr_24px_1fr] gap-4 px-5 py-2.5 text-[11px] font-semibold uppercase tracking-wider border-b ${isMobile ? 'text-emerald-300/60 border-emerald-500/10' : 'text-gray-500 bg-gray-50 border-gray-100'}`}>
                                                <span>Punch</span>
                                                <span>As logged</span>
                                                <span />
                                                <span>Corrected to</span>
                                            </div>
                                            {([
                                                { name: 'punchIn' as const, label: 'Punch In', Icon: LogIn, iconClass: 'text-emerald-500', logged: loggedPunchIn, show: showPunchIn },
                                                { name: 'punchOut' as const, label: 'Punch Out', Icon: LogOut, iconClass: 'text-rose-500', logged: loggedPunchOut, show: showPunchOut },
                                            ]).filter(r => r.show).map((r, idx) => (
                                                <Controller
                                                    key={r.name}
                                                    name={r.name}
                                                    control={control}
                                                    render={({ field }) => {
                                                        const changed = !!field.value && field.value !== r.logged;
                                                        const err = errors[r.name]?.message;
                                                        return (
                                                            <div className={`px-5 py-4 ${idx > 0 ? (isMobile ? 'border-t border-emerald-500/10' : 'border-t border-gray-100') : ''}`}>
                                                                <div className="grid grid-cols-[1fr_24px_1fr] md:grid-cols-[140px_1fr_24px_1fr] items-center gap-x-4 gap-y-2">
                                                                    <label htmlFor={`corr-${r.name}`} className={`col-span-3 md:col-span-1 flex items-center gap-2 text-sm font-semibold ${isMobile ? 'text-primary-text' : 'text-gray-800'}`}>
                                                                        <r.Icon className={`w-4 h-4 ${r.iconClass}`} /> {r.label}
                                                                    </label>
                                                                    <div className={`h-11 flex items-center px-3.5 rounded-lg text-sm tabular-nums ${isMobile ? 'bg-[#041b0f] text-emerald-200/70' : 'bg-gray-50 text-gray-500'}`}>
                                                                        {r.logged ? fmt12(hmToMins(r.logged)) : <span className="italic">Not logged</span>}
                                                                    </div>
                                                                    <ArrowRight className={`w-4 h-4 justify-self-center ${changed ? 'text-emerald-500' : (isMobile ? 'text-white/20' : 'text-gray-300')}`} />
                                                                    <input
                                                                        id={`corr-${r.name}`}
                                                                        type="time"
                                                                        {...field}
                                                                        aria-invalid={!!err}
                                                                        onChange={(e) => { userEditedTimesRef.current.add(r.name); field.onChange(e); if (err) clearErrors(r.name); }}
                                                                        className={`w-full h-11 px-3.5 rounded-lg border text-sm font-semibold tabular-nums outline-none transition-all focus:ring-2 focus:ring-accent ${
                                                                            err
                                                                                ? 'border-red-400'
                                                                                : changed
                                                                                    ? (isMobile ? 'border-emerald-400/60 bg-[#041b0f] text-white' : 'border-emerald-400 bg-emerald-50/50 text-gray-900')
                                                                                    : (isMobile ? 'border-emerald-500/20 bg-[#041b0f] text-white' : 'border-gray-200 bg-white text-gray-900')
                                                                        }`}
                                                                    />
                                                                </div>
                                                                {err ? (
                                                                    <p className="mt-1.5 text-xs text-red-500 md:pl-[156px]">{err}</p>
                                                                ) : !changed && r.logged ? (
                                                                    <p className={`mt-1.5 text-xs md:pl-[156px] ${isMobile ? 'text-white/40' : 'text-gray-500'}`}>Same as logged. Enter the correct time.</p>
                                                                ) : null}
                                                            </div>
                                                        );
                                                    }}
                                                />
                                            ))}
                                        </div>
                                    ) : (
                                    <div className={`grid ${showPunchIn && showPunchOut ? 'grid-cols-2' : 'grid-cols-1'} gap-4 p-5 rounded-2xl border relative transition-all ${isFetchingLogs ? 'opacity-50 pointer-events-none' : ''} ${isMobile ? 'bg-emerald-500/5 border-emerald-500/10' : 'bg-gray-50 border-gray-100'}`}>
                                        {isFetchingLogs && (
                                            <div className="absolute inset-0 flex items-center justify-center z-10">
                                                <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-accent"></div>
                                            </div>
                                        )}
                                        {showPunchIn && <Controller 
                                            name="punchIn" 
                                            control={control} 
                                            render={({ field }) => (
                                                <div className="space-y-1">
                                                    <label className="text-xs font-semibold text-muted flex items-center gap-1.5 uppercase tracking-wider">
                                                        <Clock className="w-3.5 h-3.5 text-green-500" /> {watchLeaveType === 'Permission' ? 'Permission Start' : 'Punch In'}
                                                    </label>
                                                    <input type="time" {...field} onChange={(e) => { userEditedTimesRef.current.add('punchIn'); field.onChange(e); if (errors.punchIn) clearErrors('punchIn'); }} className={`w-full p-2.5 rounded-lg border text-sm ${isMobile ? 'bg-[#041b0f] border-emerald-500/20 text-white' : 'bg-white border-gray-200 text-gray-900'}`} />
                                                    {errors.punchIn && <p className="text-xs text-red-500">{errors.punchIn.message}</p>}
                                                </div>
                                            )} 
                                        />}
                                        {showPunchOut && <Controller 
                                            name="punchOut" 
                                            control={control} 
                                            render={({ field }) => (
                                                <div className="space-y-1">
                                                    <label className="text-xs font-semibold text-muted flex items-center gap-1.5 uppercase tracking-wider">
                                                        <Clock className="w-3.5 h-3.5 text-red-500" /> {watchLeaveType === 'Permission' ? 'Permission End' : 'Punch Out'}
                                                    </label>
                                                    <input 
                                                        type="time" 
                                                        {...field} 
                                                        onChange={(e) => { userEditedTimesRef.current.add('punchOut'); field.onChange(e); if (errors.punchOut) clearErrors('punchOut'); }}
                                                        className={`w-full p-2.5 rounded-lg border text-sm ${isMobile ? 'bg-[#041b0f] border-emerald-500/20 text-white' : 'bg-white border-gray-200 text-gray-900'}`} 
                                                    />
                                                    {errors.punchOut && <p className="text-xs text-red-500">{errors.punchOut.message}</p>}
                                                </div>
                                            )} 
                                        />}
                                    </div>
                                    )}

                                    {permissionPlan?.warning && (
                                        <p className={`-mt-1 mb-2 text-xs font-medium flex items-start gap-1.5 ${isMobile ? 'text-red-300' : 'text-red-600'}`}>
                                            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" /> {permissionPlan.warning}
                                        </p>
                                    )}

                                    {isTwoPairSession && (
                                        <div className={`grid grid-cols-2 gap-4 p-5 rounded-2xl border relative transition-all mt-4 ${isMobile ? 'bg-emerald-500/5 border-emerald-500/10' : 'bg-gray-50 border-gray-100'}`}>
                                            <Controller 
                                                name="punchIn2" 
                                                control={control} 
                                                render={({ field }) => (
                                                    <div className="space-y-1">
                                                        <label className="text-xs font-semibold text-muted flex items-center gap-1.5 uppercase tracking-wider">
                                                            <Clock className="w-3.5 h-3.5 text-green-500" /> {watchLeaveType === 'Permission' ? '2nd Half Perm Start' : '2nd Punch In'}
                                                        </label>
                                                        <input type="time" {...field} className={`w-full p-2.5 rounded-lg border text-sm ${isMobile ? 'bg-[#041b0f] border-emerald-500/20 text-white' : 'bg-white border-gray-200 text-gray-900'}`} />
                                                        {errors.punchIn2 && <p className="text-xs text-red-500">{errors.punchIn2.message}</p>}
                                                    </div>
                                                )} 
                                            />
                                            <Controller 
                                                name="punchOut2" 
                                                control={control} 
                                                render={({ field }) => (
                                                    <div className="space-y-1">
                                                        <label className="text-xs font-semibold text-muted flex items-center gap-1.5 uppercase tracking-wider">
                                                            <Clock className="w-3.5 h-3.5 text-red-500" /> {watchLeaveType === 'Permission' ? '2nd Half Perm End' : '2nd Punch Out'}
                                                        </label>
                                                        <input 
                                                            type="time" 
                                                            {...field} 
                                                            className={`w-full p-2.5 rounded-lg border text-sm ${isMobile ? 'bg-[#041b0f] border-emerald-500/20 text-white' : 'bg-white border-gray-200 text-gray-900'}`} 
                                                        />
                                                        {errors.punchOut2 && <p className="text-xs text-red-500">{errors.punchOut2.message}</p>}
                                                    </div>
                                                )} 
                                            />
                                        </div>
                                    )}

                                    {watchLeaveType === 'Permission' && !hasPunchInLog && (
                                        <div className="bg-red-50 text-red-600 p-4 rounded-xl border border-red-200 text-sm font-medium mb-4 flex items-center gap-2">
                                            <CloudOff className="w-5 h-5" />
                                            Please punch in from your office first, then raise a request for permission.
                                        </div>
                                    )}

                                    {watchLeaveType === 'Permission' && (
                                        <div className={`p-6 rounded-2xl border space-y-5 transition-all duration-300 ${
                                            isMobile 
                                                ? 'bg-emerald-500/5 border-emerald-500/10' 
                                                : 'bg-white border-gray-200 shadow-sm'
                                        }`}>
                                            {(() => {
                                                const getMins = (t: string) => { if(!t) return 0; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
                                                const pIn = getMins(watchPunchIn || '00:00');
                                                const pOut = getMins(watchPunchOut || '00:00');
                                                let diff = pOut - pIn;
                                                if(diff < 0) diff += 24 * 60;
                                                
                                                if (isTwoPairSession) {
                                                    const pIn2 = getMins(watchPunchIn2 || '00:00');
                                                    const pOut2 = getMins(watchPunchOut2 || '00:00');
                                                    if (watchPunchIn2 && watchPunchOut2) {
                                                        let diff2 = pOut2 - pIn2;
                                                        if (diff2 < 0) diff2 += 24 * 60;
                                                        diff += diff2;
                                                    }
                                                }
                                                
                                                const sessionHalf = isCorrectionScoped
                                                    ? (correctionScope === 'in' ? 'PUNCH IN' : correctionScope === 'out' ? 'PUNCH OUT' : 'PUNCH IN & OUT')
                                                    : (permissionSession === 'both' ? 'BOTH HALVES' : (permissionSession === 'morning' ? '1ST HALF' : '2ND HALF'));

                                                return (
                                                    <>
                                                        <div className="flex items-center justify-between">
                                                            <div className="flex items-center gap-2.5">
                                                                <div className={`p-1.5 rounded-lg ${isMobile ? 'bg-emerald-500/10' : 'bg-emerald-50'}`}>
                                                                    <Clock className="w-4 h-4 text-emerald-600" />
                                                                </div>
                                                                <h4 className={`font-bold text-sm uppercase tracking-wide ${isMobile ? 'text-primary-text' : 'text-gray-800'}`}>
                                                                    Permission Duration
                                                                </h4>
                                                            </div>
                                                            <div className="flex gap-2">
                                                                <div className={`text-[11px] font-bold px-3 py-1 rounded-full ${
                                                                    sessionHalf === '1ST HALF'
                                                                        ? (isMobile ? 'bg-blue-500/20 text-blue-400' : 'bg-blue-100 text-blue-700')
                                                                        : (isMobile ? 'bg-purple-500/20 text-purple-400' : 'bg-purple-100 text-purple-700')
                                                                }`}>
                                                                    {sessionHalf}
                                                                </div>
                                                                <div className={`text-[11px] font-semibold px-3 py-1 rounded-full ${
                                                                    isMobile 
                                                                        ? 'bg-emerald-500/10 border border-emerald-500/20 text-emerald-400' 
                                                                        : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                                }`}>
                                                                    Max 3 Hours
                                                                </div>
                                                            </div>
                                                        </div>

                                                        <div className="flex flex-col items-center justify-center py-3 space-y-1">
                                                            <div className={`text-4xl font-black tracking-tight ${isMobile ? 'text-emerald-400' : 'text-emerald-600'}`}>
                                                                {Math.floor(diff / 60)}h {diff % 60}m
                                                            </div>
                                                            <p className={`text-xs font-medium uppercase tracking-widest ${isMobile ? 'text-muted/65' : 'text-gray-500'}`}>
                                                                Requested Duration
                                                            </p>
                                                        </div>
                                                        
                                                        {/* Monthly Usage Details */}
                                                        <div className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border ${isMobile ? 'bg-[#041b0f]/50 border-emerald-500/10' : 'bg-gray-50 border-gray-200'}`}>
                                                            <span className={`text-xs font-semibold ${isMobile ? 'text-emerald-400/80' : 'text-gray-500'}`}>
                                                                Used This Month:
                                                            </span>
                                                            <span className={`font-bold text-sm px-2 py-0.5 rounded border ${
                                                                isMobile ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/20' : 'bg-white text-emerald-700 border-emerald-200'
                                                            }`}>
                                                                {Math.floor(permissionUsage.usedMins / 60)}h {permissionUsage.usedMins % 60}m / {permissionUsage.limitHrs || 3}h
                                                            </span>
                                                        </div>
                                                    </>
                                                );
                                            })()}
                                        </div>
                                    )}

                                    {watchLeaveType === 'Correction' && (() => {
                                        const rawIn = watch('punchIn');
                                        const rawOut = watch('punchOut');
                                        const hasBothPunches = !!rawIn && !!rawOut;
                                        let mins = hasBothPunches ? hmToMins(rawOut!) - hmToMins(rawIn!) : 0;
                                        if (mins < 0) mins += 24 * 60;
                                        if (watchIncludeBreak && watchBreakIn && watchBreakOut) {
                                            let b = hmToMins(watchBreakOut) - hmToMins(watchBreakIn);
                                            if (b < 0) b += 24 * 60;
                                            mins -= b;
                                        }
                                        mins = Math.max(mins, 0);
                                        const requiredHrs = rules?.minimumHoursFullDay || 9;
                                        const requiredMins = requiredHrs * 60;
                                        const pct = Math.min(100, Math.round((mins / requiredMins) * 100));
                                        const meets = mins >= requiredMins;
                                        const fmtDur = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
                                        const muted = isMobile ? 'text-emerald-200/60' : 'text-gray-500';
                                        return (
                                            <div className={`rounded-2xl border ${isMobile ? 'bg-emerald-500/5 border-emerald-500/15' : 'bg-white border-gray-200'}`}>
                                                <div className="p-5 space-y-4">
                                                    <div className="flex items-end justify-between gap-4">
                                                        <div>
                                                            <p className={`text-xs font-semibold uppercase tracking-wider ${muted}`}>Hours after correction</p>
                                                            <p className={`mt-1 text-3xl font-bold tabular-nums tracking-tight ${hasBothPunches ? (isMobile ? 'text-white' : 'text-gray-900') : (isMobile ? 'text-white/30' : 'text-gray-300')}`}>
                                                                {hasBothPunches ? fmtDur(mins) : '—'}
                                                            </p>
                                                        </div>
                                                        <div className="text-right">
                                                            <p className={`text-xs font-semibold uppercase tracking-wider ${muted}`}>Required</p>
                                                            <p className={`mt-1 text-base font-semibold tabular-nums ${isMobile ? 'text-white' : 'text-gray-800'}`}>{requiredHrs}h</p>
                                                        </div>
                                                    </div>
                                                    {hasBothPunches ? (
                                                        <div className="space-y-2">
                                                            <div className={`h-2 rounded-full overflow-hidden ${isMobile ? 'bg-white/10' : 'bg-gray-100'}`}>
                                                                <div className={`h-full rounded-full transition-all duration-500 ${meets ? 'bg-emerald-500' : 'bg-amber-400'}`} style={{ width: `${pct}%` }} />
                                                            </div>
                                                            <p className={`text-xs font-medium flex items-center gap-1.5 ${meets ? 'text-emerald-600' : 'text-amber-600'}`}>
                                                                {meets
                                                                    ? <><CheckCircle2 className="w-3.5 h-3.5" /> Meets the required hours</>
                                                                    : <><AlertTriangle className="w-3.5 h-3.5" /> Short by {fmtDur(requiredMins - mins)}</>}
                                                            </p>
                                                        </div>
                                                    ) : (
                                                        <p className={`text-xs leading-relaxed ${muted}`}>
                                                            Only the {correctionScope === 'in' ? 'punch in' : 'punch out'} is being corrected. Hours are worked out once the day has both a punch in and a punch out.
                                                        </p>
                                                    )}
                                                </div>
                                                <div className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3 border-t text-xs ${isMobile ? 'border-emerald-500/10' : 'border-gray-100 bg-gray-50/60 rounded-b-2xl'}`}>
                                                    <span className={muted}>
                                                        {originalLogs?.formattedWorked ? <>Logged so far: <b className={isMobile ? 'text-white/80' : 'text-gray-700'}>{originalLogs.formattedWorked}</b></> : 'No complete punch pair logged'}
                                                    </span>
                                                    <span className={muted}>
                                                        Corrections this month: <b className={isMobile ? 'text-white/80' : 'text-gray-700'}>{correctionUsage.used} / {correctionUsage.limit}</b>
                                                    </span>
                                                </div>
                                            </div>
                                        );
                                    })()}

                                    {/* ─── Regularization Panel ─── */}
                                    {watchLeaveType === 'Regularization' && (() => {
                                        const getMins = (t: string) => { const [h, m] = (t || '00:00').split(':').map(Number); return h * 60 + m; };
                                        const foh = rules?.fixedOfficeHours;
                                        const requiredMins = foh
                                            ? Math.max(getMins(foh.checkOutTime) - getMins(foh.checkInTime), 0)
                                            : 8 * 60;
                                        const actualMins = Math.max(getMins(watchPunchOut) - getMins(watchPunchIn), 0);
                                        const shortfallMins = Math.max(requiredMins - actualMins, 0);
                                        const fmtH = (m: number) => `${Math.floor(m / 60)}h ${m % 60}m`;
                                        const isShortfall = shortfallMins > 0;
                                        return (
                                            <div className={`p-6 rounded-2xl border space-y-5 transition-all duration-300 ${isMobile ? 'bg-amber-500/5 border-amber-500/10' : 'bg-amber-50 border-amber-200 shadow-sm'}`}>
                                                <div className="flex items-center justify-between">
                                                    <div className="flex items-center gap-2.5">
                                                        <div className={`p-1.5 rounded-lg ${isMobile ? 'bg-amber-500/10' : 'bg-amber-100'}`}>
                                                            <Clock className="w-4 h-4 text-amber-600" />
                                                        </div>
                                                        <h4 className={`font-bold text-sm uppercase tracking-wide ${isMobile ? 'text-amber-300' : 'text-amber-800'}`}>
                                                            Hours Shortfall Summary
                                                        </h4>
                                                    </div>
                                                    <div className={`text-[11px] font-semibold px-3 py-1 rounded-full ${isShortfall ? (isMobile ? 'bg-rose-500/10 border border-rose-500/20 text-rose-400' : 'bg-rose-100 text-rose-700 border border-rose-200') : (isMobile ? 'bg-green-500/10 border border-green-500/20 text-green-400' : 'bg-green-100 text-green-700 border border-green-200')}`}>
                                                        {isShortfall ? `⚠ Short by ${fmtH(shortfallMins)}` : '✓ Hours Complete'}
                                                    </div>
                                                </div>

                                                {/* Stats Row */}
                                                <div className={`grid grid-cols-3 gap-3 rounded-xl border p-4 ${isMobile ? 'bg-[#041b0f]/50 border-amber-500/10' : 'bg-white border-amber-100'}`}>
                                                    {[
                                                        { label: 'Required', value: fmtH(requiredMins), color: isMobile ? 'text-gray-300' : 'text-gray-800' },
                                                        { label: 'Worked', value: fmtH(actualMins), color: isMobile ? 'text-emerald-400' : 'text-emerald-700' },
                                                        { label: 'Shortfall', value: fmtH(shortfallMins), color: isShortfall ? (isMobile ? 'text-rose-400' : 'text-rose-600') : (isMobile ? 'text-green-400' : 'text-green-600') }
                                                    ].map(stat => (
                                                        <div key={stat.label} className="flex flex-col items-center gap-1 text-center">
                                                            <span className={`text-[11px] font-semibold uppercase tracking-wider ${isMobile ? 'opacity-50 text-gray-500' : 'text-gray-500'}`}>{stat.label}</span>
                                                            <span className={`font-black text-lg ${stat.color}`}>{stat.value}</span>
                                                        </div>
                                                    ))}
                                                </div>

                                                {/* Punch times row */}
                                                <div className={`flex items-center justify-between gap-2 px-4 py-3 rounded-xl border ${isMobile ? 'bg-[#041b0f]/40 border-amber-500/10 text-xs' : 'bg-white border-amber-100 text-xs'}`}>
                                                    {[
                                                        { label: 'Punch In', value: watchPunchIn || '--:--', color: isMobile ? 'text-cyan-400' : 'text-cyan-700' },
                                                        { label: '→', value: null },
                                                        { label: 'Punch Out', value: watchPunchOut || '--:--', color: isMobile ? 'text-emerald-400' : 'text-emerald-700' }
                                                    ].map((item, i) => item.value === null
                                                        ? <span key={i} className={`text-lg font-bold ${isMobile ? 'opacity-30' : 'text-gray-300'}`}>→</span>
                                                        : (
                                                            <div key={i} className="flex flex-col items-center gap-1">
                                                                <span className={`text-[11px] font-semibold uppercase tracking-wider ${isMobile ? 'opacity-50' : 'text-gray-500'}`}>{item.label}</span>
                                                                <span className={`font-bold text-sm px-3 py-1 rounded-lg border ${isMobile ? 'border-amber-500/20 bg-amber-500/10' : 'border-gray-200 bg-gray-50'} ${item.color}`}>{item.value}</span>
                                                            </div>
                                                        )
                                                    )}
                                                </div>

                                                <p className={`text-xs leading-relaxed ${isMobile ? 'text-amber-300/70' : 'text-amber-700'}`}>
                                                    ℹ️ This request will be sent to your manager for approval. Please explain the reason for the shortfall in the field below.
                                                </p>
                                            </div>
                                        );
                                    })()}

                                    <div className="space-y-3 pt-4 border-t border-emerald-500/10">
                                        <div className="flex items-center gap-2">
                                            <input 
                                                type="checkbox" 
                                                id="includeSite" 
                                                {...register('includeSite')} 
                                                className="w-4 h-4 rounded border-gray-300 text-blue-500 focus:ring-blue-500"
                                            />
                                            <label htmlFor="includeSite" className="text-sm font-medium text-primary-text">Include Site Visit?</label>
                                        </div>

                                        {watch('includeSite') && (
                                            <div className="space-y-4">
                                                {siteVisitFields.map((field, index) => (
                                                    <div key={field.id} className={`grid grid-cols-[1fr_1fr_auto] gap-4 p-5 rounded-2xl border items-start ${isMobile ? 'bg-blue-500/5 border-blue-500/20' : 'bg-blue-50 border-blue-100'}`}>
                                                        <Controller 
                                                            name={`siteVisits.${index}.in`} 
                                                            control={control} 
                                                            render={({ field }) => (
                                                                <div className="space-y-1">
                                                                    <label className="text-xs font-semibold text-muted uppercase tracking-wider flex items-center gap-1">
                                                                        <Clock className="w-3.5 h-3.5 text-blue-500" /> Site In
                                                                    </label>
                                                                    <input type="time" {...field} className={`w-full p-2.5 rounded-lg border text-sm ${isMobile ? 'bg-[#041b0f] border-emerald-500/20 text-white' : 'bg-white border-gray-200 text-gray-900'}`} />
                                                                    {errors.siteVisits?.[index]?.in && <p className="text-xs text-red-500">{errors.siteVisits[index]?.in?.message}</p>}
                                                                </div>
                                                            )} 
                                                        />
                                                        <Controller 
                                                            name={`siteVisits.${index}.out`} 
                                                            control={control} 
                                                            render={({ field }) => (
                                                                <div className="space-y-1">
                                                                    <label className="text-xs font-semibold text-muted uppercase tracking-wider flex items-center gap-1">
                                                                        <Clock className="w-3.5 h-3.5 text-blue-500" /> Site Out
                                                                    </label>
                                                                    <input type="time" {...field} className={`w-full p-2.5 rounded-lg border text-sm ${isMobile ? 'bg-[#041b0f] border-emerald-500/20 text-white' : 'bg-white border-gray-200 text-gray-900'}`} />
                                                                    {errors.siteVisits?.[index]?.out && <p className="text-xs text-red-500">{errors.siteVisits[index]?.out?.message}</p>}
                                                                </div>
                                                            )} 
                                                        />
                                                        {siteVisitFields.length > 1 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => removeSiteVisit(index)}
                                                                className="mt-6 p-2.5 text-red-500 hover:bg-red-50 rounded-lg transition-colors"
                                                                title="Remove Visit"
                                                            >
                                                                <X className="w-4 h-4" />
                                                            </button>
                                                        )}
                                                    </div>
                                                ))}
                                                <div className="flex justify-start">
                                                    <Button
                                                        type="button"
                                                        variant="outline"
                                                        onClick={() => appendSiteVisit({ in: '10:00', out: '17:00' })}
                                                        className="w-fit border-dashed border-2 text-blue-600 hover:bg-blue-50"
                                                    >
                                                        + Add Another Site Visit
                                                    </Button>
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    <div className="space-y-3 pt-4 border-t border-emerald-500/10">
                                        <div className="flex items-center gap-2">
                                            <input 
                                                type="checkbox" 
                                                id="includeBreak" 
                                                {...register('includeBreak')} 
                                                className="w-4 h-4 rounded border-gray-300 text-accent focus:ring-accent"
                                            />
                                            <label htmlFor="includeBreak" className="text-sm font-medium text-primary-text">Include Lunch Break?</label>
                                        </div>

                                        {watch('includeBreak') && (
                                            <div className={`grid grid-cols-2 gap-4 p-5 rounded-2xl border ${isMobile ? 'bg-orange-500/5 border-orange-500/20' : 'bg-orange-50 border-orange-100'}`}>
                                                <Controller 
                                                    name="breakIn" 
                                                    control={control} 
                                                    render={({ field }) => (
                                                        <div className="space-y-1">
                                                            <label className="text-xs font-semibold text-muted uppercase tracking-wider">Break In</label>
                                                            <input type="time" {...field} className={`w-full p-2.5 rounded-lg border text-sm ${isMobile ? 'bg-[#041b0f] border-emerald-500/20 text-white' : 'bg-white border-gray-200 text-gray-900'}`} />
                                                            {errors.breakIn && <p className="text-xs text-red-500">{errors.breakIn.message}</p>}
                                                        </div>
                                                    )} 
                                                />
                                                <Controller 
                                                    name="breakOut" 
                                                    control={control} 
                                                    render={({ field }) => (
                                                        <div className="space-y-1">
                                                            <label className="text-xs font-semibold text-muted uppercase tracking-wider">Break Out</label>
                                                            <input type="time" {...field} className={`w-full p-2.5 rounded-lg border text-sm ${isMobile ? 'bg-[#041b0f] border-emerald-500/20 text-white' : 'bg-white border-gray-200 text-gray-900'}`} />
                                                            {errors.breakOut && <p className="text-xs text-red-500">{errors.breakOut.message}</p>}
                                                        </div>
                                                    )} 
                                                />
                                            </div>
                                        )}
                                    </div>

                                    {(userCategory === 'field' || userCategory === 'site') && (
                                        <div className="space-y-3 pt-4 border-t border-emerald-500/10">
                                            <div className="flex items-center gap-2">
                                                <input 
                                                    type="checkbox" 
                                                    id="includeSiteOt" 
                                                    {...register('includeSiteOt')} 
                                                    className="w-4 h-4 rounded border-gray-300 text-purple-600 focus:ring-purple-600"
                                                />
                                                <label htmlFor="includeSiteOt" className="text-sm font-medium text-primary-text">Include Site Overtime?</label>
                                            </div>

                                            {watch('includeSiteOt') && (
                                                <div className={`grid grid-cols-2 gap-4 p-5 rounded-2xl border ${isMobile ? 'bg-purple-500/5 border-purple-500/20' : 'bg-purple-50 border-purple-100'}`}>
                                                    <Controller 
                                                        name="siteOtIn" 
                                                        control={control} 
                                                        render={({ field }) => (
                                                            <div className="space-y-1">
                                                                <label className="text-xs font-semibold text-muted uppercase tracking-wider flex items-center gap-1">
                                                                    <Clock className="w-3.5 h-3.5 text-purple-500" /> Site OT In
                                                                </label>
                                                                <input type="time" {...field} className={`w-full p-3 rounded-xl border text-sm outline-none ${isMobile ? 'bg-[#041b0f] border-emerald-500/20 text-white' : 'bg-white border-gray-200 text-gray-900'}`} />
                                                                {errors.siteOtIn && <p className="text-xs text-red-500">{errors.siteOtIn.message}</p>}
                                                            </div>
                                                        )} 
                                                    />
                                                    <Controller 
                                                        name="siteOtOut" 
                                                        control={control} 
                                                        render={({ field }) => (
                                                            <div className="space-y-1">
                                                                <label className="text-xs font-semibold text-muted uppercase tracking-wider flex items-center gap-1">
                                                                    <Clock className="w-3.5 h-3.5 text-purple-500" /> Site OT Out
                                                                </label>
                                                                <input type="time" {...field} className={`w-full p-3 rounded-xl border text-sm outline-none ${isMobile ? 'bg-[#041b0f] border-emerald-500/20 text-white' : 'bg-white border-gray-200 text-gray-900'}`} />
                                                                {errors.siteOtOut && <p className="text-xs text-red-500">{errors.siteOtOut.message}</p>}
                                                            </div>
                                                        )} 
                                                    />
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            )}

                            {watchLeaveType === 'Blue Leave Work' && (
                                <div className={`p-4 rounded-xl border ${isMobile ? 'bg-amber-500/10 border-amber-500/20' : 'bg-amber-50 border-amber-200'}`}>
                                    <div className="flex items-start gap-3">
                                        <div className="shrink-0 mt-0.5">
                                            <svg className="w-5 h-5 text-amber-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M12 3a9 9 0 110 18A9 9 0 0112 3z" />
                                            </svg>
                                        </div>
                                        <div>
                                            <h4 className={`text-sm font-medium ${isMobile ? 'text-amber-400' : 'text-amber-800'}`}>Comp Off Expiry Notice</h4>
                                            <p className={`mt-1 text-xs ${isMobile ? 'text-amber-400/80' : 'text-amber-700'}`}>
                                                Any Comp Off earned from working on a Blue Leave must be used within this current month. It will NOT carry forward to the next month and will automatically expire.
                                            </p>
                                            <div className="mt-3 flex items-center gap-2">
                                                <input 
                                                    type="checkbox" 
                                                    id="compOffAgreement" 
                                                    {...register('compOffAgreement')} 
                                                    className="w-4 h-4 rounded border-amber-300 text-amber-600 focus:ring-amber-500"
                                                />
                                                <label htmlFor="compOffAgreement" className={`text-sm font-bold ${isMobile ? 'text-amber-300' : 'text-amber-900'}`}>
                                                    I agree and understand the expiry terms.
                                                </label>
                                            </div>
                                            {errors.compOffAgreement && <p className="mt-1 text-xs text-red-500 font-bold">{errors.compOffAgreement.message}</p>}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {watchLeaveType !== 'Pink Leave' && (
                                <div className={isMobile ? 'space-y-3' : ''}>
                                    <label htmlFor="leave-reason" className={isMobile ? 'block text-sm font-medium text-muted mb-2 tracking-wide uppercase text-[11px] font-black' : desktopLabel}>
                                        {watchLeaveType === 'Correction' ? 'Reason for requesting Correction' : isMobile ? `Reason for applying ${getLeaveTypeDisplay(watchLeaveType)}` : 'Reason'}
                                        {!isMobile && <span className="text-red-500 ml-1 font-bold">*</span>}
                                    </label>
                                    <textarea 
                                        id="leave-reason"
                                        {...register('reason')} 
                                        rows={4} 
                                        placeholder={isMobile ? 'Please provide details about your leave request...' : reasonPlaceholder}
                                        className={isMobile
                                            ? `w-full p-5 rounded-2xl border text-primary-text focus:ring-2 focus:ring-accent outline-none transition-all bg-emerald-500/5 border-emerald-500/10 placeholder:text-white/10 ${errors.reason ? 'border-red-500' : ''}`
                                            : `form-input min-h-[112px] resize-y leading-relaxed ${errors.reason ? 'form-input--error' : ''}`} 
                                    />
                                    <div className="mt-1.5 flex items-start justify-between gap-3">
                                        {errors.reason ? <p className="text-xs text-red-500 font-bold">{errors.reason.message}</p> : <span />}
                                        {!isMobile && (
                                            <span className={`shrink-0 text-xs ${reasonLength >= 10 ? 'text-accent' : 'text-gray-500'}`}>
                                                {reasonLength < 10 ? `${10 - reasonLength} more character${10 - reasonLength === 1 ? '' : 's'} needed` : `${reasonLength} characters`}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            )}

                            {watchLeaveType === 'Sick' && (
                                <div className={`p-4 rounded-xl border ${isMobile ? 'bg-red-500/10 border-red-500/20' : 'bg-red-50 border-red-200'}`}>
                                    <div className="flex items-start gap-3">
                                        <div className="shrink-0 mt-0.5">
                                            <svg className="w-5 h-5 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M12 3a9 9 0 110 18A9 9 0 0112 3z" />
                                            </svg>
                                        </div>
                                        <div className="space-y-1">
                                            <p className={`text-sm font-black uppercase tracking-wide ${isMobile ? 'text-red-400' : 'text-red-700'}`}>
                                                ⚠ Doctor Certificate Required
                                            </p>
                                            <p className={`text-xs leading-relaxed ${isMobile ? 'text-red-300/80' : 'text-red-600'}`}>
                                                A doctor's certificate or prescription <strong>must be attached</strong> when submitting a Sick Leave request.
                                                Requests without a certificate will not be accepted.
                                            </p>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {showDoctorCertUpload && (
                                <div className="pt-4 border-t border-emerald-500/10">
                                    <Controller 
                                        name="doctorCertificate" 
                                        control={control} 
                                        render={({ field, fieldState }) => (
                                            <UploadDocument 
                                                label="Doctor's Certificate (Required)"
                                                file={field.value} 
                                                onFileChange={field.onChange} 
                                                error={fieldState.error?.message} 
                                                allowCapture 
                                                purpose="leave"
                                            />
                                        )} 
                                    />
                                </div>
                            )}
                        </div>

                        <div className={`flex items-center gap-3 ${isMobile ? 'pb-36 pt-4' : 'pt-6 border-t border-gray-100 justify-end'}`}>
                            <Button 
                                type="button" 
                                variant={isMobile ? 'danger' : 'secondary'} 
                                onClick={() => navigate(-1)} 
                                disabled={isSubmitting} 
                                className={`flex-1 md:flex-none md:w-36 ${isMobile ? 'rounded-xl font-bold py-3.5' : ''}`}
                            >
                                Cancel
                            </Button>
                            <Button 
                                type="submit" 
                                form="leave-form" 
                                isLoading={isSubmitting} 
                                disabled={
                                    isSubmitting || 
                                    (watchLeaveType === 'Correction' && !isAdminUser && correctionUsage.enabled && correctionUsage.used >= correctionUsage.limit) || 
                                    (watchLeaveType === 'Permission' && !isAdminUser && permissionUsage.enabled && permissionUsage.usedMins >= (permissionUsage.limitHrs || 3) * 60)
                                }
                                className={`flex-1 md:flex-none ${isMobile ? 'md:w-36' : 'md:min-w-[9rem] md:px-6'} ${isMobile ? 'bg-[#065f46] hover:bg-[#044e39] text-white font-bold rounded-xl py-3.5 shadow-lg shadow-[#065f46]/30 border border-white/10' : ''}`}
                            >
                                {isEditMode ? 'Update' : isMobile ? 'Submit' : submitText}
                            </Button>
                        </div>

                    </form>
                </div>
            </div>
        </div>
    );
};

export default ApplyLeave;
