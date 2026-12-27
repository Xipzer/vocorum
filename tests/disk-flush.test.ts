// The hub's writes reach the disk together, off the thread that serves everyone (log-sync.ts). What
// must hold all the same: nobody is told of a write that a power cut could still take back.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { LogSync, onRefused, settled } from 'discord-digital-twin/src/log-sync'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let device: TestDevice
let token = ''
let channel = ''
const heard: string[] = []
let socket: WebSocket
const real = fs.fdatasync

beforeAll(async () => {
  t = await startTestHub()
  device = await pairedDevice(t.hub)
  const bot = await t.hub.store.addBot('desk')
  await t.hub.reload()
  token = `${bot.clientId}:${bot.secret}`
  channel = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'work', type: 0 })).id
  socket = new WebSocket(`${t.hub.localUrl.replace('http', 'ws')}/client/events`, { headers: { 'tailscale-user-login': LOGIN, origin: t.origin(), cookie: device.cookie! } })
  await new Promise<void>((resolve, reject) => socket.on('error', reject).on('message', (raw) => {
    const frame = JSON.parse(String(raw)) as { t: string; d: { content?: string } }
    if (frame.t === 'HELLO') resolve()
    if (frame.t === 'MESSAGE_CREATE') heard.push(frame.d.content ?? '')
  }))
  await settled()
})
afterEach(() => void vi.restoreAllMocks())
afterAll(async () => {
  socket?.close()
  await t?.cleanup()
})

const post = (content: string, nonce?: string) => fetch(`${t.hub.localUrl}/api/v10/channels/${channel}/messages`, {
  method: 'POST',
  headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ content, ...(nonce && { nonce, enforce_nonce: true }) }),
})
const say = (content: string, nonce: string) => device.fetch(`/client/channels/${channel}/messages`, { method: 'POST', json: { content, nonce, enforce_nonce: true } })
// The hub's own database is flushed at the same time: what counts here is the messages' log alone.
const isMessages = (fd: number) => fs.fstatSync(fd).ino === fs.statSync(`${t.paths.twinDb}-wal`).ino
const written = async (content: string) => (await t.hub.twin.prisma.message.count({ where: { channelId: channel, content } }))

// A disk that takes as long as the test says.
function slowDisk() {
  const waiting: Array<() => void> = []
  let open = false
  vi.spyOn(fs, 'fdatasync').mockImplementation(((fd: number, done: (error: Error | null) => void) => {
    const go = () => real(fd, done)
    if (open) go()
    else waiting.push(go)
  }) as typeof fs.fdatasync)
  return { waiting, release: () => { open = true; for (const go of waiting.splice(0)) go() } }
}

test('while the disk is slow the hub serves everyone else, and says nothing of what is not on it yet', async () => {
  const disk = slowDisk()
  const answered: number[] = []
  const all = [...Array.from({ length: 6 }, (_, i) => post(`from the bot ${i}`)), say('from him', '7001')].map((sent) => sent.then((r) => answered.push(r.status)))
  await waitFor(async () => (await written('from him')) === 1 && (await written('from the bot 5')) === 1)
  // Seven messages are written and one flush is on its way. A read is answered meanwhile.
  expect((await device.fetch('/client/overview')).status).toBe(200)
  expect(disk.waiting.length).toBeGreaterThan(0)
  expect(answered).toEqual([])
  expect(heard).toEqual([])
  disk.release()
  await Promise.all(all)
  expect(answered).toEqual(Array(7).fill(200))
  await waitFor(() => heard.length === 7)
})

