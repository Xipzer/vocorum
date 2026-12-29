// A fresh confirm for one action by one device: a passkey in a browser, or the app's key behind
// Touch ID, Face ID or Windows Hello. Each confirm names its purpose ("vault-reveal:NAME",
// "terminal:MACHINE"), so one given for one thing cannot be used for another, and is good once
// within five minutes.

import crypto from 'node:crypto'
import type http from 'node:http'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import type { Hub } from './hub.ts'

const STEP_UP_MS = 5 * 60_000

type Confirming = { purpose: string; deviceId: string; at: number; challenge?: string }

export class StepUp {
  private challenges = new Map<string, Confirming>()

  constructor(private readonly hub: Hub) {}

  async options(v: Viewer, purpose: string, origin: string | null) {
    if (v.device.kind === 'app') {
      const challenge = crypto.randomBytes(32).toString('base64url')
      const challengeId = crypto.randomBytes(16).toString('base64url')
      this.challenges.set(challengeId, { purpose, deviceId: v.device.id, at: performance.now(), challenge })
      return { challengeId, challenge, purpose }
    }
    if (!origin) throw new HttpError(400, 'Confirm from the app or a browser')
    const options = await this.hub.auth.loginOptions(origin)
    this.challenges.set(options.challengeId, { purpose, deviceId: v.device.id, at: performance.now() })
    return options
  }

  /** Null: he confirms. Open in a browser on the hub's own computer it has no passkey: then to sit there is what counts, and this is the
   *  one place that says so. `alone`: only as long as he has no device that could confirm. Else why not. */
  async sitsThere(req: http.IncomingMessage, v: Viewer, { alone = false } = {}): Promise<{ no?: string } | null> {
    if (!v.device.local) return null
    if (!this.hub.atThisComputer(req)) return { no: 'Open Vocorum on the hub computer for this' }
    if (alone && (await this.hub.settings.elsewhere.confirmers(v.userId)).length) return { no: 'Confirm this on a device of yours that can' }
    return {}
  }

  /** As `confirmed`, but for who sits at the hub's own computer. */
  async confirmedOrThere(req: http.IncomingMessage, v: Viewer, purpose: string, body: Record<string, unknown>, origin: string | null, how?: { alone?: boolean }) {
    const there = await this.sitsThere(req, v, how)
    if (there?.no) throw new HttpError(403, there.no)
    if (!there) await this.confirmed(v, purpose, body, origin)
  }

  async confirmed(v: Viewer, purpose: string, body: Record<string, unknown>, origin: string | null) {
    const id = typeof body['challengeId'] === 'string' ? body['challengeId'] : ''
    const confirming = this.challenges.get(id)
    this.challenges.delete(id)
    for (const [key, c] of this.challenges) if (performance.now() - c.at > STEP_UP_MS) this.challenges.delete(key)
    if (!confirming || confirming.purpose !== purpose || confirming.deviceId !== v.device.id || performance.now() - confirming.at > STEP_UP_MS) throw new HttpError(400, 'Confirm with your passkey again')
    if (v.device.kind === 'app') {
      if (!confirming.challenge) throw new HttpError(400, 'Confirm on this device again')
      return this.hub.auth.verifyAppApproval(v.device.id, confirming.challenge, purpose, body)
    }
    if (!origin) throw new HttpError(400, 'Confirm from the app or a browser')
    const { device } = await this.hub.auth.login(origin, body, { stepUp: true })
    if (device.id !== v.device.id) throw new HttpError(403, 'Use the passkey of this device')
  }
}
