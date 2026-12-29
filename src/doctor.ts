// `vocorum doctor`: checks every layer a device or bot goes through, and for
// anything wrong prints the one command that fixes it. Read only. Safe to run
// any time, including by an agent (--json).

import crypto from 'node:crypto'
import dns from 'node:dns/promises'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createClient } from '@libsql/client'
import { kimakiDbMade } from './kimaki-db.ts'
import { openSqlite } from './sqlite.ts'
import { deviceListener, loadConfig, readSecret, type HubConfig, type HubPaths } from './config.ts'
import { awayHere } from './connect-machine.ts'
import { freeMb, LEAST_MB, LOW_MB } from './disk-room.ts'
import { drivers } from './full-access.ts'
import { gets } from './gets.ts'
import type { HealthGroup } from './setup-health.ts'
import { findsFfmpeg } from './ffmpeg.ts'
import { folderOwner } from './folder-owner.ts'
import { nameCheck } from './hub-name.ts'
import { launchdLabel, launchdState, listeningSockets, NODE_MIN, nodeSupported, taskName, taskState, tailscale, tool, WINDOWS } from './platform.ts'

const run = promisify(execFile)

export type Check = { id: string; status: 'ok' | 'warn' | 'fail' | 'skip'; detail: string; fix?: string
  /** Its detail is a sentence for everybody (gets.ts): the app shows it as it is, with this name and what a press does. */
  said?: { title: string; group: HealthGroup; open?: { section: string; label: string }; /** The button's word, for gets.ts cure(). `of`: what it asks for there, where that is not the line itself. */ cure?: string; of?: string; commands?: string[]; ignorable?: true } }

async function quiet(cmd: string, args: string[]) {
  try {
    return (await run(cmd, args, { timeout: 5000 })).stdout
  } catch {
    return null
  }
}

// Milliseconds for the hub to answer an admin request with our token; null when
// nothing answers; 'other' when something else (another hub) holds the port. Asked without the
// token first: a program that is no hub may answer 404 to anything, and is not handed our token.
export async function hubLatency(config: HubConfig, paths: HubPaths): Promise<number | null | 'other'> {
  const started = performance.now()
  try {
    const ask = async (headers: Record<string, string>) => {
      const res = await fetch(`http://127.0.0.1:${config.port}/admin/none`, { headers, signal: AbortSignal.timeout(5000) })
      await res.arrayBuffer()
      return res.status
    }
    if ((await ask({})) !== 403) return 'other'
    return (await ask({ authorization: `Bearer ${readSecret(paths.adminToken)}` })) === 404 ? Math.round((performance.now() - started) / 2) : 'other'
  } catch {
    return null
  }
}

