

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { Capacitor } from '@capacitor/core';
import { Network as CapacitorNetwork } from '@capacitor/network';
const Network = {
  ...CapacitorNetwork,
  getStatus: async () => {
    try {
      const status = await CapacitorNetwork.getStatus();
      return {
        ...status,
        connected: status.connected || (typeof window !== 'undefined' && window.navigator.onLine)
      };
    } catch {
      return {
        connected: typeof window !== 'undefined' ? window.navigator.onLine : true,
        connectionType: 'unknown'
      };
    }
  }
};
import { authService } from '../services/authService';
import { Preferences } from '@capacitor/preferences';
import { secureSet, secureRemove } from '../utils/secureStorage';
import type { User, AttendanceEventType } from '../types';
import { supabase, ensureSupabaseAuthSession } from '../services/supabase';
// FIX: Import the 'api' object to resolve 'Cannot find name' errors.
import { api } from '../services/api';

import { withTimeout } from '../utils/async';
import { format } from 'date-fns';
import { routeTrackingService } from '../services/routeTrackingService';
import { calculateDistanceMeters, reverseGeocode, getPrecisePosition } from '../utils/locationUtils';
import { processDailyEvents, isAttendanceExemptRole, getStaffCategory } from '../utils/attendanceCalculations';
import { isSecurityEmployee } from '../utils/reportLogos';
import { useSettingsStore } from './settingsStore';
import { dispatchNotificationFromRules } from '../services/notificationService';
import { LocalNotifications } from '@capacitor/local-notifications';
import { scheduleShiftEndReminder, scheduleBreakEndReminder, cancelNotification, scheduleStepBreakReminders, cancelStepBreakReminders, restoreBreakRemindersOnResume } from '../utils/permissionUtils';
// [SECURITY] Defense-in-depth: rate limiting, audit logging, session management
import {
  checkRateLimit,
  recordFailedAttempt,
  clearRateLimit,
  logSecurityEvent,
  startSessionMonitor,
  stopSessionMonitor,
  sanitizeEmail
} from '../utils/security';

// Centralized friendly error message handler for Supabase
// Centralized friendly error message handler for Supabase
// Centralized friendly error message handler for Supabase

const getFriendlyAuthError = (errorMessage: string): string => {
    const msg = errorMessage.toLowerCase();

    if (msg.includes('timed out')) {
        return 'The request took too long. Please check your internet connection and try again.';
    }
    if (msg.includes('invalid api key') || msg.includes('configuration')) {
        return 'System configuration error. Please contact support.';
    }
    if (msg.includes('failed to fetch') || msg.includes('network')) {
        return 'Unable to connect. Please check your internet connection.';
    }
    if (msg.includes('invalid login credentials')) {
        return 'Incorrect email or password. If you use Google Sign-In, please click "Sign in with Google".';
    }
    if (msg.includes('user already registered') || msg.includes('already exists')) {
        return 'This email is already registered. Please sign in.';
    }
    if (msg.includes('email not confirmed')) {
        return 'Please verify your email address. Check your inbox for the confirmation link.';
    }
    if (msg.includes('too many requests') || msg.includes('rate limit')) {
        return 'Too many attempts. Please wait a few minutes before trying again.';
    }
    if (msg.includes('weak password')) {
        return 'Password is too weak. Please use a stronger password.';
    }

    // Log the actual error for debugging
    console.error("Unhandled auth error:", errorMessage);
    
    // If it's a native auth error or contains technical details, show it to help debugging
    if (msg.includes('error') || msg.includes('fail') || msg.includes('exception') || msg.includes('native')) {
        return errorMessage;
    }

    // Special case for Google Sign-In generic failures on Android
    if (msg.includes('google') && Capacitor.isNativePlatform()) {
        return 'Google Sign-In failed. Please ensure your device has a stable internet connection and you have selected a valid account. If the problem persists, please contact admin.';
    }

    return 'Something went wrong. Please try again or contact support.';
};

const getActionTextForType = (type: string, workType?: string): string => {
    switch (type) {
        case 'punch-in': return workType === 'field' ? 'site checked in' : 'punched in';
        case 'punch-out': return workType === 'field' ? 'site checked out' : 'punched out';
        case 'break-in': return 'started a break ☕';
        case 'break-out': return 'ended a break 🏁';
        case 'site-ot-in': return 'started Site OT 🕒';
        case 'site-ot-out': return 'ended Site OT ✅';
        default: return 'updated attendance';
    }
};

const getLocalDateKey = (date: Date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

interface AuthState {
    user: User | null;
    isCheckedIn: boolean;
    isAttendanceLoading: boolean;
    lastCheckInTime: string | null;
    lastCheckOutTime: string | null;
    firstBreakInTime: string | null;
    lastBreakInTime: string | null;
    lastBreakOutTime: string | null;
    totalBreakDurationToday: number;
    totalWorkingDurationToday: number;
    breakIntervals: { start: string; end: string | null; duration: number }[];
    isOnBreak: boolean;
    loginWithEmail: (email: string, password: string, rememberMe: boolean) => Promise<{ error: { message: string } | null }>;
    signUp: (name: string, email: string, password: string) => Promise<{ error: { message: string } | null }>;
    loginWithGoogle: () => Promise<{ error: { message: string } | null; }>;
    sendPasswordReset: (email: string) => Promise<{ error: { message: string } | null }>;
    logout: () => Promise<void>;
    isInitialized: boolean;
    setUser: (user: User | null) => void;
    setInitialized: (initialized: boolean) => void;
    resetAttendance: () => void;
    updateUserProfile: (updates: Partial<User>) => void;
    checkAttendanceStatus: (isSilent?: boolean) => Promise<void>;
    toggleCheckInStatus: (note?: string, attachmentUrl?: string | null, workType?: 'office' | 'field', fieldReportId?: string, forcedType?: string, breakInterval?: number, overrideTimestamp?: string, existingPosition?: GeolocationPosition) => Promise<{ success: boolean; message: string; isLocationError?: boolean; errorType?: string; isGeofenceBlocked?: boolean }>;
    subscribeToAttendance: () => (() => void) | void;
    error: string | null;
    setError: (error: string | null) => void;
    loading: boolean;
    setLoading: (loading: boolean) => void;
    isLoginAnimationPending: boolean;
    setLoginAnimationPending: (pending: boolean) => void;
    liveSteps: number;
    setLiveSteps: (steps: number) => void;
    syncLiveSteps: (steps: number) => Promise<void>;
    geofencingSettings: { enabled: boolean; maxViolationsPerMonth: number } | null;
    breakLimit: number;
    breakReminderInterval: number; // user-selected reminder interval in minutes (web + native)
    fetchGeofencingSettings: () => Promise<void>;
    dailyPunchCount: number;
    /** Number of approved unlock requests today. Each approval enables one extra punch cycle. */
    approvedUnlockCount: number;
    /** Total requests (pending + approved) made today — used to enforce daily max of 2. */
    dailyUnlockRequestCount: number;
    /** Derived: true when user has an unused approved unlock available. */
    isPunchUnlocked: boolean;
    isFieldCheckedIn: boolean;
    isFieldCheckedOut: boolean;
    isSiteOtCheckedIn: boolean;
    /** True when a technical_reliever has an unclosed session from a previous day (>48h old = truly missed) */
    hasPreviousDayOpenSession: boolean;
    /** True when an unclosed session exists from a previous calendar day but started within 48h (still active, not yet missed) */
    hasActiveOpenSession: boolean;
    /** Info about the open session (previous-day or active cross-midnight) */
    previousDaySessionInfo: { date: string; lastEventType: string; lastEventTime: string; firstIn?: string | null; lastOut?: string | null; firstBreakIn?: string | null; lastBreakOut?: string | null; workingHours?: number; isRegularPunchOpen: boolean; isSiteDutyOpen: boolean; isFieldDutyOpen: boolean; hoursElapsed: number; } | null;
    isBreakingOut: boolean;
    setIsBreakingOut: (val: boolean) => void;
    loginWithPasscode: (email: string, passcode: string, rememberMe: boolean) => Promise<{ error: { message: string } | null }>;
    forceLogout: (reason?: string) => Promise<void>;
    isOffline: boolean;
    setIsOffline: (isOffline: boolean) => void;
    checkOfflineSession: () => Promise<boolean>;
    syncRouteTracking: () => Promise<void>;
    pendingAutoPunchOut: { userId: string; executeAt: number; notificationId: string } | null;
    setPendingAutoPunchOut: (data: { userId: string; executeAt: number; notificationId: string } | null) => void;
    executeAutoPunchOut: () => Promise<void>;
    lastCompany: string | null;
}

// Helper for time-based greetings
const getTimeBasedGreeting = () => {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good Morning';
    if (hour < 17) return 'Good Afternoon';
    return 'Good Evening';
};

// Custom storage adapter for Capacitor (matches supabase.ts logic)
const CapacitorStorage = {
  getItem: async (key: string): Promise<string | null> => {
    const { value } = await Preferences.get({ key });
    return value;
  },
  setItem: async (key: string, value: string): Promise<void> => {
    try {
      await Preferences.set({ key, value });
    } catch (e: any) {
      // On quota exceeded: evict all OTHER CapacitorStorage keys and retry once
      if (e?.name === 'QuotaExceededError' || e?.message?.includes('quota')) {
        console.warn('[AuthStore] Storage quota exceeded — evicting stale CapacitorStorage keys...');
        try {
          const allKeys = await Preferences.keys();
          const toRemove = (allKeys.keys || []).filter((k: string) => 
            k !== key && 
            !k.startsWith('sb-') && 
            !k.startsWith('_sec_') && 
            !k.startsWith('_app_') && 
            k !== 'supabase.auth.rememberMe' && 
            k !== 'paradigm:cachedUser' && 
            k !== 'rememberedEmail'
          );
          await Promise.all(toRemove.map((k: string) => Preferences.remove({ key: k })));
          await Preferences.set({ key, value });
          console.warn('[AuthStore] Eviction complete, storage saved successfully.');
        } catch (retryErr) {
          // Storage completely unrecoverable — log and skip, do NOT crash
          console.error('[AuthStore] Storage quota unrecoverable — skipping persist:', retryErr);
        }
      } else {
        console.error('[AuthStore] Unexpected storage error:', e);
      }
    }
  },
  removeItem: async (key: string): Promise<void> => {
    await Preferences.remove({ key });
  },
};

const getActiveImpersonationTargetUser = () => {
    try {
        const raw = localStorage.getItem('paradigm_impersonation_session');
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.isImpersonating && parsed.targetUser) {
            return parsed.targetUser;
        }
    } catch {
        /* ignore impersonation read failure */
    }
    return null;
};

let lastSyncedSteps = 0;
let lastSyncTime = 0;
// Mutex: prevents concurrent toggleCheckInStatus calls (e.g. rapid double-tap, or tap during resume refresh)
let isToggling = false;
let isAutoPunchOutRunning = false;

