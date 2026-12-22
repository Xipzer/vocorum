// Dock, the routes for this hub's own devices (dock-protocol.md section 8). Owner only in version 1, and only when
// the hub runs with Dock on (VOCORUM_DOCK=1): without it none of these exist and /client/state names no `dock-v1`.
// The hub-to-hub listener, invites and the passkey confirmation are not here yet.

import type http from 'node:http'
import { HttpError } from './auth.ts'
import { DockError, type DockStore, type Envelope, type Taken } from './dock.ts'
import { match, readJson } from './http.ts'
import crypto from 'node:crypto'
import { DOCK_PEER_LIMIT, confirmStatement, makeLink, readLink, type DockListener } from './dock-listener.ts'

export const DOCK_FEATURE = 'dock-v1'
// The largest request: a change and its Welcome beside it, each an envelope of at most 64 KB padded, as base64.
const DOCK_JSON_LIMIT = 2 * DOCK_PEER_LIMIT

type Send = (status: number, value: unknown) => void

// A fresh passkey for one act of this device (step-up.ts): good once within five minutes, for that purpose only.
export type DockStepUp = { options: (purpose: string) => Promise<unknown>; confirmed: (purpose: string, body: Record<string, unknown>) => Promise<unknown> }

const ACTIONS = new Set(['add', 'remove', 'repair'])
const sha = (text: string) => crypto.createHash('sha256').update(text).digest('base64url')
const WINDOW_MS = 5 * 60_000

// One press for a whole action (Reviewer, 22 Dec): adding a device opens a window for this device and these docks, in
// which the hub signs each statement by itself; accepting one link opens one for retrying it while the other hub
// does not answer. Five minutes, in memory: a restart closes them all.
// An action's window names the docks, the action and exactly the devices it adds or removes (Reviewer, 22 Dec): a
// session held for those five minutes can sign nothing else. Epoch and commit hash stay free, so a refused commit
// built again needs no new press.
type Window = { device: string; purpose: string; docks: Set<string> | null; action?: string; devices?: string; until: number }
const windows = new WeakMap<DockStore, Window[]>()
function openWindow(dock: DockStore, w: Window) {
  const now = Date.now()
  const list = (windows.get(dock) ?? []).filter((x) => x.until > now)
  list.push(w)
  windows.set(dock, list)
}
function inWindow(dock: DockStore, device: string, test: (w: Window) => boolean) {
  const now = Date.now()
  return (windows.get(dock) ?? []).some((w) => w.device === device && w.until > now && test(w))
}
// A press, or an open window for the same purpose: the press opens one.
async function pressed(dock: DockStore, device: string, stepUp: DockStepUp, purpose: string, body: Record<string, unknown>, docks: Set<string> | null = null) {
  if (body['challengeId'] === undefined && inWindow(dock, device, (w) => w.purpose === purpose)) return
  await stepUp.confirmed(purpose, body)
  openWindow(dock, { device, purpose, docks, until: Date.now() + WINDOW_MS })
}
// Accepting names the whole link, not only its dock id: two links may carry one id with another hub behind it.
const acceptPurpose = (link: { dock: string; address: string; fingerprint: string }) => `dock-accept:${sha(`${link.dock}|${link.address}|${link.fingerprint}`)}`
const docksOf = (value: unknown) => {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64 || value.some((d) => typeof d !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(d))) throw new HttpError(400, 'docks are required')
  return [...new Set(value as string[])].sort()
}
const devicesOf = (value: unknown) => {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64 || value.some((d) => typeof d !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(d))) throw new HttpError(400, 'devices are required')
  return [...new Set(value as string[])].sort()
}
const actionOf = (value: unknown) => {
  if (typeof value !== 'string' || !ACTIONS.has(value)) throw new HttpError(400, 'action is add, remove or repair')
  return value
}
const actPurpose = (docks: string[], action: string, devices: string[]) => `dock-act:${sha(JSON.stringify([docks, action, devices]))}`

