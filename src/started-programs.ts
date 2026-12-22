// What agents started on the hub's machine and that still runs without being a service: a dev server, a watcher, a
// download. OpenCode gives each command the ID of its session (OPENCODE_SESSION_ID), and everything the command starts
// inherits it. A program's environment and command line are read whole and can hold a secret: of the first only that one
// variable is kept, of the second only the program's own name.
// The owner may stop one (stopProgram): its own processes and no others, and never the hub, a Kimaki bot or OpenCode.

import fs from 'node:fs/promises'
import path from 'node:path'

export const PROGRAMS_FEATURE = 'started-programs'
/** Shorter ones are the ordinary commands of a run. */
export const PROGRAM_MIN_AGE = 600
/** `stops`: it can be stopped from the app. Not so when the hub, a Kimaki bot or OpenCode is, or runs in, what the command started. */
export type AgentProgram = { id: string; name: string; session: string; age: number; memory: number; port: number | null; stops: boolean }

type Proc = { pid: number; state: string; parent: number; start: number; memory: number; args: string[]; comm: string; session: string | null; group: string }

const SESSION = /(?:^|\0)OPENCODE_SESSION_ID=(ses_[A-Za-z0-9]{8,64})(?:\0|$)/
const SHELLS = /^(?:bash|sh|dash|zsh|fish)$/
// What a command waits with or is started through: never what it is about.
const HELPERS = /^(?:sleep|tail|cat|tee|grep|rg|awk|sed|head|timeout|nice|nohup|setsid|env|stdbuf|flock|systemd-run|unshare|sudo|xargs|inotifywait)$/
const RUNTIMES = /^(?:node|bun|deno|python|ruby|perl|tsx|uv)$/
const RUNNERS = /^(?:npm|npx|pnpm|yarn|bunx)$/
const HOSTS = /^(?:opencode|opencode-pty|kimaki)$/
const PLAIN = /^[A-Za-z0-9@][\w@.+-]{0,59}$/
// The words after an option may be its value, and those after inline code are for the code: a key can stand in either.
// So a script is only what is written as a file, and a package only what no option with a value can stand before.
const SCRIPT = /^(?:\.{0,2}|~)\/|\.(?:[cm]?[jt]sx?|py|rb|pl|php|sh|bash|zsh|fish)$/i
const SWITCH = /^(?:-y|--yes|--bun|-s|--silent|--offline|--prefer-offline)$|=/

// The hub, Kimaki and OpenCode by the file they run from.
const OURS = /(?:^|\/)(?:kimaki|opencode|vocorum)(?:\.[cm]?js)?$|\/kimaki\/(?:dist|bin|src)\/[\w-]+\.[cm]?[jt]s$|(?:^|\/)hub\.m?[jt]s$/
const KIMAKI = /(?:^|\/)kimaki(?:\.[cm]?js)?$|\/kimaki\/(?:dist|bin|src)\/[\w-]+\.[cm]?[jt]s$/
/** Whether a program is the hub, a Kimaki bot or OpenCode. `kimaki` with the name of a command (tunnel, job run) is a tool
 *  that an agent used: the bot has options only. */
export function runsUs(args: string[], comm: string): boolean {
  const runtime = RUNTIMES.test(base(args[0] ?? '').replace(/^python[\d.]*$/, 'python'))
  const at = runtime ? args.findIndex((arg, i) => i > 0 && !arg.startsWith('-') && SCRIPT.test(arg)) : 0
  const file = args[at]?.split(' ')[0] ?? ''
  if (KIMAKI.test(file) && /^[a-z]/.test(args[at + 1] ?? '')) return false
  return HOSTS.test(comm) || OURS.test(file)
}
/** The same for a running one; one that cannot be read is not. */
export const pidRunsUs = async (pid: number, root = '/proc') =>
  runsUs((await fs.readFile(path.join(root, String(pid), 'cmdline'), 'utf8').catch(() => '')).split('\0').filter(Boolean), (await fs.readFile(path.join(root, String(pid), 'comm'), 'utf8').catch(() => '')).trim())

const base = (file: string) => path.basename(file).replace(/^-/, '')

/** A program's own name from its arguments: the script a runtime runs, the tool a package runner starts. Null for one
 *  that says nothing (a shell with its commands inline, a wait). */
