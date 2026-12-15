/**
 * Optional permission setup (App.tsx shows it after sign-in, on the app and on the web).
 *
 * It never blocks: "Skip for now" is always there, and every feature asks again for what it
 * needs at the moment it is used (ensurePermission, components/permissions/PermissionPrompt.tsx).
 * Lists only permissions a feature really uses. Statuses come from services/devicePermissions.ts
 * and refresh by themselves when the user comes back from Settings.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { SplashScreen } from '@capacitor/splash-screen';
import Logo from './ui/Logo';
import Button from './ui/Button';
import { ShieldCheck, AlertCircle, Settings, Camera, MapPin, Bell, CheckCircle2, Activity, ChevronRight, Ban } from 'lucide-react';
import {
  DevicePermission, PermissionStatus, setupPermissions, getPermissionStatus, requestPermission,
  openAppSettings, onPermissionsMaybeChanged, isNative,
} from '../services/devicePermissions';
import './PermissionsPrimer.css';

interface PermissionsPrimerProps {
  /** Everything needed is allowed (or the user chose Continue). */
  onComplete: () => void;
  /** "Skip for now". */
  onSkip: () => void;
}

const ROWS: Record<DevicePermission, { icon: React.ElementType; label: string; why: string }> = {
  camera: { icon: Camera, label: 'Camera', why: 'Photos for field reports, tickets and documents' },
  location: { icon: MapPin, label: 'Location', why: 'Confirms you are at your site when you punch in or out' },
  notifications: { icon: Bell, label: 'Notifications', why: 'Break, shift-end and approval reminders' },
  activity: { icon: Activity, label: 'Physical activity', why: 'Counts your steps during a shift' },
};

