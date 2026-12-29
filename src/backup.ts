// `vocorum backup` and `vocorum restore`: everything a hub is, so it can come
// back on another machine with every paired device still trusting it.
//
// A backup holds every database (each one consistent snapshot, taken by SQLite
// while the hub runs), the config, the secrets (admin token, cookie signing key,
// push keys, bot env files), the CA and server certificate, the stored files, and
// the hub's own Kimaki data (its sessions and their threads). Stored files are
// hard links when the backup is on the same disk: no extra space. Every other file
// that is the same as in the newest whole backup beside it (same size and time) is
// a hard link to that one: a backup costs what changed since. A manifest records
// what was there, and restore checks the copy against it.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { HubPaths } from './config.ts'
import { diskFull, FULL } from './disk-room.ts'
import type { DockStore } from './dock.ts'
import { claimFolder, OWNER_FILE, releaseFolder } from './folder-owner.ts'
import { settle } from './moved.ts'
import { movePaths, type MadeIn } from './moved-paths.ts'
import { noteOrigins } from './project-origins.ts'
import { flushNames, flushTree } from './whole-file.ts'

// Never part of a backup, among what the hub keeps in its own folder: older backups, an update's
// working files and what it leaves for the next start (update-stage.ts, switch-fence.ts), logs,
// pid files (switch-fence.ts's writer-<pid>.pid among them) and how those agents were started here (platform.ts) and with which certificate (agent-cert.ts), files still being written
// (whole-file.ts), and the databases a rolled back update set aside. Nor the owner's interaction
// telemetry (telemetry.ts): a trail of how he uses the app is kept in one place for 30 days and
// does not travel with copies of the hub. Nor his key for Apple's push service (apple-push.ts): a
// hub that is put back is given it again. Nor the Kimaki and OpenCode the hub installed for itself
// (kimaki-setup.ts): 600 MB for this kind of computer, got again where they are missing. Nor what
// talking runs on, and its bot's key (talk-setup.ts): `vocorum talk setup` makes them again. Nor what
// writes voice notes out here (voice-note-setup.ts), nor the program that makes the nightly copy, nor how the last
// ones went (night-copy.ts). Nor the mark that setup had this computer start the hub by itself
// (platform.ts): elsewhere, uninstall would switch off what setup never switched on. Nor which jobs were begun
// here (jobs.json): elsewhere, their numbers are those of other programs. Nor what makes one page of the
// app from another (ui-differences.ts): made again when an app asks for it. Nor the publisher's
// newest page for them (friend-pages.ts), which is fetched again. Nor the
// dock mailbox (dock.ts): of dock.db only the list of docks goes along (DOCKS). Nor passes and their
// keys (passes.ts): put back, an ended one would be alive again. Nor the films of Help, which are fetched again. These are
// names in that folder itself: further down, a file with such a name is one a person stored, and is kept.
const PROGRAMS = 'kimaki'
const OWN = /^(last-good|.*\.broken|backups|updates|telemetry|apple-push|talk|voice-notes|ffmpeg|ui-differences|app-pages|restic|kimaki(\.(part|next|old))?|(connect|ffmpeg|agent-update|agent-cert|promised|carried|restored|voice-notes|jobs|backup-state|backup-offer)\.json|connect\.cancel|((restore|copy)-on-start|restore-claimed|refused-start|switch-seen|port-opened)\.json|(dock|passes)\.db(-(wal|shm|journal))?|pass-lock|road(-lock)?|help|own-way|lingers|discord-side\.(json|settings|kept(\.part)?)|discord-bring\.json|.*\.db\.restoring|.*\.db(-(wal|shm|journal))?\.failed(-.*)?|.*\.log|.*\.pid|.*\.start\.json|.*\.tmp)$/
// The same in a Kimaki folder: its logs, and its lock files (they belong to a running process).
const KIMAKI_OWN = /^(.*\.log|.*\.pid|lock-port|lock-token)$/
const DATABASES = ['hub.db', 'twin.db']
// Which docks there are, without a word of what goes through them: what is sealed there would stay in every
// backup long after an undock, and the order of its changes, put back, would be an old one. A hub that is
// put back has the docks as `restored`, and compares lists with the other hub before it orders anything.
const DOCKS = 'docks.json'
// The hub's own Kimaki and the admin agent's.
const KIMAKI_DIRS = ['kimaki-data', 'admin-kimaki']
// What people stored: left out of a backup made without files, and with it what they sent the hub's Kimaki.
const STORED = ['attachments', 'media', 'apps']
const SENT = 'attachments'
const storedIn = (root: string) => [...STORED, ...KIMAKI_DIRS.map((dir) => path.join(dir, SENT))].filter((name) => fs.existsSync(path.join(root, name)))
/** The nights on this computer (night-copy.ts), in the hub's folder. */
export const NIGHTLY = path.join('backups', 'nightly')
// Of those, the folders whose files get their name only once they are whole and are never written
// again (attachments.ts keep and makePreview, app-releases.ts publish: written under another name,
// then renamed), so a backup can hold them as hard links. What is still being written in them is
// under these other names, and is no part of a backup. Pictures (media) are written in place when
// someone changes theirs, so they are copied: a link would change every earlier backup with them.
const LINKED = new Map<string, (parts: string[]) => boolean>([
  ['attachments', (parts) => parts[0] === '.incoming' || (parts.at(-2) === '.previews' && (parts.at(-1)!.endsWith('.tmp.webp') || parts.at(-1)!.startsWith('playable.')))],
  ['apps', (parts) => parts[0]!.startsWith('.publish-')],
])

