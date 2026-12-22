import AuthenticationServices
import Capacitor
import CryptoKit
import UIKit
import WebKit

// Signs the WebView in through the system auth session, the mobile twin of
// packages/desktop/browser-login.cjs. The website approves at /desktop/login and
// redirects to `codes.kody.mobile://auth/callback`, which only this session
// receives. The verifier never leaves the app, so the code alone is useless.
// The session cookie is written into the WebView's cookie store, never to JS.
@objc(KodyAuthPlugin)
public class KodyAuthPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "KodyAuthPlugin"
    public let jsName = "KodyAuth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "signIn", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
    ]

    static let callbackScheme = "codes.kody.mobile"
    static let callback = "codes.kody.mobile://auth/callback"

    private var session: ASWebAuthenticationSession?

    // Defines window.kodyMobile on the app's own main frame only, the way
    // packages/desktop/preload.cjs scopes window.kodyDesktop.
    static func bridgeScript(origin: String) -> WKUserScript {
        let originLiteral = String(data: try! JSONEncoder().encode(origin), encoding: .utf8)!
        let source = """
        (() => {
            if (window.top !== window || location.origin !== \(originLiteral)) return
            const call = (method, options) => window.Capacitor.nativePromise('KodyAuth', method, options)
            Object.defineProperty(window, 'kodyMobile', {
                value: Object.freeze({
                    version: 1,
                    authentication: Object.freeze({
                        signIn: (mode, adding) => call('signIn', { mode, adding: adding === true }),
                        cancel: () => call('cancel', {}),
                        supportsCliLogin: false,
                    }),
                }),
            })
        })()
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    @objc func signIn(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.start(call) }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.session?.cancel()
            self.session = nil
            call.resolve()
        }
    }

    private func start(_ call: CAPPluginCall) {
        guard session == nil else { return call.reject("Sign-in is already open.") }
        guard call.getBool("adding") != true else {
            return call.reject("Adding an account isn't supported in the app yet.")
        }
        guard let origin = bridge?.config.serverURL else { return call.reject("Kody isn't loaded.") }
        let mode = call.getString("mode") == "signup" ? "signup" : "login"
        let verifier = Self.randomToken()
        let state = Self.randomToken()
        let challenge = Self.base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
        var components = URLComponents(url: origin.appendingPathComponent("desktop/login"), resolvingAgainstBaseURL: false)!
        components.queryItems = [
            URLQueryItem(name: "callback", value: Self.callback),
            URLQueryItem(name: "challenge", value: challenge),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "mode", value: mode),
        ]
        let authSession = ASWebAuthenticationSession(url: components.url!, callbackURLScheme: Self.callbackScheme) { [weak self] url, error in
            DispatchQueue.main.async {
                self?.session = nil
                if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    return call.reject("Sign-in was canceled.")
                }
                guard let url, error == nil else { return call.reject("Could not complete sign-in. Please try again.") }
                self?.finish(call, callbackURL: url, origin: origin, state: state, verifier: verifier)
            }
        }
        authSession.presentationContextProvider = self
        // Share Safari's cookies, so someone already signed in to Kody there
        // only has to approve.
        authSession.prefersEphemeralWebBrowserSession = false
        session = authSession
        if !authSession.start() {
            session = nil
            call.reject("Could not open sign-in.")
        }
    }

    private func finish(_ call: CAPPluginCall, callbackURL: URL, origin: URL, state: String, verifier: String) {
        let items = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = { (name: String) in items.first { $0.name == name }?.value }
        guard callbackURL.absoluteString.hasPrefix(Self.callback + "?"), value("state") == state else {
            return call.reject("Could not complete sign-in. Please try again.")
        }
        if let error = value("error") {
            return call.reject(error == "access_denied" ? "Sign-in was canceled." : "Could not complete sign-in. Please try again.")
        }
        guard let code = value("code"), code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else {
            return call.reject("Could not complete sign-in. Please try again.")
        }
        Task { @MainActor in
            do {
                let cookies = try await Self.exchange(origin: origin, code: code, verifier: verifier)
                guard let webView = self.bridge?.webView else { throw URLError(.cancelled) }
                let store = webView.configuration.websiteDataStore.httpCookieStore
                for cookie in cookies { await store.setCookie(cookie) }
                webView.load(URLRequest(url: origin.appendingPathComponent("account")))
                call.resolve()
            } catch {
                call.reject("Could not complete sign-in. Please try again.")
            }
        }
    }

    // POST /desktop/session, as packages/desktop/main.cjs does, with no shared
    // cookie jar and no redirects. Only the httpOnly, host-only session cookie
    // is accepted, mirroring readDesktopSessionCookie.
    private static func exchange(origin: URL, code: String, verifier: String) async throws -> [HTTPCookie] {
        var request = URLRequest(url: origin.appendingPathComponent("desktop/session"))
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["code": code, "verifier": verifier, "adding": false])
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        let (_, response) = try await URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil).data(for: request)
        guard let response = response as? HTTPURLResponse, response.statusCode == 204 else { throw URLError(.badServerResponse) }
        let headers = response.allHeaderFields.reduce(into: [String: String]()) { result, entry in
            if let key = entry.key as? String, let value = entry.value as? String { result[key] = value }
        }
        let secure = origin.scheme == "https"
        let name = secure ? "__Host-kody_session" : "kody_session"
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: headers, for: origin)
        guard let session = cookies.first(where: { $0.name == name }), session.isHTTPOnly, session.path == "/", !secure || session.isSecure else {
            throw URLError(.userAuthenticationRequired)
        }
        return [session]
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

    private static func randomToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return base64url(Data(bytes))
    }

    private static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? {
        nil
    }
}
