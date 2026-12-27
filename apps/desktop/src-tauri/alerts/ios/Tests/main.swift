// Locked.swift against alerts the hub's own code locked (tests/locked-alerts.json, checked on the hub's side
// by tests/locked-alerts.test.ts), what the app makes of a red number (Number.swift) and which of the alerts shown it keeps
// (Kept.swift). On a Mac, in photos/ios/Sources:
// swiftc Locked.swift Number.swift Kept.swift ../../../alerts/ios/Tests/main.swift -o t && ./t <locked-alerts.json>

import CryptoKit
import Foundation

struct Case: Decodable { let name: String, device: String, secret: String, message: String, words: AlertWords?, number: NumberWords? }

func bytes(_ s: String) -> Data {
  var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
  while t.count % 4 != 0 { t += "=" }
  return Data(base64Encoded: t)!
}

var failed = 0
func check(_ name: String, _ ok: Bool) {
  print("\(ok ? "ok  " : "FAIL") \(name)")
  if !ok { failed += 1 }
}

let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
for c in cases {
  let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: bytes(c.device))
  check(c.name, Locked.words(bytes(c.message), device: key, secret: bytes(c.secret)) == c.words)
  check("\(c.name): its number", Locked.number(bytes(c.message), device: key, secret: bytes(c.secret)) == c.number)
}
check("one about no chat leads to its page", cases.compactMap { $0.words?.place } .last == "x:usage")
let c = cases[0], key = try P256.KeyAgreement.PrivateKey(rawRepresentation: bytes(c.device)), secret = bytes(c.secret), good = bytes(c.message)
check("a new device key does not open it", Locked.open(good, device: P256.KeyAgreement.PrivateKey(), secret: secret) == nil)
check("another secret does not open it", Locked.open(good, device: key, secret: Data(repeating: 7, count: 16)) == nil)
check("no single changed byte is let through", good.indices.filter { !(16..<20).contains($0) }.allSatisfy { i in
  var bad = good
  bad[i] ^= 1
  return Locked.open(bad, device: key, secret: secret) == nil
})
check("no shortened message is let through or crashes", (0..<good.count).allSatisfy { Locked.open(good.prefix($0), device: key, secret: secret) == nil })
check("a slice of a larger buffer is read the same", Locked.open((Data([1, 2, 3]) + good).dropFirst(3), device: key, secret: secret) != nil)
check("a message past Apple's size is refused", Locked.open(good + Data(count: 4096), device: key, secret: secret) == nil)

var n = Number()
let then = Date(timeIntervalSince1970: 1_766_784_000)
check("a number from Apple is taken, with when", n.came(3, order: 10, at: then) && n == Number(order: 10, own: 3, others: 0, times: [[10, 1_766_784_000_000]]))
check("an alert sets it, and a 0 in an alert leaves the icon as it is", n.inAlert == 3 && Number(order: 11, own: 0, others: 0).inAlert == nil && Number(order: 11, own: 0, others: 2).inAlert == 2)
check("the same or an older one is not", !n.came(5, order: 10, at: then) && !n.came(5, order: 9, at: then) && n.own == 3)
n.known(own: 1, others: 2, order: nil)
check("what the app knows holds, with the other hubs", n.all == 3 && n.order == 10)
n.known(own: 4, others: 2, order: 8)
check("the open line wins also with a lower order", n.order == 8 && n.came(1, order: 9, at: then) && n.all == 3)
n.known(own: nil, others: nil, order: nil)
check("what is not known yet leaves the number", n.all == 3)
for order in 11...130 { _ = n.came(0, order: order, at: then) }
check("the last hundred are kept to be told", n.times.count == 100 && n.times.last?.first == 130)
check("read up to it is over, a newer one or one with no message is not", Number.over("99", read: "100") && Number.over("100", read: "100") && !Number.over("1000", read: "999") && !Number.over(nil, read: "5") && !Number.over("", read: "5"))
let own = (0..<150).map { "\($0)" }, others = (0..<500).map { "00ff \($0)" }
check("many of another hub take no more than its share", Kept.latest(own + others) == own.suffix(100) + others.suffix(100) && Kept.latest(others + own) == others.suffix(100) + own.suffix(100))
check("one hub alone has all of it, and few of another stay", Kept.latest(others) == others.suffix(200) && Kept.latest(own.prefix(5) + others) == own.prefix(5) + others.suffix(195))
print(failed == 0 ? "locked alerts: passed" : "locked alerts: \(failed) FAILED")
exit(failed == 0 ? 0 : 1)
