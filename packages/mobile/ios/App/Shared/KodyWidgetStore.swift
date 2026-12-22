import Foundation
import Security

/// What the app hands its Home Screen widget. The read-only token sits in the
/// keychain, in the App Group both belong to. It stays on this phone, and is
/// readable once the phone has been unlocked so the widget can refresh.
enum KodyWidgetStore {
    static let appGroup = "group.codes.kody.mobile"
    private static let accountKey = "kody.widget.account"
    private static let needsTokenKey = "kody.widget.needsToken"

    private static var defaults: UserDefaults? { UserDefaults(suiteName: appGroup) }

    struct Credential: Codable {
        let origin: String
        let token: String
    }

    private static let item: [CFString: Any] = [
        kSecClass: kSecClassGenericPassword,
        kSecAttrService: "codes.kody.mobile.widget",
        kSecAttrAccessGroup: appGroup,
    ]

    static var credential: Credential? {
        var result: CFTypeRef?
        let query = item.merging([kSecReturnData: true]) { $1 }
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(Credential.self, from: data)
    }

    static func save(_ credential: Credential) {
        guard let data = try? JSONEncoder().encode(credential) else { return }
        clear()
        let entry = item.merging([
            kSecValueData: data,
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]) { $1 }
        let status = SecItemAdd(entry as CFDictionary, nil)
        if status != errSecSuccess { NSLog("Kody widget sign-in was not saved (%d)", status) }
    }

    /// Set by the widget when Kody rejects its token, so the app mints a new one.
    static var needsToken: Bool {
        get { defaults?.bool(forKey: needsTokenKey) ?? false }
        set { defaults?.set(newValue, forKey: needsTokenKey) }
    }

    /// Whose token this is.
    static var account: String? {
        get { defaults?.string(forKey: accountKey) }
        set { defaults?.set(newValue, forKey: accountKey) }
    }

    static func clear() {
        SecItemDelete(item as CFDictionary)
    }
}
