// Locked.swift against alerts the hub's own code locked (tests/locked-alerts.json, checked on the hub's side
// by tests/locked-alerts.test.ts). On a Mac: swiftc Locked.swift Tests/main.swift -o t && ./t <locked-alerts.json>

import CryptoKit
import Foundation

struct Case: Decodable { let name: String, device: String, secret: String, message: String, words: AlertWords? }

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
print(failed == 0 ? "locked alerts: passed" : "locked alerts: \(failed) FAILED")
exit(failed == 0 ? 0 : 1)
