// Who may do a Dock act, and with whose press (dock-protocol.md 6e, Reviewer 22 Dec 15:50):
// - the key of a Windows or Linux device's store, which this hub keeps for it;
// - the mark "may confirm for others", given only by a press on a device that has it, or by a command on the hub's
//   computer. A device that was just paired never has it: pairing takes no press, and its key may lie in a file;
// - a confirm asked for by a device that cannot confirm by itself, and given on a device with that mark.

import crypto from 'node:crypto'
import { DockError, type DockStore } from './dock.ts'

// --- the store's key

// Makes the key of this device's store, once. Opening never makes one: a hub put back from a backup has none, and a new
// key would be the wrong one for the store that is there.
export async function makeStoreKey(dock: DockStore, device: string) {
  const key = crypto.randomBytes(32)
  const made = await dock.db.execute({ sql: 'INSERT INTO dock_keys (device, key, created) VALUES (?, ?, ?) ON CONFLICT (device) DO NOTHING', args: [device, key, Date.now()] })
  if (made.rowsAffected !== 1) throw new DockError(409, 'This device has a key: open with it')
  return key.toString('base64')
}

export async function storeKey(dock: DockStore, device: string) {
  const row = (await dock.db.execute({ sql: 'SELECT key FROM dock_keys WHERE device = ?', args: [device] })).rows[0]
  return row ? Buffer.from(row['key'] as Uint8Array).toString('base64') : null
}

export const hasStoreKey = async (dock: DockStore, device: string) => (await dock.db.execute({ sql: 'SELECT 1 FROM dock_keys WHERE device = ?', args: [device] })).rows.length > 0

// --- who may confirm for others

export const mayConfirm = async (dock: DockStore, device: string) => (await dock.db.execute({ sql: 'SELECT 1 FROM dock_confirmers WHERE device = ?', args: [device] })).rows.length > 0

export async function confirmers(dock: DockStore) {
  return (await dock.db.execute('SELECT device, by_device, at FROM dock_confirmers ORDER BY at')).rows.map((r) => ({ device: String(r['device']), by: r['by_device'] == null ? null : String(r['by_device']), at: Number(r['at']) }))
}

// `by`: the marked device whose person pressed; null for the command on the hub's computer.
export async function markConfirmer(dock: DockStore, device: string, by: string | null) {
  await dock.db.execute({ sql: 'INSERT INTO dock_confirmers (device, by_device, at) VALUES (?, ?, ?) ON CONFLICT (device) DO NOTHING', args: [device, by, Date.now()] })
}

// --- which of my devices a device id of the crate is

// A device says which id its store has. It is only its own word, so it names itself and nothing else; what it says is
// shown with when it signed in. An id that two devices say names neither, until one of them is signed out or says
// another: the hub cannot tell whose it is, and must not show one for the other.
export async function tellCrateId(dock: DockStore, device: string, id: unknown) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(id)) throw new DockError(400, 'id is required')
  const { rowsAffected } = await dock.db.execute({ sql: 'INSERT INTO dock_ids (device, id) VALUES (?, ?) ON CONFLICT (device) DO UPDATE SET id = excluded.id WHERE id != excluded.id', args: [device, id] })
  // A device just set up: his others show it now, to be let in.
  if (rowsAffected) dock.onNews()
  const other = (await dock.db.execute({ sql: 'SELECT 1 FROM dock_ids WHERE id = ? AND device != ?', args: [id, device] })).rows[0]
  if (other) throw new DockError(409, 'Another device says this id too')
}

// My devices for the page that adds one: which are in my own group, and the id each says its store has.
export async function ownDevices(dock: DockStore, people: People, members: string[]) {
  const ids = new Map([...(await crateIds(dock))].map(([id, device]) => [device, id]))
  return (await people.all()).map((d) => ({ ...d, in: members.includes(d.id), dock_id: ids.get(d.id) ?? null }))
}

