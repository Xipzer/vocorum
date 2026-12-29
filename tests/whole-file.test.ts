// What the hub cannot make again (whose hub it is, its keys) survives a disk that fills up or a
// computer that stops in the middle of a save.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { hubPaths, initHub, loadConfig, readSecret, type HubPaths } from '../src/config.ts'
import { loadVapidKeys } from '../src/push.ts'
import { writeImage } from '../src/settings.ts'
import { flushTree, writeWhole } from '../src/whole-file.ts'

let root: string, paths: HubPaths
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-whole-'))
  paths = hubPaths(path.join(root, 'hub'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

// The disk is full: a file can still be opened, which empties it, but nothing goes into it.
function fullDisk() {
  const full = () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }) }
  vi.spyOn(fs, 'writeSync').mockImplementation(full)
  vi.spyOn(fs, 'writeFileSync').mockImplementation((file, _data, options) => {
    if (typeof file !== 'number') fs.closeSync(fs.openSync(file, (options as { flag?: string } | undefined)?.flag ?? 'w', 0o600))
    full()
  })
}
const names = () => fs.readdirSync(paths.root).sort()

test('a setting saved on a full disk is refused, and the hub is still the same hub', () => {
  const first = initHub(paths, { publicUrl: 'https://hub.example.test' })
  const before = names()
  fullDisk()
  expect(() => initHub(paths, { updates: 'auto' })).toThrow('ENOSPC')
  vi.restoreAllMocks()
  expect(loadConfig(paths)).toEqual(first)
  expect(names()).toEqual(before)
  expect(initHub(paths, { updates: 'auto' })).toEqual({ ...first, updates: 'auto' })
})

test('keys and pictures are whole or not there', () => {
  initHub(paths)
  const picture = path.join(paths.media, 'one.png')
  writeImage(picture, Buffer.from('first picture'))
  fullDisk()
  expect(() => loadVapidKeys(paths.vapid)).toThrow('ENOSPC')
  expect(() => writeImage(picture, Buffer.from('second'))).toThrow('ENOSPC')
  vi.restoreAllMocks()
  expect(fs.existsSync(paths.vapid)).toBe(false)
  expect(loadVapidKeys(paths.vapid)).toEqual({ ...loadVapidKeys(paths.vapid), made: true })
  expect(fs.readFileSync(picture, 'utf8')).toBe('first picture')
  expect(fs.readdirSync(paths.media)).toEqual(['one.png'])
})

test('what the hub makes again by itself is whole too, and is not waited for on the disk', () => {
  initHub(paths)
  const file = path.join(paths.root, 'made.json')
  const synced = vi.spyOn(fs, 'fsyncSync')
  writeWhole(file, 'first', { made: true })
  expect(synced).not.toHaveBeenCalled()
  fullDisk()
  expect(() => writeWhole(file, 'second', { made: true })).toThrow('ENOSPC')
  vi.restoreAllMocks()
  expect(fs.readFileSync(file, 'utf8')).toBe('first')
  expect(names().filter((name) => name.endsWith('.tmp'))).toEqual([])
})

test('two programs that write the same file at once never break each other, and what a stopped one left goes', async () => {
  const dir = path.join(root, 'shared')
  const file = path.join(dir, 'update.json')
  fs.mkdirSync(dir)
  // One left by a version with one name for all, one by a process that is gone, one that is not a write of this file.
  const gone = spawn(process.execPath, ['-e', '0'])
  await new Promise((resolve) => gone.once('exit', resolve))
  for (const left of ['update.json.tmp', `update.json.${gone.pid}.tmp`, 'update.json.notes.tmp']) fs.writeFileSync(path.join(dir, left), 'half')
  const old = new Date(Date.now() - 120_000)
  for (const left of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, left), old, old)
  const script = `const { writeWhole } = await import(${JSON.stringify(path.resolve('src/whole-file.ts'))})
    const [file, word] = process.argv.slice(-2)
    for (const end = Date.now() + 1500; Date.now() < end;) writeWhole(file, JSON.stringify({ word, long: word.repeat(5000) }), { made: true })`
  const writer = (word: string) => new Promise<string>((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, file, word], { stdio: ['ignore', 'ignore', 'pipe'] })
    let said = ''
    child.stderr.on('data', (data) => (said += data))
    child.once('exit', (code) => resolve(code === 0 ? '' : said || String(code)))
  })
  expect(await Promise.all([writer('a'), writer('b')])).toEqual(['', ''])
  const { word, long } = JSON.parse(fs.readFileSync(file, 'utf8')) as { word: string; long: string }
  expect(long).toBe(word.repeat(5000))
  expect(fs.readdirSync(dir).sort()).toEqual(['update.json', 'update.json.notes.tmp'])
}, 30_000)

