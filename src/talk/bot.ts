// The Talk bot: talk to any thread aloud. A person opens a talk room on a thread (voice.ts), the hub lets
// this bot alone in, and it joins. What he says is posted to the thread as his own message, marked as
// spoken (talk-post.ts); what the thread's agent answers is said sentence by sentence as it comes;
// speaking over it stops it. One loop per room; the room is his alone and ends when he leaves.

import type { AudioPlayer, VoiceConnection } from '@discordjs/voice'
import type { Client, Message, PartialMessage, VoiceState } from 'discord.js'
import { discordLib, log, voiceLib } from './libs.ts'
import type { Hears } from './ears.ts'
import { TalkLoop, type LoopHooks, type LoopParts } from './loop.ts'
import { heardOf, LiveReply } from './live-reply.ts'
import { agentText, readable, runBegan, runEnded, Sentences } from './speech.ts'
import { envelopeSource } from '../writers.ts'

/** How fast he hears it (the hub's voice-speed.ts): while he holds, the hub says so every 2 s, and a hold
 *  not said again is over, so that a lost release does not leave it fast. */
type Pace = { rate: number; holdRate: number; heldUntil: number }
const HOLD_MS = 5000
const PLAIN: Pace = { rate: 1, holdRate: 1, heldUntil: 0 }

export type TalkOptions = LoopParts & {
  /** The hub on this computer: http://127.0.0.1:<port> */
  hub: string
  token: string
  /** Before each room: the hub makes a new voice certificate each time it starts. */
  beforeJoin?: () => void
  presenceMs?: number
  /** Someone presses to talk, or opens a talk: before all else, so that the hearing is there soon. */
  opens?: () => void
}

type Room = {
  threadId: string
  guildId: string
  userId: string
  connection: VoiceConnection
  loop: TalkLoop
  presence: NodeJS.Timeout
  /** While it does not hear him yet: his device is told so. */
  deaf?: NodeJS.Timeout | undefined
  /** The hub was told once how it is: until then it keeps what he says (voice.ts). */
  told?: true
  over: AbortController
  reply: Sentences | null
  /** He spoke over the reply: the rest of it is not said. */
  cut: boolean
  /** When his last turn was, and the newest answer before it: those answer something else. */
  since: number
  opened: number
  newest: string
  before: string
  /** His last turn, until its answer is heard: he may only have paused. */
  open: Turn | null
  posting: Promise<void>
  /** What his device is told of the voice, in order. */
  telling: Promise<void>
  /** The agent is at work, or may be: a message of a person's came, and no end of a run since. */
  running: boolean
  /** When his last turn was posted, and its id; Infinity while it is on its way. */
  asked: number
  turn: string
  /** That turn stopped a run, whose last words may still come. Where Kimaki's messages do not say what they answer (see
   *  ANSWERS), the end of a run says when it began: until then what comes is kept here, not said. */
  held: Map<string, { at: number; content: string }> | null
  /** Where the hub sends the answer as it is written, that is what is said, and the posted messages of that run are not
   *  said again: `live` until the run ends, in `lived` all since his last turn. A run of which a message was said first
   *  goes on by its messages (`posted`). */
  live: LiveReply | null
  lived: LiveReply[]
  posted: boolean
  /** Why nobody answers him: the hub has said it, and once he has asked something he hears it. */
  away: string | null
  toldAway: boolean
  /** The run whose answer was written last, and the one his turn stopped. */
  run: string | null
  stopped: string | null
  /** What came while he was here, and how far he has heard it, or the agent was told that he has not. */
  words: Map<string, { text: string; heard: number }>
}
/** `shown`: the agent has put something of its work into the thread. */
type Turn = { id: string; at: number; shown: boolean; unheard: Unheard[] }
/** An answer he has not heard, or not from these words on. */
export type Unheard = { id: string; from: string }

/** The hub's THREAD_ANSWER: the text of `block` from `offset` on; `run` null: the run ended. */
type Answer = { thread_id: string; run: string | null; block?: unknown; offset?: unknown; text?: unknown }

