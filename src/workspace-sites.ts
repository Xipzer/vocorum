// Workspace sites (docs/workspace-items.md, "Sites"): a web app or dev server an agent runs on its
// own machine, shown live in the Workspace. The hub gives each site a port of its own on the
// private address, kept for good for (thread, item), so its link never changes: after a restart,
// a new port on the agent's machine or a compacted session it is the same. A request there is
// passed to the site through the machine's hub bot (a relay over the connection the bot already
// holds), never to anything else. Who may open it: a person whose Tailscale login the hub knows
// and who may write in the thread, since a site acts on the agent's computer. It is asked at every
// request, and again for what is open whenever somebody's access changes. No cookie and no signed
// link: the address is another site to the browser (the hub app lives at its names), which keeps
// the hub's own cookies out of reach, and
// WebKit sends no cookie to a cross-site frame anyway. Only where the hub has a certificate every
// browser knows (own-way.ts) a site answers by the hub's name too, see `namedFor`.

import type http from 'node:http'
import type { Duplex, Readable } from 'node:stream'
import { P, readable } from './access.ts'
import { HttpError } from './auth.ts'
import { LOCAL_COOKIE, SESSION_COOKIE } from './auth.ts'
import { OUTSIDE_HEADERS, outsidePage, REFUSAL_HEADERS, refusalPage } from './first-page.ts'
import type { Hub } from './hub.ts'
import { give } from './let-go.ts'

export type SiteStatus = 'running' | 'stopped' | 'unknown'
export type SiteInfo = { status: SiteStatus; port: number; path: string; url: string | null; checked_at: string | null }
// inject 'nav': a page shown in the Workspace's frame, where the bot adds its Back/Forward script.
export type SiteRequest = { method: string; path: string; headers: http.IncomingHttpHeaders; inject?: 'nav' }
export type SiteResponse = { status: number; headers: Record<string, string | string[]>; body: Readable }
// How a request reaches a site on an agent's machine. `refused`: nothing listens on that port.
export type SiteRelay = {
  request(machine: string, port: number, request: SiteRequest, body: Readable): Promise<SiteResponse | 'refused' | 'offline'>
  upgrade(machine: string, port: number, request: SiteRequest, socket: Duplex, head: Buffer): Promise<'ok' | 'refused' | 'offline'>
}

type Row = { thread: string; id: string; machine: string; port: number; target: number; path: string; status: SiteStatus; checked_at: number | null }

// Of a cookie without a name too: see nameOf.
const HUB_COOKIES = new Set([SESSION_COOKIE, LOCAL_COOKIE, ''])
// Hop-by-hop headers are the connection's own, never passed on.
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'proxy-authorization', 'proxy-authenticate'])

// What an answer would do to every port of its host: throw out the cookies of the hub and of the other sites, or have no plain page opened there any more.
const WHOLE_HOST = new Set(['clear-site-data', 'strict-transport-security'])

// The browser takes a line without a name, `=hub=x` or `hub`, for a cookie that is sent as its value alone: the hub would read a name out of it.
const nameOf = (line: string) => {
  const pair = line.split(';')[0]!, at = pair.indexOf('=')
  return at > 0 ? pair.slice(0, at).trim() : ''
}

const CHECKED_EVERY_MS = 60_000

const bad = (message: string): never => {
  throw new HttpError(400, message)
}

// The hub's cookies never reach a site, and a site never sets one of them.
export function withoutHubCookies(cookie: string | undefined) {
  if (!cookie) return undefined
  const kept = cookie.split(/;\s*/).filter((pair) => pair && !HUB_COOKIES.has(pair.split('=')[0]!.trim()))
  return kept.length ? kept.join('; ') : undefined
}

