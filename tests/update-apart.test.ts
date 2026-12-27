// An update goes on when whoever asked for it ends: an agent's shell, a closed terminal, a dropped connection. Asked for
// again, the one that runs is followed; and the app shows one that it did not start.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { hubPaths, initHub, readSecret } from '../src/config.ts'
import { serviceName } from '../src/platform.ts'
import { updateSources } from '../src/extensions.ts'
import { thisProcess, writePid } from '../src/folder-owner.ts'
import { keptByService } from '../src/setup.ts'
import { follow } from '../src/update-apart.ts'
import { lastRun, updating } from '../src/updates.ts'
import { pairedDevice, startTestHub, waitFor } from './helpers.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-apart-'))
const repo = path.join(dir, 'repo'), bin = path.join(dir, 'bin')
const paths = hubPaths(path.join(dir, 'state'))
const run = { from: 'a'.repeat(40), to: 'b'.repeat(40), finished_at: null, status: 'running', step: 'build', error: null }

beforeAll(() => {
  initHub(paths, {})
  for (const one of [bin, path.join(repo, 'bin')]) fs.mkdirSync(one, { recursive: true })
  for (const none of ['systemctl', 'systemd-run', 'launchctl']) fs.writeFileSync(path.join(bin, none), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  vi.stubEnv('PATH', [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter))
  // An updater that works until it is told to end.
  fs.writeFileSync(path.join(repo, 'bin/vocorum.js'), `
const fs = require('node:fs'), at = (name) => process.env.VOCORUM_DIR + '/' + name
fs.appendFileSync(at('begun'), process.argv.slice(2).join(' ') + '\\n')
const run = { ...${JSON.stringify(run)}, started_at: Date.now(), pid: process.pid }
const save = (more) => fs.writeFileSync(at('update.json'), JSON.stringify({ run: { ...run, ...more } }))
fs.writeFileSync(at('update.lock'), JSON.stringify({ pid: process.pid, started: null }))
save({ beat_at: Date.now() })
console.log('Building the new version')
const timer = setInterval(() => {
  if (!fs.existsSync(at('go'))) return
  clearInterval(timer)
  save({ status: 'done', finished_at: Date.now() })
  console.log('Updated.')
  fs.rmSync(at('update.lock'))
}, 50)`)
})
afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

test.skipIf(process.platform === 'win32')('the shell that asked is killed with all it started: the update ends well, and who asks again follows it', async () => {
  const asks = path.join(dir, 'asks.mts'), src = (name: string) => JSON.stringify(pathToFileURL(path.resolve(import.meta.dirname, '../src', name)).href)
  fs.writeFileSync(asks, `
import { hubPaths } from ${src('config.ts')}
import { follow, startUpdater } from ${src('update-apart.ts')}
const paths = hubPaths(${JSON.stringify(paths.root)})
await follow(paths, { since: Date.now(), log: (line) => console.log('says ' + line) }, () => startUpdater(paths, ${JSON.stringify(repo)}))`)
  const shell = spawn(process.execPath, ['--import', pathToFileURL(path.resolve(import.meta.dirname, '../node_modules/tsx/dist/loader.mjs')).href, asks], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] })
  let said = ''
  shell.stdout.on('data', (data) => (said += data))
  await waitFor(() => said.includes('says Building the new version'), { timeout: 20_000 })
  const ended = new Promise((resolve) => shell.once('close', resolve))
  process.kill(-shell.pid!, 'SIGKILL')
  await ended
  expect(updating(paths)).toBe(true)

  const lines: string[] = []
  const again = follow(paths, { since: 0, log: (line) => lines.push(line), everyMs: 20 })
  fs.writeFileSync(path.join(paths.root, 'go'), '')
  expect(await again).toMatchObject({ status: 'done' })
  expect(lines).toEqual(['Updated.'])
  expect(fs.readFileSync(path.join(paths.root, 'begun'), 'utf8')).toBe('update --yes --apart\n')
})

