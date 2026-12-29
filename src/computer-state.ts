// Why a computer of the hub is away. That its agent is not connected is seen at once, but it means two things a person
// does something else about: the computer sleeps or is off, and it comes back by itself or by being woken; or it is on and
// its agent has stopped, and somebody has to start it. The hub's own computer is on, or nobody would hear this. Any other
// is asked over Tailscale, the one way there is to it when its agent does not answer. Without Tailscale it is not known,
// and then nothing is said of it: it is offline.

import os from 'node:os'
import type { Hub } from './hub.ts'
import { tailscale } from './platform.ts'
import { machineTitleOf } from './alert-face.ts'

export type AwayWhy = 'stopped' | 'asleep'
/** `since`: when its agent was heard last, in milliseconds; null where the hub never heard it. */
export type AwayAs = { why: AwayWhy | null; since: number | null }

/** Whether these computers are on, by the names Tailscale has for them; null: it cannot say. */
export type LooksOver = (hosts: string[]) => Promise<Map<string, boolean> | null>

type Peer = { DNSName?: string; HostName?: string; Online?: boolean; TailscaleIPs?: string[] }
const plain = (name: string) => name.replace(/\.$/, '').toLowerCase()

/** "Online" stays for minutes after a computer went to sleep, so one that is said to be is asked itself. */
export const overTailscale: LooksOver = async (hosts) => {
  const said = await tailscale(['status', '--json'], 5000).then((r) => JSON.parse(r.stdout) as { BackendState?: string; Peer?: Record<string, Peer> }, () => null)
  if (said?.BackendState !== 'Running') return null
  const peers = Object.values(said.Peer ?? {}), on = new Map<string, boolean>()
  await Promise.all(hosts.map(async (host) => {
    const peer = peers.find((p) => plain(p.DNSName ?? '') === plain(host))
    if (!peer) return
    const address = peer.TailscaleIPs?.[0]
    if (!peer.Online || !address) return void on.set(host, false)
    on.set(host, await tailscale(['ping', '--c', '2', '--timeout', '3s', '--until-direct=false', address], 9000).then((r) => /\bpong\b/.test(r.stdout), () => false))
  }))
  return on
}

// A bot that starts again is back within seconds: asked before, its computer is on and its agent "has stopped".
const FIRST_MS = 15_000
// One that keeps coming and going puts the look off no longer than this.
const LATEST_MS = 60_000
// While somebody looks at the hub at all. It wakes no computer: a sleeping one does not hear it.
const EVERY_MS = 60_000

export class ComputerStates {
  // Machine (lower case) -> whether its computer is on, as it was last seen to be.
  private on = new Map<string, boolean>()
  private timer: NodeJS.Timeout | null = null
  private stopped = false
  private looking = false
  private again = false
  // The first change no look has followed yet.
  private since: number | null = null
  // This computer's own agent, where its bot never said which computer it runs on.
  private here: string | null = null

  constructor(private readonly hub: Hub, private readonly looks: LooksOver = hub.options.looksOver ?? overTailscale, private readonly firstMs = hub.options.looksOverMs ?? FIRST_MS, private readonly everyMs = hub.options.looksOverMs ?? EVERY_MS) {}

  /** Of a machine whose agent is not connected. */
  away(machine: string): AwayAs {
    const name = machine.toLowerCase()
    const on = this.isHere(name) || this.on.get(name)
    return { why: on === undefined ? null : on ? 'stopped' : 'asleep', since: this.hub.queues.lastHeard(name) }
  }

  /** The same in words, with no full stop. */
  async says(machine: string) {
    const name = await machineTitleOf(this.hub, machine), { why } = this.away(machine)
    return why === 'asleep' ? `${name} is asleep or off` : why === 'stopped' ? `The agent on ${name} has stopped` : `${name} is offline`
  }

  /** What there is to say of it, as `says` has it: nothing where its agent is here, or only goes for a moment. */
  async gone(machine: string): Promise<string | null> {
    const settled = !this.stopped && !this.looking && this.since === null, name = machine.toLowerCase()
    return settled && !this.connected().has(name) && !this.hub.carried.holds(machine) ? this.says(machine) : null
  }

  private connected() {
    return new Set([...this.hub.twin.connectedGatewayTokens()].map((key) => this.hub.botTokens.get(key)?.toLowerCase()))
  }

  isHere(machine: string) {
    const name = machine.toLowerCase(), node = this.node(name)
    // Two computers can bear one name; then only the hub's own folder tells which is this.
    const alone = node && this.hub.queues.machineNodes().filter((n) => n.hostname === node.hostname).length === 1
    return alone ? node.hostname === os.hostname() : this.here === name
  }

  /** This computer's own agent, as the hub's folder knew it at the start. */
  get own() {
    return this.here
  }

  private node(name: string) {
    return this.hub.queues.machineNodes().find((n) => n.machine === name)
  }

  async start() {
    const { ownAgent } = await import('./connect-machine.ts')
    this.here = (await ownAgent(this.hub.options.paths).catch(() => null))?.toLowerCase() ?? null
    this.changed()
  }

  /** Somebody's agent came or went. */
  changed() {
    this.again = true
    const now = performance.now()
    this.since ??= now
    if (!this.looking) this.lookIn(Math.max(0, Math.min(this.firstMs, this.since + LATEST_MS - now)))
  }

  private lookIn(ms: number) {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.stopped) return
    this.timer = setTimeout(() => {
      this.looking = true
      this.again = false
      this.since = null
      void this.look().catch((error) => (console.error('[computers]', error), false)).then((more) => {
        this.looking = false
        if (!this.again) void this.hub.voice.tellAway().catch((error) => console.error('[voice]', error))
        if (this.again) this.lookIn(this.firstMs)
        else if (more) this.lookIn(this.everyMs)
      })
    }, ms)
    this.timer.unref()
  }

  // Whether there is a computer to ask again.
  private async look(): Promise<boolean> {
    const connected = this.connected()
    const known = new Set([...this.hub.botTokens.values()].map((machine) => machine.toLowerCase()))
    const gone = this.hub.queues.machineNodes().filter((n) => n.tailnet_dns && known.has(n.machine) && !connected.has(n.machine) && !this.isHere(n.machine))
    if (gone.length && !this.hub.events.connections().length) return true
    const on = gone.length ? await this.looks(gone.map((n) => n.tailnet_dns!)).catch(() => null) : null
    this.on = new Map(gone.flatMap((n) => { const is = on?.get(n.tailnet_dns!); return is === undefined ? [] : [[n.machine, is] as const] }))
    if (!this.stopped) this.hub.sessions.checkMachines()
    return gone.length > 0
  }

  stop() {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
  }
}
