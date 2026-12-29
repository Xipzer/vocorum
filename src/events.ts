// WS /client/events: tees the twin's gateway dispatches for the hub's guilds to
// signed-in devices, each person only what they may see: channel events only
// for channels they can view, guild events only for guilds they are in.
// Interaction and voice events are never forwarded: they carry tokens meant
// for bots only.

import type http from 'node:http'
import { randomUUID } from 'node:crypto'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import { keepPulse } from 'discord-digital-twin/src/pulse'
import { closeGently } from 'discord-digital-twin/src'
import { HttpError } from './auth.ts'
import { P, THREAD_TYPES } from './access.ts'
import { compareSnowflakes, generateSnowflake } from 'discord-digital-twin/src/snowflake'
import { snowflakeTime } from './discord/rest.ts'
import type { Hub } from './hub.ts'
import type { DeviceRow, DeviceUi } from './store.ts'
import { VIEW_HELLO_MS } from './guest-view.ts'
import { APP_LINE, HeldLine, isHeld } from './held-line.ts'
import { PackedLine, packs } from './packed-line.ts'
import { handUntil } from './hand.ts'
import { traceInteraction } from './interaction-trace.ts'
import { PLATFORMS } from './telemetry.ts'
import { asOfToday } from './old-lines.ts'
import { messagePreview } from './preview-text.ts'
import { Writing } from './writing.ts'
import { AccessNews } from './access-news.ts'
import { asRead, marked } from './thread-marks.ts'
import { namesSource } from './writers.ts'
import { ChannelType } from 'discord-api-types/v10'

const LOG_SENT = process.env['VOCORUM_DEBUG'] === '1'
// With VOCORUM_DEBUG=1, as the request lines are: one line when a device's socket opens or closes,
// and one for each message update with the sockets it was written to, so that it can be told
// afterwards whether an edit went out to a device. A socket is named by its kind only: the app's
// platform out of telemetry's list once the device has said it, else web or app; never a word a
// device made up. No text, no name, and no id but the message's and its chat's, which the log
// names already. "Written to" is not "arrived": the socket of a device that sleeps still counts
// until it closes. The message lines go where the others go, and are kept as long as they are, so
// they count his own devices' sockets only: a count of another person's would tell when that
// person's phone was connected, kept with no switch and no erase. The socket lines tell when his
// devices were connected, so they are not written to the log: they go into his recording
// (Telemetry.hubLine), only while it is on and only for his own devices, and are kept and erased
// with the rest of it. A close tells how long the socket was open only when the whole of that time
// was recorded: open while recording was on, and no turning off or erase since.
// A message that is edited many times in a row (an agent that streams by editing) gets its line
// at once, and then one every TRACE_HOLD_MS at most: that one stands for the edits since
// (merged), tells of the last of them, of the fewest sockets any of them reached (least) and of
// how many reached none, and says how long it was held.
const tracing = () => process.env['VOCORUM_DEBUG'] === '1'
const TRACE_HOLD_MS = 2000

export const CLIENT_EVENTS = new Set([
  'MESSAGE_CREATE',
  'MESSAGE_UPDATE',
  'MESSAGE_DELETE',
  'MESSAGE_REACTION_ADD',
  'MESSAGE_REACTION_REMOVE',
  'THREAD_CREATE',
  'THREAD_UPDATE',
  'THREAD_DELETE',
  'CHANNEL_CREATE',
  'CHANNEL_UPDATE',
  'CHANNEL_DELETE',
  'CHANNEL_PINS_UPDATE',
  'TYPING_START',
  'VOICE_STATE_UPDATE',
  'GUILD_UPDATE',
  'GUILD_ROLE_CREATE',
  'GUILD_ROLE_UPDATE',
  'GUILD_ROLE_DELETE',
  'GUILD_MEMBER_ADD',
  'GUILD_MEMBER_UPDATE',
  'GUILD_MEMBER_REMOVE',
  // A guild's slash commands, as the whole new list (the twin says only which guild).
  'GUILD_APPLICATION_COMMANDS_UPDATE',
])

// What a guest's window may say: which chat it shows, whether it is in front, that its computer is locked, whose typing it draws, and that it reads pulses.
const GUEST_FOCUS = ['channel_id', 'visible', 'front', 'away', 'typing', 'takes'] as const
const pickOut = <T extends object>(from: T, keys: readonly (keyof T)[]) => Object.fromEntries(keys.filter((k) => Object.hasOwn(from, k)).map((k) => [k, from[k]])) as Partial<T>

// The most threads one window is sent live runs of, and channels typing notices of.
const MAX_LIVE = 20

// Sidebar rows also subscribe. Keep the open chat inside the limit, even when the
// window sends the whole list in id order. An empty list still unsubscribes it.
function watched(ids: unknown[], active: string | null) {
  const chosen = new Set<string>()
  if (active && ids.includes(active)) chosen.add(active)
  for (const id of ids) {
    if (chosen.size === MAX_LIVE) break
    if (typeof id === 'string' && /^\d{1,20}$/.test(id)) chosen.add(id)
  }
  return chosen
}
// How long a typing notice lasts, as on Discord.
const TYPING_MS = 10_000

// Events after which who-can-see-what may have changed.
const CHANNEL_WRITES = new Set(['CHANNEL_CREATE', 'CHANNEL_UPDATE', 'THREAD_CREATE', 'THREAD_UPDATE'])
// Who is in a thread: access only for a private thread (Access.threadMembersChanged).
const MEMBERSHIP = new Set(['THREAD_MEMBERS_UPDATE', 'THREAD_MEMBER_UPDATE'])
// Gone after the event: who could see it is answered from before it.
const REMOVALS = new Set(['CHANNEL_DELETE', 'THREAD_DELETE'])
const COUNTED = new Set(['MESSAGE_CREATE', 'MESSAGE_DELETE', 'MESSAGE_DELETE_BULK'])
// Role and membership changes: devices refetch /client/state to pick up what they can now see.
const ACCESS = new Set(['GUILD_ROLE_CREATE', 'GUILD_ROLE_UPDATE', 'GUILD_ROLE_DELETE', 'GUILD_MEMBER_ADD', 'GUILD_MEMBER_UPDATE', 'GUILD_MEMBER_REMOVE'])

// One open app window: which device and person, the channel it shows, and
// whether it can be seen. The client reports the last two with {op: 'focus'}.
// `front`: it has the keyboard too, so its chat is being read; one beside another program's window is seen and not read.
// A window that does not say counts as in front, as older apps do.
// `hand`: until when a person's hand may have been on it (hand.ts, performance.now()); a guest's window has none, and one out
// of view only while a voice message is recorded in it. `recorded`: the same of such a recording alone.
// `live`: the threads whose live run the window shows (docs/live-runs.md); null for a window
// that has not said, which is sent every thread's.
// `typing`: the channels whose typing notices it shows, in the same way.
// `takes`: the smaller forms of events the window said it reads (its focus message's `takes`), e.g.
// 'services-delta'; a window that did not say gets the whole form, as older apps expect.
export type DeviceConnection = { deviceId: string; userId: string; name: string; kind: 'web' | 'app'; channelId: string | null; visible: boolean; front: boolean; hand?: number; recorded?: number; live: Set<string> | null; typing: Set<string> | null; takes: Set<string>; session?: { token: string; kind: 'bearer' | 'cookie' };
  // The owner looking as a guest (guest-view.ts): it hears what the guest hears and stands for nobody's presence.
  view?: { pass: string; deviceId: string } }
// What an app was asked to answer for: the number its ping held, and the alerts sent before it.
// `told`: what went out over the line so far, until it has been told what the device missed.
type Asked = { last: number; open: Array<{ n: number; ids: string[] }>; told?: Set<string> }

// Who a hub-made event is for. Absent fields do not restrict.
export type Audience = {
  userId?: string
  users?: ReadonlySet<string>
  guildId?: string
  channelId?: string
  hubOwner?: boolean
  // With channelId: something kept beside it, for those who may read its earlier messages.
  history?: true
  // Only windows that show this thread's live run (and those that have not said what they show).
  live?: string
  // Only windows that said they take this form; or only those that did not.
  takes?: string
  lacks?: string
  // Per recipient payload (privacy); null skips that recipient.
  shape?: (recipientUserId: string) => unknown | null | Promise<unknown | null>
}

