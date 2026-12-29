// Attachment files on disk: <root>/attachments/<id>/<filename>. Message URLs
// are signed like Discord's CDN (`?ex=…&hm=…`), so Kimaki downloads them with
// a plain fetch while nobody can enumerate or guess them, and a leaked link
// stops working after URL_TTL_MS, at the end of that day.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import type http from 'node:http'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { HttpError } from './auth.ts'
import { overLink } from './first-page.ts'
import { PACKED } from './http.ts'
import { takePlaceOut } from './photo-place.ts'
import { previewSize } from './preview-widths.ts'
import { soundFormat, soundWaves } from './sound-waves.ts'
import { UploadParts } from './upload-parts.ts'
import { COPY_TYPE, VIDEO_FORMATS, videoFormat, VideoCopies } from './video-copies.ts'
import { Pages } from './page-parts.ts'
import type { AttachmentRow, HubStore } from './store.ts'
import { cutTo } from './signs.ts'
import { give } from './let-go.ts'

// Sized previews (?width=), like Discord's media proxy: a 4000 px photo shown at
// 400 px need not be decoded at full size by every client. Widths round up to
// a fixed set so the cache stays small; each is made once and kept on disk in
// the attachment's own folder (.previews/, gone with it). The resize runs in a
// short-lived child process, so its decoding memory never stays in the hub.
const PREVIEW_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'])
const PREVIEW_JOBS = 2
const RESIZE = `const [sharpUrl, input, output, width] = process.argv.slice(1)
const sharp = (await import(sharpUrl)).default
sharp.cache(false)
sharp.concurrency(1)
await sharp(input, { limitInputPixels: 100_000_000, failOn: 'error' }).rotate().resize({ width: Number(width), withoutEnlargement: true }).webp({ quality: 80 }).toFile(output)`
// A picture as an agent is shown it (?agent=1). OpenCode makes every picture smaller that is over 2000 either way, and a
// PNG of more than these bytes a JPEG, while the prompt waits, a second or two for each. Made here from the upload on, it
// takes a tenth of that and nobody waits for it. No worse than OpenCode's own: the same size and way of shrinking, a finer
// JPEG with whole colours for small writing, and upright, which OpenCode does not do. One that can be seen through is left
// to OpenCode, by its own rule.
const AGENT_SIDE = 2000
const AGENT_PNG = 294_912
const AGENT = `const [sharpUrl, input, output] = process.argv.slice(1)
const sharp = (await import(sharpUrl)).default
sharp.cache(false)
sharp.concurrency(1)
const { data, info } = await sharp(input, { limitInputPixels: 100_000_000, failOn: 'error' }).rotate().resize({ width: ${AGENT_SIDE}, height: ${AGENT_SIDE}, fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true })
const { width, height, channels } = info
let clear = 0
if (channels % 2 === 0) for (let i = channels - 1; i < data.length; i += channels) if (data[i] < 250) clear++
if (clear > width * height * 0.05) throw new Error('see-through')
await sharp(data, { raw: { width, height, channels } }).removeAlpha().jpeg({ quality: 85, chromaSubsampling: '4:4:4' }).toFile(output)`
// A picture's colours, sent with its message and drawn in its place until it is there (Media.tsx).
// Made from a sized copy already on the disk, of all the pictures asked for in the last half second in
// one process, after them and one batch at a time. A picture no wider than it is drawn has no copy, and
// so no colours: it is small and there at once.
const TINT_WAIT_MS = 500
const TINT_BATCH = 50
const TINT = `const [sharpUrl, ...files] = process.argv.slice(1)
const sharp = (await import(sharpUrl)).default
sharp.cache(false)
sharp.concurrency(1)
const out = []
for (const file of files) out.push(await sharp(file, { limitInputPixels: 20_000_000 }).resize({ width: 16, height: 16, fit: 'inside' }).webp({ quality: 70, alphaQuality: 50, smartSubsample: true }).toBuffer().then((b) => b.toString('base64'), () => null))
process.stdout.write(JSON.stringify(out))`

type NewFile = { id: string; filename: string; contentType: string; uploadedBy: string; durationSecs?: number | null; waveform?: string | null }

export function previewWidth(asked: string | null): number | null {
  const w = Number(asked)
  if (!asked || !Number.isFinite(w) || w <= 0) return null
  return previewSize(w)
}

let sharpUrl: string | null | undefined
export function findSharp() {
  if (sharpUrl === undefined) {
    try {
      sharpUrl = pathToFileURL(createRequire(import.meta.url).resolve('sharp')).href
    } catch {
      sharpUrl = null
    }
  }
  return sharpUrl
}

/** A name that can stand in an address, in a folder and in a line for an agent. Letters of every script stay, and emoji: two
 *  files called in Arabic are not both `_.pdf`. Out goes what is not seen, which can turn a name round (U+202E). A name too
 *  long for a folder (255 bytes, two or three of them for such a letter) is cut before its ending. */
