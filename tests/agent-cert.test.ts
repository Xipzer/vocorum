// The agents on the hub's computer trust the certificate the hub makes for the person's devices, also where the devices
// came after the agent. Made-up agents, a stand-in systemctl and a hub in a folder of its own: nothing here touches this
// computer's services.

import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { AgentCertificates, mendAgentTrust } from '../src/agent-cert.ts'
import { envLine, mendedEnv, trusting } from '../src/config.ts'
import { thisProcess } from '../src/folder-owner.ts'
import { kimakiSetup, runBy } from '../src/kimaki-setup.ts'
import { agentLauncher, agentPath, readEnv, runningPid, startAgent, systemdFile, withMore, withNode } from '../src/platform.ts'
import { startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
const saved = { PATH: process.env['PATH'], HOME: process.env['HOME'] }
const linux = process.platform === 'linux'
const at = (...name: string[]) => path.join(t.paths.root, ...name)
const ca = () => at('ca', 'ca.crt')
const lines = (file: string) => (fs.existsSync(at(file)) ? fs.readFileSync(at(file), 'utf8').trim().split('\n') : [])
const pid = () => runningPid(at('kimaki.pid'))
const trusts = (machine = 'desk') => readEnv(at(`${machine}.env`))['NODE_EXTRA_CA_CERTS']
const config = () => t.hub.options.config
const setup = () => kimakiSetup(config(), t.paths, { machine: 'desk', guilds: [], kimaki: at('bin', 'kimaki'), service: true, extraArgs: [] })
const devices = (on: boolean) => { config().privateListener = on ? { address: '127.0.0.1', port: 0, httpPort: null, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] } : null }
const certificate = (text: string) => { fs.mkdirSync(at('ca'), { recursive: true }); fs.writeFileSync(ca(), text) }

// systemctl notes what it is asked; `state` is what it says of a service, null where there is none on this computer.
const systemctl = (state: string | null) => fs.writeFileSync(at('bin', 'systemctl'), `#!/bin/sh
${state === null ? 'exit 1' : `echo "$*" >> "${at('asked')}"
case "$*" in *is-active*) echo ${state}; [ ${state} = active ] || exit 3 ;; esac`}
`, { mode: 0o755 })
const restarts = () => lines('asked').filter((line) => / restart /.test(line))

/** A start of the hub, and its looks after that. */
async function hubStarts(looks = 2) {
  const agents = new AgentCertificates(t.hub, 3_600_000)
  await agents.start()
  const watched = agents.waiting
  for (let i = 0; i < looks; i++) await agents.tick()
  const after = agents.waiting
  agents.close()
  return { watched, after }
}

beforeAll(async () => {
  t = await startTestHub()
  // Until then the hub takes nobody for idle, and starts none again.
  await waitFor(() => t.hub.sessions.warmed)
  fs.mkdirSync(at('bin'))
  // It notes with what it was started.
  fs.writeFileSync(at('bin', 'kimaki'), `#!/bin/sh\necho "$$ $NODE_EXTRA_CA_CERTS" >> "${at('ran')}"\nexec sleep 600\n`, { mode: 0o755 })
  systemctl(null)
  Object.assign(process.env, { PATH: `${at('bin')}${path.delimiter}${saved.PATH}`, HOME: t.paths.root })
  delete process.env['NODE_EXTRA_CA_CERTS']
}, 60_000)
const end = async (file: string) => {
  const running = runningPid(at(file))
  if (running) process.kill(running)
  await waitFor(() => runningPid(at(file)) === null)
}
beforeEach(async () => {
  await end('kimaki.pid')
  for (const file of fs.readdirSync(t.paths.root).filter((name) => /\.env$|^(kimaki|admin-kimaki)\.|^agent-cert|^ran$|^asked$|^\.config$|^Library$|^loaded$/.test(name))) fs.rmSync(at(file), { recursive: true })
  for (const bot of (await t.hub.store.listBots()).filter((b) => !b.revokedAt)) await t.hub.store.revokeBot(bot.machine)
  systemctl(null)
  devices(false)
  certificate('one')
})
afterAll(async () => {
  await end('kimaki.pid')
  Object.assign(process.env, saved)
  await t?.cleanup()
})

test.skipIf(!linux)('agent first, devices later: it gets the certificate and is started again once, when it has nothing to do', async () => {
  await setup()
  const first = pid()
  expect(trusts()).toBeUndefined()
  expect(await hubStarts()).toEqual({ watched: false, after: false })
  expect([trusts(), pid()]).toEqual([undefined, first])

  devices(true)
  const list = vi.spyOn(t.hub.sessions, 'list')
  try {
    for (const session of [{ state: 'busy' }, { state: 'waiting' }, { state: 'done', activity: { workers: true } }]) {
      list.mockReturnValue([{ machine: 'Desk', ...session }] as never)
      expect(await hubStarts()).toEqual({ watched: true, after: true })
      expect([trusts(), pid()]).toEqual([ca(), first])
    }
    list.mockReturnValue([{ machine: 'laptop', state: 'busy' }] as never)
    expect(await hubStarts()).toEqual({ watched: true, after: false })
  } finally { list.mockRestore() }
  const second = pid()
  expect(second).not.toBeNull()
  expect(second).not.toBe(first)
  await expect.poll(() => lines('ran')).toEqual([`${first} `, `${second} ${ca()}`])

  for (let i = 0; i < 2; i++) expect(await hubStarts()).toEqual({ watched: false, after: false })
  expect(pid()).toBe(second)

  // The hub made another one, for a new name: the file has its old name, and who runs still trusts the old one.
  certificate('two')
  expect(await hubStarts()).toEqual({ watched: true, after: false })
  expect(pid()).not.toBe(second)
  const third = pid()
  await hubStarts()
  expect(pid()).toBe(third)
})

