/**
 * authConfig.ts
 * 
 * Centralized authentication configuration for the Paradigm Office app.
 * This file serves as the permanent source of truth for Google Client IDs
 * and other authentication-related parameters.
 */

export const GOOGLE_CONFIG = {
  /**
   * The Google Web Client ID used for both native SocialLogin initialization
   * and the web fallback flow.
   * 
   * This value is permanent and source-controlled to ensure that APK builds
   * are consistent even if environment variables (.env.local) are missing.
   */
  clientId: "447552978158-gnvv87s9fhd41v5ci69v8j9irmmh8rl9.apps.googleusercontent.com",
  
  /**
   * The Android Package Name registered in the Google Cloud Console.
   */
  packageName: "com.paradigm.ifs",

  /**
   * iOS OAuth Client ID (Google Cloud Console > Credentials > OAuth client "iOS", bundle ID
   * com.paradigm.ifs). Native Google sign-in on iOS needs it; Android and web do not.
   * Set VITE_GOOGLE_IOS_CLIENT_ID or paste the value here. Its reversed form
   * (com.googleusercontent.apps.<id>) must also be a URL scheme in ios/App/App/Info.plist.
   */
  iosClientId: (import.meta as any).env?.VITE_GOOGLE_IOS_CLIENT_ID || "",
};

/** Google options for SocialLogin.initialize, per platform. */
export const socialLoginGoogleOptions = (platform: string) => (
  platform === 'ios' && GOOGLE_CONFIG.iosClientId
    ? { webClientId: GOOGLE_CONFIG.clientId, iOSClientId: GOOGLE_CONFIG.iosClientId, iOSServerClientId: GOOGLE_CONFIG.clientId }
    : { webClientId: GOOGLE_CONFIG.clientId }
);
