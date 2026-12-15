import { LocalNotifications, LocalNotificationSchema } from '@capacitor/local-notifications';
import { Geolocation } from '@capacitor/geolocation';
import { Capacitor } from '@capacitor/core';
// Asking for camera, location, notifications and physical activity lives in
// services/devicePermissions.ts and components/permissions/PermissionPrompt.tsx (just in time).
// This file keeps notification scheduling and the background-location disclosure.
import { useAlertToneStore } from '../store/alertToneStore';
import { scheduleBreakAlarm, cancelBreakAlarm } from '../plugins/breakAlarmPlugin';

interface CordovaPermissions {
    BLUETOOTH_SCAN?: string;
    BLUETOOTH_CONNECT?: string;
    BLUETOOTH_ADVERTISE?: string;
    READ_MEDIA_AUDIO?: string;
    ACCESS_BACKGROUND_LOCATION?: string;
    hasPermission: (permission: string, callback: (status: { hasPermission: boolean }) => void) => void;
    requestPermission: (permission: string, success: (status: unknown) => void, error: (err: unknown) => void) => void;
    requestPermissions: (permissions: string[], success: (status: unknown) => void, error: (err: unknown) => void) => void;
}

/**
 * cordova-plugin-android-permissions registers itself at cordova.plugins.permissions
 * (android/app/src/main/assets/public/cordova_plugins.js). Reading only window.plugins (as this
 * did before) always found nothing, so background location was never requested.
 */
const getCordovaPermissions = (): CordovaPermissions | undefined => {
    const w = window as unknown as {
        cordova?: { plugins?: { permissions?: CordovaPermissions } };
        plugins?: { permissions?: CordovaPermissions };
    };
    return w.cordova?.plugins?.permissions || w.plugins?.permissions;
};

// Notification IDs to ensure we can cancel them specifically
const NOTIFICATION_IDS = {
    SHIFT_END: 1001,
    BREAK_END: 1002,
    RECURRING_BREAK: 2000, // Base ID for recurring break reminders
};

// ─── Web-side break reminder state ──────────────────────────────────────────
// Stores active setInterval IDs so we can cancel them on break-out or re-schedule.
let _webBreakIntervalId: ReturnType<typeof setInterval> | null = null;
let _webBreakEndTimeoutId: ReturnType<typeof setTimeout> | null = null;
let _webBreakStepCount = 0;

/**
 * Show a browser Notification (works on web / PWA).
 * Silently no-ops if permission is not granted.
 */
const showWebNotification = (title: string, body: string) => {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission !== 'granted') return;
    try {
        new Notification(title, { body, icon: '/logos/paradigm-logo.png' });
    } catch (e) {
        console.warn('[WebNotif] Failed to show notification:', e);
    }
};

/**
 * Register action buttons for break reminder notifications.
 * Must be called on app boot (not just on permission grant) so they
 * survive app restarts without re-requesting permissions.
 */
export const registerBreakNotificationActions = async () => {
    if (!Capacitor.isNativePlatform()) return;
    try {
        await LocalNotifications.registerActionTypes({
            types: [
                {
                    id: 'BREAK_REMINDER_ACTIONS',
                    actions: [
                        {
                            id: 'CONTINUE_BREAK',
                            title: 'Still on Break ☕',
                            foreground: true,
                        },
                        {
                            id: 'RESUME_WORK',
                            title: 'Break Out Now 🏁',
                            foreground: true,
                            destructive: true,
                        }
                    ]
                }
            ]
        });
        console.log('[PermissionUtils] Break notification actions registered.');
    } catch (error) {
        console.error('[PermissionUtils] Failed to register action types:', error);
    }
};

/**
 * Update the break_reminders Android notification channel with the user's selected tone.
 * Call this when the user changes their preferred alert tone in Settings.
 */
export const updateBreakReminderChannelSound = async () => {
    if (!Capacitor.isNativePlatform()) return;
    try {
        const toneFilename = useAlertToneStore.getState().getNativeFilename();
        // If it's a native ringtone, the Java RingtonePlugin already handles the channel.
        // On boot, the channel already exists in Android, so we don't need to touch it.
        if (toneFilename === '__native_ringtone__') {
            console.log(`[PermissionUtils] break_reminders channel uses native system ringtone.`);
            return;
        }

        // Delete and recreate the channel so the new sound takes effect.
        // Android does NOT allow updating the sound of an existing channel once created.
        try { 
            await LocalNotifications.deleteChannel({ id: 'break_reminders' }); 
        } catch { 
            // channel might not exist yet, safe to ignore
        }
        await LocalNotifications.createChannel({
            id: 'break_reminders',
            name: 'Break Status Reminders',
            description: 'Periodic break reminder alerts. Customize the alert tone in Settings.',
            importance: 5,
            visibility: 1,
            sound: toneFilename, // no extension
            vibration: true,
            lights: true,
        });
        console.log(`[PermissionUtils] break_reminders channel updated with sound: ${toneFilename}`);
    } catch (error) {
        console.error('[PermissionUtils] Failed to update break channel sound:', error);
    }
};

