// A large photo made smaller for a slow line: the longer side at most so many pixels, as JPEG, straight from the file's own
// bytes, and as it stands in the library, for the hub and what reads it there go by the picture alone. Of what the file
// carries only the time stays, and the colours it was taken in; not the place.

import Foundation
import ImageIO
import UniformTypeIdentifiers

enum Smaller {
  /// Nothing for what is not a photo (a PNG, a GIF, a raw one), is not larger than that, or cannot be read. Nor for a
  /// screenshot, which iOS marks as one: a long one of a page could not be read any more.
  static func jpeg(_ data: Data, longest: Int, quality: Double) -> Data? {
    let plain = [kCGImageSourceShouldCache: false] as CFDictionary
    guard let source = CGImageSourceCreateWithData(data as CFData, plain), let type = CGImageSourceGetType(source) as String?,
      [UTType.jpeg.identifier, UTType.heic.identifier, UTType.heif.identifier].contains(type),
      let of = CGImageSourceCopyPropertiesAtIndex(source, 0, plain) as? [CFString: Any],
      let width = of[kCGImagePropertyPixelWidth] as? Int, let height = of[kCGImagePropertyPixelHeight] as? Int, max(width, height) > longest,
      (of[kCGImagePropertyExifDictionary] as? [CFString: Any])?[kCGImagePropertyExifUserComment] as? String != "Screenshot",
      let picture = CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: longest, kCGImageSourceShouldCache: false,
      ] as CFDictionary)
    else { return nil }
    let out = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
    let exif = of[kCGImagePropertyExifDictionary] as? [CFString: Any] ?? [:], tiff = of[kCGImagePropertyTIFFDictionary] as? [CFString: Any] ?? [:]
    let times = [
      kCGImagePropertyExifDateTimeOriginal, kCGImagePropertyExifDateTimeDigitized, kCGImagePropertyExifOffsetTime,
      kCGImagePropertyExifOffsetTimeOriginal, kCGImagePropertyExifOffsetTimeDigitized, kCGImagePropertyExifSubsecTimeOriginal,
    ]
    CGImageDestinationAddImage(destination, picture, [
      kCGImageDestinationLossyCompressionQuality: quality,
      kCGImagePropertyExifDictionary: exif.filter { times.contains($0.key) },
      kCGImagePropertyTIFFDictionary: tiff.filter { $0.key == kCGImagePropertyTIFFDateTime },
    ] as CFDictionary)
    return CGImageDestinationFinalize(destination) ? out as Data : nil
  }
}
