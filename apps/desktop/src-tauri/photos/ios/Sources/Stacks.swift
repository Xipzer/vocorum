// Where in the app iOS found it, out of the tree of calls that MetricKit gives (Endings.swift). For an end by a fault that is one
// way from call to call. For the rest iOS looked many times and says at each call how often it was there: the way that was
// taken most.

import Foundation

enum Stacks {
  /// `places`: the first of them in the app's own code. `through`: whose code the way goes through, in its order.
  static func way(_ tree: Data, own: String?) -> (through: [String], places: [Int]) {
    guard let all = try? JSONSerialization.jsonObject(with: tree) as? [String: Any], let stacks = all["callStacks"] as? [[String: Any]],
      let stack = stacks.first(where: { $0["threadAttributed"] as? Bool == true }) ?? stacks.first else { return ([], []) }
    var through: [String] = [], places: [Int] = [], next = stack["callStackRootFrames"] as? [[String: Any]]
    while let frame = most(next ?? []), places.count < 14 {
      let whose = frame["binaryName"] as? String
      if let whose, through.last != whose, through.count < 10 { through.append(whose) }
      if let whose, whose == own, let place = frame["offsetIntoBinaryTextSegment"] as? Int { places.append(place) }
      next = frame["subFrames"] as? [[String: Any]]
    }
    return (through, places)
  }

  /// The first of those that were seen most.
  private static func most(_ frames: [[String: Any]]) -> [String: Any]? {
    let times = { (frame: [String: Any]) in frame["sampleCount"] as? Int ?? 0 }
    return frames.reduce(nil) { best, frame in best.map { times(frame) > times($0) } == false ? best : frame }
  }
}