const PermissionsPrimer: React.FC<PermissionsPrimerProps> = ({ onComplete, onSkip }) => {
  const [list] = useState<DevicePermission[]>(() => setupPermissions());
  const [statuses, setStatuses] = useState<Partial<Record<DevicePermission, PermissionStatus>>>({});
  const [busy, setBusy] = useState<DevicePermission | 'all' | null>(null);
  const [webHelpFor, setWebHelpFor] = useState<DevicePermission | null>(null);
  const native = isNative();

  const refresh = useCallback(async () => {
    const entries = await Promise.all(list.map(async (p) => [p, await getPermissionStatus(p)] as const));
    setStatuses(Object.fromEntries(entries));
    return Object.fromEntries(entries) as Record<DevicePermission, PermissionStatus>;
  }, [list]);

  useEffect(() => {
    SplashScreen.hide().catch(() => {});
    refresh();
    return onPermissionsMaybeChanged(() => { refresh(); });
  }, [refresh]);

  const askable = (s?: PermissionStatus) => s === 'prompt' || s === 'prompt-with-rationale';
  const pendingCount = list.filter((p) => askable(statuses[p])).length;
  const allSettled = list.every((p) => statuses[p] !== undefined);
  const allGranted = allSettled && list.every((p) => statuses[p] === 'granted' || statuses[p] === 'unavailable');

  useEffect(() => {
    if (allGranted) {
      const t = setTimeout(onComplete, 600);
      return () => clearTimeout(t);
    }
  }, [allGranted, onComplete]);

  const handleRow = async (p: DevicePermission) => {
    const s = statuses[p];
    if (busy) return;
    if (s === 'denied') {
      if (!(await openAppSettings(p))) setWebHelpFor(p);
      return;
    }
    if (!askable(s)) return;
    setBusy(p);
    try { await requestPermission(p); } finally { setBusy(null); await refresh(); }
  };

  // One system prompt after another, in the order shown.
  const handleAllowAll = async () => {
    if (busy) return;
    setBusy('all');
    try {
      for (const p of list) {
        if (askable((await refresh())[p])) await requestPermission(p);
      }
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  return (
    <div className="permissions-primer-page">
      <div className="permissions-primer-container">
        <header className="permissions-primer-nav">
          <Logo className="h-9" variant="bottle-green" />
          <div className="permissions-primer-nav-badge">Quick setup</div>
        </header>

        <main className="permissions-primer-grid">
          <section className="permissions-primer-main-panel">
            <div className="permissions-primer-header-section">
              <div className="permissions-primer-shield-wrapper">
                <ShieldCheck size={36} />
              </div>
              <h1 className="permissions-primer-main-title">App permissions</h1>
              <p className="permissions-primer-main-description">
                Allow these now to save time later. You can skip: Paradigm asks again only when a feature needs one.
              </p>
            </div>
          </section>

          <section className="permissions-primer-side-panel">
            <div className="permissions-list-stack">
              {list.map((p) => {
                const s = statuses[p];
                const { icon: Icon, label, why } = ROWS[p];
                const isBusy = busy === p || (busy === 'all' && askable(s));
                const tappable = !busy && (askable(s) || s === 'denied');
                return (
                  <div
                    key={p}
                    className={`permission-item-card ${isBusy ? 'is-active-requesting' : ''} ${tappable ? 'is-tappable' : ''}`}
                    onClick={() => tappable && handleRow(p)}
                    onKeyDown={(e) => { if (tappable && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); handleRow(p); } }}
                    role={tappable ? 'button' : undefined}
                    tabIndex={tappable ? 0 : undefined}
                    aria-label={tappable ? (s === 'denied' ? `${label} is blocked. Open settings` : `Allow ${label}`) : undefined}
                  >
                    <div className="flex items-center gap-4">
                      <div className={`permission-item-icon-wrapper ${isBusy ? 'is-active-requesting' : ''}`}>
                        <Icon size={18} />
                        {isBusy && <div className="spinner-active-requesting" />}
                      </div>
                      <div className="permission-item-info">
                        <span className="permission-item-name">{label}</span>
                        <span className="permission-item-why">{why}</span>
                        {askable(s) && <span className="permission-item-tap-hint">Tap to allow</span>}
                        {s === 'denied' && (
                          <span className="permission-item-subtitle">
                            Blocked · {native ? 'tap to open settings' : 'tap for steps'}
                          </span>
                        )}
                        {s === 'unavailable' && <span className="permission-item-why">Not available on this device</span>}
                      </div>
                    </div>

                    {s === undefined ? null
                      : s === 'granted' ? <CheckCircle2 size={22} className="status-icon-allowed" aria-label="Allowed" />
                        : s === 'unavailable' ? <Ban size={18} className="status-icon-unavailable" aria-label="Not available" />
                          : (
                            <div className="flex items-center gap-2">
                              <AlertCircle size={20} className="status-icon-missing" aria-hidden="true" />
                              {tappable && <ChevronRight size={14} className="status-icon-missing opacity-60" aria-hidden="true" />}
                            </div>
                          )}
                  </div>
                );
              })}
            </div>

            {webHelpFor && (
              <p className="permissions-primer-web-help" role="status">
                To allow <strong>{ROWS[webHelpFor].label}</strong>: click the lock icon to the left of the web address,
                set it to <strong>Allow</strong>, then come back. This list updates by itself.
              </p>
            )}

            <div className="permissions-primer-actions">
              {pendingCount > 0 ? (
                <Button variant="primary" onClick={handleAllowAll} isLoading={busy === 'all'} className="w-full md:w-auto flex-1">
                  {busy === 'all' ? 'Respond to the prompts…' : `Allow ${pendingCount === 1 ? '1 permission' : `all ${pendingCount}`}`}
                </Button>
              ) : (
                <Button variant="primary" onClick={onComplete} className="w-full md:w-auto flex-1">
                  Continue
                </Button>
              )}
              {native && list.some((p) => statuses[p] === 'denied') && (
                <button type="button" onClick={() => openAppSettings()} className="pp-settings-link-btn">
                  <Settings size={15} />
                  <span>Open settings</span>
                </button>
              )}
              <button type="button" onClick={onSkip} disabled={busy === 'all'} className="pp-skip-link-btn">
                Skip for now
              </button>
            </div>
            <p className="permissions-primer-later-note">You can change these any time from App Permissions in the menu.</p>
          </section>
        </main>
      </div>
    </div>
  );
};

export default PermissionsPrimer;
