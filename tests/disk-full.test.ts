// A disk without room: SQLite's own refusal, brought about with a database that may not grow.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { SqliteDb } from '../src/sqlite.ts'
import { diskFull } from '../src/disk-room.ts'
import { reasonFor, reasonOf } from '../web/src/failure.ts'
import { localMachine } from '../src/connect-machine.ts'
import { fetchPrograms, ownPrograms } from '../src/kimaki-setup.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let phone: TestDevice

beforeAll(async () => {
  t = await startTestHub()
  phone = await pairedDevice(t.hub)
})
afterAll(() => t.cleanup())

test('a message that finds the disk full says so, and goes once there is room', async () => {
  const db = t.hub.twin.prisma
  const { id } = await db.channel.findFirstOrThrow({ where: { name: 'general', type: 0 } })
  const say = (content: string) => phone.fetch(`/client/channels/${id}/messages`, { method: 'POST', json: { content } })
  await db.$queryRawUnsafe('PRAGMA max_page_count = 1')
  let refused: Response | undefined
  for (let i = 0; i < 40 && !refused; i++) { const r = await say('x'.repeat(8000)); if (!r.ok) refused = r }
  expect(refused?.status).toBe(507)
  const { error, reason } = await refused!.json() as { error: string; reason: string }
  expect(reason).toBe('disk_full')
  // What the app reads out of it is the sentence itself.
  expect(reasonOf(Object.assign(new Error(error), { status: 507 }))).toBe('The disk of the hub’s computer is full. Free some space there, then try again.')
  // And what the sheet of the unsent message says under "Message failed to send".
  expect(reasonFor(error)).toBe('The disk of the hub’s computer is full.')
  await db.$queryRawUnsafe('PRAGMA max_page_count = 1000000')
  expect((await say('there is room')).ok).toBe(true)
})

test('who only reads is let in with a full disk, also when his last visit cannot be noted', async () => {
  const db = (t.hub.store as unknown as { db: SqliteDb }).db
  await db.execute('UPDATE devices SET last_seen_at = 1')
  const write = vi.spyOn(db, 'executeHere').mockRejectedValue(Object.assign(new Error('database or disk is full'), { errcode: 13 }))
  try { expect((await phone.fetch('/client/state')).status).toBe(200) } finally { write.mockRestore() }
})

test('what SQLite and the file system say of a full disk is known, and nothing else is taken for it', async () => {
  const db = new SqliteDb(':memory:')
  await db.execute('CREATE TABLE a (b)')
  await db.execute('PRAGMA max_page_count = 1')
  const said = await db.execute({ sql: 'INSERT INTO a VALUES (?)', args: ['x'.repeat(100_000)] }).catch((error: unknown) => error)
  expect(diskFull(said)).toBe(true)
  expect(diskFull(new Error('saving', { cause: Object.assign(new Error('write'), { code: 'ENOSPC' }) }))).toBe(true)
  expect(diskFull(Object.assign(new Error('UNIQUE constraint failed'), { errcode: 2067 }))).toBe(false)
  expect(diskFull(undefined)).toBe(false)
})

// It went on until npm had filled the disk, and the app then said to look at the internet connection.
test('an agent that does not fit is not downloaded, and what an earlier try left counts', async () => {
  const room = vi.spyOn(fs, 'statfsSync').mockReturnValue({ bavail: 300_000, bsize: 1000 } as never)
  const PATH = process.env['PATH']
  process.env['PATH'] = '/usr/bin:/bin'
  const short = async () => (await localMachine(t.paths, true, await t.hub.sessions.computers())).short
  const part = `${ownPrograms(t.paths)}.part`
  try {
    expect(await short()).toEqual({ freeMb: 300, needMb: 790 })
    await expect(fetchPrograms(t.paths)).rejects.toThrow(/not enough space .* need 790 MB, and 300 MB are free/)
    expect(fs.existsSync(part)).toBe(false)
    fs.mkdirSync(part)
    fs.writeFileSync(path.join(part, 'come-in'), '')
    fs.truncateSync(path.join(part, 'come-in'), 500e6)
    expect(await short()).toBeNull()
  } finally {
    room.mockRestore()
    process.env['PATH'] = PATH
    fs.rmSync(part, { recursive: true, force: true })
  }
})
