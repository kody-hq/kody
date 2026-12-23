import Foundation

/// Kody and Kody Beta share this code. `KODY_APP_ID` decides which one it is.
enum KodyApp {
    static let id = Bundle.main.object(forInfoDictionaryKey: "KodyAppID") as! String
    static let group = "group.\(id)"
}