test('what was answered survives a power cut: only flushed bytes are left', async () => {
  // The disk as the last finished flush left it. Everything written since is gone with the power.
  const dir = fs.mkdtempSync(path.join(t.paths.root, 'cut-'))
  const image = path.join(dir, 'twin.db')
  const keep = () => { for (const end of ['', '-wal']) fs.copyFileSync(`${t.paths.twinDb}${end}`, `${image}.next${end}`) }
  const commit = () => { for (const end of ['', '-wal']) fs.renameSync(`${image}.next${end}`, `${image}${end}`) }
  vi.spyOn(fs, 'fdatasync').mockImplementation(((fd: number, done: (error: Error | null) => void) => {
    if (!isMessages(fd)) return real(fd, done)
    keep()
    real(fd, (error) => { commit(); done(error) })
  }) as typeof fs.fdatasync)
  for (let i = 0; i < 5; i++) {
    const { id } = (await (await post(`kept ${i}`)).json()) as { id: string }
    const left = path.join(dir, `after-${i}.db`)
    for (const end of ['', '-wal']) fs.copyFileSync(`${image}${end}`, `${left}${end}`)
    const db = new DatabaseSync(left)
    expect(db.prepare('SELECT content FROM Message WHERE id = ?').get(id)).toEqual({ content: `kept ${i}` })
    db.close()
  }
})

// A machine's bot is also what writes the copy on Discord.
test('a burst is confirmed only from flushed bytes, and no app, bot or phone hears of a message before', async () => {
  // Who hears, and what the last finished flush had left on the disk when they did.
  const dir = fs.mkdtempSync(path.join(t.paths.root, 'burst-'))
  const image = path.join(dir, 'twin.db')
  let inFlight = 0
  vi.spyOn(fs, 'fdatasync').mockImplementation(((fd: number, done: (error: Error | null) => void) => {
    if (!isMessages(fd)) return real(fd, done)
    const n = inFlight++
    for (const end of ['', '-wal']) fs.copyFileSync(`${t.paths.twinDb}${end}`, `${image}.${n}${end}`)
    setTimeout(() => real(fd, (error) => {
      for (const end of ['', '-wal']) fs.renameSync(`${image}.${n}${end}`, `${image}${end}`)
      done(error)
    }), 20)
  }) as typeof fs.fdatasync)
  const kept = (content: string) => {
    const left = path.join(dir, `seen-${Math.random()}.db`)
    for (const end of ['', '-wal']) fs.copyFileSync(`${image}${end}`, `${left}${end}`)
    const db = new DatabaseSync(left)
    const row = db.prepare('SELECT 1 AS yes FROM Message WHERE content = ?').get(content)
    db.close()
    return Boolean(row)
  }
  const early: string[] = []
  const told = new Set<string>()
  const hears = (who: string, content: string) => {
    if (!content.startsWith('burst')) return
    told.add(who)
    if (!kept(content)) early.push(`${who}: ${content}`)
  }
  const { Client, GatewayIntentBits } = await import('discord.js')
  const other = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } })
  await other.login(token)
  await waitFor(() => other.isReady())
  other.on('messageCreate', (m) => hears('bot', m.content))
  socket.on('message', (raw) => {
    const frame = JSON.parse(String(raw)) as { t: string; d: { content?: string } }
    if (frame.t === 'MESSAGE_CREATE') hears('app', frame.d.content ?? '')
  })
  const alerts = vi.spyOn(t.hub.notifications as unknown as { onMessage(m: { content?: string }): Promise<void> }, 'onMessage').mockImplementation(async (m) => hears('phone', m.content ?? ''))
  try {
    await Promise.all(Array.from({ length: 30 }, async (_, i) => {
      const content = `burst ${i}`
      expect((await (i % 2 ? post(content) : say(content, String(7100 + i)))).status).toBe(200)
      if (!kept(content)) early.push(`answer: ${content}`)
    }))
    await waitFor(() => told.size === 3)
    expect(early).toEqual([])
  } finally {
    alerts.mockRestore()
    await other.destroy()
  }
})

// One database of its own with its log, as the hub's two have.
function apart(name: string) {
  const file = path.join(t.paths.root, name)
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  const opened = vi.spyOn(fs, 'openSync')
  const log = LogSync.start(db, file, () => {})!
  const own = opened.mock.results[0]!.value as number
  opened.mockRestore()
  return { file, db, log, own, write: (sql: string) => (db.exec(sql), log.ran(sql)) }
}

