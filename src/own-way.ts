// The hub as a device of its own in its owner's Tailscale, for a computer that has no Tailscale: nothing to install there and no
// administrator. A small program (crates/way) that this hub starts and ends holds that device, and gives what comes to it to the
// hub's own door (own-door.ts). It opens the hub's ports in that network, by name, and nothing else.

import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import type net from 'node:net'
import path from 'node:path'
import readline from 'node:readline'
import type { HubConfig, HubPaths, PrivateListenerConfig } from './config.ts'
import { OwnDoor } from './own-door.ts'
import { wayProgram } from './own-way-fetch.ts'
import type { Network } from './setup.ts'
import { writeWhole } from './whole-file.ts'

/** `signed-out`: he signs in at `url` once it is there. `other`: somebody else's account signed in than the one the hub's devices are on. */
export type OwnState = {
  is: 'off' | 'starting' | 'signed-out' | 'other' | 'on' | 'failed'
  url: string | null; name: string | null; address: string | null; login: string | null
  /** Phones and tablets of the same account. */
  phones: string[]
  /** When Tailscale wants him to sign in again; null: never. */
  expires: string | null
  why: string | null
}
const NONE: OwnState = { is: 'off', url: null, name: null, address: null, login: null, phones: [], expires: null, why: null }

/** Everything of it: the device's key, what it is called, and the program. No backup and no copy of the hub has it. */
export const wayDir = (paths: Pick<HubPaths, 'root'>) => path.join(paths.root, 'own-way')
const keptAt = (paths: Pick<HubPaths, 'root'>) => path.join(wayDir(paths), 'at.json')
type Kept = { address: string; name: string; login: string; /** He turned it off: it does not start by itself. */ stopped?: true }

/** What this hub is called there; null: it never was. */
export function keptWay(paths: Pick<HubPaths, 'root'>): Kept | null {
  try {
    const k = JSON.parse(fs.readFileSync(keptAt(paths), 'utf8')) as Partial<Kept>
    return k.address && k.name && k.login ? k as Kept : null
  } catch { return null }
}
/** For setup: it goes before a Tailscale of the computer's own, which may come later, so no device loses the address it knows. */
export function ownNetwork(paths: Pick<HubPaths, 'root'>, allow: string[]): (Network & { own: true }) | null {
  const kept = keptWay(paths)
  return kept && !kept.stopped ? { kind: 'tailscale', address: kept.address, names: [kept.name, 'hub.home.arpa'], allow, login: kept.login, own: true } : null
}

const AGAIN_MS = [1000, 2000, 5000, 15_000, 60_000]
type Said = { is: string; [key: string]: unknown }

export class OwnWay {
  now: OwnState = NONE
  private child: ChildProcess | null = null
  private door: OwnDoor | null = null
  private wanted = false
  private falls = 0
  private retry: NodeJS.Timeout | null = null
  private readonly servers = new Map<number, net.Server>()
  private readonly heard = new Set<(said: Said) => void>()

  constructor(
    private readonly paths: Pick<HubPaths, 'root'>,
    private readonly config: Pick<HubConfig, 'tailscaleLogin' | 'tailscaleControl'>,
    /** For tests: what is started in place of the program. */
    private readonly program: (root: string) => Promise<string[]> = async (root) => [await wayProgram(root)],
  ) {}

  up() { return this.now.is === 'on' }

  /** In, and under the address and name that the hub's devices know. After a new sign-in Tailscale may have given it others: then setup moves the listener. */
  serves(listener: Pick<PrivateListenerConfig, 'address' | 'names'>) { return this.up() && this.now.address === listener.address && this.now.name === listener.names[0] }

  /** At the hub's start: as he left it. */
  async resume() { if (!keptWay(this.paths)?.stopped) await this.start() }

  /** Resolves when the program runs; how it stands is in `now`. Without the net or without the program it is tried again by itself. */
  async start() {
    if (this.wanted) return
    this.wanted = true
    await this.run()
  }

