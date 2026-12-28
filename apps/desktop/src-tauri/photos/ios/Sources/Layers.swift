#if targetEnvironment(simulator)
// Only in a build for the iOS Simulator, for a test (src/e2e.rs). What the system must put together for each picture in which
// the whole window moves, shrinks or is blurred: at rest it draws only what changed, and none of this is felt. WebKit's layers
// stand in this app's own tree, so they are all here.

import UIKit
import WebKit

enum Layers {
  private struct Row {
    let depth: Int
    /// In the window, cut to what of it can be seen.
    let seen: CGRect
    let draws: Bool
    let opaque: Bool
    /// Why it cannot be drawn straight onto the screen, with all that is in it.
    let passes: [String]
    var said: [String: Any]
  }

  static func read(_ webview: WKWebView) -> [String: Any] {
    guard let window = webview.window else { return ["error": "no window"] }
    let screen = window.bounds
    var rows = [Row](), unseen = 0, away = [[String: Any]](), animations = [String]()

    func short(_ value: Double, _ to: Double) -> Double { value.isFinite ? (value * to).rounded() / to : 0 }
    func area(_ rect: CGRect) -> Double { rect.isNull ? 0 : Double(rect.width * rect.height / (screen.width * screen.height)) }
    func count(_ layer: CALayer) -> Int { 1 + (layer.sublayers ?? []).reduce(0) { $0 + count($1) } }
    func names(_ filters: [Any]?) -> [String] {
      (filters ?? []).map { filter in
        let filter = filter as AnyObject, type = NSSelectorFromString("type")
        return filter.responds(to: type) ? (filter.perform(type)?.takeUnretainedValue() as? String ?? "?") : String(describing: filter)
      }
    }

    func hidden(_ layer: CALayer, _ depth: Int) {
      unseen += 1
      let at = layer.convert(layer.bounds, to: window.layer)
      var said: [String: Any] = ["kind": String(describing: type(of: layer)), "depth": depth, "hidden": true, "opacity": short(Double(layer.opacity), 1000)]
      said["at"] = [at.minX, at.minY, at.width, at.height].map { short(Double($0), 10) }
      if let name = layer.name { said["name"] = name }
      away.append(said)
      for one in layer.sublayers ?? [] { hidden(one, depth + 1) }
    }

    func walk(_ layer: CALayer, _ depth: Int, _ clip: CGRect, _ full: Bool, _ within: Int) {
      guard !layer.isHidden, layer.opacity > 0 else { hidden(layer, depth); return }
      let below = layer.sublayers ?? [], kind = String(describing: type(of: layer))
      let whole = layer.convert(layer.bounds, to: window.layer), seen = whole.intersection(clip)
      let ground = layer.backgroundColor?.alpha ?? 0
      let shape = (layer as? CAShapeLayer).map { $0.path != nil && ($0.fillColor != nil || $0.strokeColor != nil) } ?? false
      let draws = area(seen) > 0 && (layer.contents != nil || ground > 0 || shape || layer is CAGradientLayer || (layer.borderWidth > 0 && (layer.borderColor?.alpha ?? 0) > 0))
      var passes = [String]()
      if area(seen) > 0 || !layer.masksToBounds {
        if layer.mask != nil { passes.append("mask") }
        if layer.filters?.isEmpty == false { passes.append("filter") }
        if layer.backgroundFilters?.isEmpty == false || kind.contains("Backdrop") { passes.append("backdrop") }
        if layer.compositingFilter != nil { passes.append("blend") }
        if layer.masksToBounds, layer.cornerRadius > 0, !below.isEmpty { passes.append("round") }
        if layer.opacity < 1, layer.allowsGroupOpacity, !below.isEmpty { passes.append("group") }
        if layer.shadowOpacity > 0, layer.shadowPath == nil { passes.append("shadow") }
        if layer.shouldRasterize { passes.append("raster") }
      }
      let moves = layer.animationKeys() ?? []
      animations += moves.map { "\(kind) \(layer.name ?? "") \($0)" }
      let at: [Double] = [whole.minX, whole.minY, whole.width, whole.height].map { short(Double($0), 10) }
      var said: [String: Any] = ["kind": kind, "depth": depth, "at": at, "screens": short(area(seen), 1000)]
      if let name = layer.name { said["name"] = name }
      if let view = layer.delegate as? UIView { said["view"] = String(describing: type(of: view)) }
      if draws { said["draws"] = layer.contents != nil ? "picture" : shape ? "shape" : layer is CAGradientLayer ? "gradient" : "colour" }
      if !passes.isEmpty {
        said["passes"] = passes
        said["holds"] = count(layer) - 1
      }
      if within > 0 { said["within"] = within }
      if passes.contains("filter") { said["filters"] = names(layer.filters) }
      if passes.contains("mask"), let mask = layer.mask { said["mask"] = String(describing: type(of: mask)) }
      if passes.contains("blend") { said["blend"] = names([layer.compositingFilter as Any]) }
      if layer.isOpaque || ground == 1 { said["opaque"] = true }
      if layer.masksToBounds { said["clips"] = true }
      if layer.cornerRadius > 0 { said["radius"] = short(Double(layer.cornerRadius), 10) }
      if layer.opacity < 1 { said["opacity"] = short(Double(layer.opacity), 1000) }
      if !moves.isEmpty { said["animations"] = moves }
      let opaque = full && layer.opacity == 1 && layer.cornerRadius == 0 && layer.mask == nil && (layer.isOpaque || ground == 1)
      rows.append(Row(depth: depth, seen: seen, draws: draws, opaque: draws && opaque, passes: passes, said: said))
      let inside = layer.masksToBounds ? seen : clip, plain = full && layer.opacity == 1 && layer.mask == nil && passes.isEmpty
      for one in below.sorted(by: { $0.zPosition < $1.zPosition }) { walk(one, depth + 1, inside.isNull ? .zero : inside, plain, within + (passes.isEmpty ? 0 : 1)) }
    }
    walk(window.layer, 0, screen, true, 0)

    // From the front: what lies whole under something opaque.
    var over = [CGRect](), buried = 0, buriedScreens = 0.0
    for at in rows.indices.reversed() where rows[at].draws {
      let row = rows[at]
      if over.contains(where: { $0.contains(row.seen) }) { rows[at].said["buried"] = true; buried += 1; buriedScreens += area(row.seen) }
      if row.opaque, area(row.seen) > 0.05 { over.append(row.seen) }
    }

    let drawn = rows.filter { $0.draws }, passes = rows.filter { !$0.passes.isEmpty }
    func sum(_ rows: [Row]) -> Double {
      var screens = 0.0
      for row in rows { screens += area(row.seen) }
      return short(screens, 100)
    }
    var by = [String: [String: Any]]()
    for why in ["mask", "filter", "backdrop", "blend", "round", "group", "shadow", "raster"] {
      let those = passes.filter { $0.passes.contains(why) }
      by[why] = ["count": those.count, "screens": sum(those)] as [String: Any]
    }
    func text(_ name: String) -> String {
      let selector = NSSelectorFromString(name)
      return webview.responds(to: selector) ? webview.perform(selector)?.takeUnretainedValue() as? String ?? "" : "not in this WebKit"
    }
    var all: [String: Any] = ["layers": rows.count, "unseen": unseen, "drawn": drawn.count, "buried": buried, "passes": passes.count]
    // 0 in front, 1 no longer active, 2 in the background.
    all["app"] = UIApplication.shared.applicationState.rawValue
    all["deepest"] = rows.map { $0.depth }.max() ?? 0
    all["drawnScreens"] = sum(drawn)
    all["seeThroughScreens"] = sum(drawn.filter { !$0.opaque })
    all["buriedScreens"] = short(buriedScreens, 100)
    all["passScreens"] = sum(passes)
    all["by"] = by
    all["animations"] = animations
    all["screen"] = [Double(screen.width), Double(screen.height), Double(window.screen.scale)]
    all["windows"] = (window.windowScene?.windows ?? []).map { "\(type(of: $0)) \(count($0.layer))" }
    all["rows"] = rows.map { $0.said }
    all["hidden"] = away
    all["caTree"] = text("_caLayerTreeAsText")
    all["scrollingTree"] = text("_scrollingTreeAsText")
    return all
  }