test('a write of an earlier version that is still going on is left alone, and what cannot be tidied fails no write', () => {
  const dir = path.join(root, 'earlier')
  const file = path.join(dir, 'update.json')
  fs.mkdirSync(dir)
  // The updater that installs this version still writes under the one name, while the new hub writes its first state.
  fs.writeFileSync(`${file}.tmp`, 'from the updater')
  writeWhole(file, 'from the hub')
  fs.renameSync(`${file}.tmp`, file)
  expect(fs.readFileSync(file, 'utf8')).toBe('from the updater')
  // A young one that nobody finishes goes at a later write.
  fs.writeFileSync(`${file}.tmp`, 'half')
  writeWhole(file, 'second')
  expect(fs.existsSync(`${file}.tmp`)).toBe(true)
  fs.utimesSync(`${file}.tmp`, 0, 0)
  writeWhole(file, 'third')
  expect(fs.existsSync(`${file}.tmp`)).toBe(false)

  const key = path.join(dir, 'key')
  vi.spyOn(fs, 'readdirSync').mockImplementation(() => { throw new Error('EACCES') })
  expect(() => writeWhole(key, 'secret')).not.toThrow()
  vi.restoreAllMocks()
  expect(fs.readFileSync(key, 'utf8')).toBe('secret')
})

test('an empty key protects nothing: it is refused, and setup makes a new one', () => {
  initHub(paths)
  const token = readSecret(paths.adminToken)
  fs.writeFileSync(paths.signingKey, '')
  expect(() => readSecret(paths.signingKey)).toThrow(/signing-key is empty.*vocorum setup/)
  initHub(paths)
  expect(readSecret(paths.signingKey)).toMatch(/^[0-9a-f]{64}$/)
  expect(readSecret(paths.adminToken)).toBe(token)
})

test('a hub whose config is gone or unreadable says so, and is never set up as a new hub', () => {
  initHub(paths)
  fs.writeFileSync(paths.hubDb, 'the databases are still here')
  // With its last good copy it comes back (hard-stop-files.test.ts).
  fs.rmSync(path.join(paths.root, 'last-good'), { recursive: true })
  fs.writeFileSync(paths.config, '')
  expect(() => loadConfig(paths)).toThrow(/config\.json cannot be read.*backups/)
  fs.rmSync(paths.config)
  expect(() => initHub(paths)).toThrow(/config\.json is missing.*backups/)
  expect(fs.existsSync(paths.config)).toBe(false)
})

test('a folder other programs wrote is flushed whole, also where the system cannot do it at once', async () => {
  const dir = path.join(root, 'programs')
  fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true })
  for (const file of ['one', 'a/two', 'a/b/three']) fs.writeFileSync(path.join(dir, file), file)
  fs.symlinkSync('one', path.join(dir, 'link'))
  await flushTree(dir)
  const opened: string[] = []
  const open = fs.promises.open.bind(fs.promises)
  vi.spyOn(fs.promises, 'open').mockImplementation((at, ...rest) => { opened.push(path.relative(dir, String(at)).replaceAll(path.sep, '/')); return open(at, ...rest) })
  const saved = process.env['PATH']
  process.env['PATH'] = root
  const at = vi.fn()
  try {
    await flushTree(dir, { at })
    expect(opened.sort()).toEqual(['a/b/three', 'a/two', 'one'])
    expect(at.mock.calls.map(([share]) => Math.round(share * 3))).toEqual([1, 2, 3])
    await expect(flushTree(dir, { signal: AbortSignal.abort() })).rejects.toThrow(/abort/i)
    expect(opened).toHaveLength(3)
  } finally { process.env['PATH'] = saved }
})
