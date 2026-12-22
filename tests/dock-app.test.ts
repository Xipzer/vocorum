// The app's own side of Dock (apps/desktop/src-tauri/src/dock.rs) between two throwaway hubs on loopback: its code as
// it is, without a window, its requests and his presses answered here. It builds the app, so it runs only when asked:
// VOCORUM_DOCK_APP names a program that runs its arguments with the app's libraries at hand (`env` where they are
// installed).
import crypto from 'node:crypto'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

const shell = path.resolve(import.meta.dirname, '../apps/desktop/src-tauri')
const run = process.env['VOCORUM_DOCK_APP'] ?? ''
let built = ''
if (run) {
  const dist = path.join(shell, '../dist')
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    fs.mkdirSync(dist, { recursive: true })
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>shell tests</title>')
  }
  const made = spawnSync(run, ['cargo', 'test', '--locked', '--features', 'dock', '--lib', '--no-run', '--message-format=json'], { cwd: shell, env: { ...process.env, CARGO_NET_OFFLINE: 'true' }, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 1_200_000 })
  if (made.status !== 0) throw new Error(`the app does not build: ${made.stderr.slice(-3000)}`)
  built = made.stdout.split('\n').filter((l) => l.includes('"executable":"')).map((l) => (JSON.parse(l) as { executable: string }).executable).at(-1) ?? ''
}
if (!built) console.warn('\nVOCORUM_DOCK_APP is not set: the Dock test of the app will skip.\n')

type Dock = { id: string; own: boolean; state: string; compare: null | { step: string; emoji?: number[]; decimals?: number[] }; compared: boolean; devices: Array<Record<string, any>>; undelivered: string[]; behind: boolean; changing: boolean; fault: unknown }
type List = { me: string; own: { compare: null | (NonNullable<Dock['compare']> & { device: string; starts: boolean }); job: null | { action: string; waits: boolean; why: string | null; left: string[] } }; docks: Dock[]; warnings: null | Record<string, { why: string; runs: number; dead: boolean }>; sameId: boolean; copied: boolean }

class App {
  private proc: ChildProcessWithoutNullStreams
  private waits = new Map<number, (a: { ok?: any; error?: string }) => void>()
  private n = 0
  private presses = new Map<string, unknown>()
  news: any[] = []
  asked: string[] = []
  away = false
  refuses = false
  // The hub's answer to this request is this one instead.
  instead: null | ((m: any) => number | undefined) = null
  hold: null | { what: (m: any) => boolean; until: Promise<void>; reached: () => void } = null
  constructor(readonly device: TestDevice, readonly dir: string, name: string) {
    this.proc = spawn(run, [built, '--exact', 'dock::drive::drive', '--ignored', '--nocapture'], { env: { ...process.env, DOCK_DRIVE: dir, DOCK_DRIVE_NAME: name }, stdio: 'pipe' })
    let rest = ''
    this.proc.stdout.on('data', (chunk: Buffer) => {
      rest += chunk.toString('utf8')
      for (let at; (at = rest.indexOf('\n')) >= 0; rest = rest.slice(at + 1)) {
        const from = rest.indexOf('@{')
        if (from >= 0 && from < at) void this.heard(JSON.parse(rest.slice(from + 1, at)))
      }
    })
    this.proc.stderr.on('data', (d: Buffer) => process.env['DOCK_DRIVE_LOUD'] && process.stderr.write(d))
  }
  private tell(v: unknown) {
    this.proc.stdin.write(`${JSON.stringify(v)}\n`)
  }
  private async heard(m: any) {
    if (m.news) return void this.news.push(m.news)
    if (m.id !== undefined) return void this.waits.get(m.id)?.(m)
    if (m.sign !== undefined) {
      // His finger: the browser's passkey of this test device, over the challenge the hub gave.
      this.asked.push(m.reason)
      if (this.refuses) return this.tell({ answer: m.call })
      const { challengeId, options } = this.presses.get(m.sign) as any
      return this.tell({ answer: m.call, fields: { challengeId, response: this.device.authenticator.authenticate(options, this.device.origin) } })
    }
    if (this.hold?.what(m)) {
      this.hold.reached()
      await this.hold.until
    }
    if (this.away) return this.tell({ answer: m.call })
    const status = this.instead?.(m)
    if (status !== undefined) return this.tell({ answer: m.call, ...(status > 0 && { status, body: { error: 'not now' } }) })
    if (m.part !== undefined) {
      const r = await this.device.fetch(m.path, { method: m.method, ...(m.method === 'PUT' && { body: new Uint8Array(Buffer.from(m.part, 'base64')) }) })
      return this.tell({ answer: m.call, status: r.status, part: Buffer.from(await r.arrayBuffer()).toString('base64') })
    }
    const r = await this.device.fetch(m.path, { method: m.method, ...(m.body !== null && { json: m.body }) })
    let body = (await r.json().catch(() => null)) as any
    if (m.path === '/client/docks/passkey' && r.ok) {
      const challenge = crypto.randomUUID()
      this.presses.set(challenge, body)
      body = { ...body, challenge, purpose: 'dock-test' }
    }
    this.tell({ answer: m.call, status: r.status, body })
  }
  async do(what: string, args: Record<string, unknown> = {}): Promise<any> {
    const id = ++this.n
    const answer = await new Promise<{ ok?: any; error?: string }>((resolve) => {
      this.waits.set(id, resolve)
      this.tell({ id, do: what, ...args })
    })
    if (answer.error !== undefined) throw new Error(answer.error)
    return answer.ok
  }
  list = () => this.do('list') as Promise<List>
  dock = async (id: string) => (await this.list()).docks.find((d) => d.id === id)!
  texts = async (id: string) => ((await this.do('messages', { dock: id })).messages as Array<{ text: string }>).map((m) => m.text)
  close() {
    this.proc.kill()
  }
}

