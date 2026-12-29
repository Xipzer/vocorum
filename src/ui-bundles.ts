// UI bundles for the desktop app (docs/ui-bundles.md): the hub only stores and serves them. Each one
// is signed outside the hub with a key the hub never reads, and the app checks the signature, its
// shell range and every file's hash before loading it, so the hub cannot make a device run code.
//
// The folder (config uiBundles, or VOCORUM_UI_BUNDLES) is written by the signer, never by the hub:
//   manifests/<seq>.json   the manifest, exactly the bytes that were signed
//   manifests/<seq>.sig    the detached ed25519 signature, base64
//   bundles/<sha256>       the bundle archive the manifest names by its sha256
//   files/<sha256>.br      a file of the bundle that the one before did not have, packed: an app that runs
//                          an earlier bundle fetches those, not the archive. Those of the bundles before stay
//                          for some days: an app that has one is sent only what differs (ui-differences.ts)

import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { askedRange } from './attachments.ts'
import { HttpError } from './auth.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import type { Viewer } from './client-api.ts'
import { UiDifferences, type Side } from './ui-differences.ts'
import { give } from './let-go.ts'

// The client routes a UI can count on, as one number: raised whenever a change to them would break
// a UI built before it. A bundle names the one it needs (hub_api) and the app compares it with this.
export const HUB_API = 1
const MANIFEST_MAX = 1 << 20
// A file so small comes whole: what differs would take as long.
const SMALL = 4096
// So many files may differ before the app takes the archive (FEW in the app's bundles.rs).
const FEW = 64
// What differs is made ahead for so many earlier bundles, of devices heard of in this time.
const AHEAD = 8
const HEARD_MS = 14 * 86_400_000
const SHA256 = /^[0-9a-f]{64}$/
const SEQ = /^([1-9][0-9]{0,15})\.json$/
// What a device says about a UI bundle (the app's bundles.rs) ...
const BUNDLE_STATUSES = new Set(['loaded', 'refused', 'fell-back'])
// ... and about itself (page.rs, reports.rs): the page's process ended and the page was loaded again, came
// back, or was left after too many tries; another of the web view's processes failed (WebView2: GPU,
// utility, the browser itself); the system warned that memory is short; an unattended app update has
// waited a day because the device key cannot be read (updates.rs); the hub is there again after more than three tries, with
// how far they came (events.rs); the app itself ended in his hands (stay.rs); what it cost in a day (reports.rs); where it stood when iOS found it standing
// still, or writing or working too much (Endings.swift); a page it fetched while nobody used it (night.rs).
const SHELL_STATUSES = new Set(['page-lost', 'page-recovered', 'gave-up', 'stood-still', 'process-failed', 'memory-warning', 'page-new', 'update-waits', 'reconnected', 'crash', 'sent-on', 'day', 'strain', 'still-picture', 'night'])
// They say how long the app was in somebody's hands, and when.
const OWNERS = new Set(['day', 'strain', 'still-picture', 'night'])
// One comes each time he leaves the app or iOS wakes it, or many at once: for the log alone, or they would push out what the list is for.
const LOGGED = new Set(['strain', 'still-picture', 'night'])
const COMMIT = /^[0-9a-f]{40}$/
// Each device's last reports: a memory warning must still be there after the next `loaded`.
const KEPT = 20
const REASON_MAX = 400
// How long the screens of the version this hub serves can be on their way: the signer looks at every install, and every
// ten minutes. None by then, and there is nothing new in them.
const COMING_MS = 11 * 60_000
// A report may wait on a device that could not reach the hub; it then says how long ago it happened.
const AGO_MAX = 7 * 24 * 3600

export type UiReport = { device: string; name: string; seq: number | null; commit: string | null; status: string; reason: string | null; at: number }

/** A report's reason as it is kept and logged: plain words and numbers, one line, 400 characters. */
export function cleanReason(reason: unknown): string | null {
  if (typeof reason !== 'string') return null
  const clean = reason.replace(/\s+/g, ' ').replace(/[^a-zA-Z0-9 .,:;()-]/g, '').trim().slice(0, REASON_MAX)
  return clean || null
}

const sum = (bytes: Buffer | string) => crypto.createHash('sha256').update(bytes).digest('hex')

// Where a file stands in a page, whatever the build's hash in its name is, as the app sees it (place in its bundles.rs).
const place = (file: string) => file.replace(/-[A-Za-z0-9_-]{8}(?=\.[^.]*$)/, '')

