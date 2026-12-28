// Recovery and leaving: a backup restores into an empty folder with the same CA,
// devices, bots, messages, files and Kimaki sessions; restore never overwrites a
// hub by accident; export writes plain files with only the owner's own direct
// messages; uninstall lists before it acts and keeps data unless told.

import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { createClient } from '@libsql/client'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { backup, restore, wholeDatabase } from '../src/backup.ts'
import { hubPaths, initHub, loadConfig, type HubConfig } from '../src/config.ts'
import { DockStore } from '../src/dock.ts'
import { exportHub, uninstall } from '../src/leave.ts'
import { talkPaths } from '../src/talk-setup.ts'
import { movedPath } from '../src/moved-paths.ts'
import { pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
// A process that takes a hub folder as a hub's start does (argv: the module, the folder), and says so.
const CLAIM = "const { claimFolder } = await import(process.argv[1]); if (claimFolder({ root: process.argv[2] })) process.exit(3); console.log('claimed'); setInterval(() => {}, 1000)"
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-backup-'))
let fileHash = ''

beforeAll(async () => {
  t = await startTestHub()
  // Its config names the port it really listens on: restore asks there whether a hub runs, and the
  // default port may belong to a hub that runs on this machine.
  initHub(t.paths, { port: t.hub.port })
  await pairedDevice(t.hub, 'phone')
  await t.hub.store.addBot('desk')
  const general = (await t.hub.twin.prisma.channel.findFirst({ where: { guildId: t.config.guildId, type: 0 } }))!
  const data = crypto.randomBytes(20_000)
  fileHash = crypto.createHash('sha256').update(data).digest('hex')
  const saved = await t.hub.attachments.save({ id: '1575100000000000001', filename: 'notes.txt', contentType: 'text/plain', data, uploadedBy: 'test', durationSecs: null, waveform: null })
  await t.hub.twin.prisma.message.create({ data: { id: '1575100000000000002', channelId: general.id, authorId: t.config.ownerUserId, content: 'with a file', attachments: JSON.stringify([{ id: saved.id, filename: 'notes.txt', url: saved.url }]) } })
  for (let i = 0; i < 20; i++) await t.hub.twin.prisma.message.create({ data: { id: String(1575100000000000100n + BigInt(i)), channelId: general.id, authorId: t.config.ownerUserId, content: `line ${i} for <@${t.config.ownerUserId}>` } })
  // Two direct messages: the owner with sam, and sam with robin.
  for (const [id, username] of [['1575100000000000201', 'sam'], ['1575100000000000202', 'robin']]) await t.hub.twin.prisma.user.create({ data: { id: id!, username: username! } })
  const dm = async (channel: string, a: string, b: string, text: string) => {
    await t.hub.twin.prisma.channel.create({ data: { id: channel, type: 1 } })
    await t.hub.store.db.execute({ sql: 'INSERT INTO dm_channels (channel_id, user_a, user_b, machine, created_at) VALUES (?, ?, ?, NULL, ?)', args: [channel, a, b, Date.now()] })
    await t.hub.twin.prisma.message.create({ data: { id: String(BigInt(channel) + 1n), channelId: channel, authorId: a, content: text } })
  }
  await dm('1575100000000000301', t.config.ownerUserId, '1575100000000000201', 'hello from the owner')
  await dm('1575100000000000401', '1575100000000000201', '1575100000000000202', 'just between sam and robin')
  fs.mkdirSync(path.join(t.paths.root, 'kimaki-data'))
  const kimaki = createClient({ url: `file:${path.join(t.paths.root, 'kimaki-data', 'kimaki.db')}` })
  await kimaki.execute('CREATE TABLE thread_sessions (thread_id TEXT PRIMARY KEY, session_id TEXT NOT NULL)')
  await kimaki.execute("INSERT INTO thread_sessions VALUES ('1575100000000000501', 'ses_backuptest0000000000001')")
  kimaki.close()
})

afterAll(async () => {
  await t?.cleanup()
  fs.rmSync(work, { recursive: true, force: true })
})

test('a backup restores into an empty folder with everything, and checks itself against its manifest', async () => {
  await t.hub.store.db.execute("INSERT INTO terminal_open (session, machine, device_id, device, user_id, keep, opened_at, input_at, heard_at) VALUES ('open', 'desk', 'd', 'phone', 'u', 'hash', 1, 1, 1)")
  const made = await backup(t.paths, path.join(work, 'b1'))
  await t.hub.store.db.execute('DELETE FROM terminal_open')
  expect(made.manifest.counts).toMatchObject({ messages: 23, attachments: 1, devices: 1, bots: 1, kimaki_sessions: 1 })
  expect(fs.existsSync(path.join(work, 'b1', 'kimaki-data', 'kimaki.db'))).toBe(true)
  if (process.platform !== 'win32') expect(fs.statSync(path.join(work, 'b1', 'admin-token')).mode & 0o777).toBe(0o600)
  const target = hubPaths(path.join(work, 'restored'))
  const restored = await restore(target, path.join(work, 'b1'))
  expect(restored.problems).toEqual([])
  expect(restored.counts).toEqual(made.manifest.counts)
  expect(restored.ca_fingerprint).toBe(made.manifest.ca_fingerprint)
  for (const secret of ['admin-token', 'signing-key', 'config.json']) expect(fs.readFileSync(path.join(target.root, secret))).toEqual(fs.readFileSync(path.join(t.paths.root, secret)))
  const file = fs.readFileSync(path.join(target.root, 'attachments', '1575100000000000001', 'notes.txt'))
  expect(crypto.createHash('sha256').update(file).digest('hex')).toBe(fileHash)
  expect(fs.existsSync(path.join(target.root, 'manifest.json'))).toBe(false)
  // A shell that ran then is taken back by nobody.
  const db = createClient({ url: `file:${path.join(target.root, 'hub.db')}` })
  expect((await db.execute('SELECT keep FROM terminal_open')).rows.map((r) => r['keep'])).toEqual([null])
  db.close()
})

test("the Talk that was set up here comes back as off, as its key is in no backup; one set up by hand stays", async () => {
  const at = talkPaths(t.paths)
  const talkIn = async (name: string) => {
    await backup(t.paths, path.join(work, `${name}-made`))
    const target = hubPaths(path.join(work, name))
    const back = await restore(target, path.join(work, `${name}-made`))
    expect(back.problems).toEqual([])
    const db = new DatabaseSync(path.join(target.root, 'hub.db'))
    const { n } = db.prepare("SELECT count(*) AS n FROM bots WHERE machine = 'talk' AND revoked_at IS NULL").get() as { n: number }
    db.close()
    return n
  }
  const bot = await t.hub.store.addBot('talk')
  try {
    expect(await talkIn('talk-by-hand')).toBe(1)
    fs.mkdirSync(at.root, { mode: 0o700 })
    fs.writeFileSync(at.env, `TALK_BOT_TOKEN=${bot.clientId}:${bot.secret}\n`)
    expect(await talkIn('talk-own')).toBe(0)
    // What stands in the way of that does not stop the restore: the hub is back, and it says so.
    const copy = new DatabaseSync(path.join(work, 'talk-own-made', 'hub.db'))
    copy.exec("CREATE TRIGGER stuck BEFORE UPDATE ON bots BEGIN SELECT RAISE(ABORT, 'stuck'); END")
    copy.close()
    const back = await restore(hubPaths(path.join(work, 'talk-stuck')), path.join(work, 'talk-own-made'))
    expect(back.problems).toEqual([expect.stringMatching(/stuck.*talk setup --replace/)])
  } finally {
    fs.rmSync(at.root, { recursive: true, force: true })
    await t.hub.store.revokeBot('talk')
  }
})

// Kimaki went on with the old computer's folders: its first channel, and with it #general, answered nothing any more.
test('on another computer the folders of the channels and routines are where the hub and the person are there', async () => {
  const from = path.join(work, 'moving'), old = { root: '/people/pat/.vocorum', home: '/people/pat' }
  fs.cpSync(path.join(work, 'b1'), from, { recursive: true })
  const set = (file: string, change: (value: Record<string, unknown>) => object) => fs.writeFileSync(path.join(from, file), JSON.stringify(change(JSON.parse(fs.readFileSync(path.join(from, file), 'utf8')))))
  const kimaki = new DatabaseSync(path.join(from, 'kimaki-data', 'kimaki.db'))
  kimaki.exec(`CREATE TABLE channel_directories (channel_id TEXT, directory TEXT); CREATE TABLE scheduled_tasks (id INTEGER, project_directory TEXT);
    INSERT INTO channel_directories VALUES ('1', '/people/pat/.vocorum/kimaki-data/projects/kimaki'), ('2', '/people/pat/Projects/site'), ('3', '/srv/shared'), ('4', '/people/patricia/site');
    INSERT INTO scheduled_tasks VALUES (1, '/people/pat/Projects/site'), (2, NULL)`)
  kimaki.close()
  set('config.json', (c) => ({ ...c, projectsRoot: '/people/pat/Projects' }))
  // One of today says where it was made; one from before that is read from its own folders.
  for (const made_in of [old, undefined]) {
    set('manifest.json', (m) => ({ ...m, made_in }))
    const target = hubPaths(path.join(work, `moved-${made_in ? 'new' : 'old'}`))
    expect((await restore(target, from)).problems).toEqual([])
    const there = new DatabaseSync(path.join(target.root, 'kimaki-data', 'kimaki.db'))
    expect(there.prepare('SELECT directory FROM channel_directories ORDER BY channel_id').all().map((r) => r['directory'])).toEqual([path.join(target.root, 'kimaki-data', 'projects', 'kimaki'), path.join(os.homedir(), 'Projects', 'site'), '/srv/shared', '/people/patricia/site'])
    expect(there.prepare('SELECT project_directory AS d FROM scheduled_tasks ORDER BY id').all().map((r) => r['d'])).toEqual([path.join(os.homedir(), 'Projects', 'site'), null])
    there.close()
    expect(loadConfig(target)!.projectsRoot).toBe(path.join(os.homedir(), 'Projects'))
  }
  // From Windows, and back on the same computer, where nothing has moved.
  expect(movedPath('D:\\people\\Pat\\.vocorum\\kimaki-data', { root: 'D:\\people\\Pat\\.vocorum', home: 'D:\\people\\Pat' }, '/people/sam/.vocorum', '/people/sam')).toBe(path.join('/people/sam/.vocorum', 'kimaki-data'))
  expect(movedPath(work, { root: '/nowhere', home: path.dirname(work) }, '/people/sam/.vocorum', '/people/sam')).toBe(work)
})

test.skipIf(process.getuid?.() === 0 || process.platform === 'win32')('a restore that fails half-way leaves the hub that was here as it was, and an empty folder empty', async () => {
  const from = path.join(work, 'broken'), target = hubPaths(path.join(work, 'kept')), empty = hubPaths(path.join(work, 'still-empty'))
  fs.cpSync(path.join(work, 'b1'), from, { recursive: true })
  initHub(target, { port: 1 })
  fs.mkdirSync(path.join(target.root, 'kimaki'))
  fs.writeFileSync(path.join(target.root, 'mine.md'), 'only here')
  const held = () => fs.readdirSync(target.root).sort()
  const before = held()
  fs.writeFileSync(path.join(from, 'zz-last'), 'x', { mode: 0o000 })
  try {
    await expect(restore(target, from, { replace: true })).rejects.toThrow(/EACCES/)
    expect(held()).toEqual(before)
    await expect(restore(empty, from)).rejects.toThrow(/EACCES/)
    expect(fs.readdirSync(empty.root)).toEqual([])
    expect(fs.readdirSync(work).filter((name) => name.startsWith('kept.before-restore-'))).toEqual([])
    const copy = vi.spyOn(fs, 'copyFileSync').mockImplementation(() => { throw Object.assign(new Error('ENOSPC: no space left on device, copyfile'), { code: 'ENOSPC' }) })
    try {
      await expect(restore(target, from, { replace: true })).rejects.toThrow('is full. Free some space there, then try again. The hub that was here is back as it was.')
    } finally { copy.mockRestore() }
    expect(held()).toEqual(before)
  } finally { fs.rmSync(from, { recursive: true, force: true }) }
})

test('of the dock mailbox a backup holds the list of docks and their own devices, and a restore brings them back to compare lists first', async () => {
  const live = path.join(t.paths.root, 'dock.db')
  const store = await DockStore.open(live)
  try {
    for (const id of ['d-open', 'd-closed']) await store.createDock({ id, peerAddress: 'peer.example:1', peerDockKey: 'k', peerCa: 'ca', role: 'sequencer', firstEpoch: 1 })
    await store.undock('d-closed')
    await store.addDevice('d-open', 'laptop')
    await store.deliver('d-open', { v: 1, dock: 'd-open', kind: 'app', repair: 0, epoch: 1, to: 'group', nonce: 'a-nonce-of-22-letters-', alert: true, body: Buffer.alloc(256, 'sealed-for-the-laptop').toString('base64') })
    const dir = path.join(work, 'docks')
    await backup(t.paths, dir)
    expect(fs.readdirSync(dir).filter((name) => name.startsWith('dock'))).toEqual(['docks.json'])
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'docks.json')).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(dir).some((name) => fs.statSync(path.join(dir, name)).isFile() && fs.readFileSync(path.join(dir, name)).includes('sealed-for-the-laptop'))).toBe(false)

    const target = hubPaths(path.join(work, 'docks-restored'))
    expect((await restore(target, dir)).problems).toEqual([])
    expect(fs.existsSync(path.join(target.root, 'docks.json'))).toBe(false)
    const back = await DockStore.open(path.join(target.root, 'dock.db'))
    try {
      expect(await back.backupRows()).toMatchObject([
        { id: 'd-open', state: 'restored', peer_address: 'peer.example:1', role: 'sequencer', first_epoch: 1, devices: [{ device: 'laptop' }] },
        { id: 'd-closed', state: 'undocked', peer_address: null },
      ])
      expect(back.run).not.toBe(store.run)
      expect((await back.db.execute('SELECT (SELECT count(*) FROM dock_mail) + (SELECT count(*) FROM dock_epochs) AS n')).rows).toEqual([{ n: 0 }])
      // The laptop gets in again with its own route, and reads from the start of the new run.
      expect(await back.mail('d-open', 'laptop')).toMatchObject({ run: back.run, items: [] })
    } finally {
      back.close()
    }
  } finally {
    store.close()
  }
  // A mailbox that cannot be read any more does not stop the hub's backup.
  for (const side of ['-wal', '-shm']) fs.rmSync(`${live}${side}`, { force: true })
  fs.writeFileSync(live, Buffer.concat([fs.readFileSync(live).subarray(0, 100), Buffer.alloc(8092, 7)]))
  const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await backup(t.paths, path.join(work, 'docks-damaged'))
  expect(said).toHaveBeenCalledOnce()
  expect(fs.readdirSync(path.join(work, 'docks-damaged')).filter((name) => name.startsWith('dock'))).toEqual([])
  fs.rmSync(live)
  // Nor one SQLite can read and this version cannot (another version's tables).
  const other = createClient({ url: `file:${live}` })
  await other.execute('CREATE TABLE docks (id TEXT PRIMARY KEY)')
  other.close()
  said.mockReset().mockImplementation(() => {})
  await backup(t.paths, path.join(work, 'docks-of-another-version'))
  expect(said).toHaveBeenCalledOnce()
  said.mockRestore()
  for (const side of ['', '-wal', '-shm']) fs.rmSync(`${live}${side}`, { force: true })
})

