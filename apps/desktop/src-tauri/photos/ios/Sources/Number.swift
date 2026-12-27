// The red number on the app's icon. The hub counts it; with the app closed it comes through Apple, in an alert's words or by
// itself. What comes that way can be late or out of turn, so each number has its place in the hub's row (`order`). The app and
// its alert extension share what was set last (Kept.swift).

import Foundation

// What the hub locks up when only the number changes. `read`: how far he has read in each of these chats.
struct NumberWords: Decodable, Equatable {
  let v: Int
  let badge: Int
  let order: Int
  let read: [String: String]?
}

struct Number: Codable, Equatable {
  // Of the number set last.
  var order = 0
  // Of his own hub, the only one that reaches him through Apple, and of the others together, as the app last heard.
  var own = 0
  var others = 0
  // When each number from Apple was set, [order, milliseconds], until the hub has been told.
  var times: [[Int]] = []

  static let most = 100
  var all: Int { own + others }
  // What an alert from Apple sets with it. Nil leaves the icon as it is: whether a 0 there takes the other alerts away has not
  // been tried on an iPhone (Icon.swift has the same for a number that comes by itself).
  var inAlert: Int? { all > 0 ? all : nil }

  // One that came through Apple. False when a newer one was there before it.
  mutating func came(_ count: Int, order: Int, at: Date = Date()) -> Bool {
    guard order > self.order, count >= 0 else { return false }
    (self.order, own) = (order, count)
    times = Array((times + [[order, Int(at.timeIntervalSince1970 * 1000)]]).suffix(Self.most))
    return true
  }

  // What the app itself knows, on the open line or from its page. It holds whatever came before, also a higher order.
  // Nil is not known yet, as at a start: that part stays what it was.
  mutating func known(own: Int?, others: Int?, order: Int?) {
    if let own = own { self.own = own }
    if let others = others { self.others = others }
    if let order = order { self.order = order }
  }

  // An alert of a message up to the one he has read is over. The ids are numbers, longer ones the newer.
  static func over(_ message: String?, read: String) -> Bool {
    guard let message = message.flatMap({ UInt64($0) }), let read = UInt64(read) else { return false }
    return message <= read
  }
}
