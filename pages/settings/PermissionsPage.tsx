/**
 * Settings → App permissions (/settings/permissions).
 *
 * Shows the real status of every device permission Paradigm uses, why it is used, and the one
 * action that fixes it: Allow (system prompt), Open settings (phone), or the address-bar steps
 * (browser). Statuses refresh by themselves when the user comes back from Settings.
 */
import React from 'react';
import { Shield, CheckCircle2, AlertCircle, Ban, Settings, Camera, MapPin, Bell, Activity } from 'lucide-react';
import Button from '../../components/ui/Button';
import { usePermission } from '../../hooks/usePermission';
import { DevicePermission, PermissionStatus, setupPermissions, isNative } from '../../services/devicePermissions';

const INFO: Record<DevicePermission, { icon: React.ElementType; name: string; why: string; without: string }> = {
  location: {
    icon: MapPin,
    name: 'Location',
    why: 'Confirms you are at your site when you punch in or out, and records your route while you are checked in.',
    without: "You can't punch in or out.",
  },
  camera: {
    icon: Camera,
    name: 'Camera',
    why: 'Takes photos for field reports, tickets, audits and documents.',
    without: 'You can still choose photos from your gallery.',
  },
  notifications: {
    icon: Bell,
    name: 'Notifications',
    why: 'Break and shift-end reminders, approvals and announcements.',
    without: "You won't get reminders when the app is closed.",
  },
  activity: {
    icon: Activity,
    name: 'Physical activity',
    why: 'Counts your steps during a shift for your activity summary.',
    without: 'Your step count stays at zero.',
  },
};

const STATUS_TEXT: Record<PermissionStatus, string> = {
  granted: 'Allowed',
  prompt: 'Not set',
  'prompt-with-rationale': 'Declined once',
  denied: 'Blocked',
  unavailable: 'Not on this device',
};

const PermissionRow: React.FC<{ permission: DevicePermission }> = ({ permission }) => {
  const { status, request, openSettings } = usePermission(permission);
  const [showWebSteps, setShowWebSteps] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const { icon: Icon, name, why, without } = INFO[permission];

  const tone = status === 'granted' ? 'text-emerald-600'
    : status === 'unavailable' || status === null ? 'text-muted'
      : status === 'denied' ? 'text-red-600' : 'text-amber-600';

  const onAllow = async () => { setBusy(true); try { await request(); } finally { setBusy(false); } };
  const onOpenSettings = async () => { if (!(await openSettings())) setShowWebSteps(true); };

  return (
    <div className="bg-card rounded-xl border border-border p-4 shadow-sm">
      <div className="flex items-start gap-3">
        <div className="shrink-0 w-10 h-10 rounded-lg bg-accent-light text-accent flex items-center justify-center">
          <Icon className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-primary-text">{name}</h3>
            <span className={`inline-flex items-center gap-1 text-sm font-medium ${tone}`}>
              {status === 'granted' ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                : status === 'unavailable' ? <Ban className="h-4 w-4" aria-hidden="true" />
                  : status ? <AlertCircle className="h-4 w-4" aria-hidden="true" /> : null}
              {status ? STATUS_TEXT[status] : '…'}
            </span>
          </div>
          <p className="text-sm text-muted mt-1">{why}</p>
          {status && status !== 'granted' && status !== 'unavailable' && (
            <p className="text-xs text-muted mt-1">Without it: {without}</p>
          )}

          {(status === 'prompt' || status === 'prompt-with-rationale') && (
            <Button size="sm" variant="primary" onClick={onAllow} isLoading={busy} className="mt-3 w-full sm:w-auto">
              Allow
            </Button>
          )}
          {status === 'denied' && (
            <Button size="sm" variant="secondary" onClick={onOpenSettings} className="mt-3 w-full sm:w-auto">
              <Settings className="h-4 w-4 mr-1" aria-hidden="true" /> {isNative() ? 'Open settings' : 'How to allow'}
            </Button>
          )}
          {showWebSteps && status === 'denied' && (
            <p className="mt-2 text-xs rounded-lg bg-amber-50 border border-amber-200 text-amber-800 p-2">
              Click the lock icon to the left of the web address, set <strong>{name}</strong> to <strong>Allow</strong>,
              then come back. This page updates by itself.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

const PermissionsPage: React.FC = () => {
  const list = React.useMemo(() => {
    // Location first: it is the one punching depends on.
    const order: DevicePermission[] = ['location', 'camera', 'notifications', 'activity'];
    const available = setupPermissions();
    return order.filter((p) => available.includes(p));
  }, []);

  return (
    <div className="min-h-screen bg-page p-4 pb-24">
      <div className="max-w-2xl mx-auto">
        <div className="mb-6 text-center">
          <div className="inline-flex items-center justify-center w-16 h-16 bg-accent-light rounded-full mb-4">
            <Shield className="h-8 w-8 text-accent" aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-bold text-primary-text mb-2">App permissions</h1>
          <p className="text-muted">
            What Paradigm can use on this {isNative() ? 'phone' : 'browser'}, and why. Each one is asked only when a feature needs it.
          </p>
        </div>

        <div className="space-y-3">
          {list.map((p) => <PermissionRow key={p} permission={p} />)}
        </div>

        <p className="mt-6 text-xs text-muted text-center">
          {isNative()
            ? 'Changes you make in your phone settings show up here when you come back.'
            : 'Changes you make from the lock icon in the address bar show up here automatically.'}
        </p>
      </div>
    </div>
  );
};

export default PermissionsPage;
