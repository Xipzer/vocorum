// Who types, among people. A typing notice belongs to one authenticated window: that keys were pressed in the
// box of the chat it has open, never which. It is told to other people's windows that show the chat, by their
// rights at that moment, and to nobody else: no bot, no agent's state, no push, no other chat app. Nothing of
// it is kept or logged.
// The machine of the agent there is told only that a message may come, once in five minutes and never by whom (agent-soon.ts).
//
// The native shell repeats its last focus on reconnect and on coming back into view. So each time a window
// opens a chat the hub gives it a scope (WRITING_READY), and only a new pulse in that scope is typing. It is
// given where another person with a device may read the chat, looking or not: given only while somebody looks,
// it would tell him the moment an Invisible person opens it. Where only he and agents are, his window sends nothing.
import { randomUUID } from 'node:crypto'
import type { WebSocket } from 'ws'
import { P, THREAD_TYPES, type View } from './access.ts'
import type { DeviceConnection } from './events.ts'
import type { Hub } from './hub.ts'

type Writer = { channel: string; scope: string; given: boolean; last: number }
type Notice = { channel: string; user: string; until: number; begun: boolean; timer?: NodeJS.Timeout }
type Deliver = (to: WebSocket, event: string, data: object) => void
const LIFETIME = 10_000

export class Writing {
  private writers = new Map<DeviceConnection, Writer>()
  private next = new WeakMap<DeviceConnection, number>()
  private active = new Map<DeviceConnection, Notice>()
  // Per window: each chat's typing people it was told of.
  private shown = new WeakMap<DeviceConnection, Map<string, Map<string, Notice>>>()
  private changed = new Set<string>()
  private telling = false
  private unwatch?: () => void

  constructor(private hub: Hub, private windows: ReadonlyMap<WebSocket, DeviceConnection>, private deliver: Deliver) {}

  start() {
    this.unwatch = this.hub.access.onChange(() => {
      for (const { channel } of this.writers.values()) this.tell(channel)
      for (const to of this.windows.values()) for (const channel of this.shown.get(to)?.keys() ?? []) this.tell(channel)
    })
  }

  stop() {
    this.unwatch?.()
    for (const notice of this.active.values()) clearTimeout(notice.timer)
    this.active.clear()
    this.writers.clear()
  }

  leave(from: DeviceConnection) {
    this.writers.delete(from)
    this.end(from)
  }

  sent(channel: string, user: string) {
    for (const [from, notice] of this.active) if (notice.user === user && notice.channel === channel) this.end(from)
  }

