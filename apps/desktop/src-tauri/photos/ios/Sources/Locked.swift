// Undoes the lock the hub puts on an alert's words (src/push.ts encryptPayload: RFC 8291, aes128gcm), so
// Apple carries only bytes it cannot read. Apple's CryptoKit does all of the cryptography. No network, no
// storage and no logging here; anything that is not exactly right is nil, and "New message" stays.

import CryptoKit
import Foundation

// What the hub locks up for one device, as one JSON object.
struct AlertWords: Decodable, Equatable {
  let v: Int
  let alert_id: String
  let kind: String
  let tag: String?
  let title: String
  let body: String
  let channel_id: String?
  let message_id: String?
  let url: String?
  let badge: Int?
  let order: Int?
  let sound: String?

  // Where a tap goes: its chat, or the page it names where it is about none ("/#/x/usage" is "x:usage", place.rs).
  var place: String? {
    if let chat = channel_id, !chat.isEmpty { return chat }
    guard let url = url, url.hasPrefix("/#/x/") else { return nil }
    return "x:" + url.dropFirst(5)
  }
}

enum Locked {
  static let version = 1
  // salt 16, record size 4, key length 1, the hub's one-time public key 65
  private static let head = 86
  private static let most = 4096

  static func open(_ message: Data, device: P256.KeyAgreement.PrivateKey, secret: Data) -> Data? {
    let bytes = Data(message)
    guard bytes.count > head + 17, bytes.count <= most, secret.count == 16, bytes[20] == 65 else { return nil }
    // One record holds the whole alert: a message that says its record ends sooner is not ours.
    let record = bytes[16..<20].reduce(0) { $0 << 8 | Int($1) }
    guard record >= bytes.count - head else { return nil }
    let salt = bytes[0..<16], hub = bytes[21..<head], sealed = bytes[head...]
    guard let hubKey = try? P256.KeyAgreement.PublicKey(x963Representation: hub),
      let shared = try? device.sharedSecretFromKeyAgreement(with: hubKey)
    else { return nil }
    let info = Data("WebPush: info\0".utf8) + device.publicKey.x963Representation + hub
    let ikm = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: secret, sharedInfo: info, outputByteCount: 32)
    let key = HKDF<SHA256>.deriveKey(inputKeyMaterial: ikm, salt: salt, info: Data("Content-Encoding: aes128gcm\0".utf8), outputByteCount: 16)
    let nonce = HKDF<SHA256>.deriveKey(inputKeyMaterial: ikm, salt: salt, info: Data("Content-Encoding: nonce\0".utf8), outputByteCount: 12)
    guard let once = try? AES.GCM.Nonce(data: nonce.withUnsafeBytes { Data($0) }),
      let box = try? AES.GCM.SealedBox(nonce: once, ciphertext: sealed.dropLast(16), tag: sealed.suffix(16)),
      let plain = try? AES.GCM.open(box, using: key)
    else { return nil }
    // The words end at the last byte that is not zero, which is 2 in a message's last record; zeros fill it up.
    guard let end = plain.lastIndex(where: { $0 != 0 }), plain[end] == 2 else { return nil }
    return Data(plain[..<end])
  }

  static func number(_ message: Data, device: P256.KeyAgreement.PrivateKey, secret: Data) -> NumberWords? {
    guard let plain = open(message, device: device, secret: secret), let words = try? JSONDecoder().decode(NumberWords.self, from: plain), words.v == version else { return nil }
    return words
  }

  static func words(_ message: Data, device: P256.KeyAgreement.PrivateKey, secret: Data) -> AlertWords? {
    guard let plain = open(message, device: device, secret: secret),
      let words = try? JSONDecoder().decode(AlertWords.self, from: plain),
      words.v == version, !words.alert_id.isEmpty
    else { return nil }
    return words
  }
}
