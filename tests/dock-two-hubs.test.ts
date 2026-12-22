// Dock, version 1: two throwaway hubs on one machine, each with its own owner and device.
// Nothing is shared or exposed: both hubs listen on loopback in temporary folders.
// Each dock step waits for the part it needs (dock-protocol.md section 9). While that part does not exist the
// step is a todo; once it exists, the step fails until it is written, so nothing passes empty.
// What only a changed app or hub can make with the cryptography itself is a test in the crate: its step here runs
// exactly that test, and fails when it is gone. Without the crate's Rust toolchain the file skips, and says so.

import crypto from 'node:crypto'
import { execFileSync, spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DockStore, type Envelope } from '../src/dock.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

type TestHub = Awaited<ReturnType<typeof startTestHub>>

const root = path.resolve(import.meta.dirname, '..')
const PARTS = { hub: 'src/dock.ts', crate: 'crates/vocorum-dock/Cargo.toml', app: 'apps/desktop/src-tauri/src/dock.rs', screens: 'web/src/dock' } as const

function step(name: string, needs: Array<keyof typeof PARTS>) {
  const present = needs.filter((part) => fs.existsSync(path.join(root, PARTS[part])))
  if (present.length === 0) return it.todo(name)
  it(name, () => {
    throw new Error(`Not written yet, but ${present.map((part) => PARTS[part]).join(' and ')} exists: write this step before landing it`)
  })
}

// Shown by the app's own code, between two hubs (dock-app.test.ts) or alone (dock/tests.rs, dock/away.rs): here is only
// that those tests are there.
function appStep(name: string, tests: Array<[file: string, title: string]>) {
  it(name, () => {
    for (const [file, title] of tests) expect(fs.readFileSync(path.join(root, file), 'utf8')).toContain(title)
  })
}
const APP = 'tests/dock-app.test.ts'
const SHELL = 'apps/desktop/src-tauri/src/dock/tests.rs'

function crateStep(name: string, tests: string[]) {
  it(name, () => {
    const out = execFileSync('cargo', ['+1.100.0', 'test', '--lib', '--', '--exact', ...tests.map((t) => `group::${t}`)], { cwd: crateDir, env: cargoEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 900_000 })
    expect(out).toContain(`${tests.length} passed; 0 failed`)
  }, 900_000)
}

// A device: the crate driven through its test binary (crates/vocorum-dock/src/bin/dock-device.rs), its store
// in a temporary folder. It reaches its hub only through the hub's routes, as the app does.
const crateDir = path.join(root, 'crates/vocorum-dock')
const cargoEnv = () => ({ ...process.env, PATH: `${os.homedir()}/.cargo/bin:${process.env['PATH']}` })
const canBuild = spawnSync('cargo', ['+1.100.0', '--version'], { env: cargoEnv() }).status === 0
if (!canBuild) console.warn('\nNo Rust 1.100.0 here: the two-hub Dock test will skip.\n')
let driver = ''
function buildDriver() {
  if (driver) return driver
  execFileSync('cargo', ['+1.100.0', 'build', '-q', '--bin', 'dock-device'], { cwd: crateDir, env: cargoEnv(), stdio: 'inherit', timeout: 900_000 })
  driver = path.join(crateDir, 'target/debug/dock-device')
  return driver
}

