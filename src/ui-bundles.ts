// UI bundles for the desktop app (docs/ui-bundles.md): the hub only stores and serves them. Each one
// is signed outside the hub with a key the hub never reads, and the app checks the signature, its
// shell range and every file's hash before loading it, so the hub cannot make a device run code.
//
// The folder (config uiBundles, or VOCORUM_UI_BUNDLES) is written by the signer, never by the hub:
//   manifests/<seq>.json   the manifest, exactly the bytes that were signed
//   manifests/<seq>.sig    the detached ed25519 signature, base64
//   bundles/<sha256>       the bundle archive the manifest names by its sha256

import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { HttpError } from './auth.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import type { Viewer } from './client-api.ts'

// The client routes a UI can count on, as one number: raised whenever a change to them would break
// a UI built before it. A bundle names the one it needs (hub_api) and the app compares it with this.
export const HUB_API = 1
const MANIFEST_MAX = 1 << 20
const SHA256 = /^[0-9a-f]{64}$/
const SEQ = /^([1-9][0-9]{0,15})\.json$/
const STATUSES = new Set(['loaded', 'refused', 'fell-back'])
const COMMIT = /^[0-9a-f]{40}$/

export type UiReport = { device: string; name: string; seq: number | null; commit: string | null; status: string; reason: string | null; at: number }

export class UiBundles {
  private newest = 0
  private timer: NodeJS.Timeout | null = null
  private readonly reports = new Map<string, UiReport>()

  constructor(
    private readonly hub: Hub,
    readonly dir: string | null,
  ) {}

  start() {
    if (!this.dir) return
    this.newest = this.latest()?.seq ?? 0
    // The signer adds a manifest when a gated landing changed the UI: the devices hear of it.
    this.timer = setInterval(() => this.look(), 15_000)
    this.timer.unref()
  }
  look() {
    const seq = this.latest()?.seq ?? 0
    if (seq <= this.newest) return
    this.newest = seq
    this.hub.events.send('UI_BUNDLE', { seq })
  }
  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  // The highest numbered manifest that has its signature beside it.
  latest(): { seq: number; manifest: string; signature: string } | null {
    if (!this.dir) return null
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
        const signature = fs.readFileSync(path.join(folder, `${seq}.sig`), 'utf8').trim()
        return { seq, manifest: fs.readFileSync(file, 'utf8'), signature }
      } catch {
        /* no signature yet (the signer writes it last): the one before */
      }
    }
    return null
  }

  async handle(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, v: Viewer): Promise<unknown | null | undefined> {
    if (!pathname.startsWith('/client/ui/')) return undefined
    const method = req.method ?? 'GET'
    if (pathname === '/client/ui/manifest' && method === 'GET') {
      const found = this.latest()
      if (!found) throw new HttpError(404, 'No UI bundle')
      return { ...found, hubApi: HUB_API }
    }
    const params = match('/client/ui/bundle/:sha', pathname)
    if (params && method === 'GET') {
      const sha = params['sha']!
      if (!this.dir || !SHA256.test(sha)) throw new HttpError(404, 'No such bundle')
      const file = path.join(this.dir, 'bundles', sha)
      let size: number
      try {
        size = fs.statSync(file).size
      } catch {
        throw new HttpError(404, 'No such bundle')
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size, 'cache-control': 'private, max-age=31536000, immutable' })
      fs.createReadStream(file).on('error', () => res.destroy()).pipe(res)
      return null
    }
    if (pathname === '/client/ui/report' && method === 'POST') {
      const body = await readJson(req)
      const status = body['status']
      if (typeof status !== 'string' || !STATUSES.has(status)) throw new HttpError(400, 'status is loaded, refused or fell-back')
      const seq = Number.isSafeInteger(body['seq']) ? (body['seq'] as number) : null
      const commit = typeof body['commit'] === 'string' && COMMIT.test(body['commit']) ? body['commit'] : null
      const reason = typeof body['reason'] === 'string' ? body['reason'].slice(0, 300) : null
      const report = { device: v.device.id, name: v.device.name, seq, commit, status, reason, at: Date.now() }
      this.reports.set(v.device.id, report)
      if (status !== 'loaded') console.warn(`[ui] ${v.device.name}: ${status} bundle ${seq ?? '?'}${reason ? `: ${reason}` : ''}`)
      return { ok: true }
    }
    if (pathname === '/client/ui/reports' && method === 'GET') {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner sees the devices')
      return { newest: this.latest()?.seq ?? null, reports: [...this.reports.values()] }
    }
    throw new HttpError(404, 'Not found')
  }
}
