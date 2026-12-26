// An upload that goes on where it stopped: the file comes in parts, and what has arrived is kept on the disk until the
// rest is there. A phone that is in front for some seconds at a time gets a file of any size over that way.
//
// One upload is one key of one device, for one size. Its folder holds what is known of it (`<id>.json`) and the bytes so
// far (`<id>`); how many there are is the length of that file, so a restart of the hub loses nothing.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type http from 'node:http'
import type { Readable } from 'node:stream'
import { generateSnowflake } from 'discord-digital-twin/src'
import { HttpError } from './auth.ts'
import { oggOpusAhead, syncToDisk, toOggOpus, type Ahead, type AttachmentStore } from './attachments.ts'

const KEPT_MS = 24 * 3600_000
const SWEEP_MS = 3600_000
// Of one device, so that nobody takes the room from the others.
const OPEN_MAX = 50
// Left for the hub's own databases: a disk that is full stops every message. Ten times what comes, within these: on a small
// disk a photo still goes where a film does not.
const KEEP_FREE = { least: 100e6, most: 1e9 }
const CONVERT_MOST = 100e6
// Each is a process of its own; the others are made once they are whole.
const AHEAD_MAX = 4

/** What a voice note says of itself: such an upload becomes what Discord's are (attachments.ts `toOggOpus`). */
export type Spoken = { durationSecs: number | null; waveform: string | null }
export const spokenAs = (secs: unknown, wave: unknown): Spoken => ({
  durationSecs: Number.isFinite(Number(secs)) && Number(secs) > 0 ? Number(secs) : null,
  waveform: typeof wave === 'string' && /^[A-Za-z0-9+/=]{0,400}$/.test(wave) ? wave : null,
})
// `made`: the file it became, beside the bytes that came (`<id>.made`), until it is in its place. `loose`: it is whole, and
// nothing has it yet: a photo goes up while it still lies in the message box.
type About = { loose?: true; device: string; key: string; size: number; filename: string; type: string; attachment: string; named?: string; voice?: Spoken; made?: { size: number; filename: string; type: string } }

type Being = { fed: number; into: Ahead; made?: Promise<Buffer | null> }

// A request with a part of a file, or a file out of one that brings several (left-behind.ts).
type Arriving = Readable & Partial<Pick<http.IncomingMessage, 'headers' | 'complete'>>

/** A name an upload may have. */
export const isKey = (key: string) => /^[A-Za-z0-9:_-]{8,100}$/.test(key)

export class UploadParts {
  // The last request with bytes for an upload. The next one ends it: a phone that changed networks leaves one behind that
  // never closes by itself.
  private readonly writing = new Map<string, Arriving>()
  private readonly turn = new Map<string, Promise<unknown>>()
  // Voice notes that are made into what they become while they arrive, and how many of their bytes went into that.
  private readonly ahead = new Map<string, Being>()
  // Whose the uploads are that were begun and not finished, read from the disk once.
  private begun: Promise<Map<string, string>> | null = null
  // The whole ones nothing has yet, by their attachment, read from the disk once.
  private untaken: Promise<Map<string, string>> | null = null
  private swept = 0
  private timer: NodeJS.Timeout | null = null

  // One has all its bytes; and the uploads a message still waits for, which stay longer than a day (waiting-sends.ts).
  onWhole: (id: string) => void = () => undefined
  awaited: () => Promise<Set<string>> = async () => new Set()

  constructor(private readonly dir: string, private readonly attachments: AttachmentStore) {}