test('a list of docks that cannot be read does not stop a restore: the hub is back, and it says so', async () => {
  const dir = path.join(work, 'bad-docks')
  await backup(t.paths, dir)
  for (const [n, text] of ['[{"id":"d-1","role":"king","created":1}]\n', '[{"id":'].entries()) {
    fs.writeFileSync(path.join(dir, 'docks.json'), text)
    const target = hubPaths(path.join(work, `bad-docks-restored-${n}`))
    const back = await restore(target, dir)
    expect(back.problems).toEqual([expect.stringContaining('docks')])
    expect(back.counts).toEqual(back.manifest!.counts)
    if (process.platform !== 'win32') expect(fs.statSync(target.root).mode & 0o777).toBe(0o700)
    expect(fs.existsSync(path.join(target.root, 'docks.json'))).toBe(false)
  }
})

test('a backup has its name only once it is whole, and restore says so when it is given one that is not', async () => {
  const named = (start: string) => fs.readdirSync(work).filter((name) => name.startsWith(start))
  // While it is written it is beside its name, not under it.
  const copyFile = fs.copyFileSync
  let during: string[] = []
  const copy = vi.spyOn(fs, 'copyFileSync').mockImplementationOnce((...args) => {
    during = named('b2')
    return copyFile(...args)
  })
  try {
    await backup(t.paths, path.join(work, 'b2'))
    expect(during).toEqual(['b2.partial'])
    expect(named('b2')).toEqual(['b2'])
    // One that stops half-way (the disk is full) leaves nothing that could be taken for a backup.
    copy.mockImplementationOnce(() => {
      throw new Error('ENOSPC: no space left on device')
    })
    await expect(backup(t.paths, path.join(work, 'cut'))).rejects.toThrow(/no space left/)
    expect(named('cut')).toEqual([])
    // A folder made beforehand is filled in place, and is empty again when the backup stops.
    fs.mkdirSync(path.join(work, 'made'))
    copy.mockImplementationOnce(() => {
      throw new Error('ENOSPC: no space left on device')
    })
    await expect(backup(t.paths, path.join(work, 'made'))).rejects.toThrow(/no space left/)
    expect(fs.readdirSync(path.join(work, 'made'))).toEqual([])
    await backup(t.paths, path.join(work, 'made'))
    expect(named('made')).toEqual(['made'])
    expect((await restore(hubPaths(path.join(work, 'restored-made')), path.join(work, 'made'))).problems).toEqual([])
  } finally {
    copy.mockRestore()
  }
  // A database is whole when it is as long as it says itself.
  const db = path.join(work, 'b2', 'hub.db')
  const short = path.join(work, 'short.db')
  expect(wholeDatabase(db)).toBe(true)
  fs.copyFileSync(db, short)
  fs.truncateSync(short, fs.statSync(short).size - 1)
  expect(wholeDatabase(short)).toBe(false)
  fs.appendFileSync(short, Buffer.alloc(4097))
  expect(wholeDatabase(short)).toBe(false)
  for (const none of [path.join(work, 'b2', 'config.json'), path.join(work, 'not-there.db')]) expect(wholeDatabase(none)).toBe(false)
  // One that does not say (written by a SQLite from before 2010) is whole when it is whole pages.
  const head = fs.readFileSync(db)
  head.writeUInt32BE(head.readUInt32BE(24) + 1, 92)
  fs.writeFileSync(short, head)
  expect(wholeDatabase(short)).toBe(true)
  fs.truncateSync(short, head.length - 1)
  expect(wholeDatabase(short)).toBe(false)
  // What a power cut left (no manifest), or a copy of a backup that stopped in a database.
  fs.rmSync(path.join(work, 'made', 'manifest.json'))
  expect((await restore(hubPaths(path.join(work, 'restored-unfinished')), path.join(work, 'made'))).problems).toEqual([expect.stringMatching(/was not finished/)])
  fs.truncateSync(path.join(work, 'b2', 'hub.db'), fs.statSync(path.join(work, 'b2', 'hub.db')).size - 4096)
  expect((await restore(hubPaths(path.join(work, 'restored-short')), path.join(work, 'b2'))).problems).toEqual([expect.stringMatching(/was not finished/)])
})

