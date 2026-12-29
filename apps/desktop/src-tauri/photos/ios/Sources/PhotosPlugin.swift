// The photo library for the attach sheet. Called only from the app's Rust commands.
//
// An item's id is its PhotoKit identifier in URL-safe base64: the same after a relaunch and a
// restart of the phone. Nothing here reads a photo the person has not let the app see: with
// "limited" access PhotoKit itself only returns the photos they picked.

import AVFoundation
import ImageIO
import Photos
import PhotosUI
import Tauri
import UIKit
import UniformTypeIdentifiers
import WebKit

struct RecentArgs: Decodable {
  let limit: Int?
  let before: Double?
}

struct IdsArgs: Decodable {
  let ids: [String]
}

struct ScanResult: Encodable {
  let text: String?
}

struct ThumbArgs: Decodable {
  let id: String
  let size: Int?
  /// For the page's editor: `size` is then the longer side, up to 4096, and only pictures are given.
  let edit: Bool?
}

struct ExportArgs: Decodable {
  let id: String
  let token: String
  /// Only what is on the phone: nothing is fetched from iCloud.
  let here: Bool?
  /// A photo with a longer side than this is made that small, as JPEG of this quality (Smaller.swift).
  let longest: Int?
  let quality: Double?
}

struct OneArgs: Decodable {
  let id: String
}

struct TokenArgs: Decodable {
  let token: String
}

struct VideoArgs: Decodable {
  let id: String
  let job: Int?
}

struct JobArgs: Decodable {
  let job: Int
}

struct VideoFile: Encodable {
  let path: String
  let ready: Bool
}

struct ScanArgs: Decodable {
  let what: String?
}

struct AppIconArgs: Decodable {
  let name: String?
}

struct HapticArgs: Decodable {
  let kind: String
  let intensity: Double?
}

/// Hears when a page takes the microphone itself, and when it loads again. `loads` is told whose page it is.
private final class Ear {
  private(set) weak var webview: WKWebView?
  let hub: String
  var holds: Bool { (webview?.microphoneCaptureState ?? .none) != .none }
  private var seen: [NSKeyValueObservation] = []

  init(_ webview: WKWebView, holds: @escaping () -> Void, loads: @escaping (String) -> Void) {
    self.webview = webview
    // A further hub's page keeps its things in a store named by the hub's id (hubs.rs `store`).
    var hub = ""
    if #available(iOS 17, *), let id = webview.configuration.websiteDataStore.identifier {
      hub = id.uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    }
    self.hub = hub
    seen = [
      webview.observe(\.microphoneCaptureState, options: [.new]) { _, _ in holds() },
      webview.observe(\.isLoading, options: [.new]) { _, now in if now.newValue == true { loads(hub) } },
    ]
  }
}

struct MicArgs: Decodable {
  let nonce: String
  /// The hub whose page asks (mic.rs); empty for his own.
  let of: String?
  var name: String { Mic.name(nonce, of: of ?? "") }
  let news: Channel?
  let box: String?
  let filtered: Bool?
  let rests: Bool?
  let from: Int?
}

struct Item: Encodable {
  let id: String
  let kind: String
  let width: Int
  let height: Int
  let durationSecs: Double?
  let created: Double
  let name: String
}

struct Items: Encodable {
  let items: [Item]
}

struct Status: Encodable {
  let status: String
}

struct Thumb: Encodable {
  let jpeg: String
}

struct Export: Encodable {
  let path: String
  let size: Int
  let contentType: String
  let name: String
}

struct AlertArgs: Decodable {
  let on: Bool?
  let id: String?
  let channel: String?
  let hub: String?
  let ids: [String]?
}

struct AlertsThere: Encodable {
  let alerts: [[String: String]]
}

struct AlertsKept: Encodable {
  let built: Bool
  let ids: [String]
  let numbers: [[Int]]
}

struct NumberArgs: Decodable {
  let own: Int?
  let others: Int?
  let order: Int?
}

struct AlertNew: Encodable {
  let new: Bool
}

struct AlertPlace: Encodable {
  let built: Bool
  let address: AlertAddress?
}

let gone = "That photo is no longer in your library."

class PhotosPlugin: Plugin {
  private let work = DispatchQueue(label: "dev.xipz.vocorum.photos", qos: .userInitiated, attributes: .concurrent)
  private let lock = NSLock()
  private var requests = [String: PHAssetResourceDataRequestID]()
  private var imageRequests = [String: PHImageRequestID]()
  private var cancelled = Set<String>()
  private var picked = [String: Picked]()
  private var pickedReads = [String: Progress]()
  private let picker = Picker()

