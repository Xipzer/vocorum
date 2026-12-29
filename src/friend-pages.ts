// The screens of its apps for a hub that is not the publisher's own. An app draws the page built into it until its hub has a
// newer one (docs/ui-bundles.md). The publisher signs a page for a version of the hub, and this fetches it: as the version is
// installed, before the switch, and later if it came out after the version did.
//
//   pages.txt, pages.sig (beside update.txt) ─▶ the page for this version ─▶ page-<n>.json, .tgz ─▶ <hub>/app-pages
//
// It can change none of it: the list is signed with the key this hub knows, the page with the key the app knows. The page's
// signature stands in the list, as this hub cannot tell a wrong one: the apps would refuse the page for good. Whatever is
// missing or wrong, the apps keep the page they have and the hub's own update goes on.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { freeMb, LOW_MB } from './disk-room.ts'
import { HUB_API } from './ui-bundles.ts'
import { keysNow, readSigned, type Files, type Pair } from './update-trust.ts'
import { writeWhole } from './whole-file.ts'

export const LIST = 'vocorum-page-list-v1'
const PAGES = 'https://github.com/Xipzer/vocorum/releases/download/pages/'
const FETCH_MS = 3 * 60_000
const ARCHIVE_MAX = 64 << 20, UNPACKED_MAX = 512 << 20, MANIFEST_MAX = 1 << 20
// So many files at most are laid out one by one: with more, an app takes the archive (FEW in the app's bundles.rs).
const FEW = 64
// Pages that stay, for the apps that still run them.
const KEPT = 4
const HASH = /^[0-9a-f]{64}$/, SIGNATURE = /^[A-Za-z0-9+/]{86}==$/

// signature: of the manifest, by the key of the apps.
type Listed = { number: number; commit: string; manifest: string; signature: string; hub: number }
type Manifest = { seq: number; commit: string; for: string; hub_api: number; bundle_sha256: string; files: Record<string, string> }
// The newest list this hub read, and the highest page it took (0: none).
type Noted = { list: number; number: number }
// hubApi: null where only the version to come knows its own.
export type Runs = { commit: string; hubApi: number | null }
// left: why the apps keep the page they have. wrong: something is there, and it is not as it should be.
export type Taken = { took: number; fresh: boolean } | { left: string; wrong: boolean }

const sum = (bytes: Buffer | string) => crypto.createHash('sha256').update(bytes).digest('hex')
const isNumber = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0
const isListed = (p: Partial<Listed> | null): p is Listed => isNumber(p?.number) && isNumber(p.hub) && /^[0-9a-f]{40}$/.test(String(p.commit)) && HASH.test(String(p.manifest)) && SIGNATURE.test(String(p.signature))
const isManifest = (m: Partial<Manifest> | null): m is Manifest => isNumber(m?.seq) && HASH.test(String(m.bundle_sha256)) && !!m.files && typeof m.files === 'object' && Object.values(m.files).every((hash) => HASH.test(String(hash)))
const manifestIn = (dir: string, number: number) => path.join(dir, 'manifests', `${number}.json`)
const wrong = (left: string): Taken => ({ left, wrong: true })