test('restore refuses a running hub and a folder in use, and --replace moves the old one aside', async () => {
  await expect(restore(t.paths, path.join(work, 'b1'))).rejects.toThrow(/is running/)
  const busy = hubPaths(path.join(work, 'busy'))
  initHub(busy, { port: 1 })
  await expect(restore(busy, path.join(work, 'b1'))).rejects.toThrow(/not empty/)
  // A restore that fails has replaced nothing: the hub is where it was, with its passes.
  const poor = hubPaths(path.join(work, 'poor')), broken = path.join(work, 'b-broken')
  initHub(poor, { port: 1 })
  fs.writeFileSync(path.join(poor.root, 'passes.db'), 'x')
  fs.cpSync(path.join(work, 'b1'), broken, { recursive: true })
  const copy = vi.spyOn(fs, 'copyFileSync').mockImplementation(() => { throw new Error('ENOSPC') })
  await expect(restore(poor, broken, { replace: true })).rejects.toThrow('back as it was')
  copy.mockRestore()
  expect(fs.readdirSync(work).filter((name) => name.startsWith('poor.before-restore-'))).toEqual([])
  expect(fs.existsSync(path.join(poor.root, 'passes.db'))).toBe(true)
  // Passes and their keys stay in neither: not where the hub comes back, nor in what is moved aside.
  for (const side of ['', '-wal']) fs.writeFileSync(path.join(busy.root, `passes.db${side}`), 'x')
  fs.writeFileSync(path.join(busy.root, 'lingers'), '')
  fs.mkdirSync(path.join(busy.root, 'import'), { recursive: true })
  for (const name of ['discord-side.json', 'import/read-to.json']) fs.writeFileSync(path.join(busy.root, name), '{}')
  const replaced = await restore(busy, path.join(work, 'b1'), { replace: true })
  for (const root of [busy.root, replaced.moved_aside!]) expect(fs.readdirSync(root).filter((name) => name.startsWith('passes.db'))).toEqual([])
  expect(replaced.moved_aside).toMatch(/busy\.before-restore-/)
  expect(fs.existsSync(path.join(busy.root, 'discord-side.json')), 'a Kimaki on Discord it took over can still be given back').toBe(true)
  expect(fs.existsSync(path.join(busy.root, 'import/read-to.json')), 'Discord is read whole into the older databases').toBe(false)
  expect(fs.existsSync(path.join(busy.root, 'lingers')), 'what setup switched on here is still taken back by uninstall').toBe(true)
  expect(fs.existsSync(path.join(replaced.moved_aside!, 'config.json'))).toBe(true)
  await expect(restore(busy, work)).rejects.toThrow(/not a Vocorum backup/)
})