/** The files an app that runs `old` asks for to have `now`: each new one, and the one it has at its place. By their sums. */
export function changed(old: Record<string, string>, now: Record<string, string>): Array<{ from: string; to: string }> {
  // In the app's order: of two at one place it names the first.
  const has = Object.entries(old).sort(([, a], [, b]) => (a < b ? -1 : a > b ? 1 : 0)), sums = new Set(Object.values(old))
  const places = new Map<string, string>()
  for (const [file, is] of has) if (!places.has(place(file))) places.set(place(file), is)
  const lacks = new Map(Object.entries(now).filter(([, is]) => !sums.has(is)).map(([file, is]) => [is, file]))
  if (lacks.size > FEW) return []
  return [...lacks].flatMap(([to, file]) => {
    const from = old[file] ?? places.get(place(file))
    return from ? [{ from, to }] : []
  })
}

export class UiBundles {
  private newest = 0
  // least: the oldest app that can run it.
  private published: { seq: number; commit: string; least?: string } | undefined
  // The page of the newest bundle and the one this hub serves, since when, by the sum of its index.html: that names the
  // files of its build.
  private page: string | null = null
  private served: { page: string | null; at: number } = { page: null, at: -Infinity }

  // The existing publication watcher refreshes this. Owner summaries never read
  // the file list or carry the manifest. Signature verification stays in the app.
  identity() {
    return this.published
  }

  /** Whether the screens of the version this hub serves are out for the apps, on their way, or not to come. A manifest
   *  that does not name its page says nothing of that: it is taken for this version's. */
  screens(): 'out' | 'coming' | 'none' {
    if (!this.published) return 'none'
    if (!this.page || !this.served.page || this.page === this.served.page) return 'out'
    return performance.now() - this.served.at < COMING_MS ? 'coming' : 'none'
  }
  private timer: NodeJS.Timeout | null = null
  // By device, oldest first, the last KEPT of each.
  private readonly reports = new Map<string, UiReport[]>()
  private readonly differences: UiDifferences
  // The bundle what differs was made ahead for, and what each device was last noted to hold.
  private ahead = 0
  private readonly held = new Map<string, string>()

  constructor(
    private readonly hub: Hub,
    readonly dir: string,
    // The version whose screens alone are offered (friend-pages.ts): the next one's lie here before the switch to it.
    private readonly only?: () => string | null,
  ) {
    // In the hub's own folder: the signer's is not the hub's to write in.
    this.differences = new UiDifferences(path.join(hub.options.paths.root, 'ui-differences'))
  }

  start() {
    this.newest = this.latest()?.seq ?? 0
    this.serves()
  }
  /** This hub serves the app in its webDir from now on. */
  serves() {
    let page = null
    try {
      page = sum(fs.readFileSync(path.join(this.hub.api.webDir, 'index.html')))
    } catch { /* no app is built */ }
    this.served = { page, at: performance.now() }
    this.again()
  }
  // The signer adds a manifest when a gated landing changed the UI: the devices hear of it, and soon where they wait for it.
  private again() {
    this.stop()
    this.timer = setTimeout(() => {
      this.look()
      this.again()
    }, this.screens() === 'coming' ? 500 : 15_000)
    this.timer.unref()
  }
  look() {
    const found = this.latest(), seq = found?.seq ?? 0
    if (found && seq !== this.ahead) void this.prepare(found).catch((error: Error) => console.error(`[ui] nothing is made ahead: ${error.message}`))
    if (seq <= this.newest) return
    this.newest = seq
    this.hub.events.send('UI_BUNDLE', { seq })
  }
  // An app that is opened asks at once for what makes the newest bundle from the one it has. A program takes a second or two
  // to compare, and longer beside other work, so that is done as the bundle comes out: for the bundles the devices run, and
  // for those they keep to move to. One after another, and an app that asks meanwhile goes in between.
  // The one last heard of comes last: where room is short, the oldest that was made goes first.
  private async prepare(newest: { seq: number; manifest: string }) {
    this.ahead = newest.seq
    const files = (manifest: string): Record<string, string> => JSON.parse(manifest)?.files ?? {}
    const now = files(newest.manifest)
    for (const seq of (await this.hub.store.heldBundles(Date.now() - HEARD_MS)).filter((n) => n > 0 && n < newest.seq).slice(0, AHEAD).reverse()) {
      const old = await this.manifestOf(seq)
      if (!old) continue
      await this.differences.make(...this.manifests(seq, old, newest))
      for (const { from, to } of changed(files(old.toString()), now)) {
        // A newer one is out: what is left goes to that.
        if (this.ahead !== newest.seq) return
        const both = this.files(from, to)
        if (both) await this.differences.make(...both)
      }
    }
  }
  stop() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
  close() {
    this.stop()
    this.differences.stop()
  }

