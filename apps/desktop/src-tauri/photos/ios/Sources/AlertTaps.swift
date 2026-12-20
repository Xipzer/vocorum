// A tapped alert takes the app to its conversation, also when the tap is what started the app (iOS had
// ended it since the alert). The alert carries its conversation in userInfo["__EXTRA__"] (channel_id,
// message_id: events.rs puts them there); the tap is kept here until the Rust side takes it
// (photos.rs alert_taps), and "alert-tap" tells it one is waiting.
//
// The notification plugin's own handler is not given taps: it reads a notification from a list held in
// memory, which a tap that started the app finds empty, and the page listens for no tap of its own. Its
// handling of an alert that comes while the app is in front is kept (willPresent goes on to it).

import Foundation
import UserNotifications

final class AlertTaps: NSObject, UNUserNotificationCenterDelegate {
  static let shared = AlertTaps()

  private let lock = NSLock()
  private var kept: [String: String]?
  private var next: UNUserNotificationCenterDelegate?
  var heard: (() -> Void)?

  // Called at the plugin's start and again as the window is made: whichever of this and the notification
  // plugin sets the delegate first, this one ends up in front, with the other behind it.
  func install() {
    let center = UNUserNotificationCenter.current()
    if center.delegate === self { return }
    next = center.delegate
    center.delegate = self
  }

  func take() -> [String: String] {
    lock.lock()
    defer { lock.unlock() }
    let tap = kept ?? [:]
    kept = nil
    return tap
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    if let next = next, next.responds(to: #selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:willPresent:withCompletionHandler:))) {
      next.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: done)
    } else {
      done([])
    }
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler done: @escaping () -> Void
  ) {
    defer { done() }
    guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
      let extra = response.notification.request.content.userInfo["__EXTRA__"] as? [String: Any],
      let channel = extra["channel_id"] as? String
    else { return }
    var tap = ["channel": channel]
    if let message = extra["message_id"] as? String { tap["message"] = message }
    lock.lock()
    kept = tap
    lock.unlock()
    NSLog("[vocorum] alert tapped: kept for the window")
    heard?()
  }
}