type Data = { id?: string; type?: number; added_members?: Array<{ user_id?: string }>; channel_id?: string; parent_id?: string; guild_id?: string; user?: { id?: string }; author?: { id: string; bot?: boolean }; attachments?: Array<{ filename?: string }>; board_carrier?: true; last_message?: unknown; name?: string; thread_metadata?: { archived?: boolean } }
type ChannelWrites = Map<string, { event: string; data: Data }>

type Peer = DeviceConnection & { sequence: number; since: number; line: string; packed?: PackedLine }

export class ClientEvents {
  // A cheap invalidation frontier. Rotation or hub restart forces a fresh read.
  private historyInstance = randomUUID()
  private historyChanges = new Map<string, number>()
  private personalChanges = new Map<string, Map<string, number>>()
  private historyEntries = 0

  private historyChanged(id: string, viewer?: string) {
    let changes = viewer ? this.personalChanges.get(viewer) : this.historyChanges
    if (this.historyEntries >= 8192 && !changes?.has(id)) {
      this.historyInstance = randomUUID()
      this.historyChanges.clear()
      this.personalChanges.clear()
      this.historyEntries = 0
      changes = undefined
    }
    if (!changes) {
      changes = this.historyChanges
      if (viewer) this.personalChanges.set(viewer, (changes = new Map()))
    }
    if (!changes.has(id)) this.historyEntries++
    changes.set(id, (changes.get(id) ?? 0) + 1)
  }

  history(readable: (id: string) => boolean, viewer?: string) {
    const versions: Record<string, number> = {}
    for (const [id, version] of this.historyChanges) if (readable(id)) versions[id] = version
    if (viewer) for (const [id, version] of this.personalChanges.get(viewer) ?? []) if (readable(id)) versions[id] = (versions[id] ?? 0) + version
    return { instance: this.historyInstance, versions }
  }
  // A quiet import changes a reader's history without publishing an event.
  importedHistory(channelId: string) {
    this.historyChanged(channelId)
    this.countChanged(channelId)
    this.imported.chats.add(channelId)
  }
  // What came in without an event: the chats, and the servers whose roles, people or emoji did. The end of the import
  // tells the windows (importEnded).
  private readonly imported = { chats: new Set<string>(), guilds: new Set<string>(), people: new Set<string>() }
  importedChats(ids: string[]) {
    for (const id of ids) this.imported.chats.add(id)
  }
  importedServer(guildId: string) {
    this.imported.guilds.add(guildId)
  }
  // Someone who writes there is new, or has another name now.
  importedPeople(guildId: string) {
    this.imported.people.add(guildId)
  }
  // An import ended, of one server or of any. Only the windows of a server in which something came are told: one that
  // follows a server ends every few minutes, mostly with nothing. Messages alone change nobody's rights, so for them no
  // window gives up what it knows (HISTORY_IMPORTED).
  async importEnded(only: string | null) {
    const { chats, guilds, people } = this.imported
    // What comes in while this looks is told at the next end.
    const asked = [...chats]
    const rows = asked.length ? await this.hub.twin.prisma.channel.findMany({ where: { id: { in: asked } }, select: { id: true, guildId: true } }) : []
    const here = new Set(rows.map((r) => r.id))
    for (const id of asked) if (!here.has(id)) chats.delete(id)
    for (const { id } of this.hub.guilds) {
      if (only && id !== only) continue
      const came = rows.filter((r) => r.guildId === id)
      for (const row of came) chats.delete(row.id)
      const named = people.delete(id)
      if (guilds.delete(id)) this.send('ACCESS_CHANGED', { guild_id: id }, { guildId: id })
      else if (came.length || named) this.send('HISTORY_IMPORTED', { guild_id: id }, { guildId: id })
    }
  }
  // A committed change to which of a thread's messages count, seen outside the Twin's dispatches.
  countChanged(channelId: string) {
    this.hub.counts.raise(channelId)
    this.counted()
  }
  // A thread's count follows the message frames already queued for it (thread-counts.ts).
  // One publish waits at the queue's tail, after the frames of the changes it covers. An event
  // queued behind it moves it back to the new tail instead of cancelling it.
  private countsQueued = false
  private counted() {
    if (this.countsQueued) return
    this.countsQueued = true
    this.countsAtTail()
  }
  private countsAtTail() {
    const tail: Promise<void> = this.queue = this.queue.then(() => {
      if (this.queue !== tail) return this.countsAtTail()
      this.countsQueued = false
      return this.hub.counts.publish()
    }).catch((error) => console.error('[thread counts]', error))
  }
  private wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  private sockets = new Map<WebSocket, Peer>()

  // A guest hears what stands in his list and as he may have it (guests.ts), whoever sends it and by whichever way.
  private asGiven(peer: DeviceConnection, frame: string) {
    return this.hub.guests.is(peer.userId) ? this.hub.guests.frame(peer.userId, frame) : frame
  }
  // Out of band: not numbered.
  private aside(socket: WebSocket, peer: DeviceConnection, event: string, d?: unknown) {
    const own = this.asGiven(peer, JSON.stringify({ t: event, d }))
    if (own && socket.readyState === WebSocket.OPEN) socket.send(own)
  }

  // Number only frames actually delivered to this window, after all viewer,
  // fixture and focus checks. A new socket has its own sequence starting at
  // HELLO. Native-only notifications and restart control are out of band.
  private write(to: WebSocket, frame: string) {
    const socket = (to as { to?: WebSocket }).to ?? to, peer = this.sockets.get(socket)
    if (!peer || socket.readyState !== WebSocket.OPEN) return
    const own = this.asGiven(peer, frame)
    // The JSON envelope is already encoded once for all eligible windows.
    if (own) (peer.packed ?? socket).send(`{"s":${++peer.sequence},${own.slice(1)}`)
  }
  private platforms = new Map<string, string>()
  private kindOf(connection: DeviceConnection) {
    return this.platforms.get(connection.deviceId) ?? connection.kind
  }
  // His own sockets open now: the only ones a trace counts.
  private ownOpen() {
    let n = 0
    for (const connection of this.sockets.values()) if (this.hub.access.isHubOwner(connection.userId)) n++
    return n
  }
  private traceSocket(phase: 'open' | 'close', connection: DeviceConnection, more: { code?: number; lasted?: number } = {}) {
    if (tracing()) this.hub.telemetry.hubLine(connection.userId, connection.deviceId, { k: 'socket', phase, kind: this.kindOf(connection), ...more, open: this.ownOpen() })
  }
  private traceWritten(to: Map<string, number> | undefined, connection: DeviceConnection) {
    if (to && this.hub.access.isHubOwner(connection.userId)) to.set(this.kindOf(connection), (to.get(this.kindOf(connection)) ?? 0) + 1)
  }
  private traceUpdate(data: unknown, to: Map<string, number> | undefined, byHub: boolean, channelId?: string) {
    if (!tracing()) return
    const m = data as { id?: unknown; channel_id?: unknown }
    const id = (value: unknown) => (typeof value === 'string' && /^\d{1,20}$/.test(value) ? value : undefined)
    let sent = 0
    for (const n of to?.values() ?? []) sent += n
    const line = { phase: 'updated', ...(byHub && { by: 'hub' }), message: id(m.id), channel: id(m.channel_id) ?? id(channelId), sent, to: Object.fromEntries(to ?? []) }
    const key = `${line.message}:${line.channel}`
    const row = this.rows.get(key)
    if (row) {
      row.last = { line, at: performance.now() }
      row.merged++
      row.least = Math.min(row.least, sent)
      if (sent === 0) row.none++
      return
    }
    console.info('[message]', JSON.stringify(line))
    this.rows.set(key, this.row(key))
  }
  // A row of edits of one message: what its last edit's line says, how many edits wait in it, the
  // fewest sockets one of them was written to and how many were written to none.
  private rows = new Map<string, { last?: { line: object; at: number }; merged: number; least: number; none: number; timer: NodeJS.Timeout }>()
  private row(key: string) {
    return { merged: 0, least: Infinity, none: 0, timer: this.traceLater(key) }
  }
  private merged(row: { last?: { line: object; at: number }; merged: number; least: number; none: number }) {
    return JSON.stringify({ ...row.last!.line, merged: row.merged, least: row.least, none: row.none, held: Math.round(performance.now() - row.last!.at) })
  }
  private traceLater(key: string) {
    const timer = setTimeout(() => {
      const row = this.rows.get(key)
      if (!row?.last) return void this.rows.delete(key)
      console.info('[message]', this.merged(row))
      this.rows.set(key, this.row(key))
    }, TRACE_HOLD_MS)
    timer.unref()
    return timer
  }
  private unobserve: (() => void) | null = null
  private unlisten: (() => void) | null = null
  private check: NodeJS.Timeout | null = null
  private queue: Promise<void> = Promise.resolve()
  // Frames built outside the Twin's dispatches keep their place among the queued ones.
  inOrder(run: () => Promise<void>) {
    this.queue = this.queue.then(run).catch((error) => console.error('[events]', error))
  }

