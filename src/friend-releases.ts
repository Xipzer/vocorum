// A hub that is not the publisher's own gives its devices the newest apps too. It reads the publisher's
// signed list of them, fetches the file a device here needs, and hands both on. It can change neither:
// the app checks the file against the key built into it, and the list with the second signature.
//
// The list lies beside the signed versions (update-trust.ts): apps.txt; apps.sig, by the key the hubs
// know; apps.ui.sig, by the key the apps know. Each key has a number of its own in the list, which only
// goes up, so that an old list never comes back: pair 0 below 1,000,000, pair 1 above it, and so on.
//
// The page is asked only when a device here asks for an app: at most hourly, and once a minute right
// before an install. The request says nothing about the hub or who uses it. A hub with releases of its
// own (`vocorum apps publish`) or with updates off never asks.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { FILE, PLATFORM, VERSION, compareVersions, platformKeys, type AppReleases } from './app-releases.ts'
import { keysNow, readSigned, type Files, type Pair } from './update-trust.ts'
import { writeWhole } from './whole-file.ts'

export const LIST = 'vocorum-app-list-v1'
const RELEASES = 'https://github.com/Xipzer/vocorum/releases/download/'
const LOOK_EVERY = 3_600_000
const LOOK_AGAIN = 60_000
// A file that could not be fetched is tried again after this.
const FETCH_AGAIN = 10 * 60_000
const FILE_MAX = 512 * 1024 * 1024
// What stays free on the disk whatever is fetched.
const KEEP_FREE = 1024 ** 3
const RANGE = 1_000_000

export type Listed = { name: string; size: number; sha256: string; signature: string }
export type AppList = { hub_number: number; at: string; version: string; notes: string; pub_date: string; files: Record<string, Listed>; withdrawn: string[] }
/** The list as it was signed, for the app to check by itself. */
export type SignedList = { text: string; signature: string }

/** What a list says, or null: not the publisher's, of another pair of keys, or not whole. */
export function readList(text: string, signature: string, keys: Pair): AppList | null {
  const said = readSigned(text, signature, LIST, keys.key)
  if (!said) return null
  const { hub_number: number, at, version, notes, pub_date, files, withdrawn } = said as Partial<Record<keyof AppList, unknown>>
  if (!Number.isSafeInteger(number) || (number as number) <= keys.pair * RANGE || (number as number) > (keys.pair + 1) * RANGE) return null
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || typeof pub_date !== 'string' || typeof notes !== 'string') return null
  if (typeof version !== 'string' || !VERSION.test(version) || !Array.isArray(withdrawn) || !withdrawn.every((v) => typeof v === 'string' && VERSION.test(v))) return null
  if (!files || typeof files !== 'object') return null
  for (const [platform, file] of Object.entries(files as Record<string, Partial<Listed> | null>)) {
    if (!PLATFORM.test(platform) || typeof file?.name !== 'string' || !FILE.test(file.name) || typeof file.signature !== 'string') return null
    if (!Number.isSafeInteger(file.size) || file.size! <= 0 || file.size! > FILE_MAX || !/^[0-9a-f]{64}$/.test(String(file.sha256))) return null
  }
  return { hub_number: number as number, at, version, notes, pub_date, files: files as Record<string, Listed>, withdrawn: withdrawn as string[] }
}

type Kept = AppList & { signed: SignedList }

export class FriendReleases {
  private readonly file: string
  private kept: Kept | null = null
  private lookedAt = -Infinity
  private looking: Promise<void> | null = null
  private fetching = new Map<string, Promise<void>>()
  private failed = new Map<string, number>()

