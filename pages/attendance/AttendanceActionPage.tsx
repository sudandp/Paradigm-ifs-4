import { useDialog } from '../../hooks/useDialog';
import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import Button from '../../components/ui/Button';
import Toast from '../../components/ui/Toast';
import Modal from '../../components/ui/Modal';
import { LogIn, LogOut, Clock, Coffee, X, CloudOff, Bell, Volume2, MoveLeft, Phone, Send, CheckCircle2, AlertCircle } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { format } from 'date-fns';
import SmartFieldReportModal from '../../components/attendance/SmartFieldReportModal';
import LocationPermissionModal from '../../components/attendance/LocationPermissionModal';
import { ensurePermission } from '../../components/permissions/PermissionPrompt';
import { lookupByPasscode } from '../../services/gateApi';
import { isDeviceTimeSpoofed } from '../../utils/timeUtils';
import { getCurrentDevice, isDeviceAuthorized, registerDevice } from '../../services/deviceService';
import { DeviceType } from '../../types';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { api } from '../../services/api';
import { supabase } from '../../services/supabase';
import { dispatchNotificationFromRules } from '../../services/notificationService';
import { withTimeout } from '../../utils/async';

/**
 * A pre-punch step (location prompt, device checks, the punch itself) took too long. Each step is
 * capped so the button shows a clear error instead of spinning forever (seen on laptops, where
 * location or device lookups can stall).
 */
class PunchStepTimeout extends Error {}
const PUNCH_TIMEOUT_MSG = 'Taking longer than expected. Please check your attendance status before trying again.';
const punchStep = <T,>(p: PromiseLike<T>, ms: number, message: string): Promise<T> => {
    const marker = `__punch_timeout__${message}`;
    return withTimeout(p, ms, marker).catch((e: any) => {
        if (e?.message === marker) throw new PunchStepTimeout(message);
        throw e;
    });
};

// ─── Break duration presets (minutes) ────────────────────────────────────────
const PRESETS = [
    { mins: 5,  label: '5',  desc: 'min' },
    { mins: 10, label: '10', desc: 'min' },
    { mins: 15, label: '15', desc: 'min' },
    { mins: 20, label: '20', desc: 'min' },
    { mins: 30, label: '30', desc: 'min' },
    { mins: 45, label: '45', desc: 'min' },
    { mins: 60, label: '60', desc: 'min' },
];

