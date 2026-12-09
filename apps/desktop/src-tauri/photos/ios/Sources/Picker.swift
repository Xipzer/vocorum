// The full photo picker, native. The web view's own picker (a file input) copies every chosen photo
// and video into the page before it returns, so a large choice sat on a spinner and never came back
// (his 173 at 13:51 on 2 Dec). This one returns the choice at once, and a file is read only when it
// is sent (photos_upload), one or two at a time.
//
// A choice the app may also read through PhotoKit (full access, or a photo already shared under
// limited access) comes back as an ordinary library id. Any other comes back as "pick-<uuid>", held
// in memory while the app runs: such an id does not survive a relaunch (photos_get leaves it out).

import AVFoundation
import UIKit
import ImageIO
import Photos
import PhotosUI
import UniformTypeIdentifiers

final class Picked {
  let provider: NSItemProvider
  let kind: String
  let name: String
  let type: String

  init(provider: NSItemProvider, kind: String, name: String, type: String) {
    self.provider = provider
    self.kind = kind
    self.name = name
    self.type = type
  }
}

final class Picker: NSObject, PHPickerViewControllerDelegate {
  private var done: (([PHPickerResult]) -> Void)?
  private var controller: PHPickerViewController?

  func show(from parent: UIViewController, done: @escaping ([PHPickerResult]) -> Void) {
    var config = PHPickerConfiguration(photoLibrary: .shared())
    config.selectionLimit = 0
    config.filter = .any(of: [.images, .videos, .livePhotos])
    // As stored: nothing is converted while choosing.
    config.preferredAssetRepresentationMode = .current
    config.selection = .ordered
    let picker = PHPickerViewController(configuration: config)
    picker.delegate = self
    self.done = done
    controller = picker
    parent.present(picker, animated: true)
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    let done = self.done
    self.done = nil
    controller = nil
    done?(results)
  }
}

extension PhotosPlugin {
  // What the provider holds, as the type to read and the file name it is sent under.
  static func describe(_ provider: NSItemProvider) -> (kind: String, type: String, name: String) {
    let stem = provider.suggestedName.flatMap { $0.isEmpty ? nil : $0 }
    if let type = provider.registeredTypeIdentifiers.compactMap({ UTType($0) }).first(where: { $0.conforms(to: .movie) }) {
      return ("video", type.identifier, (stem ?? "video") + "." + (type.preferredFilenameExtension ?? "mov"))
    }
    let image = provider.registeredTypeIdentifiers.compactMap({ UTType($0) }).first(where: { $0.conforms(to: .image) }) ?? .jpeg
    let ext = image.conforms(to: .png) ? "png" : image.conforms(to: .gif) ? "gif" : "jpg"
    return ("image", image.identifier, (stem ?? "photo") + "." + ext)
  }

  // A picked picture for the page's editor: upright, its longer side at most `longest` pixels.
  static func pickedPicture(_ picked: Picked, longest: CGFloat, done: @escaping (Data?) -> Void) {
    _ = picked.provider.loadFileRepresentation(forTypeIdentifier: picked.type) { url, _ in
      guard let url = url, let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return done(nil) }
      let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
      let w = (props?[kCGImagePropertyPixelWidth] as? CGFloat) ?? longest
      let h = (props?[kCGImagePropertyPixelHeight] as? CGFloat) ?? longest
      let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: min(longest, max(w, h)),
      ]
      guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return done(nil) }
      done(UIImage(cgImage: image).jpegData(compressionQuality: 0.92))
    }
  }

  // A thumbnail of a picked file whose shorter side is `side` pixels.
  static func pickedThumb(_ picked: Picked, side: CGFloat, done: @escaping (Data?) -> Void) {
    _ = picked.provider.loadFileRepresentation(forTypeIdentifier: picked.type) { url, _ in
      guard let url = url else { return done(nil) }
      if picked.kind == "video" {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: side * 3, height: side * 3)
        let image = try? generator.copyCGImage(at: .zero, actualTime: nil)
        return done(image.flatMap { UIImage(cgImage: $0).jpegData(compressionQuality: 0.8) })
      }
      guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return done(nil) }
      let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
      let w = (props?[kCGImagePropertyPixelWidth] as? CGFloat) ?? side
      let h = (props?[kCGImagePropertyPixelHeight] as? CGFloat) ?? side
      let longest = ceil(side * max(w, h) / max(min(w, h), 1))
      let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: longest,
      ]
      guard let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return done(nil) }
      done(UIImage(cgImage: thumb).jpegData(compressionQuality: 0.8))
    }
  }
}
