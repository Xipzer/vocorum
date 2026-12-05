import WebKit

// WebKit holds what the page draws itself (a swipe that follows the finger, scroll-driven effects)
// to 60 frames a second on a 120 Hz screen; only its own scrolling and CSS animations run faster.
// The switch for that is not public, so it is flipped through WebKit's list of features, by name.
// If a WebKit no longer has it, nothing happens and the page stays at 60.
enum FrameRate {
  static let feature = "PreferPageRenderingUpdatesNear60FPSEnabled"

  @discardableResult
  static func allowFull(_ webview: WKWebView) -> Bool {
    let list = NSSelectorFromString("_features")
    let set = NSSelectorFromString("_setEnabled:forFeature:")
    let preferences = webview.configuration.preferences
    guard (WKPreferences.self as AnyObject).responds(to: list), preferences.responds(to: set),
          let features = (WKPreferences.self as AnyObject).perform(list)?.takeUnretainedValue() as? [NSObject],
          let near60 = features.first(where: { ($0.value(forKey: "key") as? String) == feature })
    else { return false }
    typealias Setter = @convention(c) (AnyObject, Selector, Bool, AnyObject) -> Void
    unsafeBitCast(preferences.method(for: set), to: Setter.self)(preferences, set, false, near60)
    return true
  }
}
