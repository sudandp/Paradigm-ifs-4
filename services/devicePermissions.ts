/**
 * Device permissions: one API for the Android app, the iOS app and the browser.
 *
 * Feature code never branches on the platform. It asks for a permission at the moment a feature
 * needs it (see components/permissions/PermissionPrompt.tsx: ensurePermission) and reads the
 * status through usePermission (hooks/usePermission.ts).
 *
 * Statuses (the same on every platform):
 *   granted                — allowed
 *   prompt                 — never asked, or the platform will ask again
 *   prompt-with-rationale  — Android: refused once; explain better, the system will ask once more
 *   denied                 — blocked: only the OS settings (app) or the address-bar lock (web) can undo it
 *   unavailable            — the device or browser has no such capability (e.g. a PC without a camera)
 *
 * Platform rules handled here:
 *   - Native: Capacitor plugins (Camera, Geolocation, LocalNotifications) and the step-counter
 *     plugin. Capacitor already reports prompt-with-rationale and denied on Android.
 *   - Web: feature detection, never user-agent sniffing. The Permissions API is used when the
 *     browser supports it; when it can't say (iOS Safari for camera/location) the status is
 *     'prompt' and the browser asks just in time.
 *   - Background location keeps its Play-policy disclosure (utils/permissionUtils.ts
 *     requestBackgroundLocationWithDisclosure) and is not part of this list.
 */
import { Capacitor } from '@capacitor/core';
import { Camera } from '@capacitor/camera';
import { Geolocation } from '@capacitor/geolocation';
import { LocalNotifications } from '@capacitor/local-notifications';
import { App } from '@capacitor/app';
import { NativeSettings, AndroidSettings, IOSSettings } from 'capacitor-native-settings';
import { stepCounterService } from './stepCounterService';

export type DevicePermission = 'camera' | 'location' | 'notifications' | 'activity';

export type PermissionStatus = 'granted' | 'prompt' | 'prompt-with-rationale' | 'denied' | 'unavailable';

export const isNative = (): boolean => Capacitor.isNativePlatform();
const platform = (): 'android' | 'ios' | 'web' => Capacitor.getPlatform() as 'android' | 'ios' | 'web';

/** Maps a Capacitor permission state onto ours. */
const fromCapacitor = (state: string | undefined): PermissionStatus => {
    switch (state) {
        case 'granted':
        case 'limited':
            return 'granted';
        case 'denied':
            return 'denied';
        case 'prompt-with-rationale':
            return 'prompt-with-rationale';
        default:
            return 'prompt';
    }
};

/** Permissions API query; null when the browser can't answer for this name. */
const queryWeb = async (name: string): Promise<PermissionState | null> => {
    try {
        if (!navigator.permissions?.query) return null;
        return (await navigator.permissions.query({ name: name as PermissionName })).state;
    } catch {
        return null;
    }
};

const fromWebState = (state: PermissionState | null): PermissionStatus =>
    state === 'granted' ? 'granted' : state === 'denied' ? 'denied' : 'prompt';

/** True when the browser can see at least one camera (works before permission is granted). */
const webHasCamera = async (): Promise<boolean> => {
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
        if (!navigator.mediaDevices.enumerateDevices) return true;
        const devices = await navigator.mediaDevices.enumerateDevices();
        // Some browsers return an empty list before any permission; don't call that "no camera".
        return devices.length === 0 || devices.some((d) => d.kind === 'videoinput');
    } catch {
        return true;
    }
};

/** Once notifications are allowed, register this device for push (init() never asks by itself). */
const registerPushInBackground = () => {
    import('./pushNotificationService')
        .then(({ pushNotificationService }) => pushNotificationService.init())
        .catch(() => {});
};

/** Current status, without asking the user anything. */
export async function getPermissionStatus(permission: DevicePermission): Promise<PermissionStatus> {
    try {
        if (isNative()) {
            switch (permission) {
                case 'camera':
                    return fromCapacitor((await Camera.checkPermissions()).camera);
                case 'location': {
                    const s = await Geolocation.checkPermissions();
                    // Approximate location is enough to punch; treat either as allowed.
                    if (s.location === 'granted' || s.coarseLocation === 'granted') return 'granted';
                    return fromCapacitor(s.location);
                }
                case 'notifications':
                    return fromCapacitor((await LocalNotifications.checkPermissions()).display);
                case 'activity':
                    // Only Android asks for step counting (ACTIVITY_RECOGNITION).
                    if (platform() !== 'android') return 'granted';
                    return fromCapacitor(await stepCounterService.checkPermissionStatus());
            }
        }

        switch (permission) {
            case 'camera':
                if (!(await webHasCamera())) return 'unavailable';
                return fromWebState(await queryWeb('camera'));
            case 'location':
                if (!('geolocation' in navigator)) return 'unavailable';
                return fromWebState(await queryWeb('geolocation'));
            case 'notifications':
                if (typeof Notification === 'undefined') return 'unavailable';
                return Notification.permission === 'granted' ? 'granted'
                    : Notification.permission === 'denied' ? 'denied' : 'prompt';
            case 'activity':
                // Browsers don't count steps; nothing to ask.
                return 'unavailable';
        }
    } catch (e) {
        console.warn(`[devicePermissions] status check failed for ${permission}:`, e);
        return 'prompt';
    }
    return 'prompt';
}

/**
 * False when the status can't be known in advance: a browser without the Permissions API for
 * this permission (older Safari for camera/location). Then 'prompt' only means "unknown", and
 * the browser itself asks when the feature runs.
 */
export async function canReportStatus(permission: DevicePermission): Promise<boolean> {
    if (isNative() || permission === 'notifications' || permission === 'activity') return true;
    return (await queryWeb(permission === 'location' ? 'geolocation' : 'camera')) !== null;
}