  // A file left by an upload that was cut off (the app closed, a cancel that came late).
  private var memory: MemoryWarning?
  private var endings: Endings?
  private(set) static weak var shared: PhotosPlugin?
  private lazy var haptics = Haptics()
  private lazy var mic = Mic { [weak self] hub in
    guard let self else { return (false, false) }
    return (!Lock.shared.covers && self.ears.contains { $0.hub == hub && Page.isFront($0.webview) }, self.ears.contains { $0.holds })
  }
  /// Each page's own microphone, and its loads (Mic.swift).
  private var ears: [Ear] = []
  private let previews = VideoPreviews()

  /// For each page made (Page.swift), and the app's own parts with the first.
  @objc public override func load(webview: WKWebView) {
    PhotosPlugin.shared = self
    // A tapped alert (AlertTaps.swift): told to the Rust side, which takes it with takeAlertTap.
    AlertTaps.shared.install()
    AlertTaps.shared.heard = { [weak self] in _ = try? self?.trigger("alert-tap", data: ["tap": true]) }
    // The app's own keyboard handling lives with this plugin because it is the app's one Swift part.
    DispatchQueue.main.async {
      if self.memory == nil { Leaving.shared.start { [weak self] in _ = try? self?.trigger("still-picture", data: ["line": $0]) } }
      #if targetEnvironment(simulator)
      // The Simulator build can be read by Web Inspector (layers, paints) for measuring; a phone build cannot.
      if #available(iOS 16.4, *) { webview.isInspectable = true }
      #endif
      self.ears.removeAll { $0.webview == nil }
      self.ears.append(Ear(webview, holds: { [weak self] in
        guard let self else { return }
        self.mic.page(holds: self.ears.contains { $0.holds })
      }, loads: { [weak self] in self?.mic.pageGone($0) }))
      _ = Page(webview) { [weak self] in _ = self?.haptics.play("light", intensity: nil) }
      if self.memory != nil { return }
      // Heard by the app's Rust side (Photos::listen), which tells the hub.
      self.memory = MemoryWarning { [weak self] now in _ = try? self?.trigger("memory-warning", data: now) }
        left: { [weak self] now in _ = try? self?.trigger("left-front", data: now) }
      Lock.shared.start()
      _ = self.haptics
    }
    if memory == nil {
      try? FileManager.default.removeItem(at: FileManager.default.temporaryDirectory.appendingPathComponent("photo-uploads", isDirectory: true))
      try? FileManager.default.removeItem(at: Exports.folder)
    }
  }

  // MARK: access

  private func status() -> String {
    switch PHPhotoLibrary.authorizationStatus(for: .readWrite) {
    case .authorized: return "granted"
    case .limited: return "limited"
    case .notDetermined: return "undetermined"
    default: return "denied"
    }
  }

  private var readable: Bool {
    let s = status()
    return s == "granted" || s == "limited"
  }

  // The app's own lock (lock.rs, Lock.swift).
  @objc public func lockState(_ invoke: Invoke) {
    DispatchQueue.main.async { invoke.resolve(Lock.shared.state()) }
  }

  @objc public func lockSet(_ invoke: Invoke) throws {
    let minutes = try invoke.parseArgs(LockArgs.self).minutes
    DispatchQueue.main.async {
      Lock.shared.set(minutes) { state, error in
        if let state = state { invoke.resolve(state) } else { invoke.reject(error ?? "Not confirmed.") }
      }
    }
  }

  @objc public func lockLook(_ invoke: Invoke) throws {
    let look = try invoke.parseArgs(LookArgs.self)
    DispatchQueue.main.async { Lock.shared.look(look); invoke.resolve() }
  }

  // The alert last tapped, once ({} when none): photos.rs alert_taps.
  @objc public func takeAlertTap(_ invoke: Invoke) {
    invoke.resolve(AlertTaps.shared.take())
  }

  // Alerts through Apple (photos.rs, Push.swift, Kept.swift).
  @objc public func alertAddress(_ invoke: Invoke) throws {
    let on = try invoke.parseArgs(AlertArgs.self).on ?? false
    guard let kept = Kept() else { return invoke.resolve(AlertPlace(built: false, address: nil)) }
    if on { return Push.shared.address(kept) { invoke.resolve(AlertPlace(built: true, address: $0)) } }
    Push.shared.stop(kept)
    invoke.resolve(AlertPlace(built: true, address: nil))
  }

  // For the hub, as a connection begins. `on`: it is his own hub's, which alone is told when its numbers were set.
  @objc public func alertsShown(_ invoke: Invoke) throws {
    let own = try invoke.parseArgs(AlertArgs.self).on ?? false
    // Where the number is set too (Icon.swift): each reads what is kept and writes it back.
    DispatchQueue.main.async {
      let kept = Kept()
      invoke.resolve(AlertsKept(built: kept != nil, ids: kept?.shown() ?? [], numbers: own ? kept?.numberTimes() ?? [] : []))
    }
  }

  @objc public func iconNumber(_ invoke: Invoke) throws {
    let number = try invoke.parseArgs(NumberArgs.self)
    Icon.known(own: number.own, others: number.others, order: number.order)
    invoke.resolve()
  }

