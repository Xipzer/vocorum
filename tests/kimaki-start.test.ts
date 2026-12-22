// `vocorum kimaki setup` says a Kimaki is started only when it is. One that could not be started is
// an error, and setup run again carries on with the bot it made. A stand-in Kimaki and stand-in
// service managers: nothing here touches this computer's own.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { loadConfig } from '../src/config.ts'
import { kimakiSetup } from '../src/kimaki-setup.ts'
import { uninstall } from '../src/leave.ts'
import { runningPid } from '../src/platform.ts'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bin: string
const saved = { PATH: process.env['PATH'], HOME: process.env['HOME'] }
const linux = process.platform === 'linux'
const pid = () => runningPid(path.join(t.paths.root, 'kimaki.pid'))!

beforeAll(async () => {
  t = await startTestHub()
  bin = path.join(t.paths.root, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'kimaki'), '#!/bin/sh\nexec sleep 600\n', { mode: 0o755 })
  systemctl('echo "Unit is masked." >&2; exit 1')
  Object.assign(process.env, { PATH: `${bin}${path.delimiter}${saved.PATH}`, HOME: t.paths.root })
})
afterAll(async () => {
  Object.assign(process.env, saved)
  try { process.kill(pid()) } catch {}
  await t?.cleanup()
})

// It runs, and answers everything but `enable` well.
const systemctl = (enable: string) => fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\ncase "$*" in *enable*) ${enable} ;; esac\nexit 0\n`, { mode: 0o755 })
const setup = () => kimakiSetup(loadConfig(t.paths)!, t.paths, { machine: 'desk', guilds: [], service: true, extraArgs: [] })
const bots = async () => (await t.hub.store.listBots()).filter((b) => b.machine === 'desk' && !b.revokedAt).length

test.skipIf(!linux)('a service that does not start is an error, and setup carries on from it', async () => {
  await expect(setup()).rejects.toThrow(/could not be started: Unit is masked/)
  systemctl('exit 0')
  expect((await setup()).unit).toContain('systemd user unit')
  expect(await bots()).toBe(1)
})

test.skipIf(!linux)('a service he changed himself is left as it is when setup runs again', async () => {
  const dir = path.join(t.paths.root, '.config', 'systemd', 'user')
  const units = () => fs.readdirSync(dir).filter((name) => name.endsWith('.service'))
  const [name, ...others] = units()
  expect(others).toEqual([])
  const unit = path.join(dir, name!)
  const his = `${fs.readFileSync(unit, 'utf8')}# MemoryMax set by hand\n`
  fs.writeFileSync(unit, his)
  await setup()
  expect(units()).toEqual([name])
  expect(fs.readFileSync(unit, 'utf8')).toBe(his)
  expect(await bots()).toBe(1)
})

test.skipIf(!linux)('with no service manager it runs in the background, once', async () => {
  fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  expect((await setup()).unit).toContain('in the background')
  const first = pid()
  expect(() => process.kill(first, 0)).not.toThrow()
  await setup()
  expect(pid()).toBe(first)
  expect(await bots()).toBe(1)
})

// After a reboot the number in the file can be any other program's.
test.skipIf(!linux)('a number the computer has given to another program since is not taken for Kimaki', async () => {
  const file = path.join(t.paths.root, 'kimaki.pid')
  process.kill(pid())
  await expect.poll(pid).toBeNull()
  const written = fs.readFileSync(file, 'utf8')
  const other = spawn('sleep', ['600'], { stdio: 'ignore' })
  try {
    fs.writeFileSync(file, written.replace(/^\d+/, String(other.pid)))
    expect((await uninstall(null, t.paths, { execute: false, deleteData: false, repo: '/nowhere' })).steps.map((s) => s.detail).join()).not.toContain(String(other.pid))
    await setup()
    expect(pid()).toBeGreaterThan(0)
    expect(pid()).not.toBe(other.pid)
    expect(other.exitCode).toBeNull()
  } finally { other.kill() }
})

test.skipIf(!linux)('uninstall names the Kimaki that runs in the background, and stops it', async () => {
  const running = pid()
  const steps = async (execute: boolean) => (await uninstall(null, t.paths, { execute, deleteData: false, repo: '/nowhere' })).steps.filter((s) => s.step === 'process')
  expect(await steps(false)).toEqual([{ step: 'process', detail: `stop Kimaki (pid ${running})`, done: false }])
  expect(pid()).toBe(running)
  await steps(true)
  expect(pid()).toBeNull()
  expect(await steps(false)).toEqual([])
})