function sent(headers: http.IncomingHttpHeaders): http.IncomingHttpHeaders {
  const out: http.IncomingHttpHeaders = {}
  for (const [name, value] of Object.entries(headers)) if (!HOP.has(name) && name !== 'cookie') out[name] = value
  const cookie = withoutHubCookies(typeof headers.cookie === 'string' ? headers.cookie : undefined)
  if (cookie) out.cookie = cookie
  return out
}

// A site speaks to the network: http, https and their sockets (`*` is those), and to what it made itself. Schemes that belong
// to the program that shows it are not its to use. A policy of its own beside the site's: a page keeps to both, so the site's
// is neither replaced nor loosened.
export const SITE_POLICY = 'connect-src * data: blob:; form-action * data: blob: javascript: mailto:'

/** What a site may tell the browser: of a page, and of a socket as it opens, which sets cookies just the same. */
export function ofSite(headers: Record<string, string | string[]>) {
  const out: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase()
    if (WHOLE_HOST.has(key)) continue
    if (key === 'set-cookie') {
      const kept = (Array.isArray(value) ? value : [value]).filter((line) => !HUB_COOKIES.has(nameOf(line)))
      if (kept.length) out[key] = kept
      continue
    }
    out[key] = value
  }
  return out
}

function returned(headers: Record<string, string | string[]>) {
  const out = Object.fromEntries(Object.entries(ofSite(headers)).filter(([key]) => !HOP.has(key)))
  out['content-security-policy'] = [out['content-security-policy'] ?? [], SITE_POLICY].flat()
  return out
}

const RETRY_MS = 5000

/** Where an answer sends the page, if that is not the site: the address, or, for one that names itself as its computer knows it, its path here. */
export function leadsOut(answer: { status: number; headers: Record<string, string | string[]> }, req: { url?: string; headers: http.IncomingHttpHeaders }, port: number): URL | string | null {
  const to = Object.entries(answer.headers).find(([name]) => name.toLowerCase() === 'location')?.[1]
  if (![301, 302, 303, 307, 308].includes(answer.status) || typeof to !== 'string') return null
  const url = URL.parse(to, `http://${req.headers.host}${req.url ?? '/'}`)
  if (!url || url.host === req.headers.host) return null
  if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && Number(url.port || (url.protocol === 'https:' ? 443 : 80)) === port) return url.pathname + url.search + url.hash
  return /^https?:$/.test(url.protocol) ? url : null
}

export class WorkspaceSites {
  // Set by whatever carries requests to the agents' machines (the hub bots' relay). Replaceable in tests.
  relay: SiteRelay | null = null

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  async init() {
    await this.db.execute('CREATE TABLE IF NOT EXISTS workspace_sites (thread TEXT NOT NULL, id TEXT NOT NULL, machine TEXT NOT NULL, port INTEGER NOT NULL UNIQUE, target INTEGER NOT NULL, path TEXT NOT NULL, status TEXT NOT NULL, checked_at INTEGER, open INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (thread, id))')
  }

  // What is open to a site now: a socket, or an answer that still runs.
  private open = new Map<Duplex | http.ServerResponse, { req: http.IncomingMessage; thread: string }>()
  private async recheck() {
    for (const [line, { req, thread }] of this.open) if (!(await this.admit(req, thread).catch(() => false))) line.destroy()
  }
  private hold(line: Duplex | http.ServerResponse, req: http.IncomingMessage, thread: string) {
    // Gone while its thread was asked: 'close' does not come again.
    if (line.destroyed) return
    this.open.set(line, { req, thread })
    line.once('close', () => this.open.delete(line))
  }

  async start() {
    this.hub.access.onChange(() => { if (this.open.size) void this.recheck() })
    await this.reopen()
  }

  stop() {
    this.stopped = true
    if (this.retry) clearTimeout(this.retry)
  }

