// Hub updates: what a hub learns from the place it was cloned from, who may see
// and start an update, and what an install does to the backups and, when the
// switch fails, to the data. Packages, the build and the restart of a real hub
// are exercised against real checkouts outside this suite; here they have
// stand-ins, and git moves a real checkout.

import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { FULL } from '../src/disk-room.ts'
import { updateSaid } from '../src/update-failure.ts'
import { updateSources } from '../src/extensions.ts'
import { backstage } from '../src/git.ts'
import { PutOff } from '../src/put-off.ts'
import { signText, trust, UPDATE } from '../src/update-trust.ts'
import { apply, AUTO_APART, check, installsNow, staleBuild, waitsFor, type UpdateSource } from '../src/updates.ts'
import { claimFolder, releaseFolder } from '../src/folder-owner.ts'
import { Hub } from '../src/hub.ts'
import { portOpening } from '../src/switch-fence.ts'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

// The updater's own steps on a real checkout (git moves it for real), with stand-ins for what
// needs a machine: the package manager, the trial start on a copy, and the restart of the hub.
const machine = vi.hoisted(() => ({
  pnpm: null as null | ((args: string[], cwd: string) => void),
  restart: null as null | (() => Promise<void>),
  // What the updater asked of the hub, in order: its last call (and which web build the checkout
  // held then), and each restart with the last call it was told to make itself.
  asked: [] as string[],
  web: null as null | (() => string),
  // What the hub answers to that call, and what is noted of a trial start.
  says: null as null | (() => { waited_ms: number; left: number; calls: number; hand: boolean }),
  tried: null as null | (() => void),
}))
vi.mock('../bin/pnpm.mjs', () => ({ pnpmPath: () => process.env['PATH'] ?? '' }))
vi.mock('../src/git.ts', async (original) => {
  const real = await original<typeof import('../src/git.ts')>()
  return { ...real, run: (cmd: string, args: string[], cwd: string, ...rest: [number?, string?]) => (machine.pnpm && cmd === 'pnpm' ? Promise.resolve().then(() => machine.pnpm!(args, cwd)).then(() => '') : real.run(cmd, args, cwd, ...rest)) }
})
vi.mock('../src/setup.ts', async (original) => {
  const real = await original<typeof import('../src/setup.ts')>()
  return {
    ...real,
    lastCall: (...args: Parameters<typeof real.lastCall>) => (machine.restart ? (machine.asked.push(`last call ${args[2] ?? 'whole'}${machine.web ? `, ${machine.web()}` : ''}`), Promise.resolve(machine.says?.() ?? null)) : real.lastCall(...args)),
    restartHub: (...args: Parameters<typeof real.restartHub>) => (machine.restart ? (machine.asked.push(`restart, last call ${args[3] ?? 'whole'}`), machine.restart().then(() => ({ unit: 'test', seconds: 0 }))) : real.restartHub(...args)),
  }
})
vi.mock('../src/update-stage.ts', async (original) => {
  const real = await original<typeof import('../src/update-stage.ts')>()
  return { ...real, rehearse: (...args: Parameters<typeof real.rehearse>) => (machine.restart ? Promise.resolve(machine.tried?.()) : real.rehearse(...args)) }
})

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-updates-'))
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim()
const upstream = path.join(work, 'upstream')
const origin = path.join(work, 'origin.git')
const hubRepo = path.join(work, 'hub')
const paths = hubPaths(path.join(work, 'state'))

function publish(title: string, notes: string[], file = 'notes.txt') {
  fs.writeFileSync(path.join(upstream, file), `${title}\n`)
  git(upstream, 'add', '-A')
  git(upstream, 'commit', '-q', '-m', `${title}\n\n${notes.map((n) => `- ${n}`).join('\n')}\n\nSigned-off-by: Test <test@example.invalid>`)
  git(upstream, 'push', '-q', 'origin', 'main')
}

beforeAll(() => {
  fs.mkdirSync(paths.root, { recursive: true })
  fs.mkdirSync(upstream)
  git(upstream, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(upstream, 'notes.txt'), 'first\n')
  git(upstream, 'add', '-A')
  git(upstream, 'commit', '-q', '-m', 'First release\n\n- Everything so far.')
  execFileSync('git', ['clone', '-q', '--bare', upstream, origin])
  git(upstream, 'remote', 'add', 'origin', origin)
  execFileSync('git', ['clone', '-q', origin, hubRepo])
})

afterAll(() => fs.rmSync(work, { recursive: true, force: true }))

test('a hub learns what is new from where it was cloned, with each release\'s notes', async () => {
  const first = await check(paths, hubRepo)
  expect(first).toMatchObject({ supported: true, source: 'origin/main', target: null, available: [], blocked: null, current: { title: 'First release', notes: ['Everything so far.'] } })

  publish('Voice channels', ['Join a voice channel.', 'Bots can speak.'])
  // A bullet that wraps onto indented lines is one note.
  publish('Faster search', ['Search answers in 12 ms,\n  even with 400,000 messages.'])
  const found = await check(paths, hubRepo)
  if (!found.supported) throw new Error(found.reason)
  // Newest first, bullet lines only: the sign-off is not a note.
  expect(found.available.map((r) => [r.title, r.notes])).toEqual([['Faster search', ['Search answers in 12 ms, even with 400,000 messages.']], ['Voice channels', ['Join a voice channel.', 'Bots can speak.']]])
  expect(found.target).toBe(git(upstream, 'rev-parse', 'HEAD'))
  expect(found.blocked).toBeNull()
  // Checking changed nothing in the checkout.
  expect(git(hubRepo, 'log', '-1', '--format=%s')).toBe('First release')
  expect(JSON.parse(fs.readFileSync(path.join(paths.root, 'update.json'), 'utf8')).checked.available).toHaveLength(2)
})

// Each write is on the disk before the hub goes on, and a source can look once a minute.
test('a look that finds nothing else than the last one writes nothing for an hour, and its time is told all the same', async () => {
  const file = path.join(paths.root, 'update.json'), HOUR = 3_600_000
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).checked as { checked_at: number; available: unknown[] }
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  try {
    const at = (root: typeof paths, repo: string) => check(root, repo).then((c) => c.supported ? c.checked_at : 0)
    vi.advanceTimersByTime(2 * HOUR)
    const first = await at(paths, hubRepo)
    expect(saved().checked_at).toBe(first)
    const { ino } = fs.statSync(file)
    for (let minute = 1; minute < 60; minute++) {
      vi.advanceTimersByTime(60_000)
      expect(await at(paths, hubRepo)).toBe(first + minute * 60_000)
    }
    expect([fs.statSync(file).ino, saved().checked_at]).toEqual([ino, first])
    vi.advanceTimersByTime(60_000)
    expect(await at(paths, hubRepo)).toBe(first + HOUR)
    expect(saved().checked_at).toBe(first + HOUR)
    // Something new is noted at once.
    vi.advanceTimersByTime(60_000)
    const had = saved().available.length
    publish('Quieter rooms', ['Rooms are quieter.'])
    expect(await at(paths, hubRepo)).toBe(saved().checked_at)
    expect(saved().available).toHaveLength(had + 1)
  } finally {
    vi.useRealTimers()
  }
})

test('tests, docs, plans and ledgers are left out of what is new, and alone are no update', async () => {
  git(hubRepo, 'pull', '-q', '--ff-only')
  publish('Tests: videos in the mosaic and alt text', [], 'test.txt')
  publish('Panels test: the list pill is waited for', [], 'test.txt')
  publish('Docs: the update steps', [], 'docs.txt')
  expect(await check(paths, hubRepo)).toMatchObject({ supported: true, target: null, available: [] })
  git(hubRepo, 'pull', '-q', '--ff-only')
  fs.mkdirSync(path.join(upstream, 'apps/desktop/release-notes'), { recursive: true })
  fs.mkdirSync(path.join(upstream, 'tests'), { recursive: true })
  publish('Release notes for 0.2.75: reconnects', ['Reconnect faster.'], 'apps/desktop/release-notes/0.2.75.md')
  publish('Test: synthetic sample', [], 'tests/sample.test.ts')
  expect(await check(paths, hubRepo)).toMatchObject({ supported: true, target: null, available: [] })

  publish('Voice notes: play from where you stopped', [])
  const found = await check(paths, hubRepo)
  if (!found.supported) throw new Error(found.reason)
  expect(found.available.map((r) => r.title)).toEqual(['Voice notes: play from where you stopped', 'Release notes for 0.2.75: reconnects'])
  expect(found.available[1]?.notes).toEqual(['Reconnect faster.'])
  // Installing takes everything up to the newest commit, the hidden ones with it.
  expect(found.target).toBe(git(upstream, 'rev-parse', 'HEAD'))
})

test('the subjects left out are the ones about tests, docs, CI, deploys, plans and ledgers', () => {
  const hidden = ['Apps 0.2.29: release notes', 'Tests: videos in the mosaic', 'Test: a fresh hub', 'App tests: the link check runs after the memory checks', 'Panels test: the emoji file', 'Hide-muted test: the second window', 'Test demo bot: reports', 'Docs: the update steps', 'README: install on Windows', 'CI: cache pnpm', 'Deploy: drop removes a release only when it is not the live one', 'Plans: the next week', 'Hub ledger: the live hub is 62e3cc4a85', 'Apps ledger: 0.2.24 on every device']
  const shown = ['Release notes: written in plain words', 'Messages: a link preview with one large picture is as wide as the picture', 'Ledger: Open message only for the messages the hub lists as this thread\'s', 'Testing ground: a new channel kind', 'Updates: the dates sit in each version\'s header', 'See all in the channel list opens the channel\'s threads as a centred dialog', 'Desktop app: a left click on a link opens it in the browser again', 'Fix: tests run faster: nothing else']
  expect(hidden.filter((t) => !backstage(t))).toEqual([])
  expect(shown.filter(backstage)).toEqual([])
})

test('a checkout changed by hand is told so; a fork or a checkout with no remote is left alone', async () => {
  fs.writeFileSync(path.join(hubRepo, 'notes.txt'), 'my own edit\n')
  const dirty = await check(paths, hubRepo)
  expect(dirty).toMatchObject({ supported: true, blocked: expect.stringMatching(/^Somebody changed Vocorum’s own files .* Ask your agent/), blockedBy: 'Changed: notes.txt' })
  git(hubRepo, 'checkout', '-q', 'notes.txt')

  // Its own commit on top: someone's fork. No update is offered and nobody is nagged.
  fs.writeFileSync(path.join(hubRepo, 'mine.txt'), 'private feature\n')
  git(hubRepo, 'add', '-A')
  git(hubRepo, 'commit', '-q', '-m', 'My own feature')
  expect(await check(paths, hubRepo)).toMatchObject({ supported: false, reason: expect.stringMatching(/changes of its own/) })
  // The same when the remote has nothing new: a fork never contacts its remote.
  git(hubRepo, 'reset', '-q', '--hard', 'origin/main')
  git(hubRepo, 'pull', '-q', '--ff-only')
  fs.writeFileSync(path.join(hubRepo, 'mine.txt'), 'private feature\n')
  git(hubRepo, 'add', '-A')
  git(hubRepo, 'commit', '-q', '-m', 'My own feature')
  git(hubRepo, 'remote', 'set-url', 'origin', path.join(work, 'gone.git'))
  expect(await check(paths, hubRepo)).toMatchObject({ supported: false, reason: expect.stringMatching(/changes of its own/) })

  const alone = path.join(work, 'alone')
  fs.mkdirSync(alone)
  git(alone, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(alone, 'a.txt'), 'a\n')
  git(alone, 'add', '-A')
  git(alone, 'commit', '-q', '-m', 'Only commit')
  expect(await check(paths, alone)).toMatchObject({ supported: false, reason: expect.stringMatching(/does not know where its updates come from/) })
  expect(await check(paths, work)).toMatchObject({ supported: false, reason: expect.stringMatching(/not installed with git/) })
})