export type Manifest = {
  format: 1
  created: string
  host: string
  ca_fingerprint: string | null
  counts: { messages: number; channels: number; guilds: number; attachments: number; devices: number; bots: number; people: number; kimaki_sessions: number }
  files: number
  /** The stored files are not in it. */
  stored?: false
  /** Where it was made, so a restore elsewhere knows its folders (moved-paths.ts). */
  made_in?: MadeIn
  /** The Talk bot that `vocorum talk setup` made here, by its client id: a restore takes it away, as its key is in no backup. */
  talk_bot?: string
}

async function counts(root: string): Promise<Manifest['counts']> {
  const { openSqlite } = await import('./sqlite.ts')
  const one = async (file: string, sql: string) => {
    if (!fs.existsSync(file)) return 0
    const db = openSqlite(`file:${file}`)
    try {
      return Number((await db.execute(sql)).rows[0]?.['n'] ?? 0)
    } catch {
      return 0
    } finally {
      db.close()
    }
  }
  const twin = path.join(root, 'twin.db')
  const hub = path.join(root, 'hub.db')
  return {
    messages: await one(twin, 'SELECT count(*) AS n FROM Message'),
    channels: await one(twin, 'SELECT count(*) AS n FROM Channel'),
    guilds: await one(twin, 'SELECT count(*) AS n FROM Guild'),
    attachments: await one(hub, 'SELECT count(*) AS n FROM attachments'),
    devices: await one(hub, 'SELECT count(*) AS n FROM devices WHERE revoked_at IS NULL'),
    bots: await one(hub, 'SELECT count(*) AS n FROM bots WHERE revoked_at IS NULL'),
    people: await one(twin, 'SELECT count(*) AS n FROM User WHERE bot = 0'),
    // Not with Kimaki's own libsql, whose close leaves the file open for a while: Windows then renames no backup.
    kimaki_sessions: await one(path.join(root, 'kimaki-data', 'kimaki.db'), 'SELECT count(*) AS n FROM thread_sessions'),
  }
}

function fingerprintOf(root: string) {
  const file = path.join(root, 'ca', 'ca.crt')
  return fs.existsSync(file) ? new crypto.X509Certificate(fs.readFileSync(file)).fingerprint256 : null
}

// A file into the copy: a hard link when it never changes and the copy is on the same disk; else
// a link to the earlier backup's copy when that one is the same (it is never written again); else
// a copy, with the file's time, so the next backup can tell it did not change.
function place(from: string, to: string, link: boolean, earlier: string | null = null) {
  if (link) {
    try {
      fs.linkSync(from, to)
      return
    } catch {
      // Another disk: a real copy.
    }
  }
  const source = fs.statSync(from)
  if (earlier) {
    const before = fs.statSync(earlier, { throwIfNoEntry: false })
    // A copy carries its file's time to the millisecond, rounded (a Date): compare both rounded.
    if (before?.isFile() && before.size === source.size && Math.round(before.mtimeMs) === Math.round(source.mtimeMs)) {
      try {
        fs.linkSync(earlier, to)
        return
      } catch {
        // Another disk, or too many links: a real copy.
      }
    }
  }
  fs.copyFileSync(from, to)
  fs.utimesSync(to, source.atime, source.mtime)
}

