// Voice channels, as on Discord: a person joins a voice channel (type 2) by
// opening a WebSocket at /client/voice?channel=<id> and leaves by closing it.
// Audio is Opus, one 20 ms frame per message, relayed as it arrives to
// everyone else in the channel: other people's sockets and bots connected to
// the twin's voice server (whose frames come back the same way). Nothing is
// recorded. Speaking indicators come from the audio itself.
//
// Client to hub: text {op:'state', self_mute, self_deaf}, {op:'keep', on} (he holds his sentence open: tellHold) and, in a
// talk, {op:'seen', ids} (hasRead); binary: one byte
// format (0: an Opus packet, 48 kHz mono 20 ms; 1: 20 ms of PCM s16le 48 kHz
// mono, which the hub encodes), then the payload.
// Hub to client: text {op:'speaking', user_id, speaking}, {op:'error',
// message}, {op:'open', text} (openWords; null: the last bot has left) and, in a talk, {op:'voice', user_id, voice} (talkVoice) and
// {op:'hears', hears} (talkHears); binary: one byte length of the speaker's user id, the id in
// ASCII, then one Opus packet.
//
// A direct message (/client/voice?channel=<dm>) is a room for its two people. It has no guild, and
// nothing of it reaches the twin, whose voice states go to guilds and bots: dm-calls.ts tells the
// two of it, rings and writes the line in the chat.
//
// A talk room (/client/voice?channel=<thread>&talk=1): a person talks to a thread's agent. It is
// his alone while he is in it: it needs only that he can read the thread, nobody else sees it or
// gets in, and the one bot let in is the Talk bot (the own bot user of the machine named "talk",
// which speaks the thread's replies and posts what he says). It closes, the bot with it, when he
// leaves.
//
// The line of a talk breaks (a lift, another network) and the talk does not: his room stays for LINE_BACK_MS, the bot in it
// with his open sentence and its answer. Each line has a name of the page's own (&line=), and his page comes back with
// &back=<the last one's>&heard=<how many frames of the voice came on it>. The hub answers {op:'here', got, speaking} with how many of his
// came on it, null where that is not known here, and tells the bot how much of its answer he missed (TALK_LINE). {op:'here'} on an
// open line is answered with how many came on this one, so that a page knows of a line that died without a word; {op:'again',
// heard}: what came after so many was too late to be played; {op:'lost'}: this one is given up for the next. Such a page also
// ends what he says with a frame of silence: where his sound stops without one it is on its way, and the bot is told the same as
// of a line that broke.
//
// How fast an agent talks (voice-speed.ts): {op:'speed', rate} and {op:'hold', on} on the same socket;
// the hub answers {op:'speed', rate, hold_rate, hold} and tells the agent's bot.

import type http from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { TALK_MACHINE } from './talk-post.ts'
import { readyNames } from './voice-names.ts'
import { keepPulse } from 'discord-digital-twin/src/pulse'
import { HttpError } from './auth.ts'
import { P } from './access.ts'
import type { Hub } from './hub.ts'
import { newOpus, type Opus } from './opus.ts'
import { VoiceSpeed } from './voice-speed.ts'
import { writeWhole } from './whole-file.ts'

const VOICE_CHANNEL = 2
const THREADS = new Set([10, 11, 12])
const OPUS_MAX = 1275
const PCM_FRAME = 960 * 2
const SPEAKING_HOLD_MS = 300
const FRAME_MS = 20
// A listener with this much audio already waiting in its socket gets no new frames until it
// drains: a stalled link loses what was said meanwhile instead of playing it late in one burst.
// Counted in time, not bytes, because frames differ in size (a byte bound was seconds of Opus).
const MAX_WAITING_AUDIO_MS = 500
// A room holds an update's restart (Hub.lastCall) while anyone in it hears another, person or bot. One in which nobody
// has for this long (he was left alone, all are silent, its end was lost) does no more: the update goes, and whoever is
// still there has his page join the room again by itself.
export const ALONE_MS = 2 * 3_600_000
// A forgotten talk can keep getting sound for ever. An update that has waited this long for calls goes at the next
// PAUSE_MS in which nobody heard another, and after twice as long in any case.
const WAITED_MS = 24 * 3_600_000
const PAUSE_MS = 5 * 60_000
/** So long a talk waits for its person after his line broke; his page tries for as long (web/src/voice-line.ts). */
export const LINE_BACK_MS = 5 * 60_000
/** His sound stopped in the middle of a word for so long: the line stands still. */
const STILL_MS = 600
/** Closed without a word: the line broke. A page that goes, or he, says so. */
const BROKE = 1006
const LINE = /^[\w-]{1,40}$/
// Not asked for so long: that update waits no more (it went in another way, or was called off).
const ASKED_MS = 3_600_000
// The Talk bot says every 5 s that it does not hear yet.
const HEARS_MS = 12_000

// A talk opens at once, and the Talk bot may still be on its way (its program has just started, or the hub has): what he
// says until then is kept here, in memory alone, and goes to it once it hears. After so long without it, or so much of
// it, he is told that it does not hear him, and nothing is kept any more.
const AWAY_MS = 60_000
const KEPT_FRAMES = 30_000 / FRAME_MS
// A pause of his sends no sound. So much of it is kept as silence, enough to hear that it was one.
const PAUSE_FRAMES = 1000 / FRAME_MS
const SILENCE = Buffer.from([0xf8, 0xff, 0xfe])
// Kept sound goes out so much faster than he spoke: all at once would be more than the line for sound takes.
const FASTER = 5
// It learns on another line whose sound this is: silence goes first, for so long, or his first word would lose its beginning.
const LEAD_FRAMES = 200 / FRAME_MS
// One of before it said that it hears is taken to hear so long after it is there.
const SAYS_MS = 3000