test('a branch written over at the publisher stops a hub only for as long as it stands so', async () => {
  const dir = path.join(work, 'rewritten')
  const [page, writer, hub] = [path.join(dir, 'page.git'), path.join(dir, 'writer'), path.join(dir, 'hub')]
  fs.mkdirSync(dir)
  execFileSync('git', ['clone', '-q', '--bare', origin, page])
  execFileSync('git', ['clone', '-q', page, writer])
  execFileSync('git', ['clone', '-q', page, hub])
  const write = (title: string) => {
    fs.writeFileSync(path.join(writer, 'notes.txt'), `${title}\n`)
    git(writer, 'commit', '-q', '-a', '-m', title)
  }
  // The version it runs came with the last update, which moved the checkout as git does.
  write('Voice rooms')
  git(writer, 'push', '-q', 'origin', 'main')
  expect(await check(paths, hub)).toMatchObject({ supported: true, available: [{ title: 'Voice rooms' }] })
  git(hub, 'merge', '-q', '--ff-only', 'origin/main')
  expect(await check(paths, hub)).toMatchObject({ supported: true, available: [] })
  const good = git(writer, 'rev-parse', 'HEAD')

  git(writer, 'reset', '-q', '--hard', 'HEAD~1')
  write('Something else')
  git(writer, 'push', '-q', '--force', 'origin', 'main')
  for (let i = 0; i < 2; i++) expect(await check(paths, hub)).toMatchObject({ supported: true, target: null, available: [], blocked: expect.stringMatching(/does not continue from the version this hub runs/) })
  expect(git(hub, 'rev-parse', 'HEAD')).toBe(good)

  git(writer, 'reset', '-q', '--hard', good)
  write('Faster rooms')
  git(writer, 'push', '-q', '--force', 'origin', 'main')
  expect(await check(paths, hub)).toMatchObject({ supported: true, blocked: null, available: [{ title: 'Faster rooms' }] })

  // A lock file left by a power cut stops no look.
  const lock = path.join(hub, '.git/refs/vocorum/installed.lock')
  fs.writeFileSync(lock, '')
  expect(await check(paths, hub)).toMatchObject({ supported: true, available: [{ title: 'Faster rooms' }] })
  fs.rmSync(lock)

  // Installed by a version that noted nothing in the checkout, and the remote's branch as last fetched is older.
  git(hub, 'update-ref', '-d', 'refs/vocorum/installed')
  git(hub, 'update-ref', 'refs/remotes/origin/main', 'HEAD~1')
  const state = hubPaths(path.join(dir, 'state'))
  fs.mkdirSync(state.root)
  const run = (status: string) => fs.writeFileSync(path.join(state.root, 'update.json'), JSON.stringify({ run: { from: 'a'.repeat(40), to: good, started_at: 1, finished_at: 2, status, step: 'restart', error: null } }))
  run('failed')
  expect(await check(state, hub)).toMatchObject({ supported: false, reason: expect.stringMatching(/changes of its own/) })
  run('done')
  expect(await check(state, hub)).toMatchObject({ supported: true, blocked: null, available: [{ title: 'Faster rooms' }] })

  // Commits of its own on top are still somebody's fork, whatever was installed before.
  git(hub, 'commit', '-q', '--allow-empty', '-m', 'My own feature')
  expect(await check(paths, hub)).toMatchObject({ supported: false, reason: expect.stringMatching(/changes of its own/) })
})

test('a checkout that moved after its build is stale, even to a commit dated before the build', async () => {
  const repo = path.join(work, 'built')
  fs.mkdirSync(path.join(repo, 'web/dist'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'dist'))
  git(repo, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n')
  git(repo, 'add', 'a.txt')
  git(repo, 'commit', '-q', '-m', 'One')
  expect(await staleBuild(repo)).toBe(false)
  // Built a few seconds from now, so the test does not wait for the clock.
  const built = new Date(Date.now() + 5000)
  for (const f of ['dist/hub.mjs', 'web/dist/index.html']) {
    fs.writeFileSync(path.join(repo, f), '')
    fs.utimesSync(path.join(repo, f), built, built)
  }
  expect(await staleBuild(repo)).toBe(false)
  // A commit written last year, somewhere else, is pulled now.
  const elsewhere = path.join(work, 'elsewhere')
  execFileSync('git', ['clone', '-q', repo, elsewhere])
  fs.writeFileSync(path.join(elsewhere, 'a.txt'), 'b\n')
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-am', 'Two'], { cwd: elsewhere, env: { ...process.env, GIT_COMMITTER_DATE: '2025-01-01T00:00:00Z', GIT_AUTHOR_DATE: '2025-01-01T00:00:00Z' } })
  git(repo, 'pull', '-q', '--ff-only', elsewhere, 'main')
  const older = new Date(Date.now() - 60_000)
  for (const f of ['dist/hub.mjs', 'web/dist/index.html']) fs.utimesSync(path.join(repo, f), older, older)
  expect(await staleBuild(repo)).toBe(true)
})

test('a hub that comes back on the version it was told to install says so to the first who asks, and offers it no more', async () => {
  const t = await startTestHub()
  const release = (commit: string, title: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes: [] })
  const [old, middle, newest] = ['a', 'b', 'c'].map((c) => c.repeat(40)) as [string, string, string]
  // A hub that is not a git checkout: its source says what runs.
  let runs = old
  updateSources.push({ runs: () => true, commit: async () => runs, look: async () => 'not asked', install: async () => {} })
  const file = path.join(t.paths.root, 'update.json')
  // What the updater writes as it restarts the hub, and again at each sign of life while it watches the new one.
  const updater = (to: string, step = 'restart') => fs.writeFileSync(file, JSON.stringify({
    checked: { supported: true, checked_at: Date.now(), current: release(old, 'Old'), source: 'test', target: newest, available: [release(newest, 'Newest'), release(middle, 'Middle')], blocked: null },
    run: { from: old, to, started_at: Date.now() - 1000, finished_at: null, status: 'running', step, error: null, pid: process.pid, beat_at: Date.now() },
  }))
  let owner = await pairedDevice(t.hub, 'owner-laptop')
  const { cookie } = owner
  // Asked from before the hub has gone until it answers again: its very first answer.
  const comesBack = async () => {
    const { port, options } = t.hub
    await t.hub.stop()
    t.hub = new Hub({ ...options, port })
    owner = Object.assign(new TestDevice(t.hub), { cookie })
    const started = t.hub.start()
    const first = await waitFor(() => owner.json('/client/hub/update').catch(() => null))
    await started
    return first
  }
  try {
    updater(newest)
    runs = newest
    const upToDate = { run: { status: 'done', to: newest, finished_at: expect.any(Number) }, checked: { target: null, available: [], current: { commit: newest, title: 'Newest' } } }
    expect(await comesBack()).toMatchObject(upToDate)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject(upToDate)
    updater(newest)
    expect(await owner.json('/client/hub/update')).toMatchObject(upToDate)

    // Found newer still while it was installing: that one alone is offered.
    updater(middle)
    runs = middle
    expect(await comesBack()).toMatchObject({ run: { status: 'done' }, checked: { target: newest, available: [{ title: 'Newest' }], current: { title: 'Middle' } } })
    expect((await owner.json('/client/hub/update')).checked.available).toHaveLength(1)

    // Started on something else (it went back, or the update is still at work): left for the updater to say.
    updater(newest)
    runs = old
    expect(await comesBack()).toMatchObject({ run: { status: 'running' }, checked: { target: newest, available: [{}, {}] } })
    // And on the new version before its restart, as on a copy of the data: nothing has worked yet.
    updater(newest, 'check')
    runs = newest
    expect((await comesBack()).run.status).toBe('running')

    // One that failed, and was then put in by hand: it runs, so nothing is said to have failed.
    const failed = (to: string) => {
      updater(to)
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
      fs.writeFileSync(file, JSON.stringify({ ...saved, run: { ...saved.run, status: 'failed', error: 'It did not start.', finished_at: Date.now() } }))
    }
    failed(newest)
    runs = old
    expect((await comesBack()).run).toMatchObject({ status: 'failed', error: 'It did not start.' })
    failed(newest)
    runs = newest
    expect(await comesBack()).toMatchObject({ ...upToDate, run: { ...upToDate.run, error: null } })
  } finally {
    updateSources.pop()
    await t.cleanup()
  }
})

