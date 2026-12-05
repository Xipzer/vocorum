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
import { THREAD_TYPES } from './access.ts'
import { HttpError } from './auth.ts'
import type { Hub } from './hub.ts'
import { maskSecrets } from './workspace-board.ts'
import { WorkspaceSites, type SiteInfo } from './workspace-sites.ts'
import { readJson } from './http.ts'

export const WORKSPACE_FEATURE = 'workspace-items'
export const SITES_FEATURE = 'workspace-sites'
export const ITEM_KINDS = ['html', 'doc', 'site'] as const
export type ItemKind = (typeof ITEM_KINDS)[number]
// page_url (pages only): the version shown live, for a sandboxed frame: a path on the hub's
// workspace_origin. url: the file itself, as a download.
export type ItemVersion = { v: number; at: string; size: number; content_type: string; filename: string; url: string; page_url?: string }
export type WorkspaceItem = { id: string; kind: ItemKind; title: string; v: number; machine: string; updated_at: string; versions: ItemVersion[]; seen_v: number | null; site?: SiteInfo | null }

const ITEM_ID = /^[a-z0-9][a-z0-9-]{0,31}$/
const ACTION_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/
// What a page asked its agent to do stays readable to the bot this long after the click.
const ACTION_TTL_MS = 10 * 60_000
export const ACTION_PREFIX = 'ws:'
type Action = { thread: string; item: string; v: number; name: string; data: unknown; user: string; machine: string; at: number }
// What each kind may be. A page is one self-contained HTML file.
const DOC_TYPES = /^(text\/(markdown|plain|csv)|application\/(pdf|json)|image\/(png|jpeg|gif|webp)|audio\/[\w.+-]+|video\/[\w.+-]+)$/
const EXTENSIONS: Record<string, string> = { 'text/html': 'html', 'text/markdown': 'md', 'text/plain': 'txt', 'text/csv': 'csv', 'application/pdf': 'pdf', 'application/json': 'json', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }
// Text is read for pasted secrets before it is kept; larger text is read in pieces.
const TEXT = /^(text\/|application\/json$)/
const SCAN_PIECE = 4 * 1024 * 1024

const KIT_TYPES: Record<string, string> = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml' }
// The desktop and phone apps' own page origins (their built-in UI frames the page).
const APP_ORIGINS = ['hub:', 'http://hub.localhost', 'https://hub.localhost']
// The same signed link, shown as a page instead of downloaded.
const pageUrl = (url: string) => url.replace('/attachments/', '/w/')

const bad = (message: string): never => {
  throw new HttpError(400, message)
}

export class WorkspaceItems {
  // Actions a reader's page sent, by their id, until the bot has read them (memory only: after a
  // restart nobody waits for the answer, and the click's interaction has expired).
  private actions = new Map<string, Action>()

  readonly sites: WorkspaceSites

  constructor(private readonly hub: Hub) {
    this.sites = new WorkspaceSites(hub)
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
  }

