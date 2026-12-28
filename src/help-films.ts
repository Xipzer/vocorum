// The films of Help (help/films.json): real recordings of the app, too heavy for the source. Each topic has a pack, a file of the
// release `help` on GitHub, named by its sum; its parts lie one after the other, and only the list here says where each begins and
// ends. A pack is fetched as its topic is opened, the others quietly behind it, so that Help works without a connection too. Where
// GitHub refuses or does not answer, it is left alone for a while: whoever goes on asking is refused for longer.
// How they are made: tests/help-film.ts.
import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream'
import { askedRange } from './attachments.ts'
import FILMS from './help/films.json' with { type: 'json' }
import { HttpError } from './http-error.ts'
import { writeWhole } from './whole-file.ts'

/** `parts`: from where to where, the end not counted. */
export type Pack = { sum: string; size: number; parts: Record<string, number[]> }
export type Films = { release: string; packs: Record<string, Pack> }

const RELEASES = 'https://github.com/Xipzer/vocorum/releases/download/'
const MOST = 8_000_000, PATIENCE = 60_000
/** How long nobody is asked after that, and the longest that an answer can make of it. */
const REST = 600_000, LONGEST = 86_400_000
/** Retry-After: seconds, or the time from which on. */
const askedToWait = (said: string | null) => { const ms = !said ? 0 : /^\d+$/.test(said) ? Number(said) * 1000 : Date.parse(said) - Date.now(); return ms > 0 ? Math.min(ms, LONGEST) : 0 }
const TYPES: Record<string, string> = { mp4: 'video/mp4', webm: 'video/webm', webp: 'image/webp' }
export const packFile = (sum: string) => `help-${sum.slice(0, 12)}.pack`

export class HelpFilms {
  private readonly dir: string
  private readonly packs: Map<string, Pack>
  private readonly coming = new Map<string, Promise<void>>()
  /** Read once and found whole. */
  private readonly whole = new Set<string>()
  private rest: Promise<void> | null = null
  /** Until then no pack is asked for. */
  private quiet = 0

  constructor(root: string, films: Films = FILMS, private readonly from = `${RELEASES}${films.release}/`, private readonly now = () => performance.now()) {
    this.dir = path.join(root, 'help')
    this.packs = new Map(Object.values(films.packs).map((p) => [p.sum.slice(0, 12), p]))
  }

  /** `/client/help/<sum>/<part>`: a film, or a piece of it, or its still. */
  async serve(req: http.IncomingMessage, res: http.ServerResponse, sum: string, part: string) {
    const pack = this.packs.get(sum), place = pack && Object.hasOwn(pack.parts, part) ? pack.parts[part]! : null, type = TYPES[part.split('.').at(-1)!]
    if (!pack || !place || !type) throw new HttpError(404, 'No such film')
    await this.have(pack)
    this.rest ??= this.others()
    const [from, to] = place as [number, number], size = to - from, range = askedRange(req.headers.range, size)
    if (range === 'none') return void res.writeHead(416, { 'content-range': `bytes */${size}` }).end()
    res.writeHead(range ? 206 : 200, {
      'content-type': type,
      'content-length': range ? range[1] - range[0] + 1 : size,
      'accept-ranges': 'bytes',
      ...(range && { 'content-range': `bytes ${range[0]}-${range[1]}/${size}` }),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'private, max-age=31536000, immutable',
    })
    const [first, last] = range ?? [0, size - 1]
    // Not `pipe`: a player gives up pieces all the time, and the file would stay open.
    pipeline(fs.createReadStream(path.join(this.dir, packFile(pack.sum)), { start: from + first, end: from + last }), res, () => {})
  }

  /** The pack lies here, whole; fetched if not, once for all who ask at the same time. */
  private async have(pack: Pack) {
    if (this.whole.has(pack.sum)) return
    let wait = this.coming.get(pack.sum)
    if (!wait) {
      wait = this.get(pack).finally(() => this.coming.delete(pack.sum))
      this.coming.set(pack.sum, wait)
    }
    await wait
  }

  private async get(pack: Pack) {
    const file = path.join(this.dir, packFile(pack.sum))
    const isIt = (data: Buffer) => data.length === pack.size && crypto.createHash('sha256').update(data).digest('hex') === pack.sum
    const here = await fs.promises.readFile(file).catch(() => null)
    if (!here || !isIt(here)) {
      const none = () => new HttpError(502, "Couldn't download the film. Try again.")
      if (this.now() < this.quiet) throw none()
      const leave = (ms = 0) => { this.quiet = Math.max(this.quiet, this.now() + Math.max(REST, ms)); return none() }
      const answer = await fetch(this.from + packFile(pack.sum), { signal: AbortSignal.timeout(PATIENCE) }).catch(() => { throw leave() })
      if (!answer.ok || !answer.body) {
        void answer.body?.cancel().catch(() => {})
        throw answer.status === 403 || answer.status === 429 || answer.status >= 500 ? leave(askedToWait(answer.headers.get('retry-after'))) : none()
      }
      const parts: Uint8Array[] = []
      let size = 0
      try {
        for await (const part of answer.body) {
          if ((size += part.length) > Math.min(MOST, pack.size)) break
          parts.push(part)
        }
      } catch { throw leave() }
      const data = Buffer.concat(parts)
      if (!isIt(data)) throw new HttpError(502, 'The download was damaged, so it was not used. Try again.')
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      writeWhole(file, data, { made: true })
    }
    this.whole.add(pack.sum)
  }

  /** Those nobody has opened yet, one after the other, and away with the packs of an earlier list. The first that does not come ends it. */
  private async others() {
    try {
      for (const pack of this.packs.values()) await this.have(pack)
      const mine = new Set([...this.packs.values()].map((p) => packFile(p.sum)))
      for (const name of fs.readdirSync(this.dir)) if (/^help-[0-9a-f]{12}\.pack$/.test(name) && !mine.has(name)) fs.rmSync(path.join(this.dir, name), { force: true })
    } catch { this.rest = null }
  }
}
