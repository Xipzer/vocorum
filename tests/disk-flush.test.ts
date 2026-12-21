// The hub's writes reach the disk together, off the thread that serves everyone (log-sync.ts). What
// must hold all the same: nobody is told of a write that a power cut could still take back.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { LogSync, settled } from 'discord-digital-twin/src/log-sync'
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

test('a disk that refuses is not answered as saved, and sending again makes one message', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const refuse = vi.spyOn(fs, 'fdatasync').mockImplementation(((_fd: number, done: (error: Error | null) => void) => void setImmediate(() => done(Object.assign(new Error('EIO'), { code: 'EIO' })))) as typeof fs.fdatasync)
  const before = heard.length
  expect((await say('once', '7002')).status).toBeGreaterThanOrEqual(500)
  expect((await post('once too', '7003')).status).toBeGreaterThanOrEqual(500)
  expect(heard.length).toBe(before)
  refuse.mockRestore()
  expect((await say('once', '7002')).status).toBe(200)
  expect((await post('once too', '7003')).status).toBe(200)
  await waitFor(() => heard.length === before + 2)
  expect([await written('once'), await written('once too')]).toEqual([1, 1])
})

test('a commit made during a flush waits for the next one, and one inside a transaction for its end', async () => {
  const file = path.join(t.paths.root, 'apart.db')
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  const opened = vi.spyOn(fs, 'openSync')
  const log = LogSync.start(db, file)!
  const own = opened.mock.results[0]!.value as number
  const write = (sql: string) => (db.exec(sql), log.ran(sql))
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

test('a database that is not in WAL mode, or in memory, waits for the disk in each write as before', () => {
  const file = path.join(t.paths.root, 'plain.db')
  const db = new DatabaseSync(file)
  expect(LogSync.start(db, file)).toBeNull()
  expect(db.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 2 })
  db.close()
  const memory = new DatabaseSync(':memory:')
  expect(LogSync.start(memory, ':memory:')).toBeNull()
  memory.close()
})
