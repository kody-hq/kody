import UserNotifications

/// Counts new notifications on the app icon while Kody is closed. The server
/// can't: it knows about one room at a time. Opening Kody sets the real number.
final class NotificationService: UNNotificationServiceExtension {
    private var content: UNMutableNotificationContent?
    private var deliver: ((UNNotificationContent) -> Void)?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            return contentHandler(request.content)
        }
        self.content = content
        deliver = contentHandler
        KodyBadge.count += 1
        content.badge = NSNumber(value: KodyBadge.count)
        contentHandler(content)
    }

    override func serviceExtensionTimeWillExpire() {
        if let content { deliver?(content) }
    }
}
