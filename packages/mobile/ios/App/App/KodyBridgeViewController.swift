import Capacitor
import UIKit
import SwiftUI
import WebKit
import WidgetKit

class KodyBridgeViewController: CAPBridgeViewController {
    private var widgetSync: KodyWidgetSync?
    // WebKit holds its delegate weakly.
    private var navigation: KodyNavigation?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(KodyAuthPlugin())
        bridge?.registerPluginInstance(KodyShellPlugin())
        if let response = AppDelegate.launchNotification {
            AppDelegate.launchNotification = nil
            bridge?.notificationRouter.pushNotificationHandler?.didReceive(response: response)
        }
        if let webView, let capacitor = webView.navigationDelegate as? NSObject & WKNavigationDelegate {
            navigation = KodyNavigation(capacitor: capacitor, presenter: self)
            webView.navigationDelegate = navigation
        }
        // Swiping from the edge goes back, as everywhere else on iOS.
        webView?.allowsBackForwardNavigationGestures = true
        // Capacitor replaces the configuration's content controller after
        // webViewConfiguration(for:), so the script is added here, before the
        // first load.
        if let url = bridge?.config.serverURL, let scheme = url.scheme, let host = url.host {
            let origin = "\(scheme)://\(host)" + (url.port.map { ":\($0)" } ?? "")
            webView?.configuration.userContentController.addUserScript(KodyShellPlugin.bridgeScript(origin: origin))
            if let webView { widgetSync = KodyWidgetSync(origin: origin, webView: webView) }
        }
        #if DEBUG
        startDebugHooks()
        #endif
    }

    #if DEBUG
    private func startDebugHooks() {
        // `-KodyWidgetRender YES` renders the widget offscreen with live data,
        // as PNGs in the app's tmp directory, so it can be checked without
        // adding it to a Home Screen.
        if UserDefaults.standard.bool(forKey: "KodyWidgetRender") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 8) { Self.renderWidget() }
        }
    }

    private static func renderWidget() {
        Task { @MainActor in
            let state = await loadWidgetState()
            let sizes: [(String, WidgetFamily, CGSize)] = [
                ("small", .systemSmall, CGSize(width: 170, height: 170)),
                ("medium", .systemMedium, CGSize(width: 364, height: 170)),
            ]
            for (name, family, size) in sizes {
                for scheme in [ColorScheme.light, .dark] {
                    let view = KodyWidgetView(family: family, state: state)
                        .padding(16)
                        .frame(width: size.width, height: size.height)
                        .background(scheme == .dark ? Color(white: 0.15) : Color(white: 0.95))
                        .clipShape(RoundedRectangle(cornerRadius: 22))
                        .environment(\.colorScheme, scheme)
                    let renderer = ImageRenderer(content: view)
                    renderer.scale = 3
                    let url = FileManager.default.temporaryDirectory.appendingPathComponent("widget-\(name)-\(scheme == .dark ? "dark" : "light").png")
                    if let data = renderer.uiImage?.pngData() { try? data.write(to: url) }
                    NSLog("KODY_WIDGET_RENDER %@", url.path)
                }
            }
        }
    }
    #endif
}