  /// What a picture of the window costs the main thread, by the two ways that give one at once, and how many layers it is.
  static func cost(_ webview: WKWebView) -> [String: Any] {
    guard let window = webview.window else { return ["error": "no window"] }
    func count(_ layer: CALayer) -> Int { 1 + (layer.sublayers ?? []).reduce(0) { $0 + count($1) } }
    func ms(_ does: () -> Void) -> Double { let from = CACurrentMediaTime(); does(); return (CACurrentMediaTime() - from) * 1000 }
    var out = [String: Any]()
    for (name, view) in [("window", window as UIView), ("page", webview as UIView)] {
      var made: UIView?, times = [Double](), drawn = [Double]()
      for _ in 0..<6 {
        times.append(ms { made = view.snapshotView(afterScreenUpdates: false) })
        drawn.append(ms { _ = UIGraphicsImageRenderer(bounds: view.bounds).image { _ in view.drawHierarchy(in: view.bounds, afterScreenUpdates: false) } })
      }
      out[name] = ["snapshotView": times, "drawHierarchy": drawn, "kind": made.map { "\(type(of: $0))" } ?? "none", "layers": made.map { count($0.layer) } ?? 0] as [String: Any]
    }
    return out
  }
}

/// `what`: "read", "cost", or "lay" for the still picture without his leaving (Leaving.swift), and then "read". The answer is a file, written whole.
@_cdecl("vocorum_layers")
func vocorumLayers(_ webview: UnsafeRawPointer, _ what: UnsafePointer<CChar>, _ to: UnsafePointer<CChar>) {
  let webview = Unmanaged<WKWebView>.fromOpaque(webview).takeUnretainedValue()
  if String(cString: what) == "lay" { Leaving.shared.leaves() }
  let out = String(cString: what) == "cost" ? Layers.cost(webview) : Layers.read(webview)
  let data = (try? JSONSerialization.data(withJSONObject: out)) ?? Data("{\"error\":\"not JSON\"}".utf8)
  try? data.write(to: URL(fileURLWithPath: String(cString: to)), options: .atomic)
}
#endif
