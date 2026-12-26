// A hub takes the version its publisher signed, and nothing else that lies on the page. Made-up keys,
// a made-up page and real git checkouts.

import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, expect, test } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { handOver, KEYS, provesItself, signText, trust, UPDATE, type Pair } from '../src/update-trust.ts'
import { apply, check, moveTo, publisherSilent, toMerge } from '../src/updates.ts'

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-signed-'))
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const maker = () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
  return { secret: privateKey, open: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64') }
}
const [key, spare, thief, key1, spare1, key2, spare2] = Array.from({ length: 7 }, maker) as [M, M, M, M, M, M, M]
type M = ReturnType<typeof maker>
const built = { ...trust }
const pair0: Pair = { pair: 0, key: key.open, spare: spare.open }

let n = 0
let dir = '', page = '', writer = '', hub = '', signer = ''
const paths = () => hubPaths(path.join(dir, 'state'))
beforeEach(() => {
  dir = path.join(work, String(++n))
  ;[page, writer, hub, signer] = ['page.git', 'writer', 'hub', 'signer'].map((name) => path.join(dir, name)) as [string, string, string, string]
  fs.mkdirSync(path.join(dir, 'state'), { recursive: true })
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', page])
  execFileSync('git', ['init', '-q', '-b', 'main', writer])
  git(writer, 'remote', 'add', 'origin', page)
  publish('First release')
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', page, hub])
  execFileSync('git', ['init', '-q', '-b', 'signed', signer])
  git(signer, 'remote', 'add', 'origin', page)
  trust.keys = pair0
  trust.required = true
})
afterEach(() => {
  trust.keys = null
  trust.required = false
})
afterAll(() => fs.rmSync(work, { recursive: true, force: true }))

function publish(title: string, ...push: string[]) {
  fs.writeFileSync(path.join(writer, 'notes.txt'), `${title}\n`)
  git(writer, 'add', '-A')
  git(writer, 'commit', '-q', '-m', title)
  git(writer, 'push', '-q', ...push, 'origin', 'main')
  return git(writer, 'rev-parse', 'HEAD')
}
function put(files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(signer, name)), { recursive: true })
    fs.writeFileSync(path.join(signer, name), text)
  }
  git(signer, 'add', '-A')
  git(signer, 'commit', '-q', '--allow-empty', '-m', 'Signed')
  git(signer, 'push', '-q', 'origin', 'signed')
}
const version = (commit: string, by: M = key, at = new Date().toISOString(), first = UPDATE) => {
  const { text, signature } = signText(first, { commit, at }, by.secret)
  return { 'update.txt': text, 'update.sig': signature }
}
const change = (pair: number, next: M, nextSpare: M, by: M) => {
  const { text, signature } = signText(KEYS, { pair, key: next.open, spare: nextSpare.open, at: new Date().toISOString() }, by.secret)
  return { [`keys/${pair}.txt`]: text, [`keys/${pair}.sig`]: signature }
}
const install = (commit: string) => git(hub, 'merge', '-q', '--ff-only', commit)