// A folder into the copy, with everything in it whatever it is called. link: which of its files
// may be hard links. unfinished: what is still being written in it and is left out. Both are asked
// with the path inside the folder, in parts.
function copyTree(from: string, to: string, { link = () => false, unfinished = () => false, earlier = null }: { link?: (parts: string[]) => boolean; unfinished?: (parts: string[]) => boolean; earlier?: string | null } = {}, parts: string[] = []): number {
  let files = 0
  fs.mkdirSync(to, { recursive: true, mode: 0o700 })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const here = [...parts, entry.name]
    if (unfinished(here)) continue
    const a = path.join(from, entry.name)
    const b = path.join(to, entry.name)
    if (entry.isDirectory()) files += copyTree(a, b, { link, unfinished, earlier: earlier && path.join(earlier, entry.name) }, here)
    else if (entry.isFile()) {
      place(a, b, link(here), earlier && path.join(earlier, entry.name))
      files++
    }
  }
  return files
}

// The first hundred bytes of a SQLite database and how long the file is, or null when the file is
// not one (by what it holds, not by its name).
function databaseHeader(file: string): { head: Buffer; size: number } | null {
  let fd: number
  try {
    fd = fs.openSync(file, 'r')
  } catch {
    return null
  }
  try {
    const head = Buffer.alloc(100)
    return fs.readSync(fd, head, 0, head.length, 0) === head.length && head.toString('latin1', 0, 16) === 'SQLite format 3\0' ? { head, size: fs.fstatSync(fd).size } : null
  } finally {
    fs.closeSync(fd)
  }
}

type Opened = { execute(statement: { sql: string; args: string[] }): Promise<unknown>; close(): void }

// One consistent copy of a database, made by SQLite itself from a single read of it while the
// program that owns it goes on writing: what was committed last is in it, also when that is still
// in the write-ahead log beside the file. A copy of the file alone misses that, and a copy of the
// file and its log, taken a moment apart, can be of two different states. A lock another
// connection holds for a moment is waited for.
export async function snapshot(open: (file: string) => Opened, from: string, to: string) {
  const db = open(from)
  try {
    await db.execute({ sql: 'PRAGMA busy_timeout = 20000', args: [] })
    await db.execute({ sql: 'VACUUM INTO ?', args: [to] })
  } finally {
    db.close()
  }
}

// SQLite's own word that a file is not a database it can read: not one at all, or damaged.
function unreadable(error: unknown) {
  const { rawCode, errcode } = error as { rawCode?: unknown; errcode?: unknown }
  const code = Number(rawCode ?? errcode) & 0xff
  return code === 11 || code === 26
}

// The folder a running program keeps its state in (the hub's, or a Kimaki's) into the copy: each
// database in it through SQLite, never its side files, its other files as they are, and `folder`
// for each folder in it. own: what in it is no part of a backup. A file that starts as a database
// but that SQLite cannot read (a damaged copy someone left there) is kept as the file it is; not
// so one of `needed`, without which there is nothing to back up.
async function copyState(from: string, to: string, open: (file: string) => Opened, own: RegExp, folder: (name: string, from: string, to: string) => number | Promise<number>, needed: string[] = [], link = false): Promise<number> {
  fs.mkdirSync(to, { recursive: true, mode: 0o700 })
  const entries = fs.readdirSync(from, { withFileTypes: true }).filter((entry) => !own.test(entry.name))
  const databases = entries.filter((entry) => entry.isFile() && databaseHeader(path.join(from, entry.name))).map((entry) => entry.name)
  const sides = new Set(databases.flatMap((name) => [`${name}-wal`, `${name}-shm`, `${name}-journal`]))
  let files = 0
  for (const entry of entries) {
    const a = path.join(from, entry.name)
    const b = path.join(to, entry.name)
    if (entry.isDirectory()) files += await folder(entry.name, a, b)
    else if (entry.isFile() && !sides.has(entry.name)) {
      const copied = databases.includes(entry.name) && (await snapshot(open, a, b).then(() => true, (error: unknown) => {
        if (needed.includes(entry.name) || !unreadable(error)) throw error
        fs.rmSync(b, { force: true })
        return false
      }))
      if (!copied && link) place(a, b, true)
      else if (!copied) fs.copyFileSync(a, b)
      files++
    }
  }
  return files
}

