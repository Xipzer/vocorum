// Which of the page's animations are held to a slower rate (Signs.swift). On a Mac, in photos/ios/Sources:
// swiftc Signs.swift ../Tests/signs/main.swift -o t && ./t

import QuartzCore

var failed = 0
func check(_ name: String, _ ok: Bool) {
  print("\(ok ? "ok  " : "FAIL") \(name)")
  if !ok { failed += 1 }
}

// As WebKit makes them: each with its rate, a group with a length that never comes to its end, for ever as the largest number.
let asked = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120), forever = Float.greatestFiniteMagnitude
func one(_ path: String, rounds: Float) -> CAAnimation {
  let one = CAKeyframeAnimation(keyPath: path)
  (one.values, one.duration, one.repeatCount) = ([0, 1], 1.2, rounds)
  one.preferredFrameRateRange = asked
  return one
}
func group(_ all: [CAAnimation]) -> CAAnimation {
  let group = CAAnimationGroup()
  (group.animations, group.duration) = (all, .greatestFiniteMagnitude)
  group.preferredFrameRateRange = asked
  return group
}
func base() -> CAAnimation {
  let base = CABasicAnimation(keyPath: "transform")
  base.duration = .greatestFiniteMagnitude
  base.preferredFrameRateRange = asked
  return base
}
func rates(_ animation: CAAnimation) -> [Float] {
  [animation.preferredFrameRateRange.maximum] + ((animation as? CAAnimationGroup)?.animations ?? []).flatMap(rates)
}
let dot = CGSize(width: 5, height: 5), page = CGSize(width: 56, height: 56)

check("a dot's fade", rates(Signs.paced(one("opacity", rounds: forever), on: dot)) == [30])
check("a dot's way up, in its group", rates(Signs.paced(group([one("transform", rounds: forever)]), on: dot)) == [30, 30])
check("a group in a group", rates(Signs.paced(group([group([one("transform", rounds: forever)])]), on: dot)) == [30, 30, 30])
check("a place held under it", rates(Signs.paced(group([base()]), on: dot)) == [30, 30])
check("a fade of any size", rates(Signs.paced(one("opacity", rounds: forever), on: page)) == [30])
check("something larger that moves keeps its rate", rates(Signs.paced(group([one("transform", rounds: forever)]), on: page)) == [120, 120])
check("so does what has no size yet", rates(Signs.paced(group([one("transform", rounds: forever)]), on: .zero)) == [120, 120])
check("a fade that ends keeps its rate", rates(Signs.paced(one("opacity", rounds: 1), on: dot)) == [120])
check("a slide that ends does, though its group never does", rates(Signs.paced(group([one("transform", rounds: 1)]), on: dot)) == [120, 120])
check("one that ends beside an endless one", rates(Signs.paced(group([one("transform", rounds: forever), one("transform", rounds: 3)]), on: dot)) == [120, 120, 120])
check("an empty group is left alone", rates(Signs.paced(group([]), on: dot)) == [120])

let kept = group([one("transform", rounds: forever)])
kept.beginTime = 1
kept.setValue(true, forKey: "WKExplicitBeginTimeFlag")
let given = Signs.paced(kept, on: dot)
check("WebKit's own stays as it made it", rates(kept) == [120, 120] && given !== kept)
check("and nothing else of it changes", given.beginTime == 1 && given.duration == kept.duration && given.value(forKey: "WKExplicitBeginTimeFlag") as? Bool == true)
let paused = one("opacity", rounds: forever)
(paused.speed, paused.timeOffset) = (0, 0.7)
let held = Signs.paced(paused, on: dot)
check("a paused one stays paused where it stood", held.speed == 0 && held.timeOffset == 0.7)

final class PageLayer: CALayer {}
Signs.meet(nil)
Signs.meet(PageLayer.self)
Signs.meet(PageLayer.self)
var told = 0
Signs.tell = { _ in told += 1 }
let mine = PageLayer(), other = CALayer()
for layer in [mine, other] {
  layer.bounds.size = dot
  layer.add(one("opacity", rounds: forever), forKey: "sign")
  layer.add(one("opacity", rounds: 1), forKey: "fade")
}
let onLayer = { (layer: CALayer, key: String) in layer.animation(forKey: key).map(rates) ?? [] }
check("on WebKit's layer the endless one is slower", onLayer(mine, "sign") == [30] && onLayer(mine, "fade") == [120])
check("only a slowed one is told of", told == 1)
check("no other layer is met", onLayer(other, "sign") == [120] && onLayer(other, "fade") == [120])

print(failed == 0 ? "all ok" : "\(failed) FAILED")
exit(failed == 0 ? 0 : 1)
