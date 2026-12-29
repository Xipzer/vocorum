// The hub on another computer than before: brought back from a backup there. The old computer may still be on, or come on
// again weeks later, with the same agents, devices and friends. Two of them would each keep half of what is written, for good,
// and run every routine twice. So a hub that came to another computer counts one higher and tells the one where it was, which
// steps back: it takes nothing new, its agents stop, and it says to every app where the hub is now (the apps go by the number:
// elsewhere.rs). An old one that nobody could tell finds it out at its start, by who has the hub's name in Tailscale.
//
// Whoever tells a hub to step back proves that he is the same hub: he signs with the key of its certificate authority. Who
// has that has all of the hub already.

import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { writesOnlyWhile } from 'discord-digital-twin/src/may-write'
import { HttpError } from './http-error.ts'
import { caFiles, type CaFiles } from './ca.ts'
import { MOVED, MOVES } from './charge.ts'
import { deviceListener, hubPaths, loadConfig, type HubConfig, type HubPaths } from './config.ts'
import { keep } from './last-good.ts'
import { tailscale } from './platform.ts'
import { rehearsal } from './rehearsal.ts'
import { writeWhole } from './whole-file.ts'

type Root = Pick<HubPaths, 'root'>
export type Place = { address: string; port: number }
/** `from`: where it was, until that one was told. `to`: it is there now, and this one has stepped back. */
export type Moved = { epoch: number; from?: Place; to?: Place }
export const CAN = 'can-step-back'
export const STEP_BACK = '/hub/step-back'
/** Before that: it saves once more into the folder its backup is in, and takes nothing from then on, so that nothing is lost between the two. */
export const SAVE = '/hub/step-back/save'

const ANSWER_MS = 5000
// A computer that has just been put on is told soon; one that is gone costs one attempt in two minutes.
const TELL_MS = 20_000, TELL_LATER_MS = 120_000, SOON_MS = 10 * 60_000
const LOOK_MS = 60 * 60_000
// So long after it was asked last a hub that saved goes on by itself: the other one never came. And so long is waited for a
// folder in a cloud to have it on the other computer.
const HOLDS_MS = 5 * 60_000, ARRIVES_MS = 5 * 60_000, SAVE_MS = 30 * 60_000, FAILED_MS = 60_000, STAYS_MS = 60_000, LOOKS_MS = 30_000, SILENT_MS = 2 * 60_000

const file = (paths: Root) => path.join(paths.root, 'moved.json')
export function readMoved(paths: Root): Moved | null {
  if (!fs.existsSync(file(paths))) return null
  // One that cannot be read stops the start: it is not the same as none.
  return JSON.parse(fs.readFileSync(file(paths), 'utf8')) as Moved
}
function write(paths: Root, moved: Moved) {
  writeWhole(file(paths), JSON.stringify(moved))
  // An older copy would say the opposite: two hubs in charge, or none.
  keep(paths)
}

/** What a backup brings along of it. Where the same hub was before (`today`), today's stands: one that had stepped back is the
 *  hub again by takeBack alone. On another computer it counts one higher, and tells nobody: a copy may be put there to be looked at. */
export function settle(paths: Root, today: Root | null) {
  const now = readMoved(today ?? paths)
  if (!today) return write(paths, { epoch: (now?.epoch ?? 0) + 1 })
  if (now) write(paths, now)
  else fs.rmSync(file(paths), { force: true })
}
/** This is the hub now, and no more the one at `from`. */
export const cameFrom = (paths: Root, from: Place) => write(paths, { epoch: (readMoved(paths)?.epoch ?? 0) + 1, from })
/** One that had stepped back is the hub again, with what it had. */
export function takeBack(paths: Root): boolean {
  const now = readMoved(paths)
  if (!now?.to) return false
  write(paths, { epoch: now.epoch + 1, from: now.to })
  return true
}

