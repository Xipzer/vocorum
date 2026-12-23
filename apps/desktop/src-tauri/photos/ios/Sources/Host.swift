// The web view's own view controller, the one place in the app's responder chain that the app owns.
//
// A shake and a hardware keyboard's key commands reach an app only through the responder chain, from
// the first responder up. Everything in that chain was someone else's: WebKit's views (the first
// responder while the page has focus) and the window library's (tao's) view, view controller and
// window, none of which offers a hook. So the web view is moved, once, into the view of this child of
// tao's view controller, which fills tao's view edge to edge: the chain is then WebKit's views, this
// view, this controller, tao's view and the rest, and a motion or key event that nothing below handles
// comes here on its way up.
//
// It never becomes the first responder itself: the page's focused box keeps it, so the keyboard never
// drops for a shake or a key. Two things lost a shake or a key before the first tap on the page (seen
// in the Simulator, 12 Dec): UIKit hands them to the key window's first responder, and tao's window was
// not the key window until a touch made it so (tao makes it key before its scene is connected). So
// whenever a page has loaded and whenever the app becomes active, the app's window is made key when its
// scene has no key window, and the web view is made the first responder (it passes that to WebKit's
// view, as a tap on the page would; a no-op when WebKit's view already is). That shows no keyboard: only
// a focused field does.

import UIKit
import WebKit

final class Host: UIViewController {
  /// A shake (UIKit's own .motionShake, the one Simulator > Device > Shake makes).
  var shaken: (() -> Void)?
  private var keys: [(command: UIKeyCommand, run: () -> Void)] = []
  private var loaded: NSKeyValueObservation?
  private weak var webview: WKWebView?

  /// Puts the web view in this controller's view; nil when the web view has no view controller above it.
  static func adopt(_ webview: WKWebView) -> Host? {
    guard let parent = webview.superview, let owner = Host.controller(of: parent) else { return nil }
    let host = Host()
    owner.addChild(host)
    let view = host.view!
    view.frame = parent.bounds
    view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.backgroundColor = .clear
    parent.insertSubview(view, aboveSubview: webview)
    view.addSubview(webview)
    host.didMove(toParent: owner)
    host.webview = webview
    host.loaded = webview.observe(\.isLoading, options: [.initial, .new]) { [weak host] webview, _ in
      guard !webview.isLoading else { return }
      DispatchQueue.main.async { host?.ready() }
    }
    NotificationCenter.default.addObserver(host, selector: #selector(ready), name: UIApplication.didBecomeActiveNotification, object: nil)
    return host
  }

  @objc func ready() {
    guard !Lock.shared.covers, Page.isFront(webview), let webview = webview, let window = webview.window, presentedViewController == nil, parent?.presentedViewController == nil else { return }
    if let scene = window.windowScene, scene.keyWindow == nil { window.makeKey() }
    webview.becomeFirstResponder()
  }

  /// Its page is let go.
  func end() {
    loaded = nil
    NotificationCenter.default.removeObserver(self)
    willMove(toParent: nil)
    view.removeFromSuperview()
    removeFromParent()
  }

  private static func controller(of view: UIView) -> UIViewController? {
    var next = view.next
    while let responder = next {
      if let controller = responder as? UIViewController { return controller }
      next = responder.next
    }
    return nil
  }

  /// A key command on a hardware keyboard, e.g. ("y", [.command, .shift]); shown in iPadOS's list of shortcuts as `title`.
  func key(_ input: String, _ modifiers: UIKeyModifierFlags, title: String, run: @escaping () -> Void) {
    let command = UIKeyCommand(title: title, action: #selector(pressed(_:)), input: input, modifierFlags: modifiers)
    // Before the page and the text system (iOS 15+), so a focused box does not take the key first.
    command.wantsPriorityOverSystemBehavior = true
    keys.append((command, run))
  }

  override var keyCommands: [UIKeyCommand]? { keys.map(\.command) }

  @objc private func pressed(_ command: UIKeyCommand) {
    keys.first { $0.command.input == command.input && $0.command.modifierFlags == command.modifierFlags }?.run()
  }

  // The shake goes on up the chain after the mark: iOS's own shake to undo (the "Undo Typing" question
  // after typing in the box) lies beyond, with UIApplication, and stays as it is in every other app.
  override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
    if motion == .motionShake { shaken?() }
    super.motionEnded(motion, with: event)
  }
}
