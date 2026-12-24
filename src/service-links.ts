// A service that is only an SSH link to another computer cannot run while that computer is off or
// asleep. ssh ends, systemd starts it again, and so on for as long as it takes: nothing is broken,
// it waits. This says of such a service whether the other computer answers, and what it is called.
import { execFile } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import type { MachineNode } from './agent-queues.ts'

/** The far end of a link, as ssh itself reads the command: the name it was given, and where that is. */
export type LinkEnd = { host: string; hostname: string; port: number; alias: string | null }

// How long an answer is good for, and after how long it is asked again behind the caller's back.
const GOOD_MS = 60_000, AGAIN_MS = 10_000, ANSWER_MS = 4000
// What a computer that is off, asleep or out of reach does. One that refuses the port is on.
const OFF = new Set(['ETIMEDOUT', 'EHOSTUNREACH', 'EHOSTDOWN', 'ENETUNREACH'])

/** The arguments of a unit that runs ssh and nothing else, from systemctl show's ExecStart. */
export function linkArgs(execStart: string | undefined): string[] | null {
  const words = /argv\[\]=(.*?) ; ignore_errors=/.exec(execStart ?? '')?.[1]?.trim().split(/\s+/) ?? []
  return words.length > 1 && ['ssh', 'autossh'].includes(path.basename(words[0]!)) ? words.slice(1) : null
}

/** What `ssh -G` says of them; null when the way there goes through something else (its state says nothing of the far end). */
export function linkEnd(config: string): LinkEnd | null {
  const said = new Map(config.split('\n').map((line) => [line.split(' ', 1)[0]!, line.slice(line.indexOf(' ') + 1).trim()]))
  const direct = (key: string) => !said.get(key) || said.get(key) === 'none'
  const hostname = said.get('hostname'), port = Number(said.get('port'))
  if (!hostname || !port || !direct('proxyjump') || !direct('proxycommand')) return null
  return { host: said.get('host') || hostname, hostname, port, alias: said.get('hostkeyalias') || null }
}

const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
const first = (name: string) => net.isIP(name) ? '' : plain(name.split('.')[0]!)

/**
 * The hub's own name for that computer: by what its bot said of it, else the one machine whose name
 * stands whole in the link's (a computer that is off since the hub started has said nothing). A
 * computer the hub does not know goes by the link's own word.
 */
export function linkMachine(end: LinkEnd, nodes: readonly MachineNode[], machines: readonly string[]): string {
  const words = [end.alias, end.host, end.hostname].flatMap((name) => (name && first(name) ? [first(name)] : []))
  const said = nodes.find((n) => [n.hostname, n.tailnet_host, n.tailnet_dns].some((name) => name && words.includes(first(name))))
  if (said) return said.machine
  const named = machines.filter((m) => plain(m) && words.some((word) => `-${word}-`.includes(`-${plain(m)}-`)))
  return named.length === 1 ? named[0]! : end.host
}

const answers = (end: LinkEnd) => new Promise<boolean>((resolve) => {
  const socket = net.connect({ host: end.hostname, port: end.port })
  const done = (on: boolean) => { socket.destroy(); resolve(on) }
  socket.setTimeout(ANSWER_MS, () => done(false))
  socket.once('connect', () => done(true))
  socket.once('error', (e: NodeJS.ErrnoException) => done(!OFF.has(e.code ?? '')))
})

export class ServiceLinks {
  private ends = new Map<string, Promise<LinkEnd | null>>()
  private asked = new Map<string, { at: number; on: Promise<boolean>; last: boolean | null }>()

  constructor(private readonly reach: (end: LinkEnd) => Promise<boolean> = answers) {}

  /** The far end when it does not answer now; null for a service that is no link, or whose computer is on. */
  async away(execStart: string | undefined): Promise<LinkEnd | null> {
    const args = linkArgs(execStart)
    if (!args) return null
    const key = args.join(' ')
    if (this.ends.size > 100) this.ends.clear()
    if (!this.ends.has(key)) this.ends.set(key, new Promise((resolve) => {
      execFile(process.env['VOCORUM_SSH'] ?? 'ssh', ['-G', ...args], { timeout: 5000 }, (error, stdout) => resolve(error ? null : linkEnd(stdout)))
    }))
    const end = await this.ends.get(key)!
    return end && !(await this.on(end)) ? end : null
  }

  // A look at the services never waits for a computer that is off, but for the first time.
  private on(end: LinkEnd): Promise<boolean> {
    const key = `${end.hostname}:${end.port}`, now = performance.now(), kept = this.asked.get(key)
    if (kept && now - kept.at < AGAIN_MS) return kept.last === null ? kept.on : Promise.resolve(kept.last)
    const last = kept && now - kept.at < GOOD_MS ? kept.last : null
    const next = { at: now, on: this.reach(end), last }
    void next.on.then((on) => { next.last = on })
    this.asked.set(key, next)
    return last === null ? next.on : Promise.resolve(last)
  }
}
