// WebKit asks the system for 80 to 120 pictures a second for every animation of the page, also for a sign of a few points that
// runs for as long as an agent works: on a 120 Hz screen the whole of it, otherwise at rest, is put together 120 times a second
// for that. A page cannot say a rate, but WebKit makes these animations in the app. As it gives a small endless one to a layer,
// that one is told a rate at which it looks the same.
//
// What ends (a slide, a fade) and what moves on anything larger, where so few pictures would be seen, keeps the rate WebKit asked
// for, and with it the screen while it runs. Only WebKit's own class of layer is met, by its name: a WebKit without it changes nothing.
// Nor does one that moves the page's animations by itself, as later ones do, and gives a layer none: `tell` hears of the first that
// was slowed, so that the page can say it (FrameRate.swift).

import QuartzCore

enum Signs {
  static let rate = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)
  /// The longest side of a sign, in points: dots, rings and a turning mark are under it, the V of a page that loads is over it.
  static let small: CGFloat = 32
  private static var met = false
  static var tell: ((CALayer) -> Void)?

  static func beforeWebViews() { meet(NSClassFromString("WKCompositingLayer")) }

  static func meet(_ kind: AnyClass?) {
    let add = #selector(CALayer.add(_:forKey:))
    guard !met, let kind = kind as? CALayer.Type, kind != CALayer.self, let method = class_getInstanceMethod(kind, add) else { return }
    met = true
    typealias Add = @convention(c) (AnyObject, Selector, CAAnimation, NSString?) -> Void
    let original = unsafeBitCast(method_getImplementation(method), to: Add.self)
    let replacement: @convention(block) (CALayer, CAAnimation, NSString?) -> Void = { layer, animation, key in
      let given = paced(animation, on: layer.bounds.size)
      original(layer, add, given, key)
      if given !== animation { tell?(layer) }
    }
    let made = imp_implementationWithBlock(replacement)
    if !class_addMethod(kind, add, made, method_getTypeEncoding(method)) { method_setImplementation(method, made) }
  }

  /// The one to add in its place: itself, or a copy with the rate, as WebKit may keep its own.
  static func paced(_ animation: CAAnimation, on size: CGSize) -> CAAnimation {
    let longest = max(size.width, size.height), isSmall = longest > 0 && longest <= small, all = parts(animation)
    guard !all.isEmpty, all.allSatisfy({ isEndless($0) && (isSmall || ($0 as? CAPropertyAnimation)?.keyPath == "opacity") }) else { return animation }
    return slowed(animation)
  }

  // WebKit wraps what moves in a group, sometimes in two. A group never ends, whatever is in it: only what it holds says so.
  private static func parts(_ animation: CAAnimation) -> [CAAnimation] {
    guard let group = animation as? CAAnimationGroup else { return [animation] }
    return (group.animations ?? []).flatMap(parts)
  }

  // Without an end is the largest number there is, of rounds or, for a place that is only held, of seconds.
  private static func isEndless(_ animation: CAAnimation) -> Bool {
    animation.repeatCount >= .greatestFiniteMagnitude || animation.duration >= .greatestFiniteMagnitude
  }

  // Each of a nest carries WebKit's rate, and the highest one asked for holds.
  private static func slowed(_ animation: CAAnimation) -> CAAnimation {
    guard let copy = animation.copy() as? CAAnimation else { return animation }
    copy.preferredFrameRateRange = rate
    if let group = copy as? CAAnimationGroup { group.animations = group.animations?.map(slowed) }
    return copy
  }
}
