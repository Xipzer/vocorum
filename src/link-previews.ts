// Link previews made by the hub, never by a device (contract: link-previews-contract). A message
// with a link and no embed gets a Discord-style embed for its first link: the hub fetches the page
// once with a fetcher that cannot reach this machine, its network or the tailnet, reads its
// og:/twitter:/<title> tags, and keeps its image as a hub attachment, so devices only ever load
// the hub's copy. Messages Discord mirrored keep the embeds Discord gives them.
//
// One hub-wide setting, on by default, changed by the hub owner (PUT /client/link-previews {on}).
// Off: nothing new is fetched; previews already made stay.

import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import type { Readable } from 'node:stream'
import { MessageFlags } from 'discord-api-types/v10'
import { generateSnowflake } from 'discord-digital-twin/src'
import { messageToAPI } from 'discord-digital-twin/src/serializers'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import type { Hub } from './hub.ts'
import { readJson } from './http.ts'

export const LINK_PREVIEWS_FEATURE = 'link-previews'
export const PREVIEW_UPLOAD = 'preview:'
const TOTAL_MS = 5_000
// A message that changed while its preview was made is looked at again once it is left alone this long.
const QUIET_MS = 2_000
const HTML_BYTES = 512 * 1024
const IMAGE_BYTES = 5 * 1024 * 1024
const REDIRECTS = 3
const CACHE_MS = 24 * 3600_000
const AGENT = 'Vocorum link preview'
const URLS = /https?:\/\/[^\s<>()"'`]+[^\s<>()"'`.,;:!?\]]/gi
const HAS_URL = /https?:\/\//i

export type PreviewEmbed = {
  type: 'link' | 'article' | 'image'
  url: string
  title?: string
  description?: string
  provider?: { name: string }
  thumbnail?: { url: string; proxy_url: string; width?: number; height?: number }
}

// --- addresses a preview may never reach

const v4 = (ip: string) => ip.split('.').reduce((n, p) => n * 256 + Number(p), 0)
const inV4 = (ip: string, base: string, bits: number) => bits === 0 || (v4(ip) >>> (32 - bits)) === (v4(base) >>> (32 - bits))
const BLOCKED_V4: Array<[string, number]> = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]

function expandV6(ip: string): number[] {
  const [head, tail] = ip.split('::') as [string, string | undefined]
  const part = (s: string | undefined) => (s ? s.split(':').filter(Boolean) : [])
  let h = part(head), t = part(tail)
  // An IPv4 tail (::ffff:1.2.3.4) as two groups.
  const last = (tail === undefined ? h : t).at(-1)
  if (last?.includes('.')) {
    const n = v4(last)
    const groups = [((n >>> 16) & 0xffff).toString(16), (n & 0xffff).toString(16)]
    if (tail === undefined) h = [...h.slice(0, -1), ...groups]
    else t = [...t.slice(0, -1), ...groups]
  }
  const fill = tail === undefined ? [] : Array(8 - h.length - t.length).fill('0')
  return [...h, ...fill, ...t].map((g) => parseInt(g, 16) || 0)
}

/** Whether a preview fetch may connect to this address: public unicast only. */
export function publicAddress(ip: string, own: ReadonlySet<string> = new Set()): boolean {
  if (own.has(ip)) return false
  if (net.isIPv4(ip)) return !BLOCKED_V4.some(([base, bits]) => inV4(ip, base, bits))
  if (!net.isIPv6(ip)) return false
  const g = expandV6(ip.toLowerCase())
  if (g.every((x) => x === 0) || (g.slice(0, 7).every((x) => x === 0) && g[7] === 1)) return false // :: and ::1
  // IPv4-mapped and -compatible forms are judged as the IPv4 address they carry.
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return publicAddress(`${g[6]! >>> 8}.${g[6]! & 255}.${g[7]! >>> 8}.${g[7]! & 255}`, own)
  if ((g[0]! & 0xfe00) === 0xfc00) return false // fc00::/7 unique local, the tailnet's fd7a:115c:a1e0::/48 included
  if ((g[0]! & 0xffc0) === 0xfe80) return false // fe80::/10 link-local
  if ((g[0]! & 0xff00) === 0xff00) return false // multicast
  if (g[0] === 0x64 && g[1] === 0xff9b) return false // NAT64 reaches IPv4 through a gateway
  if (g[0] === 0x2002) return false // 6to4 carries an IPv4 address
  return true
}

