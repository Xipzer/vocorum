// Services agents run on the hub's machine: systemd user units and timers that
// live in the user's own unit directory or were started as transient units.
// On a Mac the machine's agent tells them, on Windows nobody does (host).
// Polled, with every change kept as a history (started, stopped, failed,
// restarted, new version) and the threads whose commands name the unit
// (found through an index of the messages that may name one: message-units.ts).

import { agentPrograms, pidRunsUs, stopProgram, type AgentProgram } from './started-programs.ts'
import { maskSecrets } from './mask-secrets.ts'
import { HttpError } from './auth.ts'
import { readJson } from './http.ts'
import type http from 'node:http'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readReplicaStatus } from './replica-status.ts'
import { promisify } from 'node:util'
import type { Hub } from './hub.ts'
import { readSide } from './discord/side.ts'
import { kimakiDirs, type Links } from './links.ts'
import { ADMIN_MACHINE } from './machine-names.ts'
import { MessageUnits } from './message-units.ts'
import { ServiceLinks, linkMachine } from './service-links.ts'
import { SERVICE_LOG_LINES, serviceLog } from './service-log.ts'
import { TranscriptUnits } from './transcript-units.ts'

const exec = promisify(execFile)
// VOCORUM_SYSTEMCTL swaps systemctl for a stand-in (tests), and journalctl too unless
// VOCORUM_JOURNALCTL names its own.
const stand = (cmd: string) => (cmd === 'systemctl' ? (process.env['VOCORUM_SYSTEMCTL'] ?? cmd) : cmd === 'journalctl' ? (process.env['VOCORUM_JOURNALCTL'] ?? process.env['VOCORUM_SYSTEMCTL'] ?? cmd) : cmd)
// Their times are asked for in UTC: a zone's short name (IST, CST) says nothing sure, and an hour that comes twice in autumn is one.
const run = (cmd: string, args: string[], options: { maxBuffer?: number; timeout?: number } = {}) => exec(stand(cmd), args, { ...options, env: { ...process.env, TZ: 'UTC' } })
// Every poll is used: the history is the differences between one poll and the next, so fewer
// polls would be fewer rows in it.
const POLL_MS = 15_000
const UNIT = /^[A-Za-z0-9@._:-]+\.(service|timer)$/
// An agent's name as a page or a call gives it ("voice").
const AGENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const PROPS = ['Id', 'Description', 'LoadState', 'ActiveState', 'SubState', 'Result', 'MainPID', 'NRestarts', 'RestartUSecNext', 'ExecStart', 'FragmentPath', 'WorkingDirectory', 'UnitFileState', 'ActiveEnterTimestamp', 'InactiveEnterTimestamp', 'ExecMainStartTimestamp', 'ExecMainExitTimestamp', 'MemoryCurrent', 'CPUUsageNSec', 'InvocationID', 'Triggers', 'TimersCalendar', 'TimersMonotonic']

export type ServiceStatus = 'running' | 'waiting' | 'stopped' | 'failed' | 'restarting' | 'starting'
export type ServiceSummary = {
  unit: string
  kind: 'service' | 'timer'
  description: string
  status: ServiceStatus
  sub: string
  pid: number | null
  since: string | null
  restarts: number
  enabled: boolean
  transient: boolean
  version: string | null
  next: string | null
  threads: string[]
  // The agents (by machine) that ran a unit command on it or wrote its unit file: the machine whose
  // bot wrote the command, or whose session thread it was run in. Empty for one set up by hand.
  agents: string[]
  // A service started by a timer names it; the timer names the service it runs.
  timer: string | null
  runs: string | null
  // A timer: how often it runs, in words ("every 2 hours"), or its own spec when it has no plain
  // words. A service a timer runs: its last finished run, and the first line of its log that says
  // why, when it failed.
  schedule?: string | null
  // One that runs at an hour of the clock, as a cron and whose clock that is: a device elsewhere says it in its own time.
  hours?: { cron: string; zone: string }
  lastRun?: { at: string; ok: boolean; error: string | null } | null
  // The project its newest thread belongs to, by name: the list is folded by it.
  project?: string | null
  // Bytes it holds now, while it runs.
  memory?: number | null
  // The hub, a Kimaki bot or OpenCode: it can be started again from here, not stopped.
  keeps?: true
  // A link to a computer that is off: that computer's name. It is `waiting`, and no crash is counted.
  awaits?: string
}
/** What an action did, by systemd's own times: when it went down and came up, and how long it had run before. */
export type ServiceOutcome = { unit: string; verb: ServiceVerb; status: ServiceStatus | null; at: number; stopped: string | null; since: string | null; ran: number | null }
// What the hub keeps of a unit for itself: when its file was written, and which run (systemd's invocation) it saw last.
type Private = { fileMtime: number | null; invocation?: string | null }
export type StartedProgram = Omit<AgentProgram, 'session'> & { thread: string | null }
// What a window has to hear of a service while no list of them is open there: that it is there, whose it is, and whether it
// is well, as the counts have it. A job that a timer runs is `stopped` between two runs and `starting` for as long as one goes, all
// day, with a new time and process each: that is for the lists.
export const newsOf = ({ unit, description, status, threads, project, keeps, awaits, timer }: ServiceSummary) =>
  JSON.stringify([unit, description, status === 'running' ? 'waiting' : status === 'starting' && timer ? 'stopped' : status, threads, project, keeps, awaits])