test.each([
  ['by its own path', false, false],
  ['by a link to the hub folder', false, true],
  ['in a hub folder that is itself a link', true, true],
] as const)('--replace takes a backup from the hub folder it moves aside, where `vocorum backup` puts one by default: %s', async (_, hubByLink, backupByLink) => {
  const name = `own-${Number(hubByLink)}${Number(backupByLink)}`
  const own = hubPaths(path.join(work, name))
  await restore(own, path.join(work, 'b1'))
  initHub(own, { port: 1 })
  const link = path.join(work, `${name}-link`)
  fs.symlinkSync(own.root, link, 'junction')
  const kept = path.join(backupByLink ? link : own.root, 'backups', 'mine')
  // What the hub installed for its agent is in no backup, and stays with this computer.
  for (const name of ['kimaki', 'kimaki.next']) { fs.mkdirSync(path.join(own.root, name)); fs.writeFileSync(path.join(own.root, name, 'cli.js'), '', { mode: 0o755 }) }
  // A script in one of the agent's projects is in it, and can still be run.
  const script = path.join('kimaki-data', 'projects', 'site', 'build.sh')
  fs.mkdirSync(path.dirname(path.join(own.root, script)), { recursive: true })
  fs.writeFileSync(path.join(own.root, script), '#!/bin/sh\n', { mode: 0o755 })
  await backup(own, kept, { files: true })
  expect(fs.readdirSync(kept).filter((f) => /^kimaki(\.|$)/.test(f))).toEqual([])
  const hub = hubByLink ? hubPaths(link) : own
  const back = await restore(hub, kept, { replace: true })
  expect(back.problems).toEqual([])
  expect(back.counts).toEqual(back.manifest!.counts)
  expect(fs.existsSync(path.join(hub.root, 'config.json'))).toBe(true)
  // It moved with the rest, and the answer names where it is now.
  expect(back.from).toBe(path.join(back.moved_aside!, 'backups', 'mine'))
  expect(fs.existsSync(path.join(back.from, 'manifest.json'))).toBe(true)
  if (process.platform !== 'win32') {
    const rights = (file: string) => fs.statSync(path.join(hub.root, file)).mode & 0o777
    expect([path.join('kimaki', 'cli.js'), script, 'admin-token'].map(rights)).toEqual([0o700, 0o700, 0o600])
  }
})

test('a hub that crashed does not hold its folder: its process is gone, or its pid now belongs to another process', async () => {
  const left = hubPaths(path.join(work, 'crashed'))
  initHub(left, { port: 1 })
  const owner = path.join(left.root, 'owner.pid')
  // A hub process that took the folder, as every start does first.
  const crashed = spawn(process.execPath, ['--input-type=module', '-e', CLAIM, pathToFileURL(path.resolve('src/folder-owner.ts')).href, left.root], { stdio: ['ignore', 'pipe', 'ignore'] })
  expect(String((await once(crashed.stdout!, 'data'))[0])).toMatch(/claimed/)
  // While it lives the folder is its own, though nothing answers on its port.
  await expect(restore(left, path.join(work, 'b1'), { replace: true })).rejects.toThrow(/A hub is running from .*\(pid \d+\)/)
  crashed.kill('SIGKILL')
  await once(crashed, 'exit')
  const kept = JSON.parse(fs.readFileSync(owner, 'utf8')) as { pid: number }
  expect(kept.pid).toBe(crashed.pid)
  const first = await restore(left, path.join(work, 'b1'), { replace: true })
  expect(first.moved_aside).toMatch(/crashed\.before-restore-/)
  expect(fs.existsSync(owner)).toBe(false)

  // The same file, its pid since given to a process that is no hub.
  const reused = hubPaths(path.join(work, 'reused'))
  initHub(reused, { port: 1 })
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  try {
    fs.writeFileSync(path.join(reused.root, 'owner.pid'), JSON.stringify({ ...kept, pid: other.pid }))
    expect((await restore(reused, path.join(work, 'b1'), { replace: true })).moved_aside).toMatch(/reused\.before-restore-/)
  } finally {
    other.kill()
  }
})

