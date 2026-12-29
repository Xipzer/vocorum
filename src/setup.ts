// `vocorum setup`: the whole host side in one command, safe to run again.
// It picks a private address (a tailnet or WireGuard IP, never a wildcard),
// names the hub (the machine's Tailscale name first when there is one, so
// devices need no DNS setup; the certificate still comes from the hub's own
// CA, so nothing reaches public certificate logs), initialises state, turns
// on the private listener, installs and starts the service, checks it with
// doctor and prints the first pairing link.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ownNetwork } from './own-way.ts'
import { ask } from './ask.ts'
import { projectsRootFor } from './projects-root.ts'
import { execFile } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { deviceListener, DEVICE_HTTP_PORT, DEVICE_PORT, HUB_NODE_FLAGS, HUB_PORT, initHub, loadConfig, readSecret, type HubConfig, type HubPaths, type PrivateListenerConfig } from './config.ts'
import { doctor, hubLatency, printLine, type Check } from './doctor.ts'
import { folderOwner, runningPid, writePid } from './folder-owner.ts'
import { backgroundPid, installTask, lingerMark, lingers, launchdFile, launchdLabel, loadLaunchd, NODE_MIN, nodeSupported, restartTask, serviceManager, serviceName, startAgentsAgain, taskState, tailscale, tool, unitCommand, unitLine, WINDOWS, xml } from './platform.ts'
import { knowsDoor } from './open-door.ts'
import { rehearsal } from './rehearsal.ts'
import { writeWhole } from './whole-file.ts'

export { backgroundPid, serviceManager, serviceName }

const run = promisify(execFile)

// Whether no hub runs from this folder: none answers, and none has it (one that starts has its
// port closed until it knows its bots: restarting it then would only start it again).
const down = async (config: HubConfig, paths: HubPaths) => (await hubLatency(config, paths)) === null && folderOwner(paths)?.what !== 'hub'

// Without a service manager the hub runs as a detached process: hub.pid and hub.log
// in the state folder. It does not come back after a reboot by itself.
export async function startBackground(paths: HubPaths, repo: string): Promise<number> {
  const { spawn } = await import('node:child_process')
  const log = fs.openSync(path.join(paths.root, 'hub.log'), 'a', 0o600)
  const child = spawn(process.execPath, [...HUB_NODE_FLAGS, path.join(repo, 'dist/hub.mjs'), 'start'], { cwd: repo, detached: true, windowsHide: true, stdio: ['ignore', log, log], env: { ...process.env, VOCORUM_DIR: paths.root } })
  child.unref()
  fs.closeSync(log)
  writePid(path.join(paths.root, 'hub.pid'), child.pid!)
  return child.pid!
}

export async function stopBackground(paths: HubPaths) {
  const pid = backgroundPid(paths)
  if (!pid) return
  process.kill(pid, WINDOWS ? undefined : 'SIGTERM')
  for (let i = 0; i < 50 && backgroundPid(paths); i++) await new Promise((r) => setTimeout(r, 200))
}