test.skipIf(!linux)('an agent that is back on the hub is started again within seconds, and one that says it works is not', async () => {
  systemctl(null)
  devices(false)
  await setup()
  await expect.poll(pid).not.toBeNull()
  devices(true)
  const back = vi.spyOn(t.hub.queues, 'connected').mockReturnValue(false), list = vi.spyOn(t.hub.sessions, 'list').mockReturnValue([{ machine: 'desk', state: 'busy' }] as never)
  const told = vi.spyOn(t.hub.sessions.activity, 'get').mockReturnValue(undefined)
  certificate('three')
  const agents = new AgentCertificates(t.hub, 3_600_000, 50), before = pid()
  try {
    await agents.start()
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect([pid(), agents.waiting]).toEqual([before, true])
    back.mockReturnValue(true)
    await new Promise((resolve) => setTimeout(resolve, 600))
    // It said hello and nothing of its work, and nothing is known of its chats: after a crash that is all there is.
    list.mockReturnValue([])
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect([pid(), agents.waiting]).toEqual([before, true])
    told.mockReturnValue({} as never)
    t.hub.sessions.warmed = false
    await new Promise((resolve) => setTimeout(resolve, 600))
    // The look of every minute knows no more.
    await agents.tick()
    expect([pid(), agents.waiting]).toEqual([before, true])
    list.mockReturnValue([{ machine: 'desk', state: 'busy' }] as never)
    t.hub.sessions.warmed = true
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect([pid(), agents.waiting]).toEqual([before, true])
    agents.close()
    list.mockReturnValue([])
    const next = new AgentCertificates(t.hub, 3_600_000, 50)
    try {
      await next.start()
      await expect.poll(() => next.waiting, { timeout: 15_000 }).toBe(false)
      expect(pid()).not.toBe(before)
    } finally { next.close() }
  } finally {
    agents.close()
    back.mockRestore()
    told.mockRestore()
    list.mockRestore()
  }
})

test.skipIf(!linux)('devices first: the agent has it from its first start, and is not started again', async () => {
  devices(true)
  const { command } = await setup()
  const first = pid()
  await expect.poll(() => lines('ran')).toEqual([`${first} ${ca()}`])
  // Typed by hand it comes from the same file.
  expect(command).toContain(at('desk.env'))
  expect(command).not.toContain('NODE_EXTRA_CA_CERTS')
  expect(await hubStarts()).toEqual({ watched: false, after: false })
  expect(pid()).toBe(first)
})

test.skipIf(!linux)('one that is stopped gets it for its next start, and stays stopped', async () => {
  await setup()
  await end('kimaki.pid')
  devices(true)
  expect(await hubStarts()).toEqual({ watched: false, after: false })
  expect([trusts(), pid()]).toEqual([ca(), null])
  await setup()
  const first = pid()
  await expect.poll(() => lines('ran').at(-1)).toBe(`${first} ${ca()}`)
  await hubStarts()
  expect(pid()).toBe(first)
})

test.skipIf(!linux)('as a service: started again by its service manager, once; one set up with the certificate not at all', async () => {
  systemctl('active')
  await setup()
  devices(true)
  expect(await hubStarts()).toEqual({ watched: true, after: false })
  const name = path.basename(fs.readdirSync(at('.config/systemd/user')).find((file) => file.endsWith('.service'))!, '.service')
  expect(restarts()).toEqual([`--user restart ${name}`])
  await hubStarts()
  expect(restarts()).toHaveLength(1)

  // As an earlier version set it up, after the devices: in its service, not in its file.
  const unit = systemdFile(name), env = fs.readFileSync(at('desk.env'), 'utf8')
  const earlier = () => {
    fs.rmSync(at('agent-cert.json'))
    fs.rmSync(at('asked'))
    fs.writeFileSync(at('desk.env'), env.replace(/^NODE_EXTRA_CA_CERTS=.*\n/m, ''))
    fs.writeFileSync(unit, fs.readFileSync(unit, 'utf8').replace(/^(Environment=NODE_EXTRA_CA_CERTS=.*\n)?ExecStart/m, `Environment=NODE_EXTRA_CA_CERTS=${ca()}\nExecStart`))
  }
  const old = new Date(Date.now() - 60_000)
  earlier()
  fs.utimesSync(ca(), old, old)
  expect(await hubStarts()).toEqual({ watched: false, after: false })
  expect([trusts(), restarts()]).toEqual([ca(), []])
  // The certificate is a newer one than its service.
  earlier()
  fs.utimesSync(unit, old, old)
  fs.utimesSync(ca(), new Date(), new Date())
  expect(await hubStarts()).toEqual({ watched: true, after: false })
  expect(restarts()).toHaveLength(1)
})

test.skipIf(!linux)('a service manager that says nothing is asked again; a service that is off is left off', async () => {
  systemctl('active')
  await setup()
  devices(true)
  systemctl('')
  expect(await hubStarts()).toEqual({ watched: true, after: true })
  systemctl('inactive')
  expect(await hubStarts()).toEqual({ watched: false, after: false })
  expect(restarts()).toEqual([])
})