const HEARS_AGAIN_MS = 5000
// From the end of a run to its last message.
const LAST_WORDS_MS = 3000
// How his turns are known when they come back from the hub as his messages.
const NONCE = 'talk-'
// A newer Kimaki says in the nonce of the agent's words which message they answer.
const ANSWERS = /^a(\d{17,20})\./
// The hub makes a turn of his longer for a minute (talk-post.ts); some of it goes by on the way.
const JOINS_MS = 50_000
/** So long a turn is tried for while the hub is away. */
const HUB_BACK_MS = 40_000
// What Kimaki posts as a run starts is no work yet.
// Cut off this near its end, he has heard it.
const REST = 60
const FIRST_WORDS = 60
const MOST_UNHEARD = 20
const STARTS = /^-# \*using [^\n]*\*\s*$/

/** The library sends a first sign on a new line a moment after it opened it, also when the line was closed in between.
 *  That throws where nothing catches it, and would end Talk for everybody. */
function quietOnceClosed(connection: VoiceConnection) {
  connection.on('stateChange', (was, now) => {
    if (!('networking' in now) || ('networking' in was && was.networking === now.networking)) return
    now.networking.on('stateChange', (before, after) => {
      if (!('udp' in after) || 'udp' in before) return
      const { udp } = after, close = udp.destroy.bind(udp)
      udp.destroy = () => {
        udp.send = () => {}
        close()
      }
    })
  })
}

export class TalkBot {
  readonly client: Client
  private rooms = new Map<string, Room>()
  private opening = new Set<string>()
  private stopped = false
  // By thread; one that comes before its room is open waits here.
  private paces = new Map<string, Pace>()
  // By thread, until he leaves it, also while its connection is broken: who holds his sentence, and what was open.
  private holds = new Map<string, string>()
  private broken = new Map<string, { userId: string; words: string[] }>()
  private options: TalkOptions