  // What was left behind goes also where nobody sends anything more.
  start() {
    const look = () => void this.sweep().catch((error) => console.warn('[uploads] unfinished ones were not looked through:', error))
    look()
    this.timer = setInterval(look, SWEEP_MS + 1000)
    this.timer.unref()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const { into } of this.ahead.values()) into.stop()
  }

  private file(id: string) {
    return path.join(this.dir, id)
  }

  private async have(id: string) {
    return (await fs.promises.stat(this.file(id)).catch(() => null))?.size ?? 0
  }

  private async noted(id: string): Promise<About | null> {
    return fs.promises.readFile(`${this.file(id)}.json`, 'utf8').then((text) => JSON.parse(text) as About).catch(() => null)
  }

  private async about(id: string, device: string): Promise<About> {
    const about = /^[0-9a-f]{32}$/.test(id) ? await this.noted(id) : null
    if (!about || about.device !== device) throw new HttpError(404, 'Unknown upload')
    return about
  }

  private async note(id: string, about: About, forced = false) {
    const temp = `${this.file(id)}.json.new`
    await fs.promises.writeFile(temp, JSON.stringify(about), { mode: 0o600 })
    if (forced) await syncToDisk(temp)
    await fs.promises.rename(temp, `${this.file(id)}.json`)
    if (forced) await syncToDisk(this.dir, true)
  }

  // A finished upload is noted for a day too, takes no room and is not among these.
  private unfinished() {
    return this.begun ??= (async () => {
      const found = new Map<string, string>()
      for (const name of await fs.promises.readdir(this.dir).catch(() => [] as string[])) {
        const about = name.endsWith('.json') ? await this.noted(name.slice(0, -'.json'.length)) : null
        if (about && !await this.attachments.known(about.attachment)) found.set(name.slice(0, -'.json'.length), about.device)
      }
      return found
    })().catch((error) => {
      this.begun = null
      throw error
    })
  }

  private loose() {
    return this.untaken ??= (async () => {
      const found = new Map<string, string>()
      for (const name of await fs.promises.readdir(this.dir).catch(() => [] as string[])) {
        const about = name.endsWith('.json') ? await this.noted(name.slice(0, -'.json'.length)) : null
        if (about?.loose) found.set(about.attachment, name.slice(0, -'.json'.length))
      }
      return found
    })().catch((error) => {
      this.untaken = null
      throw error
    })
  }

  // A message, a form or something scheduled has these from now on: they stay for as long as that does. On the disk before
  // anything says it has them: after a power cut they would be loose again, and go.
  async taken(attachments: string[]) {
    const loose = await this.loose()
    for (const attachment of attachments) {
      const id = loose.get(attachment)
      if (!id) continue
      await this.alone(id, async () => {
        const about = await this.noted(id)
        if (about?.attachment === attachment) await this.note(id, { ...about, loose: undefined }, true)
        loose.delete(attachment)
      })
    }
  }

  // Taken out of the message box again, or thrown away with it. One that something has stays.
  async letGo(attachment: string, device: string) {
    const id = (await this.loose()).get(attachment)
    if (!id) throw new HttpError(404, 'No such file waits in a message box')
    await this.drop(id, device)
  }

  // One step at a time for each upload.
  private async alone<T>(id: string, work: () => Promise<T>): Promise<T> {
    const mine = (this.turn.get(id) ?? Promise.resolve()).then(work, work)
    this.turn.set(id, mine)
    try {
      return await mine
    } finally {
      if (this.turn.get(id) === mine) this.turn.delete(id)
    }
  }

  // Said before the first byte: it came to light only after hours, when the disk was full.
  private async room(more: number, theirs: boolean) {
    const disk = await fs.promises.statfs(this.attachments.dir).catch(() => null)
    // Some file systems over a network answer with zeros: that is not known, and not full.
    if (!disk?.blocks || more <= 0) return
    const free = disk.bavail * disk.bsize - Math.min(KEEP_FREE.most, Math.max(KEEP_FREE.least, more * 10))
    if (more <= free) return
    const said = (bytes: number) => bytes < 1e9 ? `${Math.max(0, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`
    // A status the apps do not try again by themselves. How much is left is for the one whose computer it is.
    if (!theirs) throw new HttpError(413, `The hub's computer has no room for this file of ${said(more)}. Whoever runs the hub can free some space there.`)
    throw new HttpError(413, `The hub's computer is short of space: this file needs ${said(more)}, and ${said(free)} can be used. Free some space there, then send it again.`)
  }

  // `attachment`: what a voice note will be. Whoever has its message wait for it can tell that message by it.
  // `hubOwner`: whether the hub's computer is that person's own. `named`: what a message calls it that came first, where
  // the key is not the page's own (the app reads a photo of the phone's library itself).
  async begin(input: { device: string; hubOwner: boolean; key: string; named?: string; size: number; filename: string; type: string; voice?: Spoken }) {
    if (!isKey(input.key)) throw new HttpError(400, 'x-upload-key must be 8 to 100 of A-Z a-z 0-9 : _ -')
    if (input.named !== undefined && !isKey(input.named)) throw new HttpError(400, 'x-upload-named must be 8 to 100 of A-Z a-z 0-9 : _ -')
    if (!Number.isSafeInteger(input.size) || input.size < 0) throw new HttpError(400, 'x-size must be the size of the file in bytes')
    await this.sweep()
    const id = crypto.createHash('sha256').update(JSON.stringify([input.device, input.key, input.size])).digest('hex').slice(0, 32)
    this.writing.get(id)?.destroy()
    return this.alone(id, async () => {
      const before = await this.about(id, input.device).catch(() => null)
      if (!(before && await this.attachments.known(before.attachment))) await this.room(input.size - await this.have(id), input.hubOwner)
      let attachment = before?.attachment ?? generateSnowflake()
      const named = input.named ?? before?.named
      const note = () => this.note(id, { device: input.device, key: input.key, ...(named && { named }), size: input.size, filename: input.filename, type: input.type, attachment, ...(input.voice && { voice: input.voice }) })
      if (!before) {
        const unfinished = await this.unfinished()
        if ([...unfinished.values()].filter((device) => device === input.device).length >= OPEN_MAX) throw new HttpError(429, 'Too many unfinished uploads')
        // Counted before it is noted: of many that begin at once each one sees the others.
        unfinished.set(id, input.device)
        try {
          await fs.promises.mkdir(this.dir, { recursive: true, mode: 0o700 })
          await note()
        } catch (error) {
          unfinished.delete(id)
          throw error
        }
        return { id, have: await this.have(id), ...(input.voice && { attachment }) }
      }
      // The same file once more, after it was finished: a second attachment, so that a message that is deleted does not
      // take the other one's file along. The bytes are here already.
      const finished = await this.attachments.known(before.attachment)
      // The app asks once more for a photo that still lies in the box: that one it is.
      if (finished && before.loose && before.named) return { id, have: input.size }
      if (finished) {
        attachment = generateSnowflake()
        await fs.promises.rm(this.file(id), { force: true })
        // Of a voice note only what it became is here.
        if (finished.size === input.size) await fs.promises.link(this.attachments.fileOf(finished), this.file(id)).catch(() => undefined)
        ;(await this.unfinished()).set(id, input.device)
      }
      await note()
      return { id, have: await this.have(id), ...(input.voice && { attachment }) }
    })
  }

  async state(id: string, device: string) {
    const { size, attachment } = await this.about(id, device)
    return { have: await this.attachments.known(attachment) ? size : await this.have(id), size }
  }

  // The upload a message calls by its name; null until it is begun.
  async byName(device: string, name: string): Promise<string | null> {
    let found: { id: string; at: number } | null = null
    for (const file of await fs.promises.readdir(this.dir).catch(() => [] as string[])) {
      if (!file.endsWith('.json')) continue
      const id = file.slice(0, -'.json'.length), about = await this.noted(id)
      if (about?.device !== device || (about.key !== name && about.named !== name)) continue
      const at = (await fs.promises.stat(path.join(this.dir, file)).catch(() => null))?.mtimeMs ?? 0
      if (!found || at > found.at) found = { id, at }
    }
    return found?.id ?? null
  }

  // When the last byte of it came, or it began.
  async lastByte(id: string, device: string): Promise<number> {
    if ((await this.noted(id))?.device !== device) return 0
    const times = await Promise.all([this.file(id), `${this.file(id)}.json`].map((file) => fs.promises.stat(file).then((stat) => stat.mtimeMs, () => 0)))
    return this.writing.has(id) ? Date.now() : Math.max(...times)
  }

  // What arrived of a part that was cut short stays. `again`: a phone sends a request that was cut once more by itself,
  // the same bytes from the same place, though part of them is here by now: those are passed over.
  async part(id: string, device: string, at: number, req: Arriving, again = false): Promise<{ ok: boolean; have: number }> {
    await this.about(id, device)
    this.writing.get(id)?.destroy()
    this.writing.set(id, req)
    return this.alone(id, async () => {
      const { size, attachment, voice, type } = await this.about(id, device)
      if (await this.attachments.known(attachment)) return { ok: again || at === size, have: size }
      const have = await this.have(id)
      if (again ? at > have : at !== have) return { ok: false, have }
      if (Number(req.headers?.['content-length'] ?? 0) > size - at) throw new HttpError(400, `This part is longer than what is missing (${size - at} bytes)`)
      if (req.destroyed) return { ok: false, have }
      if (voice && !have && size <= CONVERT_MOST) await this.begins(id, type)
      const whole = await this.write(id, req, size - have, have - at).then(() => true, (error: unknown) => {
        if (error instanceof HttpError || !req.destroyed || req.complete) throw error
        return false
      })
      return { ok: whole, have: await this.have(id), whole: await this.have(id) === size }
    }).finally(() => {
      if (this.writing.get(id) === req) this.writing.delete(id)
    }).then(({ ok, have, whole }: { ok: boolean; have: number; whole?: boolean }) => {
      if (whole) this.onWhole(id)
      return { ok, have }
    })
  }

  private async write(id: string, req: Arriving, room: number, known: number) {
    const file = await fs.promises.open(this.file(id), 'a', 0o600)
    try {
      for await (const brought of req as AsyncIterable<Buffer>) {
        const chunk = brought.subarray(Math.min(known, brought.length))
        known -= brought.length - chunk.length
        if (!chunk.length) continue
        if (chunk.length > room) throw new HttpError(400, 'This part is longer than what is missing')
        await file.writeFile(chunk)
        room -= chunk.length
        const ahead = this.ahead.get(id)
        if (!ahead) continue
        ahead.fed += chunk.length
        ahead.into.next(chunk)
        if (!room) ahead.made = ahead.into.end()
      }
    } finally {
      await file.close()
    }
  }

  private async begins(id: string, type: string) {
    this.ahead.get(id)?.into.stop()
    this.ahead.delete(id)
    // A computer with no room for one more process says so by throwing: the note comes in all the same.
    const into = this.ahead.size < AHEAD_MAX ? await oggOpusAhead(type).catch(() => null) : null
    if (!into) return
    const ahead: Being = { fed: 0, into }
    this.ahead.set(id, ahead)
    void into.over.then(() => !ahead.made && this.ahead.get(id) === ahead && this.ahead.delete(id))
  }

  // What was made while it arrived; null where that was not all of it.
  private async madeAhead(id: string, size: number): Promise<Buffer | null> {
    const ahead = this.ahead.get(id)
    this.ahead.delete(id)
    if (ahead?.fed === size && ahead.made) return ahead.made
    ahead?.into.stop()
    return null
  }

  async done(id: string, device: string) {
    await this.about(id, device)
    return this.alone(id, async () => {
      const result = await this.finish(id, device)
      if (result.saved) (await this.unfinished()).delete(id)
      return result
    })
  }

  private async finish(id: string, device: string) {
    const about = await this.about(id, device)
    const there = await this.attachments.known(about.attachment)
    if (there) return { saved: there, have: about.size }
    const as = ({ made, voice }: About) => ({ id: about.attachment, filename: made?.filename ?? about.filename, contentType: made?.type ?? about.type, uploadedBy: `device:${device}`, ...voice })
    // The hub stopped between the file's last move and its row.
    const saved = await this.attachments.adopt(as(about), about.made?.size ?? about.size)
    const have = saved ? about.size : await this.have(id)
    if (have !== about.size) return { saved: null, have }
    if (saved) return this.settled(id, saved, have)
    if (!have) await fs.promises.writeFile(this.file(id), '', { mode: 0o600 })
    // Before it has its row, so that none is whole and unknown here.
    about.loose = true
    await this.note(id, about)
    ;(await this.loose()).set(about.attachment, id)
    const made = about.voice && await this.made(id, about)
    return this.settled(id, await this.attachments.install(this.file(id) + (made ? '.made' : ''), as({ ...about, made }), made?.size ?? have), have)
  }

  // What a voice note was made from is still here.
  private async settled<T>(id: string, saved: T, have: number) {
    await fs.promises.rm(this.file(id), { force: true })
    return { saved, have }
  }

  // None where it stays as it was recorded: no ffmpeg, one that cannot read it, or a note of hours, which would be in memory whole.
  private async made(id: string, about: About): Promise<About['made']> {
    if (about.size > CONVERT_MOST) return undefined
    const ahead = await this.madeAhead(id, about.size)
    const file = ahead ? { data: ahead, contentType: 'audio/ogg', ext: '.ogg' } : await toOggOpus(await fs.promises.readFile(this.file(id)), about.type)
    if (!file) return undefined
    await fs.promises.writeFile(`${this.file(id)}.made`, file.data, { mode: 0o600 })
    const made = { size: file.data.length, filename: `voice-message${file.ext}`, type: file.contentType }
    await this.note(id, { ...about, made })
    return made
  }

  async drop(id: string, device: string) {
    await this.about(id, device)
    this.writing.get(id)?.destroy()
    await this.alone(id, () => this.remove(id))
  }

  private async remove(id: string, all = true) {
    void this.madeAhead(id, -1)
    const about = await this.noted(id), loose = await this.loose()
    if (about && loose.get(about.attachment) === id) {
      if (all && !await this.attachments.carried(about.attachment)) await this.attachments.forget(about.attachment)
      loose.delete(about.attachment)
    }
    for (const rest of ['', '.made', '.json']) await fs.promises.rm(this.file(id) + rest, { force: true })
    ;(await this.unfinished()).delete(id)
  }

  // Those without a part for a day are gone; a finished one is known as long. A photo of the phone's library that nothing has
  // by then goes too: the phone has it, and sends it again. Another file may be nowhere else by now.
  async sweep(now = Date.now()) {
    if (now - this.swept < SWEEP_MS) return
    this.swept = now
    const awaited = await this.awaited()
    for (const name of await fs.promises.readdir(this.dir).catch(() => [] as string[])) {
      const id = name.split('.')[0]!
      if (awaited.has(id)) continue
      const times = await Promise.all([this.file(id), `${this.file(id)}.json`].map((file) => fs.promises.stat(file).then((stat) => stat.mtimeMs, () => 0)))
      if (Math.max(...times) < now - KEPT_MS && !this.writing.has(id)) await this.alone(id, async () => this.remove(id, Boolean((await this.noted(id))?.named)))
    }
  }
}
