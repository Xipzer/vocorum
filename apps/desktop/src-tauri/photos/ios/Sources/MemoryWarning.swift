// iOS tells an app when memory is short, often shortly before it ends the page's process or the app
// itself. Each warning is passed on with two numbers in whole megabytes: what the app's own process
// holds (its footprint, the number iOS judges it by) and what iOS says it may still take. The page's
// process is a separate one whose memory an app cannot read; these are the app's.

import Foundation
import UIKit
import os

struct Memory: Encodable {
  let footprintMb: UInt64
  let availableMb: UInt64
}

final class MemoryWarning: NSObject {
  private let tell: (Memory) -> Void

  private let left: (Memory) -> Void

  /// `left`: the same numbers each time the app goes to the background (stay.rs).
  init(tell: @escaping (Memory) -> Void, left: @escaping (Memory) -> Void) {
    self.tell = tell
    self.left = left
    super.init()
    NotificationCenter.default.addObserver(self, selector: #selector(warned), name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(away), name: UIApplication.didEnterBackgroundNotification, object: nil)
  }

  @objc private func away() {
    left(MemoryWarning.now())
  }

  @objc private func warned() {
    tell(MemoryWarning.now())
  }

  static func now() -> Memory {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
    let read = withUnsafeMutablePointer(to: &info) { pointer in
      pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
    }
    let mb: UInt64 = 1024 * 1024
    return Memory(footprintMb: read == KERN_SUCCESS ? UInt64(info.phys_footprint) / mb : 0, availableMb: UInt64(os_proc_available_memory()) / mb)
  }
}
