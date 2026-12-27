// What the app and its alert extension (alerts/ios) share, in one Keychain group on this device only: the key pair and
// secret the hub locks alerts for, and the ids of alerts already shown. The private key never leaves the
// device: not in a backup, not to iCloud. Readable after the first unlock since a restart, because alerts
// come to a locked phone. No App Group is used, which would need an identifier in the Apple account.

import CryptoKit
import Foundation
import Security

struct Kept {
  let group: String
  private let service = "dev.xipz.vocorum.alerts"

  // The group's full name starts with the team id, which only the signed app knows: Info.plist carries it
  // (VocorumAlertGroup = $(AppIdentifierPrefix)dev.xipz.vocorum.alerts).
  init?(bundle: Bundle = .main) {
    guard let name = bundle.object(forInfoDictionaryKey: "VocorumAlertGroup") as? String, !name.isEmpty else { return nil }
    group = name
  }

  private func query(_ account: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
      kSecAttrAccount as String: account, kSecAttrAccessGroup as String: group,
      kSecUseDataProtectionKeychain as String: true,
    ]
  }

  private func read(_ account: String) -> Data? {
    var q = query(account), out: CFTypeRef?
    q[kSecReturnData as String] = true
    return SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
  }

  @discardableResult
  private func write(_ account: String, _ data: Data) -> Bool {
    let new: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
    let status = SecItemUpdate(query(account) as CFDictionary, new as CFDictionary)
    if status == errSecItemNotFound { return SecItemAdd(query(account).merging(new) { $1 } as CFDictionary, nil) == errSecSuccess }
    return status == errSecSuccess
  }

  // The key pair and secret, 32 + 16 bytes in one item, so there is never one without the other.
  func keys() -> (key: P256.KeyAgreement.PrivateKey, secret: Data)? {
    guard let both = read("device"), both.count == 48, let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: both.prefix(32)) else { return nil }
    return (key, Data(both.suffix(16)))
  }

  // Made by the app only, never by the extension: the hub must be told the new public half.
  func makeKeys() -> (key: P256.KeyAgreement.PrivateKey, secret: Data)? {
    let key = P256.KeyAgreement.PrivateKey(), secret = SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) }
    return write("device", key.rawRepresentation + secret) ? (key, secret) : nil
  }

  // Alerts turned off on this device, or the hub forgotten.
  func forget() {
    for account in ["device", "shown", "number"] { SecItemDelete(query(account) as CFDictionary) }
  }

  // The red number, as it was set last (Number.swift).
  func number() -> Number { read("number").flatMap { try? JSONDecoder().decode(Number.self, from: $0) } ?? Number() }

  func keep(_ number: Number) {
    if let data = try? JSONEncoder().encode(number) { write("number", data) }
  }

  // When the numbers from Apple were set, once: the hub is told now.
  func numberTimes() -> [[Int]] {
    var number = self.number()
    let times = number.times
    if !times.isEmpty {
      number.times = []
      keep(number)
    }
    return times
  }

  // Ids of alerts already shown, newest last. The app tells the hub, which stops owing them. One of another hub than his own has
  // that hub before it, and a space (photos.rs shown_as).
  static let most = 200
  func shown() -> [String] { read("shown").flatMap { try? JSONDecoder().decode([String].self, from: $0) } ?? [] }

  // True when this id had not been shown before.
  func markShown(_ id: String) -> Bool {
    let ids = shown()
    if ids.contains(id) { return false }
    if let data = try? JSONEncoder().encode(Self.latest(ids + [id])) { write("shown", data) }
    return true
  }

  // The last ones. The hub with the most gives way, by its oldest: many alerts of one take no more than its share.
  static func latest(_ ids: [String]) -> [String] {
    var ids = ids
    let hub = { (id: String) -> Substring in id.firstIndex(of: " ").map { id[..<$0] } ?? "" }
    while ids.count > most {
      let counts = Dictionary(grouping: ids, by: hub).mapValues(\.count)
      let top = counts.values.max()
      guard let oldest = ids.firstIndex(where: { counts[hub($0)] == top }) else { break }
      ids.remove(at: oldest)
    }
    return ids
  }
}
