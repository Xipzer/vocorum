// What iOS knows of an end of the app that was a fault, told at the next start (MetricKit): which signal, and where in the
// app's own code, as places that the build's symbols name. No words of anyone's are in it.

import Foundation
import MetricKit
import UIKit

struct Ending: Encodable { let reason: String }
struct Front: Encodable { let front: Bool }

final class Endings: NSObject, MXMetricManagerSubscriber {
  private let tell: (Ending) -> Void

  /// `front`: whether he has the app in his hands, now and at each change. An app that ends then was not closed by him:
  /// for the switcher, and before iOS may stop it, it has left the front (stay.rs).
  init(tell: @escaping (Ending) -> Void, front: @escaping (Front) -> Void) {
    self.tell = tell
    super.init()
    for (name, now) in [(UIApplication.didBecomeActiveNotification, true), (UIApplication.willResignActiveNotification, false)] {
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { _ in front(Front(front: now)) }
    }
    DispatchQueue.main.async { if UIApplication.shared.applicationState == .active { front(Front(front: true)) } }
    MXMetricManager.shared.add(self)
  }

  func didReceive(_ payloads: [MXDiagnosticPayload]) {
    for payload in payloads {
      for crash in payload.crashDiagnostics ?? [] { tell(Ending(reason: Endings.words(crash, payload.timeStampEnd))) }
    }
  }

  private static func words(_ crash: MXCrashDiagnostic, _ at: Date) -> String {
    let number = { (n: NSNumber?) in n.map { "\($0)" } ?? "none" }
    let places = Endings.places(crash.callStackTree.jsonRepresentation()).map { String($0, radix: 16) }.joined(separator: " ")
    return "crash; \(crash.applicationVersion); \(ISO8601DateFormatter().string(from: at)); signal \(number(crash.signal)), type \(number(crash.exceptionType)); at \(places)"
  }

  /// The first places in the app's own code on the thread that ended it.
  static func places(_ tree: Data) -> [Int] {
    guard let all = try? JSONSerialization.jsonObject(with: tree) as? [String: Any], let stacks = all["callStacks"] as? [[String: Any]],
      let stack = stacks.first(where: { $0["threadAttributed"] as? Bool == true }) ?? stacks.first else { return [] }
    let own = Bundle.main.executableURL?.lastPathComponent
    var found: [Int] = [], next = stack["callStackRootFrames"] as? [[String: Any]]
    while let frame = next?.first, found.count < 14 {
      if frame["binaryName"] as? String == own, let place = frame["offsetIntoBinaryTextSegment"] as? Int { found.append(place) }
      next = frame["subFrames"] as? [[String: Any]]
    }
    return found
  }
}
