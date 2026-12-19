// An updater that dies mid-run leaves update.json saying "running". That record held every owner
// desktop app for up to 30 minutes (batch370 U1). The updater now writes its pid and a heartbeat; a
// run whose updater is gone, or silent, reads as failed, and the devices are told once.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import { updateSources } from '../src/extensions.ts'
import { apply } from '../src/updates.ts'
import { pairedDevice, startTestHub, waitFor } from './helpers.ts'

// The updater is its own process. Here it only writes the start of its run, as one does, then dies:
// its pid is a process that has exited.
const updater = vi.hoisted(() => ({ record: null as null | ((root: string) => void) }))
vi.mock('../src/discord/local.ts', async (original) => {
  const real = await original<typeof import('../src/discord/local.ts')>()
  return { ...real, detach: async (paths: { root: string }) => updater.record?.(paths.root) }
})

const deadPid = () => Number(spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim())

const release = (commit: string, title: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes: [] })
const write = (root: string, run: object) => {
  const file = path.join(root, 'update.json')
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
  fs.writeFileSync(file, JSON.stringify({ ...saved, run }))
}
const base = { from: 'a'.repeat(40), to: 'b'.repeat(40), finished_at: null, status: 'running', step: 'build', error: null }

test('a run whose updater died reads as failed at once, and the devices are told', async () => {
  const t = await startTestHub()
  updateSources.push({
    runs: () => true,
    look: async () => ({ current: release('a'.repeat(40), 'Old'), source: 'test', target: 'b'.repeat(40), available: [release('b'.repeat(40), 'A new thing')], blocked: null }),
    install: async () => {},
  })
  try {
    const owner = await pairedDevice(t.hub, 'owner-laptop')
    const frames: Array<{ t: string; d: { run?: { status?: string } | null } }> = []
    const { default: WebSocket } = await import('ws')
    const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': 'owner@example.com' } })
    ws.on('message', (raw) => frames.push(JSON.parse(String(raw))))
    await waitFor(() => frames.some((f) => f.t === 'HELLO'))
    const pid = deadPid()
    // It writes that it runs (alive a moment), then dies.
    updater.record = (root) => {
      const started = Date.now()
      write(root, { ...base, started_at: started, pid: process.pid, beat_at: started })
      setTimeout(() => write(root, { ...base, started_at: started, pid, beat_at: started }), 1500)
    }
    await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'auto', whileBusy: true } })
    await t.hub.updates.check()
    const runs = () => frames.filter((f) => f.t === 'HUB_UPDATE' && f.d.run).map((f) => f.d.run!.status)
    await waitFor(() => runs().includes('running'))
    await waitFor(() => runs().at(-1) === 'failed')
    expect(t.hub.updates.installing()).toBe(false)
    expect((await owner.json('/client/hub/update')).run).toMatchObject({ status: 'failed' })
    ws.close()
  } finally {
    updateSources.pop()
    updater.record = null
    await t.cleanup()
  }
})

test('a run that stopped beating (an updater hung or on a machine gone) reads as failed; a live one runs', async () => {
  const t = await startTestHub()
  try {
    const now = Date.now()
    write(t.paths.root, { ...base, started_at: now - 120_000, pid: process.pid, beat_at: now - 120_000 })
    expect(t.hub.updates.installing()).toBe(false)
    write(t.paths.root, { ...base, started_at: now - 120_000, pid: process.pid, beat_at: now - 5000 })
    expect(t.hub.updates.installing()).toBe(true)
    // A record from before pids and beats: the half hour bound, as it was.
    write(t.paths.root, { ...base, started_at: now - 120_000 })
    expect(t.hub.updates.installing()).toBe(true)
  } finally {
    await t.cleanup()
  }
})

// A backup cannot beat: each snapshot (VACUUM INTO) holds the updater's thread, a minute or more on
// slow storage. That read as a crash: devices told failed, Try again offered (batch400 U1).
test('a run in its backup with a live updater runs however late its beat; a dead one has failed', async () => {
  const t = await startTestHub()
  try {
    const now = Date.now()
    write(t.paths.root, { ...base, step: 'backup', started_at: now - 180_000, pid: process.pid, beat_at: now - 170_000 })
    expect(t.hub.updates.installing()).toBe(true)
    write(t.paths.root, { ...base, step: 'backup', started_at: now - 180_000, pid: deadPid(), beat_at: now - 170_000 })
    expect(t.hub.updates.installing()).toBe(false)
  } finally {
    await t.cleanup()
  }
})

// A second updater (Try again on a run read as failed) must never start while the first lives: it
// removed the first one's half-written backup and raced it to the restart (batch400 U1).
test('a second updater refuses while the first lives, whatever the record says; a dead one is taken over', async () => {
  const t = await startTestHub()
  let finish: () => void = () => {}
  const steps: string[] = []
  updateSources.push({
    runs: () => true,
    look: async () => ({ current: release('a'.repeat(40), 'Old'), source: 'test', target: 'b'.repeat(40), available: [release('b'.repeat(40), 'A new thing')], blocked: null }),
    install: (_paths, _repo, _found, step) => new Promise<void>((resolve) => {
      step('build', 'Installing and building')
      steps.push('build')
      finish = resolve
    }),
  })
  try {
    const first = apply(t.paths, t.paths.root)
    await waitFor(() => steps.length === 1)
    // The record reads as a dead run (its beat long gone), as after a long snapshot.
    const now = Date.now()
    write(t.paths.root, { ...base, started_at: now - 180_000, pid: process.pid, beat_at: now - 120_000 })
    expect(t.hub.updates.installing()).toBe(false)
    await expect(apply(t.paths, t.paths.root)).rejects.toThrow('An update is already running.')
    expect(steps).toEqual(['build'])
    finish()
    expect(await first).toMatchObject({ status: 'done' })
    // An updater that died holding the lock does not hold every later update.
    fs.writeFileSync(path.join(t.paths.root, 'update.lock'), String(deadPid()))
    const third = apply(t.paths, t.paths.root)
    await waitFor(() => steps.length === 2)
    finish()
    expect(await third).toMatchObject({ status: 'done' })
    expect(fs.existsSync(path.join(t.paths.root, 'update.lock'))).toBe(false)
  } finally {
    updateSources.pop()
    await t.cleanup()
  }
})