async function crateIds(dock: DockStore) {
  return new Map((await dock.db.execute('SELECT min(device) AS device, id FROM dock_ids GROUP BY id HAVING count(*) = 1')).rows.map((r) => [String(r['id']), String(r['device'])]))
}

// --- a confirm from another device

export type DeviceFacts = { id: string; name: string; kind: string; signed_in: number }
export type People = {
  // Another signed-in device of the same person, with what the hub itself knows of it.
  facts: (device: string) => Promise<DeviceFacts | null>
  // It has a passkey or a key behind a user check at all.
  canConfirm: (device: string) => Promise<boolean>
  // Every signed-in device of the same person.
  all: () => Promise<DeviceFacts[]>
}

// What the page on the confirming device shows. The hub writes all of it: from the asking device comes only which act.
export type Page = {
  act: string
  // The other hub's address, for a link that is accepted.
  hub?: string
  // Accepting or inviting makes the group of my own devices with the same press.
  makes_own?: true
  // Which docks: the group of my own devices, or the one with the hub at this address.
  docks?: Array<{ own: true } | { hub: string | null }>
  // in_dock: in every one of these docks. To open a restored group: the devices that have not told their changes.
  devices?: Array<DeviceFacts & { in_dock: boolean }>
  // Devices named or left out that this hub does not know: the friend's, or one that is signed out.
  unknown?: number
  // A repair: my devices in these docks that it does not name.
  left_out?: DeviceFacts[]
}

type Ask = { id: string; asker: string; purpose: string; page: Page; adds: Set<string>; digits: string; until: number; state: 'waiting' | 'confirmed' | 'refused'; tried: boolean; by: string | null }
const ASK_MS = 2 * 60_000
const asks = new WeakMap<DockStore, Map<string, Ask>>()

function open(dock: DockStore) {
  let map = asks.get(dock)
  if (!map) asks.set(dock, (map = new Map()))
  for (const [asker, a] of map) if (a.until <= performance.now()) map.delete(asker)
  return map
}

export async function pageOf(dock: DockStore, people: People, asker: string, act: string, about: { hub?: string; makes_own?: true; docks?: string[]; devices?: string[] }): Promise<{ page: Page; adds: Set<string> }> {
  const page: Page = { act, ...(about.hub && { hub: about.hub }), ...(about.makes_own && { makes_own: true }) }
  const adds = new Set<string>()
  if (!about.docks) return { page, adds }
  const ids = await crateIds(dock)
  const members: Array<Set<string>> = []
  for (const d of about.docks) members.push(new Set(await dock.devicesOf(d)))
  const inside = new Set(members.flatMap((m) => [...m]))
  const named = about.devices?.map((id) => ids.get(id)) ?? (await dock.untold(about.docks[0]!))
  const known = named.filter((d) => d !== undefined)
  page.docks = []
  for (const d of about.docks) page.docks.push((await dock.isOwn(d)) ? { own: true } : { hub: (await dock.peer(d))?.address ?? null })
  page.devices = []
  for (const device of known) {
    const facts = await people.facts(device)
    if (facts) page.devices.push({ ...facts, in_dock: members.every((m) => m.has(device)) })
  }
  page.unknown = named.length - page.devices.length
  if (act === 'add') {
    // A new device has told its id at the hub before it is added; one that has not cannot be shown, so it is not asked.
    if (page.unknown > 0) throw new DockError(409, 'The new device has not said who it is yet')
    if (known.includes(asker)) throw new DockError(409, 'A device does not add itself')
    for (const device of known) adds.add(device)
  }
  if (act === 'repair') {
    page.left_out = []
    for (const device of inside) if (!known.includes(device)) {
      const facts = await people.facts(device)
      if (facts) page.left_out.push(facts)
    }
  }
  return { page, adds }
}

