// A hub makes its backup by running its own program once more, with the words `backup --job`. A test's hub has the test for
// its program: one that stood for ten minutes started its test again, and that one deleted a Simulator in use on the Mac.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import type { Hub } from '../src/hub.ts'
import { throwawayHub } from './apps-e2e/hub.ts'
import { startTestHub } from './helpers.ts'

const ended: (() => unknown)[] = []
afterEach(async () => { for (const end of ended.splice(0)) await end() })

/** Whether this hub begins its backup when it looks, as it does ten minutes after its start. */
const begins = async (hub: Hub) => {
  const run = vi.spyOn(hub.nightCopies, 'run').mockResolvedValue()
  await hub.nightCopies.look()
  return run.mock.calls.length > 0
}

test('no hub of a test begins a backup', async () => {
  const t = await startTestHub()
  ended.push(() => t.cleanup())
  expect(await begins(t.hub)).toBe(false)
  const apps = await throwawayHub()
  ended.push(() => apps.stop())
  expect(await begins(apps.hub)).toBe(false)
})

test.skipIf(process.platform === 'win32')('an iPhone test that is given no app touches nothing on the Mac', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-mac-'))
  ended.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const asked = path.join(dir, 'asked')
  // Stands in for ssh: no Mac is there, and what was asked of it is kept.
  fs.writeFileSync(path.join(dir, 'ssh'), `#!/bin/sh\necho "$@" >> '${asked}'\ncat >> '${asked}'\nexit 255\n`, { mode: 0o755 })
  const env = { ...process.env, PATH: `${dir}:${process.env['PATH']}`, VOCORUM_E2E_MAC: 'mac.invalid' }
  for (const script of ['ios-why.ts', 'ended-in-front.ts']) {
    const { status, stderr } = spawnSync(process.execPath, ['--import', 'tsx', path.join(import.meta.dirname, 'apps-e2e', script), 'backup', '--job'], { env, encoding: 'utf8', timeout: 60_000 })
    expect(stderr).toContain('Not an app on the Mac: backup')
    expect(status).toBe(1)
    expect(fs.existsSync(asked)).toBe(false)
  }
}, 130_000)