// The hosts file first, then DNS with a short timeout. getaddrinfo cannot be
// cancelled and would keep the process alive for seconds on a name nobody answers.
async function resolveName(name: string): Promise<string | null> {
  try {
    for (const line of fs.readFileSync('/etc/hosts', 'utf8').split('\n')) {
      const [ip, ...names] = line.replace(/#.*/, '').trim().split(/\s+/)
      if (ip && names.includes(name)) return ip
    }
  } catch {}
  const resolver = new dns.Resolver({ timeout: 1000, tries: 1 })
  const timer = setTimeout(() => resolver.cancel(), 1500)
  try {
    return (await resolver.resolve4(name))[0] ?? null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

// TLS to the private listener with only our CA trusted, as a device would see it.
function tlsCheck(address: string, port: number, name: string, ca: Buffer): Promise<string | null> {
  return new Promise((resolve) => {
    const req = https.request({ host: address, port, servername: name, ca, path: '/', method: 'HEAD', headers: { host: `${name}:${port}` }, timeout: 5000 }, (res) => {
      res.resume()
      resolve(null)
    })
    req.on('timeout', () => req.destroy(new Error('timed out')))
    req.on('error', (error) => resolve(error.message))
    req.end()
  })
}

async function pairedDevices(paths: HubPaths, config: HubConfig): Promise<number> {
  if (!fs.existsSync(paths.hubDb)) return 0
  const hubDb = openSqlite(paths.hubDb)
  try {
    // The browsers of an open computer share one device row; it is not a paired device.
    // A hub not yet started on this version has no mark: that row was found by its name.
    const count = (open: string) => hubDb.execute(`SELECT count(*) AS n FROM devices WHERE revoked_at IS NULL${config.localAccess === 'open' ? open : ''}`)
    return Number((await count(' AND local = 0').catch(() => count(" AND name != 'This computer'")).catch(() => ({ rows: [{ n: 0 }] }))).rows[0]?.['n'] ?? 0)
  } finally {
    hubDb.close()
  }
}

// Which of the levels in docs/security-levels.md this hub is on, and the step to the next.
// paired: a device of his is signed in, so it does get in: at the address of a proxy in front of the hub,
// or over a port he forwards.
export function securityLevel(config: HubConfig, paired = false): string {
  const listener = deviceListener(config)
  const open = config.localAccess === 'open'
  const tailnet = listener ? /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(listener.address) || /^fd7a:115c:a1e0:/i.test(listener.address) : false
  if (!listener && open) return 'level 1 of 4, open on this computer: no other device can connect (next: vocorum setup adds your devices)'
  if (!listener && (config.publicUrl || paired)) return 'level 3 of 4, every browser pairs'
  if (!listener) return 'no browser can get in yet: nothing is open and no device can connect (next: vocorum setup adds your devices, or vocorum setup --open opens this computer)'
  if (open) return 'level 2 of 4, your paired devices, and this computer with no sign-in (next: vocorum config set localAccess off)'
  if (config.tailscaleLogin && tailnet) return 'level 4 of 4, paired devices that are also on your Tailscale account (or a friend\'s)'
  return `level 3 of 4, every browser pairs${tailnet ? ' (next: vocorum config set tailscaleLogin <your Tailscale login>)' : ''}`
}

// How many files of the history still live only on Discord, and how many it had already deleted. Every
// message is looked at, on the hub's own thread when the app asks: a slice at a time, with a turn for
// everything else between them.
// A voice note whose recording has not come over yet; Discord never said it lost it (mirror-voice.ts).
const PENDING = "coalesce(json_extract(j.value, '$.missing'), 0) = 1 AND coalesce(json_extract(j.value, '$.gone'), 0) = 0 AND json_extract(j.value, '$.mirror_voice_source') IS NOT NULL"
export async function filesLeft(twinDb: string, slice = 40_000): Promise<{ gone: number; left: number }> {
  const twin = openSqlite(twinDb)
  const total = { gone: 0, left: 0 }
  try {
    const last = Number((await twin.execute('SELECT max(rowid) AS n FROM Message')).rows[0]?.['n'] ?? 0)
    for (let after = 0; after < last; after += slice) {
      const row = (await twin.execute({
        sql: `SELECT sum(coalesce(json_extract(j.value, '$.missing'), 0) = 1 AND NOT (${PENDING})) AS gone, sum((${PENDING}) OR coalesce(json_extract(j.value, '$.missing'), 0) = 0 AND (json_extract(j.value, '$.url') LIKE 'https://cdn.discordapp.com/%' OR json_extract(j.value, '$.url') LIKE 'https://media.discordapp.net/%')) AS left FROM Message m, json_each(m.attachments) j WHERE m.rowid > ? AND m.rowid <= ? AND m.attachments != '[]'`,
        args: [after, after + slice],
      })).rows[0]
      total.gone += Number(row?.['gone'] ?? 0)
      total.left += Number(row?.['left'] ?? 0)
      await new Promise((resolve) => setImmediate(resolve))
    }
    return total
  } finally {
    twin.close()
  }
}

/** The chats of this hub; null where that cannot be told. */
async function channelsHere(paths: HubPaths): Promise<Set<string> | null> {
  if (!fs.existsSync(paths.twinDb)) return null
  const twin = openSqlite(paths.twinDb)
  try {
    return new Set((await twin.execute('SELECT CAST(id AS TEXT) AS id FROM Channel')).rows.map((r) => String(r['id'])))
  } catch {
    return null
  } finally {
    twin.close()
  }
}

type Published = { /** This hub: to the whole internet, or to his own network. */ hub: 'internet' | 'network' | null; /** Something else, to the internet. */ other: boolean }
/** What `tailscale funnel status` tells of. Another program shared with his own devices alone has nothing to do with Vocorum. */
export function publishes(status: string, ports: Array<number | null | undefined>): Published {
  const told: Published = { hub: null, other: false }
  // An address says who reaches it, and its targets stand under it.
  let open = /^# Funnel on:/m.test(status) && !status.includes('(Funnel on)')
  for (const line of status.split('\n')) {
    const who = /\((Funnel on|tailnet only)\)/.exec(line)
    if (who) open = who[1] === 'Funnel on'
    // A folder or a text has no port, and is there for the internet all the same.
    if (/^\|-- \S+\s+(path|text)\s/.test(line)) told.other ||= open
    const target = /^\|--.*\bproxy (.+)|^\|--> (.+)/.exec(line)
    if (!target) continue
    const port = Number(/:(\d+)(?:\/\S*)?\s*$/.exec(target[1] ?? target[2]!)?.[1])
    if (!ports.includes(port)) told.other ||= open
    else if (told.hub !== 'internet') told.hub = open ? 'internet' : 'network'
  }
  // In words this does not know.
  if (!told.hub && /\(Funnel on\)|^# Funnel on:/m.test(status)) told.other = true
  return told
}

// Whether this computer's clock is behind: what was written here last, or the version that runs, is from later.
export async function clockBehind(paths: HubPaths, now = Date.now()): Promise<{ says: string; from: string } | null> {
  const { versionDate } = await import('./updates.ts')
  let last = versionDate(paths)
  if (fs.existsSync(paths.twinDb)) {
    const twin = openSqlite(paths.twinDb)
    try {
      const at = (await twin.execute('SELECT timestamp FROM Message ORDER BY rowid DESC LIMIT 1')).rows[0]?.['timestamp']
      if (at != null) last = Math.max(last, new Date(typeof at === 'string' ? at : Number(at)).getTime() || 0)
    } catch {} finally { twin.close() }
  }
  const shown = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 16)
  return last - now > 10 * 60_000 ? { says: shown(now), from: shown(last) } : null
}

export async function doctor(paths: HubPaths, { repo = path.resolve(import.meta.dirname, '..') }: { repo?: string } = {}): Promise<Check[]> {
  const checks: Check[] = []
  findsFfmpeg(paths)
  // A fix only goes with a problem: on an ok line it reads as if something were wrong.
  const add = (id: string, status: Check['status'], detail: string, fix?: string) => checks.push({ id, status, detail, ...(fix && status !== 'ok' && status !== 'skip' && { fix }) })

  add('node', nodeSupported() ? 'ok' : 'fail', `Node ${process.versions.node}`, nodeSupported() ? undefined : `Install Node.js ${NODE_MIN} or newer (the current LTS is fine)`)
  add('openssl', (await quiet(tool('openssl'), ['version'])) ? 'ok' : 'warn', 'openssl makes the hub\'s own certificates', 'Install openssl (needed for the private listener)')
  add('ffmpeg', (await quiet('ffmpeg', ['-version'])) ? 'ok' : 'warn', 'ffmpeg converts voice notes', 'Some voice notes from phones do not play without it. Turn on Voice notes in Setup and health, or install ffmpeg')
  const built = fs.existsSync(path.join(repo, 'dist/hub.mjs')) && fs.existsSync(path.join(repo, 'web/dist/index.html'))
  const { failedUpdate, modeOf, publisherSilent, staleBuild } = await import('./updates.ts')
  const stale = built && (await staleBuild(repo))
  add('build', !built ? 'fail' : stale ? 'warn' : 'ok', !built ? 'dist/hub.mjs or web/dist is missing' : stale ? 'built before the newest commit, so the hub runs older code' : 'hub and app are built', !built || stale ? `vocorum setup (builds it), or: cd ${repo} && pnpm install && pnpm build, then vocorum restart` : undefined)

  const config = loadConfig(paths)
  if (!config) {
    add('config', 'fail', `No hub at ${paths.root}`, 'vocorum setup')
    return checks
  }
  add('config', 'ok', `${paths.root}, port ${config.port}`)
  const gone = (await import('./moved.ts')).readMoved(paths)?.to
  if (gone) add('elsewhere', 'warn', `The hub runs on another computer now, at ${gone.address}. This one keeps what it had, to be read`, 'To have it here again, without what was written there since: vocorum setup --here')
  // With the checks off nobody has asked.
  if (modeOf(config) !== 'off' && publisherSilent(paths)) add('publisher', 'warn', 'No word from the publisher for 30 days', 'Is this computer online, and its clock right? Then ask whoever publishes your version')
  const failed = failedUpdate(paths)
  if (failed) add('update', 'warn', `The last update did not go in. ${failed}`, `What happened stands in ${path.join(paths.root, 'update.log')}`)
  const loose: string[] = []
  // Windows has no file modes; a folder in the user's profile is theirs alone by default.
  if (WINDOWS) add('permissions', 'skip', 'Windows: protected by your user profile, not file modes')
  else if ((fs.statSync(paths.root).mode & 0o077) !== 0) loose.push(paths.root)
  // The databases inherit the folder's protection; the secrets are 0600 on their own as well.
  if (!WINDOWS) for (const file of [paths.config, paths.adminToken, paths.signingKey]) if (fs.existsSync(file) && (fs.statSync(file).mode & 0o077) !== 0) loose.push(file)
  if (!WINDOWS) add('permissions', loose.length ? 'fail' : 'ok', loose.length ? `readable by other users: ${loose.join(', ')}` : 'state folder 0700, secrets 0600', loose.length ? `chmod 700 ${paths.root} && chmod 600 ${loose.filter((f) => f !== paths.root).join(' ')}` : undefined)

  const { serviceName, serviceManager, backgroundPid, rebootLine } = await import('./setup.ts')
  const unit = serviceName(paths)
  const manager = await serviceManager()
  const background = backgroundPid(paths)
  // On a hub that is open on this computer alone, plain `vocorum setup` would offer to add devices as well.
  const again = config.localAccess === 'open' && !deviceListener(config) ? 'vocorum setup --open' : 'vocorum setup'
  if (background) add('service', 'ok', `no service: the hub runs in the background (pid ${background})`)
  else if (process.platform === 'linux' && !manager) add('service', 'warn', 'no service manager here (no systemd user session)', 'vocorum setup starts the hub in the background')
  else if (process.platform === 'linux') {
    // is-active exits non-zero when the unit is not active, so read its output either way.
    const state = await run('systemctl', ['--user', 'is-active', unit], { timeout: 5000 }).then((r) => r.stdout.trim(), (e: { stdout?: string }) => (e.stdout ?? '').trim() || 'not installed')
    add('service', state === 'active' ? 'ok' : 'warn', `${unit}.service is ${state}`, `${again} (installs and starts it), or systemctl --user start ${unit}`)
  } else if (process.platform === 'darwin') {
    const state = await launchdState(unit)
    add('service', state === 'running' ? 'ok' : 'warn', state ? `launchd agent ${launchdLabel(unit)} is ${state}` : `no launchd agent ${launchdLabel(unit)}`, state === 'running' ? undefined : `${again} (installs and starts it), or vocorum restart`)
  } else if (WINDOWS) {
    const state = await taskState(unit)
    add('service', state === 'Running' ? 'ok' : 'warn', state ? `Task Scheduler task ${taskName(unit)} is ${state.toLowerCase()}` : `no Task Scheduler task ${taskName(unit)}`, state === 'Running' ? undefined : `${again} (installs and starts it), or vocorum restart`)
  }
  const behind = await clockBehind(paths)
  add('clock', behind ? 'fail' : 'ok', behind ? `this computer's clock says ${behind.says} UTC, and what was written here last is from ${behind.from} UTC` : `${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC`, 'Set the clock of this computer to the right time')
  const room = freeMb(paths.root)
  add('disk', room < LEAST_MB ? 'fail' : room < LOW_MB ? 'warn' : 'ok', `${room} MB free where the hub keeps its data`, room < LOW_MB ? 'Free some space on that disk: when it is full, no message can be saved' : undefined)
  const latency = await hubLatency(config, paths)
  // One that has the folder is starting: its port opens once it knows its bots and sign-ins.
  const starting = latency === null ? folderOwner(paths) : null
  const minutes = starting ? Math.floor((Date.now() - Date.parse(starting.at)) / 60_000) : 0
  if (starting?.what === 'hub' && minutes < 2) add('hub', 'warn', `starting (pid ${starting.pid}): its port opens once it knows its bots and sign-ins`, 'vocorum doctor again in a moment')
  else if (starting?.what === 'hub') add('hub', 'fail', `started ${minutes} minutes ago (pid ${starting.pid}) and does not answer on loopback yet`, `vocorum restart; then ${WINDOWS ? 'read the end of' : 'tail -50'} ${path.join(paths.root, 'hub.log')}${manager === 'systemd' ? ` or journalctl --user -u ${unit} -n 50` : ''}`)
  else if (latency === null) add('hub', 'fail', 'the hub does not answer on loopback', manager === 'systemd' ? `vocorum restart; then journalctl --user -u ${unit} -n 50` : `vocorum restart; then ${WINDOWS ? 'read the end of' : 'tail -50'} ${path.join(paths.root, 'hub.log')}`)
  else if (latency === 'other') add('hub', 'fail', `port ${config.port} is held by something else (another hub?)`, `vocorum config get port; give this hub its own port with: vocorum init --port <free port>`)
  else add('hub', latency > 300 ? 'warn' : 'ok', `answers in ${latency} ms`, latency > 300 ? 'Something is keeping it busy (often an import). vocorum discord status' : undefined)
  if (typeof latency === 'number') {
    const stats = await fetch(`http://127.0.0.1:${config.port}/admin/stats`, { headers: { authorization: `Bearer ${readSecret(paths.adminToken)}` }, signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? (r.json() as Promise<{ rss: number; heapUsed: number; uptimeS: number }>) : null), () => null)
    if (stats) {
      const mb = Math.round(stats.rss / 1048576)
      // A hub long in use, with years of messages, stays under 450.
      const much = mb > 600
      add('memory', much ? 'warn' : 'ok', `${mb} MB in use (heap ${Math.round(stats.heapUsed / 1048576)} MB), up ${Math.round(stats.uptimeS / 3600)} h`, much ? 'vocorum restart; if it climbs back, check that the service runs node with the memory flags (vocorum setup updates a unit it wrote)' : undefined)
    }
  }

  const devices = await pairedDevices(paths, config)
  add('security-level', 'ok', securityLevel(config, devices > 0))
  if (config.localAccess === 'open') add('local-access', 'ok', `open: http://localhost:${config.port} on this computer needs no code or passkey. Do not forward this port to other machines (ask for pairing here too: vocorum config set localAccess off)`)
  const listener = config.privateListener
  // Open on this computer alone is a choice, not a fault.
  if (listener && !deviceListener(config)) add('private-listener', 'ok', `this computer only: the Vocorum app here pairs with vocorum pair <name> --here on ${listener.address}:${listener.port}; no other device can connect (add them: vocorum setup)`)
  if (!listener && config.localAccess === 'open') add('private-listener', 'ok', 'off: no other device can connect (add your phone or another computer: vocorum setup)')
  else if (!listener && config.publicUrl) add('private-listener', 'skip', `off: devices come in at ${config.publicUrl}`)
  else if (!listener) add('private-listener', 'warn', 'off: only this machine can reach the hub', 'vocorum setup (or: vocorum private setup --address <private ip>)')
  else {
    const caFile = path.join(paths.ca, 'ca.crt')
    const certFile = path.join(paths.ca, 'server.crt')
    const locals = listener.own ? null : await listeningSockets()
    if (listener.own) add('listen-address', 'ok', `a device of its own in Tailscale, ${listener.names[0]}: Settings, Devices says how it stands`)
    if (locals !== null) {
      const lines = locals.filter((local) => [listener.port, listener.httpPort].some((p) => p && local.endsWith(`:${p}`)))
      const wild = lines.filter((local) => /^(0\.0\.0\.0|\*|\[::\]):/.test(local))
      const on = (address: string) => lines.filter((local) => local.replace(/^\[|\]?:\d+$/g, '') === address)
      const ours = on(listener.address)
      // The same ports on loopback are the hub's too, for an app on this computer (vocorum pair --here).
      const here = ours.length ? on('127.0.0.1').filter((l) => !ours.includes(l)) : []
      const ports = [listener.port, listener.httpPort].filter((p): p is number => p !== null)
      const missing = ports.filter((p) => !ours.some((local) => local.endsWith(`:${p}`)))
      const others = lines.filter((l) => !ours.includes(l) && !here.includes(l))
      const status = wild.length || missing.length ? 'fail' : 'ok'
      const detail = wild.length ? 'a hub port listens on every address' : missing.length ? `port ${missing.join(' and ')} is not listening on ${listener.address}${others.some((o) => !/^(127\.|\[::1\])/.test(o)) ? ` (held on ${others.join(', ')}: another hub?)` : ''}` : `ports ${ports.join(' and ')} only on ${listener.address}${here.length ? ' and this computer itself (127.0.0.1)' : ''}`
      add('listen-address', status, detail, status === 'ok' ? undefined : `vocorum restart; if another hub holds the ports, give this one others: vocorum private setup --address <ip> --port <n> --http-port <n>`)
    }
    if (fs.existsSync(certFile) && fs.existsSync(caFile)) {
      const cert = new crypto.X509Certificate(fs.readFileSync(certFile))
      const days = Math.floor((new Date(cert.validTo).getTime() - Date.now()) / 86_400_000)
      const sans = cert.subjectAltName ?? ''
      const missing = listener.names.filter((n) => !sans.includes(`DNS:${n}`))
      add('certificate', days < 14 || missing.length ? 'fail' : 'ok', `valid ${days} more days${missing.length ? `, missing names ${missing.join(', ')}` : ''}`, days < 14 || missing.length ? `vocorum restart (renews on start)` : undefined)
      add('ca-fingerprint', 'ok', new crypto.X509Certificate(fs.readFileSync(caFile)).fingerprint256)
      const ca = fs.readFileSync(caFile)
      const error = await tlsCheck(listener.own ? '127.0.0.1' : listener.address, listener.port, listener.names[0]!, ca)
      add('https', error ? 'fail' : 'ok', error ? `HTTPS to ${listener.names[0]} failed: ${error}` : `https://${listener.names[0]}:${listener.port} answers with our certificate`, error ? `vocorum private status; vocorum restart` : undefined)
    } else add('certificate', 'fail', 'no server certificate yet', `vocorum restart`)
    const named = await nameCheck(config)
    if (named) checks.push(named)
    for (const name of deviceListener(config) && !listener.own ? listener.names : []) {
      if (named && name === listener.names[0]) continue
      const found = await resolveName(name)
      const tailnetName = name.endsWith('.ts.net')
      if (found === listener.address) add(`name ${name}`, 'ok', `resolves to ${found} here${tailnetName ? ' (Tailscale names it, so devices need no DNS setup)' : ''}`)
      // Only the devices know it, from their profile; one that is signed in found it.
      else if (name === listener.names[0] && !found && !tailnetName && devices) add(`name ${name}`, 'ok', 'does not resolve on this machine, only on your devices')
      else if (name === listener.names[0]) add(`name ${name}`, tailnetName ? 'fail' : 'warn', found ? `resolves to ${found}, not ${listener.address}` : 'does not resolve on this machine', tailnetName ? 'tailscale status (is MagicDNS on?)' : `Devices need the profile or a hosts line: ${listener.address} ${name}`)
    }
    if (config.publicUrl && !listener.names.some((n) => config.publicUrl!.includes(n)) && !config.publicUrl.includes(listener.address)) add('public-url', 'warn', `publicUrl ${config.publicUrl} is not on the listener`, `vocorum config set publicUrl https://${listener.names[0]}:${listener.port}`)
  }

  if (fs.existsSync(paths.hubDb)) {
    const hubDb = openSqlite(paths.hubDb)
    const twin = fs.existsSync(paths.twinDb) ? openSqlite(paths.twinDb) : null
    try {
      const bots = (await hubDb.execute('SELECT machine FROM bots WHERE revoked_at IS NULL').catch(() => ({ rows: [] }))).rows.map((r) => String(r['machine']))
      const away = typeof latency === 'number' ? await awayHere(config, paths, bots) : null
      if (away) add('bots', 'warn', `active: ${bots.join(', ')}, but ${away} is not connected now`, 'vocorum kimaki connect')
      else add('bots', bots.length ? 'ok' : 'warn', bots.length ? `active: ${bots.join(', ')}` : 'no bots yet', bots.length ? undefined : 'vocorum kimaki setup <machine> (a Kimaki on this machine), or vocorum bots add <machine> --out <file> for another bot')
      if (!listener && config.localAccess === 'open') add('devices', 'ok', 'this computer needs no pairing')
      else add('devices', devices ? 'ok' : 'warn', `${devices} paired`, devices ? undefined : config.privateListener?.localApp ? 'In the app on this computer: Settings, Devices, Add a device. It leads to Tailscale first, because no other device can connect yet' : 'vocorum pair phone')
      if (twin) {
        // Who can drive agents (and so gets a shell on the machines): Kimaki role, Administrator, Manage Server.
        const rows = async (sql: string) => (await twin.execute(sql)).rows as unknown as Array<Record<string, string>>
        const members = await rows('SELECT m.guildId, m.userId, m.roles, u.username FROM GuildMember m JOIN User u ON u.id = m.userId WHERE u.bot = 0')
        const can = drivers({ guilds: await rows('SELECT id, ownerId FROM Guild') as never, roles: await rows('SELECT id, guildId, name, permissions FROM Role') as never, members: members as never })
        can.delete(config.ownerUserId)
        // Only someone with a device gets in at all: a member brought from Discord has none until they pair.
        const paired = new Set((await hubDb.execute('SELECT DISTINCT user_id FROM devices WHERE revoked_at IS NULL AND user_id IS NOT NULL').catch(() => ({ rows: [] }))).rows.map((r) => String(r['user_id'])))
        const shell = new Set<string>()
        const later = new Set<string>()
        for (const m of members) if (can.has(m['userId']!)) (paired.has(m['userId']!) ? shell : later).add(m['username']!)
        const fix = 'Remove the Kimaki role, Administrator or Manage Server from anyone who should not have a shell'
        if (shell.size) add('agent-access', 'warn', `besides you, these people can drive agents (a shell on your machines): ${[...shell].join(', ')}`, fix)
        else add('agent-access', 'ok', `only you can drive agents${later.size ? `; ${[...later].join(', ')} could too once they pair a device (their role allows it)` : ''}`)
      }
    } finally {
      hubDb.close()
      twin?.close()
    }
  }

  const kimakiData = path.join(paths.root, 'kimaki-data', 'kimaki.db')
  if (kimakiDbMade(kimakiData)) {
    const db = createClient({ url: `file:${kimakiData}` })
    try {
      const all = (await db.execute('SELECT channel_id, directory FROM channel_directories').catch(() => ({ rows: [] }))).rows
      // Kimaki remembers a folder also after its channel was deleted, which is how a person says he is done with it.
      const chats = await channelsHere(paths)
      const here = all.filter((r) => !chats || chats.has(String(r['channel_id']))).map((r) => ({ id: String(r['channel_id']), dir: String(r['directory']) }))
      const dirs = [...new Set(here.map((p) => p.dir))], missing = here.filter((p) => !fs.existsSync(p.dir))
      // Those that a press brings back have a line each.
      const back = (await import('./project-origins.ts')).originChecks(paths, missing), again = new Set(missing.filter((p) => back.some((c) => c.id === `project ${p.id}`)).map((p) => p.dir))
      const gone = [...new Set(missing.map((p) => p.dir))].filter((d) => !again.has(d))
      checks.push(...back)
      add('kimaki-projects', gone.length ? 'warn' : 'ok', gone.length ? `project folders that no longer exist: ${gone.join(', ')}` : `${dirs.length - again.size} project folders exist`, gone.length ? 'Move the folder back, or delete its channel in the app; vocorum projects add <folder> gives it a new one' : undefined)
    } finally {
      db.close()
    }
  }

  const importReport = path.join(paths.root, 'import', 'report.json')
  if (fs.existsSync(importReport)) {
    const raw = JSON.parse(fs.readFileSync(importReport, 'utf8')) as { finished?: string | null; guilds?: Record<string, { gaps?: Record<string, unknown>; files_failed?: number; files_refused?: number }> }
    // Older imports wrote one entry per server at the top level, with no finish time.
    const guilds = Object.values(raw.guilds ?? (raw as Record<string, { gaps?: Record<string, unknown>; files_failed?: number; files_refused?: number }>)).filter((g) => g && typeof g === 'object')
    const finished = raw.guilds ? Boolean(raw.finished) : true
    const gaps = guilds.reduce((n, g) => n + Object.keys(g.gaps ?? {}).length, 0)
    // Files are counted in the hub, not the report: a later run may have copied them, and a
    // file Discord already deleted is gone for good, so it is no reason to warn.
    let failed = guilds.reduce((n, g) => n + (g.files_failed ?? 0), 0)
    const refused = guilds.reduce((n, g) => n + (g.files_refused ?? 0), 0)
    let gone = 0
    if (fs.existsSync(paths.twinDb)) {
      const counted = await filesLeft(paths.twinDb).catch(() => null)
      if (counted) ({ gone, left: failed } = counted)
    }
    failed = Math.max(0, failed - refused)
    const goneNote = (gone ? `; ${plural(gone, 'file')} Discord had already deleted` : '') + (refused ? `; ${plural(refused, 'file')} Discord no longer gives out` : '')
    add('discord-import', !finished || gaps || failed ? 'warn' : 'ok', !finished ? 'running or stopped early' : gaps || failed ? [gaps && plural(gaps, 'channel') + ' with missing messages', failed && plural(failed, 'file') + ' not copied yet'].filter(Boolean).join(', ') + goneNote : `complete (${guilds.length} servers)${goneNote}`, gaps || failed || !finished ? 'vocorum discord import <guild id> (resumes where it stopped)' : undefined)
  }

  const funnel = await tailscale(['funnel', 'status'], 8000).then((r) => r.stdout, () => null)
  const published = publishes(funnel ?? '', [config.port, listener?.port, listener?.httpPort])
  const says = [published.hub === 'internet' && 'Tailscale Funnel lets the whole internet reach this hub', published.hub === 'network' && 'Tailscale Serve is publishing this hub', published.other && 'Tailscale Funnel is publishing something else from this machine to the internet'].filter(Boolean)
  if (says.length) add('tailscale-funnel', published.hub === 'internet' ? 'fail' : 'warn', says.join('; '), published.hub === 'internet' ? 'tailscale funnel reset; then tailscale funnel status' : 'tailscale funnel status; tailscale serve reset (only if nothing else needs it)')
  checks.push(...(await gets(config, paths, typeof latency === 'number' ? readSecret(paths.adminToken) : null, manager ? again : rebootLine(paths, repo))))
  if (config.adminGuildId) {
    const { adminStatus } = await import('./admin.ts')
    checks.push(...(await adminStatus(config, paths)))
  }
  return checks
}

const TITLES: Record<string, string> = { node: 'Node.js', openssl: 'OpenSSL', ffmpeg: 'ffmpeg', https: 'HTTPS', 'ca-fingerprint': 'CA fingerprint', 'listen-address': 'Listening on', 'agent-access': 'Agent access', 'kimaki-projects': 'Kimaki projects', 'discord-import': 'Discord import', 'tailscale-funnel': 'Tailscale Funnel', 'admin-members': 'Admin server', 'admin-bots': 'Other bots', 'admin-bot': 'Admin bot', 'admin-limits': 'Admin limits', 'admin-agent': 'Admin agent', memory: 'Memory' }
// "listen-address" reads "Listening on"; "name <host>" keeps the host as it is.
const title = (id: string) => {
  const [head = '', ...rest] = id.split(' ')
  return [TITLES[head] ?? head.charAt(0).toUpperCase() + head.slice(1).replace(/-/g, ' '), ...rest].join(' ')
}
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

// One line per check: a mark, the name in a column, what was found; the fix underneath.
// Colour only on a terminal that wants it (NO_COLOR turns it off).
// One line per check or step: a mark, the name in a column, then the fix underneath.
// setup prints its steps the same way.
export function printLine(status: Check['status'], name: string, detail: string, fix: string | undefined, width = 16) {
  const colour = process.stdout.isTTY && !process.env['NO_COLOR']
  const paint = (code: number, text: string) => (colour ? `\x1b[${code}m${text}\x1b[0m` : text)
  const mark = { ok: paint(32, '✓'), warn: paint(33, '!'), fail: paint(31, '✗'), skip: paint(90, '-') }
  console.log(`${mark[status]} ${name.padEnd(width)}  ${status === 'skip' ? paint(90, detail) : detail}`)
  if (fix && status !== 'ok') console.log(`  ${' '.repeat(width)}  ${paint(90, 'Fix:')} ${fix}`)
}

// What wants nothing is one line, unless all of it is asked for.
export function printChecks(checks: Check[], all = false) {
  const named = (c: Check) => c.said?.title ?? title(c.id), shown = all ? checks : checks.filter((c) => c.status === 'warn' || c.status === 'fail')
  // A long name (a host) does not push every other line out.
  const width = Math.min(16, Math.max(0, ...shown.map((c) => named(c).length)))
  for (const c of shown) printLine(c.status, named(c), c.detail, c.fix, width)
  const count = (status: Check['status']) => checks.filter((c) => c.status === status).length
  const failed = count('fail'), warned = count('warn'), fine = count('ok')
  const parts = [failed && plural(failed, 'problem') + ' to fix', warned && plural(warned, 'warning')].filter(Boolean)
  const rest = all || !fine ? '' : parts.length ? ` ${plural(fine, 'other')} fine: vocorum doctor --all shows ${fine === 1 ? 'it' : 'them'}.` : ` ${plural(fine, 'thing')} checked: vocorum doctor --all shows them.`
  console.log(`${shown.length ? '\n' : ''}${parts.length ? `${parts.join(', ')}.` : 'All good.'}${rest}`)
}
