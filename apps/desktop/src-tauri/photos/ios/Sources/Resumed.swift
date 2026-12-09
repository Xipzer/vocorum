// Tells the page when he comes back to the app after it was in the background: window event
// "vocorum:resumed" with detail { hiddenMs }. The page applies a new UI only then, never while he
// types. A pull of Control Centre or a call banner does not send the app to the background, so it
// does not count.
//
// It also says when the network path changes (Wi-Fi to mobile data and back, a VPN coming up):
// window event "vocorum:network". The page then has the app renew its connections to the hub
// (hub_fresh), because one kept from the old path can be dead with nothing to say so.

import Network
import UIKit
import WebKit

final class Resumed: NSObject {
  private weak var webview: WKWebView?
  private var since: CFTimeInterval?
  private let monitor = NWPathMonitor()
  private var lastPath: String?

  init(webview: WKWebView) {
    self.webview = webview
    super.init()
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(away), name: UIApplication.didEnterBackgroundNotification, object: nil)
    center.addObserver(self, selector: #selector(back), name: UIApplication.didBecomeActiveNotification, object: nil)
    monitor.pathUpdateHandler = { [weak self] path in
      // What the path is made of; the first one seen is only remembered.
      let kinds: [(NWInterface.InterfaceType, String)] = [(.wifi, "wifi"), (.cellular, "cellular"), (.wiredEthernet, "wired"), (.other, "other")]
      let now = "\(path.status == .satisfied ? "up" : "down") " + kinds.filter { path.usesInterfaceType($0.0) }.map { $0.1 }.joined(separator: ",")
      DispatchQueue.main.async {
        guard let self = self else { return }
        defer { self.lastPath = now }
        guard let before = self.lastPath, before != now else { return }
        self.webview?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('vocorum:network', { detail: { path: '\(now)' } }))", completionHandler: nil)
      }
    }
    monitor.start(queue: DispatchQueue(label: "dev.xipz.vocorum.network"))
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
