// The Workspace's items (docs/workspace-items.md): what an agent puts beside a thread for its
// reader to open. A thread holds any number of items, each with a stable id, a kind (a page the
// agent wrote, or a document: Markdown, PDF, image, CSV, JSON, audio, video) and every version it
// has had. A machine's hub bot publishes a version by sending the file; readers get the list, an
// event on each change, and a signed link to each version's file. No limit on size, versions or
// items (the file is streamed to disk like any upload).

import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { generateSnowflake } from 'discord-digital-twin/src'
import { P } from './access.ts'
import { askedRange } from './attachments.ts'
import { HttpError } from './auth.ts'
import { overLink } from './first-page.ts'
import type { Hub } from './hub.ts'
import type { InStatement } from './sqlite.ts'
import { encodedRuns, maskSecrets } from './mask-secrets.ts'
import { pageSecrets, textSecrets } from './page-secrets.ts'
import { PageAddress } from './page-address.ts'
import { WorkspaceSites, type SiteInfo } from './workspace-sites.ts'
import { FormCalls } from './form-calls.ts'
import { WorkspaceForms, type ItemForm } from './workspace-forms.ts'
import { MAIL_KIND, MAIL_LIMIT, WorkspaceMail } from './workspace-mail.ts'
import type { ItemMail } from './form-types.ts'
import { readJson } from './http.ts'
import { packedFile } from './static.ts'
import { asLook } from './page-parts.ts'
import { signed } from './page-sign.ts'
import { askItems, BRIEFING_CAPS, briefingPage, checkBriefing, type Answer, type Picks } from './briefing.ts'
import { give } from './let-go.ts'

export const WORKSPACE_FEATURE = 'workspace-items'
export const SITES_FEATURE = 'workspace-sites'
// Briefings: x-ws-kind briefing publishes one from JSON, and a page's Send is kept (docs/briefing.md).
export const BRIEFING_FEATURE = 'workspace-briefing'
export const ITEM_KINDS = ['html', 'doc', 'site', MAIL_KIND] as const
export type ItemKind = (typeof ITEM_KINDS)[number]
// A Briefing published as JSON (docs/briefing.md) is kept as the page that draws it.
const BRIEFING_KIND = 'briefing'
// Several things compared (docs/compare.md) come as their page, under a name of their own: a hub whose kit cannot draw them has no such kind.
const COMPARE_KIND = 'compare'
// A Briefing's JSON, pictures inlined, is read whole into memory to be checked.
const BRIEFING_LIMIT = 64 * 1024 * 1024
// What a Briefing's Send carries: the picks, the answers and the words for them.
const SEND_LIMIT = 256 * 1024
const TEXT_LIMIT = 64 * 1024
const BRIEFING_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
// What was sent from a Briefing on a page: one send per version and Briefing.
export type SentAnswers = { v: number; briefing: string; picks: Picks; answers: Answer[]; text: string; user_id: string; at: string }
// page_url (pages only): the version shown live, for a sandboxed frame: a path on the hub's
// workspace_origin. url: the file itself, as a download.
export type ItemVersion = { v: number; at: string; size: number; content_type: string; filename: string; url: string; page_url?: string }
export type WorkspaceItem = { id: string; kind: ItemKind; title: string; v: number; machine: string; updated_at: string; versions: ItemVersion[]; seen_v: number | null; site?: SiteInfo | null; answers?: SentAnswers[]; form?: ItemForm; mail?: ItemMail }