// A stand-in launchctl: an agent is loaded from bootstrap to bootout, and runs all that time.
test.skipIf(!linux)('on a Mac: agent first, devices later, then a new certificate', async () => {
  const system = Object.getOwnPropertyDescriptor(process, 'platform')!
  fs.writeFileSync(at('bin', 'plutil'), '#!/bin/sh\n', { mode: 0o755 })
  fs.writeFileSync(at('bin', 'launchctl'), `#!/bin/sh
case "$1" in
  print) [ -f "${at('loaded')}" ] || exit 113; echo "	state = running" ;;
  bootstrap) echo "$1" >> "${at('asked')}"; touch "${at('loaded')}" ;;
  bootout) echo "$1" >> "${at('asked')}"; rm -f "${at('loaded')}" ;;
esac
`, { mode: 0o755 })
  Object.defineProperty(process, 'platform', { ...system, value: 'darwin' })
  try {
    await setup()
    expect(lines('asked')).toEqual(['bootstrap'])
    devices(true)
    expect(await hubStarts()).toEqual({ watched: true, after: false })
    expect([trusts(), lines('asked')]).toEqual([ca(), ['bootstrap', 'bootout', 'bootstrap']])
    expect(await hubStarts()).toEqual({ watched: false, after: false })
    // Set up by an earlier version, which had it in the plist alone.
    const dir = at('Library/LaunchAgents'), plist = path.join(dir, fs.readdirSync(dir)[0]!)
    fs.writeFileSync(plist, fs.readFileSync(plist, 'utf8').replace('<key>PATH</key>', `<key>NODE_EXTRA_CA_CERTS</key><string>${ca()}</string><key>PATH</key>`))
    fs.rmSync(at('agent-cert.json'))
    const old = new Date(Date.now() - 60_000)
    fs.utimesSync(ca(), old, old)
    expect(await hubStarts()).toEqual({ watched: false, after: false })
    certificate('two')
    expect(await hubStarts()).toEqual({ watched: true, after: false })
    expect(lines('asked')).toHaveLength(5)
    fs.writeFileSync(plist, fs.readFileSync(plist, 'utf8').replace(ca(), at('his.pem')))
    fs.writeFileSync(at('desk.env'), fs.readFileSync(at('desk.env'), 'utf8').replace(/^NODE_EXTRA_CA_CERTS=.*\n/m, ''))
    expect(await hubStarts()).toEqual({ watched: false, after: false })
    expect(trusts()).toBeUndefined()
    // It has no Node.js: loaded again, as launchd keeps what it once read.
    const before = fs.readFileSync(plist, 'utf8').replace(/(<key>PATH<\/key><string>)[^<]*/, '$1/usr/games')
    fs.writeFileSync(plist, before)
    expect(await hubStarts()).toEqual({ watched: true, after: false })
    expect(fs.readFileSync(plist, 'utf8')).toBe(before.replace('/usr/games', `/usr/games:${path.dirname(process.execPath)}`))
    expect(lines('asked').slice(5)).toEqual(['bootout', 'bootstrap'])
    // One that has ended, and that launchd holds as it was, is not started, but not forgotten either.
    fs.writeFileSync(plist, before)
    fs.writeFileSync(at('bin', 'launchctl'), fs.readFileSync(at('bin', 'launchctl'), 'utf8').replace('state = running', 'state = not running'))
    expect(await hubStarts()).toEqual({ watched: true, after: true })
    fs.rmSync(at('loaded'))
    expect(await hubStarts()).toEqual({ watched: false, after: false })
    expect(lines('asked')).toHaveLength(7)
  } finally {
    Object.defineProperty(process, 'platform', system)
    for (const name of ['launchctl', 'plutil']) fs.rmSync(at('bin', name))
  }
}, 20_000)

test.skipIf(!linux)('a hub that ended while it started an agent again starts it at its next start', async () => {
  await setup()
  devices(true)
  await hubStarts(0)
  const note = JSON.parse(fs.existsSync(at('agent-cert.json')) ? fs.readFileSync(at('agent-cert.json'), 'utf8') : '{}')
  fs.writeFileSync(at('agent-cert.json'), JSON.stringify({ ...note, starting: { desk: { pid: 0, started: null } } }))
  await end('kimaki.pid')
  expect(await hubStarts()).toEqual({ watched: true, after: false })
  expect(pid()).not.toBeNull()
  const running = pid()
  await hubStarts()
  expect(pid()).toBe(running)
})

test.skipIf(!linux)('the admin agent gets it too', async () => {
  const service = { name: 'admin-try', description: 'Admin', command: [at('bin', 'kimaki')], envFile: at('admin.env'), env: {}, cwd: t.paths.root, log: at('admin-kimaki.log'), pid: at('admin-kimaki.pid') }
  fs.writeFileSync(service.envFile, `KIMAKI_BOT_TOKEN=a:b\nKIMAKI_GATEWAY_PROXY_URL=ws://127.0.0.1:1\nKIMAKI_LOCK_PORT=29971\n`)
  await startAgent(service, t.paths.root, { service: false })
  const first = runningPid(service.pid)
  try {
    devices(true)
    await hubStarts()
    expect(runningPid(service.pid)).not.toBe(first)
    await expect.poll(() => lines('ran').at(-1)).toBe(`${runningPid(service.pid)} ${ca()}`)
  } finally { await end('admin-kimaki.pid') }
})

