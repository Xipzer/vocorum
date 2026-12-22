// An email an agent is unsure of, put beside its thread for the hub's owner to check: it goes out only on his press
// (docs/workspace-mail.md). The hub never sends a mail and holds no mail password. It keeps the draft and one press, and
// lets the machine that made the draft claim that press once; the machine then has the mailbox's program send its own copy.
import { MAIL_KIND, MAIL_LATE_MS, MAIL_OVER_MS, type ItemMail, type MailDraft, type MailFile, type MailState, type OpenForm } from './form-types.ts'
import { HttpError } from './auth.ts'
import type { Hub } from './hub.ts'
import type { InStatement, ResultSet } from './sqlite.ts'
import { generateSnowflake } from 'discord-digital-twin/src'

export { MAIL_KIND } from './form-types.ts'
export const MAIL_FEATURE = 'workspace-mail'
// A press not claimed in this time is void: no mail leaves later than he expects.
const CLAIM_MS = 60_000
export const MAIL_LIMIT = 64 * 1024 * 1024
// The app reads a draft whole up to 400,000 characters; one it cannot read cannot be sent.
const TEXT_MAX = 100_000
const HASH = /^[a-f0-9]{64}$/
const CLAIM = /^[A-Za-z0-9_-]{8,64}$/
const FILE_TYPES = /^(image\/(jpeg|png|gif|webp)|application\/pdf|text\/(plain|csv|markdown))$/

const DOS = ['open', 'send', 'change', 'refuse', 'was-sent', 'not-sent'] as const
type Do = (typeof DOS)[number]
// From which state each press leads where. `open` only tells the machine that he looks at it.
const PRESS: Record<Exclude<Do, 'open'>, { from: MailState[]; to: MailState }> = {
  send: { from: ['waiting'], to: 'sending' },
  change: { from: ['waiting'], to: 'changing' },
  refuse: { from: ['waiting', 'changing'], to: 'refused' },
  'was-sent': { from: ['unsure', 'sending'], to: 'sent' },
  // Its machine makes the new version; with the machine away the draft is over instead (press).
  'not-sent': { from: ['unsure', 'sending'], to: 'replaced' },
}
// What the machine may report, and from where. A mail on its way ends in one of these and in no other way.
const REPORT: Partial<Record<MailState, MailState[]>> = { sent: ['sending', 'unsure', 'refused'], waiting: ['sending'], unsure: ['sending'], bounced: ['sent'] }
// What needs nothing from the machine stands whether or not it hears of it now: it asks for the state when it is back.
// Otherwise a machine that never comes back would keep the draft, and its thread, for ever.
const STANDS: Do[] = ['refuse', 'was-sent']
const NOT_FOUND = 'Not sent, as you found. If it should still go, ask for a new draft.'
const ON_ITS_WAY: MailState[] = ['sending', 'unsure']

const bad = (message: string): never => { throw new HttpError(400, message) }
const text = (value: unknown, what: string, max = 2000): string => (typeof value === 'string' && value.length <= max ? value : bad(`${what} is a text of at most ${max} characters`))
const maybe = (value: unknown, what: string, max?: number) => (value === undefined || value === null || value === '' ? undefined : text(value, what, max))
const address = (value: unknown): string => {
  const a = text(value, 'An address', 320)
  return /^[^@\s,;<>]+@[^@\s,;<>]+$/.test(a) ? a : bad('An address is one plain email address')
}
const people = (value: unknown, what: string) => (Array.isArray(value) && value.length <= 50 ? value : bad(`${what} is a list of at most 50 people`)).map((p: Record<string, unknown>) => ({
  address: address(p?.['address']), ...(maybe(p?.['name'], 'A name', 200) && { name: String(p['name']) }), ...(p?.['new'] === true && { new: true as const }),
}))

type Row = { thread: string; id: string; v: number; hash: string; state: MailState; note: string | null; words: string | null; pressed: number | null; claim: string | null; subject: string; to: string[]; at: number }

export class WorkspaceMail {
  constructor(private readonly hub: Hub) {}
  claimMs = CLAIM_MS
  private timers = new Set<NodeJS.Timeout>()

  private get db() {
    return this.hub.store.db
  }

