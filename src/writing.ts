// A typing notice belongs to one authenticated window. The native shell repeats
// its last focus on reconnect and on coming back into view. A new focus gets
// a new scope, and only a new pulse in that scope counts as input.
import { randomUUID } from 'node:crypto'
import type { WebSocket } from 'ws'
import { P } from './access.ts'
import type { DeviceConnection } from './events.ts'
import type { Hub } from './hub.ts'

type Writer = { channel: string; user: string; peer: string; scope: string; last: number }
type Notice = { writer: Writer; until: number; timer: NodeJS.Timeout; granted?: number }
type Deliver = (to: WebSocket, event: string, data: object) => void
const LIFETIME = 10_000

export class Writing {
  private writers = new WeakMap<DeviceConnection, Writer>()
  private next = new WeakMap<DeviceConnection, number>()
  private active = new Map<DeviceConnection, Notice>()
  private shown = new WeakMap<DeviceConnection, Map<string, Notice>>()
  private unwatch?: () => void

  constructor(private hub: Hub, private windows: ReadonlyMap<WebSocket, DeviceConnection>, private deliver: Deliver) {}

  start() {
    this.unwatch = this.hub.access.onChange(() => {
      for (const [from, notice] of this.active) {
        // Do not carry an unfinished permission check across an access change.
        if (notice.granted === undefined) this.end(from)
        else {
          notice.granted = undefined
          void this.check(from, notice)
        }
      }
    })
  }

  stop() {
    this.unwatch?.()
    for (const notice of this.active.values()) clearTimeout(notice.timer)
    this.active.clear()
  }

  leave(from: DeviceConnection) {
    this.writers.delete(from)
    this.end(from)
  }

  sent(channel: string, user: string) {
    for (const [from, notice] of this.active) {
      if (from.userId === user && notice.writer.channel === channel) this.end(from)
    }
  }

  focus(socket: WebSocket, from: DeviceConnection, signal: unknown) {
    // A row newly in view takes only what remains of the other person's notice.
    for (const channel of this.shown.get(from)?.keys() ?? []) {
      if (!from.visible || !from.typing?.has(channel)) this.show(socket, from, channel)
    }
    if (from.visible) for (const { writer } of this.active.values()) {
      if (writer.peer === from.userId && from.typing?.has(writer.channel)) this.show(socket, from, writer.channel)
    }

    const channel = from.channelId
    const dm = channel && this.hub.dms.get(channel)
    if (!channel || !from.visible || !from.takes.has('writing') || !dm || dm.machine !== null || !dm.users.includes(from.userId)) return this.leave(from)
    const peer = dm.users.find(id => id !== from.userId)
    if (!peer) return this.leave(from)
    const writer = this.writers.get(from)
    const { scope, pulse } = (signal ?? {}) as { scope?: unknown; pulse?: unknown }
    if (!writer || writer.channel !== channel || !signal) {
      const reuse = writer?.channel === channel && !writer.last
      if (!reuse) this.leave(from)
      const fresh = reuse ? writer : { channel, user: from.userId, peer, scope: randomUUID(), last: 0 }
      this.writers.set(from, fresh)
      this.deliver(socket, 'WRITING_READY', { channel_id: channel, user_id: from.userId, scope: fresh.scope })
      return
    }
    if (scope !== writer.scope || typeof pulse !== 'number' || !Number.isSafeInteger(pulse) || Math.abs(pulse) <= writer.last) return
    writer.last = Math.abs(pulse)
    if (pulse < 0) return this.end(from)
    const now = performance.now()
    const old = this.active.get(from)
    // Bound renewals while typing. A fresh line after a stop must still
    // arrive, even if the clear and retype were in the same keystroke burst.
    if (old && now < old.until - LIFETIME + 2000) return
    if (old) clearTimeout(old.timer)
    const until = now + LIFETIME
    const delay = (this.next.get(from) ?? 0) - now
    const begin = () => {
      if (this.active.get(from) !== notice) return
      const at = performance.now()
      if (at >= until) return this.end(from)
      this.next.set(from, at + 400)
      notice.timer = setTimeout(() => this.end(from), until - at).unref()
      void this.check(from, notice)
    }
    // Coalesce rapid stop/start pairs, with just one cancellable timer per
    // window. A deferred start never extends the original input's lifetime.
    const notice: Notice = { writer, until, timer: setTimeout(begin, Math.max(0, delay)).unref() }
    this.active.set(from, notice)
  }

  private async check(from: DeviceConnection, notice: Notice) {
    const { channel, peer } = notice.writer
    const generation = this.hub.access.generation
    const allowed = await Promise.all([
      this.hub.access.can(from.userId, channel, P.SEND_MESSAGES),
      this.hub.access.can(peer, channel, P.SEND_MESSAGES),
      this.hub.twin.prisma.user.count({ where: { id: { in: [from.userId, peer] }, bot: false } }),
    ]).catch(() => null)
    if (this.active.get(from) !== notice || generation !== this.hub.access.generation) return
    if (!allowed || !allowed[0] || !allowed[1] || allowed[2] !== 2 || notice.until <= performance.now()) return this.end(from)
    notice.granted = generation
    this.update(notice.writer)
  }

  private end(from: DeviceConnection) {
    const notice = this.active.get(from)
    if (!notice) return
    clearTimeout(notice.timer)
    this.active.delete(from)
    this.update(notice.writer)
  }

  private update({ channel, peer }: Writer) {
    for (const [socket, to] of this.windows) if (to.userId === peer) this.show(socket, to, channel)
  }

  private show(socket: WebSocket, to: DeviceConnection, channel: string) {
    const shown = this.shown.get(to)
    const previous = shown?.get(channel)
    let current: Notice | undefined
    const now = performance.now()
    if (to.visible && to.typing?.has(channel)) {
      for (const notice of this.active.values()) {
        if (notice.writer.channel === channel && notice.writer.peer === to.userId &&
          notice.granted === this.hub.access.generation && notice.until > (current?.until ?? now)) current = notice
      }
    }
    if (previous === current) return
    const user = (current ?? previous)?.writer.user
    if (!user) return
    const identity = { channel_id: channel, user_id: user }
    if (current) {
      this.shown.set(to, (shown ?? new Map()).set(channel, current))
      this.deliver(socket, 'TYPING_START', { ...identity, expires_in_ms: Math.ceil(current.until - now) })
    } else {
      shown?.delete(channel)
      this.deliver(socket, 'TYPING_STOP', identity)
    }
  }
}
