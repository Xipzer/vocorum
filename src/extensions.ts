// Built-in extensions an edition compiles into the hub. Each is made with the
// hub, started after everything else and stopped first, and answers its own
// client routes under /client/x/<id>/ (after the device session, Origin and
// identity checks every client route gets). Public Vocorum ships none.

import type { Outcome } from './today-types.ts'
import type http from 'node:http'
import type { Surfaces } from './usage/allow.ts'
import type { Viewer } from './client-api.ts'
import type { Hub } from './hub.ts'
import type { UpdateSource } from './updates.ts'

export type HubExtension = {
  id: string
  // Surfaces of its own that the owner's usage counts may name (src/usage/allow.ts), beside the app's.
  counts?: Surfaces
  /** Where its page has more than one behind its address: a plain word for each, so that his record (telemetry.ts) says which he opened. */
  views?: string[]
  start?(): Promise<void> | void
  stop?(): Promise<void> | void
  // undefined: not this extension's path. null answers 204, anything else is sent as JSON.
  // The viewer is anyone with a device session: check who they are (access.isHubOwner, access.can).
  handleClient?(req: http.IncomingMessage, pathname: string, viewer: Viewer): Promise<unknown>
  /** Work of agents that is in place, for the Today board (today.ts): known, not guessed, with the thread it was done in. */
  outcomes?(since: number): Promise<Outcome[]>
}

export type HubExtensionFactory = (hub: Hub) => HubExtension

export const extensions: HubExtensionFactory[] = []

// Other ways this edition's hubs are put in place and updated, besides a git checkout
// (src/updates.ts). The first that says it runs a folder updates it.
export const updateSources: UpdateSource[] = []