// Someone must be able to answer: a marked device, still signed in as the same person, that is not the asking one nor
// one that is being added. Without one the app would show two digits for two minutes to nobody.
export async function someoneConfirms(dock: DockStore, people: People, asker: string, adds: Set<string>) {
  for (const { device } of await confirmers(dock)) if (device !== asker && !adds.has(device) && (await people.facts(device)) && (await people.canConfirm(device))) return
  throw new DockError(424, 'No other device of yours may confirm for this one')
}

// One open request per asking device: a new one takes the place of the last. The person types the two digits this
// device shows on the one that confirms, so a request nobody made does not go through.
export function ask(dock: DockStore, asker: string, purpose: string, what: { page: Page; adds: Set<string> }) {
  const a: Ask = { id: crypto.randomBytes(16).toString('base64url'), asker, purpose, ...what, digits: String(crypto.randomInt(10, 100)), until: performance.now() + ASK_MS, state: 'waiting', tried: false, by: null }
  open(dock).set(asker, a)
  dock.onAsk()
  return { id: a.id, digits: a.digits, seconds: ASK_MS / 1000 }
}

// The person no longer waits on the asking device.
export function withdrawAsk(dock: DockStore, asker: string) {
  if (open(dock).delete(asker)) dock.onAsk()
}

export function askState(dock: DockStore, asker: string, id: string) {
  const a = open(dock).get(asker)
  return a?.id === id ? a.state : 'over'
}

export async function asksFor(dock: DockStore, people: People, device: string) {
  const out: Array<{ id: string; from: DeviceFacts; page: Page; seconds: number }> = []
  for (const a of open(dock).values()) {
    if (a.state !== 'waiting' || a.asker === device || a.adds.has(device)) continue
    const from = await people.facts(a.asker)
    if (from) out.push({ id: a.id, from, page: a.page, seconds: Math.ceil((a.until - performance.now()) / 1000) })
  }
  return out
}

async function waiting(dock: DockStore, people: People, device: string, id: string) {
  const a = [...open(dock).values()].find((x) => x.id === id && x.state === 'waiting')
  // Not its own, not one that adds it, and only of the same person.
  if (!a || a.asker === device || a.adds.has(device) || !(await people.facts(a.asker))) throw new DockError(404, 'This request is over')
  return a
}

export const askPurpose = (a: { id: string; asker: string; purpose: string }) => `dock-for:${crypto.createHash('sha256').update(JSON.stringify([a.id, a.asker, a.purpose])).digest('base64url')}`

// The digits, once: a wrong try ends the request.
export async function typed(dock: DockStore, people: People, device: string, id: string, digits: unknown) {
  const a = await waiting(dock, people, device, id)
  if (digits !== a.digits) {
    a.state = 'refused'
    dock.onAsk()
    throw new DockError(403, 'Not the number on that computer. Start there again.')
  }
  a.tried = true
  return askPurpose(a)
}

export async function toConfirm(dock: DockStore, people: People, device: string, id: string) {
  const a = await waiting(dock, people, device, id)
  if (!a.tried) throw new DockError(409, 'Type the number first')
  return a
}

export function given(dock: DockStore, a: Ask, by: string) {
  // The press took a moment: it counts only for the request that is still open.
  if (open(dock).get(a.asker) !== a || a.state !== 'waiting') throw new DockError(410, 'This request is over')
  a.state = 'confirmed'
  a.by = by
  dock.onAsk()
}

export async function refuse(dock: DockStore, people: People, device: string, id: string) {
  ;(await waiting(dock, people, device, id)).state = 'refused'
  dock.onAsk()
}

// The act itself, by the device that asked: once, for exactly this purpose, while the one that confirmed still may.
export async function useAsk(dock: DockStore, asker: string, purpose: string, id: unknown) {
  const a = open(dock).get(asker)
  if (!a || a.id !== id || a.state !== 'confirmed' || a.purpose !== purpose) throw new DockError(403, 'Not confirmed for this')
  open(dock).delete(asker)
  if (!a.by || !(await mayConfirm(dock, a.by))) throw new DockError(403, 'Not confirmed for this')
}