export function programName(args: string[], comm: string): string | null {
  const name = base(args[0]?.split(' ')[0] || comm).replace(/^python[\d.]*$/, 'python')
  const told = (s: string | undefined) => (s && PLAIN.test(s) ? s : null)
  if (HELPERS.test(name)) return null
  if (RUNNERS.test(name)) {
    // npm writes its whole line over its first argument.
    const word = args.join(' ').split(/\s+/).slice(1).find((w) => !/^(?:exec|run|run-script|x|dlx|start|--)$/.test(w) && !(w.startsWith('-') && SWITCH.test(w)))
    return word && !/^-|:/.test(word) ? told(base(word)) : null
  }
  const shell = SHELLS.test(name)
  if (!shell && !RUNTIMES.test(name)) return told(name)
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!
    if (name === 'python' && arg === '-m') return told(args[i + 1])
    // Commands given inline, or read from what is piped in.
    if (shell ? /^-(?:[A-Za-z]*[cs])?$/.test(arg) : /^-(?:[A-Za-z]*c|[a-z]*[ep])?$|^--(?:eval|print)$/.test(arg)) return null
    if (arg.startsWith('-') || !SCRIPT.test(arg)) continue
    const inPackage = /node_modules\/((?:@[^/]+\/)?[^/.][^/]*)\/(?!.*node_modules\/)/.exec(arg)
    return told(inPackage ? inPackage[1]!.split('/').at(-1) : base(arg))
  }
  return shell ? null : told(name)
}

async function readProc(root: string, pid: number): Promise<Proc | null> {
  const dir = path.join(root, String(pid)), read = (file: string, as: BufferEncoding = 'utf8') => fs.readFile(`${dir}/${file}`, as)
  try {
    // Another user's is refused here.
    const session = SESSION.exec(await read('environ', 'latin1'))?.[1] ?? null
    const stat = await read('stat'), end = stat.lastIndexOf(')'), field = stat.slice(end + 2).split(' ')
    const comm = stat.slice(stat.indexOf('(') + 1, end)
    const [cmdline, cgroup, statm] = session || HOSTS.test(comm) ? await Promise.all([read('cmdline'), read('cgroup'), read('statm')]) : ['', '', '']
    const [, resident = 0, shared = 0] = statm.split(' ').map(Number)
    return {
      pid, session, state: field[0]!, parent: Number(field[1]), start: Number(field[19]), comm,
      memory: Math.max(0, (resident - shared) * 4096), args: cmdline.split('\0').filter(Boolean), group: cgroup.trim().split('/').at(-1) ?? '',
    }
  } catch {
    // Gone since, or not to be read.
    return null
  }
}

/** The lowest port each of `pids` listens on. */
async function ports(root: string, pids: number[]): Promise<Map<number, number>> {
  const inodes = new Map<string, number>()
  for (const file of ['net/tcp', 'net/tcp6']) {
    const text = await fs.readFile(path.join(root, file), 'utf8').catch(() => '')
    for (const line of text.split('\n').slice(1)) {
      const at = line.trim().split(/\s+/)
      if (at[3] === '0A') inodes.set(at[9]!, parseInt(at[1]!.split(':').at(-1)!, 16))
    }
  }
  const found = new Map<number, number>()
  if (inodes.size) await Promise.all(pids.map(async (pid) => {
    const dir = path.join(root, String(pid), 'fd')
    for (const fd of await fs.readdir(dir).catch(() => [])) {
      const port = inodes.get(/^socket:\[(\d+)\]$/.exec(await fs.readlink(path.join(dir, fd)).catch(() => ''))?.[1] ?? '')
      if (port && port < (found.get(pid) ?? Infinity)) found.set(pid, port)
    }
  }))
  return found
}

type Command = { id: string; procs: Proc[]; age: number; stops: boolean }

