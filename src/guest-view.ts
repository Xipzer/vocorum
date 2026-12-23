// "View as": the owner looks at this hub with a guest's own rights, through the guest's own door (guests.ts).
//
//   POST /client/people/:id/view ─▶ a pass, for this signed-in device and this one guest
//   GET with x-vocorum-view: <pass> ─▶ HubAuth.anyone says "the guest" ─▶ his short list and nothing else
//   /client/events?view=1, first message {op: 'view', d: {pass}} ─▶ a window of the guest's that counts as nobody's presence
//
// A request that names a pass is never answered with the owner's own rights: one that is over is refused. Passes are kept
// in memory alone, so a restart ends them all.
import { randomBytes } from 'node:crypto'
import type http from 'node:http'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import type { Hub } from './hub.ts'
import type { DeviceRow } from './store.ts'

export const VIEW_HEADER = 'x-vocorum-view'
export const VIEW_MS = 10 * 60_000
// How long a window of a view may stay without naming its pass.
export const VIEW_HELLO_MS = 5_000
type Pass = { id: string; device: string; owner: string; guest: string; until: number }

export class GuestViews {
  private passes = new Map<string, Pass>()

  constructor(private readonly hub: Hub) {}

  /** For the owner alone (shares.ts asks). */
  make(v: Viewer, guest: string) {
    if (!this.hub.guests.here(guest)) throw new HttpError(404, 'Unknown guest')
    const now = performance.now()
    for (const [pass, p] of this.passes) if (p.until < now) this.passes.delete(pass)
    const pass = randomBytes(32).toString('base64url')
    this.passes.set(pass, { id: `view-${randomBytes(8).toString('hex')}`, device: v.device.id, owner: v.userId, guest, until: now + VIEW_MS })
    return { pass, view_ms: VIEW_MS }
  }

  /** The guest's rights for the owner's device, or refused. Each use gives the pass its whole time again. */
  as(pass: unknown, device: DeviceRow | null): DeviceRow {
    const p = typeof pass === 'string' ? this.passes.get(pass) : undefined
    const stands = p && device && device.id === p.device && this.hub.userOf(device) === p.owner && this.hub.access.isHubOwner(p.owner) && p.until >= performance.now() && this.hub.guests.here(p.guest)
    // 410 and not 401 to a device that is signed in: an app answers a 401 with a new sign-in, which would not help.
    if (!stands) throw new HttpError(device ? 410 : 401, 'This view is over')
    p.until = performance.now() + VIEW_MS
    return { ...device, id: p.id, userId: p.guest, kind: 'web', viewedBy: { deviceId: p.device, userId: p.owner } }
  }

  end(guest: string) {
    for (const [pass, p] of this.passes) if (p.guest === guest) this.passes.delete(pass)
  }
}

/** Only reading, whatever the address: asked before any route is looked for. */
export function onlyReads(req: http.IncomingMessage) {
  if (req.headers[VIEW_HEADER] !== undefined && req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(403, 'A view only reads')
}
