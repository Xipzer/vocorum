// What a person gets from this hub, each measured: an agent that answers in every server, alerts on each phone, a
// backup, all of it back after a restart. What the hub can cure alone it does without a word, and is no line; the rest
// is one line with one press. `vocorum doctor` and Settings, Setup and health show the same sentences
// (Check.said); a press goes to cure(). What only the running hub knows it tells at /admin/gets.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { mendAgentTrust } from './agent-cert.ts'
import type { AgentUpdateState } from './agent-update.ts'
import { HttpError } from './auth.ts'
import { TRUSTED, type HubConfig, type HubPaths } from './config.ts'
import { discordSideChecks, inStep, mend } from './discord/move.ts'
import type { Check } from './doctor.ts'
import type { Hub } from './hub.ts'
import type { HubComputer } from './hub-computer.ts'
import { ADMIN_PAGE } from './hub-name.ts'
import { awake, keepAwake, type Awake } from './keep-awake.ts'
import { keptCommand } from './kimaki-setup.ts'
import { ADMIN_MACHINE, TALK_MACHINE } from './machine-names.ts'
import { readMoved } from './moved.ts'
import { DAY, daysWithout, keyUnkept, readChoice, readState, sayHere, sayThere } from './night-copy.ts'
import { agentServiceName, definedFor, launchdFile, lingers, lingerMark, readEnv, serviceManager, serviceName, taskState } from './platform.ts'
import { cloneAgain } from './project-origins.ts'
import { machineLabel } from './shown-name.ts'
import type { AlertProof } from './store.ts'

const run = promisify(execFile)
const THREADS = new Set([10, 11, 12])
/** Of a phone that nobody has used for longer, nothing is asked. */
const IN_USE_MS = 30 * DAY
const QUIET_MS = 2 * DAY

export type Phone = AlertProof & { id: string; name: string; /** There is a way to it: Apple's, or its browser's. */ on: boolean }
export type Live = { answered: number; unanswered: string[]; /** Computers that are here now with a Kimaki that is not ours. */ plain: string[]; /** What the app calls a computer, by its own name in small letters. */ names?: Record<string, string>; agent: AgentUpdateState; phones: Phone[]; /** When the hub's own sign-in to Tailscale runs out, once that is near (own-way.ts). */ ends?: { at: string; account: string }; /** The hub's computer goes to sleep, or is kept from it. */ rests?: Awake & { kind: HubComputer['kind'] } }

export async function live(hub: Hub): Promise<Live> {
  const [machines, channels, bots, devices, apps, routes, proofs] = await Promise.all([hub.sessions.machines(), hub.twin.channels.all(), hub.twin.prisma.user.findMany({ where: { bot: true }, select: { id: true } }),
    hub.store.listDevices(), hub.store.deviceApps(), hub.store.pushSubscriptions(), hub.store.alertProofs()])
  const bot = new Set(bots.map((b) => b.id)), agents = new Set<string>()
  // As the message box tells an agent's chat (nobody-here.ts): Kimaki keeps its projects under its name, and begins its threads.
  for (const c of channels) if (c.guildId && (c.type === 4 ? /^kimaki\b/i.test(c.name?.trim() ?? '') : THREADS.has(c.type) && bot.has(c.ownerId ?? ''))) agents.add(c.guildId)
  const guilds = (await hub.twin.prisma.guild.findMany({ select: { id: true, name: true } })).filter((g) => agents.has(g.id) && hub.guildIds.has(g.id))
  const without = guilds.filter((g) => hub.attended?.has(g.id) === false)
  const { kind, sleeps } = hub.sleep.says(), held = await awake(hub.options.paths)
  // Where a press cannot keep it awake, only its own nights tell that its settings do by now: not that it is a laptop.
  const rests = held.on || (held.can ? sleeps : hub.sleep.sleptIn(3 * DAY))
  const owner = hub.options.config.ownerUserId, on = new Set(routes.map((r) => r.deviceId))
  // Our own app shows alerts from its open connection. Until one has asked for Apple's way there is nothing to turn on in it.
  const phone = (id: string) => (['ios', 'android'].includes(apps.get(id)?.platform ?? '') ? on.has(id) : proofs.get(id)?.handheld)
  return {
    answered: guilds.length - without.length,
    unanswered: without.map((g) => g.name),
    plain: machines.filter((m) => m.online && !hub.queues.connected(m.name) && ![ADMIN_MACHINE, TALK_MACHINE].includes(m.name.toLowerCase())).map((m) => m.name),
    names: Object.fromEntries(Object.entries(await hub.mirror.machineBots()).map(([machine, bot]) => [machine.toLowerCase(), bot.name])),
    agent: hub.agentUpdate.summary(),
    ...(rests && { rests: { ...held, kind } }),
    ...(hub.ownWay.ends() && { ends: { at: hub.ownWay.ends()!, account: hub.ownWay.now.login! } }),
    // The hub's own computer is no phone, though a browser there can look like one.
    phones: devices.filter((d) => !d.revokedAt && !d.local && hub.userOf(d) === owner && (d.lastSeenAt ?? d.createdAt) > Date.now() - IN_USE_MS && phone(d.id))
      .map((d) => ({ ...proofs.get(d.id), id: d.id, name: d.name, on: on.has(d.id) })),
  }
}

