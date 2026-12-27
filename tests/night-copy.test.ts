// The hub's own backup each night, with the real restic on a made-up hub: what is in it, what a second night costs, a
// drive that is away, a full disk, a job that is killed, and the way back.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createClient } from '@libsql/client'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { addStored, night, restore } from '../src/backup.ts'
import { hubPaths, initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-night-'))
const at = (...parts: string[]) => path.join(work, ...parts)
const PICTURE = 'a picture of a cat'

beforeAll(async () => {
  t = await startTestHub()
  initHub(t.paths, { port: t.hub.port })
  owner = await pairedDevice(t.hub, 'phone')
  await owner.json('/client/secrets', { method: 'POST', json: { name: 'EXAMPLE_KEY', value: 'made-up value', machines: [] } })
  const general = (await t.hub.twin.prisma.channel.findFirst({ where: { guildId: t.config.guildId, type: 0 } }))!
  for (let i = 0; i < 30; i++) await t.hub.twin.prisma.message.create({ data: { id: String(1575100000000000100n + BigInt(i)), channelId: general.id, authorId: t.config.ownerUserId, content: `walnut ${i}` } })
  await t.hub.attachments.save({ id: '1575100000000000001', filename: 'cat.txt', contentType: 'text/plain', data: Buffer.from(PICTURE), uploadedBy: 'test', durationSecs: null, waveform: null })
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