class Crate {
  private proc: ChildProcessWithoutNullStreams
  private waiting: Array<(line: string) => void> = []
  private buffer = ''
  id = ''
  opened: Record<string, unknown> = {}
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

describe.skipIf(!canBuild)('dock between two hubs', () => {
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
  const names = new Map<TestDevice, number>()
  // What came for this device in this dock since it last looked, in order, and taken (acked) at once.
  async function take(device: TestDevice, id: string, want: (items: Array<{ kind: string; body: string }>) => boolean = (i) => i.length > 0) {
    if (!names.has(device)) names.set(device, names.size)
    const key = `${names.get(device)}|${id}`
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
  async function crateFor(h: TestHub, who: string) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-dock-device-'))
    const c = new Crate(dir)
    crates.push(c)
    // Each person is named by their hub's dock key, as the other device's is (pin_verified).
    const hubKey = h.hub.dockListener!['identity'].dockKey
    c.opened = { path: path.join(dir, 'device.db'), key: crypto.randomBytes(32).toString('base64'), person: hubKey, hubKey, name: `${who} computer`, kind: 'linux' }
    c.id = (await c.call('open', c.opened)).id
    return c
  }
  // The device's program is killed, and started again on the same store.
  async function restart(c: Crate) {
    c.close()
    const again = new Crate(c.dir)
    crates.push(again)
    again.opened = c.opened
    again.id = (await again.call('open', c.opened)).id
    expect(again.id).toBe(c.id)
    return again
  }
  const sas = (dock: string, body: unknown) => env(dock, { kind: 'sas', body: frame(Buffer.from(JSON.stringify(body))) })
  const sasOf = (items: Array<{ kind: string; body: string }>) => items.filter((i) => i.kind === 'sas').map((i) => JSON.parse(unframe(i.body).toString('utf8')))

  // The safety code between the inviting device (a) and the accepting one (b), each step through both hubs; stops
  // before "they match" when `match` is false. Then the key package, the first group and its Welcome.
  async function codeAndGroup(id: string, a: Crate, b: Crate, match = true) {
    const { start } = await a.call('sasStart', { dock: id })
    await send(homeDevice, id, sas(id, { start }))
    const [s1] = sasOf(await take(friendDevice, id))
    const { accept } = await b.call('sasOnStart', { start: s1.start })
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
    for (const c of [a, b]) await expect(c.call('send', { dock: id, id: nonce(), text: 'x' })).rejects.toThrow('tells its name and type first')
    await tellAll(id, [[homeDevice, a], [friendDevice, b]], 1)
    return { aCodes, bCodes }
  }

  type Out = { commit: string; hash: string; statement: string; action: string; devices: string[]; welcome: string | null; repair?: number }
  const posted = async (r: Response) => ((await r.json()) as { accepted?: boolean; hash?: string; forwarded?: boolean })
  // My hub's signature for a change, inside the window one press opened; as it goes beside the change.
  async function confirmed(device: TestDevice, dock: string, out: Out, repair: number, epoch: number) {
    const said = { dock, repair, epoch, commit_hash: out.hash, action: out.action, devices: out.devices }
    const { signature } = await device.json('/client/docks/confirm', { method: 'POST', json: said })
    return JSON.stringify({ ...said, signature })
  }
  const press = async (device: TestDevice, docks: string[], action: string, devices: string[]) => {
    const act = { docks, action, devices }
    await device.json('/client/docks/act', { method: 'POST', json: { ...act, ...(await passkey(device, { for: 'act', ...act })) } })
  }
  // Each device tells the others its name and type (6e), through the hubs, and takes theirs; then text may go.
  async function tellAll(id: string, all: Array<[TestDevice, Crate]>, epoch: number, repair = 0) {
    for (const [device, c] of all) {
      const { n, body } = await c.call('tell', { dock: id })
      expect((await send(device, id, env(id, { epoch, repair, body }))).status).toBe(200)
      await c.call('tellSent', { dock: id, n })
    }
    for (const [device, c] of all) {
      await hear(device, c, id, (e) => e.filter((x) => x.kind === 'told').length === all.length - 1)
      const { told, tellDue } = await c.call('state', { dock: id })
      for (const [, other] of all) expect(told[other.id]).toEqual({ name: other.opened['name'], kind: 'linux' })
      expect(tellDue).toBe(false)
    }
  }
  const say = async (device: TestDevice, c: Crate, id: string, text: string, epoch: number, repair = 0) => {
    const { body } = await c.call('send', { dock: id, id: nonce(), text })
    expect((await send(device, id, env(id, { epoch, repair, body }))).status).toBe(200)
    return body as string
  }
  // Everything that came for a device, given to its crate in order.
  async function hear(device: TestDevice, c: Crate, id: string, want: (events: any[]) => boolean = (e) => e.length > 0) {
    const events: any[] = []
    while (!want(events)) {
      for (const i of await take(device, id)) {
        if (i.kind !== 'app' && i.kind !== 'commit' && i.kind !== 'receipt') continue
        events.push((await c.call('receive', { dock: id, body: b64(i.body), confirm: i.confirm ? JSON.parse(i.confirm) : null })).event)
      }
    }
    return events
  }

  // Two fresh hubs: a step with two devices of one person starts its group of own devices anew.
  async function freshHubs() {
    await Promise.all([home.cleanup(), friend.cleanup()])
    cursors.clear()
    ;[home, friend] = await Promise.all([startTestHub(), startTestHub()])
    ;[homeDevice, friendDevice] = await Promise.all([pairedDevice(home.hub, 'home app'), pairedDevice(friend.hub, 'friend app')])
    const owns: string[] = []
    for (const d of [homeDevice, friendDevice]) {
      const own = `self-${nonce()}`
      await d.json('/client/docks/own', { method: 'POST', json: { dock: own, ...(await passkey(d, { for: 'own' })) } })
      owns.push(own)
    }
    return owns[0]!
  }

  // Docked, then a second device of mine, all through the hubs (3.3): its code on the line of its own, my own group,
  // the entry, and the dock. `before`: what is said before it comes.
  async function threeDevices(before: (id: string, a: Crate, b: Crate) => Promise<void> = async () => {}) {
    const own = await freshHubs()
    const id = await link()
    const [a, b, c] = [await crateFor(home, 'home'), await crateFor(friend, 'friend'), await crateFor(home, 'phone')]
    await codeAndGroup(id, a, b)
    await before(id, a, b)
    const known = new Set((await home.hub.store.listDevices()).map((d) => d.id))
    const laptopId = await idOf(home, 'home app')
    const phone = await pairedDevice(home.hub, 'home phone')
    const phoneId = (await home.hub.store.listDevices()).find((d) => !known.has(d.id))!.id
    await a.call('createOwn', { dock: own })
    // The code, over the line for a new device of mine.
    const { start } = await a.call('sasStart', { dock: own })
    const run = nonce()
    let heard = 0
    const tell = async (from: TestDevice, to: string, value: unknown) => {
      expect((await from.fetch('/client/docks/own/sas', { method: 'POST', json: { to, run, body: JSON.stringify(value) } })).status).toBe(200)
      const other = from === phone ? homeDevice : phone
      const step = (await other.json('/client/docks/own/sas')).steps.find((x: { n: number }) => x.n === heard)
      heard++
      return JSON.parse(step.body)
    }
    const s1 = await tell(homeDevice, phoneId, { start })
    const { accept } = await c.call('sasOnStart', { start: s1.start, own: true })
    const s2 = await tell(phone, laptopId, { accept })
    const s3 = await tell(homeDevice, phoneId, await a.call('sasOnAccept', { dock: own, accept: s2.accept }))
    const cCodes = await c.call('sasOnKey', { dock: own, key: s3.key })
    const s4 = await tell(phone, laptopId, { key: cCodes.key })
    const aCodes = await a.call('sasOnKey', { dock: own, key: s4.key })
    expect(aCodes.emoji).toEqual(cCodes.emoji)
    const s5 = await tell(homeDevice, phoneId, await a.call('sasMatch', { dock: own }))
    const mine = await c.call('sasMatch', { dock: own })
    await c.call('sasOnMac', { dock: own, mac: s5.mac })
    const s6 = await tell(phone, laptopId, { ...mine, keyPackages: [(await c.call('keyPackage')).keyPackage, (await c.call('keyPackage')).keyPackage] })
    await a.call('sasOnMac', { dock: own, mac: s6.mac })
    // One press for my own group and the dock.
    await press(homeDevice, [own, id], 'add', [c.id])
    const add = async (dock: string, out: Out, epoch: number) => {
      const envelope = env(dock, { kind: 'commit', epoch, body: out.commit, confirm: await confirmed(homeDevice, dock, out, 0, epoch) })
      const answer = await posted(await homeDevice.fetch(`/client/docks/${dock}/mail`, { method: 'POST', json: { envelope, turn: ++turn, welcome: { device: phoneId, nonce: nonce(), body: out.welcome } } }))
      expect(answer).toEqual({ accepted: true, hash: out.hash })
      await a.call('merge', { dock })
      return (await take(phone, dock, (i) => i.some((x) => x.kind === 'welcome'))).find((i) => i.kind === 'welcome')!
    }
    const toOwn = await add(own, await a.call('addOwnDevice', { dock: own, keyPackage: s6.keyPackages[0] }), 0)
    await c.call('joinOwn', { dock: own, welcome: b64(toOwn.body) })
    const entry = await a.call('sendEntry', { dock: own, of: id, label: 'Friend' })
    expect((await send(homeDevice, own, env(own, { epoch: 1, body: entry.body }))).status).toBe(200)
    expect(await hear(phone, c, own)).toMatchObject([{ kind: 'entry', dock: id, kept: true }])
    const toDock = await add(id, await a.call('addOwnDevices', { dock: id, keyPackages: [s6.keyPackages[1]] }), 1)
    expect((await c.call('joinAdded', { dock: id, welcome: b64(toDock.body) })).members).toHaveLength(3)
    expect(await hear(friendDevice, b, id, (e) => e.some((x) => x.kind === 'commit'))).toMatchObject([{ kind: 'commit', by: a.id, added: [c.id] }])
    // From the entry the phone knows the names already; all three tell again.
    expect(Object.keys((await c.call('state', { dock: id })).told).sort()).toEqual([a.id, b.id].sort())
    await tellAll(id, [[homeDevice, a], [friendDevice, b], [phone, c]], 2)
    return { own, id, a, b, c, phone, phoneId }
  }

  // My device removes another of mine: my own group first, then the dock (3.3). Returns the dock's change.
  async function remove(device: TestDevice, by: Crate, own: string, id: string, gone: string, epoch: number) {
    await press(device, [own, id], 'remove', [gone])
    const first: Out = await by.call('removeOwnDevices', { dock: own, devices: [gone] })
    const ownConfirm = await confirmed(device, own, first, 0, 1)
    const out: Out = await by.call('removeOwnDevices', { dock: id, devices: [gone] })
    const confirm = await confirmed(device, id, out, 0, epoch)
    return { first: env(own, { kind: 'commit', epoch: 1, body: first.commit, confirm: ownConfirm }), change: env(id, { kind: 'commit', epoch, body: out.commit, confirm }), hash: out.hash }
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
  crateStep('a hub-made Add, an external commit or an external proposal is refused by the devices', ['attack_tests::nobody_comes_in_from_outside_by_a_commit_or_a_proposal'])
  crateStep('an Add or Remove committed by the other person, or by an unpinned device, is refused', ['tests::nobody_removes_a_device_of_the_other_person', 'attack_tests::a_device_no_one_pinned_changes_nothing_and_neither_does_the_other_person_for_mine'])
  it('a fork shows "out of step" and is repaired by a fresh group with the pinned devices only', async () => {
    await freshHubs()
    const id = await link()
    const [a, b] = [await crateFor(home, 'home'), await crateFor(friend, 'friend')]
    await codeAndGroup(id, a, b)
    // Each merged its own change for the same epoch: the ordering hub lied to one of them.
    for (const c of [a, b]) {
      await c.call('refresh', { dock: id })
      await c.call('merge', { dock: id })
    }
    const lost = await a.call('send', { dock: id, id: nonce(), text: 'after the fork' })
    expect((await b.call('receive', { dock: id, body: lost.body })).event).toMatchObject({ kind: 'out of step', reason: 'right epoch, wrong key' })
    // A device nobody pinned cannot come in with the repair.
    const stranger = await crateFor(friend, 'stranger')
    const kp = async (c: Crate) => (await c.call('keyPackage')).keyPackage
    await expect(a.call('makeRepair', { dock: id, keyPackages: [await kp(b), await kp(stranger)] })).rejects.toThrow('not pinned')
    const out = await a.call('makeRepair', { dock: id, keyPackages: [await kp(b)] })
    await press(homeDevice, [id], 'repair', out.devices)
    const confirm = await confirmed(homeDevice, id, out, out.repair, 0)
    const repair = env(id, { kind: 'welcome', repair: out.repair, epoch: -1, body: out.welcome, confirm })
    expect(await posted(await send(homeDevice, id, repair))).toEqual({ accepted: true, hash: out.hash })
    await a.call('repairTaken', { dock: id })
    const [came] = (await take(friendDevice, id, (i) => i.some((x) => x.kind === 'welcome'))).filter((i) => i.kind === 'welcome')
    const joined = await b.call('joinRepair', { dock: id, welcome: b64(came!.body), confirm: JSON.parse(came!.confirm!) })
    expect([...joined.members].sort()).toEqual([a.id, b.id].sort())
    await tellAll(id, [[homeDevice, a], [friendDevice, b]], 1, out.repair)
    await say(homeDevice, a, id, 'in step again', 1, out.repair)
    expect(await hear(friendDevice, b, id)).toMatchObject([{ kind: 'message', text: 'in step again' }])
  }, 900_000)
  it('a second device of mine comes in through the hubs, gets the history, and cannot read on once it is removed', async () => {
    const { own, id, a, b, c, phone, phoneId } = await threeDevices(async (dock, _a, theirs) => {
      await say(friendDevice, theirs, dock, 'said before the phone', 1)
      await hear(homeDevice, _a, dock)
    })
    // The history copy (3.5): the key in my own group, the parts through the hub's memory.
    const copy = await a.call('sealCopy', { dock: id, device: c.id, own })
    expect((await send(homeDevice, own, env(own, { epoch: 1, body: copy.body }))).status).toBe(200)
    await take(phone, own).then(async (i) => c.call('receive', { dock: own, body: b64(i[0]!.body) }))
    for (let n = 0; n < copy.parts; n++) {
      const { part } = await a.call('copyPart', { id: copy.id, n })
      expect((await homeDevice.fetch(`/client/docks/own/copy/${phoneId}/${copy.id}/${n}`, { method: 'PUT', body: new Uint8Array(Buffer.from(part, 'base64')) })).status).toBe(200)
      const got = Buffer.from(await (await phone.fetch(`/client/docks/own/copy/${copy.id}/${n}`)).arrayBuffer())
      const answer = await c.call('takePart', { dock: id, n, part: got.toString('base64') })
      expect(answer).toEqual(n + 1 === copy.parts ? { landed: true } : { want: n + 1 })
    }
    expect((await c.call('messages', { dock: id })).messages).toEqual([{ text: 'said before the phone', copiedFrom: a.id }])
    // All three read a message.
    await say(friendDevice, b, id, 'to both of you', 2)
    expect(await hear(homeDevice, a, id)).toMatchObject([{ text: 'to both of you' }])
    expect(await hear(phone, c, id)).toMatchObject([{ text: 'to both of you' }])
    // Removed: taken by the hub, the next message is closed to it, also when somebody hands it over.
    const gone = await remove(homeDevice, a, own, id, c.id, 2)
    for (const [dock, e] of [[own, gone.first], [id, gone.change]] as const) {
      expect(await posted(await send(homeDevice, dock, e))).toMatchObject({ accepted: true })
      await a.call('merge', { dock })
    }
    const after = await say(homeDevice, a, id, 'without the phone', 3)
    expect((await c.call('receive', { dock: id, body: after })).event.kind).toBe('ahead')
    await c.call('receive', { dock: id, body: gone.change.body.replace(/=+$/, ''), confirm: JSON.parse(gone.change.confirm!) }).catch(() => {})
    const still = await c.call('receive', { dock: id, body: after }).then((r: any) => r.event.kind, () => 'refused')
    expect(['ahead', 'out of step', 'from removed', 'too old', 'refused']).toContain(still)
    expect((await c.call('messages', { dock: id })).messages.map((m: { text: string }) => m.text)).not.toContain('without the phone')
    expect((await hear(friendDevice, b, id, (e) => e.length > 1)).at(-1)).toMatchObject({ kind: 'message', text: 'without the phone' })
  }, 900_000)
  appStep('the app shows who has not caught up, what is not delivered, and the lasting warning after a code that did not match', [[APP, 'what is written while the hub is away goes out later, once'], [APP, 'codes that do not match stay as a warning']])
  crateStep('a device of the other person that has not caught up sends nothing until it has', ['attack_tests::a_device_that_knows_of_a_change_to_come_sends_nothing_before_it'])
  it('a removal hidden by the ordering hub shows "not delivered", and no repair brings the removed device back', async () => {
    const { own, id, a, b, c } = await threeDevices()
    const gone = await remove(homeDevice, a, own, id, c.id, 2)
    for (const [dock, e] of [[own, gone.first], [id, gone.change]] as const) {
      await send(homeDevice, dock, e)
      await a.call('merge', { dock })
    }
    // The friend's device gets the message but not the change before it: it reads nothing, sends nothing, confirms
    // nothing, and the message stays undelivered here.
    const { body } = await a.call('send', { dock: id, id: 'secret-1', text: 'after the removal' })
    expect((await b.call('receive', { dock: id, body })).event.kind).toBe('ahead')
    await expect(b.call('send', { dock: id, id: nonce(), text: 'x' })).rejects.toThrow('a change is still to come')
    await expect(b.call('receipt', { dock: id, ids: ['secret-1'] })).rejects.toThrow('a change is still to come')
    expect((await a.call('outbox', { dock: id })).ids).toEqual(['secret-1'])
    // He repairs with everyone he knows, the removed phone too: no device that knows of the removal joins.
    const kps = [(await a.call('keyPackage')).keyPackage, (await c.call('keyPackage')).keyPackage]
    const out: Out = await b.call('makeRepair', { dock: id, keyPackages: kps })
    await press(friendDevice, [id], 'repair', out.devices)
    const confirm = JSON.parse(await confirmed(friendDevice, id, out, out.repair!, 0))
    await expect(a.call('joinRepair', { dock: id, welcome: out.welcome, confirm })).rejects.toThrow('was removed')
    expect((await a.call('state', { dock: id })).members).not.toContain(c.id)
  }, 900_000)
  // The device's own check (Touch ID, Windows Hello) is the app's, before it calls the crate.
  appStep('adding, removing or repairing without a fresh user check is refused by the device', [[APP, 'nothing is added, removed or made anew without a press']])
  it('adding, removing or repairing without a fresh passkey is refused by its own hub', async () => {
    const id = await dock()
    for (const [action, epoch, repair] of [['add', 1, 0], ['remove', 1, 0], ['repair', 0, 1]] as const) {
      const said = { dock: id, repair, epoch, commit_hash: crypto.randomBytes(32).toString('base64url'), action, devices: ['some-device'] }
      const r = await homeDevice.fetch('/client/docks/confirm', { method: 'POST', json: said })
      expect(r.status, action).toBeGreaterThanOrEqual(400)
      expect(await r.text()).not.toContain('signature')
      // A press for something else does not count.
      const other = await passkey(homeDevice, { for: 'invite' })
      expect((await homeDevice.fetch('/client/docks/confirm', { method: 'POST', json: { ...said, ...other } })).status, action).toBeGreaterThanOrEqual(400)
    }
    expect((await send(homeDevice, id, env(id, { kind: 'welcome', repair: 1, epoch: -1, body: framed('repair') }))).status).toBe(403)
  }, 60_000)
  crateStep('nothing written by a removed device is shown after its removal, whatever its epoch (probe 1)', ['tests::nothing_from_a_removed_device_is_shown', 'tests::a_message_from_a_kept_past_epoch_names_its_sender_even_if_its_leaf_moved'])
  crateStep('a commit that changes the committer signature key or credential is refused (probe 2)', ['attack_tests::a_change_of_signature_key_is_refused'])
  crateStep('only inline Adds or Removes of the committer own devices pass; a friend proposal carried in my commit is refused (probe 3)', ['attack_tests::a_proposal_of_the_friends_is_refused_alone_and_carried_in_a_commit'])
  it('an Add or Remove without its own hub signed passkey confirmation is refused, also when disguised as a refresh (probe 4)', async () => {
    const { own, id, a, b, c } = await threeDevices()
    await a.call('removeOwnDevices', { dock: own, devices: [c.id] })
    const out: Out = await a.call('removeOwnDevices', { dock: id, devices: [c.id] })
    // Sent as if it were a refresh, which needs none. The hub cannot see what is sealed; the devices can.
    expect(await posted(await send(homeDevice, id, env(id, { kind: 'commit', epoch: 2, body: out.commit })))).toMatchObject({ accepted: true })
    expect(await hear(friendDevice, b, id)).toMatchObject([{ kind: 'out of step', sender: a.id, reason: "no confirmation from the committer's hub" }])
    expect((await b.call('state', { dock: id })).members).toContain(c.id)
    // Nor with the friend's own hub's word for it.
    const said = { dock: id, repair: 0, epoch: 2, commit_hash: out.hash, action: 'remove', devices: [c.id] }
    const signature = friend.hub.dockListener!.signConfirmation(out.statement)
    expect((await b.call('receive', { dock: id, body: b64(out.commit), confirm: { ...said, signature } })).event.kind).not.toBe('commit')
    expect((await b.call('state', { dock: id })).members).toContain(c.id)
  }, 900_000)
  it('a crash after "accepted" recovers by asking the hub for the hash (probe 5)', async () => {
    await freshHubs()
    const id = await link()
    let a = await crateFor(home, 'home')
    const b = await crateFor(friend, 'friend')
    await codeAndGroup(id, a, b)
    const out: Out = await a.call('refresh', { dock: id })
    const change = env(id, { kind: 'commit', epoch: 1, body: out.commit })
    expect(await posted(await send(homeDevice, id, change))).toMatchObject({ accepted: true })
    a = await restart(a)
    // Its change still waits, so it says nothing yet; the hub names the same hash again, and only then it merges.
    expect((await a.call('state', { dock: id })).pendingHash).toBe(out.hash)
    await expect(a.call('send', { dock: id, id: nonce(), text: 'x' })).rejects.toThrow('waits for the ordering hub')
    expect(await posted(await send(homeDevice, id, change))).toEqual({ accepted: true, hash: out.hash })
    await a.call('merge', { dock: id })
    await say(homeDevice, a, id, 'after the crash', 2)
    const events = await hear(friendDevice, b, id, (e) => e.length > 1)
    expect(events.at(-1)).toMatchObject({ kind: 'message', text: 'after the crash' })
  }, 900_000)
  crateStep('no last-resort key package is ever published; a Welcome opens once (probe 6)', ['attack_tests::a_welcome_opens_once_and_no_key_package_is_a_last_resort', 'tests::rule_9_a_key_package_carries_only_the_device_id'])
  it('two removals that throw out each other maker stop the dock until a new safety code', async () => {
    const { own, id, a, b, c, phone } = await threeDevices()
    // The phone was stolen. Both remove the other, each with the passkey, and the hub takes the thief's first.
    const mine = await remove(homeDevice, a, own, id, c.id, 2)
    const his = await remove(phone, c, own, id, a.id, 2)
    expect(await posted(await send(phone, id, his.change))).toMatchObject({ accepted: true })
    expect(await posted(await send(homeDevice, id, mine.change))).toEqual({ accepted: false, hash: his.hash })
    await c.call('merge', { dock: id })
    await a.call('drop', { dock: id })
    expect(await hear(friendDevice, b, id)).toMatchObject([{ kind: 'commit', by: c.id, removed: [a.id] }])
    // The laptop contests with its own confirmed removal, through both hubs.
    const { contest } = await a.call('contest', { removal: JSON.parse(mine.change.confirm!) })
    expect((await send(homeDevice, id, env(id, { kind: 'contest', epoch: 2, body: frame(Buffer.from(JSON.stringify(contest))) }))).status).toBe(200)
    const [came] = (await take(friendDevice, id, (i) => i.some((x) => x.kind === 'contest'))).filter((i) => i.kind === 'contest')
    expect(await b.call('applyContest', { contest: JSON.parse(unframe(came!.body).toString('utf8')) })).toEqual({ held: true })
    // Nothing goes on, by message or by repair.
    const thief = await c.call('send', { dock: id, id: nonce(), text: 'the thief writes' })
    expect((await b.call('receive', { dock: id, body: thief.body })).event).toMatchObject({ kind: 'out of step', reason: 'stopped: compare the safety code again' })
    await expect(b.call('send', { dock: id, id: nonce(), text: 'x' })).rejects.toThrow('stopped')
    await expect(b.call('makeRepair', { dock: id, keyPackages: [(await a.call('keyPackage')).keyPackage] })).rejects.toThrow('stopped')
  }, 900_000)
  it('a repair with a repair number not above the highest seen is refused', async () => {
    await freshHubs()
    const id = await link()
    const [a, b] = [await crateFor(home, 'home'), await crateFor(friend, 'friend')]
    await codeAndGroup(id, a, b)
    // Two repairs with the same number, both confirmed: the second to come is refused, as is the first one again.
    const made: Array<{ out: Out; confirm: unknown }> = []
    for (let i = 0; i < 2; i++) {
      await a.call('dropRepair', { dock: id })
      const out: Out = await a.call('makeRepair', { dock: id, keyPackages: [(await b.call('keyPackage')).keyPackage] })
      await press(homeDevice, [id], 'repair', out.devices)
      made.push({ out, confirm: JSON.parse(await confirmed(homeDevice, id, out, out.repair!, 0)) })
    }
    expect(made.map((m) => m.out.repair)).toEqual([1, 1])
    await b.call('joinRepair', { dock: id, welcome: made[0]!.out.welcome, confirm: made[0]!.confirm })
    for (const m of [made[1]!, made[0]!]) await expect(b.call('joinRepair', { dock: id, welcome: m.out.welcome, confirm: m.confirm })).rejects.toThrow('repair number not higher')
  }, 900_000)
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
  appStep('a stopped safety-code run stays as failed; three failures kill the link', [[APP, 'a stopped run counts, and three end the link']])
  step('docked text with a link, picture address and emoji causes no request from either hub or the web view', ['screens'])
  appStep('a Workspace page or site cannot call any dock_* command', [[SHELL, 'fn every_command_answers_the_apps_own_page_only']])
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
  appStep('the store stays shut until unlocked, and shuts on idle and screen lock', [[SHELL, 'fn the_store_stays_shut_until_unlocked_and_shuts_at_once'], ['apps/desktop/src-tauri/src/dock/away.rs', 'fn a_screen_that_locks_shuts_and_one_that_opens_does_not']])
  step('a docked link opens nothing until the person confirms the sheet', ['screens'])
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
  it('a name that got lost at a hub is asked for again and comes', async () => {
    await freshHubs()
    const id = await link()
    const [a, b] = [await crateFor(home, 'home'), await crateFor(friend, 'friend')]
    await codeAndGroup(id, a, b)
    // Told anew and left out by the hub: the next message shows the gap.
    const lost = await a.call('tell', { dock: id })
    await say(homeDevice, a, id, 'after the gap', 1)
    expect(await hear(friendDevice, b, id)).toMatchObject([{ kind: 'message', missingBefore: 1 }])
    const { body } = await b.call('askAgain', { dock: id, of: a.id })
    expect((await send(friendDevice, id, env(id, { body }))).status).toBe(200)
    expect(await hear(homeDevice, a, id)).toEqual([{ kind: 'asked', from: b.id, numbers: [lost.n] }])
    const answer = await a.call('answer', { dock: id, n: lost.n })
    expect((await send(homeDevice, id, env(id, { body: answer.body }))).status).toBe(200)
    expect(await hear(friendDevice, b, id)).toMatchObject([{ kind: 'told', from: a.id }])
    await expect(b.call('askAgain', { dock: id, of: a.id })).rejects.toThrow('nothing is missing')
  }, 900_000)
  it('a replayed envelope is shown once', async () => {
    await freshHubs()
    const id = await link()
    const [a, b] = [await crateFor(home, 'home'), await crateFor(friend, 'friend')]
    await codeAndGroup(id, a, b)
    const { body } = await a.call('send', { dock: id, id: nonce(), text: 'once' })
    // The same envelope, and the same body under another nonce, as a hub could make it.
    const one = env(id, { body })
    for (const e of [one, one, env(id, { body })]) expect((await send(homeDevice, id, e)).status).toBe(200)
    const items = (await take(friendDevice, id, (i) => i.filter((x) => x.kind === 'app').length > 1)).filter((i) => i.kind === 'app')
    const kinds: string[] = []
    for (const i of items) kinds.push((await b.call('receive', { dock: id, body: b64(i.body) })).event.kind)
    expect(kinds).toEqual(['message', 'duplicate'])
    expect((await b.call('messages', { dock: id })).messages).toHaveLength(1)
  }, 900_000)
  it('no marker text, label or code appears in either hub folder, database, WAL, log or backup after a full run', async () => {
    const marks = { text: `marker-${crypto.randomBytes(8).toString('hex')}`, 'my laptop': 'home computer', 'my phone': 'phone computer', 'the friend': 'friend computer' }
    const logged: string[] = []
    const spies = (['log', 'warn', 'error', 'info'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...args) => void logged.push(args.map(String).join(' '))))
    try {
      const { id, a, b } = await threeDevices(async (dock, x, y) => {
        await say(homeDevice, x, dock, marks.text, 1)
        await hear(friendDevice, y, dock)
      })
      await say(friendDevice, b, id, `${marks.text} back`, 2)
      await hear(homeDevice, a, id)
      const rows = JSON.stringify([await home.hub.dock!.backupRows(), await friend.hub.dock!.backupRows()])
      const files = [home, friend].flatMap((h) => fs.readdirSync(h.paths.root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)))
      expect(files.some((f) => f.endsWith('dock.db'))).toBe(true)
      const forms = (t: string) => {
        const base = [0, 1, 2].map((n) => Buffer.concat([Buffer.alloc(n), Buffer.from(t)]).toString('base64').slice(n ? 4 : 0, -4))
        return [Buffer.from(t), Buffer.from(t, 'utf16le'), ...base.map((x) => Buffer.from(x))]
      }
      for (const [what, mark] of Object.entries(marks)) {
        for (const form of forms(mark)) {
          expect(Buffer.from(rows).includes(form), `${what} in a backup`).toBe(false)
          expect(Buffer.from(logged.join('\n')).includes(form), `${what} in a log`).toBe(false)
          for (const f of files) expect(fs.readFileSync(f).includes(form), `${what} in ${path.basename(f)}`).toBe(false)
        }
      }
    } finally {
      for (const x of spies) x.mockRestore()
    }
  }, 900_000)
})
