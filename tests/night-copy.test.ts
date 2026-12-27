// The hub's own backup each night, with the real restic on a made-up hub: what is in it, what a second night costs, a
// drive that is away, a full disk, a job that is killed, and the way back.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createClient } from '@libsql/client'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { addStored, night, restore } from '../src/backup.ts'
import { hubPaths, initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { asKey, chooseFolder, due, keyFile, NightCopies, readState, tonight, unpack, writeState } from '../src/night-copy.ts'
import { fetchRestic, nightsOf, restic, storeIn, type Store } from '../src/restic.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-night-'))
const at = (...parts: string[]) => path.join(work, ...parts)
// Fetched once, and kept beside the other things tests keep.
const PROGRAMS = path.resolve(import.meta.dirname, '../node_modules/.cache/restic')
let program = ''
const go = () => tonight(t.paths, new AbortController().signal)
const here = (): Store => ({ at: path.join(t.paths.root, 'backups/nightly'), key: null })
const there = (folder: string): Store => ({ at: storeIn(folder)!, key: keyFile(t.paths) })
const PICTURE = 'a picture of a cat'

beforeAll(async () => {
  program = await fetchRestic(PROGRAMS)
  t = await startTestHub()
  initHub(t.paths, { port: t.hub.port })
  owner = await pairedDevice(t.hub, 'phone')
  await owner.json('/client/secrets', { method: 'POST', json: { name: 'EXAMPLE_KEY', value: 'made-up value', machines: [] } })
  const general = (await t.hub.twin.prisma.channel.findFirst({ where: { guildId: t.config.guildId, type: 0 } }))!
  for (let i = 0; i < 30; i++) await t.hub.twin.prisma.message.create({ data: { id: String(1575100000000000100n + BigInt(i)), channelId: general.id, authorId: t.config.ownerUserId, content: `walnut ${i}` } })
  await t.hub.attachments.save({ id: '1575100000000000001', filename: 'cat.txt', contentType: 'text/plain', data: Buffer.from(PICTURE), uploadedBy: 'test', durationSecs: null, waveform: null })
  fs.mkdirSync(path.join(t.paths.root, 'restic'))
  fs.copyFileSync(program, path.join(t.paths.root, 'restic', path.basename(program)))
  const kimaki = path.join(t.paths.root, 'kimaki-data')
  for (const dir of ['attachments/1', 'projects/site']) fs.mkdirSync(path.join(kimaki, dir), { recursive: true })
  fs.writeFileSync(path.join(kimaki, 'attachments/1/sent.png'), 'what was sent')
  fs.writeFileSync(path.join(kimaki, 'projects/site/notes.md'), 'what the agent wrote')
  const db = createClient({ url: `file:${path.join(kimaki, 'kimaki.db')}` })
  await db.execute('CREATE TABLE thread_sessions (thread_id TEXT PRIMARY KEY, session_id TEXT NOT NULL)')
  db.close()
  fs.mkdirSync(path.join(t.paths.root, 'apps', '1.0.0'), { recursive: true })
  fs.writeFileSync(path.join(t.paths.root, 'apps', '1.0.0', 'installer'), 'an installer')
})
afterAll(async () => {
  await t?.cleanup()
  fs.rmSync(work, { recursive: true, force: true })
})

const inode = (...parts: string[]) => fs.statSync(path.join(...parts)).ino
async function hubOn<T>(root: string, use: (hub: Hub) => Promise<T>): Promise<T> {
  const hub = new Hub({ paths: hubPaths(root), config: initHub(hubPaths(root)), port: 0, webDir: path.join(t.paths.root, 'web') })
  await hub.start()
  try { return await use(hub) } finally { await hub.stop() }
}

test('what a night holds: the whole hub without stored files, linked and not copied, and the search index is made again after a restore', async () => {
  const dir = at('tree')
  const manifest = await night(t.paths, dir)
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
})