  async init() {
    await this.db.execute('CREATE TABLE IF NOT EXISTS workspace_mail (thread TEXT NOT NULL, id TEXT NOT NULL, v INTEGER NOT NULL, hash TEXT NOT NULL, state TEXT NOT NULL, note TEXT, words TEXT, pressed INTEGER, claim TEXT, subject TEXT NOT NULL, recipients TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (thread, id))')
    await this.db.execute('CREATE TABLE IF NOT EXISTS workspace_mail_files (thread TEXT NOT NULL, id TEXT NOT NULL, v INTEGER NOT NULL, n INTEGER NOT NULL, attachment TEXT NOT NULL, PRIMARY KEY (thread, id, v, n))')
    // A press nobody claimed before the hub went down.
    for (const row of (await this.db.execute("SELECT thread, id, pressed FROM workspace_mail WHERE state='sending' AND claim IS NULL")).rows) this.expire(String(row['thread']), String(row['id']), Number(row['pressed']))
  }

  stop() {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
  }

  private async row(thread: string, id: string): Promise<Row | null> {
    const r = (await this.db.execute({ sql: 'SELECT * FROM workspace_mail WHERE thread=? AND id=?', args: [thread, id] })).rows[0]
    return r ? { thread, id, v: Number(r['v']), hash: String(r['hash']), state: String(r['state']) as MailState, note: r['note'] === null ? null : String(r['note']), words: r['words'] === null ? null : String(r['words']),
      pressed: r['pressed'] === null ? null : Number(r['pressed']), claim: r['claim'] === null ? null : String(r['claim']), subject: String(r['subject']), to: JSON.parse(String(r['recipients'])) as string[], at: Number(r['at']) } : null
  }

  // One step from one state to another, only if nothing else moved it first.
  private async move(row: Row, to: MailState, set: { note?: string | null; words?: string | null; pressed?: number | null; claim?: string | null } = {}, unclaimed = false) {
    const changed = (await this.db.execute({
      sql: `UPDATE workspace_mail SET state=?, note=?, words=?, pressed=?, claim=? WHERE thread=? AND id=? AND v=? AND hash=? AND state=? AND pressed IS ? ${unclaimed ? 'AND claim IS NULL' : ''}`,
      args: [to, set.note ?? null, set.words ?? null, set.pressed ?? null, set.claim ?? null, row.thread, row.id, row.v, row.hash, row.state, row.pressed],
    })).rowsAffected > 0
    if (changed) await this.changed(row.thread, row.id)
    return changed
  }

  // Its readers read it again; what waits for the owner is told to him.
  private async changed(thread: string, id: string) {
    this.hub.workspace.forms.tell(thread, id)
    await this.hub.workspace.touched(thread, id)
  }

  /** A draft as its machine sends it, checked: what is shown, and its files apart. */
  read(body: Record<string, unknown>): { draft: Omit<MailDraft, 'files'>; files: Array<{ name: string; type: string; data: Buffer }>; hash: string } {
    const hash = typeof body['hash'] === 'string' && HASH.test(body['hash']) ? body['hash'] : bad('hash is 64 of 0-9 and a-f')
    const to = people(body['to'], 'to')
    if (!to.length) bad('A draft has at least one recipient')
    const answers = body['answers'] as Record<string, unknown> | undefined
    const files = (Array.isArray(body['attachments']) ? body['attachments'] : []) as Array<Record<string, unknown>>
    if (files.length > 50) bad('At most 50 attachments')
    return {
      hash,
      draft: {
        mailbox: text(body['mailbox'], 'mailbox', 100), from: address(body['from']), to, cc: people(body['cc'] ?? [], 'cc'), subject: text(body['subject'], 'subject'), text: text(body['text'], 'text', TEXT_MAX),
        ...(maybe(body['reply_to'], 'reply_to') && { reply_to: address(body['reply_to']) }), ...(body['quote'] === true && { quote: true as const }), ...(maybe(body['why'], 'why') && { why: String(body['why']) }),
        ...(answers && typeof answers === 'object' && { answers: { from: text(answers['from'], 'answers.from', 400), at: text(answers['at'], 'answers.at', 40), subject: text(answers['subject'], 'answers.subject') } }),
      },
      files: files.map((f) => {
        const type = text(f['type'], 'An attachment type', 100)
        if (!FILE_TYPES.test(type)) bad('An attachment is a picture, a PDF or plain text')
        return { name: text(f['name'], 'An attachment name', 255), type, data: Buffer.from(text(f['data'], 'An attachment', MAIL_LIMIT), 'base64') }
      }),
    }
  }

