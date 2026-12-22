import Capacitor
import UIKit
import SwiftUI
import WebKit
import WidgetKit

// The Kody shell's bridge view controller. In debug builds, launching with
// `-KodySpikeProbe YES` walks the WebView through a fixed set of navigations
// and logs whether the Capacitor bridge answers on each page, as KODY_PROBE
// lines. The spike uses it to check that the bridge survives navigation.
class KodyBridgeViewController: CAPBridgeViewController {
    private var widgetSync: KodyWidgetSync?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(KodyAuthPlugin())
        bridge?.registerPluginInstance(KodyShellPlugin())
        if let response = AppDelegate.launchNotification {
            AppDelegate.launchNotification = nil
            bridge?.notificationRouter.pushNotificationHandler?.didReceive(response: response)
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
    private var loadingObservation: NSKeyValueObservation?
    private var debugEvalObservation: NSKeyValueObservation?
    private var stepIndex = 0
    private var probing = false

    private struct Step {
        let name: String
        // nil: probe the page already loading. Otherwise run this in the page.
        let navigate: String?
        // Navigations the shell cancels never finish loading, so wait instead.
        let waitsForLoad: Bool
    }

    private let steps: [Step] = [
        Step(name: "initial-load", navigate: nil, waitsForLoad: true),
        Step(name: "spa-push-state", navigate: "history.pushState({}, '', '/pricing')", waitsForLoad: false),
        Step(name: "full-navigation", navigate: "location.assign('https://kody.codes/docs')", waitsForLoad: true),
        Step(name: "reload", navigate: "location.reload()", waitsForLoad: true),
        Step(name: "allow-navigation-host", navigate: "location.assign('https://github.com/login')", waitsForLoad: true),
        Step(name: "back-to-kody", navigate: "location.assign('https://kody.codes/')", waitsForLoad: true),
        Step(name: "external-origin", navigate: "location.assign('https://example.com/')", waitsForLoad: false),
    ]

    private func startDebugHooks() {
        // `-KodyWidgetRender YES` renders the widget offscreen with live data,
        // as PNGs in the app's tmp directory, so it can be checked without
        // adding it to a Home Screen.
        if UserDefaults.standard.bool(forKey: "KodyWidgetRender") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 8) { Self.renderWidget() }
        }
        // `-KodyDebugEval '<js>'` runs after every page load.
        if let js = UserDefaults.standard.string(forKey: "KodyDebugEval"), let webView {
            debugEvalObservation = webView.observe(\.isLoading, options: [.new]) { webView, _ in
                guard !webView.isLoading else { return }
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                    webView.evaluateJavaScript(js) { _, _ in }
                }
            }
        }
        guard UserDefaults.standard.bool(forKey: "KodySpikeProbe"), let webView else { return }
        NSLog("KODY_PROBE start")
        loadingObservation = webView.observe(\.isLoading, options: [.new]) { [weak self] webView, _ in
            guard !webView.isLoading else { return }
            DispatchQueue.main.async { self?.loadFinished() }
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

    private func loadFinished() {
        guard stepIndex < steps.count, steps[stepIndex].waitsForLoad, !probing else { return }
        probing = true
        // Let the page's own scripts settle before probing.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.probeCurrentStep() }
    }

    private func probeCurrentStep() {
        guard let webView, stepIndex < steps.count else { return }
        let step = steps[stepIndex]
        let script = """
        const out = { href: location.href, hasCapacitor: typeof Capacitor !== 'undefined' }
        if (out.hasCapacitor) {
            out.isNative = Capacitor.isNativePlatform()
            out.platform = Capacitor.getPlatform()
            const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('no native reply in 3s')), 3000))
            try {
                out.appGetInfo = await Promise.race([Capacitor.nativePromise('App', 'getInfo', {}), timeout])
            } catch (error) {
                out.pluginError = String(error)
            }
        }
        return JSON.stringify(out)
        """
        webView.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let value): NSLog("KODY_PROBE %@ %@", step.name, String(describing: value))
            case .failure(let error): NSLog("KODY_PROBE %@ error %@", step.name, error.localizedDescription)
            }
            self.advance()
        }
    }

    private func advance() {
        stepIndex += 1
        probing = false
        guard stepIndex < steps.count, let webView else {
            NSLog("KODY_PROBE done")
            return
        }
        let step = steps[stepIndex]
        if !step.waitsForLoad { probing = true }
        webView.evaluateJavaScript(step.navigate ?? "") { _, _ in }
        if !step.waitsForLoad {
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) { self.probeCurrentStep() }
        }
    }
    #endif
}
