// What the phone is connected over, for all pages of the app: as words like "up wifi", "up cellular" or "down ". The app's Rust
// side has them for /app/info, where a page reads them as it begins, and each change is posted to the pages there are
// (Resumed.swift). The first is no change.

import Foundation
import Network

final class NetworkPath {
  static let shared = NetworkPath()
  static let changed = Notification.Name("VocorumNetworkPath")
  private let monitor = NWPathMonitor()
  private var last: String?

  /// From the first use on: well before a page can ask, iOS has said it.
  private init() {
    monitor.pathUpdateHandler = { [weak self] path in
      guard let self else { return }
      let now = NetworkPath.words(path.status == .satisfied, path.usesInterfaceType), before = self.last
      self.last = now
      // First, so that a page which asks as it hears of the change is told the same.
      now.withCString(vocorumNetwork)
      guard let before, before != now else { return }
      DispatchQueue.main.async { NotificationCenter.default.post(name: NetworkPath.changed, object: now) }
    }
    monitor.start(queue: DispatchQueue(label: "dev.xipz.vocorum.network", qos: .userInitiated))
  }

  /// Whether it goes over mobile data or another phone's hotspot, and whether he set this network to save data.
  var costs: (mobile: Bool, saves: Bool) {
    let path = monitor.currentPath
    return (path.isExpensive || path.usesInterfaceType(.cellular), path.isConstrained)
  }

  static func words(_ up: Bool, _ uses: (NWInterface.InterfaceType) -> Bool) -> String {
    let kinds: [(NWInterface.InterfaceType, String)] = [(.wifi, "wifi"), (.cellular, "cellular"), (.wiredEthernet, "wired"), (.other, "other")]
    return (up ? "up " : "down ") + kinds.filter { uses($0.0) }.map { $0.1 }.joined(separator: ",")
  }
}

@_silgen_name("vocorum_network")
private func vocorumNetwork(_ path: UnsafePointer<CChar>)
