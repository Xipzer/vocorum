// The hub's own backup each night, with the real restic on a made-up hub: what is in it, what a second night costs, a
// drive that is away, a full disk, a job that is killed, and the way back.

import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { createClient } from '@libsql/client'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { addStored, restore, type Manifest } from '../src/backup.ts'
import { hubPaths, initHub } from '../src/config.ts'
import { stillRuns } from '../src/folder-owner.ts'
import { Hub } from '../src/hub.ts'
import { doctor } from '../src/doctor.ts'
import { asKey, choose, chooseFolder, clearUnpacked, due, keyFile, NightCopies, offerPlace, readChoice, readOffer, readState, sayThere, unpack, writeState } from '../src/night-copy.ts'
import { offerOf } from '../src/night-copy-types.ts'
import { fetchRestic, nightsOf, restic, storeIn, type Store } from '../src/restic.ts'
import { RESTIC } from './global-setup.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
/** A test's hub makes no backup unless it is asked to. */
const withBackup = async () => { const made = await startTestHub(); choose(made.paths, 'here'); return made }
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-night-'))
const at = (...parts: string[]) => path.join(work, ...parts)
const program = RESTIC
const ready = fs.existsSync(program)
/** A computer that has the program already, and nothing else of a hub. */
const computer = (root: string) => {
  fs.mkdirSync(path.join(root, 'restic'), { recursive: true })
  fs.copyFileSync(program, path.join(root, 'restic', path.basename(program)))
  return root
}
const unpacked = (beside: string) => fs.readdirSync(beside).filter((name) => name.startsWith('.vocorum-restore-'))
// Never in here, where the hub runs: a database that is opened and closed as a file takes every lock this process has on it,
// and the next one that closes it takes the hub's log for left over.
async function apart<T>(file: string, name: string, args: unknown[], first = ''): Promise<T> {
  const script = "const [first, file, name, args] = JSON.parse(process.argv[1]); if (first) await import('data:text/javascript,' + encodeURIComponent(first)); const { hubPaths } = await import(file + 'config.ts'); const said = await (await import(file + name[0]))[name[1]](hubPaths(args[0]), ...(name[1] === 'tonight' ? [new AbortController().signal] : args.slice(1))); process.stdout.write('\\n' + JSON.stringify(said ?? null))"
  const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', '-e', script, JSON.stringify([first, `${path.join(import.meta.dirname, '../src')}/`, [file, name], args])], { cwd: path.join(import.meta.dirname, '..') })
  return JSON.parse(stdout.split('\n').at(-1)!) as T
}
const go = (first?: string) => apart('night-copy.ts', 'tonight', [t.paths.root], first)
const night = (dir: string) => apart<Manifest>('backup.ts', 'night', [t.paths.root, dir])
const here = (): Store => ({ at: path.join(t.paths.root, 'backups/nightly'), key: null })
const there = (folder: string): Store => ({ at: storeIn(folder)!, key: keyFile(t.paths) })
const PICTURE = 'a picture of a cat'

beforeAll(async () => {
  if (!ready) return
  t = await withBackup()
  initHub(t.paths, { port: t.hub.port })
  owner = await pairedDevice(t.hub, 'phone')
  await owner.json('/client/secrets', { method: 'POST', json: { name: 'EXAMPLE_KEY', value: 'made-up value', machines: [] } })
  const general = (await t.hub.twin.prisma.channel.findFirst({ where: { guildId: t.config.guildId, type: 0 } }))!
  for (let i = 0; i < 30; i++) await t.hub.twin.prisma.message.create({ data: { id: String(1575100000000000100n + BigInt(i)), channelId: general.id, authorId: t.config.ownerUserId, content: `walnut ${i}` } })
  await t.hub.attachments.save({ id: '1575100000000000001', filename: 'cat.txt', contentType: 'text/plain', data: Buffer.from(PICTURE), uploadedBy: 'test', durationSecs: null, waveform: null })
  computer(t.paths.root)
  const kimaki = path.join(t.paths.root, 'kimaki-data')
  for (const dir of ['attachments/1', 'projects/site']) fs.mkdirSync(path.join(kimaki, dir), { recursive: true })
  fs.writeFileSync(path.join(kimaki, 'attachments/1/sent.png'), 'what was sent')
  fs.writeFileSync(path.join(kimaki, 'projects/site/notes.md'), 'what the agent wrote')
  const db = createClient({ url: `file:${path.join(kimaki, 'kimaki.db')}` })
  await db.execute('CREATE TABLE thread_sessions (thread_id TEXT PRIMARY KEY, session_id TEXT NOT NULL)')
  await db.execute("INSERT INTO thread_sessions VALUES ('1575100000000000200', 'ses_example')")
  db.close()
  fs.mkdirSync(path.join(t.paths.root, 'apps', '1.0.0'), { recursive: true })
  fs.writeFileSync(path.join(t.paths.root, 'apps', '1.0.0', 'installer'), 'an installer')
})
afterAll(async () => {
  await t?.cleanup()
  fs.rmSync(work, { recursive: true, force: true })
})

const cli = path.join(import.meta.dirname, '../bin/vocorum.js')
// As a hub calls itself: it runs behind that one, and has its line to the job without anything between them.
const JOB = [process.execPath, '--import', pathToFileURL(path.join(import.meta.dirname, '../node_modules/tsx/dist/loader.mjs')).href, path.join(import.meta.dirname, '../src/cli.ts')]
const inode = (...parts: string[]) => fs.statSync(path.join(...parts)).ino
async function hubOn<T>(root: string, use: (hub: Hub) => Promise<T>): Promise<T> {
  const hub = new Hub({ paths: hubPaths(root), config: initHub(hubPaths(root)), port: 0, webDir: path.join(t.paths.root, 'web') })
  await hub.start()
  try { return await use(hub) } finally { await hub.stop() }
}

