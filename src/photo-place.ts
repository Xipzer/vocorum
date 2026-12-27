// Where a photo or film was taken goes out of it as it comes in, before anybody or any agent gets it. A phone writes it into
// every one. It is blanked where it stands: the file keeps its length, no picture is encoded again, and the time, the direction
// and all the rest stay. Only the few bytes that tell of the file are read, so a film of any size takes no longer.
import fs from 'node:fs'
import zlib from 'node:zlib'

type Span = { at: number; len: number }
type Change = { at: number; bytes: Buffer }
const bad = (what: string): never => { throw new Error(what) }
// The hub stands still while a file is read. One of a phone takes a millisecond; one made to be slow is left at this.
const LIMIT_MS = 3000, MOST = 50_000
let until = 0
const inTime = () => { if (performance.now() > until) bad('it takes too long') }

/** Some bytes of the file that belong together, wherever they stand. What is put there is kept until all is read. */
class Part {
  readonly size: number
  constructor(private readonly from: (at: number, len: number) => Buffer, private readonly changes: Change[], private readonly spans: Span[]) {
    this.size = spans.reduce((sum, { len }) => sum + len, 0)
  }
  private *over(at: number, len: number) {
    inTime()
    if (at < 0 || len < 0 || at + len > this.size) bad(`${len} bytes at ${at} of ${this.size}`)
    let before = 0
    for (const span of this.spans) {
      const start = Math.max(at, before), end = Math.min(at + len, before + span.len)
      if (start < end) yield { at: span.at + start - before, len: end - start }
      before += span.len
    }
  }
  read(at: number, len: number) {
    if (len > 16e6) bad(`${len} bytes at once`)
    return Buffer.concat([...this.over(at, len)].map((span) => this.from(span.at, span.len)))
  }
  put(at: number, bytes: Buffer) {
    let done = 0
    if (this.changes.length > MOST) bad('too many places')
    for (const span of this.over(at, bytes.length)) {
      this.changes.push({ at: span.at, bytes: bytes.subarray(done, done + span.len) })
      done += span.len
    }
  }
  sub(at: number, len = this.size - at) {
    return new Part(this.from, this.changes, [...this.over(at, len)])
  }
  joined(parts: Part[]) {
    return new Part(this.from, this.changes, parts.flatMap(({ spans }) => spans))
  }
  text(at: number, len: number) {
    return this.read(at, len).toString('latin1')
  }
}
const spaces = (n: number) => Buffer.alloc(n, 0x20)

// --- Exif: a TIFF in a photo, and a raw photo itself

const GPS = 0x8825, EXIF = 0x8769, XMP_TAG = 700, SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8]
// Latitude, longitude, height, those of where he was going, the name of the place, and how exact it is.
const PLACE = new Set([1, 2, 3, 4, 5, 6, 19, 20, 21, 22, 28, 31])

