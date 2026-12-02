// The keyboard on an iPhone or iPad: the web view ends at the keyboard's top and moves with the
// keyboard's own animation, so the page's innerHeight and 100dvh are the area that can be seen
// and WebKit never pans the page. Before each move the page is told the animation's duration and
// curve (--kb-duration, --kb-curve on <html>) and data-kb="open" or "closed", so the message box
// and the attach sheet can move in step and the page knows the app does the resizing.

import UIKit
import WebKit

final class Keyboard: NSObject {
  private weak var webview: WKWebView?

  init(webview: WKWebView) {
    self.webview = webview
    super.init()
    guard let parent = webview.superview else { return }
    webview.translatesAutoresizingMaskIntoConstraints = false
    let guide = parent.keyboardLayoutGuide
    // With the keyboard down the guide sits at the bottom of the screen, not above the home
    // indicator: the page draws to the edge as before (viewport-fit=cover).
    if #available(iOS 17.0, *) { guide.usesBottomSafeArea = false }
    NSLayoutConstraint.activate([
      webview.leadingAnchor.constraint(equalTo: parent.leadingAnchor),
      webview.trailingAnchor.constraint(equalTo: parent.trailingAnchor),
      webview.topAnchor.constraint(equalTo: parent.topAnchor),
      webview.bottomAnchor.constraint(equalTo: guide.topAnchor),
    ])
    // The web view's own scroll view must not inset or scroll for the keyboard: it no longer
    // lies under it.
    webview.scrollView.contentInsetAdjustmentBehavior = .never
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(change(_:)), name: UIResponder.keyboardWillShowNotification, object: nil)
    center.addObserver(self, selector: #selector(change(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)
    center.addObserver(self, selector: #selector(change(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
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
    let script = """
      (() => { const r = document.documentElement; \
      r.style.setProperty('--kb-duration', '\(Int((duration * 1000).rounded()))ms'); \
      r.style.setProperty('--kb-curve', '\(curve(raw))'); \
      r.dataset.kb = '\(open ? "open" : "closed")' })()
      """
    webview.evaluateJavaScript(script, completionHandler: nil)
    // The guide follows the keyboard; laying out inside the keyboard's own animation moves the
    // web view with it rather than after it.
    UIView.animate(withDuration: duration, delay: 0, options: UIView.AnimationOptions(rawValue: UInt(raw) << 16)) {
      webview.superview?.layoutIfNeeded()
    }
  }
}