  // files: the signed files, read anew from the publisher's page; null where this hub asks nobody.
  constructor(
    private readonly apps: AppReleases,
    private readonly dir: string,
    private readonly publisher: { asks(): boolean; keys(): Pair | null; files(): Promise<Files | null> },
    private readonly from = RELEASES,
  ) {
    this.file = path.join(dir, 'list.json')
    // What a hub that stopped in the middle of a download left.
    if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir)) if (name.startsWith('.fetch-')) fs.rmSync(path.join(dir, name), { force: true })
    try {
      this.kept = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Kept
    } catch {}
  }

  /** The list for this hub's apps, as the publisher signed it, or null: this hub has releases of its own, or none. */
  list(): SignedList | null {
    return this.publisher.asks() && !this.apps.own() ? (this.kept?.signed ?? null) : null
  }

  /** Today's answer to an app that asks for a newer version of itself, with the list beside it. now: right before an install. */
  async update(target: string, arch: string, current: string, origin: string, bundle: string | null, now: boolean) {
    if (this.apps.own()) return this.apps.update(target, arch, current, origin, bundle)
    const keys = platformKeys(target, arch, bundle)
    if (!this.publisher.asks()) return null
    await this.look(now ? LOOK_AGAIN : LOOK_EVERY)
    const list = this.kept
    if (!list || list.withdrawn.includes(list.version) || (VERSION.test(current) && compareVersions(list.version, current) <= 0)) return null
    const platform = keys.find((key) => Object.hasOwn(list.files, key))
    if (!platform) return null
    if (this.apps.has(list.version, platform, list.files[platform]!.sha256)) {
      const update = this.apps.update(target, arch, current, origin, bundle)
      // Never another one that still lies here: the publisher went back to a lower number.
      return update?.version === list.version ? { ...update, list: list.signed } : null
    }
    // It comes while the app goes on: the next time it asks, the file is here.
    void this.fetch(list, platform)
    return null
  }

  /** Before a file goes out: a version withdrawn meanwhile is gone by then. */
  async beforeFile() {
    if (!this.apps.own() && this.publisher.asks()) await this.look(LOOK_AGAIN)
  }

  /** Reads the list anew if the last look is older than `age`. Whatever goes wrong, the last good list counts. */
  private look(age: number): Promise<void> {
    if (performance.now() - this.lookedAt < age) return this.looking ?? Promise.resolve()
    this.looking ??= this.read()
      .catch((error: Error) => void console.error('[apps] the list of new versions was not read:', error.message))
      .finally(() => {
        this.lookedAt = performance.now()
        this.looking = null
      })
    return this.looking
  }

  private async read() {
    const built = this.publisher.keys()
    const file = built && (await this.publisher.files())
    if (!built || !file) return
    const [text, signature, forApps] = [await file('apps.txt'), await file('apps.sig'), await file('apps.ui.sig')]
    if (text === null || signature === null || forApps === null) return
    const list = readList(text, signature, await keysNow(file, built))
    if (!list) throw new Error('it is not signed by Vocorum')
    if (this.kept && list.hub_number < this.kept.hub_number) throw new Error('it is older than the one this hub has')
    this.kept = { ...list, signed: { text, signature: forApps.trim() } }
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    writeWhole(this.file, JSON.stringify(this.kept))
    for (const version of list.withdrawn) if (this.apps.isListed(version)) this.apps.remove(version)
  }

  private fetch(list: Kept, platform: string): Promise<void> {
    const file = list.files[platform]!
    const id = `${list.version}/${file.name}`
    if (performance.now() - (this.failed.get(id) ?? -Infinity) < FETCH_AGAIN) return Promise.resolve()
    const running = this.fetching.get(id)
    if (running) return running
    const job = this.bring(list, file)
      .catch((error: Error) => {
        this.failed.set(id, performance.now())
        console.error(`[apps] ${file.name} was not fetched: ${error.message}`)
      })
      .finally(() => this.fetching.delete(id))
    this.fetching.set(id, job)
    return job
  }

  private async bring(list: Kept, file: Listed) {
    const { bavail, bsize } = fs.statfsSync(this.dir)
    if (bavail * bsize - file.size < KEEP_FREE) throw new Error('there is too little space on this disk')
    const part = path.join(this.dir, `.fetch-${crypto.randomUUID()}`)
    try {
      const stop = AbortSignal.timeout(60 * 60_000)
      const response = await fetch(`${this.from}v${encodeURIComponent(list.version)}/${encodeURIComponent(file.name)}`, { signal: stop, headers: { 'user-agent': 'vocorum' } })
      if (!response.ok || !response.body) throw new Error(`the page answered ${response.status}`)
      const hash = crypto.createHash('sha256')
      let size = 0
      const out = await fs.promises.open(part, 'wx', 0o600)
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          size += chunk.length
          if (size > file.size) throw new Error('it is larger than the list says')
          hash.update(chunk)
          // All of it or an error: a write by itself may take only a part on a full disk.
          await out.appendFile(chunk)
        }
        await out.sync()
      } finally {
        await out.close()
      }
      if (size !== file.size || hash.digest('hex') !== file.sha256) throw new Error('it is not the file the list names')
      // Withdrawn, replaced, or releases of one's own while it came.
      const now = this.kept
      if (!now || now.version !== list.version || now.withdrawn.includes(list.version) || this.apps.own()) return
      this.apps.addListed(list, file, part)
      // The newest is here for this system; an older one stays until every system it served has the new one.
      const here = new Set(Object.keys(list.files).filter((platform) => this.apps.has(list.version, platform, list.files[platform]!.sha256)))
      for (const old of this.apps.list()) if (old.version !== list.version && this.apps.isListed(old.version) && Object.keys(old.files).every((platform) => here.has(platform))) this.apps.remove(old.version)
    } finally {
      fs.rmSync(part, { force: true })
    }
  }

  /** For a test: until nothing is on its way. */
  async settled() {
    await this.looking
    await Promise.all(this.fetching.values())
  }
}