function ownAddresses(): Set<string> {
  const out = new Set<string>()
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) out.add(a.address)
  return out
}

// --- the fetch

type Got = { url: URL; type: string; body: Buffer }

// One request to a checked, pinned address; redirects are followed by the caller.
async function once(url: URL, accept: string, limit: number, signal: AbortSignal, own: ReadonlySet<string>): Promise<{ status: number; location: string | null; type: string; body: Buffer }> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('not http')
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
  if (port !== 80 && port !== 443) throw new Error('port')
  if (url.username || url.password) throw new Error('credentials in the link')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = net.isIP(host) ? [{ address: host, family: net.isIPv6(host) ? 6 : 4 }] : await dns.lookup(host, { all: true, verbatim: true })
  // Every address the name has must be public: a name that also points inside is refused whole.
  if (!addresses.length || addresses.some((a) => !publicAddress(a.address, own))) throw new Error('not a public address')
  const pinned = addresses[0]!
  const client = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = client.request(
      url,
      {
        method: 'GET',
        signal,
        headers: { 'user-agent': AGENT, accept, 'accept-encoding': 'identity' },
        // The checked address and no other: the name is not looked up again on connect.
        lookup: ((_host: string, opts: { all?: boolean }, cb: (...args: unknown[]) => void) => (opts?.all ? cb(null, [pinned]) : cb(null, pinned.address, pinned.family))) as unknown as net.LookupFunction,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0
        const type = String(res.headers['content-type'] ?? '').toLowerCase()
        if (status >= 300 && status < 400) {
          res.resume()
          return resolve({ status, location: res.headers.location ?? null, type, body: Buffer.alloc(0) })
        }
        const chunks: Buffer[] = []
        let size = 0
        ;(res as Readable).on('data', (chunk: Buffer) => {
          size += chunk.length
          // HTML: the head is all a preview needs, so a long page is read up to the limit and used.
          if (size > limit) {
            chunks.push(chunk.subarray(0, Math.max(0, limit - (size - chunk.length))))
            res.destroy()
            return resolve({ status, location: null, type, body: Buffer.concat(chunks) })
          }
          chunks.push(chunk)
        })
        res.on('end', () => resolve({ status, location: null, type, body: Buffer.concat(chunks) }))
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    req.end()
  })
}

/** GET with the preview rules: public addresses only, checked again on each of at most 3 redirects. */
export async function safeFetch(start: string, accept: string, limit: number, signal: AbortSignal, own: ReadonlySet<string> = ownAddresses()): Promise<Got> {
  let url = new URL(start)
  for (let hop = 0; hop <= REDIRECTS; hop++) {
    const got = await once(url, accept, limit, signal, own)
    if (got.location === null) {
      if (got.status !== 200) throw new Error(`status ${got.status}`)
      return { url, type: got.type, body: got.body }
    }
    url = new URL(got.location, url)
  }
  throw new Error('too many redirects')
}

// --- the page

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' }
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
    }
    return ENTITIES[e.toLowerCase()] ?? all
  })
}
const clean = (text: string | undefined, max: number) => {
  if (!text) return undefined
  const plain = decodeEntities(text.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()
  return plain ? (plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain) : undefined
}

/** The preview a page's head describes. */
export function readPage(html: string, url: URL) {
  const head = html.slice(0, HTML_BYTES)
  const meta = new Map<string, string>()
  // Quoted values may hold a '>'.
  for (const tag of head.match(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) ?? []) {
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag)
    const key = attr('property') ?? attr('name')
    const content = attr('content')
    if (!key || !content) continue
    const k = (key[2] ?? key[3] ?? key[4] ?? '').toLowerCase()
    if (k && !meta.has(k)) meta.set(k, content[2] ?? content[3] ?? content[4] ?? '')
  }
  const title = clean(meta.get('og:title') ?? meta.get('twitter:title') ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1], 256)
  const description = clean(meta.get('og:description') ?? meta.get('twitter:description') ?? meta.get('description'), 350)
  const site = clean(meta.get('og:site_name'), 256)
  const rawImage = meta.get('og:image:secure_url') ?? meta.get('og:image') ?? meta.get('og:image:url') ?? meta.get('twitter:image') ?? meta.get('twitter:image:src')
  let image: string | undefined
  try {
    if (rawImage) image = new URL(decodeEntities(rawImage), url).href
  } catch {}
  const kind = (meta.get('og:type') ?? '').toLowerCase() === 'article' ? ('article' as const) : ('link' as const)
  return { title, description, site, image, kind }
}

