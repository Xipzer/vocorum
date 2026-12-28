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
import { wayProgram, wayProved } from './own-way-fetch.ts'
import type { Network } from './setup.ts'
import { writeWhole } from './whole-file.ts'

/** `signed-out`: he signs in at `url` once it is there. `asks`: his network lets a new device in only once he has said yes on its page. `other`: somebody else's account signed in than the one the hub's devices are on. */
export type OwnState = {
  is: 'off' | 'starting' | 'signed-out' | 'asks' | 'other' | 'on' | 'failed'
  url: string | null; name: string | null; address: string | null; login: string | null
  /** Phones and tablets of the same account. */
  phones: string[]
  /** His Tailscale gives certificates that every browser knows. */
  certs: boolean
  /** When Tailscale wants him to sign in again; null: never. */
  expires: string | null
  /** A sentence for him; what the system or the program said is in the log. */
  why: string | null
}
const NONE: OwnState = { is: 'off', url: null, name: null, address: null, login: null, phones: [], certs: false, expires: null, why: null }

/** Everything of it: the device's key, what it is called, and the program. No backup and no copy of the hub has it. */
export const wayDir = (paths: Pick<HubPaths, 'root'>) => path.join(paths.root, 'own-way')
const keptAt = (paths: Pick<HubPaths, 'root'>) => path.join(wayDir(paths), 'at.json')
type Kept = { address: string; name: string; login: string; /** He knows that its name goes into the public list of certificates, and wants one. */ listed?: true; /** The end of his sign-in that he was told of. */ told?: string }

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
  return kept ? { kind: 'tailscale', address: kept.address, names: [kept.name, 'hub.home.arpa'], allow, login: kept.login, own: true } : null
}

/** From so long before its end his sign-in is worth a press. */
const SOON_MS = 14 * 24 * 3600_000
// A program that is not in after so long where the one before it was: that one goes on.
const IN_WITHIN_MS = 120_000
const CERT_LOOK_MS = 24 * 3600_000, CERT_AGAIN_MS = 30 * 60_000, PORT_AGAIN_MS = 5000, QUIET_AGAIN_MS = 10_000
const AGAIN_MS = [1000, 2000, 5000, 15_000, 60_000]
type Said = { is: string; [key: string]: unknown }

// The program ends when its stdin does.
async function ended(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise<void>((done) => child.once('exit', () => done()))
  child.stdin!.end()
  const late = setTimeout(() => child.kill('SIGKILL'), 3000)
  await gone
  clearTimeout(late)
}

export class OwnWay {
  now: OwnState = NONE
  /** Told each certificate for its name, the first and every renewed one. */
  certified: ((one: { name: string; cert: string; key: string }) => void) | null = null
  /** Told once for each end of a sign-in that comes near. */
  ending: ((at: string) => void) | null = null
  /** Nobody is in a call and nothing is on its way up: a start of the program ends every open connection. */
  quiet: () => Promise<boolean> = async () => true
  // The program that runs, until it was in once.
  private unproved: string | null = null
  private former = false
  private asking: NodeJS.Timeout | null = null
  private child: ChildProcess | null = null
  private door: OwnDoor | null = null
  private wanted = false
  private falls = 0
  private retry: NodeJS.Timeout | null = null
  private readonly servers = new Map<number, net.Server>()
  private readonly opened = new Set<number>()
  private readonly heard = new Set<(said: Said) => void>()

  constructor(
    private readonly paths: Pick<HubPaths, 'root'>,
    private readonly config: Pick<HubConfig, 'tailscaleLogin' | 'tailscaleControl'>,
    /** For tests: what is started in place of the program. */
    private readonly program: (root: string, how: { newer: () => void; former: boolean }) => Promise<string[]> = async (root, how) => [await wayProgram(root, how)],
  ) {}

  up() { return this.now.is === 'on' }

  /** What the hub listens on there is open. */
  reaches() { return this.up() && [...this.servers.keys()].every((port) => this.opened.has(port)) }

  /** As it stands once it has begun: a page asked in the first second is not told that he is signed out. */
  async settled(ms = 5000) {
    for (const till = Date.now() + ms; this.now.is === 'starting' && Date.now() < till;) await new Promise((done) => setTimeout(done, 100))
    return this.now
  }

