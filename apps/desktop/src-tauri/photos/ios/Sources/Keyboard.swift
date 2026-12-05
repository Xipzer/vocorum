// The keyboard on an iPhone or iPad: the web view ends at the keyboard's top and moves with the
// keyboard's own animation, so the page's innerHeight and 100dvh are the area that can be seen
// and WebKit never pans the page. Before each move the page is told the animation's duration and
// curve (--kb-duration, --kb-curve on <html>) and data-kb="open" or "closed", so the message box
// and the attach sheet can move in step and the page knows the app does the resizing.
//
// Overlay mode, chosen by the page with <meta name="vocorum-keyboard" content="overlay">: resizing a
// WKWebView inside the keyboard's animation cannot be smooth (WebKit lays the page out at the new
// size at once, so the box jumps ahead of the keyboard or lags behind it). In overlay mode the web
// view keeps the full screen, the app holds its scroll view still (WebKit would pan it to the focused
// box), and the page gets --kb-height (the keyboard's final height on screen, 0 when down) with the
// duration and curve before the keyboard moves, so it can move its own layers in step on the GPU.
//
// The keyboard's top corners are rounded, so the native views behind the web view show there. They
// take the page's own background (its theme-color, else the body's colour), read again before each
// keyboard move, so a theme change follows.

import UIKit
import WebKit

final class Keyboard: NSObject {
  private weak var webview: WKWebView?
  private var resized: NSLayoutConstraint?
  private var full: NSLayoutConstraint?
  private var overlay = false
  private var still: NSKeyValueObservation?

  init(webview: WKWebView) {
    self.webview = webview
    super.init()
    guard let parent = webview.superview else { return }
    webview.translatesAutoresizingMaskIntoConstraints = false
    let guide = parent.keyboardLayoutGuide
    // With the keyboard down the guide sits at the bottom of the screen, not above the home
    // indicator: the page draws to the edge as before (viewport-fit=cover).
    if #available(iOS 17.0, *) { guide.usesBottomSafeArea = false }
    resized = webview.bottomAnchor.constraint(equalTo: guide.topAnchor)
    full = webview.bottomAnchor.constraint(equalTo: parent.bottomAnchor)
    NSLayoutConstraint.activate([
      webview.leadingAnchor.constraint(equalTo: parent.leadingAnchor),
      webview.trailingAnchor.constraint(equalTo: parent.trailingAnchor),
      webview.topAnchor.constraint(equalTo: parent.topAnchor),
      resized!,
    ])
    still = webview.scrollView.observe(\.contentOffset, options: [.new]) { [weak self] view, _ in
      guard let self = self, self.overlay, view.contentOffset != .zero else { return }
      view.contentOffset = .zero
    }
    // The web view's own scroll view must not inset or scroll for the keyboard: it no longer
    // lies under it.
    webview.scrollView.contentInsetAdjustmentBehavior = .never
    paint(Keyboard.fallback)
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.follow() }
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(change(_:)), name: UIResponder.keyboardWillShowNotification, object: nil)
    center.addObserver(self, selector: #selector(change(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)
    center.addObserver(self, selector: #selector(change(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
  }

  // The page's theme-color today (--bg-1), shown only until the page has been read.
  static let fallback = UIColor(red: 0x06 / 255, green: 0x06 / 255, blue: 0x08 / 255, alpha: 1)

  private func paint(_ colour: UIColor) {
    guard let webview = webview else { return }
    webview.backgroundColor = colour
    webview.scrollView.backgroundColor = colour
    webview.superview?.backgroundColor = colour
    webview.window?.backgroundColor = colour
  }

  private func follow() {
    let read = """
      [(document.querySelector('meta[name=theme-color]')||{}).content||getComputedStyle(document.body).backgroundColor, \
      (document.querySelector('meta[name=vocorum-keyboard]')||{}).content||'']
      """
    webview?.evaluateJavaScript(read) { [weak self] value, _ in
      guard let self = self, let pair = value as? [String], pair.count == 2 else { return }
      if let colour = Keyboard.colour(pair[0]) { self.paint(colour) }
      self.setOverlay(pair[1] == "overlay")
    }
  }

  private func setOverlay(_ on: Bool) {
    guard on != overlay, let resized = resized, let full = full else { return }
    overlay = on
    resized.isActive = !on
    full.isActive = on
    webview?.superview?.layoutIfNeeded()
    if on { webview?.scrollView.contentOffset = .zero }
  }

  // "#rrggbb", "#rgb" or "rgb(r, g, b[, a])"; nil for anything else or a see-through colour.
  static func colour(_ text: String) -> UIColor? {
    let t = text.trimmingCharacters(in: .whitespaces).lowercased()
    var parts: [Double] = []
    if t.hasPrefix("#") {
      var hex = String(t.dropFirst())
      if hex.count == 3 { hex = hex.map { "\($0)\($0)" }.joined() }
      guard hex.count == 6, let v = UInt32(hex, radix: 16) else { return nil }
      parts = [Double(v >> 16 & 0xff), Double(v >> 8 & 0xff), Double(v & 0xff)]
    } else if t.hasPrefix("rgb") {
      let inner = t.drop { $0 != "(" }.dropFirst().prefix { $0 != ")" }
      let nums = inner.split { ", /".contains($0) }.compactMap { Double($0) }
      guard nums.count >= 3 else { return nil }
      if nums.count > 3 && nums[3] < 1 { return nil }
      parts = Array(nums.prefix(3))
    } else { return nil }
    return UIColor(red: parts[0] / 255, green: parts[1] / 255, blue: parts[2] / 255, alpha: 1)
  }

  // UIKit's keyboard curve (7) has no public timing function; this is the cubic that matches it.
  private func curve(_ raw: Int) -> String {
    switch UIView.AnimationCurve(rawValue: raw) {
    case .easeIn: return "cubic-bezier(0.42, 0, 1, 1)"
    case .easeOut: return "cubic-bezier(0, 0, 0.58, 1)"
    case .linear: return "linear"
    case .easeInOut: return "cubic-bezier(0.42, 0, 0.58, 1)"
    default: return "cubic-bezier(0.38, 0.7, 0.125, 1)"
    }
  }

  @objc private func change(_ note: Notification) {
    guard let webview = webview, let window = webview.window else { return }
    let info = note.userInfo ?? [:]
    let duration = (info[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double) ?? 0.25
    let raw = (info[UIResponder.keyboardAnimationCurveUserInfoKey] as? Int) ?? 7
    let end = (info[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect) ?? .zero
    let onScreen = window.convert(end, from: nil).intersection(window.bounds)
    let open = note.name != UIResponder.keyboardWillHideNotification && onScreen.height > 80
    if note.name == UIResponder.keyboardWillShowNotification { follow() }
    let height = open ? Int(onScreen.height.rounded()) : 0
    let script = """
      (() => { const r = document.documentElement; \
      r.style.setProperty('--kb-duration', '\(Int((duration * 1000).rounded()))ms'); \
      r.style.setProperty('--kb-curve', '\(curve(raw))'); \
      r.style.setProperty('--kb-height', '\(height)px'); \
      r.dataset.kb = '\(open ? "open" : "closed")' })()
      """
    webview.evaluateJavaScript(script, completionHandler: nil)
    if overlay { return }
    // The guide follows the keyboard; laying out inside the keyboard's own animation moves the
    // web view with it rather than after it.
    UIView.animate(withDuration: duration, delay: 0, options: UIView.AnimationOptions(rawValue: UInt(raw) << 16)) {
      webview.superview?.layoutIfNeeded()
    }
  }
}
