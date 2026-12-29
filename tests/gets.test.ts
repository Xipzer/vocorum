// What a person gets from the hub, as `vocorum doctor` and Settings, Setup and health say it (src/gets.ts).
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { ChannelType } from 'discord-api-types/v10'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { hubPaths, initHub, loadConfig, type HubPaths } from '../src/config.ts'
import { printChecks, type Check } from '../src/doctor.ts'
import { ago, backupCheck, cure, filesCheck, live, liveChecks, restartCheck, startsWithComputer, type Live, type Phone } from '../src/gets.ts'
import type { Hub } from '../src/hub.ts'
import { choose, writeState } from '../src/night-copy.ts'
import { healthRows, type Health } from '../src/setup-health.ts'
import { memberDevice, pairedDevice, startTestHub } from './helpers.ts'

const MINUTE = 60_000, DAY = 86_400_000, now = Date.now()
const facts = (more: Partial<Live> = {}): Live => ({ answered: 0, unanswered: [], plain: [], agent: null, phones: [], ...more })
const said = (more: Partial<Live>) => liveChecks(facts(more), now).map((c) => [c.id, c.status, c.detail, c.said?.cure ?? null])
const phone = (more: Partial<Phone>): Partial<Live> => ({ phones: [{ id: 'p1', name: 'Sam’s phone', on: true, handheld: true, ...more }] })

// Its service is macOS's own (keep-awake.browser.test.ts).
const kept: boolean[] = []
let can = true
vi.mock('../src/keep-awake.ts', () => ({ awake: async () => ({ can, on: kept.at(-1) ?? false }), keepAwake: async (_: unknown, on: boolean) => { kept.push(on) } }))

test('servers, agents and phones: each a line of what was measured, with the press that cures it', () => {
  expect(said({})).toEqual([])
  expect(said({ ends: { at: '2027-01-12T10:00:00Z', account: 'sam@example.com' } })).toEqual([['tailscale-ends', 'warn', 'Sign in again as sam@example.com by 12 January, or your devices lose this hub.', 'Sign in to Tailscale']])
  expect(said({ answered: 3 })).toEqual([['answers', 'ok', 'An agent answers in all 3 servers.', null]])
  expect(said({ answered: 1, unanswered: ['Garden', 'Club'] })).toEqual([['answers', 'warn', 'No agent answers in Garden and Club.', null]])
  // The hub's own agent gets ours without anybody: that is no line.
  for (const state of ['waiting', 'working'] as const) expect(said({ plain: ['desk'], agent: { machine: 'desk', state } })).toEqual([])
  const rests = (more: Partial<NonNullable<Live['rests']>>) => said({ rests: { kind: 'Mac', can: true, on: false, ...more } })
  expect(rests({})).toEqual([['awake', 'warn', 'Vocorum is away while it sleeps. It can stay awake while plugged in, lid open.', 'Turn on']])
  expect(rests({ on: true })).toEqual([['awake', 'ok', 'It stays awake while plugged in, lid open.', 'Turn off']])
  expect(rests({ kind: 'computer', can: false })).toEqual([['awake', 'warn', 'Vocorum is away while it sleeps. Its power settings can keep it awake.', null]])
  // Its press names what it wants, also when it comes twice.
  expect(liveChecks(facts({ rests: { kind: 'Mac', can: true, on: true } }), now)[0]!.said).toMatchObject({ cure: 'Turn off', of: 'awake off' })
  expect(said({ plain: ['laptop'] })).toEqual([['plain laptop', 'warn', 'Its Kimaki is not Vocorum’s, so Queue and Send are missing.', null]])
  expect(said({ agent: { machine: 'desk', state: 'failed' } })).toEqual([['agent', 'warn', 'Its new version did not run, so it has the one before.', 'Try again']])

  expect(said(phone({ on: false }))).toEqual([['alerts p1', 'warn', 'It gets none. Open Vocorum there and turn them on.', null]])
  expect(said(phone({}))).toEqual([['alerts p1', 'warn', 'None was sent yet. Try one.', 'Send a test']])
  expect(said(phone({ sentAt: now - 5 * MINUTE }))).toEqual([['alerts p1', 'ok', 'The last one was sent 5 minutes ago.', null]])
  expect(said(phone({ sentAt: now, arrivedAt: now - 90 * MINUTE }))).toEqual([['alerts p1', 'ok', 'The last one arrived 1 hour ago.', null]])
  expect(said(phone({ sentAt: now, arrivedAt: now - 9 * DAY }))).toEqual([['alerts p1', 'warn', 'None has arrived for 9 days.', 'Send a test']])
  expect(said(phone({ sentAt: now - 9 * DAY, arrivedAt: now - 9 * DAY }))).toEqual([['alerts p1', 'ok', 'The last one arrived 9 days ago.', null]])
  expect(said(phone({ arrivedAt: now - DAY, failedAt: now }))).toEqual([['alerts p1', 'fail', 'The last one did not get through.', 'Send a test']])
  // Read in the open app since: the way to the sleeping one is as it was.
  expect(said(phone({ sentAt: now - DAY, failedAt: now - 60 * MINUTE, arrivedAt: now })).map((r) => r[1])).toEqual(['fail'])
  expect([0, 1, 59, 60, 47 * 60, 48 * 60].map((m) => ago(now - m * MINUTE, now))).toEqual(['just now', '1 minute ago', '59 minutes ago', '1 hour ago', '47 hours ago', '2 days ago'])
})

