// Usage counting inside the hub: how much each part of the app is used, counted on this hub for
// its owner alone, so that layout choices can follow what is really used. It is off until the
// owner switches it on (the Usage page), and until then there is no file. Only the owner's
// devices may write and only the owner may read; anyone else gets the same 404 as for a path
// that does not exist. What is kept is in allow.ts, and nothing outside that list is ever
// stored. Nothing here leaves the machine.

import path from 'node:path'
import { HttpError } from '../auth.ts'
import type { HubExtension, HubExtensionFactory } from '../extensions.ts'
import { readJson } from '../http.ts'
import type { Hub } from '../hub.ts'
import { allowed, DEVICES, MAX_COUNT, MAX_ROWS, VIEWPORTS, type Device, type Surfaces, type UsageState, type Viewport } from './allow.ts'
import { nothing, UsageStore, type Counted } from './store.ts'

export type UsageOptions = { now?: () => number }

export const usage =
  (options: UsageOptions = {}): HubExtensionFactory =>
  (hub) =>
    new Usage(hub, options)

// What a post from the app may add: rows whose every field is on the allow-list. The rest of
// the post, whatever it holds, is dropped without being read further.
export function sanitize(body: unknown, added: readonly Surfaces[] = []): { device: Device; rows: Counted[]; dropped: number } {
  const post = body as { device?: unknown; rows?: unknown }
  const device = DEVICES.find((d) => d === post.device)
  if (!device || !Array.isArray(post.rows)) throw new HttpError(400, 'Expected {device, rows}')
  const rows: Counted[] = []
  for (const row of post.rows.slice(0, MAX_ROWS) as Array<{ s?: unknown; a?: unknown; v?: unknown; n?: unknown } | null>) {
    if (!row || typeof row !== 'object') continue
    const viewport: Viewport | undefined = VIEWPORTS.find((v) => v === row.v)
    if (!viewport || !allowed(row.s, row.a, added) || typeof row.n !== 'number' || !Number.isInteger(row.n) || row.n < 1) continue
    rows.push({ viewport, surface: row.s as string, action: row.a as string, n: Math.min(row.n, MAX_COUNT) })
  }
  return { device, rows, dropped: post.rows.length - rows.length }
}

export class Usage implements HubExtension {
  readonly id = 'usage'
  readonly store: UsageStore

  constructor(
    private readonly hub: Hub,
    options: UsageOptions,
  ) {
    this.store = new UsageStore(path.join(hub.options.paths.root, 'usage.db'), options.now)
  }

  stop() {
    this.store.close()
  }

  async state(): Promise<UsageState> {
    if (!this.store.exists()) return { on: false, since: null }
    return { on: await this.store.on(), since: await this.store.since() }
  }

  async handleClient(req: import('node:http').IncomingMessage, pathname: string, viewer: { userId: string }) {
    // Nobody but the hub owner counts, reads, or learns that this exists.
    if (!this.hub.access.isHubOwner(viewer.userId)) throw new HttpError(404, 'Not found')
    const method = req.method ?? 'GET'
    if (pathname === '/client/x/usage/state') {
      if (method === 'GET') return this.state()
      if (method === 'PUT') {
        const on = (await readJson(req))['on']
        if (typeof on !== 'boolean') throw new HttpError(400, 'Expected {on}')
        if (on || this.store.exists()) await this.store.setOn(on)
        const state = await this.state()
        // The owner's other devices stop or start with this one.
        this.hub.events.send('USAGE_STATE', state, { hubOwner: true })
        return state
      }
    }
    if (pathname === '/client/x/usage/counts') {
      if (method === 'POST') {
        if (!(await this.state()).on) throw new HttpError(403, 'Usage counting is off')
        const { device, rows, dropped } = sanitize(await readJson(req), this.hub.extensions.flatMap((e) => (e.counts ? [e.counts] : [])))
        await this.store.record(device, rows)
        return { stored: rows.length, dropped }
      }
      if (method === 'DELETE') {
        if (this.store.exists()) await this.store.clear()
        return null
      }
    }
    if (method === 'GET' && pathname === '/client/x/usage/report') {
      const days = Number(new URL(req.url ?? '/', 'http://x').searchParams.get('days'))
      return this.store.exists() ? this.store.report(days) : nothing(days)
    }
    return undefined
  }
}
