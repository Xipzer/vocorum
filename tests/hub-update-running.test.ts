// A hub on automatic updates tells the owner's devices when its own run starts and how it ended,
// as an owner's Update now does through the page. Before (batch350 H1) an automatic run started
// silently, so the desktop app, which waits only while it knows the hub is updating, could start
// its own install into the hub's restart.
import fs from 'node:fs'
import { expect, test, vi } from 'vitest'
import { updateSources } from '../src/extensions.ts'
import { apply } from '../src/updates.ts'
import { pairedDevice, startTestHub, waitFor } from './helpers.ts'

// The updater is its own process; here it runs in this one, on the hub's own state folder.
const updater = vi.hoisted(() => ({ runs: [] as Promise<unknown>[] }))
vi.mock('../src/discord/local.ts', async (original) => {
  const real = await original<typeof import('../src/discord/local.ts')>()
  return { ...real, detach: async (paths: Parameters<typeof apply>[0]) => void updater.runs.push(apply(paths, paths.root)) }
})

test('an automatic run is sent to the devices as running, and again when it ends', async () => {
  const t = await startTestHub()
  const release = (commit: string, title: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes: [] })
  let finish: (error?: Error) => void = () => {}
  updateSources.push({
    runs: () => true,
    ownBackup: true,
    look: async () => ({ current: release('a'.repeat(40), 'Old'), source: 'test', target: 'b'.repeat(40), available: [release('b'.repeat(40), 'A new thing')], blocked: null }),
    // The install stops short of the restart, so this hub lives to tell how it ended.
    install: (_paths, _repo, _found, step) => new Promise<void>((resolve, reject) => {
      step('build', 'Installing and building')
      finish = (error) => (error ? reject(error) : resolve())
    }),
  })
  try {
    const owner = await pairedDevice(t.hub, 'owner-laptop')
    const frames: Array<{ t: string; d: { run?: { status?: string; step?: string } | null } }> = []
    const { default: WebSocket } = await import('ws')
    const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': 'owner@example.com' } })
    ws.on('message', (raw) => frames.push(JSON.parse(String(raw))))
    await waitFor(() => frames.some((f) => f.t === 'HELLO'))
    await owner.json('/client/hub/update', { method: 'PUT', json: { mode: 'auto', whileBusy: true } })
    await t.hub.updates.check()
    const runs = () => frames.filter((f) => f.t === 'HUB_UPDATE' && f.d.run).map((f) => f.d.run!.status)
    await waitFor(() => runs().includes('running'))
    finish(new Error('The build broke'))
    await Promise.all(updater.runs)
    await waitFor(() => runs().at(-1) === 'failed')
    ws.close()
  } finally {
    updateSources.pop()
    await t.cleanup()
  }
})

test('a sign of life that cannot be written is missed, and the update goes on to its end', async () => {
  const t = await startTestHub()
  const release = (commit: string) => ({ commit, date: '2026-12-01T11:00:00+00:00', title: 'A thing', notes: [] })
  let finish = () => {}
  updateSources.push({
    runs: () => true,
    ownBackup: true,
    look: async () => ({ current: release('a'.repeat(40)), source: 'test', target: 'b'.repeat(40), available: [release('b'.repeat(40))], blocked: null }),
    install: (_paths, _repo, _found, step) => new Promise<void>((resolve) => {
      step('install', 'Putting it in place')
      finish = resolve
    }),
  })
  vi.useFakeTimers({ toFake: ['setInterval'] })
  try {
    const said: string[] = []
    const run = apply(t.paths, t.paths.root, { log: (line) => said.push(line) })
    await vi.waitFor(() => expect(JSON.parse(fs.readFileSync(`${t.paths.root}/update.json`, 'utf8')).run.step).toBe('install'))
    // The hub that the update has just started writes the same file at the same moment.
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('ENOENT: rename update.json.tmp') })
    expect(() => vi.advanceTimersByTime(15_000)).not.toThrow()
    expect(rename).toHaveBeenCalledTimes(1)
    expect(said.join('\n')).toContain('Could not note that the update is running: ENOENT')
    finish()
    expect((await run)?.status).toBe('done')
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
    updateSources.pop()
    await t.cleanup()
  }
})