// Before the hub is stopped for a restart: the uploads it is receiving get to finish, while it
// goes on serving (hub.ts lastCall; at most LAST_CALL_MS there). null: no hub answers (asked first,
// so one that hangs costs seconds, not the whole wait), or one from before the last call (404);
// the restart goes on either way.
// `door`: its ports stay open until the next hub has them (open-door.ts), asked for right before the stop.
export async function lastCall(paths: HubPaths, config: HubConfig, withinMs = 60_000, calls = false, door = false): Promise<{ waited_ms: number; left: number; calls: number; hand: boolean } | null> {
  if (typeof (await hubLatency(config, paths)) !== 'number') return null
  try {
    const res = await fetch(`http://127.0.0.1:${config.port}/admin/last-call`, {
      method: 'POST',
      headers: { authorization: `Bearer ${readSecret(paths.adminToken)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ within_ms: withinMs, ...(calls && { calls }), ...(door && { door }) }),
      signal: AbortSignal.timeout(withinMs + 5_000),
    })
    const answer = res.ok ? ((await res.json()) as { waited_ms?: unknown; left?: unknown; calls?: unknown; hand?: unknown }) : null
    await (answer ? null : res.arrayBuffer())
    return answer && typeof answer.waited_ms === 'number' && typeof answer.left === 'number' ? { waited_ms: answer.waited_ms, left: answer.left, calls: Number(answer.calls) || 0, hand: answer.hand === true } : null
  } catch {
    return null
  }
}

// Asks the running hub to hand out the app of `version` from now on (updates.ts serveApp). False: it does
// not run, or it is another program than that version's.
export async function serveApp(paths: HubPaths, version: string): Promise<boolean> {
  const config = loadConfig(paths)
  if (!config || typeof (await hubLatency(config, paths)) !== 'number') return false
  const res = await fetch(`http://127.0.0.1:${config.port}/admin/app`, {
    method: 'POST',
    headers: { authorization: `Bearer ${readSecret(paths.adminToken)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ version }),
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null)
  await res?.arrayBuffer().catch(() => null)
  return res?.ok === true
}

const serviceThere = async (unit: string, manager: Awaited<ReturnType<typeof serviceManager>>) => (manager === 'systemd' ? fs.existsSync(path.join(os.homedir(), `.config/systemd/user/${unit}.service`)) : manager === 'launchd' ? fs.existsSync(launchdFile(unit)) : manager === 'task' ? (await taskState(unit)) !== null : false)
/** A restart is its service manager's to do. Else whoever restarts it starts it. */
export const keptByService = async (paths: HubPaths) => backgroundPid(paths) === null && serviceThere(serviceName(paths), await serviceManager())
/** False: somebody started it by hand, and only he starts it again. */
export const canRestart = async (paths: HubPaths) => backgroundPid(paths) !== null || serviceThere(serviceName(paths), await serviceManager())

/** Whether this very process, the hub, is started again when a restart is asked for. A service can be there and lie idle
 *  while the hub was started by hand: that one is for whoever started it. */
export async function startsAgain(paths: HubPaths) {
  if (rehearsal()) return false
  const background = backgroundPid(paths)
  if (background !== null) return background === process.pid
  const unit = serviceName(paths), manager = await serviceManager()
  if (!(await serviceThere(unit, manager))) return false
  if (manager === 'task') return (await taskState(unit)) === 'Running'
  const said = manager === 'launchd' ? await out('launchctl', ['list', launchdLabel(unit)]) : await out('systemctl', ['--user', 'show', '-p', 'MainPID', `${unit}.service`])
  // One written by hand may run it through `vocorum start`, which is the parent of this one.
  return [process.pid, process.ppid].includes(Number(/PID"?\s*=\s*(\d+)/.exec(said ?? '')?.[1]))
}

/** Asked for by the hub itself, so by a process of its own that outlives it. */
export async function restartApart(paths: HubPaths, repo = path.resolve(import.meta.dirname, '..')) {
  const { detach } = await import('./discord/local.ts')
  return detach(paths, 'restart', ['restart'], { cli: path.join(repo, 'bin/vocorum.js'), unit: await keptByService(paths) })
}

// Restarts this hub (its service, or its background process) and waits until it answers, for
// `within` seconds (an update's start has more to do first: update-stage.ts startAllowance).
// `lastCallMs`: how long the uploads in progress get first (lastCall); 0 when the caller has made
// the last call itself (an update makes it before it puts the new build in place).
export async function restartHub(paths: HubPaths, repo: string, within = 30, lastCallMs = 60_000): Promise<{ unit: string; seconds: number }> {
  const config = loadConfig(paths)
  if (!config) throw new Error(`No hub at ${paths.root}`)
  const call = lastCallMs > 0 ? await lastCall(paths, config, lastCallMs) : null
  if (call && call.waited_ms >= 1_000) console.log(`vocorum: waited ${Math.round(call.waited_ms / 1000)} s for ${call.left ? `uploads in progress; ${call.left} still arriving, going on` : 'an upload in progress to finish'}`)
  const unit = serviceName(paths)
  const manager = await serviceManager()
  const installed = await serviceThere(unit, manager)
  // No service: the hub runs as a background process (setup started it, or the @reboot line).
  if (!installed || backgroundPid(paths)) {
    const background = backgroundPid(paths)
    await stopBackground(paths)
    // One that has the folder is running there, its port closed while it starts.
    const owner = folderOwner(paths)
    if (owner?.what === 'hub' && owner.pid === background) throw new Error(`The hub (pid ${owner.pid}) did not stop within 10 s. Stop it, then: vocorum restart`)
    if (owner?.what === 'hub' || typeof (await hubLatency(config, paths)) === 'number') throw new Error(`A hub is ${owner?.what === 'hub' ? `running (pid ${owner.pid})` : 'answering'} that vocorum did not start (no service, no hub.pid). Stop it where it runs, then: vocorum restart`)
    await startBackground(paths, repo)
  } else if (manager === 'task') await restartTask(unit, config.port)
  else {
    if (manager === 'systemd') {
      if (knowsDoor(repo)) await lastCall(paths, config, 0, false, true)
      // One from before them would find its ports taken, if the version before it did not get as far as taking them.
      else for (const what of [['stop'], ['clean', '--what=fdstore']]) await run('systemctl', ['--user', ...what, unit]).catch(() => {})
    }
    const [cmd, args] = manager === 'launchd' ? ['launchctl', ['kickstart', '-k', `gui/${process.getuid?.()}/${launchdLabel(unit)}`]] : ['systemctl', ['--user', 'restart', unit]]
    await new Promise<void>((resolve, reject) => execFile(cmd as string, args as string[], (error) => (error ? reject(new Error(`${cmd} failed: ${error.message}. Is the service installed? vocorum setup`)) : resolve())))
  }
  // The wait is counted on the monotonic clock: a wall clock set forward would end it early.
  const started = performance.now()
  let latency: number | null | 'other' = null
  while (performance.now() - started < within * 1000 && typeof latency !== 'number') {
    await new Promise((r) => setTimeout(r, 300))
    latency = await hubLatency(config, paths)
  }
  if (typeof latency !== 'number') throw new Error(`The hub did not come back within ${within} s. ${installed && manager === 'systemd' ? `journalctl --user -u ${unit} -n 50` : `See the end of ${path.join(paths.root, 'hub.log')}`}`)
  const seconds = Math.round(performance.now() - started) / 1000
  // After a reboot nothing else starts the agents that no service manager keeps.
  await startAgentsAgain(paths.root, path.join(paths.root, 'talk'))
  return { unit, seconds }
}

// Why a hub that did not start says it stopped: the last error it logged since `from` (a byte count),
// or its last line. Node ends an error nobody caught with the stack and its own version, and quotes a
// JSON file it cannot read: that may be a piece of a key.
function lastWords(paths: HubPaths, from: number) {
  try {
    const lines = fs.readFileSync(path.join(paths.root, 'hub.log')).subarray(from).toString('utf8').split('\n').map((line) => line.trim()).filter((line) => line && !/^Node\.js v\d/.test(line))
    const said = (lines.findLast((line) => /^(\w*Error( \[\w+\])?|FATAL ERROR): /.test(line)) ?? lines.at(-1) ?? '').replace(/^Error( \[\w+\])?: /, '').replace(/, \.*".*"\.* is not valid JSON/, ' in a JSON file')
    if (/EADDRINUSE/.test(said)) return `another program on this computer is using its port (${/:(\d+)$/.exec(said)?.[1] ?? 'unknown'})`
    return said.slice(0, 200)
  } catch {
    return ''
  }
}
const logSize = (paths: HubPaths) => fs.statSync(path.join(paths.root, 'hub.log'), { throwIfNoEntry: false })?.size ?? 0

export function rebootLine(paths: HubPaths, repo: string) {
  if (WINDOWS) return 'vocorum setup (installs a Task Scheduler task that starts it at logon)'
  return `crontab -e, then add: @reboot VOCORUM_DIR=${paths.root} ${process.execPath} ${path.join(repo, 'bin/vocorum.js')} restart`
}

// The first port from `start` (stepping by 100) that nothing listens on at `address`.
async function freePort(address: string, start: number, avoid: number[] = []): Promise<number> {
  const net = await import('node:net')
  let why = ''
  for (let port = start; port < start + 2000; port += 100) {
    if (avoid.includes(port)) continue
    // An address not on this machine yet (the tailnet comes up later) holds no port: the hub
    // binds it when it appears (private-listener.ts).
    const free = await new Promise<boolean | 'absent'>((resolve) => {
      const server = net.createServer()
      server.once('error', (error: NodeJS.ErrnoException) => { why = error.code ?? error.message; resolve(why === 'EADDRNOTAVAIL' ? 'absent' : false) })
      server.listen(port, address, () => server.close(() => resolve(true)))
    })
    if (free === 'absent') return start
    if (free) return port
  }
  throw new Error(`No free port near ${start} on ${address} (${why})`)
}

// Waits until a TCP port accepts connections (the private listener starts after loopback).
async function listening(address: string, port: number, ms: number) {
  const net = await import('node:net')
  const end = performance.now() + ms
  while (performance.now() < end) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = net.connect({ host: address, port, timeout: 500 }, () => (socket.destroy(), resolve(true)))
      socket.once('error', () => resolve(false))
      socket.once('timeout', () => (socket.destroy(), resolve(false)))
    })
    if (ok) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

const TAILNET = ['100.64.0.0/10', 'fd7a:115c:a1e0::/48']

// What a person needs for their other devices when this computer has no private network.
export const OTHER_DEVICES = 'Your other devices reach this hub through Tailscale: install it on this computer and on them (https://tailscale.com/download) and sign in to the same account.'

async function out(cmd: string, args: string[]) {
  try {
    return (await run(cmd, args, { timeout: 8000, windowsHide: true })).stdout
  } catch {
    return null
  }
}

const asked = (...args: string[]) => tailscale(args, 8000).then((r) => r.stdout, () => null)

export type Network = { kind: 'tailscale' | 'wireguard' | 'loopback' | 'your address'; address: string | null; names: string[]; allow: string[]; login: string | null; /** The hub's own device in Tailscale (own-way.ts). */ own?: true }

/** Whether this computer has that address now. */
export const isHere = (address: string) => Object.values(os.networkInterfaces()).some((all) => all?.some((one) => one.address === address))

export async function detectNetwork(): Promise<Network> {
  const ip = (await asked('ip', '-4'))?.trim().split('\n')[0]
  if (ip) {
    const status = JSON.parse((await asked('status', '--json')) ?? '{}') as { Self?: { DNSName?: string; UserID?: number }; User?: Record<string, { LoginName?: string }>; MagicDNSSuffix?: string; CurrentTailnet?: { MagicDNSEnabled?: boolean } }
    const dnsName = status.Self?.DNSName?.replace(/\.$/, '')
    const magic = status.CurrentTailnet?.MagicDNSEnabled !== false && dnsName ? [dnsName] : []
    const login = status.Self?.UserID !== undefined ? (status.User?.[String(status.Self.UserID)]?.LoginName ?? null) : null
    return { kind: 'tailscale', address: ip, names: [...magic, 'hub.home.arpa'], allow: TAILNET, login }
  }
  const addresses = JSON.parse((await out('ip', ['-j', 'addr', 'show'])) ?? '[]') as Array<{ ifname: string; addr_info?: Array<{ family: string; local: string; prefixlen: number }> }>
  for (const iface of addresses.filter((i) => /^wg/.test(i.ifname))) {
    const inet = iface.addr_info?.find((a) => a.family === 'inet')
    if (inet) return { kind: 'wireguard', address: inet.local, names: ['hub.home.arpa'], allow: [`${inet.local}/${inet.prefixlen}`], login: null }
  }
  return { kind: 'loopback', address: null, names: [], allow: [], login: null }
}

// open: this computer uses the hub at http://localhost with no code or passkey, and no other
// device can connect unless an address is given as well.
// again: asked by the install script, which opens a new hub and is also how one is updated: a hub whose
// devices sign in (set up for other devices, or localAccess turned off since) stays as its owner has it. It says
// only what went wrong or needs him; the rest is in `vocorum doctor`.
export type SetupOptions = { port?: number; address?: string; names?: string[]; allow?: string[]; open?: boolean; again?: boolean; /** Off: no code for a first device; the app makes one. */ pair?: boolean; service: boolean; yes: boolean; /** Again the hub, where another computer has it by now (moved.ts). */ here?: boolean; dryRun: boolean; json: boolean; repo: string }
type Step = { step: string; status: 'done' | 'already' | 'planned' | 'skipped' | 'failed'; detail: string; fix?: string }

// What HUB_NODE_FLAGS was in the units of earlier versions.
const EARLIER_FLAGS = [[], ['--optimize-for-size', '--max-semi-space-size=2']]

// Over a restart systemd holds the hub's open ports, if the hub asks it to (open-door.ts).
const KEEPS_DOORS = 'NotifyAccess=all\nFileDescriptorStoreMax=64\n'

// Node flags only work on the command line, not in NODE_OPTIONS.
export function unitFile(paths: HubPaths, repo: string, flags = HUB_NODE_FLAGS, said = unitCommand) {
  return `[Unit]
Description=Vocorum hub
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${repo}
${said === unitCommand ? unitLine('VOCORUM_DIR', paths.root) : `Environment=VOCORUM_DIR=${paths.root}\n`}ExecStart=${said([process.execPath, ...flags, path.join(repo, 'dist/hub.mjs'), 'start'])}
Restart=on-failure
RestartSec=5
TimeoutStopSec=15
UMask=0077
NoNewPrivileges=yes
${KEEPS_DOORS}
[Install]
WantedBy=default.target
`
}

/** A unit an earlier version of this setup wrote, word for word: it may be written anew. */
export const earlierUnit = (text: string, paths: HubPaths, repo: string) =>
  [...EARLIER_FLAGS, HUB_NODE_FLAGS].some((flags) => text === unitFile(paths, repo, flags).replace(KEEPS_DOORS, '')) || bareUnit(text, paths, repo)
// A folder with a space in its name stood there bare: nothing could start.
const bareUnit = (text: string, paths: HubPaths, repo: string) => {
  const bare = unitFile(paths, repo, HUB_NODE_FLAGS, (words) => words.join(' '))
  return text === bare && bare !== unitFile(paths, repo)
}

function launchdPlist(paths: HubPaths, repo: string) {
  const label = `dev.${serviceName(paths)}`
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${[process.execPath, ...HUB_NODE_FLAGS, path.join(repo, 'dist/hub.mjs'), 'start'].map((a) => `<string>${xml(a)}</string>`).join('')}</array>
<key>EnvironmentVariables</key><dict><key>VOCORUM_DIR</key><string>${xml(paths.root)}</string></dict>
<key>WorkingDirectory</key><string>${xml(repo)}</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>Umask</key><integer>63</integer>
<key>StandardOutPath</key><string>${xml(path.join(paths.root, 'hub.log'))}</string><key>StandardErrorPath</key><string>${xml(path.join(paths.root, 'hub.log'))}</string>
</dict></plist>
`
}

// Whether a device signs in to this hub; this computer's browsers, let in by open access, are none. Only
// read: the hub may run on this database, which stays at its version until setup has done its work. One
// that cannot tell (from an older version, damaged) counts as yes: the hub then stays closed.
function devicePaired(paths: HubPaths): boolean {
  if (!fs.existsSync(paths.hubDb)) return false
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(paths.hubDb, { readOnly: true })
    return db.prepare('SELECT 1 FROM devices WHERE revoked_at IS NULL AND local = 0 LIMIT 1').get() !== undefined
  } catch {
    return true
  } finally {
    db?.close()
  }
}

// They go by the name: another address costs them nothing. A device paired again under new names cannot sign its old self out: that one stays listed until it is removed.
export function stillPaired(devices: Array<{ id: string; name: string }>, before: PrivateListenerConfig | null, now: PrivateListenerConfig | null): string | null {
  if (!devices.length || !before || !now || before.names.join() === now.names.join()) return null
  return `still signed in from before the change: ${devices.map((d) => `${d.name} (${d.id})`).join(', ')}. One that you pair again is a new device`
}

export async function setup(paths: HubPaths, asked: SetupOptions): Promise<{ steps: Step[]; checks: Check[]; network: Network; listener: PrivateListenerConfig | null; pairing: { code: string; ttlMinutes: number } | null; open: string | null; devices: string | null }> {
  // It would build in the folder the update is switching, and restart the hub under it.
  if (!asked.dryRun && (await import('./updates.ts')).updating(paths)) throw new Error('An update is being installed on this hub right now. Try again in a few minutes.')
  const set = loadConfig(paths)
  // Its devices come in over the listener, or at the address of a proxy in front of the hub; or only the
  // Vocorum app on this computer is paired. With none of them nobody could get in: that one is opened.
  const stays = Boolean(asked.again && set && set.localAccess !== 'open' && (deviceListener(set) || set.publicUrl || devicePaired(paths)))
  const options: SetupOptions = stays ? { ...asked, open: false } : asked
  const steps: Step[] = []
  const log = (s: Step) => {
    steps.push(s)
    if (options.json) return
    // Over SSH the hub ends as he leaves, or it is gone after a restart: that he must know.
    if (options.again && s.status !== 'failed' && !(s.step === 'service' && s.fix && (s.status === 'skipped' || process.env['SSH_CONNECTION']))) return
    const status = s.status === 'failed' ? 'fail' : s.status === 'skipped' || s.status === 'planned' ? 'skip' : s.fix ? 'warn' : 'ok'
    printLine(status, s.step[0]!.toUpperCase() + s.step.slice(1), s.status === 'already' ? `${s.detail} (already set up)` : s.detail, s.fix)
  }

  // 1. preflight
  if (!nodeSupported()) throw new Error(`Vocorum needs Node.js ${NODE_MIN} or newer (this is ${process.versions.node}).`)
  const { askThere, cameFrom, readMoved, takeBack } = await import('./moved.ts'), { caFiles } = await import('./ca.ts')
  const gone = readMoved(paths)?.to
  if (gone && !options.here && !options.dryRun) throw new Error(`This hub runs on another computer now, at ${gone.address}. This one keeps what it had, to be read. To have it here again, without what was written there since: vocorum setup --here`)
  // A fresh clone: setup builds it, so the first command is the only one.
  const unbuilt = !fs.existsSync(path.join(options.repo, 'dist/hub.mjs')) || !fs.existsSync(path.join(options.repo, 'web/dist/index.html'))
  // Pulled by hand without building: the running hub would keep the old code.
  const stale = !unbuilt && (await (await import('./updates.ts')).staleBuild(options.repo))
  if ((unbuilt || stale) && !options.dryRun) {
    if (!options.json) console.log(unbuilt ? 'First run: building the app. This takes a moment.' : 'The code is newer than its build: building it again.')
    const { build } = await import('./updates.ts')
    const { CommandError } = await import('./git.ts')
    await build(options.repo).catch((error: Error) => {
      const tail = error instanceof CommandError ? `\n${error.output.trim().split('\n').slice(-8).join('\n')}\n` : ''
      throw new Error(`The build did not finish: ${error.message}.${tail}\nRun it yourself to see more: cd ${options.repo} && pnpm install && pnpm build`)
    })
  }
  // A hub open on this computer alone listens for the app here on loopback, with its own CA;
  // that needs openssl too, but the hub works in the browser without it.
  const before = loadConfig(paths)?.privateListener
  const localOnly = (stays || options.open === true) && !options.address && (!before || before.localApp === true)
  const openssl = Boolean(await out(tool('openssl'), ['version']))
  if (!localOnly && !openssl) throw new Error(`openssl is missing. Install it first (the hub makes its own certificates with it)${WINDOWS ? ': Git for Windows includes it (https://git-scm.com/download/win)' : process.platform === 'darwin' ? '' : ': sudo apt install openssl'}.`)

  // 2. network and names
  // --open on its own never opens the hub to another device, whatever network this machine is on.
  const detected: Network = localOnly ? { address: null, kind: 'loopback', names: [], allow: [], login: null } : ownNetwork(paths, TAILNET) ?? await detectNetwork()
  const network: Network = { ...detected, ...(options.address && { address: options.address, own: undefined, kind: detected.address === options.address ? detected.kind : 'your address', login: detected.address === options.address ? detected.login : null }), ...(options.names && { names: options.names }), ...(options.allow && { allow: options.allow }) }
  const existing = loadConfig(paths), known = existing && deviceListener(existing), { inCidr } = await import('./private-listener.ts')
  const onTailnet = (address: string) => TAILNET.some((range) => inCidr(address, range))
  // Put back from a backup on another computer, or this one signed in to Tailscale anew: the old address will not come here
  // again. Only within Tailscale: a WireGuard that is off for now comes back with its own. Nor by itself into another
  // account's network, where somebody signed in for an hour: his devices are not there.
  let elsewhere = Boolean(known && !known.own && !options.address && detected.kind === 'tailscale' && detected.address !== known.address && onTailnet(known.address) && !isHere(known.address)
    && (options.yes || !existing.tailscaleLogin || detected.login === existing.tailscaleLogin))
  // The one it was on is told once this one runs, and stops. Not by itself where that one is on: this may be a copy.
  const left = known && !known.own && !known.localApp && (elsewhere || (options.address && options.address !== known.address && !isHere(known.address))) ? known : null
  const beside = left && fs.existsSync(caFiles(paths.ca).caCert) ? await askThere(caFiles(paths.ca), left.names[0] ?? left.address, left) : null
  if (beside?.in_charge && options.again && !options.here) elsewhere = false
  if (options.address && !options.allow) network.allow = detected.address === options.address ? detected.allow : [`${options.address}/32`]
  if (elsewhere && !options.allow) network.allow = known!.allowedCidrs
  // The Tailscale name points at the Tailscale address only.
  if (options.address && detected.address !== options.address && !options.names) network.names = ['hub.home.arpa']
  // The devices, their passkeys and the certificate authority go by the hub's name, not its address: a new address leaves it.
  if (known && !network.own && !options.names) {
    // One of Tailscale's leads to no address outside it. The authority may sign the other as well.
    const away = network.address !== null && !onTailnet(network.address) && known.names[0]?.endsWith('.ts.net')
    network.names = away ? [...new Set(['hub.home.arpa', ...known.names])] : known.names
  }
  const open = options.open === true || existing?.localAccess === 'open'
  // Its own device is in the account that he named there (own-way.ts), whichever this hub had before.
  const login = network.own ? network.login : existing?.tailscaleLogin ?? network.login
  // Its own device in Tailscale has a new address or name after he took it out there and signed in again.
  const moved = network.own && existing?.privateListener?.own && (existing.privateListener.address !== network.address || existing.privateListener.names[0] !== network.names[0])
  // A running hub keeps its listener unless told otherwise: a new first name means a new
  // certificate authority and new passkeys on every paired device.
  // One on loopback (an open hub's, for the app here) gives way when devices are added.
  const kept = existing?.privateListener && !options.address && !options.names && !options.allow && (!network.address || !existing.privateListener.localApp) && !moved && !elsewhere ? existing.privateListener : null
  // Another hub on this machine may hold the usual ports: take the next free ones and say so.
  const notes: string[] = []
  const hubPort = existing ? existing.port : (options.port ?? (await freePort('127.0.0.1', HUB_PORT)))
  if (!existing && options.port === undefined && hubPort !== HUB_PORT) notes.push(`port ${HUB_PORT} is taken (another hub?), so this hub uses ${hubPort}`)
  // Same address: keep its ports. A new address: the usual ports, unless something holds them there.
  let listenPort = existing?.privateListener?.port ?? DEVICE_PORT
  let httpPort = existing?.privateListener?.httpPort ?? DEVICE_HTTP_PORT
  const wanted = [listenPort, httpPort]
  if (!kept && network.address && existing?.privateListener?.address !== network.address) {
    listenPort = await freePort(network.address, listenPort)
    httpPort = await freePort(network.address, httpPort, [listenPort])
    if (listenPort !== wanted[0] || httpPort !== wanted[1]) notes.push(`${wanted.join(' or ')} is taken on ${network.address} (another hub?), so devices use ${listenPort} and ${httpPort}`)
  }
  // This computer alone (open on it, no private network found, or a loopback address given): the
  // Vocorum app here pairs over loopback, and nothing else can.
  const loopback = network.address === '127.0.0.1' || network.address === '::1' ? network.address : null
  const here = !kept && !stays && (!network.address || loopback !== null) && openssl
  const noNetwork = here && !localOnly && !network.address
  if (here) {
    const at = loopback ?? '127.0.0.1'
    listenPort = await freePort(at, listenPort)
    httpPort = await freePort(at, httpPort, [listenPort])
    if (listenPort !== wanted[0] || httpPort !== wanted[1]) notes.push(`${wanted.join(' or ')} is taken on ${at} (another hub?), so the app here uses ${listenPort} and ${httpPort}`)
  }
  const listener: PrivateListenerConfig | null = kept ?? (here ? { address: loopback ?? '127.0.0.1', port: listenPort, httpPort, names: ['localhost'], allowedCidrs: [loopback === '::1' ? '::1/128' : '127.0.0.1/32'], localApp: true } : network.address ? { address: network.address, port: listenPort, httpPort, names: network.names, allowedCidrs: network.allow, ...(network.own && { own: true as const }) } : null)
  const forDevices = listener && !listener.localApp ? listener : null
  // Only this computer before, a private network now: the device listener moves there, with a new CA.
  const moving = Boolean(forDevices && existing?.privateListener?.localApp)
  const better = kept && detected.names[0] && !kept.names.includes(detected.names[0]) ? detected.names[0] : null
  const publicUrl = forDevices ? `https://${forDevices.names[0]}:${forDevices.port}` : null

  const plan = [
    moving ? `a private network is up now (${network.kind}): the device listener moves from this computer only to ${forDevices!.address}, so your other devices can connect. Its certificate authority is new, so the Vocorum app on this computer pairs again: vocorum pair <a name for it> --app --here` : '',
    elsewhere ? `this computer has another address than the hub had: devices come in at ${forDevices!.address} now. Its name and certificate stay` : '',
    beside?.in_charge ? beside.can ? `the hub also runs at ${left!.address}: it stops there, and goes on here` : `the hub also runs at ${left!.address}, from a version that does not stop by itself. Stop it there first, or its agents do everything twice: vocorum uninstall --yes (its data is kept)` : '',
    noNetwork ? `no private network found (no Tailscale or WireGuard address), so only this computer connects. ${OTHER_DEVICES}` : '',
    unbuilt ? 'build the app first (it has not been built in this folder yet)' : stale ? `build the app again (the code is newer than its build)${existing ? ' and restart the hub' : ''}` : '',
    `state in ${paths.root}${existing ? ' (exists, kept)' : ''}, hub port ${hubPort}`,
    path.resolve(paths.root) === path.join(os.homedir(), '.vocorum') ? `a vocorum command in ${WINDOWS ? '%LOCALAPPDATA%\\Microsoft\\WindowsApps' : '~/.local/bin'} (unless one is already on your PATH)` : `no vocorum command on your PATH (this hub is not in ~/.vocorum): run it as VOCORUM_DIR=${paths.root} node ${path.join(options.repo, 'bin', 'vocorum.js')}`,
    ...notes,
    listener && !forDevices ? `HTTPS for the Vocorum app on this computer only, on ${listener.address}:${listener.port} (pair it with: vocorum pair <name> --here); never the network` : listener ? `HTTPS for your devices on ${listener.address}:${listener.port} and a setup page on ${listener.address}:${listener.httpPort}, only from ${listener.allowedCidrs.join(', ')} (${['127.0.0.1', '::1'].includes(listener.address) ? 'this computer only' : kept ? 'as before' : network.kind}); never the internet` : localOnly ? '' : 'no private network found: the hub stays on this machine only (pass --address <private ip> to change that)',
    forDevices ? `app address ${publicUrl}` : '',
    open ? `open on this computer: http://localhost:${hubPort} needs no code or passkey. Anyone and any program on this computer can read and post${forDevices ? '' : '; nothing off this computer can connect'}. Do not forward this port to other machines` : '',
    better ? `kept your current names (${kept!.names.join(', ')}). ${better} would need no DNS step on devices, but switching means reinstalling the certificate and new passkeys on every device: vocorum setup --name ${better},${kept!.names.join(',')}` : '',
    login ? `extra check: devices must be on the Tailscale account ${login}` : '',
    options.service && (await serviceManager()) ? `service: ${process.platform === 'darwin' ? `launchd agent dev.${serviceName(paths)}` : WINDOWS ? `Task Scheduler task Vocorum\\${serviceName(paths)}, at logon` : `systemd user unit ${serviceName(paths)}.service`}` : `no service${options.service ? ' manager here' : ''}: the hub runs in the background and does not start after a reboot by itself`,
  ].filter(Boolean)
  if (!options.json && (!options.again || options.dryRun)) {
    console.log('Vocorum setup will:')
    for (const line of plan) console.log(`  - ${line}`)
  }
  if (options.dryRun) return { steps: plan.map((detail) => ({ step: 'plan', status: 'planned', detail })), checks: [], network, listener, pairing: null, open: null, devices: null }
  // Not by --yes, which any trial with a copy has.
  if (beside?.in_charge && !options.here && (elsewhere || options.address)) {
    if (!process.stdin.isTTY) throw new Error(`The hub also runs at ${left!.address}, and stops there when it goes on here. Ask the person, then: vocorum setup --here`)
    if (!(await ask('Go on here, and stop it there? [y/N] '))) throw new Error('Stopped; nothing changed.')
  }
  // Opening a listener to other devices needs the person's yes, not just an agent's.
  if (forDevices && !options.yes && !elsewhere && !(existing?.privateListener?.address === forDevices.address)) {
    if (!process.stdin.isTTY) throw new Error('This opens the hub to your own devices on your private network. Ask the person, then run again with --yes.')
    if (!(await ask(moving ? 'Move it? [Y/n] ' : 'Go ahead? [y/N] ', { defaultYes: moving }))) throw new Error('Stopped; nothing changed.')
  }

  // 3. state; a new hub must not share a port with one already running
  if (!existing) {
    const port = hubPort
    const busy = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)
    if (busy) throw new Error(`Port ${port} is already in use on this machine (another hub?). Run again with --port <free port>.`)
  }
  // Where new projects go: chosen once here by the rule in machine-projects.ts, kept after.
  const config = initHub(paths, {
    ...(!existing?.projectsRoot && { projectsRoot: projectsRootFor() }),
    ...(!existing && { port: hubPort }), ...(options.open && { localAccess: 'open' as const }), ...(network.login && (network.own || !existing?.tailscaleLogin) && { tailscaleLogin: network.login }), ...(publicUrl && (!existing?.publicUrl || moved) && { publicUrl }) })
  log({ step: 'state', status: existing ? 'already' : 'done', detail: `${paths.root} (owner ${config.ownerUsername}, port ${config.port})` })

  // 4. private listener (same as `vocorum private setup`)
  // A running hub is restarted for what it only reads at start: a new build, open access
  // turned on, or a new listener.
  let restart = stale || (options.open === true && existing !== null && existing.localAccess !== 'open')
  if (options.here && takeBack(paths)) {
    restart = true
    // Its service went as it stepped back: set up again, as after a restore.
    ;(await import('./backup.ts')).agentWaits(paths)
    log({ step: 'here again', status: 'done', detail: `the hub at ${gone!.address} stops once it hears it` })
  }
  if (listener) {
    const same = JSON.stringify(existing?.privateListener ?? null) === JSON.stringify(listener)
    const { PrivateListener } = await import('./private-listener.ts')
    const prepared = new PrivateListener(listener, paths.ca, { attach: () => {}, tailscaleLogins: () => new Map() })
    const ca = await prepared.prepare({ reissueBroad: true })
    if (!same) initHub(paths, { privateListener: listener })
    if (left && forDevices && listener.address !== left.address) cameFrom(paths, { address: left.address, port: left.port })
    restart ||= !same || ca.reissued
    const { fingerprint } = await import('./ca.ts')
    log({ step: 'private listener', status: same ? 'already' : 'done', detail: `https://${listener.names[0]}:${listener.port}, CA ${fingerprint(prepared.files.caCert).slice(0, 23)}…${ca.reissued ? ' (new CA: reinstall it on every device)' : ''}` })
  } else log({ step: 'private listener', status: 'skipped', detail: localOnly ? (openssl ? 'not asked for: this computer only' : 'openssl is missing, so the Vocorum app cannot pair here; the browser works') : 'no private network' })
  if (open) log({ step: 'open access', status: existing?.localAccess === 'open' ? 'already' : 'done', detail: `http://localhost:${config.port} on this computer, no code or passkey` })

  // 5. service, or a background process where there is no service manager
  const manager = options.service ? await serviceManager() : null
  if (options.service && !manager) log({ step: 'service', status: 'skipped', detail: 'no service manager here (no systemd user session); the hub runs in the background instead and does not start after a reboot by itself', fix: rebootLine(paths, options.repo) })
  if (options.service && manager) {
    if (WINDOWS) {
      const { changed, file } = await installTask(paths, options.repo, serviceName(paths))
      if (changed || restart || (await down(config, paths))) await restartTask(serviceName(paths), config.port)
      log({ step: 'service', status: changed ? 'done' : 'already', detail: `Task Scheduler task Vocorum\\${serviceName(paths)} (${file}), starts at logon` })
    } else if (process.platform === 'darwin') {
      const file = launchdFile(serviceName(paths))
      const body = launchdPlist(paths, options.repo)
      const same = fs.existsSync(file) && fs.readFileSync(file, 'utf8') === body
      if (!same) {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        writeWhole(file, body)
      }
      // Also one that is as it was but stopped.
      await loadLaunchd(serviceName(paths), { changed: !same, restart })
      log({ step: 'service', status: same ? 'already' : 'done', detail: file })
    } else {
      const file = path.join(os.homedir(), `.config/systemd/user/${serviceName(paths)}.service`)
      const body = unitFile(paths, options.repo)
      // Never overwrite a unit someone wrote by hand; it may run a different checkout. One this
      // setup wrote with the flags of an earlier version is updated.
      const ours = fs.existsSync(file) && earlierUnit(fs.readFileSync(file, 'utf8'), paths, options.repo)
      const exists = fs.existsSync(file) && !ours
      if (!exists) {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        writeWhole(file, body)
        await out('systemctl', ['--user', 'daemon-reload'])
        await out('systemctl', ['--user', 'enable', '--now', serviceName(paths)])
        if (ours) await out('systemctl', ['--user', 'restart', serviceName(paths)])
      } else if (restart || (await down(config, paths))) await out('systemctl', ['--user', 'restart', serviceName(paths)])
      // The hub starts with the computer and goes on when nobody is logged in: every account may ask for that itself.
      let linger = await lingers()
      if (!linger && !exists && (await out('loginctl', ['--no-ask-password', 'enable-linger'])) !== null && (linger = await lingers())) fs.writeFileSync(lingerMark(paths), '')
      log({ step: 'service', status: exists ? 'already' : 'done', detail: `${file}${exists && fs.readFileSync(file, 'utf8') !== body ? ' (kept your own unit)' : ''}${linger ? '' : ', stops when you log out'}`, ...(!linger && { fix: 'loginctl enable-linger $USER' }) })
    }
    // A hub Kimaki an earlier version set up: today's defaults (kimaki-setup.ts).
    const kimaki = await (await import('./kimaki-setup.ts')).kimakiDefaults(paths).catch((error: Error) => error)
    if (kimaki instanceof Error) log({ step: 'kimaki', status: 'failed', detail: `its service could not be brought up to date: ${kimaki.message}` })
    else if (kimaki) log({ step: 'kimaki', status: kimaki.changed ? 'done' : 'already', detail: kimaki.changed ? `${kimaki.file}: coordinator mode off (a message in a project channel starts its own thread); restarted` : kimaki.file })
    // 6. wait for it
    let latency: number | null | 'other' = null
    for (let i = 0; i < 30 && latency === null; i++) {
      latency = await hubLatency(config, paths)
      if (latency === 'other') throw new Error(`Port ${config.port} is held by something else. Give this hub its own port: vocorum init --port <free port>`)
      if (latency === null) await new Promise((r) => setTimeout(r, 1000))
    }
    log({ step: 'start', status: latency === null ? 'failed' : 'done', detail: latency === null ? 'the hub did not answer within 30 s' : `answering in ${latency} ms`, ...(latency === null && { fix: manager === 'systemd' ? `journalctl --user -u ${serviceName(paths)} -n 50` : `the end of ${path.join(paths.root, 'hub.log')}` }) })
  } else {
    let latency = await hubLatency(config, paths)
    if (latency === 'other') throw new Error(`Port ${config.port} is held by something else. Give this hub its own port: vocorum init --port <free port>`)
    // One that has the folder runs, though its port is closed while it starts.
    const starting = typeof latency === 'number' ? null : folderOwner(paths)
    const running = typeof latency === 'number' || starting?.what === 'hub'
    // Whether the running hub is one this setup started: asked before stopping it, which forgets its pid.
    const ours = backgroundPid(paths) !== null
    if (running && restart) await stopBackground(paths)
    if (!running || restart) {
      if (running && !ours && restart) log({ step: 'start', status: 'skipped', detail: 'a hub I did not start is running; restart it to apply this' })
      else {
        const from = logSize(paths)
        await startBackground(paths, options.repo)
        latency = null
        // One that has ended does not come back by itself: no wait for it. One that runs gets the time
        // its databases may take (update-stage.ts), and is not called down when it takes longer.
        const wait = (await import('./update-stage.ts')).startAllowance(paths)
        const began = performance.now()
        do {
          await new Promise((r) => setTimeout(r, 500))
          latency = await hubLatency(config, paths)
        } while (latency === null && backgroundPid(paths) && performance.now() - began < wait * 1000)
        if (typeof latency === 'number') await startAgentsAgain(paths.root, path.join(paths.root, 'talk'))
        log({ step: 'start', status: typeof latency === 'number' ? 'done' : 'failed', detail: typeof latency === 'number' ? `in the background, answering in ${latency} ms (log: ${path.join(paths.root, 'hub.log')})` : backgroundPid(paths) ? `the hub is still starting after ${wait} s` : ['the hub did not start', lastWords(paths, from)].filter(Boolean).join(': '), ...(typeof latency !== 'number' && { fix: `tail -50 ${path.join(paths.root, 'hub.log')}` }) })
      }
    } else log({ step: 'start', status: 'already', detail: typeof latency === 'number' ? `answering in ${latency} ms` : `starting (pid ${starting?.pid})` })
  }

  // 7. a `vocorum` command on PATH, so people and their agents can just type it
  const { ownCommand } = await import('./own-command.ts')
  log({ step: 'command', ...(await ownCommand(paths, options.repo)) })

  // 8. checks, and a first device when there is none
  // The private listener comes up a moment after loopback answers.
  if (listener && typeof (await hubLatency(config, paths)) === 'number') await listening(listener.address, listener.port, 10_000)
  const checks = await doctor(paths, { repo: options.repo })
  let pairing: { code: string; ttlMinutes: number } | null = null
  const { outsideStore } = await import('./store.ts')
  const store = outsideStore(paths)
  await store.migrate()
  try {
    const paired = (await store.listDevices()).filter((d) => !d.revokedAt && !d.local)
    const older = stillPaired(paired, existing?.privateListener ?? null, listener)
    if (older) log({ step: 'devices', status: 'already', detail: older, fix: 'then remove the old one: vocorum devices revoke <id>' })
    // A first code only where a device can use one.
    if (forDevices && paired.length === 0 && options.pair !== false) pairing = { code: await store.createPairing('first device', { ttlMs: 30 * 60_000 }), ttlMinutes: 30 }
  } finally {
    store.close()
  }
  return { steps, checks, network, listener, pairing, open: open ? `http://localhost:${config.port}` : null, devices: publicUrl ?? existing?.publicUrl ?? null }
}
