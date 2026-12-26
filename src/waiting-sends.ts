// A message that goes out when its files are here (R156). The page that would send it stands still while the phone is
// away, so the message comes first, with the uploads (upload-parts.ts) it waits for, and the hub posts it itself:
//
//   app: POST .../messages/when-uploaded ─▶ a row here ─┐
//   app (or the phone itself, app away): PUT the bytes ─┴▶ all whole ─▶ ClientApi.postMessage ─▶ the row goes
//
// Exactly once is the nonce's work (ClientApi.submitMessage): the page's own later try, a second look here and a stop of
// the hub in between all find the one message. One the hub may not post (no right to write there any more) stays with the
// reason until its sender looks, for a week at most.
//
// A file can be named before its upload is begun (`named:`, the page's own name for it): he left at once, and nothing but
// the message got out. It waits for that upload then, whoever begins it.
//
// `after` keeps his order: a small picture whose files are whole first stays behind the video he sent before it, until that
// one is sent, refused or taken back. Only an older row holds one back, so two can never wait for each other. And only while
// something comes of it: where no byte of its files has come for an hour, what he sent after it goes without it.
import type { Hub } from './hub.ts'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import { schedulesRun } from './rehearsal.ts'
import { isKey } from './upload-parts.ts'

const KEPT_MS = 7 * 24 * 3600_000
const LOOK_MS = 60_000
const HOLDS_MS = 3600_000
const MOST = 100
const UPLOAD = 'upload:'
const NAMED = 'named:'
// In place of the reason: he took it back. Its own request can still be on its way, on a line that hung.
const TAKEN_BACK = 'taken back'
const GONE = 'A file of this message is not on the hub any more. Send it again.'

type Body = Record<string, unknown>
type Row = { channel_id: string; user_id: string; nonce: string; device_id: string; body: string; created_at: number; error: string | null }
type Key = Pick<Row, 'channel_id' | 'user_id' | 'nonce'>

const idsOf = (body: Body) => (Array.isArray(body['attachmentIds']) ? body['attachmentIds'] : []).filter((id): id is string => typeof id === 'string')
const uploadsOf = (body: Body) => [...new Set(idsOf(body).filter((id) => id.startsWith(UPLOAD)).map((id) => id.slice(UPLOAD.length)))]
const namesOf = (body: Body) => [...new Set(idsOf(body).filter((id) => id.startsWith(NAMED)))]
const THIS = 'channel_id = ? AND user_id = ? AND nonce = ?'
const args = (key: Key) => [key.channel_id, key.user_id, key.nonce]

export class WaitingSends {
  private timer: NodeJS.Timeout | null = null
  private readonly turn = new Map<string, Promise<unknown>>()

  // From here on, not from start(): the hub is asked for uploads before that, and would sweep one a message waits for.
  // While the hub was down nothing could come.
  private readonly since = Date.now()

  constructor(private readonly hub: Hub) {
    this.parts.onWhole = (id) => void this.arrived(id).catch((error) => console.error('[waiting sends]', error))
    this.parts.awaited = async () => new Set((await Promise.all((await this.rows('1')).map(async (row) => uploadsOf(await this.bodyOf(row))))).flat())
  }

  private get db() {
    return this.hub.store.db
  }

  private get parts() {
    return this.hub.attachments.parts
  }

