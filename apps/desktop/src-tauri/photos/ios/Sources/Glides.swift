// What iOS itself did with each stroke over a list. The page's log (web/src/strokes.ts) sees where a list went and
// what the page did to it; only the scroll view knows how fast the hand was as it left, whether a glide began, and
// how long it ran. Each list of the page is a scroll view of WebKit's; its own pan recogniser is listened to, nothing
// is added to the view, and no stroke is held back or changed.
//
// After each stroke the page gets one window event:
//
//   vocorum:native-glide  detail { at, fine, s, c, ask, ms, sp, dy, tail, sets, up, down }
//     at         when it began, in the page's clock (Date.now())
//     fine       1 from a trackpad or a wheel, 0 from a finger
//     s          "end" (the hand left and the list came to rest), "next" (a new stroke came before that),
//                "cancel" (iOS took the stroke away from the list) or "gone" (after the hand left, WebKit took
//                this scroll view out of the window or let it scroll no more: its glide goes with it)
//     c, ask, ms the hand: its moves, the px it asked for, how long
//     sp         its speed as it left, px/ms. iOS lets a list glide about 480 times that far, in px
//     dy, tail   the glide: px and ms. No tail: none began
//     sets       how often the list's content size or insets were changed between the hand's leaving and rest
//     up, down   px left above and below as the hand left

import UIKit
import WebKit

final class Glides: NSObject {
  static let shared = Glides()
  private static var hooked = false

  private struct Stroke {
    weak var view: UIScrollView?
    weak var page: WKWebView?
    let start = CACurrentMediaTime(), at = Date().timeIntervalSince1970
    let fine: Bool
    var moves = 0
    var ask: CGFloat = 0, speed: CGFloat = 0, up: CGFloat = 0, down: CGFloat = 0, from: CGFloat = 0
    var lifted: CFTimeInterval?
    var glided = false
    var frames = 0, sets = 0, last: CGFloat = 0
    var watching: [NSKeyValueObservation] = []
  }
  private var stroke: Stroke?
  private var link: CADisplayLink?

  // WebKit makes and drops these views as lists come and go, so each is met as it enters the window.
  static func beforeWebViews() {
    let entered = #selector(UIView.didMoveToWindow)
    guard !hooked, let list = NSClassFromString("WKChildScrollView"), let method = class_getInstanceMethod(list, entered) else { return }
    hooked = true
    typealias Entered = @convention(c) (AnyObject, Selector) -> Void
    let original = unsafeBitCast(method_getImplementation(method), to: Entered.self)
    let replacement: @convention(block) (AnyObject) -> Void = { view in
      original(view, entered)
      // The same target and action a second time is one.
      if let list = view as? UIScrollView, list.window != nil { list.panGestureRecognizer.addTarget(shared, action: #selector(pan(_:))) }
    }
    let made = imp_implementationWithBlock(replacement)
    if !class_addMethod(list, entered, made, method_getTypeEncoding(method)) { method_setImplementation(method, made) }
  }

  @objc private func pan(_ pan: UIPanGestureRecognizer) {
    guard let view = pan.view as? UIScrollView else { return }
    switch pan.state {
    case .began:
      if stroke?.lifted != nil { finish("next") }
      stroke = Stroke(view: view, page: sequence(first: view as UIView, next: \.superview).lazy.compactMap { $0 as? WKWebView }.first, fine: pan.numberOfTouches == 0)
    case .changed:
      stroke?.moves += 1
    case .ended, .cancelled, .failed:
      guard stroke?.view === view else { return }
      let top = view.contentOffset.y
      stroke?.ask = -pan.translation(in: view).y
      stroke?.speed = -pan.velocity(in: view).y / 1000
      stroke?.up = top
      stroke?.down = view.contentSize.height - view.bounds.height - top
      stroke?.from = top
      stroke?.lifted = CACurrentMediaTime()
      if pan.state != .ended { return finish("cancel") }
      let changed = { [weak self] (other: Bool) in if other { self?.stroke?.sets += 1 } }
      stroke?.watching = [
        view.observe(\.contentSize, options: [.old, .new]) { _, now in changed(now.oldValue != now.newValue) },
        view.observe(\.contentInset, options: [.old, .new]) { _, now in changed(now.oldValue != now.newValue) },
      ]
      stroke?.last = top
      let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
      link.add(to: .main, forMode: .common)
      self.link?.invalidate()
      self.link = link
    default: break
    }
  }

  @objc private func frame(_ link: CADisplayLink) {
    guard let view = stroke?.view, view.window != nil, view.isScrollEnabled else { return finish("gone") }
    stroke?.last = view.contentOffset.y
    stroke?.frames += 1
    if view.isDecelerating { stroke?.glided = true } else if stroke?.glided == true || stroke?.frames ?? 0 > 2 { finish("end") }
  }

  private func finish(_ how: String) {
    link?.invalidate()
    link = nil
    guard let s = stroke, let lifted = s.lifted else { return }
    stroke = nil
    let ms = { (from: CFTimeInterval, to: CFTimeInterval) in Int(((to - from) * 1000).rounded()) }
    let px = { (n: CGFloat) in Int(n.isFinite ? n.rounded() : 0) }
    var said: [String: Any] = ["at": Int(s.at * 1000), "fine": s.fine ? 1 : 0, "s": how, "c": s.moves, "ask": px(s.ask), "ms": ms(s.start, lifted), "sp": s.speed.isFinite ? Double((s.speed * 1000).rounded() / 1000) : 0, "dy": px(s.last - s.from), "sets": s.sets, "up": px(s.up), "down": px(s.down)]
    if s.glided { said["tail"] = ms(lifted, CACurrentMediaTime()) }
    guard let json = try? JSONSerialization.data(withJSONObject: said), let text = String(data: json, encoding: .utf8) else { return }
    s.page?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('vocorum:native-glide', { detail: \(text) }))", completionHandler: nil)
  }
}
