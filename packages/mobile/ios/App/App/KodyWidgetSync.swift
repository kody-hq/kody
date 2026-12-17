import WebKit
import WidgetKit

/// Keeps the Home Screen widget's read-only token in step with the web view's
/// sign-in. The token is minted by `POST /mobile/widget-token` from inside the
/// signed-in page, so the session cookie never leaves the web view.
@MainActor
final class KodyWidgetSync {
    private let origin: String
    private weak var webView: WKWebView?
    private var loadingObservation: NSKeyValueObservation?
    private var minting = false

    init(origin: String, webView: WKWebView) {
        self.origin = origin
        self.webView = webView
        loadingObservation = webView.observe(\.isLoading, options: [.new]) { [weak self] webView, _ in
            guard !webView.isLoading else { return }
            Task { @MainActor in self?.syncIfNeeded() }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                self?.syncIfNeeded()
                WidgetCenter.shared.reloadAllTimelines()
            }
        }
    }

    private func syncIfNeeded() {
        guard !minting, let webView, let url = webView.url, Self.origin(of: url) == origin else { return }
        let stored = KodyWidgetStore.credential
        guard stored == nil || stored?.origin != origin || KodyWidgetStore.needsToken else { return }
        minting = true
        // Run in the client content world so page scripts can't intercept it.
        let script = """
        const response = await fetch('/mobile/widget-token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
            credentials: 'same-origin',
        })
        if (response.status === 401) return { signedOut: true }
        if (!response.ok) return null
        return await response.json()
        """
        webView.callAsyncJavaScript(script, arguments: [:], in: nil, in: .defaultClient) { [weak self] result in
            guard let self else { return }
            self.minting = false
            guard case .success(let value) = result, let body = value as? [String: Any] else { return }
            if body["signedOut"] as? Bool == true {
                if KodyWidgetStore.credential != nil {
                    KodyWidgetStore.clear()
                    WidgetCenter.shared.reloadAllTimelines()
                }
                return
            }
            guard let token = body["token"] as? String, token.hasPrefix("kody_at_") else { return }
            KodyWidgetStore.save(.init(origin: self.origin, token: token))
            KodyWidgetStore.needsToken = false
            WidgetCenter.shared.reloadAllTimelines()
        }
    }

    static func origin(of url: URL) -> String? {
        guard let scheme = url.scheme, let host = url.host else { return nil }
        return "\(scheme)://\(host)" + (url.port.map { ":\($0)" } ?? "")
    }
}