// --- the hub side

type Cached = { at: number; embed: Omit<PreviewEmbed, 'thumbnail'> | null; image: string | null }

export class LinkPreviews {
  private on = true
  private cache = new Map<string, Cached>()
  private unobserve: (() => void) | null = null
  // Messages a preview is being made for, and whether each has changed since.
  private busy = new Map<string, boolean>()
  private stopped = false
  // A stand-in for tests. VOCORUM_PREVIEW_FETCH=off (every test run, tests/offline-setup.ts): the hub
  // never reaches the internet for a preview.
  fetcher: typeof safeFetch = (...args) => (process.env['VOCORUM_PREVIEW_FETCH'] === 'off' ? Promise.reject(new Error('previews offline')) : safeFetch(...args))

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  get enabled() {
    return this.on
  }

  async start() {
    await this.db.execute('CREATE TABLE IF NOT EXISTS hub_flags (name TEXT PRIMARY KEY, value INTEGER NOT NULL)')
    const [row] = (await this.db.execute({ sql: 'SELECT value FROM hub_flags WHERE name = ?', args: ['link_previews'] })).rows
    this.on = row ? Number(row['value']) === 1 : true
    this.unobserve = this.hub.twin.observeDispatches((event, data) => {
      if (event !== 'MESSAGE_CREATE' && event !== 'MESSAGE_UPDATE') return
      const m = data as { id?: string; channel_id?: string; content?: string; embeds?: unknown[]; flags?: number }
      if (!m.id || !m.channel_id || typeof m.content !== 'string' || (m.embeds?.length ?? 0) > 0 || (m.flags ?? 0) & MessageFlags.SuppressEmbeds) return
      if (!this.on || !HAS_URL.test(m.content)) return
      void this.preview(m.id).catch((error) => console.error('[previews]', error instanceof Error ? error.message : error))
    })
  }

  stop() {
    this.stopped = true
    this.unobserve?.()
  }