test('a computer goes by the name the app gives it, however its own is written', () => {
  expect(liveChecks(facts({ plain: ['Old-Runner'], names: { 'old-runner': 'Attic' } }), now)[0]!.said?.title).toBe('Agent on Attic')
})

test('the app shows the same sentence as the terminal, with its button', () => {
  const checks = liveChecks(facts({ ...phone({}), plain: ['laptop'] }), now)
  expect(healthRows(checks)).toEqual([
    { id: 'plain laptop', group: 'machines', state: 'todo', title: 'Agent on Laptop', line: checks[0]!.detail, ignorable: true },
    { id: 'alerts p1', group: 'hub', state: 'todo', title: 'Alerts on Sam’s phone', line: checks[1]!.detail, run: { id: 'cure', label: 'Send a test' } },
  ])
})

test('in a terminal what is fine is one line, until all of it is asked for', () => {
  const lines: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line) })
  const checks: Check[] = [{ id: 'node', status: 'ok', detail: 'Node 24' }, { id: 'disk', status: 'ok', detail: 'enough' }]
  const print = (list: Check[], all?: boolean) => { lines.length = 0; printChecks(list, all); return lines.join('\n') }
  try {
    expect(print(checks)).toBe('All good. 2 things checked: vocorum doctor --all shows them.')
    expect(print(checks, true)).toMatch(/Node 24[^]*enough\n\nAll good\.$/)
    const bad = print([...checks, { id: 'build', status: 'fail', detail: 'missing', fix: 'build it' }])
    expect(bad).toMatch(/missing\n.*build it\n\n1 problem to fix\. 2 others fine: vocorum doctor --all shows them\.$/)
    expect(bad).not.toContain('Node 24')
  } finally { log.mockRestore() }
})

