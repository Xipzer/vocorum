// The fixture kit's temp folders: what a killed run left behind is swept once its process is gone
// (one named the old way, without a process, once it is a day old), and nothing that a live process
// still holds or that is somebody else's.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { sweepFixtureWebs } from './fixture-kit.ts'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-fixture-sweep-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

test('the sweep removes fixture folders whose process is gone, and old ones that name none, and only those', () => {
  const now = Date.now(), old = new Date(now - 25 * 3_600_000), recent = new Date(now - 23 * 3_600_000)
  // A process that has ended: its id is nobody's now.
  const dead = spawnSync(process.execPath, ['-e', '']).pid
  const make = (name: string, at: Date) => {
    const dir = path.join(tmp, name)
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'assets/app.js'), 'x')
    fs.utimesSync(dir, at, at)
  }
  make(`vocorum-fixture-web-${dead}-oldGone`, old)
  make('vocorum-fixture-web-legacyA', old)
  make(`vocorum-fixture-web-${process.pid}-oldHeld`, old)
  make(`vocorum-fixture-web-${dead}-recent`, recent)
  make('vocorum-fixture-web-legacyB', recent)
  make('vocorum-other-thing', old)
  expect(sweepFixtureWebs(tmp, now).sort()).toEqual(['vocorum-fixture-web-legacyA', `vocorum-fixture-web-${dead}-oldGone`, `vocorum-fixture-web-${dead}-recent`].sort())
  expect(fs.readdirSync(tmp).sort()).toEqual([`vocorum-fixture-web-${process.pid}-oldHeld`, 'vocorum-fixture-web-legacyB', 'vocorum-other-thing'].sort())
  // Again: nothing more to take.
  expect(sweepFixtureWebs(tmp, now)).toEqual([])
})
