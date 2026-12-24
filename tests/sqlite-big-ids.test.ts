// A message's id is a row's number in several tables and more than a JavaScript number holds. Node 26 throws where
// an older one rounds it, at that write and at each one after it on the same connection (found on a new computer,
// which got the newest Node from the installer: no search, no sign-in kept).
import { expect, test } from 'vitest'
import { SqliteDb } from '../src/sqlite.ts'

test('a write with the id of a message says that id whole, and the next write works too', async () => {
  const db = new SqliteDb(':memory:')
  await db.execute('CREATE TABLE seen (id INTEGER PRIMARY KEY, at INTEGER)')
  const id = 1234567890123456789n
  expect((await db.execute({ sql: 'INSERT INTO seen VALUES (?, ?)', args: [id, 1] })).lastInsertRowid).toBe(id)
  expect((await db.execute('UPDATE seen SET at = 2')).rowsAffected).toBe(1)
  // Rows are read as before: a small number stays a number.
  expect((await db.execute('SELECT at FROM seen')).rows[0]!['at']).toBe(2)
})
