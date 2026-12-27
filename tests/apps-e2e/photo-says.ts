// What a photo says beside its picture, read from the file's own bytes: a JPEG or a HEIC.

export type Said = {
  /** Its EXIF has the place it was taken. */
  exifPlace: boolean
  /** Its XMP has. */
  xmpPlace: boolean
  /** When it was taken. */
  taken: string | null
  /** How it is turned to stand upright; 1: it stands. */
  turned: number
  /** Of a JPEG: its width and height. */
  sides: string | null
  /** Of a JPEG: what stands before the picture, in its order. */
  parts: string[]
}

export function photoSays(bytes: Buffer): Said {
  const said: Said = { exifPlace: false, xmpPlace: false, taken: null, turned: 1, sides: null, parts: [] }
  const text = bytes.toString('latin1')
  // EXIF is a small TIFF of its own, the first list right behind its head.
  const heads = [text.indexOf('MM\0*\0\0\0\x08'), text.indexOf('II*\0\x08\0\0\0')].filter((at) => at >= 0)
  if (heads.length) {
    const base = Math.min(...heads), big = text[base] === 'M'
    const two = (at: number) => (big ? bytes.readUInt16BE(base + at) : bytes.readUInt16LE(base + at))
    const four = (at: number) => (big ? bytes.readUInt32BE(base + at) : bytes.readUInt32LE(base + at))
    const list = (at: number) => new Map(Array.from({ length: two(at) }, (_, i) => at + 2 + i * 12).map((entry) => [two(entry), { count: four(entry + 4), at: entry + 8 }]))
    const first = list(8), exif = first.get(0x8769), place = first.get(0x8825), turned = first.get(0x0112)
    if (turned) said.turned = two(turned.at)
    said.exifPlace = Boolean(place && list(four(place.at)).size)
    const taken = exif && list(four(exif.at)).get(0x9003)
    if (taken) said.taken = text.slice(base + four(taken.at), base + four(taken.at) + taken.count).replace(/\0.*$/s, '')
  }
  said.xmpPlace = /GPSL(at|ong)itude/.test(text)
  for (let at = 2; bytes[0] === 0xff && bytes[1] === 0xd8 && at < bytes.length;) {
    const mark = bytes[at + 1]!, length = bytes.readUInt16BE(at + 2)
    if (mark >= 0xe0 && mark <= 0xef) said.parts.push(`APP${mark - 0xe0} ${/^[\x20-\x7e]+/.exec(text.slice(at + 4, at + 40))?.[0] ?? ''}`.trim())
    if (mark >= 0xc0 && mark <= 0xc3) { said.sides = `${bytes.readUInt16BE(at + 7)}x${bytes.readUInt16BE(at + 5)}`; break }
    at += 2 + length
  }
  return said
}