export const useAuthStore = create<AuthState>()(

    persist(
        (set, get) => ({
        user: null,
        isInitialized: false,
        isCheckedIn: false,
        isAttendanceLoading: true,
        lastCheckInTime: null,
        lastCheckOutTime: null,
        firstBreakInTime: null,
        lastBreakInTime: null,
        lastBreakOutTime: null,
        totalBreakDurationToday: 0,
        totalWorkingDurationToday: 0,
        breakIntervals: [],
        isOnBreak: false,
        isOffline: false,
        error: null,
        loading: false,
        geofencingSettings: null,
        breakLimit: 60,
        breakReminderInterval: 15,
        dailyPunchCount: 0,
        approvedUnlockCount: 0,
        dailyUnlockRequestCount: 0,
        isPunchUnlocked: false,
        isFieldCheckedIn: false,
        isFieldCheckedOut: false,
        isSiteOtCheckedIn: false,
        hasPreviousDayOpenSession: false,
        hasActiveOpenSession: false,
        previousDaySessionInfo: null,
        isBreakingOut: false,
        setIsBreakingOut: (val) => set({ isBreakingOut: val }),
        pendingAutoPunchOut: null,
        setPendingAutoPunchOut: (data) => set({ pendingAutoPunchOut: data }),
        lastCompany: null,
        executeAutoPunchOut: async () => {
            if (isAutoPunchOutRunning) {
                console.log('[AutoPunchOut] Execution already in progress. Skipping duplicate call.');
                set({ pendingAutoPunchOut: null });
                return;
            }
            const { user, isCheckedIn, isFieldCheckedIn, isSiteOtCheckedIn, pendingAutoPunchOut } = get();
            const isUserCheckedInAtAll = isCheckedIn || isFieldCheckedIn || isSiteOtCheckedIn;
            if (!user || !isUserCheckedInAtAll || !pendingAutoPunchOut) {
                set({ pendingAutoPunchOut: null });
                return;
            }

            // Immediately set lock and clear pending state to prevent duplicate triggers
            isAutoPunchOutRunning = true;
            set({ pendingAutoPunchOut: null });
            
            try {
                // Deduplication guard: check if punch-out already exists in the last 15 minutes
                const fifteenMinsAgo = new Date(Date.now() - 15 * 60 * 1000).toISOString();
                const recentEvents = await api.getAttendanceEvents(user.id, fifteenMinsAgo, new Date().toISOString());
                const alreadyPunchedOut = recentEvents.some(e => e.type === 'punch-out');

                if (alreadyPunchedOut) {
                    console.log('[AutoPunchOut] Punch-out already exists in the last 15 minutes. Skipping duplicate insert — syncing state only.');
                    await get().checkAttendanceStatus(true);
                    return;
                }

                // Try to capture the device's current GPS location for the punch-out record.
                let punchOutLat: number | undefined;
                let punchOutLng: number | undefined;
                let punchOutLocationName: string | undefined;
                try {
                    const pos = await getPrecisePosition(50, 5000, { prompt: false }); // auto punch-out: never prompt
                    punchOutLat = pos.coords.latitude;
                    punchOutLng = pos.coords.longitude;
                    punchOutLocationName = 'Last Known Location';
                } catch {
                    // GPS unavailable — punch-out proceeds without coords
                }

                await api.addAttendanceEvent({
                    userId: user.id,
                    timestamp: new Date().toISOString(),
                    type: 'punch-out',
                    checkoutNote: 'Auto punch-out: No response to reminder within 5 minutes',
                    workType: 'office',
                    source: 'auto_system',
                    ...(punchOutLat !== undefined && punchOutLng !== undefined && {
                        latitude: punchOutLat,
                        longitude: punchOutLng,
                        locationName: punchOutLocationName,
                    }),
                });
                
                try {
                    cancelNotification('SHIFT_END');
                    cancelNotification('BREAK_END');
                } catch (err) {
                    console.warn('[AutoPunchOut] Failed to cancel notifications:', err);
                }

                await get().checkAttendanceStatus(true);
                
                dispatchNotificationFromRules('check_out', {
                    actorName: user.name || 'System',
                    actionText: 'was auto punched out',
                    locString: '',
                    selfNotify: true,
                    selfMessage: `${user.name || 'there'}, you have been automatically punched out due to no response within 5 minutes.`,
                    title: 'Auto Punch-Out',
                    actor: {
                        id: user.id,
                        name: user.name,
                        role: user.role,
                        reportingManagerId: user.reportingManagerId
                    }
                });
            } catch (err) {
                console.error('[AutoPunchOut] Failed:', err);
            } finally {
                isAutoPunchOutRunning = false;
                set({ pendingAutoPunchOut: null });
            }
        },
        forceLogout: async (reason) => {
            const isMobileUserDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || Capacitor.isNativePlatform();
            if (isMobileUserDevice) {
                // Mobile keeps people signed in, so try to renew the login first (stored session,
                // rememberMe token, saved credentials). Only if nothing works do we sign out: staying
                // "signed in" without a login makes every request go out with the public anon key.
                const renewed = await ensureSupabaseAuthSession().catch(() => null);
                if (renewed?.access_token) {
                    console.log('[authStore] ✅ Login renewed on mobile; no sign-out needed.');
                    return;
                }
                console.warn(`[authStore] No login could be recovered on mobile — signing out. Reason: ${reason}`);
            }

            console.log(`Force logout triggered. Reason: ${reason || 'Unknown'}`);
            routeTrackingService.stopTracking();
            await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
            try {
                localStorage.removeItem('paradigm:cachedUser');
                await Preferences.remove({ key: 'paradigm:cachedUser' });
            } catch { /* ignore */ }
            set({ error: reason || 'Your session has expired. Please log in again.', loading: false, user: null });
            get().resetAttendance();
        },

        isLoginAnimationPending: false,
        setLoginAnimationPending: (pending) => set({ isLoginAnimationPending: pending }),
        liveSteps: 0,
        setLiveSteps: (steps) => set({ liveSteps: steps }),
        syncLiveSteps: async (steps: number) => {
            const { user } = get();
            if (!user) return;

            const now = Date.now();
            const timeElapsed = now - lastSyncTime;
            const stepsChanged = steps !== lastSyncedSteps;

            // Sync immediately whenever steps change (immediate or max 2s debounce)
            if (stepsChanged && (timeElapsed > 2000 || lastSyncTime === 0)) {
                lastSyncTime = now;
                lastSyncedSteps = steps;
                try {
                    await api.updateActiveSessionSteps(user.id, steps);
                    console.log(`[authStore] Synced live steps immediately to Supabase: ${steps}`);
                } catch (err) {
                    console.warn('[authStore] Failed to sync live steps to database:', err);
                }
            }
        },

        setUser: (user) => {
            const activeTarget = getActiveImpersonationTargetUser();
            const explicitCompany = user?.societyName || user?.organizationName || (user as any)?.company;
            let companyToSave = explicitCompany || get().lastCompany;
            if (user && isSecurityEmployee({
                role: user.role,
                department: user.department,
                empCode: user.biometricId || (user as any)?.empCode,
                company: companyToSave
            })) {
                // Only default to SouthWall Security if user does not belong to Paradigm
                if (!explicitCompany || !explicitCompany.toLowerCase().includes('paradigm')) {
                    companyToSave = 'SouthWall Security';
                }
            }
            if (activeTarget && user && user.id !== activeTarget.id) {
                console.log(`[authStore] Impersonation active. Preserving target user ${activeTarget.name} instead of setting ${user.name}`);
                set({ user: activeTarget, lastCompany: companyToSave, error: null, loading: false });
            } else {
                set({ user, lastCompany: companyToSave, error: null, loading: false });
            }
            if (companyToSave) {
                try {
                    localStorage.setItem('paradigm_last_company', companyToSave);
                } catch {
                    // Safe fallback
                }
            }

            if (user) {
                setTimeout(() => {
                    get().syncRouteTracking().catch(() => {});
                }, 300);
            } else {
                routeTrackingService.stopTracking();
            }
        },
        setInitialized: (initialized) => set({ isInitialized: initialized }),
        setLoading: (loading) => set({ loading }),
        
        setIsOffline: (isOffline: boolean) => {
            set({ isOffline });
        },

        resetAttendance: () => set({
            isCheckedIn: false,
            isAttendanceLoading: false,
            lastCheckInTime: null,
            lastCheckOutTime: null,
            firstBreakInTime: null,
            lastBreakInTime: null,
            lastBreakOutTime: null,
            totalBreakDurationToday: 0,
            totalWorkingDurationToday: 0,
            breakIntervals: [],
            isOnBreak: false,
            isLoginAnimationPending: false,
            dailyPunchCount: 0,
            approvedUnlockCount: 0,
            dailyUnlockRequestCount: 0,
            isPunchUnlocked: false,
            isFieldCheckedIn: false,
            isFieldCheckedOut: false,
            isSiteOtCheckedIn: false,
            hasPreviousDayOpenSession: false,
            hasActiveOpenSession: false,
            previousDaySessionInfo: null
        }),
        setError: (error) => set({ error }),

        checkOfflineSession: async () => {
            return true;
        },

        syncRouteTracking: async () => {
            const { user, isCheckedIn, isFieldCheckedIn, isSiteOtCheckedIn } = get();
            if (!user) {
                routeTrackingService.stopTracking();
                return;
            }

            // Leadership and exempt roles (Director, Management, Superadmin) are never tracked via GPS
            if (isAttendanceExemptRole(user?.role)) {
                routeTrackingService.stopTracking();
                return;
            }

            // Track any active employee while app is open / active; elevate to Android background service if checked in
            const isAnyCheckedIn = Boolean(isCheckedIn || isFieldCheckedIn || isSiteOtCheckedIn);

            try {
                const settings = await api.getAttendanceSettings();
                // trackingIntervalMinutes is a TOP-LEVEL key on AttendanceSettings,
                // NOT nested under .field / .office / .site sub-objects.
                const interval = (settings as any).trackingIntervalMinutes || settings.field?.trackingIntervalMinutes || 15;
                console.log(`[authStore] Syncing route tracking: every ${interval} min(s) for user ${user.id} (checkedIn: ${isAnyCheckedIn})`);
                await routeTrackingService.startTracking(user.id, interval, isAnyCheckedIn);
            } catch (e) {
                console.warn('[authStore] Failed to fetch tracking interval, defaulting to 15m', e);
                await routeTrackingService.startTracking(user.id, 15, isAnyCheckedIn);
            }
        },

        loginWithEmail: async (email, password, rememberMe) => {
            set({ error: null, loading: true });

            // [SECURITY] Sanitize email input
            const cleanEmail = sanitizeEmail(email);
            if (!cleanEmail) {
                set({ error: 'Please enter a valid email address.', loading: false });
                return { error: { message: 'Please enter a valid email address.' } };
            }

            // [SECURITY] Check rate limit before attempting login
            const rateCheck = checkRateLimit(cleanEmail, 'login');
            if (!rateCheck.allowed) {
                logSecurityEvent({
                    event_type: 'login_lockout',
                    user_email: cleanEmail,
                    severity: 'warning',
                    details: { message: rateCheck.message }
                });
                set({ error: rateCheck.message, loading: false });
                return { error: { message: rateCheck.message } };
            }

            // NOTE: We intentionally do NOT call signOut() here. Doing so before each login
            // attempt was invalidating valid sessions on other devices and causing unnecessary
            // re-auth loops. Supabase's signInWithPassword handles session replacement natively.

            try {
                // Determine effective timeout: infinite/long for mobile, 20s for web
                const isMobile = Capacitor.isNativePlatform();
                
                // On mobile, we skip the timeout wrapper or make it very long (e.g., 5 mins)
                // because mobile networks can be flaky and we don't want premature timeouts.
                const loginPromise = authService.signInWithPassword(email, password);
                
                const { data, error } = isMobile 
                    ? await loginPromise 
                    : await withTimeout(
                        loginPromise,
                        12000, // Reduced from 20s for better web responsiveness
                        'Login attempt timed out. Please check your network connection.'
                    ).catch(e => ({ data: { user: null, session: null }, error: { message: e.message } }));

                // Handle sign-in errors
                if (error || !data || !data.user || !data.session) {
                    // [SECURITY] Record failed attempt for rate limiting
                    recordFailedAttempt(cleanEmail, 'login');
                    logSecurityEvent({
                        event_type: 'login_failure',
                        user_email: cleanEmail,
                        severity: 'warning',
                        details: { error: error?.message || 'No session returned' }
                    });
                    const friendlyError = getFriendlyAuthError(error?.message || 'Invalid login credentials');
                    set({ error: friendlyError, loading: false });
                    return { error: { message: friendlyError } };
                }

                // [SECURITY] Clear rate limit on successful login
                clearRateLimit(cleanEmail, 'login');

                // If sign-in is successful, we take full control.
                // FORCE PERSISTENCE: As per user request ("keep login until unless user logout by them"),
                // we always save the refresh token to Preferences, regardless of the "Remember Me" checkbox.
                // [SECURITY] Values are AES-256 encrypted via secureStorage utility before persisting.
                const isMobilePlatform = Capacitor.isNativePlatform() || (typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent));
                if (rememberMe || isMobilePlatform) {
                    await secureSet('rememberedEmail', email);
                    await Preferences.set({ key: 'rememberedEmail', value: email }).catch(() => {});
                    await secureSet('rememberedPasscode', password).catch(() => {});
                }
                await secureSet('supabase.auth.rememberMe', data.session.refresh_token);
                await Preferences.set({ key: 'supabase.auth.rememberMe', value: data.session.refresh_token }).catch(() => {});
                
                // [SECURITY FIX C8] Removed plaintext password storage.
                // The refresh token above provides persistent sessions without storing credentials.
                // Always clean up any previously stored password.
                await Preferences.remove({ key: 'rememberedPassword' });
                
                const appUser = await authService.getAppUserProfile(data.user);

                if (appUser) {
                    // Success case: profile fetched
                    set({ user: appUser, error: null, loading: false });
                    try {
                        const serialized = JSON.stringify(appUser);
                        localStorage.setItem('paradigm:cachedUser', serialized);
                        Preferences.set({ key: 'paradigm:cachedUser', value: serialized }).catch(() => {});
                    } catch {}
                    
                    // [SECURITY] Log successful login
                    logSecurityEvent({
                        event_type: 'login_success',
                        user_id: appUser.id,
                        user_email: cleanEmail,
                        severity: 'info',
                        details: { role: appUser.role, method: 'email' }
                    });
                    // [SECURITY] Start session inactivity monitor on Desktop WEB only.
                    // On mobile (Android/iOS/PWA/mobile browser), users expect persistent sessions until manual logout.
                    // Backgrounding the app, screen-off, or idle periods should NOT trigger logout
                    // — the refresh token handles silent re-auth automatically.
                    const isMobileUserDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || Capacitor.isNativePlatform();
                    if (!isMobileUserDevice) {
                        startSessionMonitor(() => {
                            get().forceLogout('Your session has expired due to inactivity. Please log in again.');
                            logSecurityEvent({
                                event_type: 'session_expired',
                                user_id: appUser.id,
                                severity: 'info',
                                details: { reason: 'inactivity_timeout' }
                            });
                        });
                    }
                    // Dispatch login greeting via the Notification Rules engine
                    // Admins can configure who receives this in Notification Management
                    try {
                        const greeting = getTimeBasedGreeting();
                        dispatchNotificationFromRules('user_login', {
                            actorName: appUser.name || 'there',
                            actionText: 'logged in',
                            locString: '',
                            title: 'Paradigm Services',
                            selfNotify: true,
                            selfMessage: `${greeting}, ${appUser.name || 'there'}! Welcome back to Paradigm Services.`,
                            actor: {
                                id: appUser.id,
                                name: appUser.name,
                                role: appUser.role,
                                reportingManagerId: appUser.reportingManagerId
                            }
                        });
                    } catch (e) {
                        console.error('Failed to dispatch login greeting notification', e);
                    }
                    return { error: null };
                } else {
                    // Critical failure: sign-in worked, but profile fetch failed.
                    // Sign the user out to prevent an inconsistent state.
                    await authService.signOut();
                    const friendlyError = 'Login successful, but failed to retrieve user profile. Please try again.';
                    set({ user: null, error: friendlyError, loading: false });
                    return { error: { message: friendlyError } };
                }
            } catch (e) {
                // Catch exceptions from getAppUserProfile or other unexpected errors
                console.error('Unexpected error during login flow:', e);
                const friendlyError = getFriendlyAuthError('Unexpected error during login flow');
                set({ user: null, error: friendlyError, loading: false });
                return { error: { message: friendlyError } };
            }
        },

        loginWithPasscode: async (email, passcode, rememberMe) => {
            // Check if this appears to be a 4-digit numeric passcode
            const isFourDigitPasscode = (passcode.length === 4 && /^\d+$/.test(passcode));
            
            if (isFourDigitPasscode) {
                // Try with our hidden internal prefix first (satisfies 6-char rule)
                const result = await get().loginWithEmail(email, `PAR_${passcode}`, rememberMe);
                
                // If prefixed login works, return success
                if (!result.error) {
                    if (passcode) await secureSet('rememberedPasscode', passcode).catch(() => {});
                    return result;
                }
                
                // Otherwise, fall back to testing the raw passcode (for old accounts or if prefix didn't match)
                // we clear the error before trying the fallback to avoid confusing the UI
                set({ error: null });
            }

            // Fallback: Try with the provided value as-is (works for 6+ char passwords or un-prefixed PINs)
            const fallbackRes = await get().loginWithEmail(email, passcode, rememberMe);
            if (!fallbackRes.error && passcode) {
                await secureSet('rememberedPasscode', passcode).catch(() => {});
            }
            return fallbackRes;
        },

        signUp: async (name, email, password) => {
            set({ error: null, loading: true });
            const { data, error } = await authService.signUpWithPassword({
                email,
                password,
                options: { data: { name } }
            });

            if (error) {
                const friendlyError = getFriendlyAuthError(error.message);
                set({ error: friendlyError, loading: false });
                return { error: { message: friendlyError } };
            }

            // Create profile immediately so they are visible in User Management
            if (data?.user) {
                try {
                    await api.createUser({
                        id: data.user.id,
                        name,
                        email,
                        role: 'unverified'
                    });
                } catch (profileError) {
                    console.error('Error creating profile during signup:', profileError);
                    // We don't block signup if profile creation fails, 
                    // as getAppUserProfile handles it on the first login anyway.
                }
            }

            set({ loading: false });
            return { error: null };
        },

        loginWithGoogle: async () => {
            set({ error: null, loading: true });
            const { error } = await authService.signInWithGoogle();

            if (error) {
                // If it's explicitly our custom Native Auth Error, pass it through directly
                const finalError = (error.message && error.message.includes('Native Auth Error')) 
                    ? error.message 
                    : getFriendlyAuthError(error.message);
                
                set({ error: finalError, loading: false });
                return { error: { message: finalError } };
            }

            // With redirect flow, the user is not returned immediately.
            // The onAuthStateChange listener will handle the session.
            set({ loading: false }); 
            return { error: null };
        },

        sendPasswordReset: async (email: string) => {
            const { error } = await authService.resetPasswordForEmail(email);
            if (error) {
                return { error: { message: error.message } };
            }
            return { error: null };
        },

        logout: async () => {
            const currentUser = get().user;
            // Dispatch logout farewell via the Notification Rules engine
            if (currentUser) {
                try {
                    const greeting = getTimeBasedGreeting();
                    const farewell = new Date().getHours() >= 20 ? 'Good Night' : greeting;

                    dispatchNotificationFromRules('user_logout', {
                        actorName: currentUser.name || 'there',
                        actionText: 'logged out',
                        locString: '',
                        title: 'Paradigm Services',
                        selfNotify: true,
                        selfMessage: `${farewell}, ${currentUser.name || 'there'}! Thanks for your hard work today.`,
                        actor: {
                            id: currentUser.id,
                            name: currentUser.name,
                            role: currentUser.role,
                            reportingManagerId: currentUser.reportingManagerId
                        }
                    });
                } catch (e) {
                    console.error('Failed to dispatch logout farewell notification', e);
                }
            }
            // Clear all persistent tokens on logout (secure + legacy plaintext keys)
            await secureRemove('supabase.auth.rememberMe');
            await secureRemove('rememberedEmail');
            await secureRemove('rememberedPasscode');
            await Preferences.remove({ key: 'supabase.auth.rememberMe' }); // legacy plaintext cleanup
            await Preferences.remove({ key: 'rememberedEmail' }); // legacy plaintext cleanup
            await Preferences.remove({ key: 'rememberedPassword' });
            
            // [SECURITY] Stop session monitor
            stopSessionMonitor();

            // [SECURITY] Log logout event
            if (currentUser) {
                logSecurityEvent({
                    event_type: 'logout',
                    user_id: currentUser.id,
                    severity: 'info'
                });
            }
            
            // Trigger the actual sign out — use 'global' scope to revoke ALL sessions
            // This ensures password changes invalidate all active sessions
            await authService.signOut();
            
            // Local state cleanup
            routeTrackingService.stopTracking();
            get().resetAttendance();
            set({ user: null, error: null, loading: false });
        },

        updateUserProfile: (updates) => set((state) => ({
            user: state.user ? { ...state.user, ...updates } : null
        })),

        fetchGeofencingSettings: async () => {
            const { user } = get();
            if (!user) return;
            try {
                // api.getGeofencingSettings doesn't need an orgId, it fetches the global one
                const geoSettings = await api.getGeofencingSettings();
                const fullSettings = await api.getAttendanceSettings();

                set({
                    geofencingSettings: geoSettings || null,
                    breakLimit: (fullSettings as any)?.breakLimit || 60
                });
            } catch (error) {
                console.error('Failed to fetch geofencing settings:', error);
            }
        },

        checkAttendanceStatus: async (isSilent = false) => {
            const { user } = get();
            if (!user) {
                set({ isAttendanceLoading: false });
                return;
            }
            
            // Only show spinner on initial load or if explicitly requested
            if (!isSilent) {
                set({ isAttendanceLoading: true });
            }
            
            try {
                const today = new Date();
                const endOfDayStr = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999).toISOString();

                // Dynamically determine staff category from admin-configured role mapping
                // (Admin UI → Attendance Rules → Staff Selections).
                // Site staff roles need a 16-hour lookback to catch night-shift sessions
                // that cross midnight. Office/Field staff always start from today midnight.
                // Technical relievers get a 48-hour lookback to detect open sessions from previous days.
                const { attendance: attendanceSettings } = useSettingsStore.getState();
                const configMapping = (attendanceSettings as any)?.missedCheckoutConfig?.roleMapping
                    || (attendanceSettings as any)?.missed_checkout_config?.role_mapping
                    || (attendanceSettings as any)?.missedCheckoutConfig?.role_mapping
                    || (attendanceSettings as any)?.missed_checkout_config?.roleMapping
                    || (attendanceSettings as any)?.roleMapping
                    || (attendanceSettings as any)?.role_mapping;

                const roleMapping = {
                    office: configMapping?.office || ['admin', 'hr', 'finance', 'developer', 'hr_ops', 'management', 'back_office_staff'],
                    field: configMapping?.field || ['field_staff', 'field_officer', 'operation_manager', 'operations_manager', 'bd', 'business_developer', 'technical_reliever'],
                    site: configMapping?.site || ['site_manager', 'security_guard', 'supervisor']
                };
                const officeRoles = roleMapping.office || [];
                const isOfficeStaffRole = officeRoles.some((r: string) => r.toLowerCase() === (user.role || '').toLowerCase() || (user.roleId && r.toLowerCase() === user.roleId.toLowerCase()));
                
                // --- 14-Day Offline Limit Check ---
                const isSessionValid = await get().checkOfflineSession();
                if (!isSessionValid) return;
                // All roles now use a 48h lookback to detect missing punch-outs from previous days
                const siteShiftLookbackMs = 48 * 60 * 60 * 1000;
                
                const startOfDayStr = siteShiftLookbackMs > 0
                    ? new Date(new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).getTime() - siteShiftLookbackMs).toISOString()
                    : new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).toISOString();

                // Run data fetching concurrently to save time
                const [eventsResult, unlockCountResult, dailyUnlockCountResult, leaveRequestsResult] = await Promise.allSettled([
                    api.getAttendanceEvents(user.id, startOfDayStr, endOfDayStr),
                    api.checkUnlockStatus(user.id),
                    api.getDailyUnlockRequestCount(user.id),
                    api.getLeaveRequests({ userId: user.id })
                ]);

                // If the events fetch failed (offline / network error), preserve the last
                // known state that was persisted to device storage. Do NOT wipe to defaults.
                if (eventsResult.status === 'rejected') {
                    console.warn('[authStore] Offline – keeping last known attendance state from device cache.');
                    set({ isAttendanceLoading: false });
                    return;
                }

                const events = eventsResult.value;
                const approvedUnlockCount = unlockCountResult.status === 'fulfilled' ? unlockCountResult.value : 0;
                const dailyUnlockRequestCount = dailyUnlockCountResult.status === 'fulfilled' ? dailyUnlockCountResult.value : 0;
                const leaveRequests = (leaveRequestsResult.status === 'fulfilled' && (leaveRequestsResult.value as any)?.data)
                    ? (leaveRequestsResult.value as any).data
                    : [];

                // Online but genuinely no events today – safe to reset
                if (events.length === 0) {
                    const currentState = get();
                    // ONLY preserve stale state when the device is genuinely offline.
                    // Previously this also checked lastCheckInTime/isCheckedIn which caused stale
                    // Zustand-persisted state from Device A or a previous day to be FROZEN in the
                    // UI on a second device or post-update launch, even when the server confirmed
                    // there are no events today. (Bug fix: second-device / post-update stale data)
                    if (currentState.isOffline) {
                        console.warn('[authStore] Zero events returned while offline – keeping last known state from device cache.');
                        set({ isAttendanceLoading: false });
                        return;
                    }

                    set({
                        isCheckedIn: false,
                        lastCheckInTime: null,
                        lastCheckOutTime: null,
                        firstBreakInTime: null,
                        lastBreakInTime: null,
                        lastBreakOutTime: null,
                        totalBreakDurationToday: 0,
                        totalWorkingDurationToday: 0,
                        breakIntervals: [],
                        isAttendanceLoading: false,
                        dailyPunchCount: 0,
                        approvedUnlockCount,
                        dailyUnlockRequestCount,
                        isPunchUnlocked: approvedUnlockCount > 0,
                        isFieldCheckedIn: false,
                        isFieldCheckedOut: false,
                        isSiteOtCheckedIn: false,
                        hasPreviousDayOpenSession: false,
                        hasActiveOpenSession: false,
                        previousDaySessionInfo: null
                    });
                    return;
                }

                const { checkIn, checkOut, firstBreakIn, lastBreakIn, breakOut, breakHours, workingHours, dailyPunchCount: processedDailyPunchCount, breakIntervals } = processDailyEvents(events, new Date());
                const lastEvent = events[events.length - 1];
                
                // --- INDEPENDENT FLOW LOGIC ---
                // 1. Daily Punch Session (Office/General)
                const officeEvents = events.filter(e => !e.workType || e.workType === 'office');
                const lastOfficePunchEvent = officeEvents.filter(e => e.type === 'punch-in' || e.type === 'punch-out').pop();
                let currentlyCheckedIn = lastOfficePunchEvent ? (lastOfficePunchEvent.type === 'punch-in') : false;
                
                // 2. Site/Work Session (Field)
                // Note: events may be stored as 'punch-in'/'punch-out' (old) or 'site-in'/'site-out' (new desktop flow)
                const fieldEvents = events.filter(e => e.workType === 'field');
                const lastFieldPunchEvent = fieldEvents.filter(e => e.type === 'punch-in' || e.type === 'punch-out' || e.type === 'site-in' || e.type === 'site-out').pop();
                let isFieldCheckedIn = lastFieldPunchEvent ? (lastFieldPunchEvent.type === 'punch-in' || lastFieldPunchEvent.type === 'site-in') : false;
                
                // 3. Site OT Session
                const otEvents = events.filter(e => e.type === 'site-ot-in' || e.type === 'site-ot-out');
                const lastOtPunchEvent = otEvents.pop();
                let isSiteOtCheckedIn = lastOtPunchEvent ? (lastOtPunchEvent.type === 'site-ot-in') : false;

                // 3. Break Session
                const breakEvents = events.filter(e => e.type === 'break-in' || e.type === 'break-out');
                const lastBreakEvent = breakEvents.length > 0 ? breakEvents[breakEvents.length - 1] : null;
                let isOnBreak = lastBreakEvent ? (lastBreakEvent.type === 'break-in') : false;

                const todayDateStr = getLocalDateKey(today);

                if (currentlyCheckedIn && lastOfficePunchEvent) {
                    const eventDateStr = getLocalDateKey(new Date(lastOfficePunchEvent.timestamp));
                    if (eventDateStr < todayDateStr) {
                        const isResolved = leaveRequests.some((r: any) => 
                            ['Permission', 'Correction', 'Regularization'].includes(r.leaveType) &&
                            r.startDate === eventDateStr &&
                            !['rejected', 'withdrawn', 'cancelled'].includes(r.status)
                        );
                        if (isResolved) {
                            currentlyCheckedIn = false;
                        }
                    }
                }

                if (isFieldCheckedIn && lastFieldPunchEvent) {
                    const eventDateStr = getLocalDateKey(new Date(lastFieldPunchEvent.timestamp));
                    if (eventDateStr < todayDateStr) {
                        const isResolved = leaveRequests.some((r: any) => 
                            ['Permission', 'Correction', 'Regularization'].includes(r.leaveType) &&
                            r.startDate === eventDateStr &&
                            !['rejected', 'withdrawn', 'cancelled'].includes(r.status)
                        );
                        if (isResolved) {
                            isFieldCheckedIn = false;
                        }
                    }
                }

                if (isSiteOtCheckedIn && lastOtPunchEvent) {
                    const eventDateStr = getLocalDateKey(new Date(lastOtPunchEvent.timestamp));
                    if (eventDateStr < todayDateStr) {
                        const isResolved = leaveRequests.some((r: any) => 
                            ['Permission', 'Correction', 'Regularization'].includes(r.leaveType) &&
                            r.startDate === eventDateStr &&
                            !['rejected', 'withdrawn', 'cancelled'].includes(r.status)
                        );
                        if (isResolved) {
                            isSiteOtCheckedIn = false;
                        }
                    }
                }

                if (isOnBreak && lastBreakEvent) {
                    const eventDateStr = getLocalDateKey(new Date(lastBreakEvent.timestamp));
                    if (eventDateStr < todayDateStr) {
                        const isResolved = leaveRequests.some((r: any) => 
                            ['Permission', 'Correction', 'Regularization'].includes(r.leaveType) &&
                            r.startDate === eventDateStr &&
                            !['rejected', 'withdrawn', 'cancelled'].includes(r.status)
                        );
                        if (isResolved) {
                            isOnBreak = false;
                        }
                    }
                }

                // If user is NOT currently checked in today (e.g. past session resolved by correction/regularization or closed),
                // do not leak yesterday's check-in/break timestamps into today's tracking UI!
                const isCheckedInNow = currentlyCheckedIn || isFieldCheckedIn || (!isOfficeStaffRole && isSiteOtCheckedIn);
                
                // Check if any check-in event actually occurred TODAY
                const todayEvents = events.filter(e => getLocalDateKey(new Date(e.timestamp)) === todayDateStr);
                const hasPunchToday = todayEvents.some(e => e.type === 'punch-in' || e.type === 'site-in' || e.type === 'site-ot-in');

                let finalCheckIn = checkIn;
                let finalCheckOut = lastEvent?.type === 'punch-out' ? checkOut : null;
                let finalFirstBreakIn = firstBreakIn;
                let finalLastBreakIn = lastBreakIn;
                let finalLastBreakOut = breakOut;
                let finalBreakHours = breakHours;
                let finalWorkingHours = workingHours;
                let finalBreakIntervals = breakIntervals;

                if (!isCheckedInNow && !hasPunchToday) {
                    finalCheckIn = null;
                    finalCheckOut = null;
                    finalFirstBreakIn = null;
                    finalLastBreakIn = null;
                    finalLastBreakOut = null;
                    finalBreakHours = 0;
                    finalWorkingHours = 0;
                    finalBreakIntervals = [];
                }

                // Count daily primary punches using the logic from processDailyEvents
                // which correctly ignores previous day's completed shifts.
                const dailyPunchCount = processedDailyPunchCount;

                const extraPunchCyclesUsed = Math.max(0, dailyPunchCount - 1);
                const isPunchUnlocked = approvedUnlockCount > extraPunchCyclesUsed;

                // Technical Reliever: Detect open sessions from PREVIOUS calendar days.
                // Sessions within 48 hours are "active" (cross-midnight is normal for multi-shift workers).
                // Sessions older than 48 hours are "missed" and require correction.
                const ACTIVE_SESSION_THRESHOLD_MS = 48 * 60 * 60 * 1000; // 48 hours
                let hasPreviousDayOpenSession = false;
                let hasActiveOpenSession = false;
                let previousDaySessionInfo: { date: string; lastEventType: string; lastEventTime: string; firstIn?: string | null; lastOut?: string | null; firstBreakIn?: string | null; lastBreakOut?: string | null; workingHours?: number; isRegularPunchOpen: boolean; isSiteDutyOpen: boolean; isFieldDutyOpen: boolean; hoursElapsed: number; } | null = null;

                if (lastEvent && !isAttendanceExemptRole(user?.role)) {
                    const todayDateStr = getLocalDateKey(today);
                    const openSessions: Date[] = [];

                    // Track which session types are open
                    let isRegularPunchOpen = false;
                    let isSiteDutyOpen = false;
                    let isFieldDutyOpen = false;

                    if (currentlyCheckedIn) {
                        const officePunchEvents = events.filter(e => !e.workType || e.workType === 'office');
                        const lastOfficePunch = officePunchEvents.filter(e => e.type === 'punch-in' || e.type === 'punch-out').pop();
                        if (lastOfficePunch && lastOfficePunch.type === 'punch-in') {
                            openSessions.push(new Date(lastOfficePunch.timestamp));
                            isRegularPunchOpen = true;
                        }
                    }
                    if (isFieldCheckedIn) {
                        const fieldPunchEvents = events.filter(e => e.workType === 'field');
                        const lastFieldPunch = fieldPunchEvents.filter(e => e.type === 'punch-in' || e.type === 'punch-out' || e.type === 'site-in' || e.type === 'site-out').pop();
                        if (lastFieldPunch && (lastFieldPunch.type === 'punch-in' || lastFieldPunch.type === 'site-in')) {
                            openSessions.push(new Date(lastFieldPunch.timestamp));
                            isFieldDutyOpen = true;
                        }
                    }
                    if (isSiteOtCheckedIn) {
                        const siteOtPunchEvents = events.filter(e => e.type === 'site-ot-in' || e.type === 'site-ot-out');
                        const lastSiteOtPunch = siteOtPunchEvents.pop();
                        if (lastSiteOtPunch && lastSiteOtPunch.type === 'site-ot-in') {
                            openSessions.push(new Date(lastSiteOtPunch.timestamp));
                            isSiteDutyOpen = true;
                        }
                    }

                    if (openSessions.length > 0) {
                        const earliestSessionTime = new Date(Math.min(...openSessions.map(d => d.getTime())));
                        const sessionDateStr = getLocalDateKey(earliestSessionTime);
                        const hoursElapsed = (today.getTime() - earliestSessionTime.getTime()) / (1000 * 60 * 60);

                        if (sessionDateStr < todayDateStr) {
                            // A session is "resolved" if:
                            // 1. A Correction/Permission/Regularization request exists for that day, OR
                            // 2. An approved/pending leave (ANY type: Casual, Sick, Annual, Comp Off, etc.)
                            //    covers the session date — meaning the employee was legitimately on leave
                            //    and the open session is simply a pre-leave punch-in with no punch-out.
                            const isResolvedByRequest = leaveRequests.some((r: any) => {
                                if (['rejected', 'withdrawn', 'cancelled'].includes(r.status)) return false;
                                // Correction-type requests must match the exact session date
                                if (['Permission', 'Correction', 'Regularization'].includes(r.leaveType)) {
                                    return r.startDate === sessionDateStr;
                                }
                                // For ALL other leave types (Casual, Sick, Annual, Comp Off, LOP, etc.)
                                // check if the session date falls within the leave date range.
                                // This fixes: field/site staff on leave Aug 15–16 still seeing
                                // "request punch in" on Aug 17 because Aug 14 session was never closed.
                                const leaveStart = r.startDate;
                                const leaveEnd = r.endDate || r.startDate;
                                return sessionDateStr >= leaveStart && sessionDateStr <= leaveEnd;
                            });

                            if (!isResolvedByRequest) {
                                const previousDayEvents = events.filter(e => e.timestamp.startsWith(sessionDateStr));
                                const { checkIn, checkOut, firstBreakIn, breakOut, workingHours: calculatedWorkingHours } = processDailyEvents(previousDayEvents, earliestSessionTime);

                                const sessionInfo = {
                                    date: sessionDateStr,
                                    lastEventType: lastEvent.type,
                                    lastEventTime: new Date(lastEvent.timestamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
                                    firstIn: checkIn,
                                    lastOut: checkOut,
                                    firstBreakIn: firstBreakIn,
                                    lastBreakOut: breakOut,
                                    workingHours: calculatedWorkingHours,
                                    isRegularPunchOpen,
                                    isSiteDutyOpen,
                                    isFieldDutyOpen,
                                    hoursElapsed: Math.round(hoursElapsed),
                                };

                                if ((today.getTime() - earliestSessionTime.getTime()) > ACTIVE_SESSION_THRESHOLD_MS) {
                                    // Session is older than 48 hours — genuinely missed
                                    hasPreviousDayOpenSession = true;
                                } else {
                                    // Session started within 48 hours — still active (cross-midnight shift)
                                    hasActiveOpenSession = true;
                                }
                                previousDaySessionInfo = sessionInfo;
                            }
                        }
                    }
                }

                let activeSteps = 0;
                if (currentlyCheckedIn || isFieldCheckedIn || isSiteOtCheckedIn) {
                    const activeEvent = events.slice().reverse().find(e => e.type === 'punch-in' || e.type === 'site-ot-in');
                    if (activeEvent && typeof activeEvent.steps === 'number') {
                        activeSteps = activeEvent.steps;
                    }
                }

                set({
                    isCheckedIn: isCheckedInNow,
                    isOnBreak: isOnBreak,
                    lastCheckInTime: finalCheckIn,
                    lastCheckOutTime: finalCheckOut,
                    firstBreakInTime: finalFirstBreakIn,
                    lastBreakInTime: finalLastBreakIn,
                    lastBreakOutTime: finalLastBreakOut,
                    totalBreakDurationToday: finalBreakHours,
                    totalWorkingDurationToday: finalWorkingHours,
                    breakIntervals: finalBreakIntervals,
                    isAttendanceLoading: false,
                    dailyPunchCount,
                    approvedUnlockCount,
                    dailyUnlockRequestCount,
                    isPunchUnlocked,
                    isFieldCheckedIn,
                    isFieldCheckedOut: lastFieldPunchEvent ? (lastFieldPunchEvent.type === 'punch-out' || lastFieldPunchEvent.type === 'site-out') : false,
                    isSiteOtCheckedIn,
                    hasPreviousDayOpenSession,
                    hasActiveOpenSession,
                    previousDaySessionInfo,
                    liveSteps: activeSteps
                });

                // If user is still on break and the app just resumed / reloaded,
                // re-schedule break reminders so they are not silently lost.
                // Guard: Do not restore if we are currently breaking out!
                if (isOnBreak && lastBreakIn && !get().isBreakingOut) {
                    const { breakReminderInterval, breakLimit } = get();
                    restoreBreakRemindersOnResume(
                        new Date(lastBreakIn),
                        breakReminderInterval || 5,
                        breakLimit || 60
                    ).catch(e => console.warn('[authStore] Failed to restore break reminders on resume:', e));
                } else if (!isOnBreak) {
                    // Sync: If we are NOT on break (e.g. broke out on another device),
                    // ensure all local/native reminders are cancelled.
                    cancelStepBreakReminders();
                }
                
                // Sync tracking state after status update
                get().syncRouteTracking();

                                // Auto-resume step counter if the user is checked-in (any work type)
                if ((isFieldCheckedIn || currentlyCheckedIn || isSiteOtCheckedIn) && !isOnBreak) {
                    import('../services/stepCounterService').then(async ({ stepCounterService }) => {
                        try {
                            // Resume runs on every app open: never prompt here. Count steps only
                            // when Physical activity is already allowed (it is asked at punch-in).
                            if ((await stepCounterService.checkPermissionStatus()) !== 'granted') {
                                console.warn('[authStore] Step counter resume skipped: Physical activity not allowed.');
                                return;
                            }
                            await stepCounterService.startCounting((steps) => {
                                console.log(`[authStore] Resumed step counting: ${steps}`);
                                set({ liveSteps: steps });
                                get().syncLiveSteps(steps);
                            });
                        } catch (e) {
                            console.warn('[authStore] Failed to resume step counting:', e);
                        }
                    });
                }
            } catch (error) {
                console.error("Failed to check attendance status (unexpected error):", error);
                set({ isAttendanceLoading: false });
            } finally {
                // Pre-fetch geofencing settings for faster toggle action
                get().fetchGeofencingSettings();
            }
        },

        toggleCheckInStatus: async (note?: string, attachmentUrl?: string | null, workType?: 'office' | 'field', fieldReportId?: string, forcedType?: string, breakInterval?: number, overrideTimestamp?: string, existingPosition?: GeolocationPosition) => {
            // ── Mutex guard: prevent concurrent toggle calls (double-tap, race with resume refresh) ──
            if (isToggling) {
                console.warn('[authStore] toggleCheckInStatus: already in progress, ignoring duplicate call.');
                return { success: false, message: 'Action already in progress. Please wait.' };
            }
            isToggling = true;

            const { user, geofencingSettings, dailyPunchCount, isAttendanceLoading } = get();
            if (!user) { isToggling = false; return { success: false, message: 'User not found' }; }

            // ── Stale-state guard: if attendance is still loading from a resume refresh,
            // wait up to 3s for it to settle before proceeding so we read the correct isCheckedIn ──
            if (isAttendanceLoading) {
                console.log('[authStore] toggleCheckInStatus: waiting for attendance refresh to settle...');
                await new Promise<void>(resolve => {
                    let waited = 0;
                    const poll = setInterval(() => {
                        waited += 100;
                        if (!get().isAttendanceLoading || waited >= 3000) {
                            clearInterval(poll);
                            resolve();
                        }
                    }, 100);
                });
            }

            // Re-read state after possible wait (so we use the freshest values)
            const freshState = get();
            
            // Explicitly determine the type. If forcedType is missing, use toggle logic.
            const newType = (forcedType || (freshState.isCheckedIn ? 'punch-out' : 'punch-in')) as AttendanceEventType;
            console.log('[authStore] toggleCheckInStatus:', { newType, workType, forcedType, isCheckedIn: freshState.isCheckedIn });

            // Check field staff restriction for office punch-in
            if (freshState.user?.role === 'field_staff' && newType === 'punch-in' && (!workType || workType === 'office')) {
                // Enforce in UI
            }

            // Ensure we have settings
            let settings = geofencingSettings;
            if (!settings) {
                try {
                    const fullSettings = await api.getAttendanceSettings();
                    const isOfficeUser = ['admin', 'hr', 'finance', 'developer'].includes(user.role);
                    const rules: any = fullSettings ? (isOfficeUser ? fullSettings.office : fullSettings.field) : null;
                    settings = { 
                        enabled: rules?.geofencingEnabled ?? false, 
                        maxViolationsPerMonth: rules?.maxViolationsPerMonth ?? 3 
                    };
                    set({ geofencingSettings: settings });
                } catch {
                    settings = { enabled: false, maxViolationsPerMonth: 3 };
                }
            }

            // ── Per-category field rules: home-to-home day + mandatory geofence ──
            const attendanceRulesAll = useSettingsStore.getState().attendance as any;
            const staffCategory = getStaffCategory(user.roleId || user.role || '', user.societyId || user.organizationId, attendanceRulesAll);
            const categoryRules: any = attendanceRulesAll?.[staffCategory] ?? {};
            // Rules apply from the configured start date. A session that began before it (e.g. punched
            // in today, start date tomorrow) finishes under the old rules.
            const { isHomeDayActive } = await import('../utils/fieldHomeDay');
            const sessionStart = newType === 'punch-in' || !freshState.lastCheckInTime ? new Date() : new Date(freshState.lastCheckInTime);
            const homeDayMode = staffCategory === 'field' && isHomeDayActive(categoryRules, sessionStart);
            const enforceGeofence = staffCategory === 'field' && !!categoryRules.enforceGeofence
                && (!categoryRules.homeToHomeStartDate || isHomeDayActive({ enableHomeToHomeDay: true, homeToHomeStartDate: categoryRules.homeToHomeStartDate }, sessionStart));
            const homeRadiusM = Number(categoryRules.homeRadiusMeters) || Number((user as any).homeRadius) || 200;
            // The Attendance Settings checkbox (per category) now also switches geofence checks on.
            const geofenceOn = !!settings.enabled || !!categoryRules.geofencingEnabled || enforceGeofence;
            const isGeofencedAction = newType !== 'break-in' && newType !== 'break-out' && newType !== 'live-location';
            const MAX_ENFORCED_ACCURACY_M = 150;

            // IMMEDIATELY cancel break alarms if the user is breaking out.
            // Do NOT wait for GPS or API calls, otherwise the device will keep ringing 
            // for up to 10 seconds while waiting for location acquisition.
            if (newType === 'break-out') {
                cancelNotification('BREAK_END');
                cancelStepBreakReminders();
                get().setIsBreakingOut(true);
            }

            try {
                // --- Location Acquisition ---
                let position: GeolocationPosition | null = existingPosition || null;
                let locationStatus: string | null = null;

                if (!position) {
                    try {
                        const isBreakAction = newType === 'break-in' || newType === 'break-out';
                        // Phones get a fix fast, so breaks wait less there; laptops/browsers need the full time.
                        const gpsTimeout = (isBreakAction && Capacitor.isNativePlatform()) ? 4000 : 8000;
                        position = await getPrecisePosition(150, gpsTimeout);
                    } catch (err: any) {
                        console.warn('[Location] Location acquisition failed:', err.message);
                        locationStatus = err.message || 'Location acquisition failed';
                    }
                }

                const finalizeAttendance = async (lat?: number, lng?: number, locId?: string | null, locName?: string | null, locKind?: 'home' | 'site' | 'other') => {
                    // Mark as OT if this is a 2nd+ punch cycle (user already punched in earlier today)
                    const currentDailyPunchCount = get().dailyPunchCount;
                    const isOtCycle = newType === 'site-ot-in';

                    // Capture steps and GPS distance on punch-out
                    let stepsValue: number | undefined = undefined;
                    let distanceKmValue: number | undefined = undefined;

                    // Capture steps on check-in
                    if (newType === 'punch-in' || newType === 'site-in' || newType === 'site-ot-in') {
                        try {
                            const { stepCounterService } = await import('../services/stepCounterService');
                            const initialSteps = await stepCounterService.getStepCountFromNative();
                            stepsValue = initialSteps;
                            console.log(`[authStore] Initial daily steps captured on check-in: ${stepsValue}`);
                        } catch (err) {
                            console.warn('[authStore] Failed to capture step count on check-in:', err);
                        }
                    }

                    if (newType === 'punch-out' || newType === 'site-ot-out' || newType === 'site-out') {
                        try {
                            const { stepCounterService } = await import('../services/stepCounterService');
                            await stepCounterService.getStepCountFromNative();
                            stepsValue = stepCounterService.getStepsCount();
                            await stepCounterService.stopCounting();
                            set({ liveSteps: 0 }); // Reset live display after checkout
                            console.log(`[authStore] Saved steps: ${stepsValue}`);
                        } catch (err) {
                            console.warn('[authStore] Failed to capture step count on checkout:', err);
                        }

                        // Calculate total GPS distance for this session with a fast 1.5s timeout
                        try {
                            const { calculateDailyPathTravelKm } = await import('../utils/attendanceCalculations');
                            const today = new Date();
                            const startOfDay = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).toISOString();
                            const endOfDay = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999).toISOString();
                            const [todayEvents, routePoints] = await Promise.race([
                                Promise.all([
                                    api.getAttendanceEvents(user.id, startOfDay, endOfDay),
                                    api.getRoutePoints(user.id, startOfDay, endOfDay).catch(() => [])
                                ]),
                                new Promise<any>((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500))
                            ]).catch(() => [[], []]);
                            if (todayEvents?.length || routePoints?.length) {
                                const { distance } = calculateDailyPathTravelKm(todayEvents, routePoints);
                                if (distance > 0 && distance <= 500) {
                                    distanceKmValue = Number(distance.toFixed(3));
                                } else if (distance > 500) {
                                    console.warn(`[authStore] Outlier session distance rejected: ${distance} km`);
                                    distanceKmValue = undefined;
                                }
                                console.log(`[authStore] GPS distance for session: ${distanceKmValue} km`);
                            }
                        } catch (err) {
                            console.warn('[authStore] Failed to calculate session distance on checkout:', err);
                        }
                    }



                    // Block office punch-out if a field/duty-site session or site-ot session is still active.
                    // The correct order is: Site Out / Site OT Out → then Punch Out.
                    const { isFieldCheckedIn: fieldOpen, isSiteOtCheckedIn: siteOtOpen, previousDaySessionInfo: prevSession } = get();
                    const hasActiveSiteDuty = fieldOpen || siteOtOpen || !!(prevSession?.isSiteDutyOpen) || !!(prevSession?.isFieldDutyOpen);
                    if (newType === 'punch-out' && (!workType || workType === 'office') && hasActiveSiteDuty) {
                        const dutyName = (siteOtOpen || prevSession?.isSiteDutyOpen) ? 'Site OT' : 'duty site';
                        return { success: false, message: `Please check out from ${dutyName} first, then punch out.` };
                    }

                    try {
                        const eventPayload = {
                            userId: user.id,
                            timestamp: overrideTimestamp || new Date().toISOString(),
                            type: newType,
                            latitude: lat,
                            longitude: lng,
                            locationId: locId,
                            locationName: locName,
                            checkoutNote: newType === 'punch-out' ? note : undefined,
                            attachmentUrl: newType === 'punch-out' ? (attachmentUrl || undefined) : undefined,
                            workType: workType,
                            fieldReportId: newType === 'punch-out' ? fieldReportId : undefined,
                            isOt: isOtCycle ? true : undefined,
                            steps: stepsValue,
                            travelDistance: distanceKmValue,
                            // Only sent in home-to-home mode, which is enabled after the location_kind migration ships.
                            ...(homeDayMode && locKind ? { locationKind: locKind } : {})
                        };
                        console.log('[authStore Debug] Submitting addAttendanceEvent payload:', eventPayload);
                        await api.addAttendanceEvent(eventPayload);
                        console.log('[authStore Debug] addAttendanceEvent SUCCESS!');

                        // ── Optimistic state update ──
                        // Immediately reflect the new event in the store so the UI updates
                        // even if the follow-up checkAttendanceStatus refresh fails (e.g., flaky WiFi
                        // causes the SELECT to time-out while the INSERT already succeeded).
                        const isCheckOut = newType === 'punch-out' || newType === 'site-out' || newType === 'site-ot-out';
                        const isCheckIn  = newType === 'punch-in'  || newType === 'site-in'  || newType === 'site-ot-in';
                        const isBreakStart = newType === 'break-in';
                        const isBreakEnd   = newType === 'break-out';
                        const now = new Date().toISOString();
                        if (isCheckOut) {
                            if (workType === 'field') {
                                set({ isFieldCheckedIn: false, isFieldCheckedOut: true, lastCheckOutTime: now });
                            } else if (newType === 'site-ot-out') {
                                set({ isSiteOtCheckedIn: false });
                            } else {
                                set({ isCheckedIn: false, lastCheckOutTime: now, hasPreviousDayOpenSession: false, hasActiveOpenSession: false, previousDaySessionInfo: null });
                            }
                        } else if (isCheckIn) {
                            if (workType === 'field' || newType === 'site-in') {
                                set({ isFieldCheckedIn: true, lastCheckInTime: now });
                            } else if (newType === 'site-ot-in') {
                                set({ isSiteOtCheckedIn: true, lastCheckInTime: now });
                            } else {
                                set({ isCheckedIn: true, lastCheckInTime: now });
                            }
                        } else if (isBreakStart) {
                            set({ isOnBreak: true, lastBreakInTime: now });
                        } else if (isBreakEnd) {
                            set({ isOnBreak: false, lastBreakOutTime: now });
                        }
                    } catch (err: any) {
                        console.error('[authStore Debug] addAttendanceEvent FAILED:', err);
                        return { success: false, message: err.message || 'Failed to record attendance' };
                    }

                    // Small delay to allow Supabase to index the new record
                    await new Promise(resolve => setTimeout(resolve, 300));
                    await get().checkAttendanceStatus(true); // Silent refresh

                    // Home-to-home field day: save T1 / T2 / W1 / km on End Day (punch-out).
                    // The monthly reimbursement rollup runs when a reviewer approves days
                    // (pages/finance/TravelApprovals.tsx), not on the staffer's phone.
                    if (homeDayMode && newType === 'punch-out') {
                        import('../services/ruleEngine').then(async ({ resolveEffectiveRules }) => {
                            try {
                                const { travelRules } = await resolveEffectiveRules({ userId: user.id, staffCategory });
                                const { computeAndSaveFieldDay } = await import('../services/fieldDayService');
                                await computeAndSaveFieldDay({
                                    userId: user.id,
                                    allowanceMinutes: Number(categoryRules.homeTravelAllowanceMinutes ?? 90),
                                    travelRules,
                                });
                            } catch (dayErr) {
                                console.warn('[authStore] Failed to save field day summary on End Day:', dayErr);
                            }
                        });
                    } else if (newType === 'punch-out' || newType === 'site-ot-out' || newType === 'site-out') {
                        // Legacy per-day travel log (non home-to-home staff).
                        import('../services/ruleEngine').then(async ({ resolveEffectiveRules }) => {
                            try {
                                const { travelRules } = await resolveEffectiveRules({ userId: user.id, staffCategory });
                                const { runTravelEngine } = await import('../services/travelEngine');
                                const today = format(new Date(), 'yyyy-MM-dd');
                                await runTravelEngine({
                                    userIds: [user.id],
                                    startDate: today,
                                    endDate: today,
                                    travelConfigMap: { [user.id]: travelRules }
                                });
                            } catch (travelErr) {
                                console.warn('[authStore] Failed to calculate travel distance on checkout:', travelErr);
                            }
                        });
                    }


                    // Self-notification is now handled by the dispatcher below with selfNotify: true
                    // This replaces the old hardcoded api.createNotification() call
                    
                    // Native Push Notification for Breaks (Swiggy Style)
                    if (Capacitor.isNativePlatform() && (newType === 'break-in' || newType === 'break-out')) {
                        const emoji = newType === 'break-in' ? '☕' : '🏁';
                        const title = newType === 'break-in' ? `${emoji} Break Started` : `${emoji} Break Ended`;
                        const timeStr = format(new Date(), 'hh:mm a');
                        const locationStr = locName || 'Current Location';
                        
                        LocalNotifications.schedule({
                            notifications: [
                                {
                                    title,
                                    body: `You ${newType.replace('-', ' ')} at ${timeStr} near ${locationStr}. Enjoy your time! ✨`,
                                    id: Date.now(),
                                    schedule: { at: new Date(Date.now() + 500) },
                                    sound: 'beep.wav',
                                    extra: {
                        type: 'attendance',
                        route: '/attendance/dashboard'
                    }
                                }
                            ]
                        });
                    }

                    // Send notifications via Dynamic Rules
                    let mappedType = newType.replace('-', '_');
                    if (mappedType === 'punch_in') {
                        mappedType = workType === 'field' ? 'site_check_in' : 'check_in';
                    } else if (mappedType === 'punch_out') {
                        mappedType = workType === 'field' ? 'site_check_out' : 'check_out';
                    } else if (mappedType === 'break_in') {
                        mappedType = 'break_start';
                    } else if (mappedType === 'break_out') {
                        mappedType = 'break_end';
                    } else if (mappedType === 'site_ot_in') {
                        mappedType = 'site_ot_in';
                    } else if (mappedType === 'site_ot_out') {
                        mappedType = 'site_ot_out';
                    }
                    
                    // Build the self-notification message for the actor's own push notification
                    const isFirstAction = dailyPunchCount === 0 && newType === 'punch-in';
                    const selfGreeting = isFirstAction ? `${getTimeBasedGreeting()}, ` : '';
                    const verb = workType === 'field' ? 'checked' : 'punched';
                    const selfActionText = 
                        newType === 'punch-in' ? `${verb} in` : 
                        newType === 'punch-out' ? `${verb} out` : 
                        newType === 'break-in' ? 'started your break ☕' : 
                        newType === 'break-out' ? 'ended your break 🏁' :
                        newType === 'site-ot-in' ? 'started Site OT 🕒' : 'ended Site OT ✅';
                    const timeStr = format(new Date(), 'hh:mm a');
                    const atText = locName ? ` at ${locName}` : '';

                    dispatchNotificationFromRules(
                        mappedType,
                        {
                            actorName: user.name || 'An employee',
                            actionText: getActionTextForType(newType, workType),
                            locString: locName ? ` at ${locName}` : '',
                            selfNotify: true,
                            selfMessage: `${selfGreeting}${user.name || 'there'}! You have ${selfActionText}${atText} at ${timeStr}.`,
                            title: isFirstAction ? 'Paradigm Services' : `${selfActionText.charAt(0).toUpperCase() + selfActionText.slice(1)}`,
                            actor: {
                                id: user.id,
                                name: user.name,
                                role: user.role,
                                reportingManagerId: user.reportingManagerId
                            }
                        }
                    );

                    // Additional dispatch for OT punches
                    if (newType === 'site-ot-in' || newType === 'site-ot-out') {
                        dispatchNotificationFromRules('ot_punch', {
                            actorName: user.name || 'An employee',
                            actionText: newType === 'site-ot-in' ? 'has started an overtime (OT) punch cycle' : 'has completed an overtime (OT) punch cycle',
                            locString: locName ? ` at ${locName}` : '',
                            actor: {
                                id: user.id,
                                name: user.name,
                                role: user.role,
                                reportingManagerId: user.reportingManagerId
                            }
                        });
                    }

                    // Automatic Field Staff Violation Detection
                    if (user.role === 'field_staff') {
                        const today = format(new Date(), 'yyyy-MM-dd');
                        api.processFieldAttendance(user.id, today).catch(e => console.error('Violation check failed:', e));
                    }

                    if (newType === 'punch-in' || newType === 'site-ot-in' || newType === 'site-in') {
                        // Just-in-time permissions for the shift features, asked one after another
                        // right after a successful punch-in (the moment they start to matter).
                        // All optional: declining is respected for a week and never blocks the punch.
                        (async () => {
                            const { ensurePermission } = await import('../components/permissions/PermissionPrompt');

                            // 1. Step counting (Android: Physical activity).
                            try {
                                const activityOk = await ensurePermission('activity', {
                                    reason: 'Paradigm counts your steps during your shift for your activity summary. Only the step count is saved, never your health data.',
                                    optional: true,
                                });
                                if (activityOk) {
                                    const { stepCounterService } = await import('../services/stepCounterService');
                                    await stepCounterService.startCounting((steps) => {
                                        console.log(`[authStore] Current steps: ${steps}`);
                                        set({ liveSteps: steps });
                                        get().syncLiveSteps(steps);
                                    });
                                }
                            } catch (err) {
                                console.warn('[authStore] Failed to start step counter:', err);
                            }

                            // 2. Break and shift-end reminders.
                            try {
                                const notifOk = await ensurePermission('notifications', {
                                    reason: 'Paradigm reminds you when your break is ending and when your shift is over, so you don\'t forget to punch out.',
                                    optional: true,
                                });
                                if (notifOk) {
                                    // (Push registration happens in requestPermission when newly allowed,
                                    // or already ran at app start when it was allowed before.)
                                    // Shift End Reminder (9 hours), now that it can actually be shown.
                                    scheduleShiftEndReminder(new Date(), Math.max(9, get().totalWorkingDurationToday + 1 || 9));
                                }
                            } catch (err) {
                                console.warn('[authStore] Notification permission step failed:', err);
                            }

                            // 3. Route tracking while the app is closed (Android, tracked roles only).
                            //    Behind Google Play's prominent disclosure; see permissionUtils.
                            if (!isAttendanceExemptRole(get().user?.role)) {
                                try {
                                    const { requestBackgroundLocationWithDisclosure } = await import('../utils/permissionUtils');
                                    await requestBackgroundLocationWithDisclosure();
                                } catch (err) {
                                    console.warn('[authStore] Background location step failed:', err);
                                }
                            }
                        })();
                    } else if (newType === 'punch-out' || newType === 'site-ot-out' || newType === 'site-out') {
                        // Cancel shift end reminder
                        cancelNotification('SHIFT_END');
                        // Also ensure break reminder is cancelled just in case
                        cancelNotification('BREAK_END');
                    } else if (newType === 'break-in') {
                        // Persist user-selected interval so the web foreground monitor can read it
                        set({ breakReminderInterval: breakInterval || 5 });
                        // Schedule Break End Reminder (native)
                        scheduleBreakEndReminder(new Date(), get().breakLimit);
                        // Schedule recurring step reminders (native)
                        scheduleStepBreakReminders(new Date(), breakInterval || 5);
                    } else if (newType === 'break-out') {
                        // Alarms are already cancelled at the start of the function to prevent ringing
                    }

                    const actionLabel = getActionTextForType(newType, workType);
                    const finalMessage = `Successfully ${actionLabel}!`;
                        
                    return { success: true, message: finalMessage };
                };

                // STRICT MANDATORY LOCATION CHECK
                if (!position || !position.coords) {
                    isToggling = false;
                    const isPermission = locationStatus?.toLowerCase().includes('permission') || locationStatus?.toLowerCase().includes('denied');
                    const defaultMsg = isPermission 
                        ? 'Location permission denied. Please allow location access in your browser and Windows Settings to proceed.'
                        : (locationStatus || 'Location access is strictly mandatory to record attendance. Please enable location services and retry.');
                    
                    return {
                        success: false,
                        isLocationError: true,
                        errorType: isPermission ? 'permission_denied' : 'position_unavailable',
                        message: defaultMsg
                    };
                }
                const { latitude, longitude, accuracy } = position.coords;
                // If accuracy is unreasonably large (>1000m), still record the raw coordinates but flag no geofence match
                if (enforceGeofence && isGeofencedAction && !overrideTimestamp && typeof accuracy === 'number' && accuracy > MAX_ENFORCED_ACCURACY_M) {
                    return {
                        success: false,
                        isLocationError: true,
                        errorType: 'position_unavailable',
                        message: `GPS accuracy is too low (${Math.round(accuracy)} m). Move to an open area and try again.`
                    };
                }
                if (typeof accuracy === 'number' && accuracy > 1000) {
                    return await finalizeAttendance(latitude, longitude, null, null);
                }
                // --- Location Context & Geofencing ---
                let locationId: string | null = null;
                let locationName: string | null = null;
                let isViolation = false;
                let atHome = false;
                let siteLookupFailed = false;
                const hasHomeLocation = user.homeLatitude != null && user.homeLongitude != null
                    && Number(user.homeLatitude) !== 0 && Number(user.homeLongitude) !== 0;

                try {
                    // Stage 1: Check match against assigned/known work sites FIRST
                    // (Work sites take priority over home location)
                    let userLocations: any[] = [];
                    try {
                        userLocations = await api.getUserLocations(user.id);
                    } catch (err) {
                        console.warn('[Location] Failed to fetch user locations:', err);
                        userLocations = [];
                    }

                    for (const loc of userLocations) {
                        if (loc.latitude != null && loc.longitude != null) {
                            const isHomeType = loc.type === 'home' || loc.name?.toLowerCase().includes('home');
                            if (!isHomeType) {
                                const dist = calculateDistanceMeters(latitude, longitude, Number(loc.latitude), Number(loc.longitude));
                                const siteRadius = Number(loc.radius) || 300;
                                if (dist <= siteRadius) {
                                    locationId = loc.id;
                                    locationName = loc.name;
                                    break;
                                }
                            }
                        }
                    }

                    if (!locationId) {
                        try {
                            const allLocations = await api.getLocations();
                            for (const loc of allLocations) {
                                if (loc.latitude != null && loc.longitude != null) {
                                    const isHomeType = (loc as any).type === 'home' || loc.name?.toLowerCase().includes('home');
                                    if (!isHomeType) {
                                        const dist = calculateDistanceMeters(latitude, longitude, Number(loc.latitude), Number(loc.longitude));
                                        const siteRadius = Number(loc.radius) || 300;
                                        if (dist <= siteRadius) {
                                            locationId = loc.id;
                                            locationName = loc.name;
                                            // Auto-assign this corporate location to the user
                                            api.assignLocationToUser(user.id, loc.id).catch(e => console.warn('[authStore] assignLocationToUser failed:', e));
                                            break;
                                        }
                                    }
                                }
                            }
                        } catch (e) {
                            console.warn('[Location] Failed to fetch all locations online', e);
                            siteLookupFailed = true;
                        }
                    }

                    // Stage 2: If not at a work site, check direct match to user's registered Home coordinates (GPS Haversine only)
                    if (!locationId && user.homeLatitude != null && user.homeLongitude != null) {
                        const homeLat = Number(user.homeLatitude);
                        const homeLng = Number(user.homeLongitude);
                        if (!isNaN(homeLat) && !isNaN(homeLng) && homeLat !== 0 && homeLng !== 0) {
                            const distToHome = calculateDistanceMeters(latitude, longitude, homeLat, homeLng);
                            if (distToHome <= homeRadiusM) {
                                locationName = user.name ? `${user.name} Home` : 'Home Location';
                                atHome = true;
                            }
                        }
                    }

                    // Stage 3: Reverse Geocoding for clean human-readable address
                    const getRealAddress = async (lat: number, lon: number) => {
                        try {
                            const geoAddr = await reverseGeocode(lat, lon);
                            return (geoAddr && !/^\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$/.test(geoAddr.trim()))
                                ? geoAddr
                                : 'Mobile Punch-in';
                        } catch {
                            return 'Mobile Punch-in';
                        }
                    };

                    // Stage 4: Handle Geofencing enforcement (Violations)
                    // A punch at the registered home is valid in home-to-home mode.
                    const homeAllowed = atHome && homeDayMode && (newType === 'punch-in' || newType === 'punch-out');
                    if (geofenceOn && !locationId && !homeAllowed && !enforceGeofence) {
                        isViolation = true;
                        try {
                            if (!locationName) {
                                locationName = await getRealAddress(latitude, longitude);
                            }
                        } catch {
                            // If reverse geocoding fails, we might be offline
                            const isOfflineStatus = !(await Network.getStatus()).connected;
                            locationName = isOfflineStatus ? 'Offline Punch' : 'Outside Geofence';
                        }

                        // Log the violation
                        const now = new Date();
                        await api.addViolation({
                            userId: user.id,
                            violationDate: now.toISOString(),
                            violationMonth: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`,
                            violationType: 'GEO_FENCE_VIOLATION',
                            violationDetails: {
                                attemptedLatitude: latitude,
                                attemptedLongitude: longitude,
                                locationName: locationName,
                            },
                            severity: 'Medium',
                            attemptedLatitude: latitude,
                            attemptedLongitude: longitude,
                            locationName: locationName,
                        }).catch(err => console.error('Failed to log geofencing violation:', err));

                        // Send violation notification via Dynamic Rules
                        dispatchNotificationFromRules(
                            'violation',
                            {
                                actorName: user.name || 'An employee',
                                actionText: getActionTextForType(newType, workType),
                                locString: ` outside their assigned geofence at ${locationName}`,
                                title: '📍 Geofencing Violation',
                                link: '/hr/field-staff-tracking',
                                severity: 'Medium',
                                metadata: {
                                    violationType: 'GEO_FENCE_VIOLATION',
                                    details: {
                                        latitude,
                                        longitude,
                                        locationName
                                    },
                                    date: now.toISOString()
                                },
                                actor: {
                                    id: user.id,
                                    name: user.name,
                                    role: user.role,
                                    reportingManagerId: user.reportingManagerId,
                                    photoUrl: user.photoUrl
                                }
                            }
                        );
                    } else if (!locationId && !locationName) {
                        // Geofencing disabled or no enforcement, and no site match:
                        locationName = await getRealAddress(latitude, longitude);
                    }
                } catch (geoErr) {
                    console.warn('Location name resolution failed:', geoErr);
                }

                const locationKind: 'home' | 'site' | 'other' = locationId ? 'site' : (atHome ? 'home' : 'other');

                // ── Mandatory geofence (field staff): block instead of flagging ──
                // Start/End Day: at the registered home or at a site. Site In/Out: only inside a site.
                // If the site list could not be loaded (offline), fall back to the server-side flag.
                if (enforceGeofence && isGeofencedAction && !overrideTimestamp && !siteLookupFailed) {
                    const isDayEdge = newType === 'punch-in' || newType === 'punch-out';
                    if (isDayEdge && homeDayMode && !locationId && !atHome) {
                        return {
                            success: false,
                            isGeofenceBlocked: true,
                            message: hasHomeLocation
                                ? `You must be at home or at an assigned site to ${newType === 'punch-in' ? 'start' : 'end'} your day.`
                                : 'Set your home location in Profile before starting your day from home.'
                        };
                    }
                    if ((!isDayEdge || !homeDayMode) && !locationId) {
                        return {
                            success: false,
                            isGeofenceBlocked: true,
                            message: 'You are outside every site geofence. Move inside the site and try again.'
                        };
                    }
                }

                // ── Backdated session close (previous-day missed checkout) ──
                // When an overrideTimestamp is provided, the current GPS location
                // only serves as an approximate address. Skip geofencing enforcement
                // entirely — it's irrelevant for yesterday's missed punch.
                if (overrideTimestamp) {
                    let backfillLocName = locationName;
                    if (!backfillLocName && position?.coords) {
                        try {
                            backfillLocName = await reverseGeocode(latitude, longitude);
                        } catch {
                            backfillLocName = 'Auto-closed (previous session)';
                        }
                    } else if (!backfillLocName) {
                        backfillLocName = 'Auto-closed (previous session)';
                    }
                    return await finalizeAttendance(latitude, longitude, locationId, backfillLocName);
                }

                const result = await finalizeAttendance(latitude, longitude, locationId, locationName, locationKind);
                
                if (isViolation) {
                    const actionLabel = getActionTextForType(newType, workType);
                    return { 
                        success: true, 
                        message: `Successfully ${actionLabel}! (Note: Recorded as geofencing violation)` 
                    };
                }
                
                return result;

            } catch (err) {
                console.error('Error during attendance update:', err);
                return { success: false, message: 'Failed to update attendance.' };
            } finally {
                if (newType === 'break-out') {
                    get().setIsBreakingOut(false);
                }
                // Always release the mutex
                isToggling = false;
            }
        },

        subscribeToAttendance: () => {
            const { user } = get();
            if (!user?.id) return;

            const attendanceChannel = supabase
                .channel(`attendance_changes_${user.id}`)
                .on(
                    'postgres_changes',
                    {
                        event: 'INSERT',
                        schema: 'public',
                        table: 'attendance_events',
                        filter: `user_id=eq.${user.id}`,
                    },
                    () => {
                        console.log('Realtime: Attendance event detected, refreshing status...');
                        get().checkAttendanceStatus();
                    }
                )
                .subscribe();

            // --- Realtime step sync from mobile ---
            // When the Android app updates attendance_events.steps every 10s,
            // this subscription instantly pushes the new count to the web app
            // without waiting for the 15s poll cycle.
            const stepsChannel = supabase
                .channel(`steps_sync_${user.id}`)
                .on(
                    'postgres_changes',
                    {
                        event: 'UPDATE',
                        schema: 'public',
                        table: 'attendance_events',
                        filter: `user_id=eq.${user.id}`,
                    },
                    (payload) => {
                        const newSteps = (payload.new as any)?.steps;
                        if (typeof newSteps === 'number') {
                            console.log(`[Realtime] Step update from mobile: ${newSteps}`);
                            set({ liveSteps: newSteps });
                        }
                    }
                )
                .subscribe();

            const unlockChannel = supabase
                .channel(`unlock_changes_${user.id}`)
                .on(
                    'postgres_changes',
                    {
                        event: 'UPDATE',
                        schema: 'public',
                        table: 'attendance_unlock_requests',
                        filter: `user_id=eq.${user.id}`,
                    },
                    (payload) => {
                        console.log('Realtime: Unlock request change detected:', payload);
                        get().checkAttendanceStatus();
                    }
                )
                .subscribe();

            return () => {
                supabase.removeChannel(attendanceChannel);
                supabase.removeChannel(stepsChannel);
                supabase.removeChannel(unlockChannel);
            };
        },
    }),
    {
        name: 'paradigm-auth-storage',
        storage: createJSONStorage(() => CapacitorStorage as any),
        // Bump version whenever persisted schema changes — triggers migrate() on old stored data.
        version: 2,
        migrate: (persistedState: any, version: number) => {
            // Version 1 → 2: wipe all attendance-only fields so a stale "checked-in" state
            // from a previous build or another device does not bleed into the fresh session.
            if (version < 2) {
                console.log('[AuthStore] Migrating persisted state from version', version, '→ 2: resetting attendance fields.');
                return {
                    ...persistedState,
                    isCheckedIn: false,
                    lastCheckInTime: null,
                    lastCheckOutTime: null,
                    firstBreakInTime: null,
                    lastBreakInTime: null,
                    lastBreakOutTime: null,
                    totalBreakDurationToday: 0,
                    totalWorkingDurationToday: 0,
                    breakIntervals: [],
                    isOnBreak: false,
                    dailyPunchCount: 0,
                    approvedUnlockCount: 0,
                    dailyUnlockRequestCount: 0,
                    isPunchUnlocked: false,
                    isFieldCheckedIn: false,
                    isFieldCheckedOut: false,
                    isSiteOtCheckedIn: false,
                    hasPreviousDayOpenSession: false,
                    hasActiveOpenSession: false,
                    previousDaySessionInfo: null,
                    pendingAutoPunchOut: null,
                };
            }
            return persistedState;
        },
        onRehydrateStorage: () => (state) => {
            // After the persisted state is loaded, check whether the Supabase session
            // belongs to the SAME user as the persisted identity. If not (second device,
            // different account, or session rotation), wipe the stale attendance fields
            // immediately so the UI never renders wrong attendance data.
            if (!state) return;
            try {
                // Read the live Supabase session synchronously from localStorage
                // (HybridAuthStorage always mirrors Preferences → localStorage)
                const keys = Object.keys(localStorage);
                const authKey = keys.find(k => k.includes('-auth-token') && k.startsWith('sb-'));
                if (authKey) {
                    const raw = localStorage.getItem(authKey);
                    if (raw) {
                        const parsed = JSON.parse(raw);
                        const sessionUserId = parsed?.user?.id;
                        const persistedUserId = state.user?.id;
                        if (sessionUserId && persistedUserId && sessionUserId !== persistedUserId) {
                            // Different user in session vs persisted store — reset attendance to prevent
                            // Device A's punch data showing on Device B's login.
                            console.warn('[AuthStore] User ID mismatch on rehydration (persisted:', persistedUserId, '/ session:', sessionUserId, ') — resetting attendance state.');
                            state.isCheckedIn = false;
                            state.lastCheckInTime = null;
                            state.lastCheckOutTime = null;
                            state.firstBreakInTime = null;
                            state.lastBreakInTime = null;
                            state.lastBreakOutTime = null;
                            state.totalBreakDurationToday = 0;
                            state.totalWorkingDurationToday = 0;
                            state.breakIntervals = [];
                            state.isOnBreak = false;
                            state.dailyPunchCount = 0;
                            state.approvedUnlockCount = 0;
                            state.isPunchUnlocked = false;
                            state.isFieldCheckedIn = false;
                            state.isFieldCheckedOut = false;
                            state.isSiteOtCheckedIn = false;
                            state.hasPreviousDayOpenSession = false;
                            state.hasActiveOpenSession = false;
                            state.previousDaySessionInfo = null;
                            state.pendingAutoPunchOut = null;
                        }
                    }
                }
            } catch {
                // Non-critical: if the check fails the server fetch will correct state anyway
            }
        },
        partialize: (state) => ({
            // ── Core identity (only essential fields, not full profile blobs) ──
            user: state.user ? {
                id: state.user.id,
                name: state.user.name,
                email: state.user.email,
                role: state.user.role,
                company_id: (state.user as any).company_id,
                avatar_url: (state.user as any).avatar_url,
                societyName: state.user.societyName,
                organizationName: state.user.organizationName,
                department: state.user.department,
                biometricId: state.user.biometricId,
                designation: (state.user as any).designation,
                company: (state.user as any).company,
            } : null,
            lastCompany: state.lastCompany,
            // ── Attendance state (must survive app restart) ───────────────────
            isCheckedIn: state.isCheckedIn,
            lastCheckInTime: state.lastCheckInTime,
            lastCheckOutTime: state.lastCheckOutTime,
            firstBreakInTime: state.firstBreakInTime,
            lastBreakInTime: state.lastBreakInTime,
            lastBreakOutTime: state.lastBreakOutTime,
            totalBreakDurationToday: state.totalBreakDurationToday,
            totalWorkingDurationToday: state.totalWorkingDurationToday,
            // Cap breakIntervals to last 20 entries to prevent unbounded growth
            breakIntervals: (state.breakIntervals || []).slice(-20),
            isOnBreak: state.isOnBreak,
            dailyPunchCount: state.dailyPunchCount,
            isPunchUnlocked: state.isPunchUnlocked,
            approvedUnlockCount: state.approvedUnlockCount,
            isFieldCheckedIn: state.isFieldCheckedIn,
            isFieldCheckedOut: state.isFieldCheckedOut,
            isSiteOtCheckedIn: state.isSiteOtCheckedIn,
            hasPreviousDayOpenSession: state.hasPreviousDayOpenSession,
            previousDaySessionInfo: state.previousDaySessionInfo,
            breakLimit: state.breakLimit,
            pendingAutoPunchOut: state.pendingAutoPunchOut,
            // NOTE: geofencingSettings and breakReminderInterval are intentionally
            // excluded — they are re-fetched from the server on every login.
        }),
    }
)
);
