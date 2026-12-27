import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { hubPaths, initHub } from '../src/config.ts'
import { doctor, filesLeft, publishes } from '../src/doctor.ts'
import { openSqlite } from '../src/sqlite.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-doctor-files-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

test('the hub answers others while the files of a long history are counted', async () => {
  const db = openSqlite(path.join(dir, 'twin.db'))
  await db.execute(`CREATE TABLE "Message" ("id" TEXT NOT NULL PRIMARY KEY, "attachments" TEXT NOT NULL DEFAULT '[]')`)
  const kept = JSON.stringify([{ url: 'https://cdn.discordapp.com/a/1.png' }, { url: '/attachments/2/b.png' }])
  const gone = JSON.stringify([{ url: 'https://media.discordapp.net/a/3.png', missing: true }, { url: 'https://media.discordapp.net/a/4.png' }])
  const rows = Array.from({ length: 1000 }, (_, i) => ({ sql: 'INSERT INTO Message (id, attachments) VALUES (?, ?)', args: [String(i), i % 100 === 0 ? kept : i % 100 === 1 ? gone : '[]'] }))
  await db.batch(rows)
  // Deleted messages leave holes in the row numbers.
  await db.execute('DELETE FROM Message WHERE CAST(id AS INTEGER) BETWEEN 200 AND 399')
  db.close()

  let turns = 0
  let counting = true
  const others = () => {
    turns++
    if (counting) setImmediate(others)
  }
  setImmediate(others)
  const counted = await filesLeft(path.join(dir, 'twin.db'), 100)
  counting = false
  expect(counted).toEqual({ gone: 8, left: 16 })
  expect(turns).toBeGreaterThanOrEqual(9)
})

test('a voice note whose recording has not come over yet is still to copy; one Discord lost is not', async () => {
  const file = path.join(dir, 'voice.db')
  const db = openSqlite(file)
  await db.execute(`CREATE TABLE "Message" ("id" TEXT NOT NULL PRIMARY KEY, "attachments" TEXT NOT NULL DEFAULT '[]')`)
  const voice = { url: '', missing: true, mirror_voice_source: '5' }
  await db.batch([[voice], [{ ...voice, gone: true }], [{ url: '', missing: true }]].map((files, i) => ({ sql: 'INSERT INTO Message (id, attachments) VALUES (?, ?)', args: [String(i), JSON.stringify(files)] })))
  db.close()
  expect(await filesLeft(file)).toEqual({ gone: 2, left: 1 })
})

test('a project folder that is gone is a line until it is back or its channel is deleted', async () => {
  const paths = hubPaths(path.join(dir, 'hub')), there = path.join(dir, 'there'), gone = path.join(dir, 'gone')
  initHub(paths)
  fs.mkdirSync(there)
  fs.mkdirSync(path.join(paths.root, 'kimaki-data'))
  const kimaki = openSqlite(path.join(paths.root, 'kimaki-data', 'kimaki.db')), twin = openSqlite(paths.twinDb)
  await kimaki.execute('PRAGMA journal_mode = WAL')
  await kimaki.execute('CREATE TABLE channel_directories (channel_id TEXT PRIMARY KEY, directory TEXT NOT NULL, channel_type TEXT NOT NULL)')
  await kimaki.batch([['11', there], ['12', gone]].map((args) => ({ sql: "INSERT INTO channel_directories VALUES (?, ?, 'text')", args })))
  await twin.execute('CREATE TABLE Channel (id INTEGER PRIMARY KEY)')
  await twin.execute('INSERT INTO Channel VALUES (11), (12)')
  const line = async () => { const c = (await doctor(paths)).find((c) => c.id === 'kimaki-projects'); return [c?.status, c?.detail] }
  try {
    expect(await line()).toEqual(['warn', `project folders that no longer exist: ${gone}`])
    fs.mkdirSync(gone)
    expect((await line())[0]).toBe('ok')
    fs.rmdirSync(gone)
    await twin.execute('DELETE FROM Channel WHERE id = 12')
    expect(await line()).toEqual(['ok', '1 project folders exist'])
  } finally { kimaki.close(); twin.close() }
}, 60_000)

test('files Discord names and does not give out are no reason to import again', async () => {
  const paths = hubPaths(path.join(dir, 'hub-files'))
  initHub(paths)
  fs.mkdirSync(path.join(paths.root, 'import'))
  const line = async (files_failed: number, files_refused?: number) => {
    fs.writeFileSync(path.join(paths.root, 'import', 'report.json'), JSON.stringify({ finished: 'now', guilds: { 1: { gaps: {}, files_failed, files_refused } } }))
    const c = (await doctor(paths)).find((c) => c.id === 'discord-import')
    return [c?.status, c?.detail]
  }
  expect(await line(1)).toEqual(['warn', '1 file not copied yet'])
  expect(await line(1, 1)).toEqual(['ok', 'complete (1 servers); 1 file Discord no longer gives out'])
  expect(await line(3, 1)).toEqual(['warn', '2 files not copied yet; 1 file Discord no longer gives out'])
}, 60_000)

test('what Tailscale publishes is told where the internet reaches it, or where it is this hub, and the two apart', () => {
  const ports = [47100, 47443, null], told = (text: string) => { const { hub, other } = publishes(text, ports); return [hub, other] }
  const serve = (how: string, port: number, more = '') => `https://desk.example.ts.net (${how})\n|-- / proxy http://127.0.0.1:${port}${more}\n`
  expect(told('No serve config\n')).toEqual([null, false])
  // Another program, for his own devices.
  expect(told(serve('tailnet only', 3000))).toEqual([null, false])
  expect(told('|-- tcp://desk.example.ts.net:47443 (tailnet only)\n|-- tcp://100.64.0.5:47443\n|--> tcp://127.0.0.1:7000\n')).toEqual([null, false])
  for (const more of ['', '/', '/app']) expect(told(serve('tailnet only', 47100, more)), more).toEqual(['network', false])
  expect(told('|-- tcp://desk.example.ts.net:7000 (tailnet only)\n|--> tcp://127.0.0.1:47443\n')).toEqual(['network', false])
  expect(told(serve('Funnel on', 3000))).toEqual([null, true])
  expect(told('https://desk.example.ts.net (Funnel on)\n|-- / path /srv/site\n')).toEqual([null, true])
  expect(told(`${serve('tailnet only', 47100)}\nhttps://desk.example.ts.net:8443 (Funnel on)\n|-- /site path /srv/site\n`)).toEqual(['network', true])
  expect(told(`${serve('Funnel on', 47100)}|-- /site path /srv/site\n`)).toEqual(['internet', true])
  // The whole internet reaches the hub.
  expect(told(serve('Funnel on', 47100, '/app'))).toEqual(['internet', false])
  expect(told(`# Funnel on:\n#     - https://desk.example.ts.net\n\nhttps://desk.example.ts.net\n|-- / proxy http://127.0.0.1:47100\n`)).toEqual(['internet', false])
  // The hub for his own devices, beside another program for everybody.
  expect(told(`# Funnel on:\n#     - https://desk.example.ts.net:8443\n\n${serve('tailnet only', 47100)}\n${serve('Funnel on', 3000)}`)).toEqual(['network', true])
  expect(told(`${serve('Funnel on', 47100)}\n${serve('tailnet only', 47100)}\n${serve('Funnel on', 3000)}`)).toEqual(['internet', true])
})
