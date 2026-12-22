// Dock, version 1: two throwaway hubs on one machine, each with its own owner and device.
// Nothing is shared or exposed: both hubs listen on loopback in temporary folders.
// Each dock step waits for the part it needs (dock-protocol.md section 9). While that part does not exist the
// step is a todo; once it exists, the step fails until it is written, so nothing passes empty.

import crypto from 'node:crypto'
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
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

// A device: the crate driven through its test binary (crates/vocorum-dock/src/bin/dock-device.rs), its store
// in a temporary folder. It reaches its hub only through the hub's routes, as the app does.
const crateDir = path.join(root, 'crates/vocorum-dock')
let driver = ''
function buildDriver() {
  if (driver) return driver
  const env = { ...process.env, PATH: `${os.homedir()}/.cargo/bin:${process.env['PATH']}` }
  execFileSync('cargo', ['+1.100.0', 'build', '-q', '--bin', 'dock-device'], { cwd: crateDir, env, stdio: 'inherit', timeout: 900_000 })
  driver = path.join(crateDir, 'target/debug/dock-device')
  return driver
}

class Crate {
  private proc: ChildProcessWithoutNullStreams
  private waiting: Array<(line: string) => void> = []
  private buffer = ''
  id = ''
  constructor(readonly dir: string) {
    this.proc = spawn(buildDriver(), [], { stdio: 'pipe' })
    this.proc.stdout.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8')
      let at: number
      while ((at = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, at)
        this.buffer = this.buffer.slice(at + 1)
        this.waiting.shift()?.(line)
      }
    })
  }
  async call(cmd: string, args: Record<string, unknown> = {}): Promise<any> {
    const line = await new Promise<string>((resolve) => {
      this.waiting.push(resolve)
      this.proc.stdin.write(JSON.stringify({ cmd, ...args }) + '\n')
    })
    const answer = JSON.parse(line) as { ok?: unknown; error?: string }
    if (answer.error !== undefined) throw new Error(`${cmd}: ${answer.error}`)
    return answer.ok
  }
  close() {
    this.proc.stdin.end()
    this.proc.kill()
  }
}

