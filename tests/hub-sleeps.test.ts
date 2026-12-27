// The hub's computer, and that it sleeps: known by its battery, or by a night it slept through. Kept awake on its owner's
// press alone, as a service of its own that ends with one press.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { isLaptop, SleepWatch } from '../src/hub-computer.ts'
import { awake, awakeBody, awakeService, keepAwake } from '../src/keep-awake.ts'
import { memberDevice, pairedDevice, startTestHub } from './helpers.ts'

const DAY = 86_400_000
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-sleep-'))

test('a battery of the computer makes a laptop, one of a mouse does not', async () => {
  const dir = folder(), put = (name: string, files: Record<string, string>) => { fs.mkdirSync(path.join(dir, name)); for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name, f), text) }
  put('AC', { type: 'Mains\n' })
  put('hidpp_battery_0', { type: 'Battery\n', scope: 'Device\n' })
  expect(await isLaptop('linux', dir)).toBe(false)
  put('BAT0', { type: 'Battery\n' })
  expect(await isLaptop('linux', dir)).toBe(true)
  expect(await isLaptop('linux', path.join(dir, 'none'))).toBe(false)
  fs.rmSync(dir, { recursive: true })
})

test('one that slept is known by the time it was not there, for a month and over a restart', async () => {
  const root = folder()
  let clock = Date.now()
  const watch = () => new SleepWatch(hubPaths(root), () => clock)
  const on = (ms: number) => { clock += ms }
  const one = watch()
  await one.start()
  Object.assign(one, { laptop: false })
  on(30_000)
  one.look()
  // The hub was busy, which is no sleep.
  on(75_000)
  one.look()
  expect(one.says('darwin')).toEqual({ kind: 'Mac', sleeps: false })
  on(3_600_000)
  one.look()
  expect(one.says('win32')).toEqual({ kind: 'PC', sleeps: true })
  one.stop()
  const two = watch()
  await two.start()
  Object.assign(two, { laptop: false })
  expect(two.says('linux')).toEqual({ kind: 'computer', sleeps: true })
  // Moved to another computer with all its files, it is not one that sleeps.
  const name = vi.spyOn(os, 'hostname').mockReturnValue('another')
  const moved = watch()
  await moved.start()
  name.mockRestore()
  Object.assign(moved, { laptop: false })
  expect(moved.says('linux').sleeps).toBe(false)
  moved.stop()
  on(31 * DAY)
  expect(two.says('linux').sleeps).toBe(false)
  two.stop()
  fs.rmSync(root, { recursive: true })
})

test('kept awake: a service of its own, on and off, and nothing left when launchd refuses it', async () => {
  const home = folder(), bin = path.join(home, 'bin'), paths = hubPaths(path.join(home, '.vocorum')), saved = { HOME: process.env['HOME'], PATH: process.env['PATH'] }
  fs.mkdirSync(bin)
  // As launchd: loaded is what was bootstrapped and not booted out.
  fs.writeFileSync(path.join(bin, 'launchctl'), `#!/bin/sh\necho "$@" >> "${home}/calls"\ncase $1 in\nprint) [ -f "${home}/loaded" ] && echo "	state = running" || exit 1;;\nbootstrap) [ -f "${home}/refuses" ] && { echo "Bootstrap failed: 5" >&2; exit 5; }; touch "${home}/loaded";;\nbootout) rm -f "${home}/loaded";;\nesac\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'plutil'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const homedir = vi.spyOn(os, 'homedir').mockReturnValue(home)
  Object.assign(process.env, { HOME: home, PATH: `${bin}${path.delimiter}${saved.PATH}` })
  const file = path.join(home, 'Library/LaunchAgents', `dev.${awakeService(paths)}.plist`)
  try {
    expect(awakeService(paths)).toBe('vocorum-awake')
    expect(await awake(paths, 'linux')).toEqual({ can: false, on: false })
    await expect(keepAwake(paths, true, 'linux')).rejects.toThrow(/Not on this computer/)
    expect(await awake(paths, 'darwin')).toEqual({ can: true, on: false })
    expect(await keepAwake(paths, true, 'darwin')).toEqual({ can: true, on: true })
    // Only while it is plugged in: -s, and no flag that would hold it on its battery.
    expect(fs.readFileSync(file, 'utf8')).toBe(awakeBody('vocorum-awake'))
    expect(awakeBody('vocorum-awake')).toContain('<string>/usr/bin/caffeinate</string><string>-s</string></array>')
    expect(await keepAwake(paths, false, 'darwin')).toEqual({ can: true, on: false })
    expect(fs.existsSync(file)).toBe(false)
    expect(await keepAwake(paths, false, 'darwin')).toEqual({ can: true, on: false })
  } finally {
    homedir.mockRestore()
    Object.assign(process.env, saved)
    fs.rmSync(home, { recursive: true })
  }
})

test('only the hub\'s owner asks for it, and it says yes or no', async () => {
  const t = await startTestHub()
  try {
    const owner = await pairedDevice(t.hub), { device: friend } = await memberDevice(t.hub, 'sam')
    const put = (device: typeof owner, json: unknown) => device.fetch('/client/setup/awake', { method: 'PUT', json }).then((r) => r.status)
    expect((await friend.fetch('/client/setup/awake')).status).toBe(403)
    expect(await put(friend, { on: true })).toBe(403)
    expect(await put(owner, { on: 'yes' })).toBe(400)
    if (process.platform !== 'darwin') {
      expect(await owner.json('/client/setup/awake')).toMatchObject({ can: false, on: false })
      expect(await put(owner, { on: true })).toBe(404)
    }
    expect((await friend.json('/client/state')).hub_computer).toMatchObject({ kind: process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'PC' : 'computer' })
  } finally { await t.cleanup() }
})
