// Where a photo or film was taken goes out of it as it comes in (src/photo-place.ts). Files made up here in the shapes
// that phones write, some by other programs (libexif through sharp, ffmpeg); read again by those where they are there.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { Hub } from '../src/hub.ts'
import { takePlaceOut, withoutPlace } from '../src/photo-place.ts'
import { pairedDevice, startTestHub } from './helpers.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-place-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
const ffmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()

type Entry = [tag: number, type: number, value: Buffer, count?: number]
const PLACES = ['51', '30', '1234', '7', '39', '4321', '88'].map(Number)
/** An Exif block. `order`: MM as iPhones write it, II as most Androids. */
function exif(order: 'MM' | 'II', { place = true, kept = true, xmp }: { place?: boolean; kept?: boolean; xmp?: string } = {}) {
  const le = order === 'II', u16 = (n: number) => { const b = Buffer.alloc(2); le ? b.writeUInt16LE(n) : b.writeUInt16BE(n); return b }, u32 = (n: number) => { const b = Buffer.alloc(4); le ? b.writeUInt32LE(n) : b.writeUInt32BE(n); return b }
  const ascii = (s: string): Buffer => Buffer.from(`${s}\0`), ratio = (...n: number[]) => Buffer.concat(n.map(u32))
  const blocks: Buffer[] = [Buffer.concat([Buffer.from(order), u16(42), u32(8)])]
  const at = () => blocks.reduce((sum, b) => sum + b.length, 0)
  const list = (entries: Entry[], next = 0) => {
    let far = at() + 2 + entries.length * 12 + 4
    const values: Buffer[] = [], rows = entries.map(([tag, type, value, count]) => {
      const n = count ?? (type === 5 ? value.length / 8 : type === 3 ? value.length / 2 : type === 4 ? value.length / 4 : value.length)
      if (value.length <= 4) return Buffer.concat([u16(tag), u16(type), u32(n), value, Buffer.alloc(4 - value.length)])
      const from = far, room = Buffer.concat([value, Buffer.alloc(value.length % 2)])
      values.push(room); far += room.length
      return Buffer.concat([u16(tag), u16(type), u32(n), u32(from)])
    })
    const start = at()
    blocks.push(Buffer.concat([u16(entries.length), ...rows, u32(next), ...values]))
    return start
  }
  // The first list must stand at 8 and points to the others: laid out twice, the first time to learn where they come.
  const head = (exifAt: number, gpsAt: number): Entry[] => [[0x10f, 2, ascii('Made-up Phone')], [0x112, 3, u16(6)], [0x132, 2, ascii('2026:07:01 10:11:12')], ...(xmp ? [[700, 1, Buffer.from(xmp)] as Entry] : []), [0x8769, 4, u32(exifAt)], [0x8825, 4, u32(gpsAt)]]
  const lay = (exifAt: number, gpsAt: number) => {
    blocks.length = 1
    list(head(exifAt, gpsAt))
    const e = list([[0x9003, 2, ascii('2026:07:01 10:11:12')], [0x927c, 7, Buffer.from('Apple iOS\0\0\x01MM made-up notes')]])
    const g = list([...(place ? [[1, 2, ascii('N')], [2, 5, ratio(PLACES[0]!, 1, PLACES[1]!, 1, PLACES[2]!, 100)], [3, 2, ascii('W')], [4, 5, ratio(PLACES[3]!, 1, PLACES[4]!, 1, PLACES[5]!, 100)], [5, 1, Buffer.from([0])], [6, 5, ratio(PLACES[6]!, 1)]] as Entry[] : []),
      ...(kept ? [[7, 5, ratio(10, 1, 11, 1, 12, 1)], [16, 2, ascii('T')], [17, 5, ratio(12345, 100)], ...(place ? [[28, 7, Buffer.from('ASCII\0\0\0By the made-up pier')] as Entry] : []), [29, 2, ascii('2026:07:01')], ...(place ? [[31, 5, ratio(65, 10)] as Entry] : [])] as Entry[] : [])])
    return [e, g] as const
  }
  lay(...lay(0, 0))
  return Buffer.concat(blocks)
}
/** What a list of the place still holds, read by its own few lines and not by the code under test. */
function gps(b: Buffer) {
  const le = b.toString('latin1', 0, 2) === 'II', u16 = (at: number) => (le ? b.readUInt16LE(at) : b.readUInt16BE(at)), u32 = (at: number) => (le ? b.readUInt32LE(at) : b.readUInt32BE(at))
  const tags = (at: number) => Array.from({ length: u16(at) }, (_, i) => ({ tag: u16(at + 2 + i * 12), value: u32(at + 10 + i * 12) }))
  const at = tags(u32(4)).find((t) => t.tag === 0x8825)?.value
  return at === undefined ? [] : tags(at).map((t) => t.tag)
}
const segment = (mark: number, ...parts: Array<Buffer | string>) => { const all = Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p))), head = Buffer.from([0xff, mark, 0, 0]); head.writeUInt16BE(all.length + 2, 2); return Buffer.concat([head, all]) }
const XMP = (inner: string, attributes = '') => `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" xmp:CreatorTool="18.2"${attributes}>${inner}</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`
const PLACED = XMP('<photoshop:City>Pierville</photoshop:City><Iptc4xmpExt:LocationShown><rdf:Bag><rdf:li Iptc4xmpExt:City="Pierville"/></rdf:Bag></Iptc4xmpExt:LocationShown><dc:title>City of lamps</dc:title><exif:GPSImgDirection>12345/100</exif:GPSImgDirection>', ' exif:GPSLatitude="51,30.2057N" exif:GPSLongitude = \'7,39.72W\' drone-dji:GpsLongtitude="-7.6620" exif:DateTimeOriginal="2026-07-01T10:11:12"')
const LEFT = /51,30|7,39|7\.6620|Pierville/, STAYS = ['City of lamps', 'GPSImgDirection>12345/100', 'DateTimeOriginal="2026-07-01T10:11:12"', 'CreatorTool="18.2"']
const inJpeg = (plain: Buffer, ...segments: Buffer[]) => Buffer.concat([plain.subarray(0, 2), ...segments, plain.subarray(2)])
const box = (type: string, ...parts: Array<Buffer | string>) => { const all = Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p))), head = Buffer.alloc(8); head.writeUInt32BE(all.length + 8); head.write(type, 4, 'latin1'); return Buffer.concat([head, all]) }
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b }