test('once a disk has refused, a flush that succeeds proves nothing: no write is called saved until the log was read again', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { file, db, log, own, write } = apart('refused.db')
  const refused: Error[] = []
  const off = onRefused((error) => refused.push(error))
  write('CREATE TABLE a (n)')
  await log.settled()
  // Refused once, and every flush after it succeeds, as Linux answers when it dropped the bytes.
  let left = 1
  vi.spyOn(fs, 'fdatasync').mockImplementation(((fd: number, done: (error: Error | null) => void) => (fd === own && left-- > 0 ? void setImmediate(() => done(Object.assign(new Error('EIO'), { code: 'EIO' }))) : real(fd, done))) as typeof fs.fdatasync)
  write('INSERT INTO a VALUES (1)')
  const first = log.settled(), beside = log.settled()
  await expect(first).rejects.toThrow('nothing is saved until the hub starts again')
  await expect(beside).rejects.toThrow('nothing is saved')
  write('INSERT INTO a VALUES (2)')
  await expect(log.settled()).rejects.toThrow('nothing is saved')
  expect(refused).toHaveLength(1)
  expect(said).toHaveBeenCalledTimes(1)
  // Its log is not folded into the database on the way out: that would trust it.
  expect(log.close()).toBe(false)
  expect(fs.statSync(`${file}-wal`).size).toBeGreaterThan(0)
  off()

  // The next start reads the log with its checksums. Here the disk lost the end of it.
  const again = path.join(t.paths.root, 'again.db')
  for (const end of ['', '-wal']) fs.copyFileSync(`${file}${end}`, `${again}${end}`)
  const wal = fs.openSync(`${again}-wal`, 'r+')
  fs.writeSync(wal, Buffer.alloc(100, 7), 0, 100, fs.statSync(`${again}-wal`).size - 100)
  fs.closeSync(wal)
  const next = new DatabaseSync(again)
  const synced = vi.spyOn(fs, 'fdatasync')
  const log2 = LogSync.start(next, again, () => {})!
  // What is whole is in the database now, on the disk, and the log begins again.
  expect(next.prepare('SELECT n FROM a').all()).toEqual([{ n: 1 }])
  // (Its head and one page, the first commit, which changes nothing.)
  expect(fs.statSync(`${again}-wal`).size).toBe(32 + 24 + 4096)
  next.exec('INSERT INTO a VALUES (3)')
  log2.ran('INSERT INTO a VALUES (3)')
  await log2.settled()
  expect(synced).toHaveBeenCalled()
  expect(log2.close()).toBe(true)
  next.close()
})

test('a hub whose disk refused answers no write as saved, tells nobody of it, and starts again with one of each message', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let asked = 0
  const off = onRefused(() => asked++)
  const refuse = vi.spyOn(fs, 'fdatasync').mockImplementation(((_fd: number, done: (error: Error | null) => void) => void setImmediate(() => done(Object.assign(new Error('EIO'), { code: 'EIO' })))) as typeof fs.fdatasync)
  const before = heard.length
  expect((await say('once', '7002')).status).toBeGreaterThanOrEqual(500)
  expect((await post('once too', '7003')).status).toBeGreaterThanOrEqual(500)
  // The disk answers again: it does not say what became of the first writes.
  refuse.mockRestore()
  expect((await say('once', '7002')).status).toBeGreaterThanOrEqual(500)
  expect((await post('once too', '7003')).status).toBeGreaterThanOrEqual(500)
  expect((await say('a new one', '7004')).status).toBeGreaterThanOrEqual(500)
  expect((await device.fetch('/client/overview')).status).toBe(200)
  expect(heard.length).toBe(before)
  expect(asked).toBeGreaterThan(0)
  off()

  // As its service manager does: stopped without closing the databases, and started on the same files.
  const { port } = t.hub
  await t.hub.stop()
  const { Hub } = await import('../src/hub.ts')
  t.hub = new Hub({ paths: t.paths, config: t.config, port })
  await t.hub.start()
  ;(device as unknown as { hub: typeof t.hub }).hub = t.hub
  expect((await say('once', '7002')).status).toBe(200)
  expect((await post('once too', '7003')).status).toBe(200)
  expect([await written('once'), await written('once too')]).toEqual([1, 1])
})

