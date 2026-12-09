// Hub updates: what a hub learns from the place it was cloned from, and who
// may see and start an update. Installing (packages, build, restart, going back
// on failure) is exercised against real checkouts outside this suite.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { updateSources } from '../src/extensions.ts'
import { backstage } from '../src/git.ts'
import { check, staleBuild } from '../src/updates.ts'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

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

test('tests, docs, plans and ledgers are left out of what is new, and alone are no update', async () => {
  git(hubRepo, 'pull', '-q', '--ff-only')
  publish('Tests: videos in the mosaic and alt text', [], 'test.txt')
  publish('Panels test: the list pill is waited for', [], 'test.txt')
  publish('Docs: the update steps', [], 'docs.txt')
  expect(await check(paths, hubRepo)).toMatchObject({ supported: true, target: null, available: [] })

  publish('Voice notes: play from where you stopped', [])
  const found = await check(paths, hubRepo)
  if (!found.supported) throw new Error(found.reason)
  expect(found.available.map((r) => r.title)).toEqual(['Voice notes: play from where you stopped'])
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
  expect(dirty).toMatchObject({ supported: true, blocked: expect.stringMatching(/changed by hand \(notes\.txt\)/) })
  git(hubRepo, 'checkout', '-q', 'notes.txt')

  // Its own commit on top: someone's fork. No update is offered and nobody is nagged.
  fs.writeFileSync(path.join(hubRepo, 'mine.txt'), 'private feature\n')
  git(hubRepo, 'add', '-A')
  git(hubRepo, 'commit', '-q', '-m', 'My own feature')
  expect(await check(paths, hubRepo)).toMatchObject({ supported: false, reason: expect.stringMatching(/commits of its own/) })
  // The same when the remote has nothing new: a fork never contacts its remote.
  git(hubRepo, 'reset', '-q', '--hard', 'origin/main')
  git(hubRepo, 'pull', '-q', '--ff-only')
  fs.writeFileSync(path.join(hubRepo, 'mine.txt'), 'private feature\n')
  git(hubRepo, 'add', '-A')
  git(hubRepo, 'commit', '-q', '-m', 'My own feature')
  git(hubRepo, 'remote', 'set-url', 'origin', path.join(work, 'gone.git'))
  expect(await check(paths, hubRepo)).toMatchObject({ supported: false, reason: expect.stringMatching(/commits of its own/) })

  const alone = path.join(work, 'alone')
  fs.mkdirSync(alone)
  git(alone, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(alone, 'a.txt'), 'a\n')
  git(alone, 'add', '-A')
  git(alone, 'commit', '-q', '-m', 'Only commit')
  expect(await check(paths, alone)).toMatchObject({ supported: false, reason: expect.stringMatching(/no remote/) })
  expect(await check(paths, work)).toMatchObject({ supported: false, reason: expect.stringMatching(/not installed with git/) })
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

test('a hub that starts on the version an update was installing settles that update, whatever it was installed from', async () => {
  const t = await startTestHub()
  // A hub that is not a git checkout: its source says what runs.
  const runs = 'a'.repeat(40)
  updateSources.push({ runs: () => true, commit: async () => runs, look: async () => 'not asked', install: async () => {} })
  const interrupted = (to: string) => {
    fs.writeFileSync(path.join(t.paths.root, 'update.json'), JSON.stringify({ run: { from: 'b'.repeat(40), to, started_at: Date.now(), finished_at: null, status: 'running', step: 'restart', error: null } }))
    t.hub.updates.stop()
    t.hub.updates.start()
  }
  try {
    interrupted(runs)
    await waitFor(() => t.hub.updates.summary().run?.status === 'done')
    // Started on something else (the update is still at work, or went back): left for the updater to say.
    interrupted('c'.repeat(40))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(t.hub.updates.summary().run?.status).toBe('running')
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
