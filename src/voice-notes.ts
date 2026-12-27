// Voice notes turned into text on the hub's own computer (voice-note-setup.ts), as the running hub has a part in it:
//   a machine's agent ─after its own plans and keys─▶ POST /api/transcribe ─▶ a process of its own (voice-note-writer.ts)
// and the owner's press in the app: fetching is a job, and the note he pressed at is then done by itself.

import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { HttpError } from './auth.ts'
import { cancelFfmpeg } from './ffmpeg.ts'
import { keptOn, waited, worthIt, type Kept, type Waits } from './goes-on.ts'
import type { Hub } from './hub.ts'
import { readBody, sendJson } from './http.ts'
import { serviceManager } from './platform.ts'
import { snowflake } from './today.ts'
import { atWork, hasRecogniser, lackingBytes, readState, removeRecogniser, voiceNoteObstacle, writeState, type Note } from './voice-note-setup.ts'
import type { FromWriter, ToWriter } from './voice-note-writer.ts'

const BODY_LIMIT = 25 * 1024 * 1024
/** Each may hold as much as a body. */
const LINE = 4
const TICK_MS = 5_000
/** Kimaki waits 2 minutes, with its own plans before. */
const ANSWER_MS = 90_000
const KEPT_MS = 60 * 60_000
/** Read by the page (web/src/resume.ts noteRetry), which offers to do it here. */
const NO_PLAN = "No AI plan can listen to voice notes yet. Sign in to one that can, or have it done on the hub's computer, in the app."
/** Read by the page too: it stands there calm. */
const LONG = 'This is a long note. Its text comes here by itself in a few minutes.'
/** How long an agent takes, at most, to put that under the note. */
const SAID_MS = 60_000

export type VoiceNotesHere = {
  state: 'none' | 'loading' | 'on' | 'failed'
  percent?: number
  why?: string
  /** It goes on by itself (goes-on.ts), and what for it waits. */
  waits?: Waits
  /** Why it cannot run there; null where it can. */
  off: string | null
  download_gb: number
  /** Asked about one note: it is among those done once it is on. */
  asked?: boolean
}
type Told = { bot: string; since: Date }
type Answer = { text: string } | { error: string }

const cli = path.resolve(import.meta.dirname, '../bin/vocorum.js')

export class VoiceNotes {
  private writer: ChildProcess | null = null
  private readonly waiting = new Map<number, (answer: Answer) => void>()
  /** By their recording: one asked for again meanwhile, or after its agent gave up, is not done twice. */
  private readonly notes = new Map<string, Promise<Answer>>()
  /** By their recording too: whose agent was told that a long one comes by itself. */
  private readonly told = new Map<string, Told>()
  private next = 1
  private timer: NodeJS.Timeout | null = null
  private ticking = false

  /** `command`: the program this hub itself runs. */
  constructor(private readonly hub: Hub, private readonly command: string[] = [process.execPath, ...process.execArgv, process.argv[1]!]) {}

  private get paths() {
    return this.hub.options.paths
  }

  start() {
    if (readState(this.paths)) this.watch()
    // What was being written when the hub stopped is lost, and stands there as coming by itself.
    if (hasRecogniser(this.paths)) void this.agents().then((agents) => this.pressLong(agents, new Date(Date.now() - KEPT_MS))).catch((error: Error) => console.error('[voice notes]', error.message))
  }

