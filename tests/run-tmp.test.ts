import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import { theirKimaki } from '../src/discord/login.ts'
import { lookAtDiscord } from '../src/discord/theirs.ts'
import { kimakiDirs } from '../src/links.ts'
import { inMemory, sweepRuns } from './run-tmp.ts'

const root = path.resolve(import.meta.dirname, '..')
const runs = (dir: string) => fs.readdirSync(dir).filter((name) => name.startsWith('vocorum-run-'))
// A run as its config begins one, that leaves a file as a browser does.
const run = (base: string, then: string) => {
  const code = `import { ownTmp } from './tests/run-tmp.ts'; import fs from 'node:fs'; import os from 'node:os'; ownTmp(); ownTmp(); fs.writeFileSync(os.tmpdir() + '/Blob-x', 'x'); console.log(os.tmpdir()); ${then}`
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { cwd: root, env: { ...process.env, TMPDIR: base }, stdio: ['ignore', 'pipe', 'inherit'] })
  return { child, dir: new Promise<string>((r) => child.stdout.once('data', (d) => r(String(d).trim()))), over: new Promise((r) => child.once('exit', r)) }
}

test('a run has a temporary folder of its own, gone when it ends; a killed run\'s goes when the next begins, a running one\'s stays', async () => {
  expect(path.basename(os.tmpdir()), 'this run').toMatch(/^vocorum-run-/)
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'runs-'))
  const ended = run(base, '')
  expect(path.dirname(await ended.dir)).toBe(base)
  await ended.over
  expect(runs(base)).toEqual([])

  const killed = run(base, 'setInterval(() => {}, 1000)'), going = run(base, 'setInterval(() => {}, 1000)')
  try {
    const left = await killed.dir, kept = await going.dir
    killed.child.kill('SIGKILL')
    await killed.over
    expect(fs.existsSync(left)).toBe(true)
    await run(base, '').over
    expect(runs(base)).toEqual([path.basename(kept)])
    // Another sandbox's cannot be asked: after a day.
    const other = path.join(base, 'vocorum-run-1-1-1')
    fs.mkdirSync(other)
    sweepRuns(base)
    expect(fs.existsSync(other)).toBe(true)
    sweepRuns(base, Date.now() + 90_000_000)
    expect(fs.existsSync(other)).toBe(false)
    expect(fs.existsSync(kept)).toBe(true)
  } finally { going.child.kill('SIGKILL') }
})

test('a hub or a demo started by hand and killed leaves nothing once the next begins', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hand-'))
  for (const start of ["(await import('./tests/helpers.ts')).startTestHub()", "(await import('./scripts/demo-hub.ts')).startDemoHub()"]) {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `const t = await ${start}; console.log(t.paths.root); setInterval(() => {}, 1000)`], { cwd: root, env: { ...process.env, TMPDIR: base }, stdio: ['ignore', 'pipe', 'ignore'] })
    const over = new Promise((r) => child.once('exit', r))
    let said = ''
    child.stdout.on('data', (d) => { said += String(d) })
    try { await vi.waitFor(() => expect(said).toMatch(/vocorum-(test|demo)-\w+\n/), { timeout: 40_000, interval: 50 }) } finally { child.kill('SIGKILL') }
    await over
    expect(runs(base), start).toHaveLength(1)
    await run(base, '').over
    // tsx keeps what it made of our sources there.
    expect(fs.readdirSync(base).filter((name) => !name.startsWith('tsx-')), start).toEqual([])
  }
}, 90_000)

test.skipIf(process.platform !== 'linux')('a run keeps its files in memory where there is room and programs may run from it, and nobody named a folder', () => {
  const file = (name: string, text: string) => { const at = path.join(os.tmpdir(), name); fs.writeFileSync(at, text); return at }
  const mounts = (options: string) => file('mounts', `none /dev/shm tmpfs ${options} 0 0\n`), free = (kb: number) => file('meminfo', `MemTotal: 1 kB\nMemAvailable:   ${kb} kB\n`)
  const much = 64 * 2 ** 20
  const room = vi.spyOn(fs, 'statfsSync').mockReturnValue({ bavail: 2 ** 24, bsize: 4096 } as fs.StatsFs), may = vi.spyOn(fs, 'accessSync').mockReturnValue(undefined)
  for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, undefined)
  try {
    expect(inMemory(mounts('rw,nosuid'), free(much))).toBe('/dev/shm')
    expect(inMemory(mounts('rw,noexec'), free(much))).toBeNull()
    expect(inMemory(mounts('rw,nosuid'), free(4 * 2 ** 20))).toBeNull()
    expect(inMemory(file('mounts', 'none / ext4 rw 0 0\n'), free(much))).toBeNull()
    room.mockReturnValue({ bavail: 2 ** 14, bsize: 4096 } as fs.StatsFs)
    expect(inMemory(mounts('rw,nosuid'), free(much)), 'a container\'s').toBeNull()
    room.mockReturnValue({ bavail: 2 ** 24, bsize: 4096 } as fs.StatsFs)
    const at = mounts('rw,nosuid'), left = free(much)
    vi.stubEnv('TMPDIR', '/somewhere')
    expect(inMemory(at, left), 'a folder was named').toBeNull()
  } finally { room.mockRestore(); may.mockRestore(); vi.unstubAllEnvs() }
})

test('no hub of a test reads the Kimaki of whoever runs it: that one has a real login for Discord', async () => {
  expect(theirKimaki().startsWith(os.homedir())).toBe(false)
  expect(kimakiDirs(os.tmpdir())).toEqual([])
  expect(await lookAtDiscord()).toBeNull()
  const src = path.join(root, 'src')
  const named = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && /homedir\(\), '\.kimaki'/.test(fs.readFileSync(path.join(src, f), 'utf8')))
  expect(named, 'theirKimaki() names it').toEqual([path.join('discord', 'login.ts')])
})

test('no test names the system\'s temporary folder itself: it would be left there', () => {
  const said = fs.readdirSync(import.meta.dirname).filter((f) => f.endsWith('.ts') && f !== path.basename(import.meta.filename))
    .filter((f) => /(mkdtemp|mkdir|writeFile|copyFile|createWriteStream|screenshot)\w*\([^\n]*['"`]\/tmp/.test(fs.readFileSync(path.join(import.meta.dirname, f), 'utf8').replaceAll(/process\.env\['TMPDIR'\] \?\? '\/tmp'/g, '')))
  expect(said).toEqual([])
})
