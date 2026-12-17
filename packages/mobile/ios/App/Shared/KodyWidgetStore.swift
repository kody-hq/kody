import Foundation

/// What the app hands its Home Screen widget, through the shared App Group.
/// Spike only: the token belongs in a shared keychain access group before this
/// ships, not in App Group defaults.
enum KodyWidgetStore {
    static let appGroup = "group.codes.kody.mobile"
    private static let originKey = "kody.widget.origin"
    private static let tokenKey = "kody.widget.token"
    private static let needsTokenKey = "kody.widget.needsToken"

    private static var defaults: UserDefaults? { UserDefaults(suiteName: appGroup) }

    struct Credential {
        let origin: String
        let token: String
    }

    static var credential: Credential? {
        guard let origin = defaults?.string(forKey: originKey),
              let token = defaults?.string(forKey: tokenKey) else { return nil }
        return Credential(origin: origin, token: token)
    }

    static func save(_ credential: Credential) {
        defaults?.set(credential.origin, forKey: originKey)
        defaults?.set(credential.token, forKey: tokenKey)
    }

    /// Set by the widget when Kody rejects its token, so the app mints a new one.
    static var needsToken: Bool {
        get { defaults?.bool(forKey: needsTokenKey) ?? false }
        set { defaults?.set(newValue, forKey: needsTokenKey) }
    }

    static func clear() {
        defaults?.removeObject(forKey: originKey)
        defaults?.removeObject(forKey: tokenKey)
    }
}
