// How fast a voice agent talks to one listener: his own speed, kept per person on the hub (every device
// of his has the same), and a hold for faster while he presses. The agent's bot speeds up what it has
// not yet played; the hub only tells it, as VOICE_LISTENER_SPEED, sent to the bots with their own user
// in his room (only they act on it).
//
// On for talk rooms once the Talk bot has said that it can (POST /hub/talk/speed, each time it
// connects), and with VOCORUM_VOICE_SPEED=1 for every room with a bot that has its own user.
//
// Client to hub: {op:'speed', rate} (1 to 2, kept) and {op:'hold', on}. Hub to client: {op:'speed',
// rate, hold_rate, hold} once the pace can change, and after each change; {rate: null} when the last bot has left.
// Hub to bot: {guild_id, channel_id, user_id, rate, hold, hold_rate}, always the whole state, on a
// change, when a bot is in his room that was not yet told, every 2 s while held (a bot drops a hold
// 5 s after the last), after a bot identifies again, and hold:false when he leaves.

import type { WebSocket } from 'ws'
import type { Hub } from './hub.ts'

export const SPEED_EVENT = 'VOICE_LISTENER_SPEED'
// The voice's own pace, where everybody starts.
const MIN_RATE = 1
// Beyond this words get lost.
export const MAX_RATE = 2
// Holding is 1.5 times his own speed, up to the limit.
export const holdRate = (rate: number) => Math.min(Math.round(rate * 1.5 * 100) / 100, MAX_RATE)
const TICK_MS = 2_000
// A bot that joins again at once has not left: the button does not blink.
const GONE_MS = 5_000

export type SpeedListener = { ws: WebSocket; userId: string; guildId: string | null; channelId: string; talk: boolean }
type Told = { hold: boolean; sent: Map<string, string>; /** When a bot was last in his room; null: people alone. */ bot: number | null }

export class VoiceSpeed {
  readonly enabled: boolean
  private talkCan = false
  // What each person chose; null: never did.
  private rates = new Map<string, number | null>()
  private listeners = new Map<SpeedListener, Told>()
  private tick: NodeJS.Timeout | null = null
  private unobserve: (() => void) | null = null
  private ready: Promise<void> | null = null

  constructor(private readonly hub: Hub, enabled = process.env['VOCORUM_VOICE_SPEED'] === '1') {
    this.enabled = enabled
  }

  start() {
    this.tick = setInterval(() => this.syncAll(), TICK_MS)
    this.tick.unref()
    // A bot that identifies again (a restart, a resume that failed) has forgotten: tell it again.
    try {
      this.unobserve = this.hub.twin.observeGatewayConnections(() => {
        for (const told of this.listeners.values()) told.sent.clear()
        this.syncAll()
      })
    } catch {}
  }

  stop() {
    if (this.tick) clearInterval(this.tick)
    this.unobserve?.()
    this.listeners.clear()
  }

  private table() {
    this.ready ??= this.hub.store.db.execute('CREATE TABLE IF NOT EXISTS voice_speed (user_id TEXT PRIMARY KEY, rate REAL NOT NULL)').then(() => {})
    return this.ready
  }

  /** The Talk bot has connected and can change its pace. */
  offered() {
    this.talkCan = true
    for (const c of this.listeners.keys()) this.tellClient(c)
    this.syncAll()
  }

  /** Somebody in this room can change the pace. */
  private can(c: SpeedListener): boolean {
    return (c.talk && this.talkCan) || (this.listeners.get(c)?.bot ?? null) !== null
  }

  private async load(userId: string) {
    if (this.rates.has(userId)) return
    await this.table()
    const row = (await this.hub.store.db.execute({ sql: 'SELECT rate FROM voice_speed WHERE user_id = ?', args: [userId] })).rows[0]
    if (!this.rates.has(userId)) this.rates.set(userId, row ? clamp(Number(row['rate'])) : null)
  }