export function safeFilename(name: string): string {
  const base = path.basename(name).normalize('NFC').replace(/[[^\w.\- \u{80}-\u{10ffff}][[\p{C}\p{Z}]--[ \u200c\u200d]]]+/gv, '_').replace(/^\.+/, '')
  const ending = /(?<=.)\.[^.]{1,16}$/su.exec(base)?.[0] ?? ''
  let stem = cutTo(base.slice(0, base.length - ending.length), 120 - ending.length)
  while (Buffer.byteLength(stem + ending) > 240) stem = cutTo(stem, stem.length - 1)
  return stem + ending || 'file'
}

// A camera writes a photo as its sensor lies, with a word on how it is to be turned (Exif's Orientation; from 5 on the sides
// change places).
function turned(exif: Buffer): boolean {
  const little = exif.toString('latin1', 0, 2) === 'II'
  const u16 = (at: number) => (little ? exif.readUInt16LE(at) : exif.readUInt16BE(at))
  const list = little ? exif.readUInt32LE(4) : exif.readUInt32BE(4)
  for (let i = 0; i < u16(list); i++) if (u16(list + 2 + i * 12) === 0x0112) return u16(list + 10 + i * 12) >= 5
  return false
}
// HEIC and AVIF: every picture in the file (the photo, the tiles it is laid of, its small copy) tells its size in an `ispe`, and
// the photo's is the largest. `irot`: how many quarters it is turned.
function heifSize(data: Buffer) {
  const at = data.indexOf('ipco', 0, 'latin1'), end = at < 4 ? 0 : Math.min(data.length, at - 4 + data.readUInt32BE(at - 4))
  let width = 0, height = 0, quarters = 0
  for (let box = at + 4; at > 0 && box + 9 <= end; box += Math.max(8, data.readUInt32BE(box))) {
    const kind = data.toString('latin1', box + 4, box + 8)
    if (kind === 'ispe' && data.readUInt32BE(box + 12) * data.readUInt32BE(box + 16) > width * height) [width, height] = [data.readUInt32BE(box + 12), data.readUInt32BE(box + 16)]
    if (kind === 'irot') quarters = data[box + 8]! & 3
  }
  return width && height ? (quarters % 2 ? { width: height, height: width } : { width, height }) : null
}
function svgSize(data: Buffer) {
  const root = /^\uFEFF?\s*(?:<\?[^>]*>\s*|<!--(?:(?!-->).)*-->\s*|<!DOCTYPE[^>[]*>\s*)*<svg\b([^>]*)>/is.exec(data.toString('utf8', 0, 4096))?.[1]
  if (root === undefined) return null
  const side = (name: string) => Number(new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`, 'i').exec(root)?.[1])
  const box = /(?:^|\s)viewBox\s*=\s*["']([^"']*)["']/i.exec(root)?.[1]?.trim().split(/[\s,]+/).map(Number) ?? []
  const [width, height] = side('width') > 0 && side('height') > 0 ? [side('width'), side('height')] : [box[2]!, box[3]!]
  return width > 0 && height > 0 && width < 1e6 && height < 1e6 ? { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) } : null
}

// Width and height of a picture as it is seen, from its header, so clients can reserve the space before the image loads.
// PNG, GIF, JPEG, WebP, HEIC, AVIF and SVG. Other files: null.
export function imageSize(data: Buffer): { width: number | null; height: number | null } {
  const none = { width: null, height: null }
  try {
    if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
    if (data.subarray(0, 4).toString('latin1') === 'GIF8') return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) }
    if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') {
      const kind = data.subarray(12, 16).toString('latin1')
      if (kind === 'VP8X') return { width: 1 + data.readUIntLE(24, 3), height: 1 + data.readUIntLE(27, 3) }
      if (kind === 'VP8L') {
        const bits = data.readUInt32LE(21)
        return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) }
      }
      if (kind === 'VP8 ') return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff }
    }
    if (data[0] === 0xff && data[1] === 0xd8) {
      let offset = 2, side = false
      while (offset + 9 < data.length) {
        if (data[offset] !== 0xff) return none
        const marker = data[offset + 1]!
        const length = data.readUInt16BE(offset + 2)
        // Start-of-frame markers (not DHT 0xC4, JPG 0xC8, DAC 0xCC) carry the size.
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          const width = data.readUInt16BE(offset + 7), height = data.readUInt16BE(offset + 5)
          return side ? { width: height, height: width } : { width, height }
        }
        if (marker === 0xe1 && data.toString('latin1', offset + 4, offset + 10) === 'Exif\0\0') try { side = turned(data.subarray(offset + 10, offset + 2 + length)) } catch { /* No word on it that can be read. */ }
        offset += 2 + length
      }
    }
    if (data.toString('latin1', 4, 8) === 'ftyp' && /hei[cxms]|hev[cxms]|mif1|msf1|avi[fs]/.test(data.toString('latin1', 8, data.readUInt32BE(0)))) return heifSize(data) ?? none
    if (data[0] === 0x3c || data[0] === 0xef || /^\s/.test(data.toString('latin1', 0, 1))) return svgSize(data) ?? none
  } catch {}
  return none
}

const DAY_MS = 24 * 3600_000
export const URL_TTL_MS = 30 * DAY_MS

export class AttachmentStore {
  // Whether a message has this file (hub.ts).
  carried: (id: string) => Promise<boolean> = async () => false

  constructor(
    readonly dir: string,
    private readonly signingKey: string,
    private readonly store: HubStore,
    // Absolute base for URLs inside messages (Kimaki fetches them).
    private readonly baseUrl: () => string,
  ) {
    this.videos = new VideoCopies(dir)
    this.pages = new Pages(dir)
    this.parts = new UploadParts(path.join(dir, '.incoming', 'parts'), this)
  }

  readonly videos: VideoCopies
  readonly pages: Pages
  readonly parts: UploadParts

  private previews = new Map<string, Promise<string | null>>()
  private failedPreviews = new Set<string>()
  private previewSlots = PREVIEW_JOBS
  private previewQueue: Array<() => void> = []
  // Sounds one after another: an hour of music takes seconds to read, and pictures keep a place meanwhile.
  private sounds: Promise<unknown> = Promise.resolve()
  // Pictures whose colours are still to be made, with the copy to make them from. Each is tried once.
  private untinted = new Map<string, string>()
  private triedTints = new Set<string>()
  private tinting = false

  private wantTint(row: AttachmentRow, copy: string) {
    if (row.tint || this.triedTints.has(row.id)) return
    this.triedTints.add(row.id)
    this.untinted.set(row.id, copy)
    if (this.tinting) return
    this.tinting = true
    setTimeout(() => void this.makeTints().finally(() => { this.tinting = false }), TINT_WAIT_MS).unref()
  }

  private async makeTints() {
    const tool = findSharp()
    while (tool && this.untinted.size) {
      const batch = [...this.untinted].slice(0, TINT_BATCH)
      for (const [id] of batch) this.untinted.delete(id)
      try {
        const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', TINT, tool, ...batch.map(([, copy]) => copy)], { timeout: 30_000 })
        const made = JSON.parse(stdout) as Array<string | null>
        for (const [i, [id]] of batch.entries()) if (made[i]) await this.store.setTint(id, made[i])
      } catch {}
    }
  }

  // The preview file for this width, made if needed; null: serve the original. `always`: made even
  // when the picture is no wider (then at its own width), so what is served is never the original.
  async preview(row: AttachmentRow, width: number | 'poster' | 'waves' | 'agent', { always = false } = {}): Promise<string | null> {
    const type = row.contentType.split(';')[0]!.trim().toLowerCase()
    if (width === 'poster') {
      if (!Object.hasOwn(VIDEO_FORMATS, type)) return null
    } else if (width === 'waves') {
      if (!soundFormat(type)) return null
    } else if (width === 'agent') {
      if (!PREVIEW_TYPES.has(type) || type === 'image/gif' || !row.width || !row.height) return null
      if (Math.max(row.width, row.height) <= AGENT_SIDE && !(type === 'image/png' && row.size > AGENT_PNG)) return null
    } else if (!PREVIEW_TYPES.has(type) || (!always && row.width !== null && row.width <= width)) return null
    const key = `${row.id}/${width}`
    if (this.failedPreviews.has(key)) return null
    const file = path.join(this.dir, row.id, '.previews', width === 'poster' ? 'poster.jpg' : width === 'waves' ? 'waves' : width === 'agent' ? 'agent.jpg' : `${width}.webp`)
    if (fs.existsSync(file)) {
      if (typeof width === 'number') this.wantTint(row, file)
      return file
    }
    let job = this.previews.get(key)
    if (!job) {
      const make = () => this.makePreview(row, width, file)
      job = (width === 'waves' ? this.sounds.then(make) : make()).finally(() => this.previews.delete(key))
      if (width === 'waves') this.sounds = job
      this.previews.set(key, job)
    }
    return job
  }

  private async makePreview(row: AttachmentRow, width: number | 'poster' | 'waves' | 'agent', file: string): Promise<string | null> {
    const tool = width === 'poster' || width === 'waves' ? await findFfmpeg() : findSharp()
    if (!tool) return null
    if (this.previewSlots === 0) await new Promise<void>((resolve) => this.previewQueue.push(resolve))
    else this.previewSlots--
    const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp${path.extname(file)}`
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      const input = path.join(this.dir, row.id, row.filename)
      if (width === 'poster') {
        // One cached still per recording. As for probing, restrict the input to its own
        // container and a local file. Bound both the decoded frame and the output.
        const format = VIDEO_FORMATS[row.contentType.split(';')[0]!.trim().toLowerCase()]!
        await promisify(execFile)(tool, [
          '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', '-f', format,
          '-threads', '1', '-max_pixels', '33554432', '-i', input, '-map', '0:v:0', '-frames:v', '1',
          '-filter_threads', '1', '-vf', "scale='min(iw,640)':'min(ih,640)':force_original_aspect_ratio=decrease",
          '-threads', '1', '-q:v', '3', '-update', '1', temp,
        ], { timeout: 15_000, killSignal: 'SIGKILL' })
        if (!(await fs.promises.stat(temp)).size) throw new Error('No poster frame')
      } else if (width === 'waves') {
        await fs.promises.writeFile(temp, await soundWaves(tool, input, soundFormat(row.contentType)!))
      } else {
        await promisify(execFile)(process.execPath, ['--input-type=module', '-e', width === 'agent' ? AGENT : RESIZE, tool, input, temp, String(width)], { timeout: 30_000 })
      }
      await fs.promises.chmod(temp, 0o600)
      await fs.promises.rename(temp, file)
      // Not waited for: somebody looks at it. An empty one, after the power went, would stay.
      void syncToDisk(file).catch(() => {})
      if (typeof width === 'number') this.wantTint(row, file)
      return file
    } catch {
      this.failedPreviews.add(`${row.id}/${width}`)
      await fs.promises.rm(temp, { force: true })
      return null
    } finally {
      const next = this.previewQueue.shift()
      if (next) next()
      else this.previewSlots++
    }
  }

  // ex: expiry, seconds since the epoch in hex (Discord's format).
  private sign(id: string, filename: string, ex: string) {
    return crypto.createHmac('sha256', this.signingKey).update(`${id}/${filename}/${ex}`).digest('hex').slice(0, 32)
  }

  verify(id: string, filename: string, ex: string | null, signature: string | null, now = Date.now()): boolean {
    if (!signature || !ex || !/^[0-9a-f]{1,12}$/.test(ex) || parseInt(ex, 16) * 1000 < now) return false
    const expected = Buffer.from(this.sign(id, filename, ex))
    const given = Buffer.from(signature)
    return expected.length === given.length && crypto.timingSafeEqual(expected, given)
  }

  // Whether this text of a message has an address of the file that the hub itself wrote, however old: another computer can
  // write an address, but not its signature.
  signedIn(text: string | null, id: string): boolean {
    return [...(text ?? '').matchAll(new RegExp(`/attachments/${id}/([^/?"\\\\]+)\\?ex=([0-9a-f]+)&hm=([0-9a-f]+)`, 'g'))].some(([, name, ex, hm]) => {
      try { return this.verify(id, decodeURIComponent(name!), ex!, hm!, 0) } catch { return false }
    })
  }

  // The same address all day: what a device has of a file it finds under it again. A picture just sent has one from its upload
  // and one from its message, and with another second in it was fetched twice.
  url(id: string, filename: string): string {
    const ex = ((Math.ceil(Date.now() / DAY_MS) * DAY_MS + URL_TTL_MS) / 1000).toString(16)
    return `${this.baseUrl()}/attachments/${id}/${encodeURIComponent(filename)}?ex=${ex}&hm=${this.sign(id, filename, ex)}`
  }

  // A file counts as stored only once it is on the disk: its bytes forced there, then its name in
  // its folder, then the folder's own name. Only after that is its row written, and the row is what
  // lets a message carry it and what the sender is answered with. Until then the sender still holds
  // the file as unsent and sends it again. (A written file sits in the machine's memory for seconds
  // before the system puts it on the disk by itself; a machine that goes down in those seconds leaves
  // an empty file under a row, and a message, that say it is whole.) `bytes`: how many were received.
  private async keep(temp: string, id: string, filename: string, bytes: number): Promise<string> {
    // Before it has its name: nobody gets it with the place in it.
    await takePlaceOut(temp, `file ${id}`)
    await syncToDisk(temp)
    const size = (await fs.promises.stat(temp)).size
    if (size !== bytes) throw new Error(`The file did not reach the disk whole (${size} of ${bytes} bytes); nothing was kept`)
    const dir = path.join(this.dir, id)
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 })
    const file = path.join(dir, filename)
    await fs.promises.rename(temp, file)
    await syncToDisk(dir, true)
    await syncToDisk(this.dir, true)
    return file
  }

  // Films whose size is not known, or was taken as they lie in the file: without the right one a film pushes the chat as it
  // loads. One at a time; what cannot be read now is asked again at the next start.
  async sizeFilms(stopped: () => boolean) {
    for (const id of await this.store.unsizedFilms()) {
      const row = stopped() ? null : await this.store.getAttachment(id)
      const size = row && await filmSize(this.fileOf(row), row.contentType)
      if (size && !stopped()) await this.store.setFilmSize(id, size.width, size.height)
    }
  }

  // Out again, with its previews.
  async forget(id: string) {
    this.videos.forget(id)
    await this.store.db.execute({ sql: 'DELETE FROM attachments WHERE id = ?', args: [id] })
    if (/^\d+$/.test(id)) await fs.promises.rm(path.join(this.dir, id), { recursive: true, force: true })
  }

  // Whether the file behind a row is all there: on the disk, with the size its row says. A message
  // carries a file, and a file is served, only when it is.
  async whole(row: Pick<AttachmentRow, 'id' | 'filename' | 'size'>): Promise<boolean> {
    const stat = await fs.promises.stat(path.join(this.dir, row.id, row.filename)).catch(() => null)
    return stat !== null && stat.size === row.size
  }

  // SHA-256 of a file's bytes: the same file uploaded again has a new id and the same digest.
  async digest(row: Pick<AttachmentRow, 'id' | 'filename'>): Promise<string> {
    const hash = crypto.createHash('sha256')
    for await (const chunk of fs.createReadStream(path.join(this.dir, row.id, row.filename))) hash.update(chunk as Buffer)
    return hash.digest('hex')
  }

  private async incoming(id: string): Promise<string> {
    const incoming = path.join(this.dir, '.incoming')
    await fs.promises.mkdir(incoming, { recursive: true, mode: 0o700 })
    return path.join(incoming, `${id}-${crypto.randomBytes(6).toString('hex')}`)
  }

  async save(input: { id: string; filename: string; contentType: string; data: Buffer; uploadedBy: string; durationSecs?: number | null; waveform?: string | null }): Promise<AttachmentRow & { url: string }> {
    const filename = safeFilename(input.filename)
    const temp = await this.incoming(input.id)
    try {
      await fs.promises.writeFile(temp, input.data, { mode: 0o600 })
      await this.keep(temp, input.id, filename, input.data.length)
      const row: AttachmentRow = {
        id: input.id,
        filename,
        contentType: input.contentType || 'application/octet-stream',
        size: input.data.length,
        durationSecs: input.durationSecs ?? null,
        waveform: input.waveform ?? null,
        ...(await mediaSize(input.data, input.contentType)),
        uploadedBy: input.uploadedBy,
      }
      await this.store.addAttachment(row)
      this.forAgent(row)
      return { ...row, url: this.url(row.id, row.filename) }
    } finally {
      await fs.promises.rm(temp, { force: true })
    }
  }

  // A file that is on the disk already becomes an attachment: it moves to its place, then has its row.
  async install(temp: string, input: NewFile, size: number): Promise<AttachmentRow & { url: string }> {
    return this.enter(input, await this.keep(temp, input.id, safeFilename(input.filename), size), size)
  }

  // The same for one that is in its place and has no row, because the hub stopped between the two.
  async adopt(input: NewFile, size: number): Promise<(AttachmentRow & { url: string }) | null> {
    const filename = safeFilename(input.filename)
    return await this.whole({ id: input.id, filename, size }) ? this.enter(input, path.join(this.dir, input.id, filename), size) : null
  }

  async known(id: string): Promise<(AttachmentRow & { url: string }) | null> {
    const row = await this.store.getAttachment(id)
    return row && { ...row, url: this.url(row.id, row.filename) }
  }

  fileOf(row: Pick<AttachmentRow, 'id' | 'filename'>) {
    return path.join(this.dir, row.id, row.filename)
  }

  // What a person uploads is most often for an agent: its smaller copy is there before the message is.
  private forAgent(row: AttachmentRow) {
    if (row.uploadedBy.startsWith('device:')) void this.preview(row, 'agent')
  }

  private async enter(input: NewFile, file: string, size: number) {
    const row: AttachmentRow = {
      id: input.id,
      filename: path.basename(file),
      contentType: input.contentType || 'application/octet-stream',
      size,
      durationSecs: input.durationSecs ?? null,
      waveform: input.waveform ?? null,
      ...(await mediaSizeOfFile(file, input.contentType)),
      uploadedBy: input.uploadedBy,
    }
    await this.store.addAttachment(row)
    this.forAgent(row)
    return { ...row, url: this.url(row.id, row.filename) }
  }

  // An upload of any size: the request body goes straight to disk, never into memory. Nothing is
  // kept when the request ends early.
  async saveStream(req: NodeJS.ReadableStream, input: NewFile & { expectedSize?: number; whole?: (size: number) => boolean }): Promise<AttachmentRow & { url: string }> {
    const temp = await this.incoming(input.id)
    try {
      let size = 0
      await pipeline(
        req,
        async function* (source: AsyncIterable<Buffer | string>) {
          for await (const chunk of source) {
            size += Buffer.byteLength(chunk)
            yield chunk
          }
        },
        fs.createWriteStream(temp, { mode: 0o600 }),
      )
      // A complete transfer can still be a fragment of the historical file.
      // Check before installing it over any previous copy.
      if (input.expectedSize != null && size !== input.expectedSize && !input.whole?.(size)) throw new HttpError(422, `Expected ${input.expectedSize} bytes, received ${size}`)
      return await this.install(temp, input, size)
    } finally {
      await fs.promises.rm(temp, { force: true })
    }
  }

  // Whether this request's URL carries a valid signature for its file.
  signed(req: http.IncomingMessage): boolean {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const [, , id = '', rawName = ''] = url.pathname.split('/')
    let filename: string
    try { filename = decodeURIComponent(rawName) } catch { return false }
    return this.verify(id, filename, url.searchParams.get('ex'), url.searchParams.get('hm'))
  }

  // GET /attachments/:id/:name. `authorized` = device session, bot token or signed(), as the hub decided.
  // GET /attachments/:id?width=w (or ?poster=1): a picture by its id alone, for a device session only
  // (`authorized` is then that alone), so the name is in neither the address nor the reply: a
  // spoilered picture drawn blurred does not give its name away. Only a picture made by the hub (a
  // webp at most that wide, without the original's metadata) or a video still; never the original,
  // which stays on the named address with everything else.
  // `?playable=1` on the named address: the video's copy that every app can play (video-copies.ts), or 404.
  // `?page=1` on the named address of a page: its words without its large pieces (page-parts.ts), or the page itself where none
  // are taken out. `?part=n`: one of those pieces.
  // `?packed=from-to` beside either: that range, of a text packed for the page to unpack (web/src/arrival.ts). A range has no
  // packing of its own in HTTP, and a page's megabyte of words crossed a weak line whole. It is the whole answer at its own
  // address, so it is no 206, and a browser may keep it; asked for by a header as well it may not, for it would cut a range of the
  // file out of what is packed.
  // `?agent=1` on the named address: a large picture as an agent is shown it, or 404 where the picture itself will do.
  // `?waves=1` on the named address: a sound's loudness bytes (sound-waves.ts), or 404, never the sound.
  async serve(req: http.IncomingMessage, res: http.ServerResponse, { authorized, cache = true }: { authorized: boolean; cache?: boolean }): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const [, , id = '', rawName] = url.pathname.split('/')
    const byId = rawName === undefined
    const filename = decodeURIComponent(rawName ?? '')
    const row = /^\d+$/.test(id) ? await this.store.getAttachment(id) : null
    const waves = !byId && url.searchParams.get('waves') === '1'
    const agent = !byId && url.searchParams.get('agent') === '1'
    const width = waves ? 'waves' : agent ? 'agent' : url.searchParams.get('poster') === '1' ? 'poster' : previewWidth(url.searchParams.get('width'))
    const allowed = byId ? authorized && width !== null : row?.filename === filename && authorized
    if (!row || !allowed) {
      if (!overLink(req, res)) res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found')
      return
    }
    // Only one that is there: making it is asked for apart (POST …/playable).
    const copy = !byId && !width && url.searchParams.get('playable') === '1' ? this.videos.fileOf(id) : null
    const paged = !byId && !width && !copy && row.contentType === 'text/html' && row.uploadedBy.startsWith('workspace:')
    const part = paged && url.searchParams.has('part') ? await this.pages.part(row, url.searchParams.get('part')!) : null
    if (paged && url.searchParams.has('part') && !part) {
      res.writeHead(404, { 'cache-control': 'no-store' }).end()
      return
    }
    const words = paged && url.searchParams.get('page') === '1' ? await this.pages.small(row) : null
    const preview = part?.file ?? words ?? copy ?? (width ? await this.preview(row, width, { always: byId }) : null)
    // A missing encoder or invalid clip must never turn a poster request into a video download.
    if ((typeof width === 'string' || byId) && !preview) {
      res.writeHead(404, { 'cache-control': 'no-store' }).end()
      return
    }
    const file = preview ?? path.join(this.dir, id, row.filename)
    const stat = await fs.promises.stat(file).catch(() => null)
    // Not there, or not whole (fewer bytes than its row says): never served as if it were the file.
    if (!stat || (!preview && stat.size !== row.size)) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found')
      return
    }
    // Inline only for media; everything else downloads. Never sniff into HTML.
    const media = /^(image|audio|video)\//.test(row.contentType) && !/svg/i.test(row.contentType)
    // A drawing (SVG) is a page of its own to a browser: it goes as a picture that only an <img>, which runs nothing in it, takes
    // in place. Opened by its address it is a download, whatever the address, and may run and load nothing (sandbox).
    const drawing = !preview && row.contentType.split(';')[0]!.trim().toLowerCase() === 'image/svg+xml'
    // A PDF is shown in place only when the request asks (?inline=1: an embed that draws it), and only
    // a file that is one: uploaded as a PDF and starting as one. Any other link to it still downloads.
    const pdf = !preview && !media && url.searchParams.get('inline') === '1' && row.contentType.split(';')[0]!.trim().toLowerCase() === 'application/pdf' && (await startsWith(file, '%PDF-'))
    // A text file too, only when asked, and never as the type it was stored with: a page or a script is shown as its letters.
    const letters = !preview && /^(text\/|application\/(json|xml|javascript|x-ndjson)\b)/.test(row.contentType)
    const plain = letters && url.searchParams.get('inline') === '1'
    const inline = media || pdf || plain
    // A long video or a large file is read in parts (seeking, resuming): one byte range per request.
    const text = Boolean(words) || letters
    const named = url.searchParams.has('packed') ? askedRange(`bytes=${url.searchParams.get('packed')}`, stat.size) : null
    const keep = cache && !(named && req.headers.range) ? 'private, max-age=31536000, immutable' : 'no-store'
    if (text && Array.isArray(named) && named[1] - named[0] < PACK_MOST && req.method === 'GET') {
      const data = await packedRange(file, named)
      if (!data) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found')
      res.writeHead(200, {
        'content-type': PACKED,
        'content-length': data.length,
        'content-range': `bytes ${named[0]}-${named[1]}/${stat.size}`,
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': keep,
        'content-disposition': 'attachment',
      })
      return void res.end(data)
    }
    // A page's picture goes whole: its bytes become others once the hub has them smaller (lossless.ts).
    const whole = part?.type.startsWith('image/')
    const byHeader = whole ? null : askedRange(req.headers.range, stat.size), range = byHeader ?? named
    if (range === 'none') {
      res.writeHead(416, { 'content-range': `bytes */${stat.size}` }).end()
      return
    }
    res.writeHead(byHeader ? 206 : 200, {
      // Never the uploader's type for anything else: a file must not become a script or page on this origin.
      'content-type': copy ? COPY_TYPE : part ? part.type : waves || words ? 'application/octet-stream' : width === 'poster' || width === 'agent' ? 'image/jpeg' : preview ? 'image/webp' : pdf ? 'application/pdf' : plain ? 'text/plain; charset=utf-8' : drawing ? 'image/svg+xml' : inline ? row.contentType : 'application/octet-stream',
      'content-length': range ? range[1] - range[0] + 1 : stat.size,
      ...(!whole && { 'accept-ranges': 'bytes' }),
      ...(range && { 'content-range': `bytes ${range[0]}-${range[1]}/${stat.size}` }),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': keep,
      // A hub that knows no such copy answers with the file itself: this says which of the two came.
      ...(agent && { 'x-vocorum-copy': 'agent' }),
      'content-disposition': byId && !drawing ? 'inline' : `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    give(fs.createReadStream(file, range ? { start: range[0], end: range[1] } : {}), res)
  }
}

/** What one packed answer holds at the most: it is packed in memory. */
const PACK_MOST = 1024 * 1024
async function packedRange(file: string, [from, to]: [number, number]): Promise<Buffer | null> {
  const handle = await fs.promises.open(file, 'r').catch(() => null)
  if (!handle) return null
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(to - from + 1), 0, to - from + 1, from)
    return bytesRead === to - from + 1 ? await promisify(zlib.gzip)(buffer, { level: 6 }) : null
  } catch {
    return null
  } finally {
    await handle.close()
  }
}

// The one range of bytes a request asks for, both ends counted; null: all of it; 'none': past the file's end.
export function askedRange(header: string | undefined, size: number): [number, number] | 'none' | null {
  const asked = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? ''))
  if (!asked || (!asked[1] && !asked[2])) return null
  const start = asked[1] ? Number(asked[1]) : Math.max(0, size - Number(asked[2]))
  const end = asked[1] && asked[2] ? Math.min(Number(asked[2]), size - 1) : size - 1
  return start > end || start >= size ? 'none' : [start, end]
}

let ffmpegPath: Promise<string | null> | null = null
function findFfmpeg(): Promise<string | null> {
  ffmpegPath ??= promisify(execFile)('ffmpeg', ['-version'], { timeout: 5000 })
    .then(() => 'ffmpeg')
    // It can come at any moment (ffmpeg.ts).
    .catch(() => (ffmpegPath = null))
  return ffmpegPath
}

// What browsers record, and the one ffmpeg demuxer each may be read with.
const RECORDED_FORMATS: Record<string, string> = { 'audio/webm': 'matroska', 'video/webm': 'matroska', 'audio/mp4': 'mov', 'audio/x-m4a': 'mov', 'video/mp4': 'mov' }

// Images from their header; videos (mp4, mov, webm) through ffprobe when it is
// installed, limited to that one demuxer. Otherwise no size.
// The same from a file on disk: the header from its first megabytes, a video asked of ffprobe in place.
async function mediaSizeOfFile(file: string, contentType: string): Promise<{ width: number | null; height: number | null }> {
  const handle = await fs.promises.open(file, 'r')
  let head: Buffer
  try {
    const buffer = Buffer.alloc(4 * 1024 * 1024)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    head = buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
  const image = imageSize(head)
  return image.width === null ? (await filmSize(file, contentType)) ?? image : image
}

// As it is watched: a phone keeps an upright film lying on its side, with a word on how far to turn it.
async function filmSize(file: string, contentType: string): Promise<{ width: number; height: number } | null> {
  const format = videoFormat(contentType)
  if (!format || !(await findFfmpeg())) return null
  try {
    const { stdout } = await promisify(execFile)('ffprobe', ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file', '-f', format, '-select_streams', 'v:0', '-show_entries', 'stream=width,height:stream_side_data=rotation', '-of', 'json', file], { timeout: 30_000 })
    const stream = (JSON.parse(stdout) as { streams?: Array<{ width?: number; height?: number; side_data_list?: Array<{ rotation?: number }> }> }).streams?.[0]
    if (!stream?.width || !stream.height) return null
    const turned = Math.abs(stream.side_data_list?.find((d) => d.rotation)?.rotation ?? 0) % 180 === 90
    return turned ? { width: stream.height, height: stream.width } : { width: stream.width, height: stream.height }
  } catch {
    return null
  }
}

async function mediaSize(data: Buffer, contentType: string): Promise<{ width: number | null; height: number | null }> {
  const image = imageSize(data)
  if (image.width !== null || !videoFormat(contentType)) return image
  const dir = await fs.promises.mkdtemp(path.join((await import('node:os')).tmpdir(), 'hub-video-'))
  try {
    const input = path.join(dir, 'in')
    await fs.promises.writeFile(input, data)
    return (await filmSize(input, contentType)) ?? image
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true })
  }
}

const SAYS_OPUS = /codecs\s*=\s*"?[^";]*opus/i
const AS_OPUS = ['-c:a', 'libopus', '-b:a', '32k', '-compression_level', '5']

// Voice notes: browsers record webm (Chrome) or mp4 (iOS Safari). Discord's
// voice messages are ogg/opus, so convert when ffmpeg exists, else keep the
// original. ffmpeg only gets a known container and may not open anything else.
export async function toOggOpus(data: Buffer, contentType: string): Promise<{ data: Buffer; contentType: string; ext: string } | null> {
  const format = RECORDED_FORMATS[contentType.split(';')[0]!.trim().toLowerCase()]
  if (!format) return null
  const ffmpeg = await findFfmpeg()
  if (!ffmpeg) return null
  const dir = await fs.promises.mkdtemp(path.join((await import('node:os')).tmpdir(), 'hub-voice-'))
  try {
    const input = path.join(dir, 'in')
    const output = path.join(dir, 'out.ogg')
    await fs.promises.writeFile(input, data)
    const read = ['-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file,pipe', '-f', format, '-i', input, '-vn']
    // A recording that is already Opus (Chrome and the Windows and Linux apps record webm/opus) is
    // moved into ogg as it is: no encoding, a few milliseconds. Anything else (an iPhone records
    // AAC) is encoded, at half of libopus's effort: a third of the time, and speech at 32 kbit/s
    // sounds the same. Either way the note must not hold its own upload up.
    const copied =
      SAYS_OPUS.test(contentType) &&
      (await promisify(execFile)(ffmpeg, [...read, '-c:a', 'copy', output], { timeout: 20_000 }).then(async () => {
        // Ogg takes other codecs too: only a first page that says OpusHead is what was asked for.
        const handle = await fs.promises.open(output, 'r')
        try {
          const head = Buffer.alloc(128)
          await handle.read(head, 0, head.length, 0)
          return head.includes('OpusHead')
        } finally {
          await handle.close()
        }
      }, () => false))
    if (!copied) await promisify(execFile)(ffmpeg, [...read, ...AS_OPUS, output], { timeout: 20_000 })
    return { data: await fs.promises.readFile(output), contentType: 'audio/ogg', ext: '.ogg' }
  } catch {
    return null
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true })
  }
}

// The same while the recording still arrives, so that it is done with its last byte: phones write theirs in pieces that can be
// read as they come. `next`: its bytes, in their order. `end`: the finished file, or null for one that must be read as a whole
// (its index is at its end, or ffmpeg says anything about it). None at once for what is Opus already: moving that takes no time.
export type Ahead = { next: (bytes: Buffer) => void; end: () => Promise<Buffer | null>; stop: () => void; over: Promise<unknown> }
export async function oggOpusAhead(contentType: string): Promise<Ahead | null> {
  const format = RECORDED_FORMATS[contentType.split(';')[0]!.trim().toLowerCase()]
  if (!format || SAYS_OPUS.test(contentType)) return null
  const ffmpeg = await findFfmpeg()
  if (!ffmpeg) return null
  const tool = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'pipe', '-f', format, '-i', 'pipe:0', '-vn', ...AS_OPUS, '-f', 'ogg', 'pipe:1'])
  const out: Buffer[] = []
  let said = false
  tool.stdout.on('data', (bytes: Buffer) => out.push(bytes))
  tool.stderr.on('data', () => (said = true))
  tool.stdin.on('error', () => (said = true))
  const over = new Promise<Buffer | null>((resolve) => tool.on('error', () => resolve(null)).on('close', (code) => resolve(code === 0 && !said && out.length ? Buffer.concat(out) : null)))
  const stop = () => void tool.kill('SIGKILL')
  // A phone that is put away sends nothing for hours.
  const quiet = setTimeout(stop, 20_000).unref()
  void over.then(() => clearTimeout(quiet))
  return { next: (bytes) => (quiet.refresh(), tool.stdin.write(bytes)), end: () => (quiet.refresh(), tool.stdin.end(), over), stop, over }
}

async function startsWith(file: string, magic: string) {
  const handle = await fs.promises.open(file, 'r').catch(() => null)
  if (!handle) return false
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(magic.length), 0, magic.length, 0)
    return bytesRead === magic.length && buffer.toString('latin1') === magic
  } finally {
    await handle.close()
  }
}

// Forces a file's bytes, or a folder's list of names, onto the disk (fsync). Windows does that for
// files only, some versions of Node open a folder there and then fail; a folder is left to the system.
export async function syncToDisk(target: string, folder = false): Promise<void> {
  if (folder && process.platform === 'win32') return
  const handle = await fs.promises.open(target, folder ? 'r' : 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}