test('a commit made during a flush waits for the next one, and one inside a transaction for its end', async () => {
  const { db, log, own, write } = apart('apart.db')
  const flushes: Array<() => void> = []
  // This log's flushes alone: the hub beside it goes on with its own.
  vi.spyOn(fs, 'fdatasync').mockImplementation(((fd: number, done: (error: Error | null) => void) => (fd === own ? void flushes.push(() => done(null)) : real(fd, done))) as typeof fs.fdatasync)
  const done: string[] = []
  write('CREATE TABLE a (n)')
  void log.settled().then(() => done.push('first'))
  write('INSERT INTO a VALUES (1)')
  void log.settled().then(() => done.push('second'))
  expect(flushes).toHaveLength(1)
  flushes.shift()!()
  await waitFor(() => flushes.length === 1)
  expect(done).toEqual(['first'])
  // Nothing is owed for what is not committed yet: the commit itself is.
  write('BEGIN')
  write('INSERT INTO a VALUES (2)')
  flushes.shift()!()
  await waitFor(() => done.length === 2)
  await log.settled()
  expect(flushes).toHaveLength(0)
  write('COMMIT')
  const last = log.settled().then(() => done.push('third'))
  expect(flushes).toHaveLength(1)
  flushes.shift()!()
  await last
  expect(done).toEqual(['first', 'second', 'third'])
  // Closing leaves nothing behind that no flush covered.
  const now = vi.spyOn(fs, 'fdatasyncSync')
  write('INSERT INTO a VALUES (3)')
  log.close()
  expect(now).toHaveBeenCalledWith(own)
  db.close()
})

test('a database that closes while one flush runs and a write waits for the next has kept both, and no disk refused', async () => {
  const { db, log, own, write } = apart('closing.db')
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const refused: Error[] = []
  const off = onRefused((error) => refused.push(error))
  const flushes: Array<() => void> = []
  vi.spyOn(fs, 'fdatasync').mockImplementation(((fd: number, done: (error: Error | null) => void) => (fd === own ? void flushes.push(() => real(fd, done)) : real(fd, done))) as typeof fs.fdatasync)
  write('CREATE TABLE a (n)')
  const first = log.settled()
  write('INSERT INTO a VALUES (1)')
  const second = log.settled()
  // Closing covers the second write itself: nothing is left for a flush after it, whose file is closed by then.
  expect(log.close()).toBe(true)
  expect(flushes).toHaveLength(1)
  flushes.shift()!()
  await first
  await Promise.race([second, new Promise((_, reject) => setTimeout(() => reject(new Error('still waits for a flush')), 1000))])
  expect(flushes).toHaveLength(0)
  expect([refused, said.mock.calls]).toEqual([[], []])
  off()
  db.close()
})

test('a start after an ordinary stop waits for no disk itself, and says nothing is kept before the log\'s name is', async () => {
  const one = apart('ordinary.db')
  one.write('CREATE TABLE a (n)')
  await one.log.settled()
  expect(one.log.close()).toBe(true)
  one.db.close()
  expect(fs.existsSync(`${one.file}-wal`)).toBe(false)

  const waits = (['fsyncSync', 'fdatasyncSync'] as const).map((name) => vi.spyOn(fs, name))
  let named = () => {}
  const name = new Promise<void>((resolve) => { named = resolve }), open = fs.promises.open
  vi.spyOn(fs.promises, 'open').mockImplementation(async (at, ...rest) => {
    const dir = await open(at, ...rest), sync = dir.sync.bind(dir)
    if (at === t.paths.root) dir.sync = async () => (await name, sync())
    return dir
  })
  const next = new DatabaseSync(one.file)
  next.exec('PRAGMA user_version = 7')
  const other = new DatabaseSync(one.file)
  next.close()
  other.exec('PRAGMA journal_mode = WAL')
  const log = LogSync.start(other, one.file, () => {})!
  expect(other.prepare('PRAGMA user_version').get()).toEqual({ user_version: 7 })
  expect(other.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 1 })
  other.exec('INSERT INTO a VALUES (1)')
  log.ran('INSERT INTO a VALUES (1)')
  let kept = false
  const settling = log.settled().then(() => { kept = true })
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(kept).toBe(false)
  named()
  await settling
  for (const wait of waits) expect(wait).not.toHaveBeenCalled()
  expect(log.close()).toBe(true)
  other.close()
})

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder that may be used but not listed is no disk that refuses', async () => {
  const dir = path.join(t.paths.root, 'closed'), file = path.join(dir, 'a.db')
  fs.mkdirSync(dir)
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE a (n)')
  fs.chmodSync(dir, 0o300)
  try {
    for (const flushed of [true, false]) {
      const log = LogSync.start(db, file, () => {})!
      db.exec('INSERT INTO a VALUES (1)')
      log.ran('INSERT INTO a VALUES (1)')
      if (flushed) await log.settled()
      expect(log.close()).toBe(true)
    }
  } finally {
    fs.chmodSync(dir, 0o700)
    db.close()
  }
})

