// What the hub cannot make again (whose hub it is, its keys) survives a disk that fills up or a
// computer that stops in the middle of a save.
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
  expect(loadVapidKeys(paths.vapid)).toEqual(loadVapidKeys(paths.vapid))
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
  expect(names()).not.toContain('made.json.tmp')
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
