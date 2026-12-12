// Previews of library videos for the page (GET /app/photos/video/<id>, src/photos.rs): made on the
// device from what is on it (never fetched from iCloud), H.264 in MP4, the longer side at most
// 960 px, and only the picture: the sound track is left out, so a preview is muted by construction.
// Each is written once to Caches/video-previews; the Rust side serves it by byte ranges, keeps the
// folder under 300 MB and makes one at a time. One being made stops when the app goes to the
// background.

import AVFoundation
import Photos
import UIKit

struct Refusal: Error {
  let reason: String
}

final class VideoPreviews {
  /// Also the most one preview may hold: a very long video's preview covers its start.
  static let cap: Int64 = 300 * 1024 * 1024

  let folder: URL
  private let lock = NSLock()
  private var sessions = [Int: AVAssetExportSession]()
  private var requests = [Int: PHImageRequestID]()
  private var running = [Int: (Result<URL, Refusal>) -> Void]()
  private var stopped = Set<Int>()
  private var background: NSObjectProtocol?

  init() {
    folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("video-previews", isDirectory: true)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    // A preview cut off by the app's end leaves its part file (and the exporter's own beside it).
    for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] where name.contains(".part") {
      try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
    }
    background = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in
      self?.stopAll()
    }
  }

  /// The file for this version of the video: an edit gives it a new name, and the old one goes.
  func file(for asset: PHAsset, id: String) -> URL {
    let version = Int((asset.modificationDate ?? asset.creationDate ?? Date(timeIntervalSince1970: 0)).timeIntervalSince1970)
    return folder.appendingPathComponent("\(id)-\(version).mp4")
  }

  /// Removes every preview of `id` but `keeping`.
  func forget(_ id: String, keeping: URL? = nil) {
    for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] where name.hasPrefix(id + "-") && name != keeping?.lastPathComponent {
      try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
    }
  }

  func make(_ asset: PHAsset, id: String, job: Int, done: @escaping (Result<URL, Refusal>) -> Void) {
    let file = self.file(for: asset, id: id)
    lock.lock()
    let already = stopped.contains(job)
    running[job] = done
    lock.unlock()
    if already { return end(job, .failure(Refusal(reason: "cancelled"))) }
    if FileManager.default.fileExists(atPath: file.path) { return end(job, .success(file)) }
    forget(id)
    let options = PHVideoRequestOptions()
    options.isNetworkAccessAllowed = false
    options.version = .current
    options.deliveryMode = .automatic
    let request = PHImageManager.default().requestAVAsset(forVideo: asset, options: options) { source, _, _ in
      // Nothing when the video is only in iCloud: a preview never downloads it.
      guard let source = source else { return self.end(job, .failure(Refusal(reason: self.isStopped(job) ? "cancelled" : "gone"))) }
      Task { await self.export(source, to: file, job: job) }
    }
    lock.lock()
    if running[job] != nil { requests[job] = request }
    lock.unlock()
  }

  private func export(_ source: AVAsset, to file: URL, job: Int) async {
    let failed = Refusal(reason: "failed")
    do {
      guard let picture = try await source.loadTracks(withMediaType: .video).first else { return end(job, .failure(failed)) }
      let (range, transform, size) = try await picture.load(.timeRange, .preferredTransform, .naturalSize)
      // Only the picture goes into what is exported.
      let composition = AVMutableComposition()
      guard let track = composition.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid) else { return end(job, .failure(failed)) }
      try track.insertTimeRange(range, of: picture, at: .zero)
      track.preferredTransform = transform
      // Both presets are H.264 and fit the picture in their box, keeping its shape.
      let preset = max(abs(size.width), abs(size.height)) > 640 ? AVAssetExportPreset960x540 : AVAssetExportPreset640x480
      guard let session = AVAssetExportSession(asset: composition, presetName: preset) else { return end(job, .failure(failed)) }
      let part = file.deletingPathExtension().appendingPathExtension("part")
      try? FileManager.default.removeItem(at: part)
      session.outputURL = part
      session.outputFileType = .mp4
      // The index first, so a player can start from the first piece it reads.
      session.shouldOptimizeForNetworkUse = true
      session.fileLengthLimit = VideoPreviews.cap
      lock.lock()
      let halted = stopped.contains(job) || running[job] == nil
      if !halted { sessions[job] = session }
      lock.unlock()
      if halted { return end(job, .failure(Refusal(reason: "cancelled"))) }
      session.exportAsynchronously {
        if session.status == .completed {
          try? FileManager.default.removeItem(at: file)
          if (try? FileManager.default.moveItem(at: part, to: file)) != nil {
            return self.end(job, .success(file))
          }
        }
        try? FileManager.default.removeItem(at: part)
        let cancelled = session.status == .cancelled || self.isStopped(job)
        if !cancelled { NSLog("[vocorum] video preview failed: \(session.error.map { String(describing: $0) } ?? "unknown")") }
        self.end(job, .failure(cancelled ? Refusal(reason: "cancelled") : failed))
      }
    } catch {
      end(job, .failure(isStopped(job) ? Refusal(reason: "cancelled") : failed))
    }
  }

  private func isStopped(_ job: Int) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return stopped.contains(job)
  }

  // Answers once: a stop may end a job whose PhotoKit request then answers too.
  private func end(_ job: Int, _ result: Result<URL, Refusal>) {
    lock.lock()
    let done = running.removeValue(forKey: job)
    stopped.remove(job)
    sessions[job] = nil
    requests[job] = nil
    lock.unlock()
    done?(result)
  }

  func stop(_ job: Int) {
    lock.lock()
    stopped.insert(job)
    let session = sessions[job]
    let request = requests[job]
    lock.unlock()
    session?.cancelExport()
    if let request = request, session == nil {
      PHImageManager.default().cancelImageRequest(request)
      end(job, .failure(Refusal(reason: "cancelled")))
    }
  }

  private func stopAll() {
    lock.lock()
    let jobs = Array(running.keys)
    lock.unlock()
    jobs.forEach(stop)
  }
}