test('put back over the hub it is of, a night without stored files keeps the ones that are there, and the nights go on; over another hub neither comes along', async () => {
  const dir = at('again')
  await night(t.paths, dir)
  const root = at('same')
  await restore(hubPaths(root), dir)
  initHub(hubPaths(root), { port: 1 })
  for (const [file, text] of [['attachments/9/new.txt', 'newer than the night'], ['kimaki-data/attachments/2/sent.png', 'sent later'], ['backups/nightly/config', 'a store']] as const) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  const back = await restore(hubPaths(root), dir, { replace: true })
  expect(back.without_files).toBe(false)
  expect(fs.readFileSync(path.join(root, 'attachments/9/new.txt'), 'utf8')).toBe('newer than the night')
  expect(fs.existsSync(path.join(root, 'kimaki-data/attachments/2/sent.png'))).toBe(true)
  expect(fs.existsSync(path.join(root, 'backups/nightly/config'))).toBe(true)
  expect(fs.existsSync(path.join(back.moved_aside!, 'attachments/9/new.txt'))).toBe(true)

  const other = at('other')
  initHub(hubPaths(other), { port: 1 })
  fs.mkdirSync(path.join(other, 'attachments/7'), { recursive: true })
  fs.writeFileSync(path.join(other, 'attachments/7/not-ours.txt'), 'of another hub')
  expect((await restore(hubPaths(other), dir, { replace: true })).without_files).toBe(true)
  expect(fs.existsSync(path.join(other, 'attachments/7'))).toBe(false)
})

