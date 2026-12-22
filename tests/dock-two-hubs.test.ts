// Dock, version 1: two throwaway hubs on one machine, each with its own owner and device.
// Nothing is shared or exposed: both hubs listen on loopback in temporary folders.
// Each dock step waits for the part it needs (dock-protocol.md section 9). While that part does not exist the
// step is a todo; once it exists, the step fails until it is written, so nothing passes empty.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DockStore, type Envelope } from '../src/dock.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

type TestHub = Awaited<ReturnType<typeof startTestHub>>

const root = path.resolve(import.meta.dirname, '..')
const PARTS = { hub: 'src/dock.ts', crate: 'crates/vocorum-dock/Cargo.toml' } as const

function step(name: string, needs: Array<keyof typeof PARTS>) {
  const present = needs.filter((part) => fs.existsSync(path.join(root, PARTS[part])))
  if (present.length === 0) return it.todo(name)
  it(name, () => {
    throw new Error(`Not written yet, but ${present.map((part) => PARTS[part]).join(' and ')} exists: write this step before landing it`)
  })
}

// A fresh passkey for one dock act of this device (step-up.ts).
async function passkey(device: TestDevice, json: Record<string, unknown>) {
  const { challengeId, options } = await device.json('/client/docks/passkey', { method: 'POST', json })
  return { challengeId, response: device.authenticator.authenticate(options, device.origin) }
}

const nonce = () => crypto.randomBytes(16).toString('base64url')
const framed = (label: string) => {
  const out = Buffer.alloc(256)
  out.writeUInt32BE(label.length, 0)
  out.write(label, 4)
  return out.toString('base64')
}
const env = (dock: string, over: Partial<Envelope> = {}): Envelope => ({ v: 1, dock, kind: 'app', repair: 0, epoch: 1, to: 'group', nonce: nonce(), alert: false, body: framed('sealed'), ...over })
const until = async (check: () => Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check()) return true
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

