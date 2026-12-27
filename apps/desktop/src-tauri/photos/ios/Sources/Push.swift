// Where Apple reaches this device, for alerts that come while Vocorum sleeps. The app asks Apple for the
// address at each start, as Apple advises, and the hub is told it with the key alerts are locked to
// (events.rs tell_address). The alerts themselves are opened by the extension (alerts/ios/Service.swift). A red number with
// nothing to show wakes the app itself, also one that iOS had ended: then no page and no connection are made (crates/tao
// waits until the app comes to the front), and what is below here does it alone.
//
// Only an app built with that extension does any of this: its Info.plist names the Keychain group the two
// share (Kept.swift). Any other app answers "not built", and asks Apple nothing.

import UIKit

struct AlertAddress: Encodable {
  let token: String
  let service: String
  let p256dh: String
  let auth: String
}

final class Push {
  static let shared = Push()

  private var token: String?
  private var waiting: ((String?) -> Void)?
  private var ready = false

  // Which of Apple's two services knows the address: the sandbox for an app signed for development, which
  // its signing profile says. An app from TestFlight or the App Store carries no profile.
  private static let service: String = {
    #if targetEnvironment(simulator)
    return "sandbox"
    #else
    guard let file = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
      let data = try? Data(contentsOf: file), let text = String(data: data, encoding: .isoLatin1),
      let key = text.range(of: "<key>aps-environment</key>")
    else { return "production" }
    return text[key.upperBound...].prefix(60).contains("<string>development</string>") ? "sandbox" : "production"
    #endif
  }()

  // The address and keys, or nil when Apple gives none. The first address of a device can take a minute, and
  // without a network Apple says nothing until there is one: the answer waits as long, for the newest asker.
  func address(_ kept: Kept, done: @escaping (AlertAddress?) -> Void) {
    DispatchQueue.main.async {
      self.ask { token in
        guard let token = token, let keys = kept.keys() ?? kept.makeKeys() else { return done(nil) }
        done(AlertAddress(token: token, service: Self.service, p256dh: Self.plain(keys.key.publicKey.x963Representation), auth: Self.plain(keys.secret)))
      }
    }
  }

  // As the app starts, whoever starts it.
  func start() {
    guard Kept() != nil else { return }
    NotificationCenter.default.addObserver(forName: UIApplication.didFinishLaunchingNotification, object: nil, queue: nil) { _ in
      _ = self.hear()
      // Without a page yet, a tap on an alert may be what brings the app to the front.
      AlertTaps.shared.install()
      #if targetEnvironment(simulator)
      // For tests (tests/apps-e2e/ios-alerts.ts): no push that shows nothing reaches an app there, so it comes with the start.
      if let text = ProcessInfo.processInfo.environment["VOCORUM_E2E_PUSH"], let push = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] {
        UIApplication.shared.delegate?.application?(UIApplication.shared, didReceiveRemoteNotification: push) { _ in NSLog("[vocorum] the push was seen to") }
      }
      #endif
    }
  }

  func stop(_ kept: Kept) {
    DispatchQueue.main.async {
      UIApplication.shared.unregisterForRemoteNotifications()
      self.answer(nil)
      kept.forget()
      Icon.clear()
    }
  }

  private func ask(_ done: @escaping (String?) -> Void) {
    if let token = token { return done(token) }
    waiting?(nil)
    waiting = done
    guard hear() else { return answer(nil) }
    UIApplication.shared.registerForRemoteNotifications()
  }

  private func answer(_ token: String?) {
    self.token = token
    let asked = waiting
    waiting = nil
    asked?(token)
  }

  // Apple gives the address to the app delegate only, and that is the window library's own object, which
  // does not take it: it is given the three methods here.
  private func hear() -> Bool {
    if ready { return true }
    guard let delegate = UIApplication.shared.delegate, let kind = object_getClass(delegate) else { return false }
    let got: @convention(block) (AnyObject, UIApplication, Data) -> Void = { _, _, token in
      self.answer(token.map { String(format: "%02x", $0) }.joined())
    }
    let failed: @convention(block) (AnyObject, UIApplication, NSError) -> Void = { _, _, error in
      NSLog("[vocorum] Apple gives no address for alerts: \(error.domain) \(error.code)")
      self.answer(nil)
    }
    let woken: @convention(block) (AnyObject, UIApplication, NSDictionary, @escaping (UInt) -> Void) -> Void = { _, _, info, done in
      let answer = { DispatchQueue.main.async { done(UIBackgroundFetchResult.newData.rawValue) } }
      guard let text = info["w"] as? String, let message = Data(base64Encoded: text) else { return answer() }
      Icon.came(message, done: answer)
    }
    ready =
      class_addMethod(kind, #selector(UIApplicationDelegate.application(_:didRegisterForRemoteNotificationsWithDeviceToken:)), imp_implementationWithBlock(got), "v@:@@")
      && class_addMethod(kind, #selector(UIApplicationDelegate.application(_:didFailToRegisterForRemoteNotificationsWithError:)), imp_implementationWithBlock(failed), "v@:@@")
      && class_addMethod(kind, #selector(UIApplicationDelegate.application(_:didReceiveRemoteNotification:fetchCompletionHandler:)), imp_implementationWithBlock(woken), "v@:@@@?")
    // UIKit asks a delegate what it takes as it is set.
    if ready { UIApplication.shared.delegate = delegate }
    return ready
  }

  // base64url without padding, as browsers give their keys.
  private static func plain(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}