// ─── Circular Dial Component ─────────────────────────────────────────────────
const AlarmDial: React.FC<{
    selectedIndex: number;
    onSelect: (i: number) => void;
    isLightMode?: boolean;
}> = ({ selectedIndex, onSelect, isLightMode = false }) => {
    const size = 240;
    const cx = size / 2;
    const cy = size / 2;
    const radius = 95;
    const dotRadius = 18;
    const total = PRESETS.length;

    // Progress arc
    const progress = (selectedIndex + 1) / total;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference * (1 - progress);

    return (
        <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
            <svg width={size} height={size} className="absolute inset-0">
                {/* Background ring */}
                <circle cx={cx} cy={cy} r={radius} fill="none" stroke="rgba(16,185,129,0.08)" strokeWidth="3" />
                {/* Progress arc */}
                <circle
                    cx={cx} cy={cy} r={radius}
                    fill="none"
                    stroke="url(#dialGrad)"
                    strokeWidth="4"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={offset}
                    transform={`rotate(-90 ${cx} ${cy})`}
                    className="transition-all duration-500 ease-out"
                />
                {/* Tick marks */}
                {PRESETS.map((_, i) => {
                    const angle = (i / total) * 360 - 90;
                    const rad = (angle * Math.PI) / 180;
                    const tx = cx + (radius + 16) * Math.cos(rad);
                    const ty = cy + (radius + 16) * Math.sin(rad);
                    const ix = cx + radius * Math.cos(rad);
                    const iy = cy + radius * Math.sin(rad);
                    return (
                        <line key={i} x1={ix} y1={iy} x2={tx} y2={ty}
                            stroke={i <= selectedIndex ? 'rgba(16,185,129,0.6)' : (isLightMode ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.08)')}
                            strokeWidth="2" strokeLinecap="round"
                        />
                    );
                })}
                {/* Preset dots around the dial */}
                {PRESETS.map((p, i) => {
                    const angle = (i / total) * 360 - 90;
                    const rad = (angle * Math.PI) / 180;
                    const dx = cx + radius * Math.cos(rad);
                    const dy = cy + radius * Math.sin(rad);
                    const isActive = i === selectedIndex;
                    return (
                        <g key={i} onClick={() => onSelect(i)} style={{ cursor: 'pointer' }}>
                            <circle cx={dx} cy={dy} r={isActive ? dotRadius : 14}
                                fill={isActive ? 'rgba(16,185,129,0.9)' : (isLightMode ? 'rgba(0,0,0,0.04)' : 'rgba(255,255,255,0.06)')}
                                stroke={isActive ? 'rgba(52,211,153,0.8)' : (isLightMode ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.1)')}
                                strokeWidth={isActive ? 2 : 1}
                                className="transition-all duration-300"
                            />
                            <text x={dx} y={dy + 1} textAnchor="middle" dominantBaseline="middle"
                                fill={isActive ? '#fff' : (isLightMode ? '#94a3b8' : '#64748b')}
                                fontSize={isActive ? '10' : '8'}
                                fontWeight="900"
                                style={{ pointerEvents: 'none' }}
                            >
                                {p.label}
                            </text>
                        </g>
                    );
                })}
                <defs>
                    <linearGradient id="dialGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                        <stop offset="0%" stopColor="#059669" />
                        <stop offset="100%" stopColor="#34d399" />
                    </linearGradient>
                </defs>
            </svg>

            {/* Center display */}
            <div className="relative z-10 flex flex-col items-center">
                <motion.div
                    key={selectedIndex}
                    initial={{ scale: 0.8, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ type: 'spring', damping: 15, stiffness: 300 }}
                    className="flex items-baseline gap-1"
                >
                    <span className={`text-5xl font-black tabular-nums tracking-tight ${isLightMode ? 'text-gray-900' : 'text-white'}`}>
                        {PRESETS[selectedIndex].label}
                    </span>
                    <span className={`text-lg font-bold ${isLightMode ? 'text-emerald-600' : 'text-emerald-400/70'}`}>
                        {PRESETS[selectedIndex].desc}
                    </span>
                </motion.div>
                <p className={`text-[11px] font-semibold uppercase tracking-widest mt-1 ${isLightMode ? 'text-gray-500' : 'text-slate-500'}`}>
                    Reminder interval
                </p>
            </div>
        </div>
    );
};

const AttendanceActionPage: React.FC = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const { toggleCheckInStatus, geofencingSettings, fetchGeofencingSettings, isOffline, hasActiveOpenSession, previousDaySessionInfo } = useAuthStore();
    // Missed punch-out: a reason is required before closing a session left open from a previous day.
    const [missedReason, setMissedReason] = useState('');
    const [isMissedReasonOpen, setIsMissedReasonOpen] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'warning' | 'info' } | null>(null);
    const [isReportModalOpen, setIsReportModalOpen] = useState(false);
    const [isLocationModalOpen, setIsLocationModalOpen] = useState(false);
    const [locationErrorMessage, setLocationErrorMessage] = useState<string | null>(null);
    const [breakInterval, setBreakInterval] = useState<number>(() => useAuthStore.getState().breakReminderInterval || 15);
    const [selectedIdx, setSelectedIdx] = useState(() => {
        const stored = useAuthStore.getState().breakReminderInterval || 15;
        const idx = PRESETS.findIndex(p => p.mins === stored);
        return idx >= 0 ? idx : 2;
    });
    
    const [isAlarmEnabled, setIsAlarmEnabled] = useState(true);
    const [alarmVolume, setAlarmVolume] = useState(70);
    const [isSnoozeEnabled, setIsSnoozeEnabled] = useState(false);
    const [usePasscodeFallback, setUsePasscodeFallback] = useState(false);
    const usePasscodeFallbackDialogRef = useDialog(!!usePasscodeFallback, () => setUsePasscodeFallback(false));
    const [passcode, setPasscode] = useState('');
    const [isVerifyingPasscode, setIsVerifyingPasscode] = useState(false);
    const [isVerified, setIsVerified] = useState(false);

    useEffect(() => {
        const init = async () => {
            if (!geofencingSettings) await fetchGeofencingSettings();
            try {
                const { getPrecisePosition } = await import('../../utils/locationUtils');
                getPrecisePosition(150, 15000, { prompt: false }).catch(() => { /* warm-up only: no prompt, ignore rejection */ });
            } catch {
                /* ignore warm-up import error */
            }
        };
        init();
    }, [geofencingSettings, fetchGeofencingSettings]);

    const query = new URLSearchParams(location.search);
    const workType = query.get('workType') as 'office' | 'field' | 'site-ot' || 'office';
    const isCheckIn = location.pathname.includes('check-in');
    const isBreakIn = location.pathname.includes('break-in');
    const isBreakOut = location.pathname.includes('break-out');
    const actionParam = query.get('action') || query.get('forcedType');
    const bypassReport = query.get('bypassReport') === 'true';
    // sessionDate is passed when closing a missed previous-day session (e.g. '2026-07-10')
    // We only use 23:59:00 if explicitly marked as a missed stale session (>48h).
    // For active cross-midnight sessions, checkout timestamp is the current real time (now).
    const sessionDate = query.get('sessionDate');
    const isMissedStaleSession = query.get('isMissed') === 'true';
    const overrideTimestamp = (sessionDate && isMissedStaleSession)
        ? new Date(`${sessionDate}T23:59:00`).toISOString()
        : undefined;
    
    let action = isCheckIn 
        ? (workType === 'field' ? 'Regular Duty Check In' : (workType === 'site-ot' ? 'Site Duty Check In' : 'Punch In')) 
        : (workType === 'field' ? 'Regular Duty Check Out' : (workType === 'site-ot' ? 'Site Duty Check Out' : 'Punch Out'));
    if (isBreakIn) action = 'Break In';
    if (isBreakOut) action = 'Break Out';
    if (actionParam === 'site-ot-in') action = 'Site Duty Check In';
    if (actionParam === 'site-ot-out') action = 'Site Duty Check Out';
    if (actionParam === 'site-in') action = 'Regular Duty Check In';
    if (actionParam === 'site-out') action = 'Regular Duty Check Out';

    const Icon = (isCheckIn || isBreakIn || isBreakOut) ? LogIn : LogOut;
    let iconBgColor = isCheckIn ? 'bg-emerald-500/15' : 'bg-rose-500/15';
    let iconColor = isCheckIn ? 'text-emerald-400' : 'text-rose-400';
    if (isBreakIn) { iconBgColor = 'bg-emerald-500/15'; iconColor = 'text-emerald-400'; }
    else if (isBreakOut) { iconBgColor = 'bg-amber-500/15'; iconColor = 'text-amber-400'; }
    else if (actionParam?.includes('site-ot')) { iconBgColor = 'bg-indigo-500/15'; iconColor = 'text-indigo-400'; }

    // Accent color system based on action type
    const accentColor = isBreakIn ? 'emerald' : isBreakOut ? 'amber' : actionParam?.includes('site-ot') ? 'indigo' : isCheckIn ? 'emerald' : 'rose';

    const requiresVerification = false;

    // Punch-out that closes a session started on an earlier date and running 16h+ (a forgotten
    // punch-out, not a night shift): ask why before punching out. Sessions over 48h use the
    // separate missed-session modal on the profile page.
    const MISSED_REASON_MIN_HOURS = 16;
    const MISSED_REASON_MIN_CHARS = 10;
    const isPunchOutAction = !isCheckIn && !isBreakIn && !isBreakOut
        && (actionParam ? actionParam === 'punch-out' : workType === 'office');
    const requiresMissedReason = isPunchOutAction && !overrideTimestamp && hasActiveOpenSession
        && !!previousDaySessionInfo?.date && previousDaySessionInfo.isRegularPunchOpen !== false
        && previousDaySessionInfo.date < format(new Date(), 'yyyy-MM-dd')
        && (previousDaySessionInfo.hoursElapsed ?? 0) >= MISSED_REASON_MIN_HOURS;

    const alarmTime = useMemo(() => {
        const now = new Date();
        const preset = PRESETS[selectedIdx];
        return new Date(now.getTime() + preset.mins * 60 * 1000)
            .toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
    }, [selectedIdx]);

    const handleDialSelect = (i: number) => {
        setSelectedIdx(i);
        setBreakInterval(PRESETS[i].mins);
    };

    // ─── Site OT Mandatory Reason & Manager Approval Gate ───
    const isSiteOtIn = actionParam === 'site-ot-in' || (workType === 'site-ot' && isCheckIn);
    const [siteOtReason, setSiteOtReason] = useState('');
    const [otApprovalStatus, setOtApprovalStatus] = useState<'none' | 'pending' | 'approved' | 'rejected'>('none');
    const [otApproverName, setOtApproverName] = useState<string>('');
    const [otRejectionReason, setOtRejectionReason] = useState<string>('');
    const [managerInfo, setManagerInfo] = useState<{ name: string; phone?: string } | null>(null);
    const [isSubmittingOtRequest, setIsSubmittingOtRequest] = useState(false);
    const [isCheckingOtStatus, setIsCheckingOtStatus] = useState(false);

    useEffect(() => {
        const fetchManager = async () => {
            const user = useAuthStore.getState().user;
            if (user?.reportingManagerId) {
                const { data } = await supabase.from('users').select('name, phone').eq('id', user.reportingManagerId).single();
                if (data) setManagerInfo(data);
            }
        };
        if (isSiteOtIn) fetchManager();
    }, [isSiteOtIn]);

    const checkOtStatus = React.useCallback(async () => {
        const user = useAuthStore.getState().user;
        if (!user || !isSiteOtIn) return;
        setIsCheckingOtStatus(true);
        try {
            const today = format(new Date(), 'yyyy-MM-dd');
            const claim = await api.getTodaySiteOtStatus(user.id, today);
            if (claim) {
                if (claim.status === 'Approved') {
                    setOtApprovalStatus('approved');
                    setOtApproverName(claim.approverName || (claim as any).approver?.name || '');
                } else if (claim.status === 'Rejected') {
                    setOtApprovalStatus('rejected');
                    setOtApproverName(claim.approverName || (claim as any).approver?.name || '');
                    setOtRejectionReason(claim.rejectionReason || 'No reason provided');
                } else {
                    setOtApprovalStatus('pending');
                }
                if (claim.reason && !siteOtReason) {
                    setSiteOtReason(claim.reason);
                }
            } else {
                setOtApprovalStatus('none');
            }
        } catch (e) {
            console.error('Failed to check OT status:', e);
        } finally {
            setIsCheckingOtStatus(false);
        }
    }, [isSiteOtIn, siteOtReason]);

    useEffect(() => {
        if (isSiteOtIn) checkOtStatus();
    }, [isSiteOtIn, checkOtStatus]);

    const handleSendOtRequest = async () => {
        if (!siteOtReason.trim()) {
            setToast({ message: '⚠️ Why are you doing Site OT? Reason is mandatory.', type: 'error' });
            return;
        }
        const user = useAuthStore.getState().user;
        if (!user) return;
        setIsSubmittingOtRequest(true);
        try {
            const today = format(new Date(), 'yyyy-MM-dd');
            await api.submitExtraWorkClaim({
                userId: user.id,
                userName: user.name,
                workDate: today,
                workType: 'Night Shift',
                claimType: 'OT',
                reason: siteOtReason.trim(),
                hoursWorked: null
            });

            await dispatchNotificationFromRules('ot_punch', {
                actorName: user.name || 'An employee',
                actionText: `has requested Site OT approval (Reason: "${siteOtReason.trim()}")`,
                locString: user.locationName ? ` at ${user.locationName}` : '',
                actor: {
                    id: user.id,
                    name: user.name,
                    role: user.role,
                    reportingManagerId: user.reportingManagerId
                }
            });

            setToast({ message: '✅ Site OT request sent to reporting manager for approval.', type: 'success' });
            await checkOtStatus();
        } catch (err: any) {
            setToast({ message: err.message || 'Failed to submit OT request.', type: 'error' });
        } finally {
            setIsSubmittingOtRequest(false);
        }
    };

    const handleConfirm = async (isAutoConfirm = false, acquiredPosition?: GeolocationPosition) => {
        console.log('[AttendanceActionPage Debug] handleConfirm started:', { workType, isCheckIn, isBreakIn, isBreakOut, actionParam, bypassReport, overrideTimestamp, acquiredPosition });
        setIsSubmitting(true);
        try {
            const user = useAuthStore.getState().user;
            if (!user) { setToast({ message: 'User session invalid.', type: 'error' }); setIsSubmitting(false); return; }

            if (requiresMissedReason && missedReason.trim().length < MISSED_REASON_MIN_CHARS) {
                setIsMissedReasonOpen(true);
                setIsSubmitting(false);
                return;
            }

            // Guard for Site OT mandatory reason and manager approval
            if (isSiteOtIn) {
                if (!siteOtReason.trim()) {
                    setToast({ message: '⚠️ Why are you doing Site OT? Reason is mandatory.', type: 'error' });
                    setIsSubmitting(false);
                    return;
                }
                if (otApprovalStatus !== 'approved') {
                    const mgrName = managerInfo?.name || 'Reporting Manager';
                    setToast({ 
                        message: `⚠️ Approval not provided by ${mgrName}. Please call him for approval.`, 
                        type: 'error' 
                    });
                    setIsSubmitting(false);
                    return;
                }
            }

            // --- Offline Guard ---
            let isOnline = typeof window !== 'undefined' ? window.navigator.onLine : true;
            try {
                const { Network } = await import('@capacitor/network');
                const netStatus = await Network.getStatus();
                isOnline = netStatus.connected || isOnline;
            } catch {
                /* keep browser fallback */
            }
            if (!isOnline) {
                setToast({
                    message: '📡 No internet connection. Please connect to Wi-Fi or mobile data to record attendance.',
                    type: 'error'
                });
                setIsSubmitting(false);
                return;
            }

            // Location is needed for every punch: ask now, in context, with the reason. Declining
            // only stops this punch; LocationPermissionModal below stays for GPS failures.
            if (!acquiredPosition) {
                const locationOk = await punchStep(ensurePermission('location', {
                    reason: 'Paradigm uses your location to confirm you are at your work location when you punch in or out. It is saved only with your attendance.',
                    consequence: "You can't punch in or out without location. The rest of the app keeps working.",
                }), 60000, "Location permission didn't respond. Please allow location for this site and try again.");
                if (!locationOk) {
                    setToast({ message: 'Location is not allowed for this site. Please allow location in your browser settings and try again.', type: 'error' });
                    setIsSubmitting(false);
                    return;
                }
            }

            // Parallel pre-punch security & device checks
            const [timeSpoofResult, deviceData] = await Promise.all([
                punchStep(isDeviceTimeSpoofed(), 8000, 'time check').catch(() => ({ spoofed: false })),
                punchStep(getCurrentDevice(), 10000, "Couldn't identify this device. Please try again.")
                    .catch((e) => { if (e instanceof PunchStepTimeout) throw e; return { deviceIdentifier: 'unknown', deviceType: 'unknown', deviceName: 'Device', deviceInfo: {} }; })
            ]);
            if (timeSpoofResult.spoofed) { 
                setToast({ message: 'Time mismatch! Please enable Automatic Time.', type: 'error' }); 
                setIsSubmitting(false); 
                return; 
            }

            const { deviceIdentifier, deviceType, deviceName, deviceInfo } = deviceData;
            const DEVICE_SLOW = "Couldn't check this device with the server. Please check your connection and try again.";
            const deviceCheck = await punchStep(isDeviceAuthorized(user.id, deviceIdentifier), 15000, DEVICE_SLOW);
            if (!deviceCheck.authorized) {
                const result = await punchStep(registerDevice(user.id, user.role, deviceIdentifier, deviceType as DeviceType, deviceName, deviceInfo), 15000, DEVICE_SLOW);
                if (!result.success) { setToast({ message: `Device Unauthorized: ${result.message}`, type: 'error' }); setIsSubmitting(false); return; }
            }

            if (requiresVerification && !isVerified && !isAutoConfirm) { setUsePasscodeFallback(true); setIsSubmitting(false); return; }
            const settings = geofencingSettings || { enabled: false };
            const { attendance } = useSettingsStore.getState();
            const currentWorkTypeCategory = workType === 'site-ot' ? 'site' : (workType as 'office' | 'field' | 'site');
            const enableFieldReport = currentWorkTypeCategory === 'office'
                ? false
                : (attendance?.[currentWorkTypeCategory]?.enableFieldReport ?? true);
            
            // Field report on check-out: shown when the global geofence switch is on (legacy behaviour),
            // or when "Enable Field Reports" is explicitly ticked for this staff category.
            const fieldReportExplicitlyOn = currentWorkTypeCategory !== 'office' && attendance?.[currentWorkTypeCategory]?.enableFieldReport === true;
            if (!isCheckIn && !isBreakIn && !isBreakOut && !actionParam?.includes('site-ot') && (settings.enabled || fieldReportExplicitlyOn) && enableFieldReport && !bypassReport) {
                setIsReportModalOpen(true); setIsSubmitting(false); return;
            }

            let forcedType: string | undefined;
            if (isCheckIn) {
                forcedType = workType === 'site-ot' ? 'site-ot-in' : 'punch-in';
            } else if (isBreakIn) {
                forcedType = 'break-in';
            } else if (isBreakOut) {
                forcedType = 'break-out';
            } else {
                // Checkout — use site-out for field work, punch-out for office
                forcedType = workType === 'site-ot' ? 'site-ot-out' : workType === 'field' ? 'site-out' : 'punch-out';
            }
            // actionParam from URL overrides all (e.g. ?forcedType=site-ot-out)
            if (actionParam) forcedType = actionParam;

            // Guard: Punch Out is ONLY allowed AFTER duty site / site OT has been closed
            const { isFieldCheckedIn: fieldOpen, isSiteOtCheckedIn: siteOtOpen, previousDaySessionInfo: prevSession } = useAuthStore.getState();
            const hasActiveSite = fieldOpen || siteOtOpen || !!(prevSession?.isSiteDutyOpen) || !!(prevSession?.isFieldDutyOpen);
            if (forcedType === 'punch-out' && hasActiveSite) {
                const dutyName = (siteOtOpen || prevSession?.isSiteDutyOpen) ? 'Site OT' : 'duty site';
                setToast({ message: `Please check out from ${dutyName} first, then punch out.`, type: 'warning' });
                setIsSubmitting(false);
                return;
            }

            const normalizedWorkType = workType === 'site-ot' ? 'field' : (workType as 'office' | 'field');

            // GPS inside is already capped at 8s; this bounds the whole save (network, refresh).
            const missedNote = requiresMissedReason && previousDaySessionInfo?.date
                ? `Missed punch-out on ${format(new Date(`${previousDaySessionInfo.date}T00:00:00`), 'dd MMM yyyy')}: ${missedReason.trim()}`
                : undefined;
            const res = await punchStep(toggleCheckInStatus(
                missedNote,
                null,
                normalizedWorkType,
                undefined,
                forcedType,
                (forcedType === 'break-in' && isAlarmEnabled) ? breakInterval : undefined,
                overrideTimestamp,
                acquiredPosition
            ), 45000, PUNCH_TIMEOUT_MSG);

            if (res.isLocationError) {
                setLocationErrorMessage(res.message);
                setIsLocationModalOpen(true);
                setIsSubmitting(false);
                return;
            }

            setToast({ message: res.message, type: res.success ? 'success' : 'error' });
            if (res.success) setTimeout(() => navigate('/profile', { replace: true }), 600);
        } catch (error: unknown) {
            console.error('[AttendanceActionPage] Error:', error);
            if (error instanceof PunchStepTimeout) {
                setToast({ message: error.message, type: 'error' });
                return;
            }
            const errObj = error as { isPermissionError?: boolean; isPositionUnavailable?: boolean; message?: string } | undefined;
            if (errObj?.isPermissionError || errObj?.isPositionUnavailable || errObj?.message?.toLowerCase().includes('location')) {
                setLocationErrorMessage(errObj?.message || 'Location access failed. Please enable location permissions.');
                setIsLocationModalOpen(true);
            } else {
                setToast({ message: 'Failed to process request.', type: 'error' });
            }
        } finally { setIsSubmitting(false); }
    };

    const handlePasscodeSubmit = async () => {
        if (passcode.length < 4) return;
        setIsVerifyingPasscode(true);
        try {
            const user = await lookupByPasscode(passcode);
            if (user && user.userId === useAuthStore.getState().user?.id) {
                setToast({ message: 'Passcode verified!', type: 'success' });
                setIsVerified(true); setUsePasscodeFallback(false);
                setTimeout(() => handleConfirm(true), 500);
            } else { setToast({ message: 'Invalid passcode for this user.', type: 'error' }); }
        } catch {
            setToast({ message: 'Error verifying passcode.', type: 'error' });
        } finally {
            setIsVerifyingPasscode(false);
        }
    };

    const handleReportConfirm = async (reportId: string, summary: string, wt: 'office' | 'field', acquiredPosition?: GeolocationPosition) => {
        setIsReportModalOpen(false); setIsSubmitting(true);
        let res: Awaited<ReturnType<typeof toggleCheckInStatus>>;
        try {
            res = await punchStep(toggleCheckInStatus(summary, null, wt, reportId, undefined, undefined, undefined, acquiredPosition), 45000, PUNCH_TIMEOUT_MSG);
        } catch (e: any) {
            setToast({ message: e instanceof PunchStepTimeout ? e.message : 'Failed to process request.', type: 'error' });
            setIsSubmitting(false);
            return;
        }
        if (res.isLocationError) {
            setLocationErrorMessage(res.message);
            setIsLocationModalOpen(true);
            setIsSubmitting(false);
            return;
        }
        setToast({ message: res.message, type: res.success ? 'success' : 'error' }); setIsSubmitting(false);
        if (res.success) setTimeout(() => navigate('/profile', { replace: true }), 600);
    };

    const renderSiteOtCard = (isDark = false) => {
        if (!isSiteOtIn) return null;

        const cardBg = isDark ? 'bg-[#092c19]/80 border-[#134426]' : 'bg-slate-50 border-slate-200';
        const labelColor = isDark ? 'text-slate-300' : 'text-slate-700';
        const inputBg = isDark ? 'bg-black/40 border-white/10 text-white placeholder:text-slate-600 focus:border-emerald-500' : 'bg-white border-slate-200 text-slate-900 placeholder:text-slate-400 focus:border-indigo-500';
        const mgrName = managerInfo?.name || otApproverName || 'Reporting Manager';

        return (
            <div className={`w-full rounded-2xl border p-4 sm:p-5 mb-5 text-left transition-all ${cardBg}`}>
                <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                        <Clock className={`w-4 h-4 ${isDark ? 'text-indigo-400' : 'text-indigo-600'}`} />
                        <h4 className={`text-xs font-black uppercase tracking-wider ${isDark ? 'text-white' : 'text-slate-900'}`}>
                            Site OT Overtime Pre-Approval
                        </h4>
                    </div>
                    {isCheckingOtStatus && (
                        <span className="text-[11px] text-slate-500 animate-pulse">Checking status...</span>
                    )}
                </div>

                {/* Reason Textarea (Mandatory) */}
                <div className="space-y-1.5 mb-3.5">
                    <label className={`block text-[11px] font-bold ${labelColor}`}>
                        Reason for Site OT <span className="text-red-500">* (Mandatory)</span>
                    </label>
                    <textarea
                        value={siteOtReason}
                        onChange={(e) => setSiteOtReason(e.target.value)}
                        disabled={otApprovalStatus === 'approved' || isSubmittingOtRequest}
                        rows={2}
                        placeholder="Mention why you are doing Site OT punch (e.g., MEP emergency, generator overhaul, extra night maintenance)..."
                        className={`w-full text-xs rounded-xl px-3 py-2.5 outline-none transition-all resize-none border ${inputBg}`}
                    />
                    {!siteOtReason.trim() && (
                        <p className="text-[11px] text-rose-500 font-medium">
                            * Please enter the reason why you are performing Site OT.
                        </p>
                    )}
                </div>

                {/* Approval Status & Actions */}
                {otApprovalStatus === 'approved' ? (
                    <div className={`p-3 rounded-xl border flex items-start gap-2.5 ${isDark ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300' : 'bg-emerald-50 border-emerald-200 text-emerald-800'}`}>
                        <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
                        <div>
                            <p className="text-xs font-bold">Approved by {mgrName}</p>
                            <p className="text-[11px] opacity-80 mt-0.5">You are approved to proceed with your Site OT duty punch.</p>
                        </div>
                    </div>
                ) : otApprovalStatus === 'pending' ? (
                    <div className={`p-3 rounded-xl border space-y-2.5 ${isDark ? 'bg-amber-950/30 border-amber-500/30 text-amber-200' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
                        <div className="flex items-start gap-2.5">
                            <AlertCircle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                            <div className="flex-1">
                                <p className="text-xs font-bold">Approval Pending from {mgrName}</p>
                                <p className="text-[11px] opacity-85 mt-0.5">
                                    Approval not provided yet by {mgrName}. Please call him for approval.
                                </p>
                            </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                            {managerInfo?.phone && (
                                <a
                                    href={`tel:${managerInfo.phone}`}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm active:scale-95 transition-all"
                                >
                                    <Phone className="w-3.5 h-3.5" />
                                    <span>Call {mgrName}</span>
                                </a>
                            )}
                            <button
                                type="button"
                                onClick={checkOtStatus}
                                disabled={isCheckingOtStatus}
                                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${
                                    isDark
                                        ? 'border-white/10 hover:bg-white/5 text-slate-300'
                                        : 'border-slate-300 hover:bg-slate-100 text-slate-700'
                                }`}
                            >
                                Refresh Status
                            </button>
                        </div>
                    </div>
                ) : otApprovalStatus === 'rejected' ? (
                    <div className={`p-3 rounded-xl border space-y-2.5 ${isDark ? 'bg-rose-950/30 border-rose-500/30 text-rose-200' : 'bg-rose-50 border-rose-200 text-rose-900'}`}>
                        <div className="flex items-start gap-2.5">
                            <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                            <div className="flex-1">
                                <p className="text-xs font-bold">Approval Not Provided by {mgrName}</p>
                                <p className="text-[11px] opacity-85 mt-0.5">
                                    Approval not provided by {mgrName}. Please call him for approval.
                                    {otRejectionReason && ` (Note: ${otRejectionReason})`}
                                </p>
                            </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                            {managerInfo?.phone && (
                                <a
                                    href={`tel:${managerInfo.phone}`}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white shadow-sm active:scale-95 transition-all"
                                >
                                    <Phone className="w-3.5 h-3.5" />
                                    <span>Call {mgrName}</span>
                                </a>
                            )}
                            <button
                                type="button"
                                onClick={handleSendOtRequest}
                                disabled={isSubmittingOtRequest || !siteOtReason.trim()}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white transition-all"
                            >
                                <Send className="w-3 h-3" />
                                <span>Re-send Request</span>
                            </button>
                        </div>
                    </div>
                ) : (
                    <div className="flex flex-col gap-2">
                        <p className={`text-[11px] ${isDark ? 'text-slate-500' : 'text-slate-500'}`}>
                            Provide your reason and send request for approval from your reporting manager {mgrName ? `(${mgrName})` : ''}.
                        </p>
                        <Button
                            onClick={handleSendOtRequest}
                            disabled={isSubmittingOtRequest || !siteOtReason.trim()}
                            isLoading={isSubmittingOtRequest}
                            variant="primary"
                            className="!rounded-xl !py-2.5 !text-xs font-bold uppercase tracking-wider !bg-indigo-600 hover:!bg-indigo-500"
                        >
                            <Send className="w-3.5 h-3.5 mr-1.5" />
                            Send Request to {mgrName}
                        </Button>
                    </div>
                )}
            </div>
        );
    };

    const isMobile = useMediaQuery('(max-width: 767px)');

    const missedDateLabel = previousDaySessionInfo?.date
        ? format(new Date(`${previousDaySessionInfo.date}T00:00:00`), 'dd MMM yyyy')
        : '';
    const missedReasonModal = (
        <Modal
            isOpen={isMissedReasonOpen}
            onClose={() => setIsMissedReasonOpen(false)}
            title="Missed punch-out"
            confirmButtonText="Submit & Punch Out"
            confirmButtonVariant="danger"
            isLoading={isSubmitting}
            onConfirm={() => {
                if (missedReason.trim().length < MISSED_REASON_MIN_CHARS) {
                    setToast({ message: `Please write a reason (at least ${MISSED_REASON_MIN_CHARS} characters).`, type: 'error' });
                    return;
                }
                setIsMissedReasonOpen(false);
                handleConfirm();
            }}
        >
            <div className="space-y-3">
                <div className="p-3 bg-amber-500/10 rounded-xl border border-amber-500/20">
                    <p className="text-amber-800 text-sm font-bold">You did not punch out on {missedDateLabel}</p>
                    <p className="text-amber-800 text-xs mt-1">
                        Your session has been open for about <strong>{previousDaySessionInfo?.hoursElapsed ?? 0} hours</strong>.
                        It will be closed now and your reason is sent with the punch-out.
                    </p>
                </div>
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                        Reason for missing the punch-out <span className="text-red-500">*</span>
                    </label>
                    <textarea
                        value={missedReason}
                        onChange={(e) => setMissedReason(e.target.value)}
                        className="w-full form-input rounded-xl text-sm border-gray-300"
                        rows={3}
                        placeholder="e.g. Forgot to punch out after leaving the site at 5:45 PM"
                        autoFocus
                    />
                    <p className="text-[11px] text-gray-500 mt-1">{missedReason.trim().length}/{MISSED_REASON_MIN_CHARS} characters minimum</p>
                </div>
            </div>
        </Modal>
    );

    if (!isMobile) {
        return (
            <div className="p-4 md:p-8 flex-1 flex flex-col space-y-6 bg-slate-50 min-h-screen animate-in fade-in duration-300">
                {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
                
                {/* ═══ ROW 1: HEADER (SEPARATED OUTSIDE CARD, LIKE DEVICE APPROVALS) ═══ */}
                <div className="w-full flex items-center justify-between pb-2 px-1">
                    <div className="flex items-center gap-4">
                        <button 
                            onClick={() => navigate(-1)}
                            disabled={isSubmitting}
                            className="w-10 h-10 flex items-center justify-center rounded-xl bg-white hover:bg-gray-50 active:scale-95 transition-all border border-gray-200 shadow-sm disabled:opacity-50 text-emerald-600"
                        >
                            <MoveLeft className="h-5 w-5" />
                        </button>
                        <div>
                            <h1 className="text-3xl font-black text-gray-900 leading-tight">
                                {action}
                            </h1>
                            <p className="text-gray-500 text-sm mt-1">
                                {isBreakIn 
                                    ? "Confirm to start your break timer and register attendance."
                                    : `Confirm your ${action.toLowerCase()} details.`
                                }
                            </p>
                        </div>
                    </div>
                    {isOffline && (
                        <span className="bg-orange-500/10 border border-orange-500/20 text-orange-600 px-3.5 py-1.5 rounded-full text-xs font-bold flex items-center gap-1.5">
                            <CloudOff className="w-4 h-4 animate-pulse" /> Offline Mode
                        </span>
                    )}
                </div>

                {isBreakIn ? (
                    <>
                        {/* ═══ ROW 2: CLOCK & SETTINGS (SEPARATED CARD) ═══ */}
                        <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100 w-full">
                            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
                                {/* Left column: Alarm Dial */}
                                <div className="lg:col-span-5 flex flex-col items-center justify-center lg:border-r lg:border-gray-100 lg:pr-6">
                                    <AlarmDial selectedIndex={selectedIdx} onSelect={handleDialSelect} isLightMode />
                                </div>

                                {/* Right column: Alarm Stats & Settings */}
                                <div className="lg:col-span-7 space-y-6">
                                    {/* Stats Grid */}
                                    <div className="grid grid-cols-2 gap-4">
                                        <div className="rounded-2xl p-4 bg-gray-50 border border-gray-100 flex flex-col justify-between text-center">
                                            <div className="flex items-center justify-center gap-1.5 mb-1.5">
                                                <Bell className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />
                                                <span className="text-[11px] font-black text-emerald-600/80 uppercase tracking-widest whitespace-nowrap">Alarm At</span>
                                            </div>
                                            <p className="text-base font-black text-gray-900 tabular-nums whitespace-nowrap">{alarmTime}</p>
                                        </div>
                                        <div className="rounded-2xl p-4 bg-gray-50 border border-gray-100 flex flex-col justify-between text-center">
                                            <div className="flex items-center justify-center gap-1.5 mb-1.5">
                                                <Clock className="w-3.5 h-3.5 text-gray-500 flex-shrink-0" />
                                                <span className="text-[11px] font-black text-gray-500/80 uppercase tracking-widest whitespace-nowrap">Repeat</span>
                                            </div>
                                            <p className="text-base font-black text-gray-900 whitespace-nowrap">
                                                Every <span className="text-emerald-600 font-black">{PRESETS[selectedIdx].label}m</span>
                                            </p>
                                        </div>
                                    </div>

                                    {/* Alarm Settings Controls */}
                                    <div className="space-y-4">
                                        <div className="flex items-center gap-3 px-1">
                                            <span className="text-[11px] font-black text-gray-500 uppercase tracking-[0.2em]">Alarm Controls</span>
                                            <div className="flex-1 h-[1px] bg-gray-100" />
                                        </div>
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                            {/* Set break reminder toggle */}
                                            <div className="flex items-center justify-between rounded-2xl px-4 py-3.5 bg-gray-50 border border-gray-100">
                                                <div className="flex items-center gap-3">
                                                    <Bell className={`w-5 h-5 transition-colors ${isAlarmEnabled ? 'text-emerald-600' : 'text-gray-500'}`} />
                                                    <span className={`text-sm font-bold transition-colors ${isAlarmEnabled ? 'text-gray-700' : 'text-gray-500'}`}>Set break reminder</span>
                                                </div>
                                                <button 
                                                    onClick={() => setIsAlarmEnabled(!isAlarmEnabled)}
                                                    className={`w-12 h-7 rounded-full transition-all duration-300 relative p-1 ${isAlarmEnabled ? 'bg-emerald-600 shadow-md' : 'bg-gray-300'}`}
                                                >
                                                    <motion.div 
                                                        animate={{ x: isAlarmEnabled ? 20 : 0 }}
                                                        transition={{ type: "spring", stiffness: 500, damping: 30 }}
                                                        className="w-5 h-5 rounded-full bg-white shadow-sm"
                                                    />
                                                </button>
                                            </div>

                                            {/* Snooze Toggle */}
                                            <div className={`flex items-center justify-between rounded-2xl px-4 py-3.5 bg-gray-50 border border-gray-100 transition-all duration-300 ${!isAlarmEnabled ? 'opacity-40 pointer-events-none' : 'opacity-100'}`}>
                                                <div className="flex items-center gap-3">
                                                    <Bell className={`w-5 h-5 transition-colors ${isSnoozeEnabled ? 'text-emerald-600' : 'text-gray-500'}`} />
                                                    <span className={`text-sm font-bold transition-colors ${isSnoozeEnabled ? 'text-gray-700' : 'text-gray-500'}`}>Snooze (5m)</span>
                                                </div>
                                                <button 
                                                    onClick={() => setIsSnoozeEnabled(!isSnoozeEnabled)}
                                                    disabled={!isAlarmEnabled}
                                                    className={`w-12 h-7 rounded-full transition-all duration-300 relative p-1 ${isSnoozeEnabled ? 'bg-emerald-600 shadow-md' : 'bg-gray-300'}`}
                                                >
                                                    <motion.div 
                                                        animate={{ x: isSnoozeEnabled ? 20 : 0 }}
                                                        transition={{ type: "spring", stiffness: 500, damping: 30 }}
                                                        className="w-5 h-5 rounded-full bg-white shadow-sm"
                                                    />
                                                </button>
                                            </div>
                                        </div>

                                        {/* Volume Slider */}
                                        <div className={`rounded-2xl px-5 py-4 bg-gray-50 border border-gray-100 space-y-3 transition-opacity duration-300 ${isAlarmEnabled ? 'opacity-100' : 'opacity-40'}`}>
                                            <div className="flex items-center justify-between">
                                                <div className="flex items-center gap-2">
                                                    <Volume2 className={`w-3.5 h-3.5 transition-colors ${isAlarmEnabled ? 'text-emerald-600' : 'text-gray-500'}`} />
                                                    <span className={`text-[11px] font-black uppercase tracking-widest transition-colors ${isAlarmEnabled ? 'text-emerald-600/80' : 'text-gray-500'}`}>Alarm sound volume</span>
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <span className="text-[11px] font-bold text-gray-500 italic">Default Tone</span>
                                                    <span className={`text-[11px] font-bold tabular-nums transition-colors ${isAlarmEnabled ? 'text-emerald-600' : 'text-gray-500'}`}>{alarmVolume}%</span>
                                                </div>
                                            </div>
                                            <div className="relative h-8 flex items-center group">
                                                <div className="absolute inset-x-0 h-1 bg-gray-200 rounded-full overflow-hidden pointer-events-none">
                                                    <motion.div 
                                                        initial={false}
                                                        animate={{ width: `${alarmVolume}%` }}
                                                        className={`h-full transition-colors ${isAlarmEnabled ? 'bg-emerald-600' : 'bg-gray-400'}`}
                                                    />
                                                </div>
                                                <motion.div 
                                                    animate={{ left: `calc(${alarmVolume}% - 10px)` }}
                                                    className={`absolute top-1/2 -translate-y-1/2 w-5 h-5 rounded-full border-2 transition-colors pointer-events-none ${isAlarmEnabled ? 'bg-white border-emerald-600' : 'bg-gray-400 border-gray-300'}`}
                                                />
                                                <input 
                                                    type="range"
                                                    min="0"
                                                    max="100"
                                                    value={alarmVolume}
                                                    onChange={(e) => setAlarmVolume(parseInt(e.target.value))}
                                                    disabled={!isAlarmEnabled}
                                                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
                                                    style={{ zIndex: 20 }}
                                                />
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* ═══ ROW 3: ACTION / CONFIRMATION (HORIZONTAL BAR CARD) ═══ */}
                        <div className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 w-full flex flex-col sm:flex-row items-center justify-between gap-4">
                            <div className="flex items-center gap-4">
                                <div className="p-3.5 rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-100">
                                    <Coffee className="h-6 w-6" />
                                </div>
                                <div>
                                    <h3 className="font-bold text-gray-900 text-lg leading-tight uppercase tracking-tight italic">
                                        Confirm {action}
                                    </h3>
                                    <p className="text-gray-500 text-xs mt-0.5">
                                        Click submit to register your break check-in with the configured timer.
                                    </p>
                                </div>
                            </div>

                            <div className="flex items-center gap-4 w-full sm:w-auto">
                                <button 
                                    onClick={() => navigate(-1)} 
                                    disabled={isSubmitting}
                                    className="flex-1 sm:flex-none px-5 py-3 text-xs font-bold text-red-600 hover:text-red-700 uppercase tracking-widest transition-colors border border-transparent hover:border-red-50 rounded-xl"
                                >
                                    Cancel Action
                                </button>
                                <Button
                                    onClick={() => handleConfirm()}
                                    variant="primary"
                                    className="flex-1 sm:flex-none !rounded-xl !py-3.5 !px-8 !text-xs font-bold tracking-widest uppercase italic shadow-md shadow-emerald-500/10 hover:shadow-emerald-500/20 active:scale-[0.98] transition-transform"
                                    isLoading={isSubmitting}
                                >
                                    Set Alarm & Break In
                                </Button>
                            </div>
                        </div>
                    </>
                ) : (
                    /* Regular Action layout (Punch In, Punch Out, Site Check-in, etc.) */
                    <div className="bg-white p-8 rounded-2xl shadow-sm border border-gray-100 w-full flex flex-col items-center justify-center min-h-[350px]">
                        <div className="flex flex-col items-center text-center space-y-6 max-w-md mx-auto w-full py-8">
                            <div className="relative">
                                <motion.div 
                                    animate={{ scale: [1, 1.15, 1], opacity: [0.1, 0.25, 0.1] }}
                                    transition={{ duration: 4, repeat: Infinity, ease: "easeInOut" }}
                                    className={`absolute inset-0 rounded-full blur-xl -m-4 ${
                                        accentColor === 'emerald' ? 'bg-emerald-500/30' :
                                        accentColor === 'amber' ? 'bg-amber-500/30' :
                                        accentColor === 'indigo' ? 'bg-indigo-500/30' :
                                        'bg-rose-500/30'
                                    }`}
                                />
                                <div className={`relative p-6 rounded-3xl border ${
                                    accentColor === 'emerald' ? 'bg-emerald-50 text-emerald-600 border-emerald-100' :
                                    accentColor === 'amber' ? 'bg-amber-50 text-amber-600 border-amber-100' :
                                    accentColor === 'indigo' ? 'bg-indigo-50 text-indigo-600 border-indigo-100' :
                                    'bg-rose-50 text-rose-600 border-rose-100'
                                }`}>
                                    <Icon className="h-12 w-12" />
                                </div>
                            </div>

                            <div>
                                <h2 className="text-3xl font-black text-gray-900 uppercase tracking-tighter italic">
                                    {action}<span className={`${
                                        accentColor === 'emerald' ? 'text-emerald-500' :
                                        accentColor === 'amber' ? 'text-amber-500' :
                                        accentColor === 'indigo' ? 'text-indigo-500' :
                                        'text-rose-500'
                                    }`}>.</span>
                                </h2>
                                <p className="text-gray-500 text-sm mt-2 font-medium">
                                    Are you sure you want to {action.toLowerCase()}?
                                </p>
                            </div>

                            <div className="w-full space-y-3 pt-6">
                                {renderSiteOtCard(false)}
                                <Button
                                    onClick={() => handleConfirm()}
                                    variant={isCheckIn || isBreakIn || isBreakOut || actionParam === 'site-ot-in' ? "primary" : "danger"}
                                    disabled={isSubmitting || (isSiteOtIn && otApprovalStatus !== 'approved')}
                                    className={`w-full !rounded-2xl !py-4.5 !text-sm font-black tracking-widest uppercase italic shadow-lg active:scale-[0.98] transition-transform ${
                                        isBreakOut ? '!bg-amber-600 !border-amber-700 shadow-amber-500/20' :
                                        actionParam?.includes('site-ot') ? '!bg-indigo-600 !border-indigo-700 shadow-indigo-500/20' :
                                        (isCheckIn ? '!bg-emerald-600 !border-emerald-700 shadow-emerald-500/20' : '')
                                    }`}
                                    isLoading={isSubmitting}
                                >
                                    {isSiteOtIn && otApprovalStatus !== 'approved'
                                        ? (otApprovalStatus === 'pending'
                                            ? 'Approval Pending from Manager'
                                            : otApprovalStatus === 'rejected'
                                            ? 'Approval Not Provided'
                                            : 'Send Request for Approval First')
                                        : `Confirm ${action}`}
                                </Button>
                                <button 
                                    onClick={() => navigate(-1)} 
                                    disabled={isSubmitting}
                                    className="w-full py-2.5 text-xs font-black text-red-500 hover:text-red-600 uppercase tracking-widest transition-colors"
                                >
                                    Cancel Action
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                <SmartFieldReportModal isOpen={isReportModalOpen} onClose={() => setIsReportModalOpen(false)} onConfirm={handleReportConfirm} isLoading={isSubmitting} />

                {/* Location problem window: was only rendered in the mobile layout, so on desktop a
                    location failure showed nothing at all. */}
                <LocationPermissionModal
                    isOpen={isLocationModalOpen}
                    onClose={() => setIsLocationModalOpen(false)}
                    actionName={action}
                    errorMessage={locationErrorMessage}
                    onLocationAcquired={(pos) => handleConfirm(true, pos)}
                />

                {/* Passcode Modal */}
                <AnimatePresence>
                    {usePasscodeFallback && (
                        <div ref={usePasscodeFallbackDialogRef} className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm p-6">
                            <motion.div initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }}
                                className="w-full max-w-xs rounded-3xl p-8 text-center shadow-2xl border border-gray-100 bg-white"
                            >
                                <div className="flex justify-between items-center mb-6">
                                    <h3 className="text-lg font-black uppercase tracking-tight text-gray-900">Enter Passcode</h3>
                                    <button onClick={() => setUsePasscodeFallback(false)} className="p-2 hover:bg-gray-50 rounded-full transition-colors"><X className="w-5 h-5 text-gray-500" /></button>
                                </div>
                                <p className="text-xs text-gray-500 mb-8 font-medium">Use your 4-digit gate passcode to verify.</p>
                                <input type="password" maxLength={4} value={passcode} onChange={(e) => setPasscode(e.target.value.replace(/\D/g, ''))}
                                    className="w-full text-center text-3xl font-black tracking-[0.5em] py-4 bg-gray-50 border-2 border-gray-200 rounded-2xl focus:border-emerald-500 focus:bg-white outline-none transition-all mb-8 text-gray-900 placeholder:text-gray-300" placeholder="****" autoFocus />
                                <Button onClick={handlePasscodeSubmit} isLoading={isVerifyingPasscode} disabled={passcode.length < 4}
                                    className="w-full !rounded-2xl !py-4 font-black uppercase tracking-widest italic !bg-emerald-600 !border-emerald-700">
                                    Verify Passcode
                                </Button>
                            </motion.div>
                        </div>
                    )}
                </AnimatePresence>
                {missedReasonModal}
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-[#041b0f] w-full overflow-x-hidden relative pb-36">
            {/* Ambient Background Glows */}
            <div className="fixed top-[-15%] right-[-15%] w-[60%] h-[60%] bg-emerald-500/8 blur-[150px] rounded-full pointer-events-none" />
            <div className="fixed bottom-[-15%] left-[-15%] w-[60%] h-[60%] bg-emerald-900/15 blur-[150px] rounded-full pointer-events-none" />

            {/* Standard Mobile Top Back Bar */}
            <div className="flex items-center gap-3 px-4 pt-4 pb-2 relative z-20">
                <button
                    type="button"
                    onClick={() => window.history.state?.idx > 0 ? navigate(-1) : navigate('/mobile-home')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#065f46] hover:bg-[#044e3b] text-white border border-emerald-500/40 font-bold text-xs shadow-[0_2px_8px_rgba(6,95,70,0.4)] active:scale-95 transition-all cursor-pointer"
                >
                    <MoveLeft className="w-3.5 h-3.5 stroke-[2.5]" />
                    <span>Back</span>
                </button>
                <div className="h-[1px] flex-1 bg-[#134426]" />
                <span className="text-[11px] font-black uppercase tracking-[0.16em] text-white bg-[#065f46] px-2.5 py-1 rounded-lg border border-emerald-500/40 shadow-[0_2px_8px_rgba(6,95,70,0.35)]">
                    {action}
                </span>
            </div>

            {/* Editorial Watermark Background */}
            <div 
                className="absolute top-32 left-1/2 -translate-x-1/2 opacity-[0.04] text-[120px] font-black text-transparent pointer-events-none select-none uppercase tracking-tighter leading-none z-0 overflow-hidden w-full text-center whitespace-nowrap"
                style={{ WebkitTextStroke: '2px rgba(255,255,255,0.08)' }}
            >
                {action}
            </div>

            {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}

            {/* ═══ PAGE HEADER ═══ */}
            {isOffline && (
                <motion.div 
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="sticky top-0 z-30 backdrop-blur-xl bg-[#041b0f]/80 border-b border-white/5"
                >
                    <div className="flex items-center justify-end px-4 py-3 max-w-lg mx-auto">
                        <span className="bg-orange-500/20 border border-orange-500/30 text-orange-400 px-3 py-1 rounded-full text-[11px] font-black flex items-center gap-1.5">
                            <CloudOff className="w-3 h-3" /> OFFLINE
                        </span>
                    </div>
                </motion.div>
            )}

            <div className="relative z-10 px-4 max-w-lg mx-auto">
                {/* ═══ HERO SECTION ═══ */}
                <motion.div 
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.1 }}
                    className="flex flex-col items-center text-center pt-4 pb-6"
                >
                    {/* Icon with breathing glow */}
                    <div className="relative mb-6">
                        <motion.div 
                            animate={{ scale: [1, 1.2, 1], opacity: [0.15, 0.35, 0.15] }}
                            transition={{ duration: 4, repeat: Infinity, ease: "easeInOut" }}
                            className={`absolute inset-0 w-24 h-24 rounded-full blur-2xl ${
                                accentColor === 'emerald' ? 'bg-emerald-500/40' :
                                accentColor === 'amber' ? 'bg-amber-500/40' :
                                accentColor === 'indigo' ? 'bg-indigo-500/40' :
                                'bg-rose-500/40'
                            }`}
                            style={{ top: '-8px', left: '-8px', width: 'calc(100% + 16px)', height: 'calc(100% + 16px)' }}
                        />
                        <div className={`relative p-6 rounded-3xl ${iconBgColor} border border-[#134426] backdrop-blur-sm`}>
                            {isBreakIn ? <Coffee className={`h-10 w-10 ${iconColor}`} /> : <Icon className={`h-10 w-10 ${iconColor}`} />}
                        </div>
                    </div>

                    {/* Title */}
                    <h1 className="text-3xl sm:text-4xl font-black text-white tracking-normal uppercase italic">
                        {action}<span className={`${
                            accentColor === 'emerald' ? 'text-emerald-500' :
                            accentColor === 'amber' ? 'text-amber-500' :
                            accentColor === 'indigo' ? 'text-indigo-500' :
                            'text-rose-500'
                        }`}>.</span>
                    </h1>
                    <p className="text-slate-400 text-xs mt-2 font-medium">
                        Are you sure you want to {action.toLowerCase()}?
                    </p>
                </motion.div>

                {/* ══════ ALARM DIAL SECTION (Break-In Only) ══════ */}
                {isBreakIn && (
                    <motion.div
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.2 }}
                        className="space-y-6"
                    >
                        {/* ── Dial Section ── */}
                        <section>
                            <div className="flex justify-center mb-2">
                                <AlarmDial selectedIndex={selectedIdx} onSelect={handleDialSelect} />
                            </div>
                        </section>

                        {/* ── Info Cards ── */}
                        <section>
                            <div className="flex items-center gap-3 mb-4 px-1">
                                <h3 className="text-xs font-black text-white/60 uppercase tracking-[0.2em] flex items-center gap-2">
                                    <Clock className="h-3.5 w-3.5 text-emerald-500" /> Schedule
                                </h3>
                                <div className="flex-1 h-[1px] bg-[#134426]" />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                {/* Alarm Time Card */}
                                <div className="rounded-2xl p-4 bg-[#092c19] border border-[#134426] backdrop-blur-sm">
                                    <div className="flex items-center gap-1.5 mb-2.5">
                                        <Bell className="w-3.5 h-3.5 text-[#44D62C]" />
                                        <span className="text-[11px] font-black text-[#44D62C] uppercase tracking-widest">Alarm</span>
                                    </div>
                                    <p className="text-xl font-black text-white tabular-nums tracking-tight">{alarmTime}</p>
                                </div>
                                {/* Interval Card */}
                                <div className="rounded-2xl p-4 bg-[#092c19] border border-[#134426] backdrop-blur-sm">
                                    <div className="flex items-center gap-1.5 mb-2.5">
                                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                                        <span className="text-[11px] font-black text-slate-400 uppercase tracking-widest">Repeat</span>
                                    </div>
                                    <p className="text-xl font-black text-white tracking-tight">
                                        Every <span className="text-[#44D62C]">{PRESETS[selectedIdx].label}m</span>
                                    </p>
                                </div>
                            </div>
                        </section>

                        {/* ── Reminder Settings ── */}
                        <section>
                            <div className="flex items-center gap-3 mb-4 px-1">
                                <h3 className="text-xs font-black text-white/60 uppercase tracking-[0.2em] flex items-center gap-2">
                                    <Bell className="h-3.5 w-3.5 text-emerald-500" /> Reminder
                                </h3>
                                <div className="flex-1 h-[1px] bg-[#134426]" />
                            </div>

                            {/* Set Alarm Toggle */}
                            <div className="flex items-center justify-between rounded-2xl px-5 py-4 mb-3 bg-[#092c19] border border-[#134426] backdrop-blur-sm">
                                <div className="flex items-center gap-3">
                                    <Bell className={`w-5 h-5 transition-colors ${isAlarmEnabled ? 'text-[#44D62C]' : 'text-slate-500'}`} />
                                    <span className={`text-sm font-bold transition-colors ${isAlarmEnabled ? 'text-slate-200' : 'text-slate-500'}`}>Set break reminder</span>
                                </div>
                                <button 
                                    onClick={() => setIsAlarmEnabled(!isAlarmEnabled)}
                                    className={`w-12 h-7 rounded-full transition-all duration-300 relative p-1 ${isAlarmEnabled ? 'bg-[#44D62C] shadow-[0_0_15px_rgba(68,214,44,0.4)]' : 'bg-slate-700'}`}
                                >
                                    <motion.div 
                                        animate={{ x: isAlarmEnabled ? 20 : 0 }}
                                        transition={{ type: "spring", stiffness: 500, damping: 30 }}
                                        className="w-5 h-5 rounded-full bg-[#0A1809] shadow-lg"
                                    />
                                </button>
                            </div>

                            {/* Volume Slider */}
                            <div className={`rounded-2xl px-5 py-4 mb-3 bg-[#092c19] border border-[#134426] backdrop-blur-sm space-y-3 transition-opacity duration-300 ${isAlarmEnabled ? 'opacity-100' : 'opacity-30'}`}>
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        <Volume2 className={`w-3.5 h-3.5 transition-colors ${isAlarmEnabled ? 'text-[#44D62C]' : 'text-slate-600'}`} />
                                        <span className={`text-[11px] font-black uppercase tracking-widest transition-colors ${isAlarmEnabled ? 'text-[#44D62C]' : 'text-slate-600'}`}>Alarm sound</span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <span className="text-[11px] font-bold text-slate-400 italic">Default Tone</span>
                                        <span className={`text-[11px] font-bold tabular-nums transition-colors ${isAlarmEnabled ? 'text-[#44D62C]' : 'text-slate-600'}`}>{alarmVolume}%</span>
                                    </div>
                                </div>
                                <div className="relative h-8 flex items-center group">
                                    <div className="absolute inset-x-0 h-1.5 bg-[#041b0f] rounded-full overflow-hidden pointer-events-none">
                                        <motion.div 
                                            initial={false}
                                            animate={{ width: `${alarmVolume}%` }}
                                            className={`h-full transition-colors ${isAlarmEnabled ? 'bg-[#44D62C]' : 'bg-slate-700'}`}
                                            style={{ boxShadow: isAlarmEnabled ? '0 0 10px rgba(68,214,44,0.3)' : 'none' }}
                                        />
                                    </div>
                                    <motion.div 
                                        animate={{ left: `calc(${alarmVolume}% - 10px)` }}
                                        className={`absolute top-1/2 -translate-y-1/2 w-5 h-5 rounded-full border-2 transition-colors pointer-events-none ${isAlarmEnabled ? 'bg-[#0A1809] border-[#44D62C]' : 'bg-slate-600 border-slate-700'}`}
                                        style={{ boxShadow: isAlarmEnabled ? '0 0 15px rgba(68,214,44,0.4)' : 'none' }}
                                    />
                                    <input 
                                        type="range"
                                        min="0"
                                        max="100"
                                        value={alarmVolume}
                                        onChange={(e) => setAlarmVolume(parseInt(e.target.value))}
                                        disabled={!isAlarmEnabled}
                                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
                                        style={{ zIndex: 20 }}
                                    />
                                </div>
                            </div>

                            {/* Snooze Toggle */}
                            <div className={`flex items-center justify-between rounded-2xl px-5 py-4 mb-3 bg-[#092c19] border border-[#134426] backdrop-blur-sm transition-all duration-300 ${!isAlarmEnabled ? 'opacity-30 pointer-events-none' : 'opacity-100'}`}>
                                <div className="flex items-center gap-3">
                                    <motion.div animate={isSnoozeEnabled && isAlarmEnabled ? { rotate: [0, -10, 10, -10, 10, 0] } : {}} transition={{ duration: 0.5, repeat: isSnoozeEnabled ? Infinity : 0, repeatDelay: 2 }}>
                                        <Bell className={`w-5 h-5 transition-colors ${isSnoozeEnabled ? 'text-[#44D62C]' : 'text-slate-500'}`} />
                                    </motion.div>
                                    <span className={`text-sm font-bold transition-colors ${isSnoozeEnabled ? 'text-slate-200' : 'text-slate-500'}`}>Snooze (5m)</span>
                                </div>
                                <button 
                                    onClick={() => setIsSnoozeEnabled(!isSnoozeEnabled)}
                                    disabled={!isAlarmEnabled}
                                    className={`w-12 h-7 rounded-full transition-all duration-300 relative p-1 ${isSnoozeEnabled ? 'bg-[#44D62C] shadow-[0_0_15px_rgba(68,214,44,0.4)]' : 'bg-slate-700'}`}
                                >
                                    <motion.div 
                                        animate={{ x: isSnoozeEnabled ? 20 : 0 }}
                                        transition={{ type: "spring", stiffness: 500, damping: 30 }}
                                        className="w-5 h-5 rounded-full bg-[#0A1809] shadow-lg"
                                    />
                                </button>
                            </div>

                            <p className="text-[11px] text-slate-500 text-center font-medium italic px-4">
                                {isAlarmEnabled 
                                    ? "Rings until acknowledged · Works in background" 
                                    : "Reminders are disabled for this session"}
                            </p>
                        </section>
                    </motion.div>
                )}

                {/* ═══ ACTION BUTTON ═══ */}
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: isBreakIn ? 0.4 : 0.2 }}
                    className="mt-8 space-y-3"
                >
                    {renderSiteOtCard(true)}
                    <Button
                        onClick={() => handleConfirm()}
                        variant={isCheckIn || isBreakIn || isBreakOut || actionParam === 'site-ot-in' ? "primary" : "danger"}
                        disabled={isSubmitting || (isSiteOtIn && otApprovalStatus !== 'approved')}
                        className={`w-full !rounded-2xl !py-5 !text-sm font-black tracking-widest uppercase italic shadow-2xl active:scale-[0.98] transition-transform ${
                            isBreakIn ? '!bg-[#065f46] hover:!bg-[#044e39] !text-white !border-white/10 shadow-[0_4px_16px_rgba(6,95,70,0.3)]' :
                            isBreakOut ? '!bg-amber-600 !border-amber-700 shadow-amber-900/40' :
                            actionParam?.includes('site-ot') ? '!bg-indigo-600 !border-indigo-700 shadow-indigo-900/40' :
                            (isCheckIn ? '!bg-[#065f46] hover:!bg-[#044e39] !text-white !border-white/10 shadow-[0_4px_16px_rgba(6,95,70,0.3)]' : '')
                        }`}
                        isLoading={isSubmitting}
                    >
                        {isBreakIn ? 'Set Alarm & Break In' : 
                         (isSiteOtIn && otApprovalStatus !== 'approved')
                            ? (otApprovalStatus === 'pending'
                                ? 'Approval Pending from Manager'
                                : otApprovalStatus === 'rejected'
                                ? 'Approval Not Provided'
                                : 'Send Request for Approval First')
                            : `Confirm ${action}`}
                    </Button>
                    <button onClick={() => navigate(-1)} disabled={isSubmitting}
                        className="w-full py-3 text-[11px] font-black text-red-500 hover:text-red-400 uppercase tracking-widest transition-colors cursor-pointer">
                        Cancel Action
                    </button>
                </motion.div>
            </div>

            <SmartFieldReportModal isOpen={isReportModalOpen} onClose={() => setIsReportModalOpen(false)} onConfirm={handleReportConfirm} isLoading={isSubmitting} />

            {/* Passcode Modal */}
            <AnimatePresence>
                {usePasscodeFallback && (
                    <div ref={usePasscodeFallbackDialogRef} className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-md p-6">
                        <motion.div initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }}
                            className="w-full max-w-xs rounded-3xl p-8 text-center shadow-2xl border border-white/10 backdrop-blur-xl"
                            style={{ background: 'linear-gradient(180deg, rgba(6,30,18,0.97) 0%, rgba(3,18,10,0.99) 100%)' }}>
                            <div className="flex justify-between items-center mb-6">
                                <h3 className="text-lg font-black uppercase tracking-tight text-white">Enter Passcode</h3>
                                <button onClick={() => setUsePasscodeFallback(false)} className="p-2 hover:bg-white/10 rounded-full transition-colors"><X className="w-5 h-5 text-slate-500" /></button>
                            </div>
                            <p className="text-xs text-slate-500 mb-8 font-medium">Use your 4-digit gate passcode to verify.</p>
                            <input type="password" maxLength={4} value={passcode} onChange={(e) => setPasscode(e.target.value.replace(/\D/g, ''))}
                                className="w-full text-center text-3xl font-black tracking-[0.5em] py-4 bg-white/5 border-2 border-white/10 rounded-2xl focus:border-emerald-500 focus:bg-white/10 outline-none transition-all mb-8 text-white placeholder:text-slate-600" placeholder="****" autoFocus />
                            <Button onClick={handlePasscodeSubmit} isLoading={isVerifyingPasscode} disabled={passcode.length < 4}
                                className="w-full !rounded-2xl !py-4 font-black uppercase tracking-widest italic !bg-emerald-600 !border-emerald-700">
                                Verify Passcode
                            </Button>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {missedReasonModal}

            {/* Mandatory Location Permission & Guide Modal */}
            <LocationPermissionModal
                isOpen={isLocationModalOpen}
                onClose={() => setIsLocationModalOpen(false)}
                actionName={action}
                errorMessage={locationErrorMessage}
                onLocationAcquired={(pos) => handleConfirm(true, pos)}
            />
        </div>
    );
};

export default AttendanceActionPage;
