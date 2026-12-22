// Searches and the cleaning of the databases' logs run on a second thread (aside.ts), so that a
// long one holds nobody else up. Without that thread the hub does the work itself.
import fs from 'node:fs'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { settled } from 'discord-digital-twin/src/log-sync'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let device: TestDevice
let channel = ''

beforeAll(async () => {
  t = await startTestHub()
  device = await pairedDevice(t.hub)
  channel = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'work', type: 0 })).id
  for (const content of ['the build is green', 'the build failed twice', 'lunch']) await t.hub.twin.simulateUserMessage({ channelId: channel, userId: t.config.botUserId, content })
})
afterEach(() => void vi.restoreAllMocks())
afterAll(() => t?.cleanup())

type Found = { total: number; results: Array<{ message: { content: string } }> }
const search = (q: string) => device.json<Found>(`/client/search?q=${encodeURIComponent(q)}`)
const words = (found: Found) => found.results.map((r) => r.message.content)

// What the thread that serves everyone reads from the word index.
function readsHere() {
  const here: string[] = []
  const all = StatementSync.prototype.all
  vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync, ...args) {
    if (/message_fts.*MATCH|FROM message_index (i )?WHERE/s.test(this.sourceSQL)) here.push(this.sourceSQL)
    return all.apply(this, args)
  })
  return here
}

test('a search reads the index on the second thread, and finds what was just written', async () => {
  const here = readsHere()
  expect(words(await search('build'))).toEqual(['the build failed twice', 'the build is green'])
  await t.hub.twin.simulateUserMessage({ channelId: channel, userId: t.config.botUserId, content: 'a third build' })
  expect(words(await search('build'))).toEqual(['a third build', 'the build failed twice', 'the build is green'])
  expect(words(await search('from:me'))).toEqual([])
  expect(here).toEqual([])
})

test('when that thread ends in the middle, the search is still answered, and the next one starts it again', async () => {
  const post = Worker.prototype.postMessage
  const cut = vi.spyOn(Worker.prototype, 'postMessage').mockImplementationOnce(function (this: Worker, ...args) {
    void this.terminate()
    return post.apply(this, args)
  })
  const here = readsHere()
  expect(words(await search('failed'))).toEqual(['the build failed twice'])
  expect(cut).toHaveBeenCalled()
  expect(here.length).toBeGreaterThan(0)
  here.length = 0
  expect(words(await search('lunch'))).toEqual(['lunch'])
  expect(here).toEqual([])
})

test('the log is folded into the file beside the hub, not in a write', async () => {
  const before = fs.statSync(t.paths.hubDb).size
  const line = 'x'.repeat(4000)
  await t.hub.store.db.execute('CREATE TABLE filler (n INTEGER PRIMARY KEY, line TEXT)')
  for (let i = 0; i < 150; i++) await t.hub.store.db.execute({ sql: 'INSERT INTO filler (line) VALUES (?)', args: [line] })
  // Far below the 8000 pages at which a write would do it itself.
  await settled()
  await waitFor(() => fs.statSync(t.paths.hubDb).size > before + 100 * 4096)
})

test('a stopped hub leaves whole files and no log: the second thread let go of them first', async () => {
  const own = await startTestHub()
  const him = await pairedDevice(own.hub)
  expect((await him.json<Found>('/client/search?q=nothing')).total).toBe(0)
  await own.hub.stop()
  for (const file of [own.paths.hubDb, own.paths.twinDb]) {
    expect(fs.existsSync(`${file}-wal`)).toBe(false)
    const db = new DatabaseSync(file, { readOnly: true })
    expect(db.prepare('PRAGMA quick_check').get()).toEqual({ quick_check: 'ok' })
    db.close()
  }
  fs.rmSync(own.paths.root, { recursive: true, force: true })
})
