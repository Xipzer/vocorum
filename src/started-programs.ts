// What agents started on the hub's machine and that still runs without being a service: a dev server, a watcher, a
// download. OpenCode gives each command the ID of its session (OPENCODE_SESSION_ID), and everything the command starts
// inherits it. A program's environment and command line are read whole and can hold a secret: of the first only that one
// variable is kept, of the second only the program's own name.

import fs from 'node:fs/promises'
import path from 'node:path'

export const PROGRAMS_FEATURE = 'started-programs'
/** Shorter ones are the ordinary commands of a run. */
export const PROGRAM_MIN_AGE = 600
export type AgentProgram = { id: string; name: string; session: string; age: number; memory: number; port: number | null }

type Proc = { pid: number; parent: number; start: number; memory: number; args: string[]; comm: string; session: string | null; group: string }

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
    const [cmdline, cgroup, statm] = session ? await Promise.all([read('cmdline'), read('cgroup'), read('statm')]) : ['', '', '']
    const [, resident = 0, shared = 0] = statm.split(' ').map(Number)
    return {
      pid, session, parent: Number(field[1]), start: Number(field[19]), comm: stat.slice(stat.indexOf('(') + 1, end),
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

/** What agents' commands left running for ten minutes or more, oldest first. `units`: the services listed already. */
export async function agentPrograms(units: ReadonlySet<string>, { root = '/proc' } = {}): Promise<AgentProgram[]> {
  const uptime = Number((await fs.readFile(path.join(root, 'uptime'), 'utf8').catch(() => '')).split(' ')[0])
  if (!uptime) return []
  const all = new Map<number, Proc>()
  const pids = (await fs.readdir(root)).filter((name) => /^\d+$/.test(name)).map(Number)
  for (let i = 0; i < pids.length; i += 64) for (const p of await Promise.all(pids.slice(i, i + 64).map((pid) => readProc(root, pid)))) if (p) all.set(p.pid, p)
  // One command is one entry: its own scope, where commands get one (run-….scope), else the first program with its session.
  const commands = new Map<string, Proc[]>()
  for (const p of all.values()) {
    if (!p.session) continue
    let top = p, hosted = false
    for (let up = all.get(p.parent), n = 0; up && n < 64; up = all.get(up.parent), n++) {
      if (HOSTS.test(up.comm)) { hosted = true; break }
      if (up.session === p.session) top = up
    }
    if (HOSTS.test(p.comm) || (!hosted && units.has(p.group))) continue
    const id = /^run-.*\.scope$/.test(p.group) ? p.group : `${top.pid}-${top.start}`
    commands.set(id, [...(commands.get(id) ?? []), p])
  }
  const old = [...commands].map(([id, procs]) => ({ id, procs: procs.sort((a, b) => a.start - b.start || a.pid - b.pid) }))
    // Clock ticks: 100 a second on every Linux Node runs on.
    .map((c) => ({ ...c, age: Math.floor(uptime - c.procs[0]!.start / 100) })).filter((c) => c.age >= PROGRAM_MIN_AGE)
  const open = await ports(root, old.flatMap((c) => c.procs.map((p) => p.pid)))
  return old.map(({ id, procs, age }) => ({
    id, age, session: procs[0]!.session!, name: procs.map((p) => programName(p.args, p.comm)).find(Boolean) ?? 'Shell command',
    memory: procs.reduce((sum, p) => sum + p.memory, 0), port: procs.map((p) => open.get(p.pid)).filter((n) => n !== undefined).sort((a, b) => a - b)[0] ?? null,
  })).sort((a, b) => b.age - a.age)
}