  private async run() {
    this.retry = null
    this.now = { ...this.now, is: 'starting', url: null, why: null }
    try {
      const [cmd, ...args] = await this.program(this.paths.root)
      if (!this.wanted) return
      fs.mkdirSync(wayDir(this.paths), { recursive: true, mode: 0o700 })
      fs.chmodSync(wayDir(this.paths), 0o700)
      const door = new OwnDoor(wayDir(this.paths))
      await door.open()
      // It needs nothing of the hub's environment but where the net and the certificates are.
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(PATH|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|SSL_CERT_(FILE|DIR)|(HTTPS?|NO|ALL)_PROXY)$/i.test(name)))
      const child = spawn(cmd!, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env })
      this.child = child
      this.door = door
      child.stdin!.on('error', () => {})
      child.once('error', (error) => this.fell(child, error.message))
      child.once('exit', (code, signal) => this.fell(child, `it ended (${signal ?? code})`))
      readline.createInterface({ input: child.stdout! }).on('line', (line) => {
        let said: Said
        try { said = JSON.parse(line) as Said } catch { return }
        if (this.child === child) this.hear(said)
      })
      this.tell({ dir: path.join(wayDir(this.paths), 'device'), door: door.at, secret: door.secret, host: 'vocorum', control: this.config.tailscaleControl ?? '' })
    } catch (error) {
      this.fell(null, (error as Error).message)
    }
  }

  private fell(child: ChildProcess | null, why: string) {
    if (child !== this.child || !this.wanted) return
    this.child = null
    this.door?.close()
    this.door = null
    const wait = AGAIN_MS[Math.min(this.falls++, AGAIN_MS.length - 1)]!
    console.error(`[own way] ${why}; again in ${wait / 1000} s`)
    this.now = { ...this.now, is: 'failed', url: null, why }
    this.retry = setTimeout(() => void this.run(), wait)
    this.retry.unref()
  }

  private tell(order: object) { this.child?.stdin?.write(`${JSON.stringify(order)}\n`) }

  private hear(said: Said) {
    for (const each of [...this.heard]) each(said)
    if (said.is === 'failed') console.error(`[own way] ${said['at']}: ${said['why']}`)
    if (said.is === 'shut') console.error(`[own way] port ${said['port']} did not open: ${said['why']}`)
    if (said.is === 'sign-in') this.now = { ...this.now, url: /^https?:\/\/\S+$/.test(String(said['url'])) ? String(said['url']) : null }
    if (said.is !== 'state') return
    const before = this.now.is, login = said['login'] ? String(said['login']) : null
    const name = String(said['name'] ?? '').replace(/\.$/, '') || null, address = (said['ips'] as string[] | undefined)?.[0] ?? null
    const phones = ((said['phones'] as string[] | undefined) ?? []).map((n) => n.split('.')[0]!), expires = said['expires'] ? String(said['expires']) : null
    if (said['state'] === 'Running' && login && name && address) {
      const own = keptWay(this.paths)?.login ?? this.config.tailscaleLogin
      const is = own && own !== login ? 'other' as const : 'on' as const
      this.now = { is, url: is === 'on' && before === 'on' && expires === this.now.expires ? this.now.url : null, name, address, login, phones, expires, why: null }
      if (is === 'on') {
        this.falls = 0
        const kept = keptWay(this.paths)
        if (kept?.address !== address || kept.name !== name || kept.stopped) writeWhole(keptAt(this.paths), `${JSON.stringify({ address, name, login })}\n`)
      }
    } else if (said['state'] === 'NeedsLogin') this.now = { ...this.now, is: 'signed-out', name, address, login: null, phones: [] }
    else if (this.now.is !== 'signed-out') this.now = { ...this.now, is: 'starting' }
    // The ports are open only while the account is the one they belong to.
    if (this.now.is === 'on' && before !== 'on') for (const port of this.servers.keys()) this.openPort(port)
    if (this.now.is !== 'on' && before === 'on') for (const port of this.servers.keys()) this.shutPort(port)
  }

  /** Asks for the page where he signs in: the first time, when his sign-in has run out, and before it does. */
  async signIn(ms = 20_000): Promise<OwnState> {
    await this.start()
    const came = this.next((s) => s.is === 'sign-in' || (s.is === 'failed' && s['at'] === 'sign-in') || (s.is === 'state' && s['state'] === 'Running'), ms)
    this.tell({ do: 'sign-in' })
    await came
    return this.now
  }

  private next(is: (said: Said) => boolean, ms: number) {
    return new Promise<Said | null>((done) => {
      const end = (said: Said | null) => { clearTimeout(late); this.heard.delete(hear); done(said) }
      const hear = (said: Said) => { if (is(said)) queueMicrotask(() => end(said)) }
      const late = setTimeout(() => end(null), ms)
      this.heard.add(hear)
    })
  }

  /** From now on what comes to `port` there is this server's, also after the program or the net was away. */
  async listen(server: net.Server, port: number) {
    this.servers.set(port, server)
    if (this.up()) this.openPort(port)
  }
  close(port: number) {
    this.servers.delete(port)
    this.shutPort(port)
  }
  private openPort(port: number) {
    this.door?.give(port, this.servers.get(port)!)
    this.tell({ do: 'listen', port })
  }
  private shutPort(port: number) {
    this.door?.take(port)
    this.tell({ do: 'close', port })
  }

  /** Out of his Tailscale, until he signs in again. The device's folder stays: the hub then comes back under the name and address
   *  its phones know. */
  async leave() {
    if (this.child) {
      const left = this.next((s) => s.is === 'left' || (s.is === 'failed' && s['at'] === 'leave'), 10_000)
      this.tell({ do: 'leave' })
      await left
    }
    await this.stop()
    const kept = keptWay(this.paths)
    if (kept) writeWhole(keptAt(this.paths), `${JSON.stringify({ ...kept, stopped: true })}\n`)
  }

  /** The program ends when its stdin does. */
  async stop() {
    this.wanted = false
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    const child = this.child
    this.child = null
    if (child && child.exitCode === null && child.signalCode === null) {
      const gone = new Promise<void>((done) => child.once('exit', () => done()))
      child.stdin!.end()
      const late = setTimeout(() => child.kill('SIGKILL'), 3000)
      await gone
      clearTimeout(late)
    }
    this.door?.close()
    this.door = null
    this.now = NONE
  }
}