test('a night on this computer, and a second one that reads and writes next to nothing again', async () => {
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

test('seven nights and four weeks are kept', async () => {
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

test('also in a folder of his: locked with a key, with the stored files; a drive that is away is made up for, and nothing is written where it was', async () => {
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
  expect(fs.readdirSync(drive)).toEqual([])
  fs.rmdirSync(drive)
  fs.renameSync(at('unplugged'), drive)
  await go()
  expect(readState(t.paths).there!.why).toBeUndefined()

  // The store of another hub is left as it is.
  const other = at('others-drive')
  fs.mkdirSync(other)
  fs.writeFileSync(at('other-key'), 'another')
  await restic(program, { at: path.join(other, 'Vocorum backup'), key: at('other-key') }, ['init'])
  await expect(chooseFolder(t.paths, other)).rejects.toThrow('a backup with another key')
}, 90_000)

test('a full disk and a store that cannot be read are said, and what worked before stays; one that works again ends it', async () => {
  const before = readState(t.paths)
  const statfs = fs.statfsSync
  const full = vi.spyOn(fs, 'statfsSync').mockImplementation(((dir: string) => ({ ...statfs(dir), bavail: 1000, bsize: 4096 })) as never)
  try { await go() } finally { full.mockRestore() }
  const now = readState(t.paths)
  expect(now).toMatchObject({ here: { why: 'full', at: before.here!.at }, there: { why: 'full' }, failing: expect.any(Number) })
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

test.skipIf(process.platform === 'win32')('killed in the middle it leaves no copy of the hub about, and the next one is whole', async () => {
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

  const stop = new AbortController()
  const was = readState(t.paths)
  const running = tonight(t.paths, stop.signal)
  await vi.waitFor(() => expect(fs.existsSync(path.join(tree, 'manifest.json'))).toBe(true), { timeout: 30_000, interval: 5 })
  stop.abort()
  await expect(running).rejects.toThrow()
  expect(readState(t.paths)).toEqual(was)
  expect(fs.existsSync(tree)).toBe(false)
}, 90_000)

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

test('the way back: a wrong key opens nothing, the right one brings a hub its owner is signed in to and whose secrets open, and nothing is left beside it', async () => {
  const drive = at('drive')
  const key = fs.readFileSync(keyFile(t.paths), 'utf8').trim()
  const root = at('new-computer/hub')
  const empty = () => fs.readdirSync(at('new-computer')).filter((name) => name !== 'hub')
  await expect(unpack({ root }, drive, { ask: async () => 'AAAAA-BBBBB' })).rejects.toThrow('That key does not open this backup.')
  await expect(unpack({ root }, drive, { night: '1999-01-01', ask: async () => key })).rejects.toThrow('There is no backup of 1999-01-01')
  expect(empty()).toEqual([])
  const night = await unpack({ root }, drive, { ask: async () => key.toLowerCase().replaceAll('-', '') })
  if (process.platform !== 'win32') expect(fs.statSync(path.dirname(night.dir)).mode & 0o777).toBe(0o700)
  const back = await restore(hubPaths(root), night.dir)
  night.gone()
  expect(empty()).toEqual([])
  expect(back).toMatchObject({ problems: [], without_files: false, counts: { messages: 30 } })
  expect(fs.readFileSync(path.join(root, 'attachments/1575100000000000001/cat.txt'), 'utf8')).toBe(PICTURE)
  expect(fs.readFileSync(path.join(root, 'kimaki-data/projects/site/notes.md'), 'utf8')).toBe('what the agent wrote')
  await hubOn(root, async (hub) => {
    const device = new TestDevice(hub)
    device.cookie = owner.cookie
    expect((await device.json('/client/secrets')).secrets).toMatchObject([{ name: 'EXAMPLE_KEY' }])
    const vault = hub.vault as unknown as { row(owner: string, name: string): Promise<Record<string, unknown>>; open(owner: string, name: string, row: Record<string, unknown>): string }
    expect(vault.open(t.config.ownerUserId, 'EXAMPLE_KEY', await vault.row(t.config.ownerUserId, 'EXAMPLE_KEY'))).toBe('made-up value')
  })
}, 60_000)

const cli = path.join(import.meta.dirname, '../bin/vocorum.js')
const vocorum = (root: string, args: string[], input = '') => spawnSync(process.execPath, [cli, ...args], { env: { ...process.env, VOCORUM_DIR: root }, input, encoding: 'utf8' })

test('in the terminal: the key is asked for and never said again, restic alone opens it too, and an agent chooses no folder', async () => {
  const drive = at('drive')
  const key = fs.readFileSync(keyFile(t.paths), 'utf8').trim()
  const wrong = vocorum(at('typed'), ['restore', drive], 'nonsense\n')
  expect(wrong.status).toBe(1)
  expect(wrong.stderr).toContain('That key does not open this backup.')
  const said = vocorum(at('typed'), ['restore', drive, '--json'], `${key}\n`)
  expect(said.stderr).toContain('Its key: ')
  expect(said.stdout + said.stderr).not.toContain(key)
  expect(said.status, said.stderr).toBe(0)
  expect(JSON.parse(said.stdout)).toMatchObject({ problems: [], without_files: false })
  expect(vocorum(at('typed-here'), ['restore', path.join(t.paths.root, 'backups/nightly')]).stdout).toContain('files people sent are not in this backup')

  const agent = vocorum(t.paths.root, ['backup', '--nightly', at('others-drive')])
  expect(agent.stderr).toContain('A folder is chosen by the owner')
  const how = vocorum(t.paths.root, ['backup', '--nightly'])
  expect(how.stdout).toContain(`and in ${drive}`)
  expect(how.stdout + how.stderr).not.toContain(key)

  // As the docs have it for a computer without Vocorum.
  execFileSync(program, ['-r', path.join(drive, 'Vocorum backup'), 'restore', 'latest', '--target', at('by-hand')], { env: { ...process.env, RESTIC_PASSWORD: key } })
  expect((await restore(hubPaths(at('by-hand-hub')), at('by-hand'))).problems).toEqual([])
}, 90_000)

test('in the app: the owner alone, the folder and the key only after his confirm; the hub makes one, tells him once after three days, and a stop ends it', async () => {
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
  expect(await owner.json('/client/backup', { method: 'PUT', json: { choice: 'here' } })).toMatchObject({ choice: 'here' })

  const copies = new NightCopies(t.hub, [process.execPath, cli])
  const tried = readState(t.paths).tried!
  await copies.look()
  expect((await copies.view()).running).toBe(false)
  writeState(t.paths, { ...readState(t.paths), tried: 0 })
  await copies.look()
  expect((await copies.view()).running).toBe(true)
  await vi.waitFor(async () => expect((await copies.view()).running).toBe(false), { timeout: 60_000, interval: 100 })
  expect(fs.readFileSync(path.join(t.paths.root, 'backup.log'), 'utf8')).toBe('')
  expect(readState(t.paths).tried).toBeGreaterThan(tried)

  await copies.run()
  await vi.waitFor(() => expect(readState(t.paths).run).toBeDefined(), { timeout: 30_000, interval: 5 })
  await copies.stop()
  expect(readState(t.paths).run).toBeUndefined()
  expect(fs.existsSync(path.join(t.paths.root, 'backups/tonight.partial'))).toBe(false)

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