// A SQLite file that is all there: it starts as one and is as long as its own first page says
// (page size times page count). A copy that was cut short, or never written, is not.
export function wholeDatabase(file: string): boolean {
  const found = databaseHeader(file)
  if (!found) return false
  const pageSize = found.head.readUInt16BE(16) === 1 ? 65536 : found.head.readUInt16BE(16)
  // The page count is only meant when these two numbers agree (SQLite's rule: something older
  // than 3.7 wrote the file last otherwise). Then whole pages are all that can be asked.
  const counted = found.head.readUInt32BE(24) === found.head.readUInt32BE(92) ? found.head.readUInt32BE(28) : 0
  return counted ? found.size === pageSize * counted : found.size > 0 && found.size % pageSize === 0
}

// The manifest of a backup that is whole, or null: the manifest is written last, so a folder
// without one was interrupted, and each database must be as long as it says itself (a copy of the
// folder that stopped half-way has a manifest too).
export function readManifest(dir: string): Manifest | null {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Manifest | null
    return manifest?.format === 1 && DATABASES.every((name) => wholeDatabase(path.join(dir, name))) ? manifest : null
  } catch {
    return null
  }
}

// The name a backup is written under until it is whole.
export const PARTIAL = '.partial'

export async function backup(paths: HubPaths, to: string, { files = true } = {}) {
  const started = performance.now()
  const dir = path.resolve(to)
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} is not empty. Give a new folder.`)
  if (path.resolve(dir).startsWith(path.resolve(paths.root) + path.sep) && !path.resolve(dir).startsWith(path.join(path.resolve(paths.root), 'backups') + path.sep)) throw new Error('Put the backup outside the hub folder, or in its backups folder.')
  // A backup has its name only once it is whole: it is written beside that name and renamed at the
  // end, so what a power cut or a full disk leaves is never taken for one. (An empty folder that is
  // already there, a drive's own say, is filled in place: without its manifest it is no backup either.)
  const inPlace = fs.existsSync(dir)
  const work = inPlace ? dir : `${dir}${PARTIAL}`
  if (!inPlace) fs.rmSync(work, { recursive: true, force: true })
  try {
    const manifest = await fill(paths, work, { files, earlier: earlierBackup(dir) })
    if (!inPlace) {
      await flushTree(work)
      fs.renameSync(work, dir)
      flushNames(path.dirname(dir))
    }
    return { dir, manifest, seconds: (performance.now() - started) / 1000 }
  } catch (error) {
    if (!inPlace) fs.rmSync(work, { recursive: true, force: true })
    else for (const entry of fs.readdirSync(dir)) fs.rmSync(path.join(dir, entry), { recursive: true, force: true })
    throw error
  }
}

// Writes the backup into `dir`, the manifest last.
// The newest whole backup in the same folder as `dir`, other than it: what this one can share files with.
function earlierBackup(dir: string): string | null {
  const shelf = path.dirname(dir)
  let newest: { dir: string; created: string } | null = null
  // A new folder: nothing beside it yet.
  const entries = fs.existsSync(shelf) ? fs.readdirSync(shelf, { withFileTypes: true }) : []
  for (const entry of entries) {
    const other = path.join(shelf, entry.name)
    if (!entry.isDirectory() || other === dir || entry.name.endsWith(PARTIAL)) continue
    const manifest = readManifest(other)
    if (manifest && (!newest || manifest.created > newest.created)) newest = { dir: other, created: manifest.created }
  }
  return newest?.dir ?? null
}

// link: everything but the databases is a link to the hub's own file, for a tree that is read at once and gone again.
async function fill(paths: HubPaths, dir: string, { files, earlier = null, link = false }: { files: boolean; earlier?: string | null; link?: boolean }): Promise<Manifest> {
  const before = (to: string) => (earlier ? path.join(earlier, path.relative(dir, to)) : null)
  // Opening a database that is not there would make an empty one, here and in the copy.
  for (const name of DATABASES) if (!databaseHeader(path.join(paths.root, name))) throw new Error(`${path.join(paths.root, name)} is missing or is not a database: there is no whole hub here to back up.`)
  // What is known of it goes along; what cannot be read keeps nothing from its backup.
  await noteOrigins(paths).catch((error: Error) => console.error(`[projects] ${error.message}`))
  const { openSqlite } = await import('./sqlite.ts')
  const { createClient } = await import('@libsql/client')
  const count = await copyState(paths.root, dir, openSqlite, OWN, (name, from, to) => {
    const unfinished = LINKED.get(name)
    if (STORED.includes(name)) return files ? copyTree(from, to, { ...(unfinished && { link: () => true, unfinished }), earlier: before(to) }) : 0
    // Kimaki has its databases open, and writes its other files in place (also the files people
    // sent it, which it saves again under the same name): none is linked to the hub's own; one the
    // same as in the earlier backup is that backup's file.
    if (KIMAKI_DIRS.includes(name)) return copyState(from, to, (file) => createClient({ url: `file:${file}` }), KIMAKI_OWN, (inner, a, b) => (inner === SENT && !files ? 0 : copyTree(a, b, { link: () => link, earlier: before(b) })), [], link)
    return copyTree(from, to, { link: () => link, earlier: before(to) })
  }, DATABASES, link)
  await withoutCodes(dir)
  if (databaseHeader(path.join(paths.root, 'dock.db'))) {
    // A mailbox that cannot be read, whatever the reason, stops the docks, never the hub, and so no backup of it either.
    const rows = await withDocks(paths.root, (store) => store.backupRows()).catch((error: unknown) => {
      console.warn(`vocorum: dock.db cannot be read (${String((error as Error).message)}). This backup is without the docks.`)
      return []
    })
    if (rows.length) fs.writeFileSync(path.join(dir, DOCKS), `${JSON.stringify(rows)}\n`)
  }
  const talkBot = await ownTalkBot(paths)
  const manifest: Manifest = { format: 1, created: new Date().toISOString(), host: os.hostname(), ca_fingerprint: fingerprintOf(paths.root), counts: await counts(dir), files: count, ...(!files && { stored: false as const }), made_in: { root: path.resolve(paths.root), home: os.homedir() }, ...(talkBot && { talk_bot: talkBot }) }
  protect(dir)
  writeManifest(dir, manifest)
  return manifest
}
const writeManifest = (dir: string, manifest: Manifest) => fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`, { mode: 0o600 })

