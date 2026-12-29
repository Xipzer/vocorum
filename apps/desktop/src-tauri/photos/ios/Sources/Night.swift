// While he is away iOS wakes the app now and then, so that the newest page is here before he opens it (night.rs fetches it).
// How often, and whether at all, iOS decides: by how he uses the app, the battery and the line. It never does with Low Power
// Mode on, with Background App Refresh off
// (https://developer.apple.com/documentation/uikit/uiapplication/backgroundrefreshstatus-swift.property), or once he has swiped
// the app away.
//
// One request stands at a time, a new one takes its place (https://developer.apple.com/documentation/backgroundtasks/bgtaskscheduler/submit(_:)):
// the app asks as he leaves, and at each wake for the next one.
//
// An app that iOS had ended is started without a window, and its Rust side does not run: such a wake is only counted. What was
// counted is told when he is back.

import BackgroundTasks
import Network
import UIKit

final class Night {
  static let shared = Night()
  private static let key = "vocorum-night"
  /// Not sooner than this after he left, or after the last wake.
  private static let after: TimeInterval = 3600

  /// What is kept over an end of the app: when he left, what iOS said to the request, and the wakes since.
  private struct Count: Codable {
    var left: Date
    var asked: String
    var woken = 0
    var ended = 0
  }

  private let name = (Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String])?.first
  /// All of this on the main thread. He left while this very app ran.
  private var leftHere = false
  private var done: ((Bool) -> Void)?
  /// Asks what this wake would go over, until it has said so once.
  private var way: NWPathMonitor?

  private var count: Count? {
    get { UserDefaults.standard.data(forKey: Night.key).flatMap { try? JSONDecoder().decode(Count.self, from: $0) } }
    set { UserDefaults.standard.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: Night.key) }
  }

  /// Before the app has finished starting, once, whoever starts it: iOS ends an app that does this later or twice.
  func start() {
    guard let name = name else { return }
    let known = BGTaskScheduler.shared.register(forTaskWithIdentifier: name, using: .main) { [self] task in
      task.expirationHandler = { [self] in
        DispatchQueue.main.async { [self] in
          vocorumNightEnds()
          over(false)
        }
      }
      woken { task.setTaskCompleted(success: $0) }
    }
    guard known else { return NSLog("[vocorum] iOS does not take the name for the night's wake") }
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(leaves), name: UIApplication.didEnterBackgroundNotification, object: nil)
    center.addObserver(self, selector: #selector(back), name: UIApplication.didBecomeActiveNotification, object: nil)
  }

  @objc private func leaves() {
    leftHere = true
    count = Count(left: Date(), asked: ask())
    #if targetEnvironment(simulator)
    // For tests: iOS wakes no app in the Simulator, so this stands for it, as many seconds after he left.
    if let after = ProcessInfo.processInfo.environment["VOCORUM_E2E_NIGHT"].flatMap(Double.init) {
      var held = UIBackgroundTaskIdentifier.invalid
      let end = { UIApplication.shared.endBackgroundTask(held) }
      held = UIApplication.shared.beginBackgroundTask(expirationHandler: end)
      DispatchQueue.main.asyncAfter(deadline: .now() + after) { [self] in
        woken { new in
          NSLog("[vocorum] the night's wake is over, new: \(new)")
          end()
        }
      }
    }
    #endif
  }

  /// What iOS says to it: "yes", or why not.
  private func ask() -> String {
    guard let name = name else { return "no name" }
    let request = BGAppRefreshTaskRequest(identifier: name)
    request.earliestBeginDate = Date(timeIntervalSinceNow: Night.after)
    do {
      try BGTaskScheduler.shared.submit(request)
      return "yes"
    } catch {
      return "no, \((error as NSError).code)"
    }
  }

  private func woken(_ end: @escaping (Bool) -> Void) {
    _ = ask()
    // He was quicker, or the wake before this one is not over.
    guard UIApplication.shared.applicationState == .background, done == nil else { return end(true) }
    count?.woken += 1
    done = end
    // What the app knew of it (NetworkPath.swift) may be from before he left: at home on Wi-Fi, and now it is his mobile data. So a new
    // one is asked, and nothing is fetched before it has spoken. If it never does, iOS's word ends the wake.
    let began = ProcessInfo.processInfo.systemUptime, monitor = NWPathMonitor()
    way = monitor
    monitor.pathUpdateHandler = { [self, weak monitor] path in
      // It may speak again before it is let go of, and after the wake is over.
      guard let monitor = monitor, way === monitor else { return }
      way = nil
      monitor.cancel()
      // He is back.
      guard UIApplication.shared.applicationState == .background else { return over(true) }
      let costs = path.isExpensive || path.usesInterfaceType(.cellular), saves = path.isConstrained || ProcessInfo.processInfo.isLowPowerModeEnabled
      let words = NetworkPath.words(path.status == .satisfied, path.usesInterfaceType), since = ProcessInfo.processInfo.systemUptime - began
      if !words.withCString({ vocorumNightWoken($0, costs, saves, since) }) {
        count?.ended += 1
        over(true)
      }
    }
    monitor.start(queue: .main)
  }

  fileprivate func over(_ new: Bool) {
    way?.cancel()
    way = nil
    let end = done
    done = nil
    end?(new)
  }

  @objc private func back() {
    guard let count = count else { return }
    let away = Date().timeIntervalSince(count.left)
    if away >= Night.after {
      let refresh: String
      switch UIApplication.shared.backgroundRefreshStatus {
      case .available: refresh = "on"
      case .denied: refresh = "off"
      case .restricted: refresh = "not allowed"
      @unknown default: refresh = "unknown"
      }
      let facts: [String: Any] = [
        "minutes": Int(away / 60), "asked": count.asked, "refresh": refresh, "power": ProcessInfo.processInfo.isLowPowerModeEnabled ? "low" : "full",
        "woken": count.woken, "ended": count.ended, "anew": !leftHere,
      ]
      guard let json = try? JSONSerialization.data(withJSONObject: facts), String(decoding: json, as: UTF8.self).withCString(vocorumNightBack) else { return }
    }
    self.count = nil
  }
}

@_silgen_name("vocorum_night_woken")
private func vocorumNightWoken(_ path: UnsafePointer<CChar>, _ costs: Bool, _ saves: Bool, _ since: Double) -> Bool
@_silgen_name("vocorum_night_ends")
private func vocorumNightEnds()
@_silgen_name("vocorum_night_back")
private func vocorumNightBack(_ facts: UnsafePointer<CChar>) -> Bool

@_cdecl("vocorum_night_over")
func vocorumNightOver(_ new: Bool) { DispatchQueue.main.async { Night.shared.over(new) } }