  /** Whether version `v` may take the place of the one before: only of a draft he has not decided on, and never of one on
   * its way. Asked under the lock of the write that puts it there, so one of the two always waits for him. */
  replaceable(read: (input: InStatement) => ResultSet, thread: string, id: string, v: number): boolean {
    const row = read({ sql: 'SELECT v, state FROM workspace_mail WHERE thread=? AND id=?', args: [thread, id] }).rows[0]
    if (!row) return true
    const state = String(row['state']) as MailState
    if (state !== 'waiting' && state !== 'changing' && state !== 'replaced') throw new HttpError(409, ON_ITS_WAY.includes(state) ? 'This draft is on its way' : 'This draft is settled: publish the new one under another id')
    if (Number(row['v']) !== v - 1) throw new HttpError(409, 'This draft has just changed')
    return true
  }

  /** The new version with its files: kept in one step with its item. */
  keep(input: { thread: string; id: string; v: number; at: number; hash: string; draft: Omit<MailDraft, 'files'>; files: string[] }): InStatement[] {
    const { thread, id, v, at, hash, draft, files } = input
    return [
      { sql: `INSERT INTO workspace_mail (thread,id,v,hash,state,subject,recipients,at) VALUES (?,?,?,?,'waiting',?,?,?)
          ON CONFLICT(thread,id) DO UPDATE SET v=excluded.v, hash=excluded.hash, state='waiting', note=NULL, words=NULL, pressed=NULL, claim=NULL, subject=excluded.subject, recipients=excluded.recipients, at=excluded.at`,
        args: [thread, id, v, hash, draft.subject, JSON.stringify([...draft.to, ...draft.cc].map((p) => p.address)), at] },
      ...files.map((f, n) => ({ sql: 'INSERT INTO workspace_mail_files (thread,id,v,n,attachment) VALUES (?,?,?,?,?)', args: [thread, id, v, n, f] })),
    ]
  }

  saveFile(thread: string, file: { name: string; type: string; data: Buffer }) {
    return this.hub.attachments.save({ id: generateSnowflake(), filename: file.name, contentType: file.type, data: file.data, uploadedBy: `workspace:${thread}` })
  }

  async files(thread: string, id: string, v: number): Promise<MailFile[]> {
    const out: MailFile[] = []
    for (const r of (await this.db.execute({ sql: 'SELECT attachment FROM workspace_mail_files WHERE thread=? AND id=? AND v=? ORDER BY n', args: [thread, id, v] })).rows) {
      const file = await this.hub.store.getAttachment(String(r['attachment']))
      if (file) out.push({ name: file.filename, size: file.size, content_type: file.contentType, url: this.hub.attachments.url(file.id, file.filename) })
    }
    return out
  }

  /** How each draft of a thread stands, by item. */
  async of(thread: string) {
    const rows = (await this.db.execute({ sql: 'SELECT id FROM workspace_mail WHERE thread=?', args: [thread] })).rows
    const out = new Map<string, ItemMail>()
    for (const r of rows) {
      const m = await this.row(thread, String(r['id']))
      if (m) out.set(m.id, { v: m.v, hash: m.hash, state: m.state, files: await this.files(thread, m.id, m.v), ...(m.note && { note: m.note }), ...(m.words && { words: m.words }), ...(m.pressed && { pressed_at: new Date(m.pressed).toISOString() }) })
    }
    return out
  }

