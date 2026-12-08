import UIKit
import WebKit
import Capacitor

/// Capacitor bridge view controller with the legacy `iosBridge` script handler.
///
/// The web app (services/routeTrackingService.ts, services/supabase.ts) posts
/// `window.webkit.messageHandlers.iosBridge.postMessage({ action, ... })` to drive
/// native background route tracking. Keeping the same handler name means no JS change.
class MainViewController: CAPBridgeViewController {

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.webView?.configuration.userContentController
            .add(WeakScriptMessageHandler(self), name: "iosBridge")
    }

    deinit {
        bridge?.webView?.configuration.userContentController
            .removeScriptMessageHandler(forName: "iosBridge")
    }
}

extension MainViewController: WKScriptMessageHandler {

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "iosBridge" else { return }
        guard let dict = message.body as? [String: Any],
              let action = dict["action"] as? String else {
            NSLog("[iosBridge] Received non-dictionary message: \(message.body)")
            return
        }

        NSLog("[iosBridge] Received action: \(action)")
        switch action {
        case "startTracking":
            BackgroundTrackingService.shared.startTracking(
                userId: dict["userId"] as? String ?? "",
                supabaseUrl: dict["supabaseUrl"] as? String ?? "",
                supabaseKey: dict["supabaseKey"] as? String ?? "",
                accessToken: dict["accessToken"] as? String ?? "",
                refreshToken: dict["refreshToken"] as? String ?? "",
                intervalMinutes: dict["intervalMinutes"] as? Int ?? 15
            )
        case "stopTracking":
            BackgroundTrackingService.shared.stopTracking()
        case "sessionChanged":
            // Stored in the Keychain (TokenVault) and refreshed in memory.
            BackgroundTrackingService.shared.updateTokens(
                accessToken: dict["accessToken"] as? String ?? "",
                refreshToken: dict["refreshToken"] as? String ?? ""
            )
            NSLog("[iosBridge] Updated session tokens for native background tracking")
        default:
            NSLog("[iosBridge] Unhandled action: \(action)")
        }
    }
}

/// WKUserContentController retains its handlers strongly; this breaks the retain cycle
/// between the web view configuration and the view controller.
private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var target: WKScriptMessageHandler?

    init(_ target: WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}