  // Every open site gets its port back at start. The private network may come up after the hub: those that could not open yet
  // are tried again until they are there.
  private stopped = false
  private retry: NodeJS.Timeout | null = null
  private async reopen(said = new Set<number>()) {
    let left = false
    for (const row of await this.rows('WHERE open = 1')) await this.listen(row).catch((error) => {
      left = true
      if (!said.has(row.port)) console.error(`[workspace] site port ${row.port} could not open yet:`, error instanceof Error ? error.message : error)
      said.add(row.port)
    })
    if (!left || this.stopped) return
    this.retry = setTimeout(() => void this.reopen(said).catch((error) => console.error('[workspace]', error)), RETRY_MS)
    this.retry.unref()
  }

  private async rows(where: string, args: Array<string | number> = []): Promise<Row[]> {
    return (await this.db.execute({ sql: `SELECT thread, id, machine, port, target, path, status, checked_at FROM workspace_sites ${where}`, args })).rows.map((r) => ({
      thread: String(r['thread']),
      id: String(r['id']),
      machine: String(r['machine']),
      port: Number(r['port']),
      target: Number(r['target']),
      path: String(r['path']),
      status: String(r['status']) as SiteStatus,
      checked_at: r['checked_at'] == null ? null : Number(r['checked_at']),
    }))
  }

  // What the app page may frame: its private address on any port (a site's port is given later).
  frameOrigins() {
    const listener = this.hub.privateListener
    if (!listener) return []
    return [`https://${listener.address.includes(':') ? `[${listener.address}]` : listener.address}:*`, ...(listener.trustedName ? [`https://${listener.trustedName}:*`] : [])]
  }

  url(row: { port: number; path: string }) {
    const listener = this.hub.privateListener
    if (!listener) return null
    const host = listener.address.includes(':') ? `[${listener.address}]` : listener.address
    return `https://${host}:${row.port}${row.path}`
  }

  // The same port by the hub's name, for a browser that has the hub itself by that name: it may know no other certificate. There a site
  // is the same site as the hub, at another origin: what stands between them is in auth.ts (cookies), fromElsewhere and theme.js.
  /** For a browser that has it by that name: the address whose ports it asks for by the name instead (web/src/by-name.ts). */
  namedFor(req: http.IncomingMessage) {
    const listener = this.hub.privateListener
    if (!listener?.trustedName || !listener.owns(req) || req.headers.host !== listener.trustedName) return undefined
    return listener.address.includes(':') ? `[${listener.address}]` : listener.address
  }

  info(row: Row): SiteInfo {
    return { status: row.status, port: row.target, path: row.path, url: this.url(row), checked_at: row.checked_at === null ? null : new Date(row.checked_at).toISOString() }
  }

  async of(thread: string, id: string): Promise<SiteInfo | null> {
    const [row] = await this.rows('WHERE thread = ? AND id = ?', [thread, id])
    return row ? this.info(row) : null
  }