const and = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
export function ago(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`
  return minutes < 48 * 60 ? `${plural(Math.floor(minutes / 60), 'hour')} ago` : `${plural(Math.floor(minutes / 1440), 'day')} ago`
}

/** "12 January". */
export const dayOf = (at: string) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })

const row = (id: string, status: 'ok' | 'warn' | 'fail', detail: string, said: NonNullable<Check['said']>, fix?: string): Check => ({ id, status, detail, said, ...(fix && status !== 'ok' && { fix }) })

export function liveChecks({ answered, unanswered, plain, names, agent, phones, rests, ends }: Live, now = Date.now()): Check[] {
  const named = (machine: string) => names?.[machine.toLowerCase()] ?? machineLabel(machine)
  const out: Check[] = []
  // Another account of his there would shut the way in until he is at the hub's computer.
  if (ends) out.push(row('tailscale-ends', 'warn', `Sign in again as ${ends.account} by ${dayOf(ends.at)}, or your devices lose this hub.`, { title: 'Tailscale', group: 'hub', cure: 'Sign in to Tailscale' }, 'Settings, Setup and health: Sign in to Tailscale'))
  if (unanswered.length) out.push(row('answers', 'warn', `No agent answers in ${and(unanswered)}.`, { title: 'Agents in your servers', group: 'machines' }, 'vocorum bots guilds <machine> <all its servers, with this one>'))
  else if (answered) out.push(row('answers', 'ok', answered === 1 ? 'An agent answers in your server.' : `An agent answers in all ${answered} servers.`, { title: 'Agents in your servers', group: 'machines' }))

  for (const name of plain) {
    // The one the hub set up gets ours by itself, once it rests (agent-update.ts).
    if (agent?.machine.toLowerCase() === name.toLowerCase()) continue
    out.push(row(`plain ${name}`, 'warn', 'Its Kimaki is not Vocorum’s, so Queue and Send are missing.', { title: `Agent on ${named(name)}`, group: 'machines', ignorable: true }, `On that computer: vocorum kimaki setup ${name}`))
  }
  if (agent?.state === 'failed')
    out.push(row('agent', 'warn', 'Its new version did not run, so it has the one before.', { title: `Agent on ${named(agent.machine)}`, group: 'machines', cure: 'Try again' }, 'vocorum kimaki update'))

  if (rests) {
    const said = { title: `Keep this ${rests.kind} awake`, group: 'hub' as const }
    if (rests.on) out.push(row('awake', 'ok', 'It stays awake while plugged in, lid open.', { ...said, cure: 'Turn off', of: 'awake off' }))
    else if (rests.can) out.push(row('awake', 'warn', 'Vocorum is away while it sleeps. It can stay awake while plugged in, lid open.', { ...said, cure: 'Turn on', ignorable: true }, 'Settings, Setup and health: Turn on'))
    else out.push(row('awake', 'warn', 'Vocorum is away while it sleeps. Its power settings can keep it awake.', { ...said, ignorable: true }))
  }

  for (const { id, name, on, sentAt = 0, arrivedAt = 0, failedAt = 0 } of phones) {
    const said = { title: `Alerts on ${name}`, group: 'hub' as const }, last = Math.max(sentAt, arrivedAt), fix = 'Settings, Setup and health: Send a test'
    const line = (status: 'ok' | 'warn' | 'fail', text: string) => out.push(row(`alerts ${id}`, status, text, status === 'ok' ? said : { ...said, cure: 'Send a test' }, fix))
    if (!on) out.push(row(`alerts ${id}`, 'warn', 'It gets none. Open Vocorum there and turn them on.', { ...said, ignorable: true }, 'On that phone: Settings, Notifications'))
    // What an app that is open took on its own line says nothing of the way to one that sleeps.
    else if (failedAt > sentAt) line('fail', 'The last one did not get through.')
    else if (!last) line('warn', 'None was sent yet. Try one.')
    else if (arrivedAt && sentAt - arrivedAt > QUIET_MS) line('warn', `None has arrived for ${plural(Math.floor((now - arrivedAt) / DAY), 'day')}.`)
    else line('ok', arrivedAt ? `The last one arrived ${ago(arrivedAt, now)}.` : `The last one was sent ${ago(sentAt, now)}.`)
  }
  return out
}

export function backupCheck(paths: HubPaths, now = Date.now()): Check {
  const choice = readChoice(paths), { here, there } = readState(paths), days = daysWithout(choice, { here, there }, now)
  const line = (status: 'ok' | 'warn' | 'fail', text: string, label = 'Backup') =>
    row('backup', status, text, { title: 'Backup', group: 'hub', ...(status !== 'ok' && { open: { section: 'backup', label } }) }, 'Settings, Backup')
  if (choice.off) return line('warn', 'It is off. A broken disk would take everything.', 'Turn on')
  if (here?.why) return line('fail', `${here.at ? `The last one was ${ago(here.at, now)}. ` : ''}${sayHere(here.why)}`)
  if (days && there?.why) return line('warn', sayThere(there.why, there.folder))
  if (here?.at && now - here.at > 3 * DAY) return line('fail', `The last one was ${ago(here.at, now)}.`)
  // One that stepped back takes no word that it is kept.
  if (keyUnkept(paths) && !readMoved(paths)?.to) return line('warn', 'Its key is on the hub alone. Keep it somewhere else.')
  if (here?.at) return line('ok', `The last one was ${ago(here.at, now)}.`)
  const since = fs.statSync(paths.config, { throwIfNoEntry: false })?.birthtimeMs ?? now
  return now - since > 2 * DAY ? line('fail', 'There is none yet.') : line('ok', 'The first one is made tonight.')
}

// The env file of the agent the hub set up here. One that a person starts his own way has no word of ours in his.
const agentHere = (paths: HubPaths): string | null => fs.readdirSync(paths.root, { withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith('.env') && f.name !== `${ADMIN_MACHINE}.env` && f.name !== `${TALK_MACHINE}.env`)
  .map((f) => path.join(paths.root, f.name)).find((file) => keptCommand(fs.readFileSync(file, 'utf8')) !== null) ?? null

/** Whether the agent can fetch what a person sends it: asked of the address in the messages, by its own program, trusting what it trusts. */
export async function filesCheck(config: HubConfig, paths: HubPaths): Promise<Check | null> {
  const envFile = agentHere(paths)
  // The hub's own device in Tailscale: the agent here gets loopback addresses (hub.ts rewordedFor).
  if (!envFile || !config.publicUrl || config.privateListener?.own) return null
  const service = { name: agentServiceName(paths), pid: path.join(paths.root, 'kimaki.pid'), envFile }
  const trusts = readEnv(envFile)[TRUSTED] || definedFor(service, TRUSTED)?.value, kept = keptCommand(fs.readFileSync(envFile, 'utf8'))!
  const { [TRUSTED]: _, NODE_TLS_REJECT_UNAUTHORIZED: __, ...env } = process.env
  // Any answer will do: what fails is the way there.
  const ask = `fetch(${JSON.stringify(`${config.publicUrl}/icon-192.png`)}, { signal: AbortSignal.timeout(8000) }).then((r) => r.arrayBuffer()).then(() => process.exit(0), (e) => { console.error(e.cause?.code ?? e.name); process.exit(1) })`
  const failed = await run(kept.length > 1 ? kept[0]! : process.execPath, ['-e', ask], { env: { ...env, ...(trusts && { [TRUSTED]: trusts }) }, timeout: 12_000, windowsHide: true }).then(() => null, (e: { stderr?: string }) => /^[A-Z_]{3,60}$/m.exec(e.stderr ?? '')?.[0] ?? 'no answer')
  // The hub mends that by itself once the agent rests (agent-cert.ts); a press does not wait for it.
  const said = { title: 'Files for your agent', group: 'machines' as const, ...(failed !== null && { cure: 'Repair' }) }
  if (failed === null) return row('agent-files', 'ok', 'It can open what you send it.', said)
  return row('agent-files', 'fail', 'It cannot open the files and voice notes you send it.', said, `Its Kimaki does not get through to ${config.publicUrl} (${failed}). Settings, Setup and health: Repair`)
}

async function opensFiles(config: HubConfig, paths: HubPaths) {
  const refused = (await mendAgentTrust(paths, config)).find((one) => !one.started && one.machine !== ADMIN_MACHINE)
  if (refused) throw new HttpError(409, refused.why ?? 'It could not be started again.')
}

/** Where no service manager keeps it, a line of the computer's own list of times starts the hub, and the hub its agents (setup.ts, rebootLine). */
const startsFromCron = (paths: HubPaths) => run('crontab', ['-l'], { timeout: 5000 }).then(({ stdout }) => stdout.split('\n').some((line) => /^\s*@reboot\s.*vocorum/i.test(line) && (line.includes(paths.root) || !line.includes('VOCORUM_DIR='))), () => false)

type Missing = { what: 'login' | 'hub' | 'agent'; /** `off`: its service is there and does not start with the computer. */ how: 'off' | 'none' }
/** What does not come back by itself after a restart. */
export async function missingAfterRestart(paths: HubPaths): Promise<{ manager: Awaited<ReturnType<typeof serviceManager>>; missing: Missing[] }> {
  const manager = await serviceManager(), missing: Missing[] = []
  if (!manager) return { manager, missing: (await startsFromCron(paths)) ? [] : [{ what: 'hub', how: 'none' }] }
  const comes = async (service: string): Promise<Missing['how'] | null> => {
    if (manager === 'systemd') {
      const said = await run('systemctl', ['--user', 'is-enabled', `${service}.service`], { timeout: 5000 }).then((r) => r.stdout.trim(), (e: { stdout?: string }) => (e.stdout ?? '').trim())
      return /^(enabled|alias|static|generated)/.test(said) ? null : /^(disabled|linked)/.test(said) ? 'off' : 'none'
    }
    if (manager === 'launchd') return fs.existsSync(launchdFile(service)) ? null : 'none'
    const task = await taskState(service)
    return task === null ? 'none' : task === 'Disabled' ? 'off' : null
  }
  const hub = await comes(serviceName(paths))
  if (hub) missing.push({ what: 'hub', how: hub })
  const agent = agentHere(paths) ? await comes(agentServiceName(paths)) : null
  if (agent) missing.push({ what: 'agent', how: agent })
  if (manager === 'systemd' && !(await lingers())) missing.push({ what: 'login', how: 'off' })
  return { manager, missing }
}

/** Tried since this hub started, and the computer does not let its own user turn it on: nothing in the app can. */
let notAllowed = false

export async function restartCheck(paths: HubPaths, setup: string): Promise<Check> {
  const { manager, missing } = await missingAfterRestart(paths)
  const said = { title: 'After a restart', group: 'hub' as const }
  if (!missing.length) return row('comes-back', 'ok', process.platform === 'linux' ? 'All of it comes back by itself.' : 'All of it comes back once you log in there.', said)
  if (notAllowed && missing.every((m) => m.what === 'login')) return row('comes-back', 'ok', 'It comes back once somebody logs in there.', said)
  const none = missing.filter((m) => m.how === 'none').map((m) => m.what), who = missing.map((m) => m.what)
  const line = !who.includes('hub') && !who.includes('agent') ? 'It comes back only once somebody logs in there.' : who.includes('hub') ? 'The hub does not come back by itself.' : 'The agent does not come back by itself.'
  const fix = [none.includes('hub') && setup, none.includes('agent') && 'vocorum kimaki connect', missing.some((m) => m.how === 'off') && (manager === 'task' ? 'Turn its task on in Task Scheduler, Vocorum' : `loginctl enable-linger; systemctl --user enable ${serviceName(paths)} ${agentServiceName(paths)}`)].filter(Boolean).join('; ')
  // One press turns on what is there; what is not there is a setup of its own.
  return row('comes-back', 'warn', line, { ...said, ...(none.length || manager !== 'systemd' ? { commands: [who.includes('hub') || !none.includes('agent') ? setup : '', none.includes('agent') ? 'vocorum kimaki connect' : ''].filter(Boolean) } : { cure: 'Start by itself' }) }, fix)
}

/** The hub's services start with the computer without anybody logging in: asked for once by the hub itself. Whoever turns it off again has it as a line with its press. */
export async function startsWithComputer(paths: HubPaths) {
  if (fs.existsSync(lingerMark(paths))) return
  const { manager, missing } = await missingAfterRestart(paths)
  if (manager === 'systemd' && missing.length === 1 && missing[0]!.what === 'login') await comesBackFromNow(paths)
}

async function comesBackFromNow(paths: HubPaths) {
  const { manager, missing } = await missingAfterRestart(paths)
  if (manager !== 'systemd') throw new HttpError(409, 'This computer has to be set for it by hand')
  const units = await Promise.all(missing.filter((m) => m.how === 'off' && m.what !== 'login').map((m) => (m.what === 'hub' ? serviceName(paths) : agentServiceName(paths))))
  if (units.length) await run('systemctl', ['--user', 'enable', ...units.map((unit) => `${unit}.service`)], { timeout: 15_000 })
  if (!missing.some((m) => m.what === 'login')) return
  await run('loginctl', ['--no-ask-password', 'enable-linger'], { timeout: 15_000 }).catch(() => {})
  notAllowed = !(await lingers())
  if (notAllowed) throw new HttpError(409, 'This computer does not allow that. Vocorum comes back once you log in there.')
  fs.writeFileSync(lingerMark(paths), '')
}

const ARRIVES_MS = 8000
/** The press beside a line. Gives the page outside where it goes on, where there is one. */
export async function cure(hub: Hub, id: string): Promise<string | void> {
  if (id === 'tailscale-ends') {
    // Whoever signs in there: only the account it belongs to is let in (own-way.ts).
    const { url, why } = await hub.ownWay.signIn()
    if (!url) throw new HttpError(409, why ?? 'Tailscale has not answered yet. Try again.')
    return url
  }
  if (id === 'hub-name') return ADMIN_PAGE
  if (id === 'agent') return hub.agentUpdate.now()
  if (id === 'agent-files') return opensFiles(hub.options.config, hub.options.paths)
  if (id.startsWith('discord-side ')) return mend(hub.options.paths)
  if (id.startsWith('project ')) return cloneAgain(hub.options.paths, id.slice(8))
  if (id === 'comes-back') return comesBackFromNow(hub.options.paths)
  // Each says what it wants: a press whose answer was lost comes twice.
  if (id === 'awake' || id === 'awake off') return void (await keepAwake(hub.options.paths, id === 'awake'))
  const device = /^alerts (.+)$/.exec(id) && (await hub.store.getDevice(id.slice(7)))
  if (!device || device.revokedAt || hub.userOf(device) !== hub.options.config.ownerUserId) throw new HttpError(404, 'Nothing to do for that')
  const { sent } = await hub.notifications.test(device)
  if (!sent) throw new HttpError(502, 'The test did not get through')
  // Its word that it came is the proof, and it takes a moment.
  const began = Date.now()
  while (Date.now() - began < ARRIVES_MS && ((await hub.store.alertProofs()).get(device.id)?.arrivedAt ?? 0) < began) await new Promise((resolve) => setTimeout(resolve, 300))
}

export async function gets(config: HubConfig, paths: HubPaths, token: string | null, setup: string): Promise<Check[]> {
  const now: Live | null = token === null ? null : await fetch(`http://127.0.0.1:${config.port}/admin/gets`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? (r.json() as Promise<Live>) : null), () => null)
  const files = now && (await filesCheck(config, paths))
  return [...(now ? liveChecks(now) : []), ...(files ? [files] : []), ...discordSideChecks(await inStep(paths)), backupCheck(paths), await restartCheck(paths, setup)]
}
