// The keyboard on an iPhone or iPad: the web view ends at the keyboard's top and moves with the
// keyboard's own animation, so the page's innerHeight and 100dvh are the area that can be seen
// and WebKit never pans the page. Before each move the page is told the animation's duration and
// curve (--kb-duration, --kb-curve on <html>) and data-kb="open" or "closed", so the message box
// and the attach sheet can move in step and the page knows the app does the resizing.
//
// Overlay mode, chosen by the page with <meta name="vocorum-keyboard" content="overlay">: resizing a
// WKWebView inside the keyboard's animation cannot be smooth (WebKit lays the page out at the new
// size at once, so the box jumps ahead of the keyboard or lags behind it). In overlay mode the web
// view keeps the full screen and is not told of the keyboard at all (see `deafen`): the page gets
// --kb-height (the keyboard's final height on screen, 0 when down) with the duration and curve
// before the keyboard moves, so it can move its own layers in step on the GPU.
// The page hears of a move some milliseconds after the keyboard set off, so each announcement also
// says when it was made: data-kb-at on <html>, in the page's own Date.now() terms, written first.
// (An attribute, not a property: a new value on the root's style has the whole page styled again.)
// The keyboard does not always set off when it is announced (the first one after the app starts is
// announced, then comes up some frames later), so data-kb-moving follows on every move: the time,
// in the same terms, of the first screen frame on which the keyboard's top has moved, read from a
// view held to the keyboard's guide. A move that never shows (the frame did not change) writes none
// within a second.
//
// The keyboard's top corners are rounded, so the native views behind the web view show there. They
// take the page's own background (its theme-color, else the body's colour), read again before each
// keyboard move, so a theme change follows.

import UIKit
import WebKit
import os

