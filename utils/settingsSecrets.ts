/**
 * Credential fields inside settings objects (API keys, client secrets, tokens, SMTP password).
 * Mirrors the filter in the get_app_settings() database function: any field whose name
 * contains secret / key / token / pass.
 */
const SECRET_FIELD = /secret|key|token|pass/i;

/** Settings columns (camelCase, as the app sees them) that may hold credentials. */
export const PROTECTED_SETTINGS = [
  'geminiApiSettings',
  'perfiosApiSettings',
  'kycApiSettings',
  'esignApiSettings',
  'emailConfig',
] as const;

/** A copy of obj without its credential fields. */
export function withoutSecretFields<T>(obj: T): T {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  return Object.fromEntries(Object.entries(obj).filter(([k]) => !SECRET_FIELD.test(k))) as T;
}

/** A copy of a settings row (camelCase) with the credential fields removed, for caching on the device. */
export function stripSettingsSecrets<T extends Record<string, any>>(settings: T): T {
  if (!settings || typeof settings !== 'object') return settings;
  const copy: Record<string, any> = { ...settings };
  for (const col of PROTECTED_SETTINGS) {
    if (col in copy) copy[col] = withoutSecretFields(copy[col]);
  }
  return copy as T;
}