// What a passkey is asked for. Inviting and accepting let another person's hub in, so they take one, as adding a device
// does (Reviewer, 22 Dec); undocking and withdrawing never do. A change's purpose names the hash of its statement.
function purposeOf(body: Record<string, unknown>, dock: DockStore, device: string): Promise<string> | string {
  if (body['for'] === 'invite') return 'dock-invite'
  if (body['for'] === 'accept') {
    const link = readLink(body['link'])
    if (!link) throw new HttpError(400, 'Not a dock link')
    return acceptPurpose(link)
  }
  if (body['for'] === 'own') return 'dock-own'
  if (body['for'] === 'act') return actPurpose(docksOf(body['docks']), actionOf(body['action']), devicesOf(body['devices']))
  if (body['for'] === 'confirm') return statementOf(body, dock, device).then((s) => `dock-confirm:${sha(s)}`)
  throw new HttpError(400, 'for is invite, accept, act or confirm')
}

async function statementOf(body: Record<string, unknown>, dock: DockStore, device: string) {
  const { dock: id, repair, epoch, commit_hash: hash, action, devices } = body as { dock?: unknown; repair?: unknown; epoch?: unknown; commit_hash?: unknown; action?: unknown; devices?: unknown }
  if (typeof id !== 'string' || !Number.isSafeInteger(repair) || (repair as number) < 0 || !Number.isSafeInteger(epoch) || (epoch as number) < 0) throw new HttpError(400, 'Bad statement')
  if (typeof hash !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(hash) || typeof action !== 'string' || !ACTIONS.has(action)) throw new HttpError(400, 'Bad statement')
  if (!Array.isArray(devices) || devices.length === 0 || devices.length > 64 || devices.some((d) => typeof d !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(d)) || new Set(devices).size !== devices.length) throw new HttpError(400, 'Bad statement')
  // Only a device in that dock confirms its changes.
  if (!(await dock.has(id, device))) throw new HttpError(404, 'Not in this dock')
  return confirmStatement(id, repair as number, epoch as number, hash, action, devices as string[])
}

const turnOf = (value: unknown) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new HttpError(400, 'turn is required')
  return value
}