  async set(on: boolean) {
    await this.db.execute({ sql: 'INSERT INTO hub_flags (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value', args: ['link_previews', on ? 1 : 0] })
    this.on = on
    return { on }
  }

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    if (pathname !== '/client/link-previews') return undefined
    if ((req.method ?? 'GET') !== 'PUT') throw new HttpError(405, 'Method not allowed')
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner turns link previews on or off')
    const body = await readJson(req)
    if (typeof body['on'] !== 'boolean') throw new HttpError(400, 'on is true or false')
    return this.set(body['on'])
  }

  // A page's preview, from the cache when it was read in the last day.
  private async page(link: string, signal: AbortSignal): Promise<Cached> {
    const hit = this.cache.get(link)
    if (hit && performance.now() - hit.at < CACHE_MS) return hit
    let found: Cached = { at: performance.now(), embed: null, image: null }
    try {
      const got = await this.fetcher(link, 'text/html,application/xhtml+xml,image/*;q=0.8', HTML_BYTES, signal)
      if (got.type.startsWith('image/')) found = { at: performance.now(), embed: { type: 'image', url: link }, image: link }
      else if (/text\/html|application\/xhtml/.test(got.type)) {
        const page = readPage(got.body.toString('utf8'), got.url)
        if (page.title || page.description || page.image)
          found = { at: performance.now(), embed: { type: page.kind, url: link, ...(page.title && { title: page.title }), ...(page.description && { description: page.description }), provider: { name: page.site ?? got.url.hostname.replace(/^www\./, '') } }, image: page.image ?? null }
      }
    } catch {}
    this.cache.set(link, found)
    if (this.cache.size > 2000) for (const [k, c] of this.cache) if (performance.now() - c.at > CACHE_MS) this.cache.delete(k)
    return found
  }

  private async image(src: string, signal: AbortSignal): Promise<{ type: string; body: Buffer } | null> {
    try {
      const got = await this.fetcher(src, 'image/*', IMAGE_BYTES, signal)
      if (!got.type.startsWith('image/') || got.body.length === 0 || got.body.length >= IMAGE_BYTES) return null
      return { type: got.type.split(';')[0]!.trim(), body: got.body }
    } catch {
      return null
    }
  }

  // The image, kept by the hub for the message's channel: devices load the hub's copy only.
  private async keep(image: { type: string; body: Buffer }, channelId: string): Promise<PreviewEmbed['thumbnail'] | undefined> {
    const ext = image.type.split('/')[1]?.replace(/[^a-z0-9]/g, '') || 'img'
    const saved = await this.hub.attachments.save({ id: generateSnowflake(), filename: `preview.${ext}`, contentType: image.type, data: image.body, uploadedBy: `${PREVIEW_UPLOAD}${channelId}` }).catch(() => null)
    return saved ? { url: saved.url, proxy_url: saved.url, ...(saved.width && { width: saved.width }), ...(saved.height && { height: saved.height }) } : undefined
  }

  /** Adds a preview to a message that has a link and no embeds; the hub's readers get MESSAGE_UPDATE. */
  async preview(messageId: string) {
    if (this.busy.has(messageId)) return void this.busy.set(messageId, true)
    try {
      for (;;) {
        this.busy.set(messageId, false)
        await this.make(messageId)
        if (!this.busy.get(messageId)) return
        // An agent still writing it: one look when it is done, not one for each edit.
        while (this.busy.get(messageId)) {
          this.busy.set(messageId, false)
          await new Promise<void>((resolve) => setTimeout(resolve, QUIET_MS).unref())
        }
        if (this.stopped) return
      }
    } finally {
      this.busy.delete(messageId)
    }
  }

  private async make(messageId: string) {
    // Mirrored from Discord: Discord makes its embeds.
    const [origin] = (await this.db.execute({ sql: "SELECT 1 AS yes FROM message_origins WHERE message_id = ? AND origin = 'discord'", args: [messageId] })).rows
    if (origin) return
    const prisma = this.hub.twin.prisma
    const message = await prisma.message.findUnique({ where: { id: messageId } })
    if (!message || message.flags & MessageFlags.SuppressEmbeds || JSON.parse(message.embeds || '[]').length) return
    const links = [...new Set((message.content.replace(/<(https?:\/\/[^>\s]+)>/g, ' ').match(URLS) ?? []))].slice(0, 3)
    if (!links.length) return
    const signal = AbortSignal.timeout(TOTAL_MS)
    let found: { embed: PreviewEmbed; image: { type: string; body: Buffer } | null } | null = null
    for (const link of links) {
      const page = await this.page(link, signal)
      if (!page.embed) continue
      const image = page.image ? await this.image(page.image, signal) : null
      if (page.embed.type === 'image' && !image) continue
      found = { embed: page.embed, image }
      break
    }
    if (!found || !message.content.includes(found.embed.url)) return
    // A slow fetch cannot replace another preview or revive one the author hid.
    const { content, flags, embeds, editedTimestamp } = message
    const unchanged = { id: messageId, content, flags, embeds, editedTimestamp }
    if (found.image && !await prisma.message.count({ where: unchanged })) return
    const thumbnail = found.image ? await this.keep(found.image, message.channelId) : undefined
    if (found.embed.type === 'image' && !thumbnail) return
    const embed: PreviewEmbed = { ...found.embed, ...(thumbnail && { thumbnail }) }
    const written = await prisma.message.updateMany({ where: unchanged, data: { embeds: JSON.stringify([embed]) } })
    if (!written.count) return
    const channel = await prisma.channel.findUnique({ where: { id: message.channelId }, select: { guildId: true } })
    const guildId = channel?.guildId ?? undefined
    const [author, member] = await Promise.all([prisma.user.findUnique({ where: { id: message.authorId } }), guildId ? prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId: message.authorId } }, include: { user: true } }) : null])
    const saved = await prisma.message.findUnique({ where: { id: messageId } })
    if (!saved || saved.flags & MessageFlags.SuppressEmbeds) return
    if (author) this.hub.events.send('MESSAGE_UPDATE', { ...messageToAPI(saved, author, guildId, member ?? undefined), guild_id: guildId }, { channelId: saved.channelId })
  }
}
