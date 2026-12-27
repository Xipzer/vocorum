// From level 2 to level 3 (docs/security-levels.md): the browser on the hub's own computer pairs like every other one.
// `vocorum config set localAccess off` and the button in the app are this one thing, so both refuse the same. Only this
// way round: opening that computer again is a command there and has no route.

import type http from 'node:http'
import { createClient } from '@libsql/client'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import { deviceListener, initHub, loadConfig, type HubConfig, type HubPaths } from './config.ts'
import { readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { xml } from './platform.ts'

export const CLOSE_LOCAL_FEATURE = 'close-local-access'
const PURPOSE = 'close-local-access'
const JOB = 'restart'

/** `address`: the hub has no address for other devices. `network`: they cannot reach it right now. `device`: none has finished pairing. `by-hand`: the hub does not start again by itself. */
export class StaysOpen extends HttpError {
  constructor(readonly reason: 'address' | 'network' | 'device' | 'by-hand', message: string) {
    super(409, message)
  }
}

export type WayIn = { id: string; name: string }
type Reads = { execute(q: { sql: string; args: string[] }): Promise<{ rows: Array<Record<string, unknown>> }> }
/** The owner's devices that have finished pairing, the one used last first. A code nobody used and this computer's own open sign-in are none. */
export async function waysIn(db: Reads, owner: string): Promise<WayIn[]> {
  const { rows } = await db.execute({ sql: "SELECT d.id, d.name FROM devices d WHERE d.revoked_at IS NULL AND (d.user_id IS NULL OR d.user_id = ?) AND (d.kind = 'app' OR EXISTS (SELECT 1 FROM credentials c WHERE c.device_id = d.id)) ORDER BY d.last_seen_at DESC", args: [owner] })
  return rows.map((r) => ({ id: String(r['id']), name: String(r['name']) }))
}

/** Every browser pairs, from the hub's next start. Refused where nobody could get in any more. */
export async function closeLocalAccess(paths: HubPaths): Promise<HubConfig> {
  const config = loadConfig(paths)
  if (config?.localAccess === 'open') {
    // Without a device listener, localhost is the only way a browser reaches this hub.
    if (!deviceListener(config)) throw new StaysOpen('address', 'Nothing changed: with local access off, no browser could reach this hub. Add your devices first (vocorum setup), then run this again.')
    // Nor while none of the owner's devices has finished pairing: the owner would be locked out.
    const db = createClient({ url: `file:${paths.hubDb}` })
    const ways = await waysIn(db, config.ownerUserId).catch(() => []).finally(() => db.close())
    if (!ways.length) throw new StaysOpen('device', 'Nothing changed: none of your devices has finished pairing yet, so no browser could get in. Pair one first (vocorum pair <device>, then open the link on it and make the passkey), then run this again.')
  }
  return initHub(paths, { localAccess: null })
}

/** `here`: he asks from the browser that would have to pair. `confirm`: a passkey is asked for. `restarts`: the hub starts again by itself;
 *  else he runs the commands. `needs`: what has to be there first. `device`: what he gets back in with, where nothing else proves that he can.
 *  `opens_at`: where the browser on the hub's computer pairs afterwards. */
export type LocalAccess = { state: 'open' | 'closing' | 'closed'; here: boolean; confirm: boolean; restarts: boolean; needs: 'address' | 'network' | 'device' | null; device: WayIn | null; opens_at: string | null }

export class LocalAccessRoutes {
  constructor(private readonly hub: Hub) {}

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer, origin: string | null): Promise<unknown | undefined> {
    const what = /^\/client\/setup\/local-access(?:\/(confirm|close))?$/.exec(pathname)
    if (!what) return undefined
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner changes who has to pair')
    if (req.method === 'GET' && !what[1]) return this.state(req, v)
    if (req.method !== 'POST') return undefined
    if (what[1] === 'confirm') return this.hub.stepUp.options(v, PURPOSE, origin)
    if (what[1] === 'close') return this.close(req, v, await readJson(req), origin)
    return undefined
  }

  // Over localhost nothing shows that he can get in any other way, whatever that browser is signed in with.
  private async others(req: http.IncomingMessage, v: Viewer) {
    const all = await waysIn(this.hub.store.db, this.hub.options.config.ownerUserId)
    return this.hub.localOpen(req) ? all.filter((d) => d.id !== v.device.id) : all
  }

  private async state(req: http.IncomingMessage, v: Viewer): Promise<LocalAccess> {
    const { config, paths } = this.hub.options, here = this.hub.localOpen(req)
    const { startsAgain } = await import('./setup.ts')
    const said = { here, confirm: !v.device.local, needs: null, device: null, opens_at: this.opensAt() }
    if (config.localAccess !== 'open') return { ...said, state: 'closed', restarts: false }
    const [device] = await this.others(req, v)
    return {
      ...said,
      state: loadConfig(paths)?.localAccess !== 'open' && (await this.restarting()) ? 'closing' : 'open',
      restarts: await startsAgain(paths),
      needs: !deviceListener(config) ? 'address' : here && !(await this.hub.privateListener?.reachable()) ? 'network' : !device ? 'device' : null,
      device: here ? device ?? null : null,
    }
  }

  private async close(req: http.IncomingMessage, v: Viewer, body: Record<string, unknown>, origin: string | null): Promise<LocalAccess> {
    const { config, paths } = this.hub.options
    if (config.localAccess !== 'open') return this.state(req, v)
    const { restartApart, startsAgain } = await import('./setup.ts')
    const { updating } = await import('./updates.ts')
    if (updating(paths)) throw new HttpError(409, 'An update is being installed right now. Try again in a few minutes.')
    if (!(await startsAgain(paths))) throw new StaysOpen('by-hand', 'This hub does not start again by itself')
    // He would close the one door that works. A device that asks from elsewhere has come in by another.
    if (this.hub.localOpen(req) && deviceListener(config) && !(await this.hub.privateListener?.reachable())) throw new StaysOpen('network', "Your devices can't reach this hub right now")
    if (!v.device.local) await this.hub.stepUp.confirmed(v, PURPOSE, body, origin)
    // The one the question named, which may have been removed since.
    if (this.hub.localOpen(req) && !(await this.others(req, v)).some((d) => d.id === body['device'])) throw new StaysOpen('device', 'Add another device first, so that you can get back in')
    await closeLocalAccess(paths)
    if (!(await this.restarting())) await restartApart(paths)
    console.log('[hub] every browser pairs from now on: asked for in the app')
    return { ...(await this.state(req, v)), state: 'closing' }
  }

  private async restarting() {
    const { jobs } = await import('./discord/local.ts')
    return (await jobs(this.hub.options.paths)).some((job) => job.name === JOB && job.running)
  }

  /** What a browser on this computer is shown at http://localhost once it has to pair: where Vocorum is now, and where the
   *  code comes from. Only for a page he opens, straight on this computer: whoever comes any other way is refused as ever,
   *  and is not told the address. */
  movedPage(req: http.IncomingMessage, pathname: string): string | null {
    if (req.method !== 'GET' || !/\btext\/html\b/.test(req.headers.accept ?? '') || (req.headers['sec-fetch-mode'] ?? 'navigate') !== 'navigate') return null
    if (/^\/(client|w|kit)\//.test(pathname) || this.hub.localOpen(req) || !this.hub.straightHere(req)) return null
    const app = deviceListener(this.hub.options.config) && this.hub.privateListener?.appOrigins[0], setup = this.opensAt()
    if (!app || !setup) return null
    return `<h1>Vocorum has a new address here</h1><p>Every browser signs in there, also the one on this computer.</p>
<a class="button" href="${xml(app)}">${xml(app)}</a>
<p>First time in this browser? <a href="${xml(setup)}">Set it up first</a>.</p>
<p>The code: on a device you already use, <b>Settings, Devices, Add a device</b>.</p>
<p>No such device at hand? Run this here: <code>vocorum pair my-browser</code></p>`
  }

  /** The page a new device begins at, which a browser opens before it trusts the hub. */
  private opensAt() {
    const listener = deviceListener(this.hub.options.config) ? this.hub.privateListener : null
    const page = listener?.pairingLinks('').setup
    return page ? new URL('/', page).href : listener?.appOrigins[0] ?? null
  }
}