/** The hub as a backup without stored files, for restic to read (night-copy.ts): next to nothing is copied but the
 *  databases, and those without the search index, which a hub makes again where it is missing (search.ts). */
export async function night(paths: HubPaths, dir: string): Promise<Manifest> {
  const manifest = await fill(paths, dir, { files: false, link: true })
  const { INDEX_TABLES } = await import('./search.ts')
  const { openSqlite } = await import('./sqlite.ts')
  const db = openSqlite(`file:${path.join(dir, 'hub.db')}`)
  try {
    // Written over with zeros, which take no room in the store.
    await db.execute('PRAGMA secure_delete = ON')
    for (const table of INDEX_TABLES) await db.execute(`DROP TABLE IF EXISTS ${table}`)
  } finally {
    db.close()
  }
  return manifest
}

/** The stored files into that same tree, but for the apps' installers. */
export function addStored(paths: HubPaths, dir: string) {
  const { stored: _, ...manifest } = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Manifest
  for (const name of storedIn(paths.root)) if (name !== 'apps') manifest.files += linkStored(name, paths.root, dir)
  writeManifest(dir, manifest)
}
const linkStored = (name: string, from: string, to: string, link = true) => copyTree(path.join(from, name), path.join(to, name), { link: () => link, unfinished: LINKED.get(name) })

async function ownTalkBot(paths: HubPaths): Promise<string | null> {
  const { talkPaths } = await import('./talk-setup.ts')
  const { readEnv } = await import('./platform.ts')
  return readEnv(talkPaths(paths).env)['TALK_BOT_TOKEN']?.split(':')[0] || null
}