function tiff(p: Part) {
  const order = p.text(0, 2), little = order === 'II'
  if (!little && order !== 'MM') bad('no TIFF')
  const u16 = (b: Buffer, at: number) => (little ? b.readUInt16LE(at) : b.readUInt16BE(at))
  const u32 = (b: Buffer, at: number) => (little ? b.readUInt32LE(at) : b.readUInt32BE(at))
  if (u16(p.read(2, 2), 0) !== 42) bad('no TIFF')
  const list = (at: number) => {
    const count = u16(p.read(at, 2), 0), rows = at + 2 + count * 12, raw = p.read(at + 2, Math.min(count * 12 + 4, p.size - at - 2))
    const entries = Array.from({ length: count }, (_, i) => {
      const e = raw.subarray(i * 12, i * 12 + 12), len = (SIZES[u16(e, 2)] ?? 0) * u32(e, 4)
      return { raw: e, tag: u16(e, 0), value: u32(e, 8), at: len > 4 ? u32(e, 8) : at + 2 + i * 12 + 8, len, apart: len > 4 }
    })
    // Some programs (piexif) leave out the four bytes behind the entries that say where the next list is: values stand there.
    const next = raw.length < count * 12 + 4 || entries.some((e) => e.apart && e.at >= rows && e.at < rows + 4) ? raw.subarray(0, 0) : raw.subarray(count * 12)
    return { at, end: rows + next.length, entries, next }
  }
  // It closes up: a place of zeros would be a place too, in the sea off Africa.
  const close = ({ at, entries, next }: ReturnType<typeof list>, stays: typeof entries) => {
    const count = Buffer.alloc(2)
    if (little) count.writeUInt16LE(stays.length)
    else count.writeUInt16BE(stays.length)
    p.put(at, Buffer.concat([count, ...stays.map((e) => e.raw), next, Buffer.alloc((entries.length - stays.length) * 12)]))
  }
  const lists = [], seen = new Set<number>()
  for (let at = u32(p.read(4, 4), 0); at && lists.length < 8; at = lists.at(-1)!.next.length ? u32(lists.at(-1)!.next, 0) : 0) {
    if (seen.has(at)) bad('a TIFF that goes round')
    seen.add(at)
    lists.push(list(at))
  }
  for (const e of lists.flatMap(({ entries }) => entries)) if (e.tag === XMP_TAG && e.len) xmp(p.sub(e.at, e.len))
  for (const pointer of lists.flatMap(({ entries }) => entries.filter((e) => e.tag === GPS))) {
    const gps = list(pointer.value), goes = gps.entries.filter((e) => PLACE.has(e.tag)), stays = gps.entries.filter((e) => !PLACE.has(e.tag))
    if (!goes.length) continue
    // Of a value that something else is written over too, only the word that it is the place goes.
    const others = [...lists, ...lists.flatMap(({ entries }) => entries.filter((e) => e.tag === EXIF)).map((e) => list(e.value))]
    const kept = [{ at: 0, end: 8 }, gps, ...others, ...[...others, { entries: stays }].flatMap(({ entries }) => entries.filter((e) => e.apart).map((e) => ({ at: e.at, end: e.at + e.len })))]
    for (const e of goes) if (e.apart && e.at + e.len <= p.size && !kept.some((k) => e.at < k.end && k.at < e.at + e.len)) p.put(e.at, Buffer.alloc(e.len))
    close(gps, stays)
    // A list of nothing is no list: the word of it goes too.
    const over = stays.length ? undefined : lists.find(({ entries }) => entries.includes(pointer))
    if (over) close(over, over.entries.filter((e) => e !== pointer))
  }
}

// --- XMP: the same once more in words

const COORDINATES = String.raw`[\w-]+:(?:GPS(?:Dest)?(?:Latitude|Longt?itude)(?:Ref)?|GPSAltitude(?:Ref)?|GPSAreaInformation|GPSHPositioningError|(?:Absolute|Relative)Altitude)`
const NAMES = String.raw`photoshop:(?:City|State|Country)|Iptc4xmpCore:(?:Location|CountryCode)|Iptc4xmpExt:(?:LocationCreated|LocationShown)`
const WRITTEN = new RegExp(String.raw`(?<=\s)(?:${COORDINATES}|${NAMES})\s*=\s*(?:"[^"]*"|'[^']*')`, 'gi')
const NAMED = new RegExp(`^(?:${COORDINATES}|${NAMES})$`, 'i')

/** Where it stands in such a text, in one go through it. */
function* placesIn(text: string): Generator<Span> {
  for (const found of text.matchAll(WRITTEN)) yield { at: found.index, len: found[0].length }
  const open = new Map<string, number>()
  for (const { index, 0: tag, 1: ends, 2: name } of text.matchAll(/<(\/?)([\w.-]+:[\w-]+)(?=[\s/>])[^<>]*>/g)) {
    if (!NAMED.test(name!)) continue
    if (!ends && !tag.endsWith('/>')) { if (!open.has(name!)) open.set(name!, index); continue }
    const from = ends ? open.get(name!) : index
    if (from !== undefined) yield { at: from, len: index + tag.length - from }
    if (ends) open.delete(name!)
  }
}

function xmp(p: Part) {
  const text = p.text(0, p.size)
  if (text.includes('\0')) {
    if (!placesIn(text.replaceAll('\0', '')).next().done) p.put(0, spaces(p.size))
    return
  }
  for (const { at, len } of placesIn(text)) p.put(at, spaces(len))
}

