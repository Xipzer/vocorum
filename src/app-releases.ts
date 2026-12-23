// The Vocorum apps, served by the hub itself (no third-party host).
// - `vocorum apps publish <dir>` stores one release: its installers and update
//   bundles with their minisign signatures, as `cargo tauri build` made and
//   signed them. The hub never signs anything; the apps check updates against
//   the publisher key built into them.
// - A hub without releases of its own gets the public ones from the publisher's signed
//   list (friend-releases.ts): those stand in the same folder, marked as listed.
// - Signed-in devices ask for updates (Tauri's updater format) and download them.
// - A device holding a valid pairing code can download the first installer
//   from the setup page, with its size and SHA-256 shown.

import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { HttpError } from './auth.ts'
import { writeWhole } from './whole-file.ts'

export type Release = {
  version: string
  notes: string
  pub_date: string
  files: Record<string, { update?: string; install?: string }>
  // From the publisher's list, not published here.
  listed?: true
}
type Manifest = Record<string, { size: number; sha256: string }>

export const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/
// <os>-<arch>, or with a bundle suffix (Tauri's bundle names) when one OS has
// several update formats, e.g. linux-x86_64-appimage next to linux-x86_64-deb.
export const PLATFORM = /^(windows|darwin|linux)-(x86_64|aarch64|i686|armv7)(?:-(appimage|deb|rpm|nsis|msi|app))?$/
const BUNDLE = /^(appimage|deb|rpm|nsis|msi|app|unknown)$/
const DEFAULT_BUNDLE: Record<string, string> = { linux: 'appimage', windows: 'nsis', darwin: 'app' }
export const FILE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,200}$/

// The public release (Devices publishes each app version there, with version-free copies of its
// installers). The Mac file is for Apple Silicon until a universal build replaces it.
export const PUBLIC_RELEASE = 'https://github.com/Xipzer/vocorum/releases/latest/download/'
export const PUBLIC_INSTALLERS = [
  // Universal from 0.2.92: Apple Silicon and Intel.
  { platform: 'darwin-universal', file: 'Vocorum-mac.dmg' },
  { platform: 'windows-x86_64', file: 'Vocorum-windows-setup.exe' },
  { platform: 'linux-x86_64-appimage', file: 'Vocorum-linux.AppImage' },
  { platform: 'linux-x86_64-deb', file: 'Vocorum-linux.deb' },
]
// url: a public file; without it the hub serves the file, and says its version, size and SHA-256.
export type Download = { platform: string; file: string; url?: string; version?: string; size?: number; sha256?: string }

// Semantic version order (pre-releases before their release).
export function compareVersions(a: string, b: string) {
  const parse = (v: string) => {
    const dash = v.indexOf('-')
    const core = dash < 0 ? v : v.slice(0, dash)
    return { parts: core.split('.').map(Number), pre: dash < 0 ? null : v.slice(dash + 1).split('.') }
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < 3; i++) if ((x.parts[i] ?? 0) !== (y.parts[i] ?? 0)) return (x.parts[i] ?? 0) - (y.parts[i] ?? 0)
  if (x.pre === null || y.pre === null) return x.pre === y.pre ? 0 : x.pre === null ? 1 : -1
  // Identifier by identifier: numbers numerically and below words (beta.9 < beta.10).
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1
    if (p === q) continue
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn) return Number(p) - Number(q)
    if (pn !== qn) return pn ? -1 : 1
    return p < q ? -1 : 1
  }
  return 0
}

function readRelease(file: string): Release {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Release>
  if (typeof raw.version !== 'string' || !VERSION.test(raw.version)) throw new Error('release.json: version must look like 1.2.3')
  if (!raw.files || typeof raw.files !== 'object') throw new Error('release.json: files is required')
  for (const [platform, entry] of Object.entries(raw.files)) {
    if (!PLATFORM.test(platform)) throw new Error(`release.json: unknown platform ${platform} (e.g. windows-x86_64, darwin-aarch64, linux-x86_64, linux-x86_64-deb)`)
    for (const name of [entry?.update, entry?.install]) if (name !== undefined && (typeof name !== 'string' || !FILE.test(name))) throw new Error(`release.json: bad file name ${String(name)}`)
  }
  return { version: raw.version, notes: typeof raw.notes === 'string' ? raw.notes : '', pub_date: typeof raw.pub_date === 'string' ? raw.pub_date : new Date().toISOString(), files: raw.files as Release['files'], ...(raw.listed === true && { listed: true as const }) }
}

// The names a system's file can have in a release, the closest first.
export function platformKeys(target: string, arch: string, bundle?: string | null): string[] {
  const platform = `${target}-${arch}`
  if (!PLATFORM.test(platform) || platform.split('-').length !== 2) throw new HttpError(400, 'Unknown target or arch')
  if (bundle != null && !BUNDLE.test(bundle)) throw new HttpError(400, 'Unknown bundle')
  return !bundle || bundle === 'unknown' ? [platform] : bundle === DEFAULT_BUNDLE[target] ? [`${platform}-${bundle}`, platform] : [`${platform}-${bundle}`]
}