const HERE = '+51.5057-007.6620+088.000/'
/** A film's index as an iPhone writes it: names, then values by their number. */
const iphoneMoov = () => {
  const names = ['com.apple.quicktime.make', 'com.apple.quicktime.location.accuracy.horizontal', 'com.apple.quicktime.location.ISO6709', 'com.apple.quicktime.creationdate'], values = ['Apple', '6.5', HERE, '2026-07-01T10:11:12+0100']
  return box('moov', box('mvhd', Buffer.alloc(100)), box('trak', box('tkhd', Buffer.alloc(84))),
    box('meta', box('hdlr', Buffer.alloc(8), 'mdta', Buffer.alloc(13)), box('keys', Buffer.alloc(4), u32(names.length), ...names.map((n) => box('mdta', n))), box('ilst', ...values.map((v, i) => box(u32(i + 1).toString('latin1'), box('data', u32(1), u32(0), v))))))
}
const androidMoov = () => box('moov', box('mvhd', Buffer.alloc(100)), box('udta', box('\xa9xyz', u16(HERE.length), u16(0x15c7), HERE), box('loci', Buffer.alloc(6), 'Pierville\0', Buffer.from([0]), u32(51), u32(7), u32(88)), box('\xa9mod', u16(7), u16(0), 'Phone 9')), box('trak', box('tkhd', Buffer.alloc(84))))
const film = (moov: Buffer, brand = 'qt  ') => Buffer.concat([box('ftyp', brand, u32(0), brand), box('wide'), box('mdat', Buffer.alloc(5000, 7)), moov])
/** A photo as an iPhone writes it: what each piece is in one list, where it stands in another, the pieces behind. */
function heic(tiff: Buffer, xmp: string, split = false) {
  const ftyp = box('ftyp', 'heic', u32(0), 'mif1heic'), block = Buffer.concat([u32(6), Buffer.from('Exif\0\0'), tiff]), words = Buffer.from(xmp), picture = Buffer.alloc(900, 9)
  const infe = (id: number, kind: string, rest = '') => box('infe', Buffer.from([2, 0, 0, 1]), u16(id), u16(0), kind, '\0', rest)
  const half = split ? 60 : block.length
  const meta = (at: number) => {
    const item = (id: number, ...spans: Array<[number, number]>) => Buffer.concat([u16(id), u16(0), u16(0), u16(spans.length), ...spans.flatMap(([a, n]) => [u32(a), u32(n)])])
    const second = at + picture.length + half + words.length
    return box('meta', u32(0), box('hdlr', Buffer.alloc(8), 'pict', Buffer.alloc(13)), box('pitm', u32(0), u16(1)), box('iinf', u32(0), u16(3), infe(1, 'hvc1'), infe(2, 'Exif'), infe(3, 'mime', 'application/rdf+xml\0')),
      box('iloc', Buffer.from([1, 0, 0, 0]), Buffer.from([0x44, 0x00]), u16(3), item(1, [at, picture.length]), item(2, [at + picture.length, half], ...(split ? [[second, block.length - half] as [number, number]] : [])), item(3, [at + picture.length + half, words.length])))
  }
  const from = ftyp.length + meta(0).length + 8
  return Buffer.concat([ftyp, meta(from), box('mdat', picture, block.subarray(0, half), words, block.subarray(half))])
}
const exifIn = (file: Buffer) => { const at = file.indexOf('Exif\0\0MM') < 0 ? file.indexOf('Exif\0\0II') : file.indexOf('Exif\0\0MM'); return file.subarray(at + 6) }
const KEPT = [7, 16, 17, 29]

