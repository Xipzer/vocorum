// `vocorum kimaki setup` says a Kimaki is started only when it is. One that could not be started is
// an error, and setup run again carries on with the bot it made. A stand-in Kimaki and stand-in
// service managers: nothing here touches this computer's own.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { loadConfig } from '../src/config.ts'
import { kimakiSetup } from '../src/kimaki-setup.ts'
import { uninstall } from '../src/leave.ts'
import { awayHere } from '../src/connect-machine.ts'
import { runningPid, startAgent, startAgentsAgain } from '../src/platform.ts'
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

// With no service manager only `vocorum restart` runs then (the @reboot line), and it started the hub alone.
test.skipIf(!linux)('after a reboot the agent starts again with the hub, once, and is named while it is away', async () => {
  const before = pid()
  process.kill(before)
  await expect.poll(pid).toBeNull()
  expect(await startAgentsAgain(t.paths.root, path.join(t.paths.root, 'talk'))).toEqual(['Kimaki on Vocorum (desk)'])
  expect(pid()).toBeGreaterThan(0)
  expect(pid()).not.toBe(before)
  expect(await startAgentsAgain(t.paths.root)).toEqual([])
  expect(await awayHere({ ...loadConfig(t.paths)!, port: Number(new URL(t.hub.localUrl).port) }, t.paths, ['laptop', 'desk'])).toBe('desk')
  expect(await awayHere(loadConfig(t.paths)!, t.paths, ['laptop'])).toBeNull()
})

test.skipIf(!linux)('one that cannot start stops neither the others nor the hub, and one of another folder is not started', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const here = path.join(t.paths.root, 'kimaki.start.json'), other = path.join(t.paths.root, 'talk'), copied = path.join(t.paths.root, 'copied')
  const service = JSON.parse(fs.readFileSync(here, 'utf8'))
  try {
    for (const dir of [other, copied]) fs.mkdirSync(dir)
    fs.writeFileSync(path.join(other, 'half.start.json'), '{"pid":')
    fs.writeFileSync(path.join(other, 'talk.start.json'), JSON.stringify({ ...service, name: 'talk', pid: path.join(other, 'talk.pid'), command: ['/no/such/node'] }))
    process.kill(pid())
    await expect.poll(pid).toBeNull()
    // A folder that was copied names the agent of the first one, with its key.
    fs.copyFileSync(here, path.join(copied, 'kimaki.start.json'))
    expect(await startAgentsAgain(copied)).toEqual([])
    expect(pid()).toBeNull()
    expect(await startAgentsAgain(other, t.paths.root)).toEqual(['Kimaki on Vocorum (desk)'])
    expect(said.mock.calls.map(([line]) => String(line).slice(0, String(line).indexOf(' did not start'))).sort()).toEqual([`The agent of ${path.join(other, 'half.start.json')}`, `The agent of ${path.join(other, 'talk.start.json')}`])
  } finally {
    said.mockRestore()
    for (const dir of [other, copied]) fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Else each `vocorum restart` would start a second one beside the service's.
test.skipIf(!linux)('once a service manager keeps an agent, nothing else starts it', async () => {
  const dir = path.join(t.paths.root, 'managed')
  fs.mkdirSync(dir)
  const service = { ...JSON.parse(fs.readFileSync(path.join(t.paths.root, 'kimaki.start.json'), 'utf8')), name: 'managed-try', pid: path.join(dir, 'kimaki.pid') }
  fs.writeFileSync(path.join(dir, 'kimaki.start.json'), JSON.stringify(service))
  const none = fs.readFileSync(path.join(bin, 'systemctl'), 'utf8')
  systemctl('exit 0')
  try {
    expect(await startAgent(service, dir)).toContain('systemd user unit')
    expect(await startAgentsAgain(dir)).toEqual([])
    expect(runningPid(service.pid)).toBeNull()
  } finally { fs.writeFileSync(path.join(bin, 'systemctl'), none, { mode: 0o755 }) }
})

// A backup from another computer brings its login, with that one's programs in it.
test.skipIf(!linux)('a login that names programs and folders of another computer gets those of this one', async () => {
  const file = path.join(t.paths.root, 'desk.env'), before = fs.readFileSync(file, 'utf8')
  const token = /^KIMAKI_BOT_TOKEN=.*$/m.exec(before)![0]
  fs.writeFileSync(file, `${before.replace(/^OPENCODE_PATH=.*\n/m, '').replace(/^# kimaki: .*$/m, '').replace(/^KIMAKI_PROJECTS_ROOT=.*$/m, 'KIMAKI_PROJECTS_ROOT=/people/nobody-here/Projects').trimEnd()}\nOPENCODE_PATH=/people/nobody-here/opencode\n# kimaki: /people/nobody-here/node /people/nobody-here/cli.js\n`, { mode: 0o600 })
  await setup()
  const after = fs.readFileSync(file, 'utf8')
  expect(after).not.toContain('nobody-here')
  expect(after).toContain(token)
  expect(after).toContain(`# kimaki: ${path.join(bin, 'kimaki')}`)
  // What is right stays, byte for byte.
  await setup()
  expect(fs.readFileSync(file, 'utf8')).toBe(after)
})

test.skipIf(!linux)('uninstall names the Kimaki that runs in the background, and stops it', async () => {
  const running = pid()
  const steps = async (execute: boolean) => (await uninstall(null, t.paths, { execute, deleteData: false, repo: '/nowhere' })).steps.filter((s) => s.step === 'process')
  expect(await steps(false)).toEqual([{ step: 'process', detail: `stop Kimaki (pid ${running})`, done: false }])
  expect(pid()).toBe(running)
  await steps(true)
  expect(pid()).toBeNull()
  expect(await steps(false)).toEqual([])
  // Stopped on purpose: it stays so.
  expect(await startAgentsAgain(t.paths.root)).toEqual([])
})
