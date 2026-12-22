// Dock, the routes for this hub's own devices (dock-protocol.md section 8). Owner only in version 1, and only when
// the hub runs with Dock on (VOCORUM_DOCK=1): without it none of these exist and /client/state names no `dock-v1`.
// The hub-to-hub listener, invites and the passkey confirmation are not here yet.

import type http from 'node:http'
import { HttpError } from './auth.ts'
import { DockError, type DockStore, type Envelope } from './dock.ts'
import { match, readJson } from './http.ts'

export const DOCK_FEATURE = 'dock-v1'
// A request to these routes holds one envelope of at most 64 KB padded, as base64, with room for its header.
const DOCK_JSON_LIMIT = 96 * 1024 + 64 * 1024 / 3 + 4096

type Send = (status: number, value: unknown) => void

const turnOf = (value: unknown) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new HttpError(400, 'turn is required')
  return value
}

// True when the request was a Dock route and was answered.
export async function dockClientRoute(dock: DockStore, device: string, owner: boolean, req: http.IncomingMessage, method: string, pathname: string, send: Send, samePerson: (device: string) => Promise<boolean>): Promise<boolean> {
  if (!pathname.startsWith('/client/docks')) return false
  if (!owner) throw new HttpError(403, 'Only the hub owner docks')
  try {
    if (method === 'GET' && pathname === '/client/docks') {
      send(200, { docks: (await dock.backupRows()).filter((d) => d['state'] !== 'undocked').map((d) => ({ id: d['id'], role: d['role'], state: d['state'] })) })
      return true
    }
    let p = match('/client/docks/:id/mail', pathname)
    if (p && method === 'GET') {
      const q = new URL(req.url ?? '/', 'http://x').searchParams
      const after = Number(q.get('after') ?? 0)
      send(200, await dock.mail(p['id']!, device, { run: q.get('run') ?? undefined, after: Number.isSafeInteger(after) ? after : 0 }))
      return true
    }
    if (p && method === 'POST') {
      const body = await readJson<{ envelope?: Envelope; turn?: number; welcome?: { device: string; nonce: string; body: string } }>(req, DOCK_JSON_LIMIT)
      const envelope = body.envelope
      if (!envelope || typeof envelope !== 'object') throw new HttpError(400, 'envelope is required')
      // Written before the request takes effect: a crash between them costs a false number, never a missed copy.
      await dock.noteTurn(device, turnOf(body.turn))
      // A Welcome only for a signed-in device of the same person as the sender, not just any device of this hub.
      if (body.welcome !== undefined && (typeof body.welcome?.device !== 'string' || !(await samePerson(body.welcome.device)))) throw new HttpError(400, 'A Welcome is for a signed-in device of your own')
      if (envelope.kind === 'commit' || envelope.kind === 'welcome') send(200, await dock.submit(p['id']!, envelope, 'device', body.welcome))
      else send(200, await dock.fromDevice(p['id']!, device, envelope))
      return true
    }
    p = match('/client/docks/:id/ack', pathname)
    if (p && method === 'POST') {
      const body = await readJson<{ run?: string; seq?: number; read?: boolean; turn?: number }>(req)
      if (typeof body.run !== 'string' || typeof body.seq !== 'number' || !Number.isSafeInteger(body.seq)) throw new HttpError(400, 'run and seq are required')
      await dock.noteTurn(device, turnOf(body.turn))
      await dock.ack(p['id']!, device, { run: body.run, seq: body.seq, read: body.read === true })
      send(200, { ok: true })
      return true
    }
    p = match('/client/docks/:id/read', pathname)
    if (p && method === 'POST') {
      const body = await readJson<{ nonces?: unknown }>(req)
      if (!Array.isArray(body.nonces) || body.nonces.some((n) => typeof n !== 'string')) throw new HttpError(400, 'nonces are required')
      await dock.read(p['id']!, body.nonces as string[], device)
      send(200, { ok: true })
      return true
    }
    throw new HttpError(404, 'Not found')
  } catch (error) {
    if (error instanceof DockError) throw new HttpError(error.status, error.message)
    throw error
  }
}