  // A thread's items, newest change first, each with all its versions, for one device.
  async read(thread: string, device: string): Promise<{ thread_id: string; items: WorkspaceItem[] }> {
    const items = (await this.db.execute({ sql: 'SELECT id, kind, title, machine, v, updated_at FROM workspace_items WHERE thread = ? ORDER BY updated_at DESC, id', args: [thread] })).rows
    if (items.length === 0) return { thread_id: thread, items: [] }
    const versions = (await this.db.execute({ sql: 'SELECT id, v, attachment, at FROM workspace_versions WHERE thread = ? ORDER BY v', args: [thread] })).rows
    const seen = new Map((await this.db.execute({ sql: 'SELECT id, v FROM workspace_seen WHERE device = ? AND thread = ?', args: [device, thread] })).rows.map((r) => [String(r['id']), Number(r['v'])]))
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
      out.push({ id, kind: String(item['kind']) as ItemKind, title: String(item['title']), v: Number(item['v']), machine: String(item['machine']), updated_at: new Date(Number(item['updated_at'])).toISOString(), versions: list, seen_v: seen.get(id) ?? null, ...(item['kind'] === 'site' && { site: await this.sites.of(thread, id) }) })
    }
    return { thread_id: thread, items: out }
  }

  // The newest version this device has looked at. Never goes back.
  async seen(thread: string, id: string, device: string, value: unknown) {
    const v = Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : bad('v must be a version number')
    const item = (await this.db.execute({ sql: 'SELECT v FROM workspace_items WHERE thread = ? AND id = ?', args: [thread, id] })).rows[0]
    if (!item) throw new HttpError(404, 'Unknown item')
    if (v > Number(item['v'])) bad('That version does not exist')
    await this.db.execute({ sql: 'INSERT INTO workspace_seen (device, thread, id, v) VALUES (?, ?, ?, ?) ON CONFLICT(device, thread, id) DO UPDATE SET v = MAX(v, excluded.v)', args: [device, thread, id, v] })
    return { id, seen_v: v }
  }

  // A page asks its agent for something (a button a page drew): checked here, kept under an id,
  // and clicked to the item's machine as `ws:<item>:<v>:<id>`. The bot reads what was asked with
  // GET /hub/workspace/:thread/actions/:id. Only the newest version of an item can ask.
  async action(thread: string, id: string, userId: string, body: Record<string, unknown>) {
    const item = (await this.db.execute({ sql: 'SELECT machine, v FROM workspace_items WHERE thread = ? AND id = ?', args: [thread, id] })).rows[0]
    if (!item) throw new HttpError(404, 'Unknown item')
    const v = Number.isSafeInteger(body['v']) ? (body['v'] as number) : bad('v must be a version number')
    if (v !== Number(item['v'])) throw new HttpError(409, 'This version is no longer the newest: open the newest and try again')
    const name = typeof body['name'] === 'string' && ACTION_NAME.test(body['name']) ? body['name'] : bad('name is 1 to 32 of a-z, 0-9, - and _')
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { archived: true } })
    if (channel?.archived) throw new HttpError(409, 'This thread is archived')
    const machine = String(item['machine']).toLowerCase()
    // A component click needs a message: the newest of the hub bot's in the thread that carries no board.
    const recent = await this.hub.twin.prisma.message.findMany({ where: { channelId: thread, authorId: this.hub.options.config.botUserId }, orderBy: { id: 'desc' }, take: 20, select: { id: true } })
    const carriers = await this.hub.boards.carriers(recent.map((r) => r.id))
    const target = recent.find((r) => !carriers.has(r.id))
    if (!target) throw new HttpError(409, 'The agent has no message in this thread')
    for (const [key, kept] of this.actions) if (Date.now() - kept.at > ACTION_TTL_MS) this.actions.delete(key)
    const actionId = crypto.randomBytes(9).toString('base64url')
    this.actions.set(actionId, { thread, item: id, v, name, data: body['data'] ?? null, user: userId, machine, at: Date.now() })
    return { customId: `${ACTION_PREFIX}${id}:${v}:${actionId}`, messageId: target.id, forget: () => this.actions.delete(actionId) }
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
    for (const table of ['workspace_items', 'workspace_versions', 'workspace_seen']) await this.db.execute({ sql: `DELETE FROM ${table} WHERE thread = ?`, args: [thread] })
    for (const file of files) await this.drop(file)
    await this.sites.removed(thread)
  }

  private async drop(attachment: string) {
    await this.db.execute({ sql: 'DELETE FROM attachments WHERE id = ?', args: [attachment] })
    await fs.promises.rm(path.join(this.hub.options.paths.attachments, attachment), { recursive: true, force: true })
  }

  // A machine's hub bot: PUT /hub/workspace/:thread/items/:id with the file as the body publishes a
  // version; DELETE closes the item. Only for a thread in its servers, and never another machine's
  // session.
  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const asked = /^\/hub\/workspace\/(\d{1,20})\/actions\/([A-Za-z0-9_-]{1,32})$/.exec(pathname)
    if (asked) {
      if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed')
      const action = this.actions.get(asked[2]!)
      if (!action || action.thread !== asked[1] || action.machine !== machine.toLowerCase() || Date.now() - action.at > ACTION_TTL_MS) throw new HttpError(404, 'Unknown action')
      const user = await this.hub.twin.prisma.user.findUnique({ where: { id: action.user }, select: { id: true, username: true, globalName: true } })
      return { item: action.item, v: action.v, name: action.name, data: action.data, user: { id: action.user, name: user?.globalName || user?.username || 'user' } }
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
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { type: true, guildId: true, archived: true } })
    if (!channel || !THREAD_TYPES.has(channel.type) || !channel.guildId || !(await this.hub.machineInGuild(machine, channel.guildId))) throw new HttpError(404, 'Unknown thread')
    const owner = this.hub.sessions.summaryOf(thread)?.machine
    if (owner && owner.toLowerCase() !== machine.toLowerCase()) throw new HttpError(403, "This thread is another machine's")
    const before = (await this.db.execute({ sql: 'SELECT kind, title, machine, v FROM workspace_items WHERE thread = ? AND id = ?', args: [thread, id] })).rows[0]
    if (before && String(before['machine']).toLowerCase() !== machine.toLowerCase()) throw new HttpError(403, 'Another machine published this item')

    if (req.method === 'DELETE') {
      if (!before) throw new HttpError(404, 'Unknown item')
      const files = (await this.db.execute({ sql: 'SELECT attachment FROM workspace_versions WHERE thread = ? AND id = ?', args: [thread, id] })).rows.map((r) => String(r['attachment']))
      for (const table of ['workspace_items', 'workspace_versions', 'workspace_seen']) await this.db.execute({ sql: `DELETE FROM ${table} WHERE thread = ? AND id = ?`, args: [thread, id] })
      for (const file of files) await this.drop(file)
      await this.sites.close(thread, id)
      this.hub.events.send('WORKSPACE_ITEM_CLOSED', { thread_id: thread, id }, { channelId: thread })
      return { id, closed: true }
    }

    if (channel.archived) throw new HttpError(409, 'This thread is archived')
    const kind = ITEM_KINDS.find((k) => k === req.headers['x-ws-kind']) ?? (before ? (String(before['kind']) as ItemKind) : bad(`x-ws-kind must be one of ${ITEM_KINDS.join(', ')}`))
    if (before && before['kind'] !== kind) bad('An item keeps its kind: publish under another id')
    if (kind === 'site') return this.publishSite(req, thread, id, machine, before)
    const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
    if (kind === 'html' ? type !== 'text/html' : !DOC_TYPES.test(type)) bad(kind === 'html' ? 'A page is sent as text/html' : 'A document is Markdown, plain text, CSV, JSON, PDF, an image, audio or video')
    let title: string
    try {
      title = decodeURIComponent(String(req.headers['x-ws-title'] ?? '')).replace(/\s+/g, ' ').trim()
    } catch {
      title = bad('x-ws-title is not URI-encoded')
    }
    title ||= before ? String(before['title']) : id
    if (maskSecrets(title) !== title) throw new HttpError(422, 'The title holds what looks like a secret')

    const file = await this.hub.attachments.saveStream(req, { id: generateSnowflake(), filename: `${id}.${EXTENSIONS[type] ?? 'bin'}`, contentType: type, uploadedBy: `workspace:${thread}` })
    if (file.size === 0) {
      await this.drop(file.id)
      bad('The file is empty')
    }
    if (TEXT.test(type) && (await this.holdsSecret(path.join(this.hub.options.paths.attachments, file.id, file.filename)))) {
      await this.drop(file.id)
      // Refused whole: masking inside code or data would hand him a page that silently differs.
      throw new HttpError(422, 'The file holds what looks like a secret (a key, token or password). Remove it and publish again.')
    }
    const v = (before ? Number(before['v']) : 0) + 1
    const at = Date.now()
    await this.db.batch([
      { sql: 'INSERT INTO workspace_items (thread, id, kind, title, machine, v, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(thread, id) DO UPDATE SET title = excluded.title, v = excluded.v, updated_at = excluded.updated_at', args: [thread, id, kind, title, machine, v, at] },
      { sql: 'INSERT INTO workspace_versions (thread, id, v, attachment, at) VALUES (?, ?, ?, ?, ?)', args: [thread, id, v, file.id, at] },
    ], 'write')
    const show = req.headers['x-ws-show'] === '1'
    await this.announce({ thread, id, kind, title, v, machine, at, show })
    return { id, v, url: file.url, ...(kind === 'html' && { page_url: pageUrl(file.url) }) }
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
    this.hub.events.send('WORKSPACE_ITEM', { thread_id: thread, id, kind: 'site', title: String(row['title']), v: Number(row['v']), machine: String(row['machine']), updated_at: new Date(Number(row['updated_at'])).toISOString(), site }, { channelId: thread })
  }

  // GET /w/:file/:name (a page, shown live) and /kit/... (the starter kit pages build on). Neither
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
      const manifest = await fs.promises.readFile(path.join(kit, 'manifest.json'), 'utf8').then((text) => JSON.parse(text) as { latest: string; versions: Array<{ version: string; files: Array<{ path: string }> }> }, () => null)
      const [version = '', ...rest] = pathname.slice('/kit/'.length).split('/')
      const file = rest.join('/')
      if (!manifest) return plain(404)
      // The newest version, for a page that wants whatever is current. A kept page names its version.
      if (version === 'latest' && manifest.latest) return void res.writeHead(302, { location: `/kit/${manifest.latest}/${file}`, 'access-control-allow-origin': '*', 'cache-control': 'no-store' }).end()
      // Only what the manifest lists: no path is built from the request.
      if (!manifest.versions.find((v) => v.version === version)?.files.some((f) => f.path === file)) return plain(404)
      const data = await fs.promises.readFile(path.join(kit, version, file)).catch(() => null)
      if (!data) return plain(404)
      res.writeHead(200, {
        'content-type': KIT_TYPES[path.extname(file)] ?? 'application/octet-stream',
        'content-length': data.length,
        // A sandboxed page has no origin of its own, so fonts and modules need this. The kit is public files.
        'access-control-allow-origin': '*',
        'cross-origin-resource-policy': 'cross-origin',
        'x-content-type-options': 'nosniff',
        // A version's files never change (web/workspace-kit: a change that could redraw a page is a new version).
        'cache-control': 'public, max-age=31536000, immutable',
      })
      return void res.end(req.method === 'HEAD' ? undefined : data)
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const [, , id = '', rawName = ''] = pathname.split('/')
    let filename = ''
    try { filename = decodeURIComponent(rawName) } catch { return plain(404) }
    const row = /^\d{1,20}$/.test(id) ? await this.hub.store.getAttachment(id) : null
    if (!row || row.filename !== filename || row.contentType !== 'text/html' || !row.uploadedBy.startsWith('workspace:') || !this.hub.attachments.verify(id, filename, url.searchParams.get('ex'), url.searchParams.get('hm'))) return plain(404)
    const data = await fs.promises.readFile(path.join(this.hub.options.paths.attachments, id, filename)).catch(() => null)
    if (!data) return plain(404)
    const kits = origins.map((origin) => `${origin}/kit/`).join(' ')
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': data.length,
      // sandbox here, not only on the frame: opened in a tab the page still has no origin, so it
      // has no cookies, no storage and no way to act as the hub. No network at all: what a page
      // needs comes inline or from the kit. 'self' is the address the page was fetched from (a
      // sandboxed page has no origin, its policy still knows that address), so the kit loads by
      // path wherever the page is served, also through an app's own copy of this origin; nothing
      // else answers there for a page with no session.
      'content-security-policy': `sandbox allow-scripts allow-forms allow-modals; default-src 'none'; script-src 'self' 'unsafe-inline' blob: ${kits}; style-src 'self' 'unsafe-inline' ${kits}; img-src 'self' data: blob: ${kits}; font-src 'self' data: ${kits}; media-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${[...origins, ...APP_ORIGINS].join(' ')}`,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'cross-origin',
      'cache-control': 'private, max-age=31536000, immutable',
    })
    res.end(req.method === 'HEAD' ? undefined : data)
  }

  // Tells the thread's readers of a version. Asked to look (`show`): also one card in the chat for
  // that version, as a message of the agent's, so it sits where the agent said it and marks the
  // thread unread; once per version. Without it nothing is posted and nothing becomes unread. The
  // card's text reads on its own where the card is not drawn (Discord).
  private async announce(item: { thread: string; id: string; kind: ItemKind; title: string; v: number; machine: string; at: number; show: boolean; site?: SiteInfo }) {
    const { thread, id, kind, title, v, machine, at, show, site } = item
    this.hub.events.send('WORKSPACE_ITEM', { thread_id: thread, id, kind, title, v, machine, updated_at: new Date(at).toISOString(), ...(site && { site }), ...(show && { show: true }) }, { channelId: thread })
    if (!show) return false
    const first = (await this.db.execute({ sql: 'UPDATE workspace_items SET shown_v = ? WHERE thread = ? AND id = ? AND shown_v < ?', args: [v, thread, id, v] })).rowsAffected > 0
    if (first) {
      await this.hub.twin.simulateUserMessage({
        channelId: thread,
        userId: this.hub.options.config.botUserId,
        content: `${kind === 'html' ? 'Page' : kind === 'site' ? 'Site' : 'Document'}: ${title}`,
        extra: { workspace: { item: id, v, kind, title } },
      })
    }
    return first
  }

  private async holdsSecret(file: string) {
    const handle = await fs.promises.open(file, 'r')
    try {
      const piece = Buffer.alloc(SCAN_PIECE)
      // Pieces overlap, so a secret across a boundary is still seen whole.
      const overlap = 4096
      let position = 0
      for (;;) {
        const { bytesRead } = await handle.read(piece, 0, piece.length, position)
        if (bytesRead === 0) return false
        const text = piece.subarray(0, bytesRead).toString('utf8')
        if (maskSecrets(text) !== text) return true
        if (bytesRead < piece.length) return false
        position += bytesRead - overlap
      }
    } finally {
      await handle.close()
    }
  }
}