// The one place a hub keeps a code as it is typed: an invite an agent asked for, until the friend is in (requests.ts).
// Whoever reads the copy must not come in by it.
async function withoutCodes(dir: string) {
  const { openSqlite } = await import('./sqlite.ts')
  const db = openSqlite(`file:${path.join(dir, 'hub.db')}`)
  try {
    const { rows } = await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'change_requests'").catch(() => ({ rows: [] }))
    if (!rows.length) return
    await db.execute('PRAGMA secure_delete = ON')
    await db.execute("UPDATE change_requests SET result = json_set(result, '$.code', NULL, '$.ways', NULL, '$.link', NULL, '$.pairing', 'expired') WHERE json_valid(result) AND json_extract(result, '$.code') IS NOT NULL")
  } finally {
    db.close()
  }
}

// A code that was open when the backup was made, for a person, a device or a computer (add-computer.ts), opens nothing here, and a shell
// that ran then (terminal.ts) is not taken back.
async function voidLines(root: string) {
  const { openSqlite } = await import('./sqlite.ts')
  const db = openSqlite(`file:${path.join(root, 'hub.db')}`)
  try {
    // One that cannot be read is said by the counts.
    const { rows } = await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('computer_lines', 'terminal_open', 'pairings')").catch(() => ({ rows: [] }))
    const has = (table: string) => rows.some((r) => r['name'] === table)
    if (has('terminal_open')) await db.execute('UPDATE terminal_open SET keep = NULL')
    if (has('pairings')) await db.execute('UPDATE pairings SET expires_at = 0 WHERE used_at IS NULL')
    if (has('computer_lines')) await db.execute({ sql: 'UPDATE computer_lines SET ended_at = ? WHERE used_at IS NULL AND ended_at IS NULL', args: [Date.now()] })
  } finally {
    db.close()
  }
}

async function revokeTalkBot(root: string, clientId: string) {
  const { openSqlite } = await import('./sqlite.ts')
  const db = openSqlite(`file:${path.join(root, 'hub.db')}`)
  try {
    await db.execute({ sql: 'UPDATE bots SET revoked_at = ? WHERE client_id = ? AND revoked_at IS NULL', args: [Date.now(), clientId] })
  } finally {
    db.close()
  }
}

async function withDocks<T>(root: string, use: (store: DockStore) => Promise<T>): Promise<T> {
  const { DockStore } = await import('./dock.ts')
  const store = await DockStore.open(path.join(root, 'dock.db'))
  try {
    return await use(store)
  } finally {
    store.close()
  }
}

// Owner only: the folder and everything in it. A program or script stays one (the agent's own copy of
// Kimaki and OpenCode, what is in its projects).
function protect(dir: string) {
  if (process.platform === 'win32') return
  const walk = (p: string) => {
    const stat = fs.lstatSync(p)
    if (stat.isDirectory()) {
      fs.chmodSync(p, 0o700)
      for (const entry of fs.readdirSync(p)) walk(path.join(p, entry))
    } else if (stat.isFile() && stat.nlink === 1) fs.chmodSync(p, stat.mode & 0o100 ? 0o700 : 0o600)
  }
  walk(dir)
}

// Whether a hub answers on this hub's own port. Its databases are never replaced, nor copied as
// "the hub when it stopped", beside a hub that still writes. Asked after the folder's owner
// (folder-owner.ts), which a hub is from the start of its start: this finds a hub of a version
// from before that.
export async function hubAnswers(paths: HubPaths): Promise<boolean> {
  const { loadConfig } = await import('./config.ts')
  const config = loadConfig(paths)
  return config ? fetch(`http://127.0.0.1:${config.port}/`, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false) : false
}

// Restores a backup into this machine's hub folder. The folder must be empty, or --replace
// moves what is there aside first. The hub must not be running.
/** A hub that is put back has no pass, and no key of one is left lying beside it (passes.ts). */
export function dropPasses(root: string) {
  for (const side of ['', '-wal', '-shm', '-journal']) fs.rmSync(path.join(root, `passes.db${side}`), { force: true })
}