  async joined(c: SpeedListener) {
    // A call between two people has no agent in it.
    if (!c.guildId) return
    this.listeners.set(c, { hold: false, sent: new Map(), bot: null })
    await this.load(c.userId)
    if (!this.listeners.has(c)) return
    this.tellClient(c)
    this.sync(c)
  }

  left(c: SpeedListener) {
    const told = this.listeners.get(c)
    if (!told) return
    this.listeners.delete(c)
    // Whatever he held ends with him: every bot that was told hears hold:false.
    const state = this.state(c, false)
    for (const token of told.sent.keys()) this.hub.twin.sendToGatewayToken(token, SPEED_EVENT, state)
  }

  // His words on the voice socket; false when they are not about speed.
  message(c: SpeedListener, message: { op?: unknown; rate?: unknown; on?: unknown }): boolean {
    if (message.op !== 'speed' && message.op !== 'hold') return false
    const told = this.listeners.get(c)
    if (!told || !this.can(c)) return true
    if (message.op === 'hold') {
      const on = message.on === true
      if (on === told.hold) return true
      told.hold = on
      this.tellClient(c)
      this.sync(c, true)
      return true
    }
    if (typeof message.rate !== 'number' || !Number.isFinite(message.rate)) return true
    const rate = clamp(message.rate)
    if (rate === this.rates.get(c.userId)) return true
    this.rates.set(c.userId, rate)
    void this.table().then(() => this.hub.store.db.execute({ sql: 'INSERT INTO voice_speed (user_id, rate) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET rate = excluded.rate', args: [c.userId, rate] })).catch((error) => console.error('[voice]', error))
    // Every connection of his hears it (one per person today; a second device follows when it joins).
    for (const other of this.listeners.keys()) if (other.userId === c.userId) { this.tellClient(other); this.sync(other) }
    return true
  }

  private state(c: SpeedListener, hold: boolean) {
    const rate = this.rates.get(c.userId) ?? MIN_RATE
    return { guild_id: c.guildId, channel_id: c.channelId, user_id: c.userId, rate, hold, hold_rate: holdRate(rate) }
  }

  private tellClient(c: SpeedListener) {
    if (!this.can(c)) return
    const s = this.state(c, this.listeners.get(c)?.hold ?? false)
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify({ op: 'speed', rate: s.rate, hold_rate: s.hold_rate, hold: s.hold }))
  }

  // The bots with their own user in his room now, by their gateway token.
  private botsIn(c: SpeedListener): Set<string> {
    const tokens = new Set<string>()
    for (const s of this.hub.twin.voiceStates()) {
      if (s.channel_id !== c.channelId || s.user_id === c.userId) continue
      for (const token of this.hub.botTokensOf(s.user_id)) tokens.add(token)
    }
    return tokens
  }

  // Each bot in his room has his state as it is now; a held state is said again (`again`).
  private sync(c: SpeedListener, again = false) {
    const told = this.listeners.get(c)
    if (!told) return
    const bots = this.botsIn(c)
    if (this.enabled && bots.size) {
      const first = told.bot === null
      told.bot = performance.now()
      if (first) this.tellClient(c)
    } else if (told.bot !== null && performance.now() - told.bot >= GONE_MS) {
      told.bot = null
      if (!this.can(c)) {
        told.hold = false
        if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify({ op: 'speed', rate: null }))
      }
    }
    if (!this.can(c)) return
    const state = this.state(c, told.hold)
    const text = JSON.stringify(state)
    for (const token of [...told.sent.keys()]) if (!bots.has(token)) told.sent.delete(token)
    for (const token of bots) {
      if (!again && told.sent.get(token) === text) continue
      if (this.hub.twin.sendToGatewayToken(token, SPEED_EVENT, state) > 0) told.sent.set(token, text)
    }
  }

  private syncAll() {
    for (const [c, told] of this.listeners) this.sync(c, told.hold)
  }
}

function clamp(rate: number): number {
  if (!Number.isFinite(rate)) return MIN_RATE
  return Math.min(MAX_RATE, Math.max(MIN_RATE, Math.round(rate * 100) / 100))
}