  /** Every kept report: device by device, each device's oldest first (its last one is what it runs now). */
  kept(): UiReport[] {
    return [...this.reports.values()].flat()
  }

  // The highest numbered manifest that has its signature beside it.
  latest(): { seq: number; manifest: string; signature: string } | null {
    this.published = undefined
    this.page = null
    const folder = path.join(this.dir, 'manifests')
    let names: string[]
    try {
      names = fs.readdirSync(folder)
    } catch {
      return null
    }
    const seqs = names.map((n) => SEQ.exec(n)?.[1]).filter((s): s is string => !!s).map(Number).filter(Number.isSafeInteger).sort((a, b) => b - a)
    for (const seq of seqs) {
      try {
        const file = path.join(folder, `${seq}.json`)
        if (fs.statSync(file).size > MANIFEST_MAX) continue
        const sig = path.join(folder, `${seq}.sig`)
        if (fs.statSync(sig).size > 128) continue
        const signature = fs.readFileSync(sig, 'utf8').trim()
        if (!/^[A-Za-z0-9+/]{86}==$/.test(signature)) continue
        const manifest = fs.readFileSync(file, 'utf8')
        try {
          const data = JSON.parse(manifest)
          if (this.only && data?.commit !== this.only()) continue
          if (data?.seq === seq && typeof data.commit === 'string' && COMMIT.test(data.commit)) {
            const least = data.shell?.min
            this.published = { seq, commit: data.commit, ...(typeof least === 'string' && /^\d+\.\d+\.\d+$/.test(least) && { least }) }
            this.page = typeof data.files?.['index.html'] === 'string' ? data.files['index.html'] : null
          }
        } catch { /* no usable identity */ }
        return { seq, manifest, signature }
      } catch {
        /* no signature yet (the signer writes it last): the one before */
      }
    }
    return null
  }

  // Named by its hash, so it never changes.
  private stored(sha: string, folder: string, ending = '') {
    const file = SHA256.test(sha) ? path.join(this.dir, folder, sha + ending) : null
    const size = file ? fs.statSync(file, { throwIfNoEntry: false })?.size : undefined
    return file && size !== undefined ? { file, size, sum: sha } : null
  }
  private send(res: http.ServerResponse, status: number, of: { file: string; size: number } | null, headers: Record<string, string> = {}) {
    if (!of) throw new HttpError(404, 'No such file')
    // Again, for the app: what unpacks an answer takes the word of its length away.
    res.writeHead(status, { 'content-type': 'application/octet-stream', 'content-length': of.size, 'x-vocorum-size': of.size, 'cache-control': 'private, max-age=31536000, immutable', ...headers })
    give(fs.createReadStream(of.file), res)
    return null
  }

  // From the place an app names that has the beginning already.
  private archive(req: http.IncomingMessage, res: http.ServerResponse, of: { file: string; size: number } | null) {
    const range = of && askedRange(req.headers.range, of.size)
    if (!range) return this.send(res, 200, of)
    if (range === 'none') {
      res.writeHead(416, { 'content-range': `bytes */${of.size}`, 'cache-control': 'no-store' }).end()
      return null
    }
    const [start, end] = range, size = end - start + 1
    res.writeHead(206, { 'content-type': 'application/octet-stream', 'content-range': `bytes ${start}-${end}/${of.size}`, 'content-length': size, 'x-vocorum-size': size, 'cache-control': 'no-store' })
    give(fs.createReadStream(of.file, { start, end }), res)
    return null
  }

  private manifestAt(seq: string | number) {
    return path.join(this.dir, 'manifests', `${seq}.json`)
  }
  private async manifestOf(seq: string | number): Promise<Buffer | null> {
    if (!SEQ.test(`${seq}.json`)) return null
    const read = await fs.promises.readFile(this.manifestAt(seq)).catch(() => null)
    return read && read.length <= MANIFEST_MAX ? read : null
  }
  // Two of a kind and how large what differs may be: two manifests, or two files by their sums (null: it goes out whole).
  private manifests(seq: string | number, old: Buffer, newest: { seq: number; manifest: string }): [Side, Side, number] {
    // Whole it goes out packed, at two fifths of its size.
    return [{ file: this.manifestAt(seq), sum: sum(old) }, { file: this.manifestAt(newest.seq), sum: sum(newest.manifest) }, newest.manifest.length / 4]
  }
  private files(from: string, to: string): [Side, Side, number] | null {
    const now = this.stored(to, 'files', '.br')
    const old = now && now.size >= SMALL ? this.stored(from, 'files', '.br') : null
    return now && old && [old, now, now.size * 0.75]
  }