/** The folder's full path; an error where it is no backup. */
export function isBackup(dir: string): string {
  const source = path.resolve(dir)
  for (const required of ['config.json', 'hub.db', 'twin.db', 'admin-token', 'signing-key']) if (!fs.existsSync(path.join(source, required))) throw new Error(`${source} is not a Vocorum backup (no ${required}).`)
  return source
}

// Written by a restore, and where one failed: the agent that was stopped, or whose login came back, is started by the setup that follows (connect-machine.ts).
export const restoredFile = (paths: Pick<HubPaths, 'root'>) => path.join(paths.root, 'restored.json')
export const agentWaits = (paths: Pick<HubPaths, 'root'>) => fs.writeFileSync(restoredFile(paths), JSON.stringify({ at: new Date().toISOString() }))

function carry(from: string, to: string, name: string) {
  if (!fs.existsSync(path.join(from, name))) return
  fs.mkdirSync(path.dirname(path.join(to, name)), { recursive: true, mode: 0o700 })
  fs.renameSync(path.join(from, name), path.join(to, name))
}

const runsThere = (root: string, pid: number | null) => new Error(`A hub is running from ${root}${pid ? ` (pid ${pid})` : ''}. Add --replace: it is stopped, what it holds is moved aside, and the restored one is started.`)
const somethingIn = (root: string) => { if (fs.existsSync(root) && fs.readdirSync(root).some((name) => name !== OWNER_FILE)) throw new Error(`${root} is not empty. Restore into an empty folder (set VOCORUM_DIR), or pass --replace to move what is there aside first.`) }
/** Whether a restore without --replace could go on: asked before the key is, and before a night is laid out. */
export async function roomForOne(paths: HubPaths) {
  const root = path.resolve(paths.root)
  if (await hubAnswers(paths)) throw runsThere(root, null)
  somethingIn(root)
}