test.skipIf(!ready)('what a night holds: the whole hub without stored files, linked and not copied, and the search index is made again after a restore', async () => {
  const dir = at('tree')
  const manifest = await night(dir)
  expect(manifest).toMatchObject({ stored: false, counts: { messages: 30, devices: 1 } })
  for (const gone of ['attachments', 'media', 'apps', 'kimaki-data/attachments', 'backup-state.json']) expect(fs.existsSync(path.join(dir, gone)), gone).toBe(false)
  for (const kept of ['admin-token', 'signing-key', 'vault-key', 'kimaki-data/projects/site/notes.md']) expect(inode(dir, kept), kept).toBe(inode(t.paths.root, kept))
  const db = new DatabaseSync(path.join(dir, 'hub.db'))
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'message_fts%' OR name = 'message_index'").all()).toEqual([])
  db.close()

  // On another computer: whole but for the files, and it says so.
  const elsewhere = at('elsewhere')
  const back = await restore(hubPaths(elsewhere), dir)
  expect(back).toMatchObject({ problems: [], without_files: true })
  await hubOn(elsewhere, async (hub) => {
    await hub.search.flush()
    expect((await hub.store.db.execute("SELECT count(*) AS n FROM message_fts WHERE message_fts MATCH 'walnut'")).rows[0]!['n']).toBe(30)
  })

  addStored(t.paths, dir)
  expect(fs.readFileSync(path.join(dir, 'attachments/1575100000000000001/cat.txt'), 'utf8')).toBe(PICTURE)
  expect(fs.existsSync(path.join(dir, 'kimaki-data/attachments/1/sent.png'))).toBe(true)
  expect(fs.existsSync(path.join(dir, 'apps'))).toBe(false)
  expect((await restore(hubPaths(at('whole')), dir)).without_files).toBe(false)

  // One list says what a hub is: whatever `vocorum backup` takes is in a night too, but for the apps' installers.
  await apart('backup.ts', 'backup', [t.paths.root, at('full')])
  const names = (root: string) => fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(root, path.join(e.parentPath, e.name))).sort()
  expect(names(dir)).toEqual(names(at('full')).filter((name) => !name.startsWith(`apps${path.sep}`)))
})

test.skipIf(!ready)('put back over the hub it is of, a night without stored files keeps the ones that are there, and the nights go on; over another hub neither comes along', async () => {
  const dir = at('again')
  await night(dir)
  const root = at('same')
  await restore(hubPaths(root), dir)
  initHub(hubPaths(root), { port: 1 })
  for (const [file, text] of [['attachments/9/new.txt', 'newer than the night'], ['kimaki-data/attachments/2/sent.png', 'sent later'], ['media/avatars/sam.png', 'a face'], ['backups/nightly/config', 'a store']] as const) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  const back = await restore(hubPaths(root), dir, { replace: true })
  expect(back.without_files).toBe(false)
  expect(fs.readFileSync(path.join(root, 'attachments/9/new.txt'), 'utf8')).toBe('newer than the night')
  expect(fs.existsSync(path.join(root, 'kimaki-data/attachments/2/sent.png'))).toBe(true)
  expect(fs.existsSync(path.join(root, 'backups/nightly/config'))).toBe(true)
  // What is never written again is one file for both; what is written in place is not, or the hub that was here would change with it.
  expect(inode(root, 'attachments/9/new.txt')).toBe(inode(back.moved_aside!, 'attachments/9/new.txt'))
  for (const file of ['media/avatars/sam.png', 'kimaki-data/attachments/2/sent.png']) {
    fs.writeFileSync(path.join(root, file), 'changed')
    expect(fs.readFileSync(path.join(back.moved_aside!, file), 'utf8'), file).not.toBe('changed')
  }

  const other = at('other')
  initHub(hubPaths(other), { port: 1 })
  fs.mkdirSync(path.join(other, 'attachments/7'), { recursive: true })
  fs.writeFileSync(path.join(other, 'attachments/7/not-ours.txt'), 'of another hub')
  expect((await restore(hubPaths(other), dir, { replace: true })).without_files).toBe(true)
  expect(fs.existsSync(path.join(other, 'attachments/7'))).toBe(false)
})

test.skipIf(!ready)('a night on this computer, and a second one that reads and writes next to nothing again', async () => {
  // Something of a size that would be seen.
  fs.writeFileSync(path.join(t.paths.root, 'kimaki-data/projects/site/big.bin'), crypto.randomBytes(8_000_000))
  await go()
  const first = readState(t.paths)
  expect(first).toMatchObject({ here: { at: expect.any(Number), bytes: expect.any(Number), tidied: expect.any(Number), part: 1 } })
  expect(first.here!.why ?? first.run ?? first.failing ?? first.there).toBeUndefined()
  expect(first.here!.bytes).toBeGreaterThan(8_000_000)
  expect(fs.readdirSync(path.join(t.paths.root, 'backups'))).toEqual(['nightly'])
  await go()
  const [second] = JSON.parse(await restic(program, here(), ['snapshots', 'latest', '--json'])) as Array<{ summary: { files_unmodified: number; files_changed: number; data_added_packed: number } }>
  expect(second!.summary.data_added_packed).toBeLessThan(300_000)
  expect(readState(t.paths).here!.bytes! - first.here!.bytes!).toBeLessThan(300_000)
  // The big one was not even opened: only the databases, the manifest and what tells one run from the next.
  expect(second!.summary.files_changed).toBeLessThan(8)
}, 60_000)

test.skipIf(!ready)('seven nights and four weeks are kept', async () => {
  const small = at('small')
  fs.mkdirSync(small)
  fs.writeFileSync(path.join(small, 'x'), 'x')
  for (const days of [1, 2, 3, 4, 5, 6, 7, 8, 9, 16, 23, 30, 60, 90]) {
    const when = new Date(Date.now() - days * 86_400_000)
    const two = (n: number) => String(n).padStart(2, '0')
    await restic(program, here(), ['backup', '.', '--host', 'vocorum', '--time', `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())} 03:30:00`], { cwd: small })
  }
  await go()
  const ages = (await nightsOf(program, here())).map((n) => Math.round((new Date().setHours(0, 0, 0, 0) - new Date(n.at).setHours(0, 0, 0, 0)) / 86_400_000))
  expect(ages.slice(0, 7)).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(ages.length).toBeLessThanOrEqual(11)
  expect(ages.at(-1)).toBeGreaterThanOrEqual(16)
  expect(ages.at(-1)).toBeLessThanOrEqual(30)
}, 60_000)

