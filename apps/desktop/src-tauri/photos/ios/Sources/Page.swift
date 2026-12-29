// What the app does natively for one hub's page: its web view with everything in this folder that holds to it. With
// one hub there is one. With more, each page has a window of its own (stage.rs) and its own of all this; the one he
// sees (`front`) alone moves with the keyboard, takes the status bar's tap and is the window's first responder.

import UIKit
import WebKit

final class Page {
  private(set) static var all: [Page] = []
  /// Told by the app's Rust side (vocorum_page_front), and only when there is more than one hub.
  private static weak var told: WKWebView?

  static func isFront(_ webview: WKWebView?) -> Bool {
    webview != nil && (told ?? all.first?.webview) === webview
  }

  /// The page he sees, and the view that holds all of it.
  static var seen: (webview: WKWebView, host: Host)? {
    guard let page = all.first(where: { isFront($0.webview) }), let webview = page.webview, let host = page.host else { return nil }
    return (webview, host)
  }

  private weak var webview: WKWebView?
  private let host: Host?
  private let keyboard: Keyboard
  private let moves: Moves
  private let statusTap: StatusTap
  private let resumed: Resumed
  private let noZoom: NoZoom
  private let feltWrong: FeltWrong

  init(_ webview: WKWebView, felt: @escaping () -> Void) {
    self.webview = webview
    let rate = FrameRate.allowFull(webview)
    NSLog("[vocorum] page drawing limit near 60 fps: \(rate)")
    FrameRate.report(webview, rate)
    // From iOS 26 on a scroll view is blurred and shaded under the clock. The page draws its own ground there and scrolls inside
    // itself, so nothing ever passes under it, and iOS made the blur anew for every picture in which the window moves. WebKit
    // keeps what the app says here apart from its own word (WKUIScrollEdgeEffect).
    if #available(iOS 26.0, *) { webview.scrollView.topEdgeEffect.isHidden = true }
    // First: what follows holds to the web view's superview, which is then the host's view.
    host = Host.adopt(webview)
    keyboard = Keyboard(webview: webview)
    moves = Moves(webview: webview)
    keyboard.moves = moves
    statusTap = StatusTap(webview: webview)
    resumed = Resumed(webview: webview)
    noZoom = NoZoom(webview: webview)
    feltWrong = FeltWrong(webview: webview, host: host, felt: felt)
    Page.all.append(self)
    statusTap.on = Page.isFront(webview)
  }

  /// `webview` is the page he sees now.
  static func show(_ webview: WKWebView) {
    Leaving.shared.ends("another page")
    told = webview
    for page in all {
      page.statusTap.on = page.webview === webview
      if page.webview === webview {
        // Where the keyboard stands may have changed while it was out.
        page.keyboard.returned()
        page.host?.ready()
      }
    }
  }

  /// He goes to another page. A box he was typing in would bring the keyboard up again by itself with this one; with a
  /// keyboard of keys nothing comes up, and he types on where he was.
  static func leaves(_ webview: WKWebView) {
    guard let page = all.first(where: { $0.webview === webview }), isFront(webview) else { return }
    if page.keyboard.up { webview.evaluateJavaScript("document.activeElement && document.activeElement.blur()", completionHandler: nil) }
    webview.endEditing(true)
  }

  /// The page is let go: nothing of it runs on.
  static func gone(_ webview: WKWebView) {
    guard let at = all.firstIndex(where: { $0.webview === webview }) else { return }
    let page = all.remove(at: at)
    Leaving.shared.ends("another page")
    if told === webview { told = nil }
    page.keyboard.end()
    page.moves.end()
    page.host?.end()
  }
}

@_cdecl("vocorum_page_front")
public func vocorumPageFront(_ webview: UnsafeRawPointer) {
  let webview = Unmanaged<WKWebView>.fromOpaque(webview).takeUnretainedValue()
  Page.show(webview)
  // What the app puts over a page (a picker, the scanner) stands in the window he sees.
  PhotosPlugin.shared?.manager.viewController = webview.window?.rootViewController
}

@_cdecl("vocorum_page_leaves")
public func vocorumPageLeaves(_ webview: UnsafeRawPointer) {
  Page.leaves(Unmanaged<WKWebView>.fromOpaque(webview).takeUnretainedValue())
}

@_cdecl("vocorum_page_gone")
public func vocorumPageGone(_ webview: UnsafeRawPointer) {
  Page.gone(Unmanaged<WKWebView>.fromOpaque(webview).takeUnretainedValue())
}
