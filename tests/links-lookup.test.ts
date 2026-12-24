// Which thread a session belongs to is read from Kimaki's own database: soon after a message names
// a session the hub does not know, and once for all of them, not for each edit of the message.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let device: TestDevice
let dir = ''
const THREADS = ['900000000000000101', '900000000000000102']
const session = (n: number) => `ses_${String(n).padStart(26, 'a')}`

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(process.env['TMPDIR'] ?? '/tmp', 'kimaki-'))
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', dir)
  const db = new DatabaseSync(path.join(dir, 'kimaki.db'))
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE thread_sessions (thread_id TEXT PRIMARY KEY, session_id TEXT)')
  db.close()
  t = await startTestHub()
  device = await pairedDevice(t.hub)
  const channel = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'work', type: 0 })).id
  for (const id of THREADS) await t.hub.twin.mirrorChannel({ id, guildId: t.config.guildId, type: 11, name: id, parentId: channel })
  await t.hub.sessions.links.whenReady()
})
afterEach(() => void vi.restoreAllMocks())
afterAll(async () => {
  await t?.cleanup()
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

const say = (thread: string, content: string) => t.hub.twin.simulateUserMessage({ channelId: thread, userId: t.config.botUserId, content })
// How often Kimaki's database is looked for: once for each look.
function looks() {
  let n = 0
  const open = fs.openSync
  vi.spyOn(fs, 'openSync').mockImplementation((file, ...how) => {
    if (String(file) === path.join(dir, 'kimaki.db')) n++
    return open(file, ...how)
  })
  return () => n
}
const linked = async (thread: string) => (await device.json<{ links: Array<{ id: string }> }>(`/client/channels/${thread}/links`)).links.map((l) => l.id)

test('a message that names a session of another machine costs one look, however often it is edited', async () => {
  const count = looks()
  const { id } = await say(THREADS[0]!, `asked ${session(1)}`)
  for (let i = 0; i < 20; i++) await t.hub.twin.prisma.message.update({ where: { id }, data: { content: `asked ${session(1)} ${i}` } }).then(() => t.hub.sessions.links.observe('MESSAGE_UPDATE', { id, channel_id: THREADS[0], content: `asked ${session(1)} ${i}` }))
  await new Promise((resolve) => setTimeout(resolve, 3500))
  expect(count()).toBe(1)
  await say(THREADS[0]!, `asked ${session(1)} again`)
  await new Promise((resolve) => setTimeout(resolve, 3500))
  expect(count()).toBe(1)
}, 20_000)

test('a session that has just started here is found, and its thread is linked', async () => {
  await say(THREADS[0]!, `started ${session(2)}`)
  const db = new DatabaseSync(path.join(dir, 'kimaki.db'))
  db.prepare('INSERT INTO thread_sessions VALUES (?, ?)').run(THREADS[1]!, session(2))
  db.close()
  expect(await linked(THREADS[0]!)).toEqual([])
  await waitFor(async () => (await linked(THREADS[0]!)).join() === THREADS[1])
  expect(t.hub.sessions.links.threadOf(session(2))).toBe(THREADS[1])
})
