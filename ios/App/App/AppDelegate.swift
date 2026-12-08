import UIKit
import Capacitor
import FirebaseCore
import FirebaseMessaging

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Register the BGTaskScheduler identifier for background attendance sync.
        // Must happen before the app finishes launching.
        BackgroundTrackingService.registerBackgroundTasks()

        // Firebase is needed for push (FCM). Only configure it when GoogleService-Info.plist
        // is in the app bundle, so the app still runs (without push) before it is added.
        if Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil {
            FirebaseApp.configure()
        } else {
            NSLog("[Push] GoogleService-Info.plist missing: push notifications disabled")
        }

        // Restore native route tracking if the user was checked in when iOS killed the app.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
            BackgroundTrackingService.shared.restoreFromUserDefaults()
        }

        // Note: notification permission and the UNUserNotificationCenter delegate are owned by
        // @capacitor/push-notifications and @capacitor/local-notifications (requested from JS).
        // Setting the delegate here would break foreground notifications for those plugins.
        return true
    }

    // MARK: - Push notifications (forward APNs registration to @capacitor/push-notifications)

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        // The server sends pushes through FCM, so hand Capacitor the FCM token (a String;
        // the plugin accepts either). Without Firebase configured, fall back to the APNs token.
        guard FirebaseApp.app() != nil else {
            NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
            return
        }
        Messaging.messaging().apnsToken = deviceToken
        Messaging.messaging().token { token, error in
            if let error = error {
                NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
            } else if let token = token {
                NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: token)
            }
        }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

    // MARK: - URL / Universal Link opens (forward to @capacitor/app)

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }
}
