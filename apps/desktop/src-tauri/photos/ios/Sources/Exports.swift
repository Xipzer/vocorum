// A file of the hub for the share sheet. The Rust side (src/exports.rs) writes it into a folder of its own as it arrives, and
// the sheet gets the file itself, so none of it is held in memory. The folder goes with the sheet; what an app that was
// ended left behind goes at the next start (PhotosPlugin.load).

import Tauri
import UIKit

struct ExportPlace: Encodable {
  let path: String
  /// Absent where iOS does not say.
  let free: Int64?
}

struct ExportFile: Decodable {
  let path: String
}

enum Exports {
  static let folder = FileManager.default.temporaryDirectory.appendingPathComponent("exports", isDirectory: true)
}

extension PhotosPlugin {
  // An empty folder, and the room iOS makes for something a person asks for: more than what is free this moment.
  @objc public func exportPlace(_ invoke: Invoke) {
    let folder = Exports.folder.appendingPathComponent(UUID().uuidString, isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    } catch {
      return invoke.reject("folder")
    }
    let free = (try? folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage
    invoke.resolve(ExportPlace(path: folder.path, free: free.flatMap { $0 > 0 ? $0 : nil }))
  }

  // Resolves once the sheet stands open.
  @objc public func exportShow(_ invoke: Invoke) throws {
    let file = URL(fileURLWithPath: try invoke.parseArgs(ExportFile.self).path)
    DispatchQueue.main.async {
      let clear: () -> Void = { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
      guard var parent = self.manager.viewController else {
        clear()
        return invoke.reject("The share sheet could not open.")
      }
      while let above = parent.presentedViewController, !above.isBeingDismissed { parent = above }
      let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
      // Broken off inside one of its choices, the sheet stands open again and still needs the file.
      sheet.completionWithItemsHandler = { choice, done, _, _ in
        if done || choice == nil { clear() }
      }
      // An iPad hangs the sheet on a place: the middle of the page.
      if let place = sheet.popoverPresentationController {
        place.sourceView = parent.view
        place.sourceRect = CGRect(x: parent.view.bounds.midX, y: parent.view.bounds.midY, width: 0, height: 0)
        place.permittedArrowDirections = []
      }
      parent.present(sheet, animated: true) { invoke.resolve() }
    }
  }
}