describe('on a hub’s folder', () => {
  let home: string, paths: HubPaths, bin: string
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'gets-'))
    paths = hubPaths(path.join(home, 'hub'))
    initHub(paths)
    bin = path.join(home, 'bin')
    fs.mkdirSync(bin)
    vi.stubEnv('HOME', home)
    vi.stubEnv('PATH', `${bin}:${process.env['PATH']}`)
  })
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }) })
  const state = (more: object) => writeState(paths, more)
  const backup = (at = now) => { const { status, detail, said } = backupCheck(paths, at); return [status, detail, said?.open?.label ?? null] }

  test('the backup: the last one that is there, or why there is none', () => {
    expect(backup()).toEqual(['ok', 'The first one is made tonight.', null])
    expect(backup(now + 3 * DAY)).toEqual(['fail', 'There is none yet.', 'Backup'])
    state({ here: { at: now - 5 * 60 * MINUTE } })
    expect(backup()).toEqual(['ok', 'The last one was 5 hours ago.', null])
    expect(backup(now + 4 * DAY)).toEqual(['fail', 'The last one was 4 days ago.', 'Backup'])
    state({ here: { at: now - DAY, why: 'full' } })
    expect(backup()).toEqual(['fail', expect.stringMatching(/^The last one was 24 hours ago\. The disk .* is full/), 'Backup'])
    choose(paths, 'off')
    expect(backup()).toEqual(['warn', 'It is off. A broken disk would take everything.', 'Turn on'])
  })

  test.skipIf(process.platform !== 'linux')('the agent fetches what a person sends it with the certificate it was given, not with the hub’s own trust', async () => {
    const at = (name: string) => path.join(home, name)
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', at('key'), '-out', at('ca.crt')], { stdio: 'ignore' })
    const server = https.createServer({ key: fs.readFileSync(at('key')), cert: fs.readFileSync(at('ca.crt')) }, (_, res) => res.end('x'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const config = { ...loadConfig(paths)!, publicUrl: `https://localhost:${(server.address() as { port: number }).port}` }, env = path.join(paths.root, 'desk.env')
    const check = async () => (await filesCheck(config, paths))?.status ?? null
    // This process trusts it, which says nothing of the agent.
    vi.stubEnv('NODE_EXTRA_CA_CERTS', at('ca.crt'))
    try {
      expect(await check()).toBeNull()
      const line = `# kimaki: ${process.execPath} /opt/kimaki/cli.js\n`
      fs.writeFileSync(env, line)
      expect(await filesCheck(config, paths)).toMatchObject({ status: 'fail', detail: 'It cannot open the files and voice notes you send it.', said: { cure: 'Repair' }, fix: expect.stringMatching(/CERT|SIGNED/) })
      fs.writeFileSync(env, `NODE_EXTRA_CA_CERTS=${at('ca.crt')}\n${line}`)
      expect(await check()).toBe('ok')
      fs.writeFileSync(env, line)
      const { agentServiceName, systemdFile } = await import('../src/platform.ts')
      const unit = systemdFile(agentServiceName(paths))
      fs.mkdirSync(path.dirname(unit), { recursive: true })
      fs.writeFileSync(unit, `[Service]\nEnvironmentFile=${env}\nEnvironment=NODE_EXTRA_CA_CERTS=${at('ca.crt')}\n`)
      expect(await check()).toBe('ok')
      expect(await filesCheck({ ...config, publicUrl: null }, paths)).toBeNull()
    } finally { server.closeAllConnections(); server.close() }
  })

  test.skipIf(process.platform !== 'linux')('after a restart: the hub, its agent and the login that starts them', async () => {
    const units: Record<string, string> = {}
    const system = (linger: boolean) => {
      fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\ncase "$*" in\n${Object.entries(units).map(([unit, how]) => `*"is-enabled ${unit}.service")  echo ${how}; [ ${how} = enabled ];;`).join('\n')}\n*is-enabled*) echo not-found; exit 4;;\n*) echo running;;\nesac\n`, { mode: 0o755 })
      fs.writeFileSync(path.join(bin, 'loginctl'), `#!/bin/sh\necho Linger=${linger ? 'yes' : 'no'}\n`, { mode: 0o755 })
    }
    const { serviceName } = await import('../src/platform.ts')
    const hub = serviceName(paths), agent = `kimaki-${hub}`
    const check = async () => { const { status, detail, said } = await restartCheck(paths, 'vocorum setup'); return [status, detail, said?.cure ?? said?.commands ?? null] }
    system(true)
    expect(await check()).toEqual(['warn', 'The hub does not come back by itself.', ['vocorum setup']])
    units[hub] = 'enabled'; system(true)
    expect(await check()).toEqual(['ok', 'All of it comes back by itself.', null])
    system(false)
    expect(await check()).toEqual(['warn', 'It comes back only once somebody logs in there.', 'Start by itself'])
    // The hub asks for that itself, once; whoever turns it off again keeps it off.
    const asked = path.join(home, 'asked'), login = path.join(bin, 'loginctl')
    fs.writeFileSync(login, `#!/bin/sh\ncase "$*" in *enable-linger*) echo x >> ${asked}; touch ${asked}.on;; esac\n[ -e ${asked}.on ] && echo Linger=yes || echo Linger=no\n`, { mode: 0o755 })
    await startsWithComputer(paths)
    expect(await check()).toEqual(['ok', 'All of it comes back by itself.', null])
    fs.rmSync(`${asked}.on`)
    await startsWithComputer(paths)
    expect(fs.readFileSync(asked, 'utf8')).toBe('x\n')
    expect(await check()).toEqual(['warn', 'It comes back only once somebody logs in there.', 'Start by itself'])

    // Where only an administrator may turn it on: tried, then it is said as it is, with nothing to press.
    system(false)
    await expect(cure({ options: { paths } } as Hub, 'comes-back')).rejects.toThrow('This computer does not allow that.')
    expect(await check()).toEqual(['ok', 'It comes back once somebody logs in there.', null])

    fs.writeFileSync(path.join(paths.root, 'desk.env'), '# kimaki: /usr/bin/node /opt/kimaki/cli.js\n')
    units[agent] = 'disabled'; system(true)
    expect(await check()).toEqual(['warn', 'The agent does not come back by itself.', 'Start by itself'])
    units[agent] = 'enabled'; system(true)
    expect(await check()).toEqual(['ok', 'All of it comes back by itself.', null])
    delete units[agent]; system(true)
    expect(await check()).toEqual(['warn', 'The agent does not come back by itself.', ['vocorum kimaki connect']])
    // No service manager: the line it gives is the one that makes it green, and the hub starts its agent.
    fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const cron = (text: string) => fs.writeFileSync(path.join(bin, 'crontab'), `#!/bin/sh\ncat <<'E'\n${text}\nE\n`, { mode: 0o755 }), { rebootLine } = await import('../src/setup.ts')
    cron('@reboot /usr/bin/something-else\n# @reboot vocorum restart')
    expect(await check()).toEqual(['warn', 'The hub does not come back by itself.', ['vocorum setup']])
    cron(rebootLine(hubPaths(path.join(home, 'another')), '/opt/vocorum').replace(/^.*?@/, '@'))
    expect((await check())[0]).toBe('warn')
    cron(rebootLine(paths, '/opt/vocorum').replace(/^.*?@/, '@'))
    expect(await check()).toEqual(['ok', 'All of it comes back by itself.', null])
    units[agent] = 'enabled'; system(true)
    // The names this test looks for are the ones the shell above matched.
    expect(execFileSync(path.join(bin, 'systemctl'), ['--user', 'is-enabled', `${agent}.service`], { encoding: 'utf8' }).trim()).toBe('enabled')
  })
})