/** Takes the page the publisher made for the version `runs`, if there is one, into `dir`, laid out as ui-bundles.ts reads it. */
export async function takePage(dir: string, files: Files, built: Pair, runs: Runs, from = PAGES, stop = AbortSignal.timeout(FETCH_MS)): Promise<Taken> {
  const [text, signature] = [await files('pages.txt'), await files('pages.sig')]
  if (text === null || signature === null) return { left: 'there is no list of pages', wrong: false }
  const said = readSigned(text, signature, LIST, (await keysNow(files, built)).key)
  const list = said?.['list'], pages = said?.['pages']
  if (!isNumber(list) || !Array.isArray(pages) || !pages.every(isListed)) return wrong('the list of pages is not signed by Vocorum')
  const had = noted(dir)
  if (list < had.list) return wrong(`list ${list} of the pages is older than the one this hub had (${had.list})`)
  // Also when nothing is taken from it: what an earlier one said does not come back.
  if (list > had.list) note(dir, { list, number: had.number })
  const page = (pages as Listed[]).filter((p) => p.commit === runs.commit && (runs.hubApi === null || p.hub === runs.hubApi)).sort((a, b) => b.number - a.number)[0]
  if (!page) return { left: 'the list names no page for this version', wrong: false }
  if (isWhole(dir, page)) return { took: page.number, fresh: false }
  if (page.number < had.number) return wrong(`page ${page.number} is older than the one this hub has (${had.number})`)

  const name = `page-${page.number}`
  const get = (ending: string, most: number) => fetched(`${from}${name}.${ending}`, most, stop)
  const manifest = await get('json', MANIFEST_MAX)
  if (!manifest || sum(manifest) !== page.manifest) return wrong(`${name} is not the one the list names`)
  const says = JSON.parse(manifest.toString()) as Partial<Manifest> | null
  if (!isManifest(says) || says.seq !== page.number || says.commit !== page.commit || says.hub_api !== page.hub || says.for !== 'public') return wrong(`${name} says something else of itself than the list`)
  if (freeMb(dir) < LOW_MB) return wrong('there is too little space on this disk')
  const archive = await get('tgz', ARCHIVE_MAX)
  if (!archive || sum(archive) !== says.bundle_sha256) return wrong(`the archive of ${name} is not the one that was signed`)
  const held = await unpacked(archive, says.files).catch(() => null)
  if (!held) return wrong(`a file in ${name} is not as it was signed`)

  const before = had.number ? readManifest(dir, had.number) : null
  const has = new Set(Object.values(before?.files ?? {}))
  const fresh = before ? [...held].filter(([hash]) => !has.has(hash)) : []
  for (const folder of ['bundles', 'manifests', 'files']) fs.mkdirSync(path.join(dir, folder), { recursive: true, mode: 0o700 })
  if (fresh.length <= FEW) for (const [hash, bytes] of fresh) writeWhole(path.join(dir, 'files', `${hash}.br`), await promisify(zlib.brotliCompress)(bytes))
  writeWhole(path.join(dir, 'bundles', says.bundle_sha256), archive)
  writeWhole(manifestIn(dir, page.number), manifest)
  // Last: until it is there, nothing of the page is offered.
  writeWhole(path.join(dir, 'manifests', `${page.number}.sig`), page.signature)
  note(dir, { list, number: page.number })
  clear(dir)
  return { took: page.number, fresh: true }
}

function note(dir: string, noted: Noted) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeWhole(path.join(dir, 'noted.json'), JSON.stringify(noted))
}

function noted(dir: string): Noted {
  try {
    const { list, number } = JSON.parse(fs.readFileSync(path.join(dir, 'noted.json'), 'utf8')) as Noted
    if (isNumber(list) && (number === 0 || isNumber(number))) return { list, number }
  } catch {}
  return { list: 0, number: 0 }
}

function readManifest(dir: string, number: number): Manifest | null {
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestIn(dir, number), 'utf8')) as Manifest
    return isManifest(manifest) ? manifest : null
  } catch {
    return null
  }
}

function isWhole(dir: string, page: Listed): boolean {
  const manifest = readManifest(dir, page.number), signature = path.join(dir, 'manifests', `${page.number}.sig`)
  return !!manifest && sum(fs.readFileSync(manifestIn(dir, page.number))) === page.manifest
    && fs.existsSync(signature) && fs.readFileSync(signature, 'utf8') === page.signature && fs.existsSync(path.join(dir, 'bundles', manifest.bundle_sha256))
}

