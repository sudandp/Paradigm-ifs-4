# Device permissions

How the app asks for camera, location, notifications and physical activity on Android, iOS and the web.

## Rules

1. **Ask only when a feature needs it.** Nothing is requested at startup or on resume. Background code (warm-ups, auto punch-out, route tracking, weather) uses `getPrecisePosition(..., { prompt: false })`, which fails quietly instead of prompting.
2. **Explain before the system prompt.** `ensurePermission()` shows our own dialog with the reason first. Only if the user continues do we trigger the OS or browser prompt, so the one-shot system prompt isn't wasted.
3. **Block the feature, not the app.** If the user declines, only that action stops (for example, a punch without location). Everything else keeps working.
4. **Re-check on return.** Status is refreshed whenever the app returns to the foreground, or when the browser fires a Permissions API `change` event. If the user enables a permission in Settings and comes back, the open dialog resolves on its own.
5. **Optional extras don't nag.** Optional asks (step counter, shift reminders, background location) are hidden for 7 days after a decline (`localStorage` key `perm:notNow:<name>`).

## Building blocks

| File | Purpose |
|---|---|
| `services/devicePermissions.ts` | One API for native and web: `getPermissionStatus`, `requestPermission`, `openAppSettings`, `onPermissionsMaybeChanged`. |
| `components/permissions/PermissionPrompt.tsx` | `await ensurePermission(p, { reason, consequence, optional })`: the explain-then-ask dialog, including the "denied, open Settings" path. |
| `hooks/usePermission.ts` | Live status for React screens. |
| `components/PermissionsPrimer.tsx` | Optional "Quick setup" screen after login. Can be skipped and shows at most once per day. |
| `pages/settings/PermissionsPage.tsx` | Menu → Settings → Support & Diagnostics → App Permissions (`#/settings/permissions`). Every user can open it, including offline. |
| `utils/permissionUtils.ts` | Background-location prominent disclosure (Play policy) and notification scheduling. |

## Where each permission is asked

- **Location:** punch in or out (`AttendanceActionPage`), ticket check-in (`TicketActionBar`), geo-tagged selfie. Also once a day on resume if the user is checked in and location was turned off.
- **Background location:** after a successful punch-in, for non-exempt roles. Shown behind the prominent-disclosure dialog.
- **Camera:** `CameraCaptureModal`, `HTPhotoCaptureWidget`, `TicketActionBar`, `antiFraudEngine.captureGeoTaggedSelfie`.
- **Notifications:** after punch-in (shift-end reminder) and from `reminderService`. Push registration starts automatically once this permission is granted.
- **Activity (Android only):** after punch-in, for the step counter.

## Adding a new permission-gated feature

```ts
import { ensurePermission } from '@/components/permissions/PermissionPrompt';

if (!(await ensurePermission('camera', {
  reason: 'Paradigm uses the camera to …',
  consequence: 'You can still … without it.',
}))) return; // user declined: stop this feature only
```

Never call `Camera.requestPermissions`, `Geolocation.requestPermissions`, `Notification.requestPermission()` or similar directly.

## Store notes

- **Apple 5.1.1:** a custom pre-prompt is allowed as long as it leads to the system prompt. Ours always does, using "Continue" (not "Allow").
- **Google Play:** background location keeps its prominent disclosure. The manifest still declares Contacts, Bluetooth, Music and Photos permissions that no feature uses. Remove them (and the unused `@capacitor-community/bluetooth-le` plugin) before the next review to avoid policy questions.
- **Server-side:** `supabase/migrations/20261215120000_server_geofence_flag.sql` re-checks every punch's coordinates in the database and flags violations the app didn't log (including punches sent with no coordinates). It only flags, never blocks. Test it first with `sql/test_server_geofence_flag.sql`, which rolls itself back.