  close() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.writer?.kill()
  }

  // --- what the agents ask

  /** As kimaki.dev answers it: the recording is the body, the bot's login the key. */
  async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const bot = this.hub.botMachine((req.headers.authorization ?? '').replace(/^Bearer\s+/i, 'Bot '))
    if (!bot) throw new HttpError(401, 'Bot token required')
    // Plain words, and a code that Kimaki does not ask again after at once: they stand under his note, with its Retry.
    const cannot = (why: string) => void res.writeHead(422, { 'content-type': 'text/plain; charset=utf-8' }).end(why)
    if (!hasRecogniser(this.paths)) return cannot(NO_PLAN)
    const file = await readBody(req, BODY_LIMIT)
    const id = crypto.createHash('sha256').update(file).digest('hex')
    let note = this.notes.get(id)
    if (!note) {
      // Kimaki tries again by itself after this one.
      if (this.waiting.size >= LINE) throw new HttpError(503, 'Other voice notes are being turned into text')
      note = this.write(file)
      this.notes.set(id, note)
      void note.then((answer) => {
        const forget = () => this.notes.delete(id)
        const told = this.told.get(id)
        this.told.delete(id)
        // One who was told to wait asks once more, and hears at once how it ended.
        if (told) void this.askAgain(told)
        if ('error' in answer && !told) forget()
        else setTimeout(forget, 'error' in answer ? 2 * SAID_MS : KEPT_MS).unref()
      })
    }
    let late: NodeJS.Timeout | undefined
    const answer = await Promise.race([note, new Promise<Answer>((resolve) => (late = setTimeout(() => resolve({ error: LONG }), this.answerMs)))])
    clearTimeout(late)
    if (res.destroyed) return
    if ('text' in answer) sendJson(res, 200, answer)
    else {
      if (answer.error === LONG && !this.told.has(id)) this.told.set(id, { bot, since: new Date() })
      cannot(answer.error)
    }
  }
  private answerMs = ANSWER_MS

  private async write(file: Buffer): Promise<Answer> {
    const id = this.next++
    return new Promise((resolve) => {
      const done = (answer: Answer) => {
        this.waiting.delete(id)
        resolve(answer)
      }
      this.waiting.set(id, done)
      void this.running().then((writer) => writer.send({ id, file } satisfies ToWriter, (error) => { if (error) done({ error: ENDED }) }), (error: Error) => done({ error: error.message }))
    })
  }

  private starting: Promise<ChildProcess> | null = null
  private running(): Promise<ChildProcess> {
    return this.writer ? Promise.resolve(this.writer) : (this.starting ??= this.startWriter().finally(() => (this.starting = null)))
  }

  private async startWriter(): Promise<ChildProcess> {
    // Not the hub's own surroundings: they may hold secrets.
    const env: NodeJS.ProcessEnv = { VOCORUM_DIR: this.paths.root }
    for (const name of ['PATH', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'LANG']) if (process.env[name]) env[name] = process.env[name]
    // Not in the hub's own service either: systemd stops a whole service when Linux ends one program of it for want of memory.
    const scope = (await serviceManager()) === 'systemd' ? ['systemd-run', '--user', '--scope', '--quiet', '--collect'] : []
    const [program, ...args] = [...scope, ...this.command, 'voice-notes', 'write']
    const writer = spawn(program!, args, { env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], serialization: 'advanced', windowsHide: true })
    this.writer = writer
    const over = (why: string) => {
      if (this.writer !== writer) return
      this.writer = null
      for (const done of [...this.waiting.values()]) done({ error: why })
    }
    writer.on('message', (said: FromWriter) => this.waiting.get(said.id)?.('text' in said ? { text: said.text } : { error: said.error }))
    writer.once('error', (error) => over(`The program that turns voice notes into text did not start: ${error.message}`))
    writer.once('exit', (_, killed) => over(killed ? 'The program that turns voice notes into text was ended from outside, most often because the memory ran out. Try again.' : ENDED))
    return writer
  }

  // --- the owner's press

  state(note?: Note): VoiceNotesHere {
    const state = readState(this.paths)
    const lacking = hasRecogniser(this.paths) ? 0 : lackingBytes(this.paths)
    const { bavail, bsize } = fs.statfsSync(this.paths.root)
    const about = { off: voiceNoteObstacle(lacking ? { free: bavail * bsize } : {}), download_gb: Math.round(lacking / 1e8) / 10, ...(note && { asked: !!state?.notes?.some((n) => n.message === note.message) }) }
    if (state?.failed) return { state: 'failed', why: state.failed, ...waited(state), ...(state.waits && { percent: state.percent ?? 0 }), ...about }
    if (hasRecogniser(this.paths)) return { state: 'on', ...about }
    if (!state) return { state: 'none', ...about }
    if (!atWork(state)) return { state: 'failed', why: 'It was broken off. Try again: it goes on where it stopped.', ...about }
    return { state: 'loading', percent: state.percent ?? 0, ...about }
  }

  /** For goes-on.ts. */
  stands(): Waits | 'cut' | false {
    const state = readState(this.paths)
    return state !== null && !state.done && !hasRecogniser(this.paths) && !atWork(state) && worthIt(state) && (state.waits ?? (state.failed ? false : 'cut'))
  }

  async goesOn(): Promise<unknown> {
    const last = readState(this.paths)
    return last && this.stands() ? this.choose(true, undefined, keptOn(last, last.percent ?? 0)) : null
  }

  async choose(on: boolean, note?: Note, before: Kept = {}): Promise<VoiceNotesHere> {
    const now = this.state(note)
    if (!on) {
      this.writer?.kill()
      cancelFfmpeg(this.paths)
      removeRecogniser(this.paths)
      return this.state(note)
    }
    if (now.off) throw new HttpError(409, now.off)
    if (note && !(await this.retryOf(note))) throw new HttpError(409, 'There is no voice note to do again')
    const running = readState(this.paths)
    const notes = [...(running?.notes ?? []).filter((n) => n.message !== note?.message), ...(note ? [note] : [])]
    if (now.state === 'loading') writeState(this.paths, { ...running!, notes })
    else {
      const id = crypto.randomUUID()
      const here = now.state === 'on'
      writeState(this.paths, { ...before, id, at: new Date().toISOString(), percent: now.percent ?? 0, notes, ...(here && { done: true }) })
      if (!here) {
        const { detach } = await import('./discord/local.ts')
        await detach(this.paths, 'voice-notes', ['voice-notes', 'setup', '--for-app', id], { cli, unit: (await serviceManager()) !== null })
      }
    }
    this.watch()
    return this.state(note)
  }

  private watch() {
    this.timer ??= setInterval(() => void this.tick(), TICK_MS).unref()
    void this.tick()
  }

  /** Asks again for the long notes that agent was told of; one whose text is not there yet is told so again. */
  private async askAgain({ bot, since }: Told): Promise<void> {
    try {
      const authorId = (await this.hub.store.botUsers()).get(bot)?.userId ?? this.hub.options.config.botUserId
      // The answer may reach its place a moment after the text.
      for (const end = Date.now() + SAID_MS; Date.now() < end && !(await this.pressLong([authorId], since)); ) await new Promise((resolve) => setTimeout(resolve, 1000).unref())
    } catch (error) {
      console.error('[voice notes]', (error as Error).message)
    }
  }

  /** Presses Retry under what these agents said of long notes since; how many there are. */
  private async pressLong(agents: string[], since: Date): Promise<number> {
    // By their id first: the only one of these with an index. A minute wider, for clocks.
    const where = { id: { gte: snowflake(since.getTime() - 60_000) }, authorId: { in: agents }, timestamp: { gte: since }, content: { contains: LONG } }
    const rows = await this.hub.twin.prisma.message.findMany({ where, select: { id: true, channelId: true } })
    for (const row of rows) await this.press({ channel: row.channelId, message: row.id })
    return rows.length
  }

  private async press(note: Note): Promise<void> {
    // One that cannot be pressed keeps its Retry, and the others are still done.
    try {
      const customId = await this.retryOf(note)
      if (customId) await this.hub.api.interaction(this.hub.byHand, { type: 'button', channelId: note.channel, messageId: note.message, customId })
    } catch (error) {
      console.error('[voice notes]', (error as Error).message)
    }
  }

  private async agents(): Promise<string[]> {
    return [this.hub.options.config.botUserId, ...[...(await this.hub.store.botUsers()).values()].map((bot) => bot.userId)]
  }

  async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      const state = readState(this.paths)
      if (state && atWork(state)) return
      if (this.timer) clearInterval(this.timer)
      this.timer = null
      if (!state?.done) return
      // The wish is gone from the disk before a note is pressed: a hub that stops here never does one twice.
      writeState(this.paths, null)
      for (const note of state.notes ?? []) await this.press(note)
    } catch (error) {
      console.error('[voice notes]', (error as Error).message)
    } finally {
      this.ticking = false
    }
  }

  /** Kimaki's own Retry under the note, as the owner presses it: null where it no longer stands. */
  private async retryOf({ channel, message }: Note): Promise<string | null> {
    const row = await this.hub.twin.prisma.message.findUnique({ where: { id: message }, select: { channelId: true, authorId: true, components: true } })
    if (!row || row.channelId !== channel || !(await this.agents()).includes(row.authorId)) return null
    return /"custom_id":"(voice_retry:[^"]+)"/.exec(row.components)?.[1] ?? null
  }
}
const ENDED = 'The program that turns voice notes into text ended. Try again.'
