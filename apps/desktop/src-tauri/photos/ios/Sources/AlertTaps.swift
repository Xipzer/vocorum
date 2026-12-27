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
    #if targetEnvironment(simulator)
    // For tests (tests/apps-e2e/ios-alerts.ts): alerts allowed without the question, which no script can answer.
    if ProcessInfo.processInfo.environment["VOCORUM_E2E_ALERTS"] != nil {
      center.requestAuthorization(options: [.provisional, .badge, .alert, .sound]) { _, _ in }
    }
    #endif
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

  // A chat that is in view has no alerts lying about, as Discord does it. Two hubs may carry the same chat: `hub` is
  // the one whose chat it is, "" his own, whose alerts name none.
  func read(_ channel: String, hub: String) {
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { there in
      let its = there.filter { Self.extra($0, of: hub)?["channel_id"] as? String == channel }
      if !its.isEmpty { center.removeDeliveredNotifications(withIdentifiers: its.map { $0.request.identifier }) }
    }
  }

  // The hub's alerts that stand here and that a chat is what they are about, for its page to judge (web/src/notify.ts).
  // One without its kind is from before this version, or came through Apple and kept its words locked: the page cannot.
  func there(hub: String, done: @escaping ([[String: String]]) -> Void) {
    UNUserNotificationCenter.current().getDeliveredNotifications { there in
      done(there.compactMap {
        guard let extra = Self.extra($0, of: hub), let id = extra["alert_id"] as? String, !id.isEmpty,
          let chat = extra["channel_id"] as? String, !chat.isEmpty, let kind = extra["kind"] as? String
        else { return nil }
        var one = ["id": id, "channel_id": chat, "kind": kind]
        one["message_id"] = extra["message_id"] as? String
        one["tag"] = extra["tag"] as? String
        return one
      })
    }
  }

  // The page says that these are over, by the hub's ids. One that has taken the place of such an alert has an id of its own.
  func over(_ ids: [String], hub: String) {
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { there in
      let its = there.filter { (Self.extra($0, of: hub)?["alert_id"] as? String).map(ids.contains) ?? false }
      if !its.isEmpty { center.removeDeliveredNotifications(withIdentifiers: its.map { $0.request.identifier }) }
    }
  }

  // What he has read of his own hub's chats, on whichever device: {chat: message}. One that names no message stays.
  func over(read: [String: String], done: @escaping () -> Void) {
    if read.isEmpty { return done() }
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { there in
      let its = there.filter {
        guard let extra = Self.extra($0, of: ""), let chat = extra["channel_id"] as? String, let upTo = read[chat] else { return false }
        return Number.over(extra["message_id"] as? String, read: upTo)
      }
      if !its.isEmpty { center.removeDeliveredNotifications(withIdentifiers: its.map { $0.request.identifier }) }
      done()
    }
  }

  private static func extra(_ alert: UNNotification, of hub: String) -> [String: Any]? {
    let extra = alert.request.content.userInfo["__EXTRA__"] as? [String: Any]
    return extra?["hub"] as? String ?? "" == hub ? extra : nil
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    // One that came through Apple is not the notification plugin's: it would look for it in its own list and
    // end the app. Without a sound it is one that was shown before (Service.swift), so it only takes its place.
    if notification.request.trigger is UNPushNotificationTrigger {
      return done(notification.request.content.sound == nil ? [.list] : [.banner, .list, .sound])
    }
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
      let channel = extra["channel_id"] as? String, !channel.isEmpty
    else { return }
    var tap = ["channel": channel]
    if let message = extra["message_id"] as? String { tap["message"] = message }
    if let hub = extra["hub"] as? String { tap["hub"] = hub }
    lock.lock()
    kept = tap
    lock.unlock()
    NSLog("[vocorum] alert tapped: kept for the window")
    heard?()
  }
}