type Answer = { status: number; body: Record<string, unknown> }
/** Asks the hub at `place`: only one with this hub's own certificate is heard. Null: none answers. */
function send(files: CaFiles, name: string, place: Place, at: string, body?: object, ca = fs.readFileSync(files.caCert), ms = ANSWER_MS): Promise<Answer | null> {
  return new Promise((resolve) => {
    const text = body && JSON.stringify(body)
    const req = https.request({
      host: place.address, port: place.port, servername: name, path: at, method: body ? 'POST' : 'GET', ca, agent: false, timeout: ms,
      headers: { host: `${name}:${place.port}`, ...(text && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }) },
    }, (res) => {
      const parts: Buffer[] = []
      res.on('data', (part: Buffer) => parts.push(part)).on('error', () => resolve(null)).on('end', () => {
        try { resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(parts).toString() || '{}') as Record<string, unknown> }) } catch { resolve({ status: res.statusCode ?? 0, body: {} }) }
      })
    })
    req.on('error', () => resolve(null)).on('timeout', () => req.destroy())
    req.end(text)
  })
}

export type There = { epoch: number; in_charge: boolean; /** A hub from before this one goes on beside it, whatever it is told. */ can: boolean }
export async function askThere(files: CaFiles, name: string, place: Place): Promise<There | null> {
  const answer = await send(files, name, place, '/hub/in-charge')
  if (!answer) return null
  const { epoch, in_charge, reason } = answer.body
  return answer.status === 200 ? { epoch: Number(epoch) || 0, in_charge: in_charge === true, can: true } : { epoch: 0, in_charge: true, can: reason === CAN }
}

/** What is said, and asked, before a hub that was put back here runs again: the one at `place` would stop. `went`: it went there from
 *  here, so where it does not answer it may only sleep. Null: it is not in charge there, or was never told to be. */
export function beforeItRuns(place: Place, went: boolean, there: There | null, saves = false): string | null {
  if (!there) return went ? `The hub runs at ${place.address} now, which does not answer. It stops there once it wakes and hears that it runs here.` : null
  if (!there.in_charge) return null
  return `The hub also runs at ${place.address}. ${there.can ? `It ${saves ? 'saves once more and ' : ''}stops there once it runs here.` : 'That version does not stop by itself. Stop it there first, or its agents do everything twice: vocorum uninstall --yes (its data is kept).'}`
}

/** Before the backup in `dir` takes the place of what is here: where that hub runs now, as far as this computer knows. `went`: it
 *  went there from here. Null: it was on this computer, or no other device ever came to it. */
export async function runsNow(paths: HubPaths, dir: string): Promise<{ place: Place; name: string; went: boolean; there: There | null } | null> {
  const from = hubPaths(dir), config = loadConfig(from), listener = config && deviceListener(config)
  if (!listener) return null
  const { isHere } = await import('./setup.ts'), files = caFiles(from.ca)
  const went = loadConfig(paths)?.botUserId === config.botUserId ? readMoved(paths)?.to : undefined
  const place = went ?? (!listener.own && !isHere(listener.address) ? { address: listener.address, port: listener.port } : null)
  if (!place) return null
  const name = listener.names[0] ?? listener.address
  return { place, name, went: Boolean(went), there: fs.existsSync(files.caCert) ? await askThere(files, name, place) : null }
}

type Claim = { epoch: number; to: Place }
const HERE = 'vocorum: the hub is here now', SAVES = 'vocorum: save once more'
const words = (files: CaFiles, { epoch, to }: Claim, what = HERE) => Buffer.from([what, new crypto.X509Certificate(fs.readFileSync(files.caCert)).fingerprint256, epoch, to.address, to.port].join('\n'))
export const claim = (files: CaFiles, what: Claim, says = HERE) => ({ ...what, proof: crypto.sign('sha256', words(files, what, says), fs.readFileSync(files.caKey)).toString('base64') })
function proven(files: CaFiles, said: Record<string, unknown>, says = HERE): Claim | null {
  const { epoch, to, proof } = said as { epoch?: unknown; to?: Partial<Place>; proof?: unknown }
  if (!Number.isSafeInteger(epoch) || typeof to?.address !== 'string' || !Number.isInteger(to.port) || typeof proof !== 'string') return null
  const what = { epoch: epoch as number, to: { address: to.address, port: to.port! } }
  return crypto.verify('sha256', words(files, what, says), new crypto.X509Certificate(fs.readFileSync(files.caCert)).publicKey, Buffer.from(proof, 'base64')) ? what : null
}