  @objc public func alertShown(_ invoke: Invoke) throws {
    let id = try invoke.parseArgs(AlertArgs.self).id ?? ""
    invoke.resolve(AlertNew(new: Kept()?.markShown(id) ?? true))
  }

  // Once Rust listens: what iOS has kept comes at once.
  @objc public func hearEndings(_ invoke: Invoke) {
    if endings == nil {
      endings = Endings(
        tell: { [weak self] in _ = try? self?.trigger("ended", data: $0) }, day: { [weak self] in _ = try? self?.trigger("day", data: $0) },
        strain: { [weak self] in _ = try? self?.trigger("strain", data: $0) }, front: { [weak self] in _ = try? self?.trigger("front", data: $0) })
    }
    invoke.resolve()
  }

  @objc public func alertsRead(_ invoke: Invoke) throws {
    let of = try invoke.parseArgs(AlertArgs.self)
    AlertTaps.shared.read(of.channel ?? "", hub: of.hub ?? "")
    invoke.resolve()
  }

  @objc public func alertsThere(_ invoke: Invoke) throws {
    AlertTaps.shared.there(hub: try invoke.parseArgs(AlertArgs.self).hub ?? "") { invoke.resolve(AlertsThere(alerts: $0)) }
  }

  @objc public func alertsOver(_ invoke: Invoke) throws {
    let of = try invoke.parseArgs(AlertArgs.self)
    AlertTaps.shared.over(of.ids ?? [], hub: of.hub ?? "")
    invoke.resolve()
  }

  @objc public func status(_ invoke: Invoke) {
    invoke.resolve(Status(status: status()))
  }

  @objc public func request(_ invoke: Invoke) {
    PHPhotoLibrary.requestAuthorization(for: .readWrite) { _ in
      invoke.resolve(Status(status: self.status()))
    }
  }

