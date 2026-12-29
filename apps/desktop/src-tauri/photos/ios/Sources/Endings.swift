// What iOS knows of an end of the app that was a fault, told at the next start (MetricKit): which signal, and where in the
// app's own code, as places that the build's symbols name. No words of anyone's are in it. The same where iOS found the app
// standing still in his hands, writing more than its share of a day, or working too much. And what the app cost in a day,
// which iOS counts itself and gives once: numbers only, and never where the phone was or how well it was reached.

import Foundation
import MetricKit
import UIKit

struct Ending: Encodable { let reason: String }
/// Seconds, megabytes (a million bytes) and milliseconds; nil is what iOS did not say (reports.rs makes the line).
struct Day: Encodable {
  let version, from, to: String
  var cpu, gpu, front, background: Double?
  /// iOS gives no average of the memory while the app runs: `suspended` is its average while it rests in the background.
  var peak, suspended: Double?
  var written, wifiUp, wifiDown, mobileUp, mobileDown: Double?
  var starts, hangs: Times?
  /// Milliseconds a second by which pictures came late: as he scrolled, and in all that moves.
  var scrolling, moving: Double?
}
struct Times: Encodable { let count: Int; let mid, longest: Double }
struct Front: Encodable { let front: Bool }

final class Endings: NSObject, MXMetricManagerSubscriber {
  private let tell: (Ending) -> Void
  private let day: (Day) -> Void
  private let strain: (Ending) -> Void

  /// `front`: whether he has the app in his hands, now and at each change. An app that ends then was not closed by him:
  /// for the switcher, and before iOS may stop it, it has left the front (stay.rs).
  init(tell: @escaping (Ending) -> Void, day: @escaping (Day) -> Void, strain: @escaping (Ending) -> Void, front: @escaping (Front) -> Void) {
    self.tell = tell
    self.day = day
    self.strain = strain
    super.init()
    for (name, now) in [(UIApplication.didBecomeActiveNotification, true), (UIApplication.willResignActiveNotification, false)] {
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { _ in front(Front(front: now)) }
    }
    DispatchQueue.main.async { if UIApplication.shared.applicationState == .active { front(Front(front: true)) } }
    MXMetricManager.shared.add(self)
  }

  func didReceive(_ payloads: [MXDiagnosticPayload]) {
    for payload in payloads {
      let at = payload.timeStampEnd
      for crash in payload.crashDiagnostics ?? [] { tell(Ending(reason: Endings.words(crash, at))) }
      // The longest last: of many the first ones give way (reports.rs).
      for still in (payload.hangDiagnostics ?? []).sorted(by: { $0.hangDuration < $1.hangDuration }) { found("still for \(Int(still.hangDuration.converted(to: .milliseconds).value)) ms", still, still.callStackTree, at) }
      for much in payload.diskWriteExceptionDiagnostics ?? [] { found("wrote \(Int(much.totalWritesCaused.converted(to: .megabytes).value)) MB", much, much.callStackTree, at) }
      for busy in payload.cpuExceptionDiagnostics ?? [] {
        found("worked \(Int(busy.totalCPUTime.converted(to: .seconds).value)) s of \(Int(busy.totalSampledTime.converted(to: .seconds).value))", busy, busy.callStackTree, at)
      }
    }
  }

  /// The places before the names: the hub cuts a long line.
  private func found(_ what: String, _ of: MXDiagnostic, _ tree: MXCallStackTree, _ at: Date) {
    let way = Stacks.way(tree.jsonRepresentation(), own: Bundle.main.executableURL?.lastPathComponent, inner: true)
    strain(Ending(reason: "\(what); \(of.applicationVersion); \(ISO8601DateFormatter().string(from: at)); at \(Endings.hex(way.places)); in \(way.through.joined(separator: ", "))"))
  }

  func didReceive(_ payloads: [MXMetricPayload]) {
    for payload in payloads { day(Endings.numbers(payload)) }
  }

  private static func numbers(_ of: MXMetricPayload) -> Day {
    let seconds = { (m: Measurement<UnitDuration>?) in m?.converted(to: .seconds).value }
    let megabytes = { (m: Measurement<UnitInformationStorage>?) in m?.converted(to: .megabytes).value }
    let date = ISO8601DateFormatter(), time = of.applicationTimeMetrics, net = of.networkTransferMetrics
    var day = Day(
      version: of.latestApplicationVersion + (of.includesMultipleApplicationVersions ? " and before" : ""),
      from: date.string(from: of.timeStampBegin), to: date.string(from: of.timeStampEnd))
    day.cpu = seconds(of.cpuMetrics?.cumulativeCPUTime)
    day.gpu = seconds(of.gpuMetrics?.cumulativeGPUTime)
    day.front = seconds(time?.cumulativeForegroundTime)
    day.background = seconds(time?.cumulativeBackgroundTime)
    day.peak = megabytes(of.memoryMetrics?.peakMemoryUsage)
    day.suspended = megabytes(of.memoryMetrics?.averageSuspendedMemory.averageMeasurement)
    day.written = megabytes(of.diskIOMetrics?.cumulativeLogicalWrites)
    day.wifiUp = megabytes(net?.cumulativeWifiUpload)
    day.wifiDown = megabytes(net?.cumulativeWifiDownload)
    day.mobileUp = megabytes(net?.cumulativeCellularUpload)
    day.mobileDown = megabytes(net?.cumulativeCellularDownload)
    day.starts = times(of.applicationLaunchMetrics?.histogrammedTimeToFirstDraw)
    day.hangs = times(of.applicationResponsivenessMetrics?.histogrammedApplicationHangTime)
    day.scrolling = of.animationMetrics?.scrollHitchTimeRatio.value
    if #available(iOS 26.0, *) { day.moving = of.animationMetrics?.hitchTimeRatio.value }
    return day
  }

  /// How often, and how long at the most: the ends of the steps that hold the middle one and the longest.
  private static func times(_ all: MXHistogram<UnitDuration>?) -> Times? {
    let steps = (all?.bucketEnumerator.allObjects ?? []).compactMap { $0 as? MXHistogramBucket<UnitDuration> }.filter { $0.bucketCount > 0 }
      .map { (end: $0.bucketEnd.converted(to: .milliseconds).value, count: $0.bucketCount) }.sorted { $0.end < $1.end }
    guard let longest = steps.last?.end else { return nil }
    let count = steps.reduce(0) { $0 + $1.count }
    var before = 0
    let mid = steps.first { before += $0.count; return before * 2 >= count }
    return Times(count: count, mid: mid?.end ?? longest, longest: longest)
  }

  private static func words(_ crash: MXCrashDiagnostic, _ at: Date) -> String {
    let number = { (n: NSNumber?) in n.map { "\($0)" } ?? "none" }
    let places = Endings.hex(Stacks.way(crash.callStackTree.jsonRepresentation(), own: Bundle.main.executableURL?.lastPathComponent).places)
    return "crash; \(crash.applicationVersion); \(ISO8601DateFormatter().string(from: at)); signal \(number(crash.signal)), type \(number(crash.exceptionType)); at \(places)"
  }

  private static func hex(_ places: [Int]) -> String { places.map { String($0, radix: 16) }.joined(separator: " ") }
}