export class AppReleases {
  constructor(private readonly dir: string) {}

  // --- publishing (CLI)

  publish(source: string) {
    const release = readRelease(path.join(source, 'release.json'))
    const target = path.join(this.dir, release.version)
    // One's own take the place of the publisher's.
    const listed = this.list().filter((r) => r.listed)
    if (fs.existsSync(target) && !listed.some((r) => r.version === release.version)) throw new Error(`Version ${release.version} is already published. Remove it first: vocorum apps remove ${release.version}`)
    const names = new Set<string>()
    for (const entry of Object.values(release.files)) {
      if (entry.update) {
        names.add(entry.update)
        // Updates must come with their signature; the hub never makes one.
        if (!fs.existsSync(path.join(source, `${entry.update}.sig`))) throw new Error(`${entry.update}.sig is missing: build with updater artifacts on`)
        names.add(`${entry.update}.sig`)
      }
      if (entry.install) names.add(entry.install)
    }
    // Regular files only: a symlink in a build folder must not publish whatever it points at.
    for (const name of names) {
      const stat = fs.lstatSync(path.join(source, name), { throwIfNoEntry: false })
      if (!stat) throw new Error(`${name} is listed in release.json but missing`)
      if (!stat.isFile()) throw new Error(`${name} is not a regular file (symlinks are refused)`)
    }
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const staging = fs.mkdtempSync(path.join(this.dir, '.publish-'))
    const manifest: Manifest = {}
    for (const name of names) {
      const fd = fs.openSync(path.join(source, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
      let data: Buffer
      try {
        data = fs.readFileSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      fs.writeFileSync(path.join(staging, name), data, { mode: 0o600 })
      manifest[name] = { size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') }
    }
    fs.writeFileSync(path.join(staging, 'release.json'), JSON.stringify(release, null, 1))
    fs.writeFileSync(path.join(staging, 'files.json'), JSON.stringify(manifest, null, 1))
    fs.chmodSync(staging, 0o700)
    for (const old of listed) this.remove(old.version)
    fs.renameSync(staging, target)
    return { version: release.version, files: Object.keys(manifest).length }
  }

  remove(version: string) {
    if (!VERSION.test(version)) throw new Error('Not a version')
    const target = path.join(this.dir, version)
    if (!fs.existsSync(target)) return false
    fs.rmSync(target, { recursive: true, force: true })
    return true
  }

  list(): Release[] {
    if (!fs.existsSync(this.dir)) return []
    return fs
      .readdirSync(this.dir)
      .filter((v) => VERSION.test(v) && fs.existsSync(path.join(this.dir, v, 'files.json')))
      .map((v) => readRelease(path.join(this.dir, v, 'release.json')))
      .sort((a, b) => compareVersions(b.version, a.version))
  }

  // --- from the publisher's list (friend-releases.ts)

  /** Whether this hub has releases published here: then those alone count. */
  own() {
    return this.list().some((r) => !r.listed)
  }

  isListed(version: string) {
    return this.list().some((r) => r.version === version && r.listed)
  }

  /** The very file the list names: a version put out again under its number has other bytes. */
  has(version: string, platform: string, sha256: string) {
    const name = this.list().find((r) => r.version === version)?.files[platform]?.update
    return Boolean(name) && this.file(version, name!)?.sha256 === sha256
  }

  // One checked file of a listed version, moved in from `part`; the systems it is for are offered it from then on.
  addListed(list: { version: string; notes: string; pub_date: string; files: Record<string, { name: string; size: number; sha256: string; signature: string }> }, file: { name: string; size: number; sha256: string; signature: string }, part: string) {
    const dir = path.join(this.dir, list.version)
    const before = this.list().find((r) => r.version === list.version)
    const manifest: Manifest = before ? { ...this.manifest(list.version) } : {}
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const signature = Buffer.from(file.signature)
    fs.renameSync(part, path.join(dir, file.name))
    writeWhole(path.join(dir, `${file.name}.sig`), signature)
    manifest[file.name] = { size: file.size, sha256: file.sha256 }
    manifest[`${file.name}.sig`] = { size: signature.length, sha256: crypto.createHash('sha256').update(signature).digest('hex') }
    const files = { ...before?.files }
    for (const [platform, f] of Object.entries(list.files)) if (f.name === file.name) files[platform] = { update: file.name }
    const release: Release = { version: list.version, notes: list.notes, pub_date: list.pub_date, files, listed: true }
    writeWhole(path.join(dir, 'release.json'), JSON.stringify(release, null, 1))
    // Last: a version without it is not there yet (list).
    writeWhole(path.join(dir, 'files.json'), JSON.stringify(manifest, null, 1))
  }

  private manifest(version: string): Manifest {
    // No prototype: a name like "constructor" is not a listed file.
    return Object.assign(Object.create(null), JSON.parse(fs.readFileSync(path.join(this.dir, version, 'files.json'), 'utf8'))) as Manifest
  }

  // --- updates (signed-in devices)

  // Tauri's updater answer, or null when the device is up to date. An app that
  // says its bundle gets that kind (<os>-<arch>-<bundle>); the plain <os>-<arch>
  // key is the OS's default kind (Tauri's: AppImage, NSIS, .app), so only apps
  // of that kind, of an unknown kind, or that do not say (older apps) fall back
  // to it. A .deb app is never offered an AppImage.
  update(target: string, arch: string, current: string, origin: string, bundle?: string | null) {
    const keys = platformKeys(target, arch, bundle)
    const pick = (r: Release) => keys.map((k) => r.files[k]?.update).find(Boolean)
    const latest = this.list().find(pick)
    if (!latest || (VERSION.test(current) && compareVersions(latest.version, current) <= 0)) return null
    const file = pick(latest)!
    return {
      version: latest.version,
      notes: latest.notes,
      pub_date: latest.pub_date,
      url: `${origin}/client/app/files/${latest.version}/${encodeURIComponent(file)}`,
      signature: fs.readFileSync(path.join(this.dir, latest.version, `${file}.sig`), 'utf8').trim(),
    }
  }

  // A file of a published release: only those its release.json lists (and update signatures).
  file(version: string, name: string): { path: string; size: number; sha256: string } | null {
    if (!VERSION.test(version) || !FILE.test(name) || !fs.existsSync(path.join(this.dir, version, 'files.json'))) return null
    const manifest = this.manifest(version)
    const entry = Object.hasOwn(manifest, name) ? manifest[name] : undefined
    return entry && typeof entry.size === 'number' ? { path: path.join(this.dir, version, name), ...entry } : null
  }

  // --- first install (pairing code holders)

  // The newest installer per platform, with size and SHA-256. An .app.tar.gz is the update of an
  // installed Mac app (release.json may name it as its install too), never something to install from.
  installers(): Array<{ platform: string; version: string; file: string; size: number; sha256: string }> {
    const out = new Map<string, { platform: string; version: string; file: string; size: number; sha256: string }>()
    for (const release of this.list()) {
      for (const [platform, entry] of Object.entries(release.files)) {
        if (!entry.install || entry.install.endsWith('.tar.gz') || out.has(platform) || [...out.values()].some((i) => i.version === release.version && i.file === entry.install)) continue
        const info = this.file(release.version, entry.install)
        if (info) out.set(platform, { platform, version: release.version, file: entry.install, size: info.size, sha256: info.sha256 })
      }
    }
    return [...out.values()].sort((a, b) => a.platform.localeCompare(b.platform))
  }

  // What a person downloads to install the app (setup page, Add a device): the public release's
  // version-free files, which are always its newest and need nothing asked of GitHub first, then the
  // hub's own installers for a system and chip the public release has none for (served by the hub).
  downloads(): Download[] {
    // A public file covers its system and chip; a universal one every chip of its system.
    const covers = (pub: string, own: string) => {
      const [system, arch] = pub.split('-')
      return own.split('-')[0] === system && (arch === 'universal' || own.split('-')[1] === arch)
    }
    const own = this.installers().filter((i) => !PUBLIC_INSTALLERS.some((p) => covers(p.platform, i.platform)))
    return [...PUBLIC_INSTALLERS.map((p) => ({ platform: p.platform, file: p.file, url: `${PUBLIC_RELEASE}${p.file}` })), ...own.map(({ platform, version, file, size, sha256 }) => ({ platform, version, file, size, sha256 }))]
  }

  installerFile(name: string) {
    const found = this.installers().find((i) => i.file === name)
    return found ? this.file(found.version, found.file) : null
  }
}

// Streams a file with Range support, as a download.
export function sendDownload(req: http.IncomingMessage, res: http.ServerResponse, file: { path: string; size: number }, name: string) {
  const headers = { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${name.replace(/"/g, '')}"`, 'cache-control': 'no-store', 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff' }
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''))
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : file.size - Number(range[2])
    let end = range[1] && range[2] ? Number(range[2]) : file.size - 1
    start = Math.max(0, start)
    end = Math.min(end, file.size - 1)
    if (start > end || start >= file.size) {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${file.size}` }).end()
      return
    }
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${file.size}`, 'content-length': String(end - start + 1) })
    if (req.method === 'HEAD') return void res.end()
    fs.createReadStream(file.path, { start, end }).on('error', () => res.destroy()).pipe(res)
    return
  }
  res.writeHead(200, { ...headers, 'content-length': String(file.size) })
  if (req.method === 'HEAD') return void res.end()
  fs.createReadStream(file.path).on('error', () => res.destroy()).pipe(res)
}
