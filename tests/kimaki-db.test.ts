import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, expect, test } from 'vitest'
import { kimakiDbMade } from '../src/kimaki-db.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimaki-db-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

test('Kimaki’s database is looked into only once it is made, so a look never stops its first start', () => {
  const file = path.join(dir, 'kimaki.db')
  expect(kimakiDbMade(file)).toBe(false)
  fs.writeFileSync(file, '')
  expect(kimakiDbMade(file)).toBe(false)
  // As Kimaki makes it: its tables first, waiting for no lock, then WAL mode.
  const kimaki = new DatabaseSync(file, { timeout: 0 })
  kimaki.exec('CREATE TABLE channel_directories (channel_id TEXT, directory TEXT); INSERT INTO channel_directories VALUES (1, 2)')
  expect(kimakiDbMade(file)).toBe(false)
  const look = new DatabaseSync(file, { readOnly: true })
  const reading = look.prepare('SELECT * FROM channel_directories UNION ALL SELECT * FROM channel_directories').iterate()
  reading.next()
  expect(() => kimaki.exec('CREATE TABLE thread_sessions (thread_id TEXT)')).toThrow('locked')
  look.close()
  kimaki.exec('CREATE TABLE thread_sessions (thread_id TEXT)')
  kimaki.exec('PRAGMA journal_mode = WAL')
  expect(kimakiDbMade(file)).toBe(true)
  const later = new DatabaseSync(file, { readOnly: true })
  const rows = later.prepare('SELECT * FROM channel_directories UNION ALL SELECT * FROM channel_directories').iterate()
  rows.next()
  kimaki.exec('INSERT INTO channel_directories VALUES (3, 4)')
  later.close()
  kimaki.close()
})
