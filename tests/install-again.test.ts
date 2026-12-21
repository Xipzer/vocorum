// Installing when something went wrong: running the install script again must finish the job, bring
// the newest version, and never say Vocorum runs when it does not. The real script runs against a
// small stand-in repository; nothing is downloaded and no service is touched.

import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { setup } from '../src/setup.ts'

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
const install = (env: Record<string, string> = {}) => {
  const run = spawnSync('sh', [script, '--no-browser'], { encoding: 'utf8', env: { HOME: home, PATH: `${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`, VOCORUM_REPO: source, ...env } })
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

test.skipIf(!unix)('run again, it gets the newest version before setting up', () => {
  version('first')
  expect(install()).toMatchObject({ code: 0, said: expect.stringContaining('first ran setup --open') })
  version('second')
  expect(install()).toMatchObject({ code: 0, said: expect.stringContaining('second ran setup --open') })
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

test('setup says at once why the hub did not start', async () => {
  const repo = path.join(root, 'built')
  for (const f of ['dist', 'web/dist']) fs.mkdirSync(path.join(repo, f), { recursive: true })
  fs.writeFileSync(path.join(repo, 'web/dist/index.html'), '')
  fs.writeFileSync(path.join(repo, 'dist/hub.mjs'), "console.error('listen EADDRINUSE: address already in use 127.0.0.1:47300')\nprocess.exit(1)\n")
  const began = performance.now()
  const result = await setup(hubPaths(path.join(root, 'state')), { open: true, service: false, yes: false, dryRun: false, json: true, repo })
  expect(result.steps.find((s) => s.step === 'start')).toMatchObject({ status: 'failed', detail: 'the hub did not start: another program on this computer is using its port (47300)' })
  // It waited 15 s for a process that had already ended.
  expect(performance.now() - began).toBeLessThan(12_000)
})
