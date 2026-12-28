// A setup, an import or a download goes on beside the hub (detach in src/discord/local.ts). Before the hub's folder is
// moved aside or removed, all of them have ended: one that went on wrote into the folder that came to its place.
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { endJobs, jobs, workingJobs, type Job } from '../src/background-jobs.ts'
import { detach } from '../src/discord/local.ts'
import { stopAll } from '../src/leave.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-end-jobs-')), others: ChildProcess[] = []
afterAll(() => { for (const p of others) p.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }) })
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const other = (...args: string[]) => { const p = spawn(process.execPath, args, { stdio: 'ignore', env: { ...process.env, VOCORUM_DIR: path.join(dir, 'other') } }); others.push(p); return p.pid! }

// One that sets something up: it says so in the hub's folder all the time, and a program it started gets something.
// Each ends by itself after two minutes: what they start is nobody's once they are ended, and a broken off run ends nothing.
const cli = path.join(dir, 'vocorum.js'), KEEPS = "setTimeout(() => {}, 120_000)"
fs.writeFileSync(cli, `
const fs = require('fs'), path = require('path'), root = process.env.VOCORUM_DIR, name = process.argv[2]
if (name === 'stubborn') process.on('SIGTERM', () => {})
const gets = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(KEEPS)}], { stdio: 'ignore' })
const say = () => { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(path.join(root, name + '.said'), String(gets.pid)) }
say(); setInterval(say, 20); setTimeout(() => process.exit(), 120_000)`)
const folder = (name: string) => { const paths = hubPaths(path.join(dir, name)); fs.mkdirSync(paths.root, { recursive: true }); return paths }

test('all that was begun for a folder has ended before it is moved, with what it started, and nothing else is touched', async () => {
  const paths = folder('hub')
  await detach(paths, 'connect', ['connect'], { cli, unit: false })
  await detach(paths, 'talk-setup', ['stubborn'], { cli, unit: false })
  const said = (name: string) => path.join(paths.root, `${name}.said`)
  await expect.poll(() => ['connect', 'stubborn'].every((name) => fs.existsSync(said(name)) && fs.readFileSync(said(name), 'utf8') !== '')).toBe(true)
  const gets = ['connect', 'stubborn'].map((name) => Number(fs.readFileSync(said(name), 'utf8'))), began = (await jobs(paths)).map((j) => j.pid!)
  // The number of one that ended long ago, or that a backup brought from another computer, is somebody else's by now.
  const file = path.join(paths.root, 'jobs.json'), list = JSON.parse(fs.readFileSync(file, 'utf8')) as Job[]
  const stranger = other('-e', KEEPS), later = other(cli, 'elsewhere')
  const old = { unit: null, log: '/nowhere', started: '2026-01-01T00:00:00Z' }
  fs.writeFileSync(file, JSON.stringify([...list, { ...old, name: 'import', pid: stranger }, { ...old, name: 'purge-1', pid: later, mark: 'another start' }, { ...old, name: 'purge-2', pid: later }]))
  expect((await workingJobs(paths)).sort()).toEqual(['connect', 'talk-setup'])

  await stopAll(null, paths, '/nowhere')
  expect([...began, ...gets].filter(alive)).toEqual([])
  expect([stranger, later].every(alive)).toBe(true)
  expect(await workingJobs(paths)).toEqual([])
  // Nobody makes the folder again.
  fs.renameSync(paths.root, `${paths.root}.before`)
  await new Promise((done) => setTimeout(done, 300))
  expect(fs.existsSync(paths.root)).toBe(false)
  await endJobs(paths)
}, 60_000)

test('an update at work is waited for: it would start the hub again', async () => {
  const paths = folder('updates')
  fs.writeFileSync(path.join(paths.root, 'update.lock'), JSON.stringify(other('-e', KEEPS)))
  await expect(stopAll(null, paths, '/nowhere')).rejects.toThrow('Vocorum is being updated. Try again when that is done.')
  // Also where the hub is stopped: the update stopped it.
  await detach(paths, 'update', ['update'], { cli, unit: false })
  await expect(endJobs(paths)).rejects.toThrow('Vocorum is being updated.')
  const [update] = await jobs(paths)
  expect(update!.running).toBe(true)
  fs.rmSync(path.join(paths.root, 'update.lock'))
  await endJobs(paths)
  expect(alive(update!.pid!)).toBe(false)
}, 30_000)

test('the job that asks for it goes on: what was begun is the parent of what runs', async () => {
  const paths = folder('itself'), asks = path.join(dir, 'asks', 'vocorum.js'), done = path.join(dir, 'done')
  fs.mkdirSync(path.dirname(asks))
  const inner = `const { endJobs } = await import(${JSON.stringify(path.resolve('src/background-jobs.ts'))}); await endJobs({ root: process.env.VOCORUM_DIR }); (await import('node:fs')).writeFileSync(${JSON.stringify(done)}, 'yes')`
  fs.writeFileSync(asks, `setTimeout(() => require('child_process').spawn(process.execPath, ['--import', ${JSON.stringify(import.meta.resolve('tsx'))}, '--input-type=module', '-e', ${JSON.stringify(inner)}], { stdio: 'inherit' }).on('exit', () => process.exit(0)), 1000)`)
  await detach(paths, 'asks', ['asks'], { cli: asks, unit: false })
  await expect.poll(() => fs.existsSync(done), { timeout: 30_000 }).toBe(true)
}, 60_000)