describe('in a running hub', () => {
  let t: Awaited<ReturnType<typeof startTestHub>>
  beforeAll(async () => {
    t = await startTestHub({ extensions: [] })
    initHub(t.paths, { port: t.hub.port })
  })
  afterAll(async () => { await t?.cleanup() })

  test('a phone is known by its browser, says that an alert came, and the owner alone sees and tries it', async () => {
    const owner = await pairedDevice(t.hub, 'Sam’s phone')
    const phones = async () => (await live(t.hub)).phones
    await owner.json('/client/state')
    expect(await phones()).toEqual([])
    await owner.fetch('/client/state', { headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)' } })
    await vi.waitFor(async () => expect(await phones()).toMatchObject([{ name: 'Sam’s phone', on: false }]))
    const [{ id }] = (await phones()) as [Phone]
    const row = async () => ((await owner.json('/client/setup/health')) as Health).rows.find((r) => r.id === `alerts ${id}`)
      // On that phone itself the press is there.
    expect(await row()).toMatchObject({ state: 'todo', line: 'It gets none.', open: { section: 'notifications', label: 'Turn on' } })

    const earlier = Date.now() - 3 * 60 * MINUTE
    expect((await owner.fetch('/client/push/arrived', { method: 'POST', json: { at: earlier } })).status).toBe(204)
    await vi.waitFor(async () => expect((await phones())[0]!.arrivedAt).toBe(earlier))
    const here = await t.hub.store.createDevice('This computer', t.hub.options.config.ownerUserId, 'web', true)
    await t.hub.store.proveAlert(here.id, 'handheld')
    expect((await phones()).map((d) => d.id)).toEqual([id])
    // Our own app there: it has no such way until it asks for one, so nothing is asked of him.
    await t.hub.store.setDeviceApp(id, { version: '1.0.0', build: null, platform: 'ios' })
    expect(await phones()).toEqual([])
    const asks = vi.spyOn(t.hub.store, 'pushSubscriptions').mockResolvedValue([{ deviceId: id } as never])
    expect(await phones()).toMatchObject([{ id, on: true }])
    asks.mockRestore()
    await t.hub.store.setDeviceApp(id, { version: '1.0.0', build: null, platform: null })
    expect((await owner.fetch('/client/push/arrived', { method: 'POST', json: {} })).status).toBe(204)
    await vi.waitFor(async () => expect((await phones())[0]!.arrivedAt).toBeGreaterThan(earlier))

    const { device } = await memberDevice(t.hub, 'robin')
    expect((await device.fetch('/client/setup/health/cure', { method: 'POST', json: { id: `alerts ${id}` } })).status).toBe(403)
    expect((await owner.fetch('/client/setup/health/cure', { method: 'POST', json: { id: 'alerts nobody' } })).status).toBe(404)
    // Nothing reaches it, and that is said.
    expect((await owner.fetch('/client/setup/health/cure', { method: 'POST', json: { id: `alerts ${id}` } })).status).toBe(502)
    await t.hub.store.revokeDevice(id)
    expect(await phones()).toEqual([])
  }, 60_000)

  test('the hub’s computer is kept awake by a press, and is still so when the press comes twice', async () => {
    for (const id of ['awake', 'awake', 'awake off', 'awake off', 'awake']) await cure(t.hub, id)
    expect(kept).toEqual([true, true, false, false, true])
    // Kept awake it sleeps no more: the line that turns it off stays.
    expect(t.hub.sleep.says().sleeps).toBe(false)
    expect((await live(t.hub)).rests).toMatchObject({ on: true })
  })

  test('where no press keeps it awake, the line goes once it no longer sleeps', async () => {
    const held = vi.spyOn(t.hub.sleep, 'says').mockReturnValue({ kind: 'computer', sleeps: true }), slept = vi.spyOn(t.hub.sleep, 'sleptIn').mockReturnValue(true)
    can = false
    kept.length = 0
    try {
      expect((await live(t.hub)).rests).toMatchObject({ can: false })
      slept.mockReturnValue(false)
      expect((await live(t.hub)).rests).toBeUndefined()
    } finally { can = true; held.mockRestore(); slept.mockRestore() }
  })

  test('an alert that comes through right after one that did not takes its line away', async () => {
    const at = Date.now(), { store } = t.hub
    const word = async () => {
      const { sentAt = 0, failedAt = 0 } = (await store.alertProofs()).get('phone-two') ?? {}
      return failedAt > sentAt ? 'failed' : 'sent'
    }
    const seen: string[] = []
    for (const [what, later] of [['sent_at', 0], ['failed_at', 1000], ['sent_at', 2000], ['failed_at', 3000]] as const) {
      await store.proveAlert('phone-two', what, at + later)
      seen.push(await word())
    }
    expect(seen).toEqual(['sent', 'failed', 'sent', 'failed'])
  })

  test('a server that agents were in and no computer answers in is named; one of people alone is not', async () => {
    const owner = await pairedDevice(t.hub, 'desk')
    const make = async (name: string, category: string) => {
      const { id } = (await owner.json('/client/guilds', { method: 'POST', json: { name } })) as { id: string }
      await t.hub.twin.simulateChannelCreate({ name: category, guildId: id, type: ChannelType.GuildCategory })
    }
    await make('Family', 'Pictures')
    expect((await live(t.hub)).unanswered).toEqual([])
    await make('Club', 'Kimaki desk')
    const after = await live(t.hub)
    expect(after.unanswered).toEqual(['Club'])
  })
})