test('only the hub owner sees or starts updates, and nothing can be installed when nothing is new', async () => {
  const t = await startTestHub()
  try {
    const owner = await pairedDevice(t.hub, 'owner-laptop')
    const seen = await owner.json('/client/hub/update')
    // Without UI bundles an update reaches browsers and phone pages, and the desktop app only with its own next update.
    expect(seen).toMatchObject({ mode: 'notify', run: null, reach: { pages: true, apps: 'next-app-update' } })
    const refused = await owner.fetch('/client/hub/update', { method: 'POST', json: {} })
    expect(refused.status).toBe(409)
    // It says what the hub knows now, so the page can show that instead of an offer it had.
    expect(await refused.json()).toMatchObject({ error: expect.stringMatching(/no update to install/), summary: { mode: 'notify' } })
    expect((await owner.fetch('/client/hub/update', { method: 'PUT', json: { mode: 'weekly' } })).status).toBe(400)
    expect((await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'auto' } })).mode).toBe('auto')
    expect(JSON.parse(fs.readFileSync(t.paths.config, 'utf8')).updates).toBe('auto')
    // Automatic installs wait for agents unless the owner says not to; the choice outlives the mode.
    expect(await owner.json('/client/hub/update')).toMatchObject({ mode: 'auto', whileBusy: false })
    expect(installsNow(t.hub.options.config, [{ state: 'idle' }, { state: 'busy' }])).toBe(false)
    expect(installsNow(t.hub.options.config, [{ state: 'waiting' }, { state: 'done' }])).toBe(true)
    expect(await owner.json('/client/hub/update', { method: 'PUT', json: { whileBusy: true } })).toMatchObject({ mode: 'auto', whileBusy: true })
    expect(JSON.parse(fs.readFileSync(t.paths.config, 'utf8'))).toMatchObject({ updates: 'auto', updatesWhileBusy: true })
    expect(installsNow(t.hub.options.config, [{ state: 'idle' }, { state: 'busy' }])).toBe(true)
    // What the hub updates from may ask an install by itself to hold off (a version still being
    // watched): asked again in a minute. Agents at work, where they are waited for: in five.
    const busy = [{ state: 'busy' }]
    expect(await waitsFor({ updatesWhileBusy: true }, busy, {}, '.')).toBe(0)
    expect(await waitsFor({ updatesWhileBusy: true }, busy, { holdOff: async () => 'The last version is still being watched.' }, '.')).toBe(60_000)
    expect(await waitsFor({ updatesWhileBusy: true }, busy, { holdOff: async () => null }, '.')).toBe(0)
    expect(await waitsFor({ updatesWhileBusy: true }, busy, { holdOff: () => Promise.reject(new Error('unreadable')) }, '.')).toBe(0)
    expect(await waitsFor({}, busy, { holdOff: async () => null }, '.')).toBe(5 * 60_000)
    // The distance to the last install: looked at again when it is over, after five minutes at most.
    const wait = await waitsFor({ updatesWhileBusy: true }, busy, {}, '.', Date.now() + 90_000)
    expect(wait).toBeGreaterThan(80_000)
    expect(wait).toBeLessThanOrEqual(90_000)
    expect(await waitsFor({ updatesWhileBusy: true }, busy, {}, '.', Date.now() + 3_600_000)).toBe(5 * 60_000)
    expect(await waitsFor({ updatesWhileBusy: true }, busy, {}, '.', Date.now() - 1)).toBe(0)
    expect((await owner.fetch('/client/hub/update', { method: 'PUT', json: { whileBusy: 'yes' } })).status).toBe(400)
    expect((await owner.fetch('/client/hub/update', { method: 'PUT', json: {} })).status).toBe(400)
    expect(await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'notify' } })).toMatchObject({ mode: 'notify', whileBusy: true })
    expect(await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'auto', whileBusy: false } })).toMatchObject({ mode: 'auto', whileBusy: false })
    expect(JSON.parse(fs.readFileSync(t.paths.config, 'utf8')).updatesWhileBusy).toBeNull()
    expect((await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'notify' } })).mode).toBe('notify')

    const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'sam' } })
    await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'sam@example.org' })
    await t.hub.refreshLogins()
    const sam = new TestDevice(t.hub, { 'tailscale-user-login': 'sam@example.org' })
    await sam.pair(invite.code)
    for (const [method, route] of [['GET', '/client/hub/update'], ['POST', '/client/hub/update'], ['POST', '/client/hub/update/check'], ['PUT', '/client/hub/update']] as const) {
      expect((await sam.fetch(route, { method, ...(method !== 'GET' && { json: { mode: 'auto' } }) })).status).toBe(403)
    }
  } finally {
    await t.cleanup()
  }
})

test('installs by itself are three hours apart; the owner\'s own Update and a change marked as urgent do not wait', async () => {
  const t = await startTestHub()
  const HOUR = 3_600_000
  const release = (commit: string, title: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes: [] })
  let installed: number | null = Date.now() - HOUR
  let urgent = false
  let target = 'b'.repeat(40)
  updateSources.push({
    runs: () => true, commit: async () => 'a'.repeat(40), installedAt: async () => installed, urgent: async () => urgent,
    look: async () => ({ current: release('a'.repeat(40), 'Old'), source: 'test', target, available: [release(target, 'New')], blocked: null }), install: async () => {},
  })
  // Starting the updater is as far as this goes: it is a process of its own.
  const begin = vi.spyOn(t.hub.updates as unknown as { begin(): Promise<void> }, 'begin').mockResolvedValue()
  const looked = async () => {
    begin.mockClear()
    await t.hub.updates.check()
    await new Promise((resolve) => setTimeout(resolve, 50))
    return begin.mock.calls.length
  }
  try {
    const owner = await pairedDevice(t.hub, 'owner-laptop')
    await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'auto', whileBusy: true } })
    // An hour after the last install, version after version: none goes in by itself, and the page can say when.
    for (const c of ['b', 'c', 'd']) {
      target = c.repeat(40)
      expect(await looked()).toBe(0)
    }
    expect((await owner.json('/client/hub/update')).kept_until).toBe(installed + 3 * HOUR)
    // Only for installs by itself: notify mode has no such time, and Update now starts at once.
    expect((await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'notify' } })).kept_until).toBeNull()
    await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'auto' } })
    begin.mockClear()
    expect(await owner.json('/client/hub/update', { method: 'POST', json: {} })).toEqual({ started: true })
    expect(begin).toHaveBeenCalledTimes(1)
    // That update has ended.
    const updates = t.hub.updates as unknown as { ended(): void }
    updates.ended()
    // A change marked as urgent goes in with everything new so far.
    urgent = true
    expect(await looked()).toBe(1)
    expect((await owner.json('/client/hub/update')).kept_until).toBeNull()
    urgent = false
    expect(await looked()).toBe(0)
    // Three hours are over: one install, of the newest.
    installed = Date.now() - 3 * HOUR - 1000
    expect(await looked()).toBe(1)
    // The clock was set back, or the source does not know: it is not held.
    installed = Date.now() + HOUR
    expect(await looked()).toBe(1)
    installed = null
    expect(await looked()).toBe(1)
    // The owner chose one hour (config updatesApart).
    t.hub.options.config.updatesApart = 1
    installed = Date.now() - HOUR / 2
    expect(await looked()).toBe(0)
    expect((await owner.json('/client/hub/update')).kept_until).toBe(installed + HOUR)
    installed = Date.now() - HOUR - 1000
    expect(await looked()).toBe(1)
    // Or none at all: each as soon as it is ready.
    t.hub.options.config.updatesApart = 0
    installed = Date.now() - 60_000
    expect(await looked()).toBe(1)
    expect((await owner.json('/client/hub/update')).kept_until).toBeNull()
  } finally {
    updateSources.pop()
    begin.mockRestore()
    await t.cleanup()
  }
})

