// Runs when an alert comes through Apple, also while Vocorum is not running: unlocks its words and puts them
// in place of "New message". When it cannot, "New message" stays. It opens no connection of its own.

import UserNotifications

final class Service: UNNotificationServiceExtension {
  private let lock = NSLock()
  private var done: ((UNNotificationContent) -> Void)?
  private var plain = UNNotificationContent()

  override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
    done = handler
    plain = request.content
    guard let text = request.content.userInfo["w"] as? String, let message = Data(base64Encoded: text),
      let kept = Kept(), let keys = kept.keys(), let words = Locked.words(message, device: keys.key, secret: keys.secret),
      let content = request.content.mutableCopy() as? UNMutableNotificationContent
    else { return finish(plain) }
    content.title = words.title
    content.body = words.body
    content.threadIdentifier = words.place ?? ""
    // An older one than what stands there leaves the icon as it is; the alert itself is shown.
    var number = kept.number()
    if let badge = words.badge, let order = words.order, number.came(badge, order: order) {
      kept.keep(number)
      content.badge = number.inAlert.map { NSNumber(value: $0) }
    }
    // Where a tap goes and what it is about, in the place AlertTaps.swift reads it for the app's own alerts.
    var extra: [String: String] = ["alert_id": words.alert_id, "kind": words.kind]
    extra["tag"] = words.tag
    if let place = words.place { extra["channel_id"] = place }
    extra["message_id"] = words.message_id
    content.userInfo = ["__EXTRA__": extra]
    let first = kept.markShown(words.alert_id)
    content.sound = first ? Self.sound(words.sound) : nil
    if first { return finish(content) }
    // It came over the open connection as well. An extension may not drop an alert, so the first one goes
    // and this one takes its place without a sound.
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { there in
      // Only his own hub's come through Apple; another's in the app says its hub.
      let same = there.filter {
        let extra = $0.request.content.userInfo["__EXTRA__"] as? [String: Any]
        return extra?["hub"] == nil && extra?["alert_id"] as? String == words.alert_id
      }
      center.removeDeliveredNotifications(withIdentifiers: same.map { $0.request.identifier })
      self.finish(content)
    }
  }

  // Apple gives about 30 seconds: whatever is ready then is shown.
  override func serviceExtensionTimeWillExpire() { finish(plain) }

  // Once only, whichever comes first: the words or the end of the time.
  private func finish(_ content: UNNotificationContent) {
    lock.lock()
    let answer = done
    done = nil
    lock.unlock()
    answer?(content)
  }

  // "default" is the system's own sound; another name is a sound file in the app; none is silent.
  static func sound(_ name: String?) -> UNNotificationSound? {
    guard let name = name, !name.isEmpty, name != "none" else { return nil }
    return name == "default" ? .default : UNNotificationSound(named: UNNotificationSoundName(name))
  }
}
