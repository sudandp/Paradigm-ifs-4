/**
 * Just-in-time permission prompt.
 *
 *   const ok = await ensurePermission('location', {
 *     reason: 'Paradigm uses your location to confirm you are at your site when you punch in.',
 *   });
 *   if (!ok) return; // the feature stays off; the rest of the app keeps working
 *
 * Call it when the user starts a feature, never at app start. It resolves at once when the
 * permission is already allowed. Otherwise it explains why first (so the one-time system prompt
 * isn't wasted), then:
 *   prompt                → "Continue" shows the system prompt
 *   prompt-with-rationale → explains again; the system asks once more (Android)
 *   denied                → steps to re-enable: "Open settings" in the app, address-bar steps on the web;
 *                           resolves true by itself when the user comes back with it allowed
 *   unavailable           → says the device can't do it (e.g. no camera) and resolves false
 */
import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, Bell, Camera, MapPin, Settings, ShieldAlert } from 'lucide-react';
import {
    DevicePermission, PermissionStatus, getPermissionStatus, requestPermission,
    openAppSettings, onPermissionsMaybeChanged, isNative, canReportStatus,
} from '../../services/devicePermissions';

export interface EnsurePermissionOptions {
    /** Why this feature needs it, in one or two plain sentences. Shown before the system prompt. */
    reason: string;
    /** What happens without it, e.g. "You can't punch in without location." */
    consequence?: string;
    /** Shown when the device has no such capability (e.g. a PC without a camera). */
    unavailableHint?: string;
    /**
     * For nice-to-have features (step counting, reminders): "Not now" is respected for
     * OPTIONAL_SNOOZE_DAYS instead of asking at every use, and a device without the capability
     * is skipped silently. Leave unset when the action can't work without it (punching).
     */
    optional?: boolean;
}

const OPTIONAL_SNOOZE_DAYS = 7;
const snoozeKey = (p: DevicePermission) => `perm:notNow:${p}`;
const isSnoozed = (p: DevicePermission) => {
    const at = Number(localStorage.getItem(snoozeKey(p)) || 0);
    return at > 0 && Date.now() - at < OPTIONAL_SNOOZE_DAYS * 24 * 60 * 60 * 1000;
};

const META: Record<DevicePermission, { label: string; icon: React.ElementType }> = {
    camera: { label: 'Camera', icon: Camera },
    location: { label: 'Location', icon: MapPin },
    notifications: { label: 'Notifications', icon: Bell },
    activity: { label: 'Physical activity', icon: Activity },
};

/** Name of the setting as the user sees it (Android calls step counting "Physical activity"). */
const settingName = (p: DevicePermission) => META[p].label;

interface DialogProps extends EnsurePermissionOptions {
    permission: DevicePermission;
    initialStatus: PermissionStatus;
    onDone: (granted: boolean) => void;
}

