import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { filesLeft } from '../src/doctor.ts'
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