  // iOS's own "select more photos" sheet, for limited access.
  @objc public func manage(_ invoke: Invoke) {
    DispatchQueue.main.async {
      guard let controller = self.manager.viewController else {
        invoke.resolve(Status(status: self.status()))
        return
      }
      PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: controller) { _ in
        invoke.resolve(Status(status: self.status()))
      }
    }
  }

  @objc public func settings(_ invoke: Invoke) {
    DispatchQueue.main.async {
      if let url = URL(string: UIApplication.openSettingsURLString) {
        UIApplication.shared.open(url)
      }
      invoke.resolve()
    }
  }

  // MARK: listing

  private func encode(_ local: String) -> String {
    Data(local.utf8).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  private func decode(_ id: String) -> String? {
    var s = id.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while s.count % 4 != 0 { s += "=" }
    return Data(base64Encoded: s).flatMap { String(data: $0, encoding: .utf8) }
  }

  private func asset(_ id: String) -> PHAsset? {
    guard readable, let local = decode(id) else { return nil }
    return PHAsset.fetchAssets(withLocalIdentifiers: [local], options: nil).firstObject
  }

  // What is sent: the photo or video as the person sees it (their edit if they made one).
  private func resource(_ asset: PHAsset) -> PHAssetResource? {
    let all = PHAssetResource.assetResources(for: asset)
    let wanted: [PHAssetResourceType] = asset.mediaType == .video ? [.fullSizeVideo, .video] : [.fullSizePhoto, .photo]
    for type in wanted {
      if let found = all.first(where: { $0.type == type }) { return found }
    }
    return all.first
  }

  // PNG and GIF stay as they are; every other still (HEIC, RAW, TIFF) is sent as JPEG.
  private func stillExtension(_ uti: String?) -> String {
    guard let uti = uti, let type = UTType(uti) else { return "jpg" }
    if type.conforms(to: .png) { return "png" }
    if type.conforms(to: .gif) { return "gif" }
    return "jpg"
  }

  // The name it had on the camera roll (an edit's file is "FullSizeRender"), with the extension
  // of what is really sent.
  private func name(_ asset: PHAsset, _ sent: PHAssetResource?) -> String {
    let all = PHAssetResource.assetResources(for: asset)
    let original = all.first(where: { $0.type == (asset.mediaType == .video ? .video : .photo) }) ?? sent
    let stem = ((original?.originalFilename ?? "") as NSString).deletingPathExtension
    let base = stem.isEmpty ? (asset.mediaType == .video ? "video" : "photo") : stem
    if asset.mediaType == .video {
      let ext = ((sent?.originalFilename ?? "") as NSString).pathExtension.lowercased()
      return base + "." + (ext.isEmpty ? "mov" : ext)
    }
    return base + "." + stillExtension(sent?.uniformTypeIdentifier)
  }

  private func item(_ asset: PHAsset) -> Item {
    Item(
      id: encode(asset.localIdentifier),
      kind: asset.mediaType == .video ? "video" : "image",
      width: asset.pixelWidth,
      height: asset.pixelHeight,
      durationSecs: asset.mediaType == .video ? asset.duration : nil,
      // Whole milliseconds, so the page can hand one back as `before` without it drifting.
      created: ((asset.creationDate ?? Date(timeIntervalSince1970: 0)).timeIntervalSince1970 * 1000).rounded(.down),
      name: name(asset, resource(asset)))
  }

  @objc public func recent(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(RecentArgs.self)
    guard readable else {
      invoke.resolve(Items(items: []))
      return
    }
    work.async {
      let options = PHFetchOptions()
      let kinds = NSPredicate(format: "mediaType == %d OR mediaType == %d", PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)
      if let before = args.before {
        // Up to and including that millisecond: items that share it are listed again rather than
        // skipped, and the page drops the ones it has by id.
        let earlier = NSPredicate(format: "creationDate < %@", Date(timeIntervalSince1970: (before.rounded(.down) + 1) / 1000) as NSDate)
        options.predicate = NSCompoundPredicate(andPredicateWithSubpredicates: [kinds, earlier])
      } else {
        options.predicate = kinds
      }
      options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
      options.fetchLimit = min(max(args.limit ?? 60, 1), 500)
      var items = [Item]()
      PHAsset.fetchAssets(with: options).enumerateObjects { asset, _, _ in
        items.append(self.item(asset))
      }
      invoke.resolve(Items(items: items))
    }
  }

  // Of the ids a draft kept, those still in the library and still allowed.
  @objc public func get(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(IdsArgs.self)
    guard readable else {
      invoke.resolve(Items(items: []))
      return
    }
    work.async {
      let locals = args.ids.compactMap { self.decode($0) }
      var found = [String: Item]()
      PHAsset.fetchAssets(withLocalIdentifiers: locals, options: nil).enumerateObjects { asset, _, _ in
        let item = self.item(asset)
        found[item.id] = item
      }
      invoke.resolve(Items(items: args.ids.compactMap { found[$0] }))
    }
  }

  // MARK: thumbnail

  // A JPEG whose shorter side is `size` pixels (at most 512), not cropped. With `edit`, the picture for the
  // page's editor: its longer side `size` pixels (at most 4096, never larger than the original), upright,
  // at quality 0.92; a video is not given.
  @objc public func thumb(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ThumbArgs.self)
    if args.edit == true {
      let longest = CGFloat(min(max(args.size ?? 2048, 32), 4096))
      if let one = pickedItem(args.id) {
        guard one.kind == "image" else { return invoke.reject(gone) }
        PhotosPlugin.pickedPicture(one, longest: longest) { data in
          guard let data = data else { return invoke.reject(gone) }
          invoke.resolve(Thumb(jpeg: data.base64EncodedString()))
        }
        return
      }
      guard let asset = asset(args.id), asset.mediaType == .image else { return invoke.reject(gone) }
      let longer = CGFloat(max(asset.pixelWidth, asset.pixelHeight, 1))
      let scale = min(longest / longer, 1)
      let target = CGSize(width: (CGFloat(asset.pixelWidth) * scale).rounded(), height: (CGFloat(asset.pixelHeight) * scale).rounded())
      let options = PHImageRequestOptions()
      options.deliveryMode = .highQualityFormat
      options.resizeMode = .exact
      options.isNetworkAccessAllowed = true
      PHImageManager.default().requestImage(for: asset, targetSize: target, contentMode: .aspectFit, options: options) { image, info in
        // PhotoKit may first hand a small degraded picture; only the final one is answered.
        if (info?[PHImageResultIsDegradedKey] as? Bool) == true { return }
        guard let data = image?.jpegData(compressionQuality: 0.92) else { return invoke.reject(gone) }
        invoke.resolve(Thumb(jpeg: data.base64EncodedString()))
      }
      return
    }
    if let one = pickedItem(args.id) {
      PhotosPlugin.pickedThumb(one, side: CGFloat(min(max(args.size ?? 256, 32), 512))) { data in
        guard let data = data else { return invoke.reject(gone) }
        invoke.resolve(Thumb(jpeg: data.base64EncodedString()))
      }
      return
    }
    guard let asset = asset(args.id) else {
      invoke.reject(gone)
      return
    }
    // The whole picture at its own shape: asked to fill a square, PhotoKit may trim an edge.
    let side = CGFloat(min(max(args.size ?? 256, 32), 512))
    let shorter = CGFloat(max(min(asset.pixelWidth, asset.pixelHeight), 1))
    let scale = min(side / shorter, 1)
    let target = CGSize(width: (CGFloat(asset.pixelWidth) * scale).rounded(), height: (CGFloat(asset.pixelHeight) * scale).rounded())
    let options = PHImageRequestOptions()
    options.deliveryMode = .highQualityFormat
    options.resizeMode = .exact
    options.isNetworkAccessAllowed = true
    PHImageManager.default().requestImage(for: asset, targetSize: target, contentMode: .aspectFit, options: options) { image, _ in
      guard let data = image?.jpegData(compressionQuality: 0.8) else {
        invoke.reject(gone)
        return
      }
      invoke.resolve(Thumb(jpeg: data.base64EncodedString()))
    }
  }

  // MARK: the file to upload

  private func temporaryFile() -> URL {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("photo-uploads", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.appendingPathComponent(UUID().uuidString)
  }

  private func finish(_ token: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    requests[token] = nil
    imageRequests[token] = nil
    pickedReads[token] = nil
    return cancelled.remove(token) != nil
  }

  private func jpeg(_ data: Data) -> Data? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    let out = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
    // The picture with what it carries (orientation, date, place), as the system picker's copy has.
    CGImageDestinationAddImageFromSource(destination, source, 0, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
    return CGImageDestinationFinalize(destination) ? out as Data : nil
  }

  // A still as it is sent: made smaller where that is asked for and gives fewer bytes, else as it is, what is no JPEG as one.
  private func still(_ data: Data, isJpeg: Bool, longest: Int?, quality: Double?) -> Data? {
    autoreleasepool {
      guard let longest, let small = Smaller.jpeg(data, longest: longest, quality: quality ?? 0.8) else { return isJpeg ? data : jpeg(data) }
      if small.count < data.count { return small }
      guard let whole = isJpeg ? data : jpeg(data) else { return small }
      return small.count < whole.count ? small : whole
    }
  }

  // Writes what will be sent to a temporary file (fetching it from iCloud if it is not on the
  // phone) and says where. The Rust side streams that file to the hub and deletes it.
  @objc public func export(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ExportArgs.self)
    let fetches = args.here != true
    if let one = pickedItem(args.id) {
      // iOS does not say whether it would have to fetch this one.
      guard fetches else { return invoke.reject(gone) }
      exportPicked(one, args, invoke: invoke)
      return
    }
    guard let asset = asset(args.id), let sent = resource(asset) else {
      invoke.reject(gone)
      return
    }
    let file = temporaryFile()
    let name = self.name(asset, sent)

    if asset.mediaType == .image {
      let options = PHImageRequestOptions()
      options.version = .current
      options.deliveryMode = .highQualityFormat
      options.isNetworkAccessAllowed = fetches
      let request = PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, uti, _, _ in
        self.work.async {
          if self.finish(args.token) {
            invoke.reject("cancelled")
            return
          }
          guard let data = data else {
            invoke.reject(gone)
            return
          }
          let ext = self.stillExtension(uti)
          // What does not say what it is goes as it is.
          let isJpeg = uti.flatMap { UTType($0) }?.conforms(to: .jpeg) ?? true
          // The library knows a screenshot also where the file does not say it (Smaller.swift).
          let longest = asset.mediaSubtypes.contains(.photoScreenshot) ? nil : args.longest
          let bytes = ext == "jpg" ? self.still(data, isJpeg: isJpeg, longest: longest, quality: args.quality) : data
          guard let bytes, (try? bytes.write(to: file)) != nil else {
            invoke.reject("This photo could not be read.")
            return
          }
          let stem = (name as NSString).deletingPathExtension
          invoke.resolve(Export(path: file.path, size: bytes.count, contentType: ext == "png" ? "image/png" : ext == "gif" ? "image/gif" : "image/jpeg", name: stem + "." + ext))
        }
      }
      lock.lock()
      imageRequests[args.token] = request
      lock.unlock()
      return
    }

    cloned(asset, sent, to: file, token: args.token) { size in
      if let size {
        invoke.resolve(self.video(file, size, name))
      } else if self.finish(args.token) {
        invoke.reject("cancelled")
      } else {
        self.written(sent, to: file, name: name, token: args.token, fetches: fetches, invoke: invoke)
      }
    }
  }

  private func video(_ file: URL, _ size: Int, _ name: String) -> Export {
    Export(path: file.path, size: size, contentType: UTType(filenameExtension: (name as NSString).pathExtension)?.preferredMIMEType ?? "video/quicktime", name: name)
  }

  // A film that is on the phone as one file: a clone of it is there at once whatever its length, and takes no room. Read and
  // written again, 200 MB took so long that he had left the app before the first byte could go. Nothing where iOS has no
  // such file or not the whole picture (iCloud).
  private func cloned(_ asset: PHAsset, _ sent: PHAssetResource, to file: URL, token: String, _ done: @escaping (Int?) -> Void) {
    let options = PHVideoRequestOptions()
    options.isNetworkAccessAllowed = false
    options.version = sent.type == .video ? .original : .current
    options.deliveryMode = .highQualityFormat
    let request = PHImageManager.default().requestAVAsset(forVideo: asset, options: options) { source, _, _ in
      self.work.async {
        guard let url = (source as? AVURLAsset)?.url, url.isFileURL, let picture = source?.tracks(withMediaType: .video).first,
          Set([Int(abs(picture.naturalSize.width)), Int(abs(picture.naturalSize.height))]) == Set([asset.pixelWidth, asset.pixelHeight]),
          (try? FileManager.default.copyItem(at: url, to: file)) != nil, Away.opens(file.path),
          let size = try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int, size > 0
        else {
          try? FileManager.default.removeItem(at: file)
          return done(nil)
        }
        if self.finish(token) {
          try? FileManager.default.removeItem(at: file)
          self.lock.lock()
          self.cancelled.insert(token)
          self.lock.unlock()
          return done(nil)
        }
        done(size)
      }
    }
    lock.lock()
    imageRequests[token] = request
    lock.unlock()
  }

  private func written(_ sent: PHAssetResource, to file: URL, name: String, token: String, fetches: Bool, invoke: Invoke) {
    FileManager.default.createFile(atPath: file.path, contents: nil)
    guard let handle = try? FileHandle(forWritingTo: file) else {
      invoke.reject("This video could not be read.")
      return
    }
    let options = PHAssetResourceRequestOptions()
    options.isNetworkAccessAllowed = fetches
    var written = 0
    var failed = false
    let request = PHAssetResourceManager.default().requestData(for: sent, options: options, dataReceivedHandler: { data in
      do {
        try handle.write(contentsOf: data)
        written += data.count
      } catch {
        failed = true
      }
    }, completionHandler: { error in
      try? handle.close()
      let stopped = self.finish(token)
      if stopped || failed || error != nil {
        try? FileManager.default.removeItem(at: file)
        invoke.reject(stopped ? "cancelled" : failed ? "The phone has no room to prepare this video." : "This video could not be read.")
        return
      }
      invoke.resolve(self.video(file, written, name))
    })
    lock.lock()
    requests[token] = request
    lock.unlock()
  }

  // When the photo was changed last; no text for one that is gone, or of the picker's own.
  @objc public func stamp(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(OneArgs.self)
    invoke.resolve(ScanResult(text: asset(args.id).map { "\($0.modificationDate?.timeIntervalSince1970 ?? 0)" }))
  }

  // MARK: the full picker (Picker.swift)

  private func pickedItem(_ id: String) -> Picked? {
    guard id.hasPrefix("pick-") else { return nil }
    lock.lock()
    defer { lock.unlock() }
    return picked[id]
  }

  // Opens iOS's photo picker for any number of photos and videos; resolves with what was chosen
  // when it closes (nothing if cancelled). No file is read here.
  @objc public func pick(_ invoke: Invoke) {
    DispatchQueue.main.async {
      guard let parent = self.manager.viewController else {
        invoke.reject("The photo picker could not open.")
        return
      }
      self.picker.show(from: parent) { results in
        self.work.async {
          let known = PHAsset.fetchAssets(withLocalIdentifiers: results.compactMap { $0.assetIdentifier }, options: nil)
          var library = [String: PHAsset]()
          if self.readable { known.enumerateObjects { asset, _, _ in library[asset.localIdentifier] = asset } }
          var items = [Item]()
          for result in results {
            if let id = result.assetIdentifier, let asset = library[id] {
              items.append(self.item(asset))
              continue
            }
            let (kind, type, name) = PhotosPlugin.describe(result.itemProvider)
            let id = "pick-" + UUID().uuidString.lowercased()
            self.lock.lock()
            self.picked[id] = Picked(provider: result.itemProvider, kind: kind, name: name, type: type)
            self.lock.unlock()
            items.append(Item(id: id, kind: kind, width: 0, height: 0, durationSecs: nil, created: (Date().timeIntervalSince1970 * 1000).rounded(.down), name: name))
          }
          invoke.resolve(Items(items: items))
        }
      }
    }
  }

  private func exportPicked(_ one: Picked, _ args: ExportArgs, invoke: Invoke) {
    let file = temporaryFile()
    let progress = one.provider.loadFileRepresentation(forTypeIdentifier: one.type) { url, error in
      // The URL lasts only for this call, so the file is copied (or converted) before it returns.
      let stopped = self.finish(args.token)
      if stopped { return invoke.reject("cancelled") }
      guard let url = url, error == nil else {
        return invoke.reject(one.kind == "video" ? "This video could not be read from your library." : "This photo could not be read from your library.")
      }
      if one.kind == "image", one.name.hasSuffix(".jpg"), let type = UTType(one.type), args.longest != nil || !type.conforms(to: .jpeg) {
        guard let data = try? Data(contentsOf: url), let bytes = self.still(data, isJpeg: type.conforms(to: .jpeg), longest: args.longest, quality: args.quality), (try? bytes.write(to: file)) != nil else {
          return invoke.reject("This photo could not be converted to JPEG.")
        }
        return invoke.resolve(Export(path: file.path, size: bytes.count, contentType: "image/jpeg", name: one.name))
      }
      do {
        try FileManager.default.copyItem(at: url, to: file)
      } catch {
        return invoke.reject("The phone has no room to prepare this file.")
      }
      let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int) ?? 0
      let ext = (one.name as NSString).pathExtension
      invoke.resolve(Export(path: file.path, size: size, contentType: UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream", name: one.name))
    }
    lock.lock()
    pickedReads[args.token] = progress
    lock.unlock()
  }

  // MARK: pairing

  // The camera reads a QR code; resolves { text } or { text: null } when he cancels.
  @objc public func scanQr(_ invoke: Invoke) throws {
    let what = try invoke.parseArgs(ScanArgs.self).what
    DispatchQueue.main.async {
      guard let parent = self.manager.viewController else { return invoke.reject("NO_CAMERA: the camera could not open.") }
      Scanner.show(from: parent, what: what) { result in
        switch result {
        case .success(let text): invoke.resolve(ScanResult(text: text))
        case .failure(.noCamera): invoke.reject("NO_CAMERA: this device has no camera.")
        case .failure(.denied): invoke.reject("CAMERA_DENIED: Vocorum may not use the camera. Allow it in Settings, Vocorum, Camera, or use Enter code.")
        }
      }
    }
  }

  // The name this device gives itself when it pairs: "iPad", "iPhone" (what iOS lets an app read).
  @objc public func deviceName(_ invoke: Invoke) {
    DispatchQueue.main.async { invoke.resolve(ScanResult(text: UIDevice.current.name)) }
  }

  // MARK: an AI maker's sign-in (SignIn.swift, sign_in.rs)

  @objc public func signInOpen(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SignInArgs.self)
    DispatchQueue.main.async {
      guard let parent = self.manager.viewController, let text = args.url, let url = URL(string: text) else { return invoke.reject("NO_BROWSER") }
      SignIn.shared.open(url, id: args.id, from: parent) { $0 ? invoke.resolve() : invoke.reject("NO_BROWSER") }
    }
  }

  @objc public func signInClosed(_ invoke: Invoke) throws {
    let id = try invoke.parseArgs(SignInArgs.self).id
    DispatchQueue.main.async { SignIn.shared.whenClosed(id) { invoke.resolve(SignInClosed(byHim: $0)) } }
  }

  @objc public func signInShut(_ invoke: Invoke) throws {
    let id = try invoke.parseArgs(SignInArgs.self).id
    DispatchQueue.main.async { SignIn.shared.shut(id); invoke.resolve() }
  }

  // MARK: app icon

  // The Home Screen icon (src/app_icons.rs): "" for the default, else the alternate icon set's name;
  // no text where iOS lets no app change its icon.
  @objc public func appIcon(_ invoke: Invoke) {
    DispatchQueue.main.async {
      invoke.resolve(ScanResult(text: UIApplication.shared.supportsAlternateIcons ? (UIApplication.shared.alternateIconName ?? "") : nil))
    }
  }

  // iOS itself tells the person that the icon changed.
  @objc public func setAppIcon(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(AppIconArgs.self)
    DispatchQueue.main.async {
      guard UIApplication.shared.supportsAlternateIcons else {
        invoke.reject("NOT_SUPPORTED: this device can't change the app's icon.")
        return
      }
      if UIApplication.shared.alternateIconName == args.name {
        invoke.resolve(ScanResult(text: args.name ?? ""))
        return
      }
      UIApplication.shared.setAlternateIconName(args.name) { error in
        if let error = error {
          invoke.reject("NOT_CHANGED: \(error.localizedDescription)")
        } else {
          invoke.resolve(ScanResult(text: UIApplication.shared.alternateIconName ?? ""))
        }
      }
    }
  }

  // MARK: haptics

  @objc public func haptic(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(HapticArgs.self)
    // Never an error to the page: an unknown kind plays nothing.
    guard Haptics.kinds.contains(args.kind) else {
      invoke.resolve()
      return
    }
    DispatchQueue.main.async {
      _ = self.haptics.play(args.kind, intensity: args.intensity)
      invoke.resolve()
    }
  }

  @objc public func hapticPrepare(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(HapticArgs.self)
    DispatchQueue.main.async {
      self.haptics.prepare(args.kind)
      invoke.resolve()
    }
  }

  // MARK: the microphone (Mic.swift; mic_* in src/mic.rs)

  private func take(_ invoke: Invoke) -> MicArgs? {
    guard let args = try? invoke.parseArgs(MicArgs.self), Mic.known(args.nonce) else {
      invoke.reject("That is no recording.")
      return nil
    }
    return args
  }

  private struct Of: Decodable { let of: String? }
  private func hub(_ invoke: Invoke) -> String { (try? invoke.parseArgs(Of.self))?.of ?? "" }

  @objc public func micStart(_ invoke: Invoke) {
    guard let args = take(invoke) else { return }
    guard let news = args.news else { return invoke.reject("Nobody hears that recording.") }
    mic.start(args.name, box: String((args.box ?? "").prefix(2000)), filtered: args.filtered ?? false, rests: args.rests ?? false) { news.send($0 as JsonObject) }
    invoke.resolve()
  }

  @objc public func micStop(_ invoke: Invoke) {
    guard let args = take(invoke) else { return }
    mic.stop(args.name) { end in
      switch end {
      case .success(let facts): invoke.resolve(facts)
      case .failure(let refusal): invoke.reject(refusal.why)
      }
    }
  }

  @objc public func micCancel(_ invoke: Invoke) {
    guard let args = take(invoke) else { return }
    mic.cancel(args.name)
    invoke.resolve()
  }

  @objc public func micHave(_ invoke: Invoke) {
    guard let args = take(invoke) else { return }
    mic.have(args.name)
    invoke.resolve()
  }

  @objc public func micPageGone(_ invoke: Invoke) {
    mic.pageGone(hub(invoke))
    invoke.resolve()
  }

  @objc public func micForget(_ invoke: Invoke) {
    mic.forget(hub(invoke)) { invoke.resolve() }
  }

  @objc public func micLeft(_ invoke: Invoke) {
    mic.left(hub(invoke)) { invoke.resolve(["takes": $0]) }
  }

  @objc public func micRead(_ invoke: Invoke) {
    guard let args = take(invoke) else { return }
    mic.read(args.name, from: args.from ?? 0) { sound in
      guard let sound else { return invoke.reject("That recording is no longer on this device.") }
      invoke.resolve(["bytes": sound.base64EncodedString()])
    }
  }

  // MARK: video previews (VideoPreview.swift; GET /app/photos/video/<id> in src/photos.rs)

  // A library video the app may show. Rejects with "bad" (not a library id), "denied" (no access,
  // or limited access without this one) or "gone" (deleted, or not a video).
  private func previewAsset(_ id: String) -> Result<PHAsset, Refusal> {
    guard !id.hasPrefix("pick-"), id.range(of: "^[A-Za-z0-9_-]{1,512}$", options: .regularExpression) != nil, let local = decode(id) else {
      return .failure(Refusal(reason: "bad"))
    }
    let access = status()
    guard access == "granted" || access == "limited" else { return .failure(Refusal(reason: "denied")) }
    guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [local], options: nil).firstObject else {
      // With limited access PhotoKit cannot tell a video he did not share from one that is gone.
      if access == "granted" { previews.forget(id) }
      return .failure(Refusal(reason: access == "limited" ? "denied" : "gone"))
    }
    return asset.mediaType == .video ? .success(asset) : .failure(Refusal(reason: "gone"))
  }

  // Where the preview of this video is kept, and whether it is made.
  @objc public func videoCheck(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(VideoArgs.self)
    work.async {
      switch self.previewAsset(args.id) {
      case .failure(let refusal): invoke.reject(refusal.reason)
      case .success(let asset):
        let file = self.previews.file(for: asset, id: args.id)
        invoke.resolve(VideoFile(path: file.path, ready: FileManager.default.fileExists(atPath: file.path)))
      }
    }
  }

  // Makes the preview; rejects as previewAsset does, or "cancelled", or "failed".
  @objc public func videoPrepare(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(VideoArgs.self)
    work.async {
      switch self.previewAsset(args.id) {
      case .failure(let refusal): invoke.reject(refusal.reason)
      case .success(let asset):
        self.previews.make(asset, id: args.id, job: args.job ?? 0) { result in
          switch result {
          case .success(let file): invoke.resolve(VideoFile(path: file.path, ready: true))
          case .failure(let refusal): invoke.reject(refusal.reason)
          }
        }
      }
    }
  }

  @objc public func videoCancel(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(JobArgs.self)
    previews.stop(args.job)
    invoke.resolve()
  }

  @objc public func cancel(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(TokenArgs.self)
    lock.lock()
    let request = requests[args.token]
    let imageRequest = imageRequests[args.token]
    let read = pickedReads[args.token]
    if request != nil || imageRequest != nil || read != nil { cancelled.insert(args.token) }
    lock.unlock()
    read?.cancel()
    if let request = request { PHAssetResourceManager.default().cancelDataRequest(request) }
    if let imageRequest = imageRequest { PHImageManager.default().cancelImageRequest(imageRequest) }
    invoke.resolve()
  }
}

@_cdecl("init_plugin_vocorum_photos")
func initPlugin() -> Plugin {
  _ = NetworkPath.shared
  FrameRate.beforeWebViews()
  Glides.beforeWebViews()
  Signs.beforeWebViews()
  // Before the app has finished starting, so the tap that started it is heard (AlertTaps.swift).
  AlertTaps.shared.install()
  Push.shared.start()
  Night.shared.start()
  return PhotosPlugin()
}
