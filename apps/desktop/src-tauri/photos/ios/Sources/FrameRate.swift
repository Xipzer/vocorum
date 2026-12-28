import WebKit

// WebKit holds what the page draws itself (a swipe that follows the finger, scroll-driven effects)
// to 60 frames a second on a 120 Hz screen; only its own scrolling and CSS animations run faster.
// The switch for that is not public, so it is flipped through WebKit's list of features, by name.
// If a WebKit no longer has it, nothing happens and the page stays at 60.
//
// What happened is written on the page as data-full-rate ("off" when the limit is off, else why not),
// so a device's own log can say whether the switch took.
enum FrameRate {
  static let feature = "PreferPageRenderingUpdatesNear60FPSEnabled"

  // WebKit reads the preference when a page's settings are made, so it has to be set before the web view
  // exists. The plugin starts before Tauri makes its web view: from then on, every web view
  // configuration hands out preferences with the limit already off (WebKit and Tauri both read them
  // while making the view).
  static var hooked = false
  static var reads = 0
  static func beforeWebViews() {
    Signs.tell = signs
    guard !hooked, let method = class_getInstanceMethod(WKWebViewConfiguration.self, #selector(getter: WKWebViewConfiguration.preferences)) else { return }
    hooked = true
    typealias Getter = @convention(c) (AnyObject, Selector) -> Unmanaged<WKPreferences>
    let original = unsafeBitCast(method_getImplementation(method), to: Getter.self)
    let selector = #selector(getter: WKWebViewConfiguration.preferences)
    let replacement: @convention(block) (AnyObject) -> Unmanaged<WKPreferences> = { configuration in
      let preferences = original(configuration, selector)
      reads += 1
      _ = set(preferences.takeUnretainedValue())
      return preferences
    }
    method_setImplementation(method, imp_implementationWithBlock(replacement))
  }

  // Turns the limit off on one set of preferences; says "off" or why not.
  static func set(_ preferences: WKPreferences) -> String {
    let list = NSSelectorFromString("_features")
    let set = NSSelectorFromString("_setEnabled:forFeature:")
    let get = NSSelectorFromString("_isEnabledForFeature:")
    guard (WKPreferences.self as AnyObject).responds(to: list) else { return "no feature list" }
    guard preferences.responds(to: set), preferences.responds(to: get) else { return "no setter" }
    guard let features = (WKPreferences.self as AnyObject).perform(list)?.takeUnretainedValue() as? [NSObject] else { return "feature list unreadable" }
    guard let near60 = features.first(where: { ($0.value(forKey: "key") as? String) == feature }) else { return "no such feature" }
    typealias Setter = @convention(c) (AnyObject, Selector, Bool, AnyObject) -> Void
    typealias Getter = @convention(c) (AnyObject, Selector, AnyObject) -> Bool
    let read = unsafeBitCast(preferences.method(for: get), to: Getter.self)
    if read(preferences, get, near60) {
      unsafeBitCast(preferences.method(for: set), to: Setter.self)(preferences, set, false, near60)
    }
    return read(preferences, get, near60) ? "still near 60" : "off"
  }

  @discardableResult
  static func allowFull(_ webview: WKWebView) -> String {
    let state = set(webview.configuration.preferences)
    // Low Power Mode holds iOS at 60 Hz whatever the page asks, so it is said too.
    let power = ProcessInfo.processInfo.isLowPowerModeEnabled ? "; Low Power Mode on" : "; Low Power Mode off"
    return state + "; preferences read \(reads) times before the page" + power
  }

  // Each page load is told what happened (the page is often loaded before the plugin runs, and loads again).
  static func report(_ webview: WKWebView, _ result: String) { write(webview, "fullRate", result) }

  // A small sign was slowed (Signs.swift): data-slow-signs says it once. Where a sign runs and nothing says it, this WebKit
  // gave the app none to slow.
  private static func signs(_ layer: CALayer) {
    // The layer comes into the window after its animation.
    DispatchQueue.main.async {
      guard Signs.tell != nil, let webview = sequence(first: layer, next: \.superlayer).lazy.compactMap({ $0.delegate as? WKWebView }).first else { return }
      Signs.tell = nil
      write(webview, "slowSigns", "on")
    }
  }

  private static func write(_ webview: WKWebView, _ name: String, _ value: String) {
    let script = "document.documentElement.dataset.\(name) = \(String(reflecting: value))"
    webview.configuration.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    webview.evaluateJavaScript(script, completionHandler: nil)
  }
}