test('export: plain files with every channel, the owner\'s own direct messages only, and the files', async () => {
  const out = path.join(work, 'export')
  const result = await exportHub(t.config, t.paths, out)
  expect(result).toMatchObject({ messages: 22, files: 1, direct_messages: 1 })
  const all = fs.readdirSync(out, { recursive: true }).map(String)
  const text = all.filter((f) => f.endsWith('.md') || f.endsWith('.jsonl')).map((f) => fs.readFileSync(path.join(out, f), 'utf8')).join('\n')
  expect(text).toContain('hello from the owner')
  expect(text).not.toContain('just between sam and robin')
  expect(text).toContain(`line 3 for @${t.config.ownerUsername}`)
  const stored = all.find((f) => f.endsWith('notes.txt'))!
  expect(crypto.createHash('sha256').update(fs.readFileSync(path.join(out, stored))).digest('hex')).toBe(fileHash)
  await expect(exportHub(t.config, t.paths, path.join(t.paths.root, 'inside'))).rejects.toThrow(/outside the hub folder/)
})

test.skipIf(process.platform === 'win32')('uninstall with the data takes all the install script brought, and leaves a folder somebody worked in', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-leave-'))
  const before = process.env['HOME']
  process.env['HOME'] = home
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.org', ...args], { stdio: 'pipe' })
  try {
    const source = path.join(home, 'source'), repo = path.join(home, 'vocorum'), paths = hubPaths(path.join(home, '.vocorum'))
    git('init', '-q', source)
    git('-C', source, 'commit', '-q', '--allow-empty', '-m', 'one')
    git('clone', '-q', source, repo)
    const there = () => fs.readdirSync(home).sort()
    const command = path.join(home, '.local/bin/vocorum')
    const make = () => {
      for (const dir of ['.vocorum', '.vocorum-git', '.local/bin']) fs.mkdirSync(path.join(home, dir), { recursive: true })
      fs.writeFileSync(command, `#!/bin/sh\n# Written by vocorum setup.\nexec node '${path.join(repo, 'bin/vocorum.js')}' "$@"\n`)
    }
    // The hub's OpenCode is told to stop, before it is deleted; one it did not give its agent is not.
    const opencode = path.join(paths.root, 'kimaki/node_modules/@opencode/one/bin/opencode'), told = path.join(home, 'source/told')
    fs.mkdirSync(path.dirname(opencode), { recursive: true })
    fs.writeFileSync(opencode, `#!/bin/sh\necho "$@" >> '${told}'\n`, { mode: 0o755 })
    const aside = `${paths.root}.before-restore-20261224T120000`
    fs.mkdirSync(aside)
    expect((await uninstall(null, paths, { execute: true, deleteData: false, repo })).by_hand.filter((line) => line.includes(aside))).toEqual([expect.stringMatching(/^The hub that a restore moved aside: delete /)])
    fs.rmdirSync(aside)
    expect(fs.existsSync(told)).toBe(false)
    fs.writeFileSync(path.join(paths.root, 'desk.env'), `OPENCODE_PATH=${opencode}\n`)
    // One that its own word does not reach, as it is still starting, ends too; one from another folder goes on.
    const runs = (argv0: string) => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { argv0, stdio: 'ignore' })
    const starting = runs(`${opencode} serve --service`), his = runs('/elsewhere/bin/opencode serve --service'), over = once(starting, 'exit')
    await uninstall(null, paths, { execute: true, deleteData: true, repo: '/nowhere' })
    expect(fs.readFileSync(told, 'utf8')).toBe('service stop\n')
    await over
    expect(his.exitCode ?? his.signalCode).toBeNull()
    his.kill()
    make()
    // Never the services of whoever runs this test.
    expect(os.homedir()).toBe(home)
    expect((await uninstall(null, paths, { execute: false, deleteData: true, repo })).steps.map((s) => s.step)).toEqual(['command', 'data', 'programs', 'code'])
    await uninstall(null, paths, { execute: true, deleteData: false, repo })
    expect(fs.existsSync(command)).toBe(false)
    expect(there()).toEqual(['.local', '.vocorum', '.vocorum-git', 'source', 'vocorum'])
    // Something of his own is in it.
    make()
    fs.writeFileSync(path.join(repo, 'mine.txt'), 'mine')
    const left = await uninstall(null, paths, { execute: true, deleteData: true, repo })
    expect(there()).toEqual(['.local', 'source', 'vocorum'])
    expect(left.by_hand.join()).toContain(`delete ${repo}`)
    fs.rmSync(path.join(repo, 'mine.txt'))
    // One that git leaves out of its list is his too; what the install made there is not.
    fs.mkdirSync(path.join(repo, 'node_modules'))
    fs.writeFileSync(path.join(repo, 'node_modules/one.js'), '')
    fs.writeFileSync(path.join(repo, '.git/info/exclude'), 'node_modules\n.env\n')
    fs.writeFileSync(path.join(repo, '.env'), 'A=1')
    await uninstall(null, paths, { execute: true, deleteData: true, repo })
    expect(there()).toContain('vocorum')
    fs.rmSync(path.join(repo, '.env'))
    // Another checkout keeps its history in this one.
    git('-C', repo, 'worktree', 'add', '-q', '--detach', path.join(home, 'beside'))
    await uninstall(null, paths, { execute: true, deleteData: true, repo })
    expect(there()).toContain('vocorum')
    git('-C', repo, 'worktree', 'remove', path.join(home, 'beside'))
    // A version that was put off waits in the hub's folder: that one is the hub's.
    make()
    git('-C', repo, 'worktree', 'add', '-q', '--detach', path.join(paths.root, 'updates/build-0123456789ab'))
    expect((await uninstall(null, paths, { execute: false, deleteData: true, repo })).steps.map((s) => s.step)).toContain('code')
    git('-C', repo, 'commit', '-q', '--allow-empty', '-m', 'mine')
    await uninstall(null, paths, { execute: true, deleteData: true, repo })
    expect(there()).toContain('vocorum')
    git('-C', repo, 'reset', '-q', '--hard', 'HEAD~1')
    const gone = await uninstall(null, paths, { execute: true, deleteData: true, repo })
    expect(there()).toEqual(['.local', 'source'])
    expect(gone.by_hand.join()).not.toContain('This code')
  } finally {
    process.env['HOME'] = before
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('uninstall takes what our Kimaki put among the plugins of his own OpenCode, and nothing else there', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'his-opencode-')), before = process.env['OPENCODE_CONFIG_DIR'], data = process.env['XDG_DATA_HOME'], config = process.env['XDG_CONFIG_HOME'], away = path.join(home, 'config')
  process.env['OPENCODE_CONFIG_DIR'] = home
  process.env['XDG_CONFIG_HOME'] = away
  try {
    const paths = hubPaths(path.join(home, 'my hub')), programs = path.join(paths.root, 'kimaki/node_modules/kimaki/dist/plugin')
    fs.mkdirSync(programs, { recursive: true })
    process.env['XDG_DATA_HOME'] = home
    const chats = path.join(home, 'opencode'), program = path.join(paths.root, 'kimaki/node_modules/@opencode/one/bin')
    for (const dir of [chats, program]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(program, process.platform === 'win32' ? 'opencode.exe' : 'opencode'), '')
    const plugin = (name: string, text: string) => { fs.mkdirSync(path.join(home, 'plugins', name), { recursive: true }); fs.writeFileSync(path.join(home, 'plugins', name, 'index.js'), text) }
    const made = (dir: string) => `// Generated by Kimaki on bot start. Loads the plugin of the running Kimaki install.\nexport { default } from ${JSON.stringify(pathToFileURL(path.join(dir, 'index.js')).href)}\n`
    plugin('kimaki', made(programs))
    plugin('vocorum-kimaki', made(programs))
    plugin('kimaki-anthropic', made(path.join(programs, 'anthropic')))
    plugin('kimaki-of-his-own', made('/opt/kimaki/dist/plugin'))
    // Kimaki, a service, may not have been told of the folder that this shell names. A link goes, what it leads to stays.
    const usual = path.join(away, 'opencode/plugins'), led = path.join(home, 'led')
    for (const dir of [usual, led]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(led, 'index.js'), made(programs))
    fs.symlinkSync(led, path.join(usual, 'kimaki'), 'junction')
    fs.mkdirSync(path.join(usual, 'kimaki-anthropic'))
    fs.writeFileSync(path.join(usual, 'kimaki-anthropic/index.js'), `${made('/opt/kimaki/dist/plugin/anthropic')}// not ${pathToFileURL(programs).href}\n`)
    plugin('mine', 'export default {}\n')
    fs.writeFileSync(path.join(home, 'plugins', 'one.js'), 'export default {}\n')
    const there = () => fs.readdirSync(path.join(home, 'plugins')).sort()
    await uninstall(null, paths, { execute: true, deleteData: false, stopOnly: true, repo: '/nowhere' })
    expect(there()).toHaveLength(6)
    const left = await uninstall(null, paths, { execute: true, deleteData: true, repo: '/nowhere' })
    expect(there()).toEqual(['kimaki-of-his-own', 'mine', 'one.js'])
    expect([fs.readdirSync(usual), fs.readdirSync(led)]).toEqual([['kimaki-anthropic'], ['index.js']])
    expect(left.by_hand.at(-1)).toContain('restart it')
    // Its chats may be his own: they stay, and he is told where.
    expect(left.by_hand.filter((line) => line.includes(chats))).toHaveLength(1)
    expect(fs.existsSync(chats)).toBe(true)
    const again = (await uninstall(null, paths, { execute: false, deleteData: true, repo: '/nowhere' })).by_hand.join()
    expect(again).not.toContain(chats)
    expect(again).not.toContain('restart it')
    // Nor where only the one went that no other Kimaki writes to.
    fs.mkdirSync(programs, { recursive: true })
    plugin('vocorum-kimaki', made(programs))
    const own = await uninstall(null, paths, { execute: true, deleteData: true, repo: '/nowhere' })
    expect(there()).toEqual(['kimaki-of-his-own', 'mine', 'one.js'])
    expect(own.by_hand.join()).not.toContain('restart it')
  } finally {
    if (before === undefined) delete process.env['OPENCODE_CONFIG_DIR']
    else process.env['OPENCODE_CONFIG_DIR'] = before
    if (config === undefined) delete process.env['XDG_CONFIG_HOME']
    else process.env['XDG_CONFIG_HOME'] = config
    if (data === undefined) delete process.env['XDG_DATA_HOME']
    else process.env['XDG_DATA_HOME'] = data
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('uninstall lists before it acts, and keeps data unless told', async () => {
  const gone = hubPaths(path.join(work, 'restored'))
  const plan = await uninstall(null, gone, { execute: false, deleteData: true, repo: '/nowhere' })
  expect(plan.steps.find((s) => s.step === 'data')).toMatchObject({ done: false })
  expect(fs.existsSync(gone.root)).toBe(true)
  const kept = await uninstall(null, gone, { execute: true, deleteData: false, repo: '/nowhere' })
  expect(kept.steps.find((s) => s.step === 'data')?.detail).toMatch(/^kept/)
  expect(fs.existsSync(gone.root)).toBe(true)
  await uninstall(null, gone, { execute: true, deleteData: true, repo: '/nowhere' })
  expect(fs.existsSync(gone.root)).toBe(false)
  // The certificate, the passkey and Tailscale are his to undo only where a device could connect.
  expect(plan.by_hand.join(' ')).not.toMatch(/certificate|Tailscale/)
  const listener = { address: '203.0.113.7', port: 443, httpPort: null, names: ['desk.example.com'] }
  const open = await uninstall({ port: 1, privateListener: listener } as unknown as HubConfig, gone, { execute: false, deleteData: false, repo: '/nowhere' })
  expect(open.by_hand.join(' ')).toMatch(/certificate.*desk\.example\.com.*Tailscale/)
})

test('a file someone stored is in the backup whatever it is called; logs, locks and earlier backups are left out only where the hub keeps its own', async () => {
  const h = await startTestHub()
  try {
    // Names the hub uses for what a backup leaves out, given to files by a person.
    const names = ['build.log', 'server.pid', 'backups', 'updates', 'telemetry', 'notes.db-wal', 'lock-port', 'hub.db.failed']
    const stored = names.map((name, i) => ({ name, id: String(1575200000000000001n + BigInt(i)) }))
    for (const { name, id } of stored) await h.hub.attachments.save({ id, filename: name, contentType: 'text/plain', data: Buffer.from(`stored as ${name}`), uploadedBy: 'test' })
    const root = h.paths.root
    const put = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.writeFileSync(path.join(root, file), text)
    }
    // The hub's Kimaki keeps the files people sent it, and the folders its agents work in.
    put('kimaki-data/attachments/1575200000000000100/0-build.log', 'sent to an agent')
    put('kimaki-data/worktrees/abc/updates/notes.md', 'a folder of a project')
    put('kimaki-data/worktrees/abc/telemetry/lock-token', 'a file of a project')
    // What is the hub's own, and its Kimaki's own: a backup does not carry it.
    const own = ['hub.log', 'update.log', 'hub.pid', 'lingers', 'restore-on-start.json', 'telemetry/2026-12-01.jsonl', 'updates/build/readme', 'ui-differences/a-b.br', 'kimaki-data/kimaki.log', 'kimaki-data/lock-port', 'kimaki-data/lock-token']
    for (const file of own) put(file, 'own')
    const to = path.join(work, 'names')
    await backup(h.paths, to)
    const kept = (dir: string) => [
      ...stored.map(({ name, id }) => [`attachments/${id}/${name}`, `stored as ${name}`]),
      ['kimaki-data/attachments/1575200000000000100/0-build.log', 'sent to an agent'],
      ['kimaki-data/worktrees/abc/updates/notes.md', 'a folder of a project'],
      ['kimaki-data/worktrees/abc/telemetry/lock-token', 'a file of a project'],
    ].filter(([file, text]) => !fs.existsSync(path.join(dir, file!)) || fs.readFileSync(path.join(dir, file!), 'utf8') !== text).map(([file]) => file)
    expect(kept(to), 'missing from the backup').toEqual([])
    expect(own.filter((file) => fs.existsSync(path.join(to, file))), 'not part of a backup').toEqual([])
    // And all of it comes back.
    const restored = hubPaths(path.join(work, 'names-restored'))
    expect((await restore(restored, to)).problems).toEqual([])
    expect(kept(restored.root), 'missing after a restore').toEqual([])
  } finally {
    await h.cleanup()
  }
})