  constructor(options: TalkOptions) {
    this.options = options
    const { Client, GatewayIntentBits, Partials } = discordLib()
    this.client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
      partials: [Partials.Message],
      rest: { api: `${options.hub}/api`, version: '10' },
    })
    this.client.on('voiceStateUpdate', (before, now) => void this.onVoice(before, now).catch((error: Error) => log('talk: a room could not be opened:', error.message)))
    this.client.on('messageCreate', (m) => (this.onAsked(m), this.onMessage(m)))
    this.client.on('messageUpdate', (_, m) => this.onMessage(m))
    this.client.on('raw', (p: { t?: string; d?: unknown }) => {
      if (p.t === 'VOICE_LISTENER_SPEED' && p.d) this.onSpeed(p.d as Record<string, unknown>)
      // Somebody's finger is on the button: his device still opens the microphone.
      if (p.t === 'TALK_SOON') this.options.opens?.()
      if (p.t === 'TALK_HOLD' && p.d) {
        const { channel_id, user_id, on, fresh } = p.d as { channel_id: string; user_id: string; on: boolean; fresh?: boolean }
        // A talk begins: what one before it left open here is in his message box, or gone.
        if (fresh) {
          this.broken.delete(channel_id)
          if (this.holds.get(channel_id) === user_id) this.rooms.get(channel_id)?.loop.forget()
        }
        if (on) this.holds.set(channel_id, user_id)
        else this.holds.delete(channel_id)
        const room = this.rooms.get(channel_id)
        if (room?.userId === user_id) room.loop.hold(on)
      }
      if (p.t === 'TALK_LINE' && p.d) {
        const { channel_id, user_id, there, held, missed } = p.d as { channel_id: string; user_id: string; there: boolean; held: boolean; missed: number }
        const room = this.rooms.get(channel_id)
        if (room?.userId === user_id) there ? room.loop.lineBack(held, missed) : room.loop.lineBroke()
      }
      if (p.t === 'TALK_AWAY' && p.d) {
        const { channel_id, why } = p.d as { channel_id: string; why: string | null }
        const room = this.rooms.get(channel_id)
        if (room) this.onAway(room, why)
      }
      if (p.t === 'THREAD_ANSWER' && p.d) this.onAnswer(p.d as Answer)
    })
    // Each time, as a hub that restarted does not know it: his app shows the speed button only then.
    this.client.on('shardReady', () => {
      // Who left while this bot was away is not told.
      this.holds.clear()
      this.broken.clear()
      void this.offerSpeed()
      // He may have opened a room while this bot was away.
      void this.joinOpenRooms()
    })
    this.client.on('error', (error) => log('talk: the connection to the hub:', error.message))
  }

  async login() {
    const ready = new Promise<void>((resolve) => this.client.once('clientReady', () => resolve()))
    await this.client.login(this.options.token)
    await ready
  }

  // An older hub has no such call: then it speaks at its own pace.
  private async offerSpeed() {
    await fetch(`${this.options.hub}/hub/talk/speed`, { method: 'POST', headers: { authorization: `Bot ${this.options.token}` }, signal: AbortSignal.timeout(10_000) }).catch((error: Error) => log('talk: the hub was not told that the speed can change:', error.message))
  }

  // His device is told what the voice does, what he has said so far, and that it does not hear him yet. An older hub has no such calls: then it
  // plays on what it still holds, and shows his words once they are sent.
  private async tell(what: 'voice' | 'open' | 'hears', body: { channel_id: string; voice?: string; text?: string; hears?: Hears }) {
    await fetch(`${this.options.hub}/hub/talk/${what}`, { method: 'POST', headers: { authorization: `Bot ${this.options.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(2000) }).catch(() => {})
  }

  private onSpeed(d: Record<string, unknown>) {
    const pace = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(2, Math.max(1, x)) : 1)
    if (typeof d['channel_id'] !== 'string') return
    this.paces.set(d['channel_id'], { rate: pace(d['rate']), holdRate: pace(d['hold_rate']), heldUntil: d['hold'] === true ? performance.now() + HOLD_MS : 0 })
  }

  private paceIn(threadId: string) {
    const { rate, holdRate, heldUntil } = this.paces.get(threadId) ?? PLAIN
    return performance.now() < heldUntil ? Math.max(rate, holdRate) : rate
  }

  private async joinOpenRooms(before?: Room) {
    const states = this.client.guilds.cache.flatMap((guild) => guild.voiceStates.cache)
    const people = [...states.values()].filter((state) => state.id !== this.client.user?.id && !state.member?.user.bot)
    await Promise.all(people.map((state) => this.join(state, before).catch((error: Error) => log('talk: a room could not be opened:', error.message))))
  }

  async stop() {
    this.stopped = true
    for (const room of [...this.rooms.values()]) this.close(room)
    await this.client.destroy()
  }

  /** A talk is open, or opens. */
  get inUse() {
    return this.rooms.size > 0 || this.opening.size > 0
  }

  get openRooms() {
    return [...this.rooms.keys()]
  }

  private async onVoice(before: VoiceState, now: VoiceState) {
    if (now.id === this.client.user?.id || now.member?.user.bot) return
    if (before.channelId && before.channelId !== now.channelId) {
      if (this.holds.get(before.channelId) === now.id) this.holds.delete(before.channelId)
      if (this.broken.get(before.channelId)?.userId === now.id) this.broken.delete(before.channelId)
      const room = this.rooms.get(before.channelId)
      if (room?.userId === now.id) this.close(room)
    }
    if (now.channelId && before.channelId === now.channelId && before.selfMute !== now.selfMute) {
      const room = this.rooms.get(now.channelId)
      if (room?.userId === now.id) room.loop.mute(now.selfMute === true)
    }
    await this.join(now)
  }

  // One room opens after the other: discord.js hands the voice news of a server to the room that asked last, so of two
  // at once the first hears nothing. One that does not open goes to the end of the line and holds up no other for long.
  private line: Promise<void> = Promise.resolve()

  // A voice channel is not a talk room: only a thread can be one, and the hub tells this bot alone of it.
  private async join(now: VoiceState, before?: Room) {
    const threadId = now.channelId
    if (!threadId || this.rooms.has(threadId) || this.opening.has(threadId)) return
    this.opening.add(threadId)
    let tried = false
    try {
      const thread = now.guild.channels.cache.get(threadId) ?? (await now.guild.channels.fetch(threadId).catch(() => null))
      const isHere = () => this.isIn(now.guild.id, threadId, now.id)
      if (thread?.isThread() && isHere()) {
        tried = true
        this.options.opens?.()
        const turn = this.line.then(() => (isHere() && !this.stopped ? this.open(now, threadId, before) : undefined))
        this.line = turn.catch(() => {})
        await turn
      }
    } finally {
      this.opening.delete(threadId)
    }
    // It did not open, or he left meanwhile, and he is there (again).
    if (!tried || this.rooms.has(threadId)) return
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const state = now.guild.voiceStates.cache.get(now.id)
    if (state?.channelId === threadId && !this.stopped) await this.join(state, before)
  }

  private isIn(guildId: string, threadId: string, userId: string) {
    return this.client.guilds.cache.get(guildId)?.voiceStates.cache.get(userId)?.channelId === threadId
  }

  private async open(state: VoiceState, threadId: string, before?: Room) {
    const { VoiceConnectionStatus, createAudioPlayer, entersState, joinVoiceChannel } = voiceLib()
    const guildId = state.guild.id
    const userId = state.id
    this.options.beforeJoin?.()
    const connection = joinVoiceChannel({ guildId, channelId: threadId, adapterCreator: state.guild.voiceAdapterCreator, selfDeaf: false, daveEncryption: false, group: threadId })
    quietOnceClosed(connection)
    // An agent that works for a while between two sentences: 15 s before the player gives up.
    const player: AudioPlayer = createAudioPlayer({ behaviors: { maxMissedFrames: 750 } })
    player.on('error', (error) => log('talk: the reply broke off:', error.message))
    connection.subscribe(player)
    // Beside the news of the voice, which must not wait for it. One at a time, always the newest.
    let shown = Promise.resolve(), telling = false
    const tellOpen = () => {
      if (telling) return
      telling = true
      shown = shown.then(() => {
        telling = false
        return this.tell('open', { channel_id: threadId, text: loop.sentence })
      })
    }
    const hooks: LoopHooks = {
      // Shown as open until it stands in the thread.
      onTurn: (text) => void this.turn(room, text).then(() => tellOpen()),
      onOpen: () => tellOpen(),
      onSound: () => (room.open = null),
      onCutIn: () => {
        room.reply = null
        room.cut = true
      },
      // Again and again, or the hub takes it that this bot is gone (voice.ts talkHears).
      onHears: (hears) => {
        if (hears === 'yes' && !room.deaf && room.told) return
        room.told = true
        clearInterval(room.deaf)
        const say = () => (room.telling = room.telling.then(() => this.tell('hears', { channel_id: threadId, hears })))
        room.deaf = hears === 'yes' ? undefined : setInterval(say, HEARS_AGAIN_MS)
        void say()
      },
      onVoice: (voice) => (room.telling = room.telling.then(() => this.tell('voice', { channel_id: threadId, voice }))),
    }
    // His leaving is not always told: after a new connection to the hub the library only fills its list
    // again. Two looks in a row must miss him, so a short break ends no talk.
    let missed = 0
    const presence = setInterval(() => {
      missed = this.isIn(guildId, threadId, userId) ? 0 : missed + 1
      if (missed === 2) this.close(room)
    }, this.options.presenceMs ?? 60_000)
    const loop = new TalkLoop(connection, player, userId, hooks, this.options, () => this.paceIn(threadId))
    const room: Room = { threadId, guildId, userId, connection, loop, presence, over: new AbortController(), reply: null, cut: before?.threadId === threadId && before.cut, since: Date.now(), opened: Date.now(), newest: '0', before: '0', open: null, posting: Promise.resolve(), telling: Promise.resolve(), running: false, asked: 0, turn: '0', held: null, live: null, lived: [], posted: false, away: null, toldAway: false, run: null, stopped: null, words: before?.threadId === threadId ? before.words : new Map() }
    this.rooms.set(threadId, room)
    const atWork = this.isAtWork(threadId).catch(() => true)
    connection.on('stateChange', (was, s) => {
      if (s.status === VoiceConnectionStatus.Destroyed) return this.close(room)
      if (was.status !== VoiceConnectionStatus.Ready || s.status === was.status) return
      // Cut off from the hub's voice while he is still there: a new connection, if this one does not come back. The library may
      // take it for cut off, or wait for a word that a hub which was started anew never got.
      loop.lineBroke()
      void entersState(connection, VoiceConnectionStatus.Ready, 5000).then(() => loop.lineBack(this.holds.get(threadId) === userId, 0)).catch(() => {
        if (this.rooms.get(threadId) !== room) return
        if (loop.words.length) this.broken.set(threadId, { userId, words: loop.words })
        this.close(room)
        return this.joinOpenRooms(room)
      })
    })
    connection.on('error', (error) => log('talk: the connection of a room:', error.message))
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, AbortSignal.any([room.over.signal, AbortSignal.timeout(10_000)]))
      room.running = (await atWork) || room.running
      const open = this.broken.get(threadId)
      this.broken.delete(threadId)
      const held = this.holds.get(threadId) === userId
      if (held || open?.userId === userId) loop.goOnWith(open?.userId === userId ? open.words : [], held)
      loop.start()
      log(`talk: talking in thread ${threadId}`)
    } catch (error) {
      // Not one that he left meanwhile.
      if (!room.over.signal.aborted) log(`talk: the room in thread ${threadId} could not be opened:`, (error as Error).message)
      this.close(room)
    }
  }

  private close(room: Room) {
    if (this.rooms.get(room.threadId) !== room) return
    this.rooms.delete(room.threadId)
    room.over.abort()
    clearInterval(room.presence)
    clearInterval(room.deaf)
    room.loop.stop()
    if (room.connection.state.status !== voiceLib().VoiceConnectionStatus.Destroyed) room.connection.destroy()
    log(`talk: ended in thread ${room.threadId}`)
  }

  private async turn(room: Room, text: string) {
    room.loop.cutOff()
    room.reply = null
    room.cut = false
    room.since = Date.now()
    room.before = room.newest
    room.held = new Map()
    room.asked = Infinity
    room.stopped = room.run
    const half = room.open
    const turn: Turn = (room.open = { id: '', at: Date.now(), shown: false, unheard: this.unheard(room) })
    room.live = null
    room.lived = []
    room.posted = false
    try {
      await (room.posting = room.posting.catch(() => {}).then(() => this.post(room, turn, text, half)))
    } catch (error) {
      // Unless he said more meanwhile, which waits for its own.
      if (room.open === turn) {
        room.open = null
        room.held = null
        room.asked = 0
      }
      log(`talk: his turn could not be posted in thread ${room.threadId}:`, (error as Error).message)
      if (this.rooms.get(room.threadId) !== room) return
      room.loop.say('I could not send that to the thread.')
      void room.loop.endReply()
    }
  }

  // The agent's computer is asleep, off or without its agent: he would wait in silence. Once, until it is back.
  private onAway(room: Room, why: string | null) {
    room.away = why
    if (!why) room.toldAway = false
    if (!why || room.toldAway || !room.open || this.rooms.get(room.threadId) !== room) return
    room.toldAway = true
    room.loop.say(`${why}. It answers when it is back.`)
    void room.loop.endReply()
  }

  // He only paused, and goes on before he has heard anything: the hub writes both halves as one message in the place
  // of the first, and as any new message it stops the run on that. Work the agent has shown stays where it is, under
  // the words that asked for it, and the rest comes after it.
  private async post(room: Room, turn: Turn, text: string, half: Turn | null) {
    if (half?.id && !half.shown && Date.now() - half.at < JOINS_MS) {
      // The answer to the first half never came: what the agent was to learn with it goes with both.
      turn.unheard = [...half.unheard, ...turn.unheard].slice(-MOST_UNHEARD)
      const id = await postTurn(this.options, room, text, turn.unheard, half.id).catch((error: Error) => {
        if (error instanceof Refused) return null
        throw error
      })
      if (id) return this.isPosted(room, turn, id)
    }
    this.isPosted(room, turn, await postTurn(this.options, room, text, turn.unheard))
  }

  private isPosted(room: Room, turn: Turn, { id, away }: Posted) {
    turn.id = id
    if (away) this.onAway(room, away)
  }

  // Each is told once: with the turn after it.
  private unheard(room: Room): Unheard[] {
    const all: Unheard[] = []
    for (const w of room.words.values()) w.heard = Math.max(w.heard, heardOf(w.text, room.lived))
    for (const [id, w] of room.words) {
      const rest = w.text.slice(w.heard).trim()
      if (rest && (!w.heard || rest.length > Math.max(REST, w.text.length / 5))) all.push({ id, from: firstWords(rest) })
      w.heard = w.text.length
    }
    room.words = new Map([...room.words].slice(-MOST_UNHEARD))
    return all.slice(-MOST_UNHEARD)
  }

  private async isAtWork(threadId: string) {
    const thread = await this.client.channels.fetch(threadId)
    if (!thread?.isThread()) return true
    const last = (await thread.messages.fetch({ limit: 1 })).first()
    return last !== undefined && !(last.author.bot && runEnded(last.content))
  }

  private onAsked(m: Message) {
    const room = this.rooms.get(m.channelId)
    if (!room || m.author.bot || m.system) return
    // His own turn, as postTurn sent it. A typed one may only wait its turn: what is being said goes on.
    if (String(m.nonce ?? '').startsWith(NONCE)) {
      room.asked = m.createdTimestamp
      room.turn = m.id
      room.before = m.id
      room.held = room.running ? new Map() : null
    }
    room.running = true
  }

  private onMessage(m: Message | PartialMessage) {
    const room = this.rooms.get(m.channelId)
    if (!room || !m.author?.bot || m.author.id === this.client.user?.id || m.content == null) return
    // Another computer's agent wrote it to this one: it is no answer to him.
    if (envelopeSource(JSON.stringify(m.embeds ?? []))) return
    if (BigInt(m.id) > BigInt(room.newest)) room.newest = m.id
    const text = readable(agentText(m.content))
    if (text && m.createdTimestamp >= room.opened) room.words.set(m.id, { text, heard: room.words.get(m.id)?.heard ?? 0 })
    if (m.createdTimestamp < room.since - 1000 || BigInt(m.id) <= BigInt(room.before)) return
    const answers = ANSWERS.exec(String(m.nonce ?? ''))?.[1]
    if (answers && (room.asked === Infinity || BigInt(answers) < BigInt(room.turn))) return
    if (answers) room.held = null
    if (room.open && !STARTS.test(m.content)) room.open.shown = true
    const ended = runEnded(m.content)
    const began = ended ? runBegan(m.content, m.createdTimestamp) : null
    // The end of the run that his turn came into: what is held answers something else, and what comes now is his.
    if (room.held && ended && room.asked === Infinity) {
      // It ended before his turn is there at all: nothing is at work any more, and none of it is said.
      room.running = false
      room.held.clear()
      return
    }
    if (room.held && began !== null && began < room.asked) return void (room.held = null)
    if (ended) room.running = false
    const lived = room.lived.at(-1)
    if (lived && !lived.over) {
      if (!ended) {
        if (!room.cut) room.live?.posted(text)
        return
      }
      lived.over = true
      if (!room.cut) {
        room.live?.flush()
        this.endOfLived(room, m.id, m.content)
      }
      if (room.live && room.run === null) this.endLive(room, room.live)
      // What of it is still changed is not said either.
      room.before = m.id
      return
    }
    if (room.cut) return
    const reply = (room.reply ??= new Sentences((s, reaches) => room.loop.say(s, () => {
      for (const { id, end } of reaches) {
        const words = room.words.get(id)
        if (words) words.heard = Math.max(words.heard, end)
      }
    })))
    if (room.held) {
      room.held.set(m.id, { at: m.createdTimestamp, content: m.content })
      if (!ended) return
      const held = [...room.held].filter(([, h]) => agentText(h.content))
      room.held = null
      // The last words before the end are the run's own in any case, unless they are older than it.
      for (const [i, [id, h]] of held.entries()) if (began !== null && h.at >= (i === held.length - 1 ? began - 1000 : began)) reply.update(id, h.content)
    }
    if (text) room.posted = true
    reply.update(m.id, m.content)
    if (!ended) return
    reply.flush()
    room.open = null
    room.posted = false
    void room.loop.endReply()
  }

  // The answer as it is written (live-runs.ts): sooner than its messages, which come when a part of it is whole.
  private onAnswer({ thread_id, run, block, offset, text }: Answer) {
    const room = this.rooms.get(thread_id)
    if (!room) return
    if (run === null) {
      room.run = null
      const { live } = room
      // Its last words may stand only in its last message, which comes now.
      if (live?.over) this.endLive(room, live)
      else if (live) setTimeout(() => this.endLive(room, live), LAST_WORDS_MS)
      return
    }
    room.run = run
    // His turn is on its way: this is still the run before it.
    if (room.asked === Infinity) room.stopped = run
    if (room.cut || room.posted || run === room.stopped || typeof block !== 'string' || typeof text !== 'string') return
    if (room.live?.run !== run) {
      // What he came in on the middle of is not told again.
      const midway = room.running && room.asked === 0 && !room.lived.length
      if (room.live) this.endLive(room, room.live)
      room.lived.push((room.live = new LiveReply(run, midway, (sentence, heard) => room.loop.say(sentence, heard))))
      room.held = null
    }
    room.live.write(block, Number(offset) || 0, text)
  }

  private endLive(room: Room, live: LiveReply) {
    if (room.live !== live) return
    room.live = null
    if (room.cut) return
    live.end()
    room.open = null
    void room.loop.endReply()
  }

  // Why it could not go on stands in its last message alone.
  private endOfLived(room: Room, id: string, content: string) {
    const failure = agentText(content)
    if (!failure) return
    new Sentences((sentence) => room.loop.say(sentence)).update(id, `${failure} `)
    if (!room.live) void room.loop.endReply()
  }
}

function firstWords(text: string) {
  const line = text.replace(/\s+/g, ' ')
  return line.length <= FIRST_WORDS ? line : line.slice(0, FIRST_WORDS).replace(/ \S*$/, '')
}

/** The hub will not have it: he left the room, the text looks like a secret, or the turn is over that this one was to join. */
class Refused extends Error {}

/** `away`: why nobody answers it now. */
type Posted = { id: string; away?: string }

/** His turn as his own message, or the rest of the one it `joins`. One nonce, so the one retry after a lost answer is the same message; what
 *  the hub refuses (he left the room, or the text looks like a secret) is not tried again. `line`: what an answer has
 *  under a line of `---` is not said here, and the agent may be told so. */
export async function postTurn({ hub, token }: Pick<TalkOptions, 'hub' | 'token'>, { threadId, userId }: { threadId: string; userId: string }, text: string, unheard: Unheard[] = [], joins?: string): Promise<Posted> {
  const nonce = `${NONCE}${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
  const body = () => JSON.stringify({ channel_id: threadId, user_id: userId, content: text.slice(0, 4000), nonce, line: true, ...(unheard.length && { unheard }), ...(joins && { joins }) })
  // A hub that restarts takes it once it is back, and he is in his room there again. The nonce makes it one message.
  const until = Date.now() + HUB_BACK_MS
  for (let gone = false; ; await new Promise((resolve) => setTimeout(resolve, 500))) {
    const response = await fetch(`${hub}/hub/talk/messages`, {
      method: 'POST',
      headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
      body: body(),
      signal: AbortSignal.timeout(10_000),
    }).catch((error: Error) => error)
    if (!(response instanceof Error) && response.ok) return (await response.json()) as Posted
    const refused = !(response instanceof Error) && response.status < 500
    if (refused && !(gone && response.status === 409)) throw new Refused(`the hub answered ${response.status}`)
    // His page is not back in the room yet, or the half that it goes with is over.
    if (refused) joins = undefined
    gone = true
    if (Date.now() > until) throw response instanceof Error ? response : new Error(`the hub answered ${response.status}`)
  }
}