describe('dock between two hubs', () => {
  let home: TestHub
  let friend: TestHub
  let homeDevice: TestDevice
  let friendDevice: TestDevice
  let turn = 0
  const idOf = async (h: TestHub, name: string) => (await h.hub.store.listDevices()).find((d) => d.name === name)!.id
  const send = (device: TestDevice, dock: string, envelope: Envelope) => device.fetch(`/client/docks/${dock}/mail`, { method: 'POST', json: { envelope, turn: ++turn } })
  const mail = async (device: TestDevice, dock: string) => (await device.json(`/client/docks/${dock}/mail`)) as { run: string; items: Array<{ seq: number; kind: string; nonce: string }>; seen: number }

  // Docking over the routes alone: an invite with a press, the link accepted with a press, and the inviting device's
  // first Welcome. (The safety code between the devices is the crate's, in the steps that need it.)
  async function dock() {
    const invite = await homeDevice.json('/client/docks', { method: 'POST', json: { attempt: nonce(), ...(await passkey(homeDevice, { for: 'invite' })) } })
    const accepted = await friendDevice.json('/client/docks/accept', { method: 'POST', json: { link: invite.link, ...(await passkey(friendDevice, { for: 'accept', link: invite.link })) } })
    const id = accepted.dock as string
    expect((await send(homeDevice, id, env(id, { kind: 'welcome', epoch: -1, body: framed('first welcome') }))).status).toBe(200)
    expect(await until(async () => (await mail(friendDevice, id)).items.some((i) => i.kind === 'welcome'))).toBe(true)
    return id
  }

  beforeAll(async () => {
    process.env['VOCORUM_DOCK'] = '1'
    ;[home, friend] = await Promise.all([startTestHub(), startTestHub()])
    ;[homeDevice, friendDevice] = await Promise.all([pairedDevice(home.hub, 'home app'), pairedDevice(friend.hub, 'friend app')])
  }, 60_000)

  afterAll(async () => {
    delete process.env['VOCORUM_DOCK']
    await Promise.all([home?.cleanup(), friend?.cleanup()])
  })

  it('starts two separate hubs, each with its own owner, server and data', async () => {
    expect(home.paths.root).not.toBe(friend.paths.root)
    expect(home.config.guildId).not.toBe(friend.config.guildId)
    expect(home.config.ownerUserId).not.toBe(friend.config.ownerUserId)
    const [a, b] = await Promise.all([homeDevice.json('/client/state'), friendDevice.json('/client/state')])
    const ids = (state: { guilds?: Array<{ id: string }> }) => new Set((state.guilds ?? []).map((g) => g.id))
    expect(ids(a).size).toBeGreaterThan(0)
    expect(ids(b).size).toBeGreaterThan(0)
    for (const id of ids(a)) expect(ids(b).has(id)).toBe(false)
  })

  step('docks with a one-time link and stays unverified until both devices finish SAS', ['hub', 'crate'])
  step('a mismatched SAS run leaves a lasting warning and no dock', ['crate'])
  step('sends a text message each way; each hub stores only padded ciphertext and no label', ['hub', 'crate'])
  it('holds mail for an offline device and delivers it when it returns', async () => {
    const id = await dock()
    // The friend's app is away; three messages wait at his hub, in order, and go once taken.
    const sent = [env(id), env(id), env(id)]
    for (const m of sent) expect((await send(homeDevice, id, m)).status).toBe(200)
    expect(await until(async () => (await mail(friendDevice, id)).items.filter((i) => i.kind === 'app').length === 3)).toBe(true)
    const back = await mail(friendDevice, id)
    expect(back.items.filter((i) => i.kind === 'app').map((i) => i.nonce)).toEqual(sent.map((m) => m.nonce))
    const last = back.items.at(-1)!
    expect((await friendDevice.fetch(`/client/docks/${id}/ack`, { method: 'POST', json: { run: back.run, seq: last.seq, turn: ++turn } })).status).toBe(200)
    expect((await mail(friendDevice, id)).items).toEqual([])
  }, 60_000)
  it('the inviting hub orders commits; a second commit for the same epoch is told "epoch moved"', async () => {
    const id = await dock()
    const mine = env(id, { kind: 'commit', epoch: 1, body: framed('home refresh') })
    const answer = (await (await send(homeDevice, id, mine)).json()) as { accepted: boolean; hash: string }
    expect(answer).toMatchObject({ accepted: true })
    const his = env(id, { kind: 'commit', epoch: 1, body: framed('friend refresh') })
    expect(await (await send(friendDevice, id, his)).json()).toEqual({ forwarded: true })
    // His came too late: the ordering hub names the one it took, and he gets that one.
    expect(await until(async () => (await mail(friendDevice, id)).items.some((i) => i.nonce === mine.nonce))).toBe(true)
    expect((await friend.hub.dock!.epochList(id)).filter((t) => t.epoch === 1).map((t) => t.hash)).toEqual([answer.hash])
    expect((await home.hub.dock!.epochList(id)).filter((t) => t.epoch === 1).map((t) => t.hash)).toEqual([answer.hash])
  }, 60_000)
  step('a hub-made Add, an external commit or an external proposal is refused by the devices', ['crate'])
  step('an Add or Remove committed by the other person, or by an unpinned device, is refused', ['crate'])
  step('a fork shows "out of step" and is repaired by a fresh group with the pinned devices only', ['hub', 'crate'])
  step('after a removal is accepted, new messages cannot be read with the removed device keys', ['crate'])
  step('a device of the other person that has not caught up is shown and sends nothing until it has', ['crate'])
  step('a removal hidden by the ordering hub shows "not delivered", and no repair brings the removed device back', ['hub', 'crate'])
  step('adding, removing or repairing without a fresh user check is refused by the device and by its own hub', ['hub', 'crate'])
  step('nothing written by a removed device is shown after its removal, whatever its epoch (probe 1)', ['crate'])
  step('a commit that changes the committer signature key or credential is refused (probe 2)', ['crate'])
  step('only inline Adds or Removes of the committer own devices pass; a friend proposal carried in my commit is refused (probe 3)', ['crate'])
  step('an Add or Remove without its own hub signed passkey confirmation is refused, also when disguised as a refresh (probe 4)', ['hub', 'crate'])
  step('a crash after "accepted" recovers by asking the hub for the hash (probe 5)', ['hub', 'crate'])
  step('no last-resort key package is ever published; a Welcome opens once (probe 6)', ['crate'])
  step('two removals that throw out each other maker stop the dock until a new safety code', ['hub', 'crate'])
  step('a repair with a repair number not above the highest seen is refused', ['crate'])
  it('a sequencer restored from a backup takes no commit until the epoch lists agree', async () => {
    const id = await dock()
    await send(homeDevice, id, env(id, { kind: 'commit', epoch: 1, body: framed('one') }))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-dock-restored-'))
    const restored = await DockStore.open(path.join(dir, 'dock.db'))
    try {
      await restored.restoreDocks(await home.hub.dock!.backupRows())
      expect(await restored.submit(id, env(id, { kind: 'commit', epoch: 2, body: framed('two') }), { device: await idOf(home, 'home app') }).then(() => 0, (e: { status: number }) => e.status)).toBe(409)
      await restored.learn(id, await friend.hub.dock!.epochList(id), 'peer')
      expect(await restored.submit(id, env(id, { kind: 'commit', epoch: 2, body: framed('two') }), { device: await idOf(home, 'home app') })).toMatchObject({ accepted: true })
    } finally {
      restored.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
  step('a stopped safety-code run stays as failed; three failures kill the link', ['hub', 'crate'])
  step('docked text with a link, picture address and emoji causes no request from either hub or the web view', ['hub', 'crate'])
  step('a Workspace page or site cannot call any dock_* command', ['crate'])
  it('a dock.db made or restored gets a new run id; a device seeing another run reads from the start', async () => {
    const id = await dock()
    const m = env(id)
    await send(friendDevice, id, m)
    expect(await until(async () => (await mail(homeDevice, id)).items.some((i) => i.nonce === m.nonce))).toBe(true)
    const first = await mail(homeDevice, id)
    const last = first.items.at(-1)!.seq
    // A cursor from another run reads from the start; one from this run reads after it.
    const other = await homeDevice.json(`/client/docks/${id}/mail?run=another-run&after=${last}`)
    expect(other.items.map((i: { seq: number }) => i.seq)).toEqual(first.items.map((i) => i.seq))
    expect((await homeDevice.json(`/client/docks/${id}/mail?run=${first.run}&after=${last}`)).items).toEqual([])
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-dock-run-'))
    const restored = await DockStore.open(path.join(dir, 'dock.db'))
    try {
      await restored.restoreDocks(await home.hub.dock!.backupRows())
      expect(restored.run).not.toBe(first.run)
    } finally {
      restored.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
  it('a mail sent twice with one nonce is stored once; a commit sent twice is answered accepted twice', async () => {
    const id = await dock()
    const m = env(id)
    await send(homeDevice, id, m)
    await send(homeDevice, id, m)
    expect(await until(async () => (await mail(friendDevice, id)).items.some((i) => i.nonce === m.nonce))).toBe(true)
    await new Promise((r) => setTimeout(r, 1500))
    expect((await mail(friendDevice, id)).items.filter((i) => i.nonce === m.nonce)).toHaveLength(1)
    const c = env(id, { kind: 'commit', epoch: 1, body: framed('twice') })
    const a = await (await send(homeDevice, id, c)).json()
    expect(await (await send(homeDevice, id, c)).json()).toEqual(a)
    expect(a).toMatchObject({ accepted: true })
  }, 60_000)
  it('a full mailbox answers 507 and the peer outbox keeps the mail', async () => {
    const id = await dock()
    // His box fills with mail he has not taken: his hub answers 507 and the home hub keeps the next one in line.
    let full = 0
    for (let i = 0; i < 6000 && !full; i++) full = await friend.hub.dock!.deliver(id, env(id, { body: framed(`fill ${i}`) })).then(() => 0, (e: { status: number }) => e.status)
    expect(full).toBe(507)
    const kept = env(id)
    await send(homeDevice, id, kept)
    expect(await until(async () => Number((await home.hub.dock!.db.execute({ sql: 'SELECT out_tries FROM docks WHERE id = ?', args: [id] })).rows[0]!['out_tries']) > 0)).toBe(true)
    expect((await home.hub.dock!.db.execute({ sql: 'SELECT COUNT(*) AS n FROM dock_outbox WHERE dock = ? AND nonce = ?', args: [id, kept.nonce] })).rows[0]!['n']).toBe(1)
  }, 120_000)
  step('the store stays shut until unlocked, and shuts on idle and screen lock', ['crate'])
  step('a docked link opens nothing until the person confirms the sheet', ['crate'])
  it('undock from either side drops queued mail at once and refuses anything later', async () => {
    const id = await dock()
    await send(friendDevice, id, env(id))
    expect((await friendDevice.fetch(`/client/docks/${id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await friend.hub.dock!.db.execute({ sql: 'SELECT COUNT(*) AS n FROM dock_outbox WHERE dock = ?', args: [id] })).rows[0]!['n']).toBe(0)
    expect((await send(friendDevice, id, env(id))).status).toBe(410)
    // The other side hears it once, or by the 410 at its next send.
    await send(homeDevice, id, env(id))
    expect(await until(async () => (await home.hub.dock!.list()).every((d) => d.id !== id))).toBe(true)
    expect((await send(homeDevice, id, env(id))).status).toBe(410)
  }, 60_000)
  step('a replayed envelope is shown once', ['hub', 'crate'])
  step('no marker text, label or code appears in either hub folder, database, WAL, log or backup after a full run', ['hub', 'crate'])
})