test('a version in which only the app is new goes in at once and restarts nothing: open pages hear of it and get it', async () => {
  const t = await startTestHub()
  const next = path.join(work, 'next-app')
  fs.mkdirSync(path.join(next, 'web/dist/assets'), { recursive: true })
  fs.writeFileSync(path.join(next, 'web/dist/index.html'), '<!doctype html><title>the next app</title>')
  Object.assign(t.hub.updates, { program: null })
  fs.writeFileSync(path.join(next, 'web/dist/assets/index-next.css'), '.brand-new-part{}')
  const old = 'a'.repeat(40), target = 'b'.repeat(40)
  const release = (commit: string, title: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes: [] })
  const from: string[] = []
  let ready = false, holds = false
  updateSources.push({
    runs: () => true, commit: async (repo) => (repo === next ? target : old), installedAt: async () => Date.now() - 60_000,
    appOf: async (repo, version) => (ready && repo !== next && version === target ? next : null),
    // The watch of the version that went in a minute ago is about its hub, not about the app.
    holdOff: async (_repo, app) => (app && !holds ? null : 'Not now.'),
    look: async (repo) => (from.push(repo), { current: release(repo === next ? target : old, 'Runs'), source: 'test', target: repo === next ? null : target, available: repo === next ? [] : [release(target, 'New')], blocked: null }),
    install: async () => {},
  })
  const begin = vi.spyOn(t.hub.updates as unknown as { begin(): Promise<void> }, 'begin').mockResolvedValue()
  const looked = async () => {
    begin.mockClear()
    await t.hub.updates.check()
    await new Promise((resolve) => setTimeout(resolve, 50))
    return begin.mock.calls.length
  }
  const admin = (version: unknown) => fetch(`${t.hub.localUrl}/admin/app`, { method: 'POST', headers: { authorization: `Bearer ${fs.readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: JSON.stringify({ version }) })
  try {
    const owner = await pairedDevice(t.hub, 'owner-laptop')
    const told = vi.spyOn(t.hub.events, 'send')
    // An agent works, and the last install is a minute ago: a version with a new hub waits for both.
    await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'auto' } })
    vi.spyOn(t.hub.sessions, 'list').mockReturnValue([{ state: 'busy' }] as never)
    expect(await looked()).toBe(0)
    expect((await owner.json('/client/hub/update')).kept_until).toBeGreaterThan(Date.now())
    // Not ready, or another hub: refused, and nothing has moved.
    expect((await admin(target)).status).toBe(409)
    expect((await admin(undefined)).status).toBe(409)
    expect(await (await owner.fetch('/')).text()).toContain('<title>hub</title>')
    ready = true
    expect(await looked()).toBe(1)
    expect((await owner.json('/client/hub/update')).kept_until).toBeNull()
    holds = true
    expect(await looked()).toBe(0)

    expect((await admin(target)).status).toBe(200)
    // To every open page, whoever's it is.
    expect(told).toHaveBeenCalledWith('APP_BUILD', {})
    expect(await (await owner.fetch('/')).text()).toContain('the next app')
    // What is new is looked for from the version that runs now.
    await waitFor(() => from.at(-1) === next)
    expect(t.hub.telemetry.classes.has('brand-new-part')).toBe(true)
    expect((await owner.json('/client/hub/update')).checked).toMatchObject({ target: null, current: { commit: target } })
  } finally {
    updateSources.pop()
    vi.restoreAllMocks()
    await t.cleanup()
  }
})

test('only an install that will come by itself is announced, and switching it off stops one that is about to start', async () => {
  const t = await startTestHub()
  const HOUR = 3_600_000
  const release = (commit: string, title: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes: [] })
  const target = 'b'.repeat(40)
  let installed = Date.now() - HOUR
  let blocked: string | null = null
  let looking: Promise<void> | null = null
  updateSources.push({
    runs: () => true, commit: async () => 'a'.repeat(40), installedAt: async () => { await looking; return installed },
    look: async () => ({ current: release('a'.repeat(40), 'Old'), source: 'test', target, available: [release(target, 'New')], blocked }), install: async () => {},
  })
  const begin = vi.spyOn(t.hub.updates as unknown as { begin(): Promise<void> }, 'begin').mockResolvedValue()
  const until = async () => { await t.hub.updates.check(); return t.hub.updates.summary().kept_until }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 50))
  try {
    const owner = await pairedDevice(t.hub, 'owner-laptop')
    await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'auto', whileBusy: true } })
    expect(await until()).toBe(installed + 3 * HOUR)
    // Neither one that cannot be installed nor one that failed is tried again by itself.
    blocked = 'Somebody changed Vocorum’s own files.'
    expect(await until()).toBeNull()
    blocked = null
    const file = path.join(t.paths.root, 'update.json')
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), run: { status: 'failed', step: 'restart', error: 'not healthy', to: target, started_at: Date.now(), finished_at: Date.now() } }))
    expect(await until()).toBeNull()
    fs.writeFileSync(file, '{}')
    expect(await until()).toBe(installed + 3 * HOUR)
    await settled()
    expect(begin).not.toHaveBeenCalled()
    // The three hours are over, and he switches it off while the hub still looks.
    installed = Date.now() - 4 * HOUR
    const held = Promise.withResolvers<void>()
    looking = held.promise
    await owner.json('/client/hub/update', { method: 'PUT', json: { whileBusy: true } })
    await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'notify' } })
    held.resolve()
    await settled()
    expect(begin).not.toHaveBeenCalled()
  } finally {
    updateSources.pop()
    begin.mockRestore()
    await t.cleanup()
  }
})

test('an update waits for a call: by itself, after his own press in any mode, and one put off is not a failed one', async () => {
  const t = await startTestHub()
  const release = (commit: string, title: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes: [] })
  const target = 'b'.repeat(40)
  let onlyApp = false
  updateSources.push({
    runs: () => true, commit: async () => 'a'.repeat(40), appOf: async () => (onlyApp ? '/next' : null), ownBackup: true,
    look: async () => ({ current: release('a'.repeat(40), 'Old'), source: 'test', target, available: [release(target, 'New')], blocked: null }), install: async () => { throw new PutOff() },
  })
  const begin = vi.spyOn(t.hub.updates as unknown as { begin(): Promise<void> }, 'begin').mockResolvedValue()
  let people = 2
  vi.spyOn(t.hub.voice, 'holding').mockImplementation(() => people)
  const looked = async () => { await t.hub.updates.check(); await new Promise((r) => setTimeout(r, 50)); return begin.mock.calls.length }
  try {
    const owner = await pairedDevice(t.hub, 'owner-laptop')
    await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'auto', whileBusy: true } })
    expect(await looked()).toBe(0)
    // Only the app is new: nothing restarts, so no call is cut.
    onlyApp = true
    expect(await looked()).toBeGreaterThan(0)
    onlyApp = false
    people = 0
    begin.mockClear()
    expect(await looked()).toBeGreaterThan(0)

    // His own press, with automatic updates off: told why, and it goes in after the call.
    await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'notify' } })
    people = 1
    begin.mockClear()
    const pressed = await owner.fetch('/client/hub/update', { method: 'POST' })
    expect([pressed.status, ((await pressed.json()) as { error: string }).error]).toEqual([409, 'Somebody is in a call. The update goes in by itself when it has ended.'])
    expect(await looked()).toBe(0)
    people = 0
    expect(await looked()).toBeGreaterThan(0)
    // Nobody in a call as he presses, and one begins while the version is tried: his press still stands.
    const updates = t.hub.updates as unknown as { ended(): void; follow(since: number): void }
    updates.ended()
    expect((await owner.fetch('/client/hub/update', { method: 'POST' })).status).toBe(200)
    begin.mockClear()
    const state = path.join(t.paths.root, 'update.json')
    const noted = (run: object | null) => fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, 'utf8')), run }))
    noted({ from: 'a'.repeat(40), to: target, started_at: Date.now(), finished_at: null, status: 'running', step: 'build', error: null, pid: process.pid, beat_at: Date.now() })
    updates.follow(Date.now())
    noted(null)
    await waitFor(() => begin.mock.calls.length > 0)

    // A call that began while the new version was tried: nothing changed, and this version may be tried again.
    expect(await apply(t.paths, t.paths.root, { log: () => {} })).toMatchObject({ status: 'failed', error: expect.stringMatching(/in a call/) })
    expect(t.hub.updates.summary().run).toBeNull()
  } finally {
    updateSources.pop()
    vi.restoreAllMocks()
    await t.cleanup()
  }
})

test('a git checkout keeps its distance from the moment it moved, whoever moved it', async () => {
  const from = path.join(work, 'apart-upstream')
  const repo = path.join(work, 'apart-hub')
  fs.mkdirSync(from)
  git(from, 'init', '-q', '-b', 'main')
  // Published long ago: what counts is when this hub got it.
  const old = { ...process.env, GIT_AUTHOR_DATE: '2026-11-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-11-01T00:00:00Z' }
  const release = (title: string) => {
    fs.writeFileSync(path.join(from, 'version.txt'), `${title}\n`)
    git(from, 'add', '-A')
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `${title}\n\n- ${title}.`], { cwd: from, env: old })
  }
  release('First release')
  execFileSync('git', ['clone', '-q', from, repo])
  release('Second release')
  const t = await startTestHub()
  const updates = t.hub.updates as unknown as { repo: string; begin(): Promise<void> }
  updates.repo = repo
  const begin = vi.spyOn(updates, 'begin').mockResolvedValue()
  try {
    t.hub.options.config.updates = 'auto'
    expect(await t.hub.updates.check()).toMatchObject({ supported: true, available: [{ title: 'Second release' }] })
    const until = t.hub.updates.summary().kept_until!
    expect(Math.abs(until - Date.now() - AUTO_APART)).toBeLessThan(120_000)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(begin).not.toHaveBeenCalled()
  } finally {
    begin.mockRestore()
    await t.cleanup()
  }
})

test('an offer that is gone (installed by other means) is withdrawn from the devices, and Update now looks again before refusing', async () => {
  const t = await startTestHub()
  const release = (commit: string, title: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes: [] })
  let runs = 'a'.repeat(40)
  const newer = 'b'.repeat(40)
  updateSources.push({ runs: () => true, commit: async () => runs, look: async () => ({ current: release(runs, 'Old'), source: 'test', target: runs === newer ? null : newer, available: runs === newer ? [] : [release(newer, 'Resume row: one red row')], blocked: null }), install: async () => {} })
  try {
    const owner = await pairedDevice(t.hub, 'owner-laptop')
    const frames: Array<{ t: string; d: { checked?: { target?: string | null } } }> = []
    const { default: WebSocket } = await import('ws')
    const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': 'owner@example.com' } })
    ws.on('message', (raw) => frames.push(JSON.parse(String(raw))))
    await waitFor(() => frames.some((f) => f.t === 'HELLO'))
    expect((await owner.json('/client/hub/update/check', { method: 'POST', json: {} })).checked.target).toBe(newer)
    await waitFor(() => frames.some((f) => f.t === 'HUB_UPDATE' && f.d.checked?.target === newer))
    // The hub is switched to it by other means; the next look finds nothing newer and the
    // devices are told the offer is gone (they showed it until now).
    runs = newer
    await t.hub.updates.check()
    await waitFor(() => frames.some((f) => f.t === 'HUB_UPDATE' && f.d.checked?.target === null))
    // A page that still shows the offer presses Update now: refused, with what is true now.
    const refused = await owner.fetch('/client/hub/update', { method: 'POST', json: {} })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ summary: { checked: { target: null, available: [], current: { commit: newer } } } })
    ws.close()
  } finally {
    updateSources.pop()
    await t.cleanup()
  }
})

test('a source that backs the databases up at every install gets a whole-hub backup only now and then', async () => {
  const t = await startTestHub()
  const release = (commit: string, title: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes: [] })
  const handed: string[] = []
  const from: UpdateSource = {
    runs: () => true,
    look: async () => ({ current: release('a'.repeat(40), 'Old'), source: 'test', target: 'b'.repeat(40), available: [release('b'.repeat(40), 'A new thing')], blocked: null }),
    install: async (_paths, _repo, _found, _step, backup) => void handed.push(backup),
  }
  updateSources.push(from)
  const folder = path.join(t.paths.root, 'backups')
  const backups = () => fs.readdirSync(folder).filter((d) => d.startsWith('pre-update-')).sort()
  const install = async () => {
    const lines: string[] = []
    expect(await apply(t.paths, t.paths.root, { log: (line) => lines.push(line) })).toMatchObject({ status: 'done' })
    // Backup folders are named to the millisecond.
    await new Promise((resolve) => setTimeout(resolve, 5))
    return lines
  }
  try {
    // An ordinary source: the whole hub at every install, and the install is handed that backup.
    expect((await install())[0]).toBe('Backing up the hub')
    expect((await install())[0]).toBe('Backing up the hub')
    expect(backups()).toHaveLength(2)
    expect(handed).toEqual(backups().map((d) => path.join(folder, d)))
    // One that backs the databases up itself: the backup of a moment ago serves.
    from.ownBackup = true
    const lines = await install()
    expect(lines).not.toContain('Backing up the hub')
    expect(lines.at(-1)).toBe(`Updated. The last whole backup is in ${path.join(folder, backups()[1]!)}`)
    expect(backups()).toHaveLength(2)
    expect(handed[2]).toBe(handed[1])
    // Seven hours on, the whole hub is backed up again.
    const then = new Date(Date.now() - 7 * 3_600_000).toISOString().replace(/[-:.]/g, '').slice(0, 18)
    backups().forEach((d, i) => fs.renameSync(path.join(folder, d), path.join(folder, `pre-update-${then.slice(0, -1)}${i}`)))
    expect((await install())[0]).toBe('Backing up the hub')
    expect(backups()).toHaveLength(3)
  } finally {
    updateSources.pop()
    await t.cleanup()
  }
})


test('a whole-hub backup that was interrupted is never taken for one: not reused, removed, and not one of the three kept', async () => {
  const t = await startTestHub()
  const release = (commit: string, title: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes: [] })
  const handed: string[] = []
  const from: UpdateSource = {
    runs: () => true,
    ownBackup: true,
    look: async () => ({ current: release('a'.repeat(40), 'Old'), source: 'test', target: 'b'.repeat(40), available: [release('b'.repeat(40), 'A new thing')], blocked: null }),
    install: async (_paths, _repo, _found, _step, backup) => void handed.push(backup),
  }
  updateSources.push(from)
  const folder = path.join(t.paths.root, 'backups')
  const kept = () => fs.readdirSync(folder).sort()
  const named = (ago: number) => `pre-update-${new Date(Date.now() - ago).toISOString().replace(/[-:.]/g, '').slice(0, 18)}`
  const install = async () => {
    const lines: string[] = []
    const run = await apply(t.paths, t.paths.root, { log: (line) => lines.push(line) })
    // Backup folders are named to the millisecond.
    await new Promise((resolve) => setTimeout(resolve, 5))
    return { run, lines }
  }
  try {
    // The copy stops half-way: both databases are written, the keys and the files are not.
    const log = vi.spyOn(fs, 'appendFileSync').mockImplementationOnce(() => { throw new Error('ENOSPC: no space left on device') })
    const copy = vi.spyOn(fs, 'copyFileSync').mockImplementationOnce(() => {
      throw new Error('ENOSPC: no space left on device')
    })
    const stopped = await install()
    copy.mockRestore()
    log.mockRestore()
    // Said as what it is, though the log could take nothing either.
    expect(stopped.run).toMatchObject({ status: 'failed', error: FULL })
    expect(stopped.lines.join('\n')).toContain('Could not write')
    expect(handed).toEqual([])
    // A minute later, well inside six hours: what it left is not "the last whole backup".
    const next = await install()
    expect(next.run).toMatchObject({ status: 'done' })
    expect(next.lines[0]).toBe('Backing up the hub')
    const whole = handed[0]!
    for (const file of ['manifest.json', 'hub.db', 'twin.db', 'admin-token', 'config.json']) expect(fs.existsSync(path.join(whole, file)), file).toBe(true)
    // Nothing of the interrupted one is left, under any name.
    expect(kept()).toEqual([path.basename(whole)])

    // A hub that lost power half-way ran no clean-up. What that leaves: a folder still under its
    // working name, and (from a version before this one) a folder under a final name without its
    // manifest. And a whole backup whose name is dated an hour from now (the clock was wrong).
    const unfinished = path.join(folder, `${named(0)}.partial`)
    const unmarked = path.join(folder, named(0))
    const ahead = path.join(folder, named(-3_600_000))
    fs.cpSync(whole, unfinished, { recursive: true })
    fs.rmSync(path.join(unfinished, 'manifest.json'))
    fs.cpSync(unfinished, unmarked, { recursive: true })
    fs.cpSync(whole, ahead, { recursive: true })
    const reused = await install()
    expect(reused.run).toMatchObject({ status: 'done' })
    expect(reused.lines).not.toContain('Backing up the hub')
    expect(reused.lines.at(-1)).toBe(`Updated. The last whole backup is in ${whole}`)
    expect(handed[1]).toBe(whole)
    expect(kept()).toEqual([path.basename(whole), path.basename(ahead)])

    // A database cut short under a manifest (a copy of the folder that stopped half-way) is no backup either.
    const short = path.join(folder, named(0))
    fs.cpSync(whole, short, { recursive: true })
    fs.truncateSync(path.join(short, 'twin.db'), fs.statSync(path.join(short, 'twin.db')).size - 4096)
    expect((await install()).lines.at(-1)).toBe(`Updated. The last whole backup is in ${whole}`)
    expect(kept()).toEqual([path.basename(whole), path.basename(ahead)])

    // Seven hours on there are three whole backups and one interrupted one. The new backup and the
    // two newest whole ones are kept: the interrupted one takes no place among the three.
    const aged = [7, 8, 9].map((hours) => path.join(folder, named(hours * 3_600_000)))
    fs.renameSync(whole, aged[0]!)
    for (const older of aged.slice(1)) fs.cpSync(aged[0]!, older, { recursive: true })
    const stale = path.join(folder, named(3_600_000))
    fs.cpSync(aged[0]!, stale, { recursive: true })
    fs.rmSync(path.join(stale, 'manifest.json'))
    const fresh = await install()
    expect(fresh.lines[0]).toBe('Backing up the hub')
    expect(kept()).toEqual([path.basename(aged[1]!), path.basename(aged[0]!), path.basename(handed.at(-1)!), path.basename(ahead)])
    expect(fs.existsSync(path.join(handed.at(-1)!, 'manifest.json'))).toBe(true)
  } finally {
    vi.restoreAllMocks()
    updateSources.pop()
    await t.cleanup()
  }
})

test('a failed install keeps everything the hub took in: the previous version comes back on the data as it is', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const { beforeStart, setAside } = await import('../src/update-stage.ts')
  const { initHub } = await import('../src/config.ts')
  const t = await startTestHub()
  // Its config names the port it really had: the default one may belong to a hub on this machine.
  initHub(t.paths, { port: t.hub.port })
  await t.hub.stop()
  const said = (text: string) => {
    for (const name of ['hub.db', 'twin.db']) {
      const db = new DatabaseSync(path.join(t.paths.root, name))
      db.exec('CREATE TABLE IF NOT EXISTS said (v TEXT)')
      db.prepare('INSERT INTO said VALUES (?)').run(text)
      db.close()
    }
  }
  const held = (dir = t.paths.root, suffix = '') => ['hub.db', 'twin.db'].map((name) => {
    const db = new DatabaseSync(path.join(dir, `${name}${suffix}`))
    try {
      return db.prepare('SELECT v FROM said ORDER BY rowid').all().map((row) => row['v'])
    } finally {
      db.close()
    }
  })
  // A hub of its own, cloned from a place that then publishes a new version.
  const source = path.join(work, 'switch-upstream')
  const published = path.join(work, 'switch-origin.git')
  const repo = path.join(work, 'switch-hub')
  fs.mkdirSync(source)
  git(source, 'init', '-q', '-b', 'main')
  const release = (title: string) => {
    fs.writeFileSync(path.join(source, 'version.txt'), `${title}\n`)
    git(source, 'add', '-A')
    git(source, 'commit', '-q', '-m', `${title}\n\n- ${title}.`)
  }
  release('First release')
  execFileSync('git', ['clone', '-q', '--bare', source, published])
  git(source, 'remote', 'add', 'origin', published)
  execFileSync('git', ['clone', '-q', published, repo])
  const before = git(repo, 'rev-parse', 'HEAD')
  release('A version that does not start')
  git(source, 'push', '-q', 'origin', 'main')
  const copies = () => fs.readdirSync(path.join(t.paths.root, 'backups')).filter((name) => name.startsWith('pre-switch-'))
  try {
    said('before the update')
    // The build takes minutes, and the hub goes on taking messages in.
    machine.pnpm = (args, cwd) => {
      if (args[0] !== 'build') return
      for (const out of ['dist/hub.mjs', 'web/dist/index.html']) {
        fs.mkdirSync(path.dirname(path.join(cwd, out)), { recursive: true })
        fs.writeFileSync(path.join(cwd, out), 'the new build')
      }
      said('sent during the build')
    }
    // Each restart is a start of whatever version the checkout holds: it does what `vocorum start`
    // does before it opens the databases. The new version then takes a message in and stops
    // answering. The previous version, put back, starts on the data as it is.
    const starts: string[] = []
    let previousRuns = (_start: number) => true
    machine.restart = async () => {
      const did = await beforeStart(t.paths)
      const version = git(repo, 'rev-parse', 'HEAD') === before ? 'previous' : 'new'
      starts.push(`${version}${did.map((line) => `, ${line.split(' ').slice(0, 3).join(' ')}`).join('')}`)
      if (version === 'new') said('taken in by the version that failed')
      if (version === 'new' || !previousRuns(starts.length)) throw new Error('The hub did not come back within 30 s.')
    }
    machine.asked = []
    machine.web = () => (fs.existsSync(path.join(repo, 'web/dist/index.html')) ? 'the new web in place' : 'the old web in place')
    const first = await apply(t.paths, repo)
    expect(first).toMatchObject({ status: 'failed', error: updateSaid('start') })
    expect(starts).toEqual(['new, databases copied to', 'previous'])
    // The last call (uploads in progress get up to a minute) is made while the running hub still
    // has its own web build, never after the new one is in place: it would serve the new app
    // against its old self for that minute. The restart then goes at once. Going back waits ten
    // seconds at most for uploads to the version being given up.
    // The first of the two asks for calls alone, before anything of the checkout has moved.
    expect(machine.asked).toEqual(['last call whole, the old web in place', 'last call whole, the old web in place', 'restart, last call 0', 'restart, last call 10000'])
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before)
    const everything = ['before the update', 'sent during the build', 'taken in by the version that failed']
    expect(held()).toEqual([everything, everything])
    // Nothing was put back, so nothing was set aside. The copy made as the hub stopped is kept.
    expect(setAside(t.paths)).toEqual([])
    expect(copies()).toHaveLength(1)
    expect(held(path.join(t.paths.root, 'backups', copies()[0]!))).toEqual([everything.slice(0, 2), everything.slice(0, 2)])

  } finally {
    machine.pnpm = machine.restart = machine.web = null
    await t.cleanup()
  }
})

test('an update from git that is put off at the last moment keeps what it built and tried: the next time only the switch is left', async () => {
  const t = await startTestHub()
  const { initHub } = await import('../src/config.ts')
  initHub(t.paths, { port: t.hub.port })
  await t.hub.stop()
  const [source, published, repo] = ['off-upstream', 'off-origin.git', 'off-hub'].map((name) => path.join(work, name)) as [string, string, string]
  fs.mkdirSync(source)
  git(source, 'init', '-q', '-b', 'main')
  const release = (title: string) => {
    fs.writeFileSync(path.join(source, 'version.txt'), title)
    git(source, 'add', '-A')
    git(source, 'commit', '-q', '-m', `${title}\n\n- ${title}.`)
    if (fs.existsSync(published)) git(source, 'push', '-q', published, 'main')
  }
  release('First')
  execFileSync('git', ['clone', '-q', '--bare', source, published])
  execFileSync('git', ['clone', '-q', published, repo])
  const did: string[] = [], calls: Array<{ calls: number; hand: boolean }> = []
  machine.pnpm = (args, cwd) => {
    did.push(`${args[0]} ${cwd === repo ? 'in place' : 'beside it'}`)
    if (args[0] !== 'build') return
    for (const out of ['dist/hub.mjs', 'web/dist/index.html']) {
      fs.mkdirSync(path.dirname(path.join(cwd, out)), { recursive: true })
      fs.copyFileSync(path.join(cwd, 'version.txt'), path.join(cwd, out))
    }
  }
  machine.tried = () => void did.push('trial start')
  machine.restart = async () => void did.push(`restart on ${fs.readFileSync(path.join(repo, 'dist/hub.mjs'), 'utf8')}`)
  machine.says = () => ({ waited_ms: 0, left: 0, ...(calls.shift() ?? { calls: 0, hand: false }) })
  const hand = { calls: 1, hand: true }, call = { calls: 2, hand: false }
  /** One update, with what the hub answers to its last calls: how it ended, and all it did. */
  const update = async (...answers: typeof calls) => {
    calls.splice(0, calls.length, ...answers)
    did.length = machine.asked.length = 0
    const { status } = (await apply(t.paths, repo, { log: (line) => { if (line === 'Backing up the hub') did.push('backup') } }))!
    // Backup folders are named to the millisecond.
    await new Promise((resolve) => setTimeout(resolve, 5))
    return [status, ...did]
  }
  const all = ['backup', 'install beside it', 'build beside it', 'trial start']
  const waiting = () => fs.readdirSync(path.join(t.paths.root, 'updates')).filter((name) => name.startsWith('build-')).length
  const saved = () => JSON.parse(fs.readFileSync(path.join(t.paths.root, 'update.json'), 'utf8')) as { run?: object; ready?: string }
  try {
    release('Second')
    const before = git(repo, 'rev-parse', 'HEAD')
    expect(await update(hand)).toEqual(['failed', ...all])
    expect([git(repo, 'rev-parse', 'HEAD'), waiting(), saved().run, saved().ready]).toEqual([before, 1, undefined, git(source, 'rev-parse', 'HEAD')])
    // Again and again, for a hand or a call; and a hand that comes as the checkout has moved holds nothing up.
    expect(await update(hand)).toEqual(['failed'])
    expect(await update(call)).toEqual(['failed'])
    expect(await update({ calls: 0, hand: false }, hand)).toEqual(['done', 'install in place', 'restart on Second'])
    expect(machine.asked).toEqual(['last call whole', 'last call whole', 'restart, last call 0'])
    expect([git(repo, 'rev-parse', 'HEAD'), waiting(), saved().ready]).toEqual([git(source, 'rev-parse', 'HEAD'), 0, undefined])

    // A newer one by then: that one is built.
    release('Third')
    expect(await update(hand)).toEqual(['failed', ...all])
    release('Fourth')
    expect(await update(hand)).toEqual(['failed', ...all])
    expect(waiting()).toBe(1)
    // An hour on, the backup is no longer from just before; what was built is as good as ever.
    const backups = path.join(t.paths.root, 'backups'), then = new Date(Date.now() - 3_700_000).toISOString().replace(/[-:.]/g, '').slice(0, 17)
    fs.readdirSync(backups).filter((name) => name.startsWith('pre-update-')).sort().forEach((name, i) => fs.renameSync(path.join(backups, name), path.join(backups, `pre-update-${then}${i}`)))
    expect(await update()).toEqual(['done', 'backup', 'install in place', 'restart on Fourth'])

    // Its folder is gone, or the switch failed: all of it once more.
    release('Fifth')
    expect(await update(hand)).toEqual(['failed', ...all])
    fs.rmSync(path.join(t.paths.root, 'updates'), { recursive: true })
    expect(await update(hand)).toEqual(['failed', ...all.slice(1)])
    const { restart } = machine
    machine.restart = async () => { did.push('restart'); if (did.filter((what) => what === 'restart').length === 1) throw new Error('The hub did not come back within 30 s.') }
    expect(await update()).toEqual(['failed', 'install in place', 'restart', 'install in place', 'restart'])
    machine.restart = restart
    expect([waiting(), saved().ready]).toEqual([0, undefined])
    expect(await update()).toEqual(['done', ...all, 'install in place', 'restart on Fifth'])
  } finally {
    machine.pnpm = machine.restart = machine.says = machine.tried = null
    await t.cleanup()
  }
})

test('a computer that stops at any moment of a switch starts on a whole version, and is offered the new one again', async () => {
  const t = await startTestHub()
  const { initHub } = await import('../src/config.ts')
  const { undoCut } = await import('../src/update-cut.ts')
  initHub(t.paths, { port: t.hub.port })
  await t.hub.stop()
  const all = path.join(work, 'cut'), [source, published, repo] = ['upstream', 'origin.git', 'hub'].map((name) => path.join(all, name)) as [string, string, string]
  fs.mkdirSync(source, { recursive: true })
  git(source, 'init', '-q', '-b', 'main')
  const release = (title: string) => {
    fs.writeFileSync(path.join(source, 'version.txt'), title)
    git(source, 'add', '-A')
    git(source, 'commit', '-q', '-m', `${title}\n\n- ${title}.`)
    if (fs.existsSync(published)) git(source, 'push', '-q', published, 'main')
  }
  const outs = ['dist/hub.mjs', 'web/dist/index.html'], updates = path.join(t.paths.root, 'updates')
  const reads = (file: string) => (fs.existsSync(path.join(repo, file)) ? fs.readFileSync(path.join(repo, file), 'utf8') : null)
  let installed = 'First'
  machine.pnpm = (args, cwd) => {
    if (cwd === repo && args[0] === 'install') { if (reads('dist.next/hub.mjs')) fs.utimesSync(path.join(repo, 'dist.next/hub.mjs'), 1, 1); stops('the checkout has moved'); installed = reads('version.txt')! }
    if (args[0] !== 'build') return
    for (const out of outs) {
      fs.mkdirSync(path.dirname(path.join(cwd, out)), { recursive: true })
      fs.copyFileSync(path.join(cwd, 'version.txt'), path.join(cwd, out))
    }
  }
  // What the disk holds at a moment is kept, and is what the hub finds as the computer starts again.
  const saved = path.join(all, 'saved'), moments = new Map<string, string>()
  const stops = (moment: string) => {
    if (moments.has(moment)) return
    const at = path.join(saved, String(moments.size))
    moments.set(moment, installed)
    for (const [name, dir] of [['hub', repo], ['updates', updates]] as const) fs.cpSync(dir, path.join(at, name), { recursive: true })
  }
  let calls = 0
  machine.says = () => { if (++calls === 2) stops('the packages are the new ones'); return { waited_ms: 0, left: 0, calls: 0, hand: false } }
  machine.tried = () => {}
  machine.restart = async () => stops('the new version starts')
  try {
    release('First')
    execFileSync('git', ['clone', '-q', '--bare', source, published])
    execFileSync('git', ['clone', '-q', published, repo])
    fs.writeFileSync(path.join(repo, '.git/info/exclude'), 'dist\n*.next\n*.old\n')
    machine.pnpm(['build'], repo)
    const first = git(repo, 'rev-parse', 'HEAD')
    fs.writeFileSync(path.join(source, 'new.txt'), 'only in the new one')
    release('Second')
    expect(await apply(t.paths, repo)).toMatchObject({ status: 'done' })
    const second = git(repo, 'rev-parse', 'HEAD')
    expect([...moments.keys()]).toEqual(['the checkout has moved', 'the packages are the new ones', 'the new version starts'])
    expect(fs.readdirSync(updates)).toEqual([])
    expect(await staleBuild(repo)).toBe(false)

    const back = (moment: string) => {
      const at = path.join(saved, String([...moments.keys()].indexOf(moment)))
      for (const [name, dir] of [['hub', repo], ['updates', updates]] as const) {
        fs.rmSync(dir, { recursive: true, force: true })
        fs.cpSync(path.join(at, name), dir, { recursive: true })
      }
      installed = moments.get(moment)!
    }
    const install = async () => void (installed = reads('version.txt')!)
    const stands = () => [git(repo, 'rev-parse', 'HEAD'), installed, ...outs.map(reads)]
    const between: Record<string, (out: string) => void> = {
      'as it was': () => {},
      'the new program with the old app': () => fs.renameSync(path.join(repo, 'dist.next/hub.mjs'), path.join(repo, 'dist/hub.mjs')),
      'between the two names of the app': () => { fs.renameSync(path.join(repo, 'dist.next/hub.mjs'), path.join(repo, 'dist/hub.mjs')); fs.renameSync(path.join(repo, 'web/dist'), path.join(repo, 'web/dist.old')) },
      'git was still at work': () => { fs.writeFileSync(path.join(repo, '.git/index.lock'), ''); fs.writeFileSync(path.join(repo, 'version.txt'), 'Sec') },
      'git had written the files and not yet its list and its branch': () => { git(repo, 'update-ref', 'HEAD', first.trim()); git(repo, 'read-tree', first.trim()) },
      'git\'s list is empty': () => fs.writeFileSync(path.join(repo, '.git/index'), ''),
      'git\'s list is zeros': () => fs.writeFileSync(path.join(repo, '.git/index'), Buffer.alloc(4096)),
    }
    for (const moment of ['the checkout has moved', 'the packages are the new ones']) for (const [what, change] of Object.entries(between)) {
      back(moment)
      change(repo)
      const ran = reads('dist/hub.mjs')
      expect(await undoCut(t.paths, repo, install), `${moment}, ${what}`).toMatchObject({ again: ran !== 'First', missing: null })
      expect(stands(), `${moment}, ${what}`).toEqual([first, 'First', 'First', 'First'])
      expect(git(repo, 'status', '--porcelain'), `${moment}, ${what}`).toBe('')
      expect(fs.existsSync(path.join(repo, 'new.txt'))).toBe(false)
      expect(await undoCut(t.paths, repo, install), 'once').toBeNull()
      expect(await check(t.paths, repo)).toMatchObject({ target: second.trim() })
    }
    back('the new version starts')
    expect(await undoCut(t.paths, repo, install)).toBeNull()
    expect(stands()).toEqual([second, 'Second', 'Second', 'Second'])

    // No network yet: the program stands all the same, and the next start gets the packages.
    back('the packages are the new ones')
    fs.rmSync(path.join(repo, 'dist'), { recursive: true })
    expect(await undoCut(t.paths, repo, async () => { throw new Error('no network') })).toMatchObject({ again: true, missing: 'no network' })
    expect(stands()).toEqual([first, 'Second', 'First', 'First'])
    expect(await undoCut(t.paths, repo, install)).toMatchObject({ again: false, missing: null })
    expect(stands()).toEqual([first, 'First', 'First', 'First'])

    // The service starts a hub as somebody asks for the update again: one of them undoes it, and both know.
    back('the packages are the new ones')
    fs.renameSync(path.join(repo, 'dist.next/hub.mjs'), path.join(repo, 'dist/hub.mjs'))
    let installs = 0
    const slowly = async () => { installs++; await new Promise((resolve) => setTimeout(resolve, 300)); await install() }
    expect((await Promise.all([undoCut(t.paths, repo, slowly), undoCut(t.paths, repo, slowly)])).map((cut) => cut?.again)).toEqual([true, true])
    expect([installs, ...stands()]).toEqual([1, first, 'First', 'First', 'First'])

    // Only the updater ended, and somebody worked in the checkout before anybody looked: his work is kept.
    back('the checkout has moved')
    fs.writeFileSync(path.join(repo, 'version.txt'), 'His')
    expect(await undoCut(t.paths, repo, install)).toMatchObject({ stood: 'refs/vocorum/before-undo' })
    expect(git(repo, 'show', 'refs/vocorum/before-undo:version.txt')).toBe('His')
    back('the checkout has moved')
    fs.writeFileSync(path.join(repo, 'version.txt'), 'His, and the list is empty')
    fs.writeFileSync(path.join(repo, '.git/index'), '')
    expect(await undoCut(t.paths, repo, install)).toMatchObject({ stood: 'refs/vocorum/before-undo' })
    expect(git(repo, 'show', 'refs/vocorum/before-undo:version.txt')).toBe('His, and the list is empty')
    // Before the checkout moved: a file of his by the name of one that the new version brings.
    back('the checkout has moved')
    git(repo, 'reset', '-q', '--hard', first.trim())
    fs.writeFileSync(path.join(repo, 'new.txt'), 'His own file')
    expect(await undoCut(t.paths, repo, install)).toMatchObject({ stood: 'refs/vocorum/before-undo' })
    expect(git(repo, 'show', 'refs/vocorum/before-undo:new.txt')).toBe('His own file')
    back('the checkout has moved')
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'His own')
    const his = git(repo, 'rev-parse', 'HEAD')
    expect(await undoCut(t.paths, repo, install)).toMatchObject({ stood: 'refs/vocorum/before-undo' })
    expect(git(repo, 'rev-parse', 'refs/vocorum/before-undo')).toBe(his)

    // Where the app alone was moved, what earlier updates left of the program is not touched.
    back('the checkout has moved')
    const note = path.join(updates, 'switching.json')
    fs.writeFileSync(note, JSON.stringify({ ...JSON.parse(fs.readFileSync(note, 'utf8')), outs: ['web/dist'], previous: false }))
    fs.cpSync(path.join(repo, 'dist'), path.join(repo, 'dist.old'), { recursive: true })
    for (const old of [path.join(repo, 'dist.old/hub.mjs'), path.join(updates, 'previous/dist/hub.mjs'), path.join(updates, 'previous/web/dist/index.html')]) fs.writeFileSync(old, 'Of long ago')
    fs.renameSync(path.join(repo, 'web/dist'), path.join(repo, 'web/dist.old'))
    fs.renameSync(path.join(repo, 'web/dist.next'), path.join(repo, 'web/dist'))
    expect(await undoCut(t.paths, repo, install)).toMatchObject({ again: false, missing: null })
    expect(stands()).toEqual([first, 'First', 'First', 'First'])

    // An updater that still works is not disturbed; and the next update finds what the last one left by itself.
    back('the packages are the new ones')
    const lock = path.join(t.paths.root, 'update.lock')
    fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, started: null }))
    expect(await undoCut(t.paths, repo, install)).toBeNull()
    fs.rmSync(lock)
    expect(await apply(t.paths, repo)).toMatchObject({ status: 'done' })
    expect(stands()).toEqual([second, 'Second', 'Second', 'Second'])
  } finally {
    machine.pnpm = machine.restart = machine.says = machine.tried = null
    await t.cleanup()
  }
})

for (const signed of [false, true]) test(`the hub and its updater look at one moment, and both find the new version${signed ? ', signed' : ''}`, async () => {
  const [source, published, repo, state] = ['source', 'published.git', 'hub', 'state'].map((name) => path.join(work, `looks-${signed}-${name}`)) as [string, string, string, string]
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const keys = trust.keys
  const release = (title: string) => {
    fs.writeFileSync(path.join(source, 'notes.txt'), title)
    git(source, 'add', '-A')
    git(source, 'commit', '-q', '-m', title)
    const commit = git(source, 'rev-parse', 'HEAD')
    const { text, signature } = signText(UPDATE, { commit, at: new Date().toISOString() }, privateKey)
    const files = ['update.txt', 'update.sig'].map((name, i) => `100644 blob ${execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: source, input: [text, signature][i], encoding: 'utf8' }).trim()}\t${name}`).join('\n')
    const tree = execFileSync('git', ['mktree'], { cwd: source, input: files, encoding: 'utf8' }).trim()
    if (signed) git(source, 'branch', '-f', 'signed', git(source, 'commit-tree', tree, '-m', 'Signed'))
    return commit
  }
  try {
    trust.keys = signed ? { pair: 0, key: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'), spare: null } : null
    for (const dir of [source, state]) fs.mkdirSync(dir)
    git(source, 'init', '-q', '-b', 'main')
    release('First')
    execFileSync('git', ['clone', '-q', '--bare', source, published])
    execFileSync('git', ['clone', '-q', published, repo])
    const look = () => check(hubPaths(state), repo)
    expect(await look()).toMatchObject({ target: null })
    const newest = release('Second')
    git(source, 'push', '-q', '--force', published, '--all')
    // Whichever is first to move a branch it fetched takes half a second over it.
    fs.writeFileSync(path.join(repo, '.git/hooks/reference-transaction'), '#!/bin/sh\n[ "$1" = prepared ] && grep -q "origin/main\\|signed" && sleep 0.5\nexit 0\n', { mode: 0o755 })
    expect(await Promise.all([look(), look()])).toMatchObject([{ target: newest }, { target: newest }])
  } finally {
    trust.keys = keys
  }
})

test('a hub installed with git takes a version in which only the app is new and runs on; one in which the hub is new restarts it', async () => {
  const { initHub } = await import('../src/config.ts')
  const t = await startTestHub()
  initHub(t.paths, { port: t.hub.port })
  const keys = trust.keys
  const source = path.join(work, 'app-upstream')
  const published = path.join(work, 'app-origin.git')
  const repo = path.join(work, 'app-hub')
  fs.mkdirSync(source)
  git(source, 'init', '-q', '-b', 'main')
  const release = (title: string, part: 'app' | 'hub') => {
    fs.writeFileSync(path.join(source, `${part}.txt`), title)
    git(source, 'add', '-A')
    git(source, 'commit', '-q', '-m', `${title}\n\n- ${title}.`)
  }
  fs.writeFileSync(path.join(source, '.gitignore'), 'dist\n')
  release('First app', 'app')
  release('First hub', 'hub')
  execFileSync('git', ['clone', '-q', '--bare', source, published])
  git(source, 'remote', 'add', 'origin', published)
  execFileSync('git', ['clone', '-q', published, repo])
  // What a build makes of a checkout: the hub from the hub's files, the app from the app's.
  const built = (cwd: string) => {
    for (const [out, of] of [['dist/hub.mjs', 'hub.txt'], ['web/dist/index.html', 'app.txt']] as const) {
      fs.mkdirSync(path.dirname(path.join(cwd, out)), { recursive: true })
      fs.writeFileSync(path.join(cwd, out), fs.readFileSync(path.join(cwd, of)))
    }
  }
  machine.pnpm = (args, cwd) => (args[0] === 'build' ? built(cwd) : undefined)
  machine.restart = async () => {}
  machine.asked = []
  const startedFrom = (hub: string) => Object.assign(t.hub.updates, { repo, program: createHash('sha256').update(hub).digest('hex') })
  startedFrom('First hub')
  t.hub.api.webDir = path.join(repo, 'web/dist')
  try {
    built(repo)
    const owner = await pairedDevice(t.hub, 'owner-laptop')
    const page = async () => (await owner.fetch('/')).text()
    expect(await page()).toBe('First app')
    for (const title of ['Second app', 'Third app']) {
      release(title, 'app')
      git(source, 'push', '-q', 'origin', 'main')
      // The old app's files cannot be removed the second time: one is still open, as Windows has it.
      const remove = fs.rmSync
      const open = title === 'Third app' && vi.spyOn(fs, 'rmSync').mockImplementation((file, options) => {
        if (String(file).endsWith('dist.old') && fs.existsSync(file)) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        remove(file, options)
      })
      expect(await apply(t.paths, repo)).toMatchObject({ status: 'done', step: 'app' })
      if (open) {
        open.mockRestore()
        fs.rmSync(path.join(repo, 'web/dist.old'), { recursive: true })
      }
      expect(await page()).toBe(title)
      expect(machine.asked).toEqual([])
      expect(git(repo, 'rev-parse', 'HEAD')).toBe(git(source, 'rev-parse', 'HEAD'))
      expect(git(repo, 'rev-parse', 'refs/vocorum/installed')).toBe(git(repo, 'rev-parse', 'HEAD'))
      expect(await staleBuild(repo)).toBe(false)
      expect(fs.readdirSync(path.join(repo, 'web'))).toEqual(['dist'])
    }

    // The checkout was built again under this hub: it runs another program than the checkout holds.
    release('Fourth app', 'app')
    git(source, 'push', '-q', 'origin', 'main')
    startedFrom('The hub before')
    // One that was ended half-way left its build, and Windows keeps this one's from being removed at the end.
    const ended = path.join(t.paths.root, 'updates/build-000000000000')
    fs.mkdirSync(ended, { recursive: true })
    const { rmSync } = fs
    const held = vi.spyOn(fs, 'rmSync').mockImplementation((file, options) => {
      if (String(file).endsWith(path.join('updates', 'previous')) && options?.maxRetries) throw new Error('EPERM: operation not permitted')
      rmSync(file, options)
    })
    expect(await apply(t.paths, repo)).toMatchObject({ status: 'done', step: 'restart', error: null })
    held.mockRestore()
    expect(fs.existsSync(ended)).toBe(false)
    expect(machine.asked).toHaveLength(3)

    startedFrom('First hub')
    machine.asked = []
    release('Second hub', 'hub')
    git(source, 'push', '-q', 'origin', 'main')
    expect(await apply(t.paths, repo)).toMatchObject({ status: 'done', step: 'restart' })
    expect(machine.asked).toHaveLength(3)

    // What it installed is known as published, also when the remote's branch no longer says so.
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD~1')
    release('Third hub', 'hub')
    git(source, 'push', '-q', 'origin', 'main')
    expect(await check(t.paths, repo)).toMatchObject({ supported: true, blocked: null, available: [{ title: 'Third hub' }] })

    // The published history is written anew and signed: both kinds go in the same way, and one that fails goes back.
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    trust.keys = { pair: 0, key: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'), spare: null }
    const later = Math.floor(Date.now() / 1000)
    const anew = (n: number) => {
      git(source, 'checkout', '-q', '--orphan', `anew-${n}`)
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qam', `Anew ${n}`], { cwd: source, env: { ...process.env, GIT_COMMITTER_DATE: `${later + n * 60} +0000` } })
      git(source, 'push', '-q', '--force', 'origin', 'HEAD:main')
      const commit = git(source, 'rev-parse', 'HEAD')
      const { text, signature } = signText(UPDATE, { commit, at: new Date().toISOString() }, privateKey)
      const signed = ['update.txt', 'update.sig'].map((name, i) => `100644 blob ${execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: source, input: [text, signature][i], encoding: 'utf8' }).trim()}\t${name}`).join('\n')
      const tree = execFileSync('git', ['mktree'], { cwd: source, input: signed, encoding: 'utf8' }).trim()
      git(source, 'push', '-q', '--force', 'origin', `${git(source, 'commit-tree', tree, '-m', 'Signed')}:refs/heads/signed`)
      return commit
    }
    const before = git(repo, 'rev-parse', 'HEAD')
    fs.writeFileSync(path.join(source, 'hub.txt'), 'Hub of the new history')
    const one = anew(1)
    machine.restart = async () => { if (git(repo, 'rev-parse', 'HEAD') === one) throw new Error('The hub did not come back.') }
    expect(await apply(t.paths, repo)).toMatchObject({ status: 'failed' })
    expect([git(repo, 'rev-parse', 'HEAD'), git(repo, 'status', '--porcelain')]).toEqual([before, ''])
    // A file somebody changed while it was built is theirs, and stops it before anything moves.
    machine.restart = async () => {}
    const build = machine.pnpm
    machine.pnpm = (args, cwd) => {
      if (args[0] === 'build') fs.writeFileSync(path.join(repo, 'app.txt'), 'by hand')
      return build!(args, cwd)
    }
    expect(await apply(t.paths, repo)).toMatchObject({ status: 'failed', error: updateSaid('changed') })
    expect([git(repo, 'rev-parse', 'HEAD'), fs.readFileSync(path.join(repo, 'app.txt'), 'utf8')]).toEqual([before, 'by hand'])
    git(repo, 'checkout', '-q', '--', 'app.txt')
    machine.pnpm = build
    expect(await apply(t.paths, repo)).toMatchObject({ status: 'done', step: 'restart' })
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(one)
    startedFrom('Hub of the new history')
    fs.writeFileSync(path.join(source, 'app.txt'), 'App of a newer history')
    const two = anew(2)
    expect(await apply(t.paths, repo)).toMatchObject({ status: 'done', step: 'app' })
    expect([await page(), git(repo, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'refs/vocorum/installed')]).toEqual(['App of a newer history', two, two])
  } finally {
    trust.keys = keys
    machine.pnpm = machine.restart = null
    await t.cleanup()
  }
})

// A hub of its own that is switched to a new version which fails, and the starts that follow, each
// what `vocorum start` does before it opens the databases (beforeStart). `newVersion` is what the
// new version does after that; `previous` how the previous version's start ends.
async function failedSwitch() {
  const { DatabaseSync } = await import('node:sqlite')
  const stage = (await import('../src/update-stage.ts')) as typeof import('../src/update-stage.ts') & { DATA_SHAPE?: number }
  const { initHub } = await import('../src/config.ts')
  const t = await startTestHub()
  initHub(t.paths, { port: t.hub.port })
  await t.hub.stop()
  const each = (act: (db: InstanceType<typeof DatabaseSync>) => void) => {
    for (const name of ['hub.db', 'twin.db']) {
      const db = new DatabaseSync(path.join(t.paths.root, name))
      try {
        act(db)
      } finally {
        db.close()
      }
    }
  }
  const said = (text: string) => each((db) => (db.exec('CREATE TABLE IF NOT EXISTS said (v TEXT)'), db.prepare('INSERT INTO said (v) VALUES (?)').run(text)))
  const held = (dir = t.paths.root, suffix = '') => ['hub.db', 'twin.db'].map((name) => {
    const db = new DatabaseSync(path.join(dir, `${name}${suffix}`))
    try {
      return db.prepare('SELECT v FROM said ORDER BY rowid').all().map((row) => row['v'])
    } finally {
      db.close()
    }
  })
  // What the new version's own start does to the data: a migration (a column, a table) and the
  // shape it writes, which a previous version does not know.
  const migrate = () => {
    each((db) => db.exec('ALTER TABLE said ADD COLUMN at INTEGER; CREATE TABLE threads_v2 (id TEXT)'))
    const db = new DatabaseSync(path.join(t.paths.root, 'hub.db'))
    db.exec(`PRAGMA user_version = ${(stage.DATA_SHAPE ?? 0) + 1}`)
    db.close()
  }
  const name = `switch-${Math.random().toString(36).slice(2, 8)}`
  const source = path.join(work, `${name}-upstream`)
  const published = path.join(work, `${name}-origin.git`)
  const repo = path.join(work, name)
  fs.mkdirSync(source)
  git(source, 'init', '-q', '-b', 'main')
  const release = (title: string) => {
    fs.writeFileSync(path.join(source, 'version.txt'), `${title}\n`)
    git(source, 'add', '-A')
    git(source, 'commit', '-q', '-m', `${title}\n\n- ${title}.`)
  }
  release('First release')
  execFileSync('git', ['clone', '-q', '--bare', source, published])
  git(source, 'remote', 'add', 'origin', published)
  execFileSync('git', ['clone', '-q', published, repo])
  const before = git(repo, 'rev-parse', 'HEAD')
  release('A version that does not start')
  git(source, 'push', '-q', 'origin', 'main')
  said('before the update')
  machine.pnpm = (args, cwd) => {
    if (args[0] !== 'build') return
    for (const out of ['dist/hub.mjs', 'web/dist/index.html']) {
      fs.mkdirSync(path.dirname(path.join(cwd, out)), { recursive: true })
      fs.writeFileSync(path.join(cwd, out), 'the new build')
    }
    said('sent during the build')
  }
  const starts: string[] = []
  const run = { newVersion: () => {}, previous: 'runs' as 'runs' | 'times out' | 'service fails' }
  machine.restart = async () => {
    const version = git(repo, 'rev-parse', 'HEAD') === before ? 'previous' : 'new'
    if (version === 'previous' && run.previous === 'service fails') {
      starts.push('previous, the service command failed')
      throw new Error('systemctl failed: Failed to restart vocorum.service. Is the service installed? vocorum setup')
    }
    let did: string[]
    try {
      // The start has the folder while it runs (cli.ts start).
      claimFolder(t.paths)
      did = await stage.beforeStart(t.paths)
    } catch (error) {
      starts.push(`${version}, refused: ${(error as Error).message.split('. ')[0]}`)
      // A start that throws is a hub that does not come back: the updater sees the time run out.
      throw new Error('The hub did not come back within 60 s.')
    } finally {
      releaseFolder(t.paths)
    }
    starts.push(`${version}${did.map((line) => `, ${line.split(' ').slice(0, 3).join(' ')}`).join('')}`)
    if (version === 'new') run.newVersion()
    if (version === 'new' || run.previous !== 'runs') throw new Error('The hub did not come back within 60 s.')
  }
  // The new version's hub opens its port (what it does right before: switch-fence.ts).
  const opens = () => portOpening(t.paths)
  const leftovers = () => fs.readdirSync(t.paths.root).filter((file) => /-on-start\.json|\.restoring$|restore-claimed|restoring\.pid/.test(file))
  const done = async () => {
    machine.pnpm = machine.restart = null
    await t.cleanup()
  }
  return { t, said, held, migrate, opens, starts, run, leftovers, done, stage, repo, before }
}

test('a restart that fails before the hub stopped (its service command failed) never leaves the databases to be put back at a later start', async () => {
  const s = await failedSwitch()
  try {
    s.run.newVersion = () => s.said('taken in by the version that failed')
    s.run.previous = 'service fails'
    const lines: string[] = []
    const result = await apply(s.t.paths, s.repo, { log: (line) => lines.push(line) })
    expect(result).toMatchObject({ status: 'failed' })
    expect(git(s.repo, 'rev-parse', 'HEAD')).toBe(s.before)
    expect(s.leftovers()).toEqual([])
    // Days later the hub is restarted for some other reason, and has taken more in since.
    s.said('sent the next day')
    expect(await s.stage.beforeStart(s.t.paths)).toEqual([])
    const everything = ['before the update', 'sent during the build', 'taken in by the version that failed', 'sent the next day']
    expect(s.held()).toEqual([everything, everything])
    expect(s.stage.setAside(s.t.paths)).toEqual([])
    expect(s.leftovers()).toEqual([])
  } finally {
    await s.done()
  }
})

test('a previous version that only takes too long to come back is no reason to put the databases back: what the new one took in stays', async () => {
  const s = await failedSwitch()
  try {
    s.run.newVersion = () => s.said('taken in by the version that failed')
    s.run.previous = 'times out'
    const lines: string[] = []
    expect(await apply(s.t.paths, s.repo, { log: (line) => lines.push(line) })).toMatchObject({ status: 'failed', error: updateSaid('stuck') })
    expect(s.starts).toEqual(['new, databases copied to', 'previous'])
    const everything = ['before the update', 'sent during the build', 'taken in by the version that failed']
    expect(s.held()).toEqual([everything, everything])
    expect(s.stage.setAside(s.t.paths)).toEqual([])
    expect(s.leftovers()).toEqual([])
    expect(lines.join('\n')).toMatch(/The previous version did not start: The hub did not come back within 60 s\. The databases are left as they are/)
  } finally {
    await s.done()
  }
})

test('when the previous version refuses the data in the shape the new one left, and the new one never opened its port, the databases are put back as the hub stopped', async () => {
  const s = await failedSwitch()
  try {
    s.run.newVersion = s.migrate
    s.run.previous = 'runs'
    const lines: string[] = []
    expect(await apply(s.t.paths, s.repo, { log: (line) => lines.push(line) })).toMatchObject({ status: 'failed', error: updateSaid('start') })
    expect(s.starts).toEqual(['new, databases copied to', expect.stringMatching(/^previous, refused: hub\.db was written by a newer version/), 'previous, databases put back'])
    const stopped = ['before the update', 'sent during the build']
    expect(s.held()).toEqual([stopped, stopped])
    expect(s.stage.setAside(s.t.paths)).toHaveLength(1)
    expect(lines.join('\n')).toMatch(/The previous version does not run on the data in the shape the new one left it \(data shape \d+; it knows up to \d+\), and the new one never opened its port, so took nothing in: putting the databases back[\s\S]*What the version that failed left is kept in .* as \*\.failed-\d/)
    expect(s.leftovers()).toEqual([])
  } finally {
    await s.done()
  }
})

test('when the previous version refuses the data and the new one took messages in, nothing is put back: the hub stays down with all of it, and says what to do', async () => {
  const s = await failedSwitch()
  try {
    s.run.newVersion = () => (s.migrate(), s.opens(), s.said('taken in by the version that failed'))
    s.run.previous = 'runs'
    const lines: string[] = []
    expect(await apply(s.t.paths, s.repo, { log: (line) => lines.push(line) })).toMatchObject({ status: 'failed', error: updateSaid('stuck') })
    expect(s.starts).toEqual(['new, databases copied to', expect.stringMatching(/^previous, refused: hub\.db was written by a newer version/)])
    const everything = ['before the update', 'sent during the build', 'taken in by the version that failed']
    expect(s.held()).toEqual([everything, everything])
    expect(s.stage.setAside(s.t.paths)).toEqual([])
    expect(s.leftovers()).toEqual([])
    expect(lines.join('\n')).toMatch(/The previous version does not run on the data in the shape the new one left it \(data shape \d+; it knows up to \d+\), and the databases are not put back: the new version opened its port, and may have taken messages in\. Nothing is lost[\s\S]*vocorum update --yes/)
    // Later starts of the previous version still refuse, and change nothing.
    await expect(s.stage.beforeStart(s.t.paths)).rejects.toThrow(/hub\.db was written by a newer version/)
    expect(s.held()).toEqual([everything, everything])
  } finally {
    await s.done()
  }
})

test('when the previous version refuses the data and the new one opened its port, nothing is put back even if nothing was written', async () => {
  const s = await failedSwitch()
  try {
    s.run.newVersion = () => (s.migrate(), s.opens())
    s.run.previous = 'runs'
    const lines: string[] = []
    expect(await apply(s.t.paths, s.repo, { log: (line) => lines.push(line) })).toMatchObject({ status: 'failed' })
    expect(s.starts).toEqual(['new, databases copied to', expect.stringMatching(/^previous, refused: hub\.db was written by a newer version/)])
    const everything = ['before the update', 'sent during the build']
    expect(s.held()).toEqual([everything, everything])
    expect(s.stage.setAside(s.t.paths)).toEqual([])
    expect(s.leftovers()).toEqual([])
    expect(lines.join('\n')).toMatch(/the databases are not put back: the new version opened its port/)
    // What an update leaves for a switch is gone with it.
    expect(fs.readdirSync(s.t.paths.root).filter((file) => /switch-seen|port-opened|writer-/.test(file))).toEqual([])
  } finally {
    await s.done()
  }
})