test.skipIf(!linux)('what the person wrote himself stays, in the file or in the service, and nothing is started for it', async () => {
  systemctl('active')
  await setup()
  const his = at('bundle.pem'), before = fs.readFileSync(at('desk.env'), 'utf8')
  fs.writeFileSync(at('desk.env'), `${before}NODE_EXTRA_CA_CERTS=${his}\n`)
  devices(true)
  expect(await hubStarts()).toEqual({ watched: false, after: false })
  await setup()
  expect(trusts()).toBe(his)
  // systemd lets the file win over the service, so ours would take the place of his.
  fs.writeFileSync(at('desk.env'), before)
  const unit = systemdFile(path.basename(fs.readdirSync(at('.config/systemd/user')).find((file) => file.endsWith('.service'))!, '.service'))
  fs.mkdirSync(`${unit}.d`, { recursive: true })
  fs.writeFileSync(path.join(`${unit}.d`, 'override.conf'), `[Service]\nEnvironment="NODE_EXTRA_CA_CERTS=${his}"\n`)
  expect(await hubStarts()).toEqual({ watched: false, after: false })
  await setup()
  expect(trusts()).toBeUndefined()
  expect(restarts()).toEqual([])
})

test.skipIf(!linux)('an agent he starts in a service of his own, with this file, keeps what he named there', async () => {
  systemctl('active')
  devices(true)
  const env = 'KIMAKI_BOT_TOKEN=a:b\nKIMAKI_GATEWAY_PROXY_URL=ws://127.0.0.1:1\nKIMAKI_STRADA_ENABLED=0\n'
  fs.writeFileSync(at('desk.env'), env)
  fs.mkdirSync(at('.config/systemd/user'), { recursive: true })
  fs.writeFileSync(at('.config/systemd/user/my-agent.service'), `[Service]\nEnvironment=NODE_EXTRA_CA_CERTS=%t/my-roots.pem\nEnvironmentFile=%h/desk.env\nExecStart=/usr/bin/kimaki\n`)
  expect(await hubStarts()).toEqual({ watched: false, after: false })
  expect(fs.readFileSync(at('desk.env'), 'utf8')).toBe(env)
  expect(restarts()).toEqual([])
})

const repair = () => mendAgentTrust(t.paths, config())

test.skipIf(!linux)('Repair: the agent is started again at once, also at work and where the hub took it for fine, and the hub leaves it alone after', async () => {
  devices(true)
  await setup()
  expect(await hubStarts()).toEqual({ watched: false, after: false })
  const first = pid(), list = vi.spyOn(t.hub.sessions, 'list').mockReturnValue([{ machine: 'desk', state: 'busy' }] as never)
  try { expect(await repair()).toEqual([{ machine: 'desk', started: true }]) } finally { list.mockRestore() }
  const second = pid()
  expect([second === null, second === first]).toEqual([false, false])
  expect(await hubStarts()).toEqual({ watched: false, after: false })
  expect(pid()).toBe(second)
  // Its line may come late on a busy computer, and would count for the next one.
  await expect.poll(() => lines('ran').some((line) => line.startsWith(`${second} `))).toBe(true)

  // Pressed while the hub waits to do the same, or is about to.
  for (const both of [async (agents: AgentCertificates) => { await repair(); await agents.tick() }, (agents: AgentCertificates) => Promise.all([repair(), agents.tick()]), (agents: AgentCertificates) => Promise.all([agents.tick(), repair()])]) {
    fs.writeFileSync(at('desk.env'), fs.readFileSync(at('desk.env'), 'utf8').replace(/^NODE_EXTRA_CA_CERTS=.*\n/m, ''))
    fs.rmSync(at('agent-cert.json'))
    fs.rmSync(at('ran'))
    const agents = new AgentCertificates(t.hub, 3_600_000)
    await agents.start()
    expect(agents.waiting).toBe(true)
    await both(agents)
    await agents.tick()
    expect(agents.waiting).toBe(false)
    await expect.poll(() => lines('ran')).toEqual([`${pid()} ${ca()}`])
  }
})

test.skipIf(!linux)('Repair says why it does not start one', async () => {
  await setup()
  expect(await repair()).toEqual([{ machine: 'desk', started: false, why: expect.stringContaining('no other device') }])
  devices(true)
  const first = pid(), before = fs.readFileSync(at('desk.env'), 'utf8')
  // Somebody else is at it, and starts it himself.
  const self = thisProcess()
  for (const [file, what, why] of [['agent-update.json', { version: 'x', at: '', step: 'switch', by: self }, 'being updated'], ['connect.json', { machine: 'desk', stage: 'start', at: new Date().toISOString(), ...self }, 'being connected']] as const) {
    fs.writeFileSync(at(file), JSON.stringify(what))
    try { expect(await repair()).toEqual([{ machine: 'desk', started: false, why: expect.stringContaining(why) }]) } finally { fs.rmSync(at(file)) }
  }
  expect([fs.readFileSync(at('desk.env'), 'utf8'), pid()]).toEqual([before, first])
  // The hub, seen from a command beside it; one that has ended is no reason.
  const other = spawn('sleep', ['600'], { stdio: 'ignore' })
  fs.writeFileSync(at('agent-cert.json'), JSON.stringify({ reads: {}, starting: { desk: { pid: other.pid, started: null } } }))
  expect(await repair()).toEqual([{ machine: 'desk', started: false, why: expect.stringContaining('already') }])
  // Nor does the hub take it for left behind while that goes on.
  expect(await hubStarts()).toEqual({ watched: true, after: true })
  expect(pid()).toBe(first)
  other.kill()
  await waitFor(() => other.signalCode !== null)
  await end('kimaki.pid')
  expect(await repair()).toEqual([{ machine: 'desk', started: true }])
  await end('kimaki.pid')
  expect(await repair()).toEqual([{ machine: 'desk', started: false, why: expect.stringContaining('not running') }])
  expect([trusts(), pid()]).toEqual([ca(), null])
  fs.rmSync(at('kimaki.start.json'))
  expect(await repair()).toEqual([{ machine: 'desk', started: false, why: expect.stringContaining('yourself') }])
})