test('every database is copied by SQLite as one whole: what was written last is in the backup, and no side file is', async () => {
  const h = await startTestHub()
  const writers: DatabaseSync[] = []
  try {
    // A program that has its database open in write-ahead mode: its last write is in the log
    // beside the file, not in the file.
    const writer = (file: string) => {
      const db = new DatabaseSync(file)
      writers.push(db)
      db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE said (v TEXT); INSERT INTO said VALUES ('first'); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO said VALUES ('latest')")
    }
    fs.mkdirSync(path.join(h.paths.root, 'kimaki-data'))
    // An extension's database beside the hub's two, and the record the hub's Kimaki keeps of its steps.
    const databases = ['usage.db', 'kimaki-data/workspace-steps.sqlite']
    for (const file of databases) writer(path.join(h.paths.root, file))
    const to = path.join(work, 'databases')
    await backup(h.paths, to, { files: false })
    const sides = databases.flatMap((file) => ['-wal', '-shm', '-journal'].map((side) => `${file}${side}`)).filter((file) => fs.existsSync(path.join(to, file)))
    const said = (file: string) => {
      const copy = new DatabaseSync(path.join(to, file))
      try {
        return copy.prepare('SELECT v FROM said ORDER BY rowid').all().map((row) => row['v'])
      } finally {
        copy.close()
      }
    }
    expect({ sides, said: databases.map((file) => [file, said(file)]) }).toEqual({ sides: [], said: databases.map((file) => [file, ['first', 'latest']]) })
    // A file that starts as a database but is not one SQLite can read (a damaged copy someone left
    // beside the hub's own, or in its Kimaki's folder) does not stop the backup: it is kept as it is.
    const damaged = Buffer.concat([Buffer.from('SQLite format 3\0'), crypto.randomBytes(5000)])
    for (const file of ['twin.db.copy-of-march', 'kimaki-data/old.sqlite']) fs.writeFileSync(path.join(h.paths.root, file), damaged)
    const again = path.join(work, 'databases-damaged')
    await backup(h.paths, again, { files: false })
    for (const file of ['twin.db.copy-of-march', 'kimaki-data/old.sqlite']) expect(fs.readFileSync(path.join(again, file)).equals(damaged), file).toBe(true)
    // A hub without one of its two databases is not backed up as if it were whole.
    await h.hub.stop()
    fs.renameSync(h.paths.twinDb, `${h.paths.twinDb}.away`)
    await expect(backup(h.paths, path.join(work, 'no-twin'), { files: false })).rejects.toThrow(/twin\.db/)
    expect(fs.existsSync(h.paths.twinDb)).toBe(false)
    // Nor one whose own database is damaged: that is not copied as if it were sound.
    fs.writeFileSync(h.paths.twinDb, damaged)
    await expect(backup(h.paths, path.join(work, 'bad-twin'), { files: false })).rejects.toThrow(/not a database|malformed/)
    fs.renameSync(`${h.paths.twinDb}.away`, h.paths.twinDb)
  } finally {
    for (const db of writers) db.close()
    await h.cleanup()
  }
})

