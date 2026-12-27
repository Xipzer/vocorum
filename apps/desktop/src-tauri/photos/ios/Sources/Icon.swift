// Puts the red number on the app's icon (Number.swift). Only an app that Apple reaches shows one: with the app closed nothing
// else could change it, and it would stand wrong for days.

import UserNotifications

// All of it goes over the main queue, in the order it was asked for: a number that comes as alerts are turned off finds no
// keys any more and is left.
enum Icon {
  private static var turn = 0

  // The app's own number, in front or awake. It holds at once, also a 0.
  static func known(own: Int?, others: Int?, order: Int?) {
    DispatchQueue.main.async {
      guard let kept = Kept(), kept.keys() != nil else { return }
      var number = kept.number()
      number.known(own: own, others: others, order: order)
      kept.keep(number)
      turn += 1
      set(number.all) {}
    }
  }

  // Apple woke the app with a number and nothing to show (Push.swift, on the main queue).
  static func came(_ message: Data, done: @escaping () -> Void) {
    guard let kept = Kept(), let keys = kept.keys(), let words = Locked.number(message, device: keys.key, secret: keys.secret) else { return done() }
    var number = kept.number()
    let new = number.came(words.badge, order: words.order)
    if new { kept.keep(number) }
    // First what he has read goes: at 0 it matters what still stands. An older push is right about that too.
    AlertTaps.shared.over(read: words.read ?? [:]) {
      NSLog("[vocorum] a red number through Apple: \(new ? "set" : "an older one, left")")
      DispatchQueue.main.async { if new, kept.keys() != nil { show(kept, done: done) } else { done() } }
    }
  }

  // Apple reaches this app no more: alerts are off, or the hub was left.
  static func clear() {
    turn += 1
    set(0) {}
  }

  // Some versions of iOS are said to empty Notification Centre as an app that is closed sets 0. So one that came through Apple
  // waits while an alert stands there, until the app says its own number: he has the app open then, and it is right at once.
  private static func show(_ kept: Kept, done: @escaping () -> Void) {
    turn += 1
    let (mine, count) = (turn, kept.number().all)
    if count > 0 { return set(count, done: done) }
    UNUserNotificationCenter.current().getDeliveredNotifications { there in
      // Another number may have been set while it looked.
      DispatchQueue.main.async { if there.isEmpty, mine == turn { set(0, done: done) } else { done() } }
    }
  }

  private static func set(_ count: Int, done: @escaping () -> Void) {
    UNUserNotificationCenter.current().setBadgeCount(count) { error in
      if let error = error { NSLog("[vocorum] the number on the icon: \(error.localizedDescription)") }
      done()
    }
  }
}
