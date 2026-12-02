// Safe updates (src/update-stage.ts): a new version is tried on a copy of the data before the hub
// is touched, and a rollback brings back the databases from before the update.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { backup } from '../src/backup.ts'
import { DatabaseSync } from 'node:sqlite'
import { rehearse, restoreOnStart, restorePending, stageRoot } from '../src/update-stage.ts'
import { startTestHub } from './helpers.ts'

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-stage-'))
afterAll(() => fs.rmSync(work, { recursive: true, force: true }))
const built = fs.existsSync(path.resolve(import.meta.dirname, '../dist/hub.mjs'))

const mark = (file: string, value: string) => {
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE IF NOT EXISTS probe(v TEXT); DELETE FROM probe; INSERT INTO probe VALUES ('${value}')`)
  db.close()
}
const read = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return (db.prepare('SELECT v FROM probe').get() as { v: string }).v
  } finally {
    db.close()
  }
}

test('a rolled back update brings the databases from its backup back at the next start, and keeps the failed ones beside them', async () => {
  const t = await startTestHub()
  try {
    for (const db of ['hub.db', 'twin.db']) mark(path.join(t.paths.root, db), 'before')
    const kept = path.join(t.paths.root, 'backups', 'pre-update-1')
    await backup(t.paths, kept, { files: false })
    await t.hub.stop()
    // The new version migrated them, then failed.
    for (const db of ['hub.db', 'twin.db']) mark(path.join(t.paths.root, db), 'migrated')
    expect(restorePending(t.paths)).toBeNull()
    restoreOnStart(t.paths, kept)
    expect(restorePending(t.paths)).toBe(kept)
    for (const db of ['hub.db', 'twin.db']) {
      expect(read(path.join(t.paths.root, db))).toBe('before')
      expect(read(path.join(t.paths.root, `${db}.failed`))).toBe('migrated')
    }
    // Once only.
    expect(restorePending(t.paths)).toBeNull()
  } finally {
    await t.cleanup()
  }
})

test('only a backup of this hub is restored from', async () => {
  const t = await startTestHub()
  try {
    await t.hub.stop()
    mark(path.join(t.paths.root, 'hub.db'), 'mine')
    const elsewhere = path.join(work, 'not-a-backup')
    fs.mkdirSync(elsewhere)
    for (const db of ['hub.db', 'twin.db']) fs.copyFileSync(path.join(t.paths.root, db), path.join(elsewhere, db))
    mark(path.join(elsewhere, 'hub.db'), 'theirs')
    restoreOnStart(t.paths, elsewhere)
    expect(restorePending(t.paths)).toBeNull()
    expect(read(path.join(t.paths.root, 'hub.db'))).toBe('mine')
  } finally {
    await t.cleanup()
  }
})

test.skipIf(!built)('a new version is tried on a copy of the data: one that starts passes, one that does not is reported with its log', async () => {
  const t = await startTestHub()
  try {
    const kept = path.join(t.paths.root, 'backups', 'pre-update-2')
    await backup(t.paths, kept, { files: false })
    const repo = path.resolve(import.meta.dirname, '..')
    await rehearse(t.paths, repo, kept)
    const broken = path.join(work, 'broken')
    fs.mkdirSync(path.join(broken, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(broken, 'dist/hub.mjs'), "console.error('migration 42 failed: no such column'); process.exit(1)\n")
    await expect(rehearse(t.paths, broken, kept, 10)).rejects.toThrow(/did not start on a copy of the hub's data[\s\S]*migration 42 failed/)
    // Nothing of the tries is left.
    expect(fs.readdirSync(stageRoot(t.paths))).toEqual([])
  } finally {
    await t.cleanup()
  }
}, 120_000)