test.skipIf(!ready)('also in a folder of his: locked with a key, with the stored files; a drive that is away is made up for, and nothing is written where it was', async () => {
  const drive = at('drive')
  await expect(chooseFolder(t.paths, drive)).rejects.toThrow('There is no such folder')
  await expect(chooseFolder(t.paths, path.join(t.paths.root, 'media'))).rejects.toThrow(/no such folder|the hub’s own/)
  await expect(chooseFolder(t.paths, t.paths.root)).rejects.toThrow('the hub’s own')
  fs.mkdirSync(drive)
  fs.writeFileSync(path.join(drive, 'holiday.jpg'), 'his own')
  const key = await chooseFolder(t.paths, drive)
  expect(key).toMatch(/^([0-9A-HJKMNP-TV-Z]{5}-){5}[0-9A-HJKMNP-TV-Z]{5}$/)
  expect(asKey(` ${key.toLowerCase().replaceAll('-', ' ')}\n`)).toBe(key)
  if (process.platform !== 'win32') expect(fs.statSync(keyFile(t.paths)).mode & 0o777).toBe(0o600)
  expect(fs.readdirSync(drive).sort()).toEqual(['Vocorum backup', 'holiday.jpg'])
  await go()
  expect(readState(t.paths)).toMatchObject({ there: { folder: drive, at: expect.any(Number) } })
  const listed = await restic(program, there(drive), ['ls', 'latest'])
  expect(listed).toContain('/attachments/1575100000000000001/cat.txt')
  expect(listed).toContain('/kimaki-data/attachments/1/sent.png')
  expect(listed).not.toContain('/apps')
  expect(await restic(program, here(), ['ls', 'latest'])).not.toContain('cat.txt')
  await expect(restic(program, { at: there(drive).at, key: null }, ['snapshots'])).rejects.toMatchObject({ why: 'key' })

  // Unplugged: what is left is the empty place it was at.
  fs.renameSync(drive, at('unplugged'))
  fs.mkdirSync(drive)
  const before = readState(t.paths)
  await go()
  const away = readState(t.paths)
  expect(away.there).toMatchObject({ why: 'away', at: before.there!.at })
  expect(away.here!.at).toBeGreaterThan(before.here!.at!)
  expect(away.failing).toBeUndefined()
  // Each place for itself: counted from the last one there, or from the day it was chosen.
  const days = async (at: number | undefined, since: number, there = away.there!) => {
    const DAY = 86_400_000, now = Date.now()
    writeState(t.paths, { ...away, there: { ...there, at: at === undefined ? undefined : now - at * DAY } })
    fs.writeFileSync(path.join(t.paths.root, 'backup.json'), JSON.stringify({ folder: drive, since: now - since * DAY }))
    return (await new NightCopies(t.hub).view()).there!.days
  }
  expect(await days(13.9, 60)).toBeUndefined()
  expect(await days(16.5, 60)).toBe(16)
  expect(await days(undefined, 13)).toBeUndefined()
  expect(await days(undefined, 14)).toBe(14)
  expect(await days(40, 2)).toBeUndefined()
  // Not one that has not been tried since: the computer was off.
  expect(await days(40, 60, { folder: drive })).toBeUndefined()
  writeState(t.paths, away)
  expect(fs.readdirSync(drive)).toEqual([])
  // That he was told of the gap stays until one there has worked.
  writeState(t.paths, { ...away, there: { ...away.there!, said: true } })
  await go()
  expect(readState(t.paths).there).toMatchObject({ why: 'away', said: true })
  fs.rmdirSync(drive)
  fs.renameSync(at('unplugged'), drive)
  await go()
  expect(readState(t.paths).there!.why ?? readState(t.paths).there!.said).toBeUndefined()

  // The store of another hub is left as it is.
  const other = at('others-drive')
  fs.mkdirSync(other)
  fs.writeFileSync(at('other-key'), 'another')
  await restic(program, { at: path.join(other, 'Vocorum backup'), key: at('other-key') }, ['init'])
  await expect(chooseFolder(t.paths, other)).rejects.toThrow('a backup with another key')
}, 90_000)

