// The forms agents put beside their threads (a Briefing with questions, docs/briefing.md) that nobody has sent yet.
// They can be missed, so the hub says which ones still wait for him: a form is open from
// the version that asks him something new until it is sent, its agent closes it, or he dismisses it for himself.
import fs from 'node:fs'
import path from 'node:path'

import { P } from './access.ts'
import { HttpError } from './auth.ts'
import { askItems, carryPicks, checkBriefing, type Briefing } from './briefing.ts'
import type { FormWhy, ItemForm, OpenForm } from './form-types.ts'
import type { Hub } from './hub.ts'

export const FORMS_FEATURE = 'workspace-forms'
// Older forms were answered in the chat or passed over: they wait for nobody unless their agent opens them.
const FROM = Date.parse('2026-12-22T00:00:00Z')
const TAG = /^<script\b[^>]*\sdata-vk-briefing(?=[\s=/>])[^>]*>/i
// A page is read whole for its form up to this; the hub takes no larger Briefing.
const LIMIT = 64 * 1024 * 1024

export type { FormWhy, ItemForm, OpenForm } from './form-types.ts'

const COLUMNS = `f.thread, f.id, f.v, f.briefing, f.asks, f.owed, f.state, f.why, f.at, i.title, i.machine,
  EXISTS(SELECT 1 FROM workspace_briefing_answers a WHERE a.thread=f.thread AND a.id=f.id AND a.v=f.v AND a.briefing=f.briefing) AS sent,
  EXISTS(SELECT 1 FROM workspace_form_dismissals d WHERE d.thread=f.thread AND d.id=f.id AND d.v=f.v AND d.user=?) AS dismissed`
const FROM_FORMS = 'FROM workspace_forms f JOIN workspace_items i ON i.thread=f.thread AND i.id=f.id'

// The words in the first script marked as a form. From the mark back to its tag, and never over a part twice: one
// pattern over the whole page held the hub for most of a minute on a megabyte of tags left open.
function inScript(html: string): string | null {
  let at = 0
  for (;;) {
    const mark = html.indexOf('data-vk-briefing', at)
    const end = mark < 0 ? -1 : html.indexOf('>', mark)
    if (end < 0) return null
    const from = html.slice(at, mark).lastIndexOf('<')
    if (from >= 0 && TAG.test(html.slice(at + from, end + 1))) {
      const close = /<\/script/gi
      close.lastIndex = end + 1
      const to = close.exec(html)?.index
      return to === undefined ? null : html.slice(end + 1, to)
    }
    at = end + 1
  }
}

export class WorkspaceForms {
  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  /** The form a page holds, or null: a Briefing's own page, or an agent's page with one in it. */
  static in(html: string): Briefing | null {
    const json = inScript(html)
    if (!json) return null
    try {
      const read = checkBriefing(JSON.parse(json))
      return 'briefing' in read && askItems(read.briefing).length ? read.briefing : null
    } catch {
      return null
    }
  }

  async init() {
    await this.db.execute('CREATE TABLE IF NOT EXISTS workspace_forms (thread TEXT NOT NULL, id TEXT NOT NULL, v INTEGER NOT NULL, briefing TEXT NOT NULL, asks INTEGER NOT NULL, owed INTEGER NOT NULL, state TEXT NOT NULL, why TEXT, at INTEGER NOT NULL, PRIMARY KEY (thread, id))')
    await this.db.execute('CREATE TABLE IF NOT EXISTS workspace_form_dismissals (user TEXT NOT NULL, thread TEXT NOT NULL, id TEXT NOT NULL, v INTEGER NOT NULL, PRIMARY KEY (user, thread, id))')
    await this.db.execute('CREATE TABLE IF NOT EXISTS workspace_forms_read (done INTEGER PRIMARY KEY)')
    this.reading = this.readKept().catch((error) => console.error('[forms]', error))
  }

  /** Resolves once the pages kept before this version were read for their forms. */
  reading: Promise<void> = Promise.resolve()

  // Once, behind the hub's start: the forms of pages published before the hub kept them.
  private async readKept() {
    if ((await this.db.execute('SELECT 1 FROM workspace_forms_read')).rows.length) return
    const pages = (await this.db.execute(`SELECT thread, id, v, at, attachment FROM workspace_items JOIN workspace_versions USING(thread,id,v) WHERE kind='html'
      AND NOT EXISTS(SELECT 1 FROM workspace_forms f WHERE f.thread=workspace_items.thread AND f.id=workspace_items.id)`)).rows
    for (const page of pages) {
      const form = await this.read(String(page['attachment']))
      if (form) await this.keep({ thread: String(page['thread']), id: String(page['id']), v: Number(page['v']), at: Number(page['at']), form, kept: true })
      await new Promise((resolve) => setImmediate(resolve))
    }
    await this.db.execute('INSERT OR IGNORE INTO workspace_forms_read VALUES (1)')
  }