/**
 * Android only: request ACCESS_BACKGROUND_LOCATION behind the Google Play prominent disclosure.
 * Requires foreground location to be granted first (Android 11+ rejects it otherwise).
 * Returns true if background location is granted.
 */
export const requestBackgroundLocationWithDisclosure = async (): Promise<boolean> => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return false;
    const permissions = getCordovaPermissions();
    const bgPerm = permissions?.ACCESS_BACKGROUND_LOCATION;
    if (!permissions || !bgPerm) return false;

    const fg = await Geolocation.checkPermissions();
    if (fg.location !== 'granted' && fg.coarseLocation !== 'granted') return false;

    const has = await new Promise<boolean>((resolve) =>
        permissions.hasPermission(bgPerm, (s) => resolve(!!s?.hasPermission)));
    if (has) return true;

    // Asked at punch-in: "No thanks" is respected for a week instead of asking every shift.
    const declinedKey = 'perm:notNow:backgroundLocation';
    const declinedAt = Number(localStorage.getItem(declinedKey) || 0);
    if (declinedAt && Date.now() - declinedAt < 7 * 24 * 60 * 60 * 1000) return false;

    const { showBackgroundLocationDisclosure } = await import('../components/permissions/BackgroundLocationDisclosure');
    const accepted = await showBackgroundLocationDisclosure();
    if (!accepted) {
        localStorage.setItem(declinedKey, String(Date.now()));
        return false;
    }
    localStorage.removeItem(declinedKey);

    const result = await new Promise<unknown>((resolve) =>
        permissions.requestPermission(bgPerm, (s) => resolve(s), (err) => resolve(err)));
    return !!(result as { hasPermission?: boolean } | undefined)?.hasPermission;
};

/**
 * Schedule a "Shift End" reminder.
 */
export const scheduleShiftEndReminder = async (startTime: Date, shiftDurationHours: number = 9) => {
    if (!Capacitor.isNativePlatform()) return; // Shift-end reminder stays native-only
 
    try {
        const endTime = new Date(startTime.getTime() + shiftDurationHours * 60 * 60 * 1000);
        if (endTime <= new Date()) return;
 
        await LocalNotifications.schedule({
            notifications: [
                {
                    title: 'Shift Ending Soon 🏠',
                    body: 'Your 9-hour shift is about to end. Don\'t forget to punch out!',
                    id: NOTIFICATION_IDS.SHIFT_END,
                    schedule: { at: endTime },
                    sound: 'beep.wav',
                    smallIcon: 'ic_stat_icon_config_sample',
                    actionTypeId: '',
                    extra: {
                        type: 'attendance',
                        route: '/attendance/dashboard'
                    }
                }
            ]
        });
        console.log(`Scheduled shift end reminder for ${endTime.toLocaleTimeString()}`);
    } catch (error) {
        console.error('Failed to schedule shift end reminder:', error);
    }
};
 
/**
 * Schedule a "Break Over" reminder.
 * Works on both native (LocalNotifications) and web (browser Notification API).
 */
export const scheduleBreakEndReminder = async (breakStartTime: Date, breakDurationMinutes: number = 60) => {
    const endTime = new Date(breakStartTime.getTime() + breakDurationMinutes * 60 * 1000);
    const msUntilEnd = endTime.getTime() - Date.now();
    if (msUntilEnd <= 0) return;

    if (!Capacitor.isNativePlatform()) {
        // Web: use setTimeout to fire a browser notification
        if (_webBreakEndTimeoutId !== null) clearTimeout(_webBreakEndTimeoutId);
        _webBreakEndTimeoutId = setTimeout(() => {
            showWebNotification(
                'Break Over ⏳',
                'Your break time is up. Please resume work!'
            );
            _webBreakEndTimeoutId = null;
        }, msUntilEnd);
        console.log(`[Web] Scheduled break-end reminder in ${Math.round(msUntilEnd / 60000)}m`);
        return;
    }
 
    try {
        await LocalNotifications.schedule({
            notifications: [
                {
                    title: 'Break Over ⏳',
                    body: 'Your break time is up. Please punch back in!',
                    id: NOTIFICATION_IDS.BREAK_END,
                    schedule: { at: endTime },
                    // Android: reference the filename WITHOUT extension from res/raw/
                    sound: 'beep',
                    smallIcon: 'ic_stat_icon_config_sample',
                    actionTypeId: '',
                    extra: {
                        type: 'attendance',
                        route: '/attendance/dashboard'
                    }
                }
            ]
        });
        console.log(`Scheduled break end reminder for ${endTime.toLocaleTimeString()}`);
    } catch (error) {
        console.error('Failed to schedule break end reminder:', error);
    }
};