test.skipIf(!ready)('a full disk and a store that cannot be read are said, and what worked before stays; one that works again ends it', async () => {
  const before = readState(t.paths)
  await go("import fs from 'node:fs'; const statfs = fs.statfsSync; fs.statfsSync = (dir) => ({ ...statfs(dir), bavail: 1000, bsize: 4096 })")
  const now = readState(t.paths)
  expect(now).toMatchObject({ here: { why: 'full', at: before.here!.at }, failing: expect.any(Number) })
  // What the hub's own disk kept from it is no fault of that folder.
  expect(now.there!.why).toBeUndefined()
  writeState(t.paths, { ...now, failing: 5, said: true })
  await go()
  expect(readState(t.paths).failing ?? readState(t.paths).said ?? readState(t.paths).here!.why).toBeUndefined()

  const [pack] = (fs.readdirSync(path.join(here().at, 'data'), { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)
  const whole = fs.readFileSync(pack!)
  fs.chmodSync(pack!, 0o600)
  fs.writeFileSync(pack!, crypto.randomBytes(whole.length))
  // Whichever tenth it is in.
  await expect(restic(program, here(), ['check', '--read-data'])).rejects.toMatchObject({ why: 'damaged' })
  fs.writeFileSync(pack!, whole)
}, 90_000)

test.skipIf(!ready || process.platform === 'win32')('killed in the middle it leaves no copy of the hub about, and the next one is whole', async () => {
  const script = path.join(import.meta.dirname, '../src/night-copy.ts')
  const child = spawn(process.execPath, ['--import', 'tsx', '-e', "const { tonight } = await import(process.argv[1]); await tonight({ root: process.argv[2] }, new AbortController().signal)", script, t.paths.root], { cwd: path.join(import.meta.dirname, '..'), stdio: 'inherit' })
  const tree = path.join(t.paths.root, 'backups/tonight.partial')
  await vi.waitFor(() => expect(fs.existsSync(path.join(tree, 'manifest.json'))).toBe(true), { timeout: 30_000, interval: 5 })
  child.kill('SIGKILL')
  await once(child, 'exit')
  expect(readState(t.paths).run?.pid).toBe(child.pid)
  await go()
  expect(readState(t.paths).run).toBeUndefined()
  expect(fs.existsSync(tree)).toBe(false)
  await restic(program, here(), ['check', '--read-data'])

  // The hub died: its line to the job is gone, and the job ends itself.
  const was = readState(t.paths)
  const running = spawn(JOB[0]!, [...JOB.slice(1), 'backup', '--job'], { env: { ...process.env, VOCORUM_DIR: t.paths.root }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  await vi.waitFor(() => expect(fs.existsSync(path.join(tree, 'manifest.json'))).toBe(true), { timeout: 30_000, interval: 5 })
  running.disconnect()
  await once(running, 'exit')
  expect(readState(t.paths)).toEqual(was)
  expect(fs.existsSync(tree)).toBe(false)
}, 90_000)

test('of another computer nothing is said that is of a drive, and its address is not in it', () => {
  for (const why of ['full', 'away', 'denied', 'key', 'damaged', 'other'] as const) {
    const said = sayThere(why, 'sftp:sam@attic:/backups')
    expect(said, why).not.toMatch(/drive|sftp|attic|“/i)
    expect(said).toMatch(/\.$/)
  }
  expect(sayThere('away', '/media/sam/attic')).toContain('Plug its drive in')
})

test('an offer can say a computer, who signs in there and a path, and nothing else, also where the file was written by hand', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'offer-')), paths = { root }
  try {
    for (const good of ['sftp:sam@attic:/backups/vocorum', 'sftp:attic:/', 'sftp:sam@203.0.113.7:/srv/my backups']) {
      expect(offerPlace(paths, good), good).toBe(true)
      expect(readOffer(paths)?.path).toBe(good)
    }
    expect(offerPlace(paths, ' sftp:attic:/x \n')).toBe(true)
    expect(readOffer(paths)?.path).toBe('sftp:attic:/x')
    fs.writeFileSync(path.join(root, 'backup-offer.json'), JSON.stringify({ folder: 'sftp:attic:/x ' }))
    expect(readOffer(paths)).toBe(null)
    for (const to of ['here', 'off'] as const) {
      offerPlace(paths, 'sftp:attic:/x')
      choose(paths, to)
      expect(readOffer(paths), to).toBe(null)
    }
    choose(paths, 'here')
    offerPlace(paths, 'sftp:sam@203.0.113.7:/srv/my backups')
    const last = readOffer(paths)
    expect(last).toEqual({ name: '203.0.113.7', path: 'sftp:sam@203.0.113.7:/srv/my backups' })
    for (const bad of ['/media/sam/drive', 'sftp:-oProxyCommand=x:/x', 'sftp:-x@attic:/x', 'sftp://attic/x', 'sftp:attic:x', 'sftp:attic:/x\nPress Use', 'sftp:Attic (yours):/x', 'sftp:\u0430ttic:/x', 'sftp:attic:/\u202eevil', `sftp:attic:/${'x'.repeat(400)}`]) {
      expect(offerPlace(paths, bad), bad).toBe(false)
      expect(readOffer(paths), bad).toEqual(last)
      fs.writeFileSync(path.join(root, 'backup-offer.json'), JSON.stringify({ folder: bad, name: 'Attic' }))
      expect(readOffer(paths), bad).toBe(null)
      offerPlace(paths, last!.path)
    }
    expect(readChoice(paths)).toEqual({})
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
  // Only the hub's name for exactly that computer stands for it.
  const named = (machine: string) => (machine === 'attic' ? 'Attic PC' : machine)
  expect(offerOf('sftp:sam@attic:/backups', named)).toEqual({ place: 'Attic PC', address: 'sam@attic:/backups' })
  expect(offerOf('sftp:sam@attic.example.com:/backups', named)).toEqual({ place: 'attic.example.com', address: 'sam@attic.example.com:/backups' })
  expect(offerOf('/media/sam/attic', named)).toBe(null)
})

test('when one is owed: after half past three, for a night the computer was off, for a folder just chosen, and hours after a failure', () => {
  const at = (day: number, hour: number, minute = 0) => new Date(2030, 0, day, hour, minute)
  const went = (when: Date, more = {}) => ({ tried: +when, here: { at: +when }, ...more })
  expect(due({}, {}, at(5, 12))).toBe(true)
  expect(due({ off: true }, {}, at(5, 12))).toBe(false)
  expect(due({}, went(at(4, 3, 31)), at(5, 3, 29))).toBe(false)
  expect(due({}, went(at(4, 3, 31)), at(5, 3, 31))).toBe(true)
  expect(due({}, went(at(2, 4)), at(5, 1))).toBe(true)
  expect(due({ folder: '/drive' }, went(at(5, 4)), at(5, 5))).toBe(true)
  const away = went(at(5, 4), { there: { folder: '/drive', why: 'away' } })
  expect(due({ folder: '/drive' }, away, at(5, 23))).toBe(false)
  expect(due({ folder: '/drive' }, away, at(6, 4))).toBe(true)
  const failed = went(at(5, 4), { here: { why: 'full' } })
  expect(due({}, failed, at(5, 6))).toBe(false)
  expect(due({}, failed, at(5, 7, 1))).toBe(true)
})

test.skipIf(!ready)('the way back: a wrong key opens nothing, the right one brings a hub its owner is signed in to and whose secrets open, and nothing is left beside it', async () => {
  const drive = at('drive')
  const key = fs.readFileSync(keyFile(t.paths), 'utf8').trim()
  const root = computer(at('new-computer/hub'))
  const empty = () => unpacked(at('new-computer'))
  await expect(unpack({ root }, drive, { ask: async () => 'AAAAA-BBBBB' })).rejects.toThrow('That key does not open this backup.')
  await expect(unpack({ root }, drive, { night: '1999-01-01', ask: async () => key })).rejects.toThrow('There is no backup of 1999-01-01')
  expect(empty()).toEqual([])
  const night = await unpack({ root }, drive, { ask: async () => key.toLowerCase().replaceAll('-', '') })
  if (process.platform !== 'win32') expect(fs.statSync(path.dirname(night.dir)).mode & 0o777).toBe(0o700)
  const back = await restore(hubPaths(root), night.dir, { replace: true })
  night.gone()
  expect(empty()).toEqual([])
  expect(back).toMatchObject({ problems: [], without_files: false, counts: { messages: 30 } })
  expect(fs.readFileSync(path.join(root, 'attachments/1575100000000000001/cat.txt'), 'utf8')).toBe(PICTURE)
  expect(fs.readFileSync(path.join(root, 'kimaki-data/projects/site/notes.md'), 'utf8')).toBe('what the agent wrote')
  const sessions = new DatabaseSync(path.join(root, 'kimaki-data/kimaki.db'), { readOnly: true })
  expect(sessions.prepare('SELECT session_id FROM thread_sessions').all()).toMatchObject([{ session_id: 'ses_example' }])
  sessions.close()
  await hubOn(root, async (hub) => {
    const file = await fetch(`${hub.localUrl}/attachments/1575100000000000001/cat.txt`, { headers: { cookie: owner.cookie! } })
    expect([file.status, await file.text()]).toEqual([200, PICTURE])
    const device = new TestDevice(hub)
    device.cookie = owner.cookie
    expect((await device.json('/client/secrets')).secrets).toMatchObject([{ name: 'EXAMPLE_KEY' }])
    const vault = hub.vault as unknown as { row(owner: string, name: string): Promise<Record<string, unknown>>; open(owner: string, name: string, row: Record<string, unknown>): string }
    expect(vault.open(t.config.ownerUserId, 'EXAMPLE_KEY', await vault.row(t.config.ownerUserId, 'EXAMPLE_KEY'))).toBe('made-up value')
  })
}, 60_000)

test.skipIf(!ready || process.platform === 'win32')('what a restore that was killed leaves beside the hub, with its keys, goes at the next start and at the next restore; one that runs keeps its own', async () => {
  const beside = at('killed')
  const root = computer(path.join(beside, 'hub'))
  const left = () => unpacked(beside)
  const kill = async () => {
    const child = spawn(process.execPath, [cli, 'restore', path.join(t.paths.root, 'backups/nightly'), '--replace'], { env: { ...process.env, VOCORUM_DIR: root }, stdio: 'ignore', detached: true })
    // Its restic with it, as when the computer goes off.
    await vi.waitFor(() => expect(left().some((name) => fs.existsSync(path.join(beside, name, 'night')))).toBe(true), { timeout: 30_000, interval: 2 })
    clearUnpacked({ root })
    expect(left()).toHaveLength(1)
    const by = JSON.parse(fs.readFileSync(path.join(beside, left()[0]!, 'by'), 'utf8')) as Parameters<typeof stillRuns>[0]
    process.kill(-child.pid!, 'SIGKILL')
    await vi.waitFor(() => expect(stillRuns(by)).toBe(false), { timeout: 10_000 })
    expect(left()).toHaveLength(1)
  }
  await kill()
  await restore(hubPaths(root), at('full'), { replace: true })
  computer(root) // The one put back has not got the program, and would fetch it.
  await hubOn(root, async () => expect(left()).toEqual([]))
  await kill()
  const night = await unpack({ root }, path.join(t.paths.root, 'backups/nightly'), { ask: async () => '' })
  expect(left()).toEqual([path.basename(path.dirname(night.dir))])
  night.gone()
  expect(left()).toEqual([])
}, 60_000)

test.skipIf(!ready || process.platform === 'win32')('ended with the hub at one moment and another, restic with it: the store stays good, the hub keeps its log, and the next night is whole', async () => {
  const own = await withBackup()
  try {
    initHub(own.paths, { port: own.hub.port })
    const store: Store = { at: path.join(computer(own.paths.root), 'backups/nightly'), key: null }
    const files = () => ['hub.db', 'hub.db-wal', 'twin.db', 'twin.db-wal'].map((name) => inode(own.paths.root, name))
    const job = async () => { const copies = new NightCopies(own.hub, JOB); await copies.run(); return copies }
    const whole = async () => { const copies = await job(); await vi.waitFor(async () => expect((await copies.view()).running).toBe(false), { timeout: 60_000, interval: 50 }) }
    const before = files()
    await whole()
    const locks = () => fs.readdirSync(path.join(store.at, 'locks'))
    for (const later of [null, 0, 60, 200, 500]) {
      fs.writeFileSync(path.join(own.paths.root, 'big.bin'), crypto.randomBytes(40_000_000))
      writeState(own.paths, { ...readState(own.paths), here: { ...readState(own.paths).here, tidied: 0 } })
      const left = locks(), copies = await job()
      await vi.waitFor(() => expect(later === null ? readState(own.paths).run : locks().find((lock) => !left.includes(lock))).toBeDefined(), { timeout: 30_000, interval: 5 })
      await new Promise((resolve) => setTimeout(resolve, later ?? 0))
      await copies.stop()
      await vi.waitFor(() => expect(stillRuns(readState(own.paths).run ?? { pid: 0 })).toBe(false))
      await restic(program, store, ['check', '--read-data', '--no-lock'])
      await own.hub.store.db.execute('PRAGMA user_version')
    }
    const next = new NightCopies(own.hub, JOB)
    next.start()
    await vi.waitFor(() => expect(fs.existsSync(path.join(own.paths.root, 'backups/tonight.partial'))).toBe(false))
    await next.stop()
    await whole()
    const { here, run } = readState(own.paths)
    expect(here!.why ?? run).toBeUndefined()
    await restic(program, store, ['check', '--read-data'])
    expect(files()).toEqual(before)
  } finally { await own.cleanup() }
}, 200_000)

test.skipIf(!ready || process.platform === 'win32' || process.getuid?.() === 0)('the hub starts, and is put back, where the folder it is in may not be listed', async () => {
  const beside = at('unlisted'), root = computer(path.join(beside, 'hub'))
  await restore(hubPaths(root), at('full'), { replace: true })
  computer(root) // The one put back has not got the program, and would fetch it.
  fs.chmodSync(beside, 0o311)
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await hubOn(root, async (hub) => { await fetch(hub.localUrl) })
    expect(said.mock.calls.flat().join(' ')).toContain('EACCES')
    const night = await unpack({ root }, path.join(t.paths.root, 'backups/nightly'), { ask: async () => '' })
    expect(fs.existsSync(path.join(night.dir, 'hub.db'))).toBe(true)
    night.gone()
  } finally {
    said.mockRestore()
    fs.chmodSync(beside, 0o700)
  }
}, 60_000)

test.skipIf(!ready)('a job that dies where nothing can be written any more does not take the hub with it', async () => {
  const root = at('unwritable'), state = path.join(root, 'backup-state.json')
  // In the way of what it writes.
  fs.mkdirSync(path.join(state, 'x'), { recursive: true })
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const copies = new NightCopies({ options: { paths: { root } } } as unknown as Hub, [process.execPath, '-e', 'process.exit(1)', '--'])
    await copies.run()
    await vi.waitFor(async () => expect((await copies.view()).running).toBe(false), { timeout: 30_000 })
    expect(said.mock.calls.flat().join(' ')).toContain('[backup]')
  } finally { said.mockRestore() }
}, 60_000)