// IPTC, older than both: the place's name, from a program for photos.
function iptc(p: Part) {
  const b = p.read(0, p.size)
  for (let at = 0; at + 12 <= b.length && b.toString('latin1', at, at + 4) === '8BIM';) {
    const id = b.readUInt16BE(at + 4), name = 1 + b[at + 6]!, from = at + 6 + name + (name % 2) + 4
    const len = b.readUInt32BE(from - 4)
    for (let i = from; id === 0x404 && i + 5 <= from + len && b[i] === 0x1c; i += 5 + b.readUInt16BE(i + 3)) {
      if (b[i + 1] === 2 && [26, 27, 90, 92, 95, 100, 101].includes(b[i + 2]!)) p.put(i + 5, spaces(Math.min(b.readUInt16BE(i + 3), b.length - i - 5)))
    }
    at = from + len + (len % 2)
  }
}

// --- the kinds of file

function jpeg(p: Part) {
  const more: Part[] = [], long: Array<{ at: number; part: Part }> = []
  let film = false, at = 2
  for (let n = 0; ; n++) {
    if (n > 5000) bad('a JPEG without a picture')
    const [ff, mark] = p.read(at, 2)
    if (ff !== 0xff) bad('a JPEG with a hole')
    if (mark === 0xff) { at++; continue }
    if (mark === 0xda || mark === 0xd9) break
    if (mark === 0x01 || (mark! >= 0xd0 && mark! <= 0xd7)) { at += 2; continue }
    const len = p.read(at + 2, 2).readUInt16BE() - 2, from = at + 4
    if (mark === 0xe1 || mark === 0xe2 || mark === 0xed) {
      const said = p.text(from, Math.min(len, 80)), to = said.indexOf('\0') + 1
      if (said.startsWith('Exif\0')) tiff(p.sub(from + 6, len - 6))
      else if (said.startsWith('http://ns.adobe.com/xap/1.0/\0')) {
        const part = p.sub(from + to, len - to)
        film ||= /MotionPhoto|MicroVideo/.test(part.text(0, part.size))
        xmp(part)
      } else if (said.startsWith('http://ns.adobe.com/xmp/extension/\0')) long.push({ at: p.read(from + to + 36, 4).readUInt32BE(), part: p.sub(from + to + 40, len - to - 40) })
      else if (said.startsWith('Photoshop 3.0\0')) iptc(p.sub(from + to, len - to))
      else if (said.startsWith('MPF\0')) more.push(...pictures(p, from + 4, len - 4))
    }
    at = from + len
  }
  // One text, cut where a part of the file was full.
  if (long.length) xmp(p.joined(long.sort((a, b) => a.at - b.at).map(({ part }) => part)))
  for (const one of more) if (one.text(0, 2) === '\xff\xd8') jpeg(one)
  // Android puts a short film behind the picture.
  if (film || (p.size > 8 && p.text(p.size - 4, 4) === 'SEFT')) behind(p, at)
}

// Those behind the first (MPF): for bright screens, or from a second lens.
function pictures(p: Part, from: number, len: number) {
  const b = p.read(from, len), little = b.toString('latin1', 0, 2) === 'II', found: Part[] = []
  const u16 = (at: number) => (little ? b.readUInt16LE(at) : b.readUInt16BE(at)), u32 = (at: number) => (little ? b.readUInt32LE(at) : b.readUInt32BE(at))
  const list = u32(4), count = u16(list)
  for (let i = 0; i < count; i++) {
    const e = list + 2 + i * 12
    if (u16(e) !== 0xb002) continue
    for (let at = u32(e + 8), end = at + u32(e + 4); at + 16 <= end; at += 16) {
      const size = u32(at + 4), offset = u32(at + 8)
      if (offset && from + offset + size <= p.size) found.push(p.sub(from + offset, size))
    }
  }
  return found
}

function behind(p: Part, from: number) {
  const STEP = 1 << 20
  for (let at = from; at < p.size; at += STEP) {
    const b = p.read(at, Math.min(STEP + 8, p.size - at))
    for (let i = b.indexOf('ftyp', 0, 'latin1'); i >= 0 && i < STEP + 4; i = b.indexOf('ftyp', i + 4, 'latin1')) {
      if (i < 4 || b.readUInt32BE(i - 4) > 256 || b.readUInt32BE(i - 4) < 16) continue
      return boxes(p.sub(at + i - 4), true)
    }
  }
}