/**
 * Schedule recurring break reminders.
 * • Native (Android/iOS): schedules up to 8 LocalNotification one-shots with action buttons.
 *   Uses user-selected alert tone from alertToneStore.
 *   Background-safe: fires even when app is closed.
 * • Web: setInterval that dispatches 'break-alert-trigger' event → BreakAlertModal.
 */
export const scheduleStepBreakReminders = async (startTime: Date, intervalMinutes: number = 15) => {
    // Cancel any previously running reminders first
    await cancelStepBreakReminders();

    if (!Capacitor.isNativePlatform()) {
        // ── Web / PWA path ────────────────────────────────────────────────────
        _webBreakStepCount = 0;
        const intervalMs = intervalMinutes * 60 * 1000;
        _webBreakIntervalId = setInterval(() => {
            _webBreakStepCount++;
            const elapsedMins = _webBreakStepCount * intervalMinutes;

            // Primary: dispatch in-app modal event (foreground)
            window.dispatchEvent(new CustomEvent('break-alert-trigger', {
                detail: { elapsedMinutes: elapsedMins }
            }));

            // Fallback: browser notification when tab is in background
            const displayTime = elapsedMins < 1
                ? `${Math.round(elapsedMins * 60)} seconds`
                : `${Math.round(elapsedMins)} minute${Math.round(elapsedMins) !== 1 ? 's' : ''}`;
            showWebNotification(
                'Break Reminder ☕',
                `You've been on break for ${displayTime}. Open the app to respond.`
            );
        }, intervalMs);
        console.log(`[Web] Break alert timer set — fires every ${intervalMinutes}m (id: ${_webBreakIntervalId})`);
        return;
    }

    // ── Native path (Android) ──────────────────────────────────────────────
    if (Capacitor.getPlatform() === 'android') {
        const toneFilename = useAlertToneStore.getState().getNativeFilename();
        const nativeUri = useAlertToneStore.getState().nativeRingtoneUri;
        for (let i = 1; i <= 8; i++) {
            const triggerTime = new Date(startTime.getTime() + (i * intervalMinutes * 60 * 1000));
            if (triggerTime <= new Date()) continue; // skip alarms that are already in the past
            const elapsedMins = i * intervalMinutes;
            // Pass the ABSOLUTE trigger timestamp so alarms fire at the correct time
            // even when re-scheduled on app resume (where now >> startTime).
            await scheduleBreakAlarm(
                triggerTime.getTime(),
                NOTIFICATION_IDS.RECURRING_BREAK + i,
                elapsedMins,
                toneFilename !== '__native_ringtone__' ? toneFilename : undefined,
                nativeUri || undefined
            );
        }
        return;
    }

    // ── Native path (iOS) ────────────────────────────────────────────────────
    try {
        // Ensure action buttons are registered (safe to call multiple times)
        await registerBreakNotificationActions();

        // Get user's selected alert tone
        const toneFilename = useAlertToneStore.getState().getNativeFilename();

        const notifications: LocalNotificationSchema[] = [];
        for (let i = 1; i <= 8; i++) {
            const triggerTime = new Date(startTime.getTime() + (i * intervalMinutes * 60 * 1000));
            if (triggerTime <= new Date()) continue;

            const elapsedMins = i * intervalMinutes;
            const displayTime = elapsedMins < 1
                ? `${Math.round(elapsedMins * 60)} seconds`
                : `${Math.round(elapsedMins)} minute${Math.round(elapsedMins) !== 1 ? 's' : ''}`;

            const notificationPayload: LocalNotificationSchema = {
                title: '🔔 Break Reminder',
                body: `You've been on break for ${displayTime}. Still on break or returning to work?`,
                id: NOTIFICATION_IDS.RECURRING_BREAK + i,
                schedule: { at: triggerTime, allowWhileIdle: true },
                channelId: 'break_reminders',
                actionTypeId: 'BREAK_REMINDER_ACTIONS',
                smallIcon: 'ic_stat_icon_config_sample',
                extra: { elapsedMinutes: elapsedMins }, // read by foreground handler → BreakAlertModal
                ongoing: false,           // dismissible by swipe, but action buttons remain
            };

            // Only add the 'sound' property for built-in res/raw tones.
            // For native URI ringtones, we omit 'sound' and let the channel default handle it.
            if (toneFilename !== '__native_ringtone__') {
                notificationPayload.sound = toneFilename;
            }

            notifications.push(notificationPayload);
        }

        if (notifications.length > 0) {
            await LocalNotifications.schedule({ notifications });
            console.log(`[Native] Scheduled ${notifications.length} break reminders (tone: ${toneFilename}, every ${intervalMinutes}m)`);
        }
    } catch (error) {
        console.error('Failed to schedule step break reminders:', error);
    }
};

