// The hub's windows and stopwatches inside one run count on the monotonic clock: a time sync that
// sets the wall clock forward ends no window early, and one that sets it back makes no length
// negative. Each case steps Date.now() under a window or a stopwatch (clock-step.test.ts has the
// short waits; terminal, requests, live-runs and workspace-items tests have theirs).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { backup, restore } from '../src/backup.ts'
import { hubPaths } from '../src/config.ts'
import { exportHub } from '../src/leave.ts'
import { MessageFiles } from '../src/message-files.ts'
import { MessageUnits } from '../src/message-units.ts'
import { PrivateListener } from '../src/private-listener.ts'
import { rehearse } from '../src/update-stage.ts'
import { LOGIN, startTestHub, waitFor, wallClockBackOnceRead, wallClockForward } from './helpers.ts'

const { detach } = vi.hoisted(() => ({ detach: vi.fn(async () => {}) }))
vi.mock('../src/discord/local.ts', async (original) => ({ ...(await original<object>()), detach }))

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-clock-windows-'))
let t: Awaited<ReturnType<typeof startTestHub>>

beforeAll(async () => {
  t = await startTestHub()
})
afterAll(async () => {
  await t?.cleanup()
  fs.rmSync(work, { recursive: true, force: true })
})

// What console.log said while `run` ran.
async function logged(run: () => unknown): Promise<string[]> {
  const lines: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')))
  try {
    await run()
  } finally {
    log.mockRestore()
  }
  return lines
}

test('a passkey challenge lives its five minutes, through a sweep, when the wall clock is set forward', async () => {
  const auth = t.hub.auth as unknown as { loginOptions(origin: string): Promise<{ challengeId: string }>; takeChallenge(id: string, kind: string, origin: string): unknown; challenges: Map<string, unknown> }
  const origin = 'https://hub.home.arpa'
  const { challengeId } = await auth.loginOptions(origin)
  const back = wallClockForward(6 * 60_000)
  try {
    // Putting another one sweeps the expired ones.
    await auth.loginOptions(origin)
    expect(auth.challenges.has(challengeId)).toBe(true)
    expect(() => auth.takeChallenge(challengeId, 'login', origin)).not.toThrow()
  } finally {
    back()
  }
})

test('a lockout for wrong pairing codes lasts its ten minutes when the wall clock is set forward', () => {
  const auth = t.hub.auth as unknown as { noteWrongCode(peer: string): void; checkPairingLock(peer: string): void }
  for (let i = 0; i < 10; i++) auth.noteWrongCode('clock-peer')
  expect(() => auth.checkPairingLock('clock-peer')).toThrow(/Wait 10 minutes/)
  const back = wallClockForward(11 * 60_000)
  try {
    expect(() => auth.checkPairingLock('clock-peer')).toThrow(/Wait 10 minutes/)
  } finally {
    back()
  }
})

test('a backup, a restore and an export say how long they took when the wall clock is set back', async () => {
  const made = path.join(work, 'backup')
  let back = wallClockBackOnceRead(5000)
  const backedUp = await backup(t.paths, made, { files: false }).finally(back)
  expect(backedUp.seconds).toBeGreaterThanOrEqual(0)
  back = wallClockBackOnceRead(5000)
  const restored = await restore(hubPaths(path.join(work, 'restored')), made).finally(back)
  expect(restored.seconds).toBeGreaterThanOrEqual(0)
  back = wallClockBackOnceRead(5000)
  const exported = await exportHub(t.config, t.paths, path.join(work, 'export')).finally(back)
  expect(exported.seconds).toBeGreaterThanOrEqual(0)
})

test('the first fill of an index says how long it took when the wall clock is set back', async () => {
  for (const Kind of [MessageFiles, MessageUnits]) {
    // An index whose fill takes three steps.
    let steps = 0
    const index = Object.assign(Object.create(Kind.prototype) as object, { stopped: false, filled: true, fillStep: async () => ++steps > 2 }) as unknown as { fill(): Promise<void> }
    const back = wallClockBackOnceRead(5000)
    const lines = await logged(() => index.fill()).finally(back)
    expect(lines.find((line) => line.includes('indexed'))).toMatch(/ in \d+ s$/)
  }
})