const PermissionDialog: React.FC<DialogProps> = ({ permission, initialStatus, reason, consequence, unavailableHint, onDone }) => {
    const [status, setStatus] = useState<PermissionStatus>(initialStatus);
    const [busy, setBusy] = useState(false);
    const [checkedAgain, setCheckedAgain] = useState(false);
    const native = isNative();
    const { label, icon: Icon } = META[permission];

    // Came back from Settings / the address bar with it allowed: carry on by itself.
    const recheck = useCallback(async () => {
        const next = await getPermissionStatus(permission);
        setStatus(next);
        if (next === 'granted') onDone(true);
        return next;
    }, [permission, onDone]);

    useEffect(() => onPermissionsMaybeChanged(() => { recheck(); }), [recheck]);

    const ask = async () => {
        setBusy(true);
        try {
            const next = await requestPermission(permission);
            setStatus(next);
            if (next === 'granted') onDone(true);
        } finally {
            setBusy(false);
        }
    };

    const openSettings = async () => {
        const opened = await openAppSettings(permission);
        if (!opened) setCheckedAgain(false);
    };

    const checkAgain = async () => {
        setBusy(true);
        try {
            const next = await recheck();
            if (next !== 'granted') setCheckedAgain(true);
        } finally {
            setBusy(false);
        }
    };

    const title =
        status === 'unavailable' ? `No ${label.toLowerCase()} on this device`
            : status === 'denied' ? `${label} is turned off`
                : status === 'prompt-with-rationale' ? `${label} is needed for this`
                    : `Allow ${label.toLowerCase()}`;

    const primaryBtn = 'flex-1 rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60';
    const secondaryBtn = 'flex-1 rounded-xl border border-gray-200 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60';

    return (
        <div
            className="fixed inset-0 z-[10000] flex items-end sm:items-center justify-center bg-black/60 p-4"
            style={{ paddingBottom: 'calc(var(--pb-safe, env(safe-area-inset-bottom, 0px)) + 1rem)' }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="perm-prompt-title"
            aria-describedby="perm-prompt-body"
        >
            <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl">
                <div className={`mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full ${status === 'denied' || status === 'unavailable' ? 'bg-amber-50' : 'bg-emerald-50'}`}>
                    {status === 'denied'
                        ? <ShieldAlert className="h-7 w-7 text-amber-600" aria-hidden="true" />
                        : <Icon className={`h-7 w-7 ${status === 'unavailable' ? 'text-amber-600' : 'text-emerald-600'}`} aria-hidden="true" />}
                </div>
                <h2 id="perm-prompt-title" className="mb-3 text-center text-lg font-bold text-gray-900">{title}</h2>

                <div id="perm-prompt-body" className="space-y-3 text-sm leading-relaxed text-gray-600">
                    {status === 'unavailable' ? (
                        <p>{unavailableHint || `This feature needs a ${label.toLowerCase()}, and this device or browser doesn't have one.`}</p>
                    ) : (
                        <p>{reason}</p>
                    )}

                    {status === 'prompt-with-rationale' && (
                        <p>You declined last time. {consequence || 'This feature stays off without it.'}</p>
                    )}

                    {status === 'prompt' && (
                        <p className="text-xs text-gray-500">
                            {native ? 'Your phone will ask next.' : 'Your browser will ask next.'} Choose <strong>Allow</strong>.
                        </p>
                    )}

                    {status === 'denied' && (
                        native ? (
                            <ol className="list-decimal space-y-1 pl-5 text-xs text-gray-500">
                                <li>Tap <strong>Open settings</strong>.</li>
                                <li>Go to <strong>Permissions</strong> → <strong>{settingName(permission)}</strong>.</li>
                                <li>Choose <strong>Allow</strong>{permission === 'location' ? ' (while using the app)' : ''}, then come back.</li>
                            </ol>
                        ) : (
                            <ol className="list-decimal space-y-1 pl-5 text-xs text-gray-500">
                                <li>Click the <strong>lock icon</strong> to the left of the web address.</li>
                                <li>Set <strong>{settingName(permission)}</strong> to <strong>Allow</strong>.</li>
                                <li>Come back here; this closes by itself.</li>
                            </ol>
                        )
                    )}

                    {checkedAgain && status === 'denied' && (
                        <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800">Still turned off. Follow the steps above, then try again.</p>
                    )}
                </div>

                <div className="mt-6 flex gap-3">
                    {status === 'unavailable' ? (
                        <button type="button" onClick={() => onDone(false)} className={primaryBtn}>OK</button>
                    ) : (
                        <>
                            <button type="button" onClick={() => onDone(false)} disabled={busy} className={secondaryBtn}>Not now</button>
                            {status === 'denied' ? (
                                native ? (
                                    <button type="button" onClick={openSettings} disabled={busy} className={`${primaryBtn} inline-flex items-center justify-center gap-2`}>
                                        <Settings className="h-4 w-4" aria-hidden="true" /> Open settings
                                    </button>
                                ) : (
                                    <button type="button" onClick={checkAgain} disabled={busy} className={primaryBtn}>
                                        {busy ? 'Checking…' : 'Check again'}
                                    </button>
                                )
                            ) : (
                                <button type="button" onClick={ask} disabled={busy} className={primaryBtn}>
                                    {busy ? 'Waiting…' : status === 'prompt-with-rationale' ? 'Allow' : 'Continue'}
                                </button>
                            )}
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

/** One open prompt per permission: a second call while it is open gets the same answer. */
const pending = new Map<DevicePermission, Promise<boolean>>();

/** Resolves true when the permission is (or becomes) allowed; see the file comment. */
export function ensurePermission(permission: DevicePermission, options: EnsurePermissionOptions): Promise<boolean> {
    const existing = pending.get(permission);
    if (existing) return existing;

    const run = (async () => {
        const status = await getPermissionStatus(permission);
        if (status === 'granted') return true;
        // Browser that can't tell (older Safari): explaining every time would nag people who
        // already allowed it, so let the browser ask by itself when the feature runs.
        if (status === 'prompt' && !(await canReportStatus(permission))) return true;
        if (options.optional && (status === 'unavailable' || isSnoozed(permission))) return false;

        return new Promise<boolean>((resolve) => {
            const host = document.createElement('div');
            document.body.appendChild(host);
            const root = createRoot(host);
            let finished = false;
            const finish = (granted: boolean) => {
                if (finished) return;
                finished = true;
                if (options.optional) {
                    if (granted) localStorage.removeItem(snoozeKey(permission));
                    else localStorage.setItem(snoozeKey(permission), String(Date.now()));
                }
                // Unmount after the current render pass (finish can run inside the dialog's own handlers).
                setTimeout(() => { root.unmount(); host.remove(); }, 0);
                resolve(granted);
            };
            root.render(<PermissionDialog permission={permission} initialStatus={status} onDone={finish} {...options} />);
        });
    })();

    pending.set(permission, run);
    run.finally(() => pending.delete(permission));
    return run;
}