export type ServiceEvent = { unit: string; at: number; kind: string; detail: string | null }
// clear: a failed unit's mark goes (systemctl reset-failed); nothing is started or stopped.
export const SERVICE_VERBS = ['start', 'stop', 'restart', 'clear'] as const
export type ServiceVerb = (typeof SERVICE_VERBS)[number]

function parseShow(text: string): Array<Record<string, string>> {
  return text
    .split(/\n\n+/)
    .map((block) => Object.fromEntries(block.split('\n').flatMap((line) => (line.includes('=') ? [[line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]] : []))))
    .filter((u) => u['Id'])
}

function stamp(value: string | undefined): string | null {
  if (!value || value === 'n/a' || value === '0') return null
  const ms = Date.parse(value.replace(/^\w{3} /, ''))
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

// systemd's own spelling of a span ("4min 30s"), in milliseconds.
const MS: Record<string, number> = { ms: 1, s: 1000, min: 60_000, h: 3_600_000 }
const spanMs = (span: string | undefined) => [...(span ?? '').matchAll(/([\d.]+)(ms|s|min|h)\b/g)].reduce((sum, m) => sum + Number(m[1]) * MS[m[2]!]!, 0)

const plural = (n: number, word: string) => (n === 1 ? `every ${word}` : `every ${n} ${word}s`)
const SPAN: Record<string, string> = { us: 'microsecond', ms: 'millisecond', s: 'second', sec: 'second', m: 'minute', min: 'minute', h: 'hour', hr: 'hour', d: 'day', w: 'week' }
const DAYS: Record<string, string> = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' }

const calendarOf = (u: Record<string, string>) => /OnCalendar=([^;}]+)/.exec(u['TimersCalendar'] ?? '')?.[1]?.trim()
/** The hour of the clock at which a timer runs, by the clock of this computer. */
export function hoursOf(u: Record<string, string>): Pick<ServiceSummary, 'hours'> {
  const [, day, hour, minute] = /^(?:(\w{3}) )?\*-\*-\* (\d+):(\d+)(?::0+)?$/.exec(calendarOf(u) ?? '') ?? []
  if (!hour || !minute || /OnUnit/.test(u['TimersMonotonic'] ?? '')) return {}
  const weekday = day === undefined ? '*' : Object.keys(DAYS).indexOf(day) + 1
  return weekday === 0 ? {} : { hours: { cron: `${Number(minute)} ${Number(hour)} * * ${weekday}`, zone: new Intl.DateTimeFormat().resolvedOptions().timeZone } }
}
/** How often a timer runs, in words, from systemctl show's TimersCalendar and TimersMonotonic. */
export function scheduleOf(u: Record<string, string>): string | null {
  const mono = /OnUnit(?:Active|Inactive)U?Sec=([^;}]+)/.exec(u['TimersMonotonic'] ?? '')?.[1]?.trim()
  if (mono) {
    const parts = [...mono.matchAll(/(\d+)\s*([a-z]+)/g)]
    if (parts.length === 1 && SPAN[parts[0]![2]!]) return plural(Number(parts[0]![1]), SPAN[parts[0]![2]!]!)
    return `every ${mono}`
  }
  const spec = calendarOf(u)
  if (!spec) return null
  const m = /^(?:(\w{3}(?:[,.]+\w{3})*) )?\*-\*-\* ([\d*/,]+):([\d*/,]+)(?::[\d*/,.]+)?$/.exec(spec)
  if (!m) return spec
  const [, day, h, min] = m as unknown as [string, string | undefined, string, string]
  const step = (part: string) => /^(?:\*|0+)\/(\d+)$/.exec(part)?.[1]
  if (!day && step(h)) return plural(Number(step(h)), 'hour')
  if (!day && h === '*' && step(min)) return plural(Number(step(min)), 'minute')
  if (!day && h === '*' && /^\d+$/.test(min)) return 'every hour'
  if (/^\d+$/.test(h) && /^\d+$/.test(min)) {
    const at = `${h.padStart(2, '0')}:${min.padStart(2, '0')}`
    if (!day) return `every day at ${at}`
    if (DAYS[day]) return `every ${DAYS[day]} at ${at}`
  }
  return spec
}

/** What a failed run's log says went wrong, as shown: a key or token in it masked, as boards are. */
export function reasonOf(log: string): string | null {
  const line = failingLine(log)
  return line === null ? null : maskSecrets(line)
}