function png(p: Part) {
  for (let at = 8, n = 0; at + 12 <= p.size; n++) {
    if (n > 100_000) bad('a PNG without an end')
    const head = p.read(at, 8), len = head.readUInt32BE(), type = head.toString('latin1', 4)
    if (type === 'IEND') return
    // In one piece with its sum, so that it is never half changed.
    const changes: Change[] = [], chunk = () => new Part((x, y) => p.read(at + x, y), changes, [{ at: 4, len: 4 + len }])
    if (type === 'eXIf') tiff(chunk().sub(4))
    else if (type === 'iTXt' || type === 'zTXt' || type === 'tEXt') words(chunk(), type)
    if (changes.length) {
      const all = p.read(at + 4, len + 4)
      for (const change of changes) change.bytes.copy(all, change.at - 4)
      const sum = Buffer.alloc(4)
      sum.writeUInt32BE(zlib.crc32(all))
      p.put(at + 4, Buffer.concat([all, sum]))
    }
    at += 12 + len
    // The picture itself, thousands of pieces of one length: on to the last of them in a few steps.
    if (type !== 'IDAT') continue
    const more = (i: number) => at + i * (12 + len) + 8 <= p.size && p.read(at + i * (12 + len), 8).equals(head)
    let step = 1
    while (more(step - 1)) step *= 2
    for (let left = step / 2; left >= 1; left /= 2) if (more(left - 1)) at += left * (12 + len)
  }
}

function words(chunk: Part, type: string) {
  const name = chunk.text(4, Math.min(80, chunk.size - 4)).split('\0')[0]!
  const own = name === 'XML:com.adobe.xmp'
  if (!own && !/^Raw profile type (exif|APP1|xmp)$/i.test(name)) return
  const b = chunk.read(4, chunk.size - 4), after = name.length + 1
  // iTXt: packed or not, how, a language, the name in it.
  const from = type === 'tEXt' ? after : type === 'zTXt' ? after + 1 : b.indexOf(0, b.indexOf(0, after + 2) + 1) + 1
  const packed = type === 'zTXt' || (type === 'iTXt' && b[after] === 1)
  if (!packed && own) return xmp(chunk.sub(4 + from))
  let said = packed ? zlib.inflateSync(b.subarray(from), { maxOutputLength: 16e6 }) : b.subarray(from)
  // ImageMagick writes them as the letters of their bytes, after a line with the name and one with how many.
  if (!own) said = Buffer.from(/\n\s*\w+\n\s*\d+\n([\s\S]*)/.exec(said.toString('latin1'))?.[1]?.replace(/\s/g, '') ?? '', 'hex')
  const start = said.indexOf('Exif\0\0', 0, 'latin1'), at = start < 0 ? 0 : start + 6, changes: Change[] = []
  const all = new Part((x, y) => said.subarray(x, x + y), changes, [{ at: 0, len: said.length }])
  if (/^(II|MM)/.test(said.toString('latin1', at, at + 2))) tiff(all.sub(at))
  else xmp(all)
  // Packed again it would have another length: all of this text goes, as one that is empty.
  if (changes.length) {
    chunk.put(0, Buffer.from('tEXt'))
    chunk.put(4 + after, spaces(b.length - after))
  }
}

function webp(p: Part) {
  for (let at = 12; at + 8 <= p.size;) {
    const head = p.read(at, 8), type = head.toString('latin1', 0, 4), len = head.readUInt32LE(4)
    if (type === 'EXIF' && len > 8) {
      const from = p.text(at + 8, 6) === 'Exif\0\0' ? 6 : 0
      tiff(p.sub(at + 8 + from, len - from))
    }
    if (type === 'XMP ') xmp(p.sub(at + 8, len))
    at += 8 + len + (len % 2)
  }
}

// --- films, and the photos made like them (HEIC, AVIF)