  async start() {
    const look = () => void this.look().catch((error) => console.error('[waiting sends]', error))
    look()
    this.timer = setInterval(look, LOOK_MS)
    this.timer.unref()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async rows(where: string, values: Array<string | number> = []): Promise<Row[]> {
    return (await this.db.execute({ sql: `SELECT channel_id, user_id, nonce, device_id, body, created_at, error FROM waiting_sends WHERE ${where} ORDER BY created_at`, args: values })).rows as unknown as Row[]
  }

  private async forget(key: Key) {
    if ((await this.db.execute({ sql: `DELETE FROM waiting_sends WHERE ${THIS}`, args: args(key) })).rowsAffected) this.letGo(key)
  }

  // Those that stood behind this one. Not awaited: each takes its own turn.
  private letGo(key: Key) {
    void (async () => {
      for (const row of await this.rows('channel_id = ? AND user_id = ? AND error IS NULL', [key.channel_id, key.user_id])) if ((JSON.parse(row.body) as Body)['after'] === key.nonce) await this.send(row)
    })().catch((error) => console.error('[waiting sends]', error))
  }

  // With the uploads that are begun by now in place of their names.
  private async bodyOf(row: Pick<Row, 'body' | 'device_id'>): Promise<Body> {
    const body = JSON.parse(row.body) as Body, ids = new Map<string, string>()
    for (const name of namesOf(body)) {
      const upload = await this.parts.byName(row.device_id, name.slice(NAMED.length))
      if (upload) ids.set(name, UPLOAD + upload)
    }
    if (!ids.size) return body
    const said = body['descriptions'] && typeof body['descriptions'] === 'object' ? Object.entries(body['descriptions']) : []
    return { ...body, attachmentIds: idsOf(body).map((id) => ids.get(id) ?? id), descriptions: Object.fromEntries(said.map(([id, text]) => [ids.get(id) ?? id, text])) }
  }

  // The nonce of the message this one still stands behind.
  private async behind(row: Row): Promise<string | null> {
    const after = (JSON.parse(row.body) as Body)['after']
    if (typeof after !== 'string') return null
    const older = await this.rows(`${THIS} AND error IS NULL AND rowid < (SELECT rowid FROM waiting_sends WHERE ${THIS})`, [row.channel_id, row.user_id, after, ...args(row)])
    if (!older.length) return null
    const { device_id, created_at } = older[0]!, uploads = uploadsOf(await this.bodyOf(older[0]!))
    const last = Math.max(this.since, Number(created_at), ...await Promise.all(uploads.map((id) => this.parts.lastByte(id, device_id))))
    return last > Date.now() - HOLDS_MS ? after : this.behind(older[0]!)
  }

  // One step at a time for each message.
  private async alone<T>(key: Key, work: () => Promise<T>): Promise<T> {
    const name = args(key).join(':')
    const mine = (this.turn.get(name) ?? Promise.resolve()).then(work, work)
    this.turn.set(name, mine)
    try {
      return await mine
    } finally {
      if (this.turn.get(name) === mine) this.turn.delete(name)
    }
  }

  private async keep(key: Key, device: string, body: Body, error: string | null = null) {
    await this.db.execute({ sql: 'INSERT OR IGNORE INTO waiting_sends (channel_id, user_id, nonce, device_id, body, created_at, error) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [...args(key), device, JSON.stringify(body), Date.now(), error] })
  }

  // The message once it is sent, else what it still waits for. The first text of a nonce stays.
  async accept(v: Viewer, channelId: string, nonce: string, body: Body) {
    const key: Key = { channel_id: channelId, user_id: v.userId, nonce }
    if (await this.hub.twin.sentBefore({ channelId, authorId: v.userId, nonce })) return { message: await this.hub.api.postMessage(v, channelId, body) }
    await this.alone(key, async () => {
      const [before] = await this.rows(THIS, args(key))
      if (before?.error === TAKEN_BACK) throw new HttpError(410, 'This message was taken back')
      if (before) return this.db.execute({ sql: `UPDATE waiting_sends SET error = NULL WHERE ${THIS} AND device_id = ?`, args: [...args(key), v.device.id] })
      await this.hub.api.writable(v, channelId)
      for (const id of uploadsOf(body)) await this.parts.state(id, v.device.id)
      if (namesOf(body).some((name) => !isKey(name.slice(NAMED.length)))) throw new HttpError(400, 'A file has no such name')
      if ((await this.rows('device_id = ? AND error IS NOT ?', [v.device.id, TAKEN_BACK])).length >= MOST) throw new HttpError(429, 'Too many messages wait for their files')
      await this.parts.taken(idsOf(body).filter((id) => /^\d+$/.test(id)))
      await this.keep(key, v.device.id, body)
    })
    const message = await this.send(key)
    if (message) return { message }
    const [row] = await this.rows(THIS, args(key))
    // Sent by the page's own try in this moment.
    if (!row) return { message: await this.hub.api.postMessage(v, channelId, body) }
    return { waiting: await this.told(row) }
  }

  private async told(row: Row) {
    const body = await this.bodyOf(row)
    const uploads: Array<{ id: string; have: number; size: number | null }> = await Promise.all(uploadsOf(body).map(async (id) => {
      const state = await this.parts.state(id, row.device_id).catch(() => null)
      return { id, have: state?.have ?? 0, size: state?.size ?? null }
    }))
    for (const id of namesOf(body)) uploads.push({ id, have: 0, size: null })
    return { channel_id: row.channel_id, nonce: row.nonce, created_at: Number(row.created_at), uploads, after: await this.behind(row), error: row.error }
  }

  async list(v: Viewer) {
    return Promise.all((await this.rows('device_id = ? AND user_id = ? AND error IS NOT ?', [v.device.id, v.userId, TAKEN_BACK])).map((row) => this.told(row)))
  }

  // Null: it is not sent and will not be. Else the message that went out before.
  async cancel(v: Viewer, channelId: string, nonce: string): Promise<string | null> {
    const key: Key = { channel_id: channelId, user_id: v.userId, nonce }
    return this.alone(key, async () => {
      await this.forget(key)
      const sent = await this.hub.twin.sentBefore({ channelId, authorId: v.userId, nonce })
      if (!sent) {
        await this.keep(key, v.device.id, {}, TAKEN_BACK)
        await this.db.execute({ sql: 'DELETE FROM waiting_sends WHERE device_id = ? AND error = ? AND rowid NOT IN (SELECT rowid FROM waiting_sends WHERE device_id = ? AND error = ? ORDER BY rowid DESC LIMIT ?)', args: [v.device.id, TAKEN_BACK, v.device.id, TAKEN_BACK, MOST] })
      }
      return sent
    })
  }

  // Its sender's own try went through (ClientApi.submitMessage).
  async sent(channelId: string, userId: string, nonce: string) {
    await this.forget({ channel_id: channelId, user_id: userId, nonce })
  }

  private async arrived(upload: string) {
    for (const row of await this.rows('error IS NULL OR error = ?', [GONE])) if (uploadsOf(await this.bodyOf(row)).includes(upload)) {
      // It was let go of here by a word that came late, and is here again, begun anew.
      if (row.error) await this.db.execute({ sql: `UPDATE waiting_sends SET error = NULL WHERE ${THIS} AND error = ?`, args: [...args(row), GONE] })
      await this.send(row)
    }
  }

  private async look() {
    // A copy of the hub for a trial sends nothing of its own accord.
    if (!schedulesRun()) return
    await this.db.execute({ sql: 'DELETE FROM waiting_sends WHERE created_at < ?', args: [Date.now() - KEPT_MS] })
    for (const row of await this.rows('error IS NULL')) await this.send(row)
  }

  private async send(key: Key) {
    return this.alone(key, async () => {
      const [row] = await this.rows(`${THIS} AND error IS NULL`, args(key))
      if (!row) return null
      const device = await this.hub.store.getDevice(row.device_id)
      if (!device || device.revokedAt || this.hub.userOf(device) !== row.user_id) {
        await this.forget(row)
        return null
      }
      if (await this.behind(row)) return null
      const { after: _, ...body } = await this.bodyOf(row)
      if (namesOf(body).length) return null
      try {
        const states = await Promise.all(uploadsOf(body).map(async (id) => ({ id, ...(await this.parts.state(id, row.device_id).catch(() => { throw new HttpError(409, GONE) })) })))
        if (states.some((state) => state.have !== state.size)) return null
        const files = new Map<string, string>()
        for (const { id } of states) {
          const { saved } = await this.parts.done(id, row.device_id)
          if (!saved) return null
          files.set(UPLOAD + id, saved.id)
        }
        const said = body['descriptions'] && typeof body['descriptions'] === 'object' ? Object.entries(body['descriptions']) : []
        const message = await this.hub.api.postMessage({ userId: row.user_id, device }, row.channel_id, {
          ...body,
          attachmentIds: idsOf(body).map((id) => files.get(id) ?? id),
          descriptions: Object.fromEntries(said.map(([id, text]) => [files.get(id) ?? id, text])),
        })
        await this.forget(row)
        return message
      } catch (error) {
        // Sent, and deleted since.
        if (error instanceof HttpError && error.status === 410) await this.forget(row)
        else if (error instanceof HttpError && error.status < 500) {
          await this.db.execute({ sql: `UPDATE waiting_sends SET error = ? WHERE ${THIS}`, args: [error.message, ...args(row)] })
          this.letGo(row)
        }
        // The hub's own trouble: the next look tries again.
        else console.error('[waiting sends] not posted this time:', error)
        return null
      }
    })
  }
}