/** The first line of a failed run's log that says what went wrong, else its last line. */
export function failingLine(log: string): string | null {
  const lines = log
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .map((l) => l.replace(/^(?:\[[\w.-]+\]\s*)+/, '').replace(/\s+/g, ' ').trim())
    .filter((l) => l && !/^[{[]/.test(l))
  const found = lines.find((l) => /\b(?:FAIL(?:ED)?|ERROR|FATAL)\b|\b\w*Error\b|\b(?:error|fatal|panic):|Exception\b|Traceback/.test(l)) ?? lines.at(-1)
  // A test runner's "FAIL tests/x.test.ts > the test's name" says which test: its name alone.
  const line = found?.replace(/^(?:FAIL(?:ED)?|[×✗✘])\s+/, '').replace(/^\S+\.(?:test|spec)\.[cm]?[jt]sx?\s*>\s*/, '')
  return line ? (line.length > 300 ? `${line.slice(0, 299)}…` : line) : null
}

// Memory moves with every look; a service is sent again for it only once it is a tenth, and 16 MB, off what was sent.
export const steadyMemory = (sent: number | null | undefined, now: number | null) =>
  sent == null || now === null || Math.abs(now - sent) > Math.max(16 << 20, sent / 10) ? now : sent

export function statusOf(u: Record<string, string>): ServiceStatus {
  const active = u['ActiveState']
  const sub = u['SubState'] ?? ''
  if (active === 'failed') return 'failed'
  if (sub === 'auto-restart') return 'restarting'
  if (active === 'activating' || active === 'reloading') return 'starting'
  if (active === 'active') return sub === 'running' || sub === 'listening' ? 'running' : 'waiting'
  return 'stopped'
}

// The commit a unit runs from, read from the work tree without running git.
function gitHead(dir: string | undefined): string | null {
  dir = dir?.replace(/^[!-]+/, '')
  if (!dir || !path.isAbsolute(dir)) return null
  try {
    let root = dir
    while (!fs.existsSync(path.join(root, '.git'))) {
      const up = path.dirname(root)
      // Never above the home directory: a unit that runs from ~ has no version.
      if (up === root || root === os.homedir()) return null
      root = up
    }
    let gitDir = path.join(root, '.git')
    if (fs.statSync(gitDir).isFile()) gitDir = path.resolve(root, fs.readFileSync(gitDir, 'utf8').replace(/^gitdir: /, '').trim())
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim()
    if (!head.startsWith('ref: ')) return head.slice(0, 7)
    const ref = head.slice(5)
    const loose = path.join(gitDir, ref)
    if (fs.existsSync(loose)) return fs.readFileSync(loose, 'utf8').trim().slice(0, 7)
    const packed = fs.readFileSync(path.join(gitDir, 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(` ${ref}`))
    return packed?.slice(0, 7) ?? null
  } catch {
    return null
  }
}

// Unit names (without .service/.timer) a command or text starts, stops or writes.
export function unitNames(text: string): Set<string> {
  const names = new Set<string>()
  for (const m of text.matchAll(/systemctl --user (?:start|restart|enable|stop|disable|reload-or-restart)(?: --now)?((?: [A-Za-z0-9@._:-]+)+)/g)) for (const n of m[1]!.trim().split(' ')) if (!n.startsWith('-')) names.add(n.replace(/\.(service|timer)$/, ''))
  for (const m of text.matchAll(/systemd-run --user[^\n]*?--unit[= ]?['"]?([A-Za-z0-9@._:-]+)/g)) names.add(m[1]!.replace(/\.(service|timer)$/, ''))
  for (const m of text.matchAll(/systemd\/user\/([A-Za-z0-9@._:-]+)\.(?:service|timer)/g)) names.add(m[1]!)
  return names
}

export class Services {
  private units = new Map<string, ServiceSummary & Private>()
  private timer: NodeJS.Timeout | null = null
  private polling: Promise<void> | null = null
  private replicaRevision: string | undefined
  private next: Promise<void> | null = null
  private origins = new Map<string, string[]>()
  private agents = new Map<string, string[]>()
  private originsAt = -Infinity
  // The messages that may name a unit, kept as each is written.
  readonly named: MessageUnits
  private readonly transcripts: TranscriptUnits
  // The unit names each of them held when the origins were last read, by message.
  private known = new Map<string, string>()
  private soon: NodeJS.Timeout | null = null
  // What the devices were last sent of each unit, as text: a poll sends what differs from it.
  private sent = new Map<string, string>()
  readonly available: Promise<boolean>
  // Which units run the hub, a Kimaki bot or OpenCode, by the process that was looked at.
  private running = new Map<string, { pid: number; us: boolean }>()
  // The unit the hub itself runs in.
  private own = (() => { try { return fs.readFileSync('/proc/self/cgroup', 'utf8').trim().split('/').at(-1) } catch { return undefined } })()
  private userDir = path.join(os.homedir(), '.config/systemd/user')
  // Processor time used, as of the last two looks: what a service takes now (share of one core).
  private cpu = new Map<string, { at: number; nsec: number; share: number | null }>()
  private far = new ServiceLinks()
  private back = new Set<string>()
  private installed = false
  // Why a failed run failed, by its invocation: read from the journal once per run.
  private reasons = new Map<string, string | null>()

  constructor(
    private readonly hub: Hub,
    private readonly emit: (event: string, data: unknown) => void,
    private readonly links?: Links,
  ) {
    this.named = new MessageUnits(hub)
    this.transcripts = new TranscriptUnits(hub, unitNames)
    this.available = run('systemctl', ['--user', '--version']).then(
      () => true,
      () => false,
    )
  }

  async start() {
    if (!(await this.available)) return
    // The index is made here; messages from before it are read in the background.
    void this.named.fill()
    // The last state seen before the hub stopped, so changes while it was down are still recorded.
    const saved = await this.hub.store.serviceSnapshots().catch(() => ({}))
    for (const [unit, snap] of Object.entries(saved)) this.units.set(unit, snap as ServiceSummary & Private)
    this.sent = new Map(this.list().map((s) => [s.unit, JSON.stringify(s)]))
    await this.poll(Object.keys(saved).length === 0).catch(() => {})
    this.timer = setInterval(() => void this.poll(false).catch(() => {}), POLL_MS)
    this.timer.unref()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    if (this.soon) clearTimeout(this.soon)
    this.named.stop()
  }

  list(): ServiceSummary[] {
    return [...this.units.values()].map(({ fileMtime: _, invocation: __, ...s }) => s).sort((a, b) => a.unit.localeCompare(b.unit))
  }

  // Units that are the user's own (in ~/.config/systemd/user) or transient ones agents started.
  private ours(u: Record<string, string>) {
    const file = u['FragmentPath'] ?? ''
    if (file.startsWith(this.userDir)) return true
    return file.includes('/transient/')
  }

  // One poll at a time. One asked for while another runs is run again after it: what it was
  // asked for (a unit command just seen in a thread) may have come too late for the one running.
  poll(first = false): Promise<void> {
    if (this.polling) return (this.next ??= this.polling.then(() => { this.next = null; return this.poll(first) }, () => { this.next = null; return this.poll(first) }))
    this.polling = this.doPoll(first).finally(() => (this.polling = null))
    return this.polling
  }

  private async doPoll(first: boolean) {
    const { stdout } = await run('systemctl', ['--user', 'list-units', '--type=service,timer', '--all', '--output=json', '--no-pager'], { maxBuffer: 8 << 20 })
    const names = (JSON.parse(stdout) as Array<{ unit: string; load: string }>).filter((u) => UNIT.test(u.unit) && u.load !== 'not-found').map((u) => u.unit)
    if (!names.length) return
    const show = await run('systemctl', ['--user', 'show', ...names, `-p${PROPS.join(',')}`, '--no-pager'], { maxBuffer: 16 << 20 })
    await this.loadOrigins()
    const timers = new Map<string, number>()
    try {
      const t = await run('systemctl', ['--user', 'list-timers', '--all', '--output=json', '--no-pager'])
      for (const row of JSON.parse(t.stdout) as Array<{ unit: string; next: number | null }>) if (row.next) timers.set(row.unit, Math.round(row.next / 1000))
    } catch {}
    // Each unit on the list now, as the text a device is sent of it.
    const seen = new Map<string, string>()
    const changed: ServiceSummary[] = [], news: ServiceSummary[] = []
    const now = Date.now()
    const all = parseShow(show.stdout), parsed = all.filter((u) => this.ours(u))
    // Only a hub that is a service of this login does something to the others unasked. One started by hand (a
    // test's, a trial's, a copy) sees the same units, whatever folder it runs on, and they are not its to touch.
    this.installed = all.some((u) => Number(u['MainPID']) === process.pid)
    const triggeredBy = new Map(parsed.filter((u) => u['Id']!.endsWith('.timer') && u['Triggers']).map((u) => [u['Triggers']!, u['Id']!]))
    // The Kimaki whose place the hub's own took (discord/theirs.ts): started beside it both would answer. Stop there gives it back.
    const side = readSide(this.hub.options.paths)?.was, aside = side?.how === 'systemd' ? side.name.replace(/\.service$/, '') : null
    for (const u of parsed) {
      const unit = u['Id']!
      if (unit === `${aside}.service`) continue
      const kind = unit.endsWith('.timer') ? 'timer' : 'service'
      const status = statusOf(u)
      const transient = (u['FragmentPath'] ?? '').includes('/transient/')
      const since = stamp(u['ActiveEnterTimestamp']) ?? stamp(u['InactiveEnterTimestamp'])
      // Transient one-shots that finished over an hour ago are clutter.
      if (transient && status === 'stopped' && (!since || now - Date.parse(since) > 3_600_000)) continue
      if (transient && status === 'waiting' && u['SubState'] === 'exited' && since && now - Date.parse(since) > 3_600_000) continue
      let fileMtime: number | null = null
      try {
        fileMtime = u['FragmentPath'] ? fs.statSync(u['FragmentPath']).mtimeMs : null
      } catch {}
      const threads = this.origins.get(unit.replace(/\.(service|timer)$/, '')) ?? []
      const before = this.units.get(unit)
      const invocation = u['InvocationID'] || null
      this.sampleCpu(unit, u['CPUUsageNSec'])
      const pid = Number(u['MainPID']) || null
      // Once it is one, it stays one for that process, and between two runs. One that is not is looked at again: a script
      // that starts the bot becomes it later, under the same number.
      const was = this.running.get(unit)
      const keeps = was && (pid === null || (was.us && pid === was.pid)) ? was.us : pid !== null && (unit === this.own || (await pidRunsUs(pid, process.env['VOCORUM_PROC'])))
      if (pid !== null) this.running.set(unit, { pid, us: keeps })
      const awaits = kind === 'service' ? await this.awaited(u, status, since, before) : null
      const next: ServiceSummary & Private = {
        unit,
        kind,
        description: u['Description'] && u['Description'] !== unit ? u['Description'] : '',
        status: awaits ? 'waiting' : status,
        sub: u['SubState'] ?? '',
        pid,
        since,
        restarts: Number(u['NRestarts']) || 0,
        enabled: u['UnitFileState'] === 'enabled',
        transient,
        // The commit a run began on. What is committed beside it later is not what it runs, until it starts again.
        version: (before && (before.invocation === undefined || before.invocation === invocation) ? before.version : null) ?? gitHead(u['WorkingDirectory']),
        next: timers.has(unit) ? new Date(timers.get(unit)!).toISOString() : null,
        threads,
        agents: this.agents.get(unit.replace(/\.(service|timer)$/, '')) ?? [],
        timer: triggeredBy.get(unit) ?? null,
        runs: kind === 'timer' ? (u['Triggers'] || null) : null,
        ...(kind === 'timer' && { schedule: scheduleOf(u), ...hoursOf(u) }),
        ...(kind === 'service' && triggeredBy.has(unit) && { lastRun: await this.lastRun(u, status) }),
        project: threads.map((id) => this.hub.sessions.summaryOf(id)?.project).find(Boolean) ?? null,
        memory: steadyMemory(before?.memory, status === 'running' && /^\d+$/.test(u['MemoryCurrent'] ?? '') ? Number(u['MemoryCurrent']) : null),
        ...(keeps && { keeps }),
        // Its tries in between are no news: it stands as when the wait began.
        ...(awaits && { awaits, sub: 'awaits', pid: null, memory: null, since: before?.awaits ? before.since : new Date(now).toISOString(), restarts: before?.awaits ? before.restarts : Number(u['NRestarts']) || 0 }),
        fileMtime,
        invocation,
      }
      this.units.set(unit, next)
      const events = this.diff(before, next, first)
      for (const e of events) await this.hub.store.addServiceEvent(e)
      const { fileMtime: _, invocation: __, ...pub } = next
      const text = JSON.stringify(pub)
      seen.set(unit, text)
      if (this.sent.get(unit) !== text) {
        changed.push(pub)
        if (!this.sent.has(unit) || newsOf(JSON.parse(this.sent.get(unit)!)) !== newsOf(pub)) news.push(pub)
      }
    }
    for (const unit of [...this.units.keys()].filter((unit) => !seen.has(unit))) {
      this.units.delete(unit)
      this.cpu.delete(unit)
      this.running.delete(unit)
      await this.hub.store.addServiceEvent({ unit, at: now, kind: 'removed', detail: null })
      // Who said they set it up goes with it: the owners kept are of listed units only.
      await this.hub.store.dropServiceOwners(unit)
    }
    // Against what the devices were last sent, not what the last poll saw: a poll that failed
    // after it saw a change (the history or the snapshot could not be written) leaves it to the next.
    const removed = [...this.sent.keys()].filter((unit) => !seen.has(unit))
    if (changed.length || removed.length) await this.hub.store.saveServiceSnapshots([...this.units.values()])
    // The copies of the hub's data: a new point or a threshold crossing matters even when no unit
    // changes, but a second more of age alone is not a change.
    const replicas = await readReplicaStatus(this.hub.options.paths.root)
    const revision = JSON.stringify(replicas, (key, value) => key === 'ageSeconds' ? undefined : value)
    // Whole, and as what changed: a window that takes the smaller form is sent only that (hub.ts).
    if (!first && (changed.length || removed.length || revision !== this.replicaRevision)) {
      this.emit('SERVICES', { services: this.list(), changed, removed, replicas, news: news.length || removed.length || revision !== this.replicaRevision ? news : null })
    }
    // What the devices have now: only once it was sent (or, at the first look, is what they get on connecting).
    this.sent = seen
    this.replicaRevision = revision
  }

  // The computer a link waits for, if it does. One that has run for a minute has its connection: ssh
  // gives up on a silent one by itself, and then this looks again.
  private async awaited(u: Record<string, string>, status: ServiceStatus, since: string | null, before: ServiceSummary | undefined): Promise<string | null> {
    const trying = status === 'restarting' || status === 'starting' || (status === 'running' && (Number(u['NRestarts']) > 0 || before?.awaits) && since !== null && Date.now() - Date.parse(since) < 60_000)
    if (!trying) return null
    const end = await this.far.away(u['ExecStart']), unit = u['Id']!
    if (end) {
      this.back.delete(unit)
      return before?.awaits ?? linkMachine(end, this.hub.queues.machineNodes(), (await this.hub.sessions.machines()).map((m) => m.name))
    }
    // It answers again. The link has until the next look to come up, before it counts as broken.
    if (before?.awaits && status !== 'running' && !this.back.has(unit)) {
      this.back.add(unit)
      // systemd may be minutes from its next try (RestartMaxDelaySec): now is better.
      if (this.installed && spanMs(u['RestartUSecNext']) > POLL_MS) {
        console.log(`[services] ${before.awaits} answers again: ${unit} is tried now`)
        await run('systemctl', ['--user', 'restart', unit, '--no-block']).catch(() => {})
      }
      return before.awaits
    }
    this.back.delete(unit)
    return null
  }

  private sampleCpu(unit: string, value: string | undefined) {
    const nsec = /^\d+$/.test(value ?? '') ? Number(value) : null, at = performance.now()
    if (nsec === null) return void this.cpu.delete(unit)
    const last = this.cpu.get(unit)
    // Asked again at once (an action's own look): the share stands, the time it is measured over is too short.
    if (last && nsec >= last.nsec && at - last.at < 2000) return
    this.cpu.set(unit, { at, nsec, share: last && nsec >= last.nsec ? (nsec - last.nsec) / ((at - last.at) * 1e6) : null })
  }

  /** What one service takes now: its memory, and its processor time as a share of one core. */
  usage(unit: string) {
    return { memory: this.units.get(unit)?.memory ?? null, cpu: this.cpu.get(unit)?.share ?? null }
  }

  /** The newest lines of a listed unit's own log. */
  async log(unit: string) {
    if (!UNIT.test(unit) || !this.units.has(unit)) throw new HttpError(404, 'Unknown service')
    const { stdout } = await run('journalctl', ['--user', '-u', unit, '-n', String(SERVICE_LOG_LINES), '-o', 'json', '--output-fields=MESSAGE,PRIORITY', '--no-pager'], { maxBuffer: 32 << 20, timeout: 10_000 })
    return serviceLog(stdout)
  }

  // Looked at when asked, not on the clock: each look reads something of every program of this user.
  private started: { at: number; found: Promise<StartedProgram[]> } | null = null
  /** What agents' commands left running here that is no service, with the thread each came from. */
  async programs(): Promise<StartedProgram[]> {
    if (!(await this.available)) return []
    if (!this.started || performance.now() - this.started.at > 10_000) this.started = { at: performance.now(), found: agentPrograms(new Set(this.units.keys()), { root: process.env['VOCORUM_PROC'] })
      .then((all) => all.map(({ session, ...p }) => ({ ...p, thread: this.links?.threadOf(session) ?? null }))) }
    return this.started.found
  }

  /** Stops what agents' commands left running, by the ids the list gave. */
  async stopPrograms(ids: string[]) {
    const units = new Set(this.units.keys()), listed = new Map((await this.programs()).map((p) => [p.id, p]))
    const results = await Promise.all(ids.map(async (id) => {
      const result = await stopProgram(id, units, { root: process.env['VOCORUM_PROC'] })
      console.log(`[services] owner stopped ${listed.get(id)?.name ?? 'a program'} (${id}) of thread ${listed.get(id)?.thread ?? 'none'}: ${result}`)
      return result
    }))
    this.started = null
    return { results, programs: await this.programs() }
  }

  /** The hub's own computer: the name its agent has, all the machines that are this one (Admin has no computer of its own), its
   *  memory, and who tells its services: the hub, or on a Mac its agent, as every other machine's does (machine-live.ts), or on
   *  Windows nobody. */
  host() {
    const name = os.hostname().toLowerCase(), nodes = this.hub.queues.machineNodes()
    // The hub's own folder first: a Mac's name changes with its network, and two computers can bear one.
    const own = this.hub.computerStates.own
    const machine = nodes.find((n) => n.machine === own)?.machine ?? nodes.find((n) => n.machine !== ADMIN_MACHINE && n.hostname.toLowerCase() === name)?.machine ?? null
    return { machine, here: [...(machine ? [machine] : []), ...(nodes.some((n) => n.machine === ADMIN_MACHINE) ? [ADMIN_MACHINE] : [])], memory: os.totalmem(), told: process.platform === 'darwin' ? 'agent' as const : process.platform === 'win32' ? null : 'hub' as const }
  }

  // A timer's job's last finished run: when, whether it passed, and if not, why.
  private async lastRun(u: Record<string, string>, status: ServiceStatus): Promise<ServiceSummary['lastRun']> {
    // While it runs, the run before it is still the last one finished.
    if (status === 'running' || status === 'starting') return this.units.get(u['Id']!)?.lastRun ?? null
    const at = stamp(u['ExecMainExitTimestamp'])
    if (!at) return null
    const ok = u['Result'] === 'success'
    if (ok) return { at, ok, error: null }
    const id = u['InvocationID'] ?? ''
    if (id && !this.reasons.has(id)) {
      const log = await run('journalctl', ['--user', '-u', u['Id']!, `_SYSTEMD_INVOCATION_ID=${id}`, '-o', 'cat', '--no-pager'], { maxBuffer: 8 << 20, timeout: 10_000 }).then((r) => r.stdout, () => '')
      if (this.reasons.size > 200) this.reasons.clear()
      this.reasons.set(id, reasonOf(log))
    }
    return { at, ok, error: this.reasons.get(id) ?? null }
  }

  private diff(before: (ServiceSummary & Private) | undefined, next: ServiceSummary & Private, first: boolean): ServiceEvent[] {
    const at = next.since ? Date.parse(next.since) : Date.now()
    if (!before) return first ? [] : [{ unit: next.unit, at: Date.now(), kind: 'appeared', detail: next.status }]
    const out: ServiceEvent[] = []
    const verb: Partial<Record<ServiceStatus, string>> = { running: 'started', waiting: 'started', stopped: 'stopped', failed: 'failed', restarting: 'crashed' }
    if (next.awaits) return before.awaits ? out : [{ unit: next.unit, at, kind: 'awaits', detail: next.awaits }]
    if (before.status !== next.status && verb[next.status]) out.push({ unit: next.unit, at, kind: verb[next.status]!, detail: next.status === 'failed' ? (next.lastRun?.error ?? next.sub) : null })
    // One fall is said once: a unit seen while it waited to start again has its Crashed already.
    const fell = !before.awaits && next.status !== 'restarting' && next.restarts > before.restarts + (before.status === 'restarting' ? 1 : 0)
    if (!fell && before.status === next.status && next.status === 'running' && before.since !== next.since) out.push({ unit: next.unit, at, kind: 'restarted', detail: null })
    if (fell) out.push({ unit: next.unit, at, kind: 'crashed', detail: `restarted automatically (${next.restarts})` })
    if (before.version && next.version && before.version !== next.version) out.push({ unit: next.unit, at, kind: 'version', detail: `${before.version} → ${next.version}` })
    if (before.fileMtime && next.fileMtime && before.fileMtime !== next.fileMtime) out.push({ unit: next.unit, at: next.fileMtime, kind: 'unit file changed', detail: null })
    return out
  }

  // Threads whose messages run systemctl on a unit or write its unit file, newest first.
  private async loadOrigins() {
    if (performance.now() - this.originsAt < 5 * 60_000) return
    this.originsAt = performance.now()
    await this.links?.whenReady()
    // On the first start with the index, until it has the earlier messages (in steps, between
    // which everything else gets a turn).
    await this.named.fill()
    const map = new Map<string, string[]>()
    // The machines whose bots wrote the commands, by unit.
    const authors = new Map<string, Set<string>>()
    const known = new Map<string, string>()
    // Newest first, in pages of 1000 (up to 20000): only unit names are kept, never the text.
    let cursor: string | undefined
    for (let seen = 0; seen < 20_000; ) {
      const rows = await this.named.page(cursor, 1000)
      seen += rows.length
      cursor = rows.at(-1)?.id
      for (const row of rows) {
        const names = unitNames(row.content)
        known.set(row.id, [...names].sort().join(' '))
        for (const name of names) {
          const list = map.get(name) ?? []
          if (!list.includes(row.channelId) && list.length < 5) list.push(row.channelId)
          map.set(name, list)
          const by = authors.get(name) ?? new Set<string>()
          const machine = this.hub.sessions.machineOfAuthor(row.authorId, row.guildId)
          if (machine) by.add(machine)
          authors.set(name, by)
        }
      }
      if (rows.length < 1000) break
    }
    // Kimaki transcripts carry the full shell commands; Discord often shows only a description.
    for (const dir of kimakiDirs(this.hub.options.paths.root)) {
      const transcripts = path.join(dir, 'transcripts')
      if (!this.links || !fs.existsSync(transcripts)) continue
      for (const [session, units] of await this.transcripts.read(transcripts)) {
        const thread = this.links.threadOf(session)
        if (!thread) continue
        for (const name of units) {
          const list = map.get(name) ?? []
          if (!list.includes(thread) && list.length < 5) list.push(thread)
          map.set(name, list)
        }
      }
    }
    this.origins = map
    this.known = known
    this.agents = await this.agentsOf(map, authors)
  }

  // Which machines' agents set a unit up: those that said so (POST /hub/services/started-by), the
  // machine whose bot wrote the command (sessions' one rule), and the machine whose session thread
  // it was run in.
  private async agentsOf(origins: Map<string, string[]>, authors: Map<string, Set<string>>) {
    const said = new Map<string, string[]>()
    for (const o of await this.hub.store.serviceOwners()) said.set(o.unit.replace(/\.(service|timer)$/, ''), [...(said.get(o.unit.replace(/\.(service|timer)$/, '')) ?? []), o.agent])
    const out = new Map<string, string[]>()
    for (const name of new Set([...origins.keys(), ...said.keys()])) {
      const channels = origins.get(name) ?? []
      const found = [...(said.get(name) ?? []), ...(authors.get(name) ?? []), ...channels.map((c) => this.hub.sessions.summaryOf(c)?.machine)]
      out.set(name, [...new Set(found.filter((m): m is string => Boolean(m)))].slice(0, 5))
    }
    return out
  }

  // An agent says it set a unit up (a unit it started itself, with no chat line or transcript to
  // show it): POST /hub/services/started-by {unit, agent?}, with its machine's hub bot token. The
  // owner is the named agent (one that runs on that machine, such as "voice"), else the machine.
  // The unit must be on the list now (404 otherwise); the drawer has it from the next poll.
  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    if (pathname !== '/hub/services/started-by' || req.method !== 'POST') throw new HttpError(404, 'Not found')
    const body = await readJson(req)
    const unit = typeof body['unit'] === 'string' ? (/\.(service|timer)$/.test(body['unit']) ? body['unit'] : `${body['unit']}.service`) : ''
    if (!UNIT.test(unit) || unit.length > 256) throw new HttpError(400, 'unit must be a user unit name, like web-api.service')
    const named = body['agent']
    if (named !== undefined && (typeof named !== 'string' || !AGENT.test(named))) throw new HttpError(400, 'agent must be a short name: letters, digits, - and _, up to 64')
    // Only a unit on the list: nobody can fill the table with names that are not there.
    if (!this.units.has(unit)) throw new HttpError(404, 'No such user unit on this machine')
    const agent = typeof named === 'string' ? named.toLowerCase() : machine
    await this.hub.store.addServiceOwner(unit, agent, machine)
    // The next poll (within 15 s) reads the owners again; the call itself costs no scan.
    this.originsAt = -Infinity
    return { unit, agent, machine }
  }

  // A thread just ran a unit command (or a message that named a unit changed or went): look the
  // origins up again, with a poll in half a second. A message that names what it named when the
  // origins were last read (an agent's text growing after its command) asks for nothing, and
  // many at once ask for one poll.
  observe(event: string, data: any) {
    if (typeof data?.id !== 'string') return
    let names = ''
    if (event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE') {
      if (typeof data.content !== 'string') return
      if (/systemctl --user|systemd-run --user|systemd\/user\//.test(data.content)) names = [...unitNames(data.content)].sort().join(' ')
    } else if (event !== 'MESSAGE_DELETE') return
    if (names === (this.known.get(data.id) ?? '')) return
    this.originsAt = -Infinity
    this.soon ??= setTimeout(() => {
      this.soon = null
      void this.poll(false).catch(() => {})
    }, 500).unref()
  }

  async control(unit: string, verb: ServiceVerb): Promise<ServiceOutcome> {
    const before = this.units.get(unit)
    if (!UNIT.test(unit) || !before) throw new Error('Unknown service')
    if (verb === 'stop' && before.keeps) throw new HttpError(409, 'The hub, a bot or OpenCode is not stopped from here')
    if (verb === 'clear' && before.status !== 'failed') throw new HttpError(409, 'It has not failed')
    const at = Date.now()
    await this.hub.store.addServiceEvent({ unit, at, kind: `${verb} requested`, detail: 'from the hub' })
    await run('systemctl', ['--user', verb === 'clear' ? 'reset-failed' : verb, unit], { timeout: 30_000 })
    await this.poll(false)
    const after = this.units.get(unit)
    const up = before.status === 'running' && before.since ? Date.parse(before.since) : null
    return {
      unit, verb, at, status: after?.status ?? null,
      stopped: verb === 'stop' || (verb === 'restart' && up !== null) ? new Date(at).toISOString() : null,
      since: after && after.status !== 'stopped' && after.status !== 'failed' ? after.since : null,
      ran: verb !== 'start' && up !== null ? Math.max(0, at - up) : null,
    }
  }
}