test('an earlier backup keeps what it held when a picture, a growing list or a file a bot saved changes afterwards; stored files still take no second place on the disk', async () => {
  const h = await startTestHub()
  try {
    const root = h.paths.root
    const png = (text: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(text)])
    const pictures = async (text: string) => {
      await h.hub.settings.setMirroredAvatar(h.config.ownerUserId, png(text))
      await h.hub.settings.setGuildIcon(h.config.guildId, png(text))
      await h.hub.machineIcons.set('desk', 'avatar', png(text), { anyName: true })
      await h.hub.community.saveEmoji(h.config.guildId, '1575300000000000001', 'wave', false, png(text))
    }
    await pictures('as it was')
    // A list a job adds lines to, over a megabyte; and a file the hub's Kimaki saved for an agent.
    fs.mkdirSync(path.join(root, 'purge'))
    fs.writeFileSync(path.join(root, 'purge', 'done-1.txt'), '1575300000000000002\n'.repeat(60_000))
    fs.mkdirSync(path.join(root, 'kimaki-data', 'attachments', '1575300000000000003'), { recursive: true })
    fs.writeFileSync(path.join(root, 'kimaki-data', 'attachments', '1575300000000000003', '0-plan.pdf'), 'as it was '.repeat(200_000))
    // A stored file with a preview, an upload that is still arriving, and a release being published.
    const data = crypto.randomBytes(20_000)
    await h.hub.attachments.save({ id: '1575300000000000004', filename: 'photo.tmp.webp', contentType: 'image/webp', data, uploadedBy: 'test' })
    const file = (...parts: string[]) => path.join(h.paths.attachments, ...parts)
    fs.mkdirSync(file('1575300000000000004', '.previews'))
    fs.writeFileSync(file('1575300000000000004', '.previews', '640.webp'), 'a preview')
    fs.writeFileSync(file('1575300000000000004', '.previews', '960.webp.1.abcd1234.tmp.webp'), 'half a prev')
    fs.mkdirSync(file('.incoming'), { recursive: true })
    fs.writeFileSync(file('.incoming', '1575300000000000005-abcdef123456'), 'half an upl')
    fs.mkdirSync(path.join(h.paths.apps, '.publish-AbCdEf'), { recursive: true })
    fs.writeFileSync(path.join(h.paths.apps, '.publish-AbCdEf', 'Vocorum.AppImage'), 'half a rel')

    const to = path.join(work, 'earlier')
    await backup(h.paths, to)
    const held = () => Object.fromEntries(fs.readdirSync(to, { recursive: true }).map(String).filter((name) => /^(media|purge|kimaki-data.attachments)\b/.test(name) && fs.statSync(path.join(to, name)).isFile()).sort().map((name) => [name, crypto.createHash('sha256').update(fs.readFileSync(path.join(to, name))).digest('hex')]))
    const before = held()
    expect(Object.keys(before)).toHaveLength(6)

    await pictures('changed since, and longer')
    fs.appendFileSync(path.join(root, 'purge', 'done-1.txt'), '1575300000000000006\n')
    fs.writeFileSync(path.join(root, 'kimaki-data', 'attachments', '1575300000000000003', '0-plan.pdf'), 'saved again')
    expect(held()).toEqual(before)

    // What never changes once it has its name is one file on the disk, in the hub and in the backup.
    if (process.platform !== 'win32') {
      for (const parts of [['1575300000000000004', 'photo.tmp.webp'], ['1575300000000000004', '.previews', '640.webp']]) expect(fs.statSync(path.join(to, 'attachments', ...parts)).ino, parts.join('/')).toBe(fs.statSync(file(...parts)).ino)
    }
    // What is still being written is no part of it.
    for (const unfinished of ['attachments/.incoming', 'attachments/1575300000000000004/.previews/960.webp.1.abcd1234.tmp.webp', 'apps/.publish-AbCdEf']) expect(fs.existsSync(path.join(to, unfinished)), unfinished).toBe(false)

    // A restored hub's pictures are its own too: changing one there leaves the backup as it was.
    const restored = hubPaths(path.join(work, 'earlier-restored'))
    expect((await restore(restored, to)).problems).toEqual([])
    fs.writeFileSync(path.join(restored.media, `avatar-${h.config.ownerUserId}.png`), png('changed in the restored hub'))
    expect(held()).toEqual(before)
  } finally {
    await h.cleanup()
  }
})

