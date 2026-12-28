// A tap on the status bar scrolls to the top in iOS apps. iOS sends it to the one scroll view on
// screen with scrollsToTop set, which would be the web view's own; but the page scrolls inside
// itself, so that did nothing. This invisible scroll view takes the tap instead and tells the
// page (window event "vocorum:status-tap"), which scrolls the list that is open.

import UIKit
import WebKit

// It is as wide as the page: iOS looks for the scroll view under the finger, at any height. And it lies below the clock: under it,
// from iOS 26 on, each scroll view gets three backdrops with blurs, made anew for every picture in which the window moves.
//
// Keep the scroll view visible to UIKit's status-bar gesture, but never take a
// touch meant for the web view. A transparent background needs no alpha fade.
private final class StatusTarget: UIScrollView {
  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { false }

  // iOS asks at the tap. With something over the page (his photos, a share sheet, Safari's sign-in page) the tap is for that.
  override var scrollsToTop: Bool {
    get { super.scrollsToTop && window?.rootViewController?.presentedViewController == nil }
    set { super.scrollsToTop = newValue }
  }
}

final class StatusTap: NSObject, UIScrollViewDelegate {
  private weak var webview: WKWebView?
  private let catcher = StatusTarget(frame: CGRect(x: 0, y: 200, width: 1, height: 1))

  /// Only the page he sees: iOS passes the tap on to none when two views in sight want it.
  var on: Bool {
    get { catcher.scrollsToTop }
    set { catcher.scrollsToTop = newValue }
  }

  init(webview: WKWebView) {
    self.webview = webview
    super.init()
    guard let parent = webview.superview else { return }
    webview.scrollView.scrollsToTop = false
    catcher.scrollsToTop = true
    catcher.delegate = self
    catcher.backgroundColor = .clear
    catcher.accessibilityElementsHidden = true
    catcher.showsVerticalScrollIndicator = false
    catcher.contentInsetAdjustmentBehavior = .never
    catcher.frame.size.width = parent.bounds.width
    catcher.autoresizingMask = .flexibleWidth
    // A scroll view that can scroll up, or iOS skips it.
    catcher.contentSize = CGSize(width: 1, height: 3)
    catcher.contentOffset = CGPoint(x: 0, y: 1)
    parent.addSubview(catcher)
  }

  func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
    webview?.evaluateJavaScript("window.dispatchEvent(new Event('vocorum:status-tap'))", completionHandler: nil)
    return false
  }
}