  private writing: Writing
  private accessNews: AccessNews
  constructor(private readonly hub: Hub) {
    this.accessNews = new AccessNews(hub, () => new Set([...this.sockets.values()].map((c) => c.userId)), (look) => this.inOrder(look))
    this.writing = new Writing(hub, this.sockets, (socket, t, d) => this.write(socket, JSON.stringify({ t, d })))
  }

  // With VOCORUM_DEBUG=1: once a minute, what went to devices, by event, the most bytes first. A phone pays for each.
  private sent = new Map<string, { n: number; bytes: number; max: number }>()
  private sentTick = 0
  private count(event: string, length: number) {
    if (!LOG_SENT) return
    const seen = this.sent.get(event) ?? { n: 0, bytes: 0, max: 0 }
    this.sent.set(event, { n: seen.n + 1, bytes: seen.bytes + length, max: Math.max(seen.max, length) })
  }
  private reportSent() {
    const kb = (bytes: number) => Math.round(bytes / 1024)
    const most = [...this.sent].filter(([, f]) => kb(f.bytes)).sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 8)
    if (most.length) console.log(`[events] sent, last minute: ${most.map(([event, f]) => `${event} ${kb(f.bytes)} KB in ${f.n} (largest ${kb(f.max)} KB)`).join(', ')}`)
    this.sent.clear()
  }

  start() {
    this.writing.start()
    // What each device said it is, the last time it connected: a socket is named by it at once.
    if (tracing()) void this.hub.store.deviceApps().then((apps) => {
      for (const [deviceId, app] of apps) if (app.platform && PLATFORMS.has(app.platform) && !this.platforms.has(deviceId)) this.platforms.set(deviceId, app.platform)
    }).catch((error) => console.error('[events]', error))
    // mirrorChannels broadcasts the rows of one committed transaction synchronously.
    // Share the invalidation and title write, never a reader's permission decision.
    // Close the group at the first async boundary, other event or repeated channel.
    let pending: ChannelWrites | undefined
    this.unobserve = this.hub.twin.observeDispatches((event, data) => {
      if (CHANNEL_WRITES.has(event)) {
        const row = data as Data
        if (!pending || !row.id || pending.has(row.id)) {
          const group: ChannelWrites = new Map()
          pending = group
          queueMicrotask(() => { if (pending === group) pending = undefined })
          this.queue = this.queue.then(() => this.channelWrites(group)).catch(error => console.error('[events]', error))
        }
        pending.set(row.id ?? '', { event, data: row })
        return
      }
      pending = undefined
      const id = (data as Data | null)?.channel_id
      if (event === 'MESSAGE_CREATE' && id) this.writing.sent(id, (data as Data).author?.id ?? '')
      if (event.startsWith('MESSAGE_') && id) this.historyChanged(id)
      // The Twin broadcasts after its write commits: the one place a count's revision is raised.
      if (COUNTED.has(event) && id) this.hub.counts.raise(id)
      if (REMOVALS.has(event) && (data as Data | null)?.id) this.hub.counts.forget((data as Data).id!)
      if (event === 'GUILD_DELETE' && (data as Data | null)?.id) this.hub.counts.forgetGuild((data as Data).id!)
      // In order, one at a time: a delete must be judged before the next change.
      this.queue = this.queue.then(() => this.dispatch(event, data as Data)).catch((error) => console.error('[events]', error))
      if (COUNTED.has(event) && id) this.counted()
    })
    this.unlisten = this.hub.access.onChange(() => this.accessNews.changed())
    this.check = setInterval(() => {
      this.sentTick = (this.sentTick + 1) % 2
      if (this.sentTick === 0) this.reportSent()
      void this.endExpired().catch((error) => console.error('[events]', error))
    }, 30_000)
    this.check.unref()
  }

  // Before stop(): every device's socket is told that the hub is closing it and given graceMs to
  // answer. An app tells that from a fault, and comes back at its shortest retry delay. First a
  // HUB_RESTARTING frame says it is planned ({update}: an update is installing), which an app reads
  // the same way whether it holds the socket itself or the native shell holds it (that one passes
  // frames on, not close reasons): it shows the hub restarting, not "Can't reach the hub" (film 1, X129).
  close(graceMs: number, notice: { update: boolean } = { update: false }) {
    for (const [socket, peer] of this.sockets) this.aside(socket, peer, 'HUB_RESTARTING', notice)
    return closeGently([...this.sockets.keys()], graceMs, 'hub restarting')
  }

  stop() {
    this.writing.stop()
    this.unlisten?.()
    this.accessNews.stop()
    this.unobserve?.()
    if (this.check) clearInterval(this.check)
    // A line that was waiting is written now: the hub's last word on that message.
    for (const row of this.rows.values()) {
      clearTimeout(row.timer)
      if (row.last) console.info('[message]', this.merged(row))
    }
    this.rows.clear()
    for (const socket of this.sockets.keys()) socket.terminate()
    this.sockets.clear()
    this.wss.close()
  }

  private hello(ws: WebSocket, { deviceId, userId }: DeviceConnection, held = 0) {
    const frame = this.asGiven({ ...this.sockets.get(ws)! }, JSON.stringify({ t: 'HELLO', d: { deviceId, userId, pulse: true, answers: true, up: Math.round(process.uptime()), line: this.sockets.get(ws)!.line, ...(held && { held }) } }))
    if (frame) ws.send(`${frame.slice(0, -1)},"s":0}`)
  }

  // Which app a device runs (its version, build and platform), as it says in its focus message
  // or when it connects: kept per device, written only when it changes.
  private apps = new Map<string, string>()
  private noteApp(connection: DeviceConnection, app: unknown) {
    if (!app || typeof app !== 'object') return
    const field = (value: unknown, max: number) => (typeof value === 'string' && /^[\w .+()-]{1,64}$/.test(value) ? value.slice(0, max) : null)
    const a = app as Record<string, unknown>
    const version = field(a['version'], 32)
    if (!version) return
    // ui: {commit, source: built-in | bundle, seq?}; anything else is left as not said.
    const u = a['ui'] && typeof a['ui'] === 'object' ? (a['ui'] as Record<string, unknown>) : null
    const commit = typeof u?.['commit'] === 'string' && /^[0-9a-f]{7,64}$/.test(u['commit']) ? u['commit'] : null
    const source = u?.['source'] === 'built-in' || u?.['source'] === 'bundle' ? u['source'] : null
    const ui: DeviceUi | undefined = commit && source ? { commit, source, seq: Number.isSafeInteger(u!['seq']) ? (u!['seq'] as number) : null } : undefined
    // autoUpdate: a desktop app's Update automatically switch; null when it does not say.
    const autoUpdate = typeof a['autoUpdate'] === 'boolean' ? a['autoUpdate'] : null
    const next = { version, build: field(a['build'], 32), platform: field(a['platform'], 32), autoUpdate, ...(ui && { ui }) }
    if (next.platform && PLATFORMS.has(next.platform)) this.platforms.set(connection.deviceId, next.platform)
    else this.platforms.delete(connection.deviceId)
    const key = JSON.stringify(next)
    if (this.apps.get(connection.deviceId) === key) return
    this.apps.set(connection.deviceId, key)
    void this.hub.store.setDeviceApp(connection.deviceId, next).catch((error) => console.error('[events]', error))
  }

  // Resolves when queued dispatches have been sent (tests).
  flush() {
    return this.queue
  }

  // A socket lives only as long as the session it opened with (logout, expiry).
  async endExpired() {
    for (const [socket, connection] of this.sockets) {
      if (!connection.session) continue
      const device = await this.hub.store.sessionDevice(connection.session.token, connection.session.kind)
      if (connection.view ? !this.viewStands(connection.view, device) : !device || device.id !== connection.deviceId) socket.close(4001, 'Session ended')
    }
  }

  disconnectDevice(deviceId: string) {
    for (const [socket, connection] of this.sockets) if (connection.deviceId === deviceId || connection.view?.deviceId === deviceId) socket.close(4001, 'Device revoked')
  }

  private viewStands(view: { pass: string }, device: DeviceRow | null) {
    try {
      return Boolean(this.hub.views.as(view.pass, device))
    } catch {
      return false
    }
  }

  reading(userId: string, channelId: string): Set<string> {
    const devices = new Set<string>()
    for (const [ws, c] of this.sockets) {
      if (!c.view && ws.readyState === WebSocket.OPEN && c.userId === userId && c.visible && c.front && c.channelId === channelId) devices.add(c.deviceId)
    }
    return devices
  }

  // A reconnect can briefly leave two sockets for one app: the newest is the one it reads. A
  // revoked socket can also be closing while it is still in this map. owed: the alert's id, which
  // the app answers for; one that shows the chat, and every one when payload is null, only says that
  // it is awake. viaApple: these get it from Apple. Its session is looked up here, with no await
  // before the frame: one that ended, or is another person's by now, gets nothing.
  notifyApps(payload: object | null, only: { userId?: string; devices: ReadonlySet<string> }, quiet: ReadonlySet<string>, owed: string | null = null, viaApple: ReadonlySet<string> = new Set()) {
    const notified = new Set<string>()
    const seen = new Set<string>()
    for (const [ws, c] of [...this.sockets].reverse()) {
      if (c.kind !== 'app' || isHeld(ws) || (only.userId && c.userId !== only.userId) || !only.devices.has(c.deviceId)) continue
      if (ws.readyState !== WebSocket.OPEN || seen.has(c.deviceId) || viaApple.has(c.deviceId)) continue
      if (!this.hub.store.currentAppSession(c.deviceId, c.userId, this.hub.options.config.ownerUserId, c.session)) continue
      seen.add(c.deviceId)
      if (payload && !quiet.has(c.deviceId)) {
        this.aside(ws, c, 'NOTIFY', payload)
        notified.add(c.deviceId)
      }
      if (owed) this.ask(ws, [owed])
    }
    return notified
  }

  /** A frame for the app itself, not its page. False when it is not connected. */
  toApp(deviceId: string, userId: string, event: string, data: unknown): boolean {
    const [ws, c] = [...this.sockets].reverse().find(([ws, c]) => c.kind === 'app' && !isHeld(ws) && c.deviceId === deviceId && c.userId === userId && ws.readyState === WebSocket.OPEN) ?? []
    if (!ws || !c || !this.hub.store.currentAppSession(deviceId, userId, this.hub.options.config.ownerUserId, c.session)) return false
    this.aside(ws, c, event, data)
    return true
  }

  // Counts up each time a window says something: the highest is the one used last.
  private uses = 0
  private used = new WeakMap<WebSocket, number>()
  /** One frame to one window of one device: the one in front, else the one used last. False when none that
   *  takes `form` is there. Decided and written with no wait between, so a session that ended gets nothing. */
  toWindow(deviceId: string, userId: string, form: string, event: string, data: unknown): boolean {
    const [found] = [...this.sockets]
      .filter(([ws, c]) => c.deviceId === deviceId && c.userId === userId && ws.readyState === WebSocket.OPEN && c.takes.has(form) && (!c.session || this.hub.store.currentSession(c.deviceId, c.userId, this.hub.options.config.ownerUserId, c.session)))
      .sort(([x, a], [y, b]) => Number(b.visible) - Number(a.visible) || (this.used.get(y) ?? 0) - (this.used.get(x) ?? 0))
    if (!found) return false
    this.write(found[0], this.hub.relativize(JSON.stringify({ t: event, d: data })))
    return true
  }

  // Whether the device has the app open in front, as far as its newest connection says.
  inFront(deviceId: string) {
    return [...this.sockets].reverse().find(([ws, c]) => !isHeld(ws) && c.deviceId === deviceId && ws.readyState === WebSocket.OPEN)?.[1].visible ?? false
  }

  // Asks an app to answer for the alerts it was just sent. A ping behind them does that with every
  // app there is: it reads its frames in turn and returns the ping's number when it gets there, and
  // a sleeping one does not. It may answer only the last of several, so that one stands for all before it.
  private asked = new WeakMap<WebSocket, Asked>()
  private ask(ws: WebSocket, ids: string[]) {
    const asked = this.asked.get(ws)
    if (!asked) return
    asked.open.push({ n: ++asked.last, ids })
    for (const id of ids) asked.told?.add(id)
    ws.ping(String(asked.last))
  }

  private answers(ws: WebSocket, connection: DeviceConnection) {
    const asked: Asked = { last: 0, open: [], told: new Set() }
    this.asked.set(ws, asked)
    ws.on('pong', (data) => {
      const n = /^\d{1,15}$/.test(String(data)) ? Number(String(data)) : 0
      const ids = asked.open.filter((a) => a.n <= n).flatMap((a) => a.ids)
      if (!ids.length) return
      asked.open = asked.open.filter((a) => a.n > n)
      this.hub.notifications.arrived(connection.deviceId)
      void this.hub.notifications.owed.given(connection.deviceId, ids).catch((error) => console.error('[owed]', error))
    })
  }

  // What the device missed while it was away.
  private tellOwed(ws: WebSocket, connection: DeviceConnection) {
    void this.hub.notifications.owed.back(connection, (payload, ids) => {
      if (ws.readyState !== WebSocket.OPEN) return
      // Sent as it came, while this was looked up.
      const told = this.asked.get(ws)?.told
      if (told && ids.every((id) => told.has(id))) return
      if (payload) {
        this.aside(ws, connection, 'NOTIFY', payload)
        this.hub.iconNumbers.showed(connection.deviceId, payload.channel_id)
      }
      this.ask(ws, ids)
    }).catch((error) => console.error('[owed]', error)).finally(() => { delete this.asked.get(ws)?.told })
  }

  /** For how long no hand has been on any open window, or nothing was recorded in one, in ms; below 0: it may still be so. */
  untouched(by: 'hand' | 'recorded' = 'hand'): number {
    let last = -Infinity
    for (const [ws, c] of this.sockets) if (ws.readyState === WebSocket.OPEN) last = Math.max(last, c[by] ?? last)
    return performance.now() - last
  }

  /** The open windows of people here. One that only looks as a guest is nobody's. */
  connections(): DeviceConnection[] {
    return [...this.sockets.values()].filter((c) => !c.view)
  }

  // Hub-made events (session state, machine health, settings).
  send(event: string, data: unknown, audience: Audience = {}) {
    this.hub.iconNumbers.heard(event, data, audience.userId)
    // Queue outcomes, previews and rebuilt waveforms bypass the twin. Count
    // them even with no sockets. Private replies and agent receipts change
    // only the author's page, and read acknowledgements change no history.
    if (audience.channelId) {
      if (event === 'MESSAGE_UPDATE') this.historyChanged(audience.channelId, audience.userId)
      else if (audience.userId && (event === 'MESSAGE_DELIVERY' || event === 'PRIVATE_REPLY' || event === 'PRIVATE_REPLY_DELETE')) this.historyChanged(audience.channelId, audience.userId)
    }
    if (this.sockets.size === 0) {
      if (event === 'PRIVATE_REPLY') this.traceMessage(data, 0, true)
      if (event === 'MESSAGE_UPDATE') this.traceUpdate(data, undefined, true, audience.channelId)
      return
    }
    // A message's change waits for what was told of the message before it.
    if (event === 'MESSAGE_UPDATE') this.queue = this.queue.then(() => this.deliver(event, data, audience)).catch((error) => console.error('[events]', error))
    else void this.deliver(event, data, audience).catch((error) => console.error('[events]', error))
  }

  // A message changed in a way that is no edit to the bots (its link preview, its voice note's
  // waveform, what became of a queued one): its readers in the app get it as it is stored.
  messageChanged(id: string) {
    return this.hub.twin.tellMessage(id, (message, guildId) => {
      // Where a message stands with its bot is for its author alone (inbox.ts).
      const { inbox: _inbox, ...row } = message as typeof message & { inbox?: unknown }
      this.send('MESSAGE_UPDATE', { ...row, guild_id: guildId }, { channelId: message.channel_id })
    })
  }

  // Hub-originated events can finish their visibility checks out of order. Socket
  // sequence numbers are assigned *after* those checks. Track only overlapping
  // sends, per thread and stream, so a slow reader cannot rewind a newer state.
  private streams = new Map<string, { issued: number; pending: number; written: Map<string, number> }>()
  private async deliver(event: string, data: unknown, audience: Audience) {
    let id = event === 'SESSION_STATE' ? (data as Data).id : event === 'THREAD_LIVE' ? audience.live : event === 'DM_CALL' ? (data as Data).channel_id : undefined
    if (event === 'THREAD_JOB') {
      // A deletion has no run id. Order both shapes by the card that a new run may reuse.
      const frame = data as { thread_id: string; id?: string; deleted?: boolean; job?: { id: string } }
      const job = frame.deleted ? frame.id : frame.job?.id
      if (!job || !audience.channelId || frame.thread_id !== audience.channelId) return
      id = `${frame.thread_id}:${job}`
    }
    if (!id) return this.deliverToReaders(event, data, audience)
    const key = `${event}:${id}`
    const stream = this.streams.get(key) ?? { issued: 0, pending: 0, written: new Map<string, number>() }
    this.streams.set(key, stream)
    const sequence = ++stream.issued
    stream.pending++
    try {
      await this.deliverToReaders(event, data, audience, line => {
        if ((stream.written.get(line) ?? 0) > sequence) return false
        stream.written.set(line, sequence)
        return true
      })
    } finally {
      if (!--stream.pending) this.streams.delete(key)
    }
  }

  private async deliverToReaders(event: string, data: unknown, audience: Audience, current?: (line: string) => boolean) {
    const message = event === 'SAVED_MESSAGE_CREATE' || event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE'
    if (event === 'MESSAGE_UPDATE') data = await this.hub.merged.told(asOfToday(data as Data))
    // A job belongs to the grant at issue, even for a reader reached after a slow first window.
    const jobGrant = event === 'THREAD_JOB' ? this.hub.access.generation : undefined
    const grants = message || jobGrant !== undefined ? new Map<string, number>() : undefined
    const decisions = new Map<string, unknown | null>()
    const to = event === 'MESSAGE_UPDATE' && tracing() ? new Map<string, number>() : undefined
    let sent = 0
    // Those of now, as in dispatch().
    for (const [socket, connection] of [...this.sockets]) {
      const userId = connection.userId
      if (audience.live && connection.live && !connection.live.has(audience.live)) continue
      if (audience.takes && !connection.takes.has(audience.takes)) continue
      if (audience.lacks && connection.takes.has(audience.lacks)) continue
      if (!decisions.has(userId)) {
        grants?.set(userId, jobGrant ?? this.hub.access.generation)
        decisions.set(userId, (await this.allowed(userId, audience)) && (!audience.channelId || (await this.hearsChange(userId, event, data as Data, audience.channelId))) ? await this.forReader(userId, event, audience.shape ? await audience.shape(userId) : data) : null)
      }
      if (audience.channelId && connection.channelId !== audience.channelId && (await this.hub.access.fixture(userId, audience.channelId))) continue
      let payload = decisions.get(userId)
      if (payload !== null && payload !== undefined) {
        // One global invalidation may have concerned a different channel.
        // Check this unsent window again. Two changes could be revoke and
        // regrant, so never carry an old payload across that boundary.
        if (grants && grants.get(userId) !== this.hub.access.generation) {
          const next = this.hub.access.generation
          if (next !== grants.get(userId)! + 1 || !audience.channelId || !await this.allowed(userId, audience) || !await this.hearsChange(userId, event, data as Data, audience.channelId)) continue
          if (connection.channelId !== audience.channelId && await this.hub.access.fixture(userId, audience.channelId)) continue
          payload = await this.forReader(userId, event, audience.shape ? await audience.shape(userId) : data)
          if (payload == null || next !== this.hub.access.generation) continue
        }
        if (audience.live && connection.live && !connection.live.has(audience.live)) continue
        if (current && !current(connection.line)) continue
        const frame = this.hub.relativize(JSON.stringify({ t: event, d: payload }))
        this.count(event, frame.length)
        this.write(socket, frame)
        sent++
        this.traceWritten(to, connection)
      }
    }
    // They read their lists again on these: what they may open is known to them.
    if (event === 'ACCESS_CHANGED' || event === 'CHANNEL_PERMISSIONS_UPDATE') for (const [userId, heard] of decisions) if (heard != null) await this.accessNews.told(userId)
    if (event === 'PRIVATE_REPLY') this.traceMessage(data, sent, true)
    if (event === 'MESSAGE_UPDATE') this.traceUpdate(data, to, true, audience.channelId)
  }

  // Who is typing where, for a window that starts to show a channel: a notice lasts ten seconds
  // (a message from the same person ends it), and a window is sent only its channels' notices.
  // `at` is read from the monotonic clock: the ten seconds are not cut by a wall clock set forward.
  private typers = new Map<string, Map<string, { at: number; data: Data }>>()
  private noteTyping(data: Data) {
    const user = (data as { user_id?: string }).user_id
    if (!data.channel_id || !user) return
    const now = performance.now()
    if (this.typers.size > 200) for (const [channel, users] of this.typers) if ([...users.values()].every((u) => now - u.at > TYPING_MS)) this.typers.delete(channel)
    const users = this.typers.get(data.channel_id) ?? new Map()
    this.typers.set(data.channel_id, users.set(user, { at: now, data }))
  }
  private async sendTyping(socket: WebSocket, connection: DeviceConnection, channel: string) {
    for (const [user, notice] of this.typers.get(channel) ?? []) {
      const { at, data } = notice
      if (performance.now() - at > TYPING_MS) continue
      const guildId = typeof data.guild_id === 'string' ? data.guild_id : undefined
      if (!(await this.visible(connection.userId, 'TYPING_START', data, guildId)) || !connection.typing?.has(channel) || socket.readyState !== socket.OPEN) return
      if (this.typers.get(channel)?.get(user) !== notice || performance.now() - at >= TYPING_MS) continue
      // With what is left of its ten seconds: the window shows it no longer than one that was there.
      this.write(socket, this.hub.relativize(JSON.stringify({ t: 'TYPING_START', d: { ...data, expires_in_ms: Math.round(TYPING_MS - (performance.now() - at)) } })))
    }
  }

  private async sendLive(socket: WebSocket, connection: DeviceConnection, thread: string) {
    if (!(await this.hub.access.can(connection.userId, thread, P.READ_MESSAGE_HISTORY)) || !connection.live?.has(thread) || socket.readyState !== socket.OPEN) return
    this.write(socket, this.hub.relativize(JSON.stringify({ t: 'THREAD_LIVE', d: this.hub.liveRuns.read(thread) })))
  }

  private traceMessage(data: unknown, recipients: number, privateReply: boolean, edited = false) {
    const m = data as { id?: string; channel_id?: string; edited_timestamp?: string; interaction_metadata?: { id?: string } }
    const id = m.interaction_metadata?.id
    if (id && /^\d{15,20}$/.test(id)) traceInteraction(edited || m.edited_timestamp ? 'edited' : 'published', id, { message: m.id, channel: m.channel_id, recipients, private: privateReply, elapsedMs: Math.max(0, Date.now() - Number(BigInt(id) >> 22n) - 1420070400000) })
  }

  // A message as this person may have it: without what it names that is not his to see (thread-marks.ts).
  private async forReader(userId: string, event: string, payload: unknown) {
    return event === 'MESSAGE_UPDATE' && payload ? asRead(this.hub, userId, payload) : payload
  }

  private async allowed(userId: string, audience: Audience) {
    const access = this.hub.access
    if (audience.hubOwner && !access.isHubOwner(userId)) return false
    if (audience.userId && audience.userId !== userId) return false
    if (audience.users && !audience.users.has(userId)) return false
    if (audience.guildId && !(await access.guild(userId, audience.guildId))) return false
    if (audience.channelId && !(await access.can(userId, audience.channelId, audience.history ? P.READ_MESSAGE_HISTORY : 0n))) return false
    return true
  }

  // A single deletion can leave the thread pointing at a missing reply.
  // Repair only that pointer, and only if no later reply has replaced it. Several deleted at once have it repaired
  // with them: a page that is open still points at one of those, so it is told the same.
  private async previousReply(channelId: string, deleted: string) {
    const db = this.hub.twin.prisma
    const thread = await db.channel.findUnique({ where: { id: channelId }, select: { type: true, lastMessageId: true } })
    const repaired = thread && (!thread.lastMessageId || compareSnowflakes(thread.lastMessageId, deleted) < 0)
    if (!thread || (!repaired && (!THREAD_TYPES.has(thread.type) || thread.lastMessageId !== deleted))) return
    // A thread can have one hidden Workspace carrier above its last real reply.
    const rows = await db.message.findMany({ where: { channelId }, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], take: 2, select: { id: true, authorId: true, content: true, attachments: true, components: true, flags: true, extra: true } })
    const carriers = this.hub.boards.carriers(rows.map(row => row.id))
    const last = rows.find(row => !carriers.has(row.id))
    const id = last?.id ?? null
    const saved = repaired ? { count: 1 } : await db.channel.updateMany({ where: { id: channelId, lastMessageId: deleted }, data: { lastMessageId: id } })
    if (saved.count) return { last_message_id: id, last_author_id: last?.authorId, last_message: last ? messagePreview(last) : null }
  }

  private async channelWrites(group: ChannelWrites) {
    this.hub.access.invalidate()
    const titles = [...group.values()].flatMap(({ event, data }) =>
      event.startsWith('THREAD_') && data.id && data.name ? [{ thread: data.id, name: data.name }] : [])
    // Title history is independent of a committed channel change. On a storage
    // error leave the title unsaved for the next import and still deliver the row.
    if (titles.length) await this.hub.threadNames.seen(titles).catch(error => console.error('[thread titles]', error))
    for (const { event, data } of group.values()) {
      await this.dispatch(event, data).catch(error => console.error('[events]', error))
    }
  }

  private async dispatch(event: string, data: Data) {
    if (MEMBERSHIP.has(event)) await this.hub.access.threadMembersChanged(data.id)
    else if (ACCESS.has(event)) this.hub.access.invalidate()
    if (event === 'THREAD_MEMBERS_UPDATE' && data.id) {
      const id = data.id
      for (const added of data.added_members ?? []) if (added.user_id) await this.hub.api.threadRejoined(added.user_id, { id, guildId: data.guild_id })
      // Never relay the gateway's member IDs, counts or join/leave direction.
      // Everyone connected who may read the thread reads its roster (client-api.ts), so needs a refresh.
      if (this.sockets.size) {
        const users = new Set([...this.sockets.values()].map(c => c.userId))
        this.send('THREAD_ROSTER_CHANGED', { id }, { channelId: id, users, shape: async userId => {
          const view = await this.hub.access.view(userId)
          if (!((view.listed.get(id) ?? 0n) & P.READ_MESSAGE_HISTORY)) return null
          return this.hub.access.isCurrent(view) ? { id } : null
        } })
      }
      return
    }
    if (event === 'MESSAGE_DELETE' && data.channel_id && data.id) await this.hub.boards.removed(data.channel_id, data.id)
    const previous = event === 'MESSAGE_DELETE' && data.channel_id && data.id
      ? await this.previousReply(data.channel_id, data.id).catch(error => { console.error('[thread reply]', error) }) : undefined
    if (REMOVALS.has(event) && data.id) await this.hub.chatRemoved(data.id)
    if (event === 'MESSAGE_DELETE' && data.channel_id && data.id) await this.hub.jobs.removed(data.channel_id, data.id)
    // Not waited for: what is asked in a thread goes one after the other, and an ask that is being posted waits for this.
    if (event === 'MESSAGE_DELETE' && data.id) void this.hub.secretAsks.deleted([data.id]).catch((error) => console.error('[secret ask]', error))
    if (event === 'MESSAGE_DELETE' && data.id) await this.hub.api.gone({ messageIds: [data.id] })
    if (data.channel_id && (event === 'MESSAGE_UPDATE' ? namesSource(data) || !data.author?.bot : event === 'MESSAGE_DELETE' || event === 'MESSAGE_DELETE_BULK')) this.hub.merged.forget(data.channel_id)
    if (REMOVALS.has(event) && data.id) await this.hub.api.gone({ channelId: data.id })
    if (event === 'THREAD_CREATE' || event === 'CHANNEL_CREATE') this.hub.shares.grew(data)
    if (event === 'GUILD_MEMBER_REMOVE' && data.guild_id && data.user?.id) await this.hub.store.dropGuildSettings(data.user.id, data.guild_id)
    if (event === 'THREAD_CREATE' && data.id) await this.hub.api.begunAway(data.id).catch((error) => console.error('[hub] a thread begun while he is away:', error))
    if (event === 'TYPING_START') this.noteTyping(data)
    if (event === 'MESSAGE_CREATE' && data.id && data.channel_id && data.author && !data.author.bot) await this.hub.api.readOwn(data.author.id, data.channel_id, data.id).catch((error) => console.error('[hub] own message not marked read:', error))
    if (event === 'MESSAGE_CREATE' && data.channel_id) this.typers.get(data.channel_id)?.delete(data.author?.id ?? '')
    if (!CLIENT_EVENTS.has(event) || this.sockets.size === 0) {
      if (event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE') this.traceMessage(data, 0, false, event === 'MESSAGE_UPDATE')
      if (event === 'MESSAGE_UPDATE') this.traceUpdate(data, undefined, false)
      if (REMOVALS.has(event)) this.hub.access.invalidate()
      return
    }
    const guildId = typeof data?.guild_id === 'string' ? data.guild_id : undefined
    if (guildId && !this.hub.guildIds.has(guildId)) return
    if (event === 'GUILD_APPLICATION_COMMANDS_UPDATE') {
      // Only the hub's own application's commands are offered (client-api.ts state).
      if (!guildId || (data as { application_id?: string }).application_id !== this.hub.options.config.botUserId) return
      data = { guild_id: guildId, commands: await this.hub.twin.getRegisteredCommands({ guildId }) } as Data
    }
    // How many of it there are now: an app can say that of a page of messages that was on its way, where "one more" could count twice.
    if (event === 'MESSAGE_REACTION_ADD' || event === 'MESSAGE_REACTION_REMOVE') {
      const { message_id: messageId, emoji } = data as { message_id?: string; emoji?: { name?: string } }
      if (messageId && emoji?.name) data = { ...data, count: await this.hub.twin.prisma.reaction.count({ where: { messageId, emoji: emoji.name } }) } as Data
    }
    if (event === 'MESSAGE_UPDATE' && data.id && this.hub.boards.carriers([data.id]).has(data.id)) data = { ...data, board_carrier: true }
    if (event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE') data = await this.hub.merged.told(asOfToday(data))
    if ((event === 'THREAD_CREATE' || event === 'THREAD_UPDATE') && data.id) data = (await this.hub.boards.withoutCarriers([{ ...data, id: data.id, ...this.hub.threadNames.fields(data.id, Boolean(data.thread_metadata?.archived)) }]))[0]!
    // A DM's deletion says what its list line shows now; only its two sides hear it.
    if ((event === 'MESSAGE_DELETE' || event === 'MESSAGE_DELETE_BULK') && data.channel_id && this.hub.dms.get(data.channel_id)) data = { ...data, last_message: await this.hub.dms.lastMessage(data.channel_id) }
    const payload = this.hub.relativize(JSON.stringify({ t: event, d: data }))
    // Viewing the channel alone does not grant access to its earlier messages.
    const historyPayload = previous && this.hub.relativize(JSON.stringify({ t: event, d: { ...data, ...previous } }))
    // The shared payload never carries a receipt. Look it up only for an
    // authorised author and reuse that version across their devices.
    let authorPayload: string | undefined
    const users = new Map<string, boolean>()
    // A test fixture's events (fixtures.ts) reach only a window that has it open: no unread mark,
    // count or new row anywhere else, and a rig in it still sees its messages come.
    const where = REMOVALS.has(event) ? undefined : (event.startsWith('CHANNEL_') && event !== 'CHANNEL_PINS_UPDATE') || event.startsWith('THREAD_') ? data.id : data.channel_id
    const fixtureFor = new Map<string, boolean>()
    // Visibility, fixture and receipt lookups may span a revocation, even
    // when the same reader is later allowed back into the channel.
    const message = event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE'
    const mark = event.startsWith('MESSAGE_') && marked({ ...data, ...previous } as Parameters<typeof marked>[0])
    const grants = message ? new Map<string, number>() : undefined
    // A live channel is usable before the next full state read. Its effective
    // permissions belong to the reader, never to the raw gateway payload.
    const channelChange = CHANNEL_WRITES.has(event)
    const to = event === 'MESSAGE_UPDATE' && tracing() ? new Map<string, number>() : undefined
    let sent = 0
    // Those of now: a page's own line takes the place of the one held for it while this waits, and `write` finds it (HeldLine.to).
    for (const [socket, connection] of [...this.sockets]) {
      if (event === 'TYPING_START' && connection.typing && !connection.typing.has(data.channel_id ?? '')) continue
      if (channelChange && data.id) {
        const view = await this.hub.access.view(connection.userId)
        const grant = view.channels.get(data.id)
        if (!grant || !(grant & P.VIEW_CHANNEL) || !this.hub.access.isCurrent(view)) continue
        if (connection.channelId !== data.id && !view.listed.has(data.id)) continue
        const frame = this.hub.relativize(JSON.stringify({ t: event, d: { ...data, permissions: String(grant) } }))
        this.count(event, frame.length)
        this.write(socket, frame)
        if (event === 'CHANNEL_CREATE' || event === 'THREAD_CREATE') this.accessNews.made(connection.userId, data.id)
        sent++
        continue
      }
      if (!users.has(connection.userId)) {
        grants?.set(connection.userId, this.hub.access.generation)
        users.set(connection.userId, await this.visible(connection.userId, event, data, guildId))
      }
      if (where && users.get(connection.userId) && connection.channelId !== where) {
        if (!fixtureFor.has(connection.userId)) fixtureFor.set(connection.userId, await this.hub.access.fixture(connection.userId, where))
        if (fixtureFor.get(connection.userId)) continue
      }
      if (users.get(connection.userId)) {
        let outgoing = payload
        if (historyPayload && data.channel_id && await this.hub.access.can(connection.userId, data.channel_id, P.READ_MESSAGE_HISTORY)) outgoing = historyPayload
        if (event === 'MESSAGE_CREATE' && data.id && connection.userId === data.author?.id) {
          if (authorPayload === undefined) {
            const receipt = (await this.hub.inbox.forAuthor(connection.userId, [{ id: data.id, author: data.author }])).get(data.id)
            authorPayload = receipt ? this.hub.relativize(JSON.stringify({ t: event, d: { ...data, ...receipt } })) : payload
          }
          outgoing = authorPayload
        }
        if (grants && grants.get(connection.userId) !== this.hub.access.generation) {
          const next = this.hub.access.generation
          if (next !== grants.get(connection.userId)! + 1 || !where || !await this.visible(connection.userId, event, data, guildId)) continue
          if (connection.channelId !== where && await this.hub.access.fixture(connection.userId, where)) continue
          if (next !== this.hub.access.generation) continue
        }
        if (mark && !this.hub.access.isHubOwner(connection.userId)) outgoing = this.hub.relativize(JSON.stringify({ t: event, d: await asRead(this.hub, connection.userId, (JSON.parse(outgoing) as { d: Data }).d as Parameters<typeof marked>[0]) }))
        this.count(event, outgoing.length)
        this.write(socket, outgoing)
        sent++
        this.traceWritten(to, connection)
      }
    }
    if (event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE') this.traceMessage(data, sent, false, event === 'MESSAGE_UPDATE')
    if (event === 'MESSAGE_UPDATE') this.traceUpdate(data, to, false)
    if (REMOVALS.has(event)) this.hub.access.invalidate()
    if (ACCESS.has(event) && guildId) this.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
  }

  private async visible(userId: string, event: string, data: Data, guildId: string | undefined) {
    const access = this.hub.access
    if (REMOVALS.has(event)) {
      const had = (id = '') => access.cachedCan(userId, id) || this.accessNews.shows(userId, id)
      return had(data.id) || (event === 'THREAD_DELETE' && (data.type !== ChannelType.PrivateThread || access.isHubOwner(userId)) && had(data.parent_id))
    }
    if (event.startsWith('CHANNEL_') && event !== 'CHANNEL_PINS_UPDATE') return access.can(userId, data.id ?? '', 0n)
    if (event.startsWith('THREAD_')) return access.can(userId, data.id ?? '', 0n)
    if (event.startsWith('GUILD_')) {
      if (event === 'GUILD_MEMBER_REMOVE' && data.user?.id === userId) return true
      return Boolean(guildId && (await access.guild(userId, guildId)))
    }
    // Voice: who is where, if they can see that channel; a leave (no channel) to the guild's people.
    // A talk room (voice.ts) is seen by its person only.
    if (event === 'VOICE_STATE_UPDATE') {
      if (typeof data.channel_id !== 'string') return Boolean(guildId && (await access.guild(userId, guildId)))
      const owner = this.hub.voice.talkOwner(data.channel_id)
      return owner === undefined ? access.can(userId, data.channel_id, 0n) : owner === userId
    }
    if (this.hub.guests.is(userId)) return this.hub.guests.hears(userId, data)
    const channelId = data.channel_id
    return typeof channelId === 'string' && (await access.can(userId, channelId, 0n)) && this.hearsChange(userId, event, data, channelId)
  }

  // A change comes with the whole message, and a pin, a link's preview or a thread started from it changes an old one.
  // Someone who may not read what was said before hears of those that came while he was here: he has them already.
  private async hearsChange(userId: string, event: string, data: Data, channelId: string) {
    if (event !== 'MESSAGE_UPDATE' || this.hub.guests.is(userId) || (await this.hub.access.can(userId, channelId, P.READ_MESSAGE_HISTORY))) return true
    const here = Math.min(...[...this.sockets.values()].filter((c) => c.userId === userId).map((c) => c.since))
    return snowflakeTime(data.id ?? '0') >= here
  }

  async upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
    try {
      await this.hub.checkHuman(req)
      this.hub.auth.checkCsrf(req)
      const device = await this.hub.auth.anyone(req)
      if (!device) throw new HttpError(401, 'Not signed in')
      const userId = this.hub.userOf(device)
      this.hub.checkIdentity(req, this.hub.holderOf(device))
      if (this.hub.guests.is(userId) && !this.hub.guests.on) throw new HttpError(403, 'Forbidden')
      const view = new URL(req.url ?? '/', 'http://x').searchParams.has('view')
      this.wss.handleUpgrade(req, socket, head, (ws) => (view ? this.asView(ws, req) : this.opened(ws, req, device)))
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      socket.end(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : 'Forbidden'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    }
  }

  // A window that says it is a view hears nothing until its first message names the pass, and is never his own instead.
  private asView(ws: WebSocket, req: http.IncomingMessage) {
    const over = () => ws.close(4003, 'This view is over')
    const late = setTimeout(over, VIEW_HELLO_MS)
    ws.on('error', () => ws.terminate())
    ws.once('close', () => clearTimeout(late))
    ws.once('message', async (raw) => {
      clearTimeout(late)
      try {
        // Asked again: he may have signed out since the window opened.
        const device = await this.hub.auth.anyone(req)
        if (ws.readyState !== WebSocket.OPEN) return
        const { op, d } = JSON.parse(String(raw)) as { op?: unknown; d?: { pass?: unknown } }
        const pass = op === 'view' ? d?.pass : undefined
        this.opened(ws, req, this.hub.views.as(pass, device), String(pass))
      } catch {
        over()
      }
    })
  }

  private peer(req: http.IncomingMessage, device: DeviceRow, userId: string, pass?: string): Peer {
    return { sequence: 0, since: snowflakeTime(generateSnowflake()), line: randomUUID(), deviceId: device.id, userId, name: device.name, kind: device.kind, channelId: null, visible: true, front: true, live: null, typing: null, takes: new Set(), session: this.hub.auth.session(req) ?? undefined, ...(pass !== undefined && { view: { pass, deviceId: device.viewedBy!.deviceId } }) }
  }

  /** His page asks for the state, and its line of this name is on its way: from here on what it would hear is kept for it
   *  (held-line.ts). The line of an app is the shell's, and mostly open long before its page: that one is told which it is. */
  begins(req: http.IncomingMessage, device: DeviceRow, name: string) {
    if (device.viewedBy) return
    let kept = false
    for (const [socket, peer] of this.sockets) if (peer.deviceId === device.id) {
      if (isHeld(socket)) {
        if (socket.name === name) kept = true
        // That of a page before it is nobody's.
        else socket.terminate()
      }
      // Asked a second time, with its line open since the first.
      else if (peer.line === name) kept = true
      // Its page joined it with no greeting of ours: this tells it which line that is, and from which number on it hears. It
      // may also be dead with the app of before, and a new one on its way.
      else if (name === APP_LINE) this.write(socket, JSON.stringify({ t: 'LINE', d: { line: peer.line } }))
    }
    if (kept) return
    const socket = new HeldLine(name) as HeldLine & WebSocket, userId = this.hub.userOf(device)
    this.knows(userId)
    socket.once('close', () => {
      if (this.sockets.delete(socket)) this.hub.presence.changed()
    })
    this.sockets.set(socket, { ...this.peer(req, device, userId), visible: false, front: false, ...(name !== APP_LINE && { line: name }) })
  }
  private heldFor(device: DeviceRow, name: string | undefined) {
    for (const [socket, peer] of this.sockets) if (isHeld(socket) && peer.deviceId === device.id && peer.userId === this.hub.userOf(device) && socket.name === (name ?? APP_LINE)) return { socket, peer }
    return undefined
  }
  // A line of his begins: what he may open now is what his windows know from here on.
  private knows(userId: string) {
    const only = ![...this.sockets.values()].some((other) => other.userId === userId)
    void this.accessNews.connected(userId, only).catch((error) => console.error('[access news]', error))
  }
  /** His lines as they are now, with the number of the last frame written to each: a state read from here on leaves out nothing that they do not say. */
  lines(userId: string) {
    return [...this.sockets.values()].filter((c) => c.userId === userId && !c.view).map(({ deviceId, line, sequence }) => ({ deviceId, line, sequence }))
  }

  private opened(ws: WebSocket, req: http.IncomingMessage, device: DeviceRow, pass?: string) {
    const userId = this.hub.userOf(device)
    const guest = this.hub.guests.is(userId)
    const held = pass === undefined ? this.heldFor(device, req.headers['sec-websocket-protocol']) : undefined
    const connection: Peer = { ...this.peer(req, device, userId, pass), ...(held && { sequence: held.peer.sequence, since: held.peer.since, line: held.peer.line }),
      // An app says at once whether it is in front, and iOS wakes one that nobody looks at: until it has said so, nobody does.
      ...(device.kind === 'app' && { visible: false, front: false }), ...(packs(req.headers['x-vocorum-packed']) && { packed: new PackedLine(ws) }) }
    if (held) this.sockets.delete(held.socket)
    else this.knows(userId)
    this.sockets.set(ws, connection)
    this.used.set(ws, ++this.uses)
    keepPulse(ws, () => {
      ws.ping()
      // A page in a browser is not shown that: it is told in words, if it listens for them.
      if (connection.takes.has('pulse')) this.aside(ws, connection, 'PULSE')
    })
    // Its alerts wait for its first focus message: which chat it shows decides what it is told.
    let back = connection.kind === 'app'
    if (back) this.answers(ws, connection)
    const opened = performance.now()
    // The recording this socket's time falls in: none when it was off at the open.
    const recorded = this.hub.telemetry.enabled ? this.hub.telemetry.generation : null
    this.traceSocket('open', connection)
    ws.on('error', () => ws.terminate())
    this.hub.presence.changed()
    ws.on('close', (code) => {
      this.sockets.delete(ws)
      this.writing.leave(connection)
      const whole = recorded !== null && this.hub.telemetry.enabled && this.hub.telemetry.generation === recorded
      this.traceSocket('close', connection, { code, ...(whole && { lasted: Math.round((performance.now() - opened) / 1000) }) })
      this.hub.presence.changed()
    })
    // {op: 'focus', d: {channel_id: string | null, visible: boolean, front?: boolean, away?: 'locked', hand?: number | null, recording?: true, live?: string[], typing?: string[], waits?: {id, beside, threads}, app?: {version, build?, platform?}}}
    ws.on('message', (raw) => {
      let message: { op?: unknown; d?: { channel_id?: unknown; visible?: unknown; front?: unknown; away?: unknown; hand?: unknown; recording?: unknown; live?: unknown; typing?: unknown; writing?: unknown; waits?: unknown; app?: unknown; takes?: unknown } }
      try {
        message = JSON.parse(String(raw))
      } catch {
        return
      }
      // A page that waits for an answer asks whether its line lives.
      if (message?.op === 'pulse') return this.aside(ws, connection, 'PULSE')
      // {op: 'alerts.hello' | 'alerts.shown' | 'alerts.address', d}: what an app says about its alerts.
      if (guest && message?.op === 'focus' && message.d) message.d = pickOut(message.d, GUEST_FOCUS)
      else if (guest) return
      if (typeof message?.op === 'string' && message.op.startsWith('alerts.') && connection.kind === 'app') return void this.hub.notifications.fromApp(connection, message.op, message.d).catch((error) => console.error('[owed]', error))
      if (message?.op !== 'focus' || !message.d) return
      // An app's page stands, on this line: no other is on its way.
      const other = this.heldFor(device, undefined)
      if (other) other.socket.terminate()
      this.used.set(ws, ++this.uses)
      this.noteApp(connection, message.d.app)
      if (Array.isArray(message.d.takes)) connection.takes = new Set(message.d.takes.filter((t): t is string => typeof t === 'string' && /^[a-z0-9-]{1,32}$/.test(t)).slice(0, 16))
      const channelId = message.d.channel_id
      const previous = connection.channelId
      connection.channelId = typeof channelId === 'string' && /^\d{1,20}$/.test(channelId) ? channelId : null
      // A locked computer: the window stands as it stood, and nobody sits before it.
      const away = message.d.away === 'locked'
      connection.visible = message.d.visible !== false && !away
      connection.front = message.d.front !== false && !away
      if (!guest) {
        const until = handUntil(message.d.hand, performance.now()), recording = message.d.recording === true
        connection.hand = connection.visible || recording ? until : -Infinity
        if (recording) connection.recorded = until
        if (connection.hand > performance.now() - 60_000 && this.hub.access.isHubOwner(connection.userId)) void this.hub.daysThere.note().catch((error) => console.error('[days there]', error))
      }
      if (connection.visible && connection.takes.has('confirm-here')) void this.hub.settings.elsewhere.showWaiting(connection.deviceId).catch((error) => console.error('[confirm]', error))
      if (Array.isArray(message.d.live)) {
        const before = connection.live
        connection.live = watched(message.d.live, connection.channelId)
        // The first focus after a reconnect can also be mid-run.
        for (const thread of connection.live) if (!before?.has(thread)) void this.sendLive(ws, connection, thread).catch(() => {})
      }
      if (Array.isArray(message.d.typing)) {
        const before = connection.typing
        connection.typing = watched(message.d.typing, connection.channelId)
        // A channel it starts to show: who is typing there now, told before it looked.
        for (const channel of connection.typing) if (!before?.has(channel)) void this.sendTyping(ws, connection, channel).catch(() => {})
      }
      if (!guest) this.writing.focus(connection, message.d.writing)
      if (!guest && connection.kind === 'app') void this.hub.iconNumbers.page(connection, message.d.waits).catch((error) => console.error('[icon number]', error))
      if (!guest && connection.channelId && previous !== connection.channelId) void this.hub.sessions.focused(connection.userId, connection.channelId).catch(() => {})
      this.hub.presence.changed()
      if (back) this.tellOwed(ws, connection)
      back = false
    })
    // An app's shell says what it is when it connects: `x-vocorum-app: 0.2.55; build 412; ios`,
    // or without a build, `0.2.55; windows`; and the UI it would serve its page, `...; ui 1a2b3c4d5e6f built-in`
    // or `...; ui 1a2b3c4d5e6f bundle 7`. Only a page's `loaded` report (ui-bundles.ts) says one drew.
    // A desktop app adds its Update automatically switch: `...; auto-update on` or `off`.
    const [version, ...rest] = String((!pass && req.headers['x-vocorum-app']) || '').split(';').map((part) => part.trim())
    const [, commit, source, seq] = rest.map((part) => /^ui\s+(\S+)\s+(built-in|bundle)(?:\s+(\d{1,9}))?$/i.exec(part)).find(Boolean) ?? []
    const ui = commit ? { commit: commit.toLowerCase(), source: source!.toLowerCase(), ...(seq && { seq: Number(seq) }) } : undefined
    const auto = rest.map((part) => /^auto-update\s+(on|off)$/i.exec(part)?.[1]?.toLowerCase()).find(Boolean)
    if (version) this.noteApp(connection, { version, build: rest.find((part) => /^build\s/i.test(part))?.replace(/^build\s+/i, ''), platform: rest.find((part) => part && !/^(build|ui|auto-update)\s/i.test(part)), ui, ...(auto && { autoUpdate: auto === 'on' }) })
    this.hello(ws, connection, connection.sequence)
    for (const frame of held?.socket.taken(ws) ?? []) (connection.packed ?? ws).send(frame)
    // What was taken from him while he was away is still on his device: he always reads his state again.
    if (guest) this.write(ws, JSON.stringify({ t: 'ACCESS_CHANGED', d: { guild_id: this.hub.options.config.guildId } }))
  }
}