function cleaned(file: Buffer) {
  const before = Buffer.from(file), out = withoutPlace(file)
  expect(file.equals(before), 'what it was given is left alone').toBe(true)
  expect(out.length).toBe(file.length)
  // Once more changes nothing, as after a hub that stopped in the middle.
  expect(withoutPlace(out)).toBe(out)
  return out
}

let plain: { jpeg: Buffer; png: Buffer; webp: Buffer }
beforeAll(async () => {
  const picture = () => sharp({ create: { width: 64, height: 48, channels: 3, background: '#246' } })
  plain = { jpeg: await picture().jpeg().toBuffer(), png: await picture().png().toBuffer(), webp: await picture().webp().toBuffer() }
})
const pixels = (b: Buffer) => sharp(b).raw().toBuffer()

describe.each(['MM', 'II'] as const)('%s', (order) => {
  test('a JPEG: the place goes, the time, the direction and how it is held stay, and so does every pixel', async () => {
    const file = inJpeg(plain.jpeg, segment(0xe1, 'Exif\0\0', exif(order)), segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0', PLACED))
    expect(gps(exifIn(file))).toEqual([1, 2, 3, 4, 5, 6, 7, 16, 17, 28, 29, 31])
    const out = cleaned(file)
    expect(gps(exifIn(out))).toEqual(KEPT)
    for (const said of ['Pierville', 'made-up pier', '51,30']) expect(out.includes(said), said).toBe(false)
    for (const said of [...STAYS, 'Made-up Phone', '2026:07:01 10:11:12', 'made-up notes']) expect(out.includes(said), said).toBe(true)
    expect((await sharp(out).metadata()).orientation).toBe(6)
    expect((await pixels(out)).equals(await pixels(file))).toBe(true)
  })

  test('HEIC, also with its words in two pieces', () => {
    for (const split of [false, true]) {
      const file = heic(exif(order), PLACED, split), out = cleaned(file)
      expect(LEFT.test(out.toString('latin1'))).toBe(false)
      for (const said of STAYS) expect(out.includes(said), said).toBe(true)
      if (!split) expect(gps(exifIn(out))).toEqual(KEPT)
    }
  })

  test('PNG and WebP', async () => {
    const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([u32(data.length), body, u32(zlib.crc32(body))]) }
    const text = (type: string, ...parts: Array<string | Buffer>) => chunk(type, Buffer.concat(parts.map((x) => (typeof x === 'string' ? Buffer.from(x, 'latin1') : x))))
    const profile = `\nexif\n    ${exif(order).length + 6}\n${Buffer.concat([Buffer.from('Exif\0\0'), exif(order)]).toString('hex').replace(/(.{72})/g, '$1\n')}\n`
    const cut = 33, file = Buffer.concat([plain.png.subarray(0, cut), chunk('eXIf', exif(order)), text('iTXt', 'XML:com.adobe.xmp\0\0\0\0\0', PLACED), text('iTXt', 'XML:com.adobe.xmp\0\x01\0\0\0', zlib.deflateSync(PLACED)), text('zTXt', 'Raw profile type exif\0\0', zlib.deflateSync(profile)), text('tEXt', 'Comment\0City of lamps'), plain.png.subarray(cut)])
    const out = cleaned(file)
    for (let at = 8; at < out.length; at += 12 + out.readUInt32BE(at)) expect(out.readUInt32BE(at + 8 + out.readUInt32BE(at)), 'its sum').toBe(zlib.crc32(out.subarray(at + 4, at + 8 + out.readUInt32BE(at))))
    expect(gps(out.subarray(out.indexOf('eXIf') + 4))).toEqual(KEPT)
    expect(LEFT.test(out.toString('latin1'))).toBe(false)
    expect(out.includes('zTXt')).toBe(false)
    for (const said of STAYS) expect(out.includes(said), said).toBe(true)
    expect((await pixels(out)).equals(await pixels(file))).toBe(true)

    // What tells of it may stand behind the picture too, after thousands of pieces.
    for (const pieces of [1, 2, 3, 700, 5000]) {
      const long = Buffer.concat([plain.png.subarray(0, cut), ...Array.from({ length: pieces }, () => chunk('IDAT', Buffer.alloc(40, 3))), chunk('IDAT', Buffer.alloc(9)), chunk('eXIf', exif(order)), chunk('IEND', Buffer.alloc(0))]), done = cleaned(long)
      expect(gps(done.subarray(done.indexOf('eXIf') + 4)), `${pieces}`).toEqual(KEPT)
    }

    const riff = (...parts: Buffer[]) => { const all = Buffer.concat([Buffer.from('WEBP'), ...parts]), head = Buffer.from('RIFF\0\0\0\0'); head.writeUInt32LE(all.length, 4); return Buffer.concat([head, all]) }
    const piece = (type: string, data: Buffer) => { const head = Buffer.alloc(8); head.write(type); head.writeUInt32LE(data.length, 4); return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]) }
    const wide = Buffer.alloc(10); wide[0] = 0x0c; wide.writeUIntLE(63, 4, 3); wide.writeUIntLE(47, 7, 3)
    const web = riff(piece('VP8X', wide), plain.webp.subarray(12), piece('EXIF', exif(order)), piece('XMP ', Buffer.from(PLACED))), clean = cleaned(web)
    expect(gps(clean.subarray(clean.indexOf('EXIF') + 8))).toEqual(KEPT)
    expect(LEFT.test(clean.toString('latin1'))).toBe(false)
    expect((await pixels(clean)).equals(await pixels(web))).toBe(true)
  })

  test('a raw photo', () => {
    const file = exif(order, { xmp: PLACED }), out = cleaned(file)
    expect(gps(out)).toEqual(KEPT)
    expect(LEFT.test(out.toString('latin1'))).toBe(false)
  })
})