test.skipIf(process.platform === 'win32')('a drive that does not answer holds nothing up: the places are asked one after the other, and an answer waits for none', async () => {
  const home = at('home')
  for (const name of ['Dropbox', 'OneDrive', 'Google Drive']) fs.mkdirSync(path.join(home, name), { recursive: true })
  const homedir = vi.spyOn(os, 'homedir').mockReturnValue(home)
  const stat = fs.promises.stat
  let free = () => {}
  const stuck = new Promise<void>((resolve) => { free = resolve })
  let now = 0, most = 0
  const asked: string[] = []
  const slow = vi.spyOn(fs.promises, 'stat').mockImplementation((async (file: string) => {
    asked.push(path.basename(file))
    most = Math.max(most, ++now)
    try {
      if (path.basename(file) === 'OneDrive') await stuck
      return await stat(file)
    } finally { now-- }
  }) as never)
  try {
    const copies = new NightCopies({ options: { paths: { root: at('places') } } } as unknown as Hub)
    copies.findPlaces()
    copies.findPlaces()
    expect((await copies.view()).looking).toBe(true)
    await vi.waitFor(async () => expect((await copies.view()).found.map((f) => f.name)).toEqual(['Dropbox']))
    await vi.waitFor(() => expect(asked.at(-1)).toBe('OneDrive'))
    // Chosen by hand meanwhile: it is not asked beside the one that hangs, and he is told.
    await expect(chooseFolder(hubPaths(at('places')), path.join(home, 'Dropbox'))).rejects.toThrow('has not answered yet. Try again')
    expect(asked.at(-1)).toBe('OneDrive')
    free()
    await vi.waitFor(async () => expect((await copies.view()).looking).toBe(false), { timeout: 5000 })
    // Too late to be offered; the others are.
    expect((await copies.view()).found.map((f) => f.name)).toEqual(['Dropbox', 'Google Drive'])
    expect(most).toBe(1)
  } finally {
    free()
    slow.mockRestore()
    homedir.mockRestore()
  }
}, 30_000)