/**
 * Shows the system permission prompt (when the platform still allows one) and returns the new
 * status. Call it from a user action, after explaining why (ensurePermission does both).
 */
// A system permission dialog pauses the app; when it closes the app gets a "resume". Code that
// reacts to resume (e.g. the checked-in location reminder) checks this so it doesn't pop up on top
// of a permission flow that is already running.
let requestsInFlight = 0;
let lastRequestEndedAt = 0;
export const isPermissionFlowActive = (): boolean =>
    requestsInFlight > 0 || Date.now() - lastRequestEndedAt < 2000;

export async function requestPermission(permission: DevicePermission): Promise<PermissionStatus> {
    requestsInFlight++;
    try {
        return await requestPermissionInner(permission);
    } finally {
        requestsInFlight--;
        lastRequestEndedAt = Date.now();
    }
}

async function requestPermissionInner(permission: DevicePermission): Promise<PermissionStatus> {
    const before = await getPermissionStatus(permission);
    if (before === 'granted' || before === 'unavailable') return before;
    // Blocked: neither Android nor browsers will show the prompt again.
    if (before === 'denied') return before;

    try {
        if (isNative()) {
            switch (permission) {
                case 'camera':
                    return fromCapacitor((await Camera.requestPermissions({ permissions: ['camera'] })).camera);
                case 'location': {
                    const s = await Geolocation.requestPermissions();
                    if (s.location === 'granted' || s.coarseLocation === 'granted') return 'granted';
                    return fromCapacitor(s.location);
                }
                case 'notifications': {
                    const result = fromCapacitor((await LocalNotifications.requestPermissions()).display);
                    if (result === 'granted') registerPushInBackground();
                    return result;
                }
                case 'activity':
                    await stepCounterService.ensurePermission();
                    return getPermissionStatus('activity');
            }
        }

        switch (permission) {
            case 'camera': {
                try {
                    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
                    stream.getTracks().forEach((t) => t.stop()); // only needed the permission
                    return 'granted';
                } catch (e: any) {
                    if (e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError') return 'unavailable';
                    return fromWebState(await queryWeb('camera')) === 'granted' ? 'granted' : 'denied';
                }
            }
            case 'location':
                return await new Promise<PermissionStatus>((resolve) => {
                    navigator.geolocation.getCurrentPosition(
                        () => resolve('granted'),
                        (err) => resolve(err.code === err.PERMISSION_DENIED ? 'denied' : 'granted'),
                        { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 },
                    );
                });
            case 'notifications': {
                const result = await Notification.requestPermission();
                if (result === 'granted') registerPushInBackground();
                return result === 'granted' ? 'granted' : result === 'denied' ? 'denied' : 'prompt';
            }
            case 'activity':
                return 'unavailable';
        }
    } catch (e) {
        console.warn(`[devicePermissions] request failed for ${permission}:`, e);
    }
    return getPermissionStatus(permission);
}

/**
 * What the optional setup screen lists on this platform: only permissions a feature uses.
 * (Step counting exists only in the Android app.)
 */
export function setupPermissions(): DevicePermission[] {
    return platform() === 'android'
        ? ['camera', 'location', 'notifications', 'activity']
        : ['camera', 'location', 'notifications'];
}

/**
 * Setup permissions that are not allowed yet and that the user can still act on. Leaves out
 * unavailable ones and ones a browser can't report (asking for those happens just in time).
 */
export async function permissionsNeedingSetup(): Promise<DevicePermission[]> {
    const result: DevicePermission[] = [];
    for (const p of setupPermissions()) {
        const status = await getPermissionStatus(p);
        if (status === 'granted' || status === 'unavailable') continue;
        if (status === 'prompt' && !(await canReportStatus(p))) continue;
        result.push(p);
    }
    return result;
}

/**
 * Opens Paradigm's page in the phone's settings. Returns false in a browser, where only the
 * address-bar lock icon can change a blocked permission (the caller shows those steps).
 */
export async function openAppSettings(permission?: DevicePermission): Promise<boolean> {
    if (!isNative()) return false;
    try {
        await NativeSettings.open({
            optionAndroid: AndroidSettings.ApplicationDetails,
            optionIOS: permission === 'notifications' ? IOSSettings.AppNotification : IOSSettings.App,
        });
        return true;
    } catch (e) {
        console.warn('[devicePermissions] could not open app settings:', e);
        return false;
    }
}

/**
 * Calls back whenever a permission may have changed outside the app: the app comes back to
 * the foreground (the user visited Settings), the tab becomes visible again, or the browser
 * reports a change. Returns an unsubscribe function.
 */
export function onPermissionsMaybeChanged(callback: () => void): () => void {
    const cleanups: Array<() => void> = [];
    let disposed = false;

    const onVisible = () => { if (document.visibilityState === 'visible') callback(); };
    document.addEventListener('visibilitychange', onVisible);
    cleanups.push(() => document.removeEventListener('visibilitychange', onVisible));

    if (isNative()) {
        const handle = App.addListener('resume', callback);
        cleanups.push(() => { handle.then((h) => h.remove()).catch(() => {}); });
    } else if (navigator.permissions?.query) {
        // Live updates when the user flips a setting in the address bar.
        (['camera', 'geolocation', 'notifications'] as const).forEach((name) => {
            navigator.permissions.query({ name: name as PermissionName })
                .then((status) => {
                    if (disposed) return; // unsubscribed before the browser answered
                    status.addEventListener('change', callback);
                    cleanups.push(() => status.removeEventListener('change', callback));
                })
                .catch(() => {});
        });
    }

    return () => { disposed = true; cleanups.forEach((fn) => fn()); };
}
