// A tap on the status bar scrolls to the top in iOS apps. iOS sends it to the one scroll view on
// screen with scrollsToTop set, which would be the web view's own; but the page scrolls inside
// itself, so that did nothing. This invisible scroll view takes the tap instead and tells the
// page (window event "vocorum:status-tap"), which scrolls the list that is open.

import UIKit
import WebKit

final class StatusTap: NSObject, UIScrollViewDelegate {
  private weak var webview: WKWebView?
  private let catcher = UIScrollView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))

  init(webview: WKWebView) {
    self.webview = webview
    super.init()
    guard let parent = webview.superview else { return }
    webview.scrollView.scrollsToTop = false
    catcher.scrollsToTop = true
    catcher.delegate = self
    catcher.isUserInteractionEnabled = false
    catcher.alpha = 0.01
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
