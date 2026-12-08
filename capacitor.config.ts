import { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.paradigm.ifs',
  appName: 'Paradigm IFS',
  webDir: 'dist',
  server: {
    // Mask the local bundle to look like the production domain
    // This allows Auth redirects to https://app.paradigmfms.com to be caught by the app
    androidScheme: 'https',
    // url: 'https://app.paradigmfms.com',
    allowNavigation: [
      'app.paradigmfms.com',
      '*.supabase.co',
      'api.qrserver.com'
    ]
  },
  android: {
    // Security/store review: never load plain-HTTP content inside the HTTPS WebView.
    allowMixedContent: false
  },
  plugins: {
    // No Capgo OTA channel is set up (the app only calls notifyAppReady). With the default
    // autoUpdate: true the plugin asked Capgo's cloud for updates on every launch and got
    // 429 rate_limit_exceeded. Turn this back on together with a real update channel.
    CapacitorUpdater: {
      autoUpdate: false,
    },
    PushNotifications: {
      presentationOptions: ["badge", "sound", "alert"],
    },
    Badge: {
      persist: true,
      autoClear: false
    },
    SplashScreen: {
      launchAutoHide: true,
      launchShowDuration: 400,
      launchFadeOutDuration: 200,
      backgroundColor: "#041b0f",
      showSpinner: false,
    },
    StatusBar: {
      style: "DARK",
      backgroundColor: "#041b0f"
    },
    Keyboard: {
      resize: "body",
      resizeOnFullScreen: true
    },
    SocialLogin: {
      google: {
        webClientId: "447552978158-gnvv87s9fhd41v5ci69v8j9irmmh8rl9.apps.googleusercontent.com",
      }
    }
  }
};

export default config;