final class Keyboard: NSObject {
  private weak var webview: WKWebView?
  /// Times the screen's frames while the keyboard moves (Moves.swift).
  var moves: Moves?
  private var resized: NSLayoutConstraint?
  private var full: NSLayoutConstraint?
  private var overlay = false
  private var sized: NSKeyValueObservation?
  private var loaded: NSKeyValueObservation?
  // Where the keyboard last said it would end, in screen coordinates (.null: no keyboard seen yet).
  private var keyboardEnd = CGRect.null
  private var keyboardHiding = true
  // Below this a keyboard is a hardware keyboard's bar, not a keyboard (the page's THRESHOLD too).
  static let threshold: CGFloat = 120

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
    // The web view's own scroll view must not inset or scroll for the keyboard: it no longer
    // lies under it.
    webview.scrollView.contentInsetAdjustmentBehavior = .never
    // WebKit is not told of the keyboard from the start (see `deafen`), not only once the page has
    // chosen overlay mode: the page's choice is read some time after it loads, and a keyboard that came
    // first was heard by WebKit and never taken back (Simulator, 12 Dec: the first keyboard of the run
    // left WebKit taking 498 points as covered for the rest of it).
    Keyboard.deafen(webview, true)
    // Made now, not at the first announcement: a view added during the keyboard's first move would
    // not move with it, and the first move is the one that starts late.
    makeProbe()
    paint(Keyboard.fallback)
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.follow(); self?.announce() }
    // The web view's size changes with rotation, split view and the resized/full switch: the page is
    // told each time (CALayer's bounds can be observed; UIView's cannot be relied on).
    // A page that loads (or loads again) after the last announcement starts with none of it: each
    // finished load is told again, or the page would wait for the next keyboard move or rotation.
    loaded = webview.observe(\.isLoading, options: [.new]) { [weak self] _, change in
      guard change.newValue == false else { return }
      DispatchQueue.main.async { self?.announce() }
    }
    sized = webview.layer.observe(\.bounds, options: [.old, .new]) { [weak self] _, change in
      guard change.oldValue?.size != change.newValue?.size else { return }
      DispatchQueue.main.async { self?.announce() }
    }
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(change(_:)), name: UIResponder.keyboardWillShowNotification, object: nil)
    center.addObserver(self, selector: #selector(change(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)
    center.addObserver(self, selector: #selector(change(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
    center.addObserver(self, selector: #selector(returned), name: UIApplication.willEnterForegroundNotification, object: nil)
    center.addObserver(self, selector: #selector(returned), name: UIApplication.didBecomeActiveNotification, object: nil)
  }

  /// A keyboard on the screen, not only the bar of one with keys.
  var up: Bool {
    guard let window = webview?.window, !keyboardHiding, !keyboardEnd.isNull else { return false }
    return window.convert(keyboardEnd, from: nil).intersection(window.bounds).height >= Keyboard.threshold
  }

  /// Its page is let go: the display link holds this object, and the run loop holds the link.
  func end() {
    watch?.invalidate()
    NotificationCenter.default.removeObserver(self)
  }

  // Back from another app (an iPad with a hardware keyboard, 6 Dec: the box, the chat header and the user
  // panel were gone after switching back from Discord): the web view is laid out again for the keyboard
  // as it is now, its scroll view is put back unscrolled in either mode (a scroll left from before
  // overlay mode, or WebKit's own in the other mode), and the page's choice of mode is read again.
  @objc func returned() {
    guard let webview = webview, let resized = resized, let full = full else { return }
    // The one to drop first, so the two never hold at once.
    (overlay ? resized : full).isActive = false
    (overlay ? full : resized).isActive = true
    webview.superview?.setNeedsLayout()
    webview.superview?.layoutIfNeeded()
    webview.scrollView.contentOffset = .zero
    follow()
    announce()
  }

  /// The page's one source for its size and the keyboard (feature "viewport"): the web view's bounds,
  /// the keyboard's height over it (0 when it is down or only a hardware keyboard's bar), how much of
  /// the bottom any keyboard or bar covers, and data-kb; then the event vocorum:viewport. Sent on every
  /// keyboard move, every change of the web view's size and every return to the front, so the page
  /// never measures or guesses any of these itself.
  private func announce(extra: String = "") {
    guard let webview = webview, let window = webview.window else { return }
    let size = webview.bounds.size
    let covered = keyboardHiding || keyboardEnd.isNull ? 0 : window.convert(keyboardEnd, from: nil).intersection(window.bounds).height
    let open = covered >= Keyboard.threshold
    let script = """
      (() => { const r = document.documentElement; \(extra)\
      r.style.setProperty('--app-width', '\(Int(size.width.rounded()))px'); \
      r.style.setProperty('--app-height', '\(Int(size.height.rounded()))px'); \
      r.style.setProperty('--kb-height', '\(open ? Int(covered.rounded()) : 0)px'); \
      r.style.setProperty('--kb-cover', '\(Int(covered.rounded()))px'); \
      r.dataset.kb = '\(open ? "open" : "closed")'; \
      window.dispatchEvent(new Event('vocorum:viewport')) })()
      """
    webview.evaluateJavaScript(script, completionHandler: nil)
  }

  // The default theme's ground, shown only until the page has been read: the app's Rust side holds
  // it (ground.rs, from index.html's theme-color at build time).
  static let fallback: UIColor = {
    let rgb = vocorumPhotosGround()
    return UIColor(red: CGFloat(rgb >> 16 & 0xff) / 255, green: CGFloat(rgb >> 8 & 0xff) / 255, blue: CGFloat(rgb & 0xff) / 255, alpha: 1)
  }()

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
    if let webview = webview { Keyboard.deafen(webview, on) }
    if on { webview?.scrollView.contentOffset = .zero }
  }

  // In overlay mode the page owns the keyboard (this class tells it, and it moves its own layers), so
  // WebKit must not act on the keyboard too. Told of it, WKWebView takes the keyboard's frame as
  // covering the bottom of its view, insets its scroll view by that much and, at every letter typed,
  // scrolls the view to bring the caret above it. With an iPad's hardware keyboard the bar and the
  // predictive row count as 220 points, the message box lies under that line, and WebKit scrolled the
  // view by 220 on each letter; the app put the scroll back at once (it held the scroll view still),
  // but the web process went on taking the view as scrolled by 220, so the two processes disagreed on
  // what is visible, and as WebKit redrew it dropped what it took to be off screen: what was drawn in
  // the list, the chat and the box went blank a little more with each letter (item 62, 11 Dec;
  // reproduced in the Simulator and gone with this). Not told of the keyboard, WebKit holds nothing
  // as covered and never scrolls for it; the scroll view stays at rest by itself.
  // UIKit's keyboard notifications are what tell it: the web view is taken off them when this class
  // starts, and put back on with the same selectors WebKit registers (WKWebViewIOS.mm,
  // -_registerForNotifications) if a page leaves overlay mode, so WebKit's own handling returns with
  // the resized web view. A page that never asks for overlay mode keeps a deaf WebKit: its web view
  // ends at the keyboard's top, so no keyboard ever covers it and WebKit has nothing to reveal or
  // inset for (and today every page of the app asks for overlay mode on load, and none leaves it).
  // A selector this WebKit lacks is left alone.
  static let webKitKeyboardObservers: [(NSNotification.Name, String)] = [
    (UIResponder.keyboardWillChangeFrameNotification, "_keyboardWillChangeFrame:"),
    (UIResponder.keyboardDidChangeFrameNotification, "_keyboardDidChangeFrame:"),
    (UIResponder.keyboardWillShowNotification, "_keyboardWillShow:"),
    (UIResponder.keyboardDidShowNotification, "_keyboardDidShow:"),
    (UIResponder.keyboardWillHideNotification, "_keyboardWillHide:"),
  ]

  static func deafen(_ webview: WKWebView, _ deaf: Bool) {
    let center = NotificationCenter.default
    for (name, selector) in webKitKeyboardObservers {
      let sel = NSSelectorFromString(selector)
      guard webview.responds(to: sel) else { continue }
      center.removeObserver(webview, name: name, object: nil)
      if !deaf { center.addObserver(webview, selector: sel, name: name, object: nil) }
    }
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

  // A 1-point view held to the keyboard's guide: its layer on screen is where the keyboard's top is.
  private var probe: UIView?
  private var watch: CADisplayLink?
  private var watchFrom: CFTimeInterval = 0
  private var watchStart: CGFloat = 0
  private var watchSeen = false

  private func keyboardTop() -> CGFloat? {
    guard let probe = probe else { return nil }
    return (probe.layer.presentation() ?? probe.layer).frame.minY
  }

  // Watches every screen frame from an announcement until the keyboard's top has moved (then
  // data-kb-moving) and, in a Simulator build, for 600 ms in all (then data-kb-trace).
  private func makeProbe() {
    guard probe == nil, let parent = webview?.superview else { return }
    do {
      let view = UIView()
      view.isUserInteractionEnabled = false
      view.backgroundColor = .clear
      view.translatesAutoresizingMaskIntoConstraints = false
      parent.addSubview(view)
      NSLayoutConstraint.activate([
        view.topAnchor.constraint(equalTo: parent.keyboardLayoutGuide.topAnchor),
        view.leadingAnchor.constraint(equalTo: parent.leadingAnchor),
        view.widthAnchor.constraint(equalToConstant: 1),
        view.heightAnchor.constraint(equalToConstant: 1),
      ])
      parent.layoutIfNeeded()
      probe = view
      watch = CADisplayLink(target: self, selector: #selector(frame(_:)))
      watch?.isPaused = true
      watch?.add(to: .main, forMode: .common)
    }
  }

  private func startWatch() {
    makeProbe()
    guard probe != nil else { return }
    watchFrom = CACurrentMediaTime()
    // Where the keyboard's top is on the first screen frame after the announcement: read there, not
    // here, where its layer may already stand at the end of the move.
    watchStart = .nan
    watchSeen = false
    #if targetEnvironment(simulator)
    trace = []
    lastTick = 0
    #endif
    watch?.isPaused = false
  }

  @objc private func frame(_ link: CADisplayLink) {
    let ms = Int(((CACurrentMediaTime() - watchFrom) * 1000).rounded())
    let y = keyboardTop() ?? 0
    if watchStart.isNaN { watchStart = y }
    if !watchSeen && abs(y - watchStart) >= 1 {
      watchSeen = true
      #if targetEnvironment(simulator)
      os_signpost(.event, log: Keyboard.poi, name: "keyboard", "moved")
      #endif
      let now = Int64((Date().timeIntervalSince1970 * 1000).rounded())
      webview?.evaluateJavaScript("document.documentElement.dataset.kbMoving = '\(now)'", completionHandler: nil)
    }
    #if targetEnvironment(simulator)
    // Only in a build for the Simulator, for measuring (max/scripts/ios-keyboard-record.sh in
    // Vocorum Max): the keyboard's top at each screen frame of the move, [[ms since announced, y], ...].
    // With the main thread's lateness: how long since the previous screen frame's callback (a frame the
    // main thread could not serve shows as about 33 ms or more).
    let gap = lastTick > 0 ? Int(((link.timestamp - lastTick) * 1000).rounded()) : 0
    lastTick = link.timestamp
    trace.append("[\(ms),\(Int(y.rounded())),\(gap)]")
    if ms > 600 {
      webview?.evaluateJavaScript("document.documentElement.dataset.kbTrace = '[\(trace.joined(separator: ","))]'", completionHandler: nil)
      link.isPaused = true
    }
    #else
    if watchSeen || ms > 1000 { link.isPaused = true }
    #endif
  }

  #if targetEnvironment(simulator)
  static let poi = OSLog(subsystem: "dev.xipz.vocorum", category: .pointsOfInterest)
  private var trace: [String] = []
  private var lastTick: CFTimeInterval = 0
  private var work: [String] = []
  #endif

  @objc private func change(_ note: Notification) {
    #if targetEnvironment(simulator)
    // How long each announcement keeps the main thread, by part, for measuring: data-kb-work.
    let t0 = CACurrentMediaTime()
    defer {
      let name = note.name == UIResponder.keyboardWillHideNotification ? "hide" : note.name == UIResponder.keyboardWillShowNotification ? "show" : "frame"
      os_signpost(.event, log: Keyboard.poi, name: "keyboard", "%{public}s", name)
      work.append("[\"\(name)\",\(Int(((CACurrentMediaTime() - t0) * 1000000).rounded()))]")
      if work.count > 40 { work.removeFirst(work.count - 40) }
      webview?.evaluateJavaScript("document.documentElement.dataset.kbWork = '[\(work.joined(separator: ","))]'", completionHandler: nil)
    }
    #endif
    let info = note.userInfo ?? [:]
    let duration = (info[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double) ?? 0.25
    let raw = (info[UIResponder.keyboardAnimationCurveUserInfoKey] as? Int) ?? 7
    keyboardEnd = (info[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect) ?? .null
    keyboardHiding = note.name == UIResponder.keyboardWillHideNotification
    // A page that does not show hears where the keyboard is when it shows again (`returned`).
    guard let webview = webview, webview.window != nil, Page.isFront(webview) else { return }
    if note.name == UIResponder.keyboardWillShowNotification { follow() }
    let at = Int64((Date().timeIntervalSince1970 * 1000).rounded())
    // The move's timing first, then the same announcement as every other change.
    announce(extra: "r.dataset.kbAt = '\(at)'; r.style.setProperty('--kb-duration', '\(Int((duration * 1000).rounded()))ms'); r.style.setProperty('--kb-curve', '\(curve(raw))'); ")
    startWatch()
    moves?.keyboardMoves(duration: duration) { [weak self] in self?.keyboardTop() }
    if overlay { return }
    // The guide follows the keyboard; laying out inside the keyboard's own animation moves the
    // web view with it rather than after it.
    UIView.animate(withDuration: duration, delay: 0, options: UIView.AnimationOptions(rawValue: UInt(raw) << 16)) {
      webview.superview?.layoutIfNeeded()
    }
  }
}

// Defined by the plugin's Rust side (photos/src/lib.rs), linked into the same app.
@_silgen_name("vocorum_photos_ground")
private func vocorumPhotosGround() -> UInt32