/** look: whether it could. save: it does, and holds; asked again, how far it is. stay: it holds on, if it does. over: it goes on, nobody comes. */
const DO = ['look', 'save', 'stay', 'over'] as const
type Do = (typeof DO)[number]
/** store: which backup it saves into, wherever its folder is. since: what it saved is from then on, by its own clock. */
export type Saving = { can: boolean; store?: string; saved?: boolean; since?: number }
async function saving(files: CaFiles, name: string, place: Place, does: Do): Promise<Saving | null> {
  const answer = await send(files, name, place, SAVE, { do: does, ...claim(files, { epoch: 0, to: place }, `${SAVES}: ${does}`) }, undefined, does === 'look' ? LOOKS_MS : ANSWER_MS)
  return answer?.status === 200 ? answer.body as Saving : null
}

/** Whether the hub at `place` can save once more into the very backup (`store`) that was opened here. */
export const canSave = async (files: CaFiles, name: string, place: Place, store: string): Promise<boolean> => {
  const said = await saving(files, name, place, 'look')
  return said?.can === true && said.store === store
}
/** One that holds goes on doing so while its copy is laid out here, however large that is. Gives what ends it. */
export function stays(files: CaFiles, name: string, place: Place, every = STAYS_MS): () => void {
  // Proven once: a restore moves the folder that this is read from.
  const ca = fs.readFileSync(files.caCert), word = { do: 'stay', ...claim(files, { epoch: 0, to: place }, `${SAVES}: stay`) }
  const timer = setInterval(() => void send(files, name, place, SAVE, word, ca), every).unref()
  return () => clearInterval(timer)
}
/** Nobody comes: it need not hold any longer. */
export const goesOn = (files: CaFiles, name: string, place: Place) => saving(files, name, place, 'over').catch(() => null)
/** Has it save once more. `take`: the newest night of the folder, once it is from after `since`; null as long as that is not there.
 *  Null: it could not, or it never came here; that hub goes on then. */
