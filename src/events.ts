// WS /client/events: tees the twin's gateway dispatches for the hub's guilds to
// signed-in devices, each person only what they may see: channel events only
// for channels they can view, guild events only for guilds they are in.
// Interaction and voice events are never forwarded: they carry tokens meant
// for bots only.

import type http from 'node:http'
import { randomUUID } from 'node:crypto'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { closeGently } from 'discord-digital-twin/src'
import { HttpError } from './auth.ts'
import type { Hub } from './hub.ts'
import type { DeviceUi } from './store.ts'
import { traceInteraction } from './interaction-trace.ts'

const LOG_LARGE = process.env['VOCORUM_DEBUG'] === '1'
const LARGE_FRAME = 8 * 1024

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
])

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
const STRUCTURE = new Set(['CHANNEL_CREATE', 'CHANNEL_UPDATE', 'CHANNEL_DELETE', 'THREAD_CREATE', 'THREAD_UPDATE', 'THREAD_DELETE', 'GUILD_ROLE_CREATE', 'GUILD_ROLE_UPDATE', 'GUILD_ROLE_DELETE', 'GUILD_MEMBER_ADD', 'GUILD_MEMBER_UPDATE', 'GUILD_MEMBER_REMOVE', 'THREAD_MEMBERS_UPDATE', 'THREAD_MEMBER_UPDATE'])
// Gone after the event: who could see it is answered from before it.
const REMOVALS = new Set(['CHANNEL_DELETE', 'THREAD_DELETE'])
// Role and membership changes: devices refetch /client/state to pick up what they can now see.
const ACCESS = new Set(['GUILD_ROLE_CREATE', 'GUILD_ROLE_UPDATE', 'GUILD_ROLE_DELETE', 'GUILD_MEMBER_ADD', 'GUILD_MEMBER_UPDATE', 'GUILD_MEMBER_REMOVE'])

// One open app window: which device and person, the channel it shows, and
// whether it is in front. The client reports the last two with {op: 'focus'}.
// `live`: the threads whose live run the window shows (docs/live-runs.md); null for a window
// that has not said, which is sent every thread's.
// `typing`: the channels whose typing notices it shows, in the same way.
// `takes`: the smaller forms of events the window said it reads (its focus message's `takes`), e.g.
// 'services-delta'; a window that did not say gets the whole form, as older apps expect.
export type DeviceConnection = { deviceId: string; userId: string; name: string; kind: 'web' | 'app'; channelId: string | null; visible: boolean; live: Set<string> | null; typing: Set<string> | null; takes: Set<string>; session?: { token: string; kind: 'bearer' | 'cookie' } }

// Who a hub-made event is for. Absent fields do not restrict.
export type Audience = {
  userId?: string
  users?: Set<string>
  guildId?: string
  channelId?: string
  hubOwner?: boolean
  // Only windows that show this thread's live run (and those that have not said what they show).
  live?: string
  // Only windows that said they take this form; or only those that did not.
  takes?: string
  lacks?: string
  // Per recipient payload (privacy); null skips that recipient.
  shape?: (recipientUserId: string) => unknown | null | Promise<unknown | null>
}