test('a Talk connection that dropped frames says for how long when the wall clock is set back', async () => {
  const voice = t.hub.voice as unknown as { keepsUp(c: object, size: number): boolean }
  // A listener 20 s of audio behind, then caught up.
  const c = { userId: 'u', deviceId: 'd', guildId: 'g', channelId: 'c', ws: { bufferedAmount: 100_000 }, sentFrames: 10, sentBytes: 1000, dropping: null }
  vi.stubEnv('VOCORUM_DEBUG', '1')
  const back = wallClockBackOnceRead(5000)
  try {
    const lines = await logged(() => {
      expect(voice.keepsUp(c, 100)).toBe(false)
      c.ws.bufferedAmount = 0
      expect(voice.keepsUp(c, 100)).toBe(true)
    })
    expect(lines.find((line) => line.includes('resumed'))).toMatch(/over \d+ ms$/)
  } finally {
    back()
    vi.unstubAllEnvs()
  }
})

test('a link preview is read again only after its day, when the wall clock is set forward', async () => {
  const previews = t.hub.linkPreviews as unknown as { fetcher: unknown; page(link: string, signal: AbortSignal): Promise<unknown> }
  const was = previews.fetcher
  let fetched = 0
  previews.fetcher = async (url: string) => (fetched++, { type: 'text/html', body: Buffer.from('<title>Kept</title>'), url })
  try {
    await previews.page('https://example.invalid/clock', AbortSignal.timeout(5000))
    const back = wallClockForward(25 * 3600_000)
    await previews.page('https://example.invalid/clock', AbortSignal.timeout(5000)).finally(back)
    expect(fetched).toBe(1)
  } finally {
    previews.fetcher = was
  }
})

test('who a tailnet address is stays known its minute when the wall clock is set forward', async () => {
  // Only what the look needs: the tailnet logins allowed, and its cache.
  const listener = Object.assign(Object.create(PrivateListener.prototype) as object, { config: {}, hooks: { tailscaleLogins: () => new Set([LOGIN]) }, whoisCache: new Map(), unknownLogins: new WeakMap() }) as unknown as {
    checkPeer(req: object): Promise<string | null | false>
    whoisCache: Map<string, { login: string | null; at: number }>
  }
  const ip = '100.64.0.9'
  const req = () => ({ socket: { remoteAddress: ip } })
  // As if tailscale had said who it is.
  listener.whoisCache.set(ip, { login: LOGIN, at: performance.now() })
  const back = wallClockForward(61_000)
  try {
    expect(await listener.checkPeer(req())).toBe(LOGIN)
  } finally {
    back()
  }
})

test.skipIf(process.platform === 'win32')('a tailnet address Tailscale does not know is asked about again after seconds, not after its minute', async () => {
  const bin = path.join(work, 'tailscale-bin'), says = path.join(bin, 'says')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(path.join(bin, 'tailscale'), `#!/bin/sh\nif [ -f '${says}' ]; then cat '${says}'; else echo 'peer not found' >&2; exit 1; fi\n`, { mode: 0o755 })
  const { PATH } = process.env, now = performance.now.bind(performance)
  process.env['PATH'] = `${bin}:${PATH}`
  try {
    const listener = Object.assign(Object.create(PrivateListener.prototype) as object, { config: {}, hooks: { tailscaleLogins: () => new Set([LOGIN]) }, whoisCache: new Map(), whoisAsked: new Map(), unknownLogins: new WeakMap() }) as unknown as { checkPeer(req: object): Promise<string | null | false> }
    const peer = () => listener.checkPeer({ socket: { remoteAddress: '100.64.0.10' } })
    expect(await peer()).toBe(false)
    fs.writeFileSync(says, JSON.stringify({ UserProfile: { LoginName: LOGIN } }))
    performance.now = () => now() + 6_000
    expect(await peer()).toBe(LOGIN)
  } finally {
    performance.now = now
    process.env['PATH'] = PATH
  }
})

