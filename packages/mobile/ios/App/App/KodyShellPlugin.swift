import Capacitor
import UIKit
import UserNotifications
import WebKit

/// The small native pieces of `window.kodyMobile` that no Capacitor plugin
/// covers. `www/kody-mobile.js` is the only caller.
@objc(KodyShellPlugin)
public class KodyShellPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KodyShellPlugin"
    public let jsName = "KodyShell"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBadge", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAccount", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "retry", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "tap", returnType: CAPPluginReturnPromise),
    ]

    private let haptic = UISelectionFeedbackGenerator()

    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            UIApplication.shared.open(URL(string: UIApplication.openNotificationSettingsURLString)!)
            call.resolve()
        }
    }

    @objc func setBadge(_ call: CAPPluginCall) {
        let count = max(0, call.getInt("count") ?? 0)
        KodyBadge.count = count
        let center = UNUserNotificationCenter.current()
        // Everything is read, so nothing should still be waiting on the Lock Screen.
        if count == 0 { center.removeAllDeliveredNotifications() }
        center.setBadgeCount(count) { _ in call.resolve() }
    }

    @objc func setAccount(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            KodyWidgetSync.accountChanged(to: call.getString("id"))
            call.resolve()
        }
    }

    /// The offline page's "Try again".
    @objc func retry(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let bridge = self.bridge else { return call.reject("Kody isn't loaded.") }
            bridge.webView?.load(URLRequest(url: bridge.config.appStartServerURL))
            call.resolve()
        }
    }

    @objc func tap(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.haptic.selectionChanged()
            call.resolve()
        }
    }

    /// `www/kody-mobile.js`, told which app it runs in.
    @MainActor
    static func bridgeScript(origin: String) -> WKUserScript {
        #if DEBUG
        let environment = "sandbox"
        #else
        let environment = "production"
        #endif
        let app: [String: Any] = [
            "id": KodyApp.id,
            "origin": origin,
            "platform": "ios",
            "push": true,
            "pushEnvironment": environment,
            "device": UIDevice.current.model,
        ]
        let source = try! String(contentsOf: Bundle.main.url(forResource: "public/kody-mobile", withExtension: "js")!, encoding: .utf8)
        let json = String(data: try! JSONSerialization.data(withJSONObject: app), encoding: .utf8)!
        return WKUserScript(
            source: source.replacingOccurrences(of: "__KODY_APP__", with: json, options: [], range: source.range(of: "const app = __KODY_APP__")),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
    }
}