test.skipIf(!linux)('Repair leaves a certificate file of his own as it is, and starts the agent again where the hub\'s is in it', async () => {
  devices(true)
  certificate('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n')
  await setup()
  const his = at('bundle.pem'), first = pid()
  fs.writeFileSync(his, 'another')
  const env = fs.readFileSync(at('desk.env'), 'utf8').replace(ca(), his)
  fs.writeFileSync(at('desk.env'), env)
  const [said] = await repair()
  expect(said).toEqual({ machine: 'desk', started: false, why: expect.stringContaining(his) })
  expect(said!.why).toContain(ca())
  expect(pid()).toBe(first)
  fs.appendFileSync(his, `\n${fs.readFileSync(ca(), 'utf8')}`)
  expect(await repair()).toEqual([{ machine: 'desk', started: true }])
  expect(fs.readFileSync(at('desk.env'), 'utf8')).toBe(env)
})

test.skipIf(!linux)('a folder with a space, or worse, in its name reaches the agent whole, by sh and by the hub', async () => {
  for (const folder of ['Sam Smith', "Sam's $HOME `x` \"y\""]) {
    const dir = at(folder), file = path.join(dir, 'desk.env'), opencode = path.join(dir, 'opencode'), cert = path.join(dir, 'ca', 'ca.crt')
    fs.mkdirSync(dir)
    fs.writeFileSync(opencode, '')
    const login = 'KIMAKI_BOT_TOKEN=a:b\nKIMAKI_GATEWAY_PROXY_URL=ws://127.0.0.1:1\n'
    // The second as earlier versions wrote it.
    for (const line of [envLine('OPENCODE_PATH', opencode), `OPENCODE_PATH=${opencode}`]) {
      const env = mendedEnv(await runBy(t.paths, `${login}${line}\nKIMAKI_PROJECTS_ROOT=${dir}\n`, ['kimaki']), 1, cert)
      fs.writeFileSync(file, env)
      expect(readEnv(file)).toMatchObject({ OPENCODE_PATH: opencode, KIMAKI_PROJECTS_ROOT: dir, NODE_EXTRA_CA_CERTS: cert })
      expect(execFileSync('/bin/sh', ['-c', 'set -a; . "$0"; set +a; printf "%s\\n" "$OPENCODE_PATH" "$KIMAKI_PROJECTS_ROOT" "$NODE_EXTRA_CA_CERTS"', file], { encoding: 'utf8' })).toBe(`${opencode}\n${dir}\n${cert}\n`)
      expect(mendedEnv(env, 1, cert)).toBe(env)
      expect(mendedEnv(`${login}${line}\nNODE_EXTRA_CA_CERTS=${cert}\n`, 1, cert)).toContain(envLine('NODE_EXTRA_CA_CERTS', cert))
    }
  }
  expect(envLine('OPENCODE_PATH', '/opt/zoë/a-b_c.d/opencode')).toBe('OPENCODE_PATH=/opt/zoë/a-b_c.d/opencode')
})

test.skipIf(!linux)('Repair writes nothing for an agent he starts in a service of his own, and says what he can do', async () => {
  systemctl('active')
  devices(true)
  const env = 'KIMAKI_BOT_TOKEN=a:b\nKIMAKI_GATEWAY_PROXY_URL=ws://127.0.0.1:1\nKIMAKI_WEBSITE_URL=http://127.0.0.1:9\nOPENCODE_PATH=/opt/my tools/opencode\n'
  const unit = at('.config/systemd/user/my-agent.service'), his = `[Service]\nEnvironment=NODE_EXTRA_CA_CERTS=${at('bundle.pem')}\nEnvironmentFile=${at('desk.env')}\nExecStart=/usr/bin/kimaki\n`
  fs.mkdirSync(path.dirname(unit), { recursive: true })
  fs.writeFileSync(unit, his)
  fs.writeFileSync(at('desk.env'), env)
  const [said, ...others] = await repair()
  expect([said, others]).toEqual([{ machine: 'desk', started: false, why: expect.stringContaining(`NODE_EXTRA_CA_CERTS=${ca()}`) }, []])
  expect(said!.why).toContain('add what is in')
  expect([fs.readFileSync(at('desk.env'), 'utf8'), fs.readFileSync(unit, 'utf8'), restarts()]).toEqual([env, his, []])
  // Nor does a start of the hub quote a path there: what reads the file in his way may take the quotes for a part of it.
  await hubStarts()
  expect(fs.readFileSync(at('desk.env'), 'utf8')).toContain('\nOPENCODE_PATH=/opt/my tools/opencode\n')
})

