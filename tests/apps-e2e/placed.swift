// placed <picture> <out.heic|out.jpg>: a photo as a phone writes it, lying on its side, with the time and the place it was
// taken. The place stands in EXIF and in XMP: ImageIO writes the first; it would put the second into EXIF as well, so that is
// written over a text of the same length, and everything else in the file stays where it is.

import Foundation
import ImageIO
import UniformTypeIdentifiers

func fail(_ why: String) -> Never { FileHandle.standardError.write(Data((why + "\n").utf8)); exit(1) }

let out = URL(fileURLWithPath: CommandLine.arguments[2])
guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL, nil), let picture = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fail("no picture") }
let packet = """
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:description><rdf:Alt><rdf:li xml:lang="x-default">\(String(repeating: "x", count: 600))</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta>
"""
guard let read = CGImageMetadataCreateFromXMPData(Data(packet.utf8) as CFData), let says = CGImageMetadataCreateMutableCopy(read) else { fail("no XMP read") }
let values: [(CFString, CFString, CFTypeRef)] = [
  (kCGImagePropertyExifDictionary, kCGImagePropertyExifDateTimeOriginal, "2037:05:04 10:20:30" as CFString),
  (kCGImagePropertyTIFFDictionary, kCGImagePropertyTIFFOrientation, 6 as CFNumber),
  (kCGImagePropertyGPSDictionary, kCGImagePropertyGPSLatitude, 10.5 as CFNumber),
  (kCGImagePropertyGPSDictionary, kCGImagePropertyGPSLatitudeRef, "N" as CFString),
  (kCGImagePropertyGPSDictionary, kCGImagePropertyGPSLongitude, 20.5 as CFNumber),
  (kCGImagePropertyGPSDictionary, kCGImagePropertyGPSLongitudeRef, "E" as CFString),
]
for (of, key, value) in values where !CGImageMetadataSetValueMatchingImageProperty(says, of, key, value) { fail("not taken: \(key)") }
let written = NSMutableData(), type = out.pathExtension == "heic" ? UTType.heic : UTType.jpeg
guard let to = CGImageDestinationCreateWithData(written, type.identifier as CFString, 1, nil) else { fail("no \(type.identifier)") }
CGImageDestinationAddImageAndMetadata(to, picture, says, [kCGImageDestinationLossyCompressionQuality: 0.8, kCGImagePropertyOrientation: 6] as CFDictionary)
guard CGImageDestinationFinalize(to) else { fail("not written") }

var file = written as Data
guard let from = file.range(of: Data("<dc:description>".utf8)), let end = file.range(of: Data("</dc:description>".utf8), in: from.upperBound..<file.endIndex) else { fail("no XMP in the file") }
let place = "<exif:GPSLatitude xmlns:exif=\"http://ns.adobe.com/exif/1.0/\">10,30.0N</exif:GPSLatitude><exif:GPSLongitude xmlns:exif=\"http://ns.adobe.com/exif/1.0/\">20,30.0E</exif:GPSLongitude>"
let room = from.lowerBound..<end.upperBound
guard place.utf8.count <= room.count else { fail("no room for the place") }
file.replaceSubrange(room, with: Data(place.padding(toLength: room.count, withPad: " ", startingAt: 0).utf8))
do { try file.write(to: out) } catch { fail("\(error)") }