test('a database that is not in WAL mode, or in memory, waits for the disk in each write as before', () => {
  const file = path.join(t.paths.root, 'plain.db')
  const db = new DatabaseSync(file)
  expect(LogSync.start(db, file, () => {})).toBeNull()
  expect(db.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 2 })
  db.close()
  const memory = new DatabaseSync(':memory:')
  expect(LogSync.start(memory, ':memory:', () => {})).toBeNull()
  memory.close()
})

test('a start beside a copy writes what a refused disk may have dropped once more, before anything new is saved', async () => {
  const { file, log, write } = apart('left.db')
  write('CREATE TABLE a (n)')
  write('INSERT INTO a VALUES (1)')
  const again = path.join(t.paths.root, 'left-again.db')
  for (const end of ['', '-wal']) fs.copyFileSync(`${file}${end}`, `${again}${end}`)
  log.close()
  const left = fs.readFileSync(`${again}-wal`)
  expect(left.length).toBeGreaterThan(0)

  const db = new DatabaseSync(again)
  const reader = new DatabaseSync(again, { readOnly: true })
  reader.exec('BEGIN')
  reader.prepare('SELECT count(*) FROM a').get()
  const wrote: Buffer[] = []
  const order: string[] = []
  const write_ = fs.writeSync, sync = fs.fdatasyncSync
  vi.spyOn(fs, 'writeSync').mockImplementation(((fd: number, bytes: Buffer, from: number, length: number, at: number) => (order.push('write'), wrote.push(Buffer.from(bytes.subarray(from, from + length))), write_(fd, bytes, from, length, at))) as typeof fs.writeSync)
  vi.spyOn(fs, 'fdatasyncSync').mockImplementation((fd) => (order.push('flush'), sync(fd)))
  let late: LogSync | null = null
  expect(LogSync.start(db, again, (it) => { late = it })).toBeNull()
  expect(Buffer.concat(wrote).equals(left)).toBe(true)
  expect(order.at(-1)).toBe('flush')
  // Each write waits for the disk by itself meanwhile, however long the copy reads.
  expect(db.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 2 })
  db.exec('INSERT INTO a VALUES (2)')
  await new Promise((done) => setTimeout(done, 2500))
  expect(late).toBeNull()
  expect(db.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 2 })
  expect(wrote).toHaveLength(1)
  reader.close()
  await waitFor(() => late !== null, { timeout: 5000 })
  expect(db.prepare('SELECT n FROM a').all()).toEqual([{ n: 1 }, { n: 2 }])
  ;(late as unknown as LogSync).close()
  db.close()
})