type Box = { type: string; at: number; from: number; body: Part }
function* within(p: Part, from = 0): Generator<Box> {
  for (let at = from, n = 0; at + 8 <= p.size; n++) {
    if (n > 50_000) bad('too many boxes')
    const head = p.read(at, 8)
    let len = head.readUInt32BE(), start = 8
    if (len === 1) { len = Number(p.read(at + 8, 8).readBigUInt64BE()); start = 16 }
    // To the end of the file; and in a film of QuickTime's a list may end with a zero.
    else if (len === 0) { if (head.readUInt32BE(4) === 0) return; len = p.size - at }
    if (len < start || at + len > p.size) bad(`a box of ${len} bytes where ${p.size - at} are left`)
    yield { type: head.toString('latin1', 4), at, from: at + start, body: p.sub(at + start, len - start) }
    at += len
  }
}
const XMP_UUID = 'be7acfcb97a942e89c71999491e3afac'

function boxes(p: Part, film = false) {
  for (const { type, body } of within(p)) {
    if (type === 'moov') moov(body)
    else if (type === 'meta' && !film) items(p, body)
    // Samsung's HEIC with a short film in it.
    else if (type === 'mpvd') boxes(body, true)
    else if (type === 'uuid' && body.size > 16 && body.read(0, 16).toString('hex') === XMP_UUID) xmp(body.sub(16))
  }
}

function moov(p: Part) {
  for (const { type, body } of within(p)) {
    if (type === 'udta') udta(body)
    else if (type === 'meta') keys(body)
    else if (type === 'trak') moov(body)
    else if (type === 'uuid' && body.size > 16 && body.read(0, 16).toString('hex') === XMP_UUID) xmp(body.sub(16))
  }
}
// A box nobody reads.
const free = (p: Part, { at, body }: Box) => { p.put(at + 4, Buffer.from('free')); body.put(0, Buffer.alloc(body.size)) }
function udta(p: Part) {
  for (const box of within(p)) {
    if (box.type === '\xa9xyz' || box.type === 'loci') free(p, box)
    else if (box.type === 'XMP_') xmp(box.body)
    else if (box.type === 'meta') keys(box.body)
  }
}
// QuickTime's list: the names of what is known of the film, then a value for each by its number.
function keys(meta: Part) {
  const inner = [...within(meta, meta.size >= 8 && /^[a-z]{4}$/.test(meta.text(4, 4)) ? 0 : 4)], named = inner.find((b) => b.type === 'keys'), list = inner.find((b) => b.type === 'ilst')
  const place = new Set<number>()
  let n = 0
  if (named) for (const { body } of within(named.body, 8)) {
    n++
    const name = body.text(0, Math.min(body.size, 200)), start = 'com.apple.quicktime.'
    if (!name.startsWith(`${start}location.`)) continue
    place.add(n)
    // The names keep their count, for the values go by it.
    body.put(start.length, Buffer.from('blanked_'))
  }
  if (!list) return
  for (const box of within(list.body)) {
    if (box.type === '\xa9xyz') free(list.body, box)
    else if (place.has(Buffer.from(box.type, 'latin1').readUInt32BE())) for (const { type, body } of within(box.body)) {
      if (type === 'data' && body.size > 8) body.put(8, body.read(0, 4).readUInt32BE() === 1 ? spaces(body.size - 8) : Buffer.alloc(body.size - 8))
    }
  }
}