test('the line in an env file: ours is written and mended, another one is kept, and a login for another computer has none', () => {
  const his = at('his.pem'), env = 'KIMAKI_BOT_TOKEN=a:b\nKIMAKI_GATEWAY_PROXY_URL=ws://127.0.0.1:1\n'
  const line = (file: string) => env.replace('a:b\n', `a:b\nNODE_EXTRA_CA_CERTS=${file}\n`)
  expect(trusting(env, null)).toBe(env)
  expect(trusting(env, ca())).toBe(line(ca()))
  expect(trusting(line(ca()), ca())).toBe(line(ca()))
  expect(trusting(line(his), ca())).toBe(line(his))
  for (const gone of ['/people/nobody-here/.vocorum/ca/ca.crt', 'C:\\Users\\nobody-here\\.vocorum\\ca\\ca.crt']) expect(trusting(line(gone), ca())).toBe(line(ca()))
  // Another hub's, which is there.
  const other = at('other', 'ca', 'ca.crt')
  fs.mkdirSync(path.dirname(other), { recursive: true })
  fs.writeFileSync(other, '')
  expect(trusting(line(other), ca())).toBe(line(other))
  expect(mendedEnv(env, 1, ca())).toContain(ca())
  expect(mendedEnv(env.replace('ws://127.0.0.1:1', 'wss://hub.example'), 1, ca())).not.toContain('NODE_EXTRA')
})

test('on Windows, where the starter wins over the file, it does not name one', () => {
  const file = agentLauncher({ name: 'kimaki-hub', command: ['node.exe'], cwd: 'C:\\x', description: 'Kimaki', env: { PATH: 'C:\\bin' }, envFile: 'C:\\x\\desk.env', log: 'C:\\x\\kimaki.log' }).toString('utf16le')
  expect(file.indexOf('desk.env')).toBeLessThan(file.indexOf('env("PATH")'))
  expect(file).not.toContain('NODE_EXTRA_CA_CERTS')
})

// --- a computer whose only Node.js is the one the hub runs on

/** A folder with these programs in it. */
const folder = (name: string, ...programs: string[]) => {
  fs.mkdirSync(at(name), { recursive: true })
  for (const program of programs) fs.writeFileSync(at(name, program), '', { mode: 0o755 })
  return at(name)
}
/** What is on such a computer, without its Node.js: its PATH may name the real one. */
const bare = async (work: (PATH: string) => Promise<void>) => {
  const PATH = process.env['PATH']!, few = [at('bin'), folder('few', 'git')].join(':')
  for (const program of ['sh', 'sleep', 'cat', 'ps']) if (!fs.existsSync(at('few', program))) fs.symlinkSync(`/bin/${program}`, at('few', program))
  process.env['PATH'] = few
  try { await work(few) } finally { process.env['PATH'] = PATH }
}
const node = path.dirname(process.execPath)
const given = () => /^Environment="?PATH=(.*?)"?$/m.exec(fs.readFileSync(unitOf(), 'utf8'))?.[1]
const unitOf = () => systemdFile(path.basename(fs.readdirSync(at('.config/systemd/user')).find((file) => file.endsWith('.service'))!, '.service'))

test('the PATH of an agent ends with the hub\'s Node.js where it has none', () => {
  const git = folder('p/git', 'git'), his = folder('p/his', 'node', 'npm', 'npx'), alone = folder('p/alone', 'node'), brought = folder('.vocorum-node/bin', 'node', 'npm', 'npx', 'corepack')
  const ours = `${brought}/node`, on = (...dirs: string[]) => dirs.join(':')
  expect(withNode(git, ours, false)).toBe(on(git, brought))
  expect(withNode('', ours, false)).toBe(brought)
  expect(withNode(on(git, his), ours, false)).toBe(on(git, his))
  expect(withNode(on(git, brought), ours, false)).toBe(on(git, brought))
  // His own counts without npm too.
  expect(withNode(on(alone, git), ours, false)).toBe(on(alone, git))
  // A folder that is called so is none.
  fs.mkdirSync(at('p/dir/node'), { recursive: true })
  expect(withNode(at('p/dir'), ours, false)).toBe(on(at('p/dir'), brought))
  // The install script has it in front for what it starts itself.
  expect(agentPath(on(brought, git, his), ours, false, at('none'))).toBe(on(git, his))
  expect(agentPath(on(brought, git), ours, false, at('none'))).toBe(on(git, brought))
  expect(agentPath(on(his, git), `${his}/node`, false, at('none'))).toBe(on(his, git))
  // And with the `vocorum` command, where that stands.
  const home = path.dirname(path.dirname(folder('home/.local/bin', 'vocorum')))
  expect(agentPath(on(his, git), `${his}/node`, false, home)).toBe(on(his, git, `${home}/.local/bin`))
  expect(agentPath(on(git), ours, false, home)).toBe(on(git, brought, `${home}/.local/bin`))
  expect(agentPath(on(`${home}/.local/bin`, his), ours, false, home)).toBe(on(`${home}/.local/bin`, his))
  // Windows: other names, and another mark between them.
  const win = folder('vocorum-node', 'node.exe', 'npm.cmd', 'npx.cmd', 'corepack.cmd'), hisWin = folder('p/win', 'node.exe', 'npm.cmd', 'npx.cmd')
  expect(withNode(git, `${win}/node.exe`, true)).toBe(`${git};${win}`)
  expect(agentPath([win, git, hisWin].join(';'), `${win}/node.exe`, true)).toBe([git, hisWin].join(';'))
})