  focus(from: DeviceConnection, signal: unknown) {
    // Chats this window has stopped showing, and those somebody else has open that it shows now.
    for (const channel of this.shown.get(from)?.keys() ?? []) if (!shows(from, channel)) this.tell(channel)
    for (const [other, { channel }] of this.writers) if (other.userId !== from.userId && shows(from, channel)) this.tell(channel)

    const channel = from.channelId
    if (!channel || !from.visible || !from.takes.has('writing')) return this.leave(from)
    const writer = this.writers.get(from)
    const { scope, pulse } = (signal ?? {}) as { scope?: unknown; pulse?: unknown }
    if (!writer || writer.channel !== channel || !signal) {
      // A scope nothing was typed in yet is given again as it is.
      if (writer?.channel === channel && !writer.last) writer.given = false
      else {
        this.leave(from)
        this.writers.set(from, { channel, scope: randomUUID(), given: false, last: 0 })
      }
      return this.tell(channel)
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
    const begin = () => {
      const at = performance.now()
      if (at >= until) return this.end(from)
      this.next.set(from, at + 400)
      notice.timer = setTimeout(() => this.end(from), until - at).unref()
      notice.begun = true
      this.tell(channel)
    }
    // Coalesce rapid stop/start pairs, with just one cancellable timer per
    // window. A deferred start never extends the original input's lifetime.
    const notice: Notice = { channel, user: from.userId, until, begun: false }
    this.active.set(from, notice)
    const wait = (this.next.get(from) ?? 0) - now
    if (wait > 0) notice.timer = setTimeout(begin, wait).unref()
    else begin()
  }

  private end(from: DeviceConnection) {
    const notice = this.active.get(from)
    if (!notice) return
    clearTimeout(notice.timer)
    this.active.delete(from)
    this.tell(notice.channel)
  }

  // Brings every window that shows this chat up to date, one round at a time.
  private tell(channel: string) {
    this.changed.add(channel)
    if (this.telling) return
    this.telling = true
    void this.rounds().catch(error => console.error('[writing]', error))
  }

  private async rounds() {
    try {
      while (this.changed.size) await this.round()
    } finally {
      this.telling = false
    }
  }

  private async round() {
    const generation = this.hub.access.generation
    const chats = new Map<string, Set<string>>()
    for (const channel of this.changed) {
      const people = this.people(channel)
      if (people.size) chats.set(channel, people)
    }
    this.changed.clear()
    if (!chats.size) return
    const types = new Map((await this.hub.twin.prisma.channel.findMany({ where: { id: { in: [...chats.keys()] } }, select: { id: true, type: true, locked: true } })).map(c => [c.id, c]))
    const asks = [...this.writers.values()].some(w => !w.given && chats.has(w.channel))
    const joined = new Set(asks ? (await this.hub.store.listDevices()).filter(d => !d.revokedAt).map(d => this.hub.userOf(d)) : [])
    const views = new Map<string, View>()
    for (const user of new Set([...joined, ...[...chats.values()].flatMap(people => [...people])])) {
      const view = await this.hub.access.view(user).catch(() => undefined)
      if (view) views.set(user, view)
    }
    // Rights changed meanwhile: nothing is told by the old ones.
    if (generation !== this.hub.access.generation) {
      for (const channel of chats.keys()) this.changed.add(channel)
      return
    }
    for (const channel of chats.keys()) {
      const chat = types.get(channel)
      const may = (user: string, right: bigint) => ((views.get(user)?.channels.get(channel) ?? 0n) & right) === right
      const reads = (user: string) => may(user, P.VIEW_CHANNEL)
      const writes = (user: string) => reads(user) && !!chat && !this.hub.dms.closedNote(channel) &&
        may(user, THREAD_TYPES.has(chat.type) ? P.SEND_MESSAGES_IN_THREADS : P.SEND_MESSAGES) && (!chat.locked || may(user, P.MANAGE_THREADS))
      this.show(channel, reads, writes, [...joined].filter(reads))
    }
  }

  // The people whose rights decide: who has the chat open or on screen, once that is more than one, a notice is
  // still shown, or a window waits for its scope.
  private people(channel: string) {
    const people = new Set<string>()
    let open = false
    for (const to of this.windows.values()) {
      const writer = this.writers.get(to)
      if (shows(to, channel) || writer?.channel === channel) people.add(to.userId)
      if (this.shown.get(to)?.has(channel) || (writer?.channel === channel && !writer.given)) open = true
    }
    return people.size > 1 || open ? people : new Set<string>()
  }

  private show(channel: string, reads: (user: string) => boolean, writes: (user: string) => boolean, readers: string[]) {
    const now = performance.now()
    const typing = new Map<string, Notice>()
    for (const [from, notice] of this.active) {
      if (notice.channel !== channel) continue
      // Who loses the right starts anew when it comes back.
      if (!writes(notice.user)) this.end(from)
      else if (notice.begun && notice.until > now && notice.until > (typing.get(notice.user)?.until ?? 0)) typing.set(notice.user, notice)
    }
    for (const [socket, to] of this.windows) {
      const writer = this.writers.get(to)
      if (writer?.channel === channel && !writer.given && writes(to.userId) && readers.some(user => user !== to.userId)) {
        writer.given = true
        this.deliver(socket, 'WRITING_READY', { channel_id: channel, user_id: to.userId, scope: writer.scope })
      }
      const before = this.shown.get(to)?.get(channel)
      const after = new Map(shows(to, channel) && reads(to.userId) ? [...typing].filter(([user]) => user !== to.userId) : [])
      for (const user of before?.keys() ?? []) if (!after.has(user)) this.deliver(socket, 'TYPING_STOP', { channel_id: channel, user_id: user })
      for (const [user, notice] of after) {
        if (before?.get(user) !== notice) this.deliver(socket, 'TYPING_START', { channel_id: channel, user_id: user, expires_in_ms: Math.ceil(notice.until - now) })
      }
      if (after.size) this.shown.set(to, (this.shown.get(to) ?? new Map()).set(channel, after))
      else this.shown.get(to)?.delete(channel)
    }
  }
}

const shows = (window: DeviceConnection, channel: string) => window.visible && Boolean(window.typing?.has(channel))
