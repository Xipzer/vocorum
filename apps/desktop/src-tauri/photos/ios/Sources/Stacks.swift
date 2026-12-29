// Where in the app iOS found it, out of the tree of calls that MetricKit gives (Endings.swift). For an end by a fault that is one
// way from call to call, the last call first. For the rest iOS looked many times and says at each call how often it was there: the
// way that was taken most. That one begins at the app's start, so where it was found is at the end.

import Foundation

enum Stacks {
  /// `places`: those in the app's own code. `through`: whose code the way goes through. Both in its order and no more than a line
  /// holds: its first ones, or with `inner` its last.
  static func way(_ tree: Data, own: String?, inner: Bool = false) -> (through: [String], places: [Int]) {
    // Apple's page shows it within one more, `callStackTree`.
    guard let all = try? JSONSerialization.jsonObject(with: tree) as? [String: Any], let stacks = (all["callStackTree"] as? [String: Any] ?? all)["callStacks"] as? [[String: Any]],
      let stack = stacks.first(where: { $0["threadAttributed"] as? Bool == true }) ?? stacks.first else { return ([], []) }
    var through: [String] = [], places: [Int] = [], next = stack["callStackRootFrames"] as? [[String: Any]]
    while let frame = most(next ?? []) {
      let whose = frame["binaryName"] as? String
      if let whose, through.last != whose { through.append(whose) }
      if let whose, whose == own, let place = frame["offsetIntoBinaryTextSegment"] as? Int { places.append(place) }
      next = frame["subFrames"] as? [[String: Any]]
    }
    return inner ? (Array(through.suffix(10)), Array(places.suffix(14))) : (Array(through.prefix(10)), Array(places.prefix(14)))
  }

  /// The first of those that were seen most.
  private static func most(_ frames: [[String: Any]]) -> [String: Any]? {
    let times = { (frame: [String: Any]) in frame["sampleCount"] as? Int ?? 0 }
    return frames.reduce(nil) { best, frame in best.map { times(frame) > times($0) } == false ? best : frame }
  }
}