// HEIC and AVIF: what each piece is stands in one list, where it stands in another.
function items(file: Part, meta: Part) {
  const inner = [...within(meta, 4)], of = (type: string) => inner.find((b) => b.type === type)?.body
  const iinf = of('iinf'), iloc = of('iloc'), idat = of('idat')
  if (!iinf || !iloc) return
  const wanted = new Map<number, 'exif' | 'xmp'>()
  for (const { type, body } of within(iinf, iinf.read(0, 1)[0] ? 8 : 6)) {
    if (type !== 'infe') continue
    const b = body.read(0, Math.min(body.size, 300)), version = b[0]!
    if (version < 2) continue
    const wide = version === 2 ? 2 : 4, id = b.readUIntBE(4, wide), at = 4 + wide + 2, kind = b.toString('latin1', at, at + 4)
    if (kind === 'Exif') wanted.set(id, 'exif')
    else if (kind === 'mime' && b.includes('application/rdf+xml')) wanted.set(id, 'xmp')
  }
  if (!wanted.size) return
  const b = iloc.read(0, iloc.size), version = b[0]!
  let at = 4
  const take = (size: number) => { const n = size === 0 ? 0 : size === 8 ? Number(b.readBigUInt64BE(at)) : b.readUIntBE(at, size); at += size; return n }
  const sizes = take(2), [offset, length, base, index] = [sizes >> 12, (sizes >> 8) & 15, (sizes >> 4) & 15, version ? sizes & 15 : 0] as const
  for (let n = take(version < 2 ? 2 : 4); n > 0; n--) {
    const id = take(version < 2 ? 2 : 4), how = version ? take(2) & 15 : 0
    take(2)
    const start = take(base), found: Part[] = [], where = how === 1 ? idat : how === 0 ? file : undefined, kind = wanted.get(id)
    inTime()
    for (let m = take(2); m > 0; m--) {
      take(index)
      const from = start + take(offset), len = take(length)
      if (kind && !where) bad('a photo whose words stand in another piece')
      if (kind) found.push(where!.sub(from, len || where!.size - from))
    }
    if (!kind || !found.length) continue
    const whole = file.joined(found)
    if (kind === 'xmp') xmp(whole)
    else tiff(whole.sub(4 + whole.read(0, 4).readUInt32BE()))
  }
}

// ---

function kindOf(head: Buffer): ((p: Part) => void) | null {
  const is = (text: string, at = 0) => head.toString('latin1', at, at + text.length) === text
  if (is('\xff\xd8\xff')) return jpeg
  if (is('\x89PNG\r\n\x1a\n')) return png
  if (is('RIFF') && is('WEBP', 8)) return webp
  if (is('II*\0') || is('MM\0*')) return tiff
  // Old films of QuickTime's begin with any of these.
  if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].some((type) => is(type, 4))) return boxes
  return null
}

function find(from: (at: number, len: number) => Buffer, size: number): { changes: Change[]; unread?: string } {
  const changes: Change[] = []
  until = performance.now() + LIMIT_MS
  const kind = kindOf(from(0, Math.min(size, 16)))
  if (!kind) return { changes }
  try {
    kind(new Part(from, changes, [{ at: 0, len: size }]))
    return { changes }
  } catch (error) {
    // Each change is right by itself: what was found before it broke off goes too. No file is refused for this.
    return { changes, unread: (error as Error).message }
  }
}

/** The place out of a file that has come whole and has no name yet. True where there was one. */
export async function takePlaceOut(file: string, called: string): Promise<boolean> {
  const found = using(file, 'r', (fd) => {
    const { size, nlink } = fs.fstatSync(fd)
    return { nlink, ...find((at, len) => {
      const b = Buffer.alloc(len)
      return fs.readSync(fd, b, 0, len, at) === len ? b : bad('a file that ends early')
    }, size) }
  })
  if (found.unread) console.warn(`[files] ${called}: not all that tells of it could be read (${found.unread}), so a place may still be in it`)
  if (!found.changes.length) return false
  // Another name of it is a file that was here before: that one stays as it is. (Open, Windows would not let it be replaced.)
  if (found.nlink > 1) {
    const own = `${file}.own`
    try {
      await fs.promises.copyFile(file, own, fs.constants.COPYFILE_FICLONE)
      fs.renameSync(own, file)
    } finally {
      fs.rmSync(own, { force: true })
    }
  }
  using(file, 'r+', (fd) => { for (const { at, bytes } of found.changes) fs.writeSync(fd, bytes, 0, bytes.length, at) })
  return true
}
function using<T>(file: string, how: string, work: (fd: number) => T): T {
  const fd = fs.openSync(file, how)
  try {
    return work(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** The same for a picture in memory: a new one where there was a place in it. */
export function withoutPlace(data: Buffer): Buffer {
  const { changes } = find((at, len) => data.subarray(at, at + len), data.length)
  if (!changes.length) return data
  const out = Buffer.from(data)
  for (const { at, bytes } of changes) bytes.copy(out, at)
  return out
}
