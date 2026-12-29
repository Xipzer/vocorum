// The films of Help in a test: they come from a release (src/help-films.ts), and no test reaches one. Every topic gets the same six seconds.
import { execFileSync } from 'node:child_process'
import type { Page } from 'playwright-core'
import sharp from 'sharp'

let film: Buffer | undefined, still: Buffer | undefined
/** What the page asks for, by the parts' names. */
export async function films(p: Page) {
  film ??= execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x200:rate=10', '-t', '6', '-c:v', 'libvpx-vp9', '-g', '10', '-cpu-used', '8', '-f', 'webm', 'pipe:1'], { maxBuffer: 2 ** 26 })
  still ??= await sharp({ create: { width: 320, height: 200, channels: 3, background: '#335577' } }).webp().toBuffer()
  const asked: string[] = [], moving = film, first = still
  await p.route('**/client/help/**', (r) => {
    const name = r.request().url().split('/').at(-1)!, body = name.endsWith('.webp') ? first : moving
    asked.push(name)
    const range = /bytes=(\d+)-(\d*)/.exec(r.request().headers()['range'] ?? ''), from = Number(range?.[1] ?? 0), to = Math.min(Number(range?.[2] || Infinity), body.length - 1)
    return r.fulfill({ status: range ? 206 : 200, contentType: name.endsWith('.webp') ? 'image/webp' : 'video/webm', headers: { 'accept-ranges': 'bytes', ...(range && { 'content-range': `bytes ${from}-${to}/${body.length}` }) }, body: body.subarray(from, to + 1) })
  })
  return asked
}