  // What a bot sent with x-ws-kind: site: {port, path?}. Keeps the item's hub port, or gives it the
  // first free one in the range.
  async publish(thread: string, id: string, machine: string, body: Record<string, unknown>) {
    const target = Number.isInteger(body['port']) && (body['port'] as number) > 0 && (body['port'] as number) < 65536 ? (body['port'] as number) : bad('port is the port the site listens on, on the agent machine (1 to 65535)')
    const raw = body['path'] === undefined ? '/' : typeof body['path'] === 'string' ? body['path'] : bad('path is text')
    const sitePath = raw.startsWith('/') && !/[\s\\]/.test(raw) && !raw.startsWith('//') ? raw : bad('path starts with / and holds no spaces')
    const listener = this.hub.privateListener
    if (!listener) throw new HttpError(409, 'This hub has no private address, so it cannot show a site')
    const write = (port: number) =>
      this.db.execute({
        sql: "INSERT INTO workspace_sites (thread, id, machine, port, target, path, status, checked_at, open) VALUES (?, ?, ?, ?, ?, ?, 'unknown', NULL, 1) ON CONFLICT(thread, id) DO UPDATE SET machine = excluded.machine, target = excluded.target, path = excluded.path, status = 'unknown', checked_at = NULL, open = 1",
        args: [thread, id, machine, port, target, sitePath],
      })
    const [before] = await this.rows('WHERE thread = ? AND id = ?', [thread, id])
    if (before) {
      await write(before.port)
    } else {
      // The first port of the range that no site has and nothing else on this computer holds.
      const [first, last] = listener.sitePorts
      const taken = new Set((await this.db.execute('SELECT port FROM workspace_sites')).rows.map((r) => Number(r['port'])))
      // The one the pages have.
      if (this.hub.workspace.pages.wanted !== null) taken.add(this.hub.workspace.pages.wanted)
      let given = false
      for (let port = first; port <= last && !given; port++) {
        if (taken.has(port)) continue
        await write(port)
        const [row] = await this.rows('WHERE thread = ? AND id = ?', [thread, id])
        given = await this.listen(row!).then(() => true, async (error: NodeJS.ErrnoException) => {
          await this.db.execute({ sql: 'DELETE FROM workspace_sites WHERE thread = ? AND id = ?', args: [thread, id] })
          if (error?.code !== 'EADDRINUSE') throw error
          return false
        })
      }
      if (!given) throw new HttpError(507, `Every site port (${first} to ${last}) is in use: close a site or widen privateListener.sitePorts`)
    }
    const [row] = await this.rows('WHERE thread = ? AND id = ?', [thread, id])
    await this.listen(row!)
    return this.info(row!)
  }

  /** A site has this port, open or closed: its link stays its own. */
  async holds(port: number) {
    return (await this.rows('WHERE port = ?', [port])).length > 0
  }

  // The item closed: its port stops answering but stays its own, so the same id publishes to the same link.
  async close(thread: string, id: string) {
    const [row] = await this.rows('WHERE thread = ? AND id = ?', [thread, id])
    if (!row) return
    await this.db.execute({ sql: 'UPDATE workspace_sites SET open = 0 WHERE thread = ? AND id = ?', args: [thread, id] })
    await this.hub.privateListener?.closeSite(row.port)
  }

  // The thread is gone: its sites and their ports go too.
  async removed(thread: string) {
    for (const row of await this.rows('WHERE thread = ?', [thread])) await this.hub.privateListener?.closeSite(row.port)
    await this.db.execute({ sql: 'DELETE FROM workspace_sites WHERE thread = ?', args: [thread] })
  }

  private async listen(row: Row) {
    await this.hub.privateListener?.listenSite(
      row.port,
      (req, res) => void this.request(row.port, req, res).catch((error: { status?: number; message?: string }) => this.fail(res, typeof error?.status === 'number' ? error.status : 502, error?.message ?? 'The site did not answer')),
      (req, socket, head) => void this.upgrade(row.port, req, socket, head).catch(() => socket.destroy()),
    )
  }

  // Who may open a site: a person whose Tailscale login the hub knows and who may write in its thread.
  // Replaceable in tests (there is no tailnet there).
  admit = async (req: http.IncomingMessage, thread: string): Promise<boolean> => {
    const listener = this.hub.privateListener
    if (!listener) return false
    const login = await listener.checkPeer(req)
    const user = typeof login === 'string' ? this.hub.tailscaleLogins.get(login) : undefined
    return Boolean(user && (await this.hub.access.can(user, thread, P.READ_MESSAGE_HISTORY | this.hub.agentChats.right(thread))))
  }