  /** The form in a kept page's file. */
  async read(attachment: string): Promise<Briefing | null> {
    const file = await this.hub.store.getAttachment(attachment)
    if (!file || file.size > LIMIT) return null
    return WorkspaceForms.in(await fs.promises.readFile(path.join(this.hub.options.paths.attachments, file.id, file.filename), 'utf8').catch(() => ''))
  }

  // An item's newest version: the form in it waits, unless every question of it was answered or skipped in a send
  // before (an agent brings its page up to date), or there is none now. `kept`: read after the fact; never over a newer one.
  async keep({ thread, id, v, at, form, kept = false }: { thread: string; id: string; v: number; at: number; form: Briefing | null; kept?: boolean }) {
    if (!form) {
      const gone = (await this.db.execute({ sql: 'DELETE FROM workspace_forms WHERE thread=? AND id=? AND v<=?', args: [thread, id, v] })).rowsAffected
      if (gone) this.tell(thread, id)
      return
    }
    const was = (await this.db.execute({ sql: 'SELECT briefing FROM workspace_forms WHERE thread=? AND id=?', args: [thread, id] })).rows[0]
    const earlier = (await this.db.execute({ sql: 'SELECT picks FROM workspace_briefing_answers WHERE thread=? AND id=? AND briefing=? AND v<? ORDER BY v', args: [thread, id, form.id, v] })).rows
    const said = Object.assign({}, ...earlier.map((row) => JSON.parse(String(row['picks'])) as object)) as object
    const asks = askItems(form).length, owed = asks - Object.keys(carryPicks(form, said)).length
    await this.db.execute({
      sql: `INSERT INTO workspace_forms (thread,id,v,briefing,asks,owed,state,why,at) SELECT ?,?,?,?,?,?,?,NULL,? WHERE EXISTS(SELECT 1 FROM workspace_items WHERE thread=? AND id=? AND v=?)
        ON CONFLICT(thread,id) DO UPDATE SET v=excluded.v, briefing=excluded.briefing, asks=excluded.asks, owed=excluded.owed, state=excluded.state, why=NULL, at=excluded.at WHERE excluded.v>workspace_forms.v`,
      args: [thread, id, v, form.id, asks, owed, kept && at < FROM ? 'quiet' : 'open', at, thread, id, v],
    })
    this.tell(thread, id)
    if (!kept && String(was?.['briefing']) !== form.id) await this.hub.workspace.calls.left(thread, id, at)
  }

  /** A thread's forms by item, as this person has them. */
  async of(thread: string, userId: string): Promise<Map<string, ItemForm>> {
    const rows = (await this.db.execute({ sql: `SELECT ${COLUMNS} ${FROM_FORMS} WHERE f.thread=?`, args: [userId, thread] })).rows
    return new Map(rows.map((row) => [String(row['id']), {
      v: Number(row['v']), briefing: String(row['briefing']), asks: Number(row['asks']), owed: Number(row['owed']),
      state: row['sent'] ? 'sent' : (String(row['state']) as ItemForm['state']),
      ...(row['why'] && !row['sent'] ? { why: String(row['why']) as FormWhy } : {}), ...(row['dismissed'] ? { dismissed: true as const } : {}),
    }]))
  }

  /** What waits for this person: the open forms they may send and the emails they check, oldest first. */
  async open(userId: string, one?: { thread: string; id: string }): Promise<OpenForm[]> {
    const rows = (await this.db.execute({
      sql: `SELECT * FROM (SELECT ${COLUMNS} ${FROM_FORMS} WHERE f.state='open' AND f.owed>0 ${one ? 'AND f.thread=? AND f.id=?' : ''}) WHERE NOT sent AND NOT dismissed ORDER BY at, id`,
      args: [userId, ...(one ? [one.thread, one.id] : [])],
    })).rows
    const may = new Map<string, boolean>()
    for (const thread of new Set(rows.map((row) => String(row['thread'])))) may.set(thread, await this.maySend(userId, thread))
    const forms: OpenForm[] = rows.filter((row) => may.get(String(row['thread']))).map((row) => ({
      thread_id: String(row['thread']), id: String(row['id']), title: String(row['title']), machine: String(row['machine']), v: Number(row['v']),
      asks: Number(row['asks']), owed: Number(row['owed']), at: new Date(Number(row['at'])).toISOString(),
    }))
    return [...forms, ...(await this.hub.workspace.mail.open(userId, one))].sort((a, b) => a.at.localeCompare(b.at))
  }