describe.skipIf(!built)('the app between two hubs', () => {
  let home: Awaited<ReturnType<typeof startTestHub>>
  let friend: Awaited<ReturnType<typeof startTestHub>>
  let a: App, b: App
  const apps: App[] = []
  const app = (device: TestDevice, name: string, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-dock-app-'))) => {
    const made = new App(device, dir, name)
    apps.push(made)
    return made
  }
  beforeAll(() => void (process.env['VOCORUM_DOCK'] = '1'))
  afterAll(() => void delete process.env['VOCORUM_DOCK'])
  beforeEach(async () => {
    ;[home, friend] = await Promise.all([startTestHub(), startTestHub()])
    a = app(await pairedDevice(home.hub, 'home app'), 'Home laptop')
    b = app(await pairedDevice(friend.hub, 'friend app'), 'Friend laptop')
    for (const x of [a, b]) expect(await x.do('unlock')).toBe('open')
  }, 60_000)
  afterEach(async () => {
    for (const x of apps.splice(0)) {
      x.close()
      fs.rmSync(x.dir, { recursive: true, force: true })
    }
    await Promise.all([home.cleanup(), friend.cleanup()])
  })

  // Both look again and again, as the app does while its window is open, until `want`.
  const all = async (list: App[], want: () => Promise<boolean>) => {
    await waitFor(async () => {
      for (const x of list) await x.do('sync')
      return want()
    }, { timeout: 30_000 })
  }
  const both = async (want: () => Promise<boolean>) => {
    await waitFor(async () => {
      await a.do('sync')
      await b.do('sync')
      return want()
    }, { timeout: 30_000 })
  }
  async function linked() {
    const { link, dock } = await a.do('invite')
    expect((await b.do('accept', { link })).dock).toBe(dock)
    await both(async () => (await a.dock(dock))?.state === 'waiting for the code')
    return dock as string
  }
  async function compared(dock: string) {
    // Only the side that invited begins, and each page is told which it is.
    expect([(await a.dock(dock) as any).starts, (await b.dock(dock) as any).starts]).toEqual([true, false])
    await expect(b.do('compare', { dock })).rejects.toThrow('other-side-starts')
    await a.do('compare', { dock })
    await both(async () => (await a.dock(dock)).compare?.step === 'compare' && (await b.dock(dock)).compare?.step === 'compare')
    const [x, y] = [(await a.dock(dock)).compare!, (await b.dock(dock)).compare!]
    expect(x.emoji).toEqual(y.emoji)
    expect(x.decimals).toEqual(y.decimals)
  }
  async function docked() {
    const dock = await linked()
    await compared(dock)
    await b.do('matched', { dock, yes: true })
    await a.do('matched', { dock, yes: true })
    await both(async () => [await a.dock(dock), await b.dock(dock)].every((d) => d.devices.length === 2 && d.devices.every((x) => x['name'])))
    return dock
  }

  it('docks with a link and a code, tells who can read, and writes both ways with receipts', async () => {
    const dock = await docked()
    expect((await a.dock(dock)).devices.map((d) => [d['name'], d['kind'], d['mine']]).sort()).toEqual([['Friend laptop', 'linux', false], ['Home laptop', 'linux', true]])
    // One press each to invite and to accept, and one for the store: none for the code or a message.
    expect(a.asked).toHaveLength(2)
    expect(b.asked).toHaveLength(2)
    await a.do('send', { dock, text: 'hello' })
    await b.do('send', { dock, text: 'and back' })
    await both(async () => (await a.dock(dock)).undelivered.length + (await b.dock(dock)).undelivered.length === 0)
    for (const x of [a, b]) expect((await x.texts(dock)).sort()).toEqual(['and back', 'hello'])
    expect(await a.dock(dock)).toMatchObject({ fault: null, behind: false, changing: false, compare: null })
  }, 120_000)

  it('what is written while the hub is away goes out later, once, also after the app was ended', async () => {
    const dock = await docked()
    a.away = true
    await a.do('send', { dock, text: 'one' })
    await a.do('send', { dock, text: 'two' })
    expect((await a.dock(dock)).undelivered).toHaveLength(2)
    a.close()
    const again = app(a.device, 'Home laptop', a.dir)
    a = again
    // Shut until he opens it again.
    await expect(a.do('messages', { dock })).rejects.toThrow('shut')
    await a.do('unlock')
    await both(async () => (await b.texts(dock)).length === 2)
    await both(async () => (await a.dock(dock)).undelivered.length === 0)
    expect(await b.texts(dock)).toEqual(['one', 'two'])
  }, 120_000)

  it('an app that ends right after his press leaves no half dock: the code is compared again', async () => {
    const dock = await linked()
    await compared(dock)
    await b.do('matched', { dock, yes: true })
    b.close()
    b = app(b.device, 'Friend laptop', b.dir)
    await b.do('unlock')
    await a.do('matched', { dock, yes: true })
    await both(async () => true)
    expect([(await a.dock(dock)).compared, (await b.dock(dock)).compared]).toEqual([false, false])
    await compared(dock)
    for (const x of [a, b]) await x.do('matched', { dock, yes: true })
    await both(async () => (await a.dock(dock)).devices.length === 2 && (await b.dock(dock)).devices.length === 2)
  }, 120_000)

  it('codes that do not match stay as a warning, a stopped run counts, and three end the link', async () => {
    const dock = await linked()
    await compared(dock)
    await b.do('matched', { dock, yes: false })
    await both(async () => (await a.dock(dock)).compare === null)
    expect((await b.list()).warnings![dock]).toEqual({ why: 'no-match', runs: 1, dead: false })
    expect((await a.list()).warnings![dock]).toEqual({ why: 'stopped-there', runs: 1, dead: false })
    // Ended in the middle, then once more: the third is the last.
    await compared(dock)
    a.close()
    a = app(a.device, 'Home laptop', a.dir)
    await a.do('unlock')
    expect((await a.list()).warnings![dock]!.runs).toBe(1)
    await compared(dock)
    await a.do('matched', { dock, yes: false })
    expect((await a.list()).warnings![dock]).toEqual({ why: 'no-match', runs: 3, dead: true })
    expect((await home.hub.dock!.list()).some((d) => d.id === dock)).toBe(false)
    await both(async () => (await b.dock(dock)).state === 'undocked')
    expect((await b.list()).warnings![dock]).toMatchObject({ dead: true })
    await expect(a.do('compare', { dock })).rejects.toThrow()
  }, 120_000)

  // A second device of mine, from its pairing to its place in every dock, as he does it.
  async function second(name: string) {
    const known = new Set((await home.hub.store.listDevices()).map((d) => d.id))
    const c = app(await pairedDevice(home.hub, name), name)
    const device = (await home.hub.store.listDevices()).find((d) => !known.has(d.id))!.id
    await c.do('unlock')
    await c.do('sync')
    await a.do('approve', { device })
    await all([a, c], async () => (await a.list()).own.compare?.step === 'compare' && (await c.list()).own.compare?.step === 'compare')
    expect((await a.list()).own.compare!.emoji).toEqual((await c.list()).own.compare!.emoji)
    await c.do('ownMatched', { yes: true })
    await a.do('ownMatched', { yes: true })
    await all([a, c], async () => (await a.list()).own.job?.waits === true)
    return { c, device }
  }

  it('a second device of mine: one code, one press, every dock and its history; removed, it reads nothing more', async () => {
    const dock = await docked()
    await b.do('send', { dock, text: 'before the second' })
    await both(async () => (await a.texts(dock)).length === 1)
    const presses = a.asked.length
    const { c } = await second('Home desktop')
    await a.do('goOn')
    expect(a.asked.length).toBe(presses + 1)
    await all([a, b, c], async () => (await c.dock(dock))?.devices.length === 3 && (await c.texts(dock)).length === 1 && (await b.dock(dock)).devices.every((d) => d['name']))
    expect((await a.list()).own.job).toBeNull()
    expect((await b.dock(dock)).devices.map((d) => [d['name'], d['mine']]).sort()).toEqual([['Friend laptop', true], ['Home desktop', false], ['Home laptop', false]])
    await c.do('send', { dock, text: 'from the second' })
    await b.do('send', { dock, text: 'to both' })
    await all([a, b, c], async () => (await a.texts(dock)).length === 3 && (await b.texts(dock)).length === 3 && (await c.texts(dock)).length === 3 && (await c.dock(dock)).undelivered.length === 0)
    const id = (await c.list()).me
    await a.do('remove', { devices: [id] })
    await all([a, b, c], async () => (await b.dock(dock)).devices.length === 2 && (await a.dock(dock)).devices.length === 2 && (await a.list()).own.job === null)
    await b.do('send', { dock, text: 'without it' })
    await both(async () => (await a.texts(dock)).includes('without it'))
    await c.do('sync').catch(() => {})
    expect(await c.texts(dock)).not.toContain('without it')
    for (const x of [a, b]) expect(await x.dock(dock)).toMatchObject({ fault: null, behind: false, changing: false })
  }, 180_000)

  it('a dock made anew keeps the chat, and what waited is sent again and read once', async () => {
    const dock = await docked()
    await a.do('send', { dock, text: 'read before' })
    await both(async () => (await a.dock(dock)).undelivered.length === 0)
    // Its hub has it, the friend's app does not look.
    await a.do('send', { dock, text: 'on its way' })
    const presses = a.asked.length
    const going = a.do('repair', { dock })
    await going
    await both(async () => (await a.list()).own.job === null && (await b.dock(dock)).undelivered.length === 0 && (await a.dock(dock)).undelivered.length === 0)
    expect(a.asked.length).toBe(presses + 1)
    await b.do('send', { dock, text: 'after' })
    await both(async () => (await a.texts(dock)).length === 3)
    for (const x of [a, b]) {
      expect((await x.texts(dock)).sort()).toEqual(['after', 'on its way', 'read before'])
      expect(await x.dock(dock)).toMatchObject({ fault: null, behind: false, changing: false })
    }
  }, 120_000)

  it('new keys once a day, also when both sides do it at the same time', async () => {
    const dock = await docked()
    for (const x of [a, b]) await x.do('aDayLater', { dock })
    await Promise.all([a.do('sync'), b.do('sync')])
    // A change of this device may be under way: the words wait for it.
    await a.do('send', { dock, text: 'one' })
    await both(async () => !(await a.dock(dock)).changing && !(await b.dock(dock)).changing)
    await b.do('send', { dock, text: 'two' })
    await both(async () => (await b.texts(dock)).includes('two') && (await a.texts(dock)).includes('two') && (await b.texts(dock)).includes('one') && (await a.dock(dock)).undelivered.length === 0)
    const epochs = (await home.hub.dock!.epochList(dock)).length
    expect(epochs).toBeGreaterThan(1)
    expect(await friend.hub.dock!.epochList(dock)).toEqual(await home.hub.dock!.epochList(dock))
    for (const x of [a, b]) expect(await x.dock(dock)).toMatchObject({ fault: null, behind: false, changing: false })
  }, 120_000)

  it('the hub tells the apps to look, and tells them nothing else', async () => {
    const heard: unknown[] = []
    const send = friend.hub.events.send.bind(friend.hub.events)
    friend.hub.events.send = (event, data, audience) => {
      if (event === 'DOCK_MAIL') heard.push([data, audience])
      send(event, data, audience)
    }
    const dock = await docked()
    await waitFor(async () => heard.length > 0)
    await new Promise((resolve) => setTimeout(resolve, 200))
    heard.length = 0
    await a.do('send', { dock, text: 'quietly' })
    await waitFor(async () => heard.length > 0)
    expect(heard[0]).toEqual([{}, { hubOwner: true }])
  }, 120_000)

  it('a text with a link, a picture address and an emoji asks nothing of anyone but the hub', async () => {
    const dock = await docked()
    const text = 'see https://example.com/a.png and <img src="https://example.com/b.png"> \u{1F600}'
    const asked: string[] = []
    const call = b.device.fetch.bind(b.device)
    b.device.fetch = (url, init) => (asked.push(String(url)), call(url, init))
    await a.do('send', { dock, text })
    await both(async () => (await b.texts(dock)).includes(text))
    expect(asked.filter((u) => !u.startsWith('/client/docks'))).toEqual([])
  }, 120_000)

  it('nothing is added, removed or made anew without a press, and one that came too late is asked for again', async () => {
    const dock = await docked()
    a.refuses = true
    await expect(a.do('repair', { dock })).rejects.toThrow('not-confirmed')
    expect((await a.list()).own.job).toMatchObject({ action: 'repair', waits: true })
    await both(async () => true)
    expect((await home.hub.dock!.epochList(dock)).every((t) => t.repair === 0)).toBe(true)
    a.refuses = false
    await a.do('goOn')
    await both(async () => (await a.list()).own.job === null && (await b.dock(dock)).undelivered.length === 0)
    expect((await friend.hub.dock!.epochList(dock)).some((t) => t.repair === 1)).toBe(true)
  }, 120_000)

  it('a device taken out by one it had itself taken out says so, and the dock stops for all', async () => {
    const dock = await docked()
    const { c } = await second('Stolen laptop')
    await a.do('goOn')
    await all([a, b, c], async () => (await c.dock(dock))?.devices.length === 3 && (await b.dock(dock)).devices.length === 3 && (await a.list()).own.job === null)
    const [mine, stolen] = [(await a.list()).me, (await c.list()).me]
    // The removal is out of my own group already and confirmed for the dock, when the stolen one is quicker there.
    let go = () => {}
    const reached = new Promise<void>((resolve) => {
      a.hold = { what: (m) => m.path === `/client/docks/${dock}/mail` && m.body?.envelope?.kind === 'commit', until: new Promise((r) => (go = r)), reached: resolve }
    })
    const removing = a.do('remove', { devices: [stolen] })
    await reached
    a.hold = { ...a.hold!, what: () => false }
    // Its hub does not take that word at first.
    const no = [503, 429, 0]
    a.instead = (m) => (m.body?.envelope?.kind === 'contest' ? no.shift() : undefined)
    await c.do('sync')
    await c.do('remove', { devices: [mine] })
    await all([b, c], async () => (await b.dock(dock)).devices.length === 2)
    go()
    await removing.catch(() => {})
    await waitFor(async () => {
      for (const x of [a, b]) await x.do('sync').catch(() => {})
      return (await b.dock(dock) as any).stopped
    }, { timeout: 30_000 })
    expect(no).toEqual([])
    await expect(b.do('send', { dock, text: 'to whom?' })).rejects.toThrow('ended')
    await expect(a.do('send', { dock, text: 'to whom?' })).rejects.toThrow('ended')
  }, 180_000)

  it('the list has all a row shows, and a chat its pages and the lines between', async () => {
    const dock = await docked()
    for (let i = 0; i < 5; i++) await b.do('send', { dock, text: `line ${i}` })
    await both(async () => (await a.texts(dock)).length === 5)
    const row = async (x: App) => (await x.dock(dock)) as any
    expect(await row(a)).toMatchObject({ unread: 5, last: { text: 'line 4', mine: false }, label: null, draft: null, hidden: 0 })
    expect(await row(b)).toMatchObject({ unread: 0, last: { mine: true } })
    await a.do('read', { dock })
    await a.do('rename', { dock, label: '  Sam ' })
    await a.do('draft', { dock, text: 'half a' })
    await expect(a.do('rename', { dock, label: 'x'.repeat(81) })).rejects.toThrow('bad-label')
    await a.do('shut')
    await a.do('unlock')
    expect(await row(a)).toMatchObject({ unread: 0, label: 'Sam', draft: 'half a' })
    expect((await row(a)).devices.every((d: any) => d.since > 0 && d.approvedBy === null)).toBe(true)
    // Pages from the end; the lines stand in the page of their time.
    const last = await a.do('messages', { dock, limit: 2 })
    expect([last.messages.map((m: any) => m.text), last.lines, last.more]).toEqual([['line 3', 'line 4'], [], true])
    const first = await a.do('messages', { dock, limit: 3, before: last.messages[0].id })
    expect([first.messages.map((m: any) => m.text), first.lines.map((l: any) => l.line), first.more]).toEqual([['line 0', 'line 1', 'line 2'], ['docked'], false])
    // A second device: it has my word for the friend, and everyone sees when it came and who let it in.
    const { c, device } = await second('Home desktop')
    await a.do('goOn')
    await all([a, b, c], async () => (await row(c))?.devices.length === 3 && (await row(b)).devices.length === 3 && (await a.list()).own.job === null)
    const [mine, fresh] = [(await a.list()).me, (await c.list()).me]
    expect((await row(c)).label).toBe('Sam')
    for (const x of [a, b, c]) expect((await row(x)).devices.find((d: any) => d.id === fresh)).toMatchObject({ approvedBy: mine, since: expect.any(Number) })
    expect((await b.do('messages', { dock })).lines.at(-1)).toMatchObject({ line: 'added', device: fresh, by: mine, mine: false })
    await a.do('sync')
    expect(((await a.list()) as any).own.devices.find((d: any) => d.device === device)).toMatchObject({ name: 'Home desktop', in: true, me: false, dockId: fresh })
    await a.do('send', { dock, text: 'half a line' })
    expect((await row(a)).draft).toBeNull()
    // An invite nobody took: seen again later, and ended.
    const open = await a.do('invite')
    expect(((await a.list()) as any).invites.map((i: any) => i.dock)).toEqual([open.dock])
    await a.do('endInvite', { dock: open.dock })
    expect(((await a.list()) as any).invites).toEqual([])
    await b.do('undock', { dock })
    await both(async () => (await row(a)).state === 'undocked')
    expect((await a.do('messages', { dock })).lines.at(-1)).toMatchObject({ line: 'undocked', by: null })
    expect((await b.do('messages', { dock })).lines.at(-1)).toMatchObject({ line: 'undocked', mine: true })
  }, 180_000)

  it('words the friend never got stay in the chat as not delivered when he undocks', async () => {
    const dock = await docked()
    a.away = true
    await a.do('send', { dock, text: 'in the outbox' })
    a.away = false
    // A change of this device that its hub does not answer: words wait for it.
    a.instead = (m) => (m.method === 'POST' && m.path === `/client/docks/${dock}/mail` ? 0 : undefined)
    await a.do('aDayLater', { dock })
    await a.do('sync').catch(() => {})
    await a.do('send', { dock, text: 'behind a change' })
    await a.do('draft', { dock, text: 'half a' })
    await b.do('undock', { dock })
    a.instead = null
    await waitFor(async () => (await a.do('sync').catch(() => {}), (await a.dock(dock)).state === 'undocked'), { timeout: 30_000 })
    expect(await a.texts(dock)).toEqual(['in the outbox', 'behind a change'])
    expect((await a.dock(dock)).undelivered).toHaveLength(2)
    expect((await a.dock(dock) as any).draft).toBe('half a')
    await a.do('forget', { dock })
    expect(await a.dock(dock)).toBeUndefined()
    expect(await a.texts(dock)).toEqual([])
  }, 120_000)

  it('a device in my group that shuts right after his press compares again with the new one', async () => {
    const dock = await docked()
    const c = app(await pairedDevice(home.hub, 'Home desktop'), 'Home desktop')
    await c.do('unlock')
    await c.do('sync')
    const device = ((await a.do('sync'), await a.list()) as any).own.devices.find((d: any) => !d.me).device
    const codes = async () => {
      await a.do('approve', { device })
      await all([a, c], async () => (await a.list()).own.compare?.step === 'compare' && (await c.list()).own.compare?.step === 'compare')
    }
    await codes()
    await a.do('ownMatched', { yes: true })
    await a.do('shut')
    await c.do('ownMatched', { yes: true })
    await a.do('unlock')
    await codes()
    for (const x of [a, c]) await x.do('ownMatched', { yes: true })
    await all([a, c], async () => (await a.list()).own.job?.waits === true)
    await a.do('goOn')
    await all([a, b, c], async () => (await c.dock(dock))?.devices.length === 3)
  }, 180_000)

  it('a new device gets into every dock also when the hub was away just as it was told of them', async () => {
    const dock = await docked()
    const { c } = await second('Home desktop')
    let lost = 0
    a.instead = (m) => {
      const e = m.body?.envelope
      return e?.kind === 'app' && e.dock.startsWith('self-') && lost++ === 0 ? 0 : undefined
    }
    await a.do('goOn').catch(() => {})
    expect(lost).toBeGreaterThan(0)
    await all([a, b, c], async () => (await a.do('sync').catch(() => {}), (await c.dock(dock))?.devices.length === 3))
    expect((await a.list()).own.job).toBeNull()
  }, 180_000)

  it('a first Welcome the hub does not take right now goes again', async () => {
    const dock = await linked()
    await compared(dock)
    let no = 2
    a.instead = (m) => (m.body?.envelope?.kind === 'welcome' && no-- > 0 ? 409 : undefined)
    for (const x of [b, a]) await x.do('matched', { dock, yes: true }).catch(() => {})
    await waitFor(async () => {
      for (const x of [a, b]) await x.do('sync').catch(() => {})
      return (await a.dock(dock)).devices.length === 2 && (await b.dock(dock)).devices.length === 2
    }, { timeout: 30_000 })
    expect(no).toBeLessThan(0)
  }, 120_000)

  it('a new device shut in the middle of its code does not take the old run up again', async () => {
    await docked()
    const c = app(await pairedDevice(home.hub, 'Home desktop'), 'Home desktop')
    await c.do('unlock')
    await c.do('sync')
    await a.do('sync')
    const device = ((await a.list()) as any).own.devices.find((d: any) => !d.me).device
    await a.do('approve', { device })
    await all([a, c], async () => (await c.list()).own.compare?.step === 'compare')
    for (let i = 0; i < 4; i++) {
      await c.do('shut')
      await c.do('unlock')
      await c.do('sync')
    }
    const w = (await c.list()).warnings
    expect(Object.values(w ?? {}).every((x) => !x.dead)).toBe(true)
    // The other device hears of it at once, not after ten minutes.
    await a.do('sync')
    expect((await a.list()).own.compare).toBeNull()
  }, 180_000)

  it('a dock made after my second device came reaches that one too, with one press', async () => {
    await docked()
    const { c } = await second('Home desktop')
    await a.do('goOn')
    await all([a, b, c], async () => (await a.list()).own.job === null && (await c.list()).docks.filter((d) => !d.own && d.devices.length === 3).length === 1)
    const dock = await docked()
    await b.do('send', { dock, text: 'before it came' })
    await both(async () => (await a.texts(dock)).length === 1)
    const id = (await c.list()).me
    expect((await a.list() as any).own.absent).toEqual([{ device: id, docks: [dock] }])
    const presses = a.asked.length
    await a.do('bring', { device: id })
    await all([a, b, c], async () => (await c.dock(dock))?.devices.length === 3 && (await c.texts(dock)).length === 1 && (await b.dock(dock)).devices.length === 3)
    expect(a.asked.length).toBe(presses + 1)
    expect((await a.list() as any).own.absent).toEqual([])
    await expect(a.do('bring', { device: id })).rejects.toThrow('nothing-waits')
  }, 180_000)

  it('a message that never comes is asked for three times and no more', async () => {
    const dock = await docked()
    // The hub loses all the friend writes but one line.
    let pass = 0
    const store = home.hub.dock!
    const deliver = store.deliver.bind(store)
    store.deliver = (async (d: string, e: any) => (e.kind === 'app' && d === dock && pass-- <= 0 ? { stored: 0 } : deliver(d, e))) as never
    let asked = 0
    a.instead = (m) => {
      if (m.method === 'POST' && m.path.startsWith(`/client/docks/${dock}/`) && m.body?.envelope?.kind === 'app') asked++
      return undefined
    }
    await b.do('send', { dock, text: 'lost' })
    await b.do('sync')
    await new Promise((resolve) => setTimeout(resolve, 1000))
    pass = 1
    await b.do('send', { dock, text: 'came' })
    await both(async () => (await a.texts(dock)).includes('came'))
    for (let i = 0; i < 6; i++) {
      await a.do('sync')
      await b.do('sync')
      await new Promise((resolve) => setTimeout(resolve, 1100))
    }
    expect(asked).toBe(3)
    expect((await a.dock(dock)).devices.find((d) => !d['mine'])!['missing']).toBe(1)
  }, 120_000)
})