/** Until the Talk bot is there and hears him. */
type Away = { /** Null once nothing is kept any more. */ since: number | null; there: number | null; kept: Buffer[]; lastAt: number; flows: boolean; timer: NodeJS.Timeout }

/** `soon`: what he says is kept until then. `not`: it is lost. */
export type Hears = 'yes' | 'soon' | 'not'

type Connection = {
  ws: WebSocket
  userId: string
  // Empty: a guest.
  deviceId: string
  // Of a guest, whether he calls as he comes in.
  rings?: boolean
  // null: a call in a direct message.
  guildId: string | null
  channelId: string
  selfMute: boolean
  selfDeaf: boolean
  canSpeak: boolean
  talk: boolean
  // He holds his sentence open.
  holds: boolean
  // When he last heard another here, or somebody came or went, himself too (the monotonic clock).
  company: number
  encoder: Opus | null
  toldNoSpeak: boolean
  // Audio frames sent to this listener since its socket was last empty, and their bytes.
  sentFrames: number
  sentBytes: number
  dropping: { since: number; frames: number } | null
  // Of a talk, for one that comes back: its name, his frames that came, and the voice's that went to him.
  line: string
  got: number
  said: number
  // Its line broke, and until then he may come back.
  broke: NodeJS.Timeout | null
  // He is in the middle of a word; and it stands still in it.
  midWord: NodeJS.Timeout | null
  still: boolean
  // His page gave this one up, and comes back on another.
  lost: boolean
}

export type VoiceState = { guild_id: string; channel_id: string | null; user_id: string; self_mute: boolean; self_deaf: boolean }

/** A friend in another Vocorum, in the room of his direct message (connect-calls.ts). */
export type Guest = { state(mute: boolean, deaf: boolean): void; say(opus: Buffer): void; leave(): void }