// True when the request was a Dock route and was answered.
export async function dockClientRoute(dock: DockStore, device: string, owner: boolean, req: http.IncomingMessage, method: string, pathname: string, send: Send, samePerson: (device: string) => Promise<boolean>, listener: DockListener | null, stepUp: DockStepUp): Promise<boolean> {
  if (!pathname.startsWith('/client/docks')) return false
  // Only a device in my own group invites or accepts (change 1: a new device has no docks of its own).
  const inOwnGroup = async () => {
    const own = await dock.ownGroup(samePerson)
    if (!own) throw new HttpError(409, 'Make the group of your own devices first')
    if (!own.devices.includes(device)) throw new HttpError(403, 'Approve this device from one of your others first')
  }
  if (!owner) throw new HttpError(403, 'Only the hub owner docks')
  try {
    if (method === 'GET' && pathname === '/client/docks') {
      send(200, { docks: await dock.list(), invites: await dock.invites() })
      return true
    }
    if (method === 'POST' && pathname === '/client/docks/passkey') {
      const body = await readJson<Record<string, unknown>>(req)
      send(200, await stepUp.options(await purposeOf(body, dock, device)))
      return true
    }
    // A change confirmed with the passkey: the hub signs exactly the statement the device declared (3.2). The receiving
    // devices check it against the commit, so the hub need not see what a sealed commit does.
    if (method === 'POST' && pathname === '/client/docks/confirm') {
      if (!listener) throw new HttpError(503, 'The dock listener is off')
      const body = await readJson<Record<string, unknown>>(req)
      const statement = await statementOf(body, dock, device)
      // Inside an action's window for this dock the hub signs by itself; otherwise this statement takes its own press.
      const named = JSON.stringify(devicesOf(body['devices']))
      const covered = body['challengeId'] === undefined && inWindow(dock, device, (w) => w.docks?.has(String(body['dock'])) === true && w.action === body['action'] && w.devices === named)
      if (!covered) await stepUp.confirmed(`dock-confirm:${sha(statement)}`, body)
      send(200, { signature: listener.signConfirmation(statement) })
      return true
    }
    // One press for a whole action on these docks (adding a device): the window, then each statement inside it.
    if (method === 'POST' && pathname === '/client/docks/act') {
      const body = await readJson<Record<string, unknown>>(req)
      const [docks, action, devices] = [docksOf(body['docks']), actionOf(body['action']), devicesOf(body['devices'])]
      for (const id of docks) if (!(await dock.has(id, device))) throw new HttpError(404, 'Not in this dock')
      const purpose = actPurpose(docks, action, devices)
      await stepUp.confirmed(purpose, body)
      openWindow(dock, { device, purpose, docks: new Set(docks), action, devices: JSON.stringify(devices), until: Date.now() + WINDOW_MS })
      send(200, { until: Date.now() + WINDOW_MS })
      return true
    }
    // An invite: the link holds where this hub's listener is, its certificate's fingerprint, the dock and a one-time
    // token, nothing else. The same attempt again takes the old link back and gives a new one.
    // The group of my own devices (3.3), made by the first one with the passkey.
    if (method === 'POST' && pathname === '/client/docks/own') {
      const body = await readJson<Record<string, unknown>>(req)
      if (typeof body['dock'] !== 'string') throw new HttpError(400, 'dock is required')
      await stepUp.confirmed('dock-own', body)
      await dock.createOwn(body['dock'], device, samePerson)
      send(200, { dock: body['dock'] })
      return true
    }
    if (method === 'POST' && pathname === '/client/docks') {
      if (!listener) throw new HttpError(503, 'The dock listener is off')
      const body = await readJson<{ attempt?: unknown }>(req)
      if (typeof body.attempt !== 'string') throw new HttpError(400, 'attempt is required')
      await inOwnGroup()
      await stepUp.confirmed('dock-invite', body)
      const made = await dock.invite(device, body.attempt)
      send(200, { dock: made.dock, link: makeLink(listener.address(), made.dock, listener.fingerprint(), made.token), expires: made.expires })
      return true
    }
    if (method === 'POST' && pathname === '/client/docks/accept') {
      if (!listener) throw new HttpError(503, 'The dock listener is off')
      const body = await readJson<{ link?: unknown }>(req)
      const link = readLink(body.link)
      if (!link) throw new HttpError(400, 'Not a dock link')
      await inOwnGroup()
      await pressed(dock, device, stepUp, acceptPurpose(link), body as Record<string, unknown>)
      // The row first (joining), then hello: a crash between them is finished by the same link again.
      // Already docked with this link (pressed again a day later): nothing to knock for.
      if (!(await dock.join(link.dock, device, { ca: link.fingerprint, address: link.address }))) {
        send(200, { dock: link.dock })
        return true
      }
      const { dockKey } = await listener.knock(link).catch(async (error: unknown) => {
        if (error instanceof DockError && error.status === 410) await dock.notJoined(link.dock)
        throw error
      })
      await dock.joined(link.dock, dockKey)
      send(200, { dock: link.dock })
      return true
    }
    let w = match('/client/docks/invites/:dock', pathname)
    if (w && method === 'DELETE') {
      await dock.withdraw(w['dock']!)
      send(200, { ok: true })
      return true
    }
    w = match('/client/docks/:id', pathname)
    // The group of my own devices is never undocked by a request: it asks for no passkey.
    if (w && method === 'DELETE' && (await dock.isOwn(w['id']!))) throw new HttpError(403, 'The group of your own devices stays')
    if (w && method === 'DELETE') {
      // An invite nobody used yet ends for good; a dock is undocked (the app asks first).
      await dock.withdraw(w['id']!)
      const peer = await dock.peer(w['id']!)
      if (await dock.known(w['id']!)) await dock.undock(w['id']!)
      if (peer && listener) void listener.tellUndock(peer, w['id']!)
      send(200, { ok: true })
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
      // A repair is confirmed with the passkey (6.4). Without it a stolen device could use up the repair numbers.
      if (envelope.kind === 'welcome' && envelope.repair !== 0 && !listener?.repairConfirmed(envelope)) throw new HttpError(403, 'A repair takes the passkey')
      if (envelope.kind === 'commit' || envelope.kind === 'welcome') send(200, await dock.submit(p['id']!, envelope, { device }, body.welcome))
      else send(200, await dock.fromDevice(p['id']!, device, envelope))
      return true
    }
    // A device tells the changes it took (section 11), its newest 1,024 at most, oldest first, and only to a restored
    // hub: it catches up from them; a restored self group opens once every one of its devices has told.
    p = match('/client/docks/:id/list', pathname)
    if (p && method === 'POST') {
      const body = await readJson<{ list?: unknown }>(req, DOCK_JSON_LIMIT)
      if (!Array.isArray(body.list) || body.list.length > 1024) throw new HttpError(400, 'list is required')
      if (!(await dock.has(p['id']!, device))) throw new HttpError(404, 'Not in this dock')
      send(200, await dock.learn(p['id']!, body.list as Taken[], 'device', device))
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