test('the process of an old job is another program by now: nobody waits for it once the update is over', async () => {
  fs.writeFileSync(path.join(paths.root, 'jobs.json'), JSON.stringify([{ name: 'updater', unit: null, pid: process.pid, log: '', started: '' }]))
  expect(await follow(paths, { since: 0, log: () => {}, everyMs: 20 })).toMatchObject({ status: 'done' })
})

test('what may be run without a question installs nothing, whatever stands beside it', async () => {
  vi.stubEnv('VOCORUM_DIR', paths.root)
  const release = (commit: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title: 'A thing', notes: [] })
  updateSources.push({ runs: () => true, look: async () => ({ current: release('a'.repeat(40)), source: 'test', target: 'b'.repeat(40), available: [release('b'.repeat(40))], blocked: null }), install: async () => {} })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const before = lastRun(paths)!
  try {
    const { onboardCommand } = await import('../src/onboard-cli.ts')
    await onboardCommand(['update', '--check', '--apart'])
    await onboardCommand(['update', '--check', '--yes', '--apart'])
    await expect(onboardCommand(['update', '--apart'])).rejects.toThrow('Run again with --yes')
    expect(lastRun(paths)).toEqual(before)
    await onboardCommand(['update', '--yes', '--apart'])
    expect(lastRun(paths)!.started_at).toBeGreaterThan(before.started_at)
  } finally {
    updateSources.pop()
    vi.restoreAllMocks()
    // This hub is none that can be backed up, and says so.
    process.exitCode = 0
  }
})

test.skipIf(process.platform !== 'linux')('the updater has a unit of its own only where a service starts the hub: one that it starts itself would end with that unit', async () => {
  const home = path.join(dir, 'home'), unit = path.join(home, `.config/systemd/user/${serviceName(paths)}.service`)
  vi.stubEnv('HOME', home)
  fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\necho running\n', { mode: 0o755 })
  expect(await keptByService(paths)).toBe(false)
  fs.mkdirSync(path.dirname(unit), { recursive: true })
  fs.writeFileSync(unit, '')
  expect(await keptByService(paths)).toBe(true)
  writePid(path.join(paths.root, 'hub.pid'), process.pid)
  expect(await keptByService(paths)).toBe(false)
})

test('an update that this hub did not start is shown on his devices, and how it ended', async () => {
  const t = await startTestHub()
  try {
    const owner = await pairedDevice(t.hub, 'owner-laptop')
    const runs: string[] = []
    const { default: WebSocket } = await import('ws')
    const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': 'owner@example.com' } })
    let greeted = false
    ws.on('message', (raw) => {
      const { t: name, d } = JSON.parse(String(raw)) as { t: string; d: { run?: { status: string } | null } }
      greeted ||= name === 'HELLO'
      if (name === 'HUB_UPDATE' && d.run) runs.push(d.run.status)
    })
    await waitFor(() => greeted)
    const save = (more: object) => fs.writeFileSync(path.join(t.paths.root, 'update.json'), JSON.stringify({ run: { ...run, started_at: Date.now(), pid: process.pid, beat_at: Date.now(), ...more } }))
    save({})
    const res = await fetch(`http://127.0.0.1:${t.hub.port}/admin/update`, { method: 'POST', headers: { authorization: `Bearer ${readSecret(t.paths.adminToken)}` } })
    expect(res.status).toBe(200)
    await waitFor(() => runs.length === 1)
    // The computer slept: its beat is late, its updater lives.
    fs.writeFileSync(path.join(t.paths.root, 'update.lock'), JSON.stringify(thisProcess()))
    save({ beat_at: Date.now() - 3_600_000, started_at: Date.now() })
    expect((await owner.json('/client/hub/update')).run).toMatchObject({ status: 'running' })
    await new Promise((resolve) => setTimeout(resolve, 1200))
    expect(runs).toEqual(['running'])
    fs.rmSync(path.join(t.paths.root, 'update.lock'))
    save({ status: 'failed', error: 'It did not start.' })
    await waitFor(() => runs.length === 2)
    expect(runs).toEqual(['running', 'failed'])
    ws.close()
  } finally {
    await t.cleanup()
  }
})