  // Who a Send is taken from (workspace-items.ts currentAction).
  private async maySend(userId: string, thread: string) {
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { archived: true, locked: true } })
    if (!channel || channel.archived) return false
    for (const right of [P.READ_MESSAGE_HISTORY, this.hub.agentChats.right(thread), ...(channel.locked ? [P.MANAGE_THREADS] : [])]) if (!(await this.hub.access.can(userId, thread, right))) return false
    return true
  }

  /** Its agent says the form is no longer needed, was replaced, or waits again. */
  async settle(thread: string, id: string, body: Record<string, unknown>) {
    const state = body['state'] === 'open' || body['state'] === 'closed' ? body['state'] : null
    const why = body['why'] === undefined ? null : body['why'] === 'replaced' || body['why'] === 'not needed' ? body['why'] : undefined
    if (!state || why === undefined || (state === 'open' && why)) throw new HttpError(400, 'state is "open", or "closed" with why "replaced" or "not needed"')
    const row = (await this.db.execute({ sql: `SELECT ${COLUMNS} ${FROM_FORMS} WHERE f.thread=? AND f.id=?`, args: ['', thread, id] })).rows[0]
    if (!row) throw new HttpError(404, 'This item asks nothing')
    if (row['sent']) throw new HttpError(409, 'Its answers were already sent')
    await this.db.execute({ sql: 'UPDATE workspace_forms SET state=?, why=? WHERE thread=? AND id=? AND v=?', args: [state, why, thread, id, Number(row['v'])] })
    this.tell(thread, id)
    return { id, v: Number(row['v']), state, ...(why && { why }) }
  }

  /** This person dismisses the version he has, or takes that back. A newer version waits again. */
  async dismiss(thread: string, id: string, userId: string, body: Record<string, unknown>) {
    const v = Number.isSafeInteger(body['v']) && (body['v'] as number) > 0 ? (body['v'] as number) : null
    if (v === null || typeof body['dismissed'] !== 'boolean') throw new HttpError(400, 'Give v and dismissed, true or false')
    const row = (await this.db.execute({ sql: 'SELECT v FROM workspace_forms WHERE thread=? AND id=?', args: [thread, id] })).rows[0]
    if (!row) throw new HttpError(404, 'This item asks nothing')
    if (Number(row['v']) !== v) throw new HttpError(409, 'There is a newer version of this form')
    await this.db.execute(body['dismissed']
      ? { sql: 'INSERT INTO workspace_form_dismissals (user,thread,id,v) VALUES (?,?,?,?) ON CONFLICT(user,thread,id) DO UPDATE SET v=excluded.v', args: [userId, thread, id, v] }
      : { sql: 'DELETE FROM workspace_form_dismissals WHERE user=? AND thread=? AND id=? AND v=?', args: [userId, thread, id, v] })
    this.tell(thread, id, userId)
    return { id, v, dismissed: body['dismissed'] }
  }

  /** Each reader hears whether this form waits for them: its row, or null. */
  tell(thread: string, id: string, userId?: string) {
    this.hub.events.send('WORKSPACE_FORM', { thread_id: thread, id, form: null }, {
      channelId: thread, history: true, ...(userId && { users: new Set([userId]) }),
      shape: async (reader: string) => ({ thread_id: thread, id, form: (await this.open(reader, { thread, id }))[0] ?? null }),
    })
  }

  /** An item, or a whole thread, is gone: its form waits for nobody, and its readers hear so. */
  async gone(thread: string, id?: string) {
    const had = id !== undefined && (await this.db.execute({ sql: 'SELECT 1 FROM workspace_forms WHERE thread=? AND id=?', args: [thread, id] })).rows.length > 0
    for (const table of ['workspace_forms', 'workspace_form_dismissals']) await this.db.execute({ sql: `DELETE FROM ${table} WHERE thread=?${id === undefined ? '' : ' AND id=?'}`, args: id === undefined ? [thread] : [thread, id] })
    if (had) this.tell(thread, id)
  }
}