/** What agents' commands left running for ten minutes or more. `units`: the services listed already. `self`: the hub's own process. */
async function commandsLeft(units: ReadonlySet<string>, root: string, self: number, minAge = PROGRAM_MIN_AGE): Promise<Command[]> {
  const uptime = Number((await fs.readFile(path.join(root, 'uptime'), 'utf8').catch(() => '')).split(' ')[0])
  if (!uptime) return []
  const all = new Map<number, Proc>()
  const pids = (await fs.readdir(root)).filter((name) => /^\d+$/.test(name)).map(Number)
  for (let i = 0; i < pids.length; i += 64) for (const p of await Promise.all(pids.slice(i, i + 64).map((pid) => readProc(root, pid)))) if (p) all.set(p.pid, p)
  // One command is one entry: its own scope, where commands get one (run-….scope), else the first program with its session.
  const commands = new Map<string, Proc[]>(), ours = new Set<string>()
  for (const p of all.values()) {
    const host = HOSTS.test(p.comm)
    if (!p.session && !host) continue
    let top = p, hosted = false
    for (let up = all.get(p.parent), n = 0; up && n < 64; up = all.get(up.parent), n++) {
      if (HOSTS.test(up.comm)) { hosted = true; break }
      if (up.session && up.session === p.session) top = up
    }
    const id = /^run-.*\.scope$/.test(p.group) ? p.group : `${top.pid}-${top.start}`
    if (host || p.pid === self || runsUs(p.args, p.comm)) ours.add(id)
    if (host || (!hosted && units.has(p.group))) continue
    commands.set(id, [...(commands.get(id) ?? []), p])
  }
  return [...commands].map(([id, procs]) => ({ id, procs: procs.sort((a, b) => a.start - b.start || a.pid - b.pid), stops: !ours.has(id) }))
    // Clock ticks: 100 a second on every Linux Node runs on.
    .map((c) => ({ ...c, age: Math.floor(uptime - c.procs[0]!.start / 100) })).filter((c) => c.age >= minAge)
}

/** The same as the app lists it, oldest first. */
export async function agentPrograms(units: ReadonlySet<string>, { root = '/proc', self = process.pid } = {}): Promise<AgentProgram[]> {
  const old = await commandsLeft(units, root, self)
  const open = await ports(root, old.flatMap((c) => c.procs.map((p) => p.pid)))
  return old.map(({ id, procs, age, stops }) => ({
    id, age, stops, session: procs[0]!.session!, name: procs.map((p) => programName(p.args, p.comm)).find(Boolean) ?? 'Shell command',
    memory: procs.reduce((sum, p) => sum + p.memory, 0), port: procs.map((p) => open.get(p.pid)).filter((n) => n !== undefined).sort((a, b) => a - b)[0] ?? null,
  })).sort((a, b) => b.age - a.age)
}

export type StopResult = 'stopped' | 'gone' | 'refused' | 'left'
/** Ends what one command left running: asked to end first, and what has not after `waitMs` is ended. Looked up anew, and
 *  each process again by the time it began just before its signal, so that a number used again for another is left alone. */
export async function stopProgram(id: string, units: ReadonlySet<string>, { root = '/proc', self = process.pid, waitMs = 5000, // The numbers of a made-up /proc are no process of this machine.
  kill = ((pid, signal) => { if (root === '/proc') process.kill(pid, signal) }) as (pid: number, signal: NodeJS.Signals) => void } = {}): Promise<StopResult> {
  const look = async (minAge?: number) => (await commandsLeft(units, root, self, minAge)).find((c) => c.id === id)
  const found = await look()
  if (!found) return 'gone'
  if (!found.stops) return 'refused'
  const held = async (procs: Proc[]) => (await Promise.all(procs.map((p) => readProc(root, p.pid)))).flatMap((now, i) => (now && now.start === procs[i]!.start && now.session && now.state !== 'Z' ? [now] : []))
  const signal = async (procs: Proc[], name: NodeJS.Signals) => { for (const p of procs) if ((await held([p])).length) try { kill(p.pid, name) } catch { /* It ended by itself. */ } }
  const ended = async (procs: Proc[], ms: number) => {
    for (const until = performance.now() + ms; ; await new Promise((resolve) => setTimeout(resolve, 100))) {
      if (!(await held(procs)).length) return true
      if (performance.now() >= until) return false
    }
  }
  await signal(found.procs, 'SIGTERM')
  await ended(found.procs, waitMs)
  // What it started while it was ending is part of it too.
  const more = await look(0)
  if (more && !more.stops) return 'left'
  const rest = [...new Map([...found.procs, ...(more?.procs ?? [])].map((p) => [`${p.pid}-${p.start}`, p])).values()]
  await signal(rest, 'SIGKILL')
  return (await ended(rest, 2000)) ? 'stopped' : 'left'
}
