// Rooms lie outside the hub's folder (src/room/room.ts), so they are told apart, and go, by whose they are.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { roomsFolder, sweepLeft } from '../src/room/room.ts'

test.skipIf(process.platform === 'win32')('rooms of a hub whose folder is gone go after a week; those of one that stands, and all of today, stay', async () => {
  expect(path.basename(path.dirname(path.dirname(roomsFolder('x')))), 'this run has its own place for them').toMatch(/^vocorum-run-/)
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'left-')), hub = (name: string) => { const at = path.join(base, name); fs.mkdirSync(at); return at }
  const [gone, stands, mine] = ['gone', 'stands', 'mine'].map(hub) as [string, string, string]
  for (const h of [gone, stands, mine, 'a-computer']) { await sweepLeft(h); const room = path.join(roomsFolder(h), 'room-1', 'made'); fs.mkdirSync(room, { recursive: true }); fs.writeFileSync(path.join(room, 'a'), 'x'); fs.chmodSync(room, 0o500) }
  fs.rmSync(gone, { recursive: true })
  const at = Object.fromEntries([gone, stands, mine, 'a-computer'].map((h) => [h, roomsFolder(h)])), there = () => Object.keys(at).filter((h) => fs.existsSync(path.join(at[h]!, 'room-1')))
  expect(fs.statSync(`${at[gone]}.of`).mode & 0o777).toBe(0o600)
  await sweepLeft(mine)
  expect(there()).toHaveLength(4)
  // Missed for the first time today, however long nothing had opened its rooms, and it can come back.
  const day = 86_400_000, from = Date.now(), away = `${stands}-away`
  fs.utimesSync(`${at[gone]}.of`, 1, 1)
  fs.renameSync(stands, away)
  for (const days of [0, 6]) await sweepLeft(mine, from + days * day)
  expect(there()).toHaveLength(4)
  fs.renameSync(away, stands)
  await sweepLeft(mine, from + 7 * day - 1)
  fs.renameSync(stands, away)
  await sweepLeft(mine, from + 8 * day)
  expect(there()).toEqual([stands, mine, 'a-computer'])
  for (const note of ['of', 'gone']) expect(fs.existsSync(`${at[gone]}.${note}`)).toBe(false)
})
