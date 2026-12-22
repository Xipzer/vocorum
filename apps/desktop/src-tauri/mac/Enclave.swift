// Keys in the Mac's Secure Enclave, for approval.rs and vault.rs. Our Mac app has no Apple team, and without one
// the keychain takes no key that asks for the person (-34018, tried 22 Dec 2026). CryptoKit gives such a key as
// a sealed piece instead, which only this Mac's Enclave can use, and only after Touch ID or the password. The
// app keeps that piece in its own folder. Another program of his can copy it and ask for his finger too: the
// piece says whose Mac it is, not whose app.
//
// Compiled by build.rs. Every function answers a code: 0 done, 1 not now (refused, cancelled, nobody could be
// asked), 2 this piece is of no use here any more.

import CryptoKit
import Foundation
import LocalAuthentication

private let done: Int32 = 0, refused: Int32 = 1, gone: Int32 = 2

private func give(_ data: Data, _ out: UnsafeMutablePointer<UInt8>, _ room: Int, _ count: UnsafeMutablePointer<Int>) -> Int32 {
  guard data.count <= room else { return refused }
  data.copyBytes(to: out, count: data.count)
  count.pointee = data.count
  return done
}

// Used, and made, only while the Mac is unlocked (on a locked one it is "not now"). `quiet`: a test's key, which a
// locked Mac makes too.
private func access(_ quiet: Bool) throws -> SecAccessControl {
  var error: Unmanaged<CFError>?
  // "User presence", not one finger or this set of fingers: a finger added later, or the password, opens it too.
  guard let made = SecAccessControlCreateWithFlags(nil, quiet ? kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly : kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], &error) else {
    throw error!.takeRetainedValue() as Error
  }
  return made
}

/// One use, one question: a context of its own, which is over afterwards. `quiet` (tests) never asks.
private func asking<T>(_ reason: UnsafePointer<CChar>, _ quiet: Bool, _ use: (LAContext) throws -> T) rethrows -> T {
  let context = LAContext()
  context.localizedReason = String(cString: reason)
  context.interactionNotAllowed = quiet
  defer { context.invalidate() }
  return try use(context)
}

/// A new key. `signs`: P-256 for signatures, else for sealing. Its piece, and its public point (65 bytes).
@_cdecl("vocorum_enclave_make")
public func make(_ signs: Bool, _ quiet: Bool, _ out: UnsafeMutablePointer<UInt8>, _ room: Int, _ count: UnsafeMutablePointer<Int>, _ point: UnsafeMutablePointer<UInt8>) -> Int32 {
  guard SecureEnclave.isAvailable, let access = try? access(quiet) else { return refused }
  let made: (piece: Data, point: Data)?
  if signs {
    made = (try? SecureEnclave.P256.Signing.PrivateKey(accessControl: access)).map { ($0.dataRepresentation, $0.publicKey.x963Representation) }
  } else {
    made = (try? SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: access)).map { ($0.dataRepresentation, $0.publicKey.x963Representation) }
  }
  guard let made = made, made.point.count == 65 else { return refused }
  made.point.copyBytes(to: point, count: 65)
  return give(made.piece, out, room, count)
}

/// ECDSA P-256 with SHA-256 over the message, DER.
@_cdecl("vocorum_enclave_sign")
public func sign(_ piece: UnsafePointer<UInt8>, _ length: Int, _ message: UnsafePointer<UInt8>, _ size: Int, _ reason: UnsafePointer<CChar>, _ quiet: Bool, _ out: UnsafeMutablePointer<UInt8>, _ room: Int, _ count: UnsafeMutablePointer<Int>) -> Int32 {
  asking(reason, quiet) { context in
    guard let key = try? SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: Data(bytes: piece, count: length), authenticationContext: context) else { return gone }
    guard let signature = try? key.signature(for: Data(bytes: message, count: size)) else { return refused }
    return give(signature.derRepresentation, out, room, count)
  }
}

private let label = Data("vocorum store key v1".utf8)

private func wrapping(_ secret: SharedSecret, _ from: Data, _ to: Data) -> SymmetricKey {
  secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: from + to, sharedInfo: label, outputByteCount: 32)
}

/// Seals 32 bytes to the key with this public point; no question. A fresh key's point (65), then ChaCha20-Poly1305.
@_cdecl("vocorum_enclave_seal")
public func seal(_ point: UnsafePointer<UInt8>, _ secret: UnsafePointer<UInt8>, _ out: UnsafeMutablePointer<UInt8>, _ room: Int, _ count: UnsafeMutablePointer<Int>) -> Int32 {
  let to = Data(bytes: point, count: 65), once = P256.KeyAgreement.PrivateKey(), from = once.publicKey.x963Representation
  let plain = UnsafeRawBufferPointer(start: secret, count: 32)
  guard let theirs = try? P256.KeyAgreement.PublicKey(x963Representation: to), let shared = try? once.sharedSecretFromKeyAgreement(with: theirs),
    let box = try? ChaChaPoly.seal(plain, using: wrapping(shared, from, to), authenticating: label) else { return refused }
  return give(from + box.combined, out, room, count)
}

/// Opens it: the Enclave asks the person once.
@_cdecl("vocorum_enclave_open")
public func open(_ piece: UnsafePointer<UInt8>, _ length: Int, _ sealed: UnsafePointer<UInt8>, _ size: Int, _ reason: UnsafePointer<CChar>, _ quiet: Bool, _ secret: UnsafeMutablePointer<UInt8>) -> Int32 {
  asking(reason, quiet) { context in
    let all = Data(bytes: sealed, count: size)
    guard let key = try? SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: Data(bytes: piece, count: length), authenticationContext: context),
      size > 65, let from = try? P256.KeyAgreement.PublicKey(x963Representation: all.prefix(65)), let box = try? ChaChaPoly.SealedBox(combined: all.dropFirst(65)) else { return gone }
    guard let shared = try? key.sharedSecretFromKeyAgreement(with: from) else { return refused }
    guard var plain = try? ChaChaPoly.open(box, using: wrapping(shared, all.prefix(65), key.publicKey.x963Representation), authenticating: label), plain.count == 32 else { return gone }
    plain.copyBytes(to: secret, count: 32)
    plain.resetBytes(in: 0..<plain.count)
    return done
  }
}
