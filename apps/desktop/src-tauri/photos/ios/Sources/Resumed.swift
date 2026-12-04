// Tells the page when he comes back to the app after it was in the background: window event
// "vocorum:resumed" with detail { hiddenMs }. The page applies a new UI only then, never while he
// types. A pull of Control Centre or a call banner does not send the app to the background, so it
// does not count.

import UIKit
import WebKit

final class Resumed: NSObject {
  private weak var webview: WKWebView?
  private var since: CFTimeInterval?

  init(webview: WKWebView) {
    self.webview = webview
    super.init()
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(away), name: UIApplication.didEnterBackgroundNotification, object: nil)
    center.addObserver(self, selector: #selector(back), name: UIApplication.didBecomeActiveNotification, object: nil)
  }

  @objc private func away() {
    if since == nil { since = CACurrentMediaTime() }
  }

  @objc private func back() {
    guard let since = since else { return }
    self.since = nil
    let ms = Int(((CACurrentMediaTime() - since) * 1000).rounded())
    webview?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs: \(ms) } }))", completionHandler: nil)
  }
}