test.skipIf(process.platform === 'win32')('a stop of the hub ends the job and what it runs at once, also one that hears nothing', async () => {
  fs.mkdirSync(at('deaf'), { recursive: true })
  const pids = at('deaf', 'pids')
  const deaf = "const c = require('node:child_process').spawn('sleep', ['60']); for (const e of ['disconnect', 'SIGTERM', 'SIGINT']) process.on(e, () => {}); require('node:fs').writeFileSync(process.argv[1], process.pid + ' ' + c.pid); setInterval(() => {}, 1000)"
  const copies = new NightCopies({ options: { paths: { root: at('deaf') } } } as unknown as Hub, [process.execPath, '-e', deaf, pids])
  await copies.run()
  await vi.waitFor(() => expect(fs.readFileSync(pids, 'utf8')).toMatch(/^\d+ \d+$/), { timeout: 30_000 })
  const began = performance.now()
  await copies.stop()
  expect(performance.now() - began).toBeLessThan(3000)
  const lives = (pid: string) => { try { return !/^\S+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')) } catch { return false } }
  await vi.waitFor(() => expect(fs.readFileSync(pids, 'utf8').split(' ').filter(lives)).toEqual([]))
}, 60_000)

test('a chosen place without a backup for 14 days is told once, to the owner alone: again only after one there worked and they stopped', async () => {
  const own = await withBackup(), DAY = 86_400_000
  try {
    const told = vi.spyOn(own.hub.notifications, 'tellOwner').mockResolvedValue({ sent: 1, failed: 0 })
    const choice = (more: object) => fs.writeFileSync(path.join(own.paths.root, 'backup.json'), JSON.stringify(more))
    const place = 'sftp:sam@attic:/backups'
    // A night that ended with this. A new one of the class each time: the hub was started again in between.
    const night = async (there: { at?: number; why?: string }, folder = place) => {
      const { there: was } = readState(own.paths)
      const { at: _, why: __, ...kept } = was ?? {}
      writeState(own.paths, { tried: Date.now(), here: { at: Date.now() }, there: { ...(there.why && was?.folder === folder && kept), folder, ...there } } as never)
      told.mockClear()
      await (new NightCopies(own.hub) as unknown as { warn(): Promise<void> }).warn()
      return told.mock.calls.map(([notice]) => notice.title)
    }
    const ago = (days: number) => Date.now() - days * DAY
    choice({ folder: place, since: ago(60) })
    expect(await night({ at: ago(13), why: 'away' })).toEqual([])
    // Nobody heard it: he is told the next night.
    told.mockResolvedValueOnce({ sent: 0, failed: 0 })
    expect(await night({ at: ago(14), why: 'away' })).toEqual(['No backup on Attic for 14 days'])
    expect(await night({ at: ago(14.5), why: 'away' })).toEqual(['No backup on Attic for 14 days'])
    expect(told.mock.calls[0]![0]).toMatchObject({ body: sayThere('away', place), url: '/#/settings/backup' })
    expect(told.mock.calls[0]![1]()).toBe(true)
    expect(await night({ at: ago(15), why: 'away' })).toEqual([])
    expect(await night({ at: ago(30), why: 'full' })).toEqual([])
    // Worked, and stopped again.
    expect(await night({ at: Date.now() })).toEqual([])
    expect(await night({ at: ago(16), why: 'away' })).toEqual(['No backup on Attic for 16 days'])
    // Taken away, or another chosen lately.
    choice({})
    expect(await night({ at: ago(20), why: 'away' })).toEqual([])
    choice({ folder: '/media/sam/drive', name: 'drive', since: ago(3) })
    expect(await night({ why: 'away' }, '/media/sam/drive')).toEqual([])
    choice({ folder: '/media/sam/drive', name: 'drive', since: ago(14) })
    expect(await night({ why: 'away' }, '/media/sam/drive')).toEqual(['No backup on drive for 14 days'])
    // The hub ends, and with it the job of a computer that was off for weeks: that night has not had its chance.
    choice({ folder: place, since: ago(60) })
    writeState(own.paths, { there: { folder: place, at: ago(22), why: 'away' } } as never)
    told.mockClear()
    const copies = new NightCopies(own.hub, [process.execPath, '-e', 'setInterval(() => {}, 1000)', '--'])
    await copies.run()
    await copies.stop()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(told).not.toHaveBeenCalled()
  } finally { await own.cleanup() }
}, 60_000)

test('one notice that fails keeps no other back, and is said the next night', async () => {
  const own = await withBackup(), DAY = 86_400_000, folder = 'sftp:sam@attic:/backups'
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const told = vi.spyOn(own.hub.notifications, 'tellOwner').mockResolvedValue({ sent: 1, failed: 0 })
    const night = async () => {
      told.mockClear()
      await (new NightCopies(own.hub) as unknown as { warn(): Promise<void> }).warn()
      return told.mock.calls.map(([notice]) => notice.title)
    }
    fs.writeFileSync(path.join(own.paths.root, 'backup.json'), JSON.stringify({ folder, since: Date.now() - 60 * DAY }))
    const there = { folder, at: Date.now() - 14.5 * DAY, why: 'away' }
    writeState(own.paths, { failing: Date.now() - 4 * DAY, here: { why: 'full' }, there } as never)
    vi.spyOn(own.hub.sessions, 'machines').mockRejectedValueOnce(new Error('made up'))
    expect(await night()).toEqual(['No backup for three days'])
    expect(logged).toHaveBeenCalledWith('[backup]', 'made up')
    told.mockRejectedValueOnce(new Error('not sent'))
    expect(await night()).toEqual(['No backup on Attic for 14 days'])
    expect(logged).toHaveBeenCalledWith('[backup]', 'not sent')
    expect(await night()).toEqual(['No backup on Attic for 14 days'])
    expect(await night()).toEqual([])
  } finally { logged.mockRestore(); await own.cleanup() }
}, 60_000)

test.skipIf(process.platform === 'win32')('restic is fetched whole and as it should be, or not at all', async () => {
  const packed = execFileSync('bzip2', ['-c'], { input: '#!/bin/sh\necho made up\n' })
  const answers = { whole: (res: http.ServerResponse) => res.end(packed), other: (res: http.ServerResponse) => res.end(Buffer.alloc(packed.length)), cut: (res: http.ServerResponse) => { res.writeHead(200, { 'content-length': packed.length }); res.write(packed.subarray(0, 20), () => setTimeout(() => res.destroy(), 300)) } }
  let ranges: unknown[] = []
  let answer: keyof typeof answers = 'whole'
  const server = http.createServer((req, res) => {
    ranges.push(req.headers.range)
    if (answer === 'cut' && req.headers.range === 'bytes=20-') { res.writeHead(206); return res.end(packed.subarray(20)) }
    answers[answer](res)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const file = { name: 'restic_example.bz2', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/restic_example.bz2`, bytes: packed.length, sha256: crypto.createHash('sha256').update(packed).digest('hex') }
  try {
    const got = await fetchRestic(at('fetch-whole'), file)
    expect(execFileSync(got, { encoding: 'utf8' })).toBe('made up\n')
    expect(fs.readdirSync(at('fetch-whole'))).toEqual([path.basename(got)])
    await fetchRestic(at('fetch-whole'), file)
    expect(ranges).toHaveLength(1)

    answer = 'other'
    await expect(fetchRestic(at('fetch-other'), file)).rejects.toMatchObject({ why: 'offline' })
    expect(fs.readdirSync(at('fetch-other'))).toEqual([])

    // Goes on where it was cut.
    answer = 'cut'
    ranges = []
    expect(execFileSync(await fetchRestic(at('fetch-cut'), file), { encoding: 'utf8' })).toBe('made up\n')
    expect(ranges).toEqual([undefined, 'bytes=20-'])
  } finally {
    server.close()
    server.closeAllConnections()
  }
  await expect(fetchRestic(at('fetch-none'), file)).rejects.toMatchObject({ why: 'offline' })
  expect(fs.readdirSync(at('fetch-none'))).toEqual([])
}, 60_000)

const vocorum = (root: string, args: string[], input = '') => spawnSync(process.execPath, [cli, ...args], { env: { ...process.env, VOCORUM_DIR: root }, input, encoding: 'utf8' })

test.skipIf(!ready)('in the terminal: the key is asked for and never said again, restic alone opens it too, and an agent chooses no folder', async () => {
  const drive = at('drive')
  const key = fs.readFileSync(keyFile(t.paths), 'utf8').trim()
  // That it cannot go on is said before the key is asked for.
  const full = vocorum(computer(at('typed-full')), ['restore', drive], `${key}\n`)
  expect(full.status).toBe(1)
  expect(full.stderr).toContain('is not empty')
  expect(full.stderr).not.toContain('Its key')
  const wrong = vocorum(computer(at('typed')), ['restore', drive, '--replace'], 'nonsense\n')
  expect(wrong.status).toBe(1)
  expect(wrong.stderr).toContain('That key does not open this backup.')
  const said = vocorum(at('typed'), ['restore', drive, '--replace', '--json'], `${key}\n`)
  expect(said.stderr).toContain('Its key: ')
  expect(said.stdout + said.stderr).not.toContain(key)
  expect(said.status, said.stderr).toBe(0)
  expect(JSON.parse(said.stdout)).toMatchObject({ problems: [], without_files: false })
  expect(vocorum(computer(at('typed-here')), ['restore', path.join(t.paths.root, 'backups/nightly'), '--replace']).stdout).toContain('files people sent are not in this backup')

  const agent = vocorum(t.paths.root, ['backup', '--nightly', at('others-drive')])
  expect(agent.stderr).toContain('A folder is chosen by the owner')
  expect([agent.stderr.includes('offered'), readOffer(t.paths)]).toEqual([false, null])
  // Another computer is offered to him, the newest alone, and nothing is chosen by that.
  const before = readChoice(t.paths)
  for (const folder of ['/first', '/second']) {
    const offers = vocorum(t.paths.root, ['backup', '--nightly', `sftp:sam@attic:${folder}`])
    expect([offers.status, offers.stdout]).toEqual([1, ''])
    expect(offers.stderr).toContain('It is offered there now')
  }
  expect(readOffer(t.paths)).toEqual({ name: 'attic', path: 'sftp:sam@attic:/second' })
  expect(readChoice(t.paths)).toEqual(before)
  const how = vocorum(t.paths.root, ['backup', '--nightly'])
  expect(how.stdout).toContain(`and in ${drive}`)
  expect(how.stdout + how.stderr).not.toContain(key)

  // As the docs have it for a computer without Vocorum.
  execFileSync(program, ['-r', path.join(drive, 'Vocorum backup'), 'restore', 'latest', '--target', at('by-hand')], { env: { ...process.env, RESTIC_PASSWORD: key } })
  expect((await restore(hubPaths(at('by-hand-hub')), at('by-hand'))).problems).toEqual([])
}, 90_000)

test.skipIf(!ready)('in the app: the owner alone, the folder and the key only after his confirm; the hub makes one, tells him once after three days, and a stop ends it', async () => {
  const about = await owner.json('/client/backup')
  expect(about).toMatchObject({ choice: 'folder', folder: at('drive'), running: false, here: { at: expect.any(Number) } })
  expect(JSON.stringify(about)).not.toContain(fs.readFileSync(keyFile(t.paths), 'utf8').trim())
  expect((await owner.fetch('/client/secrets/backup-key/reveal', { method: 'POST', json: {} })).status).toBe(400)
  expect((await owner.fetch('/client/secrets/backup-key', { method: 'PUT', json: { folder: at('others-drive') } })).status).toBe(400)
  const confirm = async (action: string) => {
    const { challengeId, options } = await owner.json('/client/secrets/backup-key/confirm', { method: 'POST', json: { action } })
    return { challengeId, response: owner.authenticator.authenticate(options, owner.origin) }
  }
  expect(await owner.json('/client/secrets/backup-key/reveal', { method: 'POST', json: await confirm('reveal') })).toEqual({ value: fs.readFileSync(keyFile(t.paths), 'utf8').trim() })
  expect((await owner.fetch('/client/secrets/backup-key', { method: 'PUT', json: { ...(await confirm('reveal')), folder: at('drive') } })).status).toBe(400)
  const other = await owner.fetch('/client/secrets/backup-key', { method: 'PUT', json: { ...(await confirm('change')), folder: 'sftp:sam@example.com:/x' } })
  expect(await other.json()).toMatchObject({ error: expect.stringContaining('in the terminal') })
  // That he has it somewhere else he says himself; it holds for this key, whatever he chooses meanwhile, and for no other.
  expect(about.key_kept).toBe(false)
  const health = async () => (await doctor(t.paths)).filter((c) => c.id === 'backup-key').map((c) => c.status)
  expect(await health()).toEqual(['warn'])
  // Stepped back it takes no such word any more, so it does not ask for one.
  fs.writeFileSync(path.join(t.paths.root, 'moved.json'), JSON.stringify({ epoch: 2, to: { address: '127.0.0.3', port: 1 } }))
  expect(await health()).toEqual([])
  fs.rmSync(path.join(t.paths.root, 'moved.json'))
  expect(await owner.json('/client/secrets/backup-key/kept', { method: 'POST', json: {} })).toMatchObject({ choice: 'folder', folder: at('drive'), key_kept: true })
  expect(await health()).toEqual([])
  const chosen = readChoice(t.paths), itsKey = fs.readFileSync(keyFile(t.paths), 'utf8')
  choose(t.paths, 'here')
  expect((await owner.json('/client/backup')).key_kept).toBeUndefined()
  expect((await owner.fetch('/client/secrets/backup-key/kept', { method: 'POST', json: {} })).status).toBe(409)
  await chooseFolder(t.paths, at('drive'))
  expect((await owner.json('/client/backup')).key_kept).toBe(true)
  fs.writeFileSync(keyFile(t.paths), 'ANOTHER-KEY\n')
  expect((await owner.json('/client/backup')).key_kept).toBe(false)
  fs.writeFileSync(keyFile(t.paths), itsKey)
  fs.writeFileSync(path.join(t.paths.root, 'backup.json'), JSON.stringify(chosen))
  // One that was offered to him he may choose, with the same confirm: that one alone, and not one that came in its place since.
  const [mine, theirs] = ['sftp:sam@attic.invalid:/mine', 'sftp:sam@attic.invalid:/theirs'], put = (json: object) => owner.fetch('/client/secrets/backup-key', { method: 'PUT', json })
  offerPlace(t.paths, mine)
  expect((await owner.json('/client/backup')).found[0]).toEqual({ name: 'attic.invalid', path: mine })
  expect((await put({ folder: mine })).status).toBe(400)
  const asked = await put({ ...(await confirm('change')), folder: mine })
  expect([asked.status, await asked.json()]).toEqual([409, { error: 'That computer did not answer. The next night catches up.' }])
  expect(readOffer(t.paths)?.path).toBe(mine)
  offerPlace(t.paths, theirs)
  expect((await put({ ...(await confirm('change')), folder: mine })).status).toBe(400)
  await chooseFolder(t.paths, at('drive'))
  expect(readOffer(t.paths)).toBe(null)
  expect(await owner.json('/client/backup', { method: 'PUT', json: { choice: 'here' } })).toMatchObject({ choice: 'here' })

  const copies = new NightCopies(t.hub, JOB)
  const tried = readState(t.paths).tried!
  await copies.look()
  expect((await copies.view()).running).toBe(false)
  writeState(t.paths, { ...readState(t.paths), tried: 0 })
  await copies.look()
  expect((await copies.view()).running).toBe(true)
  await vi.waitFor(async () => expect((await copies.view()).running).toBe(false), { timeout: 60_000, interval: 100 })
  expect(fs.readFileSync(path.join(t.paths.root, 'backup.log'), 'utf8')).toBe('')
  expect(readState(t.paths).tried).toBeGreaterThan(tried)

  // One that ends without a word of its own is a failure too, and not a night that never was.
  const broken = new NightCopies(t.hub, [process.execPath, '-e', 'process.exit(1)', '--'])
  await broken.run()
  await vi.waitFor(async () => expect((await broken.view()).running).toBe(false), { timeout: 30_000 })
  expect(await broken.view()).toMatchObject({ here: { at: expect.any(Number), why: expect.stringContaining('It did not work.') } })
  expect(readState(t.paths).failing).toBeDefined()

  // Retry, on the page.
  vi.spyOn(t.hub.nightCopies, 'run').mockImplementationOnce(async () => copies.run())
  await owner.json('/client/backup', { method: 'POST' })
  await vi.waitFor(() => expect(readState(t.paths).run).toBeDefined(), { timeout: 30_000, interval: 5 })
  await copies.stop()
  await vi.waitFor(() => expect(stillRuns(readState(t.paths).run!)).toBe(false))

  const told = vi.spyOn(t.hub.notifications, 'tellOwner').mockResolvedValue({ sent: 1, failed: 0 })
  const warn = () => (copies as unknown as { warn(): Promise<void> }).warn()
  const state = readState(t.paths)
  writeState(t.paths, { ...state, here: { why: 'full' }, failing: Date.now() - 2 * 86_400_000 })
  await warn()
  expect(told).not.toHaveBeenCalled()
  writeState(t.paths, { ...state, here: { why: 'full' }, failing: Date.now() - 3 * 86_400_000 })
  await warn()
  await warn()
  expect(told).toHaveBeenCalledTimes(1)
  told.mockRestore()
}, 120_000)