export async function savedOnceMore<T>(files: CaFiles, name: string, place: Place, { take, drop, stopped = () => false, wait = 2000, silent = SILENT_MS }: { take: (since: number) => Promise<T | null>; drop: (night: T) => void; stopped?: () => boolean; wait?: number; silent?: number }): Promise<T | null> {
  const began = performance.now(), ends = stays(files, name, place)
  let there = 0, heard = began
  while (!stopped()) {
    const said = await saving(files, name, place, 'save')
    if (said) heard = performance.now()
    // An answer that was lost on the way is asked for again.
    else if (performance.now() - heard > silent) break
    if (said && !said.can) break
    if (said?.saved) {
      there ||= performance.now()
      const night = await take(said.since!)
      if (night) {
        // Only one that holds to this moment has nothing that is not in it.
        const holds = await saving(files, name, place, 'stay')
        if (holds?.can && holds.since === said.since) return ends(), night
        drop(night)
      }
      if (performance.now() - there > ARRIVES_MS) break
    } else if (performance.now() - began > SAVE_MS) break
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
  ends()
  await goesOn(files, name, place)
  return null
}

/** Who has the hub's name in Tailscale by now, when this computer has another. */
export async function holderOf(name: string): Promise<string | null> {
  if (!name.endsWith('.ts.net')) return null
  type Peer = { DNSName?: string; TailscaleIPs?: string[] }
  const said = await tailscale(['status', '--json']).then((r) => JSON.parse(r.stdout) as { Self?: Peer; Peer?: Record<string, Peer> | null }).catch(() => null)
  const is = (p?: Peer) => p?.DNSName?.toLowerCase().replace(/\.$/, '') === name.toLowerCase()
  return said && !is(said.Self) ? Object.values(said.Peer ?? {}).find(is)?.TailscaleIPs?.find((ip) => !ip.includes(':')) ?? null : null
}

/** In the place of a Charge (charge.ts) in a hub that has stepped back: it can be read, and starts nothing. */
export class SteppedBack {
  constructor(private readonly epoch: number, private readonly to: Place) {}
  refused() { return MOVED }
  standing() { return { epoch: this.epoch, in_charge: false } }
  others() { return [this.to] }
  guard() {
    writesOnlyWhile(() => MOVED)
    return () => writesOnlyWhile(null)
  }
  permitted() {
    console.log(`[moved] ${MOVED}`)
    return new Promise<never>(() => {})
  }
}

/** In the place of a Charge while it saves for the last time: everything can be read, and what is sent waits (503). */
export class Holding {
  constructor(private readonly now: Moved | null) {}
  refused() { return MOVES }
  standing() { return this.now && { epoch: this.now.epoch, in_charge: true } }
  others(): Place[] { return [] }
  guard() {
    writesOnlyWhile(() => MOVES)
    return () => writesOnlyWhile(null)
  }
}

type Held = { since: number | null; over: NodeJS.Timeout }

export class Moves {
  /** When it last could not: asked meanwhile, it says so instead of beginning anew. */
  private failed = 0
  private held: Held | null = null
  private timer: NodeJS.Timeout | undefined
  private looks: NodeJS.Timeout | undefined
  private again: NodeJS.Timeout | undefined
  private leaving = false
  private over = false
  private readonly files: CaFiles

  /** `holder`: as holderOf. `leave`: ends the agents of this hub here; `restart`: and the hub, which starts again as one
   *  that has stepped back. */
  constructor(private readonly paths: HubPaths, private readonly config: HubConfig, private readonly leave: (restart: boolean) => Promise<unknown>, private readonly holder = holderOf) {
    this.files = caFiles(paths.ca)
  }

  private name() {
    const listener = deviceListener(this.config)
    return listener ? listener.names[0] ?? listener.address : null
  }

  // Its agents must not go on: tried again until it was started.
  private leaves(restart: boolean) {
    void this.leave(restart).catch((error: Error) => {
      console.error('[moved]', error.message)
      if (!this.over) this.again = setTimeout(() => this.leaves(restart), TELL_MS).unref()
    })
  }

  /** Before the start: one that slept while the hub went elsewhere learns it here. Its agents may have been started since. */
  async look(): Promise<SteppedBack | null> {
    if (rehearsal()) return null
    const now = readMoved(this.paths), back = now?.to ? new SteppedBack(now.epoch, now.to) : await this.replaced()
    if (back) this.leaves(false)
    return back
  }

  private async replaced(): Promise<SteppedBack | null> {
    const listener = deviceListener(this.config), name = this.name()
    if (!listener || listener.own || !name || !fs.existsSync(this.files.caCert)) return null
    const address = await this.holder(name), place = address && { address, port: listener.port }
    const there = place && (await askThere(this.files, name, place))
    if (!there || !there.in_charge || there.epoch <= (readMoved(this.paths)?.epoch ?? 0)) return null
    write(this.paths, { epoch: there.epoch, to: place })
    return new SteppedBack(there.epoch, place)
  }

  /** For an app that looks for the hub that counts. Null: this one was never anywhere else. */
  standing() {
    const now = readMoved(this.paths)
    return now && { epoch: now.epoch, in_charge: !now.to }
  }

  /** What another computer says that has the hub now. `back` gets what stands in the place of a Charge from here on. Fails, so
   *  that it is told again, where the agents here were not ended. */
  async told(said: Record<string, unknown>, back: (stepped: SteppedBack) => void) {
    if (rehearsal()) throw new HttpError(409, 'This is a copy, to try something')
    const what = fs.existsSync(this.files.caCert) ? proven(this.files, said) : null
    if (!what) throw new HttpError(403, 'That is not this hub')
    const now = readMoved(this.paths), mine = now?.epoch ?? 0
    if (what.epoch < mine || (what.epoch === mine && !now?.to)) throw new HttpError(409, 'This one is the newer')
    if (!now?.to || what.epoch > mine) write(this.paths, { epoch: what.epoch, to: what.to })
    const { epoch, to } = readMoved(this.paths)!
    back(new SteppedBack(epoch, to!))
    // One that started as stepped back has ended them at its start.
    if (now?.to && !this.leaving) return
    this.leaving = true
    await this.leave(true)
    this.leaving = false
  }

  /** `store`: which backup it has in a folder of his, where that can be reached. `copy`: makes one more, and says from when on a night is that one; null where that failed.
   *  `hold`: takes no writes, until it is called with false. */
  async saves(said: Record<string, unknown>, { store, copy, hold }: { store: () => Promise<string | null>; copy: () => Promise<number | null>; hold: (on: Holding | false) => void }): Promise<Saving> {
    if (rehearsal()) throw new HttpError(409, 'This is a copy, to try something')
    const does = said['do']
    if (!DO.includes(does as Do) || !fs.existsSync(this.files.caCert) || !proven(this.files, said, `${SAVES}: ${does}`)) throw new HttpError(403, 'That is not this hub')
    if (readMoved(this.paths)?.to) return { can: false }
    const goesOn = () => {
      if (!this.held) return
      clearTimeout(this.held.over)
      this.held = null
      // Meanwhile it may have been told to step back: that stays.
      if (!readMoved(this.paths)?.to) hold(false)
    }
    if (does === 'over') return goesOn(), { can: true }
    if (does === 'stay') return this.held?.over.refresh(), { can: this.held !== null, since: this.held?.since ?? undefined }
    if (does === 'look') {
      const its = await store()
      return its ? { can: true, store: its } : { can: false }
    }
    if (this.failed && performance.now() - this.failed < FAILED_MS) return { can: false }
    if (!this.held) {
      const held: Held = this.held = { since: null, over: setTimeout(goesOn, HOLDS_MS) }
      hold(new Holding(readMoved(this.paths)))
      console.log('[moved] saves once more, for another computer')
      void copy().catch(() => null).then((since) => {
        if (this.held !== held) return
        if (since !== null) return void (held.since = since)
        this.failed = performance.now()
        goesOn()
      })
    }
    this.held.over.refresh()
    return { can: true, ...(this.held.since !== null && { saved: true, since: this.held.since }) }
  }

  /** From here on the computer it came from is told, until it has heard it. `back`: the hub turns out to be elsewhere. */
  start(back: (stepped: SteppedBack) => void) {
    if (rehearsal()) return
    this.looks = setInterval(() => void this.replaced().then((stepped) => {
      if (!stepped || this.over) return
      back(stepped)
      this.leaves(true)
    }, (error: Error) => console.error('[moved]', error.message)), LOOK_MS)
    this.looks.unref()
    const now = readMoved(this.paths), here = deviceListener(this.config), name = this.name()
    if (!now?.from || !here || !name) return
    const { from } = now, began = performance.now()
    let { epoch } = now
    const tell = async () => {
      // This computer has the old one's address by now: nobody but itself would answer.
      const answer = from.address === here.address ? { status: 200 } : await send(this.files, name, from, STEP_BACK, claim(this.files, { epoch, to: { address: here.address, port: here.port } }))
      if (this.over) return
      if (answer?.status === 200) {
        write(this.paths, { epoch })
        return console.log(`[moved] the hub at ${from.address} has stepped back`)
      }
      // Brought back from a backup made before that one had moved about: it counts higher, and still it is this one that was wanted.
      const there = answer?.status === 409 ? await askThere(this.files, name, from) : null
      if (this.over) return
      if (there?.in_charge && there.epoch >= epoch) {
        epoch = there.epoch + 1
        write(this.paths, { epoch, from })
        return tell()
      }
      this.timer = setTimeout(() => void tell(), performance.now() - began < SOON_MS ? TELL_MS : TELL_LATER_MS)
      this.timer.unref()
    }
    void tell()
  }

  stop() {
    this.over = true
    clearTimeout(this.timer)
    clearInterval(this.looks)
    clearTimeout(this.again)
    clearTimeout(this.held?.over)
  }
}