  // The gate knows the person's device, not which page of its browser asks, and any website open
  // there can send to this address. One of those may open the site (a link, the Workspace's frame);
  // everything else comes from the site itself, or from another site on this address.
  private fromElsewhere(req: http.IncomingMessage) {
    const from = req.headers['sec-fetch-site']
    const name = this.hub.privateListener?.trustedName
    if (name && URL.parse(`https://${req.headers.host}`)?.hostname === name) return this.fromAnotherHost(req, name)
    // A socket, or a browser too old to say: its Origin, which a page cannot choose.
    const origin = req.headers.origin
    const elsewhere = from !== undefined ? from === 'cross-site' : origin !== undefined && (!URL.canParse(origin) || new URL(origin).hostname !== new URL(this.url({ port: 0, path: '/' })!).hostname)
    return elsewhere && !(req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate')
  }

  // By its name `same-site` is every computer of the tailnet: there it has to be this host, at whatever port.
  private fromAnotherHost({ method, headers }: http.IncomingMessage, name: string) {
    const site = headers['sec-fetch-site'], mode = headers['sec-fetch-mode']
    if (site === 'same-origin' || site === 'none') return false
    if (method === 'GET' && (mode === 'navigate' || (site === undefined && /\btext\/html\b/.test(headers.accept ?? '')))) return false
    return URL.parse(headers.origin ?? headers.referer ?? '')?.hostname !== name
  }

  private async current(port: number, req: http.IncomingMessage) {
    if (this.fromElsewhere(req)) throw new HttpError(403, 'Only the site itself may do this')
    const [row] = await this.rows('WHERE port = ? AND open = 1', [port])
    if (!row) throw new HttpError(404, 'No site here')
    if (!(await this.admit(req, row.thread))) throw new HttpError(403, 'Only someone who may write in its thread can open this site')
    return row
  }

  private async request(port: number, req: http.IncomingMessage, res: http.ServerResponse) {
    const row = await this.current(port, req)
    this.hold(res, req, row.thread)
    // The answers a service worker makes itself come without SITE_POLICY. In an app a site has none: there it is asked for at
    // the app's own proxy. In a browser, at its own address, it keeps them.
    if (req.headers['service-worker'] === 'script' && ![new URL(this.url({ port, path: '/' })!).host, `${this.hub.privateListener?.trustedName}:${port}`].includes(req.headers.host ?? '')) return this.fail(res, 403, 'A site has no service worker in the app')
    if (!this.relay) return this.fail(res, 502, 'The agent machine has not connected its sites yet')
    // A document loaded into a frame (the Workspace's): the bot adds the script that tells the view where the site is.
    const framed = req.headers['sec-fetch-dest'] === 'iframe' && req.method === 'GET'
    const answer = await this.relay.request(row.machine, row.target, { method: req.method ?? 'GET', path: req.url ?? '/', headers: sent(req.headers), ...(framed && { inject: 'nav' as const }) }, req)
    // Both may be over in a moment: after a restart of the hub each machine takes some seconds to come back.
    if (answer === 'offline') return this.fail(res, 502, await this.hub.computerStates.says(row.machine), true)
    await this.mark(row, answer === 'refused' ? 'stopped' : 'running')
    if (answer === 'refused') return this.fail(res, 502, `Nothing answers on port ${row.target} on the agent machine: the site is stopped`, true)
    const headers = returned(answer.headers), out = req.headers['sec-fetch-dest'] === 'iframe' ? leadsOut(answer, req, row.target) : null
    if (typeof out === 'string') headers['location'] = out
    // The view may frame no other address, and most sign-ins forbid it too: he goes there in his browser. From this same address of
    // the site, where there is one: what it set on the way, for his return, is then in that browser.
    else if (out) {
      // Nobody reads it, and it may have no end.
      answer.body.destroy()
      const host = req.headers.host ?? '', atProxy = /^(?:127\.0\.0\.1|localhost)(?::|$)/.test(host) && !host.endsWith(`:${port}`)
      const via = req.method !== 'GET' ? out.href : atProxy ? this.url({ port, path: req.url ?? '/' })! : `https://${host}${req.url}`
      return void res.writeHead(200, { ...OUTSIDE_HEADERS, ...(headers['set-cookie'] && { 'set-cookie': headers['set-cookie'] }) }).end(outsidePage(out, via, req.headers['user-agent']))
    }
    res.writeHead(answer.status, headers)
    give(answer.body, res)
  }

  private async upgrade(port: number, req: http.IncomingMessage, socket: Duplex, head: Buffer) {
    // Before the relay takes it: a reset browser socket must not throw in the hub.
    socket.on('error', () => socket.destroy())
    const row = await this.current(port, req).catch(() => null)
    if (!row || !this.relay) return void socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    this.hold(socket, req, row.thread)
    const headers = sent(req.headers)
    headers.connection = 'Upgrade'
    headers.upgrade = String(req.headers.upgrade ?? 'websocket')
    const answer = await this.relay.upgrade(row.machine, row.target, { method: req.method ?? 'GET', path: req.url ?? '/', headers }, socket, head)
    if (answer !== 'ok') socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
    if (answer !== 'offline') await this.mark(row, answer === 'ok' ? 'running' : 'stopped')
  }

  // Readers hear when a site starts or stops answering; nothing becomes unread. A page is hundreds
  // of requests (a dev server's files), so an answer like the last one is written once in a while.
  private async mark(row: Row, status: SiteStatus) {
    const now = Date.now()
    if (status === row.status && Math.abs(now - (row.checked_at ?? 0)) < CHECKED_EVERY_MS) return
    await this.db.execute({ sql: 'UPDATE workspace_sites SET status = ?, checked_at = ? WHERE thread = ? AND id = ?', args: [status, now, row.thread, row.id] })
    if (status === row.status) return
    row.status = status
    row.checked_at = now
    await this.hub.workspace.siteChanged(row.thread, row.id, this.info(row))
  }

  /** `again`: the page asks anew by itself until the site is there. */
  private fail(res: http.ServerResponse, status: number, message: string, again = false) {
    if (res.headersSent) return void res.destroy()
    // A picture or a script of the site needs no page.
    if ((res.req.headers['sec-fetch-mode'] ?? 'navigate') !== 'navigate') return void res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(message)
    again &&= res.req.method === 'GET'
    res.writeHead(status, { ...REFUSAL_HEADERS, ...(again && { refresh: '3' }) }).end(refusalPage(message, again ? 'It opens here by itself as soon as it answers.' : '', res.req.headers['user-agent'], status === 502 ? 'there' : 'here'))
  }

  // GET /hub/workspace/sites (a machine's bot): everything it published, every thread, so an
  // agent after compaction finds what it launched and its link.
  async registry(machine: string) {
    const items = (await this.db.execute({ sql: 'SELECT thread, id, kind, title, v, updated_at FROM workspace_items WHERE lower(machine) = lower(?) ORDER BY updated_at DESC', args: [machine] })).rows
    return { items: await Promise.all(items.map((r) => this.entry(r))) }
  }

  // GET /client/workspace: what this person can read, with the thread's name and machine.
  async list(userId: string) {
    const visible = readable(await this.hub.access.view(userId))
    const items = (await this.db.execute('SELECT thread, id, kind, title, machine, v, updated_at FROM workspace_items ORDER BY updated_at DESC')).rows.filter((r) => visible.has(String(r['thread'])))
    const names = new Map((await this.hub.twin.prisma.channel.findMany({ where: { id: { in: [...new Set(items.map((r) => String(r['thread'])))] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name ?? '']))
    return { items: await Promise.all(items.map(async (r) => ({ ...(await this.entry(r)), machine: String(r['machine']), thread_name: names.get(String(r['thread'])) ?? '' }))) }
  }

  private async entry(r: Record<string, unknown>) {
    const thread = String(r['thread']), id = String(r['id']), kind = String(r['kind'])
    return { thread, id, kind, title: String(r['title']), v: Number(r['v']), updated_at: new Date(Number(r['updated_at'])).toISOString(), ...(kind === 'site' && { site: await this.of(thread, id) }) }
  }
}
