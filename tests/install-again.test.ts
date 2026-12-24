// Installing when something went wrong: running the install script again must finish the job, bring
// the newest version, and never say Vocorum runs when it does not. The real script runs against a
// small stand-in repository; nothing is downloaded and no service is touched.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { hubPaths, initHub, loadConfig } from '../src/config.ts'
import { hubLatency } from '../src/doctor.ts'
import { setup } from '../src/setup.ts'
import { outsideStore } from '../src/store.ts'
import { waitFor } from './helpers.ts'

// How long a hub that runs may take to answer: seconds here, not the half minute a real one gets.
vi.mock('../src/update-stage.ts', async (original) => ({ ...(await original<object>()), startAllowance: () => 2 }))

const script = path.resolve(import.meta.dirname, '../scripts/install.sh')
const unix = process.platform !== 'win32'
let root: string, home: string, source: string
const git = (...args: string[]) => execFileSync('git', ['-C', source, '-c', 'user.name=T', '-c', 'user.email=t@example.org', ...args], { encoding: 'utf8' })

// Stands in for Vocorum: says which version ran and with what, then what setup's last lines say.
function version(name: string, url = 'http://localhost:47999') {
  fs.mkdirSync(path.join(source, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(source, 'bin/vocorum.js'), `console.log('${name} ran ' + process.argv.slice(2).join(' '))\n${url ? `if (process.argv[2] === 'setup') console.log('Open ${url} in a browser on this computer.')` : ''}\n`)
  git('add', '-A')
  git('commit', '-qm', name)
}
const surroundings = () => ({ HOME: home, PATH: `${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`, VOCORUM_REPO: source })
const install = (env: Record<string, string> = {}) => {
  const run = spawnSync('sh', [script, '--no-browser'], { encoding: 'utf8', cwd: root, timeout: 20_000, env: { ...surroundings(), ...env } })
  return { code: run.status, said: `${run.stdout}${run.stderr}` }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-install-'))
  home = path.join(root, 'home')
  source = path.join(root, 'source')
  fs.mkdirSync(home)
  fs.mkdirSync(source)
  execFileSync('git', ['init', '-q', source])
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

test.skipIf(!unix)('a computer without Node.js gets the one that was tried, and never one with another checksum', () => {
  // The programs the script calls, without node; curl writes down what it is asked for and brings something else.
  const bin = path.join(root, 'bin'), asked = path.join(root, 'asked')
  fs.mkdirSync(bin)
  for (const name of ['sh', 'uname', 'mkdir', 'dirname', 'cat', 'ln', 'rm', 'readlink', 'mktemp', 'cut', 'sha256sum', 'shasum', 'tar', 'git', 'sysctl', 'grep', 'head', 'sed', 'tr']) {
    const at = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim()
    if (at) fs.symlinkSync(at, path.join(bin, name))
  }
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\necho "$*" >> ${asked}\nwhile [ $# -gt 0 ]; do [ "$1" != -o ] || echo other > "$2"; shift; done\n`, { mode: 0o755 })
  const { code, said } = install({ PATH: bin })
  expect(code).toBe(1)
  expect(said).toContain('did not match its checksum. Nothing was installed.')
  expect(fs.existsSync(path.join(home, '.vocorum-node'))).toBe(false)
  const lines = fs.readFileSync(asked, 'utf8').trim().split('\n')
  expect(lines).toHaveLength(1)
  const tried = /^ {2}version=(v[\d.]+)$/m.exec(fs.readFileSync(script, 'utf8'))![1]!
  expect(lines[0]).toContain(`https://nodejs.org/dist/${tried}/node-${tried}-`)
  // Windows gets the same one.
  expect(fs.readFileSync(path.join(path.dirname(script), 'install.ps1'), 'utf8')).toContain(`$version = '${tried}'`)
})

test.skipIf(!unix)('run again, it gets the newest version before setting up', () => {
  version('first')
  expect(install()).toMatchObject({ code: 0, said: expect.stringContaining('first ran setup --open') })
  version('second')
  expect(install()).toMatchObject({ code: 0, said: expect.stringContaining('second ran setup --open') })
})

test.skipIf(!unix)('a history begun anew is followed by a clone with no work of its own, also when the first try was cut off', () => {
  version('first')
  install()
  const clone = path.join(home, 'vocorum')
  const anew = (name: string) => {
    git('checkout', '-q', '--orphan', name)
    version(name)
    git('branch', '-M', 'main')
  }
  git('branch', '-M', 'main')
  execFileSync('git', ['-C', clone, 'branch', '-q', '-M', 'main'])
  execFileSync('git', ['-C', clone, 'fetch', '-q'])
  execFileSync('git', ['-C', clone, 'branch', '-q', '-u', 'origin/main'])
  anew('second')
  execFileSync('git', ['-C', clone, 'fetch', '-q'])
  expect(install().said).toContain('second ran setup --open')
  fs.writeFileSync(path.join(clone, 'mine.txt'), 'mine')
  execFileSync('git', ['-C', clone, 'add', '-A'])
  execFileSync('git', ['-C', clone, '-c', 'user.name=T', '-c', 'user.email=t@example.org', 'commit', '-qm', 'mine'])
  anew('third')
  const { said } = install()
  expect(said).toContain('Could not get the newest version')
  expect(said).toContain('second ran setup --open')
})

test.skipIf(!unix)('a hub that is set up updates with its own update, which backs up first', () => {
  version('first')
  install()
  fs.mkdirSync(path.join(home, '.vocorum'))
  fs.writeFileSync(path.join(home, '.vocorum/config.json'), '{}')
  const { code, said } = install()
  expect(code).toBe(0)
  expect(said.indexOf('first ran update --yes')).toBeGreaterThan(-1)
  expect(said.indexOf('first ran setup --open')).toBeGreaterThan(said.indexOf('first ran update --yes'))
})

test.skipIf(!unix)('a download that fails says so and leaves nothing in the way of the next try', () => {
  const failed = install({ VOCORUM_REPO: path.join(root, 'nowhere') })
  expect(failed.code).toBe(1)
  expect(failed.said).toContain('Check the internet connection')
  expect(fs.existsSync(path.join(home, 'vocorum'))).toBe(false)
  // One cut off part of the way, by an earlier try.
  fs.mkdirSync(path.join(home, 'vocorum.part/.git'), { recursive: true })
  version('first')
  expect(install().code).toBe(0)
  expect(fs.existsSync(path.join(home, 'vocorum.part'))).toBe(false)
})

test.skipIf(!unix)('half a clone from before is named, not run', () => {
  version('first')
  fs.mkdirSync(path.join(home, 'vocorum/.git'), { recursive: true })
  const { code, said } = install()
  expect(code).toBe(1)
  expect(said).toContain('holds only part of Vocorum')
  expect(said).not.toContain('MODULE_NOT_FOUND')
})

test.skipIf(!unix)('a setup that ends with the hub down is a failure, not "running"', () => {
  version('first', '')
  const { code, said } = install()
  expect(code).toBe(1)
  expect(said).not.toContain('Vocorum is running')
})

test.skipIf(!unix)('the folder may be written with a slash at the end, or from where you are', () => {
  version('first')
  for (const folder of [`${root}/apps/vocorum/`, 'here/vocorum']) {
    expect(install({ VOCORUM_HOME: folder })).toMatchObject({ code: 0, said: expect.stringContaining('first ran setup --open') })
    expect(fs.readdirSync(path.dirname(path.resolve(root, folder)))).toEqual(['vocorum'])
  }
})

test.skipIf(!unix)('a second install at the same time waits its turn, and one that died is no reason to', async () => {
  version('first')
  const go = path.join(root, 'go')
  fs.appendFileSync(path.join(source, 'bin/vocorum.js'), `const fs = await import('node:fs')\nwhile (!fs.existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 50))\n`)
  fs.writeFileSync(path.join(source, 'package.json'), '{"type":"module"}')
  git('add', '-A')
  git('commit', '-qm', 'one that takes a while')
  const first = spawn('sh', [script, '--no-browser'], { env: surroundings(), stdio: 'ignore' })
  const ended = once(first, 'exit')
  try {
    await waitFor(() => fs.existsSync(path.join(home, 'vocorum/bin/vocorum.js')))
    expect(install()).toMatchObject({ code: 1, said: expect.stringContaining('already being installed') })
  } finally {
    fs.writeFileSync(go, '')
  }
  expect((await ended)[0]).toBe(0)
  expect(fs.readdirSync(home)).toEqual(['vocorum'])
  const gone = spawnSync(process.execPath, ['-e', '']).pid
  const boot = spawnSync('sh', ['-c', 'cat /proc/sys/kernel/random/boot_id 2>/dev/null || sysctl -n kern.bootsessionuuid'], { encoding: 'utf8' }).stdout.trim()
  // Its process is gone; or the computer started again since, and its number is another program's now.
  for (const left of [`${gone}:${boot}`, `${process.pid}:before-the-power-cut`]) {
    fs.symlinkSync(left, path.join(home, 'vocorum.installing'))
    expect(install().code).toBe(0)
    expect(fs.readdirSync(home)).toEqual(['vocorum'])
  }
})

// A built checkout whose hub is this one line.
function built(hub: string) {
  const repo = path.join(root, 'built')
  for (const f of ['dist', 'web/dist']) fs.mkdirSync(path.join(repo, f), { recursive: true })
  fs.writeFileSync(path.join(repo, 'web/dist/index.html'), '')
  fs.writeFileSync(path.join(repo, 'dist/hub.mjs'), hub)
  return { open: true, service: false, yes: false, dryRun: false, json: true, repo }
}
const start = async (hub: string) => (await setup(hubPaths(path.join(root, 'state')), built(hub))).steps.find((s) => s.step === 'start')

test('an error nobody caught is the reason, not the version Node ends with, and no piece of a file', async () => {
  expect(await start("throw new Error('twin.db is locked')\n")).toMatchObject({ status: 'failed', detail: 'the hub did not start: twin.db is locked' })
  expect((await start("await import('nothing-here')\n"))!.detail).toContain("Cannot find package 'nothing-here'")
  const damaged = await start(`JSON.parse('{"privateKey":"aGVsbG8"x}')\n`)
  expect(damaged!.detail).toContain('JSON')
  expect(damaged!.detail).not.toContain('Vsb')
})

test('a hub that takes long to start is not called one that did not', async () => {
  const step = await start('setTimeout(() => {}, 8000)\n')
  expect(step).toMatchObject({ status: 'failed', detail: 'the hub is still starting after 2 s' })
})

test('setup leaves the hub alone while an update switches it', async () => {
  const paths = hubPaths(path.join(root, 'state'))
  initHub(paths, { port: 47999 })
  const lock = path.join(paths.root, 'update.lock')
  fs.writeFileSync(lock, String(process.ppid))
  await expect(setup(paths, built(''))).rejects.toThrow('An update is being installed')
  // The computer lost power in the middle of one, and another program has its number now.
  fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, started: 'before' }))
  expect((await setup(paths, built('process.exit(1)'))).steps.length).toBeGreaterThan(0)
})

