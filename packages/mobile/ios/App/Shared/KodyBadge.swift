import Foundation

/// The number on the app icon, shared by the app and its notification service.
enum KodyBadge {
    private static let defaults = UserDefaults(suiteName: "group.codes.kody.mobile")

    static var count: Int {
        get { defaults?.integer(forKey: "badge") ?? 0 }
        set { defaults?.set(newValue, forKey: "badge") }
    }
}