const ITEM_ID = /^[a-z0-9][a-z0-9-]{0,31}$/
const ACTION_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/
// What a page asked its agent to do stays readable to the bot this long after the click.
const ACTION_TTL_MS = 10 * 60_000
export const ACTION_PREFIX = 'ws:'
type Action = { thread: string; item: string; v: number; attachment: string; name: string; data: unknown; user: string; machine: string; at: number; /** His decision on an email, taken in an archived thread too. */ mail?: true }
// What each kind may be. A page is one self-contained HTML file.
const DOC_TYPES = /^(text\/(markdown|plain|csv)|application\/(pdf|json)|image\/(png|jpeg|gif|webp)|audio\/[\w.+-]+|video\/[\w.+-]+)$/
const EXTENSIONS: Record<string, string> = { 'text/html': 'html', 'text/markdown': 'md', 'text/plain': 'txt', 'text/csv': 'csv', 'application/pdf': 'pdf', 'application/json': 'json', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/wave': 'wav', 'video/quicktime': 'mov', 'video/mpeg': 'mpg', 'video/x-matroska': 'mkv', 'video/x-msvideo': 'avi' }
// The ending he downloads it with. A sound or a film not named above has its type's own name where that is an ending of
// one: the type is the sender's word, and `video/exe` is none.
const PLAYED = new Set(['wav', 'ogg', 'ogv', 'webm', 'mp4', 'm4a', 'm4v', 'mp3', 'aac', 'flac', 'opus', 'amr', 'aiff', 'midi'])
const extension = (type: string) => {
  const own = /^(?:audio|video)\/(?:x-)?([a-z0-9]+)$/.exec(type)?.[1]
  return EXTENSIONS[type] ?? (own && PLAYED.has(own) ? own : 'bin')
}
// Text is read for pasted secrets before it is kept; larger text is read in pieces.
const TEXT = /^(text\/|application\/json$)/
const SCAN_PIECE = 4 * 1024 * 1024, PAGE_PIECE = 64 * 1024 * 1024
// The margin of a piece that the next or previous piece judges instead (the pieces overlap by 4 KB).
const EDGE = 1024
// line 12 beside "apiKey", line 40 and 3 more
const inWords = (places: Array<{ line: number; name: string }>) => {
  const said = [...new Set(places.map(({ line, name }) => `line ${line}${name && ` beside "${name}"`}`))], shown = said.slice(0, 5)
  return shown.join(', ') + (said.length > 5 ? ` and ${said.length - 5} more` : '')
}

const KIT_TYPES: Record<string, string> = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml' }
// The desktop and phone apps' own page origins (their built-in UI frames the page).
const APP_ORIGINS = ['hub:', 'http://hub.localhost', 'https://hub.localhost']
// The same signed link, shown as a page instead of downloaded.
const pageUrl = (url: string) => url.replace('/attachments/', '/w/')

const bad = (message: string): never => {
  throw new HttpError(400, message)
}

// What he looked at on one of his devices he has looked at on all; a device without a person is the owner's.
const MINE = 'SELECT id FROM devices WHERE user_id = ? OR (user_id IS NULL AND ?)'

export class WorkspaceItems {
  // Actions a reader's page sent, by their id, until the bot has read them (memory only: after a
  // restart nobody waits for the answer, and the click's interaction has expired).
  private actions = new Map<string, Action>()
  // Briefing sends on their way to the agent, so a second Send of the same one waits its turn.
  private sending = new Set<string>()

  readonly sites: WorkspaceSites
  readonly pages: PageAddress
  readonly forms: WorkspaceForms
  readonly calls: FormCalls
  readonly mail: WorkspaceMail

  constructor(private readonly hub: Hub) {
    this.sites = new WorkspaceSites(hub)
    this.pages = new PageAddress(hub)
    this.forms = new WorkspaceForms(hub)
    this.calls = new FormCalls(hub)
    this.mail = new WorkspaceMail(hub)
  }

  // The origin pages and the kit are served from, as a prefix for page_url and /kit/. Empty: the
  // hub's own origin (pages are origin-less there through their sandbox policy).
  readonly origin = ''

  private get db() {
    return this.hub.store.db
  }

  async init() {
    await this.sites.init()
    await this.db.execute('CREATE TABLE IF NOT EXISTS workspace_items (thread TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, machine TEXT NOT NULL, v INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (thread, id))')
    await this.db.execute('CREATE TABLE IF NOT EXISTS workspace_versions (thread TEXT NOT NULL, id TEXT NOT NULL, v INTEGER NOT NULL, attachment TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (thread, id, v))')
    await this.db.execute('CREATE TABLE IF NOT EXISTS workspace_seen (device TEXT NOT NULL, thread TEXT NOT NULL, id TEXT NOT NULL, v INTEGER NOT NULL, PRIMARY KEY (device, thread, id))')
    // shown_v: the version the agent last asked him to look at (one card per version).
    if (!(await this.db.execute('PRAGMA table_info(workspace_items)')).rows.some((r) => r['name'] === 'shown_v')) await this.db.execute('ALTER TABLE workspace_items ADD COLUMN shown_v INTEGER NOT NULL DEFAULT 0')
    // A Briefing's answers once its agent took them: one row per version and Briefing.
    await this.db.execute('CREATE TABLE IF NOT EXISTS workspace_briefing_answers (thread TEXT NOT NULL, id TEXT NOT NULL, v INTEGER NOT NULL, briefing TEXT NOT NULL, user TEXT NOT NULL, picks TEXT NOT NULL, answers TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (thread, id, v, briefing))')
    await this.forms.init()
    await this.mail.init()
    await this.calls.init()
  }

  // A thread's items, newest change first, each with all its versions, for one device.
  async read(thread: string, device: string, viewer?: string): Promise<{ thread_id: string; items: WorkspaceItem[] }> {
    const items = (await this.db.execute({ sql: 'SELECT id, kind, title, machine, v, updated_at FROM workspace_items WHERE thread = ? ORDER BY updated_at DESC, id', args: [thread] })).rows
    if (items.length === 0) return { thread_id: thread, items: [] }
    const versions = (await this.db.execute({ sql: 'SELECT id, v, attachment, at FROM workspace_versions WHERE thread = ? ORDER BY v', args: [thread] })).rows
    const owner = viewer === this.hub.options.config.ownerUserId ? 1 : 0
    const seen = new Map((await this.db.execute({ sql: `SELECT id, MAX(v) AS v FROM workspace_seen WHERE thread = ? AND (device = ? OR device IN (${MINE})) GROUP BY id`, args: [thread, device, viewer ?? '', owner] })).rows.map((r) => [String(r['id']), Number(r['v'])]))
    const sent = viewer
      ? (await this.db.execute({ sql: 'SELECT id, v, briefing, user, picks, answers, text, at FROM workspace_briefing_answers WHERE thread = ? AND user = ? ORDER BY v, at', args: [thread, viewer] })).rows : []
    const forms = viewer ? await this.forms.of(thread, viewer) : new Map<string, ItemForm>()
    const mails = await this.mail.of(thread)
    const out: WorkspaceItem[] = []
    for (const item of items) {
      const id = String(item['id'])
      const list: ItemVersion[] = []
      for (const version of versions.filter((r) => String(r['id']) === id)) {
        const file = await this.hub.store.getAttachment(String(version['attachment']))
        if (!file) continue
        const url = this.hub.attachments.url(file.id, file.filename)
        list.push({ v: Number(version['v']), at: new Date(Number(version['at'])).toISOString(), size: file.size, content_type: file.contentType, filename: file.filename, url, ...(file.contentType === 'text/html' && { page_url: pageUrl(url.slice(url.indexOf('/attachments/'))) }) })
      }
      out.push({ id, kind: String(item['kind']) as ItemKind, title: String(item['title']), v: Number(item['v']), machine: String(item['machine']), updated_at: new Date(Number(item['updated_at'])).toISOString(), versions: list, seen_v: seen.get(id) ?? null, ...(item['kind'] === 'site' && { site: await this.sites.of(thread, id) }), ...answersOf(sent, id), ...(forms.has(id) && { form: forms.get(id)! }), ...(mails.has(id) && { mail: mails.get(id)! }) })
    }
    if (viewer && !(await this.hub.access.can(viewer, thread, P.READ_MESSAGE_HISTORY))) throw new HttpError(403, 'Workspace no longer visible')
    return { thread_id: thread, items: out }
  }

  /** Whether this person looked at this version, on any of his devices. */
  async looked(userId: string, thread: string, id: string, v: number): Promise<boolean> {
    return (await this.db.execute({ sql: `SELECT 1 FROM workspace_seen WHERE thread = ? AND id = ? AND v >= ? AND device IN (${MINE})`, args: [thread, id, v, userId, userId === this.hub.options.config.ownerUserId ? 1 : 0] })).rows.length > 0
  }

  /** An item's title and newest version, or null when the thread has none of that id. */
  async named(thread: string, id: string): Promise<{ title: string; v: number } | null> {
    const row = (await this.db.execute({ sql: 'SELECT title, v FROM workspace_items WHERE thread = ? AND id = ?', args: [thread, id] })).rows[0]
    return row ? { title: String(row['title']), v: Number(row['v']) } : null
  }

  // The newest version he has looked at, kept by the device it was on; his other devices hear of it. Never goes back.
  async seen(thread: string, id: string, device: string, userId: string, value: unknown) {
    const v = Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : bad('v must be a version number')
    const item = (await this.db.execute({ sql: 'SELECT v FROM workspace_items WHERE thread = ? AND id = ?', args: [thread, id] })).rows[0]
    if (!item) throw new HttpError(404, 'Unknown item')
    if (v > Number(item['v'])) bad('That version does not exist')
    await this.db.execute({ sql: 'INSERT INTO workspace_seen (device, thread, id, v) VALUES (?, ?, ?, ?) ON CONFLICT(device, thread, id) DO UPDATE SET v = MAX(v, excluded.v)', args: [device, thread, id, v] })
    this.hub.events.send('WORKSPACE_SEEN', { thread_id: thread, id, v }, { userId, channelId: thread })
    return { id, seen_v: v }
  }

  // A page asks its agent for something (a button a page drew): checked here, kept under an id,
  // and clicked to the item's machine as `ws:<item>:<v>:<id>`. The bot reads what was asked with
  // GET /hub/workspace/:thread/actions/:id. Only the newest version of an item can ask.
  // `mail`: the owner's decision on an email draft (workspace-mail.ts), which no page can ask for.
  async action(thread: string, id: string, userId: string, body: Record<string, unknown>, mail = false) {
    const item = (await this.db.execute({ sql: 'SELECT kind, machine, v, attachment FROM workspace_items JOIN workspace_versions USING(thread,id,v) WHERE thread = ? AND id = ?', args: [thread, id] })).rows[0]
    if (!item || (item['kind'] === MAIL_KIND) !== mail) throw new HttpError(404, 'Unknown item')
    const v = Number.isSafeInteger(body['v']) ? (body['v'] as number) : bad('v must be a version number')
    if (v !== Number(item['v'])) throw new HttpError(409, 'This version is no longer the newest: open the newest and try again')
    // A closed item can be published again under the same name and version.
    if (body['attachment'] !== undefined && body['attachment'] !== String(item['attachment'])) throw new HttpError(409, 'This page has been replaced. Open the newest page.')
    const name = mail ? MAIL_KIND : typeof body['name'] === 'string' && ACTION_NAME.test(body['name']) ? body['name'] : bad('name is 1 to 32 of a-z, 0-9, - and _')
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { archived: true } })
    if (channel?.archived && !mail) throw new HttpError(409, 'This thread is archived')
    // A Briefing's Send: kept once its agent takes it, and only once per version.
    const machine = String(item['machine']).toLowerCase()
    const target = await this.hub.boards.pressedOn(thread)
    if (!target) throw new HttpError(409, 'The agent has no message in this thread')
    const action: Action = { thread, item: id, v, attachment: String(item['attachment']), name, data: body['data'] ?? null, user: userId, machine, at: performance.now(), ...(mail && { mail }) }
    if (!(await this.currentAction(action))) throw new HttpError(409, 'Open the current page before sending')
    const answers = name === BRIEFING_KIND ? await this.checkSend(thread, id, v, body['data']) : null
    // Last: from here on the draft stands as he decided, until `back`.
    const press = mail ? await this.mail.press(thread, id, userId, body) : null
    if (press) action.data = press.data
    for (const [key, kept] of this.actions) if (performance.now() - kept.at > ACTION_TTL_MS) this.actions.delete(key)
    const actionId = crypto.randomBytes(9).toString('base64url')
    this.actions.set(actionId, action)
    let active = true
    return {
      customId: `${ACTION_PREFIX}${id}:${v}:${actionId}`,
      messageId: target.id,
      back: press?.back,
      forget: () => {
        if (!active) return
        active = false
        this.actions.delete(actionId)
        if (answers) this.sending.delete(answers.key)
      },
      // The agent took it: a Briefing's answers are kept, and its readers hear of them.
      taken: async (): Promise<SentAnswers | null> => {
        if (!active) throw new HttpError(409, 'Action no longer active')
        active = false
        if (!answers) return null
        try { return await this.keepAnswers(thread, id, v, answers, userId, action.attachment) }
        finally { this.sending.delete(answers.key) }
      },
    }
  }

  private async currentAction(action: Action) {
    if (!(await this.hub.access.can(action.user, action.thread, this.hub.agentChats.right(action.thread)))) return false
    if (action.name === BRIEFING_KIND && !(await this.hub.access.can(action.user, action.thread, P.READ_MESSAGE_HISTORY))) return false
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: action.thread }, select: { archived: true, locked: true } })
    if (!channel || (channel.archived && !action.mail)) return false
    if (channel.locked && !(await this.hub.access.can(action.user, action.thread, P.MANAGE_THREADS))) return false
    const current = await this.db.execute({ sql: 'SELECT 1 FROM workspace_items JOIN workspace_versions USING(thread,id,v) WHERE thread=? AND id=? AND v=? AND attachment=? AND lower(machine)=?', args: [action.thread, action.item, action.v, action.attachment, action.machine] })
    return current.rows.length > 0
  }

  /** What the hub keeps with an item changed, not the item: its readers read it again. */
  async touched(thread: string, id: string) {
    const item = (await this.db.execute({ sql: 'SELECT kind, title, machine, v, updated_at FROM workspace_items WHERE thread = ? AND id = ?', args: [thread, id] })).rows[0]
    if (item) this.hub.events.send('WORKSPACE_ITEM', { thread_id: thread, id, kind: String(item['kind']), title: String(item['title']), v: Number(item['v']), machine: String(item['machine']), updated_at: new Date(Number(item['updated_at'])).toISOString() }, { channelId: thread, history: true })
  }

  // A Briefing's answers, kept once per version: the page shows them as sent and sends no more.
  private async keepAnswers(thread: string, id: string, v: number, answers: { briefing: string; picks: Picks; answers: Answer[]; text: string }, userId: string, attachment: string): Promise<SentAnswers> {
    const at = Date.now()
    const saved = await this.db.execute({ sql: 'INSERT OR IGNORE INTO workspace_briefing_answers (thread, id, v, briefing, user, picks, answers, text, at) SELECT thread,id,v,?,?,?,?,?,? FROM workspace_versions WHERE thread=? AND id=? AND v=? AND attachment=?', args: [answers.briefing, userId, JSON.stringify(answers.picks), JSON.stringify(answers.answers), answers.text, at, thread, id, v, attachment] })
    if (!saved.rowsAffected) throw new HttpError(409, 'Answers already sent or page closed')
    this.forms.tell(thread, id)
    await this.touched(thread, id)
    return { v, briefing: answers.briefing, picks: answers.picks, answers: answers.answers, text: answers.text, user_id: userId, at: new Date(at).toISOString() }
  }

  // What a Briefing's Send carries: {briefing, picks, answers, text}. The page's own Briefing is not
  // known here (a page is the agent's file), so the app checks the picks against it and words them
  // (src/briefing.ts); the hub keeps them whole, once per version and Briefing.
  private async checkSend(thread: string, id: string, v: number, data: unknown) {
    const d = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : bad('A Briefing sends {briefing, picks, answers, text}')
    const briefing = typeof d['briefing'] === 'string' && BRIEFING_ID.test(d['briefing']) ? d['briefing'] : bad('briefing is the Briefing id')
    const picks = d['picks'] && typeof d['picks'] === 'object' && !Array.isArray(d['picks']) ? (d['picks'] as Picks) : bad('picks are an object of item id to pick')
    // Every item that asks, with its title, state and answer (the skill's shape): none may be left out.
    const answers = Array.isArray(d['answers']) && d['answers'].length && d['answers'].length <= BRIEFING_CAPS.items ? (d['answers'] as Answer[]) : bad('answers lists every item that asks, with its title, state and answer')
    if (Buffer.byteLength(JSON.stringify([picks, answers])) > SEND_LIMIT) bad('The answers are too long')
    const text = typeof d['text'] === 'string' && d['text'].trim() && d['text'].length <= TEXT_LIMIT ? d['text'] : bad('text is the answers in words')
    const key = `${thread}\0${id}\0${v}\0${briefing}`
    if (this.sending.has(key)) throw new HttpError(409, 'These answers are on their way to the agent')
    // Claim before the first asynchronous read and hold through the durable insert.
    this.sending.add(key)
    try {
      const kept = await this.db.execute({ sql: 'SELECT 1 FROM workspace_briefing_answers WHERE thread = ? AND id = ? AND v = ? AND briefing = ?', args: [thread, id, v, briefing] })
      if (kept.rows.length) throw new HttpError(409, 'Answers were already sent from this version')
    } catch (error) { this.sending.delete(key); throw error }
    return { key, briefing, picks, answers, text }
  }

  /** The machine a page's action goes to (twin: interactionAudience). */
  clickAudience(thread: string, customId: string | undefined) {
    if (!customId?.startsWith(ACTION_PREFIX)) return undefined
    const action = this.actions.get(customId.split(':')[3] ?? '')
    return action && action.thread === thread ? action.machine : null
  }

  // A thread is gone: its items and their files go with it.
  async removed(thread: string) {
    const files = (await this.db.execute({ sql: 'SELECT attachment FROM workspace_versions WHERE thread = ?', args: [thread] })).rows.map((r) => String(r['attachment']))
    for (const table of ['workspace_items', 'workspace_versions', 'workspace_seen', 'workspace_briefing_answers']) await this.db.execute({ sql: `DELETE FROM ${table} WHERE thread = ?`, args: [thread] })
    for (const file of files) await this.drop(file)
    await this.sites.removed(thread)
    await this.forms.gone(thread)
    for (const file of await this.mail.gone(thread)) await this.drop(file)
  }

  private async drop(attachment: string) {
    await this.db.execute({ sql: 'DELETE FROM attachments WHERE id = ?', args: [attachment] })
    await fs.promises.rm(path.join(this.hub.options.paths.attachments, attachment), { recursive: true, force: true })
  }

  // A document the hub itself keeps for a thread (a Board as text), as its machine's own item. Dated
  // when it was written, not now; the devices in `seen` had read it. `after`: the file of the hub's own
  // version before this one, `note` what the caller writes down of it, in the same step: without its file
  // on record the hub would take its own document for the machine's. An item the machine published under
  // the same id is the machine's: false.
  async keep(doc: { thread: string; id: string; title: string; machine: string; text: string; at: number; seen: string[]; after: string | null; note: (file: string) => InStatement }): Promise<boolean> {
    const { thread, id, title, machine, at } = doc
    const before = (await this.db.execute({ sql: 'SELECT v, attachment FROM workspace_items LEFT JOIN workspace_versions USING(thread,id,v) WHERE thread = ? AND id = ?', args: [thread, id] })).rows[0]
    // A site has no file.
    if (before && (!before['attachment'] || before['attachment'] !== doc.after)) return false
    const file = await this.hub.attachments.save({ id: generateSnowflake(), filename: `${id}.md`, contentType: 'text/markdown', data: Buffer.from(doc.text), uploadedBy: `workspace:${thread}` })
    const v = Number(before?.['v'] ?? 0) + 1
    await this.db.batch([
      { sql: "INSERT INTO workspace_items (thread, id, kind, title, machine, v, updated_at) VALUES (?, ?, 'doc', ?, ?, ?, ?) ON CONFLICT(thread, id) DO UPDATE SET title = excluded.title, v = excluded.v, updated_at = excluded.updated_at", args: [thread, id, title, machine, v, at] },
      { sql: 'INSERT INTO workspace_versions (thread, id, v, attachment, at) VALUES (?, ?, ?, ?, ?)', args: [thread, id, v, file.id, at] },
      ...doc.seen.map((device) => ({ sql: 'INSERT INTO workspace_seen (device, thread, id, v) VALUES (?, ?, ?, ?) ON CONFLICT(device, thread, id) DO UPDATE SET v = excluded.v', args: [device, thread, id, v] })),
      doc.note(file.id),
    ], 'write')
    await this.announce({ thread, id, kind: 'doc', title, v, machine, at, show: false })
    return true
  }

  // The hub's own document goes with what it was made from; an item the machine put in its place stays.
  async unkeep(thread: string, id: string, attachment: string) {
    const now = (await this.db.execute({ sql: 'SELECT attachment FROM workspace_items JOIN workspace_versions USING(thread,id,v) WHERE thread = ? AND id = ?', args: [thread, id] })).rows[0]
    if (now && String(now['attachment']) === attachment) await this.close(thread, id)
  }

  private async close(thread: string, id: string) {
    const files = (await this.db.execute({ sql: 'SELECT attachment FROM workspace_versions WHERE thread = ? AND id = ?', args: [thread, id] })).rows.map((r) => String(r['attachment']))
    for (const table of ['workspace_items', 'workspace_versions', 'workspace_seen', 'workspace_briefing_answers']) await this.db.execute({ sql: `DELETE FROM ${table} WHERE thread = ? AND id = ?`, args: [thread, id] })
    for (const file of files) await this.drop(file)
    await this.sites.close(thread, id)
    await this.forms.gone(thread, id)
    for (const file of await this.mail.gone(thread, id)) await this.drop(file)
    this.hub.events.send('WORKSPACE_ITEM_CLOSED', { thread_id: thread, id }, { channelId: thread, history: true })
  }

  // A machine's hub bot: PUT /hub/workspace/:thread/items/:id with the file as the body publishes a
  // version; DELETE closes the item. Only for a thread in its servers, and never another machine's
  // session.
  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const asked = /^\/hub\/workspace\/(\d{1,20})\/actions\/([A-Za-z0-9_-]{1,32})$/.exec(pathname)
    if (asked) {
      if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed')
      const action = this.actions.get(asked[2]!)
      if (!action || action.thread !== asked[1] || action.machine !== machine.toLowerCase() || performance.now() - action.at > ACTION_TTL_MS) throw new HttpError(404, 'Unknown action')
      const user = await this.hub.twin.prisma.user.findUnique({ where: { id: action.user }, select: { id: true, username: true, globalName: true } })
      if (!user || !(await this.currentAction(action)) || this.actions.get(asked[2]!) !== action) throw new HttpError(404, 'Unknown action')
      return { item: action.item, v: action.v, name: action.name, data: action.data, user: { id: action.user, name: user?.globalName || user?.username || 'user' } }
    }
    // PUT .../items/:id/answers: the Briefing was answered on the other chat (Discord), whose bot already
    // gave the answers to the agent. Kept as sent, once per version, so the page offers no second Send;
    // nothing is clicked to the agent. {v, briefing, picks, answers, text, user_id}; 409 once kept.
    const elsewhere = /^\/hub\/workspace\/(\d{1,20})\/items\/([^/]+)\/answers$/.exec(pathname)
    if (elsewhere) {
      if (req.method !== 'PUT') throw new HttpError(405, 'Method not allowed')
      const thread = elsewhere[1]!, id = elsewhere[2]!
      const row = (await this.db.execute({ sql: 'SELECT machine, v, attachment FROM workspace_items JOIN workspace_versions USING(thread,id,v) WHERE thread = ? AND id = ?', args: [thread, id] })).rows[0]
      // Another machine's item is as unknown to this one as one that is not there.
      if (!row || String(row['machine']).toLowerCase() !== machine.toLowerCase()) { req.resume(); throw new HttpError(404, 'Unknown item') }
      const body = await readJson(req)
      const v = Number.isSafeInteger(body['v']) && (body['v'] as number) > 0 ? (body['v'] as number) : bad('v must be a version number')
      if (v !== Number(row['v'])) throw new HttpError(409, 'This version is no longer the newest')
      const userId = typeof body['user_id'] === 'string' && (await this.hub.twin.prisma.user.findUnique({ where: { id: body['user_id'] }, select: { id: true } })) ? body['user_id'] : bad('user_id is the person who answered')
      if (body['attachment'] !== undefined && body['attachment'] !== String(row['attachment'])) throw new HttpError(409, 'Page replaced')
      if (!(await this.currentAction({ thread, item: id, v, attachment: String(row['attachment']), name: BRIEFING_KIND, user: userId, machine: machine.toLowerCase(), data: null, at: performance.now() }))) throw new HttpError(403, 'Cannot record answers here')
      const answers = await this.checkSend(thread, id, v, body)
      try { return await this.keepAnswers(thread, id, v, answers, userId, String(row['attachment'])) }
      finally { this.sending.delete(answers.key) }
    }
    // POST .../items/:id/form: its agent says the form in it is no longer needed, was replaced, or waits again.
    const form = /^\/hub\/workspace\/(\d{1,20})\/items\/([^/]+)\/form$/.exec(pathname)
    if (form) {
      if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
      const row = (await this.db.execute({ sql: 'SELECT machine FROM workspace_items WHERE thread = ? AND id = ?', args: [form[1]!, form[2]!] })).rows[0]
      // Another machine's item is as unknown to this one as one that is not there.
      if (!row || String(row['machine']).toLowerCase() !== machine.toLowerCase()) { req.resume(); throw new HttpError(404, 'Unknown item') }
      return this.forms.settle(form[1]!, form[2]!, await readJson(req))
    }
    // An email draft (workspace-mail.ts): GET .../email how it stands, POST .../email what became of it, POST
    // .../email/claim the one press that lets its machine send it.
    const mail = /^\/hub\/workspace\/(\d{1,20})\/items\/([^/]+)\/email(\/claim)?$/.exec(pathname)
    if (mail) {
      if (req.method !== 'POST' && (req.method !== 'GET' || mail[3])) throw new HttpError(405, 'Method not allowed')
      const row = (await this.db.execute({ sql: 'SELECT machine FROM workspace_items WHERE thread = ? AND id = ?', args: [mail[1]!, mail[2]!] })).rows[0]
      if (!row || String(row['machine']).toLowerCase() !== machine.toLowerCase()) { req.resume(); throw new HttpError(404, 'Unknown item') }
      if (req.method === 'GET') return this.mail.status(mail[1]!, mail[2]!)
      const body = await readJson(req)
      return mail[3] ? this.mail.claim(mail[1]!, mail[2]!, body) : this.mail.report(mail[1]!, mail[2]!, body)
    }
    // POST .../items/:id/show: asks him to look at the version that is there, with no new version.
    const look = /^\/hub\/workspace\/(\d{1,20})\/items\/([^/]+)\/show$/.exec(pathname)
    if (look) {
      if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
      req.resume()
      const row = (await this.db.execute({ sql: 'SELECT kind, title, machine, v, updated_at FROM workspace_items WHERE thread = ? AND id = ?', args: [look[1]!, look[2]!] })).rows[0]
      // Another machine's item is as unknown to this one as one that is not there.
      if (!row || String(row['machine']).toLowerCase() !== machine.toLowerCase()) throw new HttpError(404, 'Unknown item')
      const archived = (await this.hub.twin.prisma.channel.findUnique({ where: { id: look[1]! }, select: { archived: true } }))?.archived
      if (archived) throw new HttpError(409, 'This thread is archived')
      const v = Number(row['v'])
      const card = await this.announce({ thread: look[1]!, id: look[2]!, kind: String(row['kind']) as ItemKind, title: String(row['title']), v, machine: String(row['machine']), at: Number(row['updated_at']), show: true })
      return { id: look[2]!, v, card }
    }
    const found = /^\/hub\/workspace\/(\d{1,20})\/items\/([^/]+)$/.exec(pathname)
    if (!found || (req.method !== 'PUT' && req.method !== 'DELETE')) throw new HttpError(404, 'Not found')
    const thread = found[1]!, id = found[2]!
    if (!ITEM_ID.test(id)) bad('An item id is 1 to 32 of a-z, 0-9 and -, starting with a letter or digit')
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { id: true, type: true, guildId: true, archived: true } })
    if (!channel || !this.hub.agentChats.has(channel) || !channel.guildId || !(await this.hub.machineInGuild(machine, channel.guildId))) throw new HttpError(404, 'Unknown thread')
    const owner = this.hub.sessions.summaryOf(thread)?.machine
    if (owner && owner.toLowerCase() !== machine.toLowerCase()) throw new HttpError(403, "This thread is another machine's")
    const before = (await this.db.execute({ sql: 'SELECT kind, title, machine, v FROM workspace_items WHERE thread = ? AND id = ?', args: [thread, id] })).rows[0]
    if (before && String(before['machine']).toLowerCase() !== machine.toLowerCase()) throw new HttpError(403, 'Another machine published this item')

    if (req.method === 'DELETE') {
      if (!before) throw new HttpError(404, 'Unknown item')
      await this.mail.refuseWhileOnItsWay(thread, id)
      await this.close(thread, id)
      return { id, closed: true }
    }

    if (channel.archived) throw new HttpError(409, 'This thread is archived')
    // A Briefing is a page made from its JSON: an item of kind html.
    const fromJson = req.headers['x-ws-kind'] === BRIEFING_KIND
    const kind = fromJson || req.headers['x-ws-kind'] === COMPARE_KIND ? 'html' : (ITEM_KINDS.find((k) => k === req.headers['x-ws-kind']) ?? (before ? (String(before['kind']) as ItemKind) : bad(`x-ws-kind must be one of ${[...ITEM_KINDS, BRIEFING_KIND, COMPARE_KIND].join(', ')}`)))
    if (before && before['kind'] !== kind) bad('An item keeps its kind: publish under another id')
    if (kind === 'site') return this.publishSite(req, thread, id, machine, before)
    if (kind === MAIL_KIND) return this.publishMail(req, thread, id, machine, before)
    const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
    if (fromJson ? type !== 'application/json' : kind === 'html' ? type !== 'text/html' : !DOC_TYPES.test(type)) bad(fromJson ? 'A Briefing is sent as JSON' : kind === 'html' ? 'A page is sent as text/html' : 'A document is Markdown, plain text, CSV, JSON, PDF, an image, audio or video')
    // Checked before anything is kept: a Briefing that is not one says why, and nothing changes.
    const checked = fromJson ? checkBriefing(await readJson(req, BRIEFING_LIMIT)) : null
    if (checked && 'invalid' in checked) bad(checked.invalid)
    const briefing = checked && 'briefing' in checked ? checked.briefing : null
    let title: string
    try {
      title = decodeURIComponent(String(req.headers['x-ws-title'] ?? '')).replace(/\s+/g, ' ').trim()
    } catch {
      title = bad('x-ws-title is not URI-encoded')
    }
    title ||= briefing?.title || (before ? String(before['title']) : id)
    if (maskSecrets(title) !== title) throw new HttpError(422, 'The title holds what looks like a secret')

    const file = briefing
      ? await this.hub.attachments.save({ id: generateSnowflake(), filename: `${id}.html`, contentType: 'text/html', data: Buffer.from(briefingPage(briefing, title)), uploadedBy: `workspace:${thread}` })
      : await this.hub.attachments.saveStream(req, { id: generateSnowflake(), filename: `${id}.${extension(type)}`, contentType: type, uploadedBy: `workspace:${thread}` })
    if (file.size === 0) {
      await this.drop(file.id)
      bad('The file is empty')
    }
    const kits = new Set<string>()
    const places = TEXT.test(type) || fromJson ? await this.secretPlaces(path.join(this.hub.options.paths.attachments, file.id, file.filename), type === 'text/html', kits) : []
    if (places.length) {
      await this.drop(file.id)
      // Refused whole: masking inside code or data would hand him a page that silently differs.
      throw new HttpError(422, `The file holds what looks like a secret (a key, token or password): ${inWords(places)}. Remove it and publish again.`)
    }
    const v = (before ? Number(before['v']) : 0) + 1
    const at = Date.now()
    await this.db.batch([
      { sql: 'INSERT INTO workspace_items (thread, id, kind, title, machine, v, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(thread, id) DO UPDATE SET title = excluded.title, v = excluded.v, updated_at = excluded.updated_at', args: [thread, id, kind, title, machine, v, at] },
      { sql: 'INSERT INTO workspace_versions (thread, id, v, attachment, at) VALUES (?, ?, ?, ?, ?)', args: [thread, id, v, file.id, at] },
    ], 'write')
    // Its films and large pictures are taken out now, not when he opens it.
    if (kind === 'html') void this.hub.attachments.pages.small(file)
    if (kind === 'html') await this.forms.keep({ thread, id, v, at, form: briefing ? (askItems(briefing).length ? briefing : null) : await this.forms.read(file.id) })
    const show = req.headers['x-ws-show'] === '1'
    await this.announce({ thread, id, kind, title, v, machine, at, show })
    const note = kind === 'html' && !briefing ? await this.kitNote(kits) : undefined
    return { id, v, url: file.url, ...(kind === 'html' && { page_url: pageUrl(file.url) }), ...(note && { note }) }
  }

  // An email draft: JSON {hash, mailbox, from, to, subject, text, attachments…}, as its machine will send it. It asks him to
  // look by itself, once per version.
  private async publishMail(req: http.IncomingMessage, thread: string, id: string, machine: string, before: Record<string, unknown> | undefined) {
    if (String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/json') bad('An email draft is sent as JSON')
    const { draft, files, hash } = this.mail.read(await readJson(req, MAIL_LIMIT))
    const words = [JSON.stringify(draft), draft.text, ...files.filter((f) => TEXT.test(f.type)).map((f) => f.data.toString('utf8'))]
    if (words.some((w) => maskSecrets(w) !== w)) throw new HttpError(422, 'The draft holds what looks like a secret (a key, token or password). Remove it and publish again.')
    const kept: string[] = []
    try {
      for (const file of files) kept.push((await this.mail.saveFile(thread, file)).id)
      const shown = { ...draft, files: files.map((f) => ({ name: f.name, size: f.data.length, content_type: f.type })) }
      const file = await this.hub.attachments.save({ id: generateSnowflake(), filename: `${id}.json`, contentType: 'application/json', data: Buffer.from(JSON.stringify(shown)), uploadedBy: `workspace:${thread}` })
      kept.push(file.id)
      const v = (before ? Number(before['v']) : 0) + 1, at = Date.now(), title = draft.subject.replace(/\s+/g, ' ').trim() || 'No subject'
      await this.db.batch([
        { sql: 'INSERT INTO workspace_items (thread, id, kind, title, machine, v, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(thread, id) DO UPDATE SET title = excluded.title, v = excluded.v, updated_at = excluded.updated_at', args: [thread, id, MAIL_KIND, title, machine, v, at] },
        { sql: 'INSERT INTO workspace_versions (thread, id, v, attachment, at) VALUES (?, ?, ?, ?, ?)', args: [thread, id, v, file.id, at] },
        ...this.mail.keep({ thread, id, v, at, hash, draft, files: kept.slice(0, -1) }),
      ], 'write', (read) => this.mail.replaceable(read, thread, id, v))
      this.forms.tell(thread, id)
      await this.announce({ thread, id, kind: MAIL_KIND, title, v, machine, at, show: true })
      if (!before) await this.calls.left(thread, id, at)
      return { id, v, hash, state: 'waiting' }
    } catch (error) {
      // Kept by then: only telling of it failed.
      if (!(await this.db.execute({ sql: 'SELECT 1 FROM workspace_versions WHERE attachment = ?', args: [kept.at(-1) ?? ''] })).rows.length) for (const file of kept) await this.drop(file)
      throw error
    }
  }

  // A site: JSON {port, path?, title?} instead of a file. Each publish is a new version of the item
  // (the port or path it points at may change); its hub link stays the same.
  private async publishSite(req: http.IncomingMessage, thread: string, id: string, machine: string, before: Record<string, unknown> | undefined) {
    const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
    if (type && type !== 'application/json') bad('A site is sent as JSON: {"port": 5173, "path": "/"}')
    const body = type ? await readJson(req) : (req.resume(), {} as Record<string, unknown>)
    let title = typeof body['title'] === 'string' ? body['title'].replace(/\s+/g, ' ').trim() : ''
    title ||= before ? String(before['title']) : id
    if (maskSecrets(title) !== title) throw new HttpError(422, 'The title holds what looks like a secret')
    if (body['port'] === undefined && before) {
      const kept = await this.sites.of(thread, id)
      if (kept) body['port'] = kept.port
    }
    const site = await this.sites.publish(thread, id, machine, body)
    const v = (before ? Number(before['v']) : 0) + 1
    const at = Date.now()
    await this.db.execute({ sql: 'INSERT INTO workspace_items (thread, id, kind, title, machine, v, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(thread, id) DO UPDATE SET title = excluded.title, v = excluded.v, updated_at = excluded.updated_at', args: [thread, id, 'site', title, machine, v, at] })
    await this.announce({ thread, id, kind: 'site', title, v, machine, at, show: req.headers['x-ws-show'] === '1', site })
    return { id, v, url: site.url, site }
  }

  // A site started or stopped answering: its readers hear it, nothing becomes unread.
  async siteChanged(thread: string, id: string, site: SiteInfo) {
    const row = (await this.db.execute({ sql: 'SELECT title, machine, v, updated_at FROM workspace_items WHERE thread = ? AND id = ?', args: [thread, id] })).rows[0]
    if (!row) return
    this.hub.events.send('WORKSPACE_ITEM', { thread_id: thread, id, kind: 'site', title: String(row['title']), v: Number(row['v']), machine: String(row['machine']), updated_at: new Date(Number(row['updated_at'])).toISOString(), site }, { channelId: thread, history: true })
  }

  // GET /w/:file/:name (a page, shown live; `?look`: as its small copy in a list shows it), .../frame (what the app writes a page into as it comes, page-frame.ts),
  // .../:n (a film or picture of that page, page-parts.ts) and /kit/... (the starter kit pages build on). Neither
  // takes a session: the page link is signed, and a sandboxed page has no cookies to send for the
  // kit. The network gate (the private listener or a proxy on loopback) has already passed.
  async serve(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
    // A page with no origin asks first when its request carries a header of its own: the kit is
    // public files, so the answer is yes to any.
    if (req.method === 'OPTIONS' && pathname.startsWith('/kit/')) return void res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, HEAD', 'access-control-allow-headers': '*', 'access-control-max-age': '86400' }).end()
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end()
    const plain = (status: number) => void res.writeHead(status, { 'content-type': 'text/plain', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }).end(status === 404 ? 'Not found' : '')
    const origins = this.hub.allowedOrigins
    if (pathname.startsWith('/kit/')) {
      const kit = path.join(this.hub.api.webDir, 'workspace-kit')
      const manifest = await this.kits()
      const [version = '', ...rest] = pathname.slice('/kit/'.length).split('/')
      const file = rest.join('/')
      if (!manifest) return plain(404)
      // The newest version, for a page that wants whatever is current. A kept page names its version.
      if (version === 'latest' && manifest.latest) return void res.writeHead(302, { location: `/kit/${manifest.latest}/${file}`, 'access-control-allow-origin': '*', 'cache-control': 'no-store' }).end()
      // Only what the manifest lists: no path is built from the request.
      if (!manifest.versions.find((v) => v.version === version)?.files.some((f) => f.path === file)) return plain(404)
      const from = path.join(kit, version, file)
      const [data, stat] = await Promise.all([fs.promises.readFile(from), fs.promises.stat(from)]).catch(() => [])
      if (!data || !stat) return plain(404)
      // A fix to a version is made in place, for the pages that name it and are never rebuilt. So a
      // device draws with the copy it kept and asks behind it whether that is still the file (the
      // tag is the file's own sum): unchanged, a 304 with no body; changed, the new file, which the
      // next open draws. With the hub out of reach the kept copy still draws the page.
      const etag = `"${crypto.createHash('sha256').update(data).digest('base64url').slice(0, 22)}"`
      const shared = {
        // A sandboxed page has no origin of its own, so fonts and modules need this. The kit is public files.
        'access-control-allow-origin': '*',
        'cross-origin-resource-policy': 'cross-origin',
        'x-content-type-options': 'nosniff',
        'cache-control': 'public, max-age=0, stale-while-revalidate=31536000',
        etag,
      }
      const held = String(req.headers['if-none-match'] ?? '').split(',').map((tag) => tag.trim().replace(/^W\//, ''))
      if (held.includes(etag) || held.includes('*')) return void res.writeHead(304, shared).end()
      const packed = await packedFile(req, from, stat)
      res.writeHead(200, { ...shared, 'content-type': KIT_TYPES[path.extname(file)] ?? 'application/octet-stream', 'content-length': data.length, ...packed.headers })
      return void res.end(req.method === 'HEAD' ? undefined : packed.body ?? data)
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const [, , id = '', rawName = '', of, ...more] = pathname.split('/')
    let filename = ''
    try { filename = decodeURIComponent(rawName) } catch { return plain(404) }
    const row = /^\d{1,20}$/.test(id) ? await this.hub.store.getAttachment(id) : null
    if (!row || row.filename !== filename || row.contentType !== 'text/html' || !row.uploadedBy.startsWith('workspace:') || !this.hub.attachments.verify(id, filename, url.searchParams.get('ex'), url.searchParams.get('hm'))) return overLink(req, res) || plain(404)
    if (more.length) return plain(404)
    const pages = this.hub.attachments.pages
    if (of !== undefined && of !== 'frame') {
      // Under the page's own signed link, so whoever may open the page may, and nobody else.
      const part = await pages.part(row, of)
      const size = part && (await fs.promises.stat(part.file).catch(() => null))?.size
      if (!part || !size) return plain(404)
      // A picture goes whole: its bytes become others once the hub has them smaller, and the two do not fit together.
      const whole = part.type.startsWith('image/'), range = whole ? null : askedRange(req.headers.range, size)
      if (range === 'none') return void res.writeHead(416, { 'content-range': `bytes */${size}` }).end()
      const [from, to] = range ?? [0, size - 1]
      res.writeHead(range ? 206 : 200, {
        'content-type': part.type,
        'content-length': to - from + 1,
        ...(!whole && { 'accept-ranges': 'bytes' }),
        ...(range && { 'content-range': `bytes ${from}-${to}/${size}` }),
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cross-origin-resource-policy': 'cross-origin',
        'cache-control': 'private, max-age=31536000, immutable',
      })
      if (req.method === 'HEAD') return void res.end()
      return give(fs.createReadStream(part.file, { start: from, end: to }), res)
    }
    const small = of ? null : await pages.small(row)
    const data = of ? await fs.promises.readFile(path.join(this.hub.api.webDir, 'page-frame.js'), 'utf8').then((lines) => Buffer.from(`<!doctype html><meta charset="utf-8"><title></title><script>${lines}</script>`), () => null)
      : small ? await fs.promises.readFile(small, 'utf8').then((text) => Buffer.from(signed(url.searchParams.has('look') ? asLook(text) : text, `ex=${url.searchParams.get('ex')}&hm=${url.searchParams.get('hm')}`)), () => null)
      : await fs.promises.readFile(path.join(this.hub.options.paths.attachments, id, filename)).catch(() => null)
    if (!data) return plain(404)
    const kits = origins.map((origin) => `${origin}/kit/`).join(' ')
    // Its own films and pictures, and no other page's. By name: WebKit gives a page with no origin no 'self'.
    const own = origins.map((origin) => `${origin}/w/${id}/`).join(' ')
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': data.length,
      // sandbox here, not only on the frame: opened in a tab the page still has no origin, so it
      // has no cookies, no storage and no way to act as the hub. No network at all: what a page
      // needs comes inline or from the kit. 'self' is the address the page was fetched from (a
      // sandboxed page has no origin, its policy still knows that address), so the kit loads by
      // path wherever the page is served, also through an app's own copy of this origin; nothing
      // else answers there for a page with no session.
      'content-security-policy': `sandbox allow-scripts allow-forms allow-modals; default-src 'none'; script-src 'self' 'unsafe-inline' blob: ${kits}; style-src 'self' 'unsafe-inline' ${kits}; img-src 'self' data: blob: ${own} ${kits}; font-src 'self' data: ${kits}; media-src data: blob: ${own} ${kits}; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${[...origins, ...APP_ORIGINS].join(' ')}`,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'cross-origin',
      // The frame's lines are the hub's own and change with it.
      'cache-control': of ? 'no-store' : 'private, max-age=31536000, immutable',
    })
    res.end(req.method === 'HEAD' ? undefined : data)
  }

  // Tells the thread's readers of a version. Asked to look (`show`): also one card in the chat for
  // that version, as a message of the agent's, so it sits where the agent said it and marks the
  // thread unread; once per version. Without it nothing is posted and nothing becomes unread. The
  // card's text reads on its own where the card is not drawn (Discord).
  private async announce(item: { thread: string; id: string; kind: ItemKind; title: string; v: number; machine: string; at: number; show: boolean; site?: SiteInfo }) {
    const { thread, id, kind, title, v, machine, at, show, site } = item
    this.hub.events.send('WORKSPACE_ITEM', { thread_id: thread, id, kind, title, v, machine, updated_at: new Date(at).toISOString(), ...(site && { site }), ...(show && { show: true }) }, { channelId: thread, history: true })
    if (!show) return false
    const first = (await this.db.execute({ sql: 'UPDATE workspace_items SET shown_v = ? WHERE thread = ? AND id = ? AND shown_v < ?', args: [v, thread, id, v] })).rowsAffected > 0
    if (first) {
      await this.hub.twin.simulateUserMessage({
        channelId: thread,
        userId: this.hub.options.config.botUserId,
        // An email's words and people stay out of the chat, its notifications and its copy on Discord.
        content: kind === MAIL_KIND ? 'An email draft waits for you' : `${kind === 'html' ? 'Page' : kind === 'site' ? 'Site' : 'Document'}: ${title}`,
        extra: { workspace: { item: id, v, kind, title: kind === MAIL_KIND ? 'Email draft' : title } },
      })
    }
    return first
  }

  // The versions of the starter kit this hub serves (web/workspace-kit/build.ts writes the list).
  private kits() {
    return fs.promises.readFile(path.join(this.hub.api.webDir, 'workspace-kit', 'manifest.json'), 'utf8').then((text) => JSON.parse(text) as { latest: string; versions: Array<{ version: string; files: Array<{ path: string }> }> }, () => null)
  }

  // A page that names an older kit, or none, is taken as it is. Its agent reads this in the answer and can do better. A
  // comparison is made for the agent from a small file: there is nothing in it to name otherwise.
  private async kitNote(named: Set<string>) {
    const latest = (await this.kits())?.latest
    if (!latest || named.has(latest) || named.has('compare.js')) return undefined
    if (named.has('latest')) return `This page loads /kit/latest/. Name /kit/${latest}/ instead, so that it stays drawn as you made it.`
    const [old] = named
    return old ? `This page loads /kit/${old}/. Name /kit/${latest}/ instead: plain HTML (tables, forms, folds, lists) looks like the app there, with no style of your own.`
      : `This page loads no kit. With /kit/${latest}/kit.css and kit.js plain HTML has the app's letters, colours and controls, in every theme.`
  }

  // Where the file holds what looks like a secret: its lines, each with the name beside it, never a value. Empty when there is none.
  private async secretPlaces(file: string, page: boolean, kits?: Set<string>) {
    const handle = await fs.promises.open(file, 'r')
    try {
      // A page is read whole when it can be: a script is code only when its beginning is in sight.
      const piece = Buffer.alloc(page ? Math.min((await handle.stat()).size + 1, PAGE_PIECE) : SCAN_PIECE)
      // Pieces overlap, so a secret across a boundary is still seen whole.
      const overlap = 4096
      let position = 0, lines = 1
      for (;;) {
        const { bytesRead } = await handle.read(piece, 0, piece.length, position)
        if (bytesRead === 0) return []
        const last = bytesRead < piece.length
        // Encoded data is blanked first (same length, so places stay), then only the middle is
        // judged: a piece may cut a base64 run short at either end, and that stub is judged whole
        // in the piece before or after, which overlaps it.
        const raw = piece.subarray(0, bytesRead).toString('utf8')
        for (const [, version, made] of raw.matchAll(/\/kit\/(v\d+|latest)\/(compare\.js)?/g)) kits?.add(made ?? version!)
        let text = '', from = 0
        for (const run of encodedRuns(raw)) {
          text += raw.slice(from, run.index) + ' '.repeat(run[0].length)
          from = run.index + run[0].length
        }
        text += raw.slice(from)
        const judged = text.slice(position === 0 ? 0 : EDGE, last ? text.length : text.length - EDGE)
        const places = page ? pageSecrets(judged) : textSecrets(judged)
        const linesTo = (at: number) => { let n = 0; for (let i = judged.indexOf('\n'); i >= 0 && i < at; i = judged.indexOf('\n', i + 1)) n++; return n }
        if (places.length) return places.map(({ at, name }) => ({ line: lines + linesTo(at), name }))
        if (last) return []
        lines += linesTo(judged.length - overlap + 2 * EDGE)
        position += bytesRead - overlap
      }
    } finally {
      await handle.close()
    }
  }
}

// An item's sent answers, oldest first, as the list gives them.
function answersOf(rows: Array<Record<string, unknown>>, id: string): { answers?: SentAnswers[] } {
  const mine = rows.filter((r) => String(r['id']) === id)
  if (!mine.length) return {}
  return { answers: mine.map((r) => ({ v: Number(r['v']), briefing: String(r['briefing']), picks: JSON.parse(String(r['picks'])) as Picks, answers: JSON.parse(String(r['answers'])) as Answer[], text: String(r['text']), user_id: String(r['user']), at: new Date(Number(r['at'])).toISOString() })) }
}