test('another program on the hub’s port is not taken for the hub, nor given its token', async () => {
  const paths = hubPaths(path.join(root, 'state'))
  const given: string[] = []
  const other = http.createServer((req, res) => {
    given.push(req.headers.authorization ?? '')
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r))
  try {
    const config = initHub(paths, { port: (other.address() as AddressInfo).port })
    expect(await hubLatency(config, paths)).toBe('other')
    expect(given).toEqual([''])
  } finally {
    other.close()
  }
})

test('installing again keeps a hub whose devices sign in that way', async () => {
  const paths = hubPaths(path.join(root, 'state'))
  const again = { ...built('process.exit(1)'), again: true }
  initHub(paths, { port: 47999, privateListener: { address: '127.0.0.2', port: 47998, httpPort: 47997, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.2/32'] } })
  const kept = await setup(paths, again)
  expect(loadConfig(paths)!.localAccess ?? null).toBe(null)
  expect(kept).toMatchObject({ open: null, devices: 'https://hub.home.arpa:47998' })
  // One open on this computer stays open, and --open alone still opens it: the person says so.
  expect((await setup(paths, { ...again, again: false })).open).toBe('http://localhost:47999')
  expect((await setup(paths, again)).open).toBe('http://localhost:47999')
})

test('installing again keeps the sign-in of a hub behind a proxy, and gives it no other way in', async () => {
  const paths = hubPaths(path.join(root, 'state'))
  initHub(paths, { port: 47999, publicUrl: 'https://hub.example.ts.net' })
  const kept = await setup(paths, { ...built('process.exit(1)'), again: true })
  expect(kept).toMatchObject({ open: null, listener: null, devices: 'https://hub.example.ts.net' })
  const config = loadConfig(paths)!
  expect([config.localAccess ?? null, config.privateListener ?? null]).toEqual([null, null])
})

test('installing again keeps a hub that only the app on this computer signs in to; one nobody can enter is opened', async () => {
  const paths = hubPaths(path.join(root, 'state'))
  const again = { ...built('process.exit(1)'), again: true }
  initHub(paths, { port: 47999, privateListener: { address: '127.0.0.1', port: 47998, httpPort: 47997, names: ['localhost'], allowedCidrs: ['127.0.0.1/32'], localApp: true } })
  const store = outsideStore(paths)
  await store.migrate()
  const app = await store.createDevice('desk', null, 'app')
  expect(await setup(paths, again)).toMatchObject({ open: null, devices: null, listener: { localApp: true } })
  expect(loadConfig(paths)!.localAccess ?? null).toBe(null)
  await store.revokeDevice(app.id)
  store.close()
  expect((await setup(paths, again)).open).toBe('http://localhost:47999')
})

test('a setup that stops half-way leaves the database of an older version as it was, and the hub closed', async () => {
  const paths = hubPaths(path.join(root, 'state'))
  initHub(paths, { port: 47999, privateListener: { address: '127.0.0.1', port: 47998, httpPort: 47997, names: ['localhost'], allowedCidrs: ['127.0.0.1/32'], localApp: true } })
  const again = { ...built(''), again: true }
  const old = () => {
    const db = new DatabaseSync(paths.hubDb)
    db.exec("CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER); INSERT INTO devices VALUES ('1', 'desk', 1, NULL)")
    db.close()
  }
  for (const make of [old, () => fs.writeFileSync(paths.hubDb, 'no database at all')]) {
    fs.rmSync(paths.hubDb, { force: true })
    make()
    const before = fs.readFileSync(paths.hubDb), files = fs.readdirSync(paths.root)
    // It cannot build here, and stops.
    await expect(setup(paths, { ...again, repo: path.join(root, 'nothing') })).rejects.toThrow('The build did not finish')
    expect(fs.readFileSync(paths.hubDb).equals(before)).toBe(true)
    expect(fs.readdirSync(paths.root)).toEqual(files)
    const said = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { steps } = await setup(paths, { ...again, dryRun: true })
    said.mockRestore()
    expect(steps.map((s) => s.detail).join()).not.toContain('open on this computer')
  }
})

test.skipIf(!unix)('a hub with no address for a browser: the script says to open the app, and has not failed', () => {
  version('first', '')
  expect(install()).toMatchObject({ code: 1, said: expect.stringContaining('Setup did not finish') })
  fs.appendFileSync(path.join(source, 'bin/vocorum.js'), `console.log('Open the Vocorum app on this computer. It signs in as before.')\n`)
  git('commit', '-qam', 'app only')
  expect(install()).toMatchObject({ code: 0, said: expect.stringContaining('Vocorum is running. Open the Vocorum app on this computer.') })
})

test('setup says at once why the hub did not start', async () => {
  const repo = built("console.error('listen EADDRINUSE: address already in use 127.0.0.1:47300')\nprocess.exit(1)\n")
  const began = performance.now()
  const result = await setup(hubPaths(path.join(root, 'state')), repo)
  expect(result.steps.find((s) => s.step === 'start')).toMatchObject({ status: 'failed', detail: 'the hub did not start: another program on this computer is using its port (47300)' })
  // It waited 15 s for a process that had already ended.
  expect(performance.now() - began).toBeLessThan(12_000)
})