/**
 * Restore break reminders after app resume / page reload when user is still on break.
 * Call this from authStore.checkAttendanceStatus() when isOnBreak is true.
 */
export const restoreBreakRemindersOnResume = async (breakStartTime: Date, intervalMinutes: number, breakLimitMinutes: number) => {
    const now = Date.now();
    const startMs = new Date(breakStartTime).getTime();
    const elapsedMs = now - startMs;

    // Only restore if break is still within the allowed break limit
    if (elapsedMs >= breakLimitMinutes * 60 * 1000) return;

    // ── Web guard: Don't reset an already-running setInterval ─────────────
    // checkAttendanceStatus calls this on every realtime event and app resume.
    // Without this guard, the 5-minute countdown would restart from 0 every
    // time, meaning the alert would never actually fire.
    if (!Capacitor.isNativePlatform() && _webBreakIntervalId !== null) {
        console.log('[BreakReminder] Web interval already active — skipping restore.');
        return;
    }

    console.log(`[BreakReminder] Restoring reminders — elapsed ${Math.round(elapsedMs / 60000)}m, interval ${intervalMinutes}m`);

    // Use the original breakStartTime so interval steps line up correctly
    await scheduleStepBreakReminders(new Date(breakStartTime), intervalMinutes);
    await scheduleBreakEndReminder(new Date(breakStartTime), breakLimitMinutes);
};

/**
 * Cancel all recurring break reminders (both web setInterval and native LocalNotifications).
 */
export const cancelStepBreakReminders = async () => {
    // ── Web path ─────────────────────────────────────────────────────────────
    if (_webBreakIntervalId !== null) {
        clearInterval(_webBreakIntervalId);
        _webBreakIntervalId = null;
        _webBreakStepCount = 0;
        console.log('[Web] Break step reminders cancelled.');
    }
    if (_webBreakEndTimeoutId !== null) {
        clearTimeout(_webBreakEndTimeoutId);
        _webBreakEndTimeoutId = null;
    }

    if (!Capacitor.isNativePlatform()) return;

    // ── Native path (Android) ────────────────────────────────────────────────
    if (Capacitor.getPlatform() === 'android') {
        for (let i = 1; i <= 8; i++) {
            await cancelBreakAlarm(NOTIFICATION_IDS.RECURRING_BREAK + i);
        }
        return;
    }

    // ── Native path (iOS) ────────────────────────────────────────────────────
    try {
        const pending = await LocalNotifications.getPending();
        const idsToCancel = pending.notifications
            .filter(n => n.id >= NOTIFICATION_IDS.RECURRING_BREAK && n.id < NOTIFICATION_IDS.RECURRING_BREAK + 20)
            .map(n => ({ id: n.id }));

        if (idsToCancel.length > 0) {
            await LocalNotifications.cancel({ notifications: idsToCancel });
            console.log(`Cancelled ${idsToCancel.length} recurring break reminders`);
        }
    } catch (error) {
        console.warn('Error cancelling recurring reminders:', error);
    }
};
 
/**
 * Cancel a specific notification by type.
 */
export const cancelNotification = async (type: 'SHIFT_END' | 'BREAK_END') => {
    if (!Capacitor.isNativePlatform()) return;
 
    try {
        const id = NOTIFICATION_IDS[type];
        await LocalNotifications.cancel({ notifications: [{ id }] });
        console.log(`Cancelled notification type: ${type}`);
    } catch (error) {
        console.warn(`Error cancelling notification ${type}:`, error);
    }
};