test.skipIf(process.platform === 'win32')('a program of Tailscale that takes itself for the window app is told that it is the command', async () => {
  // As the one inside the Mac app does when a service started it. The hub keeps where it found the program: the folder of the test before.
  const bin = path.join(work, 'tailscale-bin'), said = vi.spyOn(console, 'warn').mockImplementation(() => {})
  fs.mkdirSync(bin, { recursive: true })
  const program = (ask: string) => fs.writeFileSync(path.join(bin, 'tailscale'), `#!/bin/sh\n${ask} || { echo 'The Tailscale GUI failed to start'; exit 0; }\necho '${JSON.stringify({ UserProfile: { LoginName: LOGIN } })}'\n`, { mode: 0o755 })
  const { PATH } = process.env
  process.env['PATH'] = `${bin}:${PATH}`
  try {
    const listener = Object.assign(Object.create(PrivateListener.prototype) as object, { config: {}, hooks: { tailscaleLogins: () => new Set([LOGIN]) }, whoisCache: new Map(), whoisAsked: new Map(), unknownLogins: new WeakMap() }) as unknown as { checkPeer(req: object): Promise<string | null | false> }
    const peer = () => listener.checkPeer({ socket: { remoteAddress: '100.64.0.9' } })
    program('false')
    for (let i = 0; i < 2; i++) await expect(peer()).rejects.toThrow('Tailscale did not say whose device this is')
    // Why, once: whoever helps finds it in the log.
    expect(said.mock.calls.map(([line]) => String(line))).toEqual([expect.stringMatching(/^\[listener\] Tailscale does not say whose device this is: .*The Tail/)])
    program('[ "$TAILSCALE_BE_CLI" = 1 ]')
    expect(await peer()).toBe(LOGIN)
  } finally {
    process.env['PATH'] = PATH
    said.mockRestore()
  }
})

test('the origins of services are looked for at most every five minutes when the wall clock is set forward', async () => {
  const services = t.hub.sessions.services as unknown as { originsAt: number; loadOrigins(): Promise<void> }
  await services.loadOrigins()
  const at = services.originsAt
  const back = wallClockForward(6 * 60_000)
  await services.loadOrigins().finally(back)
  expect(services.originsAt).toBe(at)
})

test('a new version tried on a copy keeps its whole time to answer when the wall clock is set forward', async () => {
  const kept = path.join(t.paths.root, 'backups', 'pre-update-clock')
  await backup(t.paths, kept, { files: false })
  // One that answers after a second and a half (and opened the data without the copy first, so it
  // is refused for that: what this case reads is that the wait saw it answer).
  const slow = path.join(work, 'slow')
  const started = path.join(work, 'slow-started')
  fs.mkdirSync(path.join(slow, 'dist'), { recursive: true })
  fs.writeFileSync(
    path.join(slow, 'dist/hub.mjs'),
    `import fs from 'node:fs'\nimport http from 'node:http'\nfs.writeFileSync(${JSON.stringify(started)}, '')\nconst { port } = JSON.parse(fs.readFileSync(process.env.VOCORUM_DIR + '/config.json', 'utf8'))\nsetTimeout(() => http.createServer((_req, res) => res.end('{}')).listen(port, '127.0.0.1'), 1500)\n`,
  )
  const trying = rehearse(t.paths, slow, kept, 4)
  trying.catch(() => {})
  await waitFor(() => fs.existsSync(started))
  const back = wallClockForward(60_000)
  await expect(trying.finally(back)).rejects.toThrow(/without first copying the databases/)
}, 30_000)

test('the updater is started once a minute at most, and followed its whole minute, when the wall clock is set forward', async () => {
  const updates = t.hub.updates as unknown as { begin(): Promise<void>; following: NodeJS.Timeout | null }
  await updates.begin()
  expect(detach).toHaveBeenCalledTimes(1)
  const back = wallClockForward(61_000)
  try {
    await updates.begin()
    expect(detach).toHaveBeenCalledTimes(1)
    // It looks for the run every second, and lets go of it only after a minute without one.
    await sleep(1500)
    expect(updates.following).not.toBeNull()
  } finally {
    back()
    if (updates.following) clearTimeout(updates.following)
    updates.following = null
  }
})