  /** In, and under the address, the name and the account that the hub's devices know. After a new sign-in Tailscale may have given it others: then setup
   *  moves the listener. The account alone can be another: his address for mail changed, or two people share a network. */
  serves(listener: Pick<PrivateListenerConfig, 'address' | 'names'>) {
    const { address, name, login } = this.now
    return this.up() && address === listener.address && name === listener.names[0] && login === (this.config.tailscaleLogin ?? login)
  }

  /** When his sign-in there runs out, once that is near: after it no device of his reaches this hub. */
  ends() { const at = this.now.expires; return this.up() && at && Date.parse(at) - Date.now() < SOON_MS ? at : null }

  /** Resolves when the program runs; how it stands is in `now`. Without the net or without the program it is tried again by itself. */
  async start() {
    if (this.wanted) return
    this.wanted = true
    await this.run()
  }

  private async run() {
    this.retry = null
    this.now = { ...this.now, is: 'starting', url: null, why: null }
    let cmd: string | undefined, args: string[]
    try { [cmd, ...args] = await this.program(this.paths.root, { newer: () => void this.anew(), former: this.former }) } catch (error) { return this.fell(null, (error as Error).message, (error as Error).message) }
    if (!this.wanted) return
    try {
      fs.mkdirSync(wayDir(this.paths), { recursive: true, mode: 0o700 })
      fs.chmodSync(wayDir(this.paths), 0o700)
      const door = new OwnDoor(wayDir(this.paths))
      await door.open()
      if (!this.wanted) return door.close()
      // It needs nothing of the hub's environment but where the net and the certificates are.
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(PATH|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|SSL_CERT_(FILE|DIR)|(HTTPS?|NO|ALL)_PROXY)$/i.test(name)))
      const child = spawn(cmd!, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env })
      this.child = child
      this.door = door
      this.unproved = cmd!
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

  // A newer program has come: it may close a hole, so it does not wait for the next start of the hub, only for a quiet moment.
  private async anew() {
    while (this.child && !(await this.quiet())) await new Promise((done) => setTimeout(done, QUIET_AGAIN_MS).unref())
    const child = this.child, wasUp = this.up()
    if (!child || !this.wanted) return
    this.child = null
    this.shut()
    await ended(child)
    if (!this.wanted || this.child) return
    await this.run()
    const next = this.child as ChildProcess | null
    if (wasUp && next) setTimeout(() => {
      if (this.child !== next || !this.unproved) return
      console.error('[own way] the newer program does not get in, so the one from before goes on')
      next.kill('SIGKILL')
    }, IN_WITHIN_MS).unref()
  }
  private shut() {
    this.opened.clear()
    this.door?.close()
    this.door = null
  }

  private fell(child: ChildProcess | null, why: string, plain = "It didn't start on this computer. It is tried again.") {
    if (child !== this.child || !this.wanted) return
    // One that was never in, and ends: the one from before is there still.
    if (this.unproved) this.former = true
    this.child = null
    this.shut()
    const wait = AGAIN_MS[Math.min(this.falls++, AGAIN_MS.length - 1)]!
    console.error(`[own way] ${why}; again in ${wait / 1000} s`)
    this.now = { ...this.now, is: 'failed', url: null, why: plain }
    this.retry = setTimeout(() => void this.run(), wait)
    this.retry.unref()
  }

  private tell(order: object) { this.child?.stdin?.write(`${JSON.stringify(order)}\n`) }

  private hear(said: Said) {
    for (const each of [...this.heard]) each(said)
    if (said.is === 'failed') console.error(`[own way] ${said['at']}: ${said['why']}`)
    if (said.is === 'listening' && this.servers.has(Number(said['port']))) this.opened.add(Number(said['port']))
    if (said.is === 'shut') {
      const port = Number(said['port']), child = this.child
      console.error(`[own way] port ${port} did not open: ${said['why']}`)
      this.opened.delete(port)
      setTimeout(() => { if (this.child === child && this.up() && this.servers.has(port)) this.openPort(port) }, PORT_AGAIN_MS).unref()
    }
    if (said.is === 'sign-in') this.now = { ...this.now, url: /^https?:\/\/\S+$/.test(String(said['url'])) ? String(said['url']) : null }
    if (said.is === 'cert') this.certified?.({ name: String(said['name']), cert: String(said['cert']), key: String(said['key']) })
    if (said.is === 'failed' && said['at'] === 'cert') {
      console.error('[own way] no certificate yet:', String(said['why']).slice(0, 300))
      this.askCert(CERT_AGAIN_MS)
    }
    if (said.is !== 'state') return
    const before = this.now.is, login = said['login'] ? String(said['login']) : null
    const name = String(said['name'] ?? '').replace(/\.$/, '') || null, address = (said['ips'] as string[] | undefined)?.[0] ?? null
    const phones = ((said['phones'] as string[] | undefined) ?? []).map((n) => n.split('.')[0]!), expires = said['expires'] ? String(said['expires']) : null
    if (said['state'] === 'Running' && login && name && address) {
      const own = keptWay(this.paths)?.login ?? this.config.tailscaleLogin
      const is = own && own !== login ? 'other' as const : 'on' as const
      this.now = { is, url: is === 'on' && before === 'on' && expires === this.now.expires ? this.now.url : null, name, address, login, phones, certs: ((said['certs'] as string[] | null) ?? []).some((n) => n.replace(/\.$/, '') === name), expires, why: null }
      if (is === 'on') {
        this.falls = 0
        if (this.unproved) wayProved(this.paths.root, this.unproved)
        this.unproved = null
        const kept = keptWay(this.paths)
        if (kept?.address !== address || kept.name !== name) this.keep({ ...kept, address, name, login })
        if (!this.asking) this.askCert()
        const ends = this.ends()
        if (ends && this.ending && keptWay(this.paths)?.told !== ends) {
          this.keep({ ...keptWay(this.paths)!, told: ends })
          this.ending(ends)
        }
      }
    } else if (said['state'] === 'NeedsMachineAuth') this.now = { ...this.now, is: 'asks', url: null, name, address, login, phones: [] }
    else if (said['state'] === 'NeedsLogin') this.now = { ...this.now, is: 'signed-out', name, address, login: null, phones: [] }
    else if (this.now.is !== 'signed-out' && this.now.is !== 'asks') this.now = { ...this.now, is: 'starting' }
    // The ports are open only while the account is the one they belong to.
    if (this.now.is === 'on' && before !== 'on') for (const port of this.servers.keys()) this.openPort(port)
    if (this.now.is !== 'on' && before === 'on') for (const port of this.servers.keys()) this.shutPort(port)
  }

  private keep(kept: Kept) { writeWhole(keptAt(this.paths), `${JSON.stringify(kept)}\n`) }

  /** He pressed under the line that says so. */
  mayList() {
    const kept = keptWay(this.paths)
    if (kept && !kept.listed) this.keep({ ...kept, listed: true })
    this.askCert()
  }
  // The program keeps the one it got and gets a new one when a month is left of it: asked every day.
  private askCert(wait = 0) {
    if (this.asking) clearTimeout(this.asking)
    this.asking = setTimeout(() => {
      if (this.up() && this.now.certs && keptWay(this.paths)?.listed) this.tell({ do: 'cert', name: this.now.name })
      this.askCert(CERT_LOOK_MS)
    }, wait)
    this.asking.unref()
  }

  /** He says at the hub's computer that the account that signed in instead is his. Devices of the one before are out. */
  take(account: string) {
    const { is, login, name, address } = this.now
    if (is !== 'other' || login !== account) return
    this.keep({ address: address!, name: name!, login })
    this.now = { ...this.now, is: 'on' }
    for (const port of this.servers.keys()) this.openPort(port)
  }

  /** Asks for the page where he signs in: the first time, when his sign-in has run out, and before it does. */
  async signIn(ms = 20_000): Promise<OwnState> {
    await this.start()
    // In already, it is asked for the next one, and says so again and again meanwhile.
    const wasUp = this.up(), came = this.next((s) => s.is === 'sign-in' || (s.is === 'failed' && s['at'] === 'sign-in') || (!wasUp && s.is === 'state' && s['state'] === 'Running'), ms)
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
    this.opened.delete(port)
    this.door?.take(port)
    this.tell({ do: 'close', port })
  }

  async stop() {
    this.wanted = false
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    if (this.asking) clearTimeout(this.asking)
    this.asking = null
    const child = this.child
    this.child = null
    if (child) await ended(child)
    this.shut()
    this.now = NONE
  }
}