test('on Windows npm runs in an agent\'s PowerShell with the Node.js the install script brought, also for a hub that has it already', async () => {
  // Two that npm writes for an installed program, one that stands alone, and a person's own Node.js, which stays as it is.
  const win = folder('local/vocorum-node', 'node.exe', 'npm', 'npm.cmd', 'npm.ps1', 'npx', 'npx.cmd', 'npx.ps1', 'tsx.cmd', 'tsx.ps1', 'mine.ps1')
  const his = folder('p/nodejs', 'node.exe', 'npm.cmd', 'npm.ps1', 'npx.cmd', 'npx.ps1'), git = folder('p/git', 'git')
  // As Windows PowerShell looks for a command: folder by folder, a script first.
  const takes = (command: string, PATH: string) => PATH.split(';').flatMap((dir) => ['.ps1', '.exe', '.cmd'].map((end) => path.join(dir, command + end))).find((file) => fs.existsSync(file))
  const given = (...dirs: string[]) => agentPath(dirs.join(';'), `${win}/node.exe`, true)
  expect(takes('npm', given(win, git))).toBe(path.join(win, 'npm.ps1'))
  vi.stubEnv('LOCALAPPDATA', at('local'))
  try { await hubStarts() } finally { vi.unstubAllEnvs() }
  for (const name of ['npm', 'npx', 'tsx']) expect(takes(name, given(win, git))).toBe(path.join(win, `${name}.cmd`))
  expect(fs.readdirSync(win).sort()).toEqual(['mine.ps1', 'node.exe', 'npm', 'npm.cmd', 'npx', 'npx.cmd', 'tsx.cmd'])
  // With one of his own, before the install script's or after it, the agent has his, whole.
  for (const dirs of [[his, win, git], [win, git, his]]) expect([takes('node', given(...dirs)), given(...dirs).includes(win)]).toEqual([path.join(his, 'node.exe'), false])
  expect(fs.readdirSync(his)).toHaveLength(5)
})

test('what starts an agent is given more at the end of its PATH, and the rest of it stays as somebody wrote it', () => {
  const more = (said: string[]) => (value: string) => { said.push(value); return ':/n' }
  const systemd = (line: string, add = ':/n') => { const said: string[] = []; return [withMore('systemd', `A\n${line}\nB`, 'PATH', (value) => { said.push(value); return add })?.split('\n')[1], ...said] }
  expect(systemd('Environment=PATH=/a:/b')).toEqual(['Environment=PATH=/a:/b:/n', '/a:/b'])
  expect(systemd('Environment="PATH=/a b:/c" X=1')).toEqual(['Environment="PATH=/a b:/c:/n" X=1', '/a b:/c'])
  expect(systemd('Environment=X=1 PATH=/a Y=2')).toEqual(['Environment=X=1 PATH=/a:/n Y=2', '/a'])
  expect(systemd('Environment=PATH=%h/bin:/50%%')).toEqual(['Environment=PATH=%h/bin:/50%%:/n', `${process.env['HOME']}/bin:/50%`])
  // As earlier versions wrote one with a space: systemd took what stands before that.
  expect(systemd('Environment=PATH=/a:/mnt/c/Program Files/x:/c')).toEqual(['Environment="PATH=/a:/mnt/c/Program Files/x:/c:/n"', '/a:/mnt/c/Program'])
  expect(systemd('Environment=PATH=/a', ':/my node')).toEqual(['Environment="PATH=/a:/my node"', '/a'])
  expect(systemd('Environment=OPENCODE_PATH=/a')).toEqual([undefined])
  const said: string[] = []
  expect(withMore('launchd', '<key>PATH</key> <string>/R&amp;D</string><string>x</string>', 'PATH', more(said))).toBe('<key>PATH</key> <string>/R&amp;D:/n</string><string>x</string>')
  const launcher = agentLauncher({ name: 'kimaki-hub', command: ['node.exe'], cwd: 'C:\\x', description: 'Kimaki', env: { PATH: 'C:\\bin' }, envFile: 'C:\\x\\desk.env', log: 'C:\\x\\kimaki.log' }).toString('utf16le')
  expect(withMore('task', launcher, 'PATH', (value) => { said.push(value); return ';C:\\n' })).toBe(launcher.replace('env("PATH") = "C:\\bin"', 'env("PATH") = "C:\\bin;C:\\n"'))
  expect(JSON.parse(withMore('background', '{"env":{"PATH":"/a","X":"1"}}', 'PATH', more(said))!)).toEqual({ env: { PATH: '/a:/n', X: '1' } })
  expect(said).toEqual(['/R&D', 'C:\\bin', '/a'])
  for (const how of ['systemd', 'launchd', 'task'] as const) expect(withMore(how, 'nothing', 'PATH', () => 'x')).toBeNull()
})

test.skipIf(!linux)('a new agent has the hub\'s Node.js, in its service and without one', async () => {
  await bare(async (few) => {
    await setup()
    expect(JSON.parse(fs.readFileSync(at('kimaki.start.json'), 'utf8')).env.PATH).toBe(`${few}:${node}`)
    expect(await hubStarts()).toEqual({ watched: false, after: false })
    await end('kimaki.pid')
    systemctl('active')
    await setup()
    expect(given()).toBe(`${few}:${node}`)
  })
})