export async function restore(paths: HubPaths, dir: string, { replace = false } = {}) {
  const started = performance.now()
  let source = isBackup(dir)
  const manifest = readManifest(source)
  const root = path.resolve(paths.root)
  const { hubPaths, loadConfig } = await import('./config.ts')
  // The folder is the restore's until it is done (folder-owner.ts): a hub that is starting there,
  // its port still closed, keeps it, and one that would start there now waits for the restore.
  const hold = () => {
    const owner = claimFolder(paths, 'restore')
    if (owner) throw owner.what === 'hub' ? runsThere(root, owner.pid) : new Error(`Another restore is putting a hub into ${root} (pid ${owner.pid}).`)
  }
  if (await hubAnswers(paths)) throw runsThere(root, null)
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  hold()
  let movedAside: string | null = null
  let begun = false
  let files: number
  let withoutFiles = false
  let discordComes = false
  let now: Manifest['counts']
  const problems: string[] = []
  try {
    if (fs.readdirSync(root).some((name) => name !== OWNER_FILE)) {
      if (!replace) somethingIn(root)
      movedAside = `${root}.before-restore-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`
      const within = path.relative(fs.realpathSync(root), fs.realpathSync(source))
      fs.renameSync(root, movedAside)
      // A backup in the hub's own folder (where `vocorum backup` puts it) moved with it.
      if (!fs.existsSync(source)) source = path.join(movedAside, within)
      fs.rmSync(path.join(movedAside, OWNER_FILE), { force: true })
      fs.mkdirSync(root, { mode: 0o700 })
      hold()
    }
    // Everything the backup holds. The stored files as links when it is on this disk (no extra
    // space): the hub never writes into one. The rest as copies of its own.
    begun = true
    files = copyTree(source, root, { link: (parts) => LINKED.has(parts[0]!) })
    fs.rmSync(path.join(root, 'manifest.json'), { force: true })
    dropPasses(root)
    await movePaths(root, manifest?.made_in).catch((error: unknown) => {
      problems.push(`the folders of its projects still have the names of the old computer (${String((error as Error).message)})`)
    })
    const docks = path.join(root, DOCKS)
    if (fs.existsSync(docks)) {
      // The hub is back without them too: they are made again with the other person.
      await withDocks(root, (store) => store.restoreDocks(JSON.parse(fs.readFileSync(docks, 'utf8')) as Array<Record<string, unknown>>)).catch((error: unknown) => {
        problems.push(`the docks could not be put back, so they have to be made again (${String((error as Error).message)})`)
      })
      fs.rmSync(docks)
    }
    // The agent of this computer runs from there, and they are in no backup.
    if (movedAside) carry(movedAside, root, PROGRAMS)
    // An earlier night of the hub that was here: its nights go on, and the files that night is without are those of today:
    // links, but for those written in place, which the hub that was moved aside keeps as it had them.
    const same = movedAside !== null && loadConfig(hubPaths(movedAside))?.botUserId === loadConfig(paths)?.botUserId
    if (same) {
      carry(movedAside!, root, NIGHTLY)
      // As he has it today: a folder that was chosen after that night opens with this key alone.
      for (const name of ['backup.json', 'backup-key']) if (fs.existsSync(path.join(movedAside!, name))) fs.copyFileSync(path.join(movedAside!, name), path.join(root, name))
    }
    if (manifest?.stored === false && same) for (const name of storedIn(movedAside!)) files += linkStored(name, movedAside!, root, LINKED.has(name))
    else withoutFiles = manifest?.stored === false
    // What setup switched on here stays its own to take back.
    if (movedAside && fs.existsSync(path.join(movedAside, 'lingers'))) fs.copyFileSync(path.join(movedAside, 'lingers'), path.join(root, 'lingers'))
    // So does the way back to his own Kimaki on Discord, which this hub took over here.
    if (movedAside) for (const name of ['discord-side.json', 'discord-side.settings', 'discord-side.kept']) if (fs.existsSync(path.join(movedAside, name))) fs.cpSync(path.join(movedAside, name), path.join(root, name), { recursive: true })
    discordComes = movedAside !== null && !same && fs.existsSync(path.join(root, 'discord-side.json'))
    // Discord is read whole again: these databases may be older than what was read into the ones before.
    fs.rmSync(path.join(root, 'import', 'read-to.json'), { force: true })
    settle(paths, same ? { root: movedAside! } : null)
    await voidLines(root)
    now = await counts(root)
    // Without its key it would pass for one set up by hand, and Talk could not be turned on in the app.
    if (manifest?.talk_bot && !(await ownTalkBot(paths))) await revokeTalkBot(root, manifest.talk_bot).catch((error: unknown) => {
      problems.push(`the key of the Talk bot could not be taken back, so Talk cannot be turned on in the app (${String((error as Error).message)}). Run: vocorum talk setup --replace`)
    })
    agentWaits(paths)
    // Only now: had anything failed, the folder moved aside would be the hub's again, with its passes.
    if (movedAside) dropPasses(movedAside)
  } catch (error) {
    // Half a restore is no hub: what was here is put back as it was, and an empty folder is empty again.
    if (movedAside) {
      for (const own of [PROGRAMS, NIGHTLY]) if (!fs.existsSync(path.join(movedAside, own))) carry(root, movedAside, own)
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 })
      fs.renameSync(movedAside, root)
    } else if (begun) for (const name of fs.readdirSync(root)) if (name !== OWNER_FILE) fs.rmSync(path.join(root, name), { recursive: true, force: true, maxRetries: 10 })
    if (diskFull(error)) throw new Error(`${FULL}${movedAside ? ' The hub that was here is back as it was.' : ''}`, { cause: error })
    throw error
  } finally {
    releaseFolder(paths, 'restore')
  }
  protect(root)
  const fingerprint = fingerprintOf(root)
  if (!manifest) problems.push('the backup has no manifest, or a database in it is cut short: it was not finished, or a copy of it was not. Nothing could be checked against it')
  else {
    for (const [key, value] of Object.entries(manifest.counts)) if (now[key as keyof Manifest['counts']] !== value) problems.push(`${key}: ${now[key as keyof Manifest['counts']]} restored, ${value} in the backup`)
    if (manifest.ca_fingerprint !== fingerprint) problems.push('the CA differs from the backup\'s')
  }
  const config = loadConfig(paths)!
  return { root, from: source, manifest, counts: now, ca_fingerprint: fingerprint, problems, moved_aside: movedAside, discord_comes: discordComes, files, without_files: withoutFiles, address: config.privateListener?.address ?? null, names: config.privateListener?.names ?? [], seconds: (performance.now() - started) / 1000 }
}