test('a photo without a place is the same file, and one that knew only the place keeps no list of nothing', () => {
  const none = inJpeg(plain.jpeg, segment(0xe1, 'Exif\0\0', exif('MM', { place: false })))
  expect(withoutPlace(none)).toBe(none)
  expect(gps(exifIn(cleaned(inJpeg(plain.jpeg, segment(0xe1, 'Exif\0\0', exif('MM', { kept: false }))))))).toEqual([])
  expect(exifIn(withoutPlace(inJpeg(plain.jpeg, segment(0xe1, 'Exif\0\0', exif('MM', { kept: false }))))).readUInt16BE(8), 'entries of the first list').toBe(4)
})

test('Android: the short film behind the picture, and a second picture, lose it too', () => {
  const said = XMP('', ' GCamera:MotionPhoto="1"'), short = film(androidMoov(), 'mp42')
  const file = Buffer.concat([inJpeg(plain.jpeg, segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0', said)), short]), out = cleaned(file)
  expect(out.includes('+51.5057')).toBe(false)
  expect(out.includes('Phone 9')).toBe(true)
  const samsung = Buffer.concat([plain.jpeg, Buffer.from('MotionPhoto_Data'), short, Buffer.from('SEFH....SEFT')])
  expect(cleaned(samsung).includes('+51.5057')).toBe(false)

  const second = inJpeg(plain.jpeg, segment(0xe1, 'Exif\0\0', exif('II')))
  const mpf = (offset: number) => segment(0xe2, 'MPF\0', 'II*\0\x08\0\0\0', Buffer.from([1, 0, 0x02, 0xb0, 7, 0, 32, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 0]), Buffer.alloc(16), (() => { const b = Buffer.alloc(16); b.writeUInt32LE(second.length, 4); b.writeUInt32LE(offset, 8); return b })())
  const first = inJpeg(plain.jpeg, mpf(0)), both = Buffer.concat([inJpeg(plain.jpeg, mpf(first.length - 10)), second])
  expect(gps(exifIn(cleaned(both)))).toEqual(KEPT)
})

test('films: an iPhone\'s and an Android\'s, the index behind or before, and a photo of its own with a film in it', () => {
  for (const moov of [iphoneMoov(), androidMoov()]) for (const file of [film(moov), Buffer.concat([box('ftyp', 'mp42', u32(0)), moov, box('mdat', Buffer.alloc(3000, 5))])]) {
    const out = cleaned(file), text = out.toString('latin1')
    expect(text).not.toMatch(/51\.5057|Pierville|quicktime\.location/)
    expect(text).toMatch(/2026-07-01T10:11:12\+0100|Phone 9/)
    expect(out.subarray(out.indexOf('mdat'), out.indexOf('mdat') + 2900).equals(file.subarray(file.indexOf('mdat'), file.indexOf('mdat') + 2900))).toBe(true)
  }
  const moving = Buffer.concat([heic(exif('II'), PLACED), box('mpvd', film(androidMoov(), 'mp42'))])
  expect(cleaned(moving).toString('latin1')).not.toMatch(/51\.5057|51,30/)
})

test('damaged and cut-off files: never an error, never longer or shorter, and what could be read of them is done', () => {
  const all = [inJpeg(plain.jpeg, segment(0xe1, 'Exif\0\0', exif('MM')), segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0', PLACED)), heic(exif('II'), PLACED), film(iphoneMoov()), film(androidMoov()), exif('II', { xmp: PLACED })]
  let s = 7
  const upTo = (n: number) => (s = (s * 48271) % 2147483647) % n
  for (const file of all) for (let i = 0; i < 400; i++) {
    const hurt = Buffer.from(file.subarray(0, i % 2 ? file.length : upTo(file.length)))
    for (let k = i % 2 ? 1 + upTo(6) : 0; k > 0 && hurt.length; k--) hurt[upTo(Math.min(hurt.length, 1500))] = upTo(256)
    expect(withoutPlace(hurt).length).toBe(hurt.length)
  }
  // Cut behind its words, as a line that broke leaves it.
  const cut = all[0]!.subarray(0, all[0]!.length - 200)
  expect(gps(exifIn(cleaned(cut)))).toEqual(KEPT)
  // Lists that point at themselves, and lengths no file has.
  const round = Buffer.from(exif('II')); round.writeUInt32LE(8, 8 + 2 + round.readUInt16LE(8) * 12)
  expect(withoutPlace(round)).toBe(round)
  for (const text of ['', 'hello', '\xff\xd8\xff', '\x89PNG\r\n\x1a\n', 'II*\0\xff\xff\xff\xff', 'RIFF\xff\xff\xff\xffWEBPEXIF\xff\xff\xff\xff', '\xff\xff\xff\xffftyp']) { const b = Buffer.from(text, 'latin1'); expect(withoutPlace(b)).toBe(b) }
})

test('a list without the word where the next one is, as piexif writes it: all of the place goes, and what stays is whole', () => {
  // The values stand right behind the entries.
  const row = (tag: number, type: number, n: number, value: Buffer | number) => Buffer.concat([u16(tag), u16(type), u32(n), typeof value === 'number' ? u32(value) : value])
  const tiffOf = (...places: Array<(at: number) => [Buffer, Buffer?]>) => {
    const from = 8 + 2 + 12 + 4, rows: Buffer[] = [], values: Buffer[] = []
    for (const one of places) { const [entry, value] = one(from + 2 + places.length * 12 + Buffer.concat(values).length); rows.push(entry); if (value) values.push(value) }
    return Buffer.concat([Buffer.from('MM\0*'), u32(8), u16(1), row(0x8825, 4, 1, from), u32(0), u16(places.length), ...rows, ...values])
  }
  const degrees = Buffer.concat([PLACES[0]!, 1, PLACES[1]!, 1, PLACES[2]!, 100].map(u32)), time = Buffer.concat([10, 1, 11, 1, 12, 1].map(u32))
  const latitude = cleaned(inJpeg(plain.jpeg, segment(0xe1, 'Exif\0\0', tiffOf(() => [row(1, 2, 2, Buffer.from('N\0\0\0'))], (at) => [row(2, 5, 3, at), degrees], (at) => [row(7, 5, 3, at), time]))))
  expect(gps(exifIn(latitude))).toEqual([7])
  expect([latitude.includes(degrees.subarray(0, 8)), latitude.includes(degrees.subarray(8)), latitude.includes(time)]).toEqual([false, false, true])
  const first = cleaned(inJpeg(plain.jpeg, segment(0xe1, 'Exif\0\0', tiffOf((at) => [row(7, 5, 3, at), time], () => [row(19, 2, 2, Buffer.from('N\0\0\0'))]))))
  expect([gps(exifIn(first)), first.includes(time)]).toEqual([[7], true])
  // And one that ends with its entries.
  const inline = cleaned(inJpeg(plain.jpeg, segment(0xe1, 'Exif\0\0', tiffOf(() => [row(1, 2, 2, Buffer.from('N\0\0\0'))], () => [row(16, 2, 2, Buffer.from('T\0\0\0'))]))))
  expect(gps(exifIn(inline))).toEqual([16])
})

test('a file made to hold the hub does so for a few seconds at the most', () => {
  const chunk = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat([Buffer.from(type), ...parts]); return Buffer.concat([u32(body.length - 4), body, u32(zlib.crc32(body))]) }
  const png = (...chunks: Buffer[]) => Buffer.concat([plain.png.subarray(0, 33), ...chunks, chunk('IEND')])
  const open = chunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0'), Buffer.from('<photoshop:City> '.repeat(400_000)))
  const packed = chunk('zTXt', Buffer.from('Raw profile type xmp\0\0'), zlib.deflateSync(Buffer.concat([Buffer.from('\nxmp\n 5\n'), Buffer.alloc(15.9e6, 0x33)])))
  const pieces = Buffer.concat([box('ftyp', 'heic', u32(0)), box('meta', u32(0), box('iinf', u32(0), u16(1), box('infe', Buffer.from([2, 0, 0, 1]), u16(1), u16(0), 'Exif\0')), box('iloc', Buffer.alloc(6), u16(60_000), Buffer.concat(Array.from({ length: 60_000 }, () => Buffer.from([0, 2, 0, 0, 255, 255])))))])
  for (const file of [png(open), png(...Array.from({ length: 200 }, () => packed)), pieces]) {
    const from = performance.now()
    expect(withoutPlace(file).length).toBe(file.length)
    expect(performance.now() - from).toBeLessThan(6000)
  }
}, 120_000)

test('words made to be slow to read are not', () => {
  const file = inJpeg(plain.jpeg, ...Array.from({ length: 40 }, (_, i) => segment(0xe1, 'http://ns.adobe.com/xmp/extension/\0', 'F'.repeat(32), u32(0), u32(i * 60_000), ' <photoshop:City> photoshop:City="'.repeat(1700))))
  const from = performance.now()
  withoutPlace(file)
  expect(performance.now() - from).toBeLessThan(3000)
})

test('written by other programs, and read by them', async () => {
  const place = { IFD0: { Make: 'Made-up' }, IFD2: { DateTimeOriginal: '2026:07:01 10:11:12' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 1234/100', GPSLongitudeRef: 'W', GPSLongitude: '7/1 39/1 4321/100', GPSDateStamp: '2026:07:01' } }
  const picture = () => sharp({ create: { width: 64, height: 48, channels: 3, background: '#246' } }).withExif(place)
  for (const [name, file] of Object.entries({ jpeg: await picture().jpeg().toBuffer(), png: await picture().png().toBuffer(), webp: await picture().webp().toBuffer(), avif: await picture().avif().toBuffer() })) {
    const read = async (b: Buffer) => { const e = (await sharp(b).metadata()).exif!; return e.subarray(e.toString('latin1', 0, 4) === 'Exif' ? 6 : 0) }
    expect(gps(await read(file)), name).toEqual(expect.arrayContaining([1, 2, 3, 4, 29]))
    const out = cleaned(file), after = await read(out)
    expect(gps(after).filter((t) => t < 7 && t > 0), name).toEqual([])
    expect(gps(after), name).toContain(29)
    expect(after.includes('2026:07:01 10:11:12'), name).toBe(true)
    expect((await pixels(out)).equals(await pixels(file)), name).toBe(true)
  }
}, 30_000)

test.skipIf(!ffmpeg)('films of ffmpeg\'s, read by it', async () => {
  for (const [name, more] of [['a.mp4', ['-metadata', `location=${HERE}`]], ['b.mov', ['-metadata', `location=${HERE}`]], ['c.mov', ['-movflags', 'use_metadata_tags', '-metadata', `com.apple.quicktime.location.ISO6709=${HERE}`, '-metadata', 'com.apple.quicktime.make=Made-up']]] as const) {
    const file = path.join(dir, name), probe = () => execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags:stream=codec_name,nb_frames', '-of', 'json', file]).toString(), frames = () => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'framemd5', '-']).toString()
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=10:duration=1', '-c:v', 'mpeg4', '-metadata', 'creation_time=2026-07-01T10:11:12Z', ...more, file])
    expect(probe(), name).toContain('51.5057')
    const [size, seen] = [fs.statSync(file).size, frames()]
    expect(await takePlaceOut(file, name)).toBe(true)
    expect(probe(), name).not.toMatch(/51\.5057|location/)
    if (name === 'c.mov') expect(probe()).toContain('Made-up')
    expect([fs.statSync(file).size, frames()]).toEqual([size, seen])
  }
}, 30_000)

test('a file that was here before under another name keeps what it has', async () => {
  const old = path.join(dir, 'old.jpg'), again = path.join(dir, 'again'), file = inJpeg(plain.jpeg, segment(0xe1, 'Exif\0\0', exif('MM')))
  fs.writeFileSync(old, file)
  fs.linkSync(old, again)
  expect(await takePlaceOut(again, 'again')).toBe(true)
  expect(fs.readFileSync(old).equals(file)).toBe(true)
  expect(gps(exifIn(fs.readFileSync(again)))).toEqual(KEPT)
})

test('one that cannot be read whole is told of once, and comes in as it is', async () => {
  const said = vi.spyOn(console, 'warn').mockImplementation(() => {}), file = path.join(dir, 'hurt.jpg'), hurt = Buffer.from('\xff\xd8\xff\xe1\xff\xffExif\0\0MM', 'latin1')
  fs.writeFileSync(file, hurt)
  try {
    expect(await takePlaceOut(file, 'file 7')).toBe(false)
    expect(said.mock.calls).toEqual([[expect.stringMatching(/^\[files\] file 7: .*a place may still be in it$/)]])
    expect(fs.readFileSync(file).equals(hurt)).toBe(true)
  } finally { said.mockRestore() }
})

test('at the hub: what a person uploads whole or in parts, a bot\'s file and a picture of oneself', async () => {
  const t = await startTestHub()
  try {
    const hub: Hub = t.hub, me = await pairedDevice(hub, 'phone'), file = inJpeg(plain.jpeg, segment(0xe1, 'Exif\0\0', exif('MM')))
    const saved = await hub.attachments.save({ id: '1001', filename: 'a.jpg', contentType: 'image/jpeg', data: file, uploadedBy: 'bot' })
    expect(gps(exifIn(fs.readFileSync(hub.attachments.fileOf(saved))))).toEqual(KEPT)
    const parts = hub.attachments.parts, { Readable } = await import('node:stream'), about = { device: 'phone-1', hubOwner: true, key: 'photo-key-1', size: file.length, filename: 'b.jpg', type: 'image/jpeg' }
    const { id } = await parts.begin(about)
    // It breaks off in the middle of its words, and goes on from there.
    await parts.part(id, 'phone-1', 0, Readable.from([file.subarray(0, 90)]) as never)
    expect((await parts.begin(about)).have).toBe(90)
    await parts.part(id, 'phone-1', 90, Readable.from([file.subarray(90)]) as never)
    const { saved: whole } = await parts.done(id, 'phone-1')
    expect(whole!.size).toBe(file.length)
    expect(gps(exifIn(fs.readFileSync(hub.attachments.fileOf(whole!))))).toEqual(KEPT)
    expect(await hub.attachments.whole(whole!)).toBe(true)
    await me.fetch('/client/me/avatar', { method: 'PUT', body: new Uint8Array(file), headers: { 'content-type': 'image/jpeg' } }).then((r) => expect(r.status).toBeLessThan(300))
    const media = path.join(path.dirname(hub.attachments.dir), 'media')
    const mine = fs.existsSync(media) ? fs.readdirSync(media, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath, e.name))).filter((b) => b.length === file.length) : []
    expect(mine.map((b) => gps(exifIn(b)))).toEqual([KEPT])
  } finally { await t.cleanup() }
}, 60_000)