  /** What waits for the hub's owner: a draft to decide on, or one that may have gone. */
  async open(userId: string, one?: { thread: string; id: string }): Promise<OpenForm[]> {
    if (!this.hub.access.isHubOwner(userId)) return []
    const rows = (await this.db.execute({
      sql: `SELECT m.thread, m.id, m.v, m.state, m.subject, m.at, i.machine FROM workspace_mail m JOIN workspace_items i ON i.thread=m.thread AND i.id=m.id WHERE m.state IN ('waiting','unsure') ${one ? 'AND m.thread=? AND m.id=?' : ''} ORDER BY m.at`,
      args: one ? [one.thread, one.id] : [],
    })).rows
    const out: OpenForm[] = []
    for (const r of rows) {
      const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: String(r['thread']) }, select: { archived: true } })
      // Nobody can answer a draft in a closed thread, but for one that may have gone: that one still needs his word.
      if (!channel || (channel.archived && r['state'] !== 'unsure')) continue
      out.push({ thread_id: String(r['thread']), id: String(r['id']), title: String(r['subject']), machine: String(r['machine']), v: Number(r['v']), asks: 1, owed: 1, at: new Date(Number(r['at'])).toISOString(), kind: MAIL_KIND, ...(r['state'] === 'unsure' && { unsure: true as const }) })
    }
    return out
  }

  /** His press. It changes the state before the machine hears of it; `back` undoes it when the machine did not take it. */
  async press(thread: string, id: string, userId: string, body: Record<string, unknown>) {
    if (!this.hub.access.isHubOwner(userId)) throw new HttpError(403, 'Only the owner of this hub can decide on an email')
    const what = DOS.find((d) => d === body['do']) ?? bad(`do is one of ${DOS.join(', ')}`)
    const row = await this.row(thread, id)
    if (!row) throw new HttpError(404, 'Unknown draft')
    if (body['v'] !== row.v || body['hash'] !== row.hash) throw new HttpError(409, 'This draft has changed. Look at the newest one.')
    const words = what === 'change' ? text(body['words'], 'words', 16_000).trim() || bad('Say what to change') : null
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { archived: true } })
    if (channel?.archived && what !== 'was-sent' && what !== 'not-sent' && row.state !== 'unsure') throw new HttpError(409, 'This thread is archived')
    const data = { do: what, hash: row.hash, ...(words && { words }) }
    if (what === 'open') return { data, back: async () => {} }
    const { from } = PRESS[what], sending = row.state === 'sending'
    if ((what === 'was-sent' || what === 'not-sent') && sending && Date.now() - (row.pressed ?? 0) < MAIL_LATE_MS) throw new HttpError(409, 'This draft is on its way')
    // Away from the hub is not away from Outlook: a program that has started goes on.
    if (what === 'not-sent' && sending && Date.now() - (row.pressed ?? 0) < MAIL_OVER_MS) throw new HttpError(409, 'It may still be on its way. Look in Sent again in a few minutes.')
    // One that is there may still be at it, or says by itself what became of it.
    const machine = await this.machine(thread, id)
    if (what === 'not-sent' && sending && (await this.hub.sessions.machines()).some((m) => m.online && m.name.toLowerCase() === machine?.toLowerCase())) throw new HttpError(409, `${machine} is connected and may still be sending it. Try again in a while.`)
    if (!from.includes(row.state)) throw new HttpError(409, row.state === 'sending' ? 'This draft is on its way' : 'This draft was already decided')
    // What the draft says of itself (a newer reply came) was on his screen too: a device can be behind.
    if (what === 'send' && (maybe(body['note'], 'note') ?? null) !== row.note) throw new HttpError(409, 'There is something new about this draft. Read it here, then press again.')
    const pressed = Date.now(), over = what === 'not-sent' && sending
    const to = over ? 'refused' : PRESS[what].to
    // The claim stays with one he gives up on: should its machine come back and find it in Sent, that still counts (report).
    if (!(await this.move(row, to, { words, pressed, ...(over && { note: NOT_FOUND, claim: row.claim }) }))) throw new HttpError(409, 'This draft has just changed')
    if (what === 'send') this.expire(thread, id, pressed)
    return {
      data,
      back: async () => {
        if (over || STANDS.includes(what)) return
        if (what === 'not-sent') return void (await this.move({ ...row, state: to, pressed }, 'refused', { note: NOT_FOUND, pressed }, true))
        await this.move({ ...row, state: to, pressed }, row.state, { note: what === 'send' ? await this.unanswered(thread, id) : row.note }, true)
      },
    }
  }

  private async unanswered(thread: string, id: string) {
    return `Not sent: ${(await this.machine(thread, id)) ?? 'the computer'} did not answer.`
  }

  private async machine(thread: string, id: string) {
    const row = (await this.db.execute({ sql: 'SELECT machine FROM workspace_items WHERE thread=? AND id=?', args: [thread, id] })).rows[0]
    return row ? String(row['machine']) : null
  }

  // The press is void once its time is over, if nothing claimed it.
  private expire(thread: string, id: string, pressed: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      void (async () => {
        const row = await this.row(thread, id)
        if (row?.state === 'sending' && row.claim === null && row.pressed === pressed) await this.move(row, 'waiting', { note: await this.unanswered(thread, id) }, true)
      })().catch((error) => console.error('[mail]', error))
    }, Math.min(this.claimMs, Math.max(0, pressed + this.claimMs - Date.now())))
    timer.unref()
    this.timers.add(timer)
  }

  /** The machine takes the press: one claim id only, in time. The same id again gets the same answer. */
  async claim(thread: string, id: string, body: Record<string, unknown>) {
    const claim = typeof body['claim'] === 'string' && CLAIM.test(body['claim']) ? body['claim'] : bad('claim is 8 to 64 of A-Z, a-z, 0-9, - and _')
    const now = Date.now()
    await this.db.execute({
      sql: "UPDATE workspace_mail SET claim=? WHERE thread=? AND id=? AND v=? AND hash=? AND state='sending' AND claim IS NULL AND pressed BETWEEN ? AND ?",
      args: [claim, thread, id, Number(body['v']) || 0, String(body['hash']), now - this.claimMs + 1, now],
    })
    const row = await this.row(thread, id)
    if (!row || row.state !== 'sending' || row.claim !== claim || row.v !== body['v'] || row.hash !== body['hash']) throw new HttpError(409, 'No press to claim')
    const until = row.pressed! + this.claimMs
    return { id, v: row.v, claim, until: new Date(until).toISOString(), within: Math.max(0, Math.min(this.claimMs, until - Date.now())) }
  }

  /** What became of it, from its machine. The same report again changes nothing. */
  async report(thread: string, id: string, body: Record<string, unknown>) {
    const row = await this.row(thread, id)
    if (!row) throw new HttpError(404, 'Unknown draft')
    const to = body['state'] as MailState, note = maybe(body['note'], 'note') ?? null
    const from = REPORT[to] ?? bad(`state is one of ${Object.keys(REPORT).join(', ')}`)
    if (body['v'] !== row.v || body['hash'] !== row.hash) throw new HttpError(409, 'Another version is there now')
    // Found when he looked at it: the draft goes on waiting, and says so.
    if (row.state === 'waiting' && to === 'waiting' && note && note !== row.note) await this.move(row, to, { note })
    if (row.state === to) return this.said((await this.row(thread, id)) ?? row)
    // Only what it claimed can have gone, and only that attempt speaks for it.
    if (!from.includes(row.state) || (row.state === 'sending' && (row.claim === null ? to !== 'waiting' : body['claim'] !== row.claim)) || (row.state === 'refused' && (row.claim === null || body['claim'] !== row.claim))) throw new HttpError(409, `This draft is ${row.state}`)
    if (!(await this.move(row, to, { note, pressed: to === 'waiting' ? null : row.pressed }))) throw new HttpError(409, 'This draft has just changed')
    return this.said((await this.row(thread, id)) ?? row)
  }

  /** For its machine, which may have been away. */
  async status(thread: string, id: string) {
    const row = await this.row(thread, id)
    if (!row) throw new HttpError(404, 'Unknown draft')
    return this.said(row)
  }

  private said({ id, v, hash, state, note, words }: Row) {
    return { id, v, hash, state, ...(note && { note }), ...(words && { words }) }
  }

  /** A draft on its way is not taken away: nobody could say any more whether it went. `channel`: a thread, or the channel it is in. */
  async refuseWhileOnItsWay(channel: string, id?: string) {
    const rows = (await this.db.execute({ sql: `SELECT thread FROM workspace_mail WHERE state IN ('sending','unsure') ${id === undefined ? '' : 'AND thread=? AND id=?'}`, args: id === undefined ? [] : [channel, id] })).rows
    for (const { thread } of rows) {
      if (String(thread) !== channel && (await this.hub.twin.prisma.channel.findUnique({ where: { id: String(thread) }, select: { parentId: true } }))?.parentId !== channel) continue
      throw new HttpError(409, 'An email from here may be on its way. Settle it in the Workspace first.')
    }
  }

  /** An item, or a whole thread, is gone; its files are the caller's to drop. */
  async gone(thread: string, id?: string): Promise<string[]> {
    const args = id === undefined ? [thread] : [thread, id], where = `WHERE thread=?${id === undefined ? '' : ' AND id=?'}`
    const files = (await this.db.execute({ sql: `SELECT attachment FROM workspace_mail_files ${where}`, args })).rows.map((r) => String(r['attachment']))
    await this.db.execute({ sql: `DELETE FROM workspace_mail_files ${where}`, args })
    const had = (await this.db.execute({ sql: `DELETE FROM workspace_mail ${where}`, args })).rowsAffected > 0
    if (had && id !== undefined) this.hub.workspace.forms.tell(thread, id)
    return files
  }
}