test('a start beside a copy does not begin when the disk refuses what an earlier run left once more', async () => {
  const { file, log, write } = apart('twice.db')
  write('CREATE TABLE a (n)')
  const again = path.join(t.paths.root, 'twice-again.db')
  for (const end of ['', '-wal']) fs.copyFileSync(`${file}${end}`, `${again}${end}`)
  log.close()
  const db = new DatabaseSync(again)
  const reader = new DatabaseSync(again, { readOnly: true })
  reader.exec('BEGIN')
  reader.prepare('SELECT count(*) FROM a').get()
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(fs, 'fdatasyncSync').mockImplementation(() => { throw Object.assign(new Error('EIO: i/o error, fdatasync'), { code: 'EIO' }) })
  const refused: Error[] = []
  const off = onRefused((error) => refused.push(error))
  expect(() => LogSync.start(db, again, () => {})).toThrow(/The disk refused to keep twice-again.db/)
  off()
  expect(refused.map((error) => (error.cause as Error).message)).toEqual(['EIO: i/o error, fdatasync'])
  expect(said).toHaveBeenCalledTimes(1)
  // Its log is not folded into the database either.
  expect(db.prepare('PRAGMA wal_autocheckpoint').get()).toEqual({ wal_autocheckpoint: 0 })
  expect(db.isTransaction).toBe(false)
  reader.close()
})

test('a start that cannot fold what was left into its database makes sure of the log first, and ends when the disk refuses that', () => {
  const { file, log, write } = apart('unfolded.db')
  write('CREATE TABLE a (n)')
  const copies = ['kept.db', 'gone.db'].map((name) => path.join(t.paths.root, name))
  for (const copy of copies) for (const end of ['', '-wal']) fs.copyFileSync(`${file}${end}`, `${copy}${end}`)
  log.close()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const real = DatabaseSync.prototype.prepare
  vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string, ...rest) {
    if (sql.includes('wal_checkpoint')) throw Object.assign(new Error('disk I/O error'), { code: 'ERR_SQLITE_ERROR', errcode: 1034 })
    return real.call(this, sql, ...rest)
  })
  const refused: Error[] = [], order: string[] = []
  const off = onRefused((error) => refused.push(error))
  const write_ = fs.writeSync, sync = fs.fdatasyncSync
  vi.spyOn(fs, 'writeSync').mockImplementation(((...a: Parameters<typeof fs.writeSync>) => (order.push('write'), write_(...a))) as typeof fs.writeSync)
  const flush = vi.spyOn(fs, 'fdatasyncSync').mockImplementation((fd) => (order.push('flush'), sync(fd)))
  const [kept, gone] = copies.map((copy) => new DatabaseSync(copy)) as [DatabaseSync, DatabaseSync]
  // The log took it: the hub goes on, and each write waits for the disk by itself.
  expect(LogSync.start(kept, copies[0]!, () => {})).toBeNull()
  expect(order).toEqual(['write', 'flush'])
  expect(kept.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 2 })
  expect(refused).toEqual([])
  flush.mockImplementation(() => { throw Object.assign(new Error('EIO: i/o error, fdatasync'), { code: 'EIO' }) })
  expect(() => LogSync.start(gone, copies[1]!, () => {})).toThrow(/The disk refused to keep gone.db/)
  expect(refused).toHaveLength(1)
  off()
  kept.close()
})

test('a start does not wait for a copy that is reading the databases, and flushes together once it is done', async () => {
  const { Hub } = await import('../src/hub.ts')
  // A copy holds up only a log with something in it: when its last commit was just cleaned away, nothing waits.
  expect((await say('in the log', '7009')).status).toBe(200)
  const readers = [t.paths.hubDb, t.paths.twinDb].map((file) => new DatabaseSync(file, { readOnly: true }))
  for (const reader of readers) {
    reader.exec('BEGIN')
    reader.prepare('SELECT count(*) FROM sqlite_schema').get()
  }
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { port } = t.hub
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port })
  const began = performance.now()
  await t.hub.start()
  expect(performance.now() - began).toBeLessThan(4000)
  ;(device as unknown as { hub: typeof t.hub }).hub = t.hub
  const flushed = vi.spyOn(fs, 'fdatasync')
  // Until then each write waits for the disk by itself, and is answered as ever.
  expect((await say('while a copy reads', '7010')).status).toBe(200)
  expect(flushed).not.toHaveBeenCalled()
  for (const reader of readers) reader.close()
  let n = 0
  await waitFor(async () => {
    expect((await say(`after ${++n}`, String(7100_000 + n))).status).toBe(200)
    return flushed.mock.calls.length > 1
  }, { timeout: 10_000 })
  expect(said.mock.calls.map(String)).toEqual([])
})