export class VoiceRooms {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 })
  private connections = new Set<Connection>()
  private byUser = new Map<string, Connection>()
  private speaking = new Map<string, { channelId: string; timer: NodeJS.Timeout }>()
  private check: NodeJS.Timeout | null = null
  private unwatch: (() => void) | null = null
  private rechecking: Promise<void> | null = null
  private changedAgain = false
  // Open talk rooms: the thread, and the person whose room it is.
  private talkRooms = new Map<string, { userId: string; guildId: string; seen: Set<string>; readTo: bigint; deaf: { hears: Hears; until: number } | null; away: Away | null; /** Since when he was not heard. */ unheard: number | null; /** Of the lines he had in it, what came and went on each. */ lines: Map<string, Pick<Connection, 'got' | 'said'>>; /** Why nobody answers in it, as the Talk bot was told. */ nobody?: string | null }>()
  // Lines he left as he went on elsewhere, or began anew: one that comes back late from under a bridge opens nothing.
  private over = new Set<string>()
  // The Talk bot's user (hub.ts sets it from the bots), or none.
  talkBot: string | null = null
  readonly speed: VoiceSpeed

  constructor(private readonly hub: Hub) {
    this.speed = new VoiceSpeed(hub)
  }

  // The gateway connections of the Talk bot (the machine named "talk", as live-runs.ts answers it).
  private talkTokens(): ReadonlySet<string> {
    const tokens = new Set<string>()
    for (const [token, machine] of this.hub.botTokens) if (machine.toLowerCase() === TALK_MACHINE) tokens.add(token)
    return tokens
  }

  /** The person whose talk room this is, or undefined when it is not one. */
  talkOwner(channelId: string): string | undefined {
    return this.talkRooms.get(channelId)?.userId
  }

  /** The person in this thread's talk room now and the device he talks from (talk-post.ts). */
  talker(channelId: string): { userId: string; deviceId: string } | undefined {
    const room = this.talkRooms.get(channelId)
    const c = room && this.byUser.get(room.userId)
    return c && c.talk && c.channelId === channelId && this.connections.has(c) ? { userId: c.userId, deviceId: c.deviceId } : undefined
  }

  /** Whether he has read this message with his eyes while he talks: it stood on the screen he talks from as he touched
   *  it, or he read the thread on another device. That this one marks the open thread as read says nothing. */
  hasRead(channelId: string, messageId: string) {
    const room = this.talkRooms.get(channelId)
    return room !== undefined && (room.seen.has(messageId) || BigInt(messageId) <= room.readTo)
  }

  readOn(deviceId: string, userId: string, entries: Array<[channelId: string, messageId: string]>) {
    for (const [channelId, messageId] of entries) {
      const room = this.talkRooms.get(channelId)
      if (room?.userId !== userId || this.talker(channelId)?.deviceId === deviceId) continue
      if (BigInt(messageId) > room.readTo) room.readTo = BigInt(messageId)
    }
  }

  /** What the Talk bot's voice does as he speaks over it: `low` while it may be only an "mhm", `full` again, or `cut`,
   *  and then his device lets go of the sound that waits there. It comes after that sound, on the same socket. */
  talkVoice(channelId: string, voice: 'low' | 'full' | 'cut') {
    const room = this.talkRooms.get(channelId)
    const c = room && this.byUser.get(room.userId)
    if (this.talkBot && c?.talk && c.channelId === channelId) c.ws.send(JSON.stringify({ op: 'voice', user_id: this.talkBot, voice }))
  }

  /** Whether the Talk bot hears him yet. It says so again and again until it does: one that is gone is not on its way. */
  talkHears(channelId: string, hears: Hears) {
    const room = this.talkRooms.get(channelId)
    if (!room) return
    // Whatever it says, it is there, and keeps by itself what it does not hear yet.
    this.isThere(channelId)
    // Unless it went again as it said so.
    if (!room.away || room.away.flows) this.heard(channelId, hears)
  }

  private heard(channelId: string, hears: Hears) {
    const room = this.talkRooms.get(channelId)
    if (!room) return
    const before = room.deaf?.hears ?? 'yes'
    room.deaf = hears === 'yes' ? null : { hears, until: performance.now() + HEARS_MS }
    room.unheard = hears === 'yes' ? null : room.unheard ?? performance.now()
    if (hears !== before) this.tellHears(channelId)
    if (room.deaf) setTimeout(() => {
      const now = this.talkRooms.get(channelId)
      if (!now?.deaf || now.away || now.deaf.until > performance.now()) return
      if (this.listens(channelId)) this.heard(channelId, 'yes')
      else this.isAway(channelId)
    }, HEARS_MS + 50).unref()
  }

  private listens(channelId: string) {
    const room = this.talkRooms.get(channelId)
    return Boolean(room && this.talkBot && this.hub.twin.voice?.listens({ guildId: room.guildId, channelId, userId: this.talkBot }))
  }

  /** The Talk bot is not in his room yet, or not any more. `kept`: what the one before did not get. One that comes and goes
   *  again without hearing him begins no new minute. */
  private isAway(channelId: string, kept: Buffer[] = []) {
    const room = this.talkRooms.get(channelId)
    if (!room || room.away || !this.talkBot) return
    const away: Away = (room.away = { since: room.unheard ?? performance.now(), there: null, kept, lastAt: 0, flows: false, timer: setInterval(() => {
      const now = performance.now()
      if (!this.listens(channelId)) away.there = null
      else if (now - (away.there ??= now) >= SAYS_MS) return this.isThere(channelId), this.heard(channelId, 'yes')
      if (away.since !== null && now - away.since >= AWAY_MS) this.lost(channelId, away)
    }, 500) })
    away.timer.unref()
    this.heard(channelId, 'soon')
  }

  private lost(channelId: string, away: Away) {
    away.kept = []
    away.since = null
    this.heard(channelId, 'not')
  }

  private keep(channelId: string, away: Away, opus: Buffer) {
    if (away.since === null) return
    const now = performance.now(), pause = away.lastAt && !away.flows ? Math.round((now - away.lastAt) / FRAME_MS) - 1 : 0
    if (pause > 5) for (let i = 0; i < Math.min(pause, PAUSE_FRAMES); i++) away.kept.push(SILENCE)
    away.lastAt = now
    away.kept.push(opus)
    if (!away.flows && away.kept.length > KEPT_FRAMES) this.lost(channelId, away)
  }

  /** What was kept goes first, and what he says meanwhile after it. */
  private isThere(channelId: string) {
    const room = this.talkRooms.get(channelId), away = room?.away, c = room && this.byUser.get(room.userId)
    if (!away || away.flows) return
    clearInterval(away.timer)
    // It was not there as he pressed Hold.
    if (c?.talk && c.channelId === channelId && c.holds) this.tellHold(c, true)
    away.flows = true
    let lead = away.kept.length ? LEAD_FRAMES : 0
    const flow = () => {
      const now = this.talkRooms.get(channelId)
      if (now?.away !== away) return clearInterval(away.timer)
      if (away.kept.length && !this.listens(channelId)) {
        clearInterval(away.timer)
        now.away = null
        return this.isAway(channelId, away.kept)
      }
      for (const opus of lead-- > 0 ? [SILENCE] : away.kept.splice(0, FASTER)) this.hub.twin.voice?.sendFrame({ guildId: room!.guildId, channelId, userId: room!.userId, opus })
      if (away.kept.length) return
      clearInterval(away.timer)
      now.away = null
    }
    away.timer = setInterval(flow, FRAME_MS)
    flow()
  }

  private tellHears(channelId: string) {
    const room = this.talkRooms.get(channelId)
    const c = room && this.byUser.get(room.userId)
    if (c?.talk && c.channelId === channelId) c.ws.send(JSON.stringify({ op: 'hears', hears: room!.deaf?.hears ?? 'yes' }))
  }

  /** What he has said that is not sent yet, for his eyes alone: it is kept nowhere. Without `userId` it is told only
   *  where nobody else is there who may have said it. */
  openWords(channelId: string, text: string, { talk, userId }: { talk: boolean; userId?: string }) {
    const there = [...this.connections].filter((c) => c.guildId && c.channelId === channelId && c.talk === talk && this.byUser.get(c.userId) === c)
    const c = userId === undefined ? there.length === 1 && there[0] : there.find((c) => c.userId === userId)
    if (c) c.ws.send(JSON.stringify({ op: 'open', text }))
  }

  start() {
    const voice = this.hub.twin.voice
    if (voice) {
      // A bot on this machine trusts exactly this certificate (it changes on every start).
      writeWhole(this.hub.options.paths.voiceCert, voice.certificate, { made: true })
      voice.record = false
      voice.onAudio = (frame) => this.relay(frame.userId, frame.guildId, frame.channelId, frame.opus, { fromBot: true })
      // Into a talk room comes the Talk bot only, and only while its person is in it; the Talk bot
      // goes into nothing else (a voice channel, a thread whose room is closed). No bot is ever let
      // into a direct message.
      voice.admit = ({ channelId, userId }) => !this.hub.dms.get(channelId) && (userId === this.talkBot ? this.talkRooms.has(channelId) : !this.talkRooms.has(channelId))
      // Who is in a talk room is told to the Talk bot only, not to every bot on the hub.
      voice.audience = (channelId) => (this.talkRooms.has(channelId) ? this.talkTokens() : null)
    }
    // Someone who lost access to a voice channel (removed, role taken) leaves it when access
    // changes. The timer is a backstop for a change that reached the database another way.
    this.unwatch = this.hub.access.onChange(() => void this.recheck())
    this.check = setInterval(() => void this.recheck(), 30_000)
    this.check.unref()
    this.speed.start()
  }

  stop() {
    this.speed.stop()
    this.unwatch?.()
    if (this.check) clearInterval(this.check)
    for (const c of this.connections) c.ws.terminate()
    this.connections.clear()
    this.byUser.clear()
    for (const s of this.speaking.values()) clearTimeout(s.timer)
    this.speaking.clear()
    this.wss.close()
  }

  // Everyone in voice that this person may see: people and bots.
  async statesFor(userId: string): Promise<VoiceState[]> {
    const out: VoiceState[] = []
    for (const s of this.hub.twin.voiceStates()) {
      if (!s.guild_id || !s.channel_id || !(await this.hub.access.listed(userId, s.channel_id))) continue
      const owner = this.talkOwner(s.channel_id)
      if (owner !== undefined && owner !== userId) continue
      out.push({ guild_id: s.guild_id, channel_id: s.channel_id, user_id: s.user_id, self_mute: s.self_mute, self_deaf: s.self_deaf })
    }
    return out
  }

  // Since when an update waits for calls, and when it last asked (the monotonic clock).
  private waits: { since: number; asked: number } | null = null

  /** How many are in a call, a voice room or a talk that a restart would cut. Asked by an update, again and again
   *  while it waits: it waits for ALONE_MS after the last word, and not without end (WAITED_MS). */
  holding(now = performance.now()): number {
    const within = (ms: number) => {
      // A guest is there by his own hub: alone in a room he keeps nothing waiting.
      const rooms = new Set([...this.connections].filter((c) => c.deviceId && !c.broke && now - c.company < ms).map((c) => c.channelId))
      return [...this.connections].filter((c) => rooms.has(c.channelId)).length
    }
    const held = within(ALONE_MS)
    if (!held) this.waits = null
    else if (!this.waits || now - this.waits.asked > ASKED_MS) this.waits = { since: now, asked: now }
    if (!held || !this.waits) return 0
    this.waits.asked = now
    const waited = now - this.waits.since
    return waited >= 2 * WAITED_MS ? 0 : waited >= WAITED_MS ? within(PAUSE_MS) : held
  }

  private companyIn(channelId: string) {
    const now = performance.now()
    for (const c of this.connections) if (c.channelId === channelId) c.company = now
  }

  peopleIn(channelId: string) {
    return [...this.connections].filter((c) => c.channelId === channelId && this.byUser.get(c.userId) === c).map((c) => ({ user_id: c.userId, self_mute: c.selfMute, self_deaf: c.selfDeaf }))
  }

  async upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
    try {
      await this.hub.checkHuman(req, '/client/voice')
      this.hub.auth.checkCsrf(req)
      const device = await this.hub.auth.requireDevice(req)
      const userId = this.hub.userOf(device)
      this.hub.checkIdentity(req, userId)
      const query = new URL(req.url ?? '/', 'http://x').searchParams
      const channelId = query.get('channel') ?? ''
      const talk = query.get('talk') === '1'
      if (!/^\d{1,20}$/.test(channelId)) throw new HttpError(400, 'channel is required')
      const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: channelId } })
      let canSpeak = true
      if (talk) {
        if (!channel?.guildId || !THREADS.has(channel.type) || !(await this.hub.access.can(userId, channelId, P.VIEW_CHANNEL))) throw new HttpError(404, 'Unknown thread')
        const owner = this.talkOwner(channelId)
        if (owner !== undefined && owner !== userId) throw new HttpError(409, 'Someone is talking in this thread')
      } else {
        const direct = this.hub.dms.isMember(userId, channelId)
        if (!channel || !(direct || (channel.guildId && channel.type === VOICE_CHANNEL)) || !(await this.hub.access.can(userId, channelId, 0n))) throw new HttpError(404, 'Unknown voice channel')
        const closed = this.hub.dms.closedNote(channelId) ?? this.hub.friends.calls.note(channelId)
        if (closed) throw new HttpError(409, closed)
        if (!(await this.hub.access.can(userId, channelId, P.CONNECT))) throw new HttpError(403, 'You cannot join this voice channel')
        canSpeak = await this.hub.access.can(userId, channelId, P.SPEAK)
      }
      const guildId = channel.guildId
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        const c: Connection = { ws, userId, deviceId: device.id, guildId, channelId, selfMute: false, selfDeaf: false, canSpeak, talk, holds: false, company: performance.now(), encoder: null, toldNoSpeak: false, sentFrames: 0, sentBytes: 0, dropping: null, line: LINE.exec(query.get('line') ?? '')?.[0] ?? '', got: 0, said: 0, broke: null, midWord: null, still: false, lost: false }
        const back = LINE.exec(query.get('back') ?? '')?.[0]
        if (back !== undefined && this.over.has(back)) return ws.close(4000, 'Moved to another voice connection')
        this.join(c, talk ? back : undefined, Number(query.get('heard')) || 0)
        this.listen(c, ws)
      })
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      socket.end(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : status === 404 ? 'Not Found' : status === 400 ? 'Bad Request' : status === 409 ? 'Conflict' : 'Forbidden'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    }
  }

  /** `back`: he had the talk on that line, which broke, and heard so much on it. */
  private join(c: Connection, back?: string, heard = 0) {
    // He does not come back to that one, but begins anew or goes on elsewhere.
    const gone = this.byUser.get(c.userId)
    if (gone?.broke && (back === undefined || !this.talkRooms.get(gone.channelId)?.lines.has(back))) {
      this.leave(gone)
      this.ended(gone)
    }
    // One voice channel per person: joining from anywhere moves them.
    const previous = this.byUser.get(c.userId)
    if (previous) {
      this.byUser.delete(c.userId)
      this.connections.delete(previous)
      this.companyIn(previous.channelId)
      this.endHold(previous)
      if (back === undefined) this.ended(previous)
      if (previous.midWord) clearTimeout(previous.midWord)
      if (previous.broke) {
        clearTimeout(previous.broke)
        this.speed.left(previous)
      }
      previous.encoder?.delete()
      previous.ws.close(4000, 'Moved to another voice connection')
    }
    this.connections.add(c)
    this.companyIn(c.channelId)
    this.byUser.set(c.userId, c)
    // The room he moved out of is told, when his new place does not say it by itself: a voice state
    // is one per guild, and a direct message has none.
    if (previous) {
      this.setSpeaking(c.userId, previous.channelId, false)
      if ((previous.guildId ?? previous.channelId) !== (c.guildId ?? c.channelId)) this.publish(previous, null)
    }
    const lines = this.talkRooms.get(c.channelId)?.lines, before = back === undefined ? undefined : lines?.get(back)
    // What went out on one that opened after it, and broke before his page knew, he missed as well.
    let missed = -heard, since = false
    for (const [name, line] of lines ?? []) if ((since ||= name === back)) missed += line.said
    if (c.talk) this.openTalk(c)
    if (c.line) c.ws.send(JSON.stringify(back === undefined ? { op: 'here', got: 0 } : { op: 'here', got: before?.got ?? null, back: true, speaking: [...this.speaking].flatMap(([id, at]) => (at.channelId === c.channelId && id !== c.userId ? [id] : [])) }))
    if (before) {
      c.holds = previous?.holds ?? false
      this.tellLine(c, true, missed)
    }
    // Whatever a bot there did not hear the end of. In one he comes back to it goes on with that.
    else this.tellHold(c, false, back === undefined)
    debug(c, `joined channel ${c.channelId}`)
    void this.publish(c)
    void this.speed.joined(c).catch((error) => console.error('[voice]', error))
  }

  private listen(c: Connection, ws: WebSocket) {
    ws.on('error', () => ws.terminate())
    keepPulse(ws)
    ws.on('close', (code) => (code === BROKE || c.lost ? this.broke(c) : this.leave(c)))
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return this.control(c, String(data))
      const frame = Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[])
      this.audio(c, frame)
    })
  }

  /** Somebody who is here by his own hub: no socket and no device, only his state and his sound. `hears`: what the other one says. */
  guest(userId: string, channelId: string, { mute, deaf, ring }: { mute: boolean; deaf: boolean; ring: boolean }, hears: (opus: Buffer) => void): Guest {
    // The one frame that every listener gets: his number first.
    const ws = { bufferedAmount: 0, send: (data: unknown) => { if (Buffer.isBuffer(data)) hears(data.subarray(1 + data[0]!)) }, close() {}, terminate() {} } as unknown as WebSocket
    const c: Connection = { ws, userId, deviceId: '', rings: ring, guildId: null, channelId, selfMute: mute, selfDeaf: deaf, canSpeak: true, talk: false, holds: false, company: performance.now(), encoder: null, toldNoSpeak: false, sentFrames: 0, sentBytes: 0, dropping: null, line: '', got: 0, said: 0, broke: null, midWord: null, still: false, lost: false }
    this.join(c)
    return {
      state: (m, d) => this.setState(c, m, d),
      say: (opus) => { if (this.byUser.get(userId) === c && !c.selfMute && opus.length && opus.length <= OPUS_MAX) this.relay(userId, null, channelId, opus, { fromBot: false }) },
      leave: () => this.leave(c),
    }
  }

  /** Of a talk his room waits for him: he goes on in it once his page is back. */
  private broke(c: Connection) {
    if (!c.talk || !c.line || this.byUser.get(c.userId) !== c || !this.connections.has(c)) return this.leave(c)
    debug(c, `has lost the line to channel ${c.channelId}`)
    if (c.midWord) clearTimeout(c.midWord)
    c.broke = setTimeout(() => this.leave(c), LINE_BACK_MS)
    c.broke.unref()
    this.setSpeaking(c.userId, c.channelId, false)
    this.tellLine(c, false)
  }

  /** To the Talk bot: whether he is there to hear it, and how many frames of what it said last he did not. */
  private tellLine(c: Connection, there: boolean, missed = 0) {
    const ms = Math.min(LINE_BACK_MS, Math.max(0, missed) * FRAME_MS)
    for (const token of this.talkTokens()) this.hub.twin.sendToGatewayToken(token, 'TALK_LINE', { channel_id: c.channelId, user_id: c.userId, there, held: c.holds, missed: ms })
  }

  /** Why nobody answers in this talk now: the computer of its agent is asleep, off or without it. */
  private async nobodyIn(channelId: string): Promise<string | null> {
    const userId = this.talkRooms.get(channelId)?.userId, { machine } = await this.hub.inbox.machineIn(channelId)
    const why = userId && machine ? await this.hub.computerStates.gone(machine) : null
    // It names the computer, which not everyone may know of who may read the thread.
    return why && (await this.hub.visibleMachines(userId!)).has(machine!.toLowerCase()) ? why : null
  }

  /** The same, for the Talk bot's own question: it is not told again. */
  async nobody(channelId: string) {
    const room = this.talkRooms.get(channelId), why = await this.nobodyIn(channelId)
    if (room && why) room.nobody = why
    return why
  }

  /** To the Talk bot, once a computer that came or went was looked at. */
  async tellAway() {
    for (const [channelId, room] of this.talkRooms) {
      const why = await this.nobodyIn(channelId)
      if (this.talkRooms.get(channelId) !== room || why === (room.nobody ?? null)) continue
      room.nobody = why
      for (const token of this.talkTokens()) this.hub.twin.sendToGatewayToken(token, 'TALK_AWAY', { channel_id: channelId, why })
    }
  }

  private ended(c: Connection) {
    if (!c.line) return
    this.over.add(c.line)
    setTimeout(() => this.over.delete(c.line), 2 * LINE_BACK_MS).unref()
  }

  /** Something came from him; `midWord`: a sound that is not the end of what he says. */
  private moves(c: Connection, midWord: boolean) {
    if (c.still) {
      c.still = false
      this.tellLine(c, true)
    }
    if (c.midWord) clearTimeout(c.midWord)
    c.midWord = null
    if (!midWord) return
    c.midWord = setTimeout(() => {
      c.still = true
      this.tellLine(c, false)
    }, STILL_MS)
    c.midWord.unref()
  }

  private leave(c: Connection) {
    if (c.broke) clearTimeout(c.broke)
    if (c.midWord) clearTimeout(c.midWord)
    if (this.connections.delete(c)) {
      this.companyIn(c.channelId)
      this.resumed(c)
      debug(c, `left channel ${c.channelId}`)
    }
    c.encoder?.delete()
    c.encoder = null
    this.speed.left(c)
    this.endHold(c)
    // He is out before his room closes, so that leaving is told only to whom the room was.
    if (this.byUser.get(c.userId) === c) {
      this.byUser.delete(c.userId)
      this.setSpeaking(c.userId, c.channelId, false)
      this.publish(c, null)
    }
    if (c.talk) this.closeTalk(c)
  }

  // A device signed out (Hub.disconnectDevice): its voice and talk connections end with it.
  disconnectDevice(deviceId: string) {
    for (const c of [...this.connections]) {
      if (c.deviceId !== deviceId) continue
      this.leave(c)
      c.ws.close(4001, 'Device revoked')
    }
  }

  // His talk room opens: a bot already sitting in that thread (none is let in while it is closed,
  // but one may have joined before) that is not the Talk bot is put out.
  private openTalk(c: Connection) {
    const lines = this.talkRooms.get(c.channelId)?.lines ?? new Map<string, Connection>()
    lines.set(c.line, c)
    this.talkRooms.set(c.channelId, { userId: c.userId, guildId: c.guildId!, lines, seen: new Set(), readTo: 0n, deaf: this.talkRooms.get(c.channelId)?.deaf ?? null, away: this.talkRooms.get(c.channelId)?.away ?? null, unheard: this.talkRooms.get(c.channelId)?.unheard ?? null, nobody: this.talkRooms.get(c.channelId)?.nobody ?? null })
    // Told each time: a device that lost its hub waits for it.
    if (this.talkRooms.get(c.channelId)!.deaf || !this.talkBot || this.listens(c.channelId)) this.tellHears(c.channelId)
    else this.isAway(c.channelId)
    readyNames(this.hub, { channelId: c.channelId, userId: c.userId })
    for (const s of this.hub.twin.voiceStates()) {
      if (s.channel_id === c.channelId && s.user_id !== c.userId && s.user_id !== this.talkBot && s.guild_id) this.putOut(s.guild_id, s.user_id)
    }
  }

  // He is no longer in his talk room (left, moved, or put out): it closes, and the bot leaves it.
  private closeTalk(c: Connection) {
    const now = this.byUser.get(c.userId)
    if (now && now.talk && now.channelId === c.channelId && this.connections.has(now)) return
    if (this.talkRooms.get(c.channelId)?.userId !== c.userId) return
    // The bot is put out while the room still is one, so only the Talk bot is told.
    for (const s of this.hub.twin.voiceStates()) {
      if (s.channel_id === c.channelId && s.user_id !== c.userId && s.guild_id) this.putOut(s.guild_id, s.user_id)
    }
    clearInterval(this.talkRooms.get(c.channelId)!.away?.timer)
    this.talkRooms.delete(c.channelId)
  }

  private putOut(guildId: string, userId: string) {
    this.hub.twin.voice?.revoke({ guildId, userId })
    void this.hub.twin.setUserVoiceChannel({ userId, guildId, channelId: null }).catch(() => {})
  }

  // Where he is now, or with null that he is no longer there.
  private publish(c: Connection, channelId: string | null = c.channelId) {
    if (!c.guildId) {
      this.hub.dmCalls.sync(c.channelId, c.rings)
      return this.hub.friends.calls.changed(c.channelId)
    }
    void this.hub.twin.setUserVoiceChannel({ userId: c.userId, guildId: c.guildId, channelId, ...(channelId && { selfMute: c.selfMute, selfDeaf: c.selfDeaf }) }).catch((error) => console.error('[voice]', error))
  }

  /** He presses to talk in this thread: the Talk bot gets ready while his device still opens the microphone. */
  talkSoon() {
    for (const token of this.talkTokens()) this.hub.twin.sendToGatewayToken(token, 'TALK_SOON', {})
  }

  // To the bot that hears him: the Talk bot, or those with their own user in his voice channel. `fresh`: what he left
  // open before is in his message box, or gone. None is ever in a direct message.
  private tellHold(c: Connection, on: boolean, fresh = false) {
    if (!c.guildId) return
    c.holds = on
    for (const token of c.talk ? this.talkTokens() : this.hub.botTokensIn(c.channelId)) this.hub.twin.sendToGatewayToken(token, 'TALK_HOLD', { channel_id: c.channelId, user_id: c.userId, on, ...(fresh && { fresh }) })
  }

  private endHold(c: Connection) {
    // A talk's bot leaves with him.
    if (c.holds && !c.talk) this.tellHold(c, false, true)
  }

  private control(c: Connection, text: string) {
    let message: { op?: unknown; self_mute?: unknown; self_deaf?: unknown; rate?: unknown; on?: unknown; ids?: unknown; heard?: unknown }
    try {
      message = JSON.parse(text)
    } catch {
      return
    }
    if (this.byUser.get(c.userId) === c && this.speed.message(c, message)) return
    if (message.op === 'seen') {
      const room = c.talk && this.byUser.get(c.userId) === c ? this.talkRooms.get(c.channelId) : undefined
      if (room && Array.isArray(message.ids)) for (const id of message.ids.slice(0, 100)) if (typeof id === 'string' && /^\d{1,20}$/.test(id) && room.seen.size < 1000) room.seen.add(id)
      return
    }
    // Hold: the bot keeps his sentence open (src/talk/loop.ts). Not `hold`, which is the speed's.
    if (message.op === 'keep') {
      if (this.byUser.get(c.userId) === c) this.tellHold(c, message.on === true)
      return
    }
    // Older pages do not ask, and an older hub does not answer.
    if (message.op === 'here') {
      this.moves(c, false)
      return c.ws.send(JSON.stringify({ op: 'here', got: c.got }))
    }
    if (message.op === 'lost') {
      c.lost = true
      return
    }
    if (message.op === 'again') {
      if (c.talk && this.byUser.get(c.userId) === c && typeof message.heard === 'number') this.tellLine(c, true, c.said - message.heard)
      return
    }
    if (message.op !== 'state') return
    // Muted in the middle of a word.
    if (message.self_mute === true) this.moves(c, false)
    this.setState(c, message.self_mute === true, message.self_deaf === true)
  }

  private setState(c: Connection, selfMute: boolean, selfDeaf: boolean) {
    if (selfMute === c.selfMute && selfDeaf === c.selfDeaf) return
    c.selfMute = selfMute
    c.selfDeaf = selfDeaf
    if (selfMute) this.setSpeaking(c.userId, c.channelId, false)
    this.publish(c)
  }

  private audio(c: Connection, frame: Buffer) {
    c.got++
    if (this.byUser.get(c.userId) !== c || c.selfMute || frame.length < 2) return
    if (!c.canSpeak) {
      if (!c.toldNoSpeak) c.ws.send(JSON.stringify({ op: 'error', message: 'You cannot speak in this voice channel' }))
      c.toldNoSpeak = true
      return
    }
    let opus: Buffer
    if (frame[0] === 0) {
      if (frame.length - 1 > OPUS_MAX) return
      opus = frame.subarray(1)
    } else if (frame[0] === 1) {
      if (frame.length - 1 !== PCM_FRAME) return
      // The encoder loads on the first PCM frame (only browsers without AudioEncoder send PCM).
      if (!opusModule) return void loadOpus().catch((error) => console.error('[voice]', error))
      try {
        c.encoder ??= newEncoder()
        opus = c.encoder.encode(frame.subarray(1), 960)
      } catch {
        return
      }
    } else return
    if (c.talk && c.line) this.moves(c, !opus.equals(SILENCE))
    this.relay(c.userId, c.guildId, c.channelId, opus, { fromBot: false })
  }

  // One frame from a speaker to everyone else in that channel.
  private relay(userId: string, guildId: string | null, channelId: string, opus: Buffer, { fromBot }: { fromBot: boolean }) {
    const now = performance.now()
    const id = Buffer.from(userId, 'ascii')
    const out = Buffer.concat([Buffer.from([id.length]), id, opus])
    // What the frame takes in a socket: the hub's WebSocket header is 2 bytes, or 4 from 126 bytes.
    const size = out.length + (out.length < 126 ? 2 : 4)
    for (const c of this.connections) {
      if (c.channelId !== channelId || c.userId === userId) continue
      c.company = now
      if (c.broke || c.selfDeaf || this.byUser.get(c.userId) !== c) continue
      c.said++
      if (!this.keepsUp(c, size)) continue
      c.ws.send(out)
    }
    // Bots in the channel hear people; a bot's own audio is not sent back to bots.
    const room = fromBot ? undefined : this.talkRooms.get(channelId)
    // It went in the middle of a talk: its program ended, or is started anew.
    if (room && !room.away && !this.listens(channelId)) this.isAway(channelId)
    if (room?.away) this.keep(channelId, room.away, opus)
    else if (!fromBot && guildId) this.hub.twin.voice?.sendFrame({ guildId, channelId, userId, opus })
    this.setSpeaking(userId, channelId, true)
  }

  // The socket holds bytes; the frames sent since it was last empty give their average size,
  // which turns those bytes into audio time.
  private keepsUp(c: Connection, size: number): boolean {
    const waiting = c.ws.bufferedAmount
    if (waiting === 0) {
      c.sentFrames = 0
      c.sentBytes = 0
    }
    const waitingMs = c.sentFrames ? (waiting * c.sentFrames * FRAME_MS) / c.sentBytes : 0
    if (waitingMs >= MAX_WAITING_AUDIO_MS) {
      if (!c.dropping) {
        c.dropping = { since: performance.now(), frames: 0 }
        debug(c, `in channel ${c.channelId}: ${Math.round(waitingMs)} ms of audio waiting, dropping new frames`)
      }
      c.dropping.frames++
      return false
    }
    this.resumed(c)
    c.sentFrames++
    c.sentBytes += size
    return true
  }

  private resumed(c: Connection) {
    if (!c.dropping) return
    debug(c, `in channel ${c.channelId}: resumed, dropped ${c.dropping.frames} frames over ${Math.round(performance.now() - c.dropping.since)} ms`)
    c.dropping = null
  }

  private setSpeaking(userId: string, channelId: string, on: boolean) {
    const current = this.speaking.get(userId)
    if (on) {
      if (current) {
        current.timer.refresh()
        return
      }
      const timer = setTimeout(() => this.setSpeaking(userId, channelId, false), SPEAKING_HOLD_MS)
      timer.unref()
      this.speaking.set(userId, { channelId, timer })
    } else {
      if (!current) return
      clearTimeout(current.timer)
      this.speaking.delete(userId)
      channelId = current.channelId
    }
    const message = JSON.stringify({ op: 'speaking', user_id: userId, speaking: on })
    for (const c of this.connections) if (c.channelId === channelId && this.byUser.get(c.userId) === c) c.ws.send(message)
  }

  // Every open connection is asked again: one that may no longer connect is out of the room
  // before its socket has closed, and Speak follows the answer. One pass runs at a time; a
  // change during a pass starts another after it.
  recheck(): Promise<void> {
    if (this.rechecking) {
      this.changedAgain = true
      return this.rechecking
    }
    if (this.connections.size === 0) return Promise.resolve()
    this.rechecking = (async () => {
      do {
        this.changedAgain = false
        for (const c of [...this.connections]) {
          if (!c.deviceId) continue
          const device = await this.hub.store.getDevice(c.deviceId)
          if (!device || device.revokedAt) {
            if (this.connections.has(c)) this.disconnectDevice(c.deviceId)
            continue
          }
          if (!(await this.hub.access.can(c.userId, c.channelId, c.talk ? P.VIEW_CHANNEL : P.CONNECT))) {
            this.leave(c)
            c.ws.close(4003, c.talk ? 'No longer allowed in this thread' : 'No longer allowed in this voice channel')
          } else if (!c.talk) c.canSpeak = await this.hub.access.can(c.userId, c.channelId, P.SPEAK)
        }
      } while (this.changedAgain)
    })()
      .catch((error) => console.error('[voice]', error))
      .finally(() => { this.rechecking = null })
    return this.rechecking
  }

  // Resolves once no re-check is running: a reply sent after this is sent after the room changed.
  settled(): Promise<void> {
    return this.rechecking ?? Promise.resolve()
  }
}

// VOCORUM_DEBUG=1: one line when a connection joins or leaves, and when a listener starts and
// stops losing frames. Never of a direct message: the log is read by others than its two people.
function debug(c: Connection, line: string) {
  if (process.env['VOCORUM_DEBUG'] === '1' && c.guildId) console.log(`[voice] user ${c.userId} device ${c.deviceId} ${line}`)
}

// opusscript is plain JavaScript (no native build).
let opusModule: { default: any } | null = null
let loading: Promise<void> | null = null
function loadOpus() {
  loading ??= import('opusscript').then((m) => {
    opusModule = m as { default: any }
  })
  return loading
}

function newEncoder() {
  const OpusScript = opusModule!.default
  return newOpus(OpusScript, 48000, OpusScript.Application.VOIP)
}