test.skipIf(!linux)('an agent from before gets it from the hub\'s start, with what somebody wrote into its service, and one start again for this and the certificate', async () => {
  await bare(async (few) => {
    systemctl('active')
    await setup()
    const unitName = path.basename(unitOf())
    const had = fs.readFileSync(unitOf(), 'utf8').replace(`:${node}`, '').replace('[Install]', 'MemoryMax=2G\n[Install]')
    const earlier = () => { fs.writeFileSync(unitOf(), had); for (const file of ['asked', 'agent-cert.json']) fs.rmSync(at(file), { force: true }) }
    earlier()
    devices(true)
    const list = vi.spyOn(t.hub.sessions, 'list').mockReturnValue([{ machine: 'desk', state: 'busy' }] as never)
    try { expect(await hubStarts()).toEqual({ watched: true, after: true }) } finally { list.mockRestore() }
    expect([fs.readFileSync(unitOf(), 'utf8'), restarts()]).toEqual([had.replace(few, `${few}:${node}`), []])
    // The hub started anew meanwhile: that it is still to be done is not forgotten.
    expect(await hubStarts()).toEqual({ watched: true, after: false })
    expect([trusts(), restarts().length]).toEqual([ca(), 1])
    const asked = lines('asked')
    expect(asked.lastIndexOf('--user daemon-reload')).toBeLessThan(asked.findIndex((line) => / restart /.test(line)))
    for (let i = 0; i < 2; i++) expect(await hubStarts()).toEqual({ watched: false, after: false })
    expect(restarts()).toHaveLength(1)

    // No device: for this alone. One that is off gets it for its next start.
    devices(false)
    earlier()
    fs.renameSync(unitOf(), at('his.service'))
    fs.symlinkSync(at('his.service'), path.join(at('.config/systemd/user'), unitName))
    expect(await hubStarts()).toEqual({ watched: true, after: false })
    expect([restarts().length, fs.lstatSync(unitOf()).isSymbolicLink(), given()]).toEqual([1, true, `${few}:${node}`])
    earlier()
    systemctl('inactive')
    expect(await hubStarts()).toEqual({ watched: false, after: false })
    systemctl('active')
    expect(await hubStarts()).toEqual({ watched: false, after: false })
    expect([given(), restarts()]).toEqual([`${few}:${node}`, []])

    // Where he set the PATH himself, beside the service or in the env file, that is what counts.
    earlier()
    fs.mkdirSync(`${unitOf()}.d`, { recursive: true })
    fs.writeFileSync(path.join(`${unitOf()}.d`, 'override.conf'), '[Service]\nEnvironment=PATH=/opt/his\n')
    expect(await hubStarts()).toEqual({ watched: false, after: false })
    fs.rmSync(`${unitOf()}.d`, { recursive: true })
    fs.appendFileSync(at('desk.env'), 'PATH=/opt/his\n')
    expect(await hubStarts()).toEqual({ watched: false, after: false })
    expect(fs.readFileSync(unitOf(), 'utf8')).toBe(had)
  })
})

test.skipIf(!linux || process.getuid?.() === 0)('an agent whose service cannot be written is not started again for nothing at each start of the hub', async () => {
  await bare(async (few) => {
    systemctl('active')
    await setup()
    const had = fs.readFileSync(unitOf(), 'utf8').replace(`${few}:${node}`, few), dir = path.dirname(unitOf()), said = vi.spyOn(console, 'error').mockImplementation(() => {})
    fs.writeFileSync(unitOf(), had)
    for (const file of ['asked', 'agent-cert.json']) fs.rmSync(at(file), { force: true })
    fs.chmodSync(dir, 0o555)
    try {
      for (let i = 0; i < 2; i++) expect(await hubStarts()).toEqual({ watched: false, after: false })
      expect([fs.readFileSync(unitOf(), 'utf8'), restarts()]).toEqual([had, []])
      expect(said.mock.calls.flat().join()).toContain('could not be given Node.js')
    } finally {
      fs.chmodSync(dir, 0o755)
      said.mockRestore()
    }
  })
})

test.skipIf(!linux)('without a service manager too, and nothing in a service the hub does not know', async () => {
  await bare(async (few) => {
    await setup()
    const start = at('kimaki.start.json'), first = pid()
    fs.writeFileSync(start, fs.readFileSync(start, 'utf8').replace(`:${node}`, ''))
    expect(await hubStarts()).toEqual({ watched: true, after: false })
    expect(pid()).not.toBe(first)
    await expect.poll(() => fs.readFileSync(`/proc/${pid()}/environ`, 'utf8').split('\0')).toContain(`PATH=${few}:${node}`)
    const second = pid()
    await hubStarts()
    expect(pid()).toBe(second)
    await end('kimaki.pid')
    fs.rmSync(start)
    systemctl('active')
    const his = at('.config/systemd/user/my-agent.service'), text = `[Service]\nEnvironment=PATH=/usr/games\nEnvironmentFile=${at('desk.env')}\nExecStart=/opt/kimaki\n`
    fs.mkdirSync(path.dirname(his), { recursive: true })
    fs.writeFileSync(his, text)
    expect(await hubStarts()).toEqual({ watched: false, after: false })
    expect([fs.readFileSync(his, 'utf8'), restarts()]).toEqual([text, []])
  })
})
