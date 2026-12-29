// A PNG in some half of the bytes, with the same pixels: WebP without loss. Agents' pictures of screens are PNGs, and at a phone
// they were the largest thing on the line. The PNG stays what is downloaded; the smaller one is only what is drawn.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { findSharp } from './attachments.ts'

// In a short-lived process of its own, the last in line for the processor: one takes a third of a second, a large one some.
// Left as it is where a browser would draw the copy otherwise (its own colours, 16 bits, a film), where a single pixel came
// out as another one, and where little is saved: then the copy is an empty file, which says that this was tried. So is one of
// more than 25 million points: 20 take 600 MB of memory, 100 take 2.7 GB.
const SMALLER = `import fs from 'node:fs'
import os from 'node:os'
const [sharpUrl, ...files] = process.argv.slice(1)
try { os.setPriority(19) } catch {}
const sharp = (await import(sharpUrl)).default
sharp.cache(false)
sharp.concurrency(1)
const plain = (png) => {
  if (png.toString('latin1', 1, 4) !== 'PNG' || png[24] > 8) return false
  for (let at = 8; at + 8 <= png.length; at += 12 + png.readUInt32BE(at)) {
    const kind = png.toString('latin1', at + 4, at + 8)
    if (kind === 'IDAT') return true
    if (!['IHDR', 'PLTE', 'tRNS', 'sRGB', 'pHYs', 'tEXt', 'iTXt', 'zTXt', 'tIME', 'bKGD', 'sBIT', 'hIST'].includes(kind)) return false
  }
  return false
}
const drawn = (data) => sharp(data, { limitInputPixels: 25_000_000, failOn: 'error' }).toColourspace('srgb').ensureAlpha().raw().toBuffer()
for (const file of files) {
  if (fs.existsSync(file + '.webp')) continue
  let made = Buffer.alloc(0)
  try {
    const png = fs.readFileSync(file)
    if (plain(png)) {
      const webp = await sharp(png, { limitInputPixels: 25_000_000, failOn: 'error' }).webp({ lossless: true, exact: true, effort: 4 }).toBuffer()
      if (webp.length < png.length * 0.9 && (await drawn(webp)).equals(await drawn(png))) made = webp
    }
  } catch {}
  try {
    fs.writeFileSync(file + '.webp.new', made, { mode: 0o600, flush: true })
    fs.renameSync(file + '.webp.new', file + '.webp')
  } catch {}
}`

let line: Promise<unknown> = Promise.resolve()
/** Puts `<file>.webp` beside each of these PNGs, one after the other and after whatever was asked for before. */
export function smaller(files: string[]) {
  const sharp = findSharp()
  if (!sharp || !files.length) return line
  return (line = line.then(() => promisify(execFile)(process.execPath, ['--input-type=module', '-e', SMALLER, sharp, ...files], { timeout: 60_000 + 10_000 * files.length })).catch(() => {}))
}
