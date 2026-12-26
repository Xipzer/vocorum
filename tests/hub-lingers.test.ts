// Linux: what setup switched on so that the hub starts with the computer, uninstall takes back, and nothing the person had.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { uninstall } from '../src/leave.ts'
import { lingerMark, lingers, serviceName } from '../src/platform.ts'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-lingers-')), was = { HOME: process.env['HOME'], PATH: process.env['PATH'] }
afterEach(() => { Object.assign(process.env, was); fs.rmSync(home, { recursive: true, force: true }) })

test.skipIf(process.platform !== 'linux')('only what setup switched on is switched off again', async () => {
  const bin = path.join(home, 'bin'), said = path.join(home, 'said')
  fs.mkdirSync(bin, { recursive: true })
  for (const name of ['systemctl', 'loginctl']) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${said}"\necho Linger=yes\n`, { mode: 0o755 })
  Object.assign(process.env, { HOME: home, PATH: bin })
  const paths = hubPaths(path.join(home, 'hub'))
  const unit = path.join(home, '.config/systemd/user', `${serviceName(paths)}.service`)
  const leave = async (ours: boolean) => {
    for (const file of [unit, ...(ours ? [lingerMark(paths)] : [])]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '') }
    fs.rmSync(said, { force: true })
    await uninstall(null, paths, { execute: true, deleteData: false, repo: path.join(home, 'code') })
    return fs.readFileSync(said, 'utf8')
  }
  fs.mkdirSync(paths.root, { recursive: true })
  expect(await lingers()).toBe(true)
  expect(await leave(false)).not.toMatch(/linger/)
  expect(await leave(true)).toMatch(/loginctl disable-linger/)
  expect(fs.existsSync(lingerMark(paths))).toBe(false)
  // A second hub of this account counts on it.
  const wants = path.join(path.dirname(unit), 'default.target.wants')
  fs.mkdirSync(wants); fs.writeFileSync(path.join(wants, 'vocorum-second.service'), '')
  expect(await leave(true)).not.toMatch(/loginctl disable-linger/)
})
