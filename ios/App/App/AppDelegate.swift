import UIKit
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Register the BGTaskScheduler identifier for background attendance sync.
        // Must happen before the app finishes launching.
        BackgroundTrackingService.registerBackgroundTasks()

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
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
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