test('a hub takes the newest signed version, not the tip, and finds the next one after it', async () => {
  const two = publish('Second')
  publish('Third, not signed yet')
  put(version(two))
  expect(await check(paths(), hub)).toMatchObject({ supported: true, blocked: null, target: two, available: [{ title: 'Second' }] })
  // It came by its id alone, as the page's branch may be anything by then.
  git(hub, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  install(two)
  git(hub, 'update-ref', 'refs/vocorum/installed', two)
  expect(await check(paths(), hub)).toMatchObject({ target: null, blocked: null })
  const four = publish('Fourth')
  put(version(four))
  expect(await check(paths(), hub)).toMatchObject({ target: four, blocked: null })
  // The same version signed again a week later is not news.
  install(four)
  put(version(four, key, new Date(Date.now() + 1000).toISOString()))
  expect(await check(paths(), hub)).toMatchObject({ target: null, blocked: null, available: [] })
  // An older one is not taken, however well signed.
  put(version(two))
  expect(await check(paths(), hub)).toMatchObject({ target: null, blocked: null })
})

// The page's history is written anew, over the old branch: every version so far with its own date, then the next one.
const beginAnew = (title: string) => {
  const dates = git(writer, 'log', '--reverse', '--format=%ct').split('\n').map(Number)
  git(writer, 'checkout', '-q', '--orphan', `anew-${++n}`)
  for (const [i, at] of [...dates, dates.at(-1)! + 60].entries()) {
    const name = i < dates.length ? `Version ${i} without what was taken out` : title
    fs.writeFileSync(path.join(writer, 'notes.txt'), `${name}\n`)
    git(writer, 'add', '-A')
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', name], { cwd: writer, env: { ...process.env, GIT_COMMITTER_DATE: `${at} +0000` } })
  }
  git(writer, 'push', '-q', '--force', 'origin', 'HEAD:main')
  return git(writer, 'rev-parse', 'HEAD')
}

test('a history begun anew is followed when it is signed, and only then; the old one never comes back', async () => {
  const old = git(hub, 'rev-parse', 'HEAD')
  put(version(old))
  expect(await check(paths(), hub)).toMatchObject({ target: null, blocked: null })
  const anew = beginAnew('Begun anew')
  trust.required = false
  git(page, 'branch', '-D', 'signed')
  expect(await check(paths(), hub)).toMatchObject({ target: null, blocked: expect.stringContaining('does not continue') })
  put(version(anew, thief))
  expect(await check(paths(), hub)).toMatchObject({ target: null, blocked: expect.stringContaining('not signed by Vocorum') })
  put(version(anew))
  expect(await check(paths(), hub)).toMatchObject({ target: anew, blocked: null, available: [{ title: 'Begun anew' }] })

  // What was put beside the code stays, and a file somebody changed since the look stops it with nothing moved.
  fs.writeFileSync(path.join(hub, 'mine.txt'), 'mine\n')
  fs.writeFileSync(path.join(hub, 'notes.txt'), 'by hand\n')
  await expect(moveTo(hub, old, anew)).rejects.toThrow()
  expect(git(hub, 'rev-parse', 'HEAD')).toBe(old)
  git(hub, 'checkout', '-q', '--', 'notes.txt')
  await expect(moveTo(hub, anew, anew)).rejects.toThrow(/moved/)
  await moveTo(hub, old, anew)
  expect(git(hub, 'rev-parse', '--abbrev-ref', 'HEAD', 'HEAD~0').split('\n')[0]).toBe('main')
  expect([git(hub, 'rev-parse', 'HEAD'), git(hub, 'status', '--porcelain'), fs.readFileSync(path.join(hub, 'notes.txt'), 'utf8')]).toEqual([anew, '?? mine.txt', 'Begun anew\n'])

  // Whoever holds the page shows the last signature of the old history again.
  expect(await check(paths(), hub)).toMatchObject({ target: null, blocked: null })
  put(version(old, key, new Date(Date.now() + 5000).toISOString()))
  expect(await check(paths(), hub)).toMatchObject({ target: null, blocked: expect.stringContaining('does not continue') })
})

test('a copy with commits of its own is left alone when the history begins anew, and its commits can be carried over', async () => {
  put(version(git(hub, 'rev-parse', 'HEAD')))
  fs.writeFileSync(path.join(hub, 'mine.txt'), 'mine\n')
  git(hub, 'add', '-A')
  git(hub, 'commit', '-q', '-m', 'Mine')
  const anew = beginAnew('Begun anew')
  put(version(anew))
  expect(await check(paths(), hub)).toMatchObject({ supported: false })
  // docs/update-with-an-agent.md
  expect(await toMerge(hub)).toEqual({ commit: anew, checked: true })
  git(hub, 'rebase', '-q', '--onto', anew, git(hub, 'merge-base', '--fork-point', 'origin/main', 'HEAD'))
  expect(git(hub, 'log', '--format=%s').split('\n')).toEqual(['Mine', 'Begun anew', 'Version 0 without what was taken out'])
})

test('what is not signed, signed by somebody else, for something else, or changed is not installed, and none of its words are shown', async () => {
  const evil = publish('Free money at example.invalid')
  const refused = async (why: RegExp) => {
    const found = await check(paths(), hub)
    expect(found).toMatchObject({ supported: true, target: null, available: [], blocked: expect.stringMatching(why) })
    expect(JSON.stringify(found)).not.toContain('Free money')
    expect(fs.readFileSync(path.join(paths().root, 'update.json'), 'utf8')).not.toContain('Free money')
    await expect(apply(paths(), hub)).rejects.toThrow(why)
    await expect(toMerge(hub)).rejects.toThrow(why)
    expect(git(hub, 'log', '-1', '--format=%s')).toBe('First release')
  }
  await refused(/is not signed/)
  const good = version(evil)
  const files: Array<Record<string, string>> = [
    version(evil, thief),
    version(evil, spare),
    version(evil, key, undefined, 'vocorum-app-list-v1'),
    { ...good, 'update.txt': good['update.txt'].replace(evil, 'a'.repeat(40)) },
    { ...good, 'update.sig': 'nonsense\n' },
    { ...good, 'update.txt': 'x'.repeat(70_000) },
    // The key in use makes itself a new pair: only the spare may.
    { ...change(1, thief, thief, key), ...version(evil, thief) },
  ]
  for (const file of files) {
    put(file)
    await refused(/not signed by Vocorum/)
    // Also before signatures are required: only nothing at all falls back to the tip.
    trust.required = false
    await refused(/not signed by Vocorum/)
    trust.required = true
  }
  put(good)
  git(signer, 'rm', '-q', 'update.sig')
  put({})
  await refused(/not signed by Vocorum/)
  // A bad one never stands in the way of the next good one.
  put(good)
  expect(await check(paths(), hub)).toMatchObject({ target: evil, blocked: null })
})

test('before signatures are required, a page with none works as today; a source without keys never asks for any', async () => {
  const two = publish('Second')
  trust.required = false
  expect(await check(paths(), hub)).toMatchObject({ target: two, blocked: null })
  expect(await toMerge(hub)).toEqual({ commit: two, checked: false })
  trust.keys = null
  put(version(two, thief))
  expect(await check(paths(), hub)).toMatchObject({ target: two, blocked: null })
})

test('a hub that was off during two changes of keys goes straight to the newest; the old keys no longer count', async () => {
  const two = publish('Second')
  put({ ...change(1, key1, spare1, spare), ...change(2, key2, spare2, spare1), ...version(two, key2) })
  expect(await check(paths(), hub)).toMatchObject({ target: two, blocked: null })
  for (const old of [key, key1]) {
    put(version(two, old))
    expect(await check(paths(), hub)).toMatchObject({ target: null, blocked: expect.stringMatching(/not signed by Vocorum/) })
  }
  // One that has the second pair built in needs neither file.
  trust.keys = { pair: 2, key: key2.open, spare: spare2.open }
  git(signer, 'rm', '-q', '-r', 'keys')
  put(version(two, key2))
  expect(await check(paths(), hub)).toMatchObject({ target: two, blocked: null })
  // While there is no spare yet, nobody can change the keys.
  trust.keys = { ...pair0, spare: null }
  put({ ...change(1, thief, thief, thief), ...version(two, thief) })
  expect(await check(paths(), hub)).toMatchObject({ blocked: expect.stringMatching(/not signed by Vocorum/) })
})

test('a mirror, a branch written over and the signatures gone: nothing gets in, and the hub goes on when it is right again', async () => {
  const two = publish('Second')
  put(version(two))
  const mirror = path.join(dir, 'mirror.git')
  execFileSync('git', ['clone', '-q', '--mirror', page, mirror])
  git(hub, 'remote', 'set-url', 'origin', mirror)
  expect(await check(paths(), hub)).toMatchObject({ target: two })
  execFileSync('git', ['push', '-q', page, ':refs/heads/signed'], { cwd: writer })
  git(hub, 'remote', 'set-url', 'origin', page)
  expect(await check(paths(), hub)).toMatchObject({ target: null, blocked: expect.stringMatching(/is not signed/) })
  // Somebody writes over the branch: the signed version is still the one that is taken.
  git(signer, 'push', '-q', 'origin', 'signed')
  git(writer, 'reset', '-q', '--hard', 'HEAD~1')
  publish('Something else', '--force')
  expect(await check(paths(), hub)).toMatchObject({ target: two, blocked: null, available: [{ title: 'Second' }] })
})

test('a copy with changes of its own is given the one commit to merge', async () => {
  const two = publish('Second')
  publish('Third, not signed yet')
  put(version(two))
  git(hub, 'commit', '-q', '--allow-empty', '-m', 'My own feature')
  expect(await check(paths(), hub)).toMatchObject({ supported: false })
  expect(await toMerge(hub)).toEqual({ commit: two, checked: true })
  git(hub, 'merge', '-q', '-m', 'Both', two)
  expect(await toMerge(hub)).toBeNull()
})

test('a new version proves in its trial start that it can read the signature it came with', async () => {
  const two = publish('Second')
  put({ ...change(1, key1, spare1, spare), ...version(two, key1) })
  await check(paths(), hub)
  const env = await handOver(hub, path.join(dir, 'signed'), two)
  await provesItself(env)
  // With the new pair built in, as its publisher would.
  trust.keys = { pair: 1, key: key1.open, spare: spare1.open }
  await provesItself(env)
  for (const wrong of [{ pair: 1, key: thief.open, spare: spare1.open }, { pair: 0, key: key.open, spare: thief.open }]) {
    trust.keys = wrong
    await expect(provesItself(env)).rejects.toThrow(/cannot read the signature it came with/)
  }
  await expect(provesItself({ ...env, VOCORUM_SIGNED_COMMIT: 'b'.repeat(40) })).rejects.toThrow(/cannot read/)
  // Built without its keys by mistake: the hub would never check anything again.
  trust.keys = null
  await expect(provesItself(env)).rejects.toThrow(/has no key of its publisher/)
  trust.keys = pair0
  // A hub from before signatures hands nothing over: it starts.
  await provesItself({})
})

test('30 days without a word from the publisher is said, and nothing is refused for it', async () => {
  const two = publish('Second')
  put(version(two, key, new Date(Date.now() - 29 * 86_400_000).toISOString()))
  await check(paths(), hub)
  expect(publisherSilent(paths())).toBe(false)
  expect(publisherSilent(paths(), Date.now() + 2 * 86_400_000)).toBe(true)
  expect(await check(paths(), hub)).toMatchObject({ target: two })
})

test('the way out: one commit named in full goes in with the signatures broken, and only one that continues from here', async () => {
  const two = publish('Second')
  put(version(two, thief))
  // The reading of signatures itself is what is broken: nothing of it may be asked.
  trust.keys = new Proxy(pair0, { get() { throw new Error('signatures were asked') } })
  await expect(apply(paths(), hub)).rejects.toThrow('signatures were asked')
  const refused = async (commit: string, why: RegExp) => expect(apply(paths(), hub, { unsigned: commit })).rejects.toThrow(why)
  await refused(two.slice(0, 12), /full commit id/)
  await refused('main', /full commit id/)
  await refused(git(hub, 'rev-parse', 'HEAD'), /runs that version already/)
  git(writer, 'checkout', '-q', '--orphan', 'other')
  git(writer, 'commit', '-q', '-m', 'Elsewhere')
  git(writer, 'push', '-q', 'origin', 'other')
  git(hub, 'fetch', '-q', 'origin', 'other')
  await refused(git(writer, 'rev-parse', 'HEAD'), /does not continue/)
  // It gets as far as every update does: the backup, then the new version beside the old one. This page has no program to build.
  const lines: string[] = []
  const run = await apply(paths(), hub, { unsigned: two, log: (line) => lines.push(line) }).catch((error: Error) => error)
  expect(String(run instanceof Error ? run.message : JSON.stringify(run))).not.toContain('signatures were asked')
  expect(lines[0]).toMatch(/Backing up/)
})

test('every package a version brings is fixed by a hash in its lock file, so the signed commit fixes them too', () => {
  const root = path.resolve(import.meta.dirname, '..')
  const locks = fs.globSync('src/*/package-lock.json', { cwd: root })
  expect(locks).toContain(path.join('src', 'agent-programs', 'package-lock.json'))
  for (const lock of locks) {
    const { packages } = JSON.parse(fs.readFileSync(path.join(root, lock), 'utf8')) as { packages: Record<string, { integrity?: string; link?: boolean }> }
    expect(Object.entries(packages).filter(([name, p]) => name && !p.link && !/^sha(256|512)-/.test(p.integrity ?? '')).map(([name]) => name), lock).toEqual([])
  }
  const pnpm = fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8')
  const entries = pnpm.slice(pnpm.indexOf('\npackages:\n') + 1).split(/\n\n(?=\S)/)[0]!.split(/\n(?= {2}\S)/).slice(1)
  expect(entries.length).toBeGreaterThan(100)
  expect(entries.filter((e) => !/resolution: \{integrity: sha(256|512)-/.test(e)).map((e) => e.split('\n')[0])).toEqual([])
})

test('the keys built into this version can be read, and a page that has no signatures yet is still taken', async () => {
  const { pair, key: inUse, spare: next } = built.keys!
  expect([pair, built.required, inUse === next]).toEqual([0, false, false])
  for (const half of [inUse, next!]) expect(Buffer.from(half, 'base64')).toHaveLength(32)
  Object.assign(trust, built)
  const two = publish('Second')
  expect(await toMerge(hub)).toEqual({ commit: two, checked: false })
  // Signed by anybody but us: neither that nor the tip.
  put(version(two))
  await expect(toMerge(hub)).rejects.toThrow(/not signed by Vocorum/)
})