  /** What makes the newest manifest from the one numbered `seq`, in base64, for an app that has that one. */
  private async fromManifest(seq: string | null, newest: { seq: number; manifest: string }) {
    const old = seq ? await this.manifestOf(seq) : null
    if (!old) return null
    const made = await this.differences.between(...this.manifests(seq!, old, newest))
    const packed = made && await fs.promises.readFile(made.file).catch(() => null)
    return packed ? (await promisify(zlib.brotliDecompress)(packed)).toString('base64') : null
  }

  // It asks every ten minutes and each time it connects: written only when it is something else.
  private holds(device: string, had: number, given: number) {
    const is = `${had} ${given}`
    if (this.held.get(device) === is) return
    this.held.set(device, is)
    void this.hub.store.setDeviceHeld(device, had, given).catch((error: Error) => console.error(`[ui] what a device holds is not noted: ${error.message}`))
  }

  async handle(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, v: Viewer): Promise<unknown | null | undefined> {
    if (!pathname.startsWith('/client/ui/')) return undefined
    const method = req.method ?? 'GET'
    const asked = new URL(req.url ?? '', 'http://localhost').searchParams
    if (pathname === '/client/ui/manifest' && method === 'GET') {
      const found = this.latest()
      if (!found) throw new HttpError(404, 'No UI bundle')
      // The number the app has already: it asks each time it connects, and the list is hundreds of KB.
      const above = asked.get('above')
      if (above && SEQ.test(`${above}.json`)) this.holds(v.device.id, Number(above), Math.max(found.seq, Number(above)))
      if (above && found.seq <= Number(above)) {
        res.writeHead(204, { 'cache-control': 'no-store' }).end()
        return null
      }
      const { manifest, ...signed } = found, difference = await this.fromManifest(asked.get('from'), found)
      return { ...signed, ...(difference === null ? { manifest } : { difference }), hubApi: HUB_API }
    }
    const bundle = method === 'GET' && match('/client/ui/bundle/:sha', pathname)
    if (bundle) return this.archive(req, res, this.stored(bundle['sha']!, 'bundles'))
    const file = method === 'GET' && match('/client/ui/file/:sha', pathname)
    if (file) {
      const packed = { 'content-encoding': 'br' }, whole = this.stored(file['sha']!, 'files', '.br')
      // The app names the file it has at this one's place. 226 (RFC 3229): what comes is not the file but makes it.
      const both = this.files(asked.get('from') ?? '', file['sha']!), made = both && await this.differences.between(...both)
      if (made) return this.send(res, 226, made, packed)
      return this.send(res, 200, whole, packed)
    }
    if (pathname === '/client/ui/report' && method === 'POST') {
      const body = await readJson(req)
      const status = body['status']
      const shell = typeof status === 'string' && SHELL_STATUSES.has(status)
      if (typeof status !== 'string' || !(shell || BUNDLE_STATUSES.has(status))) throw new HttpError(400, `status is one of ${[...BUNDLE_STATUSES, ...SHELL_STATUSES].join(', ')}`)
      // Only of the hub owner's own devices, and only while he records.
      if (OWNERS.has(status) && !(this.hub.access.isHubOwner(v.userId) && this.hub.telemetry.enabled)) return { ok: true }
      const seq = Number.isSafeInteger(body['seq']) ? (body['seq'] as number) : null
      const commit = typeof body['commit'] === 'string' && COMMIT.test(body['commit']) ? body['commit'] : null
      const reason = cleanReason(body['reason'])
      const ago = Number.isSafeInteger(body['ago']) ? Math.min(Math.max(body['ago'] as number, 0), AGO_MAX) : 0
      const report = { device: v.device.id, name: v.device.name, seq, commit, status, reason, at: Date.now() - ago * 1000 }
      const kept = this.reports.get(v.device.id) ?? []
      if (!LOGGED.has(status)) kept.push(report)
      this.reports.set(v.device.id, kept.slice(-KEPT))
      // Only a page that drew sends `loaded`: kept by the store, so it outlives a restart and says when.
      if (status === 'loaded' && seq !== null) await this.hub.store.setDeviceLoaded(v.device.id, { seq, commit, at: report.at })
      // The hub's log keeps what the list above lets go.
      const what = shell ? status : `${status} bundle ${seq ?? '?'}`
      if (status !== 'loaded') console.warn(`[ui] ${v.device.name}: ${what}${reason ? `: ${reason}` : ''}${ago ? ` (${ago} s ago)` : ''}`)
      return { ok: true }
    }
    if (pathname === '/client/ui/reports' && method === 'GET') {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner sees the devices')
      return { newest: this.latest()?.seq ?? null, reports: this.kept() }
    }
    throw new HttpError(404, 'Not found')
  }
}
