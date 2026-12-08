# Native Mobile App - Build Instructions

This document explains how to build and run the native Android and iOS apps
for **Paradigm IFS**. Both are **Capacitor** apps: the React app in `dist/` is
bundled into the native shell, and native features (camera, location, push,
haptics, offline storage, etc.) come from the Capacitor plugins in
`package.json`.

---

## 📱 Android Build

The Android project is a standard **Android Studio** project located in the
`android/` folder.

### **Prerequisites**

- [Android Studio](https://developer.android.com/studio) installed.

### **Steps to Run**

1. Open **Android Studio**.
2. Select **"Open"** and choose the `android/` folder in this project.
   - _Wait for Gradle Sync to complete._ (Android Studio will automatically
     generate the Gradle wrapper).
3. Connect a physical Android device or start an Emulator.
4. Click the **Run (Play)** button (green triangle) in the toolbar.

### **Build APK / AAB**

- **APK (for direct install):**
  - Go to `Build` > `Build Bundle(s) / APK(s)` > `Build APK(s)`.
  - The APK will be generated in `android/app/build/outputs/apk/debug/`.
- **AAB (Play Store):**
  - Go to `Build` > `Generate Signed Bundle / APK`.
  - Choose `Android App Bundle`.
  - Follow the wizard to create a keystore and sign your app.

### **Configuration**

- **App Icon**: Replace `android/app/src/main/res/drawable/ic_launcher.xml` with
  your own vector or image asset.
- **Package Name**: `com.paradigm.ifs` (Defined in `android/app/build.gradle`).
- **Firebase**: Replace `android/app/google-services.json` with your real file
  from Firebase Console.

---

## 🍎 iOS Build

The iOS project is a standard Capacitor project in `ios/App/` (Xcode project +
CocoaPods). Custom native code lives in `ios/App/App/`:

- `MainViewController.swift` - Capacitor bridge view controller. Registers the
  `iosBridge` script handler used by `services/routeTrackingService.ts` and
  `services/supabase.ts` (`startTracking`, `stopTracking`, `sessionChanged`).
- `BackgroundTrackingService.swift` - native background route tracking and
  `BGTaskScheduler` attendance sync (tokens stored in the Keychain).
- `AppDelegate.swift` - registers background tasks and forwards push / URL
  events to Capacitor.
- `PrivacyInfo.xcprivacy`, `App.entitlements` (push), `Info.plist`
  (permission strings, background modes).

### **Prerequisites**

- macOS with [Xcode](https://developer.apple.com/xcode/) 15+ and
  [CocoaPods](https://cocoapods.org/).
- `npm install` run in the project root.

### **Steps to Run**

```bash
npm run build          # build the web app into dist/
npx cap sync ios       # copy dist/ + update native plugins, runs pod install
npx cap open ios       # opens ios/App/App.xcworkspace in Xcode
```

1. In Xcode, select the **App** target > **Signing & Capabilities** and choose
   your **Team**. Bundle ID is `com.paradigm.ifs` (same as Android).
2. Confirm the **Push Notifications** and **Background Modes** (Location,
   Background fetch, Remote notifications) capabilities are listed.
3. Pick a simulator or device and press **Run**.

Always open `App.xcworkspace` (not `App.xcodeproj`) so the Pods are linked.

### **Release**

- Version and build number are `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION`
  in the target's build settings (currently 29.8.0 / 209, matching Android).
- `App.entitlements` has `aps-environment = development`; Xcode switches it to
  production when archiving for the App Store with automatic signing.
- `Product` > `Archive`, then distribute to App Store Connect.

### **App Icon & Splash**

- Icon: `ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png`
  (1024x1024, no transparency; source `resources/icon.png`).
- Splash: `Assets.xcassets/Splash.imageset` (2732x2732, brand mark on
  `#041b0f`, matching the `SplashScreen` config in `capacitor.config.ts`).

### **Push notifications**

The code is in place: the `FirebaseMessaging` pod is in the `Podfile`, and
`AppDelegate.swift` exchanges the APNs token for an FCM token (the backend sends
through FCM for both platforms). Until the steps below are done the app runs, but
without push. To turn it on:

1. Firebase Console > Project settings > add an **iOS app** with bundle ID
   `com.paradigm.ifs`; download `GoogleService-Info.plist`.
2. Drag it into Xcode under `App/App` with **Copy items if needed** and the
   **App** target ticked (it must be in the app bundle, not just the folder).
3. Apple Developer > Keys > create an **APNs key** (.p8); upload it in Firebase
   Console > Project settings > Cloud Messaging > Apple app configuration.
4. `npx cap sync ios` (runs `pod install`), build, sign in, allow notifications:
   a row with `platform = ios` appears in `fcm_tokens`.

### **Google sign-in**

1. Google Cloud Console > Credentials > **Create OAuth client ID** > iOS,
   bundle ID `com.paradigm.ifs`.
2. Put the client ID in `VITE_GOOGLE_IOS_CLIENT_ID` (or `iosClientId` in
   `config/authConfig.ts`) and rebuild the web app.
3. In `ios/App/App/Info.plist` > `CFBundleURLTypes`, add a second URL scheme:
   the reversed client ID, `com.googleusercontent.apps.<id>` (the part before
   `.apps.googleusercontent.com`).

---

## 🔧 Troubleshooting

### **Android: Gradle Sync Failed?**

- Ensure you have a valid JDK selected in Android Studio (`Settings` >
  `Build, Execution, Deployment` > `Build Tools` > `Gradle`).
- Try `File` > `Invalidate Caches / Restart`.

### **iOS: "No such module Capacitor" / Pods errors?**

- Open `App.xcworkspace`, not `App.xcodeproj`.
- Run `npx cap sync ios` (or `pod install` in `ios/App`), then
  `Product` > `Clean Build Folder`.

### **WebView White Screen?**

- Ensure your computer/device has internet access.
- The app is configured to load `https://app.paradigmfms.com`. Verify this
  URL is accessible.

---

**Generated by Antigravity Agent**
