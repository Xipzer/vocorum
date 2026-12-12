// "Something felt wrong", marked natively (item 90): the page sends its last ten seconds of gesture
// records to the hub as one flagged batch when it hears the window event "vocorum:felt-wrong"
// (web/src/telemetry.ts), dispatched as "vocorum:resumed" is (Resumed.swift). A light tap says it was
// heard.
//
// On an iPad: a tap with exactly three fingers, recognised natively on the web view's superview. It
// neither cancels nor delays the page's own touches, so the page sees them as it always did.

import UIKit
import WebKit

final class FeltWrong: NSObject {
  private weak var webview: WKWebView?
  private let felt: () -> Void

  init(webview: WKWebView, felt: @escaping () -> Void) {
    self.webview = webview
    self.felt = felt
    super.init()
    if UIDevice.current.userInterfaceIdiom == .pad, let parent = webview.superview {
      let three = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
      three.numberOfTouchesRequired = 3
      three.numberOfTapsRequired = 1
      three.cancelsTouchesInView = false
      three.delaysTouchesBegan = false
      three.delaysTouchesEnded = false
      three.delegate = self
      parent.addGestureRecognizer(three)
    }
  }

  @objc private func tapped(_ recogniser: UITapGestureRecognizer) {
    if recogniser.state == .ended { mark() }
  }

  func mark() {
    webview?.evaluateJavaScript("window.dispatchEvent(new Event('vocorum:felt-wrong'))", completionHandler: nil)
    felt()
  }
}

extension FeltWrong: UIGestureRecognizerDelegate {
  // Beside the web view's own recognisers, never instead of them.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    true
  }
}