type Data = { id?: string; added_members?: Array<{ user_id?: string }>; channel_id?: string; parent_id?: string; guild_id?: string; user?: { id?: string }; author?: { id: string }; attachments?: Array<{ filename?: string }>; board_carrier?: true; name?: string; thread_metadata?: { archived?: boolean } }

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
  }
  private wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  private sockets = new Map<WebSocket, DeviceConnection>()
  private unobserve: (() => void) | null = null
  private ping: NodeJS.Timeout | null = null
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly hub: Hub) {}

  // With VOCORUM_DEBUG=1: once a minute, the frames of 8 KB and more sent to devices, by event
  // (how many, and their largest). Large frames are what a device pays for; small ones are free.
  private largeFrames = new Map<string, { n: number; max: number }>()
  private largeTick = 0
  private large(event: string, length: number) {
    if (!LOG_LARGE || length < LARGE_FRAME) return
    const seen = this.largeFrames.get(event) ?? { n: 0, max: 0 }
    this.largeFrames.set(event, { n: seen.n + 1, max: Math.max(seen.max, length) })
  }
  private reportLarge() {
    if (this.largeFrames.size === 0) return
    console.log(`[events] frames of ${LARGE_FRAME / 1024} KB and more, last minute: ${[...this.largeFrames].sort((a, b) => b[1].n * b[1].max - a[1].n * a[1].max).map(([event, f]) => `${event} ${f.n} (largest ${Math.round(f.max / 1024)} KB)`).join(', ')}`)
    this.largeFrames.clear()
  }

  start() {
    this.unobserve = this.hub.twin.observeDispatches((event, data) => {
      const id = (data as Data | null)?.channel_id
      if (event.startsWith('MESSAGE_') && id) this.historyChanged(id)
      // In order, one at a time: a delete must be judged before the next change.
      this.queue = this.queue.then(() => this.dispatch(event, data as Data)).catch((error) => console.error('[events]', error))
    })
    this.ping = setInterval(() => {
      this.largeTick = (this.largeTick + 1) % 2
      if (this.largeTick === 0) this.reportLarge()
      for (const socket of this.sockets.keys()) socket.ping()
      void this.endExpired().catch((error) => console.error('[events]', error))
    }, 30_000)
    this.ping.unref()
  }

  // Before stop(): every device's socket is told that the hub is closing it and given graceMs to
  // answer. An app tells that from a fault, and comes back at its shortest retry delay.
  close(graceMs: number) {
    return closeGently([...this.sockets.keys()], graceMs, 'hub restarting')
  }

  stop() {
    this.unobserve?.()
    if (this.ping) clearInterval(this.ping)
    for (const socket of this.sockets.keys()) socket.terminate()
    this.sockets.clear()
    this.wss.close()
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
    const next = { version, build: field(a['build'], 32), platform: field(a['platform'], 32), ...(ui && { ui }) }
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
      if (!device || device.id !== connection.deviceId) socket.close(4001, 'Session ended')
    }
  }

  disconnectDevice(deviceId: string) {
    for (const [socket, connection] of this.sockets) if (connection.deviceId === deviceId) socket.close(4001, 'Device revoked')
  }

  // A notification for the person's connected apps, shown natively (apps have no Web Push).
  notifyApps(payload: unknown, only: { userId?: string; deviceId?: string }) {
    let sent = 0
    for (const [ws, c] of this.sockets) {
      if (c.kind !== 'app' || (only.userId && c.userId !== only.userId) || (only.deviceId && c.deviceId !== only.deviceId)) continue
      ws.send(JSON.stringify({ t: 'NOTIFY', d: payload }))
      sent++
    }
    return sent
  }

  connections(): DeviceConnection[] {
    return [...this.sockets.values()]
  }

  // Hub-made events (session state, machine health, settings).
  send(event: string, data: unknown, audience: Audience = {}) {
    // Queue outcomes, previews and rebuilt waveforms bypass the twin. Count
    // them even with no sockets. Private replies and agent receipts change
    // only the author's page, and read acknowledgements change no history.
    if (audience.channelId) {
      if (event === 'MESSAGE_UPDATE') this.historyChanged(audience.channelId, audience.userId)
      else if (audience.userId && (event === 'MESSAGE_DELIVERY' || event === 'PRIVATE_REPLY' || event === 'PRIVATE_REPLY_DELETE')) this.historyChanged(audience.channelId, audience.userId)
    }
    if (this.sockets.size === 0) {
      if (event === 'PRIVATE_REPLY') this.traceMessage(data, 0, true)
      return
    }
    void this.deliver(event, data, audience).catch((error) => console.error('[events]', error))
  }

  private async deliver(event: string, data: unknown, audience: Audience) {
    const decisions = new Map<string, unknown | null>()
    let sent = 0
    for (const [socket, connection] of this.sockets) {
      const userId = connection.userId
      if (audience.live && connection.live && !connection.live.has(audience.live)) continue
      if (audience.takes && !connection.takes.has(audience.takes)) continue
      if (audience.lacks && connection.takes.has(audience.lacks)) continue
      if (!decisions.has(userId)) decisions.set(userId, (await this.allowed(userId, audience)) ? (audience.shape ? await audience.shape(userId) : data) : null)
      if (audience.channelId && connection.channelId !== audience.channelId && (await this.hub.access.fixture(userId, audience.channelId))) continue
      const payload = decisions.get(userId)
      if (payload !== null && payload !== undefined) {
        const frame = this.hub.relativize(JSON.stringify({ t: event, d: payload }))
        this.large(event, frame.length)
        socket.send(frame)
        sent++
      }
    }
    if (event === 'PRIVATE_REPLY') this.traceMessage(data, sent, true)
  }

  // Who is typing where, for a window that starts to show a channel: a notice lasts ten seconds
  // (a message from the same person ends it), and a window is sent only its channels' notices.
  private typers = new Map<string, Map<string, { at: number; data: Data }>>()
  private noteTyping(data: Data) {
    const user = (data as { user_id?: string }).user_id
    if (!data.channel_id || !user) return
    const now = Date.now()
    if (this.typers.size > 200) for (const [channel, users] of this.typers) if ([...users.values()].every((u) => now - u.at > TYPING_MS)) this.typers.delete(channel)
    const users = this.typers.get(data.channel_id) ?? new Map()
    this.typers.set(data.channel_id, users.set(user, { at: now, data }))
  }
  private async sendTyping(socket: WebSocket, connection: DeviceConnection, channel: string) {
    for (const { at, data } of this.typers.get(channel)?.values() ?? []) {
      if (Date.now() - at > TYPING_MS) continue
      const guildId = typeof data.guild_id === 'string' ? data.guild_id : undefined
      if (!(await this.visible(connection.userId, 'TYPING_START', data, guildId)) || !connection.typing?.has(channel) || socket.readyState !== socket.OPEN) return
      // With what is left of its ten seconds: the window shows it no longer than one that was there.
      socket.send(this.hub.relativize(JSON.stringify({ t: 'TYPING_START', d: { ...data, expires_in_ms: TYPING_MS - (Date.now() - at) } })))
    }
  }

  private async sendLive(socket: WebSocket, connection: DeviceConnection, thread: string) {
    if (!(await this.hub.access.can(connection.userId, thread, 0n)) || !connection.live?.has(thread) || socket.readyState !== socket.OPEN) return
    socket.send(this.hub.relativize(JSON.stringify({ t: 'THREAD_LIVE', d: this.hub.liveRuns.read(thread) })))
  }

  private traceMessage(data: unknown, recipients: number, privateReply: boolean, edited = false) {
    const m = data as { id?: string; channel_id?: string; edited_timestamp?: string; interaction_metadata?: { id?: string } }
    const id = m.interaction_metadata?.id
    if (id && /^\d{15,20}$/.test(id)) traceInteraction(edited || m.edited_timestamp ? 'edited' : 'published', id, { message: m.id, channel: m.channel_id, recipients, private: privateReply, elapsedMs: Math.max(0, Date.now() - Number(BigInt(id) >> 22n) - 1420070400000) })
  }

  private async allowed(userId: string, audience: Audience) {
    const access = this.hub.access
    if (audience.hubOwner && !access.isHubOwner(userId)) return false
    if (audience.userId && audience.userId !== userId) return false
    if (audience.users && !audience.users.has(userId)) return false
    if (audience.guildId && !(await access.guild(userId, audience.guildId))) return false
    if (audience.channelId && !(await access.can(userId, audience.channelId, 0n))) return false
    return true
  }

  private async dispatch(event: string, data: Data) {
    if (STRUCTURE.has(event) && !REMOVALS.has(event)) this.hub.access.invalidate()
    if (event === 'THREAD_MEMBERS_UPDATE' && data.id) for (const added of data.added_members ?? []) if (added.user_id) await this.hub.api.threadRejoined(added.user_id, { id: data.id, guildId: data.guild_id })
    if (event === 'MESSAGE_DELETE' && data.channel_id && data.id) await this.hub.boards.removed(data.channel_id, data.id)
    if (event === 'THREAD_DELETE' && data.id) await this.hub.boards.removed(data.id)
    if (event === 'THREAD_DELETE' && data.id) await this.hub.threadNames.removed(data.id)
    if (event === 'THREAD_DELETE' && data.id) await this.hub.workspace.removed(data.id)
    if (event === 'THREAD_DELETE' && data.id) await this.hub.jobs.removed(data.id)
    if (event === 'MESSAGE_DELETE' && data.channel_id && data.id) await this.hub.jobs.removed(data.channel_id, data.id)
    if ((event === 'THREAD_CREATE' || event === 'THREAD_UPDATE') && data.id) await this.hub.threadNames.seen(data.id, data.name)
    if (event === 'MESSAGE_DELETE' && data.id) await this.hub.api.gone({ messageIds: [data.id] })
    if (REMOVALS.has(event) && data.id) await this.hub.api.gone({ channelId: data.id })
    if (event === 'GUILD_MEMBER_REMOVE' && data.guild_id && data.user?.id) await this.hub.store.dropGuildSettings(data.user.id, data.guild_id)
    if (event === 'TYPING_START') this.noteTyping(data)
    if (event === 'MESSAGE_CREATE' && data.channel_id) this.typers.get(data.channel_id)?.delete(data.author?.id ?? '')
    if (!CLIENT_EVENTS.has(event) || this.sockets.size === 0) {
      if (event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE') this.traceMessage(data, 0, false, event === 'MESSAGE_UPDATE')
      if (REMOVALS.has(event)) this.hub.access.invalidate()
      return
    }
    const guildId = typeof data?.guild_id === 'string' ? data.guild_id : undefined
    if (guildId && !this.hub.guildIds.has(guildId)) return
    if ((event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE') && await this.hub.boards.isCarrier(data)) data = { ...data, board_carrier: true }
    if ((event === 'THREAD_CREATE' || event === 'THREAD_UPDATE') && data.id) data = { ...data, ...this.hub.threadNames.fields(data.id, Boolean(data.thread_metadata?.archived)) }
    const payload = this.hub.relativize(JSON.stringify({ t: event, d: data }))
    // The shared payload never carries a receipt. Look it up only for an
    // authorised author and reuse that version across their devices.
    let authorPayload: string | undefined
    const users = new Map<string, boolean>()
    // A test fixture's events (fixtures.ts) reach only a window that has it open: no unread mark,
    // count or new row anywhere else, and a rig in it still sees its messages come.
    const where = REMOVALS.has(event) ? undefined : (event.startsWith('CHANNEL_') && event !== 'CHANNEL_PINS_UPDATE') || event.startsWith('THREAD_') ? data.id : data.channel_id
    const fixtureFor = new Map<string, boolean>()
    let sent = 0
    for (const [socket, connection] of this.sockets) {
      if (event === 'TYPING_START' && connection.typing && !connection.typing.has(data.channel_id ?? '')) continue
      if (!users.has(connection.userId)) users.set(connection.userId, await this.visible(connection.userId, event, data, guildId))
      if (where && users.get(connection.userId) && connection.channelId !== where) {
        if (!fixtureFor.has(connection.userId)) fixtureFor.set(connection.userId, await this.hub.access.fixture(connection.userId, where))
        if (fixtureFor.get(connection.userId)) continue
      }
      if (users.get(connection.userId)) {
        let outgoing = payload
        if (event === 'MESSAGE_CREATE' && data.id && connection.userId === data.author?.id) {
          if (authorPayload === undefined) {
            const receipt = (await this.hub.inbox.forAuthor(connection.userId, [{ id: data.id, author: data.author }])).get(data.id)
            authorPayload = receipt ? this.hub.relativize(JSON.stringify({ t: event, d: { ...data, ...receipt } })) : payload
          }
          outgoing = authorPayload
        }
        this.large(event, outgoing.length)
        socket.send(outgoing)
        sent++
      }
    }
    if (event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE') this.traceMessage(data, sent, false, event === 'MESSAGE_UPDATE')
    if (REMOVALS.has(event)) this.hub.access.invalidate()
    if (ACCESS.has(event) && guildId) this.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
  }

  private async visible(userId: string, event: string, data: Data, guildId: string | undefined) {
    const access = this.hub.access
    if (REMOVALS.has(event)) return access.cachedCan(userId, data.id ?? '') || (event === 'THREAD_DELETE' && access.cachedCan(userId, data.parent_id ?? ''))
    if (event.startsWith('CHANNEL_') && event !== 'CHANNEL_PINS_UPDATE') return access.can(userId, data.id ?? '', 0n)
    if (event.startsWith('THREAD_')) return access.can(userId, data.id ?? '', 0n)
    if (event.startsWith('GUILD_')) {
      if (event === 'GUILD_MEMBER_REMOVE' && data.user?.id === userId) return true
      return Boolean(guildId && (await access.guild(userId, guildId)))
    }
    // Voice: who is where, if they can see that channel; a leave (no channel) to the guild's people.
    if (event === 'VOICE_STATE_UPDATE') return typeof data.channel_id === 'string' ? access.can(userId, data.channel_id, 0n) : Boolean(guildId && (await access.guild(userId, guildId)))
    const channelId = data.channel_id
    return typeof channelId === 'string' && access.can(userId, channelId, 0n)
  }

  async upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
    try {
      await this.hub.checkHuman(req)
      this.hub.auth.checkCsrf(req)
      const device = await this.hub.auth.requireDevice(req)
      const userId = this.hub.userOf(device)
      this.hub.checkIdentity(req, userId)
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        const connection: DeviceConnection = { deviceId: device.id, userId, name: device.name, kind: device.kind, channelId: null, visible: true, live: null, typing: null, takes: new Set(), session: this.hub.auth.session(req) ?? undefined }
        this.sockets.set(ws, connection)
        ws.on('error', () => ws.terminate())
        this.hub.presence.changed()
        ws.on('close', () => {
          this.sockets.delete(ws)
          this.hub.presence.changed()
        })
        // {op: 'focus', d: {channel_id: string | null, visible: boolean, live?: string[], typing?: string[], app?: {version, build?, platform?}}}
        ws.on('message', (raw) => {
          let message: { op?: unknown; d?: { channel_id?: unknown; visible?: unknown; live?: unknown; typing?: unknown; app?: unknown; takes?: unknown } }
          try {
            message = JSON.parse(String(raw))
          } catch {
            return
          }
          if (message?.op !== 'focus' || !message.d) return
          this.noteApp(connection, message.d.app)
          if (Array.isArray(message.d.takes)) connection.takes = new Set(message.d.takes.filter((t): t is string => typeof t === 'string' && /^[a-z0-9-]{1,32}$/.test(t)).slice(0, 16))
          const channelId = message.d.channel_id
          const previous = connection.channelId
          connection.channelId = typeof channelId === 'string' && /^\d{1,20}$/.test(channelId) ? channelId : null
          connection.visible = message.d.visible !== false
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
          if (connection.channelId && previous !== connection.channelId) void this.hub.sessions.focused(connection.userId, connection.channelId).catch(() => {})
          this.hub.presence.changed()
        })
        // An app's shell says what it is when it connects: `x-vocorum-app: 0.2.55; build 412; ios`,
        // or without a build, `0.2.55; windows`; and the UI it draws, `...; ui 1a2b3c4d5e6f built-in`
        // or `...; ui 1a2b3c4d5e6f bundle 7`.
        const [version, ...rest] = String(req.headers['x-vocorum-app'] ?? '').split(';').map((part) => part.trim())
        const [, commit, source, seq] = rest.map((part) => /^ui\s+(\S+)\s+(built-in|bundle)(?:\s+(\d{1,9}))?$/i.exec(part)).find(Boolean) ?? []
        const ui = commit ? { commit: commit.toLowerCase(), source: source!.toLowerCase(), ...(seq && { seq: Number(seq) }) } : undefined
        if (version) this.noteApp(connection, { version, build: rest.find((part) => /^build\s/i.test(part))?.replace(/^build\s+/i, ''), platform: rest.find((part) => part && !/^(build|ui)\s/i.test(part)), ui })
        ws.send(JSON.stringify({ t: 'HELLO', d: { deviceId: device.id, userId } }))
      })
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      socket.end(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : 'Forbidden'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    }
  }
}