async function fetched(url: string, most: number, stop: AbortSignal): Promise<Buffer | null> {
  const response = await fetch(url, { signal: stop, headers: { 'user-agent': 'vocorum' } })
  if (response.status === 404) return null
  if (!response.ok || !response.body) throw new Error(`the page answered ${response.status}`)
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
    if ((size += part.length) > most) return null
    parts.push(part)
  }
  return Buffer.concat(parts)
}

/** What is in a page's archive by the sum of each file, or an error: not exactly the files it names, each as it says. Plain files alone, as the publisher packs them (GNU tar). */
async function unpacked(archive: Buffer, files: Record<string, string>): Promise<Map<string, Buffer>> {
  const tar = await promisify<Buffer, zlib.ZlibOptions, Buffer>(zlib.gunzip)(archive, { maxOutputLength: UNPACKED_MAX })
  const text = (from: number, to: number) => tar.toString('utf8', from, to).replace(/\0[^]*$/, '')
  const held = new Map<string, Buffer>(), seen = new Set<string>()
  let long: string | null = null, breath = 0
  for (let at = 0; at + 512 <= tar.length && tar[at]; ) {
    const size = parseInt(text(at + 124, at + 136), 8), kind = String.fromCharCode(tar[at + 156]!), from = at + 512
    if (!(size >= 0) || from + size > tar.length) throw new Error('cut off')
    const bytes = tar.subarray(from, from + size)
    if (kind === 'L') long = text(from, from + size)
    else if (kind === '0') {
      const file = long ?? text(at, at + 100), hash = sum(bytes)
      if (!Object.hasOwn(files, file) || files[file] !== hash) throw new Error(file)
      seen.add(file)
      held.set(hash, bytes)
      long = null
    } else throw new Error('no plain file')
    at = from + Math.ceil(size / 512) * 512
    // The hub answers others meanwhile.
    if (at - breath > 4 << 20) {
      breath = at
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  if (seen.size !== Object.keys(files).length) throw new Error('a file is missing')
  return held
}

// The pages before the last few go, with what only they had.
function clear(dir: string) {
  const numbers = fs.readdirSync(path.join(dir, 'manifests')).flatMap((name) => (/^\d+\.json$/.test(name) ? [parseInt(name, 10)] : [])).sort((a, b) => b - a)
  for (const old of numbers.slice(KEPT)) for (const ending of ['sig', 'json']) fs.rmSync(path.join(dir, 'manifests', `${old}.${ending}`), { force: true })
  const kept = numbers.slice(0, KEPT).flatMap((number) => readManifest(dir, number) ?? [])
  const wanted = new Set(kept.flatMap((manifest) => [manifest.bundle_sha256, ...Object.values(manifest.files).map((hash) => `${hash}.br`)]))
  for (const folder of ['bundles', 'files']) for (const name of fs.readdirSync(path.join(dir, folder))) if (!wanted.has(name)) fs.rmSync(path.join(dir, folder, name), { force: true })
}

/** In the running hub: a page that came out after its version. */
export class FriendPages {
  private looking: Promise<boolean> | null = null

  constructor(
    readonly dir: string,
    private readonly publisher: { asks(): boolean; keys(): Pair | null; files(): Promise<Files | null> },
    private readonly from?: string,
  ) {}

  /** Whether a page came that was not here. Whatever goes wrong, the apps keep theirs. */
  look(commit: string | null): Promise<boolean> {
    return (this.looking ??= this.read(commit)
      .catch((error: Error) => (console.error(`[ui] the new screens were not fetched: ${error.message}`), false))
      .finally(() => { this.looking = null }))
  }

  private async read(commit: string | null) {
    const built = this.publisher.keys()
    const files = commit && built && this.publisher.asks() ? await this.publisher.files() : null
    if (!commit || !built || !files) return false
    const taken = await takePage(this.dir, files, built, { commit, hubApi: HUB_API }, this.from)
    if ('left' in taken && taken.wrong) throw new Error(taken.left)
    return 'took' in taken && taken.fresh
  }
}