test('a backup made before pictures were copied holds them as links, and keeps them when a picture changes', async () => {
  const h = await startTestHub()
  try {
    const png = (text: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(text)])
    const pictures = async (text: string, viaTheApp: boolean) => {
      if (viaTheApp) {
        const owner = await pairedDevice(h.hub, 'laptop')
        expect((await owner.fetch('/client/me/avatar', { method: 'PUT', headers: { 'content-type': 'image/png' }, body: png(text) })).status).toBe(200)
      } else await h.hub.settings.setMirroredAvatar(h.config.ownerUserId, png(text))
      await h.hub.settings.setGuildIcon(h.config.guildId, png(text))
      await h.hub.machineIcons.set('desk', 'avatar', png(text), { anyName: true })
      await h.hub.community.saveEmoji(h.config.guildId, '1575400000000000001', 'wave', false, png(text))
    }
    await pictures('as it was', false)
    const earlier = path.join(work, 'linked-pictures')
    fs.mkdirSync(earlier)
    const names = fs.readdirSync(h.paths.media).sort()
    expect(names).toHaveLength(4)
    for (const name of names) fs.linkSync(path.join(h.paths.media, name), path.join(earlier, name))
    await pictures('changed since, and longer', false)
    await pictures('and changed in the app', true)
    expect(names.filter((name) => !fs.readFileSync(path.join(earlier, name)).equals(png('as it was'))), 'changed in the earlier backup').toEqual([])
    // The hub has the new ones, and nothing else is left in the folder.
    expect(fs.readdirSync(h.paths.media).sort()).toEqual(names)
    for (const name of names) expect(fs.readFileSync(path.join(h.paths.media, name)).equals(png('and changed in the app')), name).toBe(true)
  } finally {
    await h.cleanup()
  }
})

test('a later backup beside an earlier one holds what did not change as the same file on the disk, and copies only what did', async () => {
  const h = await startTestHub()
  try {
    const root = h.paths.root
    const saved = (...parts: string[]) => path.join(root, 'kimaki-data', 'attachments', ...parts)
    fs.mkdirSync(saved('1575400000000000001'), { recursive: true })
    fs.writeFileSync(saved('1575400000000000001', '0-same.pdf'), 'never changes '.repeat(50_000))
    fs.writeFileSync(saved('1575400000000000001', '1-again.pdf'), 'as it was '.repeat(50_000))
    // A time past the half millisecond: its copy's time is rounded up, not cut down.
    fs.utimesSync(saved('1575400000000000001', '0-same.pdf'), 1_766_000_000.0006, 1_766_000_000.0006)
    const shelf = path.join(work, 'shelf')
    const first = path.join(shelf, 'first')
    await backup(h.paths, first)
    // A file a bot saves again under the same name, after the first backup.
    fs.writeFileSync(saved('1575400000000000001', '1-again.pdf'), 'saved again, longer '.repeat(50_000))
    const second = path.join(shelf, 'second')
    await backup(h.paths, second)
    const at = (dir: string, name: string) => path.join(dir, 'kimaki-data', 'attachments', '1575400000000000001', name)
    if (process.platform !== 'win32') {
      expect(fs.statSync(at(second, '0-same.pdf')).ino).toBe(fs.statSync(at(first, '0-same.pdf')).ino)
      expect(fs.statSync(at(second, '1-again.pdf')).ino).not.toBe(fs.statSync(at(first, '1-again.pdf')).ino)
      // Never the hub's own file: it can be written again in place.
      expect(fs.statSync(at(second, '0-same.pdf')).ino).not.toBe(fs.statSync(saved('1575400000000000001', '0-same.pdf')).ino)
    }
    expect(fs.readFileSync(at(first, '1-again.pdf'), 'utf8')).toBe('as it was '.repeat(50_000))
    expect(fs.readFileSync(at(second, '1-again.pdf'), 'utf8')).toBe('saved again, longer '.repeat(50_000))
    // Each restores whole on its own, also once the other is gone.
    fs.rmSync(first, { recursive: true, force: true })
    expect((await restore(hubPaths(path.join(work, 'second-restored')), second)).problems).toEqual([])
  } finally {
    await h.cleanup()
  }
})