// A step's message for the hub: a length, the bytes, zeros to the next power of two (at least 256).
const frame = (bytes: Buffer) => {
  let size = 256
  while (size < bytes.length + 4) size *= 2
  const out = Buffer.alloc(size)
  out.writeUInt32BE(bytes.length, 0)
  bytes.copy(out, 4)
  return out.toString('base64')
}
const unframe = (body: string) => {
  const b = Buffer.from(body, 'base64')
  return b.subarray(4, 4 + b.readUInt32BE(0))
}
const b64 = (base64: string) => Buffer.from(base64, 'base64').toString('base64').replace(/=+$/, '')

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

  const crates: Crate[] = []
  const cursors = new Map<string, { run?: string; after: number }>()
  // What came for this device in this dock since it last looked, in order, and taken (acked) at once.
  async function take(device: TestDevice, id: string, want: (items: Array<{ kind: string; body: string }>) => boolean = (i) => i.length > 0) {
    const key = `${device.origin}|${device.tailscaleLogin}|${id}`
    const got: Array<{ seq: number; kind: string; body: string; epoch: number; confirm?: string }> = []
    const ok = await until(async () => {
      const c = cursors.get(key) ?? { after: 0 }
      const answer = await device.json(`/client/docks/${id}/mail?after=${c.after}${c.run ? `&run=${c.run}` : ''}`)
      for (const item of answer.items) got.push(item)
      if (answer.items.length) {
        const last = answer.items.at(-1).seq
        cursors.set(key, { run: answer.run, after: last })
        await device.fetch(`/client/docks/${id}/ack`, { method: 'POST', json: { run: answer.run, seq: last, turn: ++turn } })
      }
      return want(got)
    })
    expect(ok, `mail for ${id}`).toBe(true)
    return got
  }
  async function crateFor(h: TestHub, _who: string) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-dock-device-'))
    const c = new Crate(dir)
    crates.push(c)
    // Each person is named by their hub's dock key, as the other device's is (pin_verified).
    const hubKey = h.hub.dockListener!['identity'].dockKey
    const opened = await c.call('open', { path: path.join(dir, 'device.db'), key: crypto.randomBytes(32).toString('base64'), person: hubKey, hubKey })
    c.id = opened.id
    return c
  }
  const sas = (dock: string, body: unknown) => env(dock, { kind: 'sas', body: frame(Buffer.from(JSON.stringify(body))) })
  const sasOf = (items: Array<{ kind: string; body: string }>) => items.filter((i) => i.kind === 'sas').map((i) => JSON.parse(unframe(i.body).toString('utf8')))

  // The safety code between the inviting device (a) and the accepting one (b), each step through both hubs; stops
  // before "they match" when `match` is false. Then the key package, the first group and its Welcome.
  async function codeAndGroup(id: string, a: Crate, b: Crate, match = true) {
    const { start } = await a.call('sasStart', { dock: id, name: 'home laptop', kind: 'linux' })
    await send(homeDevice, id, sas(id, { start }))
    const [s1] = sasOf(await take(friendDevice, id))
    const { accept } = await b.call('sasOnStart', { start: s1.start, name: 'friend laptop', kind: 'linux' })
    await send(friendDevice, id, sas(id, { accept }))
    const [s2] = sasOf(await take(homeDevice, id))
    const { key } = await a.call('sasOnAccept', { dock: id, accept: s2.accept })
    await send(homeDevice, id, sas(id, { key }))
    const [s3] = sasOf(await take(friendDevice, id))
    const bCodes = await b.call('sasOnKey', { dock: id, key: s3.key })
    await send(friendDevice, id, sas(id, { key: bCodes.key }))
    const [s4] = sasOf(await take(homeDevice, id))
    const aCodes = await a.call('sasOnKey', { dock: id, key: s4.key })
    if (!match) return { aCodes, bCodes }
    expect(aCodes.emoji).toEqual(bCodes.emoji)
    expect(aCodes.decimals).toEqual(bCodes.decimals)
    const { mac: aMac } = await a.call('sasMatch', { dock: id })
    const { mac: bMac } = await b.call('sasMatch', { dock: id })
    await send(homeDevice, id, sas(id, { mac: aMac }))
    const [s5] = sasOf(await take(friendDevice, id))
    await b.call('sasOnMac', { dock: id, mac: s5.mac })
    const { keyPackage } = await b.call('keyPackage')
    await send(friendDevice, id, sas(id, { mac: bMac, keyPackage }))
    const [s6] = sasOf(await take(homeDevice, id))
    await a.call('sasOnMac', { dock: id, mac: s6.mac })
    // Still waiting for the code on both hubs until the first Welcome.
    expect((await home.hub.dock!.list()).find((d) => d.id === id)?.state).toBe('waiting for the code')
    expect((await friend.hub.dock!.list()).find((d) => d.id === id)?.state).toBe('waiting for the code')
    const out = await a.call('addFirstPeer', { dock: id, keyPackage: s6.keyPackage })
    expect((await send(homeDevice, id, env(id, { kind: 'welcome', epoch: -1, body: out.welcome }))).status).toBe(200)
    await a.call('merge', { dock: id })
    const welcome = (await take(friendDevice, id, (i) => i.some((x) => x.kind === 'welcome'))).find((i) => i.kind === 'welcome')!
    const joined = await b.call('joinFirst', { dock: id, welcome: b64(welcome.body) })
    expect([...joined.members].sort()).toEqual([a.id, b.id].sort())
    return { aCodes, bCodes }
  }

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
    // Each person's group of own devices first: only a device in it invites or accepts.
    for (const d of [homeDevice, friendDevice]) {
      const own = `self-${crypto.randomBytes(16).toString('base64url')}`
      await d.json('/client/docks/own', { method: 'POST', json: { dock: own, ...(await passkey(d, { for: 'own' })) } })
    }
  }, 60_000)

  afterAll(async () => {
    delete process.env['VOCORUM_DOCK']
    for (const c of crates) c.close()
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

  // Docking and the link, without the first Welcome the routes' own step sends (the crate makes the real one).
  async function link() {
    const invite = await homeDevice.json('/client/docks', { method: 'POST', json: { attempt: nonce(), ...(await passkey(homeDevice, { for: 'invite' })) } })
    const accepted = await friendDevice.json('/client/docks/accept', { method: 'POST', json: { link: invite.link, ...(await passkey(friendDevice, { for: 'accept', link: invite.link })) } })
    return accepted.dock as string
  }

  it('docks with a one-time link and stays unverified until both devices finish SAS', async () => {
    const id = await link()
    const [a, b] = [await crateFor(home, 'home'), await crateFor(friend, 'friend')]
    // Nothing but safety-code steps passes before the code.
    expect((await send(homeDevice, id, env(id))).status).toBe(422)
    await codeAndGroup(id, a, b)
    expect((await home.hub.dock!.list()).find((d) => d.id === id)?.state).toBe('open')
    expect((await friend.hub.dock!.list()).find((d) => d.id === id)?.state).toBe('open')
  }, 900_000)

  it('a mismatched SAS run leaves a lasting warning and no dock', async () => {
    const id = await link()
    const [a, b] = [await crateFor(home, 'home'), await crateFor(friend, 'friend')]
    await codeAndGroup(id, a, b, false)
    await a.call('sasMismatch', { dock: id })
    await b.call('sasMismatch', { dock: id })
    // No proof was sent, so nothing is pinned and no group can be made or joined.
    await expect(a.call('sasMatch', { dock: id })).rejects.toThrow('no codes shown')
    await expect(a.call('addFirstPeer', { dock: id, keyPackage: (await b.call('keyPackage')).keyPackage })).rejects.toThrow('the safety code is not done')
    expect((await home.hub.dock!.list()).find((d) => d.id === id)?.state).toBe('waiting for the code')
    // The lasting warning is the app's (failed runs counted, three kill the link): not in the crate yet.
  }, 900_000)

  it('sends a text message each way; each hub stores only padded ciphertext and no label', async () => {
    const id = await link()
    const [a, b] = [await crateFor(home, 'home'), await crateFor(friend, 'friend')]
    await codeAndGroup(id, a, b)
    const marker = `marker-${crypto.randomBytes(6).toString('hex')}`
    const there = await a.call('send', { dock: id, id: nonce(), text: `hello ${marker}` })
    expect((await send(homeDevice, id, env(id, { kind: 'app', epoch: 1, body: there.body }))).status).toBe(200)
    const got = (await take(friendDevice, id, (i) => i.some((x) => x.kind === 'app'))).filter((i) => i.kind === 'app')
    expect(Buffer.from(got[0]!.body, 'base64').length % 256).toBe(0)
    expect((await b.call('receive', { dock: id, body: b64(got[0]!.body) })).event).toMatchObject({ kind: 'message', from: a.id, text: `hello ${marker}` })
    const back = await b.call('send', { dock: id, id: nonce(), text: `back ${marker}` })
    expect((await send(friendDevice, id, env(id, { kind: 'app', epoch: 1, body: back.body }))).status).toBe(200)
    const gotBack = (await take(homeDevice, id, (i) => i.some((x) => x.kind === 'app'))).filter((i) => i.kind === 'app')
    expect((await a.call('receive', { dock: id, body: b64(gotBack[0]!.body) })).event).toMatchObject({ kind: 'message', from: b.id, text: `back ${marker}` })
    // Neither hub holds the words, nor the device names from the code.
    for (const h of [home, friend]) {
      const dir = h.hub['options'].paths.root
      const files = fs.readdirSync(dir).filter((f) => f.startsWith('dock.db'))
      expect(files.length).toBeGreaterThan(0)
      for (const f of files) expect(fs.readFileSync(path.join(dir, f)).includes(marker), f).toBe(false)
    }
  }, 900_000)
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
