/**
 * Live status of one device permission (services/devicePermissions.ts).
 *
 * The status refreshes on its own when the user returns from the phone's Settings, switches
 * back to the tab, or changes the permission from the browser's address bar, so a screen never
 * shows a stale "blocked" after the user has fixed it.
 *
 *   const camera = usePermission('camera');
 *   if (camera.status === 'denied') ... camera.openSettings();
 *
 * To ask for a permission when a feature starts, prefer ensurePermission (PermissionPrompt.tsx):
 * it explains why first and handles every status.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
    DevicePermission, PermissionStatus, getPermissionStatus, requestPermission,
    openAppSettings, onPermissionsMaybeChanged,
} from '../services/devicePermissions';

export interface UsePermissionResult {
    /** null until the first check has finished. */
    status: PermissionStatus | null;
    granted: boolean;
    /** Re-reads the status without asking the user. */
    refresh: () => Promise<PermissionStatus>;
    /** Shows the system prompt directly (no explanation). Prefer ensurePermission. */
    request: () => Promise<PermissionStatus>;
    /** Opens Paradigm's page in the phone's settings; false in a browser. */
    openSettings: () => Promise<boolean>;
}

export function usePermission(permission: DevicePermission): UsePermissionResult {
    const [status, setStatus] = useState<PermissionStatus | null>(null);
    const mounted = useRef(true);

    const refresh = useCallback(async () => {
        const next = await getPermissionStatus(permission);
        if (mounted.current) setStatus(next);
        return next;
    }, [permission]);

    const request = useCallback(async () => {
        const next = await requestPermission(permission);
        if (mounted.current) setStatus(next);
        return next;
    }, [permission]);

    const openSettings = useCallback(() => openAppSettings(permission), [permission]);

    useEffect(() => {
        mounted.current = true;
        refresh();
        const unsubscribe = onPermissionsMaybeChanged(() => { refresh(); });
        return () => { mounted.current = false; unsubscribe(); };
    }, [refresh]);

    return { status, granted: status === 'granted', refresh, request, openSettings };
}
